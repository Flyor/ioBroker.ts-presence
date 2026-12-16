'use strict';

const { createHash } = require('node:crypto');

/** ids directly below "persons" that are used by the adapter itself (lower case) */
const RESERVED_PERSON_IDS = new Set(['html', 'onlinecount', 'anyonline', 'onlinelist']);

/** Latin letters that Unicode does not decompose into a base letter */
const LATIN = {
    ß: 'ss',
    ẞ: 'SS',
    Ł: 'L',
    ł: 'l',
    Ø: 'O',
    ø: 'o',
    Æ: 'AE',
    æ: 'ae',
    Œ: 'OE',
    œ: 'oe',
    Đ: 'D',
    đ: 'd',
    Ð: 'D',
    ð: 'd',
    Þ: 'Th',
    þ: 'th',
    Ħ: 'H',
    ħ: 'h',
    ı: 'i',
};

/**
 * Pure helpers: person matching, status colours and HTML rendering.
 */

/**
 * name - display name / alias
 *
 * uids - unique identifiers
 *
 * nickPrefix - optional nickname prefix (case-insensitive)
 */

/**
 * Turns any text into an ioBroker ID part ([a-zA-Z0-9_-]).
 * Latin letters are reduced to their base letters. Text with other letters or digits (or without any
 * usable character) gets a hash, so different names do not end up with the same id.
 *
 * @param {string} s - text
 * @returns {string} id part
 */
function toIdPart(s) {
    const text = String(s);
    const plain = text
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(/\p{L}/gu, ch => LATIN[ch] || ch);
    const id = plain.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    const foreign = /[\p{L}\p{N}]/u.test(plain.replace(/[a-zA-Z0-9]+/g, ''));
    if (id && !foreign) {
        return id;
    }
    const hash = createHash('sha256').update(text.trim().normalize('NFKC').toLowerCase()).digest('hex').slice(0, 8);
    return `${id || 'x'}_${hash}`;
}

/**
 * Whether a person name would hit one of the adapter's own states below "persons".
 *
 * @param {string} name - person name
 * @returns {boolean} true if reserved
 */
function isReservedPersonName(name) {
    return RESERVED_PERSON_IDS.has(toIdPart(name).toLowerCase());
}

/**
 * Object id part of a person (persons.<id>). Reserved names get a trailing underscore; toIdPart never
 * returns one, so the result cannot collide with another person.
 *
 * @param {string} name - person name
 * @returns {string} id part
 */
function personId(name) {
    const id = toIdPart(name);
    return isReservedPersonName(name) ? `${id}_` : id;
}

/**
 * Key to compare person names: two names with the same key are the same person.
 *
 * @param {string} name - person name
 * @returns {string} key
 */
function personKey(name) {
    return personId(name).toLowerCase();
}

/**
 * Normalises the person table from the instance config.
 *
 * @param {unknown} rows - native.persons
 * @returns {import('./types').PersonDef[]} persons
 */
function normalizePersons(rows) {
    if (!Array.isArray(rows)) {
        return [];
    }
    const out = [];
    // object ids must be unique case-insensitively: "Bob" and "bob!" would both become persons.Bob / persons.bob
    const seen = new Set();
    for (const r of rows) {
        if (!r || typeof r !== 'object' || !String(r.name || '').trim()) {
            continue;
        }
        const key = personKey(String(r.name).trim());
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        out.push({
            name: String(r.name).trim(),
            uids: String(r.uids || '')
                .split(/[\s,;]+/)
                .map(u => u.trim())
                .filter(Boolean),
            nickPrefix: String(r.nickPrefix || '').trim(),
        });
    }
    return out;
}

/**
 * Assigns a client UID to a person (created if missing) or removes it from all persons.
 *
 * @param {unknown} rows - stored native.persons
 * @param {string} uid - client unique identifier
 * @param {string} name - person name or '' to remove the UID
 * @returns {{persons: {name: string, uids: string, nickPrefix: string}[], target: string}} new table and the name of the person that got the UID
 */
function assignUid(rows, uid, name) {
    const persons = (Array.isArray(rows) ? rows : [])
        .filter(r => r && typeof r === 'object')
        .map(r => ({
            name: String(r.name || ''),
            uids: String(r.uids || '')
                .split(/[\s,;]+/)
                .filter(u => u && u !== uid)
                .join(', '),
            nickPrefix: String(r.nickPrefix || ''),
        }));
    if (!name) {
        return { persons, target: '' };
    }
    // same comparison as normalizePersons, otherwise a new row would be ignored after the restart
    const key = personKey(name);
    let target = persons.find(p => p.name.trim() && personKey(p.name.trim()) === key);
    if (target) {
        target.uids = target.uids ? `${target.uids}, ${uid}` : uid;
    } else {
        target = { name, uids: uid, nickPrefix: '' };
        persons.push(target);
    }
    return { persons, target: target.name.trim() };
}

/**
 * Finds the person a client belongs to. UID wins over nickname prefix.
 *
 * @param {import('./types').PersonDef[]} persons - persons
 * @param {import('./types').TsClient} c - client
 * @returns {import('./types').PersonDef | undefined} person
 */
function matchPerson(persons, c) {
    const byUid = persons.find(p => c.uid && p.uids.includes(c.uid));
    if (byUid) {
        return byUid;
    }
    const nick = c.nick.toLowerCase();
    return persons.find(p => p.nickPrefix && nick.startsWith(p.nickPrefix.toLowerCase()));
}

/**
 * Status of a client, ordered by rank (1 = active).
 *
 * @param {import('./types').TsClient} c - client
 * @param {number} warnMin - idle minutes for "idle"
 * @param {number} awayMin - idle minutes for "away"
 * @returns {{rank: number, status: string, bg: string, fg: string}} status
 */
function clientStatus(c, warnMin, awayMin) {
    if (c.outputMuted) {
        return { rank: 4, status: 'speakers off', bg: '#b3261e', fg: '#fff' };
    }
    if (c.away || c.idleMin >= awayMin) {
        return { rank: 5, status: c.away ? 'away' : 'idle', bg: '#505660', fg: '#ddd' };
    }
    if (c.inputMuted) {
        return { rank: 3, status: 'microphone off', bg: '#c2621a', fg: '#fff' };
    }
    if (c.idleMin >= warnMin) {
        return { rank: 2, status: 'idle', bg: '#9a7b0f', fg: '#fff' };
    }
    return { rank: 1, status: 'active', bg: '#2e7d32', fg: '#fff' };
}

/**
 * Escapes text for HTML.
 *
 * @param {unknown} s - text
 * @returns {string} escaped
 */
function esc(s) {
    return String(s).replace(
        /[&<>"']/g,
        ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch,
    );
}

/**
 * label - shown name
 *
 * client - client data
 */

/**
 * Renders coloured chips like the TSBar desktop tool.
 *
 * @param {import('./types').ChipItem[]} items - items
 * @param {number} warnMin - idle minutes for "idle"
 * @param {number} awayMin - idle minutes for "away"
 * @returns {string} html
 */
function renderChips(items, warnMin, awayMin) {
    if (!items.length) {
        return '<div class="tsp-list tsp-empty" style="font-family:sans-serif;font-size:13px;opacity:.7">-</div>';
    }
    const sorted = items
        .map(i => ({ ...i, st: clientStatus(i.client, warnMin, awayMin) }))
        .sort((a, b) => a.st.rank - b.st.rank || a.label.localeCompare(b.label));
    const chips = sorted.map(i => {
        const c = i.client;
        let txt = esc(i.label);
        if (c.idleMin > 0) {
            txt += c.idleMin >= 100 ? ` (${Math.floor(c.idleMin / 60)}h)` : ` (${c.idleMin})`;
        }
        if (c.outputMuted) {
            txt += ' &#128263;';
        } else if (c.inputMuted) {
            txt += ' &#8709;';
        }
        const title = esc(`${c.nick} - ${i.st.status}${c.channel ? ` - ${c.channel}` : ''}`);
        return `<span class="tsp-chip tsp-${i.st.rank}" title="${title}" style="display:inline-block;margin:2px;padding:2px 8px;border-radius:4px;background:${i.st.bg};color:${i.st.fg}">${txt}</span>`;
    });
    return `<div class="tsp-list" style="font-family:sans-serif;font-size:13px">${chips.join('')}</div>`;
}

/**
 * Splits a comma separated filter text into lower-case parts.
 *
 * @param {unknown} text - filter text
 * @returns {string[]} parts
 */
function filterParts(text) {
    return String(text || '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
}

/**
 * Applies the display filters (channel filter, hide inactive) to chip items.
 *
 * @param {import('./types').ChipItem[]} items - items
 * @param {import('./types').DisplayOptions} o - options
 * @returns {import('./types').ChipItem[]} visible items
 */
function filterItems(items, o) {
    const include = filterParts(o.channelFilter);
    const exclude = filterParts(o.channelExclude);
    return items.filter(i => {
        const ch = i.client.channel.toLowerCase();
        if (include.length && !include.some(p => ch.includes(p))) {
            return false;
        }
        if (exclude.some(p => ch.includes(p))) {
            return false;
        }
        if (o.hideInactive && clientStatus(i.client, o.warnMin, o.awayMin).rank === 5) {
            return false;
        }
        return true;
    });
}

/**
 * Groups items by channel path (channels in order of first appearance).
 *
 * @param {import('./types').ChipItem[]} items - items
 * @returns {{channel: string, items: import('./types').ChipItem[]}[]} groups
 */
function groupByChannel(items) {
    const m = new Map();
    for (const i of items) {
        const list = m.get(i.client.channel) || [];
        list.push(i);
        m.set(i.client.channel, list);
    }
    return [...m.entries()].map(([channel, list]) => ({ channel, items: list }));
}

/**
 * Renders the list, optionally grouped by channel.
 *
 * @param {import('./types').ChipItem[]} items - already filtered items
 * @param {import('./types').DisplayOptions} o - options
 * @returns {string} html
 */
function renderList(items, o) {
    if (!o.groupByChannel || !items.length) {
        return renderChips(items, o.warnMin, o.awayMin);
    }
    const parts = groupByChannel(items).map(
        g =>
            `<div class="tsp-group"><div class="tsp-channel" style="font-weight:bold;margin:6px 0 2px">${esc(
                g.channel || '-',
            )} (${g.items.length})</div>${renderChips(g.items, o.warnMin, o.awayMin)}</div>`,
    );
    return `<div class="tsp-groups" style="font-family:sans-serif;font-size:13px">${parts.join('')}</div>`;
}

module.exports = {
    toIdPart,
    personId,
    personKey,
    isReservedPersonName,
    assignUid,
    normalizePersons,
    matchPerson,
    clientStatus,
    renderChips,
    renderList,
    filterItems,
    groupByChannel,
    esc,
};
