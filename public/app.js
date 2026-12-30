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

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.error('SW registration failed', e));
  }
  navigator.storage?.persist?.();

  renderConnection();
  render().then(() => TodoSync.sync().catch(() => {}));
})();
