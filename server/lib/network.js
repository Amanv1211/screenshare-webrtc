import { networkInterfaces } from "node:os";

/** First non-internal IPv4 address, used to build LAN share links. */
export function lanAddress() {
  for (const iface of Object.values(networkInterfaces())) {
    for (const net of iface ?? []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return null;
}

/**
 * Client IP for a raw request (used for WebSocket upgrades, which bypass
 * Express). With `trustedHops` > 0 it reads X-Forwarded-For the same way
 * Express's numeric `trust proxy` setting does.
 */
export function clientIp(req, trustedHops = 0) {
  const remote = req.socket.remoteAddress ?? "unknown";
  if (!trustedHops) return remote;
  const forwarded = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const chain = [...forwarded, remote];
  return chain[Math.max(0, chain.length - 1 - trustedHops)];
}
