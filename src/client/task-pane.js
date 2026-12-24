import { taskStatusText } from '../chat/task-contract.js'
import { taskActorName } from '../engine/joker.js'
import { cliLabels } from '../runtime/capabilities.js'
import { renderMaskAvatar } from './avatars.js'
import { BOTS_CHAT_API, botsJsonFetch } from './bots-store.js'
import { deriveBotConcurrency } from './chat-helpers.js'

const closedTaskStates = new Set(['done', 'cancelled'])
// 剪报拼字里不亮红字的状态：等待中与已关闭两态。
const quietTaskStates = new Set(['waiting', 'done', 'cancelled'])
const taskGlyph = { 'needs-you': '!', 'in-progress': '◧', waiting: '◷', done: '✓', cancelled: '╱', approval: '审' }

// 预告信剪报拼字宽度：按真实含框宽计权（实测自 KoreanKRSM.ttf + 回退黑体，正文块 13px）。
// 1 个单位 = 一个汉字字块的含框宽（17px）+ 1px 字间隙 = 18px。
export const callingCardBudget = 22

const callingCardUnitPx = 18
const callingCardBodyPx = 13
const callingCardLeadPx = 15.5
const callingCardBodyPad = 4
const callingCardLeadPad = 6
const callingCardSpacePx = 5

// 实测含框宽（px）：字形前进宽 + 左右内边距；未列出的字符（汉字与全角标点）一律 17px。
const callingCardBoxPx = new Map()
for (const [chars, px] of [
  ['IJijl|', 8],
  ["!'(),.1:;[]`", 9],
  ['"-=r{}', 10],
  ['<>ftxz~、。「」（）', 11],
  ['*+/02356789FLX\\^_acehknosuvy', 12],
  ['$4?BEHKPRSTUVYZbdgpq', 13],
  ['ACDGNOQw', 14],
  ['MWm', 15],
  ['#&', 16]
]) for (const ch of chars) callingCardBoxPx.set(ch, px)

function callingCardBox(ch) {
  if (ch === ' ') return callingCardSpacePx
  return callingCardBoxPx.get(ch) ?? 17
}

export function callingCardWidth(ch) {
  return (callingCardBox(ch) + 1) / callingCardUnitPx
}

// 首字块更宽：15.5px 字号 + 左右各 3px 内边距。
function callingCardLeadWidth(ch) {
  if (ch === ' ') return callingCardWidth(ch)
  const advance = callingCardBox(ch) - callingCardBodyPad
  return (advance * (callingCardLeadPx / callingCardBodyPx) + callingCardLeadPad + 1) / callingCardUnitPx
}

// 确定性哈希（严禁 Math.random）：同一 (任务号, 字符序号, 用途) 永远得到同一个值。
function callingCardUnit(number, index, salt) {
  let x = (Math.imul(number | 0, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b) ^ Math.imul(salt | 0, 0xc2b2ae35)) >>> 0
  x ^= x >>> 15
  x = Math.imul(x, 0x2c1b3c6d) >>> 0
  x ^= x >>> 12
  x = Math.imul(x, 0x297a2d39) >>> 0
  x ^= x >>> 15
  return (x >>> 0) / 4294967296
}

const round1 = value => Math.round(value * 10) / 10
const round2 = value => Math.round(value * 100) / 100

// 纯函数：把一段文字排成剪报字块序列；超预算时截断并追加 … 字块（预算里已给 … 留出位置）。
function callingCardLayout(text, number, { quiet = false, budget = callingCardBudget } = {}) {
  const chars = Array.from(String(text ?? '').trim())
  const limit = budget - callingCardWidth('…')
  const glyphs = []
  let used = 0
  let truncated = false
  let lastAccent = -99
  for (const [index, ch] of chars.entries()) {
    const width = index === 0 ? callingCardLeadWidth(ch) : callingCardWidth(ch)
    if (used + width > limit + 1e-9) { truncated = true; break }
    used += width
    if (ch === ' ') { glyphs.push({ ch, kind: 'space', index, rotate: 0, scale: 1, accent: false, innerRotate: 0 }); continue }
    const lead = index === 0
    const accent = !lead && !quiet && index - lastAccent >= 4 && callingCardUnit(number, index, 7) < 0.45
    if (accent) lastAccent = index
    glyphs.push({
      ch,
      kind: lead ? 'lead' : 'body',
      index,
      rotate: round1(callingCardUnit(number, index, 11) * 8 - 4),
      scale: lead ? round2(0.97 + callingCardUnit(number, index, 13) * 0.06) : round2(0.96 + callingCardUnit(number, index, 13) * 0.08),
      accent,
      innerRotate: lead ? round1(callingCardUnit(number, index, 17) * 6 - 3) : 0
    })
  }
  if (truncated) glyphs.push({ ch: '…', kind: 'ellipsis', index: chars.length, rotate: 0, scale: 1, accent: false, innerRotate: 0 })
  return { glyphs, truncated, used }
}

// 任务标题：列表卡按预算截断；详情页横幅传 { truncate: false } 渲染全文。
export function callingCardGlyphs(task, options = {}) {
  return callingCardLayout(String(task?.title ?? '').trim(), Number(task?.number) || 0, {
    quiet: quietTaskStates.has(task?.status),
    budget: options.truncate === false ? Infinity : callingCardBudget
  })
}

// 「任务 #数字」引用：详情顶栏、时间线与聊天流共用同一套确定性字块，永不截断。
export function callingCardReferenceGlyphs(number, status) {
  return callingCardLayout('任务 #' + number, Number(number) || 0, { quiet: quietTaskStates.has(status), budget: Infinity }).glyphs
}

// 剪报字块节点：单字 aria-hidden，可访问名称与完整文本由外层承担。
function callingCardGlyphNode(h, glyph) {
  if (glyph.kind === 'space') return h('span', { key: glyph.index, className: 'task-cc-space', 'aria-hidden': true }, ' ')
  const style = { transform: 'rotate(' + glyph.rotate + 'deg) scale(' + glyph.scale + ')' }
  if (glyph.kind === 'lead') {
    return h('span', { key: glyph.index, className: 'task-cc-glyph is-lead', style, 'aria-hidden': true },
      h('span', { className: 'task-cc-lead-inner', style: { transform: 'rotate(' + glyph.innerRotate + 'deg)' } }, glyph.ch))
  }
  const classes = ['task-cc-glyph']
  if (glyph.accent) classes.push('is-accent')
  if (glyph.kind === 'ellipsis') classes.push('is-ellipsis')
  return h('span', { key: glyph.index, className: classes.join(' '), style, 'aria-hidden': true }, glyph.ch)
}

function chatTaskAction(event, reference) {
  switch (event.action) {
    case 'create': return ['建立了', reference]
    case 'progress': return reference ? ['更新了', reference, ' 的进度'] : ['记了进度']
    case 'note': return reference ? ['给', reference, ' 写了备注'] : ['写了备注']
    case 'ask': return reference ? ['把', reference, ' 改为需要你'] : ['改为需要你']
    case 'answer': return ['回答了', reference]
    default: {
      const status = taskStatusText[event.from] + ' → ' + taskStatusText[event.status]
      return reference ? ['更新了', reference, '：' + status] : [status]
    }
  }
}

export function renderTaskChatEvent(h, item, openTask) {
  const { taskMessages } = item
  return h('div', { className: 'task-chat-event', key: item.key },
    h('span', { className: 'task-chat-icon', 'aria-hidden': true }, taskGlyph[taskMessages.at(-1).taskEvent.status]),
    taskActorName(item.message.taskEvent.actor) + ' ',
    ...taskMessages.map(({ sequence, taskEvent: event }, index) => {
      const reference = event.number !== taskMessages[index - 1]?.taskEvent.number &&
        h('button', {
          type: 'button', className: 'task-text-link task-cc-inline-ref', 'data-task-status': event.status,
          title: event.title, 'aria-label': '任务 #' + event.number, onClick: () => openTask(event.number)
        }, ...callingCardReferenceGlyphs(event.number, event.status).map(glyph => callingCardGlyphNode(h, glyph)))
      return h('span', { key: sequence, 'data-task-sequence': sequence },
        index > 0 ? ' · ' : '', ...chatTaskAction(event, reference))
    }))
}

function taskAge(when, now) {
  const mins = Math.max(0, Math.floor((now - when) / 60_000))
  if (mins < 1) return '刚刚'
  if (mins < 60) return mins + 'm'
  if (mins < 1440) return Math.floor(mins / 60) + 'h'
  return Math.floor(mins / 1440) + 'd'
}

export function createTaskPane(React, { ChatModelBadge, store, RichText = null }) {
  const { createElement: h, useEffect, useRef, useState } = React
  const taskButton = (text, props = {}) => h('button', { type: 'button', className: 'task-button', ...props }, text)
  const icon = state => h('span', { className: 'task-icon', 'data-task-icon': state, 'aria-hidden': true }, taskGlyph[state])
  const rich = (text) => RichText ? h(RichText, { text, memberNames: [] }) : text
  const glyphNode = glyph => callingCardGlyphNode(h, glyph)
  const stampText = status => status === 'done' ? '✓ 完成' : '╱ 取消'

  function TaskForm({ members, creating, onCreate, close }) {
    const [assigneeId, setAssignee] = useState(members.find(member => !member.paused)?.id ?? '')
    return h('form', { className: 'task-form', 'aria-label': '新建任务', onSubmit(event) {
      event.preventDefault()
      const fields = Object.fromEntries(new FormData(event.currentTarget))
      void onCreate({ action: 'create', ...fields })
    } },
    h('label', null, '标题', h('input', { name: 'title', autoFocus: true, required: true, maxLength: 160 })),
    h('label', null, '指给谁', h('select', {
      name: 'assigneeId', 'aria-label': '指给谁', value: assigneeId, required: true, onChange: event => setAssignee(event.target.value)
    }, h('option', { value: '', disabled: true }, '选择群成员'),
    ...members.map(member => h('option', { key: member.id, value: member.id, disabled: member.paused }, member.name)))),
    h('label', null, '怎样算做完', h('textarea', { name: 'doneMeans', rows: 2, required: true, maxLength: 1000 })),
    h('label', null, '说明', h('textarea', { name: 'description', rows: 2, maxLength: 4000 })),
    h('div', { className: 'task-actions' },
      taskButton('建立', { type: 'submit', className: 'task-button task-primary', disabled: creating || !assigneeId }),
      taskButton('取消', { onClick: close, disabled: creating })))
  }

  function TaskDetail({ task, events, now, avatar, bot, onBack, onClose, onJump, mutate, busy, problem }) {
    const [answer, setAnswer] = useState('')
    const [comment, setComment] = useState('')
    const [commentOpen, setCommentOpen] = useState(false)
    const question = task.question
    useEffect(() => setAnswer(''), [question?.id])
    const attempt = (action, fields) => mutate({ action, number: task.number, ...fields })
    const reply = text => attempt('answer', { questionId: question.id, text })
    const closed = closedTaskStates.has(task.status)
    const reference = '任务 #' + task.number
    return h('section', { className: 'task-detail', role: 'region', 'aria-label': '任务详情' },
      h('div', { className: 'task-pane-tab' },
        taskButton('‹ 群主页', { onClick: onBack }),
        h('span', { className: 'task-cc-badge', 'data-task-status': task.status, title: reference, 'aria-label': reference },
          ...callingCardReferenceGlyphs(task.number, task.status).map(glyphNode)),
        taskButton('×', { 'aria-label': '关闭任务详情', onClick: onClose })),
      h('div', { className: 'task-scroll task-detail-scroll' },
        h('h2', { className: 'task-detail-cc', 'data-task-status': task.status, title: task.title, 'aria-label': task.title },
          h('span', { className: 'task-cc-bg', 'aria-hidden': true }),
          !closed && h('span', { className: 'task-cc-logo', 'aria-hidden': true }),
          h('span', { className: 'task-cc-title' }, ...callingCardGlyphs(task, { truncate: false }).glyphs.map(glyphNode)),
          closed && h('span', { className: 'task-cc-stamp', 'aria-hidden': true }, stampText(task.status))),
        h('div', { className: 'task-detail-meta' },
          h('span', { className: 'task-status', 'data-task-status': task.status }, icon(task.status), taskStatusText[task.status]),
          avatar(task.assigneeId, task.assigneeName),
          h('strong', null, '负责人：' + (bot?.name ?? task.assigneeName))),
        h('dl', { className: 'task-description' },
          task.partial
            ? h('dd', { className: 'task-muted' }, '正在读取任务详情…')
            : h(React.Fragment, null,
                h('dt', null, '怎样算做完'), h('dd', null, rich(task.doneMeans)),
                task.description && h(React.Fragment, null, h('dt', null, '说明'), h('dd', null, rich(task.description))))),
        question && h('div', { className: 'task-question' },
          h('span', { className: 'task-muted' }, task.assigneeName + ' 在等你回答'),
          h('p', null, question.text),
          ...question.options.map((option, index) => h('button', {
            className: 'task-option', key: option, type: 'button', onClick: () => void reply(option), disabled: busy
          }, h('span', { 'aria-hidden': true }, String.fromCharCode(65 + index)), option)),
          h('form', { className: 'task-answer-form', onSubmit(event) {
            event.preventDefault()
            if (answer.trim()) void reply(answer)
          } },
          h('input', { 'aria-label': '自由回答', placeholder: '或者自己写回答…', value: answer, maxLength: 1500,
            onChange: event => setAnswer(event.target.value) }),
          taskButton('回答', { type: 'submit', className: 'task-button task-answer', disabled: busy || !answer.trim() }))),
        h('div', { className: 'task-muted' }, '时间线'),
        h('ol', { className: 'task-history' }, ...(events ?? []).map(event => h('li', { key: event.messageSequence },
          icon(event.status),
          h('div', null, taskActorName(event.actor) + ' ',
            ...chatTaskAction(event, h('span', {
              className: 'task-cc-inline-ref', 'data-task-status': event.status,
              title: '任务 #' + event.number, 'aria-label': '任务 #' + event.number
            }, ...callingCardReferenceGlyphs(event.number, event.status).map(glyphNode))),
            event.text && event.action !== 'create' && h('p', null, rich(event.text))),
          h('div', { className: 'task-event-actions' },
            h('time', { className: 'task-time', dateTime: new Date(event.at).toISOString() }, taskAge(event.at, now)),
            taskButton('跳到聊天', { className: 'task-text-link', onClick: () => void onJump(event) }))))),
        problem && h('p', { className: 'task-problem', role: 'alert' }, problem),
        commentOpen && h('form', { className: 'task-answer-form', onSubmit: async event => {
          event.preventDefault()
          if (comment.trim() && await attempt('note', { text: comment })) {
            setComment('')
            setCommentOpen(false)
          }
        } }, h('input', { 'aria-label': '任务备注', value: comment, autoFocus: true, maxLength: 1500,
          onChange: event => setComment(event.target.value) }),
        taskButton('保存', { type: 'submit', disabled: busy || !comment.trim() }))),
      h('div', { className: 'task-detail-footer' },
        taskButton('写备注', { onClick: () => setCommentOpen(value => !value), disabled: busy }),
        h('select', {
          'aria-label': '改状态', value: '', disabled: busy, onChange: event => {
            if (event.target.value) void attempt('set_status', { status: event.target.value })
          }
        }, h('option', { value: '' }, '改状态 ⌄'),
        ...['in-progress', 'waiting'].filter(status => status !== task.status).map(status =>
          h('option', { key: status, value: status }, taskStatusText[status]))),
        taskButton('标记完成', { className: 'task-button task-primary', disabled: busy || task.status === 'done',
          onClick: () => void attempt('complete') }),
        taskButton('取消任务', { disabled: busy || task.status === 'cancelled', onClick: () => void attempt('cancel') }))
    )
  }

  return function TaskPane({ group, tasks, approvals, bots, portraits, themePortraits, memberStates, botLoad, now,
    selected, selectTask, closePanel, onJump, onApproval, onDm, onRemove, onModel, onSettings, onSession }) {
    const { id, members } = group
    const [menu, setMenu] = useState('')
    const [filter, setFilter] = useState('')
    const [creating, setCreating] = useState(false)
    const [closedCount, setClosedCount] = useState(5)
    const [busy, setBusy] = useState(false)
    const [problem, setProblem] = useState('')
    const [removing, setRemoving] = useState('')
    const [detail, setDetail] = useState(null)
    const [openLoadTip, setOpenLoadTip] = useState('')
    const panelRef = useRef(null)
    const selectedTask = tasks.find(task => task.number === selected)
    useEffect(() => {
      let settled = false
      if (selected) {
        const path = BOTS_CHAT_API + '/tasks/detail?' + new URLSearchParams({ groupId: id, number: String(selected) })
        botsJsonFetch(path).then(data => {
          if (!settled) setDetail(data)
        }).catch(error => {
          if (!settled) setProblem(error.message)
        })
      }
      return () => { settled = true }
    }, [id, selected, selectedTask?.updatedSequence])
    useEffect(() => {
      setProblem('')
      setMenu('')
    }, [selected])
    useEffect(() => {
      if (!menu) return
      const dismiss = event => {
        if (!panelRef.current?.contains(event.target)) setMenu('')
      }
      document.addEventListener('pointerdown', dismiss)
      return () => document.removeEventListener('pointerdown', dismiss)
    }, [menu])

    function openMenu(name) {
      setRemoving('')
      setMenu(current => current === name ? '' : name)
    }

    async function mutate(operation) {
      setBusy(true)
      setProblem('')
      try {
        await botsJsonFetch(BOTS_CHAT_API + '/tasks/action', { groupId: id, ...operation })
        if (store.getSnapshot().activeTargetId === id) await store.refreshChatState(id)
        return true
      } catch (error) {
        setProblem(error.message)
        return false
      } finally {
        setBusy(false)
      }
    }

    const avatar = (botId, name, size = 'xs', extra = null) => renderMaskAvatar(h, {
      avatar: bots.get(botId)?.avatar, name, botId, title: name, portraitIndex: portraits.get(botId), themePortraits, size,
      ...(extra ?? {})
    })
    const running = members.filter(member => memberStates.get(member.id) === 'running').length
    const needCount = tasks.filter(task => task.status === 'needs-you').length + approvals.length
    const summary = [running && running + ' 人在跑', needCount && needCount + ' 件等你'].filter(Boolean).join(' · ') || '空闲'
    const visibleTasks = filter ? tasks.filter(task => task.assigneeId === filter) : tasks
    const waiting = visibleTasks.filter(task => task.status === 'waiting')
    const working = visibleTasks.filter(task => task.status === 'in-progress')
    const needs = visibleTasks.filter(task => task.status === 'needs-you')
    const closed = visibleTasks.filter(task => closedTaskStates.has(task.status))
    const shownApprovals = filter ? approvals.filter(item => item.botId === filter) : approvals

    // 列表只显示预告信风格标题：进度摘要（latestProgress）移出列表，点进详情才看。
    function row(task) {
      const closed = closedTaskStates.has(task.status)
      const time = h('time', { className: 'task-time', dateTime: new Date(task.updatedAt).toISOString() }, taskAge(task.updatedAt, now))
      const props = {
        key: task.number, type: 'button', className: 'task-row task-cc' + (closed ? ' task-cc-closed' : ''),
        'data-task-row': task.number, 'data-task-status': task.status, title: task.title,
        'aria-label': '#' + task.number + ' ' + task.title + ' · ' + taskStatusText[task.status],
        onClick: () => selectTask(task.number)
      }
      const bg = h('span', { className: 'task-cc-bg', 'aria-hidden': true })
      if (closed) {
        return h('button', props, bg, icon(task.status), avatar(task.assigneeId, task.assigneeName),
          h('span', { className: 'task-number' }, '#' + task.number),
          h('span', { className: 'task-cc-title' }, task.title), time,
          h('span', { className: 'task-cc-stamp', 'aria-hidden': true }, stampText(task.status)))
      }
      return h('button', { ...props, 'data-cc-tilt': task.number % 2 ? 'a' : 'b' }, bg,
        h('span', { className: 'task-cc-logo', 'aria-hidden': true }),
        h('span', { className: 'task-cc-top' }, icon(task.status), avatar(task.assigneeId, task.assigneeName),
          h('span', { className: 'task-number' }, '#' + task.number),
          task.status === 'needs-you' && h('span', { className: 'task-cc-flag', 'aria-hidden': true }, '等你'),
          time),
        h('span', { className: 'task-cc-title' }, ...callingCardGlyphs(task).glyphs.map(glyphNode)))
    }

    function approvalRow(approval) {
      const name = bots.get(approval.botId)?.name ?? approval.botId
      const minutes = Math.max(0, Math.ceil((approval.expiresAt - now) / 60_000))
      const left = Number.isFinite(minutes) ? ' · 还剩 ' + minutes + ' 分钟' : ''
      return h('button', {
        key: approval.id, type: 'button', className: 'task-row', 'data-task-status': 'needs-you',
        onClick: () => onApproval(approval.id)
      }, h('span', { className: 'task-row-main' }, icon('approval'), avatar(approval.botId, name),
        h('strong', { className: 'task-row-title' }, name + ' · 请求执行命令' + left),
        h('span', { className: 'task-muted' }, '待审批')),
      h('span', { className: 'task-row-progress' }, approval.detail || approval.tool))
    }

    const section = (label, list, attrs = {}) => list.length ? h('section', { className: 'task-section', ...attrs },
      h('h3', null, label, h('small', null, list.length)), ...list) : null

    const activeDetail = detail?.task?.number === selected ? detail : null
    const detailTask = activeDetail?.task && (
      selectedTask?.partial || !selectedTask || (activeDetail.task.updatedSequence ?? 0) >= (selectedTask.updatedSequence ?? 0)
    ) ? activeDetail.task : (selectedTask ?? activeDetail?.task)

    return h('aside', { className: 'task-pane', 'aria-label': '群任务栏', ref: panelRef,
      onKeyDown(event) { if (event.key === 'Escape') menu ? setMenu('') : selected ? selectTask(null) : closePanel() }
    }, selected && detailTask
      ? h(TaskDetail, {
          key: selected, task: detailTask, events: activeDetail ? activeDetail.events : [],
          now, avatar, bot: bots.get(detailTask?.assigneeId),
          onBack: () => selectTask(null), onClose: () => selectTask(null), onJump, mutate, busy, problem
        })
      : h(React.Fragment, null,
          h('div', { className: 'task-pane-tab' }, h('span', { className: 'task-home-tab' }, '⌂ 主页'),
            taskButton('×', { className: 'task-button task-mobile-close', 'aria-label': '收起任务栏', onClick: closePanel })),
          h('div', { className: 'task-group-card' },
            h('button', {
              className: 'task-avatar-stack', type: 'button', 'aria-label': '群成员',
              'aria-expanded': menu === 'members', 'aria-haspopup': 'dialog', onClick: () => openMenu('members')
            }, ...members.slice(0, 4).map(member => {
              const load = deriveBotConcurrency(botLoad, member.id, id)
              return h('span', { key: member.id, title: load.tooltip ? `${member.name} · ${load.tooltip}` : member.name },
                avatar(member.id, member.name, 'sm'),
                memberStates.get(member.id) === 'running' && h('i', { className: 'task-run-mark', 'aria-hidden': true }))
            }),
            members.length > 4 && h('strong', null, '+' + (members.length - 4))),
            h('div', { className: 'task-group-copy' },
              h('div', { className: 'task-group-label' },
                h('strong', { title: group.name }, group.name),
                taskButton('≡', { 'aria-label': '筛选任务', title: '筛选任务', 'aria-expanded': menu === 'filter',
                  onClick: () => openMenu('filter') }),
                taskButton('⚙', { 'aria-label': '群设置', title: '群设置', onClick: () => onSettings() }),
                taskButton('···', { 'aria-label': '更多群操作', title: '更多群操作', 'aria-expanded': menu === 'more',
                  onClick: () => openMenu('more') })),
              h('div', { className: 'task-group-summary', title: summary }, summary))),
          menu === 'members' && h('div', { className: 'task-popover', role: 'dialog', 'aria-label': '群成员列表' },
            h('div', { className: 'task-pane-tab' }, h('strong', null, '成员 · ' + members.length),
              h('span', { className: 'task-muted' }, running + ' 在跑'),
              taskButton('×', { 'aria-label': '关闭成员列表', onClick: () => setMenu('') })),
            ...members.map(member => {
              const bot = bots.get(member.id)
              const state = memberStates.get(member.id) ?? 'idle'
              const load = deriveBotConcurrency(botLoad, member.id, id)
              const stateText = state === 'running' ? '◧ 在跑'
                : state === 'paused' ? '暂停'
                : state === 'needs-you' ? '待审批'
                : state === 'queued' ? (load.waitingText || '排队')
                : '空闲'
              return h('div', {
                className: 'task-member-row',
                'data-member-id': member.id,
                key: member.id
              },
                avatar(member.id, member.name, 'sm', {
                  loadText: load.badgeText,
                  loadTitle: load.tooltip,
                  loadTipOpen: openLoadTip === member.id,
                  onLoadEnter: () => setOpenLoadTip(member.id),
                  onLoadLeave: () => setOpenLoadTip(cur => cur === member.id ? '' : cur)
                }),
                h('div', { className: 'task-member-info' }, h('strong', null, member.name),
                  bot?.selection ? h(ChatModelBadge, {
                    bot, short: true, 'aria-label': '从成员栏更改 ' + member.name + ' 的型号与思考力度',
                    onClick: event => onModel(member.id, event.currentTarget)
                  }) : h('small', { className: 'task-muted' }, bot?.runtimeLabel)),
                h('span', {
                  className: 'task-member-state',
                  title: load.tooltip || load.waitingText || undefined,
                  style: state === 'queued' && load.waitingText ? { maxWidth: '108px', overflow: 'hidden', textOverflow: 'ellipsis' } : undefined
                }, stateText),
                onSession && taskButton('↻', {
                  'aria-label': '为 ' + member.name + ' 换新会话', 'data-session-rotate': member.id,
                  title: member.rotateBlockedReason || '换新会话', disabled: member.canRotate !== true,
                  onClick: () => onSession(member.id)
                }),
                taskButton('私聊', { onClick: () => onDm(member.id), 'aria-label': '与 ' + member.name + ' 单独对话' }),
                taskButton(removing === member.id ? '确认移出' : '移出', { disabled: members.length < 2 || busy, onClick: async () => {
                  if (removing !== member.id) return setRemoving(member.id)
                  if (await onRemove(member.id)) setRemoving('')
                } }))
            }),
            taskButton('＋ 邀请成员入群', { onClick: () => onSettings() })),
          menu === 'more' && h('div', { className: 'task-popover task-group-menu' },
            taskButton('管理成员', { onClick: () => onSettings() }),
            taskButton('删除群聊', { onClick: () => onSettings({ confirmDelete: true }) })),
          h('div', { className: 'task-scroll task-home-scroll' },
            h('div', { className: 'task-list-head' },
              h('span', null, '任务 · ' + tasks.filter(task => !closedTaskStates.has(task.status)).length + ' 未关闭'),
              taskButton('＋', { 'aria-label': '新建任务', disabled: members.every(member => member.paused),
                'aria-expanded': creating, onClick: () => setCreating(value => !value) })),
            (menu === 'filter' || filter) && h('select', {
              className: 'task-filter', 'aria-label': '按任务负责人筛选', value: filter,
              onChange: event => setFilter(event.target.value)
            }, h('option', { value: '' }, '所有负责人'),
            ...members.map(member => h('option', { key: member.id, value: member.id }, member.name))),
            creating && h(TaskForm, { members, creating: busy, close: () => setCreating(false),
              onCreate: async action => { if (await mutate(action)) setCreating(false) } }),
            problem && h('p', { className: 'task-problem', role: 'alert' }, problem),
            section('需要你', [...needs.map(row), ...shownApprovals.map(approvalRow)], { 'data-task-section': 'needs-you' }),
            section('进行中', working.map(row)), section('等待中', waiting.map(row)),
            closed.length > 0 && h('section', { className: 'task-section', 'data-task-section': 'closed' }, h('h3', null,
              taskButton((closedCount ? '▾' : '▸') + ' 已关闭', {
                'aria-expanded': closedCount > 0, onClick: () => setClosedCount(closedCount ? 0 : 5)
              }), h('small', null, closed.length)),
            ...closed.slice(0, closedCount).map(row),
            closedCount > 0 && closedCount < closed.length && taskButton('再显示 ' + (closed.length - closedCount) + ' 项',
              { onClick: () => setClosedCount(closed.length) })),
            !visibleTasks.length && !shownApprovals.length && h('p', { className: 'task-muted' }, '暂无任务'))
        ))
  }
}

export function renderRuntimeNotice(h, notice, FileLink) {
  const steer = {
    'steer-waiting': '等待审批后送达',
    'steer-restart': '中断后续跑',
    'steer-uncertain': '插话送达待确认，未自动重发',
    'steer-blocked': '未确认旧回合结束，插话未自动重发'
  }[notice.kind]
  if (steer) return h('div', { className: 'task-context-divider', role: 'status' }, notice.botName + ' · ' + steer)
  if (notice.kind === 'compact') return h('div', { className: 'task-context-divider', role: 'separator' }, '上下文已压缩')
  if (notice.kind === 'session-rotated' || notice.kind === 'session-restored' || notice.kind === 'session-handoff-failed') {
    const text = notice.kind === 'session-rotated'
      ? '换了新会话' + (notice.tokens ? '，旧会话用了 ' + notice.tokens.toLocaleString('zh-CN') + ' token' : '')
      : notice.kind === 'session-restored' ? '已退回旧会话' : '交接卡写入失败，已保留旧会话'
    return h('div', { className: 'task-context-divider', role: 'status' }, notice.botName + ' · ' + text,
      notice.kind === 'session-rotated' && notice.handoffPath && FileLink
        ? h(FileLink, { path: notice.handoffPath, label: '交接卡' }) : null)
  }
  const retry = /(?:reconnecting|retrying)[^\d]{0,16}(\d+)\s*\/\s*(\d+)/i.exec(notice.detail)
  const attempt = notice.attempt ?? retry?.[1]
  const max = notice.maxAttempts ?? retry?.[2]
  const label = /reconnect/i.test(notice.detail) ? ' 正在重连' : ' 正在重试'
  const reason = /timed out|timeout|超时/i.test(notice.detail) ? ' · 请求超时' : ''
  return h('details', { className: 'task-runtime-warning' },
    h('summary', null, h('span', { 'aria-hidden': true }, '⚠ '),
      (cliLabels[notice.runtime] ?? '模型') + label + (attempt && max ? '… ' + attempt + '/' + max : '') + reason,
      h('span', { className: 'task-muted' }, '详情')),
    notice.detail && h('p', null, notice.detail))
}
