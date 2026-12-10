import { useRef } from 'react'
import { useMediaStream } from '../hooks/useMediaStream'
import { ScreenIcon, StarIcon } from './icons'

/**
 * The shared screen, large: most of the room, with the cameras beside it.
 *
 * Our own presentation shows a small preview and a Stop button instead: a
 * full-size preview of the screen you're sharing would show itself over and
 * over inside itself.
 *
 * @param {{ presenter: { self: boolean, peerId: string, host: boolean, stream: MediaStream | null },
 *           onStopShare: () => void }} props
 */
export default function ScreenStage({ presenter, onStopShare }) {
  // Screens carry no sound (the presenter's voice comes with their camera tile).
  const { ref: videoRef } = useMediaStream(presenter.stream, { muted: true })
  const stageRef = useRef(null)

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else stageRef.current?.requestFullscreen?.().catch(() => {})
  }

  if (presenter.self) {
    return (
      <div
        role="region"
        aria-label="Shared screen"
        className="flex-1 min-w-0 min-h-0 bg-slate-950 rounded-2xl flex flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="w-full max-w-sm aspect-video object-contain bg-black rounded-xl border border-slate-700"
        />
        <div>
          <p className="text-white font-semibold">You're presenting your screen</p>
          <p className="text-slate-400 text-sm mt-1">Everyone sees it large, with the cameras beside it.</p>
        </div>
        <button
          onClick={onStopShare}
          className="bg-red-600 hover:bg-red-700 text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors"
        >
          Stop presenting
        </button>
      </div>
    )
  }

  return (
    <div
      ref={stageRef}
      role="region"
      aria-label="Shared screen"
      onDoubleClick={toggleFullscreen}
      className="group relative flex-1 min-w-0 min-h-0 bg-black rounded-2xl overflow-hidden flex items-center justify-center"
    >
      {/* object-contain: the whole screen, never cropped. */}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={`w-full h-full object-contain ${presenter.stream ? '' : 'invisible absolute'}`}
      />
      {!presenter.stream && <p className="text-slate-400 text-sm">Loading {presenter.peerId}'s screen…</p>}
      <button
        onClick={toggleFullscreen}
        title="Full screen (or double-click)"
        aria-label="Full screen"
        className="absolute top-3 right-3 p-2 rounded-lg bg-black/50 text-white sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
        </svg>
      </button>
      <div className="absolute bottom-3 left-3 flex items-center gap-1.5 bg-black/50 backdrop-blur-xs text-white text-xs px-2 py-1 rounded-lg">
        <ScreenIcon className="w-3.5 h-3.5" />
        <span>
          <span className="font-mono">{presenter.peerId}</span> is presenting
        </span>
        {presenter.host && (
          <span className="flex items-center gap-1 text-accent-400 font-semibold">
            <StarIcon className="w-3.5 h-3.5" /> Host
          </span>
        )}
      </div>
    </div>
  )
}
