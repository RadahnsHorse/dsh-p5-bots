const { createInterface } = require('node:readline')
const { randomUUID } = require('node:crypto')

async function forward(data) {
  const url = new URL(process.env.P5_BOTS_TASK_ENDPOINT)
  const token = process.env.P5_BOTS_TASK_TOKEN ?? ''
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp' ||
      url.username || url.password || url.search || url.hash || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error('Task tool is only available during its assigned turn')
  }
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    body: JSON.stringify(data)
  })
  if (response.status === 202) return
  if (!response.ok) throw new Error('Task authorization is unavailable or expired')
  return response.json()
}

async function run() {
  if (process.argv[2] === 'mcp') {
    for await (const line of createInterface({ input: process.stdin })) {
      if (!line.trim()) continue
      const message = JSON.parse(line)
      try {
        const result = await forward(message)
        if (result) process.stdout.write(JSON.stringify(result) + '\n')
      } catch {
        if (message.id !== undefined) process.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Task authorization is unavailable' }
        }) + '\n')
      }
    }
    return
  }

  let input = ''
  for await (const chunk of process.stdin) {
    input += chunk
    if (input.length > 64 * 1024) throw new Error('Task request too large')
  }
  const reply = await forward({
    jsonrpc: '2.0', id: randomUUID(), method: 'tools/call',
    params: { name: 'manage_tasks', arguments: JSON.parse(input) }
  })
  if (reply?.error) throw new Error(reply.error.message)
  process.stdout.write((reply?.result?.content?.[0]?.text ?? '') + '\n')
  if (reply?.result?.isError) process.exitCode = 1
}

run().catch(() => {
  process.stderr.write('任务工具请求失败，请在当前作战群回合中使用有效 JSON。\n')
  process.exitCode = 1
})
