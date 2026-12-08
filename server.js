const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { WebSocket, WebSocketServer } = require("ws");
const { networkInterfaces } = require("os");
const { randomBytes } = require("crypto");

const DIST = path.join(__dirname, "client", "dist");

const CERT_FILE = "./app.example.com+3.pem";
const KEY_FILE = "./app.example.com+3-key.pem";
const useHttps = fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE);

const app = express();

// ── Security headers ─────────────────────────────────────────
// The React build has no inline scripts/styles, so a strict CSP works.
// connect-src names the WS scheme explicitly because older browsers don't
// treat 'self' as covering ws:/wss:.
const HOST_RE = /^[a-zA-Z0-9.-]+(:\d{1,5})?$|^\[[0-9a-fA-F:.]+\](:\d{1,5})?$/;
app.disable("x-powered-by");
app.use((req, res, next) => {
  const host = req.headers.host;
  const wsSrc =
    host && HOST_RE.test(host) ? ` ${useHttps ? "wss" : "ws"}://${host}` : "";
  res.set({
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      `connect-src 'self'${wsSrc}`,
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy":
      "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()",
  });
  next();
});

// ── Rate limiting ─────────────────────────────────────────────
const limiterDefault = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
const limiterApi = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
const limiterNewRoom = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

// WebSocket connection rate limiting (express-rate-limit doesn't cover WS upgrades)
const wsLog = new Map();
setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [ip, entry] of wsLog) {
    if (entry.windowStart < cutoff) wsLog.delete(ip);
  }
}, 5 * 60_000);

function allowWsConnection(ip) {
  const now = Date.now();
  const entry = wsLog.get(ip);
  if (!entry || now - entry.windowStart > 60_000) {
    wsLog.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  if (entry.count >= 20) return false;
  entry.count++;
  return true;
}

// ── Static assets from React build (safe: client/dist never contains .pem files) ──
app.use("/assets", express.static(path.join(DIST, "assets")));

// ── Routes ───────────────────────────────────────────────────
app.get("/api/info", limiterApi, (req, res) => {
  const nets = networkInterfaces();
  let localIp = "localhost";
  for (const iface of Object.values(nets)) {
    for (const net of iface) {
      if (net.family === "IPv4" && !net.internal) {
        localIp = net.address;
        break;
      }
    }
    if (localIp !== "localhost") break;
  }
  res.json({ localIp, port: 3000 });
});

app.get("/api/new-room", limiterNewRoom, (req, res) => {
  res.json({ roomId: randomBytes(3).toString("hex") });
});

app.get("/", limiterDefault, (req, res) =>
  res.sendFile(path.join(DIST, "index.html")),
);
app.get("/room", limiterDefault, (req, res) =>
  res.sendFile(path.join(DIST, "index.html")),
);

// ── Server (HTTPS if certs present, HTTP fallback for localhost dev) ──
const server = useHttps
  ? https.createServer(
      { cert: fs.readFileSync(CERT_FILE), key: fs.readFileSync(KEY_FILE) },
      app,
    )
  : http.createServer(app);

const sessions = Object.create(null); // null prototype prevents prototype pollution
const MAX_PEERS = 5;
const PEER_ID_RE = /^[a-f0-9]{6}$/;
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// Signaling limits: SDP offers are a few KB, so 64 KiB is generous.
const MAX_MSG_BYTES = 64 * 1024;
const MSG_WINDOW_MS = 10_000;
const MAX_MSGS_PER_WINDOW = 300; // covers ICE candidate bursts across 4 peers

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG_BYTES });

// Only same-origin pages may open the signaling socket (blocks cross-site
// WebSocket hijacking from any other site the user has open).
function isSameOrigin(req) {
  const { origin, host } = req.headers;
  if (!origin || !host) return false;
  try {
    const u = new URL(origin);
    return (
      u.protocol === (useHttps ? "https:" : "http:") &&
      u.host.toLowerCase() === host.toLowerCase()
    );
  } catch {
    return false;
  }
}

function rejectUpgrade(socket, status) {
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());

  const ip = req.socket.remoteAddress || "unknown";
  if (!allowWsConnection(ip)) return rejectUpgrade(socket, 429);
  if (!isSameOrigin(req)) return rejectUpgrade(socket, 403);

  const sessionId = new URL(req.url, "http://x").searchParams.get("session_id");
  if (!sessionId || !SESSION_ID_RE.test(sessionId))
    return rejectUpgrade(socket, 400);

  wss.handleUpgrade(req, socket, head, (ws) =>
    wss.emit("connection", ws, req, sessionId),
  );
});

// Clients may only send offer/answer/candidate to one named peer. The message
// is rebuilt from known fields, so nothing else (e.g. a forged "peer_left")
// can ever be relayed.
function sanitizeSignal(data) {
  if (!data || typeof data !== "object") return null;
  if (typeof data.to !== "string" || !PEER_ID_RE.test(data.to)) return null;

  switch (data.type) {
    case "offer":
    case "answer": {
      const desc = data[data.type];
      if (!desc || desc.type !== data.type || typeof desc.sdp !== "string")
        return null;
      return { type: data.type, [data.type]: { type: desc.type, sdp: desc.sdp } };
    }
    case "candidate": {
      const c = data.candidate;
      if (!c || typeof c.candidate !== "string") return null;
      return {
        type: "candidate",
        candidate: {
          candidate: c.candidate,
          sdpMid: typeof c.sdpMid === "string" ? c.sdpMid : null,
          sdpMLineIndex: Number.isInteger(c.sdpMLineIndex)
            ? c.sdpMLineIndex
            : null,
          usernameFragment:
            typeof c.usernameFragment === "string" ? c.usernameFragment : null,
        },
      };
    }
    default:
      return null;
  }
}

wss.on("connection", (ws, _req, sessionId) => {
  // Without a listener, a protocol error (e.g. oversized frame) would be an
  // unhandled 'error' event and crash the whole process.
  ws.on("error", () => {});

  if (!sessions[sessionId]) sessions[sessionId] = [];

  if (sessions[sessionId].length >= MAX_PEERS) {
    ws.send(
      JSON.stringify({ type: "error", message: "Room is full (max 5 users)" }),
    );
    ws.close();
    return;
  }

  const peerId = randomBytes(3).toString("hex");
  sessions[sessionId].push({ ws, peerId });

  const existingPeers = sessions[sessionId]
    .filter((p) => p.peerId !== peerId)
    .map((p) => p.peerId);
  ws.send(JSON.stringify({ type: "init", peerId, peers: existingPeers }));

  sessions[sessionId].forEach((p) => {
    if (p.peerId !== peerId && p.ws.readyState === WebSocket.OPEN)
      p.ws.send(JSON.stringify({ type: "peer_joined", peerId }));
  });

  console.log(
    `[${sessionId}] peer ${peerId} joined (${sessions[sessionId].length}/${MAX_PEERS})`,
  );

  let windowStart = Date.now();
  let msgCount = 0;

  ws.on("message", (raw, isBinary) => {
    const now = Date.now();
    if (now - windowStart > MSG_WINDOW_MS) {
      windowStart = now;
      msgCount = 0;
    }
    if (++msgCount > MAX_MSGS_PER_WINDOW) {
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
    if (!signal) return;

    const target = sessions[sessionId]?.find((p) => p.peerId === data.to);
    if (target?.ws.readyState === WebSocket.OPEN)
      target.ws.send(JSON.stringify({ ...signal, from: peerId }));
  });

  ws.on("close", () => {
    if (!sessions[sessionId]) return;
    sessions[sessionId] = sessions[sessionId].filter(
      (p) => p.peerId !== peerId,
    );
    sessions[sessionId].forEach((p) => {
      if (p.ws.readyState === WebSocket.OPEN)
        p.ws.send(JSON.stringify({ type: "peer_left", peerId }));
    });
    if (sessions[sessionId].length === 0) delete sessions[sessionId];
    console.log(`[${sessionId}] peer ${peerId} left`);
  });
});

server.listen(3000, "0.0.0.0", () => {
  const proto = useHttps ? "https" : "http";
  console.log(`Server running → ${proto}://localhost:3000`);
  if (!useHttps)
    console.log("  ⚠  No SSL certs found — running HTTP (localhost only)");
});
