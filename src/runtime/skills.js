// Skill lists for the composer. Disk scans only: opening the menu must not start an external CLI.
import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableDshSkill, dshSkillPreset, isDshRuntime } from './dsh-slash.js'
import { findCli } from './homes.js'
import { findMinimax } from './minimax.js'
import { blockedSkillName, blockedSkillPath } from './skill-filter.js'
import { createStepCache } from './step-cache.js'

export const SKILL_LIMIT = 8
export const SKILL_BYTES = 32 * 1024
const LIST_BYTES = 4096
const MAX_SKILLS = 400
const MAX_DEPTH = 4
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SCOPE_LABEL = { personal: '个人', project: '项目', plugin: '插件', builtin: '内置' }
const RUNTIME_LABEL = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor',
  minimax: 'MiniMax Code',
  'dsh-agent': 'DSH 模型池', 'dsh-chat': 'DSH 模型池'
}
const NATIVE_DSH_PRESETS = new Set(['standard', 'ptc', 'cordis', 'ops-ptc', 'codex-hybrid', 'claude-code', 'default'])
const CURSOR_SKILL_TAG = /\s*\((project |user |builtin )?skill\)$/i
const p5SkillRoot = fileURLToPath(new URL('../../runtime/skills', import.meta.url))
const p5Skill = {
  name: 'p5-cli', description: 'Manage group tasks, inspect members and skills, and use Git worktrees.',
  scope: 'builtin', path: join(p5SkillRoot, 'p5-cli', 'SKILL.md'), place: 'P5'
}
const externalWork = selection => !!RUNTIME_LABEL[selection.runtime] && !selection.runtime.startsWith('dsh-') && selection.mode !== 'chat'
let acpSink = () => {}

export function skillSigil(runtime) {
  return runtime === 'codex' ? '$' : '/'
}

// Native means the runtime expands the token itself. Everything else gets the skill text attached to the turn.
export function skillDelivery(selection = {}, native) {
  const runtime = selection.runtime
  if (runtime === 'dsh-chat') return 'inject'
  if (runtime === 'dsh-agent') return (native ?? NATIVE_DSH_PRESETS.has(selection.agentPreset || 'default')) ? 'native' : 'inject'
  if (selection.mode === 'chat') return 'inject'
  return 'native'
}

function userHome(env) {
  return env.USERPROFILE || env.HOME || ''
}

function root(dir, scope, place, { recursive = false, kebab = false, maxDepth } = {}) {
  return dir ? { dir, scope, place, recursive, kebab, maxDepth } : null
}

// Which directories this runtime can actually launch a skill from. Claude does not read ~/.agents/skills.
export function skillRoots({ runtime, authMode, cwd, env = process.env } = {}) {
  const home = userHome(env)
  const project = directory => (cwd ? join(cwd, directory) : '')
  if (runtime === 'claude') {
    return [
      root(join(home, '.claude', 'skills'), 'personal', '.claude/skills'),
      root(project('.claude/skills'), 'project', '工作区/.claude/skills')
    ].filter(Boolean)
  }
  if (runtime === 'codex') {
    const local = !authMode || authMode === 'local'
    return [
      root(join(home, '.agents', 'skills'), 'personal', '.agents/skills', { recursive: true }),
      local && root(join(home, '.codex', 'skills'), 'personal', '.codex/skills', { recursive: true }),
      local && root(join(home, '.codex', 'skills', '.system'), 'builtin', '.codex/skills/.system'),
      local && root(join(home, '.codex', 'plugins', 'cache'), 'plugin', '.codex/plugins/cache', { recursive: true, maxDepth: 8 }),
      root(join(home, '.agents', 'plugins'), 'plugin', '.agents/plugins', { recursive: true, maxDepth: 8 }),
      root(project('.agents/skills'), 'project', '工作区/.agents/skills', { recursive: true }),
      root(project('.codex/skills'), 'project', '工作区/.codex/skills')
    ].filter(Boolean)
  }
  if (runtime === 'antigravity') {
    return [
      root(join(home, '.gemini', 'config', 'skills'), 'personal', '.gemini/config/skills'),
      root(join(home, '.agents', 'skills'), 'personal', '.agents/skills'),
      root(join(home, '.gemini', 'skills'), 'personal', '.gemini/skills'),
      root(join(home, '.gemini', 'antigravity-cli', 'skills'), 'personal', '.gemini/antigravity-cli/skills'),
      root(join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'builtin', 'antigravity-cli/builtin/skills'),
      root(join(home, '.gemini', 'config', 'plugins'), 'plugin', '.gemini/config/plugins', { recursive: true, maxDepth: 8 }),
      root(project('.agents/skills'), 'project', '工作区/.agents/skills')
    ].filter(Boolean)
  }
  if (runtime === 'cursor') {
    return [
      root(join(home, '.cursor', 'skills'), 'personal', '.cursor/skills', { recursive: true }),
      root(join(home, '.cursor', 'skills-cursor'), 'builtin', '.cursor/skills-cursor'),
      root(join(home, '.agents', 'skills'), 'personal', '.agents/skills', { recursive: true }),
      root(join(home, '.claude', 'skills'), 'personal', '.claude/skills'),
      root(join(home, '.codex', 'skills'), 'personal', '.codex/skills'),
      root(join(home, '.cursor', 'plugins', 'cache'), 'plugin', '.cursor/plugins/cache', { recursive: true, maxDepth: 8 }),
      root(project('.cursor/skills'), 'project', '工作区/.cursor/skills'),
      root(project('.agents/skills'), 'project', '工作区/.agents/skills')
    ].filter(Boolean)
  }
  if (runtime === 'dsh-agent' || runtime === 'dsh-chat') {
    return [
      root(project('.dsh/skills'), 'project', '工作区/.dsh/skills', { kebab: true }),
      root(project('.agents/skills'), 'project', '工作区/.agents/skills', { kebab: true }),
      root(join(home, '.dsh', 'skills'), 'personal', '.dsh/skills', { kebab: true }),
      root(join(home, '.agents', 'skills'), 'personal', '.agents/skills', { kebab: true, recursive: true })
    ].filter(Boolean)
  }
  return []
}

function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return {}
  const fields = {}
  for (const line of match[1].split(/\r?\n/)) {
    const found = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!found) continue
    let value = found[2].trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    fields[found[1]] = value
  }
  return fields
}

function readSkillBytes(file, limit) {
  const fd = openSync(file, 'r')
  try {
    if (!fstatSync(fd).isFile()) return Buffer.alloc(0)
    const bytes = Buffer.alloc(limit)
    return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0))
  } finally { closeSync(fd) }
}

async function descriptionOf(file) {
  try {
    const handle = await open(file, 'r')
    try {
      const data = Buffer.alloc(LIST_BYTES)
      const { bytesRead } = await handle.read(data, 0, data.length, 0)
      return (frontmatter(data.toString('utf8', 0, bytesRead)).description ?? '').replace(/\s+/g, ' ').trim().slice(0, 180)
    } finally { await handle.close() }
  } catch {
    return ''
  }
}

function remember(out, entry) {
  if (out.length >= MAX_SKILLS) return
  if (!entry.name || /[\r\n<>]/.test(entry.name)) return
  out.push(entry)
}

async function visibleSkillFile(file, root) {
  try {
    return !blockedSkillPath(relative(root, await realpath(file))) && (await stat(file)).isFile()
  } catch { return false }
}

async function walk(directory, spec, out, seen, depth, signal, root) {
  if (out.length >= MAX_SKILLS || seen.size >= 1600 || depth > (spec.maxDepth ?? MAX_DEPTH)) return
  signal.throwIfAborted()
  let real
  try { real = await realpath(directory) } catch { return }
  root ??= real
  if (seen.has(real) || blockedSkillPath(relative(root, real))) return
  seen.add(real)
  let entries
  try { entries = await readdir(directory, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    signal.throwIfAborted()
    if (out.length >= MAX_SKILLS) break
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || blockedSkillPath(entry.name)) continue
    const full = join(directory, entry.name)
    let isDirectory = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      try {
        const resolved = await realpath(full)
        if (blockedSkillPath(relative(root, resolved))) continue
        isDirectory = (await stat(resolved)).isDirectory()
      } catch { continue }
    }
    if (isDirectory) {
      const skillFile = join(full, 'SKILL.md')
      const isSkill = (!spec.kebab || KEBAB.test(entry.name)) && await visibleSkillFile(skillFile, root)
      if (isSkill) {
        remember(out, { name: entry.name, description: await descriptionOf(skillFile), scope: spec.scope, path: skillFile, place: spec.place })
      } else if (spec.recursive) {
        await walk(full, spec, out, seen, depth + 1, signal, root)
      }
      continue
    }
    if (spec.kebab && entry.isFile() && entry.name.endsWith('.md')) {
      const name = entry.name.slice(0, -3)
      if (KEBAB.test(name)) {
        remember(out, { name, description: await descriptionOf(full), scope: spec.scope, path: full, place: spec.place })
      }
    }
  }
}

export async function scanSkills(roots, signal = AbortSignal.timeout(8000)) {
  const found = []
  const seen = new Set()
  for (const spec of roots) {
    if (spec) await walk(spec.dir, spec, found, seen, 1, signal)
  }
  return found
}

function collapse(runtime, found) {
  const sigil = skillSigil(runtime)
  const groups = new Map()
  for (const item of found) {
    const current = groups.get(item.name)
    if (!current) {
      groups.set(item.name, { ...item, places: [item.place] })
      continue
    }
    current.places.push(item.place)
    if (!current.description && item.description) current.description = item.description
  }
  return [...groups.values()].map(item => ({
    name: item.name,
    token: sigil + item.name,
    description: item.description,
    scope: item.scope,
    scopeLabel: SCOPE_LABEL[item.scope] ?? '个人',
    path: item.path,
    count: item.places.length,
    places: item.places
  }))
}

function inside(rootDir, file) {
  const rel = relative(rootDir, file)
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith('../') && !isAbsolute(rel)
}

// A skill file the client named is usable only when it really sits inside a root this runtime scans.
export function acceptedSkillFile(roots, filePath) {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.length > 600) return null
  let real
  try { real = realpathSync(filePath) } catch { return null }
  const base = real.slice(Math.max(real.lastIndexOf('/'), real.lastIndexOf('\\')) + 1)
  if (base !== 'SKILL.md' && !base.endsWith('.md')) return null
  for (const spec of roots) {
    let rootDir
    try { rootDir = realpathSync(spec.dir) } catch { continue }
    if (inside(rootDir, real) && !blockedSkillPath(relative(rootDir, real)) &&
        !blockedSkillPath(relative(spec.dir, filePath))) return real
  }
  return null
}

const SCOPE_FROM_TAG = { 'project ': 'project', 'builtin ': 'builtin', 'user ': 'personal' }

// Cursor tags skills in the description. Antigravity mixes skills with built-in commands, so only the names are kept.
export function parseAcpCommands(runtime, commands) {
  const list = Array.isArray(commands)
    ? commands.filter(command => command?.name && !blockedSkillName(String(command.name))) : []
  if (runtime === 'cursor') {
    return list.flatMap(command => {
      const description = String(command?.description ?? '')
      const match = CURSOR_SKILL_TAG.exec(description)
      if (!match) return []
      return [{
        name: String(command.name),
        description: description.replace(CURSOR_SKILL_TAG, '').replace(/\s+/g, ' ').trim().slice(0, 180),
        scope: SCOPE_FROM_TAG[match[1]?.toLowerCase()] ?? 'personal'
      }]
    })
  }
  if (runtime === 'antigravity') {
    return list.map(command => ({ name: String(command.name), description: String(command.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 180) }))
  }
  return []
}

export function noteAcpCommands(runtime, commands) {
  acpSink(runtime, commands)
}

export function setAcpCommandSink(fn) {
  const sink = typeof fn === 'function' ? fn : () => {}
  acpSink = sink
  return () => { if (acpSink === sink) acpSink = () => {} }
}

function applyAcpReport(runtime, found, reports) {
  const report = reports.get(runtime)
  if (!report?.length) return found
  const live = new Map(report.map(item => [item.name, item]))
  if (runtime === 'antigravity') {
    return found.map(item => {
      const reported = live.get(item.name)
      if (!reported?.description || item.description) return item
      return { ...item, description: reported.description }
    })
  }
  return found.map(item => {
    const reported = live.get(item.name)
    if (!reported) return item
    return { ...item, description: reported.description || item.description, scope: reported.scope || item.scope }
  })
}

export function attachSkillText(selection, text, roots, refs, skillFallback = false) {
  // The package's internal skill is not installed in any native CLI skill directory.
  const builtin = externalWork(selection) && Array.isArray(refs) ? refs.filter(ref => ref?.path === p5Skill.path) : []
  const blocks = [injectedSkillText([{ dir: p5SkillRoot }], builtin)]
  if (skillDelivery(selection) === 'inject' || skillFallback) blocks.push(injectedSkillText(roots, refs))
  const injected = blocks.filter(Boolean).join('\n\n')
  return injected ? text + '\n\n' + injected : text
}

export function injectedSkillText(roots, refs) {
  if (!Array.isArray(refs) || !refs.length) return ''
  const blocks = []
  for (const ref of refs.slice(0, SKILL_LIMIT)) {
    if (blockedSkillName(ref?.name)) continue
    const file = acceptedSkillFile(roots, ref?.path)
    if (!file) continue
    let bytes
    try { bytes = readSkillBytes(file, SKILL_BYTES + 1) } catch { continue }
    blocks.push(skillBlock(ref.name, bytes))
  }
  return blocks.join('\n\n')
}

function skillBlock(rawName, bytes) {
  const cut = bytes.length > SKILL_BYTES
  const text = new TextDecoder().decode(bytes.subarray(0, SKILL_BYTES), { stream: cut })
  const name = String(rawName ?? '').replace(/[<>\r\n]/g, '').slice(0, 80)
  return '<skill_content name="' + name + '">\n' + text + (cut ? '\n（已截断）' : '') + '\n</skill_content>'
}

function canonicalSkillPath(path) {
  let result = resolve(path)
  try { result = realpathSync(result) } catch { /* Some host skills live inside the app archive. */ }
  return process.platform === 'win32' ? result.toLowerCase() : result
}

export async function applyDshSkills(turn, input, dsh, { native = false, scope } = {}) {
  const { selection, cwd, signal } = turn
  const unavailable = new Set()
  const blocks = []
  for (const ref of (turn.skills ?? []).slice(0, SKILL_LIMIT)) {
    const { name, path } = ref ?? {}
    unavailable.add(name)
    if (!availableDshSkill(ref) || typeof path !== 'string') continue
    if (!native && path) {
      const roots = skillRoots({ ...selection, cwd })
      const file = acceptedSkillFile(roots, path)
      if (file && !blockedSkillPath(file)) {
        const block = injectedSkillText(roots, [ref])
        if (block) {
          blocks.push(block)
          unavailable.delete(name)
          continue
        }
      }
    }
    try {
      const loaded = await dsh?.read({ name, cwd, preset: dshSkillPreset(selection), scope, signal })
      if (!loaded || typeof loaded.content !== 'string' || !loaded.content.trim()) continue
      const loadedPath = loaded.path ?? loaded.file ?? ''
      if (path || loadedPath) {
        if (!path || !isAbsolute(loadedPath)) continue
        const real = canonicalSkillPath(loadedPath)
        if (real !== canonicalSkillPath(path) || blockedSkillPath(real)) continue
      }
      if (!native) blocks.push(skillBlock(name, Buffer.from(loaded.content.slice(0, SKILL_BYTES + 1))))
      unavailable.delete(name)
    } catch {
      signal?.throwIfAborted()
    }
  }
  // The native hook expands /name in user text even without a selected skill.
  const text = input.replace(/(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/gi, (full, space, name) =>
    blockedSkillName(name) || unavailable.has(name) ? space : full)
  return blocks.length ? text + '\n\n' + blocks.join('\n\n') : text
}

function dshScope(source = '') {
  if (source.startsWith('project')) return 'project'
  if (source.startsWith('user')) return 'personal'
  return 'builtin'
}

function fromDshRows(rows) {
  return rows.filter(availableDshSkill)
    .map(row => ({
      name: row.name ?? row.id,
      description: String(row.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 180),
      scope: dshScope(row.source),
      path: row.path ?? row.file ?? '',
      place: row.source || 'dsh'
    }))
}

export function createSkillCatalog({ env = process.env, now, dsh,
  cli = (runtime, source) => runtime === 'minimax' ? findMinimax(source) : findCli(runtime, source), ttl = 300_000 } = {}) {
  const steps = createStepCache({ now, ttl })
  const reports = new Map()
  const invalidate = prefix => steps.invalidate(prefix ?? 'skills\u0001')
  function noteAcp(runtime, commands) {
    if (runtime !== 'cursor' && runtime !== 'antigravity') return
    const parsed = parseAcpCommands(runtime, commands)
    if (parsed.length) reports.set(runtime, parsed)
    else reports.delete(runtime)
    invalidate('skills\u0001' + runtime)
  }

  async function collect(selection, cwd, signal) {
    const runtime = selection.runtime
    const roots = skillRoots({ runtime, authMode: selection.authMode, cwd, env })
    if (isDshRuntime(runtime) && dsh?.list) {
      try {
        const preset = dshSkillPreset(selection)
        const rows = await dsh.list({ cwd, preset, signal })
        signal.throwIfAborted()
        if (Array.isArray(rows)) {
          const native = runtime === 'dsh-agent' ? await dsh.native?.({ preset, signal }) : false
          return { roots, found: fromDshRows(rows), native }
        }
      } catch { /* the disk scan below still answers */ }
    }
    if (runtime !== 'dsh-agent' && runtime !== 'dsh-chat' && !cli(runtime, env)) {
      return { roots, missing: true, found: [] }
    }
    const found = applyAcpReport(runtime, await scanSkills(roots, signal), reports)
    return { roots, found: isDshRuntime(runtime) ? found.filter(availableDshSkill) : found }
  }

  async function list({ selection, cwd = '', fresh = false, bot } = {}) {
    const runtime = selection?.runtime
    const empty = (reason, supported = false) => ({
      botId: bot?.id, name: bot?.name, runtime, runtimeLabel: RUNTIME_LABEL[runtime] ?? runtime,
      sigil: skillSigil(runtime), delivery: skillDelivery(selection), supported, reason, skills: [], cachedAt: now?.() ?? Date.now()
    })
    if (!runtime || !RUNTIME_LABEL[runtime]) return empty('这种运行方式没有技能')
    const key = ['skills', runtime, selection.authMode ?? '', selection.agentPreset ?? '', selection.mode ?? '', cwd].join('\u0001')
    try {
      const signal = AbortSignal.timeout(8000)
      const answer = await steps.run(key, () => collect(selection, cwd, signal), { fresh, signal })
      if (answer.missing) return { ...empty('未安装' + (RUNTIME_LABEL[runtime] ?? '该 CLI')), cachedAt: now?.() ?? Date.now() }
      const found = externalWork(selection) ? [...answer.found.filter(item => item.name !== p5Skill.name), p5Skill] : answer.found
      const skills = collapse(runtime, found)
      const delivery = skillDelivery(selection, answer.native)
      return {
        botId: bot?.id, name: bot?.name, runtime, runtimeLabel: RUNTIME_LABEL[runtime],
        sigil: skillSigil(runtime), delivery, supported: true,
        reason: skills.length ? '' : '这只成员还没有可用的技能',
        skills, cachedAt: now?.() ?? Date.now()
      }
    } catch {
      return empty('技能列表暂时读不了')
    }
  }

  return {
    list,
    noteAcp,
    invalidate,
    roots: selection => skillRoots({ ...selection, env }),
    read: (selection, cwd, refs) => injectedSkillText(skillRoots({ runtime: selection.runtime, authMode: selection.authMode, cwd, env }), refs)
  }
}
