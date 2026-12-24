// How many turns one bot may run at once, across different groups.
// A bot never runs two turns in the same group: each group has its own provider session.

export const DEFAULT_BOT_PARALLEL = 3

// Claude and Codex passed the E0 isolated probes. DSH Agent and DSH Chat are covered
// by the interleaved two-group adapter tests in dsh-parallel.test.js. Antigravity,
// Cursor and MiniMax share the ACP adapter, whose isolation is covered by
// acp-parallel.test.js. A runtime missing here still falls back to 1.
export const RUNTIME_PARALLEL_CAP = Object.freeze({
  claude: 3, codex: 3, 'dsh-agent': 3, 'dsh-chat': 3, antigravity: 3, cursor: 3, minimax: 3, pi: 2
})

const positiveInteger = (value) => Number.isSafeInteger(value) && value >= 1

/** Effective concurrent-turn limit for a roster bot. Unknown bot or runtime means 1. */
export function slotLimitFor(bot) {
  const cap = RUNTIME_PARALLEL_CAP[bot?.selection?.runtime]
  if (!positiveInteger(cap)) return 1
  const wanted = positiveInteger(bot.maxConcurrent) ? bot.maxConcurrent : DEFAULT_BOT_PARALLEL
  return Math.min(wanted, cap)
}
