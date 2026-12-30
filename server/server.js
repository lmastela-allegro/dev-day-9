const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_FILE = path.join(__dirname, 'data.json');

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

function loadTodos() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return {};
  }
}

let todos = loadTodos();

function saveTodos() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(todos, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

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

async function handleApi(req, res, pathname) {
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
    saveTodos();
    return sendJson(res, 200, todo);
  }

  if (req.method === 'DELETE') {
    if (todos[id]) {
      delete todos[id];
      saveTodos();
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
