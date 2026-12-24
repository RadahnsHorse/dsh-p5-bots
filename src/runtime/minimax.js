import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { RuntimeFault } from './errors.js'
import { cliProcessEnvironment, compareVersions, versionTuple } from './homes.js'
import { childProxyEnvironment } from './network.js'

export const minimaxVersion = '0.8.2'
/** The oldest MiniMax Code the plugin still accepts; newer builds run unverified. */
export const minimaxMinimum = versionTuple(minimaxVersion).tuple
const packageName = '@minimax-ai/code'
const absolute = path => typeof path === 'string' && isAbsolute(path)
const file = path => {
  try {
    const canonical = realpathSync(path)
    if (lstatSync(canonical).isFile()) return canonical
  } catch {}
}

export function findMinimax(env = process.env) {
  const paths = (env.Path ?? env.PATH ?? '').split(delimiter).map(path => path.replace(/^"(.*)"$/, '$1')).filter(absolute)
  const roots = env.P5_BOTS_MCODE ? [env.P5_BOTS_MCODE] : [
    ...[env.APPDATA, absolute(env.USERPROFILE) ? join(env.USERPROFILE, 'AppData', 'Roaming') : null]
      .filter(absolute).map(path => join(path, 'npm')),
    ...paths
  ].map(path => join(path, 'node_modules', packageName, 'cli.js'))
  for (const candidate of roots.filter(absolute)) {
    if (basename(candidate) !== 'cli.js') continue
    const entry = file(candidate)
    if (!entry) continue
    try {
      const metadata = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8'))
      if (metadata.name !== packageName || !['./cli.js', 'cli.js'].includes(metadata.bin?.mcode) || basename(entry) !== 'cli.js') continue
      const parsed = versionTuple(metadata.version)
      // Only an unreadable or too-old version is refused; a newer or prerelease build runs and is marked unverified.
      if (!parsed || compareVersions(parsed.tuple, minimaxMinimum) < 0) return { incompatible: true, version: metadata.version }
      const nodes = env.P5_BOTS_MCODE_NODE ? [env.P5_BOTS_MCODE_NODE] : [
        ...paths.map(path => join(path, 'node.exe')),
        ...[env.ProgramFiles, env['ProgramFiles(x86)']].filter(absolute).map(path => join(path, 'nodejs', 'node.exe')),
        process.execPath
      ]
      for (const path of nodes.filter(absolute)) {
        if (basename(path).toLowerCase() !== 'node.exe') continue
        const command = file(path)
        if (command && basename(command).toLowerCase() === 'node.exe') {
          return { command, prefix: [entry], version: metadata.version,
            unverified: parsed.prerelease || compareVersions(parsed.tuple, minimaxMinimum) > 0 }
        }
      }
      return { missingNode: true }
    } catch {}
  }
}

export function prepareMinimaxHome(root, memberId, authMode, source, proxyMode, systemProxy) {
  if (typeof memberId !== 'string' || !/^[a-z0-9_-]{1,128}$/.test(memberId) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(memberId)) {
    throw new RuntimeFault('member-required', '请先保存成员，再配置 MiniMax Code')
  }
  if (authMode !== 'oauth' && authMode !== 'api') throw new RuntimeFault('configuration-unsupported', 'MiniMax Code 仅支持成员独立认证')
  let home = realpathSync(root)
  try {
    for (const directory of ['providers', 'minimax', memberId, authMode]) {
      const next = join(home, directory)
      try { mkdirSync(next) } catch (error) { if (error.code !== 'EEXIST') throw error }
      const stat = lstatSync(next)
      const canonical = realpathSync(next)
      const rel = relative(home, canonical)
      if (!stat.isDirectory() || stat.isSymbolicLink() || rel !== directory || rel.includes(sep)) throw new Error('unsafe home')
      home = canonical
    }
  } catch {
    throw new RuntimeFault('minimax-home-unsafe', 'MiniMax Code 成员目录无效或越界')
  }
  const env = childProxyEnvironment(cliProcessEnvironment(source), proxyMode, systemProxy)
  env.MINIMAX_DATA_DIR = home
  return { home, cwd: home, env, acpArgs: ['acp'] }
}

// Keep credentials in the CLI; filesystem identity changes invalidate reuse without reading their contents.
export function minimaxSessionAdapter(connection, memberId) {
  const home = connection.home.home
  const hash = createHash('sha256')
  function visit(path) {
    let stat
    try { stat = lstatSync(path, { bigint: true }) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    if (stat.isSymbolicLink() || realpathSync(path) !== path) throw new Error('unsafe credential path')
    if (stat.isFile()) hash.update(JSON.stringify([relative(home, path), ...[stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)]))
    else if (stat.isDirectory()) for (const name of readdirSync(path).sort()) visit(join(path, name))
    else throw new Error('unsafe credential path')
  }
  try {
    visit(join(home, 'config.yaml'))
    visit(join(home, 'auth'))
  } catch {
    throw new RuntimeFault('minimax-home-unsafe', 'MiniMax Code 凭据目录无效或越界')
  }
  return `minimax:${memberId}:${connection.authMode}:${hash.digest('hex')}`
}

const psLiteral = value => "'" + value.replaceAll("'", "''") + "'"

// Only returned on explicit loopback request; device codes and keys remain in the user's terminal.
export function minimaxTerminalCommand(connection) {
  const executable = [connection.command, ...connection.prefix].map(psLiteral).join(' ')
  const home = psLiteral(connection.home.home)
  const argumentsList = connection.authMode === 'oauth' ? ['acp login --region cn --no-browser']
    : ['provider set-minimax-key', 'provider use minimax_api']
  const commands = argumentsList.map(args => `& ${executable} ${args}; if ($LASTEXITCODE -ne 0) { return }`).join('; ')
  return `& { $saved=@{}; Get-ChildItem Env: | Where-Object Name -Match '^(MINIMAX|MCODE|ANTHROPIC|OPENAI|XDG_)' | ForEach-Object { $saved[$_.Name]=$_.Value; Remove-Item -LiteralPath ('Env:'+$_.Name) }; try { $env:MINIMAX_DATA_DIR=${home}; ${commands} } finally { Remove-Item Env:MINIMAX_DATA_DIR -ErrorAction SilentlyContinue; foreach ($name in $saved.Keys) { Set-Item -LiteralPath ('Env:'+$name) -Value $saved[$name] } } }`
}

export function minimaxLoginFault(error, authMode) {
  const message = String(error?.remoteMessage ?? '')
  if (/\b(?:token|credentials?|login|authorization|session)\b.{0,30}\b(?:expired|revoked)\b|\b(?:expired|revoked)\b.{0,30}\b(?:token|credentials?)\b/i.test(message)) {
    return new RuntimeFault('login-expired', 'MiniMax Code 认证已过期，请重新认证')
  }
  if (error?.remoteCode === -32000 && /^Authentication required\b/i.test(message)) {
    return authMode === 'api' ? new RuntimeFault('needs-config', '请在成员的 MiniMax Code 目录配置 API Key')
      : new RuntimeFault('needs-login', '请完成该成员的 MiniMax Code 国内站登录')
  }
}

// mcode 0.8.2 backs the database up before the v2 migration, into
// <realpath(dataDir)>\v2\sqlite\backups\runtime-state-before-v2-migration-<13-digit ms>-<36-char uuid>.sqlite.
// The file name is 91 characters, the three directory segments add 17 and the two separators add 2, so the
// backup path is the data directory plus 110. SQLite cannot open a path of 255 characters (measured: 182 works,
// 255 fails with SQLITE_CANTOPEN). mcode resolves the data directory itself, so this is an estimate.
const backupPathOverhead = 110
const backupPathLimit = 255

/** Estimated length of the backup path mcode writes at startup, from the directory the plugin passes as MINIMAX_DATA_DIR. */
export function minimaxBackupPathLength(dataDir) {
  return typeof dataDir === 'string' && dataDir ? dataDir.length + backupPathOverhead : undefined
}

/**
 * Only mcode's generic backup failure together with a backup path that already reaches 255 means the data
 * directory is too long. Out of disk space, permissions, an unsafe directory and every other failure keep
 * their existing message. The hint never carries the path or any credential.
 */
export function minimaxPathTooLongFault(error, dataDir) {
  if (error?.remoteCode !== -32603) return undefined
  const message = String(error?.remoteMessage ?? '') + String(error?.message ?? '')
  if (!/database backup failed/i.test(message)) return undefined
  const length = minimaxBackupPathLength(dataDir)
  if (length === undefined || length < backupPathLimit) return undefined
  return new RuntimeFault('minimax-data-dir-too-long',
    `MiniMax Code 的数据目录路径太长，启动时无法备份数据库：备份路径约 ${length} 字符，上限 ${backupPathLimit}。`
    + '请把 DSH 数据目录搬到更短的路径，搬完后需要重新登录一次 MiniMax（登录状态绑定在数据目录路径上）。')
}
