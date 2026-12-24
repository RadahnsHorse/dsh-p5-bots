import { RuntimeFault } from './errors.js'

export const startupPath = '/api/p5-bots/startup'
export const silent = () => {}

export function hostReporter(ctx) {
  return (area, error) => {
    try {
      const code = [error?.code, error?.name].find(value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,48}$/i.test(value))
      ctx.logger?.warn?.('怪盗团 %s 异常 [%s]', area, code ?? 'unknown')
    } catch {
      // An unavailable logger must never turn a contained error into a host error.
    }
  }
}

export function protect(report, area, handle, fallback) {
  const failed = error => {
    try { report(area, error) } catch { /* Reporter failure is secondary. */ }
    return fallback
  }
  return (...args) => {
    try {
      const result = handle(...args)
      return typeof result?.then === 'function' ? Promise.resolve(result).catch(failed) : result
    } catch (error) { return failed(error) }
  }
}

export function deferHost(ctx, initialize, { timeoutMs = 20_000 } = {}) {
  const report = hostReporter(ctx)
  const controller = new AbortController()
  const { signal } = controller
  const resources = []
  let state = { phase: 'starting' }
  let immediate
  let timer

  function closeResources() {
    const owned = resources.splice(0).reverse()
    return owned.reduce((previous, close) => previous.then(close), Promise.resolve())
  }

  function stop() {
    clearImmediate(immediate)
    clearTimeout(timer)
    controller.abort()
    return closeResources()
  }

  function own(area, close) {
    const cleanup = protect(report, area, close)
    if (signal.aborted) {
      void cleanup()
      signal.throwIfAborted()
    }
    resources.push(cleanup)
  }

  function failed(error) {
    if (signal.aborted) return
    const known = error instanceof RuntimeFault
    state = { phase: 'unavailable',
      error: { code: known ? error.code : 'startup-failed',
        message: known ? error.message : '怪盗团后台未能启动，请查看 DSH 日志后重启。' } }
    report('startup', error)
    void stop()
  }

  protect(report, 'startup-registration', () => {
    ctx.connection.fetch.register({
      path: startupPath, methods: ['GET'], requestBody: 'buffered',
      fetch: () => Response.json(state, { headers: { 'Cache-Control': 'no-store' } })
    })
    ctx.effect(() => stop)
    immediate = setImmediate(() => {
      if (signal.aborted) return
      timer = setTimeout(() => failed(new RuntimeFault('startup-timeout',
        '怪盗团后台初始化超时，请查看 DSH 日志后重启。')), timeoutMs)
      timer.unref?.()
      void Promise.resolve().then(() => initialize({ signal, own, report })).then(() => {
        if (!signal.aborted) state = { phase: 'ready' }
      }, failed).finally(() => clearTimeout(timer))
    })
  })()
}

export async function withinDiagnostics(work) {
  if (!work?.then) return
  let timer
  try {
    await Promise.race([work, new Promise(resolve => {
      timer = setTimeout(resolve, 500)
      timer.unref?.()
    })])
  } finally { clearTimeout(timer) }
}
