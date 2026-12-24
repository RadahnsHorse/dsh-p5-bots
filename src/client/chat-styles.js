// Strictly scoped M0 v2 stylesheet for dsh-p5-bots.
// Every selector is rooted under [data-p5-bots] so zero styles leak to DSH host or dsh-p5-theme.

import { TASK_CSS } from './task-styles.js'

export const CHAT_CSS = `
[data-p5-bots] {
  --ink-0: #18151c;
  --ink-1: #1d1921;
  --ink-2: #25202b;
  --ink-deep: #110e15;
  --crimson: #d91e26;
  --crimson-bright: #ff2c35;
  --ivory: #f4efe2;
  --white: #ffffff;
  --gold: #f5d98a;
  --text-primary: #f4efe2;
  --text-secondary: #c5bdd0;
  --text-muted: #a79eb3;
  --border-w: 2px;
  --line-subtle: #352e3f;
  --line-strong: #4d435b;
  --skew: -8deg;
  --unskew: 8deg;
  --sp-1: 4px;
  --sp-2: 8px;
  --sp-3: 12px;
  --sp-4: 16px;
  --sp-6: 24px;
  --sp-8: 32px;
  --font-sans: "Microsoft YaHei", "Source Han Sans SC", "Noto Sans CJK SC", "PingFang SC", "Segoe UI", sans-serif;
  --font-display: "Microsoft YaHei", "Source Han Sans SC", "Arial Black", sans-serif;
  --font-mono: "Cascadia Mono", "Consolas", "Courier New", monospace;
  --dur-fast: 140ms;
  --ease-snap: cubic-bezier(0.2, 0.9, 0.25, 1);

  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--ink-0);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
  overflow: hidden;
  container-type: inline-size;
}

[data-p5-bots],
[data-p5-bots] *,
[data-p5-bots] *::before,
[data-p5-bots] *::after {
  box-sizing: border-box;
  border-radius: 0 !important;
}

[data-p5-bots] button,
[data-p5-bots] input,
[data-p5-bots] select,
[data-p5-bots] textarea {
  font-family: inherit;
  font-size: 14px;
  color: inherit;
}

[data-p5-bots] button { cursor: pointer; }

[data-p5-bots] :is(button, input, select, textarea):focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: 2px;
}

/* 顶部斜切页签栏（成员名册 / 作战群聊） */
[data-p5-bots] .p5-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-6);
  background: #141118;
  border-bottom: var(--border-w) solid var(--line-subtle);
  flex: 0 0 auto;
}

[data-p5-bots] .p5-page-tabs {
  display: inline-flex;
  gap: var(--sp-2);
}

[data-p5-bots] .p5-page-tab {
  transform: skewX(var(--skew));
  padding: var(--sp-1) var(--sp-3);
  font-size: 12px;
  font-weight: 700;
  border: var(--border-w) solid var(--line-subtle);
  background: var(--ink-1);
  color: var(--text-secondary);
}

[data-p5-bots] .p5-page-tab > span {
  display: inline-block;
  transform: skewX(var(--unskew));
}

[data-p5-bots] .p5-page-tab.is-current {
  border-color: var(--gold);
  color: var(--gold);
  background: var(--ink-2);
}

[data-p5-bots] .p5-conn-pill {
  font-size: 12px;
  color: var(--text-muted);
}

/* 倾斜象牙白分区小签 */
[data-p5-bots] .p5-section-tag {
  display: inline-block;
  background: var(--ivory);
  color: var(--ink-0);
  font-size: 12px;
  font-weight: 900;
  font-style: italic;
  letter-spacing: 0.04em;
  padding: 2px var(--sp-2);
  transform: skewX(var(--skew));
  border: var(--border-w) solid var(--ink-deep);
  box-shadow: 3px 3px 0 var(--ink-deep);
  line-height: 1.3;
  white-space: nowrap;
}

[data-p5-bots] .p5-section-tag > span {
  display: inline-block;
  transform: skewX(var(--unskew));
}

/* 剪报拼字大标题（一屏仅此一处，减红版） */
[data-p5-bots] .p5-ransom-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin: 0;
  font-family: var(--font-display);
  font-weight: 900;
  font-style: italic;
  line-height: 1;
  letter-spacing: 0.02em;
}

[data-p5-bots] .p5-ransom-title .ch {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  font-size: 22px;
  border: var(--border-w) solid var(--ivory);
  background: var(--ink-deep);
  color: var(--ivory);
  transform: skewX(var(--skew)) rotate(-2deg);
  box-shadow: 3px 3px 0 var(--ink-deep);
}

[data-p5-bots] .p5-ransom-title .ch.is-alt-dark {
  background: var(--ink-2);
  color: var(--ivory);
  transform: skewX(var(--skew)) rotate(2deg) translateY(-2px);
}

[data-p5-bots] .p5-ransom-title .ch.is-ivory {
  background: var(--ivory);
  color: var(--ink-0);
  border-color: var(--ink-deep);
  transform: skewX(var(--skew)) rotate(-3deg) translateY(1px);
}

[data-p5-bots] .p5-ransom-title .ch.is-tilt {
  transform: skewX(var(--skew)) rotate(1.5deg);
}

/* 按钮 */
[data-p5-bots] .p5-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4);
  border: var(--border-w) solid var(--line-strong);
  background: var(--ink-2);
  color: var(--ivory);
  font-weight: 700;
  font-size: 13px;
  line-height: 1.2;
  transform: skewX(var(--skew));
  transition: background var(--dur-fast) var(--ease-snap), border-color var(--dur-fast) var(--ease-snap);
}

[data-p5-bots] .p5-btn > span {
  transform: skewX(var(--unskew));
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}

[data-p5-bots] .p5-btn:hover:not(:disabled) {
  border-color: var(--ivory);
  background: #302938;
}

[data-p5-bots] .p5-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

[data-p5-bots] .p5-btn-primary {
  background: var(--crimson);
  border-color: var(--ivory);
  color: var(--white);
  box-shadow: 4px 4px 0 var(--ink-deep);
}

[data-p5-bots] .p5-btn-primary:hover:not(:disabled) {
  background: var(--crimson-bright);
}

[data-p5-bots] .p5-btn-sm {
  padding: var(--sp-1) var(--sp-3);
  font-size: 12px;
}

[data-p5-bots] .p5-btn-ghost {
  background: transparent;
  border-color: var(--line-subtle);
  color: var(--text-secondary);
}

[data-p5-bots] .p5-btn-danger {
  background: var(--ink-deep);
  border-color: var(--crimson-bright);
  color: var(--ivory);
}

[data-p5-bots] .p5-btn-danger:hover:not(:disabled) {
  background: var(--crimson-bright);
  color: var(--white);
}

[data-p5-bots] .p5-input,
[data-p5-bots] .p5-select,
[data-p5-bots] .p5-textarea {
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-strong);
  color: var(--ivory);
  padding: var(--sp-2) var(--sp-3);
  font-size: 14px;
  outline: none;
  width: 100%;
}

[data-p5-bots] .p5-input:focus,
[data-p5-bots] .p5-select:focus,
[data-p5-bots] .p5-textarea:focus {
  border-color: var(--gold);
}

/* 运行方式徽标：统一 1px 象牙白细描边，用 >_ 与 ◇ 区分 */
[data-p5-bots] .p5-model-tag {
  display: inline-flex;
  align-items: stretch;
  padding: 0;
  border: 1px solid var(--ivory);
  background: var(--ink-0);
  color: var(--ivory);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
  min-width: 0;
  max-width: 100%;
}

[data-p5-bots] .p5-model-tag .rt-cap {
  display: inline-flex;
  align-items: center;
  padding: 2px 0 2px var(--sp-2);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 900;
  flex: 0 0 auto;
}

[data-p5-bots] .p5-model-tag .rt-val {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px var(--sp-2);
}

[data-p5-bots] .p5-perm-full-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 6px;
  background: var(--crimson);
  border: 1px solid var(--ivory);
  color: var(--white);
  font-size: 11px;
  font-weight: 900;
  line-height: 1.3;
  letter-spacing: 0.04em;
  white-space: nowrap;
  flex-shrink: 0;
}

[data-p5-bots] .tool-step.is-auto-allowed .tool-step-state {
  color: var(--gold);
  font-weight: 800;
}

/* 成员头像斜切相框（运行时引用主题对话头像或中性首字占位） */
[data-p5-bots] .mask-frame {
  position: relative;
  width: 44px;
  height: 44px;
  flex: 0 0 44px;
  background: var(--ink-deep);
  border: var(--border-w) solid var(--ivory);
  transform: skewX(var(--skew));
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 2px 2px 0 var(--ink-deep);
}

[data-p5-bots] .mask-frame svg,
[data-p5-bots] .mask-upload-img,
[data-p5-bots] .p5-portrait-sprite {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  transform: skewX(var(--unskew)) scale(1.12);
}

[data-p5-bots] .mask-upload-img {
  position: relative;
  z-index: 1;
}

[data-p5-bots] .p5-portrait-sprite {
  background-color: #685b67;
}

[data-p5-bots] .p5-neutral-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  background: var(--ink-deep);
  color: var(--ivory);
  font-weight: 900;
  font-size: 18px;
  line-height: 1;
  transform: skewX(var(--unskew));
  user-select: none;
}

[data-p5-bots] .p5-upload-fallback {
  position: absolute;
  inset: 0;
  z-index: 0;
}

[data-p5-bots] .mask-frame-xs {
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  border-width: 1px;
  box-shadow: 2px 2px 0 var(--crimson);
}

[data-p5-bots] .mask-frame-xs .p5-neutral-avatar {
  font-size: 11px;
}

[data-p5-bots] .mask-frame-sm {
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
}

[data-p5-bots] .mask-frame-sm .p5-neutral-avatar {
  font-size: 14px;
}

[data-p5-bots] .mask-frame.is-selected {
  border-color: var(--gold);
  box-shadow: 3px 3px 0 var(--gold);
}

[data-p5-bots] .mask-working-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-left: 12px;
}

[data-p5-bots] .mask-speedlines {
  position: absolute;
  left: -14px;
  top: 4px;
  bottom: 4px;
  width: 12px;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

[data-p5-bots] .mask-speedlines i {
  display: block;
  height: 2px;
  background: var(--ivory);
  transform: skewX(-24deg);
  animation: p5-bots-speed-pulse 0.7s linear infinite;
}

[data-p5-bots] .mask-speedlines i:nth-child(2) {
  width: 10px;
  background: var(--crimson-bright);
  animation-delay: 0.18s;
}

[data-p5-bots] .mask-speedlines i:nth-child(3) {
  width: 7px;
  animation-delay: 0.36s;
}

/* 8 种固定状态语义 */
[data-p5-bots] .status-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px var(--sp-2);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.4;
  border: var(--border-w) solid transparent;
  white-space: nowrap;
}

[data-p5-bots] .status-idle {
  color: var(--text-secondary);
  border-color: var(--line-subtle);
  background: var(--ink-0);
}

[data-p5-bots] .status-idle .st-ico {
  width: 8px;
  height: 8px;
  background: #c5bdd0;
  transform: skewX(var(--skew));
  display: inline-block;
}

[data-p5-bots] .status-working {
  color: var(--ivory);
  border-color: var(--ivory);
  background: var(--ink-deep);
}

[data-p5-bots] .status-working .st-stripes {
  width: 24px;
  height: 12px;
  border: var(--border-w) solid var(--ivory);
  background-image: repeating-linear-gradient(
    -55deg,
    var(--ivory) 0px,
    var(--ivory) 4px,
    var(--ink-deep) 4px,
    var(--ink-deep) 8px
  );
  background-size: 16px 16px;
  animation: p5-bots-barber 0.8s linear infinite;
  display: inline-block;
}

[data-p5-bots] .status-queued {
  color: var(--text-secondary);
  border: var(--border-w) dashed var(--text-muted);
  background: var(--ink-0);
}

[data-p5-bots] .status-queued .st-ico {
  width: 10px;
  height: 10px;
  border: var(--border-w) dashed var(--ivory);
  display: inline-block;
}

[data-p5-bots] .status-needs-you {
  color: var(--ink-0);
  background: var(--gold);
  border-color: var(--gold);
  font-weight: 800;
}

[data-p5-bots] .status-needs-you .st-ico {
  width: 8px;
  height: 8px;
  background: var(--ink-0);
  transform: rotate(45deg);
  display: inline-block;
}

[data-p5-bots] .status-error {
  color: var(--ink-0);
  background: var(--crimson-bright);
  border-color: var(--crimson-bright);
  font-weight: 900;
}

[data-p5-bots] .status-paused {
  color: var(--text-muted);
  border-color: var(--line-strong);
  background: var(--ink-0);
}

[data-p5-bots] .status-paused .st-ico {
  display: inline-block;
  width: 12px;
  height: 12px;
  position: relative;
}

[data-p5-bots] .status-paused .st-ico::before {
  content: "";
  position: absolute;
  left: 5px;
  top: 0;
  width: 2px;
  height: 12px;
  background: var(--text-muted);
  transform: rotate(24deg);
}

[data-p5-bots] .status-hop-stamp {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-1) var(--sp-3);
  border: var(--border-w) solid var(--crimson-bright);
  outline: var(--border-w) solid var(--crimson);
  outline-offset: -6px;
  background: var(--ink-0);
  color: var(--crimson-bright);
  font-weight: 900;
  font-size: 13px;
  letter-spacing: 0.16em;
  transform: rotate(-6deg);
  animation: p5-bots-stamp-drop 0.36s var(--ease-snap) both;
}

[data-p5-bots] .status-quiet-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  background: var(--ink-1);
  border: var(--border-w) solid var(--line-subtle);
  border-left-color: var(--line-strong);
  color: var(--text-muted);
  font-size: 13px;
}

/* 原创漫画气泡 */
[data-p5-bots] .comic-bubble {
  position: relative;
  min-width: 0;
  max-width: 100%;
  background: var(--ink-deep);
  border: var(--border-w) solid var(--ivory);
  color: var(--ivory);
  padding: var(--sp-3) var(--sp-4);
  box-shadow: 5px 5px 0 rgba(0, 0, 0, 0.72);
  overflow-wrap: anywhere;
}

[data-p5-bots] .comic-bubble-owner {
  box-shadow: -5px 5px 0 var(--ink-deep);
}

[data-p5-bots] .comic-bubble-owner .comic-speaker-chip {
  display: inline-block;
  position: static;
  margin-bottom: var(--sp-2);
}

[data-p5-bots] .chat-empty {
  padding: var(--sp-6);
  color: var(--text-secondary);
}

[data-p5-bots] .comic-bubble-tail-left {
  position: absolute;
  left: -14px;
  top: 14px;
  width: 14px;
  height: 18px;
  pointer-events: none;
}

[data-p5-bots] .comic-bubble-tail-right {
  position: absolute;
  right: -14px;
  top: 14px;
  width: 14px;
  height: 18px;
  pointer-events: none;
}

[data-p5-bots] .comic-speaker-chip {
  position: absolute;
  top: -12px;
  padding: 1px var(--sp-2);
  font-size: 11px;
  font-weight: 900;
  font-style: italic;
  letter-spacing: 0.06em;
  transform: skewX(var(--skew));
  border: var(--border-w) solid var(--ink-deep);
  background: var(--ivory);
  color: var(--ink-0);
}

[data-p5-bots] .comic-speaker-chip.is-you { right: 12px; }
[data-p5-bots] .comic-speaker-chip.is-bot { left: 12px; }

[data-p5-bots] .mention-hl {
  color: var(--ivory);
  font-weight: 800;
  white-space: nowrap;
  text-decoration: underline var(--crimson) 2px;
  text-underline-offset: 3px;
}

[data-p5-bots] .file-link {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  margin: 0 1px;
  padding: 0 2px;
  color: var(--ivory);
  cursor: pointer;
  vertical-align: baseline;
  text-decoration: underline dashed var(--gold);
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
}

[data-p5-bots] .file-link:hover {
  color: var(--gold);
}

[data-p5-bots] .file-link.is-missing {
  color: var(--text-muted);
  text-decoration-color: var(--text-muted);
  cursor: not-allowed;
}

[data-p5-bots] .file-link-ico {
  flex: none;
  opacity: 0.9;
}

[data-p5-bots] .file-link-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 700;
}

[data-p5-bots] .file-link-menu {
  position: absolute;
  z-index: 40;
  min-width: 220px;
  max-width: min(420px, 80vw);
}

[data-p5-bots] .file-link-menu .mention-pop-head {
  word-break: break-all;
  white-space: normal;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--gold);
}

[data-p5-bots] .file-link-menu .mention-option:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

[data-p5-bots] .http-link {
  color: var(--gold);
  text-decoration: underline;
  text-underline-offset: 2px;
}

[data-p5-bots] .comic-bubble :not(pre) > code,
[data-p5-bots] .p5-md :not(pre) > code {
  font-family: var(--font-mono);
  background: var(--ink-2);
  border: 1px solid var(--line-subtle);
  padding: 1px 5px;
  color: var(--ivory);
  font-size: 0.92em;
}

[data-p5-bots] .comic-bubble ul {
  margin: var(--sp-2) 0;
  padding-left: var(--sp-4);
}

/* 群聊 GFM Markdown 排版（无主题方框气泡与 TaskPane 默认基线） */
[data-p5-bots] .p5-md {
  min-width: 0;
  max-width: 100%;
  line-height: 1.65;
}

[data-p5-bots] .p5-md > :first-child { margin-top: 0; }
[data-p5-bots] .p5-md > :last-child { margin-bottom: 0; }

[data-p5-bots] .p5-md .md-p {
  margin: 0 0 0.65em;
}

[data-p5-bots] .p5-md .md-h1,
[data-p5-bots] .p5-md .md-h2,
[data-p5-bots] .p5-md .md-h3 {
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--white);
}

[data-p5-bots] .p5-md .md-h1 {
  margin: 1.05em 0 0.45em;
  font-size: 1.32em;
  font-weight: 800;
  line-height: 1.35;
}

[data-p5-bots] .p5-md .md-h2 {
  margin: 0.95em 0 0.4em;
  font-size: 1.18em;
  font-weight: 800;
  line-height: 1.4;
}

[data-p5-bots] .p5-md .md-h3 {
  margin: 0.85em 0 0.35em;
  font-size: 1.06em;
  font-weight: 700;
  line-height: 1.45;
}

[data-p5-bots] .p5-md .md-strong {
  font-weight: 800;
  color: var(--white);
}

[data-p5-bots] .p5-md .md-em {
  font-style: italic;
}

[data-p5-bots] .p5-md .md-del {
  text-decoration: line-through;
  opacity: 0.78;
}

[data-p5-bots] .p5-md .md-ul,
[data-p5-bots] .p5-md .md-ol {
  margin: 0.55em 0;
  padding-left: 1.5em;
}

[data-p5-bots] .p5-md .md-ul { list-style-type: disc; }
[data-p5-bots] .p5-md .md-ul .md-ul { list-style-type: circle; }
[data-p5-bots] .p5-md .md-ul .md-ul .md-ul { list-style-type: square; }
[data-p5-bots] .p5-md .md-ol { list-style-type: decimal; }

[data-p5-bots] .p5-md .md-li {
  margin: 0.22em 0;
}

[data-p5-bots] .p5-md .md-li > .md-ul,
[data-p5-bots] .p5-md .md-li > .md-ol {
  margin: 0.25em 0 0.2em;
}

[data-p5-bots] .p5-md .md-quote {
  margin: 0.65em 0;
  padding: 6px 12px;
  border-left: 3px solid var(--crimson);
  background: var(--ink-1);
  color: var(--text-secondary);
}

[data-p5-bots] .p5-md .md-quote > :first-child { margin-top: 0; }
[data-p5-bots] .p5-md .md-quote > :last-child { margin-bottom: 0; }

[data-p5-bots] .p5-md .md-hr {
  border: 0;
  border-top: 1px solid var(--line-strong);
  margin: 0.85em 0;
}

[data-p5-bots] .p5-md .md-table-wrap {
  display: block;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  margin: 0.7em 0;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

[data-p5-bots] .p5-md .md-table {
  border-collapse: collapse;
  width: 100%;
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: normal;
  word-break: normal;
  background: var(--ink-1);
  color: var(--ivory);
}

[data-p5-bots] .p5-md .md-table th,
[data-p5-bots] .p5-md .md-table td {
  border: 1px solid var(--line-strong);
  padding: 6px 10px;
  vertical-align: top;
  text-align: left;
  min-width: 5.5em;
}

[data-p5-bots] .p5-md .md-table thead th {
  background: var(--ink-2);
  color: var(--white);
  font-weight: 700;
}

[data-p5-bots] .p5-md .md-table :not(pre) > code {
  white-space: nowrap;
}

[data-p5-bots] .p5-md .md-code-block {
  min-width: 0;
  max-width: 100%;
  margin: 0.7em 0;
  background: var(--ink-2);
  border: 1px solid var(--line-strong);
  border-left: 3px solid var(--crimson);
}

[data-p5-bots] .p5-md .md-code-lang {
  padding: 3px 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--text-secondary);
  background: var(--ink-1);
  border-bottom: 1px solid var(--line-subtle);
  letter-spacing: 0.03em;
}

[data-p5-bots] .p5-md .md-pre {
  margin: 0;
  padding: 10px 12px;
  max-width: 100%;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre;
  word-break: normal;
  overflow-wrap: normal;
  color: var(--ivory);
  background: transparent;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

[data-p5-bots] .p5-md .md-pre code {
  display: inline-block;
  min-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  white-space: inherit;
}

[data-p5-bots] .stream-cursor {
  display: inline-block;
  width: 8px;
  height: 15px;
  background: var(--crimson-bright);
  vertical-align: -2px;
  margin-left: 4px;
  animation: p5-bots-cursor 0.9s steps(1) infinite;
}

/* 两栏可拖拽对话舞台布局（左群栏已迁至宿主左侧边栏） */
[data-p5-bots] .chat-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6px var(--member-col-w, 248px);
  flex: 1;
  min-height: 0;
  min-width: 0;
}

[data-p5-bots] .chat-layout.is-right-collapsed {
  grid-template-columns: minmax(0, 1fr);
}

[data-p5-bots] .group-col {
  background: var(--ink-1);
  border-right: var(--border-w) solid var(--line-subtle);
  padding: var(--sp-4) var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  overflow-y: auto;
  min-height: 0;
}

[data-p5-bots] .group-list {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

[data-p5-bots] .group-item {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  padding: var(--sp-2) var(--sp-3);
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-subtle);
  text-align: left;
  width: 100%;
}

[data-p5-bots] .group-item.is-active {
  background: var(--ink-2);
  border-color: var(--gold);
  box-shadow: 3px 3px 0 var(--ink-deep);
}

[data-p5-bots] .group-item-name {
  font-weight: 800;
  font-size: 14px;
  color: var(--ivory);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

[data-p5-bots] .group-item.is-active .group-item-name { color: var(--gold); }
[data-p5-bots] .group-item-meta { font-size: 12px; color: var(--text-muted); }

[data-p5-bots] .stage-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--ink-0);
}

[data-p5-bots] .stage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
  padding: var(--sp-4) var(--sp-6);
  background: var(--ink-1);
  border-bottom: var(--border-w) solid var(--line-subtle);
  flex-wrap: wrap;
  flex: 0 0 auto;
}

[data-p5-bots] .stage-head-left {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  flex-wrap: wrap;
}

[data-p5-bots] .mobile-group-select { display: none; }

[data-p5-bots] .collage-masks {
  display: inline-flex;
  align-items: center;
}

[data-p5-bots] .collage-masks .mask-frame-sm { margin-left: -6px; }
[data-p5-bots] .collage-masks .mask-frame-sm:first-child { margin-left: 0; }

[data-p5-bots] .stage-summary {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}

[data-p5-bots] .stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
[data-p5-bots] .stream[data-follow-tail] { overflow-anchor: none; }
[data-p5-bots] .stream-content {
  padding: var(--sp-6);
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}
[data-p5-bots] .stream [data-scroll-highlight] {
  outline: 2px solid var(--gold);
  outline-offset: 2px;
}

[data-p5-bots] .load-more-row {
  display: flex;
  justify-content: center;
}

[data-p5-bots] .owner-row {
  display: flex;
  justify-content: flex-end;
  gap: 16px;
  padding-top: 12px;
  padding-right: var(--sp-4);
}

[data-p5-bots] .owner-row .comic-bubble { max-width: 72%; }

[data-p5-bots] .joker-avatar {
  position: relative;
  display: grid;
  place-items: center;
  /* same outer box and palette as the member avatar (.mask-frame is 44x44) */
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  margin-top: 6px;
  overflow: hidden;
  border: var(--border-w) solid var(--ivory);
  background: var(--ink-deep);
  box-shadow: 2px 2px 0 var(--ink-deep);
  color: var(--ivory);
  font-size: 24px;
  font-weight: 900;
  transform: skewX(-6deg);
}

/* cutin is a 640x256 banner. The face layer (inside the 40x40 padding box) shows source
   x 441-618, y 44-221 (145px / 640 = 0.2266 scale): both eyes (x 476-580,
   y 104-151) and the fringe above them. Re-check if the theme swaps the image.
   Only the layer is flipped (face looks left, toward the bubble); the frame keeps its skew.
   Grayscale so no red is left. */
[data-p5-bots] .joker-avatar.has-face { color: transparent; }

[data-p5-bots] .joker-avatar.has-face::before {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--joker-face) -100px -10px / 145px auto no-repeat;
  filter: grayscale(1) contrast(1.15);
  transform: scaleX(-1);
}

[data-p5-bots] .msg-meta-time {
  margin-top: var(--sp-2);
  font-size: 12px;
  color: var(--text-muted);
  text-align: right;
}

/* P5 theme comic bubble. Applied only while the installed theme publishes --p5-reference-bubble
   (same detection as the avatars); the artwork is read at runtime and never bundled. Parameters
   follow the theme: border-image slice 52 38 26 43 fill / width 32px 23px 16px 27px / outset 0 stretch. */
[data-p5-bots] .comic-bubble.is-themed {
  isolation: isolate;
  /* wide enough for the name tag, which hangs on the top corner */
  min-width: 8.5em;
  min-height: 50px;
  margin-top: 4px;
  padding: 14px 29px 14px 16px;
  background: transparent;
  border: 0;
  box-shadow: none;
  line-height: 1.65;
}

[data-p5-bots] .comic-bubble.is-themed.comic-bubble-owner {
  padding: 14px 16px 14px 29px;
}

[data-p5-bots] .comic-bubble.is-themed::before {
  content: '';
  position: absolute;
  z-index: -1;
  inset: -1px -3px -2px -17px;
  background: transparent;
  border: 0 solid transparent;
  border-image: var(--p5-reference-bubble) 52 38 26 43 fill / 32px 23px 16px 27px / 0 stretch;
  pointer-events: none;
}

[data-p5-bots] .comic-bubble.is-themed.comic-bubble-owner::before {
  inset: -1px -17px -2px -3px;
  transform: scaleX(-1);
}

[data-p5-bots] .comic-bubble.is-themed .comic-bubble-tail-left,
[data-p5-bots] .comic-bubble.is-themed .comic-bubble-tail-right { display: none; }

[data-p5-bots] .comic-bubble.is-themed .comic-speaker-chip {
  display: block;
  position: absolute;
  z-index: 1;
  top: -10px;
  height: 16px;
  margin: 0;
  padding: 0 9px;
  border: 0;
  background: #fff9ec;
  color: #111014;
  clip-path: polygon(4px 0, 100% 0, calc(100% - 3px) 100%, 0 100%);
  font: italic 900 10px/16px "Arial Black", "Segoe UI", sans-serif;
  letter-spacing: .12em;
  white-space: nowrap;
  transform: rotate(-2deg);
}

[data-p5-bots] .comic-bubble.is-themed .comic-speaker-chip.is-bot { left: 13px; }

[data-p5-bots] .comic-bubble.is-themed .comic-speaker-chip.is-you {
  right: 13px;
  left: auto;
  background: #ac0a2b;
  color: #fffaf2;
  transform: rotate(2deg);
}

[data-p5-bots] .comic-bubble.is-themed .msg-meta-time { margin-top: 4px; color: #d7c8bf; }

/* P5 主题漫画气泡下的 GFM 配色（复用主题 transcript.css 色板，保证清晰对比度） */
[data-p5-bots] .comic-bubble.is-themed .p5-md {
  color: #fffaf4;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-h1,
[data-p5-bots] .comic-bubble.is-themed .p5-md .md-h2,
[data-p5-bots] .comic-bubble.is-themed .p5-md .md-h3,
[data-p5-bots] .comic-bubble.is-themed .p5-md .md-strong {
  color: #fffaf4;
}

[data-p5-bots] .comic-bubble.is-themed .http-link {
  color: #ffb5b9;
}

[data-p5-bots] .comic-bubble.is-themed.comic-bubble-owner .http-link {
  color: #fff3c8;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md :not(pre) > code,
[data-p5-bots] .comic-bubble.is-themed :not(pre) > code {
  color: #ffd1a7;
  background: #32272c;
  border-color: #594e53;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-quote {
  border-left-color: #cf2944;
  background: #211f25;
  color: #e9ded9;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-hr {
  border-top-color: #706066;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-table-wrap,
[data-p5-bots] .comic-bubble.is-themed .p5-md .md-pre {
  scrollbar-color: #706066 transparent;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-table {
  background: #211f25;
  color: #fffaf4;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-table th,
[data-p5-bots] .comic-bubble.is-themed .p5-md .md-table td {
  border-color: #706066;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-table thead th {
  background: #362c33;
  color: #fff6e9;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-code-block {
  background: #211f25;
  border-color: #594e53;
  border-left: 3px solid #cf2944;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-code-lang {
  background: #362c33;
  color: #fff6e9;
  border-bottom-color: #706068;
}

[data-p5-bots] .comic-bubble.is-themed .p5-md .md-pre {
  color: #f4eee1;
}

[data-p5-bots] .turn-ended-time {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--text-muted);
}

[data-p5-bots] .msg-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}

[data-p5-bots] .att-thumb {
  border: var(--border-w) solid var(--line-strong);
  background: var(--ink-1);
  padding: var(--sp-1);
  display: inline-flex;
  flex-direction: column;
  gap: var(--sp-1);
  max-width: 160px;
}

[data-p5-bots] .att-thumb img {
  max-width: 148px;
  max-height: 96px;
  object-fit: cover;
  display: block;
}

[data-p5-bots] .att-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 2px var(--sp-2);
  border: var(--border-w) solid var(--line-strong);
  background: var(--ink-2);
  font-size: 12px;
  color: var(--ivory);
}

/* 回合卡 */
[data-p5-bots] .turn-card {
  position: relative;
  min-width: 0;
  background: var(--ink-1);
  border: var(--border-w) solid var(--line-subtle);
  padding: var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}

[data-p5-bots] .turn-card.is-streaming {
  border-color: var(--ivory);
  box-shadow: 4px 4px 0 var(--crimson);
}

[data-p5-bots] .turn-card.is-queued {
  border-style: dashed;
  border-color: var(--text-muted);
  background: #1a1720;
}

[data-p5-bots] .turn-card.is-error {
  border-color: var(--crimson-bright);
}

[data-p5-bots] .turn-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  flex-wrap: nowrap;
  min-width: 0;
}

[data-p5-bots] .turn-who {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}

[data-p5-bots] .turn-who .mask-working-wrap,
[data-p5-bots] .turn-who .status-badge {
  flex: 0 0 auto;
}

[data-p5-bots] .turn-who .p5-model-tag {
  flex: 0 1 auto;
  min-width: 0;
}

[data-p5-bots] .turn-name {
  font-weight: 800;
  font-size: 15px;
  color: var(--ivory);
  white-space: nowrap;
  flex: 0 0 auto;
}
[data-p5-bots] .turn-elapsed {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  flex: 0 0 auto;
}
[data-p5-bots] .turn-usage-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}
[data-p5-bots] .context-usage {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  color: rgba(244, 239, 226, 0.55);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
}
[data-p5-bots] .context-usage.is-warn { color: #f5d98a; }
[data-p5-bots] .context-usage.is-over { color: #ff2c35; }
[data-p5-bots] .context-usage-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  pointer-events: none;
}
[data-p5-bots] .context-usage-bar > span {
  display: block;
  height: 3px;
  background: rgba(244, 239, 226, 0.45);
}
[data-p5-bots] .context-usage-bar.is-warn > span { background: #f5d98a; }
[data-p5-bots] .context-usage-bar.is-over > span { background: #ff2c35; }
[data-p5-bots] .turn-usage-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-strong);
  color: var(--ivory);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  transform: skewX(var(--skew));
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
[data-p5-bots] .turn-usage-pill:hover,
[data-p5-bots] .turn-usage-pill.is-open {
  border-color: var(--gold);
  background: var(--ink-2);
}
[data-p5-bots] .turn-usage-pill-inner {
  display: inline-block;
  transform: skewX(var(--unskew));
}
[data-p5-bots] .turn-usage-popover {
  position: fixed;
  z-index: 80;
  min-width: 248px;
  max-width: min(300px, calc(100vw - 24px));
  padding: var(--sp-3);
  background: var(--ink-2);
  border: var(--border-w) solid var(--ivory);
  border-top-color: var(--crimson);
  box-shadow: 5px 5px 0 var(--ink-deep);
  color: var(--ivory);
  font-size: 12px;
}
[data-p5-bots] .turn-usage-popover.is-above {
  transform: translateY(-100%);
}
[data-p5-bots] .turn-usage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
}
[data-p5-bots] .turn-usage-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 800;
  font-size: 13px;
  color: var(--ivory);
}
[data-p5-bots] .turn-usage-ico {
  width: 14px;
  height: 14px;
  color: var(--gold);
  flex: none;
}
[data-p5-bots] .turn-usage-total {
  font-family: var(--font-mono);
  font-weight: 800;
  font-size: 13px;
  color: var(--gold);
  white-space: nowrap;
}
[data-p5-bots] .turn-usage-rule {
  height: 1px;
  background: var(--line-strong);
  margin: var(--sp-2) 0;
}
[data-p5-bots] .turn-usage-rows {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  row-gap: 6px;
  column-gap: var(--sp-4);
  align-items: baseline;
}
[data-p5-bots] .turn-usage-rows dt {
  color: var(--text-secondary);
  font-weight: 500;
}
[data-p5-bots] .turn-usage-rows dt.turn-usage-sub-dt {
  padding-left: 12px;
  font-size: 11px;
  color: var(--text-muted);
}
[data-p5-bots] .turn-usage-rows dd {
  margin: 0;
  text-align: right;
  font-family: var(--font-mono);
  color: var(--ivory);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
[data-p5-bots] .turn-usage-rows dd.turn-usage-sub-dd {
  font-size: 11px;
  color: var(--text-secondary);
}
[data-p5-bots] .turn-usage-source {
  margin-top: var(--sp-2);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--line-subtle);
  font-size: 11px;
  color: var(--text-muted);
}
[data-p5-bots] .turn-actions {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex: 0 0 auto;
  white-space: nowrap;
}

[data-p5-bots] .tool-trace {
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-subtle);
  padding: var(--sp-2) var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

[data-p5-bots] .tool-trace-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  padding: 0;
  width: 100%;
  text-align: left;
}

[data-p5-bots] .tool-trace-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-p5-bots] .tool-trace-head { gap: var(--sp-2); cursor: pointer; color: var(--gold); }
[data-p5-bots] .tool-trace-head.is-error { color: var(--crimson-bright); }
[data-p5-bots] .tool-trace-head > :last-child { flex: none; }
[data-p5-bots] .turn-retry-note { display: flex; gap: var(--sp-2); font-size: 12px; color: var(--text-secondary); }
[data-p5-bots] .tool-step {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-1) var(--sp-2);
  background: var(--ink-1);
  border-left: var(--border-w) solid var(--crimson);
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
}

[data-p5-bots] .tool-step-state { color: var(--ivory); font-weight: 700; white-space: nowrap; }
[data-p5-bots] .turn-process-text {
  color: var(--ivory);
  font-size: 13px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[data-p5-bots] .turn-process-text.is-reasoning { font-size: 12px; opacity: .6; }
[data-p5-bots] .turn-process-note { font-size: 12px; color: var(--text-secondary); }
[data-p5-bots] .turn-bubble-wrap { min-width: 0; max-width: 100%; padding-top: 10px; padding-left: var(--sp-4); }
[data-p5-bots] .turn-bubble-wrap .comic-bubble { max-width: 92%; }

/* 接力分隔线 */
[data-p5-bots] .handoff-divider {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-1) 0;
}

[data-p5-bots] .handoff-divider::before,
[data-p5-bots] .handoff-divider::after {
  content: "";
  flex: 1;
  height: 2px;
  background: var(--line-strong);
}

[data-p5-bots] .handoff-pill {
  padding: var(--sp-1) var(--sp-3);
  background: var(--ink-1);
  border: var(--border-w) solid var(--line-strong);
  color: var(--ivory);
  font-size: 12px;
  font-weight: 800;
  transform: skewX(var(--skew));
}

[data-p5-bots] .handoff-pill > span {
  display: inline-block;
  transform: skewX(var(--unskew));
}

/* 跳数暂停条（中性外框 + 红章 + 继续接力） */
[data-p5-bots] .hop-pause-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-4);
  background: var(--ink-1);
  border: var(--border-w) solid var(--line-strong);
  box-shadow: 4px 4px 0 var(--ink-deep);
  flex-wrap: wrap;
}

[data-p5-bots] .hop-pause-left {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  flex-wrap: wrap;
}

[data-p5-bots] .hop-pause-text { font-size: 13px; font-weight: 700; color: var(--ivory); }

/* 底部停靠区 */
[data-p5-bots] .stage-dock {
  --chat-dock-inset: var(--sp-6);
  padding: var(--sp-2) var(--chat-dock-inset) var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  background: var(--ink-0);
  flex: 0 0 auto;
  position: relative;
}

[data-p5-bots] .chat-to-latest-slot {
  position: absolute;
  inset-inline-end: max(16px, var(--chat-dock-inset));
  bottom: calc(100% + 16px - var(--sp-2));
  z-index: 5;
  pointer-events: none;
}
[data-p5-bots] .chat-to-latest {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin: 0;
  padding: 0;
  border: 0;
  color: var(--dsw-alias-label-primary, var(--ivory));
  background: var(--dsw-alias-button-floating-fill, ButtonFace);
  pointer-events: auto;
}
@media (forced-colors: none) {
  /* Same cut and paint as the companion P5 theme's native conversation control. */
  [data-p5-bots] .chat-to-latest {
    --p5-return-cut: polygon(7% 8%, 98% 1%, 93% 89%, 3% 100%);
    --p5-return-fill: #171319;
    --p5-return-edge: #fff5e5;
    /* The skin is always dark, so the fallback chevron must not follow DSH's light-mode text colour. */
    color: #fff5e5;
    position: relative;
    isolation: isolate;
    border-radius: 0;
    background: transparent !important;
    box-shadow: none;
  }
  [data-p5-bots] .chat-to-latest::before,
  [data-p5-bots] .chat-to-latest::after {
    content: "";
    position: absolute;
    z-index: -1;
    pointer-events: none;
    clip-path: var(--p5-return-cut);
  }
  [data-p5-bots] .chat-to-latest::before {
    inset: 0;
    background: var(--p5-return-edge);
  }
  [data-p5-bots] .chat-to-latest::after {
    inset: 2px;
    background:
      none center 47% / auto 22px no-repeat,
      linear-gradient(174deg, var(--p5-return-fill) 0 83%, #ed2344 85%);
  }
  [data-p5-bots] .chat-to-latest[data-theme-arrow]::after {
    background-image: var(--p5-mod-jump-latest-arrow),
      linear-gradient(174deg, var(--p5-return-fill) 0 83%, #ed2344 85%);
  }
  [data-p5-bots] .chat-to-latest[data-theme-arrow] > svg { opacity: 0; pointer-events: none; }
  [data-p5-bots] .chat-to-latest:hover { --p5-return-fill: #952039; }
  [data-p5-bots] .chat-to-latest:active { --p5-return-fill: #631125; }
  [data-p5-bots] .chat-to-latest:focus-visible {
    --p5-return-edge: #ffd071;
    outline: 2px solid #ffd071;
    outline-offset: 2px;
  }
}
@media (forced-colors: active) {
  [data-p5-bots] .chat-to-latest {
    border: 1px solid ButtonText;
    border-radius: 100px !important;
    color: ButtonText;
    background: ButtonFace;
  }
  [data-p5-bots] .chat-to-latest:focus-visible { outline-color: Highlight; }
}
[data-p5-bots] .approval-summary {
  display: none;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--sp-2);
  border: var(--border-w) solid var(--gold);
  background: var(--ink-2);
  padding: var(--sp-1) var(--sp-2);
  color: var(--gold);
  font-weight: 800;
  container-type: inline-size;
}

/* 折叠行：徽标 + 成员名 + 动作沿用卡片标题行；摘要是 .approval-cmd 的单行版，从中间省略 */
[data-p5-bots] .approval-summary-who,
[data-p5-bots] .approval-summary-action {
  font-size: 13px;
  font-weight: 800;
  color: var(--ivory);
  white-space: nowrap;
}

[data-p5-bots] .approval-summary-detail {
  display: flex;
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 400;
  color: var(--gold);
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-subtle);
  padding: 2px var(--sp-2);
}

[data-p5-bots] .approval-summary-prefix { flex: 0 0 auto; }
[data-p5-bots] .approval-summary-head {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 结尾的文件名不参与收缩：省略只发生在中间一段 */
[data-p5-bots] .approval-summary-tail { flex: 0 0 auto; }
[data-p5-bots] .approval-summary-count { white-space: nowrap; }

[data-p5-bots] .approval-summary button { flex: 0 0 auto; order: 1; }

/* 行宽放不下时折成两行：第一行徽标、成员名、动作和按钮，第二行是占满宽度的摘要 */
@container (max-width: 620px) {
  [data-p5-bots] .approval-summary button { order: 0; margin-left: auto; }
  [data-p5-bots] .approval-summary-detail { flex: 1 1 240px; }
}
[data-p5-bots] .approval-list {
  display: grid;
  gap: var(--sp-2);
  overflow: auto;
  max-height: min(34vh, 300px);
}

[data-p5-bots] .approval-dock {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-4);
  background: var(--ink-2);
  border: var(--border-w) solid var(--gold);
  box-shadow: 4px 4px 0 var(--ink-deep);
  flex-wrap: wrap;
}

[data-p5-bots] .approval-left {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-width: 0;
  flex: 1;
}

[data-p5-bots] .approval-copy {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  min-width: 0;
}

[data-p5-bots] .approval-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 800;
  color: var(--ivory);
}

[data-p5-bots] .approval-cmd {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--gold);
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-subtle);
  padding: 2px var(--sp-2);
  word-break: break-all;
  white-space: pre-wrap;
}

[data-p5-bots] .approval-btns { display: flex; align-items: center; gap: var(--sp-2); }

/* 展开的 @ 补全菜单 */
[data-p5-bots] .mention-popover {
  background: var(--ink-2);
  border: var(--border-w) solid var(--ivory);
  box-shadow: 5px 5px 0 var(--ink-deep);
  max-width: 440px;
  max-height: 280px;
  overflow-y: auto;
}

[data-p5-bots] .mention-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-1) var(--sp-3);
  background: var(--ink-deep);
  border-bottom: var(--border-w) solid var(--line-subtle);
  font-size: 12px;
  color: var(--text-muted);
}

[data-p5-bots] .mention-list { display: flex; flex-direction: column; }

[data-p5-bots] .mention-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  background: transparent;
  border: none;
  border-bottom: var(--border-w) solid var(--line-subtle);
  text-align: left;
  width: 100%;
}

[data-p5-bots] .mention-option:last-child { border-bottom: none; }

[data-p5-bots] .mention-option.is-active {
  background: var(--ink-0);
  outline: var(--border-w) solid var(--gold);
  outline-offset: -2px;
}

[data-p5-bots] .mention-opt-left { display: flex; align-items: center; gap: var(--sp-2); }
[data-p5-bots] .mention-opt-name { font-weight: 800; font-size: 13px; color: var(--ivory); }
[data-p5-bots] .mention-option.is-active .mention-opt-name { color: var(--gold); }
[data-p5-bots] .mention-opt-hint { font-size: 12px; color: var(--text-muted); white-space: nowrap; }

[data-p5-bots] .skill-popover {
  width: 100%;
  max-width: none;
  max-height: 320px;
  overflow-y: auto;
}

[data-p5-bots] .skill-pop-head { position: sticky; top: 0; z-index: 1; gap: var(--sp-2); }
[data-p5-bots] .skill-refresh { margin-left: auto; }

[data-p5-bots] .skill-option { align-items: flex-start; }
[data-p5-bots] .skill-opt-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; overflow: hidden; }
[data-p5-bots] .skill-opt-name { font-weight: 800; font-size: 13px; color: var(--ivory); }
[data-p5-bots] .skill-option.is-active .skill-opt-name { color: var(--gold); }
[data-p5-bots] .skill-opt-desc {
  display: block;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[data-p5-bots] .skill-opt-tag {
  flex: none;
  font-size: 11px;
  color: var(--text-muted);
  border: var(--border-w) solid var(--line-subtle);
  padding: 1px 6px;
  white-space: nowrap;
}
[data-p5-bots] .skill-note {
  padding: var(--sp-2) var(--sp-3);
  color: var(--text-muted);
  font-size: 13px;
}

[data-p5-bots] .skill-group-head {
  padding: var(--sp-1) var(--sp-3);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
  background: var(--ink-deep);
  border-bottom: var(--border-w) solid var(--line-subtle);
}

[data-p5-bots] .skill-group-note { padding-top: var(--sp-1); padding-bottom: var(--sp-1); }
[data-p5-bots] .skill-sigil-hint { border-top: var(--border-w) solid var(--line-subtle); }

[data-p5-bots] .skill-opt-hint {
  display: block;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

[data-p5-bots] .cli-opt-tag { color: var(--text-secondary); border-color: var(--line-strong); }

[data-p5-bots] .cli-command-chip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-2) var(--sp-1) var(--sp-3);
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--ink-1);
  border: var(--border-w) solid var(--line-subtle);
}
[data-p5-bots] .skill-token {
  display: inline-block;
  font-weight: 800;
  color: var(--gold);
  border: var(--border-w) solid var(--gold);
  padding: 0 4px;
  margin: 0 1px;
  line-height: 1.4;
}

/* 输入框 */
[data-p5-bots] .composer-box {
  position: relative;
  background: var(--ink-1);
  border: var(--border-w) solid var(--ivory);
  padding: var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

[data-p5-bots] .composer-textarea {
  width: 100%;
  min-height: 56px;
  max-height: none;
  resize: none;
  overflow-y: auto;
  border: none;
  background: transparent;
  color: var(--ivory);
  font-size: 14px;
  line-height: 1.5;
  outline: none;
  padding: 0;
}

[data-p5-bots] .composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding-top: var(--sp-2);
  border-top: var(--border-w) solid var(--line-subtle);
  flex-wrap: wrap;
}

[data-p5-bots] .composer-bar-left,
[data-p5-bots] .composer-bar-right {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}

[data-p5-bots] .reply-mode-select {
  width: auto;
  padding: var(--sp-1) var(--sp-3);
  font-size: 12px;
  font-weight: 700;
}

[data-p5-bots] .composer-bar-left, [data-p5-bots] .composer-bar-right { min-width: 0; }
[data-p5-bots] .reply-mode-select { max-width: 100%; }
[data-p5-bots] .member-model-toggle, [data-p5-bots] .composer-model-toggle { cursor: pointer; }
[data-p5-bots] .member-model-toggle:hover, [data-p5-bots] .composer-model-toggle:hover { border-color: var(--gold); }
[data-p5-bots] .member-row-foot .member-model-toggle .rt-val,
[data-p5-bots] .dm-profile-field .member-model-toggle .rt-val {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
}
[data-p5-bots] .member-model-toggle.is-unavailable { color: var(--text-muted); border-color: var(--line-subtle); }
[data-p5-bots] .model-caret { flex: none; align-self: center; padding-right: var(--sp-2); color: var(--gold); }
[data-p5-bots] .chat-model-picker {
  position: absolute;
  z-index: 7;
  right: var(--sp-3);
  bottom: calc(100% + var(--sp-2));
  width: min(320px, calc(100% - 2 * var(--sp-3)));
  max-height: var(--model-picker-room, 60dvh);
  overflow: auto;
  overscroll-behavior: contain;
  padding: var(--sp-3);
  border: var(--border-w) solid var(--gold);
  background: var(--ink-0);
  box-shadow: 4px 4px 0 var(--ink-1);
}
[data-p5-bots] .chat-model-picker-head { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); margin-bottom: var(--sp-2); }
[data-p5-bots] .chat-model-picker-list, [data-p5-bots] .member-model-fields { display: grid; gap: var(--sp-2); }
[data-p5-bots] .chat-model-picker-list button { width: 100%; text-align: left; min-height: 28px; }
[data-p5-bots] .member-model-fields select { min-width: 0; width: 100%; }
[data-p5-bots] .member-model-error { color: var(--crimson-bright); }

[data-p5-bots] .chat-error-banner {
  padding: var(--sp-2) var(--sp-3);
  background: var(--crimson-bright);
  color: var(--ink-0);
  font-weight: 800;
  font-size: 13px;
}

/* 右栏：成员列表 / 私聊档案速览 */
[data-p5-bots] .member-col {
  background: var(--ink-1);
  padding: var(--sp-4) var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  overflow-y: auto;
  min-height: 0;
  min-width: 0;
}

[data-p5-bots] .member-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  flex-wrap: wrap;
}

[data-p5-bots] .member-list { display: flex; flex-direction: column; gap: var(--sp-2); }

[data-p5-bots] .member-row {
  padding: var(--sp-2);
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-subtle);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

[data-p5-bots] .member-row.is-needs { border-color: var(--gold); }
[data-p5-bots] .member-row-top { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
[data-p5-bots] .member-row-name {
  font-weight: 800;
  font-size: 13px;
  color: var(--ivory);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
[data-p5-bots] .member-row-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-1); flex-wrap: wrap; }

[data-p5-bots] .member-dm-link {
  flex: 0 0 auto;
  padding: 2px 6px;
  font-size: 11px;
  font-weight: 700;
  border: 1px solid var(--line-strong);
  background: var(--ink-1);
  color: var(--text-secondary);
}

[data-p5-bots] .member-dm-link:hover {
  border-color: var(--gold);
  color: var(--gold);
}

[data-p5-bots] .dm-profile-card {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-3);
  background: var(--ink-0);
  border: var(--border-w) solid var(--line-subtle);
}

[data-p5-bots] .dm-profile-hero {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}

[data-p5-bots] .dm-profile-ident {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  min-width: 0;
  flex: 1;
}

[data-p5-bots] .dm-profile-name-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
}

[data-p5-bots] .dm-profile-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

[data-p5-bots] .dm-profile-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-muted);
}

[data-p5-bots] .dm-profile-val {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

/* 统一指针拖拽分割条 */
[data-p5-bots] .p5-resize-handle {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  user-select: none;
  background: transparent;
  z-index: 4;
  flex: 0 0 auto;
}

[data-p5-bots] .p5-resize-handle.is-col {
  width: 6px;
  height: 100%;
  cursor: col-resize;
}

[data-p5-bots] .p5-resize-handle.is-row {
  width: 100%;
  height: 6px;
  cursor: row-resize;
}

[data-p5-bots] .p5-resize-handle::before {
  content: "";
  position: absolute;
  background: var(--line-subtle);
  transition: background var(--dur-fast) var(--ease-snap);
}

[data-p5-bots] .p5-resize-handle.is-col::before {
  top: 0;
  bottom: 0;
  left: 2px;
  width: 2px;
}

[data-p5-bots] .p5-resize-handle.is-row::before {
  left: 0;
  right: 0;
  top: 2px;
  height: 2px;
}

[data-p5-bots] .p5-resize-grip {
  position: relative;
  z-index: 1;
  background: var(--line-strong);
  transition: background var(--dur-fast) var(--ease-snap);
}

[data-p5-bots] .p5-resize-handle.is-col .p5-resize-grip {
  width: 2px;
  height: 28px;
}

[data-p5-bots] .p5-resize-handle.is-row .p5-resize-grip {
  width: 28px;
  height: 2px;
}

[data-p5-bots] .p5-resize-handle:hover::before,
[data-p5-bots] .p5-resize-handle:focus-visible::before,
[data-p5-bots] .p5-resize-handle.is-dragging::before,
[data-p5-bots] .p5-resize-handle:hover .p5-resize-grip,
[data-p5-bots] .p5-resize-handle:focus-visible .p5-resize-grip,
[data-p5-bots] .p5-resize-handle.is-dragging .p5-resize-grip {
  background: var(--gold);
}

html[data-p5-resizing="col"],
html[data-p5-resizing="col"] * {
  cursor: col-resize !important;
  user-select: none !important;
}

html[data-p5-resizing="row"],
html[data-p5-resizing="row"] * {
  cursor: row-resize !important;
  user-select: none !important;
}

/* 建群与群管理弹窗（Portal 至 document.body，严格限定在 [data-p5-bots-modal] 避免影响名册 dialog.p5-modal） */
[data-p5-bots-modal] {
  width: auto;
  height: auto;
  background: transparent;
  overflow: visible;
  container-type: normal;
}

[data-p5-bots-modal] .modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(14, 11, 18, 0.82);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1200;
  padding: var(--sp-4);
}

[data-p5-bots-modal] .p5-modal {
  width: 100%;
  max-width: 560px;
  background: var(--ink-1);
  border: var(--border-w) solid var(--crimson);
  box-shadow: 8px 8px 0 var(--ink-deep);
  display: flex;
  flex-direction: column;
  max-height: min(88dvh, 820px);
  overflow: hidden;
}

[data-p5-bots-modal] .modal-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-3) var(--sp-4);
  background: var(--ink-deep);
  border-bottom: var(--border-w) solid var(--line-subtle);
  font-weight: 900;
  font-size: 16px;
}

[data-p5-bots-modal] .modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) var(--ink-0);
  padding: var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}

[data-p5-bots-modal] .session-change-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  padding: 0;
  width: min(420px, calc(100% - 32px));
  color: var(--text-primary);
}
[data-p5-bots-modal] .session-change-dialog:not([open]) { display: none; }
[data-p5-bots-modal] .session-change-dialog::backdrop { background: rgba(14, 11, 18, 0.82); }
[data-p5-bots-modal] .session-change-options { display: grid; gap: 8px; border: 1px solid var(--line-strong); }
[data-p5-bots-modal] .session-change-options label { display: flex; align-items: center; gap: 8px; }
[data-p5-bots-modal] .session-change-options input { accent-color: var(--crimson-bright); }
[data-p5-bots-modal] .session-restore-row { display: flex; flex-wrap: wrap; gap: 8px; }
[data-p5-bots-modal] .session-restore-row select { background: var(--ink-0); color: var(--text-primary); }

[data-p5-bots-modal] .modal-members {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sp-2);
}

[data-p5-bots-modal] .modal-member-opt {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2);
  border: var(--border-w) solid var(--line-subtle);
  background: var(--ink-0);
  cursor: pointer;
  min-width: 0;
}

[data-p5-bots-modal] .modal-member-opt.is-checked {
  border-color: var(--gold);
  background: var(--ink-2);
}

[data-p5-bots-modal] .modal-member-opt.is-removed {
  border-style: dashed;
  border-color: var(--crimson);
  opacity: 0.8;
}

[data-p5-bots-modal] .modal-member-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-bottom: 2px;
}

[data-p5-bots-modal] .modal-member-diff {
  font-size: 10px;
  font-weight: 800;
  padding: 0 4px;
  line-height: 1.4;
  flex-shrink: 0;
  border: 1px solid var(--line-strong);
  color: var(--text-muted);
}

[data-p5-bots-modal] .modal-member-diff.is-existing {
  border-color: var(--line-strong);
  color: var(--text-secondary);
}

[data-p5-bots-modal] .modal-member-diff.is-added {
  border-color: var(--gold);
  color: var(--gold);
}

[data-p5-bots-modal] .modal-member-diff.is-removed {
  border-color: var(--crimson-bright);
  color: var(--crimson-bright);
}

[data-p5-bots-modal] .modal-danger-confirm {
  padding: var(--sp-3);
  border: var(--border-w) solid var(--crimson-bright);
  background: rgba(217, 30, 38, 0.14);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}

[data-p5-bots-modal] .modal-danger-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--ivory);
}

[data-p5-bots-modal] .modal-danger-copy span {
  font-size: 12px;
  color: var(--text-secondary);
}

[data-p5-bots-modal] .modal-danger-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
}

[data-p5-bots-modal] .modal-foot {
  flex: 0 0 auto;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  background: var(--ink-deep);
  border-top: var(--border-w) solid var(--line-subtle);
}

[data-p5-bots-modal] .modal-foot-split {
  justify-content: space-between;
}

[data-p5-bots-modal] .modal-foot-right {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

/* ==========================================================================
   宿主左侧边栏同框挂载：作战群聊 & 成员对话（双主题适配：有/无 P5 主题皆清晰和谐）
   ========================================================================== */
[data-p5-bots-sidebar] {
  display: flex;
  flex-direction: column;
  min-width: 0;
  margin-bottom: 6px;
  color: var(--dsw-alias-label-primary, #f4efe2);
  font-size: 13px;
  line-height: 20px;
}

[data-p5-bots-sidebar] *,
[data-p5-bots-sidebar] *::before,
[data-p5-bots-sidebar] *::after {
  box-sizing: border-box;
}

[data-p5-bots-sidebar] .p5-sb-scroll {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 168px;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}

[data-p5-bots-sidebar] .p5-sb-scroll:hover,
[data-p5-bots-sidebar] .p5-sb-scroll:focus-within {
  scrollbar-color: var(--dsw-alias-border-l2, rgba(160, 152, 172, 0.55)) transparent;
}

[data-p5-bots-sidebar] .p5-sb-scroll::-webkit-scrollbar {
  width: 5px;
}

[data-p5-bots-sidebar] .p5-sb-scroll::-webkit-scrollbar-track {
  background: transparent;
}

[data-p5-bots-sidebar] .p5-sb-scroll::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 3px;
}

[data-p5-bots-sidebar] .p5-sb-scroll:hover::-webkit-scrollbar-thumb,
[data-p5-bots-sidebar] .p5-sb-scroll:focus-within::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-border-l2, rgba(160, 152, 172, 0.55));
}

[data-p5-bots-sidebar] .p5-sb-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

[data-p5-bots-sidebar] .p5-sb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 2px 6px 2px 8px;
  min-height: 26px;
}

[data-p5-bots-sidebar] .p5-sb-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #a79eb3);
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  padding: 2px 0;
  cursor: pointer;
  text-align: left;
}

[data-p5-bots-sidebar] .p5-sb-toggle:hover {
  color: var(--dsw-alias-label-primary, #f4efe2);
}

[data-p5-bots-sidebar] .p5-sb-caret {
  width: 12px;
  font-size: 11px;
  text-align: center;
  flex: none;
}

[data-p5-bots-sidebar] .p5-sb-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-p5-bots-sidebar] .p5-sb-count {
  font-size: 11px;
  opacity: 0.72;
  font-weight: 600;
}

[data-p5-bots-sidebar] .p5-sb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--dsw-radius-sm, 4px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #c5bdd0);
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  flex: none;
}

[data-p5-bots-sidebar] .p5-sb-icon-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--dsw-alias-label-primary, #f4efe2);
}

[data-p5-bots-sidebar] .p5-sb-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

[data-p5-bots-sidebar] .p5-sb-row {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 32px;
  border-radius: var(--dsw-radius-md, 6px);
  transition: background-color 120ms ease;
}

[data-p5-bots-sidebar] .p5-sb-handle {
  position: absolute;
  left: 1px;
  top: 50%;
  z-index: 1;
  transform: translateY(-50%);
  width: 14px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: #f4efe2;
  opacity: 0;
  z-index: 2;
  cursor: grab;
}

[data-p5-bots-sidebar] .p5-sb-handle::before {
  content: '';
  display: block;
  width: 8px;
  height: 12px;
  margin: 5px auto 0;
  background-image: radial-gradient(circle, #f4efe2 1px, transparent 1.4px);
  background-size: 4px 4px;
  background-repeat: repeat;
}

[data-p5-bots-sidebar] .p5-sb-row:hover .p5-sb-handle,
[data-p5-bots-sidebar] .p5-sb-row:focus-within .p5-sb-handle,
[data-p5-bots-sidebar] .p5-sb-row.is-dragging .p5-sb-handle {
  opacity: 0.9;
}

[data-p5-bots-sidebar] .p5-sb-drop-line {
  height: 2px;
  margin: 0 8px;
  background: #ff2c35;
  pointer-events: none;
}

[data-p5-bots-sidebar] .p5-sb-row:hover,
[data-p5-bots-sidebar] .p5-sb-row:focus-within {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.06));
}

[data-p5-bots-sidebar] .p5-sb-row.is-active {
  background: var(--dsw-specific-sidebar-nav-item-active, var(--dsw-alias-interactive-bg-hover, rgba(217, 30, 38, 0.16)));
  box-shadow: inset 2px 0 0 #f5d98a;
}

[data-p5-bots-sidebar] .p5-sb-row.is-dragging {
  z-index: 2;
  background: #25202b;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.35);
}

[data-p5-bots-sidebar] .p5-sb-row.is-dragging::before {
  content: '';
  position: absolute;
  left: 0;
  top: 3px;
  bottom: 3px;
  width: 3px;
  background: #d91e26;
}

[data-p5-bots-sidebar] .p5-sb-row-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 4px 10px 4px 16px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary, #f4efe2);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

[data-p5-bots-sidebar] .p5-sb-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

[data-p5-bots-sidebar] .p5-sb-row.is-active .p5-sb-row-name {
  font-weight: 700;
}

[data-p5-bots-sidebar] .p5-sb-row-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-secondary, #9a92a6));
  flex: none;
}

[data-p5-bots-sidebar] .p5-sb-row:hover .p5-sb-row-meta,
[data-p5-bots-sidebar] .p5-sb-row:focus-within .p5-sb-row-meta {
  opacity: 0;
}

[data-p5-bots-sidebar] .p5-sb-row-actions {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 100ms ease;
}

[data-p5-bots-sidebar] .p5-sb-row:hover .p5-sb-row-actions,
[data-p5-bots-sidebar] .p5-sb-row:focus-within .p5-sb-row-actions {
  opacity: 1;
  pointer-events: auto;
}

[data-p5-bots-sidebar] .p5-sb-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--dsw-radius-sm, 4px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #c5bdd0);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

[data-p5-bots-sidebar] .p5-sb-action-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.12));
  color: var(--dsw-alias-label-primary, #f4efe2);
}

[data-p5-bots-sidebar] .p5-sb-action-btn.is-danger:hover {
  color: #ff4d57;
}

[data-p5-bots-sidebar].is-reordering .p5-sb-row:not(.is-dragging):not(.is-active):hover,
[data-p5-bots-sidebar].is-reordering .p5-sb-row:not(.is-dragging):not(.is-active):focus-within {
  background: transparent;
}

[data-p5-bots-sidebar].is-reordering .p5-sb-row:not(.is-dragging):hover .p5-sb-handle,
[data-p5-bots-sidebar].is-reordering .p5-sb-row:not(.is-dragging):focus-within .p5-sb-handle,
[data-p5-bots-sidebar].is-reordering .p5-sb-row .p5-sb-row-actions,
[data-p5-bots-sidebar].is-reordering .p5-sb-row:hover .p5-sb-row-actions,
[data-p5-bots-sidebar].is-reordering .p5-sb-row:focus-within .p5-sb-row-actions,
[data-p5-bots-sidebar].is-reordering .p5-sb-row.is-dragging .p5-sb-action-btn.is-danger {
  opacity: 0;
  pointer-events: none;
}

[data-p5-bots-sidebar].is-settling .p5-sb-row:not(.is-active):hover,
[data-p5-bots-sidebar].is-settling .p5-sb-row:not(.is-active):focus-within {
  background: transparent;
}

[data-p5-bots-sidebar].is-settling .p5-sb-row:hover .p5-sb-handle,
[data-p5-bots-sidebar].is-settling .p5-sb-row:focus-within .p5-sb-handle,
[data-p5-bots-sidebar].is-settling .p5-sb-row:hover .p5-sb-row-actions,
[data-p5-bots-sidebar].is-settling .p5-sb-row:focus-within .p5-sb-row-actions {
  opacity: 0;
  pointer-events: none;
}

[data-p5-bots-sidebar] .p5-sb-dot {
  width: 7px;
  height: 7px;
  flex: none;
  display: inline-block;
  background: var(--dsw-alias-label-caption, #9a92a6);
  opacity: 0.6;
  transform: skewX(-8deg);
}

[data-p5-bots-sidebar] .p5-sb-dot.is-working {
  background: #f4efe2;
  opacity: 1;
  box-shadow: 0 0 0 2px rgba(217, 30, 38, 0.65);
}

[data-p5-bots-sidebar] .p5-sb-dot.is-approval {
  background: #f5d98a;
  opacity: 1;
  transform: rotate(45deg);
}

[data-p5-bots-sidebar] .p5-sb-dot.is-queued {
  background: transparent;
  border: 1.5px dashed var(--dsw-alias-label-secondary, #c5bdd0);
  opacity: 0.9;
}

[data-p5-bots-sidebar] .p5-sb-dot.is-paused {
  opacity: 0.35;
}

[data-p5-bots-sidebar] .p5-sb-badge.is-approval {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  font-size: 10px;
  font-weight: 800;
  background: #f5d98a;
  color: #18151c;
  flex: none;
}

[data-p5-bots-sidebar] .p5-sb-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

[data-p5-bots-sidebar] .mask-frame {
  position: relative;
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  background: #1a1620;
  border: 1px solid var(--dsw-alias-border-l2, rgba(244, 239, 226, 0.5));
  transform: skewX(-8deg);
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

[data-p5-bots-sidebar] .mask-frame.is-selected {
  border-color: #f5d98a;
}

[data-p5-bots-sidebar] .mask-upload-img,
[data-p5-bots-sidebar] .p5-portrait-sprite {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  transform: skewX(8deg) scale(1.12);
}

[data-p5-bots-sidebar] .mask-upload-img {
  position: relative;
  z-index: 1;
}

[data-p5-bots-sidebar] .p5-portrait-sprite {
  background-color: #685b67;
}

[data-p5-bots-sidebar] .p5-neutral-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  background: #231e2b;
  color: #f4efe2;
  font-weight: 800;
  font-size: 10px;
  line-height: 1;
  transform: skewX(8deg);
  user-select: none;
}

[data-p5-bots-sidebar] .p5-upload-fallback {
  position: absolute;
  inset: 0;
  z-index: 0;
}

[data-p5-bots-sidebar] .p5-sb-empty {
  padding: 2px 8px;
}

[data-p5-bots-sidebar] .p5-sb-empty-btn {
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: 1px dashed var(--dsw-alias-border-l2, rgba(160, 152, 172, 0.35));
  border-radius: var(--dsw-radius-sm, 4px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #a79eb3);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

[data-p5-bots-sidebar] .p5-sb-empty-btn:hover {
  border-color: var(--dsw-alias-label-primary, #f4efe2);
  color: var(--dsw-alias-label-primary, #f4efe2);
}

[data-p5-bots-sidebar] .p5-sb-resize-handle {
  position: relative;
  width: 100%;
  height: 6px;
  margin-top: 4px;
  cursor: row-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  user-select: none;
}

[data-p5-bots-sidebar] .p5-sb-resize-handle::before {
  content: "";
  position: absolute;
  left: 6px;
  right: 6px;
  top: 2px;
  height: 2px;
  background: var(--dsw-alias-border-l1, rgba(140, 132, 152, 0.28));
  transition: background 120ms ease;
}

[data-p5-bots-sidebar] .p5-sb-resize-handle .p5-resize-grip {
  position: relative;
  z-index: 1;
  width: 24px;
  height: 2px;
  background: var(--dsw-alias-border-l2, rgba(160, 152, 172, 0.55));
  transition: background 120ms ease;
}

[data-p5-bots-sidebar] .p5-sb-resize-handle:hover::before,
[data-p5-bots-sidebar] .p5-sb-resize-handle:focus-visible::before,
[data-p5-bots-sidebar] .p5-sb-resize-handle.is-dragging::before,
[data-p5-bots-sidebar] .p5-sb-resize-handle:hover .p5-resize-grip,
[data-p5-bots-sidebar] .p5-sb-resize-handle:focus-visible .p5-resize-grip,
[data-p5-bots-sidebar] .p5-sb-resize-handle.is-dragging .p5-resize-grip {
  background: #f5d98a;
}

/* 成员名册占位页（等 M4 合并替换） */


/* 动效 */
@keyframes p5-bots-barber {
  from { background-position: 0 0; }
  to { background-position: 16px 0; }
}

@keyframes p5-bots-speed-pulse {
  0%, 100% { opacity: 0.95; transform: skewX(-24deg) translateX(0); }
  50% { opacity: 0.35; transform: skewX(-24deg) translateX(-4px); }
}

@keyframes p5-bots-stamp-drop {
  0% { transform: scale(1.6) rotate(-14deg); opacity: 0; }
  100% { transform: scale(1) rotate(-6deg); opacity: 1; }
}

@keyframes p5-bots-cursor {
  0%, 49% { opacity: 1; }
  50%, 100% { opacity: 0; }
}

/* 减少动态效果：关闭速度线、斜线、红章与光标动画 */
@media (prefers-reduced-motion: reduce) {
  [data-p5-bots],
  [data-p5-bots] *,
  [data-p5-bots] *::before,
  [data-p5-bots] *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }

  [data-p5-bots] .mask-speedlines {
    display: none !important;
  }

  [data-p5-bots] .stream-cursor {
    opacity: 1 !important;
  }
}

/* 窄窗适配（430px 视口或插件容器 <= 760px）：成员栏与拖拽条隐藏，切换退回顶部下拉 */
@container (max-width: 760px) {
  [data-p5-bots] .p5-topbar { padding: var(--sp-2) var(--sp-3); }
  [data-p5-bots] .chat-layout { grid-template-columns: 1fr; }
  [data-p5-bots] .group-col,
  [data-p5-bots] .member-col,
  [data-p5-bots] .member-col-resize-handle,
  [data-p5-bots] .stage-right-toggle { display: none; }
  [data-p5-bots] .mobile-group-select { display: block; width: 100%; }
  [data-p5-bots] .stage-header { padding: var(--sp-3); gap: var(--sp-3); }
  [data-p5-bots] .stream-content { padding: var(--sp-3); gap: var(--sp-3); }
  [data-p5-bots] .stage-dock { --chat-dock-inset: var(--sp-3); padding-bottom: var(--sp-3); }
  [data-p5-bots] .owner-row { padding-right: var(--sp-3); }
  [data-p5-bots] .owner-row .comic-bubble,
  [data-p5-bots] .turn-bubble-wrap .comic-bubble { max-width: 100%; }
  [data-p5-bots] .turn-card { padding: var(--sp-3); }
  [data-p5-bots] .turn-head,
  [data-p5-bots] .turn-who { flex-wrap: wrap; }
  [data-p5-bots] .turn-bubble-wrap { padding-left: var(--sp-3); }
  [data-p5-bots] .mention-popover { max-width: 100%; }
  [data-p5-bots] .p5-ransom-title .ch { font-size: 18px; padding: 4px 6px; }
  [data-p5-bots] .approval-btns,
  [data-p5-bots] .composer-bar-right { width: 100%; justify-content: flex-end; }
  [data-p5-bots-modal] .modal-members { grid-template-columns: 1fr; }
}

@media (max-width: 680px) {
  [data-p5-bots] .p5-topbar { padding: var(--sp-2) var(--sp-3); }
  [data-p5-bots] .chat-layout { grid-template-columns: 1fr; }
  [data-p5-bots] .group-col,
  [data-p5-bots] .member-col,
  [data-p5-bots] .member-col-resize-handle,
  [data-p5-bots] .stage-right-toggle { display: none; }
  [data-p5-bots] .mobile-group-select { display: block; width: 100%; }
  [data-p5-bots] .stage-header { padding: var(--sp-3); gap: var(--sp-3); }
  [data-p5-bots] .stream-content { padding: var(--sp-3); gap: var(--sp-3); }
  [data-p5-bots] .stage-dock { --chat-dock-inset: var(--sp-3); padding-bottom: var(--sp-3); }
  [data-p5-bots] .owner-row { padding-right: var(--sp-3); }
  [data-p5-bots] .owner-row .comic-bubble,
  [data-p5-bots] .turn-bubble-wrap .comic-bubble { max-width: 100%; }
  [data-p5-bots] .turn-card { padding: var(--sp-3); }
  [data-p5-bots] .turn-head,
  [data-p5-bots] .turn-who { flex-wrap: wrap; }
  [data-p5-bots] .turn-bubble-wrap { padding-left: var(--sp-3); }
  [data-p5-bots] .mention-popover { max-width: 100%; }
  [data-p5-bots] .p5-ransom-title .ch { font-size: 18px; padding: 4px 6px; }
  [data-p5-bots] .approval-btns,
  [data-p5-bots] .composer-bar-right { width: 100%; justify-content: flex-end; }
  [data-p5-bots-modal] .modal-members { grid-template-columns: 1fr; }
}

@container (max-width: 760px) {
  [data-p5-bots] .approval-summary { display: flex; }
  [data-p5-bots] .approval-list[data-expanded="false"] { display: none; }
  [data-p5-bots] .approval-list { margin-top: var(--sp-2); }
}

@media (max-width: 680px), (max-height: 720px) {
  [data-p5-bots] .approval-summary { display: flex; }
  [data-p5-bots] .approval-list[data-expanded="false"] { display: none; }
  [data-p5-bots] .approval-list { margin-top: var(--sp-2); }
}
`

export function ensureBotsStyles() {
  if (typeof document === 'undefined' || !document.head) return
  const css = CHAT_CSS + TASK_CSS
  let styleEl = document.querySelector('style[data-p5-bots-style="true"]')
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.setAttribute('data-p5-bots-style', 'true')
    styleEl.textContent = css
    document.head.appendChild(styleEl)
  } else if (styleEl.textContent !== css) {
    // an older plugin version left its sheet in the page: replace it in place
    styleEl.textContent = css
  }
}
