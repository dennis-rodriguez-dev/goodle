'use strict';

// These tests need a PostgreSQL database. Point TEST_DATABASE_URL at any database you do not mind
// creating a few temporary schemas in, for example:
//   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/goodle_test npm test
// Each run creates its own schema and drops it afterwards, so it never touches your real tables.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { Pool } = require('pg');
const { createApp } = require('../server');
const { SEED_QUESTIONS } = require('../seed');

const URL_ = process.env.TEST_DATABASE_URL;
const skip = URL_ ? false : 'set TEST_DATABASE_URL to run these tests';
const t = (name, fn) => test(name, { skip }, fn);

let admin_;
const schemas = [];
const apps = [];

const uniqueSchema = () => `goodle_test_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

async function startApp(schema = uniqueSchema()) {
  if (!schemas.includes(schema)) {
    await admin_.query(`CREATE SCHEMA ${schema}`);
    schemas.push(schema);
  }
  const app = await createApp({ databaseUrl: URL_, schema, ssl: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const handle = { ...app, schema, base: `http://127.0.0.1:${app.server.address().port}` };
  apps.push(handle);
  return handle;
}

// Minimal client with its own cookie jar.
function client(base) {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      cookie = pair.endsWith('=') ? '' : pair;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    return { status: res.status, data };
  };
}

let app;
let base;
let admin;
let player;

test.before(async () => {
  if (skip) return;
  admin_ = new Pool({ connectionString: URL_, ssl: false, max: 2 });
  app = await startApp();
  base = app.base;
  admin = client(base);
  player = client(base);
});

test.after(async () => {
  if (skip) return;
  for (const a of apps) await a.close().catch(() => {});
  for (const s of schemas) await admin_.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
  await admin_.end();
});

t('a missing DATABASE_URL fails with a clear message', async () => {
  await assert.rejects(() => createApp({ databaseUrl: '' }), /DATABASE_URL is not set/);
});

t('first registered user is admin, second is not', async () => {
  const a = await admin('POST', '/api/register', { username: 'alice', password: 'correct horse' });
  assert.equal(a.status, 201);
  assert.equal(a.data.user.isAdmin, true);
  const b = await player('POST', '/api/register', { username: 'bob_1', password: 'battery staple' });
  assert.equal(b.status, 201);
  assert.equal(b.data.user.isAdmin, false);
});

t('registration validates input and rejects duplicates (case-insensitive)', async () => {
  const c = client(base);
  assert.equal((await c('POST', '/api/register', { username: 'x', password: 'longenough' })).status, 400);
  assert.equal((await c('POST', '/api/register', { username: 'carol', password: 'short' })).status, 400);
  assert.equal((await c('POST', '/api/register', { username: 'ALICE', password: 'longenough' })).status, 409);
});

t('login works, wrong password is rejected, /api/me reflects session', async () => {
  const c = client(base);
  assert.equal((await c('GET', '/api/me')).data.user, null);
  assert.equal((await c('POST', '/api/login', { username: 'alice', password: 'nope nope' })).status, 401);
  const ok = await c('POST', '/api/login', { username: 'ALICE', password: 'correct horse' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.username, 'alice');
  assert.equal((await c('GET', '/api/me')).data.user.username, 'alice');
  await c('POST', '/api/logout', {});
  assert.equal((await c('GET', '/api/me')).data.user, null);
});

t('API requires JSON content type for writes', async () => {
  const res = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=alice&password=correct horse',
  });
  assert.equal(res.status, 415);
});

t('settings are validated and saved per user', async () => {
  const bad = await player('PUT', '/api/settings', {
    scoring: true,
    darkMode: false,
    secondsPerQuestion: 1,
    numQuestions: 5,
  });
  assert.equal(bad.status, 400);
  const good = await player('PUT', '/api/settings', {
    scoring: true,
    darkMode: true,
    secondsPerQuestion: 30,
    numQuestions: 5,
  });
  assert.equal(good.status, 200);
  assert.deepEqual(good.data.settings, { scoring: true, darkMode: true, secondsPerQuestion: 30, numQuestions: 5 });
  const other = await admin('GET', '/api/settings');
  assert.equal(other.data.settings.darkMode, false); // admin's own settings unaffected
});

t('quiz does not leak answers, grades server-side, and cannot be submitted twice', async () => {
  const start = await player('POST', '/api/quiz/start', {});
  assert.equal(start.status, 200);
  assert.equal(start.data.questions.length, 5);
  for (const q of start.data.questions) {
    assert.equal(q.answer, undefined);
    assert.ok(Array.isArray(q.options) && q.options.length >= 2);
  }

  // Admin can look up the real answers to build a perfect submission.
  const all = await admin('GET', '/api/admin/questions');
  const answerById = new Map(all.data.questions.map((q) => [q.id, q.answer]));
  const answers = start.data.questions.map((q) => answerById.get(q.id));

  const done = await player('POST', '/api/quiz/submit', { attemptId: start.data.attemptId, answers });
  assert.equal(done.status, 200);
  assert.equal(done.data.correct, 5);
  assert.equal(done.data.points, 50);
  assert.equal(done.data.saved, true);

  const again = await player('POST', '/api/quiz/submit', { attemptId: start.data.attemptId, answers });
  assert.equal(again.status, 409);

  const history = await player('GET', '/api/history');
  assert.equal(history.data.history.length, 1);
  assert.match(history.data.history[0].createdAt, /^\d{4}-\d{2}-\d{2}T/); // ISO timestamp
  const board = await player('GET', '/api/leaderboard');
  assert.equal(board.data.leaderboard[0].username, 'bob_1');
  assert.equal(board.data.leaderboard[0].best, 50);
});

t('two simultaneous submits of one quiz grade it exactly once', async () => {
  const start = await player('POST', '/api/quiz/start', {});
  const answers = start.data.questions.map(() => 0);
  const [a, b] = await Promise.all([
    player('POST', '/api/quiz/submit', { attemptId: start.data.attemptId, answers }),
    player('POST', '/api/quiz/submit', { attemptId: start.data.attemptId, answers }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
});

t('wrong and missing answers score zero', async () => {
  const start = await player('POST', '/api/quiz/start', {});
  const all = await admin('GET', '/api/admin/questions');
  const answerById = new Map(all.data.questions.map((q) => [q.id, q.answer]));
  const answers = start.data.questions.map((q, i) => (i === 0 ? null : (answerById.get(q.id) + 1) % q.options.length));
  const done = await player('POST', '/api/quiz/submit', { attemptId: start.data.attemptId, answers });
  assert.equal(done.data.correct, 0);
  assert.equal(done.data.points, 0);
});

t('with scoring off the result is not saved', async () => {
  await player('PUT', '/api/settings', { scoring: false, darkMode: false, secondsPerQuestion: 20, numQuestions: 3 });
  const before = (await player('GET', '/api/history')).data.history.length;
  const start = await player('POST', '/api/quiz/start', {});
  const done = await player('POST', '/api/quiz/submit', {
    attemptId: start.data.attemptId,
    answers: start.data.questions.map(() => 0),
  });
  assert.equal(done.data.saved, false);
  assert.equal((await player('GET', '/api/history')).data.history.length, before);
});

t("one user cannot submit another user's quiz", async () => {
  const start = await player('POST', '/api/quiz/start', {});
  const res = await admin('POST', '/api/quiz/submit', {
    attemptId: start.data.attemptId,
    answers: start.data.questions.map(() => 0),
  });
  assert.equal(res.status, 404);
});

t('admin question endpoints are admin-only and validated', async () => {
  const anon = client(base);
  assert.equal((await anon('GET', '/api/admin/questions')).status, 401);
  assert.equal((await player('GET', '/api/admin/questions')).status, 403);

  const bad = await admin('POST', '/api/admin/questions', { text: 'Pick one', options: ['a', 'b'], answer: 5 });
  assert.equal(bad.status, 400);

  const created = await admin('POST', '/api/admin/questions', {
    text: 'What is 2 + 2?',
    options: ['3', '4'],
    answer: 1,
    category: 'Math',
  });
  assert.equal(created.status, 201);
  const id = created.data.question.id;

  // A subject is required.
  const noSubject = await admin('PUT', `/api/admin/questions/${id}`, {
    text: 'What is 3 + 3?',
    options: ['5', '6', '7'],
    answer: 1,
  });
  assert.equal(noSubject.status, 400);

  const updated = await admin('PUT', `/api/admin/questions/${id}`, {
    text: 'What is 3 + 3?',
    options: ['5', '6', '7'],
    answer: 1,
    category: 'Math',
  });
  assert.equal(updated.status, 200);

  assert.equal((await admin('DELETE', `/api/admin/questions/${id}`)).status, 200);
  assert.equal((await admin('DELETE', `/api/admin/questions/${id}`)).status, 404);
});

t('feedback is saved and visible to the admin only', async () => {
  assert.equal((await player('POST', '/api/feedback', { message: 'ok' })).status, 400);
  assert.equal((await player('POST', '/api/feedback', { message: 'Love the dark mode!' })).status, 201);
  const inbox = await admin('GET', '/api/admin/feedback');
  assert.equal(inbox.data.feedback[0].message, 'Love the dark mode!');
  assert.match(inbox.data.feedback[0].createdAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal((await player('GET', '/api/admin/feedback')).status, 403);
});

t('static files are served and path traversal is blocked', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /goodle/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');

  // Use a raw request: fetch() would normalise "..", which hides the attack.
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: app.server.address().port, path: '/%2e%2e/server.js', method: 'GET' },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    req.on('error', reject);
    req.end();
  });
  assert.ok(status === 403 || status === 404, `expected 403/404, got ${status}`);
});

// ---------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------

t('subjects are listed with question counts and need a login', async () => {
  assert.equal((await client(base)('GET', '/api/subjects')).status, 401);
  const res = await player('GET', '/api/subjects');
  assert.equal(res.status, 200);
  const names = res.data.subjects.map((s) => s.name);
  for (const expected of ['Geography', 'Science', 'History', 'Math', 'Technology', 'Arts & Literature', 'General Knowledge']) {
    assert.ok(names.includes(expected), `missing subject ${expected}`);
  }
  assert.ok(res.data.subjects.every((s) => s.count >= 1));
  assert.ok(res.data.totalQuestions >= res.data.subjects.reduce((n, s) => n + s.count, 0));
});

t('a quiz can be limited to one subject', async () => {
  await player('PUT', '/api/settings', { scoring: true, darkMode: false, secondsPerQuestion: 20, numQuestions: 8 });
  const all = await admin('GET', '/api/admin/questions');
  const subjectById = new Map(all.data.questions.map((q) => [q.id, q.category]));
  const answerById = new Map(all.data.questions.map((q) => [q.id, q.answer]));

  const start = await player('POST', '/api/quiz/start', { subject: 'Technology' });
  assert.equal(start.status, 200);
  assert.equal(start.data.subject, 'Technology');
  assert.equal(start.data.questions.length, 8);
  for (const q of start.data.questions) assert.equal(subjectById.get(q.id), 'Technology');

  const done = await player('POST', '/api/quiz/submit', {
    attemptId: start.data.attemptId,
    answers: start.data.questions.map((q) => answerById.get(q.id)),
  });
  assert.equal(done.data.subject, 'Technology');
  assert.equal(done.data.correct, 8);

  const history = await player('GET', '/api/history');
  assert.equal(history.data.history[0].subject, 'Technology');
});

t('a subject with fewer questions than the setting gives a shorter quiz', async () => {
  const created = await admin('POST', '/api/admin/questions', {
    text: 'Tiny subject question one?',
    options: ['yes', 'no'],
    answer: 0,
    category: 'Tiny',
  });
  assert.equal(created.status, 201);
  const start = await player('POST', '/api/quiz/start', { subject: 'Tiny' });
  assert.equal(start.status, 200);
  assert.equal(start.data.questions.length, 1);
  await admin('DELETE', `/api/admin/questions/${created.data.question.id}`);
});

t('unknown subject is rejected and mixed quizzes still work', async () => {
  const bad = await player('POST', '/api/quiz/start', { subject: 'Underwater Basket Weaving' });
  assert.equal(bad.status, 404);
  const mixed = await player('POST', '/api/quiz/start', {});
  assert.equal(mixed.status, 200);
  assert.equal(mixed.data.subject, '');
});

// ---------------------------------------------------------------------------
// PostgreSQL-specific behaviour
// ---------------------------------------------------------------------------

t('two simultaneous first registrations produce exactly one admin', async () => {
  const fresh = await startApp();
  const [a, b] = await Promise.all([
    client(fresh.base)('POST', '/api/register', { username: 'racer_one', password: 'password one' }),
    client(fresh.base)('POST', '/api/register', { username: 'racer_two', password: 'password two' }),
  ]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal([a, b].filter((r) => r.data.user.isAdmin).length, 1);
  await fresh.close();
});

t('seed questions are upgraded in place on restart, with no duplicates and no data loss', async () => {
  const first = await startApp();
  const schema = first.schema;
  const kangaroo = 'Which country is home to the kangaroo?';
  // Simulate a database seeded by an older version, with an admin-added question.
  await first.pool.query('UPDATE questions SET category = $1 WHERE text = $2', ['Nature', kangaroo]);
  await first.pool.query('DELETE FROM questions WHERE text = $1', ['What is 7 × 8?']);
  await first.pool.query("UPDATE meta SET value = '1' WHERE key = 'seed_version'");
  await first.pool.query(
    "INSERT INTO questions (text, options, answer, category) VALUES ('My own custom question?', '[\"a\",\"b\"]'::jsonb, 0, 'Custom')"
  );
  await first.close();

  const second = await startApp(schema); // same schema: this is the restart
  const { rows } = await second.pool.query('SELECT text, category FROM questions');
  const byText = new Map(rows.map((r) => [r.text, r.category]));
  assert.equal(byText.get(kangaroo), 'Science'); // moved back from "Nature"
  assert.ok(byText.has('What is 7 × 8?')); // missing seed question re-added
  assert.equal(byText.get('My own custom question?'), 'Custom'); // admin data untouched
  assert.equal(rows.length, SEED_QUESTIONS.length + 1); // nothing duplicated
  await second.close();

  const third = await startApp(schema); // restarting again changes nothing
  const count = await third.pool.query('SELECT COUNT(*) AS c FROM questions');
  assert.equal(Number(count.rows[0].c), SEED_QUESTIONS.length + 1);
  await third.close();
});
