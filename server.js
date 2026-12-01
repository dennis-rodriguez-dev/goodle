'use strict';

/**
 * goodle (dynamic) - a timed trivia quiz with accounts, subjects and an admin editor.
 *
 * Data lives in PostgreSQL (built for Amazon RDS). Set DATABASE_URL to connect:
 *   DATABASE_URL=postgres://user:password@host:5432/dbname
 * Optional:
 *   DATABASE_SSL=1             encrypt the connection (RDS requires this by default)
 *   DATABASE_SSL_CA=/path.pem  also verify the server certificate (RDS global-bundle.pem)
 *   PORT, HOST, COOKIE_SECURE=1 (set when served over HTTPS)
 *
 * Needs Node >= 20 and the `pg` package (npm install).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { Pool, types } = require('pg');
const { SEED_QUESTIONS, SEED_VERSION } = require('./seed');

// Return BIGINT / COUNT(*) values as JS numbers instead of strings (our values are small).
types.setTypeParser(20, (v) => Number(v));

const scrypt = promisify(crypto.scrypt);

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1'; // set to 1 when served over HTTPS
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const POINTS_PER_CORRECT = 10;
const LATE_GRACE_MS = 15 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isoDate = (v) => new Date(v).toISOString();

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  const expected = Buffer.from(hashHex || '', 'hex');
  if (!saltHex || expected.length === 0) return false;
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// TLS settings for the database connection.
function buildSsl(env) {
  const mode = String(env.DATABASE_SSL || '').toLowerCase();
  if (!mode || mode === '0' || mode === 'false' || mode === 'disable') return false;
  if (env.DATABASE_SSL_CA) return { ca: fs.readFileSync(env.DATABASE_SSL_CA, 'utf8'), rejectUnauthorized: true };
  return { rejectUnauthorized: false }; // encrypted, but the certificate is not verified
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL,
    pass_hash TEXT NOT NULL,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS questions (
    id SERIAL PRIMARY KEY,
    text TEXT NOT NULL,
    options JSONB NOT NULL,
    answer INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS questions_category_idx ON questions (category);

  CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    scoring BOOLEAN NOT NULL DEFAULT TRUE,
    dark_mode BOOLEAN NOT NULL DEFAULT FALSE,
    seconds_per_question INTEGER NOT NULL DEFAULT 20,
    num_questions INTEGER NOT NULL DEFAULT 10
  );

  CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    question_ids JSONB NOT NULL,
    seconds_per_question INTEGER NOT NULL,
    scoring BOOLEAN NOT NULL,
    started_at BIGINT NOT NULL,
    submitted BOOLEAN NOT NULL DEFAULT FALSE,
    subject TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS results (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    correct INTEGER NOT NULL,
    total INTEGER NOT NULL,
    points INTEGER NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS results_user_idx ON results (user_id, id DESC);

  CREATE TABLE IF NOT EXISTS feedback (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

async function createApp({ databaseUrl = process.env.DATABASE_URL, schema, ssl } = {}) {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Example: postgres://user:password@host:5432/dbname');
  }
  if (schema !== undefined && !/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Invalid schema name');

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: ssl === undefined ? buildSsl(process.env) : ssl,
    max: 10,
    ...(schema ? { options: `-c search_path=${schema}` } : {}), // used by the tests for isolation
  });
  pool.on('error', (err) => console.error('Unexpected database error:', err.message));

  const query = (text, params) => pool.query(text, params);

  // Run fn(client) inside a transaction.
  async function tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* the original error matters more */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // ---- schema + starter questions ------------------------------------------
  try {
    await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(1)::text AS locked'); // serialise concurrent starts
      await c.query(SCHEMA_SQL);
    });

    // Seed or upgrade the starter questions once per SEED_VERSION. The `category` column is
    // the question's subject. Existing questions are matched by text and moved to their
    // subject; missing ones are inserted; nothing is deleted.
    await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(2)::text AS locked');
      const cur = await c.query("SELECT value FROM meta WHERE key = 'seed_version'");
      if (Number(cur.rows[0] ? cur.rows[0].value : 0) >= SEED_VERSION) return;
      for (const [text, options, answer, subject] of SEED_QUESTIONS) {
        const existing = await c.query('SELECT id FROM questions WHERE text = $1 LIMIT 1', [text]);
        if (existing.rows.length > 0) {
          await c.query('UPDATE questions SET category = $1 WHERE id = $2', [subject, existing.rows[0].id]);
        } else {
          await c.query('INSERT INTO questions (text, options, answer, category) VALUES ($1, $2::jsonb, $3, $4)', [
            text,
            JSON.stringify(options),
            answer,
            subject,
          ]);
        }
      }
      await c.query(
        "INSERT INTO meta (key, value) VALUES ('seed_version', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        [String(SEED_VERSION)]
      );
    });
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }

  async function cleanup() {
    try {
      await query('DELETE FROM sessions WHERE expires_at < $1', [Date.now()]);
      await query('DELETE FROM attempts WHERE started_at < $1', [Date.now() - 24 * 60 * 60 * 1000]);
    } catch (err) {
      console.error('Cleanup failed:', err.message);
    }
  }
  await cleanup();
  const cleanupTimer = setInterval(cleanup, 60 * 60 * 1000);
  cleanupTimer.unref();

  // ---- login throttling (in memory) ---------------------------------------
  const failures = new Map(); // key -> { count, resetAt }
  const MAX_FAILURES = 8;
  const FAILURE_WINDOW_MS = 10 * 60 * 1000;
  function throttled(key) {
    const f = failures.get(key);
    if (!f) return false;
    if (f.resetAt < Date.now()) {
      failures.delete(key);
      return false;
    }
    return f.count >= MAX_FAILURES;
  }
  function recordFailure(key) {
    const f = failures.get(key);
    if (!f || f.resetAt < Date.now()) failures.set(key, { count: 1, resetAt: Date.now() + FAILURE_WINDOW_MS });
    else f.count += 1;
  }

  // ---- helpers ------------------------------------------------------------
  function send(res, status, body, extraHeaders = {}) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(payload);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const type = String(req.headers['content-type'] || '');
      if (!type.toLowerCase().startsWith('application/json')) {
        reject(new HttpError(415, 'Content-Type must be application/json'));
        req.resume();
        return;
      }
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new HttpError(413, 'Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try {
          const parsed = JSON.parse(raw);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return reject(new HttpError(400, 'JSON body must be an object'));
          }
          resolve(parsed);
        } catch {
          reject(new HttpError(400, 'Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  function setSessionCookie(token, maxAgeSeconds) {
    return `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${COOKIE_SECURE ? '; Secure' : ''}`;
  }

  async function createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
      sha256(token),
      userId,
      Date.now() + SESSION_MS,
    ]);
    return setSessionCookie(token, Math.floor(SESSION_MS / 1000));
  }

  async function currentUser(req) {
    const token = parseCookies(req).sid;
    if (!token) return null;
    const tokenHash = sha256(token);
    const { rows } = await query(
      `SELECT u.id, u.username, u.is_admin, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [tokenHash]
    );
    const row = rows[0];
    if (!row || Number(row.expires_at) < Date.now()) return null;
    return { id: Number(row.id), username: row.username, isAdmin: !!row.is_admin, tokenHash };
  }

  async function requireUser(req) {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'Please log in');
    return user;
  }

  async function requireAdmin(req) {
    const user = await requireUser(req);
    if (!user.isAdmin) throw new HttpError(403, 'Admin access required');
    return user;
  }

  const publicUser = (u) => ({ id: u.id, username: u.username, isAdmin: u.isAdmin });

  async function getSettings(userId) {
    const { rows } = await query(
      'SELECT scoring, dark_mode, seconds_per_question, num_questions FROM settings WHERE user_id = $1',
      [userId]
    );
    const r = rows[0];
    if (!r) {
      await query('INSERT INTO settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
      return { scoring: true, darkMode: false, secondsPerQuestion: 20, numQuestions: 10 };
    }
    return {
      scoring: !!r.scoring,
      darkMode: !!r.dark_mode,
      secondsPerQuestion: Number(r.seconds_per_question),
      numQuestions: Number(r.num_questions),
    };
  }

  async function questionCount() {
    const { rows } = await query('SELECT COUNT(*) AS c FROM questions');
    return Number(rows[0].c);
  }

  const asOptions = (v) => (Array.isArray(v) ? v : JSON.parse(v));

  function parseQuestionInput(body) {
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (text.length < 3 || text.length > 300) throw new HttpError(400, 'Question text must be 3-300 characters');
    if (!Array.isArray(body.options) || body.options.length < 2 || body.options.length > 6) {
      throw new HttpError(400, 'Provide between 2 and 6 options');
    }
    const options = body.options.map((o) => (typeof o === 'string' ? o.trim() : ''));
    if (options.some((o) => o.length === 0 || o.length > 120)) {
      throw new HttpError(400, 'Each option must be 1-120 characters');
    }
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
      throw new HttpError(400, 'Options must be different from each other');
    }
    if (!isInt(body.answer) || body.answer < 0 || body.answer >= options.length) {
      throw new HttpError(400, 'Choose which option is correct');
    }
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    if (category.length < 1 || category.length > 40) throw new HttpError(400, 'Subject must be 1-40 characters');
    return { text, options, answer: body.answer, category };
  }

  const adminQuestion = (r) => ({
    id: Number(r.id),
    text: r.text,
    options: asOptions(r.options),
    answer: Number(r.answer),
    category: r.category,
  });

  // ---- API ----------------------------------------------------------------
  async function handleApi(req, res, pathname) {
    const method = req.method;
    const clientIp = req.socket.remoteAddress || 'unknown';

    // Note: every route that reads a body goes through readJson(), which requires
    // Content-Type: application/json. Together with SameSite=Lax cookies, that blocks
    // cross-site form posts (CSRF).

    // --- auth ---
    if (method === 'POST' && pathname === '/api/register') {
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        throw new HttpError(400, 'Username must be 3-20 letters, numbers or underscores');
      }
      if (password.length < 8 || password.length > 72) {
        throw new HttpError(400, 'Password must be 8-72 characters');
      }
      const passHash = await hashPassword(password);
      let created;
      try {
        created = await tx(async (c) => {
          await c.query('SELECT pg_advisory_xact_lock(3)::text AS locked'); // so only one "first user" exists
          const ins = await c.query(
            'INSERT INTO users (username, pass_hash, is_admin) VALUES ($1, $2, NOT EXISTS (SELECT 1 FROM users)) RETURNING id, is_admin',
            [username, passHash]
          );
          await c.query('INSERT INTO settings (user_id) VALUES ($1)', [ins.rows[0].id]);
          return ins.rows[0];
        });
      } catch (err) {
        if (err.code === '23505') throw new HttpError(409, 'That username is already taken');
        throw err;
      }
      const userId = Number(created.id);
      const cookie = await createSession(userId);
      return send(
        res,
        201,
        { user: { id: userId, username, isAdmin: !!created.is_admin }, settings: await getSettings(userId) },
        { 'Set-Cookie': cookie }
      );
    }

    if (method === 'POST' && pathname === '/api/login') {
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const key = `${clientIp}|${username.toLowerCase()}`;
      if (throttled(key)) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
      const { rows } = await query(
        'SELECT id, username, pass_hash, is_admin FROM users WHERE lower(username) = lower($1)',
        [username]
      );
      const row = rows[0];
      // Always run a hash so timing doesn't reveal whether the username exists.
      const ok = row ? await verifyPassword(password, row.pass_hash) : (await hashPassword(password || 'x'), false);
      if (!ok) {
        recordFailure(key);
        throw new HttpError(401, 'Invalid username or password');
      }
      failures.delete(key);
      const userId = Number(row.id);
      const cookie = await createSession(userId);
      return send(
        res,
        200,
        { user: { id: userId, username: row.username, isAdmin: !!row.is_admin }, settings: await getSettings(userId) },
        { 'Set-Cookie': cookie }
      );
    }

    if (method === 'POST' && pathname === '/api/logout') {
      await readJson(req);
      const user = await currentUser(req);
      if (user) await query('DELETE FROM sessions WHERE token_hash = $1', [user.tokenHash]);
      return send(res, 200, { ok: true }, { 'Set-Cookie': setSessionCookie('', 0) });
    }

    if (method === 'GET' && pathname === '/api/me') {
      const user = await currentUser(req);
      if (!user) return send(res, 200, { user: null });
      return send(res, 200, { user: publicUser(user), settings: await getSettings(user.id) });
    }

    // --- settings ---
    if (method === 'GET' && pathname === '/api/settings') {
      const user = await requireUser(req);
      return send(res, 200, { settings: await getSettings(user.id), maxQuestions: Math.min(50, await questionCount()) });
    }

    if (method === 'PUT' && pathname === '/api/settings') {
      const user = await requireUser(req);
      const body = await readJson(req);
      const maxQuestions = Math.min(50, await questionCount());
      if (typeof body.scoring !== 'boolean' || typeof body.darkMode !== 'boolean') {
        throw new HttpError(400, 'scoring and darkMode must be true or false');
      }
      if (!isInt(body.secondsPerQuestion) || body.secondsPerQuestion < 5 || body.secondsPerQuestion > 120) {
        throw new HttpError(400, 'Time per question must be a whole number from 5 to 120 seconds');
      }
      if (!isInt(body.numQuestions) || body.numQuestions < 1 || body.numQuestions > maxQuestions) {
        throw new HttpError(400, `Number of questions must be a whole number from 1 to ${maxQuestions}`);
      }
      await query(
        `INSERT INTO settings (user_id, scoring, dark_mode, seconds_per_question, num_questions)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id) DO UPDATE SET
           scoring = EXCLUDED.scoring,
           dark_mode = EXCLUDED.dark_mode,
           seconds_per_question = EXCLUDED.seconds_per_question,
           num_questions = EXCLUDED.num_questions`,
        [user.id, body.scoring, body.darkMode, body.secondsPerQuestion, body.numQuestions]
      );
      return send(res, 200, { settings: await getSettings(user.id), maxQuestions });
    }

    // --- quiz ---
    if (method === 'POST' && pathname === '/api/quiz/start') {
      const user = await requireUser(req);
      const body = await readJson(req);
      const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
      const settings = await getSettings(user.id);
      let rows;
      if (subject) {
        const avail = await query('SELECT COUNT(*) AS c FROM questions WHERE category = $1', [subject]);
        const available = Number(avail.rows[0].c);
        if (available < 1) throw new HttpError(404, 'There are no questions for that subject');
        rows = (
          await query('SELECT id, text, options FROM questions WHERE category = $1 ORDER BY random() LIMIT $2', [
            subject,
            Math.min(settings.numQuestions, available),
          ])
        ).rows;
      } else {
        const count = Math.min(settings.numQuestions, await questionCount());
        if (count < 1) throw new HttpError(409, 'There are no questions yet');
        rows = (await query('SELECT id, text, options FROM questions ORDER BY random() LIMIT $1', [count])).rows;
      }
      const attemptId = crypto.randomUUID();
      await query(
        `INSERT INTO attempts (id, user_id, question_ids, seconds_per_question, scoring, started_at, subject)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
        [
          attemptId,
          user.id,
          JSON.stringify(rows.map((r) => Number(r.id))),
          settings.secondsPerQuestion,
          settings.scoring,
          Date.now(),
          subject,
        ]
      );
      return send(res, 200, {
        attemptId,
        subject,
        secondsPerQuestion: settings.secondsPerQuestion,
        scoring: settings.scoring,
        questions: rows.map((r) => ({ id: Number(r.id), text: r.text, options: asOptions(r.options) })),
      });
    }

    if (method === 'POST' && pathname === '/api/quiz/submit') {
      const user = await requireUser(req);
      const body = await readJson(req);
      const found = await query('SELECT * FROM attempts WHERE id = $1 AND user_id = $2', [
        String(body.attemptId || ''),
        user.id,
      ]);
      const attempt = found.rows[0];
      if (!attempt) throw new HttpError(404, 'Quiz not found');
      const ids = asOptions(attempt.question_ids).map(Number);
      if (!Array.isArray(body.answers) || body.answers.length !== ids.length) {
        throw new HttpError(400, 'answers must list one entry per question');
      }
      // Claim the attempt atomically so it can only be graded once.
      const claimed = await query('UPDATE attempts SET submitted = TRUE WHERE id = $1 AND submitted = FALSE', [
        attempt.id,
      ]);
      if (claimed.rowCount !== 1) throw new HttpError(409, 'This quiz was already submitted');

      const qrows = await query('SELECT id, text, options, answer FROM questions WHERE id = ANY($1::int[])', [ids]);
      const byId = new Map(qrows.rows.map((q) => [Number(q.id), q]));
      let correct = 0;
      const review = ids.map((id, i) => {
        const q = byId.get(id);
        if (!q) return { id, text: '(question was removed)', options: [], answer: -1, chosen: null, isCorrect: false };
        const options = asOptions(q.options);
        const raw = body.answers[i];
        const chosen = isInt(raw) && raw >= 0 && raw < options.length ? raw : null;
        const isCorrect = chosen === Number(q.answer);
        if (isCorrect) correct += 1;
        return { id: Number(q.id), text: q.text, options, answer: Number(q.answer), chosen, isCorrect };
      });

      const allowedMs = ids.length * Number(attempt.seconds_per_question) * 1000 + LATE_GRACE_MS;
      const late = Date.now() - Number(attempt.started_at) > allowedMs;
      const scoring = !!attempt.scoring;
      const points = scoring && !late ? correct * POINTS_PER_CORRECT : 0;
      if (scoring) {
        await query('INSERT INTO results (user_id, correct, total, points, subject) VALUES ($1, $2, $3, $4, $5)', [
          user.id,
          correct,
          ids.length,
          points,
          attempt.subject || '',
        ]);
      }
      return send(res, 200, {
        correct,
        total: ids.length,
        points,
        scoring,
        late,
        saved: scoring,
        subject: attempt.subject || '',
        review,
      });
    }

    // --- subjects ---
    if (method === 'GET' && pathname === '/api/subjects') {
      await requireUser(req);
      const { rows } = await query(
        `SELECT category AS name, COUNT(*) AS count
         FROM questions WHERE category <> ''
         GROUP BY category ORDER BY lower(category)`
      );
      return send(res, 200, {
        subjects: rows.map((r) => ({ name: r.name, count: Number(r.count) })),
        totalQuestions: await questionCount(),
      });
    }

    // --- scores ---
    if (method === 'GET' && pathname === '/api/history') {
      const user = await requireUser(req);
      const { rows } = await query(
        'SELECT correct, total, points, subject, created_at FROM results WHERE user_id = $1 ORDER BY id DESC LIMIT 20',
        [user.id]
      );
      return send(res, 200, {
        history: rows.map((r) => ({
          correct: Number(r.correct),
          total: Number(r.total),
          points: Number(r.points),
          subject: r.subject || '',
          createdAt: isoDate(r.created_at),
        })),
      });
    }

    if (method === 'GET' && pathname === '/api/leaderboard') {
      await requireUser(req);
      const { rows } = await query(
        `SELECT u.username AS username, MAX(r.points) AS best, COUNT(*) AS plays
         FROM results r JOIN users u ON u.id = r.user_id
         GROUP BY u.id, u.username
         ORDER BY best DESC, plays ASC, u.username ASC
         LIMIT 10`
      );
      return send(res, 200, {
        leaderboard: rows.map((r) => ({ username: r.username, best: Number(r.best), plays: Number(r.plays) })),
      });
    }

    // --- feedback ---
    if (method === 'POST' && pathname === '/api/feedback') {
      const user = await requireUser(req);
      const body = await readJson(req);
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (message.length < 3 || message.length > 1000) throw new HttpError(400, 'Feedback must be 3-1000 characters');
      await query('INSERT INTO feedback (user_id, message) VALUES ($1, $2)', [user.id, message]);
      return send(res, 201, { ok: true });
    }

    // --- admin ---
    if (method === 'GET' && pathname === '/api/admin/questions') {
      await requireAdmin(req);
      const { rows } = await query('SELECT id, text, options, answer, category FROM questions ORDER BY id DESC');
      return send(res, 200, { questions: rows.map(adminQuestion) });
    }

    if (method === 'POST' && pathname === '/api/admin/questions') {
      await requireAdmin(req);
      const q = parseQuestionInput(await readJson(req));
      const { rows } = await query(
        'INSERT INTO questions (text, options, answer, category) VALUES ($1, $2::jsonb, $3, $4) RETURNING id',
        [q.text, JSON.stringify(q.options), q.answer, q.category]
      );
      return send(res, 201, { question: { id: Number(rows[0].id), ...q } });
    }

    const adminQ = pathname.match(/^\/api\/admin\/questions\/(\d+)$/);
    if (adminQ && method === 'PUT') {
      await requireAdmin(req);
      const q = parseQuestionInput(await readJson(req));
      const info = await query(
        'UPDATE questions SET text = $1, options = $2::jsonb, answer = $3, category = $4 WHERE id = $5',
        [q.text, JSON.stringify(q.options), q.answer, q.category, Number(adminQ[1])]
      );
      if (info.rowCount !== 1) throw new HttpError(404, 'Question not found');
      return send(res, 200, { question: { id: Number(adminQ[1]), ...q } });
    }
    if (adminQ && method === 'DELETE') {
      await requireAdmin(req);
      const info = await query('DELETE FROM questions WHERE id = $1', [Number(adminQ[1])]);
      if (info.rowCount !== 1) throw new HttpError(404, 'Question not found');
      return send(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/admin/feedback') {
      await requireAdmin(req);
      const { rows } = await query(
        `SELECT f.message, f.created_at, u.username
         FROM feedback f JOIN users u ON u.id = f.user_id
         ORDER BY f.id DESC LIMIT 50`
      );
      return send(res, 200, {
        feedback: rows.map((r) => ({ username: r.username, message: r.message, createdAt: isoDate(r.created_at) })),
      });
    }

    throw new HttpError(404, 'Not found');
  }

  // ---- static files -------------------------------------------------------
  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, 'Bad request');
    }
    if (rel.includes('\0')) throw new HttpError(400, 'Bad request');
    if (rel === '/') rel = '/index.html';
    const full = path.normalize(path.join(PUBLIC_DIR, rel));
    if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden');
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      throw new HttpError(404, 'Not found');
    }
    if (!stat.isFile()) throw new HttpError(404, 'Not found');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
  }

  // ---- server -------------------------------------------------------------
  const isApi = (url) => String(url || '').startsWith('/api/');

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
    );
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname.startsWith('/api/')) await handleApi(req, res, pathname);
      else serveStatic(req, res, pathname);
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) {
        if (isApi(req.url)) return send(res, err.status, { error: err.message });
        res.writeHead(err.status, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(err.message);
      }
      console.error(err);
      if (isApi(req.url)) return send(res, 500, { error: 'Something went wrong on the server' });
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Server error');
    }
  });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(cleanupTimer);
    if (server.listening) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    }
    await pool.end();
  }

  return { server, pool, close };
}

module.exports = { createApp };

if (require.main === module) {
  createApp()
    .then(({ server, close }) => {
      server.listen(PORT, HOST, () => {
        console.log(`goodle running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
        console.log('Connected to PostgreSQL. The first account you register becomes the admin.');
      });
      const stop = () => close().finally(() => process.exit(0));
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
    })
    .catch((err) => {
      console.error('Failed to start:', err.message);
      process.exit(1);
    });
}
