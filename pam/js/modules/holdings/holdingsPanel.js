import { state } from '../../config/state.js';
import { t } from '../../config/i18n.js';
import { currentLocale, escapeHtml, formatCurrency, formatPercent, formatPrice, formatWeight, signedClass, todayKey } from '../../utils/formatter.js';
import { ASSET_CLASSES, MARKETS, getAssetClassLabel, getMarketLabel, getPriceDate, getPriceStatusParts, isStalePrice } from './holdingsMetrics.js';
import { disposeHoldingChart, getHoldingChartContainer, setHoldingChartClickHandler, trackHoldingChartLayout } from './holdingsChartShared.js';
import { renderHoldingAllocation } from './holdingsAllocation.js';
import { renderHoldingContribution } from './holdingsContribution.js';

// Labels name the question each view answers rather than the chart type.
export const HOLDING_VIEWS = [
    ['table', 'holdingViewTable'],
    ['allocation', 'holdingViewAllocation'],
    ['contribution', 'holdingViewContribution']
];

// Expanded mobile holding rows survive re-renders (privacy toggle, quote refresh) but not a reload.
const expandedHoldings = new Set();

const CHART_RENDERERS = {
    allocation: renderHoldingAllocation,
    contribution: renderHoldingContribution
};

export function renderHoldingsPanel(metrics) {
    renderHoldingFilters();
    renderHoldingForm();
    renderHoldingContext(metrics);
    renderHoldingSummary(metrics);
    renderHoldingViews(metrics.rows);
}

// Filtered totals shared by every view, shown in the panel header so they don't depend on the open view.
// Two copies: the head one (desktop) and the mobile one (phones, under the 持仓明细 title). CSS decides which is
// shown, so only the head copy's hidden flag is toggled here; both copies get the same markup.
const SUMMARY_IDS = ['holdingSummary', 'holdingSummaryMobile'];

function renderHoldingSummary(metrics) {
    const { totalMarketValue, totalPnl, totalPnlPct, count } = metrics.summary;
    const hasRows = state.accounts.length > 0 && count > 0;
    const html = hasRows ? summaryMarkup(totalMarketValue, totalPnl, totalPnlPct) : '';
    for (const id of SUMMARY_IDS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (id === 'holdingSummary') el.classList.toggle('hidden', !hasRows);
        el.innerHTML = html;
    }
}

function summaryMarkup(totalMarketValue, totalPnl, totalPnlPct) {
    return `
        <div>
            <dt>${t('totalMarketValue')}</dt>
            <dd>${formatCurrency(totalMarketValue, state.amountsHidden)}</dd>
        </div>
        <div>
            <dt>${t('holdingPnl')}</dt>
            <dd class="${signedClass(totalPnl)}">${formatSignedCurrency(totalPnl)}</dd>
        </div>
        <div title="${escapeHtml(t('holdingUnrealizedReturnHint'))}">
            <dt>${t('holdingUnrealizedReturn')}</dt>
            <dd class="${signedClass(totalPnlPct)}">${formatPercent(totalPnlPct)}</dd>
        </div>
    `;
}

function formatSignedCurrency(value) {
    const num = Number(value);
    if (state.amountsHidden || !Number.isFinite(num)) return formatCurrency(num, state.amountsHidden);
    return `${num > 0 ? '+' : ''}${formatCurrency(num)}`;
}

function renderHoldingViews(rows) {
    const switchEl = document.getElementById('holdingViewSwitch');
    const tableEl = document.getElementById('holdingTable');
    const chartEl = getHoldingChartContainer();
    // Empty states always render through the table so charts only show real positions.
    const hasRows = state.accounts.length > 0 && rows.length > 0;
    const renderChart = hasRows ? CHART_RENDERERS[state.holdingView] : null;

    if (switchEl) {
        switchEl.classList.toggle('hidden', !hasRows);
        switchEl.innerHTML = HOLDING_VIEWS.map(([key, label]) => `
            <button class="period-chip${state.holdingView === key ? ' active' : ''}" type="button" data-holding-view="${key}" aria-pressed="${state.holdingView === key}">${t(label)}</button>
        `).join('');
    }
    tableEl?.classList.toggle('hidden', Boolean(renderChart));
    chartEl?.classList.toggle('hidden', !renderChart);
    chartEl?.setAttribute('data-holding-chart', renderChart ? state.holdingView : '');

    if (renderChart && chartEl) {
        renderChart(chartEl, rows);
        trackHoldingChartLayout(() => renderChart(chartEl, rows));
    } else {
        disposeHoldingChart();
        trackHoldingChartLayout(null);
        renderHoldingTable(rows);
    }
}

export function bindHoldingsPanel({ onFilter, onAdd, onSubmit, onCancelEdit, onEdit, onDelete, onSort, onRefreshQuotes, onGenerateSnapshots, onViewChange }) {
    document.getElementById('holdingViewSwitch')?.addEventListener('click', event => {
        const button = event.target.closest('[data-holding-view]');
        if (button) onViewChange(button.dataset.holdingView);
    });
    setHoldingChartClickHandler(onEdit);
    document.getElementById('holdingFilterAssetClass')?.addEventListener('change', event => onFilter('assetClass', event.target.value));
    document.getElementById('holdingFilterMarket')?.addEventListener('change', event => onFilter('market', event.target.value));
    document.getElementById('holdingAssetClassSelect')?.addEventListener('change', updateCashMode);
    document.getElementById('holdingCurrentPriceInput')?.addEventListener('input', syncCashAmountFields);
    document.getElementById('holdingForm')?.addEventListener('submit', event => {
        event.preventDefault();
        onSubmit(readHoldingForm());
    });
    document.getElementById('cancelHoldingEditBtn')?.addEventListener('click', onCancelEdit);
    document.getElementById('addHoldingBtn')?.addEventListener('click', () => onAdd());
    document.getElementById('refreshQuotesBtn')?.addEventListener('click', onRefreshQuotes);
    document.getElementById('generateSnapshotsBtn')?.addEventListener('click', onGenerateSnapshots);
    document.getElementById('holdingTable')?.addEventListener('click', event => {
        const sortHeader = event.target.closest('[data-holding-sort]');
        if (sortHeader) {
            onSort(sortHeader.dataset.holdingSort);
            return;
        }

        const toggle = event.target.closest('[data-holding-toggle]');
        if (toggle) {
            const id = toggle.dataset.holdingToggle;
            const isOpen = !expandedHoldings.has(id);
            if (isOpen) expandedHoldings.add(id);
            else expandedHoldings.delete(id);
            toggle.closest('.holding-row')?.classList.toggle('expanded', isOpen);
            toggle.setAttribute('aria-expanded', String(isOpen));
            document.getElementById(`holdingDetails-${id}`)?.toggleAttribute('hidden', !isOpen);
            return;
        }

        const action = event.target.closest('[data-holding-action]');
        if (!action) return;
        if (action.dataset.holdingAction === 'edit') onEdit(action.dataset.holdingId);
        if (action.dataset.holdingAction === 'delete') onDelete(action.dataset.holdingId);
    });
}

export function resetHoldingForm() {
    state.editingHoldingId = '';
    const form = document.getElementById('holdingForm');
    if (form) form.reset();
    const date = document.getElementById('holdingAsOfDateInput');
    if (date) date.value = todayKey();
    updateCashMode();
}

export function showHoldingMessage(message, isError = false) {
    const el = document.getElementById('holdingMessage');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', Boolean(isError));
}

function renderHoldingFilters() {
    const assetSelect = document.getElementById('holdingFilterAssetClass');
    const marketSelect = document.getElementById('holdingFilterMarket');
    if (assetSelect) {
        assetSelect.innerHTML = `<option value="all">${t('allAssetClasses')}</option>` + ASSET_CLASSES.map(([key, label]) => `<option value="${key}">${t(label)}</option>`).join('');
        assetSelect.value = state.holdingFilters.assetClass;
    }
    if (marketSelect) {
        marketSelect.innerHTML = `<option value="all">${t('allMarkets')}</option>` + MARKETS.map(([key, label]) => `<option value="${key}">${t(label)}</option>`).join('');
        marketSelect.value = state.holdingFilters.market;
    }
}

function renderHoldingContext(metrics) {
    const context = document.getElementById('holdingContext');
    const accountBadge = document.getElementById('holdingAccountBadge');
    if (!context) return;

    const rows = metrics.rows;
    const account = state.accounts.find(item => item.id === state.selectedAccountId) || state.accounts[0];
    const staleCount = rows.filter(row => isStalePrice(row)).length;
    const manualCount = rows.filter(row => row.priceSource !== 'quote').length;
    if (accountBadge) accountBadge.textContent = account?.name || t('notSelectedAccount');
    const parts = [t('filterHoldingCount', { count: rows.length })];
    if (staleCount > 0) parts.push(t('staleValuationCount', { count: staleCount }));
    else if (manualCount > 0) parts.push(t('manualValuationCount', { count: manualCount }));
    else if (rows.length > 0) parts.push(t('quoteHealthy'));
    context.textContent = `${parts.join(' · ')}。`;
    context.classList.toggle('holding-context-warning', staleCount > 0);
}

function renderHoldingForm() {
    const accountSelect = document.getElementById('holdingAccountSelect');
    const assetSelect = document.getElementById('holdingAssetClassSelect');
    const marketSelect = document.getElementById('holdingMarketSelect');
    const submitBtn = document.getElementById('holdingSubmitBtn');
    const cancelBtn = document.getElementById('cancelHoldingEditBtn');
    if (!accountSelect || !assetSelect || !marketSelect || !submitBtn || !cancelBtn) return;

    const account = state.accounts.find(item => item.id === state.selectedAccountId) || state.accounts[0];
    accountSelect.innerHTML = account
        ? `<option value="${account.id}">${escapeHtml(account.name)}</option>`
        : `<option value="">${t('pleaseAddAccountFirst')}</option>`;
    accountSelect.value = account?.id || '';
    accountSelect.disabled = true;
    submitBtn.disabled = !account;
    assetSelect.innerHTML = ASSET_CLASSES.map(([key, label]) => `<option value="${key}">${t(label)}</option>`).join('');

    const editing = state.holdings.find(holding => holding.id === state.editingHoldingId);
    const dialogTitle = document.getElementById('holdingDialogTitle');
    if (dialogTitle) dialogTitle.textContent = editing ? t('editHolding') : t('addHolding');
    submitBtn.textContent = editing ? t('updateHolding') : t('addHolding');
    cancelBtn.classList.toggle('hidden', !editing);
    cancelBtn.textContent = t('cancelEdit');
    document.getElementById('holdingAsOfDateInput').value ||= todayKey();

    if (!editing) {
        updateCashMode();
        return;
    }
    assetSelect.value = editing.assetClass || 'stock';
    updateCashMode(editing.market);
    document.getElementById('holdingNameInput').value = editing.name || '';
    document.getElementById('holdingSymbolInput').value = editing.symbol || '';
    document.getElementById('holdingQuantityInput').value = editing.quantity;
    document.getElementById('holdingCostPriceInput').value = editing.costPrice;
    document.getElementById('holdingCurrentPriceInput').value = editing.currentPrice;
    document.getElementById('holdingAsOfDateInput').value = editing.asOfDate || todayKey();
    document.getElementById('holdingStopPriceInput').value = Number(editing.stopPrice) > 0 ? editing.stopPrice : '';
    document.getElementById('holdingNoteInput').value = editing.note || '';
}

function renderHoldingTable(rows) {
    const wrap = document.getElementById('holdingTable');
    if (!wrap) return;
    if (state.accounts.length === 0) {
        wrap.innerHTML = `<div class="empty-state">${t('addAccountFirstInManagement')}</div>`;
        return;
    }
    if (rows.length === 0) {
        wrap.innerHTML = `<div class="empty-state">${t('noHoldingsCurrentAccount')}</div>`;
        return;
    }

    const columns = [
        ['name', t('name')],
        ['marketValue', `${t('marketValue')} / ${t('quantity')}`],
        ['currentPrice', t('latestPrice')],
        ['unrealizedPnl', t('holdingPnl')],
        ['weight', t('weight')],
        ['priceUpdatedAt', t('priceTime')]
    ];
    const sortedRows = [...rows].sort(compareHoldings);
    wrap.innerHTML = `
        <table class="holding-table">
            <thead><tr>${columns.map(([key, label]) => `<th class="${key === 'name' || key === 'assetClass' ? '' : 'number-cell'}" data-holding-sort="${key}"><button type="button">${label}${sortIcon(key)}</button></th>`).join('')}<th>${t('actions')}</th></tr></thead>
            <tbody>${sortedRows.map(renderHoldingRow).join('')}</tbody>
        </table>
        <ul class="holding-list">${sortedRows.map(renderHoldingListRow).join('')}</ul>
    `;
}

function renderHoldingRow(row) {
    const priceStatus = getPriceStatusParts(row);
    return `
        <tr>
            <td>
                <div class="holding-asset-cell">
                    <span class="holding-asset-mark">${escapeHtml(getAssetClassLabel(row.assetClass).slice(0, 1) || 'A')}</span>
                    <div>
                        <strong>${escapeHtml(row.name)}</strong>
                        <small>${formatHoldingMeta(row)}</small>
                    </div>
                </div>
            </td>
            <td class="number-cell"><span class="holding-value-stack"><span class="holding-value-main">${formatCurrency(row.marketValue, state.amountsHidden)}</span><small>${formatQuantity(row.quantity)}</small></span></td>
            <td class="number-cell"><span class="price-pair"><span>${formatPrice(row.costPrice, row.assetClass)}</span><small>${formatPrice(row.currentPrice, row.assetClass)}</small></span></td>
            <td class="number-cell ${signedClass(row.unrealizedPnl)}"><span class="price-pair pnl-pair"><span>${formatCurrency(row.unrealizedPnl, state.amountsHidden)}</span><small>${formatPercent(row.unrealizedPnlPct)}</small></span></td>
            <td class="number-cell"><span class="holding-weight"><span style="--weight:${formatWeightBar(row.weight)}"></span><strong>${formatWeight(row.weight)}</strong></span></td>
            <td class="number-cell"><span class="valuation-status status-pair${isStalePrice(row) ? ' stale' : ''}"><span>${priceStatus.label}</span><small>${priceStatus.date}</small></span></td>
            <td><div class="row-actions"><button class="mini-btn icon-btn" type="button" data-holding-action="edit" data-holding-id="${row.id}" aria-label="${escapeHtml(t('edit'))}" title="${escapeHtml(t('edit'))}">${editIcon()}</button><button class="mini-btn icon-btn" type="button" data-holding-action="delete" data-holding-id="${row.id}" aria-label="${escapeHtml(t('delete'))}" title="${escapeHtml(t('delete'))}">${deleteIcon()}</button></div></td>
        </tr>
    `;
}

// Phones get two-line divided rows like the allocation class list: name and market value, then class,
// code, and weight beside P/L; the weight bar underlines the row. Market, prices, valuation date, and
// actions sit behind a tap.
function renderHoldingListRow(row) {
    const priceStatus = getPriceStatusParts(row);
    const isOpen = expandedHoldings.has(row.id);
    const stale = isStalePrice(row);
    const detailsId = `holdingDetails-${row.id}`;
    const detail = (label, value, className = '') => `<div><dt>${label}</dt><dd class="${className}">${value}</dd></div>`;
    const meta = [getAssetClassLabel(row.assetClass), row.symbol, formatWeight(row.weight)].filter(Boolean).map(escapeHtml).join(' · ');
    return `
        <li class="holding-row${isOpen ? ' expanded' : ''}" style="--weight:${formatWeightBar(row.weight)}">
            <button class="holding-row-toggle" type="button" data-holding-toggle="${row.id}" aria-expanded="${isOpen}" aria-controls="${detailsId}">
                <span class="holding-row-name">
                    <strong>${stale ? `<span class="holding-row-stale" title="${escapeHtml(t('stale'))}">⚠</span> ` : ''}${escapeHtml(row.name)}</strong>
                    <small>${meta}</small>
                </span>
                <span class="holding-row-figures">
                    <strong>${formatCurrency(row.marketValue, state.amountsHidden)}</strong>
                    <small class="${signedClass(row.unrealizedPnl)}">${formatSignedCurrency(row.unrealizedPnl)} · ${formatPercent(row.unrealizedPnlPct)}</small>
                </span>
                <svg class="holding-row-chevron" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
            <div id="${detailsId}" class="holding-row-details"${isOpen ? '' : ' hidden'}>
                <dl>
                    ${detail(t('quantity'), formatQuantity(row.quantity))}
                    ${detail(t('market'), escapeHtml(getMarketLabel(row.market) || '-'))}
                    ${detail(t('costPrice'), formatPrice(row.costPrice, row.assetClass))}
                    ${detail(t('currentPrice'), formatPrice(row.currentPrice, row.assetClass))}
                    ${detail(t('priceTime'), `${priceStatus.label} · ${priceStatus.date}`, `valuation-status${stale ? ' stale' : ''}`)}
                </dl>
                <div class="holding-row-actions">
                    <button class="ghost-btn" type="button" data-holding-action="edit" data-holding-id="${row.id}">${editIcon()}<span>${t('edit')}</span></button>
                    <button class="ghost-btn" type="button" data-holding-action="delete" data-holding-id="${row.id}">${deleteIcon()}<span>${t('delete')}</span></button>
                </div>
            </div>
        </li>
    `;
}

function formatHoldingMeta(row) {
    const labels = [getAssetClassLabel(row.assetClass), row.symbol || '-', getMarketLabel(row.market)];
    return labels.filter((label, index) => label && labels.indexOf(label) === index).map(escapeHtml).join(' · ');
}

function formatQuantity(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '-';
    return new Intl.NumberFormat(currentLocale(), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(num);
}

function formatWeightBar(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '0%';
    return `${Math.max(0, Math.min(100, num))}%`;
}

export function readHoldingForm() {
    const assetClass = document.getElementById('holdingAssetClassSelect').value;
    const currentPrice = Number(document.getElementById('holdingCurrentPriceInput').value);
    const isCash = assetClass === 'cash';

    return {
        accountId: state.selectedAccountId,
        name: document.getElementById('holdingNameInput').value.trim() || (isCash ? t('assetCash') : ''),
        symbol: isCash ? '' : document.getElementById('holdingSymbolInput').value.trim(),
        assetClass,
        market: isCash ? 'Cash' : document.getElementById('holdingMarketSelect').value,
        quantity: isCash ? 1 : Number(document.getElementById('holdingQuantityInput').value),
        costPrice: isCash ? currentPrice : Number(document.getElementById('holdingCostPriceInput').value),
        currentPrice,
        asOfDate: document.getElementById('holdingAsOfDateInput').value || todayKey(),
        // Empty means no stop; validation rejects anything else that is not a positive number.
        stopPrice: isCash ? null : readOptionalNumber(document.getElementById('holdingStopPriceInput').value),
        note: document.getElementById('holdingNoteInput').value.trim()
    };
}

function readOptionalNumber(value) {
    const text = String(value ?? '').trim();
    return text === '' ? null : Number(text);
}

function updateCashMode(preferredMarket = '') {
    const form = document.getElementById('holdingForm');
    const assetSelect = document.getElementById('holdingAssetClassSelect');
    const marketSelect = document.getElementById('holdingMarketSelect');
    const symbolInput = document.getElementById('holdingSymbolInput');
    const quantityInput = document.getElementById('holdingQuantityInput');
    const costInput = document.getElementById('holdingCostPriceInput');
    const currentInput = document.getElementById('holdingCurrentPriceInput');
    const nameInput = document.getElementById('holdingNameInput');
    const stopInput = document.getElementById('holdingStopPriceInput');
    const currentPriceLabel = document.getElementById('holdingCurrentPriceLabel');
    if (!form || !assetSelect || !marketSelect || !symbolInput || !quantityInput || !costInput || !currentInput || !nameInput || !currentPriceLabel) return;

    const isCash = assetSelect.value === 'cash';
    const supportedMarkets = getMarketsForAssetClass(assetSelect.value);
    marketSelect.innerHTML = supportedMarkets.map(([key, label]) => `<option value="${key}">${t(label)}</option>`).join('');
    marketSelect.value = supportedMarkets.some(([key]) => key === preferredMarket)
        ? preferredMarket
        : supportedMarkets[0][0];
    form.classList.toggle('cash-mode', isCash);
    if (!isCash) {
        currentPriceLabel.textContent = t('currentPrice');
        nameInput.placeholder = t('holdingNameShortPlaceholder');
        currentInput.placeholder = '';
        marketSelect.disabled = false;
        symbolInput.disabled = false;
        quantityInput.readOnly = false;
        costInput.readOnly = false;
        return;
    }

    marketSelect.value = 'Cash';
    if (stopInput) stopInput.value = '';
    currentPriceLabel.textContent = t('cashBalance');
    nameInput.placeholder = t('assetCash');
    currentInput.placeholder = t('cashPlaceholder');
    if (!nameInput.value) nameInput.value = t('assetCash');
    marketSelect.disabled = true;
    symbolInput.value = '';
    symbolInput.disabled = true;
    quantityInput.value = '1';
    quantityInput.readOnly = true;
    costInput.value = currentInput.value || costInput.value || '0';
    costInput.readOnly = true;
    syncCashAmountFields();
}

function getMarketsForAssetClass(assetClass) {
    const marketKeys = {
        stock: ['CN', 'Other'],
        fund: ['Fund', 'Other'],
        bond: ['Other'],
        cash: ['Cash'],
        other: ['Other']
    }[assetClass] || ['Other'];
    return MARKETS.filter(([key]) => marketKeys.includes(key));
}

function syncCashAmountFields() {
    const assetSelect = document.getElementById('holdingAssetClassSelect');
    const quantityInput = document.getElementById('holdingQuantityInput');
    const costInput = document.getElementById('holdingCostPriceInput');
    const currentInput = document.getElementById('holdingCurrentPriceInput');
    if (!assetSelect || assetSelect.value !== 'cash' || !quantityInput || !costInput || !currentInput) return;
    quantityInput.value = '1';
    costInput.value = currentInput.value || '0';
}

function compareHoldings(a, b) {
    // Cash always stays at the bottom regardless of sort key/direction.
    const aCash = a.assetClass === 'cash';
    const bCash = b.assetClass === 'cash';
    if (aCash !== bCash) return aCash ? 1 : -1;
    const direction = state.holdingSortOrder || -1;
    const key = state.holdingSortKey || 'marketValue';
    if (key === 'priceUpdatedAt') {
        return getPriceDate(a).localeCompare(getPriceDate(b)) * direction;
    }
    if (['name', 'accountName', 'assetClass'].includes(key)) {
        return String(a[key] || '').localeCompare(String(b[key] || ''), currentLocale(), { numeric: true }) * direction;
    }
    const aValue = Number(a[key]);
    const bValue = Number(b[key]);
    if (!Number.isFinite(aValue) && !Number.isFinite(bValue)) return 0;
    if (!Number.isFinite(aValue)) return 1;
    if (!Number.isFinite(bValue)) return -1;
    return (aValue - bValue) * direction;
}

function editIcon() {
    return '<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4.8L19.1 9.7a2.3 2.3 0 0 0 0-3.2l-1.6-1.6a2.3 2.3 0 0 0-3.2 0L4 15.2V20Z" stroke-linejoin="round"/><path d="m13.5 5.7 4.8 4.8" stroke-linecap="round"/></svg>';
}

function deleteIcon() {
    return '<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14" stroke-linecap="round"/><path d="M10 11v6M14 11v6" stroke-linecap="round"/><path d="M8 7l.6 12.1A2 2 0 0 0 10.6 21h2.8a2 2 0 0 0 2-1.9L16 7" stroke-linejoin="round"/><path d="M9.5 7V5.6A1.6 1.6 0 0 1 11.1 4h1.8a1.6 1.6 0 0 1 1.6 1.6V7" stroke-linejoin="round"/></svg>';
}

function sortIcon(key) {
    if (state.holdingSortKey !== key) return '';
    return state.holdingSortOrder === 1 ? ' ▲' : ' ▼';
}
