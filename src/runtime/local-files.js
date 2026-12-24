/**
 * Safe local-file reveal / open for chat path links.
 * Prefer the host sessionController when it accepts the path; otherwise use
 * argv-only explorer opens (never a shell command string).
 * Reveal/open failures return JSON errors and are logged; they never throw to the host.
 */

import { spawn } from 'node:child_process'
import { access, constants, lstat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isExecutablePath, normalizeLocalPathCandidate } from './file-path.js'
import { silent } from './host-guard.js'
import { registerFetch } from './transport.js'

const MAX_PATH = 4096

function explorerTarget(windowsPath) {
  const href = pathToFileURL(windowsPath).href
  return href
    .replace(/(?:%[89A-F][0-9A-F])+/gi, escaped => decodeURIComponent(escaped))
    .replaceAll(',', '%2C')
    .replaceAll('=', '%3D')
}

function runArgv(command, args, { visible = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      windowsHide: !visible,
      detached: true,
      stdio: 'ignore',
      shell: false
    })
    child.on('error', reject)
    child.unref()
    // Explorer often exits 1 after handing off to an existing desktop process.
    child.on('exit', (code) => {
      if (code === 0 || code === 1 || code == null) resolvePromise()
      else reject(new Error(`${command} exited ${code}`))
    })
  })
}

export function assertSafeAbsolutePath(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_PATH) {
    const error = new Error('路径无效')
    error.status = 400
    error.code = 'invalid-path'
    throw error
  }
  if (raw.includes('\0') || /[\r\n]/.test(raw)) {
    const error = new Error('路径无效')
    error.status = 400
    error.code = 'invalid-path'
    throw error
  }
  const normalized = normalizeLocalPathCandidate(raw) ?? raw.trim().replace(/\//g, '\\')
  const absolute = resolve(normalized)
  if (!isAbsolute(absolute) || (!/^[A-Za-z]:[\\/]/.test(absolute) && !absolute.startsWith('\\\\'))) {
    const error = new Error('只支持本机绝对路径')
    error.status = 400
    error.code = 'invalid-path'
    throw error
  }
  return absolute
}

export async function inspectLocalPath(raw) {
  const path = assertSafeAbsolutePath(raw)
  try {
    await access(path, constants.F_OK)
    const info = await lstat(path)
    return {
      path,
      exists: true,
      isDirectory: info.isDirectory(),
      canOpen: !info.isDirectory() && !isExecutablePath(path)
    }
  } catch {
    return { path, exists: false, isDirectory: false, canOpen: false }
  }
}

async function tryHostOpen(sessionController, path, action, signal) {
  if (!sessionController?.openWorkspacePath) return false
  try {
    const request = action === 'reveal' ? { path, action: 'reveal' } : { path }
    await sessionController.openWorkspacePath(request, signal ?? AbortSignal.timeout(8_000))
    return true
  } catch {
    return false
  }
}

export async function revealLocalPath(raw, { sessionController, signal } = {}) {
  const info = await inspectLocalPath(raw)
  if (!info.exists) {
    const error = new Error('文件不存在')
    error.status = 404
    error.code = 'missing-path'
    throw error
  }
  if (await tryHostOpen(sessionController, info.path, 'reveal', signal)) {
    return { ok: true, via: 'host', path: info.path }
  }
  if (info.isDirectory) {
    await runArgv('explorer.exe', [info.path], { visible: true })
  } else {
    await runArgv('explorer.exe', ['/select,' + explorerTarget(info.path)], { visible: true })
  }
  return { ok: true, via: 'explorer', path: info.path }
}

export async function openLocalPath(raw, { sessionController, signal } = {}) {
  const info = await inspectLocalPath(raw)
  if (!info.exists) {
    const error = new Error('文件不存在')
    error.status = 404
    error.code = 'missing-path'
    throw error
  }
  if (info.isDirectory) {
    return revealLocalPath(info.path, { sessionController, signal })
  }
  if (!info.canOpen) {
    const error = new Error('可执行文件只能在文件夹中显示')
    error.status = 403
    error.code = 'executable-blocked'
    throw error
  }
  if (await tryHostOpen(sessionController, info.path, 'open', signal)) {
    return { ok: true, via: 'host', path: info.path }
  }
  await runArgv('explorer.exe', [explorerTarget(info.path)], { visible: true })
  return { ok: true, via: 'explorer', path: info.path }
}

function respondError(report, area, error, fallbackCode, fallbackMessage, fallbackStatus) {
  try { report(area, error) } catch { /* Logger failure must not reach the host. */ }
  const code = error?.code || fallbackCode
  const message = error?.message || fallbackMessage
  const status = error?.status || fallbackStatus
  return Response.json({ error: { code, message } }, { status })
}

export function registerLocalFileRoutes(ctx, report = silent) {
  const jsonError = (code, message, status) => Response.json({ error: { code, message } }, { status })
  const route = (path, method, handler) => registerFetch(ctx, '/api/p5-bots/files' + path, method, handler, report)

  route('/stat', 'POST', async (_request, body) => {
    if (typeof body?.path !== 'string') return jsonError('invalid-path', '路径无效', 400)
    return Response.json(await inspectLocalPath(body.path))
  })
  route('/reveal', 'POST', async (request, body) => {
    if (typeof body?.path !== 'string') return jsonError('invalid-path', '路径无效', 400)
    try {
      return Response.json(await revealLocalPath(body.path, {
        sessionController: ctx.sessionController,
        signal: request.signal
      }))
    } catch (error) {
      return respondError(report, 'files/reveal', error, 'reveal-failed', '无法在文件夹中显示', 500)
    }
  })
  route('/open', 'POST', async (request, body) => {
    if (typeof body?.path !== 'string') return jsonError('invalid-path', '路径无效', 400)
    try {
      return Response.json(await openLocalPath(body.path, {
        sessionController: ctx.sessionController,
        signal: request.signal
      }))
    } catch (error) {
      return respondError(report, 'files/open', error, 'open-failed', '无法打开文件', 500)
    }
  })
}
