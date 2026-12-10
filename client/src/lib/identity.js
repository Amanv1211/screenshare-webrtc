// What this browser remembers between visits (localStorage):
// - a random id for the browser, so when the host removes someone the server
//   can keep that browser out of the room;
// - the host key of every room created here, which makes this browser the
//   room's host (it may remove people). The key is never in the share link.
// Storage can be unavailable (some private modes); then neither is sent and
// the app works as before, just without those two things.

const CLIENT_ID_KEY = 'screenshare.clientId'
const hostKeyName = (roomId) => `screenshare.hostKey.${roomId}`
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{22}$/
const HOST_KEY_RE = /^[A-Za-z0-9_-]{43}$/

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** This browser's id, created on first use. */
export function clientId() {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY)
    if (!CLIENT_ID_RE.test(id ?? '')) {
      id = randomId()
      localStorage.setItem(CLIENT_ID_KEY, id)
    }
    return id
  } catch {
    return null
  }
}

/** Remember that this browser created `roomId`. */
export function saveHostKey(roomId, key) {
  if (!HOST_KEY_RE.test(key ?? '')) return
  try { localStorage.setItem(hostKeyName(roomId), key) } catch { /* storage unavailable */ }
}

/** The host key for `roomId` if this browser created it, else null. */
export function hostKeyFor(roomId) {
  try {
    const key = localStorage.getItem(hostKeyName(roomId))
    return HOST_KEY_RE.test(key ?? '') ? key : null
  } catch {
    return null
  }
}

/** Every room this browser created, with its host key (to list their recordings). */
export function allHostKeys() {
  const prefix = hostKeyName('')
  const rooms = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i)
      if (!name?.startsWith(prefix)) continue
      const roomId = name.slice(prefix.length)
      const hostKey = localStorage.getItem(name)
      if (/^[A-Za-z0-9_-]{22}$/.test(roomId) && HOST_KEY_RE.test(hostKey ?? '')) rooms.push({ roomId, hostKey })
    }
  } catch { /* storage unavailable */ }
  return rooms
}
