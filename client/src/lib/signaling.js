import { isPeerId } from './ids'

// Messages the server itself sends; these never carry `from`.
const SERVER_TYPES = new Set(['init', 'peer_joined', 'peer_left', 'error'])
// Messages relayed from another peer; the server always stamps `from`.
const RELAY_TYPES = new Set(['offer', 'answer', 'candidate'])

/**
 * Parse and validate one incoming signaling message.
 * Returns null for anything malformed or spoofed.
 */
export function parseMessage(raw) {
  let msg
  try { msg = JSON.parse(raw) } catch { return null }
  if (!msg || typeof msg !== 'object') return null

  if (SERVER_TYPES.has(msg.type)) {
    if (msg.from !== undefined) return null
    if (msg.type === 'error') return typeof msg.message === 'string' ? msg : null
    if (!isPeerId(msg.peerId)) return null
    if (msg.type === 'init') {
      return { ...msg, peers: Array.isArray(msg.peers) ? msg.peers.filter(isPeerId) : [] }
    }
    return msg
  }
  if (RELAY_TYPES.has(msg.type)) return isPeerId(msg.from) ? msg : null
  return null
}

/** WebSocket connection to the signaling server for one room. */
export class SignalingClient {
  #ws

  constructor(roomId, { onMessage, onError }) {
    const url = new URL('/', window.location.href)
    url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('session_id', roomId)

    this.#ws = new WebSocket(url)
    this.#ws.onmessage = (ev) => {
      const msg = parseMessage(ev.data)
      if (msg) onMessage(msg)
    }
    this.#ws.onerror = () => onError?.()
  }

  send(data) {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(data))
  }

  close() {
    this.#ws.close()
  }
}
