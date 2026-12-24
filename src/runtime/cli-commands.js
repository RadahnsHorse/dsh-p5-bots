import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

const compact = { name: 'compact', token: '/compact', description: '压缩当前会话的上下文', acceptsArgs: false }
const review = { name: 'review', token: '/review', description: '审查当前工作区的未提交改动', acceptsArgs: false }
const guided = { ...compact, acceptsArgs: true, inputHint: '可选：补充保留重点' }
const dynamic = runtime => runtime === 'claude' || runtime === 'minimax'
const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const lane = ({ groupId, bot }) => JSON.stringify([groupId, bot.id])
const cwdKey = path => {
  let value = resolve(path)
  try { value = realpathSync(value) } catch {}
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function proof({ groupId, bot, session, cwd, connection, remote }) {
  if (!session || !cwd || !connection?.version || !remote) return undefined
  const { runtime, authMode, mode, agentPreset } = bot.selection
  return hash([groupId, bot.id, session, cwdKey(cwd), runtime, authMode, mode, agentPreset,
    connection.authMode, connection.sessionAdapter ?? runtime, connection.version, remote])
}

function dshProof({ groupId, bot, session, cwd, connection, remote }) {
  const { agentPreset, provider, model, mode } = bot.selection
  return hash([groupId, bot.id, session, cwdKey(cwd), agentPreset, provider, model, mode, bot.permission,
    connection.agentPreset, connection.sessionAdapter, remote])
}

export const unsupportedCliCommands = { cliCommandsState: 'unsupported', cliCommands: [] }
export const noCompactionHistory = '当前会话没有可压缩的历史。'
export const noCompactionNeeded = '当前会话无需压缩。'

export function staticCliCommands(runtime) {
  if (runtime === 'codex') return { cliCommandsState: 'ready', cliCommandsNote: 'Codex 技能请输 $', cliCommands: [compact, review] }
  if (dynamic(runtime)) return { cliCommandsState: 'pending-run', cliCommandsNote: '该成员运行后获取', cliCommands: [] }
  return unsupportedCliCommands
}

export function parseCliCommand(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !['compact', 'review'].includes(value.name) || Object.keys(value).some(key => key !== 'name' && key !== 'args') ||
      (value.args !== undefined && (typeof value.args !== 'string' || value.args.length > 1000 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.args)))) {
    throw Object.assign(new Error('CLI 命令或参数无效'), { status: 400 })
  }
  const args = value.args?.trim()
  return { name: value.name, ...(args ? { args } : {}) }
}

export const commandText = ({ name, args }) => '/' + name + (args ? ' ' + args : '')
export const literalChat = text => /^\s*\//u.test(text) ? 'Joker 原话：\n' + text : text

export function createCliCommandCatalog({ now = Date.now, ttl = 5 * 60_000 } = {}) {
  const cached = new Map()
  const owners = new Map()

  function entry(binding) {
    const id = lane(binding)
    const row = cached.get(id)
    if (!row) return undefined
    if (row.expires <= now() || row.proof !== proof(binding)) {
      cached.delete(id)
      return undefined
    }
    return row
  }

  return {
    list(binding) {
      const runtime = binding.bot.selection?.runtime
      if (runtime === 'dsh-agent' && binding.connection?.dshCompact) {
        return { cliCommandsState: 'ready', cliCommands: [compact] }
      }
      return dynamic(runtime) && entry(binding)?.available
        ? { cliCommandsState: 'ready', cliCommands: [guided] } : staticCliCommands(runtime)
    },

    authorize(binding, command) {
      const runtime = binding.bot.selection?.runtime
      const rows = this.list(binding).cliCommands
      if (!rows.some(row => row.name === command.name && (!command.args || row.acceptsArgs))) return undefined
      const key = runtime === 'dsh-agent' ? dshProof(binding) : dynamic(runtime) ? proof(binding) : undefined
      return { ...command, runtime, ...(key ? { proof: key } : {}) }
    },

    open(binding, owns) {
      const runtime = binding.bot.selection?.runtime
      if (!dynamic(runtime)) return undefined
      const id = lane(binding)
      const owner = Symbol()
      owners.set(id, owner)
      return {
        note(remote, rows, terminal) {
          if (owners.get(id) !== owner || !Array.isArray(rows) || !owns(remote)) return
          const key = proof({ ...binding, remote })
          if (!key) return
          const available = runtime === 'claude'
            ? rows.some(name => name === 'compact' || name === '/compact') &&
              !(Array.isArray(terminal) && terminal.some(name => name === 'compact' || name === '/compact'))
            : rows.some(row => row?.name === 'compact' && typeof row.description === 'string' && !/\[skill\]/i.test(row.description))
          for (const [key, row] of cached) if (row.expires <= now()) cached.delete(key)
          cached.set(id, { proof: key, available, expires: now() + ttl })
          if (cached.size > 512) cached.delete(cached.keys().next().value)
        },
        close() { if (owners.get(id) === owner) owners.delete(id) }
      }
    }
  }
}
