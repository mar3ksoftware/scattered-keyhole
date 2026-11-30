[![Release](https://img.shields.io/github/v/release/mar3ksoftware/scattered-keyhole?label=APK)](https://github.com/mar3ksoftware/scattered-keyhole/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Android%20%C2%B7%20Linux%20%C2%B7%20Web-4f46e5)](#konfiguracja)
[![Storage](https://img.shields.io/badge/messages%20on%20disk-zero%20by%20default-10b981)](#dane-i-prywatnosc)
[![E2EE](https://img.shields.io/badge/E2EE-end--to--end-a855f7)](#jak-dziala-e2ee)
[![Release assets](https://img.shields.io/github/actions/workflow/status/mar3ksoftware/scattered-keyhole/release-assets.yml)](https://github.com/mar3ksoftware/scattered-keyhole/actions/workflows/release-assets.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)

# Scattered Keyhole

Scattered Keyhole to samodzielnie hostowany komunikator szyfrowany
end-to-end. Pozwala czatowac, udostepniac zdjecia i filmy oraz dzwonic
glosowo i wideo z przyjaciolmi i grupami - a domyslnie serwer nie czyta ani
nie przechowuje twoich wiadomosci. Mozesz uzywac go w przegladarce, na
Androidzie lub na desktopie Linux.

## Zaczynamy jako uzytkownik

Jesli ktos z twoich znajomych juz uruchamia serwer Scattered Keyhole,
potrzebujesz tylko aplikacji:

1. **Web** - otworz link udostepniony przez znajomego (bez instalacji).
2. **Android** - pobierz APK z
   [najnowszego wydania](https://github.com/mar3ksoftware/scattered-keyhole/releases/latest)
   i zainstaluj. Na ekranie logowania nacisnij **Server**, wpisz adres podany
   przez znajomego (np. `https://chat.example.com`) i nacisnij Save.
3. **Linux desktop** - pobierz AppImage lub tarball ze strony wydan, nadaj
   uprawnienia wykonywania i uruchom. Ustaw adres serwera na ekranie logowania.

Utworz konto goscia jednym nacisnieciem albo zarejestruj sie nazwa
uzytkownika i haslem (oraz opcjonalnym PIN-em 4-6 cyfr). Potem wybierz
kontakt lub grupe i zacznij rozmawiac. Wszystko co wysylasz jest szyfrowane
na twoim urzadzeniu przed wyslaniem.

## Prywatnosc po ludzku

**Czego serwer nie widzi:** tresci wiadomosci, zdjec, filmow, notatek
glosowych i dzwieku/obrazu polaczen. Sa one zamkniete na twoim urzadzeniu i
odszyfrowywane tylko przez osoby, do ktorych je wysylasz.

**Co serwer widzi:** twoja nazwa uzytkownika, kto jest w kazdej grupie, nazwy
i opisy grup, kiedy jestes online oraz fakt, ze wysylasz *cos* (metadane).
TLS chroni to przed obserwatorami sieci, ale nie przed operatorem serwera.

**Efemeryczne domyslnie:** domyslnie wiadomosci nie sa przechowywane. Jesli
wyslesz wiadomosc do uzytkownika offline, dostarczenie zawiedzie i zostaniesz
o tym poinformowany. Nic nie jest kolejkowane. Zamkniecie lub restart serwera
kasuje wszystko w pamieci.

**Opcjonalna trwalosc:** host serwera moze wlaczyc "pokoje trwale". W tych
pokojach wiadomosci i media sa zapisywane w formie szyfrogramu, wiec historia
przetrwa restart i czlonkowie offline moga nadrobic zaleglosci. To jest
opcjonalne per host i per pokoj, kosztem pewnej utraty forward secrecy
(skompromitowany dlugoterminowy klucz moze ujawnic czytelna historie). Host
decyduje, czy trwalosc jest w ogole dozwolona.

## Funkcje

### Wiadomosci
- Wiadomosci prywatne i grupowe ze wskazywaniem pisania, potwierdzeniami
  przeczytania, reakcjami, odpowiedziami, edycja i usuwaniem dla wszystkich.
- Wiadomosci znikajace z timerami per rozmowa (wylaczone, 24 godziny, 7 dni,
  30 dni).
- Przypiete wiadomosci i opisy grup.
- Liczniki nieprzeczytanych i wzmianki @.
- Ankiety z na zywo procentami; autor moze zamknac ankiete.
- Wiadomosci glosowe do 5 minut, szyfrowane jak kazdy zalacznik.

### Media i polaczenia
- Szyfrowane udostepnianie zdjec, filmow i notatek glosowych (TTL serwera 24h).
- Polaczenia 1:1 glos/wideo przez WebRTC z szyfrowaniem end-to-end.
- Polaczenia grupowe: mesh do 6 uczestnikow (najwyzsza prywatnosc) lub SFU
  przez LiveKit dla wiekszych pokojow.
- Ustawienia audio: bitrate Opus (voice 32 kbps / music 128 kbps), anulowanie
  echa, tlumienie szumu, auto-wzmocnienie, wybor urzadzen, push-to-talk /
  push-to-mute z przypisywalnymi klawiszami.

### Prywatnosc i kontrola
- Uwierzytelnianie goscia i konta; opcjonalny PIN 4-6 cyfr.
- Administracja grupami: admini dodaja i usuwaja czlonkow; tworca nie moze
  zostac usuniety ani wyrzucony.
- Glosowanie o wyrzucenie: zwykla wiekszosc w 60 sekund.
- Ograniczanie zapytan (10/s na socket) i walidacja payloadu na kazdej
  wiadomosci.
- Opcjonalny TLS/HTTPS.

## Samodzielny hosting i konfiguracja

Jesli chcesz uruchomic wlasny serwer, wykonaj ponizsze kroki.

### Wymagania

- [Bun](https://bun.sh) v1.1+ (backend)
- [Node.js](https://nodejs.org) v20+ (frontend webowy)
- [Flutter](https://docs.flutter.dev/get-started/install) (kanal stable) (aplikacja mobilna/desktopowa)

### Instalacja jednym poleceniem (backend i web)

```bash
git clone https://github.com/mar3ksoftware/scattered-keyhole.git
cd scattered-keyhole
chmod +x install.sh
./install.sh
```

Instalator sprawdza wymagania, instaluje zaleznosci i generuje `backend/.env`
(interaktywnie lub przez preset). Ponowne uruchomienie jest bezpieczne:
istniejacy `.env` jest archiwizowany.

- Backend:  http://localhost:3000  (health: GET /health)
- Frontend: http://localhost:5173

Ctrl+C zatrzymuje oba. Aplikacja Flutter konfigurowana osobno (patrz nizej).

**Presety** (nieinteraktywnie):

```bash
PRESET=persistent NON_INTERACTIVE=1 ./install.sh
PRESET=ephemeral  NON_INTERACTIVE=1 ./install.sh
```

Albo upusc gotowy `backend/.env` przed uruchomieniem - instalator go wykryje.

### Konfiguracja reczna

**Backend**

```bash
cd backend
bun install
bun run src/index.ts
```

Serwer slucha na `PORT` (domyslnie `3000`). `bun run dev` obserwuje pliki.

**Frontend webowy**

```bash
cd frontend
npm install
npm run dev
```

Otworz http://localhost:5173. W trybie dev Vite proxyuje `/socket.io` i `/media`
do `http://localhost:3000`.

Build produkcyjny:

```bash
cd frontend
npm run build
```

**Aplikacja Flutter (Linux desktop i Android)**

```bash
cd mobile
flutter pub get

flutter run -d linux
flutter build apk --release
flutter build linux --release
```

Adres serwera ustawia sie na ekranie logowania (rozwin wiersz **Server**).
Android zezwala na cleartext HTTP domyslnie dla LAN.

### Konfiguracja

Wszystkie ustawienia backendu w `backend/.env` (szablon: `backend/.env.example`).

| Zmienna | Domyslna | Cel |
|---|---|---|
| `PORT` | `3000` | Port serwera |
| `CORS_ORIGINS` | `http://localhost:5173` | Dozwolone originy (przecinki) |
| `DB_PATH` | `chat.db` | Sciezka do SQLite |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | nieustawione | Wlacza HTTPS (obie musza byc ustawione) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | nieustawione | Wlacza SFU polaczen grupowych (LiveKit) |
| `PERSISTENCE_ENABLED` | `false` | Glowny wlacznik pokojow trwalych |
| `PERSISTENT_DEFAULT` | `false` | Domyslne dla nowych pokojow/DM-ow |
| `ALLOW_DM_PERSISTENCE` | `false` | Pozwala DM-om byc trwalymi |
| `ALLOW_GROUP_PERSISTENCE` | `true` | Pozwala grupom byc trwalymi |
| `MAX_MESSAGES_PER_ROOM` | `10000` | Limit wiadomosci per pokoj |
| `MAX_MEDIA_BYTES_TOTAL` | `1073741824` | Limit dyskowy na bloby mediow |
| `MEDIA_DIR` | `./media` | Katalog blobow |
| `WIPE_ON_STARTUP` | `false` | Kasowanie historii przy starcie |
| `PERSISTENT_MEDIA` | `true` | Trwalosc blobow mediow |
| `MESSAGE_TTL_MAX` | `0` | Limit timerow znikania (0 = bez limitu) |

Frontend czyta `VITE_API_URL` (domyslnie ten sam origin).

### Praca w sieci LAN

1. Umiesc serwer i klienty w tej samej sieci.
2. Zezwol na TCP 3000 w firewallu serwera.
3. Backend slucha na wszystkich interfejsach.
4. Flutter: ustaw wiersz Server na `http://192.168.1.5:3000`.
5. Web dev: Vite binduje `0.0.0.0:5173`; dodaj origin do `CORS_ORIGINS`.

### TLS / HTTPS z domena

Certyfikaty sa provisionowane zewnetrznie (certbot, twoje CA, openssl). Dwie opcje:

- **Opcja A** - backend terminuje TLS: ustaw `TLS_CERT_FILE` i `TLS_KEY_FILE`.
- **Opcja B** - reverse proxy (nginx/Caddy) terminuje TLS; backend zostaje na czystym http.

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
    location /health  { proxy_pass http://127.0.0.1:3000; }
}
```

Dla polaczen grupowych SFU uruchom LiveKit obok backendu (TCP 7880/7881,
UDP 50000-60000) i ustaw trzy zmienne `LIVEKIT_*`. Zostaw je nieustawione,
aby wylaczyc polaczenia SFU.

### Architektura

```
backend/   Bun + Socket.io + SQLite. Waliduje, limituje szybkosc i przekazuje.
           Przechowuje szyfrogram tylko dla pokojow trwalych.
frontend/  Vite + React + TypeScript. Web Crypto API dla E2EE.
mobile/    Flutter (Linux desktop + Android). flutter_webrtc dla polaczen.
```

Wszystkie trzy komponenty wspoldzielaja jeden protokol wire, wiec wiadomosc
wyslana z dowolnego klienta dociera do wszystkich identycznie. Cala
kryptografia dzieje sie na kliencie.

## Dane i prywatnosc

**Co serwer przechowuje:** konta (nazwa + hash bcrypt + opcjonalny hash PIN
w SQLite); szyfrogramy zalacznikow w pamieci (16 MiB na plik, 512 MB / 1000
plikow, TTL 24h, kasowane przy restarcie); nazwy gosci w malej tabeli
katalogowej; szyfrogram w pokojach trwalych (opcjonalne, kontrola hosta).

**Czego serwer nigdy nie przechowuje:** tresci wiadomosci w pokojach
efemerycznych, stan sesji poza rejestrem w pamieci, klucze prywatne.

**Co serwer widzi (metadane):** nazwy uzytkownikow, czlonkostwo grup,
obecnosc, klucze publiczne, nazwy i opisy grup, ustawienia timerow. TLS
chroni to przed obserwatorami sieci - nie przed operatorem serwera.

**Znane ograniczenia:** brak przechowywania offline w pokojach efemerycznych
(nadawca dostaje blad dostarczenia); nieaktualna tozsamosc goscia po
rejestracji; brak automatyzacji certyfikatow; forward secrecy dotyczy tylko
pokojow efemerycznych.

## Jak dziala E2EE

1. Kazdy uzytkownik generuje pare kluczy ECDH P-256 (trwala dla pokojow
   trwalych, efemeryczna per sesja w przeciwnym razie).
2. Przy pierwszym kontakcie klucze publiczne sa wymieniane przez Socket.io.
3. Obie strony wyprowadzaja sekret wspoldzielony przez ECDH, nastepnie
   HKDF-SHA256 z lancuchem info `scattered-keyhole-e2ee-v1` (lub wariantem PQ).
4. Wiadomosci sa szyfrowane przez AES-256-GCM z losowym IV 12-bajtowym.
5. Serwer przekazuje koperty `{ to, ciphertext, iv }` - nigdy nie ma klucza.

Wiadomosci grupowe uzywaja tego samego schematu: nadawca szyfruje raz na
odbiorce.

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

AGPL v3 - patrz [LICENSE](LICENSE).
