import http from "node:http";
import https from "node:https";
import { createApp } from "./http/app.js";
import { attachSignaling } from "./signaling/attach.js";
import { LocalHub } from "./signaling/local-hub.js";
import { MemoryRoomStore } from "./rooms/memory-store.js";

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
  const app = createApp(config);
  const server = config.tls ? https.createServer(config.tls, app) : http.createServer(app);
  const signaling = attachSignaling(server, { config, rooms, hub, log });

  return {
    server,
    rooms,

    /** @returns {Promise<import("node:net").AddressInfo>} */
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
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
      server.closeIdleConnections();
      await signaling.close(graceMs);
      server.closeAllConnections();
      await closed;
    },
  };
}
