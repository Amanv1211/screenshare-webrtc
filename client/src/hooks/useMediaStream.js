import { useEffect, useRef } from 'react'

/**
 * Ref for a <video> element that always shows `stream`, including tracks
 * added to the stream later (e.g. a peer starts screen sharing).
 */
export function useMediaStream(stream) {
  const ref = useRef(null)

  useEffect(() => {
    const video = ref.current
    if (!video) return
    video.srcObject = stream ?? null
    if (!stream) return

    const refresh = () => {
      video.srcObject = null
      video.srcObject = stream
    }
    stream.addEventListener('addtrack', refresh)
    stream.addEventListener('removetrack', refresh)
    return () => {
      stream.removeEventListener('addtrack', refresh)
      stream.removeEventListener('removetrack', refresh)
    }
  }, [stream])

  return ref
}
