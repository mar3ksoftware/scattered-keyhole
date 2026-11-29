[![Release](https://img.shields.io/github/v/release/mar3ksoftware/scattered-keyhole?label=APK)](https://github.com/mar3ksoftware/scattered-keyhole/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Android%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20Web-4f46e5)](#konfiguracja)
[![Storage](https://img.shields.io/badge/messages%20on%20disk-zero-10b981)](#dane-i-prywatnosc)
[![E2EE](https://img.shields.io/badge/E2EE-P--256%20%C2%B7%20AES--256--GCM-a855f7)](#jak-dziala-e2ee)
[![Release assets](https://img.shields.io/github/actions/workflow/status/mar3ksoftware/scattered-keyhole/release-assets.yml)](https://github.com/mar3ksoftware/scattered-keyhole/actions/workflows/release-assets.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)

# Scattered Keyhole

Samodzielnie hostowany komunikator szyfrowany end-to-end z wiadomosciami
prywatnymi, grupowymi, polaczeniami glos/wideo i szyfrowanym udostepnianiem
zdjec/wideo. Zbudowany na Bun, Socket.io, React, Web Crypto i Flutter.

Wiadomosci nie sa domyslnie przechowywane na dysku. Jedynymi trwalymi danymi
sa konta (SQLite). Kazda wiadomosc jest szyfrowana na urzadzeniu nadawcy
przez ECDH P-256 -> HKDF-SHA256 -> AES-256-GCM i odszyfrowywana tylko na
urzadzeniu odbiorcy - serwer przekazuje szyfrogram, obecnosc i czlonkostwo
grup.

Projekt sklada sie z trzech komponentow: backend Bun (port 3000), aplikacja
webowa React oraz aplikacja Flutter na Linux desktop i Android.

## Funkcje

- **Szyfrowanie end-to-end** - ECDH P-256 -> HKDF-SHA256 -> AES-256-GCM; serwer nigdy nie widzi tekstu jawnego
- **Wiadomosci prywatne i grupowe** - czlonkowie offline zachowuja czlonkostwo i po ponownym dolaczeniu wracaja
- **Wskazywanie pisania, potwierdzenia przeczytania, reakcje, odpowiedzi, edycja, usuwanie dla wszystkich**
- **Wiadomosci znikajace** - timery per rozmowa (wylaczone, 24h, 7d, 30d)
- **Przypiete wiadomosci i opisy grup**
- **Liczniki nieprzeczytanych i wzmianki @**
- **Ankiety** - na zywo procenty, autor moze zamknac
- **Wiadomosci glosowe** - do 5 minut, szyfrowane jak kazdy zalacznik
- **Administracja grupami** - admini dodaja/usuwaja czlonkow; glosowanie o wyrzucenie wiekszoscia
- **Gosc i konta** - dolacz jako gosc lub zarejestruj sie haslem i opcjonalnym PIN-em
- **Szyfrowane udostepnianie mediow** - zdjecia, filmy, wiadomosci glosowe szyfrowane na urzadzeniu; TTL 24h
- **Polaczenia 1:1 glos/wideo** - WebRTC z E2EE, wyciszanie mikrofonu, ustawienia audio
- **Polaczenia grupowe** - mesh (do 6, najwyzsza prywatnosc) lub SFU (LiveKit, wieksze pokoje). Admin wybiera topologie i moze ja zmienic
- **Ustawienia audio** - bitrate Opus (voice 32 kbps / music 128 kbps), przelaczniki DSP, wybor urzadzen, push-to-talk / push-to-mute z przypisywalnymi klawiszami
- **Opcjonalna trwalosc** - per pokoj, opcjonalna; wiadomosci i media moga przetrwac restart (kontrola hosta)
- **Opcjonalny TLS/HTTPS** - backend terminuje TLS albo pracuje na czystym http za reverse proxy
- **Responsywny interfejs** - panel podzielony na desktopie, na stosie na mobile; ciemny motyw

## Konfiguracja

### Wymagania

- [Bun](https://bun.sh) v1.1+ - backend
- [Node.js](https://nodejs.org) v20+ - frontend webowy
- [Flutter](https://docs.flutter.dev/get-started/install) (kanal stable) - aplikacja mobilna i desktopowa

### Instalacja jednym poleceniem (backend i web)

```bash
chmod +x install.sh
./install.sh
```

Instalator sprawdza wymagania, instaluje zaleznosci i generuje `backend/.env`
(interaktywnie lub przez preset). Ponowne uruchomienie jest bezpieczne:
istniejacy `.env` jest archiwizowany przed nadpisaniem.

- Backend:  http://localhost:3000  (health: GET /health)
- Frontend: http://localhost:5173

Ctrl+C zatrzymuje oba. Aplikacja Flutter konfigurowana osobno (patrz nizej).

**Presety** (nieinteraktywnie):

```bash
PRESET=persistent NON_INTERACTIVE=1 ./install.sh   # wlacza pokoje trwale
PRESET=ephemeral  NON_INTERACTIVE=1 ./install.sh   # zero trwalosci (domyslne)
```

Albo upusc gotowy `backend/.env` przed uruchomieniem - instalator go wykryje
i pominie pytania.

### Backend

```bash
cd backend
bun install
bun run src/index.ts
```

Serwer slucha na `PORT` (domyslnie `3000`) i odpowiada na `GET /health`.
`bun run dev` obserwuje pliki i restartuje przy zmianach.

Plik `.env` w `backend/` zawiera domyslne wartosci; Bun laduje go automatycznie.

| Zmienna | Domyslna | Opis |
|---|---|---|
| `PORT` | `3000` | Port serwera |
| `CORS_ORIGINS` | `http://localhost:5173` | Dozwolone originy (przecinki) |
| `LOG_LEVEL` | `info` | Poziom logow Pino |
| `DB_PATH` | `chat.db` | Sciezka do pliku SQLite |
| `PING_INTERVAL` | `25000` | Interwal ping Socket.io (ms) |
| `PING_TIMEOUT` | `20000` | Timeout ping Socket.io (ms) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | _(nieustawione)_ | Wlacza HTTPS (obie musza byc ustawione) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | _(nieustawione)_ | Wlacza SFU polaczen grupowych (LiveKit) |
| `PERSISTENCE_ENABLED` | `false` | Glowny wlacznik pokojow trwalych |
| `PERSISTENT_DEFAULT` | `false` | Domyslne dla nowych pokojow/DM-ow |
| `ALLOW_DM_PERSISTENCE` | `false` | Pozwala DM-om byc trwalymi |
| `ALLOW_GROUP_PERSISTENCE` | `true` | Pozwala grupom byc trwalymi |
| `MAX_MESSAGES_PER_ROOM` | `10000` | Limit wiadomosci per pokoj |
| `MAX_MEDIA_BYTES_TOTAL` | `1073741824` | Limit dyskowy na bloby mediow (bajty) |
| `MEDIA_DIR` | `./media` | Katalog blobow |
| `WIPE_ON_STARTUP` | `false` | Kasowanie historii przy starcie |
| `PERSISTENT_MEDIA` | `true` | Trwalosc blobow mediow |
| `MESSAGE_TTL_MAX` | `0` | Limit timerow znikania (0 = bez limitu) |

### Frontend webowy

```bash
cd frontend
npm install
npm run dev
```

Otworz http://localhost:5173. W trybie dev Vite proxyuje `/socket.io` i `/media`
do `http://localhost:3000`, wiec nie trzeba dodatkowej konfiguracji.

Build produkcyjny:

```bash
cd frontend
npm run build        # sprawdzenie typow + bundle -> frontend/dist/
```

| Zmienna | Domyslna | Opis |
|---|---|---|
| `VITE_API_URL` | _(nieustawiona - ten sam origin)_ | URL backendu, wstrzykiwany przy buildzie |

### Aplikacja Flutter (Linux desktop i Android)

```bash
cd mobile
flutter pub get

flutter run -d linux            # build dev na desktop
flutter build apk --release     # APK Android -> build/app/outputs/flutter-apk/app-release.apk
flutter build linux --release   # bundle Linux -> build/linux/
```

**Adres serwera.** Domyslnie aplikacja rozmawia z `http://localhost:3000`. Na ekranie
logowania rozwin wiersz **Server**, wpisz adres backendu i nacisnij Save - np.
`http://192.168.1.5:3000` w sieci LAN lub `https://chat.example.com` za TLS.
Adres jest zapisywany na urzadzeniu i mozna go edytowac tylko gdy wylogowany.

**Android cleartext HTTP.** Manifest Android ustawia `android:usesCleartextTraffic="true"`,
wiec zwykly `http://` w sieci LAN dziala od razu. W internecie publicznym uzyj HTTPS.

### Praca w sieci LAN

1. Umiesc serwer i klienty w tej samej sieci.
2. Zezwol na TCP 3000 w firewallu serwera (np. `sudo ufw allow 3000/tcp`).
3. Backend slucha na wszystkich interfejsach. Z serwerem pod `192.168.1.5` sprawdz `http://192.168.1.5:3000/health`.
4. Flutter: ustaw wiersz Server na `http://192.168.1.5:3000`.
5. Web dev: Vite juz binduje `0.0.0.0:5173` - otworz `http://192.168.1.5:5173` z innego komputera i dodaj ten origin do `CORS_ORIGINS` na backendzie.

### TLS / HTTPS z domena

Certyfikaty sa zawsze provisionowane zewnetrznie (certbot, twoje CA, `openssl`) -
aplikacja nie zawiera automatyzacji ACME/Let's Encrypt. Z domena wybierz jedna
z dwoch opcji:

**Opcja A - backend terminuje TLS.** Ustaw obie zmienne, a Bun serwuje `https`/`wss`
bezposrednio na `PORT`:

```bash
TLS_CERT_FILE=/etc/private-chat/fullchain.pem TLS_KEY_FILE=/etc/private-chat/privkey.pem bun run src/index.ts
```

Obie zmienne musza byc ustawione razem; ustawienie tylko jednej konczy sie bledem.

**Opcja B - reverse proxy terminuje TLS.** Zostaw backend na czystym `http` za nginx
(patrz przyklad produkcyjny nizej). Nic nie zmienia sie w backendzie.

### Wdrozenie produkcyjne (nginx)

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

    # Frontend (statyczny build z frontend/dist/)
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

Dla polaczen grupowych SFU uruchom LiveKit obok backendu (TCP 7880/7881,
UDP 50000-60000) i ustaw `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
Zostaw je nieustawione, aby wylaczyc polaczenia SFU.

## Architektura

```
backend/   Bun + Socket.io + SQLite. Tylko przekazywanie: waliduje, limituje
           szybkosc i przekazuje. Przechowuje szyfrogram tylko dla pokojow
           trwalych.
frontend/  Vite + React + TypeScript. Web Crypto API dla E2EE.
mobile/    Flutter (Linux desktop + Android). flutter_webrtc dla polaczen.
```

Trzy komponenty wspoldzielaja jeden protokol wire (nazwy zdarzen Socket.io i
ksztalty JSON), wiec wiadomosc wyslana z dowolnego klienta dociera do
wszystkich identycznie. Backend to relay i bramka polityki; cala kryptografia
dzieje sie na kliencie.

## Dane i prywatnosc

Co serwer przechowuje:

- **Konta** - nazwa uzytkownika, hash hasla bcrypt, opcjonalny hash PIN (SQLite).
- **Szyfrogramy zalacznikow** - domyslnie tylko w pamieci procesu (16 MiB na
  plik, 512 MB / 1000 plikow lacznie, TTL 24h). Nigdy nie zapisywane na dysk;
  kasowane przy restarcie. Pokoje trwale (opcjonalne) zapisuja szyfrogram na
  dysk.
- **Nazwy gosci** - nazwa goscia, ktory raz dolaczyl, jest przechowywana w
  malej tabeli katalogowej, aby osobe te mozna bylo dodac do grup pozniej,
  nawet gdy jest offline. Dla gosci nie przechowuje sie wiadomosci,
  poswiadczen ani historii obecnosci.
- **Pokoje trwale (opcjonalne)** - szyfrowane wiadomosci i bloby mediow,
  limity per pokoj i globalny limit dyskowy. Domyslnie wylaczone; host
  kontroluje przez env.

Czego serwer nigdy nie przechowuje: tresci wiadomosci w pokojach efemerycznych
(E2EE, tylko przekaz), stan sesji poza rejestrem w pamieci, klucze prywatne.

Znane ograniczenia, zaakceptowane z zalozenia:

- **Serwer widzi metadane.** Nazwy uzytkownikow, czlonkostwo grup, obecnosc,
  klucze publiczne e2ee, nazwy i opisy grup oraz ustawienia timerow
  znikajacych wiadomosci sa widoczne dla serwera, bo jest relayem. TLS
  chroni je przed obserwatorami sieci - nie przed operatorem serwera.
- **Brak przechowywania wiadomosci offline w pokojach efemerycznych.**
  Wiadomosci zaadresowane do uzytkownika offline nie sa kolejkowane; nadawca
  dostaje blad dostarczenia.
- **Nieaktualna tozsamosc goscia.** Jesli nazwa goscia zostanie pozniej
  zarejestrowana jako konto, wiersze grup utworzone gdy byl gosciem zachowuja
  stary guest userId i nie sa migrowane. Nowe wyszukiwania rozwiazuja sie do
  konta.
- **Brak automatyzacji certyfikatow.** Certyfikaty TLS musza byc odnawiane
  zewnetrznie.
- **Forward secrecy dotyczy tylko pokojow efemerycznych.** Pokoje trwale
  przechowuja szyfrowana kopie historii; skompromitowanie dlugoterminowego
  klucza tozsamosci ujawnia czytelna historie. Ten kompromis jest
  udokumentowany, a funkcja jest opcjonalna.

## Jak dziala E2EE

1. Kazdy uzytkownik generuje pare kluczy ECDH P-256 (trwala dla pokojow
   trwalych; efemeryczna per sesja w przeciwnym razie).
2. Przy pierwszym kontakcie klucze publiczne sa wymieniane przez Socket.io.
3. Obie strony wyprowadzaja sekret wspoldzielony przez ECDH, nastepnie
   HKDF-SHA256 z lancuchem info `scattered-keyhole-e2ee-v1` (lub wariantem PQ).
4. Wiadomosci sa szyfrowane przez AES-256-GCM z losowym IV 12-bajtowym.
5. Serwer przekazuje koperty `{ to, ciphertext, iv }` - nigdy nie ma klucza.

Wiadomosci grupowe uzywaja tego samego schematu: nadawca szyfruje raz na
odbiorce. Serwer przechowuje tylko szyfrogram w pokojach trwalych.

## Testowanie

### Backend
```bash
cd backend
bun install
bun test          # 346 testow
bun run typecheck
```

### Frontend webowy
```bash
cd frontend
npm install
npm run typecheck
npx biome check .
npm test          # 102 testow
```

### Aplikacja Flutter
```bash
cd mobile
export PATH="$HOME/fvm/default/bin:$PATH"
flutter pub get
flutter analyze
flutter test      # 342 testow
```

## Stack technologiczny

- Backend: Bun, Socket.io, SQLite (bun:sqlite), Zod, Pino, LiveKit server SDK
- Frontend: Vite, React, TypeScript, Tailwind, Web Crypto API
- Mobile: Flutter (Dart), flutter_webrtc, livekit_client, shared_preferences

## Licencja

MIT
