import { RuntimeFault } from './errors.js'
import { catalogModelDisplay, isCliModelId, splitSavedModel } from './capabilities.js'

export const effortOption = id => ({ id, label: id })

export function modelRow(id, label, efforts = [], defaultEffort) {
  return {
    id, label: label ?? id, available: true,
    efforts: efforts.map(option => typeof option === 'string' ? effortOption(option) : option),
    ...(defaultEffort ? { defaultEffort } : {})
  }
}

export function resolveModel(selection, models, defaultModel, acceptsCustom = false) {
  selection = splitSavedModel(selection, models)
  const id = selection.model ?? defaultModel
  const model = models.find(value => value.id === id)
  if (selection.customModel) {
    if (!acceptsCustom) throw new RuntimeFault('custom-model-unsupported', '该 ACP 运行时只接受它公布的型号')
    if (!isCliModelId(selection.model)) throw new RuntimeFault('model-invalid', '请输入有效的完整型号')
  } else if (selection.model && model?.available !== true) {
    throw new RuntimeFault('model-unavailable', '所选模型当前不可用')
  }
  if (selection.effort && !model?.efforts.some(({ id }) => id === selection.effort)) {
    throw new RuntimeFault('effort-unavailable', '所选模型不支持该思考力度')
  }
  const variant = model?.efforts.find(option => option.id === (selection.effort ?? model.defaultEffort))
  return selection.customModel ? selection.model : variant?.modelId ?? model?.id
}

export function separateEffort(selection, catalog, useDefault = false) {
  const normalized = splitSavedModel(selection, catalog.models)
  const row = catalog.models.find(model => model.id === (normalized.model ?? catalog.defaultModel))
  if (row?.efforts.some(option => option.modelId)) return
  return normalized.effort ?? (useDefault ? row?.defaultEffort : undefined)
}

export function modelName(selection, catalog) {
  selection = splitSavedModel(selection, catalog.models)
  if (selection.customModel) return selection.model
  const id = selection.model ?? catalog.defaultModel
  if (!selection.model && catalog.defaultModelName) return catalog.defaultModelName
  const row = catalog.models.find(model => model.id === id)
  const option = row?.efforts.find(value => value.id === (selection.effort ?? row.defaultEffort))
  return option?.effectiveModel ?? option?.modelId ?? row?.effectiveModel ?? id
}

export function modelDisplayName(selection, catalog, actualId) {
  const { label, effortLabel } = catalogModelDisplay(selection, catalog, actualId)
  return [label, effortLabel].filter(Boolean).join(' · ') || undefined
}
