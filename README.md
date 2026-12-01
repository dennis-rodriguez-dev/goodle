# goodle (dynamic edition)

A timed trivia quiz with real accounts, subjects, a PostgreSQL database and an admin editor. It recreates the screens
of the static [goodle](https://mimura-arieljr.github.io/goodle/) (login, Start, Settings, timer, Submit, RESULT,
Try Again / Quit, "Any feedback?", Logout), but everything is served and stored by a backend. It is built to run on
**Amazon EC2 + Amazon RDS for PostgreSQL**.

## Run it locally

Requires **Node 20 or newer** and a **PostgreSQL** database (local install, Docker, or RDS).

```bash
npm install
npm start            # http://127.0.0.1:3000
```

The server reads its database from `DATABASE_URL`. The tables are created automatically on first start.

```powershell
# Windows PowerShell, with a local Postgres (for example: docker run --name goodle-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 -d postgres:16)
$env:DATABASE_URL = "postgres://postgres:postgres@localhost:5432/postgres"
npm start
```

```bash
# macOS / Linux
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm start
```

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | **Required.** `postgres://user:password@host:5432/dbname` (percent-encode special characters in the password, or avoid them) |
| `DATABASE_SSL` | `1` to encrypt the database connection. **Needed for RDS.** |
| `DATABASE_SSL_CA` | Optional path to the RDS CA bundle (`global-bundle.pem`). With it, the server certificate is also verified. |
| `PORT` / `HOST` | Listen port (default 3000) and address (default `127.0.0.1`; use `0.0.0.0` on a server) |
| `COOKIE_SECURE` | `1` only when the site is served over HTTPS |

The **first account you register becomes the admin** and gets an Admin button to add, edit and delete questions and
read feedback. 74 trivia questions in 7 subjects (Geography, Science, History, Math, Technology, Arts & Literature,
General Knowledge) are seeded automatically.

## Tests

The tests need a Postgres database to run against. Each run creates its own temporary schema and drops it afterwards,
so it never touches your real tables.

```powershell
$env:TEST_DATABASE_URL = "postgres://postgres:postgres@localhost:5432/postgres"
npm test             # 20 tests (they are skipped if TEST_DATABASE_URL is not set)
```

## What is dynamic

| Static original | This version |
| --- | --- |
| One shared password in the page | Per-user accounts, scrypt-hashed passwords, HttpOnly session cookies |
| Questions baked into the JS | Questions in PostgreSQL, grouped by **subject**, edited from the Admin screen |
| One fixed quiz | Players **choose a subject** (or Mixed) before each quiz |
| Settings lost on reload | Settings saved per user in the database |
| Answers checkable in the browser | Answers never sent to the browser; grading happens on the server |
| No history | Saved results, personal history and a leaderboard |
| Feedback via email link | Feedback form stored in the database |

## Project layout

```
server.js            HTTP server, API routes, PostgreSQL schema, static file serving
seed.js              starter questions (versioned)
public/              index.html, style.css, app.js (front end, no build step)
test/smoke.test.js   API + database tests (node:test)
package.json         depends on `pg`
```

## API

All bodies are JSON (`Content-Type: application/json` is required for writes).

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/register`, `/api/login`, `/api/logout` | accounts and sessions |
| GET | `/api/me` | current user and settings (`user: null` if signed out) |
| GET / PUT | `/api/settings` | scoring, dark mode, seconds per question, number of questions |
| GET | `/api/subjects` | subjects with their question counts |
| POST | `/api/quiz/start` | body `{ subject? }`: pick random questions (without answers), optionally from one subject, and open an attempt |
| POST | `/api/quiz/submit` | grade an attempt once; returns score, points and a review |
| GET | `/api/history`, `/api/leaderboard` | scores |
| POST | `/api/feedback` | send feedback |
| GET / POST / PUT / DELETE | `/api/admin/questions[/:id]` | admin question editor |
| GET | `/api/admin/feedback` | admin feedback inbox |

Scoring: 10 points per correct answer. If scoring is off, the result is shown but not saved. A quiz that takes
longer than its time allowance (plus 15 seconds of grace) earns no points.

## Subjects

A question's subject is stored in its `category` column. The admin form suggests existing subjects and accepts new ones,
so adding a subject is just adding a question with a new subject name. A quiz uses the player's Settings for time and
number of questions; a subject with fewer questions gives a shorter quiz.

The starter questions are versioned (`SEED_VERSION` in `seed.js`). When the version increases, the server upgrades an
existing database on startup: it moves matching questions to their subject and adds missing ones. It never deletes anything.

## Deploying on AWS (EC2 + RDS)

1. Create an RDS PostgreSQL instance (not publicly accessible) and let the console connect it to your EC2 instance, or
   allow port 5432 in the database's security group **from the EC2 instance's security group only**.
2. On the EC2 server, keep the connection details in a root-only file instead of the code:

   ```bash
   sudo tee /etc/goodle.env > /dev/null <<'EOF'
   DATABASE_URL=postgres://USER:PASSWORD@YOUR-RDS-ENDPOINT:5432/DBNAME
   DATABASE_SSL=1
   EOF
   sudo chmod 600 /etc/goodle.env
   ```
3. Add `EnvironmentFile=/etc/goodle.env` to the `[Service]` section of the systemd unit, then `npm install --omit=dev`
   and restart the service.

For stronger TLS, download AWS's RDS certificate bundle and set `DATABASE_SSL_CA` to its path.

## Notes

- **Express was not used.** The server uses Node's built-in `http` module. The route handlers in `handleApi` map
  one-to-one onto Express routes if your assignment requires it (`app.post('/api/login', ...)` and so on).
- Login attempts are throttled in memory (8 failures per IP + username per 10 minutes). For a larger deployment,
  put it behind HTTPS and use a shared rate limiter.
- Switching from the earlier SQLite version: data in the old `data/goodle.db` file is not copied automatically.
