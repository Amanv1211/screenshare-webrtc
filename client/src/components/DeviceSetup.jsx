import { useState } from 'react'
import { appPath } from '../lib/paths'

// The server's HTTPS certificate comes from a private PolicyX authority.
// Until a device trusts it, every browser shows a security warning, and
// Safari (iPhone, iPad, Mac) also refuses the call connection even after
// "Visit this website". Installing the authority once per device fixes both.

const isFirefox = /Firefox\//.test(navigator.userAgent)

function detectPlatform() {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Android/.test(ua)) return 'android'
  if (isFirefox) return 'firefox' // Firefox keeps its own list on every computer
  if (/Windows/.test(ua)) return 'windows'
  if (/Macintosh/.test(ua)) return 'mac'
  return 'linux'
}

const PLATFORMS = {
  windows: {
    name: 'Windows (Edge, Chrome)',
    steps: [
      'Open the downloaded file and click Install Certificate….',
      'Choose Current User, then Next.',
      'Pick "Place all certificates in the following store", click Browse and choose Trusted Root Certification Authorities.',
      'Click Next, then Finish, and Yes to the security question.',
      'Close every browser window and open the link again.',
    ],
  },
  mac: {
    name: 'Mac (Safari, Chrome, Edge)',
    steps: [
      'Open the downloaded file. Keychain Access opens; add it to the "login" keychain.',
      'In Keychain Access, double-click "PolicyX Screen Share CA" and open Trust.',
      'Set "When using this certificate" to Always Trust, close the window and enter your password.',
      'Quit the browser (⌘Q) and open the link again.',
    ],
  },
  ios: {
    name: 'iPhone / iPad',
    steps: [
      'Open this page in Safari, tap Download certificate, then Allow.',
      'Open Settings → General → VPN & Device Management, tap "PolicyX Screen Share CA" and Install.',
      'Open Settings → General → About → Certificate Trust Settings and turn on "PolicyX Screen Share CA".',
      'Open the link again (in any browser).',
    ],
  },
  android: {
    name: 'Android',
    steps: [
      'Tap Download certificate.',
      'Open Settings and search for "CA certificate" (usually Security → More security settings → Encryption & credentials → Install a certificate).',
      'Choose CA certificate, tap Install anyway, and pick the downloaded "PolicyX-ScreenShare-CA" file.',
      'Open the link again in Chrome.',
    ],
  },
  firefox: {
    name: 'Firefox (any computer)',
    steps: [
      'Download the certificate.',
      'Open Settings → Privacy & Security, scroll to Certificates and click View Certificates….',
      'On the Authorities tab click Import…, pick the file and tick "Trust this CA to identify websites".',
      'Click OK and open the link again.',
    ],
  },
  linux: {
    name: 'Linux (Chrome)',
    steps: [
      'Download the certificate.',
      'Open chrome://certificate-manager, choose Local certificates → Custom → Installed by you, and click Import next to Trusted Certificates.',
      'Pick the file, then open the link again.',
    ],
  },
}

export default function DeviceSetup() {
  const [platform, setPlatform] = useState(detectPlatform)
  const { name, steps } = PLATFORMS[platform]

  return (
    <div className="text-left bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs text-slate-600">
      <p className="leading-relaxed">
        Do this <span className="font-semibold">once on each device</span>. It removes the security warning, and Safari
        (iPhone, iPad, Mac) needs it to join calls.
      </p>
      <a
        href={appPath('ca.crt')}
        download="PolicyX-ScreenShare-CA.crt"
        className="flex items-center justify-center gap-1.5 bg-brand-600 hover:bg-brand-700 text-white font-semibold py-2.5 rounded-lg transition-colors"
      >
        Download certificate
      </a>
      <label className="flex items-center gap-2">
        <span className="text-slate-400">Device:</span>
        <select
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
          className="flex-1 border border-slate-200 rounded-md px-2 py-1 bg-white text-slate-700"
        >
          {Object.entries(PLATFORMS).map(([key, p]) => <option key={key} value={key}>{p.name}</option>)}
        </select>
      </label>
      <ol className="list-decimal pl-5 space-y-1.5 leading-relaxed" aria-label={name}>
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
    </div>
  )
}
