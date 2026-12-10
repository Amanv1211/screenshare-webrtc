import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { loadConfig } from "../config.js";
import { createServer } from "../create-server.js";

const silent = { info() {}, error() {} };
const HEARTBEAT_MS = 150;
let app;
let base;
let origin;
const RECORDING_IDLE_MS = 500;
const recordingsDir = fs.mkdtempSync(path.join(os.tmpdir(), "screenshare-rec-"));

before(async () => {
  // Plain HTTP on a random port, regardless of any local certs; fast heartbeat;
  // recordings in a temp dir, saved quickly when uploads stop.
  const defaults = loadConfig({ PORT: "0", HOST: "127.0.0.1" });
  const config = {
    ...defaults,
    tls: null,
    limits: { ...defaults.limits, wsHeartbeatMs: HEARTBEAT_MS },
    recordings: { ...defaults.recordings, dir: recordingsDir, idleMs: RECORDING_IDLE_MS },
  };
  app = createServer(config, { log: silent });
  const { port } = await app.listen();
  base = `127.0.0.1:${port}`;
  origin = `http://${base}`;
});

after(async () => {
  await app.close();
  fs.rmSync(recordingsDir, { recursive: true, force: true });
});

// One signed link per test room name.
const links = new Map();
function link(name) {
  if (!links.has(name)) links.set(name, app.roomLinks.issue().token);
  return links.get(name);
}

/** Open a socket; resolves with { ws, inbox, next() } or { status } if rejected. */
function connect(room, headers = { origin }, options = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${base}/?session_id=${room}`, { headers, ...options });
    const inbox = [];
    const waiters = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      const w = waiters.shift();
      w ? w(msg) : inbox.push(msg);
    });
    const next = () =>
      inbox.length ? Promise.resolve(inbox.shift()) : new Promise((r) => waiters.push(r));
    const closed = new Promise((r) => ws.on("close", (code) => r(code)));
    ws.on("open", () => resolve({ ws, inbox, next, closed }));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => {});
  });
}

test("HTTP: health, API and security headers", async () => {
  const health = await fetch(`${origin}/healthz`);
  assert.deepEqual(await health.json(), { status: "ok" });

  const cfg = await fetch(`${origin}/api/config`);
  assert.ok(Array.isArray((await cfg.json()).iceServers));

  const res = await fetch(`${origin}/api/new-room`);
  const { room, expiresAt } = await res.json();
  assert.ok(app.roomLinks.verify(room).ok, "issued link verifies");
  assert.ok(expiresAt > Date.now() + 23 * 3600_000, "default lifetime ~24h");
  assert.equal(res.headers.get("cache-control"), "no-store");

  const h = health.headers;
  assert.match(h.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(h.get("x-frame-options"), "DENY");
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.equal(h.get("x-powered-by"), null);
});

test("WS: rejects foreign/missing origins and bad room ids", async () => {
  assert.equal((await connect(link("r1"), {})).status, 403);
  assert.equal((await connect(link("r1"), { origin: "http://evil.example" })).status, 403);
  assert.equal((await connect(link("r1"), { origin: `https://${base}` })).status, 403);
  assert.equal((await connect("bad%20id")).status, 400);
  assert.equal((await connect("meeting")).status, 400, "plain names are not rooms");
});

test("WS: only links this server signed, and only until they expire", async () => {
  const refused = async (token) => {
    const c = await connect(token);
    return { msg: await c.next(), code: await c.closed };
  };
  const real = app.roomLinks.issue().token;
  const [roomId, exp, sig] = real.split(".");

  // Guessed/invented room with a made-up signature.
  const forged = `${"A".repeat(22)}.${exp}.${sig}`;
  // Someone edits the expiry to extend a link.
  const extended = `${roomId}.${Number(exp) + 86400}.${sig}`;
  // Signed with a different secret (another server / old secret).
  const { createRoomLinks } = await import("../rooms/room-links.js");
  const foreign = createRoomLinks({ secret: "x".repeat(32), ttlSeconds: 3600 }).issue().token;

  for (const token of [forged, extended, foreign]) {
    const r = await refused(token);
    assert.deepEqual(r.msg, { type: "error", message: "This room link isn't valid. Ask for a new link." });
    assert.equal(r.code, 1008, "client must not retry");
  }

  const expired = app.roomLinks.issue(Date.now() - 25 * 3600_000).token;
  const r = await refused(expired);
  assert.deepEqual(r.msg, { type: "error", message: "This room link has expired. Ask for a new link." });
  assert.equal(r.code, 1008);
  assert.deepEqual(await app.rooms.stats(), { rooms: 0, peers: 0 }, "refused links never join a room");
});

test("WS: join/leave flow and sanitized relay", async () => {
  const a = await connect(link("room-relay"));
  const initA = await a.next();
  assert.deepEqual(initA, { type: "init", peerId: initA.peerId, peers: [], link: initA.link, hosts: [], screen: null, recording: null });
  const renewed = app.roomLinks.verify(initA.link);
  assert.ok(renewed.ok && renewed.roomId === app.roomLinks.verify(link("room-relay")).roomId, "init carries a fresh link to the same room");

  const b = await connect(link("room-relay"));
  const initB = await b.next();
  assert.deepEqual(initB.peers, [initA.peerId]);
  assert.deepEqual(await a.next(), { type: "peer_joined", peerId: initB.peerId, host: false });

  // Forged server messages are dropped; a valid offer is rebuilt and tagged.
  b.ws.send(JSON.stringify({ type: "peer_left", peerId: initB.peerId }));
  b.ws.send(JSON.stringify({ type: "peer_left", to: initA.peerId, peerId: initB.peerId }));
  b.ws.send(JSON.stringify({ type: "init", to: initA.peerId, peerId: "abcdef", peers: [] }));
  b.ws.send(Buffer.from("binary"), { binary: true });
  b.ws.send(
    JSON.stringify({ type: "offer", to: initA.peerId, offer: { type: "offer", sdp: "v=0", x: 1 }, from: "abcdef" }),
  );
  assert.deepEqual(await a.next(), {
    type: "offer",
    offer: { type: "offer", sdp: "v=0" },
    from: initB.peerId,
  });

  b.ws.close();
  assert.deepEqual(await a.next(), { type: "peer_left", peerId: initB.peerId });
  a.ws.close();
  await a.closed;
});

test("WS: enforces room capacity", async () => {
  const peers = [];
  for (let i = 0; i < 5; i++) peers.push(await connect(link("room-full")));
  const sixth = await connect(link("room-full"));
  assert.deepEqual(await sixth.next(), { type: "error", message: "Room is full (max 5 users)" });
  assert.equal(await sixth.closed, 1008);
  for (const p of peers) p.ws.close();
  await Promise.all(peers.map((p) => p.closed));
});

test("host: only the room's creator can remove people, and a removed browser stays out", async () => {
  // The creator gets the host key with the new room; the shared link doesn't carry it.
  const res = await (await fetch(`${origin}/api/new-room`)).json();
  const roomId = app.roomLinks.verify(res.room).roomId;
  assert.ok(app.roomLinks.isHostKey(roomId, res.hostKey), "new-room returns this room's host key");
  assert.ok(!res.room.includes(res.hostKey), "the share link doesn't contain it");
  const as = (client, hostKey) => `${res.room}&client=${client}` + (hostKey ? `&host_key=${hostKey}` : "");
  const clientA = "A".repeat(22), clientB = "B".repeat(22), clientC = "C".repeat(22);

  const host = await connect(as(clientA, res.hostKey));
  const hostInit = await host.next();
  assert.deepEqual(hostInit.hosts, [hostInit.peerId], "the creator is the host");

  const guest = await connect(as(clientB));
  const guestInit = await guest.next();
  assert.deepEqual(guestInit.hosts, [hostInit.peerId], "everyone learns who the host is");
  assert.deepEqual(await host.next(), { type: "peer_joined", peerId: guestInit.peerId, host: false });

  // A forged host key is just a guest.
  const forger = await connect(as(clientC, "x".repeat(43)));
  const forgerInit = await forger.next();
  assert.deepEqual(forgerInit.hosts, [hostInit.peerId]);
  await host.next(); await guest.next(); // peer_joined for the forger

  // Guests can't remove anyone, including the host.
  forger.ws.send(JSON.stringify({ type: "kick", peerId: hostInit.peerId }));
  guest.ws.send(JSON.stringify({ type: "kick", peerId: forgerInit.peerId }));
  await sleep(100);
  assert.equal(host.inbox.length + guest.inbox.length + forger.inbox.length, 0, "nothing happened");

  // The host removes the guest: told why, socket closed (no retry), others told it left.
  host.ws.send(JSON.stringify({ type: "kick", peerId: guestInit.peerId }));
  assert.deepEqual(await guest.next(), { type: "kicked", message: "The host removed you from this call." });
  assert.equal(await guest.closed, 1008);
  assert.deepEqual(await host.next(), { type: "peer_left", peerId: guestInit.peerId });
  assert.deepEqual(await forger.next(), { type: "peer_left", peerId: guestInit.peerId });

  // The same browser can't come back with the link...
  const again = await connect(as(clientB));
  assert.deepEqual(await again.next(), { type: "kicked", message: "The host removed you from this call." });
  assert.equal(await again.closed, 1008);
  // ...but the host can always rejoin (e.g. after a reload), even from a removed browser id.
  host.ws.close();
  await host.closed;
  await forger.next(); // peer_left for the host
  const hostBack = await connect(as(clientB, res.hostKey));
  assert.deepEqual((await hostBack.next()).hosts.length, 1);

  hostBack.ws.close();
  forger.ws.close();
  await Promise.all([hostBack.closed, forger.closed]);
});

test("screen: one presenter at a time; leaving or stopping frees it", async () => {
  const room = link("room-screen");
  const a = await connect(room);
  const aId = (await a.next()).peerId;
  const b = await connect(room);
  const bId = (await b.next()).peerId;
  await a.next(); // peer_joined b
  const streamA = "{0b9e4c3a-6f1d-4e57-9a2b-3c4d5e6f7a8b}"; // Firefox-style id
  const streamB = "5f2a7c1e-8d3b-4f6a-9e0c-1b2d3e4f5a6b";

  // Malformed stream ids and stopping without presenting do nothing.
  a.ws.send(JSON.stringify({ type: "share_start", streamId: "<script>" }));
  a.ws.send(JSON.stringify({ type: "share_start" }));
  b.ws.send(JSON.stringify({ type: "share_stop" }));
  await sleep(100);
  assert.equal(a.inbox.length + b.inbox.length, 0, "nothing happened");

  // A presents: everyone (A included, as its go-ahead) learns who and which stream.
  a.ws.send(JSON.stringify({ type: "share_start", streamId: streamA }));
  const presentingA = { type: "screen", peerId: aId, streamId: streamA };
  assert.deepEqual(await a.next(), presentingA);
  assert.deepEqual(await b.next(), presentingA);

  // B can't take over while A presents, and nobody else hears about it.
  b.ws.send(JSON.stringify({ type: "share_start", streamId: streamB }));
  assert.deepEqual(await b.next(), {
    type: "share_denied",
    message: `${aId} is presenting. You can share your screen when they stop.`,
  });
  // B can't stop A's presentation either.
  b.ws.send(JSON.stringify({ type: "share_stop" }));
  await sleep(100);
  assert.equal(a.inbox.length + b.inbox.length, 0);

  // Someone joining now is told who presents.
  const c = await connect(room);
  const cInit = await c.next();
  assert.deepEqual(cInit.screen, { peerId: aId, streamId: streamA });
  await a.next(); await b.next(); // peer_joined c

  // A stops: everyone is told nobody presents; then B may.
  a.ws.send(JSON.stringify({ type: "share_stop" }));
  for (const p of [a, b, c]) assert.deepEqual(await p.next(), { type: "screen", peerId: null });
  b.ws.send(JSON.stringify({ type: "share_start", streamId: streamB }));
  for (const p of [a, b, c]) assert.deepEqual(await p.next(), { type: "screen", peerId: bId, streamId: streamB });

  // B leaves while presenting: the others hear it left and that nobody presents.
  b.ws.close();
  await b.closed;
  for (const p of [a, c]) {
    assert.deepEqual(await p.next(), { type: "peer_left", peerId: bId });
    assert.deepEqual(await p.next(), { type: "screen", peerId: null });
  }
  // ...so the next person can present.
  c.ws.send(JSON.stringify({ type: "share_start", streamId: streamB }));
  assert.equal((await a.next()).peerId, cInit.peerId);

  a.ws.close();
  c.ws.close();
  await Promise.all([a.closed, c.closed]);
});

test("recording: the host records, chunks arrive in order, the file is named by room and time", async () => {
  const res = await (await fetch(`${origin}/api/new-room`)).json();
  const roomId = app.roomLinks.verify(res.room).roomId;
  const host = await connect(`${res.room}&host_key=${res.hostKey}`);
  assert.equal((await host.next()).recording, null, "not recording yet");
  const guest = await connect(res.room);
  assert.equal((await guest.next()).type, "init");
  await host.next(); // peer_joined

  // Only the host may record, and only in a video format.
  guest.ws.send(JSON.stringify({ type: "record_start", mimeType: "video/webm" }));
  assert.deepEqual(await guest.next(), { type: "record_denied", message: "Only the host can record this call." });
  host.ws.send(JSON.stringify({ type: "record_start", mimeType: "text/html" }));
  assert.equal((await host.next()).type, "record_denied");

  const before = Date.now();
  host.ws.send(JSON.stringify({ type: "record_start", mimeType: "video/webm;codecs=vp8,opus" }));
  const msgs = [await host.next(), await host.next()];
  const started = msgs.find((m) => m.type === "record_started");
  assert.match(started.id, /^[A-Za-z0-9_-]{22}$/);
  // Everyone (host included) is told the call is being recorded.
  const told = msgs.find((m) => m.type === "recording");
  assert.ok(told.elapsedMs >= 0 && told.elapsedMs <= Date.now() - before, `elapsed ${told.elapsedMs}`);
  assert.deepEqual(await guest.next(), told);
  // One recording per room.
  host.ws.send(JSON.stringify({ type: "record_start", mimeType: "video/webm" }));
  assert.deepEqual(await host.next(), { type: "record_denied", message: "This call is already being recorded." });
  // Someone joining now hears it straight away.
  const late = await connect(res.room);
  const lateElapsed = (await late.next()).recording;
  assert.ok(lateElapsed >= told.elapsedMs && lateElapsed <= Date.now() - before, `late elapsed ${lateElapsed}`);
  await host.next(); await guest.next(); // peer_joined

  const chunk = (seq, body, token = started.token) =>
    fetch(`${origin}/api/recordings/${started.id}/chunk?seq=${seq}`, {
      method: "POST", headers: { authorization: `Bearer ${token}` }, body,
    });
  assert.equal((await chunk(0, "A", "x".repeat(43))).status, 403, "wrong upload token");
  assert.equal((await chunk(1, "B")).status, 409, "out of order");
  assert.equal((await chunk(0, "AAA")).status, 200);
  assert.equal((await chunk(0, "AAA")).status, 200, "a retried chunk is accepted…");
  assert.equal((await chunk(1, "BBB")).status, 200);

  // The guest can't finish it, the host can.
  const finish = (token) =>
    fetch(`${origin}/api/recordings/${started.id}/finish`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  assert.equal((await finish("y".repeat(43))).status, 403);
  assert.equal((await finish(started.token)).status, 200);
  for (const p of [host, guest, late]) assert.deepEqual(await p.next(), { type: "recording", elapsedMs: null });
  assert.equal((await chunk(2, "C")).status, 404, "no uploads after it ended");

  // Saved as <roomId>_<date>_<time>.<ext>: …and stored once.
  let files = [];
  for (let i = 0; i < 50 && !files.some((f) => !f.includes(".part.")); i++) {
    files = fs.readdirSync(recordingsDir).filter((f) => f.startsWith(roomId));
    await sleep(50);
  }
  assert.equal(files.length, 1, files.join(", "));
  assert.match(files[0], new RegExp(`^${roomId}_\\d{4}-\\d{2}-\\d{2}_\\d{2}-\\d{2}-\\d{2}\\.(webm|mp4)$`));
  if (files[0].endsWith(".webm")) assert.equal(fs.readFileSync(path.join(recordingsDir, files[0]), "utf8"), "AAABBB");

  // The list: only with the room's host key; each file with a download link.
  const list = async (hostKey) =>
    (await (await fetch(`${origin}/api/recordings/list`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rooms: [{ roomId, hostKey }] }),
    })).json()).recordings;
  assert.deepEqual(await list("z".repeat(43)), [], "not without the host key");
  const [item] = await list(res.hostKey);
  assert.equal(item.name, files[0]);
  assert.equal(item.status, "ready");
  assert.match(item.recordedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  const download = await fetch(`${origin}/${item.url}`);
  assert.equal(download.status, 200);
  assert.equal((await download.arrayBuffer()).byteLength, item.size);
  assert.equal((await fetch(`${origin}/${item.url.replace(/sig=.{5}/, "sig=AAAAA")}`)).status, 403, "tampered link");
  assert.equal((await fetch(`${origin}/recordings/..%2f..%2fetc%2fpasswd?exp=9999999999&sig=${"a".repeat(43)}`)).status, 403);

  for (const p of [host, guest, late]) p.ws.close();
  await Promise.all([host.closed, guest.closed, late.closed]);
});

test("recording: when uploads stop (tab closed, laptop asleep), what arrived is saved", async () => {
  const res = await (await fetch(`${origin}/api/new-room`)).json();
  const roomId = app.roomLinks.verify(res.room).roomId;
  const host = await connect(`${res.room}&host_key=${res.hostKey}`);
  await host.next(); // init
  host.ws.send(JSON.stringify({ type: "record_start", mimeType: "video/mp4" }));
  const msgs = [await host.next(), await host.next()];
  const started = msgs.find((m) => m.type === "record_started");
  await fetch(`${origin}/api/recordings/${started.id}/chunk?seq=0`, {
    method: "POST", headers: { authorization: `Bearer ${started.token}` }, body: "partial",
  });
  host.ws.terminate(); // gone without a word
  await sleep(RECORDING_IDLE_MS + 400);
  const files = fs.readdirSync(recordingsDir).filter((f) => f.startsWith(roomId));
  assert.equal(files.length, 1, files.join(", "));
  assert.ok(!files[0].includes(".part."), "finished, not left half-written");
  assert.equal(app.recordings.activeFor(roomId), null);
});

test("WS: heartbeat drops a client that stops answering pings", async () => {
  const live = await connect(link("room-heartbeat"));
  await live.next(); // init
  const ghost = await connect(link("room-heartbeat"), { origin }, { autoPong: false });
  const ghostId = (await ghost.next()).peerId;
  assert.deepEqual(await live.next(), { type: "peer_joined", peerId: ghostId, host: false });

  // Terminated after missing a pong: the other peer is told it left.
  assert.equal(await ghost.closed, 1006);
  assert.deepEqual(await live.next(), { type: "peer_left", peerId: ghostId });

  // A client that does answer survives several rounds.
  await sleep(HEARTBEAT_MS * 4);
  assert.equal(live.ws.readyState, WebSocket.OPEN);
  assert.equal(live.inbox.length, 0);
  live.ws.close();
  await live.closed;
});

test("HTTP: the private CA is offered for download only when configured", async () => {
  // Not configured (the default): nothing to install.
  assert.equal((await fetch(`${origin}/ca.crt`)).status, 404);
  assert.equal((await (await fetch(`${origin}/api/info`)).json()).caCert, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca-test-"));
  const caFile = path.join(dir, "ca.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Test CA",
    "-keyout", path.join(dir, "ca-key.pem"), "-out", caFile], { stdio: "ignore" });
  assert.throws(() => loadConfig({ CA_CERT: path.join(dir, "missing.pem") }), /CA_CERT set but not found/);
  fs.writeFileSync(path.join(dir, "junk.pem"), "not a certificate");
  assert.throws(() => loadConfig({ CA_CERT: path.join(dir, "junk.pem") }), /not a PEM certificate/);

  const cfg = { ...loadConfig({ PORT: "0", HOST: "127.0.0.1", CA_CERT: caFile }), tls: null };
  const other = createServer(cfg, { log: silent });
  const { port } = await other.listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/ca.crt`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/x-x509-ca-cert");
    assert.match(res.headers.get("content-disposition"), /attachment; filename="PolicyX-ScreenShare-CA.crt"/);
    const served = new X509Certificate(Buffer.from(await res.arrayBuffer())); // DER
    assert.equal(served.fingerprint256, new X509Certificate(fs.readFileSync(caFile)).fingerprint256);
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).caCert, true);
  } finally {
    await other.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("people in a room keep getting renewed links, so long meetings outlive the original", async () => {
  const cfg = { ...loadConfig({ PORT: "0", HOST: "127.0.0.1", ROOM_TTL_HOURS: "1" }), tls: null, roomLinkRefreshMs: 100 };
  const other = createServer(cfg, { log: silent });
  const { port } = await other.listen();
  const t0 = Date.now();
  const original = other.roomLinks.issue(t0 - 30 * 60_000).token; // issued 30 min ago: 30 min left
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?session_id=${original}`, { headers: { origin: `http://127.0.0.1:${port}` } });
  const msgs = [];
  ws.on("message", (raw) => msgs.push(JSON.parse(raw)));
  await sleep(450);

  const renewals = msgs.filter((m) => m.type === "link");
  assert.ok(renewals.length >= 2, `got ${renewals.length} renewals`);
  const fresh = other.roomLinks.verify(renewals.at(-1).link);
  const orig = other.roomLinks.verify(original);
  assert.equal(fresh.roomId, orig.roomId, "same room");
  assert.ok(fresh.expiresAt > orig.expiresAt + 25 * 60_000, "renewed link lasts a full lifetime from now");
  // After the original expires, the renewed link still gets back in.
  assert.ok(other.roomLinks.verify(renewals.at(-1).link, orig.expiresAt + 60_000).ok);
  assert.equal(other.roomLinks.verify(original, orig.expiresAt + 60_000).reason, "expired");
  ws.close();
  await other.close();
});

test("close() finishes promptly despite sockets a browser leaves open", async () => {
  const cfg = { ...loadConfig({ PORT: "0", HOST: "127.0.0.1" }), tls: null };
  const other = createServer(cfg, { log: silent });
  const { port } = await other.listen();

  // A pre-connected socket that never sends a request (Chrome does this).
  const pre = net.connect(port, "127.0.0.1");
  pre.on("error", () => {});
  await new Promise((r) => pre.once("connect", r));
  // A call socket whose client never answers the close frame (asleep).
  const token = other.roomLinks.issue().token;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?session_id=${token}`, { headers: { origin: `http://127.0.0.1:${port}` } });
  ws.on("error", () => {});
  await new Promise((r) => ws.once("message", r));
  ws._socket.pause();

  const t0 = Date.now();
  await other.close(200);
  assert.ok(Date.now() - t0 < 2000, `close took ${Date.now() - t0} ms`);
  pre.destroy();
  ws.terminate();
});

test("WS: oversized messages and floods close the socket without crashing", async () => {
  const big = await connect(link("room-big"));
  big.ws.send("x".repeat(70 * 1024));
  assert.equal(await big.closed, 1009);

  const flood = await connect(link("room-flood"));
  for (let i = 0; i < 350; i++) flood.ws.send("{}");
  assert.equal(await flood.closed, 1008);

  await sleep(50);
  const ok = await connect(link("room-after"));
  assert.equal((await ok.next()).type, "init", "server still serving");
  ok.ws.close();
  await ok.closed;
  assert.deepEqual(await app.rooms.stats(), { rooms: 0, peers: 0 }, "all rooms cleaned up");
});
