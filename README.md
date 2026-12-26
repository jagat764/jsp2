<div align="center">

<img src="assets/banner.png" alt="Matrix Command — Firebase Database Manager by Noob_JSK" width="100%">

<br>

**A mobile-first control panel for any number of Firebase Realtime Databases.**
Device inventory · SMS logs · relay gateways · proxy links — all live, all in one dark dashboard.

<br>

[![by Noob_JSK](https://img.shields.io/badge/crafted%20by-Noob__JSK-22d3ee?style=for-the-badge&labelColor=020617)](#-credits)
[![no build](https://img.shields.io/badge/build-none-0ea5e9?style=for-the-badge&labelColor=020617)](#-quick-start)
[![schemas 1–10](https://img.shields.io/badge/schemas-1%E2%80%9310-8b5cf6?style=for-the-badge&labelColor=020617)](#-schema-matrix)
[![max 100 DBs](https://img.shields.io/badge/databases-up%20to%20100-10b981?style=for-the-badge&labelColor=020617)](#-linking-your-own-databases)
[![MIT](https://img.shields.io/badge/license-MIT-f59e0b?style=for-the-badge&labelColor=020617)](LICENSE)

[**Live panel**](https://noob-jsk-panel.vercel.app) · [**Report an issue**](https://github.com/jagat764/jsp2/issues)

</div>

---

## ✨ What it does

`Matrix Command` is plain **HTML + CSS + vanilla ES modules**. No bundler, no framework, no `npm install` — drop it on any static host and it talks straight to Firebase.

- **Bring your own databases.** The panel ships empty: paste one, two, three … up to **100** Firebase RTDB URLs and it connects to them. Your list is remembered in `localStorage`.
- **Schema-aware.** Every database is probed once and its *own* layout is resolved (`clients` + `messages`, `All_User/Info` + `All_User/Sms`, `All_Users/DeviceInfo`, `user_data` + `user_sms`, …) — **10 layout families** supported, plus a per-database override map.
- **Lazy by design.** Firebase apps are created only when a database is first touched; only 5 databases initialise in parallel.
- **SMS on demand.** Nothing streams at boot. One SMS listener at a time, `limitToLast(200)`, with an LRU of 3 devices and clean `off()` teardown when you switch.
- **Built for cheap Androids.** Debounced DOM rebuilds that pause while you are selecting text, drawer scroll isolation, native word-level copy/paste, and a hard cap of 300 rendered message cards.
- **Offline-tolerant detection.** REST `?shallow=true` first; if REST is blocked, an SDK `probeFirstChild` fallback takes over.
- **Honest presence.** ON / OFF understands `status: true`, `Status: "true"`, `isOnline: 1`, `"online"` / `"avl"` / `"yes"` strings, bare `clients/<id> = true` markers and heartbeat-only records (`lastSeen`, `updatedAt`, …). A heartbeat older than 30 minutes overrides a stale `status: true`, and each device's tooltip says which rule decided.

---

## 🚀 Quick start

```bash
git clone https://github.com/jagat764/jsp2.git
cd jsp2
python3 -m http.server 8080     # or: npm start
# open http://localhost:8080
```

Then hit **＋ ADD DB** in the header and paste your database URL. That's it — there is nothing to configure, build or install.

> Prefer a hosted copy? Open the [live panel](https://noob-jsk-panel.vercel.app).

---

## ➕ Linking your own databases

The repository contains **no hard-coded database URLs** any more — every connection is yours.

| | |
| --- | --- |
| **Where** | `＋ ADD DB` in the header, `Link database` in the drawer, or the empty-state button |
| **How many** | one, two, three … up to **100** at a time (the running total is capped at 100) |
| **Input** | one URL per line — paste a hundred at once if you like |
| **Accepted** | `*.firebaseio.com`, `*.firebasedatabase.app`, and local emulators (`localhost`, `127.0.0.1`) |
| **Forgiving** | a missing `https://`, a trailing `/`, or a copied `/.json` suffix is cleaned automatically |
| **Rejected** | non-Firebase hosts, duplicates (case-insensitive), anything past the 100 cap — with the reason shown in the dialog |
| **Stored** | `localStorage → noobJsk.matrix.databases.v1` — stays in *your* browser, never uploaded |
| **Removed** | the 🗑 button per row (listeners are `off()`-ed and cached data dropped) or **Unlink all** |

Every linked database is named after its project id (`https://killer-boy-3eac3-default-rtdb.firebaseio.com` → `killer-boy-3eac3`), auto-detected, and merged into the same live dashboard.

Need to pin a layout or hard-code a database in the build? Edit `config.js`:

```js
export const firebaseConfigs = {
    myPanel: { databaseURL: "https://my-panel-default-rtdb.firebaseio.com" }
};

export const dbSchemas = {
    myPanel: { schema: 6 },                                  // pin a layout family
    otherPanel: { base: "csc5" },                            // data under /csc5
    thirdPanel: { clientsPath: "All_User/Info",              // or pin exact paths
                  smsPath: "All_User/Sms",
                  simPath: "All_User/SimINFO" }
};
```

---

## 🧩 Schema matrix

Auto-detected from a single shallow read of the database root; the `source` is reported in the console (`rest`, `sdk`, `hint` or `defaults`).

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

On top of that: `SimINFO` / `simDetails` sidecars are merged into each card, `Info` / `DeviceInfo` / `Data` wrappers are flattened, `Sim1` / `sims` / `mobNo` number variants are unified, `batteryLevel` / `bettery` typos are tolerated, nested `Sms` wrappers are unwrapped, and `from` / `body` / `date` / `direction` aliases are mapped.

SMS paths are tried in order — `<smsRoot>/<devId>` → the original raw key → normalised key variants (space → `_`, strip ` .-`) — and if every attempt fails the UI prints the exact list of paths it tried.

### Online / offline resolution

`resolveOnlineState()` (in `schema.js`) decides presence with a fixed precedence, so the ON/OFF filter, the counters and the green dots always agree:

1. **Status flags** — `status`, `Status`, `isOnline`, `online`, `active`, `connected`, `presence`. Any flag claiming online wins, so one stale `false` cannot hide a live device.
2. **Stale override** — if a device also carries a heartbeat (`lastSeen`, `lastOnline`, `lastPing`, `updatedAt`, …) older than `ONLINE_STALE_MS`, it is treated as offline and the tooltip reads `offline · stale status · seen 2h ago`.
3. **Heartbeat only** — no flag at all: online when the last heartbeat is inside the window, offline otherwise.
4. **Bare markers** — `clients/<id> = true` or `"online"` counts as online.

Registration-style fields (`joined`, `timestamp`, `date`) are deliberately *not* treated as heartbeats, so long-lived devices do not flicker offline.

---

## ⚡ Tuning constants

Everything lives at the top of `app.js` / `config.js`:

| Constant | Default | Meaning |
| --- | --- | --- |
| `MAX_DATABASES` | `100` | hard cap on linked databases |
| `ONLINE_STALE_MS` | `30 min` | heartbeat age after which a device counts as offline |
| `INIT_CONCURRENCY` | `5` | databases initialised in parallel |
| `INIT_TIMEOUT_MS` | `4000` | safety valve so the init pool never stalls |
| `SMS_PAGE_SIZE` | `200` | `limitToLast()` window per streamed device |
| `MAX_CACHED_SMS_DEVICES` | `3` | LRU cap on per-device SMS caches |
| `MAX_RENDERED_MESSAGES` | `300` | hard cap on rendered message cards |
| `UI_REFRESH_DEBOUNCE_MS` | `150` | debounce window for full DOM rebuilds |
| `SELECTION_FLUSH_DELAY_MS` | `120` | grace period after the finger is lifted |

---

## 🧪 Tests

The panel is exercised with a jsdom harness and stubbed Firebase SDK (kept out of the repo):

| Suite | Result |
| --- | --- |
| Config + database manager (URL parsing, dedupe, 100 cap, persistence, teardown) | **33 / 33** |
| Add / unlink databases in the live UI (empty state, listeners attach, teardown, reload) | **36 / 36** |
| Core panel regression (detection, lazy SMS, selection, drawer, filters) | **49 / 49** |
| Same suite with REST blocked (SDK fallback path) | **5 / 5** |

Static syntax check: `node --input-type=module -c < config.js && node --input-type=module -c < schema.js && node --input-type=module -c < app.js`.

---

## 🛠 Repo layout

```
index.html      shell, header/drawer, database-manager dialog
style.css       dark UI, modal, database rows, credit chips
config.js       database registry: URL validation, 1–100 cap, localStorage, lazy getters
schema.js       layout catalogue (schemas 1–10), detection, normalisation helpers
app.js          listeners, bounded init pool, lazy SMS, rendering, db manager UI
vercel.json     clean URLs + MIME/security headers
package.json    copy-only build script (npm start / npm run build)
assets/         README banner
```

---

## ⭐ Credits

<div align="center">

**Crafted by [Noob_JSK](https://github.com/jagat764)**

If this panel saves you time, a ⭐ on the repo is the whole tip jar.

</div>

Built on the shoulders of [Firebase Realtime Database](https://firebase.google.com/docs/database), [Tailwind CSS](https://tailwindcss.com) and [Material Icons](https://fonts.google.com/icons).

---

## 📄 License

[MIT](LICENSE) © 2026 Noob_JSK
