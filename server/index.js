import { loadConfig, loadDotEnv, loadOrCreateRoomSecret } from "./config.js";
import { createServer } from "./create-server.js";
import { lanAddress } from "./lib/network.js";

let config;
try {
  loadDotEnv();
  config = loadConfig();
  if (!config.roomSecret) config = { ...config, roomSecret: loadOrCreateRoomSecret() };
} catch (err) {
  console.error(`Config error: ${err.message}`);
  process.exit(1);
}

const app = createServer(config);
const { port } = await app.listen();

const proto = config.tls ? "https" : "http";
const lan = lanAddress();
console.log(`Server running → ${proto}://localhost:${port}`);
if (lan) console.log(`  On your network → ${proto}://${lan}:${port}`);
if (!config.tls)
  console.log(
    "  ⚠  No TLS certs found — running HTTP. Camera/mic only work at http://localhost;\n" +
      "     other devices need HTTPS (see README).",
  );

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down…`);
    setTimeout(() => {
      console.error("Shutdown timed out, forcing exit");
      process.exit(1);
    }, config.shutdownTimeoutMs).unref();
    await app.close();
    process.exit(0);
  });
}
