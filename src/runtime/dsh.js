import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { taskToolDescription, taskToolName, taskToolSchema } from '../chat/task-contract.js'
import { noCompactionHistory, noCompactionNeeded } from './cli-commands.js'
import { createDshSlash, dshSessionAdapter, hasDshCompact } from './dsh-slash.js'
import { RuntimeFault, providerFault } from './errors.js'
import { protect, silent } from './host-guard.js'
import { modelRow, resolveModel } from './models.js'
import { prepareAttachmentInput } from './turn-attachments.js'
import {
  assembledToolNames, enforcePresetPermission, hasToolSetApi, inspectAgentTools, inspectPreset, presetCatalog, presetFault,
  restrictAgentToNoTools
} from './dsh-presets.js'
import { applyDshSkills } from './skills.js'
import {
  addTurnUsage, contextFromDshStep, fromDshUsage, normalizeTurnUsage, usageForLatestStep,
  withReportedContextWindow
} from './usage.js'

function settleDshStepUsage(raw, streamStepUsage, hasStreamStep) {
  const rawUsage = fromDshUsage(raw, 'dsh-agent')
  if (!rawUsage) return hasStreamStep ? streamStepUsage : null
  if (!hasStreamStep || !streamStepUsage || contextFromDshStep(raw)) return rawUsage
  return normalizeTurnUsage({
    ...streamStepUsage,
    output: Math.max(streamStepUsage.output, rawUsage.output),
    reasoning: Math.max(streamStepUsage.reasoning ?? 0, rawUsage.reasoning ?? 0),
    source: rawUsage.source ?? streamStepUsage.source
  })
}

const codexProvider = 'openai-codex'

function reasoningForm(provider) {
  return provider === codexProvider ? 'summary' : 'raw'
}
const nativeEfforts = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'off']

function codexChatControls(controls, { reasoning }) {
  if ((controls.reasoningEffort ?? reasoning?.defaultEffort) !== 'ultra') return controls
  const effort = nativeEfforts.find(id => reasoning?.efforts.some(option => option.id === id))
  if (!effort) throw new RuntimeFault('effort-unavailable', '该 ChatGPT 型号没有可用于只聊的思考力度')
  return { ...controls, reasoningEffort: effort }
}

const readTools = new Set(['read', 'grep', 'glob', 'read_image', 'ops_glob', 'ops_grep', 'ops_inspect_local_file', 'skill'])
const blocks = text => [{ type: 'text', text }]
const readinessError = error => providerFault(new Error(JSON.stringify(error)))

// DSH declares each parameter separately. The task service enforces size and action constraints.
const taskParameters = Object.fromEntries(Object.entries(taskToolSchema.properties).map(([name, schema]) => [
  name, {
    type: schema.type,
    ...(schema.description ? { description: schema.description } : {}),
    ...(schema.enum ? { enum: schema.enum } : {}),
    ...(schema.items ? { items: { type: schema.items.type } } : {}),
    ...(taskToolSchema.required.includes(name) ? { required: true } : {})
  }
]))

function registerTaskTool(defineTool, agentCtx, turn, sessionId, report) {
  agentCtx.tools.register(defineTool({
    name: taskToolName,
    description: taskToolDescription,
    parameters: taskParameters,
    output: { schema: { type: 'string' }, render(_args, value) { return blocks(value) } },
    execute(args, execution) {
      if (execution.agent?.session.id !== sessionId) throw new Error('本回合的任务权限已失效')
      execution.signal?.throwIfAborted()
      turn.signal.throwIfAborted()
      if (turn.isReadOnly && args.action !== 'list') throw new Error('该成员仅允许查看任务')
      try { return JSON.stringify(turn.callTask(args)) }
      catch (error) {
        report('task/tool', error)
        // defineTool converts a thrown error to a structured tool result.
        throw new Error(error?.status ? error.message : '任务操作失败，请重试')
      }
    }
  }))
}

async function safeWrite(ctx, turn, execution) {
  if (!['write', 'edit'].includes(execution.name)) return false
  const { file_path: path, sandbox_permissions: escalation } = execution.arguments ?? {}
  if (typeof path !== 'string' || !path || escalation || /[<>|?*\u0000]|^[/\\]{2}|^[a-z]:[^/\\]/i.test(path)
    || path.replace(/^[a-z]:/i, '').includes(':')) return false
  try {
    const { agent, signal } = execution
    const cwd = await ctx.get('workingDirectory').ensure(agent, signal)
    const root = await realpath(turn.cwd)
    const fs = agent.ctx.get('fs')
    const target = fs.processPath(await fs.resolve(path, { cwd, signal }))
    if (!isAbsolute(target)) return false
    const rel = relative(root, target)
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return false
    try {
      const stat = await lstat(target)
      return stat.isFile() && stat.nlink === 1
    } catch (error) {
      return error.code === 'ENOENT'
    }
  } catch { return false }
}

// DSH 0.2.3-alpha.3 moved the model catalog from sessionController.modelCatalog() to the settings controller's
// `models` namespace (service `modelController`, method catalog()). Both return { groups }. Prefer the new owner and
// keep the old one for DSH 0.2.2-rc.5, which has no modelController.
export function hostModelCatalog(ctx) {
  const models = ctx.get?.('modelController') ?? ctx.modelController
  if (typeof models?.catalog === 'function') return models.catalog()
  if (typeof ctx.sessionController?.modelCatalog === 'function') return ctx.sessionController.modelCatalog()
  throw new RuntimeFault('host-api-changed', 'DSH 没有提供型号目录接口，请更新怪盗团插件')
}

function connectionState(ctx, id, directories, settings) {
  const credentials = ctx.get?.('credentials')
  if (id === 'deepseek-account' || id === 'deepseek-official') {
    const account = ctx.get?.('deepseekAccount')
    if (account) return account.getState().then(result => result.status === 'signed-out' ? 'needs-login' : 'ready')
  }
  if (id === codexProvider && credentials?.describeRecord) {
    return credentials.describeRecord('codex-subscription/accounts').then(async record =>
      record.configured || (await credentials.describe('OPENAI_CODEX_SUBSCRIPTION_OAUTH')).configured
        ? 'ready' : 'needs-login')
  }
  const entry = directories.find(item => item.provider === id)
  if (!entry) return 'unknown'
  let config = settings.find(namespace => namespace.ns === entry.settingsNs)?.value
  for (const key of entry.settingsPath) config = config?.[key]
  if (!config) return 'unknown'
  if (!config.apiKeyEnv) return config.baseURL ? 'ready' : 'unknown'
  return credentials?.describe(config.apiKeyEnv).then(result => result.configured ? 'ready' : 'needs-login')
}

async function withConnectionStates(ctx, providers) {
  const directories = ctx.llm.listConfigurableProviders?.() ?? []
  const settings = ctx.get?.('settings')?.describe({ redactSecrets: true }) ?? []
  const statuses = await Promise.all(providers.map(async provider => {
    let state
    try { state = await connectionState(ctx, provider.id, directories, settings) }
    catch { state = 'unknown' }
    return { ...provider, state: state ?? 'unknown' }
  }))
  const rank = { ready: 0, unknown: 1, 'needs-login': 2 }
  return statuses.sort((a, b) => rank[a.state] - rank[b.state])
}

export function createDshRuntimes(ctx, { createUserMessage, createAssistantMessage }, {
  defineTool, dshSlash = createDshSlash(ctx), setupAgent, report = silent
} = {}) {
  const user = (text, images = []) => createUserMessage({ content: [...blocks(text), ...images], source: { kind: 'user' } })

  async function preparePrompt(turn, input, options, modalities) {
    if (!modalities && turn.attachments?.some(file => file.mime.startsWith('image/')) && options.provider && options.model) {
      const model = await ctx.llm.resolveModelInfo?.(options.provider, options.model, turn.signal)
      modalities = model?.inputModalities
    }
    return prepareAttachmentInput(turn, input, modalities?.includes('image') && ctx.attachments?.saveImage
      ? async (file, data) => {
        try {
          const attachment = await ctx.attachments.saveImage({ data, mediaType: file.mime, name: file.name })
          return { type: 'image', attachment }
        } catch (error) {
          report('attachment/saveImage', error)
          turn.signal.throwIfAborted()
          // The host may reject images that exceed its decode limits. Retain the local reference.
        }
      } : undefined)
  }

  async function catalog(provider, includeStatus = false) {
    const { groups } = await hostModelCatalog(ctx)
    const providers = groups.filter(group => !provider || group.id === provider).map(group => ({
      id: group.id,
      label: group.id === 'deepseek-official' ? 'DeepSeek 官方' : group.id === 'deepseek' ? 'DeepSeek' : group.name ?? group.id,
      models: group.models.map(model => modelRow(model.id, model.name,
        (model.reasoning?.efforts ?? []).map(option =>
          typeof option === 'string' ? option : { id: option.id ?? option.value, label: option.label ?? option.name ?? option.id }),
        model.reasoning?.defaultEffort))
    }))
    return includeStatus ? withConnectionStates(ctx, providers) : providers
  }

  async function check(selection) {
    if (!selection.model && !selection.provider) return
    if (!selection.provider || !selection.model) throw new RuntimeFault('configuration-invalid', '请同时选择 DSH 来源和型号')
    const providers = await catalog(selection.provider)
    if (providers.length === 0) throw new RuntimeFault('needs-login', '请先在 DSH 中连接该模型来源')
    const settings = selection.runtime === 'dsh-chat' && selection.provider === codexProvider && selection.effort === 'ultra'
      ? { ...selection, effort: undefined }
      : selection
    const model = resolveModel(settings, providers[0].models)
    return providers[0].models.find(row => row.id === model)
  }

  async function preparePreset(selection, signal) {
    if (selection.runtime !== 'dsh-agent' || !selection.agentPreset) return {}
    if (selection.agentPreset === 'none') return { agentPreset: 'none', sessionAdapter: 'dsh-agent:none' }
    const { id, tools } = await inspectPreset(ctx, selection.agentPreset, signal)
    enforcePresetPermission(tools, selection.permission)
    return { agentPreset: id, sessionAdapter: dshSessionAdapter(selection.agentPreset, id) }
  }

  function generateOptions(selection) {
    if (!selection.provider && !selection.model) {
      const defaults = ctx.agentDefaultModel?.currentSelection()
      if (defaults?.provider && defaults.model) {
        return { ...defaults, ...(selection.effort ? { reasoningEffort: selection.effort } : {}) }
      }
    }
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.effort ? { reasoningEffort: selection.effort } : {})
    }
  }

  function reportModel(turn, options, defaultEffort) {
    const model = turn.connection?.poolModel
    const effort = options.reasoningEffort ?? defaultEffort ?? model?.defaultEffort
    turn.model?.(options.model, {
      label: model?.label,
      effort,
      effortLabel: model?.efforts.find(option => option.id === effort)?.label ?? effort
    })
  }

  async function chat(turn, input) {
    const options = generateOptions(turn.selection)
    const messages = turn.history.map(({ role, text }) => role === 'user'
      ? user(text)
      : createAssistantMessage({ content: blocks(text), source: { provider: options.provider, model: options.model } }))
    let text = ''
    let finished = false
    const inputOptions = { messages, signal: turn.signal, ...(turn.profile ? { system: turn.profile } : {}) }
    let stream
    let prompt
    input = await applyDshSkills(turn, input, dshSlash)
    let provider = options.provider
    if (options.provider === codexProvider && options.model) {
      // Resolve the effort against the same adapter generation used for dispatch.
      let defaultEffort
      const call = await ctx.llm.prepareCall(options, turn.signal, (controls, entry) => {
        defaultEffort = entry.reasoning?.defaultEffort
        return codexChatControls(controls, entry)
      })
      provider = call.config.provider ?? provider
      reportModel(turn, call.config, defaultEffort)
      prompt = await preparePrompt(turn, input, call.config, call.inputModalities)
      messages.push(user(prompt.text, prompt.images))
      stream = call.stream({ ...call.config, ...inputOptions })
    } else {
      reportModel(turn, options)
      prompt = await preparePrompt(turn, input, options)
      messages.push(user(prompt.text, prompt.images))
      stream = ctx.llm.stream({ ...options, ...inputOptions })
    }
    turn.setSteer?.(() => finished ? 'next' : 'restart', turn.stopForSteer)
    try {
      for await (const chunk of stream) {
        turn.activity?.()
        if (chunk.type === 'reasoning-delta') turn.reasoning?.(chunk.text, { form: reasoningForm(provider) })
        if (chunk.type === 'text-delta') {
          text += chunk.text
          turn.text(chunk.text)
        }
        if (chunk.type === 'usage' && chunk.usage) {
          protect(report, 'chat/usage', () => {
            const usage = fromDshUsage(chunk.usage, 'dsh-chat')
            if (usage) turn.usage?.(usage)
          })()
        }
        if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error') throw readinessError(chunk.reason)
          turn.signal.throwIfAborted()
          finished = true
        }
      }
    } finally {
      turn.setSteer?.()
      if (turn.isSteerRestart?.() && turn.signal.aborted) {
        turn.saveHistory([...turn.history, { role: 'user', text: prompt.reference }].slice(-8))
        turn.confirmSteerStop?.()
      }
    }
    if (!finished) throw new RuntimeFault('stream-unfinished', 'DSH 模型流提前断开')
    turn.saveHistory([...turn.history, { role: 'user', text: prompt.reference },
      { role: 'assistant', text: text.slice(-16_000) }].slice(-8))
  }

  async function compact(turn) {
    const fail = () => new RuntimeFault('cli-command-failed', 'DSH 未确认本轮压缩完成。')
    const unavailable = () => new RuntimeFault('cli-command-unavailable', '当前 DSH 模式不支持压缩，请重新选择。')
    const preset = turn.connection?.agentPreset
    const presets = ctx.get?.('agentPresets')
    const commands = ctx.get?.('commands')
    if (turn.cliCommand.name !== 'compact' || turn.cliCommand.args || !turn.connection?.dshCompact || !preset || preset === 'none') throw unavailable()
    if (!turn.session) { turn.text(noCompactionHistory); return }
    turn.signal.throwIfAborted()
    const handle = await ctx.agents.resume({
      resumeSessionId: turn.session,
      agentOptions: generateOptions(turn.selection),
      signal: turn.signal,
      async setup(agentCtx) {
        if ((await presets.mount(agentCtx, preset)).id !== preset) throw unavailable()
      }
    })
    try {
      turn.signal.throwIfAborted()
      if (handle.agent.session?.id !== turn.session) {
        throw new RuntimeFault('session-recovery-unsupported', 'DSH Agent 未恢复原会话，未压缩历史。')
      }
      turn.verifyCommand?.()
      if (!hasDshCompact(commands, handle.agent)) throw unavailable()
      const { result } = await commands.execute(handle.agent, '/compact', [], turn.signal) ?? {}
      turn.signal.throwIfAborted()
      if (result?.kind !== 'success') throw fail()
      if (result.text === 'No compactable history yet.') turn.text(noCompactionNeeded)
      else if (Number.isSafeInteger(result.sourceEventSeq) && /^Compacted \d+ history items \(~\d+ tokens\)\.$/.test(result.text)) {
        turn.text('已压缩当前会话的上下文。')
      } else throw fail()
    } finally {
      await handle.dispose()
    }
  }

  async function agent(turn, input) {
    if (turn.cliCommand) return compact(turn)
    const sessionId = turn.session ?? randomUUID()
    const preset = turn.connection?.agentPreset
    const isTaskRead = execution => turn.callTask && execution.name === taskToolName && execution.arguments?.action === 'list'
    let finish
    let policyFailure
    let acceptingUsage = false
    let committedUsage = null
    let streamStepUsage = null
    let streamStepContext = null
    let hasStreamStep = false
    let lastDshContext = null
    const seenAssistantSeqs = new Set()
    const safe = (area, handler, fallback) => protect(report, area, handler, fallback)
    const agentOptions = generateOptions(turn.selection)
    agentOptions.reasoningEffort ??= turn.connection?.poolModel?.defaultEffort
    const opts = {
      agentOptions,
      signal: turn.signal,
      async setup(agentCtx, handle) {
        if (preset === 'none') restrictAgentToNoTools(agentCtx.tools)
        else if (preset) {
          try {
            const { id } = await ctx.get('agentPresets').mount(agentCtx, preset)
            if (id !== preset) throw new Error('mismatched preset')
          } catch (error) {
            turn.signal.throwIfAborted()
            throw presetFault(preset, error)
          }
        }
        if (turn.callTask && preset !== 'none') {
          registerTaskTool(defineTool, agentCtx, turn, sessionId, report)
          const systemPrompt = agentCtx.get('systemPrompt')
          systemPrompt.section({
            name: 'p5-bots:task-rules',
            order: systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 1,
            text: turn.taskInstructions,
            interpolate: false
          })
        }
        await setupAgent?.(agentCtx, handle, turn)
        const callArgs = new Map()
        function captureArgs(callId, args) {
          if (!callId || !args || typeof args !== 'object') return
          if (!callArgs.has(callId) && callArgs.size >= 256) callArgs.delete(callArgs.keys().next().value)
          callArgs.set(callId, args)
        }
        const cancelAgent = safe('agent/cancel', () => handle.agent.cancel({ kind: 'user' }))
        const audit = safe('approval/audit', info => turn.auditAutoAllow?.(info))
        if (preset) agentCtx.on('system-prompt/assemble', async (assembly, context, next) => {
          try {
            if (context.scope?.session?.id === sessionId) {
              const offered = assembledToolNames(ctx, context)
              if (offered) enforcePresetPermission(offered, turn.permission)
            }
            return await next()
          } catch (error) {
            report('system-prompt/assemble', error)
            policyFailure = error instanceof RuntimeFault ? error : new RuntimeFault('configuration-invalid', '无法确认本轮实际工具权限，请重选 DSH 模式')
            void cancelAgent()
            return { ...assembly, tools: [] }
          }
        })
        if (preset) agentCtx.on('tools/pre-execute', safe('tools/pre-execute', async (execution, next) => {
          if (execution.agent?.session.id !== sessionId) return next()
          const { name, arguments: args, callId } = execution
          captureArgs(callId, args)
          if (preset === 'none' || turn.permission !== 'full-access' && name === 'run_code') {
            return { kind: 'deny', reason: '本轮权限禁止该工具' }
          }
          const gate = await next()
          if (gate.kind !== 'allow') return gate
          if (turn.permission === 'full-access') {
            void audit({ callId, tool: name, detail: args?.file_path ?? args?.command ?? args?.description })
            return gate
          }
          if (readTools.has(name) || isTaskRead(execution)) return gate
          if (turn.isReadOnly) return { kind: 'deny', reason: '该 Bot 仅允许读取' }
          if (turn.permission === 'workspace-write' && await safeWrite(ctx, turn, execution)) {
            void audit({ callId, tool: name, detail: args.file_path })
            return gate
          }
          return { kind: 'ask', reason: '该工具需要逐项审批' }
        }, { kind: 'deny', reason: '本轮无法确认工具权限，请重试' }), { prepend: true })
        agentCtx.tools?.guard?.(safe('tools/guard', execution => {
          if (execution.agent?.session.id !== sessionId) return undefined
          captureArgs(execution.callId, execution.arguments)
          if (!preset && turn.isReadOnly && !readTools.has(execution.name) && !isTaskRead(execution)) return '该 Bot 仅允许读取'
          return undefined
        }, '本轮无法确认工具权限，请重试'))
        agentCtx.on('approval/request', safe('approval/request', async (request, next) => {
          if (request.agent?.session?.id !== sessionId || !request.toolName) return next()
          const event = handle.session.snapshotEvents().findLast(item =>
            item.type === 'approval/asked' && item.data.toolName === request.toolName
            && item.data.callId === request.callId)
          if (!event) return next()
          const captured = request.callId ? callArgs.get(request.callId) : undefined
          const args = captured ?? request.args ?? request.input ?? event.data.args ?? {}
          const paths = [args.file_path, args.path, args.target_path, args.filePath].filter(v => typeof v === 'string' && v.trim())
          const command = typeof args.command === 'string' ? args.command : (typeof args.cmd === 'string' ? args.cmd : undefined)
          const detail = command ?? paths[0] ?? request.reason
          const allow = await turn.ask({
            requestId: event.data.id, callId: request.callId, tool: request.toolName,
            detail, paths, command, signal: request.signal,
            required: Boolean(preset && turn.permission !== 'full-access')
          })
          return allow ? 'allowed-once' : request.signal?.aborted ? 'cancelled' : 'rejected'
        }, 'rejected'), { prepend: true })
        agentCtx.on('session/event', safe('session/event', (session, event) => {
          if (session.id !== sessionId) return
          if (event.type === 'tool/call') {
            turn.tool({ id: event.data.callId, tool: event.data.name, state: 'running' }, { startsCall: true })
          } else if (event.type === 'tool/result') {
            const result = event.data.message
            if (result?.toolCallId) {
              callArgs.delete(result.toolCallId)
              turn.tool({ id: result.toolCallId, state: result.isError ? 'failed' : 'completed' })
            }
          } else if (event.type === 'request/header' && event.data.config) {
            reportModel(turn, event.data.config)
          } else if (acceptingUsage && event.type === 'assistant/message') {
            if (event.seq !== undefined) {
              if (seenAssistantSeqs.has(event.seq)) return
              seenAssistantSeqs.add(event.seq)
            }
            const streamChunks = Array.isArray(event.data?.stream) ? event.data.stream : []
            const streamUsage = [...streamChunks].reverse().find(item => item?.type === 'usage')?.usage
            const fallbackUsage = streamUsage ? fromDshUsage(streamUsage, 'dsh-agent') : (hasStreamStep ? streamStepUsage : null)
            const fallbackContext = streamUsage ? contextFromDshStep(streamUsage) : (hasStreamStep ? streamStepContext : null)
            const settled = settleDshStepUsage(event.data?.usage, fallbackUsage, Boolean(fallbackUsage))
            if (settled) committedUsage = addTurnUsage(committedUsage, settled)
            lastDshContext = contextFromDshStep(event.data?.usage) ?? fallbackContext ?? null
            streamStepUsage = null
            streamStepContext = null
            hasStreamStep = false
            if (committedUsage) turn.usage?.(committedUsage)
          }
        }))
        agentCtx.on('agent/assistant-stream', safe('agent/assistant-stream', ({ agent, frame }) => {
          if (agent.session.id !== sessionId) return
          turn.activity?.()
          const chunk = frame.chunk
          if (chunk?.type === 'reasoning-delta') {
            const provider = agent.model?.current?.()?.provider ?? agentOptions.provider
            turn.reasoning?.(chunk.text, { form: reasoningForm(provider) })
          }
          if (chunk?.type === 'text-delta') turn.text(chunk.text)
          if (acceptingUsage && chunk?.type === 'usage' && chunk.usage) {
            streamStepUsage = fromDshUsage(chunk.usage, 'dsh-agent')
            streamStepContext = contextFromDshStep(chunk.usage)
            hasStreamStep = true
            const combined = addTurnUsage(committedUsage, streamStepUsage)
            if (combined) turn.usage?.(combined)
          }
          if (chunk?.type === 'finish') finish = chunk.reason
        }))
      }
    }
    const handle = turn.session
      ? await ctx.agents.resume({ ...opts, resumeSessionId: sessionId })
      : await ctx.agents.create({ ...opts, sessionId, meta: { cwd: turn.cwd, origin: 'subagent',
        ...(preset && preset !== 'none' ? { agentPreset: preset } : {}) } })
    let cancelling = false
    let idle = false
    const cancel = safe('agent/abort', () => {
      if (cancelling) return
      cancelling = true
      return handle.agent.cancel({ kind: 'user' })
    })
    turn.signal.addEventListener('abort', cancel, { once: true })
    try {
      turn.signal.throwIfAborted()
      if (turn.continuation && handle.agent.session?.id !== sessionId) {
        throw new RuntimeFault('session-recovery-unsupported', 'DSH Agent 未恢复原会话，未发起续答')
      }
      ctx.approval.setPolicy(handle.agent, turn.isReadOnly ? 'never' : 'ask')
      // On resume the host's recorded model wins over options; reselect the live
      // default for members that do not pin a provider or model in the roster.
      if (turn.session && !turn.selection.provider && !turn.selection.model && agentOptions.provider && agentOptions.model) {
        const model = handle.agent.model
        const current = model?.current?.()
        if (current?.provider !== agentOptions.provider || current?.model !== agentOptions.model ||
            current?.reasoningEffort !== agentOptions.reasoningEffort) model?.select?.(agentOptions)
      }
      const actual = handle.agent.model?.current?.() ?? agentOptions
      let names
      if (preset || turn.skills?.length && (hasToolSetApi(ctx) || ctx.tools?.getAll) && ctx.get?.('systemPrompt')) {
        try { names = await inspectAgentTools(ctx, handle.agent, actual, turn.signal) }
        catch (error) {
          turn.signal.throwIfAborted()
          if (preset) {
            if (error instanceof RuntimeFault) throw error
            throw new RuntimeFault('configuration-invalid', '无法确认本轮实际工具权限，请重选 DSH 模式')
          }
        }
      }
      if (preset) {
        if (policyFailure) throw policyFailure
        enforcePresetPermission(names, turn.permission)
        if (preset === 'none' && names.length) {
          throw new RuntimeFault('configuration-invalid', '宿主无法提供无工具模式，请重选模式')
        }
      }
      if (!turn.session) turn.saveSession(sessionId)
      reportModel(turn, actual)
      const text = await applyDshSkills(turn, input, dshSlash, {
        native: names?.includes('skill'), scope: handle.agent
      })
      const prompt = await preparePrompt(turn, text, actual)
      turn.signal.throwIfAborted()
      acceptingUsage = true
      await handle.agent.followup(user(prompt.text, prompt.images))
      turn.setSteer?.(({ text, plain }) => {
        const { agent } = handle
        // The host can still report "running" while unwinding a cancelled step.
        if (!plain || cancelling || policyFailure || agent.status !== 'running' || agent.phase?.abort?.signal?.aborted ||
            agent.session?.id !== sessionId || typeof agent.steer !== 'function') return 'next'
        agent.steer(user(text))
        return 'accepted'
      }, cancel)
      await handle.agent.whenIdle()
      idle = true
      turn.setSteer?.()
      if (hasStreamStep) {
        safe('agent/usage', () => {
          if (streamStepUsage) committedUsage = addTurnUsage(committedUsage, streamStepUsage)
          lastDshContext = streamStepContext
          streamStepUsage = null
          streamStepContext = null
          hasStreamStep = false
        })()
      }
      // The host knows the real window of the model this turn ran. Ask once, before the final usage;
      // an unknown or failed answer keeps the 200k assumption and never disturbs the turn.
      const reportedWindow = lastDshContext
        ? await safe('agent/context-window', async () => {
          const info = await ctx.llm?.resolveModelInfo?.(actual?.provider, actual?.model, turn.signal)
          const window = info?.context?.contextWindow
          return Number.isSafeInteger(window) && window > 0 ? window : undefined
        })()
        : undefined
      const reported = usageForLatestStep(committedUsage, withReportedContextWindow(lastDshContext, reportedWindow))
      if (reported) safe('agent/usage', () => turn.usage?.(reported))()
      turn.signal.throwIfAborted()
      if (policyFailure) throw policyFailure
      if (!finish) throw new RuntimeFault('stream-unfinished', 'DSH 后台 Agent 未产生模型终态')
      if (finish.kind === 'error') throw readinessError(finish)
      if (finish.kind === 'aborted') throw new RuntimeFault('interrupted', 'DSH 后台 Agent 已中断')
    } finally {
      turn.setSteer?.()
      turn.signal.removeEventListener('abort', cancel)
      const disposed = await safe('agent/dispose', async () => {
        await handle.dispose()
        return true
      }, false)()
      if (!disposed) turn.blockSteerContinuation?.()
      else if (idle && turn.isSteerRestart?.()) turn.confirmSteerStop?.()
    }
  }
  return { catalog, check, preparePreset, commandConnection: dshSlash.commandConnection, presetCatalog: signal => presetCatalog(ctx, signal),
    adapters: { 'dsh-chat': chat, 'dsh-agent': agent } }
}
