import http from "node:http";

// First byte of every TLS connection (a handshake record).
const TLS_HANDSHAKE = 0x16;
// A connection that sends nothing this long is dropped before it's classified.
const SNIFF_TIMEOUT_MS = 10_000;
// Host header we're willing to echo back: name/IPv4 or [IPv6], optional port.
const VALID_HOST = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/**
 * Let an HTTPS server's port also answer plain http://, with a redirect to
 * https:// on the same host and port.
 *
 * Safari opens a typed "host:port" as http://. A TLS-only port just drops
 * that connection, which Safari shows as "the network connection was lost";
 * Chrome tries https:// first, so the same address works there.
 *
 * Each new connection is classified by its first byte: TLS handshakes go to
 * the server's own handler unchanged, anything else to a tiny redirect server.
 *
 * @param {import("node:https").Server} server
 * @returns {{ closePending(): void }}  drops connections still being classified
 */
export function redirectPlainHttp(server) {
  const redirect = http.createServer((req, res) => {
    const host = req.headers.host;
    if (!host || !VALID_HOST.test(host)) {
      res.writeHead(400, { "Content-Type": "text/plain", Connection: "close" }).end("Use https://\n");
      return;
    }
    const path = req.url?.startsWith("/") ? req.url : "/";
    res
      .writeHead(301, { Location: `https://${host}${path}`, "Cache-Control": "no-store", Connection: "close" })
      .end();
  });

  const tlsHandlers = server.listeners("connection");
  server.removeAllListeners("connection");
  const pending = new Set();

  server.on("connection", (socket) => {
    pending.add(socket);
    socket.on("error", () => socket.destroy()); // a reset before we know what it is
    socket.setTimeout(SNIFF_TIMEOUT_MS, () => socket.destroy());
    socket.once("close", () => pending.delete(socket));
    socket.once("data", (chunk) => {
      pending.delete(socket);
      socket.setTimeout(0);
      socket.pause();
      socket.unshift(chunk);
      if (chunk[0] === TLS_HANDSHAKE) for (const handler of tlsHandlers) handler.call(server, socket);
      else redirect.emit("connection", socket);
      process.nextTick(() => socket.resume());
    });
  });

  return {
    closePending() {
      for (const socket of pending) socket.destroy();
      redirect.closeAllConnections();
    },
  };
}
