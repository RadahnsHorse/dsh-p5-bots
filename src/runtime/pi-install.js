import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path'
import { compareVersions, versionTuple } from './homes.js'
import { RuntimeFault } from './errors.js'

export const piMinimum = '1.8.0'
const packageName = '@earendil-works/pi-coding-agent'
const entryName = 'dist/bundle/cli.js'
const minimumNode = [22, 19, 0]
const absolute = value => typeof value === 'string' && isAbsolute(value)
const pathEntries = env => (env.Path ?? env.PATH ?? '').split(delimiter).map(path => path.replace(/^"(.*)"$/, '$1')).filter(absolute)

function file(path) {
  try {
    const actual = realpathSync(path)
    if (statSync(actual).isFile()) return actual
  } catch {}
}

export function findPi(env) {
  const paths = pathEntries(env)
  const prefixes = [env.APPDATA, absolute(env.USERPROFILE) && join(env.USERPROFILE, 'AppData', 'Roaming')]
    .filter(absolute).map(path => join(path, 'npm'))
  for (const prefix of new Set([...prefixes, ...paths])) {
    try {
      const root = realpathSync(join(prefix, 'node_modules', packageName))
      const info = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      if (info.name !== packageName || info.bin?.pi?.replace(/^\.\//, '') !== entryName) continue
      const entry = file(join(root, entryName))
      if (!entry || relative(root, entry) !== join(...entryName.split('/'))) continue
      const parsed = versionTuple(info.version)
      const comparison = parsed ? compareVersions(parsed.tuple, [1, 8, 0]) : -1
      if (comparison < 0) throw new RuntimeFault('unsupported-version', parsed
        ? `Pi ${info.version} 低于最低支持的 ${piMinimum}` : '无法读取 Pi 版本')
      const nodes = [...paths.map(path => join(path, 'node.exe')),
        ...[env.ProgramFiles, env['ProgramFiles(x86)']].filter(absolute).map(path => join(path, 'nodejs', 'node.exe')), process.execPath]
      return { prefix: [entry], version: info.version, unverified: comparison > 0 || parsed.prerelease,
        nodes: [...new Set(nodes.map(file).filter(path => path && basename(path).toLowerCase() === 'node.exe'))] }
    } catch (error) {
      if (error instanceof RuntimeFault) throw error
    }
  }
  throw new RuntimeFault('missing-cli', '未安装 Pi；请先在本机安装并配置 Pi')
}

export async function piProgram(env, capture, signal, discover = findPi) {
  const installed = discover(env)
  let command
  for (const node of installed.nodes) {
    const result = await capture(node, ['--version'], signal)
    const version = versionTuple(result.output.trim().replace(/^v/, ''))
    if (result.code === 0 && version && compareVersions(version.tuple, minimumNode) >= 0) {
      command = node
      break
    }
  }
  if (!command) throw new RuntimeFault('missing-cli', 'Pi 需要 Node.js 22.19.0 或更新版本')
  const standard = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(absolute).map(path => join(path, 'Git'))
  const at = root => file(join(root, 'bin', 'bash.exe')) && file(join(root, 'usr', 'bin', 'sh.exe'))
  let gitBash = standard.map(root => at(root) && join(root, 'bin', 'bash.exe')).find(Boolean)
  if (!gitBash) {
    const git = pathEntries(env).map(path => file(join(path, 'git.exe'))).find(Boolean)
    if (git) {
      const direct = dirname(dirname(git))
      if (at(direct)) gitBash = join(direct, 'bin', 'bash.exe')
      else {
        const result = await capture(git, ['var', 'GIT_SHELL_PATH'], signal)
        const shell = result.output.trim()
        const root = dirname(dirname(dirname(shell)))
        if (result.code === 0 && absolute(shell) && /[\\/]usr[\\/]bin[\\/]sh\.exe$/i.test(shell) && at(root)) {
          gitBash = join(root, 'bin', 'bash.exe')
        }
      }
    }
  }
  if (!gitBash) throw new RuntimeFault('missing-cli', '找不到 Git Bash；请安装 Git for Windows')
  const { prefix, version, unverified } = installed
  return { command, prefix, version, unverified, gitBash }
}
