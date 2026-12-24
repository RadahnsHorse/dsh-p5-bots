export const DEFAULT_CONTEXT_LIMIT = 256_000
export const MIN_CONTEXT_LIMIT_K = 32
export const MAX_CONTEXT_LIMIT_K = 1000
/** Window assumed when no runtime reports a real one. Never present it as a reported value. */
export const ESTIMATED_CONTEXT_WINDOW = 200_000

export function parseContextLimitK(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined
  const k = Number(value)
  if (k >= MIN_CONTEXT_LIMIT_K && k <= MAX_CONTEXT_LIMIT_K) return k * 1000
}

/**
 * The one threshold rule behind auto-rotation, the chat card and the settings page.
 * A per-bot override wins; otherwise the smaller of the global default and 60% of the window.
 * A window no runtime reported is the 200k assumption, so every caller lands on the same number.
 * `source` tells the settings page which of the three produced `limit`:
 * `override` (单独设置), `global` (全体默认) or `window` (窗口 × 60%).
 */
export function resolveContextLimit(window, override, globalDefault = DEFAULT_CONTEXT_LIMIT) {
  if (Number.isSafeInteger(override) && override > 0) return { limit: override, source: 'override' }
  const fallback = Number.isSafeInteger(globalDefault) && globalDefault > 0 ? globalDefault : DEFAULT_CONTEXT_LIMIT
  const reported = Number.isSafeInteger(window) && window > 0
  const cap = Math.max(1, Math.floor((reported ? window : ESTIMATED_CONTEXT_WINDOW) * 0.6))
  return cap < fallback ? { limit: cap, source: 'window' } : { limit: fallback, source: 'global' }
}

/** A per-bot override wins over the default window-based limit. */
export function contextLimit(window, override, globalDefault = DEFAULT_CONTEXT_LIMIT) {
  return resolveContextLimit(window, override, globalDefault).limit
}
