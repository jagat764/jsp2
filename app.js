import {
    databases,
    dbLabels,
    dbSchemas,
    getConnection,
    dbConnections,
    addDatabaseUrls,
    removeConnection,
    parseDatabaseUrls,
    probeDatabaseUrls,
    readCachedLayout,
    writeCachedLayout,
    forgetCachedLayout,
    pruneLayoutCache,
    PROBE_TIMEOUT_MS
} from "./config.js";
import { ref, onValue, off, set, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import {
    detectDatabaseLayout,
    describeLayout,
    fullNodePath,
    joinPath,
    resolveLayoutPath,
    normalizeDeviceRecord,
    normalizeSmsEntry,
    unwrapSmsNode
} from "./schema.js";

// ════════════════════════════════════
// ─── TUNING CONSTANTS ───
// ════════════════════════════════════
const INIT_CONCURRENCY = 5;              // databases initialised in parallel (small lists)
const INIT_CONCURRENCY_MAX = 24;         // ceiling for big lists — scales with queue length
const LARGE_POOL_THRESHOLD = 40;         // above this a list counts as "large"
const UI_REFRESH_DEBOUNCE_MS = 150;      // debounce window for full DOM rebuilds
const UI_REFRESH_DEBOUNCE_LARGE_MS = 600; // longer coalescing while 40+ databases are loading
const SCAN_STRIP_MIN_DB = 12;            // show the "still scanning" strip above this many databases
const LIVE_STREAM_LIMIT = 24;            // at or below this many databases everything streams live
const MAX_LIVE_STREAMS = 24;             // big lists keep at most this many sockets open
const SNAPSHOT_CONCURRENCY = 10;         // REST snapshots in flight while loading a big list
const SNAPSHOT_TIMEOUT_MS = 12000;       // per-database REST ceiling
const METRICS_THROTTLE_MS = 200;         // coalescing window for the counter refresh
const MAX_RENDERED_DEVICE_CARDS = 1200;  // grid cap — thousands of cards freeze any phone
const MAX_RENDERED_DEVICE_ROWS = 1200;   // sidebar cap
const SMS_PAGE_SIZE = 200;               // limitToLast() window for lazy SMS loads
const MAX_CACHED_SMS_DEVICES = 3;        // LRU cap for per-device SMS caches
const MAX_RENDERED_MESSAGES = 300;       // hard cap on rendered message cards
const INIT_TIMEOUT_MS = 4000;            // safety valve so the init pool never stalls
const SELECTION_FLUSH_DELAY_MS = 120;    // grace period after the finger is lifted

// ─── STATE (nested per DB) ───
let currentActiveTab = 'clients';
let selectedDeviceFilter = 'all';       // "all" OR composite key "dbName::deviceId"
let structuralStatusFilter = 'all';
let clientsData = {};                   // { dbName: { devId: {...} } }
let messagesData = {};                  // { dbName: { devId: {...} } } — only cached devices
let botUsersData = {};                  // { dbName: { botId: {...} } }
let pinsData = {};                      // { dbName: { ... } }
let callForData = {};                   // kept for compatibility
let isMessagesLoaded = false;
let isClientsLoaded = false;
let smsQuickFilter = 'all';             // 'all' | 'otp' | 'bank' | 'today'

// Lazy SMS plumbing
let activeSms = { key: null, dbName: null, devId: null, path: null, target: null };
const smsCache = new Map();             // composite key -> { dbName, devId, entries, path, updatedAt }
const smsState = {};                    // composite key -> { status, path, error, usedFallback }
const loadedDbs = new Set();            // databases that delivered a clients snapshot
const settledDbs = new Set();           // databases whose first answer arrived (data, error or timeout)
const layoutRevalidated = new Set();    // databases allowed one stale-cache re-detection

// Big-list mode: a browser cannot hold a socket per database once the list runs
// into the hundreds, so cold databases are loaded with one REST snapshot and only
// a small, focused set keeps a realtime listener.
const liveStreams = new Set();          // databases holding a persistent socket
let liveOrder = [];                     // promotion order — the oldest is demoted first
let poolEpoch = 0;                      // only the newest pool may choose the live window
const snapshotAt = {};                  // dbName -> ms of the last REST snapshot
const recordRev = {};                   // dbName -> bumped whenever its raw data changes
const normalizedCache = new Map();      // "db::dev" -> { rev, value }
let metricsTimer = null;                // trailing timer for scheduleMetricsUpdate()

// Schema layer: every database is probed once and its real node paths are cached.
const dbLayout = {};                    // dbName -> resolved layout (clients/sms/bot_users/pins)
const simsSidecar = {};                 // dbName -> { devId: simRecord } from the SimINFO sidecar
const smsOnlyDevices = {};              // dbName -> [devId] for databases without a clients node

// Flat list of linked databases, kept in sync with the registry in config.js so
// that a database added or unlinked from the UI takes effect everywhere at once.
const DB_NAMES = [];
const dbListenerHandles = new Map();     // dbName -> [unsubscribe()]

function ensureDbState(dbName) {
    if (!clientsData[dbName])  clientsData[dbName]  = {};
    if (!messagesData[dbName]) messagesData[dbName] = {};
    if (!botUsersData[dbName]) botUsersData[dbName] = {};
    if (!pinsData[dbName])     pinsData[dbName]     = {};
}

function syncDatabaseRegistry() {
    const names = Object.keys(databases);
    DB_NAMES.length = 0;
    names.forEach(name => {
        DB_NAMES.push(name);
        ensureDbState(name);
    });
    return DB_NAMES;
}

syncDatabaseRegistry();

// ─── DOM REFS ───
const $ = id => document.getElementById(id);
const connectionUiStatus = $('connectionStatus');
const searchInputElement = $('panelSearchInput');
const clearSearchBtn = $('clearSearchBtn');
const deviceSearchInput = $('deviceSearchInput');
const currentSelectionLabel = $('currentSelectionLabel');
const deviceSidebarSection = $('deviceSidebarSection');
const deviceTabsListContainer = $('deviceTabsListContainer');
const exportDataBtn = $('exportDataBtn');
const triggerSmsFetchBtn = $('triggerSmsFetchBtn');
const activeDeviceFilterLabel = $('activeDeviceFilterLabel');
const toastNotificationContainer = $('toastNotificationContainer');
const menuDrawerToggleBtn = $('menuDrawerToggleBtn');
const drawerBackdropOverlay = $('drawerBackdropOverlay');
const closeDrawerBtn = $('closeDrawerBtn');
const smsMessagesContainer = $('smsMessagesContainer');

const SMS_QUICK_FILTERS = ['all', 'otp', 'bank', 'today'];

// ─── HELPERS ───
function isValidDeviceId(id) {
    return id && typeof id === 'string' && !(id.startsWith('{') && id.endsWith('}'));
}

const KEY_SEP = '::';
function makeKey(dbName, devId) { return `${dbName}${KEY_SEP}${devId}`; }
function parseKey(key) {
    const i = key.indexOf(KEY_SEP);
    if (i === -1) return { dbName: null, devId: key };
    return { dbName: key.slice(0, i), devId: key.slice(i + KEY_SEP.length) };
}
function dbLabel(name) { return dbLabels[name] || (name ? name.toUpperCase() : ''); }

function getPhoneNumbers(client) {
    const numbers = [];
    if (client.mobNo && client.mobNo.trim() && client.mobNo.trim() !== 'Unknown') {
        numbers.push(client.mobNo.trim());
    }
    if (client.sims && Array.isArray(client.sims)) {
        client.sims.forEach(sim => {
            if (sim && sim.phoneNumber && sim.phoneNumber.trim() && sim.phoneNumber.trim() !== 'Unknown') {
                const num = sim.phoneNumber.trim();
                if (!numbers.includes(num)) numbers.push(num);
            }
        });
    }
    return numbers.length > 0 ? numbers : null;
}

function getProviderLabel(client) {
    if (client.service_provider && client.service_provider.trim() && client.service_provider.trim() !== 'Unknown') {
        return client.service_provider.trim();
    }
    if (client.sims && Array.isArray(client.sims) && client.sims.length > 0) {
        const providers = client.sims.map(s => s.carrierName).filter(Boolean).filter(v => v !== 'Unknown');
        if (providers.length > 0) return providers.join(' | ');
    }
    return '—';
}

function getSimCount(client) {
    if (client.sims && Array.isArray(client.sims)) {
        return client.sims.filter(s => s && s.phoneNumber && s.phoneNumber !== 'Unknown').length;
    }
    return 0;
}

// ════════════════════════════════════
// ─── SAFE RENDERING / FORMATTING ───
// ════════════════════════════════════
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

// Escape untrusted database values (sender, message body, device id, dates)
// before they are interpolated into innerHTML templates.
function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"'`]/g, ch => HTML_ESCAPES[ch]);
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EPOCH_STRING_RE = /^\d{9,14}$/;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n) { return n < 10 ? `0${n}` : String(n); }

// Turn numbers / numeric strings into epoch milliseconds without ever
// producing NaN. Returns null when the value is not a plausible timestamp.
function coerceEpochMs(value) {
    let num = null;
    if (typeof value === 'number' && Number.isFinite(value)) {
        num = value;
    } else if (typeof value === 'string' && EPOCH_STRING_RE.test(value.trim())) {
        num = Number(value.trim());
    }
    if (num === null || !Number.isFinite(num) || num <= 0) return null;
    if (num < 1e11) num *= 1000;          // 10-digit seconds -> ms
    if (num < 1e12 || num > 1e14) return null;  // implausible epoch
    return Math.round(num);
}

// Parse numeric timestamps, numeric strings and ISO/date strings.
function parseDateValue(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;

    const epoch = coerceEpochMs(raw);
    if (epoch !== null) {
        const date = new Date(epoch);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!text) return null;

    // "2024-05-01 10:22:31" -> "2024-05-01T10:22:31"
    const isoish = text.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/, '$1T$2');
    let date = new Date(isoish);
    if (!Number.isNaN(date.getTime())) return date;

    // "01/05/2024 10:22" (day-first, common in device logs)
    const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (dmy) {
        const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
        date = new Date(year, Number(dmy[2]) - 1, Number(dmy[1]), Number(dmy[4] || 0), Number(dmy[5] || 0), Number(dmy[6] || 0));
        if (!Number.isNaN(date.getTime())) return date;
    }

    date = new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
}

// Safe date formatter — never renders "Invalid Date".
function formatSmsDate(raw) {
    const date = parseDateValue(raw);
    if (!date) {
        return typeof raw === 'string' && raw.trim() ? raw.trim() : '—';
    }
    const day = pad2(date.getDate());
    const month = MONTH_NAMES[date.getMonth()] || '';
    const year = date.getFullYear();
    return `${day} ${month} ${year} · ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

// Best-effort sort key for a message entry.
function resolveMessageTimestamp(entry, msgKey, normalizedDate = null) {
    const keyEpoch = coerceEpochMs(msgKey);
    if (keyEpoch !== null) return keyEpoch;

    const dateEpoch = coerceEpochMs(normalizedDate);
    if (dateEpoch !== null) return dateEpoch;

    const parsedDate = parseDateValue(normalizedDate);
    if (parsedDate) return parsedDate.getTime();

    const numericFields = ['ts', 'timestamp', 'id', 'receivedAt', 'recivedDate'];
    for (const field of numericFields) {
        const epoch = coerceEpochMs(entry ? entry[field] : null);
        if (epoch !== null) return epoch;
    }

    const date = parseDateValue(entry ? (entry.dateTime || entry.time || entry.date || entry.recivedDate) : null);
    return date ? date.getTime() : 0;
}

// Escape the raw value first, then wrap every matched word in <mark>.
// Tokens are matched longest-first so "verification code" wins over "code".
function highlightMatch(value, tokens) {
    const escaped = escapeHtml(value === null || value === undefined ? '' : value);
    if (!tokens || tokens.length === 0) return escaped;

    const needles = Array.from(new Set(
        tokens
            .map(token => String(token || '').toLowerCase())
            .filter(token => token && !/[&<>"'`]/.test(token))
    )).sort((a, b) => b.length - a.length);

    if (needles.length === 0) return escaped;

    const pattern = needles.map(escapeRegExp).join('|');
    return escaped.replace(new RegExp(`(${pattern})`, 'gi'), '<mark class="sms-highlight">$1</mark>');
}

function getSearchTokens() {
    const raw = searchInputElement ? searchInputElement.value : '';
    return String(raw || '').toLowerCase().split(/\s+/).filter(Boolean);
}

// ════════════════════════════════════
// ─── SELECTION AWARE RENDERING ───
// ════════════════════════════════════
let pointerHeld = false;
let pendingRefresh = false;
let refreshTimer = null;
let flushTimer = null;

function hasActiveTextSelection() {
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!selection || selection.isCollapsed) return false;
    return String(selection.toString() || '').trim().length > 0;
}

function isTextInteractionActive() {
    return pointerHeld || hasActiveTextSelection();
}

// Counters stay live even while the user holds/selects text — only the heavy
// sidebar + content rebuilds are deferred.
function performUiRefresh() {
    generateDeviceSidebarMenu();
    renderActiveTabContent();
}

// While a large list is still streaming in, rebuilding the whole DOM on every
// single snapshot starves the browser — so the window widens until the sweep
// finishes. Small lists keep the snappy 150 ms cadence.
function uiRefreshDelay() {
    const stillLoading = scannedCount() < DB_NAMES.length;
    return DB_NAMES.length >= LARGE_POOL_THRESHOLD && stillLoading
        ? UI_REFRESH_DEBOUNCE_LARGE_MS
        : UI_REFRESH_DEBOUNCE_MS;
}

function scheduleUiRefresh() {
    if (isTextInteractionActive()) {
        pendingRefresh = true;
        return;
    }
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (isTextInteractionActive()) {
            pendingRefresh = true;
            return;
        }
        pendingRefresh = false;
        performUiRefresh();
    }, uiRefreshDelay());
}

function flushPendingRefresh() {
    if (!pendingRefresh || isTextInteractionActive()) return;
    pendingRefresh = false;
    scheduleUiRefresh();
}

function queueSelectionFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { flushTimer = null; flushPendingRefresh(); }, SELECTION_FLUSH_DELAY_MS);
}

function releasePointer() {
    pointerHeld = false;
    queueSelectionFlush();
}

document.addEventListener('pointerdown', () => { pointerHeld = true; }, { passive: true });
document.addEventListener('pointerup', releasePointer, { passive: true });
document.addEventListener('pointercancel', releasePointer, { passive: true });
window.addEventListener('pointerup', releasePointer, { passive: true });
window.addEventListener('blur', releasePointer);
document.addEventListener('selectionchange', () => {
    if (!isTextInteractionActive()) flushPendingRefresh();
});

// ════════════════════════════════════
// ─── SCHEMA HELPERS ───
// ════════════════════════════════════
function databaseUrlFor(dbName) {
    const connection = typeof getConnection === 'function' ? getConnection(dbName) : null;
    if (connection && connection.url) return connection.url;
    try {
        const app = databases[dbName] && databases[dbName].app;
        return (app && app.options && app.options.databaseURL) || '';
    } catch (error) {
        return '';
    }
}

function layoutFor(dbName) {
    return dbLayout[dbName] || null;
}

function clientsNodePath(dbName) {
    const layout = layoutFor(dbName);
    return layout ? fullNodePath(layout, 'clients') : 'clients';
}

function smsNodePath(dbName) {
    const layout = layoutFor(dbName);
    const smsPath = (layout && layout.smsPath) || 'messages';
    // resolveLayoutPath honours absolute paths, so a nested layout can point at
    // /csc5/All_User/Sms while another node stays at the true root.
    return layout ? resolveLayoutPath(layout, smsPath) : smsPath;
}

// Raw record straight from Firebase (used by the send-SMS layout detector).
function rawClientRecord(dbName, devId) {
    return (clientsData[dbName] || {})[devId] || null;
}

// Normalised record — merges the SimINFO sidecar and maps every known
// schema variant (Info, DeviceInfo, Data, Sim1, …) onto the flat fields
// the dashboard already renders.
// Normalising every record on every repaint is what made big lists crawl:
// the grid, the sidebar and the counters all walk the same devices. Cache the
// result per database revision instead.
function bumpRecordRev(dbName) {
    recordRev[dbName] = (recordRev[dbName] || 0) + 1;
}

function forgetRecordCache(dbName) {
    const prefix = `${dbName}${KEY_SEP}`;
    Array.from(normalizedCache.keys()).forEach(key => {
        if (key.startsWith(prefix)) normalizedCache.delete(key);
    });
}

function clientRecord(dbName, devId) {
    const rev = recordRev[dbName] || 0;
    const cacheKey = `${dbName}${KEY_SEP}${devId}`;
    const hit = normalizedCache.get(cacheKey);
    if (hit && hit.rev === rev) return hit.value;

    const raw = rawClientRecord(dbName, devId);
    const sidecar = (simsSidecar[dbName] || {})[devId] || null;
    if (!raw && !sidecar) return null;

    const value = normalizeDeviceRecord(raw || {}, sidecar);
    normalizedCache.set(cacheKey, { rev, value });
    return value;
}

// ════════════════════════════════════
// ─── DATABASE INIT (BOUNDED POOL) ───
// ════════════════════════════════════
function countEntries(value) {
    return value && typeof value === 'object' ? Object.keys(value).length : 0;
}

function describeFirebaseError(error) {
    if (!error) return 'Unknown database error';
    const code = error.code ? `${error.code}: ` : '';
    return `${code}${error.message || 'Request failed (permissions or network)'}`;
}

// Paths that decide whether a re-detected layout needs the listeners re-attached.
function layoutSignature(layout) {
    if (!layout) return '';
    return [layout.base, layout.clientsPath, layout.smsPath, layout.botUsersPath, layout.pinsPath, layout.simPath]
        .map(value => value || '')
        .join('|');
}

function applyLayout(dbName, layout) {
    dbLayout[dbName] = layout;
    if (!layout.clientsPath && Array.isArray(layout.smsDeviceKeys) && layout.smsDeviceKeys.length > 0) {
        smsOnlyDevices[dbName] = layout.smsDeviceKeys.slice(-SMS_PAGE_SIZE);
    }
    return layout;
}

// off() every listener of one database, keeping its resolved layout in place.
function detachDbListeners(dbName) {
    const handles = dbListenerHandles.get(dbName) || [];
    handles.forEach(unsub => {
        try { unsub(); } catch (error) { console.warn(`[${dbName}] listener teardown failed:`, error); }
    });
    dbListenerHandles.delete(dbName);
}

// A cached layout can go stale (the remote schema changed). When it yields no
// devices at all, re-detect once and re-attach only if the paths really changed.
function revalidateCachedLayout(dbName) {
    if (layoutRevalidated.has(dbName)) return;
    layoutRevalidated.add(dbName);
    const databaseUrl = databaseUrlFor(dbName);
    console.debug(`[schema] ${dbName}: cached layout returned no devices — re-detecting`);

    Promise.resolve()
        .then(() => detectDatabaseLayout({
            databaseUrl,
            db: databases[dbName],
            hint: (dbSchemas && dbSchemas[dbName]) || null
        }))
        .then(fresh => {
            if (!fresh || !databases[dbName]) return;
            writeCachedLayout(databaseUrl, fresh);
            if (layoutSignature(dbLayout[dbName]) === layoutSignature(fresh)) return;
            console.debug(`[schema] ${dbName}: corrected to ${describeLayout(fresh)} (${fresh.source})`);
            applyLayout(dbName, fresh);
            detachDbListeners(dbName);
            attachDatabaseListeners(dbName).catch(() => {});
        })
        .catch(error => {
            console.warn(`[${dbName}] layout re-check failed:`, error && error.message ? error.message : error);
        });
}

// ════════════════════════════════════
// ─── DATA LOADING (big lists included) ───
// ════════════════════════════════════
// Two modes:
//   • ≤ LIVE_STREAM_LIMIT databases → every one of them streams live (classic).
//   • more than that → each database is read once over REST (no socket, no
//     Firebase app) and only the focused/most populated ones keep a listener.
//     A browser cannot hold thousands of WebSockets: that is what stalled the
//     panel half way through the list.
function bigListMode() {
    return DB_NAMES.length > LIVE_STREAM_LIMIT;
}

// How many databases currently hold a realtime socket (all of them on a small list).
function liveStreamCount() {
    return bigListMode() ? liveStreams.size : dbListenerHandles.size;
}

// One REST read of a whole node. Always settles (watchdog), never throws.
async function restSnapshot(databaseUrl, path, { timeoutMs = SNAPSHOT_TIMEOUT_MS } = {}) {
    const base = String(databaseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return { ok: false, reason: 'no url' };
    if (typeof fetch !== 'function') return { ok: false, reason: 'fetch unavailable' };

    const clean = String(path || '').replace(/^\/+|\/+$/g, '');
    const endpoint = clean ? `${base}/${clean}.json` : `${base}/.json`;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const watchdog = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            if (controller) controller.abort();
            reject(Object.assign(new Error('snapshot timeout'), { name: 'AbortError' }));
        }, Math.max(1000, timeoutMs));
    });

    try {
        const response = await Promise.race([
            fetch(endpoint, {
                cache: 'no-store',
                headers: { Accept: 'application/json' },
                signal: controller ? controller.signal : undefined
            }),
            watchdog
        ]);
        const status = response && typeof response.status === 'number' ? response.status : 0;
        if (!response || !response.ok) {
            return { ok: false, status, reason: status ? `HTTP ${status}` : 'no response' };
        }
        const value = await response.json();
        return { ok: true, value };
    } catch (error) {
        const aborted = error && error.name === 'AbortError';
        return { ok: false, status: 0, reason: aborted ? 'timeout' : 'unreachable' };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// Loads one database without creating a Firebase app or opening a socket.
async function snapshotDatabase(dbName) {
    if (!databases[dbName]) return false;
    const databaseUrl = databaseUrlFor(dbName);
    if (!databaseUrl) { settledDbs.add(dbName); return false; }

    let layout = dbLayout[dbName] || readCachedLayout(databaseUrl);
    if (!layout) {
        try {
            // `db: null` keeps this REST-only: no SDK app, no WebSocket.
            layout = await detectDatabaseLayout({
                databaseUrl,
                db: null,
                hint: (dbSchemas && dbSchemas[dbName]) || null
            });
        } catch (error) {
            layout = null;
        }
        if (layout) writeCachedLayout(databaseUrl, layout);
    }
    if (!databases[dbName]) return false;      // unlinked mid-flight

    if (layout) {
        applyLayout(dbName, layout);
    } else {
        // REST blocked or unreadable — the database still settles so the sweep
        // never stalls; selecting one promotes it to a live SDK stream.
        settledDbs.add(dbName);
        snapshotAt[dbName] = Date.now();
        scheduleUiRefresh();
        return false;
    }

    let gotData = false;

    if (layout.clientsPath) {
        const clients = await restSnapshot(databaseUrl, resolveLayoutPath(layout, layout.clientsPath));
        if (clients.ok) {
            clientsData[dbName] = clients.value || {};
            bumpRecordRev(dbName);
            isClientsLoaded = true;
            loadedDbs.add(dbName);
            gotData = true;
        }
        const botsPath = layout.botUsersPath ? resolveLayoutPath(layout, layout.botUsersPath) : 'bot_users';
        const bots = await restSnapshot(databaseUrl, botsPath, { timeoutMs: SNAPSHOT_TIMEOUT_MS / 2 });
        if (bots.ok) botUsersData[dbName] = bots.value || {};

        // SimINFO / simDetails sidecar — without it the phone numbers and
        // carriers of info-style databases stay empty in snapshot mode.
        if (layout.simPath) {
            const sim = await restSnapshot(databaseUrl, resolveLayoutPath(layout, layout.simPath), { timeoutMs: SNAPSHOT_TIMEOUT_MS / 2 });
            if (sim.ok) {
                simsSidecar[dbName] = sim.value || {};
                bumpRecordRev(dbName);
            }
        }
    }

    if (!databases[dbName]) return false;

    settledDbs.add(dbName);
    snapshotAt[dbName] = Date.now();
    scheduleMetricsUpdate();
    scheduleUiRefresh();
    return gotData;
}

// ─── LIVE WINDOW ───
function authoredFocusDb() {
    return selectedDeviceFilter !== 'all' ? parseKey(selectedDeviceFilter).dbName : null;
}

function demoteLiveStream(dbName) {
    if (!liveStreams.has(dbName)) return false;
    detachDbListeners(dbName);
    liveStreams.delete(dbName);
    liveOrder = liveOrder.filter(name => name !== dbName);
    return true;
}

// The socket budget is a hard cap: promoting pushes the oldest non-focused
// stream out rather than growing without bound.
function promoteLiveStream(dbName) {
    if (!databases[dbName] || liveStreams.has(dbName)) return false;
    while (liveStreams.size >= MAX_LIVE_STREAMS) {
        const focus = authoredFocusDb();
        const victim = liveOrder.find(name => name !== dbName && name !== focus);
        if (!victim) break;
        demoteLiveStream(victim);
    }
    if (liveStreams.size >= MAX_LIVE_STREAMS) return false;
    liveStreams.add(dbName);
    liveOrder.push(dbName);
    attachDatabaseListeners(dbName).catch(() => {});
    return true;
}

// After a big-list sweep: keep the focused database plus the busiest ones live.
function promoteBusiestDatabases() {
    if (!bigListMode()) return;
    const focus = authoredFocusDb();

    const ranked = DB_NAMES
        .filter(name => databases[name])
        .map(name => ({ name, devices: Object.keys(clientsData[name] || {}).length }))
        .sort((a, b) => b.devices - a.devices || a.name.localeCompare(b.name));

    // A newer, busier database must be able to displace one that an earlier
    // (smaller) sweep put in the window — otherwise the good ones never get a
    // socket once the budget is full.
    const best = ranked.find(entry => entry.name !== focus);
    if (best && !liveStreams.has(best.name)) {
        Array.from(liveStreams).forEach(name => {
            if (name !== focus) demoteLiveStream(name);
        });
    }

    if (focus) promoteLiveStream(focus);
    for (const entry of ranked) {
        if (liveStreams.size >= MAX_LIVE_STREAMS) break;
        promoteLiveStream(entry.name);
    }
}

// Re-reads every database that is not already streaming (the pill click).
async function refreshSnapshots() {
    const targets = DB_NAMES.filter(name => databases[name] && !dbListenerHandles.has(name));
    if (targets.length === 0) {
        if (DB_NAMES.length === 0) toast('Link a database first', 'error');
        else toast('Every database is already streaming live', 'info');
        return;
    }
    targets.forEach(name => settledDbs.delete(name));
    toast(`Refreshing ${targets.length} database${targets.length === 1 ? '' : 's'}…`, 'info');
    await initDatabasePool(targets);
    toast('Snapshot refreshed', 'success');
}

async function attachDatabaseListeners(dbName) {
    if (dbListenerHandles.has(dbName)) return;     // already streaming
    if (!databases[dbName]) return;                // unlinked while queued

    // Every listener is tracked so `detachDatabase()` can off() it cleanly.
    const handles = [];
    const track = unsub => { if (typeof unsub === 'function') handles.push(unsub); };
    dbListenerHandles.set(dbName, handles);

    // Touching `databases[dbName]` is what lazily creates the Firebase app.
    const db = databases[dbName];
    const databaseUrl = databaseUrlFor(dbName);

    // ── LAYOUT ──
    // A layout already resolved in this session (or cached on an earlier visit)
    // lets the first snapshot land after one round-trip instead of after a
    // discovery sweep. On a 1800-URL list that is the difference between
    // "instant" and "minutes".
    let layout = dbLayout[dbName] || readCachedLayout(databaseUrl);
    let fromCache = !!layout;

    if (layout) {
        applyLayout(dbName, layout);
        console.debug(`[schema] ${dbName}: ${describeLayout(layout)} (cache)`);
    } else {
        try {
            layout = await detectDatabaseLayout({
                databaseUrl,
                db,
                hint: (dbSchemas && dbSchemas[dbName]) || null
            });
        } catch (error) {
            console.warn(`[${dbName}] schema detection failed:`, error && error.message ? error.message : error);
        }
        if (layout) {
            applyLayout(dbName, layout);
            writeCachedLayout(databaseUrl, layout);
            console.debug(`[schema] ${dbName}: ${describeLayout(layout)} (${layout.source})`);
        }
    }

    return new Promise(resolve => {
        let settled = false;
        let timer = null;
        const finish = () => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve();
        };
        // Terminal state for this database: record progress, repaint, resolve.
        const settle = () => {
            if (settledDbs.has(dbName)) { finish(); return; }
            settledDbs.add(dbName);
            updateMetricsOnly();
            scheduleUiRefresh();
            finish();
        };
        timer = setTimeout(settle, INIT_TIMEOUT_MS);

        // The database may have been unlinked while schema detection was in
        // flight — never attach listeners for a connection that is gone.
        if (!databases[dbName] || dbListenerHandles.get(dbName) !== handles) {
            finish();
            return;
        }

        const softError = where => error => {
            console.warn(`[${dbName}] ${where} listener error:`, describeFirebaseError(error));
        };

        const clientsPath = clientsNodePath(dbName);
        if (layout && layout.clientsPath) {
            track(onValue(ref(db, `/${clientsPath}`), snapshot => {
                // This database is live on screen the moment this snapshot lands —
                // the other URLs still in the queue never hold it back.
                const value = snapshot.val() || {};
                clientsData[dbName] = value;
                bumpRecordRev(dbName);
                isClientsLoaded = true;
                loadedDbs.add(dbName);
                settle();
                // A later snapshot (or a re-attach after a stale-layout repair) must
                // still repaint — `settle()` short-circuits once progress is recorded.
                scheduleMetricsUpdate();
                scheduleUiRefresh();
                if (fromCache && countEntries(value) === 0) revalidateCachedLayout(dbName);
            }, error => {
                softError(clientsPath)(error);
                settle();
                if (fromCache) revalidateCachedLayout(dbName);
            }));
        } else {
            // No clients node anywhere — the SMS root seeds the device list.
            isClientsLoaded = true;
            loadedDbs.add(dbName);
            settle();
        }

        // SimINFO / simDetails sidecar next to info-style roots.
        if (layout && layout.simPath) {
            const simPath = resolveLayoutPath(layout, layout.simPath);
            track(onValue(ref(db, `/${simPath}`), snapshot => {
                simsSidecar[dbName] = snapshot.val() || {};
                bumpRecordRev(dbName);
                scheduleUiRefresh();
            }, softError(simPath)));
        }

        track(onValue(ref(db, `/${fullNodePath(layout, 'bot_users')}`), snapshot => {
            botUsersData[dbName] = snapshot.val() || {};
            scheduleMetricsUpdate();
            scheduleUiRefresh();
        }, softError('bot_users')));

        track(onValue(ref(db, `/${fullNodePath(layout, 'pins')}`), snapshot => {
            pinsData[dbName] = snapshot.val() || {};
        }, softError('pins')));

        // The SMS node is intentionally NOT attached here: messages stream lazily,
        // one device at a time, with limitToLast(SMS_PAGE_SIZE).
    });
}

async function initDatabasePool(names = DB_NAMES) {
    const epoch = ++poolEpoch;
    const queue = [...names].filter(name => databases[name] && !dbListenerHandles.has(name) && !settledDbs.has(name));
    if (queue.length === 0) {
        scheduleUiRefresh();
        return;
    }

    // Small list → classic always-live streaming.
    if (!bigListMode()) {
        const workerCount = Math.max(1, Math.min(
            INIT_CONCURRENCY_MAX,
            Math.max(INIT_CONCURRENCY, Math.ceil(queue.length / 25)),
            queue.length
        ));

        const worker = async () => {
            while (queue.length > 0) {
                const dbName = queue.shift();
                try {
                    await attachDatabaseListeners(dbName);
                } catch (error) {
                    console.warn(`[${dbName}] init failed:`, describeFirebaseError(error));
                    settledDbs.add(dbName);
                }
            }
        };

        updateMetricsOnly();
        await Promise.all(Array.from({ length: workerCount }, worker));
        updateMetricsOnly();
        scheduleUiRefresh();
        return;
    }

    // Big list → bounded REST snapshots. No socket is opened per database, so
    // the browser is never asked to hold thousands of connections at once.
    const workerCount = Math.max(1, Math.min(SNAPSHOT_CONCURRENCY, queue.length));
    const worker = async () => {
        while (queue.length > 0) {
            const dbName = queue.shift();
            try {
                await snapshotDatabase(dbName);
            } catch (error) {
                console.warn(`[${dbName}] snapshot failed:`, error && error.message ? error.message : error);
                settledDbs.add(dbName);
            }
        }
    };

    updateMetricsOnly();
    await Promise.all(Array.from({ length: workerCount }, worker));
    updateMetricsOnly();
    scheduleUiRefresh();
    // A slower, older sweep must not steal the live window back from a newer one.
    if (epoch === poolEpoch) promoteBusiestDatabases();
}

// ─── METRICS ───
// How many linked databases have answered their first query yet — the progress
// counter behind the status pill and the "still scanning" strip.
function scannedCount() {
    let count = 0;
    DB_NAMES.forEach(name => { if (settledDbs.has(name)) count += 1; });
    return count;
}

// Counters are cheap now (records are cached), but a big sweep fires hundreds of
// data events — coalesce them instead of recalculating per event.
function scheduleMetricsUpdate() {
    if (metricsTimer) return;
    metricsTimer = setTimeout(() => {
        metricsTimer = null;
        updateMetricsOnly();
    }, METRICS_THROTTLE_MS);
}

function updateMetricsOnly() {
    const total = DB_NAMES.length;
    const scanned = scannedCount();
    const live = liveStreamCount();
    if (connectionUiStatus) {
        if (total === 0) {
            connectionUiStatus.innerHTML = `<span class="w-1 h-1 rounded-full bg-slate-600"></span><span>NO DATABASE</span>`;
            connectionUiStatus.title = '';
        } else if (scanned < total) {
            // Loading: the panel is usable right now, more databases are landing.
            connectionUiStatus.innerHTML = `<span class="w-1 h-1 rounded-full bg-amber-400 animate-pulse"></span><span>SYNC · ${scanned}/${total} DB</span>`;
            connectionUiStatus.title = `Loading ${scanned} of ${total} databases — tap to refresh`;
        } else if (loadedDbs.size > 0 && live >= total) {
            connectionUiStatus.innerHTML = `<span class="w-1 h-1 rounded-full bg-cyan-400"></span><span>LIVE SYNC · ${total} DB</span>`;
            connectionUiStatus.title = `All ${total} databases are streaming live`;
        } else if (loadedDbs.size > 0 && live > 0) {
            connectionUiStatus.innerHTML = `<span class="w-1 h-1 rounded-full bg-cyan-400"></span><span>${live} LIVE · ${total} DB</span>`;
            connectionUiStatus.title = `${live} database${live === 1 ? '' : 's'} streaming live, ${total - live} loaded as snapshots — tap to refresh`;
        } else if (loadedDbs.size > 0) {
            connectionUiStatus.innerHTML = `<span class="w-1 h-1 rounded-full bg-amber-400"></span><span>SNAPSHOT · ${total} DB</span>`;
            connectionUiStatus.title = `${total} databases loaded as snapshots — tap to refresh`;
        } else {
            connectionUiStatus.innerHTML = `<span class="w-1 h-1 rounded-full bg-rose-400"></span><span>NO LIVE DATA · ${total} DB</span>`;
            connectionUiStatus.title = '';
        }
        connectionUiStatus.classList.toggle('is-clickable', total > 0);
    }
    calculateDashboardMetrics();
    calculateBotCount();
}

function calculateDashboardMetrics() {
    let active = 0, total = 0;
    DB_NAMES.forEach(dbName => {
        const bucket = clientsData[dbName] || {};
        Object.keys(bucket).forEach(k => {
            if (!isValidDeviceId(k)) return;
            total++;
            const record = clientRecord(dbName, k);
            if (record && record.status === true) active++;
        });
    });
    $('activeClientsCount').innerText = active;
    $('totalClientsCount').innerText = total;

    // SMS count across all DBs — counts the lazily cached devices only.
    let smsCount = 0;
    DB_NAMES.forEach(dbName => {
        const bucket = messagesData[dbName] || {};
        Object.keys(bucket).forEach(devId => {
            if (bucket[devId]) smsCount += Object.keys(bucket[devId]).length;
        });
    });
    $('totalSMSCount').innerText = smsCount;
}

function calculateBotCount() {
    let total = 0;
    DB_NAMES.forEach(dbName => {
        total += Object.keys(botUsersData[dbName] || {}).length;
    });
    $('botUsersCount').innerText = total;
}

// ─── DRAWER (scroll lock) ───
function toggleDrawer(show) {
    deviceSidebarSection.classList.toggle('-translate-x-full', !show);
    drawerBackdropOverlay.classList.toggle('hidden', !show);

    // Lock the background page while the drawer is open so the device list
    // never bleeds its scroll into the dashboard behind it.
    document.body.style.overflow = show ? 'hidden' : '';
    document.documentElement.style.overflow = show ? 'hidden' : '';
}
menuDrawerToggleBtn.addEventListener('click', () => toggleDrawer(true));
drawerBackdropOverlay.addEventListener('click', () => toggleDrawer(false));
closeDrawerBtn.addEventListener('click', () => toggleDrawer(false));

// ─── SIDEBAR ───
const PRESENCE_LABELS = {
    flag: 'status flag',
    heartbeat: 'heartbeat',
    stale: 'stale status',
    marker: 'marker',
    none: 'no status field'
};

function formatAge(ms) {
    if (ms === null || ms === undefined || Number.isNaN(ms)) return '';
    const minutes = Math.floor(ms / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
}

// Tooltip so an unexpected ON/OFF result is explainable at a glance.
function describePresence(record) {
    if (!record) return 'offline · no record';
    const source = PRESENCE_LABELS[record._onlineSource] || 'derived';
    const age = formatAge(record._onlineAgeMs);
    const label = record.status === true ? 'online' : 'offline';
    return age ? `${label} · ${source} · seen ${age}` : `${label} · ${source}`;
}

function matchesStatusFilter(isOnline) {
    if (structuralStatusFilter === 'online') return isOnline;
    if (structuralStatusFilter === 'offline') return !isOnline;
    return true;
}

function generateDeviceSidebarMenu() {
    // Build composite key set
    const devices = new Map(); // key -> { dbName, devId, online, presence }
    DB_NAMES.forEach(dbName => {
        Object.keys(clientsData[dbName] || {}).forEach(devId => {
            if (!isValidDeviceId(devId)) return;
            const record = clientRecord(dbName, devId);
            devices.set(makeKey(dbName, devId), {
                dbName, devId,
                online: !!(record && record.status === true),
                presence: record
            });
        });
        const extras = [
            ...Object.keys(messagesData[dbName] || {}),
            ...(smsOnlyDevices[dbName] || [])
        ];
        extras.forEach(devId => {
            if (!isValidDeviceId(devId)) return;
            const k = makeKey(dbName, devId);
            if (!devices.has(k)) {
                const record = clientRecord(dbName, devId);
                devices.set(k, {
                    dbName, devId,
                    online: !!(record && record.status === true),
                    presence: record
                });
            }
        });
    });

    const visibleCount = Array.from(devices.values()).filter(d => matchesStatusFilter(d.online)).length;
    const filterActive = structuralStatusFilter !== 'all';
    const countLabel = filterActive ? `${visibleCount}/${devices.size}` : String(devices.size);

    let html = `
        <button id="deviceTabBtn-all" class="w-full text-left px-3 py-2 rounded-xl text-[10px] font-mono font-black transition-all flex items-center justify-between ${selectedDeviceFilter === 'all' ? 'bg-slate-900 text-cyan-400 border border-slate-800' : 'text-slate-500 hover:text-slate-300'}" style="margin-bottom:4px">
            <div class="flex items-center space-x-1.5">
                <span class="material-icons text-xs">language</span>
                <span>ALL DEVICES (${countLabel})</span>
            </div>
            <span class="material-icons text-xs">public</span>
        </button>`;

    // Group by DB
    const byDb = {};
    devices.forEach((v, k) => {
        if (!byDb[v.dbName]) byDb[v.dbName] = [];
        byDb[v.dbName].push({ key: k, ...v });
    });

    let renderedRows = 0;
    let cappedRows = 0;

    Object.keys(byDb).sort().forEach(dbName => {
        // Apply the ON/OFF filter *before* printing the group so a database with
        // no matching devices never leaves an empty header behind.
        const visible = byDb[dbName]
            .filter(d => matchesStatusFilter(d.online))
            .sort((a, b) => a.devId.localeCompare(b.devId));
        if (visible.length === 0) return;

        // Thousands of buttons would lock the browser up; render a window and
        // tell the user to narrow it down instead.
        if (renderedRows >= MAX_RENDERED_DEVICE_ROWS) { cappedRows += visible.length; return; }

        const total = byDb[dbName].length;
        const groupCount = filterActive ? `${visible.length}/${total}` : `${total}`;
        html += `
            <div data-db-group="${escapeHtml(dbName)}" class="mt-3 mb-1 px-2 text-[9px] font-mono font-black tracking-widest text-cyan-500/80 uppercase flex items-center justify-between" title="${escapeHtml(describeLayout(layoutFor(dbName)))}">
                <span class="flex items-center space-x-1">
                    <span class="material-icons text-[10px]">storage</span>
                    <span>${escapeHtml(dbLabel(dbName))}</span>
                </span>
                <span class="text-slate-600">${groupCount}</span>
            </div>`;

        visible.forEach(d => {
            if (renderedRows >= MAX_RENDERED_DEVICE_ROWS) { cappedRows += 1; return; }
            renderedRows += 1;
            const sel = selectedDeviceFilter === d.key;
            const safeId = d.key.replace(/[^a-zA-Z0-9]/g, '_');
            html += `
                <button id="dt-${safeId}" data-device-key="${escapeHtml(d.key)}" data-online="${d.online ? '1' : '0'}" title="${escapeHtml(describePresence(d.presence))}" class="device-tab-item w-full text-left px-3 py-2 rounded-lg font-mono text-xs transition-all flex items-center justify-between group ${sel ? 'bg-slate-900 text-cyan-400 border border-slate-800 font-bold' : 'text-slate-500 hover:text-slate-300'}">
                    <div class="flex items-center space-x-1.5 overflow-hidden truncate">
                        <span class="material-icons text-xs ${d.online ? 'text-emerald-400' : 'text-slate-700'}">cell_tower</span>
                        <span class="truncate block">${escapeHtml(d.devId)}</span>
                    </div>
                    <span class="w-1 h-1 rounded-full flex-shrink-0 ${d.online ? 'bg-emerald-400' : 'bg-slate-800'}"></span>
                </button>`;
        });
    });

    if (cappedRows > 0) {
        html += `<div class="sidebar-cap-note">+${cappedRows} more device${cappedRows === 1 ? '' : 's'} — search or the ON/OFF pills to narrow</div>`;
    }

    // Always rendered (hidden unless needed) so the search box can reuse it
    // when every row is filtered out by the query instead of the status filter.
    const emptyReason = filterActive
        ? (structuralStatusFilter === 'online' ? 'No device is online right now.' : 'Every device is online right now.')
        : 'No devices discovered yet.';
    html += `<div id="sidebarEmptyState" class="sidebar-empty-state" style="display:${visibleCount === 0 ? '' : 'none'}">
        <span class="material-icons">${visibleCount === 0 ? 'portable_wifi_off' : 'search_off'}</span>
        <span>${visibleCount === 0 ? escapeHtml(emptyReason) : ''}</span>
    </div>`;

    deviceTabsListContainer.innerHTML = html;

    const allBtn = $('deviceTabBtn-all');
    if (allBtn) allBtn.addEventListener('click', () => changeDeviceFilter('all'));

    deviceTabsListContainer.querySelectorAll('.device-tab-item').forEach(btn => {
        btn.addEventListener('click', () => changeDeviceFilter(btn.getAttribute('data-device-key')));
    });

    filterSidebarDeviceList();
}

function changeDeviceFilter(key) {
    selectedDeviceFilter = key;
    if (key === 'all') {
        currentSelectionLabel.innerText = 'Scope: Global View';
        activeDeviceFilterLabel.innerText = 'All Devices';
    } else {
        const { dbName, devId } = parseKey(key);
        currentSelectionLabel.innerText = `Scope: ${devId}`;
        activeDeviceFilterLabel.innerText = `${dbLabel(dbName)} · ${devId}`;
    }
    if (triggerSmsFetchBtn) triggerSmsFetchBtn.classList.toggle('hidden', key === 'all');

    const smsSendBtn = document.getElementById('triggerSmsSendBtn');
    if (smsSendBtn) smsSendBtn.classList.toggle('hidden', key === 'all');

    // Big lists: the database behind the selected device always gets a realtime
    // stream (an older one is demoted to keep the socket budget).
    if (key !== 'all') {
        const { dbName } = parseKey(key);
        if (bigListMode()) {
            promoteLiveStream(dbName);
            if (!settledDbs.has(dbName)) snapshotDatabase(dbName).catch(() => {});
        }
    }

    // Lazy SMS: swap the single active listener to the newly selected device.
    syncSmsSubscription();

    generateDeviceSidebarMenu();
    toggleDrawer(false);
    renderActiveTabContent();
}

function changeStatusFilter(mode) {
    structuralStatusFilter = mode;
    ['all','online','offline'].forEach(m => {
        const btn = $('statusFilterBtn-' + m);
        if (!btn) return;
        btn.className = m === mode ? "subtab-pill subtab-pill-active" : "subtab-pill subtab-pill-inactive";
        btn.setAttribute('aria-pressed', m === mode ? 'true' : 'false');
    });

    // The device grid obeys the same filter, so repaint both sides at once —
    // otherwise ON/OFF only appeared to work in the drawer until the next tick.
    generateDeviceSidebarMenu();
    renderActiveTabContent();
    updateMetricsOnly();
}

$('statusFilterBtn-all').addEventListener('click', () => changeStatusFilter('all'));
$('statusFilterBtn-online').addEventListener('click', () => changeStatusFilter('online'));
$('statusFilterBtn-offline').addEventListener('click', () => changeStatusFilter('offline'));

// ─── BOTTOM NAV ───
window.switchTab = function(tab) {
    currentActiveTab = tab;
    ['clients','messages','bots','links'].forEach(t => {
        const btn = $('bottomTabBtn-' + t);
        const content = $('tabContent-' + t);
        if (t === tab) {
            btn.className = "bottom-nav-item bottom-nav-active";
            content.classList.remove('hidden');
        } else {
            btn.className = "bottom-nav-item bottom-nav-inactive";
            content.classList.add('hidden');
        }
    });
    searchInputElement.value = "";
    toggleClearSearchButton();
    if (tab === 'messages') syncSmsSubscription();
    renderActiveTabContent();
};

['clients','messages','bots','links'].forEach(t => {
    const btn = $('bottomTabBtn-' + t);
    if (btn) btn.addEventListener('click', () => window.switchTab(t));
});

// ─── SEARCH BAR ───
function toggleClearSearchButton() {
    if (!clearSearchBtn) return;
    const hasValue = !!(searchInputElement && searchInputElement.value.length > 0);
    clearSearchBtn.classList.toggle('hidden', !hasValue);
}

function executeClientSideSearch() {
    // Search is applied while re-rendering, so matches can be highlighted.
    scheduleUiRefresh();
}

searchInputElement.addEventListener('input', () => {
    toggleClearSearchButton();
    executeClientSideSearch();
});

if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', () => {
        if (searchInputElement) searchInputElement.value = '';
        toggleClearSearchButton();
        renderActiveTabContent();
    });
}

deviceSearchInput.addEventListener('input', () => filterSidebarDeviceList());

// ─── SMS QUICK FILTER CHIPS ───
function updateQuickFilterChips() {
    SMS_QUICK_FILTERS.forEach(f => {
        const btn = $('smsFilterBtn-' + f);
        if (!btn) return;
        btn.classList.toggle('sms-chip-active', smsQuickFilter === f);
    });
}

SMS_QUICK_FILTERS.forEach(filter => {
    const btn = $('smsFilterBtn-' + filter);
    if (!btn) return;
    btn.addEventListener('click', () => {
        smsQuickFilter = filter;
        updateQuickFilterChips();
        renderActiveTabContent();
    });
});

// ─── SMS FETCH ───
triggerSmsFetchBtn.addEventListener('click', async () => {
    if (selectedDeviceFilter === 'all') return;
    const { dbName, devId } = parseKey(selectedDeviceFilter);
    const db = databases[dbName];
    if (!db) return;
    try {
        triggerSmsFetchBtn.disabled = true;
        await set(ref(db, `/smsQueue/${devId}/remote_fetch_trigger`), {
            action: "PULL_LATEST_SMS_LOGS", timestamp: Date.now(), status: "pending"
        });
        toast(`Command dispatched to ${devId}`, "success");
    } catch (err) {
        toast("Failed to dispatch — DB rules may block writes", "error");
    } finally {
        setTimeout(() => { triggerSmsFetchBtn.disabled = false; }, 3000);
    }
});

// ─── EXPORT ───
exportDataBtn.addEventListener('click', () => {
    const payload = {
        clients: clientsData,
        messages: messagesData,
        bot_users: botUsersData,
        pins: pinsData
    };
    const blob = new Blob([JSON.stringify(payload, null, 4)], {type: 'application/json'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `export_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Export downloaded successfully", "success");
});

// ─── RENDER ROUTER ───
function renderActiveTabContent() {
    switch(currentActiveTab) {
        case 'clients':
            if (DB_NAMES.length === 0) renderNoDatabaseState();
            else if (isClientsLoaded) generateClientsView();
            else $('clientsContainer').innerHTML = `<div class="col-span-full status-placeholder">Loading hardware profiles...</div>`;
            break;
        case 'messages':
            generateSmsHubView();
            break;
        case 'bots':
            generateBotsView();
            break;
        case 'links':
            $('linksTableBody').innerHTML = `<tr><td colspan="3" class="p-4 text-center text-slate-600 text-xs">No proxy links records available for this database.</td></tr>`;
            break;
    }
}

// ════════════════════════════════════
// ─── CLIENTS VIEW ───
// ════════════════════════════════════
function generateClientsView() {
    const container = $('clientsContainer');
    const tokens = getSearchTokens();

    const flat = [];
    DB_NAMES.forEach(dbName => {
        const bucket = clientsData[dbName] || {};
        Object.keys(bucket).forEach(devId => {
            if (!isValidDeviceId(devId)) return;
            flat.push({ dbName, devId, key: makeKey(dbName, devId) });
        });
    });

    const scanned = scannedCount();
    const stillScanning = scanned < DB_NAMES.length;

    if (flat.length === 0) {
        const placeholder = stillScanning && DB_NAMES.length > 0
            ? `<div class="col-span-full status-placeholder">Scanning databases… ${scanned} / ${DB_NAMES.length} answered, no devices yet — cards appear the moment a database replies.</div>`
            : `<div class="col-span-full status-placeholder">No hardware profiles available.</div>`;
        container.innerHTML = placeholder;
        return;
    }

    const filterHint = structuralStatusFilter === 'all'
        ? 'No hardware profile matches this search.'
        : (structuralStatusFilter === 'online'
            ? 'No device is reporting online right now — switch the ON/OFF filter to ALL.'
            : 'Every device is currently online — switch the ON/OFF filter to ALL.');

    flat.sort((a, b) => a.dbName.localeCompare(b.dbName) || a.devId.localeCompare(b.devId));

    let html = '';
    let renderedCards = 0;
    let cappedOut = false;

    // Large lists: tell the user data is already usable and more is coming —
    // nothing waits for the slowest URL.
    if (stillScanning && DB_NAMES.length >= SCAN_STRIP_MIN_DB) {
        const pct = Math.max(1, Math.min(100, Math.round((scanned / Math.max(1, DB_NAMES.length)) * 100)));
        html += `
            <div class="scan-strip col-span-full">
                <div class="scan-strip-head">
                    <span class="material-icons scan-strip-icon">sync</span>
                    <span class="scan-strip-title">Streaming live — ${flat.length} device${flat.length === 1 ? '' : 's'} from ${scanned} of ${DB_NAMES.length} databases</span>
                    <span class="scan-strip-count">${scanned} / ${DB_NAMES.length}</span>
                </div>
                <div class="scan-strip-track"><div class="scan-strip-bar" style="width:${pct}%"></div></div>
            </div>`;
    }

    flat.forEach(({ dbName, devId, key }) => {
        if (cappedOut) return;
        if (selectedDeviceFilter !== 'all' && selectedDeviceFilter !== key) return;
        const item = clientRecord(dbName, devId);
        if (!item) return;

        const isOnline = item.status === true;
        if (!matchesStatusFilter(isOnline)) return;

        const battery = (item.battery || '0').toString().replace('%', '');
        const model = item.modelName || 'Unknown Device';
        const storage = item.storage || '—';
        const androidVer = item.androidV ? 'API ' + item.androidV : 'Base';
        const ipAddr = item.ip_address || '—';
        const joined = item.joined || '—';
        const isRooted = item.isRoot === true;

        const phoneNumbers = getPhoneNumbers(item);
        const phoneDisplay = phoneNumbers
            ? phoneNumbers.map((n, i) => `<span class="bg-slate-950/50 px-1.5 py-0.5 rounded border border-slate-800/60">SIM${i+1}: ${escapeHtml(n)}</span>`).join(' ')
            : `<span class="bg-slate-950/50 px-1.5 py-0.5 rounded border border-slate-800/60">📱 —</span>`;

        const providerDisplay = getProviderLabel(item);
        const upipin = item.upipin || null;
        const simCount = getSimCount(item);
        const cpuArch = item.cpu_arch || '—';

        const searchBlob = `${dbName} ${devId} ${model} ${providerDisplay} ${(phoneNumbers || []).join(' ')}`.toLowerCase();
        if (tokens.length > 0 && !tokens.every(token => searchBlob.includes(token))) return;

        if (renderedCards >= MAX_RENDERED_DEVICE_CARDS) { cappedOut = true; return; }
        renderedCards += 1;

        html += `
            <div data-id="${escapeHtml(key)}" class="client-interactive-card bg-slate-900/40 p-3 rounded-xl border ${isOnline ? 'live-glow-active border-emerald-500/20' : 'border-slate-900'} shadow flex flex-col space-y-2.5 cursor-pointer" data-search-blob="${escapeHtml(searchBlob)}">
                <div class="flex items-start justify-between gap-2">
                    <div class="overflow-hidden flex-1 min-w-0">
                        <div class="text-[9px] font-mono font-bold text-slate-500 tracking-wider flex items-center space-x-1.5 uppercase flex-wrap gap-y-1">
                            <span class="material-icons text-[10px] text-cyan-400">touch_app</span>
                            <span class="bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 px-1 py-0.5 rounded text-[8px] font-bold">${escapeHtml(dbLabel(dbName))}</span>
                            ${isRooted ? `<span class="bg-rose-500/10 text-rose-400 border border-rose-500/10 px-1 py-0.5 rounded text-[8px] font-bold">ROOTED</span>` : ''}
                            ${simCount > 1 ? `<span class="bg-purple-500/10 text-purple-400 border border-purple-500/10 px-1 py-0.5 rounded text-[8px] font-bold">${simCount}SIM</span>` : ''}
                            ${item.isSdCard ? `<span class="bg-blue-500/10 text-blue-400 border border-blue-500/10 px-1 py-0.5 rounded text-[8px] font-bold">SD</span>` : ''}
                        </div>
                        <div class="text-xs font-bold text-slate-200 font-mono break-all mt-0.5">${escapeHtml(devId)}</div>
                        <div class="text-[9px] text-slate-500 font-mono mt-0.5 truncate">${escapeHtml(model)}</div>
                    </div>
                    <span class="text-[9px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 ${isOnline ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/10' : 'bg-slate-800 text-slate-500 border border-slate-700'}">
                        ${isOnline ? 'ONLINE' : 'OFFLINE'}
                    </span>
                </div>

                <div class="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                    <div class="bg-slate-950/60 p-1.5 rounded-lg border border-slate-900">
                        <div class="text-[8px] text-slate-500 uppercase font-sans font-bold">Battery</div>
                        <div class="text-slate-200 font-bold mt-0.5">${escapeHtml(battery)}%</div>
                    </div>
                    <div class="bg-slate-950/60 p-1.5 rounded-lg border border-slate-900">
                        <div class="text-[8px] text-slate-500 uppercase font-sans font-bold">Storage</div>
                        <div class="text-cyan-400 font-bold mt-0.5">${escapeHtml(storage)}</div>
                    </div>
                    <div class="bg-slate-950/60 p-1.5 rounded-lg border border-slate-900">
                        <div class="text-[8px] text-slate-500 uppercase font-sans font-bold">Android</div>
                        <div class="text-slate-400 font-bold mt-0.5">${escapeHtml(androidVer)}</div>
                    </div>
                    ${item.sdkV ? `
                    <div class="bg-slate-950/60 p-1.5 rounded-lg border border-slate-900">
                        <div class="text-[8px] text-slate-500 uppercase font-sans font-bold">SDK</div>
                        <div class="text-slate-400 font-bold mt-0.5">${escapeHtml(item.sdkV)}</div>
                    </div>` : ''}
                    <div class="bg-slate-950/60 p-1.5 rounded-lg border border-slate-900">
                        <div class="text-[8px] text-slate-500 uppercase font-sans font-bold">Arch</div>
                        <div class="text-slate-400 font-bold mt-0.5 truncate">${escapeHtml(cpuArch)}</div>
                    </div>
                    ${upipin ? `
                    <div class="bg-amber-500/10 p-1.5 rounded-lg border border-amber-600/30 col-span-3">
                        <div class="text-[8px] text-amber-400 uppercase font-sans font-bold">🔑 UPI PIN</div>
                        <div class="text-amber-300 font-bold mt-0.5 text-xs tracking-widest select-text">${escapeHtml(upipin)}</div>
                    </div>` : ''}
                </div>

                <div class="flex flex-wrap gap-1 text-[9px] text-slate-500 font-mono border-t border-slate-800/40 pt-2">
                    ${phoneDisplay}
                    <span class="bg-slate-950/50 px-1.5 py-0.5 rounded border border-slate-800/60">📡 ${escapeHtml(providerDisplay)}</span>
                    <span class="bg-slate-950/50 px-1.5 py-0.5 rounded border border-slate-800/60">🌐 ${escapeHtml(ipAddr)}</span>
                    <span class="bg-slate-950/50 px-1.5 py-0.5 rounded border border-slate-800/60">📅 ${escapeHtml(joined)}</span>
                </div>
            </div>`;
    });

    if (cappedOut) {
        html += `<div class="col-span-full render-cap-note">
            Showing the first ${renderedCards} of ${flat.length} devices — use search or the ON/OFF pills to narrow the list.
        </div>`;
    }

    container.innerHTML = html || `<div class="col-span-full status-placeholder">${filterHint}</div>`;

    container.querySelectorAll('.client-interactive-card').forEach(card => {
        card.addEventListener('click', function() {
            const key = this.getAttribute('data-id');
            changeDeviceFilter(key);
            window.switchTab('messages');
        });
    });
}

// ════════════════════════════════════
// ─── LAZY SMS LOADING ───
// ════════════════════════════════════
const ORIGINAL_KEY_FIELDS = ['_cscOriginalKey', 'originalKey', 'OriginalKey', '_originalKey', 'rawId', 'deviceIdOriginal'];

// Device-key variants used by panels that sanitise the raw key
// (spaces, dashes and dots are the usual culprits).
function keyVariants(devId) {
    const raw = String(devId || '');
    const variants = [raw];
    // cscN panels lowercase every id (normalizeCscId), so the Sms node can be
    // `deva` while All_User/Info says `DevA`. Case variants cover that hop.
    [
        raw.replace(/\s+/g, '_'),
        raw.replace(/[\s.-]+/g, ''),
        raw.replace(/\s+/g, ''),
        raw.trim(),
        raw.toLowerCase(),
        raw.toUpperCase()
    ].forEach(candidate => {
        if (candidate && !variants.includes(candidate)) variants.push(candidate);
    });
    return variants;
}

// Every SMS path worth trying for one device, in priority order:
//   1. <smsRoot>/<deviceId>              (resolved schema root, e.g. All_User/Sms)
//   2. <smsRoot>/<_cscOriginalKey>       (raw key preserved by the panel)
//   3. <smsRoot>/<key variants>          (sanitised key differences)
function resolveSmsPaths(dbName, devId) {
    const root = smsNodePath(dbName);
    const raw = rawClientRecord(dbName, devId) || {};

    const originalKey = ORIGINAL_KEY_FIELDS
        .map(field => raw[field])
        .find(value => typeof value === 'string' && value.trim() && value.trim() !== devId);

    const paths = [];
    const push = path => {
        const clean = String(path || '').replace(/^\/+|\/+$/g, '');
        if (clean && !paths.includes(clean)) paths.push(clean);
    };

    push(`${root}/${devId}`);
    if (originalKey) push(`${root}/${String(originalKey).trim()}`);
    keyVariants(devId).forEach(variant => push(`${root}/${variant}`));

    return {
        root,
        primary: paths[0],
        fallbacks: paths.slice(1),
        usedOriginalKey: !!(originalKey && paths[1] && paths[1].endsWith(String(originalKey).trim()))
    };
}

function detachActiveSmsListener() {
    if (activeSms.target) {
        try { off(activeSms.target); } catch (error) { console.warn('[sms] off() failed:', error); }
    }
    activeSms = { key: null, dbName: null, devId: null, path: null, target: null };
}

function touchSmsCache(key) {
    const entry = smsCache.get(key);
    if (!entry) return;
    smsCache.delete(key);
    smsCache.set(key, entry);
}

// LRU-style cap: browsing many devices never grows memory indefinitely.
function storeSmsCache(key, dbName, devId, entries, path) {
    if (smsCache.has(key)) smsCache.delete(key);
    smsCache.set(key, { dbName, devId, entries, path, updatedAt: Date.now() });

    while (smsCache.size > MAX_CACHED_SMS_DEVICES) {
        const oldestKey = smsCache.keys().next().value;
        const evicted = smsCache.get(oldestKey);
        smsCache.delete(oldestKey);
        if (!evicted || oldestKey === key) continue;
        if (messagesData[evicted.dbName]) delete messagesData[evicted.dbName][evicted.devId];
        if (oldestKey !== activeSms.key) delete smsState[oldestKey];
    }
}

function attachSmsListener({ dbName, devId, path, fallbacks = [], usedFallback = false, tried = [] }) {
    const key = makeKey(dbName, devId);
    const db = databases[dbName];
    if (!db) {
        smsState[key] = { status: 'error', path, error: `Unknown database "${dbName}"`, usedFallback };
        scheduleUiRefresh();
        return;
    }

    const target = query(ref(db, path), limitToLast(SMS_PAGE_SIZE));
    const attempts = [...tried, path];
    activeSms = { key, dbName, devId, path, target };
    smsState[key] = { status: 'loading', path, error: null, usedFallback, tried: attempts };
    scheduleUiRefresh();

    onValue(target, snapshot => {
        if (activeSms.target !== target) return;   // stale listener — ignore
        const entries = unwrapSmsNode(snapshot.val() || {});

        // Empty primary path? walk the fallback chain (original key, key variants).
        if (countEntries(entries) === 0 && fallbacks.length > 0) {
            const [next, ...rest] = fallbacks;
            try { off(target); } catch (error) { console.warn('[sms] off() failed:', error); }
            attachSmsListener({
                dbName,
                devId,
                path: next,
                fallbacks: rest,
                usedFallback: true,
                tried: attempts
            });
            return;
        }

        if (!messagesData[dbName]) messagesData[dbName] = {};
        messagesData[dbName][devId] = entries;
        isMessagesLoaded = true;
        smsState[key] = { status: 'loaded', path, error: null, usedFallback, updatedAt: Date.now() };
        storeSmsCache(key, dbName, devId, entries, path);
        updateMetricsOnly();
        scheduleUiRefresh();
    }, error => {
        if (activeSms.target !== target) return;
        try { off(target); } catch (offError) { console.warn('[sms] off() failed:', offError); }
        activeSms = { key: null, dbName: null, devId: null, path: null, target: null };
        smsState[key] = {
            status: 'error',
            path,
            error: describeFirebaseError(error),
            usedFallback,
            tried: attempts
        };
        scheduleUiRefresh();
    });
}

function loadSmsForDevice(dbName, devId, { force = false } = {}) {
    const key = makeKey(dbName, devId);
    const cached = smsCache.get(key);
    const activeState = smsState[key];

    // Already streaming this device — nothing to do.
    if (!force && activeSms.key === key && activeState && activeState.status !== 'error') return;

    // Serve instantly from the LRU cache while the live listener re-attaches.
    if (cached && !force) {
        if (!messagesData[dbName]) messagesData[dbName] = {};
        messagesData[dbName][devId] = cached.entries;
        isMessagesLoaded = true;
        touchSmsCache(key);
        smsState[key] = { status: 'loaded', path: cached.path, error: null, usedFallback: false, cached: true };
    }

    // Exactly ONE active SMS listener is allowed: drop the previous stream.
    detachActiveSmsListener();

    const paths = resolveSmsPaths(dbName, devId);
    attachSmsListener({
        dbName,
        devId,
        path: paths.primary,
        fallbacks: paths.fallbacks,
        usedFallback: false
    });
}

// Keeps exactly ONE active SMS listener, matching the current selection.
function syncSmsSubscription({ force = false } = {}) {
    if (selectedDeviceFilter === 'all') {
        detachActiveSmsListener();
        return;
    }
    const { dbName, devId } = parseKey(selectedDeviceFilter);
    if (!dbName || !devId || !isValidDeviceId(devId)) {
        detachActiveSmsListener();
        return;
    }
    loadSmsForDevice(dbName, devId, { force });
}

// ════════════════════════════════════
// ─── SMS VIEW ───
// ════════════════════════════════════
function isOtpMessage(text) {
    const value = String(text || '');
    if (/(otp|o\.t\.p|one[\s-]?time|verification\s*code|passcode|security\s*code|do not share)/i.test(value)) return true;
    return /\b\d{4,8}\b/.test(value) && /\b(code|pin|otp|password)\b/i.test(value);
}

function isBankMessage(text) {
    return /(bank|a\/c\b|acct|account|debit|credit|upi|ifsc|imps|neft|rtgs|balance|withdraw|deposit|rs\.?\s*\d|inr\s*\d|₹)/i.test(String(text || ''));
}

function isTodayTimestamp(ms) {
    if (!ms) return false;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return false;
    const now = new Date();
    return date.getFullYear() === now.getFullYear()
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate();
}

function messageMatchesQuickFilter(message) {
    if (smsQuickFilter === 'otp') return isOtpMessage(`${message.sender} ${message.message}`);
    if (smsQuickFilter === 'bank') return isBankMessage(`${message.sender} ${message.message}`);
    if (smsQuickFilter === 'today') return isTodayTimestamp(message.timestamp);
    return true;
}

function messageMatchesTokens(message, tokens) {
    if (tokens.length === 0) return true;
    const blob = `${message.sender} ${message.message} ${message.deviceId} ${dbLabel(message.dbName)}`.toLowerCase();
    return tokens.every(token => blob.includes(token));
}

function renderSmsStateMessage(container, { icon, title, detail, tone = 'slate' }) {
    const toneClass = tone === 'error' ? 'text-rose-400 border-rose-900/50' : 'text-slate-500 border-slate-900';
    container.innerHTML = `
        <div class="status-placeholder ${tone === 'error' ? 'sms-error-state' : ''}" style="padding:2rem 0;">
            <div class="flex flex-col items-center space-y-1 px-4">
                <span class="material-icons text-base ${tone === 'error' ? 'text-rose-400' : 'text-slate-600'}">${icon}</span>
                <div class="text-[11px] font-mono font-bold ${toneClass}">${escapeHtml(title)}</div>
                ${detail ? `<div class="text-[10px] font-mono text-slate-600 break-all">${escapeHtml(detail)}</div>` : ''}
            </div>
        </div>`;
}

function generateSmsHubView() {
    const container = smsMessagesContainer;
    if (!container) return;

    if (selectedDeviceFilter === 'all') {
        renderSmsStateMessage(container, {
            icon: 'forum',
            title: `Select a device to stream its latest ${SMS_PAGE_SIZE} messages`,
            detail: `${smsCache.size}/${MAX_CACHED_SMS_DEVICES} device caches held in memory`
        });
        return;
    }

    const { dbName, devId } = parseKey(selectedDeviceFilter);
    const state = smsState[selectedDeviceFilter] || { status: 'idle', path: null, error: null };

    if (state.status === 'error') {
        const tried = Array.isArray(state.tried) && state.tried.length > 1
            ? `Tried: ${state.tried.join(' → ')}`
            : (state.path ? `Path: ${state.path}` : '');
        renderSmsStateMessage(container, {
            icon: 'error_outline',
            title: state.error || 'Unable to load messages for this device',
            detail: tried,
            tone: 'error'
        });
        return;
    }

    const bucket = (messagesData[dbName] || {})[devId];
    if (!bucket) {
        if (state.status === 'idle') syncSmsSubscription();
        renderSmsStateMessage(container, {
            icon: 'downloading',
            title: 'Loading messages for this device...',
            detail: state.path ? `Path: ${state.path}` : ''
        });
        return;
    }

    const tokens = getSearchTokens();
    const collected = [];
    Object.keys(bucket).forEach(msgKey => {
        const entry = bucket[msgKey];
        if (!entry || typeof entry !== 'object') return;
        const normalized = normalizeSmsEntry(entry);
        if (!normalized) return;
        collected.push({
            dbName,
            deviceId: devId,
            sender: normalized.sender,
            message: normalized.message,
            dateTime: normalized.dateTime,
            type: normalized.type,
            timestamp: resolveMessageTimestamp(entry, msgKey, normalized.dateTime),
            id: msgKey
        });
    });

    const filtered = collected.filter(m => messageMatchesQuickFilter(m) && messageMatchesTokens(m, tokens));

    if (collected.length === 0) {
        renderSmsStateMessage(container, {
            icon: 'inbox',
            title: 'No messages stored for this device yet',
            detail: state.path ? `Path: ${state.path}` : ''
        });
        return;
    }

    if (filtered.length === 0) {
        renderSmsStateMessage(container, {
            icon: 'search_off',
            title: 'No messages match the current filters',
            detail: `Loaded ${collected.length} messages · filter: ${smsQuickFilter.toUpperCase()}`
        });
        return;
    }

    filtered.sort((a, b) => b.timestamp - a.timestamp);

    const display = filtered.length > MAX_RENDERED_MESSAGES ? filtered.slice(0, MAX_RENDERED_MESSAGES) : filtered;
    const hidden = filtered.length - display.length;

    let html = `
        <div class="flex items-center justify-between px-1 py-1 text-[9px] font-mono text-slate-500">
            <span class="truncate">${escapeHtml(dbLabel(dbName))} · ${escapeHtml(devId)}</span>
            <span class="flex-shrink-0">${filtered.length}/${collected.length} msgs${state.usedFallback ? ' · fallback key' : ''}</span>
        </div>`;

    display.forEach(m => {
        const isIncoming = String(m.type).toLowerCase() === 'incoming';
        const senderHtml = highlightMatch(m.sender, tokens);
        const bodyHtml = highlightMatch(m.message, tokens);
        const deviceHtml = highlightMatch(m.deviceId, tokens);
        const dateText = escapeHtml(formatSmsDate(m.dateTime || m.timestamp));
        const searchBlob = `${m.dbName} ${m.sender} ${m.message} ${m.deviceId}`.toLowerCase();

        html += `
            <div class="sms-message-card bg-slate-900/40 p-3 rounded-xl border border-slate-900 shadow-sm space-y-1.5" data-search-blob="${escapeHtml(searchBlob)}">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center space-x-1.5 overflow-hidden min-w-0">
                        <span class="${isIncoming ? 'bg-emerald-500/10 text-emerald-400' : 'bg-amber-500/10 text-amber-400'} p-1 rounded-md border border-slate-800 flex items-center justify-center flex-shrink-0">
                            <span class="material-icons text-xs">${isIncoming ? 'call_received' : 'call_made'}</span>
                        </span>
                        <span class="text-xs font-bold text-slate-200 font-mono select-text truncate">${senderHtml}</span>
                    </div>
                    <span class="text-[9px] font-mono text-slate-500 bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800/60 flex-shrink-0 select-text">${dateText}</span>
                </div>
                <p class="text-xs bg-slate-950 p-2 rounded-lg border border-slate-900 text-slate-300 font-mono break-all select-text leading-relaxed">${bodyHtml || '<span class="text-slate-600">(empty message)</span>'}</p>
                <div class="flex items-center justify-between text-[9px] font-mono">
                    <span class="text-slate-500">Device: <span class="text-cyan-500 font-bold select-text">${deviceHtml}</span></span>
                    <span class="uppercase font-black px-1.5 rounded ${isIncoming ? 'bg-emerald-500/5 text-emerald-400' : 'bg-amber-500/5 text-amber-400'}">${isIncoming ? 'INCOMING' : 'OUTGOING'}</span>
                </div>
            </div>`;
    });

    if (hidden > 0) {
        html += `<div class="text-center text-[10px] text-slate-600 font-mono py-2 border-t border-slate-800/30">
            Showing ${MAX_RENDERED_MESSAGES} of ${filtered.length} messages. ${hidden} older messages hidden.
        </div>`;
    }

    container.innerHTML = html;
}

// ════════════════════════════════════
// ─── BOTS VIEW ───
// ════════════════════════════════════
function generateBotsView() {
    const tbody = $('botsTableBody');

    const rows = [];
    DB_NAMES.forEach(dbName => {
        const bots = botUsersData[dbName] || {};
        Object.keys(bots).forEach(botId => {
            rows.push({ dbName, botId, bot: bots[botId] });
        });
    });

    if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" class="p-4 text-center text-slate-600 text-xs">No relay gateways configured in this database.</td></tr>`;
        return;
    }

    let html = '';
    rows.forEach(({ dbName, botId, bot }) => {
        if (!bot) return;
        html += `
            <tr class="hover:bg-slate-900/40 transition">
                <td class="p-3">
                    <span class="text-cyan-400 font-bold">${escapeHtml(botId)}</span>
                    <span class="ml-2 text-[9px] font-mono text-slate-500 border border-slate-800 px-1 py-0.5 rounded">${escapeHtml(dbLabel(dbName))}</span>
                </td>
                <td class="p-3 text-slate-300">${escapeHtml(bot.target_channel_id || '—')}</td>
                <td class="p-3 text-slate-400">${escapeHtml(bot.target_channel_label || '—')}</td>
                <td class="p-3 text-emerald-400">${escapeHtml(bot.forward_number || '—')}</td>
            </tr>`;
    });

    tbody.innerHTML = html;
}

// ─── SIDEBAR SEARCH ───
function filterSidebarDeviceList() {
    const tokens = (deviceSearchInput.value || '').toLowerCase().split(/\s+/).filter(Boolean);
    let visible = 0;
    deviceTabsListContainer.querySelectorAll('.device-tab-item').forEach(btn => {
        const key = (btn.getAttribute('data-device-key') || '').toLowerCase();
        const matches = tokens.every(token => key.includes(token));
        btn.style.display = matches ? '' : 'none';
        if (matches) visible++;
    });

    // Group headers belong to their devices: hide a header when every device
    // underneath it was filtered out by the search box.
    deviceTabsListContainer.querySelectorAll('[data-db-group]').forEach(header => {
        let sibling = header.nextElementSibling;
        let hasVisible = false;
        while (sibling && !sibling.hasAttribute('data-db-group')) {
            if (sibling.classList.contains('device-tab-item') && sibling.style.display !== 'none') {
                hasVisible = true;
                break;
            }
            sibling = sibling.nextElementSibling;
        }
        header.style.display = hasVisible ? '' : 'none';
    });

    const emptyState = $('sidebarEmptyState');
    if (emptyState) {
        emptyState.style.display = visible === 0 ? '' : 'none';
        if (visible === 0 && tokens.length > 0) {
            emptyState.innerHTML = `<span class="material-icons">search_off</span><span>No device matches “${escapeHtml(tokens.join(' '))}”.</span>`;
        }
    }
}

// ─── TOAST ───
function toast(msg, type = "info") {
    const el = document.createElement('div');
    el.className = `p-2.5 rounded-xl border shadow-2xl font-mono text-[10px] font-bold flex items-center space-x-2 transition-all duration-300 translate-y-2 bg-slate-950 pointer-events-auto ${
        type === 'success' ? 'border-emerald-500/20 text-emerald-400' :
        type === 'error' ? 'border-rose-500/20 text-rose-400' : 'border-slate-800 text-cyan-400'
    }`;
    el.innerHTML = `<span class="material-icons text-xs">notifications</span><span>${escapeHtml(msg)}</span>`;
    toastNotificationContainer.appendChild(el);
    requestAnimationFrame(() => el.classList.remove('translate-y-2'));
    setTimeout(() => {
        el.classList.add('opacity-0', 'translate-y-1');
        setTimeout(() => el.remove(), 300);
    }, 3500);
}

// ════════════════════════════════════
// ─── SEND SMS FEATURE ───
// ════════════════════════════════════

// ─── AUTO-DETECT DB TYPE ───
function detectDBType(client) {
    if (!client) return 1;
    if (client.Sim1 !== undefined || client.device_name !== undefined || client.charge !== undefined) return 3;
    if (client.sendSms !== undefined) return 2;
    return 1;
}

// ─── SEND SMS PANEL ───
function createSendSmsPanel() {
    if (document.getElementById('sendSmsPanel')) return;

    const panel = document.createElement('div');
    panel.id = 'sendSmsPanel';
    panel.className = 'fixed bottom-20 right-4 z-50 bg-slate-900/95 backdrop-blur-xl border border-slate-800 rounded-2xl shadow-2xl p-4 w-80';
    panel.style.display = 'none';
    panel.innerHTML = `
        <div class="flex items-center justify-between mb-3">
            <div>
                <div class="text-[10px] font-mono font-bold text-cyan-400 uppercase tracking-wider">Send SMS</div>
                <div id="sendSmsTargetLabel" class="text-[9px] font-mono text-slate-500 truncate mt-0.5">Target: —</div>
            </div>
            <button id="closeSendSmsPanelBtn" class="text-slate-600 hover:text-slate-300 transition p-1">
                <span class="material-icons text-sm">close</span>
            </button>
        </div>
        <div class="space-y-2.5">
            <input id="sendSmsNumberInput" type="text" placeholder="+919876543210" class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-slate-200 placeholder-slate-600 outline-none focus:border-cyan-500/50 transition">
            <textarea id="sendSmsBodyInput" rows="3" placeholder="Type your message..." class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-slate-200 placeholder-slate-600 outline-none focus:border-cyan-500/50 transition resize-none"></textarea>
            <div class="flex items-center space-x-2">
                <button id="executeSmsSendBtn" class="flex-1 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-cyan-400 font-bold text-[10px] font-mono rounded-xl px-3 py-2.5 transition flex items-center justify-center space-x-1.5">
                    <span class="material-icons text-sm">rocket_launch</span>
                    <span>Send to ALL SIMs</span>
                </button>
            </div>
            <div id="sendSmsFeedback" class="text-[9px] font-mono text-slate-500 text-center hidden"></div>
        </div>
    `;
    document.body.appendChild(panel);

    document.getElementById('closeSendSmsPanelBtn').addEventListener('click', () => {
        document.getElementById('sendSmsPanel').style.display = 'none';
    });

    document.getElementById('executeSmsSendBtn').addEventListener('click', executeSmsSend);
}

// ─── EXECUTE SEND SMS ───
async function executeSmsSend() {
    const toNumber = document.getElementById('sendSmsNumberInput').value.trim();
    const message = document.getElementById('sendSmsBodyInput').value.trim();

    if (!toNumber) { toast('Enter a phone number', 'error'); return; }
    if (!message) { toast('Enter a message body', 'error'); return; }
    if (!selectedDeviceFilter || selectedDeviceFilter === 'all') { toast('Select a specific device first', 'error'); return; }

    const { dbName, devId } = parseKey(selectedDeviceFilter);
    const db = databases[dbName];
    if (!db) { toast(`Unknown database: ${dbName}`, 'error'); return; }

    const btn = document.getElementById('executeSmsSendBtn');
    const feedback = document.getElementById('sendSmsFeedback');

    btn.disabled = true;
    btn.innerHTML = '<span class="material-icons text-sm">sync</span><span>Sending...</span>';
    feedback.className = 'text-[9px] font-mono text-slate-500 text-center';
    feedback.style.display = 'block';
    feedback.textContent = `Dispatching to ${dbLabel(dbName)}...`;

    const client = rawClientRecord(dbName, devId);
    const dbType = detectDBType(client);
    const sims = getPhoneNumbers(client);
    const simCount = sims ? sims.length : 1;

    try {
        let successCount = 0;
        let errorCount = 0;

        for (let i = 0; i < simCount; i++) {
            const simSlot = i + 1;
            try {
                if (dbType === 3) {
                    const simSlotIndex = String(i);
                    await Promise.all([
                        set(ref(db, `system/panel/${devId}/panel`), {
                            number: toNumber, slot: simSlotIndex, sms: message, timestamp: Date.now()
                        }),
                        set(ref(db, `data/${devId}/sendSms`).push(), {
                            to: toNumber, message: message, sim: simSlot, timestamp: Date.now(), status: 'pending'
                        }),
                        set(ref(db, `common/sendCommand/${devId}`).push(), {
                            type: 'sendSMS', to: toNumber, message: message, sim: simSlot, timestamp: Date.now()
                        })
                    ]);
                    successCount++;
                } else if (dbType === 2) {
                    const cmdId = `cmd_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
                    await Promise.all([
                        set(ref(db, `device_commands/${devId}/${cmdId}`), {
                            sendSms: { body: message, sim: simSlot, to: toNumber },
                            status: 'pending', timestamp: Date.now()
                        }),
                        set(ref(db, `commands/${devId}`).push(), {
                            id: cmdId, message: message, sim: simSlot, timestamp: Date.now(), to: toNumber, type: 'sendSMS'
                        }),
                        set(ref(db, `${devId}/pending_cmd`), {
                            body: message, command: 'sendSMS', command2: 'send_sms', command3: 'send message',
                            message: message, messageText: message, number: toNumber, phoneNumber: toNumber,
                            sim: simSlot, simSlot: String(simSlot - 1), targetDeviceId: devId,
                            timestamp: Date.now(), to: toNumber
                        }),
                        set(ref(db, `${devId}/cmd`).push(), {
                            id: cmdId, message: message, sim: simSlot, timestamp: Date.now(), to: toNumber, type: 'sendSMS'
                        })
                    ]);
                    successCount++;
                } else {
                    await Promise.all([
                        set(ref(db, `clients/${devId}/webhookEvent/sendSms`), {
                            from: simSlot, to: toNumber, message: message, isSended: false
                        }),
                        set(ref(db, `smsQueue/${devId}/remote_fetch_trigger`), {
                            action: 'SEND_SMS', to: toNumber, message: message, sim: simSlot,
                            timestamp: Date.now(), status: 'pending'
                        })
                    ]);
                    successCount++;
                }
            } catch(e) {
                errorCount++;
            }
        }

        const resultMsg = successCount > 0
            ? `Sent to ${successCount} SIM(s) on ${dbLabel(dbName)}${errorCount > 0 ? ` (${errorCount} failed)` : ''}`
            : `Failed (${errorCount} errors)`;

        feedback.textContent = resultMsg;
        feedback.style.color = successCount > 0 ? '#34d399' : '#fb7185';
        toast(resultMsg, successCount === 0 ? 'error' : 'success');

        if (successCount > 0) {
            document.getElementById('sendSmsNumberInput').value = '';
            document.getElementById('sendSmsBodyInput').value = '';
            setTimeout(() => {
                document.getElementById('sendSmsPanel').style.display = 'none';
            }, 1500);
        }
    } catch(err) {
        feedback.textContent = `Error: ${err.message}`;
        feedback.style.color = '#fb7185';
        toast(`SMS dispatch failed: ${err.message}`, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<span class="material-icons text-sm">rocket_launch</span><span>Send to ALL SIMs</span>';
    }
}

// ─── OPEN SMS PANEL ───
function openSendSmsPanel() {
    createSendSmsPanel();
    const panel = document.getElementById('sendSmsPanel');
    if (selectedDeviceFilter && selectedDeviceFilter !== 'all') {
        const { dbName, devId } = parseKey(selectedDeviceFilter);
        document.getElementById('sendSmsTargetLabel').textContent = `Target: [${dbLabel(dbName)}] ${devId}`;
        panel.style.display = 'block';
    } else {
        toast('Select a specific device first', 'error');
    }
}

// ─── WIRE UP SEND SMS BUTTON ───
(function initSendSms() {
    const smsSendBtn = document.getElementById('triggerSmsSendBtn');
    if (smsSendBtn) {
        smsSendBtn.addEventListener('click', openSendSmsPanel);
    }
    createSendSmsPanel();
})();

// ════════════════════════════════════
// ─── DATABASE MANAGER (add / unlink at runtime) ───
// ════════════════════════════════════
const dbManagerModal = $('dbManagerModal');
const dbListContainer = $('dbListContainer');
const dbUrlInput = $('dbUrlInput');
const dbUrlCounter = $('dbUrlCounter');
const dbManagerFeedback = $('dbManagerFeedback');
const addDbBtn = $('addDbBtn');
const clearDbsBtn = $('clearDbsBtn');
const dbVerifyToggle = $('dbVerifyToggle');
const checkLinkedDbsBtn = $('checkLinkedDbsBtn');
const dbCheckProgress = $('dbCheckProgress');
const dbCheckBar = $('dbCheckBar');
const dbCheckStatus = $('dbCheckStatus');
const dbCheckCancelBtn = $('dbCheckCancelBtn');

const VERIFY_PREF_KEY = 'noobJsk.matrix.verify.v1';
const dbHealth = {};                    // url -> 'live' | 'locked' (last probe verdict)
let dbCheckRunning = false;             // a liveness sweep is in flight
let dbCheckController = null;           // its AbortController (Stop button)

function setDbManagerFeedback(message, tone = 'idle') {
    if (!dbManagerFeedback) return;
    dbManagerFeedback.textContent = message || '';
    dbManagerFeedback.className = `db-manager-feedback${message ? ' is-visible' : ''} tone-${tone}`;
}

function pendingDbUrls() {
    if (!dbUrlInput) return [];
    return String(dbUrlInput.value || '')
        .split(/[\r\n,;]+/)
        .map(value => value.trim())
        .filter(Boolean);
}

function readsVerificationPreference() {
    try { return localStorage.getItem(VERIFY_PREF_KEY) !== 'off'; } catch (error) { return true; }
}

function saveVerificationPreference(on) {
    try { localStorage.setItem(VERIFY_PREF_KEY, on ? 'on' : 'off'); } catch (error) { /* ignore */ }
}

function updateDbCounter() {
    if (!dbUrlCounter) return;
    const pending = pendingDbUrls().length;
    const linked = dbConnections.length;
    dbUrlCounter.textContent = `${linked} linked${pending ? ` · +${pending} pending` : ''}${dbCheckRunning ? ' · checking' : ''}`;
    if (addDbBtn) addDbBtn.disabled = dbCheckRunning || pending === 0;
}

// ─── LIVENESS SWEEP UI ───
function showDbCheck(total, label = 'Checking') {
    if (dbCheckProgress) dbCheckProgress.hidden = false;
    if (dbCheckBar) dbCheckBar.style.width = '0%';
    if (dbCheckStatus) dbCheckStatus.textContent = `${label} 0 / ${total} …`;
}

function updateDbCheck({ done, total, live, locked, dead }, label = 'Checking') {
    if (dbCheckBar) dbCheckBar.style.width = `${total ? Math.max(2, Math.round((done / total) * 100)) : 100}%`;
    if (dbCheckStatus) {
        dbCheckStatus.textContent = `${label} ${done} / ${total} · ${live + locked} live · ${dead} dead`;
    }
    if (dbUrlCounter && dbCheckRunning) dbUrlCounter.textContent = `${dbConnections.length} linked · ${live + locked} live · ${dead} dead`;
}

function hideDbCheck() {
    if (dbCheckProgress) dbCheckProgress.hidden = true;
    if (dbCheckBar) dbCheckBar.style.width = '0%';
}

function setDbCheckRunning(running) {
    dbCheckRunning = running;
    if (checkLinkedDbsBtn) checkLinkedDbsBtn.disabled = running;
    if (clearDbsBtn) clearDbsBtn.disabled = running;
    if (dbVerifyToggle) dbVerifyToggle.disabled = running;
    if (dbCheckCancelBtn) dbCheckCancelBtn.hidden = !running;
    updateDbCounter();
}

function beginDbCheck(total, label) {
    dbCheckController = typeof AbortController === 'function' ? new AbortController() : null;
    setDbCheckRunning(true);
    showDbCheck(total, label);
    return dbCheckController ? dbCheckController.signal : null;
}

function endDbCheck() {
    setDbCheckRunning(false);
    hideDbCheck();
    dbCheckController = null;
}

function dbCheckLabel(entry) {
    return entry.name || entry.label || entry.url;
}

function deadPreview(dead, limit = 3) {
    return dead.slice(0, limit)
        .map(entry => `${dbCheckLabel(entry)} (${entry.reason || 'dead'})`)
        .join(' · ');
}

// Drops every listener + cached record belonging to one database.
function detachDatabase(dbName) {
    const handles = dbListenerHandles.get(dbName) || [];
    handles.forEach(unsub => {
        try { unsub(); } catch (error) { console.warn(`[${dbName}] listener teardown failed:`, error); }
    });
    dbListenerHandles.delete(dbName);

    if (activeSms.dbName === dbName) {
        detachActiveSmsListener();
        activeSms = { key: null, dbName: null, devId: null, path: null, target: null };
    }
    Array.from(smsCache.keys()).forEach(key => {
        const cached = smsCache.get(key);
        if (cached && cached.dbName === dbName) smsCache.delete(key);
    });
    Object.keys(smsState).forEach(key => {
        if (parseKey(key).dbName === dbName) delete smsState[key];
    });

    const removedUrl = databaseUrlFor(dbName);
    forgetCachedLayout(removedUrl);
    if (removedUrl) delete dbHealth[removedUrl];
    layoutRevalidated.delete(dbName);
    settledDbs.delete(dbName);
    liveStreams.delete(dbName);
    liveOrder = liveOrder.filter(name => name !== dbName);
    delete snapshotAt[dbName];
    delete recordRev[dbName];
    forgetRecordCache(dbName);
    delete dbLayout[dbName];
    delete simsSidecar[dbName];
    delete smsOnlyDevices[dbName];
    delete clientsData[dbName];
    delete messagesData[dbName];
    delete botUsersData[dbName];
    delete pinsData[dbName];
    loadedDbs.delete(dbName);

    if (selectedDeviceFilter !== 'all' && parseKey(selectedDeviceFilter).dbName === dbName) {
        selectedDeviceFilter = 'all';
        currentSelectionLabel.innerText = 'Scope: Global View';
        if (activeDeviceFilterLabel) activeDeviceFilterLabel.innerText = 'All Devices';
    }
}

function renderNoDatabaseState() {
    const container = $('clientsContainer');
    if (!container) return;
    container.innerHTML = `
        <div class="db-empty col-span-full">
            <span class="material-icons db-empty-icon">storage</span>
            <h3>No database linked yet</h3>
            <p>Paste your Firebase Realtime Database URLs — one, two, three … as many as you need.</p>
            <button type="button" class="db-empty-btn" data-open-db-manager>
                <span class="material-icons text-sm">add_link</span><span>Add database</span>
            </button>
            <span class="credit-chip">Crafted by Noob_JSK</span>
        </div>`;
    wireDbManagerTriggers(container);
}

function renderDatabaseManager() {
    if (!dbListContainer) return;
    const connections = dbConnections;

    if (connections.length === 0) {
        dbListContainer.innerHTML = `
            <div class="db-list-empty">
                <span class="material-icons">link_off</span>
                <p>Nothing linked yet — paste a URL below to start.</p>
            </div>`;
    } else {
        dbListContainer.innerHTML = connections.map(connection => `
            <div class="db-row">
                <span class="db-row-dot"></span>
                <div class="db-row-body">
                    <div class="db-row-head">
                        <span class="db-row-name">${escapeHtml(dbLabel(connection.name))}</span>
                        <span class="db-chip">${connection.isCustom ? 'yours' : 'built-in'}</span>
                        ${dbHealth[connection.url] ? `<span class="db-chip db-chip-health is-${dbHealth[connection.url]}">${dbHealth[connection.url] === 'live' ? 'live' : 'no read access'}</span>` : ''}
                    </div>
                    <span class="db-row-url">${escapeHtml(connection.url)}</span>
                </div>
                <button type="button" class="db-remove-btn" data-remove-db="${escapeHtml(connection.name)}" title="Unlink ${escapeHtml(dbLabel(connection.name))}">
                    <span class="material-icons text-sm">delete_outline</span>
                </button>
            </div>`).join('');
    }

    updateDbCounter();
}

function openDbManager() {
    renderDatabaseManager();
    setDbManagerFeedback('', 'idle');
    if (!dbManagerModal) return;
    dbManagerModal.classList.add('is-open');
    dbManagerModal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('db-modal-open');
    setTimeout(() => { if (dbUrlInput) dbUrlInput.focus(); }, 80);
}

function closeDbManager() {
    if (!dbManagerModal) return;
    dbManagerModal.classList.remove('is-open');
    dbManagerModal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('db-modal-open');
}

function syncAfterRegistryChange() {
    syncDatabaseRegistry();

    if (selectedDeviceFilter !== 'all' && !databases[parseKey(selectedDeviceFilter).dbName]) {
        selectedDeviceFilter = 'all';
        currentSelectionLabel.innerText = 'Scope: Global View';
        if (activeDeviceFilterLabel) activeDeviceFilterLabel.innerText = 'All Devices';
    }

    renderDatabaseManager();
    updateMetricsOnly();
    scheduleUiRefresh();
}

// ─── LINK (validate → probe → keep only what answers) ───
async function handleAddDatabases() {
    if (!dbUrlInput || dbCheckRunning) return;
    const raw = dbUrlInput.value;
    if (!raw.trim()) {
        setDbManagerFeedback('Paste at least one database URL first.', 'warn');
        return;
    }

    const parsed = parseDatabaseUrls(raw);
    const verify = dbVerifyToggle ? dbVerifyToggle.checked !== false : true;

    // Nothing new to do (all duplicates / invalid) — say so and stop.
    if (parsed.entries.length === 0) {
        const problems = [...parsed.invalid, ...parsed.duplicates];
        const onlyDuplicates = parsed.invalid.length === 0 && parsed.duplicates.every(item => item.reason === 'Already linked');
        const preview = problems.slice(0, 3).map(item => `${item.input || '(empty)'} — ${item.reason}`).join('  ·  ');
        setDbManagerFeedback(
            onlyDuplicates
                ? `${problems.length === 1 ? 'That URL is' : `All ${problems.length} URLs are`} already linked — use “Re-check linked” to prune the dead ones.`
                : `${problems.length} skipped: ${preview}`,
            'warn'
        );
        toast(`${problems.length} URL${problems.length === 1 ? '' : 's'} skipped`, 'error');
        updateDbCounter();
        return;
    }

    let kept = parsed.entries;
    let swept = null;

    if (verify) {
        const signal = beginDbCheck(parsed.entries.length, 'Checking');
        try {
            // Every URL is probed in parallel: only the ones that answer are kept.
            swept = await probeDatabaseUrls(parsed.entries, {
                signal,
                onProgress: info => updateDbCheck(info, 'Checking')
            });
        } finally {
            endDbCheck();
        }

        if (swept.cancelled) {
            setDbManagerFeedback(`Check stopped after ${swept.checked} of ${swept.total} — nothing was linked. Press Link again to run a fresh check.`, 'warn');
            toast('Check stopped', 'info');
            updateDbCounter();
            return;
        }

        if (swept.dead.length > 0) {
            console.info(`[db] ${swept.dead.length} dead URL(s) dropped:\n` +
                swept.dead.slice(0, 100).map(entry => `  ${entry.url} — ${entry.reason}`).join('\n') +
                (swept.dead.length > 100 ? `\n  … ${swept.dead.length - 100} more` : ''));
        }

        kept = [...swept.live, ...swept.locked];
        if (kept.length === 0) {
            setDbManagerFeedback(`All ${parsed.entries.length} URL${parsed.entries.length === 1 ? '' : 's'} failed the check — nothing was linked. If this looks wrong (offline, or the network blocks the probe), untick “Check every URL first” and link them anyway.`, 'warn');
            toast('No live database found', 'error');
            updateDbCounter();
            return;
        }
    }

    if (swept) {
        swept.live.forEach(entry => { dbHealth[entry.url] = 'live'; });
        swept.locked.forEach(entry => { dbHealth[entry.url] = 'locked'; });
    }

    const result = addDatabaseUrls(kept.map(entry => entry.url));
    const addedNames = result.added.map(connection => connection.name);

    if (addedNames.length > 0) {
        dbUrlInput.value = '';
        syncAfterRegistryChange();
        pruneLayoutCache();
        toast(`${addedNames.length} live database${addedNames.length === 1 ? '' : 's'} linked`, 'success');
        initDatabasePool(addedNames);
    }

    const deadCount = swept ? swept.dead.length : 0;
    const lockedCount = swept ? swept.locked.length : 0;
    const parts = [];
    if (addedNames.length > 0) parts.push(`${addedNames.length} live linked`);
    if (deadCount > 0) parts.push(`${deadCount} dead removed — ${deadPreview(swept.dead)}`);
    if (lockedCount > 0) parts.push(`${lockedCount} locked (rules deny anonymous reads)`);
    if (parsed.invalid.length > 0) parts.push(`${parsed.invalid.length} invalid`);
    if (parsed.duplicates.length > 0) parts.push(`${parsed.duplicates.length} duplicate`);
    if (result.skipped.length > 0) parts.push(`${result.skipped.length} skipped`);

    if (addedNames.length > 0 && result.persisted === false) {
        setDbManagerFeedback(`${addedNames.length} linked, but this browser refused to store the list (storage full or blocked) — they will be gone after a reload.`, 'warn');
        toast('Database list could not be saved', 'error');
        updateDbCounter();
        return;
    }

    if (parsed.duplicates.length > 0 && verify) {
        parts.push('already-linked URLs were left alone — use “Re-check linked” to prune the dead ones');
    }

    if (deadCount > 0) {
        setDbManagerFeedback(parts.join(' · '), 'warn');
        toast(`${deadCount} dead URL${deadCount === 1 ? '' : 's'} removed`, 'info');
    } else if (parts.length > 0) {
        setDbManagerFeedback(parts.join(' · '), addedNames.length > 0 ? 'idle' : 'warn');
    } else {
        setDbManagerFeedback('', 'idle');
    }

    updateDbCounter();
}

// ─── RE-CHECK EVERY LINKED DATABASE (unlink the dead ones) ───
async function handleCheckLinkedDatabases() {
    if (dbCheckRunning) return;
    const connections = dbConnections.slice();
    if (connections.length === 0) {
        setDbManagerFeedback('Nothing linked yet — paste a URL above to start.', 'warn');
        return;
    }

    const entries = connections.map(connection => ({ url: connection.url, name: connection.name }));
    const signal = beginDbCheck(entries.length, 'Re-checking');
    let swept;
    try {
        swept = await probeDatabaseUrls(entries, {
            signal,
            onProgress: info => updateDbCheck(info, 'Re-checking')
        });
    } finally {
        endDbCheck();
    }

    if (swept.cancelled) {
        setDbManagerFeedback(`Stopped after ${swept.checked} of ${swept.total} — nothing was unlinked.`, 'warn');
        toast('Check stopped', 'info');
        return;
    }

    swept.live.forEach(entry => { if (entry.url) dbHealth[entry.url] = 'live'; });
    swept.locked.forEach(entry => { if (entry.url) dbHealth[entry.url] = 'locked'; });
    swept.dead.forEach(entry => { if (entry.url) delete dbHealth[entry.url]; });

    const deadNames = swept.dead.map(entry => entry.name).filter(Boolean);
    deadNames.forEach(name => {
        detachDatabase(name);
        removeConnection(name);
    });

    syncAfterRegistryChange();
    pruneLayoutCache();

    const aliveCount = swept.live.length + swept.locked.length;
    if (deadNames.length === 0) {
        const lockedNote = swept.locked.length > 0 ? ` ${swept.locked.length} allow no anonymous reads.` : '';
        setDbManagerFeedback(`All ${aliveCount} linked databases answered — nothing to remove.${lockedNote}`, 'idle');
        toast('Every linked database is live', 'success');
        return;
    }

    setDbManagerFeedback(`${aliveCount} live kept · ${deadNames.length} dead unlinked — ${deadPreview(swept.dead)}`, 'warn');
    toast(`${deadNames.length} dead database${deadNames.length === 1 ? '' : 's'} removed`, 'info');
}

async function handleRemoveDatabase(name) {
    if (!name) return;
    detachDatabase(name);
    if (!removeConnection(name)) return;
    syncAfterRegistryChange();
    toast(`Unlinked ${name}`, 'info');
    setDbManagerFeedback('', 'idle');
}

async function handleClearDatabases() {
    if (dbConnections.length === 0) return;
    const confirmed = typeof confirm === 'function'
        ? confirm('Unlink every database from this browser?')
        : true;
    if (confirmed === false) return;

    dbConnections.slice().forEach(connection => {
        detachDatabase(connection.name);
        removeConnection(connection.name);
    });

    syncAfterRegistryChange();
    setDbManagerFeedback('Every database was unlinked.', 'idle');
    toast('All databases unlinked', 'info');
}

function wireDbManagerTriggers(root = document) {
    root.querySelectorAll('[data-open-db-manager]').forEach(button => {
        if (button.dataset.dbManagerWired === '1') return;
        button.dataset.dbManagerWired = '1';
        button.addEventListener('click', openDbManager);
    });
}

function initDatabaseManagerUi() {
    wireDbManagerTriggers();

    if (dbUrlInput) {
        dbUrlInput.addEventListener('input', updateDbCounter);
        dbUrlInput.addEventListener('keydown', event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                handleAddDatabases();
            }
        });
    }
    if (addDbBtn) addDbBtn.addEventListener('click', handleAddDatabases);
    if (clearDbsBtn) clearDbsBtn.addEventListener('click', handleClearDatabases);
    if (checkLinkedDbsBtn) checkLinkedDbsBtn.addEventListener('click', handleCheckLinkedDatabases);
    if (dbCheckCancelBtn) {
        dbCheckCancelBtn.addEventListener('click', () => {
            if (dbCheckController) dbCheckController.abort();
        });
    }
    if (dbVerifyToggle) {
        dbVerifyToggle.checked = readsVerificationPreference();
        dbVerifyToggle.addEventListener('change', () => saveVerificationPreference(dbVerifyToggle.checked));
    }

    if (dbManagerModal) {
        dbManagerModal.querySelectorAll('[data-close-db-manager]').forEach(element => {
            element.addEventListener('click', closeDbManager);
        });
    }
    if (dbListContainer) {
        // Delegated: the list is re-rendered on every add/remove.
        dbListContainer.addEventListener('click', event => {
            const button = event.target.closest('[data-remove-db]');
            if (!button) return;
            handleRemoveDatabase(button.getAttribute('data-remove-db'));
        });
    }
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && dbManagerModal && dbManagerModal.classList.contains('is-open')) closeDbManager();
    });

    renderDatabaseManager();
}

if (connectionUiStatus) {
    connectionUiStatus.addEventListener('click', () => { refreshSnapshots(); });
}

// ─── BOOT ───
syncDatabaseRegistry();
initDatabaseManagerUi();
updateQuickFilterChips();
updateMetricsOnly();
renderActiveTabContent();
initDatabasePool();
