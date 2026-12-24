import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { taskMcpName, taskToolDescription, taskToolName, taskToolSchema } from '../chat/task-contract.js'
import { protect, silent } from './host-guard.js'

const endpointVar = 'P5_BOTS_TASK_ENDPOINT'
const tokenVar = 'P5_BOTS_TASK_TOKEN'
const toolScript = fileURLToPath(new URL('../../runtime/task-tool.cjs', import.meta.url))
const commandScript = fileURLToPath(new URL('../../runtime/task-tool.cmd', import.meta.url))
const runtimeDir = fileURLToPath(new URL('../../runtime', import.meta.url))
const revisions = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'])

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

async function readRequest(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 64 * 1024) throw new Error('Task request too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function createTaskMcp(tasks, { signal, report = silent, readP5 } = {}) {
  signal?.throwIfAborted()
  const leases = new Map()
  let origin
  let closed = false
  async function handle(req, res) {
    const send = (status, data) => {
      res.writeHead(status, { 'Cache-Control': 'no-store', ...(data ? { 'Content-Type': 'application/json' } : {}) })
      res.end(data ? JSON.stringify(data) : undefined)
    }
    const resource = req.url === '/p5/group' ? 'group' : req.url === '/p5/skills' ? 'skills' : null
    if (!origin || (!resource && req.url !== '/mcp') || req.headers.host !== new URL(origin).host ||
        (req.headers.origin && req.headers.origin !== origin)) return send(403)
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1]
    const policy = token && leases.get(token)
    const active = () => policy && leases.get(token) === policy && !policy.actor.signal.aborted
    if (!active()) return send(401)
    if (resource) {
      if (req.method !== 'GET') return send(405)
      const data = await readP5?.(resource, policy)
      return active() && data ? send(200, data) : send(401)
    }
    if (req.method !== 'POST') return send(405)
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415)
    let message
    try { message = await readRequest(req) }
    catch { return send(400, rpcError(null, -32700, 'Invalid or oversized JSON')) }
    if (!active()) return send(401)
    const { id, params, method } = message ?? {}
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string') {
      return send(400, rpcError(null, -32600, 'Invalid Request'))
    }
    if (id === undefined) return send(202)
    if (typeof id !== 'string' && typeof id !== 'number') return send(400, rpcError(null, -32600, 'Invalid id'))
    let result
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: revisions.has(params?.protocolVersion) ? params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} }, serverInfo: { name: taskMcpName, version: '0.2.0' }
        }
        break
      case 'ping':
        result = {}
        break
      case 'tools/list':
        result = { tools: [{ name: taskToolName, description: taskToolDescription, inputSchema: taskToolSchema }] }
        break
      case 'tools/call': {
        if (params?.name !== taskToolName) return send(200, rpcError(id, -32602, 'Unknown tool'))
        const fingerprint = JSON.stringify(params)
        const previous = policy.replies.get(id)
        if (previous?.fingerprint === fingerprint) {
          result = previous.result
          break
        }
        const key = JSON.stringify([id, fingerprint])
        let pending = policy.pending.get(key)
        if (!pending) {
          pending = (async () => {
            let reply
            try {
              const args = params?.arguments
              await tasks.prepare?.(policy.groupId, args, policy.actor)
              if (!active()) return null
              const output = tasks.call(policy.groupId, args, policy.actor)
              reply = { content: [{ type: 'text', text: JSON.stringify(output) }] }
            } catch (error) {
              if (!error?.status) report('task-mcp/tool', error)
              reply = { isError: true, content: [{
                type: 'text', text: error?.status ? error.message : '任务操作失败，请重试'
              }] }
            }
            if (policy.replies.size >= 64 && !policy.replies.has(id)) {
              policy.replies.delete(policy.replies.keys().next().value)
            }
            policy.replies.set(id, { fingerprint, result: reply })
            return reply
          })().finally(() => policy.pending.delete(key))
          policy.pending.set(key, pending)
        }
        result = await pending
        if (!active() || !result) return send(401)
        break
      }
      default:
        return send(200, rpcError(id, -32601, 'Method not found'))
    }
    return send(200, { jsonrpc: '2.0', id, result })
  }
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 8000 }, (req, res) => {
    res.on('error', error => report('task-mcp/response', error))
    void handle(req, res).catch(protect(report, 'task-mcp/close-response', error => {
      report('task-mcp/request', error)
      if (!res.headersSent && !res.destroyed) res.writeHead(500).end()
      else res.destroy()
    }))
  })
  server.on('error', error => report('task-mcp/listener', error))
  const startup = new AbortController()
  const cancel = () => startup.abort(signal.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.once('close', () => reject(startup.signal.reason ?? new Error('MCP listener closed before startup')))
      server.listen({ host: '127.0.0.1', port: 0, signal: startup.signal }, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
  origin = 'http://127.0.0.1:' + server.address().port
  server.unref()

  return {
    open(turn) {
      if (closed) throw new Error('Task MCP is closed')
      turn.signal.throwIfAborted()
      const token = randomBytes(32).toString('base64url')
      const url = origin + '/mcp'
      const env = { [endpointVar]: url, [tokenVar]: token, P5_BOTS_TASK_NODE: process.execPath }
      const redact = value => {
        let clean = value
        for (const secret of leases.keys()) clean = clean.replaceAll(secret, '[已隐藏]')
        return turn.connection?.redaction?.replace(clean) ?? clean
      }
      leases.set(token, {
        groupId: turn.groupId, replies: new Map(), pending: new Map(),
        cwd: turn.cwd, selection: { ...turn.selection },
        actor: { botId: turn.bot.id, operationId: turn.operationId, signal: turn.signal, redact }
      })
      const close = () => {
        leases.delete(token)
        turn.signal.removeEventListener('abort', close)
      }
      turn.signal.addEventListener('abort', close, { once: true })
      return {
        env, url, tokenVar, close, fallbackCommand: commandScript, redact,
        environment(inherited) {
          const entries = Object.entries(inherited)
          const pathKey = dir => process.platform === 'win32' ? dir.toLowerCase() : dir
          const paths = new Map([[pathKey(runtimeDir), runtimeDir]])
          for (const [key, value] of entries) {
            if (!/^path$/i.test(key)) continue
            for (const dir of value.split(delimiter).filter(Boolean)) {
              const id = pathKey(dir)
              if (!paths.has(id)) paths.set(id, dir)
            }
          }
          const bypass = new Set(entries.filter(([key]) => /^no_proxy$/i.test(key))
            .flatMap(([, value]) => value.split(',').map(part => part.trim()).filter(Boolean)))
          bypass.add('127.0.0.1')
          bypass.add('localhost')
          const direct = [...bypass].join(',')
          return {
            ...Object.fromEntries(entries.filter(([key]) => !/^(?:path|no_proxy)$/i.test(key))),
            ...env, PATH: [...paths.values()].join(delimiter), NO_PROXY: direct, no_proxy: direct
          }
        },
        acp(capabilities) {
          if (capabilities?.http) {
            return { type: 'http', name: taskMcpName, url, headers: [{ name: 'Authorization', value: 'Bearer ' + token }] }
          }
          return {
            name: taskMcpName, command: process.execPath, args: [toolScript, 'mcp'],
            env: Object.entries({ ...env, ELECTRON_RUN_AS_NODE: '1' }).map(([name, value]) => ({ name, value }))
          }
        }
      }
    },
    close() {
      closed = true
      leases.clear()
      return new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        server.closeAllConnections()
      })
    }
  }
}
