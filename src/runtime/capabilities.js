export const PORTRAIT_COUNT = 20
export const PORTRAIT_IDS = Array.from({ length: PORTRAIT_COUNT }, (_, i) => 'portrait-' + String(i).padStart(2, '0'))

export function portraitIndexFromId(id) {
  if (typeof id !== 'string') return -1
  const match = /^portrait-(\d{2})$/.exec(id)
  if (!match) return -1
  const index = Number(match[1])
  return Number.isInteger(index) && index >= 0 && index < PORTRAIT_COUNT ? index : -1
}

export function portraitPosition(index) {
  const safe = ((Number(index) || 0) % PORTRAIT_COUNT + PORTRAIT_COUNT) % PORTRAIT_COUNT
  return `${(safe % 5) * 25}% ${(Math.floor(safe / 5) * 100) / 3}%`
}

export function hashBotId(id) {
  const text = String(id ?? '')
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

export function assignPortraitMap(bots = []) {
  const map = new Map()
  const used = new Set()
  const pending = []
  for (const bot of bots) {
    if (!bot?.id) continue
    if (bot.avatar?.kind === 'upload') continue
    const explicit = bot.avatar?.kind === 'portrait' ? portraitIndexFromId(bot.avatar.id) : -1
    if (explicit >= 0) {
      map.set(bot.id, explicit)
      used.add(explicit)
    } else {
      pending.push(bot)
    }
  }
  pending.sort((a, b) => String(a.id).localeCompare(String(b.id)))
  for (const bot of pending) {
    const base = hashBotId(bot.id) % PORTRAIT_COUNT
    let chosen = base
    for (let step = 0; step < PORTRAIT_COUNT; step++) {
      const candidate = (base + step) % PORTRAIT_COUNT
      if (!used.has(candidate)) {
        chosen = candidate
        break
      }
    }
    map.set(bot.id, chosen)
    used.add(chosen)
  }
  return map
}

export function resolvePortraitIndex(bot, allBots, fallbackIndex) {
  if (typeof fallbackIndex === 'number' && fallbackIndex >= 0 && fallbackIndex < PORTRAIT_COUNT) {
    return fallbackIndex
  }
  if (bot?.avatar?.kind === 'portrait') {
    const explicit = portraitIndexFromId(bot.avatar.id)
    if (explicit >= 0) return explicit
    if (typeof bot.avatar.index === 'number' && bot.avatar.index >= 0 && bot.avatar.index < PORTRAIT_COUNT) {
      return bot.avatar.index
    }
  }
  if (Array.isArray(allBots) && allBots.length > 0 && bot?.id) {
    const assigned = assignPortraitMap(allBots).get(bot.id)
    if (typeof assigned === 'number') return assigned
  }
  return hashBotId(bot?.id ?? bot?.name ?? '') % PORTRAIT_COUNT
}

export const authModes = ['local', 'oauth', 'api']
export const permissionModes = ['full-access', 'workspace-write', 'ask', 'read-only']
export const permissionLabels = {
  'full-access': '完全权限',
  'workspace-write': '工作区内修改',
  ask: '逐次审批',
  'read-only': '只读'
}
export const cliLabels = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor', minimax: 'MiniMax Code', pi: 'PI'
}
const cliModelIdPattern = /^[a-z0-9@/][a-z0-9_./:@+%[\]-]{0,159}$/i
export const isCliModelId = id => typeof id === 'string' && cliModelIdPattern.test(id)

const legacyCursorBracket = /^([^[\]]+)\[(.*)\]$/

export function splitSavedModel(selection, models) {
  if (selection.customModel || !selection.model) return selection
  for (const model of models) {
    const variant = model.efforts.find(option => option.modelId === selection.model)
    if (variant) return { ...selection, model: model.id, effort: selection.effort ?? variant.id }
  }
  const bracket = legacyCursorBracket.exec(selection.model)
  if (bracket) {
    const base = models.find(model => model.id === bracket[1])
    if (base) {
      let effort = selection.effort
      if (!effort && bracket[2]) {
        for (const pair of bracket[2].split(',')) {
          const [rawKey, rawVal] = pair.split('=')
          const key = rawKey?.trim().toLowerCase()
          const val = rawVal?.trim()
          if (val && (key === 'reasoning_effort' || key === 'reasoning' || key === 'effort')) {
            if (base.efforts.some(option => option.id === val)) {
              effort = val
              break
            }
          }
        }
      }
      return { ...selection, model: base.id, ...(effort ? { effort } : {}) }
    }
  }
  return selection
}

/** Describe the effective model and effort from the same catalog used to select them. */
export function catalogModelDisplay(selection = {}, catalog, actualId, actualEffort) {
  const models = catalog?.models ?? []
  const normalized = splitSavedModel(selection, models)
  if (normalized.customModel) {
    const effort = actualEffort ?? normalized.effort
    return { label: actualId ?? normalized.model, effort, effortLabel: effort }
  }
  const id = actualId ?? normalized.model ?? catalog?.defaultModel
  const row = id ? models.find(item => item.id === id || item.effectiveModel === id ||
    item.efforts.some(option => option.modelId === id || option.effectiveModel === id)) : undefined
  const variant = actualId && row?.efforts.find(option => option.modelId === actualId || option.effectiveModel === actualId)
  const effort = actualEffort ?? variant?.id ?? normalized.effort ?? row?.defaultEffort
  const option = row?.efforts.find(item => item.id === effort)
  const mapped = option?.effectiveModel ?? row?.effectiveModel
  const label = mapped && (row.label?.includes('→') || mapped !== row.id)
    ? mapped
    : row?.label ?? actualId ?? normalized.model ?? catalog?.defaultModelName ?? catalog?.defaultModel
  return { label, effort, effortLabel: option?.label ?? effort }
}

// Use wire tool names and ACP tool kinds rather than human-readable descriptions.
export function toolCategory(name, kind) {
  const names = [kind, name].filter(value => typeof value === 'string')
    .map(value => value.toLowerCase().replace(/[^a-z]/g, ''))
  if (names.some(value => /^(?:command|commandexecution|itemcommandexecutionrequestapproval|bash|bashpersistent|pwsh|pwshpersistent|shell|shellcommand|terminal|runcommand|exec|execute|execcommand)$/.test(value))) return 'command'
  if (names.some(value => /^(?:read|readfiles?|readimage|viewfile)$/.test(value))) return 'read'
  if (names.some(value => /^(?:edit|filechange|itemfilechangerequestapproval|write|writefiles?|editfiles?|applypatch|strreplaceeditor|multiedit|replace)$/.test(value))) return 'write'
  return 'other'
}

export function isToolInProgress(status) {
  return ['running', 'calling', 'in_progress', 'pending', 'auto-allowed'].includes(status)
}

export function isToolFailure(status) {
  return ['error', 'failed', 'denied', 'declined', 'rejected', 'cancelled'].includes(status)
}

export const minimaxPermissionModes = Object.freeze({
  'workspace-write': 'default',
  'full-access': 'bypassPermissions'
})

export function cliCapabilities(runtime) {
  if (runtime === 'pi') return { chat: false, readOnly: true, customModel: false, auth: ['local'], permissions: {
    'full-access': { supported: true },
    'workspace-write': { supported: false, reason: 'Pi 没有工作区沙箱' },
    ask: { supported: false, reason: 'Pi 没有逐次审批' },
    'read-only': { supported: true }
  } }
  if (runtime === 'minimax') {
    const unavailable = { supported: false, reason: 'MiniMax 0.8.2 原生不支持' }
    return { chat: false, readOnly: false, customModel: false, auth: ['oauth', 'api'],
      permissions: Object.fromEntries(permissionModes.map(mode => [mode,
        Object.hasOwn(minimaxPermissionModes, mode) ? { supported: true } : unavailable])) }
  }
  const readOnly = runtime === 'claude' || runtime === 'codex' || runtime === 'dsh-agent' || runtime === 'dsh-chat'
  return {
    chat: runtime === 'claude',
    readOnly,
    customModel: runtime === 'claude' || runtime === 'codex',
    auth: runtime === 'antigravity' ? ['local'] : authModes,
    permissions: {
      'full-access': { supported: true },
      'workspace-write': { supported: true },
      ask: { supported: true },
      'read-only': readOnly
        ? { supported: true }
        : { supported: false, reason: '此 ACP 版本无法保证只读执行' }
    }
  }
}
