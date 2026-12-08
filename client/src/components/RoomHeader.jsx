import { CameraIcon } from './icons'

export default function RoomHeader({ roomId, participantCount }) {
  return (
    <header className="flex items-center justify-between px-5 py-3 bg-slate-900/90 backdrop-blur-sm border-b border-slate-800 z-10">
      <div className="flex items-center gap-2.5">
        <div className="w-7 h-7 bg-blue-600 rounded-lg flex items-center justify-center">
          <CameraIcon className="w-3.5 h-3.5 text-white" />
        </div>
        <span className="text-white font-semibold text-sm">VideoCall</span>
        <span className="text-slate-500 text-xs font-mono">·&nbsp;{roomId.slice(0, 10)}</span>
      </div>
      <div className="flex items-center gap-1.5 bg-slate-800 rounded-full px-3 py-1">
        <span className="w-1.5 h-1.5 rounded-full bg-green-400" />
        <span className="text-slate-300 text-xs">
          {participantCount} participant{participantCount !== 1 ? 's' : ''}
        </span>
      </div>
    </header>
  )
}
