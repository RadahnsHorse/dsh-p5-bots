import { assignPortraitMap } from '../runtime/capabilities.js'
import { renderMaskAvatar, useThemePortraits } from './avatars.js'
import { buildSidebarDmEntries, buildSidebarGroups } from './bots-store.js'
import { ensureBotsStyles } from './chat-styles.js'
import { createSidebarDragSession, moveBefore, sidebarSectionName } from './sidebar-order.js'

/**
 * Sidebar bridge mounted on DSH `sidebar.footer.action`.
 * Portals collapsible "作战群聊" & "成员对话" sections right above `[data-slot="sidebar.workspaces"]`
 * inside `.regionArea` without touching `.scrollRegion` or `.scrollArea`.
 */
export function createSidebarBridge(React, ReactDOM, { store, layout, ResizeKit, GroupConfigModal }) {
  const { createElement: h, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
  const { useResizableSize, ResizeHandle } = ResizeKit

  function useActivePanelId() {
    const panelInfo = layout?.panelInfo
    return useSyncExternalStore(
      panelInfo?.subscribe ? panelInfo.subscribe : () => () => {},
      () => panelInfo?.getSnapshot?.()?.activePanelId ?? null,
      () => null
    )
  }

  function findRegionMountTarget() {
    if (typeof document === 'undefined') return null
    const sidebar = document.querySelector('[data-slot="sidebar"]')
    if (!sidebar) return null
    const workspaces = sidebar.querySelector('[data-slot="sidebar.workspaces"]')
    if (!workspaces || !workspaces.parentElement) return null
    return { regionArea: workspaces.parentElement, workspaces }
  }

  return function SidebarBridge({ wide = true } = {}) {
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    const activePanelId = useActivePanelId()
    const themePortraits = useThemePortraits(React)

    const [groupsOpen, setGroupsOpen] = useState(true)
    const [dmsOpen, setDmsOpen] = useState(true)
    const [portalHost, setPortalHost] = useState(null)
    const scrollBoxRef = useRef(null)

    const [sidebarHeight, setSidebarHeight, resetSidebarHeight] = useResizableSize({
      storageKey: 'p5-bots.size.sidebar-bots-h',
      defaultSize: 320,
      min: 168,
      max: 520,
      allowNull: true
    })

    useEffect(() => {
      ensureBotsStyles()
      return store.retainStream()
    }, [])

    // Create & attach the portal mount node inside `.regionArea` right before `[data-slot="sidebar.workspaces"]`.
    useEffect(() => {
      if (typeof document === 'undefined') return undefined
      const host = document.createElement('div')
      host.setAttribute('data-p5-bots-sidebar-host', '')
      let attached = false

      const attach = () => {
        const target = findRegionMountTarget()
        if (!target) return false
        if (host.parentElement !== target.regionArea || host.nextElementSibling !== target.workspaces) {
          target.regionArea.insertBefore(host, target.workspaces)
        }
        attached = true
        setPortalHost(host)
        return true
      }

      attach()
      const observer = typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            if (!attached || !host.isConnected) attach()
          })
        : null
      if (observer && document.body) {
        observer.observe(document.body, { childList: true, subtree: true })
      }

      return () => {
        observer?.disconnect()
        host.remove()
        setPortalHost(null)
      }
    }, [])

    // Keep narrow rail (56px) and Windows titlebar clearance completely untouched when collapsed.
    useEffect(() => {
      if (!portalHost) return
      portalHost.style.display = wide && snapshot.chatAvailable ? '' : 'none'
    }, [portalHost, wide, snapshot.chatAvailable])

    const chatState = snapshot.chatState
    const bots = useMemo(() => {
      if (Array.isArray(chatState?.bots) && chatState.bots.length > 0) return chatState.bots
      return Array.isArray(snapshot.rosterBots) ? snapshot.rosterBots : []
    }, [chatState?.bots, snapshot.rosterBots])

    const groups = useMemo(() => buildSidebarGroups(chatState), [chatState])
    const dmEntries = useMemo(() => buildSidebarDmEntries(bots, chatState), [bots, chatState])
    const groupsRef = useRef(groups)
    const dmRef = useRef(dmEntries)
    groupsRef.current = groups
    dmRef.current = dmEntries
    const dragRef = useRef(null)
    const stopDragRef = useRef(null)
    const settleRef = useRef(null)
    const [drag, setDrag] = useState(null)
    const [settling, setSettling] = useState(false)
    const portraitMap = useMemo(() => assignPortraitMap(bots), [bots])

    useEffect(() => () => {
      stopDragRef.current?.()
      settleRef.current?.()
    }, [])

    function measureRows(kind, movingId, point) {
      const sectionName = sidebarSectionName(kind)
      if (!sectionName || typeof document === 'undefined' || !point) return { kind, rows: [], inside: false }
      const list = document.querySelector(`[data-p5-sb-section="${sectionName}"] .p5-sb-list`)
      if (!list) return { kind, rows: [], inside: false }
      const rect = list.getBoundingClientRect()
      const scroll = typeof list.closest === 'function' ? list.closest('.p5-sb-scroll') : null
      const limit = scroll?.getBoundingClientRect?.() ?? rect
      const bounds = {
        left: Math.max(rect.left, limit.left),
        right: Math.min(rect.right, limit.right),
        top: Math.max(rect.top, limit.top),
        bottom: Math.min(rect.bottom, limit.bottom)
      }
      const inside = bounds.right >= bounds.left && bounds.bottom >= bounds.top &&
        point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom
      if (!inside) return { kind, rows: [], inside: false }
      return {
        kind,
        inside: true,
        rows: [...list.querySelectorAll('[data-sb-item]')]
          .filter((element) => element.getAttribute('data-sb-item') !== movingId)
          .map((element) => {
            const box = element.getBoundingClientRect()
            return { id: element.getAttribute('data-sb-item'), top: box.top, bottom: box.bottom }
          })
      }
    }

    function releaseSidebarFocus() {
      if (typeof document === 'undefined') return
      const active = document.activeElement
      if (!active || typeof active.blur !== 'function') return
      const inSidebar = typeof active.closest === 'function' && active.closest('[data-p5-bots-sidebar]')
      if (inSidebar) active.blur()
    }

    function armHoverSettle() {
      settleRef.current?.()
      setSettling(true)
      const clear = () => {
        window.removeEventListener('pointermove', clear)
        if (settleRef.current === clear) settleRef.current = null
        setSettling(false)
      }
      settleRef.current = clear
      window.addEventListener('pointermove', clear)
    }

    function beginDrag(event, kind, id) {
      const session = createSidebarDragSession()
      if (!session.start(event, kind, id)) return
      event.preventDefault()
      event.stopPropagation()
      stopDragRef.current?.()
      settleRef.current?.()
      dragRef.current = session
      setDrag(session.snapshot())
      const onMove = (ev) => {
        const current = dragRef.current
        if (!current) return
        const snap = current.snapshot()
        setDrag(current.move(ev, measureRows(snap.kind, snap.id, { x: ev.clientX, y: ev.clientY })))
      }
      const stop = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        stopDragRef.current = null
      }
      const finishDrag = (cancelled, event) => {
        stop()
        const current = dragRef.current
        dragRef.current = null
        if (!current) return
        if (!cancelled && event) {
          const snap = current.snapshot()
          current.move(event, measureRows(snap.kind, snap.id, { x: event.clientX, y: event.clientY }))
        }
        const result = current.finish({ cancelled })
        releaseSidebarFocus()
        setDrag(null)
        if (result.active) armHoverSettle()
        if (result.open) {
          const action = result.kind === 'groups'
            ? store.openGroup(result.id, layout)
            : store.openDm(result.id, layout)
          void Promise.resolve(action).catch(() => {})
          return
        }
        if (!result.save) return
        const items = result.kind === 'groups' ? groupsRef.current : dmRef.current
        const idOf = result.kind === 'groups' ? (item) => item.id : (item) => item.botId
        const ids = items.map(idOf)
        const nextIds = moveBefore(ids, result.id, result.beforeId)
        if (nextIds.some((value, index) => value !== ids[index])) {
          void store.saveSidebarOrder(result.kind, nextIds).catch(() => {})
        }
      }
      const onUp = (event) => finishDrag(false, event)
      const onCancel = (event) => finishDrag(true, event)
      stopDragRef.current = stop
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
    }

    const isChatPanelActive = activePanelId === 'dsh-p5-bots-chat'
    const activeTargetId = isChatPanelActive ? snapshot.activeTargetId : null

    const modalGroup = useMemo(() => {
      if (snapshot.modal?.mode !== 'edit') return null
      const gid = snapshot.modal.groupId
      if (chatState?.active?.group?.id === gid) return chatState.active.group
      return groups.find((g) => g.id === gid) ?? null
    }, [snapshot.modal, chatState?.active?.group, groups])

    const sidebarContent = (wide && snapshot.chatAvailable && portalHost && ReactDOM?.createPortal)
      ? ReactDOM.createPortal(
        h('section', {
          'data-p5-bots-sidebar': '',
          'data-theme-portraits': themePortraits ? 'true' : 'false',
          className: [drag?.active ? 'is-reordering' : '', settling ? 'is-settling' : ''].filter(Boolean).join(' '),
          'aria-label': '怪盗团群聊与成员对话'
        },
        h('div', {
          ref: scrollBoxRef,
          className: 'p5-sb-scroll',
          style: sidebarHeight != null
            ? { height: `${sidebarHeight}px`, maxHeight: `${sidebarHeight}px` }
            : { maxHeight: '320px' }
        },
        // 作战群聊小节
        h('div', { className: 'p5-sb-section', 'data-p5-sb-section': 'groups' },
          h('div', { className: 'p5-sb-header' },
            h('button', {
              type: 'button',
              className: 'p5-sb-toggle',
              'aria-expanded': groupsOpen,
              onClick: () => setGroupsOpen((v) => !v)
            },
            h('span', { className: 'p5-sb-caret', 'aria-hidden': true }, groupsOpen ? '▾' : '▸'),
            h('span', { className: 'p5-sb-title' }, '作战群聊'),
            h('span', { className: 'p5-sb-count' }, String(groups.length))),
            h('button', {
              type: 'button',
              className: 'p5-sb-icon-btn',
              'aria-label': '新建群聊',
              title: '新建作战群聊',
              onClick: () => store.openCreateGroupModal()
            }, '＋')
          ),
          groupsOpen && h('div', { className: 'p5-sb-list', role: 'list' },
            groups.length === 0
              ? h('div', { className: 'p5-sb-empty' },
                  bots.length > 0
                    ? h('button', {
                        type: 'button',
                        className: 'p5-sb-empty-btn',
                        onClick: () => store.openCreateGroupModal()
                      }, '＋ 新建作战群聊')
                    : h('button', {
                        type: 'button',
                        className: 'p5-sb-empty-btn',
                        onClick: () => layout?.selectPanel?.('dsh-p5-bots')
                      }, '前往怪盗团招募成员')
                )
              : [
                  ...groups.map((g) => {
                  const isActive = activeTargetId === g.id
                  const hasApproval = (g.approvalCount ?? 0) > 0
                  const hasWorking = (g.workingCount ?? 0) > 0
                  const hasQueued = (g.queuedCount ?? 0) > 0
                  const statusClass = hasApproval ? 'is-approval' : hasWorking ? 'is-working' : hasQueued ? 'is-queued' : 'is-idle'
                  const memberCount = Array.isArray(g.members) ? g.members.length : (g.memberCount ?? 0)
                  const dragging = drag?.active && drag.inside && drag.kind === 'groups' && drag.id === g.id
                  const showLine = drag?.active && drag.inside && drag.kind === 'groups' && drag.beforeId === g.id && drag.id !== g.id
                  return h(React.Fragment, { key: g.id },
                  showLine ? h('div', { className: 'p5-sb-drop-line', 'aria-hidden': true }) : null,
                  h('div', {
                    role: 'listitem',
                    className: `p5-sb-row${isActive ? ' is-active' : ''}${dragging ? ' is-dragging' : ''}`,
                    'data-sb-group': g.id,
                    'data-sb-item': g.id,
                    onContextMenu: (event) => {
                      if (drag?.active && drag.kind === 'groups' && drag.id === g.id) event.preventDefault()
                    }
                  },
                  h('button', {
                    type: 'button',
                    className: 'p5-sb-handle',
                    'aria-label': `拖动排序 ${g.name}`,
                    title: '拖动排序',
                    onPointerDown: (event) => beginDrag(event, 'groups', g.id),
                    onClick: (event) => { event.preventDefault(); event.stopPropagation() }
                  }),
                  h('button', {
                    type: 'button',
                    className: 'p5-sb-row-main',
                    'aria-current': isActive ? 'page' : undefined,
                    title: `${g.name}（${memberCount} 人）`,
                    onClick: () => void store.openGroup(g.id, layout).catch(() => {})
                  },
                  h('span', { className: `p5-sb-dot ${statusClass}`, 'aria-hidden': true }),
                  h('span', { className: 'p5-sb-row-name' }, g.name),
                  hasApproval
                    ? h('span', { className: 'p5-sb-badge is-approval', title: `${g.approvalCount} 项待审批` }, String(g.approvalCount))
                    : h('span', { className: 'p5-sb-row-meta' }, String(memberCount))),
                  h('div', { className: 'p5-sb-row-actions' },
                    h('button', {
                      type: 'button',
                      className: 'p5-sb-action-btn',
                      'aria-label': `管理群聊 ${g.name}`,
                      title: '管理成员与群设置',
                      onClick: (event) => {
                        event.stopPropagation()
                        store.openEditGroupModal(g.id)
                      }
                    }, '⋯'),
                    h('button', {
                      type: 'button',
                      className: 'p5-sb-action-btn is-danger',
                      'aria-label': `删除群聊 ${g.name}`,
                      title: '删除群聊',
                      onClick: (event) => {
                        event.stopPropagation()
                        store.openEditGroupModal(g.id, { confirmDelete: true })
                      }
                    }, '✕')
                  ))
                  )
                }),
                drag?.active && drag.inside && drag.kind === 'groups' && drag.beforeId === null
                  ? h('div', { key: 'groups-drop-end', className: 'p5-sb-drop-line', 'aria-hidden': true })
                  : null
                ]
          )
        ),

        // 成员对话（1 对 1 私聊）小节
        h('div', { className: 'p5-sb-section', 'data-p5-sb-section': 'dms' },
          h('div', { className: 'p5-sb-header' },
            h('button', {
              type: 'button',
              className: 'p5-sb-toggle',
              'aria-expanded': dmsOpen,
              onClick: () => setDmsOpen((v) => !v)
            },
            h('span', { className: 'p5-sb-caret', 'aria-hidden': true }, dmsOpen ? '▾' : '▸'),
            h('span', { className: 'p5-sb-title' }, '成员对话'),
            h('span', { className: 'p5-sb-count' }, String(dmEntries.length)))
          ),
          dmsOpen && h('div', { className: 'p5-sb-list', role: 'list' },
            dmEntries.length === 0
              ? h('div', { className: 'p5-sb-empty' },
                  h('button', {
                    type: 'button',
                    className: 'p5-sb-empty-btn',
                    onClick: () => layout?.selectPanel?.('dsh-p5-bots')
                  }, '暂无成员，去招募')
                )
              : [
                  ...dmEntries.map((entry) => {
                  const bot = entry.bot
                  const isActive = activeTargetId === entry.id
                  const hasApproval = entry.approvalCount > 0
                  const hasWorking = entry.workingCount > 0
                  const isPaused = Boolean(bot.paused)
                  const statusClass = hasApproval ? 'is-approval' : hasWorking ? 'is-working' : isPaused ? 'is-paused' : 'is-idle'
                  const dragging = drag?.active && drag.inside && drag.kind === 'bots' && drag.id === bot.id
                  const showLine = drag?.active && drag.inside && drag.kind === 'bots' && drag.beforeId === bot.id && drag.id !== bot.id
                  return h(React.Fragment, { key: entry.id },
                  showLine ? h('div', { className: 'p5-sb-drop-line', 'aria-hidden': true }) : null,
                  h('div', {
                    role: 'listitem',
                    className: `p5-sb-row${isActive ? ' is-active' : ''}${dragging ? ' is-dragging' : ''}`,
                    'data-sb-dm': bot.id,
                    'data-sb-item': bot.id,
                    onContextMenu: (event) => {
                      if (drag?.active && drag.kind === 'bots' && drag.id === bot.id) event.preventDefault()
                    }
                  },
                  h('button', {
                    type: 'button',
                    className: 'p5-sb-handle',
                    'aria-label': `拖动排序 ${bot.name}`,
                    title: '拖动排序',
                    onPointerDown: (event) => beginDrag(event, 'bots', bot.id),
                    onClick: (event) => { event.preventDefault(); event.stopPropagation() }
                  }),
                  h('button', {
                    type: 'button',
                    className: 'p5-sb-row-main',
                    'aria-current': isActive ? 'page' : undefined,
                    title: `与 ${bot.name} 单独对话`,
                    onClick: () => void store.openDm(bot.id, layout).catch(() => {})
                  },
                  h('span', { className: 'p5-sb-avatar' },
                    renderMaskAvatar(h, {
                      avatar: bot.avatar,
                      botId: bot.id,
                      name: bot.name,
                      portraitIndex: portraitMap.get(bot.id),
                      themePortraits,
                      size: 'xs',
                      selected: isActive
                    })
                  ),
                  h('span', { className: 'p5-sb-row-name' }, bot.name),
                  hasApproval
                    ? h('span', { className: 'p5-sb-badge is-approval', title: `${entry.approvalCount} 项待审批` }, String(entry.approvalCount))
                    : h('span', { className: `p5-sb-dot ${statusClass}`, 'aria-hidden': true })))
                  )
                }),
                drag?.active && drag.inside && drag.kind === 'bots' && drag.beforeId === null
                  ? h('div', { key: 'bots-drop-end', className: 'p5-sb-drop-line', 'aria-hidden': true })
                  : null
                ]
          )
        )),

        // 左栏群聊私聊区与工作区之间的拖拽底边
        h(ResizeHandle, {
          axis: 'vertical',
          handleId: 'sidebar-bots',
          size: sidebarHeight ?? 320,
          getStartSize: () => scrollBoxRef.current?.getBoundingClientRect?.().height ?? 220,
          min: 168,
          max: 520,
          invert: false,
          label: '拖动调整群聊与私聊区高度',
          className: 'p5-sb-resize-handle',
          onChange: setSidebarHeight,
          onReset: resetSidebarHeight
        })),
        portalHost
      )
      : null

    const modalNode = snapshot.modal
      ? h(GroupConfigModal, {
          key: snapshot.modal.mode === 'edit' ? `edit-${snapshot.modal.groupId}-${snapshot.modal.confirmDelete ? 'del' : 'cfg'}` : 'create-group',
          mode: snapshot.modal.mode,
          group: modalGroup,
          bots,
          initialConfirmDelete: Boolean(snapshot.modal.confirmDelete),
          onClose: () => store.closeModal(),
          onSave: (payload) => store.saveGroup(payload, layout),
          onDelete: (groupId) => store.deleteGroup(groupId)
        })
      : null

    if (!sidebarContent && !modalNode) return null
    return h(React.Fragment, null, sidebarContent, modalNode)
  }
}
