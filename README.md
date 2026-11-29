# Scattered Keyhole

A self-hosted, end-to-end encrypted chat application. Messages, media, and
calls are encrypted on the device; the server only relays ciphertext and never
sees plaintext. No chat data is persisted by default.

## What it offers

- **End-to-end encryption** — ECDH P-256 → HKDF-SHA256 → AES-256-GCM. The server never sees plaintext.
- **Direct and group messages** — offline members keep membership and rejoin later.
- **Typing indicators, read receipts, reactions, replies, edits, delete-for-everyone.**
- **Disappearing messages** — per-conversation timers (off, 24h, 7d, 30d).
- **Pinned messages and group descriptions.**
- **Unread badges and @mentions.**
- **Polls** — live tallies with percentages; author can close.
- **Voice messages** — up to 5 minutes, encrypted like any attachment.
- **Group administration** — admins add/remove members; vote-to-kick with majority.
- **Guest and account auth** — join as guest, or register with password + optional PIN.
- **Encrypted media sharing** — photos, videos, voice notes encrypted on device; 24h TTL.
- **1:1 voice/video calls** — WebRTC with E2EE, mute toggle, audio settings.
- **Group calls** — mesh (up to 6, strongest privacy) or SFU (LiveKit, larger rooms). Admin chooses topology and can switch later.
- **Audio settings** — Opus bitrate (voice 32 kbps / music 128 kbps), DSP toggles, device selection, push-to-talk / push-to-mute with rebindable keys.
- **Optional persistence** — per-room, opt-in; messages and media can survive restarts (host-controlled).
- **Optional TLS/HTTPS** — backend terminates TLS, or runs plain behind a reverse proxy.
- **Responsive UI** — split pane on desktop, stacked on mobile, dark theme.

## Quick start

```bash
git clone https://github.com/mar3ksoftware/scattered-keyhole.git
cd scattered-keyhole
./install.sh
```

The installer checks prerequisites (Bun, Node.js 20+), installs dependencies,
generates `backend/.env` (interactively or via preset), and starts both servers.

- Backend:  http://localhost:3000  (health: GET /health)
- Frontend: http://localhost:5173

Press Ctrl+C to stop. Re-running is safe: an existing `.env` is backed up
before overwrite.

## Presets

| Preset | Persistence | Use case |
|---|---|---|
| `ephemeral` (default) | none | strongest privacy, zero disk state |
| `persistent` | enabled | normal communicator, history survives restarts |

Select non-interactively:

```bash
PRESET=persistent NON_INTERACTIVE=1 ./install.sh
```

Or drop a pre-built `backend/.env` before running — the installer detects it
and skips prompts.

## Configuration

All backend settings live in `backend/.env`. Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | Backend listen port |
| `CORS_ORIGINS` | `*` | Allowed origins (comma-separated) |
| `DB_PATH` | `./chat.db` | SQLite database path |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | unset | Enable HTTPS on the backend |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | unset | Enable SFU group calls (LiveKit) |
| `PERSISTENCE_ENABLED` | false | Master switch for persistent rooms |
| `PERSISTENT_DEFAULT` | false | Default for new rooms/DMs |
| `ALLOW_DM_PERSISTENCE` | false | Allow DMs to persist |
| `ALLOW_GROUP_PERSISTENCE` | true | Allow groups to persist |
| `MAX_MESSAGES_PER_ROOM` | 10000 | Per-room message cap |
| `MAX_MEDIA_BYTES_TOTAL` | 1073741824 | Server-wide disk quota for media |
| `MEDIA_DIR` | `./media` | Blob storage path |
| `WIPE_ON_STARTUP` | false | Delete history on boot |
| `PERSISTENT_MEDIA` | true | Persist media blobs |
| `MESSAGE_TTL_MAX` | 0 | Cap disappearing timers (0 = no cap) |

Frontend reads `VITE_API_URL` (defaults to `http://localhost:3000`).

## Architecture

```
backend/   Bun + Socket.io + SQLite. Relay-only: validates, rate-limits,
           and forwards. Stores ciphertext only for persistent rooms.
frontend/  Vite + React + TypeScript. Web Crypto API for E2EE.
mobile/    Flutter (Linux desktop + Android). flutter_webrtc for calls.
```

Backend modules: account store, user directory, group store, media store,
message store, persistent message store, group-call roster, kick-vote store,
tombstone store, rate limiter, media HTTP handler, LiveKit token endpoint.

Web modules: ChatContext (state), e2ee / e2ee-session, socket, calls,
group-calls, sfu-call, audioSettings, PTT controller.

Mobile mirrors the web state machine (chat_controller) with the same wire
protocol, so the two clients stay in sync.

## Hosting

- **LAN:** set `CORS_ORIGINS` to your frontend origin and point the Flutter
  app at the backend via the auth screen (or `VITE_API_URL` for web).
- **TLS:** set `TLS_CERT_FILE` / `TLS_KEY_FILE`, or run behind a reverse
  proxy (nginx/Caddy) with HTTPS.
- **SFU (group calls):** run LiveKit alongside the backend
  (TCP 7880/7881, UDP 50000-60000). Leave unset to disable SFU calls.
- **Persistence:** off by default. Enable per host via env, per room via admin
  toggle. Hosts can force ephemeral with `PERSISTENCE_ENABLED=false`.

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
- Frontend: Vite, React, TypeScript, Tailwind, Web Crypto API, flutter_webrtc (mobile)
- Mobile: Flutter (Dart), flutter_webrtc, livekit_client, shared_preferences

## License

MIT
