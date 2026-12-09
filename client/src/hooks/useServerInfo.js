import { useEffect, useState } from 'react'
import { fetchServerInfo } from '../lib/api'

let request = null // one request per page load, shared by every caller

/**
 * `{ localIp, port, caCert }` from the server, or null until it arrives (and
 * if it fails). caCert: the server offers a certificate to install (/ca.crt).
 */
export function useServerInfo() {
  const [info, setInfo] = useState(null)
  useEffect(() => {
    let live = true
    request ??= fetchServerInfo().catch(() => null)
    request.then((i) => live && setInfo(i))
    return () => { live = false }
  }, [])
  return info
}
