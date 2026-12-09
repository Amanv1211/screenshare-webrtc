# WebRTC Video Call — Screen Share, Video & Audio

A self-hosted, peer-to-peer video calling app built with WebRTC, Node.js and React. Each room holds up to **5 people** (configurable), with video, audio and screen sharing.

## Features

- Multi-user rooms (full mesh: every person connects to every other)
- Video, audio and screen sharing; camera and mic are optional
- Shareable room links that work across your local network
- No external services required; everything is configured through environment variables
- Hardened signaling: origin checks, strict message validation, rate and size limits, CSP

## Tech stack

| Part | Stack |
|---|---|
| Server | Node.js ≥ 20.19 (ES modules), Express 5, `ws` 8 for signaling |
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

Either rename the files to `app.example.com+3.pem` and `app.example.com+3-key.pem` in the project root, or point `TLS_CERT` and `TLS_KEY` at them. When both files exist the server switches to HTTPS automatically. Each device has to accept the certificate once (**Advanced → Proceed**).

## Configuration

All settings are optional. Set them as environment variables or copy [.env.example](.env.example) to `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to bind to (`127.0.0.1` = this machine only) |
| `TLS_CERT`, `TLS_KEY` | `app.example.com+3*.pem` | Certificate and key; HTTPS turns on when both exist |
| `MAX_PEERS` | `5` | People per room (2–10) |
| `ICE_SERVERS` | Google STUN | JSON array of STUN/TURN servers given to browsers |
| `ALLOWED_ORIGINS` | same origin | Comma-separated public origins allowed to open the signaling socket (set this behind a proxy) |
| `TRUST_PROXY` | `0` | Number of reverse-proxy hops to trust for client IPs |
| `WS_CONNECTIONS_PER_MIN` | `120` | Call connections allowed per client IP per minute |
| `API_PER_MIN`, `HTTP_PER_MIN`, `NEW_ROOM_PER_MIN` | `200`, `300`, `30` | Other per-IP request limits |

Invalid values stop the server at startup with a clear message.

Rate limits count per client IP, and everyone in one office (or on one mobile carrier's NAT) shares an IP. Set the limits for the busiest minute of your busiest network, not for one person. A blocked call connection keeps retrying, and a blocked `/api/config` falls back to STUN only, which loses TURN.

## Usage

1. Open the app and click **Create New Room**.
2. Share the link. It uses your LAN IP so others on the same network can open it.
3. Everyone clicks **Join Call**.

| Button | Action |
|---|---|
| Mic | Mute / unmute |
| Camera | Camera on / off |
| Share screen | Send your screen instead of your camera |
| End call | Leave the room |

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
  lib/                  rate limiter, network helpers
  test/                 node:test unit and integration tests
client/src/
  lib/peer-mesh.js      RTCPeerConnection per peer, perfect negotiation
  lib/signaling.js      WebSocket client and message validation
  lib/api.js            HTTP API calls
  hooks/useCall.js      call state for React (join, mute, share, leave)
  components/, pages/   UI only
```

### HTTP API

| Route | Returns |
|---|---|
| `GET /healthz` | `{ "status": "ok" }`, for load balancers (not rate limited) |
| `GET /api/config` | `{ iceServers }` for the browser |
| `GET /api/info` | `{ localIp, port }` for building LAN share links |
| `GET /api/new-room` | `{ roomId }` |

The signaling protocol is documented in [server/signaling/protocol.js](server/signaling/protocol.js).

## Scaling notes

- **More rooms on one machine:** the server only relays small setup messages (no media), so a single process can handle many rooms.
- **Several server instances:** the signaling code depends on two small interfaces, the room store (`join` / `leave` / `stats`) and the hub (`register` / `unregister` / `send`). Implement both on a shared backend such as Redis and pass them to `createServer(config, { rooms, hub })`. No other code needs to change. Put the instances behind a load balancer that supports WebSockets, and set `ALLOWED_ORIGINS` and `TRUST_PROXY`.
- **Bigger rooms:** in a full mesh each person uploads their video once per other person, so it tops out at around 5–6 people. Larger rooms need a media server (SFU) such as mediasoup or LiveKit.
- **Calls across the internet:** add a TURN server to `ICE_SERVERS`. Without one, calls between restrictive networks will fail.
