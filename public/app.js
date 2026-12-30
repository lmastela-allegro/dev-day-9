(function () {
  const form = document.getElementById('todo-form');
  const textInput = document.getElementById('todo-text');
  const dueInput = document.getElementById('todo-due');
  const list = document.getElementById('todo-list');
  const empty = document.getElementById('empty');
  const connectionEl = document.getElementById('connection');
  const pendingEl = document.getElementById('pending');

  const dateFormat = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });

  async function render() {
    const [todos, pending] = await Promise.all([TodoDB.getAllTodos(), TodoDB.countOutbox()]);
    const now = Date.now();

    list.replaceChildren(
      ...todos.map((todo) => {
        const li = document.createElement('li');
        li.classList.toggle('done', todo.done);
        li.classList.toggle('overdue', !todo.done && Date.parse(todo.dueAt) < now);

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = todo.done;
        checkbox.title = 'Oznacz jako wykonane';
        checkbox.addEventListener('change', () => toggleTodo(todo, checkbox.checked));

        const content = document.createElement('div');
        content.className = 'content';
        const text = document.createElement('div');
        text.className = 'text';
        text.textContent = todo.text;
        const due = document.createElement('div');
        due.className = 'due';
        due.textContent = 'Termin: ' + dateFormat.format(new Date(todo.dueAt));
        content.append(text, due);

        const del = document.createElement('button');
        del.className = 'delete';
        del.type = 'button';
        del.textContent = 'Usuń';
        del.addEventListener('click', () => removeTodo(todo.id));

        li.append(checkbox, content, del);
        return li;
      })
    );

    empty.hidden = todos.length > 0;
    pendingEl.textContent = pending > 0 ? `Niezsynchronizowane: ${pending}` : '';
  }

  function renderConnection() {
    const online = navigator.onLine;
    connectionEl.textContent = online ? 'Online' : 'Offline';
    connectionEl.className = online ? 'online' : 'offline';
  }

  async function requestSync() {
    try {
      const reg = await navigator.serviceWorker?.ready;
      if (reg && 'sync' in reg) await reg.sync.register('sync-todos');
    } catch {
      // Background Sync unavailable – fallback below handles it.
    }
    if (navigator.onLine) {
      TodoSync.sync().catch(() => {});
    }
  }

  async function addTodo(text, dueAt) {
    const now = new Date().toISOString();
    await TodoDB.saveTodo({
      id: crypto.randomUUID(),
      text,
      dueAt,
      done: false,
      createdAt: now,
      updatedAt: now,
    });
    await render();
    requestSync();
  }

  async function toggleTodo(todo, done) {
    await TodoDB.saveTodo({ ...todo, done, updatedAt: new Date().toISOString() });
    await render();
    requestSync();
  }

  async function removeTodo(id) {
    await TodoDB.deleteTodo(id);
    await render();
    requestSync();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = textInput.value.trim();
    if (!text || !dueInput.value) return;
    await addTodo(text, new Date(dueInput.value).toISOString());
    form.reset();
    textInput.focus();
  });

  window.addEventListener('online', () => {
    renderConnection();
    requestSync();
  });
  window.addEventListener('offline', renderConnection);

  // Re-render after syncs triggered from this tab, other tabs or the Service Worker.
  new BroadcastChannel('todos').addEventListener('message', render);
  TodoSync.sync = ((orig) => () => orig().finally(render))(TodoSync.sync);

  // Fallback for browsers without Background Sync (Firefox, Safari).
  setInterval(() => {
    if (navigator.onLine) TodoSync.sync().catch(() => {});
  }, 30000);

  // Refresh overdue highlighting.
  setInterval(render, 60000);

  // --- Notifications ---------------------------------------------------------

  const notifyBtn = document.getElementById('notify-btn');
  const NOTIFY_WINDOW_MS = 60 * 60 * 1000; // same as server: skip stale overdue tasks
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  function renderNotifyButton() {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
    notifyBtn.hidden = false;
    const permission = Notification.permission;
    notifyBtn.disabled = permission !== 'default';
    notifyBtn.textContent =
      permission === 'granted' ? 'Powiadomienia włączone'
        : permission === 'denied' ? 'Powiadomienia zablokowane'
        : 'Włącz powiadomienia';
  }

  function urlBase64ToUint8Array(base64) {
    const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  }

  // Ensures a push subscription exists and is registered on the server. Silently retried later when offline.
  async function ensurePushSubscription() {
    if (!pushSupported || Notification.permission !== 'granted') return;
    try {
      const reg = await navigator.serviceWorker.ready;
      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        const res = await fetch('/api/push/key', { cache: 'no-store' });
        const { publicKey } = await res.json();
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription),
      });
    } catch (e) {
      console.warn('Push subscription not registered (will retry):', e);
    }
  }

  // Local notifications while the app is open (also works offline).
  async function checkOverdueLocal() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.ready;
    const [todos, notified] = await Promise.all([TodoDB.getAllTodos(), TodoDB.getNotified()]);
    const now = Date.now();
    let anyNew = false;

    for (const todo of todos) {
      const due = Date.parse(todo.dueAt);
      if (todo.done || due > now || notified.get(todo.id) === todo.dueAt) continue;
      await TodoDB.markNotified(todo.id, todo.dueAt);
      anyNew = true;
      if (now - due <= NOTIFY_WINDOW_MS) {
        // Same tag as server push, so a later push replaces this notification instead of duplicating it.
        await reg.showNotification('Minął termin zadania', {
          body: todo.text,
          tag: todo.id,
          data: { url: '/' },
        });
      }
    }
    if (anyNew) render();
  }

  notifyBtn.addEventListener('click', async () => {
    await Notification.requestPermission();
    renderNotifyButton();
    await ensurePushSubscription();
    checkOverdueLocal();
  });

  setInterval(() => checkOverdueLocal().catch(console.error), 5000);
  window.addEventListener('online', ensurePushSubscription);

  // ---------------------------------------------------------------------------

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.error('SW registration failed', e));
  }
  navigator.storage?.persist?.();

  renderConnection();
  renderNotifyButton();
  ensurePushSubscription();
  render().then(() => TodoSync.sync().catch(() => {}));
})();
