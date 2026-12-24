export const jokerName = 'Joker'

export const taskActorName = actor => actor.kind === 'owner' ? jokerName : actor.name
