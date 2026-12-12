'use strict';

/**
 * Reads the public TSViewer viewer script (https://www.tsviewer.com) of a registered
 * TeamSpeak server and turns it into plain data. TSViewer refreshes at most once a minute.
 */

const NAMED = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00a0',
    auml: 'ä',
    ouml: 'ö',
    uuml: 'ü',
    Auml: 'Ä',
    Ouml: 'Ö',
    Uuml: 'Ü',
    szlig: 'ß',
    eacute: 'é',
    egrave: 'è',
    agrave: 'à',
    ccedil: 'ç',
    ntilde: 'ñ',
};

/**
 * Decodes HTML entities (named subset, decimal and hex).
 *
 * @param {string} s - encoded text
 * @returns {string} decoded text
 */
function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e) => {
        if (e[0] === '#') {
            const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
        }
        return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
    });
}

/**
 * nick - nickname
 *
 * uid - unique identifier
 *
 * channel - channel path, e.g. "Games / Dota 2 / Room 1"
 *
 * away - away flag
 *
 * awayMessage - away message
 *
 * inputMuted - microphone muted
 *
 * outputMuted - speakers muted
 *
 * idleMin - idle time in minutes
 *
 * country - country code
 */

/**
 * name - server name
 *
 * clientsOnline - real clients online
 *
 * maxClients - slots
 *
 * ip - server address
 *
 * port - UDP port
 *
 * queryTime - time of the TSViewer query (ms since epoch), 0 if unknown
 *
 * clients - clients
 */

/**
 * Parses the JavaScript returned by ts3viewer.php.
 *
 * @param {string} js - script text
 * @returns {import('./types').TsServer} parsed server
 */
function parseViewer(js) {
    const vals = {};
    const rxVal = /Data\[\d+\]\['(\w+)'\] = '((?:\\.|[^'\\])*)';/g;
    let m;
    while ((m = rxVal.exec(js))) {
        vals[m[1]] = m[2].replace(/\\(.)/g, '$1');
    }
    if (vals.html === undefined) {
        throw new Error('No viewer data found (wrong server ID or TSViewer format changed)');
    }
    const html = vals.html;
    const clients = [];
    const path = new Map();
    let channel = '';
    let name = '';
    const rxLevel = /<div class="tsv_level ([^"]*)"([^>]*)>([\s\S]*?)(?=<div class="tsv_level |$)/g;
    while ((m = rxLevel.exec(html))) {
        const cls = m[1];
        const attr = m[2];
        const inner = m[3];
        const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
        const dm = /tsv_depth_(\d+)/.exec(inner);
        const depth = dm ? parseInt(dm[1], 10) : 0;
        if (/\btsv_server\b/.test(cls)) {
            name = text;
        } else if (/\btsv_channel\b/.test(cls)) {
            for (const k of [...path.keys()]) {
                if (k >= depth) {
                    path.delete(k);
                }
            }
            path.set(depth, text);
            channel = [...path.entries()]
                .sort((a, b) => a[0] - b[0])
                .map(e => e[1])
                .join(' / ');
        } else if (/\btsv_user\b/.test(cls)) {
            const a = {};
            const rxAttr = /data-(\w+)="([^"]*)"/g;
            let am;
            while ((am = rxAttr.exec(attr))) {
                // TSViewer encodes special characters twice (&amp;ouml;)
                a[am[1]] = decodeEntities(decodeEntities(am[2]));
            }
            clients.push({
                nick: a.client_nickname || '',
                uid: a.client_unique_identifier || '',
                channel,
                away: a.client_away === '1',
                awayMessage: a.client_away_message || '',
                inputMuted: a.client_input_overall_muted === '1',
                outputMuted: a.client_output_overall_muted === '1',
                idleMin: Math.floor((Number(a.client_idle_time) || 0) / 60000),
                country: a.client_country || '',
            });
        }
    }
    return {
        name,
        clientsOnline: Number(vals.virtualserver_realclientsonline) || clients.length,
        maxClients: Number(vals.virtualserver_maxclients) || 0,
        ip: vals.net_ip || '',
        port: Number(vals.net_udp_port) || 0,
        queryTime: (Number(vals.tsv_time_query) || 0) * 1000,
        clients,
    };
}

/**
 * Fetches and parses one server.
 *
 * @param {number} id - TSViewer server ID
 * @param {string} userAgent - honest user agent
 * @param {number} timeoutMs - total deadline
 * @returns {Promise<import('./types').TsServer>} parsed server
 */
async function fetchServer(id, userAgent, timeoutMs) {
    const res = await fetch(`https://www.tsviewer.com/ts3viewer.php?ID=${encodeURIComponent(String(id))}`, {
        headers: { 'User-Agent': userAgent },
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
        throw new Error(`TSViewer answered HTTP ${res.status}`);
    }
    return parseViewer(await res.text());
}

/**
 * Parses the result list of the TSViewer server search page.
 *
 * @param {string} html - search page
 * @returns {import('./types').SearchHit[]} hits
 */
function parseSearch(html) {
    const hits = [];
    const seen = new Set();
    const rxItem = /<li>([\s\S]*?)<\/li>/g;
    let m;
    while ((m = rxItem.exec(html))) {
        const li = m[1];
        const nm = /<div class='name'><a href='index\.php\?page=ts_viewer&amp;ID=(\d+)'>([\s\S]*?)<\/a>/.exec(li);
        if (!nm) {
            continue;
        }
        const id = parseInt(nm[1], 10);
        if (seen.has(id)) {
            continue;
        }
        seen.add(id);
        const pill = /class='statusPill (\w+)'>([^<]*)</.exec(li);
        const st = /<div class='status'>([^<]*)</.exec(li);
        const addr = /ts3server:\/\/([^"'?]+)\?port=(\d+)/.exec(li);
        hits.push({
            id,
            name: decodeEntities(nm[2].replace(/<[^>]+>/g, '')).trim(),
            online: pill ? pill[1] === 'green' : false,
            clients: st ? decodeEntities(st[1]).trim() : '',
            address: addr ? `${addr[1]}:${addr[2]}` : '',
        });
    }
    return hits;
}

/**
 * Searches TSViewer for servers by name or address.
 *
 * @param {string} query - search text
 * @param {string} userAgent - honest user agent
 * @param {number} timeoutMs - total deadline
 * @returns {Promise<import('./types').SearchHit[]>} hits
 */
async function searchServers(query, userAgent, timeoutMs) {
    const url = `https://www.tsviewer.com/index.php?page=search&action=ausgabe&suchbereich=auto&suchinhalt=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
        throw new Error(`TSViewer answered HTTP ${res.status}`);
    }
    const html = await res.text();
    // a unique hit redirects straight to the server page
    const direct = /page=ts_viewer&ID=(\d+)/.exec(res.url || '');
    if (direct) {
        return [parseServerPage(html, parseInt(direct[1], 10))];
    }
    return parseSearch(html);
}

/**
 * Parses a TSViewer server page (result of a unique search hit).
 *
 * @param {string} html - server page
 * @param {number} id - TSViewer ID from the address
 * @returns {import('./types').SearchHit} hit
 */
function parseServerPage(html, id) {
    const title = /<title>([^<]*)<\/title>/.exec(html);
    const name = title
        ? decodeEntities(title[1])
              .replace(/\s*TeamSpeak \d.*$/, '')
              .trim()
        : `TSViewer ${id}`;
    const pill = /class="statusPill (\w+)"/.exec(html);
    const slots = /id="slots"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    const addr = /ts3server:\/\/([^"'?]+)\?port=(\d+)/.exec(html);
    return {
        id,
        name,
        online: pill ? pill[1] === 'green' : false,
        clients: slots
            ? decodeEntities(slots[1].replace(/<[^>]+>/g, ' '))
                  .replace(/\s+/g, ' ')
                  .trim()
            : '',
        address: addr ? `${addr[1]}:${addr[2]}` : '',
    };
}

module.exports = { parseViewer, fetchServer, decodeEntities, parseSearch, parseServerPage, searchServers };
