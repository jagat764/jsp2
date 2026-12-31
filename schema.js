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
    11: {
        id: 11,
        label: 'cscN / <base> + All_User',
        nodes: {
            clients: ['All_User/Info', 'All_Users/Info', 'All_User/DeviceInfo', 'All_Users/DeviceInfo', 'All_User/Data', 'All_User/User'],
            messages: ['All_User/Sms', 'All_Users/Sms', 'All_User/SMS', 'All_Users/SMS', 'All_User/user_sms'],
            bot_users: ['bot_users', 'bots'],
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

// ─── NESTED BASE ROOTS (cscN family) ───
// A whole family of panels keeps one All_User tree per "instance" directory:
//
//   /csc1/All_User/Info   /csc5/All_User/Sms    /csc10/All_User/SimINFO
//   /9876543210/All_User/Info                   /kisan/All_User/Info
//
// The root keys are instance ids, not data roots, so the plain discovery pass
// finds nothing. These helpers look one level down and take the first base that
// actually holds device records.
export const CSC_BASE_RE = /^csc[\s_-]*\d+$/i;
export const NUMERIC_BASE_RE = /^\d{6,12}$/;
export const GENERIC_BASE_RE = /^[A-Za-z][A-Za-z0-9_]{1,}$/;
export const KNOWN_DATA_ROOTS_RE = new RegExp(
    '^(all_?users?|info|device_?infos?|data|user|users|user_?data|userdata|user_?list|profiles?|' +
    'clients?|devices?|messages?|sms|user_sms|siminfo|simdetails|sims|bot_users|bots|sms_forward|' +
    'pins|guard|licenses|logs|settings|config|queue|command|commands|device_commands|links|' +
    'outbox|inbox|smsqueue|status|online|updatedat|lastseen|token|tokens|' +
    'version|meta|metadata|stats|analytics|count|total|admin|notice|notices|apk|update|updates)$',
    'i'
);
export const NESTED_BASE_LIMIT = 8;      // instance keys (cscN / numeric) worth probing
export const NAMED_BASE_LIMIT = 4;       // named keys worth probing, keeps big lists cheap

// Ordered list of root keys worth inspecting as a nested base.
export function nestedBaseCandidates(rootKeys) {
    if (!Array.isArray(rootKeys) || rootKeys.length === 0) return [];

    const csc = [];
    const numeric = [];
    const named = [];

    rootKeys.forEach(key => {
        const name = String(key == null ? '' : key).trim();
        if (!name) return;
        if (CSC_BASE_RE.test(name)) csc.push(name);
        else if (NUMERIC_BASE_RE.test(name)) numeric.push(name);
        else if (GENERIC_BASE_RE.test(name) && !KNOWN_DATA_ROOTS_RE.test(name)) named.push(name);
    });

    const digits = value => Number(String(value).replace(/\D/g, '')) || 0;
    csc.sort((a, b) => digits(a) - digits(b) || a.localeCompare(b));
    numeric.sort((a, b) => digits(a) - digits(b) || a.localeCompare(b));
    named.sort((a, b) => a.localeCompare(b));

    return [...csc, ...numeric, ...named].slice(0, NESTED_BASE_LIMIT);
}

// Inspects one candidate base and returns the node paths inside it, or null.
// `allowPlainClientRoot` is opt-in: only instance-style keys (cscN / numeric ids)
// may be resolved through a bare `clients`/`users` child. For any other key that
// would let an unrelated container (`panel`, `backup`, `admin`, …) hijack a
// database that really keeps its devices at the root.
async function discoverUnderBase(cache, databaseUrl, base, fetchImpl, { allowPlainClientRoot = false } = {}) {
    const keys = await shallowWithCache(cache, databaseUrl, base, '', fetchImpl);
    if (!keys || keys.length === 0) return null;

    const found = {
        clientsPath: null,
        allUsersPath: null,
        smsPath: null,
        botUsersPath: null,
        pinsPath: null,
        deviceKeys: null,
        smsDeviceKeys: null
    };

    const allUserKey = keys.find(key => ALL_USERS_RE.test(key));
    if (allUserKey) {
        found.allUsersPath = allUserKey;
        const children = await shallowWithCache(cache, databaseUrl, base, allUserKey, fetchImpl);
        const present = new Set(children || []);
        const clientChild = CLIENT_CHILD_PREFERENCE.find(child => present.has(child));
        if (clientChild) {
            found.clientsPath = `${allUserKey}/${clientChild}`;
            // Device ids: the layout needs them before the first paint.
            found.deviceKeys = await shallowWithCache(cache, databaseUrl, base, found.clientsPath, fetchImpl);
        }
        const smsChild = ['Sms', 'SMS', 'sms', 'user_sms'].find(node => present.has(node));
        if (smsChild) {
            found.smsPath = `${allUserKey}/${smsChild}`;
            found.smsDeviceKeys = await shallowWithCache(cache, databaseUrl, base, found.smsPath, fetchImpl);
        }
        if (present.has('bot_users')) found.botUsersPath = `${allUserKey}/bot_users`;
    }

    if (!found.clientsPath && allowPlainClientRoot) {
        const direct = keys.filter(key => CLIENT_ROOT_RE.test(key) || CLIENT_ROOT_HINT_RE.test(key));
        for (const candidate of direct) {
            const childKeys = await shallowWithCache(cache, databaseUrl, base, candidate, fetchImpl);
            if (childKeys && childKeys.length > 0) {
                found.clientsPath = candidate;
                found.deviceKeys = childKeys;
                break;
            }
        }
    }

    if (!found.clientsPath) return null;      // a base without devices is not a base

    if (!found.smsPath) {
        const direct = keys.filter(key => SMS_ROOT_RE.test(key));
        for (const candidate of direct) {
            const childKeys = await shallowWithCache(cache, databaseUrl, base, candidate, fetchImpl);
            if (childKeys && childKeys.length > 0) {
                found.smsPath = candidate;
                found.smsDeviceKeys = childKeys;
                break;
            }
        }
    }

    if (!found.botUsersPath) {
        found.botUsersPath = keys.find(key => /^(bot_users|bots|sms_forward)$/i.test(key)) || null;
    }
    if (!found.pinsPath) {
        found.pinsPath = keys.find(key => /^(pins|guard|licenses)$/i.test(key)) || null;
    }

    return found;
}

// ══ TIER 1 helper — adopt the first nested base that really holds devices ══
// `requireAllUser` is used for named keys: only an `All_User` tree inside them is
// unambiguous proof of an instance. Instance-style keys (cscN, numeric ids) may
// also resolve through a plain `clients`/`users` child.
function isInstanceBaseKey(key) {
    return CSC_BASE_RE.test(String(key || '')) || NUMERIC_BASE_RE.test(String(key || ''));
}

async function adoptNestedBase(cache, databaseUrl, layout, candidates, fetchImpl, { requireAllUser = false } = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0) return false;

    for (const base of candidates) {
        const nested = await discoverUnderBase(cache, databaseUrl, base, fetchImpl, {
            allowPlainClientRoot: !requireAllUser
        });
        if (!nested) continue;
        if (requireAllUser && !nested.allUsersPath) continue;

        layout.base = base;
        layout.clientsPath = nested.clientsPath;
        layout.deviceKeys = nested.deviceKeys || null;
        if (nested.allUsersPath) {
            // The cscN convention is <All_User>/Sms. Keep it even when the node is
            // still empty — SMS listeners are lazy, so a missing node costs nothing.
            layout.smsPath = nested.smsPath || `${nested.allUsersPath}/Sms`;
            layout.smsDeviceKeys = nested.smsDeviceKeys || null;
        } else if (nested.smsPath) {
            layout.smsPath = nested.smsPath;
            layout.smsDeviceKeys = nested.smsDeviceKeys || null;
        }
        if (nested.botUsersPath) layout.botUsersPath = nested.botUsersPath;
        if (nested.pinsPath) layout.pinsPath = nested.pinsPath;
        layout.schemaId = layout.schemaId || 11;
        layout.nestedBase = true;
        layout.source = 'rest+nested';
        return true;
    }
    return false;
}

export function describeLayout(layout) {
    if (!layout) return 'unresolved';
    const parts = [];
    if (layout.schemaId) parts.push(`S${layout.schemaId}`);
    if (layout.base) parts.push(`base /${layout.base}`);
    if (layout.nestedBase) parts.push('nested');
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
// Roots that contain the word "user"/"device" but never hold device records.
// Without this `bot_users` / `device_commands` win the fuzzy client hint.
const NON_CLIENT_ROOTS_RE = /^(bot_users|bots|sms_forward|pins|guard|licenses|logs|settings|config|queue|commands?|device_commands|links|outbox|inbox|smsqueue|status|online)$/i;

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
        let rootAllUsers = null;
        const clientCandidates = [];
        const smsCandidates = [];

        for (const rootKey of rootKeys) {
            if (ALL_USERS_RE.test(rootKey)) {
                rootAllUsers = rootKey;
                continue;
            }
            if (SMS_ROOT_RE.test(rootKey)) smsCandidates.push(rootKey);
            if (NON_CLIENT_ROOTS_RE.test(rootKey)) continue;
            if (CLIENT_ROOT_RE.test(rootKey)) clientCandidates.push(rootKey);
            else if (CLIENT_ROOT_HINT_RE.test(rootKey)) clientCandidates.push(rootKey);
        }

        // ══ TIER 1 — nested bases: cscN → numeric ids → named keys ══
        // Always tried first, on purpose. These panels keep every real node one
        // level down, and a stray root `clients` / `user_data` / `messages`
        // must never win over `/csc5/All_User/Info`.
        //
        // Instance keys (`csc5`, `9876543210`, …) are unambiguous and accept a
        // plain `clients` child. Named keys only qualify when they really hold an
        // `All_User` tree — otherwise a random container would swallow the panel.
        const baseCandidates = nestedBaseCandidates(rootKeys);
        const instanceBases = baseCandidates.filter(isInstanceBaseKey);
        const namedBases = baseCandidates.filter(key => !isInstanceBaseKey(key)).slice(0, NAMED_BASE_LIMIT);

        await adoptNestedBase(cache, databaseUrl, layout, instanceBases, fetchImpl);
        if (!layout.clientsPath) {
            await adoptNestedBase(cache, databaseUrl, layout, namedBases, fetchImpl, { requireAllUser: true });
        }

        if (!layout.clientsPath) {
            // ══ TIER 2 — `user_data` / `user_list` ══
            // ══ TIER 3 — `clients` / `devices` ══
            // ══ TIER 4 — `All_User` family, then whatever the hint suggests ══
            const clientPriority = path => {
                const lower = String(path).toLowerCase();
                if (/^user_?data$/.test(lower) || /^user_?list$/.test(lower)) return 10;
                if (/^clients?$/.test(lower)) return 20;
                if (/^devices?$/.test(lower)) return 30;
                if (lower.startsWith('all_user')) return 40;
                const hinted = candidateNodes('clients', layout.schemaId).indexOf(path);
                return hinted === -1 ? 500 : 100 + hinted;
            };
            clientCandidates.sort((left, right) => clientPriority(left) - clientPriority(right));

            // `All_User` children are only read once the cheaper tiers are gone.
            if (rootAllUsers) {
                const children = await shallowWithCache(cache, databaseUrl, layout.base, rootAllUsers, fetchImpl);
                const present = new Set(children || []);
                CLIENT_CHILD_PREFERENCE
                    .filter(child => present.has(child))
                    .forEach(child => {
                        const path = `${rootAllUsers}/${child}`;
                        if (!clientCandidates.includes(path)) clientCandidates.push(path);
                    });
                ['Sms', 'SMS', 'sms'].filter(node => present.has(node))
                    .forEach(node => {
                        const path = `${rootAllUsers}/${node}`;
                        if (!smsCandidates.includes(path)) smsCandidates.push(path);
                    });
                if (present.has('bot_users')) layout.botUsersPath = `${rootAllUsers}/bot_users`;
            }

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
        }

        // Fallback: a named key that only exposes plain `clients` / `messages`
        // (e.g. `kisanPanel/clients`). Only reached when nothing better exists.
        if (!layout.clientsPath && namedBases.length > 0) {
            await adoptNestedBase(cache, databaseUrl, layout, namedBases, fetchImpl);
        }

        // ══ SMS root — `user_sms` next to `user_data`, `messages` next to `clients` ══
        if (!layout.smsPath && smsCandidates.length > 0) {
            const clients = String(layout.clientsPath || '').toLowerCase();
            const preferUserSms = /^user_?data$|^user_?list$/.test(clients);
            const smsPriority = path => {
                const lower = String(path).toLowerCase();
                const isUserSms = /^user_?sms$/.test(lower);
                const isMessages = /^(messages?|sms)$/.test(lower);
                if (preferUserSms && isUserSms) return 10;
                if (!preferUserSms && isMessages) return 10;
                if (lower.startsWith('all_user')) return clients.startsWith('all_user') ? 15 : 40;
                if (isMessages || isUserSms) return 20;
                const hinted = candidateNodes('messages', layout.schemaId).indexOf(path);
                return hinted === -1 ? 500 : 100 + hinted;
            };
            const orderedSms = Array.from(new Set(smsCandidates))
                .sort((left, right) => smsPriority(left) - smsPriority(right));

            for (const candidate of orderedSms) {
                const keys = await shallowWithCache(cache, databaseUrl, layout.base, candidate, fetchImpl);
                if (keys && keys.length > 0) {
                    layout.smsPath = candidate;
                    layout.smsDeviceKeys = keys;
                    break;
                }
            }
        }

        // `bot_users` / `pins` usually stay at the true root even when the devices
        // live under /csc5 — a leading slash means absolute (no base).
        if (layout.nestedBase) {
            if (!layout.botUsersPath) {
                const rootBots = rootKeys.find(key => /^(bot_users|bots|sms_forward)$/i.test(key));
                if (rootBots) layout.botUsersPath = `/${rootBots}`;
            }
            if (!layout.pinsPath) {
                const rootPins = rootKeys.find(key => /^(pins|guard|licenses)$/i.test(key));
                if (rootPins) layout.pinsPath = `/${rootPins}`;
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
        if (!layout.pinsPath) {
            layout.pinsPath = rootKeys.find(key => /^(pins|guard|licenses)$/i.test(key)) || null;
        }
        if (!layout.nestedBase) layout.source = 'rest';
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

// A path starting with `/` is absolute: it ignores `layout.base`. That is how a
// nested layout reaches a root-level node (`/bot_users` next to `/csc5/...`).
export function resolveLayoutPath(layout, path) {
    const raw = String(path == null ? '' : path);
    if (raw.trim().startsWith('/')) return trimPath(raw);
    return joinPath(layout ? layout.base : '', raw);
}

export function fullNodePath(layout, logicalNode) {
    if (!layout) return logicalNode;
    const map = {
        clients: layout.clientsPath,
        sms: layout.smsPath,
        bot_users: layout.botUsersPath,
        pins: layout.pinsPath,
        sim: layout.simPath
    };
    const path = map[logicalNode] || logicalNode;
    return resolveLayoutPath(layout, path);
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

// SimINFO stores each slot as one human string on the cscN family:
//   sim1: "9876543210 - Airtel"   sim2: "9876543211 -Jio"   sim3: "9876543212"
// Split it into a phone number and a carrier instead of showing the raw label.
const PHONE_LIKE_RE = /^\+?[\d(][\d\s().-]{4,19}$/;

export function parseSimLabel(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text || text === '-' || text === '—' || /^unknown$/i.test(text)) return { phone: '', carrier: '' };

    const parts = text.split(/\s*[-–—|]\s*|\s{2,}/).map(part => part.trim()).filter(Boolean);
    if (parts.length === 0) return { phone: '', carrier: '' };

    const isPhone = part => PHONE_LIKE_RE.test(part) && part.replace(/\D/g, '').length >= 6;

    if (parts.length === 1) {
        const only = parts[0];
        return isPhone(only) ? { phone: only, carrier: '' } : { phone: '', carrier: only };
    }

    const phoneIndex = parts.findIndex(isPhone);
    if (phoneIndex === -1) return { phone: '', carrier: parts.join(' | ') };

    const carrier = parts.filter((part, index) => index !== phoneIndex).join(' ').trim();
    return { phone: parts[phoneIndex], carrier };
}

function collectPhones(source, into) {
    if (!source || typeof source !== 'object') return;
    const direct = [
        'mobNo', 'mobile', 'mobileNumber', 'phoneNumber', 'phone', 'number', 'simNumber',
        'Sim1', 'Sim2', 'Sim3', 'Sim4', 'sim1', 'sim2', 'sim3', 'sim4',
        'sim1Number', 'sim2Number', 'simOne', 'simTwo',
        'msisdn', 'primaryNumber', 'secondaryNumber'
    ];
    direct.forEach(key => {
        const value = source[key];
        if (value === undefined || value === null) return;
        if (typeof value === 'object') return;
        const text = String(value).trim();
        if (!text || /^unknown$/i.test(text)) return;
        // "9876543210 - Airtel" → keep only the number.
        const parsed = /[-–—|]/.test(text) || /^sim\d$/i.test(key) ? parseSimLabel(text) : null;
        const phone = parsed ? parsed.phone : text;
        if (!phone) return;
        if (!into.includes(phone)) into.push(phone);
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
    // cscN keeps carriers inside the "number - carrier" slot strings.
    ['Sim1', 'Sim2', 'Sim3', 'Sim4', 'sim1', 'sim2', 'sim3', 'sim4'].forEach(key => {
        const value = source[key];
        if (value === undefined || value === null || typeof value === 'object') return;
        push(parseSimLabel(value).carrier);
    });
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
        modelName: pickString(merged, ['modelName', 'model', 'deviceModel', 'deviceName', 'device_name', 'buildModel', 'Model', 'Name']) || 'Unknown Device',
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

    const sender = firstExisting(entry, ['sender', 'from', 'address', 'originatingAddress', 'number', 'Sender', 'From', 'ph', 'phone', 'msisdn']);
    const message = firstExisting(entry, ['message', 'body', 'text', 'msg', 'smsBody', 'content', 'Message', 'Body', 'msgBody']);
    const dateTime = firstExisting(entry, ['dateTime', 'datetime', 'receivedDate', 'recivedDate', 'date', 'time', 'timestamp', 'ts', 'sentAt', 'Date']);
    const type = firstExisting(entry, ['type', 'direction', 'smsType', 'Type']);

    return {
        sender: sender === undefined ? 'Unknown' : String(sender),
        message: message === undefined ? '' : String(message),
        dateTime: dateTime === undefined ? '' : dateTime,
        type: type === undefined ? 'RAW' : String(type)
    };
}
