# WebRTC Video Call — Screen Share, Video & Audio

A self-hosted, peer-to-peer video calling app built with WebRTC, Node.js and React. Each room holds up to **5 people** (configurable), with video, audio and screen sharing.

## Features

- Multi-user rooms (full mesh: every person connects to every other)
- Video, audio and screen sharing; camera and mic are optional
- One presenter at a time: their screen fills most of the window, with the cameras in a column beside it
- The room's creator (host) can remove people and record the call (720p MP4, saved on the server)
- Shareable room links that work across your local network
- No external services required; everything is configured through environment variables
- Hardened signaling: origin checks, strict message validation, rate and size limits, CSP

## Tech stack

| Part | Stack |
|---|---|
| Server | Node.js 24 LTS (≥ 22.12 works; ES modules), Express 5, `ws` 8 for signaling |
| Client | React 19, Vite 8, Tailwind CSS 4 |
| Media | WebRTC, browser to browser; the server only relays connection setup messages |

## Quick start

```bash
npm install          # server dependencies
npm run build        # install + build the React client into client/dist
npm start            # http://localhost:3000
```

Development:

```bash
npm run dev          # server with auto-restart on changes
npm test             # server unit + integration tests
```

Changes under `client/src` need `npm run build` before the server will serve them.

## HTTPS (needed for other devices)

Browsers only allow camera and mic on `https://` pages or on `http://localhost`. On plain `http://<LAN-IP>` the browser hides the mic completely: that device can watch and listen, but nobody hears it. The app warns about this on the share link and on the join screen. To join from other devices, create a local certificate with [mkcert](https://github.com/FiloSottile/mkcert):

```bash
sudo apt install mkcert
mkcert -install
mkcert localhost 127.0.0.1 <your-local-ip>
```

Either rename the files to `app.example.com+3.pem` and `app.example.com+3-key.pem` in the project root, or point `TLS_CERT` and `TLS_KEY` at them. When both files exist the server switches to HTTPS automatically.

**Every device must trust the certificate, not just click through the warning.** Chrome, Edge and Firefox let a clicked-through page join calls, but Safari (Mac, iPhone, iPad, and every iPhone browser) won't open the call connection to it, so joining fails there. Either use a certificate browsers already trust, or trust the CA on each device: set `CA_CERT` to the CA's certificate (with mkcert: `"$(mkcert -CAROOT)/rootCA.pem"`). The home page then shows **Set up this device**, with the file (`/ca.crt`) and step-by-step instructions for Windows, Mac, iPhone/iPad, Android, Firefox and Linux.

## Configuration

All settings are optional. Set them as environment variables or copy [.env.example](.env.example) to `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to bind to (`127.0.0.1` = this machine only) |
| `TLS_CERT`, `TLS_KEY` | `app.example.com+3*.pem` | Certificate and key; HTTPS turns on when both exist |
| `CA_CERT` | — | Private CA that signed the certificate, offered to devices as `/ca.crt` (see HTTPS above). Leave unset with a publicly trusted certificate |
| `ROOM_SECRET` | generated into `.room-secret` | Signs room links; at least 32 characters. Set it in production and share it across instances |
| `ROOM_TTL_HOURS` | `24` | How long a new room link is valid (1–720) |
| `MAX_PEERS` | `5` | People per room (2–10) |
| `ICE_SERVERS` | Google STUN | JSON array of STUN/TURN servers given to browsers |
| `ALLOWED_ORIGINS` | same origin | Comma-separated public origins allowed to open the signaling socket (set this behind a proxy) |
| `TRUST_PROXY` | `0` | Number of reverse-proxy hops to trust for client IPs |
| `WS_CONNECTIONS_PER_MIN` | `600` | Call connections allowed per client IP per minute |
| `API_PER_MIN`, `HTTP_PER_MIN`, `NEW_ROOM_PER_MIN` | `600`, `600`, `120` | Other per-IP request limits |
| `RECORDINGS_DIR` | `recordings` | Where call recordings are saved (relative to the app folder, or absolute) |
| `MAX_RECORDINGS` | `3` | Calls that can be recorded at the same time (1–50) |
| `RECORDING_MIN_FREE_GB` | `5` | Don't start, and stop, a recording when the disk has less free space than this |
| `RECORDING_MAX_GB` | `8` | Largest single recording (720p is roughly 1 GB an hour) |

Invalid values stop the server at startup with a clear message.

Rate limits count per client IP, and everyone in one office (or on one mobile carrier's NAT) shares an IP. Set the limits for the busiest minute of your busiest network, not for one person. A blocked call connection keeps retrying, and a blocked `/api/config` falls back to STUN only, which loses TURN.

## Room links

A room link looks like `/room?session_id=<room>.<expiry>.<signature>`:

- **Unguessable:** the room part is 128 random bits.
- **Signed:** the server checks an HMAC-SHA256 signature made with `ROOM_SECRET`. A link it didn't issue, or one with an edited expiry, is refused.
- **Expiring:** a new link works for `ROOM_TTL_HOURS` (default 24 h). After that nobody new can join with it.
- **Long meetings keep working:** while you're in a room the server sends you a freshly signed link for the same room, every half-lifetime (at most every 6 h). Reconnects use it and it replaces the link in the address bar, so a reload works too. To bring someone in late, copy the link from your address bar.

Anyone holding a valid link can join, so share links only inside the team. Changing `ROOM_SECRET` invalidates every existing link.

## Usage

1. Open the app and click **Create New Room**.
2. Share the link. It uses your LAN IP so others on the same network can open it.
3. Everyone clicks **Join Call**.

| Button | Action |
|---|---|
| Mic | Mute / unmute |
| Camera | Camera on / off |
| Share screen | Present your screen (one person at a time); your camera stays on beside it |
| Record | Host only, desktop browsers: record the call; everyone sees a red **REC** timer |
| End call | Leave the room (a recording in progress is saved first) |

## Recording

The host's browser records the call the way everyone sees it: while someone presents, their screen large with the cameras in a column; otherwise the camera grid. It's 1280×720 at 30 fps, with everyone's audio mixed and a date/time stamp in the corner. The browser uploads it to the server every 4 seconds while recording, so if the browser crashes, only the last few seconds are lost. The server needs no extra CPU for media while recording.

- **Files:** `RECORDINGS_DIR/<roomId>_<YYYY-MM-DD>_<HH-MM-SS>.mp4`, in the server's local time. The offline installer uses `/var/lib/screenshare/recordings`.
- **ffmpeg:** when the recording ends, the server makes it a standard, seekable MP4 (H.264 + AAC). Chrome/Edge recordings are only rewrapped, which takes seconds. Firefox records WebM, which is re-encoded at low priority. Without ffmpeg the browser's own file is kept: Chrome/Edge files play fine, but Firefox ones may not show their length.
- **Who can see them:** only the host. The home page lists recordings of rooms created in that browser (the server checks the room's host key). Play/download links are signed and expire after 2 hours.
- **Not yet:** automatic deletion. Remove old files from the folder by hand.
- Keep the host's recording tab open. If it's closed mid-call, the server saves what it received after 30 seconds without uploads.

## Project structure

```
server/
  index.js              entry point: config, startup, graceful shutdown
  config.js             environment variables → validated, frozen config
  create-server.js      wires HTTP app, signaling, room store and hub together
  http/app.js           Express: /healthz, /api/*, static client build
  http/security-headers.js
  signaling/attach.js   WebSocket upgrade checks and connection lifecycle
  signaling/protocol.js wire protocol and message validation
  signaling/local-hub.js  delivers messages to sockets in this process
  rooms/memory-store.js room membership (async RoomStore interface)
  rooms/room-links.js   signed, expiring room links (and recording download links)
  recordings/store.js   recording uploads → files; ffmpeg finishing; listing
  lib/                  rate limiter, network helpers
  test/                 node:test unit and integration tests
client/src/
  lib/peer-mesh.js      RTCPeerConnection per peer, perfect negotiation
  lib/signaling.js      WebSocket client and message validation
  lib/api.js            HTTP API calls
  lib/recorder.js       draws the call on a 720p canvas and records it (MediaRecorder)
  lib/recording-upload.js  sends recording chunks in order, with retries
  hooks/useCall.js      call state for React (join, mute, share, leave)
  components/, pages/   UI only
```

### HTTP API

| Route | Returns |
|---|---|
| `GET /healthz` | `{ "status": "ok" }`, for load balancers (not rate limited) |
| `GET /api/config` | `{ iceServers }` for the browser |
| `GET /api/info` | `{ localIp, port, caCert }` for LAN share links and the device-setup panel |
| `GET /ca.crt` | The private CA (DER) to install on devices; 404 without `CA_CERT` |
| `GET /api/new-room` | `{ room, expiresAt, hostKey }`: a signed room link, its expiry (ms since epoch), and the key that makes this browser its host |
| `POST /api/recordings/:id/chunk?seq=n` | Host's browser: next piece of a recording (`Authorization: Bearer <upload token>` from `record_started`) |
| `POST /api/recordings/:id/finish` | Host's browser: the recording ended |
| `POST /api/recordings/list` | `{ rooms: [{ roomId, hostKey }] }` → `{ recordings }` for those rooms, with signed links |
| `GET /recordings/:name?exp=&sig=` | A recording (`&download=1` to download) |

The signaling protocol is documented in [server/signaling/protocol.js](server/signaling/protocol.js).

## Scaling notes

- **More rooms on one machine:** the server only relays small setup messages (no media), so a single process can handle many rooms. Load test, Node 24, one process: 50 rooms × 5 people (250 sockets, 500 peer connections) all joining at once from one IP took 0.3 s of CPU, used under 100 MB of memory, and idled at 0.3 % of one core during the meeting.
- **The network is the real limit:** media goes browser to browser. In a full room each person uploads about 4 × 1.5 Mbps of video, so 50 full rooms move about 1.5 Gbps across the office network. Wi-Fi and the laptops run out long before the server does.
- **Several server instances:** the signaling code depends on two small interfaces, the room store (`join` / `leave` / `stats`) and the hub (`register` / `unregister` / `send`). Implement both on a shared backend such as Redis and pass them to `createServer(config, { rooms, hub })`. No other code needs to change. Give every instance the same `ROOM_SECRET`. Put the instances behind a load balancer that supports WebSockets, and set `ALLOWED_ORIGINS` and `TRUST_PROXY`.
- **Bigger rooms:** in a full mesh each person uploads their video once per other person, so it tops out at around 5–6 people. Larger rooms need a media server (SFU) such as mediasoup or LiveKit.
- **Calls across the internet:** add a TURN server to `ICE_SERVERS`. Without one, calls between restrictive networks will fail.
