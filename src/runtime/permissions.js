import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { permissionLabels, permissionModes } from './capabilities.js'

const READ_TOOLS = new Set([
  'read', 'grep', 'glob', 'list', 'ls', 'read_file', 'list_files', 'search', 'find_by_name', 'grep_search', 'skill'
])

const WRITE_TOOLS = new Set([
  'edit', 'write', 'filechange', 'item/filechange/requestapproval', 'write_file', 'edit_file',
  'create_file', 'delete_file', 'patch', 'apply_patch', 'replace_file_content',
  'multi_replace_file_content', 'write_to_file', 'fs_write', 'fs_edit'
])

const COMMAND_TOOLS = new Set([
  'bash', 'execute', 'run_command', 'commandexecution', 'item/commandexecution/requestapproval',
  'shell', 'terminal', 'exec'
])

const DANGEROUS_COMMAND_PATTERNS = [
  /\brm\s+(?:-[a-z]*[rf][a-z]*|--recursive|--force)\b/i,
  /\b(?:rmdir|rd)\s+(?:\/[sq]|-r|-f)/i,
  /\bdel\s+(?:\/[fsq])/i,
  /\bremove-item\b[^\n]*(?:-recurse|-force)/i,
  /\b(?:format|diskpart|bcdedit|cipher\s+\/w)\b/i,
  /\b(?:shutdown|reboot|restart-computer|stop-computer)\b/i,
  /\b(?:sudo|runas|doas)\b/i,
  /\b(?:chmod|chown|icacls|takeown|cacls)\b/i,
  /\breg\s+(?:add|delete|import)\b/i,
  /\bsetx\b/i,
  /\bgit\s+(?:push|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|checkout\s+--|rebase)\b/i,
  /\b(?:curl|wget|irm|iwr|invoke-webrequest|invoke-restmethod)\b[^\n]*\|/i,
  /\b(?:iex|invoke-expression)\b/i,
  /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*(?:-enc|-encodedcommand)\b/i,
  /\b(?:npm\s+publish|winget|choco|scoop|pip\s+install|mklink)\b/i,
  /\bnew-item\b[^\n]*-itemtype\s+(?:symboliclink|junction|hardlink)\b/i
]

export function normalizePermission(value) {
  return permissionModes.includes(value) ? value : 'ask'
}

export function permissionLabel(value) {
  return permissionLabels[normalizePermission(value)] ?? permissionLabels.ask
}

function canonicalExistingAncestor(targetPath) {
  let cursor = resolve(targetPath)
  const missing = []
  while (!existsSync(cursor)) {
    const parent = dirname(cursor)
    if (parent === cursor) break
    missing.unshift(cursor.slice(parent.length).replace(/^[/\\]+/, ''))
    cursor = parent
  }
  let base = cursor
  try { base = realpathSync(cursor) } catch {}
  return missing.length ? resolve(base, ...missing) : base
}

export function isPathInsideWorkspace(cwd, targetPath) {
  if (typeof cwd !== 'string' || !cwd.trim() || typeof targetPath !== 'string' || !targetPath.trim()) {
    return false
  }
  const trimmed = targetPath.trim().replace(/^["']|["']$/g, '')
  if (!trimmed || trimmed.startsWith('~') || /%[A-Za-z_][A-Za-z0-9_]*%|\$[A-Za-z_]/u.test(trimmed)) {
    return false
  }
  const realRoot = canonicalExistingAncestor(cwd)
  const resolved = isAbsolute(trimmed) ? canonicalExistingAncestor(trimmed) : canonicalExistingAncestor(resolve(realRoot, trimmed))
  const rel = relative(realRoot, resolved)
  if (!rel) return true
  if (rel === '..' || rel.startsWith('..' + sep) || rel.startsWith('../') || isAbsolute(rel)) {
    return false
  }
  return true
}

function extractCommandPaths(command) {
  const found = []
  const winAbs = /["']?([A-Za-z]:[/\\][^"'|&;<>`\r\n\s]+)["']?/g
  let m
  while ((m = winAbs.exec(command)) !== null) found.push(m[1])
  const unc = /["']?(\\\\[^"'|&;<>`\r\n\s]+)["']?/g
  while ((m = unc.exec(command)) !== null) found.push(m[1])
  const posixAbs = /(?:^|[\s"'=])(\/(?:etc|usr|var|root|home|tmp|opt|bin|sbin|dev|proc|sys|mnt|c)(?:\/[^"'|&;<>`\r\n\s]*)?)/gi
  while ((m = posixAbs.exec(command)) !== null) found.push(m[1])
  return found
}

export function isDangerousCommand(command, cwd) {
  if (typeof command !== 'string' || !command.trim()) return true
  const text = command.trim()
  if (DANGEROUS_COMMAND_PATTERNS.some(pattern => pattern.test(text))) return true
  if (/(?:^|[\s"'=])(?:\.\.(?:[/\\]|$)|~(?:[/\\]|$)|%[A-Za-z_][A-Za-z0-9_]*%|\$(?:HOME|USERPROFILE|APPDATA|env:))/i.test(text)) {
    return true
  }
  for (const candidate of extractCommandPaths(text)) {
    if (!isPathInsideWorkspace(cwd, candidate)) return true
  }
  return false
}

function collectCandidatePaths({ paths, detail }) {
  const list = []
  if (Array.isArray(paths)) {
    for (const item of paths) {
      if (typeof item === 'string' && item.trim()) list.push(item.trim())
    }
  }
  if (list.length === 0 && typeof detail === 'string' && detail.trim()) {
    const trimmed = detail.trim()
    // Extract explicit path if detail is a path or "Edit <path>" / "Write <path>"
    const direct = /^(?:edit|write|modify|update|create|delete|read|patch)?\s*:?\s*(.+)$/i.exec(trimmed)?.[1]?.trim() ?? trimmed
    if (direct && !/[|&;<>`\r\n]/.test(direct)) list.push(direct)
  }
  return list
}

export function evaluatePermission({ permission, cwd, tool, detail, paths, command, skillRoots }) {
  const mode = normalizePermission(permission)
  const key = String(tool ?? '').trim().toLowerCase()
  // Reading a file inside a skill directory this runtime already listed never asks, at any permission.
  if (READ_TOOLS.has(key) && Array.isArray(skillRoots)) {
    const targets = collectCandidatePaths({ paths, detail })
    if (targets.length > 0 && targets.every(target => skillRoots.some(root => isPathInsideWorkspace(root, target)))) {
      return { decision: 'auto-allow', reason: '已登记技能目录只读' }
    }
  }
  if (mode === 'read-only') {
    return { decision: 'deny', reason: '只读模式禁止写入和命令' }
  }
  if (mode === 'full-access') {
    return { decision: 'auto-allow', reason: permissionLabels['full-access'] }
  }
  if (mode === 'ask') {
    return { decision: 'ask', reason: permissionLabels.ask }
  }

  // workspace-write: auto-allow verified workspace edits & safe workspace-local commands;
  // always ask for outside-workspace edits, unknown paths, or dangerous commands.
  if (WRITE_TOOLS.has(key)) {
    const targets = collectCandidatePaths({ paths, detail })
    if (targets.length > 0 && targets.every(target => isPathInsideWorkspace(cwd, target))) {
      return { decision: 'auto-allow', reason: permissionLabels['workspace-write'] }
    }
    return { decision: 'ask', reason: '工作区外修改需要 Joker 确认' }
  }
  if (READ_TOOLS.has(key)) {
    const targets = collectCandidatePaths({ paths, detail })
    if (targets.length === 0 || targets.every(target => isPathInsideWorkspace(cwd, target))) {
      return { decision: 'auto-allow', reason: permissionLabels['workspace-write'] }
    }
    return { decision: 'ask', reason: '工作区外访问需要 Joker 确认' }
  }
  if (COMMAND_TOOLS.has(key)) {
    const cmd = typeof command === 'string' && command.trim() ? command : detail
    if (isDangerousCommand(cmd, cwd)) {
      return { decision: 'ask', reason: '危险命令或工作区外操作需要 Joker 确认' }
    }
    return { decision: 'auto-allow', reason: permissionLabels['workspace-write'] }
  }
  return { decision: 'ask', reason: '未知工具需要 Joker 确认' }
}
