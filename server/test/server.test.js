import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { loadConfig } from "../config.js";
import { createServer } from "../create-server.js";

const silent = { info() {}, error() {} };
let app;
let base;
let origin;

before(async () => {
  // Plain HTTP on a random port, regardless of any local certs.
  const config = { ...loadConfig({ PORT: "0", HOST: "127.0.0.1" }), tls: null };
  app = createServer(config, { log: silent });
  const { port } = await app.listen();
  base = `127.0.0.1:${port}`;
  origin = `http://${base}`;
});

after(() => app.close());

/** Open a socket; resolves with { ws, inbox, next() } or { status } if rejected. */
function connect(room, headers = { origin }) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${base}/?session_id=${room}`, { headers });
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
