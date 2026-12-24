import { z } from 'zod'
import { authModes, cliCapabilities, isCliModelId, permissionModes, PORTRAIT_IDS } from '../src/runtime/capabilities.js'
import { DEFAULT_BOT_PARALLEL } from '../src/runtime/concurrency.js'
import { MIN_CONTEXT_LIMIT_K, MAX_CONTEXT_LIMIT_K } from '../src/runtime/context-limit.js'

export const cliAgents = ['claude', 'codex', 'antigravity', 'cursor', 'minimax', 'pi']
export const presets = ['planner', 'learner', 'summary', 'worker', 'organizer', 'weekly', 'reviewer']
export const portraits = PORTRAIT_IDS
export const documents = ['SOUL.md', 'MEMORY.md']
export const botId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
export const avatarLimit = 2 * 1024 * 1024
export const documentLimit = 128 * 1024

const identifier = z.string().min(1).max(160).regex(/^[a-z0-9][a-z0-9_./:@+-]*$/i)
const poolSelection = z.object({
  runtime: z.enum(['dsh-chat', 'dsh-agent']),
  provider: identifier.optional(),
  model: identifier.optional(),
  effort: identifier.optional(),
  agentPreset: identifier.optional()
}).refine(row => (row.runtime === 'dsh-agent' || row.agentPreset === undefined) &&
  (Boolean(row.provider) === Boolean(row.model)))
const cliSelection = z.object({
  runtime: z.enum(cliAgents),
  mode: z.enum(['chat', 'work']),
  authMode: z.enum(authModes).optional(),
  model: z.string().refine(isCliModelId).optional(),
  effort: identifier.optional(),
  customModel: z.literal(true).optional()
}).refine(row => !row.authMode || cliCapabilities(row.runtime).auth.includes(row.authMode))
  .refine(row => !row.customModel || Boolean(row.model))
  .refine(row => row.runtime !== 'pi' || row.mode === 'work' && !row.customModel)
export const selection = z.union([poolSelection, cliSelection]).refine(row => !row.effort || row.model)
export const configuration = z.object({
  name: z.string().trim().min(1).max(48).regex(/^[^\r\n\u0000]+$/),
  role: z.string().trim().min(1).max(240).regex(/^[^\r\n\u0000]+$/),
  selection,
  permission: z.enum(permissionModes),
  effortCap: z.union([identifier, z.literal('')]).optional(),
  effortOrder: z.array(identifier).max(32).optional(),
  contextLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  maxConcurrent: z.number().int().min(1).max(DEFAULT_BOT_PARALLEL).optional()
})

// New writes are whole thousands; stored records also accept legacy exact-token values.
export const contextLimitInput = z.number().int().min(MIN_CONTEXT_LIMIT_K * 1000)
  .max(MAX_CONTEXT_LIMIT_K * 1000).multipleOf(1000)
export const contextSettings = z.object({ contextLimitDefault: contextLimitInput })

export const record = configuration.extend({
  id: botId,
  paused: z.boolean(),
  avatar: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('portrait'), id: z.enum(portraits) }),
    z.object({ kind: z.literal('preset'), id: z.enum(presets) }),
    z.object({ kind: z.literal('upload'), id: botId })
  ]).optional()
}).refine(bot => bot.avatar?.kind !== 'upload' || bot.avatar.id === bot.id)

export class RosterError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function parse(schema, value, message = '成员资料无效，请检查必填项与运行设置') {
  const result = schema.safeParse(value)
  if (!result.success) throw new RosterError(400, message)
  return result.data
}
