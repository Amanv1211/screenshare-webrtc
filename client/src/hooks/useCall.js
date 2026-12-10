import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchIceServers, roomUrl } from '../lib/api'
import { clientId, hostKeyFor } from '../lib/identity'
import { isRoomLinkExpired, parseRoomLink } from '../lib/ids'
import { getLocalMedia, getScreen, shareUnavailableReason } from '../lib/media'
import { appPath } from '../lib/paths'
import { PeerMesh } from '../lib/peer-mesh'
import { CallRecorder, pickMimeType, recordingSupported } from '../lib/recorder'
import { RecordingUpload } from '../lib/recording-upload'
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
  // peerId → { streamId → MediaStream }: their camera/mic, and their screen
  // when they present (told apart by the stream id the server announces).
  const [remoteStreams, setRemoteStreams] = useState({})
  const [peerStates, setPeerStates] = useState({}) // peerId → RTCPeerConnectionState
  const [myPeerId, setMyPeerId] = useState(null)
  const [hostIds, setHostIds] = useState([]) // who may remove people (the room's creator)
  // Who is presenting their screen, per the server: { peerId, streamId } or null.
  // One person at a time; the server decides.
  const [presenter, setPresenter] = useState(null)
  // peerId → the stream id their screen comes in (kept after they stop, so
  // that stream is never taken for their camera).
  const [screenIds, setScreenIds] = useState({})
  // When the call's recording started (ms, by this device's clock), or null. Everyone sees it.
  const [recordingSince, setRecordingSince] = useState(null)
  // Ours (host): 'off' → 'starting' (asked the server) → 'on' → 'saving' → 'off'.
  const [recordingState, setRecordingState] = useState('off')

  const meshRef = useRef(null)
  const signalingRef = useRef(null)
  const localRef = useRef(null)
  const screenRef = useRef(null) // our screen, while we present
  const pendingShareRef = useRef(null) // our screen, picked but waiting for the server's go-ahead
  const presenterRef = useRef(null)
  const stopShareRef = useRef(null) // stopShare, for the signaling handler (set up once per call)
  const recorderRef = useRef(null) // CallRecorder, from the Record click until it's saved
  const uploadRef = useRef(null)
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
    let myId = null
    const updatePresenter = (screen) => {
      presenterRef.current = screen
      setPresenter(screen)
      if (screen) setScreenIds((prev) => (prev[screen.peerId] === screen.streamId ? prev : { ...prev, [screen.peerId]: screen.streamId }))
    }

    ;(async () => {
      const iceServers = await fetchIceServers()
      if (disposed) return

      mesh = new PeerMesh({
        iceServers,
        send: (msg) => signaling?.send(msg),
        onRemoteStream: (peerId, stream) =>
          setRemoteStreams((prev) =>
            prev[peerId]?.[stream.id] === stream ? prev : { ...prev, [peerId]: { ...prev[peerId], [stream.id]: stream } },
          ),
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
      // Media was picked during Join. (Presenting needs the server's go-ahead,
      // so it can't have started yet.)
      mesh.setLocalStream(localRef.current)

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
              myId = msg.peerId
              setMyPeerId(msg.peerId)
              setHostIds(msg.hosts)
              updatePresenter(msg.screen)
              // A reconnect doesn't interrupt our recording: chunks go over HTTP.
              setRecordingSince(msg.recording === null ? null : Date.now() - msg.recording)
              // We were presenting and the connection dropped: the server
              // forgot (new peer id), so ask again. Denied → we stop.
              if (screenRef.current) signaling.send({ type: 'share_start', streamId: mesh.screenStreamId })
              break
            case 'screen':
              updatePresenter(msg.screen)
              // Our go-ahead: start sending the screen we picked.
              if (msg.screen?.peerId === myId && pendingShareRef.current) {
                const stream = pendingShareRef.current
                pendingShareRef.current = null
                screenRef.current = stream
                setScreenStream(stream)
                mesh.setScreenTrack(stream.getVideoTracks()[0])
              }
              break
            case 'share_denied':
              // Someone else got there first.
              if (pendingShareRef.current || screenRef.current) stopShareRef.current()
              notifyRef.current(msg.message)
              break
            case 'recording':
              setRecordingSince(msg.elapsedMs === null ? null : Date.now() - msg.elapsedMs)
              if (msg.elapsedMs !== null && !recorderRef.current) notifyRef.current('This call is being recorded')
              break
            case 'record_started': {
              // The server said yes: start recording, sending chunks as they come.
              const recorder = recorderRef.current
              if (uploadRef.current) break
              // Cancelled while asking: close the file the server just opened.
              if (!recorder) {
                new RecordingUpload({ id: msg.id, token: msg.token, onFatal: () => {} }).finish()
                break
              }
              uploadRef.current = new RecordingUpload({
                id: msg.id,
                token: msg.token,
                onFatal: (message) => {
                  notifyRef.current(message)
                  stopRecordingRef.current()
                },
              })
              try {
                recorder.start()
                setRecordingState('on')
                notifyRef.current('Recording started')
              } catch {
                notifyRef.current("This browser couldn't start recording.")
                stopRecordingRef.current()
              }
              break
            }
            case 'record_denied':
              recorderRef.current?.stop()
              recorderRef.current = null
              setRecordingState('off')
              notifyRef.current(msg.message)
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
              stopTracks(pendingShareRef.current)
              localRef.current = null
              screenRef.current = null
              pendingShareRef.current = null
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
      // Leaving without the Leave button: save what we can (the server keeps
      // what it got, and finishes the file on its own after a short wait).
      stopRecordingRef.current?.()
      setRecordingSince(null)
      signaling?.close()
      mesh?.close()
      meshRef.current = null
      signalingRef.current = null
      setPeerIds([])
      setPeerStates({})
      setMyPeerId(null)
      setHostIds([])
      presenterRef.current = null
      setPresenter(null)
      setScreenIds({})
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
    const wasPresenting = Boolean(screenRef.current || pendingShareRef.current)
    stopTracks(screenRef.current)
    stopTracks(pendingShareRef.current)
    screenRef.current = null
    pendingShareRef.current = null
    setScreenStream(null)
    meshRef.current?.setScreenTrack(null)
    // Frees the spot for someone else (the server ignores it if it wasn't ours).
    if (wasPresenting) signalingRef.current?.send({ type: 'share_stop' })
  }, [])
  useEffect(() => { stopShareRef.current = stopShare })

  const toggleShare = useCallback(async () => {
    if (screenRef.current || pendingShareRef.current) return stopShare()
    // One presenter at a time (the server enforces it; this just says so early).
    const current = presenterRef.current
    if (current) return notifyRef.current(`${current.peerId} is presenting. You can share your screen when they stop.`)
    if (!meshRef.current) return notifyRef.current('Still connecting to the call. Try again in a moment.')

    const { stream, problem } = await getScreen()
    if (problem) notifyRef.current(problem)
    if (!stream) return
    if (!meshRef.current) return stopTracks(stream) // left the call meanwhile
    // "Stop sharing" in the browser's own bar.
    stream.getVideoTracks()[0].addEventListener('ended', stopShare)
    // Ask the server first; the screen goes out on its go-ahead (see 'screen').
    pendingShareRef.current = stream
    signalingRef.current?.send({ type: 'share_start', streamId: meshRef.current.screenStreamId })
  }, [stopShare])

  /** Host only: stop recording and send the rest. Resolves once it's with the server (or given up). */
  const stopRecording = useCallback(async ({ timeoutMs } = {}) => {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    setRecordingState('saving')
    try {
      // The recorder hands over its last chunks (to uploadRef) before it resolves.
      await recorder.stop()
      const upload = uploadRef.current
      uploadRef.current = null
      await upload?.finish({ timeoutMs })
    } finally {
      setRecordingState('off')
    }
  }, [])
  const stopRecordingRef = useRef(stopRecording)
  useEffect(() => { stopRecordingRef.current = stopRecording })

  /** Host only: start or stop recording the call. */
  const toggleRecording = useCallback(() => {
    if (recorderRef.current) return stopRecording()
    if (!signalingRef.current || !meshRef.current) return notifyRef.current('Still connecting to the call. Try again in a moment.')
    let recorder
    try {
      // Now, in the click: browsers only start audio from a user gesture.
      recorder = new CallRecorder({
        onChunk: (blob) => uploadRef.current?.add(blob),
        onError: (message) => {
          notifyRef.current(`Recording stopped: ${message}`)
          stopRecording()
        },
      })
    } catch {
      return notifyRef.current("This browser can't record calls.")
    }
    recorderRef.current = recorder
    setRecordingState('starting') // re-renders, which hands it the scene
    // The server checks we're the host and starts the file (see 'record_started').
    signalingRef.current.send({ type: 'record_start', mimeType: pickMimeType() })
  }, [stopRecording])

  // Closing the tab mid-recording loses the last few seconds: ask first.
  useEffect(() => {
    if (recordingState === 'off') return
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [recordingState])

  /** Host only: remove someone from the call (the server checks we're host). */
  const kick = useCallback((peerId) => {
    signalingRef.current?.send({ type: 'kick', peerId })
  }, [])

  const leave = useCallback(async () => {
    // Save the end of our recording first (a few seconds at most).
    if (recorderRef.current) await stopRecording({ timeoutMs: 8000 })
    stopTracks(localRef.current)
    stopTracks(screenRef.current)
    stopTracks(pendingShareRef.current)
    signalingRef.current?.close()
    meshRef.current?.close()
    window.location.href = appPath()
  }, [stopRecording])

  // A peer's camera/mic: any stream of theirs that isn't their screen.
  const cameraOf = (peerId) =>
    Object.values(remoteStreams[peerId] ?? {}).find((stream) => stream.id !== screenIds[peerId]) ?? null
  const presenting = presenter !== null && presenter.peerId === myPeerId

  // What the recording shows: the call as everyone sees it (us first, by our
  // id, since "You" means nothing when watched later).
  const scene = {
    presenter:
      presenter === null
        ? null
        : {
            label: presenter.peerId,
            host: hostIds.includes(presenter.peerId),
            stream: presenting ? screenStream : (remoteStreams[presenter.peerId]?.[presenter.streamId] ?? null),
          },
    tiles: [
      ...(myPeerId ? [{ key: 'self', label: myPeerId, host: hostIds.includes(myPeerId), stream: localStream, videoOn: camOn }] : []),
      ...peerIds.map((peerId) => ({ key: peerId, label: peerId, host: hostIds.includes(peerId), stream: cameraOf(peerId) })),
    ],
  }
  // After every render, so the recording follows the call (cheap: it only
  // changes what's in view when someone or something changed).
  useEffect(() => { recorderRef.current?.setScene(scene) })

  return {
    phase,
    micOn,
    camOn,
    sharing: screenStream !== null,
    shareUnavailable: shareUnavailableReason(), // null, or why not (phone / not https)
    // Someone else is presenting, so we can't (one at a time): their peer id.
    shareBlockedBy: presenter !== null && !presenting ? presenter.peerId : null,
    localStream,
    isHost: myPeerId !== null && hostIds.includes(myPeerId),
    // Recording: `since` for everyone (ms, or null); the rest for the host.
    recording: {
      since: recordingSince,
      state: recordingState,
      available: recordingSupported(),
    },
    // Who is presenting a screen, or null. `stream` is their screen (ours when
    // `self`); null until it arrives.
    presenter:
      presenter === null
        ? null
        : presenting
          ? { self: true, peerId: presenter.peerId, host: hostIds.includes(presenter.peerId), stream: screenStream }
          : {
              self: false,
              peerId: presenter.peerId,
              host: hostIds.includes(presenter.peerId),
              stream: remoteStreams[presenter.peerId]?.[presenter.streamId] ?? null,
            },
    // Everyone else in the room; `stream` (camera/mic) is null until (unless) they send media.
    participants: peerIds.map((peerId) => ({
      peerId,
      host: hostIds.includes(peerId),
      stream: cameraOf(peerId),
      state: peerStates[peerId] ?? 'new',
    })),
    join,
    toggleMic,
    toggleCam,
    toggleShare,
    kick,
    toggleRecording,
    leave,
  }
}
