import { parseRoomLink } from './ids'
import { appPath } from './paths'

export const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }]

async function getJson(path) {
  const url = appPath(path)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} responded ${res.status}`)
  return res.json()
}

/** LAN address of the server, for share links that work on other devices. */
export const fetchServerInfo = () => getJson('api/info')

/** ICE (STUN/TURN) servers configured on the server. */
export async function fetchIceServers() {
  try {
    const { iceServers } = await getJson('api/config')
    return Array.isArray(iceServers) && iceServers.length ? iceServers : DEFAULT_ICE_SERVERS
  } catch {
    return DEFAULT_ICE_SERVERS
  }
}

/**
 * A new room: its signed, expiring link, and the host key that lets this
 * browser remove people from it (kept here, never shared).
 * @returns {Promise<{ room: string, hostKey: string | undefined }>}
 */
export async function createRoom() {
  const { room, hostKey } = await getJson('api/new-room')
  if (!parseRoomLink(room)) throw new Error('Server returned an invalid room link')
  return { room, hostKey }
}

/** Share link for a room, preferring the LAN host when known. */
export function roomUrl(roomLink, host = window.location.host) {
  const params = new URLSearchParams({ session_id: roomLink })
  return `${window.location.protocol}//${host}${appPath('room')}?${params}`
}
