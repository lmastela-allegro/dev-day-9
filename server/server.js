const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_FILE = path.join(__dirname, 'data.json');
const SUBSCRIPTIONS_FILE = path.join(__dirname, 'subscriptions.json');
const NOTIFIED_FILE = path.join(__dirname, 'notified.json');
const VAPID_FILE = path.join(__dirname, 'vapid.json');
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';

const OVERDUE_CHECK_INTERVAL_MS = 5000;
// Tasks overdue for longer than this are not notified (avoids a burst of stale notifications).
const NOTIFY_WINDOW_MS = 60 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJson(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

const todos = loadJson(DATA_FILE, {});
// endpoint -> PushSubscription
const subscriptions = loadJson(SUBSCRIPTIONS_FILE, {});
// todo id -> dueAt for which a notification was already sent
const notified = loadJson(NOTIFIED_FILE, {});

let vapid = loadJson(VAPID_FILE, null);
let webpush;

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function isValidTodo(t) {
  return (
    t &&
    typeof t.id === 'string' &&
    typeof t.text === 'string' &&
    t.text.trim().length > 0 &&
    typeof t.dueAt === 'string' &&
    !Number.isNaN(Date.parse(t.dueAt)) &&
    typeof t.done === 'boolean' &&
    typeof t.updatedAt === 'string'
  );
}

function isValidSubscription(s) {
  return (
    s &&
    typeof s.endpoint === 'string' &&
    /^https:\/\//.test(s.endpoint) &&
    s.keys &&
    typeof s.keys.p256dh === 'string' &&
    typeof s.keys.auth === 'string'
  );
}

async function handlePushApi(req, res, pathname) {
  if (pathname === '/api/push/key' && req.method === 'GET') {
    return sendJson(res, 200, { publicKey: vapid.publicKey });
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

  let body;
  try {
    body = await readBody(req);
  } catch {
    return sendJson(res, 400, { error: 'Invalid JSON' });
  }

  if (pathname === '/api/push/subscribe') {
    if (!isValidSubscription(body)) return sendJson(res, 400, { error: 'Invalid subscription' });
    subscriptions[body.endpoint] = { endpoint: body.endpoint, keys: body.keys };
    saveJson(SUBSCRIPTIONS_FILE, subscriptions);
    return sendJson(res, 201, { ok: true });
  }

  if (pathname === '/api/push/unsubscribe') {
    if (subscriptions[body.endpoint]) {
      delete subscriptions[body.endpoint];
      saveJson(SUBSCRIPTIONS_FILE, subscriptions);
    }
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

async function handleApi(req, res, pathname) {
  if (pathname.startsWith('/api/push/')) return handlePushApi(req, res, pathname);

  if (pathname === '/api/todos' && req.method === 'GET') {
    return sendJson(res, 200, Object.values(todos));
  }

  const match = pathname.match(/^\/api\/todos\/([\w-]+)$/);
  if (!match) return sendJson(res, 404, { error: 'Not found' });
  const id = match[1];

  if (req.method === 'PUT') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON' });
    }
    const todo = {
      id,
      text: String(body.text ?? '').trim(),
      dueAt: body.dueAt,
      done: body.done,
      createdAt: body.createdAt,
      updatedAt: body.updatedAt,
    };
    if (!isValidTodo(todo)) return sendJson(res, 400, { error: 'Invalid todo' });

    const existing = todos[id];
    if (existing && Date.parse(existing.updatedAt) > Date.parse(todo.updatedAt)) {
      return sendJson(res, 409, existing);
    }
    todos[id] = todo;
    saveJson(DATA_FILE, todos);
    return sendJson(res, 200, todo);
  }

  if (req.method === 'DELETE') {
    if (todos[id]) {
      delete todos[id];
      saveJson(DATA_FILE, todos);
    }
    if (notified[id]) {
      delete notified[id];
      saveJson(NOTIFIED_FILE, notified);
    }
    res.writeHead(204);
    return res.end();
  }

  return sendJson(res, 405, { error: 'Method not allowed' });
}

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

async function sendToAll(payload) {
  const body = JSON.stringify(payload);
  const options = {
    TTL: 24 * 60 * 60,
    urgency: 'high',
    topic: payload.id.replace(/[^\w-]/g, '').slice(0, 32),
    vapidDetails: { subject: VAPID_SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
  };
  let removed = false;
  await Promise.all(
    Object.values(subscriptions).map(async (sub) => {
      try {
        await webpush.sendNotification(sub, body, options);
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) {
          delete subscriptions[sub.endpoint];
          removed = true;
        } else {
          console.error('Push failed:', e.statusCode || '', e.body || e.message);
        }
      }
    })
  );
  if (removed) saveJson(SUBSCRIPTIONS_FILE, subscriptions);
}

let checking = false;

async function checkOverdue() {
  if (checking) return;
  checking = true;
  try {
    const now = Date.now();
    let changed = false;
    for (const todo of Object.values(todos)) {
      const due = Date.parse(todo.dueAt);
      if (todo.done || due > now || notified[todo.id] === todo.dueAt) continue;
      notified[todo.id] = todo.dueAt;
      changed = true;
      if (now - due <= NOTIFY_WINDOW_MS) {
        console.log(`Powiadomienie: "${todo.text}"`);
        await sendToAll({ type: 'overdue', id: todo.id, text: todo.text, dueAt: todo.dueAt });
      }
    }
    if (changed) saveJson(NOTIFIED_FILE, notified);
  } catch (e) {
    console.error('Overdue check failed:', e);
  } finally {
    checking = false;
  }
}

async function main() {
  webpush = await import('web-push');
  if (!vapid) {
    vapid = webpush.generateVAPIDKeys();
    saveJson(VAPID_FILE, vapid);
    console.log('Wygenerowano klucze VAPID (server/vapid.json)');
  }

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, `http://${req.headers.host}`);
    console.log(`${req.method} ${pathname}`);
    if (pathname.startsWith('/api/')) {
      handleApi(req, res, pathname).catch((e) => {
        console.error(e);
        sendJson(res, 500, { error: 'Internal error' });
      });
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
    } else {
      res.writeHead(405);
      res.end();
    }
  });

  server.listen(PORT, () => {
    console.log(`Serwer działa: http://localhost:${PORT}`);
  });

  setInterval(checkOverdue, OVERDUE_CHECK_INTERVAL_MS);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
