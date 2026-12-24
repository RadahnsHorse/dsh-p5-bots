import { contextLimit, ESTIMATED_CONTEXT_WINDOW } from './context-limit.js'

/**
 * Per-turn token usage accounting, normalization, and formatting.
 * Shared by backend runtimes (DSH / Claude Code / Codex / Antigravity / Cursor) and the browser UI.
 *
 * Accounting contract (aligned with DSH native StatsPills / token-format):
 * - uncachedInput: prompt input not served from cache (includes cacheWrite when reported separately)
 * - cacheRead: prompt tokens served from cache
 * - cacheWrite: optional breakdown of tokens written to cache (already included in uncachedInput)
 * - output: generated tokens (includes reasoning / thought tokens when reported)
 * - reasoning: optional informational breakdown of reasoning / thought tokens (already in output)
 * - total = uncachedInput + cacheRead + output
 * - cacheHitRate = cacheRead / (uncachedInput + cacheRead)
 */

export const USAGE_SOURCE_LABELS = {
  'dsh-chat': '来自 DSH 模型池上报',
  'dsh-agent': '来自 DSH 模型池上报',
  claude: '来自 Claude Code 上报',
  codex: '来自 Codex 上报',
  antigravity: '来自 Antigravity 上报',
  cursor: '来自 Cursor 上报',
  minimax: '来自 MiniMax Code 上报',
  pi: '来自 PI 上报'
}

export function usageSourceLabel(source) {
  return USAGE_SOURCE_LABELS[source] ?? (typeof source === 'string' && source.trim() ? `来自 ${source.trim()} 上报` : '')
}

function nonNegativeInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.trunc(value)
}

function countOrZero(value) {
  return nonNegativeInt(value) ?? 0
}

/**
 * Normalize raw bucket counts into the canonical persisted TurnUsage shape.
 * Returns null when invalid or when total tokens is 0 (never emit or display 0).
 */
export function normalizeTurnUsage(raw) {
  if (!raw || typeof raw !== 'object') return null
  const uncachedInput = nonNegativeInt(raw.uncachedInput)
  const cacheRead = nonNegativeInt(raw.cacheRead ?? 0)
  const output = nonNegativeInt(raw.output)
  if (uncachedInput === null || cacheRead === null || output === null) return null
  const cacheWrite = countOrZero(raw.cacheWrite)
  const reasoning = countOrZero(raw.reasoning)
  const safeUncached = Math.max(uncachedInput, cacheWrite)
  const total = safeUncached + cacheRead + output
  if (!Number.isSafeInteger(total) || total <= 0) return null
  const source = typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : undefined
  return {
    uncachedInput: safeUncached,
    cacheRead,
    ...(cacheWrite > 0 ? { cacheWrite } : {}),
    output,
    ...(reasoning > 0 ? { reasoning } : {}),
    total,
    ...(source ? { source } : {})
  }
}

export function addTurnUsage(left, right) {
  const a = normalizeTurnUsage(left)
  const b = normalizeTurnUsage(right)
  if (!a) return b
  if (!b) return a
  return normalizeTurnUsage({
    uncachedInput: a.uncachedInput + b.uncachedInput,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    output: a.output + b.output,
    reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0),
    source: b.source ?? a.source
  })
}

function resolveOutputWithReasoning(rawOutput, rawReasoning, promptSum, rawTotal) {
  if (rawReasoning <= 0) return rawOutput
  // All current providers fold reasoning/thought tokens into outputTokens.
  // Only add reasoning separately if an explicit total proves it was excluded from output.
  if (rawTotal !== null && promptSum + rawOutput + rawReasoning === rawTotal) {
    return rawOutput + rawReasoning
  }
  return Math.max(rawOutput, rawReasoning)
}

/**
 * Convert DSH `TokenUsage` ({ inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, reasoningTokens?, totalTokens? }).
 * DSH counts are disjoint: inputTokens is pure uncached input; cacheWriteTokens is separate; reasoningTokens is inside outputTokens.
 */
export function fromDshUsage(raw, source = 'dsh-agent') {
  if (!raw || typeof raw !== 'object') return null
  const baseInput = nonNegativeInt(raw.inputTokens)
  const rawOutput = nonNegativeInt(raw.outputTokens)
  if (baseInput === null && rawOutput === null) return null
  const input = baseInput ?? 0
  const cacheRead = countOrZero(raw.cacheReadTokens)
  const cacheWrite = countOrZero(raw.cacheWriteTokens)
  const reasoning = countOrZero(raw.reasoningTokens)
  const rawTotal = nonNegativeInt(raw.totalTokens)
  const uncachedInput = input + cacheWrite
  const output = resolveOutputWithReasoning(rawOutput ?? 0, reasoning, uncachedInput + cacheRead, rawTotal)
  return normalizeTurnUsage({ uncachedInput, cacheRead, cacheWrite, output, reasoning, source })
}

/**
 * Convert Claude Code stream-json `usage` object ({ input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens, output_tokens_details?.thinking_tokens }).
 * Anthropic counts are disjoint: input_tokens excludes cache creation and cache read; thinking_tokens is inside output_tokens.
 */
export function fromClaudeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null
  const input = nonNegativeInt(raw.input_tokens)
  const rawOutput = nonNegativeInt(raw.output_tokens)
  const cacheCreate = countOrZero(raw.cache_creation_input_tokens)
  const cacheRead = countOrZero(raw.cache_read_input_tokens)
  if (input === null && rawOutput === null && cacheCreate === 0 && cacheRead === 0) return null
  const reasoning = countOrZero(raw.output_tokens_details?.thinking_tokens ?? raw.thinking_tokens)
  const uncachedInput = (input ?? 0) + cacheCreate
  const output = Math.max(rawOutput ?? 0, reasoning)
  return normalizeTurnUsage({ uncachedInput, cacheRead, cacheWrite: cacheCreate, output, reasoning, source: 'claude' })
}

/**
 * Convert a Codex app-server per-turn delta ({ inputTokens, cachedInputTokens, cacheWriteInputTokens?, outputTokens, reasoningOutputTokens?, totalTokens? }).
 * Codex follows OpenAI Responses API: inputTokens INCLUDES cachedInputTokens; reasoningOutputTokens is inside outputTokens.
 */
export function fromCodexDelta(raw) {
  if (!raw || typeof raw !== 'object') return null
  const rawInput = nonNegativeInt(raw.inputTokens)
  const rawOutput = nonNegativeInt(raw.outputTokens)
  if (rawInput === null && rawOutput === null) return null
  const input = rawInput ?? 0
  const rawCached = countOrZero(raw.cachedInputTokens)
  const cacheWrite = countOrZero(raw.cacheWriteInputTokens)
  const reasoning = countOrZero(raw.reasoningOutputTokens)
  const rawTotal = nonNegativeInt(raw.totalTokens)
  const cacheRead = Math.min(input, rawCached)
  const remainderInput = Math.max(0, input - cacheRead)
  // If totalTokens proves cacheWrite was reported outside inputTokens, add it; otherwise it is already inside remainderInput.
  const cacheWriteOutside = cacheWrite > 0 && rawTotal !== null && input + cacheWrite + (rawOutput ?? 0) === rawTotal
  const uncachedInput = cacheWriteOutside ? remainderInput + cacheWrite : Math.max(remainderInput, cacheWrite)
  const output = resolveOutputWithReasoning(rawOutput ?? 0, reasoning, uncachedInput + cacheRead, rawTotal)
  return normalizeTurnUsage({ uncachedInput, cacheRead, cacheWrite, output, reasoning, source: 'codex' })
}

function readCodexBucket(obj) {
  if (!obj || typeof obj !== 'object') return null
  const inputTokens = nonNegativeInt(obj.inputTokens)
  const outputTokens = nonNegativeInt(obj.outputTokens)
  if (inputTokens === null && outputTokens === null) return null
  return {
    inputTokens: inputTokens ?? 0,
    cachedInputTokens: countOrZero(obj.cachedInputTokens),
    cacheWriteInputTokens: countOrZero(obj.cacheWriteInputTokens),
    outputTokens: outputTokens ?? 0,
    reasoningOutputTokens: countOrZero(obj.reasoningOutputTokens),
    totalTokens: nonNegativeInt(obj.totalTokens)
  }
}

function subtractCodexBuckets(total, base) {
  if (!total) return null
  if (!base) return total
  const fields = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens']
  const diff = {}
  for (const key of fields) {
    if (total[key] < base[key]) return null
    diff[key] = total[key] - base[key]
  }
  diff.totalTokens = total.totalTokens !== null && base.totalTokens !== null && total.totalTokens >= base.totalTokens
    ? total.totalTokens - base.totalTokens
    : null
  return diff
}

/**
 * Tracks a single Codex turn's incremental token usage across `thread/tokenUsage/updated` notifications.
 *
 * Codex reports `tokenUsage.total` (cumulative across the entire thread, including previous turns on `thread/resume`)
 * and `tokenUsage.last` (the most recent model request). On the first notification of a turn:
 *   baseline = total - last  (the exact cumulative total prior to this turn)
 * On every notification of this turn (including multi-step tool loops and duplicate notifications):
 *   turnDelta = total - baseline
 */
export function createCodexTurnUsageTracker() {
  let baseline = null
  return {
    seedBaseline(tokenUsage) {
      if (!tokenUsage || typeof tokenUsage !== 'object') return
      const total = readCodexBucket(tokenUsage.total)
      if (total) baseline = total
    },
    update(tokenUsage) {
      if (!tokenUsage || typeof tokenUsage !== 'object') return null
      const total = readCodexBucket(tokenUsage.total)
      const last = readCodexBucket(tokenUsage.last)
      if (!total) return last ? fromCodexDelta(last) : null
      if (!baseline) {
        baseline = last ? subtractCodexBuckets(total, last) : {
          inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0
        }
        baseline ??= {
          inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0
        }
      }
      const delta = subtractCodexBuckets(total, baseline)
      if (delta) return fromCodexDelta(delta)
      // Fallback if thread counters reset (e.g. compaction): re-anchor to this step.
      if (last) {
        baseline = subtractCodexBuckets(total, last) ?? baseline
        return fromCodexDelta(last)
      }
      return fromCodexDelta(total)
    }
  }
}

/**
 * Convert ACP `session/prompt` `result.usage` (empirically verified on Antigravity `agy 1.5.21`:
 * `{ inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens }`
 * where `inputTokens` is disjoint uncached input and `thoughtTokens` is included in `outputTokens`).
 */
export function fromAcpUsage(raw, source = 'antigravity') {
  if (!raw || typeof raw !== 'object') return null
  const rawInput = nonNegativeInt(raw.inputTokens)
  const rawOutput = nonNegativeInt(raw.outputTokens)
  if (rawInput === null && rawOutput === null) return null
  const input = rawInput ?? 0
  const cacheRead = countOrZero(raw.cachedReadTokens ?? raw.cacheReadTokens)
  const cacheWrite = countOrZero(raw.cachedWriteTokens ?? raw.cacheWriteTokens)
  const reasoning = countOrZero(raw.thoughtTokens ?? raw.reasoningTokens)
  const rawTotal = nonNegativeInt(raw.totalTokens)
  // Antigravity reports disjoint inputTokens (inputTokens + cachedReadTokens + outputTokens === totalTokens).
  // Guard against any ACP server that folds cachedReadTokens into inputTokens (inputTokens + outputTokens === totalTokens).
  const foldedCacheRead = cacheRead > 0 && input >= cacheRead && rawTotal !== null
    && input + (rawOutput ?? 0) === rawTotal
  const baseUncached = foldedCacheRead ? input - cacheRead : input
  const uncachedInput = baseUncached + cacheWrite
  const output = resolveOutputWithReasoning(rawOutput ?? 0, reasoning, uncachedInput + cacheRead, rawTotal)
  return normalizeTurnUsage({ uncachedInput, cacheRead, cacheWrite, output, reasoning, source })
}

/** Exact integer formatting with comma thousands separators, matching DSH `formatExactTokens`. */
export function formatExactTokens(value) {
  const safe = nonNegativeInt(value)
  if (safe === null) return '0'
  const digits = String(safe)
  const groups = []
  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(digits.slice(Math.max(0, end - 3), end))
  }
  return groups.join(',')
}

/** Round a cache-read ratio to integer percent units (half-up), matching DSH `token-format.ts`. */
function roundedPercentUnits(cacheReadTokens, denominator) {
  const doubledScale = 200
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = 100
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold = factor * denominatorQuotient + Math.ceil(factor * denominatorRemainder / doubledScale)
    if (cacheReadTokens >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

/**
 * Display-ready cache-hit percentage matching DSH `formatCacheHitPercent`:
 * - Returns null when promptTokens === 0.
 * - Returns '100' only on an exact full hit.
 * - Partial hits that would round to 100% automatically keep enough 9s (e.g. '99.6') to stay honest.
 */
export function formatCacheHitPercent(cacheReadTokens, promptTokens) {
  const read = nonNegativeInt(cacheReadTokens) ?? 0
  const prompt = nonNegativeInt(promptTokens) ?? 0
  if (prompt === 0) return null
  const clampedRead = Math.min(read, prompt)
  const missed = prompt - clampedRead
  if (missed === 0) return '100'
  const rounded = roundedPercentUnits(clampedRead, prompt)
  if (rounded < 100) return String(rounded)
  let distinguishingPlaces = 1
  let scaledDoubleGap = missed * 200
  const denominatorTens = Math.floor(prompt / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = prompt % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor(factor * denominatorOnes / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${'9'.repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`
}

function positiveContext(value) {
  const safe = nonNegativeInt(value)
  return safe !== null && safe > 0 ? safe : undefined
}

/** A window the plugin assumed because the runtime reported none. */
function estimatedWindow(contextTokens) {
  return { contextTokens, contextWindow: ESTIMATED_CONTEXT_WINDOW, contextWindowEstimated: true }
}

/** Latest context sample. These fields are not summed with the turn's cumulative usage. */
export function contextSample(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const contextTokens = positiveContext(raw.contextTokens)
  const contextWindow = positiveContext(raw.contextWindow)
  return {
    ...(contextTokens ? { contextTokens } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(contextWindow && raw.contextWindowEstimated === true ? { contextWindowEstimated: true } : {})
  }
}

/**
 * Keep cumulative turn usage and only the context sample on this report.
 * A later model step that omits the sample clears the previous one.
 * The engine keeps a sample once it has been published, so callers must not
 * publish context until the last step is known.
 */
export function mergeReportedUsage(previous, raw) {
  const usage = normalizeTurnUsage(raw)
  const incoming = contextSample(raw)
  if (!usage && !incoming.contextTokens && !previous) return null
  const rawSource = typeof raw?.source === 'string' && raw.source.trim() ? raw.source.trim() : undefined
  const source = usage?.source ?? rawSource ?? previous?.source
  const next = {
    ...(usage ?? previous ?? {}),
    ...incoming,
    ...(source ? { source } : {})
  }
  if (!incoming.contextTokens) {
    delete next.contextTokens
    delete next.contextWindow
    delete next.contextWindowEstimated
  } else if (!incoming.contextWindowEstimated) {
    // A reported window replaces an earlier assumption, so the estimate mark must not survive.
    delete next.contextWindowEstimated
  }
  if (!normalizeTurnUsage(next) && !next.contextTokens) return null
  return next
}

/** Attach the current step's sample, or strip a stale one when this step has no input. */
export function usageForLatestStep(cumulative, sample) {
  if (!cumulative && !sample?.contextTokens) return null
  if (!sample?.contextTokens) {
    const next = { ...(cumulative ?? {}) }
    delete next.contextTokens
    delete next.contextWindow
    delete next.contextWindowEstimated
    return next
  }
  const next = {
    ...(cumulative ?? {}),
    contextTokens: sample.contextTokens,
    ...(sample.contextWindow ? { contextWindow: sample.contextWindow } : {})
  }
  if (sample.contextWindow && sample.contextWindowEstimated === true) next.contextWindowEstimated = true
  else delete next.contextWindowEstimated
  return next
}

/**
 * Claude `result.modelUsage` window for the model this turn ran.
 * Only that model's entry counts: a key match wins, and a lone entry stands in when the saved alias
 * and the stream's full name differ. Anything else stays unknown, so a helper model's window is never
 * borrowed and no value is invented.
 */
export function contextWindowFromClaudeModelUsage(modelUsage, model) {
  if (!modelUsage || typeof modelUsage !== 'object' || Array.isArray(modelUsage)) return undefined
  const keys = Object.keys(modelUsage)
  if (!keys.length) return undefined
  const entry = typeof model === 'string' && Object.hasOwn(modelUsage, model)
    ? modelUsage[model]
    : keys.length === 1 ? modelUsage[keys[0]] : undefined
  const window = entry && typeof entry === 'object' ? entry.contextWindow : undefined
  return Number.isSafeInteger(window) && window > 0 ? window : undefined
}

/**
 * Replace an assumed window with the one the runtime reported, dropping the estimate mark.
 * A missing sample or an unusable window leaves the sample as it was.
 */
export function withReportedContextWindow(sample, window) {
  if (!sample || !Number.isSafeInteger(window) || window <= 0) return sample
  const next = { ...sample, contextWindow: window }
  delete next.contextWindowEstimated
  return next
}

/** Claude `message_start` prompt size. Output tokens are not part of the occupancy. */
export function contextFromClaudeMessageStart(raw) {
  if (!raw || typeof raw !== 'object') return null
  const input = nonNegativeInt(raw.input_tokens)
  const cacheRead = nonNegativeInt(raw.cache_read_input_tokens) ?? 0
  const cacheCreate = nonNegativeInt(raw.cache_creation_input_tokens) ?? 0
  if (input === null && cacheRead === 0 && cacheCreate === 0) return null
  const contextTokens = (input ?? 0) + cacheRead + cacheCreate
  if (!contextTokens) return null
  // Claude reports no window, so the 200k is the plugin's assumption.
  return estimatedWindow(contextTokens)
}

/** Last DSH agent step. Output tokens are not part of the occupancy. */
export function contextFromDshStep(raw) {
  if (!raw || typeof raw !== 'object') return null
  const input = nonNegativeInt(raw.inputTokens)
  const cacheRead = nonNegativeInt(raw.cacheReadTokens) ?? 0
  const cacheWrite = nonNegativeInt(raw.cacheWriteTokens) ?? 0
  if (input === null && cacheRead === 0 && cacheWrite === 0) return null
  const contextTokens = (input ?? 0) + cacheRead + cacheWrite
  if (!contextTokens) return null
  // The DSH pool reports no window, so the 200k is the plugin's assumption.
  return estimatedWindow(contextTokens)
}

/** Antigravity ACP `usage_update`. `used: 0` is not a usable sample. */
export function contextFromAcpUsageUpdate(raw) {
  if (!raw || typeof raw !== 'object') return null
  const contextTokens = positiveContext(raw.used)
  if (!contextTokens) return null
  const contextWindow = positiveContext(raw.size)
  return { contextTokens, ...(contextWindow ? { contextWindow } : {}) }
}

/** MiniMax ACP `usage_update`. `size` is the session's real window; without it the 200k is an assumption. */
export function minimaxContext(raw) {
  const used = raw?.used
  const size = raw?.size
  if (!Number.isSafeInteger(used) || used <= 0) return null
  return Number.isSafeInteger(size) && size >= used
    ? { contextTokens: used, contextWindow: size }
    : estimatedWindow(used)
}

/** Compact occupancy text, e.g. 142000 → "142k", 23288 → "23k". */
export function formatContextK(value) {
  const safe = nonNegativeInt(value)
  if (safe === null) return ''
  if (safe < 1000) return String(safe)
  return `${Math.round(safe / 1000)}k`
}

function unknownContextText(round) {
  return Number.isSafeInteger(round) && round > 0
    ? `用量未知 · 本会话第 ${round} 轮`
    : '用量未知'
}

/**
 * Card occupancy. The denominator is `contextLimit`, the same ceiling auto-rotate uses.
 * Cursor and a missing sample stay unknown: no bar and no invented number.
 * `tone` is the color class suffix: ok, warn (≥80%), over (≥100%).
 */
export function contextOccupancy(usage, { runtime, override, round, globalDefault } = {}) {
  if (runtime === 'cursor' || !positiveContext(usage?.contextTokens)) {
    return { known: false, text: unknownContextText(round) }
  }
  const tokens = positiveContext(usage.contextTokens)
  const limit = contextLimit(positiveContext(usage.contextWindow), override, globalDefault)
  const ratio = tokens / limit
  const tone = ratio >= 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok'
  return {
    known: true,
    text: `${formatContextK(tokens)} / ${formatContextK(limit)}`,
    tone,
    className: `is-${tone}`,
    percent: Math.min(100, Math.round(ratio * 100)),
    tokens,
    limit
  }
}

/** 1-based index of this turn among the same bot and session. */
export function sessionRound(turns, turn) {
  if (!turn?.operationId || !turn.botId || !turn.sessionId) return null
  const same = []
  for (const item of turns ?? []) {
    if (item?.botId === turn.botId && item.sessionId === turn.sessionId) same.push(item)
  }
  same.sort((a, b) => (a.timelineSequence ?? 0) - (b.timelineSequence ?? 0)
    || String(a.operationId).localeCompare(String(b.operationId)))
  const index = same.findIndex(item => item.operationId === turn.operationId)
  return index >= 0 ? index + 1 : null
}

/** Format the compact turn-header badge, e.g. "757,035 tok · 缓存 91%". Returns null if no usage. */
export function formatUsagePill(raw) {
  const usage = normalizeTurnUsage(raw)
  if (!usage) return null
  const totalText = `${formatExactTokens(usage.total)} tok`
  const hit = formatCacheHitPercent(usage.cacheRead, usage.uncachedInput + usage.cacheRead)
  return hit !== null ? `${totalText} · 缓存 ${hit}%` : totalText
}
