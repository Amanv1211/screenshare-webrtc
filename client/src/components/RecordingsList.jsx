import { useCallback, useEffect, useState } from 'react'
import { fetchRecordings } from '../lib/api'
import { allHostKeys } from '../lib/identity'
import { appPath } from '../lib/paths'
import { PlayIcon, RecordIcon } from './icons'

const STATUS = { recording: 'Recording…', processing: 'Processing…' }

function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

/**
 * Recordings of the calls this browser hosted. Only the host can see them:
 * the server lists a room's recordings only for its host key, which never
 * leaves this browser except for that check.
 */
export default function RecordingsList() {
  const [rooms] = useState(allHostKeys)
  const [items, setItems] = useState(null) // null: loading
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setItems(await fetchRecordings(rooms))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [rooms])

  useEffect(() => {
    if (!rooms.length) return
    load()
  }, [rooms, load])

  // Refresh while something is still being recorded or processed.
  const busy = items?.some((r) => r.status !== 'ready')
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(load, 10_000)
    return () => clearInterval(timer)
  }, [busy, load])

  if (!rooms.length || (items !== null && items.length === 0 && !failed)) return null

  return (
    <section aria-labelledby="recordings-title" className="mt-5 bg-white rounded-2xl shadow-xl shadow-slate-200/60 border border-slate-100 p-6">
      <div className="flex items-center justify-between mb-3">
        <h2 id="recordings-title" className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <RecordIcon className="w-4 h-4 text-red-500" />
          Your recordings
        </h2>
        <button onClick={load} className="text-xs font-semibold text-brand-600 hover:underline">
          Refresh
        </button>
      </div>
      <p className="text-xs text-slate-500 mb-3">Calls you hosted from this browser. Only you can see this list.</p>
      {failed && <p className="text-xs text-red-500">Couldn't load your recordings. Try Refresh.</p>}
      {items === null && !failed && <p className="text-xs text-slate-400">Loading…</p>}
      {items?.length > 0 && (
        <ul className="divide-y divide-slate-100 max-h-80 overflow-y-auto -mx-2">
          {items.map((r) => (
            <li key={`${r.roomId}-${r.recordedAt}-${r.name}`} className="flex items-center gap-3 px-2 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-slate-800 font-medium">
                  {new Date(r.recordedAt.replace(' ', 'T')).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                </p>
                <p className="text-xs text-slate-400 font-mono truncate">
                  Room {r.roomId.slice(0, 10)} · {r.status === 'ready' ? formatSize(r.size) : STATUS[r.status]}
                </p>
              </div>
              {r.url ? (
                <div className="flex items-center gap-1.5 shrink-0">
                  <a
                    href={appPath(r.url)}
                    target="_blank"
                    rel="noopener"
                    title="Play"
                    className="flex items-center gap-1 text-xs font-semibold text-brand-700 bg-brand-50 hover:bg-brand-100 rounded-lg px-2.5 py-1.5"
                  >
                    <PlayIcon className="w-4 h-4" />
                    Play
                  </a>
                  <a
                    href={appPath(`${r.url}&download=1`)}
                    download={r.name}
                    className="text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg px-2.5 py-1.5"
                  >
                    Download
                  </a>
                </div>
              ) : (
                <span className="text-xs text-slate-400 shrink-0">{STATUS[r.status]}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
