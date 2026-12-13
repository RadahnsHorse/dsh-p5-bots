import { RpcPeer } from '../../runtime/rpc.js'
import { protect, silent } from './host-guard.js'
import { RuntimeFault, providerFault } from './errors.js'
import { catalogModelDisplay, isCliModelId } from './capabilities.js'
import { modelRow, resolveModel, separateEffort } from './models.js'
import { splitModelVariants } from './model-variants.js'
import { acceptedSkillFile, skillRoots } from './skills.js'
import { prepareAttachmentInput } from './turn-attachments.js'
import { createCodexTurnUsageTracker } from './usage.js'
import { taskMcpName } from '../chat/task-contract.js'
import { noCompactionNeeded } from './cli-commands.js'

const identity = { name: 'dsh-p5-bots', version: '0.2.0' }
const approvals = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'])
const toolTypes = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'])

function apiConfig(env) {
  // Define an explicit Responses provider so Codex uses the relay's HTTP stream.
  const provider = {
    name: 'DSH custom endpoint', base_url: env.OPENAI_BASE_URL,
    env_key: 'OPENAI_API_KEY', wire_api: 'responses', supports_websockets: false
  }
  return ['-c', 'model_provider="p5_relay"', ...Object.entries(provider).flatMap(([key, value]) =>
    ['-c', 'model_providers.p5_relay.' + key + '=' + JSON.stringify(value)])]
}

export function createCodexTransport({ jobs, report = silent }) {
  async function open(connection, callbacks, cwd, terminators, tasks) {
    const { command, prefix, home, signal } = connection
    signal?.throwIfAborted()
    const overrides = connection.authMode === 'api' ? apiConfig(home.env) : []
    if (tasks) {
      const key = 'mcp_servers.' + taskMcpName
      overrides.push('-c', key + '.url=' + JSON.stringify(tasks.url),
        '-c', key + '.bearer_token_env_var=' + JSON.stringify(tasks.tokenVar))
    }
    const job = jobs.spawn(command, [...prefix, 'app-server', '--listen', 'stdio://', ...overrides],
      { cwd, env: home.env }, terminators)
    job.child.stderr.resume()
    if (!terminators && signal) {
      const stop = () => { void job.stop().catch(() => {}) }
      signal.addEventListener('abort', stop, { once: true })
      const detach = () => signal.removeEventListener('abort', stop)
      void job.exited.then(detach, detach)
    }
    const peer = new RpcPeer(job.child, { versioned: false, report, ...callbacks })
    try {
      await peer.request('initialize', { clientInfo: identity, capabilities: { experimentalApi: true } })
      peer.send({ method: 'initialized' })
      if (connection.authMode !== 'api') {
        const { account } = await peer.request('account/read', { refreshToken: false })
        if (connection.authMode === 'local') {
          if (!account && !Object.hasOwn(home.env, 'OPENAI_API_KEY')) {
            throw new RuntimeFault('needs-config', '请在本机 Codex 配置 OAuth 或 API Key')
          }
        } else if (account?.type !== 'chatgpt') {
          throw new RuntimeFault('needs-login', '请在插件的 Codex 主页登录 ChatGPT 订阅')
        }
      }
      return { job, peer }
    } catch (error) {
      await job.stop()
      throw error
    }
  }

  // Only the binary's static catalog is reusable. Always query the account afresh.
  let bundled
  async function bundledModels(connection) {
    const key = JSON.stringify([connection.command, connection.prefix, connection.version])
    if (connection.version && bundled?.key === key) return bundled.rows
    try {
      const { code, output } = await jobs.capture(connection.command, [...connection.prefix, 'debug', 'models', '--bundled'],
        connection.home, { signal: connection.signal, timeout: 4000, stdoutOnly: true, maxOutput: 8 * 1024 * 1024 })
      if (code !== 0) return []
      const models = JSON.parse(output).models
      if (!Array.isArray(models)) return []
      const rows = models.filter(row => row?.visibility === 'list' && isCliModelId(row.slug))
        .map(({ slug, display_name, supported_reasoning_levels, default_reasoning_level, input_modalities }) =>
          ({ slug, display_name, supported_reasoning_levels, default_reasoning_level, input_modalities }))
      bundled = { key, rows }
      return rows
    } catch {
      connection.signal?.throwIfAborted()
      return [] // Older CLIs may not implement this optional command.
    }
  }

  async function modelCatalog(peer, connection, modalities, selection) {
    const models = []
    const seen = new Set()
    let selected
    let cursor = null
    do {
      const page = await peer.request('model/list', { cursor, limit: 100, includeHidden: true })
      for (const item of page.data ?? []) {
        const id = item.model ?? item.id
        if (Array.isArray(item.inputModalities)) modalities?.set(id, item.inputModalities)
        seen.add(id)
        if (item.hidden || !id) continue
        const efforts = (item.supportedReasoningEfforts ?? []).map(({ reasoningEffort }) => reasoningEffort)
        models.push(modelRow(id, item.displayName, efforts, item.defaultReasoningEffort))
        if (item.isDefault) selected = id
      }
      if (page.nextCursor === cursor) break
      cursor = page.nextCursor
    } while (cursor && models.length < 500)
    // Account metadata wins, including explicit exclusions. Never change the default.
    if (connection.authMode !== 'api' && (!selection || (selection.model && !seen.has(selection.model) && !selection.customModel))) {
      for (const row of await bundledModels(connection)) {
        const id = row.slug
        if (seen.has(id)) continue
        seen.add(id)
        const efforts = Array.isArray(row.supported_reasoning_levels)
          ? row.supported_reasoning_levels.map(level => level?.effort).filter(isCliModelId) : []
        const label = typeof row.display_name === 'string' ? row.display_name : id
        models.push(modelRow(id, label + '（CLI 内置，账号未确认）', efforts,
          efforts.includes(row.default_reasoning_level) ? row.default_reasoning_level : undefined))
        if (Array.isArray(row.input_modalities)) modalities?.set(id, row.input_modalities)
      }
    }
    return splitModelVariants(models, selected)
  }

  async function catalog(connection) {
    const { job, peer } = await open(connection, { notice() {}, serverRequest() { throw new Error('unexpected request') } },
      connection.home.home)
    try { return await modelCatalog(peer, connection) }
    finally { await job.stop() }
  }

  async function run(connection, turn, input) {
    const command = turn.cliCommand?.name
    let threadId
    let turnId
    let turnStarted = false
    let finished = false
    const earlyCompletions = new Map()
    const commandItems = new Map()
    const reviewIdentity = command === 'review' ? Promise.withResolvers() : undefined
    let finish
    const completion = new Promise(resolve => {
      finish = result => {
        finished = true
        resolve(result)
      }
    })
    let visible
    let effort
    const usageTracker = createCodexTurnUsageTracker()
    const pendingUsageEvents = []
    const handleTokenUsage = protect(report, 'codex/usage', params => {
      if (!turnStarted) {
        usageTracker.seedBaseline(params.tokenUsage)
        return
      }
      if (!turnId) {
        pendingUsageEvents.push(params)
        return
      }
      if (params.turnId && params.turnId !== turnId) {
        usageTracker.seedBaseline(params.tokenUsage)
        return
      }
      const nextUsage = usageTracker.update(params.tokenUsage)
      if (nextUsage) turn.usage?.(nextUsage)
    })
    const perm = turn.permission ?? (turn.isReadOnly ? 'read-only' : 'ask')
    const { peer, job } = await open(connection, {
      notice(method, params) {
        if (method === 'thread/tokenUsage/updated' && (!threadId || params.threadId === threadId)) {
          handleTokenUsage(params)
          return
        }
        if (!threadId || params.threadId !== threadId || (turnId && params.turnId && params.turnId !== turnId)) return
        if (command) {
          if (!turnStarted) return
          if (command === 'compact' && method === 'turn/started' && !turnId && typeof params.turn?.id === 'string') {
            turnId = params.turn.id
            if (earlyCompletions.has(turnId)) finish(earlyCompletions.get(turnId))
          }
          if (method === 'item/completed' && typeof params.turnId === 'string' && commandItems.size < 8) {
            if (command === 'compact' && params.item?.type === 'contextCompaction') commandItems.set(params.turnId, true)
            if (command === 'review' && params.item?.type === 'exitedReviewMode' && typeof params.item.review === 'string') {
              commandItems.set(params.turnId, params.item.review)
            }
          }
          if (method !== 'turn/completed' && (!turnId || params.turnId !== turnId)) return
        }
        turn.activity?.()
        if (method === 'model/rerouted') turn.model?.(params.toModel, catalogModelDisplay(turn.selection, visible, params.toModel, effort))
        if (!command && method === 'item/agentMessage/delta') turn.text(params.delta)
        if (method === 'error' && params.willRetry) {
          turn.notice?.({ kind: 'retry', detail: [params.error?.message, params.error?.additionalDetails].filter(Boolean).join(' · ') })
        }
        if (!command && method === 'item/completed' && params.item?.type === 'contextCompaction') turn.notice?.({ kind: 'compact' })
        if (method === 'turn/completed' && turnStarted && typeof params.turn?.id === 'string') {
          if (params.turn.id === turnId) finish(params.turn)
          else if (!turnId && earlyCompletions.size < 8) earlyCompletions.set(params.turn.id, params.turn)
        }
        if ((method === 'item/started' || method === 'item/completed') && toolTypes.has(params.item?.type)) {
          if (method === 'item/started' && perm === 'full-access' && (params.item.type === 'commandExecution' || params.item.type === 'fileChange')) {
            const detail = typeof params.item.command === 'string' ? params.item.command : (params.item.path ?? params.item.type)
            turn.auditAutoAllow?.({ callId: params.item.id, tool: params.item.type, detail, reason: '完全权限' })
          }
          const { id, type, status, exitCode, changes } = params.item
          const startsCall = method === 'item/started'
          const failed = status === 'failed' || status === 'declined' || (Number.isInteger(exitCode) && exitCode !== 0)
          turn.tool({ id, tool: type,
            state: startsCall ? 'running' : failed ? 'failed' : 'completed',
            ...(type === 'fileChange' && Array.isArray(changes) ? { fileCount: changes.length } : {}) },
          { startsCall })
        }
      },
      async serverRequest(method, params, request) {
        if (!approvals.has(method) || params.threadId !== threadId || (turnId && params.turnId && params.turnId !== turnId)) {
          throw new Error('Unexpected Codex approval')
        }
        if (command) {
          // A request can arrive before review/start returns the authoritative turn ID.
          const confirmed = turnStarted ? await reviewIdentity?.promise : undefined
          if (!confirmed || confirmed !== params.turnId || finished) throw new Error('Unexpected Codex approval')
          if (request.signal.aborted || turn.signal.aborted) return { decision: 'cancel' }
        }
        const rawChanges = Array.isArray(params.changes) ? params.changes : Array.isArray(params.files) ? params.files : []
        const paths = rawChanges.map(item => typeof item === 'string' ? item : item?.path ?? item?.filePath).filter(Boolean)
        if (typeof params.path === 'string' && params.path.trim()) paths.push(params.path.trim())
        const shellCommand = typeof params.command === 'string' ? params.command : undefined
        const detail = shellCommand ?? paths[0] ?? params.reason
        const allowed = await turn.ask({
          requestId: request.id, callId: params.itemId ?? String(request.id), tool: method,
          detail, paths, command: shellCommand, signal: request.signal
        })
        return { decision: turn.signal.aborted || turn.isSteerRestart?.() ? 'cancel' : allowed ? 'accept' : 'decline' }
      },
      onServerReply() { turn.steerReady?.() }
    }, turn.cwd, turn.terminate, turn.tasks)

    job.exited.then(() => finish(undefined), () => finish(undefined))
    const modalities = new Map()
    visible = command ? { models: [] } : await modelCatalog(peer, connection, modalities, turn.selection)
    const model = command ? undefined : connection.apiModel && (!turn.selection.model || turn.selection.model === connection.apiModel)
      ? connection.apiModel
      : resolveModel(turn.selection, visible.models, visible.defaultModel, true)
    if (!command) effort = separateEffort(turn.selection, visible, true)
    const policy = perm === 'full-access'
      ? { cwd: turn.cwd, sandbox: 'danger-full-access', approvalPolicy: 'never' }
      : perm === 'workspace-write'
        ? { cwd: turn.cwd, sandbox: 'workspace-write', approvalPolicy: 'on-request' }
        : { cwd: turn.cwd, sandbox: 'read-only', approvalPolicy: perm === 'read-only' ? 'never' : 'on-request' }
    turn.signal.throwIfAborted()
    const threadPolicy = { ...policy, ...(turn.taskInstructions ? { developerInstructions: turn.taskInstructions } : {}) }
    const response = turn.session
      ? await peer.request('thread/resume', { threadId: turn.session, ...threadPolicy })
      : await peer.request('thread/start', { ...threadPolicy, model, ...(turn.ephemeral ? { ephemeral: true } : {}) })
    threadId = response.thread.id
    if ((command || turn.continuation) && threadId !== turn.session) {
      throw new RuntimeFault('session-recovery-unsupported', 'Codex 未恢复原会话，未发起续答')
    }
    turn.saveSession(threadId)
    const actualModel = model ?? response.model
    turn.model?.(actualModel, catalogModelDisplay(turn.selection, visible, actualModel, effort))
    if (command) {
      turn.verifyCommand?.()
      turn.signal.throwIfAborted()
      turnStarted = true
      const cancelCommand = () => {
        if (turnId && !finished) void peer.request('turn/interrupt', { threadId, turnId }, 1800).catch(() => {})
      }
      turn.signal.addEventListener('abort', cancelCommand, { once: true })
      try {
        if (command === 'compact') await peer.request('thread/compact/start', { threadId }, turn.signal)
        else {
          const started = await peer.request('review/start', {
            threadId, target: { type: 'uncommittedChanges' }, delivery: 'inline'
          }, turn.signal)
          if (started?.reviewThreadId !== threadId || typeof started.turn?.id !== 'string') {
            throw new RuntimeFault('cli-command-unconfirmed', 'Codex 未确认当前会话的审查回合')
          }
          turnId = started.turn.id
          reviewIdentity.resolve(turnId)
          if (earlyCompletions.has(turnId)) finish(earlyCompletions.get(turnId))
        }
        const result = await completion
        turn.signal.throwIfAborted()
        if (result?.status !== 'completed') throw providerFault(result?.error?.message)
        const item = commandItems.get(turnId)
        if (command === 'compact') {
          if (item) turn.notice?.({ kind: 'compact' })
          turn.text(item ? '当前会话已压缩。' : noCompactionNeeded)
        } else if (item?.trim()) turn.text(item)
        else throw new RuntimeFault('cli-command-unconfirmed', 'Codex 未返回当前回合的审查结果')
      } finally {
        reviewIdentity?.resolve(undefined)
        turn.signal.removeEventListener('abort', cancelCommand)
      }
      return
    }
    const prompt = await prepareAttachmentInput(turn, input,
      modalities.get(actualModel)?.includes('image') ? file => ({ type: 'localImage', path: file.path }) : undefined)
    turn.signal.throwIfAborted()
    const roots = skillRoots({ runtime: 'codex', authMode: connection.authMode, cwd: turn.cwd, env: connection.home.env })
    const skills = (turn.skills ?? []).flatMap(ref => {
      const file = acceptedSkillFile(roots, ref?.path)
      return file ? [{ type: 'skill', name: ref.name, path: file }] : []
    }).slice(0, 8)
    turnStarted = true
    const started = await peer.request('turn/start', {
      threadId, input: [{ type: 'text', text: prompt.text, text_elements: [] }, ...prompt.images, ...skills],
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {})
    })
    turnId = started.turn.id
    if (earlyCompletions.has(turnId)) finish(earlyCompletions.get(turnId))
    for (const queued of pendingUsageEvents.splice(0)) handleTokenUsage(queued)
    let interrupted = false
    const cancel = () => {
      if (finished || interrupted) return false
      interrupted = true
      void peer.request('turn/interrupt', { threadId, turnId }, 1800).catch(() => {})
      return true
    }
    if (turn.signal.aborted) cancel()
    else turn.signal.addEventListener('abort', cancel, { once: true })
    turn.setSteer?.(({ text, plain }) => {
      if (finished || interrupted || !plain) return 'next'
      if (peer.serverRequestPending) return 'held'
      return peer.request('turn/steer', {
        threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }]
      }, 5_000).then(response => response?.turnId === turnId ? 'accepted' : 'uncertain', error => {
        if (error.remoteCode !== -32600) return 'uncertain'
        const mismatch = /^expected active turn id `([^`]+)` but found `([^`]+)`$/.exec(error.remoteMessage)
        return error.remoteMessage === 'no active turn to steer' ||
          mismatch?.[1] === turnId && mismatch[2] !== turnId || error.remoteTurnKind ? 'next' : 'uncertain'
      })
    }, cancel)
    try {
      const result = await completion
      if (result?.id === turnId) turn.confirmSteerStop?.()
      turn.signal.throwIfAborted()
      if (result?.status !== 'completed') {
        const detail = [result?.error?.message, result?.error?.codexErrorInfo, result?.error?.codex_error_info].filter(Boolean).join(' ')
        throw providerFault(detail)
      }
    } finally {
      turn.setSteer?.()
      turn.signal.removeEventListener('abort', cancel)
    }
  }
  return { catalog, run }
}
