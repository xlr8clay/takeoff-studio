# Earthwork Takeoff Studio

WPM Construction's earthwork takeoff: a single-page studio (cut, fill, subgrade, utilities, bid sheet) with a small Node API and a Postgres database. The database layer is the Drizzle package described in [HANDOFF.md](HANDOFF.md) and [docs/DATABASE.md](docs/DATABASE.md).

**This repository is public.** It contains real job grids, aerials, grading plans, and the Buc-ee's sample bid. Making the GitHub repo private is the owner's choice; nothing in this project changes that setting.

The page still opens as a static site. On GitHub Pages, where there is no API, it keeps working and shows **Local mode — this browser only**. Edits then stay in `localStorage`. That copy is a cache, not the record.

## Local development

Requires Node 18 or newer. No `DATABASE_URL` means an embedded Postgres (PGlite) in `./.pglite`.

```bash
npm install
cp .env.example .env   # optional; leave DATABASE_URL unset for PGlite
npm start              # migrate, seed, import studio jobs, listen on 0.0.0.0:$PORT (3000)
```

Open http://localhost:3000 and sign in with your name. The first time, you type the shared company password (`APP_PASSWORD`) and choose a password of your own; after that only your own password signs you in. If `APP_PASSWORD` is unset, anything is accepted as the first-time code, so set it in `.env` before you treat the machine as shared. `.env` is gitignored. Do not commit it.

Other commands:

```bash
npm test                         # package tests plus API, import, and earthwork tests
npm run db:migrate               # apply SQL migrations
npm run db:seed                  # company library, five employees, Buc-ee's sample bid
npm run db:import-studio         # load the studio job files (safe to re-run)
npm run db:import-project -- file.json
npm run db:reset                 # local only: wipe, migrate, seed
```

`STUDIO_IMPORT=0 npm start` skips the studio import. The first start writes the grids and PNGs into the database, so it takes longer than a later start.

`npm test` uses in-memory PGlite and does not read `DATABASE_URL`.

## What is stored

Company data (shared): HEB rate library (81 rates), crews, vendor quotes, FDOT prices, exclusion and note templates, and the five employees Zach, Clay Deering (Estimator), Darrin, Joe, and Charles. Anything not known about the other four stays null.

Studio data (per job): the grid file, aerial and grading PNGs, subgrade depths, fill factors, mass balance, grading rows, equipment and crew card, trucking and material lines. Every save goes through `db/repo.js` and writes an `activity_log` row in the same transaction. The version `rev` is an optimistic lock; a stale save returns 409 and the page reloads.

Example equipment rates ship in the page so the sheet has a shape. They are not a bid. Direct cost and bid total stay null, and no bid snapshot is written, until someone edits those rates (`touched`). Bid outcome stays unset until someone picks one. The Buc-ee's sample bid is a separate estimating document and still ties to **$18,405,662.10**. The studio grid for that job is attached to the same project and does not replace that snapshot.

## How the job files were imported

| File | Project | Why |
|---|---|---|
| `data.json` | Building 820 Parking Lot - Brooks City Base | That is the `name` inside the file. The filename is only historical. |
| `bucees.json` | Existing Buc-ee's #49 sample (`ce08cc827c`) | Same job as the sample bid. The grid is an earthwork version, not a second project. |
| `va.json` | VA CBOC San Marcos TX | One site model. |
| `dunant.json` | McKinney Dunant Union, 7201 Dunant Way, Austin TX | One project. Phase names are stored. Per-phase cut and fill are not in the file, so those quantities stay null until the page computes them. |
| `alamo_base.json`, `alamo_alt.json` | One project, Alamo Church Phase 7 | Base (C3.00) and east alternate (C3.10) are two scenarios on one project. The job picker still lists both. |
| `innovation.json`, `innovation_p2.json`, `innovation_p3.json` | One project, Innovation Building #2, 1222 Kelly Pkwy, San Antonio TX | Three grids: the Phases 2 and 3 model, Phase 2, and Phase 3. There is no phase 1 file. The same `cut_cy` / `fill_cy` pair is written on each version because each file states it; it may describe the overall model. |

Where a file has no cut, fill, import, or export, those columns are null and the version is flagged. Shrink and swell are stored when the file states them, including an explicit 0. The page still opens with shrink 0 and swell 0, which is how the studio already behaved. A 6 in moisture default and a 1 ft curb overbuild are page defaults, not file facts, until someone edits them.

Import is idempotent. A second run with the same file bytes writes nothing. A version someone has edited (`rev > 1`) is not overwritten by a later import.

## Render

The Blueprint is [render.yaml](render.yaml). It defines one Node web service in Ohio and reads `DATABASE_URL` from the existing database **wpm-takeoff-studio-db** with `fromDatabase`. It does not create a database and it does not contain a URL or a password.

Before the first deploy, in the Render dashboard for that service (or when you sync the Blueprint):

1. Set `APP_PASSWORD` (secret, `sync: false`). The process refuses to boot in production without it. It is the first-time setup code only: a person who has no password yet types it once, together with a password of their own. It does not sign in anyone who already has a password. The first deploy of this version signs everyone out once; each person then signs in with the shared password and chooses their own. Clay should do this first, because until he does, anyone who knows the shared password could claim his admin login. Changing `APP_PASSWORD` later does not change anyone's own password.
2. Set `ANTHROPIC_API_KEY` in the dashboard to turn on Ask AI. Off claude.ai, the page sends chat questions to `POST /api/ai/chat` (signed-in users only), which streams the answer from Claude (`claude-opus-5-5`, low effort, server-side refusal fallback). The key stays on the server; usage is billed to that key. Without it the chat says it is off. Inside claude.ai the page still uses claude.ai's own Claude access.
3. Confirm the service region is Ohio, same as the database, so the internal connection string resolves.
4. Sync the Blueprint, or create the web service from it. `preDeployCommand` runs `npm run db:migrate && npm run db:seed && npm run db:import-studio`.
5. Health check is `GET /api/health`. It does not require a login.

Do not put `DATABASE_URL` in git. Copy the external URL from the Render database page only into a local `.env` if you want to migrate against that database from a laptop. This repo's code never connects unless that variable is set in the environment.

## Auth

Each person has their own password. There is no public list of names.

`POST /api/login` with `{ name, password, newPassword? }`. `name` is anything that points at one person: first name, full name, email or employee id; case does not matter. If two people share a first name, the full name or email is needed.

- Someone with no password yet: `password` is the shared company password. Without `newPassword` the answer is `409 SET_PASSWORD`; with it, the new password is stored and they are signed in.
- Someone with their own password: only that password works. The shared one is refused.
- After an admin reset: `password` is the temporary password and `newPassword` is required, as on the first sign-in.

A new password is 10 to 200 characters, not the shared company password and not the person's own name or email. Passwords are stored as salted scrypt hashes in `users.password_hash`; the activity log records that a password changed, never the hash. A wrong password and an unknown name get the same `401`. Sign-in tries are counted per 15 minutes, as they arrive: 8 for a typed name from one address, 8 for a person (under any of their names) from one address, 40 for a person from all addresses together, and 100 for an address whatever names it tries. Over any of them the answer is `429 SLOW_DOWN`. A right password clears the count for that name and person at that address. Tries at the current password in `POST /api/account/password` count the same way. The address is `req.ip`; in production the server trusts one proxy in front of it (Render) for that.

An admin can switch off first-time setup with the shared company password: `GET /api/admin/signin` returns `{ sharedSetup }` and `PUT /api/admin/signin` with `{ sharedSetup: true | false }` sets it (kept in `app_settings` under `signin.sharedSetup`). While it is off, someone with no password yet gets the same `401` as a wrong password, and gets in only with a temporary password from a reset. `GET /api/health` reports `sharedSetup` too. Setting a first or new password, and removing a person, end all of that person's older sessions.

A JSON body is read after the session is looked up: up to 100 kb for someone who is not signed in, 80 mb for someone who is. `GET /api/files/:id` always sends `X-Content-Type-Options: nosniff`; a PDF, PNG or JPEG may open in the page, anything else comes back as an `application/octet-stream` download.

`GET /api/account` returns your name, email, role and last sign-in. `POST /api/account/password` with `{ current, next }` changes your password and signs out your other sessions.

The cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` in production. A session lasts 14 days. Clay's login is an admin role; everyone else starts as an estimator. That role is the app login, not a job title. A viewer can read and cannot write. Sign out is in the header.

An admin manages people under `/api/admin/people`: add, set access (admin, edit, view), remove, restore. The list shows for each person the shortest name that signs them in and whether they have their own password, a temporary one, or none yet. `POST /api/admin/people/:id/password-reset` gives a temporary password such as `K7QF-M2XP-9RTA`. It is shown once, it signs the person out everywhere, and they must replace it the next time they sign in. An admin cannot reset their own password this way; if the only admin forgets theirs, clear `password_hash` on their `users` row in the database and they sign in again with the shared password.

## Requests

Anyone signed in can upload documents and say what should be done with them. The request waits on the server until a worker picks it up: a small program (`worker/worker.js`) that runs on the admin's own computer and does the work with the Claude Code program signed in there. The server never calls Claude for this and holds no Claude credentials; it only keeps the queue, the files and the answer.

- A person sees only their own requests; an admin sees all of them. Routes are under `/api/requests` (see the header of `server/requests.js`).
- Limits: 40 MB a file, 12 files and 150 MB a request, 5 requests waiting or running per person, 30 sent per person in any 24 hours, 10 unsent drafts per person. Results: 20 files, 40 MB each, 150 MB a request.
- Files are stored in the database (`stored_files`), and the database is 1 GB. Deleting a request frees the space of its files, so delete requests that are no longer needed.
- Uploaded and result files only ever come back as downloads (`application/octet-stream`, `attachment`, `nosniff`), from the request's own routes.
- The worker signs in with a key, not a password. An admin makes one with `POST /api/admin/worker/keys` (at most 5). The key is shown once; the server keeps only its sha256. `DELETE /api/admin/worker/keys/:id` revokes it at once.
- If the worker stops sending a heartbeat for 3 minutes, its request goes back in the queue. After the second time the request fails with a message saying so.
- Requests and worker keys are JSON documents in `app_settings` (see [docs/DATABASE.md](docs/DATABASE.md)); there is no migration for them. Changes to them are not written to the activity log; the file uploads and deletions are.

## Assumptions

- Alamo base and alternate are one project with two earthwork scenarios.
- Innovation phases 2 and 3 are one project with three earthwork versions. There is no phase 1 file.
- `data.json` is Building 820 Parking Lot at Brooks City Base.
- New studio projects have no estimator, no region, and no bid outcome. `TX-HEB` is the rate-library market, not a job region, so it is not copied onto Texas jobs.
- The address strings stored on Dunant and Innovation are taken from the job file names.
- City is not stored for Alamo, the VA clinic, or Brooks beyond the words already in the job name.
- The studio's example crew rates are not written into the HEB library.
- A project outcome is one row per project, so the Alamo base and alternate share it. The control is labeled "Project outcome".
- Changing the outcome on the Buc-ee's project keeps the original sample snapshot id, so the $18,405,662.10 basis stays put unless a separate studio pricing snapshot was saved on another project.
