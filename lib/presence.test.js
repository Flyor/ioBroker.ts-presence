'use strict';

const { describe, it } = require('mocha');
const { expect } = require('chai');
const {
    toIdPart,
    personId,
    assignUid,
    normalizePersons,
    matchPerson,
    clientStatus,
    renderChips,
} = require('./presence');

/**
 * @param {Partial<import('./types').TsClient>} c - overrides
 * @returns {import('./types').TsClient} client
 */
const client = c => ({
    nick: 'Nick',
    uid: 'u1',
    channel: 'Lobby',
    away: false,
    awayMessage: '',
    inputMuted: false,
    outputMuted: false,
    idleMin: 0,
    country: '',
    ...c,
});

describe('presence', () => {
    it('toIdPart keeps only allowed characters', () => {
        expect(toIdPart('Ti m/ä+=')).to.equal('Ti_m_a');
        expect(toIdPart('***')).to.match(/^x_[0-9a-f]{8}$/);
        expect(toIdPart('Jörg Großmann')).to.equal('Jorg_Grossmann');
        expect(toIdPart('Łena Ørsted')).to.equal('Lena_Orsted');
        const pairs = ['Weiß', 'Wei', 'Łena', 'Ena', 'Ørn', 'Rn', 'Ŋa', 'A'];
        expect(normalizePersons(pairs.map(name => ({ name })))).to.have.length(pairs.length);
    });

    it('names in other scripts get distinct ids', () => {
        const names = ['Саша', 'Дима', '小明', 'Саша 1', 'Дима 1', '🔥', '💧'];
        const ids = normalizePersons(names.map(name => ({ name }))).map(p => personId(p.name));
        expect(ids).to.have.length(names.length);
        expect(new Set(ids).size).to.equal(names.length);
        ids.forEach(id => expect(id).to.match(/^[a-zA-Z0-9_-]+$/));
        expect(personId('саша')).to.equal(personId('Саша'));
    });

    it('personId avoids the ids of the adapter states', () => {
        for (const n of ['html', 'HTML', 'onlineCount', 'anyonline', 'OnlineList']) {
            expect(personId(n)).to.equal(`${n}_`);
        }
        expect(personId('html_')).to.equal('html_');
        expect(personId('Alice')).to.equal('Alice');
    });

    it('assignUid uses the same comparison as normalizePersons', () => {
        const rows = [{ name: 'Jörg', uids: 'u1=, u2=' }, { name: 'Bob' }];
        const same = assignUid(rows, 'u1=', 'Jorg');
        expect(same.target).to.equal('Jörg');
        expect(same.persons).to.have.length(2);
        expect(same.persons[0].uids).to.equal('u2=, u1=');
        const fresh = assignUid(rows, 'u1=', 'Carol');
        expect(fresh.persons.map(p => `${p.name}:${p.uids}`)).to.deep.equal(['Jörg:u2=', 'Bob:', 'Carol:u1=']);
        const none = assignUid(rows, 'u1=', '');
        expect(none.target).to.equal('');
        expect(none.persons[0].uids).to.equal('u2=');
    });

    it('normalizePersons splits UIDs and drops empty rows', () => {
        const p = normalizePersons([{ name: ' Alice ', uids: 'a=, b=;c=', nickPrefix: 'theK' }, { name: '' }, null]);
        expect(p).to.deep.equal([{ name: 'Alice', uids: ['a=', 'b=', 'c='], nickPrefix: 'theK' }]);
        expect(normalizePersons('x')).to.deep.equal([]);
    });

    it('normalizePersons drops names whose object id differs only in case', () => {
        const p = normalizePersons([{ name: 'Bob' }, { name: 'bob!' }, { name: 'Carol' }]);
        expect(p.map(x => x.name)).to.deep.equal(['Bob', 'Carol']);
    });

    it('matchPerson prefers UID over nickname prefix', () => {
        const persons = normalizePersons([
            { name: 'ByNick', nickPrefix: 'thek' },
            { name: 'ByUid', uids: 'u9' },
        ]);
        expect(matchPerson(persons, client({ nick: 'TheKing', uid: 'u9' })).name).to.equal('ByUid');
        expect(matchPerson(persons, client({ nick: 'TheKing', uid: 'zz' })).name).to.equal('ByNick');
        expect(matchPerson(persons, client({ nick: 'Other', uid: 'zz' }))).to.equal(undefined);
    });

    it('clientStatus ranks speakers off over microphone off', () => {
        expect(clientStatus(client({ outputMuted: true, inputMuted: true }), 5, 30).status).to.equal('speakers off');
        expect(clientStatus(client({ inputMuted: true }), 5, 30).status).to.equal('microphone off');
        expect(clientStatus(client({ idleMin: 6 }), 5, 30).rank).to.equal(2);
        expect(clientStatus(client({ idleMin: 31 }), 5, 30).status).to.equal('idle');
        expect(clientStatus(client({}), 5, 30).status).to.equal('active');
    });

    it('renderChips escapes names and shows idle minutes', () => {
        const html = renderChips([{ label: '<b>x</b>', client: client({ idleMin: 7 }) }], 5, 30);
        expect(html).to.contain('&lt;b&gt;x&lt;/b&gt; (7)');
        expect(html).to.not.contain('<b>');
        expect(renderChips([{ label: 'L', client: client({ idleMin: 150 }) }], 5, 30)).to.contain('L (2h)');
    });
});

describe('presence filters', () => {
    const { filterItems, renderList } = require('./presence');
    const items = [
        { label: 'A', client: client({ channel: 'Games / Dota 2' }) },
        { label: 'B', client: client({ channel: 'Lobby', away: true }) },
        { label: 'C', client: client({ channel: 'AFK Room' }) },
    ];
    const base = {
        warnMin: 5,
        awayMin: 30,
        hideInactive: false,
        groupByChannel: false,
        channelFilter: '',
        channelExclude: '',
    };

    it('filters by channel include / exclude and inactivity', () => {
        expect(filterItems(items, { ...base, channelFilter: 'dota, lobby' }).map(i => i.label)).to.deep.equal([
            'A',
            'B',
        ]);
        expect(filterItems(items, { ...base, channelExclude: 'afk' }).map(i => i.label)).to.deep.equal(['A', 'B']);
        expect(filterItems(items, { ...base, hideInactive: true }).map(i => i.label)).to.deep.equal(['A', 'C']);
    });

    it('groups by channel with counts', () => {
        const html = renderList(items, { ...base, groupByChannel: true });
        expect(html).to.contain('Games / Dota 2 (1)');
        expect(html).to.contain('AFK Room (1)');
    });
});
