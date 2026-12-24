import { isCliModelId } from './capabilities.js'
import { modelRow } from './models.js'

const effortLabels = {
  off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'XHigh', max: 'Max', auto: 'Auto'
}
const effortOrder = Object.keys(effortLabels)
const suffix = /\s+\((Off|Minimal|Low|Medium|High|XHigh|Extra High|Max|Auto)\)$/i
const effortId = value => typeof value === 'string'
  ? value.toLowerCase().replace(/[\s_-]+/g, '').replace(/^extrahigh$/, 'xhigh') : ''

function describe(row) {
  if (row.efforts.length) return
  const metadata = row._meta ?? {}
  const variant = row.variant ?? metadata.variant ?? {}
  const match = suffix.exec(row.label)
  const effort = effortId(variant.effort ?? row.thinkingEffort ?? row.reasoningEffort ?? row.effort ??
    metadata.thinkingEffort ?? metadata.reasoningEffort ?? metadata.effort ?? match?.[1])
  if (!Object.hasOwn(effortLabels, effort)) return
  const label = variant.baseModelName ?? row.baseModelName ?? metadata.baseModelName ?? (match && row.label.slice(0, match.index))
  if (typeof label !== 'string' || !label.trim()) return
  const base = variant.baseModelId ?? row.baseModelId ?? metadata.baseModelId
  const id = isCliModelId(base) ? base : label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!isCliModelId(id)) return
  return { id, label, effort, default: variant.default === true || variant.isDefault === true || row.isDefault === true || metadata.isDefault === true }
}

export function splitModelVariants(rows, active) {
  const models = []
  const families = new Map()
  const rawIds = new Set(rows.map(row => row.id))
  let defaultModel = active
  for (const row of rows) {
    const match = describe(row)
    if (!match || families.get(match.id)?.efforts.some(option => option.id === match.effort)) {
      const { _meta, variant, thinkingEffort, reasoningEffort, effort, baseModelId, baseModelName, isDefault, ...option } = row
      models.push(option)
      continue
    }
    if (!families.has(match.id)) {
      const id = rawIds.has(match.id) ? 'family:' + match.id : match.id
      const family = modelRow(id, match.label)
      families.set(match.id, family)
      models.push(family)
    }
    const family = families.get(match.id)
    family.efforts.push({ id: match.effort, label: effortLabels[match.effort], modelId: row.id,
      ...(isCliModelId(row.effectiveModel) ? { effectiveModel: row.effectiveModel } : {}) })
    if (match.default && !family.defaultEffort) family.defaultEffort = match.effort
    if (row.id === active) defaultModel = family.id
  }
  for (const family of families.values()) {
    const activeVariant = family.efforts.find(option => option.modelId === active)
    family.defaultEffort = activeVariant?.id ?? family.defaultEffort ??
      (family.efforts.find(option => option.id === 'high') ?? family.efforts[0]).id
    family.efforts.sort((left, right) => effortOrder.indexOf(left.id) - effortOrder.indexOf(right.id))
  }
  return { models, defaultModel }
}
