const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { realpathSync } = require('node:fs')
const { resolve } = require('node:path')
const { parseArgs } = require('node:util')

const taskFlags = {
  list: [], create: ['title', 'description', 'done-means', 'assignee', 'effort'],
  progress: ['number', 'text'], note: ['number', 'text'], ask: ['number', 'question', 'option'],
  'set-status': ['number', 'status', 'text'], complete: ['number', 'text'], cancel: ['number', 'text']
}
const worktreeFlags = { list: ['repo'], add: ['base', 'repo'], status: [], remove: ['repo'] }
const commands = { task: taskFlags, worktree: worktreeFlags, group: { status: [], members: [] }, skills: { list: [] } }
const worktreeHelp = {
  list: '[--repo <dir>]', add: '<branch> <dir> [--base <ref>] [--repo <dir>]', status: '[<dir>]', remove: '<dir> [--repo <dir>]'
}
const noLease = '当前作战群回合的授权不存在或已失效。'

function help(family, action) {
  return ['用法：p5 <task|worktree|group|skills> <命令> [--json]',
    ...Object.entries(commands).filter(([name]) => !family || name === family).flatMap(([name, specs]) =>
      Object.entries(specs).filter(([key]) => !action || key === action).map(([key, flags]) => {
        const usage = name === 'worktree' ? worktreeHelp[key] : flags.map(flag => `--${flag} <值>`).join(' ')
        return `  p5 ${name} ${key}${usage ? ' ' + usage : ''} [--json]`
      }))].join('\n')
}

function options(family, action, args) {
  return parseArgs({ args, allowPositionals: family === 'worktree', options: {
    json: { type: 'boolean' }, help: { type: 'boolean' },
    ...Object.fromEntries(commands[family][action].map(flag => [flag, { type: 'string', multiple: flag === 'option' }]))
  } })
}

function taskArguments(action, values) {
  const input = { action: action === 'set-status' ? 'set_status' : action }
  for (const key of taskFlags[action]) {
    const value = values[key]
    if (value === undefined) continue
    input[key === 'done-means' ? 'doneMeans' : key === 'option' ? 'options' : key] = value
  }
  if (taskFlags[action].includes('number')) {
    if (!/^[1-9]\d*$/.test(input.number ?? '') || !Number.isSafeInteger(Number(input.number))) {
      throw new Error('请用 --number 指定正整数任务编号。')
    }
    input.number = Number(input.number)
  }
  const required = { create: ['title', 'doneMeans'], progress: ['text'], note: ['text'], ask: ['question'], 'set-status': ['status'] }
  for (const field of required[action] ?? []) {
    if (!input[field]?.trim()) throw new Error('缺少 --' + (field === 'doneMeans' ? 'done-means' : field) + '。')
  }
  return input
}

async function request(path, payload) {
  const token = process.env.P5_BOTS_TASK_TOKEN ?? ''
  let endpoint
  try { endpoint = new URL(process.env.P5_BOTS_TASK_ENDPOINT) } catch { throw new Error(noLease) }
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port ||
      endpoint.pathname !== '/mcp' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error(noLease)
  let response
  try {
    response = await fetch(new URL(path, endpoint), {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: 'Bearer ' + token, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {})
    })
  } catch { throw new Error(noLease) }
  if (response.status === 401 || response.status === 403) throw new Error(noLease)
  if (!response.ok) throw new Error('本群服务暂时不可用。')
  try { return JSON.parse((await response.text()).replaceAll(token, '[已隐藏]')) }
  catch { throw new Error('本群服务返回了无效结果。') }
}

async function task(action, values) {
  const reply = await request('/mcp', {
    jsonrpc: '2.0', id: randomUUID(), method: 'tools/call',
    params: { name: 'manage_tasks', arguments: taskArguments(action, values) }
  })
  const result = reply.result
  const text = result?.content?.[0]?.text
  if (result?.isError) throw new Error(text || '任务操作失败。')
  if (!text) throw new Error('任务操作未返回结果。')
  return JSON.parse(text)
}

function git(repo, args, error = 'Git 命令失败，请确认当前目录和参数。') {
  // Repository discovery and the dirty check must target the same checkout, not inherited Git overrides.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  try {
    return execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8', shell: false, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch { throw new Error(error) }
}

function listWorktrees(repo) {
  return git(repo, ['worktree', 'list', '--porcelain', '-z']).split('\0\0').filter(Boolean).map(record => {
    const [path, ...fields] = record.split('\0')
    const field = prefix => fields.find(line => line.startsWith(prefix))?.slice(prefix.length) ?? null
    return { path: path.slice('worktree '.length), branch: field('branch ')?.replace(/^refs\/heads\//, '') ?? null,
      head: field('HEAD '), locked: fields.some(line => line === 'locked' || line.startsWith('locked ')) }
  })
}

function worktree(action, args, values) {
  const repo = resolve(values.repo ?? '.')
  const count = { list: [0], add: [2], status: [0, 1], remove: [1] }
  if (!count[action].includes(args.length) || args.some(value => !value.trim() || value.startsWith('-'))) {
    throw new Error('工作树参数无效。请用 p5 worktree ' + action + ' --help 查看用法。')
  }
  if (action === 'list') return { worktrees: listWorktrees(repo) }
  if (action === 'status') {
    const path = resolve(args[0] ?? '.')
    const [branch, ...entries] = git(path, ['status', '--porcelain=v1', '-b', '--untracked-files=all']).trimEnd().split('\n')
    return { path, branch: branch.slice(3), entries }
  }
  if (action === 'add') {
    const [branch, dir] = args
    const path = resolve(dir)
    if (git(repo, ['check-ref-format', '--branch', branch], '分支名称无效。').trim() !== branch) {
      throw new Error('请指定新分支名，不要使用分支表达式。')
    }
    const base = git(repo, ['rev-parse', '--verify', '--end-of-options', (values.base ?? 'HEAD') + '^{commit}'],
      '找不到有效的基线提交。').trim()
    git(repo, ['worktree', 'add', '-b', branch, '--', path, base], '无法创建工作树，请检查分支和目录是否已存在。')
    return { path, branch, base }
  }

  let target
  try { target = realpathSync(resolve(args[0])) } catch { throw new Error('找不到指定的工作树目录。') }
  const worktrees = listWorktrees(repo)
  const index = worktrees.findIndex(tree => {
    try { return realpathSync(tree.path) === target } catch { return false }
  })
  if (index < 0) throw new Error('指定目录不是该仓库的工作树根目录。')
  if (index === 0) throw new Error('拒绝删除主工作树。')
  const { path } = worktrees[index]
  // Sparse and assume-unchanged index entries can hide edits from Git's cleanliness checks.
  const entries = git(path, ['ls-files', '-v', '-z']).split('\0')
  if (entries.some(entry => /^[a-zS] /.test(entry))) throw new Error('部分跟踪文件的修改可能被 Git 隐藏，拒绝删除。')
  if (git(path, ['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none']).trim()) {
    throw new Error('工作树有未提交、未跟踪或忽略的文件，拒绝删除。')
  }
  // Git rechecks cleanliness and registration; never enable force.
  git(repo, ['worktree', 'remove', '--', path], '工作树未移除；请检查是否仍干净、未锁定。')
  return { removed: path }
}

const statusText = { 'needs-you': '需要你', 'in-progress': '进行中', waiting: '等待中', done: '已完成',
  cancelled: '已取消', idle: '空闲', running: '在跑', queued: '排队', paused: '已暂停' }
const scopeText = { builtin: '内置', project: '项目', plugin: '插件', personal: '个人' }
const taskLine = task => `#${task.number} ${task.title} [${statusText[task.status] ?? task.status}] ${task.assigneeName ?? task.assignee ?? ''}`.trimEnd()
const memberLine = member => `${member.name} [${statusText[member.status] ?? member.status}]`
const lines = (items, format, empty) => items.length ? items.map(format).join('\n') : empty

function human(family, action, result) {
  if (family === 'task') return result.tasks ? lines(result.tasks, taskLine, '没有任务。') : taskLine(result.task)
  if (family === 'skills') return lines(result.skills, skill => skill.name + ' [' + (scopeText[skill.scope] ?? '技能') + ']', '没有可用技能。')
  if (family === 'group') {
    const members = lines(result.members, memberLine, '没有成员。')
    return action === 'members' ? members : [result.name, members, lines(result.tasks, taskLine, '没有未关闭任务。')].join('\n')
  }
  if (action === 'list') return lines(result.worktrees, tree => `${tree.path} [${tree.branch ?? '分离 HEAD'}]`, '没有工作树。')
  if (action === 'status') return [result.branch, ...(result.entries.length ? result.entries : ['工作树干净。'])].join('\n')
  return action === 'add' ? `已创建 ${result.branch}：${result.path}` : `已移除：${result.removed}`
}

async function run(args) {
  const [family, action, ...rest] = args
  if (args.some(arg => arg.toLowerCase() === '--force')) throw new Error('不支持强制操作。')
  if (!family || family === '--help') return { help: help() }
  if (!Object.hasOwn(commands, family)) throw new Error('未知命令。请查看 p5 --help。')
  if (!action || action === '--help') return { help: help(family) }
  if (!Object.hasOwn(commands[family], action)) throw new Error('未知子命令。请查看 p5 ' + family + ' --help。')
  const { values, positionals } = options(family, action, rest)
  if (values.help) return { help: help(family, action) }
  if (family === 'worktree') return worktree(action, positionals, values)
  if (family === 'task') return task(action, values)
  const result = await request('/p5/' + family)
  return family === 'group' && action === 'members' ? { members: result.members } : result
}

const args = process.argv.slice(2)
const json = args.includes('--json')
if (args[0] === '--json') args.shift()
run(args).then(result => {
  const [family, action] = args
  console.log(json ? JSON.stringify(result) : result.help ?? human(family, action, result))
}).catch(error => {
  const message = error.code?.startsWith('ERR_PARSE_ARGS') ? '参数无效。请查看 p5 --help。' : error.message
  const token = process.env.P5_BOTS_TASK_TOKEN
  const safe = token ? message.replaceAll(token, '[已隐藏]') : message
  console.error(json ? JSON.stringify({ error: safe }) : safe)
  process.exitCode = 1
})
