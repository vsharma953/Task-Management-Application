// TaskFlow server: REST API + WebSocket live updates + static frontend
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const SESSION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// ---------- Database ----------
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'taskflow.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'medium',
    due_date TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const app = express();
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Sessions ----------
function getToken(req) {
  const match = /(?:^|;\s*)session=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return match ? match[1] : null;
}

function getUser(req) {
  const token = getToken(req);
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.name, u.email FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?
  `).get(token, Date.now()) || null;
}

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)')
    .run(token, userId, Date.now() + SESSION_MS);
  res.cookie('session', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_MS
  });
}

function requireAuth(req, res, next) {
  req.user = getUser(req);
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  next();
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// ---------- Auth routes ----------
app.post('/api/auth/register', (req, res) => {
  const name = text(req.body?.name);
  const email = text(req.body?.email).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!name || name.length > 60) return res.status(400).json({ error: 'Enter your name (max 60 characters).' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email.' });
  if (password.length < 8 || password.length > 72) return res.status(400).json({ error: 'Password must be 8 to 72 characters.' });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'That email is already registered.' });
  }

  const info = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)')
    .run(name, email, bcrypt.hashSync(password, 10));
  const id = Number(info.lastInsertRowid);
  startSession(res, id);
  res.status(201).json({ id, name, email });
});

app.post('/api/auth/login', (req, res) => {
  const email = text(req.body?.email).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Wrong email or password.' });
  }
  startSession(res, user.id);
  res.json({ id: user.id, name: user.name, email: user.email });
});

app.post('/api/auth/logout', (req, res) => {
  const token = getToken(req);
  if (token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    for (const ws of wss.clients) if (ws.token === token) ws.close(4001, 'Logged out');
  }
  res.clearCookie('session');
  res.status(204).end();
});

app.get('/api/auth/me', requireAuth, (req, res) => res.json(req.user));

// ---------- Task routes (every query is limited to the logged-in user) ----------
const STATUSES = ['todo', 'progress', 'done'];
const PRIORITIES = ['low', 'medium', 'high'];

function readTask(body = {}) {
  const task = {
    title: text(body.title),
    description: text(body.description),
    status: body.status || 'todo',
    priority: body.priority || 'medium',
    due_date: text(body.due_date)
  };
  if (!task.title || task.title.length > 120) return { error: 'Title is required (max 120 characters).' };
  if (task.description.length > 1000) return { error: 'Description is too long (max 1000 characters).' };
  if (!STATUSES.includes(task.status)) return { error: 'Invalid status.' };
  if (!PRIORITIES.includes(task.priority)) return { error: 'Invalid priority.' };
  if (task.due_date && !/^\d{4}-\d{2}-\d{2}$/.test(task.due_date)) return { error: 'Invalid due date.' };
  return { task };
}

const findTask = (id, userId) =>
  db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, userId);

app.get('/api/tasks', requireAuth, (req, res) => {
  res.json(db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY id DESC').all(req.user.id));
});

app.post('/api/tasks', requireAuth, (req, res) => {
  const { task, error } = readTask(req.body);
  if (error) return res.status(400).json({ error });
  const info = db.prepare(`
    INSERT INTO tasks (user_id, title, description, status, priority, due_date)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(req.user.id, task.title, task.description, task.status, task.priority, task.due_date);
  const created = findTask(Number(info.lastInsertRowid), req.user.id);
  broadcast(req.user.id);
  res.status(201).json(created);
});

app.put('/api/tasks/:id', requireAuth, (req, res) => {
  const current = findTask(Number(req.params.id), req.user.id);
  if (!current) return res.status(404).json({ error: 'Task not found.' });
  const { task, error } = readTask({ ...current, ...req.body });
  if (error) return res.status(400).json({ error });
  db.prepare(`
    UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, due_date = ?
    WHERE id = ? AND user_id = ?
  `).run(task.title, task.description, task.status, task.priority, task.due_date, current.id, req.user.id);
  broadcast(req.user.id);
  res.json(findTask(current.id, req.user.id));
});

app.delete('/api/tasks/:id', requireAuth, (req, res) => {
  const info = db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?')
    .run(Number(req.params.id), req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'Task not found.' });
  broadcast(req.user.id);
  res.status(204).end();
});

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error.' : 'Bad request.' });
});

// ---------- WebSocket: tell the user's open tabs that tasks changed ----------
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  verifyClient: ({ origin, req }) => {
    try {
      return new URL(origin).host === req.headers.host && Boolean(getUser(req));
    } catch {
      return false;
    }
  }
});

wss.on('connection', (ws, req) => {
  ws.userId = getUser(req).id;
  ws.token = getToken(req);
});

function broadcast(userId) {
  for (const ws of wss.clients) {
    if (ws.userId === userId && ws.readyState === ws.OPEN) ws.send('tasks-changed');
  }
}

server.listen(PORT, () => console.log(`TaskFlow running at http://localhost:${PORT}`));
