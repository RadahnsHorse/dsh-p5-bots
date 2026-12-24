function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * The context window the scheduler last used for a member, as long as it still belongs to the
 * model the member is configured with. Never borrows another member's or an older model's window.
 *
 * `occupancy` tells the settings page what is known about this member and model:
 * `reported` (a turn reported context tokens), `never` (turns ran but none reported any) or
 * `unknown` (no turn has run with this model yet).
 */
export function memberContextWindow(store, bot) {
  const { runtime, model } = bot?.selection ?? {}
  const base = {
    runtime: typeof runtime === 'string' ? runtime : null,
    model: typeof model === 'string' && model ? model : null,
    window: null,
    estimated: false,
    occupancy: 'unknown'
  }
  // Without a saved model there is nothing to match a stored sample against.
  if (!base.runtime || !base.model || typeof store?.listGroups !== 'function' || typeof store?.listTurns !== 'function') return base
  let matched = false
  let reported = false
  let latest = null
  for (const group of store.listGroups()) {
    for (const turn of store.listTurns(group.id)) {
      if (turn?.botId !== bot.id || turn.model?.runtime !== runtime || turn.model?.selectionModel !== model) continue
      matched = true
      if (!positiveInt(turn.usage?.contextTokens)) continue
      reported = true
      const window = positiveInt(turn.usage?.contextWindow)
      if (!window) continue
      const rank = Number.isSafeInteger(turn.timelineSequence) ? turn.timelineSequence : 0
      if (!latest || rank >= latest.rank) {
        latest = { rank, window, estimated: turn.usage.contextWindowEstimated === true }
      }
    }
  }
  if (!matched) return base
  if (!reported) return { ...base, occupancy: 'never' }
  return { ...base, occupancy: 'reported', window: latest?.window ?? null, estimated: latest?.estimated === true }
}
