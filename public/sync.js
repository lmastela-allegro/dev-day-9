// Sync logic shared by page and Service Worker. Requires db.js.
(function (global) {
  const channel = new BroadcastChannel('todos');
  let running = null;

  async function pushOutbox() {
    const entries = await TodoDB.getOutbox();
    for (const entry of entries) {
      const url = `/api/todos/${encodeURIComponent(entry.id)}`;
      const res =
        entry.op === 'put'
          ? await fetch(url, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(entry.payload),
            })
          : await fetch(url, { method: 'DELETE' });

      // 409 = server has newer version; 400 = invalid entry. Both are dropped to unblock the queue.
      if (res.ok || res.status === 409 || res.status === 400) {
        await TodoDB.removeOutboxEntry(entry.seq);
      } else {
        throw new Error(`Sync failed: ${res.status}`);
      }
    }
  }

  async function pull() {
    const res = await fetch('/api/todos', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Pull failed: ${res.status}`);
    await TodoDB.applyServerTodos(await res.json());
  }

  async function run() {
    try {
      await pushOutbox();
      await pull();
      return true;
    } finally {
      channel.postMessage({ type: 'synced' });
    }
  }

  // Throws when the server is unreachable (needed so Background Sync retries).
  function sync() {
    if (!running) running = run().finally(() => { running = null; });
    return running;
  }

  global.TodoSync = { sync };
})(self);
