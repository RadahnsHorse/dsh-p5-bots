import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'

export const rosterUnit = { name: 'dsh_p5_bots_roster', version: 1 }

const crew = [
  ['Queen', '策划 · 拆解方案与验收', 'portrait-17'],
  ['Oracle', '黑客 · 数据层与代码', 'portrait-00'],
  ['Fox', '画师 · 界面与动效', 'portrait-16'],
  ['Skull', '突击手 · 回归测试', 'portrait-14'],
  ['Crow', '侦探 · 审查与排雷', 'portrait-19'],
  ['Mona', '领航员 · 统筹与催进', 'portrait-13']
]

export async function seedStarterCrew(dshHome, files, signal) {
  const storage = join(await realpath(dshHome), 'storages')
  const roster = join(storage, rosterUnit.name + '.json')
  try {
    await lstat(roster)
    return // An empty roster is still an existing roster.
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  signal.throwIfAborted()
  await mkdir(storage, { recursive: true, mode: 0o700 })
  if (relative(storage, await realpath(storage))) throw new Error('Invalid roster storage directory')
  const bots = {}
  for (const [name, role, portrait] of crew) {
    signal.throwIfAborted()
    const soul = await readFile(new URL('./starter-crew-data/' + name.toLowerCase() + '.md', import.meta.url))
    let id
    do { id = randomUUID() }
    while (!await files.createProfile(id, soul))
    bots[id] = {
      id, name, role, paused: false, permission: 'ask',
      selection: { runtime: 'dsh-agent', agentPreset: 'standard' },
      avatar: { kind: 'portrait', id: portrait }
    }
  }

  // The host uses the single-JSON layout. Publish all six records at once,
  // without replacing a roster that appeared while we prepared the profiles.
  const temp = join(storage, '.' + randomUUID() + '.tmp')
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(JSON.stringify({ unit: rosterUnit, global: null, tables: { bots } }, null, 2) + '\n')
      await file.sync()
    } finally {
      await file.close()
    }
    signal.throwIfAborted()
    await link(temp, roster).catch(error => { if (error.code !== 'EEXIST') throw error })
  } finally {
    await rm(temp, { force: true })
  }
}
