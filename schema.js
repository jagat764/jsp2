import { ref, get, query, limitToFirst } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";

// ════════════════════════════════════════════════════════════
// ─── LAYOUT CATALOGUE ───
// Ported from the v9 schema aliases. Each schema id maps a logical
// node (clients / messages / bot_users / pins) to the real roots used
// by that family of panels. The resolver below tries these in order
// and falls back to the universal candidates.
// ════════════════════════════════════════════════════════════
export const SCHEMA_DEFINITIONS = {
    1: {
        id: 1,
        label: 'legacy /clients',
        nodes: { clients: ['clients'], messages: ['messages'], bot_users: ['bot_users'], pins: ['pins'] }
    },
    2: {
        id: 2,
        label: '/devices + commands',
        nodes: { clients: ['clients', 'devices', 'device_commands'], messages: ['messages', 'commands', 'device_commands'], bot_users: ['bot_users'], pins: ['pins'] }
    },
    3: {
        id: 3,
        label: '/clients + /data',
        nodes: { clients: ['clients', 'data', 'devices'], messages: ['messages', 'data', 'common'], bot_users: ['bot_users'], pins: ['pins'] }
    },
    4: {
        id: 4,
        label: '/users + /sms',
        nodes: { clients: ['clients', 'users', 'accounts', 'data'], messages: ['messages', 'sms', 'logs', 'data'], bot_users: ['bot_users', 'bots', 'users'], pins: ['pins', 'config', 'settings'] }
    },
    5: {
        id: 5,
        label: '/nodes + /queue',
        nodes: { clients: ['clients', 'nodes', 'items', 'records', 'data'], messages: ['messages', 'sms', 'queue', 'logs', 'data'], bot_users: ['bot_users', 'bots', 'agents'], pins: ['pins', 'config', 'meta'] }
    },
    6: {
        id: 6,
        label: 'All_User / Info + Sms',
        nodes: {
            clients: ['All_User/Info', 'All_Users/Info', 'All_User/DeviceInfo', 'All_Users/DeviceInfo'],
            messages: ['All_User/Sms', 'All_Users/Sms', 'All_User/SMS', 'All_Users/SMS'],
            bot_users: ['bot_users', 'bots'],
            pins: ['pins']
        }
    },
    7: {
        id: 7,
        label: 'All_Users / DeviceInfo + Sms',
        nodes: {
            clients: ['All_Users/DeviceInfo', 'All_User/DeviceInfo', 'All_Users/Info', 'All_User/Info'],
            messages: ['All_Users/Sms', 'All_User/Sms', 'user_sms'],
            bot_users: ['bot_users', 'bots'],
            pins: ['pins']
        }
    },
    8: {
        id: 8,
        label: 'All_User / Data + Commands',
        nodes: {
            clients: ['All_User/Data', 'All_Users/Data', 'All_User/User', 'All_User/Info', 'All_Users/Info'],
            messages: ['All_User/Sms', 'All_Users/Sms', 'All_User/Commands', 'All_Users/Commands'],
            bot_users: ['bot_users', 'bots'],
            pins: ['pins']
        }
    },
    9: {
        id: 9,
        label: 'All_User / Info + SMS',
        nodes: {
            clients: ['All_User/Info', 'All_Users/Info', 'All_User/DeviceInfo', 'All_Users/DeviceInfo'],
            messages: ['All_User/Sms', 'All_Users/Sms', 'All_User/SMS', 'All_Users/SMS'],
            bot_users: ['All_User/bot_users', 'All_Users/bot_users', 'bot_users', 'bots'],
            pins: ['pins']
        }
    },
    10: {
        id: 10,
        label: 'user_data + user_sms',
        nodes: {
            clients: ['user_data', 'user_list', 'clients', 'devices'],
            messages: ['user_sms', 'messages', 'Sms'],
            bot_users: ['bot_users', 'sms_forward', 'bots'],
            pins: ['pins', 'guard', 'licenses']
        }
    }
};

export const UNIVERSAL_NODE_FALLBACKS = {
    clients: [
        'All_User/Info', 'All_Users/Info', 'All_User/DeviceInfo', 'All_Users/DeviceInfo',
        'user_data', 'All_User/Data', 'All_Users/Data', 'All_User/User',
        'userData', 'UserData', 'user_list', 'users', 'Users', 'profiles', 'Profiles',
        'device_profiles', 'deviceProfiles', 'DeviceInfo', 'device_info', 'deviceInfo',
        'clients', 'Clients', 'devices', 'Devices'
    ],
    messages: [
        'All_User/Sms', 'All_Users/Sms', 'All_User/SMS', 'All_Users/SMS',
        'Sms', 'SMS', 'messages', 'user_sms', 'User_sms'
    ],
    bot_users: [
        'bot_users', 'bots', 'All_User/bot_users', 'All_Users/bot_users', 'sms_forward'
    ],
    pins: ['pins', 'guard', 'licenses']
};

export const SMS_WRAPPER_KEYS = /^(sms|massages|messages|msg|inbox|logs|data|list|items)$/i;
export const SIM_SIDECAR_KEYS = ['SimINFO', 'simDetails', 'SimInfo', 'simInfo', 'Sims', 'sims'];

// ─── PATH HELPERS ───
export function trimPath(value) {
    return String(value == null ? '' : value).replace(/^\/+|\/+$/g, '');
}

export function joinPath(base, path) {
    return [trimPath(base), trimPath(path)].filter(Boolean).join('/');
}

export function parentPath(path) {
    const parts = trimPath(path).split('/').filter(Boolean);
    parts.pop();
    return parts.join('/');
}

export function candidateNodes(key, schemaId = null) {
    const list = [];
    const push = value => {
        const path = trimPath(value);
        if (path && !list.includes(path)) list.push(path);
    };

    const schema = SCHEMA_DEFINITIONS[schemaId];
    if (schema && schema.nodes[key]) schema.nodes[key].forEach(push);
    (UNIVERSAL_NODE_FALLBACKS[key] || []).forEach(push);
    push(key);

    return list;
}

// `All_User/Info` -> `All_User/SimINFO`, matching the v9 sidecar rule.
export function simSidecarCandidates(clientsPath) {
    const path = trimPath(clientsPath);
    if (!path || /^user_data$/i.test(path)) return [];
    const root = path.replace(/\/?(Info|DeviceInfo|Data|User)$/i, '');
    if (!root) return [];
    return SIM_SIDECAR_KEYS.map(key => `${root}/${key}`);
}

export function schemaIdForPaths(clientsPath, smsPath) {
    const clients = trimPath(clientsPath);
    const sms = trimPath(smsPath);
    const match = (path, needles) => needles.some(needle => path.toLowerCase() === needle.toLowerCase());

    if (match(clients, ['user_data', 'user_list'])) return 10;
    if (match(clients, ['All_Users/DeviceInfo'])) return 7;
    if (match(clients, ['All_User/Data', 'All_Users/Data', 'All_User/User'])) return 8;
    if (match(clients, ['All_User/Info', 'All_Users/Info'])) {
        return /SMS$/.test(sms) ? 9 : 6;
    }
    if (/^(clients|devices)$/i.test(clients)) return 1;
    return null;
}

export function describeLayout(layout) {
    if (!layout) return 'unresolved';
    const parts = [];
    if (layout.schemaId) parts.push(`S${layout.schemaId}`);
    if (layout.base) parts.push(`base /${layout.base}`);
    parts.push(`clients:${layout.clientsPath || '—'}`);
    parts.push(`sms:${layout.smsPath || '—'}`);
    return parts.join(' · ');
}

// ─── LOW LEVEL PROBES ───
function buildRestUrl(databaseUrl, path) {
    const raw = String(databaseUrl || '').trim();
    if (!/^https?:/i.test(raw)) return null;
    const hashless = raw.split('#')[0];
    const queryIndex = hashless.indexOf('?');
    const base = (queryIndex === -1 ? hashless : hashless.slice(0, queryIndex)).replace(/\/+$/, '');
    const search = queryIndex === -1 ? '' : hashless.slice(queryIndex);
    const suffix = trimPath(path) ? `/${trimPath(path)}.json` : '/.json';
    const glue = search ? '&' : '?';
    return `${base}${suffix}${search ? `${search}${glue}` : '?'}shallow=true`.replace('?&', '?');
}

// Cheap REST shallow read: returns the child KEYS of a node (or null).
export async function shallowKeys(databaseUrl, path, fetchImpl) {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    const url = buildRestUrl(databaseUrl, path);
    if (!doFetch || !url) return null;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
        const response = await doFetch(url, { cache: 'no-store', signal: controller ? controller.signal : undefined });
        if (!response || !response.ok) return null;
        const value = await response.json();
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        return Object.keys(value);
    } catch (error) {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// SDK fallback probe: one child only, so it stays cheap on mobile.
export async function probeFirstChild(db, path) {
    try {
        const snapshot = await get(query(ref(db, path), limitToFirst(1)));
        if (!snapshot.exists()) return null;
        const value = snapshot.val();
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        return value;
    } catch (error) {
        return null;
    }
}

async function shallowWithCache(cache, databaseUrl, base, path, fetchImpl) {
    const full = joinPath(base, path);
    if (cache.has(full)) return cache.get(full);
    const keys = await shallowKeys(databaseUrl, full, fetchImpl);
    cache.set(full, keys);
    return keys;
}

const ALL_USERS_RE = /^all_?users?$/i;
const CLIENT_CHILD_PREFERENCE = ['Info', 'DeviceInfo', 'deviceInfo', 'device_info', 'Data', 'User', 'Clients', 'Devices', 'Profiles'];
const CLIENT_ROOT_RE = /^(clients?|devices?|user_?data|userdata|users?|user_?list|profiles?|device_?infos?|device_?profiles?|customers?|records?)$/i;
const CLIENT_ROOT_HINT_RE = /(client|device|user|profile|inventory|record|account)/i;
const SMS_ROOT_RE = /^(messages|sms|user_sms|inbox|logs)$/i;

// ─── LAYOUT RESOLUTION ───
// Resolves the real node paths for one database. `hint` comes from
// config.js (dbSchemas) and can pin a schema id, a base path, or the
// exact node paths.
export async function detectDatabaseLayout({ databaseUrl, db, hint = null, fetchImpl = null } = {}) {
    const layout = {
        schemaId: hint && hint.schema ? Number(hint.schema) || null : null,
        base: trimPath(hint && hint.base),
        clientsPath: null,
        smsPath: null,
        botUsersPath: null,
        pinsPath: null,
        simPath: null,
        simMerged: true,
        deviceKeys: null,
        source: 'defaults'
    };

    const explicit = path => trimPath(path) || null;

    if (hint && (hint.clientsPath || hint.smsPath || hint.botUsersPath || hint.pinsPath)) {
        layout.clientsPath = explicit(hint.clientsPath);
        layout.smsPath = explicit(hint.smsPath);
        layout.botUsersPath = explicit(hint.botUsersPath);
        layout.pinsPath = explicit(hint.pinsPath);
        layout.simPath = explicit(hint.simPath);
        layout.source = 'config';
        layout.schemaId = layout.schemaId || schemaIdForPaths(layout.clientsPath, layout.smsPath);
        return layout;
    }

    const cache = new Map();
    const rootKeys = await shallowWithCache(cache, databaseUrl, layout.base, '', fetchImpl);

    // ── REST discovery (preferred: 2–4 tiny shallow reads per database) ──
    if (rootKeys) {
        const clientCandidates = [];
        const smsCandidates = [];

        for (const rootKey of rootKeys) {
            if (ALL_USERS_RE.test(rootKey)) {
                const children = await shallowWithCache(cache, databaseUrl, layout.base, rootKey, fetchImpl);
                const present = new Set(children || []);
                CLIENT_CHILD_PREFERENCE
                    .filter(child => present.has(child))
                    .forEach(child => clientCandidates.push(`${rootKey}/${child}`));
                ['Sms', 'SMS', 'sms'].filter(node => present.has(node))
                    .forEach(node => smsCandidates.push(`${rootKey}/${node}`));
                if (present.has('bot_users')) layout.botUsersPath = `${rootKey}/bot_users`;
                continue;
            }
            if (CLIENT_ROOT_RE.test(rootKey)) clientCandidates.push(rootKey);
            else if (CLIENT_ROOT_HINT_RE.test(rootKey)) clientCandidates.push(rootKey);
            if (SMS_ROOT_RE.test(rootKey)) smsCandidates.push(rootKey);
        }

        // A schema hint only re-orders the candidates; it never excludes real data.
        // `/clients` keeps priority (same rule as the v9 discovery pass).
        const orderedClients = candidateNodes('clients', layout.schemaId);
        const priority = path => {
            if (/^clients$/i.test(path)) return 0;
            const index = orderedClients.indexOf(path);
            return index === -1 ? 500 : 10 + index;
        };
        clientCandidates.sort((a, b) => priority(a) - priority(b));

        for (const candidate of clientCandidates) {
            const keys = await shallowWithCache(cache, databaseUrl, layout.base, candidate, fetchImpl);
            if (keys && keys.length > 0) {
                layout.clientsPath = candidate;
                layout.deviceKeys = keys;
                break;
            }
        }

        // Last resort: a bare `data` root (some builds keep devices there).
        if (!layout.clientsPath && rootKeys.includes('data')) {
            const dataKeys = await shallowWithCache(cache, databaseUrl, layout.base, 'data', fetchImpl);
            if (dataKeys && dataKeys.length > 0) {
                layout.clientsPath = 'data';
                layout.deviceKeys = dataKeys;
            }
        }

        const orderedSms = candidateNodes('messages', layout.schemaId)
            .filter(path => smsCandidates.includes(path));
        smsCandidates.forEach(path => { if (!orderedSms.includes(path)) orderedSms.push(path); });

        for (const candidate of orderedSms) {
            const keys = await shallowWithCache(cache, databaseUrl, layout.base, candidate, fetchImpl);
            if (keys && keys.length > 0) {
                layout.smsPath = candidate;
                layout.smsDeviceKeys = keys;
                break;
            }
        }

        if (!layout.botUsersPath) {
            layout.botUsersPath = rootKeys.find(key => /^(bot_users|bots|sms_forward)$/i.test(key)) || null;
        }
        if (!layout.botUsersPath) {
            for (const candidate of candidateNodes('bot_users', layout.schemaId)) {
                if (!candidate.includes('/')) continue;
                const keys = await shallowWithCache(cache, databaseUrl, layout.base, candidate, fetchImpl);
                if (keys && keys.length > 0) { layout.botUsersPath = candidate; break; }
            }
        }
        layout.pinsPath = rootKeys.find(key => /^(pins|guard|licenses)$/i.test(key)) || null;
        layout.source = 'rest';
    }

    // ── SDK fallback (REST blocked / offline / rules deny .json reads) ──
    // Paths stay relative to `layout.base`; `fullNodePath()` adds the base.
    if (!layout.clientsPath && db) {
        for (const candidate of candidateNodes('clients', layout.schemaId)) {
            const probe = await probeFirstChild(db, joinPath(layout.base, candidate));
            if (probe) {
                layout.clientsPath = candidate;
                layout.source = layout.source === 'rest' ? 'rest+sdk' : 'sdk';
                break;
            }
        }
    }
    if (!layout.smsPath && db) {
        for (const candidate of candidateNodes('messages', layout.schemaId)) {
            const probe = await probeFirstChild(db, joinPath(layout.base, candidate));
            if (probe) {
                layout.smsPath = candidate;
                layout.source = layout.source === 'rest' ? 'rest+sdk' : 'sdk';
                break;
            }
        }
    }
    if (!layout.botUsersPath) layout.botUsersPath = 'bot_users';
    if (!layout.pinsPath) layout.pinsPath = 'pins';
    if (!layout.smsPath) layout.smsPath = 'messages';

    // SIM sidecar (device-keyed phone numbers) next to info-style roots.
    const sidecars = simSidecarCandidates(layout.clientsPath);
    for (const sidecar of sidecars) {
        const keys = await shallowWithCache(cache, databaseUrl, layout.base, sidecar, fetchImpl);
        if (keys && keys.length > 0) {
            layout.simPath = sidecar;
            break;
        }
        if (!keys && db) {
            const probe = await probeFirstChild(db, joinPath(layout.base, sidecar));
            if (probe) {
                layout.simPath = sidecar;
                break;
            }
        }
    }

    layout.clientsPath = layout.clientsPath || null;
    layout.schemaId = layout.schemaId || schemaIdForPaths(layout.clientsPath, layout.smsPath);
    return layout;
}

export function fullNodePath(layout, logicalNode) {
    if (!layout) return logicalNode;
    const base = trimPath(layout.base);
    const map = {
        clients: layout.clientsPath,
        sms: layout.smsPath,
        bot_users: layout.botUsersPath,
        pins: layout.pinsPath
    };
    return joinPath(base, map[logicalNode] || logicalNode);
}

// ════════════════════════════════════════════════════════════
// ─── RECORD NORMALISATION ───
// ════════════════════════════════════════════════════════════
const DEVICE_WRAPPERS = ['Info', 'info', 'DeviceInfo', 'deviceInfo', 'Data', 'data', 'User', 'user', 'details', 'Details'];
const TRUE_STRINGS = new Set([
    'true', '1', 'yes', 'y', 't', 'on', 'up', 'live',
    'online', 'active', 'connected', 'available', 'avl', 'reachable', 'green'
]);

// Online / offline resolution ────────────────────────────────────────────────
// Panels disagree wildly about how they signal presence:
//   • status: true            • Status: "true"      • isOnline: 1
//   • online: "online"        • connected: "yes"    • clients/<id> = true
//   • no flag at all, only a heartbeat (lastSeen / updatedAt / …)
// A record also may keep a stale `status: true` after the device dies, so a
// heartbeat that is older than ONLINE_STALE_MS wins over a truthy flag.
export const ONLINE_STALE_MS = 30 * 60 * 1000;      // 30 minutes

const STATUS_FLAG_KEYS = [
    'status', 'Status', 'STATUS',
    'isOnline', 'is_online', 'isonline', 'online', 'Online', 'ONLINE',
    'isActive', 'is_active', 'active', 'Active',
    'connected', 'Connected', 'presence', 'Presence'
];

// Only heartbeat-ish keys — never `joined` / `timestamp` / `date`, which hold a
// registration time on many panels and would mark healthy devices as offline.
const HEARTBEAT_KEYS = [
    'lastSeen', 'last_seen', 'lastSeenAt', 'last_seen_at',
    'lastOnline', 'last_online', 'lastOnlineAt',
    'lastActive', 'last_active', 'lastActivity', 'last_activity',
    'lastPing', 'last_ping', 'pingTime', 'ping_time',
    'heartbeat', 'heartBeat', 'lastHeartbeat', 'last_heartbeat',
    'updatedAt', 'updated_at', 'lastUpdate', 'last_update', 'lastSync', 'last_sync'
];

function toTimestamp(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value < 1e12 ? value * 1000 : value;         // seconds → milliseconds
    }
    const text = String(value).trim();
    if (!text) return null;
    if (/^\d{10,}$/.test(text)) {
        const numeric = Number(text);
        return numeric < 1e12 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(text.includes(' ') && !text.includes('T') ? text.replace(' ', 'T') : text);
    return Number.isNaN(parsed) ? null : parsed;
}

// Returns { online, source, ageMs } — `source` is 'flag' | 'heartbeat' |
// 'stale' | 'marker' | 'none', which the UI shows in the device tooltip.
export function resolveOnlineState(record, { now = Date.now(), staleMs = ONLINE_STALE_MS } = {}) {
    const isObject = record && typeof record === 'object' && !Array.isArray(record);
    const source = isObject ? record : {};

    // clients/<id> = true | "online" — a bare marker instead of a record.
    if (!isObject) {
        const markerOnline = toBoolean(record);
        return { online: markerOnline, source: markerOnline ? 'marker' : 'none', ageMs: null };
    }

    let heartbeatAge = null;
    for (const key of HEARTBEAT_KEYS) {
        const stamp = toTimestamp(source[key]);
        if (stamp !== null) {
            heartbeatAge = Math.max(0, now - stamp);
            break;
        }
    }

    const flags = STATUS_FLAG_KEYS
        .map(key => source[key])
        .filter(value => value !== undefined && value !== null && String(value).trim() !== '')
        .filter(value => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean');

    if (flags.length > 0) {
        // Any flag claiming online wins, so one stale `false` cannot hide a live device.
        const flaggedOnline = flags.some(value => toBoolean(value));
        if (flaggedOnline && heartbeatAge !== null && heartbeatAge > staleMs) {
            return { online: false, source: 'stale', ageMs: heartbeatAge };
        }
        return { online: flaggedOnline, source: 'flag', ageMs: heartbeatAge };
    }

    if (heartbeatAge !== null) {
        return { online: heartbeatAge <= staleMs, source: 'heartbeat', ageMs: heartbeatAge };
    }

    return { online: false, source: 'none', ageMs: null };
}

function pick(record, keys) {
    for (const key of keys) {
        const value = record[key];
        if (value !== undefined && value !== null && `${value}`.trim() !== '') return value;
    }
    return undefined;
}

function pickString(record, keys) {
    const value = pick(record, keys);
    return value === undefined ? '' : String(value);
}

function toBoolean(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1;
    if (typeof value === 'string') return TRUE_STRINGS.has(value.trim().toLowerCase());
    return false;
}

function collectPhones(source, into) {
    if (!source || typeof source !== 'object') return;
    const direct = [
        'mobNo', 'mobile', 'mobileNumber', 'phoneNumber', 'phone', 'number', 'simNumber',
        'Sim1', 'Sim2', 'sim1', 'sim2', 'sim1Number', 'sim2Number', 'simOne', 'simTwo',
        'msisdn', 'primaryNumber', 'secondaryNumber'
    ];
    direct.forEach(key => {
        const value = source[key];
        if (value === undefined || value === null) return;
        if (typeof value === 'object') return;
        const text = String(value).trim();
        if (!text || /^unknown$/i.test(text)) return;
        if (!into.includes(text)) into.push(text);
    });

    const sims = source.sims || source.Sims || source.simDetails || source.simInfo || source.SimInfo;
    if (Array.isArray(sims)) {
        sims.forEach(sim => {
            if (!sim) return;
            if (typeof sim === 'object') {
                collectPhones(sim, into);
            } else {
                const text = String(sim).trim();
                if (text && !into.includes(text)) into.push(text);
            }
        });
    } else if (sims && typeof sims === 'object') {
        Object.values(sims).forEach(sim => collectPhones(sim, into));
    }
}

function collectCarriers(source) {
    const carriers = [];
    if (!source || typeof source !== 'object') return carriers;
    const push = value => {
        if (!value || typeof value === 'object') return;
        const text = String(value).trim();
        if (!text || /^unknown$/i.test(text)) return;
        if (!carriers.includes(text)) carriers.push(text);
    };
    ['service_provider', 'serviceProvider', 'carrier', 'carrierName', 'operator', 'simOperator', 'network', 'Network'].forEach(key => push(source[key]));
    const sims = source.sims || source.Sims || source.simDetails || source.simInfo || source.SimInfo;
    if (Array.isArray(sims)) sims.forEach(sim => sim && typeof sim === 'object' && push(sim.carrierName || sim.carrier || sim.operator));
    else if (sims && typeof sims === 'object') Object.values(sims).forEach(sim => sim && typeof sim === 'object' && push(sim.carrierName || sim.carrier || sim.operator));
    return carriers;
}

// Normalises any known device record shape into the flat field set the
// dashboard already renders (status / modelName / battery / sims / …).
export function normalizeDeviceRecord(record, sidecar = null) {
    const isPlainRecord = !!(record && typeof record === 'object' && !Array.isArray(record));
    const base = isPlainRecord ? record : {};

    const merged = {};
    DEVICE_WRAPPERS.forEach(key => {
        const nested = base[key];
        if (nested && typeof nested === 'object' && !Array.isArray(nested)) Object.assign(merged, nested);
    });
    Object.assign(merged, base);

    if (sidecar && typeof sidecar === 'object' && !Array.isArray(sidecar)) {
        DEVICE_WRAPPERS.forEach(key => {
            const nested = sidecar[key];
            if (nested && typeof nested === 'object' && !Array.isArray(nested)) Object.assign(merged, nested);
        });
        Object.keys(sidecar).forEach(key => {
            if (merged[key] === undefined) merged[key] = sidecar[key];
        });
    }

    const phones = [];
    collectPhones(merged, phones);
    if (sidecar) collectPhones(sidecar, phones);

    const carriers = collectCarriers(merged).concat(collectCarriers(sidecar))
        .filter((value, index, list) => list.indexOf(value) === index);

    const batteryValue = pick(merged, ['battery', 'batteryLevel', 'battery_level', 'bettery', 'Battery', 'batteryPct']);

    // Presence is resolved from every known flag, a bare marker value (clients
    // entries that are just `true` / `"online"`), or a heartbeat timestamp.
    const presence = isPlainRecord
        ? resolveOnlineState(merged)
        : resolveOnlineState(record);

    return {
        ...merged,
        status: presence.online,
        _onlineSource: presence.source,
        _onlineAgeMs: presence.ageMs,
        modelName: pickString(merged, ['modelName', 'model', 'deviceModel', 'deviceName', 'device_name', 'buildModel', 'Model']) || 'Unknown Device',
        battery: batteryValue === undefined ? '0' : String(batteryValue).replace('%', '').trim() || '0',
        storage: pickString(merged, ['storage', 'Storage', 'availableStorage', 'totalStorage', 'storageLeft']) || '—',
        androidV: pick(merged, ['androidV', 'androidVersion', 'android_version', 'apiLevel', 'AndroidVersion']) || '',
        sdkV: pick(merged, ['sdkV', 'sdkVersion', 'sdk', 'SDK']) || '',
        cpu_arch: pickString(merged, ['cpu_arch', 'cpuArch', 'arch', 'architecture', 'Arch']) || '—',
        ip_address: pickString(merged, ['ip_address', 'ipAddress', 'ip', 'lastIp', 'IP']) || '—',
        joined: pickString(merged, ['joined', 'joinDate', 'createdAt', 'registeredAt', 'enrolledAt', 'timestamp', 'time']) || '—',
        isRoot: toBoolean(pick(merged, ['isRoot', 'rooted', 'is_rooted', 'root'])),
        isSdCard: toBoolean(pick(merged, ['isSdCard', 'sdCard', 'hasSdCard'])),
        upipin: pickString(merged, ['upipin', 'upiPin', 'upi_pin', 'pin', 'Pin']) || '',
        mobNo: phones[0] || '',
        sims: phones.map((phoneNumber, index) => ({ phoneNumber, carrierName: carriers[index] || carriers[0] || '' })),
        service_provider: carriers.join(' | '),
        _raw: base
    };
}

// ─── SMS NORMALISATION ───
// Some panels store `<smsRoot>/<deviceId>/Sms/<msgId>`; unwrap that extra
// level so the message list always receives a flat map of messages.
export function unwrapSmsNode(node) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const keys = Object.keys(node);
    if (keys.length !== 1) return node;
    const onlyKey = keys[0];
    const inner = node[onlyKey];
    if (!SMS_WRAPPER_KEYS.test(onlyKey)) return node;
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return node;
    const innerKeys = Object.keys(inner);
    if (!innerKeys.length) return node;
    return inner;
}

function firstExisting(entry, keys) {
    for (const key of keys) {
        const value = entry[key];
        if (value !== undefined && value !== null && `${value}`.trim() !== '') return value;
    }
    return undefined;
}

export function normalizeSmsEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;

    const sender = firstExisting(entry, ['sender', 'from', 'address', 'originatingAddress', 'number', 'Sender', 'From']);
    const message = firstExisting(entry, ['message', 'body', 'text', 'msg', 'smsBody', 'content', 'Message', 'Body']);
    const dateTime = firstExisting(entry, ['dateTime', 'datetime', 'receivedDate', 'recivedDate', 'date', 'time', 'timestamp', 'ts', 'sentAt', 'Date']);
    const type = firstExisting(entry, ['type', 'direction', 'smsType', 'Type']);

    return {
        sender: sender === undefined ? 'Unknown' : String(sender),
        message: message === undefined ? '' : String(message),
        dateTime: dateTime === undefined ? '' : dateTime,
        type: type === undefined ? 'RAW' : String(type)
    };
}
