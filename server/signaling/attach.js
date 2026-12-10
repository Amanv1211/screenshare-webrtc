import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { FixedWindowLimiter } from "../lib/rate-limiter.js";
import { clientIp } from "../lib/network.js";
import { ROOM_LINK_RE } from "../rooms/room-links.js";
import { PEER_ID_RE } from "../rooms/ids.js";
import { sanitizeSignal } from "./protocol.js";

// A browser's own random id (kept in its localStorage), so the host's
// "remove" can keep that browser out of the room.
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const REMOVED_MESSAGE = "The host removed you from this call.";
// The id of the MediaStream a presenter sends its screen in (WebRTC carries
// it to the others as the stream's msid). Browsers use UUIDs, Firefox in braces.
const STREAM_ID_RE = /^[A-Za-z0-9{}-]{1,64}$/;

function rejectUpgrade(socket, status) {
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/**
 * Only pages served by this app may open the signaling socket. This blocks
 * cross-site WebSocket hijacking from any other site the user has open.
 * Behind a TLS-terminating proxy, list the public origin in ALLOWED_ORIGINS.
 */
function isAllowedOrigin(req, config) {
  const { origin, host } = req.headers;
  if (!origin) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (config.allowedOrigins.length) return config.allowedOrigins.includes(url.origin);
  return (
    Boolean(host) &&
    url.protocol === (config.tls ? "https:" : "http:") &&
    url.host.toLowerCase() === host.toLowerCase()
  );
}

/**
 * Attach the WebRTC signaling endpoint to an HTTP(S) server.
 *
 * @param {import("node:http").Server} server
 * @param {{ config, rooms: import("../rooms/memory-store.js").MemoryRoomStore,
 *           hub: import("./local-hub.js").LocalHub,
 *           roomLinks: ReturnType<import("../rooms/room-links.js").createRoomLinks>,
 *           recordings: import("../recordings/store.js").RecordingStore,
 *           log?: Console }} deps
 */
export function attachSignaling(server, { config, rooms, hub, roomLinks, recordings, log = console }) {
  const { limits } = config;
  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.wsMaxPayloadBytes });
  // Per room, in this process: who is connected, who may remove people, which browser each
  // peer is, browsers removed from the room, and who is presenting their
  // screen (one person at a time). Dropped when the room empties.
  // (A multi-instance deployment would keep this next to the room store.)
  /** @type {Map<string, { peers: Set<string>, hosts: Set<string>, clients: Map<string, string>, removed: Set<string>,
   *                        screen: { peerId: string, streamId: string } | null }>} */
  const roomState = new Map();
  const stateOf = (roomId) => {
    let state = roomState.get(roomId);
    if (!state) roomState.set(roomId, (state = { peers: new Set(), hosts: new Set(), clients: new Map(), removed: new Set(), screen: null }));
    return state;
  };

  // Everyone in a room sees when it's being recorded, and for how long. Sent
  // as time elapsed, not a start time: browsers' clocks needn't match ours.
  const recordingElapsed = (roomId) => {
    const active = recordings.activeFor(roomId);
    return active ? Math.max(0, Date.now() - active.startedAt) : null;
  };
  const announceRecording = (roomId) => {
    const message = { type: "recording", elapsedMs: recordingElapsed(roomId) };
    for (const id of roomState.get(roomId)?.peers ?? []) hub.send(roomId, id, message);
  };
  recordings.on("change", announceRecording);

  const connectionLimiter = new FixedWindowLimiter({
    limit: limits.wsConnectionsPerMin,
    windowMs: 60_000,
  });

  // Browsers answer pings automatically. No pong since the last round means
  // the client is gone (dead network, half-open TCP): terminate → 'close' →
  // the usual leave + peer_left.
  const alive = new WeakSet();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, limits.wsHeartbeatMs);
  heartbeat.unref();

  function onUpgrade(req, socket, head) {
    socket.on("error", () => socket.destroy());

    if (!connectionLimiter.allow(clientIp(req, config.trustProxy))) return rejectUpgrade(socket, 429);
    if (!isAllowedOrigin(req, config)) return rejectUpgrade(socket, 403);

    let params = null;
    try {
      params = new URL(req.url, "http://localhost").searchParams;
    } catch {
      /* malformed URL → rejected below */
    }
    const link = params?.get("session_id");
    // Not even shaped like a room link: garbage, refuse outright.
    if (!link || !ROOM_LINK_RE.test(link)) return rejectUpgrade(socket, 400);
    // Optional: the creator's host key, and this browser's id.
    const hostKey = params.get("host_key");
    const clientId = CLIENT_ID_RE.test(params.get("client") ?? "") ? params.get("client") : null;

    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, link, { hostKey, clientId }).catch((err) => {
        log.error("signaling: connection failed", err);
        ws.close(1011, "Internal error");
      });
    });
  }

  async function handleConnection(ws, link, { hostKey, clientId }) {
    // Without a listener, a protocol error (e.g. oversized frame) would be an
    // unhandled 'error' event and crash the whole process.
    ws.on("error", () => {});
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));

    // Only links this server signed, and only until they expire. Checked
    // after the upgrade so the user gets a reason (and the client doesn't
    // retry: 1008), instead of an anonymous failed connection.
    const access = roomLinks.verify(link);
    if (!access.ok) {
      const message =
        access.reason === "expired"
          ? "This room link has expired. Ask for a new link."
          : "This room link isn't valid. Ask for a new link.";
      ws.send(JSON.stringify({ type: "error", message }));
      ws.close(1008, "Room link " + access.reason);
      return;
    }
    const { roomId } = access;
    const isHost = roomLinks.isHostKey(roomId, hostKey);

    // Removed by the host earlier: stay out (the host can't be removed).
    if (!isHost && clientId && roomState.get(roomId)?.removed.has(clientId)) {
      ws.send(JSON.stringify({ type: "kicked", message: REMOVED_MESSAGE }));
      ws.close(1008, "Removed by host");
      return;
    }

    let peerId = null;
    let left = false;
    const leave = async () => {
      if (left || !peerId) return;
      left = true;
      hub.unregister(roomId, peerId);
      const state = roomState.get(roomId);
      state?.peers.delete(peerId);
      state?.hosts.delete(peerId);
      state?.clients.delete(peerId);
      // Leaving ends their presentation, so someone else can present.
      const wasPresenting = state?.screen?.peerId === peerId;
      if (wasPresenting) state.screen = null;
      const remaining = await rooms.leave(roomId, peerId);
      if (remaining.length === 0) roomState.delete(roomId);
      for (const id of remaining) {
        hub.send(roomId, id, { type: "peer_left", peerId });
        if (wasPresenting) hub.send(roomId, id, { type: "screen", peerId: null });
      }
      log.info(`[${roomId.slice(0, 6)}] peer ${peerId} left`);
    };
    ws.on("close", () => leave().catch((err) => log.error("signaling: leave failed", err)));

    const membership = await rooms.join(roomId);
    if (!membership) {
      ws.send(JSON.stringify({ type: "error", message: `Room is full (max ${config.maxPeers} users)` }));
      ws.close(1008, "Room full");
      return;
    }

    peerId = membership.peerId;
    if (ws.readyState !== WebSocket.OPEN) return leave(); // closed while joining

    hub.register(roomId, peerId, ws);
    const state = stateOf(roomId);
    state.peers.add(peerId);
    if (isHost) state.hosts.add(peerId);
    if (clientId) state.clients.set(peerId, clientId);
    // A fresh link for this room, renewed while they stay: reconnects and
    // reloads during a long meeting never hit the original link's expiry.
    const freshLink = () => roomLinks.renew(roomId).token;
    ws.send(
      JSON.stringify({
        type: "init", peerId, peers: membership.peers, link: freshLink(), hosts: [...state.hosts], screen: state.screen,
        recording: recordingElapsed(roomId),
      }),
    );
    const renewal = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "link", link: freshLink() }));
    }, config.roomLinkRefreshMs);
    renewal.unref();
    ws.on("close", () => clearInterval(renewal));
    for (const id of membership.peers) hub.send(roomId, id, { type: "peer_joined", peerId, host: isHost });
    log.info(
      `[${roomId.slice(0, 6)}] peer ${peerId} joined (${membership.peers.length + 1}/${config.maxPeers})` +
        (isHost ? " as host" : ""),
    );

    /** The host removes `target`: it's told why, disconnected, and its browser kept out. */
    const kick = (target) => {
      if (!isHost || typeof target !== "string" || !PEER_ID_RE.test(target) || target === peerId) return;
      const state = roomState.get(roomId);
      if (!state || state.hosts.has(target)) return; // hosts can't remove each other
      const targetClient = state.clients.get(target);
      if (targetClient) state.removed.add(targetClient);
      // Only peers in this room are reachable through (roomId, target).
      if (hub.send(roomId, target, { type: "kicked", message: REMOVED_MESSAGE })) {
        hub.disconnect(roomId, target, 1008, "Removed by host");
        log.info(`[${roomId.slice(0, 6)}] peer ${target} removed by host ${peerId}`);
      }
    };

    /** Tell everyone in the room (us included) who is presenting now. */
    const announceScreen = (state) => {
      const message = { type: "screen", peerId: state.screen?.peerId ?? null };
      if (state.screen) message.streamId = state.screen.streamId;
      for (const id of state.peers) hub.send(roomId, id, message);
    };

    /** One presenter at a time: the first to ask gets it, until they stop or leave. */
    const startShare = (streamId) => {
      if (typeof streamId !== "string" || !STREAM_ID_RE.test(streamId)) return;
      const state = roomState.get(roomId);
      if (!state) return;
      if (state.screen && state.screen.peerId !== peerId) {
        hub.send(roomId, peerId, {
          type: "share_denied",
          message: `${state.screen.peerId} is presenting. You can share your screen when they stop.`,
        });
        return;
      }
      state.screen = { peerId, streamId };
      announceScreen(state);
    };

    const stopShare = () => {
      const state = roomState.get(roomId);
      if (state?.screen?.peerId !== peerId) return;
      state.screen = null;
      announceScreen(state);
    };

    /** Host only: start recording. The browser records and uploads (see http/app.js). */
    const startRecording = async (mimeType) => {
      if (!isHost) {
        hub.send(roomId, peerId, { type: "record_denied", message: "Only the host can record this call." });
        return;
      }
      const r = await recordings.start(roomId, mimeType);
      if (r.ok) hub.send(roomId, peerId, { type: "record_started", id: r.id, token: r.token });
      else hub.send(roomId, peerId, { type: "record_denied", message: r.message });
    };

    let windowStart = Date.now();
    let count = 0;
    ws.on("message", (raw, isBinary) => {
      const now = Date.now();
      if (now - windowStart > limits.wsMessageWindowMs) {
        windowStart = now;
        count = 0;
      }
      if (++count > limits.wsMessagesPerWindow) {
        ws.close(1008, "Message rate limit exceeded");
        return;
      }
      if (isBinary) return;

      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (data?.type === "kick") return kick(data.peerId);
      if (data?.type === "share_start") return startShare(data.streamId);
      if (data?.type === "share_stop") return stopShare();
      if (data?.type === "record_start") {
        startRecording(data.mimeType).catch((err) => {
          log.error("recording: start failed", err);
          hub.send(roomId, peerId, { type: "record_denied", message: "The server couldn't start recording." });
        });
        return;
      }
      const signal = sanitizeSignal(data);
      if (signal) hub.send(roomId, signal.to, { ...signal.message, from: peerId });
    });
  }

  server.on("upgrade", onUpgrade);

  return {
    /**
     * Send every socket 1001 "going away". Clients that haven't finished the
     * close handshake after `graceMs` (asleep, network gone) are cut off, so
     * shutdown can't hang on them. Resolves once every socket is closed.
     */
    close(graceMs = 1000) {
      server.off("upgrade", onUpgrade);
      recordings.off("change", announceRecording);
      clearInterval(heartbeat);
      connectionLimiter.stop();
      hub.closeAll(1001, "Server shutting down");
      const cutOff = setTimeout(() => {
        for (const ws of wss.clients) ws.terminate();
      }, graceMs);
      // ws 8 emits 'close' (and calls this back) once all clients are gone.
      return new Promise((resolve) =>
        wss.close(() => {
          clearTimeout(cutOff);
          resolve();
        }),
      );
    },
  };
}
