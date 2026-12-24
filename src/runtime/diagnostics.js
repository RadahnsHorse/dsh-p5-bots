import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { authModes, cliLabels, isCliModelId } from './capabilities.js'
import { safeDetail } from './errors.js'
import { modelName } from './models.js'
import { protect, silent } from './host-guard.js'

export function reportFailures(root, journal, logger, report = silent) {
  const path = join(root, 'runtime-errors.ndjson')
  return protect(report, 'diagnostics/failure', async ({ scope, selection, connection, model, fault, operationId }) => {
    if (!selection || !Object.hasOwn(cliLabels, selection.runtime)) return
    const metadata = connection?.diagnostic ?? {}
    const authMode = connection?.authMode ?? selection.authMode
    const safe = value => connection?.redaction?.replace(value) ?? value
    const name = safe(model ?? (connection?.catalog && modelName(selection, connection.catalog)) ?? selection.model)
    const endpoint = safe(metadata.endpointHost)
    const record = selection.runtime === 'minimax' ? {
      time: new Date().toISOString(), scope: scope === 'turn' ? 'turn' : 'preflight', runtime: 'minimax',
      code: ['needs-login', 'needs-config', 'login-expired', 'permission-unconfirmed', 'unsupported-version',
        'wire-unsupported', 'cli-timeout', 'connection-failed', 'credentials-rejected', 'rate-limited',
        'model-rejected', 'turn-incomplete', 'session-recovery-unsupported'].includes(fault.code) ? fault.code : 'runtime-failed',
      summary: 'MiniMax Code 运行未完成'
    } : selection.runtime === 'pi' ? {
      time: new Date().toISOString(), scope: scope === 'turn' ? 'turn' : 'preflight', runtime: 'pi',
      code: ['needs-config', 'missing-cli', 'unsupported-version', 'configuration-unsupported', 'job-bridge-missing',
        'cli-timeout', 'pi-protocol', 'pi-command-rejected', 'pi-session-invalid', 'model-rejected',
        'model-unavailable', 'effort-unavailable', 'turn-incomplete'].includes(fault.code) ? fault.code : 'runtime-failed',
      summary: 'Pi 运行未完成'
    } : {
      time: new Date().toISOString(), scope, runtime: selection.runtime,
      ...(operationId ? { operationId } : {}),
      authMode: authModes.includes(authMode) ? authMode : '未知',
      model: isCliModelId(name) ? name : '未知',
      endpointHost: typeof endpoint === 'string' && /^[a-z0-9.\-:[\]]{1,255}$/i.test(endpoint) ? endpoint : '未知',
      authHeader: ['Bearer', 'x-api-key'].includes(metadata.authHeader) ? metadata.authHeader : '未知',
      route: ['代理', '直连'].includes(metadata.route) ? metadata.route : '未知',
      code: /^[a-z][a-z-]{1,48}$/u.test(fault.code) ? fault.code : 'runtime-failed',
      summary: safeDetail(safe(fault.message))
    }
    const line = JSON.stringify(record)
    try { journal.retainFailure(record) }
    catch (error) { report('diagnostics/failure-sqlite', error) }
    try { await appendFile(path, line + '\n', 'utf8') }
    catch (error) { report('diagnostics/failure-file', error) }
    logger?.warn?.('怪盗团运行故障 %s', line)
  })
}

export function reportAutoApprovals(root, logger, report = silent) {
  const path = join(root, 'runtime-approvals.ndjson')
  return protect(report, 'diagnostics/audit', async record => {
    const line = JSON.stringify({
      time: record.time ?? new Date().toISOString(),
      id: record.id,
      turnId: record.turnId,
      botId: record.botId,
      runtime: record.runtime,
      permission: record.permission,
      autoReason: record.autoReason,
      tool: record.tool,
      detail: record.detail,
      state: record.state
    })
    try { await appendFile(path, line + '\n', 'utf8') }
    catch (error) { report('diagnostics/audit-file', error) }
    logger?.info?.('怪盗团自动允许 %s', line)
  })
}
