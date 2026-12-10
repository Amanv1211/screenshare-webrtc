import { useEffect, useState } from 'react'
import wordmark from '../assets/brand/policyx-wordmark.png'
import { StarIcon } from './icons'

/** Top bar of the call: PolicyX wordmark, the room, and who's here. */
/** recordingSince: when the call's recording started (ms), or null. Everyone sees it. */
export default function RoomHeader({ roomId, participantCount, isHost = false, recordingSince = null }) {
  return (
    <header className="flex items-center justify-between gap-3 px-4 sm:px-5 py-2.5 bg-white border-b border-slate-200 z-10">
      <div className="flex items-center gap-3 min-w-0">
        <img src={wordmark} alt="PolicyX.com" className="h-6 sm:h-7 w-auto shrink-0" />
        <span className="hidden sm:block w-px h-6 bg-slate-200" />
        <div className="hidden sm:flex items-baseline gap-2 min-w-0">
          <span className="text-slate-800 font-semibold text-sm whitespace-nowrap">Screen Share</span>
          <span className="text-slate-400 text-xs font-mono truncate">{roomId.slice(0, 10)}</span>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {recordingSince !== null && <RecordingPill since={recordingSince} />}
        {isHost && (
          <span
            title="You created this room: you can remove people"
            className="flex items-center gap-1 bg-accent-50 text-accent-700 text-xs font-semibold rounded-full px-2.5 py-1"
          >
            <StarIcon className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">You're the host</span>
            <span className="sm:hidden">Host</span>
          </span>
        )}
        <div className="flex items-center gap-1.5 bg-slate-100 rounded-full px-3 py-1">
          <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
          <span className="text-slate-600 text-xs font-medium">
            {participantCount}
            <span className="hidden sm:inline"> participant{participantCount !== 1 ? 's' : ''}</span>
          </span>
        </div>
      </div>
    </header>
  )
}

/** "● REC 03:12": this call is being recorded, and for how long. */
function RecordingPill({ since }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const secs = Math.max(0, Math.floor((now - since) / 1000))
  const h = Math.floor(secs / 3600)
  const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, '0')
  const ss = String(secs % 60).padStart(2, '0')
  return (
    <span
      role="status"
      title="This call is being recorded"
      className="flex items-center gap-1.5 bg-red-50 text-red-700 text-xs font-semibold rounded-full px-2.5 py-1"
    >
      <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse" />
      <span>REC</span>
      <span className="tabular-nums font-mono">{h ? `${h}:` : ''}{mm}:{ss}</span>
    </span>
  )
}
