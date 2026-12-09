import { appPath } from '../lib/paths'
import { CameraIcon, PlayIcon, Spinner } from './icons'

export default function JoinDialog({ roomId, joining, onJoin }) {
  return (
    <div className="absolute inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center z-20 p-6">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-8 text-center">
        <div className="w-16 h-16 bg-blue-50 rounded-2xl flex items-center justify-center mx-auto mb-5">
          <CameraIcon className="w-8 h-8 text-blue-600" />
        </div>
        <h2 className="text-xl font-bold text-gray-900 mb-1">Ready to join?</h2>
        <p className="text-slate-400 text-sm mb-2">
          Room <span className="font-mono text-slate-600 bg-slate-50 px-1.5 py-0.5 rounded-sm">{roomId}</span>
        </p>
        <p className="text-slate-400 text-xs mb-6">Camera and mic are optional — you can still screen share without them.</p>
        <button
          onClick={onJoin}
          disabled={joining}
          className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3.5 rounded-xl transition-colors disabled:opacity-60"
        >
          {joining ? <Spinner /> : <PlayIcon />}
          {joining ? 'Joining…' : 'Join Call'}
        </button>
        <a href={appPath()} className="block mt-3 w-full text-slate-400 hover:text-slate-600 text-sm py-2 transition-colors">
          ← Back to home
        </a>
      </div>
    </div>
  )
}
