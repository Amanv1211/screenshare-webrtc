import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Room links are capabilities: `<roomId>.<expiresAt>.<signature>`.
 *
 * - roomId: 128 random bits, so rooms can't be guessed or enumerated.
 * - expiresAt: unix seconds; after it the link no longer lets anyone join.
 * - signature: HMAC-SHA256 of `roomId.expiresAt` with the server's secret,
 *   so only links this server (or anything holding ROOM_SECRET, e.g. the
 *   PolicyX CRM later) issued are accepted. Forged or edited links fail.
 *
 * All parts are URL-safe, so the whole link fits in `?session_id=`.
 */
export const ROOM_LINK_RE = /^([A-Za-z0-9_-]{22})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;
export const HOST_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

/** @param {{ secret: string | Buffer, ttlSeconds: number }} options */
export function createRoomLinks({ secret, ttlSeconds }) {
  const sign = (body) => createHmac("sha256", secret).update(body).digest("base64url");

  return {
    /** A new room and its link. */
    issue(now = Date.now()) {
      return this.renew(randomBytes(16).toString("base64url"), now);
    },

    /**
     * A fresh link to an existing room. Only handed to people already in the
     * room, so a long meeting outlives the original link: their reconnects and
     * page reloads keep working while the shared link still expires.
     */
    renew(roomId, now = Date.now()) {
      const exp = Math.floor(now / 1000) + ttlSeconds;
      const body = `${roomId}.${exp}`;
      return { token: `${body}.${sign(body)}`, roomId, expiresAt: exp * 1000 };
    },

    /**
     * The room's host key: proof of having created the room. Only the
     * creator gets it (from /api/new-room); it never appears in the shared
     * link. Like links it's an HMAC, so nothing is stored, and it never
     * expires. "host:" can't collide with a link's `roomId.exp` body.
     */
    hostKey(roomId) {
      return sign(`host:${roomId}`);
    },

    /**
     * A download link for a finished recording, valid until `exp` (unix
     * seconds). Handed out only to the room's host (see http/app.js).
     */
    signRecording(name, exp) {
      return sign(`rec:${name}.${exp}`);
    },

    /** Whether `sig` is a valid, unexpired download signature for `name`. */
    isRecordingSig(name, exp, sig, now = Date.now()) {
      if (typeof sig !== "string" || !HOST_KEY_RE.test(sig) || !/^\d{1,12}$/.test(String(exp))) return false;
      if (Number(exp) * 1000 <= now) return false;
      const expected = Buffer.from(this.signRecording(name, exp), "base64url");
      const given = Buffer.from(sig, "base64url");
      return given.length === expected.length && timingSafeEqual(given, expected);
    },

    /** Whether `key` is this room's host key. */
    isHostKey(roomId, key) {
      if (typeof key !== "string" || !HOST_KEY_RE.test(key)) return false;
      const expected = Buffer.from(this.hostKey(roomId), "base64url");
      const given = Buffer.from(key, "base64url");
      return given.length === expected.length && timingSafeEqual(given, expected);
    },

    /**
     * @returns {{ ok: true, roomId: string, expiresAt: number }
     *         | { ok: false, reason: "invalid" | "expired" }}
     */
    verify(token, now = Date.now()) {
      const match = ROOM_LINK_RE.exec(typeof token === "string" ? token : "");
      if (!match) return { ok: false, reason: "invalid" };
      const [, roomId, exp, sig] = match;
      const expected = Buffer.from(sign(`${roomId}.${exp}`), "base64url");
      const given = Buffer.from(sig, "base64url");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return { ok: false, reason: "invalid" };
      }
      const expiresAt = Number(exp) * 1000;
      if (expiresAt <= now) return { ok: false, reason: "expired" };
      return { ok: true, roomId, expiresAt };
    },
  };
}
