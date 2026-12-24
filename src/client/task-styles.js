export const TASK_CSS = `
[data-p5-bots] .chat-layout { position: relative; }
[data-p5-bots] .task-pane {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  color: var(--text-primary);
  background: var(--ink-0);
  border-left: 1px solid var(--line-strong);
  font-size: 13px;
}
[data-p5-bots] .is-right-collapsed .task-pane,
[data-p5-bots] .compact-task-toggle,
[data-p5-bots] .task-mobile-close { display: none; }
[data-p5-bots] .task-pane .mask-frame { box-shadow: 2px 2px 0 var(--ink-deep); }
[data-p5-bots] .task-pane-tab {
  min-height: 38px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--line-subtle);
}
[data-p5-bots] .task-pane-tab > :first-child { margin-right: auto; }
[data-p5-bots] .task-home-tab {
  padding: 4px 9px;
  border: 1px solid var(--line-strong);
  transform: skewX(var(--skew));
  font-weight: 800;
}
[data-p5-bots] .task-button {
  background: transparent;
  border: 1px solid transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  padding: 3px 6px;
  white-space: nowrap;
}
[data-p5-bots] .task-button:hover:not(:disabled) { border-color: var(--line-strong); background: var(--ink-2); }
[data-p5-bots] .task-button:disabled { opacity: .55; cursor: default; }
[data-p5-bots] .task-button:focus-visible,
[data-p5-bots] .task-option:focus-visible,
[data-p5-bots] .task-avatar-stack:focus-visible,
[data-p5-bots] .task-row:focus-visible { outline: 2px solid var(--gold); outline-offset: -2px; }
[data-p5-bots] .task-group-card {
  position: relative;
  padding: 12px;
  display: flex;
  align-items: center;
  gap: 9px;
}
[data-p5-bots] .task-avatar-stack {
  flex: none;
  display: flex;
  align-items: center;
  color: var(--ivory);
  background: none;
  border: 0;
  cursor: pointer;
  padding: 2px;
}
[data-p5-bots] .task-avatar-stack > span { position: relative; display: inline-flex; }
[data-p5-bots] .task-avatar-stack > span + span { margin-left: -8px; }
[data-p5-bots] .task-avatar-stack > strong { align-self: flex-end; margin-left: 3px; font-size: 11px; }
[data-p5-bots] .task-run-mark {
  position: absolute;
  z-index: 1;
  bottom: -2px;
  left: 2px;
  width: 9px;
  height: 7px;
  transform: skewX(var(--skew));
  border: 1px solid var(--ivory);
  background: repeating-linear-gradient(122deg, var(--ivory) 0 2px, var(--ink-0) 2px 4px);
}
[data-p5-bots] .task-group-copy { flex: 1; min-width: 0; }
[data-p5-bots] .task-group-label { display: flex; gap: 3px; align-items: center; }
[data-p5-bots] .task-group-label > strong {
  min-width: 0;
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[data-p5-bots] .task-group-label > button { padding-inline: 3px; color: var(--text-muted); }
[data-p5-bots] .task-group-summary { color: var(--ivory); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
[data-p5-bots] .task-scroll { min-height: 0; overflow: auto; overscroll-behavior: contain; }
[data-p5-bots] .task-home-scroll { padding: 0 12px 12px; flex: 1; }
[data-p5-bots] .task-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
  color: var(--text-muted);
  font-size: 12px;
}
[data-p5-bots] .task-list-head button { color: var(--ivory); font-size: 16px; }
[data-p5-bots] .task-section { margin-bottom: 6px; }
[data-p5-bots] .task-section h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  margin: 4px 0;
  font-weight: 700;
}
[data-p5-bots] .task-section h3 small { color: var(--text-muted); font-weight: 500; }
[data-p5-bots] .task-section[data-task-section="needs-you"] h3 {
  width: fit-content;
  color: var(--white);
  background: var(--crimson);
  padding-inline: 7px;
  transform: skewX(var(--skew));
}
[data-p5-bots] .task-section[data-task-section="needs-you"] h3 small { color: var(--white); }
[data-p5-bots] .task-row {
  display: block;
  width: 100%;
  min-width: 0;
  background: transparent;
  color: var(--text-primary);
  border: 1px solid transparent;
  padding: 4px 6px;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
[data-p5-bots] .task-row:hover { background: var(--ink-2); border-color: var(--line-strong); }
[data-p5-bots] .task-row + .task-row { margin-top: 2px; }
[data-p5-bots] .task-row[data-task-status="needs-you"] {
  border-color: var(--crimson-bright);
  border-left-width: 3px;
  background: var(--ink-2);
}
[data-p5-bots] .task-row-main { display: flex; align-items: center; gap: 6px; min-width: 0; }
[data-p5-bots] .task-row-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
[data-p5-bots] .task-number,
[data-p5-bots] .task-muted { color: var(--text-muted); font-size: 11px; }
[data-p5-bots] .task-time {
  flex: none;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.35;
  text-decoration: none;
}
[data-p5-bots] .task-row-progress {
  display: block;
  padding: 2px 0 0 57px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-muted);
}
[data-p5-bots] .task-row[data-task-status="needs-you"] .task-row-progress { color: var(--ivory); }
[data-p5-bots] .task-row[data-task-status="done"] .task-row-title,
[data-p5-bots] .task-row[data-task-status="cancelled"] .task-row-title { font-weight: 500; color: var(--text-secondary); }
[data-p5-bots] .task-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 1px solid currentColor;
  transform: skewX(var(--skew));
  color: var(--text-muted);
  font-weight: 900;
  font-size: 11px;
}
[data-p5-bots] .task-icon[data-task-icon="needs-you"] { color: var(--white); background: var(--crimson); }
[data-p5-bots] .task-icon[data-task-icon="in-progress"],
[data-p5-bots] .task-icon[data-task-icon="approval"] { color: var(--gold); }
[data-p5-bots] .task-icon[data-task-icon="done"] { color: var(--ivory); }
[data-p5-bots] .task-popover {
  position: absolute;
  z-index: 12;
  top: 90px;
  left: 8px;
  right: 8px;
  max-height: calc(100% - 105px);
  overflow: auto;
  background: var(--ink-1);
  border: 1px solid var(--line-strong);
  box-shadow: 4px 4px 0 var(--ink-deep);
  padding: 4px 6px;
}
[data-p5-bots] .task-group-menu { left: auto; display: grid; top: 79px; }
[data-p5-bots] .task-member-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto auto auto;
  gap: 6px;
  align-items: center;
  padding: 5px 4px;
  border-bottom: 1px solid var(--line-subtle);
}
[data-p5-bots] .task-member-info { display: grid; min-width: 0; gap: 2px; }
[data-p5-bots] .task-member-info .p5-model-tag { max-width: 100%; overflow: hidden; justify-self: start; }
[data-p5-bots] .task-member-state { color: var(--text-secondary); white-space: nowrap; font-size: 11px; }
[data-p5-bots] .task-member-row > button { padding-inline: 2px; font-size: 11px; }
[data-p5-bots] .task-form { display: grid; gap: 6px; padding: 10px; border: 1px solid var(--line-strong); background: var(--ink-1); }
[data-p5-bots] .task-form label { display: grid; gap: 3px; color: var(--text-secondary); font-size: 12px; }
[data-p5-bots] .task-form :is(input, textarea, select),
[data-p5-bots] :is(.task-detail-footer, .task-answer-form) :is(input, select),
[data-p5-bots] .task-filter {
  width: 100%;
  min-width: 0;
  font: inherit;
  color: var(--ivory);
  padding: 4px 6px;
  background: var(--ink-0);
  border: 1px solid var(--line-strong);
}
[data-p5-bots] .task-filter { margin-bottom: 6px; }
[data-p5-bots] .task-actions, [data-p5-bots] .task-answer-form {
  display: flex;
  align-items: center;
  gap: 6px;
}
[data-p5-bots] .task-actions { justify-content: flex-end; }
[data-p5-bots] .task-button.task-primary { background: var(--ivory); color: var(--ink-0); transform: skewX(var(--skew)); }
[data-p5-bots] .task-button.task-primary:hover:not(:disabled) { background: var(--white); }
[data-p5-bots] .task-detail { display: flex; flex-direction: column; min-height: 0; flex: 1; animation: p5-task-detail-in 145ms ease-out; }
@keyframes p5-task-detail-in { from { transform: translateX(9px); opacity: .65; } to { transform: translateX(0); opacity: 1; } }
[data-p5-bots] .task-detail-scroll { flex: 1; padding: 10px 12px; }
[data-p5-bots] .task-detail h2 { font-size: 16px; line-height: 1.3; margin: 0 0 8px; overflow-wrap: anywhere; }
[data-p5-bots] .task-detail-meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
[data-p5-bots] .task-status { display: inline-flex; gap: 4px; align-items: center; font-size: 12px; }
[data-p5-bots] .task-description { margin: 8px 0; }
[data-p5-bots] .task-description dt { color: var(--text-muted); font-size: 11px; }
[data-p5-bots] .task-description dd { margin: 2px 0 7px; overflow-wrap: anywhere; white-space: pre-wrap; }
[data-p5-bots] .task-question { background: var(--ink-2); border: 2px solid var(--crimson-bright); padding: 8px; margin: 10px 0; }
[data-p5-bots] .task-question p { margin: 4px 0 8px; font-weight: 800; overflow-wrap: anywhere; }
[data-p5-bots] .task-option {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 5px;
  width: 100%;
  text-align: left;
  background: var(--ink-1);
  border: 1px solid var(--line-strong);
  color: var(--ivory);
  font: inherit;
  padding: 4px 6px;
  cursor: pointer;
}
[data-p5-bots] .task-option > span { background: var(--ivory); color: var(--ink-0); transform: skewX(var(--skew)); padding: 0 5px; font-weight: 800; }
[data-p5-bots] .task-button.task-answer { background: var(--crimson); color: var(--white); transform: skewX(var(--skew)); }
[data-p5-bots] .task-button.task-answer:hover:not(:disabled) { background: var(--crimson-bright); }
[data-p5-bots] .task-history { list-style: none; padding: 0; margin: 5px 0 10px; }
[data-p5-bots] .task-history li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 6px;
  align-items: start;
  padding: 5px 0;
  border-bottom: 1px solid var(--line-subtle);
  color: var(--text-secondary);
  font-size: 12px;
}
[data-p5-bots] .task-history li p { margin: 2px 0 0; overflow-wrap: anywhere; white-space: pre-wrap; }
[data-p5-bots] .task-event-actions { display: grid; justify-items: end; gap: 2px; font-size: 11px; line-height: 1.35; }
[data-p5-bots] .task-event-actions .task-text-link { color: var(--text-secondary); }
[data-p5-bots] .task-problem { color: var(--text-primary); border: 1px solid var(--line-strong); padding: 4px 6px; overflow-wrap: anywhere; }
[data-p5-bots] .task-detail-footer {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  padding: 7px 8px;
  border-top: 1px solid var(--line-strong);
  flex-wrap: wrap;
}
[data-p5-bots] .task-detail-footer select { width: auto; font-size: 12px; }
[data-p5-bots] .task-detail-footer .task-button { font-size: 12px; }
[data-p5-bots] :is(.task-chat-event, .task-follow-up, .task-context-divider) {
  color: var(--text-muted);
  text-align: center;
  font-size: 12px;
}
[data-p5-bots] .task-chat-event { line-height: 1.4; overflow-wrap: anywhere; }
[data-p5-bots] .task-chat-icon { margin-inline-end: 6px; font-weight: 800; }
[data-p5-bots] .task-text-link {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
  text-underline-offset: 2px;
}
[data-p5-bots] .task-pane .task-text-link:hover,
[data-p5-bots] .task-chat-event .task-text-link:hover { color: var(--ivory); }
[data-p5-bots] .task-text-link:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
[data-p5-bots] .task-context-divider { display: flex; align-items: center; gap: 12px; }
[data-p5-bots] .task-context-divider::before,
[data-p5-bots] .task-context-divider::after { content: ''; flex: 1; border-top: 1px solid var(--line-strong); }
[data-p5-bots] .task-worked { color: var(--text-muted); border-bottom: 1px solid var(--line-subtle); }
[data-p5-bots] .task-worked > button {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  color: inherit;
  padding: 2px 0;
  font: inherit;
  font-size: 12px;
  background: transparent;
  border: 0;
  cursor: pointer;
}
[data-p5-bots] .task-worked strong { color: var(--ivory); }
[data-p5-bots] .task-runtime-warning {
  border: 1px solid var(--line-strong);
  border-left: 3px solid var(--text-muted);
  color: var(--text-secondary);
  padding: 5px 8px;
  font-size: 12px;
}
[data-p5-bots] .task-runtime-warning summary { list-style: none; cursor: pointer; }
[data-p5-bots] .task-runtime-warning summary .task-muted { float: right; }
[data-p5-bots] .task-runtime-warning p { margin: 3px 0 1px; overflow-wrap: anywhere; }
[data-p5-bots] .is-group .stream-content { gap: 11px; }
[data-p5-bots] .is-group .turn-card:not(.is-error):not(.is-queued):not(.is-streaming) {
  background: transparent;
  border-color: transparent;
  padding-block: 4px;
}
[data-p5-bots] .is-group .approval-btns .p5-btn-primary {
  background: var(--ivory);
  color: var(--ink-0);
  border-color: var(--ivory);
}
[data-p5-bots] .approval-dock[data-approval-focused="true"] { outline: 1px solid var(--gold); outline-offset: 1px; }
@container (max-width: 760px) {
  [data-p5-bots] .chat-layout.is-right-collapsed { grid-template-columns: minmax(0, 1fr); }
  [data-p5-bots] .task-pane { display: none; }
  [data-p5-bots] .compact-task-toggle,
  [data-p5-bots] .task-mobile-close { display: inline-flex; }
  [data-p5-bots] .is-task-drawer .task-pane {
    display: flex;
    position: absolute;
    inset: 0 0 0 auto;
    width: min(100%, 390px);
    z-index: 15;
    box-shadow: -4px 0 0 var(--ink-deep);
  }
}

/* 0.2.14 怪盗预告信任务卡：列表只显示标题；详情页标题与「任务 #数字」共用同一套剪报字块。 */
/* KoreanKRSM 的 cmap 映射了 4,620 个汉字，但这些字形全是空的（实测 18,018 个映射里 13,445 个空字形），
   不限制范围就会把汉字渲染成空白方框、也堵住回退。这里只放行它真正有墨迹的区段，
   汉字与其它字符回退到微软雅黑/思源黑体粗体。 */
@font-face {
  font-family: 'P5CallingCard';
  src: url('/api/p5-bots/chat/calling-card-asset?name=KoreanKRSM.ttf') format('truetype');
  font-display: swap;
  unicode-range: U+0021-007E, U+00B7, U+2010, U+2014, U+2018-2019, U+201B-201D, U+2025-2026,
    U+2190-2199, U+3001-3003, U+3008-3019, U+301E-3020, U+3036, U+FF01-FF5D;
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) {
  --cc-veil: rgba(16, 13, 20, 0);
  --cc-filter: none;
}
[data-p5-bots] .task-row.task-cc {
  position: relative;
  display: block;
  width: calc(100% - 10px);
  min-width: 0;
  margin: 6px 5px 9px;
  padding: 7px 9px 10px;
  overflow: hidden;
  isolation: isolate;
  text-align: left;
  font: inherit;
  color: var(--ivory);
  background: var(--ink-deep);
  border: 2px solid #d9d1c2;
  box-shadow: 3px 3px 0 #09070c;
  transition: transform var(--dur-fast) var(--ease-snap), border-color var(--dur-fast) var(--ease-snap),
    box-shadow var(--dur-fast) var(--ease-snap);
}
[data-p5-bots] .task-detail h2.task-detail-cc {
  position: relative;
  display: block;
  margin: 0 0 10px;
  padding: 9px 11px 11px;
  overflow: hidden;
  isolation: isolate;
  text-align: left;
  font-size: 13px;
  color: var(--ivory);
  background: var(--ink-deep);
  border: 2px solid #d9d1c2;
  box-shadow: 3px 3px 0 #09070c;
}
[data-p5-bots] .task-row.task-cc[data-cc-tilt="a"] { transform: rotate(-0.65deg); }
[data-p5-bots] .task-row.task-cc[data-cc-tilt="b"] { transform: rotate(0.55deg); }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="needs-you"] {
  --cc-filter: brightness(1) contrast(1.05);
  border: 2px solid var(--crimson-bright);
  box-shadow: inset 0 0 0 2px var(--ivory), 3px 3px 0 #09070c;
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="in-progress"] {
  --cc-veil: rgba(16, 13, 20, .28);
  --cc-filter: brightness(.62) saturate(.84);
}
[data-p5-bots] .task-row.task-cc[data-task-status="in-progress"]:hover { --cc-filter: brightness(.82) saturate(.9); }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="waiting"] {
  --cc-veil: rgba(16, 13, 20, .34);
  --cc-filter: brightness(.36) saturate(.42);
  border: 1.5px solid #5e526d;
  box-shadow: 2px 2px 0 #09070c;
}
[data-p5-bots] .task-row.task-cc:not(.task-cc-closed):hover {
  transform: rotate(0deg) translate(-1px, -1px);
  border-color: var(--gold);
  box-shadow: 4px 4px 0 #09070c;
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-bg {
  position: absolute;
  inset: 0;
  z-index: 0;
  background-image:
    linear-gradient(var(--cc-veil), var(--cc-veil)),
    url('/api/p5-bots/chat/calling-card-asset?name=base.png'),
    repeating-radial-gradient(circle at 50% 50%, #d91e26 0 14px, #100d14 14px 28px);
  background-size: cover, cover, auto;
  background-position: center;
  background-repeat: no-repeat;
  filter: var(--cc-filter);
  pointer-events: none;
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-logo {
  position: absolute;
  right: 3px;
  bottom: 2px;
  z-index: 1;
  height: 44px;
  aspect-ratio: 250 / 291;
  background: url('/api/p5-bots/chat/calling-card-asset?name=logo.png') center / contain no-repeat;
  opacity: .92;
  pointer-events: none;
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="in-progress"] .task-cc-logo { height: 40px; opacity: .68; }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="waiting"] .task-cc-logo { height: 34px; opacity: .34; filter: grayscale(.45); }
[data-p5-bots] h2.task-detail-cc[data-task-status] .task-cc-logo { height: 36px; right: 4px; bottom: 3px; }
[data-p5-bots] h2.task-detail-cc[data-task-status="in-progress"] .task-cc-logo { opacity: .68; }
[data-p5-bots] h2.task-detail-cc[data-task-status="waiting"] .task-cc-logo { opacity: .34; filter: grayscale(.45); }
[data-p5-bots] .task-row.task-cc .task-cc-top {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
}
[data-p5-bots] .task-row.task-cc .task-cc-top .task-time { margin-left: auto; }
[data-p5-bots] .task-row.task-cc .task-cc-top :is(.task-number, .task-time) {
  padding: 1px 5px;
  background: rgba(14, 11, 18, .9);
  color: var(--ivory);
  transform: skewX(var(--skew));
}
[data-p5-bots] .task-row.task-cc .task-cc-top .task-number { font-family: var(--font-mono); font-weight: 800; }
[data-p5-bots] .task-row.task-cc .task-cc-top .task-icon { background: rgba(14, 11, 18, .9); }
[data-p5-bots] .task-row.task-cc .task-cc-top .task-icon[data-task-icon="needs-you"] { background: var(--crimson); }
[data-p5-bots] .task-row.task-cc .task-cc-flag {
  padding: 1px 6px;
  background: var(--crimson-bright);
  color: var(--white);
  font-size: 11px;
  font-weight: 900;
  transform: skewX(var(--skew));
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-title {
  position: relative;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 1px;
  font-family: 'P5CallingCard', "Microsoft YaHei", "Source Han Sans SC", "Arial Black", sans-serif;
  font-weight: 900;
  line-height: 1.2;
}
[data-p5-bots] .task-row.task-cc .task-cc-title { margin-top: 7px; padding-right: 42px; }
[data-p5-bots] h2.task-detail-cc .task-cc-title { padding-right: 46px; }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-glyph {
  display: inline-block;
  flex: none;
  padding: 1px 2px;
  background: #0d0a11;
  color: var(--ivory);
  font-size: 13px;
  line-height: 1.3;
  box-shadow: 0 0 0 1.5px var(--white);
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-glyph.is-accent { color: var(--crimson-bright); }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-glyph.is-ellipsis { color: var(--text-secondary); }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-glyph.is-lead {
  padding: 2px 3px;
  color: var(--white);
  font-size: 15.5px;
  box-shadow: 0 0 0 2px var(--white);
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-lead-inner {
  display: inline-block;
  padding: 0 3px;
  background: var(--crimson);
  color: var(--white);
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc) .task-cc-space { flex: none; width: 5px; }
[data-p5-bots] h2.task-detail-cc .task-cc-glyph { font-size: 12.5px; }
[data-p5-bots] h2.task-detail-cc .task-cc-glyph.is-lead { font-size: 14.5px; }
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="waiting"] :is(.task-cc-glyph, .task-cc-glyph.is-lead) {
  box-shadow: 0 0 0 1px rgba(244, 239, 226, .55);
}
[data-p5-bots] :is(.task-row.task-cc, .task-detail-cc)[data-task-status="waiting"] .task-cc-lead-inner { background: #3a3345; }
[data-p5-bots] h2.task-detail-cc:is([data-task-status="done"], [data-task-status="cancelled"]) {
  --cc-veil: rgba(16, 13, 20, .5);
  --cc-filter: grayscale(1) brightness(.22);
  border: 1px solid #352e3f;
  box-shadow: none;
  color: var(--text-secondary);
}
[data-p5-bots] h2.task-detail-cc:is([data-task-status="done"], [data-task-status="cancelled"]) :is(.task-cc-glyph, .task-cc-glyph.is-lead) {
  box-shadow: 0 0 0 1px rgba(244, 239, 226, .4);
  color: var(--text-secondary);
}
[data-p5-bots] h2.task-detail-cc:is([data-task-status="done"], [data-task-status="cancelled"]) .task-cc-lead-inner { background: #3a3345; }
[data-p5-bots] h2.task-detail-cc .task-cc-stamp {
  position: relative;
  z-index: 2;
  display: inline-block;
  margin-top: 7px;
  padding: 0 5px;
  border: 1px solid currentColor;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 800;
  transform: skewX(var(--skew));
}
[data-p5-bots] h2.task-detail-cc[data-task-status="done"] .task-cc-stamp { color: var(--ivory); }
[data-p5-bots] h2.task-detail-cc[data-task-status="cancelled"] .task-cc-stamp { color: var(--text-muted); }
/* 「任务 #数字」剪报标：详情顶栏徽章（.task-cc-badge）与时间线/聊天流行内标（.task-cc-inline-ref）。 */
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref) {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 2px 1px;
  max-width: 100%;
  font-family: 'P5CallingCard', "Microsoft YaHei", "Source Han Sans SC", "Arial Black", sans-serif;
  font-weight: 900;
  line-height: 1.15;
  white-space: nowrap;
  vertical-align: middle;
}
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref) .task-cc-glyph {
  display: inline-block;
  flex: none;
  padding: 0 2px;
  background: #0d0a11;
  color: var(--ivory);
  font-size: 11px;
  line-height: 1.25;
  box-shadow: 0 0 0 1px var(--white);
}
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref) .task-cc-glyph.is-lead { padding: 0 3px; color: var(--white); font-size: 12.5px; }
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref) .task-cc-glyph.is-accent { color: var(--crimson-bright); }
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref) .task-cc-lead-inner { display: inline-block; padding: 0 2px; background: var(--crimson); color: var(--white); }
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref) .task-cc-space { flex: none; width: 4px; }
[data-p5-bots] .task-cc-inline-ref .task-cc-glyph { font-size: 10px; }
[data-p5-bots] .task-cc-inline-ref .task-cc-glyph.is-lead { font-size: 11px; }
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref):is([data-task-status="waiting"], [data-task-status="done"], [data-task-status="cancelled"]) :is(.task-cc-glyph, .task-cc-glyph.is-lead) {
  box-shadow: 0 0 0 1px rgba(244, 239, 226, .5);
}
[data-p5-bots] :is(.task-cc-badge, .task-cc-inline-ref):is([data-task-status="waiting"], [data-task-status="done"], [data-task-status="cancelled"]) .task-cc-lead-inner { background: #3a3345; }
[data-p5-bots] .task-chat-event .task-cc-inline-ref { text-decoration: none; }
[data-p5-bots] .task-chat-event .task-cc-inline-ref:hover { color: var(--gold); }
[data-p5-bots] .task-chat-event .task-cc-inline-ref:hover :is(.task-cc-glyph, .task-cc-glyph.is-lead) { box-shadow: 0 0 0 1px var(--gold); }
[data-p5-bots] .task-row.task-cc.task-cc-closed {
  --cc-veil: rgba(16, 13, 20, .5);
  --cc-filter: grayscale(1) brightness(.22);
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  margin: 3px 5px;
  padding: 4px 8px;
  color: var(--text-secondary);
  border: 1px solid #352e3f;
  box-shadow: none;
}
[data-p5-bots] .task-row.task-cc.task-cc-closed > :not(.task-cc-bg) { position: relative; z-index: 2; }
[data-p5-bots] .task-row.task-cc.task-cc-closed:hover { border-color: var(--gold); }
[data-p5-bots] .task-row.task-cc.task-cc-closed .task-cc-title {
  display: block;
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary);
}
[data-p5-bots] .task-row.task-cc.task-cc-closed .task-cc-stamp {
  flex: none;
  padding: 0 5px;
  border: 1px solid currentColor;
  font-size: 11px;
  font-weight: 800;
  transform: skewX(var(--skew));
}
[data-p5-bots] .task-row.task-cc.task-cc-closed[data-task-status="done"] .task-cc-stamp { color: var(--ivory); }
[data-p5-bots] .task-row.task-cc.task-cc-closed[data-task-status="cancelled"] .task-cc-stamp { color: var(--text-muted); }
@media (prefers-reduced-motion: reduce) {
  [data-p5-bots] .task-row.task-cc,
  [data-p5-bots] .task-row.task-cc[data-cc-tilt="a"],
  [data-p5-bots] .task-row.task-cc[data-cc-tilt="b"],
  [data-p5-bots] .task-row.task-cc:not(.task-cc-closed):hover {
    transform: none;
    transition: none;
  }
}
`
