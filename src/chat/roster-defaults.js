import { PORTRAIT_IDS, resolvePortraitIndex } from '../runtime/capabilities.js'

const CLI_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  cursor: 'Cursor'
}

const EFFORT_LABELS = {
  low: '低',
  medium: '中',
  high: '高',
  低: '低',
  中: '中',
  高: '高'
}

function contextLimitField(bot) {
  return Number.isSafeInteger(bot.contextLimit) && bot.contextLimit > 0
    ? { contextLimit: bot.contextLimit }
    : {}
}

export function normalizeRosterBot(bot, assignedIndex) {
  if (!bot) return null
  const resolveAvatar = () => {
    if (bot.avatar?.kind === 'upload') {
      return {
        kind: 'upload',
        id: bot.avatar.id,
        url: bot.avatar.url ?? ('/api/p5-bots/roster/avatar?id=' + encodeURIComponent(bot.avatar.id))
      }
    }
    const index = resolvePortraitIndex(bot, undefined, assignedIndex)
    return { kind: 'portrait', id: PORTRAIT_IDS[index], index }
  }
  if (bot.selection) {
    const sel = bot.selection
    const isPool = sel.runtime === 'dsh-chat' || sel.runtime === 'dsh-agent'
    const label = isPool
      ? (sel.provider?.includes('deepseek') ? 'DeepSeek' : sel.provider?.includes('openai') ? 'GPT' : (sel.model || sel.provider || 'DSH'))
      : (CLI_LABELS[sel.runtime] ?? sel.runtime)
    return {
      id: bot.id,
      name: bot.name,
      role: bot.role ?? '',
      avatar: resolveAvatar(),
      runtimeKind: isPool ? 'pool' : 'cli',
      runtime: sel.runtime,
      runtimeLabel: label,
      selection: sel,
      model: sel.model ?? '',
      effort: sel.effort ? (EFFORT_LABELS[sel.effort] ?? sel.effort) : '',
      permission: bot.permission ?? 'ask',
      paused: Boolean(bot.paused),
      ...contextLimitField(bot)
    }
  }
  return {
    id: bot.id,
    name: bot.name,
    role: bot.role ?? '',
    avatar: resolveAvatar(),
    runtimeKind: bot.runtimeKind === 'pool' ? 'pool' : 'cli',
    runtime: bot.runtime ?? 'antigravity',
    runtimeLabel: bot.runtimeLabel ?? 'Antigravity',
    model: bot.model ?? '',
    effort: bot.effort ?? '',
    permission: bot.permission ?? 'ask',
    paused: Boolean(bot.paused),
    ...contextLimitField(bot)
  }
}
