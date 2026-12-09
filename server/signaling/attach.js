import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { FixedWindowLimiter } from "../lib/rate-limiter.js";
import { clientIp } from "../lib/network.js";
import { ROOM_ID_RE } from "../rooms/ids.js";
import { sanitizeSignal } from "./protocol.js";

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
 *           hub: import("./local-hub.js").LocalHub, log?: Console }} deps
 */
export function attachSignaling(server, { config, rooms, hub, log = console }) {
  const { limits } = config;
  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.wsMaxPayloadBytes });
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

    let roomId = null;
    try {
      roomId = new URL(req.url, "http://localhost").searchParams.get("session_id");
    } catch {
      /* malformed URL → rejected below */
    }
    if (!roomId || !ROOM_ID_RE.test(roomId)) return rejectUpgrade(socket, 400);

    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, roomId).catch((err) => {
        log.error("signaling: connection failed", err);
        ws.close(1011, "Internal error");
      });
    });
  }

  async function handleConnection(ws, roomId) {
    // Without a listener, a protocol error (e.g. oversized frame) would be an
    // unhandled 'error' event and crash the whole process.
    ws.on("error", () => {});
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));

    let peerId = null;
    let left = false;
    const leave = async () => {
      if (left || !peerId) return;
      left = true;
      hub.unregister(roomId, peerId);
      const remaining = await rooms.leave(roomId, peerId);
      for (const id of remaining) hub.send(roomId, id, { type: "peer_left", peerId });
      log.info(`[${roomId}] peer ${peerId} left`);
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
    ws.send(JSON.stringify({ type: "init", peerId, peers: membership.peers }));
    for (const id of membership.peers) hub.send(roomId, id, { type: "peer_joined", peerId });
    log.info(`[${roomId}] peer ${peerId} joined (${membership.peers.length + 1}/${config.maxPeers})`);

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
