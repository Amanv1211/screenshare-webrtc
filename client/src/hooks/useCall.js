import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchIceServers, roomUrl } from '../lib/api'
import { clientId, hostKeyFor } from '../lib/identity'
import { isRoomLinkExpired, parseRoomLink } from '../lib/ids'
import { getLocalMedia, getScreen, shareUnavailableReason } from '../lib/media'
import { appPath } from '../lib/paths'
import { PeerMesh } from '../lib/peer-mesh'
import { SignalingClient } from '../lib/signaling'

const stopTracks = (stream) => stream?.getTracks().forEach((t) => t.stop())

/**
 * Everything about being in a call: signaling, peer connections and local
 * media. The page only renders what this returns.
 *
 * @param {string} roomLink  signed room link from the URL (see lib/ids.js)
 * @param {{ notify: (message: string) => void }} options
 */
export function useCall(roomLink, { notify }) {
  const [phase, setPhase] = useState('lobby') // lobby → joining → joined (→ removed by the host)
  const [localStream, setLocalStream] = useState(null)
  const [screenStream, setScreenStream] = useState(null)
  const [micOn, setMicOn] = useState(false)
  const [camOn, setCamOn] = useState(false)
  // Who is in the room comes from the server, not from media: someone with no
  // camera/mic sends no tracks but must still show up.
  const [peerIds, setPeerIds] = useState([])
  const [remoteStreams, setRemoteStreams] = useState({}) // peerId → MediaStream
  const [peerStates, setPeerStates] = useState({}) // peerId → RTCPeerConnectionState
  const [myPeerId, setMyPeerId] = useState(null)
  const [hostIds, setHostIds] = useState([]) // who may remove people (the room's creator)

  const meshRef = useRef(null)
  const signalingRef = useRef(null)
  const localRef = useRef(null)
  const screenRef = useRef(null)
  const notifyRef = useRef(notify)
  useEffect(() => { notifyRef.current = notify })

  // The server has the final say (signature); this just explains early.
  // Checked once, on arrival: once we're in, the server renews the link.
  const [linkProblem] = useState(() => {
    const room = parseRoomLink(roomLink)
    if (!room) return "This room link isn't valid. Ask for a new link."
    return isRoomLinkExpired(room) ? 'This room link has expired. Ask for a new link.' : null
  })
  useEffect(() => {
    if (linkProblem) notifyRef.current(linkProblem)
  }, [linkProblem])

  // ── Connect to the room once the user has clicked Join ─────
  // Not earlier: (1) nobody should see or hear the call from the lobby, and
  // (2) browsers only autoplay remote audio after the user has interacted
  // with the page. A stream that arrives before the Join click stays paused
  // and silent, so the late joiner hears nothing.
  const inCall = phase === 'joined'
  useEffect(() => {
    if (!inCall || !parseRoomLink(roomLink)) return

    let disposed = false
    let mesh = null
    let signaling = null

    ;(async () => {
      const iceServers = await fetchIceServers()
      if (disposed) return

      mesh = new PeerMesh({
        iceServers,
        send: (msg) => signaling?.send(msg),
        onRemoteStream: (peerId, stream) =>
          setRemoteStreams((prev) => ({ ...prev, [peerId]: stream })),
        onPeerClosed: (peerId) => {
          // Gave up on this connection (or they left); if they're still in
          // the room the tile stays and says so.
          setPeerStates((prev) => ({ ...prev, [peerId]: 'closed' }))
          setRemoteStreams((prev) => {
            if (!(peerId in prev)) return prev
            const next = { ...prev }
            delete next[peerId]
            return next
          })
        },
        onConnectionState: (peerId, state) =>
          setPeerStates((prev) => ({ ...prev, [peerId]: state })),
      })
      // Media was picked during Join; screen share may have started meanwhile.
      mesh.setLocalStream(localRef.current)
      mesh.setScreenTrack(screenRef.current?.getVideoTracks()[0] ?? null)

      let wasConnected = false
      let refused = false // the server said why (e.g. room full); keep that message
      signaling = new SignalingClient(roomLink, {
        // Present only in the browser that created the room: makes us host.
        hostKey: hostKeyFor(parseRoomLink(roomLink).roomId),
        clientId: clientId(),
        onStatus: (status) => {
          // Never got in at all: on https that's usually the certificate
          // (Safari won't connect to one that was only clicked through).
          const cantConnect =
            window.location.protocol === 'https:'
              ? "Can't connect to the call. If you saw a security warning, leave the call and tap Set up this device on the home page."
              : "Can't connect to the call server."
          if (status === 'reconnecting')
            notifyRef.current(wasConnected ? 'Connection lost — reconnecting…' : cantConnect + ' Retrying…')
          if (status === 'connected' && wasConnected) notifyRef.current('Reconnected')
          if (status === 'disconnected' && !refused)
            notifyRef.current(wasConnected ? 'Disconnected from the server. Refresh to try again.' : cantConnect)
          if (status === 'connected') wasConnected = true
        },
        onMessage: (msg) => {
          // Keep the address bar on the newest link, so reloading or copying
          // the URL still works after the original link would have expired.
          if (msg.link) window.history.replaceState(window.history.state, '', roomUrl(msg.link))
          switch (msg.type) {
            case 'init':
              // A reconnect re-joins with a new peer ID, and everyone else
              // has already dropped our old one: start the mesh over.
              mesh.removeAllPeers()
              msg.peers.forEach((id) => mesh.addPeer(id, false))
              setPeerIds(msg.peers)
              setMyPeerId(msg.peerId)
              setHostIds(msg.hosts)
              break
            case 'peer_joined':
              mesh.addPeer(msg.peerId, true)
              setPeerIds((prev) => (prev.includes(msg.peerId) ? prev : [...prev, msg.peerId]))
              if (msg.host) setHostIds((prev) => [...prev, msg.peerId])
              break
            case 'peer_left':
              mesh.removePeer(msg.peerId)
              setPeerIds((prev) => prev.filter((id) => id !== msg.peerId))
              setHostIds((prev) => prev.filter((id) => id !== msg.peerId))
              break
            case 'kicked':
              // The host removed us. The server closes the socket (no retry);
              // leaving the 'joined' phase tears down the calls (see cleanup).
              refused = true
              stopTracks(localRef.current)
              stopTracks(screenRef.current)
              localRef.current = null
              screenRef.current = null
              setLocalStream(null)
              setScreenStream(null)
              setPhase('removed')
              break
            case 'link': break
            case 'error': refused = true; notifyRef.current(msg.message); break
            default: mesh.handleSignal(msg)
          }
        },
      })

      meshRef.current = mesh
      signalingRef.current = signaling
    })()

    return () => {
      disposed = true
      signaling?.close()
      mesh?.close()
      meshRef.current = null
      signalingRef.current = null
      setPeerIds([])
      setPeerStates({})
      setMyPeerId(null)
      setHostIds([])
    }
  }, [roomLink, inCall])

  // ── Actions ────────────────────────────────────────────────
  const join = useCallback(async () => {
    setPhase('joining')
    const { stream, problem } = await getLocalMedia()
    if (problem) notifyRef.current(problem)

    localRef.current = stream
    setLocalStream(stream)
    setMicOn(Boolean(stream?.getAudioTracks().length))
    setCamOn(Boolean(stream?.getVideoTracks().length))
    meshRef.current?.setLocalStream(stream)
    setPhase('joined')
  }, [])

  const toggleMic = useCallback(() => {
    const track = localRef.current?.getAudioTracks()[0]
    if (track) { track.enabled = !track.enabled; setMicOn(track.enabled) }
  }, [])

  const toggleCam = useCallback(() => {
    const track = localRef.current?.getVideoTracks()[0]
    if (track) { track.enabled = !track.enabled; setCamOn(track.enabled) }
  }, [])

  const stopShare = useCallback(() => {
    stopTracks(screenRef.current)
    screenRef.current = null
    setScreenStream(null)
    meshRef.current?.setScreenTrack(null)
  }, [])

  const toggleShare = useCallback(async () => {
    if (screenRef.current) return stopShare()

    const { stream, problem } = await getScreen()
    if (problem) notifyRef.current(problem)
    if (!stream) return
    const track = stream.getVideoTracks()[0]
    track.addEventListener('ended', stopShare) // "Stop sharing" in the browser UI

    screenRef.current = stream
    setScreenStream(stream)
    meshRef.current?.setScreenTrack(track)
  }, [stopShare])

  /** Host only: remove someone from the call (the server checks we're host). */
  const kick = useCallback((peerId) => {
    signalingRef.current?.send({ type: 'kick', peerId })
  }, [])

  const leave = useCallback(() => {
    stopTracks(localRef.current)
    stopTracks(screenRef.current)
    signalingRef.current?.close()
    meshRef.current?.close()
    window.location.href = appPath()
  }, [])

  return {
    phase,
    micOn,
    camOn,
    sharing: screenStream !== null,
    shareUnavailable: shareUnavailableReason(), // null, or why not (phone / not https)
    previewStream: screenStream ?? localStream,
    isHost: myPeerId !== null && hostIds.includes(myPeerId),
    // Everyone else in the room; `stream` is null until (unless) they send media.
    participants: peerIds.map((peerId) => ({
      peerId,
      host: hostIds.includes(peerId),
      stream: remoteStreams[peerId] ?? null,
      state: peerStates[peerId] ?? 'new',
    })),
    join,
    toggleMic,
    toggleCam,
    toggleShare,
    kick,
    leave,
  }
}
