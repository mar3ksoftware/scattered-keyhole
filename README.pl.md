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

**Efemeryczne domyslnie:** domyslnie wiadomosci nie sa przechowywane.
Wiadomosci prywatne do uzytkownika offline sa przechowywane tylko jako
szyfrogram - maksymalnie 500 na odbiorce, kasowane po 30 dniach albo w chwili
dostarczenia. Wiadomosci grupowe nigdy nie sa kolejkowane: dostarczenie
zawiedzie i zostajesz o tym poinformowany. Zamkniecie lub restart serwera
kasuje wszystko inne trzymane w pamieci.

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
- Wiadomosci przepalajace sie po odczycie (DM): opoznienie per wiadomosc
  (5 sekund, 30 sekund, 2 minuty albo 1 godzina) zaczyna sie w chwili
  pierwszego wyswietlenia przez odbiorce; po jego wygasnieciu wiadomosc
  jest kasowana po obu stronach. Opoznienie jedzie w zaszyfrowanej
  kopercie, wiec serwer nawet nie wie, ze wiadomosc sie przepala.
- Grupy z samozniszczeniem: moderator ustawia staly termin (do 400 dni
  naprzod) i/lub okno bezczynnosci (1-365 dni bez wiadomosci). Gdy regula
  wygasa, serwer sprzata wszystko, co pokoj zostawil w magazynie -
  wiadomosci, tombstone'y, zaproszenia, przypiecia, preferencje
  powiadomien - i zawiadamia podlaczonych czlonkow, zeby skasowali pokoj.
  Sama regula przetrwaje restart serwera, wiec pokoj ustawiony przed
  restartem dalej sie przepala.
- Paniczny PIN (wipe pod przymusem): drugi PIN przechowywany tylko na
  tym urzadzeniu jako hash z sola. Wpisanie go na ekranie logowania
  zamiast hasla kasuje klucze i lokalna historie urzadzenia i zostawia
  widok jak po swiezej instalacji - serwer nigdy sie nie dowiaduje, a
  konto pozostaje nietkniete; zly PIN to zwykla nieudana proba logowania.
- Przypiete wiadomosci i opisy grup.
- Liczniki nieprzeczytanych i wzmianki @.
- Ankiety w czterech trybach - jednokrotny, wielokrotny (quiz z ujawnianiem
  poprawnych odpowiedzi po zamknieciu przez autora) i rankingowy - z zywymi
  licznikami liczonymi na twoim urzadzeniu; autor moze zamknac ankiete.
- Wiadomosci glosowe do 5 minut, szyfrowane jak kazdy zalacznik.

### Media i polaczenia
- Szyfrowane udostepnianie zdjec, filmow, notatek glosowych i plikow:
  multimedia do 16 MB, dokumenty do 100 MB, z TTL serwera 24h. Duze
  przesylania sa dzielone na czesci i wznawiane - przerwany transfer
  kontynuuje od miejsca przerwania.
- Obowiazkowe czyszczenie metadanych przed szyfrowaniem: EXIF/GPS ze
  zdjec, boxy udta/meta z MP4/MOV, tagi z WebM i tagi ID3 z MP3 sa
  usuwane na twoim urzadzeniu. Jesli czyszczenie nie potrafi odczytac
  pliku, plik nie zostanie wyslany.
- Podpisy i albumy: do 10 plikow na wiadomosc z opcjonalnym podpisem.
- Galeria rozmowy ("Media i pliki") zbudowana wylacznie z historii juz
  znajdujacej sie na urzadzeniu - bez serwerowego indeksu mediow. Zapis
  jest zawsze jawnym krokiem i jest blokowany w trybie prywatnosci.
- Opcjonalne avatary szyfrowane end-to-end: obraz jest re-kodowany do 256 px
  na twoim urzadzeniu (zadne EXIF ani inne metadane go nie opuszczaja),
  szyfrowany przed wyslaniem, a klucz wedruje wylacznie w wiadomosciach E2EE
  do twoich kontaktow.
- Polaczenia 1:1 glos/wideo przez WebRTC z szyfrowaniem end-to-end.
- Polaczenia grupowe: mesh do 6 uczestnikow (najwyzsza prywatnosc) lub SFU
  przez LiveKit dla wiekszych pokojow. Media SFU sa dodatkowo szyfrowane
  na twoim urzadzeniu (SFrame), a baner ujawnia, ze serwer je przekazuje.
- Czat w trakcie rozmowy: szyfrowane wiadomosci poboczne podczas rozmowy
  1:1 lub grupowej; transkrypcja, podniesiete reki i stan udostepniania sa
  kasowane w chwili zakonczenia rozmowy.
- Podnoszenie reki w rozmowach 1:1 i grupowych; odznaki reki i
  udostepniania ekranu przy kazdym uczestniku.
- Udostepnianie ekranu w rozmowach 1:1 i grupowych - mesh podmienia tor
  kamery na miejscu, bez renegocjacji SDP; peer widzi zywa odznake
  udostepniania.
- Panel rozmowy z lista oddzwoniania ("Recent calls") trzymana wylacznie
  w RAM: kasowana przy wylogowaniu, nigdy nie zapisywana na dysku i nigdzie
  nie wysylana.
- Wskaznik aktywnego mowcy (analiza po stronie klienta w mesh, poziomy
  LiveKit na SFU).
- Ustawienia audio: bitrate Opus (voice 32 kbps / music 128 kbps), anulowanie
  echa, tlumienie szumu, auto-wzmocnienie, wybor mikrofonu i kamery z
  podmiana urzadzenia na zywo w trakcie rozmowy, push-to-talk /
  push-to-mute z przypisywalnymi klawiszami.

### Prywatnosc i kontrola
- Uwierzytelnianie goscia i konta; opcjonalny PIN 4-6 cyfr.
- Tryb prywatnosci (na tym urzadzeniu): jeden wlacznik sprawia, ze kazda
  rozmowa bez jawnego timera znika po 24 godzinach - tekst, zdjecia, notatki
  glosowe i filmy wlacznie - a zrzuty ekranu aplikacji na Androidzie sa
  blokowane.
- Administracja grupami: admini dodaja i usuwaja czlonkow oraz nadaja i
  odbieraja role moderatora; moderatorzy moga zapraszac, dodawac czlonkow
  bezposrednio i usuwac dowolna wiadomosc grupowa; tworca nie moze zostac
  usuniety ani wyrzucony.
- Zaproszenia (linki i kody QR): moderatorzy generuja link, ktorego 32-bajtowy
  klucz jest hashowany na twoim urzadzeniu - serwer widzi tylko skrot. Zaproszenia
  maja wygasanie, limit uzyc i opcjonalna akceptacje z kolejka dla moderatorow;
  kazdy moze dolaczyc wklejajac link.
- Grupy tylko z ogloszeniami: wlasciciel i admini zmieniaja grupe w kanal
  tylko do czytania; pozostali tylko czytaja.
- Blokowanie uzytkownikow na urzadzeniu: wiadomosci od zablokowanych nadawcow
  sa odrzegane przy odbiorze, a lista nie opuszcza twojego telefonu - serwer
  nigdy nie dowiaduje sie, kogo blokujesz.
- Zgloszenia naduzyc: tylko wybory przyczyn (zadnego tekstu tresci), zapisywane
  jako solony skrot, z tym samym oglosnym potwierdzeniem dla kazdego zgloszenia.
- Glosowanie o wyrzucenie: zwykla wiekszosc w 60 sekund.
- Ograniczanie zapytan (10/s na socket) i walidacja payloadu na kazdej
  wiadomosci.
- Powiazane urzadzenia: sparuj drugi telefon lub przegladarke przez kod QR
  lub 8-znakowy kod. Glowne urzadzenie podpisuje 30-dniowy certyfikat i
  przekazuje twoje zaszyfrowane klucze tozsamosci na nowe urzadzenie kanalem
  o sekrecie do przodu - serwer przekazuje tylko nieprzejrzysty blob i raz
  weryfikuje podpis. Do 3 powiazanych urzadzen na konto; cofniecie
  uprawnien natychmiast wyrzuca urzadzenie i blokuje jego przyszle logowania.
- Kilka sesji naraz: kazde logowanie haslem i kazde powiazane urzadzenie
  pozostaje zalogowane rownolegle; Ustawienia -> Urzadzenia listuja je wszystkie
  z czasem ostatniej obecnosci i cofnieniem uprawnien dla kazdego z osobna.
- Polaczenia telefoniczne przypisywane sa do jednej sesji: sygnalizacja
  polaczen 1:1 i grupowych (offer/answer/ICE, czat w polaczeniu, podniesiona
  reka) trafia wylacznie do kotwicowej sesji konta, wiec drugie powiazane
  urzadzenie ani nie dzwoni na polaczenie, ktore konto ma juz otwarte, ani
  nie moze do niego dolaczyc (ograniczenie v1; wiadomosci i wszystko inne
  trafiaja na kazde urzadzenie).
- Powiadomienia push sa opcjonalne i bez tresci: serwer moze wysylac wylacznie
  stala pare "Scattered Keyhole" / "New message" - bez nadawcy, bez rozmowy,
  bez tresci, bez licznikow. Build F-Droid/rozwojowy nie ma pushu w ogole
  (tylko WebSocket); build play wlacza go przez FCM, a przelacznik pojawia
  sie tylko wtedy, gdy push jest na urzadzeniu faktycznie dostepny.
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

Push istnieje tylko w wariancie play, ktory startuje z `lib/main_play.dart`
i wymaga pliku `google-services.json` (projekt Firebase) w `android/app`:

```bash
flutter run -t lib/main_play.dart   # push przez FCM
```

Bez tego pliku - oraz w domyslnym punkcie wejscia `lib/main.dart` uzywanym
przez buildy F-Droid i rozwojowe - aplikacja dziala wylacznie na WebSocket,
a przelacznik push po prostu sie nie pojawia. Backend takze potrzebuje
zmiennych uslugi FCM (`FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`,
`FCM_PRIVATE_KEY` - patrz Konfiguracja), inaczej pushy sa po stronie
serwera bezszelestnie odrzucane.

### Konfiguracja

Wszystkie ustawienia backendu w `backend/.env` (szablon: `backend/.env.example`).

| Zmienna | Domyslna | Cel |
|---|---|---|
| `PORT` | `3000` | Port serwera |
| `CORS_ORIGINS` | `http://localhost:5173` | Dozwolone originy (przecinki) |
| `DB_PATH` | `chat.db` | Sciezka do SQLite |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | nieustawione | Wlacza HTTPS (obie musza byc ustawione) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | nieustawione | Wlacza SFU polaczen grupowych (LiveKit) |
| `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY` | nieustawione | Wlacza dostarczanie pushy (konto uslugi Firebase; wszystkie trzy razem, puste = wylaczone) |
| `FCM_ENDPOINT` | nieustawione | Przekierowuje wymiane tokenow i wysylke FCM na host proxy/testowy |
| `PERSISTENCE_ENABLED` | `false` | Glowny wlacznik pokojow trwalych |
| `PERSISTENT_DEFAULT` | `false` | Domyslne dla nowych pokojow/DM-ow |
| `ALLOW_DM_PERSISTENCE` | `false` | Pozwala DM-om byc trwalymi |
| `ALLOW_GROUP_PERSISTENCE` | `true` | Pozwala grupom byc trwalymi |
| `MAX_MESSAGES_PER_ROOM` | `10000` | Limit wiadomosci per pokoj |
| `MAX_MEDIA_BYTES_TOTAL` | `1073741824` | Limit dyskowy na bloby mediow |
| `MAX_FILE_BYTES` | `104857600` | Limit pliku dla dokumentow (100 MB) |
| `MAX_ROOM_MEDIA_BYTES` | `268435456` | Limit mediow na pokoj (usuwanie LRU) |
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
    location /avatar/ { proxy_pass http://127.0.0.1:3000; }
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

### Model zagrozen

Trzy pozycje atakujacego, w kolejnosci obrony:

1. **Obserwator sieci** (ktokolwiek na trasie miedzy klientem a serwerem):
   widzi tylko ruch szyfrowany TLS oraz czas i rozmiary polaczen. Nie moze
   czytac ani modyfikowac wiadomosci bez zlamania TLS.
2. **Operator serwera / host:** widzi wszystkie metadane wymienione ponizej
   i kazdy szyfrogram, ktory przekazuje lub przechowuje, ale nigdy tresci
   wiadomosci, tresci mediow, mediow polaczen ani kluczy prywatnych - te
   powstaja i pozostaja na urzadzeniach. Pokoje trwale trzymaja tylko
   szyfrogram i istnieja tylko jesli host je wlaczy.
3. **Ktos z twoim urzadzeniem:** zalogowana sesja jest chroniona wylacznie
   przez odblokowanie urzadzenia. Tryb prywatnosci (na tym urzadzeniu)
   blokuje zrzuty ekranu i podglad aplikacji w ostatnio uzywanych na
   Androidzie oraz sprawia, ze rozmowy bez timera wygadaja po 24 godzinach.
   Przegladarki nie moga blokowac zrzutow ekranu.

**Poza zakresem:** skompromitowane urzadzenie lub build klienta, odbiorca
ktory robi zrzut lub nagrywa wlasny ekran, analiza ruchu poza zgrubnymi
metadanymi TLS oraz atakujacy z uprawnieniami root lub admin na twoim
urzadzeniu.

### Co serwer przechowuje

- Konta (nazwa + hash bcrypt + opcjonalny hash PIN) w SQLite.
- Szyfrogramy zalacznikow w pamieci (16 MiB na plik, 512 MB / 1000 plikow,
  TTL 24h, kasowane przy restarcie).
- Nazwy gosci w malej tabeli katalogowej.
- Szyfrogram w pokojach trwalych (opcjonalne, kontrola hosta).
- Szyfrogram wiadomosci prywatnych dla odbiorcow offline w SQLite
  (maks. 500 na odbiorce, TTL 30 dni, kasowany w chwili dostarczenia).
- Wiersze rejestru urzadzen w SQLite (nazwa wyswietlana, id urzadzenia,
  klucze publiczne, flaga cofniecia uprawnien oraz nieprzejrzysty token push
  po wlaczeniu opcji) - zadnych danych wiadomosci. Sesje parowania zyja
  tylko w pamieci i znikaja przy restarcie.

### Audyt minimalizacji metadanych

Wszystko, co serwer moze zobaczyc, po co to istnieje i jak jest ograniczane:

| Metadane | Po co istnieje | Minimalizacja |
| --- | --- | --- |
| Nazwy uzytkownikow, hashow hasel/PIN | Logowanie i routowanie wiadomosci | Nigdy nie prosimy o email, telefon ani profil; przechowywane tylko hashowe bcrypt |
| Obecnosc i sygnaly pisania | Wiedziec, kiedy peer moze odbierac | Przekazywane na zywo, nigdy nie zapisywane |
| Klucze publiczne | Uzgodnienie klucza E2EE | Publikowane raz na konto; tylko biezacy klucz, bez historii kluczy |
| Czlonkostwo grup | Routowanie szyfrogramu grupowego | Widoczne dla czlonkow; brak ukrytych list czlonkow |
| Nazwy i opisy grup | Pokazywane na listach grup | Zapisywane per grupa; nic wiecej z tresci grup |
| Ustawienia timerow znikajacych | Wszyscy czlonkowie musza zgadzac sie na wygasanie | Jeden integer per rozmowa; nic wiecej |
| Flaga przepalania po odczycie | Redakcja wiadomosci prywatnej po jej obejrzeniu | Nic: flaga i opoznienie jedza w kopercie E2EE, wygasniecie wykorzystuje istniejace zdarzenie redakcji - zadne nowe pole, zadne nowe zdarzenie |
| Regula samozniszczenia | Zburzenie pokoju grupowego w terminie lub po oknie bezczynnosci | Dwa integer na grupe (`destroyAt`, `idleDays`) plus znacznik ostatniej aktywnosci pokoju potrzebny do oceny bezczynnosci - zadnej tresci wiadomosci, zadnego dziennika aktywnosci czlonkow |
| Paniczny PIN | Wyczyszczenie urzadzenia pod przymusem | Nic: hash z sola lezy tylko w lokalnym magazynie tego urzadzenia, a wipe wykonuje sie w calosci na urzadzeniu - zadne zdarzenie, zadne zapytanie |
| Szyfrogram zalacznikow + deskryptory | Pobieranie i odszyfrowywanie mediow | Blok w pamieci/dysku, TTL 24h, usuwany przez LRU pod limitami per pokoj i dla calego serwera; deskryptor (id, klucz, iv, skrot, uklad czesci) wedruje wylacznie w E2EE |
| Zastrzezenie pokoju mediow | Limity pamieci na pokoj i usuwanie LRU | Przesylania grupowe podaja `?room=` tylko dla pokoju, do ktorego nadawca juz nalezy; DM pozostaja bez przypisania, a serwer widzi tylko nieprzejrzyste liczniki bajtow - nigdy nazw plikow, typow ani tresci |
| Szyfrogram avatarow | Zdjecia profilowe | Blok w pamieci/dysku, TTL 30 dni, re-kodowany do 256 px na urzadzeniu wiec zadne EXIF go nie opuszcza; klucz wedruje wylacznie w E2EE |
| Kolejka szyfrogramu wiadomosci prywatnych | Dostarczenie po polaczeniu odbiorcy | Tylko szyfrogram, limit 500 na odbiorce, TTL 30 dni, kasowany przy dostarczeniu |
| Szyfrogram pokojow trwalych | Opcjonalna historia przez restarty | Domyslne wylaczone; kontrola hosta per pokoj |
| Czat w rozmowie (1:1/grupowy) | Szyfrowane wiadomosci poboczne w rozmowie | Szyfrogram parami + nadawca/odbiorca + `at`, czysty relay, nigdy nie zapisywany |
| Stan podnoszenia reki | Pokazanie podniesionych rak uczestnikom | Boolean per pokoj, ephemeralna mapa czyszczona przy opuszczeniu lub rozlaczeniu, nigdy nie zapisywany |
| Klucz E2EE dla SFU | Szyfrowanie mediow rozmowy SFU (SFrame) | Szyfrogram parami przez przejsciowy relay, nigdy nie zapisywany |
| Udostepnianie ekranu | Przelaczenie rozmowy na ekran nadawcy | Tylko istniejacy relay SDP/ICE (media SFU przez LiveKit, szyfrowane SFrame na urzadzeniu); nic nowego nie zapisywane |
| Lista oddzwoniania | Oddzwanianie z panelu rozmowy | Wylacznie RAM klienta, kasowana przy wylogowaniu, nigdy nie opuszcza urzadzenia |
| Wskaznik aktywnego mowcy | Podswietlenie osoby mowiacej | Nic nowego: analiza po stronie klienta w mesh, poziomy LiveKit na SFU |
| Podmiana urzadzenia w trakcie | Zmiana mikrofonu lub kamery w trakcie rozmowy | Nic nowego: lokalna podmiana toru (przelaczenie urzadzenia LiveKit); zadny sygnal nie trafia do serwera |
| Rejestrowe wiersze urzadzen | Inwentarz wielu urzadzen i cofanie uprawnien | Wylacznie ustawiona przez klienta nazwa wyswietlana (do 64 znakow), losowy lub wyprowadzony z hasha id urzadzenia i klucze publiczne - zadnych kontaktow, zadnej tresci; `device:list` nigdy nie zwraca tokenow push, tylko flage `tokenSet` |
| Tokeny push | Kierowanie opcjonalnych pushy do urzadzenia | Jeden nieprzejrzysty token FCM na wiersz urzadzenia, nigdy logowany, nigdy zwracany przez zadne zdarzenie, kasowany w momencie cofniecia uprawnien wiersza; przelacznik domyslnie wylaczony |
| Sesje parowania | Laczenie drugiego urzadzenia | Tylko w pamieci: TTL 10 minut, jednorazowy 8-znakowy kod, limit zapytan per IP; restart serwera po prostu anuluje oczekujace pary |
| Blob synchronizacji kluczy | Przekazanie kluczy tozsamosci nowemu powiazanemu urzadzeniu | Nieprzejrzysty szyfrogram (do 264 KiB) przekazywany w ramach sesji parowania i kasowany razem z nia; serwer nigdy nie trzyma kluczy do jego otwarcia |

### Dostarczanie i tryb offline

Co sie dzieje, gdy wiadomosc przychodzi, gdy odbiorca jest offline:

| Scenariusz | Co sie dzieje |
| --- | --- |
| Wiadomosc prywatna, odbiorca offline | Szyfrogram trafia do kolejki (maks. 500 na odbiorce, TTL 30 dni) i jest kasowany w chwili dostarczenia |
| Wiadomosc prywatna, odbiorca online na kilku urzadzeniach | Dostarczana na zywo do kazdej polaczonej sesji; push trafia wylacznie na urzadzenia offline |
| Grupa trwala, czlonek offline | Przechowywana z historia pokoju i odtwarzana przy ponownym dolaczeniu; czlonek offline dostaje push |
| Grupa efemeryczna, czlonek offline | Nic nie jest kolejkowane i nic nie jest odtwarzane - czlonek po prostu pomija te wiadomosci |
| Wyciszona rozmowa | Brak pushu |
| Grupa tylko z wzmiankami | Brak pushu dla grup tylko z wzmiankami (serwer nie widzi wzmianek E2EE); wiadomosci prywatne zawsze pushuja, chyba ze sa wyciszone |
| Tresc pushu | Zawsze stala para "Scattered Keyhole" / "New message" - nigdy kto napisal ani co |
| Urzadzenie cofniete lub wygasle | Natychmiast wyrzucone; jego pushy i przyszle logowania sa odrzucane |

### Znane ograniczenia

- Wiadomosci grupowe w pokojach efemerycznych nie sa kolejkowane: czlonek
  offline je pomija (pokoje trwale odtwarzaja zapisany szyfrogram przy
  ponownym dolaczeniu).
- Nieaktualna tozsamosc goscia po rejestracji.
- Brak automatyzacji certyfikatow (wlacz wlasciwe TLS).
- Forward secrecy dotyczy tylko pokojow efemerycznych.
- Restart serwera kasuje stan w pamieci (obecnosc, timery DM, szyfrogramy
  zalacznikow); kolejkowane wiadomosci prywatne przetrwaja w SQLite w formie
  szyfrogramu.
- Czyszczenie metadanych obejmuje zdjecia, MP4/MOV, WebM i MP3. Wewnetrzne
  metadane dokumentow (PDF, Office, ZIP, ...) nie sa przepisywane - takie
  pliki sa wysylane dokladnie tak, jak je wybrales.
- Przepalanie po odczycie liczy sie od chwili pierwszego wyswietlenia
  wiadomosci przez odbiorce; wiadomosc, ktorej nikt nie otworzyl, wraca do
  limitu kolejki offline (500 wiadomosci na odbiorce, 30 dni).
- Czlonkostwo grup zyje tylko w pamieci serwera (jedyny wiersz per grupe w
  SQLite to sama regula samozniszczenia), wiec regula przetrwala restart
  potrafi sprzatac zapisane wiersze pokoju, ale nie rozesle `group:deleted`
  do czlonkow offline w chwili wygasania - tacy skasuja pokoj przy
  kolejnej synchronizacji.
- Wipe z panicznym PINem dotyczy tylko tego urzadzenia: nic nie zawiadamia
  Twoich pozostalych urzadzen, a konto na serwerze pozostaje nietkniete.
  Po prawdziwym logowaniu to urzadzenie dostaje nowa lokalna tozsamosc,
  wiec szyfrogram trzymany po stronie serwera (pokoje trwale) jest juz
  tutaj nieodczytywalny - wlasnie o to chodzi.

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
bun test          # 479 testow
bun run typecheck
```

### Frontend webowy
```bash
cd frontend
npm install
npm run typecheck
npx biome check .
npm test          # 249 testow
```

### Aplikacja Flutter
```bash
cd mobile
export PATH="$HOME/fvm/default/bin:$PATH"
flutter pub get
flutter analyze
flutter test      # 519 testow
```

## Stack technologiczny

- Backend: Bun, Socket.io, SQLite (bun:sqlite), Zod, Pino, LiveKit server SDK
- Frontend: Vite, React, TypeScript, Tailwind, Web Crypto API
- Mobile: Flutter (Dart), flutter_webrtc, livekit_client, shared_preferences

## Licencja

AGPL v3 - patrz [LICENSE](LICENSE).
