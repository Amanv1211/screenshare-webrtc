import { CameraIcon, CameraOffIcon, MicIcon, MicOffIcon, PhoneOffIcon, RecordIcon, ScreenIcon } from './icons'

/**
 * recording: shown to the host only (null hides the button):
 *   'off' | 'starting' | 'on' | 'saving'.
 */
export default function Controls({ micOn, camOn, sharing, shareUnavailable, shareBlockedBy = null, recording = null, onToggleMic, onToggleCam, onShare, onRecord, onEnd }) {
  return (
    <div className="bg-white border-t border-slate-100 px-6 py-4 shadow-[0_-4px_24px_rgba(0,0,0,0.06)]">
      <div className="flex items-center justify-center gap-3">
        <ControlButton
          on={micOn}
          onLabel="Mute"
          offLabel="Unmute"
          offRing="ring-red-200"
          onClick={onToggleMic}
          icon={micOn ? <MicIcon /> : <MicOffIcon className="w-5 h-5 text-red-500" />}
        />
        <ControlButton
          on={camOn}
          onLabel="Camera off"
          offLabel="Camera on"
          offRing="ring-red-200"
          onClick={onToggleCam}
          icon={camOn ? <CameraIcon /> : <CameraOffIcon className="w-5 h-5 text-red-500" />}
        />
        <ControlButton
          on={!sharing}
          // Phones / http:// pages can't share a screen, and only one person
          // presents at a time: dimmed, and tapping explains why.
          dimmed={Boolean(shareUnavailable || shareBlockedBy)}
          onLabel={shareUnavailable ?? (shareBlockedBy ? `${shareBlockedBy} is presenting` : 'Share screen')}
          offLabel="Stop sharing"
          offRing="ring-brand-200"
          offBg="bg-brand-50"
          offText="text-brand-600"
          onClick={onShare}
          icon={<ScreenIcon className={`w-5 h-5 ${sharing ? 'text-brand-600' : 'text-slate-600'}`} />}
        />
        {recording !== null && (
          <ControlButton
            on={recording === 'off'}
            dimmed={recording === 'starting' || recording === 'saving'}
            onLabel="Record the call"
            offLabel={recording === 'saving' ? 'Saving the recording…' : recording === 'starting' ? 'Starting…' : 'Stop recording'}
            offRing="ring-red-200"
            onClick={recording === 'starting' || recording === 'saving' ? undefined : onRecord}
            icon={<RecordIcon recording={recording !== 'off'} className={`w-5 h-5 ${recording === 'off' ? 'text-red-500' : 'text-red-600'}`} />}
          />
        )}
        <button
          onClick={onEnd}
          title="End call"
          className="p-3.5 bg-red-500 hover:bg-red-600 active:bg-red-700 text-white rounded-full transition-colors shadow-xs shadow-red-200 ml-2"
        >
          <PhoneOffIcon />
        </button>
      </div>
    </div>
  )
}

function ControlButton({ on, onLabel, offLabel, offRing, offBg = 'bg-red-50', offText = 'text-red-600', dimmed = false, onClick, icon }) {
  return (
    <button
      onClick={onClick}
      title={on ? onLabel : offLabel}
      aria-disabled={dimmed || undefined}
      className={`p-3.5 rounded-full transition-all ring-2 ${dimmed ? 'opacity-40' : ''} ${
        on
          ? 'bg-slate-100 hover:bg-slate-200 ring-transparent text-slate-600'
          : `${offBg} ${offText} ring-offset-1 ${offRing}`
      }`}
    >
      {icon}
    </button>
  )
}
