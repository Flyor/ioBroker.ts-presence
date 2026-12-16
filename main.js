'use strict';

const utils = require('@iobroker/adapter-core');
const { fetchServer, searchServers } = require('./lib/tsviewer');
const { serverBanners, personBanners } = require('./lib/banners');
const {
    toIdPart,
    personId,
    isReservedPersonName,
    assignUid,
    normalizePersons,
    matchPerson,
    clientStatus,
    renderList,
    filterItems,
    groupByChannel,
    esc,
} = require('./lib/presence');
const pkg = require('./package.json');

const MIN_INTERVAL = 60;
const MAX_INTERVAL = 3600;
const FETCH_TIMEOUT = 20000;
/** data of a server is used for at least this time after the last successful request */
const MIN_DATA_AGE = 5 * 60 * 1000;
/** several alias writes within this time are stored together */
const ALIAS_DELAY = 1000;

/**
 * Clamps a number into a range.
 *
 * @param {unknown} v - value
 * @param {number} min - minimum
 * @param {number} max - maximum
 * @param {number} def - default when not a number
 * @returns {number} clamped value
 */
function clamp(v, min, max, def) {
    const n = Number(v);
    if (!Number.isFinite(n)) {
        return def;
    }
    return Math.min(max, Math.max(min, Math.round(n)));
}

class TsPresence extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
     */
    constructor(options) {
        super({ ...options, name: 'ts-presence' });
        this.servers = [];
        this.persons = [];
        /** last good data per server key, removed when it is outdated */
        this.lastGood = new Map();
        /** time of the last successful request per server key (ms) */
        this.lastGoodAt = new Map();
        /** servers whose client data has been cleared because it was outdated */
        this.cleared = new Set();
        /** objects that were kept because of custom settings (log once) */
        this.keptLogged = new Set();
        /** alias writes waiting to be stored: client id -> name */
        this.pendingAliases = new Map();
        this.aliasTimer = undefined;
        /** client object keys per server key */
        this.clientKeys = new Map();
        /** servers currently failing (log once) */
        this.failing = new Set();
        /** person key -> online since (ms) */
        this.onlineSince = new Map();
        /** person key -> unique identifier used for the person banners */
        this.personUid = new Map();
        this.timer = undefined;
        this.unloading = false;
        this.interval = MIN_INTERVAL;
        this.warnMin = 5;
        this.awayMin = 30;
        this.clientObjects = true;
        this.display = {
            warnMin: 5,
            awayMin: 30,
            hideInactive: false,
            groupByChannel: false,
            channelFilter: '',
            channelExclude: '',
        };
        /** servers that delivered data at least once since start (for the info log) */
        this.seenOnce = new Set();
        this.userAgent = `ioBroker.ts-presence/${pkg.version} (+https://github.com/Flyor/ioBroker.ts-presence)`;

        this.on('ready', this.onReady.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    /**
     * Startup.
     */
    async onReady() {
        try {
            await this.setStateChangedAsync('info.connection', false, true);
            this.readConfig();
            if (!this.servers.length) {
                this.log.warn(
                    'No TSViewer server configured. Please add at least one server in the instance settings.',
                );
            }
            await this.createObjects();
            await this.removeStaleObjects();
            await this.restorePersonState();
            this.log.info(
                `Watching ${this.servers.length} server(s): ${
                    this.servers.map(s => `${s.name} (ID ${s.id})`).join(', ') || '-'
                }; ${this.persons.length} person(s): ${
                    this.persons.map(p => p.name).join(', ') || '-'
                }; interval ${this.interval}s`,
            );
            if (this.clientObjects) {
                this.subscribeStates('servers.*.clients.*.alias');
            }
            // small random start delay, then poll in a timeout chain
            this.schedule(1000 + Math.floor(Math.random() * 9000));
        } catch (e) {
            this.log.error(`Startup failed: ${e instanceof Error ? e.stack : e}`);
        }
    }

    /**
     * Reads and validates the instance configuration.
     */
    readConfig() {
        const cfg = this.config;
        const requested = Number(cfg.interval);
        this.interval = clamp(cfg.interval, MIN_INTERVAL, MAX_INTERVAL, MIN_INTERVAL);
        if (Number.isFinite(requested) && requested !== this.interval) {
            this.log.warn(
                `Interval ${requested}s is outside ${MIN_INTERVAL}-${MAX_INTERVAL}s, using ${this.interval}s`,
            );
        }
        this.warnMin = clamp(cfg.idleWarnMin, 1, 1440, 5);
        this.awayMin = clamp(cfg.idleAwayMin, 1, 1440, 30);
        if (this.warnMin > this.awayMin) {
            this.log.warn(
                `"Idle from" (${this.warnMin} min) is greater than "Away from" (${this.awayMin} min), using ${this.awayMin} min for both`,
            );
            this.warnMin = this.awayMin;
        }
        this.clientObjects = cfg.clientObjects !== false;
        this.display = {
            warnMin: this.warnMin,
            awayMin: this.awayMin,
            hideInactive: cfg.hideInactive === true,
            groupByChannel: cfg.groupByChannel === true,
            channelFilter: String(cfg.channelFilter || ''),
            channelExclude: String(cfg.channelExclude || ''),
        };
        const seen = new Set();
        this.servers = [];
        const rows = Array.isArray(cfg.servers) ? cfg.servers : [];
        for (const r of rows) {
            const id = Number(r && r.tsviewerId);
            if (!r || r.enabled === false || !Number.isInteger(id) || id <= 0) {
                continue;
            }
            const key = `s${id}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            this.servers.push({ key, id, name: String(r.name || '').trim() || `TSViewer ${id}` });
        }
        this.persons = normalizePersons(cfg.persons);
        /** @type {Array<Record<string, unknown> | null>} */
        const rawPersons = Array.isArray(cfg.persons) ? cfg.persons : [];
        const named = rawPersons.filter(r => r && typeof r === 'object' && String(r.name || '').trim()).length;
        if (named > this.persons.length) {
            this.log.warn(
                `${named - this.persons.length} person(s) ignored: the name differs from another person only in case, accents or special characters`,
            );
        }
        for (const p of this.persons) {
            if (isReservedPersonName(p.name)) {
                this.log.warn(
                    `The person name "${p.name}" is used by the adapter itself, its objects are created as persons.${personId(p.name)}`,
                );
            }
        }
    }

    /**
     * @param {string} id - relative state id
     * @param {string} name - name
     * @param {ioBroker.CommonType} type - type
     * @param {string} role - role
     * @param {Partial<ioBroker.StateCommon>} [extra] - more common fields
     */
    async ensureState(id, name, type, role, extra = {}) {
        await this.extendObjectAsync(id, {
            type: 'state',
            common: { name, type, role, read: true, write: false, ...extra },
            native: {},
        });
    }

    /**
     * Creates the static object tree for configured servers and persons.
     */
    async createObjects() {
        await this.extendObjectAsync('servers', { type: 'folder', common: { name: 'Servers' }, native: {} });
        for (const s of this.servers) {
            const b = `servers.${s.key}`;
            await this.extendObjectAsync(b, { type: 'device', common: { name: s.name }, native: { tsviewerId: s.id } });
            await this.ensureState(`${b}.reachable`, 'Data received from TSViewer', 'boolean', 'indicator.reachable', {
                def: false,
            });
            await this.ensureState(
                `${b}.unreachable`,
                'No data from TSViewer',
                'boolean',
                'indicator.maintenance.unreach',
                { def: true },
            );
            await this.ensureState(`${b}.serverName`, 'Server name', 'string', 'text', { def: '' });
            await this.ensureState(`${b}.clientsOnline`, 'Clients online', 'number', 'value', { def: 0 });
            await this.ensureState(`${b}.maxClients`, 'Slots', 'number', 'value', { def: 0 });
            await this.ensureState(`${b}.connectUrl`, 'Connect link', 'string', 'url', { def: '' });
            await this.ensureState(`${b}.viewerUrl`, 'TSViewer page', 'string', 'url', { def: '' });
            await this.ensureState(`${b}.lastUpdate`, 'Time of TSViewer data', 'number', 'date', { def: 0 });
            await this.ensureState(`${b}.clientList`, 'Online clients (JSON)', 'string', 'json', { def: '[]' });
            await this.ensureState(`${b}.html`, 'Online clients (HTML)', 'string', 'html', { def: '' });
            await this.ensureState(`${b}.channels`, 'Occupied channels (JSON)', 'string', 'json', { def: '[]' });
            await this.writeBanners(b, serverBanners(s.id), `Banner images of ${s.name} (for VIS)`);
            if (this.clientObjects) {
                await this.extendObjectAsync(`${b}.clients`, {
                    type: 'channel',
                    common: { name: 'Online clients' },
                    native: {},
                });
            }
            this.clientKeys.set(s.key, new Set());
        }

        await this.extendObjectAsync('persons', { type: 'folder', common: { name: 'Persons' }, native: {} });
        await this.ensureState('persons.onlineCount', 'Persons online', 'number', 'value', { def: 0 });
        await this.ensureState('persons.anyOnline', 'Any person online', 'boolean', 'indicator', { def: false });
        await this.ensureState('persons.onlineList', 'Persons online (JSON)', 'string', 'json', { def: '[]' });
        await this.ensureState('persons.html', 'Persons online (HTML)', 'string', 'html', { def: '' });
        for (const p of this.persons) {
            const b = `persons.${personId(p.name)}`;
            const uid = p.uids[0] || (await this.learnedUid(p, b));
            await this.extendObjectAsync(b, {
                type: 'channel',
                common: { name: p.name },
                native: { uid, uidFrom: p.uids.length ? 'config' : 'nick' },
            });
            await this.ensureState(`${b}.online`, 'Online', 'boolean', 'indicator', { def: false });
            await this.ensureState(`${b}.nick`, 'Nickname', 'string', 'text', { def: '' });
            await this.ensureState(`${b}.server`, 'Server', 'string', 'text', { def: '' });
            await this.ensureState(`${b}.channel`, 'Channel', 'string', 'text', { def: '' });
            await this.ensureState(`${b}.status`, 'Status', 'string', 'text', { def: '' });
            await this.ensureState(`${b}.away`, 'Away', 'boolean', 'indicator', { def: false });
            await this.ensureState(`${b}.inputMuted`, 'Microphone muted', 'boolean', 'indicator', { def: false });
            await this.ensureState(`${b}.outputMuted`, 'Speakers muted', 'boolean', 'indicator', { def: false });
            await this.ensureState(`${b}.idleMin`, 'Idle time', 'number', 'value', { def: 0, unit: 'min' });
            await this.ensureState(`${b}.onlineSince`, 'Online since', 'number', 'date', { def: 0 });
            await this.ensureState(`${b}.lastSeen`, 'Last seen', 'number', 'date', { def: 0 });
            if (uid) {
                this.personUid.set(personId(p.name), uid);
            }
            await this.writeBanners(b, personBanners(uid), `Banner images of ${p.name} (for VIS)`);
        }
    }

    /**
     * Creates the banner channel with one URL state per size.
     *
     * @param {string} base - relative id of the server or person
     * @param {import('./lib/types').Banner[]} banners - banners
     * @param {string} title - channel name
     */
    async writeBanners(base, banners, title) {
        await this.extendObjectAsync(`${base}.banner`, { type: 'channel', common: { name: title }, native: {} });
        for (const bn of banners) {
            const id = `${base}.banner.${bn.key}`;
            await this.ensureState(id, bn.name, 'string', 'url', { def: '' });
            await this.setStateChangedAsync(id, bn.url, true);
        }
    }

    /**
     * Unique identifier of a person without configured UID, learned earlier when the nickname matched.
     *
     * @param {import('./lib/types').PersonDef} p - person
     * @param {string} base - relative id of the person
     * @returns {Promise<string>} uid or ''
     */
    async learnedUid(p, base) {
        if (!p.nickPrefix) {
            return '';
        }
        const obj = await this.getObjectAsync(base);
        const native = (obj && obj.native) || {};
        if (native.uidFrom) {
            return native.uidFrom === 'nick' ? String(native.uid || '') : '';
        }
        // objects of versions before 0.3.6: take it from the banner URL
        const st = await this.getStateAsync(`${base}.banner.large`);
        const m = st && typeof st.val === 'string' ? st.val.match(/_t-i\/([^/]+)\.png$/) : null;
        return m ? decodeURIComponent(m[1]) : '';
    }

    /**
     * Removes objects of servers / persons that are no longer configured, and old client objects.
     */
    async removeStaleObjects() {
        const ns = this.namespace;
        const wantedServers = new Set(this.servers.map(s => `${ns}.servers.${s.key}`));
        const devs = await this.getObjectViewAsync('system', 'device', {
            startkey: `${ns}.servers.`,
            endkey: `${ns}.servers.香`,
        });
        for (const row of devs.rows) {
            if (!wantedServers.has(row.id)) {
                this.log.info(`Removing objects of server ${row.id}`);
                if (!(await this.removeTree(row.id))) {
                    await this.writeServerRemoved(row.id.slice(ns.length + 1));
                }
            }
        }
        for (const s of this.servers) {
            // client objects are transient: start empty
            await this.removeClients(`servers.${s.key}`);
            if (!this.clientObjects) {
                await this.removeTree(`servers.${s.key}.clients`);
            }
        }
        for (const id of ['html', 'onlineCount', 'anyOnline', 'onlineList']) {
            await this.removeChildren(`persons.${id}`);
        }
        const wantedPersons = new Set(this.persons.map(p => `${ns}.persons.${personId(p.name)}`));
        const chs = await this.getObjectViewAsync('system', 'channel', {
            startkey: `${ns}.persons.`,
            endkey: `${ns}.persons.香`,
        });
        for (const row of chs.rows) {
            // only the person channels themselves (persons.<name>), not their sub-channels (banner)
            if (row.id.split('.').length !== ns.split('.').length + 2) {
                continue;
            }
            if (!wantedPersons.has(row.id)) {
                this.log.info(`Removing objects of person ${row.id}`);
                if (!(await this.removeTree(row.id))) {
                    await this.writePersonOffline(row.id.slice(ns.length + 1));
                }
            }
        }
    }

    /**
     * Deletes an object of this instance with all children, unless one of them has custom settings
     * (history, SQL, ...). Those objects are kept and a warning is logged instead.
     *
     * @param {string} id - relative or full id inside this instance
     * @returns {Promise<boolean>} false if the objects were kept, otherwise true
     */
    async removeTree(id) {
        const ns = `${this.namespace}.`;
        const rel = id.startsWith(ns) ? id.slice(ns.length) : id;
        const full = ns + rel;
        const own = await this.getObjectAsync(rel);
        if (!own) {
            return true;
        }
        const children = await this.getForeignObjectsAsync(`${full}.*`);
        const custom = [own, ...Object.values(children || {})].filter(
            o => o && o.common && o.common.custom && Object.keys(o.common.custom).length,
        );
        if (custom.length) {
            if (!this.keptLogged.has(full)) {
                this.keptLogged.add(full);
                this.log.warn(
                    `Not deleting ${full}: ${custom.length} object(s) have custom settings (e.g. history). Delete it manually if it is no longer needed.`,
                );
            }
            return false;
        }
        await this.delObjectAsync(rel, { recursive: true });
        return true;
    }

    /**
     * Writes the states of a person that is not online (or whose data is outdated).
     *
     * @param {string} b - relative id of the person
     */
    async writePersonOffline(b) {
        await this.setStateChangedAsync(`${b}.online`, false, true);
        await this.setStateChangedAsync(`${b}.nick`, '', true);
        await this.setStateChangedAsync(`${b}.server`, '', true);
        await this.setStateChangedAsync(`${b}.channel`, '', true);
        await this.setStateChangedAsync(`${b}.status`, 'offline', true);
        await this.setStateChangedAsync(`${b}.away`, false, true);
        await this.setStateChangedAsync(`${b}.inputMuted`, false, true);
        await this.setStateChangedAsync(`${b}.outputMuted`, false, true);
        await this.setStateChangedAsync(`${b}.idleMin`, 0, true);
        await this.setStateChangedAsync(`${b}.onlineSince`, 0, true);
    }

    /**
     * Removes the objects of a client that left. If they are kept because of custom settings,
     * the states are set to "offline".
     *
     * @param {string} cb - relative id of the client
     */
    async removeClient(cb) {
        if (await this.removeTree(cb)) {
            return;
        }
        await this.setStateChangedAsync(`${cb}.channel`, '', true);
        await this.setStateChangedAsync(`${cb}.status`, 'offline', true);
        await this.setStateChangedAsync(`${cb}.away`, false, true);
        await this.setStateChangedAsync(`${cb}.awayMessage`, '', true);
        await this.setStateChangedAsync(`${cb}.inputMuted`, false, true);
        await this.setStateChangedAsync(`${cb}.outputMuted`, false, true);
        await this.setStateChangedAsync(`${cb}.idleMin`, 0, true);
    }

    /**
     * Removes all client objects of a server.
     *
     * @param {string} b - relative id of the server
     */
    async removeClients(b) {
        const prefix = `${this.namespace}.${b}.clients.`;
        const ch = await this.getObjectViewAsync('system', 'channel', { startkey: prefix, endkey: `${prefix}香` });
        for (const row of ch.rows) {
            // only the client channels, not nested ones
            if (row.id.split('.').length === prefix.split('.').length) {
                await this.removeClient(row.id.slice(this.namespace.length + 1));
            }
        }
    }

    /**
     * Resets the states of a server that is no longer configured, but whose objects are kept
     * because of custom settings.
     *
     * @param {string} b - relative id of the server
     */
    async writeServerRemoved(b) {
        await this.setStateChangedAsync(`${b}.reachable`, false, true);
        await this.setStateChangedAsync(`${b}.unreachable`, true, true);
        await this.setStateChangedAsync(`${b}.clientsOnline`, 0, true);
        await this.setStateChangedAsync(`${b}.clientList`, '[]', true);
        await this.setStateChangedAsync(`${b}.channels`, '[]', true);
        await this.setStateChangedAsync(`${b}.html`, renderList([], this.display), true);
        await this.removeClients(b);
    }

    /**
     * Removes objects below one of the adapter's own states. Versions before 0.3.6 created them
     * when a person had the same name as the state (e.g. "html").
     *
     * @param {string} id - relative id of the state
     */
    async removeChildren(id) {
        const full = `${this.namespace}.${id}`;
        const children = Object.entries((await this.getForeignObjectsAsync(`${full}.*`)) || {});
        if (!children.length) {
            return;
        }
        if (children.some(([, o]) => o && o.common && o.common.custom && Object.keys(o.common.custom).length)) {
            this.log.warn(
                `Not deleting the old objects below ${full}: they have custom settings (e.g. history). Delete them manually if they are no longer needed.`,
            );
            return;
        }
        this.log.info(`Removing ${children.length} old object(s) below ${full}`);
        for (const [childId] of children) {
            await this.delObjectAsync(childId.slice(this.namespace.length + 1));
        }
    }

    /**
     * Restores "online since" after a restart.
     */
    async restorePersonState() {
        for (const p of this.persons) {
            const b = `persons.${personId(p.name)}`;
            const on = await this.getStateAsync(`${b}.online`);
            const since = await this.getStateAsync(`${b}.onlineSince`);
            if (on && on.val === true && since && typeof since.val === 'number' && since.val > 0) {
                this.onlineSince.set(personId(p.name), since.val);
            }
        }
    }

    /**
     * @param {number} ms - delay
     */
    schedule(ms) {
        if (this.unloading) {
            return;
        }
        this.timer = this.setTimeout(() => {
            this.timer = undefined;
            this.poll()
                .catch(e => this.log.error(`Poll failed: ${e instanceof Error ? e.stack : e}`))
                .finally(() => this.schedule(this.interval * 1000 + Math.floor(Math.random() * 5000)));
        }, ms);
    }

    /**
     * One polling round over all servers.
     */
    async poll() {
        let okCount = 0;
        for (const s of this.servers) {
            if (this.unloading) {
                return;
            }
            try {
                const data = await fetchServer(s.id, this.userAgent, FETCH_TIMEOUT);
                this.lastGood.set(s.key, data);
                this.lastGoodAt.set(s.key, Date.now());
                this.cleared.delete(s.key);
                okCount++;
                if (this.failing.delete(s.key)) {
                    this.log.info(`TSViewer data for ${s.name} available again`);
                }
                if (!this.seenOnce.has(s.key)) {
                    this.seenOnce.add(s.key);
                    this.log.info(
                        `Server ${s.name} (ID ${s.id}): "${data.name}", ${data.clientsOnline}/${data.maxClients} online`,
                    );
                }
                this.logServerDebug(s, data);
                await this.writeServer(s, data);
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                if (!this.failing.has(s.key)) {
                    this.failing.add(s.key);
                    this.log.warn(`Cannot read TSViewer data for ${s.name} (ID ${s.id}): ${msg}`);
                } else {
                    this.log.debug(`Still no TSViewer data for ${s.name}: ${msg}`);
                }
                await this.setStateChangedAsync(`servers.${s.key}.reachable`, false, true);
                await this.setStateChangedAsync(`servers.${s.key}.unreachable`, true, true);
                await this.expireServer(s);
            }
        }
        if (this.unloading) {
            return;
        }
        const personsOnline = await this.writePersons();
        await this.setStateChangedAsync('info.connection', okCount > 0, true);
        this.log.debug(
            `Round done: ${okCount}/${this.servers.length} server(s) read, ${personsOnline}/${this.persons.length} person(s) online, next in ~${this.interval}s`,
        );
    }

    /**
     * Drops the cached data of a server when the last successful request is too long ago. A short
     * outage is bridged, afterwards nobody is shown as online any more.
     *
     * @param {import('./lib/types').ServerDef} s - server
     */
    async expireServer(s) {
        const maxAge = Math.max(MIN_DATA_AGE, 3 * this.interval * 1000);
        if (this.cleared.has(s.key) || Date.now() - (this.lastGoodAt.get(s.key) || 0) < maxAge) {
            return;
        }
        this.cleared.add(s.key);
        if (this.lastGood.delete(s.key)) {
            this.log.info(`No current data for ${s.name}, its clients are no longer shown as online`);
        }
        await this.setStateChangedAsync(`servers.${s.key}.clientsOnline`, 0, true);
        await this.writeClients(s, []);
    }

    /**
     * Debug log of one server: every client with channel and status.
     *
     * @param {import('./lib/types').ServerDef} s - server
     * @param {import('./lib/types').TsServer} d - data
     */
    logServerDebug(s, d) {
        if (this.log.level !== 'debug' && this.log.level !== 'silly') {
            return;
        }
        const lines = d.clients.map(c => {
            const st = clientStatus(c, this.warnMin, this.awayMin).status;
            const alias = this.aliasOf(c);
            return `${c.nick}${alias ? ` [${alias}]` : ''} in "${c.channel}" (${st}, idle ${c.idleMin} min)`;
        });
        const at = d.queryTime ? new Date(d.queryTime).toISOString() : 'unknown';
        this.log.debug(
            `Server ${s.name} (ID ${s.id}): ${d.clients.length} client(s), TSViewer data from ${at}${
                lines.length ? `: ${lines.join('; ')}` : ''
            }`,
        );
    }

    /**
     * Alias for a client, if any.
     *
     * @param {import('./lib/types').TsClient} c - client
     * @returns {string} alias or ''
     */
    aliasOf(c) {
        const p = matchPerson(this.persons, c);
        return p ? p.name : '';
    }

    /**
     * Writes all states of one server.
     *
     * @param {import('./lib/types').ServerDef} s - server
     * @param {import('./lib/types').TsServer} d - data
     */
    async writeServer(s, d) {
        const b = `servers.${s.key}`;
        await this.setStateChangedAsync(`${b}.reachable`, true, true);
        await this.setStateChangedAsync(`${b}.unreachable`, false, true);
        await this.setStateChangedAsync(`${b}.serverName`, d.name, true);
        await this.setStateChangedAsync(`${b}.clientsOnline`, d.clientsOnline, true);
        await this.setStateChangedAsync(`${b}.maxClients`, d.maxClients, true);
        await this.setStateChangedAsync(
            `${b}.connectUrl`,
            d.ip ? `ts3server://${d.ip}?port=${d.port || 9987}` : '',
            true,
        );
        await this.setStateChangedAsync(
            `${b}.viewerUrl`,
            `https://www.tsviewer.com/index.php?page=ts_viewer&ID=${s.id}`,
            true,
        );
        await this.setStateChangedAsync(`${b}.lastUpdate`, d.queryTime || Date.now(), true);
        await this.writeClients(s, d.clients);
    }

    /**
     * Writes the client lists and the client objects of one server.
     *
     * @param {import('./lib/types').ServerDef} s - server
     * @param {import('./lib/types').TsClient[]} clients - online clients
     */
    async writeClients(s, clients) {
        const b = `servers.${s.key}`;
        const list = clients.map(c => ({
            ...c,
            alias: this.aliasOf(c),
            status: clientStatus(c, this.warnMin, this.awayMin).status,
        }));
        await this.setStateChangedAsync(`${b}.clientList`, JSON.stringify(list), true);
        const chips = clients.map(c => ({ label: this.aliasOf(c) || c.nick, client: c }));
        const visible = filterItems(chips, this.display);
        await this.setStateChangedAsync(`${b}.html`, renderList(visible, this.display), true);
        const channels = groupByChannel(chips).map(g => ({
            channel: g.channel,
            count: g.items.length,
            clients: g.items.map(i => i.label),
        }));
        await this.setStateChangedAsync(`${b}.channels`, JSON.stringify(channels), true);

        if (!this.clientObjects) {
            return;
        }
        const known = this.clientKeys.get(s.key) || new Set();
        const now = new Set();
        const nowLower = new Set(); // ids must be unique case-insensitively
        for (const c of clients) {
            const key = toIdPart(c.uid || c.nick);
            if (nowLower.has(key.toLowerCase())) {
                continue;
            }
            nowLower.add(key.toLowerCase());
            now.add(key);
            const cb = `${b}.clients.${key}`;
            if (!known.has(key)) {
                await this.extendObjectAsync(cb, { type: 'channel', common: { name: c.nick }, native: { uid: c.uid } });
                await this.ensureState(`${cb}.nick`, 'Nickname', 'string', 'text');
                await this.ensureState(
                    `${cb}.alias`,
                    'Alias (write a name to create / assign a person)',
                    'string',
                    'text',
                    {
                        write: true,
                    },
                );
                await this.ensureState(`${cb}.uid`, 'Unique identifier', 'string', 'text');
                await this.ensureState(`${cb}.channel`, 'Channel', 'string', 'text');
                await this.ensureState(`${cb}.status`, 'Status', 'string', 'text');
                await this.ensureState(`${cb}.away`, 'Away', 'boolean', 'indicator');
                await this.ensureState(`${cb}.awayMessage`, 'Away message', 'string', 'text');
                await this.ensureState(`${cb}.inputMuted`, 'Microphone muted', 'boolean', 'indicator');
                await this.ensureState(`${cb}.outputMuted`, 'Speakers muted', 'boolean', 'indicator');
                await this.ensureState(`${cb}.idleMin`, 'Idle time', 'number', 'value', { unit: 'min' });
                await this.ensureState(`${cb}.country`, 'Country', 'string', 'text');
            }
            await this.setStateChangedAsync(`${cb}.nick`, c.nick, true);
            await this.setStateChangedAsync(`${cb}.alias`, this.aliasOf(c), true);
            await this.setStateChangedAsync(`${cb}.uid`, c.uid, true);
            await this.setStateChangedAsync(`${cb}.channel`, c.channel, true);
            await this.setStateChangedAsync(`${cb}.status`, clientStatus(c, this.warnMin, this.awayMin).status, true);
            await this.setStateChangedAsync(`${cb}.away`, c.away, true);
            await this.setStateChangedAsync(`${cb}.awayMessage`, c.awayMessage, true);
            await this.setStateChangedAsync(`${cb}.inputMuted`, c.inputMuted, true);
            await this.setStateChangedAsync(`${cb}.outputMuted`, c.outputMuted, true);
            await this.setStateChangedAsync(`${cb}.idleMin`, c.idleMin, true);
            await this.setStateChangedAsync(`${cb}.country`, c.country, true);
        }
        for (const key of known) {
            if (!now.has(key)) {
                await this.removeClient(`${b}.clients.${key}`);
            }
        }
        this.clientKeys.set(s.key, now);
    }

    /**
     * Writes person states from the last good data of all servers (outdated data has been dropped before).
     *
     * @returns {Promise<number>} number of persons online
     */
    async writePersons() {
        const hits = [];
        for (const s of this.servers) {
            const d = this.lastGood.get(s.key);
            if (!d) {
                continue;
            }
            for (const c of d.clients) {
                const p = matchPerson(this.persons, c);
                if (p) {
                    hits.push({ person: p, server: s, client: c });
                }
            }
        }
        const nowMs = Date.now();
        const onlineList = [];
        const chips = [];
        for (const p of this.persons) {
            const pk = personId(p.name);
            const b = `persons.${pk}`;
            // best (most active) session wins if a person is online twice
            const mine = hits
                .filter(h => h.person === p)
                .sort(
                    (x, y) =>
                        clientStatus(x.client, this.warnMin, this.awayMin).rank -
                        clientStatus(y.client, this.warnMin, this.awayMin).rank,
                );
            const h = mine[0];
            if (h) {
                if (!this.onlineSince.has(pk)) {
                    this.onlineSince.set(pk, nowMs);
                    this.log.info(
                        `${p.name} is online on ${h.server.name} in "${h.client.channel}" as ${h.client.nick}`,
                    );
                }
                const st = clientStatus(h.client, this.warnMin, this.awayMin);
                if (h.client.uid && this.personUid.get(pk) !== h.client.uid && !p.uids.length) {
                    this.personUid.set(pk, h.client.uid);
                    await this.extendObjectAsync(b, { native: { uid: h.client.uid, uidFrom: 'nick' } });
                    for (const bn of personBanners(h.client.uid)) {
                        await this.setStateChangedAsync(`${b}.banner.${bn.key}`, bn.url, true);
                    }
                }
                await this.setStateChangedAsync(`${b}.online`, true, true);
                await this.setStateChangedAsync(`${b}.nick`, h.client.nick, true);
                await this.setStateChangedAsync(`${b}.server`, h.server.name, true);
                await this.setStateChangedAsync(`${b}.channel`, h.client.channel, true);
                await this.setStateChangedAsync(`${b}.status`, st.status, true);
                await this.setStateChangedAsync(`${b}.away`, h.client.away, true);
                await this.setStateChangedAsync(`${b}.inputMuted`, h.client.inputMuted, true);
                await this.setStateChangedAsync(`${b}.outputMuted`, h.client.outputMuted, true);
                await this.setStateChangedAsync(`${b}.idleMin`, h.client.idleMin, true);
                await this.setStateChangedAsync(`${b}.onlineSince`, this.onlineSince.get(pk) || nowMs, true);
                // time of the data, not of this round: it must not advance while TSViewer is unreachable
                const seen = Math.max(...mine.map(m => this.lastGoodAt.get(m.server.key) || 0));
                await this.setStateChangedAsync(`${b}.lastSeen`, seen, true);
                onlineList.push({
                    name: p.name,
                    nick: h.client.nick,
                    server: h.server.name,
                    channel: h.client.channel,
                    status: st.status,
                    idleMin: h.client.idleMin,
                    sessions: mine.length,
                });
                chips.push({ label: p.name, client: h.client });
            } else {
                if (this.onlineSince.delete(pk)) {
                    this.log.info(`${p.name} went offline`);
                }
                await this.writePersonOffline(b);
            }
        }
        await this.setStateChangedAsync('persons.onlineCount', onlineList.length, true);
        await this.setStateChangedAsync('persons.anyOnline', onlineList.length > 0, true);
        await this.setStateChangedAsync('persons.onlineList', JSON.stringify(onlineList), true);
        const visible = filterItems(chips, { ...this.display, channelFilter: '', channelExclude: '' });
        await this.setStateChangedAsync(
            'persons.html',
            renderList(visible, { ...this.display, groupByChannel: false }),
            true,
        );
        return onlineList.length;
    }

    /**
     * Admin buttons.
     *
     * @param {ioBroker.Message} obj - message
     */
    onMessage(obj) {
        if (!obj || !obj.callback) {
            return;
        }
        if (obj.command === 'listClients') {
            this.sendTo(obj.from, obj.command, { text: this.clientsHtml() }, obj.callback);
        } else if (obj.command === 'listBanners') {
            this.sendTo(obj.from, obj.command, { text: this.bannersHtml() }, obj.callback);
        } else if (obj.command === 'searchServers') {
            const msg = obj.message || {};
            const query = String(msg.query || '').trim();
            // results go into a read-only field of the form (useNative), so they stay visible
            const reply = native => this.sendTo(obj.from, obj.command, { native }, obj.callback);
            if (query.length < 3) {
                reply({ searchResults: 'Please enter at least 3 characters.' });
                return;
            }
            this.log.debug(`Searching TSViewer for "${query}"`);
            searchServers(query, this.userAgent, FETCH_TIMEOUT)
                .then(hits => {
                    this.log.debug(`TSViewer search "${query}": ${hits.length} hit(s)`);
                    if (!hits.length) {
                        reply({ searchResults: `No server found for "${query}".` });
                        return;
                    }
                    const lines = hits
                        .slice(0, 30)
                        .map(
                            h =>
                                `ID ${h.id}  |  ${h.name}  |  ${h.online ? `online ${h.clients}` : 'offline'}${
                                    h.address ? `  |  ${h.address}` : ''
                                }`,
                        );
                    if (hits.length > 30) {
                        lines.push(`... ${hits.length - 30} more, please refine the search`);
                    }
                    const native = {};
                    const rows = Array.isArray(msg.servers) ? msg.servers : [];
                    if (hits.length === 1) {
                        const h = hits[0];
                        if (rows.some(r => r && Number(r.tsviewerId) === h.id)) {
                            lines.push('', 'This server is already in the table.');
                        } else {
                            native.servers = [...rows, { enabled: true, name: h.name, tsviewerId: h.id }];
                            lines.push('', 'Added to the server table below. Click "Save" to use it.');
                        }
                    } else {
                        lines.push('', 'Copy the ID of your server into the table below, or search for the full name.');
                    }
                    native.searchResults = lines.join('\n');
                    reply(native);
                })
                .catch(e => {
                    const err = e instanceof Error ? e.message : String(e);
                    this.log.warn(`TSViewer search failed: ${err}`);
                    reply({ searchResults: `Search failed: ${err}` });
                });
        }
    }

    /**
     * Writing a client's alias assigns the client (by UID) to a person and stores it in the settings.
     * An empty value removes the UID from all persons. The instance restarts afterwards.
     *
     * @param {string} id - state id
     * @param {ioBroker.State | null | undefined} state - state
     */
    onStateChange(id, state) {
        if (!state || state.ack || !id.endsWith('.alias')) {
            return;
        }
        // collect quick successive writes: each one read, changed and saved alone would overwrite the others
        this.pendingAliases.delete(id);
        this.pendingAliases.set(id, String(state.val ?? '').trim());
        if (this.aliasTimer) {
            this.clearTimeout(this.aliasTimer);
        }
        this.aliasTimer = this.setTimeout(() => {
            this.aliasTimer = undefined;
            this.storeAliases().catch(e => this.log.error(`Cannot store alias: ${e instanceof Error ? e.message : e}`));
        }, ALIAS_DELAY);
    }

    /**
     * Stores all collected alias writes with one change of the instance settings.
     */
    async storeAliases() {
        const pending = [...this.pendingAliases];
        this.pendingAliases.clear();
        /** @type {{uid: string, name: string}[]} */
        const jobs = [];
        for (const [id, name] of pending) {
            const base = id.slice(0, -'.alias'.length);
            const uidState = await this.getForeignStateAsync(`${base}.uid`);
            const uid = uidState && typeof uidState.val === 'string' ? uidState.val : '';
            if (uid) {
                jobs.push({ uid, name });
            } else {
                this.log.warn(`Cannot assign alias for ${base}: client has no UID`);
            }
        }
        if (!jobs.length) {
            return;
        }
        // read the stored settings (not this.config), they may have been changed since the start
        const inst = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
        if (!inst) {
            return;
        }
        let persons = inst.native.persons;
        for (const { uid, name } of jobs) {
            const res = assignUid(persons, uid, name);
            persons = res.persons;
            this.log.info(
                res.target
                    ? `Client ${uid} assigned to person "${res.target}", restarting with new settings`
                    : `Client ${uid} removed from all persons, restarting with new settings`,
            );
        }
        // stores the new person table in the own instance settings; the instance restarts afterwards
        await this.updateConfig({ persons });
    }

    /**
     * HTML table of all currently known clients with UID, for creating persons.
     *
     * @returns {string} html
     */
    clientsHtml() {
        const rows = [];
        for (const s of this.servers) {
            const d = this.lastGood.get(s.key);
            for (const c of d ? d.clients : []) {
                const alias = this.aliasOf(c);
                rows.push(
                    `<tr><td>${esc(s.name)}</td><td>${esc(c.nick)}</td><td><code>${esc(c.uid)}</code></td><td>${esc(alias)}</td></tr>`,
                );
            }
        }
        if (!rows.length) {
            return '<p>No clients online right now (or no data yet). Try again later.</p>';
        }
        return `<table style="border-collapse:collapse" cellpadding="4"><tr><th align="left">Server</th><th align="left">Nickname</th><th align="left">UID</th><th align="left">Person</th></tr>${rows.join('')}</table>`;
    }

    /**
     * Preview of all banner images with the datapoint to pick in VIS.
     *
     * @returns {string} html
     */
    bannersHtml() {
        const ns = this.namespace;
        const parts = [];
        /**
         * @param {string} title - heading
         * @param {string} base - relative id
         * @param {import('./lib/types').Banner[]} list - banners
         */
        const block = (title, base, list) => {
            parts.push(`<h4 style="margin:12px 0 4px">${esc(title)}</h4>`);
            for (const bn of list) {
                const img = bn.url
                    ? `<img src="${esc(bn.url)}" width="${bn.w}" height="${bn.h}" alt="" style="max-width:100%">`
                    : '<i>available as soon as the person was online once</i>';
                parts.push(
                    `<div style="margin:6px 0">${img}<br><small>${esc(bn.name)} - datapoint <code>${esc(`${ns}.${base}.banner.${bn.key}`)}</code></small></div>`,
                );
            }
        };
        for (const s of this.servers) {
            block(s.name, `servers.${s.key}`, serverBanners(s.id));
        }
        for (const p of this.persons) {
            const pk = personId(p.name);
            block(p.name, `persons.${pk}`, personBanners(this.personUid.get(pk) || ''));
        }
        if (!parts.length) {
            return '<p>Add a server and save first.</p>';
        }
        return parts.join('');
    }

    /**
     * @param {() => void} callback - Callback function
     */
    onUnload(callback) {
        this.unloading = true;
        try {
            if (this.timer) {
                this.clearTimeout(this.timer);
                this.timer = undefined;
            }
            if (this.aliasTimer) {
                this.clearTimeout(this.aliasTimer);
                this.aliasTimer = undefined;
            }
            this.setState('info.connection', { val: false, ack: true }, () => callback());
        } catch {
            callback();
        }
    }
}

if (require.main !== module) {
    /**
     * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
     */
    module.exports = options => new TsPresence(options);
} else {
    new TsPresence();
}
