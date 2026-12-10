import { PEER_ID_RE } from "../rooms/ids.js";

/**
 * Wire protocol.
 *
 * Server → client (never carry `from`):
 *   { type: "init", peerId, peers, link, hosts, screen }  you joined; `peers` are already
 *                                      in the room; `hosts` are the peer ids that may remove
 *                                      people; `screen` is who is presenting ({ peerId, streamId })
 *                                      or null
 *   { type: "link", link }             a renewed signed link for this room (sent
 *                                      periodically, so long meetings outlast it)
 *   { type: "peer_joined", peerId, host }
 *   { type: "peer_left", peerId }
 *   { type: "error", message }
 *   { type: "kicked", message }        the host removed you; the socket closes (1008)
 *   { type: "screen", peerId, streamId? }  who presents now (to everyone, the presenter
 *                                      included, which is their go-ahead); peerId null:
 *                                      nobody. `streamId` is the MediaStream their screen
 *                                      arrives in, so it isn't mistaken for their camera.
 *   { type: "share_denied", message }  someone else is already presenting
 *   { type: "recording", elapsedMs }   the call has been recorded for elapsedMs (ms), or
 *                                      null: not any more. `init.recording` carries it too.
 *                                      (Elapsed, not a start time: clocks may differ.)
 *   { type: "record_started", id, token }  to the host: upload the recording with these
 *   { type: "record_denied", message } to the host: can't record (and why)
 *
 * Client → server (handled by the server itself):
 *   { type: "kick", peerId }           host only: remove a participant from the room
 *   { type: "share_start", streamId }  ask to present; one person at a time
 *   { type: "share_stop" }             stop presenting (also implied by leaving)
 *   { type: "record_start", mimeType } host only: start recording; the browser then
 *                                      uploads chunks over HTTP (http/app.js)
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
