import { createInterface } from 'node:readline'
import { protect, silent } from '../src/runtime/host-guard.js'

export class RpcPeer {
  #id = 0
  #pending = new Map()
  #serverRequests = new Map()
  #done = false

  constructor(child, { versioned, notice, serverRequest, onServerReply, report = silent }) {
    this.child = child
    this.versioned = versioned
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', protect(report, 'cli/rpc-line', line => {
      let packet
      try { packet = JSON.parse(line) } catch { return }
      if (packet === null || typeof packet !== 'object') return
      if ('id' in packet && typeof packet.method === 'string') {
        if (this.#serverRequests.has(packet.id)) return
        const controller = new AbortController()
        const done = Promise.resolve().then(() => serverRequest(packet.method, packet.params ?? {}, {
          id: packet.id, signal: controller.signal
        })).then(result => {
          if (!controller.signal.aborted) this.send({ id: packet.id, result })
        }, () => {
          if (!controller.signal.aborted) this.send({ id: packet.id, error: { code: -32601, message: 'Unsupported request' } })
        }).catch(error => report('cli/rpc-reply', error)).finally(() => {
          this.#serverRequests.delete(packet.id)
          onServerReply?.()
        })
        this.#serverRequests.set(packet.id, { controller, done })
        return
      }
      if (typeof packet.method === 'string') {
        if (packet.method === 'serverRequest/resolved') {
          this.#serverRequests.get(packet.params?.requestId)?.controller.abort()
        }
        if (['$/cancelRequest', '$/cancel_request', 'request/cancel'].includes(packet.method)) {
          this.#serverRequests.get(packet.params?.id ?? packet.params?.requestId)?.controller.abort()
        }
        return notice(packet.method, packet.params ?? {})
      }
      const pending = this.#pending.get(packet.id)
      if (!pending) return
      this.#pending.delete(packet.id)
      pending.dispose()
      if (packet.error) {
        const error = new Error(`RPC ${pending.method} 失败 (${packet.error.code})`)
        error.remoteCode = packet.error.code
        error.remoteMessage = String(packet.error.message ?? '')
        const { code, reason, codexErrorInfo } = packet.error.data ?? {}
        if (code === 'local_session_busy' && typeof reason === 'string') error.remoteReason = reason
        const kind = codexErrorInfo?.activeTurnNotSteerable?.turnKind
        if (kind === 'review' || kind === 'compact') error.remoteTurnKind = kind
        pending.reject(error)
      } else {
        pending.resolve(packet.result)
      }
    }))
    lines.on('error', error => report('cli/rpc-input', error))
    const end = protect(report, 'cli/rpc-close', () => {
      this.#done = true
      for (const { reject, dispose } of this.#pending.values()) {
        dispose()
        reject(new Error('CLI 进程已退出'))
      }
      this.#pending.clear()
      for (const { controller } of this.#serverRequests.values()) controller.abort()
      this.#serverRequests.clear()
      lines.close()
    })
    child.once('error', end)
    child.once('close', end)
  }

  get serverRequestPending() { return this.#serverRequests.size > 0 }

  async drainServerRequests() {
    while (this.#serverRequests.size) await Promise.all([...this.#serverRequests.values()].map(entry => entry.done))
  }

  send(packet) {
    if (this.#done || this.child.stdin.destroyed || this.child.stdin.writableEnded) return
    const envelope = this.versioned ? { jsonrpc: '2.0', ...packet } : packet
    this.child.stdin.write(JSON.stringify(envelope) + '\n')
  }

  request(method, params, timeout = 25_000) {
    return new Promise((resolve, reject) => {
      if (this.#done) { reject(new Error('CLI 进程已退出')); return }
      const signal = typeof timeout === 'number' ? undefined : timeout
      signal?.throwIfAborted()
      const id = ++this.#id
      const dispose = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      const fail = error => {
        this.#pending.delete(id)
        dispose()
        reject(error)
      }
      const abort = () => fail(signal.reason)
      const timer = signal ? undefined : setTimeout(() => fail(new Error(`RPC ${method} 超时`)), timeout)
      this.#pending.set(id, { method, resolve, reject, dispose })
      signal?.addEventListener('abort', abort, { once: true })
      try { this.send({ id, method, params }) } catch (error) { fail(error) }
    })
  }
}
