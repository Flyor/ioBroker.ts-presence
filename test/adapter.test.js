'use strict';

// Runs main.js against an in-memory adapter: no js-controller, no network.

const { describe, it, beforeEach, afterEach, before, after } = require('mocha');
const { expect } = require('chai');

const NS = 'ts-presence.0';
const corePath = require.resolve('@iobroker/adapter-core');
const viewerPath = require.resolve('../lib/tsviewer');
const mainPath = require.resolve('../main');

/** answer of the faked TSViewer request, undefined = request fails */
let answer;

class FakeAdapter {
    constructor() {
        this.namespace = NS;
        this.objects = {};
        this.states = {};
        this.logs = [];
        const add = level => m => this.logs.push(`${level}: ${m}`);
        this.log = { level: 'info', debug: () => {}, info: add('info'), warn: add('warn'), error: add('error') };
        this.updates = [];
    }
    on() {}
    subscribeStates() {}
    setTimeout(fn, ms) {
        return setTimeout(fn, Math.min(ms, 5));
    }
    clearTimeout(t) {
        clearTimeout(t);
    }
    full(id) {
        return id.startsWith(`${NS}.`) ? id : `${NS}.${id}`;
    }
    async extendObjectAsync(id, obj) {
        const old = this.objects[id] || {};
        this.objects[id] = {
            ...old,
            ...obj,
            common: { ...old.common, ...obj.common },
            native: { ...old.native, ...obj.native },
        };
        if (obj.common && obj.common.def !== undefined && !this.states[id]) {
            this.states[id] = { val: obj.common.def, ack: true };
        }
    }
    async getObjectAsync(id) {
        return this.objects[id] || null;
    }
    async getForeignObjectAsync(id) {
        return id === `system.adapter.${NS}` ? { native: this.config } : null;
    }
    async getForeignObjectsAsync(pattern) {
        const prefix = pattern.slice(NS.length + 1, -1);
        return Object.fromEntries(
            Object.entries(this.objects)
                .filter(([id]) => id.startsWith(prefix))
                .map(([id, o]) => [this.full(id), o]),
        );
    }
    async getObjectViewAsync(_design, type, range) {
        const rows = Object.entries(this.objects)
            .map(([id, value]) => ({ id: this.full(id), value }))
            .filter(r => r.value.type === type && r.id >= range.startkey && r.id <= range.endkey);
        return { rows };
    }
    async delObjectAsync(id) {
        for (const k of Object.keys(this.objects)) {
            if (k === id || k.startsWith(`${id}.`)) {
                delete this.objects[k];
                delete this.states[k];
            }
        }
    }
    async getStateAsync(id) {
        return this.states[id] || null;
    }
    async getForeignStateAsync(id) {
        return this.states[id.slice(NS.length + 1)] || null;
    }
    async setStateChangedAsync(id, val, ack) {
        if (!this.objects[id] && id !== 'info.connection') {
            throw new Error(`no object for ${id}`);
        }
        this.states[id] = { val, ack };
    }
    setState(id, state, cb) {
        this.states[id] = state;
        cb();
    }
    async updateConfig(native) {
        this.updates.push(native);
        this.config = { ...this.config, ...native };
    }
}

const client = c => ({
    nick: 'Nick',
    uid: 'uidAlice=',
    channel: 'Lobby',
    away: false,
    awayMessage: '',
    inputMuted: false,
    outputMuted: false,
    idleMin: 0,
    country: '',
    ...c,
});
const server = clients => ({
    name: 'Example',
    clientsOnline: clients.length,
    maxClients: 32,
    ip: '',
    port: 0,
    queryTime: 0,
    clients,
});

describe('adapter', () => {
    const saved = {};
    const realNow = Date.now;
    let now;
    let create;

    const start = async (config, from) => {
        const a = create();
        if (from) {
            a.objects = from.objects;
            a.states = from.states;
        }
        a.config = { servers: [{ enabled: true, name: 'S', tsviewerId: 1 }], persons: [], interval: 60, ...config };
        a.readConfig();
        await a.createObjects();
        await a.removeStaleObjects();
        await a.restorePersonState();
        return a;
    };
    const val = (a, id) => a.states[id] && a.states[id].val;

    before(() => {
        for (const p of [corePath, viewerPath, mainPath]) {
            saved[p] = require.cache[p];
            delete require.cache[p];
        }
        const fake = (p, exports) => (require.cache[p] = { id: p, filename: p, loaded: true, exports });
        fake(corePath, { Adapter: FakeAdapter });
        fake(viewerPath, {
            searchServers: async () => [],
            fetchServer: async () => {
                if (!answer) {
                    throw new Error('HTTP 500');
                }
                return answer;
            },
        });
        create = require('../main');
    });
    after(() => {
        for (const p of Object.keys(saved)) {
            if (saved[p]) {
                require.cache[p] = saved[p];
            } else {
                delete require.cache[p];
            }
        }
    });
    beforeEach(() => {
        now = 1_800_000_000_000;
        Date.now = () => now;
    });
    afterEach(() => {
        Date.now = realNow;
    });

    it('bridges a short outage without moving lastSeen, then shows the person as offline', async () => {
        const a = await start({ persons: [{ name: 'Alice', uids: 'uidAlice=' }] });
        answer = server([client({ away: true, inputMuted: true })]);
        await a.poll();
        const t0 = now;
        expect(val(a, 'persons.Alice.online')).to.equal(true);
        expect(val(a, 'persons.Alice.lastSeen')).to.equal(t0);

        answer = undefined;
        now += 60_000;
        await a.poll();
        expect(val(a, 'info.connection')).to.equal(false);
        expect(val(a, 'persons.Alice.online')).to.equal(true);
        expect(val(a, 'persons.Alice.lastSeen')).to.equal(t0);

        now += 5 * 60_000;
        await a.poll();
        expect(val(a, 'persons.Alice.online')).to.equal(false);
        expect(val(a, 'persons.Alice.away')).to.equal(false);
        expect(val(a, 'persons.Alice.inputMuted')).to.equal(false);
        expect(val(a, 'persons.Alice.nick')).to.equal('');
        expect(val(a, 'persons.Alice.onlineSince')).to.equal(0);
        expect(val(a, 'persons.Alice.lastSeen')).to.equal(t0);
        expect(val(a, 'servers.s1.clientList')).to.equal('[]');
        expect(val(a, 'servers.s1.clientsOnline')).to.equal(0);
        expect(Object.keys(a.objects).filter(id => id.startsWith('servers.s1.clients.'))).to.deep.equal([]);

        answer = server([client({})]);
        await a.poll();
        expect(val(a, 'persons.Alice.online')).to.equal(true);
        expect(val(a, 'persons.Alice.lastSeen')).to.equal(now);
    });

    it('keeps its own states when a person has a reserved name', async () => {
        const a = await start({ persons: [{ name: 'html' }, { name: 'ONLINECOUNT' }] });
        expect(a.objects['persons.html'].type).to.equal('state');
        expect(a.objects['persons.onlineCount'].type).to.equal('state');
        expect(a.objects['persons.html_'].type).to.equal('channel');
        expect(a.objects['persons.ONLINECOUNT_'].type).to.equal('channel');
        expect(a.logs.filter(l => l.startsWith('warn: The person name'))).to.have.length(2);
    });

    it('stores alias writes that arrive at the same time together', async () => {
        const a = await start({ persons: [{ name: 'Jörg', uids: 'u1=' }] });
        answer = server([client({ uid: 'u1=' }), client({ uid: 'u2=' })]);
        await a.poll();
        a.onStateChange(`${NS}.servers.s1.clients.u1.alias`, { val: 'Jorg', ack: false });
        a.onStateChange(`${NS}.servers.s1.clients.u2.alias`, { val: 'Bob', ack: false });
        await new Promise(r => setTimeout(r, 50));
        expect(a.updates).to.have.length(1);
        expect(a.updates[0].persons.map(p => `${p.name}:${p.uids}`)).to.deep.equal(['Jörg:u1=', 'Bob:u2=']);
    });

    it('removes the banner of a removed UID but keeps one learned from the nickname', async () => {
        const a = await start({ persons: [{ name: 'Alice', uids: 'uidAlice=' }] });
        expect(val(a, 'persons.Alice.banner.large')).to.contain('uidAlice');
        const b = await start({ persons: [{ name: 'Alice', nickPrefix: 'ni' }] }, a);
        expect(val(b, 'persons.Alice.banner.large')).to.equal('');
        answer = server([client({ uid: 'learned=' })]);
        await b.poll();
        expect(val(b, 'persons.Alice.banner.large')).to.contain('learned');
        const c = await start({ persons: [{ name: 'Alice', nickPrefix: 'ni' }] }, b);
        expect(val(c, 'persons.Alice.banner.large')).to.contain('learned');
    });

    it('sets kept client objects to offline', async () => {
        const a = await start({});
        answer = server([client({ uid: 'u1=', idleMin: 3 })]);
        await a.poll();
        a.objects['servers.s1.clients.u1.status'].common.custom = { 'history.0': { enabled: true } };
        answer = server([]);
        await a.poll();
        expect(val(a, 'servers.s1.clients.u1.status')).to.equal('offline');
        expect(val(a, 'servers.s1.clients.u1.idleMin')).to.equal(0);
    });

    it('removes objects that old versions left below its own states', async () => {
        const a = await start({});
        const child = custom => ({ type: 'state', common: { name: 'x', ...(custom ? { custom } : {}) }, native: {} });
        a.objects['persons.html.online'] = child();
        a.objects['persons.html.banner'] = { type: 'channel', common: { name: 'b' }, native: {} };
        a.objects['persons.html.banner.large'] = child();
        a.objects['persons.onlineCount.online'] = child({ 'history.0': { enabled: true } });
        const b = await start({}, a);
        expect(Object.keys(b.objects).filter(id => id.startsWith('persons.html'))).to.deep.equal(['persons.html']);
        expect(b.objects['persons.onlineCount.online']).to.be.an('object');
        expect(b.logs.some(l => l.startsWith('warn: Not deleting the old objects'))).to.equal(true);
    });

    it('resets a removed server whose objects are kept', async () => {
        const a = await start({});
        answer = server([client({ uid: 'u1=' }), client({ uid: 'u2=' })]);
        await a.poll();
        a.objects['servers.s1.clientsOnline'].common.custom = { 'history.0': { enabled: true } };
        const b = await start({ servers: [] }, a);
        expect(val(b, 'servers.s1.clientsOnline')).to.equal(0);
        expect(val(b, 'servers.s1.clientList')).to.equal('[]');
        expect(val(b, 'servers.s1.channels')).to.equal('[]');
        expect(val(b, 'servers.s1.reachable')).to.equal(false);
        expect(Object.keys(b.objects).filter(id => id.startsWith('servers.s1.clients.'))).to.deep.equal([]);
    });

    it('sets info.connection to false on unload and limits "Idle from"', async () => {
        const a = await start({ idleWarnMin: 50, idleAwayMin: 30 });
        expect(a.warnMin).to.equal(30);
        a.states['info.connection'] = { val: true, ack: true };
        await new Promise(r => a.onUnload(() => r(undefined)));
        expect(val(a, 'info.connection')).to.equal(false);
    });
});
