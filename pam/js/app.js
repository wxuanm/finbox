import { state } from './config/state.js';
import { i18n, t } from './config/i18n.js';
import { applyTheme, toggleTheme } from './core/theme.js';
import { initializeCloudSync, replaceWithLatestCloud, retryCloudSync } from './core/cloudSync.js';
import { loadAccounts, loadPreferences, loadSnapshots, saveAccounts, savePreferences, saveSnapshots } from './modules/accountPerformance/storage.js';
import { buildAccountMetrics, buildAccountSeries, buildPortfolioMetrics } from './modules/accountPerformance/metrics.js';
import { renderAccountList, renderAccountSummary, bindAccountList, scrollAccountCardIntoView } from './modules/accountPerformance/accountList.js';
import { getLaterSnapshotAdjustments, readSnapshotForm, renderSnapshotForm, resetSnapshotForm, shouldAdjustLaterSnapshots, showFormMessage, syncSnapshotAdjustLater } from './modules/accountPerformance/snapshotForm.js';
import { bindPeriodSwitch, renderPerformanceChart, renderPeriodSwitch, resizeChart } from './modules/accountPerformance/performanceChart.js';
import { bindChartFullscreen, renderChartFullscreenButton } from './modules/accountPerformance/chartFullscreen.js';
import { bindAccountComparison, renderAccountComparison, renderReturnsSummary } from './modules/accountPerformance/metricsPanel.js';
import { bindSnapshotTable, bindSnapshotTableAccountSwitch, renderSnapshotTable, resizeSnapshotTable } from './modules/accountPerformance/snapshotTable.js';
import { ACCOUNT_TREND_VIEWS, bindAccountTrend, renderAccountTrend, resizeAccountTrendChart } from './modules/accountPerformance/accountTrend.js';
import { loadHoldings, saveHoldings } from './modules/holdings/storage.js';
import { buildHoldingsMetrics, getAssetClassLabel, isStalePrice } from './modules/holdings/holdingsMetrics.js';
import { HOLDING_VIEWS, bindHoldingsPanel, renderHoldingsPanel, resetHoldingForm, showHoldingMessage } from './modules/holdings/holdingsPanel.js';
import { fetchQuotes } from './modules/holdings/quoteApi.js';
import { SNAPSHOT_DATE_REFERENCE_FUNDS, getAccountHoldingMarketValue, resolveReferenceNavDate, resolveSnapshotPrice } from './modules/holdings/snapshotValuation.js';
import { resizeHoldingChart } from './modules/holdings/holdingsChartShared.js';
import { ALL_SCOPE, ASSET_CLASS_DIMENSION, DIMENSION_LIMITS, OTHER_CATEGORY, assignmentKey, buildAllocationMetrics, buildCategorizer, getDimensionKeys, getPlan, isTargetSumValid, listInstruments, normalizeAllocation, normalizeBand, normalizeDimensions, normalizeTargets, removeAllocationAccount, removeDimension, setPlan, suggestTargets, upsertDimension } from './modules/allocation/allocationMetrics.js';
import { REBALANCE_MODES, bindAllocationPanel, renderAllocationPanel } from './modules/allocation/allocationPanel.js';
import { loadAllocation, saveAllocation } from './modules/allocation/storage.js';
import { bindBacktestDialog, openBacktestDialog, refreshBacktestDialog } from './modules/allocation/backtestDialog.js';
import { DEFAULT_RISK_SETTINGS, buildPositionRisk, buildRiskMetrics, normalizeRiskSettings, normalizeStopPrice } from './modules/risk/riskExposure.js';
import { bindRiskPanel, renderRiskPanel } from './modules/risk/riskPanel.js';
import { escapeHtml, formatCurrency, formatPrice, formatWeight, todayKey } from './utils/formatter.js';

let quoteRefreshInProgress = false;
let snapshotGenerationInProgress = false;
let pendingSnapshotGeneration = null;
let pendingConfirmAction = null;
let pendingConfirmText = '';
let appMessageTimer = null;
let cloudSyncStatus = { code: 'connecting', detail: '', pending: 0 };
let pendingCloudMigration = null;
let workspaceInitialized = false;
let pendingAuthenticatedUser = null;
const PAM_CACHE_KEYS = [
    'pam:v1:accounts',
    'pam:v1:snapshots',
    'pam:v1:holdings',
    'pam:v1:preferences',
    'pam:v1:allocation',
    'pam:v1:cloud-sync'
];
const PAM_CACHE_OWNER_KEY = 'pam:v1:cache-owner';

function applyLanguage() {
    document.documentElement.lang = state.currentLang === 'en' ? 'en' : 'zh-CN';
    const title = document.getElementById('pageTitle');
    if (title) title.textContent = t('title');
    document.title = t('title');
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (key && i18n[state.currentLang]?.[key]) el.innerHTML = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key && i18n[state.currentLang]?.[key]) el.placeholder = t(key);
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        const key = el.getAttribute('data-i18n-title');
        if (!key || !i18n[state.currentLang]?.[key]) return;
        const value = t(key);
        el.title = value;
        if (el.hasAttribute('aria-label')) el.setAttribute('aria-label', value);
    });
    document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
        const key = el.getAttribute('data-i18n-aria-label');
        if (key && i18n[state.currentLang]?.[key]) el.setAttribute('aria-label', t(key));
    });
    const langLabel = t('langSwitch');
    const langBtn = document.getElementById('langBtn');
    const mobileLangMenuText = document.getElementById('mobileLangMenuText');
    if (langBtn) langBtn.textContent = langLabel;
    if (mobileLangMenuText) mobileLangMenuText.textContent = langLabel;
}

function toggleLang() {
    state.currentLang = state.currentLang === 'zh' ? 'en' : 'zh';
    persistPreferences();
    applyLanguage();
    applyTheme(state.theme);
    renderApp();
}

async function init() {
    document.getElementById('pamLoginForm')?.addEventListener('submit', handlePasswordLogin);
    document.getElementById('pamAccessKeyForm')?.addEventListener('submit', handleAccessKeyLogin);
    document.getElementById('pamPasswordSetupForm')?.addEventListener('submit', handlePasswordSetup);
    document.getElementById('pamUseAccessKeyBtn')?.addEventListener('click', () => showAuthMode('access-key'));
    document.getElementById('pamUsePasswordBtn')?.addEventListener('click', () => showAuthMode('password'));
    document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);
    document.getElementById('mobileLogoutBtn')?.addEventListener('click', handleLogout);
    const session = await fetchAuthSession();
    if (!session?.user) {
        showAuthGate(session?.error || '请输入用户名和密码。', Boolean(session?.error));
        return;
    }
    await continueAfterAuthentication(session.user);
}

async function initializeWorkspace(user) {
    prepareLocalCacheForUser(user.id);
    await loadECharts();
    const preferences = loadPreferences();
    state.accounts = loadAccounts();
    state.snapshots = loadSnapshots();
    state.holdings = loadHoldings();
    state.allocation = normalizeAllocation(loadAllocation(), new Set(state.accounts.map(account => account.id)));
    state.theme = preferences.theme || 'light';
    state.selectedPeriod = preferences.selectedPeriod || '3M';
    state.activeView = normalizeActiveView(preferences.activeView);
    state.assetDataAction = normalizeAssetDataAction(preferences.assetDataAction);
    state.assetDataMaintenanceOpen = false;
    state.amountsHidden = Boolean(preferences.amountsHidden);
    state.returnsChartOpen = preferences.returnsChartOpen === true;
    state.desktopFolded = normalizeDesktopFolded(preferences);
    state.accountTrendOpen = preferences.accountTrendOpen !== false;
    state.assetRecordOpen = preferences.assetRecordOpen !== false;
    state.comparisonOpen = preferences.comparisonOpen !== false;
    state.holdingsOpen = preferences.holdingsOpen !== false;
    state.currentLang = normalizeLang(preferences.currentLang);
    state.holdingFilters = preferences.holdingFilters || state.holdingFilters;
    state.holdingSortKey = preferences.holdingSortKey || state.holdingSortKey;
    state.holdingSortOrder = preferences.holdingSortOrder || state.holdingSortOrder;
    state.holdingView = normalizeHoldingView(preferences.holdingView);
    state.accountTrendView = normalizeAccountTrendView(preferences.accountTrendView);
    state.allocationRebalanceMode = normalizeRebalanceMode(preferences.allocationRebalanceMode);
    applyAllocationViewPreferences(preferences);
    state.selectedAccountId = resolveSelectedAccount(preferences.selectedAccountId);
    applyRiskPreferences(preferences);

    applyTheme(state.theme);
    applyLanguage();
    bindEvents();
    document.getElementById('pamAuthGate').hidden = true;
    document.getElementById('pamAppShell').hidden = false;
    renderApp();
    workspaceInitialized = true;
    initializeCloudSync({
        getLocalData: getCloudSyncData,
        applyRemoteData: applyCloudData,
        hasLocalBusinessData: () => state.accounts.length > 0 || state.snapshots.length > 0 || state.holdings.length > 0,
        onStatus: updateCloudSyncStatus,
        onMigrationRequired: migration => {
            pendingCloudMigration = migration;
            showCloudMigrationDialog();
        },
        onConflict: () => showAppMessage(t('cloudConflictMessage'), true, t('cloudConflictTitle')),
        // Preference-only losses (view, period, filters) are not worth interrupting the user for.
        onRemoteReplaced: ({ discardedDomains }) => {
            if (discardedDomains.some(domain => domain !== 'preferences')) {
                showAppMessage(t('cloudReplacedMessage'), true, t('cloudReplacedTitle'));
            }
        }
    });
}

async function fetchAuthSession() {
    try {
        const response = await fetch('/api/pam/auth/session', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) return { error: response.status >= 500 ? (payload.error || '认证服务暂时不可用。') : '' };
        return payload;
    } catch {
        return { error: '无法连接认证服务，请稍后重试。' };
    }
}

async function handlePasswordLogin(event) {
    event.preventDefault();
    const usernameInput = document.getElementById('pamUsername');
    const passwordInput = document.getElementById('pamPassword');
    const button = document.getElementById('pamLoginBtn');
    const username = usernameInput?.value.trim() || '';
    const password = passwordInput?.value || '';
    if (!username || !password) return;
    button.disabled = true;
    showAuthMessage('正在验证…');
    try {
        const response = await fetch('/api/pam/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ username, password })
        });
        const payload = await response.json().catch(() => ({}));
        passwordInput.value = '';
        if (!response.ok) {
            showAuthMessage(response.status === 429 ? '尝试次数过多，请稍后再试。' : '用户名或密码错误。', true);
            return;
        }
        await continueAfterAuthentication(payload.user);
    } catch {
        showAuthMessage('登录失败，请检查网络后重试。', true);
    } finally {
        button.disabled = false;
    }
}

async function handleAccessKeyLogin(event) {
    event.preventDefault();
    const input = document.getElementById('pamAccessKey');
    const button = document.getElementById('pamAccessKeyLoginBtn');
    const accessKey = input?.value.trim() || '';
    if (!accessKey) return;
    button.disabled = true;
    showAuthMessage('正在验证…');
    try {
        const response = await fetch('/api/pam/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ accessKey })
        });
        const payload = await response.json().catch(() => ({}));
        input.value = '';
        if (!response.ok) {
            showAuthMessage(response.status === 429 ? '尝试次数过多，请稍后再试。' : 'Access key 无效。', true);
            return;
        }
        await continueAfterAuthentication(payload.user, true);
    } catch {
        showAuthMessage('登录失败，请检查网络后重试。', true);
    } finally {
        button.disabled = false;
    }
}

async function handlePasswordSetup(event) {
    event.preventDefault();
    const passwordInput = document.getElementById('pamNewPassword');
    const confirmInput = document.getElementById('pamConfirmPassword');
    const button = document.getElementById('pamPasswordSetupBtn');
    const password = passwordInput?.value || '';
    if (password.length < 12 || password.length > 128) {
        showAuthMessage('密码长度须为 12–128 个字符。', true);
        return;
    }
    if (password !== (confirmInput?.value || '')) {
        showAuthMessage('两次输入的密码不一致。', true);
        return;
    }
    button.disabled = true;
    showAuthMessage('正在保存密码…');
    try {
        const response = await fetch('/api/pam/auth/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ password })
        });
        const payload = await response.json().catch(() => ({}));
        passwordInput.value = '';
        confirmInput.value = '';
        if (!response.ok) {
            showAuthMessage(response.status === 401 ? '登录已过期，请重新使用 Access key。' : '密码保存失败，请检查密码后重试。', true);
            return;
        }
        await continueAfterAuthentication(payload.user);
    } catch {
        showAuthMessage('密码保存失败，请检查网络后重试。', true);
    } finally {
        button.disabled = false;
    }
}

async function continueAfterAuthentication(user, forcePasswordSetup = false) {
    if (workspaceInitialized) {
        location.reload();
        return;
    }
    if (!user?.hasPassword || forcePasswordSetup) {
        pendingAuthenticatedUser = user;
        showAuthMode('setup');
        return;
    }
    pendingAuthenticatedUser = null;
    await initializeWorkspace(user);
}

function showAuthMode(mode) {
    const isPassword = mode === 'password';
    const isAccessKey = mode === 'access-key';
    document.getElementById('pamLoginForm').hidden = !isPassword;
    document.getElementById('pamAccessKeyForm').hidden = !isAccessKey;
    document.getElementById('pamPasswordSetupForm').hidden = mode !== 'setup';
    const title = document.getElementById('pamAuthTitle');
    const description = document.getElementById('pamAuthDescription');
    if (isPassword) {
        title.textContent = '访问投资组合';
        description.textContent = '使用用户名和密码登录。Access key 仅用于首次启用或恢复访问。';
        requestAnimationFrame(() => document.getElementById('pamUsername')?.focus());
    } else if (isAccessKey) {
        title.textContent = '使用 Access key';
        description.textContent = 'Access key 不会保存在浏览器中，可用于首次设置密码或恢复访问。';
        requestAnimationFrame(() => document.getElementById('pamAccessKey')?.focus());
    } else {
        title.textContent = '设置登录密码';
        description.textContent = '首次启用需要设置一个 12–128 字符的密码，之后使用用户名和密码登录。';
        document.getElementById('pamPasswordSetupUser').textContent = `用户名：${pendingAuthenticatedUser?.username || ''}`;
        requestAnimationFrame(() => document.getElementById('pamNewPassword')?.focus());
    }
    showAuthMessage('');
}

async function handleLogout() {
    try {
        await fetch('/api/pam/auth/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: '{}'
        });
    } finally {
        clearPamLocalCache();
        location.reload();
    }
}

function prepareLocalCacheForUser(userId) {
    const currentOwner = localStorage.getItem(PAM_CACHE_OWNER_KEY);
    if (currentOwner && currentOwner !== userId) clearPamLocalCache();
    localStorage.setItem(PAM_CACHE_OWNER_KEY, userId);
}

function clearPamLocalCache() {
    PAM_CACHE_KEYS.forEach(key => localStorage.removeItem(key));
    localStorage.removeItem(PAM_CACHE_OWNER_KEY);
}

function showAuthGate(message, isError = false) {
    document.getElementById('pamAppShell').hidden = true;
    document.getElementById('pamAuthGate').hidden = false;
    showAuthMode('password');
    showAuthMessage(message, isError);
}

function showAuthMessage(message, isError = false) {
    const element = document.getElementById('pamAuthMessage');
    if (!element) return;
    element.textContent = message || '';
    element.classList.toggle('error', Boolean(isError));
}

// Tried in order: cdnjs first, unpkg as backup. Each source gets its own timeout.
const ECHARTS_SOURCES = [
    'https://cdnjs.cloudflare.com/ajax/libs/echarts/5.6.0/echarts.min.js',
    'https://unpkg.com/echarts@5.6.0/dist/echarts.min.js',
];
const ECHARTS_LOAD_TIMEOUT_MS = 10000;

function loadECharts() {
    if (globalThis.echarts) return Promise.resolve();
    return ECHARTS_SOURCES.reduce(
        (chain, src) => chain.then(() => (globalThis.echarts ? undefined : loadEChartsScript(src))),
        Promise.resolve()
    );
}

function loadEChartsScript(src) {
    return new Promise(resolve => {
        let settled = false;
        let timer = null;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
        };
        const script = document.createElement('script');
        script.src = src;
        script.referrerPolicy = 'no-referrer';
        script.onload = finish;
        script.onerror = finish;
        document.head.appendChild(script);
        timer = setTimeout(finish, ECHARTS_LOAD_TIMEOUT_MS);
    });
}

function bindEvents() {
    // Charts read CSS variables at render time, so re-render after the theme flips.
    const toggleThemeAndRender = () => {
        toggleTheme();
        renderApp();
    };
    document.getElementById('themeBtn')?.addEventListener('click', toggleThemeAndRender);
    document.getElementById('mobileThemeBtn')?.addEventListener('click', toggleThemeAndRender);
    document.getElementById('langBtn')?.addEventListener('click', toggleLang);
    document.getElementById('mobileLangBtn')?.addEventListener('click', toggleLang);
    document.getElementById('demoDataBtn')?.addEventListener('click', handleDemoDataRequest);
    document.getElementById('mobileDemoDataBtn')?.addEventListener('click', handleDemoDataRequest);
    document.getElementById('exportDataBtn')?.addEventListener('click', exportData);
    document.getElementById('mobileExportDataBtn')?.addEventListener('click', exportData);
    document.getElementById('importDataBtn')?.addEventListener('click', openImportDataPicker);
    document.getElementById('mobileImportDataBtn')?.addEventListener('click', openImportDataPicker);
    document.getElementById('amountPrivacyBtn')?.addEventListener('click', toggleAmountPrivacy);
    document.getElementById('cloudSyncStatus')?.addEventListener('click', handleCloudSyncStatusClick);
    document.getElementById('mobileMenuBtn')?.addEventListener('click', toggleMobileActionMenu);
    document.getElementById('dataTransferBtn')?.addEventListener('click', toggleDataTransferMenu);
    bindAccountFloatingActions();
    document.getElementById('importDataInput')?.addEventListener('change', importData);
    document.addEventListener('click', () => {
        closeMobileActionMenu();
        closeDataTransferMenu();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !document.querySelector('.data-transfer-actions.menu-open')) return;
        closeDataTransferMenu();
        document.getElementById('dataTransferBtn')?.focus();
    });
    document.getElementById('accountForm')?.addEventListener('submit', handleAddAccount);
    document.getElementById('renameAccountForm')?.addEventListener('submit', handleRenameAccount);
    document.getElementById('renameAccountDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeRenameAccountDialog();
    });
    document.getElementById('snapshotForm')?.addEventListener('submit', handleSaveSnapshot);
    ['snapshotDateInput', 'snapshotFlowInput'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', syncSnapshotAdjustLater);
    });
    document.getElementById('addAccountToolbarBtn')?.addEventListener('click', openAccountDialog);
    document.getElementById('addSnapshotBtn')?.addEventListener('click', () => openSnapshotForAccount(state.selectedAccountId));
    document.querySelectorAll('[data-dialog-close]').forEach(button => {
        button.addEventListener('click', () => {
            if (button.dataset.dialogClose === 'account') {
                closeAccountDialog();
                return;
            }
            if (button.dataset.dialogClose === 'rename-account') {
                closeRenameAccountDialog();
                return;
            }
            cancelAssetDialog(button.dataset.dialogClose);
        });
    });
    document.getElementById('accountDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeAccountDialog();
    });
    document.getElementById('snapshotDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        cancelAssetDialog('snapshot');
    });
    document.getElementById('holdingDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        cancelAssetDialog('holding');
    });
    document.getElementById('snapshotGenerateDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeSnapshotGenerateDialog();
    });
    document.getElementById('snapshotGenerateForm')?.addEventListener('submit', handleSnapshotGeneratePreview);
    document.getElementById('snapshotGenerateConfirmBtn')?.addEventListener('click', confirmSnapshotGeneration);
    document.getElementById('snapshotGenerateCancelBtn')?.addEventListener('click', closeSnapshotGenerateDialog);
    document.querySelector('[data-snapshot-generate-close]')?.addEventListener('click', closeSnapshotGenerateDialog);
    document.getElementById('confirmDialogConfirmBtn')?.addEventListener('click', runPendingConfirmAction);
    document.getElementById('confirmDialogInput')?.addEventListener('input', updateConfirmDialogGate);
    document.querySelectorAll('[data-confirm-cancel]').forEach(button => button.addEventListener('click', closeConfirmDialog));
    document.getElementById('confirmDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeConfirmDialog();
    });
    document.getElementById('appMessageCloseBtn')?.addEventListener('click', closeAppMessage);
    document.querySelectorAll('[data-context-command]').forEach(button => {
        button.addEventListener('click', () => runContextCommand(button.dataset.contextCommand));
    });
    document.querySelectorAll('.module-tab[data-view]').forEach(tab => {
        tab.addEventListener('click', () => switchView(tab.dataset.view));
    });
    document.getElementById('cancelEditBtn')?.addEventListener('click', () => {
        cancelAssetDialog('snapshot');
    });
    document.getElementById('allocationInclusionBtn')?.addEventListener('click', openAllocationInclusionDialog);
    document.getElementById('allocationInclusionForm')?.addEventListener('submit', applyAllocationInclusion);
    document.querySelectorAll('[data-allocation-inclusion-close]').forEach(button => {
        button.addEventListener('click', closeAllocationInclusionDialog);
    });
    document.getElementById('allocationInclusionDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeAllocationInclusionDialog();
    });
    document.getElementById('allocationTargetsBtn')?.addEventListener('click', openAllocationTargetsDialog);
    document.getElementById('allocationBacktestBtn')?.addEventListener('click', openBacktestDialog);
    bindBacktestDialog(currentAllocationBacktestView);
    document.getElementById('allocationTargetsForm')?.addEventListener('submit', saveAllocationTargets);
    document.getElementById('allocationTargetsForm')?.addEventListener('input', updateAllocationTargetsForm);
    document.getElementById('allocationFillCurrentBtn')?.addEventListener('click', fillAllocationTargetsFromCurrent);
    document.getElementById('allocationClearTargetsBtn')?.addEventListener('click', confirmClearAllocationTargets);
    document.querySelectorAll('[data-allocation-targets-close]').forEach(button => {
        button.addEventListener('click', closeAllocationTargetsDialog);
    });
    document.getElementById('allocationTargetsDialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeAllocationTargetsDialog();
    });
    document.getElementById('allocationDimensionForm')?.addEventListener('submit', saveAllocationDimension);
    document.getElementById('allocationDimensionForm')?.addEventListener('input', updateAllocationDimensionForm);
    document.getElementById('allocationAddCategoryBtn')?.addEventListener('click', addAllocationCategoryRow);
    document.getElementById('allocationCategoryList')?.addEventListener('click', handleAllocationCategoryAction);
    document.getElementById('allocationDeleteDimensionBtn')?.addEventListener('click', confirmDeleteAllocationDimension);
    document.querySelectorAll('[data-allocation-dimension-close]').forEach(button => {
        button.addEventListener('click', () => closeDialog('allocationDimensionDialog'));
    });
    document.getElementById('allocationAssignForm')?.addEventListener('submit', saveAllocationAssignments);
    document.getElementById('allocationAssignSearch')?.addEventListener('input', filterAllocationAssignList);
    document.querySelectorAll('[data-allocation-assign-close]').forEach(button => {
        button.addEventListener('click', () => closeDialog('allocationAssignDialog'));
    });
    bindRiskPanel({
        onScopeChange: scope => {
            state.riskScope = normalizeRiskScope(scope);
            persistPreferences();
            renderApp();
        },
        onEditStop: openRiskStopDialog,
        onGoToAssetData: () => switchView('assetData'),
        onRender: renderApp
    });
    document.getElementById('riskStopForm')?.addEventListener('submit', saveRiskStop);
    document.getElementById('riskStopForm')?.addEventListener('input', updateRiskStopPreview);
    document.getElementById('riskStopClearBtn')?.addEventListener('click', clearRiskStop);
    document.querySelectorAll('[data-risk-stop-close]').forEach(button => {
        button.addEventListener('click', () => closeDialog('riskStopDialog'));
    });
    document.getElementById('riskSettingsBtn')?.addEventListener('click', openRiskSettingsDialog);
    document.getElementById('riskSettingsForm')?.addEventListener('submit', saveRiskSettings);
    document.getElementById('riskSettingsResetBtn')?.addEventListener('click', () => fillRiskSettingsForm(DEFAULT_RISK_SETTINGS));
    document.querySelectorAll('[data-risk-settings-close]').forEach(button => {
        button.addEventListener('click', () => closeDialog('riskSettingsDialog'));
    });
    bindAllocationPanel({
        onOpenInclusion: openAllocationInclusionDialog,
        onOpenTargets: openAllocationTargetsDialog,
        onModeChange: mode => {
            state.allocationRebalanceMode = normalizeRebalanceMode(mode);
            persistPreferences();
            renderApp();
        },
        onScopeChange: scope => {
            state.allocationScope = normalizeAllocationScope(scope);
            persistPreferences();
            renderApp();
        },
        onDimensionChange: dimensionId => {
            state.allocationDimension = normalizeAllocationDimension(dimensionId);
            persistPreferences();
            renderApp();
        },
        onAddDimension: () => openAllocationDimensionDialog(null),
        onEditDimension: () => openAllocationDimensionDialog(currentAllocationDimension()),
        onAssign: openAllocationAssignDialog,
        onRender: renderApp,
        onGoToAccount: accountId => {
            if (state.accounts.some(account => account.id === accountId)) state.selectedAccountId = accountId;
            switchView('assetData');
        }
    });

    bindAccountList({
        onSelect: selectAccount,
        onRename: renameAccount,
        onDelete: deleteAccount,
        onReorder: reorderAccounts
    });
    bindPeriodSwitch(period => {
        state.selectedPeriod = period;
        persistPreferences();
        renderApp();
    });
    bindChartFullscreen({ onResize: resizeChart });
    // Desktop folds: the chevron or the title next to it toggles the panel.
    document.querySelectorAll('.desktop-fold-title').forEach(title => {
        title.addEventListener('click', event => {
            const key = title.querySelector('[data-desktop-fold]')?.dataset.desktopFold;
            if (!key || event.target.closest('a, input, select')) return;
            toggleDesktopFold(key);
        });
    });
    document.getElementById('chartCollapseBtn')?.addEventListener('click', () => {
        state.returnsChartOpen = !state.returnsChartOpen;
        persistPreferences();
        renderReturnsChartCollapse();
        // The chart was display:none while folded, so it has to be measured again.
        requestAnimationFrame(resizeChart);
    });
    // The trend chart is not drawn while its panel is folded, so opening re-renders rather than resizes.
    document.getElementById('accountTrendCollapseBtn')?.addEventListener('click', () => {
        state.accountTrendOpen = !state.accountTrendOpen;
        persistPreferences();
        renderApp();
    });
    // Phone folds for 账户收益's comparison and 账户管理's holdings; the body is always rendered, so only the class changes.
    document.getElementById('comparisonCollapseBtn')?.addEventListener('click', () => {
        state.comparisonOpen = !state.comparisonOpen;
        persistPreferences();
        renderPanelCollapses();
    });
    document.getElementById('holdingsCollapseBtn')?.addEventListener('click', () => {
        state.holdingsOpen = !state.holdingsOpen;
        persistPreferences();
        renderPanelCollapses();
    });
    document.getElementById('assetRecordCollapseBtn')?.addEventListener('click', () => {
        state.assetRecordOpen = !state.assetRecordOpen;
        persistPreferences();
        renderPanelCollapse('assetRecordPanel', 'assetRecordCollapseBtn', state.assetRecordOpen, 'assetRecordExpand', 'assetRecordCollapse');
    });
    // Folding only applies on phones; crossing the breakpoint redraws a trend chart that was skipped while folded.
    window.matchMedia?.('(max-width: 720px)')?.addEventListener?.('change', () => renderApp());
    bindAccountComparison({
        onGoToAssetData: () => switchView('assetData'),
        onHighlight: accountId => {
            state.selectedHighlightAccountId = state.selectedHighlightAccountId === accountId ? '' : accountId;
            renderApp();
        },
        onSort: sortAccountComparison,
        onGoToAccount: accountId => {
            if (state.accounts.some(account => account.id === accountId)) state.selectedAccountId = accountId;
            switchView('assetData');
            requestAnimationFrame(() => {
                window.scrollTo({ top: 0 });
                scrollAccountCardIntoView(state.selectedAccountId, 'auto');
            });
        }
    });

    function sortAccountComparison(sortKey) {
        if (state.comparisonSortKey === sortKey) {
            state.comparisonSortOrder *= -1;
        } else {
            state.comparisonSortKey = sortKey;
            state.comparisonSortOrder = sortKey === 'name' || sortKey === 'latestDate' ? 1 : -1;
        }
        renderApp();
    }

    bindAccountTrend({
        onPeriodChange: period => {
            state.selectedPeriod = period;
            persistPreferences();
            renderApp();
        },
        onViewChange: switchAccountTrendView,
        onPageChange: renderApp
    });
    bindSnapshotTable({
        onEdit: editSnapshot,
        onDelete: deleteSnapshot
    });
    bindSnapshotTableAccountSwitch();
    bindHoldingsPanel({
        onFilter: updateHoldingFilter,
        onAdd: () => openHoldingForAccount(state.selectedAccountId),
        onSubmit: saveHolding,
        onCancelEdit: () => {
            cancelAssetDialog('holding');
        },
        onEdit: editHolding,
        onDelete: deleteHolding,
        onSort: sortHoldings,
        onRefreshQuotes: refreshHoldingQuotes,
        onGenerateSnapshots: generateSnapshotsFromHoldings,
        onViewChange: switchHoldingView
    });
    window.addEventListener('resize', resizeChart, { passive: true });
    window.addEventListener('resize', resizeHoldingChart, { passive: true });
    window.addEventListener('resize', resizeAccountTrendChart, { passive: true });
    window.addEventListener('resize', resizeSnapshotTable, { passive: true });
    window.addEventListener('resize', keepAccountFloatingActionsInView, { passive: true });
    window.addEventListener('resize', syncStickyHeaderOffset, { passive: true });
    window.addEventListener('scroll', syncPinnedPanelHeads, { passive: true });
}

// Phones fold the returns chart, the account trend, and the asset records under their titles; CSS ignores the
// state on desktop.
function renderPanelCollapse(panelId, buttonId, open, expandKey, collapseKey) {
    const panel = document.getElementById(panelId);
    const button = document.getElementById(buttonId);
    if (!panel || !button) return;
    panel.classList.toggle('is-collapsed', !open);
    button.setAttribute('aria-expanded', String(open));
    const label = t(open ? collapseKey : expandKey);
    button.setAttribute('aria-label', label);
    button.title = label;
}

function renderPanelCollapses() {
    renderPanelCollapse('performanceChartPanel', 'chartCollapseBtn', Boolean(state.returnsChartOpen), 'chartExpand', 'chartCollapse');
    renderPanelCollapse('accountTrendPanel', 'accountTrendCollapseBtn', state.accountTrendOpen !== false, 'accountTrendExpand', 'accountTrendCollapse');
    renderPanelCollapse('assetRecordPanel', 'assetRecordCollapseBtn', state.assetRecordOpen !== false, 'assetRecordExpand', 'assetRecordCollapse');
    renderPanelCollapse('returnsComparisonPanel', 'comparisonCollapseBtn', state.comparisonOpen !== false, 'comparisonExpand', 'comparisonCollapse');
    renderPanelCollapse('holdingsPanel', 'holdingsCollapseBtn', state.holdingsOpen !== false, 'holdingsExpand', 'holdingsCollapse');
}

// Desktop folds (above 720px). Each key's panel takes .is-desktop-folded, which CSS applies above 720px only, so
// phones keep their own .is-collapsed folds. Keys are listed in state.desktopFolded and saved as a preference.
const DESKTOP_FOLDS = {
    returnsChart: { expandKey: 'chartExpand', collapseKey: 'chartCollapse' },
    comparison: { expandKey: 'comparisonExpand', collapseKey: 'comparisonCollapse' },
    accountTrend: { expandKey: 'accountTrendExpand', collapseKey: 'accountTrendCollapse' },
    holdings: { expandKey: 'holdingsExpand', collapseKey: 'holdingsCollapse' },
    assetRecord: { expandKey: 'assetRecordExpand', collapseKey: 'assetRecordCollapse' }
};

function normalizeDesktopFolded(preferences) {
    const folded = Array.isArray(preferences?.desktopFolded) ? preferences.desktopFolded : [];
    return folded.filter((key, index) => Object.hasOwn(DESKTOP_FOLDS, key) && folded.indexOf(key) === index);
}

function toggleDesktopFold(key) {
    state.desktopFolded = state.desktopFolded.includes(key)
        ? state.desktopFolded.filter(item => item !== key)
        : [...state.desktopFolded, key];
    persistPreferences();
    renderApp();
    // A chart inside a folded panel was measured at zero size, and ECharts does not notice the panel opening on
    // its own. Measure again on the next frame, once the body has layout, as switchView does.
    requestAnimationFrame(() => {
        resizeChart();
        resizeHoldingChart();
        resizeAccountTrendChart();
    });
}

function renderDesktopFolds() {
    document.querySelectorAll('[data-desktop-fold]').forEach(button => {
        const fold = DESKTOP_FOLDS[button.dataset.desktopFold];
        if (!fold) return;
        const open = !state.desktopFolded.includes(button.dataset.desktopFold);
        button.closest('.returns-section, .accounts-section, .panel')?.classList.toggle('is-desktop-folded', !open);
        button.setAttribute('aria-expanded', String(open));
        const label = t(open ? fold.collapseKey : fold.expandKey);
        button.setAttribute('aria-label', label);
        button.title = label;
    });
}

function renderReturnsChartCollapse() {
    renderPanelCollapse('performanceChartPanel', 'chartCollapseBtn', Boolean(state.returnsChartOpen), 'chartExpand', 'chartCollapse');
}

// The returns view's panel head sticks just below the phone header, whose height depends on the safe area.
function syncStickyHeaderOffset() {
    const header = document.querySelector('.app-shell > .global-header');
    const height = header ? Math.round(header.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty('--pam-header-height', `${height}px`);
}

// On phones the panel heads of 账户收益, 账户管理, 资产配置 and 风险敞口 pin under the header. Once pinned, the
// title and description fold away and only the controls stay. CSS applies the fold on phones only; this flag follows
// each head's position on scroll and is cleared for panels that are not on screen.
function syncPinnedPanelHeads() {
    const panels = [
        '#analysisView .returns-panel',
        '#assetDataView .accounts-panel',
        '#allocationView .allocation-panel',
        '#riskView .risk-panel'
    ];
    const header = document.querySelector('.app-shell > .global-header');
    const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
    panels.forEach(selector => {
        const panel = document.querySelector(selector);
        const head = panel?.querySelector(':scope > .panel-head');
        if (!panel || !head) return;
        const onScreen = head.offsetParent !== null;
        const stuck = onScreen && head.getBoundingClientRect().top <= headerBottom + 0.5;
        panel.classList.toggle('is-head-stuck', stuck);
    });
}

function bindAccountFloatingActions() {
    const wrap = document.getElementById('accountFloatingActions');
    const toggle = document.getElementById('accountFloatingToggle');
    if (!wrap || !toggle) return;

    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startRight = 0;
    let startBottom = 0;
    let dragged = false;

    toggle.addEventListener('pointerdown', event => {
        if (window.matchMedia('(max-width: 720px)').matches) return;
        pointerId = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
        const rect = wrap.getBoundingClientRect();
        startRight = window.innerWidth - rect.right;
        startBottom = window.innerHeight - rect.bottom;
        dragged = false;
        toggle.setPointerCapture(pointerId);
    });

    toggle.addEventListener('pointermove', event => {
        if (pointerId !== event.pointerId) return;
        const deltaX = event.clientX - startX;
        const deltaY = event.clientY - startY;
        if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) dragged = true;
        if (!dragged) return;
        positionAccountFloatingActions(startRight - deltaX, startBottom - deltaY);
    });

    toggle.addEventListener('pointerup', event => {
        if (pointerId !== event.pointerId) return;
        toggle.releasePointerCapture(pointerId);
        pointerId = null;
    });

    toggle.addEventListener('pointercancel', event => {
        if (pointerId !== event.pointerId) return;
        pointerId = null;
        dragged = false;
    });

    toggle.addEventListener('click', event => {
        event.stopPropagation();
        if (dragged) {
            dragged = false;
            return;
        }
        updateAccountFloatingMenuPlacement();
        const isOpen = wrap.classList.toggle('is-open');
        toggle.setAttribute('aria-expanded', String(isOpen));
        wrap.querySelector('.account-floating-menu')?.setAttribute('aria-hidden', String(!isOpen));
    });

    wrap.querySelector('.account-floating-menu')?.addEventListener('click', () => closeAccountFloatingActions());
    document.addEventListener('click', closeAccountFloatingActions);
}

function positionAccountFloatingActions(right, bottom) {
    const wrap = document.getElementById('accountFloatingActions');
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const margin = 16;
    const maxRight = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxBottom = Math.max(margin, window.innerHeight - rect.height - margin);
    wrap.style.right = `${Math.min(Math.max(right, margin), maxRight)}px`;
    wrap.style.left = 'auto';
    wrap.style.bottom = `${Math.min(Math.max(bottom, margin), maxBottom)}px`;
    wrap.style.top = 'auto';
    wrap.style.transform = 'none';
    updateAccountFloatingMenuPlacement();
}

function keepAccountFloatingActionsInView() {
    const wrap = document.getElementById('accountFloatingActions');
    if (!wrap) return;
    if (window.matchMedia('(max-width: 720px)').matches) {
        // Phones pin the button with CSS; drop any offset left behind by a desktop drag.
        wrap.removeAttribute('style');
        return;
    }
    const rect = wrap.getBoundingClientRect();
    // Outside 账户管理 the button is display:none and measures 0×0 at the top-left, which would clamp
    // it into that corner; keep the last position and re-check when the view is shown again.
    if (rect.width === 0 && rect.height === 0) return;
    positionAccountFloatingActions(window.innerWidth - rect.right, window.innerHeight - rect.bottom);
}

function updateAccountFloatingMenuPlacement() {
    const wrap = document.getElementById('accountFloatingActions');
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    wrap.classList.toggle('is-menu-below', rect.top < 180);
    wrap.classList.toggle('is-menu-left', rect.left < 160);
}

function closeAccountFloatingActions() {
    const wrap = document.getElementById('accountFloatingActions');
    if (!wrap) return;
    wrap.classList.remove('is-open');
    document.getElementById('accountFloatingToggle')?.setAttribute('aria-expanded', 'false');
    wrap.querySelector('.account-floating-menu')?.setAttribute('aria-hidden', 'true');
}

function openImportDataPicker() {
    document.getElementById('importDataInput')?.click();
}

function toggleMobileActionMenu(event) {
    event.stopPropagation();
    const menu = document.querySelector('.mobile-more-actions');
    const button = document.getElementById('mobileMenuBtn');
    const isOpen = menu?.classList.toggle('menu-open') || false;
    button?.setAttribute('aria-expanded', String(isOpen));
}

function closeMobileActionMenu() {
    document.querySelector('.mobile-more-actions')?.classList.remove('menu-open');
    document.getElementById('mobileMenuBtn')?.setAttribute('aria-expanded', 'false');
}

// Desktop header: export and import share one button that opens a two-item menu.
// Clicks on an item bubble to the document listener, which closes the menu.
function toggleDataTransferMenu(event) {
    event.stopPropagation();
    const menu = document.querySelector('.data-transfer-actions');
    const isOpen = menu?.classList.toggle('menu-open') || false;
    event.currentTarget.setAttribute('aria-expanded', String(isOpen));
}

function closeDataTransferMenu() {
    document.querySelector('.data-transfer-actions')?.classList.remove('menu-open');
    document.getElementById('dataTransferBtn')?.setAttribute('aria-expanded', 'false');
}

function renderApp() {
    applyLanguage();
    state.selectedAccountId = resolveSelectedAccount(state.selectedAccountId);
    syncSelectedHoldingFilter();
    const metrics = buildAccountMetrics(state.accounts, state.snapshots, state.selectedPeriod);
    const portfolio = buildPortfolioMetrics(metrics);
    const holdingsMetrics = buildHoldingsMetrics(state.holdings, state.accounts, state.holdingFilters);
    renderActiveView();
    renderAmountPrivacyToggle();
    renderReturnsSummary(metrics, portfolio);
    renderAccountSummary(metrics);
    renderAccountList();
    renderSnapshotForm();
    renderPeriodSwitch();
    renderChartFullscreenButton();
    // Before the trend renders, so an opened panel can be measured.
    renderPanelCollapses();
    renderDesktopFolds();
    renderPerformanceChart(metrics, portfolio);
    renderAccountComparison(metrics);
    renderAccountTrend(metrics);
    renderSnapshotTable();
    renderHoldingsPanel(holdingsMetrics);
    renderAllocationPanel(currentAllocationView(holdingsMetrics.allRows));
    refreshBacktestDialog();
    renderRiskPanel(currentRiskMetrics(holdingsMetrics.allRows));
    renderCloudSyncStatus();
    syncStickyHeaderOffset();
    syncPinnedPanelHeads();
}

function renderAppAndKeepSelectedAccountInView(behavior = 'smooth') {
    renderApp();
    requestAnimationFrame(() => scrollAccountCardIntoView(state.selectedAccountId, behavior));
}

function toggleAmountPrivacy() {
    state.amountsHidden = !state.amountsHidden;
    persistPreferences();
    renderApp();
}

function renderAmountPrivacyToggle() {
    const label = state.amountsHidden ? t('showAmounts') : t('hideAmounts');
    ['amountPrivacyBtn'].forEach(id => {
        const button = document.getElementById(id);
        if (!button) return;
        if (id === 'amountPrivacyBtn') button.innerHTML = amountPrivacyIcon(state.amountsHidden);
        else button.innerHTML = `${amountPrivacyIcon(state.amountsHidden).replaceAll('width="19" height="19"', 'width="16" height="16"')}<span>${label}</span>`;
        button.setAttribute('aria-pressed', String(state.amountsHidden));
        button.setAttribute('aria-label', label);
        button.title = label;
    });
}

function amountPrivacyIcon(isHidden) {
    return isHidden
        ? '<svg width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.8 4.2 20.2 20.6" stroke-linecap="round"/><path d="M10.5 10.9a2.7 2.7 0 0 0 3.6 3.6" stroke-linecap="round"/><path d="M9.3 6.5a9.8 9.8 0 0 1 2.7-.3c5.6 0 9 5.8 9 5.8a15 15 0 0 1-2.8 3.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.4 7.7C4.2 9.3 3 12 3 12s3.4 5.8 9 5.8c1.5 0 2.8-.4 4-.9" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        : '<svg width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12s3.4-5.8 9-5.8 9 5.8 9 5.8-3.4 5.8-9 5.8S3 12 3 12Z" stroke-linejoin="round"/><path d="M12 14.7a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4Z"/></svg>';
}

function switchView(view) {
    state.activeView = normalizeActiveView(view);
    persistPreferences();
    renderApp();
    requestAnimationFrame(() => {
        resizeChart();
        resizeHoldingChart();
        resizeAccountTrendChart();
        keepAccountFloatingActionsInView();
    });
}

function switchHoldingView(view) {
    state.holdingView = normalizeHoldingView(view);
    persistPreferences();
    renderApp();
}

// Retired view keys that map onto a current view instead of falling back to the table.
const LEGACY_HOLDING_VIEWS = { treemap: 'allocation' };

function normalizeHoldingView(view) {
    const key = LEGACY_HOLDING_VIEWS[view] || view;
    return HOLDING_VIEWS.some(([viewKey]) => viewKey === key) ? key : 'table';
}

function switchAccountTrendView(view) {
    state.accountTrendView = normalizeAccountTrendView(view);
    persistPreferences();
    renderApp();
}

function normalizeAccountTrendView(view) {
    return ACCOUNT_TREND_VIEWS.some(([viewKey]) => viewKey === view) ? view : 'chart';
}

function openSnapshotForAccount(accountId) {
    if (!state.accounts.some(account => account.id === accountId)) return;
    state.selectedAccountId = accountId;
    state.activeView = 'assetData';
    state.assetDataAction = 'snapshot';
    state.assetDataMaintenanceOpen = true;
    resetSnapshotForm();
    persistPreferences();
    renderApp();
    openAssetDialog('snapshot');
}

function openHoldingForAccount(accountId) {
    if (!state.accounts.some(account => account.id === accountId)) return;
    state.selectedAccountId = accountId;
    state.activeView = 'assetData';
    state.assetDataAction = 'holding';
    state.assetDataMaintenanceOpen = true;
    resetHoldingForm();
    persistPreferences();
    renderApp();
    openAssetDialog('holding');
}

function openAssetDialog(action) {
    if (state.accounts.length === 0) {
        openAccountDialog();
        return;
    }

    const dialog = document.getElementById(action === 'holding' ? 'holdingDialog' : 'snapshotDialog');
    if (!dialog) return;
    if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else if (!dialog.open) {
        dialog.setAttribute('open', '');
    }
    requestAnimationFrame(() => {
        const selector = action === 'holding' ? '#holdingNameInput' : '#snapshotValueInput';
        document.querySelector(selector)?.focus();
    });
}

function closeAssetDialog(action) {
    const dialog = document.getElementById(action === 'holding' ? 'holdingDialog' : 'snapshotDialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

function cancelAssetDialog(action) {
    const isHolding = action === 'holding';
    const wasEditing = isHolding ? Boolean(state.editingHoldingId) : Boolean(state.editingSnapshotId);
    if (isHolding) {
        resetHoldingForm();
        showHoldingMessage(wasEditing ? t('editingCancelled') : '');
    } else {
        resetSnapshotForm();
        showFormMessage(wasEditing ? t('editingCancelled') : '');
    }
    state.assetDataMaintenanceOpen = false;
    closeAssetDialog(action);
    persistPreferences();
    renderApp();
}

function openAccountDialog() {
    closeMobileActionMenu();
    const dialog = document.getElementById('accountDialog');
    if (!dialog) return;
    if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else if (!dialog.open) {
        dialog.setAttribute('open', '');
    }
    requestAnimationFrame(() => document.getElementById('accountNameInput')?.focus());
}

function closeAccountDialog() {
    const dialog = document.getElementById('accountDialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

function openAllocationInclusionDialog() {
    const dialog = document.getElementById('allocationInclusionDialog');
    const list = document.getElementById('allocationInclusionList');
    if (!dialog || !list) return;
    const excluded = new Set(state.allocation.excludedAccountIds);
    list.innerHTML = state.accounts.map(account => {
        const latest = state.snapshots
            .filter(snapshot => snapshot.accountId === account.id)
            .reduce((found, snapshot) => (!found || snapshot.date > found.date ? snapshot : found), null);
        const detail = latest
            ? t('allocationLatestTotal', { value: formatCurrency(latest.totalValue, state.amountsHidden) })
            : t('allocationNoSnapshot');
        return `
            <li>
                <label class="alloc-inclusion-item">
                    <input type="checkbox" name="includedAccount" value="${escapeHtml(account.id)}"${excluded.has(account.id) ? '' : ' checked'}>
                    <span><strong>${escapeHtml(account.name)}</strong><small>${detail}</small></span>
                </label>
            </li>
        `;
    }).join('');
    if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else if (!dialog.open) {
        dialog.setAttribute('open', '');
    }
}

function closeAllocationInclusionDialog() {
    const dialog = document.getElementById('allocationInclusionDialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

// Changes apply on submit only, so unchecking several accounts syncs once.
function applyAllocationInclusion(event) {
    event.preventDefault();
    const included = new Set([...event.target.querySelectorAll('input[name="includedAccount"]:checked')].map(input => input.value));
    const excludedAccountIds = state.accounts.map(account => account.id).filter(id => !included.has(id));
    const current = new Set(state.allocation.excludedAccountIds);
    const changed = excludedAccountIds.length !== current.size || excludedAccountIds.some(id => !current.has(id));
    closeAllocationInclusionDialog();
    if (!changed) return;
    state.allocation = touchAllocation({ excludedAccountIds });
    saveAllocation(state.allocation);
    renderApp();
}

function touchAllocation(changes) {
    return { ...state.allocation, ...changes, updatedAt: new Date().toISOString() };
}

function normalizeAllocationScope(scope) {
    return scope && state.accounts.some(account => account.id === scope) ? scope : ALL_SCOPE;
}

function normalizeAllocationDimension(dimensionId) {
    return state.allocation.dimensions.some(dimension => dimension.id === dimensionId) ? dimensionId : ASSET_CLASS_DIMENSION;
}

// View choices are preferences: losing them in a sync conflict stays silent.
function applyAllocationViewPreferences(preferences) {
    state.allocationScope = normalizeAllocationScope(preferences?.allocationScope);
    state.allocationDimension = normalizeAllocationDimension(preferences?.allocationDimension);
}

function currentAllocationDimension() {
    state.allocationDimension = normalizeAllocationDimension(state.allocationDimension);
    return state.allocation.dimensions.find(dimension => dimension.id === state.allocationDimension) || null;
}

function allocationLabeler(dimension) {
    if (!dimension) return key => getAssetClassLabel(key);
    const names = new Map(dimension.categories.map(category => [category.id, category.name]));
    return key => (key === OTHER_CATEGORY ? t('allocationCategoryOther') : names.get(key) || key);
}

// Metrics, plan, and labels for the current scope × dimension. A single-account scope ignores the
// exclusion list: picking an account is an explicit choice to look at it.
function currentAllocationView(allRows = null) {
    state.allocationScope = normalizeAllocationScope(state.allocationScope);
    const scope = state.allocationScope;
    const dimension = currentAllocationDimension();
    const rows = allRows || buildHoldingsMetrics(state.holdings, state.accounts, state.holdingFilters).allRows;
    const metrics = buildAllocationMetrics({
        accounts: state.accounts,
        snapshots: state.snapshots,
        rows: rows.map(row => ({ ...row, stale: isStalePrice(row) })),
        excludedAccountIds: state.allocation.excludedAccountIds,
        scopeAccountId: scope === ALL_SCOPE ? null : scope,
        keys: getDimensionKeys(dimension),
        categorize: buildCategorizer(dimension, state.allocation.assignments)
    });
    const plan = getPlan(state.allocation, scope, dimension?.id || ASSET_CLASS_DIMENSION);
    return { metrics, scope, dimension, plan, labelOf: allocationLabeler(dimension) };
}

// The allocation view plus the labels the backtest preview needs.
function currentAllocationBacktestView() {
    const view = currentAllocationView();
    const account = state.accounts.find(item => item.id === view.scope);
    return {
        ...view,
        scopeLabel: account?.name || t('allocationScopeAll'),
        dimensionLabel: view.dimension?.name || t('allocationDimensionAssetClass'),
        // Only the asset-class dimension has a category that means cash.
        cashKey: view.dimension ? null : 'cash'
    };
}

function openAllocationTargetsDialog() {
    const dialog = document.getElementById('allocationTargetsDialog');
    const container = document.getElementById('allocationTargetInputs');
    if (!dialog || !container) return;
    const view = currentAllocationView();
    const { metrics, plan, labelOf } = view;
    const targets = plan.targets || suggestTargets(metrics.classes);
    container.innerHTML = metrics.classes.map(item => `
        <label class="alloc-target-input">
            <span>${escapeHtml(labelOf(item.key))}<small>${t('allocationTargetCurrent', { weight: formatWeight(item.weight || 0) })}</small></span>
            <span class="alloc-target-field">
                <input type="number" inputmode="decimal" min="0" max="100" step="0.1" data-target-key="${escapeHtml(item.key)}" value="${targets[item.key] ?? 0}">
                <span aria-hidden="true">%</span>
            </span>
        </label>
    `).join('');
    const scopeName = view.scope === ALL_SCOPE
        ? t('allocationScopeAll')
        : state.accounts.find(account => account.id === view.scope)?.name || '';
    document.getElementById('allocationTargetsTitle').textContent = t('allocationTargetsTitleFor', {
        scope: scopeName,
        dimension: view.dimension?.name || t('allocationDimensionAssetClass')
    });
    document.getElementById('allocationBandAbsoluteInput').value = plan.band.absolute;
    document.getElementById('allocationBandRelativeInput').value = plan.band.relative;
    document.getElementById('allocationClearTargetsBtn').hidden = !plan.targets;
    document.getElementById('allocationFillCurrentBtn').disabled = metrics.totalValue <= 0;
    updateAllocationTargetsForm();
    openDialog('allocationTargetsDialog');
}

function closeAllocationTargetsDialog() {
    closeDialog('allocationTargetsDialog');
}

// Read the dialog as typed. Each field is checked separately so the message names the real problem.
function readAllocationTargetsForm() {
    const inputs = [...document.querySelectorAll('#allocationTargetInputs [data-target-key]')];
    const targets = {};
    let valuesValid = true;
    inputs.forEach(input => {
        const raw = input.value.trim();
        const num = raw === '' ? 0 : Number(raw);
        if (!Number.isFinite(num) || num < 0 || num > 100 || Math.abs(Math.round(num * 10) - num * 10) > 1e-6) valuesValid = false;
        targets[input.dataset.targetKey] = Number.isFinite(num) ? Math.round(num * 10) / 10 : 0;
    });
    const total = Object.values(targets).reduce((sum, value) => sum + value, 0);
    const band = {
        absolute: Number(document.getElementById('allocationBandAbsoluteInput').value),
        relative: Number(document.getElementById('allocationBandRelativeInput').value)
    };
    const normalizedBand = normalizeBand(band);
    const bandValid = normalizedBand.absolute === band.absolute && normalizedBand.relative === band.relative;
    return { targets, total, band, valuesValid, sumValid: isTargetSumValid(targets), bandValid };
}

function updateAllocationTargetsForm() {
    const form = readAllocationTargetsForm();
    const totalEl = document.getElementById('allocationTargetTotal');
    totalEl.textContent = formatWeight(form.total);
    totalEl.classList.toggle('invalid', !form.sumValid);
    const absolute = Number.isFinite(form.band.absolute) ? form.band.absolute : '-';
    const relative = Number.isFinite(form.band.relative) ? form.band.relative : '-';
    document.getElementById('allocationBandHelp').textContent = t('allocationBandHelp', { absolute, relative });
    const message = !form.valuesValid
        ? t('allocationTargetsValueError')
        : !form.sumValid
            ? t('allocationTargetsSumError', { total: formatWeight(form.total) })
            : !form.bandValid ? t('allocationBandError') : '';
    document.getElementById('allocationTargetsMessage').textContent = message;
    document.getElementById('allocationTargetsSaveBtn').disabled = Boolean(message);
}

function fillAllocationTargetsFromCurrent() {
    const suggested = suggestTargets(currentAllocationView().metrics.classes);
    document.querySelectorAll('#allocationTargetInputs [data-target-key]').forEach(input => {
        input.value = suggested[input.dataset.targetKey] ?? 0;
    });
    updateAllocationTargetsForm();
}

function saveAllocationTargets(event) {
    event.preventDefault();
    const form = readAllocationTargetsForm();
    if (!form.valuesValid || !form.sumValid || !form.bandValid) {
        updateAllocationTargetsForm();
        return;
    }
    const view = currentAllocationView();
    const targets = normalizeTargets(form.targets, getDimensionKeys(view.dimension));
    if (!targets) return;
    updateCurrentAllocationPlan(view, { targets, band: normalizeBand(form.band) });
    closeAllocationTargetsDialog();
    renderApp();
    showAppMessage(t('allocationTargetsSaved'));
}

function updateCurrentAllocationPlan(view, plan) {
    const next = setPlan(state.allocation, view.scope, view.dimension?.id || ASSET_CLASS_DIMENSION, plan);
    state.allocation = { ...next, updatedAt: new Date().toISOString() };
    saveAllocation(state.allocation);
}

function confirmClearAllocationTargets() {
    closeAllocationTargetsDialog();
    showConfirmDialog({
        eyebrow: 'Target Allocation',
        title: t('allocationClearTitle'),
        description: t('allocationClearDesc'),
        message: t('allocationClearMessage'),
        confirmLabel: t('allocationClearTargets'),
        onConfirm: () => {
            const view = currentAllocationView();
            updateCurrentAllocationPlan(view, { targets: null, band: view.plan.band });
            renderApp();
            showAppMessage(t('allocationTargetsCleared'));
        }
    });
}

// Dimension editor. Rows keep their category id across renames and reordering, so assignments and
// targets follow the category, not its name. New rows get an id only on save.
let editingDimensionId = '';

function openAllocationDimensionDialog(dimension) {
    if (!dimension && state.allocation.dimensions.length >= DIMENSION_LIMITS.dimensions) return;
    editingDimensionId = dimension?.id || '';
    document.getElementById('allocationDimensionTitle').textContent = t(dimension ? 'allocationDimensionEditTitle' : 'allocationDimensionNewTitle');
    document.getElementById('allocationDimensionNameInput').value = dimension?.name || '';
    const categories = dimension?.categories.length ? dimension.categories : [{ id: '', name: '' }, { id: '', name: '' }];
    document.getElementById('allocationCategoryList').innerHTML = categories.map(renderAllocationCategoryRow).join('');
    document.getElementById('allocationDeleteDimensionBtn').hidden = !dimension;
    updateAllocationDimensionForm();
    openDialog('allocationDimensionDialog');
    requestAnimationFrame(() => document.getElementById('allocationDimensionNameInput')?.focus());
}

function renderAllocationCategoryRow(category) {
    return `
        <li class="alloc-category-row" data-category-id="${escapeHtml(category.id)}">
            <input type="text" maxlength="20" autocomplete="off" value="${escapeHtml(category.name)}" placeholder="${escapeHtml(t('allocationCategoryPlaceholder'))}" aria-label="${escapeHtml(t('allocationCategoryPlaceholder'))}">
            <button class="ghost-btn alloc-icon-btn" type="button" data-category-action="up" title="${escapeHtml(t('allocationMoveUp'))}" aria-label="${escapeHtml(t('allocationMoveUp'))}">↑</button>
            <button class="ghost-btn alloc-icon-btn" type="button" data-category-action="down" title="${escapeHtml(t('allocationMoveDown'))}" aria-label="${escapeHtml(t('allocationMoveDown'))}">↓</button>
            <button class="ghost-btn alloc-icon-btn" type="button" data-category-action="remove" title="${escapeHtml(t('allocationRemoveCategory'))}" aria-label="${escapeHtml(t('allocationRemoveCategory'))}">×</button>
        </li>
    `;
}

function addAllocationCategoryRow() {
    const list = document.getElementById('allocationCategoryList');
    if (list.children.length >= DIMENSION_LIMITS.categories) return;
    list.insertAdjacentHTML('beforeend', renderAllocationCategoryRow({ id: '', name: '' }));
    list.lastElementChild?.querySelector('input')?.focus();
    updateAllocationDimensionForm();
}

function handleAllocationCategoryAction(event) {
    const button = event.target.closest('[data-category-action]');
    if (!button) return;
    const row = button.closest('.alloc-category-row');
    const action = button.dataset.categoryAction;
    if (action === 'remove') row.remove();
    if (action === 'up' && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
    if (action === 'down' && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
    updateAllocationDimensionForm();
}

function readAllocationDimensionForm() {
    const name = document.getElementById('allocationDimensionNameInput').value.trim();
    const rows = [...document.querySelectorAll('#allocationCategoryList .alloc-category-row')];
    const categories = rows.map(row => ({ id: row.dataset.categoryId, name: row.querySelector('input').value.trim() }));
    const otherNames = new Set(['其他', 'other', t('allocationCategoryOther').toLowerCase()]);
    const takenNames = new Set(state.allocation.dimensions
        .filter(dimension => dimension.id !== editingDimensionId)
        .map(dimension => dimension.name.toLowerCase()));
    takenNames.add(t('allocationDimensionAssetClass').toLowerCase());
    const nameValid = name.length > 0 && name.length <= DIMENSION_LIMITS.name && !takenNames.has(name.toLowerCase());
    const lowered = categories.map(category => category.name.toLowerCase());
    const categoriesValid = categories.every(category => category.name.length > 0 && category.name.length <= DIMENSION_LIMITS.name && !otherNames.has(category.name.toLowerCase()))
        && new Set(lowered).size === lowered.length;
    const countValid = categories.length >= 1 && categories.length <= DIMENSION_LIMITS.categories;
    return { name, categories, nameValid, categoriesValid, countValid };
}

function updateAllocationDimensionForm() {
    const form = readAllocationDimensionForm();
    const message = !form.nameValid
        ? t('allocationDimensionNameError')
        : !form.countValid
            ? t('allocationCategoryCountError')
            : !form.categoriesValid ? t('allocationCategoryNameError') : '';
    document.getElementById('allocationDimensionMessage').textContent = message;
    document.getElementById('allocationDimensionSaveBtn').disabled = Boolean(message);
    document.getElementById('allocationAddCategoryBtn').disabled = form.categories.length >= DIMENSION_LIMITS.categories;
}

function shortAllocationId(prefix) {
    return createId(prefix).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
}

function saveAllocationDimension(event) {
    event.preventDefault();
    const form = readAllocationDimensionForm();
    if (!form.nameValid || !form.countValid || !form.categoriesValid) {
        updateAllocationDimensionForm();
        return;
    }
    const dimension = {
        id: editingDimensionId || shortAllocationId('dim'),
        name: form.name,
        categories: form.categories.map(category => ({ id: category.id || shortAllocationId('cat'), name: category.name }))
    };
    if (normalizeDimensions([dimension]).length !== 1) return;
    state.allocation = { ...upsertDimension(state.allocation, dimension), updatedAt: new Date().toISOString() };
    state.allocationDimension = dimension.id;
    saveAllocation(state.allocation);
    persistPreferences();
    closeDialog('allocationDimensionDialog');
    renderApp();
    showAppMessage(t('allocationDimensionSaved'));
}

function confirmDeleteAllocationDimension() {
    const dimension = state.allocation.dimensions.find(item => item.id === editingDimensionId);
    if (!dimension) return;
    closeDialog('allocationDimensionDialog');
    showConfirmDialog({
        eyebrow: 'Allocation Dimension',
        title: t('allocationDeleteDimensionTitle'),
        description: t('allocationDeleteDimensionDesc'),
        message: t('allocationDeleteDimensionMessage', { name: dimension.name }),
        confirmLabel: t('allocationDeleteDimension'),
        danger: true,
        onConfirm: () => {
            state.allocation = { ...removeDimension(state.allocation, dimension.id), updatedAt: new Date().toISOString() };
            state.allocationDimension = ASSET_CLASS_DIMENSION;
            saveAllocation(state.allocation);
            persistPreferences();
            renderApp();
            showAppMessage(t('allocationDimensionDeleted'));
        }
    });
}

// All-accounts scope: one category per instrument, shared by every account (the default). Single-account
// scope: that account's holdings only, and the choice is stored for that account alone, so the same
// instrument in other accounts keeps its own category. Instruments not listed are left untouched.
function openAllocationAssignDialog() {
    const dimension = currentAllocationDimension();
    if (!dimension) return;
    const list = document.getElementById('allocationAssignList');
    state.allocationScope = normalizeAllocationScope(state.allocationScope);
    const scope = state.allocationScope;
    const account = scope === ALL_SCOPE ? null : state.accounts.find(item => item.id === scope);
    const { allRows } = buildHoldingsMetrics(state.holdings, state.accounts, state.holdingFilters);
    const instruments = listInstruments(account ? allRows.filter(row => row.accountId === account.id) : allRows);
    const map = state.allocation.assignments[dimension.id] || {};
    const options = [[OTHER_CATEGORY, t('allocationCategoryOther')], ...dimension.categories.map(category => [category.id, category.name])];
    // In a single-account scope the account's own choice wins; otherwise the shared one applies.
    const selectedFor = item => (account
        ? (map[assignmentKey(account.id, item.instrumentKey)] || map[item.instrumentKey] || OTHER_CATEGORY)
        : (map[item.instrumentKey] || OTHER_CATEGORY));
    document.getElementById('allocationAssignTitle').textContent = account
        ? t('allocationAssignTitleAccount', { name: dimension.name, account: account.name })
        : t('allocationAssignTitle', { name: dimension.name });
    document.getElementById('allocationAssignDesc').textContent = t(account ? 'allocationAssignDescAccount' : 'allocationAssignDesc');
    document.getElementById('allocationAssignSearch').value = '';
    list.innerHTML = instruments.length === 0
        ? `<li class="alloc-muted alloc-assign-empty">${t('allocationAssignEmpty')}</li>`
        : instruments.map(item => {
            const selected = selectedFor(item);
            const meta = [item.symbol, getAssetClassLabel(item.assetClass), account ? '' : item.accountNames.join('、')].filter(Boolean).join(' · ');
            const search = `${item.name} ${item.symbol || ''}`.toLowerCase();
            return `
                <li class="alloc-assign-item" data-search="${escapeHtml(search)}">
                    <span class="alloc-assign-name"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(meta)} · ${formatCurrency(item.marketValue, state.amountsHidden)}</small></span>
                    <select data-instrument-key="${escapeHtml(item.instrumentKey)}" data-account-id="${escapeHtml(account?.id || '')}" aria-label="${escapeHtml(item.name)}">
                        ${options.map(([value, label]) => `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}
                    </select>
                </li>
            `;
        }).join('') + `<li class="alloc-muted alloc-assign-empty" data-assign-no-match hidden>${t('allocationAssignNoMatch')}</li>`;
    openDialog('allocationAssignDialog');
}

function filterAllocationAssignList(event) {
    const query = event.target.value.trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll('#allocationAssignList .alloc-assign-item').forEach(item => {
        const match = !query || item.dataset.search.includes(query);
        item.hidden = !match;
        if (match) visible += 1;
    });
    const noMatch = document.querySelector('#allocationAssignList [data-assign-no-match]');
    if (noMatch) noMatch.hidden = visible > 0;
}

function saveAllocationAssignments(event) {
    event.preventDefault();
    const dimension = currentAllocationDimension();
    if (!dimension) return;
    const map = { ...(state.allocation.assignments[dimension.id] || {}) };
    document.querySelectorAll('#allocationAssignList select[data-instrument-key]').forEach(select => {
        const accountId = select.dataset.accountId;
        // Account-scoped choices are stored under `accountId|key`. Choosing `other` there is kept as an
        // explicit override, so it still wins over a shared category.
        const key = accountId ? assignmentKey(accountId, select.dataset.instrumentKey) : select.dataset.instrumentKey;
        if (accountId && select.value === OTHER_CATEGORY && map[select.dataset.instrumentKey] === undefined && map[key] === undefined) return;
        if (!accountId && select.value === OTHER_CATEGORY) delete map[key];
        else map[key] = select.value;
    });
    const assignments = { ...state.allocation.assignments };
    if (Object.keys(map).length > 0) assignments[dimension.id] = map;
    else delete assignments[dimension.id];
    state.allocation = { ...state.allocation, assignments, updatedAt: new Date().toISOString() };
    saveAllocation(state.allocation);
    closeDialog('allocationAssignDialog');
    renderApp();
    showAppMessage(t('allocationAssignSaved'));
}

function normalizeRebalanceMode(mode) {
    return REBALANCE_MODES.some(([key]) => key === mode) ? mode : 'cashIn';
}

function renderActiveView() {
    document.querySelectorAll('.module-tab[data-view]').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.view === state.activeView);
    });
    document.querySelectorAll('[data-context-actions]').forEach(actions => {
        actions.classList.toggle('active', actions.dataset.contextActions === state.activeView);
    });
    if (state.activeView !== 'assetData') closeAccountFloatingActions();
    document.querySelectorAll('[data-workspace-view]').forEach(view => {
        view.classList.toggle('active', view.dataset.workspaceView === state.activeView);
    });
}

function runContextCommand(command) {
    closeMobileActionMenu();
    const mobileAccountMenu = document.getElementById('accountMobileMenu');
    if (mobileAccountMenu) mobileAccountMenu.open = false;
    if (command === 'add-account') {
        openAccountDialog();
        return;
    }
    if (command === 'add-holding') {
        openHoldingForAccount(state.selectedAccountId);
        return;
    }
    if (command === 'add-snapshot') {
        openSnapshotForAccount(state.selectedAccountId);
        return;
    }
    if (command === 'generate-snapshot') {
        generateSnapshotsFromHoldings();
        return;
    }
    if (command === 'refresh-quotes') {
        refreshHoldingQuotes();
        return;
    }
}

function handleAddAccount(event) {
    event.preventDefault();
    const input = document.getElementById('accountNameInput');
    const name = input.value.trim();
    if (!name) {
        showFormMessage(t('accountNameRequired'), true);
        return;
    }

    const now = new Date().toISOString();
    const account = {
        id: createId('account'),
        name,
        currency: 'CNY',
        createdAt: now,
        updatedAt: now
    };
    state.accounts.push(account);
    state.selectedAccountId = account.id;
    state.activeView = 'assetData';
    state.assetDataAction = 'snapshot';
    state.assetDataMaintenanceOpen = false;
    input.value = '';
    closeAccountDialog();
    saveAccounts(state.accounts);
    persistPreferences();
    renderApp();
}

function selectAccount(accountId) {
    if (!state.accounts.some(account => account.id === accountId)) return;
    state.selectedAccountId = accountId;
    state.activeView = 'assetData';
    persistPreferences();
    renderAppAndKeepSelectedAccountInView();
}

function reorderAccounts(draggedAccountId, targetAccountId, position) {
    if (!draggedAccountId || draggedAccountId === targetAccountId) return;
    const fromIndex = state.accounts.findIndex(account => account.id === draggedAccountId);
    if (fromIndex < 0 || !state.accounts.some(account => account.id === targetAccountId)) return;

    const [account] = state.accounts.splice(fromIndex, 1);
    const targetIndexAfterRemoval = state.accounts.findIndex(item => item.id === targetAccountId);
    const insertIndex = position === 'after' ? targetIndexAfterRemoval + 1 : targetIndexAfterRemoval;
    state.accounts.splice(insertIndex, 0, account);
    saveAccounts(state.accounts);
    renderApp();
}

let renamingAccountId = '';

function renameAccount(accountId) {
    const account = state.accounts.find(item => item.id === accountId);
    if (!account) return;
    closeMobileActionMenu();
    renamingAccountId = accountId;
    const input = document.getElementById('renameAccountInput');
    if (input) input.value = account.name;
    setRenameAccountMessage('');
    const dialog = document.getElementById('renameAccountDialog');
    if (!dialog) return;
    if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else if (!dialog.open) {
        dialog.setAttribute('open', '');
    }
    requestAnimationFrame(() => document.getElementById('renameAccountInput')?.select());
}

function closeRenameAccountDialog() {
    renamingAccountId = '';
    const dialog = document.getElementById('renameAccountDialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

function setRenameAccountMessage(message, isError = false) {
    const el = document.getElementById('renameAccountMessage');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', Boolean(isError));
    el.hidden = !message;
}

function handleRenameAccount(event) {
    event.preventDefault();
    const account = state.accounts.find(item => item.id === renamingAccountId);
    if (!account) {
        closeRenameAccountDialog();
        return;
    }
    const input = document.getElementById('renameAccountInput');
    const nextName = input.value.trim();
    if (!nextName) {
        setRenameAccountMessage(t('accountNameRequired'), true);
        input.focus();
        return;
    }
    account.name = nextName;
    account.updatedAt = new Date().toISOString();
    saveAccounts(state.accounts);
    closeRenameAccountDialog();
    showFormMessage(t('accountNameUpdated'));
    renderApp();
}

function deleteAccount(accountId) {
    const account = state.accounts.find(item => item.id === accountId);
    if (!account) return;
    const count = state.snapshots.filter(snapshot => snapshot.accountId === accountId).length;
    const holdingCount = state.holdings.filter(holding => holding.accountId === accountId).length;
    showConfirmDialog({
        eyebrow: 'Delete Account',
        title: t('deleteAccountTitle'),
        description: t('deleteAccountDesc'),
        message: t('deleteAccountMessage', { name: account.name }),
        detail: t('deleteAccountDetail', { snapshots: count, holdings: holdingCount }),
        confirmLabel: t('deleteAccount'),
        danger: true,
        requireText: account.name,
        requireTextLabel: t('deleteAccountTypeName', { name: account.name }),
        onConfirm: () => deleteAccountNow(accountId)
    });
}

function deleteAccountNow(accountId) {
    state.accounts = state.accounts.filter(item => item.id !== accountId);
    state.snapshots = state.snapshots.filter(snapshot => snapshot.accountId !== accountId);
    state.holdings = state.holdings.filter(holding => holding.accountId !== accountId);
    if (state.allocation.excludedAccountIds.includes(accountId) || state.allocation.plans[accountId]) {
        state.allocation = { ...removeAllocationAccount(state.allocation, accountId), updatedAt: new Date().toISOString() };
    }
    if (state.allocationScope === accountId) state.allocationScope = ALL_SCOPE;
    if (state.selectedAccountId === accountId) state.selectedAccountId = state.accounts[0]?.id || '';
    if (state.selectedHighlightAccountId === accountId) state.selectedHighlightAccountId = '';
    persistAll();
    showFormMessage(t('accountDeleted'));
    renderApp();
}

function handleSaveSnapshot(event) {
    event.preventDefault();
    const payload = readSnapshotForm();
    const validationError = validateSnapshot(payload);
    if (validationError) {
        showFormMessage(validationError, true);
        return;
    }

    const adjustments = shouldAdjustLaterSnapshots() ? getLaterSnapshotAdjustments(payload) : [];
    const invalidAdjustment = adjustments.find(({ snapshot, delta }) => Number(snapshot.totalValue) + delta < 0);
    if (invalidAdjustment) {
        showFormMessage(t('adjustLaterSnapshotsNegative', { date: invalidAdjustment.snapshot.date }), true);
        return;
    }

    const existing = state.snapshots.find(snapshot => {
        return snapshot.accountId === payload.accountId && snapshot.date === payload.date && snapshot.id !== state.editingSnapshotId;
    });
    if (existing) {
        showConfirmDialog({
            eyebrow: 'Overwrite Snapshot',
            title: t('overwriteSnapshotTitle'),
            description: t('overwriteSnapshotDesc'),
            message: t('overwriteSnapshotMessage'),
            detail: t('overwriteSnapshotDetail'),
            confirmLabel: t('overwriteSnapshotConfirm'),
            onConfirm: () => saveSnapshotPayload(payload, existing, adjustments)
        });
        return;
    }

    saveSnapshotPayload(payload, existing, adjustments);
}

function saveSnapshotPayload(payload, existing, adjustments = []) {
    adjustments.forEach(({ snapshot, delta }) => {
        snapshot.totalValue = Number((Number(snapshot.totalValue) + delta).toFixed(2));
    });

    if (state.editingSnapshotId) {
        state.snapshots = state.snapshots.map(snapshot => {
            if (snapshot.id !== state.editingSnapshotId) return snapshot;
            return { ...snapshot, ...payload };
        });
        if (existing) state.snapshots = state.snapshots.filter(snapshot => snapshot.id !== existing.id);
        showFormMessage(t('snapshotUpdated'));
    } else if (existing) {
        Object.assign(existing, payload);
        showFormMessage(t('sameDaySnapshotOverwritten'));
    } else {
        state.snapshots.push({ id: createId('snapshot'), ...payload });
        showFormMessage(t('snapshotSaved'));
    }
    if (adjustments.length > 0) showFormMessage(t('laterSnapshotsAdjusted', { count: adjustments.length }));

    state.selectedAccountId = payload.accountId;
    state.activeView = 'assetData';
    state.assetDataAction = 'snapshot';
    state.assetDataMaintenanceOpen = false;
    resetSnapshotForm();
    closeAssetDialog('snapshot');
    saveSnapshots(state.snapshots);
    persistPreferences();
    renderApp();
}

function editSnapshot(snapshotId) {
    const snapshot = state.snapshots.find(item => item.id === snapshotId);
    if (!snapshot) return;
    state.editingSnapshotId = snapshotId;
    state.selectedAccountId = snapshot.accountId;
    state.activeView = 'assetData';
    state.assetDataAction = 'snapshot';
    state.assetDataMaintenanceOpen = true;
    renderApp();
    openAssetDialog('snapshot');
}

function deleteSnapshot(snapshotId) {
    const snapshot = state.snapshots.find(item => item.id === snapshotId);
    if (!snapshot) return;
    showConfirmDialog({
        eyebrow: 'Delete Snapshot',
        title: t('deleteSnapshotTitle'),
        description: t('deleteSnapshotDesc'),
        message: t('deleteSnapshotMessage', { date: snapshot.date }),
        detail: '',
        confirmLabel: t('deleteSnapshotConfirm'),
        danger: true,
        onConfirm: () => deleteSnapshotNow(snapshotId)
    });
}

function deleteSnapshotNow(snapshotId) {
    state.snapshots = state.snapshots.filter(item => item.id !== snapshotId);
    if (state.editingSnapshotId === snapshotId) state.editingSnapshotId = '';
    saveSnapshots(state.snapshots);
    showFormMessage(t('snapshotDeleted'));
    renderApp();
}

function handleDemoDataRequest() {
    closeMobileActionMenu();
    if (state.accounts.length > 0 || state.snapshots.length > 0) {
        showConfirmDialog({
            eyebrow: 'Demo Data',
            title: t('addDemoDataTitle'),
            description: t('addDemoDataDesc'),
            message: t('addDemoDataMessage'),
            detail: t('addDemoDataDetail'),
            confirmLabel: t('addDemoDataConfirm'),
            onConfirm: addDemoData
        });
        return;
    }
    addDemoData();
}

function addDemoData() {
    const now = new Date().toISOString();
    const demoAccounts = [
        { id: createId('account'), name: t('demoSteadyAccount'), currency: 'CNY', createdAt: now, updatedAt: now },
        { id: createId('account'), name: t('demoGrowthAccount'), currency: 'CNY', createdAt: now, updatedAt: now },
        { id: createId('account'), name: t('demoHkAccount'), currency: 'CNY', createdAt: now, updatedAt: now },
        { id: createId('account'), name: t('demoUsAccount'), currency: 'CNY', createdAt: now, updatedAt: now },
        { id: createId('account'), name: t('demoPensionAccount'), currency: 'CNY', createdAt: now, updatedAt: now },
        { id: createId('account'), name: t('demoTacticalAccount'), currency: 'CNY', createdAt: now, updatedAt: now }
    ];
    const [steady, growth, hk, us, pension, tactical] = demoAccounts;
    const demoSnapshots = buildDemoSnapshots([
        [steady.id, 100000, 0.006, 0.012, { 6: 10000, 12: 5000 }],
        [growth.id, 80000, 0.011, 0.035, { 5: 20000, 13: 20000 }],
        [hk.id, 60000, 0.004, 0.028, { 8: 5000 }],
        [us.id, 120000, 0.009, 0.022, { 10: 10000 }],
        [pension.id, 50000, 0.005, 0.009, { 2: 2000, 5: 2000, 8: 2000, 11: 2000, 14: 2000, 17: 2000 }],
        [tactical.id, 70000, 0.007, 0.05, { 7: -8000, 14: 10000 }]
    ]);
    const demoHoldings = [
        [steady.id, '510300', t('demoCsi300Etf'), 'fund', 'Fund', 18000, 4.25, 4.42],
        [steady.id, '019547', t('demoShortBondFund'), 'fund', 'Fund', 30000, 1.03, 1.05],
        [steady.id, '', t('demoAccountCash'), 'cash', 'Cash', 1, 15000, 15000],
        [growth.id, '600519', t('demoMoutai'), 'stock', 'CN', 30, 1550, 1680],
        [growth.id, '300750', t('demoCatl'), 'stock', 'CN', 200, 185, 205],
        [growth.id, '159919', t('demoCsi300Etf'), 'fund', 'Fund', 8000, 3.85, 4.12],
        [hk.id, '', t('demoHkCash'), 'cash', 'Cash', 1, 18000, 18000],
        [hk.id, '', t('demoHkTechFund'), 'other', 'Other', 1, 42000, 45100],
        [us.id, '', t('demoUsCash'), 'cash', 'Cash', 1, 28000, 28000],
        [us.id, '', t('demoUsIndexFund'), 'other', 'Other', 1, 102000, 116000],
        [pension.id, '017512', t('demoPensionFund'), 'fund', 'Fund', 42000, 1.08, 1.12],
        [tactical.id, '159915', t('demoChiNextEtf'), 'fund', 'Fund', 25000, 1.85, 1.76],
        [tactical.id, '', t('demoTacticalCash'), 'cash', 'Cash', 1, 18000, 18000]
    ].map(([accountId, symbol, name, assetClass, market, quantity, costPrice, currentPrice]) => ({
        // A few example stops: a trailing stop above cost, one below cost, the rest on the default estimate.
        stopPrice: { 600519: 1600, 300750: 178, 159915: 1.7 }[symbol] ?? null,
        id: createId('holding'),
        accountId,
        symbol,
        name,
        assetClass,
        market,
        quantity,
        costPrice,
        currentPrice,
        currency: 'CNY',
        priceSource: 'manual',
        priceUpdatedAt: now,
        asOfDate: demoSnapshotDate(0),
        note: ''
    }));

    state.accounts.push(...demoAccounts);
    state.snapshots.push(...demoSnapshots);
    state.holdings.push(...demoHoldings);
    // Example targets only when the user has none, so demo data never overwrites a real plan.
    if (!state.allocation.targets) {
        state.allocation = touchAllocation({ targets: { stock: 25, fund: 40, bond: 10, other: 15, cash: 10 } });
    }
    state.selectedAccountId = steady.id;
    state.selectedPeriod = '3M';
    state.activeView = 'assetData';
    state.assetDataAction = 'snapshot';
    persistAll();
    showFormMessage(t('demoDataAdded'));
    renderApp();
}

function buildDemoSnapshots(configs) {
    return configs.flatMap(([accountId, initialValue, monthlyReturn, volatility, flows]) => {
        let totalValue = initialValue;
        return Array.from({ length: 19 }, (_, index) => {
            const netFlow = flows[index] || 0;
            const returnRate = monthlyReturn + demoMonthlyVariation(index, volatility);
            if (index > 0) totalValue = Math.round(totalValue * (1 + returnRate) + netFlow);
            return {
                id: createId('snapshot'),
                accountId,
                date: demoSnapshotDate(18 - index),
                totalValue,
                netFlow,
                note: index === 0 ? t('initialRecord') : (netFlow > 0 ? t('additionalCapital') : (netFlow < 0 ? t('withdrawCapital') : ''))
            };
        });
    });
}

function demoMonthlyVariation(index, volatility) {
    const pattern = [0.45, -0.8, 0.3, 0.9, -0.4, 0.15, -0.65, 0.55, -0.2, 0.75, -0.5, 0.1];
    return pattern[index % pattern.length] * volatility;
}

function demoSnapshotDate(monthsAgo) {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - monthsAgo);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}-01`;
}

function exportData() {
    const payload = {
        app: 'pam',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        data: {
            accounts: state.accounts,
            snapshots: state.snapshots,
            holdings: state.holdings,
            allocation: state.allocation,
            preferences: {
                theme: state.theme,
                selectedAccountId: state.selectedAccountId,
                selectedPeriod: state.selectedPeriod,
                activeView: state.activeView,
                assetDataAction: state.assetDataAction,
                assetDataMaintenanceOpen: state.assetDataMaintenanceOpen,
                amountsHidden: state.amountsHidden,
                holdingFilters: state.holdingFilters,
                holdingSortKey: state.holdingSortKey,
                holdingSortOrder: state.holdingSortOrder,
                holdingView: state.holdingView,
                accountTrendView: state.accountTrendView,
                allocationRebalanceMode: state.allocationRebalanceMode,
                allocationScope: state.allocationScope,
                allocationDimension: state.allocationDimension,
                riskScope: state.riskScope,
                riskSettings: state.riskSettings,
                currentLang: state.currentLang
            }
        }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `pam-backup-${todayKey()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

function importData(event) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
        try {
            const parsed = JSON.parse(String(reader.result || ''));
            const data = parseImportPayload(parsed);
            if (!data) {
                showAppMessage(t('importInvalid'), true);
                return;
            }

            const hasCurrentData = state.accounts.length > 0 || state.snapshots.length > 0 || state.holdings.length > 0;
            const message = hasCurrentData
                ? t('importReplaceMessage')
                : t('importConfirmMessage');
            showConfirmDialog({
                eyebrow: 'Import Data',
                title: t('importBackupTitle'),
                description: hasCurrentData ? t('importReplaceDesc') : t('importBackupDesc'),
                message,
                detail: t('importBackupDetail', { accounts: data.accounts.length, snapshots: data.snapshots.length, holdings: data.holdings.length }),
                confirmLabel: t('importConfirm'),
                onConfirm: () => applyImportedData(data)
            });
        } catch (error) {
            showAppMessage(t('importParseFailed'), true);
        } finally {
            input.value = '';
        }
    };
    reader.onerror = () => {
        showAppMessage(t('importReadFailed'), true);
        input.value = '';
    };
    reader.readAsText(file, 'utf-8');
}

function applyImportedData(data) {
    state.accounts = data.accounts;
    state.snapshots = data.snapshots;
    state.holdings = data.holdings;
    state.allocation = data.allocation;
    state.theme = data.preferences.theme || state.theme;
    state.selectedPeriod = data.preferences.selectedPeriod || '3M';
    state.activeView = normalizeActiveView(data.preferences.activeView);
    state.assetDataAction = normalizeAssetDataAction(data.preferences.assetDataAction || (data.preferences.activeView === 'holdings' ? 'holding' : 'snapshot'));
    state.assetDataMaintenanceOpen = Boolean(data.preferences.assetDataMaintenanceOpen);
    state.amountsHidden = Boolean(data.preferences.amountsHidden);
    state.returnsChartOpen = data.preferences.returnsChartOpen === true;
    state.desktopFolded = normalizeDesktopFolded(data.preferences);
    state.accountTrendOpen = data.preferences.accountTrendOpen !== false;
    state.assetRecordOpen = data.preferences.assetRecordOpen !== false;
    state.comparisonOpen = data.preferences.comparisonOpen !== false;
    state.holdingsOpen = data.preferences.holdingsOpen !== false;
    state.currentLang = normalizeLang(data.preferences.currentLang || state.currentLang);
    state.holdingFilters = data.preferences.holdingFilters || { accountId: 'all', assetClass: 'all', market: 'all' };
    state.holdingSortKey = data.preferences.holdingSortKey || 'marketValue';
    state.holdingSortOrder = Number(data.preferences.holdingSortOrder) || -1;
    state.holdingView = normalizeHoldingView(data.preferences.holdingView);
    state.accountTrendView = normalizeAccountTrendView(data.preferences.accountTrendView);
    state.allocationRebalanceMode = normalizeRebalanceMode(data.preferences.allocationRebalanceMode);
    applyAllocationViewPreferences(data.preferences);
    state.selectedAccountId = resolveSelectedAccount(data.preferences.selectedAccountId);
    applyRiskPreferences(data.preferences);
    state.selectedHighlightAccountId = '';
    state.editingSnapshotId = '';
    state.editingHoldingId = '';
    applyTheme(state.theme);
    persistAll();
    renderApp();
    showAppMessage(t('importDone', { accounts: state.accounts.length, snapshots: state.snapshots.length, holdings: state.holdings.length }));
}

function parseImportPayload(payload) {
    if (!payload || payload.app !== 'pam' || payload.schemaVersion !== 1 || !payload.data) return null;
    const accounts = Array.isArray(payload.data.accounts) ? payload.data.accounts.map(normalizeImportedAccount).filter(Boolean) : [];
    const accountIds = new Set(accounts.map(account => account.id));
    const snapshots = Array.isArray(payload.data.snapshots)
        ? payload.data.snapshots.map(normalizeImportedSnapshot).filter(snapshot => snapshot && accountIds.has(snapshot.accountId))
        : [];
    const holdings = Array.isArray(payload.data.holdings)
        ? payload.data.holdings.map(normalizeImportedHolding).filter(holding => holding && accountIds.has(holding.accountId))
        : [];
    const preferences = payload.data.preferences && typeof payload.data.preferences === 'object' ? payload.data.preferences : {};
    // Backups made before allocation existed import with every account included.
    const allocation = normalizeAllocation(payload.data.allocation, accountIds);
    return { accounts, snapshots, holdings, allocation, preferences };
}

function normalizeImportedAccount(account) {
    if (!account || typeof account !== 'object') return null;
    const id = String(account.id || '').trim();
    const name = String(account.name || '').trim();
    if (!id || !name) return null;
    return {
        id,
        name,
        currency: 'CNY',
        createdAt: account.createdAt || new Date().toISOString(),
        updatedAt: account.updatedAt || account.createdAt || new Date().toISOString()
    };
}

function normalizeImportedSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const id = String(snapshot.id || '').trim();
    const accountId = String(snapshot.accountId || '').trim();
    const date = String(snapshot.date || '').trim();
    const totalValue = Number(snapshot.totalValue);
    const netFlow = Number(snapshot.netFlow);
    if (!id || !accountId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    if (!Number.isFinite(totalValue) || totalValue < 0 || !Number.isFinite(netFlow)) return null;
    return {
        id,
        accountId,
        date,
        totalValue,
        netFlow,
        note: String(snapshot.note || '').trim(),
        ...(['holdings', 'auto'].includes(snapshot.source) ? { source: snapshot.source } : {})
    };
}

function normalizeImportedHolding(holding) {
    if (!holding || typeof holding !== 'object') return null;
    const id = String(holding.id || '').trim();
    const accountId = String(holding.accountId || '').trim();
    const name = String(holding.name || '').trim();
    const quantity = Number(holding.quantity);
    const costPrice = Number(holding.costPrice);
    const currentPrice = Number(holding.currentPrice);
    if (!id || !accountId || !name) return null;
    if (![quantity, costPrice, currentPrice].every(Number.isFinite) || quantity < 0 || costPrice < 0 || currentPrice < 0) return null;
    return {
        id,
        accountId,
        symbol: String(holding.symbol || '').trim(),
        name,
        assetClass: ['stock', 'fund', 'bond', 'cash', 'other'].includes(holding.assetClass) ? holding.assetClass : 'other',
        market: ['CN', 'Fund', 'Cash', 'Other'].includes(holding.market) ? holding.market : 'Other',
        quantity,
        costPrice,
        currentPrice,
        currency: 'CNY',
        priceSource: holding.priceSource === 'quote' ? 'quote' : 'manual',
        priceUpdatedAt: holding.priceUpdatedAt || '',
        asOfDate: holding.asOfDate || todayKey(),
        note: String(holding.note || '').trim(),
        // Always present (null when unset) so the cloud can tell "cleared" from a client that predates stops.
        stopPrice: holding.assetClass === 'cash' ? null : normalizeStopPrice(holding.stopPrice)
    };
}

function updateHoldingFilter(key, value) {
    state.holdingFilters = { ...state.holdingFilters, [key]: value };
    if (key === 'accountId' && value !== 'all') state.selectedAccountId = value;
    persistPreferences();
    renderApp();
}

function saveHolding(payload) {
    const validationError = validateHolding(payload);
    if (validationError) {
        showHoldingMessage(validationError, true);
        return;
    }

    const now = new Date().toISOString();
    if (state.editingHoldingId) {
        // Changing the price or its valuation date by hand makes the price manual again; editing only
        // quantity, cost, or name keeps a quoted price and its quote time.
        state.holdings = state.holdings.map(holding => {
            if (holding.id !== state.editingHoldingId) return holding;
            const repriced = Number(payload.currentPrice) !== Number(holding.currentPrice) || payload.asOfDate !== holding.asOfDate;
            return repriced
                ? { ...holding, ...payload, currency: 'CNY', priceSource: 'manual', priceUpdatedAt: now }
                : { ...holding, ...payload, currency: 'CNY', priceSource: holding.priceSource || 'manual', priceUpdatedAt: holding.priceUpdatedAt || now };
        });
        showHoldingMessage(t('holdingUpdated'));
    } else {
        state.holdings.push({
            id: createId('holding'),
            ...payload,
            currency: 'CNY',
            priceSource: 'manual',
            priceUpdatedAt: now
        });
        showHoldingMessage(t('holdingSaved'));
    }

    state.selectedAccountId = payload.accountId;
    state.assetDataAction = 'holding';
    state.assetDataMaintenanceOpen = false;
    resetHoldingForm();
    closeAssetDialog('holding');
    saveHoldings(state.holdings);
    persistPreferences();
    renderApp();
}

function editHolding(holdingId) {
    const holding = state.holdings.find(item => item.id === holdingId);
    if (!holding) return;
    state.editingHoldingId = holdingId;
    state.selectedAccountId = holding.accountId;
    state.activeView = 'assetData';
    state.assetDataAction = 'holding';
    state.assetDataMaintenanceOpen = true;
    renderApp();
    openAssetDialog('holding');
}

function deleteHolding(holdingId) {
    const holding = state.holdings.find(item => item.id === holdingId);
    if (!holding) return;
    const accountName = state.accounts.find(account => account.id === holding.accountId)?.name || t('currentAccount');
    const identifier = holding.symbol ? `（${holding.symbol}）` : '';
    showConfirmDialog({
        eyebrow: 'Delete Holding',
        title: t('deleteHoldingTitle'),
        description: t('holdingBelongsTo', { account: accountName }),
        message: t('deleteHoldingMessage', { name: holding.name, identifier }),
        detail: t('deleteHoldingDetail'),
        confirmLabel: t('deleteHoldingConfirm'),
        danger: true,
        onConfirm: () => deleteHoldingNow(holdingId)
    });
}

function deleteHoldingNow(holdingId) {
    state.holdings = state.holdings.filter(item => item.id !== holdingId);
    if (state.editingHoldingId === holdingId) state.editingHoldingId = '';
    saveHoldings(state.holdings);
    showHoldingMessage(t('holdingDeleted'));
    renderApp();
}

function sortHoldings(sortKey) {
    if (state.holdingSortKey === sortKey) {
        state.holdingSortOrder *= -1;
    } else {
        state.holdingSortKey = sortKey;
        state.holdingSortOrder = ['name', 'accountName', 'assetClass', 'priceUpdatedAt'].includes(sortKey) ? 1 : -1;
    }
    renderApp();
}

async function refreshHoldingQuotes() {
    if (quoteRefreshInProgress) return;
    state.assetDataAction = 'holding';
    const supported = state.holdings.filter(holding => ['CN', 'Fund'].includes(holding.market) && holding.symbol);
    if (supported.length === 0) {
        showAppMessage(t('noRefreshableHoldings'), true);
        return;
    }

    try {
        quoteRefreshInProgress = true;
        setQuoteRefreshState(true);
        const data = await fetchQuotes(supported);
        const quoteMap = new Map((data.quotes || []).map(quote => [`${quote.market}:${quote.symbol}`, quote]));
        const failedKeys = new Set(data.failedItems || []);
        let updatedCount = 0;
        state.holdings = state.holdings.map(holding => {
            const key = `${holding.market}:${holding.symbol}`;
            const quote = quoteMap.get(key);
            if (!quote || !Number.isFinite(Number(quote.price))) {
                if (supported.some(item => item.id === holding.id)) failedKeys.add(key);
                return holding;
            }
            updatedCount += 1;
            return {
                ...holding,
                name: quote.name || holding.name,
                currentPrice: Number(quote.price),
                priceSource: 'quote',
                priceUpdatedAt: quote.quoteTime || data.updatedAt || new Date().toISOString(),
                asOfDate: todayKey()
            };
        });
        saveHoldings(state.holdings);
        renderApp();
        const failedHoldings = supported.filter(holding => failedKeys.has(`${holding.market}:${holding.symbol}`));
        const message = formatQuoteRefreshMessage(updatedCount, failedHoldings);
        showAppMessage(message, failedHoldings.length > 0, failedHoldings.length > 0 ? t('quotesRefreshPartialTitle') : t('quotesRefreshSuccessTitle'));
    } catch (error) {
        showAppMessage(t('quotesRefreshFailed'), true, t('quotesRefreshFailedTitle'));
    } finally {
        quoteRefreshInProgress = false;
        setQuoteRefreshState(false);
    }
}

function formatQuoteRefreshMessage(updatedCount, failedHoldings) {
    const failedNames = failedHoldings.map(formatHoldingIdentifier);
    const detail = failedNames.length > 0
        ? t('quotesFailedDetail', { items: failedNames.join('、') })
        : '';
    return `${t('quotesRefreshed', { updated: updatedCount, failed: failedNames.length })}${detail ? ` ${detail}` : ''}`;
}

function formatHoldingIdentifier(holding) {
    const symbol = holding.symbol ? ` ${holding.symbol}` : '';
    return `${holding.name || holding.symbol || '-'}${symbol}`;
}

function showAppMessage(message, isError = false, title = '') {
    const wrap = document.getElementById('appMessage');
    const titleEl = document.getElementById('appMessageTitle');
    const textEl = document.getElementById('appMessageText');
    if (!wrap || !titleEl || !textEl) return;
    titleEl.textContent = title || (isError ? t('messageErrorTitle') : t('messageTitle'));
    textEl.textContent = message || '';
    wrap.hidden = false;
    wrap.classList.toggle('error', Boolean(isError));
    clearTimeout(appMessageTimer);
    appMessageTimer = setTimeout(closeAppMessage, isError ? 14000 : 9000);
}

function closeAppMessage() {
    const wrap = document.getElementById('appMessage');
    if (wrap) wrap.hidden = true;
    clearTimeout(appMessageTimer);
    appMessageTimer = null;
}

function setQuoteRefreshState(isRefreshing) {
    const buttons = [
        document.getElementById('refreshQuotesBtn'),
        document.querySelector('[data-context-command="refresh-quotes"]')
    ];
    buttons.forEach(button => {
        if (!button) return;
        button.disabled = isRefreshing;
        button.classList.toggle('is-loading', isRefreshing);
        button.setAttribute('aria-busy', String(isRefreshing));
    });
}

function setSnapshotGenerationState(isGenerating) {
    const buttons = [
        document.getElementById('generateSnapshotsBtn'),
        document.querySelector('[data-context-command="generate-snapshot"]')
    ];
    buttons.forEach(button => {
        if (!button) return;
        button.disabled = isGenerating;
        button.classList.toggle('is-loading', isGenerating);
        button.setAttribute('aria-busy', String(isGenerating));
    });
}

function validateHolding(payload) {
    if (!payload.accountId) return t('holdingAccountRequired');
    if (!payload.name) return t('holdingNameRequired');
    if (![payload.quantity, payload.costPrice, payload.currentPrice].every(Number.isFinite)) return t('holdingNumbersRequired');
    if (payload.quantity < 0 || payload.costPrice < 0 || payload.currentPrice < 0) return t('holdingNumbersPositive');
    if (payload.stopPrice !== null && payload.stopPrice !== undefined && !(Number.isFinite(payload.stopPrice) && payload.stopPrice > 0)) return t('riskStopInvalid');
    return '';
}

function validateSnapshot(payload) {
    if (!payload.accountId) return t('snapshotAccountRequired');
    if (!payload.date) return t('dateRequired');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.date)) return t('invalidDate');
    if (!Number.isFinite(payload.totalValue) || payload.totalValue <= 0) return t('totalValuePositive');
    if (!Number.isFinite(payload.netFlow)) return t('netFlowNumber');
    return '';
}

async function generateSnapshotsFromHoldings() {
    if (snapshotGenerationInProgress) return;
    state.assetDataAction = 'snapshot';
    openSnapshotGenerateDialog();
}

function openSnapshotGenerateDialog() {
    closeMobileActionMenu();
    const dialog = document.getElementById('snapshotGenerateDialog');
    const form = document.getElementById('snapshotGenerateForm');
    if (!dialog || !form) return;
    pendingSnapshotGeneration = null;
    form.reset();
    const defaultOption = form.querySelector('input[name="snapshotDateOption"][value="1"]');
    if (defaultOption) defaultOption.checked = true;
    renderSnapshotGeneratePreview();
    showSnapshotGenerateMessage(t('snapshotGenerateInitial'));
    setSnapshotGenerateConfirmVisible(false);
    if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else if (!dialog.open) {
        dialog.setAttribute('open', '');
    }
}

function closeSnapshotGenerateDialog() {
    const dialog = document.getElementById('snapshotGenerateDialog');
    pendingSnapshotGeneration = null;
    setSnapshotGenerateConfirmVisible(false);
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

async function handleSnapshotGeneratePreview(event) {
    event.preventDefault();
    if (snapshotGenerationInProgress) return;

    try {
        snapshotGenerationInProgress = true;
        setSnapshotGenerationState(true);
        const previousDate = pendingSnapshotGeneration?.date || '';
        const previousFlows = readTypedSnapshotGenerateFlows();
        pendingSnapshotGeneration = null;
        setSnapshotGenerateConfirmVisible(false);

        const normalizedOption = getSelectedSnapshotDateOption();

        showHoldingMessage(t('calculatingSnapshot'));
        showSnapshotGenerateMessage(t('fetchingSnapshotPreview'));
        let valuation;
        try {
            valuation = await buildSnapshotValuation(normalizedOption);
        } catch (error) {
            const message = error.message || t('snapshotValuationFailed');
            showHoldingMessage(message, true);
            showFormMessage(message, true);
            showSnapshotGenerateMessage(message, true);
            return;
        }
        const accountIds = state.accounts.map(account => account.id);
        const rows = accountIds
            .map(accountId => {
                const account = state.accounts.find(item => item.id === accountId);
                const totalValue = getAccountHoldingMarketValue(state.holdings, accountId, valuation.priceByHoldingId);
                return { account, accountId, totalValue };
            })
            .filter(row => row.account && row.totalValue > 0);

        if (rows.length === 0) {
            showHoldingMessage(t('noSnapshotMarketValue'), true);
            showFormMessage(t('noSnapshotMarketValue'), true);
            showSnapshotGenerateMessage(t('noSnapshotMarketValue'), true);
            return;
        }

        const date = valuation.date;
        const typedFlows = date === previousDate ? previousFlows : new Map();
        const dateLabel = normalizedOption === '1' ? t('previousTradingDay') : t('today');
        const existingCount = rows.filter(row => state.snapshots.some(snapshot => snapshot.accountId === row.accountId && snapshot.date === date)).length;

        pendingSnapshotGeneration = { date, dateLabel, rows, valuation, existingCount, typedFlows };
        renderSnapshotGeneratePreview(pendingSnapshotGeneration);
        showSnapshotGenerateMessage(t('snapshotPreviewGenerated'));
        setSnapshotGenerateConfirmVisible(true);
    } finally {
        snapshotGenerationInProgress = false;
        setSnapshotGenerationState(false);
    }
}

function confirmSnapshotGeneration() {
    if (!pendingSnapshotGeneration || snapshotGenerationInProgress) return;
    const { date, rows } = pendingSnapshotGeneration;
    const netFlowByAccountId = readSnapshotGenerateFlows(rows);
    if (!netFlowByAccountId) {
        showSnapshotGenerateMessage(t('netFlowNumber'), true);
        return;
    }

    rows.forEach(row => {
        const existing = state.snapshots.find(item => item.accountId === row.accountId && item.date === date);
        const snapshot = {
            id: createId('snapshot'),
            accountId: row.accountId,
            date,
            totalValue: Number(row.totalValue.toFixed(2)),
            netFlow: netFlowByAccountId.get(row.accountId),
            note: existing?.note || t('generatedByHoldings'),
            source: 'holdings'
        };
        if (existing) {
            Object.assign(existing, { ...snapshot, id: existing.id });
        } else {
            state.snapshots.push(snapshot);
        }
    });

    state.selectedAccountId = rows[0].accountId;
    state.activeView = 'assetData';
    state.assetDataAction = 'snapshot';
    saveSnapshots(state.snapshots);
    persistPreferences();
    renderApp();
    closeSnapshotGenerateDialog();
    showAppMessage(t('generatedSnapshots', { count: rows.length }));
}

function readSnapshotGenerateFlows(rows) {
    const netFlowByAccountId = new Map();
    const inputs = [...document.querySelectorAll('[data-generate-flow-account]')];
    for (const row of rows) {
        const input = inputs.find(item => item.dataset.generateFlowAccount === row.accountId);
        const netFlow = Number(input?.value || 0);
        if (!Number.isFinite(netFlow)) return null;
        netFlowByAccountId.set(row.accountId, Number(netFlow.toFixed(2)));
    }
    return netFlowByAccountId;
}

// Recalculating rebuilds the preview, so carry over flows the user already typed.
function readTypedSnapshotGenerateFlows() {
    return new Map([...document.querySelectorAll('[data-generate-flow-account]')]
        .map(input => [input.dataset.generateFlowAccount, input.value]));
}

function getSelectedSnapshotDateOption() {
    return document.querySelector('input[name="snapshotDateOption"]:checked')?.value || '1';
}

function setSnapshotGenerateConfirmVisible(isVisible) {
    document.getElementById('snapshotGenerateConfirmBtn')?.classList.toggle('hidden', !isVisible);
    const calculateBtn = document.getElementById('snapshotGenerateCalculateBtn');
    if (calculateBtn) calculateBtn.textContent = isVisible ? t('recalculate') : t('calculateSnapshot');
}

function showSnapshotGenerateMessage(message, isError = false) {
    const el = document.getElementById('snapshotGenerateMessage');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', Boolean(isError));
}

function renderSnapshotGeneratePreview(generation = null) {
    const wrap = document.getElementById('snapshotGeneratePreview');
    if (!wrap) return;
    if (!generation) {
        wrap.innerHTML = `<div class="preview-empty">${t('snapshotPreviewEmpty')}</div>`;
        return;
    }

    const { date, dateLabel, rows, valuation, existingCount, typedFlows = new Map() } = generation;
    const totalValue = rows.reduce((sum, row) => sum + row.totalValue, 0);
    const warnings = [];
    if (existingCount > 0) warnings.push(t('sameDayOverwriteWarning', { count: existingCount }));
    if (valuation.fallbackCount > 0) warnings.push(t('manualPriceWarning', { count: valuation.fallbackCount }));
    if (valuation.failedCount > 0) warnings.push(t('quoteFailedWarning', { count: valuation.failedCount }));
    if (valuation.dateFallback) warnings.push(t('dateFallbackWarning'));
    wrap.innerHTML = `
        <div class="snapshot-preview-hero">
            <div><span>${t('snapshotDateLabel')}</span><strong>${date}</strong><small>${dateLabel} · ${valuation.description}</small></div>
            <div><span>${t('accountScope')}</span><strong>${t('accountsCount', { count: rows.length })}</strong><small>${t('generateNetFlowHint')}</small></div>
            <div><span>${t('totalMarketValue')}</span><strong>${formatPreviewCurrency(totalValue)}</strong><small>${t('basedOnHoldingQuantity')}</small></div>
        </div>
        <div class="snapshot-preview-warning${warnings.length === 0 ? ' ready' : ''}">
            ${warnings.length === 0 ? t('valuationReady') : warnings.join('; ')}
        </div>
        <div class="snapshot-preview-accounts">
            ${rows.map(row => `
                <div>
                    <span>${escapePreviewText(row.account.name)}</span>
                    <strong>${formatPreviewCurrency(row.totalValue)}</strong>
                    <label class="snapshot-preview-flow">
                        <small>${t('netFlow')}</small>
                        <input type="number" inputmode="decimal" step="0.01" value="${escapePreviewText(typedFlows.get(row.accountId) ?? getSameDaySnapshotFlow(row.accountId, date))}" data-generate-flow-account="${escapePreviewText(row.accountId)}" placeholder="${escapePreviewText(t('netFlowPlaceholder'))}">
                    </label>
                </div>
            `).join('')}
        </div>
    `;
}

// Regenerating over a same-day snapshot keeps its recorded flow unless the user edits it here.
function getSameDaySnapshotFlow(accountId, date) {
    const existing = state.snapshots.find(snapshot => snapshot.accountId === accountId && snapshot.date === date);
    const netFlow = Number(existing?.netFlow);
    return Number.isFinite(netFlow) ? netFlow : 0;
}

function formatPreviewCurrency(value) {
    return formatCurrency(value, state.amountsHidden);
}

function escapePreviewText(value) {
    return escapeHtml(value);
}

async function buildSnapshotValuation(dateOption) {
    const priceByHoldingId = new Map();
    const supported = state.holdings.filter(holding => ['CN', 'Fund'].includes(holding.market) && holding.symbol);
    const quoteByKey = new Map();
    const referenceFundQuoteByKey = new Map();
    let failedCount = 0;
    let dateReferenceFailed = false;

    if (supported.length > 0) {
        try {
            const data = await fetchQuotes(supported);
            (data.quotes || []).forEach(quote => quoteByKey.set(`${quote.market}:${quote.symbol}`, quote));
            failedCount = (data.failedItems || []).length;
        } catch (error) {
            failedCount = supported.length;
            if (dateOption === '1') {
                throw new Error(t('previousDayQuotesFailed'));
            }
            showHoldingMessage(t('snapshotQuoteFallback'), true);
        }
    }

    if (dateOption === '1') {
        try {
            const data = await fetchQuotes(SNAPSHOT_DATE_REFERENCE_FUNDS);
            (data.quotes || []).forEach(quote => referenceFundQuoteByKey.set(`${quote.market}:${quote.symbol}`, quote));
        } catch (error) {
            referenceFundQuoteByKey.clear();
            dateReferenceFailed = true;
        }
    }

    const dateResult = resolveSnapshotDate(dateOption, referenceFundQuoteByKey);
    let fallbackCount = 0;
    state.holdings.forEach(holding => {
        const quote = quoteByKey.get(`${holding.market}:${holding.symbol}`);
        const valuationPrice = resolveSnapshotPrice(holding, quote, dateOption, dateResult.date);
        if (valuationPrice.price === null) return;
        priceByHoldingId.set(holding.id, valuationPrice.price);
        if (valuationPrice.isFallback) fallbackCount += 1;
    });

    return {
        date: dateResult.date,
        dateSource: dateResult.source,
        dateFallback: dateResult.isFallback,
        dateReferenceFailed,
        priceByHoldingId,
        fallbackCount,
        failedCount,
        description: dateOption === '1' ? t('previousDayValuationDesc') : t('todayValuationDesc')
    };
}

function resolveSnapshotDate(dateOption, quoteByKey) {
    if (dateOption !== '1') return { date: todayKey(), source: 'today', isFallback: false };

    const referenceDate = resolveReferenceNavDate(quoteByKey);
    if (referenceDate) return { date: referenceDate, source: 'reference-fund-nav-date', isFallback: false };

    return { date: previousTradingDayKey(), source: 'local-previous-trading-day', isFallback: true };
}

function previousTradingDayKey() {
    const date = new Date();
    date.setDate(date.getDate() - 1);
    while ([0, 6].includes(date.getDay())) {
        date.setDate(date.getDate() - 1);
    }
    return formatDateKey(date);
}

function formatDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function resolveSelectedAccount(accountId) {
    if (state.accounts.some(account => account.id === accountId)) return accountId;
    return state.accounts[0]?.id || '';
}

function syncSelectedHoldingFilter() {
    const selected = resolveSelectedAccount(state.selectedAccountId);
    if (!selected) return;
    state.holdingFilters = { ...state.holdingFilters, accountId: selected };
}

function showConfirmDialog({ eyebrow = 'Confirm', title = t('confirmTitle'), description = t('confirmDesc'), message = t('confirmMessage'), detail = '', confirmLabel = t('confirm'), danger = false, requireText = '', requireTextLabel = '', onConfirm }) {
    const dialog = document.getElementById('confirmDialog');
    if (!dialog || typeof onConfirm !== 'function') return;

    document.getElementById('confirmDialogEyebrow').textContent = eyebrow;
    document.getElementById('confirmDialogTitle').textContent = title;
    document.getElementById('confirmDialogDescription').textContent = description;
    document.getElementById('confirmDialogMessage').textContent = message;
    const detailEl = document.getElementById('confirmDialogDetail');
    detailEl.textContent = detail;
    detailEl.classList.toggle('hidden', !detail);
    const confirmBtn = document.getElementById('confirmDialogConfirmBtn');
    confirmBtn.textContent = confirmLabel;
    confirmBtn.classList.toggle('danger-btn', danger);
    pendingConfirmText = requireText ? String(requireText).trim() : '';
    document.getElementById('confirmDialogInputWrap').classList.toggle('hidden', !pendingConfirmText);
    document.getElementById('confirmDialogInputLabel').textContent = requireTextLabel;
    document.getElementById('confirmDialogInput').value = '';
    pendingConfirmAction = onConfirm;
    updateConfirmDialogGate();

    if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else if (!dialog.open) {
        dialog.setAttribute('open', '');
    }
    // Dangerous dialogs start on Cancel so a stray Enter does not delete; typed confirmations start in the input.
    const cancelBtn = dialog.querySelector('.confirm-dialog-actions [data-confirm-cancel]');
    const focusTarget = pendingConfirmText ? document.getElementById('confirmDialogInput') : (danger ? cancelBtn : confirmBtn);
    requestAnimationFrame(() => focusTarget?.focus());
}

// Enables the confirm button only when a typed confirmation matches exactly (after trimming).
function updateConfirmDialogGate() {
    const confirmBtn = document.getElementById('confirmDialogConfirmBtn');
    const input = document.getElementById('confirmDialogInput');
    if (!confirmBtn || !input) return;
    confirmBtn.disabled = Boolean(pendingConfirmText) && input.value.trim() !== pendingConfirmText;
}

function closeConfirmDialog() {
    pendingConfirmAction = null;
    pendingConfirmText = '';
    const input = document.getElementById('confirmDialogInput');
    if (input) input.value = '';
    const dialog = document.getElementById('confirmDialog');
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

function runPendingConfirmAction() {
    const action = pendingConfirmAction;
    if (pendingConfirmText && document.getElementById('confirmDialogInput')?.value.trim() !== pendingConfirmText) return;
    closeConfirmDialog();
    if (typeof action === 'function') action();
}

function normalizeActiveView(view) {
    if (view === 'data' || view === 'holdings' || view === 'assetData') return 'assetData';
    if (view === 'allocation') return 'allocation';
    if (view === 'risk') return 'risk';
    return 'analysis';
}

function normalizeAssetDataAction(action) {
    return action === 'holding' ? 'holding' : 'snapshot';
}

function normalizeLang(lang) {
    return lang === 'en' ? 'en' : 'zh';
}

function persistAll() {
    saveAccounts(state.accounts);
    saveSnapshots(state.snapshots);
    saveHoldings(state.holdings);
    saveAllocation(state.allocation);
    persistPreferences();
}

function persistPreferences() {
    savePreferences(getCurrentPreferences());
}

function getCurrentPreferences() {
    return {
        theme: state.theme,
        selectedAccountId: state.selectedAccountId,
        selectedPeriod: state.selectedPeriod,
        activeView: state.activeView,
        assetDataAction: state.assetDataAction,
        assetDataMaintenanceOpen: state.assetDataMaintenanceOpen,
        amountsHidden: state.amountsHidden,
        holdingFilters: state.holdingFilters,
        holdingSortKey: state.holdingSortKey,
        holdingSortOrder: state.holdingSortOrder,
        holdingView: state.holdingView,
        accountTrendView: state.accountTrendView,
        allocationRebalanceMode: state.allocationRebalanceMode,
        allocationScope: state.allocationScope,
        allocationDimension: state.allocationDimension,
        riskScope: state.riskScope,
        riskSettings: state.riskSettings,
        returnsChartOpen: state.returnsChartOpen,
        desktopFolded: state.desktopFolded,
        accountTrendOpen: state.accountTrendOpen,
        assetRecordOpen: state.assetRecordOpen,
        comparisonOpen: state.comparisonOpen,
        holdingsOpen: state.holdingsOpen,
        currentLang: state.currentLang
    };
}

function getCloudSyncData() {
    return {
        accounts: state.accounts,
        snapshots: state.snapshots,
        holdings: state.holdings,
        allocation: state.allocation,
        preferences: getCurrentPreferences()
    };
}

function applyCloudData(data) {
    const normalized = parseImportPayload({ app: 'pam', schemaVersion: 1, data });
    if (!normalized) return;
    state.accounts = normalized.accounts;
    state.snapshots = normalized.snapshots;
    state.holdings = normalized.holdings;
    state.allocation = normalized.allocation;
    const preferences = normalized.preferences;
    state.theme = preferences.theme || 'light';
    state.selectedPeriod = preferences.selectedPeriod || '3M';
    state.activeView = normalizeActiveView(preferences.activeView);
    state.assetDataAction = normalizeAssetDataAction(preferences.assetDataAction);
    state.assetDataMaintenanceOpen = false;
    state.amountsHidden = Boolean(preferences.amountsHidden);
    state.returnsChartOpen = preferences.returnsChartOpen === true;
    state.desktopFolded = normalizeDesktopFolded(preferences);
    state.accountTrendOpen = preferences.accountTrendOpen !== false;
    state.assetRecordOpen = preferences.assetRecordOpen !== false;
    state.comparisonOpen = preferences.comparisonOpen !== false;
    state.holdingsOpen = preferences.holdingsOpen !== false;
    state.currentLang = normalizeLang(preferences.currentLang);
    state.holdingFilters = preferences.holdingFilters || { accountId: 'all', assetClass: 'all', market: 'all' };
    state.holdingSortKey = preferences.holdingSortKey || 'marketValue';
    state.holdingSortOrder = Number(preferences.holdingSortOrder) || -1;
    state.holdingView = normalizeHoldingView(preferences.holdingView);
    state.accountTrendView = normalizeAccountTrendView(preferences.accountTrendView);
    state.allocationRebalanceMode = normalizeRebalanceMode(preferences.allocationRebalanceMode);
    applyAllocationViewPreferences(preferences);
    state.selectedAccountId = resolveSelectedAccount(preferences.selectedAccountId);
    applyRiskPreferences(preferences);
    state.selectedHighlightAccountId = '';
    state.editingSnapshotId = '';
    state.editingHoldingId = '';
    applyTheme(state.theme);
    persistAll();
    renderApp();
}

function updateCloudSyncStatus(status) {
    cloudSyncStatus = status;
    if (status.code === 'unauthorized') {
        showAuthGate('登录已过期，请重新输入个人访问密钥。', true);
        return;
    }
    renderCloudSyncStatus();
}

function renderCloudSyncStatus() {
    const button = document.getElementById('cloudSyncStatus');
    if (!button) return;
    const labels = {
        connecting: t('cloudConnecting'),
        syncing: t('cloudSyncing'),
        pending: t('cloudPending'),
        synced: t('cloudSynced'),
        migration: t('cloudMigrationNeeded'),
        conflict: t('cloudConflict'),
        error: t('cloudSyncFailed'),
        unauthorized: t('cloudUnauthorized'),
        local: t('cloudLocalOnly')
    };
    const code = cloudSyncStatus.code || 'local';
    const label = labels[code] || labels.local;
    button.dataset.status = code;
    button.querySelector('span').textContent = label;
    button.title = cloudSyncStatus.detail || label;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-busy', String(code === 'connecting' || code === 'syncing'));
}

function handleCloudSyncStatusClick() {
    if (cloudSyncStatus.code === 'migration') {
        showCloudMigrationDialog();
        return;
    }
    if (cloudSyncStatus.code === 'conflict') {
        showCloudConflictDialog();
        return;
    }
    if (['error', 'local', 'unauthorized'].includes(cloudSyncStatus.code)) retryCloudSync();
}

function showCloudMigrationDialog() {
    if (!pendingCloudMigration) return;
    const hasCloudData = pendingCloudMigration.cloudHasData;
    showConfirmDialog({
        eyebrow: 'Cloud Sync',
        title: hasCloudData ? t('cloudDataFoundTitle') : t('cloudMigrationTitle'),
        description: hasCloudData ? t('cloudDataFoundDesc') : t('cloudMigrationDesc'),
        message: hasCloudData ? t('cloudUseCloudMessage') : t('cloudUploadLocalMessage'),
        detail: t('cloudMigrationDetail'),
        confirmLabel: hasCloudData ? t('cloudUseCloudConfirm') : t('cloudUploadConfirm'),
        onConfirm: () => {
            if (hasCloudData) pendingCloudMigration.useCloud();
            else pendingCloudMigration.uploadLocal();
            pendingCloudMigration = null;
        }
    });
}

function showCloudConflictDialog() {
    showConfirmDialog({
        eyebrow: 'Sync Conflict',
        title: t('cloudConflictTitle'),
        description: t('cloudConflictDesc'),
        message: t('cloudConflictMessage'),
        detail: t('cloudConflictDetail'),
        confirmLabel: t('cloudLoadLatest'),
        onConfirm: replaceWithLatestCloud
    });
}

function applyRiskPreferences(preferences) {
    state.riskSettings = normalizeRiskSettings(preferences?.riskSettings);
    state.riskScope = normalizeRiskScope(preferences?.riskScope);
}

function normalizeRiskScope(scope) {
    return scope && state.accounts.some(account => account.id === scope) ? scope : 'all';
}

// Scope is one account or all of them. Its NAV series is the share-based series of that account, or the
// combined portfolio series, so the peak and principal never count deposits as gains.
function currentRiskMetrics(allRows) {
    state.riskScope = normalizeRiskScope(state.riskScope);
    const scope = state.riskScope;
    const rows = allRows
        .filter(row => scope === 'all' || row.accountId === scope)
        .map(row => ({ ...row, stale: isStalePrice(row) }));
    let series = null;
    if (scope === 'all') {
        const portfolio = buildPortfolioMetrics(buildAccountMetrics(state.accounts, state.snapshots, 'ALL'));
        series = portfolio ? { points: portfolio.points } : null;
    } else {
        const account = state.accounts.find(item => item.id === scope);
        const result = account ? buildAccountSeries(account, state.snapshots) : null;
        series = result?.points ? result : null;
    }
    return buildRiskMetrics({ rows, series, settings: state.riskSettings });
}

function openDialog(id) {
    const dialog = document.getElementById(id);
    if (!dialog) return null;
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    else if (!dialog.open) dialog.setAttribute('open', '');
    return dialog;
}

function closeDialog(id) {
    const dialog = document.getElementById(id);
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
}

function riskStopHolding() {
    return state.holdings.find(holding => holding.id === state.editingStopHoldingId) || null;
}

function openRiskStopDialog(holdingId) {
    const holding = state.holdings.find(item => item.id === holdingId);
    if (!holding) return;
    state.editingStopHoldingId = holdingId;
    const stop = normalizeStopPrice(holding.stopPrice);
    document.getElementById('riskStopDesc').textContent = t('riskStopDesc', {
        name: holding.name,
        price: formatPrice(holding.currentPrice, holding.assetClass)
    });
    const input = document.getElementById('riskStopInput');
    input.value = stop === null ? '' : String(stop);
    document.getElementById('riskStopClearBtn').hidden = stop === null;
    document.getElementById('riskStopMessage').textContent = '';
    updateRiskStopPreview();
    openDialog('riskStopDialog');
    requestAnimationFrame(() => input.focus());
}

function readRiskStopInput() {
    const text = document.getElementById('riskStopInput').value.trim();
    if (text === '') return { value: null, valid: true };
    const num = Number(text);
    return { value: num, valid: Number.isFinite(num) && num > 0 };
}

function updateRiskStopPreview() {
    const holding = riskStopHolding();
    const preview = document.getElementById('riskStopPreview');
    if (!holding || !preview) return;
    const { value, valid } = readRiskStopInput();
    if (!valid) {
        preview.textContent = '';
        return;
    }
    if (value === null) {
        preview.textContent = t('riskStopPreviewDefault', { pct: state.riskSettings.defaultStopPct });
        return;
    }
    const quantity = Number(holding.quantity);
    const currentPrice = Number(holding.currentPrice);
    const position = buildPositionRisk({ ...holding, quantity, currentPrice, marketValue: quantity * currentPrice, stopPrice: value }, state.riskSettings);
    if (!position) {
        preview.textContent = '';
        return;
    }
    preview.textContent = position.triggered
        ? t('riskStopPreviewTriggered')
        : t('riskStopPreviewSet', {
            exposure: formatCurrency(position.exposure, state.amountsHidden),
            principal: formatCurrency(position.principalLoss, state.amountsHidden)
        });
}

function saveRiskStop(event) {
    event.preventDefault();
    const { value, valid } = readRiskStopInput();
    if (!valid) {
        document.getElementById('riskStopMessage').textContent = t('riskStopInvalid');
        return;
    }
    applyRiskStop(value);
    showAppMessage(value === null ? t('riskStopCleared') : t('riskStopSaved'));
}

function clearRiskStop() {
    applyRiskStop(null);
    showAppMessage(t('riskStopCleared'));
}

// Only the stop changes, so the price source and quote time stay as they are.
function applyRiskStop(stopPrice) {
    const id = state.editingStopHoldingId;
    state.holdings = state.holdings.map(holding => (holding.id === id ? { ...holding, stopPrice } : holding));
    state.editingStopHoldingId = '';
    closeDialog('riskStopDialog');
    saveHoldings(state.holdings);
    renderApp();
}

const RISK_SETTING_KEYS = ['principalLimit', 'drawdownLimit', 'defaultStopPct', 'riskPerTradePct'];

function fillRiskSettingsForm(settings) {
    const form = document.getElementById('riskSettingsForm');
    if (!form) return;
    RISK_SETTING_KEYS.forEach(key => {
        form.elements[key].value = settings[key];
    });
    document.getElementById('riskSettingsMessage').textContent = '';
}

function openRiskSettingsDialog() {
    fillRiskSettingsForm(state.riskSettings);
    openDialog('riskSettingsDialog');
}

// Out-of-range values are rejected rather than silently replaced by defaults.
function saveRiskSettings(event) {
    event.preventDefault();
    const form = event.target;
    const values = Object.fromEntries(RISK_SETTING_KEYS.map(key => [key, Number(form.elements[key].value)]));
    const normalized = normalizeRiskSettings(values);
    if (RISK_SETTING_KEYS.some(key => normalized[key] !== values[key])) {
        document.getElementById('riskSettingsMessage').textContent = t('riskSettingsInvalid');
        return;
    }
    state.riskSettings = normalized;
    closeDialog('riskSettingsDialog');
    persistPreferences();
    renderApp();
    showAppMessage(t('riskSettingsSaved'));
}

function createId(prefix) {
    if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

document.addEventListener('DOMContentLoaded', init);
