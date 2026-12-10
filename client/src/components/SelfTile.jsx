import { useMediaStream } from '../hooks/useMediaStream'
import { PeopleIcon } from './icons'

/** Your own camera, as a small tile in the strip beside a shared screen. */
export default function SelfTile({ stream, camOn, className = '' }) {
  const { ref: videoRef } = useMediaStream(stream, { muted: true })
  const showVideo = camOn && Boolean(stream?.getVideoTracks().length)

  return (
    <div className={`relative bg-slate-950 rounded-xl overflow-hidden flex items-center justify-center min-h-0 ${className}`}>
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={`w-full h-full object-contain ${showVideo ? '' : 'invisible absolute'}`}
      />
      {!showVideo && (
        <div className="w-9 h-9 bg-slate-700 rounded-full flex items-center justify-center" title="Your camera is off">
          <PeopleIcon className="w-5 h-5 text-slate-400" />
        </div>
      )}
      <div className="absolute bottom-1.5 left-1.5 bg-black/40 backdrop-blur-xs text-white text-[11px] px-1.5 py-0.5 rounded-lg">
        You
      </div>
    </div>
  )
}
