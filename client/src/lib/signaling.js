import { isPeerId, parseRoomLink } from './ids'
import { appPath } from './paths'

// Messages the server itself sends; these never carry `from`.
const SERVER_TYPES = new Set([
  'init', 'peer_joined', 'peer_left', 'link', 'error', 'kicked', 'screen', 'share_denied',
  'recording', 'record_started', 'record_denied',
])
// Messages relayed from another peer; the server always stamps `from`.
const RELAY_TYPES = new Set(['offer', 'answer', 'candidate'])
// The MediaStream id a presenter's screen arrives in (see server/signaling/attach.js).
const STREAM_ID_RE = /^[A-Za-z0-9{}-]{1,64}$/

/** Since when the call is being recorded (ms), or null. */
// How long the call has been recorded (ms), or null: not recorded.
const parseRecording = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const RECORDING_ID_RE = /^[A-Za-z0-9_-]{22}$/

/** Who is presenting: { peerId, streamId }, or null for nobody (or anything malformed). */
function parseScreen(screen) {
  if (!screen || !isPeerId(screen.peerId) || typeof screen.streamId !== 'string') return null
  return STREAM_ID_RE.test(screen.streamId) ? { peerId: screen.peerId, streamId: screen.streamId } : null
}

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
    if (msg.type === 'error' || msg.type === 'kicked' || msg.type === 'share_denied' || msg.type === 'record_denied')
      return typeof msg.message === 'string' ? msg : null
    if (msg.type === 'recording') return { type: 'recording', elapsedMs: parseRecording(msg.elapsedMs) }
    if (msg.type === 'record_started')
      return RECORDING_ID_RE.test(msg.id ?? '') && TOKEN_RE.test(msg.token ?? '') ? { type: msg.type, id: msg.id, token: msg.token } : null
    if (msg.type === 'screen') return { type: 'screen', screen: parseScreen(msg) }
    // A renewed link for the room we're in (see server/signaling/attach.js).
    if (msg.type === 'link') return parseRoomLink(msg.link) ? msg : null
    if (!isPeerId(msg.peerId)) return null
    if (msg.type === 'init') {
      const peers = Array.isArray(msg.peers) ? msg.peers.filter(isPeerId) : []
      const hosts = Array.isArray(msg.hosts) ? msg.hosts.filter(isPeerId) : []
      const { link, ...rest } = msg
      const screen = parseScreen(msg.screen)
      const recording = parseRecording(msg.recording)
      return parseRoomLink(link)
        ? { ...rest, peers, hosts, screen, recording, link }
        : { ...rest, peers, hosts, screen, recording }
    }
    if (msg.type === 'peer_joined') return { ...msg, host: msg.host === true }
    return msg
  }
  if (RELAY_TYPES.has(msg.type)) return isPeerId(msg.from) ? msg : null
  return null
}

// Close codes where retrying cannot help: the server refused us on purpose
// (1008 room full / rate limited, 1009 message too big).
const NO_RETRY_CODES = new Set([1008, 1009])
const MAX_RETRY_DELAY_MS = 10_000
// Consecutive failed attempts before giving up (~1 min with the backoff).
const MAX_ATTEMPTS = 10

/**
 * WebSocket connection to the signaling server for one room. Reconnects with
 * exponential backoff when the connection drops.
 *
 * The server hands out a fresh peer ID on every connection, so a reconnect is
 * a re-join: it ends with a new `init`, and the caller should rebuild its peer
 * connections from that message.
 *
 * `onStatus` reports 'connected' | 'reconnecting' | 'disconnected' (final).
 *
 * Room links expire, so while we're in the room the server keeps sending a
 * freshly signed link for the same room (in `init` and in `link` messages).
 * Reconnects use the newest one, so a meeting can outlast the original link.
 */
export class SignalingClient {
  #url
  #roomId
  #onMessage
  #onStatus
  #ws = null
  #attempts = 0
  #retryTimer = null
  #stopped = false

  /**
   * @param {{ onMessage, onStatus?, hostKey?: string | null, clientId?: string | null }} options
   *   hostKey: makes us the room's host; clientId: this browser's id.
   */
  constructor(roomLink, { onMessage, onStatus, hostKey = null, clientId = null }) {
    const url = new URL(appPath(), window.location.href)
    url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('session_id', roomLink)
    if (hostKey) url.searchParams.set('host_key', hostKey)
    if (clientId) url.searchParams.set('client', clientId)
    this.#url = url
    this.#roomId = parseRoomLink(roomLink)?.roomId
    this.#onMessage = onMessage
    this.#onStatus = onStatus ?? (() => {})

    this.#connect()
    window.addEventListener('online', this.#reconnectNow)
  }

  #connect() {
    const ws = new WebSocket(this.#url)
    this.#ws = ws

    ws.onmessage = (ev) => {
      const msg = parseMessage(ev.data)
      if (!msg) return
      if (msg.link) {
        if (parseRoomLink(msg.link).roomId !== this.#roomId) {
          if (msg.type === 'link') return // a link for some other room: ignore it
          delete msg.link
        } else {
          this.#url.searchParams.set('session_id', msg.link)
        }
      }
      if (msg.type === 'init') {
        // Only now are we really in the room; a socket can open and then be
        // refused (room full), which must not reset the backoff.
        this.#attempts = 0
        this.#onStatus('connected')
      }
      this.#onMessage(msg)
    }

    ws.onclose = (ev) => {
      if (this.#ws !== ws) return // a newer socket already replaced this one
      this.#ws = null
      if (this.#stopped) return

      if (NO_RETRY_CODES.has(ev.code) || this.#attempts >= MAX_ATTEMPTS) {
        this.#stop()
        this.#onStatus('disconnected')
        return
      }
      const delay = Math.min(500 * 2 ** this.#attempts, MAX_RETRY_DELAY_MS)
      this.#attempts++
      this.#onStatus('reconnecting')
      this.#retryTimer = setTimeout(() => {
        this.#retryTimer = null
        this.#connect()
      }, delay)
    }
  }

  /** Back online after a network drop: skip the rest of the backoff wait. */
  #reconnectNow = () => {
    if (this.#stopped || !this.#retryTimer) return
    clearTimeout(this.#retryTimer)
    this.#retryTimer = null
    this.#connect()
  }

  #stop() {
    this.#stopped = true
    clearTimeout(this.#retryTimer)
    window.removeEventListener('online', this.#reconnectNow)
  }

  send(data) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(data))
  }

  close() {
    this.#stop()
    this.#ws?.close()
    this.#ws = null
  }
}
