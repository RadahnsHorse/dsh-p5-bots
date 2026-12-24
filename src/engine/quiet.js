// Adapted from Orca bot-quiet-result.ts, including addressedBotWords.
// Copyright (c) 2026 Lovecast Inc. Licensed under the MIT License.

const MARKER = 'NO_REPLY'
const HAS_WORD = /[\p{L}\p{N}]/u
const TRAILING = /(?:^|\s)([`*_]*)NO_REPLY[`*_.!]*\s*$/u
const DRESSING = /^[`*_.!]*$/u

function inlineCitation(text, tokenStart, opening) {
  const line = text.slice(text.lastIndexOf('\n', tokenStart) + 1, tokenStart)
  if (opening.includes('`') && HAS_WORD.test(line)) return true
  let code = 0
  for (const run of line.matchAll(/`+/gu)) {
    if (!code) code = run[0].length
    else if (code === run[0].length) code = 0
  }
  return code > 0
}

/** Keep a suffix off the wire while it can still turn into the protocol marker. */
export function visibleStreamText(text) {
  let words = text.trimEnd()
  for (let match = /\S+$/u.exec(words); match; match = /\S+$/u.exec(words)) {
    const bare = match[0].replace(/^[`*_]*/u, '')
    const possible = MARKER.startsWith(bare) ||
      (bare.startsWith(MARKER) && DRESSING.test(bare.slice(MARKER.length)))
    if (!possible) break
    // Hold repeated markers too. A later prose delta can release them together.
    words = words.slice(0, match.index).trimEnd()
  }
  return HAS_WORD.test(words) ? words : ''
}

/** Return null for a silent terminal result, or the words that belong in the room. */
export function finalReplyText(text) {
  let words = text.trimEnd()
  let removed = false
  for (let match = TRAILING.exec(words); match; match = TRAILING.exec(words)) {
    if (inlineCitation(words, match.index, match[1])) break
    words = words.slice(0, match.index).trimEnd()
    removed = true
  }
  if (removed && !HAS_WORD.test(words)) return null
  return words || null
}
