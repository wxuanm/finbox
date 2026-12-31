// Reads portfolios handed over in the URL fragment, e.g. from PAM's allocation view:
//   /backtest/#import=<base64url(UTF-8 JSON)>
//   { v: 1, source: 'pam', portfolios: [{ name, rebalance, band?, assets: [{ market, code, weight, name? }] }] }
// `band` ({ absolute, relative }) only matters for `rebalance: 'threshold'`; out-of-range values fall back to 5/25.
// The fragment never reaches the server. Everything here is untrusted input: only the fields the
// editor already accepts survive, and the result still goes through the normal run validation.
// Pure apart from the `location`/`history` access in `takeImportFromLocation`.
import { REBALANCE_MODES, normalizeBand } from '../engine/backtestEngine.js';

const IMPORT_PARAM = 'import';
const SUPPORTED_VERSION = 1;
const MARKETS = ['CN', 'Fund'];
const MAX_PORTFOLIOS = 3;
const MAX_ASSETS = 20;
const MAX_ENCODED_LENGTH = 16000;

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
            const weight = Math.round(Number(asset?.weight) * 100) / 100;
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
    return { source: payload.source === 'pam' ? 'pam' : '', portfolios, names };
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

function cleanText(value) {
    // Control characters and markup brackets never belong in a name; the editor escapes anyway.
    return String(value ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 40);
}

function base64UrlDecode(text) {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
