import { useEffect, useRef, useState } from 'react'
import { useMediaStream } from '../hooks/useMediaStream'
import { MicIcon, PeopleIcon } from './icons'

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

export default function VideoTile({ stream, peerId, state }) {
  const { ref: videoRef, soundBlocked } = useMediaStream(stream)
  const tileRef = useRef(null)
  const { video, audio } = useTrackKinds(stream)

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else tileRef.current?.requestFullscreen?.().catch(() => {})
  }

  return (
    <div
      ref={tileRef}
      onDoubleClick={video ? toggleFullscreen : undefined}
      className="group relative bg-slate-950 rounded-2xl overflow-hidden flex items-center justify-center min-h-0"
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
      {video && (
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
      {!video && (
        <div className="flex flex-col items-center gap-2 text-center px-4">
          <div className="w-16 h-16 bg-slate-700 rounded-full flex items-center justify-center">
            {audio ? <MicIcon className="w-7 h-7 text-slate-300" /> : <PeopleIcon className="w-8 h-8 text-slate-400" />}
          </div>
          <p className="text-slate-400 text-sm">{statusText(state, audio)}</p>
        </div>
      )}
      {soundBlocked && audio && (
        // Any tap turns the sound on (useMediaStream listens for it); this
        // button just tells people to tap.
        <button className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-blue-600 text-white text-sm font-medium px-3.5 py-2 rounded-full shadow-lg">
          <MicIcon className="w-4 h-4" /> Tap to turn on sound
        </button>
      )}
      <div className="absolute bottom-3 left-3 bg-black/40 backdrop-blur-xs text-white text-xs px-2 py-1 rounded-lg font-mono">
        {peerId}
      </div>
    </div>
  )
}
