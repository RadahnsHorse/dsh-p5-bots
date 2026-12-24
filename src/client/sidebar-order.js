/** Sidebar list order. Groups and members stay in separate lists. */

export const DRAG_THRESHOLD_PX = 4

export function applySidebarOrder(items, orderIds, idOf = item => item.id) {
  const list = Array.isArray(items) ? items : []
  const wanted = Array.isArray(orderIds) ? orderIds : []
  const byId = new Map()
  for (const item of list) {
    const id = idOf(item)
    if (id != null && id !== '' && !byId.has(id)) byId.set(id, item)
  }
  const seen = new Set()
  const ordered = []
  for (const id of wanted) {
    if (!byId.has(id) || seen.has(id)) continue
    seen.add(id)
    ordered.push(byId.get(id))
  }
  for (const item of list) {
    const id = idOf(item)
    if (seen.has(id)) continue
    seen.add(id)
    ordered.push(item)
  }
  return ordered
}

/** Insert movingId before beforeId. beforeId null means the end of this list. */
export function moveBefore(ids, movingId, beforeId) {
  const list = Array.isArray(ids) ? ids.slice() : []
  if (!list.includes(movingId) || beforeId === movingId) return list
  const rest = list.filter(id => id !== movingId)
  if (beforeId == null) {
    rest.push(movingId)
    return rest
  }
  const index = rest.indexOf(beforeId)
  if (index < 0) return list
  rest.splice(index, 0, movingId)
  return rest
}

/** A drag that starts in one list cannot land in the other. */
export function reorderSidebar(kind, targetKind, ids, movingId, beforeId) {
  if (kind !== targetKind) return null
  return moveBefore(ids, movingId, beforeId)
}

/** First row whose midpoint is below clientY. null means drop at the end. */
export function dropBeforeId(rows, clientY) {
  for (const row of rows ?? []) {
    const mid = (row.top + row.bottom) / 2
    if (clientY < mid) return row.id
  }
  return null
}

/** Order lists use these keys. The member rows live in the `dms` section. */
export function sidebarSectionName(kind) {
  if (kind === 'groups') return 'groups'
  if (kind === 'bots') return 'dms'
  return ''
}

export function createSidebarDragSession({ threshold = DRAG_THRESHOLD_PX } = {}) {
  let pointerId = null
  let originX = 0
  let originY = 0
  let active = false
  let inside = true
  let kind = null
  let id = null
  let beforeId = null

  const snapshot = () => ({
    tracking: pointerId != null,
    active,
    inside,
    kind,
    id,
    beforeId,
    allowsClick: !active,
    allowsContextMenu: !active
  })

  return {
    start(event, nextKind, nextId) {
      if (!event || event.button !== 0) return false
      pointerId = event.pointerId ?? 1
      originX = Number(event.clientX) || 0
      originY = Number(event.clientY) || 0
      active = false
      inside = true
      kind = nextKind
      id = nextId
      beforeId = null
      return true
    },
    move(event, measurement) {
      if (pointerId == null) return snapshot()
      if (event?.pointerId != null && event.pointerId !== pointerId) return snapshot()
      const dx = (Number(event?.clientX) || 0) - originX
      const dy = (Number(event?.clientY) || 0) - originY
      if (!active) {
        if (dx * dx + dy * dy <= threshold * threshold) return snapshot()
        active = true
      }
      if (measurement?.kind === kind) {
        if (measurement.inside === false) {
          inside = false
          beforeId = undefined
        } else if (Array.isArray(measurement.rows)) {
          inside = true
          beforeId = dropBeforeId(measurement.rows, Number(event?.clientY) || 0)
        }
      }
      return snapshot()
    },
    finish({ cancelled = false } = {}) {
      const result = snapshot()
      result.cancelled = cancelled
      result.save = result.active && result.inside && !cancelled
      result.open = result.tracking && !result.active && !cancelled
      pointerId = null
      active = false
      inside = true
      kind = null
      id = null
      beforeId = null
      return result
    },
    snapshot
  }
}
