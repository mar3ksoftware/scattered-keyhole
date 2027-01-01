[![Release](https://img.shields.io/github/v/release/mar3ksoftware/scattered-keyhole?label=APK)](https://github.com/mar3ksoftware/scattered-keyhole/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Android%20%C2%B7%20Linux%20%C2%B7%20Web-4f46e5)](#getting-started-as-a-user)
[![Storage](https://img.shields.io/badge/messages%20on%20disk-zero%20by%20default-10b981)](#privacy-in-plain-english)
[![E2EE](https://img.shields.io/badge/E2EE-end--to--end-a855f7)](#privacy-in-plain-english)
[![Release assets](https://img.shields.io/github/actions/workflow/status/mar3ksoftware/scattered-keyhole/release-assets.yml)](https://github.com/mar3ksoftware/scattered-keyhole/actions/workflows/release-assets.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)

# Scattered Keyhole

Scattered Keyhole is a private messaging app you can run yourself. It lets you
chat, share photos and videos, and make voice or video calls with friends and
groups — and by default the server never reads or stores your messages. You
can use it on the web, on Android, or on Linux desktop.

## Getting started as a user

If someone you know already runs a Scattered Keyhole server, you only need the
app:

1. **Web** — open the link your friend shares (no install needed).
2. **Android** — download the APK from the
   [latest release](https://github.com/mar3ksoftware/scattered-keyhole/releases/latest)
   and install it. On the login screen, tap **Server**, enter the address your
   friend gives you (for example `https://chat.example.com`), and press Save.
3. **Linux desktop** — download the AppImage or tarball from the release page,
   make it executable, and run it. Set the server address on the login screen.

Create a guest account with one tap, or register with a username and password
(and an optional 4–6 digit PIN). Then pick a contact or group and start
talking. Everything you send is encrypted on your device before it leaves.

## Privacy in plain English

**What the server cannot see:** the text of your messages, your photos and
videos, your voice notes, and the audio/video of your calls. These are locked
on your device and only unlocked by the people you send them to.

**What the server does see:** your username, who is in each group, group names
and descriptions, when you are online, and that you are sending *something*
(metadata). TLS protects this from outsiders on the network, but the server
operator can see it.

**Ephemeral by default:** by default messages are not stored. Direct messages
to someone who is offline are held as ciphertext only - at most 500 per
recipient, deleted after 30 days or the moment they are handed over. Group
messages are never queued: delivery fails and you are told. Closing or
restarting the server wipes everything else kept in memory.

**Optional persistence:** a server host can turn on "persistent rooms." In those
rooms messages and media are saved in encrypted form so history survives a
restart and offline members can catch up later. This is opt-in per host and per
room, and it trades some forward secrecy for convenience (a compromised
long-term key could expose readable history). The host decides whether
persistence is allowed at all.

## Features

### Messaging
- Direct and group messages with typing indicators, read receipts, reactions,
  replies, edits, and delete-for-everyone.
- Disappearing messages with per-conversation timers (off, 24 hours, 7 days,
  30 days).
- Burn-on-read direct messages: a per-message delay (5 seconds, 30 seconds,
  2 minutes or 1 hour) starts the moment the recipient first sees the
  message; when it runs out, the message is redacted on both devices. The
  delay travels inside the encrypted payload, so the server does not even
  learn that the message burns.
- Self-destructing group rooms: a moderator arms a fixed deadline (up to
  400 days out) and/or an idle window (1-365 days without a message). When
  the rule fires, the server sweeps everything the room left in storage —
  messages, tombstones, invites, pins, notification preferences — and
  notifies the connected members to drop it. The rule itself is stored
  across restarts, so a room armed before a restart still burns.
- Panic PIN (duress wipe): a second PIN, stored only on this device as a
  salted hash. Entering it on the sign-in screen with no password wipes
  this device's keys and local history and leaves a fresh-install look —
  the server is never told and the account itself is untouched; a wrong
  PIN is just a failed sign-in.
- Pinned messages and group descriptions.
- Unread badges and @mentions.
- Polls in four modes — single, multiple, quiz (correct answers revealed
  when the author closes the poll) and ranked — with live tallies computed
  on your device; the author can close a poll.
- Voice messages up to 5 minutes, encrypted like any attachment.

### Media & calls
- Encrypted photo, video, voice-note and file sharing: rich media up to
  16 MB, documents up to 100 MB, with a 24-hour server TTL. Large uploads
  are chunked and resumable — an interrupted transfer picks up where it
  stopped.
- Mandatory metadata scrub before encryption: EXIF/GPS from photos,
  `udta`/`meta` boxes from MP4/MOV, tags from WebM and ID3 tags from MP3
  are stripped on your device. If the scrub cannot parse the file, the
  file is not sent.
- Captions and albums: up to 10 files per message with an optional caption.
- Conversation gallery ("Media & files") built only from the history
  already on the device — no server-side media index. Saving is always an
  explicit action and is blocked in privacy mode.
- Opt-in end-to-end encrypted avatars: the image is re-encoded to 256 px on
  your device (so no EXIF or other metadata leaves it), encrypted before
  upload, and the key travels only inside E2EE messages to your contacts.
- 1:1 voice/video calls over WebRTC with end-to-end encryption.
- Group calls: mesh for up to 6 participants (strongest privacy) or SFU via
  LiveKit for larger rooms. SFU media is additionally encrypted on your
  device (SFrame), and a banner discloses that the server forwards it.
- In-call chat: an encrypted side conversation during a 1:1 or group call;
  the transcript, raised hands and share state are wiped the moment the
  call ends.
- Raise hand in 1:1 and group calls; hand and screen-share badges on every
  participant.
- Screen sharing in 1:1 and group calls — mesh swaps the camera track in
  place with no renegotiation; the peer sees a live sharing badge.
- Call sheet with a "Recent calls" redial list kept in RAM only: wiped on
  logout, never written to disk, never sent anywhere.
- Live active-speaker indication (client-side analysis on mesh, LiveKit
  levels on SFU).
- Audio settings: Opus bitrate (voice 32 kbps / music 128 kbps), echo
  cancellation, noise suppression, auto-gain, microphone and camera
  pickers with live device hot-swap mid-call, and push-to-talk /
  push-to-mute with rebindable keys.

### Privacy & control
- Guest and account authentication; optional 4–6 digit PIN.
- Privacy mode (per device): one toggle makes every conversation without an
  explicit timer disappear after 24 hours - text, images, voice notes and
  video included - and blocks Android screenshots of the app.
- Group administration: admins add and remove members and grant or revoke
  the moderator role; moderators can invite, add members directly and delete
  any member's message; the creator cannot be removed or kicked.
- Invite links (and QR codes): moderators generate a link whose 32-byte key
  is hashed on your device — the server only ever stores the digest. Invites
  can carry an expiry, a use limit and optional approval with a moderator
  queue; anyone pastes the link to join.
- Announce-only groups: owner and admins turn a group into a read-only
  channel; everyone else just reads.
- Block users per device: inbound messages from blocked senders are dropped
  on arrival and the list never leaves your phone — the server never learns
  who you block.
- Abuse reports: reason chips only (no free text, no content), stored as a
  salted hash with a generic acknowledgement for every report.
- Vote-to-kick: a simple majority within 60 seconds removes a member.
- Rate limiting (10 requests/s per socket) and payload validation on every
  message.
- Linked devices: pair a second phone or browser with a QR code or an
  8-character code. The primary device signs a 30-day certificate and
  hands your encrypted identity keys to the new device over a
  forward-secret channel — the server only relays the opaque blob and
  verifies the signature once. Up to 3 linked devices per account;
  revoking one kicks it out immediately and blocks its future logins.
- Several sessions at once: every password login and every linked device
  stays signed in together; Settings → Devices lists them all with
  last-seen times and per-device revoke.
- Calls are anchored to one session: 1:1 and group call signaling
  (offer/answer/ICE, in-call chat, raise hand) reaches only the account's
  anchor session, so a second linked device neither rings for nor can
  join a call the account already has open (v1 limitation; messages and
  everything else reach every device).
- Push notifications are opt-in and zero-content: the server can only
  ever send the fixed pair "Scattered Keyhole" / "New message" — no
  sender, no conversation, no content, no counts. The F-Droid/development
  build has no push at all (WebSocket only); the play build enables it
  through FCM, and the toggle only appears when push is actually
  available on the device.
- Optional TLS/HTTPS.

## Self-hosting & setup

If you want to run your own server, follow these steps.

### Prerequisites

- [Bun](https://bun.sh) v1.1+ (backend)
- [Node.js](https://nodejs.org) v20+ (web frontend)
- [Flutter](https://docs.flutter.dev/get-started/install) (stable channel) for the mobile/desktop app

### One-command setup (backend + web)

```bash
git clone https://github.com/mar3ksoftware/scattered-keyhole.git
cd scattered-keyhole
chmod +x install.sh
./install.sh
```

The installer checks prerequisites, installs dependencies, and generates
`backend/.env` interactively (or via a preset). Re-running is safe: an
existing `.env` is backed up first.

- Backend:  http://localhost:3000  (health check: GET /health)
- Frontend: http://localhost:5173

Press Ctrl+C to stop. The Flutter app is set up separately (see below).

### Presets

| Preset | Persistence | Use case |
|---|---|---|
| `ephemeral` (default) | none | strongest privacy, zero disk state |
| `persistent` | enabled | normal communicator, history survives restarts |

Non-interactive:

```bash
PRESET=persistent NON_INTERACTIVE=1 ./install.sh
```

Or drop a pre-built `backend/.env` before running — the installer detects it
and skips prompts.

### Manual setup

**Backend**

```bash
cd backend
bun install
bun run src/index.ts
```

The server listens on `PORT` (default `3000`). `bun run dev` watches files and
restarts on change.

**Web frontend**

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. In dev, Vite proxies `/socket.io` and `/media` to
`http://localhost:3000`.

Production build:

```bash
cd frontend
npm run build        # type check + bundle → frontend/dist/
```

**Flutter app (Linux desktop + Android)**

```bash
cd mobile
flutter pub get

flutter run -d linux            # desktop dev build
flutter build apk --release     # Android APK
flutter build linux --release   # Linux bundle
```

Server address is set on the auth screen (expand the **Server** row). Android
allows cleartext HTTP by default for LAN use.

Push notifications exist only in the play flavor, which boots from
`lib/main_play.dart` and needs a `google-services.json` (Firebase project)
in `android/app`:

```bash
flutter run -t lib/main_play.dart   # FCM push enabled
```

Without that file — and in the default `lib/main.dart` entry point used by
F-Droid and development builds — the app runs WebSocket-only and the push
toggle simply does not appear. The backend also needs the FCM service
account variables (`FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`
— see Configuration) or pushes are silently dropped server-side.

### Configuration

All backend settings live in `backend/.env` (see `backend/.env.example`).

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Server port |
| `CORS_ORIGINS` | `http://localhost:5173` | Allowed origins (comma-separated) |
| `DB_PATH` | `chat.db` | SQLite database path |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | unset | Enable HTTPS (both must be set) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | unset | Enable SFU group calls (LiveKit) |
| `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY` | unset | Enable push delivery (Firebase service account; all three required, blank = disabled) |
| `FCM_ENDPOINT` | unset | Redirect FCM token exchange + send to a proxy/test host |
| `PERSISTENCE_ENABLED` | `false` | Master switch for persistent rooms |
| `PERSISTENT_DEFAULT` | `false` | Default for new rooms/DMs |
| `ALLOW_DM_PERSISTENCE` | `false` | Allow DMs to persist |
| `ALLOW_GROUP_PERSISTENCE` | `true` | Allow groups to persist |
| `MAX_MESSAGES_PER_ROOM` | `10000` | Per-room message cap |
| `MAX_MEDIA_BYTES_TOTAL` | `1073741824` | Server-wide disk quota for media |
| `MAX_FILE_BYTES` | `104857600` | Per-file upload cap for documents (100 MB) |
| `MAX_ROOM_MEDIA_BYTES` | `268435456` | Per-room media quota (LRU-evicted) |
| `MEDIA_DIR` | `./media` | Blob storage path |
| `WIPE_ON_STARTUP` | `false` | Delete history on boot |
| `PERSISTENT_MEDIA` | `true` | Persist media blobs |
| `MESSAGE_TTL_MAX` | `0` | Cap disappearing timers (0 = no cap) |

Frontend reads `VITE_API_URL` (defaults to same origin).

### Running on a LAN

1. Put the server and clients on the same network.
2. Allow TCP 3000 through the firewall.
3. The backend listens on all interfaces.
4. Flutter: set the Server row to `http://192.168.1.5:3000`.
5. Web dev: Vite binds `0.0.0.0:5173`; add the origin to `CORS_ORIGINS`.

### TLS / HTTPS

Certificates are provisioned externally (certbot, your CA, openssl). Two options:

- **Option A** — backend terminates TLS: set `TLS_CERT_FILE` and `TLS_KEY_FILE`.
- **Option B** — reverse proxy (nginx/Caddy) terminates TLS; backend stays plain.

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

    location / {
        root   /var/www/private-chat/frontend/dist;
        try_files $uri $uri/ /index.html;
    }

    location /socket.io/ {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host $host;
        proxy_read_timeout 86400s;
    }

    location /media/  { proxy_pass http://127.0.0.1:3000; }
    location /avatar/ { proxy_pass http://127.0.0.1:3000; }
    location /health  { proxy_pass http://127.0.0.1:3000; }
}
```

For SFU group calls, run LiveKit alongside the backend (TCP 7880/7881, UDP
50000-60000) and set the three `LIVEKIT_*` variables. Leave them unset to
disable SFU calls.

### Architecture

```
backend/   Bun + Socket.io + SQLite. Validates, rate-limits, and relays.
           Stores ciphertext only for persistent rooms.
frontend/  Vite + React + TypeScript. Web Crypto API for E2EE.
mobile/    Flutter (Linux desktop + Android). flutter_webrtc for calls.
```

All three components share one wire protocol, so a message sent from any client
reaches all others identically. All crypto happens on the client.

## Data & privacy

### Threat model

Three attacker positions, in the order they are defended against:

1. **Network observer** (anyone on the path between a client and the server):
   sees only TLS-encrypted traffic, plus connection timing and sizes. Cannot
   read or modify messages without breaking TLS.
2. **Server operator / host**: sees all metadata listed below and every
   ciphertext it relays or stores, but never message plaintext, media
   plaintext, call media, or private keys - those are created and stay on
   devices. Persistent rooms hold ciphertext only and exist only if the host
   opts in.
3. **Someone holding your device**: a logged-in session is protected by your
   device unlock alone. Privacy mode (per device) blocks Android screenshots
   and recents previews of the app and makes timerless conversations expire
   after 24 hours. Web browsers cannot block screenshots.

**Out of scope:** a compromised client device or build, a recipient who
screenshot or re-records on their own screen, traffic analysis beyond coarse
TLS metadata, and attackers with root or admin access on your device.

### What the server stores

- Accounts (username + bcrypt hash + optional PIN hash) in SQLite.
- Attachment ciphertext in memory only (16 MiB per file, 512 MB / 1000 files,
  24 h TTL, wiped on restart).
- Guest usernames in a small directory table.
- Ciphertext in persistent rooms (opt-in, host-controlled).
- Offline direct-message ciphertext in SQLite (max 500 per recipient, 30-day
  TTL, deleted the moment it is delivered).
- Device registry rows in SQLite (display name, device id, public keys,
  revocation flag and an opaque push token when push is opted in) — no
  message data. Pairing sessions live in memory only and vanish on restart.

### Metadata minimization audit

Everything the server can see, why it must exist, and how it is kept to a
minimum:

| Metadata | Why it exists | Minimization |
| --- | --- | --- |
| Usernames, password/PIN hashes | Login and message routing | No email, phone number or profile is ever requested; only bcrypt hashes are stored |
| Presence and typing signals | Knowing when a peer can receive | Relayed live, never persisted |
| Public keys | E2EE key agreement | Published once per account; only the current key, no key history |
| Group membership | Routing group ciphertext | Visible to members; no hidden membership lists |
| Group names/descriptions | Shown in group lists | Stored per group only; no other group content |
| Disappearing-timer settings | All members must agree on expiry | One integer per conversation; nothing else |
| Burn-on-read flag | Redacting a direct message after it is viewed | Nothing: the flag and its delay ride inside the E2EE envelope, expiry reuses the existing redact event — no new field, no new event |
| Self-destruct rule | Tearing a group room down on a deadline or after an idle window | Two integers per group (`destroyAt`, `idleDays`) plus the room's last-activity timestamp used to judge idleness — no message content, no per-member activity log |
| Panic PIN | Wiping this device under duress | Nothing: the salted hash lives only in this device's local storage and the wipe runs entirely on the device — no event, no request |
| Attachment ciphertext + descriptors | Fetching and decrypting media | Memory/disk blob, 24 h TTL, LRU-evicted under per-room and server-wide quotas; the descriptor (id, key, iv, digest, chunk layout) travels only inside E2EE |
| Media room claim | Per-room storage quotas and LRU eviction | Group uploads pass `?room=` for a room the sender already belongs to; DMs stay unattributed, and the server sees only opaque ciphertext byte counts — never file names, types or content |
| Avatar ciphertext | Profile pictures | Memory/disk blob, 30-day TTL, re-encoded to 256 px on device so no EXIF leaves it; the key travels only inside E2EE |
| Offline DM ciphertext queue | Delivery to reconnecting peers | Ciphertext only, capped at 500 per recipient, 30-day TTL, deleted on delivery |
| Persistent-room ciphertext | Opt-in history across restarts | Off by default; host-controlled per room |
| Call chat (1:1/group) | Encrypted side messages during a call | Pairwise ciphertext + sender/receiver + timestamp, pure relay, never stored |
| Raise-hand state | Showing raised hands to participants | Boolean per room, ephemeral map cleared on leave/disconnect, never stored |
| SFU E2EE key | Encrypting SFU call media (SFrame) | Pairwise ciphertext over a transient relay, never stored |
| Screen share | Switching a call to the sender's screen | Only the existing SDP/ICE relay (SFU media via LiveKit, SFrame-encrypted on the device); nothing new stored |
| Redial list (recent calls) | Redialling from the call sheet | Client RAM only, wiped on logout, never leaves the device |
| Active-speaker indication | Highlighting who is talking | Nothing new: client-side analysis on mesh, LiveKit levels on SFU |
| Device hot-swap | Switching mic/camera mid-call | Nothing new: local track replacement (LiveKit device switch); no signal reaches the server |
| Device registry rows | Multi-device inventory and revocation | Client-set display name (≤64 chars) plus a random or hash-derived device id and public keys only — no contacts, no content; `device:list` never returns push tokens, only a `tokenSet` flag |
| Push tokens | Routing opt-in pushes to a device | One opaque FCM token per device row, never logged, never returned by any event, dropped the moment the row is revoked; the toggle defaults to off |
| Pairing sessions | Linking a second device | Memory only: 10-minute TTL, single-use 8-character code, IP-rate-limited; a server restart simply cancels pending pairs |
| Key-sync blob | Handing your identity keys to a newly linked device | Opaque ciphertext (≤264 KiB) relayed inside the pairing session and dropped with it; the server never holds the keys to open it |

### Offline & delivery

What happens when a message arrives while the recipient is away:

| Scenario | What happens |
| --- | --- |
| Direct message, recipient offline | Ciphertext is queued (max 500 per recipient, 30-day TTL) and deleted the moment it is delivered |
| Direct message, recipient online on several devices | Delivered live to every connected session; a push goes only to the devices that are offline |
| Persistent group, member offline | Stored with the room history and replayed on rejoin; an offline member gets a push |
| Ephemeral group, member offline | Nothing is queued and nothing is replayed — the member simply misses those messages |
| Muted conversation | No push |
| Group with "mentions only" | No push for mention-only groups (the server cannot see E2EE mentions); DMs always push unless muted |
| Push content | Always the fixed pair "Scattered Keyhole" / "New message" — never who wrote or what |
| Revoked or expired device | Kicked immediately; its pushes and future logins are rejected |

### Accepted limitations

- Group messages in ephemeral rooms are not queued: a member who is
  offline misses them (persistent rooms replay their stored ciphertext on
  rejoin instead).
- Stale guest identity after registration.
- No certificate automation (bring your own TLS).
- Forward secrecy applies only to ephemeral rooms.
- A server restart clears in-memory state (presence, DM timers, attachment
  ciphertext); queued direct messages survive in SQLite as ciphertext only.
- The metadata scrub covers photos, MP4/MOV, WebM and MP3. Inner metadata
  of documents (PDF, Office, ZIP, ...) is not rewritten — those files are
  sent exactly as you picked them.
- Burn-on-read counts from the first time the recipient actually sees the
  message; a message that is never opened falls back to the offline queue
  TTL (500 messages per recipient, 30 days).
- Group membership lives only in server memory (the only per-group row in
  SQLite is the self-destruct rule itself), so a rule kept across restarts
  can sweep the room's persisted rows but cannot fan out `group:deleted`
  to members who are offline when the rule fires — they drop the room from
  the next sync.
- The panic wipe is device-local: nothing signals your other devices and
  the server account is untouched. After a real sign-in this device starts
  with a fresh local identity, so ciphertext kept server-side (persistent
  rooms) is no longer decryptable here — that is the point.

## How E2EE works

1. Each user generates an ECDH P-256 keypair (persisted for persistent rooms,
   ephemeral per session otherwise).
2. Public keys are exchanged over Socket.io on first contact.
3. Both sides derive a shared secret via ECDH, then HKDF-SHA256 with info
   string `scattered-keyhole-e2ee-v1` (or the PQ-hybrid variant).
4. Messages are encrypted with AES-256-GCM using a random 12-byte IV.
5. The server relays `{ to, ciphertext, iv }` envelopes — it never has the key.

Group messages use the same scheme: the sender encrypts once per recipient.

## Testing

### Backend
```bash
cd backend
bun install
bun test          # 479 tests
bun run typecheck
```

### Web frontend
```bash
cd frontend
npm install
npm run typecheck
npx biome check .
npm test          # 249 tests
```

### Flutter app
```bash
cd mobile
export PATH="$HOME/fvm/default/bin:$PATH"
flutter pub get
flutter analyze
flutter test      # 519 tests
```

## Tech stack

- Backend: Bun, Socket.io, SQLite (bun:sqlite), Zod, Pino, LiveKit server SDK
- Frontend: Vite, React, TypeScript, Tailwind, Web Crypto API
- Mobile: Flutter (Dart), flutter_webrtc, livekit_client, shared_preferences

## License

AGPL v3 — see [LICENSE](LICENSE).
