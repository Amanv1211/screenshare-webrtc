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
    res.json({ localIp: lanAddress() ?? "localhost", port: req.socket.localPort });
  });

  app.get("/api/config", apiLimiter, (req, res) => {
    res.json({ iceServers: config.iceServers });
  });

  // A signed, expiring link to a new room (see rooms/room-links.js).
  app.get("/api/new-room", newRoomLimiter, (req, res) => {
    const { token, expiresAt } = roomLinks.issue();
    res.set("Cache-Control", "no-store").json({ room: token, expiresAt });
  });

  const indexFile = path.join(config.distDir, "index.html");
  app.get(["/", "/room"], pageLimiter, (req, res) => {
    res.sendFile(indexFile, { headers: { "Cache-Control": "no-cache" } });
  });

  return app;
}
