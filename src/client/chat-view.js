import { assignPortraitMap, cliLabels, isToolFailure, isToolInProgress, permissionLabels } from '../runtime/capabilities.js'
import {
  contextOccupancy,
  formatCacheHitPercent,
  formatExactTokens,
  formatUsagePill,
  normalizeTurnUsage,
  sessionRound,
  usageSourceLabel
} from '../runtime/usage.js'
import { renderJokerAvatar, renderMaskAvatar, useJokerAvatar, useThemeImage, useThemePortraits } from './avatars.js'
import { jokerName } from '../engine/joker.js'
import { createChatScroll, renderReturnToLatest } from './chat-scroll.js'
import { BOTS_CHAT_API, botsJsonFetch, dmBotIdFromGroup, isDmGroup } from './bots-store.js'
import { createFileLink, createRichText } from './file-links.js'
import { createSessionChangeDialog } from './group-modal.js'
import { createTaskPane, renderRuntimeNotice, renderTaskChatEvent } from './task-pane.js'
import {
  applyCliCommandInsert,
  applyMentionInsert,
  applySkillInsert,
  buildMentionCandidates,
  buildSlashMenu,
  buildTimeline,
  deriveBotConcurrency,
  deriveMemberStates,
  detectMentionTrigger,
  detectSlashTrigger,
  formatElapsed,
  bubbleClass,
  formatTimeClock,
  reconcilePickedSkills,
  resolveCliCommandSend,
  resolveNextReplyMode,
  skillMenuTarget,
  statusLabelOf,
  stepMenuIndex,
  summarizeTools,
  tokenizeLine
} from './chat-helpers.js'

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const skillLists = new Map()

function transferFiles(transfer) {
  const files = Array.from(transfer?.files ?? [])
  return files.length ? files : Array.from(transfer?.items ?? [])
    .filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean)
}

function readChatFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取附件失败'))
    reader.readAsDataURL(file)
  })
}

export function createTurnProcess(React, readProcess = (groupId, operationId) =>
  botsJsonFetch(`${BOTS_CHAT_API}/turn-process?${new URLSearchParams({ groupId, operationId })}`)) {
  const { createElement: h, useState, useEffect } = React
  return function TurnProcess({ groupId, operationId, tools = [], toolSummary = null, running, settled }) {
    const [open, setOpen] = useState(false)
    const [result, setResult] = useState(null)
    useEffect(() => {
      if (!open || !settled) return
      let active = true
      setResult(null)
      readProcess(groupId, operationId).then(
        data => {
          if (active) {
            setResult({
              entries: data.entries,
              tools: Array.isArray(data.tools) ? data.tools : null
            })
          }
        },
        () => { if (active) setResult({ failed: true }) }
      )
      return () => { active = false }
    }, [open, settled, groupId, operationId])

    const toolList = Array.isArray(tools) ? tools : []
    const stepTools = settled && Array.isArray(result?.tools) ? result.tools : toolList
    const hasSummary = settled && toolSummary && typeof toolSummary === 'object'
    const summary = hasSummary
      ? { text: toolSummary.count > 0 ? (toolSummary.text ?? '') : '', failed: Boolean(toolSummary.failed) }
      : summarizeTools(toolList, running)
    const hasAnyTools = hasSummary ? toolSummary.count > 0 : toolList.length > 0
    if (!settled && !toolList.length) return null
    const heading = settled ? ['过程', hasAnyTools ? summary.text : ''].filter(Boolean).join(' · ') : summary.text
    const entries = settled ? result?.entries : []
    const byId = new Map(stepTools.map(step => [step.callId, step]))
    function toolRow(step, key) {
      if (!step) return h('div', { key, className: 'tool-step', 'data-process-kind': 'tool' }, '工具调用')
      const autoAllowed = step.autoAllowed || step.status === 'auto-allowed'
      const label = autoAllowed ? `自动允许（${step.permissionLabel || '完全权限'}）`
        : isToolFailure(step.status) ? (step.status === 'denied' ? '已拒绝' : '失败')
          : running && isToolInProgress(step.status) ? '执行中' : '完成'
      return h('div', { key, className: `tool-step ${autoAllowed ? 'is-auto-allowed' : ''}`, 'data-process-kind': 'tool' },
        h('span', null, `${step.name}${step.detail && step.detail !== step.name ? ' ' + step.detail : ''}`),
        h('span', { className: 'tool-step-state' }, label + (step.elapsedMs != null ? ` · ${(step.elapsedMs / 1000).toFixed(1)}s` : '')))
    }
    return h('div', { className: 'tool-trace' },
      h('button', {
        className: 'tool-trace-head' + (summary.failed ? ' is-error' : ''), title: heading,
        type: 'button', 'aria-expanded': open,
        onClick: () => {
          if (open) setResult(null)
          setOpen(!open)
        }
      }, h('span', { className: 'tool-trace-label' }, `${open ? '▾' : '▸'} ${heading}`),
      h('span', { style: { color: 'var(--text-muted)' } }, open ? '收起' : '展开')),
      open && h(React.Fragment, null,
        settled && !result && h('div', { className: 'turn-process-note', role: 'status' }, '正在读取过程…'),
        result?.failed && h('div', { className: 'turn-process-note', role: 'status' }, '过程读取失败，收起后可重新展开重试。'),
        entries && !entries.some(entry => entry.kind === 'reasoning') && settled &&
          h('div', { className: 'turn-process-note' }, '该模型不提供思考过程'),
        ...(entries?.length ? entries.map((entry, index) => {
          if (entry.kind === 'tool') return toolRow(byId.get(entry.callId), index)
          if (entry.kind !== 'reasoning' && entry.kind !== 'process') return null
          const label = entry.kind === 'reasoning' ? (entry.form === 'summary' ? '摘要' : '原文') : '过程话'
          return h('div', { key: index, className: `turn-process-text is-${entry.kind}`, 'data-process-kind': entry.kind },
            h('strong', null, label), h('div', null, entry.text))
        }) : stepTools.map(step => toolRow(step, step.callId)))
      ))
  }
}

// 折叠行摘要：只留 detail 的第一行，分成三段——
// prefix：开头的「【工作区外】」「路径：」「命令：」标签，不缩；
// head：中间部分，放不下时由 CSS 省略；
// tail：最后一个路径分隔符或空格之后的内容（通常是文件名），不缩。detail 还有后续行时末尾加「…」。
function splitApprovalSummary(text) {
  const [first, ...rest] = String(text ?? '').split(/\r?\n/)
  const prefix = first.match(/^(?:【[^】]{1,16}】)?[^\s：/\\]{1,8}：/)?.[0] ?? ''
  const body = first.slice(prefix.length)
  const pathCut = Math.max(body.lastIndexOf('/'), body.lastIndexOf('\\'))
  const cut = Math.max(pathCut, body.lastIndexOf(' '))
  const tail = cut >= 0 && cut < body.length - 1 ? body.slice(cut + 1) : ''
  return {
    prefix,
    head: tail ? body.slice(0, cut + 1) : body,
    tail: tail + (rest.length ? '…' : '')
  }
}

export function createChatView(React, deps = {}) {
  const {
    createElement: h, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore
  } = React
  const { store, layout, ResizeKit, ChatModelBadge, ChatModelSettings, onRender } = deps
  const RichText = createRichText(React)
  const HandoffFileLink = createFileLink(React)
  const SessionChangeDialog = createSessionChangeDialog(React)
  const BoundRichText = (props) => h(RichText, { ...props, tokenizeLine })
  const TaskPane = createTaskPane(React, { ChatModelBadge, store, RichText: BoundRichText })
  const useChatScroll = createChatScroll(React)
  const TurnProcess = createTurnProcess(React)
  const useResizableSize = ResizeKit?.useResizableSize
  const ResizeHandle = ResizeKit?.ResizeHandle
  let nextFileKey = 0
  let pastedImages = { second: -1, count: 0 }

  function ModelBadge({ bot, model, compact = false }) {
    const isPool = model ? model.runtime.startsWith('dsh-') : bot?.runtimeKind === 'pool'
    const cap = isPool ? '◇' : '>_'
    const provider = model?.provider
    const source = model
      ? cliLabels[model.runtime] ?? ({ deepseek: 'DeepSeek', 'deepseek-official': 'DeepSeek 官方',
        'openai-codex': 'ChatGPT' }[provider] ?? provider ?? 'DSH 模型池')
      : bot?.runtimeLabel
    const effortText = !compact && (model?.effortLine?.replace(/ · 主人手调$/u, ' · Joker 手调') || model?.effortLabel || model?.effort)
    const val = [source, !compact && (model?.label ?? model?.id), effortText]
      .filter(Boolean).join(' · ') || 'DSH 模型池'
    return h('span', { className: 'p5-model-tag', title: val },
      h('span', { className: 'rt-cap' }, cap),
      h('span', { className: 'rt-val' }, val)
    )
  }

  function FullAccessBadge() {
    return h('span', {
      className: 'p5-perm-full-tag',
      title: '完全权限：所有命令和改文件自动允许'
    }, '全权')
  }

  function StatusBadge({ status, label }) {
    const text = label ?? statusLabelOf(status)
    if (status === 'running') {
      return h('span', { className: 'status-badge status-working' }, h('i', { className: 'st-stripes' }), text)
    }
    if (status === 'queued') {
      return h('span', { className: 'status-badge status-queued' }, h('i', { className: 'st-ico' }), text)
    }
    if (status === 'needs-you') {
      return h('span', { className: 'status-badge status-needs-you' }, h('i', { className: 'st-ico' }), text)
    }
    if (status === 'error') {
      return h('span', { className: 'status-badge status-error' }, h('span', { 'aria-hidden': true }, '✕'), text)
    }
    if (status === 'paused') {
      return h('span', { className: 'status-badge status-paused' }, h('i', { className: 'st-ico' }), text)
    }
    return h('span', { className: 'status-badge status-idle' }, h('i', { className: 'st-ico' }), text)
  }

  function ContextUsage({ view }) {
    if (!view.known) {
      return h('span', {
        className: 'context-usage is-unknown',
        'data-context-usage': 'unknown'
      }, view.text)
    }
    return h('span', {
      className: 'context-usage ' + view.className,
      'data-context-usage': view.tone,
      title: view.text
    }, view.text)
  }

  function TurnUsageBadge({ usage, runtime }) {
    const norm = useMemo(() => normalizeTurnUsage(usage), [usage])
    const [hovered, setHovered] = useState(false)
    const [pinned, setPinned] = useState(false)
    const [pos, setPos] = useState(null)
    const wrapRef = useRef(null)
    const btnRef = useRef(null)
    const popRef = useRef(null)
    const leaveTimer = useRef(0)
    const open = Boolean(norm) && (pinned || hovered)

    const updatePosition = useCallback(() => {
      const btn = btnRef.current
      if (!btn || typeof window === 'undefined') return
      const rect = btn.getBoundingClientRect()
      const panelWidth = Math.min(280, Math.max(220, window.innerWidth - 24))
      const estHeight = 250
      const placeAbove = rect.bottom + estHeight + 12 > window.innerHeight && rect.top > estHeight + 12
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - panelWidth - 12))
      const top = placeAbove
        ? Math.max(estHeight + 12, Math.min(window.innerHeight - 12, rect.top - 6))
        : Math.max(12, Math.min(window.innerHeight - estHeight - 12, rect.bottom + 6))
      setPos({ left, top, above: placeAbove })
    }, [])

    useEffect(() => {
      if (!open) return undefined
      updatePosition()
      const onResize = () => updatePosition()
      const onScroll = () => {
        if (pinned) updatePosition()
        else setHovered(false)
      }
      const onKeyDown = (e) => {
        if (e.key === 'Escape') {
          setPinned(false)
          setHovered(false)
        }
      }
      const onPointerDown = (e) => {
        if (wrapRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return
        setPinned(false)
        setHovered(false)
      }
      window.addEventListener('resize', onResize)
      window.addEventListener('scroll', onScroll, true)
      document.addEventListener('keydown', onKeyDown)
      document.addEventListener('pointerdown', onPointerDown)
      return () => {
        window.removeEventListener('resize', onResize)
        window.removeEventListener('scroll', onScroll, true)
        document.removeEventListener('keydown', onKeyDown)
        document.removeEventListener('pointerdown', onPointerDown)
      }
    }, [open, pinned, updatePosition])

    useEffect(() => () => clearTimeout(leaveTimer.current), [])

    if (!norm) return null
    const pillText = formatUsagePill(norm)
    if (!pillText) return null
    const cacheHit = formatCacheHitPercent(norm.cacheRead, norm.uncachedInput + norm.cacheRead)
    const sourceText = usageSourceLabel(norm.source ?? runtime)

    const onEnter = () => {
      clearTimeout(leaveTimer.current)
      setHovered(true)
    }
    const onLeave = () => {
      clearTimeout(leaveTimer.current)
      leaveTimer.current = setTimeout(() => setHovered(false), 140)
    }

    return h('span', {
      ref: wrapRef,
      className: 'turn-usage-wrap',
      onMouseEnter: onEnter,
      onMouseLeave: onLeave
    },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'turn-usage-pill' + (open ? ' is-open' : ''),
      'data-turn-usage-pill': 'true',
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      'aria-label': `Token 用量 ${pillText}`,
      onClick: (e) => {
        e.stopPropagation()
        setPinned((v) => !v)
        if (pinned) setHovered(false)
      }
    }, h('span', { className: 'turn-usage-pill-inner' }, pillText)),
    open && pos && h('div', {
      ref: popRef,
      className: 'turn-usage-popover' + (pos.above ? ' is-above' : ''),
      role: 'dialog',
      'aria-label': 'Token 用量',
      'data-turn-usage-popover': 'true',
      style: { left: `${pos.left}px`, top: `${pos.top}px` },
      onMouseEnter: onEnter,
      onMouseLeave: onLeave
    },
    h('div', { className: 'turn-usage-head' },
      h('span', { className: 'turn-usage-title' },
        h('svg', { className: 'turn-usage-ico', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true },
          h('ellipse', { cx: 8, cy: 3.5, rx: 5.5, ry: 2 }),
          h('path', { d: 'M2.5 3.5v4.5c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V3.5' }),
          h('path', { d: 'M2.5 8v4.5c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V8' })
        ),
        'Token 用量'
      ),
      h('span', { className: 'turn-usage-total' }, `${formatExactTokens(norm.total)} tok`)
    ),
    h('div', { className: 'turn-usage-rule', 'aria-hidden': true }),
    h('dl', { className: 'turn-usage-rows' },
      cacheHit !== null && h(React.Fragment, null,
        h('dt', null, '缓存命中'),
        h('dd', null, `${cacheHit}%`)
      ),
      h('dt', null, '未缓存输入'),
      h('dd', null, `${formatExactTokens(norm.uncachedInput)} tok`),
      norm.cacheWrite > 0 && h(React.Fragment, null,
        h('dt', { className: 'turn-usage-sub-dt', title: '已计入未缓存输入' }, '其中写入缓存'),
        h('dd', { className: 'turn-usage-sub-dd', title: '已计入未缓存输入' }, `${formatExactTokens(norm.cacheWrite)} tok`)
      ),
      h('dt', null, '缓存读取'),
      h('dd', null, `${formatExactTokens(norm.cacheRead)} tok`),
      h('dt', { title: norm.reasoning > 0 ? `含推理 ${formatExactTokens(norm.reasoning)} tok` : undefined }, '输出'),
      h('dd', { title: norm.reasoning > 0 ? `含推理 ${formatExactTokens(norm.reasoning)} tok` : undefined }, `${formatExactTokens(norm.output)} tok`)
    ),
    sourceText && h('div', { className: 'turn-usage-source' }, sourceText)))
  }

  function RansomTitle({ text }) {
    const chars = Array.from(text || '作战群聊')
    const styles = ['is-alt-dark', '', 'is-ivory', 'is-tilt', 'is-alt-dark', '']
    return h('h1', { className: 'p5-ransom-title', 'aria-label': text },
      ...chars.map((ch, idx) => h('span', { key: idx, className: ['ch', styles[idx % styles.length]].filter(Boolean).join(' ') }, ch))
    )
  }

  function RunningElapsed({ startedAt }) {
    const [tickNow, setTickNow] = useState(() => Date.now())
    useEffect(() => {
      const id = setInterval(() => setTickNow(Date.now()), 1000)
      return () => clearInterval(id)
    }, [startedAt])
    onRender?.('running-elapsed', startedAt)
    const elapsed = formatElapsed(startedAt, null, tickNow)
    return elapsed ? h('span', { className: 'turn-elapsed' }, `已工作 ${elapsed}`) : null
  }

  const OwnerBubble = memo(function OwnerBubble({ message, memberNames, jokerAvatar, themeBubble, now }) {
    onRender?.('owner-bubble', message?.sequence)
    const sentAt = formatTimeClock(message.createdAt, now)
    return h('div', { className: 'owner-row', 'data-msg-seq': message.sequence },
      h('div', { className: bubbleClass('comic-bubble comic-bubble-owner', themeBubble) },
        h('span', { className: 'comic-speaker-chip is-you' }, '团长 · ' + jokerName),
        h('svg', { className: 'comic-bubble-tail-right', viewBox: '0 0 14 18', 'aria-hidden': true },
          h('polygon', { points: '0,2 14,0 0,16', fill: '#f4efe2' }),
          h('polygon', { points: '0,4 10,3 0,13', fill: '#110e15' })
        ),
        h('div', null, h(BoundRichText, { text: message.text, memberNames, skillTokens: (message.skills ?? []).map(skill => skill.token).filter(Boolean) })),
        message.attachments?.length > 0 && h('div', { className: 'msg-attachments' },
          ...message.attachments.map((att) => att.isImage
            ? h('a', { key: att.id, className: 'att-thumb', href: att.url, target: '_blank', rel: 'noreferrer' },
                h('img', { src: att.url, alt: att.name }),
                h('span', { style: { fontSize: '11px', color: 'var(--text-muted)' } }, att.name)
              )
            : h('a', { key: att.id, className: 'att-chip', href: att.url, download: att.name }, '📎 ', att.name)
          )
        ),
        sentAt && h('div', { className: 'msg-meta-time' }, sentAt)
      ),
      renderJokerAvatar(h, jokerAvatar)
    )
  })

  const TurnCard = memo(function TurnCard({
    turn,
    message,
    streamText,
    bot,
    portraitIndex,
    themePortraits,
    themeBubble,
    memberNames,
    now,
    isDm,
    groupId,
    botLoad,
    round,
    globalDefault,
    retrySource,
    onStopBot,
    onRetry,
    onQuickMention
  }) {
    onRender?.('turn-card', turn?.operationId ?? message?.sequence, turn?.status ?? 'completed')
    const [retrying, setRetrying] = useState(false)
    const [loadTipOpen, setLoadTipOpen] = useState(false)
    const status = turn?.status ?? 'completed'
    const isRunning = status === 'running'
    const isQueued = status === 'queued'
    const isError = status === 'error'
    const botId = bot?.id ?? turn?.botId ?? message?.author?.id
    const name = bot?.name ?? turn?.botName ?? message?.author?.name ?? '成员'
    const load = deriveBotConcurrency(botLoad, botId, groupId)
    const bodyText = isRunning ? (streamText ?? turn?.streamText ?? '') : (message?.text ?? turn?.streamText ?? '')
    const tools = turn?.tools ?? []
    const settled = status === 'completed' || status === 'quiet' || status === 'error' || status === 'stopped'
    const elapsed = isRunning ? '' : formatElapsed(turn?.startedAt, turn?.endedAt, now)
    const hasBubble = Boolean(bodyText || isRunning)
    // Finished time: the turn's endedAt, else this reply's createdAt; old rows have neither and stay blank.
    const endedClock = isRunning || isQueued ? '' : formatTimeClock(turn?.endedAt ?? message?.createdAt, now)
    const contextView = contextOccupancy(turn?.usage, {
      runtime: turn?.model?.runtime ?? bot?.selection?.runtime,
      round,
      override: bot?.contextLimit,
      globalDefault
    })

    const cardClass = [
      'turn-card',
      isRunning ? 'is-streaming' : '',
      isQueued ? 'is-queued' : '',
      isError ? 'is-error' : ''
    ].filter(Boolean).join(' ')

    return h('article', {
      className: cardClass,
      'data-turn-op': turn?.operationId ?? '',
      'data-turn-bot': turn?.botId ?? message?.author?.id ?? '',
      'data-turn-status': status,
      'data-timeline-sequence': turn?.timelineSequence ?? message?.timelineSequence
    },
    h('div', { className: 'turn-head' },
      h('div', { className: 'turn-who' },
        renderMaskAvatar(h, {
          avatar: bot?.avatar, botId, name, portraitIndex, themePortraits, working: isRunning,
          loadText: load.badgeText, loadTitle: load.tooltip,
          loadTipOpen, onLoadEnter: () => setLoadTipOpen(true), onLoadLeave: () => setLoadTipOpen(false)
        }),
        h('span', { className: 'turn-name' }, name),
        bot?.permission === 'full-access' && h(FullAccessBadge),
        h(ModelBadge, { bot, model: turn?.model }),
        h(StatusBadge, { status, label: status === 'completed' ? '已完成' : undefined }),
        !hasBubble && endedClock && h('span', { className: 'turn-ended-time', title: '结束时间' }, endedClock),
        isQueued && load.waitingText && h('span', {
          className: 'turn-elapsed', 'data-turn-waiting': botId ?? '', title: load.tooltip
        }, load.waitingText),
        isRunning
          ? (turn?.startedAt != null && h(RunningElapsed, { startedAt: turn.startedAt }))
          : (elapsed && h('span', { className: 'turn-elapsed' }, `用时 ${elapsed}`)),
        h(TurnUsageBadge, { usage: turn?.usage, runtime: turn?.model?.runtime ?? bot?.selection?.runtime }),
        h(ContextUsage, { view: contextView })
      ),
      h('div', { className: 'turn-actions' },
        (isRunning || isQueued) && h('button', {
          className: 'p5-btn p5-btn-sm',
          type: 'button',
          onClick: () => onStopBot(turn.botId, isQueued)
        }, h('span', null, isQueued ? '取消排队' : '停止')),
        isError && !turn.retriedBy && h('button', {
          className: 'p5-btn p5-btn-sm', type: 'button', disabled: retrying,
          onClick: async () => {
            setRetrying(true)
            try { await onRetry(turn.operationId) }
            finally { setRetrying(false) }
          }
        }, h('span', null, '重试')),
        !isDm && !isQueued && h('button', {
          className: 'p5-btn p5-btn-sm p5-btn-ghost',
          type: 'button',
          onClick: () => onQuickMention(name)
        }, h('span', null, '@ 回复'))
      )
    ),
    (turn?.retryOf || turn?.retriedBy) && h('div', { className: 'turn-retry-note' },
      turn.retryOf && h('span', null, retrySource ? `重试自回合 #${retrySource}` : '重试自早前回合'),
      turn.retriedBy && h('span', null, '已重试')),
    turn?.noPublicReply === true && h('div', { className: 'turn-process-note' }, '无公开回复'),
    turn?.operationId && h(TurnProcess, {
      key: `${groupId}:${turn.operationId}`, groupId, operationId: turn.operationId,
      tools, toolSummary: turn?.toolSummary ?? null, running: isRunning, settled
    }),
    isQueued && h('div', { style: { fontSize: '13px', color: 'var(--text-secondary)' } },
      '排队等待上一回合完成后自动开始…'
    ),
    isError && h('div', { style: { fontSize: '13px', color: 'var(--crimson-bright)', fontWeight: 700 } },
      turn?.error || '回合执行失败'
    ),
    status === 'stopped' && !bodyText && h('div', { style: { fontSize: '13px', color: 'var(--text-muted)' } },
      '本回合已由 Joker 停止。'
    ),
    (bodyText || isRunning) && h('div', { className: 'turn-bubble-wrap' },
      h('div', { className: bubbleClass('comic-bubble', themeBubble) },
        h('span', { className: 'comic-speaker-chip is-bot' }, isRunning ? `${name} · 流式输出` : name),
        h('svg', { className: 'comic-bubble-tail-left', viewBox: '0 0 14 18', 'aria-hidden': true },
          h('polygon', { points: '14,2 0,0 14,16', fill: '#f4efe2' }),
          h('polygon', { points: '14,4 4,3 14,13', fill: '#110e15' })
        ),
        h(BoundRichText, { text: bodyText, memberNames, streaming: isRunning }),
        endedClock && h('div', { className: 'msg-meta-time' }, endedClock)
      )
    ),
    contextView.known && h('span', {
      className: 'context-usage-bar ' + contextView.className,
      'data-context-bar': contextView.tone,
      'aria-hidden': 'true'
    }, h('span', { style: { width: contextView.percent + '%' } }))
    )
  })

  function ApprovalPanel({ requests, bots, portraitMap, themePortraits, onAnswer, focused }) {
    const [expanded, setExpanded] = useState(false)
    const panel = useRef(null)
    useEffect(() => {
      if (!focused) return undefined
      setExpanded(true)
      const frame = requestAnimationFrame(() => {
        const card = panel.current?.querySelector('[data-approval-id="' + CSS.escape(focused.id) + '"]')
        card?.scrollIntoView({ block: 'nearest' })
        card?.querySelector('button')?.focus({ preventScroll: true })
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          card?.animate([{ opacity: .5 }, { opacity: 1 }], { duration: 400 })
        }
      })
      return () => cancelAnimationFrame(frame)
    }, [focused])
    const first = requests[0]
    const summary = splitApprovalSummary(first.detail || first.tool)
    return h('section', { 'aria-label': '待审批', ref: panel },
      h('div', { className: 'approval-summary' },
        h(StatusBadge, { status: 'needs-you', label: '等你决定' }),
        h('span', { className: 'approval-summary-who' }, bots.get(first.botId)?.name ?? first.botId),
        h('span', { className: 'approval-summary-action' }, `请求执行 ${first.tool || '工具'}`),
        // 按钮写在摘要前面：窄屏折成两行时留在第一行，宽屏靠 order 排回最右。
        h('button', {
          type: 'button',
          className: 'p5-btn p5-btn-sm',
          'aria-expanded': expanded,
          'aria-controls': 'p5-approval-list',
          onClick: () => setExpanded(value => !value)
        }, h('span', null, expanded ? '收起' : '展开')),
        h('span', { className: 'approval-summary-detail', title: first.detail || first.tool || '' },
          summary.prefix && h('span', { className: 'approval-summary-prefix' }, summary.prefix),
          h('span', { className: 'approval-summary-head' }, summary.head),
          summary.tail && h('span', { className: 'approval-summary-tail' }, summary.tail)
        ),
        requests.length > 1 && h('span', { className: 'approval-summary-count' }, `共 ${requests.length} 项`)
      ),
      h('div', { id: 'p5-approval-list', className: 'approval-list', 'data-expanded': expanded },
        ...requests.map(appr => {
          const bot = bots.get(appr.botId)
          return h('div', { key: appr.id, className: 'approval-dock', 'data-approval-id': appr.id,
            'data-approval-focused': focused?.id === appr.id || undefined },
            h('div', { className: 'approval-left' },
              renderMaskAvatar(h, { avatar: bot?.avatar, botId: appr.botId, name: bot?.name ?? appr.botId, portraitIndex: portraitMap.get(appr.botId), themePortraits, size: 'sm', selected: true }),
              h('div', { className: 'approval-copy' },
                h('div', { className: 'approval-title' },
                  h(StatusBadge, { status: 'needs-you', label: '等你决定' }),
                  h('span', null, bot?.name ?? appr.botId),
                  h(ModelBadge, { bot, compact: true }),
                  h('span', null, `请求执行 ${appr.tool || '工具'}`)
                ),
                h('div', { className: 'approval-cmd' }, appr.detail || appr.tool)
              )
            ),
            h('div', { className: 'approval-btns' },
              h('button', {
                type: 'button',
                className: 'p5-btn p5-btn-primary p5-btn-sm',
                onClick: () => onAnswer(appr.id, 'allow-once')
              }, h('span', null, '允许一次')),
              h('button', {
                type: 'button',
                className: 'p5-btn p5-btn-sm',
                onClick: () => onAnswer(appr.id, 'deny')
              }, h('span', null, '拒绝')),
              appr.canCancelForSteer && h('button', {
                type: 'button', className: 'p5-btn p5-btn-sm',
                onClick: () => onAnswer(appr.id, 'cancel-for-steer')
              }, h('span', null, '中断后续跑'))
            )
          )
        })
      )
    )
  }

  const ChatComposer = memo(function ChatComposer({
    group,
    groupId,
    isDm,
    dmBot,
    dmBotId,
    dmName,
    members,
    botsById,
    portraitMap,
    themePortraits,
    memberStates,
    botLoad,
    composerHeight,
    effortOverrides,
    modelPicker,
    modelToggleRef,
    modelPickerRef,
    openModelPicker,
    closeModelPicker,
    setModelPicker,
    onReplyModeChange,
    onStopAll,
    onError,
    apiRef
  }) {
    const [cursorPos, setCursorPos] = useState(0)
    const [mentionIndex, setMentionIndex] = useState(0)
    const [mentionDismissed, setMentionDismissed] = useState(false)
    const [menuIndex, setMenuIndex] = useState(0)
    const [skillDismissed, setSkillDismissed] = useState(false)
    const [skillCatalog, setSkillCatalog] = useState(null)
    const [skillLoading, setSkillLoading] = useState(false)
    const [selectedCliCommand, setSelectedCliCommand] = useState(null)
    const textareaRef = useRef(null)
    const fileInputRef = useRef(null)

    const getComposer = useCallback(() => store.getComposer(groupId), [groupId])
    const { draft, attachments, sending, attachmentError } = useSyncExternalStore(
      store.subscribeComposers, getComposer, getComposer
    )
    const setDraft = useCallback(value => {
      store.updateComposer(groupId, prev => {
        const nextDraft = typeof value === 'function' ? value(prev.draft) : value
        return { draft: nextDraft, skills: reconcilePickedSkills(nextDraft, prev.skills) }
      })
    }, [groupId])
    const updateAttachments = useCallback(update => {
      store.updateComposer(groupId, prev => ({ attachments: update(prev.attachments) }))
    }, [groupId])
    const setAttachmentError = useCallback(value => {
      store.updateComposer(groupId, () => ({ attachmentError: value }))
    }, [groupId])
    const unfinished = attachments.some(file => !file.id)

    const mentionTrigger = useMemo(
      () => (isDm || mentionDismissed ? null : detectMentionTrigger(draft, cursorPos)),
      [isDm, draft, cursorPos, mentionDismissed]
    )
    const mentionCandidates = useMemo(
      () => (mentionTrigger ? buildMentionCandidates(members, botsById, memberStates, mentionTrigger.query) : []),
      [mentionTrigger, members, botsById, memberStates]
    )
    const replyMember = isDm ? dmBot : (group?.replyMode?.kind === 'bot' ? botsById.get(group.replyMode.botId) : null)
    const menuTarget = useMemo(
      () => skillMenuTarget({ isDm, dmBot, replyBot: replyMember, members, draft }),
      [isDm, dmBot, replyMember, members, draft]
    )
    const skillBot = menuTarget.bot ? (botsById.get(menuTarget.bot.id) ?? menuTarget.bot) : null
    const skillBotId = skillBot?.id ?? ''
    const isCodexBot = skillBot?.selection?.runtime === 'codex'
    const slashOpen = !mentionTrigger && !skillDismissed
    const slashTrigger = useMemo(
      () => (slashOpen ? detectSlashTrigger(draft, cursorPos, { dollar: isCodexBot }) : null),
      [slashOpen, draft, cursorPos, isCodexBot]
    )
    const shownCatalog = skillCatalog?.botId === skillBotId ? skillCatalog : null
    const slashMenu = useMemo(
      () => buildSlashMenu({
        catalog: slashTrigger ? shownCatalog : null,
        query: slashTrigger?.query ?? '',
        sigil: slashTrigger?.sigil ?? '/',
        isCodex: isCodexBot
      }),
      [slashTrigger, shownCatalog, isCodexBot]
    )
    const menuEntries = slashMenu.entries
    const cliEntryCount = slashMenu.sections[0].items.length
    // A CLI command runs on exactly one member; the engine's own mention rules decide who that is.
    const cliSend = useMemo(
      () => resolveCliCommandSend({
        draft,
        command: selectedCliCommand,
        members,
        attachmentCount: attachments.length,
        isDm,
        dmBotId,
        replyMode: group?.replyMode
      }),
      [draft, selectedCliCommand, members, attachments.length, isDm, dmBotId, group?.replyMode]
    )

    useEffect(() => {
      if (mentionIndex >= mentionCandidates.length) setMentionIndex(0)
    }, [mentionCandidates.length, mentionIndex])

    useEffect(() => {
      if (menuIndex >= menuEntries.length) setMenuIndex(0)
    }, [menuEntries.length, menuIndex])

    // Editing the draft past the `/name` prefix quietly drops the CLI command selection.
    useEffect(() => {
      if (selectedCliCommand && !cliSend.cliCommand && !cliSend.blocked) setSelectedCliCommand(null)
    }, [selectedCliCommand, cliSend.cliCommand, cliSend.blocked])

    useEffect(() => { setSelectedCliCommand(null) }, [groupId, skillBotId])

    useEffect(() => { setSkillDismissed(false) }, [groupId])

    useEffect(() => {
      if (!slashTrigger || !skillBotId || !groupId) return undefined
      const key = groupId + '\0' + skillBotId
      const cached = skillLists.get(key)
      const current = cached?.data?.botId === skillBotId ? cached.data : null
      if (current) setSkillCatalog(current)
      if (cached && Date.now() - cached.at < 60_000) return undefined
      const controller = new AbortController()
      setSkillLoading(!current)
      const params = new URLSearchParams({ groupId, botId: skillBotId })
      botsJsonFetch(BOTS_CHAT_API + '/skills?' + params.toString()).then(data => {
        skillLists.set(key, { at: Date.now(), data })
        if (!controller.signal.aborted) setSkillCatalog(data)
      }).catch(() => {
        if (!controller.signal.aborted && !current) {
          setSkillCatalog({ botId: skillBotId, supported: false, reason: '技能列表暂时读不了', skills: [] })
        }
      }).finally(() => { if (!controller.signal.aborted) setSkillLoading(false) })
      return () => controller.abort()
    }, [Boolean(slashTrigger), skillBotId, groupId])

    const refreshSkills = useCallback(() => {
      if (!groupId || !skillBotId) return
      const key = groupId + '\0' + skillBotId
      setSkillLoading(true)
      const params = new URLSearchParams({ groupId, botId: skillBotId, fresh: '1' })
      botsJsonFetch(BOTS_CHAT_API + '/skills?' + params.toString()).then(data => {
        skillLists.set(key, { at: Date.now(), data })
        setSkillCatalog(data)
      }).catch(() => {
        setSkillCatalog(prev => prev?.botId === skillBotId ? prev : { botId: skillBotId, supported: false, reason: '技能列表暂时读不了', skills: [] })
      }).finally(() => setSkillLoading(false))
    }, [groupId, skillBotId])

    const selectMention = useCallback((candidate) => {
      if (!mentionTrigger || !candidate) return
      const { text, cursor } = applyMentionInsert(draft, mentionTrigger, candidate)
      setDraft(text)
      setCursorPos(cursor)
      setMentionIndex(0)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(cursor, cursor)
        }
      })
    }, [draft, mentionTrigger, setDraft])

    const selectSkill = useCallback((skill) => {
      if (!slashTrigger || !skill) return
      const { text, cursor } = applySkillInsert(draft, slashTrigger, skill)
      store.updateComposer(groupId, prev => ({
        draft: text,
        skills: reconcilePickedSkills(text, [...(prev.skills ?? []), skill]).slice(-8)
      }))
      // A same-named skill is a skill, never the CLI command.
      setSelectedCliCommand(prev => (prev && (prev.name === skill.name || prev.token === skill.token) ? null : prev))
      setCursorPos(cursor)
      setMenuIndex(0)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(cursor, cursor)
        }
      })
    }, [draft, slashTrigger, groupId])

    const selectCliCommand = useCallback((command) => {
      if (!slashTrigger || !command) return
      const { text, cursor } = applyCliCommandInsert(draft, slashTrigger, command)
      store.updateComposer(groupId, prev => ({
        draft: text,
        skills: reconcilePickedSkills(text, prev.skills)
          .filter(skill => skill.name !== command.name && skill.token !== command.token)
      }))
      setSelectedCliCommand(command)
      setCursorPos(cursor)
      setMenuIndex(0)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(cursor, cursor)
        }
      })
    }, [draft, slashTrigger, groupId])

    const quickMention = useCallback((botName) => {
      setDraft((prev) => {
        const prefix = `@${botName} `
        return prev.startsWith(prefix) ? prev : prefix + prev
      })
      setMentionDismissed(true)
      requestAnimationFrame(() => textareaRef.current?.focus())
    }, [setDraft])

    const handleSend = useCallback(async () => {
      const { draft: curDraft, attachments: curAttachments, sending: curSending, skills } = getComposer()
      if (!groupId || (!curDraft.trim() && !curAttachments.length) || curAttachments.some(file => !file.id) || curSending) return
      const cli = resolveCliCommandSend({
        draft: curDraft,
        command: selectedCliCommand,
        members,
        attachmentCount: curAttachments.length,
        isDm,
        dmBotId,
        replyMode: group?.replyMode
      })
      if (cli.blocked) {
        onError(cli.blocked)
        return
      }
      // A CLI command goes through its own channel, so it never carries skill bodies.
      const picked = cli.cliCommand ? [] : reconcilePickedSkills(curDraft, skills).slice(-8).map(skill => ({
        name: skill.name, path: skill.path, token: skill.token, source: skill.scope
      }))
      store.updateComposer(groupId, () => ({ sending: true }))
      onError('')
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/send', {
          groupId,
          text: curDraft.trim(),
          attachmentIds: curAttachments.map((a) => a.id),
          ...(picked.length ? { skills: picked } : {}),
          ...(cli.cliCommand ? { cliCommand: cli.cliCommand } : {})
        })
        setDraft(prev => prev === curDraft ? '' : prev)
        setCursorPos(0)
        setSelectedCliCommand(null)
        updateAttachments(prev => prev.filter(file => !curAttachments.some(sent => sent.id === file.id)))
        setAttachmentError('')
        setMentionDismissed(false)
        void store.refreshChatState?.(groupId)?.catch?.(() => {})
      } catch (err) {
        onError(err.message)
      } finally {
        store.updateComposer(groupId, () => ({ sending: false }))
      }
    }, [groupId, getComposer, setDraft, updateAttachments, setAttachmentError, selectedCliCommand, members, isDm, dmBotId, group?.replyMode, onError])

    const upload = useCallback(async ({ key, file, name }) => {
      updateAttachments(prev => prev.map(att => att.key === key ? { ...att, error: '' } : att))
      try {
        const dataBase64 = await readChatFileAsBase64(file)
        const res = await botsJsonFetch(BOTS_CHAT_API + '/attachments', {
          groupId, name, mime: file.type, dataBase64
        })
        if (!res.attachment?.id) throw new Error('上传未返回附件')
        updateAttachments(prev => prev.map(att => att.key === key ? { ...res.attachment, key } : att))
      } catch (err) {
        const error = err.message
        updateAttachments(prev => prev.map(att => att.key === key ? { ...att, error } : att))
        setAttachmentError(`${name}：${error}`)
      }
    }, [groupId, setAttachmentError, updateAttachments])

    const handleFilesSelected = useCallback((fileList, pasted = false) => {
      if (!groupId || !fileList?.length) return
      const pending = []
      const errors = []
      const date = new Date()
      for (const file of fileList) {
        let name = file.name
        if (pasted && file.type === 'image/png' && (!name || name === 'image.png')) {
          const second = Math.floor(date.getTime() / 1000)
          if (pastedImages.second !== second) pastedImages = { second, count: 0 }
          const number = ++pastedImages.count
          const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(value => String(value).padStart(2, '0')).join('')
          name = `粘贴的图片-${time}${number > 1 ? `-${number}` : ''}.png`
        }
        if (file.size > MAX_ATTACHMENT_BYTES || file.size === 0) {
          errors.push(`${name}：${file.size ? '单个附件不能超过 20 MiB' : '文件为空'}`)
          continue
        }
        pending.push({ key: ++nextFileKey, file, name, isImage: file.type.startsWith('image/') })
      }
      setAttachmentError(errors.join('；'))
      updateAttachments(prev => [...prev, ...pending])
      for (const entry of pending) void upload(entry)
    }, [groupId, setAttachmentError, updateAttachments, upload])

    if (apiRef) apiRef.current = { quickMention, handleFilesSelected }

    const onPaste = event => {
      const files = transferFiles(event.clipboardData)
      if (!files.length) return
      event.preventDefault()
      handleFilesSelected(files, true)
    }
    const onDragOver = event => {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault()
    }
    const onDrop = event => {
      const files = transferFiles(event.dataTransfer)
      if (!files.length) return
      event.preventDefault()
      handleFilesSelected(files)
    }

    const onTextareaKeyDown = (e) => {
      if (!isDm && mentionTrigger && mentionCandidates.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setMentionIndex((i) => (i + 1) % mentionCandidates.length)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length)
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          selectMention(mentionCandidates[mentionIndex])
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          setMentionDismissed(true)
          return
        }
      }
      if (slashTrigger && !mentionTrigger) {
        if (menuEntries.length > 0) {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setMenuIndex((i) => stepMenuIndex(i, menuEntries.length, 1))
            return
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            setMenuIndex((i) => stepMenuIndex(i, menuEntries.length, -1))
            return
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault()
            const entry = menuEntries[menuIndex]
            if (entry?.kind === 'cli') selectCliCommand(entry.item)
            else if (entry) selectSkill(entry.item)
            return
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          setSkillDismissed(true)
          return
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        void handleSend()
      }
    }

    const replySelectValue = group.replyMode?.kind === 'bot' ? `bot:${group.replyMode.botId}` : (group.replyMode?.kind ?? 'mentions')
    const replyBot = isDm ? dmBot : botsById.get(group.replyMode?.botId)
    const editingBot = modelPicker && botsById.get(modelPicker.botId)
    const editableMembers = members.map(({ id }) => botsById.get(id)).filter(bot => bot?.selection)

    return h(React.Fragment, null,
      !isDm && mentionTrigger && mentionCandidates.length > 0 && h('div', {
        className: 'mention-popover',
        role: 'listbox',
        'aria-label': '@ 提及补全'
      },
      h('div', { className: 'mention-pop-head' },
        h('span', null, '提及成员'),
        h('span', null, '↑↓ 选择 · Enter 确认')
      ),
      h('div', { className: 'mention-list' },
        ...mentionCandidates.map((cand, idx) => {
          const candLoad = cand.isAll ? null : deriveBotConcurrency(botLoad, cand.id, group.id)
          const candHint = cand.isAll
            ? cand.hint
            : (cand.status === 'queued' && candLoad?.waitingText ? `排队 · ${candLoad.waitingText}` : statusLabelOf(cand.status))
          return h('button', {
            key: cand.key,
            type: 'button',
            role: 'option',
            'aria-selected': idx === mentionIndex,
            className: `mention-option ${idx === mentionIndex ? 'is-active' : ''}`,
            title: candLoad?.tooltip || undefined,
            onMouseDown: (e) => { e.preventDefault(); selectMention(cand) }
          },
          h('span', { className: 'mention-opt-left' },
            cand.isAll
              ? h('span', { className: 'p5-section-tag' }, h('span', null, '全体'))
              : renderMaskAvatar(h, {
                avatar: botsById.get(cand.id)?.avatar, botId: cand.id, name: cand.name,
                portraitIndex: portraitMap.get(cand.id), themePortraits, size: 'xs', selected: idx === mentionIndex,
                loadText: candLoad?.badgeText, loadTitle: candLoad?.tooltip
              }),
            h('span', { className: 'mention-opt-name' }, cand.label),
            !cand.isAll && h(ModelBadge, { bot: { runtimeKind: cand.runtimeKind, runtimeLabel: cand.runtimeLabel }, compact: true })
          ),
          h('span', { className: 'mention-opt-hint' }, candHint))
        })
      )),

      slashTrigger && !mentionTrigger && h('div', {
        className: 'mention-popover skill-popover',
        role: 'listbox',
        'aria-label': '命令与技能'
      },
      h('div', { className: 'mention-pop-head skill-pop-head' },
        skillBot && renderMaskAvatar(h, {
          avatar: skillBot.avatar, botId: skillBot.id, name: skillBot.name,
          portraitIndex: portraitMap.get(skillBot.id), themePortraits, size: 'xs'
        }),
        h('span', null, skillBot
          ? `${skillBot.name} · ${shownCatalog?.runtimeLabel || skillBot.runtimeLabel || '运行方式'}`
          : '技能'),
        skillBotId && h('button', {
          type: 'button',
          className: 'p5-btn p5-btn-sm p5-btn-ghost skill-refresh',
          'aria-label': '刷新技能',
          onMouseDown: (e) => e.preventDefault(),
          onClick: refreshSkills
        }, h('span', null, skillLoading ? '读取中' : '刷新'))
      ),
      (() => {
        const skillsHidden = isCodexBot && slashTrigger.sigil === '/'
        const note = !skillBot
          ? menuTarget.hint
          : !shownCatalog
            ? '正在读取技能…'
            : shownCatalog.supported === false
              ? (shownCatalog.reason || '技能列表暂时读不了')
              : menuEntries.length > 0
                ? (shownCatalog.delivery === 'inject' && slashMenu.sections[1].items.length > 0
                  ? '只聊：选中后把技能正文写进消息' : '')
                : skillsHidden
                  ? '没有匹配的 CLI 命令'
                  : !(shownCatalog.skills ?? []).length
                    ? (shownCatalog.reason || '这只成员还没有可用的技能')
                    : '没有匹配的技能'
        return note ? h('div', { className: 'skill-note' }, note) : null
      })(),
      ...slashMenu.sections.filter(section => section.visible && (section.items.length > 0 || section.note)).map(section => h(React.Fragment, { key: section.kind },
        h('div', { className: 'skill-group-head' }, section.title),
        section.note && h('div', { className: 'skill-note skill-group-note' }, section.note),
        section.items.length > 0 && h('div', { className: 'mention-list' },
          ...section.items.map((item, idx) => {
            const index = section.kind === 'cli' ? idx : cliEntryCount + idx
            const active = index === menuIndex
            if (section.kind === 'cli') {
              return h('button', {
                key: item.token || item.name,
                type: 'button',
                role: 'option',
                'aria-selected': active,
                className: `mention-option skill-option cli-option ${active ? 'is-active' : ''}`,
                onMouseDown: (e) => { e.preventDefault(); selectCliCommand(item) }
              },
              h('span', { className: 'skill-opt-main' },
                h('span', { className: 'skill-opt-name' }, item.token),
                h('span', { className: 'skill-opt-desc' }, item.description || '暂无描述'),
                item.inputHint && h('span', { className: 'skill-opt-hint' }, item.inputHint)
              ),
              h('span', { className: 'skill-opt-tag cli-opt-tag' }, 'CLI'))
            }
            return h('button', {
              key: item.path || item.name,
              type: 'button',
              role: 'option',
              'aria-selected': active,
              className: `mention-option skill-option ${active ? 'is-active' : ''}`,
              title: (item.places ?? []).join('、'),
              onMouseDown: (e) => { e.preventDefault(); selectSkill(item) }
            },
            h('span', { className: 'skill-opt-main' },
              h('span', { className: 'skill-opt-name' }, item.token || ((shownCatalog?.sigil || '/') + item.name)),
              h('span', { className: 'skill-opt-desc' }, item.description || '暂无描述')
            ),
            h('span', { className: 'skill-opt-tag' },
              (item.scopeLabel || '个人') + (item.count > 1 ? ' ×' + item.count : '') + (shownCatalog?.delivery === 'inject' ? ' · 注入' : '')
            ))
          })
        )
      )),
      slashMenu.hint && h('div', { className: 'skill-note skill-sigil-hint' }, slashMenu.hint)
      ),

      // 输入框
      attachmentError && h('div', { className: 'chat-error-banner', role: 'alert' }, attachmentError),
      cliSend.blocked && h('div', { className: 'chat-error-banner', role: 'alert' }, cliSend.blocked),
      selectedCliCommand && cliSend.cliCommand && h('div', { className: 'cli-command-chip', role: 'status' },
        h('span', { className: 'cli-command-chip-text' },
          `将作为 ${skillBot?.name ?? '该成员'} 的 CLI 命令发送：${selectedCliCommand.token}`),
        h('button', {
          type: 'button',
          className: 'p5-btn p5-btn-sm p5-btn-ghost',
          'aria-label': '取消 CLI 命令',
          onClick: () => setSelectedCliCommand(null)
        }, h('span', null, '✕'))),
      h('div', { className: 'composer-box', onDragOver, onDrop },
        attachments.length > 0 && h('div', { className: 'msg-attachments', style: { marginTop: 0 } },
          ...attachments.map((att) => h('span', { key: att.key, className: 'att-chip' },
            att.isImage ? '🖼 ' : '📎 ',
            att.name,
            !att.id && !att.error && ' · 上传中',
            att.error && h('span', { title: att.error }, ' · 上传失败'),
            att.error && h('button', {
              type: 'button', className: 'p5-btn p5-btn-sm p5-btn-ghost',
              onClick: () => { setAttachmentError(''); void upload(att) }
            }, '重试'),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm p5-btn-ghost',
              style: { padding: '0 4px', border: 'none' },
              'aria-label': '移除附件 ' + att.name,
              disabled: Boolean(sending) || (!att.id && !att.error),
              onClick: () => {
                updateAttachments(prev => prev.filter(file => file.key !== att.key))
                if (att.error) setAttachmentError('')
              }
            }, h('span', null, '✕'))
          ))
        ),
        h('textarea', {
          ref: textareaRef,
          className: 'composer-textarea',
          'aria-label': isDm ? `给 ${dmName} 发消息` : '群聊输入框',
          placeholder: isDm
            ? `输入 / 选命令或技能，或直接给 ${dmName} 发消息…（Enter 发送，Shift+Enter 换行）`
            : '输入 / 选命令或技能，或 @ 提及成员…（Enter 发送，Shift+Enter 换行）',
          value: draft,
          readOnly: Boolean(sending),
          onPaste,
          style: { height: `${composerHeight}px` },
          onChange: (e) => {
            setDraft(e.target.value)
            setCursorPos(e.target.selectionStart ?? e.target.value.length)
            setMentionDismissed(false)
            setSkillDismissed(false)
          },
          onSelect: (e) => setCursorPos(e.target.selectionStart ?? draft.length),
          onKeyDown: onTextareaKeyDown
        }),
        h('input', {
          ref: fileInputRef,
          type: 'file',
          multiple: true,
          style: { display: 'none' },
          onChange: (e) => { void handleFilesSelected(e.target.files); e.target.value = '' }
        }),
        h('div', { className: 'composer-bar' },
          h('div', { className: 'composer-bar-left' },
            !isDm && h('select', {
              className: 'p5-select reply-mode-select',
              'aria-label': '回复模式',
              value: replySelectValue,
              onChange: (e) => void onReplyModeChange(e.target.value)
            },
            h('option', { value: 'mentions' }, '回复：仅被 @ 的成员'),
            h('option', { value: 'all' }, '回复：全体成员'),
            ...members.map((m) => h('option', { key: m.id, value: `bot:${m.id}` }, `回复：${m.name}`))),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm p5-btn-ghost',
              onClick: () => fileInputRef.current?.click()
            }, h('span', null, '＋ 附件'))
          ),
          h('div', { className: 'composer-bar-right' },
            editableMembers.length > 0 && (replyBot?.selection
              ? h(ChatModelBadge, {
                bot: replyBot, short: true, buttonRef: modelToggleRef,
                effortOverride: effortOverrides?.[replyBot.id] ?? '',
                'aria-label': '更改 ' + replyBot.name + ' 的型号与思考力度',
                'aria-haspopup': 'dialog', 'aria-expanded': Boolean(modelPicker),
                onClick: event => modelPicker ? closeModelPicker() : openModelPicker(replyBot.id, event.currentTarget)
              })
              : h('button', {
                type: 'button', ref: modelToggleRef, className: 'p5-model-tag composer-model-toggle',
                'aria-haspopup': 'dialog', 'aria-expanded': Boolean(modelPicker),
                onClick: event => modelPicker ? closeModelPicker() : openModelPicker(null, event.currentTarget)
              }, h('span', { className: 'rt-val' }, '成员型号'), h('span', { className: 'model-caret', 'aria-hidden': true }, '⌄'))),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm',
              onClick: onStopAll
            }, h('span', null, isDm ? '停止回复' : '停止全部')),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm p5-btn-primary',
              disabled: Boolean(sending) || unfinished || (!draft.trim() && !attachments.length),
              onClick: handleSend
            }, h('span', null, '发送'))
          )
        ),
        modelPicker && h('div', {
          ref: modelPickerRef, tabIndex: -1, className: 'chat-model-picker',
          role: 'dialog', 'aria-label': '成员型号与思考力度',
          onKeyDown: event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closeModelPicker()
            }
          }
        },
        h('div', { className: 'chat-model-picker-head' },
          h('strong', null, editingBot?.name ?? '选择成员'),
          h('button', { type: 'button', className: 'p5-btn p5-btn-sm', 'aria-label': '关闭型号面板',
            onClick: () => closeModelPicker() }, h('span', null, '✕'))),
        editingBot?.selection
          ? h(ChatModelSettings, {
            key: editingBot.id, bot: editingBot, groupId: group?.id,
            manualEffort: effortOverrides?.[editingBot.id] ?? '',
            onManualEffort: () => { void store.refreshChatState?.(group?.id) }
          })
          : h('div', { className: 'chat-model-picker-list' }, ...editableMembers.map(bot =>
            h(ChatModelBadge, { key: bot.id, bot, showName: true, onClick: () => setModelPicker({ botId: bot.id }) }))))
      )
    )
  })

  return function ChatView() {
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    const streamTexts = useSyncExternalStore(store.subscribeStreams, store.getStreamTexts, store.getStreamTexts)
    const [errorText, setErrorText] = useState('')
    const [loadingMore, setLoadingMore] = useState(false)
    const [rightOpen, setRightOpen] = useState(true)
    const [mobileTaskOpen, setMobileTaskOpen] = useState(false)
    const [selectedTask, setSelectedTask] = useState(null)
    const [focusedApproval, setFocusedApproval] = useState(null)
    const [expandedWork, setExpandedWork] = useState(null)
    const [modelPicker, setModelPicker] = useState(null)
    const [now, setNow] = useState(() => Date.now())
    const themePortraits = useThemePortraits(React)
    const jokerAvatar = useJokerAvatar(React)
    const themeArrow = useThemeImage(React, '--p5-mod-jump-latest-arrow')
    // Installed P5 theme publishes its comic bubble as --p5-reference-bubble; without it keep the built-in box.
    const themeBubble = useThemeImage(React, '--p5-reference-bubble')

    const layoutRef = useRef(null)
    const composerApiRef = useRef({ quickMention: null })
    const modelToggleRef = useRef(null)
    const modelPickerRef = useRef(null)
    const modelReturnFocus = useRef(null)

    const closeModelPicker = useCallback((restoreFocus = true) => {
      setModelPicker(null)
      if (restoreFocus) (modelReturnFocus.current ?? modelToggleRef.current)?.focus()
      modelReturnFocus.current = null
    }, [])

    function openModelPicker(botId, trigger) {
      modelReturnFocus.current = trigger
      setModelPicker({ botId })
    }

    useEffect(() => {
      closeModelPicker(false)
      setLoadingMore(false)
      setMobileTaskOpen(false)
      setSelectedTask(null)
      setFocusedApproval(null)
      setExpandedWork(null)
    }, [snapshot.chatOpenRevision])
    useEffect(() => {
      if (!modelPicker) return
      const picker = modelPickerRef.current
      const composer = picker?.parentElement
      const stage = composer?.closest('.stage-col')
      if (!picker || !composer || !stage) return
      function fitPicker() {
        const gap = parseFloat(window.getComputedStyle(picker).getPropertyValue('--sp-2'))
        const room = composer.getBoundingClientRect().top - Math.max(0, stage.getBoundingClientRect().top)
        picker.style.setProperty('--model-picker-room', Math.max(64, Math.floor(room - 2 * gap)) + 'px')
      }
      fitPicker()
      const resize = new ResizeObserver(fitPicker)
      resize.observe(stage)
      resize.observe(composer)
      const dock = composer.parentElement
      if (dock) resize.observe(dock)
      window.addEventListener('resize', fitPicker)
      picker.focus({ preventScroll: true })
      const dismiss = event => {
        if (!picker.contains(event.target) && !modelToggleRef.current?.contains(event.target)
            && !modelReturnFocus.current?.contains(event.target)) closeModelPicker(false)
      }
      document.addEventListener('pointerdown', dismiss)
      return () => {
        resize.disconnect()
        window.removeEventListener('resize', fitPicker)
        document.removeEventListener('pointerdown', dismiss)
      }
    }, [modelPicker, closeModelPicker])

    const [memberColWidth, setMemberColWidth, resetMemberColWidth] = useResizableSize
      ? useResizableSize({ storageKey: 'p5-bots.size.chat-member-col', defaultSize: 248, min: 180, max: 480 })
      : [248, () => {}, () => {}]
    const [taskColWidth, setTaskColWidth, resetTaskColWidth] = useResizableSize
      ? useResizableSize({ storageKey: 'p5-bots.size.chat-task-col', defaultSize: window.innerWidth >= 1500 ? 400 : 360, min: 260, max: 480 })
      : [360, () => {}, () => {}]
    const [composerHeight, setComposerHeight, resetComposerHeight] = useResizableSize
      ? useResizableSize({ storageKey: 'p5-bots.size.chat-composer-h', defaultSize: 96, min: 56, max: 520 })
      : [96, () => {}, () => {}]

    useEffect(() => store.retainStream(), [])

    const chatState = snapshot.chatState
    const active = chatState?.active
    const group = active?.group
    const groupId = group?.id
    const chatKey = groupId && (!snapshot.activeTargetId || snapshot.activeTargetId === groupId)
      ? groupId + ':' + snapshot.chatOpenRevision : null
    const chatScroll = useChatScroll(chatKey)
    const jumpRequest = useRef(0)
    const bots = chatState?.bots ?? snapshot.rosterBots ?? []
    const groups = chatState?.groups ?? []
    const botLoad = chatState?.botLoad ?? {}
    const [openLoadTip, setOpenLoadTip] = useState('')
    const loadTipProps = (key) => ({
      loadTipOpen: openLoadTip === key,
      onLoadEnter: () => setOpenLoadTip(key),
      onLoadLeave: () => setOpenLoadTip((cur) => (cur === key ? '' : cur))
    })

    const isDm = isDmGroup(group)
    const dmBotId = isDm ? dmBotIdFromGroup(group) : ''

    useEffect(() => {
      const id = setInterval(() => setNow(Date.now()), 60_000)
      return () => clearInterval(id)
    }, [])

    const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots])
    const portraitMap = useMemo(() => assignPortraitMap(bots), [bots])
    const members = group?.members ?? []
    const [sessionTarget, setSessionTarget] = useState(null)
    useEffect(() => setSessionTarget(null), [groupId, snapshot.chatOpenRevision])
    const sessionMember = sessionTarget?.groupId === groupId
      ? members.find(member => member.id === sessionTarget?.botId) : null
    function openSessionChange(botId) {
      setSessionTarget({ groupId, botId })
    }
    async function changeSession(action, value) {
      const { groupId: targetGroup, botId } = sessionTarget
      const body = action === 'rotate' ? { mode: value } : { sessionId: value }
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/' + action + '-session', { groupId: targetGroup, botId, ...body })
      } finally {
        if (store.getSnapshot().activeTargetId === targetGroup) void store.refreshChatState(targetGroup).catch(() => {})
      }
    }
    const memberNames = useMemo(() => members.map((m) => m.name), [members])
    const memberStates = useMemo(
      () => deriveMemberStates(members, active?.turns, active?.approvals),
      [members, active?.turns, active?.approvals]
    )

    const dmBot = dmBotId ? botsById.get(dmBotId) : null
    const dmName = dmBot?.name ?? group?.name ?? members[0]?.name ?? '成员'
    const dmStatus = dmBotId ? (memberStates.get(dmBotId) ?? (dmBot?.paused ? 'paused' : 'idle')) : 'idle'
    const dmLoad = dmBotId ? deriveBotConcurrency(botLoad, dmBotId, group?.id) : null

    const timeline = useMemo(
      () => buildTimeline({
        messages: active?.messages ?? [],
        turns: active?.turns ?? [],
        handoffs: active?.handoffs ?? [],
        hasMore: active?.hasMore
      }),
      [active?.messages, active?.turns, active?.handoffs, active?.hasMore]
    )

    const handleQuickMention = useCallback((botName) => {
      composerApiRef.current?.quickMention?.(botName)
    }, [])

    const onDragOver = useCallback(event => {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault()
    }, [])

    const onDrop = useCallback(event => {
      const files = transferFiles(event.dataTransfer)
      if (!files.length) return
      event.preventDefault()
      composerApiRef.current?.handleFilesSelected?.(files)
    }, [])

    const handleStopAll = useCallback(async () => {
      if (!group) return
      setErrorText('')
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/stop-all', { groupId: group.id })
        await store.refreshChatState(group.id)
      } catch (err) {
        setErrorText(err.message)
      }
    }, [group])

    const handleRetry = useCallback(async (operationId) => {
      if (!group) return
      setErrorText('')
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/retry', { groupId: group.id, operationId })
        if (store.getSnapshot().activeTargetId === group.id) await store.refreshChatState(group.id)
      } catch (err) {
        setErrorText(err.message)
      }
    }, [group])

    const handleStopBot = useCallback(async (botId, cancelQueued) => {
      if (!group) return
      try {
        if (cancelQueued) await botsJsonFetch(BOTS_CHAT_API + '/cancel-queued', { groupId: group.id })
        else await botsJsonFetch(BOTS_CHAT_API + '/stop-bot', { groupId: group.id, botId })
        await store.refreshChatState(group.id)
      } catch (err) {
        setErrorText(err.message)
      }
    }, [group])

    const handleContinue = useCallback(async (rootSequence) => {
      if (!group) return
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/continue', { groupId: group.id, rootSequence })
        await store.refreshChatState(group.id)
      } catch (err) {
        setErrorText(err.message)
      }
    }, [group])

    const handleApproval = useCallback(async (id, decision) => {
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/approve', { id, decision })
        await store.refreshChatState(group?.id)
      } catch (err) {
        setErrorText(err.message)
      }
    }, [group?.id])

    const handleReplyModeChange = useCallback(async (value) => {
      if (!group || isDm) return
      closeModelPicker(false)
      const replyMode = value.startsWith('bot:') ? { kind: 'bot', botId: value.slice(4) } : { kind: value }
      try {
        await store.saveGroup({
          id: group.id,
          name: group.name,
          memberIds: group.members.map((m) => m.id),
          replyMode,
          maxHops: group.maxHops
        }, layout, { navigateOnCreate: false })
      } catch (err) {
        setErrorText(err.message)
      }
    }, [group, isDm, closeModelPicker])

    function openTask(number) {
      setSelectedTask(number)
      if (number !== null) {
        setRightOpen(true)
        setMobileTaskOpen(true)
      }
    }

    async function removeMember(botId) {
      if (members.length < 2) return false
      const memberIds = members.filter(member => member.id !== botId).map(member => member.id)
      try {
        await store.saveGroup({
          id: group.id, name: group.name, memberIds, maxHops: group.maxHops,
          replyMode: resolveNextReplyMode(group.replyMode, memberIds)
        }, layout, { navigateOnCreate: false })
        return true
      } catch (error) {
        setErrorText(error.message)
        return false
      }
    }

    function stillInChat(controller) {
      const current = store.getSnapshot()
      return controller && chatScroll.scroll.current === controller &&
        current.activeTargetId === groupId && current.chatOpenRevision === snapshot.chatOpenRevision
    }

    function loadBefore(before) {
      return botsJsonFetch(BOTS_CHAT_API + '/messages?' + new URLSearchParams({ groupId, before, limit: '20' }))
    }

    async function jumpToTaskEvent(event) {
      setMobileTaskOpen(false)
      const controller = chatScroll.scroll.current
      const request = ++jumpRequest.current
      const operationId = event.actor.operationId
      const matchingTurn = operationId && active.turns.find(turn => turn.operationId === operationId)
      const sequence = event.rootSequence ?? matchingTurn?.rootSequence ?? event.messageSequence
      const marker = '[data-task-sequence="' + event.messageSequence + '"]'
      const turn = operationId && '[data-turn-op="' + CSS.escape(operationId) + '"]'
      const pages = []
      const olderTurns = []
      const olderHandoffs = []
      let before = active.messages[0]?.sequence
      let hasMore = active.hasMore
      const current = () => request === jumpRequest.current && stillInChat(controller)
      try {
        while (current() && hasMore && before && before > sequence) {
          const older = await loadBefore(before)
          if (!older.messages?.length) break
          pages.unshift(older.messages)
          if (older.turns?.length) olderTurns.unshift(...older.turns)
          if (older.handoffs?.length) olderHandoffs.unshift(...older.handoffs)
          before = older.messages[0].sequence
          hasMore = older.hasMore
        }
        if (!current()) return
        if (pages.length) store.mergeOlderMessages(groupId, pages.flat(), hasMore, olderTurns, olderHandoffs)
        chatScroll.setTarget({ controller, turn, marker })
      } catch (error) { if (current()) setErrorText(error.message) }
    }

    async function handleLoadMore() {
      if (loadingMore || !active?.hasMore) return
      const firstSeq = active.messages[0]?.sequence
      const controller = chatScroll.scroll.current
      if (!firstSeq || !controller) return
      setLoadingMore(true)
      try {
        const older = await loadBefore(firstSeq)
        if (!stillInChat(controller)) return
        controller.beforePrepend()
        store.mergeOlderMessages(
          groupId,
          older.messages ?? [],
          Boolean(older.hasMore),
          older.turns ?? [],
          older.handoffs ?? []
        )
      } catch (error) {
        if (stillInChat(controller)) setErrorText(error.message)
      } finally {
        if (stillInChat(controller)) setLoadingMore(false)
      }
    }

    if (!chatState || (snapshot.activeTargetId && snapshot.activeTargetId !== groupId)) {
      return h('div', { className: 'chat-empty', role: 'status' }, '正在载入对话…')
    }
    if (!group) return h('section', { className: 'chat-empty', 'aria-label': '对话舞台' },
      h('p', null, bots.length ? '从左侧边栏选择群聊或成员开始对话，或新建一个作战群聊。' : '名册中暂无成员，请先在「怪盗团」招募成员。'),
      h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '12px' } },
        bots.length > 0 && h('button', {
          type: 'button',
          className: 'p5-btn p5-btn-primary',
          onClick: () => store.openCreateGroupModal()
        }, h('span', null, '＋ 新建群聊')),
        h('button', {
          type: 'button',
          className: 'p5-btn',
          onClick: () => layout?.selectPanel?.('dsh-p5-bots')
        }, h('span', null, '前往成员名册'))
      )
    )

    const workingCount = members.filter((m) => memberStates.get(m.id) === 'running').length
    const pendingApprovals = (active?.approvals ?? []).filter(approval => approval.state === 'pending')
    const needsCount = pendingApprovals.length
    const taskActivityOps = new Set(active.messages.map(message => message.taskEvent?.actor?.operationId).filter(Boolean))
    const columnWidth = isDm ? memberColWidth : taskColWidth
    const minColumn = isDm ? 180 : 260
    const queuedCount = (active?.turns ?? []).filter((t) => t.status === 'queued').length

    return h('div', {
      ref: layoutRef,
      className: `chat-layout ${rightOpen ? '' : 'is-right-collapsed'} ${isDm ? 'is-dm' : 'is-group'} ${mobileTaskOpen ? 'is-task-drawer' : ''}`,
      'data-chat-group': group.id,
      'data-chat-kind': isDm ? 'dm' : 'group',
      style: { '--member-col-w': `${columnWidth}px` }
    },
    // 主舞台列：页头 + 消息流 + 拖拽条 + 停靠输入区
    h('section', { className: 'stage-col', 'aria-label': isDm ? '单独对话主舞台' : '群聊主舞台' },
      h('header', { className: 'stage-header' },
        isDm
          ? h('div', { className: 'stage-head-left' },
              renderMaskAvatar(h, {
                avatar: dmBot?.avatar,
                botId: dmBotId,
                name: dmName,
                portraitIndex: portraitMap.get(dmBotId),
                themePortraits,
                size: 'md',
                working: dmStatus === 'running',
                loadText: dmLoad?.badgeText,
                loadTitle: dmLoad?.tooltip,
                ...loadTipProps('dm-head')
              }),
              h(RansomTitle, { text: dmName }),
              h('span', { className: 'p5-section-tag' }, h('span', null, '单独对话')),
              dmBot?.permission === 'full-access' && h(FullAccessBadge),
              h(ModelBadge, { bot: dmBot })
            )
          : h('div', { className: 'stage-head-left' },
              h(RansomTitle, { text: group.name }),
              h('div', { className: 'collage-masks', 'aria-label': '群成员头像拼贴' },
                ...members.slice(0, 4).map(m => {
                  const load = deriveBotConcurrency(botLoad, m.id, group.id)
                  return h(React.Fragment, { key: m.id }, renderMaskAvatar(h, {
                    avatar: botsById.get(m.id)?.avatar, botId: m.id, name: m.name,
                    portraitIndex: portraitMap.get(m.id), themePortraits, size: 'sm',
                    loadText: load.badgeText, loadTitle: load.tooltip,
                    ...loadTipProps('header:' + m.id)
                  }))
                }),
                members.length > 4 && h('span', { className: 'p5-conn-pill' }, '+' + (members.length - 4))
              )
            ),

        h('div', { className: 'stage-summary' },
          isDm
            ? h(React.Fragment, null,
                h(StatusBadge, { status: dmStatus }),
                dmStatus === 'queued' && dmLoad?.waitingText && h('span', {
                  className: 'p5-conn-pill', title: dmLoad.tooltip
                }, dmLoad.waitingText),
                h('button', {
                  type: 'button', className: 'p5-btn p5-btn-sm p5-btn-ghost', 'data-session-rotate': dmBotId,
                  title: members[0]?.rotateBlockedReason || '换新会话', disabled: members[0]?.canRotate !== true,
                  onClick: () => openSessionChange(dmBotId)
                }, h('span', null, '换新会话')),
                h('button', {
                  type: 'button',
                  className: 'p5-btn p5-btn-sm p5-btn-ghost',
                  onClick: () => store.openRosterBot(dmBotId, layout)
                }, h('span', null, '成员设置'))
              )
            : h(React.Fragment, null,
                workingCount > 0 && h(StatusBadge, { status: 'running', label: `${workingCount} 工作中` }),
                needsCount > 0 && h(StatusBadge, { status: 'needs-you', label: `${needsCount} 等你决定` }),
                queuedCount > 0 && h(StatusBadge, { status: 'queued', label: `${queuedCount} 排队` }),
                workingCount === 0 && needsCount === 0 && queuedCount === 0 && h(StatusBadge, { status: 'idle', label: '全员待命' })
              ),
          h('span', { className: 'p5-conn-pill', title: snapshot.connected ? '实时通道已连接' : '连接中…' },
            snapshot.connected ? '● 实时' : '○ 连接中'
          ),
          h('button', {
            type: 'button',
            className: 'p5-btn p5-btn-sm p5-btn-ghost stage-right-toggle',
            'aria-expanded': rightOpen,
            title: rightOpen ? (isDm ? '收起成员档案' : '收起任务栏') : (isDm ? '展开成员档案' : '展开任务栏'),
            onClick: () => setRightOpen((v) => !v)
          }, h('span', null, rightOpen ? (isDm ? '收起档案' : '收起任务栏') : (isDm ? '成员档案' : '任务栏'))),
          !isDm && h('button', {
            type: 'button', className: 'p5-btn p5-btn-sm compact-task-toggle', 'aria-expanded': mobileTaskOpen,
            onClick: () => setMobileTaskOpen(value => !value)
          }, h('span', null, '任务栏'))
        ),

        // 窄屏下拉切换（仅 <= 760px 显示）
        h('select', {
          className: 'p5-select mobile-group-select',
          'aria-label': '切换会话',
          value: group.id,
          onChange: (e) => {
            const val = e.target.value
            if (val === '__new__') { store.openCreateGroupModal(); return }
            if (val.startsWith('dm:')) { void store.openDm(val.slice(3), layout).catch(() => {}); return }
            void store.openGroup(val, layout).catch(() => {})
          }
        },
        groups.length > 0 && h('optgroup', { label: '作战群聊' },
          ...groups.map((g) => h('option', { key: g.id, value: g.id }, `群聊：${g.name}（${g.members?.length ?? 0} 人）`))
        ),
        bots.length > 0 && h('optgroup', { label: '成员对话' },
          ...bots.map((b) => h('option', { key: `dm:${b.id}`, value: `dm:${b.id}` }, `单独对话：${b.name}`))
        ),
        h('option', { value: '__new__' }, '＋ 新建群聊…'))
      ),

      // 消息流
      h('div', { ref: chatScroll.viewportRef, className: 'stream', 'aria-label': '消息流', onDragOver, onDrop },
        h('div', { ref: chatScroll.contentRef, className: 'stream-content' },
        active?.hasMore && h('div', { className: 'load-more-row' },
          h('button', {
            type: 'button',
            className: 'p5-btn p5-btn-sm',
            disabled: loadingMore,
            onClick: handleLoadMore
          }, h('span', null, loadingMore ? '正在加载…' : '加载更早的消息'))
        ),

        timeline.length === 0 && h('div', { style: { color: 'var(--text-muted)', padding: '24px 0', textAlign: 'center' } },
          isDm
            ? `开始与 ${dmName} 的 1 对 1 单独对话，直接输入消息回车发送即可。`
            : '暂无消息。输入 @ 提及成员或 @全体 发起多模型协作任务。'
        ),

        ...timeline.map((item) => {
          if (item.kind === 'owner-message') {
            return h(OwnerBubble, { key: item.key, message: item.message, memberNames, jokerAvatar, themeBubble, now })
          }
          if (item.kind === 'task-event') {
            return renderTaskChatEvent(h, item, openTask)
          }
          if (item.kind === 'runtime-notice') {
            return h('div', { key: item.key, 'data-runtime-notice': item.message.runtimeNotice.kind },
              renderRuntimeNotice(h, item.message.runtimeNotice, HandoffFileLink))
          }
          if (item.kind === 'handoff') {
            const ho = item.handoff
            const srcName = botsById.get(ho.sourceBotId)?.name ?? ho.sourceBotId
            const dstNames = (ho.targetBotIds ?? []).map((id) => botsById.get(id)?.name ?? id).join('、')
            return h('div', { key: item.key, className: 'handoff-divider', role: 'separator' },
              h('div', { className: 'handoff-pill' },
                h('span', null, `${srcName} 叫了 ${dstNames} · ${ho.maxHops > 0 ? `第 ${ho.hop}/${ho.maxHops} 跳` : `第 ${ho.hop} 跳（不限）`}`)
              )
            )
          }
          const turn = item.turn
          const botId = turn?.botId ?? item.message?.author?.id
          const bot = botsById.get(botId)
          const name = bot?.name ?? turn?.botName
          const followUp = turn?.trigger || turn?.taskFollowUp
          const noPublicReply = turn?.noPublicReply === true
          const hasTurnTools = Boolean(turn?.tools?.length || (turn?.toolSummary?.count > 0))
          const worked = item.kind === 'quiet-turn' && !noPublicReply && (hasTurnTools || taskActivityOps.has(turn.operationId))
          const expanded = expandedWork === turn?.operationId
          const turnRound = turn && 'round' in turn ? turn.round : sessionRound(active?.turns ?? [], turn)
          const card = item.kind === 'quiet-turn' && !worked && !noPublicReply
            ? h('div', { className: 'status-quiet-row', 'data-quiet-bot': botId, 'data-turn-op': turn.operationId },
                name + ' · 没什么要说的' + (turn?.endedAt ? ' · ' + formatTimeClock(turn.endedAt, now) : ''))
            : h(TurnCard, {
            turn,
            retrySource: item.retrySource,
            message: item.message,
            streamText: turn?.status === 'running' ? streamTexts[turn.operationId] : '',
            bot: botsById.get(botId),
            portraitIndex: portraitMap.get(botId),
            themePortraits,
            themeBubble,
            memberNames,
            now,
            isDm,
            groupId: group.id,
            botLoad,
            round: turnRound,
            globalDefault: chatState?.contextLimitDefault,
            onStopBot: handleStopBot,
            onRetry: handleRetry,
            onQuickMention: handleQuickMention
          })
          return h(React.Fragment, { key: snapshot.chatOpenRevision + ':' + item.key },
            followUp && h('div', { className: 'task-follow-up' }, name + ' 跟进了'),
            worked ? h('div', { className: 'task-worked' + (expanded ? ' is-expanded' : ''),
              'data-turn-op': expanded ? undefined : turn.operationId, 'data-turn-status': 'quiet', 'data-quiet-bot': botId },
              h('button', { type: 'button', 'aria-expanded': expanded,
                onClick: () => setExpandedWork(expanded ? null : turn.operationId) },
              renderMaskAvatar(h, { avatar: bot?.avatar, botId, name, themePortraits,
                portraitIndex: portraitMap.get(botId), size: 'xs' }),
              h('strong', null, name), ' 工作了 ' + (formatElapsed(turn.startedAt, turn.endedAt) || '0s') + (expanded ? ' ▾' : ' ›')),
              expanded && card) : card)
        }),

        // 跳数暂停条
        ...(active?.pausedChains ?? []).map((chain) =>
          h('div', { key: `pause-${chain.rootSequence}`, className: 'hop-pause-bar', role: 'status', 'data-hop-paused': chain.rootSequence },
            h('div', { className: 'hop-pause-left' },
              h('span', { className: 'status-hop-stamp' }, '暂停'),
              h('span', { className: 'hop-pause-text' },
                `接力跳数已达上限（第 ${chain.used}/${chain.maxHops} 跳），已自动暂停以防死循环`
              )
            ),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-primary p5-btn-sm',
              onClick: () => handleContinue(chain.rootSequence)
            }, h('span', null, '继续接力'))
          )
        )
      )),

      // 输入区上边框拖拽条
      ResizeHandle && h(ResizeHandle, {
        axis: 'vertical',
        handleId: 'chat-composer',
        size: composerHeight,
        min: 56,
        max: 520,
        getMax: () => (typeof window !== 'undefined' ? Math.min(520, Math.max(120, Math.floor(window.innerHeight * 0.58))) : 520),
        invert: true,
        label: '拖动调整聊天输入框高度',
        className: 'composer-resize-handle',
        onChange: setComposerHeight,
        onReset: resetComposerHeight
      }),

      // 底部停靠区：审批停靠栏 + @ 补全 + 可调高度输入框
      h('div', { className: 'stage-dock', 'aria-label': '审批与输入区' },
        chatScroll.away && renderReturnToLatest(h, { themed: themeArrow, onClick: () => {
          jumpRequest.current++
          chatScroll.scroll.current?.latest()
        } }),
        needsCount > 0 && h(ApprovalPanel, {
          key: group.id,
          requests: pendingApprovals,
          focused: focusedApproval,
          bots: botsById,
          portraitMap,
          themePortraits,
          onAnswer: handleApproval
        }),

        errorText && h('div', { className: 'chat-error-banner', role: 'alert' }, errorText),

        h(ChatComposer, {
          group,
          groupId,
          isDm,
          dmBot,
          dmBotId,
          dmName,
          members,
          botsById,
          portraitMap,
          themePortraits,
          memberStates,
          botLoad,
          composerHeight,
          effortOverrides: active?.effortOverrides,
          modelPicker,
          modelToggleRef,
          modelPickerRef,
          openModelPicker,
          closeModelPicker,
          setModelPicker,
          onReplyModeChange: handleReplyModeChange,
          onStopAll: handleStopAll,
          onError: setErrorText,
          apiRef: composerApiRef
        })
      )
    ),

    // 右栏左边框拖拽分割条
    rightOpen && ResizeHandle && h(ResizeHandle, {
      axis: 'horizontal',
      handleId: 'chat-member',
      size: columnWidth,
      min: minColumn,
      max: 480,
      getMax: () => {
        const w = layoutRef.current?.clientWidth
        return w ? Math.min(480, Math.max(minColumn, Math.floor(w * 0.48))) : 480
      },
      invert: true,
      label: isDm ? '拖动调整成员档案栏宽度' : '拖动调整任务栏宽度',
      className: 'member-col-resize-handle',
      onChange: isDm ? setMemberColWidth : setTaskColWidth,
      onReset: isDm ? resetMemberColWidth : resetTaskColWidth
    }),

    !isDm && (rightOpen || mobileTaskOpen) && h(TaskPane, {
      key: group.id + ':' + snapshot.chatOpenRevision, group,
      tasks: active.tasks ?? [], approvals: pendingApprovals, bots: botsById, portraits: portraitMap,
      themePortraits, memberStates, botLoad, now, selected: selectedTask, selectTask: openTask,
      closePanel: () => { setMobileTaskOpen(false); setRightOpen(false) },
      onJump: jumpToTaskEvent,
      onApproval: id => {
        setMobileTaskOpen(false)
        setFocusedApproval({ id })
      },
      onDm: id => void store.openDm(id, layout).catch(error => setErrorText(error.message)),
      onRemove: removeMember,
      onModel: openModelPicker,
      onSession: openSessionChange,
      onSettings: options => store.openEditGroupModal(group.id, options)
    }),
    rightOpen && isDm && h('aside', { className: 'member-col', 'aria-label': '成员档案速览' },
      h(React.Fragment, null,
          h('div', { className: 'member-col-head' },
            h('span', { className: 'p5-section-tag' }, h('span', null, '成员档案'))
          ),
          h('div', { className: 'dm-profile-card' },
            h('div', { className: 'dm-profile-hero' },
              renderMaskAvatar(h, {
                avatar: dmBot?.avatar,
                botId: dmBotId,
                name: dmName,
                portraitIndex: portraitMap.get(dmBotId),
                themePortraits,
                size: 'md',
                selected: true,
                loadText: dmLoad?.badgeText,
                loadTitle: dmLoad?.tooltip,
                ...loadTipProps('dm-card')
              }),
              h('div', { className: 'dm-profile-ident' },
                h('div', { className: 'dm-profile-name-row' },
                  h('span', { className: 'member-row-name' }, dmName),
                  dmBot?.permission === 'full-access' && h(FullAccessBadge)
                ),
                h(StatusBadge, { status: dmStatus }),
                dmStatus === 'queued' && dmLoad?.waitingText && h('span', {
                  className: 'p5-conn-pill', title: dmLoad.tooltip
                }, dmLoad.waitingText)
              )
            ),
            h('div', { className: 'dm-profile-field' },
              h('span', { className: 'dm-profile-label' }, '职责分工'),
              h('p', { className: 'dm-profile-val' }, dmBot?.role || '暂未填写职责说明')
            ),
            h('div', { className: 'dm-profile-field' },
              h('span', { className: 'dm-profile-label' }, '运行方式'),
              dmBot?.selection ? h(ChatModelBadge, {
                bot: dmBot, 'aria-label': '从成员栏更改 ' + dmName + ' 的型号与思考力度',
                'aria-haspopup': 'dialog', 'aria-expanded': modelPicker?.botId === dmBotId,
                onClick: event => modelPicker?.botId === dmBotId ? closeModelPicker() : openModelPicker(dmBotId, event.currentTarget)
              }) : h(ModelBadge, { bot: dmBot })
            ),
            h('div', { className: 'dm-profile-field' },
              h('span', { className: 'dm-profile-label' }, '执行权限'),
              h('span', { className: 'dm-profile-val' }, permissionLabels[dmBot?.permission] ?? '逐次审批')
            ),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm',
              style: { width: '100%' },
              onClick: () => store.openRosterBot(dmBotId, layout)
            }, h('span', null, '在怪盗团中编辑档案'))
          )
        )),
    sessionMember && h(SessionChangeDialog, {
      key: groupId + ':' + sessionMember.id, member: sessionMember, onAction: changeSession,
      onClose: () => setSessionTarget(null)
    }))
  }
}
