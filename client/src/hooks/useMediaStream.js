import { useEffect, useRef } from 'react'

const GESTURES = ['pointerdown', 'keydown', 'touchend']

/**
 * Ref for a <video> element that always shows `stream`, including tracks
 * added to the stream later (e.g. a peer starts screen sharing).
 *
 * Plays explicitly instead of trusting the `autoPlay` attribute: if the
 * browser refuses to play sound before the user has interacted with the page,
 * `autoPlay` just leaves the element paused and silent forever. Here a refusal
 * is retried on the user's next click, tap or key press.
 */
export function useMediaStream(stream) {
  const ref = useRef(null)

  useEffect(() => {
    const video = ref.current
    if (!video) return
    video.srcObject = stream ?? null
    if (!stream) return

    let waiting = false
    const stopWaiting = () => {
      waiting = false
      for (const type of GESTURES) document.removeEventListener(type, retry, true)
    }
    const play = () =>
      video.play().catch((e) => {
        // AbortError: srcObject changed mid-play; the next play() covers it.
        if (e.name !== 'NotAllowedError' || waiting) return
        waiting = true
        for (const type of GESTURES) document.addEventListener(type, retry, true)
      })
    function retry() {
      stopWaiting()
      play()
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
      stopWaiting()
      stream.removeEventListener('addtrack', refresh)
      stream.removeEventListener('removetrack', refresh)
    }
  }, [stream])

  return ref
}
