import { canShareScreen } from './media'

/**
 * Records the call in the host's browser, the way everyone sees it: while
 * someone presents, their screen large with every camera in a column on the
 * left; otherwise the cameras in a grid. 1280×720, everyone's audio mixed.
 *
 * The picture is drawn on a canvas and recorded with MediaRecorder, which
 * hands over a chunk every few seconds (see recording-upload.js). Drawing is
 * driven by a worker's timer, not requestAnimationFrame: a host who presents
 * is usually looking at another window, and browsers pause animation frames
 * (and throttle timers) in background tabs.
 */

export const WIDTH = 1280
export const HEIGHT = 720
const FPS = 30
const CHUNK_MS = 4000
const VIDEO_BPS = 2_500_000
const AUDIO_BPS = 128_000

// Best first: H.264 needs no re-encoding on the server (Chrome, Edge, Safari);
// Firefox records WebM, which the server converts.
const MIME_TYPES = [
  'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01F,opus',
  'video/mp4;codecs=avc1,opus',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

const AudioCtx = window.AudioContext || window.webkitAudioContext

/** Desktop browsers that can draw, mix and record. Phones can't (no screen capture, and they pause when locked). */
export function recordingSupported() {
  return Boolean(
    canShareScreen() &&
      window.MediaRecorder &&
      AudioCtx &&
      HTMLCanvasElement.prototype.captureStream &&
      pickMimeType(),
  )
}

export function pickMimeType() {
  return MIME_TYPES.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) ?? null
}

const BG = '#0f172a' // slate-900, like the call
const TILE_BG = '#020617' // slate-950
const PAD = 16
const GAP = 10

/**
 * @typedef {{ key: string, label: string, host?: boolean, stream: MediaStream | null, videoOn?: boolean }} Tile
 * @typedef {{ presenter: { label: string, host?: boolean, stream: MediaStream | null } | null, tiles: Tile[] }} Scene
 */
export class CallRecorder {
  #canvas = document.createElement('canvas')
  #ctx = this.#canvas.getContext('2d')
  #audio
  #mixer
  #sources = new Map() // audio track id → source node
  #videos = new Map() // stream id → hidden <video> that keeps its frames coming
  #holder = document.createElement('div')
  #scene = { presenter: null, tiles: [] }
  #recorder = null
  #ticker = null
  #onChunk
  #onError
  #stopped = null

  /**
   * Create in the click handler: browsers only let audio start from a user gesture.
   * @param {{ onChunk: (blob: Blob) => void, onError: (message: string) => void }} handlers
   */
  constructor({ onChunk, onError }) {
    this.#onChunk = onChunk
    this.#onError = onError
    this.#canvas.width = WIDTH
    this.#canvas.height = HEIGHT
    this.#audio = new AudioCtx()
    this.#audio.resume().catch(() => {})
    this.#mixer = this.#audio.createMediaStreamDestination()
    // Videos must be in the page (Safari) and playing to give frames; off-screen.
    Object.assign(this.#holder.style, { position: 'fixed', left: '-10000px', top: '0', width: '320px', pointerEvents: 'none' })
    this.#holder.setAttribute('aria-hidden', 'true')
    document.body.appendChild(this.#holder)
  }

  get mimeType() {
    return pickMimeType()
  }

  /** Start recording (after the server said yes). */
  start() {
    this.#draw()
    const stream = new MediaStream([
      ...this.#canvas.captureStream(FPS).getVideoTracks(),
      ...this.#mixer.stream.getAudioTracks(),
    ])
    const recorder = new MediaRecorder(stream, {
      mimeType: pickMimeType(),
      videoBitsPerSecond: VIDEO_BPS,
      audioBitsPerSecond: AUDIO_BPS,
    })
    this.#stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve, { once: true }))
    recorder.addEventListener('dataavailable', (e) => e.data?.size && this.#onChunk(e.data))
    recorder.addEventListener('error', (e) => this.#onError(e.error?.message || 'The recording failed.'))
    recorder.start(CHUNK_MS)
    this.#recorder = recorder

    this.#ticker = new Worker(new URL('./recorder-tick.worker.js', import.meta.url), { type: 'module' })
    this.#ticker.onmessage = () => this.#draw()
    this.#ticker.postMessage(Math.round(1000 / FPS))
  }

  /** What's on screen now. Call whenever people, cameras or the presenter change. */
  setScene(scene) {
    this.#scene = scene
    const streams = [scene.presenter?.stream, ...scene.tiles.map((t) => t.stream)].filter(Boolean)
    // Video: one hidden element per stream in view.
    const wanted = new Set(streams.map((s) => s.id))
    for (const [id, video] of this.#videos) {
      if (!wanted.has(id)) {
        video.srcObject = null
        video.remove()
        this.#videos.delete(id)
      }
    }
    for (const s of streams) {
      if (this.#videos.has(s.id)) continue
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.autoplay = true
      video.srcObject = s
      this.#holder.appendChild(video)
      video.play().catch(() => {})
      this.#videos.set(s.id, video)
    }
    // Audio: everyone's mic (screens carry none), mixed.
    const tracks = scene.tiles.flatMap((t) => t.stream?.getAudioTracks() ?? [])
    const live = new Set(tracks.map((t) => t.id))
    for (const [id, node] of this.#sources) {
      if (!live.has(id)) {
        node.disconnect()
        this.#sources.delete(id)
      }
    }
    for (const track of tracks) {
      if (this.#sources.has(track.id)) continue
      const node = this.#audio.createMediaStreamSource(new MediaStream([track]))
      node.connect(this.#mixer)
      this.#sources.set(track.id, node)
    }
  }

  /** Stop; resolves once the last chunk has been handed over. */
  async stop() {
    this.#ticker?.terminate()
    this.#ticker = null
    if (this.#recorder && this.#recorder.state !== 'inactive') {
      // Flush what's buffered, then stop (the final chunk follows).
      try { this.#recorder.requestData() } catch { /* not recording */ }
      this.#recorder.stop()
    }
    await this.#stopped
    this.#dispose()
  }

  #dispose() {
    for (const node of this.#sources.values()) node.disconnect()
    this.#sources.clear()
    for (const video of this.#videos.values()) video.srcObject = null
    this.#videos.clear()
    this.#holder.remove()
    this.#audio.close().catch(() => {})
  }

  // ── Drawing ──────────────────────────────────────────────

  #draw() {
    const ctx = this.#ctx
    ctx.fillStyle = BG
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    const { presenter, tiles } = this.#scene
    if (presenter) this.#drawPresenting(presenter, tiles)
    else this.#drawGrid(tiles)
    this.#drawStamp()
  }

  #drawPresenting(presenter, tiles) {
    // Cameras: one column on the left (a fifth of the width); screen: the rest.
    const stripW = Math.round(WIDTH / 5) - PAD
    const innerH = HEIGHT - 2 * PAD
    const n = Math.max(tiles.length, 1)
    const tileH = Math.min(Math.round((stripW * 9) / 16), Math.floor((innerH - (n - 1) * GAP) / n))
    tiles.forEach((t, i) => this.#drawTile(t, PAD, PAD + i * (tileH + GAP), stripW, tileH, true))

    const x = PAD + stripW + GAP + 2
    const w = WIDTH - x - PAD
    this.#roundRect(x, PAD, w, innerH, 14, '#000')
    const video = presenter.stream && this.#videos.get(presenter.stream.id)
    if (video?.videoWidth) this.#drawContained(video, x, PAD, w, innerH)
    this.#label(`${presenter.label} is presenting`, presenter.host, x + 12, PAD + innerH - 12, 15)
  }

  #drawGrid(tiles) {
    const n = Math.max(tiles.length, 1)
    const cols = n === 1 ? 1 : n <= 4 ? 2 : 3
    const rows = Math.ceil(n / cols)
    const cellW = (WIDTH - 2 * PAD - (cols - 1) * GAP) / cols
    const cellH = (HEIGHT - 2 * PAD - (rows - 1) * GAP) / rows
    tiles.forEach((t, i) => {
      const row = Math.floor(i / cols)
      // Centre a short last row.
      const inRow = row === rows - 1 ? n - row * cols : cols
      const offset = ((cols - inRow) * (cellW + GAP)) / 2
      this.#drawTile(t, PAD + offset + (i % cols) * (cellW + GAP), PAD + row * (cellH + GAP), cellW, cellH, false)
    })
  }

  #drawTile(tile, x, y, w, h, small) {
    this.#roundRect(x, y, w, h, small ? 10 : 14, TILE_BG)
    const video = tile.stream && this.#videos.get(tile.stream.id)
    if (tile.videoOn !== false && video?.videoWidth) {
      this.#drawContained(video, x, y, w, h)
    } else {
      // Camera off / no camera: their name in a circle.
      const r = Math.min(w, h) * (small ? 0.18 : 0.12)
      const ctx = this.#ctx
      ctx.fillStyle = '#334155'
      ctx.beginPath()
      ctx.arc(x + w / 2, y + h / 2, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#cbd5e1'
      ctx.font = `600 ${Math.round(r * 0.8)}px 'Open Sans', sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(tile.label.slice(0, 2).toUpperCase(), x + w / 2, y + h / 2)
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
    }
    this.#label(tile.label, tile.host, x + 8, y + h - 8, small ? 12 : 14)
  }

  /** The whole picture, never cropped (like the call's object-contain). */
  #drawContained(video, x, y, w, h) {
    const scale = Math.min(w / video.videoWidth, h / video.videoHeight)
    const dw = video.videoWidth * scale
    const dh = video.videoHeight * scale
    const ctx = this.#ctx
    ctx.save()
    this.#clipRound(x, y, w, h, 12)
    ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
    ctx.restore()
  }

  #label(text, host, x, baseline, size) {
    const ctx = this.#ctx
    ctx.font = `600 ${size}px 'Open Sans', sans-serif`
    const hostText = host ? '  ★ Host' : ''
    const w = ctx.measureText(text + hostText).width + 14
    const h = size + 10
    this.#roundRect(x, baseline - h + 4, w, h, 6, 'rgba(0,0,0,0.55)')
    ctx.fillStyle = '#fff'
    ctx.fillText(text, x + 7, baseline - 3)
    if (host) {
      ctx.fillStyle = '#ff9d2e' // PolicyX orange (accent-400)
      ctx.fillText(hostText, x + 7 + ctx.measureText(text).width, baseline - 3)
    }
  }

  /** Top-right: when, so a recording explains itself. */
  #drawStamp() {
    const ctx = this.#ctx
    const now = new Date()
    const text = `PolicyX Screen Share · ${now.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' })} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
    ctx.font = "600 12px 'Open Sans', sans-serif"
    const w = ctx.measureText(text).width + 14
    this.#roundRect(WIDTH - PAD - w - 6, PAD + 6, w, 22, 6, 'rgba(0,0,0,0.45)')
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.fillText(text, WIDTH - PAD - w + 1, PAD + 21)
  }

  #roundRect(x, y, w, h, r, fill) {
    const ctx = this.#ctx
    ctx.fillStyle = fill
    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
    ctx.fill()
  }

  #clipRound(x, y, w, h, r) {
    const ctx = this.#ctx
    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
    ctx.clip()
  }
}
