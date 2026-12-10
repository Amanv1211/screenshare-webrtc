function Icon({ className = 'w-5 h-5', strokeWidth = 2, children }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      {Array.isArray(children)
        ? children.map((d) => <path key={d} strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} d={d} />)
        : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} d={children} />}
    </svg>
  )
}

const CAMERA = 'M15 10l4.553-2.069A1 1 0 0121 8.82v6.36a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z'

export const CameraIcon = (p) => <Icon {...p}>{CAMERA}</Icon>
export const CameraOffIcon = (p) => <Icon {...p}>{`${CAMERA}M3 3l18 18`}</Icon>
export const MicIcon = (p) => (
  <Icon {...p}>M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z</Icon>
)
export const MicOffIcon = (p) => (
  <Icon {...p}>M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v1M3 3l18 18</Icon>
)
export const ScreenIcon = (p) => (
  <Icon {...p}>M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z</Icon>
)
export const PhoneOffIcon = (p) => (
  <Icon {...p}>M16 8l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2M5 3a2 2 0 00-2 2v1c0 8.284 6.716 15 15 15h1a2 2 0 002-2v-3.28a1 1 0 00-.684-.948l-4.493-1.498a1 1 0 00-1.21.502l-1.13 2.257a11.042 11.042 0 01-5.516-5.517l2.257-1.128a1 1 0 00.502-1.21L9.228 3.683A1 1 0 008.279 3H5z</Icon>
)
export const PeopleIcon = (p) => (
  <Icon strokeWidth={1.5} {...p}>M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z</Icon>
)
export const PlayIcon = (p) => (
  <Icon {...p}>{[
    'M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z',
    'M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  ]}</Icon>
)
export const PlusIcon = (p) => <Icon strokeWidth={2.5} {...p}>M12 4v16m8-8H4</Icon>
export const ArrowRightIcon = (p) => <Icon {...p}>M13 7l5 5m0 0l-5 5m5-5H6</Icon>

export const Spinner = () => (
  <span className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
)
export const RemoveUserIcon = (p) => (
  <Icon {...p}>M13 7a4 4 0 11-8 0 4 4 0 018 0zM9 14a6 6 0 00-6 6v1h12v-1a6 6 0 00-6-6zM21 12h-6</Icon>
)
export const StarIcon = (p) => (
  <Icon {...p}>M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z</Icon>
)
export const RecordIcon = ({ className = 'w-5 h-5', recording = false }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
    {recording ? <rect x="8.5" y="8.5" width="7" height="7" rx="1.5" fill="currentColor" /> : <circle cx="12" cy="12" r="4.5" fill="currentColor" />}
  </svg>
)
