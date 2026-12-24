import { splitSavedModel } from './capabilities.js'

function levelId(level) {
  return typeof level === 'string' ? level : level?.id
}

export function effortRank(levels, id) {
  if (typeof id !== 'string' || !id) return -1
  return (levels ?? []).findIndex(level => levelId(level) === id)
}

export function clampToCeiling(requested, ceiling, levels) {
  const rank = effortRank(levels, requested)
  if (rank < 0) return { ok: false }
  if (!ceiling) return { ok: true, effort: requested, clamped: false }
  const capRank = effortRank(levels, ceiling)
  if (capRank < 0) return { ok: false, stale: true }
  if (rank <= capRank) return { ok: true, effort: requested, clamped: false }
  return { ok: true, effort: ceiling, clamped: true }
}

export function effortCeiling(cap, defaultEffort, levels) {
  if (typeof cap === 'string' && cap && effortRank(levels, cap) >= 0) return cap
  const fallback = typeof defaultEffort === 'string' && effortRank(levels, defaultEffort) >= 0
    ? defaultEffort
    : ''
  if (typeof cap === 'string' && cap) return fallback || levelId(levels[0]) || ''
  return fallback
}

function boundToCeiling(candidate, ceiling, levels) {
  if (!ceiling || effortRank(levels, ceiling) < 0) return candidate
  const rank = effortRank(levels, candidate)
  if (rank < 0) return ceiling
  const clamped = clampToCeiling(candidate, ceiling, levels)
  return clamped.ok ? clamped.effort : ceiling
}

export function effortLine(label, source, unsupported = false) {
  if (unsupported) return '不支持调档'
  return `强度 ${label || '默认'} · ${source}`
}

export function chooseTurnEffort({ selection, levels = [], defaultEffort, cap, tasks = [], manual } = {}) {
  const base = selection && typeof selection === 'object' ? { ...selection } : {}
  if (!levels.length) {
    delete base.effort
    return {
      selection: base,
      meta: { unsupported: true, source: '不支持调档', effortLine: effortLine('', '', true) }
    }
  }
  const ceiling = effortCeiling(cap, defaultEffort, levels)
  let effort = defaultEffort || undefined
  let source = '默认'
  let taskNumber
  const manualId = typeof manual === 'string' ? manual.trim() : ''
  if (manualId && effortRank(levels, manualId) >= 0) {
    effort = manualId
    source = 'Joker 手调'
  } else {
    const ranked = []
    for (const task of tasks) {
      if (task?.status && task.status !== 'in-progress') continue
      const rank = effortRank(levels, task?.effort)
      if (rank < 0) continue
      ranked.push({ task, rank })
    }
    if (ranked.length) {
      ranked.sort((left, right) => right.rank - left.rank || right.task.number - left.task.number)
      const winner = ranked[0].task
      effort = winner.effort
      source = `任务 #${winner.number}`
      taskNumber = winner.number
    }
  }
  effort = boundToCeiling(effort, ceiling, levels)
  if (effort) base.effort = effort
  else delete base.effort
  const match = levels.find(level => levelId(level) === effort)
  const label = match?.label ?? effort
  return {
    selection: base,
    meta: {
      unsupported: false,
      effort,
      effortLabel: label,
      source,
      ...(taskNumber ? { taskNumber } : {}),
      effortLine: effortLine(label, source)
    }
  }
}

export function effortWhenCatalogDown({
  selection, savedLevels = [], defaultEffort, cap, tasks = [], manual
} = {}) {
  const savedDefault = defaultEffort ?? selection?.effort
  if (savedLevels.length) {
    return chooseTurnEffort({
      selection, levels: savedLevels, defaultEffort: savedDefault, cap, tasks, manual
    })
  }
  const base = selection && typeof selection === 'object' ? { ...selection } : {}
  const explicitCap = typeof cap === 'string' && cap ? cap : ''
  const effort = explicitCap || (typeof savedDefault === 'string' && savedDefault ? savedDefault : undefined)
  if (effort) base.effort = effort
  else delete base.effort
  return {
    selection: base,
    meta: {
      unsupported: false,
      source: '默认',
      ...(effort ? { effort, effortLabel: effort } : {}),
      effortLine: effortLine(effort, '默认')
    }
  }
}

function selectionKey(selection) {
  const current = selection ?? {}
  return JSON.stringify([current.runtime, current.provider, current.model, current.authMode])
}

function savedOrder(bot) {
  return Array.isArray(bot?.effortOrder) ? bot.effortOrder.filter(id => typeof id === 'string' && id) : []
}

function catalogFacts(catalog, selection) {
  if (catalog?.state !== 'ready') return null
  const entry = catalog.providers?.find(item => item.id === (selection.provider ?? selection.runtime))
  const models = (entry?.models ?? []).map(model => ({ ...model, efforts: model.efforts ?? [] }))
  // Extract the legacy model's embedded default without caching the roster's explicit effort.
  const normalized = splitSavedModel({ ...selection, effort: undefined }, models)
  const row = models.find(item => item.id === (normalized.model ?? entry?.defaultModel ?? catalog.defaultModel))
  if (!row) return null
  const levels = row.efforts.map(option => ({ id: option.id, label: option.label ?? option.id }))
  if (!levels.length) return { support: 'unsupported', levels: [] }
  return { support: 'ready', levels, modelDefault: normalized.effort ?? row.defaultEffort }
}

export function resolveCatalogTurnEffort({ bot, policy, tasks, manual }) {
  const selection = bot.selection ?? {}
  const settings = { selection, cap: bot.effortCap, tasks, manual }
  if (!policy || policy.support === 'unavailable') {
    return effortWhenCatalogDown({ ...settings, savedLevels: savedOrder(bot) })
  }
  return chooseTurnEffort({
    ...settings, levels: policy.levels, defaultEffort: policy.defaultEffort
  })
}

function composeEffortPolicy(bot, facts) {
  const selection = bot.selection ?? {}
  const base = { defaultEffort: selection.effort, cap: bot.effortCap || undefined }
  const key = selectionKey(selection)
  if (facts?.key === key && facts.support === 'ready') {
    return {
      ...base,
      levels: facts.levels.map(level => ({ ...level })),
      support: 'ready',
      defaultEffort: base.defaultEffort ?? facts.modelDefault
    }
  }
  if (facts?.key === key && facts.support === 'unsupported') {
    return { ...base, levels: [], support: 'unsupported' }
  }
  const order = savedOrder(bot)
  if (order.length) return { ...base, levels: order.map(id => ({ id, label: id })), support: 'ready' }
  return { ...base, levels: [], support: 'unavailable' }
}

export function createEffortCatalog(loadCatalog) {
  const cache = new Map()
  function cachedFacts(bot) {
    const hit = cache.get(bot.id)
    return hit?.key === selectionKey(bot.selection) ? hit : null
  }
  return {
    policy(bot) {
      if (!bot?.id) return null
      return composeEffortPolicy(bot, cachedFacts(bot))
    },
    async resolve(bot, { refresh = false } = {}) {
      if (!bot?.id) return null
      const known = cachedFacts(bot)
      if (known && !refresh) return composeEffortPolicy(bot, known)
      const selection = bot.selection ?? {}
      let catalog = null
      try { catalog = await loadCatalog(selection, bot.id) }
      catch { catalog = null }
      const facts = catalogFacts(catalog, selection)
      if (facts) cache.set(bot.id, { key: selectionKey(selection), ...facts })
      return composeEffortPolicy(bot, cachedFacts(bot))
    }
  }
}
