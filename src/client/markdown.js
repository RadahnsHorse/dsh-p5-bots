/**
 * Zero-dependency lightweight GFM parser & React renderer for chat RichText.
 * Produces React elements directly without raw HTML injection.
 * Keeps @mentions, /skills, and FileLink working outside code spans/blocks.
 *
 * NOTE: scripts/build-client.mjs concatenates this file into a shared function
 * scope with other src/client/*.js modules. Keep top-level names prefixed with
 * `md` / `MD_` to avoid collisions, and only use standard named `export function`.
 */

import { isHttpUrl, normalizeLocalPathCandidate, pathDisplayName } from '../runtime/file-path.js'

const MD_MAX_LIST_DEPTH = 3
const MD_MAX_QUOTE_DEPTH = 6
const MD_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const MD_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/
const MD_HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/
const MD_QUOTE_RE = /^ {0,3}> ?(.*)$/
const MD_UL_RE = /^( *)([-*+•])(?:[ \t]+(.*)|[ \t]*)$/
const MD_OL_RE = /^( *)(\d{1,9})([.)])(?:[ \t]+(.*)|[ \t]*)$/
const MD_TABLE_SEP_CELL_RE = /^:?-{1,}:?$/
const MD_TABLE_PARTIAL_CELL_RE = /^:?-{0,}:?$/
const MD_TABLE_PARTIAL_LINE_RE = /^\s*\|[\s|:-]*$/
const MD_MAILTO_RE = /^mailto:/i
const MD_WORD_OR_PATH_RE = /[A-Za-z0-9_\\/:]/

function mdExpandTabs(line) {
  if (!line.includes('\t')) return line
  let out = ''
  let col = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\t') {
      const spaces = 4 - (col % 4)
      out += ' '.repeat(spaces)
      col += spaces
    } else {
      out += ch
      col++
    }
  }
  return out
}

function mdCountIndent(line) {
  let i = 0
  while (i < line.length && line[i] === ' ') i++
  return i
}

function mdStripIndent(line, count) {
  const expanded = mdExpandTabs(line)
  let i = 0
  while (i < count && i < expanded.length && expanded[i] === ' ') i++
  return expanded.slice(i)
}

function mdMatchFenceOpen(line) {
  const m = MD_FENCE_OPEN_RE.exec(line)
  if (!m) return null
  const fence = m[1]
  const info = m[2].trim()
  if (fence[0] === '`' && info.includes('`')) return null
  const lang = info ? info.split(/\s+/)[0] : ''
  return { char: fence[0], len: fence.length, lang }
}

function mdIsFenceClose(line, fence) {
  const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)
  return Boolean(m && m[1][0] === fence.char && m[1].length >= fence.len)
}

function mdFindClosingTicks(src, from, tickLen) {
  let idx = from
  while (idx < src.length) {
    if (src[idx] !== '`') {
      idx++
      continue
    }
    let run = 0
    while (idx + run < src.length && src[idx + run] === '`') run++
    if (run === tickLen) return idx
    idx += run
  }
  return -1
}

function mdSplitTableRow(line) {
  const trimmed = line.trim()
  if (!trimmed) return []
  let i = 0
  if (trimmed[0] === '|') i = 1
  const cells = []
  let cur = ''
  let endedWithPipe = false
  while (i < trimmed.length) {
    const ch = trimmed[i]
    if (ch === '\\' && i + 1 < trimmed.length) {
      const next = trimmed[i + 1]
      if (next === '|') {
        cur += '|'
        i += 2
        endedWithPipe = false
        continue
      }
      if (next === '\\') {
        cur += '\\\\'
        i += 2
        endedWithPipe = false
        continue
      }
    }
    if (ch === '`') {
      let tickLen = 0
      while (i + tickLen < trimmed.length && trimmed[i + tickLen] === '`') tickLen++
      const closeAt = mdFindClosingTicks(trimmed, i + tickLen, tickLen)
      if (closeAt !== -1) {
        const span = trimmed.slice(i, closeAt + tickLen).replace(/\\\|/g, '|')
        cur += span
        i = closeAt + tickLen
        endedWithPipe = false
        continue
      }
      cur += trimmed.slice(i, i + tickLen)
      i += tickLen
      endedWithPipe = false
      continue
    }
    if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
      i++
      endedWithPipe = true
      continue
    }
    cur += ch
    i++
    endedWithPipe = false
  }
  if (!endedWithPipe) cells.push(cur.trim())
  return cells
}

function mdParseTableAlign(line, headerLen) {
  if (!line || !line.includes('|')) return null
  const cells = mdSplitTableRow(line)
  if (cells.length === 0 || cells.length !== headerLen) return null
  const aligns = []
  for (const cell of cells) {
    if (!MD_TABLE_SEP_CELL_RE.test(cell)) return null
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    aligns.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null)
  }
  return aligns
}

function mdIsPartialTableSep(line, headerLen) {
  if (!line || !line.includes('|') || !MD_TABLE_PARTIAL_LINE_RE.test(line)) return false
  if (!line.includes('-')) return false
  const cells = mdSplitTableRow(line)
  if (cells.length > headerLen) return false
  return cells.every(cell => cell === '' || MD_TABLE_PARTIAL_CELL_RE.test(cell))
}

function mdMatchListItem(line) {
  if (MD_HR_RE.test(line)) return null
  const expanded = mdExpandTabs(line)
  const ul = MD_UL_RE.exec(expanded)
  if (ul) {
    const indent = ul[1].length
    const marker = ul[2]
    const rest = ul[3] ?? ''
    const markerEnd = expanded.indexOf(marker, indent) + marker.length
    const leadSpaces = expanded.slice(markerEnd).match(/^[ \t]*/)[0].length
    return {
      ordered: false,
      start: 1,
      indent,
      contentIndent: markerEnd + Math.max(1, leadSpaces),
      text: rest
    }
  }
  const ol = MD_OL_RE.exec(expanded)
  if (ol) {
    const indent = ol[1].length
    const digits = ol[2]
    const punct = ol[3]
    const rest = ol[4] ?? ''
    const markerEnd = indent + digits.length + punct.length
    const leadSpaces = expanded.slice(markerEnd).match(/^[ \t]*/)[0].length
    return {
      ordered: true,
      start: Number(digits),
      indent,
      contentIndent: markerEnd + Math.max(1, leadSpaces),
      text: rest
    }
  }
  return null
}

function mdIsTableStart(lines, i, streaming) {
  if (i + 1 >= lines.length) return null
  const headerLine = lines[i]
  if (!headerLine.includes('|')) return null
  const headers = mdSplitTableRow(headerLine)
  if (headers.length === 0) return null
  const sepLine = lines[i + 1]
  const aligns = mdParseTableAlign(sepLine, headers.length)
  if (aligns) return { headers, aligns, partial: false }
  if (streaming && i + 1 === lines.length - 1 && mdIsPartialTableSep(sepLine, headers.length)) {
    return { headers, aligns: headers.map(() => null), partial: true }
  }
  return null
}

function mdNormalizeHeadingText(raw) {
  return String(raw ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim()
}

function mdParseListBlock(lines, startIdx, streaming, quoteDepth) {
  const first = mdMatchListItem(lines[startIdx])
  if (!first) return null
  const rootList = { type: 'list', ordered: first.ordered, start: first.start, indent: first.indent, items: [] }
  const stack = [rootList]
  let i = startIdx

  const addItem = (itemInfo) => {
    const newItem = { indent: itemInfo.indent, contentIndent: itemInfo.contentIndent, blocks: [] }
    const textLines = [itemInfo.text]
    let top = stack[stack.length - 1]
    if (itemInfo.indent > top.indent) {
      if (stack.length < MD_MAX_LIST_DEPTH) {
        const parentItem = top.items[top.items.length - 1]
        if (parentItem) {
          const nested = { type: 'list', ordered: itemInfo.ordered, start: itemInfo.start, indent: itemInfo.indent, items: [] }
          parentItem.blocks.push(nested)
          stack.push(nested)
          top = nested
        }
      }
      // When stack.length === MD_MAX_LIST_DEPTH, deeper items stay in level 3.
    } else {
      while (stack.length > 1 && itemInfo.indent < top.indent) {
        stack.pop()
        top = stack[stack.length - 1]
      }
      if (itemInfo.indent === top.indent && itemInfo.ordered !== top.ordered) {
        if (stack.length > 1) {
          stack.pop()
          const parentTop = stack[stack.length - 1]
          const parentItem = parentTop.items[parentTop.items.length - 1]
          const replacement = { type: 'list', ordered: itemInfo.ordered, start: itemInfo.start, indent: itemInfo.indent, items: [] }
          parentItem.blocks.push(replacement)
          stack.push(replacement)
          top = replacement
        } else {
          // Different root-level list type ends this root list.
          return null
        }
      }
    }
    top.items.push(newItem)
    return { item: newItem, textLines }
  }

  let current = addItem(first)
  i++

  const flushItemLines = () => {
    if (!current) return
    const nonEmpty = current.textLines.filter(l => l.trim().length > 0)
    if (nonEmpty.length > 0) {
      current.item.blocks.push({ type: 'p', text: current.textLines.join('\n').replace(/\n+$/, '') })
    }
    current.textLines.length = 0
  }

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      let peek = i + 1
      while (peek < lines.length && !lines[peek].trim()) peek++
      if (peek >= lines.length) {
        i = peek
        break
      }
      const nextExpanded = mdExpandTabs(lines[peek])
      const nextItem = mdMatchListItem(nextExpanded)
      if (nextItem && (nextItem.indent >= rootList.indent)) {
        if (nextItem.indent === rootList.indent && nextItem.ordered !== rootList.ordered) {
          i = peek
          break
        }
        i = peek
        continue
      }
      const nextIndent = mdCountIndent(nextExpanded)
      if (current && nextIndent >= current.item.contentIndent) {
        i = peek
        // Nested block inside current item follows after blank line.
        const stripped = mdStripIndent(lines[i], current.item.contentIndent)
        const fence = mdMatchFenceOpen(stripped)
        if (fence) {
          flushItemLines()
          const codeLines = []
          i++
          while (i < lines.length) {
            const cLine = mdStripIndent(lines[i], current.item.contentIndent)
            if (mdIsFenceClose(cLine, fence)) {
              i++
              break
            }
            codeLines.push(cLine)
            i++
          }
          current.item.blocks.push({ type: 'code', lang: fence.lang, value: codeLines.join('\n') })
          continue
        }
        const quoteLines = []
        if (MD_QUOTE_RE.test(stripped)) {
          flushItemLines()
          while (i < lines.length) {
            const qRaw = mdStripIndent(lines[i], current.item.contentIndent)
            const qm = MD_QUOTE_RE.exec(qRaw)
            if (!qm) break
            quoteLines.push(qm[1])
            i++
          }
          current.item.blocks.push({
            type: 'quote',
            blocks: quoteDepth < MD_MAX_QUOTE_DEPTH
              ? parseMarkdownBlocks(quoteLines.join('\n'), { streaming, _quoteDepth: quoteDepth + 1 })
              : [{ type: 'p', text: quoteLines.join('\n') }]
          })
          continue
        }
        continue
      }
      break
    }

    const nextItem = mdMatchListItem(line)
    if (nextItem && nextItem.indent >= rootList.indent) {
      flushItemLines()
      const added = addItem(nextItem)
      if (!added) break
      current = added
      i++
      continue
    }

    const expanded = mdExpandTabs(line)
    const lineIndent = mdCountIndent(expanded)
    if (current && lineIndent >= current.item.contentIndent) {
      const stripped = mdStripIndent(line, current.item.contentIndent)
      const fence = mdMatchFenceOpen(stripped)
      if (fence) {
        flushItemLines()
        const codeLines = []
        i++
        while (i < lines.length) {
          const cLine = mdStripIndent(lines[i], current.item.contentIndent)
          if (mdIsFenceClose(cLine, fence)) {
            i++
            break
          }
          codeLines.push(cLine)
          i++
        }
        current.item.blocks.push({ type: 'code', lang: fence.lang, value: codeLines.join('\n') })
        continue
      }
      if (MD_QUOTE_RE.test(stripped)) {
        flushItemLines()
        const quoteLines = []
        while (i < lines.length) {
          const qRaw = mdStripIndent(lines[i], current.item.contentIndent)
          const qm = MD_QUOTE_RE.exec(qRaw)
          if (!qm) break
          quoteLines.push(qm[1])
          i++
        }
        current.item.blocks.push({
          type: 'quote',
          blocks: quoteDepth < MD_MAX_QUOTE_DEPTH
            ? parseMarkdownBlocks(quoteLines.join('\n'), { streaming, _quoteDepth: quoteDepth + 1 })
            : [{ type: 'p', text: quoteLines.join('\n') }]
        })
        continue
      }
      current.textLines.push(stripped)
      i++
      continue
    }

    break
  }

  flushItemLines()
  return { node: rootList, nextIdx: i }
}

/**
 * Parse GFM-lite markdown text into block AST nodes.
 * Safe for partial streaming text (unclosed code fences and half table rows).
 */
export function parseMarkdownBlocks(text, { streaming = false, _quoteDepth = 0 } = {}) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
  if (!normalized) return []
  const lines = normalized.split('\n')
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      while (i < lines.length && !lines[i].trim()) i++
      continue
    }

    // 1. Fenced code block (supports unclosed fences while streaming)
    const fence = mdMatchFenceOpen(line)
    if (fence) {
      const codeLines = []
      i++
      while (i < lines.length) {
        if (mdIsFenceClose(lines[i], fence)) {
          i++
          break
        }
        codeLines.push(lines[i])
        i++
      }
      blocks.push({ type: 'code', lang: fence.lang, value: codeLines.join('\n') })
      continue
    }

    // 2. ATX Heading (h1-h3 real headings, h4-h6 bold paragraph at render time)
    const heading = MD_HEADING_RE.exec(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: mdNormalizeHeadingText(heading[2]) })
      i++
      continue
    }

    // 3. Horizontal rule
    if (MD_HR_RE.test(line)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    // 4. Table (header + separator, or streaming partial separator at EOF)
    const tableInfo = mdIsTableStart(lines, i, streaming)
    if (tableInfo) {
      const { headers, aligns, partial } = tableInfo
      const rows = []
      i += 2
      if (!partial) {
        while (i < lines.length) {
          const rowLine = lines[i]
          if (!rowLine.trim() || !rowLine.includes('|')) break
          const rawCells = mdSplitTableRow(rowLine)
          if (rawCells.length === 0) {
            if (streaming && rowLine.trim() === '|') {
              i++
              continue
            }
            break
          }
          const cells = headers.map((_, colIdx) => rawCells[colIdx] ?? '')
          rows.push(cells)
          i++
        }
      }
      blocks.push({ type: 'table', headers, aligns, rows })
      continue
    }

    // 5. Blockquote
    if (MD_QUOTE_RE.test(line)) {
      const quoteLines = []
      while (i < lines.length) {
        const qm = MD_QUOTE_RE.exec(lines[i])
        if (!qm) break
        quoteLines.push(qm[1])
        i++
      }
      blocks.push({
        type: 'quote',
        blocks: _quoteDepth < MD_MAX_QUOTE_DEPTH
          ? parseMarkdownBlocks(quoteLines.join('\n'), { streaming, _quoteDepth: _quoteDepth + 1 })
          : [{ type: 'p', text: quoteLines.join('\n') }]
      })
      continue
    }

    // 6. List (ordered / unordered, max 3 nested levels)
    if (mdMatchListItem(line)) {
      const parsed = mdParseListBlock(lines, i, streaming, _quoteDepth)
      if (parsed) {
        blocks.push(parsed.node)
        i = parsed.nextIdx
        continue
      }
    }

    // 7. Paragraph (stops before blank lines or any new block start)
    const paraLines = [line]
    i++
    while (i < lines.length) {
      const next = lines[i]
      if (!next.trim()) break
      if (mdMatchFenceOpen(next)) break
      if (MD_HEADING_RE.test(next)) break
      if (MD_HR_RE.test(next)) break
      if (MD_QUOTE_RE.test(next)) break
      if (mdMatchListItem(next)) break
      if (mdIsTableStart(lines, i, streaming)) break
      paraLines.push(next)
      i++
    }
    blocks.push({ type: 'p', text: paraLines.join('\n') })
  }

  return blocks
}

function mdMatchLink(src, start) {
  if (src[start] !== '[') return null
  let depth = 1
  let i = start + 1
  while (i < src.length && depth > 0) {
    const ch = src[i]
    if (ch === '`') {
      let tickLen = 0
      while (i + tickLen < src.length && src[i + tickLen] === '`') tickLen++
      const closeAt = mdFindClosingTicks(src, i + tickLen, tickLen)
      if (closeAt !== -1) {
        i = closeAt + tickLen
        continue
      }
      i += tickLen
      continue
    }
    if (ch === '\\' && i + 1 < src.length && (src[i + 1] === '[' || src[i + 1] === ']')) {
      i += 2
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') depth--
    i++
  }
  if (depth !== 0) return null
  const labelEnd = i - 1
  if (src[i] !== '(') return null
  let j = i + 1
  while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++
  if (j >= src.length) return null

  let target = ''
  if (src[j] === '<') {
    const closeAngle = src.indexOf('>', j + 1)
    if (closeAngle === -1 || src.slice(j + 1, closeAngle).includes('\n')) return null
    target = src.slice(j + 1, closeAngle).trim()
    j = closeAngle + 1
  } else {
    const targetStart = j
    let parenDepth = 0
    while (j < src.length) {
      const ch = src[j]
      if (ch === ' ' || ch === '\t' || ch === '\n') break
      if (ch === '(') {
        parenDepth++
      } else if (ch === ')') {
        if (parenDepth === 0) break
        parenDepth--
      }
      j++
    }
    target = src.slice(targetStart, j)
  }

  while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++
  if (j < src.length && (src[j] === '"' || src[j] === "'")) {
    const quote = src[j]
    const closeQuote = src.indexOf(quote, j + 1)
    if (closeQuote === -1 || src.slice(j + 1, closeQuote).includes('\n')) return null
    j = closeQuote + 1
    while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++
  }
  if (j >= src.length || src[j] !== ')') return null
  const rawLabel = src.slice(start + 1, labelEnd)
  const raw = src.slice(start, j + 1)
  if (!target.trim()) return null
  return { rawLabel, target: target.trim(), raw, end: j + 1 }
}

function mdMergeTextNodes(nodes) {
  const out = []
  for (const node of nodes) {
    if (node.type === 'text' && out.length > 0 && out[out.length - 1].type === 'text') {
      out[out.length - 1] = { type: 'text', value: out[out.length - 1].value + node.value }
    } else if (node.type !== 'text' || node.value.length > 0) {
      out.push(node)
    }
  }
  return out
}

function mdClassifyLink(link) {
  const { rawLabel, target, raw } = link
  const localPath = normalizeLocalPathCandidate(target)
  if (localPath) {
    return {
      type: 'file',
      path: localPath,
      label: pathDisplayName(localPath, rawLabel),
      rawLabel,
      raw
    }
  }
  if (isHttpUrl(target)) {
    return {
      type: 'link',
      href: target,
      isMailto: false,
      children: parseMarkdownInline(rawLabel, { inLink: true })
    }
  }
  if (MD_MAILTO_RE.test(target)) {
    return {
      type: 'link',
      href: target,
      isMailto: true,
      children: parseMarkdownInline(rawLabel, { inLink: true })
    }
  }
  // Disallowed protocols (javascript:, data:, vbscript:, etc.) stay inert raw text.
  return { type: 'raw', value: raw }
}

/**
 * Parse inline GFM-lite markdown with CJK punctuation-friendly emphasis rules.
 * Atomic spans (code spans, links) are extracted first so delimiters never cross them.
 */
export function parseMarkdownInline(text, { inLink = false } = {}) {
  const src = String(text ?? '')
  if (!src) return []

  const tokens = []
  const delims = []
  let i = 0
  let textBuf = ''

  const flushText = () => {
    if (textBuf) {
      tokens.push({ type: 'text', value: textBuf })
      textBuf = ''
    }
  }

  while (i < src.length) {
    const ch = src[i]

    // Safe escapes only for \* and \` so Windows paths stay untouched.
    if (ch === '\\' && i + 1 < src.length && (src[i + 1] === '*' || src[i + 1] === '`')) {
      textBuf += src[i + 1]
      i += 2
      continue
    }

    // Inline code span (supports multi-backtick runs like ``a`b``)
    if (ch === '`') {
      let tickLen = 0
      while (i + tickLen < src.length && src[i + tickLen] === '`') tickLen++
      const closeAt = mdFindClosingTicks(src, i + tickLen, tickLen)
      if (closeAt !== -1) {
        flushText()
        let inner = src.slice(i + tickLen, closeAt).replace(/\n/g, ' ')
        if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && /[^ ]/.test(inner)) {
          inner = inner.slice(1, -1)
        }
        tokens.push({ type: 'code', value: inner })
        i = closeAt + tickLen
        continue
      }
      textBuf += src.slice(i, i + tickLen)
      i += tickLen
      continue
    }

    // Markdown link [label](target)
    if (ch === '[' && !inLink) {
      const link = mdMatchLink(src, i)
      if (link) {
        flushText()
        tokens.push(mdClassifyLink(link))
        i = link.end
        continue
      }
    }

    // Emphasis / strikethrough delimiter runs (*, _, ~~)
    if (ch === '*' || ch === '_' || ch === '~') {
      let runLen = 0
      while (i + runLen < src.length && src[i + runLen] === ch) runLen++
      const rawRun = src.slice(i, i + runLen)
      const prev = i > 0 ? src[i - 1] : ''
      const next = i + runLen < src.length ? src[i + runLen] : ''
      const wsBefore = !prev || /\s/.test(prev)
      const wsAfter = !next || /\s/.test(next)

      if (ch === '~') {
        if (runLen === 2) {
          flushText()
          const node = { type: 'text', value: rawRun }
          const tokenIdx = tokens.length
          tokens.push(node)
          delims.push({ char: '~', count: 2, tokenIdx, canOpen: !wsAfter, canClose: !wsBefore, active: true })
          i += runLen
          continue
        }
        textBuf += rawRun
        i += runLen
        continue
      }

      let canOpen = !wsAfter
      let canClose = !wsBefore
      if (ch === '_') {
        // Keep identifiers and paths like foo_bar_baz or C:\_tmp\_a untouched.
        if (prev && MD_WORD_OR_PATH_RE.test(prev)) canOpen = false
        if (next && MD_WORD_OR_PATH_RE.test(next)) canClose = false
      }
      flushText()
      const node = { type: 'text', value: rawRun }
      const tokenIdx = tokens.length
      tokens.push(node)
      delims.push({ char: ch, count: runLen, tokenIdx, canOpen, canClose, active: true })
      i += runLen
      continue
    }

    textBuf += ch
    i++
  }
  flushText()

  // Pair delimiters left-to-right; prefer exact bold opener when closer has count 2.
  const wrapped = tokens.map(node => ({ node, dead: false }))
  const findOpener = (closerPos, closer) => {
    let fallback = -1
    for (let o = closerPos - 1; o >= 0; o--) {
      const cand = delims[o]
      if (!cand.active || !cand.canOpen || cand.char !== closer.char || cand.count <= 0) continue
      if (closer.char === '~') return o
      if (closer.count === 2) {
        if (cand.count >= 2) return o
        continue
      }
      if (closer.count === 1) {
        if (cand.count === 1) return o
        if (cand.count >= 3 && fallback === -1) fallback = o
        continue
      }
      return o
    }
    return fallback
  }

  for (let c = 0; c < delims.length; c++) {
    const closer = delims[c]
    while (closer.active && closer.canClose && closer.count > 0) {
      const o = findOpener(c, closer)
      if (o === -1) break
      const opener = delims[o]
      const use = closer.char === '~'
        ? 2
        : (opener.count >= 2 && closer.count >= 2 ? 2 : 1)
      const wrapType = closer.char === '~' ? 'del' : use === 2 ? 'strong' : 'em'

      // Deactivate any inner delimiters so tags never cross boundaries.
      for (let m = o + 1; m < c; m++) delims[m].active = false

      const startIdx = opener.tokenIdx
      const endIdx = closer.tokenIdx
      const innerNodes = []
      for (let k = startIdx + 1; k < endIdx; k++) {
        if (!wrapped[k].dead && wrapped[k].node) {
          innerNodes.push(wrapped[k].node)
          wrapped[k].dead = true
        }
      }

      opener.count -= use
      closer.count -= use
      opener.active = opener.count > 0
      closer.active = closer.count > 0

      // Replace opener node text with remaining chars, insert wrapper right after it.
      wrapped[startIdx].node = opener.count > 0 ? { type: 'text', value: opener.char.repeat(opener.count) } : null
      wrapped[startIdx].dead = opener.count === 0
      wrapped[endIdx].node = closer.count > 0 ? { type: 'text', value: closer.char.repeat(closer.count) } : null
      wrapped[endIdx].dead = closer.count === 0

      // Attach wrapped node right at endIdx - 1 slot (always inside (startIdx, endIdx)).
      const container = { type: wrapType, children: mdMergeTextNodes(innerNodes) }
      if (endIdx - startIdx > 1) {
        wrapped[startIdx + 1].node = container
        wrapped[startIdx + 1].dead = false
      } else {
        // Adjacent opener and closer (e.g. `****`): emit literal text instead.
        wrapped[startIdx].node = { type: 'text', value: opener.char.repeat(use * 2) }
        wrapped[startIdx].dead = false
      }
    }
  }

  return mdMergeTextNodes(wrapped.filter(slot => !slot.dead && slot.node).map(slot => slot.node))
}

function mdRenderChatTokens(text, { h, FileLink, memberNames, skillTokens, streaming, tokenizeLine }, keyPrefix) {
  if (!text) return []
  const tokens = typeof tokenizeLine === 'function'
    ? tokenizeLine(text, memberNames, skillTokens, { linkify: !streaming })
    : [{ kind: 'text', text }]
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${i}`
    if (tok.kind === 'code') return h('code', { key }, tok.text)
    if (tok.kind === 'mention') return h('span', { key, className: 'mention-hl' }, tok.text)
    if (tok.kind === 'skill') return h('span', { key, className: 'skill-token' }, tok.text)
    if (tok.kind === 'file') return h(FileLink, { key, path: tok.path, label: tok.label })
    if (tok.kind === 'http') {
      return h('a', {
        key, className: 'http-link', href: tok.href, target: '_blank', rel: 'noreferrer'
      }, tok.text)
    }
    return tok.text
  })
}

function mdRenderInlineNodes(nodes, ctx, keyPrefix, { insideLink = false } = {}) {
  const { h, FileLink, streaming } = ctx
  const out = []
  nodes.forEach((node, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (node.type === 'code') {
      out.push(h('code', { key }, node.value))
      return
    }
    if (node.type === 'raw') {
      out.push(node.value)
      return
    }
    if (node.type === 'text') {
      if (insideLink) {
        out.push(node.value)
      } else {
        out.push(...mdRenderChatTokens(node.value, ctx, key))
      }
      return
    }
    if (node.type === 'file') {
      if (streaming) {
        out.push(node.rawLabel)
      } else {
        out.push(h(FileLink, { key, path: node.path, label: node.label }))
      }
      return
    }
    if (node.type === 'link') {
      const linkProps = node.isMailto
        ? { key, className: 'http-link', href: node.href }
        : { key, className: 'http-link', href: node.href, target: '_blank', rel: 'noreferrer' }
      out.push(h('a', linkProps, ...mdRenderInlineNodes(node.children, ctx, key, { insideLink: true })))
      return
    }
    if (node.type === 'strong') {
      out.push(h('strong', { key, className: 'md-strong' }, ...mdRenderInlineNodes(node.children, ctx, key, { insideLink })))
      return
    }
    if (node.type === 'em') {
      out.push(h('em', { key, className: 'md-em' }, ...mdRenderInlineNodes(node.children, ctx, key, { insideLink })))
      return
    }
    if (node.type === 'del') {
      out.push(h('del', { key, className: 'md-del' }, ...mdRenderInlineNodes(node.children, ctx, key, { insideLink })))
    }
  })
  return out
}

function mdRenderInlineText(text, ctx, keyPrefix) {
  const lines = String(text ?? '').split('\n')
  if (lines.length === 1) {
    return mdRenderInlineNodes(parseMarkdownInline(lines[0]), ctx, keyPrefix)
  }
  const out = []
  lines.forEach((line, i) => {
    if (i > 0) out.push(ctx.h('br', { key: `${keyPrefix}-br-${i}` }))
    out.push(...mdRenderInlineNodes(parseMarkdownInline(line), ctx, `${keyPrefix}-l${i}`))
  })
  return out
}

function mdRenderCursor(h, key) {
  return h('span', { key, className: 'stream-cursor', 'aria-hidden': true })
}

function mdRenderList(listNode, ctx, keyPrefix, showCursor) {
  const { h } = ctx
  const tag = listNode.ordered ? 'ol' : 'ul'
  const props = listNode.ordered
    ? { key: keyPrefix, className: 'md-ol', start: listNode.start !== 1 ? listNode.start : undefined }
    : { key: keyPrefix, className: 'md-ul' }
  const itemEls = listNode.items.map((item, idx) => {
    const isLastItem = showCursor && idx === listNode.items.length - 1
    const itemKey = `${keyPrefix}-li${idx}`
    const children = []
    let cursorPlaced = false
    item.blocks.forEach((blk, bIdx) => {
      const isLastBlock = isLastItem && bIdx === item.blocks.length - 1
      if (blk.type === 'p') {
        children.push(...mdRenderInlineText(blk.text, ctx, `${itemKey}-p${bIdx}`))
        if (isLastBlock) {
          children.push(mdRenderCursor(h, `${itemKey}-cur`))
          cursorPlaced = true
        }
      } else {
        const rendered = mdRenderBlock(blk, ctx, `${itemKey}-b${bIdx}`, isLastBlock)
        children.push(rendered.el)
        if (rendered.cursorPlaced) cursorPlaced = true
      }
    })
    if (isLastItem && !cursorPlaced) {
      children.push(mdRenderCursor(h, `${itemKey}-cur`))
    }
    return h('li', { key: itemKey, className: 'md-li' }, ...children)
  })
  return { el: h(tag, props, ...itemEls), cursorPlaced: showCursor }
}

function mdRenderBlock(block, ctx, keyPrefix, showCursor) {
  const { h } = ctx
  if (block.type === 'p') {
    const children = mdRenderInlineText(block.text, ctx, keyPrefix)
    if (showCursor) children.push(mdRenderCursor(h, `${keyPrefix}-cur`))
    return { el: h('p', { key: keyPrefix, className: 'md-p' }, ...children), cursorPlaced: showCursor }
  }
  if (block.type === 'heading') {
    const children = mdRenderInlineText(block.text, ctx, keyPrefix)
    if (showCursor) children.push(mdRenderCursor(h, `${keyPrefix}-cur`))
    if (block.level <= 3) {
      return { el: h(`h${block.level}`, { key: keyPrefix, className: `md-h${block.level}` }, ...children), cursorPlaced: showCursor }
    }
    return {
      el: h('p', { key: keyPrefix, className: 'md-p' }, h('strong', { className: 'md-strong' }, ...children)),
      cursorPlaced: showCursor
    }
  }
  if (block.type === 'code') {
    const codeChildren = [block.value]
    if (showCursor) codeChildren.push(mdRenderCursor(h, `${keyPrefix}-cur`))
    return {
      el: h('div', { key: keyPrefix, className: 'md-code-block', 'data-lang': block.lang || undefined },
        block.lang ? h('div', { className: 'md-code-lang' }, block.lang) : null,
        h('pre', { className: 'md-pre' }, h('code', null, ...codeChildren))
      ),
      cursorPlaced: showCursor
    }
  }
  if (block.type === 'table') {
    const headCells = block.headers.map((cell, cIdx) => {
      const align = block.aligns[cIdx]
      return h('th', {
        key: `${keyPrefix}-th${cIdx}`,
        style: align ? { textAlign: align } : undefined
      }, ...mdRenderInlineText(cell, ctx, `${keyPrefix}-th${cIdx}`))
    })
    const bodyRows = block.rows.map((row, rIdx) => h('tr', { key: `${keyPrefix}-r${rIdx}` },
      ...row.map((cell, cIdx) => {
        const align = block.aligns[cIdx]
        return h('td', {
          key: `${keyPrefix}-td${rIdx}-${cIdx}`,
          style: align ? { textAlign: align } : undefined
        }, ...mdRenderInlineText(cell, ctx, `${keyPrefix}-td${rIdx}-${cIdx}`))
      })
    ))
    return {
      el: h('div', { key: keyPrefix, className: 'md-table-wrap' },
        h('table', { className: 'md-table' },
          h('thead', null, h('tr', null, ...headCells)),
          h('tbody', null, ...bodyRows)
        )
      ),
      cursorPlaced: false
    }
  }
  if (block.type === 'list') {
    return mdRenderList(block, ctx, keyPrefix, showCursor)
  }
  if (block.type === 'quote') {
    let cursorPlaced = false
    const children = block.blocks.map((child, idx) => {
      const isLast = showCursor && idx === block.blocks.length - 1
      const rendered = mdRenderBlock(child, ctx, `${keyPrefix}-q${idx}`, isLast)
      if (rendered.cursorPlaced) cursorPlaced = true
      return rendered.el
    })
    if (showCursor && !cursorPlaced) {
      children.push(mdRenderCursor(h, `${keyPrefix}-cur`))
      cursorPlaced = true
    }
    return { el: h('blockquote', { key: keyPrefix, className: 'md-quote' }, ...children), cursorPlaced }
  }
  if (block.type === 'hr') {
    return { el: h('hr', { key: keyPrefix, className: 'md-hr' }), cursorPlaced: false }
  }
  return { el: null, cursorPlaced: false }
}

/**
 * Render markdown text into a `<div className="p5-md">` React element tree.
 */
export function renderMarkdown(text, { h, FileLink, memberNames = [], skillTokens = [], streaming = false, tokenizeLine }) {
  const ctx = { h, FileLink, memberNames, skillTokens, streaming, tokenizeLine }
  const blocks = parseMarkdownBlocks(text, { streaming })
  if (blocks.length === 0) {
    if (streaming) {
      return h('div', { className: 'p5-md' }, h('p', { className: 'md-p' }, mdRenderCursor(h, 'cursor-only')))
    }
    return h('div', { className: 'p5-md' })
  }
  let cursorPlaced = false
  const children = blocks.map((block, idx) => {
    const isLast = streaming && idx === blocks.length - 1
    const rendered = mdRenderBlock(block, ctx, `b${idx}`, isLast)
    if (rendered.cursorPlaced) cursorPlaced = true
    return rendered.el
  }).filter(Boolean)
  if (streaming && !cursorPlaced) {
    children.push(mdRenderCursor(h, 'cursor-tail'))
  }
  return h('div', { className: 'p5-md' }, ...children)
}
