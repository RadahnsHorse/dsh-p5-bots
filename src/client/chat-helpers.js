/**
 * Pure UI helpers for M5 ChatView:
 * - @ autocomplete detection, filtering, and insertion
 * - Bubble inline rich-text tokenization (`code` + @mentions)
 * - Elapsed time formatting
 * - Timeline assembly (owner messages, completed/streaming/queued/error/stopped/quiet turns, handoff dividers)
 */

import { MentionError, ownerAudience } from '../engine/mentions.js'
import { isToolFailure, isToolInProgress, toolCategory } from '../runtime/capabilities.js'
import { tokenizeLocalPaths } from '../runtime/file-path.js'

export function detectMentionTrigger(text, cursorPos) {
  const pos = Number.isInteger(cursorPos) ? cursorPos : text.length
  const head = text.slice(0, pos)
  const match = /(?:^|[\s，。！？；：、(\[（【])@([^\s@]*)$/.exec(head)
  if (!match) return null
  const query = match[1]
  const start = pos - query.length - 1
  return { start, end: pos, query }
}

export function buildMentionCandidates(members, botsById, memberStates, query = '') {
  const q = query.trim().toLowerCase()
  const list = [
    {
      key: '__all__',
      insertText: '@全体 ',
      label: '@全体',
      isAll: true,
      hint: `唤醒群内全部 ${members.length} 位成员`
    },
    ...members.map((m) => {
      const bot = botsById.get(m.id)
      const status = memberStates.get(m.id) ?? (m.paused ? 'paused' : 'idle')
      return {
        key: m.id,
        id: m.id,
        insertText: `@${m.name} `,
        label: `@${m.name}`,
        name: m.name,
        isAll: false,
        runtimeKind: bot?.runtimeKind ?? 'cli',
        runtimeLabel: bot?.runtimeLabel ?? 'Antigravity',
        status
      }
    })
  ]
  if (!q) return list
  return list.filter((item) => {
    if (item.isAll) return '全体'.includes(q) || 'everyone'.includes(q) || 'all'.includes(q)
    return item.name.toLowerCase().includes(q) || item.runtimeLabel.toLowerCase().includes(q)
  })
}

export function applyMentionInsert(text, trigger, candidate) {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  const next = before + candidate.insertText + after
  return { text: next, cursor: before.length + candidate.insertText.length }
}

const ENV_NAMES = ['ALLUSERSPROFILE', 'APPDATA', 'COMSPEC', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA',
  'PATH', 'PATHEXT', 'PROMPT', 'PSMODULEPATH', 'PUBLIC', 'SYSTEMROOT', 'TEMP', 'TMP', 'USER', 'USERNAME',
  'USERPROFILE', 'WINDIR']

// A slash (or, for Codex, a dollar) that should open the skill menu. Dollar skips env vars and amounts.
export function detectSlashTrigger(text, cursorPos, { dollar = false } = {}) {
  const pos = Number.isInteger(cursorPos) ? cursorPos : text.length
  const head = text.slice(0, pos)
  const slash = /(?:^|\s)\/([^\s/]*)$/.exec(head)
  if (slash) {
    const query = slash[1]
    return { start: pos - query.length - 1, end: pos, query, sigil: '/' }
  }
  if (!dollar) return null
  const buck = /(?:^|\s)\$(\S*)$/.exec(head)
  if (!buck) return null
  const query = buck[1]
  if (/^\d/.test(query)) return null
  const upper = query.toUpperCase()
  if (upper && ENV_NAMES.some(name => name.startsWith(upper))) return null
  return { start: pos - query.length - 1, end: pos, query, sigil: '$' }
}

function subsequence(name, query) {
  let at = 0
  for (const char of name) {
    if (char === query[at]) at += 1
    if (at === query.length) return true
  }
  return false
}

// Exact, then prefix, then contains, then letters in order, then the description. Null means no match.
export function filterSkillCandidates(skills, query = '') {
  const q = query.trim().toLowerCase()
  const ranked = []
  for (const skill of skills ?? []) {
    const name = String(skill.name ?? '').toLowerCase()
    const description = String(skill.description ?? '').toLowerCase()
    let rank = 0
    if (q) {
      if (name === q) rank = 0
      else if (name.startsWith(q)) rank = 1
      else if (name.includes(q)) rank = 2
      else if (subsequence(name, q)) rank = 3
      else if (description.includes(q)) rank = 4
      else continue
    }
    ranked.push({ skill, rank })
  }
  ranked.sort((left, right) => left.rank - right.rank || left.skill.name.localeCompare(right.skill.name))
  return ranked.map(item => item.skill)
}

// CLI built-in commands rank like skills; the optional argument hint is the last field searched.
export function filterCliCommands(commands, query = '') {
  const q = query.trim().toLowerCase()
  const ranked = []
  for (const command of commands ?? []) {
    const name = String(command.name ?? '').toLowerCase()
    const description = String(command.description ?? '').toLowerCase()
    const hint = String(command.inputHint ?? '').toLowerCase()
    let rank = 0
    if (q) {
      if (name === q) rank = 0
      else if (name.startsWith(q)) rank = 1
      else if (name.includes(q)) rank = 2
      else if (subsequence(name, q)) rank = 3
      else if (description.includes(q)) rank = 4
      else if (hint.includes(q)) rank = 5
      else continue
    }
    ranked.push({ command, rank })
  }
  ranked.sort((left, right) => left.rank - right.rank ||
    String(left.command.name ?? '').localeCompare(String(right.command.name ?? '')))
  return ranked.map(item => item.command)
}

export function applyCliCommandInsert(text, trigger, command) {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  const insert = (command.token || '/' + command.name) + (command.acceptsArgs ? ' ' : '')
  return { text: before + insert + after, cursor: before.length + insert.length }
}

export const CLI_COMMAND_PENDING_NOTE = '该成员运行后获取'
export const CODEX_SKILL_SIGIL_HINT = 'Codex 技能请输 $'
export const CLI_COMMAND_ATTACHMENT_BLOCK = 'CLI 命令仅支持单成员独立执行，不支持附带附件'
export const CLI_COMMAND_MULTI_TARGET_BLOCK = 'CLI 命令仅支持单成员独立执行，请只保留一位成员'

// Old backends omit the CLI command fields entirely; treat that as "no command group".
export function normalizeCliCommands(catalog) {
  const state = catalog?.cliCommandsState
  return {
    state: state === 'ready' || state === 'pending-run' ? state : 'unsupported',
    commands: Array.isArray(catalog?.cliCommands) ? catalog.cliCommands : [],
    note: typeof catalog?.cliCommandsNote === 'string' ? catalog.cliCommandsNote : ''
  }
}

/**
 * Sections of the `/` menu. Codex keeps `$` for skills, so its `/` only lists CLI commands.
 * `entries` is the flattened, keyboard-navigable order across both groups.
 */
export function buildSlashMenu({ catalog, query = '', sigil = '/', isCodex = false } = {}) {
  const cli = normalizeCliCommands(catalog)
  const trimmed = String(query ?? '').trim()
  const slash = sigil === '/'
  const showSkills = !(isCodex && slash)
  const commands = slash ? filterCliCommands(cli.commands, query) : []
  let cliVisible = false
  let cliNote = ''
  if (slash && cli.state === 'ready') {
    cliVisible = commands.length > 0
  } else if (slash && cli.state === 'pending-run') {
    cliVisible = !trimmed
    cliNote = cli.note || CLI_COMMAND_PENDING_NOTE
  }
  const skills = showSkills ? filterSkillCandidates(catalog?.skills, query) : []
  // An empty group keeps its title to itself: no member, still loading, unsupported or no match all stay header-less.
  const skillVisible = skills.length > 0
  return {
    sections: [
      { kind: 'cli', title: 'CLI 命令', visible: cliVisible, items: cliVisible ? commands : [], note: cliNote },
      { kind: 'skill', title: '技能', visible: skillVisible, items: skills, note: '' }
    ],
    entries: [
      ...(cliVisible ? commands.map(command => ({ kind: 'cli', item: command })) : []),
      ...skills.map(skill => ({ kind: 'skill', item: skill }))
    ],
    hint: isCodex && slash ? CODEX_SKILL_SIGIL_HINT : ''
  }
}

export function stepMenuIndex(index, length, delta) {
  if (!length) return 0
  return (index + delta + length) % length
}

// The draft still has to open with the picked `/name`, optionally after leading `@… ` mentions.
export function matchCliCommandDraft(text, command) {
  if (!command) return null
  const token = command.token || '/' + command.name
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp('^\\s*((?:@[^\\s@]+\\s+)*)' + escaped + '(?=\\s|$)([\\s\\S]*)$').exec(String(text ?? ''))
  if (!match) return null
  return {
    name: command.name,
    args: (match[2] ?? '').trim(),
    mentions: (match[1] ?? '').match(/@[^\s@]+/g) ?? []
  }
}

const COMMAND_PROBE = '\u0000p5-command-probe'
const MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu
// Shapes the engine blanks before it reads mentions: file references, quoted names, image markers, code spans.
const MENTION_NOISE = /\[Image #\d+\]|@"[^"\r\n]*"|@(?:[\\/~]|[a-z]:[\\/])\S*|`[^`\n]*`/giu

function mentionTokens(text) {
  const prose = String(text ?? '').replace(MENTION_NOISE, ' ')
  const tokens = []
  let end = 0
  for (const match of prose.matchAll(MENTION_START)) {
    const start = match.index + match[1].length
    if (start < end) continue
    const token = /^[^\s@]*/u.exec(prose.slice(start + 1))?.[0] ?? ''
    end = start + 1 + token.length
    tokens.push('@' + token)
  }
  return tokens
}

/**
 * Which single member a CLI command would run on, decided by the engine's own mention rules so the
 * composer never promises a command the backend refuses: every `@` has to name exactly one unpaused
 * member, `@全体`/`@everyone` and unknown or ambiguous names block it, and a draft without mentions
 * falls back to the DM member or the one reply member.
 */
export function commandAudience({ draft = '', members = [], isDm = false, dmBotId = '', replyMode = null } = {}) {
  const roster = (members ?? []).map(member => ({
    id: member?.id, name: member?.name, paused: Boolean(member?.paused)
  }))
  const tokens = mentionTokens(draft)
  if (!tokens.length) {
    const wanted = isDm ? dmBotId : replyMode?.kind === 'bot' ? replyMode.botId : ''
    const member = roster.find(item => item.id === wanted && !item.paused)
    return member ? { ok: true, botId: member.id } : { ok: false, reason: 'no-target' }
  }
  // The probe only shows up in the audience when a broadcast pulled in every member.
  const probe = {
    members: [...roster, { id: COMMAND_PROBE, name: COMMAND_PROBE, paused: false }],
    replyMode: { kind: 'mentions' }
  }
  const picked = new Set()
  for (const token of tokens) {
    let audience
    try {
      audience = ownerAudience(token, probe)
    } catch (error) {
      if (!(error instanceof MentionError)) throw error
      return { ok: false, reason: 'unknown' }
    }
    if (audience.ids.includes(COMMAND_PROBE)) return { ok: false, reason: 'broadcast' }
    if (audience.ids.length !== 1) return { ok: false, reason: 'paused' }
    picked.add(audience.ids[0])
  }
  return picked.size === 1 ? { ok: true, botId: [...picked][0] } : { ok: false, reason: 'multi' }
}

/**
 * Turn the picked CLI command into the `POST /send` field. A broken prefix silently drops back to
 * normal chat; attachments and anything but one clear member block the send with a reason instead.
 */
export function resolveCliCommandSend({
  draft, command, members = [], attachmentCount = 0, isDm = false, dmBotId = '', replyMode = null
} = {}) {
  if (!command) return { cliCommand: null, blocked: '' }
  const matched = matchCliCommandDraft(draft, command)
  if (!matched) return { cliCommand: null, blocked: '' }
  if (matched.args && !command.acceptsArgs) return { cliCommand: null, blocked: '' }
  if (attachmentCount > 0) return { cliCommand: null, blocked: CLI_COMMAND_ATTACHMENT_BLOCK }
  if (!commandAudience({ draft, members, isDm, dmBotId, replyMode }).ok) {
    return { cliCommand: null, blocked: CLI_COMMAND_MULTI_TARGET_BLOCK }
  }
  return {
    cliCommand: { name: matched.name, ...(matched.args ? { args: matched.args } : {}) },
    blocked: ''
  }
}

export function applySkillInsert(text, trigger, skill) {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  const token = skill.token || (trigger.sigil + skill.name)
  const insert = token + ' '
  return { text: before + insert + after, cursor: before.length + insert.length }
}

export function reconcilePickedSkills(text, skills) {
  return (skills ?? []).filter(skill => {
    const token = skill.token
    if (!token) return false
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp('(?:^|\\s)' + escaped + '(?=\\s|$)').test(text)
  })
}

const SKILL_HINT = '先在左下角「回复」里选一位成员，或先 @ 一位成员，再打 /'

function mentionOf(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?:^|[\\s，。！？；：、])@' + escaped + '(?=$|[\\s，。！？；：、])').test(text)
}

// Whose skills the menu lists: the DM member, the chosen reply member, or the one person the draft names.
export function skillMenuTarget({ isDm, dmBot, replyBot, members, draft }) {
  if (isDm) return dmBot ? { bot: dmBot } : { hint: '这个对话还没有成员' }
  if (replyBot) return { bot: replyBot }
  const named = (members ?? []).filter(member => member?.name && mentionOf(draft ?? '', member.name))
  if (named.length === 1) return { bot: named[0] }
  return { hint: SKILL_HINT }
}

export function formatElapsed(startedAt, endedAt, now = Date.now()) {
  if (startedAt == null) return ''
  const ms = Math.max(0, (endedAt ?? now) - startedAt)
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m${String(rem).padStart(2, '0')}s`
}

// Message time: HH:MM for today, MM-DD HH:MM for any other day; no seconds.
// Missing or invalid values (old rows never stored a time) return '' instead of inventing one.
export function formatTimeClock(ts, now = Date.now()) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const two = value => String(value).padStart(2, '0')
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  const today = new Date(now)
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  return sameDay ? clock : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`
}

export function bubbleClass(base, themed) {
  return themed ? `${base} is-themed` : base
}

/**
 * Tokenize one line into plain text, inline `code`, @mentions, skills, and local file links.
 * Mentions render with ivory bold + 2px crimson underline (never red text).
 * Set `linkify` false while a turn is still streaming so paths stay plain text.
 */
export function tokenizeLine(line, memberNames = [], skillTokens = [], { linkify = true } = {}) {
  const escaped = ['全体', 'everyone', ...memberNames]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const mentionRe = escaped.length ? new RegExp(`@(?:${escaped.join('|')})`, 'gi') : null

  const tokens = []
  const codeParts = line.split(/(`[^`]+`)/g)
  for (const part of codeParts) {
    if (!part) continue
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      const inner = part.slice(1, -1)
      if (!linkify) {
        tokens.push({ kind: 'code', text: inner })
        continue
      }
      const pieces = tokenizeLocalPaths(inner, { linkify: true })
      if (pieces.length === 1 && pieces[0].kind === 'text') {
        tokens.push({ kind: 'code', text: inner })
      } else {
        for (const piece of pieces) {
          if (piece.kind === 'text') tokens.push({ kind: 'code', text: piece.text })
          else tokens.push(piece)
        }
      }
      continue
    }
    const plain = []
    if (!mentionRe) {
      plain.push({ kind: 'text', text: part })
    } else {
      let last = 0
      mentionRe.lastIndex = 0
      let m
      while ((m = mentionRe.exec(part)) !== null) {
        if (m.index > last) plain.push({ kind: 'text', text: part.slice(last, m.index) })
        plain.push({ kind: 'mention', text: m[0] })
        last = m.index + m[0].length
      }
      if (last < part.length) plain.push({ kind: 'text', text: part.slice(last) })
    }
    for (const token of plain) {
      if (token.kind !== 'text') {
        tokens.push(token)
        continue
      }
      tokens.push(...tokenizeLocalPaths(token.text, { linkify }))
    }
  }
  if (!skillTokens.length) return tokens
  const skillRe = new RegExp('(?:^|\\s)(' + skillTokens
    .map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length)
    .join('|') + ')(?=\\s|$)', 'g')
  return tokens.flatMap(token => {
    if (token.kind !== 'text') return [token]
    skillRe.lastIndex = 0
    if (!skillRe.test(token.text)) return [token]
    skillRe.lastIndex = 0
    const pieces = []
    let from = 0
    let found
    while ((found = skillRe.exec(token.text)) !== null) {
      const at = found.index + found[0].length - found[1].length
      if (at > from) pieces.push({ kind: 'text', text: token.text.slice(from, at) })
      pieces.push({ kind: 'skill', text: found[1] })
      from = found.index + found[0].length
    }
    if (from < token.text.length) pieces.push({ kind: 'text', text: token.text.slice(from) })
    return pieces
  })
}

export function summarizeTools(tools, running) {
  const finished = { command: 0, read: 0, write: 0, other: 0 }
  const active = { command: 0, read: 0, write: 0, other: 0 }
  let failures = 0
  for (const tool of tools) {
    const count = tool.fileCount ?? 1
    const counts = running && isToolInProgress(tool.status) ? active : finished
    counts[toolCategory(tool.name, tool.kind)] += count
    if (isToolFailure(tool.status)) failures++
  }
  const parts = [
    finished.command && `已运行 ${finished.command} 条命令`,
    finished.read && `已读取 ${finished.read} 个文件`,
    finished.write && `已修改 ${finished.write} 个文件`,
    finished.other && `调用了 ${finished.other} 个工具`,
    active.command && `正在运行 ${active.command} 条命令`,
    active.read && `正在读取 ${active.read} 个文件`,
    active.write && `正在修改 ${active.write} 个文件`,
    active.other && `正在调用 ${active.other} 个工具`
  ].filter(Boolean).join(' 和 ')
  const suffix = failures ? ` · ${failures} 个失败` : running ? '' : ' ✓'
  const progress = Object.values(active).some(Boolean) ? ' …' : ''
  return { text: parts + suffix + progress, failed: failures > 0 }
}

export function statusLabelOf(status) {
  switch (status) {
    case 'running': return '工作中'
    case 'queued': return '排队中'
    case 'needs-you': return '等你决定'
    case 'error': return '出错'
    case 'paused': return '已暂停'
    case 'stopped': return '已停止'
    case 'completed': return '已完成'
    case 'quiet': return '没什么要说的'
    default: return '空闲'
  }
}

export function deriveMemberStates(members, turns, approvals) {
  const map = new Map()
  const pendingByBot = new Set((approvals ?? []).filter((a) => a.state === 'pending').map((a) => a.botId))
  for (const member of members ?? []) {
    if (member.paused) {
      map.set(member.id, 'paused')
      continue
    }
    if (pendingByBot.has(member.id)) {
      map.set(member.id, 'needs-you')
      continue
    }
    const botTurns = (turns ?? []).filter((t) => t.botId === member.id)
    if (botTurns.some((t) => t.status === 'running')) map.set(member.id, 'running')
    else if (botTurns.some((t) => t.status === 'queued')) map.set(member.id, 'queued')
    else if (botTurns.at(-1)?.status === 'error') map.set(member.id, 'error')
    else map.set(member.id, 'idle')
  }
  return map
}

export function deriveBotConcurrency(botLoad, botId, currentGroupId) {
  const raw = botId ? botLoad?.[botId] : null
  const entries = Array.isArray(raw) ? raw.filter((e) => e && typeof e.groupId === 'string' && e.groupId) : []
  const other = entries.filter((e) => e.groupId !== currentGroupId)
  const current = entries.find((e) => e.groupId === currentGroupId) ?? null
  const totalCount = entries.length
  const hasOther = other.length > 0
  const hasOtherApproval = other.some((e) => e.state === 'approval')
  const badgeText = hasOther ? String(totalCount) : ''
  const formatEntry = (e) => {
    const name = e.groupName || e.groupId
    return e.state === 'approval' ? `${name}（待审批）` : name
  }
  const tooltip = hasOther ? `${totalCount} 个群在跑：${entries.map(formatEntry).join('、')}` : ''
  const waitingText = other.length > 0 ? `在等 ${other.map((e) => e.groupName || e.groupId).join('、')}` : ''
  return {
    entries,
    other,
    current,
    totalCount,
    hasOther,
    hasOtherApproval,
    badgeText,
    tooltip,
    waitingText
  }
}

/**
 * Assemble ordered timeline entries from persisted messages, turns, and handoffs.
 * Guarantees each turn card is keyed by operationId and quiet (NO_REPLY) turns
 * render as single muted rows without exposing "NO_REPLY".
 */
export function buildTimeline({ messages = [], turns = [], handoffs = [], hasMore = false }) {
  const turnByOp = new Map(turns.map(turn => [turn.operationId, turn]))
  const messageBySequence = new Map(messages.map(message => [message.sequence, message]))
  const handoffsByMessage = new Map()
  for (const handoff of handoffs) {
    const list = handoffsByMessage.get(handoff.messageSequence) ?? []
    list.push(handoff)
    handoffsByMessage.set(handoff.messageSequence, list)
  }

  const items = []
  // A reply belongs to its existing turn card. The engine and pagination
  // still use the reply's message sequence, even if the card was reserved earlier.
  for (const message of messages) {
    if (!turnByOp.has(message.operationId)) {
      items.push({
        kind: message.taskEvent ? 'task-event' : message.runtimeNotice ? 'runtime-notice'
          : message.author?.kind === 'owner' ? 'owner-message' : 'bot-message',
        key: `msg-${message.sequence}`, message, position: message.timelineSequence
      })
    }
  }
  const firstVisible = hasMore ? messages[0]?.timelineSequence : 0
  for (const turn of turns) {
    if (turn.timelineSequence < firstVisible) continue
    const message = messageBySequence.get(turn.messageSequence)
    items.push({
      kind: turn.status === 'quiet' ? 'quiet-turn' : message ? 'bot-message' : 'live-turn',
      key: `op-${turn.operationId}`, turn, message, position: turn.timelineSequence,
      retrySource: turnByOp.get(turn.retryOf)?.timelineSequence
    })
  }
  items.sort((a, b) => a.position - b.position)
  const timeline = []
  for (const item of items) {
    if (item.kind === 'task-event') {
      const actor = item.message.taskEvent.actor
      const previous = timeline.at(-1)
      const previousActor = previous?.kind === 'task-event' ? previous.message.taskEvent.actor : undefined
      if (actor?.kind === 'bot' && actor.operationId && previousActor?.kind === 'bot' &&
          previousActor.id === actor.id && previousActor.operationId === actor.operationId) {
        previous.taskMessages.push(item.message)
      } else {
        timeline.push({ ...item, taskMessages: [item.message] })
      }
    } else {
      timeline.push(item)
    }
    for (const handoff of handoffsByMessage.get(item.message?.sequence) ?? []) {
      timeline.push({ kind: 'handoff', key: `ho-${handoff.id ?? `${handoff.messageSequence}-${handoff.hop}`}`, handoff })
    }
  }
  return timeline
}

/**
 * When editing a group's members, if replyMode targets a bot that was removed,
 * smoothly fall back to `{ kind: 'mentions' }`.
 */
export function resolveNextReplyMode(replyMode, nextMemberIds = []) {
  const mode = replyMode ?? { kind: 'mentions' }
  if (mode.kind === 'bot') {
    if (mode.botId && nextMemberIds.includes(mode.botId)) {
      return { kind: 'bot', botId: mode.botId }
    }
    return { kind: 'mentions' }
  }
  if (mode.kind === 'all') return { kind: 'all' }
  return { kind: 'mentions' }
}

/**
 * Classify a member's edit status in GroupConfigModal ('edit' mode).
 */
export function classifyGroupMemberDiff(botId, originalIds, selectedIds) {
  const wasIn = originalIds.includes(botId)
  const isIn = selectedIds.includes(botId)
  if (wasIn && isIn) return 'existing'
  if (!wasIn && isIn) return 'added'
  if (wasIn && !isIn) return 'removed'
  return 'none'
}

/**
 * Build external CLI <select> options annotated with availability from `/runtime/cli-inventory`.
 */
export function buildCliAgentOptions(cliLabelsMap, cliInventory) {
  const clis = cliInventory?.clis ?? null
  return Object.entries(cliLabelsMap).map(([id, label]) => {
    const info = clis?.[id]
    if (info && info.available === false) {
      // Pi can be missing for several reasons (Pi itself, Node, Git Bash); say which one.
      const suffix = info.state === 'unsupported-version' ? '（版本不受支持）'
        : id === 'pi' && info.reason ? `（${info.reason}）` : '（未安装 CLI）'
      return {
        id,
        label: `${label}${suffix}`,
        available: false,
        state: info.state,
        title: info.reason || suffix
      }
    }
    // A newer-than-verified build stays selectable; only the label says it has not been proven yet.
    return {
      id,
      label: info?.unverified ? `${label}（未验证的新版本）` : label,
      available: true,
      state: info?.state ?? 'ready',
      ...(info?.unverified ? { unverified: true } : {}),
      title: info?.version ? `${label} ${info.version}` : label
    }
  })
}

/**
 * Pick the first available external CLI runtime when switching from DSH pool to external CLI.
 */
export function pickDefaultCliRuntime(cliLabelsMap, cliInventory) {
  const options = buildCliAgentOptions(cliLabelsMap, cliInventory)
  return options.find((opt) => opt.available)?.id ?? options[0]?.id ?? 'claude'
}

/**
 * Pick a ready provider + default model from DSH model pool catalog for zero-friction recruitment.
 */
export function pickDefaultPoolSelection(catalog, runtime = 'dsh-agent') {
  const providers = Array.isArray(catalog?.providers) ? catalog.providers : []
  if (providers.length === 0) return null
  const chosen =
    providers.find((p) => p.state === 'ready' && Array.isArray(p.models) && p.models.length > 0) ??
    providers.find((p) => p.state === 'ready') ??
    providers.find((p) => Array.isArray(p.models) && p.models.length > 0) ??
    providers[0]
  if (!chosen?.id) return null
  const models = Array.isArray(chosen.models) ? chosen.models : []
  const defaultModelId =
    (chosen.defaultModel && models.some((m) => m.id === chosen.defaultModel) ? chosen.defaultModel : '') ||
    (catalog?.defaultModel && models.some((m) => m.id === catalog.defaultModel) ? catalog.defaultModel : '') ||
    models[0]?.id ||
    ''
  return {
    runtime,
    provider: chosen.id,
    ...(defaultModelId ? { model: defaultModelId } : {})
  }
}
