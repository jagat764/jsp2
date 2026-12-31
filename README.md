<div align="center">

<img src="assets/banner.png" alt="Noob_JSK Panel — Firebase Database Manager by Noob_JSK" width="100%">

<br>

**A mobile-first control panel for any number of Firebase Realtime Databases.**
Device inventory · SMS logs · relay gateways · proxy links — all live, all in one dark dashboard.

<br>

[![by Noob_JSK](https://img.shields.io/badge/crafted%20by-Noob__JSK-22d3ee?style=for-the-badge&labelColor=020617)](#-credits)
[![no build](https://img.shields.io/badge/build-none-0ea5e9?style=for-the-badge&labelColor=020617)](#-quick-start)
[![schemas 1–11](https://img.shields.io/badge/schemas-1%E2%80%9311-8b5cf6?style=for-the-badge&labelColor=020617)](#-schema-matrix)
[![unlimited DBs](https://img.shields.io/badge/databases-unlimited-10b981?style=for-the-badge&labelColor=020617)](#-linking-your-own-databases)
[![MIT](https://img.shields.io/badge/license-MIT-f59e0b?style=for-the-badge&labelColor=020617)](LICENSE)

[**Live panel**](https://noob-jsk-panel.vercel.app) · [**Report an issue**](https://github.com/jagat764/jsp2/issues)

</div>

---

## ✨ What it does

`Noob_JSK Panel` is plain **HTML + CSS + vanilla ES modules**. No bundler, no framework, no `npm install` — drop it on any static host and it talks straight to Firebase.

- **Bring your own databases.** The panel ships empty: paste one, two, three … **as many** Firebase RTDB URLs as you like — no cap — and it connects to them. Your list is remembered in `localStorage`.
- **Dead URLs never survive the paste.** Every pasted URL is probed first (one tiny `?shallow=true` read, 16 in parallel) and only databases that actually answer are linked — a 1800-line list of mixed live/dead hosts keeps just the live ones. **Re-check linked** prunes them again later.
- **Instant, database by database.** Each database paints the moment *its own* first data lands — nothing waits for the slowest URL, the pill shows `SYNC · 34/1800 DB`, and resolved layouts are cached for 12 h so a reload skips discovery.
- **Built for 1000+ URLs.** A browser cannot hold a WebSocket per database once the list runs into the hundreds, so above **24 links** the panel reads each database once over REST (no socket, no Firebase app) and keeps a **live window of up to 24 sockets** for the focused database and the busiest ones. Selecting any device promotes its database into that window automatically.
- **Schema-aware.** Every database is probed once and its *own* layout is resolved — nested `cscN` / numeric / named bases first, then `user_data` + `user_sms`, then `clients` + `messages`, then the `All_User` family — **11 layout families** supported, plus a per-database override map.
- **Lazy by design.** Firebase apps are created only when a database is first touched; initialisation runs in a bounded pool that scales from 5 up to 24 workers for big lists.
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
| **How many** | one, two, three … **as many as you need** — there is no upper limit |
| **Input** | one URL per line — paste a hundred at once if you like |
| **Accepted** | `*.firebaseio.com`, `*.firebasedatabase.app`, and local emulators (`localhost`, `127.0.0.1`) |
| **Forgiving** | a missing `https://`, a trailing `/`, or a copied `/.json` suffix is cleaned automatically |
| **Rejected** | non-Firebase hosts and duplicates (case-insensitive) — with the reason shown in the dialog |
| **Checked** | each URL is probed before linking (`/.json?shallow=true`): `200` → linked · `401/403` → linked but flagged *no read access* · `404`, `5xx`, DNS failure, 7 s timeout → **dropped** and never stored |
| **Progress** | a live `x / y checked · n live · m dead` bar while the sweep runs, with a **Stop** button |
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
| 11 | `<base>/All_User/Info` | `<base>/All_User/Sms` |

### Nested bases (`cscN`)

A whole family of panels keeps one instance per root key instead of putting the
devices at the root:

```
csc1/All_User/Info      csc5/All_User/Sms      csc10/All_User/SimINFO
9876543210/All_User/Info                        kisanPanel/clients
```

**Detection priority** — first match wins, and a database is only detected once:

| # | Looked for first | Example |
| --- | --- | --- |
| 1 | **nested base** — `cscN` → numeric ids → named keys | `csc5/All_User/Info`, `9876543210/All_User/Info`, `kisanPanel/clients` |
| 2 | `user_data` / `user_list` (+ `user_sms`) | `user_data` + `user_sms` |
| 3 | `clients` / `devices` (+ `messages`) | `clients` + `messages` |
| 4 | root `All_User` family, then schema hints | `All_User/Info` + `All_User/Sms` |
| 5 | bare `data` root | `data` |

Tier 1 runs **even when the root also exposes `clients` / `user_data` / `messages`**,
because these databases often keep a stray root node next to the real instance.
What a base has to prove depends on its key:

* **Instance keys** — `csc5`, `9876543210`, … are unambiguous, so a plain
  `clients` / `users` child inside them is enough.
* **Named keys** — a named root only qualifies when it really contains an
  `All_User` tree; otherwise it is used only as a *last resort* (after
  `user_data` and `clients`), which keeps `kisanPanel/clients` working without
  letting containers like `panel`, `backup` or `admin` hijack a database.

At most 8 instance keys and 4 named keys are probed, and `All_User`, `Info`,
`messages`, `device_commands`, `bot_users`, `version`, `stats`, … are never
treated as bases. A base only wins when it really answers with device records.
The first base that answers wins:

* `clients` → `<base>/All_User/Info` (or `DeviceInfo` / `Data` / `User`, or a plain
  `<base>/clients`), `sms` → `<base>/All_User/Sms`, sim sidecar →
  `<base>/All_User/SimINFO`.
* `bot_users` / `pins` usually stay at the *true* root, so those paths are pinned
  absolute (`/bot_users`) and are never moved under the base.
* `base /csc5 · nested` appears in the group tooltip and the layout cache keeps it,
  so the next boot skips discovery entirely.
* Detection stays cheap: one shallow read per attempted base, and databases whose
  root has no base-like keys (the common case) pay nothing extra.

On top of that: `SimINFO` / `simDetails` sidecars are merged into each card, `Info` / `DeviceInfo` / `Data` wrappers are flattened, `Sim1` / `sims` / `mobNo` number variants are unified, `batteryLevel` / `bettery` typos are tolerated, nested `Sms` wrappers are unwrapped, and `from` / `body` / `date` / `direction` aliases are mapped.

`SimINFO` labels in the `cscN` family are single strings — `"9876543210 - Airtel"`,
`"9876543210—Jio"` or a bare number — and are split with `parseSimLabel()`, so the
card shows the number and the carrier separately and `Sim1..Sim4` / `subID1..4` /
`dualSim` never leak the raw label.

SMS paths are tried in order — `<smsRoot>/<devId>` → the original raw key (`_cscOriginalKey`, `originalKey`, …) → normalised key variants (space → `_`, strip ` .-`, lower case, upper case) — and if every attempt fails the UI prints the exact list of paths it tried. The case variants matter because `cscN` panels lower-case every device id before writing `All_User/Sms/<id>`.

### Online / offline resolution

`resolveOnlineState()` (in `schema.js`) decides presence with a fixed precedence, so the ON/OFF filter, the counters and the green dots always agree:

1. **Status flags** — `status`, `Status`, `isOnline`, `online`, `active`, `connected`, `presence`. Any flag claiming online wins, so one stale `false` cannot hide a live device.
2. **Stale override** — if a device also carries a heartbeat (`lastSeen`, `lastOnline`, `lastPing`, `updatedAt`, …) older than `ONLINE_STALE_MS`, it is treated as offline and the tooltip reads `offline · stale status · seen 2h ago`.
3. **Heartbeat only** — no flag at all: online when the last heartbeat is inside the window, offline otherwise.
4. **Bare markers** — `clients/<id> = true` or `"online"` counts as online.

Registration-style fields (`joined`, `timestamp`, `date`) are deliberately *not* treated as heartbeats, so long-lived devices do not flicker offline.

---

## 🩺 Liveness check & instant loading

Pasting a huge list used to mean waiting on a hundred dead hosts. Now:

1. **Validate** — every line is parsed, cleaned (`https://` added, `/.json` stripped, trailing `/` removed) and de-duplicated against what is already linked.
2. **Probe** — each surviving URL gets one cheap REST read: `GET <url>/.json?shallow=true&print=silent`. 16 run at a time, 7 s each, cancelable at any moment.
   * `200` → **live**, linked and stored.
   * `401` / `403` → the database is real but its rules deny anonymous reads; it is linked and flagged `no read access`.
   * `404`, `5xx`, DNS failure, timeout → **dead**: never stored, never re-tried on reload, listed in the dialog.
3. **Show instantly** — after linking, connections are lazy descriptors and the init pool drains them with up to 24 workers. Each database renders its devices the moment *its own* snapshot arrives: the pill counts `SYNC · 34/1800 DB`, a strip above the grid shows how many databases have answered, and cards just keep appearing. Nothing waits for the slowest URL.
4. **Reload fast** — the resolved node paths are cached per URL for 12 h (`localStorage → noobJsk.matrix.layouts.v1`), so the next boot attaches listeners immediately instead of re-running schema discovery. If a cached layout later returns no devices, it is re-detected once and the listeners re-attach automatically. The cached payload carries its own version (`LAYOUT_CACHE_VERSION`), so a detection fix invalidates old entries without renaming the storage key.
5. **Keep it clean** — **Re-check linked** probes every linked database again and unlinks the dead ones (their listeners, cached data and cached layout go with them).

Untick **“Check every URL first”** if you would rather link a list without probing (the preference is remembered). Each linked row shows the last verdict: `live` or `no read access`.

---

## 📶 How a big list loads

| Links | Mode | What happens |
| --- | --- | --- |
| ≤ 24 | **Live streaming** | every database holds a realtime listener; the pill reads `LIVE SYNC · n DB` |
| > 24 | **Snapshot + live window** | each database is read once over REST (`/<clients>.json`, `/<SimINFO>.json`, bot users), 10 at a time, and paints as soon as its own reply lands. Up to **24** databases keep a realtime socket — the busiest ones plus whichever database you have a device selected in. The pill reads `24 LIVE · 1800 DB` (or `SNAPSHOT · n DB` if nothing is streaming) and **tapping it re-reads every snapshot**. |

Why: 1800 WebSocket connections is what used to freeze the tab half way through the list. The socket budget keeps memory flat, the sweep always finishes, and no database blocks another one.

Two more guards for very large exports:

- **Render caps** — the grid and the sidebar draw at most **1200** rows each and say `Showing the first 1200 of 5400 devices — use search or the ON/OFF pills to narrow`. Nothing is lost: search, filters and the SMS view still see every device.
- **Cached normalisation** — records are normalised once per database revision instead of on every repaint, and counter refreshes are coalesced (200 ms) so a 300-reply sweep cannot starve the UI thread.

---

## ⚡ Tuning constants

Everything lives at the top of `app.js` / `config.js`:

| Constant | Default | Meaning |
| --- | --- | --- |
| `ONLINE_STALE_MS` | `30 min` | heartbeat age after which a device counts as offline |
| `INIT_CONCURRENCY` | `5` | worker floor for the init pool |
| `INIT_CONCURRENCY_MAX` | `24` | ceiling the pool scales to for big lists (`ceil(queue / 25)`, bounded) |
| `INIT_TIMEOUT_MS` | `4000` | safety valve so one slow database cannot block progress reporting |
| `PROBE_CONCURRENCY` | `16` | URLs probed in parallel when linking / re-checking |
| `PROBE_TIMEOUT_MS` | `7000` | per-URL liveness ceiling before it counts as dead |
| `LAYOUT_CACHE_TTL_MS` | `12 h` | how long a resolved schema layout is reused before detection runs again |
| `LIVE_STREAM_LIMIT` | `24` | at or below this many links everything streams live |
| `MAX_LIVE_STREAMS` | `24` | socket budget for bigger lists (focused database always included) |
| `SNAPSHOT_CONCURRENCY` | `10` | REST snapshots in flight while loading a big list |
| `SNAPSHOT_TIMEOUT_MS` | `12000` | per-database REST ceiling — a dead host can never stall the sweep |
| `METRICS_THROTTLE_MS` | `200` | coalescing window for the dashboard counters |
| `MAX_RENDERED_DEVICE_CARDS` | `1200` | grid render cap before the “first n of m” notice |
| `MAX_RENDERED_DEVICE_ROWS` | `1200` | sidebar render cap |
| `SMS_PAGE_SIZE` | `200` | `limitToLast()` window per streamed device |
| `MAX_CACHED_SMS_DEVICES` | `3` | LRU cap on per-device SMS caches |
| `MAX_RENDERED_MESSAGES` | `300` | hard cap on rendered message cards |
| `UI_REFRESH_DEBOUNCE_MS` | `150` | debounce window for full DOM rebuilds |
| `UI_REFRESH_DEBOUNCE_LARGE_MS` | `600` | wider coalescing window while 40+ databases are still streaming in |
| `SCAN_STRIP_MIN_DB` | `12` | show the “still streaming” strip above the grid from this many databases |
| `SELECTION_FLUSH_DELAY_MS` | `120` | grace period after the finger is lifted |

---

## 🧪 Tests

The panel is exercised with a jsdom harness and stubbed Firebase SDK (kept out of the repo):

| Suite | Result |
| --- | --- |
| Config + database manager (URL parsing, dedupe, no-cap bulk add, persistence, teardown) | **36 / 36** |
| Liveness probe, batch parser, layout cache (verdicts, concurrency, cancel, TTL) | **38 / 38** |
| Add-with-check UI (dead pruning, locked flagging, Stop, re-check, progressive render, cache repair) | **45 / 45** |
| Add / unlink databases in the live UI (empty state, listeners attach, teardown, reload) | **41 / 41** |
| Online / offline presence and filters | **51 / 51** |
| Core panel regression (detection, lazy SMS, selection, drawer, filters) | **49 / 49** |
| Same suite with REST blocked (SDK fallback path) | **5 / 5** |
| Big-list behaviour (bounded sockets, REST snapshots, focus promotion, render caps) | **20 / 20** |
| Nested-base detection (`cscN` / numeric / named bases, sim labels, SMS aliases) | **72 / 72** |
| Detection priority (nested → `user_data` → `clients`, decoy roots ignored) | **39 / 39** |
| Mixed flat + nested databases (priority, stale cache dropped, lazy SMS, one listener) | **19 / 19** |
| 30 nested databases in snapshot mode (nested REST paths, 24-stream window) | **7 / 7** |

Static syntax check: `node --input-type=module -c < config.js && node --input-type=module -c < schema.js && node --input-type=module -c < app.js`.

---

## 🛠 Repo layout

```
index.html      shell, header/drawer, database-manager dialog
style.css       dark UI, modal, database rows, credit chips
config.js       database registry: URL validation, liveness probe, unlimited list, layout cache, localStorage, lazy getters
schema.js       layout catalogue (schemas 1–11), detection + nested bases, normalisation helpers
app.js          listeners, REST snapshots, live-window budget, lazy SMS, rendering, db manager UI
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
