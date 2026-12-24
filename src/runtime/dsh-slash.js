import { inspectScopedTools } from './dsh-presets.js'
import { blockedSkillName, blockedSkillPath } from './skill-filter.js'

const compactId = '@deepseek-ai/dsh-command-compact'
export const isDshRuntime = runtime => runtime === 'dsh-agent' || runtime === 'dsh-chat'
export const dshSkillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const dshSessionAdapter = (requested, resolved) => requested ? 'dsh-agent:' + resolved : 'dsh-agent'

export function dshSkillPreset(selection) {
  return selection.runtime === 'dsh-chat' || selection.agentPreset === 'default' ? undefined : selection.agentPreset || undefined
}

export function availableDshSkill(row) {
  const name = row?.name ?? row?.id
  const path = row?.path ?? row?.file
  return typeof name === 'string' && name.length <= 80 && dshSkillName.test(name) && !blockedSkillName(name) &&
    (path == null || typeof path === 'string' && !blockedSkillPath(path)) && row.invocation?.userInvocable !== false
}

export function hasDshCompact(commands, scope) {
  return scope != null && commands?.list?.(scope)?.some(row => row.name === 'compact' && row.definitionId === compactId) === true
}

export function createDshSlash(ctx) {
  const get = name => ctx.get?.(name)
  async function inScope(preset, signal, use) {
    const lease = preset === 'none' ? undefined : await get('agentPresets')?.acquireScope?.(preset)
    try {
      signal?.throwIfAborted()
      return await use(lease?.key)
    } finally {
      await lease?.[Symbol.asyncDispose]?.()
    }
  }

  return {
    async list({ cwd, preset, signal }) {
      return inScope(preset, signal, scope => get('skills')?.list?.({ cwd, scope, signal }))
    },
    async native({ preset, signal }) {
      if (preset === 'none') return false
      if (!get('agentPresets') || !get('systemPrompt')) return undefined
      try {
        return await inScope(preset, signal, async scope => (await inspectScopedTools(ctx, scope, signal)).includes('skill'))
      } catch {
        signal?.throwIfAborted()
        return false
      }
    },
    async read({ name, cwd, preset, scope, signal }) {
      if (!availableDshSkill({ name })) return undefined
      const load = async scope => {
        const skill = await get('skills')?.get?.(name, { cwd, scope, signal })
        signal?.throwIfAborted()
        return skill?.name === name && availableDshSkill(skill) ? skill : undefined
      }
      return scope ? load(scope) : inScope(preset, signal, load)
    },
    async commandConnection(selection, signal) {
      if (selection.runtime !== 'dsh-agent' || selection.agentPreset === 'none') return undefined
      const presets = get('agentPresets')
      const commands = get('commands')
      if (!presets?.acquireScope || !commands?.execute) return undefined
      try {
        const preset = await presets.resolve(dshSkillPreset(selection))
        if (!preset?.id || preset.broken) return undefined
        const available = await inScope(preset.id, signal, scope => hasDshCompact(commands, scope))
        if (available) return { agentPreset: preset.id, sessionAdapter: dshSessionAdapter(selection.agentPreset, preset.id), dshCompact: true }
      } catch {
        signal?.throwIfAborted()
      }
      return undefined
    }
  }
}
