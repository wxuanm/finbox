// Pure allocation math and data rules. Keep this free of DOM, `state`, i18n, and local-date helpers:
// `functions/api/pam/[[path]].js` imports the normalizers to validate writes.

// Fixed display order with cash last, matching the holdings table. Rows never re-sort by weight,
// so a class stays in place as values move.
export const ALLOCATION_CLASSES = ['stock', 'fund', 'bond', 'other', 'cash'];

// The built-in dimension is the holding `assetClass`. Custom dimensions are user-defined sets of
// mutually exclusive categories; every custom dimension ends with an implicit `other` category that
// collects whatever is not assigned, so weights always sum to 100%.
export const ASSET_CLASS_DIMENSION = 'assetClass';
export const OTHER_CATEGORY = 'other';
export const ALL_SCOPE = 'all';
export const DIMENSION_LIMITS = Object.freeze({ dimensions: 5, categories: 12, name: 20, assignments: 5000, scopes: 201 });

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// One instrument across accounts: market and symbol. Holdings without a symbol (cash, manual entries)
// are keyed by their own id, since a shared name is no proof of the same instrument.
export function instrumentKey(row) {
    const symbol = String(row.symbol || '').trim().toUpperCase();
    return symbol ? `${row.market}:${symbol}` : `id:${row.id}`;
}

// Assignments are per account, so one instrument can sit in different categories in different accounts.
// A plain instrument key (no `|`) is the shared default written before per-account assignment; an
// `accountId|instrumentKey` entry overrides it for that account only.
export function assignmentKey(accountId, key) {
    return `${accountId}|${key}`;
}

// Category keys of a dimension in display order; `null` is the built-in asset-class dimension.
export function getDimensionKeys(dimension) {
    return dimension ? [...dimension.categories.map(category => category.id), OTHER_CATEGORY] : ALLOCATION_CLASSES;
}

// Maps a holding row to exactly one category key of the dimension.
export function buildCategorizer(dimension, assignments) {
    if (!dimension) return row => (ALLOCATION_CLASSES.includes(row.assetClass) ? row.assetClass : OTHER_CATEGORY);
    const ids = new Set(dimension.categories.map(category => category.id));
    const map = assignments?.[dimension.id] || {};
    return row => {
        const own = map[assignmentKey(row.accountId, instrumentKey(row))];
        if (own === OTHER_CATEGORY) return OTHER_CATEGORY;
        if (ids.has(own)) return own;
        const shared = map[instrumentKey(row)];
        return ids.has(shared) ? shared : OTHER_CATEGORY;
    };
}

// `rows` are normalized holdings (marketValue already computed) each carrying a boolean `stale`.
// Scope is either one account (`scopeAccountId`, exclusions ignored) or all accounts minus exclusions.
export function buildAllocationMetrics({
    accounts,
    snapshots,
    rows,
    excludedAccountIds = [],
    scopeAccountId = null,
    keys = ALLOCATION_CLASSES,
    categorize = buildCategorizer(null)
}) {
    const excluded = new Set(excludedAccountIds);
    const includedAccounts = scopeAccountId
        ? accounts.filter(account => account.id === scopeAccountId)
        : accounts.filter(account => !excluded.has(account.id));
    const includedIds = new Set(includedAccounts.map(account => account.id));
    const valuedRows = rows
        .filter(row => includedIds.has(row.accountId) && row.marketValue > 0)
        .map(row => {
            const category = categorize(row);
            return { ...row, category: keys.includes(category) ? category : OTHER_CATEGORY };
        });
    const latestSnapshotByAccount = latestSnapshots(snapshots);

    const totals = sumByKey(valuedRows, keys);
    const totalValue = sumValues(totals, keys);
    const classes = keys.map(key => ({
        key,
        value: totals[key],
        weight: totalValue > 0 ? totals[key] / totalValue * 100 : null,
        holdings: mergeInstruments(valuedRows.filter(row => row.category === key))
            .sort((a, b) => b.marketValue - a.marketValue)
            .map(row => ({ ...row, weight: row.marketValue / totalValue * 100 }))
    }));

    const accountMix = [];
    const missingAccounts = [];
    includedAccounts.forEach(account => {
        const accountRows = valuedRows.filter(row => row.accountId === account.id);
        if (accountRows.length > 0) {
            const accountTotals = sumByKey(accountRows, keys);
            const accountValue = sumValues(accountTotals, keys);
            accountMix.push({
                account,
                value: accountValue,
                classes: keys.map(key => ({
                    key,
                    value: accountTotals[key],
                    weight: accountTotals[key] / accountValue * 100
                }))
            });
            return;
        }
        // Without holdings a snapshot total has no class breakdown, so it only lowers coverage.
        const snapshot = latestSnapshotByAccount.get(account.id);
        if (snapshot && snapshot.totalValue > 0) {
            missingAccounts.push({ account, value: snapshot.totalValue, date: snapshot.date });
        }
    });

    const missingValue = missingAccounts.reduce((sum, item) => sum + item.value, 0);
    const staleValue = valuedRows.filter(row => row.stale).reduce((sum, row) => sum + row.marketValue, 0);

    return {
        includedCount: includedAccounts.length,
        totalValue,
        classes,
        accountMix,
        missingAccounts,
        missingValue,
        coverage: totalValue + missingValue > 0 ? totalValue / (totalValue + missingValue) * 100 : null,
        staleShare: totalValue > 0 ? staleValue / totalValue * 100 : null,
        staleCount: valuedRows.filter(row => row.stale).length
    };
}

// Every instrument held in any account, merged like the class rows, for the assignment dialog.
export function listInstruments(rows) {
    return mergeInstruments(rows.map(row => ({ ...row, marketValue: Math.max(0, Number(row.marketValue) || 0) })))
        .sort((a, b) => b.marketValue - a.marketValue || String(a.name).localeCompare(String(b.name)));
}

export const DEFAULT_BAND = Object.freeze({ absolute: 5, relative: 25 });
export const BAND_LIMITS = Object.freeze({ absolute: [0.5, 20], relative: [5, 100] });
// Targets are whole tenths; this tolerance absorbs float noise when summing them.
const TARGET_SUM_TOLERANCE = 0.01;

// Unknown account ids are dropped (when `accountIds` is given) so a deleted account never lingers in the
// exclusion list or the per-account plans. Top-level `targets`/`band` are the all-accounts asset-class
// plan, kept there so clients that predate dimensions still read and write it.
export function normalizeAllocation(value, accountIds = null) {
    const data = isPlainObject(value) ? value : {};
    const ids = Array.isArray(data.excludedAccountIds)
        ? [...new Set(data.excludedAccountIds.map(id => String(id || '').trim()).filter(Boolean))]
        : [];
    const dimensions = normalizeDimensions(data.dimensions);
    return {
        excludedAccountIds: accountIds ? ids.filter(id => accountIds.has(id)) : ids,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
        targets: normalizeTargets(data.targets),
        band: normalizeBand(data.band),
        dimensions,
        assignments: normalizeAssignments(data.assignments, dimensions),
        plans: normalizePlans(data.plans, dimensions, accountIds)
    };
}

// A broken target set becomes null rather than being repaired, so it never yields rebalancing amounts.
export function normalizeTargets(value, keys = ALLOCATION_CLASSES) {
    if (!isPlainObject(value)) return null;
    const targets = {};
    for (const key of keys) {
        const num = value[key];
        if (typeof num !== 'number' || !Number.isFinite(num) || num < 0 || num > 100) return null;
        if (Math.abs(Math.round(num * 10) - num * 10) > 1e-6) return null;
        targets[key] = Math.round(num * 10) / 10;
    }
    return isTargetSumValid(targets) ? targets : null;
}

export function isTargetSumValid(targets) {
    const sum = Object.values(targets).reduce((total, value) => total + (Number(value) || 0), 0);
    return Math.abs(sum - 100) <= TARGET_SUM_TOLERANCE;
}

export function normalizeBand(value) {
    const data = isPlainObject(value) ? value : {};
    const pick = (key) => {
        const num = data[key];
        const [min, max] = BAND_LIMITS[key];
        return typeof num === 'number' && Number.isFinite(num) && num >= min && num <= max ? num : DEFAULT_BAND[key];
    };
    return { absolute: pick('absolute'), relative: pick('relative') };
}

// Invalid or duplicate entries are dropped. Names are trimmed and unique (case-insensitive) per level.
export function normalizeDimensions(value) {
    if (!Array.isArray(value)) return [];
    const dimensions = [];
    const ids = new Set();
    const names = new Set();
    for (const item of value) {
        if (dimensions.length >= DIMENSION_LIMITS.dimensions) break;
        if (!isPlainObject(item)) continue;
        const id = item.id;
        const name = normalizeName(item.name);
        if (!isValidId(id) || id === ASSET_CLASS_DIMENSION || ids.has(id) || !name || names.has(name.toLowerCase())) continue;
        ids.add(id);
        names.add(name.toLowerCase());
        const categories = [];
        const categoryIds = new Set();
        const categoryNames = new Set();
        for (const category of Array.isArray(item.categories) ? item.categories : []) {
            if (categories.length >= DIMENSION_LIMITS.categories) break;
            if (!isPlainObject(category)) continue;
            const categoryName = normalizeName(category.name);
            if (!isValidId(category.id) || category.id === OTHER_CATEGORY || categoryIds.has(category.id)) continue;
            if (!categoryName || categoryNames.has(categoryName.toLowerCase())) continue;
            categoryIds.add(category.id);
            categoryNames.add(categoryName.toLowerCase());
            categories.push({ id: category.id, name: categoryName });
        }
        dimensions.push({ id, name, categories });
    }
    return dimensions;
}

// `{ [dimensionId]: { [assignmentKey | instrumentKey]: categoryId } }`. A plain instrument key only
// takes a category; an account entry may also say `other`, which overrides a shared category. Unknown
// dimensions and categories are dropped.
export function normalizeAssignments(value, dimensions) {
    const data = isPlainObject(value) ? value : {};
    const result = {};
    dimensions.forEach(dimension => {
        const map = data[dimension.id];
        if (!isPlainObject(map)) return;
        const categoryIds = new Set(dimension.categories.map(category => category.id));
        const entries = Object.entries(map)
            .filter(([key, categoryId]) => typeof key === 'string' && key.length > 0 && key.length <= 300
                && (categoryIds.has(categoryId) || (key.includes('|') && categoryId === OTHER_CATEGORY)))
            .slice(0, DIMENSION_LIMITS.assignments);
        if (entries.length > 0) result[dimension.id] = Object.fromEntries(entries);
    });
    return result;
}

// `{ [scope]: { [dimensionId]: { targets, band } } }`, scope being `all` or an account id. The
// all-accounts asset-class plan lives in the top-level fields, never here. A plan with no targets and
// the default band carries nothing and is dropped.
export function normalizePlans(value, dimensions, accountIds = null) {
    const data = isPlainObject(value) ? value : {};
    const dimensionById = new Map(dimensions.map(dimension => [dimension.id, dimension]));
    const result = {};
    let scopes = 0;
    for (const [scope, byDimension] of Object.entries(data)) {
        if (scopes >= DIMENSION_LIMITS.scopes) break;
        if (!scope.trim() || scope.length > 120 || !isPlainObject(byDimension)) continue;
        if (accountIds && scope !== ALL_SCOPE && !accountIds.has(scope)) continue;
        const entry = {};
        for (const [dimensionId, plan] of Object.entries(byDimension)) {
            if (dimensionId !== ASSET_CLASS_DIMENSION && !dimensionById.has(dimensionId)) continue;
            if (scope === ALL_SCOPE && dimensionId === ASSET_CLASS_DIMENSION) continue;
            if (!isPlainObject(plan)) continue;
            const targets = normalizeTargets(plan.targets, getDimensionKeys(dimensionById.get(dimensionId) || null));
            const band = normalizeBand(plan.band);
            if (!targets && isDefaultBand(band)) continue;
            entry[dimensionId] = { targets, band };
        }
        if (Object.keys(entry).length > 0) {
            result[scope] = entry;
            scopes += 1;
        }
    }
    return result;
}

// Server-side check for the dimension fields: they pass only when normalizing changes nothing, so a
// broken write is rejected instead of being silently repaired. All three absent means a client that
// predates dimensions; the server keeps the stored ones for it.
export function isCanonicalAllocationExtension(value) {
    const { dimensions, assignments, plans } = value || {};
    if (dimensions === undefined && assignments === undefined && plans === undefined) return true;
    if (!Array.isArray(dimensions) || !isPlainObject(assignments) || !isPlainObject(plans)) return false;
    const normalized = normalizeDimensions(dimensions);
    return deepEqual(normalized, dimensions)
        && deepEqual(normalizeAssignments(assignments, normalized), assignments)
        && deepEqual(normalizePlans(plans, normalized), plans);
}

export function getPlan(allocation, scope, dimensionId) {
    if (scope === ALL_SCOPE && dimensionId === ASSET_CLASS_DIMENSION) {
        return { targets: allocation.targets, band: allocation.band };
    }
    const plan = allocation.plans?.[scope]?.[dimensionId];
    return plan ? { targets: plan.targets, band: plan.band } : { targets: null, band: { ...DEFAULT_BAND } };
}

export function setPlan(allocation, scope, dimensionId, plan) {
    if (scope === ALL_SCOPE && dimensionId === ASSET_CLASS_DIMENSION) {
        return { ...allocation, targets: plan.targets, band: plan.band };
    }
    const plans = clonePlans(allocation.plans);
    const byDimension = { ...(plans[scope] || {}) };
    if (!plan.targets && isDefaultBand(plan.band)) delete byDimension[dimensionId];
    else byDimension[dimensionId] = { targets: plan.targets, band: { ...plan.band } };
    if (Object.keys(byDimension).length > 0) plans[scope] = byDimension;
    else delete plans[scope];
    return { ...allocation, plans };
}

// Adds a dimension or replaces one with an edited copy. Assignments to removed categories fall back to
// `other`, and each plan keeps summing to 100%: a removed category's target moves to `other`, a new
// category starts at 0.
export function upsertDimension(allocation, dimension) {
    const previous = allocation.dimensions.find(item => item.id === dimension.id);
    const dimensions = previous
        ? allocation.dimensions.map(item => (item.id === dimension.id ? dimension : item))
        : [...allocation.dimensions, dimension];
    if (!previous) return { ...allocation, dimensions };

    const kept = new Set(dimension.categories.map(category => category.id));
    const assignments = { ...allocation.assignments };
    const map = Object.fromEntries(Object.entries(assignments[dimension.id] || {}).filter(([, id]) => kept.has(id) || id === OTHER_CATEGORY));
    if (Object.keys(map).length > 0) assignments[dimension.id] = map;
    else delete assignments[dimension.id];

    const keys = getDimensionKeys(dimension);
    const plans = clonePlans(allocation.plans);
    Object.values(plans).forEach(byDimension => {
        const plan = byDimension[dimension.id];
        if (!plan?.targets) return;
        const targets = Object.fromEntries(keys.map(key => [key, plan.targets[key] || 0]));
        Object.entries(plan.targets).forEach(([key, value]) => {
            if (!keys.includes(key)) targets[OTHER_CATEGORY] += value;
        });
        targets[OTHER_CATEGORY] = Math.round(targets[OTHER_CATEGORY] * 10) / 10;
        byDimension[dimension.id] = { ...plan, targets };
    });
    return { ...allocation, dimensions, assignments, plans };
}

export function removeDimension(allocation, dimensionId) {
    const assignments = { ...allocation.assignments };
    delete assignments[dimensionId];
    const plans = clonePlans(allocation.plans);
    Object.keys(plans).forEach(scope => {
        delete plans[scope][dimensionId];
        if (Object.keys(plans[scope]).length === 0) delete plans[scope];
    });
    return {
        ...allocation,
        dimensions: allocation.dimensions.filter(item => item.id !== dimensionId),
        assignments,
        plans
    };
}

// Drops a deleted account from the exclusion list and from per-account plans.
export function removeAllocationAccount(allocation, accountId) {
    const plans = clonePlans(allocation.plans);
    delete plans[accountId];
    const prefix = assignmentKey(accountId, '');
    const assignments = Object.fromEntries(Object.entries(allocation.assignments || {})
        .map(([dimensionId, map]) => [dimensionId, Object.fromEntries(Object.entries(map).filter(([key]) => !key.startsWith(prefix)))])
        .filter(([, map]) => Object.keys(map).length > 0));
    return {
        ...allocation,
        excludedAccountIds: allocation.excludedAccountIds.filter(id => id !== accountId),
        assignments,
        plans
    };
}

// Whole-number starting targets from current weights, adjusted so they sum to exactly 100
// (largest-remainder rounding).
export function suggestTargets(classes) {
    const keys = classes.map(item => item.key);
    const weights = classes.map(item => item.weight || 0);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0) return Object.fromEntries(keys.map(key => [key, 0]));
    const scaled = weights.map(weight => weight / total * 100);
    const floors = scaled.map(Math.floor);
    let remainder = 100 - floors.reduce((sum, value) => sum + value, 0);
    scaled
        .map((value, index) => ({ index, fraction: value - floors[index] }))
        .sort((a, b) => b.fraction - a.fraction || a.index - b.index)
        .forEach(({ index }) => {
            if (remainder > 0) {
                floors[index] += 1;
                remainder -= 1;
            }
        });
    return Object.fromEntries(keys.map((key, index) => [key, floors[index]]));
}

// Drift and the 5/25 band: the tighter of an absolute and a relative threshold, so a small target
// is not stuck inside a band it can never leave. Status uses the rounded figures the page shows.
export function buildDrift(classes, targets, band) {
    if (!targets) return null;
    return classes.map(item => {
        const weight = round2(item.weight || 0);
        const target = targets[item.key] || 0;
        const drift = round2(weight - target);
        const tolerance = Math.min(band.absolute, target * band.relative / 100);
        const hasValue = (item.value || 0) > 0;
        let status = 'ok';
        if (target === 0) status = hasValue ? 'over' : 'ok';
        else if (drift > tolerance) status = 'over';
        else if (drift < -tolerance) status = 'under';
        return { key: item.key, weight, target, drift, tolerance, status, value: item.value || 0 };
    });
}

// `full`: buy and sell back to the exact target; trades sum to 0.
export function buildFullRebalance(classes, targets) {
    const total = sumClassValues(classes);
    if (!targets || total <= 0) return null;
    const rows = classes.map(item => {
        const target = targets[item.key] || 0;
        const targetValue = target / 100 * total;
        return { key: item.key, value: item.value, targetValue, trade: targetValue - item.value, weightAfter: target };
    });
    return { mode: 'full', total, rows };
}

// `cashIn`: buy only. Without an amount it reports the minimum new money that reaches the exact
// target; with an amount it spreads that money over the underweight classes.
export function buildCashInRebalance(classes, targets, amount = null) {
    const total = sumClassValues(classes);
    if (!targets || total <= 0) return null;
    const keys = classes.map(item => item.key);
    const target = key => targets[key] || 0;
    const valueOf = key => classes.find(item => item.key === key)?.value || 0;

    // A class that holds value against a 0% target can only shrink by selling.
    const blocked = keys.filter(key => target(key) === 0 && valueOf(key) > 0);
    const reachable = keys.filter(key => target(key) > 0);
    const reachableTarget = reachable.reduce((sum, key) => sum + target(key), 0);
    const blockedValue = blocked.reduce((sum, key) => sum + valueOf(key), 0);

    // Smallest new total at which no reachable class is over its target share. Blocked classes keep
    // their value, so the reachable classes are scaled against what is left for them.
    const share = key => target(key) / reachableTarget;
    const reachableTotalNeeded = reachable.length > 0
        ? Math.max(...reachable.map(key => valueOf(key) / share(key)))
        : 0;
    const targetTotal = Math.max(total, reachableTotalNeeded + blockedValue);
    const required = targetTotal - total;
    const reachableAtTarget = targetTotal - blockedValue;

    const idealBuy = key => (target(key) > 0 ? Math.max(0, share(key) * reachableAtTarget - valueOf(key)) : 0);

    const contribution = Number(amount);
    const hasAmount = amount !== null && amount !== '' && Number.isFinite(contribution) && contribution > 0;
    let buys;
    if (!hasAmount) {
        buys = Object.fromEntries(keys.map(key => [key, idealBuy(key)]));
    } else if (contribution >= required) {
        // Reach the target first, then split the surplus by target weight among reachable classes.
        const surplus = contribution - required;
        buys = Object.fromEntries(keys.map(key => [key, idealBuy(key) + (target(key) > 0 ? surplus * share(key) : 0)]));
    } else {
        // Below the minimum: fill gaps at the new total in proportion, never past any class's target.
        const newTotal = total + contribution;
        const gaps = Object.fromEntries(keys.map(key => [key, Math.max(0, target(key) / 100 * newTotal - valueOf(key))]));
        const gapSum = keys.reduce((sum, key) => sum + gaps[key], 0);
        buys = Object.fromEntries(keys.map(key => [key, gapSum > 0 ? gaps[key] * contribution / gapSum : 0]));
    }

    const spent = hasAmount ? contribution : required;
    const totalAfter = total + spent;
    // With a blocked class the full target is out of reach, so reachable classes aim at their share
    // of what the blocked class leaves; the column then matches what the plan buys toward.
    const aim = key => (blocked.length > 0
        ? (target(key) > 0 ? share(key) * (totalAfter - blockedValue) : 0)
        : target(key) / 100 * totalAfter);
    const rows = keys.map(key => {
        const value = valueOf(key);
        const buy = buys[key];
        return {
            key,
            value,
            targetValue: aim(key),
            trade: buy,
            weightAfter: totalAfter > 0 ? (value + buy) / totalAfter * 100 : 0
        };
    });
    return { mode: 'cashIn', total, required, amount: hasAmount ? contribution : null, blocked, rows };
}

function sumClassValues(classes) {
    return classes.reduce((sum, item) => sum + (item.value || 0), 0);
}

function round2(value) {
    return Math.round(value * 100) / 100;
}

// One row per instrument: holdings sharing market and symbol merge across accounts. The merged row
// takes the name of its largest holding and is stale when any part is.
function mergeInstruments(rows) {
    const groups = new Map();
    [...rows].sort((a, b) => b.marketValue - a.marketValue).forEach(row => {
        const key = instrumentKey(row);
        const group = groups.get(key);
        if (!group) {
            groups.set(key, { ...row, instrumentKey: key, accountNames: [row.accountName] });
            return;
        }
        group.marketValue += row.marketValue;
        group.stale = group.stale || row.stale;
        if (!group.accountNames.includes(row.accountName)) group.accountNames.push(row.accountName);
    });
    return [...groups.values()];
}

function sumByKey(rows, keys) {
    const totals = Object.fromEntries(keys.map(key => [key, 0]));
    rows.forEach(row => {
        totals[row.category] += row.marketValue;
    });
    return totals;
}

function sumValues(totals, keys) {
    return keys.reduce((sum, key) => sum + totals[key], 0);
}

function latestSnapshots(snapshots) {
    const latest = new Map();
    snapshots.forEach(snapshot => {
        const current = latest.get(snapshot.accountId);
        if (!current || snapshot.date > current.date) latest.set(snapshot.accountId, snapshot);
    });
    return latest;
}

function normalizeName(value) {
    if (typeof value !== 'string') return '';
    const name = value.trim();
    return name.length > 0 && name.length <= DIMENSION_LIMITS.name ? name : '';
}

function isValidId(value) {
    return typeof value === 'string' && ID_PATTERN.test(value);
}

function isDefaultBand(band) {
    return band.absolute === DEFAULT_BAND.absolute && band.relative === DEFAULT_BAND.relative;
}

function clonePlans(plans) {
    return Object.fromEntries(Object.entries(plans || {}).map(([scope, byDimension]) => [scope, { ...byDimension }]));
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
    }
    if (isPlainObject(a) && isPlainObject(b)) {
        const keysA = Object.keys(a);
        return keysA.length === Object.keys(b).length && keysA.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
    }
    return false;
}
