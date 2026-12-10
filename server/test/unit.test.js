import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeSignal } from "../signaling/protocol.js";
import { MemoryRoomStore } from "../rooms/memory-store.js";
import { FixedWindowLimiter } from "../lib/rate-limiter.js";
import { clientIp } from "../lib/network.js";
import { loadConfig, loadOrCreateRoomSecret } from "../config.js";
import { createRoomLinks } from "../rooms/room-links.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("room links: unguessable, signed, expiring", () => {
  const links = createRoomLinks({ secret: "s".repeat(32), ttlSeconds: 3600 });
  const now = 1_800_000_000_000;
  const a = links.issue(now);
  const b = links.issue(now);
  assert.notEqual(a.roomId, b.roomId);
  assert.match(a.roomId, /^[A-Za-z0-9_-]{22}$/, "128-bit id");
  assert.deepEqual(links.verify(a.token, now), { ok: true, roomId: a.roomId, expiresAt: now + 3600_000 });

  assert.deepEqual(links.verify(a.token, now + 3600_000), { ok: false, reason: "expired" });
  const [id, exp, sig] = a.token.split(".");
  for (const bad of [
    `${b.roomId}.${exp}.${sig}`, // signature from another room
    `${id}.${Number(exp) + 1}.${sig}`, // edited expiry
    // edited signature (the last character only takes A/Q/g/w, so pick another one)
    `${id}.${exp}.${sig.slice(0, -1)}${sig.endsWith("A") ? "Q" : "A"}`,
    createRoomLinks({ secret: "t".repeat(32), ttlSeconds: 3600 }).issue(now).token, // other secret
    "abc123", "", null, undefined, 42,
  ]) {
    assert.deepEqual(links.verify(bad, now), { ok: false, reason: "invalid" }, String(bad));
  }
});

test("room secret: config validation and persisted fallback", () => {
  assert.equal(loadConfig({}).roomSecret, null);
  assert.equal(loadConfig({}).roomTtlSeconds, 24 * 3600);
  assert.equal(loadConfig({ ROOM_TTL_HOURS: "8" }).roomTtlSeconds, 8 * 3600);
  assert.throws(() => loadConfig({ ROOM_SECRET: "short" }), /ROOM_SECRET/);
  assert.throws(() => loadConfig({ ROOM_TTL_HOURS: "0" }), /ROOM_TTL_HOURS/);

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "secret-")), ".room-secret");
  const first = loadOrCreateRoomSecret(file);
  assert.ok(first.length >= 32);
  assert.equal(loadOrCreateRoomSecret(file), first, "same secret after a restart");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "readable by owner only");
});

test("sanitizeSignal keeps only known fields", () => {
  const out = sanitizeSignal({
    type: "offer",
    to: "abc123",
    offer: { type: "offer", sdp: "v=0", evil: 1 },
    from: "ffffff",
    peerId: "x",
  });
  assert.deepEqual(out, { to: "abc123", message: { type: "offer", offer: { type: "offer", sdp: "v=0" } } });

  const cand = sanitizeSignal({ type: "candidate", to: "abc123", candidate: { candidate: "c", sdpMLineIndex: 0, junk: 1 } });
  assert.deepEqual(cand.message.candidate, { candidate: "c", sdpMid: null, sdpMLineIndex: 0, usernameFragment: null });
});

test("sanitizeSignal drops anything that isn't a well-formed offer/answer/candidate", () => {
  const bad = [
    null,
    "str",
    { type: "peer_left", to: "abc123", peerId: "abc123" },
    { type: "init", to: "abc123", peers: [] },
    { type: "offer", offer: { type: "offer", sdp: "x" } }, // no `to`
    { type: "offer", to: "ABC123", offer: { type: "offer", sdp: "x" } }, // bad peer id
    { type: "offer", to: "abc123", offer: { type: "answer", sdp: "x" } }, // type mismatch
    { type: "answer", to: "abc123", answer: { type: "answer", sdp: 5 } },
    { type: "candidate", to: "abc123", candidate: {} },
    { type: "__proto__", to: "abc123" },
  ];
  for (const msg of bad) assert.equal(sanitizeSignal(msg), null, JSON.stringify(msg));
});

test("MemoryRoomStore enforces capacity, unique ids and cleanup", async () => {
  const store = new MemoryRoomStore({ maxPeers: 3 });
  const a = await store.join("r");
  const b = await store.join("r");
  const c = await store.join("r");
  assert.deepEqual(a.peers, []);
  assert.deepEqual(c.peers, [a.peerId, b.peerId]);
  assert.equal(new Set([a.peerId, b.peerId, c.peerId]).size, 3);
  assert.equal(await store.join("r"), null, "room should be full");

  assert.deepEqual(await store.leave("r", b.peerId), [a.peerId, c.peerId]);
  await store.leave("r", a.peerId);
  await store.leave("r", c.peerId);
  assert.deepEqual(await store.stats(), { rooms: 0, peers: 0 });
});

test("FixedWindowLimiter allows `limit` hits per window", () => {
  const limiter = new FixedWindowLimiter({ limit: 2, windowMs: 1000 });
  assert.equal(limiter.allow("ip", 0), true);
  assert.equal(limiter.allow("ip", 10), true);
  assert.equal(limiter.allow("ip", 20), false);
  assert.equal(limiter.allow("other", 20), true);
  assert.equal(limiter.allow("ip", 1000), true, "new window");
  limiter.stop();
});

test("clientIp honours trusted proxy hops only when configured", () => {
  const req = { socket: { remoteAddress: "10.0.0.1" }, headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4" } };
  assert.equal(clientIp(req, 0), "10.0.0.1");
  assert.equal(clientIp(req, 1), "1.2.3.4");
  assert.equal(clientIp(req, 2), "6.6.6.6");
});

test("loadConfig applies defaults and rejects bad values", () => {
  const cfg = loadConfig({ TLS_CERT: "", TLS_KEY: "" });
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.maxPeers, 5);
  assert.deepEqual(cfg.allowedOrigins, []);

  const custom = loadConfig({
    PORT: "8080",
    MAX_PEERS: "4",
    ALLOWED_ORIGINS: "https://call.example.com/, https://b.example.com",
    ICE_SERVERS: '[{"urls":["turn:t.example.com"],"username":"u","credential":"p"}]',
  });
  assert.equal(custom.port, 8080);
  assert.deepEqual(custom.allowedOrigins, ["https://call.example.com", "https://b.example.com"]);
  assert.equal(custom.iceServers[0].username, "u");

  assert.throws(() => loadConfig({ PORT: "abc" }), /PORT/);
  assert.throws(() => loadConfig({ MAX_PEERS: "50" }), /MAX_PEERS/);
  assert.throws(() => loadConfig({ ICE_SERVERS: "{" }), /ICE_SERVERS/);
  assert.throws(() => loadConfig({ ICE_SERVERS: '[{"nope":1}]' }), /ICE_SERVERS/);
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: "not a url" }), /ALLOWED_ORIGINS/);
  assert.throws(() => loadConfig({ TLS_CERT: "missing.pem" }), /TLS_CERT/);

  assert.equal(cfg.limits.wsConnectionsPerMin, 600);
  assert.equal(loadConfig({ WS_CONNECTIONS_PER_MIN: "500" }).limits.wsConnectionsPerMin, 500);
  assert.throws(() => loadConfig({ WS_CONNECTIONS_PER_MIN: "0" }), /WS_CONNECTIONS_PER_MIN/);
  assert.throws(() => loadConfig({ API_PER_MIN: "lots" }), /API_PER_MIN/);
});

test("host keys: per room, per secret, and never accepted malformed", () => {
  const links = createRoomLinks({ secret: "s".repeat(40), ttlSeconds: 60 });
  const other = createRoomLinks({ secret: "t".repeat(40), ttlSeconds: 60 });
  const a = links.issue().roomId;
  const b = links.issue().roomId;
  const key = links.hostKey(a);
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(links.isHostKey(a, key), true);
  assert.equal(links.isHostKey(b, key), false, "another room's key");
  assert.equal(other.isHostKey(a, key), false, "another server's secret");
  for (const bad of [undefined, null, "", "x", key + "A", key.slice(1), 42]) assert.equal(links.isHostKey(a, bad), false);
  // A host key is never a valid room link signature (different message).
  const link = links.issue();
  assert.notEqual(links.hostKey(link.roomId), link.token.split(".")[2]);
});
