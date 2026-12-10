import path from "node:path";
import express from "express";
import rateLimit from "express-rate-limit";
import { securityHeaders } from "./security-headers.js";
import { lanAddress } from "../lib/network.js";

const perMinute = (limit) =>
  rateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false });

// How long a download link from the recordings list works.
const DOWNLOAD_LINK_SECONDS = 2 * 3600;
const MAX_CHUNK_BYTES = 16 * 1024 * 1024; // a few seconds of 720p is ~1–2 MB

/**
 * Express app: security headers, JSON API and the built React client.
 * @param {{ roomLinks: ReturnType<import("../rooms/room-links.js").createRoomLinks>,
 *           recordings: import("../recordings/store.js").RecordingStore }} deps
 */
export function createApp(config, { roomLinks, recordings }) {
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", config.trustProxy);
  app.use(securityHeaders());

  const pageLimiter = perMinute(config.limits.httpPerMin);
  const apiLimiter = perMinute(config.limits.apiPerMin);
  const newRoomLimiter = perMinute(config.limits.newRoomPerMin);

  // Liveness probe for load balancers / orchestrators — not rate limited.
  app.get("/healthz", (req, res) => res.json({ status: "ok" }));

  // Vite fingerprints asset filenames, so they can be cached forever.
  // (Safe to serve: client/dist never contains .pem files.)
  app.use(
    "/assets",
    express.static(path.join(config.distDir, "assets"), { immutable: true, maxAge: "1y", index: false }),
  );

  app.get("/api/info", apiLimiter, (req, res) => {
    res.json({ localIp: lanAddress() ?? "localhost", port: req.socket.localPort, caCert: Boolean(config.caCert) });
  });

  // The private certificate authority behind this server's HTTPS certificate.
  // Installing it once per device removes the security warning, and Safari
  // (iPhone, iPad and Mac) needs it: it won't open the call connection to a
  // certificate that was only clicked through. Public by nature: it contains
  // no key.
  app.get("/ca.crt", apiLimiter, (req, res) => {
    if (!config.caCert) return res.status(404).type("text/plain").send("No certificate to install on this server.");
    res
      .set({
        "Content-Type": "application/x-x509-ca-cert",
        "Content-Disposition": 'attachment; filename="PolicyX-ScreenShare-CA.crt"',
        "Cache-Control": "no-cache",
      })
      .send(config.caCert);
  });

  app.get("/api/config", apiLimiter, (req, res) => {
    res.json({ iceServers: config.iceServers });
  });

  // A signed, expiring link to a new room (see rooms/room-links.js).
  app.get("/api/new-room", newRoomLimiter, (req, res) => {
    const { token, roomId, expiresAt } = roomLinks.issue();
    // hostKey: lets the creator's browser remove people (see attach.js).
    res.set("Cache-Control", "no-store").json({ room: token, expiresAt, hostKey: roomLinks.hostKey(roomId) });
  });

  // ── Recordings ─────────────────────────────────────────────
  // The host's browser starts a recording over the call socket (attach.js)
  // and gets an id and upload token; the file itself comes here, in order.
  const bearer = (req) => /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get("authorization") ?? "")?.[1];

  app.post(
    "/api/recordings/:id/chunk",
    apiLimiter,
    express.raw({ type: () => true, limit: MAX_CHUNK_BYTES }),
    async (req, res, next) => {
      try {
        const seq = Number(req.query.seq);
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const r = await recordings.append(req.params.id, bearer(req), seq, data);
        res.status(r.status).json({ message: r.message, expected: r.expected });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post("/api/recordings/:id/finish", apiLimiter, async (req, res, next) => {
    try {
      res.status((await recordings.finish(req.params.id, bearer(req))).status).end();
    } catch (err) {
      next(err);
    }
  });

  // The recordings of rooms this browser created: it proves that with each
  // room's host key (kept in its localStorage). Each finished one comes with a
  // download link that works for a couple of hours.
  app.post("/api/recordings/list", apiLimiter, express.json({ limit: "64kb" }), async (req, res, next) => {
    try {
      const rooms = Array.isArray(req.body?.rooms) ? req.body.rooms.slice(0, 200) : [];
      const exp = Math.floor(Date.now() / 1000) + DOWNLOAD_LINK_SECONDS;
      const out = [];
      for (const { roomId, hostKey } of rooms) {
        if (typeof roomId !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(roomId)) continue;
        if (!roomLinks.isHostKey(roomId, hostKey)) continue;
        for (const r of await recordings.list(roomId)) {
          const url = r.name && `recordings/${r.name}?exp=${exp}&sig=${roomLinks.signRecording(r.name, exp)}`;
          out.push({ roomId, ...r, url });
        }
      }
      out.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
      res.set("Cache-Control", "no-store").json({ recordings: out });
    } catch (err) {
      next(err);
    }
  });

  app.get("/recordings/:name", apiLimiter, (req, res) => {
    const { name } = req.params;
    const file = recordings.filePath(name);
    if (!file || !roomLinks.isRecordingSig(name, req.query.exp, req.query.sig))
      return res.status(403).type("text/plain").send("This link isn't valid or has expired. Open the list again.");
    res.sendFile(file, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="${name}"`,
      },
    }, (err) => {
      if (err && !res.headersSent) res.status(err.status === 404 ? 404 : 500).type("text/plain").send("Recording not found.");
    });
  });

  const indexFile = path.join(config.distDir, "index.html");
  app.get(["/", "/room"], pageLimiter, (req, res) => {
    res.sendFile(indexFile, { headers: { "Cache-Control": "no-cache" } });
  });

  return app;
}
