/**
 * Clickable local-file chips for RichText: icon + short name, reveal on click,
 * context menu matching the @ mention popover look.
 */

import { isExecutablePath } from '../runtime/file-path.js'
import { botsJsonFetch } from './bots-store.js'
import { renderMarkdown } from './markdown.js'

const FILES_API = '/api/p5-bots/files'

function FileGlyph({ h, folder }) {
  if (folder) {
    return h('svg', {
      className: 'file-link-ico', viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true
    }, h('path', {
      fill: 'currentColor',
      d: 'M1.5 3.5A1.5 1.5 0 0 1 3 2h3.2c.4 0 .77.16 1.04.44L8.4 3.6c.1.1.24.15.38.15H13A1.5 1.5 0 0 1 14.5 5.25v6.25A1.5 1.5 0 0 1 13 13H3A1.5 1.5 0 0 1 1.5 11.5z'
    }))
  }
  return h('svg', {
    className: 'file-link-ico', viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true
  }, h('path', {
    fill: 'currentColor',
    d: 'M4 1.5A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8A1.5 1.5 0 0 0 13.5 13V5.2L9.8 1.5zm5 .7 3.3 3.3H9.5a.5.5 0 0 1-.5-.5z'
  }))
}

export function createFileLink(React) {
  const { createElement: h, useEffect, useRef, useState } = React

  return function FileLink({ path, label }) {
    const [meta, setMeta] = useState(null)
    const [menu, setMenu] = useState(null)
    const rootRef = useRef(null)
    const missing = meta && !meta.exists
    const folder = Boolean(meta?.isDirectory)
    const canOpen = meta ? meta.canOpen : !isExecutablePath(path)
    const title = missing ? '文件不存在' : path

    useEffect(() => {
      let alive = true
      botsJsonFetch(FILES_API + '/stat', { path }).then((data) => {
        if (alive) setMeta(data)
      }).catch(() => {
        if (alive) setMeta({ path, exists: false, isDirectory: false, canOpen: false })
      })
      return () => { alive = false }
    }, [path])

    useEffect(() => {
      if (!menu) return
      const dismiss = (event) => {
        if (!rootRef.current?.contains(event.target)) setMenu(null)
      }
      const onKey = (event) => { if (event.key === 'Escape') setMenu(null) }
      document.addEventListener('pointerdown', dismiss)
      document.addEventListener('keydown', onKey)
      return () => {
        document.removeEventListener('pointerdown', dismiss)
        document.removeEventListener('keydown', onKey)
      }
    }, [menu])

    async function reveal() {
      if (missing) return
      try { await botsJsonFetch(FILES_API + '/reveal', { path }) }
      catch (error) { console.warn('reveal failed', error) }
      setMenu(null)
    }

    async function openDefault() {
      if (missing || !canOpen) return
      try { await botsJsonFetch(FILES_API + '/open', { path }) }
      catch (error) { console.warn('open failed', error) }
      setMenu(null)
    }

    async function copyPath() {
      try {
        await navigator.clipboard.writeText(path)
      } catch {
        const area = document.createElement('textarea')
        area.value = path
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      setMenu(null)
    }

    return h('span', {
      className: ['file-link', missing ? 'is-missing' : '', folder ? 'is-folder' : ''].filter(Boolean).join(' '),
      ref: rootRef,
      title,
      onClick: (event) => {
        event.preventDefault()
        event.stopPropagation()
        void reveal()
      },
      onContextMenu: (event) => {
        event.preventDefault()
        event.stopPropagation()
        const rect = rootRef.current?.getBoundingClientRect()
        setMenu({
          x: event.clientX - (rect?.left ?? 0),
          y: event.clientY - (rect?.top ?? 0)
        })
      }
    },
    h(FileGlyph, { h, folder }),
    h('span', { className: 'file-link-name' }, label || path),
    menu && h('div', {
      className: 'file-link-menu mention-popover',
      role: 'menu',
      style: { left: Math.max(0, menu.x), top: Math.max(18, menu.y) },
      onClick: (event) => event.stopPropagation()
    },
    h('div', { className: 'mention-pop-head' }, path),
    h('div', { className: 'mention-list' },
      h('button', {
        type: 'button', className: 'mention-option', role: 'menuitem',
        disabled: missing, onClick: () => void reveal()
      }, h('span', { className: 'mention-opt-name' }, '在文件夹中显示')),
      canOpen && h('button', {
        type: 'button', className: 'mention-option', role: 'menuitem',
        disabled: missing, onClick: () => void openDefault()
      }, h('span', { className: 'mention-opt-name' }, '用默认应用打开')),
      h('button', {
        type: 'button', className: 'mention-option', role: 'menuitem',
        onClick: () => void copyPath()
      }, h('span', { className: 'mention-opt-name' }, '复制路径'))
    )))
  }
}

export function createRichText(React) {
  const { createElement: h } = React
  const FileLink = createFileLink(React)

  return function RichText({ text, memberNames, skillTokens = [], streaming = false, tokenizeLine }) {
    return renderMarkdown(text, { h, FileLink, memberNames, skillTokens, streaming, tokenizeLine })
  }
}
