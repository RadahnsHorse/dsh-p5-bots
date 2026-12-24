import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { catalogModelDisplay, isCliModelId } from './capabilities.js'
import { literalChat } from './cli-commands.js'
import { RuntimeFault } from './errors.js'
import { modelRow, resolveModel } from './models.js'
import { prepareAttachmentInput } from './turn-attachments.js'

const safeProvider = value => typeof value === 'string' && /^[a-z0-9_][a-z0-9_.-]{0,79}$/i.test(value)
const modelKey = (provider, id) => safeProvider(provider) && isCliModelId(id) && isCliModelId(`${provider}/${id}`)
  ? `${provider}/${id}` : undefined
const stateModel = state => modelKey(state?.model?.provider, state?.model?.id)
const modeError = () => new RuntimeFault('configuration-unsupported', 'Pi 只支持完全权限与只读（没有沙箱或逐次审批）')
const configError = () => new RuntimeFault('needs-config', '请先在 Pi 里配好这个型号')
const protocolError = () => new RuntimeFault('pi-protocol', 'Pi RPC 返回格式不兼容，请检查 Pi 版本')
const endedError = () => new RuntimeFault('runtime-failed', 'Pi 在回合完成前退出')
const timingError = () => new RuntimeFault('cli-timeout', 'Pi RPC 响应超时')
const readonly = ['--tools', 'read,grep,find,ls', '--no-mcp', '--no-extensions', '--no-approve']
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function piModelRows(output) {
  const models = new Map()
  let header = false
  for (const line of output.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.join(' ') === 'provider model context max-out thinking images') {
      header = true
      continue
    }
    if (!header || fields.length !== 6) continue
    const [provider, id, context, maxOut, thinking, images] = fields
    const key = modelKey(provider, id)
    if (key && /^[\d.km]+$/i.test(context) && /^[\d.km]+$/i.test(maxOut) &&
        ['yes', 'no'].includes(thinking) && ['yes', 'no'].includes(images)) {
      models.set(key, { ...modelRow(key, key), thinking: thinking === 'yes' })
    }
  }
  return [...models.values()]
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function bounded(promise, ms, fallback) {
  let timer
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms, fallback) })])
    .finally(() => clearTimeout(timer))
}

// RPC is not JSON-RPC; only LF is a record separator (text can contain Unicode line separators).
function openPeer(job, notify, timeout) {
  const { child } = job
  const decoder = new StringDecoder('utf8')
  const pending = new Map()
  const failed = deferred()
  let fault
  let tail = ''
  let sequence = 0
  const fail = error => {
    if (fault) return
    fault = error
    failed.resolve(error)
    for (const item of pending.values()) item.reject(error)
  }
  child.stderr.resume()
  child.stdin.on('error', () => fail(endedError()))
  child.stdout.on('error', () => fail(endedError()))
  child.stdout.on('data', chunk => {
    if (fault) return
    try {
      tail += decoder.write(chunk)
      let start = 0
      for (let end; (end = tail.indexOf('\n', start)) !== -1; start = end + 1) {
        if (end - start > 8 * 1024 * 1024) throw protocolError()
        const line = tail.slice(start, end)
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (!event || typeof event.type !== 'string') throw protocolError()
        if (event.type === 'response') {
          const item = pending.get(event.id)
          if (!item) continue
          if (item.command !== event.command || typeof event.success !== 'boolean') throw protocolError()
          if (event.success) item.resolve(event.data)
          else item.reject(new RuntimeFault('pi-command-rejected', 'Pi 拒绝了 RPC 请求'))
        } else notify?.(event)
      }
      tail = tail.slice(start)
      if (tail.length > 8 * 1024 * 1024) throw protocolError()
    } catch { fail(protocolError()) }
  })
  void job.exited.then(() => fail(tail.trim() ? protocolError() : endedError()), () => fail(endedError()))

  async function request(command, fields, ms = timeout) {
    if (fault) throw fault
    const id = 'p5-' + ++sequence
    let timer
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { command, resolve, reject })
        timer = setTimeout(() => reject(timingError()), ms)
        child.stdin.write(JSON.stringify({ ...fields, id, type: command }) + '\n', error => {
          if (error) fail(endedError())
        })
      })
    } finally {
      clearTimeout(timer)
      pending.delete(id)
    }
  }
  return { request, failed: failed.promise, closeInput: () => child.stdin.end() }
}

function sessionOptions(root, turn) {
  if (turn.ephemeral) return { args: ['--no-session'] }
  let dir = realpathSync(root)
  try {
    for (const name of ['pi-sessions', digest(turn.bot.id), digest(turn.groupId)]) {
      const next = join(dir, name)
      try { mkdirSync(next) } catch (error) { if (error.code !== 'EEXIST') throw error }
      const stat = lstatSync(next)
      const actual = realpathSync(next)
      if (!stat.isDirectory() || stat.isSymbolicLink() || relative(dir, actual) !== name) throw new Error('invalid directory')
      dir = actual
    }
  } catch {
    throw new RuntimeFault('pi-session-invalid', 'Pi 会话目录无效或越界')
  }
  const id = digest([turn.bot.id, turn.groupId, turn.sessionKey, turn.permission])
  if (turn.session && turn.session !== id) throw new RuntimeFault('pi-session-invalid', 'Pi 会话绑定不匹配')
  return { id, args: ['--session-dir', dir, '--session-id', id] }
}

function state(port, id) {
  return port.request('get_state').then(value => {
    if (!value || typeof value.isStreaming !== 'boolean' || typeof value.thinkingLevel !== 'string' ||
        typeof value.sessionId !== 'string' || !value.sessionId || (id && value.sessionId !== id) ||
        (value.model != null && !stateModel(value))) throw protocolError()
    if (!stateModel(value)) throw configError()
    return value
  })
}

async function configure(port, current, model, effort, id) {
  if (model !== stateModel(current)) {
    const separator = model.indexOf('/')
    await port.request('set_model', { provider: model.slice(0, separator), modelId: model.slice(separator + 1) })
  }
  if (effort) await port.request('set_thinking_level', { level: effort })
  current = await state(port, id)
  if (stateModel(current) !== model || (effort && current.thinkingLevel !== effort)) {
    throw new RuntimeFault('model-rejected', 'Pi 未确认所选型号或思考力度')
  }
  return current
}

export function piUsage(before, after) {
  const diff = key => {
    const a = before?.tokens?.[key]
    const b = after?.tokens?.[key]
    return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 0 && b >= a ? b - a : undefined
  }
  const input = diff('input'), output = diff('output'), cacheRead = diff('cacheRead'), cacheWrite = diff('cacheWrite')
  const context = after?.contextUsage
  return { source: 'pi', ...(input !== undefined && output !== undefined && cacheRead !== undefined && cacheWrite !== undefined
    ? { uncachedInput: input + cacheWrite, output, cacheRead, cacheWrite } : {}),
  ...(Number.isSafeInteger(context?.tokens) && context.tokens > 0 && Number.isSafeInteger(context.contextWindow) && context.contextWindow > 0
    ? { contextTokens: context.tokens, contextWindow: context.contextWindow } : {}) }
}

export function createPiTransport({ jobs, root, timeout = 12_000, shutdown = 5_000, stopCommand = 1000 }) {
  const capture = (connection, args, maxOutput) => jobs.capture(connection.command, [...connection.prefix, ...args], connection.home,
    { signal: connection.signal, stdoutOnly: true, timeout, maxOutput })

  async function authenticate(connection, model) {
    // Pi 1.8 reports a configured OAuth login as ready without resolving the access token.
    const result = await capture(connection, ['auth', 'check', '--model', model, '--json', '--no-refresh'])
    let data
    try { data = JSON.parse(result.output) } catch {}
    if (result.code !== 0 || data?.status !== 'ready' || data.provider !== model.split('/')[0]) throw configError()
  }

  async function withPeer(connection, cwd, args, signal, run, { notify, cancel, terminators } = {}) {
    signal?.throwIfAborted()
    const job = jobs.spawn(connection.command, [...connection.prefix, '--mode', 'rpc', '--offline', ...args], { ...connection.home, cwd })
    const port = openPeer(job, notify, timeout)
    let closing
    const close = () => closing ??= (async () => {
      if (cancel?.()) {
        await port.request('clear_queue', undefined, stopCommand).catch(() => {})
        await port.request('abort', undefined, stopCommand).catch(() => {})
      }
      port.closeInput()
      if (!await bounded(job.exited.then(() => true), shutdown, false)) await job.stop()
    })()
    const aborted = deferred()
    const abort = () => aborted.resolve(signal.reason)
    terminators?.add(close)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    try {
      return await Promise.race([run(port), port.failed.then(error => { throw error }), aborted.promise.then(reason => { throw reason })])
    } finally {
      signal?.removeEventListener('abort', abort)
      try { await close() } finally { terminators?.delete(close) }
    }
  }

  async function catalog(connection, selected) {
    const listed = await capture(connection, ['--offline', '--list-models', ...readonly], 2 * 1024 * 1024)
    const models = piModelRows(listed.output)
    if (listed.code !== 0 || !models.length) throw configError()
    if (selected && !models.some(row => row.id === selected)) throw configError()
    return withPeer(connection, connection.home.cwd, ['--no-session', ...readonly], connection.signal, async port => {
      let current = await state(port)
      const defaultModel = stateModel(current)
      const row = models.find(model => model.id === (selected ?? defaultModel))
      if (!row) throw configError()
      await authenticate(connection, row.id)
      if (row.thinking) {
        if (selected && selected !== defaultModel) current = await configure(port, current, selected)
        const { levels } = await port.request('get_available_thinking_levels') ?? {}
        if (!Array.isArray(levels) || !levels.every(level => typeof level === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(level))) throw protocolError()
        Object.assign(row, modelRow(row.id, row.label, levels, levels.includes(current.thinkingLevel) ? current.thinkingLevel : undefined))
      }
      return { models, defaultModel }
    })
  }

  async function run(connection, turn, input) {
    const permission = turn.permission ?? turn.selection.permission
    if (!['full-access', 'read-only'].includes(permission)) throw modeError()
    const { id, args } = sessionOptions(root, { ...turn, permission })
    const selected = resolveModel(turn.selection, connection.catalog.models, connection.catalog.defaultModel)
    const settled = deferred()
    const calls = new Map()
    let active = false
    let done = false
    let lastStop
    let textStreamed = false
    const emit = event => {
      if (!active || done || turn.signal.aborted) return
      if (event.type === 'agent_settled') {
        if (typeof event.aborted !== 'boolean') throw protocolError()
        done = true
        settled.resolve(event.aborted)
      } else if (event.type === 'message_start' && event.message?.role === 'assistant') {
        textStreamed = false
      } else if (event.type === 'message_update') {
        const delta = event.assistantMessageEvent
        if (delta?.type === 'text_delta' && typeof delta.delta === 'string') {
          textStreamed ||= Boolean(delta.delta)
          turn.text(delta.delta)
        }
        if (delta?.type === 'thinking_delta' && typeof delta.delta === 'string') turn.reasoning?.(delta.delta)
      } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
        lastStop = event.message.stopReason
        if (!textStreamed && !['error', 'aborted'].includes(lastStop) && Array.isArray(event.message.content)) {
          for (const block of event.message.content) if (block.type === 'text' && typeof block.text === 'string') turn.text(block.text)
        }
      } else if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
        if (typeof event.toolCallId !== 'string') return
        const starting = event.type === 'tool_execution_start'
        if (starting && !calls.has(event.toolCallId) && calls.size < 160) calls.set(event.toolCallId, `pi-tool-${calls.size + 1}`)
        const callId = calls.get(event.toolCallId)
        if (!callId) return
        const name = /^(?:read|grep|find|ls|bash|edit|write)$/.test(event.toolName) ? event.toolName : 'tool'
        turn.tool({ callId, name, status: starting ? 'running' : event.isError ? 'failed' : 'completed' }, { startsCall: starting })
      } else if (event.type === 'compaction_start') turn.notice?.({ kind: 'compact' })
      else if (event.type === 'auto_retry_start') turn.notice?.({ kind: 'retry',
        attempt: Number.isSafeInteger(event.attempt) ? event.attempt : undefined,
        maxAttempts: Number.isSafeInteger(event.maxAttempts) ? event.maxAttempts : undefined })
    }

    try {
      await withPeer(connection, turn.cwd, [...args, ...(permission === 'read-only' ? readonly : [])], turn.signal, async port => {
        const initial = await state(port, id)
        if (!selected) throw configError()
        const current = await configure(port, initial, selected, turn.selection.effort, id)
        const row = connection.catalog.models.find(model => model.id === selected)
        turn.model?.(selected, catalogModelDisplay(turn.selection, connection.catalog, selected, row?.thinking ? current.thinkingLevel : undefined))
        if (id) turn.saveSession(id)
        const before = await port.request('get_session_stats')
        const prompt = await prepareAttachmentInput(turn, literalChat(input), current.model.input?.includes('image') ? (file, data) => ({
          type: 'image', mimeType: file.mime, data: data.toString('base64')
        }) : undefined)
        turn.signal.throwIfAborted()
        active = true
        const { disposition } = await port.request('prompt', { message: prompt.text, images: prompt.images }) ?? {}
        turn.signal.throwIfAborted()
        if (!['handled', 'started', 'queued'].includes(disposition)) throw protocolError()
        if (disposition !== 'handled') {
          turn.setSteer?.(({ text, plain }) => {
            if (!active || done || !plain || turn.signal.aborted) return 'next'
            return port.request('steer', { message: literalChat(text) }, stopCommand * 5).then(result =>
              ['handled', 'queued'].includes(result?.disposition) ? 'accepted' : 'uncertain', error =>
              error?.code === 'pi-command-rejected' ? 'next' : 'uncertain')
          })
          const aborted = await Promise.race([settled.promise, port.failed.then(error => { throw error })])
          if (aborted || ['error', 'aborted'].includes(lastStop)) {
            throw new RuntimeFault('turn-incomplete', 'Pi 未完成本轮，请在 Pi 中检查模型连接')
          }
        }
        active = false
        const after = await port.request('get_session_stats')
        turn.usage?.(piUsage(before, after))
      }, { notify: emit, cancel: () => active && !done, terminators: turn.terminate })
    } finally {
      turn.setSteer?.()
    }
  }

  return { catalog, run }
}
