// Adapted from Orca bot-group-mentions.ts and bot-group-mention-handoffs.ts.
// Copyright (c) 2026 Lovecast Inc. Licensed under the MIT License.

const START = /(^|[^\p{L}\p{N}_.@])@/gu
const OWNER_END = /^(?:$|[\s,:;!?()[\]，。！？、：；（）【】]|[.](?:\s|$))/u
const REPLY_END = /^(?![\p{L}\p{N}_])/u
const LEADING_GAP = /^[\s,:!?，：！？、]*$/u
const BROADCASTS = ['everyone', '全体']
const QUOTES = new Map([
  ['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』']
])
const QUOTE_ENDS = new Set(QUOTES.values())
const HISTORY = /<(quoted_room_history|session_handoff|session_opening_tasks)>[\s\S]*?(?:<\/\1>|(?![\s\S]))/gu
const REFERENCES = /\[Image #\d+\]|@"[^"\r\n]*"|@(?:[\\/~]|[a-z]:[\\/])\S*/giu
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)\r?$/u
const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/u
const BLOCK_START = /^ {0,3}(?:#{1,6}(?:\s|$)|(?:[-*_]\s*){3,}$)/u

const blank = (text) => text.replace(/[^\r\n]/g, ' ')

function escaped(text, index) {
  let start = index
  while (start > 0 && text[start - 1] === '\\') start--
  return (index - start) % 2 === 1
}

/** Preserve offsets for excerpts and keep Markdown block boundaries visible to the scanner. */
function maskBlocks(text) {
  let fence
  let listIndent = 0
  let quotedParagraph = false
  let paragraph = false
  return text.split('\n').map((line) => {
    if (fence) {
      if (!line.trim() || line.startsWith(' '.repeat(fence.indent))) {
        const marker = FENCE.exec(line.slice(fence.indent))
        if (marker && marker[1][0] === fence.marker[0] &&
            marker[1].length >= fence.marker.length && !marker[2].trim()) fence = undefined
        return blank(line)
      }
      // An unindented line leaves a fenced block inside a list item.
      fence = undefined
    }

    const priorIndent = listIndent
    let content = line
    if (line.trim() && !line.startsWith(' '.repeat(listIndent))) listIndent = 0
    if (line.startsWith(' '.repeat(listIndent))) content = line.slice(listIndent)
    const item = LIST_ITEM.exec(content)
    if (item) {
      listIndent += item[0].length
      content = content.slice(item[0].length)
    }
    const marker = FENCE.exec(content)
    const quote = /^(?: {0,3}>[ \t]?)+/u.exec(content)
    if (quote) {
      const quoted = content.slice(quote[0].length)
      quotedParagraph = Boolean(quoted.trim()) && !FENCE.test(quoted) && !BLOCK_START.test(quoted)
      paragraph = false
      return blank(line)
    }
    // Markdown permits unmarked continuation lines of a quoted paragraph.
    if (quotedParagraph && priorIndent === listIndent && content.trim() &&
        !item && !marker && !BLOCK_START.test(content)) {
      return blank(line)
    }
    quotedParagraph = false
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = { marker: marker[1], indent: listIndent }
      paragraph = false
      return blank(line)
    }
    if (!paragraph && /^(?: {4}|\t)/u.test(content)) return blank(line)
    paragraph = Boolean(content.trim()) && !BLOCK_START.test(content)
    return line
  }).join('\n')
}

function quoteClosers(text) {
  const latest = new Map()
  const closers = new Map()
  for (let index = text.length - 1; index >= 0; index--) {
    const character = text[index]
    if (character === '\n') {
      latest.delete('"')
      latest.delete("'")
      continue
    }
    if ((!QUOTE_ENDS.has(character) && !QUOTES.has(character)) || escaped(text, index)) continue
    if (["'", '‘', '’'].includes(character) &&
        /[a-z0-9]/iu.test(text[index - 1] ?? '') && /[a-z0-9]/iu.test(text[index + 1] ?? '')) continue
    if (QUOTES.has(character) && latest.has(QUOTES.get(character))) {
      closers.set(index, latest.get(QUOTES.get(character)) + 1)
    }
    if (QUOTE_ENDS.has(character)) latest.set(character, index)
  }
  return closers
}

function maskInline(text) {
  const quotes = quoteClosers(text)
  const backticks = [...text.matchAll(/`+/gu)]
  const nextRun = new Map()
  const latest = new Map()
  for (const run of backticks.reverse()) {
    nextRun.set(run.index, latest.get(run[0].length))
    latest.set(run[0].length, run.index)
  }

  const chunks = []
  let copied = 0
  for (let index = 0; index < text.length; index++) {
    const opener = text[index]
    let end = quotes.get(index)
    if (opener === '`' && text[index - 1] !== '`' && !escaped(text, index)) {
      const close = nextRun.get(index)
      const length = /^`+/u.exec(text.slice(index))[0].length
      if (close !== undefined && !/\r?\n[ \t]*\r?\n/u.test(text.slice(index, close))) {
        end = close + length
      }
    }
    if (end !== undefined) {
      chunks.push(text.slice(copied, index), blank(text.slice(index, end)))
      copied = end
      index = end - 1
    }
  }
  return chunks.join('') + text.slice(copied)
}

function mentions(text, members, reply) {
  const unquoted = reply ? text.replace(HISTORY, blank) : text
  const prose = maskInline(maskBlocks(unquoted.replace(REFERENCES, blank)))
  const names = [
    ...members.map((member) => ({ name: member.name, member })),
    ...BROADCASTS.map((name) => ({ name }))
  ]
  const nameEnd = reply ? REPLY_END : OWNER_END
  const found = []
  let end = 0
  let leading = true
  for (const match of prose.matchAll(START)) {
    const start = match.index + match[1].length
    if (start < end || escaped(prose, start)) continue
    leading &&= LEADING_GAP.test(prose.slice(end, start))
    const offset = start + 1
    const matches = names.filter(({ name }) =>
      prose.slice(offset, offset + name.length).toLowerCase() === name.toLowerCase() &&
      nameEnd.test(prose.slice(offset + name.length)))
    const longest = Math.max(0, ...matches.map(({ name }) => name.length))
    const winners = matches.filter(({ name }) => name.length === longest)
    end = offset + (longest || (/^[^\s@]*/u.exec(prose.slice(offset))[0].length))
    found.push({ leading, start, end, winners })
  }
  return found
}

export class MentionError extends Error {
  constructor(code) {
    super(code === 'groupMentionUnavailable' ? '开头点名的成员不在群里' : '点名匹配到多个对象')
    this.name = 'MentionError'
    this.code = code
  }
}

export function ownerAudience(text, group) {
  const targets = new Set()
  let addressed = false
  for (const { winners, leading } of mentions(text, group.members, false)) {
    if (winners.length > 1) throw new MentionError('groupMentionAmbiguous')
    if (leading && winners.length === 0) throw new MentionError('groupMentionUnavailable')
    if (winners.length === 0) continue
    addressed = true
    const { member } = winners[0]
    for (const target of member ? [member] : group.members) {
      if (!target.paused) targets.add(target.id)
    }
  }
  if (!addressed) {
    for (const member of group.members) {
      const mode = group.replyMode
      if (!member.paused && (mode.kind === 'all' || (mode.kind === 'bot' && mode.botId === member.id))) {
        targets.add(member.id)
      }
    }
  }
  return { ids: [...targets], addressed }
}

export function ownerCommandTarget(text, group) {
  const selected = new Set()
  for (const { winners } of mentions(text, group.members, false)) {
    if (winners.length !== 1 || !winners[0].member || winners[0].member.paused) return undefined
    selected.add(winners[0].member)
  }
  if (selected.size) return selected.size === 1 ? [...selected][0] : undefined
  const botId = group.kind === 'dm' ? group.dmBotId : group.replyMode.kind === 'bot' ? group.replyMode.botId : undefined
  return group.members.find(member => member.id === botId && !member.paused)
}

export function replyAudience(text, group, speakerId, handledPeerIds = []) {
  const excluded = new Set([speakerId, ...handledPeerIds])
  const targets = []
  for (const { start, end, winners } of mentions(text, group.members, true)) {
    const member = winners.length === 1 ? winners[0].member : undefined
    if (!member || member.paused || excluded.has(member.id)) continue
    excluded.add(member.id)
    targets.push({ botId: member.id, sessionId: member.sessionId, start, end })
  }
  return targets
}
