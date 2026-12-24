/**
 * Unified pointer-capture resizable splitter kit for dsh-p5-bots 0.1.7.
 * Pure calculation/storage helpers are exported directly for Node unit tests.
 */

export function clampResizeValue(value, min, max) {
  const lo = Number.isFinite(min) ? min : 0
  const hi = Number.isFinite(max) ? Math.max(lo, max) : Math.max(lo, value)
  const num = Number(value)
  if (!Number.isFinite(num)) return lo
  return Math.round(Math.min(hi, Math.max(lo, num)))
}

export function readStoredSize(storageKey, fallback, min, max, storage) {
  if (!storageKey) return fallback
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return fallback
  try {
    const raw = store.getItem(storageKey)
    if (raw == null || raw === '') return fallback
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return fallback
    return clampResizeValue(parsed, min, max)
  } catch {
    return fallback
  }
}

export function writeStoredSize(storageKey, value, storage) {
  if (!storageKey) return
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return
  try {
    if (value == null) store.removeItem(storageKey)
    else store.setItem(storageKey, String(Math.round(value)))
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function clearStoredSize(storageKey, storage) {
  writeStoredSize(storageKey, null, storage)
}

export function computeResizedValue({ startPos, currentPos, startSize, invert = false, min, max }) {
  const delta = (currentPos - startPos) * (invert ? -1 : 1)
  return clampResizeValue(startSize + delta, min, max)
}

export function createResizeKit(React) {
  const { createElement: h, useCallback, useEffect, useRef, useState } = React

  function useResizableSize({ storageKey, defaultSize, min, max, allowNull = false }) {
    const [size, setSizeState] = useState(() => {
      if (allowNull) {
        const stored = readStoredSize(storageKey, null, min, max)
        return stored === null ? null : clampResizeValue(stored, min, max)
      }
      return readStoredSize(storageKey, defaultSize, min, max)
    })

    const setSize = useCallback((next) => {
      if (next == null && allowNull) {
        setSizeState(null)
        clearStoredSize(storageKey)
        return
      }
      const clamped = clampResizeValue(next, min, max)
      setSizeState(clamped)
      writeStoredSize(storageKey, clamped)
    }, [storageKey, min, max, allowNull])

    const resetSize = useCallback(() => {
      if (allowNull) {
        setSizeState(null)
        clearStoredSize(storageKey)
      } else {
        const reset = clampResizeValue(defaultSize, min, max)
        setSizeState(reset)
        clearStoredSize(storageKey)
      }
    }, [storageKey, defaultSize, min, max, allowNull])

    return [size, setSize, resetSize]
  }

  function ResizeHandle({
    axis = 'horizontal',
    size,
    getStartSize,
    onChange,
    onReset,
    min = 80,
    max = 800,
    getMax,
    invert = false,
    label = '拖动调整面板大小',
    handleId,
    className = ''
  }) {
    const [dragging, setDragging] = useState(false)
    const dragRef = useRef(null)
    const rafRef = useRef(0)
    const latestPosRef = useRef(0)

    const resolveMax = useCallback(() => {
      const dynamicMax = typeof getMax === 'function' ? getMax() : max
      return Number.isFinite(dynamicMax) ? Math.max(min, dynamicMax) : max
    }, [getMax, max, min])

    const stopDrag = useCallback(() => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      dragRef.current = null
      setDragging(false)
      if (typeof document !== 'undefined') {
        document.documentElement.removeAttribute('data-p5-resizing')
      }
    }, [])

    useEffect(() => () => {
      if (dragRef.current) stopDrag()
    }, [stopDrag])

    const onPointerDown = (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      const startPos = axis === 'horizontal' ? event.clientX : event.clientY
      const measured = typeof getStartSize === 'function' ? getStartSize() : size
      const startSize = Number.isFinite(measured) ? measured : min
      dragRef.current = {
        pointerId: event.pointerId,
        startPos,
        startSize
      }
      latestPosRef.current = startPos
      setDragging(true)
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-p5-resizing', axis === 'horizontal' ? 'col' : 'row')
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Ignore in environments without pointer capture support.
      }
    }

    const onPointerMove = (event) => {
      if (!dragRef.current) return
      latestPosRef.current = axis === 'horizontal' ? event.clientX : event.clientY
      if (rafRef.current) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        const state = dragRef.current
        if (!state) return
        const next = computeResizedValue({
          startPos: state.startPos,
          currentPos: latestPosRef.current,
          startSize: state.startSize,
          invert,
          min,
          max: resolveMax()
        })
        onChange(next)
      })
    }

    const onPointerUp = (event) => {
      if (!dragRef.current) return
      const state = dragRef.current
      const endPos = axis === 'horizontal' ? event.clientX : event.clientY
      const next = computeResizedValue({
        startPos: state.startPos,
        currentPos: endPos,
        startSize: state.startSize,
        invert,
        min,
        max: resolveMax()
      })
      try {
        if (event.currentTarget.hasPointerCapture?.(state.pointerId)) {
          event.currentTarget.releasePointerCapture(state.pointerId)
        }
      } catch {
        // Ignore release errors.
      }
      stopDrag()
      onChange(next)
    }

    const onKeyDown = (event) => {
      const current = Number.isFinite(size) ? size : (typeof getStartSize === 'function' ? getStartSize() : min)
      const step = event.shiftKey ? 40 : 16
      const effMax = resolveMax()
      if (event.key === 'Home') {
        event.preventDefault()
        onReset?.()
        return
      }
      if (axis === 'horizontal') {
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          onChange(clampResizeValue(current + (invert ? step : -step), min, effMax))
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          onChange(clampResizeValue(current + (invert ? -step : step), min, effMax))
        }
      } else {
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          onChange(clampResizeValue(current + (invert ? step : -step), min, effMax))
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          onChange(clampResizeValue(current + (invert ? -step : step), min, effMax))
        }
      }
    }

    const isHoriz = axis === 'horizontal'
    const classes = [
      'p5-resize-handle',
      isHoriz ? 'is-col' : 'is-row',
      dragging ? 'is-dragging' : '',
      className
    ].filter(Boolean).join(' ')

    return h('div', {
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': isHoriz ? 'vertical' : 'horizontal',
      'aria-label': label,
      'aria-valuemin': min,
      'aria-valuemax': resolveMax(),
      'aria-valuenow': Number.isFinite(size) ? Math.round(size) : undefined,
      'data-resize-handle': handleId,
      title: `${label}（双击复位）`,
      className: classes,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: stopDrag,
      onDoubleClick: (event) => {
        event.preventDefault()
        onReset?.()
      },
      onKeyDown
    }, h('span', { className: 'p5-resize-grip', 'aria-hidden': true }))
  }

  return { useResizableSize, ResizeHandle }
}
