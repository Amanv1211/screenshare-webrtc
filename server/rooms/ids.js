import { randomBytes } from "node:crypto";

export const ROOM_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const PEER_ID_RE = /^[a-f0-9]{6}$/;

export const newRoomId = () => randomBytes(3).toString("hex");
export const newPeerId = () => randomBytes(3).toString("hex");
