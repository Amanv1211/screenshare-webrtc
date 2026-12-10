import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";

/**
 * Calls recorded by the host's browser.
 *
 * The browser draws the call (screen large, cameras beside it) at 720p,
 * records it with MediaRecorder and uploads a chunk every few seconds, so a
 * closed tab or a crash loses only the last few seconds. Chunks are appended
 * in order to `<roomId>_<YYYY-MM-DD_HH-MM-SS>.part.<mp4|webm>`. When the
 * recording ends (the host stops, or nothing arrives for `idleMs`), ffmpeg
 * turns it into a seekable `<same name>.mp4`: H.264 video is copied as is
 * (no re-encoding on this machine), anything else is converted; audio becomes
 * AAC so the file plays everywhere. Without ffmpeg, or if it fails, the
 * browser's own file is kept.
 *
 * Emits "change" (roomId) when a room starts or stops recording.
 */

// What the browser may record in (MediaRecorder types, e.g. "video/mp4;codecs=avc1.42E01F,mp4a.40.2").
const MIME_RE = /^video\/(mp4|webm)(;codecs=[A-Za-z0-9.,]+)?$/;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
// <roomId>_<date>_<time>[-n].<ext>, finished files only.
export const RECORDING_NAME_RE = /^([A-Za-z0-9_-]{22})_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-\d+)?\.(?:mp4|webm)$/;

const pad = (n) => String(n).padStart(2, "0");
/** Server-local time, e.g. 2026-12-10_15-30-00 (sorts by time, safe in file names). */
const stamp = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

function run(cmd, args) {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      // Lower priority: never compete with the call signaling.
      child = spawn("nice", ["-n", "10", cmd, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      return resolve({ ok: false, out: "" });
    }
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", () => resolve({ ok: false, out }));
    child.on("close", (code) => resolve({ ok: code === 0, out }));
  });
}

export class RecordingStore extends EventEmitter {
  #dir;
  #maxActive;
  #minFreeBytes;
  #maxBytes;
  #idleMs;
  #log;
  /** @type {Map<string, any>} id → active recording */
  #active = new Map();
  #byRoom = new Map(); // roomId → id
  #converting = new Set(); // base names being converted
  #jobs = Promise.resolve(); // conversions run one at a time
  #ffmpeg = null; // null: not checked yet

  /** @param {{ dir: string, maxActive: number, minFreeBytes: number, maxBytes: number, idleMs: number }} options */
  constructor({ dir, maxActive, minFreeBytes, maxBytes, idleMs }, { log = console } = {}) {
    super();
    this.#dir = dir;
    this.#maxActive = maxActive;
    this.#minFreeBytes = minFreeBytes;
    this.#maxBytes = maxBytes;
    this.#idleMs = idleMs;
    this.#log = log;
  }

  get dir() {
    return this.#dir;
  }

  /** The room's recording right now: { startedAt } or null. */
  activeFor(roomId) {
    const rec = this.#active.get(this.#byRoom.get(roomId));
    return rec ? { startedAt: rec.startedAt } : null;
  }

  async #freeBytes() {
    try {
      const s = await fs.statfs(this.#dir);
      return s.bavail * s.bsize;
    } catch {
      return Infinity; // can't tell: don't block recording on it
    }
  }

  /**
   * Start recording a room. Only the room's host gets here (signaling checks).
   * @returns {Promise<{ ok: true, id: string, token: string } | { ok: false, message: string }>}
   */
  async start(roomId, mimeType) {
    const mime = typeof mimeType === "string" ? mimeType.replace(/\s|"/g, "") : "";
    const match = MIME_RE.exec(mime);
    if (!match) return { ok: false, message: "This browser can't record in a supported format." };
    if (this.#byRoom.has(roomId)) return { ok: false, message: "This call is already being recorded." };
    if (this.#active.size >= this.#maxActive)
      return { ok: false, message: "Too many calls are being recorded right now. Try again later." };

    await fs.mkdir(this.#dir, { recursive: true });
    if ((await this.#freeBytes()) < this.#minFreeBytes)
      return { ok: false, message: "The server is almost out of disk space, so it can't record." };
    if (this.#byRoom.has(roomId)) return { ok: false, message: "This call is already being recorded." };

    const ext = match[1];
    const startedAt = Date.now();
    let base = `${roomId}_${stamp(new Date(startedAt))}`;
    for (let n = 2; await this.#taken(base); n++) base = `${roomId}_${stamp(new Date(startedAt))}-${n}`;

    const id = randomBytes(16).toString("base64url");
    const rawPath = path.join(this.#dir, `${base}.part.${ext}`);
    const stream = createWriteStream(rawPath, { flags: "wx" });
    await new Promise((resolve, reject) => stream.once("open", resolve).once("error", reject));

    const rec = {
      id, roomId, base, ext, rawPath, stream, startedAt,
      token: randomBytes(32),
      nextSeq: 0, bytes: 0, idleTimer: null, writing: Promise.resolve(),
    };
    this.#active.set(id, rec);
    this.#byRoom.set(roomId, id);
    this.#armIdle(rec);
    this.#log.info(`[${roomId.slice(0, 6)}] recording started: ${base}`);
    this.emit("change", roomId);
    return { ok: true, id, token: rec.token.toString("base64url") };
  }

  async #taken(base) {
    const names = await fs.readdir(this.#dir);
    return names.some((n) => n.startsWith(`${base}.`));
  }

  #armIdle(rec) {
    clearTimeout(rec.idleTimer);
    rec.idleTimer = setTimeout(() => this.#end(rec, "no upload for a while"), this.#idleMs);
    rec.idleTimer.unref();
  }

  #recording(id, token) {
    const rec = typeof id === "string" && ID_RE.test(id) ? this.#active.get(id) : undefined;
    if (!rec) return { status: 404 };
    const given = Buffer.from(typeof token === "string" ? token : "", "base64url");
    if (given.length !== rec.token.length || !timingSafeEqual(given, rec.token)) return { status: 403 };
    return { rec };
  }

  /**
   * One chunk, in order. Re-sent chunks (a retried upload) are accepted and ignored.
   * @returns {Promise<{ status: number, message?: string, expected?: number }>}
   */
  async append(id, token, seq, data) {
    const { rec, status } = this.#recording(id, token);
    if (!rec) return { status };
    if (!Number.isInteger(seq) || seq < 0) return { status: 400 };
    if (seq < rec.nextSeq) return { status: 200 }; // already have it
    if (seq > rec.nextSeq) return { status: 409, expected: rec.nextSeq };
    if (rec.bytes + data.length > this.#maxBytes) {
      this.#end(rec, "size limit");
      return { status: 413, message: "The recording reached its size limit and was saved." };
    }
    if ((await this.#freeBytes()) < this.#minFreeBytes / 4) {
      this.#end(rec, "disk almost full");
      return { status: 507, message: "The server ran low on disk space, so the recording was stopped and saved." };
    }
    if (seq !== rec.nextSeq || !this.#active.has(id)) return { status: 200 }; // raced with a duplicate / ended
    rec.nextSeq++;
    rec.bytes += data.length;
    this.#armIdle(rec);
    rec.writing = rec.writing.then(
      () => new Promise((resolve) => rec.stream.write(data, () => resolve())),
    );
    await rec.writing;
    return { status: 200 };
  }

  /** The host stopped recording (after uploading every chunk). */
  async finish(id, token) {
    const { rec, status } = this.#recording(id, token);
    if (!rec) return { status };
    await this.#end(rec, "stopped by the host");
    return { status: 200 };
  }

  async #end(rec, why) {
    if (!this.#active.has(rec.id)) return;
    clearTimeout(rec.idleTimer);
    this.#active.delete(rec.id);
    this.#byRoom.delete(rec.roomId);
    this.emit("change", rec.roomId);
    await rec.writing;
    await new Promise((resolve) => rec.stream.end(resolve));
    const mins = ((Date.now() - rec.startedAt) / 60000).toFixed(1);
    this.#log.info(`[${rec.roomId.slice(0, 6)}] recording ended (${why}): ${rec.base}, ${mins} min, ${rec.bytes} bytes`);
    this.#queue(rec.base, rec.rawPath, rec.ext);
  }

  #queue(base, rawPath, ext) {
    this.#converting.add(base);
    this.#jobs = this.#jobs
      .then(() => this.#convert(base, rawPath, ext))
      .catch((err) => this.#log.error(`recording ${base}: conversion failed`, err))
      .finally(() => this.#converting.delete(base));
    return this.#jobs;
  }

  /** Make the finished file: a seekable MP4 when ffmpeg is here, else the browser's own file. */
  async #convert(base, rawPath, ext) {
    const { size } = await fs.stat(rawPath).catch(() => ({ size: 0 }));
    if (size === 0) return fs.rm(rawPath, { force: true }); // nothing was recorded

    const keepRaw = () => fs.rename(rawPath, path.join(this.#dir, `${base}.${ext}`));
    this.#ffmpeg ??= (await run("ffmpeg", ["-version"])).ok;
    if (!this.#ffmpeg) return keepRaw();

    const probe = await run("ffprobe", [
      "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", rawPath,
    ]);
    const h264 = probe.ok && probe.out.trim() === "h264";
    const tmp = path.join(this.#dir, `${base}.converting.mp4`);
    const video = h264 ? ["-c:v", "copy"] : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"];
    const result = await run("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error", "-fflags", "+genpts", "-i", rawPath,
      "-map", "0:v:0?", "-map", "0:a:0?", ...video, "-c:a", "aac", "-b:a", "128k",
      "-movflags", "+faststart", tmp,
    ]);
    if (!result.ok) {
      await fs.rm(tmp, { force: true });
      this.#log.error(`recording ${base}: ffmpeg failed, keeping the browser's file. ${result.out.slice(-300)}`);
      return keepRaw();
    }
    await fs.rename(tmp, path.join(this.#dir, `${base}.mp4`));
    await fs.rm(rawPath, { force: true });
  }

  /** After a restart: finish recordings the server was writing or converting when it stopped. */
  async recover() {
    let names;
    try {
      names = await fs.readdir(this.#dir);
    } catch {
      return; // no recordings yet
    }
    for (const name of names) {
      if (name.includes(".converting.")) await fs.rm(path.join(this.#dir, name), { force: true });
    }
    for (const name of names) {
      const m = /^(.+)\.part\.(mp4|webm)$/.exec(name);
      if (m) this.#queue(m[1], path.join(this.#dir, name), m[2]);
    }
    return this.#jobs;
  }

  /**
   * A room's recordings, newest first: finished files, plus any still
   * recording or being converted.
   * `recordedAt` is when it started, in the server's local time ("2026-12-10 15:30:00").
   * @returns {Promise<Array<{ name: string | null, status: "recording" | "processing" | "ready", size: number, recordedAt: string }>>}
   */
  async list(roomId) {
    let names = [];
    try {
      names = await fs.readdir(this.#dir);
    } catch {
      /* no recordings yet */
    }
    const out = [];
    for (const name of names) {
      if (!name.startsWith(`${roomId}_`)) continue;
      const finished = RECORDING_NAME_RE.test(name);
      const part = /^(.+)\.part\.(mp4|webm)$/.exec(name);
      if (!finished && !part) continue;
      const stat = await fs.stat(path.join(this.#dir, name)).catch(() => null);
      if (!stat) continue;
      const base = finished ? name.replace(/\.(mp4|webm)$/, "") : part[1];
      const active = [...this.#active.values()].some((r) => r.base === base);
      out.push({
        name: finished ? name : null,
        status: finished ? "ready" : active ? "recording" : "processing",
        size: stat.size,
        recordedAt: base.slice(23, 33) + " " + base.slice(34, 42).replaceAll("-", ":"),
        base,
      });
    }
    return out.sort((a, b) => b.base.localeCompare(a.base)).map(({ base, ...r }) => r);
  }

  /** Absolute path of a finished recording, or null. */
  filePath(name) {
    return typeof name === "string" && RECORDING_NAME_RE.test(name) ? path.join(this.#dir, name) : null;
  }

  /** Shutting down: stop taking uploads and close the files (recover() finishes them next start). */
  async close() {
    for (const rec of this.#active.values()) {
      clearTimeout(rec.idleTimer);
      await rec.writing;
      await new Promise((resolve) => rec.stream.end(resolve));
    }
    this.#active.clear();
    this.#byRoom.clear();
  }
}
