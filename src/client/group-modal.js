import { assignPortraitMap } from '../runtime/capabilities.js'
import { renderMaskAvatar, useThemePortraits } from './avatars.js'
import { classifyGroupMemberDiff, resolveNextReplyMode } from './chat-helpers.js'
import { ensureBotsStyles } from './chat-styles.js'

// Mirrors the engine's DEFAULT_MAX_HOPS; a group saved with 0 hops never pauses its relay chain.
const DEFAULT_GROUP_HOPS = 8
const MAX_GROUP_HOPS = 999

export function createSessionChangeDialog(React) {
  const { createElement: h, useEffect, useRef, useState } = React
  return function SessionChangeDialog({ member, onClose, onAction }) {
    const dialog = useRef(null)
    const sending = useRef(false)
    const [busy, setBusy] = useState(false)
    const [mode, setMode] = useState('handoff')
    const [selected, setSelected] = useState('')
    const [problem, setProblem] = useState('')
    const previous = member.previousSessions ?? []
    const sessionId = previous.some(item => item.sessionId === selected) ? selected : previous[0]?.sessionId
    const disabled = busy || !member.canRotate
    useEffect(() => {
      const element = dialog.current
      const trigger = document.activeElement
      element.showModal()
      return () => {
        element.close()
        if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      }
    }, [])

    async function act(action, value) {
      if (disabled || sending.current) return
      sending.current = true
      setBusy(true)
      setProblem('')
      try {
        await onAction(action, value)
        onClose()
      } catch (error) {
        setProblem(error.message)
      } finally {
        sending.current = false
        setBusy(false)
      }
    }
    const button = (label, props = {}) => h('button', {
      type: 'button', className: 'p5-btn p5-btn-sm', ...props
    }, h('span', null, label))
    return h('div', { 'data-p5-bots': 'modal', 'data-p5-bots-modal': 'true' },
      h('dialog', {
        ref: dialog, className: 'p5-modal session-change-dialog', 'aria-label': '换新会话',
        onCancel(event) { event.preventDefault(); if (!sending.current) onClose() }
      },
      h('form', { onSubmit(event) { event.preventDefault(); void act('rotate', mode) } },
        h('div', { className: 'modal-head' }, h('span', null, member.name + ' · 换新会话'),
          button('✕', { 'aria-label': '关闭弹窗', onClick: onClose, disabled: busy })),
        h('div', { className: 'modal-body' },
          h('fieldset', { className: 'session-change-options', disabled },
            h('legend', null, '切换方式'),
            ...[['handoff', '交接后换（默认）'], ['direct', '直接换']].map(([value, label]) =>
              h('label', { key: value }, h('input', {
                type: 'radio', name: 'session-change-mode', value, checked: mode === value, onChange: () => setMode(value)
              }), label))),
          previous.length > 0 && h('div', { className: 'session-restore-row' },
            h('select', {
              'aria-label': '选择旧会话', value: sessionId ?? '', disabled, onChange: event => setSelected(event.target.value)
            }, ...previous.map(item => h('option', { key: item.sessionId, value: item.sessionId },
              new Date(item.rotatedAt).toLocaleString('zh-CN', { hour12: false })))),
            button('退回旧会话', { disabled: disabled || !sessionId, onClick: () => void act('restore', sessionId) })),
          (problem || !member.canRotate) && h('p', { role: 'alert' }, problem || member.rotateBlockedReason)),
        h('div', { className: 'modal-foot' }, h('span'),
          h('div', { className: 'modal-foot-right' },
            button('取消', { onClick: onClose, disabled: busy }),
            button(busy ? '处理中…' : '确认换会话', { type: 'submit', className: 'p5-btn p5-btn-primary', disabled }))))))
  }
}

/**
 * Unified Create / Edit / Delete Group modal portaled to document.body so it is
 * never clipped by sidebar overflow.
 */
export function createGroupConfigModal(React, ReactDOM) {
  const { createElement: h, useEffect, useLayoutEffect, useMemo, useRef, useState } = React

  function ModalModelBadge({ bot }) {
    const isPool = bot?.runtimeKind === 'pool' || String(bot?.selection?.runtime ?? '').startsWith('dsh-')
    const cap = isPool ? '◇' : '>_'
    const val = bot?.runtimeLabel ?? bot?.selection?.provider ?? bot?.selection?.runtime ?? 'DSH 模型池'
    return h('span', { className: 'p5-model-tag', title: val },
      h('span', { className: 'rt-cap' }, cap),
      h('span', { className: 'rt-val' }, val)
    )
  }

  return function GroupConfigModal({
    mode = 'create',
    group = null,
    bots = [],
    initialConfirmDelete = false,
    onClose,
    onSave,
    onDelete
  }) {
    const isEdit = mode === 'edit' && Boolean(group)
    const originalMemberIds = useMemo(
      () => (isEdit ? (group.members ?? []).map((m) => m.id) : []),
      [isEdit, group]
    )

    const [name, setName] = useState(() => (isEdit ? (group.name ?? '') : ''))
    const [selectedIds, setSelectedIds] = useState(() => (
      isEdit ? originalMemberIds : bots.slice(0, 4).map((b) => b.id)
    ))
    const [replyKind, setReplyKind] = useState(() => (
      isEdit ? (group.replyMode?.kind ?? 'mentions') : 'mentions'
    ))
    const [replyBotId, setReplyBotId] = useState(() => (
      isEdit && group.replyMode?.kind === 'bot' ? (group.replyMode.botId ?? '') : (bots[0]?.id ?? '')
    ))
    const [hopUnlimited, setHopUnlimited] = useState(() => isEdit && group.maxHops === 0)
    const [hopText, setHopText] = useState(() => String(isEdit && group.maxHops > 0 ? group.maxHops : DEFAULT_GROUP_HOPS))
    const [confirmDelete, setConfirmDelete] = useState(Boolean(initialConfirmDelete))
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const themePortraits = useThemePortraits(React)
    const portraitMap = useMemo(() => assignPortraitMap(bots), [bots])

    useEffect(() => {
      ensureBotsStyles()
    }, [])

    const dialogRef = useRef(null)
    const nameRef = useRef(null)
    const cancelDeleteRef = useRef(null)

    useLayoutEffect(() => {
      const trigger = document.activeElement
      return () => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      }
    }, [])

    useLayoutEffect(() => {
      (confirmDelete ? cancelDeleteRef.current : nameRef.current)?.focus({ preventScroll: true })
    }, [confirmDelete])

    function handleKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!busy) {
          if (confirmDelete && !initialConfirmDelete) setConfirmDelete(false)
          else onClose()
        }
      } else if (event.key === 'Tab') {
        const inputs = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
        const first = inputs[0]
        const last = inputs.at(-1)
        if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault()
          const target = event.shiftKey ? last : first
          target?.focus()
        }
      }
    }

    const toggleMember = (id) => {
      setSelectedIds((prev) => {
        const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
        if (replyKind === 'bot' && !next.includes(replyBotId)) {
          const resolved = resolveNextReplyMode({ kind: 'bot', botId: replyBotId }, next)
          setReplyKind(resolved.kind)
          setReplyBotId(resolved.botId ?? '')
        }
        return next
      })
    }

    const submit = async (event) => {
      event.preventDefault()
      if (!name.trim()) { setErr('请输入群聊名称'); return }
      if (selectedIds.length === 0) { setErr('请至少保留一名成员'); return }
      const hops = hopUnlimited ? 0 : Number(hopText)
      if (!hopUnlimited && !(Number.isInteger(hops) && hops >= 1 && hops <= MAX_GROUP_HOPS)) {
        setErr(`接力跳数请填 1 到 ${MAX_GROUP_HOPS} 的整数，或勾选「不限制」`)
        return
      }
      setBusy(true)
      setErr('')
      try {
        const replyMode = resolveNextReplyMode(
          replyKind === 'bot' ? { kind: 'bot', botId: replyBotId } : { kind: replyKind },
          selectedIds
        )
        await onSave({
          ...(isEdit ? { id: group.id } : {}),
          maxHops: hops,
          name: name.trim(),
          memberIds: selectedIds,
          replyMode
        })
        onClose()
      } catch (error) {
        setErr(error.message || '保存失败')
      } finally {
        setBusy(false)
      }
    }

    const handleConfirmDelete = async () => {
      if (!isEdit || !onDelete) return
      setBusy(true)
      setErr('')
      try {
        await onDelete(group.id)
        onClose()
      } catch (error) {
        setErr(error.message || '删除群聊失败')
        setBusy(false)
      }
    }

    const effectiveReplyValue = replyKind === 'bot' && selectedIds.includes(replyBotId)
      ? `bot:${replyBotId}`
      : (replyKind === 'bot' ? 'mentions' : replyKind)

    const diffLabelMap = {
      existing: { text: '已在群内', cls: 'is-existing' },
      added: { text: '新增', cls: 'is-added' },
      removed: { text: '将移出', cls: 'is-removed' }
    }

    const modalTree = h('div', {
      'data-p5-bots': 'modal',
      'data-p5-bots-modal': 'true',
      className: 'p5-modal-portal-root'
    },
    h('div', {
      className: 'modal-backdrop',
      ref: dialogRef, onKeyDown: handleKey, 'data-shortcut-modal': 'p5-bots-group',
      role: 'dialog',
      'aria-modal': true,
      'aria-label': isEdit ? '管理群聊' : '新建作战群聊',
      onClick: (event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }
    },
    h('form', { className: 'p5-modal', onSubmit: submit },
      h('div', { className: 'modal-head' },
        h('span', null, isEdit ? '管理群聊与成员' : '＋ 新建作战群聊'),
        h('button', {
          type: 'button',
          className: 'p5-btn p5-btn-sm p5-btn-ghost',
          'aria-label': '关闭弹窗',
          disabled: busy,
          onClick: onClose
        }, h('span', null, '✕'))
      ),
      h('div', { className: 'modal-body' },
        err && h('div', { className: 'chat-error-banner', role: 'alert' }, err),
        h('label', null,
          h('div', { style: { marginBottom: '4px', fontWeight: 800, fontSize: '13px' } }, '群聊名称'),
          h('input', {
            className: 'p5-input',
            ref: nameRef,
            value: name,
            maxLength: 64,
            placeholder: '例如：P5 插件冲刺群',
            disabled: busy,
            onChange: (event) => setName(event.target.value)
          })
        ),
        h('div', null,
          h('div', { style: { marginBottom: '8px', fontWeight: 800, fontSize: '13px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            h('span', null, `选择成员（已选 ${selectedIds.length}）`),
            isEdit && h('span', { style: { fontSize: '12px', color: 'var(--text-muted)', fontWeight: 400 } }, '在群老成员保留原有上下文')
          ),
          bots.length === 0
            ? h('div', { style: { fontSize: '13px', color: 'var(--text-muted)', padding: '12px', border: '2px dashed var(--line-subtle)' } },
                '名册中暂无成员，请先在「怪盗团」招募成员。'
              )
            : h('div', { className: 'modal-members' },
                ...bots.map((bot) => {
                  const checked = selectedIds.includes(bot.id)
                  const diff = isEdit ? classifyGroupMemberDiff(bot.id, originalMemberIds, selectedIds) : 'none'
                  const badge = diffLabelMap[diff]
                  return h('label', {
                    key: bot.id,
                    className: `modal-member-opt ${checked ? 'is-checked' : ''} ${diff === 'removed' ? 'is-removed' : ''}`
                  },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    disabled: busy,
                    onChange: () => toggleMember(bot.id)
                  }),
                  renderMaskAvatar(h, {
                    avatar: bot.avatar,
                    botId: bot.id,
                    name: bot.name,
                    portraitIndex: portraitMap.get(bot.id),
                    themePortraits,
                    size: 'sm',
                    selected: checked
                  }),
                  h('div', { style: { minWidth: 0, flex: 1 } },
                    h('div', { className: 'modal-member-name-row' },
                      h('span', { style: { fontWeight: 800, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, bot.name),
                      badge && h('span', { className: `modal-member-diff ${badge.cls}` }, badge.text)
                    ),
                    h(ModalModelBadge, { bot })
                  ))
                })
              )
        ),
        h('div', null,
          h('div', { style: { marginBottom: '4px', fontWeight: 800, fontSize: '13px' } }, '默认回复对象（无 @ 提及时）'),
          h('select', {
            className: 'p5-select',
            'aria-label': '默认回复对象',
            value: effectiveReplyValue,
            disabled: busy,
            onChange: (event) => {
              const v = event.target.value
              if (v.startsWith('bot:')) { setReplyKind('bot'); setReplyBotId(v.slice(4)) }
              else { setReplyKind(v); setReplyBotId('') }
            }
          },
          h('option', { value: 'mentions' }, '只有被 @ 的才回'),
          h('option', { value: 'all' }, '全体成员'),
          ...bots.filter((b) => selectedIds.includes(b.id)).map((b) =>
            h('option', { key: b.id, value: `bot:${b.id}` }, `指定成员：${b.name}`)
          ))
        ),
        h('div', null,
          h('div', { style: { marginBottom: '4px', fontWeight: 800, fontSize: '13px' } }, '接力跳数上限'),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' } },
            h('input', {
              className: 'p5-input', type: 'number', inputMode: 'numeric', min: 1, max: MAX_GROUP_HOPS, step: 1,
              'aria-label': '接力跳数上限', style: { width: '96px' }, value: hopText,
              disabled: busy || hopUnlimited, onChange: (event) => setHopText(event.target.value)
            }),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px' } },
              h('input', {
                type: 'checkbox', checked: hopUnlimited, disabled: busy,
                onChange: (event) => setHopUnlimited(event.target.checked)
              }),
              '不限制')
          ),
          h('div', { style: { marginTop: '4px', fontSize: '12px', color: 'var(--text-muted)' } },
            hopUnlimited
              ? '不限制时，成员之间可能互相叫个不停并一直消耗额度，需要时在群里点「停止」。'
              : '成员互相叫来叫去，达到这个次数就暂停，点「继续」再放行同样的次数。新上限只对之后开始的接力生效。')
        ),
        isEdit && confirmDelete && h('div', { className: 'modal-danger-confirm', role: 'alert' },
          h('div', { className: 'modal-danger-copy' },
            h('strong', null, `确认删除群聊「${group.name}」？`),
            h('span', null, '将停止该群正在运行的回合，并永久清除群消息与历史记录（成员档案与私聊保留）。')
          ),
          h('div', { className: 'modal-danger-actions' },
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm',
              disabled: busy,
              ref: cancelDeleteRef,
              onClick: () => setConfirmDelete(false)
            }, h('span', null, '取消')),
            h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm p5-btn-danger',
              disabled: busy,
              onClick: handleConfirmDelete
            }, h('span', null, busy ? '删除中…' : '确认删除群聊'))
          )
        )
      ),
      h('div', { className: 'modal-foot modal-foot-split' },
        isEdit
          ? h('button', {
              type: 'button',
              className: 'p5-btn p5-btn-sm p5-btn-danger',
              disabled: busy || confirmDelete,
              onClick: () => setConfirmDelete(true)
            }, h('span', null, '删除群聊'))
          : h('span'),
        h('div', { className: 'modal-foot-right' },
          h('button', { type: 'button', className: 'p5-btn', disabled: busy, onClick: onClose }, h('span', null, '取消')),
          h('button', {
            type: 'submit',
            className: 'p5-btn p5-btn-primary',
            disabled: busy || selectedIds.length === 0
          }, h('span', null, busy ? (isEdit ? '保存中…' : '创建中…') : (isEdit ? '保存设置' : '创建群聊')))
        )
      )
    )))

    if (ReactDOM?.createPortal && typeof document !== 'undefined' && document.body) {
      return ReactDOM.createPortal(modalTree, document.body)
    }
    return modalTree
  }
}
