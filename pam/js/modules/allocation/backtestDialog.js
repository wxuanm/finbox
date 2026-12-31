import { t } from '../../config/i18n.js';
import { escapeHtml, formatWeight } from '../../utils/formatter.js';
import { BACKTEST_MAX_ASSETS, BACKTEST_PATH, UNSUPPORTED_MODES, buildBacktestHash, buildBacktestPortfolios } from './backtestLink.js';

// The preview dialog for "回测": shows what each portfolio will hold and what was left out, then opens
// the backtest in a new tab through a plain link (no popup blocker, middle-click works).
// `getView()` returns `{ metrics, plan, scopeLabel, dimensionLabel, labelOf, cashKey }` for the current view.
let getView = () => null;
// The unsupported-holdings choice is a scratch setting: kept across opens, never persisted.
let mode = 'drop';

export function bindBacktestDialog(viewProvider) {
    getView = viewProvider;
    document.getElementById('allocationBacktestForm')?.addEventListener('change', event => {
        if (event.target.name !== 'allocationBacktestMode') return;
        mode = UNSUPPORTED_MODES.includes(event.target.value) ? event.target.value : 'drop';
        renderBacktestDialog();
    });
    document.getElementById('allocationBacktestForm')?.addEventListener('submit', event => event.preventDefault());
    document.getElementById('allocationBacktestOpenBtn')?.addEventListener('click', event => {
        if (event.currentTarget.getAttribute('aria-disabled') === 'true') {
            event.preventDefault();
            return;
        }
        // Let the link open the tab, then close the dialog.
        setTimeout(() => closeBacktestDialog(), 0);
    });
    document.querySelectorAll('[data-allocation-backtest-close]').forEach(button => {
        button.addEventListener('click', closeBacktestDialog);
    });
}

export function openBacktestDialog() {
    const dialog = document.getElementById('allocationBacktestDialog');
    if (!dialog) return;
    renderBacktestDialog();
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    else if (!dialog.open) dialog.setAttribute('open', '');
}

// Re-renders an open dialog (language switch, sync) and leaves a closed one alone.
export function refreshBacktestDialog() {
    if (document.getElementById('allocationBacktestDialog')?.open) renderBacktestDialog();
}

function closeBacktestDialog() {
    const dialog = document.getElementById('allocationBacktestDialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
}

function renderBacktestDialog() {
    const preview = document.getElementById('allocationBacktestPreview');
    const link = document.getElementById('allocationBacktestOpenBtn');
    const desc = document.getElementById('allocationBacktestDesc');
    if (!preview || !link) return;
    document.querySelectorAll('input[name="allocationBacktestMode"]').forEach(input => {
        input.checked = input.value === mode;
    });

    const view = getView();
    const result = view && view.metrics.totalValue > 0
        ? buildBacktestPortfolios({ classes: view.metrics.classes, targets: view.plan.targets, mode, cashKey: view.cashKey })
        : null;
    if (desc) {
        desc.textContent = view ? t('allocationBacktestDesc', { scope: view.scopeLabel, dimension: view.dimensionLabel }) : '';
    }

    const portfolios = [];
    if (result?.current) {
        portfolios.push({ name: t('allocationBacktestCurrentName'), rebalance: 'none', mix: result.current, note: t('allocationBacktestCurrentNote') });
    }
    if (result?.target) {
        // Rebalanced on the same drift band this page uses for its under/over alerts.
        const band = view.plan.band;
        portfolios.push({
            name: t('allocationBacktestTargetName'),
            rebalance: 'threshold',
            band,
            mix: result.target,
            note: t('allocationBacktestTargetNote', { absolute: band.absolute, relative: band.relative })
        });
    }

    if (portfolios.length === 0) {
        preview.innerHTML = `<p class="alloc-backtest-empty">${t('allocationBacktestNothing')}</p>`;
        setLinkEnabled(link, '');
        return;
    }

    const warnings = [];
    if (result.excluded.length > 0) {
        const names = result.excluded.slice(0, 6).map(item => `${escapeHtml(item.name)} <small>${formatWeight(item.weight)}</small>`).join('、');
        const more = result.excluded.length > 6 ? t('allocationBacktestMore', { count: result.excluded.length - 6 }) : '';
        warnings.push(`${t(mode === 'cash' ? 'allocationBacktestExcludedCash' : 'allocationBacktestExcludedDrop', { count: result.excluded.length })}${names}${more}`);
    }
    if (result.unfundedKeys.length > 0) {
        const labels = result.unfundedKeys.map(key => escapeHtml(view.labelOf(key))).join('、');
        warnings.push(t(mode === 'cash' ? 'allocationBacktestUnfundedCash' : 'allocationBacktestUnfundedDrop', { classes: labels }));
    }
    const truncated = portfolios.find(item => item.mix.truncatedCount > 0);
    if (truncated) warnings.push(t('allocationBacktestTruncated', { max: BACKTEST_MAX_ASSETS, count: truncated.mix.truncatedCount }));
    if (!result.hasTargets) warnings.push(t('allocationBacktestNoTargets'));
    if (view.metrics.staleShare > 0) warnings.push(t('allocationBacktestStale', { share: formatWeight(view.metrics.staleShare) }));

    preview.innerHTML = `
        ${warnings.length > 0 ? `<ul class="alloc-backtest-warnings">${warnings.map(text => `<li>${text}</li>`).join('')}</ul>` : ''}
        ${portfolios.map(renderPortfolio).join('')}
    `;
    const hash = buildBacktestHash(portfolios.map(({ name, rebalance, band, mix }) => ({ name, rebalance, band, assets: mix.assets })));
    setLinkEnabled(link, `${BACKTEST_PATH}${hash}`);
}

function renderPortfolio({ name, mix, note }) {
    const rows = mix.assets.map(asset => `
        <tr>
            <td class="alloc-backtest-asset">${escapeHtml(asset.name || asset.code)}<small class="alloc-muted">${escapeHtml(asset.code)}</small></td>
            <td class="number-cell">${formatWeight(asset.weight)}</td>
        </tr>
    `).join('');
    const cashRow = mix.cashWeight > 0
        ? `<tr><td class="alloc-muted">${t('allocationBacktestCash')}</td><td class="number-cell">${formatWeight(mix.cashWeight)}</td></tr>`
        : '';
    return `
        <details class="alloc-backtest-portfolio">
            <summary>
                <span class="alloc-backtest-name"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(note)}</small></span>
                <span class="alloc-backtest-meta">
                    <span>${t('allocationBacktestAssetCount', { count: mix.assets.length })}</span>
                    <span class="${mix.coverage < 99.995 ? 'warning' : ''}">${t('allocationBacktestCoverage', { share: formatWeight(mix.coverage) })}</span>
                </span>
            </summary>
            <div class="alloc-table-wrap">
                <table class="alloc-table">
                    <thead><tr>
                        <th scope="col">${t('name')}</th>
                        <th scope="col" class="number-cell">${t('allocationBacktestWeight')}</th>
                    </tr></thead>
                    <tbody>${rows}${cashRow}</tbody>
                </table>
            </div>
        </details>
    `;
}

function setLinkEnabled(link, href) {
    if (href) {
        link.setAttribute('href', href);
        link.removeAttribute('aria-disabled');
        link.removeAttribute('tabindex');
    } else {
        link.removeAttribute('href');
        link.setAttribute('aria-disabled', 'true');
        link.setAttribute('tabindex', '-1');
    }
}
