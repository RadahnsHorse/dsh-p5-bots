import { DEFAULT_BOT_PARALLEL } from '../src/runtime/concurrency.js'

export function applyConfig(row, config, extra = {}) {
  const next = { ...row, ...config, ...extra }
  if (config.contextLimit === null) delete next.contextLimit
  if (next.maxConcurrent === DEFAULT_BOT_PARALLEL) delete next.maxConcurrent
  if ('effortCap' in config && !config.effortCap) delete next.effortCap
  if ('effortOrder' in config) {
    if (Array.isArray(config.effortOrder) && config.effortOrder.length) next.effortOrder = config.effortOrder
    else delete next.effortOrder
  }
  return next
}

export function updateMemberConfig(table, id, config, avatar) {
  return table.update(id, row => applyConfig(row, config, avatar ? { avatar } : {}))
}
