import { randomBytes } from "node:crypto";

// Room IDs and links: see room-links.js.
export const PEER_ID_RE = /^[a-f0-9]{6}$/;

export const newPeerId = () => randomBytes(3).toString("hex");
