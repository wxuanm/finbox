// Reads and writes portfolios in the URL fragment: links from PAM's allocation view, links copied
// from this tool, and entries of the saved-portfolio list (which store the same payload).
//   /backtest/#import=<base64url(UTF-8 JSON)>
//   { v: 1, source: 'pam' | 'backtest', portfolios: [{ name, rebalance, band?, assets: [{ market, code, weight, name? }] }] }
// `band` ({ absolute, relative }) only matters for `rebalance: 'threshold'`; out-of-range values fall back to 5/25.
// Only portfolios travel: backtest parameters (dates, amount, benchmark) are never part of the payload.
// The fragment never reaches the server. Everything read here is untrusted input: only the fields the
// editor already accepts survive, and the result still goes through the normal run validation.
// Pure apart from the `location`/`history` access in `takeImportFromLocation`.
import { REBALANCE_MODES, normalizeBand } from '../engine/backtestEngine.js';

const IMPORT_PARAM = 'import';
const SUPPORTED_VERSION = 1;
const MARKETS = ['CN', 'Fund'];
const MAX_PORTFOLIOS = 3;
const MAX_ASSETS = 20;
const MAX_ENCODED_LENGTH = 16000;
const NAME_MAX = 40;
const SOURCES = ['pam', 'backtest'];

/**
 * @returns {{ source: string, portfolios: {name, rebalance, band, assets: {market, code, weight}[]}[], names: Record<string,string> } | null}
 *   null when the hash has no import; `{ error: true }` when it has one that cannot be read.
 */
export function parseImportHash(hash) {
    const raw = String(hash || '').replace(/^#/, '');
    const params = new URLSearchParams(raw);
    if (!params.has(IMPORT_PARAM)) return null;
    const encoded = params.get(IMPORT_PARAM) || '';
    if (!encoded || encoded.length > MAX_ENCODED_LENGTH) return { error: true };
    let payload;
    try {
        payload = JSON.parse(base64UrlDecode(encoded));
    } catch (error) {
        return { error: true };
    }
    return parseImportPayload(payload);
}

/**
 * Validates a decoded payload object (from a link or a saved-list entry).
 * @returns same shape as `parseImportHash`, or `{ error: true }`.
 */
export function parseImportPayload(payload) {
    if (!payload || typeof payload !== 'object' || payload.v !== SUPPORTED_VERSION || !Array.isArray(payload.portfolios)) {
        return { error: true };
    }

    const names = {};
    const portfolios = payload.portfolios.slice(0, MAX_PORTFOLIOS).map(portfolio => {
        const seen = new Set();
        const assets = [];
        (Array.isArray(portfolio?.assets) ? portfolio.assets : []).forEach(asset => {
            const market = MARKETS.includes(asset?.market) ? asset.market : null;
            const code = String(asset?.code ?? '');
            const weight = roundWeight(asset?.weight);
            if (!market || !/^\d{6}$/.test(code) || !(weight > 0) || weight > 100) return;
            const key = `${market}:${code}`;
            if (seen.has(key) || assets.length >= MAX_ASSETS) return;
            seen.add(key);
            assets.push({ market, code, weight });
            const name = cleanText(asset?.name);
            if (name) names[key] = name;
        });
        return {
            name: cleanText(portfolio?.name),
            rebalance: REBALANCE_MODES.includes(portfolio?.rebalance) ? portfolio.rebalance : 'none',
            band: normalizeBand(portfolio?.band),
            assets
        };
    }).filter(portfolio => portfolio.assets.length > 0);
    if (portfolios.length === 0) return { error: true };
    return { source: SOURCES.includes(payload.source) ? payload.source : '', portfolios, names };
}

/**
 * Builds the v1 payload for this tool's own links and saved-list entries. `band` is always kept
 * (not only for `threshold`) so a saved portfolio keeps the band the editor remembers across modes.
 * @param {{name, rebalance, band, assets: {market, code, weight}[]}[]} portfolios
 * @param {Record<string,string>} names  "CN:600519" -> display name; optional per asset
 */
export function buildImportPayload(portfolios, names = {}) {
    return {
        v: SUPPORTED_VERSION,
        source: 'backtest',
        portfolios: portfolios.slice(0, MAX_PORTFOLIOS).map(portfolio => {
            const band = normalizeBand(portfolio.band);
            return {
                name: cleanText(portfolio.name),
                rebalance: REBALANCE_MODES.includes(portfolio.rebalance) ? portfolio.rebalance : 'none',
                band: { absolute: band.absolute, relative: band.relative },
                assets: portfolio.assets.slice(0, MAX_ASSETS).map(asset => {
                    const name = cleanText(names[`${asset.market}:${asset.code}`]);
                    return { market: asset.market, code: asset.code, weight: roundWeight(asset.weight), ...(name ? { name } : {}) };
                })
            };
        })
    };
}

/** `#import=…` for a payload, or null when it would exceed what the parser accepts. */
export function encodeImportHash(payload) {
    const encoded = base64UrlEncode(JSON.stringify(payload));
    return encoded.length > MAX_ENCODED_LENGTH ? null : `#${IMPORT_PARAM}=${encoded}`;
}

// Reads the import once and strips it from the address bar, so a reload or a shared URL does not
// import again.
export function takeImportFromLocation() {
    const result = parseImportHash(globalThis.location?.hash);
    if (result && globalThis.history?.replaceState) {
        const { pathname, search } = globalThis.location;
        globalThis.history.replaceState(null, '', `${pathname}${search}`);
    }
    return result;
}

export function cleanText(value) {
    // Control characters and markup brackets never belong in a name; the editor escapes anyway.
    return String(value ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, NAME_MAX);
}

function roundWeight(value) {
    return Math.round(Number(value) * 100) / 100;
}

function base64UrlEncode(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    bytes.forEach(byte => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(text) {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
