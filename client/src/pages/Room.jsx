import { useState } from 'react'
import Controls from '../components/Controls'
import JoinDialog from '../components/JoinDialog'
import LocalPreview from '../components/LocalPreview'
import RemovedDialog from '../components/RemovedDialog'
import RoomHeader from '../components/RoomHeader'
import Toast from '../components/Toast'
import VideoGrid from '../components/VideoGrid'
import { useCall } from '../hooks/useCall'
import { useToast } from '../hooks/useToast'
import { parseRoomLink } from '../lib/ids'

export default function Room() {
  // Read once: while in the call the address bar gets renewed links for the
  // same room (see useCall), which must not restart the call.
  const [roomLink] = useState(() => new URLSearchParams(window.location.search).get('session_id') ?? '')
  const shortId = parseRoomLink(roomLink)?.shortId ?? '—'
  const [toast, notify] = useToast()
  const call = useCall(roomLink, { notify })

  const joined = call.phase === 'joined'
  const removed = call.phase === 'removed'
  const participantCount = call.participants.length + (joined ? 1 : 0)

  return (
    // h-dvh: the visible height on phones, where h-screen (100vh) is taller
    // than the screen and pushes the controls under the browser's toolbar.
    <div className="h-dvh flex flex-col bg-slate-900 relative overflow-hidden">
      <RoomHeader
        roomId={shortId}
        participantCount={participantCount}
        isHost={joined && call.isHost}
        recordingSince={joined ? call.recording.since : null}
      />

      <main className="flex-1 p-4 overflow-hidden relative">
        <VideoGrid
          participants={call.participants}
          onRemove={call.isHost ? call.kick : undefined}
          presenter={call.presenter}
          self={joined ? { stream: call.localStream, camOn: call.camOn } : null}
          onStopShare={call.toggleShare}
        />
        {/* While someone presents, our camera is in the strip instead. */}
        {joined && !call.presenter && <LocalPreview stream={call.localStream} showCamOff={!call.camOn} />}
      </main>

      {joined && (
        <Controls
          micOn={call.micOn}
          camOn={call.camOn}
          sharing={call.sharing}
          shareUnavailable={call.shareUnavailable}
          shareBlockedBy={call.shareBlockedBy}
          onToggleMic={call.toggleMic}
          onToggleCam={call.toggleCam}
          onShare={call.toggleShare}
          // Host only, on desktop browsers that can record.
          recording={call.isHost && call.recording.available ? call.recording.state : null}
          onRecord={call.toggleRecording}
          onEnd={call.leave}
        />
      )}

      {toast && <Toast message={toast} />}

      {!joined && !removed && <JoinDialog roomId={shortId} joining={call.phase === 'joining'} onJoin={call.join} />}
      {removed && <RemovedDialog />}
    </div>
  )
}
