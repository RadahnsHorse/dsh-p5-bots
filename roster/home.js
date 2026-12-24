import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { botId, parse, RosterError } from './contracts.js'

const missing = error => error.code === 'ENOENT'
const forbidden = () => new RosterError(409, '成员档案路径无效')

async function inspect(path) {
  return lstat(path).catch(error => {
    if (!missing(error)) throw error
  })
}

async function ownedDirectory(parent, name, create) {
  const path = join(parent, name)
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  const stat = await inspect(path)
  if (!stat) return undefined
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, await realpath(path))) throw forbidden()
  return path
}

function checkFile(stat) {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw forbidden()
}

export function botHomes(dshHome) {
  async function directory(id, create) {
    parse(botId, id, '成员 ID 无效')
    let path = await realpath(dshHome)
    for (const segment of ['storages', 'dsh-p5-bots', 'homes', id]) {
      path = await ownedDirectory(path, segment, create)
      if (!path) return undefined
    }
    return path
  }

  return {
    async createProfile(id, soul) {
      parse(botId, id, '成员 ID 无效')
      let parent = await realpath(dshHome)
      for (const segment of ['storages', 'dsh-p5-bots', 'homes']) parent = await ownedDirectory(parent, segment, true)
      const home = join(parent, id)
      try {
        await mkdir(home, { mode: 0o700 })
      } catch (error) {
        if (error.code === 'EEXIST') return false
        throw error
      }
      for (const [name, text] of [['SOUL.md', soul], ['MEMORY.md', '']]) {
        const file = await open(join(home, name), 'wx', 0o600)
        try {
          await file.writeFile(text)
          await file.sync()
        } finally {
          await file.close()
        }
      }
      return true
    },
    async read(id, name, limit) {
      const home = await directory(id, false)
      if (!home) return undefined
      const path = join(home, name)
      const stat = await inspect(path)
      if (!stat) return undefined
      checkFile(stat)
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const actual = await file.stat()
        checkFile(actual)
        if (actual.dev !== stat.dev || actual.ino !== stat.ino || relative(path, await realpath(path))) throw forbidden()
        const buffer = Buffer.alloc(Math.min(actual.size, limit) + 1)
        let offset = 0
        while (offset < buffer.length) {
          const { bytesRead } = await file.read(buffer, offset, buffer.length - offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        if (actual.size > limit || offset > limit) throw new RosterError(413, '成员档案超过大小限制')
        return buffer.subarray(0, offset)
      } finally {
        await file.close()
      }
    },
    async write(id, name, data) {
      const home = await directory(id, true)
      const path = join(home, name)
      const prior = await inspect(path)
      if (prior) checkFile(prior)
      const temp = join(home, '.' + randomUUID() + '.tmp')
      const file = await open(temp, 'wx', 0o600)
      try {
        try {
          await file.writeFile(data)
          await file.sync()
        } finally {
          await file.close()
        }
        await rename(temp, path)
      } finally {
        await rm(temp, { force: true })
      }
    }
  }
}
