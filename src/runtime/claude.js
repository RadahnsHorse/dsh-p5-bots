import { randomUUID } from 'node:crypto'
import { literalChat, noCompactionNeeded } from './cli-commands.js'
import { createInterface } from 'node:readline'
import { protect, silent } from './host-guard.js'
import { RuntimeFault, providerFault } from './errors.js'
import { claudeModelAliases } from './claude-models.js'
import { catalogModelDisplay, isCliModelId } from './capabilities.js'
import { modelName, modelRow, resolveModel, separateEffort } from './models.js'
import { evaluatePermission } from './permissions.js'
import { splitModelVariants } from './model-variants.js'
import { prepareAttachmentInput } from './turn-attachments.js'
import {
  addTurnUsage, contextFromClaudeMessageStart, contextWindowFromClaudeModelUsage, fromClaudeUsage,
  normalizeTurnUsage, usageForLatestStep, withReportedContextWindow
} from './usage.js'
import { taskMcpName, taskToolName } from '../chat/task-contract.js'

function combineClaudeResultUsage(stepTotals, resultUsage) {
  if (!resultUsage) return stepTotals
  if (!stepTotals) return resultUsage
  return normalizeTurnUsage({
    uncachedInput: Math.max(stepTotals.uncachedInput, resultUsage.uncachedInput),
    cacheRead: Math.max(stepTotals.cacheRead, resultUsage.cacheRead),
    cacheWrite: Math.max(stepTotals.cacheWrite ?? 0, resultUsage.cacheWrite ?? 0),
    output: Math.max(stepTotals.output, resultUsage.output),
    reasoning: Math.max(stepTotals.reasoning ?? 0, resultUsage.reasoning ?? 0),
    source: resultUsage.source ?? stepTotals.source
  })
}

const readers = ['Read', 'Glob', 'Grep', 'Skill']
const writeTools = ['Edit', 'Write', 'Bash']
const permissionHook = 'p5-tool-permission'
const permissionModes = {
  'full-access': 'bypassPermissions',
  'workspace-write': 'acceptEdits',
  ask: 'default',
  'read-only': 'plan'
}

function toolInput(input) {
  const { file_path, path, target_path, command } = input ?? {}
  const paths = [file_path, path, target_path].filter(value => typeof value === 'string' && value.trim())
  const shellCommand = typeof command === 'string' ? command : undefined
  return { paths, command: shellCommand, detail: shellCommand ?? paths[0] ?? '' }
}

function toolVerdict(turn, tools, permission, input, toolUseId) {
  const tool = input?.tool_name
  if (tools.includes(tool) && !writeTools.includes(tool)) return {}
  const details = toolInput(input?.tool_input)
  const verdict = tools.includes(tool)
    ? evaluatePermission({ permission, cwd: turn.cwd, tool, ...details })
    : { decision: 'deny', reason: '该成员的工具权限不允许这项操作' }
  if (verdict.decision === 'auto-allow') {
    turn.auditAutoAllow?.({ callId: toolUseId ?? input.tool_use_id, tool, detail: details.detail || tool, reason: verdict.reason })
  }
  return { hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: verdict.decision === 'auto-allow' ? 'allow' : verdict.decision,
    permissionDecisionReason: verdict.reason
  } }
}

export function createClaudeTransport({ jobs, report = silent }) {
  function open(connection, turn, args) {
    const { home, command, prefix = [], authMode } = connection
    const signal = turn?.signal ?? connection.signal
    signal?.throwIfAborted()
    const cwd = turn?.cwd ?? home.home
    const job = jobs.spawn(command, [...prefix, '--print', '--verbose', '--input-format', 'stream-json',
      '--output-format', 'stream-json', '--setting-sources', authMode === 'local' ? 'user,project,local' : '',
      '--strict-mcp-config', '--permission-prompt-tool', 'stdio', ...args],
    { cwd, env: home.env }, turn?.terminate)
    const { child } = job
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096) })

    let closing = false
    let abortTimer
    const stop = () => { void job.stop().catch(() => {}) }
    function send(frame) {
      if (closing || !child.stdin.writable) return false
      child.stdin.write(JSON.stringify(frame) + '\n')
      return true
    }
    function request(subtype, fields) {
      const requestId = randomUUID()
      return send({ type: 'control_request', request_id: requestId, request: { subtype, ...fields } }) ? requestId : undefined
    }
    let interruptId
    const interrupt = () => Boolean(interruptId ??= request('interrupt'))
    function abort() {
      interrupt()
      abortTimer = setTimeout(stop, 250)
    }
    signal?.addEventListener('abort', abort, { once: true })

    const messages = frames()
    async function* frames() {
      for await (const line of lines) {
        if (!line.trim()) continue
        try { yield JSON.parse(line) }
        catch { throw new RuntimeFault('stream-malformed', 'Claude 返回了无效的流式消息') }
      }
    }

    async function initialize(hooks) {
      const id = request('initialize', hooks ? { hooks } : undefined)
      let timer
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new RuntimeFault('cli-timeout', 'Claude 初始化超时')), 12_000)
      })
      try {
        while (true) {
          const { value, done } = await Promise.race([messages.next(), deadline])
          signal?.throwIfAborted()
          if (done) throw new RuntimeFault('stream-unfinished', 'Claude 在初始化前退出')
          if (value?.type === 'result' && value.is_error) {
            throw providerFault(value.result || value.errors?.join(' '))
          }
          if (value?.type === 'control_response' && value.response?.request_id === id) {
            if (value.response.subtype !== 'success') throw providerFault(value.response.error)
            return value.response.response
          }
        }
      } finally {
        clearTimeout(timer)
      }
    }

    return {
      messages, initialize, send, interrupt,
      get fault() {
        const fault = providerFault(stderr)
        if (fault.code !== 'runtime-failed') return fault
      },
      async close(graceful = false) {
        closing = true
        clearTimeout(abortTimer)
        lines.close()
        try {
          if (!graceful || signal?.aborted) {
            await job.stop()
            return
          }
          child.stdin.end()
          const timer = setTimeout(stop, 1500)
          try { await job.exited }
          finally { clearTimeout(timer) }
        } finally {
          signal?.removeEventListener('abort', abort)
          clearTimeout(abortTimer)
        }
      }
    }
  }

  function normalize(models, aliases) {
    const names = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }
    const rows = models.filter(model => model.value !== 'default').map(model => {
      const mapped = Object.hasOwn(names, model.value) && aliases[model.value]
      const effectiveModel = mapped || model.resolvedModel
      const label = mapped ? names[model.value] + ' → ' + mapped : model.displayName
      return { ...modelRow(model.value, label, model.supportedEffortLevels ?? [], model.defaultEffort),
        ...(isCliModelId(effectiveModel) ? { effectiveModel } : {}) }
    })
    const requested = aliases.default ?? models.find(model => model.value === 'default')?.resolvedModel
    const row = rows.find(row => row.id === requested || row.effectiveModel === requested)
    const defaultModelName = row?.effectiveModel ?? requested
    return { ...splitModelVariants(rows, row?.id), ...(isCliModelId(defaultModelName) ? { defaultModelName } : {}) }
  }

  async function catalog(connection) {
    const channel = open(connection, undefined, ['--tools', '', '--no-session-persistence'])
    let completed = false
    try {
      const result = await channel.initialize()
      if (!Array.isArray(result?.models)) throw new RuntimeFault('stream-malformed', 'Claude 未返回有效的型号目录')
      completed = true
      return normalize(result.models, connection.authMode === 'local' ? claudeModelAliases(connection.home.env) : {})
    } catch (error) {
      throw channel.fault ?? error
    } finally {
      await channel.close(completed)
    }
  }

  async function run(connection, turn, text) {
    const compact = turn.cliCommand?.name === 'compact'
    const catalog = connection.catalog ?? { models: [] }
    const model = compact ? undefined : resolveModel(turn.selection, catalog.models, undefined, true) ?? connection.apiModel
    const effort = compact ? undefined : separateEffort(turn.selection, catalog, true)
    const permission = turn.permission ?? (turn.isReadOnly ? 'read-only' : 'ask')
    const tools = compact || turn.selection.mode === 'chat' ? [] : permission === 'read-only' ? readers : [...readers, ...writeTools]
    const args = ['--tools', tools.join(','), '--include-partial-messages', '--permission-mode', permissionModes[permission]]
    const taskTool = turn.tasks && 'mcp__' + taskMcpName + '__' + taskToolName
    if (taskTool) {
      args.push('--mcp-config', JSON.stringify({
        mcpServers: { [taskMcpName]: { type: 'http', url: turn.tasks.url,
          headers: { Authorization: 'Bearer ${' + turn.tasks.tokenVar + '}' }
        } }
      }), '--allowedTools', taskTool)
      if (turn.taskInstructions) args.push('--append-system-prompt', turn.taskInstructions)
    }
    if (permission === 'full-access') args.push('--allow-dangerously-skip-permissions')
    if (permission === 'read-only' || !tools.length) args.push('--disallowedTools', writeTools.join(','))
    if (turn.ephemeral) args.push('--no-session-persistence')
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    if (turn.session) args.push('--resume=' + turn.session)

    const channel = open(connection, turn, args)
    const pending = new Map()
    const queuedUsers = new Map()
    const stepUsageRaw = new Map()
    const seenSteps = new Set()
    let stepSeq = 0
    let activeStreamMessageId = ''
    let lastContext = null
    let lastTotals = null
    let currentMessageId = ''
    let turnModel
    let received = false
    let completed = false
    let apiFault
    let compactBoundary = false
    let resumed = false

    const recordClaudeStepUsage = protect(report, 'claude/usage', (id, raw) => {
      if (!raw || typeof raw !== 'object') return
      const key = id || currentMessageId || ('step-' + stepUsageRaw.size)
      const prev = stepUsageRaw.get(key)
      stepUsageRaw.set(key, prev ? { ...prev, ...raw } : { ...raw })
      let total = null
      for (const entry of stepUsageRaw.values()) total = addTurnUsage(total, fromClaudeUsage(entry))
      // Cumulative tokens update live. Context waits for the last model step.
      if (total) {
        lastTotals = total
        turn.usage?.(total)
      }
    })

    function reportModel(id) {
      if (!isCliModelId(id) || id === 'synthetic') return
      const actual = catalog.models.find(row => row.id === id)?.effectiveModel ?? id
      turn.model?.(actual, catalogModelDisplay(turn.selection, catalog, actual, effort))
    }

    function controlReply(id, response) {
      channel.send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } })
    }

    function handleControl({ request_id: id, request }) {
      if (request.subtype === 'hook_callback' && request.callback_id === permissionHook) {
        controlReply(id, taskTool && request.input?.tool_name === taskTool
          ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
          : toolVerdict(turn, tools, permission, request.input, request.tool_use_id))
        return
      }
      if (request.subtype === 'can_use_tool' && taskTool && request.tool_name === taskTool) {
        controlReply(id, { behavior: 'allow', updatedInput: request.input })
        return
      }
      if (request.subtype !== 'can_use_tool' || !tools.includes(request.tool_name)) {
        controlReply(id, { behavior: 'deny', message: '该成员的工具权限不允许这项操作' })
        return
      }
      const controller = new AbortController()
      pending.set(id, controller)
      const callId = request.tool_use_id || id
      const answer = async () => {
        let allow
        try {
          allow = await turn.ask({
            requestId: callId, callId, tool: request.tool_name, ...toolInput(request.input), signal: controller.signal
          })
        } catch {
          allow = false
        } finally {
          pending.delete(id)
        }
        if (!controller.signal.aborted && !turn.signal.aborted) {
          controlReply(id, allow && !turn.isSteerRestart?.()
            ? { behavior: 'allow', updatedInput: request.input }
            : { behavior: 'deny', message: '用户拒绝或已取消' })
        }
        turn.steerReady?.()
      }
      void protect(report, 'claude/approval-reply', answer)()
    }

    try {
      // A failed guard must block a native write, even when local settings would allow it.
      const init = await channel.initialize({
        PreToolUse: [{ matcher: '*', hookCallbackIds: [permissionHook], onFailure: 'block' }]
      })
      if (!init?.hooks_applied || !init.hook_on_failure_supported) {
        throw new RuntimeFault('unsupported-version', '此 Claude CLI 无法注册怪盗团的工具审批')
      }
      const selected = model ?? catalog.defaultModel
      const effective = catalog.models.find(row => row.id === selected)?.effectiveModel
        ?? (model ? model : catalog.defaultModelName ?? selected)
      const supportsImages = /^claude-(?:[3-9]|(?:opus|sonnet|haiku)-[4-9])(?:[.\[-]|$)/i.test(effective ?? '')
      const prompt = await prepareAttachmentInput(turn, compact ? text : literalChat(text), supportsImages ? (file, data) => {
        // The direct Claude API caps base64 image inputs at 10 MB per image.
        if (Math.ceil(data.length / 3) * 4 > 10_000_000) return
        return { type: 'image', source: { type: 'base64', media_type: file.mime, data: data.toString('base64') } }
      } : undefined)
      const content = prompt.images.length ? [{ type: 'text', text: prompt.text }, ...prompt.images] : prompt.text
      if (compact) turn.verifyCommand?.()
      turn.signal.throwIfAborted()
      if (!channel.send({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null })) {
        throw new RuntimeFault('stream-unfinished', 'Claude 无法接收回合输入')
      }
      if (!compact) turn.setSteer?.(({ text, plain }) => {
        if (!plain) return 'next'
        if (pending.size) return 'held'
        const uuid = randomUUID()
        return new Promise(resolve => {
          if (!channel.send({ type: 'user', message: { role: 'user', content: literalChat(text) },
            parent_tool_use_id: null, uuid, priority: 'next' })) resolve('next')
          else queuedUsers.set(uuid, resolve)
        })
      }, channel.interrupt)
      for await (const item of channel.messages) {
        turn.signal.throwIfAborted()
        turn.activity?.()
        if (item.type === 'control_request') handleControl(item)
        if (item.type === 'control_cancel_request') pending.get(item.request_id)?.abort()
        if (item.type === 'system' && item.subtype === 'compact_boundary') {
          if (compact) compactBoundary ||= item.session_id === turn.session
          else turn.notice?.({ kind: 'compact' })
        }
        if (item.type === 'system' && item.subtype === 'api_retry') {
          turn.notice?.({ kind: 'retry', attempt: item.attempt, maxAttempts: item.max_retries, detail: item.error_status })
        }
        if (item.type === 'system' && item.subtype === 'init') {
          if ((compact || turn.continuation) && item.session_id !== turn.session) {
            throw new RuntimeFault('session-recovery-unsupported', 'Claude 未恢复原会话，已停止续答')
          }
          if (item.session_id) {
            turn.saveSession(item.session_id)
            resumed = true
            turn.noteCliCommands?.(item.session_id, item.slash_commands, item.terminal_slash_commands)
            if (compact) turn.verifyCommand?.()
          }
          // The result event reports the real window for this model, so keep the name it ran under.
          turnModel = item.model ?? modelName(turn.selection, catalog)
          reportModel(turnModel)
          if (connection.diagnostic && ['ANTHROPIC_API_KEY', 'apiKeyHelper', '/login managed key'].includes(item.apiKeySource)) {
            connection.diagnostic.authHeader = 'x-api-key'
          }
        }
        if (compact) {
          if (item.type !== 'result') continue
          if (!resumed || item.session_id !== turn.session) throw new RuntimeFault('cli-command-unconfirmed', 'Claude 未确认原会话的压缩结果')
          if (item.is_error || item.subtype !== 'success') throw providerFault(item.result || item.errors?.join(' '))
          if (compactBoundary) turn.notice?.({ kind: 'compact' })
          turn.text(compactBoundary ? '当前会话已压缩。' : noCompactionNeeded)
          completed = true
          break
        }
        if (item.type === 'assistant') {
          if (item.error) {
            const detail = item.message?.content?.filter(part => part.type === 'text').map(part => part.text).join(' ')
            apiFault = providerFault([item.error, detail].filter(Boolean).join(' '))
          } else {
            reportModel(item.message?.model)
            const id = item.message?.id || activeStreamMessageId || ('step-' + ++stepSeq)
            const sample = item.message?.usage ? contextFromClaudeMessageStart(item.message.usage) : null
            if (!seenSteps.has(id)) {
              seenSteps.add(id)
              currentMessageId = id
              lastContext = sample
            } else if (id === currentMessageId && sample) {
              lastContext ??= sample
            }
            if (item.message?.usage) recordClaudeStepUsage(id, item.message.usage)
          }
        }
        if (item.type === 'user') {
          const results = Array.isArray(item.message?.content) ? item.message.content : []
          for (const result of results) {
            if (result.type === 'tool_result' && result.tool_use_id) {
              turn.tool({ id: result.tool_use_id, state: result.is_error ? 'failed' : 'completed' })
            }
          }
        }
        if (item.type === 'stream_event') {
          const event = item.event
          if (event.type === 'message_start') {
            stepSeq += 1
            const id = event.message?.id || ('step-' + stepSeq)
            activeStreamMessageId = id
            currentMessageId = id
            seenSteps.add(id)
            reportModel(event.message?.model)
            lastContext = event.message?.usage ? contextFromClaudeMessageStart(event.message.usage) : null
            if (event.message?.usage) recordClaudeStepUsage(id, event.message.usage)
          }
          if (event.type === 'message_delta' && event.usage) {
            if (currentMessageId) lastContext ??= contextFromClaudeMessageStart(event.usage)
            recordClaudeStepUsage(currentMessageId, event.usage)
          }
          if (event.type === 'message_stop') activeStreamMessageId = ''
          if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta') {
            turn.reasoning?.(event.delta.thinking, { form: 'raw' })
          }
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            received = true
            turn.text(event.delta.text)
          }
          if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
            turn.tool({ id: event.content_block.id, tool: event.content_block.name, state: 'calling' }, { startsCall: true })
          }
        }
        if (item.type === 'result') {
          if (Array.isArray(item.user_message_uuids)) {
            for (const uuid of item.user_message_uuids) {
              queuedUsers.get(uuid)?.('accepted')
              queuedUsers.delete(uuid)
            }
          }
          if (turn.isSteerRestart?.()) {
            turn.confirmSteerStop?.()
            break
          }
          if (item.is_error || item.subtype !== 'success') throw providerFault(item.result || item.errors?.join(' '))
          if (!received && item.result) turn.text(item.result)
          protect(report, 'claude/usage', () => {
            const finalUsage = item.usage ? fromClaudeUsage(item.usage) : null
            const cumulative = combineClaudeResultUsage(lastTotals, finalUsage)
            // Only the finished turn reports the real window; steps inside the turn stay estimated.
            const window = contextWindowFromClaudeModelUsage(
              item.modelUsage, turnModel ?? modelName(turn.selection, catalog))
            const reported = usageForLatestStep(cumulative, withReportedContextWindow(lastContext, window))
            if (reported) turn.usage?.(reported)
          })()
          if (!queuedUsers.size) {
            completed = true
            break
          }
          received = false
        }
      }
      turn.signal.throwIfAborted()
      if (!completed && !turn.isSteerRestart?.()) throw new RuntimeFault('stream-unfinished', 'Claude 流提前断开')
    } catch (error) {
      turn.signal.throwIfAborted()
      const fault = providerFault(error)
      throw ['runtime-failed', 'stream-unfinished'].includes(fault.code)
        ? (apiFault ?? channel.fault ?? fault) : fault
    } finally {
      turn.setSteer?.()
      for (const settle of queuedUsers.values()) settle('uncertain')
      for (const controller of pending.values()) controller.abort()
      await channel.close(completed)
    }
  }
  return { catalog, run }
}
