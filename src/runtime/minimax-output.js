import { relative, resolve } from 'node:path'
import { createRedactionStream } from './cli-auth.js'
import { isPathInsideWorkspace } from './permissions.js'

// Mask formats, not arbitrary unknown secrets. Never read the member's credentials.
// Include unfinished prefixes/quoted values in matches, so even long values stay buffered.
const credential = /(?:Bearer[ \t]+[\w.~+\/=-]*|(?:sk-|ghp_|eyJ)[\w.-]*|((?:KEY|TOKEN|SECRET|PASSWORD)[ \t]*=[ \t]*)(?:"(?:\\[\s\S]|[^"\\])*"?|'(?:\\[\s\S]|[^'\\])*'?|[^\s"';&|<>]*))/gi
const conceal = (_, assignment = '') => `${assignment}[已隐藏]`

export function redactMinimaxText(text) {
  return text.replace(credential, conceal)
}

export function minimaxOutputRedaction(...keys) {
  const ordered = [...new Set(keys)].sort((a, b) => b.length - a.length)
  // Lease tokens are output secrets too; prefer an exact key over a format at the same start.
  const pattern = ordered.length ? new RegExp(`${ordered.map(key => `(?-i:${RegExp.escape(key)})`).join('|')}|${credential.source}`, 'gi') : credential
  const stream = createRedactionStream(pattern, ([match, assignment]) => conceal(match, assignment), input => {
    // Keep partial format/lease prefixes and any assignment name still waiting for '='.
    let cut = Math.max(0, input.length - Math.max(9, (ordered[0]?.length ?? 0) - 1))
    const awaitingEquals = /(?:KEY|TOKEN|SECRET|PASSWORD)[ \t]*(?![\s\S])/i.exec(input)
    if (awaitingEquals) cut = Math.min(cut, awaitingEquals.index)
    for (const match of input.matchAll(pattern)) {
      if (match.index >= cut) break
      if (match.index + match[0].length > cut) cut = match.index
    }
    if (cut && /[\uD800-\uDBFF]/.test(input[cut - 1])) cut--
    return cut
  })
  return { ...stream, fork: () => minimaxOutputRedaction(...ordered), withKey: key => minimaxOutputRedaction(...ordered, key) }
}

export function minimaxToolTarget(tc, cwd) {
  const raw = tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {}
  const locations = Array.isArray(tc.locations) ? tc.locations.map(loc => loc?.path) : []
  const paths = [...new Set([...locations, raw.file_path, raw.path, raw.target_path, raw.filePath]
    .filter(path => typeof path === 'string' && path.trim()).map(path => path.trim()))]
  const command = typeof raw.command === 'string' && raw.command.trim() ? raw.command : undefined
  const detail = [
    ...paths.map(path => isPathInsideWorkspace(cwd, path)
      ? `路径：${redactMinimaxText(relative(cwd, resolve(cwd, path)) || '.')}`
      : `【工作区外】路径：${redactMinimaxText(resolve(cwd, path))}`),
    ...(command ? [`命令：${redactMinimaxText(command)}`] : [])
  ].join('\n')
  return { paths, command, detail }
}
