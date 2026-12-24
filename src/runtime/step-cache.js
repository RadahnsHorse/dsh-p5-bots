// Single-flight cache for slow CLI preflight steps (version, login, model catalog).
//
// - Callers asking for the same key while a step is running share that run instead of starting another CLI.
// - A step always runs to completion (each step carries its own timeout), so a caller that gives up early
//   (a closed dialog, a changed selection) does not throw the work away: the result is ready for the next caller.
// - Only successes are cached. A failure is reported to the callers waiting for it and the next call retries.
// - `fresh` skips the cached value. It still joins a step that has only just started, but replaces one that
//   has been running for a while, so a Retry click after a stall really starts a new attempt.
export function createStepCache({ now = Date.now, ttl = 300_000, limit = 64, staleFlight = 3000 } = {}) {
  const entries = new Map()
  const flights = new Map()

  function abortable(promise, signal) {
    if (!signal) return promise
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      if (signal.aborted) { abort(); return }
      signal.addEventListener('abort', abort, { once: true })
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  }

  function remember(key, value, lifetime) {
    entries.delete(key)
    entries.set(key, { value, expires: now() + lifetime })
    while (entries.size > limit) entries.delete(entries.keys().next().value)
  }

  function run(key, produce, { signal, fresh = false, ttl: lifetime = ttl } = {}) {
    signal?.throwIfAborted()
    const hit = entries.get(key)
    if (hit && !fresh && hit.expires > now()) return Promise.resolve(hit.value)
    if (hit && hit.expires <= now()) entries.delete(key)
    let flight = flights.get(key)
    if (!flight || fresh && now() - flight.started > staleFlight) {
      const promise = Promise.resolve().then(produce).then(value => {
        remember(key, value, lifetime)
        return value
      }).finally(() => {
        if (flights.get(key)?.promise === promise) flights.delete(key)
      })
      promise.catch(() => {})
      flight = { promise, started: now() }
      flights.set(key, flight)
    }
    return abortable(flight.promise, signal)
  }

  return {
    run,
    // Forget results whose key starts with the prefix (all of them without one). Running steps are left alone.
    invalidate(prefix = '') {
      for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key)
    },
    size: () => entries.size
  }
}
