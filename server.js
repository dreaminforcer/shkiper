'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT || 10000);
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const ALLOW_SIGNUP = String(process.env.ALLOW_SIGNUP || 'false').toLowerCase() === 'true';

if (!DATABASE_URL) {
  console.error('Missing DATABASE_URL');
  process.exit(1);
}
if (!JWT_SECRET) {
  console.error('Missing JWT_SECRET');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('sslmode=disable') ? false : { rejectUnauthorized: false }
});

const app = express();
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: false // we use CDN scripts in the frontend
}));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// --- helpers
function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}
function nowIso() {
  return new Date().toISOString();
}
function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/'
  };
}
function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}
function getUserFromReq(req) {
  const token = req.cookies?.auth_token;
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    return { id: payload.sub, email: payload.email };
  } catch {
    return null;
  }
}
function requireAuth(req, res, next) {
  const user = getUserFromReq(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.user = user;
  next();
}

async function writeAudit(client, { userId, entityType, entityId, action, prev, next, meta }) {
  await client.query(
    `INSERT INTO audit_log (user_id, entity_type, entity_id, action, prev, next, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [userId, entityType, entityId || null, action, prev ? JSON.stringify(prev) : null, next ? JSON.stringify(next) : null, JSON.stringify(meta || {})]
  );
}

// --- auth routes
app.post('/api/auth/register', async (req, res) => {
  try {
    if (!ALLOW_SIGNUP) return res.status(403).json({ error: 'signup_disabled' });

    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');

    if (!email || !email.includes('@')) return res.status(400).json({ error: 'invalid_email' });
    if (password.length < 8) return res.status(400).json({ error: 'password_too_short' });

    const passwordHash = await bcrypt.hash(password, 10);

    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id, email, created_at`,
      [email, passwordHash]
    );

    const user = rows[0];
    const token = signToken(user);
    res.cookie('auth_token', token, cookieOptions());
    res.json({ user: { id: user.id, email: user.email } });
  } catch (e) {
    if (String(e?.message || '').includes('duplicate key')) {
      return res.status(409).json({ error: 'email_already_exists' });
    }
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');

    if (!email || !password) return res.status(400).json({ error: 'missing_credentials' });

    const { rows } = await pool.query(`SELECT id, email, password_hash FROM users WHERE email=$1`, [email]);
    if (!rows.length) return res.status(401).json({ error: 'invalid_credentials' });

    const user = rows[0];
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'invalid_credentials' });

    const token = signToken(user);
    res.cookie('auth_token', token, cookieOptions());
    res.json({ user: { id: user.id, email: user.email } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('auth_token', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = getUserFromReq(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  res.json({ user });
});

// --- entries
app.get('/api/entries', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, date, description, value, created_at, updated_at
     FROM entries
     WHERE user_id=$1
     ORDER BY date DESC`,
    [req.user.id]
  );
  res.json({ entries: rows });
});

app.post('/api/entries', requireAuth, async (req, res) => {
  const date = req.body?.date;
  const description = String(req.body?.description || '').trim();
  const value = Number(req.body?.value);

  if (!date) return res.status(400).json({ error: 'missing_date' });
  if (!description) return res.status(400).json({ error: 'missing_description' });
  if (!Number.isFinite(value)) return res.status(400).json({ error: 'invalid_value' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO entries (user_id, date, description, value, created_at, updated_at)
       VALUES ($1,$2,$3,$4, now(), now())
       RETURNING id, date, description, value, created_at, updated_at`,
      [req.user.id, new Date(date).toISOString(), description, value]
    );
    const entry = rows[0];

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'entry',
      entityId: entry.id,
      action: 'create_entry',
      prev: null,
      next: entry,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ entry });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.put('/api/entries/:id', requireAuth, async (req, res) => {
  const entryId = req.params.id;
  const date = req.body?.date;
  const description = String(req.body?.description || '').trim();
  const value = Number(req.body?.value);

  if (!date) return res.status(400).json({ error: 'missing_date' });
  if (!description) return res.status(400).json({ error: 'missing_description' });
  if (!Number.isFinite(value)) return res.status(400).json({ error: 'invalid_value' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const prevRes = await client.query(
      `SELECT id, date, description, value, created_at, updated_at
       FROM entries WHERE id=$1 AND user_id=$2`,
      [entryId, req.user.id]
    );
    if (!prevRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    const prev = prevRes.rows[0];

    const { rows } = await client.query(
      `UPDATE entries
       SET date=$1, description=$2, value=$3, updated_at=now()
       WHERE id=$4 AND user_id=$5
       RETURNING id, date, description, value, created_at, updated_at`,
      [new Date(date).toISOString(), description, value, entryId, req.user.id]
    );
    const next = rows[0];

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'entry',
      entityId: entryId,
      action: 'edit_entry',
      prev,
      next,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ entry: next });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.delete('/api/entries/:id', requireAuth, async (req, res) => {
  const entryId = req.params.id;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const prevRes = await client.query(
      `SELECT id, date, description, value, created_at, updated_at
       FROM entries WHERE id=$1 AND user_id=$2`,
      [entryId, req.user.id]
    );
    if (!prevRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    const prev = prevRes.rows[0];

    await client.query(`DELETE FROM entries WHERE id=$1 AND user_id=$2`, [entryId, req.user.id]);

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'entry',
      entityId: entryId,
      action: 'delete_entry',
      prev,
      next: null,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.delete('/api/entries', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`DELETE FROM entries WHERE user_id=$1`, [req.user.id]);

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'entry',
      entityId: null,
      action: 'clear_entries',
      prev: null,
      next: null,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.post('/api/entries/bulk', requireAuth, async (req, res) => {
  const items = Array.isArray(req.body?.entries) ? req.body.entries : [];
  if (!items.length) return res.json({ inserted: 0 });

  const normalized = [];
  for (const it of items) {
    const date = it?.date;
    const description = String(it?.description || '').trim();
    const value = Number(it?.value);
    if (!date || !description || !Number.isFinite(value)) continue;
    normalized.push({ date: new Date(date).toISOString(), description, value });
  }
  if (!normalized.length) return res.json({ inserted: 0 });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Build a single INSERT
    const valuesSql = normalized.map((_, i) => `($1, $${i*3+2}, $${i*3+3}, $${i*3+4}, now(), now())`).join(',');
    const params = [req.user.id];
    for (const it of normalized) params.push(it.date, it.description, it.value);

    await client.query(
      `INSERT INTO entries (user_id, date, description, value, created_at, updated_at)
       VALUES ${valuesSql}`,
      params
    );

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'entry',
      entityId: null,
      action: 'bulk_import_entries',
      prev: null,
      next: { inserted: normalized.length },
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ inserted: normalized.length });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// --- tasks
app.get('/api/tasks', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, title, planned_value, due_date, status, action_entry_id, created_at, updated_at
     FROM tasks
     WHERE user_id=$1
     ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json({ tasks: rows });
});

app.post('/api/tasks', requireAuth, async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const plannedValue = Number(req.body?.planned_value || 0);
  const dueDate = req.body?.due_date ? String(req.body.due_date) : null;

  if (!title) return res.status(400).json({ error: 'missing_title' });
  if (!Number.isFinite(plannedValue)) return res.status(400).json({ error: 'invalid_planned_value' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      `INSERT INTO tasks (user_id, title, planned_value, due_date, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,'todo', now(), now())
       RETURNING id, title, planned_value, due_date, status, action_entry_id, created_at, updated_at`,
      [req.user.id, title, plannedValue, dueDate]
    );
    const task = rows[0];

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'task',
      entityId: task.id,
      action: 'create_task',
      prev: null,
      next: task,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ task });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.delete('/api/tasks/:id', requireAuth, async (req, res) => {
  const taskId = req.params.id;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const prevRes = await client.query(
      `SELECT id, title, planned_value, due_date, status, action_entry_id, created_at, updated_at
       FROM tasks WHERE id=$1 AND user_id=$2`,
      [taskId, req.user.id]
    );
    if (!prevRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    const prev = prevRes.rows[0];

    await client.query(`DELETE FROM tasks WHERE id=$1 AND user_id=$2`, [taskId, req.user.id]);

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'task',
      entityId: taskId,
      action: 'delete_task',
      prev,
      next: null,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.delete('/api/tasks', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM tasks WHERE user_id=$1`, [req.user.id]);

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'task',
      entityId: null,
      action: 'clear_tasks',
      prev: null,
      next: null,
      meta: { ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

app.post('/api/tasks/:id/mark_done', requireAuth, async (req, res) => {
  const taskId = req.params.id;
  const performedDate = req.body?.performed_date ? String(req.body.performed_date) : nowIso();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const taskRes = await client.query(
      `SELECT id, title, planned_value, due_date, status, action_entry_id, created_at, updated_at
       FROM tasks WHERE id=$1 AND user_id=$2`,
      [taskId, req.user.id]
    );
    if (!taskRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    const task = taskRes.rows[0];
    if (task.status === 'done') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'already_done' });
    }

    // Create entry
    const entryRes = await client.query(
      `INSERT INTO entries (user_id, date, description, value, created_at, updated_at)
       VALUES ($1,$2,$3,$4, now(), now())
       RETURNING id, date, description, value, created_at, updated_at`,
      [req.user.id, new Date(performedDate).toISOString(), 'Task: ' + task.title, Number(task.planned_value || 0)]
    );
    const entry = entryRes.rows[0];

    // Update task
    const prevTask = { ...task };
    const taskUpdRes = await client.query(
      `UPDATE tasks
       SET status='done', action_entry_id=$1, updated_at=now()
       WHERE id=$2 AND user_id=$3
       RETURNING id, title, planned_value, due_date, status, action_entry_id, created_at, updated_at`,
      [entry.id, taskId, req.user.id]
    );
    const taskNext = taskUpdRes.rows[0];

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'entry',
      entityId: entry.id,
      action: 'task_mark_done_create_entry',
      prev: null,
      next: entry,
      meta: { task_id: taskId, ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await writeAudit(client, {
      userId: req.user.id,
      entityType: 'task',
      entityId: taskId,
      action: 'task_mark_done',
      prev: prevTask,
      next: taskNext,
      meta: { task_id: taskId, action_entry_id: entry.id, ip: req.ip, ua: req.get('user-agent') || '' }
    });

    await client.query('COMMIT');
    res.json({ task: taskNext, entry });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// --- audit
app.get('/api/audit', requireAuth, async (req, res) => {
  const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 12)));
  const offset = Math.max(0, Number(req.query.offset || 0));
  const { rows } = await pool.query(
    `SELECT id, entity_type, entity_id, action, prev, next, meta, created_at
     FROM audit_log
     WHERE user_id=$1
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
    [req.user.id, limit, offset]
  );
  res.json({ audit: rows });
});

// Serve static UI
app.use(express.static(path.join(__dirname, 'public')));

// Healthcheck
app.get('/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`SKIPER listening on :${PORT}`);
});
