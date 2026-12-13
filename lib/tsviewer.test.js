'use strict';

const { describe, it } = require('mocha');
const { expect } = require('chai');
const { parseViewer, decodeEntities } = require('./tsviewer');

/**
 * Builds a fake viewer script in the TSViewer format (synthetic data, no real users).
 *
 * @param {string} html - tree html
 * @returns {string} script
 */
function script(html) {
    const q = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return [
        `TSV.ViewerScript.Data[42]['virtualserver_realclientsonline'] = '2';`,
        `TSV.ViewerScript.Data[42]['virtualserver_maxclients'] = '32';`,
        `TSV.ViewerScript.Data[42]['net_ip'] = '192.0.2.10';`,
        `TSV.ViewerScript.Data[42]['net_udp_port'] = '9987';`,
        `TSV.ViewerScript.Data[42]['tsv_time_query'] = '1800000000';`,
        `TSV.ViewerScript.Data[42]['html'] = '${q(html)}';`,
    ].join('\n');
}

const level = (cls, depth, text, attr = '') =>
    `<div class="tsv_level ${cls}" ${attr}><div class="tsv_content tsv_depth_${depth}"><i class="tsv_viewer"></i>${text}</div></div>`;

const user = (nick, uid, extra) =>
    `data-client_nickname="${nick}" data-client_unique_identifier="${uid}" data-client_idle_time="${extra.idle || 0}" data-client_away="${extra.away ? 1 : 0}" data-client_away_message="" data-client_input_overall_muted="${extra.mic ? 1 : 0}" data-client_output_overall_muted="${extra.spk ? 1 : 0}" data-client_country="DE"`;

const HTML = [
    level('tsv_server', 0, '<a href="#">Test &amp; Server</a>'),
    level('tsv_spacer tsv_empty', 0, '--- Games ---'),
    level('tsv_channel', 1, 'Games'),
    level('tsv_channel', 2, 'Room 1'),
    level('tsv_user', 3, 'Alpha', user('K&amp;ouml;nigAlpha', 'uidA+/=', { idle: 125 * 60000, mic: true })),
    level('tsv_channel', 1, 'Lobby'),
    level('tsv_user', 2, 'Beta', user('Beta', 'uidB', { spk: true, away: true })),
].join('');

describe('tsviewer.parseViewer', () => {
    const d = parseViewer(script(HTML));

    it('reads server values', () => {
        expect(d.name).to.equal('Test & Server');
        expect(d.clientsOnline).to.equal(2);
        expect(d.maxClients).to.equal(32);
        expect(d.ip).to.equal('192.0.2.10');
        expect(d.port).to.equal(9987);
        expect(d.queryTime).to.equal(1800000000000);
    });

    it('decodes double-encoded nicknames and builds channel paths', () => {
        expect(d.clients).to.have.length(2);
        expect(d.clients[0].nick).to.equal('KönigAlpha');
        expect(d.clients[0].uid).to.equal('uidA+/=');
        expect(d.clients[0].channel).to.equal('Games / Room 1');
        expect(d.clients[0].idleMin).to.equal(125);
        expect(d.clients[0].inputMuted).to.equal(true);
        expect(d.clients[1].channel).to.equal('Lobby');
        expect(d.clients[1].away).to.equal(true);
        expect(d.clients[1].outputMuted).to.equal(true);
    });

    it('throws when no viewer data is present', () => {
        expect(() => parseViewer('<html>error</html>')).to.throw(/No viewer data/);
    });

    it('decodes numeric entities', () => {
        expect(decodeEntities('&#x27F3;&#252;&uuml;')).to.equal('⟳üü');
    });
});

describe('tsviewer.parseSearch', () => {
    const li = (id, name, pill, status, ip) =>
        `<li> <div class='name'><a href='index.php?page=ts_viewer&amp;ID=${id}'>${name}</a></div> <button disabled class='statusPill ${pill}'>x</button> <div class='status'>${status}<div class='extended'></div></div> <button onclick='window.location.href = "ts3server://${ip}?port=9987"'></button></li>`;
    const html = `<ul>${li(11, 'Alpha &amp; Co', 'green', '6 / 300', '192.0.2.1')}${li(12, 'Beta', 'red', '-', '192.0.2.2')}${li(11, 'Alpha &amp; Co', 'green', '6 / 300', '192.0.2.1')}<li>no server</li></ul>`;
    const hits = require('./tsviewer').parseSearch(html);

    it('returns unique hits with id, name, status and address', () => {
        expect(hits).to.deep.equal([
            { id: 11, name: 'Alpha & Co', online: true, clients: '6 / 300', address: '192.0.2.1:9987' },
            { id: 12, name: 'Beta', online: false, clients: '-', address: '192.0.2.2:9987' },
        ]);
    });
});

describe('tsviewer.parseServerPage', () => {
    it('reads a unique hit from the server page', () => {
        const html =
            '<title>Alpha &amp; Co TeamSpeak 3 - TSViewer.com [en]</title><button class="statusPill green">online</button><div id="slots" style="x">5 / 50 <span>user</span></div><a href="ts3server://192.0.2.1?port=9987">';
        expect(require('./tsviewer').parseServerPage(html, 77)).to.deep.equal({
            id: 77,
            name: 'Alpha & Co',
            online: true,
            clients: '5 / 50 user',
            address: '192.0.2.1:9987',
        });
    });
});

describe('banners', () => {
    const { serverBanners, personBanners } = require('./banners');
    it('builds server banner addresses', () => {
        const b = serverBanners(42);
        expect(b).to.have.length(6);
        expect(b[0].url).to.equal('https://www.tsviewer.com/promotion/dynamic_sig/sig.php/clan468x60_all/42.png');
    });
    it('builds person banner addresses from the encoded uid', () => {
        expect(personBanners('ab/c+d=')[0].url).to.equal('https://userb.tsviewer.com/1_t-i/ab%2Fc%2Bd%3D.png');
        expect(personBanners('')[2].url).to.equal('');
    });
});
