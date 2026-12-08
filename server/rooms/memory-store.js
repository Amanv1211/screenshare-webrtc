import { newPeerId } from "./ids.js";

/**
 * Room membership held in this process's memory.
 *
 * This is the RoomStore interface the signaling layer depends on. Every method
 * is async so a shared backend (e.g. Redis) can implement the same contract
 * for multi-instance deployments without touching the signaling code:
 *
 *   join(roomId)          → { peerId, peers: string[] } | null when full
 *   leave(roomId, peerId) → string[] peers still in the room
 *   stats()               → { rooms, peers }
 */
export class MemoryRoomStore {
  #rooms = new Map(); // roomId → Set<peerId>
  #maxPeers;

  constructor({ maxPeers }) {
    this.#maxPeers = maxPeers;
  }

  async join(roomId) {
    const members = this.#rooms.get(roomId) ?? new Set();
    if (members.size >= this.#maxPeers) return null;

    let peerId;
    do peerId = newPeerId();
    while (members.has(peerId));

    const peers = [...members];
    members.add(peerId);
    this.#rooms.set(roomId, members);
    return { peerId, peers };
  }

  async leave(roomId, peerId) {
    const members = this.#rooms.get(roomId);
    if (!members) return [];
    members.delete(peerId);
    if (members.size === 0) this.#rooms.delete(roomId);
    return [...members];
  }

  async stats() {
    let peers = 0;
    for (const members of this.#rooms.values()) peers += members.size;
    return { rooms: this.#rooms.size, peers };
  }
}
