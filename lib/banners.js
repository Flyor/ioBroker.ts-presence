'use strict';

// Image banners rendered by TSViewer (PNG, regenerated on every request).

const SERVER_SIZES = [
    { key: 'wide', name: 'Banner 468 x 60', w: 468, h: 60 },
    { key: 'large', name: 'Banner 468 x 120', w: 468, h: 120 },
    { key: 'stripe', name: 'Stripe 350 x 19', w: 350, h: 19 },
    { key: 'shortStripe', name: 'Short stripe 150 x 19', w: 150, h: 19 },
    { key: 'vertical', name: 'Vertical 160 x 283', w: 160, h: 283 },
    { key: 'narrowVertical', name: 'Narrow vertical 120 x 283', w: 120, h: 283 },
];

const PERSON_SIZES = [
    { key: 'large', name: 'Banner 250 x 50', w: 250, h: 50, n: 1 },
    { key: 'medium', name: 'Banner 215 x 23', w: 215, h: 23, n: 2 },
    { key: 'small', name: 'Banner 121 x 23', w: 121, h: 23, n: 3 },
];

/**
 * @param {number} id - TSViewer server id
 * @returns {import('./types').Banner[]} banners of a server
 */
function serverBanners(id) {
    return SERVER_SIZES.map(s => ({
        key: s.key,
        name: s.name,
        w: s.w,
        h: s.h,
        url: `https://www.tsviewer.com/promotion/dynamic_sig/sig.php/clan${s.w}x${s.h}_all/${id}.png`,
    }));
}

/**
 * TSViewer identifies a user banner by the TeamSpeak unique identifier.
 *
 * @param {string} uid - client unique identifier
 * @returns {import('./types').Banner[]} banners of a person, empty without uid
 */
function personBanners(uid) {
    return PERSON_SIZES.map(s => ({
        key: s.key,
        name: s.name,
        w: s.w,
        h: s.h,
        url: uid ? `https://userb.tsviewer.com/${s.n}_t-i/${encodeURIComponent(uid)}.png` : '',
    }));
}

module.exports = { serverBanners, personBanners };
