import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { execFileSync } from "node:child_process";
import { WebSocket } from "ws";
import { loadConfig } from "../config.js";
import { createServer } from "../create-server.js";

const silent = { info() {}, error() {} };
let dir, app, port;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tls-test-"));
  const cert = path.join(dir, "cert.pem"), key = path.join(dir, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=test",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const config = loadConfig({ PORT: "0", HOST: "127.0.0.1", TLS_CERT: cert, TLS_KEY: key });
  app = createServer(config, { log: silent });
  ({ port } = await app.listen());
});

after(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (mod, options) =>
  new Promise((resolve, reject) => {
    mod.get({ host: "127.0.0.1", port, rejectUnauthorized: false, ...options }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on("error", reject);
  });

test("TLS port: https:// works as before", async () => {
  const res = await get(https, { path: "/healthz" });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { status: "ok" });
});

test("TLS port: plain http:// is redirected to https:// on the same host and port (Safari)", async () => {
  const res = await get(http, { path: "/room?session_id=abc", headers: { host: `125.63.67.206:${port}` } });
  assert.equal(res.status, 301);
  assert.equal(res.headers.location, `https://125.63.67.206:${port}/room?session_id=abc`);

  const bad = await get(http, { path: "/", headers: { host: "evil.example/phish?" } });
  assert.equal(bad.status, 400, "a malformed Host header is refused, not echoed");
});

test("TLS port: the call socket (wss://) still connects", async () => {
  const link = app.roomLinks.issue().token;
  const ws = new WebSocket(`wss://127.0.0.1:${port}/?session_id=${link}`, {
    rejectUnauthorized: false,
    headers: { origin: `https://127.0.0.1:${port}` },
  });
  const init = await new Promise((resolve, reject) => {
    ws.once("message", (raw) => resolve(JSON.parse(raw)));
    ws.once("error", reject);
  });
  assert.equal(init.type, "init");
  ws.close();
});

test("TLS port: close() isn't held up by connections that never send anything", async () => {
  const dirConfig = loadConfig({ PORT: "0", HOST: "127.0.0.1",
    TLS_CERT: path.join(dir, "cert.pem"), TLS_KEY: path.join(dir, "key.pem") });
  const other = createServer(dirConfig, { log: silent });
  const { port: p } = await other.listen();
  const idle = net.connect(p, "127.0.0.1"); // connects, sends nothing
  idle.on("error", () => {});
  await new Promise((r) => idle.once("connect", r));
  const t0 = Date.now();
  await other.close(100);
  assert.ok(Date.now() - t0 < 2000, `close took ${Date.now() - t0} ms`);
  idle.destroy();
});
