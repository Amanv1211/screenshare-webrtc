# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 2.x     | Yes       |
| 1.x     | No        |

## Known Security Considerations

This project is intended for **local network / LAN use**. Before deploying to a public server, be aware of:

- **Self-signed SSL certificate** — the included cert is for local development only. Replace it with a trusted certificate (e.g. Let's Encrypt) for any public deployment.
- **Room links are the access control** — links are unguessable (128 random bits), signed with `ROOM_SECRET` (HMAC-SHA256) and expire after `ROOM_TTL_HOURS`. Anyone holding a valid link can join, and there is no user login. Keep `ROOM_SECRET` (or the generated `.room-secret` file) private; rotating it revokes every link.
- **Room creation is open** — anyone who can reach the server can create a room. Keep the server on the office network/VPN, or put it behind your company login.
- **Max 5 peers per room** — enforced server-side, with per-IP rate limits on connections and API calls (see the README).
- **WebRTC is peer-to-peer** — media streams travel directly between browsers and never touch the server. The server only relays signaling messages (offer/answer/ICE candidates).
- **`.pem` files** — SSL private key files are excluded from git via `.gitignore`. Never commit them.

## Reporting a Vulnerability

If you find a security issue, please open a [GitHub Issue](../../issues) or email the maintainer directly. Include steps to reproduce and the potential impact.
