import { useServerInfo } from '../hooks/useServerInfo'
import { mediaAllowedHere } from '../lib/media'
import { appPath } from '../lib/paths'
import { CameraIcon, PlayIcon, Spinner } from './icons'

export default function JoinDialog({ roomId, joining, onJoin }) {
  const mediaOk = mediaAllowedHere()
  const info = useServerInfo()
  const canInstallCert = window.location.protocol === 'https:' && Boolean(info?.caCert)
  return (
    <div className="absolute inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center z-20 p-6">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-8 text-center">
        <div className="w-16 h-16 bg-brand-50 rounded-2xl flex items-center justify-center mx-auto mb-5">
          <CameraIcon className="w-8 h-8 text-brand-600" />
        </div>
        <h2 className="text-xl font-bold text-gray-900 mb-1">Ready to join?</h2>
        <p className="text-slate-400 text-sm mb-2">
          Room <span className="font-mono text-slate-600 bg-slate-50 px-1.5 py-0.5 rounded-sm">{roomId}</span>
        </p>
        {mediaOk ? (
          <p className="text-slate-400 text-xs mb-6">Your browser will ask to use your camera and mic. Both are optional.</p>
        ) : (
          <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded-lg text-xs text-left p-3 mb-6">
            This link isn't secure (<span className="font-mono">http://</span>), so your browser won't let this page use
            your camera or mic, and others won't hear you. You can still join to watch and listen. Ask for the{' '}
            <span className="font-mono">https://</span> link.
          </p>
        )}
        <button
          onClick={onJoin}
          disabled={joining}
          className="w-full flex items-center justify-center gap-2 bg-brand-600 hover:bg-brand-700 text-white font-semibold py-3.5 rounded-xl transition-colors disabled:opacity-60"
        >
          {joining ? <Spinner /> : <PlayIcon />}
          {joining ? 'Joining…' : 'Join Call'}
        </button>
        <a href={appPath()} className="block mt-3 w-full text-slate-400 hover:text-slate-600 text-sm py-2 transition-colors">
          ← Back to home
        </a>
        {canInstallCert && (
          <p className="mt-2 text-xs text-slate-400 leading-relaxed">
            Security warning, or stuck joining on Safari/iPhone?{' '}
            <a href={appPath() + '#setup'} className="font-semibold text-brand-600 hover:underline">Set up this device</a>
          </p>
        )}
      </div>
    </div>
  )
}
