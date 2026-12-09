import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchIceServers } from '../lib/api'
import { isRoomId } from '../lib/ids'
import { appPath } from '../lib/paths'
import { PeerMesh } from '../lib/peer-mesh'
import { SignalingClient } from '../lib/signaling'

/** Camera+mic, then mic only, then nothing (screen share still works). */
async function getUserMediaWithFallback() {
  for (const constraints of [{ video: true, audio: true }, { video: false, audio: true }]) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints)
    } catch { /* try the next option */ }
  }
  return null
}

const stopTracks = (stream) => stream?.getTracks().forEach((t) => t.stop())

/**
 * Everything about being in a call: signaling, peer connections and local
 * media. The page only renders what this returns.
 *
 * @param {string} roomId
 * @param {{ notify: (message: string) => void }} options
 */
export function useCall(roomId, { notify }) {
  const [phase, setPhase] = useState('lobby') // lobby → joining → joined
  const [localStream, setLocalStream] = useState(null)
  const [screenStream, setScreenStream] = useState(null)
  const [micOn, setMicOn] = useState(false)
  const [camOn, setCamOn] = useState(false)
  const [remoteStreams, setRemoteStreams] = useState({}) // peerId → MediaStream

  const meshRef = useRef(null)
  const signalingRef = useRef(null)
  const localRef = useRef(null)
  const screenRef = useRef(null)
  const notifyRef = useRef(notify)
  useEffect(() => { notifyRef.current = notify })

  // ── Connect to the room as soon as the page opens ──────────
  useEffect(() => {
    if (!isRoomId(roomId)) {
      notifyRef.current('Invalid room ID')
      return
    }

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
        onPeerClosed: (peerId) =>
          setRemoteStreams((prev) => {
            if (!(peerId in prev)) return prev
            const next = { ...prev }
            delete next[peerId]
            return next
          }),
      })
      // In case the user joined while the config was loading.
      mesh.setLocalStream(localRef.current)
      mesh.setScreenTrack(screenRef.current?.getVideoTracks()[0] ?? null)

      let wasConnected = false
      let refused = false // the server said why (e.g. room full); keep that message
      signaling = new SignalingClient(roomId, {
        onStatus: (status) => {
          if (status === 'reconnecting') notifyRef.current('Connection lost — reconnecting…')
          if (status === 'connected' && wasConnected) notifyRef.current('Reconnected')
          if (status === 'disconnected' && !refused)
            notifyRef.current('Disconnected from the server. Refresh to try again.')
          if (status === 'connected') wasConnected = true
        },
        onMessage: (msg) => {
          switch (msg.type) {
            case 'init':
              // A reconnect re-joins with a new peer ID, and everyone else
              // has already dropped our old one: start the mesh over.
              mesh.removeAllPeers()
              msg.peers.forEach((id) => mesh.addPeer(id, false))
              break
            case 'peer_joined': mesh.addPeer(msg.peerId, true); break
            case 'peer_left': mesh.removePeer(msg.peerId); break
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
    }
  }, [roomId])

  // ── Actions ────────────────────────────────────────────────
  const join = useCallback(async () => {
    setPhase('joining')
    const stream = await getUserMediaWithFallback()
    if (!stream) notifyRef.current('No camera/mic found — screen share still available')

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

    let stream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    } catch {
      return // user cancelled the picker
    }
    const track = stream.getVideoTracks()[0]
    track.addEventListener('ended', stopShare) // "Stop sharing" in the browser UI

    screenRef.current = stream
    setScreenStream(stream)
    meshRef.current?.setScreenTrack(track)
  }, [stopShare])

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
    previewStream: screenStream ?? localStream,
    remoteStreams,
    join,
    toggleMic,
    toggleCam,
    toggleShare,
    leave,
  }
}
