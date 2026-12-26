import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";

// ─── All Firebase Realtime Database URLs ───
const firebaseConfigs = {
    killerBoy:      { databaseURL: "https://killer-boy-3eac3-default-rtdb.firebaseio.com" },
    knsnsn:         { databaseURL: "https://knsnsn-8a8eb-default-rtdb.firebaseio.com" },
    krishLattu:     { databaseURL: "https://krish-lattu-default-rtdb.firebaseio.com" },
    koya:           { databaseURL: "https://koya-7acd9-default-rtdb.firebaseio.com" },
    kumar:          { databaseURL: "https://kumar-4d93e-default-rtdb.firebaseio.com" },
    leBhaii:        { databaseURL: "https://le-bhaii-default-rtdb.firebaseio.com" },
    lol:            { databaseURL: "https://lol-3e5e7-default-rtdb.firebaseio.com" },
    mame:           { databaseURL: "https://mame-23169-default-rtdb.firebaseio.com" },
    mast:           { databaseURL: "https://mast-d6890-default-rtdb.asia-southeast1.firebasedatabase.app" },
    matrixpannel81: { databaseURL: "https://matrixpannel81-default-rtdb.firebaseio.com" },
    mrSk:           { databaseURL: "https://mr-sk-ff683-default-rtdb.firebaseio.com" },
    ne:             { databaseURL: "https://ne-2db23-default-rtdb.asia-southeast1.firebasedatabase.app" },
    nehapannel:     { databaseURL: "https://nehapannel-6b62c-default-rtdb.firebaseio.com" },
    newgodx:        { databaseURL: "https://newgodx-5b008-default-rtdb.asia-southeast1.firebasedatabase.app" },
    newp:           { databaseURL: "https://newp-b4b77-default-rtdb.firebaseio.com" },
    nidhiRani:      { databaseURL: "https://nidhi-rani-default-rtdb.firebaseio.com" },
    nyawala:        { databaseURL: "https://nyawala-3e7c3-default-rtdb.asia-southeast1.firebasedatabase.app" },
    nkdfudvala:     { databaseURL: "https://nkdfudvala-default-rtdb.firebaseio.com" },
    panelAbc35:     { databaseURL: "https://panel-abc35-default-rtdb.firebaseio.com" },
    pikachuPanel:   { databaseURL: "https://pikachu-panel-default-rtdb.firebaseio.com" }
};

// ─── DATABASE CONNECTION DESCRIPTORS (lazy) ───
// Each entry keeps the original `{ name, url, app, db }` shape, but `app` and
// `db` are lazy getters: the Firebase app is only created the first time the
// entry is actually touched. Booting the panel no longer allocates ~20 apps
// and WebSocket connections at once on low-RAM Android devices.
export const dbConnections = Object.entries(firebaseConfigs).map(([name, cfg]) => {
    let appInstance = null;
    let dbInstance = null;

    const connection = {
        name,
        url: cfg.databaseURL,
        config: cfg,
        get app() {
            if (!appInstance) {
                appInstance = initializeApp(cfg, name);   // unique app name per URL
            }
            return appInstance;
        },
        get db() {
            if (!dbInstance) {
                dbInstance = getDatabase(connection.app);
            }
            return dbInstance;
        }
    };

    return connection;
});

// ─── BACKWARD-COMPATIBLE NAME MAPS ───
// `databases[name]` and `dbLabels[name]` keep working exactly as before, but the
// database handle is resolved lazily through the descriptor above.
export const databases = {};
export const dbLabels = {};

for (const connection of dbConnections) {
    dbLabels[connection.name] = connection.name;
    Object.defineProperty(databases, connection.name, {
        enumerable: true,
        configurable: true,
        get() { return connection.db; }
    });
}

export function getConnection(name) {
    return dbConnections.find(c => c.name === name) || null;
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
//       killerBoy: { schema: 6 },
//
//       // data lives under a base prefix (/csc5, /5, …)
//       koya: { base: "csc5" },
//
//       // or pin the exact paths (skips detection entirely)
//       mast: {
//           base: "",
//           clientsPath: "All_User/Info",
//           smsPath: "All_User/Sms",
//           botUsersPath: "All_User/bot_users",
//           pinsPath: "pins",
//           simPath: "All_User/SimINFO"
//       }
//   };
export const dbSchemas = {};
