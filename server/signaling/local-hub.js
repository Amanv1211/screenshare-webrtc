import { WebSocket } from "ws";

/**
 * Delivers messages to peers whose sockets are connected to this process.
 *
 * Multi-instance deployments replace this with a pub/sub-backed hub exposing
 * the same methods, so a peer on instance A can message a peer on instance B.
 */
export class LocalHub {
  #sockets = new Map(); // "roomId\0peerId" → WebSocket

  #key(roomId, peerId) {
    return `${roomId}\0${peerId}`;
  }

  register(roomId, peerId, ws) {
    this.#sockets.set(this.#key(roomId, peerId), ws);
  }

  unregister(roomId, peerId) {
    this.#sockets.delete(this.#key(roomId, peerId));
  }

  /** @returns {boolean} whether the message was handed to an open socket */
  send(roomId, peerId, message) {
    const ws = this.#sockets.get(this.#key(roomId, peerId));
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  }

  /** Close one peer's socket (e.g. removed by the host). */
  disconnect(roomId, peerId, code, reason) {
    this.#sockets.get(this.#key(roomId, peerId))?.close(code, reason);
  }

  closeAll(code, reason) {
    for (const ws of this.#sockets.values()) ws.close(code, reason);
  }
}
