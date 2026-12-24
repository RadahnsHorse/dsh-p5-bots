// Shared by group chats and DMs. DSH 0.2.2-rc.5 uses a 24px margin plus one pixel of scroll tolerance.
const chatTailTolerance = 25

function bindChatScroll(viewport, content, onAway) {
  let following = true
  let lastTop = viewport.scrollTop
  let smoothTarget = null
  let anchor
  let highlight
  let highlightTimer
  const floor = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight)
  const nearTail = () => floor() - viewport.scrollTop <= chatTailTolerance

  function report() {
    viewport.toggleAttribute('data-follow-tail', following)
    onAway(!following && !nearTail())
  }

  function position(top) {
    viewport.scrollTo({ top, behavior: 'instant' })
    lastTop = viewport.scrollTop
  }

  function scroll() {
    if (smoothTarget !== null) return
    const top = viewport.scrollTop
    if (Math.abs(top - lastTop) > 0.5) following = nearTail()
    lastTop = top
    report()
  }

  function settle() {
    if (smoothTarget === null) return
    following = viewport.scrollTop >= Math.min(smoothTarget, floor()) - chatTailTolerance
    smoothTarget = null
    if (following) position(floor())
    else lastTop = viewport.scrollTop
    report()
  }

  function resized() {
    if (!viewport.clientHeight) return
    if (following && smoothTarget === null) position(floor())
    report()
  }

  function clearHighlight() {
    clearTimeout(highlightTimer)
    highlight?.removeAttribute('data-scroll-highlight')
    highlight = undefined
  }

  const observer = new ResizeObserver(resized)
  observer.observe(viewport)
  observer.observe(content)
  viewport.addEventListener('scroll', scroll, { passive: true })
  viewport.addEventListener('scrollend', settle)
  report()
  resized()

  return {
    beforePrepend() {
      if (following || anchor) return
      const y = viewport.getBoundingClientRect().top
      for (const row of content.children) {
        if (row.classList.contains('load-more-row')) continue
        const box = row.getBoundingClientRect()
        if (box.bottom <= y) continue
        anchor = { row, offset: box.top - y }
        break
      }
    },
    restorePrepend() {
      if (!anchor) return
      if (!following && content.contains(anchor.row)) {
        // Measure after browser scroll anchoring, so any native adjustment is counted exactly once.
        const offset = anchor.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
        position(viewport.scrollTop + offset - anchor.offset)
      }
      anchor = undefined
      report()
    },
    reveal(turn, marker) {
      const row = (turn && content.querySelector(turn)) ?? content.querySelector(marker)?.closest('.task-chat-event')
      if (!row) return
      const box = row.getBoundingClientRect()
      const y = viewport.getBoundingClientRect().top
      smoothTarget = null
      following = false
      position(viewport.scrollTop + box.top - y - (viewport.clientHeight - box.height) / 2)
      clearHighlight()
      highlight = row
      row.setAttribute('data-scroll-highlight', '')
      highlightTimer = setTimeout(clearHighlight, 1400)
      report()
    },
    latest() {
      clearHighlight()
      following = true
      if (nearTail() || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        smoothTarget = null
        position(floor())
      } else {
        smoothTarget = floor()
        viewport.scrollTo({ top: smoothTarget, behavior: 'smooth' })
      }
      report()
    },
    dispose() {
      observer.disconnect()
      viewport.removeEventListener('scroll', scroll)
      viewport.removeEventListener('scrollend', settle)
      clearHighlight()
      viewport.removeAttribute('data-follow-tail')
    }
  }
}

export function createChatScroll(React) {
  const { useLayoutEffect, useRef, useState } = React
  return function useChatScroll(chatKey) {
    const viewportRef = useRef(null)
    const contentRef = useRef(null)
    const scroll = useRef(null)
    const [away, setAway] = useState(false)
    const [target, setTarget] = useState(null)

    useLayoutEffect(() => {
      if (!chatKey || !viewportRef.current || !contentRef.current) return
      const controller = bindChatScroll(viewportRef.current, contentRef.current, setAway)
      scroll.current = controller
      return () => {
        scroll.current = null
        controller.dispose()
      }
    }, [chatKey])

    useLayoutEffect(() => {
      scroll.current?.restorePrepend()
    })
    useLayoutEffect(() => {
      if (target && scroll.current === target.controller) target.controller.reveal(target.turn, target.marker)
    }, [target])

    return { viewportRef, contentRef, scroll, away, setTarget }
  }
}

export function renderReturnToLatest(h, { themed, onClick }) {
  return h('div', { className: 'chat-to-latest-slot' },
    h('button', { type: 'button', className: 'chat-to-latest', 'aria-label': '回到底部',
      'data-theme-arrow': themed || undefined, onClick },
    // Same chevron geometry and size as the one DSH draws in its own control, so the fallback matches.
    h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true },
      h('path', { d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1 }))))
}
