import { useEffect, useRef, useState } from 'react'
import { useMediaStream } from '../hooks/useMediaStream'
import { MicIcon, PeopleIcon, RemoveUserIcon, StarIcon } from './icons'

/** Which kinds of track `stream` carries; follows tracks added/removed later. */
function useTrackKinds(stream) {
  const read = () => ({
    video: Boolean(stream?.getVideoTracks().length),
    audio: Boolean(stream?.getAudioTracks().length),
  })
  const [kinds, setKinds] = useState(read)

  useEffect(() => {
    const update = () => setKinds(read())
    update()
    if (!stream) return
    stream.addEventListener('addtrack', update)
    stream.addEventListener('removetrack', update)
    return () => {
      stream.removeEventListener('addtrack', update)
      stream.removeEventListener('removetrack', update)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream])

  return kinds
}

/** One participant. Shown even when they send nothing (no camera/mic). */
function statusText(state, audio) {
  if (state === 'connected') return audio ? 'Audio only' : 'No camera or mic'
  if (state === 'disconnected' || state === 'failed') return 'Reconnecting…'
  if (state === 'closed') return "Couldn't connect — ask them to rejoin"
  return 'Connecting…'
}

/**
 * @param {{ stream, peerId, state, host?: boolean,
 *           onRemove?: (peerId: string) => void, compact?: boolean, className?: string }} props
 *   host: this participant is the room's host (badge).
 *   onRemove: given only when we are the host; shows the Remove button.
 *   compact: a small tile in the camera strip beside a shared screen.
 */
export default function VideoTile({ stream, peerId, state, host = false, onRemove, compact = false, className = '' }) {
  const { ref: videoRef, soundBlocked } = useMediaStream(stream)
  const tileRef = useRef(null)
  const { video, audio } = useTrackKinds(stream)

  const confirmRemove = () => {
    if (window.confirm(`Remove ${peerId} from the call?\n\nThey'll be disconnected and can't rejoin this room from the same browser.`))
      onRemove(peerId)
  }

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else tileRef.current?.requestFullscreen?.().catch(() => {})
  }

  return (
    <div
      ref={tileRef}
      onDoubleClick={video ? toggleFullscreen : undefined}
      title={compact && !video ? statusText(state, audio) : undefined}
      className={`group relative bg-slate-950 overflow-hidden flex items-center justify-center min-h-0 ${
        compact ? 'rounded-xl' : 'rounded-2xl'
      } ${className}`}
    >
      {/* Always mounted: it also plays the participant's audio.
          object-contain: show the whole picture. A shared screen must never
          be cropped (object-cover cut off its edges). */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        className={`w-full h-full object-contain ${video ? '' : 'invisible absolute'}`}
      />
      {video && !compact && (
        <button
          onClick={toggleFullscreen}
          title="Full screen (or double-click)"
          className="absolute top-3 right-3 p-2 rounded-lg bg-black/50 text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
          </svg>
        </button>
      )}
      {onRemove && !host && (
        // Always visible (no hover on phones); the host confirms before it happens.
        <button
          onClick={confirmRemove}
          title="Remove from call"
          aria-label="Remove from call"
          className={`absolute z-10 flex items-center gap-1.5 bg-black/50 hover:bg-red-600 text-white text-xs font-medium rounded-lg transition-colors ${
            compact ? 'top-1.5 left-1.5 p-1' : 'top-3 left-3 px-2.5 py-1.5'
          }`}
        >
          <RemoveUserIcon className="w-4 h-4" /> {!compact && 'Remove'}
        </button>
      )}
      {!video && (
        <div className="flex flex-col items-center gap-2 text-center px-4">
          <div className={`bg-slate-700 rounded-full flex items-center justify-center ${compact ? 'w-9 h-9' : 'w-16 h-16'}`}>
            {audio ? (
              <MicIcon className={`${compact ? 'w-4 h-4' : 'w-7 h-7'} text-slate-300`} />
            ) : (
              <PeopleIcon className={`${compact ? 'w-5 h-5' : 'w-8 h-8'} text-slate-400`} />
            )}
          </div>
          {!compact && <p className="text-slate-400 text-sm">{statusText(state, audio)}</p>}
        </div>
      )}
      {soundBlocked && audio && (
        // Any tap turns the sound on (useMediaStream listens for it); this
        // button just tells people to tap.
        <button
          className={`absolute left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-brand-600 text-white font-medium rounded-full shadow-lg whitespace-nowrap ${
            compact ? 'top-1.5 text-[11px] px-2 py-1' : 'top-3 text-sm px-3.5 py-2'
          }`}
        >
          <MicIcon className="w-4 h-4" /> {compact ? 'Tap for sound' : 'Tap to turn on sound'}
        </button>
      )}
      <div
        className={`absolute flex items-center gap-1.5 bg-black/40 backdrop-blur-xs text-white rounded-lg ${
          compact ? 'bottom-1.5 left-1.5 text-[11px] px-1.5 py-0.5' : 'bottom-3 left-3 text-xs px-2 py-1'
        }`}
      >
        <span className="font-mono">{peerId}</span>
        {host && (
          <span className="flex items-center gap-1 text-accent-400 font-semibold">
            <StarIcon className="w-3.5 h-3.5" /> Host
          </span>
        )}
      </div>
    </div>
  )
}
