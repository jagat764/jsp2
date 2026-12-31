import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";

// ════════════════════════════════════════════════════════════
//  NOOB_JSK PANEL — database registry
//  Crafted by Noob_JSK
// ════════════════════════════════════════════════════════════
//
//  There are NO pre-baked database URLs any more. Every Firebase
//  Realtime Database the panel talks to is added by the user from the
//  front-end ("＋ Add DB" in the header) and remembered in localStorage,
//  so the panel ships empty and only ever connects to what you give it.
//
//  Rules:
//    • no upper limit — link as many databases as you need
//    • only http(s) URLs that look like a Firebase RTDB host
//      (*.firebaseio.com, *.firebasedatabase.app, or a local emulator)
//    • duplicates are rejected case-insensitively
//
// Kept for backwards compatibility: there is no cap any more.
export const MAX_DATABASES = Infinity;
export const STORAGE_KEY = 'noobJsk.matrix.databases.v1';

// ─── OPTIONAL: HARD-CODED DATABASES ───
// Leave empty to rely fully on the UI. If you would rather pin a database
// into the build, add an entry here — it shows up next to the user ones:
//
//   export const firebaseConfigs = {
//       myPanel: { databaseURL: "https://my-panel-default-rtdb.firebaseio.com" }
//   };
export const firebaseConfigs = {};

// ─── LIVE REGISTRY ───
export const dbConnections = [];      // every linked database descriptor
export const databases = {};          // name -> lazy database handle
export const dbLabels = {};           // name -> display label
const customNames = new Set();        // names that came from the UI

const FIREBASE_HOST = /(^|\.)(firebaseio\.com|firebasedatabase\.app)$/i;
const EMULATOR_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0'];
const NAME_FALLBACK = 'database';

function sanitiseName(value) {
    const cleaned = String(value || '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^-+|-+$/g, '');
    return cleaned || NAME_FALLBACK;
}

function uniqueName(base) {
    const root = sanitiseName(base);
    if (!dbLabels[root]) return root;
    let index = 2;
    while (dbLabels[`${root}-${index}`]) index += 1;
    return `${root}-${index}`;
}

// "https://killer-boy-3eac3-default-rtdb.firebaseio.com" -> "killer-boy-3eac3"
function projectLabelFromHost(host) {
    const first = String(host || '').split('.')[0];
    return sanitiseName(first.replace(/-default-rtdb$/i, '').replace(/-default$/i, ''));
}

export function normaliseUrl(value) {
    return String(value || '').trim().replace(/\/+$/, '').toLowerCase();
}

// ─── URL VALIDATION ───
// Returns { url, host, label } for a usable database URL, or { error }.
export function parseDatabaseUrl(raw) {
    if (typeof raw !== 'string') return { error: 'Not a text value' };

    let value = raw.trim();
    if (!value) return { error: 'Empty value' };
    value = value.replace(/\s+/g, '');
    if (/^\/\//.test(value)) value = `https:${value}`;
    if (!/^https?:\/\//i.test(value)) value = `https://${value}`;

    let parsed;
    try {
        parsed = new URL(value);
    } catch (error) {
        return { error: 'Not a valid URL' };
    }

    if (!/^https?:$/i.test(parsed.protocol)) return { error: 'Only http(s) URLs are supported' };
    if (!parsed.hostname) return { error: 'Missing host name' };

    const host = parsed.hostname.toLowerCase();
    const isEmulator = EMULATOR_HOSTS.includes(host);
    if (!FIREBASE_HOST.test(host) && !isEmulator) {
        return { error: `${host} is not a Firebase Realtime Database host` };
    }

    // Strip a trailing /.json, which people copy straight from REST calls.
    if (/\/\.json$/i.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(/\/\.json$/i, '');
    }

    const path = parsed.pathname.replace(/\/+$/, '');
    const url = `${parsed.protocol}//${parsed.host}${path}${parsed.search}`;

    return { url, host, label: projectLabelFromHost(host) };
}

// ─── CONNECTION DESCRIPTORS (lazy) ───
// Each descriptor keeps the original `{ name, url, app, db }` shape, but `app`
// and `db` are lazy getters: the Firebase app is only created the first time the
// entry is actually touched. Linking hundreds of databases allocates zero apps
// until the bounded init pool reaches them.
function makeConnection({ name, url, custom = false }) {
    let appInstance = null;
    let dbInstance = null;

    const connection = {
        name,
        url,
        config: { databaseURL: url },
        get isCustom() { return custom; },
        get app() {
            if (!appInstance) {
                appInstance = initializeApp(connection.config, name);   // unique app name per URL
            }
            return appInstance;
        },
        get db() {
            if (!dbInstance) {
                dbInstance = getDatabase(connection.app);
            }
            return dbInstance;
        },
        // Tear the SDK app down — only if it was ever created.
        dispose() {
            const app = appInstance;
            appInstance = null;
            dbInstance = null;
            if (!app) return Promise.resolve();
            try {
                return Promise.resolve(deleteApp(app)).catch(error => {
                    console.warn(`[${name}] deleteApp failed:`, error && error.message ? error.message : error);
                });
            } catch (error) {
                console.warn(`[${name}] deleteApp threw:`, error && error.message ? error.message : error);
                return Promise.resolve();
            }
        }
    };

    dbConnections.push(connection);
    dbLabels[name] = name;
    Object.defineProperty(databases, name, {
        enumerable: true,
        configurable: true,
        get() { return connection.db; }
    });
    if (custom) customNames.add(name);

    return connection;
}

// ─── ADD / REMOVE ───
// `input` may be a string (newline / comma / semicolon separated) or an array.
// Returns { added, skipped } so the UI can explain itself. There is no cap.
export function addDatabaseUrls(input, { persist = true } = {}) {
    const entries = Array.isArray(input)
        ? input
        : String(input ?? '').split(/[\r\n,;]+/);

    const result = { added: [], skipped: [], limitReached: false, persisted: true };

    for (const entry of entries) {
        const raw = String(entry ?? '').trim();
        if (!raw) continue;

        const parsed = parseDatabaseUrl(raw);
        if (parsed.error) {
            result.skipped.push({ input: raw, reason: parsed.error });
            continue;
        }

        const alreadyLinked = dbConnections.some(connection => normaliseUrl(connection.url) === normaliseUrl(parsed.url));
        if (alreadyLinked) {
            result.skipped.push({ input: raw, reason: 'Already linked' });
            continue;
        }

        const connection = makeConnection({
            name: uniqueName(parsed.label),
            url: parsed.url,
            custom: true
        });
        result.added.push(connection);
    }

    if (persist && result.added.length > 0) {
        // With an unlimited list the browser quota is the only real ceiling, so
        // report it instead of failing silently.
        result.persisted = saveCustomDatabases();
    }
    return result;
}

export function removeConnection(name, { persist = true } = {}) {
    const index = dbConnections.findIndex(connection => connection.name === name);
    if (index === -1) return false;

    const [connection] = dbConnections.splice(index, 1);
    delete databases[name];
    delete dbLabels[name];
    customNames.delete(name);

    if (persist) saveCustomDatabases();

    // Fire and forget — the caller re-renders immediately.
    const disposed = typeof connection.dispose === 'function' ? connection.dispose() : null;
    if (disposed && typeof disposed.catch === 'function') disposed.catch(() => {});
    return true;
}

export function listConnections() {
    return dbConnections.slice();
}

export function countDatabases() {
    return dbConnections.length;
}

// ─── PERSISTENCE (localStorage) ───
function safeStorage() {
    try {
        if (typeof localStorage === 'undefined' || !localStorage) return null;
        return localStorage;
    } catch (error) {
        return null;   // private mode / blocked storage
    }
}

export function saveCustomDatabases() {
    const storage = safeStorage();
    if (!storage) return false;
    try {
        const payload = dbConnections
            .filter(connection => connection.isCustom)
            .map(connection => ({ name: connection.name, url: connection.url }));
        storage.setItem(STORAGE_KEY, JSON.stringify(payload));
        return true;
    } catch (error) {
        console.warn('[db] could not persist database list:', error && error.message ? error.message : error);
        return false;
    }
}

export function loadStoredDatabases() {
    const storage = safeStorage();
    if (!storage) return { added: [], skipped: [], limitReached: false };

    let stored = null;
    try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return { added: [], skipped: [], limitReached: false };
        stored = JSON.parse(raw);
    } catch (error) {
        console.warn('[db] stored database list is unreadable:', error && error.message ? error.message : error);
        return { added: [], skipped: [], limitReached: false };
    }

    if (!Array.isArray(stored) || stored.length === 0) return { added: [], skipped: [], limitReached: false };

    const urls = stored
        .map(item => (typeof item === 'string' ? item : item && item.url))
        .filter(Boolean);

    return addDatabaseUrls(urls, { persist: false });
}

export function forgetStoredDatabases() {
    const storage = safeStorage();
    if (!storage) return;
    try { storage.removeItem(STORAGE_KEY); } catch (error) { /* ignore */ }
}

// ════════════════════════════════════════════════════════════
// ─── LIVENESS CHECK (add-time auto-prune) ───
// ════════════════════════════════════════════════════════════
// Every URL is probed with one tiny shallow REST read before it is linked, so
// a pasted list of 1800 hosts keeps only the ones that actually answer. Dead
// hosts are never written to localStorage.
//
//   live    HTTP 200 → the database exists and is readable
//   locked  HTTP 401/403 → the database exists but its rules deny anonymous
//           reads; it stays linked (it is not dead) but can show no data
//   dead    DNS/network failure, timeout, 404, 5xx → dropped
export const PROBE_TIMEOUT_MS = 7000;    // per-URL ceiling
export const PROBE_CONCURRENCY = 16;     // parallel probes

export function probeEndpoint(url) {
    const base = String(url || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    return `${base}/.json?shallow=true&print=silent`;
}

// Returns { url, status: 'live'|'locked'|'dead', httpStatus, reason }.
export async function probeDatabaseUrl(url, { timeoutMs = PROBE_TIMEOUT_MS, fetchImpl = null, signal = null } = {}) {
    const endpoint = probeEndpoint(url);
    if (!endpoint) return { url, status: 'dead', httpStatus: 0, reason: 'Empty URL' };

    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) return { url, status: 'dead', httpStatus: 0, reason: 'fetch() unavailable' };

    const budgetMs = Math.max(250, Number(timeoutMs) || PROBE_TIMEOUT_MS);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const forwardAbort = () => { if (controller) controller.abort(); };
    const outerSignal = signal && typeof signal.addEventListener === 'function' ? signal : null;
    if (outerSignal && controller) {
        if (outerSignal.aborted) controller.abort();
        else outerSignal.addEventListener('abort', forwardAbort, { once: true });
    }

    // The race guarantees this function always settles, even if a browser (or a
    // proxy) leaves the request hanging without honouring the abort signal.
    let timer = null;
    const watchdog = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            if (controller) controller.abort();
            reject(Object.assign(new Error('probe timeout'), { name: 'AbortError' }));
        }, budgetMs);
    });

    try {
        const response = await Promise.race([
            doFetch(endpoint, {
                cache: 'no-store',
                headers: { Accept: 'application/json' },
                signal: controller ? controller.signal : undefined
            }),
            watchdog
        ]);
        const httpStatus = response && typeof response.status === 'number' ? response.status : 0;
        if (response && (response.ok || httpStatus === 200)) {
            return { url, status: 'live', httpStatus };
        }
        if (httpStatus === 401 || httpStatus === 403) {
            return { url, status: 'locked', httpStatus, reason: 'read access denied' };
        }
        if (httpStatus === 404) return { url, status: 'dead', httpStatus, reason: 'database not found' };
        if (httpStatus === 0) return { url, status: 'dead', httpStatus, reason: 'no response' };
        return { url, status: 'dead', httpStatus, reason: `HTTP ${httpStatus}` };
    } catch (error) {
        const name = error && error.name;
        if (outerSignal && outerSignal.aborted) return { url, status: 'dead', httpStatus: 0, reason: 'cancelled' };
        if (name === 'AbortError') return { url, status: 'dead', httpStatus: 0, reason: `no reply in ${Math.max(1, Math.round(budgetMs / 1000))}s` };
        return { url, status: 'dead', httpStatus: 0, reason: 'unreachable' };
    } finally {
        if (timer) clearTimeout(timer);
        if (outerSignal) outerSignal.removeEventListener('abort', forwardAbort);
    }
}

// Splits a pasted blob into usable URLs, already de-duplicated against the
// registry and against itself. Invalid entries are returned, not thrown.
export function parseDatabaseUrls(input) {
    const entries = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[\r\n,;]+/);
    const seen = new Set();
    const out = { entries: [], invalid: [], duplicates: [] };

    for (const entry of entries) {
        const value = String(entry == null ? '' : entry).trim();
        if (!value) continue;

        const parsed = parseDatabaseUrl(value);
        if (parsed.error) {
            out.invalid.push({ input: value, reason: parsed.error });
            continue;
        }
        const key = normaliseUrl(parsed.url);
        const existing = dbConnections.find(connection => normaliseUrl(connection.url) === key);
        if (existing) {
            out.duplicates.push({ input: value, url: parsed.url, reason: 'Already linked', name: existing.name });
            continue;
        }
        if (seen.has(key)) {
            out.duplicates.push({ input: value, url: parsed.url, reason: 'Repeated in this batch' });
            continue;
        }
        seen.add(key);
        out.entries.push({ url: parsed.url, label: parsed.label, input: value });
    }

    return out;
}

// Probes a whole batch with a bounded pool and reports progress per URL.
// `onProgress({ done, total, live, locked, dead, url, status, reason })` is
// called after every single verdict, so the dialog can update live.
export async function probeDatabaseUrls(entries, {
    concurrency = PROBE_CONCURRENCY,
    timeoutMs = PROBE_TIMEOUT_MS,
    fetchImpl = null,
    signal = null,
    onProgress = null
} = {}) {
    const list = (entries || [])
        .map(entry => (typeof entry === 'string' ? { url: entry } : entry))
        .filter(entry => entry && entry.url)
        .map((entry, index) => ({ ...entry, index }));

    const queue = [...list];
    const live = [];
    const locked = [];
    const dead = [];
    const total = queue.length;
    let done = 0;

    const cancelled = () => !!(signal && signal.aborted);
    const workerCount = Math.max(1, Math.min(Math.max(1, Number(concurrency) || 1), total || 1));

    const worker = async () => {
        while (queue.length > 0) {
            if (cancelled()) return;
            const entry = queue.shift();
            let verdict;
            try {
                verdict = await probeDatabaseUrl(entry.url, { timeoutMs, fetchImpl, signal });
            } catch (error) {
                verdict = { url: entry.url, status: 'dead', httpStatus: 0, reason: 'probe failed' };
            }
            const bucket = verdict.status === 'live' ? live : (verdict.status === 'locked' ? locked : dead);
            bucket.push({ ...entry, ...verdict });
            done += 1;
            if (typeof onProgress === 'function') {
                try {
                    onProgress({
                        done, total,
                        live: live.length, locked: locked.length, dead: dead.length,
                        url: entry.url, status: verdict.status, reason: verdict.reason || ''
                    });
                } catch (error) { /* a broken listener must not stop the sweep */ }
            }
        }
    };

    if (total > 0) await Promise.all(Array.from({ length: workerCount }, worker));

    const byIndex = (a, b) => a.index - b.index;
    live.sort(byIndex); locked.sort(byIndex); dead.sort(byIndex);

    return { live, locked, dead, total, checked: done, cancelled: cancelled() };
}

// ════════════════════════════════════════════════════════════
// ─── LAYOUT CACHE (instant re-render after a reload) ───
// ════════════════════════════════════════════════════════════
// Without this every database needs 2–6 REST discovery reads before its first
// listener attaches — barely noticeable for 3 databases, minutes for 1800.
// The resolved paths are cached per URL (12h) so a reload attaches listeners
// immediately and data appears straight away.
export const LAYOUT_CACHE_KEY = 'noobJsk.matrix.layouts.v1';
export const LAYOUT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
// The payload carries its own version, so a detection fix invalidates cached
// layouts WITHOUT renaming the storage key. Old entries simply stop matching.
export const LAYOUT_CACHE_VERSION = 2;

function readLayoutStore() {
    const storage = safeStorage();
    if (!storage) return {};
    try {
        const raw = storage.getItem(LAYOUT_CACHE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
        return {};
    }
}

function writeLayoutStore(store) {
    const storage = safeStorage();
    if (!storage) return false;
    try {
        storage.setItem(LAYOUT_CACHE_KEY, JSON.stringify(store));
        return true;
    } catch (error) {
        return false;   // quota — the cache is a nicety, never a requirement
    }
}

// Only the paths are cached: device key lists can run to hundreds of entries
// per database and would blow the storage quota on a large list.
function cacheableLayout(layout) {
    if (!layout || typeof layout !== 'object') return null;
    const pick = value => (value ? String(value) : null);
    const clientsPath = pick(layout.clientsPath);
    // A layout without a clients node needs the live discovery pass to seed the
    // SMS device list, so it is not worth caching.
    if (!clientsPath) return null;
    return {
        v: LAYOUT_CACHE_VERSION,
        base: pick(layout.base) || '',
        clientsPath,
        smsPath: pick(layout.smsPath),
        botUsersPath: pick(layout.botUsersPath),
        pinsPath: pick(layout.pinsPath),
        simPath: pick(layout.simPath),
        schemaId: Number(layout.schemaId) || null,
        nestedBase: !!layout.nestedBase,
        source: layout.source || 'defaults'
    };
}

export function writeCachedLayout(url, layout, { now = Date.now() } = {}) {
    const key = normaliseUrl(url);
    const cached = cacheableLayout(layout);
    if (!key || !cached) return false;
    const store = readLayoutStore();
    store[key] = { at: now, layout: cached };
    return writeLayoutStore(store);
}

export function readCachedLayout(url, { now = Date.now(), ttlMs = LAYOUT_CACHE_TTL_MS } = {}) {
    const key = normaliseUrl(url);
    if (!key) return null;
    const entry = readLayoutStore()[key];
    if (!entry || !entry.layout || typeof entry.layout !== 'object') return null;
    const at = Number(entry.at) || 0;
    if (!at || now - at > ttlMs || now - at < -60000) return null;
    if (Number(entry.layout.v) !== LAYOUT_CACHE_VERSION) return null;   // stale detection
    const cached = cacheableLayout(entry.layout);
    if (!cached) return null;
    return {
        ...cached,
        deviceKeys: null,
        smsDeviceKeys: null,
        simMerged: true,
        fromCache: true,
        cachedAt: at,
        source: cached.source || 'cache'
    };
}

export function forgetCachedLayout(url) {
    const key = normaliseUrl(url);
    if (!key) return false;
    const store = readLayoutStore();
    if (!(key in store)) return false;
    delete store[key];
    writeLayoutStore(store);
    return true;
}

export function clearLayoutCache() {
    const storage = safeStorage();
    if (!storage) return false;
    try { storage.removeItem(LAYOUT_CACHE_KEY); return true; } catch (error) { return false; }
}

// Drops cache entries for databases that are no longer linked.
export function pruneLayoutCache() {
    const store = readLayoutStore();
    const live = new Set(dbConnections.map(connection => normaliseUrl(connection.url)));
    let removed = 0;
    Object.keys(store).forEach(key => {
        if (!live.has(key)) { delete store[key]; removed += 1; }
    });
    if (removed > 0) writeLayoutStore(store);
    return removed;
}

// ─── BACKWARD-COMPATIBLE HELPERS ───
export function getConnection(name) {
    return dbConnections.find(connection => connection.name === name) || null;
}

export function getDb(name) {
    const connection = getConnection(name);
    return connection ? connection.db : null;
}

// ─── SCHEMA HINTS (optional, per database) ───
// Every database is auto-detected at startup (see schema.js): the panel reads the
// root key list shallowly, then resolves the real nodes:
//
//   All_User/Info | All_Users/DeviceInfo | user_data | clients | devices …
//   All_User/Sms  | All_Users/SMS        | user_sms  | messages …
//   SimINFO / simDetails sidecars next to info-style roots
//
// Nested bases (`/csc5/All_User/Info`, `/9876543210/All_User/Info`, …) are found
// automatically: when the root holds no device node the detector looks one level
// down and pins `base` for you.
//
// You only need an entry here when a database needs help. All fields are optional:
//
//   export const dbSchemas = {
//       // pin the layout family (1–11, see schema.js SCHEMA_DEFINITIONS)
//       myPanel: { schema: 6 },
//
//       // data lives under a base prefix (/csc5, /5, …)
//       otherPanel: { base: "csc5" },
//
//       // or pin the exact paths (skips detection entirely)
//       thirdPanel: {
//           base: "",
//           clientsPath: "All_User/Info",
//           smsPath: "All_User/Sms",
//           botUsersPath: "All_User/bot_users",
//           pinsPath: "pins",
//           simPath: "All_User/SimINFO"
//       }
//   };
export const dbSchemas = {};

// ─── BOOT: hard-coded entries, then whatever the user saved earlier ───
for (const [name, config] of Object.entries(firebaseConfigs)) {
    if (config && config.databaseURL) makeConnection({ name, url: config.databaseURL, custom: false });
}

loadStoredDatabases();
