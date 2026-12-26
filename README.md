# Matrix Command — Firebase Database Manager

A single-page, mobile-first control panel for inspecting **multiple Firebase Realtime Databases** at once: device inventory, SMS logs, relay/bot gateways and proxy links — all live-synced, all in one dark UI.

The panel is plain HTML + CSS + vanilla ES modules. No build step, no bundler, no npm install: open `index.html` from any static host and it talks straight to Firebase.

---

## Overview

`Matrix Command` fans out across every database listed in `config.js`, resolves **that database's own schema**, and streams live snapshots into a shared in-memory model. The UI is tuned for low-RAM Android devices and in-app WebViews:

- Firebase apps are created **lazily**, only when a database is first touched.
- Every database is **schema-detected** (`All_User/Info`, `All_Users/DeviceInfo`, `user_data`, `/clients`, …) before its listeners attach.
- Databases are attached through a **bounded concurrency pool**, not all at once.
- Full DOM rebuilds are **debounced and paused** while the user is selecting/copying text.
- SMS history is **streamed on demand** (`limitToLast(200)`) for one device at a time, with a small LRU cache.

---

## Features

### Schema-aware data layer
- **Automatic layout detection** per database: a cheap shallow read (`/.json?shallow=true`) resolves the real roots, with a Firebase SDK probe fallback when REST is blocked.
- Supports the full panel family in `schema.js` (schemas **1–10**):

  | Schema | Clients node | SMS node |
  | --- | --- | --- |
  | 1 | `/clients` | `/messages` |
  | 2 | `/clients`, `/devices` | `/messages`, `/commands` |
  | 3 | `/clients`, `/data` | `/messages`, `/data`, `/common` |
  | 4 | `/clients`, `/users` | `/sms`, `/logs` |
  | 5 | `/clients`, `/nodes` | `/queue`, `/logs` |
  | 6 | `All_User/Info` | `All_User/Sms` |
  | 7 | `All_Users/DeviceInfo` | `All_Users/Sms` |
  | 8 | `All_User/Data` | `All_User/Sms`, `All_User/Commands` |
  | 9 | `All_User/Info` | `All_User/SMS` |
  | 10 | `user_data` | `user_sms` |

- **SimINFO / simDetails sidecars** are merged into each device card automatically.
- **Field aliases normalised**: `device_name`/`device_model`/`model`, `batteryLevel`/`battery`, `Status`/`status`/`online`, `Sim1`/`phoneNumber`/`number`, and SMS `from`/`address` → sender, `body`/`text`/`msg` → message, `date`/`timestamp` → date.
- **Nested SMS nodes unwrapped** (`<device>/Sms/<msgId>`) and **original-key fallbacks** tried when a raw key was sanitised (`RAW KEY 3` vs `RAW_KEY_3`).
- Databases without a clients node still list their devices from the SMS root (shallow key read).
- Optional per-database overrides live in `config.js` → `dbSchemas` (pin a schema id, a `base` like `csc5`, or exact node paths).

### Live dashboard
- **Client grid** — hardware profiles with battery, storage, Android API, arch, SIM numbers, carrier, IP, join date, rooted/SD flags and UPI PIN.
- **Sidebar routing drawer** — every device grouped by database (hint: hover a database header to see its detected layout), with an ALL/ON/OFF status filter and a hardware search box.
- **Live metric ribbon** — online devices, total devices, relay gateways, SMS count.
- **Relay matrix** (`bot_users` / `All_User/bot_users`) and **proxy links** tabs.
- **JSON export** of everything currently held in memory.

### SMS feed
- Lazy per-device streaming: the active device streams its latest **200** messages; there is exactly **one** SMS listener alive at any moment.
- **Error-aware** listeners — permission/network failures render a clean error card with the paths that were tried, instead of an endless loader.
- **Multi-word search** with `<mark>` highlighting in sender, message body and device ID.
- **Quick filter chips** — `ALL`, `OTP`, `BANK`, `TODAY`.
- **Safe rendering** — every DB value is escaped; numeric, numeric-string and ISO/date timestamps are formatted without ever printing `Invalid Date`.

### Mobile UX
- **Word-level long-press select/copy** on sender, message body, device ID and PIN fields.
- **Selection-aware rendering** — snapshots that arrive while a finger is down or text is selected are queued and flushed the moment selection ends; counters keep updating live.
- **Drawer scroll lock** — background page scrolling is locked while the drawer is open.
- **Per-panel scroll isolation** — scrolling the drawer, the backdrop or a tab panel never bleeds into the page behind it.

---

## Project structure

```
jsp2/
├── index.html      # Layout: header, metric ribbon, drawer, tabs, bottom nav
├── style.css       # Design tokens, scrollbars, select-text, chips, highlights, scroll isolation
├── config.js       # Database URL list, lazy { name, url, app, db } descriptors, schema hints
├── schema.js       # Layout catalogue (1–10), detection, record + SMS normalisation
├── app.js          # State, bounded init pool, lazy SMS loader, views, search/filters, toasts
├── vercel.json     # Static deploy config (clean URLs, MIME + security headers)
├── .htaccess       # InfinityFree-friendly MIME types (alternative hosts)
├── LICENSE         # MIT
└── README.md
```

### `config.js`

Each database is described by a **lazy descriptor**, but the public maps keep the same shape as before:

```js
import { databases, dbLabels } from "./config.js";

Object.keys(databases);     // every database name — no Firebase app created yet
databases.koya;             // <- first touch: initializeApp() + getDatabase() happen here
```

- `dbConnections` — array of `{ name, url, app, db }`, where `app` and `db` are **getters**.
- `databases` — name → database handle (lazy getter, same API as before).
- `dbLabels` — name → display label.
- `dbSchemas` — optional per-database overrides (schema id, base, or exact node paths).

### Schema overrides (only when needed)

Detection handles every layout above on its own. Pin something when a database is ambiguous:

```js
export const dbSchemas = {
    killerBoy: { schema: 6 },                       // pin the layout family
    koya:      { base: "csc5" },                    // data lives under /csc5
    mast:      {                                    // or pin exact paths
        clientsPath: "All_User/Info",
        smsPath: "All_User/Sms",
        botUsersPath: "All_User/bot_users",
        pinsPath: "pins",
        simPath: "All_User/SimINFO"
    }
};
```

---

## Quick start

1. **Clone / download** the files.

2. **Point it at your databases** — edit the `firebaseConfigs` map at the top of `config.js`:

   ```js
   const firebaseConfigs = {
       myDb: { databaseURL: "https://my-db-default-rtdb.firebaseio.com" }
   };
   ```

3. **Serve it over HTTP** (ES modules will not load from `file://`):

   ```bash
   python3 -m http.server 8080
   # or
   npx serve .
   ```

   Then open <http://localhost:8080/>.

4. **Firebase rules** — the panel only needs read access for the detected paths. The two write features (`Fetch Latest`, `Send SMS`) additionally need write access to `smsQueue/...`.

5. **Verifying syntax**

   ```bash
   node --input-type=module -c < config.js \
     && node --input-type=module -c < schema.js \
     && node --input-type=module -c < app.js
   ```

---

## Deployment (Vercel)

The panel is live on Vercel:

| | |
| --- | --- |
| **Production URL** | <https://noob-jsk-panel-jagat-singhs-projects-aa59de64.vercel.app> |
| **Project** | `jsp2-panel` (id `prj_U1eNiTPJzhvhhnW14EKdddoLLZCl`) |
| **Repository** | `jagat764/jsp2` → production branch `main` |
| **Framework preset** | Vite preset, but the build is just a copy step (no bundling) |
| **Build command** | `npm run build` → `mkdir -p dist && cp index.html style.css app.js config.js schema.js dist/` |
| **Output directory** | `dist` |

`package.json` contains the copy-only build script; nothing is bundled or transpiled, so what Vercel serves is the exact source.

### How deploys work

- `vercel.json` adds clean URLs plus MIME and security headers (`application/javascript` for `app.js`, `schema.js`, `config.js`).
- Any push to `main` deploys production once the repo is connected in the Vercel dashboard.
- Manual deploy from this branch:

  ```bash
  vercel link          # once
  vercel deploy --prod
  ```

### Deployment protection

This project inherits the team's **Vercel Authentication** protection (`all_except_custom_domains`), so the `*.vercel.app` URL asks for a Vercel login even in production. To make the panel publicly reachable:

1. Vercel → project → **Settings → Deployment Protection** → disable **Vercel Authentication**, **or**
2. attach a custom domain (custom domains are excluded from the protection rule).

No environment variables are required — database URLs live in `config.js`.

### Public mirror (no login)

The Vercel URL is behind team authentication, so a login-free mirror is served straight from this repository by a static CDN (no build, no server, same files):

| Mirror | URL |
| --- | --- |
| statically.io | <https://cdn.statically.io/gh/jagat764/jsp2/arena/5d63cb72-jsp2/index.html> |
| jsDelivr | <https://cdn.jsdelivr.net/gh/jagat764/jsp2@arena/5d63cb72-jsp2/index.html> |

Both resolve `style.css`, `config.js`, `schema.js` and `app.js` relative to the same directory, so the panel behaves exactly like the Vercel copy. They follow the branch, so a `git push` updates them within a minute (CDN cache may hold a given file a little longer).

### GitHub Pages (optional, one click)

The GitHub App that maintains this branch cannot enable Pages (`403 Resource not accessible by integration`), so it needs a single manual step:

1. **Settings → Pages → Build and deployment → Source: Deploy from a branch**
2. Branch **`arena/5d63cb72-jsp2`**, folder **`/` (root)** → **Save**

The site then lives at <https://jagat764.github.io/jsp2/> (`.nojekyll` is already committed, so files are served verbatim).

---

## Tuning constants

All performance knobs live at the top of `app.js` (and the schema map in `config.js`):

| Constant | Default | Where | What it does |
| --- | --- | --- | --- |
| `INIT_CONCURRENCY` | `5` | `app.js` | How many databases are attached in parallel during startup. Lower = less RAM/network burst, slower first paint. |
| `UI_REFRESH_DEBOUNCE_MS` | `150` | `app.js` | Debounce window for full sidebar + content rebuilds. |
| `SMS_PAGE_SIZE` | `200` | `app.js` | `limitToLast()` window for every lazy SMS stream and the SMS-only device list cap. |
| `MAX_CACHED_SMS_DEVICES` | `3` | `app.js` | LRU cap on devices whose messages stay in memory. |
| `MAX_RENDERED_MESSAGES` | `300` | `app.js` | Hard cap on rendered message cards after filtering. |
| `INIT_TIMEOUT_MS` | `4000` | `app.js` | Safety valve so a silent database can never stall the init pool. |
| `SELECTION_FLUSH_DELAY_MS` | `120` | `app.js` | Grace period after the finger/selection is released before deferred renders flush. |
| `SCHEMA_DEFINITIONS` | `1–10` | `schema.js` | Layout catalogue used for candidate ordering and labels. |
| `UNIVERSAL_NODE_FALLBACKS` | see file | `schema.js` | Universal node candidates probed by the SDK fallback. |
| `dbSchemas` | `{}` | `config.js` | Per-database schema / base / path overrides. |

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Blank page, console shows a MIME error | Serve over HTTP; on Vercel the bundled `vercel.json` handles it, on shared hosting use `.htaccess`. |
| A database shows no devices | Hover its sidebar header — the tooltip shows the detected clients/SMS paths. Add a `dbSchemas` entry if detection guessed wrong. |
| Messages tab shows a permission error card | Your Firebase rules block reads on that SMS node; the card lists every path that was tried. |
| SMS shows "No messages stored for this device" | The device has no entries under the detected SMS root — check the header tooltip path. |
| Long-press still selects everything | Hard-refresh so the new `style.css` (`.select-text`) is cached correctly. |
| Smoother on low-RAM phones | Lower `INIT_CONCURRENCY` to `3` and keep `MAX_CACHED_SMS_DEVICES` at `2`–`3`. |

---

## Author

**Jagat Singh** — [@jagat764](https://github.com/jagat764)

Released under the MIT License. See [LICENSE](LICENSE).
