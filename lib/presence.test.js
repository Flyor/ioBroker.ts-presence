'use strict';

const { describe, it } = require('mocha');
const { expect } = require('chai');
const { toIdPart, normalizePersons, matchPerson, clientStatus, renderChips } = require('./presence');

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
        expect(toIdPart('***')).to.equal('x');
    });

    it('normalizePersons splits UIDs and drops empty rows', () => {
        const p = normalizePersons([{ name: ' Alice ', uids: 'a=, b=;c=', nickPrefix: 'theK' }, { name: '' }, null]);
        expect(p).to.deep.equal([{ name: 'Alice', uids: ['a=', 'b=', 'c='], nickPrefix: 'theK' }]);
        expect(normalizePersons('x')).to.deep.equal([]);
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
