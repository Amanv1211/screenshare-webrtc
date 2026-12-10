/**
 * One RTCPeerConnection per remote peer (full mesh), using the "perfect
 * negotiation" pattern so either side can renegotiate at any time.
 *
 * Framework-agnostic: React state lives in useCall; this class only talks to
 * WebRTC and reports remote streams through callbacks.
 *
 * Who offers first: only the newcomer (the impolite side). The peer already in
 * the room waits for that offer and attaches its tracks to the answer. If both
 * offered at once, one side would have to roll its offer back, and in Chrome a
 * rollback during ICE gathering can leave the connection unable to gather
 * candidates at all: it never connects, so no audio or video. Avoiding the
 * collision is more reliable than resolving it.
 *
 * Connection recovery: 'disconnected' often heals by itself (Wi-Fi blip,
 * Wi-Fi → mobile handover), so we wait a moment before acting; 'failed' gets
 * an ICE restart. The impolite side restarts first and the polite side only
 * steps in if that doesn't help, again so both don't offer at once. A peer is
 * only dropped after several restarts fail. A peer that really left is
 * removed by the server's `peer_left`.
 *
 * A shared screen is a second video, beside the camera, so people keep
 * seeing the presenter's face. It travels in its own MediaStream
 * (`screenStreamId`), which is how the others tell it from the camera.
 */
const CONNECT_TIMEOUT_MS = 10_000
const DISCONNECT_GRACE_MS = 4000
const RESTART_TIMEOUT_MS = 10_000
const POLITE_RESTART_DELAY_MS = 3000
const MAX_ICE_RESTARTS = 3

export class PeerMesh {
  #peers = new Map() // peerId → peer state, see addPeer
  #iceServers
  #send
  #onRemoteStream
  #onPeerClosed
  #onConnectionState
  #localStream = null // camera/mic
  #screenTrack = null
  // Only labels the screen track for the other side (its msid); never played.
  #screenStream = new MediaStream()

  /**
   * @param {{ iceServers, send, onRemoteStream, onPeerClosed,
   *           onConnectionState?: (peerId: string, state: RTCPeerConnectionState) => void }} options
   */
  constructor({ iceServers, send, onRemoteStream, onPeerClosed, onConnectionState }) {
    this.#iceServers = iceServers
    this.#send = send
    this.#onRemoteStream = onRemoteStream
    this.#onPeerClosed = onPeerClosed
    this.#onConnectionState = onConnectionState ?? (() => {})
  }

  // ── Local media ───────────────────────────────────────────

  setLocalStream(stream) {
    this.#localStream = stream
    this.#syncAll()
  }

  /** Id of the stream our screen arrives in at the other end (announce it when presenting). */
  get screenStreamId() {
    return this.#screenStream.id
  }

  /** Send `track` as our shared screen, beside the camera; null stops sending it. */
  setScreenTrack(track) {
    this.#screenTrack = track
    this.#syncAll()
  }

  #syncAll() {
    for (const peer of this.#peers.values()) if (peer.sending) this.#syncSenders(peer)
  }

  /** Make each peer's outgoing audio/video match the current local media. */
  #syncSenders(peer) {
    const audio = this.#localStream?.getAudioTracks()[0] ?? null
    const video = this.#localStream?.getVideoTracks()[0] ?? null
    // Camera and mic in one stream, so the other side plays them together.
    const streams = this.#localStream ? [this.#localStream] : []
    peer.audioSender = this.#setTrack(peer.pc, peer.audioSender, audio, streams)
    peer.videoSender = this.#setTrack(peer.pc, peer.videoSender, video, streams)
    // The screen keeps its sender once added: stopping and sharing again
    // just swaps the track, with no renegotiation.
    peer.screenSender = this.#setTrack(peer.pc, peer.screenSender, this.#screenTrack, [this.#screenStream])
  }

  #setTrack(pc, sender, track, streams) {
    if (sender) {
      if (sender.track !== track) sender.replaceTrack(track).catch((e) => console.warn(e))
      return sender
    }
    return track ? pc.addTrack(track, ...streams) : null
  }

  // ── Peers ─────────────────────────────────────────────────

  /**
   * @param polite true when `peerId` is the newcomer and we were here first:
   *   we wait for its offer. false when we are the newcomer: we offer.
   */
  addPeer(peerId, polite) {
    if (this.#peers.has(peerId)) return
    const pc = new RTCPeerConnection({ iceServers: this.#iceServers })
    const peer = {
      pc, polite, audioSender: null, videoSender: null, screenSender: null,
      // Whether our tracks are attached yet; the polite side waits for the
      // first offer (see #applySignal).
      sending: false,
      // Perfect negotiation state (see handleSignal).
      makingOffer: false, ignoreOffer: false, settingRemoteAnswer: false,
      // Candidates that arrived before the description they belong to.
      pendingCandidates: [],
      // Signals from this peer are applied strictly one after another.
      signalChain: Promise.resolve(),
      restarts: 0, recoveryTimer: null,
    }
    this.#peers.set(peerId, peer)

    pc.ontrack = ({ track, streams }) => {
      this.#onRemoteStream(peerId, streams[0] ?? new MediaStream([track]))
    }

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true
        // No-argument form creates and applies the offer atomically, so the
        // signaling state can't change in between.
        await pc.setLocalDescription()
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
      if (this.#peers.get(peerId) === peer) this.#onConnectionState(peerId, pc.connectionState)
      switch (pc.connectionState) {
        case 'connected':
          clearTimeout(peer.recoveryTimer)
          peer.recoveryTimer = null
          peer.restarts = 0
          break
        case 'disconnected':
          this.#schedule(peer, DISCONNECT_GRACE_MS + this.#politeDelay(peer), () => this.#restartIce(peerId, peer))
          break
        case 'failed':
          this.#schedule(peer, this.#politeDelay(peer), () => this.#restartIce(peerId, peer))
          break
        case 'closed':
          this.removePeer(peerId)
          break
      }
    }

    // Watchdog: a connection that never gets going (e.g. a signal was lost)
    // sits in 'new' forever without any state change to react to.
    this.#schedule(peer, CONNECT_TIMEOUT_MS + this.#politeDelay(peer), () => this.#restartIce(peerId, peer))

    if (!polite) this.#startSending(peer, { offerEverything: true })
  }

  /**
   * Attach our tracks. The offering side also asks to receive audio, video
   * and a second video (a screen) even when it has nothing to send, so its
   * offer always carries all three and the other side can attach its camera,
   * mic and any screen it is presenting to the answer.
   */
  #startSending(peer, { offerEverything = false } = {}) {
    peer.sending = true
    this.#syncSenders(peer)
    if (!offerEverything) return
    if (!peer.audioSender) peer.pc.addTransceiver('audio', { direction: 'recvonly' })
    if (!peer.videoSender) peer.pc.addTransceiver('video', { direction: 'recvonly' })
    if (!peer.screenSender) peer.pc.addTransceiver('video', { direction: 'recvonly' })
  }

  #politeDelay(peer) {
    return peer.polite ? POLITE_RESTART_DELAY_MS : 0
  }

  #schedule(peer, ms, fn) {
    clearTimeout(peer.recoveryTimer)
    peer.recoveryTimer = setTimeout(fn, ms)
  }

  /**
   * New ICE credentials and candidates over the same connection, so tracks
   * and senders survive.
   */
  #restartIce(peerId, peer) {
    if (this.#peers.get(peerId) !== peer) return // removed meanwhile
    if (peer.restarts >= MAX_ICE_RESTARTS) return this.removePeer(peerId)
    peer.restarts++
    if (!peer.sending) {
      // The newcomer's offer never arrived: make the offer ourselves.
      this.#startSending(peer, { offerEverything: true })
    } else {
      peer.pc.restartIce()
    }
    // If this restart never connects (e.g. its offer was lost while the
    // signaling socket was down), try again rather than wait forever.
    this.#schedule(peer, RESTART_TIMEOUT_MS, () => this.#restartIce(peerId, peer))
  }

  removePeer(peerId) {
    const peer = this.#peers.get(peerId)
    if (!peer) return
    this.#peers.delete(peerId)
    clearTimeout(peer.recoveryTimer)
    peer.pc.close()
    this.#onPeerClosed(peerId)
  }

  removeAllPeers() {
    for (const peerId of [...this.#peers.keys()]) this.removePeer(peerId)
  }

  /**
   * Handle a relayed offer / answer / candidate from `msg.from`.
   *
   * Signals are queued per peer: each one finishes before the next starts, so
   * a candidate can never overtake the offer/answer it belongs to.
   */
  handleSignal(msg) {
    const peer = this.#peers.get(msg.from)
    if (!peer) return Promise.resolve()
    peer.signalChain = peer.signalChain
      .then(() => this.#applySignal(msg.from, peer, msg))
      .catch((e) => console.warn(`signal "${msg.type}" from ${msg.from} failed`, e))
    return peer.signalChain
  }

  // Perfect negotiation, as in the WebRTC spec / MDN example.
  async #applySignal(peerId, peer, msg) {
    if (this.#peers.get(peerId) !== peer) return // removed meanwhile
    const { pc } = peer

    if (msg.type === 'candidate') {
      // Too early: the description it belongs to isn't applied yet. Without
      // this, the candidate is rejected and lost, and if both sides lose
      // theirs the call never connects (no audio, no video).
      if (!pc.remoteDescription) {
        peer.pendingCandidates.push(msg.candidate)
        return
      }
      await this.#addCandidate(peer, msg.candidate)
      return
    }

    const description = msg[msg.type] // { type: 'offer' | 'answer', sdp }
    const readyForOffer =
      !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingRemoteAnswer)
    const collision = description.type === 'offer' && !readyForOffer
    // Both sides offered at once: the impolite side keeps its own offer.
    peer.ignoreOffer = !peer.polite && collision
    if (peer.ignoreOffer) return

    peer.settingRemoteAnswer = description.type === 'answer'
    try {
      await pc.setRemoteDescription(description) // polite + collision: rolls back our offer
    } finally {
      peer.settingRemoteAnswer = false
    }

    const early = peer.pendingCandidates.splice(0)
    for (const candidate of early) await this.#addCandidate(peer, candidate)

    if (description.type === 'offer') {
      // First offer from the newcomer: attach our tracks now. addTrack reuses
      // the transceivers this offer created, so they go out in this answer
      // with no second round of negotiation.
      if (!peer.sending) this.#startSending(peer)
      await pc.setLocalDescription()
      this.#send({ type: 'answer', to: peerId, answer: pc.localDescription })
    }
  }

  async #addCandidate(peer, candidate) {
    try {
      await peer.pc.addIceCandidate(candidate)
    } catch (e) {
      // Expected for candidates of an offer we chose to ignore, or of an
      // older ICE generation (after a restart); anything else is worth seeing.
      if (!peer.ignoreOffer && !/ufrag|generation/i.test(e.message)) console.warn('addIceCandidate failed', e)
    }
  }

  close() {
    this.removeAllPeers()
  }
}
