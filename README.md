# ERP Master — Standalone

A self-contained carve-out of the Lancer ERP, limited to:

- **Login / Auth** — JWT (access + refresh), logout, logout-all, two-factor (MFA/TOTP)
- **Master** — Companies, Warehouses, Godowns, Vendors, Customers, Products,
  Transporters, Taxes, Price Lists, Brokers, and the other master registers
- **Users & Roles (RBAC)** — users, roles, permissions, per-module access
- **Staff** — the HR Staff page (Staff records + bank account + ID proofs)

It runs on its **own fresh SQLite database**, independent of the main ERP repos.
It is a decoupled snapshot — it does **not** receive ERP updates.

---

## Quick start

### 1. Backend (http://localhost:8200)
```
cd backend
setup.bat          REM first time only: venv + deps + DB + seed admin
run_server.bat     REM every time
```
Login: **admin / Admin@123**

### 2. Frontend (http://localhost:5273)
```
cd frontend
run_frontend.bat   REM installs deps on first run, then starts Vite
```
Open http://localhost:5273 and sign in with the admin credentials.
The frontend proxies `/api` and `/media` to the backend on port 8200.

---

## What's included vs. omitted

**Included (fully working):**
- JWT login + refresh + logout + MFA
- Master CRUD (vendors, products, companies, warehouses, godowns, transporters,
  customers, taxes, etc.) with validation
- RBAC: roles, permissions, module access, user management
- Staff page (create/edit staff, bank account, ID proofs)

**Intentionally omitted:**
- Purchase and Sales modules (and their Tally/Zoho sync, reconcile commands)
- HR attendance, payroll, leave, shifts (only the Staff entity is kept;
  the `shift_assignment` link was dropped)
- Inventory, Finance, Production, Quality, Bank, Communications, etc.
- Frontend nav still lists other modules, but their pages have no backend here.

---

## Structure
```
ERP-MASTER-STANDALONE/
  backend/
    apps/          common, core, master, rbac, mfa, hr (Staff-only, trimmed)
    config/        settings.py, urls.py, wsgi.py  (single settings module)
    manage.py, requirements.txt, setup.bat, run_server.bat
  frontend/        Vite + React (full UI; API proxied to :8200)
```

## Invoice Scan Inbox (OCR) — needs an API key
The **Purchase › Scan Inbox** page reads vendor invoices (PDF/photo) with AI and
turns them into bills. To enable it:
1. Get a free Gemini key at https://aistudio.google.com/apikey
2. Copy `backend/.env.example` to `backend/.env`
3. Put your key in it:  `GEMINI_API_KEY=your-key-here`
4. Restart the backend.

Without a key the page loads and uploads files, but cannot extract invoice data.

## Native push notifications (Web Push)
"Get notified on this device" needs a VAPID key pair on the server; without it
the app says "Push isn't configured on the server yet (missing VAPID key)".
1. Generate the pair once: `python manage.py generate_vapid_keys --write-env`
   (writes `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` to
   `backend/.env` for local use and prints them).
2. On Render, add the same three values as environment variables (the names
   are listed in `render.yaml`) and redeploy.
3. `python manage.py check_vapid` confirms the server is ready.
Generating a new pair later invalidates existing device subscriptions: users
tap "Turn off" then "Enable" again.

## Offline mode (PWA)
The frontend is an installable, offline-capable PWA. The live site stays the
only server; each browser/phone keeps its own offline copy.

- **Opens offline.** `src/sw.js` (built by vite-plugin-pwa) precaches the shell
  and every page chunk. A new deploy waits and shows "A new version is ready →
  Reload" instead of swapping bundles under the user.
- **Reads offline.** Every successful GET is remembered per user in IndexedDB
  (`src/offline/readCache.js`); when the network fails the same GET is answered
  from there (`response.fromCache`), and the amber bar says "Showing data saved
  at HH:MM". `src/offline/prefetch.js` quietly fetches masters, godowns and the
  item catalogue with stock after sign-in / reconnect / every 30 min.
- **Writes offline.** Forms that pass `offline: { queue: true, label }` to the
  API client are stored in the outbox (`src/offline/outbox.js`) and replayed in
  order when back online (`src/offline/sync.js`), each with
  `Idempotency-Key: <row id>` so a retry can never create a duplicate. Creates
  carry a client UUID `id`, so queued follow-ups (lines, files) already point at
  the record; the server assigns the document number on arrival ("number
  pending" until then). Offline-capable today: Stock Movement Request,
  Purchase Request, Receipt Advice (GRN), Scan Inbox upload. Any other write
  offline fails fast with "needs an internet connection" (approvals stay
  online-only). The **Outbox** page (`/outbox`, badge in the nav) lists waiting,
  rejected and conflicted changes with Retry / Discard.
- **Server side** (`backend/common/`): `idempotency.py` middleware (stored
  replay for 7 days, 422 on key reuse with a different body),
  `client_id.py` (accept client UUID on create, 409 if it exists),
  `concurrency.py` (`X-If-Updated-At` → 409 when the row changed meanwhile).
- **Session.** "Remember me" defaults on; a token refresh that cannot reach the
  server no longer logs the user out (refresh token lasts 7 days).
- **Limits.** Each device holds its own copy: another user's offline entries
  appear only after both sync. Stock figures offline are as of the last sync.
  First visit must be online. iPhone: add to the home screen so Safari keeps
  the stored data.
- **Tests.** `npm test` (offline modules, API client, prefetch, plus a full
  `vite build` check of `dist/sw.js`), `manage.py test common.test_offline_replay`.

## Notes
- Backend DB: `backend/db.sqlite3` (created by `setup.bat`). Delete it and
  re-run `migrate` + `setup_admin` to reset.
- To use Postgres instead, set `DB_ENGINE=postgresql` (+ `DB_*` vars) before
  running — see `config/settings.py`.
- The `hr` app here is a trimmed rewrite: `Staff`, `StaffBankAccount`,
  `StaffIDProof` only. The full ERP hr app (attendance/payroll/leave) is not
  carried over.
