import { useCallback, useEffect, useRef, useState } from 'react'

/** One toast at a time; a new message replaces the old one and its timer. */
export function useToast(durationMs = 3500) {
  const [message, setMessage] = useState(null)
  const timer = useRef(null)

  const notify = useCallback((text) => {
    clearTimeout(timer.current)
    setMessage(text)
    timer.current = setTimeout(() => setMessage(null), durationMs)
  }, [durationMs])

  useEffect(() => () => clearTimeout(timer.current), [])

  return [message, notify]
}
