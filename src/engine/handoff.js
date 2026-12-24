// The handoff card: one turn written inside the old session just before a bot switches to a new one.
// Its reply never enters the group history; it is saved as a file so the new session can read it.

import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { finalReplyText } from './quiet.js'

export const HANDOFF_SECTIONS = Object.freeze([
  '手上的任务和状态', '下一步', '关键文件', '已定结论和原因', '未解决问题', '踩过的坑'
])

export const HANDOFF_MAX_CHARS = 4_000

export function handoffPrompt({ maxChars = HANDOFF_MAX_CHARS } = {}) {
  return [
    '【交接卡】这个会话要换成新会话了，请写一份交接卡，让接手的你自己在新会话里能直接继续干活。',
    '只输出交接卡正文：不要调用任何工具，不要 @ 任何人，不要寒暄。',
    '按下面的顺序，每一节用一个二级标题（## 标题），没有内容的节写“无”：',
    ...HANDOFF_SECTIONS.map((title, index) => `${index + 1}. ${title}`),
    `全文不超过 ${maxChars} 个字。写具体的文件路径、任务编号、命令和结论，不要写笼统的话。`
  ].join('\n')
}

/** Keep the card, trimmed and bounded, or return '' when there is nothing usable. */
export function cleanHandoffCard(text) {
  if (typeof text !== 'string') return ''
  const card = finalReplyText(text.trimStart()) ?? ''
  if (card.length <= HANDOFF_MAX_CHARS) return card
  const suffix = '\n…（已截断）'
  const end = HANDOFF_MAX_CHARS - suffix.length
  return card.slice(0, end - Number(/[\uDC00-\uDFFF]/u.test(card[end]))) + suffix
}

const pathSegment = value => encodeURIComponent(value)
  .replace(/[!'()*]/gu, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
  .replace(/\.+$/u, dots => '%2E'.repeat(dots.length))
  .replace(/^(?:con|prn|aux|nul|com(?:[0-9]|%C2%[B][239])|lpt(?:[0-9]|%C2%[B][239]))(?=\.|$)/iu,
    name => '%' + name.charCodeAt(0).toString(16).toUpperCase() + name.slice(1))

function handoffDir(root, botId, groupId) {
  return join(root, 'homes', pathSegment(botId), 'handoffs', pathSegment(groupId))
}

export function handoffWriter(root) {
  return ({ botId, groupId, operationId, requestedAt, card }) => {
    const dir = handoffDir(root, botId, groupId)
    const path = join(dir, `${requestedAt}-${operationId.slice(0, 8)}.md`)
    const temporary = path + '.tmp'
    mkdirSync(dir, { recursive: true })
    try {
      writeFileSync(temporary, card + '\n', { encoding: 'utf8' })
      renameSync(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
    return path
  }
}

export function handoffReader(root) {
  return ({ botId, groupId, path }) => {
    try {
      const dir = handoffDir(realpathSync(root), botId, groupId)
      const file = realpathSync(path)
      if (!/^\d+-[a-f0-9]{8}\.md$/iu.test(relative(dir, file))) return undefined
      const stat = statSync(file)
      if (stat.isFile() && stat.size <= HANDOFF_MAX_CHARS * 4 + 1) return readFileSync(file, 'utf8').trimEnd()
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) throw error
    }
  }
}
