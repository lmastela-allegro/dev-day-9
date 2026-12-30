# Lista zadań offline

Aplikacja to-do działająca bez internetu: Service Worker (cache plików), IndexedDB (dane lokalne) i synchronizacja z serwerem Node.

## Uruchomienie

Wymagany Node.js 18+ (bez zależności).

```bash
npm start
```

Otwórz http://localhost:3000.

## Architektura

- `server/server.js` – serwuje `public/` oraz API (`GET /api/todos`, `PUT /api/todos/:id`, `DELETE /api/todos/:id`), dane w `server/data.json`. Konflikty: wygrywa nowszy `updatedAt`.
- `public/sw.js` – cache-first dla plików aplikacji, API zawsze z sieci, obsługa Background Sync (`sync-todos`).
- `public/db.js` – nakładka na IndexedDB: magazyny `todos` i `outbox` (kolejka zmian).
- `public/sync.js` – wysyła kolejkę na serwer, potem pobiera i scala stan.
- `public/app.js` – UI; synchronizacja przy starcie, po zmianie, po powrocie online i co 30 s.

## Test działania offline

1. `npm start`, otwórz aplikację, dodaj kilka zadań – pojawią się w `server/data.json`.
2. Zatrzymaj serwer (Ctrl+C) i odśwież stronę – aplikacja się ładuje.
3. Dodaj, odhacz i usuń zadania – licznik „Niezsynchronizowane” rośnie.
4. Uruchom serwer ponownie – w ciągu ~30 s (lub natychmiast w Chromium) kolejka się opróżni, a `data.json` będzie zawierać zmiany.

Po zmianie plików w `public/` podnieś wersję `CACHE` w `public/sw.js`.
