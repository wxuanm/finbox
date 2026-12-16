export function formatPercent(value, { signed = true, digits = 2 } = {}) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '--';
    const pct = value * 100;
    const text = pct.toFixed(digits);
    return signed && pct > 0 ? `+${text}%` : `${text}%`;
}

export function formatRatio(value, digits = 2) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '--';
    return value.toFixed(digits);
}

export function formatMoney(value, lang = 'zh') {
    if (!Number.isFinite(value)) return '--';
    return value.toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', { maximumFractionDigits: 0 });
}

/**
 * Rounds `values` to multiples of `step` so the rounded list still sums to `total`
 * rounded the same way (largest remainder). Rounding each value on its own can leave a
 * column of percentages at 99.99% or 100.01%.
 */
export function roundToTotal(values, total, step) {
    if (!values.every(Number.isFinite) || !Number.isFinite(total)) return values;
    const scaled = values.map(value => value / step);
    const floors = scaled.map(Math.floor);
    let remaining = Math.round(total / step) - floors.reduce((sum, value) => sum + value, 0);
    const order = scaled
        .map((value, index) => ({ index, rest: value - floors[index] }))
        .sort((a, b) => b.rest - a.rest);
    for (let k = 0; remaining > 0 && k < order.length; k += 1, remaining -= 1) floors[order[k].index] += 1;
    return floors.map(value => value * step);
}

// Chinese market convention: red for gains, green for losses.
export function trendClass(value) {
    if (!Number.isFinite(value) || Math.abs(value) < 1e-12) return '';
    return value > 0 ? 'up' : 'down';
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
