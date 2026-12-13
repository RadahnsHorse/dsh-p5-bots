import { RpcPeer } from '../../runtime/rpc.js'
import { protect, silent } from './host-guard.js'
import { RuntimeFault, providerFault, safeDetail, stepTimeout } from './errors.js'
import { catalogModelDisplay, cliLabels, minimaxPermissionModes } from './capabilities.js'
import { evaluatePermission, isPathInsideWorkspace } from './permissions.js'
import { minimaxToolTarget, redactMinimaxText } from './minimax-output.js'
import { modelRow, resolveModel, separateEffort } from './models.js'
import { splitModelVariants } from './model-variants.js'
import { noteAcpCommands } from './skills.js'
import { literalChat, noCompactionNeeded } from './cli-commands.js'
import { prepareAttachmentInput } from './turn-attachments.js'
import { contextFromAcpUsageUpdate, fromAcpUsage, minimaxContext } from './usage.js'
import { compareVersions, versionTuple } from './homes.js'
import { minimaxMinimum, minimaxVersion } from './minimax.js'

const clientInfo = { name: 'dsh-p5-bots', version: '0.2.7' }

// How long each ACP step may take before the preflight says which step stalled. Measured on a slow proxied
// network the Cursor CLI needs ~1.5 s to initialize and 5-9 s (once 17 s) for its first model request.
const defaultLimits = { initialize: 30_000, models: 45_000, session: 60_000 }

const modelConfig = session => session.configOptions?.find(option =>
  option.category === 'model' && option.type === 'select')

const currentModel = session => modelConfig(session)?.currentValue ?? session.models?.currentModelId

const choicesOf = option => (option?.options ?? []).flatMap(item => item.options ?? [item])
const isToggle = value => /^(?:true|false|on|off|enabled|disabled)$/i.test(String(value))
// Cursor pads some display names with zero-width characters (Fast + U+200B); they only get in the way of labels.
const clean = value => typeof value === 'string' ? value.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim() : value

// Cursor reports an on/off "thinking" switch and the effort levels under the same thought_level category,
// and the switch comes first for Claude models. Effort levels are the select that offers more than on/off.
export const levelOption = options => options?.find(option => option.category === 'thought_level' &&
  option.type !== 'boolean' && choicesOf(option).some(choice => typeof choice.value === 'string' && !isToggle(choice.value)))

// Why a model has no effort levels, for the grey effort box. Only rows that list their own parameters (Cursor)
// can say so; for other ACP agents a model without levels keeps the plain one-level note of the client.
const effortHint = (row, efforts) => {
  if (efforts.length || !Array.isArray(row.configOptions)) return undefined
  return row.configOptions.some(option => option.category === 'thought_level')
    ? '该型号只有思考开关，没有力度档位' : '该型号没有可选的思考力度'
}

export function catalogRows(rows, active, currentConfig) {
  const advertised = rows.flatMap(row => {
    const variants = row.variants ?? row._meta?.variants
    if (!Array.isArray(variants)) return [row]
    const choices = variants.filter(item => typeof (item?.modelId ?? item?.value ?? item?.id) === 'string' &&
      typeof (item.effort ?? item.reasoningEffort) === 'string')
    return choices.length ? choices.map(item => ({ ...row, modelId: item.modelId ?? item.value ?? item.id,
      variant: { ...item, effort: item.effort ?? item.reasoningEffort,
        baseModelId: row.modelId ?? row.value, baseModelName: row.name } })) : [row]
  })
  return splitModelVariants(advertised.map(row => {
    const id = row.modelId ?? row.value
    const config = row.configOptions ?? (id === active ? currentConfig : undefined)
    const effort = levelOption(config)
    const efforts = choicesOf(effort)
      .filter(option => typeof option.value === 'string')
      .map(option => ({ id: option.value, label: clean(option.name) || option.value }))
    const { _meta, variant, thinkingEffort, reasoningEffort, baseModelId, baseModelName, isDefault } = row
    return { ...modelRow(id, clean(row.name) || undefined, efforts, effort?.currentValue ?? row.defaultEffort),
      ...(effortHint(row, efforts) ? { effortHint: effortHint(row, efforts) } : {}),
      _meta, variant, thinkingEffort, reasoningEffort, effort: row.effort, baseModelId, baseModelName, isDefault }
  }), active)
}

const normKey = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')

// 0.8.2 URI-encodes each segment of a model value. Decode only for validation and display.
function minimaxModelParts(value) {
  if (!safeMinimaxId(value) || value.length > 160) return
  const match = /^m:([A-Za-z0-9_%+.-]+):([A-Za-z0-9_%+.-]+):(?:u|v:([A-Za-z0-9_%+.-]+))$/.exec(value)
  if (!match) return
  try {
    const provider = decodeURIComponent(match[1])
    const model = decodeURIComponent(match[2])
    const variant = match[3] && decodeURIComponent(match[3])
    if (!/^[a-z0-9_-]{1,32}$/i.test(provider) || !safeMinimaxId(provider) ||
        !/^[a-z0-9][a-z0-9 ._+-]{0,63}$/i.test(model) || !safeMinimaxId(model) ||
        (variant && (!/^[a-z0-9][a-z0-9 ._+-]{0,31}$/i.test(variant) || !safeMinimaxId(variant)))) return
    return { model, variant }
  } catch { return undefined }
}
const minimaxLegacyModel = /^(?:[a-z0-9_-]{1,24}\/)?minimax[-_][a-z0-9.-]{1,40}$/i
const minimaxEffortValue = /^[a-z0-9][a-z0-9_.+-]{0,31}$/i
const safeMinimaxId = value => typeof value === 'string' && value === value.trim() && redactMinimaxText(value) === value
const minimaxEffortConfig = options => options?.find(option =>
  option?.id === 'thinkingEffort' && option.type === 'select' && option.category === 'thought_level')
const minimaxEfforts = (config, model) => {
  const pattern = minimaxModelParts(model) ? minimaxEffortValue : /^(?:none|minimal|low|medium|high|xhigh|max|auto)$/i
  return choicesOf(config).flatMap(option => safeMinimaxId(option?.value) && pattern.test(option.value)
    ? [{ id: option.value, label: option.value }] : [])
}

function minimaxModelRow(id, label, options) {
  const config = minimaxEffortConfig(options)
  const efforts = minimaxEfforts(config, id)
  return modelRow(id, label, efforts, efforts.find(option => option.id === config?.currentValue)?.id)
}

function minimaxCatalog(session) {
  const active = currentModel(session)
  const model = modelConfig(session)
  const models = new Map()
  for (const row of model ? choicesOf(model) : session.models?.availableModels ?? []) {
    const id = row?.value ?? row?.modelId
    if (!safeMinimaxId(id) || models.has(id)) continue
    const encoded = minimaxModelParts(id)
    if (!(encoded && model?.id === 'model') && !minimaxLegacyModel.test(id)) continue
    let label = id
    if (encoded) {
      const { model: modelId, variant } = encoded
      const name = typeof row.name === 'string' && row.name.split(' · ')[0].trim()
      const base = name && /^[a-z0-9 ._+-]{1,64}$/i.test(name) && safeMinimaxId(name) && normKey(name) === normKey(modelId) ? name : modelId
      label = variant ? `${base} · ${variant}` : base
    }
    models.set(id, minimaxModelRow(id, label, id === active ? session.configOptions : undefined))
  }
  return { models: [...models.values()], ...(models.has(active) ? { defaultModel: active } : {}) }
}

function mergeCatalogs(fromConfig, fromAvailable) {
  const consumed = new Set()
  const models = []
  const idMap = new Map()
  const configIds = new Set(fromConfig.models.map(row => row.id))
  for (const cfg of fromConfig.models) {
    // Similar IDs or identical labels can belong to distinct models (e.g. a preview).
    // Only use normalization for inferred families whose effort IDs confirm the original wire prefix.
    const exact = fromAvailable.models.findIndex((avail, index) => !consumed.has(index) && avail.id === cfg.id)
    const index = exact >= 0 ? exact : fromAvailable.models.findIndex((avail, index) =>
      !consumed.has(index) && !configIds.has(avail.id) && (
        avail.efforts.some(opt => opt.modelId === cfg.id) ||
        (normKey(avail.id) === normKey(cfg.id) && avail.efforts.length > 0 &&
          avail.efforts.every(opt => opt.modelId === `${cfg.id}-${opt.id}`))
      ))
    if (index >= 0) {
      const match = fromAvailable.models[index]
      consumed.add(index)
      if (match.efforts.length > 0) {
        const defaultEffort = cfg.defaultEffort && match.efforts.some(opt => opt.id === cfg.defaultEffort)
          ? cfg.defaultEffort
          : match.defaultEffort
        const merged = {
          ...match,
          id: cfg.id,
          label: match.label || cfg.label,
          ...(defaultEffort ? { defaultEffort } : {})
        }
        idMap.set(match.id, merged.id)
        models.push(merged)
        continue
      }
    }
    models.push(cfg)
  }
  for (let i = 0; i < fromAvailable.models.length; i++) {
    if (!consumed.has(i)) models.push(fromAvailable.models[i])
  }
  const defaultModel = models.some(item => item.id === fromConfig.defaultModel)
    ? fromConfig.defaultModel
    : (idMap.get(fromAvailable.defaultModel) ?? fromAvailable.defaultModel ?? fromConfig.defaultModel)
  return { models, defaultModel }
}

export function advertised(session) {
  const config = modelConfig(session)
  const available = Array.isArray(session.models?.availableModels) ? session.models.availableModels : []
  if (!config) return catalogRows(available, currentModel(session), session.configOptions)
  const configRows = (config.options ?? []).flatMap(row => row.options ?? [row])
  const fromConfig = catalogRows(configRows, currentModel(session), session.configOptions)
  if (!available.length) return fromConfig
  const fromAvailable = catalogRows(available, session.models?.currentModelId ?? currentModel(session), undefined)
  return mergeCatalogs(fromConfig, fromAvailable)
}

const timedOut = error => error instanceof Error && /^RPC .+ 超时$/.test(error.message)
const unsupportedMethod = error => /method not found|\(-32601\)|unsupported/i.test(String(error?.remoteMessage ?? '') + String(error?.message ?? ''))

export function createAcpTransport({ jobs, limits: overrides, report = silent }) {
  const limits = { ...defaultLimits, ...overrides }
  const nameOf = connection => cliLabels[connection.cli] ?? connection.cli

  // An RPC that ran out of time becomes a preflight timeout that names the step instead of a generic failure.
  async function step(label, limit, request) {
    try { return await request }
    catch (error) { throw timedOut(error) ? stepTimeout(label, limit) : error }
  }

  async function open(connection, callbacks, cwd, terminators, extraArgs = []) {
    const { command, prefix, home, signal } = connection
    signal?.throwIfAborted()
    const job = jobs.spawn(command, [...prefix, ...home.acpArgs, ...extraArgs], { cwd, env: home.env }, terminators)
    job.child.stderr.resume()
    if (!terminators && signal) {
      const stop = () => { void job.stop().catch(() => {}) }
      signal.addEventListener('abort', stop, { once: true })
      const detach = () => signal.removeEventListener('abort', stop)
      void job.exited.then(detach, detach)
    }
    const peer = new RpcPeer(job.child, { versioned: true, report: connection.cli === 'minimax' ? silent : report, ...callbacks })
    try {
      // Without this opt-in Cursor only offers one fixed variant per model and refuses to change the reasoning effort.
      const clientCapabilities = connection.cli === 'cursor' ? { _meta: { parameterizedModelPicker: true } }
        : connection.cli === 'minimax' ? { fs: { readTextFile: false, writeTextFile: false }, terminal: false } : {}
      const capabilities = await step(`启动 ${nameOf(connection)} 并完成握手`, limits.initialize,
        peer.request('initialize', { protocolVersion: 1, clientCapabilities, clientInfo }, limits.initialize))
      if (capabilities?.protocolVersion !== 1) throw new RuntimeFault('wire-unsupported', 'ACP 协议版本不支持')
      // A newer handshake is not a gate any more: only a different agent or a version below the minimum is refused.
      const handshake = versionTuple(capabilities.agentInfo?.version)
      if (connection.cli === 'minimax' && (capabilities.agentInfo?.name !== 'minimax-code' ||
          (handshake && compareVersions(handshake.tuple, minimaxMinimum) < 0))) {
        throw new RuntimeFault('unsupported-version', `MiniMax Code ACP 握手不是受支持的 ${minimaxVersion} 或更新版本`)
      }
      return { job, peer, capabilities }
    } catch (error) {
      await job.stop()
      throw error
    }
  }

  const newSession = (connection, peer, params) => step(`创建 ${nameOf(connection)} 会话`, limits.session,
    peer.request('session/new', params, limits.session))

  async function cursorModels(connection, peer, session) {
    const reply = await step(`读取 ${nameOf(connection)} 型号列表`, limits.models,
      peer.request('cursor/list_available_models', {}, limits.models))
    if (!Array.isArray(reply?.models)) throw new Error('Cursor models missing')
    return catalogRows(reply.models, currentModel(session ?? {}) ?? 'default', session?.configOptions)
  }

  async function providerModels(connection, peer, session) {
    if (connection.cli === 'minimax') return minimaxCatalog(session)
    if (connection.cli !== 'cursor') return advertised(session)
    try {
      return await cursorModels(connection, peer, session)
    } catch (error) {
      if (['needs-login', 'cli-timeout'].includes(providerFault(error).code)) throw error
      return advertised(session)
    }
  }

  async function catalog(connection) {
    const { job, peer } = await open(connection, { notice() {}, serverRequest() { throw new Error('unexpected request') } },
      connection.home.home)
    try {
      if (connection.cli === 'cursor') {
        // The model list is answered before any session exists. Skipping session/new avoids its ~5 s startup.
        try { return await cursorModels(connection, peer) }
        catch (error) { if (!unsupportedMethod(error)) throw error }
      }
      const session = await newSession(connection, peer, { cwd: connection.home.home, mcpServers: [] })
      try {
        const catalog = await providerModels(connection, peer, session)
        if (connection.cli === 'minimax') {
          // The disposable catalog session can select each advertised variant without prompting or changing the member's selection.
          for (const [index, row] of catalog.models.entries()) {
            if (row.id === catalog.defaultModel || !minimaxModelParts(row.id)) continue
            const selected = await peer.request('session/set_config_option', {
              sessionId: session.sessionId, configId: 'model', value: row.id
            }, limits.models)
            if (currentModel(selected ?? {}) !== row.id) throw new RuntimeFault('model-rejected', 'MiniMax Code 未确认所选型号')
            catalog.models[index] = minimaxModelRow(row.id, row.label, selected.configOptions)
          }
        }
        return catalog
      } finally {
        if (connection.cli === 'minimax' && typeof session?.sessionId === 'string') {
          await peer.request('session/close', { sessionId: session.sessionId }, limits.models)
        }
      }
    } finally { await job.stop() }
  }

  async function setOptions(peer, sessionId, session, model, effort, minimax) {
    const mode = !minimax && session.modes?.availableModes?.find(mode => mode.id === 'default')
    if (mode && session.modes.currentModeId !== mode.id) {
      await peer.request('session/set_mode', { sessionId, modeId: mode.id })
    }
    let active = currentModel(session)
    let options = session.configOptions
    if (minimax && model && !minimaxCatalog(session).models.some(row => row.id === model)) {
      throw new RuntimeFault('model-unavailable', '所选模型当前不可用')
    }
    if (model && model !== active) {
      const config = modelConfig(session)
      const updated = config
        ? await peer.request('session/set_config_option', { sessionId, configId: config.id, value: model })
        : await peer.request('session/set_model', { sessionId, modelId: model })
      const updatedModel = currentModel(updated ?? {})
      if (minimax && updatedModel !== model) throw new RuntimeFault('model-rejected', 'MiniMax Code 未确认所选型号')
      const updatedEffort = levelOption(updated?.configOptions)?.currentValue
      if (updatedModel && updatedEffort && model.startsWith(updatedModel + '-') && model.endsWith('-' + updatedEffort)) {
        active = model
      } else {
        active = updatedModel ?? model
      }
      options = minimax ? updated?.configOptions : updated?.configOptions ?? options
    }
    if (effort) {
      const config = minimax ? minimaxEffortConfig(options) : levelOption(options)
      if (!config || (minimax && !minimaxEfforts(config, active).some(option => option.id === effort))) {
        throw new RuntimeFault('effort-unavailable', 'ACP 会话未开放该思考力度')
      }
      if (config.currentValue !== effort) {
        const updated = await peer.request('session/set_config_option', { sessionId, configId: config.id, value: effort })
        if (minimax && minimaxEffortConfig(updated?.configOptions)?.currentValue !== effort) {
          throw new RuntimeFault('effort-unavailable', 'MiniMax Code 未确认所选思考力度')
        }
      }
    }
    const actualEffort = effort ?? (minimax ? minimaxEffortConfig(options) : levelOption(options))?.currentValue
    return { model: active, effort: actualEffort, options }
  }

  async function run(connection, turn, input) {
    const compact = turn.cliCommand?.name === 'compact'
    let sessionId
    let replaying = true
    let ownedSession = false
    const pendingMenus = new Map()
    let compactOutput = ''
    let limited
    let lastAcpContext
    let list
    let reportedModel
    const perm = turn.permission ?? (turn.isReadOnly ? 'read-only' : 'ask')
    const minimax = connection.cli === 'minimax'
    const toolIds = new Map()
    const toolId = remote => {
      if (typeof remote !== 'string' || toolIds.size >= 160 && !toolIds.has(remote)) return undefined
      if (!toolIds.has(remote)) toolIds.set(remote, `minimax-tool-${toolIds.size + 1}`)
      return toolIds.get(remote)
    }
    const toolKind = kind => ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'].includes(kind) ? kind : 'other'
    const nativeMode = minimax && Object.hasOwn(minimaxPermissionModes, perm) && minimaxPermissionModes[perm]
    if (minimax && !nativeMode) throw new RuntimeFault('configuration-unsupported', 'MiniMax 0.8.2 原生不支持此权限档位')
    const nativeFullAccess = connection.cli === 'antigravity' && perm === 'full-access'
    const extraArgs = nativeFullAccess ? ['--dangerously-skip-permissions'] : []
    const { peer, capabilities } = await open(connection, {
      notice(method, params) {
        if (method !== 'session/update') return
        const value = params.update
        if (minimax && value?.sessionUpdate === 'available_commands_update' &&
            Array.isArray(value.availableCommands) && typeof params.sessionId === 'string' &&
            (!sessionId || params.sessionId === sessionId)) {
          const rows = value.availableCommands.filter(row => row?.name === 'compact' &&
            typeof row.description === 'string' && !/\[skill\]/i.test(row.description)).slice(0, 1)
          if (ownedSession) turn.noteCliCommands?.(sessionId, rows)
          else if (pendingMenus.size < 8 || pendingMenus.has(params.sessionId)) pendingMenus.set(params.sessionId, rows)
        }
        if (!minimax && value?.sessionUpdate === 'available_commands_update' && (!sessionId || params.sessionId === sessionId)) {
          noteAcpCommands(connection.cli, value.availableCommands)
        }
        if (replaying || params.sessionId !== sessionId) return
        turn.activity?.()
        if (compact) {
          if (value?.sessionUpdate === 'agent_message_chunk' && value.content?.type === 'text' && typeof value.content.text === 'string') {
            compactOutput = (compactOutput + value.content.text).slice(0, 4097)
          }
          return
        }
        if (minimax) {
          if (value?.sessionUpdate === 'usage_update') lastAcpContext = minimaxContext(value)
          if (value?.sessionUpdate === 'tool_call' || value?.sessionUpdate === 'tool_call_update') {
            const id = toolId(value.toolCallId)
            const state = ['pending', 'in_progress', 'completed', 'failed'].includes(value.status) ? value.status : 'pending'
            const { detail } = minimaxToolTarget(value, turn.cwd)
            if (id) turn.tool({ id, tool: 'MiniMax 工具', kind: toolKind(value.kind), state, ...(detail ? { detail } : {}) },
              { startsCall: value.sessionUpdate === 'tool_call' })
          }
          if (value?.content?.type === 'text' && typeof value.content.text === 'string') {
            if (value.sessionUpdate === 'agent_message_chunk') turn.text(value.content.text)
            if (value.sessionUpdate === 'agent_thought_chunk') turn.reasoning?.(value.content.text, { form: 'raw' })
          }
          return
        }
        if (value?.sessionUpdate === 'config_option_update') {
          reportedModel = currentModel(value) ?? reportedModel
          const effort = levelOption(value.configOptions)?.currentValue
          if (reportedModel) turn.model?.(reportedModel, catalogModelDisplay(turn.selection, list, reportedModel, effort))
        }
        if (connection.cli === 'antigravity' && value?.sessionUpdate === 'usage_update') {
          const sample = contextFromAcpUsageUpdate(value)
          if (sample) {
            lastAcpContext = sample
            turn.usage?.(sample)
          }
        }
        if (value?.sessionUpdate === 'agent_thought_chunk' && value.content?.type === 'text') {
          turn.reasoning?.(value.content.text, { form: 'raw' })
        }
        if (value?.sessionUpdate === 'agent_message_chunk' && value.content?.type === 'text') {
          if (/^\s*⚠\s*(?:Individual quota|Quota|Usage limit)/i.test(value.content.text)) limited = true
          else turn.text(value.content.text)
        }
        if (value?.sessionUpdate === 'tool_call' || value?.sessionUpdate === 'tool_call_update') {
          if (value.sessionUpdate === 'tool_call' && nativeFullAccess) {
            turn.auditAutoAllow?.({
              callId: value.toolCallId,
              tool: safeDetail(value.kind ?? value.title ?? '工具'),
              detail: safeDetail(value.title ?? value.kind),
              reason: '完全权限'
            })
          }
          const name = value.title ?? value.kind
          turn.tool({ id: value.toolCallId, ...(name ? { tool: safeDetail(name) } : {}),
            kind: value.kind, state: value.status ?? 'pending' }, { startsCall: value.sessionUpdate === 'tool_call' })
        }
      },
      async serverRequest(method, params, request) {
        if (method !== 'session/request_permission' || params.sessionId !== sessionId || replaying) {
          throw new Error('Unexpected ACP permission')
        }
        if (turn.isSteerRestart?.()) return { outcome: { outcome: 'cancelled' } }
        const options = Array.isArray(params.options) ? params.options : []
        const tc = params.toolCall ?? {}
        if (minimax) {
          const once = kind => {
            const rows = options.filter(option => option?.kind === kind)
            const id = rows[0]?.optionId
            return rows.length === 1 && typeof id === 'string' && id && options.filter(row => row?.optionId === id).length === 1 ? id : undefined
          }
          const allow = once('allow_once')
          const signal = request.signal
          const tool = toolKind(tc.kind)
          const callId = toolId(tc.toolCallId)
          const { paths, command, detail } = minimaxToolTarget(tc, turn.cwd)
          let accepted = false
          if (!detail || !allow) {
            await turn.ask({ callId, tool, detail: detail ? '缺少允许一次选项' : '信息不足：未提供路径或命令', signal, deny: true })
          } else if (perm === 'full-access') {
            accepted = true
          } else {
            // Classify the real targets before redacting their displayed representations.
            const verdict = evaluatePermission({ permission: perm, cwd: turn.cwd, tool, paths, command })
            const outside = paths.some(path => !isPathInsideWorkspace(turn.cwd, path))
            accepted = !outside && verdict.decision === 'auto-allow' || (verdict.decision !== 'deny' &&
              await turn.ask({ callId, tool, detail, signal, required: true }))
          }
          const optionId = accepted ? allow : once('reject_once')
          return { outcome: !turn.isSteerRestart?.() && !turn.signal.aborted && !signal?.aborted && optionId
            ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
        }
        const locations = Array.isArray(tc.locations) ? tc.locations.map(loc => loc?.path).filter(Boolean) : []
        const raw = tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {}
        const rawPaths = [raw.file_path, raw.path, raw.target_path, raw.filePath].filter(v => typeof v === 'string' && v.trim())
        const paths = [...locations, ...rawPaths]
        const command = typeof raw.command === 'string' ? raw.command : undefined
        const available = kind => options.find(option => option?.kind === kind && typeof option.optionId === 'string' && option.optionId)
        const accepted = await turn.ask({
          requestId: request.id, callId: tc.toolCallId ?? String(request.id),
          tool: tc.kind ?? '工具请求', detail: command ?? paths[0] ?? tc.title,
          paths, command, signal: request.signal
        })
        const selected = available(accepted ? 'allow_once' : 'reject_once')
        return { outcome: !turn.isSteerRestart?.() && !turn.signal.aborted && !request.signal?.aborted && selected
          ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' } }
      },
      onServerReply() { turn.steerReady?.() }
    }, turn.cwd, turn.terminate, extraArgs)

    const tasks = turn.tasks?.acp(capabilities.agentCapabilities?.mcpCapabilities)
    const params = { cwd: turn.cwd, mcpServers: tasks ? [tasks] : [] }
    let session
    const canResume = capabilities.agentCapabilities?.sessionCapabilities?.resume
    const canLoad = capabilities.agentCapabilities?.loadSession === true
    if (turn.session) {
      sessionId = turn.session
      if ((minimax || turn.continuation) && !canResume && !canLoad) {
        throw new RuntimeFault('session-recovery-unsupported', 'ACP 运行时未声明支持恢复旧会话')
      }
      session = await peer.request(canResume ? 'session/resume' : 'session/load', { ...params, sessionId }, limits.session)
      if ((compact || turn.continuation) && session?.sessionId !== undefined && session.sessionId !== sessionId) {
        throw new RuntimeFault('session-recovery-unsupported', 'ACP 未恢复原会话，未发起续答')
      }
    } else {
      session = await peer.request('session/new', params, limits.session)
      sessionId = session.sessionId
      if (!minimax) turn.saveSession(sessionId)
    }
    if (minimax && (typeof sessionId !== 'string' || !sessionId)) {
      throw new RuntimeFault('wire-unsupported', 'MiniMax Code 未返回有效会话标识')
    }
    session ??= {}
    // A resumed session may report the previous turn's selections as current.
    // Resolve "default" against the fresh session catalog prepared by preflight.
    list = compact ? { models: [] } : connection.catalog ?? await providerModels(connection, peer, session)
    const choice = connection.apiModel && !turn.selection.model ? { ...turn.selection, model: connection.apiModel } : turn.selection
    const model = compact ? undefined : choice.model === connection.apiModel && connection.apiModel
      ? connection.apiModel
      : resolveModel(minimax ? { ...choice, effort: undefined } : choice, list.models, list.defaultModel)
    const active = compact ? {} : await setOptions(peer, sessionId, session, model, separateEffort(choice, list, true), minimax)
    if (minimax) {
      const updated = await peer.request('session/set_config_option', { sessionId, configId: 'permissionMode', value: nativeMode }, limits.session)
      const confirmed = Array.isArray(updated?.configOptions) ? updated.configOptions.filter(option => option?.id === 'permissionMode') : []
      if (confirmed.length !== 1 || confirmed[0].currentValue !== nativeMode) {
        throw new RuntimeFault('permission-unconfirmed', 'MiniMax Code 未确认所选权限档位')
      }
      if (!turn.session) turn.saveSession(sessionId)
      ownedSession = true
      if (pendingMenus.has(sessionId)) turn.noteCliCommands?.(sessionId, pendingMenus.get(sessionId))
      pendingMenus.clear()
    }
    reportedModel = active.model ?? (turn.session ? undefined : model)
    if (minimax) {
      const row = list.models.find(item => item.id === reportedModel)
      if (row) {
        const confirmed = minimaxModelRow(row.id, row.label, active.options)
        const effort = confirmed.efforts.find(option => option.id === active.effort)?.id
        turn.model?.(reportedModel, { label: row.label, ...(effort ? { effort, effortLabel: effort } : {}) })
      }
    } else if (reportedModel) turn.model?.(reportedModel, catalogModelDisplay(choice, list, reportedModel, active.effort))
    replaying = false
    turn.signal.throwIfAborted()
    let promptActive = false
    let cancelSent = false
    let nativeSteer = minimax
    const cancel = () => {
      if (!promptActive || cancelSent) return false
      cancelSent = true
      peer.send({ method: 'session/cancel', params: { sessionId } })
      return true
    }
    const cancelOnAbort = () => { if (!turn.isSteerRestart?.()) cancel() }
    turn.signal.addEventListener('abort', cancelOnAbort, { once: true })
    try {
      const supportsImages = capabilities.agentCapabilities?.promptCapabilities?.image === true
      const prompt = await prepareAttachmentInput(turn, compact ? input : literalChat(input), supportsImages ? (file, data) => ({
        type: 'image', mimeType: file.mime, data: data.toString('base64')
      }) : undefined)
      if (compact) turn.verifyCommand?.()
      turn.signal.throwIfAborted()
      const pending = peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt.text }, ...prompt.images] }, turn.signal)
      promptActive = true
      if (!compact) turn.setSteer?.(({ id, text, plain }) => {
        if (!promptActive) return 'next'
        if (peer.serverRequestPending) return 'held'
        if (!nativeSteer || !plain) return canResume || canLoad ? 'restart' : 'next'
        return peer.request('mcode/session/steer', { sessionId, text: literalChat(text), clientRequestId: id }, 5_000)
          .then(response => typeof response?.turnId === 'string' && response.turnId && response.mode === 'steered'
            ? 'accepted' : 'uncertain', error => {
            if (error.remoteReason === 'turn-awaiting-decision') return 'waiting'
            if (['prompt-turn-stopping', 'prompt-turn-settling'].includes(error.remoteReason)) return 'next'
            if (error.remoteCode === -32601) {
              nativeSteer = false
              return canResume || canLoad ? 'restart' : 'next'
            }
            if (error.remoteCode === -32602 && [
              'The active ACP prompt Turn changed before steering was admitted.',
              'Steering requires an admitted, active ACP prompt Turn for this Session.'
            ].includes(error.remoteMessage)) return 'next'
            return 'uncertain'
          })
      }, (!canResume && !canLoad) ? undefined : () => {
        if (!promptActive) return false
        // Permission replies must be written before the cancellation notification.
        void peer.drainServerRequests().then(cancel).catch(() => {})
        return true
      })
      const result = await pending
      promptActive = false
      if (compact) {
        turn.signal.throwIfAborted()
        if (result?.stopReason !== 'end_turn') throw new RuntimeFault('turn-incomplete', 'MiniMax 压缩回合未正常结束')
        if (compactOutput === 'No compaction is needed for this conversation yet.') turn.text(noCompactionNeeded)
        else if (/^Compaction completed\.(?:\nMessages: [\d,.]+ \u2192 [\d,.]+)?(?:\nTokens: [\d,.]+ \u2192 [\d,.]+)?$/u.test(compactOutput)) {
          turn.notice?.({ kind: 'compact' })
          turn.text('当前会话已压缩。')
        } else throw new RuntimeFault('cli-command-unconfirmed', 'MiniMax 未确认当前会话的压缩结果')
        return
      }
      if (['cancelled', 'end_turn'].includes(result?.stopReason)) turn.confirmSteerStop?.()
      turn.signal.throwIfAborted()
      if (result?.usage || lastAcpContext) {
        protect(report, 'acp/usage', () => {
          // MiniMax's per-turn bucket semantics still need an authenticated capture.
          const usage = !minimax && result?.usage ? fromAcpUsage(result.usage, connection.cli) : null
          const context = minimax || connection.cli === 'antigravity' ? lastAcpContext : null
          const payload = usage ? { ...usage, ...context } : context
          if (payload) turn.usage?.(payload)
        })()
      }
      if (limited) throw new RuntimeFault('rate-limited', 'Antigravity 订阅额度已用尽')
      if (result.stopReason !== 'end_turn') throw new RuntimeFault('turn-incomplete', 'ACP 回合未正常结束')
    } finally {
      promptActive = false
      turn.setSteer?.()
      turn.signal.removeEventListener('abort', cancelOnAbort)
      replaying = true
    }
  }
  return { catalog, run }
}
