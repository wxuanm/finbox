// Saved-portfolio list: one portfolio per entry, kept in this browser only.
// Each stored entry is `{ id, savedAt, payload }`, where `payload` is the same v1 object a
// `#import=` link carries (with exactly one portfolio), so an entry and a link are interchangeable.
// Backtest parameters are never saved. Entries are copies: loading one into a slot does not link
// the slot back to the entry.
import { LIBRARY_KEY, readPayload, writePayload } from '../utils/storage.js';
import { buildImportPayload, encodeImportHash, parseImportPayload } from './importLink.js';

export const MAX_LIBRARY_ENTRIES = 50;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

/** @returns {{ id: string, savedAt: string, portfolio: {name, rebalance, band, assets}, names: Record<string,string> }[]} */
export function loadLibrary() {
    const stored = readPayload(LIBRARY_KEY, []);
    if (!Array.isArray(stored)) return [];
    const seen = new Set();
    const entries = [];
    stored.forEach(item => {
        if (entries.length >= MAX_LIBRARY_ENTRIES) return;
        const parsed = parseImportPayload(item?.payload);
        if (parsed.error) return;
        let id = typeof item.id === 'string' && ID_PATTERN.test(item.id) ? item.id : newEntryId();
        if (seen.has(id)) id = newEntryId();
        seen.add(id);
        entries.push({
            id,
            savedAt: typeof item.savedAt === 'string' && !Number.isNaN(Date.parse(item.savedAt)) ? item.savedAt : '',
            portfolio: parsed.portfolios[0],
            names: parsed.names
        });
    });
    return entries;
}

/** Returns false when the browser refused the write. */
export function saveLibrary(entries) {
    return writePayload(LIBRARY_KEY, entries.map(entry => ({
        id: entry.id,
        savedAt: entry.savedAt,
        payload: entryPayload(entry)
    })));
}

/**
 * New entry for a portfolio, with only the names of its own assets.
 * `name` overrides the portfolio name (the editor passes the display name when it is empty).
 */
export function createEntry(portfolio, names, name) {
    const assets = portfolio.assets.map(asset => ({ market: asset.market, code: asset.code, weight: asset.weight }));
    const ownNames = {};
    assets.forEach(asset => {
        const key = `${asset.market}:${asset.code}`;
        if (names[key]) ownNames[key] = names[key];
    });
    // Round-trip through the parser so the entry holds exactly what a reload would read back.
    const parsed = parseImportPayload(buildImportPayload([{ ...portfolio, name, assets }], ownNames));
    if (parsed.error) return null;
    return { id: newEntryId(), savedAt: new Date().toISOString(), portfolio: parsed.portfolios[0], names: parsed.names };
}

// Same portfolio content, ignoring the entry name and asset display names.
export function sameContent(a, b) {
    return contentKey(a) === contentKey(b);
}

export function entryPayload(entry) {
    return buildImportPayload([entry.portfolio], entry.names);
}

/** `#import=…` fragment for one entry, or null when too long. */
export function entryHash(entry) {
    return encodeImportHash(entryPayload(entry));
}

function contentKey(entry) {
    const { rebalance, band, assets } = entry.portfolio;
    return JSON.stringify({
        rebalance,
        band: [band.absolute, band.relative],
        assets: assets.map(asset => [asset.market, asset.code, asset.weight])
    });
}

function newEntryId() {
    return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
