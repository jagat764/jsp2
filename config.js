import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";

// ════════════════════════════════════════════════════════════
//  MATRIX COMMAND — database registry
//  Crafted by Noob_JSK
// ════════════════════════════════════════════════════════════
//
//  There are NO pre-baked database URLs any more. Every Firebase
//  Realtime Database the panel talks to is added by the user from the
//  front-end ("＋ Add DB" in the header) and remembered in localStorage,
//  so the panel ships empty and only ever connects to what you give it.
//
//  Hard limits:
//    • 1 … MAX_DATABASES (100) databases at any one time
//    • only http(s) URLs that look like a Firebase RTDB host
//      (*.firebaseio.com, *.firebasedatabase.app, or a local emulator)
//    • duplicates are rejected case-insensitively
//
export const MAX_DATABASES = 100;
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
// entry is actually touched. Adding 100 databases allocates zero apps until the
// bounded init pool reaches them.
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
// Returns { added, skipped, limitReached } so the UI can explain itself.
export function addDatabaseUrls(input, { persist = true } = {}) {
    const entries = Array.isArray(input)
        ? input
        : String(input ?? '').split(/[\r\n,;]+/);

    const result = { added: [], skipped: [], limitReached: false };

    for (const entry of entries) {
        const raw = String(entry ?? '').trim();
        if (!raw) continue;

        if (dbConnections.length >= MAX_DATABASES) {
            // Keep walking the list so the UI can report the exact overflow count.
            result.limitReached = true;
            result.skipped.push({ input: raw, reason: `Limit of ${MAX_DATABASES} databases reached` });
            continue;
        }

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

    if (persist && result.added.length > 0) saveCustomDatabases();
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
// You only need an entry here when a database needs help. All fields are optional:
//
//   export const dbSchemas = {
//       // pin the layout family (1–10, see schema.js SCHEMA_DEFINITIONS)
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
