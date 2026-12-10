import ScreenStage from './ScreenStage'
import SelfTile from './SelfTile'
import VideoTile from './VideoTile'
import { PeopleIcon } from './icons'

// While someone presents: every camera in one strip, on the left (a row under
// the screen on a phone held upright, where a column would be too narrow),
// and the screen in the rest, about 80%.
const STRIP =
  'flex flex-row sm:flex-col gap-2 shrink-0 h-24 sm:h-full sm:w-1/5 sm:min-w-36 overflow-x-auto overflow-y-hidden sm:overflow-x-hidden sm:overflow-y-auto'
const STRIP_TILE = 'aspect-video shrink-0 h-full sm:h-auto sm:w-full'

/**
 * @param {{ participants, onRemove?, presenter?, self?: { stream, camOn }, onStopShare? }} props
 *   onRemove: given only when we are the host.
 *   presenter: who is presenting a screen (see useCall), or null for the plain grid.
 *   self: our own camera, shown in the strip while someone presents.
 */
export default function VideoGrid({ participants, onRemove, presenter = null, self = null, onStopShare }) {
  const presenting = presenter !== null

  if (!presenting && participants.length === 0) {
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

  // The tiles keep the same parent element in both layouts, so switching
  // doesn't recreate them (that would restart everyone's video and sound).
  return (
    <div className={presenting ? 'h-full flex flex-col-reverse sm:flex-row gap-3' : 'h-full'}>
      <div
        aria-label={presenting ? 'Cameras' : undefined}
        className={
          presenting
            ? STRIP
            : // One column on phones, two on wider screens; rows share the height.
              `grid grid-cols-1 auto-rows-fr ${participants.length > 1 ? 'sm:grid-cols-2' : ''} gap-3 h-full`
        }
      >
        {presenting && self && <SelfTile key="self" stream={self.stream} camOn={self.camOn} className={STRIP_TILE} />}
        {participants.map(({ peerId, stream, state, host }) => (
          <VideoTile
            key={peerId}
            stream={stream}
            peerId={peerId}
            state={state}
            host={host}
            onRemove={onRemove}
            compact={presenting}
            className={presenting ? STRIP_TILE : ''}
          />
        ))}
      </div>
      {presenting && <ScreenStage presenter={presenter} onStopShare={onStopShare} />}
    </div>
  )
}
