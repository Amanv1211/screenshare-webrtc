import { appPath } from './paths'

const MAX_TRIES = 8 // per chunk; with the backoff, ~1.5 min of network trouble
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Sends a recording to the server chunk by chunk, strictly in order, while
 * it's being recorded. Network hiccups are retried; the server ignores a
 * chunk it already has, so a retry after a lost reply is harmless.
 */
export class RecordingUpload {
  #id
  #token
  #onFatal
  #queue = []
  #seq = 0
  #busy = null
  #failed = false

  /** @param {{ id: string, token: string, onFatal: (message: string) => void }} options */
  constructor({ id, token, onFatal }) {
    this.#id = id
    this.#token = token
    this.#onFatal = onFatal
  }

  add(blob) {
    if (this.#failed) return
    this.#queue.push(blob)
    this.#busy ??= this.#drain().finally(() => (this.#busy = null))
  }

  async #drain() {
    while (this.#queue.length && !this.#failed) {
      await this.#send(this.#queue[0], this.#seq)
      if (this.#failed) return
      this.#queue.shift()
      this.#seq++
    }
  }

  async #send(blob, seq) {
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      try {
        const res = await fetch(appPath(`api/recordings/${this.#id}/chunk?seq=${seq}`), {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/octet-stream' },
          body: blob,
        })
        if (res.ok) return
        // The server ended it (size or disk limit, or it saw no uploads for a while): stop.
        if (res.status !== 429 && res.status < 500) {
          const { message } = await res.json().catch(() => ({}))
          return this.#fail(message || 'The server stopped accepting the recording. What was sent so far is saved.')
        }
      } catch {
        /* network trouble: retry */
      }
      await delay(Math.min(1000 * 2 ** attempt, 15_000))
    }
    this.#fail("Couldn't reach the server, so the recording stopped. What was sent so far is saved.")
  }

  #fail(message) {
    if (this.#failed) return
    this.#failed = true
    this.#queue = []
    this.#onFatal(message)
  }

  /** After the recorder has stopped: send what's left, then tell the server it's complete. */
  async finish({ timeoutMs = 60_000 } = {}) {
    const done = (async () => {
      while (this.#busy) await this.#busy
      if (this.#failed) return
      await fetch(appPath(`api/recordings/${this.#id}/finish`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.#token}` },
        keepalive: true,
      }).catch(() => {}) // if this is lost, the server saves it anyway after a short wait
    })()
    await Promise.race([done, delay(timeoutMs)])
  }
}
