import { PEER_ID_RE } from "../rooms/ids.js";

/**
 * Wire protocol.
 *
 * Server → client (never carry `from`):
 *   { type: "init", peerId, peers, link }  you joined; `peers` are already in the room
 *   { type: "link", link }             a renewed signed link for this room (sent
 *                                      periodically, so long meetings outlast it)
 *   { type: "peer_joined", peerId }
 *   { type: "peer_left", peerId }
 *   { type: "error", message }
 *
 * Client → server → one peer (server adds `from`):
 *   { type: "offer" | "answer", to, offer | answer: { type, sdp } }
 *   { type: "candidate", to, candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } }
 */

/**
 * Validate a client message and rebuild it from known fields only, so a
 * client can never relay anything else (e.g. a forged "peer_left").
 * Returns `{ to, message }` or null if the message must be dropped.
 */
export function sanitizeSignal(data) {
  if (!data || typeof data !== "object") return null;
  if (typeof data.to !== "string" || !PEER_ID_RE.test(data.to)) return null;

  switch (data.type) {
    case "offer":
    case "answer": {
      const desc = data[data.type];
      if (!desc || desc.type !== data.type || typeof desc.sdp !== "string") return null;
      return { to: data.to, message: { type: data.type, [data.type]: { type: desc.type, sdp: desc.sdp } } };
    }
    case "candidate": {
      const c = data.candidate;
      if (!c || typeof c.candidate !== "string") return null;
      return {
        to: data.to,
        message: {
          type: "candidate",
          candidate: {
            candidate: c.candidate,
            sdpMid: typeof c.sdpMid === "string" ? c.sdpMid : null,
            sdpMLineIndex: Number.isInteger(c.sdpMLineIndex) ? c.sdpMLineIndex : null,
            usernameFragment: typeof c.usernameFragment === "string" ? c.usernameFragment : null,
          },
        },
      };
    }
    default:
      return null;
  }
}
