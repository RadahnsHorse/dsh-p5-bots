import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { childProxyEnvironment } from './network.js'
import { blockedSkillPath } from './skill-filter.js'

export const cliIds = ['claude', 'codex', 'antigravity', 'cursor', 'minimax', 'pi']
export const runtimeIds = ['dsh-chat', 'dsh-agent', ...cliIds]

const permittedEnv = /^(?:path|pathext|systemroot|windir|comspec|userprofile|username|userdomain|home|homedrive|homepath|appdata|localappdata|programdata|programfiles(?:\(x86\))?|temp|tmp|https?_proxy|all_proxy|no_proxy|systemdrive|os|psmodulepath|number_of_processors|processor_architecture|ssl_cert_file|node_extra_ca_certs)$/i
const nativeEnv = {
  claude: /^(?:CLAUDE_CONFIG_DIR|ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|MODEL|DEFAULT_[A-Z_]+_MODEL))$/i,
  codex: /^(?:CODEX_HOME|OPENAI_API_KEY|OPENAI_BASE_URL)$/i,
  cursor: /^(?:CURSOR_CONFIG_DIR|XDG_CONFIG_HOME|CURSOR_API_KEY|CURSOR_API_BASE_URL)$/i,
  pi: /^(?:PI_CODING_AGENT_DIR|(?:ANTHROPIC|OPENAI|AZURE_OPENAI|GEMINI|GOOGLE|XAI|GROQ|CEREBRAS|OPENROUTER|MISTRAL|MINIMAX|HF|DEEPSEEK|KIMI|FIREWORKS|TOGETHER|ZAI)_API_KEY)$/i
}
const cliNames = {
  claude: { file: 'claude.exe', option: 'P5_BOTS_CLAUDE', login: ['auth', 'login', '--claudeai'] },
  codex: { file: 'codex.exe', option: 'P5_BOTS_CODEX', login: ['login'] },
  antigravity: { file: 'agy.exe', option: 'P5_BOTS_AGY', login: ['acp', '--login'] },
  cursor: { file: 'cursor-agent.exe', option: 'P5_BOTS_CURSOR', login: ['login'] }
}

const range = {
  claude: [[2, 1, 332], [2, 2, 0]],
  codex: [[0, 172, 0], [0, 173, 0]],
  antigravity: [[1, 5, 18], [1, 6, 0]],
  cursor: [[2026, 11, 22], [2026, 12, 1]]
}
const compare = (left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2]

export const compareVersions = compare

/** Parses one exact version string. A prerelease suffix is reported, never used to lower the base tuple. */
export function versionTuple(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z][\w.-]*))?$/.exec(String(value ?? '').trim())
  return match ? { tuple: match.slice(1, 4).map(Number), prerelease: Boolean(match[4]) } : undefined
}

/** The oldest version still accepted. Newer ones run unverified instead of being refused. */
export const minimumVersion = cli => range[cli]?.[0].join('.')

export function supportedVersion(cli, output) {
  const match = /\b(\d{1,4})\.(\d+)\.(\d+)(?:-([0-9a-f]{6,}|[A-Za-z][\w.-]*))?\b/i.exec(output)
  if (!match) return { compatible: false, unverified: false }
  const version = match[0]
  const tuple = match.slice(1, 4).map(Number)
  const [min, max] = range[cli]
  if (compare(tuple, min) < 0) return { version, compatible: false, unverified: false }
  // At or above the verified ceiling, or a prerelease no stable release ships as: allowed, but not proven.
  const verified = (!match[4] || cli === 'cursor') && compare(tuple, max) < 0
  return { version, compatible: true, unverified: !verified }
}

// The Cursor installer puts every release in cursor-agent\versions\<version>-<build>\, so the installed version
// is known from the path alone. Asking the CLI would start a process that can linger for ~17 s at exit.
const cursorVersionDirectory = /[\\/]cursor-agent[\\/]versions[\\/](\d{4}\.\d+\.\d+(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+)(?=[\\/])/i
export function cursorInstalledVersion(program) {
  // The program is what actually runs: the script when there is one (node.exe index.js), else the executable.
  const entry = program?.prefix?.length ? program.prefix[0] : program?.command
  return typeof entry === 'string' ? cursorVersionDirectory.exec(entry)?.[1] : undefined
}

function subdirs(dir) {
  try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name) }
  catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function cursorDistribution(local) {
  const versions = join(local, 'cursor-agent', 'versions')
  const installed = subdirs(versions).filter(version => /^\d{4}\.\d+\.\d+(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/.test(version))
    .sort(new Intl.Collator('en', { numeric: true }).compare).reverse()
  for (const version of installed) {
    const release = join(versions, version)
    const command = join(release, 'node.exe')
    const entry = join(release, 'index.js')
    if (existsSync(command) && existsSync(entry)) return { command, prefix: [entry] }
  }
}

export function findCli(cli, env = process.env) {
  const spec = cliNames[cli]
  if (!spec) return undefined
  const user = env.USERPROFILE ?? homedir()
  const local = env.LOCALAPPDATA ?? join(user, 'AppData', 'Local')
  const roaming = env.APPDATA ?? join(user, 'AppData', 'Roaming')
  const searchPaths = (env.Path ?? env.PATH ?? '').split(delimiter).map(value => value.replace(/^"(.*)"$/, '$1'))
  const npm = join(roaming, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai')
  const architecture = process.arch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'x86_64']
  const bundledCodex = join(npm, 'codex-win32-' + architecture[0], 'vendor', architecture[1] + '-pc-windows-msvc', 'bin', spec.file)
  const defaults = {
    claude: [join(user, '.local', 'bin', spec.file)],
    codex: [bundledCodex],
    antigravity: [join(local, 'agy', 'bin', spec.file)],
    cursor: []
  }
  const candidates = env[spec.option] ? [env[spec.option]]
    : [...defaults[cli], ...searchPaths.filter(isAbsolute).map(path => join(path, spec.file))]
  const command = candidates.find(path => isAbsolute(path) && basename(path).toLowerCase().endsWith('.exe') && existsSync(path))
  const found = command ? { command: realpathSync(command), prefix: [] }
    : (!env[spec.option] && cli === 'cursor' ? cursorDistribution(local) : undefined)
  if (found) return { ...found, login: spec.login }
}

export function cliProcessEnvironment(source, cli, local = false) {
  return Object.fromEntries(Object.entries(source)
    .filter(([key]) => permittedEnv.test(key) || local && nativeEnv[cli]?.test(key)))
}

function putOnce(path, text) {
  try { writeFileSync(path, text, { flag: 'wx', mode: 0o600 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
}

function providerDirectory(root, name) {
  const home = join(root, 'providers', name)
  mkdirSync(home, { recursive: true })
  const rel = relative(realpathSync(root), realpathSync(home))
  if (!rel || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error('Provider home must remain in the plugin data directory')
  }
  return home
}

export function cursorProbeEnvironment(root, env) {
  // Even --version can migrate Cursor's CLI config during process startup.
  const pairs = Object.entries(env).filter(([key]) => key.toUpperCase() !== 'CURSOR_CONFIG_DIR')
  return { ...Object.fromEntries(pairs), CURSOR_CONFIG_DIR: providerDirectory(root, 'cursor-probe') }
}

function containsPath(dir, file) {
  const rel = relative(dir, file)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export function linkSkillDirectory(link, target) {
  try {
    const parent = lstatSync(dirname(link), { throwIfNoEntry: false })
    if (parent && !parent.isDirectory()) return false
    const source = target && statSync(target, { throwIfNoEntry: false })?.isDirectory() ? realpathSync(target) : null
    const destination = parent ? join(realpathSync(dirname(link)), basename(link)) : resolve(link)
    if (source && (containsPath(source, destination) || containsPath(destination, source))) return false

    const info = lstatSync(link, { throwIfNoEntry: false })
    if (!source && !info) return false
    if (info?.isSymbolicLink()) {
      // Legacy layouts linked the entire tree. Never traverse that link when migrating it.
      unlinkSync(link)
    } else if (info && !info.isDirectory()) return false
    mkdirSync(link, { recursive: true })

    const wanted = new Map()
    for (const entry of source ? readdirSync(source, { withFileTypes: true }) : []) {
      if (entry.name.startsWith('.') || blockedSkillPath(entry.name)) continue
      const from = join(source, entry.name)
      const resolved = entry.isSymbolicLink() && existsSync(from) ? realpathSync(from) : from
      if (blockedSkillPath(relative(source, resolved))) continue
      const stat = entry.isSymbolicLink() ? statSync(resolved, { throwIfNoEntry: false }) : entry
      if (stat?.isDirectory() || stat?.isFile()) {
        wanted.set(entry.name, { from: resolved, type: stat.isDirectory() ? 'junction' : 'file' })
      }
    }

    let complete = Boolean(source)
    for (const entry of readdirSync(link, { withFileTypes: true })) {
      const path = join(link, entry.name)
      const expected = wanted.get(entry.name)
      if (!entry.isSymbolicLink()) {
        if (expected) complete = false
      } else if (!expected || !existsSync(path) || realpathSync(path) !== expected.from) {
        unlinkSync(path)
        continue
      }
      wanted.delete(entry.name)
    }
    for (const [name, { from, type }] of wanted) {
      try { symlinkSync(from, join(link, name), type) } catch { complete = false }
    }
    return complete
  } catch {
    return false
  }
}

export function prepareCliHome(root, cli, source = process.env, authMode = 'oauth', proxyMode, systemProxy) {
  const local = authMode === 'local'
  const home = providerDirectory(root, authMode === 'api' ? cli + '-api' : cli)
  const env = childProxyEnvironment(cliProcessEnvironment(source, cli, local), proxyMode, systemProxy)
  const user = source.USERPROFILE || source.HOME || homedir()
  let skillFallback = false
  const linkSkills = (link, target) => {
    if (!linkSkillDirectory(join(home, link), target) && existsSync(target)) skillFallback = true
  }
  if (cli === 'codex' && !local) {
    env.CODEX_HOME = home
    putOnce(join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n\n[windows]\nsandbox = "unelevated"\n\n[analytics]\nenabled = false\n')
  }
  if (cli === 'claude') {
    if (!local) {
      env.CLAUDE_CONFIG_DIR = home
      // The isolated config gets the skill files only. settings.json and credentials stay where they are.
      linkSkills('skills', join(user, '.claude', 'skills'))
    }
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    env.DISABLE_AUTOUPDATER = '1'
  }
  let acpArgs = []
  if (cli === 'antigravity') {
    const data = join(home, 'antigravity-acp')
    mkdirSync(data, { recursive: true })
    putOnce(join(data, 'settings.json'), JSON.stringify({ auth: { type: 'oauth-personal' } }))
    linkSkills(join('config', 'skills'), join(user, '.gemini', 'config', 'skills'))
    linkSkills('skills', join(user, '.agents', 'skills'))
    acpArgs = ['acp', '--gemini-dir', home, '--app-data-dir', 'antigravity-acp', '--disable-telemetry']
  }
  if (cli === 'cursor') {
    if (!local) {
      env.CURSOR_CONFIG_DIR = join(home, 'config')
      env.XDG_CONFIG_HOME = home
      env.APPDATA = join(home, 'roaming')
      mkdirSync(env.CURSOR_CONFIG_DIR, { recursive: true })
      mkdirSync(env.APPDATA, { recursive: true })
    }
    acpArgs = ['--disable-auto-update', 'acp']
  }
  return { cwd: home, home, env, acpArgs, skillFallback }
}
