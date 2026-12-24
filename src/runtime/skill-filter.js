export function blockedSkillName(name) {
  return typeof name === 'string' && /^(?:orca(?:-.*)?|orchestration|linear-tickets)$/i.test(name.trim().replace(/^[/$]/, ''))
}

export function blockedSkillPath(path) {
  return path.split(/[\\/]/).some(part => blockedSkillName(part.replace(/\.md$/i, '')))
}
