import { createHash } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GroupEngine, SqliteStore } from '../engine/index.js'
import { handoffReader, handoffWriter } from '../engine/handoff.js'
import { createTasks } from '../chat/tasks.js'
import { taskInstructions } from '../chat/task-contract.js'
import { createTaskMcp } from './task-mcp.js'
import { createP5Reader } from './p5-read.js'
import { createAccounts } from './accounts.js'
import { createDshRuntimes } from './dsh.js'
import { createDshSlash } from './dsh-slash.js'
import { reportAutoApprovals, reportFailures } from './diagnostics.js'
import { createJobManager } from './jobs.js'
import { RuntimeJournal } from './journal.js'
import { slotLimitFor } from './concurrency.js'
import { createBotRuntime } from './operations.js'
import { createCliCommandCatalog } from './cli-commands.js'
import { createEffortCatalog, resolveCatalogTurnEffort } from './task-effort.js'
import { probeInChild } from './network.js'
import { createSnapshots } from './transport.js'
import { protect, silent } from './host-guard.js'

export function workspaceDir(root, groupId, botId, authMode) {
  const workspaceKey = authMode === 'local' ? JSON.stringify([groupId, botId]) : groupId
  const basename = createHash('sha256').update(workspaceKey).digest('hex').slice(0, 24)
  return join(root, 'workspaces', basename)
}

function savedEffortOrder(bot) {
  return Array.isArray(bot?.effortOrder) ? bot.effortOrder.filter(id => typeof id === 'string' && id) : []
}

export async function buildRuntimeHost(ctx, { messages, defineTool, proxyMode, turnLimits, qa = {}, signal, report = silent, skills, dshSlash = createDshSlash(ctx) }) {
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const root = join(resolve(dshHome), 'storages', 'dsh-p5-bots')
  mkdirSync(root, { recursive: true })
  const path = join(root, 'bots.sqlite')
  let journal
  let jobs
  let store
  let runtime
  let engine
  let taskMcp
  let snapshots
  let disposal
  function close() {
    disposal ??= dispose()
    return disposal
  }
  async function dispose() {
    for (const [name, resource] of Object.entries({ snapshots, engine, runtime, jobs, taskMcp, store, journal })) {
      await protect(report, name + '/close', () => resource?.close())()
    }
  }
  try {
    journal = new RuntimeJournal(path)
    jobs = createJobManager({
      journal,
      executable: fileURLToPath(new URL('../../runtime/bin/p5-job-bridge.exe', import.meta.url))
    })
    await jobs.reap(signal)
    signal?.throwIfAborted()
    const dsh = createDshRuntimes(ctx, messages, { defineTool, dshSlash, setupAgent: qa.setupAgent, report })
    const onFailure = reportFailures(root, journal, ctx.logger, report)
    const onAutoApproval = reportAutoApprovals(root, ctx.logger, report)
    const rosterBot = botId => ctx.reflect.get('p5BotsRoster')?.getBot(botId)
    const accounts = createAccounts({
      jobs, root, dsh, credentials: ctx.credentials, cli: qa.cli, transports: qa.transports?.(jobs),
      getMember: rosterBot, proxyMode: typeof proxyMode === 'function' ? proxyMode : () => proxyMode, onFailure, report
    })
    store = new SqliteStore(path, { busyTimeout: 0 })
    const commandCatalog = createCliCommandCatalog()
    async function commandBinding(groupId, bot, session) {
      const { runtime } = bot.selection ?? {}
      let connection
      try {
        connection = runtime === 'dsh-agent'
          ? await dshSlash.commandConnection(bot.selection, AbortSignal.timeout(8000))
          : await accounts.commandConnection(bot)
      } catch { /* No verified binding yet. */ }
      const cwd = workspaceDir(root, groupId, bot.id, connection?.authMode ?? bot.selection?.authMode)
      const remote = connection && journal.readSession({ bot: bot.id, session,
        adapter: connection.sessionAdapter ?? runtime })?.provider_session
      return { groupId, bot, session, connection, cwd, remote }
    }
    const cliCommands = {
      async list(groupId, bot, session) { return commandCatalog.list(await commandBinding(groupId, bot, session)) },
      async authorize(groupId, bot, session, command) {
        return commandCatalog.authorize(await commandBinding(groupId, bot, session), command)
      }
    }
    const effortCatalog = createEffortCatalog((selection, botId) =>
      accounts.models(selection.runtime, selection.provider, undefined, selection.authMode, {
        botId, ...(selection.runtime === 'pi' ? { model: selection.model } : {})
      }))
    const resolveMemberEffort = botId => effortCatalog.resolve(rosterBot(botId))
    const memberPolicy = botId => effortCatalog.policy(rosterBot(botId))
    const tasks = createTasks({
      store, memberPolicy, resolveMemberEffort,
      recordActivity: (groupId, update) => engine.recordTaskActivity(groupId, update)
    })
    taskMcp = await createTaskMcp(tasks, { signal, report, readP5: createP5Reader({ store, tasks, journal, skills }) })
    signal?.throwIfAborted()
    const adapters = Object.fromEntries(Object.entries({ ...dsh.adapters, ...accounts.adapters }).map(([name, adapter]) => [
      name, async (turn, input) => {
        const group = store.getGroup(turn.groupId)
        if (!group || group.kind === 'dm' || turn.cliCommand) return adapter(turn, input)
        const native = Boolean(defineTool) && name === 'dsh-agent' && turn.connection?.agentPreset !== 'none'
        const external = name !== 'pi' && Boolean(accounts.adapters[name]) && turn.selection.mode !== 'chat'
        const lease = external ? taskMcp.open(turn) : undefined
        try {
          const prompt = tasks.prompt(turn.groupId, turn.bot.id) + '\n\n' + input
          if (!lease) {
            const scopedTurn = native ? {
              ...turn, taskInstructions: taskInstructions(turn.isReadOnly),
              callTask(args) {
                return tasks.call(turn.groupId, args, {
                  botId: turn.bot.id, operationId: turn.operationId, signal: turn.signal
                })
              }
            } : turn
            return await adapter(scopedTurn, prompt)
          }
          const { connection } = turn
          const home = { ...connection.home, env: lease.environment(connection.home.env) }
          turn.addOutputRedaction(lease.env[lease.tokenVar])
          const redactFields = data => Object.fromEntries(Object.entries(data).map(([key, value]) =>
            [key, typeof value === 'string' ? lease.redact(value) : value]))
          const fallback = '任务工具未列出时，用 p5 task --help 查看参数，或把单个操作 JSON 通过标准输入传给 ' +
            JSON.stringify(lease.fallbackCommand)
          const rules = taskInstructions() + '\n' + fallback
          const scopedTurn = {
            ...turn, connection: { ...connection, home }, tasks: lease, taskInstructions: rules,
            tool(data, boundary) { turn.tool(redactFields(data), boundary) },
            notice(data) { turn.notice(redactFields(data)) },
            ask(data) { return turn.ask(redactFields(data)) },
            auditAutoAllow(data) { turn.auditAutoAllow(redactFields(data)) }
          }
          // ACP exposes a prompt stream, with no separate system instruction field.
          const taskInput = name === 'claude' || name === 'codex' ? prompt : rules + '\n\n' + prompt
          return await adapter(scopedTurn, taskInput)
        } finally {
          lease?.close()
        }
      }
    ]))
    runtime = createBotRuntime({
      journal,
      getBot: id => ctx.reflect.get('p5BotsRoster')?.getBot(id),
      getProfile: id => ctx.reflect.get('p5BotsRoster')?.readProfile?.(id),
      getWorkspace({ groupId }, bot, connection) {
        const cwd = workspaceDir(root, groupId, bot.id, connection?.authMode)
        mkdirSync(cwd, { recursive: true })
        const within = relative(realpathSync(root), realpathSync(cwd))
        if (!within || within.startsWith('..') || isAbsolute(within)) throw new Error('Workspace escaped plugin data root')
        return cwd
      },
      preflight: accounts.check,
      commandCatalog,
      resolveTurnEffort: async ({ bot, groupId }) => {
        const selection = bot?.selection ?? {}
        if (selection.runtime === 'dsh-agent' && defineTool && groupId) {
          // The native task tool is synchronous; only it needs the group catalog prewarmed.
          const group = store.getGroup(groupId)
          if (group && group.kind !== 'dm') {
            await Promise.all(group.members.map(async ({ id }) => {
              if (id === bot.id) return
              const member = rosterBot(id)
              if (!member || savedEffortOrder(member).length) return
              await resolveMemberEffort(id).catch(() => null)
            }))
          }
        }
        const policy = await effortCatalog.resolve(bot, { refresh: true })
        return resolveCatalogTurnEffort({
          bot, policy,
          tasks: groupId ? tasks.openEfforts(groupId, bot.id) : [],
          manual: groupId ? tasks.manualEffort(groupId, bot.id) : null
        })
      },
      onFault: accounts.observeFault, onFailure, onAutoApproval,
      approvalMs: qa.approvalMs, report,
      turnLimits,
      adapters
    })
    engine = new GroupEngine({
      store, runtime, onListenerError: error => report('engine/event', error),
      slotLimit: id => slotLimitFor(ctx.reflect.get('p5BotsRoster')?.getBot(id)),
      writeHandoff: handoffWriter(root),
      readHandoff: handoffReader(root),
      contextLimitFor: id => ctx.reflect.get('p5BotsRoster')?.getBot(id)?.contextLimit,
      contextLimitDefault: () => ctx.reflect.get('p5BotsRoster')?.getContextLimitDefault?.()
    })
    snapshots = createSnapshots({ store, journal, engine, runtime, report })
    const testNetwork = (mode, signal) => probeInChild(jobs, root, mode, signal)
    return { dshHome, accounts, runtime, store, engine, tasks, snapshots, testNetwork, turnLimits, cliCommands, dshSlash, close }
  } catch (error) {
    await close()
    throw error
  }
}
