import VideoTile from './VideoTile'
import { PeopleIcon } from './icons'

/** onRemove: given only when we are the host. */
export default function VideoGrid({ participants, onRemove }) {
  if (participants.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-center">
        <div className="w-20 h-20 bg-slate-800 rounded-full flex items-center justify-center">
          <PeopleIcon className="w-9 h-9 text-slate-600" />
        </div>
        <p className="text-slate-400 font-medium">Waiting for others…</p>
        <p className="text-slate-600 text-sm max-w-xs">Share the room link from the home page to invite people</p>
      </div>
    )
  }

  return (
    // One column on phones (side-by-side tiles would make a shared screen
    // unreadably small), two on wider screens; rows share the height.
    <div className={`grid grid-cols-1 auto-rows-fr ${participants.length > 1 ? 'sm:grid-cols-2' : ''} gap-3 h-full`}>
      {participants.map(({ peerId, stream, state, host }) => (
        <VideoTile key={peerId} stream={stream} peerId={peerId} state={state} host={host} onRemove={onRemove} />
      ))}
    </div>
  )
}
