import { RuntimeFault } from './errors.js'

const labels = new Map([
  ['standard', '标准模式'], ['chat', '聊天模式'], ['ptc', 'PTC 模式'], ['minimal', '极简模式'], ['cordis', '创造模式']
])
const programReason = '这个模式能在 run_code 里直接读写文件、联网，绕过逐项审批，只能在完全权限下用'
const unknownReason = '无法确认 DSH 模式的工具权限，请重选模式'
const invalidReason = 'DSH 模式已失效，请重选模式'
const detailLimit = 160

// Host exceptions may contain credentials. Extract only a package identifier, never the raw row or import path.
function presetDetail(cause) {
  if (cause?.code === 'agent-preset/not-found') return '当前 DSH 里已经没有这个模式'
  const message = typeof cause === 'string' ? cause : cause?.message
  if (typeof message !== 'string') return ''
  const lines = message.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (lines.length === 0) return ''
  const missing = /Cannot find (?:package|module) ['"]([^'"]+)['"]/.exec(lines[0])?.[1] ??
    /\(([^()]+)\):\s*(?:Cannot find (?:package|module)|not found)\b/i.exec(lines[0])?.[1]
  const detail = missing && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(missing)
    ? `缺少模块 ${missing}` : '请检查预设配置及依赖，或更新预设插件'
  const safe = lines.length > 1 ? `${detail} 等 ${lines.length} 处` : detail
  return safe.length > detailLimit ? safe.slice(0, detailLimit - 1) + '…' : safe
}

export function presetFault(id, cause, base = invalidReason) {
  const detail = presetDetail(cause)
  const named = id && id !== 'default' ? base.replace('DSH 模式', `DSH 模式「${labels.get(id) ?? id}」`) : base
  return new RuntimeFault('configuration-invalid', named + (detail ? `。原因：${detail}` : ''))
}

export async function inspectScopedTools(ctx, scope, signal, modelSelection, toolSet) {
  const assembly = await ctx.get('systemPrompt').assemble({ scope, signal, modelSelection, toolSet })
  if (!Array.isArray(assembly.tools) || assembly.tools.some(tool => typeof tool.name !== 'string')) {
    throw new Error('DSH tool list unavailable')
  }
  return assembly.tools.map(tool => tool.name)
}

export async function inspectPreset(ctx, id, signal) {
  const presets = ctx.get?.('agentPresets')
  if (!presets) throw presetFault(id, undefined, unknownReason)
  let resolved
  try { resolved = await presets.resolve(id === 'default' ? undefined : id) }
  catch (error) { signal?.throwIfAborted(); throw presetFault(id, error) }
  if (!resolved?.id || resolved.broken) throw presetFault(resolved?.id ?? id, resolved?.broken)
  try {
    const lease = await presets.acquireScope(resolved.id)
    try { return { id: resolved.id, tools: await inspectScopedTools(ctx, lease.key, signal) } }
    finally { await lease[Symbol.asyncDispose]() }
  } catch (error) {
    signal?.throwIfAborted()
    throw presetFault(resolved.id, error, unknownReason)
  }
}

export async function presetCatalog(ctx, signal) {
  const presets = ctx.get?.('agentPresets')
  if (!presets) return []
  const current = presets.defaultId
  const rows = await Promise.all((await presets.list()).map(async row => {
    const label = labels.get(row.id) ?? row.name ?? row.id
    try {
      const { tools } = await inspectPreset(ctx, row.id, signal)
      return { id: row.id, label,
        ...(tools.includes('run_code') ? { fullAccessOnly: true, reason: programReason } : {}) }
    } catch (error) {
      signal?.throwIfAborted()
      return { id: row.id, label, unavailable: true, reason: error.message }
    }
  }))
  const selected = rows.find(row => row.id === current)
  return [
    { ...selected, id: 'default', label: '跟随 DSH 默认', resolvedId: current,
      ...(!selected ? { unavailable: true, reason: invalidReason } : {}) },
    { id: 'none', label: '无工具（不挂载预设）' },
    ...rows
  ]
}

export function enforcePresetPermission(tools, permission) {
  if (permission !== 'full-access' && tools.includes('run_code')) {
    throw new RuntimeFault('configuration-invalid', programReason + '，请选择其它模式或修改权限档')
  }
}

// restrict() only masks inherited tools. RC2 also registers cua_run_code directly on
// the agent after setup. Give just this agent an empty root for declarations and lookup.
export function restrictAgentToNoTools(tools) {
  tools.restrict({ allow: [] })
  tools.setRoot?.({
    include: () => () => {},
    register() { throw new Error('Cannot register tools in no-tools mode') },
    get: () => undefined,
    getAll: () => []
  })
}

// DSH 0.2.3-alpha.2 turned tool executors into root tool registries and removed ctx.tools.resolve(), definitions(),
// schemas() and selectExecutor(). The prompt's tool list now comes from ctx.tools.getAll(scope) (or the step's declared
// tools), so a host without resolve() needs no ResolvedToolSet. DSH 0.2.2-rc.5 still needs one.
export const hasToolSetApi = ctx => typeof ctx.tools?.resolve === 'function'

export async function inspectAgentTools(ctx, agent, modelSelection, signal) {
  if (!hasToolSetApi(ctx)) return inspectScopedTools(ctx, agent, signal, modelSelection)
  const toolSet = await ctx.tools.resolve({ agent, modelSelection, signal })
  try { return await inspectScopedTools(ctx, agent, signal, modelSelection, toolSet) }
  finally { toolSet.dispose() }
}

/**
 * Tool names a model step can call, read from the prompt-assembly context, or undefined when the host gives no view.
 * Old hosts carry a ResolvedToolSet; new hosts declare the step's tools or expose the scope's registered entries.
 */
export function assembledToolNames(ctx, context) {
  const tools = ctx.tools
  if (hasToolSetApi(ctx)) {
    if (!context.toolSet || typeof tools.selectExecutor !== 'function') return undefined
    return tools.selectExecutor(context.scope).describe(tools.definitions(context.scope, context.toolSet)).schemas.map(tool => tool.name)
  }
  if (typeof tools?.getAll !== 'function') return undefined
  const step = context.toolStep
  const declared = step !== undefined && step.agent === context.scope ? step.declarations : tools.getAll(context.scope)
  return declared.map(tool => tool.name)
}
