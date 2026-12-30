// Minimal Promise wrapper over IndexedDB. Classic script: shared by page and Service Worker.
(function (global) {
  const DB_NAME = 'todo-db';
  const DB_VERSION = 2;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = request.result;
        if (event.oldVersion < 1) {
          const todos = db.createObjectStore('todos', { keyPath: 'id' });
          todos.createIndex('dueAt', 'dueAt');
          db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
        }
        if (event.oldVersion < 2) {
          // todo id -> dueAt for which a notification was already shown
          db.createObjectStore('notified', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error);
      };
      request.onblocked = () => console.warn('IndexedDB: upgrade blocked by another tab');
    });
    return dbPromise;
  }

  function req(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // Runs fn inside a transaction; resolves with fn's result after the transaction commits.
  // fn must only await IndexedDB requests, otherwise the transaction auto-commits.
  async function tx(storeNames, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeNames, mode);
      let result;
      Promise.resolve(fn(t)).then(
        (value) => { result = value; },
        (error) => { try { t.abort(); } catch {} reject(error); }
      );
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  const TodoDB = {
    getAllTodos() {
      return tx(['todos'], 'readonly', (t) => req(t.objectStore('todos').index('dueAt').getAll()));
    },

    // Saves todo locally and enqueues it for sync in a single transaction.
    saveTodo(todo) {
      return tx(['todos', 'outbox'], 'readwrite', (t) => {
        t.objectStore('todos').put(todo);
        t.objectStore('outbox').add({ op: 'put', id: todo.id, payload: todo });
      });
    },

    deleteTodo(id) {
      return tx(['todos', 'outbox', 'notified'], 'readwrite', (t) => {
        t.objectStore('todos').delete(id);
        t.objectStore('notified').delete(id);
        t.objectStore('outbox').add({ op: 'delete', id });
      });
    },

    getOutbox() {
      return tx(['outbox'], 'readonly', (t) => req(t.objectStore('outbox').getAll()));
    },

    countOutbox() {
      return tx(['outbox'], 'readonly', (t) => req(t.objectStore('outbox').count()));
    },

    removeOutboxEntry(seq) {
      return tx(['outbox'], 'readwrite', (t) => {
        t.objectStore('outbox').delete(seq);
      });
    },

    async getNotified() {
      const entries = await tx(['notified'], 'readonly', (t) => req(t.objectStore('notified').getAll()));
      return new Map(entries.map((e) => [e.id, e.dueAt]));
    },

    markNotified(id, dueAt) {
      return tx(['notified'], 'readwrite', (t) => {
        t.objectStore('notified').put({ id, dueAt });
      });
    },

    // Merges server state into local store. Todos with pending local changes are left untouched.
    applyServerTodos(serverTodos) {
      return tx(['todos', 'outbox'], 'readwrite', async (t) => {
        const store = t.objectStore('todos');
        const [pending, local] = await Promise.all([
          req(t.objectStore('outbox').getAll()),
          req(store.getAll()),
        ]);
        const pendingIds = new Set(pending.map((e) => e.id));
        const localById = new Map(local.map((x) => [x.id, x]));
        const serverIds = new Set();

        for (const s of serverTodos) {
          serverIds.add(s.id);
          if (pendingIds.has(s.id)) continue;
          const l = localById.get(s.id);
          if (!l || Date.parse(s.updatedAt) >= Date.parse(l.updatedAt)) store.put(s);
        }
        for (const l of local) {
          if (!serverIds.has(l.id) && !pendingIds.has(l.id)) store.delete(l.id);
        }
      });
    },
  };

  global.TodoDB = TodoDB;
})(self);
