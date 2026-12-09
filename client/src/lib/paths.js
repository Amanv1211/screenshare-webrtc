// Vite's `base` (always ends in '/'): '/' locally, e.g. '/video-call/' behind
// a reverse proxy. Every in-app link, fetch and socket URL goes through here so
// the app works under any prefix.
const BASE = import.meta.env.BASE_URL

/** Path inside the app, e.g. appPath('room') → '/video-call/room'. */
export const appPath = (path = '') => BASE + path.replace(/^\/+/, '')
