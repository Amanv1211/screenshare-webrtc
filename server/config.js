import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "..");

const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

/** Load `.env` from the project root if present (Node's built-in loader). */
export function loadDotEnv(file = path.join(ROOT, ".env")) {
  try {
    process.loadEnvFile(file);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

function int(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
  return n;
}

function readTls(env) {
  const explicit = Boolean(env.TLS_CERT || env.TLS_KEY);
  const certFile = path.resolve(ROOT, env.TLS_CERT || "app.example.com+3.pem");
  const keyFile = path.resolve(ROOT, env.TLS_KEY || "app.example.com+3-key.pem");
  const present = fs.existsSync(certFile) && fs.existsSync(keyFile);
  if (!present) {
    if (explicit) throw new Error(`TLS_CERT/TLS_KEY set but not found: ${certFile}, ${keyFile}`);
    return null;
  }
  return { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) };
}

function readIceServers(env) {
  if (!env.ICE_SERVERS) return DEFAULT_ICE_SERVERS;
  let servers;
  try {
    servers = JSON.parse(env.ICE_SERVERS);
  } catch {
    throw new Error("ICE_SERVERS must be valid JSON");
  }
  const valid =
    Array.isArray(servers) &&
    servers.every(
      (s) =>
        s &&
        typeof s === "object" &&
        (typeof s.urls === "string" ||
          (Array.isArray(s.urls) && s.urls.every((u) => typeof u === "string"))),
    );
  if (!valid) throw new Error('ICE_SERVERS must be an array like [{"urls":"stun:…"}]');
  return servers;
}

function readOrigins(env) {
  return (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((o) => {
      try {
        return new URL(o).origin;
      } catch {
        throw new Error(`ALLOWED_ORIGINS has an invalid origin: "${o}"`);
      }
    });
}

/**
 * Build the immutable server config from environment variables.
 * Throws with a readable message on invalid input so startup fails fast.
 */
export function loadConfig(env = process.env) {
  return Object.freeze({
    port: int(env, "PORT", 3000, { max: 65535 }),
    host: env.HOST || "0.0.0.0",
    tls: readTls(env),
    distDir: path.join(ROOT, "client", "dist"),
    maxPeers: int(env, "MAX_PEERS", 5, { min: 2, max: 10 }),
    iceServers: readIceServers(env),
    // Empty → only same-origin pages may open the signaling socket.
    allowedOrigins: readOrigins(env),
    // Number of reverse-proxy hops to trust for client IPs (0 = none).
    trustProxy: int(env, "TRUST_PROXY", 0, { max: 10 }),
    // Per client IP. Everyone behind one office/mobile-carrier NAT shares
    // an IP, so these must cover a whole office joining at once; the
    // defaults allow ~100 people per IP per minute.
    limits: Object.freeze({
      httpPerMin: int(env, "HTTP_PER_MIN", 300, { min: 1 }),
      apiPerMin: int(env, "API_PER_MIN", 200, { min: 1 }),
      newRoomPerMin: int(env, "NEW_ROOM_PER_MIN", 30, { min: 1 }),
      wsConnectionsPerMin: int(env, "WS_CONNECTIONS_PER_MIN", 120, { min: 1 }),
      wsMaxPayloadBytes: 64 * 1024, // SDP offers are a few KB
      wsMessageWindowMs: 10_000,
      wsMessagesPerWindow: 300, // covers ICE candidate bursts across a full room
      // Ping every socket this often; one that misses a pong is dropped, so
      // a vanished client frees its slot instead of lingering as a ghost.
      wsHeartbeatMs: 30_000,
    }),
    shutdownTimeoutMs: 10_000,
  });
}
