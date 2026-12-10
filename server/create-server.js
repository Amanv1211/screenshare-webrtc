import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { createApp } from "./http/app.js";
import { redirectPlainHttp } from "./http/plain-redirect.js";
import { attachSignaling } from "./signaling/attach.js";
import { LocalHub } from "./signaling/local-hub.js";
import { MemoryRoomStore } from "./rooms/memory-store.js";
import { createRoomLinks } from "./rooms/room-links.js";
import { RecordingStore } from "./recordings/store.js";

/**
 * Wire the app together. Dependencies can be swapped (e.g. a shared room
 * store and hub for multi-instance deployments) without touching the rest.
 */
export function createServer(
  config,
  {
    rooms = new MemoryRoomStore({ maxPeers: config.maxPeers }),
    hub = new LocalHub(),
    log = console,
  } = {},
) {
  // No secret (tests, embedding): a per-process one; links die with the process.
  const roomLinks = createRoomLinks({
    secret: config.roomSecret ?? randomBytes(32),
    ttlSeconds: config.roomTtlSeconds,
  });
  const recordings = new RecordingStore(config.recordings, { log });
  const app = createApp(config, { roomLinks, recordings });
  const server = config.tls ? https.createServer(config.tls, app) : http.createServer(app);
  // Over TLS, a plain http:// visit to the same port gets a redirect to https://.
  const plain = config.tls ? redirectPlainHttp(server) : null;
  const signaling = attachSignaling(server, { config, rooms, hub, roomLinks, recordings, log });

  return {
    server,
    rooms,
    roomLinks,
    recordings,

    /** @returns {Promise<import("node:net").AddressInfo>} */
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
          // Recordings cut off by a restart are finished in the background.
          recordings.recover().catch((err) => log.error("recordings: recovery failed", err));
          resolve(server.address());
        });
      });
    },

    /**
     * Stop accepting, close call sockets with 1001 "going away" (cutting off
     * any that don't answer within `graceMs`), then drop remaining HTTP
     * sockets. Browsers leave sockets open with no request on them (Chrome
     * pre-connects); left alone they hold server.close() open indefinitely.
     */
    async close(graceMs = 1000) {
      const closed = new Promise((resolve) => server.close(() => resolve()));
      plain?.closePending();
      server.closeIdleConnections();
      await signaling.close(graceMs);
      await recordings.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
