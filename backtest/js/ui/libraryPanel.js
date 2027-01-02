// Saved-portfolio list under the config panel. Rendering plus delegated events; the entries
// themselves live in `state.library` and are changed only through the callbacks.
import { state, toDateKey } from '../config/state.js';
import { t } from '../config/i18n.js';
import { MAX_LIBRARY_ENTRIES } from '../config/library.js';
import { itemKey } from '../api/historyApi.js';
import { escapeHtml } from '../utils/formatter.js';
import { cashWeight, rebalanceLabel } from './portfolioEditor.js';

let renamingId = null;

export function entryDisplayName(entry, lang) {
    return entry.portfolio.name || t(lang, 'unnamedPortfolio');
}

export function renderLibrary(container) {
    const lang = state.lang;
    const entries = state.library;
    container.querySelector('[data-role="library-count"]').textContent = t(lang, 'libraryCount', { count: entries.length, max: MAX_LIBRARY_ENTRIES });
    const list = container.querySelector('[data-role="library-list"]');
    if (entries.length === 0) {
        list.innerHTML = `<li class="library-empty">${escapeHtml(t(lang, 'libraryEmpty'))}</li>`;
        return;
    }
    list.innerHTML = entries.map(entry => renderEntry(entry, lang)).join('');
    if (renamingId) {
        const input = list.querySelector('[data-field="library-name"]');
        if (input) {
            input.focus();
            input.select();
        } else {
            renamingId = null;
        }
    }
}

function renderEntry(entry, lang) {
    const { portfolio } = entry;
    const name = entryDisplayName(entry, lang);
    const assets = portfolio.assets
        .map(asset => {
            const key = itemKey(asset.market, asset.code);
            const assetName = state.names[key] || entry.names[key] || '';
            return `${asset.code}${assetName ? ` ${assetName}` : ''} ${asset.weight}%`;
        })
        .join(t(lang, 'listSeparator'));
    const meta = [
        t(lang, 'summaryAssets', { count: portfolio.assets.length }),
        rebalanceLabel(portfolio.rebalance, portfolio.band, lang),
        t(lang, 'summaryCash', { cash: cashWeight(portfolio) }),
        entry.savedAt ? toDateKey(new Date(entry.savedAt)) : ''
    ].filter(Boolean).join(' · ');
    const renaming = renamingId === entry.id;
    const title = renaming
        ? `<input type="text" maxlength="40" data-field="library-name" value="${escapeHtml(portfolio.name)}" aria-label="${escapeHtml(t(lang, 'portfolioName'))}">`
        : `<strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong>`;
    const action = (key, label, extra = '') => `<button type="button" class="text-btn ${extra}" data-library-action="${key}">${escapeHtml(t(lang, label))}</button>`;
    return `
        <li class="library-item" data-entry-id="${escapeHtml(entry.id)}">
            <div class="library-item-main">
                ${title}
                <span class="library-meta">${escapeHtml(meta)}</span>
                <span class="library-assets" title="${escapeHtml(assets)}">${escapeHtml(assets)}</span>
            </div>
            <div class="library-actions">
                ${action('load', 'libraryLoad', 'strong')}
                ${action('link', 'libraryLink')}
                ${action('rename', 'libraryRename')}
                ${action('delete', 'libraryDelete', 'danger')}
            </div>
        </li>`;
}

/**
 * @param {HTMLElement} container
 * @param {{ onLoad(entry), onLink(entry), onRename(entry, name), onDelete(entry) }} handlers
 */
export function bindLibrary(container, handlers) {
    const findEntry = element => {
        const id = element.closest('[data-entry-id]')?.dataset.entryId;
        return state.library.find(entry => entry.id === id) || null;
    };

    container.addEventListener('click', event => {
        const button = event.target.closest('[data-library-action]');
        if (!button || !container.contains(button)) return;
        const entry = findEntry(button);
        if (!entry) return;
        const action = button.dataset.libraryAction;
        if (action === 'load') handlers.onLoad(entry);
        else if (action === 'link') handlers.onLink(entry);
        else if (action === 'delete') handlers.onDelete(entry);
        else if (action === 'rename') {
            renamingId = entry.id;
            renderLibrary(container);
        }
    });

    const finishRename = (input, commit) => {
        const entry = findEntry(input);
        renamingId = null;
        if (entry && commit) handlers.onRename(entry, input.value);
        else renderLibrary(container);
    };
    container.addEventListener('keydown', event => {
        if (event.target.dataset?.field !== 'library-name') return;
        if (event.key === 'Enter') {
            event.preventDefault();
            finishRename(event.target, true);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            finishRename(event.target, false);
        }
    });
    // Blur commits, but only while the input is still the one being renamed (Enter/Escape re-render first).
    container.addEventListener('focusout', event => {
        if (event.target.dataset?.field !== 'library-name' || !renamingId) return;
        finishRename(event.target, true);
    });
}
