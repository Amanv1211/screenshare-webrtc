import { appPath } from '../lib/paths'
import { RemoveUserIcon } from './icons'

/** Shown after the host removed us from the call. */
export default function RemovedDialog() {
  return (
    <div className="absolute inset-0 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center z-20 p-6">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-8 text-center">
        <div className="w-16 h-16 bg-red-50 rounded-2xl flex items-center justify-center mx-auto mb-5">
          <RemoveUserIcon className="w-8 h-8 text-red-600" />
        </div>
        <h2 className="text-xl font-bold text-gray-900 mb-2">You were removed from the call</h2>
        <p className="text-slate-500 text-sm mb-6">
          The host removed you. If you think this was a mistake, ask the host.
        </p>
        <a
          href={appPath()}
          className="block w-full bg-brand-600 hover:bg-brand-700 text-white font-semibold py-3 rounded-xl transition-colors"
        >
          Back to home
        </a>
      </div>
    </div>
  )
}
