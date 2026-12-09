import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { loadConfig } from "../config.js";
import { createServer } from "../create-server.js";

const silent = { info() {}, error() {} };
const HEARTBEAT_MS = 150;
let app;
let base;
let origin;

before(async () => {
  // Plain HTTP on a random port, regardless of any local certs; fast heartbeat.
  const defaults = loadConfig({ PORT: "0", HOST: "127.0.0.1" });
  const config = { ...defaults, tls: null, limits: { ...defaults.limits, wsHeartbeatMs: HEARTBEAT_MS } };
  app = createServer(config, { log: silent });
  const { port } = await app.listen();
  base = `127.0.0.1:${port}`;
  origin = `http://${base}`;
});

after(() => app.close());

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

  const room = await fetch(`${origin}/api/new-room`);
  assert.match((await room.json()).roomId, /^[a-f0-9]{6}$/);

  const h = health.headers;
  assert.match(h.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(h.get("x-frame-options"), "DENY");
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.equal(h.get("x-powered-by"), null);
});

test("WS: rejects foreign/missing origins and bad room ids", async () => {
  assert.equal((await connect("r1", {})).status, 403);
  assert.equal((await connect("r1", { origin: "http://evil.example" })).status, 403);
  assert.equal((await connect("r1", { origin: `https://${base}` })).status, 403);
  assert.equal((await connect("bad%20id")).status, 400);
});

test("WS: join/leave flow and sanitized relay", async () => {
  const a = await connect("room-relay");
  const initA = await a.next();
  assert.deepEqual(initA, { type: "init", peerId: initA.peerId, peers: [] });

  const b = await connect("room-relay");
  const initB = await b.next();
  assert.deepEqual(initB.peers, [initA.peerId]);
  assert.deepEqual(await a.next(), { type: "peer_joined", peerId: initB.peerId });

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
  for (let i = 0; i < 5; i++) peers.push(await connect("room-full"));
  const sixth = await connect("room-full");
  assert.deepEqual(await sixth.next(), { type: "error", message: "Room is full (max 5 users)" });
  assert.equal(await sixth.closed, 1008);
  for (const p of peers) p.ws.close();
  await Promise.all(peers.map((p) => p.closed));
});

test("WS: heartbeat drops a client that stops answering pings", async () => {
  const live = await connect("room-heartbeat");
  await live.next(); // init
  const ghost = await connect("room-heartbeat", { origin }, { autoPong: false });
  const ghostId = (await ghost.next()).peerId;
  assert.deepEqual(await live.next(), { type: "peer_joined", peerId: ghostId });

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

test("close() finishes promptly despite sockets a browser leaves open", async () => {
  const cfg = { ...loadConfig({ PORT: "0", HOST: "127.0.0.1" }), tls: null };
  const other = createServer(cfg, { log: silent });
  const { port } = await other.listen();

  // A pre-connected socket that never sends a request (Chrome does this).
  const pre = net.connect(port, "127.0.0.1");
  pre.on("error", () => {});
  await new Promise((r) => pre.once("connect", r));
  // A call socket whose client never answers the close frame (asleep).
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?session_id=shutdown`, { headers: { origin: `http://127.0.0.1:${port}` } });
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
  const big = await connect("room-big");
  big.ws.send("x".repeat(70 * 1024));
  assert.equal(await big.closed, 1009);

  const flood = await connect("room-flood");
  for (let i = 0; i < 350; i++) flood.ws.send("{}");
  assert.equal(await flood.closed, 1008);

  await sleep(50);
  const ok = await connect("room-after");
  assert.equal((await ok.next()).type, "init", "server still serving");
  ok.ws.close();
  await ok.closed;
  assert.deepEqual(await app.rooms.stats(), { rooms: 0, peers: 0 }, "all rooms cleaned up");
});
