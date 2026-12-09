import VideoTile from './VideoTile'
import { PeopleIcon } from './icons'

export default function VideoGrid({ participants }) {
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
    <div className={`grid ${participants.length <= 1 ? 'grid-cols-1' : 'grid-cols-2'} gap-3 h-full`}>
      {participants.map(({ peerId, stream, state }) => (
        <VideoTile key={peerId} stream={stream} peerId={peerId} state={state} />
      ))}
    </div>
  )
}
