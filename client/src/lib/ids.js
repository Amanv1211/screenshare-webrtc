export const ROOM_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
export const PEER_ID_RE = /^[a-f0-9]{6}$/

export const isRoomId = (id) => typeof id === 'string' && ROOM_ID_RE.test(id)
export const isPeerId = (id) => typeof id === 'string' && PEER_ID_RE.test(id)
