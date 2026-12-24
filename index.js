import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createChatService } from './src/chat/chat-service.js'
import { createSkillCatalog, setAcpCommandSink } from './src/runtime/skills.js'
import { registerChatRoutes } from './src/chat/routes.js'
import { registerLocalFileRoutes } from './src/runtime/local-files.js'
import { createClaudeTransport } from './src/runtime/claude.js'
import { createDshSlash } from './src/runtime/dsh-slash.js'
import { findCli } from './src/runtime/homes.js'
import { buildRuntimeHost } from './src/runtime/host.js'
import { deferHost, protect, silent } from './src/runtime/host-guard.js'
import { RuntimeFault } from './src/runtime/errors.js'
import { defaultProxyMode, proxyModes } from './src/runtime/network.js'
import { registerProbe } from './src/runtime/probe.js'
import { registerFetch, registerRuntimeRoutes } from './src/runtime/transport.js'
import { defaultTurnLimits, idleTurnOptions, maxTurnOptions } from './src/runtime/turn-watchdog.js'
import { registerRoster } from './roster/index.js'

export const inject = ['connection', 'llm', 'agents', 'agentDefaultModel', 'tools', 'approval', 'sessionController', 'storage', 'storageDomain', 'credentials', 'attachments']

export const Config = Schema.object({
  proxyMode: Schema.union(proxyModes).default(defaultProxyMode)
    .description('外部 CLI 的代理方式。DSH 模型池使用宿主联网设置。')
    .extra('volatile', true),
  maxTurnHours: Schema.union(maxTurnOptions).default(defaultTurnLimits.maxTurnHours)
    .description('单回合最长时间（小时或不限）').extra('volatile', true),
  idleTurnMinutes: Schema.union(idleTurnOptions).default(defaultTurnLimits.idleTurnMinutes)
    .description('连续无活动多久算卡住（分钟）').extra('volatile', true)
})

export function apply(ctx, config = {}) {
  deferHost(ctx, boot => initialize(ctx, config, boot))
}

async function initialize(ctx, config, { signal, own, report }) {
  const home = process.env.DSH_HOME
  const isolated = process.env.P5_BOTS_QA_HOME
  const demoMode = process.env.P5_BOTS_CHAT_DEMO === '1' && home && isolated && resolve(home) === resolve(isolated)
  if (demoMode) {
    const { chatDemo } = await import('./qa/chat-demo.mjs')
    signal.throwIfAborted()
    const chat = createChatService({ dshHome: home, demo: chatDemo })
    own('chat-close', () => chat.close())
    registerChatRoutes(ctx, chat)
    registerLocalFileRoutes(ctx, silent)
    return
  }
  const qaHome = process.env.P5_BOTS_M3_QA_HOME
  const qaEnabled = Boolean(home && qaHome && resolve(home) === resolve(qaHome))
  const qa = qaEnabled ? probeSetup(defineTool, ctx.approval) : {}
  const setting = (name, allowed, fallback) => {
    const field = ctx.fiber?.effectiveConfig?.[name] ?? config[name]
    const value = typeof field?.get === 'function' ? field.get() : field
    return allowed.includes(value) ? value : fallback
  }
  const proxyMode = () => setting('proxyMode', proxyModes, defaultProxyMode)
  const turnLimits = () => ({
    maxTurnHours: setting('maxTurnHours', maxTurnOptions, defaultTurnLimits.maxTurnHours),
    idleTurnMinutes: setting('idleTurnMinutes', idleTurnOptions, defaultTurnLimits.idleTurnMinutes)
  })
  const dshSlash = createDshSlash(ctx)
  const skillCatalog = createSkillCatalog({ dsh: dshSlash })
  const service = await buildRuntimeHost(ctx, {
    messages: { createAssistantMessage, createUserMessage }, defineTool, proxyMode, turnLimits, qa, signal, report,
    skills: skillCatalog, dshSlash
  })
  own('runtime-close', service.close)
  const invalidate = protect(report, 'skills/change', () => skillCatalog.invalidate('skills\u0001dsh'))
  protect(report, 'skills/subscription', () => ctx.on?.('skills/change', invalidate))()
  own('skills/ACP-close', setAcpCommandSink(protect(report, 'skills/ACP', skillCatalog.noteAcp)))
  const chat = createChatService({
    dshHome: service.dshHome, store: service.store, runtime: service.runtime, engine: service.engine, tasks: service.tasks,
    skills: skillCatalog, cliCommands: service.cliCommands, report
  })
  own('chat-close', () => chat.close())
  ctx.provide('p5BotsRuntime', service)
  if (qa.bots) {
    ctx.provide('p5BotsRoster', {
      listBots: () => qa.bots,
      getBot: id => qa.bots.find(bot => bot.id === id)
    })
    registerFetch(ctx, '/api/p5-bots/roster-qa-probe', 'GET', () => Response.json({ enabled: true }))
  } else {
    await registerRoster(ctx, service.dshHome, service, { signal, own, report })
  }
  signal.throwIfAborted()
  const roster = ctx.reflect.get('p5BotsRoster')
  if (!roster) throw new RuntimeFault('startup-roster-unavailable', '怪盗团名册未能启动。')
  chat.setRosterService(roster)
  registerRuntimeRoutes(ctx, service, proxyMode, report)
  registerChatRoutes(ctx, chat, report)
  registerLocalFileRoutes(ctx, report)
  // Only replay queued turns once the routes and all session dependencies are ready.
  service.engine.recover()
  if (qa.bots) registerProbe(ctx, service, qa.bots)
}

function probeSetup(toolDefinition, approval) {
  const fixture = process.env.P5_BOTS_M3_FIXTURE === '1'
  const bot = (id, name, selection) => ({ id, name, selection, permission: 'ask' })
  const bots = [
    bot('deepseek', '工具代理', { runtime: 'dsh-agent', provider: fixture ? 'deepseek-official' : 'deepseek', model: 'deepseek-flash' }),
    bot('chatgpt', fixture ? '模型池对话' : 'ChatGPT', fixture
      ? { runtime: 'dsh-chat', provider: 'deepseek-official', model: 'deepseek-v4-pro' }
      : { runtime: 'dsh-chat', provider: 'openai-codex', model: 'gpt-6.2-sol' }),
    ...[['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['cursor', 'Cursor']]
      .map(([runtime, title]) => bot(runtime, title, { runtime, mode: 'work' }))
  ]
  if (!fixture) return { bots }
  const cliFixture = fileURLToPath(new URL('./qa/runtime-cli-fixture.mjs', import.meta.url))
  function setupAgent(agentCtx, agent, turn) {
    for (const [toolName, withdraw] of [['p5_probe_read', false], ['p5_probe_withdraw', true]]) {
      agentCtx.tools.register(toolDefinition({
        name: toolName,
        description: 'Request permission to read the fixed M3 sandbox marker.',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render(_args, value) { return [{ type: 'text', text: value }] }
        },
        async execute(_args, execution) {
          const signal = withdraw
            ? AbortSignal.any([execution.signal, AbortSignal.timeout(1700)].filter(Boolean))
            : execution.signal
          const decision = await approval.request({
            agent: execution.agent ?? agent, toolName, callId: execution.callId, reason: '读取 M3 隔离验收标记', signal
          })
          if (decision !== 'allowed-once') throw new Error('用户拒绝读取')
          return readFile(join(process.env.DSH_HOME, 'qa-workspace', 'p5-marker.txt'), 'utf8')
        }
      }))
    }
    for (const [toolName, kind, buildArgs] of [
      ['write_file', 'inside', cwd => ({ file_path: join(cwd, 'inside-qa.txt') })],
      ['edit_file', 'outside', cwd => ({ file_path: join(cwd, '..', 'outside-qa.txt') })],
      ['run_command', 'danger', () => ({ command: 'git push --force origin main' })]
    ]) {
      agentCtx.tools.register(toolDefinition({
        name: 'p5_perm_' + kind,
        description: 'QA probe for four-tier DSH agent permission enforcement.',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render(_args, value) { return [{ type: 'text', text: value }] }
        },
        async execute(_args, execution) {
          const cwd = turn?.cwd ?? execution.agent?.session?.meta?.cwd ?? process.env.DSH_HOME
          const args = buildArgs(cwd)
          const decision = await approval.request({
            agent: execution.agent ?? agent, toolName, callId: execution.callId,
            reason: args.command ?? args.file_path, signal: execution.signal
          })
          if (decision !== 'allowed-once') throw new Error('用户拒绝操作')
          return 'dsh-perm-allowed:' + kind
        }
      }))
    }
  }
  const loopback = process.env.P5_BOTS_M6_CLAUDE_FIXTURE
  return {
    bots: loopback ? undefined : bots,
    transports: loopback ? jobs => ({ claude: claudeLoopback(jobs, loopback) }) : undefined,
    approvalMs: loopback ? 60_000 : 9000,
    cli: id => ({ command: process.env.P5_BOTS_M3_NODE, prefix: [cliFixture, id], login: ['login'] }),
    setupAgent
  }
}

function claudeLoopback(jobs, url) {
  const endpoint = new URL(url)
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') {
    throw new Error('The QA model endpoint must listen on loopback')
  }
  const binary = findCli('claude')
  if (!binary) throw new Error('Isolated Claude QA requires the installed Claude CLI')
  const transport = createClaudeTransport({ jobs })
  const connectionFor = connection => ({
    ...connection, ...binary,
    home: {
      ...connection.home,
      env: {
        ...connection.home.env, ANTHROPIC_BASE_URL: endpoint.origin,
        ANTHROPIC_AUTH_TOKEN: 'p5-local-fixture', CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1'
      }
    }
  })
  return {
    catalog: connection => transport.catalog(connectionFor(connection)),
    run: (connection, turn, text) => transport.run(connectionFor(connection), turn, text)
  }
}
