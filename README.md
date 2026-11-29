[![Release](https://img.shields.io/github/v/release/mar3ksoftware/scattered-keyhole?label=APK)](https://github.com/mar3ksoftware/scattered-keyhole/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Android%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20Web-4f46e5)](#setup)
[![Storage](https://img.shields.io/badge/messages%20on%20disk-zero-10b981)](#data--privacy)
[![E2EE](https://img.shields.io/badge/E2EE-P--256%20%C2%B7%20AES--256--GCM-a855f7)](#how-e2ee-works)
[![Release assets](https://img.shields.io/github/actions/workflow/status/mar3ksoftware/scattered-keyhole/release-assets.yml)](https://github.com/mar3ksoftware/scattered-keyhole/actions/workflows/release-assets.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)

# Scattered Keyhole

End-to-end encrypted chat with direct messages, groups, voice/video calls, and encrypted photo/video sharing. Built with Bun, Socket.io, React, Web Crypto, and Flutter.

Messages are never stored on disk by default. Accounts are the only persistent data (SQLite). Every message is encrypted on the sender's device with ECDH P-256 → HKDF-SHA256 → AES-256-GCM and decrypted only on the receiver's device — the server relays ciphertext, presence, and group membership.

The project has three components: a Bun backend (port 3000), a React web app, and a Flutter app for Linux desktop and Android.

## Features

- **End-to-end encryption** — ECDH P-256 → HKDF-SHA256 → AES-256-GCM; the server never sees plaintext
- **Direct and group messages** — offline group members keep their membership and pick the group up on rejoin
- **Typing indicators, read receipts, reactions, replies, edits, delete-for-everyone**
- **Disappearing messages** — per-conversation timers (off, 24h, 7d, 30d)
- **Pinned messages and group descriptions**
- **Unread badges and @mentions**
- **Polls** — live tallies with percentages; author can close
- **Voice messages** — up to 5 minutes, encrypted like any attachment
- **Group administration** — admins add/remove members; vote-to-kick with majority
- **Guest and account auth** — join as guest, or register with password + optional PIN
- **Encrypted media sharing** — photos, videos, voice notes encrypted on the device; 24h TTL
- **1:1 voice/video calls** — WebRTC with E2EE, mute toggle, audio settings
- **Group calls** — mesh (up to 6, strongest privacy) or SFU (LiveKit, larger rooms). Admin chooses topology and can switch later
- **Audio settings** — Opus bitrate (voice 32 kbps / music 128 kbps), DSP toggles, device selection, push-to-talk / push-to-mute with rebindable keys
- **Optional persistence** — per-room, opt-in; messages and media can survive restarts (host-controlled)
- **Optional TLS/HTTPS** — backend terminates TLS, or runs plain behind a reverse proxy
- **Responsive UI** — split pane on desktop, stacked on mobile; dark glass theme

## Setup

### Prerequisites

- [Bun](https://bun.sh) v1.1+ — backend
- [Node.js](https://nodejs.org) v20+ — web frontend
- [Flutter](https://docs.flutter.dev/get-started/install) (stable channel) — mobile/desktop app

### One-command setup (backend + web)

```bash
chmod +x install.sh
./install.sh
```

The installer checks prerequisites, installs dependencies, and generates
`backend/.env` (interactively or via preset). Re-running is safe: an existing
`.env` is backed up before overwrite.

- Backend:  http://localhost:3000  (health: GET /health)
- Frontend: http://localhost:5173

Press Ctrl+C to stop. The Flutter app is set up separately (see below).

**Presets** (non-interactive):

```bash
PRESET=persistent NON_INTERACTIVE=1 ./install.sh   # enable persistent rooms
PRESET=ephemeral  NON_INTERACTIVE=1 ./install.sh   # zero persistence (default)
```

Or drop a pre-built `backend/.env` before running — the installer detects it
and skips prompts.

### Backend

```bash
cd backend
bun install
bun run src/index.ts
```

The server listens on `PORT` (default `3000`) and answers `GET /health`.
`bun run dev` watches files and restarts on change.

A `.env` file ships in `backend/` with defaults; Bun loads it automatically.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Server port |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated origins (Socket.io + `/media` CORS) |
| `LOG_LEVEL` | `info` | Pino log level (`debug`, `info`, `warn`, `error`) |
| `DB_PATH` | `chat.db` | SQLite database file path |
| `PING_INTERVAL` | `25000` | Socket.io ping interval (ms) |
| `PING_TIMEOUT` | `20000` | Socket.io ping timeout (ms) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | _(unset)_ | Enable HTTPS (both must be set together) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | _(unset)_ | Enable SFU group calls (LiveKit) |
| `PERSISTENCE_ENABLED` | `false` | Master switch for persistent rooms |
| `PERSISTENT_DEFAULT` | `false` | Default for new rooms/DMs |
| `ALLOW_DM_PERSISTENCE` | `false` | Allow DMs to persist |
| `ALLOW_GROUP_PERSISTENCE` | `true` | Allow groups to persist |
| `MAX_MESSAGES_PER_ROOM` | `10000` | Per-room message cap |
| `MAX_MEDIA_BYTES_TOTAL` | `1073741824` | Server-wide disk quota for media (bytes) |
| `MEDIA_DIR` | `./media` | Blob storage path |
| `WIPE_ON_STARTUP` | `false` | Delete history on boot |
| `PERSISTENT_MEDIA` | `true` | Persist media blobs |
| `MESSAGE_TTL_MAX` | `0` | Cap disappearing timers in persistent rooms (0 = no cap) |

### Web frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. In dev, Vite proxies `/socket.io` and `/media` to
`http://localhost:3000`, so no extra configuration is needed.

Production build:

```bash
cd frontend
npm run build        # type check + bundle → frontend/dist/
```

| Variable | Default | Description |
|---|---|---|
| `VITE_API_URL` | _(unset — same origin)_ | Backend URL, baked in at build time |

### Flutter app (Linux desktop + Android)

```bash
cd mobile
flutter pub get

flutter run -d linux            # desktop dev build
flutter build apk --release     # Android APK → build/app/outputs/flutter-apk/app-release.apk
flutter build linux --release   # Linux bundle → build/linux/
```

**Server address.** By default the app talks to `http://localhost:3000`. On the
auth screen, expand the **Server** row, enter the backend address, and press
Save — for example `http://192.168.1.5:3000` on a LAN or `https://chat.example.com`
behind TLS. The address is stored on the device and can only be edited while
logged out.

**Android cleartext HTTP.** The Android manifest sets `android:usesCleartextTraffic="true"`,
so plain `http://` servers on a LAN work out of the box. Over the public internet,
use HTTPS.

### Running on the LAN

1. Put the server and the clients on the same network.
2. Allow TCP 3000 through the server firewall (e.g. `sudo ufw allow 3000/tcp`).
3. The backend listens on all interfaces. With the server at `192.168.1.5`, check `http://192.168.1.5:3000/health`.
4. Flutter: set the Server row on the auth screen to `http://192.168.1.5:3000`.
5. Web dev: Vite already binds `0.0.0.0:5173` — open `http://192.168.1.5:5173` from another machine and add that origin to `CORS_ORIGINS` on the backend.

### TLS / HTTPS with a domain

Certificates are always provisioned externally (certbot, your CA, `openssl`) —
the app contains no ACME/Let's Encrypt automation. With a domain, pick one of
two options:

**Option A — the backend terminates TLS.** Set both variables and Bun serves
`https`/`wss` directly on `PORT`:

```bash
TLS_CERT_FILE=/etc/private-chat/fullchain.pem TLS_KEY_FILE=/etc/private-chat/privkey.pem bun run src/index.ts
```

Both variables must be set together; setting only one fails fast.

**Option B — a reverse proxy terminates TLS.** Keep the backend on plain `http`
behind nginx (see the production example below). Nothing changes in the backend.

### Production deployment (nginx)

```nginx
server {
    listen 80;
    server_name chat.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name chat.example.com;

    ssl_certificate     /etc/letsencrypt/live/chat.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/chat.example.com/privkey.pem;

    # Frontend (static build from frontend/dist/)
    location / {
        root   /var/www/private-chat/frontend/dist;
        try_files $uri $uri/ /index.html;
    }

    # Socket.io + REST
    location /socket.io/ {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host $host;
        proxy_read_timeout 86400s;
    }

    location /media/ {
        proxy_pass http://127.0.0.1:3000;
    }

    location /health {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

For SFU group calls, run LiveKit alongside the backend (TCP 7880/7881, UDP
50000-60000) and set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
Leave them unset to disable SFU calls.

## Architecture

```
backend/   Bun + Socket.io + SQLite. Relay-only: validates, rate-limits,
           and forwards. Stores ciphertext only for persistent rooms.
frontend/  Vite + React + TypeScript. Web Crypto API for E2EE.
mobile/    Flutter (Linux desktop + Android). flutter_webrtc for calls.
```

The three components share one wire protocol (Socket.io event names and JSON
shapes), so a message sent from any client reaches all others identically.
Backend is the relay and policy gate; all crypto happens on the client.

## Data & Privacy

What the server stores:

- **Accounts** — username, bcrypt password hash, optional PIN hash (SQLite).
- **Attachment ciphertext** — in process memory only by default (16 MiB per
  file, 512 MB / 1000 files total, 24 h TTL). Never written to disk; wiped on
  restart. Persistent rooms (opt-in) write ciphertext to disk.
- **Guest usernames** — a guest name that has joined once is kept in a small
  directory table so that person can be added to groups later, even while
  offline. No messages, credentials, or presence history are stored for guests.
- **Persistent rooms (opt-in)** — ciphertext messages and media blobs, per-room
  caps and server-wide disk quota. Disabled by default; host controls via env.

What the server never stores: message bodies in ephemeral rooms (E2EE, relay
only), session state beyond the in-memory registry, private keys.

Known limitations, accepted by design:

- **The server sees metadata.** Usernames, group membership, presence, e2ee
  public keys, group names and descriptions, and disappearing-message timer
  settings are visible to the server because it is the relay. TLS protects them
  from network observers only — not from the server operator.
- **No offline message storage in ephemeral rooms.** Messages addressed to an
  offline user are not queued; the sender gets a delivery failure.
- **Stale guest identity.** If a guest name is later registered as an account,
  group rows created while they were a guest keep the old guest userId and are
  not migrated. New lookups resolve to the account.
- **No certificate automation.** TLS certificates must be renewed externally.
- **Forward secrecy applies only to ephemeral rooms.** Persistent rooms keep
  an encrypted copy of history; a compromised long-term identity key exposes
  readable history. This trade-off is documented and the feature is opt-in.

## How E2EE works

1. Each user generates an ECDH P-256 keypair (persisted across restarts for
   persistent rooms; ephemeral per session otherwise).
2. On first contact, public keys are exchanged over Socket.io.
3. Both sides derive a shared secret via ECDH, then HKDF-SHA256 with info
   string `scattered-keyhole-e2ee-v1` (or the PQ-hybrid variant).
4. Messages are encrypted with AES-256-GCM using a random 12-byte IV.
5. The server relays `{ to, ciphertext, iv }` envelopes — it never has the
   key.

Group messages use the same scheme: the sender encrypts once per recipient.
The server stores only ciphertext in persistent rooms.

## Testing

### Backend
```bash
cd backend
bun install
bun test          # 346 tests
bun run typecheck
```

### Web frontend
```bash
cd frontend
npm install
npm run typecheck
npx biome check .
npm test          # 102 tests
```

### Flutter app
```bash
cd mobile
export PATH="$HOME/fvm/default/bin:$PATH"
flutter pub get
flutter analyze
flutter test      # 342 tests
```

## Tech stack

- Backend: Bun, Socket.io, SQLite (bun:sqlite), Zod, Pino, LiveKit server SDK
- Frontend: Vite, React, TypeScript, Tailwind, Web Crypto API
- Mobile: Flutter (Dart), flutter_webrtc, livekit_client, shared_preferences

## License

MIT
