import { randomBytes } from "node:crypto";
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

/**
 * Certificate of the authority that signed the server's TLS certificate, for
 * people to download and trust once per device (GET /ca.crt). Only for
 * private CAs: leave it unset with a certificate browsers already trust.
 */
function readCaCert(env) {
  if (!env.CA_CERT) return null;
  const file = path.resolve(ROOT, env.CA_CERT);
  if (!fs.existsSync(file)) throw new Error(`CA_CERT set but not found: ${file}`);
  const pem = fs.readFileSync(file, "utf8");
  const match = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!match) throw new Error(`CA_CERT is not a PEM certificate: ${file}`);
  // DER is what phones and Windows install with a tap/double-click.
  const der = Buffer.from(match[0].replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
  return der;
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

function readRoomSecret(env) {
  const secret = env.ROOM_SECRET;
  if (!secret) return null; // index.js falls back to a persisted generated secret
  if (secret.length < 32) throw new Error("ROOM_SECRET must be at least 32 characters (use a long random string)");
  return secret;
}

/**
 * Secret that signs room links, kept in `.room-secret` when ROOM_SECRET
 * isn't set, so links (and reconnects) survive server restarts.
 */
export function loadOrCreateRoomSecret(file = path.join(ROOT, ".room-secret")) {
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const secret = randomBytes(32).toString("base64url");
  fs.writeFileSync(file, secret + "\n", { mode: 0o600 });
  return secret;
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
  const roomTtlHours = int(env, "ROOM_TTL_HOURS", 24, { min: 1, max: 720 });
  return Object.freeze({
    port: int(env, "PORT", 3000, { max: 65535 }),
    host: env.HOST || "0.0.0.0",
    tls: readTls(env),
    caCert: readCaCert(env), // DER bytes, or null
    distDir: path.join(ROOT, "client", "dist"),
    maxPeers: int(env, "MAX_PEERS", 5, { min: 2, max: 10 }),
    // Signs room links; null → index.js uses a persisted generated secret.
    roomSecret: readRoomSecret(env),
    // How long a room link lets people join (people already in stay).
    roomTtlSeconds: roomTtlHours * 3600,
    // People in a room get a renewed link this often (half the lifetime, at
    // most 6 h), so their reconnects never hit an expired link.
    roomLinkRefreshMs: Math.min((roomTtlHours * 3600_000) / 2, 6 * 3600_000),
    iceServers: readIceServers(env),
    // Empty → only same-origin pages may open the signaling socket.
    allowedOrigins: readOrigins(env),
    // Number of reverse-proxy hops to trust for client IPs (0 = none).
    trustProxy: int(env, "TRUST_PROXY", 0, { max: 10 }),
    // Per client IP. Everyone behind one office/mobile-carrier NAT shares
    // an IP, so these must cover a whole office joining at once. The
    // defaults fit 50 rooms × 5 people all joining in the same minute from
    // one IP, about twice over (load-tested; see README "Scaling notes").
    limits: Object.freeze({
      httpPerMin: int(env, "HTTP_PER_MIN", 600, { min: 1 }),
      apiPerMin: int(env, "API_PER_MIN", 600, { min: 1 }),
      newRoomPerMin: int(env, "NEW_ROOM_PER_MIN", 120, { min: 1 }),
      wsConnectionsPerMin: int(env, "WS_CONNECTIONS_PER_MIN", 600, { min: 1 }),
      wsMaxPayloadBytes: 64 * 1024, // SDP offers are a few KB
      wsMessageWindowMs: 10_000,
      wsMessagesPerWindow: 300, // covers ICE candidate bursts across a full room
      // Ping every socket this often; one that misses a pong is dropped, so
      // a vanished client frees its slot instead of lingering as a ghost.
      wsHeartbeatMs: 30_000,
    }),
    // Calls recorded by the host's browser are uploaded here as they go, and
    // saved as <roomId>_<date>_<time>.mp4 (see recordings/store.js).
    recordings: Object.freeze({
      dir: path.resolve(ROOT, env.RECORDINGS_DIR || "recordings"),
      // At once, across all rooms (each ~2.5 Mbps of upload, plus a
      // conversion on this machine at the end).
      maxActive: int(env, "MAX_RECORDINGS", 3, { min: 1, max: 50 }),
      // Refuse to start (or continue) when the disk gets this full.
      minFreeBytes: int(env, "RECORDING_MIN_FREE_GB", 5, { min: 1 }) * 1024 ** 3,
      // One recording can't grow past this (~7 h of 720p).
      maxBytes: int(env, "RECORDING_MAX_GB", 8, { min: 1 }) * 1024 ** 3,
      // No upload for this long (tab closed, laptop asleep): save what arrived.
      idleMs: 30_000,
    }),
    shutdownTimeoutMs: 10_000,
  });
}
