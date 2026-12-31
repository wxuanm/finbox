// Turns the allocation view into backtest portfolios and the `/backtest/#import=` handoff link.
// Pure: keep it free of DOM, `state`, i18n, and local-date helpers.
//
// Handoff contract (v1), read by backtest/js/config/importLink.js:
//   /backtest/#import=<base64url(UTF-8 JSON)>
//   { v: 1, source: 'pam', portfolios: [{ name, rebalance, band?, assets: [{ market, code, weight, name }] }] }
// `band` ({ absolute, relative }, the plan's drift band) is sent only with `rebalance: 'threshold'`.
// Weights are percentages with two decimals; cash is implicit (100 minus the asset weights). Only
// weights travel, never amounts, and the fragment is never sent to the server.
import { instrumentKey } from './allocationMetrics.js';

export const BACKTEST_LINK_VERSION = 1;
export const BACKTEST_PATH = '/backtest/';
export const BACKTEST_MARKETS = Object.freeze(['CN', 'Fund']);
export const BACKTEST_MAX_ASSETS = 20;
export const BACKTEST_NAME_MAX = 40;
// What happens to value that has no backtestable instrument: dropped (the rest scales up) or kept as cash.
export const UNSUPPORTED_MODES = Object.freeze(['drop', 'cash']);

const UNITS = 10000; // hundredths of a percent, so rounded weights sum to exactly 100
const CODE_PATTERN = /^\d{6}$/;

export function isBacktestable(row) {
    return BACKTEST_MARKETS.includes(row?.market) && CODE_PATTERN.test(String(row?.symbol || '').trim());
}

/**
 * @param {object} input
 * @param {{key: string, value: number, holdings: object[]}[]} input.classes  `buildAllocationMetrics().classes`
 * @param {Record<string, number>|null} input.targets  plan targets for the same keys, or null
 * @param {'drop'|'cash'} [input.mode]
 * @param {string|null} [input.cashKey]  category whose target is cash even with nothing held (asset-class `cash`)
 * @returns {{ current: object|null, target: object|null, hasTargets: boolean, unfundedKeys: string[], excluded: object[] }}
 *   `current`/`target`: `{ assets: [{market, code, name, weight}], cashWeight, coverage, unsupportedShare,
 *   unfundedShare, truncatedCount, truncatedShare }`, or null when nothing can be backtested.
 */
export function buildBacktestPortfolios({ classes, targets = null, mode = 'drop', cashKey = null }) {
    const safeMode = UNSUPPORTED_MODES.includes(mode) ? mode : 'drop';
    const current = emptyMix();
    const excluded = new Map();
    classes.forEach(item => {
        item.holdings.forEach(row => {
            addRow(current, row, row.marketValue);
            if (!isBacktestable(row) && !isCash(row)) {
                const key = row.instrumentKey || instrumentKey(row);
                const entry = excluded.get(key) || { key, name: row.name || row.symbol || '', market: row.market, value: 0 };
                entry.value += row.marketValue;
                excluded.set(key, entry);
            }
        });
    });
    const currentTotal = mixTotal(current);

    const unfundedKeys = [];
    let target = null;
    if (targets) {
        const mix = emptyMix();
        classes.forEach(item => {
            const weight = Number(targets[item.key]) || 0;
            if (weight <= 0) return;
            // A category's target stays inside it: when dropping, its unpriceable holdings hand their
            // share to the priceable ones in the same category rather than to every category.
            const priceable = item.holdings.filter(row => isBacktestable(row) || isCash(row));
            const rows = safeMode === 'drop' && sum(priceable.map(row => row.marketValue)) > 0 ? priceable : item.holdings;
            const classValue = sum(rows.map(row => row.marketValue));
            if (classValue > 0) {
                rows.forEach(row => addRow(mix, row, weight * row.marketValue / classValue));
            } else if (item.key === cashKey) {
                mix.cash += weight;
            } else {
                mix.unfunded += weight;
                unfundedKeys.push(item.key);
            }
        });
        target = finalize(mix, safeMode);
    }

    return {
        current: finalize(current, safeMode),
        target,
        hasTargets: Boolean(targets),
        unfundedKeys,
        excluded: [...excluded.values()]
            .sort((a, b) => b.value - a.value)
            .map(({ key, name, market, value }) => ({ key, name, market, weight: currentTotal > 0 ? value / currentTotal * 100 : 0 }))
    };
}

// `portfolios`: [{ name, rebalance, band?, assets: [{ market, code, weight, name }] }]
export function buildBacktestHash(portfolios) {
    const payload = {
        v: BACKTEST_LINK_VERSION,
        source: 'pam',
        portfolios: portfolios.map(portfolio => ({
            name: clip(portfolio.name),
            rebalance: portfolio.rebalance,
            ...(portfolio.rebalance === 'threshold' && portfolio.band
                ? { band: { absolute: portfolio.band.absolute, relative: portfolio.band.relative } }
                : {}),
            assets: portfolio.assets.map(asset => ({
                market: asset.market,
                code: asset.code,
                weight: asset.weight,
                name: clip(asset.name)
            }))
        }))
    };
    return `#import=${base64UrlEncode(JSON.stringify(payload))}`;
}

function emptyMix() {
    return { assets: new Map(), cash: 0, unsupported: 0, unfunded: 0 };
}

// Cash-market rows, and manually priced rows classed as cash (e.g. a deposit under `Other`), have a
// constant price, which is exactly the backtest's cash leg.
function isCash(row) {
    return row?.market === 'Cash' || (row?.assetClass === 'cash' && !isBacktestable(row));
}

// One instrument may sit in several categories (per-account assignments), so assets merge by code.
function addRow(mix, row, amount) {
    if (!(amount > 0)) return;
    if (isBacktestable(row)) {
        const code = String(row.symbol).trim();
        const key = `${row.market}:${code}`;
        const entry = mix.assets.get(key) || { market: row.market, code, name: String(row.name || '').trim(), weight: 0 };
        entry.weight += amount;
        mix.assets.set(key, entry);
    } else if (isCash(row)) {
        mix.cash += amount;
    } else {
        mix.unsupported += amount;
    }
}

function mixTotal(mix) {
    return sum([...mix.assets.values()].map(asset => asset.weight)) + mix.cash + mix.unsupported + mix.unfunded;
}

function finalize(mix, mode) {
    const total = mixTotal(mix);
    if (total <= 0) return null;
    const ranked = [...mix.assets.values()].sort((a, b) => b.weight - a.weight || a.code.localeCompare(b.code));
    const kept = ranked.slice(0, BACKTEST_MAX_ASSETS);
    const truncatedWeight = sum(ranked.slice(BACKTEST_MAX_ASSETS).map(asset => asset.weight));
    const lost = mix.unsupported + mix.unfunded + truncatedWeight;
    const cash = mix.cash + (mode === 'cash' ? lost : 0);
    const base = sum(kept.map(asset => asset.weight)) + cash;
    if (base <= 0) return null;

    const units = largestRemainder([...kept.map(asset => asset.weight / base * UNITS), cash / base * UNITS], UNITS);
    units.pop(); // the cash share; recomputed below after dropping zero-weight assets
    // An asset that rounds to 0.00% would fail the backtest's weight check; its sliver stays as cash.
    const assets = kept
        .map((asset, index) => ({ market: asset.market, code: asset.code, name: asset.name, weight: units[index] / 100 }))
        .filter(asset => asset.weight > 0);
    if (assets.length === 0) return null;
    const assetUnits = assets.reduce((total, asset) => total + Math.round(asset.weight * 100), 0);
    return {
        assets,
        cashWeight: (UNITS - assetUnits) / 100,
        coverage: (total - lost) / total * 100,
        unsupportedShare: mix.unsupported / total * 100,
        unfundedShare: mix.unfunded / total * 100,
        truncatedCount: Math.max(0, ranked.length - BACKTEST_MAX_ASSETS),
        truncatedShare: truncatedWeight / total * 100
    };
}

// Integer shares of `total` proportional to `values`, summing to exactly `total`.
function largestRemainder(values, total) {
    const floors = values.map(value => Math.floor(value));
    let remainder = total - sum(floors);
    values
        .map((value, index) => ({ index, fraction: value - floors[index] }))
        .sort((a, b) => b.fraction - a.fraction || a.index - b.index)
        .forEach(({ index }) => {
            if (remainder > 0) {
                floors[index] += 1;
                remainder -= 1;
            }
        });
    return floors;
}

function sum(values) {
    return values.reduce((total, value) => total + value, 0);
}

function clip(value) {
    return String(value || '').trim().slice(0, BACKTEST_NAME_MAX);
}

function base64UrlEncode(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    bytes.forEach(byte => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
