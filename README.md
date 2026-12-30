# Lista zadań offline

Aplikacja to-do działająca bez internetu: Service Worker (cache plików), IndexedDB (dane lokalne), synchronizacja z serwerem Node oraz powiadomienia o przekroczonym terminie.

## Uruchomienie

Wymagany Node.js 18+.

```bash
npm install
npm start
```

Otwórz http://localhost:3000.

Przy pierwszym starcie serwer generuje klucze VAPID do powiadomień push (`server/vapid.json`, poza repozytorium). Opcjonalnie ustaw `VAPID_SUBJECT` (np. `mailto:ty@domena.pl`) – Safari odrzuca adresy `localhost`.

## Uruchomienie na telefonie (tunel HTTPS)

Service Worker wymaga HTTPS (lub `localhost`), więc adres `http://192.168.x.x:3000` nie wystarczy. Najprościej użyć Cloudflare Quick Tunnel (bez konta):

```bash
sudo port install cloudflared   # jednorazowo (MacPorts)
npm start                       # terminal 1
npm run tunnel                  # terminal 2
```

Otwórz na telefonie adres `https://….trycloudflare.com` wypisany przez `cloudflared`.

Uwagi:
- Adres zmienia się przy każdym uruchomieniu tunelu – nowy adres to nowy cache, pusta IndexedDB (dane zsynchronizują się z serwera) i konieczność ponownego włączenia powiadomień. Nie wyłączaj tunelu w trakcie testów.
- Dopóki tunel działa, aplikacja jest publicznie dostępna bez logowania. Po testach zamknij tunel (Ctrl+C).
- Test offline na telefonie: włącz tryb samolotowy i odśwież stronę.

## Powiadomienia o przekroczonym terminie

Włącz je przyciskiem „Włącz powiadomienia”. Działają dwutorowo:

- **Aplikacja otwarta** (także offline) – co 5 s sprawdza terminy i pokazuje powiadomienie lokalnie.
- **Aplikacja zamknięta** – serwer co 5 s sprawdza terminy i wysyła Web Push.

Oba mechanizmy używają tego samego `tag` (id zadania), więc powiadomienie nie dubluje się. Zadania przeterminowane o ponad godzinę nie generują powiadomień (np. po długim wyłączeniu serwera).

Ograniczenia:
- Gdy telefon jest offline, a aplikacja zamknięta, powiadomienie przyjdzie dopiero po powrocie sieci (lub otwarciu aplikacji).
- Do wysyłki push serwer musi działać.
- iPhone: Web Push tylko dla aplikacji dodanej do ekranu głównego (iOS 16.4+).

## Architektura

- `server/server.js` – serwuje `public/` oraz API:
  - `GET /api/todos`, `PUT /api/todos/:id`, `DELETE /api/todos/:id` – dane w `server/data.json`, konflikty: wygrywa nowszy `updatedAt`,
  - `GET /api/push/key`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe` – subskrypcje w `server/subscriptions.json`,
  - harmonogram wysyłki Web Push (biblioteka `web-push`, MPL-2.0); wysłane powiadomienia w `server/notified.json`.
- `public/sw.js` – cache-first dla plików aplikacji, API zawsze z sieci, Background Sync (`sync-todos`), obsługa `push` i `notificationclick`.
- `public/db.js` – nakładka na IndexedDB: magazyny `todos`, `outbox` (kolejka zmian) i `notified` (pokazane powiadomienia).
- `public/sync.js` – wysyła kolejkę na serwer, potem pobiera i scala stan.
- `public/app.js` – UI; synchronizacja przy starcie, po zmianie, po powrocie online i co 30 s; lokalne powiadomienia i subskrypcja push.

## Test działania offline

1. `npm start`, otwórz aplikację, dodaj kilka zadań – pojawią się w `server/data.json`.
2. Zatrzymaj serwer (Ctrl+C) i odśwież stronę – aplikacja się ładuje.
3. Dodaj, odhacz i usuń zadania – licznik „Niezsynchronizowane” rośnie.
4. Uruchom serwer ponownie – w ciągu ~30 s (lub natychmiast w Chromium) kolejka się opróżni, a `data.json` będzie zawierać zmiany.

## Test powiadomień

1. Włącz powiadomienia i dodaj zadanie z terminem za 1–2 minuty.
2. Zamknij kartę/aplikację – po minięciu terminu przyjdzie powiadomienie push.
3. Powtórz przy otwartej aplikacji w trybie offline – powiadomienie pokaże się lokalnie.

Po zmianie plików w `public/` podnieś wersję `CACHE` w `public/sw.js`.
