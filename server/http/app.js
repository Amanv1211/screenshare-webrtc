import path from "node:path";
import express from "express";
import rateLimit from "express-rate-limit";
import { securityHeaders } from "./security-headers.js";
import { lanAddress } from "../lib/network.js";

const perMinute = (limit) =>
  rateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false });

/**
 * Express app: security headers, JSON API and the built React client.
 * @param {{ roomLinks: ReturnType<import("../rooms/room-links.js").createRoomLinks> }} deps
 */
export function createApp(config, { roomLinks }) {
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

  const indexFile = path.join(config.distDir, "index.html");
  app.get(["/", "/room"], pageLimiter, (req, res) => {
    res.sendFile(indexFile, { headers: { "Cache-Control": "no-cache" } });
  });

  return app;
}
