import { createBotsStore } from './bots-store.js'
import { ensureBotsStyles } from './chat-styles.js'
import { createChatView } from './chat-view.js'
import { createGroupConfigModal } from './group-modal.js'
import { createResizeKit } from './resize-handle.js'
import { createRosterViews } from './roster-view.js'
import { createSidebarBridge } from './sidebar-bridge.js'

/**
 * Splits dsh-p5-bots into:
 * - RosterWorkspace (main key 'dsh-p5-bots'): pure member roster, no group tabs.
 * - ChatWorkspace (main key 'dsh-p5-bots-chat'): full-width group & 1-on-1 DM stage.
 * - SidebarBridge (sidebar.footer.action): portals "作战群聊" & "成员对话" above host workspaces.
 */
export function createAppShell(React, ReactDOM, ctx = {}) {
  const { createElement: h, useCallback, useEffect, useState } = React
  const store = createBotsStore()
  const ResizeKit = createResizeKit(React)
  const GroupConfigModal = createGroupConfigModal(React, ReactDOM)
  const layout = ctx?.layout

  const { RosterView, ProbeWorkspace, ChatModelBadge, ChatModelSettings } = createRosterViews(React, { store, layout, ResizeKit })
  const ChatView = createChatView(React, { store, layout, ResizeKit, ChatModelBadge, ChatModelSettings })
  const SidebarBridge = createSidebarBridge(React, ReactDOM, { store, layout, ResizeKit, GroupConfigModal })

  function RosterWorkspace() {
    const [probe, setProbe] = useState(false)
    const openProbe = useCallback(() => setProbe(true), [])

    useEffect(() => {
      ensureBotsStyles()
    }, [])

    if (probe) return h(ProbeWorkspace)
    return h('main', { 'data-p5-bots': 'roster' },
      h(RosterView, { openProbe })
    )
  }

  function ChatWorkspace() {
    useEffect(() => {
      ensureBotsStyles()
    }, [])

    return h('main', { 'data-p5-bots': 'chat' },
      h(ChatView)
    )
  }

  class PluginBoundary extends React.Component {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    componentDidCatch() { console.warn('怪盗团界面渲染失败。') }
    render() {
      return this.state.failed ? this.props.fallback : this.props.children
    }
  }

  const contain = (View, fallback) => function ProtectedView(props) {
    return h(PluginBoundary, { fallback }, h(View, props))
  }
  const warning = h('p', { 'data-p5-bots': 'error', role: 'alert' }, '怪盗团界面暂时不可用，请刷新窗口。')
  return { RosterWorkspace: contain(RosterWorkspace, warning), ChatWorkspace: contain(ChatWorkspace, warning),
    SidebarBridge: contain(SidebarBridge, null), store }
}
