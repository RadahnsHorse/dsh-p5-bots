import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { protect, silent, withinDiagnostics } from './host-guard.js'
import { statSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { apiEnvironment, createCliAuth, redactApiOutput } from './cli-auth.js'
import { listApiModels } from './api-models.js'
import { cliCapabilities, isCliModelId } from './capabilities.js'
import { claudeRouteMetadata } from './claude-models.js'
import { createAcpTransport } from './acp.js'
import { createClaudeTransport } from './claude.js'
import { createCodexTransport } from './codex.js'
import { RuntimeFault, providerFault } from './errors.js'
import {
  cliIds, cliProcessEnvironment, cursorInstalledVersion, cursorProbeEnvironment, findCli, minimumVersion, prepareCliHome, supportedVersion
} from './homes.js'
import { modelDisplayName, modelName, modelRow, resolveModel } from './models.js'
import { childProxyEnvironment, defaultProxyMode, proxyRoute, windowsProxySettings } from './network.js'
import { createStepCache } from './step-cache.js'
import { findPi, piProgram } from './pi-install.js'
import { createPiTransport } from './pi.js'
import {
  findMinimax, minimaxLoginFault, minimaxPathTooLongFault, minimaxSessionAdapter, minimaxTerminalCommand, minimaxVersion,
  prepareMinimaxHome
} from './minimax.js'

const statusFor = (runtime, state, version, reason, authMode, unverified = false) => ({
  runtime, state, ...(authMode ? { authMode } : {}), ...(version ? { version } : {}),
  ...(unverified ? { unverified: true } : {}),
  ...(reason ? { reason: { code: reason.code, message: reason.message, ...(reason.step ? { step: reason.step } : {}) } } : {})
})
const knownStates = new Set(['needs-login', 'needs-config', 'rate-limited', 'missing-cli', 'unsupported-version', 'login-expired'])
const preferredMode = id => id === 'codex' ? 'oauth' : 'local'
const execute = promisify(execFile)

// Only a version below the minimum, or one that cannot be read at all, is refused.
const unsupportedVersion = (version, minimum) => ({
  available: false, state: 'unsupported-version',
  ...(version ? { version, reason: `当前版本 ${version} 低于最低支持的 ${minimum}` } : { reason: '无法读取 CLI 版本' })
})

// The Cursor CLI prints its answer and then can sit up to ~17 s in process teardown (a blocked DNS lookup),
// so version and login are taken from the printed answer instead of from the process exit.
const versionAnswered = output => /(?:^|\n)\s*\d{4}\.\d+\.\d+\S*\s*\n/.test(output)
const loginAnswered = output => /(?:logged in|not logged in|unauthenticated|partially authenticated)[^\n]*\n/i.test(output)

// How long a successful preflight step is trusted. A changed CLI version or credential file changes the cache key.
const lifetimes = { version: 600_000, login: 300_000, catalog: 600_000 }
const defaultTimeouts = { version: 20_000, login: 30_000, test: 90_000 }

const fileToken = path => {
  try {
    const { mtimeMs, size } = statSync(path)
    return mtimeMs + ':' + size
  } catch { return '-' }
}

// Only file times and sizes are read, never credential contents.
function cursorCredentials(connection) {
  const env = connection.home.env
  const roaming = Object.entries(env).find(([key]) => key.toUpperCase() === 'APPDATA')?.[1]
  const key = Object.keys(env).some(name => name.toUpperCase() === 'CURSOR_API_KEY')
  return [roaming ? fileToken(join(roaming, 'Cursor', 'auth.json')) : '-',
    roaming ? fileToken(join(roaming, 'Cursor', 'auth.dpapi')) : '-', key ? 'key' : ''].join(',')
}

export function createAccounts({
  jobs, root, dsh, cli = findCli, transports, credentials, env = process.env,
  proxyMode = () => defaultProxyMode, systemProxy = windowsProxySettings, onFailure = silent, report = silent,
  now = Date.now, limits = {}, minimaxCli = findMinimax, piCli = findPi, getMember = () => undefined
}) {
  const { acp: acpLimits, pi: piLimits, ...stepLimits } = limits
  const timeouts = { ...defaultTimeouts, ...stepLimits }
  const auth = createCliAuth(credentials)
  const acp = createAcpTransport({ jobs, limits: acpLimits, report })
  const routes = {
    codex: createCodexTransport({ jobs, report }), claude: createClaudeTransport({ jobs, report }),
    antigravity: acp, cursor: acp, minimax: acp, pi: createPiTransport({ jobs, root, ...piLimits }), ...transports
  }
  const flows = new Map()
  const runningLogins = new Map()
  const observed = new Map()
  const apiCatalogs = new Map()
  let claudeVersion
  const claudeModes = new Map()
  const steps = createStepCache({ now })
  const programKey = program => JSON.stringify([program.command, ...program.prefix, fileToken(program.command)])
  const statusKey = selection => [selection.runtime, selection.provider, selection.authMode, selection.agentPreset,
    ...(selection.runtime === 'minimax' ? [selection.botId] : [])].join('/')
  // A saved API key (its revision rides in sessionAdapter) starts a new answer as well as a new credential file.
  const stepKey = (step, connection) => [connection.cli, step, connection.authMode, connection.sessionAdapter ?? '', connection.command,
    connection.prefix.join('|'), connection.version ?? '', connection.home.home, cursorCredentials(connection)].join('\u0001')

  async function inventory(signal) {
    signal?.throwIfAborted()
    const childEnv = { ...cliProcessEnvironment(env), DISABLE_AUTOUPDATER: '1' }
    const entries = await Promise.all(cliIds.map(async id => {
      try {
        if (id === 'minimax') {
          const program = minimaxCli(env)
          if (program?.version && program.command) return [id, { available: true, state: 'ready', version: program.version,
            ...(program.unverified ? { unverified: true } : {}) }]
          if (program?.incompatible) return [id, unsupportedVersion(program.version, minimaxVersion)]
          return [id, { available: false, state: 'missing-cli', reason: program?.missingNode ? '找不到 node.exe' : '未安装 MiniMax Code 0.8.2' }]
        }
        if (id === 'pi') {
          const { version, unverified } = await installedPi(signal)
          return [id, { available: true, state: 'ready', version, ...(unverified ? { unverified: true } : {}) }]
        }
        const program = cli(id, env)
        if (!program) return [id, { available: false, state: 'missing-cli', reason: '未安装该 CLI' }]
        // Inventory does not perform account or model requests.
        const known = id === 'cursor' ? cursorInstalledVersion(program) : undefined
        let output = known
        if (output === undefined) {
          const probeEnv = id === 'cursor' ? cursorProbeEnvironment(root, childEnv) : childEnv
          const { stdout, stderr } = await execute(program.command, [...program.prefix, '--version'], {
            cwd: root, env: probeEnv, signal, timeout: id === 'cursor' ? timeouts.version : 4000, windowsHide: true
          })
          output = stdout + '\n' + stderr
        }
        const parsed = supportedVersion(id, output)
        return [id, parsed.compatible
          ? { available: true, state: 'ready', version: parsed.version, ...(parsed.unverified ? { unverified: true } : {}) }
          : unsupportedVersion(parsed.version, minimumVersion(id))]
      } catch (error) {
        signal?.throwIfAborted()
        if (id === 'pi') {
          const fault = providerFault(error)
          return [id, { available: false, state: fault.code, reason: fault.message }]
        }
        return [id, unsupportedVersion(undefined, minimumVersion(id))]
      }
    }))
    return { clis: Object.fromEntries(entries), anyAvailable: entries.some(([, entry]) => entry.available) }
  }

  function installedPi(signal) {
    const shellEnv = cliProcessEnvironment(env)
    return piProgram(env, async (command, args, probeSignal) => {
      const { stdout } = await execute(command, args, { cwd: root, env: shellEnv, signal: probeSignal,
        timeout: 5000, windowsHide: true }).catch(error => {
        probeSignal?.throwIfAborted()
        if (error.code === 'EACCES' || error.code === 'EPERM') throw new RuntimeFault('missing-cli', 'PI 启动程序无法访问')
        return { stdout: '' }
      })
      return { code: stdout ? 0 : 1, output: stdout }
    }, signal, piCli)
  }

  async function connectPi(selection, signal, { preflight }) {
    if (jobs.available === false) throw new RuntimeFault('job-bridge-missing', '未找到插件的 Windows 进程管理器')
    const program = await installedPi(signal)
    const child = childProxyEnvironment(cliProcessEnvironment(env, 'pi', true), proxyMode(), await systemProxy(signal))
    const pathKey = Object.keys(child).find(key => key.toLowerCase() === 'path') ?? 'PATH'
    child[pathKey] = [dirname(program.gitBash), child[pathKey]].filter(Boolean).join(delimiter)
    const connection = { ...program, cli: 'pi', authMode: 'local', signal,
      home: { home: root, cwd: root, env: child }, sessionAdapter: `pi:local:${selection.permission ?? 'preview'}` }
    connection.catalog = await routes.pi.catalog(connection, selection.model)
    if (preflight) resolveModel(selection, connection.catalog.models, connection.catalog.defaultModel)
    return connection
  }

  async function installed(id, signal, authMode = 'oauth', { fresh = false } = {}) {
    const program = cli(id, env)
    if (!program) throw new RuntimeFault('missing-cli', '未安装该 CLI')
    if (jobs.available === false) throw new RuntimeFault('job-bridge-missing', '未找到插件的 Windows 进程管理器')
    const mode = proxyMode()
    const proxySettings = id === 'cursor'
      ? await steps.run('proxy\u0001' + mode, () => systemProxy(undefined), { signal, fresh, ttl: 5_000 })
      : await systemProxy(signal)
    const home = prepareCliHome(root, id, env, authMode, mode, proxySettings)
    const connection = { ...program, home, cli: id, signal, authMode, proxyMode: mode, proxySettings }
    const known = id === 'cursor' ? cursorInstalledVersion(program) : undefined
    const before = id === 'claude' ? programKey(program) : undefined
    const command = known ? { code: 0, output: known }
      : id === 'cursor' ? await steps.run(stepKey('version', connection),
        () => capture(connection, ['--version'], undefined, { settle: versionAnswered, label: '读取 Cursor 版本', timeout: timeouts.version }),
        { signal, fresh, ttl: lifetimes.version })
        : await capture(connection, ['--version'], signal)
    const parsed = supportedVersion(id, command.output)
    if (command.code !== 0 || !parsed.compatible) {
      throw new RuntimeFault('unsupported-version', parsed.version
        ? `当前版本 ${parsed.version} 低于最低支持的 ${minimumVersion(id)}` : '无法读取 CLI 版本')
    }
    connection.version = parsed.version
    connection.unverified = parsed.unverified
    if (id === 'claude' && programKey(program) === before) claudeVersion = { program: before, version: parsed.version }
    return connection
  }

  // Menu reads use an observed version or package metadata, never --version, login, or a session probe.
  async function commandConnection(bot) {
    const { runtime } = bot.selection
    const authMode = bot.selection.authMode ?? (runtime === 'minimax' ? 'oauth' : claudeModes.get(bot.id) ?? preferredMode(runtime))
    if (runtime === 'minimax') {
      const program = minimaxCli(env)
      if (!program?.version || !program.command || !['api', 'oauth'].includes(authMode)) return undefined
      const home = join(root, 'providers', 'minimax', bot.id, authMode)
      const connection = { version: program.version, authMode, home: { home } }
      return { ...connection, sessionAdapter: minimaxSessionAdapter(connection, bot.id) }
    }
    if (runtime !== 'claude') return undefined
    const program = cli(runtime, env)
    if (!program || claudeVersion?.program !== programKey(program)) return undefined
    const version = claudeVersion.version
    const api = authMode === 'api' ? await auth.read(runtime) : undefined
    if (authMode === 'api' && !api) return undefined
    const sessionAdapter = api ? runtime + ':api:' + api.revision : authMode === 'local' ? runtime + ':local' : runtime
    return { version, authMode, sessionAdapter }
  }

  function probeConnection(connection) {
    if (connection.cli !== 'cursor' || connection.authMode !== 'local') return connection
    const home = { ...connection.home, env: cursorProbeEnvironment(root, connection.home.env) }
    return { ...connection, home }
  }

  function capture(connection, args, signal, options) {
    return jobs.capture(connection.command, [...connection.prefix, ...args], probeConnection(connection).home, { signal, ...options })
  }

  function verifyLogin(connection, command) {
    const id = connection.cli
    let loggedIn = false
    if (id === 'claude') {
      try {
        const data = JSON.parse(command.output.slice(command.output.indexOf('{'), command.output.lastIndexOf('}') + 1))
        loggedIn = data.loggedIn === true && (connection.authMode === 'local' ||
          data.apiProvider === 'firstParty' && /oauth|claude\.?ai/i.test(data.authMethod ?? ''))
      } catch {}
    } else {
      loggedIn = /logged in|authenticated as|signed in/i.test(command.output)
        && !/not (?:logged|signed) in|unauthenticated/i.test(command.output)
    }
    if (command.code !== 0 || !loggedIn) {
      if (connection.authMode === 'local') throw new RuntimeFault('needs-config', '请在本机 CLI 配置凭据')
      throw new RuntimeFault('needs-login', '请先在插件的 CLI 配置中完成订阅登录')
    }
    return true
  }

  async function checkLogin(connection, signal, { fresh = false } = {}) {
    const id = connection.cli
    if (id === 'antigravity' || id === 'codex') return // Session handshake checks the native account.
    if (id === 'cursor' && connection.authMode === 'local' && Object.hasOwn(connection.home.env, 'CURSOR_API_KEY')) return
    if (id === 'cursor') {
      // Shared and remembered: the dialog, the model badges and every turn ask the same question.
      await steps.run(stepKey('login', connection), async () => verifyLogin(connection, await capture(connection, ['status'],
        undefined, { settle: loginAnswered, label: '检查 Cursor 登录状态', timeout: timeouts.login })),
      { signal, fresh, ttl: lifetimes.login })
      return
    }
    verifyLogin(connection, await capture(connection, id === 'claude' ? ['auth', 'status'] : ['status'], signal))
  }

  async function refreshApiModels(id, signal) {
    const settings = await auth.read(id)
    if (!settings) return { refreshed: false }
    const network = await systemProxy(signal)
    const result = await listApiModels(id, settings, childProxyEnvironment(env, proxyMode(), network), signal)
    signal?.throwIfAborted()
    apiCatalogs.set(id, { revision: settings.revision, models: result })
    return { refreshed: result.length > 0 }
  }

  // Cursor's model list takes several seconds, so it is shared and remembered like version and login. The shared run
  // must not belong to one caller: it gets no abort signal and finishes for whoever asks next.
  function cursorCatalog(connection, signal, fresh) {
    const probe = probeConnection(connection)
    const key = stepKey('catalog', connection)
    return { key, promise: steps.run(key, () => routes.cursor.catalog({ ...probe, signal: undefined }),
      { signal, fresh, ttl: lifetimes.catalog }) }
  }

  async function minimaxConnection({ botId, authMode = 'oauth' }, signal) {
    const program = minimaxCli(env)
    if (program?.incompatible) throw new RuntimeFault('unsupported-version', program.version
      ? `当前版本 ${program.version} 低于最低支持的 ${minimaxVersion}` : '无法读取 MiniMax Code 版本')
    if (!program?.command) throw new RuntimeFault('missing-cli', program?.missingNode ? '找不到 node.exe' : '未安装 MiniMax Code 0.8.2')
    if (jobs.available === false) throw new RuntimeFault('job-bridge-missing', '未找到插件的 Windows 进程管理器')
    if (typeof botId !== 'string' || getMember(botId)?.selection?.runtime !== 'minimax') {
      throw new RuntimeFault('member-required', '请先保存成员的 MiniMax Code 运行方式，再配置认证')
    }
    const mode = proxyMode()
    const settings = await systemProxy(signal)
    signal?.throwIfAborted()
    const home = prepareMinimaxHome(root, botId, authMode, env, mode, settings)
    const connection = { ...program, cli: 'minimax', home, authMode, signal, proxyMode: mode, unverified: program.unverified === true }
    connection.sessionAdapter = minimaxSessionAdapter(connection, botId)
    return connection
  }

  async function connectMinimax(selection, signal, wantCatalog) {
    const connection = await minimaxConnection(selection, signal)
    if (wantCatalog) {
      const key = JSON.stringify(['minimax', connection.sessionAdapter, connection.command, connection.prefix, connection.version, connection.proxyMode])
      try {
        connection.catalog = await steps.run(key, () => routes.minimax.catalog({ ...connection, signal: undefined }), { signal, ttl: 0 })
      } catch (error) {
        signal?.throwIfAborted()
        throw minimaxLoginFault(error, connection.authMode)
          ?? minimaxPathTooLongFault(error, connection.home?.home)
          ?? (error instanceof RuntimeFault ? error
            : new RuntimeFault('runtime-failed', 'MiniMax Code 未能打开成员会话'))
      }
      connection.sessionAdapter = minimaxSessionAdapter(connection, selection.botId)
    }
    return connection
  }

  async function connect(selection, signal, inspect, { fresh = false, catalog: wantCatalog = true } = {}) {
    const id = selection.runtime
    let mode = selection.authMode ?? preferredMode(id)
    let api
    const connection = await installed(id, signal, mode, { fresh })
    function traceConnection() {
      if (!inspect) return
      let endpointHost
      let authHeader
      let protocol
      if (api) {
        const endpoint = new URL(api.baseUrl)
        endpointHost = endpoint.hostname
        protocol = endpoint.protocol.slice(0, -1)
        if (endpointHost.includes(api.key)) endpointHost = undefined
        authHeader = id === 'claude' && api.authHeader === 'x-api-key' ? 'x-api-key' : 'Bearer'
      } else if (id === 'claude' && mode === 'local') {
        ({ endpointHost, authHeader, protocol } = claudeRouteMetadata(connection.home.env))
      } else if (id === 'claude') {
        endpointHost = 'api.anthropic.com'
        authHeader = 'Bearer'
      }
      connection.diagnostic = { endpointHost, authHeader, route: proxyRoute(connection.home.env, endpointHost, protocol) }
      inspect(connection)
    }
    try {
      traceConnection()
      // Cursor's login check and its model list each wait on the network for seconds. For an account that is already
      // signed in (the usual case) they run side by side; when the login check fails, the list is simply dropped.
      const early = id === 'cursor' && wantCatalog && mode === 'local'
        ? cursorCatalog({ ...connection, sessionAdapter: id + ':local' }, signal, fresh) : undefined
      early?.promise.catch(() => {})
      if (!selection.authMode && (id === 'claude' || id === 'cursor')) {
        try {
          await checkLogin(connection, signal, { fresh })
        } catch (error) {
          signal?.throwIfAborted()
          if (error.code !== 'needs-config') throw error
          mode = 'oauth'
          connection.authMode = mode
          connection.home = prepareCliHome(root, id, env, mode, connection.proxyMode, connection.proxySettings)
          traceConnection()
          if (runningLogins.has(id)) throw new RuntimeFault('needs-login', '请先完成正在进行的登录')
          await checkLogin(connection, signal, { fresh })
        }
      } else if (mode === 'api') {
        api = await auth.read(id)
        if (!api) throw new RuntimeFault('needs-config', '请先保存自定义 Base URL 和 API Key')
        Object.assign(connection.home.env, apiEnvironment(id, api))
        connection.apiModel = api.model
        connection.redaction = redactApiOutput(api.key)
        connection.sessionAdapter = id + ':api:' + api.revision
        traceConnection()
      } else {
        if (mode === 'oauth' && runningLogins.has(id)) throw new RuntimeFault('needs-login', '请先完成正在进行的登录')
        await checkLogin(connection, signal, { fresh })
      }
      if (mode === 'local' && id !== 'antigravity') connection.sessionAdapter = id + ':local'
      if (id === 'claude' && !selection.authMode && selection.botId) claudeModes.set(selection.botId, mode)
      if (!wantCatalog) {
        signal?.throwIfAborted()
        return connection
      }
      const catalog = id === 'cursor'
        ? await (early?.key === stepKey('catalog', connection) ? early.promise : cursorCatalog(connection, signal, fresh).promise)
        : await routes[id].catalog(probeConnection(connection))
      connection.catalog = { ...catalog, models: [...catalog.models] }
      const discovered = api && apiCatalogs.get(id)
      if (discovered && discovered.revision === api.revision) {
        const native = new Set(connection.catalog.models.map(row => row.id))
        for (const row of discovered.models) {
          if (native.has(row.id)) continue
          connection.catalog.models.push(cliCapabilities(id).customModel ? row : { ...row, available: false })
        }
      }
      if (connection.apiModel && !connection.catalog.models.some(model => model.id === connection.apiModel)) {
        connection.catalog.models = [...connection.catalog.models, modelRow(connection.apiModel, connection.apiModel)]
      }
      if (connection.apiModel) connection.catalog.defaultModel = connection.apiModel
      signal?.throwIfAborted()
      return connection
    } catch (error) {
      signal?.throwIfAborted()
      const fault = providerFault(error)
      if (mode === 'api' && fault.code === 'needs-login') {
        const refused = new RuntimeFault('api-credentials-rejected', '服务拒绝了自定义 API 凭据')
        refused.authMode = mode
        throw refused
      }
      fault.authMode = mode
      throw fault
    }
  }

  async function check(selection, signal, { allowCatalog = false, inspect, fresh = false, catalog = true, preview = false } = {}) {
    signal?.throwIfAborted()
    if (selection.runtime === 'dsh-chat' || selection.runtime === 'dsh-agent') {
      if (!catalog) return dsh.commandConnection?.(selection, signal)
      if (!allowCatalog) {
        if (!selection.provider && !selection.model && (await dsh.catalog()).length === 0) {
          throw new RuntimeFault('needs-login', '请先在 DSH 配置模型来源')
        }
        return { poolModel: await dsh.check(selection), ...await dsh.preparePreset?.(selection, signal) }
      }
      return undefined
    }
    const id = selection.runtime
    if (!cliIds.includes(id)) throw new RuntimeFault('runtime-unsupported', '未知运行方式')
    const capabilities = cliCapabilities(id)
    if (selection.mode === 'chat' && !capabilities.chat) {
      throw new RuntimeFault('configuration-unsupported', '该 CLI 未提供禁用所有工具的会话模式')
    }
    if (selection.permission === 'read-only' && !capabilities.readOnly) {
      throw new RuntimeFault('configuration-unsupported', '此 ACP 版本无法保证只读执行')
    }
    if (selection.authMode && !capabilities.auth.includes(selection.authMode)) {
      throw new RuntimeFault('configuration-unsupported', '该 CLI 不支持此认证方式')
    }
    if (id === 'pi') {
      const preflight = !preview && !allowCatalog
      if (preflight && !capabilities.permissions[selection.permission]?.supported) {
        throw new RuntimeFault('configuration-unsupported', 'Pi 只支持完全权限与只读（没有沙箱或逐次审批）')
      }
      const connection = await connectPi(selection, signal, { preflight })
      inspect?.(connection)
      return connection
    }
    if (id === 'minimax') {
      if (!preview && !allowCatalog && !capabilities.permissions[selection.permission]?.supported) {
        throw new RuntimeFault('configuration-unsupported', 'MiniMax 0.8.2 原生不支持此权限档位')
      }
      const connection = await connectMinimax(selection, signal, catalog)
      if (connection.catalog) resolveModel(selection, connection.catalog.models, connection.catalog.defaultModel, false)
      inspect?.(connection)
      return connection
    }
    const connection = await connect(selection, signal, inspect, { fresh, catalog })
    if (connection.catalog) resolveModel(selection, connection.catalog.models, connection.catalog.defaultModel, capabilities.customModel)
    return connection
  }

  function observeFault(selection, fault) {
    if (!selection || !knownStates.has(fault.code)) return
    observed.set(statusKey(selection), { fault, expiresAt: Date.now() + 60_000 })
  }

  async function status(selection, signal, { fresh = false } = {}) {
    try {
      // Nothing is chosen yet (a new member is being recruited): installed and logged in is the answer, and the
      // slow model list is reported separately by models() so the dialog can show the first part right away.
      const quick = selection.runtime === 'cursor' && !selection.model && !selection.effort && !selection.customModel
      const connection = await check(selection, signal, { fresh, catalog: !quick, preview: true })
      const previous = observed.get(statusKey(selection))
      if (previous && previous.expiresAt > Date.now() && previous.fault.code === 'rate-limited') {
        return statusFor(selection.runtime, 'rate-limited', connection?.version, previous.fault, connection?.authMode, connection?.unverified)
      }
      return readyStatus(selection, connection)
    } catch (error) {
      signal?.throwIfAborted()
      const fault = providerFault(error)
      observeFault(selection, fault)
      return statusFor(selection.runtime, knownStates.has(fault.code) ? fault.code : 'unavailable', undefined, fault, fault.authMode ?? selection.authMode)
    }
  }

  function readyStatus(selection, connection, actualModel) {
    const status = statusFor(selection.runtime, 'ready', connection?.version, undefined, connection?.authMode, connection?.unverified)
    if (!connection?.catalog) return status
    const model = (actualModel ?? modelName(selection, connection.catalog))
    const safeModel = isCliModelId(model) && (!connection.redaction || connection.redaction.replace(model) === model) ? model : undefined
    const label = modelDisplayName(selection, connection.catalog, actualModel)
    const safeLabel = typeof label === 'string' && label.trim() && (!connection.redaction || connection.redaction.replace(label) === label)
      ? label.trim() : undefined
    return { ...status, ...(safeModel ? { model: safeModel } : {}), ...(safeLabel ? { modelLabel: safeLabel } : {}) }
  }

  async function models(runtime, provider, signal, authMode, { fresh = false, botId, model } = {}) {
    try {
      if (!cliIds.includes(runtime)) {
        const providers = await dsh.catalog(provider, true)
        return { runtime, state: providers.length ? 'ready' : 'needs-login', providers,
          ...(runtime === 'dsh-agent' ? { agentPresets: await dsh.presetCatalog?.(signal) ?? [] } : {}) }
      }
      const connection = await check({ runtime, authMode, ...(runtime === 'minimax' ? { botId } : {}),
        ...(runtime === 'pi' && model ? { model } : {}) }, signal, { allowCatalog: true, fresh })
      return {
        runtime, state: 'ready', authMode: connection.authMode,
        providers: [{ id: runtime, label: runtime, models: connection.catalog.models }],
        ...(connection.catalog.defaultModel ? { defaultModel: connection.catalog.defaultModel } : {}),
        ...(connection.catalog.defaultModelName ? { defaultModelName: connection.catalog.defaultModelName } : {})
      }
    } catch (error) {
      signal?.throwIfAborted()
      const fault = providerFault(error)
      return { ...statusFor(runtime, knownStates.has(fault.code) ? fault.code : 'unavailable',
        undefined, fault, fault.authMode ?? authMode), providers: [] }
    }
  }

  async function minimaxSetup(selection, signal) {
    const connection = await minimaxConnection(selection, signal)
    return { command: minimaxTerminalCommand(connection) }
  }

  async function login(runtime) {
    if (runtime === 'pi') throw new RuntimeFault('configuration-unsupported', '请直接在 Pi 中配置模型')
    if (runtime === 'minimax') throw new RuntimeFault('configuration-unsupported', '请在成员设置中打开 MiniMax Code 终端指引')
    const existing = runningLogins.get(runtime)
    if (existing) return { flowId: existing, state: 'waiting' }
    const connection = await installed(runtime, undefined, runtime === 'antigravity' ? 'local' : 'oauth')
    const other = runningLogins.get(runtime)
    if (other) return { flowId: other, state: 'waiting' }
    const flowId = randomUUID()
    const flow = { runtime, flowId, state: 'waiting' }
    const args = runtime === 'antigravity' ? [...connection.home.acpArgs, '--login'] : connection.login
    const job = jobs.spawn(connection.command, [...connection.prefix, ...args], connection.home)
    for (const stream of [job.child.stdout, job.child.stderr]) stream.resume()
    flows.set(flowId, flow)
    runningLogins.set(runtime, flowId)
    const expiration = setTimeout(() => { void job.stop().catch(() => {}) }, 600_000)
    expiration.unref()
    void job.exited.then(({ code }) => {
      flow.state = code === 0 ? 'done' : 'failed'
      if (code === 0) {
        for (const key of observed.keys()) if (key.startsWith(runtime + '/')) observed.delete(key)
        steps.invalidate(runtime + '\u0001')
      }
    }, () => { flow.state = 'failed' }).finally(() => {
      clearTimeout(expiration)
      runningLogins.delete(runtime)
      if (flows.size > 32) {
        const oldest = [...flows.values()].find(entry => entry.state !== 'waiting')
        if (oldest) flows.delete(oldest.flowId)
      }
    }).catch(() => { flow.state = 'failed' })
    return { flowId, state: 'waiting' }
  }

  async function testConnection(selection, signal) {
    if (selection.runtime === 'minimax' || selection.runtime === 'pi') return status(selection, signal, { fresh: true })
    const limit = AbortSignal.any([signal, AbortSignal.timeout(selection.runtime === 'cursor' ? timeouts.test : 30_000)].filter(Boolean))
    let connection
    const terminate = new Set()
    let responded = false
    let actualModel
    try {
      if (selection.authMode === 'api') await refreshApiModels(selection.runtime, signal)
      await check(selection, limit, { inspect: value => { connection = value } })
      await routes[selection.runtime].run(connection, {
        selection, signal: limit, cwd: connection.home.home, terminate,
        isReadOnly: selection.permission !== 'ask', ephemeral: true,
        text(delta) { if (delta.trim()) responded = true },
        model(id) { actualModel = id },
        tool() {}, ask: async () => false, saveSession() {}
      }, 'Reply with OK. Use plain text and do not invoke tools.')
      if (!responded) throw new RuntimeFault('connection-failed', '连接测试未收到文字回复')
      return readyStatus(selection, connection, actualModel)
    } catch (error) {
      const fault = limit.aborted && !signal?.aborted
        ? new RuntimeFault('connection-timeout', '连接测试超时，请检查网络和代理设置') : providerFault(error)
      if (!signal?.aborted) await withinDiagnostics(protect(report, 'test-connection', () =>
        onFailure({ scope: 'test-connection', selection, connection, model: actualModel, fault }))())
      throw fault
    } finally {
      await Promise.allSettled(Array.from(terminate, stop => Promise.resolve().then(stop)))
    }
  }

  return {
    check, status, models, inventory, login, minimaxSetup, observeFault, testConnection, refreshApiModels, commandConnection,
    describeApi: auth.describe, saveApi: auth.save,
    loginStatus(id) { return flows.get(id) },
    adapters: Object.fromEntries(cliIds.map(id => [id, (turn, text) => routes[id].run(turn.connection, turn, text)]))
  }
}
