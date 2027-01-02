import { state } from '../config/state.js';
import { t } from '../config/i18n.js';
import { BAND_LIMITS, REBALANCE_MODES, normalizeBand } from '../engine/backtestEngine.js';
import { itemKey } from '../api/historyApi.js';
import { escapeHtml, formatMoney } from '../utils/formatter.js';

const MAX_ASSETS = 20;
const REBALANCE_LABEL_KEYS = {
    none: 'rebalanceNone',
    monthly: 'rebalanceMonthly',
    quarterly: 'rebalanceQuarterly',
    yearly: 'rebalanceYearly',
    threshold: 'rebalanceThreshold'
};

/** Short label for a rebalance mode; `threshold` carries its band, e.g. "阈值 5/25". */
export function rebalanceLabel(rebalance, band, lang) {
    if (rebalance === 'threshold') {
        const safe = normalizeBand(band);
        return t(lang, 'rebalanceThresholdLabel', { absolute: safe.absolute, relative: safe.relative });
    }
    return t(lang, REBALANCE_LABEL_KEYS[rebalance] || 'rebalanceNone');
}

export function portfolioDisplayName(portfolio, lang) {
    return portfolio.name.trim() || t(lang, 'defaultPortfolioName', { n: portfolio.index });
}

// Total of the asset rows only (may be below 100; the rest is cash).
export function weightTotal(portfolio) {
    return Math.round(portfolio.assets.reduce((sum, asset) => sum + (Number(asset.weight) || 0), 0) * 100) / 100;
}

// Cash is whatever part of 100% the asset rows do not cover. Derived at run time, never stored.
export function cashWeight(portfolio) {
    const cash = Math.round((100 - weightTotal(portfolio)) * 100) / 100;
    return cash > 0 ? cash : 0;
}

// Money a weight represents at the start, from the shared initial amount. Display only.
export function weightAmountText(weight, lang = state.lang) {
    const value = Number(weight);
    if (!(value > 0)) return '';
    return formatMoney((state.params.initialAmount * value) / 100, lang);
}

/** Returns a list of translated error messages; empty when the portfolio can run. */
export function validatePortfolio(portfolio, lang) {
    const errors = [];
    if (portfolio.assets.length === 0) {
        errors.push(t(lang, 'errNoAssets'));
        return errors;
    }
    const seen = new Set();
    portfolio.assets.forEach(asset => {
        if (!/^\d{6}$/.test(asset.code)) {
            errors.push(t(lang, 'errBadCode', { code: asset.code || '—' }));
            return;
        }
        const key = itemKey(asset.market, asset.code);
        if (seen.has(key)) errors.push(t(lang, 'errDuplicate', { code: asset.code }));
        seen.add(key);
    });
    const total = weightTotal(portfolio);
    if (total > 100 + 0.01) errors.push(t(lang, 'errWeightOver', { total }));
    if (portfolio.assets.some(asset => !(Number(asset.weight) > 0))) errors.push(t(lang, 'errZeroWeight'));
    return errors;
}

export const SERIES_COLOR_VARS = ['--chart-series-1', '--chart-series-2', '--chart-series-3'];

export function seriesColorVar(portfolio) {
    return SERIES_COLOR_VARS[(portfolio.index - 1) % SERIES_COLOR_VARS.length];
}

/** @param {{ canAdd: boolean, canRemove: boolean }} options */
export function renderPortfolioEditor(container, portfolio, { canAdd = false, canRemove = false } = {}) {
    const lang = state.lang;
    const total = weightTotal(portfolio);
    const totalOk = total <= 100 + 0.01;
    const collapsed = Boolean(portfolio.collapsed);
    const bodyId = `portfolio-body-${portfolio.id}`;

    container.innerHTML = `
        <div class="portfolio-card ${collapsed ? 'is-collapsed' : ''}" data-portfolio-id="${escapeHtml(portfolio.id)}" style="--card-accent: var(${seriesColorVar(portfolio)})">
            <div class="portfolio-card-title">
                <button type="button" class="collapse-btn" data-action="toggle-collapse"
                    aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="${escapeHtml(bodyId)}"
                    title="${escapeHtml(t(lang, collapsed ? 'expandPortfolio' : 'collapsePortfolio'))}">
                    <svg class="chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6"></path></svg>
                    <span class="series-dot" aria-hidden="true"></span>
                    <strong>${escapeHtml(portfolioDisplayName(portfolio, lang))}</strong>
                </button>
                <span class="card-tools">
                    <button type="button" class="text-btn" data-action="save-portfolio" title="${escapeHtml(t(lang, 'savePortfolioHint'))}">${escapeHtml(t(lang, 'savePortfolio'))}</button>
                    <button type="button" class="text-btn" data-action="link-portfolio" title="${escapeHtml(t(lang, 'linkPortfolioHint'))}">${escapeHtml(t(lang, 'linkPortfolio'))}</button>
                    <button type="button" class="text-btn" data-action="duplicate-portfolio" ${canAdd ? '' : 'disabled'}>${escapeHtml(t(lang, 'duplicatePortfolio'))}</button>
                    <button type="button" class="text-btn danger" data-action="remove-portfolio" ${canRemove ? '' : 'disabled'}>${escapeHtml(t(lang, 'removePortfolio'))}</button>
                </span>
            </div>
            ${collapsed ? renderSummary(portfolio, total, totalOk, lang) : ''}
            <div class="portfolio-card-body" id="${escapeHtml(bodyId)}" ${collapsed ? 'hidden' : ''}>
            <div class="portfolio-card-head">
                <label class="field grow">
                    <span>${escapeHtml(t(lang, 'portfolioName'))}</span>
                    <input type="text" maxlength="40" data-field="name"
                        value="${escapeHtml(portfolio.name)}"
                        placeholder="${escapeHtml(t(lang, 'defaultPortfolioName', { n: portfolio.index }))}">
                </label>
                <label class="field">
                    <span>${escapeHtml(t(lang, 'rebalance'))}</span>
                    <select data-field="rebalance">
                        ${REBALANCE_MODES.map(mode => `<option value="${mode}" ${mode === portfolio.rebalance ? 'selected' : ''}>${escapeHtml(t(lang, REBALANCE_LABEL_KEYS[mode]))}</option>`).join('')}
                    </select>
                </label>
            </div>
            ${portfolio.rebalance === 'threshold' ? renderBandFields(portfolio, lang) : ''}
            <div class="asset-table" role="table">
                <div class="asset-row asset-row-head" role="row">
                    <span role="columnheader">${escapeHtml(t(lang, 'market'))}</span>
                    <span role="columnheader">${escapeHtml(t(lang, 'code'))}</span>
                    <span role="columnheader">${escapeHtml(t(lang, 'weight'))}</span>
                    <span role="columnheader" class="sr-only">${escapeHtml(t(lang, 'removeAsset'))}</span>
                </div>
                ${portfolio.assets.map((asset, index) => renderAssetRow(asset, index, lang)).join('')}
                ${renderCashRow(cashWeight(portfolio), lang)}
            </div>
            <div class="portfolio-card-foot">
                <div class="foot-actions">
                    <button type="button" class="ghost-btn" data-action="add-asset" ${portfolio.assets.length >= MAX_ASSETS ? 'disabled' : ''}>+ ${escapeHtml(t(lang, 'addAsset'))}</button>
                    <button type="button" class="ghost-btn" data-action="equal-weight" ${portfolio.assets.length === 0 ? 'disabled' : ''}>${escapeHtml(t(lang, 'equalWeight'))}</button>
                </div>
                <span class="weight-total ${totalOk ? 'ok' : 'bad'}" data-role="weight-total">${escapeHtml(t(lang, 'weightTotal', { total }))}</span>
            </div>
            </div>
        </div>`;
}

// One-line overview shown instead of the editor body while a card is collapsed.
function renderSummary(portfolio, total, totalOk, lang) {
    const assets = portfolio.assets
        .map(asset => {
            const name = state.names[itemKey(asset.market, asset.code)];
            const amount = weightAmountText(asset.weight, lang);
            return `${asset.code || '—'}${name ? ` ${name}` : ''} ${Number(asset.weight) || 0}%${amount ? ` (${amount})` : ''}`;
        })
        .join(t(lang, 'listSeparator'));
    const meta = [
        t(lang, 'summaryAssets', { count: portfolio.assets.length }),
        rebalanceLabel(portfolio.rebalance, portfolio.band, lang),
        t(lang, 'summaryCash', { cash: cashWeight(portfolio) })
    ].join(' · ');
    return `
        <div class="portfolio-summary">
            <span class="summary-meta ${totalOk ? '' : 'bad'}">${escapeHtml(totalOk ? meta : t(lang, 'errWeightOver', { total }))}</span>
            ${assets ? `<span class="summary-assets" title="${escapeHtml(assets)}">${escapeHtml(assets)}</span>` : ''}
        </div>`;
}

// The two band inputs under the name row, shown only in `threshold` mode.
function renderBandFields(portfolio, lang) {
    const band = normalizeBand(portfolio.band);
    const field = (key, labelKey, step) => `
        <label class="field">
            <span>${escapeHtml(t(lang, labelKey))}</span>
            <input type="number" inputmode="decimal" min="${BAND_LIMITS[key][0]}" max="${BAND_LIMITS[key][1]}" step="${step}"
                data-field="band-${key}" value="${band[key]}">
        </label>`;
    return `
        <div class="band-fields">
            ${field('absolute', 'bandAbsolute', 0.5)}
            ${field('relative', 'bandRelative', 5)}
            <p class="band-help">${escapeHtml(t(lang, 'bandHelp', { absolute: band.absolute, relative: band.relative }))}</p>
        </div>`;
}

// Read-only row showing the derived cash weight; it has no inputs.
function renderCashRow(cash, lang) {
    return `
        <div class="asset-row cash-row" role="row">
            <span class="cash-label" role="cell">${escapeHtml(t(lang, 'cashLabel'))}</span>
            <span class="cash-note" role="cell">${escapeHtml(t(lang, 'cashAuto'))}</span>
            <span class="cash-weight" role="cell">
                <span data-role="cash-weight">${cash}%</span>
                <span class="asset-amount" data-role="cash-amount">${escapeHtml(weightAmountText(cash, lang))}</span>
            </span>
            <span aria-hidden="true"></span>
        </div>`;
}

function renderAssetRow(asset, index, lang) {
    const name = state.names[itemKey(asset.market, asset.code)] || '';
    return `
        <div class="asset-row" role="row" data-asset-index="${index}">
            <select data-field="market" aria-label="${escapeHtml(t(lang, 'market'))}">
                <option value="CN" ${asset.market === 'CN' ? 'selected' : ''}>${escapeHtml(t(lang, 'marketCN'))}</option>
                <option value="Fund" ${asset.market === 'Fund' ? 'selected' : ''}>${escapeHtml(t(lang, 'marketFund'))}</option>
            </select>
            <div class="code-cell">
                <input type="text" inputmode="numeric" maxlength="6" data-field="code"
                    value="${escapeHtml(asset.code)}" aria-label="${escapeHtml(t(lang, 'code'))}" placeholder="000000">
                <span class="asset-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
            </div>
            <div class="weight-cell">
                <input type="number" min="0" max="100" step="0.1" data-field="weight"
                    value="${Number.isFinite(asset.weight) ? asset.weight : ''}" aria-label="${escapeHtml(t(lang, 'weight'))}">
                <span class="asset-amount" data-role="asset-amount">${escapeHtml(weightAmountText(asset.weight, lang))}</span>
            </div>
            <button type="button" class="icon-btn" data-action="remove-asset" aria-label="${escapeHtml(t(lang, 'removeAsset'))}" title="${escapeHtml(t(lang, 'removeAsset'))}">×</button>
        </div>`;
}

/**
 * Wires delegated events once. `getPortfolio(id)` resolves the edited portfolio,
 * `onChange(portfolio, { structural })` persists and re-renders when rows change.
 */
export function bindPortfolioEditor(root, { getPortfolio, onChange, onPortfolioAction }) {
    root.addEventListener('input', event => {
        const target = event.target;
        const { portfolio, assetIndex } = locate(target, getPortfolio);
        if (!portfolio) return;
        const field = target.dataset.field;

        if (field === 'name') {
            portfolio.name = target.value.slice(0, 40);
            const title = target.closest('.portfolio-card')?.querySelector('.portfolio-card-title strong');
            if (title) title.textContent = portfolioDisplayName(portfolio, state.lang);
        } else if (field === 'code' && assetIndex !== null) {
            const code = target.value.replace(/\D/g, '').slice(0, 6);
            if (code !== target.value) target.value = code;
            portfolio.assets[assetIndex].code = code;
            const nameEl = target.parentElement.querySelector('.asset-name');
            if (nameEl) nameEl.textContent = state.names[itemKey(portfolio.assets[assetIndex].market, code)] || '';
        } else if (field === 'weight' && assetIndex !== null) {
            portfolio.assets[assetIndex].weight = target.value === '' ? 0 : Number(target.value);
            const amountEl = target.parentElement.querySelector('[data-role="asset-amount"]');
            if (amountEl) amountEl.textContent = weightAmountText(portfolio.assets[assetIndex].weight);
            updateWeightTotal(target.closest('.portfolio-card'), portfolio);
        } else {
            return;
        }
        onChange(portfolio, { structural: false });
    });

    root.addEventListener('change', event => {
        const target = event.target;
        const { portfolio, assetIndex } = locate(target, getPortfolio);
        if (!portfolio) return;
        if (target.dataset.field === 'rebalance' && REBALANCE_MODES.includes(target.value)) {
            portfolio.rebalance = target.value;
            // Re-render to show or hide the band fields.
            onChange(portfolio, { structural: true });
        } else if (target.dataset.field === 'band-absolute' || target.dataset.field === 'band-relative') {
            // Committed on change (blur/enter), not per keystroke, so typing "1" on the way to "10" is not
            // clamped. Input is clamped to the limits; an empty or unreadable value keeps the previous one.
            const key = target.dataset.field === 'band-absolute' ? 'absolute' : 'relative';
            const [min, max] = BAND_LIMITS[key];
            const value = target.value === '' ? NaN : Number(target.value);
            const current = normalizeBand(portfolio.band);
            portfolio.band = { ...current, [key]: Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : current[key] };
            onChange(portfolio, { structural: true });
        } else if (target.dataset.field === 'market' && assetIndex !== null) {
            portfolio.assets[assetIndex].market = target.value === 'Fund' ? 'Fund' : 'CN';
            onChange(portfolio, { structural: true });
        }
    });

    root.addEventListener('click', event => {
        const button = event.target.closest('[data-action]');
        if (!button || !root.contains(button) || button.disabled) return;
        const action = button.dataset.action;
        if (action === 'add-portfolio') {
            onPortfolioAction('add', null);
            return;
        }
        const { portfolio, assetIndex } = locate(button, getPortfolio);
        if (!portfolio) return;
        const portfolioActions = {
            'duplicate-portfolio': 'duplicate',
            'remove-portfolio': 'remove',
            'save-portfolio': 'save',
            'link-portfolio': 'link'
        };
        if (portfolioActions[action]) {
            onPortfolioAction(portfolioActions[action], portfolio);
            return;
        }

        if (action === 'toggle-collapse') {
            portfolio.collapsed = !portfolio.collapsed;
        } else if (action === 'add-asset' && portfolio.assets.length < MAX_ASSETS) {
            portfolio.assets.push({ market: 'Fund', code: '', weight: 0 });
        } else if (action === 'remove-asset' && assetIndex !== null) {
            portfolio.assets.splice(assetIndex, 1);
        } else if (action === 'equal-weight' && portfolio.assets.length > 0) {
            applyEqualWeight(portfolio);
        } else {
            return;
        }
        onChange(portfolio, { structural: true });
    });
}

// Splits 100% into equal shares at 0.01 precision; the remainder goes to the first rows.
export function applyEqualWeight(portfolio) {
    const count = portfolio.assets.length;
    const base = Math.floor(10000 / count);
    let remainder = 10000 - base * count;
    portfolio.assets.forEach(asset => {
        const extra = remainder > 0 ? 1 : 0;
        remainder -= extra;
        asset.weight = (base + extra) / 100;
    });
}

function updateWeightTotal(card, portfolio) {
    const el = card?.querySelector('[data-role="weight-total"]');
    if (!el) return;
    const total = weightTotal(portfolio);
    const ok = total <= 100 + 0.01;
    el.textContent = t(state.lang, 'weightTotal', { total });
    el.classList.toggle('ok', ok);
    el.classList.toggle('bad', !ok);
    const cashEl = card.querySelector('[data-role="cash-weight"]');
    if (cashEl) cashEl.textContent = `${cashWeight(portfolio)}%`;
    const cashAmountEl = card.querySelector('[data-role="cash-amount"]');
    if (cashAmountEl) cashAmountEl.textContent = weightAmountText(cashWeight(portfolio));
}

function locate(element, getPortfolio) {
    const card = element.closest('[data-portfolio-id]');
    const portfolio = card ? getPortfolio(card.dataset.portfolioId) : null;
    const row = element.closest('[data-asset-index]');
    const assetIndex = row ? Number(row.dataset.assetIndex) : null;
    return { portfolio, assetIndex };
}
