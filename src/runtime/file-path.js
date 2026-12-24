/**
 * Local absolute path recognition for chat RichText.
 * Pure helpers shared by tokenizer tests and UI.
 */

export const EXECUTABLE_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.msi', '.lnk', '.scr'
])

const DRIVE_ABS = /^[A-Za-z]:[\\/]/
const UNC_ABS = /^\\\\[^\\/]+[\\/]/
const FILE_URL = /^file:\/\//i
const TRAILING_PUNCT = /[)\]}>.,;:!?\u3002\uFF0C\uFF1B\uFF1A\u3001\u2019\u201D\u300B\u300D\u300F\uFF09]+$/u

/** Strip wrapping quotes / angle brackets and normalize file:// URLs to a Windows path string. */
export function normalizeLocalPathCandidate(raw) {
  let value = String(raw ?? '').trim()
  if (!value) return null
  if ((value.startsWith('<') && value.endsWith('>')) ||
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim()
  }
  if (FILE_URL.test(value)) {
    try {
      const url = new URL(value)
      if (url.protocol !== 'file:') return null
      let pathname = decodeURIComponent(url.pathname || '')
      if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1)
      else if (url.hostname && url.hostname !== 'localhost') {
        pathname = '\\\\' + url.hostname + pathname.replace(/\//g, '\\')
      }
      value = pathname.replace(/\//g, '\\')
    } catch {
      return null
    }
  }
  value = value.replace(/\//g, '\\')
  if (!(DRIVE_ABS.test(value) || UNC_ABS.test(value))) return null
  value = value.replace(TRAILING_PUNCT, '')
  if (!(DRIVE_ABS.test(value) || UNC_ABS.test(value))) return null
  return value
}

export function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value ?? '').trim())
}

export function pathDisplayName(path, linkLabel) {
  if (linkLabel != null && String(linkLabel).trim()) return String(linkLabel).trim()
  const normalized = String(path).replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]/)
  return parts.at(-1) || normalized
}

export function pathExtension(path) {
  const name = pathDisplayName(path)
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot).toLowerCase()
}

export function isExecutablePath(path) {
  return EXECUTABLE_EXTS.has(pathExtension(path))
}

/**
 * Find the next local absolute path starting at or after `from` inside `text`.
 * Returns { start, end, path, raw } or null.
 */
export function findBareLocalPath(text, from = 0) {
  const source = String(text ?? '')
  const re = /(?:^|[^A-Za-z0-9_])([A-Za-z]:[\\/][^\s<>"|*?\u0000-\u001f]*|\\\\[^\\\s/][^\s<>"|*?\u0000-\u001f]*|file:\/\/\/[^\s<>"|*?\u0000-\u001f]+)/gi
  re.lastIndex = from
  let match
  while ((match = re.exec(source)) !== null) {
    const raw = match[1]
    const absStart = match.index + match[0].length - raw.length
    if (absStart < from) continue
    let candidate = raw
    while (candidate.length > 3 && TRAILING_PUNCT.test(candidate)) {
      const trimmed = candidate.replace(TRAILING_PUNCT, '')
      if (!normalizeLocalPathCandidate(trimmed)) break
      candidate = trimmed
    }
    const path = normalizeLocalPathCandidate(candidate)
    if (!path) continue
    const end = absStart + candidate.length
    return { start: absStart, end, path, raw: source.slice(absStart, end) }
  }
  return null
}

const MD_LINK_RE = /\[([^\]]+)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))\s*\)/g

/**
 * Split plain text into text / file / http tokens (no code/mention handling).
 * When `linkify` is false, returns a single text token (streaming rounds).
 */
export function tokenizeLocalPaths(text, { linkify = true } = {}) {
  const source = String(text ?? '')
  if (!source) return []
  if (!linkify) return [{ kind: 'text', text: source }]
  const tokens = []
  let cursor = 0
  MD_LINK_RE.lastIndex = 0
  const mdMatches = []
  let md
  while ((md = MD_LINK_RE.exec(source)) !== null) {
    mdMatches.push({
      start: md.index,
      end: md.index + md[0].length,
      label: md[1],
      target: (md[2] ?? md[3] ?? '').trim()
    })
  }
  const pushText = (slice) => {
    if (!slice) return
    let at = 0
    while (at < slice.length) {
      const found = findBareLocalPath(slice, at)
      if (!found) {
        tokens.push({ kind: 'text', text: slice.slice(at) })
        return
      }
      if (found.start > at) tokens.push({ kind: 'text', text: slice.slice(at, found.start) })
      tokens.push({
        kind: 'file',
        text: found.raw,
        path: found.path,
        label: pathDisplayName(found.path),
        fromMarkdown: false
      })
      at = found.end
    }
  }
  for (const link of mdMatches) {
    if (link.start > cursor) pushText(source.slice(cursor, link.start))
    if (isHttpUrl(link.target)) {
      tokens.push({ kind: 'http', text: link.label, href: link.target })
    } else {
      const path = normalizeLocalPathCandidate(link.target)
      if (path) {
        tokens.push({
          kind: 'file',
          text: link.label,
          path,
          label: pathDisplayName(path, link.label),
          fromMarkdown: true
        })
      } else {
        tokens.push({ kind: 'text', text: source.slice(link.start, link.end) })
      }
    }
    cursor = link.end
  }
  if (cursor < source.length) pushText(source.slice(cursor))
  return tokens.length ? tokens : [{ kind: 'text', text: source }]
}
