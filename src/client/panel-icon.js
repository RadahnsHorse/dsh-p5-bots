/**
 * Sidebar panel-list icon for the 怪盗团 entry: an original calling-card
 * (tilted red card, cut-paper corners, ivory rim, black burst). Drawn inline,
 * fixed colours (the plugin palette), no external art, no text.
 */

export const PANEL_ICON_COLORS = Object.freeze({
  card: '#d91e26',
  ink: '#18151c',
  rim: '#f4efe2'
})

export const PANEL_ICON_VIEWBOX = '0 0 24 24'
export const PANEL_ICON_DEFAULT_SIZE = 16
/** Card outline before the tilt: uneven chamfers on every corner. */
export const PANEL_ICON_CARD_POINTS = '6,3.5 16.5,3 19,5.6 18.2,12 19.2,20 8,21 5,18.4 5.6,11'
/** Black burst, six uneven tips around the card centre. */
export const PANEL_ICON_BURST_POINTS = '12,6.6 13.3,9.8 16,9.7 14.3,12 16.8,14.8 13.3,14.3 12,16.8 10.9,13.9 7.5,14.6 9.5,12 7.9,9.6 10.8,9.9'
/** Tilt to the left, around the icon centre. */
export const PANEL_ICON_TILT = 'rotate(-10 12 12)'

function resolveSize(size) {
  const n = Number(size)
  return Number.isFinite(n) && n > 0 ? n : PANEL_ICON_DEFAULT_SIZE
}

export function createPanelIcon(React) {
  const { createElement: e } = React
  const { card, ink, rim } = PANEL_ICON_COLORS
  return function PanelIcon(props) {
    const size = resolveSize(props && props.size)
    return e('svg', {
      'data-p5-panel-icon': 'calling-card',
      viewBox: PANEL_ICON_VIEWBOX,
      width: size,
      height: size,
      fill: 'none',
      'aria-hidden': 'true',
      focusable: 'false'
    },
    e('g', { transform: PANEL_ICON_TILT, strokeLinejoin: 'round' },
      e('polygon', { points: PANEL_ICON_CARD_POINTS, fill: rim, stroke: rim, strokeWidth: 3.2 }),
      e('polygon', { points: PANEL_ICON_CARD_POINTS, fill: card, stroke: ink, strokeWidth: 1.3 }),
      e('polygon', { points: PANEL_ICON_BURST_POINTS, fill: ink })))
  }
}
