// Runtime avatar renderer for dsh-p5-bots:
// 1. Custom uploaded image (preview or /api/p5-bots/roster/avatar?id=...)
// 2. Theme portrait sprite (5x4 grid read at runtime from :root --p5-mod-agent-portraits, never bundled)
// 3. Neutral fallback when P5 theme is absent (dark ink + skewed frame + first char of member name)
import { portraitPosition, resolvePortraitIndex } from '../runtime/capabilities.js'

export function firstAvatarGlyph(name) {
  const clean = String(name ?? '').trim()
  if (!clean) return '·'
  return Array.from(clean)[0]
}

function themeImageValue(property) {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return ''
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(property).trim()
    return /url\(/i.test(raw) ? raw : ''
  } catch {
    return ''
  }
}

export function hasThemePortraits() {
  return Boolean(themeImageValue('--p5-mod-agent-portraits'))
}

function useThemeImageValue(React, property) {
  const { useEffect, useState } = React
  const [value, setValue] = useState(() => themeImageValue(property))
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const check = () => setValue(themeImageValue(property))
    check()
    if (typeof MutationObserver !== 'function') return undefined
    const observer = new MutationObserver(check)
    if (document.head) observer.observe(document.head, { childList: true, subtree: true, attributes: true })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [property])
  return value
}

export function useThemeImage(React, property) {
  return Boolean(useThemeImageValue(React, property))
}

export function jokerAvatarUrl(value) {
  return /^url\(["']?(\/plugins\/dsh-p5-theme\/assets\/cutin\.[a-f0-9]{12}\.webp)["']?\)$/u.exec(value)?.[1]
}

export function useJokerAvatar(React) {
  return jokerAvatarUrl(useThemeImageValue(React, '--p5-mod-cutin'))
}

export function renderJokerAvatar(h, src) {
  // The face is cropped out of the theme's wide cut-in banner by CSS (see .joker-avatar.has-face);
  // no <img>, so the picture can never grow beyond the fixed avatar box.
  return h('span', {
    className: src ? 'joker-avatar has-face' : 'joker-avatar', 'aria-hidden': true,
    ...(src ? { style: { '--joker-face': `url("${src}")` } } : {})
  }, 'J')
}

export function useThemePortraits(React) {
  return useThemeImage(React, '--p5-mod-agent-portraits')
}

export function renderMaskAvatar(h, {
  avatar,
  botId,
  name = '',
  portraitIndex,
  themePortraits,
  preview,
  size = 'md',
  selected = false,
  working = false,
  loadText = '',
  loadTitle = '',
  loadTipOpen = false,
  onLoadEnter = null,
  onLoadLeave = null
}) {
  const frameClass = [
    'mask-frame',
    size === 'xs' ? 'mask-frame-xs' : size === 'sm' ? 'mask-frame-sm' : size === 'lg' ? 'mask-frame-lg' : '',
    selected ? 'is-selected' : ''
  ].filter(Boolean).join(' ')

  const useTheme = typeof themePortraits === 'boolean' ? themePortraits : hasThemePortraits()
  const uploadSrc = preview || (avatar?.kind === 'upload'
    ? (avatar.url || ('/api/p5-bots/roster/avatar?id=' + encodeURIComponent(avatar.id)))
    : '')
  const glyph = firstAvatarGlyph(name)
  const resolvedIndex = resolvePortraitIndex({ id: botId, avatar, name }, undefined, portraitIndex)

  let inner
  if (uploadSrc) {
    inner = [
      h('span', { key: 'fb', className: 'p5-neutral-avatar p5-upload-fallback', 'aria-hidden': true }, glyph),
      h('img', {
        key: 'img',
        src: uploadSrc,
        alt: '',
        className: 'mask-upload-img',
        onError: (event) => { event.currentTarget.style.display = 'none' }
      })
    ]
  } else if (useTheme) {
    inner = h('span', {
      className: 'p5-portrait-sprite',
      'data-portrait-index': String(resolvedIndex),
      'aria-hidden': true,
      style: {
        backgroundImage: 'var(--p5-mod-agent-portraits)',
        backgroundSize: '500% 400%',
        backgroundRepeat: 'no-repeat',
        backgroundPosition: portraitPosition(resolvedIndex)
      }
    })
  } else {
    inner = h('span', {
      className: 'p5-neutral-avatar',
      'data-avatar-fallback': 'neutral',
      'aria-hidden': true
    }, glyph)
  }

  const frame = h('span', { className: frameClass }, inner)
  if (!working && !loadText) return frame
  const tip = loadTitle || loadText
  return h('span', {
    className: working ? 'mask-working-wrap' : 'p5-avatar-load-wrap',
    ...(tip ? { title: tip } : {}),
    ...(loadText && onLoadEnter ? { onMouseEnter: onLoadEnter, onFocus: onLoadEnter } : {}),
    ...(loadText && onLoadLeave ? { onMouseLeave: onLoadLeave, onBlur: onLoadLeave } : {}),
    ...(!working ? { style: { position: 'relative', display: 'inline-flex', alignItems: 'center' } } : {})
  },
  working && h('span', { className: 'mask-speedlines', 'aria-hidden': true }, h('i'), h('i'), h('i')),
  frame,
  loadText && h('span', {
    className: 'p5-avatar-load-badge',
    'data-bot-load-badge': botId ?? '',
    ...(tip ? { title: tip } : {}),
    style: {
      position: 'absolute',
      zIndex: 3,
      top: '-4px',
      right: '-4px',
      height: '14px',
      minWidth: '14px',
      padding: '0 4px',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      boxSizing: 'border-box',
      fontSize: '10px',
      fontWeight: 900,
      lineHeight: 1,
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
      background: '#f4efe2',
      color: '#18151c',
      border: '1px solid #18151c',
      transform: 'skewX(-8deg)'
    }
  }, loadText),
  loadText && loadTipOpen && tip && h('span', {
    role: 'tooltip',
    'data-bot-load-tooltip': botId ?? '',
    style: {
      position: 'absolute',
      zIndex: 20,
      top: 'calc(100% + 6px)',
      left: 0,
      padding: '4px 8px',
      fontSize: '11px',
      fontWeight: 700,
      lineHeight: 1.35,
      whiteSpace: 'nowrap',
      background: '#18151c',
      color: '#f4efe2',
      border: '1px solid #f4efe2',
      boxShadow: '3px 3px 0 #18151c',
      pointerEvents: 'none'
    }
  }, tip))
}
