import { useMediaStream } from '../hooks/useMediaStream'

/** Picture-in-picture of what you're sending (camera or shared screen). */
export default function LocalPreview({ stream, showCamOff }) {
  const { ref: videoRef } = useMediaStream(stream, { muted: true })

  return (
    <div className="absolute bottom-3 right-3 w-36 aspect-video rounded-xl overflow-hidden border-2 border-slate-700 bg-slate-800 shadow-2xl">
      <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-contain bg-slate-950" />
      {showCamOff && (
        <div className="absolute inset-0 bg-slate-800 flex items-center justify-center">
          <span className="text-slate-500 text-xs">Cam off</span>
        </div>
      )}
    </div>
  )
}
