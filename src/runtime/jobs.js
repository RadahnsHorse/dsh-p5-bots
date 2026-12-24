import { spawn, execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { RuntimeFault, stepTimeout } from './errors.js'

const execute = promisify(execFile)
const isMarker = value => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)

export function createJobManager({ executable, journal }) {
  const jobs = new Set()
  let closing = false
  const available = process.platform === 'win32' && isAbsolute(executable ?? '') && existsSync(executable)

  function requireBridge() {
    if (!available) throw new RuntimeFault('job-bridge-missing', '未找到插件的 Windows 进程管理器')
  }

  function managed(command, args, { cwd, env }) {
    requireBridge()
    if (closing) throw new RuntimeFault('runtime-shutdown', '宿主正在退出')
    if (!isAbsolute(command)) throw new RuntimeFault('cli-invalid', 'CLI 路径必须是绝对路径')
    const marker = randomUUID()
    journal.addJob(marker)
    const child = spawn(executable, ['--owned', marker, String(process.pid), command, ...args], {
      cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    })
    child.stdin.on('error', () => {})
    const owned = {
      child,
      stop() {
        if (child.exitCode === null && child.signalCode === null) {
          child.stdin.end()
          child.kill()
        }
        return owned.exited
      }
    }
    // Keep a transport spawn error private. A close means the kernel already released the Job handle.
    child.on('error', () => {})
    owned.exited = new Promise((resolve, reject) => child.once('close', (code, signal) => {
      jobs.delete(owned)
      try {
        journal.forgetJob(marker)
        resolve({ code, signal })
      } catch (error) { reject(error) }
    }))
    void owned.exited.catch(() => {})
    jobs.add(owned)
    return owned
  }

  return {
    available,
    async reap(signal) {
      if (!available) return
      for (const marker of journal.staleJobs()) {
        signal?.throwIfAborted()
        if (!isMarker(marker)) continue
        // The UUID comes from this plugin database. Kernel Jobs avoid stale PID reuse.
        await execute(executable, ['--reap', marker], { windowsHide: true, timeout: 5000, signal })
        journal.forgetJob(marker)
      }
    },
    spawn(command, args, options, terminators) {
      const owned = managed(command, args, options)
      if (terminators) terminators.add(() => owned.stop())
      return owned
    },
    // `settle(output)` lets a caller finish as soon as the answer is complete. Some CLIs print their answer,
    // call process.exit() and then sit in teardown for up to ~17 s waiting on a blocked DNS lookup; the
    // answer is already final, so the process is stopped instead of waited for. `label` names the step in a timeout.
    async capture(command, args, options, { signal, timeout = 12_000, settle, label, stdoutOnly = false, maxOutput = 60_000 } = {}) {
      signal?.throwIfAborted()
      const owned = managed(command, args, options)
      let output = ''
      let timedOut = false
      let settled = false
      let grace
      let settleFailure
      const stop = () => { void owned.stop().catch(() => {}) }
      if (stdoutOnly) owned.child.stderr.resume()
      for (const pipe of stdoutOnly ? [owned.child.stdout] : [owned.child.stdout, owned.child.stderr]) {
        pipe.setEncoding('utf8').on('data', chunk => {
          output = (output + chunk).slice(-maxOutput)
          if (settle && !settled && !settleFailure) {
            try {
              if (settle(output)) {
                settled = true
                grace = setTimeout(stop, 100)
              }
            } catch (error) {
              settleFailure = error
              stop()
            }
          }
        })
      }
      signal?.addEventListener('abort', stop, { once: true })
      const timer = setTimeout(() => {
        timedOut = true
        stop()
      }, timeout)
      try {
        const { code } = await owned.exited
        signal?.throwIfAborted()
        if (settleFailure) throw settleFailure
        if (timedOut && !settled) throw label ? stepTimeout(label, timeout) : new RuntimeFault('cli-timeout', 'CLI 预检超时')
        return { code: settled ? 0 : code, output, settled }
      } finally {
        clearTimeout(timer)
        clearTimeout(grace)
        signal?.removeEventListener('abort', stop)
      }
    },
    async close() {
      closing = true
      await Promise.all([...jobs].map(job => job.stop()))
    }
  }
}
