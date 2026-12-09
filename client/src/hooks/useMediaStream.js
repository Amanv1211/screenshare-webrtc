import { useEffect, useRef, useState } from 'react'

// Events that count as user activation (what browsers require before
// playing sound). pointerdown/mousedown don't count for touch, so not listed.
const GESTURES = ['click', 'touchend', 'pointerup', 'keydown']

/**
 * Ref for a <video> element that always shows `stream`, including tracks
 * added to the stream later (e.g. a peer starts screen sharing).
 *
 * Browsers, phones especially (iOS), refuse to play media WITH SOUND unless
 * it's started by a tap. The call connects seconds after the Join tap, which
 * is too late, and the `autoPlay` attribute alone would leave the element
 * paused: nothing visible, nothing audible. So: try with sound; if refused,
 * play muted (always allowed) so the picture shows, report `soundBlocked`,
 * and turn the sound on at the user's next tap, click or key press.
 *
 * @param {MediaStream | null} stream
 * @param {{ muted?: boolean }} options  muted: never play sound (own preview)
 * @returns {{ ref: import('react').RefObject<HTMLVideoElement>, soundBlocked: boolean }}
 */
export function useMediaStream(stream, { muted = false } = {}) {
  const ref = useRef(null)
  const [soundBlocked, setSoundBlocked] = useState(false)

  useEffect(() => {
    const video = ref.current
    if (!video) return
    video.srcObject = stream ?? null
    setSoundBlocked(false)
    if (!stream) return

    let waiting = false
    let disposed = false
    const stopWaiting = () => {
      waiting = false
      for (const type of GESTURES) document.removeEventListener(type, unmute, true)
    }
    const waitForGesture = () => {
      if (waiting) return
      waiting = true
      for (const type of GESTURES) document.addEventListener(type, unmute, true)
    }

    async function play() {
      video.muted = muted
      try {
        await video.play()
        return
      } catch (e) {
        // AbortError: srcObject changed mid-play; the next play() covers it.
        if (e.name !== 'NotAllowedError' || muted || disposed) return
      }
      video.muted = true
      setSoundBlocked(true)
      waitForGesture()
      await video.play().catch(() => {})
    }

    async function unmute() {
      stopWaiting()
      if (disposed) return
      video.muted = false
      try {
        await video.play()
        setSoundBlocked(false)
      } catch {
        // Not a qualifying gesture after all: keep the picture, wait again.
        video.muted = true
        video.play().catch(() => {})
        waitForGesture()
      }
    }

    const refresh = () => {
      video.srcObject = null
      video.srcObject = stream
      play()
    }
    play()
    stream.addEventListener('addtrack', refresh)
    stream.addEventListener('removetrack', refresh)
    return () => {
      disposed = true
      stopWaiting()
      stream.removeEventListener('addtrack', refresh)
      stream.removeEventListener('removetrack', refresh)
    }
  }, [stream, muted])

  return { ref, soundBlocked }
}
