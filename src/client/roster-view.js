import {
  assignPortraitMap, catalogModelDisplay, cliCapabilities, cliLabels, isCliModelId,
  PORTRAIT_IDS, portraitIndexFromId, splitSavedModel
} from '../runtime/capabilities.js'
import { RUNTIME_PARALLEL_CAP, slotLimitFor } from '../runtime/concurrency.js'
import { DEFAULT_CONTEXT_LIMIT, ESTIMATED_CONTEXT_WINDOW, parseContextLimitK, resolveContextLimit } from '../runtime/context-limit.js'
import { renderMaskAvatar, useThemePortraits } from './avatars.js'
import { BOTS_CHAT_API, botsJsonFetch, waitForBotsRuntime, watchDesktopInstall } from './bots-store.js'
import {
  buildCliAgentOptions,
  pickDefaultCliRuntime,
  pickDefaultPoolSelection
} from './chat-helpers.js'

// Roster UI from M4, upgraded for 0.1.7: pure member management, DSH pool default,
// passive CLI inventory greying, 1-on-1 DM entry, and resizable split/doc panes.
export function createRosterViews(React, deps = {}) {
  const { createElement: h, useEffect, useRef, useState } = React
  const { store, layout, ResizeKit } = deps
  const useResizableSize = ResizeKit?.useResizableSize
  const ResizeHandle = ResizeKit?.ResizeHandle

  const api = '/api/p5-bots'
  const roster = '/roster'
  const runtime = '/runtime'
  const sizeLimit = 2 * 1024 * 1024
  const poolFallbackNames = new Map([
    ['deepseek', 'DeepSeek'],
    ['deepseek-official', 'DeepSeek 官方'],
    ['openai-codex', 'ChatGPT']
  ])
  const states = {
    idle: '空闲', working: '工作中', queued: '排队', 'needs-you': '等你决定',
    error: '出错', paused: '暂停', 'hop-paused': '跳数暂停', 'no-reply': '没什么要说的',
    checking: '检查中', unknown: '状态不可用'
  }
  const statusLabels = {
    ready: '✓ 已登录', 'needs-login': '未登录', 'missing-cli': 'CLI 未安装',
    'needs-config': '待配置', 'rate-limited': '暂时限流', 'unsupported-version': 'CLI 版本不受支持', unavailable: '出错',
    checking: '检查中'
  }

  function url(path, params) {
    return api + path + (params ? '?' + new URLSearchParams(params) : '')
  }

  async function request(path, { method = 'GET', body, params, signal, binary = false } = {}) {
    await waitForBotsRuntime()
    signal?.throwIfAborted()
    const response = await fetch(url(path, params), {
      method, credentials: 'same-origin', signal,
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
        body: binary ? body : JSON.stringify(body)
      })
    })
    if (!response.ok) {
      const result = await response.json().catch(() => ({}))
      const error = new Error(result.error?.message ?? result.error ?? `宿主返回 ${response.status}`)
      error.status = response.status
      throw error
    }
    return binary ? response.blob() : response.json()
  }

  const isPool = value => value.runtime.startsWith('dsh-')
  const modeOf = value => isPool(value) ? value.runtime === 'dsh-agent' ? 'work' : 'chat' : value.mode
  const canSaveModel = (selection, cliInventory, recruit = false) => {
    if (isPool(selection)) return (selection.model === undefined && selection.provider === undefined) ||
      Boolean(selection.model && selection.provider)
    if (recruit && cliInventory?.clis?.[selection.runtime]?.available === false) return false
    return !selection.customModel || isCliModelId(selection.model)
  }
  const customOption = ':custom'
  // Where a member lands when the permission it had does not exist on the runtime it moves to.
  const fallbackPermission = id => id === 'pi' ? 'read-only' : id === 'minimax' ? 'workspace-write' : 'ask'

  function useCliInventory(refresh = 0) {
    const [inventory, setInventory] = useState(null)
    useEffect(() => {
      const controller = new AbortController()
      const { signal } = controller
      request(runtime + '/cli-inventory', { signal }).then(result => {
        if (!signal.aborted && result && typeof result === 'object') setInventory(result)
      }).catch(() => {
        // Older or probe hosts without /cli-inventory gracefully fall back to unknown (enabled).
      })
      return () => controller.abort()
    }, [refresh])
    return inventory
  }
  function agentName(selection, providerLabel) {
    if (!isPool(selection)) return cliLabels[selection.runtime] ?? selection.runtime
    const label = providerLabel?.trim()
    if (label && label !== selection.provider) return label
    return poolFallbackNames.get(selection.provider) ?? 'DSH 模型池'
  }
  const errorText = error => String(error.message ?? error)
  const prepare = ({ name, role, selection, permission, effortCap, effortOrder, maxConcurrent }) => ({
    name, role, selection, permission,
    ...(effortCap ? { effortCap } : {}),
    ...(Array.isArray(effortOrder) && effortOrder.length ? { effortOrder } : {}),
    ...(maxConcurrent === undefined ? {} : { maxConcurrent })
  })

  const catalogRequests = new Map()
  const catalogCache = new Map()
  // The newest read per cache key; an older answer may still reach its own caller but never the cache.
  const catalogOwner = new Map()
  const statusCache = new Map()
  const clientCatalogTtl = 60_000
  const clientStatusTtl = 30_000
  // Pi lists its efforts for the chosen model only, so a model change reloads the catalog; the
  // previous list stays on screen (with the fields locked) instead of emptying the selects.
  let lastPiCatalog = null

  function cachedValue(cache, key) {
    const hit = cache.get(key)
    if (!hit) return undefined
    if (hit.expires <= Date.now()) { cache.delete(key); return undefined }
    return hit.value
  }

  function invalidateClientCache(runtimeId) {
    for (const key of [...catalogCache.keys()]) if (key.includes(JSON.stringify(runtimeId))) catalogCache.delete(key)
    for (const key of [...statusCache.keys()]) if (key.includes(JSON.stringify(runtimeId))) statusCache.delete(key)
  }

  // Only the chosen Pi model carries its effort list; the other rows must still read as "none".
  const withEffortLists = catalog => catalog && Array.isArray(catalog.providers)
    ? { ...catalog, providers: catalog.providers.map(entry => Array.isArray(entry?.models)
      ? { ...entry, models: entry.models.map(row => Array.isArray(row?.efforts) ? row : { ...row, efforts: [] }) } : entry) }
    : catalog

  function loadCatalog(runtimeId, authMode, refresh, retries, botId, model) {
    const cacheKey = JSON.stringify([runtimeId, authMode, botId, model])
    // A retry or an explicit refresh asks the host to skip what it remembered about this CLI and look again.
    const explicit = Boolean(retries || refresh)
    if (explicit) {
      invalidateClientCache(runtimeId)
    } else {
      const hit = cachedValue(catalogCache, cacheKey)
      if (hit) return Promise.resolve(hit)
    }
    const key = JSON.stringify([runtimeId, authMode, refresh, retries, botId, model])
    if (!catalogRequests.has(key)) {
      const params = { runtime: runtimeId, ...(authMode ? { authMode } : {}), ...(explicit ? { fresh: '1' } : {}), ...(botId ? { botId } : {}),
        ...(model ? { model } : {}) }
      // An ordinary read overtaken by an explicit one must not put its older list back afterwards.
      const owner = {}
      if (explicit || !catalogOwner.has(cacheKey)) catalogOwner.set(cacheKey, owner)
      catalogRequests.set(key, request(runtime + '/models', { params })
        .then(catalog => {
          if (runtimeId === 'pi') catalog = withEffortLists(catalog)
          const owns = catalogOwner.get(cacheKey) === owner
          if (owns && runtimeId !== 'minimax' && catalog?.state === 'ready') catalogCache.set(cacheKey, { value: catalog, expires: Date.now() + clientCatalogTtl })
          if (owns && runtimeId === 'pi' && catalog?.state === 'ready') lastPiCatalog = catalog
          return catalog
        })
        .finally(() => {
          catalogRequests.delete(key)
          if (catalogOwner.get(cacheKey) === owner) catalogOwner.delete(cacheKey)
        }))
    }
    return catalogRequests.get(key)
  }

  function useCatalog(runtimeId, enabled = true, authMode, refresh = 0, retries = 0, memberId, model) {
    const botId = runtimeId === 'minimax' ? memberId : undefined
    const piModel = runtimeId === 'pi' && model ? model : undefined
    const cacheKey = JSON.stringify([runtimeId, authMode, botId, piModel])
    const immediate = enabled && !refresh && !retries ? cachedValue(catalogCache, cacheKey) : undefined
    const [current, setCurrent] = useState({})
    const key = JSON.stringify([runtimeId, authMode, refresh, retries, botId, piModel])
    useEffect(() => {
      if (!enabled) return
      if (immediate) { setCurrent({ key, catalog: immediate }); return }
      let active = true
      loadCatalog(runtimeId, authMode, refresh, retries, botId, piModel).then(catalog => {
        if (active) setCurrent({ key, catalog })
      }).catch(error => {
        if (active) setCurrent({ key, error: error.status === 404 ? '运行目录尚不可用' : errorText(error) })
      })
      return () => { active = false }
    }, [key, enabled])
    if (current.key === key) return current
    if (immediate) return { catalog: immediate }
    if (runtimeId === 'pi' && enabled && lastPiCatalog) return { catalog: lastPiCatalog, loading: true }
    return { loading: enabled }
  }

  function useStatus(selection, permission, refresh, enabled = true, retries = 0, botId) {
    const body = { ...selection, permission, ...(selection.runtime === 'minimax' && botId ? { botId } : {}) }
    const cacheKey = JSON.stringify(body)
    const immediate = enabled && !refresh && !retries && canSaveModel(selection) ? cachedValue(statusCache, cacheKey) : undefined
    const key = JSON.stringify([body, refresh, retries])
    const [current, setCurrent] = useState({})
    useEffect(() => {
      if (!enabled || !canSaveModel(selection)) return
      if (retries || refresh) statusCache.delete(cacheKey)
      else if (immediate) { setCurrent({ key, status: immediate }); return }
      const controller = new AbortController()
      const { signal } = controller
      request(runtime + '/status', { method: 'POST', body: retries ? { ...body, fresh: true } : body, signal }).then(status => {
        if (selection.runtime !== 'minimax' && status?.state === 'ready') statusCache.set(cacheKey, { value: status, expires: Date.now() + clientStatusTtl })
        if (!signal.aborted) setCurrent({ key, status })
      }).catch(error => {
        if (signal.aborted) return
        const message = error.status === 404 ? '运行时状态接口尚不可用' : errorText(error)
        setCurrent({ key, status: { state: 'unavailable', transportError: true, reason: { message } } })
      })
      return () => controller.abort()
    }, [key, enabled])
    if (current.key === key) return current.status
    if (immediate) return immediate
    return { state: 'checking' }
  }

  // True once active has lasted ms, so a slow CLI preflight can say it is still working.
  function useSlow(active, ms = 8000) {
    const [slow, setSlow] = useState(false)
    useEffect(() => {
      setSlow(false)
      if (!active) return
      const timer = setTimeout(() => setSlow(true), ms)
      return () => clearTimeout(timer)
    }, [active])
    return slow && active
  }

  function button(text, props = {}, variant = '') {
    return h('button', { type: 'button', className: 'p5-btn ' + variant, ...props }, h('span', null, text))
  }

  function heading(text) {
    const colors = ['is-red', '', 'is-ivory', 'is-alt']
    return h('h1', { className: 'p5-ransom-title', 'aria-label': text },
      [...text].map((letter, i) => h('span', { className: 'ch ' + colors[i % colors.length], key: i, 'aria-hidden': true }, letter)))
  }

  const tag = text => h('span', { className: 'p5-section-tag' }, h('span', null, text))
  const hint = text => h('span', { className: 'form-hint' }, text)
  const errorNotice = text => text && h('p', { className: 'roster-error', role: 'alert' }, text)

  function Avatar({ avatar, botId, name, portraitIndex, themePortraits, preview, selected, large, working }) {
    return renderMaskAvatar(h, {
      avatar,
      botId,
      name,
      portraitIndex,
      themePortraits,
      preview,
      size: large ? 'lg' : 'md',
      selected,
      working
    })
  }

  function StateBadge({ state }) {
    const label = states[state] ?? states.unknown
    if (state === 'hop-paused') return h('span', { className: 'status-hop-stamp' }, label)
    if (state === 'no-reply') return h('span', { className: 'status-noreply-row' }, label)
    return h('span', { className: 'status-badge status-' + (states[state] ? state : 'unknown') },
      h('i', { className: state === 'working' ? 'st-stripes' : 'st-ico', 'aria-hidden': true }, state === 'error' ? '✕' : null),
      label)
  }

  function RuntimeBadge({ selection, providerLabel, model, full }) {
    const pool = isPool(selection)
    const category = pool ? 'DSH 模型池' : '外部 CLI'
    const choice = agentName(selection, providerLabel)
    const text = [full && choice !== category ? category : '', choice, !pool && model].filter(Boolean).join(' · ')
    return h('span', { className: 'p5-model-tag', title: [text, pool && selection.model, selection.effort].filter(Boolean).join(' · ') },
      h('span', { className: 'rt-cap' }, pool ? '◇' : '>_'),
      h('span', { className: 'rt-val' }, text))
  }

  function choice(label, value, onChange, options, empty, disabled = false, note) {
    const known = options.some(option => option.id === value)
    const activeOption = options.find(option => option.id === value)
    const activeTitle = activeOption ? activeOption.label : (value ? value + '（现有值）' : (empty ?? ''))
    return h('label', { className: 'field-group' },
      h('span', { className: 'field-label' }, label),
      h('select', { className: 'p5-select', 'aria-label': label, title: activeTitle, value: value ?? '', disabled, onChange: event => onChange(event.target.value) },
        empty && h('option', { value: '' }, empty),
        value && !known && h('option', { value }, value + '（现有值）'),
        options.map(({ id, label, available, title }) => h('option', { key: id, value: id, disabled: available === false, title }, label))),
      note && h('span', { className: 'form-hint' }, note))
  }

  function presetChoice(selection, permission, catalog, change, disabled) {
    if (selection.runtime !== 'dsh-agent') return null
    const id = selection.agentPreset ?? 'standard'
    const rows = (catalog?.agentPresets ?? []).map(row => {
      const available = !row.unavailable && (!row.fullAccessOnly || permission === 'full-access')
      const label = row.label + (row.fullAccessOnly ? '（仅限完全权限）' : row.unavailable ? '（不可用）' : '')
      return { id: row.id, label, available, title: row.reason }
    })
    const current = rows.find(row => row.id === id)
    if (catalog && !current) rows.unshift({ id, label: id + '（已失效，请重选）', available: false })
    const reason = current?.available === false ? current.title :
      catalog && !current ? 'DSH 模式已失效，请重选模式' :
        rows.some(row => row.available === false && row.label.includes('仅限完全权限'))
          ? '「仅限完全权限」的模式可通过 run_code 直接读写文件、联网，逐项审批无法覆盖。'
          : undefined
    return choice('DSH 模式', id, agentPreset => change({ ...selection, agentPreset }), rows,
      undefined, disabled, reason)
  }

  const fullAccessTag = () => h('span', {
    className: 'p5-perm-full-tag',
    title: '完全权限：所有命令和改文件自动允许'
  }, '全权')

  function MinimaxAuth({ botId, mode = 'oauth', status, changeMode, refresh, refreshCatalog }) {
    const [command, setCommand] = useState('')
    const [failure, setFailure] = useState('')
    const [busy, setBusy] = useState(false)
    const canConfigure = botId && status.reason?.code !== 'member-required'
    async function setup() {
      setBusy(true)
      setFailure('')
      try {
        const result = await request(runtime + '/minimax-setup', { method: 'POST', body: { botId, authMode: mode } })
        setCommand(result.command)
      } catch (error) { setFailure(errorText(error)) }
      finally { setBusy(false) }
    }
    const state = status.state === 'ready' ? mode === 'oauth' ? '已登录' : '已配置 Key'
      : status.state === 'needs-login' ? '未登录'
        : status.state === 'login-expired' ? '已过期' : statusLabels[status.state] ?? '状态不可用'
    return h('div', { className: 'field-group roster-auth' },
      choice('认证方式', mode, changeMode, [{ id: 'oauth', label: '国内站订阅登录' }, { id: 'api', label: 'CLI 自带 API Key' }], undefined, busy),
      h('span', { className: 'p5-auth-tag', role: 'status' }, state),
      !canConfigure ? hint('先保存成员的 MiniMax Code 运行方式，再回来配置认证。') :
        h('div', { className: 'field-group' },
          button(mode === 'oauth' ? '打开国内站登录指引' : '打开 API Key 配置指引', { onClick: setup, disabled: busy }, 'p5-btn-sm'),
          command && hint(mode === 'oauth' ? '复制到本机 PowerShell，打开官方 CLI 打印的国内站授权地址；不要把设备码粘贴到聊天。'
            : '复制到本机 PowerShell，仅在官方 CLI 的提示中输入 Key。插件不接收 Key。'),
          command && h('textarea', { className: 'p5-input', readOnly: true, value: command, 'aria-label': '可复制的 PowerShell 命令', rows: 3 }),
          button('重新检查认证', { onClick: refresh, disabled: busy || status.state === 'checking' }, 'p5-btn-sm'),
          button('刷新型号', { onClick: refreshCatalog, disabled: busy }, 'p5-btn-sm')),
      errorNotice(failure))
  }

  function Auth({ selection, permission, status, refresh, refreshCatalog, changeMode }) {
    const [flow, setFlow] = useState(null)
    const [failure, setFailure] = useState('')
    const [notice, setNotice] = useState('')
    const [tested, setTested] = useState(null)
    const [busy, setBusy] = useState(false)
    const [loadingApi, setLoadingApi] = useState(true)
    const [apiSettings, setApiSettings] = useState({ baseUrl: '', model: '', apiKey: '', authHeader: 'bearer' })
    const id = selection.runtime
    const testKey = JSON.stringify([selection, permission])
    const testResult = tested?.key === testKey ? tested.result : undefined
    const visibleStatus = testResult ?? status
    const mode = selection.authMode ?? visibleStatus.authMode ?? (id === 'codex' ? 'oauth' : 'local')
    const capabilities = cliCapabilities(id)
    useEffect(() => {
      if (mode !== 'api') return
      const controller = new AbortController()
      setLoadingApi(true)
      request(runtime + '/api-auth', { params: { runtime: id }, signal: controller.signal }).then(settings => {
        if (!controller.signal.aborted) loadApi(settings)
      }).catch(error => {
        if (!controller.signal.aborted) setFailure(errorText(error))
      }).finally(() => {
        if (!controller.signal.aborted) setLoadingApi(false)
      })
      return () => controller.abort()
    }, [id, mode])

    function loadApi(settings) {
      setApiSettings({ baseUrl: settings.baseUrl ?? '', model: settings.model ?? '', apiKey: '',
        keyMask: settings.keyMask, authHeader: settings.authHeader ?? 'bearer' })
    }
    useEffect(() => {
      if (!flow || flow === 'starting') return
      const controller = new AbortController()
      const { signal } = controller
      let timer
      async function poll() {
        try {
          const result = await request(runtime + '/login-status', { params: { flowId: flow }, signal })
          if (signal.aborted) return
          if (result.state === 'waiting') timer = setTimeout(poll, 1200)
          else {
            if (result.state === 'failed' || (result.status && result.status.state !== 'ready')) {
              setFailure(result.status?.reason?.message ?? '登录尚未就绪，请检查 CLI 后重试')
            }
            setFlow(null)
            refresh()
          }
        } catch (error) {
          if (signal.aborted) return
          setFailure(errorText(error))
          setFlow(null)
          refresh()
        }
      }
      timer = setTimeout(poll, 800)
      return () => {
        controller.abort()
        clearTimeout(timer)
      }
    }, [flow])

    async function login() {
      setFailure('')
      setFlow('starting')
      try {
        const result = await request(runtime + '/login', { method: 'POST', body: { runtime: selection.runtime } })
        if (typeof result.flowId !== 'string' || result.state !== 'waiting') throw new Error('登录流程响应无效')
        setFlow(result.flowId)
      } catch (error) {
        setFailure(errorText(error))
        setFlow(null)
      }
    }

    async function perform(action) {
      setFailure('')
      setNotice('')
      if (action !== 'refresh') setTested(null)
      setBusy(true)
      try {
        if (action === 'save') {
          const result = await request(runtime + '/save-api-auth', { method: 'POST', body: {
            runtime: id, baseUrl: apiSettings.baseUrl, apiKey: apiSettings.apiKey, model: apiSettings.model,
            ...(id === 'claude' ? { authHeader: apiSettings.authHeader } : {})
          } })
          loadApi(result)
          setNotice('API 配置已保存')
          refresh()
        } else if (action === 'refresh') {
          // Only the API key path keeps a model list of its own on the host to re-read.
          if (mode === 'api') await request(runtime + '/refresh-models', { method: 'POST', body: { runtime: id, authMode: mode } })
        } else {
          const result = await request(runtime + '/test-connection', { method: 'POST', body: { ...selection, authMode: mode, permission } })
          setTested({ key: testKey, result })
        }
      } catch (error) {
        setFailure(errorText(error))
        if (action === 'test') setTested({ key: testKey, result: { state: 'unavailable', authMode: mode } })
      }
      finally {
        if (action !== 'save' && (action === 'refresh' || mode === 'api')) refreshCatalog()
        setBusy(false)
      }
    }

    const ready = { local: id === 'pi' ? '✓ 沿用本机 Pi 配置' : '✓ 沿用本机配置', oauth: '✓ 已登录', api: '✓ 已配置 Key' }
    const state = visibleStatus.state
    const waiting = state === 'needs-login' || state === 'needs-config'
    const cls = state === 'ready' ? 'is-logged-in' : waiting ? 'is-logged-out' : state === 'checking' ? '' : 'is-error'
    const modes = [{ id: 'local', label: '沿用本机配置' }, { id: 'oauth', label: '插件独立登录' },
      { id: 'api', label: 'API Key / 自定义端点' }].map(option => ({
      ...option, available: capabilities.auth.includes(option.id)
    }))
    return h('div', { className: 'field-group roster-auth' },
      // Pi has one way in (whatever the local Pi is set up with), so it gets a fixed line in the
      // select's slot instead of a switch; the auth grid expects exactly two cells before the rest.
      id === 'pi' ? h('div', { className: 'field-group' },
        h('span', { className: 'field-label' }, '认证方式'),
        h('span', { className: 'form-hint' }, '沿用本机 Pi，不在插件内登录')) : choice('认证方式', mode, next => {
        setFailure('')
        setNotice('')
        setTested(null)
        setLoadingApi(true)
        setApiSettings({ baseUrl: '', model: '', apiKey: '', authHeader: 'bearer' })
        changeMode(next)
      }, modes, undefined, Boolean(flow) || busy),
      h('span', { className: 'p5-auth-tag ' + cls, role: 'status', title: visibleStatus.reason?.message },
        flow ? '等待完成登录' : state === 'ready' ? ready[mode] : statusLabels[state] ?? '状态不可用'),
      mode === 'local' && id === 'codex' && hint('共用本机 Codex 配置时，其他 Codex 窗口可能占用会话写锁。'),
      id === 'antigravity' && hint('Antigravity 使用 Windows 登录。'),
      id === 'pi' && hint('所有 PI 成员共用本机 Pi 的模型配置，插件里不登录、也不另配密钥。'),
      mode === 'api' && h('div', { className: 'api-auth-fields' },
        hint('API 配置由使用此方式的同类 CLI 成员共用。'),
        ...[['baseUrl', 'Base URL', 'url', 2048], ['apiKey', 'API Key', 'password', 4096], ['model', 'API 型号（可选）', 'text', 160]]
          .map(([field, label, type, maxLength]) => h('label', { className: 'field-group', key: field },
            h('span', { className: 'field-label' }, label),
            h('input', { className: 'p5-input', type, value: apiSettings[field], maxLength,
              autoComplete: field === 'apiKey' ? 'new-password' : 'off',
              placeholder: field === 'apiKey' ? apiSettings.keyMask : undefined, disabled: busy || loadingApi,
              onChange: event => setApiSettings({ ...apiSettings, [field]: event.target.value }) }))),
        id === 'claude' && choice('认证头', apiSettings.authHeader,
          authHeader => setApiSettings({ ...apiSettings, authHeader }),
          [{ id: 'bearer', label: 'Bearer' }, { id: 'x-api-key', label: 'x-api-key' }], undefined, busy || loadingApi),
        button('保存 Key', { onClick: () => perform('save'), disabled: busy || loadingApi || !apiSettings.baseUrl }, 'p5-btn-sm'),
        button('刷新型号', { onClick: () => perform('refresh'), disabled: busy || loadingApi || !apiSettings.keyMask }, 'p5-btn-sm')),
      mode === 'oauth' && state === 'needs-login' &&
        button('登录', { onClick: login, disabled: Boolean(flow) || busy }, 'p5-btn-sm'),
      // Every other way in reads the CLI's own list, so the refresh is a fresh catalog read.
      mode !== 'api' && button('刷新型号', { onClick: () => perform('refresh'), disabled: Boolean(flow) || busy }, 'p5-btn-sm'),
      (status.state === 'ready' || testResult?.state === 'ready' || mode === 'local' || mode === 'api') &&
        button('测试连接', {
          onClick: () => perform('test'), disabled: Boolean(flow) || busy || !canSaveModel(selection) ||
            (mode !== 'local' && status.state !== 'ready' && testResult?.state !== 'ready' && !(mode === 'api' && apiSettings.keyMask))
        }, 'p5-btn-sm'),
      (testResult?.state === 'ready' || notice) &&
        h('span', { role: 'status', className: 'form-hint' }, testResult?.state === 'ready' ? '连接测试通过' : notice),
      errorNotice(failure))
  }

  function useModelFields(selection, change, catalog, {
    disabled = false, changeCustom = change, onEffort, effortValue
  } = {}) {
    const pool = isPool(selection)
    const capabilities = cliCapabilities(selection.runtime)
    const source = catalog?.providers.find(item => item.id === (selection.provider ?? selection.runtime))
    const models = source?.models ?? []
    const [editingCustom, setEditingCustom] = useState(false)
    const selected = splitSavedModel(selection, models)
    const defaultRow = models.find(item => item.id === (source?.defaultModel ?? catalog?.defaultModel))
    const defaultModel = catalog?.defaultModelName ?? defaultRow?.label ?? catalog?.defaultModel
    const model = selected.model ? models.find(item => item.id === selected.model) : defaultRow
    const efforts = model?.efforts ?? []
    const defaultEffort = efforts.find(option => option.id === model?.defaultEffort)?.label
    const modelOptions = pool ? models : [...models, { id: customOption, label: '自定义型号…', available: capabilities.customModel }]
    const useCustomInput = selection.customModel && (editingCustom || !model?.customModel)
    function changeModel(id) {
      const { model: _model, effort: _effort, customModel: _custom, ...remaining } = selection
      const custom = id === customOption
      setEditingCustom(custom)
      const nextRow = id ? models.find(row => row.id === id) : undefined
      const discovered = nextRow?.customModel
      const preservedEffort = !custom && id && selected.effort && nextRow?.efforts?.some(option => option.id === selected.effort)
        ? selected.effort
        : undefined
      change({ selection: custom ? { ...remaining, model: '', customModel: true }
        : id ? { ...remaining, model: id, ...(discovered ? { customModel: true } : {}), ...(preservedEffort ? { effort: preservedEffort } : {}) } : remaining })
    }
    function changeEffort(id) {
      if (onEffort) {
        void onEffort(id)
        return
      }
      const { effort: _effort, ...remaining } = selected
      change({ selection: id ? { ...remaining, model: selected.model ?? defaultRow?.id, effort: id } : remaining })
    }
    const effortShown = onEffort
      ? (effortValue || '')
      : (efforts.length === 1 ? efforts[0].id : selected.effort)
    const effortNote = model && !useCustomInput && efforts.length <= 1
      ? ((!efforts.length && (model.effortHint || (model.thinking === false && '该型号不支持思考力度'))) || '该型号只有一档')
      : (onEffort ? '只影响接下来的回合，不改设置页里的默认强度' : undefined)
    return {
      source, setEditingCustom, useCustomInput, efforts,
      controls: [
          choice('型号', useCustomInput ? customOption : selected.model, changeModel, modelOptions,
            pool ? '选择型号' : defaultModel ? `默认（${defaultModel}）` : '默认', disabled || (pool && !selection.provider)),
          choice('思考力度',
            effortShown,
            changeEffort,
            efforts,
            efforts.length === 1 ? undefined : (defaultEffort ? `默认（${defaultEffort}）` : '默认'),
            disabled || !efforts.length,
            effortNote),
          useCustomInput && h('label', { className: 'field-group custom-model-field' },
            h('span', { className: 'field-label' }, '完整型号'),
            h('input', { className: 'p5-input', 'aria-label': '完整型号', value: selection.model ?? '',
              maxLength: 160, disabled, placeholder: '例如 provider/model-name',
              onChange: event => changeCustom({ selection: { ...selection, model: event.target.value.trim() } }) }))
      ]
    }
  }

  function ChatModelBadge({ bot, buttonRef, short = false, showName = false, effortOverride = '', ...props }) {
    const selection = effortOverride ? { ...bot.selection, effort: effortOverride } : bot.selection
    const { catalog } = useCatalog(selection.runtime, true, selection.authMode, 0, 0, bot.id, selection.model)
    const { label, effortLabel } = describeSelection(selection, catalog)
    const source = catalog?.providers.find(item => item.id === (selection.provider ?? selection.runtime))
    const badge = [!short && agentName(selection, source?.label), label ?? '默认', effortLabel].filter(Boolean).join(' · ')
    return h('button', {
      type: 'button', className: 'p5-model-tag member-model-toggle' + (catalog && catalog.state !== 'ready' ? ' is-unavailable' : ''), title: badge,
      ref: buttonRef, ...props
    },
    !short && h('span', { className: 'rt-cap', 'aria-hidden': true }, isPool(selection) ? '◇' : '>_'),
    h('span', { className: 'rt-val' }, showName ? bot.name + '　·　' + badge : badge),
    !showName && h('span', { className: 'model-caret', 'aria-hidden': true }, '⌄'))
  }

  function ChatModelSettings({ bot, groupId, manualEffort = '', onManualEffort }) {
    const selection = bot.selection
    const [custom, setCustom] = useState(null)
    const [saving, setSaving] = useState(false)
    const [failure, setFailure] = useState('')
    const [retries, setRetries] = useState(0)
    const { catalog, error, loading } = useCatalog(selection.runtime, true, selection.authMode, 0, retries, bot.id, selection.model)
    const slow = useSlow(loading)
    const pool = isPool(selection)
    const blocked = error || (catalog && catalog.state !== 'ready' && (catalog.reason?.message ?? '型号目录不可用'))
    const { controls } = useModelFields(custom ?? selection, ({ selection: next }) => {
      if (next.customModel && !next.model) setCustom(next)
      else void save(next)
    }, catalog, {
      disabled: Boolean(blocked || loading || saving),
      changeCustom: ({ selection: next }) => setCustom(next),
      effortValue: manualEffort,
      onEffort: groupId ? async id => {
        setFailure('')
        try {
          await botsJsonFetch(BOTS_CHAT_API + '/effort-override', { groupId, botId: bot.id, effort: id })
          onManualEffort?.(id)
        } catch (error) {
          setFailure(errorText(error))
        }
      } : undefined
    })

    async function save(next) {
      if (saving || blocked || loading) return
      setSaving(true)
      setFailure('')
      try {
        const updated = await request(roster + '/model', { method: 'PATCH', params: { id: bot.id },
          body: { previous: selection, next } })
        store.applyRosterSelection(updated)
        setCustom(null)
      } catch (error) {
        setFailure(errorText(error))
        if (error.status === 409) void store.refreshChatState().catch(() => {})
      } finally {
        setSaving(false)
      }
    }

    return h('div', { className: 'member-model-fields' },
      hint('下一轮生效'),
      ...controls,
      presetChoice(selection, bot.permission, catalog, next => void save(next), Boolean(blocked || loading || saving)),
      !pool && !cliCapabilities(selection.runtime).customModel && hint('此 CLI 只接受它公布的型号。'),
      loading && hint(slow ? '网络较慢，仍在读取型号，请稍候…' : '正在读取型号…'),
      blocked && hint(blocked),
      blocked && !pool && (error || catalog?.state === 'unavailable') &&
        button('重试', { onClick: () => setRetries(count => count + 1) }, 'p5-btn-sm'),
      failure && h('div', { className: 'form-hint member-model-error', role: 'alert' }, failure),
      custom && button('保存型号', { disabled: !isCliModelId(custom.model) || Boolean(blocked || loading || saving),
        onClick: () => void save(custom) }, 'p5-btn-sm'))
  }

  function describeSelection(selection, catalog) {
    const source = catalog?.providers.find(item => item.id === (selection.provider ?? selection.runtime))
    return catalogModelDisplay(selection, { ...catalog, models: source?.models ?? [],
      defaultModel: source?.defaultModel ?? catalog?.defaultModel })
  }

  function ContextLimitField({ label, value, change, placeholder, invalid, disabled }) {
    return h('div', { className: 'field-group' },
      h('label', { className: 'field-group' }, h('span', { className: 'field-label' }, label),
        h('span', { className: 'context-limit-input' },
          h('input', { className: 'p5-input', type: 'text', inputMode: 'numeric',
            value, placeholder, disabled, 'aria-invalid': invalid || undefined,
            onChange: event => change(event.target.value) }),
          h('span', { className: 'context-limit-unit', 'aria-hidden': true }, 'k'))),
      invalid && errorNotice('请输入 32–1000 之间的整数（k）。'))
  }

  const limitSources = { override: '单独设置', global: '全体默认', window: '窗口 × 60%' }
  const limitK = value => `${Math.round(value / 1000)}k`

  /**
   * The threshold auto-rotate really uses for this member, from the same rule the scheduler calls.
   * A pending or failed read shows no number, so a fallback is never passed off as effective.
   */
  function EffectiveLimitNote({ bot, contextSettings }) {
    const [sample, setSample] = useState(null)
    const [problem, setProblem] = useState('')
    const { runtime, model } = bot.selection ?? {}
    useEffect(() => {
      const controller = new AbortController()
      setSample(null)
      setProblem('')
      request(roster + '/context-window', { params: { id: bot.id }, signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setSample(result) })
        .catch(error => { if (!controller.signal.aborted) setProblem(errorText(error)) })
      return () => controller.abort()
    }, [bot.id, runtime, model])
    // The save guard in Detail already reports a failed global read.
    if (contextSettings?.error) return null
    if (problem) return errorNotice('无法读取型号窗口：' + problem)
    if (!contextSettings || !sample) return h('span', { className: 'form-hint', role: 'status' }, '正在读取生效上限…')
    if (runtime === 'cursor' || sample.occupancy === 'never') {
      return hint('该运行时不上报上下文占用，调度不会自动换会话。')
    }
    // The rule itself turns a missing window into its 200k assumption, so the number below is the
    // scheduler's own; the text only says where the window came from.
    const { limit, source } = resolveContextLimit(sample.window, bot.contextLimit, contextSettings.limit)
    if (source === 'override') return hint(`当前生效 ${limitK(limit)}（${limitSources.override}），不受全体默认与窗口影响。`)
    const windowText = sample.window
      ? `窗口 ${limitK(sample.window)}${sample.estimated ? '（估计值）' : '（运行时上报）'}`
      : `${sample.occupancy === 'reported' ? '该型号未上报窗口' : '暂无该型号的窗口记录'}，按 ${limitK(ESTIMATED_CONTEXT_WINDOW)} 估计`
    return hint(`当前生效 ${limitK(limit)}（${limitSources[source]}）· ${windowText}`)
  }

  function RuntimeFields({ value, change, recruit, refreshStatuses, cliInventory, onEffortOrder, contextField, botId }) {
    const selection = value.selection
    const pool = isPool(selection)
    const mode = modeOf(selection)
    const lastCliRef = useRef(null)
    if (!pool) lastCliRef.current = selection.runtime
    const [refresh, setRefresh] = useState(0)
    const [catalogRefresh, refreshModels] = useState(0)
    const [confirmFullAccess, setConfirmFullAccess] = useState(false)
    const refreshCatalog = () => refreshModels(value => value + 1)
    const [retries, setRetries] = useState(0)
    const status = useStatus(selection, value.permission, refresh, true, retries, botId)
    const { catalog, error, loading } = useCatalog(selection.runtime, true, selection.authMode, catalogRefresh, retries, botId, selection.model)
    const capabilities = cliCapabilities(selection.runtime)
    const chatUnavailable = !pool && !capabilities.chat
    const readOnlyUnavailable = !pool && !capabilities.readOnly
    const providers = catalog?.providers ?? []
    const { source, controls, setEditingCustom, useCustomInput, efforts } = useModelFields(selection, change, catalog,
      { disabled: selection.runtime === 'pi' && Boolean(loading) })
    const effortOrderKey = efforts.map(option => option.id).join('\0')
    useEffect(() => {
      if (!effortOrderKey) return
      onEffortOrder?.(effortOrderKey.split('\0'))
    }, [effortOrderKey])
    // A CLI preflight answers in parts: installed and signed in first, the model list a little later.
    const cliName = cliLabels[selection.runtime] ?? selection.runtime
    const waiting = !pool && (loading || status.state === 'checking')
    const slow = useSlow(waiting)
    const progress = !waiting ? '' : status.state === 'ready' ? `已找到 ${cliName} 并确认登录，正在读取型号列表…`
      : status.state === 'checking' ? `正在检查 ${cliName} 与登录状态…` : '正在读取型号列表…'
    const catalogProblem = !pool && catalog && catalog.state !== 'ready' && catalog.state !== 'checking'
      ? catalog.reason?.message ?? '型号目录不可用' : ''
    const retryable = !pool && (Boolean(error) || status.state === 'unavailable' || catalog?.state === 'unavailable')
    useEffect(() => {
      // Once a retry has an answer the roster cards read the refreshed result too.
      if (retries && status.state !== 'checking') refreshStatuses?.()
    }, [retries, status])
    const anyCliAvailable = cliInventory ? Boolean(cliInventory.anyAvailable) : true
    const currentCliInfo = !pool ? cliInventory?.clis?.[selection.runtime] : null
    const currentCliMissing = Boolean(currentCliInfo && currentCliInfo.available === false)
    const currentCliUnverified = Boolean(currentCliInfo && currentCliInfo.available !== false && currentCliInfo.unverified)

    // Auto-select the first ready DSH pool provider + default model when recruiting or switching to DSH pool.
    useEffect(() => {
      if (!pool || !catalog || selection.provider !== '') return
      const picked = pickDefaultPoolSelection(catalog, selection.runtime)
      if (picked) change({ selection: picked })
    }, [pool, catalog, selection.provider, selection.runtime])

    const authStatus = (status.state === 'checking' || status.reason?.code === 'configuration-unsupported') && catalog ? catalog : status
    const providerOptions = providers.map(entry => ({
      ...entry, label: entry.label + ({ ready: '（已连接）', 'needs-login': '（未登录）' }[entry.state] ?? '')
    }))
    const { label: modelLabel, effortLabel } = describeSelection(selection, catalog)
    const badgeModel = status.modelLabel ?? ([modelLabel, effortLabel].filter(Boolean).join(' · ') || status.model)
    const agents = buildCliAgentOptions(cliLabels, cliInventory)
    const selectedMode = (next, className, text, description) => h('button', {
      type: 'button', className: className + (next === mode ? recruit ? ' is-selected' : ' is-active' : ''),
      'aria-pressed': next === mode,
      disabled: chatUnavailable && next === 'chat',
      title: chatUnavailable && next === 'chat' ? '外部 CLI 中只有 Claude Code 支持只聊' : undefined,
      onClick: () => {
        const { agentPreset, ...base } = selection
        change({ selection: pool ? (next === 'work'
          ? { ...base, runtime: 'dsh-agent', agentPreset: agentPreset ?? 'standard' }
          : { ...base, runtime: 'dsh-chat' }) : { ...selection, mode: next } })
      }
    }, recruit ? h('span', { className: 'mode-card-title' }, text) : text,
    description && h('span', { className: 'mode-card-desc' }, description))
    function changeSource(id) {
      setEditingCustom(false)
      if (pool) {
        if (id === ':default') {
          const { runtime, agentPreset } = selection
          change({ selection: { runtime, ...(agentPreset ? { agentPreset } : {}) } })
          return
        }
        const chosenProvider = providers.find(item => item.id === id)
        const nextModel = (chosenProvider?.defaultModel && chosenProvider.models?.some(m => m.id === chosenProvider.defaultModel))
          ? chosenProvider.defaultModel
          : (chosenProvider?.models?.[0]?.id ?? '')
        change({ selection: { runtime: selection.runtime, provider: id, ...(nextModel ? { model: nextModel } : {}),
          ...(selection.runtime === 'dsh-agent' ? { agentPreset: selection.agentPreset ?? 'standard' } : {}) } })
        return
      }
      const target = cliCapabilities(id)
      change({ selection: { runtime: id, mode: target.chat ? mode : 'work' },
        ...(!target.permissions[value.permission]?.supported ? { permission: fallbackPermission(id) } : {}) })
    }
    function changeAuthMode(authMode) {
      setEditingCustom(false)
      const { model: _model, effort: _effort, customModel: _custom, ...remaining } = selection
      change({ selection: { ...remaining, authMode } })
    }
    function changePermission(id) {
      if (id === 'full-access' && value.permission !== 'full-access') {
        setConfirmFullAccess(true)
        return
      }
      change({ permission: id })
    }
    const permCaps = capabilities.permissions
    const permissions = [
      { id: 'full-access', label: permCaps['full-access'].supported ? '完全权限（所有命令与改文件自动允许）' : `完全权限（${permCaps['full-access'].reason}）`,
        available: permCaps['full-access'].supported, title: permCaps['full-access'].reason },
      { id: 'workspace-write', label: permCaps['workspace-write'].supported ? '工作区内修改（目录内自动允许，其余审批）' : `工作区内修改（${permCaps['workspace-write'].reason}）`,
        available: permCaps['workspace-write'].supported, title: permCaps['workspace-write'].reason },
      { id: 'ask', label: permCaps.ask.supported ? '逐次审批（单次允许）' : `逐次审批（${permCaps.ask.reason}）`, available: permCaps.ask.supported, title: permCaps.ask.reason },
      { id: 'read-only',
        label: permCaps['read-only'].supported ? '只读（禁止写入和命令）' : `只读（${permCaps['read-only'].reason}）`,
        available: permCaps['read-only'].supported, title: permCaps['read-only'].reason }
    ]
    const permission = choice('执行权限', value.permission, changePermission, permissions)
    const refreshAuth = () => {
      setRefresh(value => value + 1)
      refreshCatalog()
      refreshStatuses?.()
    }
    const parallelCap = RUNTIME_PARALLEL_CAP[selection.runtime] ?? 1
    const parallelOptions = Array.from({ length: parallelCap }, (_, i) => ({ id: String(i + 1), label: String(i + 1) }))
    return h('div', { className: 'runtime-fields' },
      h('div', { className: 'detail-section' },
        recruit ? h('span', { className: 'form-label' }, '运行方式') : tag('运行方式'),
        h('div', { className: 'runtime-bar' },
          h('div', { className: 'runtime-toggle', role: 'group', 'aria-label': '运行方式' },
            ...[['◇', 'DSH 模型池', true], ['>_', '外部 CLI', false]].map(([symbol, label, next]) => {
              const cliDisabled = !next && !anyCliAvailable
              return h('button', {
                type: 'button', key: label,
                className: 'runtime-btn' + (next === pool ? ' is-active' : '') + (cliDisabled ? ' is-disabled' : ''),
                'aria-pressed': next === pool,
                disabled: cliDisabled,
                title: cliDisabled ? '本机未检测到外部 CLI，可直接使用 DSH 模型池' : undefined,
                onClick: () => {
                  if (next === pool || cliDisabled) return
                  if (next) {
                    change({ selection: { runtime: mode === 'work' ? 'dsh-agent' : 'dsh-chat', provider: '', model: '' } })
                  } else {
                    const remembered = lastCliRef.current
                    const rememberedOk = remembered && (!cliInventory?.clis || cliInventory.clis[remembered]?.available !== false)
                    const nextCli = rememberedOk ? remembered : pickDefaultCliRuntime(cliLabels, cliInventory)
                    const caps = cliCapabilities(nextCli)
                    change({
                      selection: { runtime: nextCli, mode: caps.chat ? mode : 'work' },
                      ...(!caps.permissions[value.permission]?.supported ? { permission: fallbackPermission(nextCli) } : {})
                    })
                  }
                }
              }, h('span', { className: 'rt-sym', 'aria-hidden': true }, symbol), label)
            })),
          !recruit && h(RuntimeBadge, { selection, providerLabel: source?.label, model: badgeModel, full: true })),
        !anyCliAvailable && hint('本机未检测到外部 CLI，可直接使用 DSH 模型池'),
        currentCliMissing && hint(`${cliLabels[selection.runtime] ?? selection.runtime} 当前不可用（${currentCliInfo.reason || '未安装 CLI'}），可点击上方「◇ DSH 模型池」切换后保存。`),
        currentCliUnverified && h('span', { className: 'form-hint form-hint-unverified' },
          `当前为未验证的新版本（${currentCliInfo.version ?? '未知版本'}），可正常使用；如出现协议报错可退回已验证版本。`),
        h('div', { className: pool ? 'model-trio-pool' : 'model-trio-cli' },
          pool
            ? choice('来源', selection.provider ?? ':default', changeSource, [
              ...(recruit ? [] : [{ id: ':default', label: '跟随 DSH 默认型号' }]), ...providerOptions
            ], loading ? '正在读取…' : '选择来源')
            : choice('外部 Agent', selection.runtime, changeSource, agents),
          ...controls,
          choice('强度上限', value.effortCap ?? '', id => change({ effortCap: id }), efforts,
            '等于默认强度', loading || !efforts.length,
            '只有 Joker 能在这页改。不选就等于现在的默认强度。'),
          presetChoice(selection, value.permission, catalog, next => change({ selection: next }), loading || Boolean(error)),
          !pool && (selection.runtime === 'minimax' ? h(MinimaxAuth, {
            key: selection.authMode ?? 'oauth', botId, mode: selection.authMode, status: authStatus, changeMode: changeAuthMode, refresh: refreshAuth,
            refreshCatalog
          }) : h(Auth, { key: selection.runtime, selection, permission: value.permission,
            status: authStatus, changeMode: changeAuthMode, refreshCatalog, refresh: refreshAuth }))),
        useCustomInput && selection.model && !isCliModelId(selection.model) && hint('请输入有效的完整型号。'),
        !pool && !capabilities.customModel && hint(selection.runtime === 'pi'
          ? 'PI 只接受本机 Pi 里已配好的型号。' : '该 ACP 运行时只接受它公布的型号。'),
        selection.runtime === 'pi' && hint('PI 没有沙箱，也不逐次审批；只读是工具白名单，不是系统沙箱。'),
        chatUnavailable && hint('外部 CLI 中只有 Claude Code 支持只聊。'),
        readOnlyUnavailable && hint('此 ACP 版本无法保证只读执行，只读档位已置灰。'),
        error && hint(error),
        progress && hint(slow ? progress + '（网络较慢，请稍候）' : progress),
        catalogProblem && catalogProblem !== status.reason?.message && hint(catalogProblem),
        status.reason?.message && hint(status.reason.message),
        retryable && button('重试', { onClick: () => setRetries(count => count + 1), disabled: waiting }, 'p5-btn-sm')),
      !recruit && choice('同时干活上限', String(slotLimitFor(value)),
        id => change({ maxConcurrent: Number(id) }), parallelOptions, undefined, parallelCap === 1,
        parallelCap === 1 ? '该运行时暂未验证可同时跑多个群，已限 1' : undefined),
      contextField && h(ContextLimitField, contextField),
      recruit
        ? h('div', { className: 'form-block' },
          h('span', { className: 'form-label' }, '工作模式'),
          h('div', { className: 'mode-grid', role: 'group', 'aria-label': '工作模式' },
            selectedMode('work', 'mode-card', '干活模式（可用工具）', '工具能力由运行方式与执行权限决定。'),
            selectedMode('chat', 'mode-card', '只聊模式（纯对话）', '仅对话，支持的 CLI 会禁用工具。')),
          permission)
        : h('div', { className: 'detail-section' }, tag('工作模式与权限'),
          h('div', { className: 'mode-perm-row' },
            h('div', { className: 'field-group' },
              h('span', { className: 'field-label' }, '工作模式'),
              h('div', { className: 'seg-toggle', role: 'group', 'aria-label': '工作模式' },
                selectedMode('work', 'seg-btn', '干活（可用工具）'),
                selectedMode('chat', 'seg-btn', '只聊（纯对话）'))),
            permission)),
      confirmFullAccess && h(EditorDialog, { title: '开启完全权限', close: () => setConfirmFullAccess(false) },
        h('div', { className: 'modal-body' },
          h('p', { className: 'perm-warn-lead' }, '这只成员执行任何命令、改任何文件都不再问你。'),
          h('p', { className: 'form-hint' }, selection.runtime === 'pi'
            ? 'PI 没有沙箱或逐次审批。回合卡显示 PI 上报的工具状态，不是逐步审计；「停止全部」与第 6 跳暂停照常生效。'
            : '自动允许的每一步仍会显示在回合卡的工具过程中，并写入运行日志与 SQLite；「停止全部」与第 6 跳暂停照常生效。')),
        h('footer', { className: 'modal-footer' },
          button('取消', { onClick: () => setConfirmFullAccess(false) }),
          button('确认开启完全权限', { onClick: () => { change({ permission: 'full-access' }); setConfirmFullAccess(false) } }, 'p5-btn-primary'))))
  }

  function identity(value, change) {
    return h('div', { className: 'form-grid-2' },
      ...[['name', '成员名字', '例如：测试成员', 48], ['role', '一句话职责', '简述该成员的分工', 240]]
        .map(([key, label, placeholder, maxLength]) => h('label', { className: 'field-group', key },
          h('span', { className: 'field-label' }, label),
          h('input', {
            className: 'p5-input', value: value[key], placeholder, maxLength, required: true,
            onChange: event => change({ [key]: event.target.value })
          }))))
  }

  function EditorDialog({ title, cutout, close, children, locked }) {
    const dialog = useRef(null)
    useEffect(() => {
      const element = dialog.current
      const root = element.closest('[data-p5-bots-roster]')
      function align() {
        const { left, width } = root.getBoundingClientRect()
        element.style.setProperty('--dialog-center', (left + width / 2) + 'px')
        element.style.setProperty('--dialog-span', width + 'px')
      }
      const observer = new ResizeObserver(align)
      observer.observe(root)
      window.addEventListener('resize', align)
      align()
      element.showModal()
      return () => {
        element.close()
        observer.disconnect()
        window.removeEventListener('resize', align)
      }
    }, [])
    return h('dialog', {
      className: 'p5-modal', ref: dialog, 'aria-label': title,
      onCancel: event => { event.preventDefault(); if (!locked) close() }
    },
    h('header', { className: 'modal-header' },
      cutout ? heading(title) : h('h2', { className: 'detail-name' }, title),
      h('button', { type: 'button', className: 'modal-close', 'aria-label': '关闭', disabled: locked, onClick: close }, '✕')),
    children)
  }

  function initialDraft() {
    return { name: '', role: '', selection: { runtime: 'dsh-agent', provider: '', model: '' }, permission: 'ask' }
  }

  async function checkFile(file) {
    if (file.size > sizeLimit) throw new Error('头像不得超过 2 MB')
    const type = file.type.toLowerCase()
    if (type && type !== 'image/png' && type !== 'image/jpeg') throw new Error('请选择 PNG 或 JPG 图片')
    const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer())
    const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    if ((!png && !jpeg) || (type && type !== (png ? 'image/png' : 'image/jpeg'))) throw new Error('图片格式与实际内容不符')
  }

  function fileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = () => reject(new Error('无法读取本地图片'))
      reader.readAsDataURL(file)
    })
  }

  function AvatarPicker({
    name,
    selectedPortrait,
    preview,
    currentUpload,
    themePortraits,
    previewing,
    uploadError,
    onPickPortrait,
    onUploadFile
  }) {
    const input = useRef(null)
    const hasUpload = Boolean(preview || currentUpload)
    const activeIndex = portraitIndexFromId(selectedPortrait)
    return h('div', { className: 'avatar-picker-wrap' },
      themePortraits
        ? h('div', { className: 'portrait-grid', role: 'group', 'aria-label': '对话头像选择' },
          ...PORTRAIT_IDS.map((pid, idx) => {
            const isSel = !hasUpload && selectedPortrait === pid
            return h('button', {
              type: 'button',
              key: pid,
              className: 'avatar-opt' + (isSel ? ' is-selected' : ''),
              'aria-label': `对话头像 ${idx + 1}`,
              'aria-pressed': isSel,
              'data-portrait-option': String(idx),
              onClick: () => onPickPortrait(pid)
            }, h(Avatar, {
              avatar: { kind: 'portrait', id: pid },
              name,
              portraitIndex: idx,
              themePortraits: true,
              selected: isSel
            }))
          }))
        : h('div', { className: 'avatar-fallback-row' },
          h(Avatar, {
            avatar: currentUpload ? { kind: 'upload', id: currentUpload } : undefined,
            preview,
            name: name || '成员',
            portraitIndex: activeIndex >= 0 ? activeIndex : 0,
            themePortraits: false,
            selected: true
          }),
          hint('未检测到 P5 主题，默认使用首字占位头像，也可上传自定义图片。')),
      h('div', { className: 'avatar-upload-bar' },
        h('button', {
          type: 'button',
          className: 'avatar-opt avatar-opt-upload' + (hasUpload ? ' is-selected' : ''),
          'aria-label': '上传自定义头像',
          onClick: () => input.current.click()
        },
        previewing
          ? '裁切中…'
          : hasUpload
            ? h(Avatar, {
              avatar: currentUpload ? { kind: 'upload', id: currentUpload } : undefined,
              preview,
              name,
              themePortraits,
              selected: true
            })
            : h('span', { className: 'upload-plus' }, '＋'),
        h('span', null, hasUpload ? '更换自定义图片' : '上传自定义图片')),
        hint('PNG / JPG · 最大 2 MB · 居中方形裁切')),
      h('input', {
        type: 'file',
        hidden: true,
        accept: 'image/png,image/jpeg,.png,.jpg,.jpeg',
        ref: input,
        onChange: onUploadFile
      }),
      errorNotice(uploadError))
  }

  function Recruit({ bots = [], themePortraits, cliInventory, close, created }) {
    const [draft, setDraft] = useState(initialDraft)
    const defaultPortrait = (() => {
      const assigned = assignPortraitMap([...bots, { id: '__new-recruit__' }]).get('__new-recruit__') ?? 0
      return PORTRAIT_IDS[assigned] ?? 'portrait-00'
    })()
    const [avatar, setAvatar] = useState(() => ({ portrait: defaultPortrait }))
    const [problem, setProblem] = useState('')
    const [uploadError, setUploadError] = useState('')
    const [busy, setBusy] = useState(false)
    const [previewing, setPreviewing] = useState(false)
    const preview = useRef(null)
    const change = fields => setDraft(value => ({ ...value, ...fields }))
    useEffect(() => () => preview.current?.abort(), [])
    useEffect(() => () => {
      if (avatar.preview) URL.revokeObjectURL(avatar.preview)
    }, [avatar.preview])

    async function previewUpload(event) {
      const file = event.target.files[0]
      event.target.value = ''
      if (!file) return
      preview.current?.abort()
      const controller = new AbortController()
      const { signal } = controller
      preview.current = controller
      setUploadError('')
      setPreviewing(true)
      try {
        await checkFile(file)
        if (signal.aborted) return
        const png = await request(roster + '/avatar-preview', { method: 'POST', body: file, binary: true, signal })
        if (!signal.aborted) setAvatar({ file, preview: URL.createObjectURL(png) })
      } catch (error) {
        if (!signal.aborted) setUploadError(errorText(error) + '，已保留上一张头像。')
      } finally {
        if (!signal.aborted) setPreviewing(false)
      }
    }

    function pickPortrait(pid) {
      preview.current?.abort()
      setPreviewing(false)
      setUploadError('')
      setAvatar({ portrait: pid })
    }

    async function submit(event) {
      event.preventDefault()
      setProblem('')
      setBusy(true)
      try {
        const image = avatar.file
          ? { upload: await fileBase64(avatar.file) }
          : (avatar.portrait ? { portrait: avatar.portrait } : {})
        const bot = await request(roster + '/create', { method: 'POST', body: { ...prepare(draft), ...image } })
        created(bot)
      } catch (error) {
        setProblem(errorText(error))
        setBusy(false)
      }
    }

    return h(EditorDialog, { title: '招募新成员', cutout: true, close, locked: busy },
      h('form', { onSubmit: submit },
        h('div', { className: 'modal-body' },
          h('div', { className: 'form-block' },
            h('div', { className: 'form-label-row' },
              h('span', { className: 'form-label' }, '成员头像')),
            h(AvatarPicker, {
              name: draft.name,
              selectedPortrait: avatar.portrait,
              preview: avatar.preview,
              themePortraits,
              previewing,
              uploadError,
              onPickPortrait: pickPortrait,
              onUploadFile: previewUpload
            })),
          identity(draft, change),
          h(RuntimeFields, { value: draft, change, recruit: true, cliInventory }),
          errorNotice(problem)),
        h('footer', { className: 'modal-footer' },
          hint('招募后生成独立成员档案与 SOUL.md / MEMORY.md。'),
          h('div', { className: 'modal-foot-btns' },
            button('取消', { onClick: close, disabled: busy }),
            button('确认招募', { type: 'submit', disabled: busy || previewing || !canSaveModel(draft.selection, cliInventory, true) }, 'p5-btn-primary')))))
  }

  function Document({ id, name }) {
    const [content, setContent] = useState('')
    const [hash, setHash] = useState(null)
    const [draft, setDraft] = useState(null)
    const [problem, setProblem] = useState('')
    const [loaded, setLoaded] = useState(false)
    const [busy, setBusy] = useState(false)
    const [previewHeight, setPreviewHeight, resetPreviewHeight] = useResizableSize
      ? useResizableSize({ storageKey: `p5-bots.size.doc-preview-${name}`, defaultSize: 220, min: 120, max: 720 })
      : [220, () => {}, () => {}]
    const [editHeight, setEditHeight, resetEditHeight] = useResizableSize
      ? useResizableSize({ storageKey: `p5-bots.size.doc-edit-${name}`, defaultSize: 260, min: 120, max: 720 })
      : [260, () => {}, () => {}]
    const params = { id, name }
    useEffect(() => {
      const controller = new AbortController()
      request(roster + '/doc', { params, signal: controller.signal }).then(result => {
        setContent(result.content)
        setHash(result.hash)
        setLoaded(true)
      }).catch(error => {
        if (!controller.signal.aborted) setProblem(errorText(error))
      })
      return () => controller.abort()
    }, [id, name])

    async function save() {
      setBusy(true)
      setProblem('')
      try {
        const result = await request(roster + '/write-doc', {
          method: 'PUT', params, body: { content: draft, expectedHash: hash }
        })
        setContent(result.content)
        setHash(result.hash)
        setDraft(null)
      } catch (error) {
        setProblem(errorText(error))
      } finally {
        setBusy(false)
      }
    }

    const editing = draft !== null
    const boxHeight = editing ? editHeight : previewHeight
    return h('div', { className: 'doc-card' },
      h('div', { className: 'doc-head' },
        h('span', { className: 'doc-filename' }, name),
        !editing && button('编辑', { 'aria-label': '编辑 ' + name, disabled: !loaded, onClick: () => setDraft(content) }, 'p5-btn-sm')),
      h('div', { className: 'doc-body-resizable' },
        editing
          ? h('textarea', {
              className: 'p5-textarea doc-textarea-resizable',
              'aria-label': name,
              value: draft,
              spellCheck: false,
              style: { height: `${boxHeight}px` },
              onChange: event => setDraft(event.target.value)
            })
          : h('pre', {
              className: 'doc-preview doc-preview-resizable',
              style: { height: `${boxHeight}px` }
            }, content || (loaded ? '尚无内容' : problem ? '读取失败' : '正在读取…')),
        ResizeHandle && h(ResizeHandle, {
          axis: 'vertical',
          handleId: `doc-${name}`,
          size: boxHeight,
          min: 120,
          max: 720,
          invert: false,
          label: `拖动调整 ${name} 高度`,
          onChange: editing ? setEditHeight : setPreviewHeight,
          onReset: editing ? resetEditHeight : resetPreviewHeight
        })),
      editing && h('div', { className: 'doc-actions' },
        button('取消', { disabled: busy, onClick: () => { setDraft(null); setProblem('') } }, 'p5-btn-sm'),
        button('保存', { 'aria-label': '保存 ' + name, disabled: busy, onClick: save }, 'p5-btn-sm p5-btn-primary')),
      errorNotice(problem))
  }

  function stateFor(bot, preflight) {
    if (bot.paused) return 'paused'
    if (preflight.state === 'needs-login' || preflight.state === 'needs-config') return 'needs-you'
    if (preflight.state === 'ready') return 'idle'
    if (preflight.state === 'checking') return 'checking'
    if (!preflight.transportError && ['missing-cli', 'rate-limited', 'unsupported-version', 'unavailable'].includes(preflight.state)) return 'error'
    return 'unknown'
  }

  function Card({ bot, portraitIndex, themePortraits, providerLabel, active, select, onStartDm, refresh }) {
    const preflight = useStatus(bot.selection, bot.permission, refresh, !bot.paused, 0, bot.id)
    const state = stateFor(bot, preflight)
    return h('div', { className: 'bot-card-wrap' + (active ? ' is-selected' : '') + (onStartDm ? ' has-dm' : '') },
      h('button', {
        type: 'button', className: 'bot-card' + (active ? ' is-selected' : ''),
        'aria-pressed': active, 'data-bot': bot.id, onClick: select
      }, h('span', { className: 'bot-card-inner' },
        h(Avatar, { avatar: bot.avatar, botId: bot.id, name: bot.name, portraitIndex, themePortraits, selected: active, working: state === 'working' }),
        h('span', { className: 'bot-card-info' },
          h('span', { className: 'bot-card-top' },
            h('span', { className: 'bot-card-title-group' },
              h('span', { className: 'bot-card-name' }, bot.name),
              bot.permission === 'full-access' && fullAccessTag()),
            h(StateBadge, { state })),
          h('span', { className: 'bot-card-sub' },
            h(RuntimeBadge, { selection: bot.selection, providerLabel, model: preflight.modelLabel ?? preflight.model ?? bot.selection.model }),
            hint(modeOf(bot.selection) === 'work' ? '干活' : '只聊'))))),
      onStartDm && h('button', {
        type: 'button',
        className: 'bot-card-dm-btn',
        'aria-label': `与 ${bot.name} 单独对话`,
        title: `与 ${bot.name} 单独对话`,
        onClick: event => {
          event.stopPropagation()
          onStartDm(bot.id)
        }
      }, '私聊'))
  }

  function Membership({ id }) {
    const [result, setResult] = useState(null)
    useEffect(() => {
      const controller = new AbortController()
      const { signal } = controller
      request(roster + '/groups', { params: { id }, signal }).then(groups => {
        if (!signal.aborted) setResult({ groups })
      }).catch(error => {
        if (!signal.aborted) setResult({ error: errorText(error) })
      })
      return () => controller.abort()
    }, [id])
    return h('div', { className: 'group-chips' },
      h('span', { className: 'field-label' }, '所在群聊'),
      result?.groups?.length
        ? result.groups.map(group => h('span', { className: 'group-chip', key: group.id }, group.name))
        : hint(result?.error ? '群聊归属暂不可用' : result ? '尚未加入群聊' : '读取群聊归属中'))
  }

  function Detail({ bot, portraitIndex, themePortraits, cliInventory, onStartDm, update, remove, refresh, refreshStatuses, contextSettings, limitError = '' }) {
    const [draft, setDraft] = useState(() => prepare(bot))
    const savedLimit = bot.contextLimit === undefined ? '' : String(bot.contextLimit / 1000)
    const [limitDraft, setLimitDraft] = useState(savedLimit)
    const limitChanged = limitDraft !== savedLimit
    const override = limitDraft === '' ? null : parseContextLimitK(limitDraft)
    const limitInvalid = limitChanged && override === undefined
    // A failed global read leaves the effective default unknown, so this form must not write.
    const limitBlocked = Boolean(limitError)
    const [avatarOpen, setAvatarOpen] = useState(false)
    const [avatarEdit, setAvatarEdit] = useState(null)
    const [previewing, setPreviewing] = useState(false)
    const [uploadError, setUploadError] = useState('')
    const previewRef = useRef(null)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState('')
    const [problem, setProblem] = useState('')
    const [confirm, setConfirm] = useState(false)
    const preflight = useStatus(bot.selection, bot.permission, refresh, !bot.paused, 0, bot.id)
    const effortOrderRef = useRef(bot.effortOrder ?? [])
    const params = { id: bot.id }
    const avatarDirty = Boolean(avatarEdit)
    const dirty = avatarDirty || limitChanged || JSON.stringify(draft) !== JSON.stringify(prepare(bot))
    const change = fields => setDraft(value => ({ ...value, ...fields }))

    useEffect(() => () => previewRef.current?.abort(), [])
    useEffect(() => () => {
      if (avatarEdit?.preview) URL.revokeObjectURL(avatarEdit.preview)
    }, [avatarEdit?.preview])

    async function previewUpload(event) {
      const file = event.target.files[0]
      event.target.value = ''
      if (!file) return
      previewRef.current?.abort()
      const controller = new AbortController()
      const { signal } = controller
      previewRef.current = controller
      setUploadError('')
      setPreviewing(true)
      try {
        await checkFile(file)
        if (signal.aborted) return
        const png = await request(roster + '/avatar-preview', { method: 'POST', body: file, binary: true, signal })
        if (!signal.aborted) setAvatarEdit({ file, preview: URL.createObjectURL(png) })
      } catch (error) {
        if (!signal.aborted) setUploadError(errorText(error) + '，已保留上一张头像。')
      } finally {
        if (!signal.aborted) setPreviewing(false)
      }
    }

    function pickPortrait(pid) {
      previewRef.current?.abort()
      setPreviewing(false)
      setUploadError('')
      setAvatarEdit({ portrait: pid })
    }

    async function perform(path, method, body, done) {
      setBusy(true)
      setProblem('')
      setMessage('')
      try {
        const result = await request(roster + path, { method, body, params })
        done(result)
      } catch (error) {
        setProblem(errorText(error))
      } finally {
        setBusy(false)
      }
    }

    const effectivePortraitId = avatarEdit?.portrait ?? (bot.avatar?.kind === 'portrait' ? bot.avatar.id : PORTRAIT_IDS[portraitIndex ?? 0])
    const heroAvatar = avatarEdit?.portrait ? { kind: 'portrait', id: avatarEdit.portrait } : bot.avatar
    const heroPortraitIndex = avatarEdit?.portrait ? portraitIndexFromId(avatarEdit.portrait) : portraitIndex

    return h('section', { className: 'p5-panel p5-panel-accent detail-panel', 'aria-label': '成员详情' },
      h('div', { className: 'detail-hero' },
        h('div', { className: 'detail-avatar-col' },
          h(Avatar, {
            avatar: heroAvatar,
            botId: bot.id,
            name: draft.name || bot.name,
            portraitIndex: heroPortraitIndex,
            themePortraits,
            preview: avatarEdit?.preview,
            selected: true,
            large: true
          }),
          button(avatarOpen ? '收起头像' : '更换头像', {
            className: 'p5-btn p5-btn-sm detail-avatar-btn',
            onClick: () => setAvatarOpen(open => !open)
          })),
        h('div', { className: 'detail-hero-body' },
          h('div', { className: 'detail-title-row' },
            h('h2', { className: 'detail-name' }, bot.name),
            bot.permission === 'full-access' && fullAccessTag(),
            h(StateBadge, { state: stateFor(bot, preflight) }),
            onStartDm && button('单独对话', {
              className: 'p5-btn p5-btn-sm p5-btn-primary detail-dm-btn',
              onClick: () => onStartDm(bot.id)
            })),
          h('p', { className: 'detail-purpose' }, bot.role))),
      avatarOpen && h('div', { className: 'detail-section detail-avatar-editor' },
        tag('成员头像'),
        h(AvatarPicker, {
          name: draft.name || bot.name,
          selectedPortrait: effectivePortraitId,
          preview: avatarEdit?.preview,
          currentUpload: !avatarEdit && bot.avatar?.kind === 'upload' ? bot.avatar.id : undefined,
          themePortraits,
          previewing,
          uploadError,
          onPickPortrait: pickPortrait,
          onUploadFile: previewUpload
        })),
      h('form', {
        className: 'detail-section',
        onSubmit: async event => {
          event.preventDefault()
          if (!dirty || busy || previewing || limitInvalid || limitBlocked) return
          let payload = { ...draft, ...(limitChanged ? { contextLimit: override } : {}) }
          if (effortOrderRef.current?.length) payload.effortOrder = effortOrderRef.current
          if (!payload.effortCap) payload.effortCap = ''
          if (avatarEdit?.file) {
            try { payload.upload = await fileBase64(avatarEdit.file) }
            catch (error) { setProblem(errorText(error)); return }
          } else if (avatarEdit?.portrait) {
            payload.portrait = avatarEdit.portrait
          }
          await perform('/update', 'PATCH', payload, result => {
            setDraft(prepare(result))
            setAvatarEdit(null)
            setAvatarOpen(false)
            update(result)
            setLimitDraft(result.contextLimit === undefined ? '' : String(result.contextLimit / 1000))
            if (limitChanged) void store?.refreshChatState?.().catch(() => {})
            setMessage('成员设置已保存')
          })
        }
      },
        identity(draft, change),
        h(RuntimeFields, {
          value: draft, change, refreshStatuses, cliInventory, botId: bot.id,
          onEffortOrder: order => { effortOrderRef.current = order },
          contextField: { label: '换会话上限', value: limitDraft, change: setLimitDraft,
            placeholder: limitBlocked ? '默认未知' : '未单独设置', invalid: limitInvalid, disabled: busy }
        }),
        limitBlocked && errorNotice('无法读取换会话上限：' + limitError + '，暂时不能保存设置。'),
        h(EffectiveLimitNote, { bot, contextSettings }),
        h('div', { className: 'settings-actions' }, message && h('span', { className: 'form-hint', role: 'status' }, message),
          button('保存设置', { type: 'submit', disabled: busy || !dirty || limitInvalid || limitBlocked || !canSaveModel(draft.selection, cliInventory, false) }, 'p5-btn-primary'))),
      h('div', { className: 'detail-section' },
        h('div', { className: 'detail-section-head' }, tag('角色设定与长期记忆'),
          h('span', { className: 'doc-path' }, `<DSH_HOME>/storages/dsh-p5-bots/homes/${bot.id}/`)),
        h('div', { className: 'doc-grid' },
          ...['SOUL.md', 'MEMORY.md'].map(name => h(Document, { key: name, id: bot.id, name })))),
      h('div', { className: 'detail-foot' },
        h(Membership, { id: bot.id }),
        h('div', { className: 'detail-actions' },
          button(bot.paused ? '恢复该成员' : '暂停该成员', {
            disabled: busy,
            onClick: () => perform('/pause', 'POST', { paused: !bot.paused }, update)
          }),
          button('删除成员', { disabled: busy, onClick: () => { setProblem(''); setConfirm(true) } }, 'p5-btn-danger'))),
      !confirm && errorNotice(problem),
      confirm && h(EditorDialog, { title: '删除成员', close: () => setConfirm(false), locked: busy },
        h('div', { className: 'modal-body' },
          h('p', null, `将「${bot.name}」从名册移除，成员档案、外部目录和凭据会保留。`),
          errorNotice(problem)),
        h('footer', { className: 'modal-footer' },
          button('取消', { disabled: busy, onClick: () => setConfirm(false) }),
          button('确认删除', { disabled: busy, onClick: () => perform('/delete', 'DELETE', undefined, () => remove(bot.id)) }, 'p5-btn-danger'))))
  }

  // Keep the runtime probe available to its dedicated M3 QA profile.
  function runtimeProbe() {
    const api = '/api/p5-bots'
    const fallbackNames = {
      deepseek: 'DeepSeek · 工具代理',
      chatgpt: 'ChatGPT · 订阅模型池',
      claude: 'Claude Code · SDK',
      codex: 'Codex · app-server',
      agy: 'Antigravity · ACP'
    }
    const states = { running: '回复中', done: '已完成', stopped: '已停止', error: '失败' }

    const css = `
    [data-p5-bots] {
      box-sizing: border-box; width: 100%; height: 100%; overflow: auto; padding: clamp(16px, 3vw, 48px);
      background: #18151c; color: #f4efe2; font: 15px/1.55 system-ui, sans-serif;
    }
    [data-p5-bots] * { box-sizing: border-box; }
    [data-p5-bots] h1 { margin: 0 0 20px; font-size: clamp(28px, 4.5vw, 48px); line-height: 1.1; letter-spacing: .05em; }
    [data-p5-bots] h1::after { content: ''; display: block; height: 4px; width: 76px; margin-top: 12px; background: #ff4563; }
    [data-p5-bots] h2 { font-size: 16px; margin: 0; }
    [data-p5-bots] details { padding: 10px 0; }
    [data-p5-bots] summary { cursor: pointer; color: #f5d98a; }
    [data-p5-bots] fieldset { display: flex; flex-wrap: wrap; gap: 8px 14px; padding: 12px; border: 1px solid #564657; margin: 12px 0; }
    [data-p5-bots] fieldset label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    [data-p5-bots] input[type=checkbox] { accent-color: #ff4563; }
    [data-p5-bots] textarea {
      width: 100%; min-height: 72px; color: inherit; background: #24202b; border: 1px solid #675a6a;
      resize: vertical; padding: 10px; font: inherit;
    }
    [data-p5-bots] button {
      border: 1px solid #756578; background: #322a36; color: #f4efe2;
      border-radius: 3px; padding: 6px 10px; min-height: 34px; font: inherit; cursor: pointer;
    }
    [data-p5-bots] button[type=submit] { background: #bc1731; border-color: #ff4563; }
    [data-p5-bots] button:disabled { opacity: .55; cursor: default; }
    [data-p5-bots] :is(button,textarea,input,summary):focus-visible { outline: 2px solid #f5d98a; outline-offset: 2px; }
    [data-p5-bots] .probe-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    [data-p5-bots] .probe-state { color: #f5d98a; font-size: 13px; }
    [data-p5-bots] .probe-turns { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(220px,100%),1fr)); gap: 10px; margin-top: 16px; }
    [data-p5-bots] .probe-bot { min-width: 0; border: 1px solid #57485b; border-top: 2px solid #83708a; padding: 12px; background: #26202b; }
    [data-p5-bots] .probe-bot[data-state=running] { border-top-color: #ff4563; }
    [data-p5-bots] .probe-bot pre {
      margin: 6px 0 0; max-height: 220px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit;
    }
    [data-p5-bots] .probe-user { margin-top: 20px; padding: 10px 12px; background: #32232d; border-left: 3px solid #ff4563; white-space: pre-wrap; }
    [data-p5-bots] .probe-approval { margin-top: 15px; border: 1px solid #ff4563; background: #382330; padding: 12px; }
    [data-p5-bots] .probe-approval button { margin-right: 8px; }
    [data-p5-bots] .probe-error { color: #ff97a9; }
    `

    async function call(path, payload) {
      const method = payload ? 'POST' : 'GET'
      const response = await fetch(api + path, {
        method, credentials: 'same-origin',
        ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {})
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error ?? `宿主返回 ${response.status}`)
      }
      return response.json()
    }

    function Reply({ row, run, botNames }) {
      return h('article', {
        className: 'probe-bot', 'data-p5-bot': row.mode, 'data-batch': row.batch, 'data-state': row.state
      },
      h('div', { className: 'probe-heading' },
        h('h2', null, botNames[row.mode]),
        row.state === 'running' && h('button', {
          type: 'button', 'aria-label': '停止 ' + botNames[row.mode],
          onClick: () => run('/stop', { turnId: row.id })
        }, '停止')),
      h('div', { className: 'probe-state' }, states[row.state] ?? row.state),
      h('pre', null, row.text))
    }

    function ProbeWorkspace() {
      const [models, setModels] = useState([])
      const [selected, setSelected] = useState(['deepseek', 'chatgpt'])
      const [prompt, setPrompt] = useState('')
      const [live, setLive] = useState(false)
      const [problem, setProblem] = useState('')
      const [state, setState] = useState({ bots: [], messages: [], approvals: [], expired: [] })
      const [sending, setSending] = useState(false)

      useEffect(() => {
        let mounted = true
        let events
        const connect = () => {
          const source = new EventSource(api + '/stream')
          events = source
          source.onmessage = event => {
            if (source !== events) return
            setState(JSON.parse(event.data))
            setLive(true)
          }
          source.onerror = () => { if (source === events) setLive(false) }
        }
        connect()
        const unwatch = watchDesktopInstall(paused => {
          if (paused) {
            events?.close()
            events = undefined
            setLive(false)
          } else if (!events) connect()
        })
        call('/models').then(data => { if (mounted) setModels(data) })
          .catch(error => { if (mounted) setProblem(error.message) })
        return () => {
          mounted = false
          unwatch?.()
          events?.close()
          events = undefined
        }
      }, [])

      async function run(path, payload) {
        setProblem('')
        try { return await call(path, payload) }
        catch (error) { setProblem(error.message); return undefined }
      }

      const botNames = { ...fallbackNames, ...Object.fromEntries(state.bots.map(bot => [bot.id, bot.name])) }
      const lastUser = state.messages.findLast(row => row.mode === 'user')
      const latest = state.messages.filter(row => row.batch === lastUser?.batch && row.mode !== 'user')
      const prior = state.messages.filter(row => row.batch !== lastUser?.batch)
      const busy = new Set(state.messages.filter(row => row.state === 'running').map(row => row.mode))
      return h('main', { 'data-p5-bots': '', 'data-stream': live ? 'ready' : 'connecting' },
        h('style', null, css),
        h('header', { className: 'probe-heading' },
          h('h1', null, '怪盗团'),
          h('span', { className: 'probe-state', role: 'status' }, live ? '已连接' : '连接宿主中')),
        h('details', null,
          h('summary', null, `DSH 模型池 · ${models.reduce((count, p) => count + p.models.length, 0)} 个登记模型`),
          ...models.map(provider => h('div', { key: provider.id, 'data-model-provider': provider.id },
            h('strong', null, provider.id + ' '),
            provider.models.map(model => model.id).join(' · ')))),
        h('form', { onSubmit: async event => {
          event.preventDefault()
          setSending(true)
          if (await run('/start', { selected, prompt })) setPrompt('')
          setSending(false)
        } },
        h('fieldset', null, h('legend', null, '选择本轮 Bot'),
          ...state.bots.map(({ id: mode, name }) => h('label', { key: mode },
            h('input', {
              type: 'checkbox', value: mode, checked: selected.includes(mode),
              onChange: event => {
                const checked = event.target.checked
                setSelected(previous => checked ? [...previous, mode] : previous.filter(value => value !== mode))
              }
            }), name))),
        h('textarea', {
          placeholder: '输入作战消息', 'aria-label': '作战消息', maxLength: 6000, value: prompt,
          onChange: event => setPrompt(event.target.value)
        }),
        h('button', {
          type: 'submit',
          disabled: !live || !state.bots.length || sending || !prompt.trim() || !selected.length || selected.some(mode => busy.has(mode))
        }, '发送')),
        busy.size > 0 && h('button', { type: 'button', onClick: () => run('/stop-all', {}) }, '停止全部'),
        ...state.expired.map(entry => h('p', { key: entry.id, role: 'status' }, '审批已超时并拒绝 · ' + entry.tool)),
        problem && h('div', { className: 'probe-error', role: 'alert' }, problem),
        ...state.approvals.map(approval => h('section', {
          key: approval.id, className: 'probe-approval', 'data-approval': approval.mode
        },
        h('h2', null, approval.source + ' · 请求审批'),
        h('p', null, approval.tool + (approval.detail ? ' · ' + approval.detail : '')),
        h('button', { type: 'button', onClick: () => run('/approve', { id: approval.id, turnId: approval.turnId, allow: true }) }, '允许一次'),
        h('button', { type: 'button', onClick: () => run('/approve', { id: approval.id, turnId: approval.turnId, allow: false }) }, '拒绝'))),
        lastUser && h('div', { className: 'probe-user' }, lastUser.text),
        h('section', { className: 'probe-turns', 'aria-label': '当前回合' },
          ...latest.map(row => h(Reply, { row, run, botNames, key: row.id }))),
        prior.length > 0 && h('details', null, h('summary', null, '历史消息'),
          ...prior.map(row => row.mode === 'user'
            ? h('div', { key: row.id, className: 'probe-user' }, row.text)
            : h(Reply, { row, run, botNames, key: row.id }))))
    }
    return ProbeWorkspace
  }

  const ProbeWorkspace = runtimeProbe()

  function PluginSettings({ kind, close, refreshStatuses, contextSettings, saveDefaultLimit }) {
    const network = kind === 'network'
    const title = network ? '联网设置' : '运行设置'
    const [settings, setSettings] = useState(null)
    const [mode, setMode] = useState('')
    const [maxTurnHours, setMaxTurnHours] = useState('unlimited')
    const [idleTurnMinutes, setIdleTurnMinutes] = useState('20')
    const [limitDraft, setLimitDraft] = useState(null)
    const [result, setResult] = useState(null)
    const [problem, setProblem] = useState('')
    const [busy, setBusy] = useState('')
    useEffect(() => {
      const controller = new AbortController()
      request(runtime + '/network-settings', { signal: controller.signal }).then(value => {
        if (controller.signal.aborted) return
        setSettings(value)
        setMode(value.proxyMode)
        setMaxTurnHours(value.maxTurnHours)
        setIdleTurnMinutes(value.idleTurnMinutes)
      }).catch(error => {
        if (!controller.signal.aborted) setProblem(errorText(error))
      })
      return () => controller.abort()
    }, [])

    const settingsChanged = Boolean(settings) && (network ? mode !== settings.proxyMode
      : maxTurnHours !== settings.maxTurnHours || idleTurnMinutes !== settings.idleTurnMinutes)
    const defaultLimit = contextSettings?.limit
    const limitValue = limitDraft ?? (defaultLimit === undefined ? '' : String(defaultLimit / 1000))
    const limit = parseContextLimitK(limitValue)
    const limitChanged = !network && limit !== defaultLimit
    const canSave = !busy && (network ? settings?.writable && settingsChanged
      : settings && defaultLimit !== undefined && limit !== undefined
        && (!settingsChanged || settings.writable) && (settingsChanged || limitChanged))

    async function perform(action) {
      if (busy || (action === 'save' && !canSave)) return
      setBusy(action)
      setProblem('')
      const failures = []
      try {
        if (action === 'test') {
          setResult(null)
          setResult(await request(runtime + '/network-test', { method: 'POST', body: { proxyMode: mode } }))
        } else if (settingsChanged) {
          const saved = await request(runtime + '/save-network-settings', {
            method: 'POST', body: { ...(network ? { proxyMode: mode } : { maxTurnHours, idleTurnMinutes }), revision: settings.revision }
          })
          setSettings(saved)
          setMode(saved.proxyMode)
          setMaxTurnHours(saved.maxTurnHours)
          setIdleTurnMinutes(saved.idleTurnMinutes)
          if (network) refreshStatuses()
        }
      } catch (error) {
        failures.push((network ? '' : '运行设置未保存：') + errorText(error))
      }
      // The two endpoints save independently. Keep successful values as the baseline for a retry.
      if (action === 'save' && limitChanged) {
        try {
          const saved = await request(roster + '/write-context-settings', { method: 'PUT', body: { contextLimitDefault: limit } })
          saveDefaultLimit(saved.contextLimitDefault)
          setLimitDraft(null)
        } catch (error) {
          failures.push('换会话上限未保存：' + errorText(error))
        }
      }
      setProblem(failures.join('；'))
      setBusy('')
      if (!network && !failures.length) close()
    }

    const modes = [{ id: 'system', label: '跟随 DSH / 系统代理' }, { id: 'domain-direct', label: '按域名直连' }]
    const routes = { system: '系统代理', environment: '环境代理', 'model-proxy': 'DSH 专用代理', direct: '直连', bypass: '直连' }
    const detail = result && [routes[result.route], result.httpStatus && 'HTTP ' + result.httpStatus,
      result.code === 'timeout' ? '连接超时' : result.code].filter(Boolean).join(' · ')
    return h(EditorDialog, { title, close, locked: Boolean(busy) },
      h('div', { className: 'modal-body' },
        !settings && !problem && h('span', { role: 'status' }, '正在读取' + title + '…'),
        settings && network && h('div', { className: 'form-block' },
          choice('代理模式', mode, value => { setMode(value); setResult(null); setProblem('') }, modes, undefined, Boolean(busy)),
          hint('DSH 模型池使用宿主联网设置。按域名直连只作用于插件启动的外部 CLI。'),
          hint('连接测试只检查 ChatGPT 端点的可达性。'),
          result && h('div', { role: 'status', className: 'network-result' },
            h('span', { className: 'p5-auth-tag ' + (result.reachable ? 'is-logged-in' : 'is-error') },
              result.reachable ? '✓ 端点可达' : '连接失败'),
            detail && hint(detail))),
        settings && !network && h('div', { className: 'form-block' },
          choice('单回合最长时间', maxTurnHours, setMaxTurnHours, [
            { id: 'unlimited', label: '不限（默认）' }, ...['1', '2', '4'].map(id => ({ id, label: id + ' 小时' }))
          ], undefined, Boolean(busy) || !settings.writable),
          choice('多久没动静算卡住', idleTurnMinutes, setIdleTurnMinutes,
            ['10', '20', '30', '60'].map(id => ({ id, label: id + ' 分钟' + (id === '20' ? '（默认）' : '') })),
            undefined, Boolean(busy) || !settings.writable),
          hint('等待审批和仍在执行的命令不计静默时间。设置在下一回合生效。')),
        settings && !settings.writable && hint('当前宿主配置不可写。'),
        !network && (contextSettings?.error ? errorNotice('无法读取换会话上限：' + contextSettings.error)
          : defaultLimit !== undefined ? h('div', { className: 'form-block' },
            h(ContextLimitField, { label: '换会话上限（全体默认）', value: limitValue,
              change: setLimitDraft, invalid: limit === undefined, disabled: Boolean(busy) }),
            hint('未单独设置的成员使用这个值；型号窗口较小时按窗口的 60% 算。'))
            : hint('正在读取换会话上限…')),
        errorNotice(problem)),
      h('footer', { className: 'modal-footer' },
        network && button(busy === 'test' ? '测试中…' : '测试连接', {
          disabled: !settings || Boolean(busy), onClick: () => perform('test')
        }),
        button('保存', {
          disabled: !canSave, onClick: () => perform('save')
        }, 'p5-btn-primary')))
  }

  function RosterView({ openProbe }) {
    const [bots, setBots] = useState(null)
    const [selected, setSelected] = useState(() => store?.getSnapshot?.().selectedRosterBotId || '')
    const [search, setSearch] = useState('')
    const [problem, setProblem] = useState('')
    const [recruit, setRecruit] = useState(false)
    const [settingsOpen, setSettingsOpen] = useState('')
    const [contextSettings, setContextSettings] = useState(null)
    const contextWriteVersion = useRef(0)
    const [retry, setRetry] = useState(0)
    const [refresh, setRefresh] = useState(0)
    const themePortraits = useThemePortraits(React)
    const cliInventory = useCliInventory(refresh)
    const workspaceRef = useRef(null)
    const [listWidth, setListWidth, resetListWidth] = useResizableSize
      ? useResizableSize({ storageKey: 'p5-bots.size.roster-list-w', defaultSize: 340, min: 240, max: 560 })
      : [340, () => {}, () => {}]

    useEffect(() => {
      if (!store?.subscribe) return undefined
      return store.subscribe(() => {
        const targetId = store.getSnapshot().selectedRosterBotId
        if (targetId) setSelected(targetId)
      })
    }, [])

    useEffect(() => {
      const controller = new AbortController()
      const { signal } = controller
      request(roster + '/bots', { signal }).then(result => {
        setBots(result)
        store?.setRosterBots?.(result)
      }).catch(async error => {
        if (error.status === 404) {
          const result = await request('/roster-qa-probe', { signal }).catch(() => undefined)
          if (result?.enabled && !signal.aborted) {
            openProbe()
            return
          }
        }
        if (!signal.aborted) setProblem(errorText(error))
      })
      return () => controller.abort()
    }, [openProbe, retry])

    useEffect(() => {
      const controller = new AbortController()
      const { signal } = controller
      const version = contextWriteVersion.current
      const current = () => !signal.aborted && version === contextWriteVersion.current
      request(roster + '/context-settings', { signal }).then(result => {
        if (current()) setContextSettings({ limit: result.contextLimitDefault ?? DEFAULT_CONTEXT_LIMIT })
      }).catch(error => {
        if (current()) setContextSettings({ error: errorText(error) })
      })
      return () => controller.abort()
    }, [settingsOpen, retry])

    const handleStartDm = store && layout
      ? (botId) => {
          setProblem('')
          void store.openDm(botId, layout).catch(error => setProblem(errorText(error)))
        }
      : undefined

    const query = search.trim().toLocaleLowerCase()
    const items = bots ?? []
    const portraitMap = assignPortraitMap(items)
    const { catalog: poolCatalog } = useCatalog('dsh-chat', items.some(bot => isPool(bot.selection)))
    const poolNames = new Map(poolCatalog?.providers.map(({ id, label }) => [id, label]))
    const matches = items.filter(bot => [
      bot.name, bot.role, bot.selection.model, bot.selection.provider, bot.selection.runtime,
      agentName(bot.selection, poolNames.get(bot.selection.provider)), isPool(bot.selection) ? 'DSH 模型池' : '外部 CLI'
    ].some(value => value?.toLocaleLowerCase().includes(query)))
    const current = matches.find(bot => bot.id === selected) ?? matches[0]
    const runtimeCount = new Set(items.map(bot => isPool(bot.selection) ? bot.selection.provider : bot.selection.runtime)).size

    return h('section', {
      'data-p5-bots-roster': '', 'aria-label': '成员名册',
      style: { flex: '1 1 0%', height: 'auto' }
    },
      h('link', { rel: 'stylesheet', href: url(roster + '/style') }),
      h('div', { className: 'roster-page' },
        h('div', { className: 'roster-main' },
            h('header', { className: 'roster-topbar' },
              h('div', { className: 'roster-topbar-left' }, heading('成员名册'), bots && tag(`${items.length} 位成员 · ${runtimeCount} 种运行时`)),
              h('div', { className: 'roster-topbar-right' },
                h('input', {
                  className: 'p5-input roster-search', type: 'search', placeholder: '搜索成员、CLI 或模型…',
                  'aria-label': '搜索成员', value: search, onChange: event => setSearch(event.target.value)
                }),
                button('联网设置', { onClick: () => setSettingsOpen('network') }),
                button('运行设置', { onClick: () => setSettingsOpen('runtime') }),
                button('＋ 招募新成员', { disabled: !bots, onClick: () => setRecruit(true) }, 'p5-btn-primary'))),
            problem && h('div', { className: 'detail-section' },
              errorNotice(problem), button('重新载入', { onClick: () => { setProblem(''); setRetry(value => value + 1) } })),
            !bots && !problem && h('p', { role: 'status' }, '正在读取名册…'),
            bots && h('div', {
              ref: workspaceRef,
              className: 'roster-workspace',
              style: { '--roster-list-w': `${listWidth}px` }
            },
              h('section', { className: 'roster-list-col', 'aria-label': '成员列表' },
                h('div', { className: 'roster-list-head' }, tag('编队清单'),
                  h('span', { className: 'roster-list-count' }, query ? `${matches.length} 位匹配` : `${items.filter(bot => bot.paused).length} 位暂停`)),
                ...matches.map(bot => h(Card, {
                  key: bot.id, bot, portraitIndex: portraitMap.get(bot.id), themePortraits,
                  providerLabel: poolNames.get(bot.selection.provider),
                  active: current?.id === bot.id, refresh,
                  select: () => { setSelected(bot.id); store?.setSelectedRosterBotId?.(bot.id) },
                  onStartDm: handleStartDm
                })),
                !matches.length && h('p', { className: 'roster-empty' }, query ? '没有匹配成员。' : '名册为空，招募第一位成员。')),
              ResizeHandle && h(ResizeHandle, {
                axis: 'horizontal',
                handleId: 'roster-split',
                size: listWidth,
                min: 240,
                max: 560,
                getMax: () => {
                  const width = workspaceRef.current?.clientWidth
                  return width ? Math.min(560, Math.max(240, Math.floor(width * 0.52))) : 560
                },
                invert: false,
                label: '拖动调整成员列表宽度',
                className: 'roster-split-handle',
                onChange: setListWidth,
                onReset: resetListWidth
              }),
              current && h(Detail, {
                key: current.id, bot: current, portraitIndex: portraitMap.get(current.id), themePortraits,
                cliInventory,
                contextSettings,
                limitError: contextSettings?.error ?? '',
                onStartDm: handleStartDm,
                refresh, refreshStatuses: () => setRefresh(value => value + 1),
                update: result => {
                  setBots(value => {
                    const next = value.map(bot => bot.id === result.id ? result : bot)
                    store?.setRosterBots?.(next)
                    return next
                  })
                },
                remove: id => {
                  setBots(value => {
                    const next = value.filter(bot => bot.id !== id)
                    store?.setRosterBots?.(next)
                    return next
                  })
                }
              })))),
      settingsOpen && h(PluginSettings, { key: settingsOpen, kind: settingsOpen,
        close: () => setSettingsOpen(''), refreshStatuses: () => setRefresh(value => value + 1),
        contextSettings, saveDefaultLimit: limit => {
          contextWriteVersion.current++
          setContextSettings({ limit })
          void store?.refreshChatState?.().catch(() => {})
        } }),
      recruit && h(Recruit, {
        bots: items,
        themePortraits,
        cliInventory,
        close: () => setRecruit(false),
        created: bot => {
          setBots(value => {
            const next = [...value, bot]
            store?.setRosterBots?.(next)
            return next
          })
          setSelected(bot.id)
          store?.setSelectedRosterBotId?.(bot.id)
          setSearch('')
          setRecruit(false)
        }
      }))
  }

  return { RosterView, ProbeWorkspace, ChatModelBadge, ChatModelSettings }
}
