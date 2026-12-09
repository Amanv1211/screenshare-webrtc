import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * One toast at a time; a new message replaces the old one and its timer.
 * Longer messages stay up longer so there's time to read them.
 */
export function useToast(minDurationMs = 3500) {
  const [message, setMessage] = useState(null)
  const timer = useRef(null)

  const notify = useCallback((text) => {
    clearTimeout(timer.current)
    setMessage(text)
    timer.current = setTimeout(() => setMessage(null), Math.max(minDurationMs, text.length * 70))
  }, [minDurationMs])

  useEffect(() => () => clearTimeout(timer.current), [])

  return [message, notify]
}
