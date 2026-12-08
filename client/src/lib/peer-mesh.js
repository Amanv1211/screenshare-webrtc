/**
 * One RTCPeerConnection per remote peer (full mesh), using the "perfect
 * negotiation" pattern so either side can renegotiate at any time.
 *
 * Framework-agnostic: React state lives in useCall; this class only talks to
 * WebRTC and reports remote streams through callbacks.
 */
export class PeerMesh {
  #peers = new Map() // peerId → { pc, polite, makingOffer, audioSender, videoSender }
  #iceServers
  #send
  #onRemoteStream
  #onPeerClosed
  #localStream = null // camera/mic
  #screenTrack = null

  constructor({ iceServers, send, onRemoteStream, onPeerClosed }) {
    this.#iceServers = iceServers
    this.#send = send
    this.#onRemoteStream = onRemoteStream
    this.#onPeerClosed = onPeerClosed
  }

  // ── Local media ───────────────────────────────────────────

  setLocalStream(stream) {
    this.#localStream = stream
    this.#syncAll()
  }

  /** Send `track` instead of the camera; pass null to go back to the camera. */
  setScreenTrack(track) {
    this.#screenTrack = track
    this.#syncAll()
  }

  #syncAll() {
    for (const peer of this.#peers.values()) this.#syncSenders(peer)
  }

  /** Make each peer's outgoing audio/video match the current local media. */
  #syncSenders(peer) {
    const audio = this.#localStream?.getAudioTracks()[0] ?? null
    const video = this.#screenTrack ?? this.#localStream?.getVideoTracks()[0] ?? null
    // Group the screen under the local stream when there is one, so the
    // remote side keeps audio and video together in a single MediaStream.
    const streams = this.#localStream ? [this.#localStream] : []
    peer.audioSender = this.#setTrack(peer.pc, peer.audioSender, audio, streams)
    peer.videoSender = this.#setTrack(peer.pc, peer.videoSender, video, streams)
  }

  #setTrack(pc, sender, track, streams) {
    if (sender) {
      if (sender.track !== track) sender.replaceTrack(track).catch((e) => console.warn(e))
      return sender
    }
    return track ? pc.addTrack(track, ...streams) : null
  }

  // ── Peers ─────────────────────────────────────────────────

  /** @param polite the polite side yields when both send offers at once */
  addPeer(peerId, polite) {
    if (this.#peers.has(peerId)) return
    const pc = new RTCPeerConnection({ iceServers: this.#iceServers })
    const peer = { pc, polite, makingOffer: false, audioSender: null, videoSender: null }
    this.#peers.set(peerId, peer)

    pc.ontrack = ({ track, streams }) => {
      this.#onRemoteStream(peerId, streams[0] ?? new MediaStream([track]))
    }

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true
        const offer = await pc.createOffer()
        if (pc.signalingState !== 'stable') return
        await pc.setLocalDescription(offer)
        this.#send({ type: 'offer', to: peerId, offer: pc.localDescription })
      } catch (e) {
        console.warn('negotiation failed', e)
      } finally {
        peer.makingOffer = false
      }
    }

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.#send({ type: 'candidate', to: peerId, candidate })
    }

    pc.onconnectionstatechange = () => {
      if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) this.removePeer(peerId)
    }

    this.#syncSenders(peer)
  }

  removePeer(peerId) {
    const peer = this.#peers.get(peerId)
    if (!peer) return
    this.#peers.delete(peerId)
    peer.pc.close()
    this.#onPeerClosed(peerId)
  }

  /** Handle a relayed offer / answer / candidate from `msg.from`. */
  async handleSignal(msg) {
    const peer = this.#peers.get(msg.from)
    if (!peer) return
    const { pc } = peer
    try {
      switch (msg.type) {
        case 'offer': {
          const collision = pc.signalingState !== 'stable' || peer.makingOffer
          if (!peer.polite && collision) return
          await pc.setRemoteDescription(msg.offer)
          await pc.setLocalDescription(await pc.createAnswer())
          this.#send({ type: 'answer', to: msg.from, answer: pc.localDescription })
          break
        }
        case 'answer':
          await pc.setRemoteDescription(msg.answer)
          break
        case 'candidate':
          await pc.addIceCandidate(msg.candidate).catch(() => {}) // stale/ignored offer
          break
      }
    } catch (e) {
      console.warn(`signal "${msg.type}" from ${msg.from} failed`, e)
    }
  }

  close() {
    for (const peerId of [...this.#peers.keys()]) this.removePeer(peerId)
  }
}
