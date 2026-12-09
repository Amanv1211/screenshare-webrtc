// Getting the camera, mic and screen, with a clear message for every way it
// can fail. Browsers only expose these on https:// pages and on localhost.

const INSECURE =
  'Camera and mic only work on a secure https:// link — you can still watch and listen'

// Secure page but no camera API: typically a link opened inside an app
// (WhatsApp, Instagram, Facebook…) whose built-in browser can't use it.
const UNSUPPORTED_BROWSER =
  "This browser can't use the camera or mic. If you opened the link from an app, open it in Chrome or Safari instead."

/** Phones and tablets have no screen capture in any browser. */
export const canShareScreen = () => Boolean(navigator.mediaDevices?.getDisplayMedia)

/** Short reason screen sharing can't work here, or null if it can. */
export const shareUnavailableReason = () => {
  if (canShareScreen()) return null
  return window.isSecureContext ? "Screen sharing isn't available on phones" : 'Screen sharing needs a secure https:// link'
}

/** "Camera blocked", "No mic found", ... for one device. */
function deviceProblem(error, device) {
  const Device = device[0].toUpperCase() + device.slice(1)
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `${Device} blocked`
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `No ${device} found`
    case 'NotReadableError':
    case 'AbortError':
      return `${Device} is in use by another app`
    default:
      return `${Device} unavailable`
  }
}

/** Neither camera nor mic could be started. */
function bothProblem(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return "Camera and mic are blocked — allow them in this site's settings (the icon next to the address), then rejoin. You can still watch and listen."
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `No camera or mic found — you can still ${canShareScreen() ? 'watch, listen and share your screen' : 'watch and listen'}`
    case 'NotReadableError':
    case 'AbortError':
      return 'Camera and mic are in use by another app — close it, then rejoin'
    default:
      return "Couldn't start camera or mic — you can still watch and listen"
  }
}

/**
 * Camera + mic, else mic only, else camera only.
 * @returns {Promise<{ stream: MediaStream | null, problem: string | null }>}
 *   `problem` is a user-facing note when anything was missing.
 */
export async function getLocalMedia() {
  const md = navigator.mediaDevices
  if (!md?.getUserMedia) {
    return { stream: null, problem: window.isSecureContext ? UNSUPPORTED_BROWSER : INSECURE }
  }

  let bothError
  try {
    return { stream: await md.getUserMedia({ video: true, audio: true }), problem: null }
  } catch (e) { bothError = e }

  let micError
  try {
    const stream = await md.getUserMedia({ audio: true })
    return { stream, problem: `${deviceProblem(bothError, 'camera')} — joined with mic only` }
  } catch (e) { micError = e }

  try {
    const stream = await md.getUserMedia({ video: true })
    return { stream, problem: `${deviceProblem(micError, 'mic')} — others can see you but not hear you` }
  } catch { /* nothing usable */ }

  return { stream: null, problem: bothProblem(micError) }
}

/**
 * Ask the user to pick a screen/window/tab.
 * @returns {Promise<{ stream: MediaStream | null, problem: string | null }>}
 *   Both null when the user simply cancelled the picker.
 */
export async function getScreen() {
  const md = navigator.mediaDevices
  if (!md?.getDisplayMedia) {
    return {
      stream: null,
      // Phones (Android Chrome, every iOS browser) have no getDisplayMedia
      // at all; only native apps can capture a phone's screen.
      problem: window.isSecureContext
        ? "Phones and tablets can't share their screen from a browser — share from a computer. You can still watch others' screens here."
        : 'Screen sharing only works on a secure https:// link',
    }
  }
  try {
    return { stream: await md.getDisplayMedia({ video: true, audio: false }), problem: null }
  } catch (e) {
    // NotAllowedError here means the user closed the picker: not an error.
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') return { stream: null, problem: null }
    return { stream: null, problem: "Couldn't start screen sharing" }
  }
}

/** Whether this page can use camera/mic at all (https:// or localhost). */
export const mediaAllowedHere = () => window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia)
