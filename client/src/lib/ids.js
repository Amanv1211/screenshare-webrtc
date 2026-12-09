// Room links are `<roomId>.<expiresAt>.<signature>`, signed by the server
// (see server/rooms/room-links.js). The browser can't check the signature,
// only the shape and the expiry, to give a clear message early; the server
// decides who gets in.
export const ROOM_LINK_RE = /^([A-Za-z0-9_-]{22})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/
export const PEER_ID_RE = /^[a-f0-9]{6}$/

/** @returns {{ roomId: string, shortId: string, expiresAt: number } | null} */
export function parseRoomLink(link) {
  const match = typeof link === 'string' && ROOM_LINK_RE.exec(link)
  if (!match) return null
  return { roomId: match[1], shortId: match[1].slice(0, 6), expiresAt: Number(match[2]) * 1000 }
}

export const isRoomLinkExpired = (room, now = Date.now()) => room.expiresAt <= now

/**
 * Accept what people paste: a full room URL or just the link part.
 * @returns {string | null} the room link, if it has the right shape
 */
export function roomLinkFromInput(input) {
  const text = input.trim()
  let link = text
  try {
    link = new URL(text).searchParams.get('session_id') ?? ''
  } catch { /* not a URL: maybe the bare link */ }
  return parseRoomLink(link) ? link : null
}

export const isPeerId = (id) => typeof id === 'string' && PEER_ID_RE.test(id)
