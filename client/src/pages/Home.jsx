import { useState } from 'react'
import logo from '../assets/brand/policyx-logo-tagline.png'
import DeviceSetup from '../components/DeviceSetup'
import RecordingsList from '../components/RecordingsList'
import { useServerInfo } from '../hooks/useServerInfo'
import { createRoom as requestRoom, roomUrl } from '../lib/api'
import { saveHostKey } from '../lib/identity'
import { isRoomLinkExpired, parseRoomLink, roomLinkFromInput } from '../lib/ids'

// Opened on this machine itself: "localhost" means nothing to other devices.
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/

export default function Home() {
  const info = useServerInfo()
  // Host for links sent to OTHER devices. Normally the address this page was
  // opened at (a name or IP others can reach, and the one the certificate is
  // for); only when opened as localhost, the server's LAN address instead.
  // You yourself stay on the address you opened: moving from localhost to
  // http://<LAN-IP> would turn this page insecure and switch off your mic.
  const serverHost =
    LOOPBACK.test(window.location.hostname) && info && info.localIp !== 'localhost'
      ? `${info.localIp}:${info.port}`
      : window.location.host
  const canInstallCert = window.location.protocol === 'https:' && Boolean(info?.caCert)
  const [showSetup, setShowSetup] = useState(() => window.location.hash === '#setup')
  const [roomLink, setRoomLink] = useState(null) // signed link of the room just created
  const [joinInput, setJoinInput] = useState('')
  const [creating, setCreating] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const shareUrl = roomLink && roomUrl(roomLink, serverHost)
  const expiresAt = roomLink && parseRoomLink(roomLink).expiresAt
  // Browsers only allow camera/mic on https:// or localhost, so an http://
  // link to a LAN IP opens with no mic on the other device.
  const shareLinkInsecure = window.location.protocol === 'http:' && serverHost !== window.location.host

  async function createRoom() {
    setCreating(true)
    setError('')
    try {
      const { room, hostKey } = await requestRoom()
      // This browser created the room, so it's the host: it can remove people.
      saveHostKey(parseRoomLink(room).roomId, hostKey)
      setRoomLink(room)
    } catch {
      setError('Could not create a room — please try again')
    } finally {
      setCreating(false)
    }
  }

  // Rooms can only be joined with their full signed link (a short code alone
  // would be guessable), so this takes a pasted link.
  function joinRoom() {
    if (!joinInput.trim()) { setError('Paste the room link you were sent'); return }
    const link = roomLinkFromInput(joinInput)
    if (!link) { setError("That isn't a room link — paste the whole link"); return }
    if (isRoomLinkExpired(parseRoomLink(link))) { setError('That room link has expired — ask for a new one'); return }
    window.location.href = roomUrl(link)
  }

  async function copyLink() {
    await navigator.clipboard.writeText(shareUrl)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="min-h-screen bg-linear-to-br from-slate-50 via-white to-brand-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md">
        {/* Brand */}
        <div className="text-center mb-8">
          <img src={logo} alt="PolicyX.com: Insurance Experts, No Gimmicks." className="w-56 sm:w-64 h-auto mx-auto mb-6" />
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Screen Share</h1>
          <p className="text-slate-500 mt-1 text-sm">Video calls and screen sharing for the PolicyX team</p>
        </div>

        {/* Card */}
        <div className="bg-white rounded-2xl shadow-xl shadow-slate-200/60 border border-slate-100 p-8 space-y-5">

          {/* Create */}
          <button
            onClick={createRoom}
            disabled={creating}
            className="w-full flex items-center justify-center gap-2 bg-brand-600 hover:bg-brand-700 active:bg-brand-800 text-white font-semibold py-3.5 rounded-xl transition-all disabled:opacity-60 shadow-xs shadow-brand-200"
          >
            {creating
              ? <span className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
              : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                </svg>
            }
            {creating ? 'Creating…' : 'Create New Room'}
          </button>

          {/* Share panel */}
          {shareUrl && (
            <div className="bg-brand-50 border border-brand-100 rounded-xl p-4 space-y-3">
              <p className="text-xs font-semibold text-brand-600 uppercase tracking-widest">Room created</p>
              <p className="text-xs text-slate-500">
                Only people with this link can join. New people can join until{' '}
                {new Date(expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}; anyone already
                in the call can stay as long as they like.
              </p>
              <div className="flex items-center gap-2 bg-white border border-brand-100 rounded-lg px-3 py-2.5">
                <span className="flex-1 text-xs text-gray-500 truncate font-mono">{shareUrl}</span>
                <button
                  onClick={copyLink}
                  className={`text-xs font-semibold px-2.5 py-1 rounded-lg transition-colors whitespace-nowrap ${
                    copied ? 'bg-green-100 text-green-700' : 'bg-brand-100 text-brand-700 hover:bg-brand-200'
                  }`}
                >
                  {copied ? 'Copied!' : 'Copy link'}
                </button>
              </div>
              {shareLinkInsecure && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5 leading-relaxed">
                  This is an <span className="font-mono">http://</span> link, so on other devices the browser will block
                  the camera and mic (they'll only be able to watch and listen). Run the server with HTTPS for
                  two-way audio. See the README.
                </p>
              )}
              <button
                onClick={() => (window.location.href = roomUrl(roomLink))}
                className="w-full flex items-center justify-center gap-1.5 bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold py-2.5 rounded-lg transition-colors"
              >
                Enter Room
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                </svg>
              </button>
            </div>
          )}

          {/* Divider */}
          <div className="flex items-center gap-3">
            <div className="flex-1 border-t border-slate-200" />
            <span className="text-xs text-slate-400 font-medium">or join existing</span>
            <div className="flex-1 border-t border-slate-200" />
          </div>

          {/* Join */}
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={joinInput}
                onChange={e => { setJoinInput(e.target.value); setError('') }}
                onKeyDown={e => e.key === 'Enter' && joinRoom()}
                placeholder="Paste a room link"
                className={`flex-1 border rounded-xl px-4 py-3 text-sm outline-hidden transition-all placeholder:text-slate-300 text-gray-800 ${
                  error ? 'border-red-300 bg-red-50 focus:ring-2 focus:ring-red-200' : 'border-slate-200 focus:border-brand-400 focus:ring-2 focus:ring-brand-100'
                }`}
              />
              <button
                onClick={joinRoom}
                className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-5 rounded-xl transition-colors text-sm whitespace-nowrap"
              >
                Join
              </button>
            </div>
            {error && <p className="text-xs text-red-500 pl-1">{error}</p>}
          </div>

        </div>

        <RecordingsList />

        {/* Private certificate: each device installs it once (see DeviceSetup) */}
        {canInstallCert && (
          <div className="mt-5 space-y-3">
            <p className="text-center text-xs text-slate-400 leading-relaxed px-4">
              Seeing a security warning, or can't join from Safari or an iPhone?{' '}
              <button onClick={() => setShowSetup((v) => !v)} className="font-semibold text-brand-600 hover:underline">
                {showSetup ? 'Hide' : 'Set up this device'}
              </button>
            </p>
            {showSetup && <DeviceSetup />}
          </div>
        )}

        <p className="mt-8 text-center text-xs text-slate-400">
          For PolicyX staff ·{' '}
          <a href="https://www.policyx.com" target="_blank" rel="noopener noreferrer" className="hover:text-brand-600">
            policyx.com
          </a>
        </p>
      </div>
    </div>
  )
}
