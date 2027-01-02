# Portfolio Backtest Spec-Driven Development

## Document Scope

- Namespace: `backtest`
- Spec path: `docs/specs/backtest/`
- Tool path: `backtest/`
- API path: `/api/history`
- API source files: `functions/api/history.js`, `functions/api/_lib/eastmoneyScript.js`, `functions/api/_lib/quoteSources.js` (`getAshareExchangePrefix`)
- Status: implemented (v1)

## 1. Requirements Spec

### Product Identity

- Chinese name: 组合回测
- English name: Portfolio Backtest
- A standalone static tool, separate from Fund Monitor and PAM. It shares no code, state, or storage keys with them.

### Product Goal

Show how a target-weight portfolio of A-shares and funds would have performed historically, compare up to three portfolios side by side, and measure them against a market index.

### Confirmed Decisions

- Assets: A-shares (`CN`) and mutual funds/ETFs on the fund NAV feed (`Fund`).
- Prices include dividends:
  - A-shares use back-adjusted (后复权) daily closes.
  - Funds use a total-return series chained from Eastmoney's daily growth rate (`equityReturn`), which already accounts for dividends and unit splits. Unit NAV ratios are only a fallback for days without a growth rate.
- Benchmarks are price indices from a fixed allowlist and do not include dividends.
- Rebalancing modes: none, monthly, quarterly, yearly, and a drift band (threshold).
- Up to 3 portfolios per run, each with up to 20 assets.
- Portfolios and parameters persist in browser `localStorage`. Price data is not persisted.
- Single portfolios can be saved to a local list (up to 50) and copied as `#import=` links. Neither carries backtest parameters.

### In Scope

- Backtest parameters: start date, end date, period presets (1Y/3Y/5Y/10Y/Max), initial amount, annual risk-free rate, and benchmark.
- Portfolio editor: name, rebalance mode (with the two band inputs when the mode is the drift band), asset rows (type, 6-digit code, weight %, with the starting amount = initial amount × weight shown under the weight), equal-weight button, running asset weight total, a read-only cash row, add/duplicate/remove portfolio, and collapse/expand per portfolio.
- Collapse: clicking a portfolio title hides its editor and shows a summary (asset count, rebalance mode, cash %, and the asset list). The state persists with the config. A collapsed portfolio that fails validation is expanded on run; a duplicate starts expanded.
- Cash: any part of 100% not covered by asset rows is held as cash. It is derived at run time (never stored), earns no interest, and is listed in asset details.
- Results:
  - Metrics: final value, total return, CAGR, max drawdown, annualized volatility, Sharpe, Calmar, annual turnover, best year, worst year.
  - Charts: cumulative return (with zoom), drawdown, annual returns.
  - Tables: returns by year, and per-asset start weight and amount, end weight and amount, and period return.
- Notices for late-listed assets and for aligned start dates. Errors for failed assets.
- Portfolio import from a URL fragment (sent by PAM's allocation view or copied from this tool), confirmed through a banner before anything changes. See Portfolio Import.
- Saved portfolios and links: see Saved Portfolios And Links.
- Chinese/English UI, light/dark theme, desktop and phone layouts.

### Out Of Scope

- Regular contributions (DCA), transaction costs, taxes, slippage, and interest on cash.
- Intraday or non-close execution.
- Markets other than A-shares and on-feed funds (HK, US, bonds as individual securities).
- Total-return benchmark indices.
- Reading PAM storage or importing PAM backup files; portfolios arrive only through the URL fragment, which carries weights and never amounts.
- Backtest parameters (dates, amount, risk-free rate, benchmark) in links or saved entries, and cloud sync of the saved list.

### Core User Stories

- As an investor, I enter a few A-shares and funds with target weights and see how the mix would have performed.
- I compare quarterly rebalancing against buy-and-hold for the same assets.
- I compare a drift band against calendar rebalancing and see how much each trades.
- I see whether a portfolio beat 沪深300 over the same period.
- I see which calendar years were good or bad, and how far the portfolio fell at its worst.
- I keep portfolios I want to revisit in a list and load any of them into a slot to compare.
- I copy a link to a portfolio to bookmark it, open it on another device, or send it to someone.

## 2. Product Spec

### Page Structure

- Header: title, description, theme toggle, language toggle.
- Config panel (left on desktop, top on phone): parameters, benchmark, portfolio cards, run button with an inline validation error, then the saved-portfolio list.
- A toast at the bottom of the viewport for save/link/delete/replace feedback, with undo where offered.
- Results panel (right on desktop, below on phone):
  1. Run messages (errors, then notices).
  2. Metrics table on desktop; one metric card per portfolio and benchmark on phone (≤640px).
  3. Cumulative return chart, drawdown chart, annual returns chart.
  4. Returns-by-year table (partial years marked `*`).
  5. Collapsible per-portfolio asset details.

### Portfolio Data Model

```js
{
  id: 'p…',                 // stable id
  name: '',                 // optional; empty shows "组合 N" / "Portfolio N"
  rebalance: 'none' | 'monthly' | 'quarterly' | 'yearly' | 'threshold',
  band: { absolute: 5, relative: 25 }, // drift band, used by 'threshold' only; kept when switching modes
  assets: [{ market: 'CN' | 'Fund', code: '600519', weight: 50 }],
  collapsed: false,         // editor UI only; does not affect the backtest
  index: 1                  // 1-based position; drives default name and series colour
}
```

### Params Data Model

```js
{ start: 'YYYY-MM-DD', end: 'YYYY-MM-DD', initialAmount: 100000, riskFree: 0 /* % */, benchmark: '000300' | '' }
```

### Portfolio Import

```text
/backtest/#import=<base64url(UTF-8 JSON)>
{ v: 1, source: 'pam' | 'backtest', portfolios: [{ name, rebalance, band?, assets: [{ market, code, weight, name? }] }] }
```

- `source: 'backtest'` marks links copied from this tool (and saved-list entries). It always carries `band`, so a saved portfolio keeps the band the editor remembers in any mode. An unknown source is shown as `链接`.

- `band` is optional and only read for `rebalance: 'threshold'`. Adding it did not bump `v`: older parsers ignore it, but they also turn the unknown `threshold` mode into `none`, so PAM and Backtest deploy together.

- Read once on boot and on `hashchange` (a link pasted into an open tab), then removed from the address bar with `history.replaceState`, so a reload or a copied URL never imports twice.
- Untrusted input: only `v: 1` is accepted; at most 3 portfolios and 20 assets each; only `CN`/`Fund`, six-digit codes, weights in (0, 100] rounded to two decimals, unique per portfolio; unknown rebalance modes become `none`; a missing or out-of-range band value becomes 5/25; names lose control characters and angle brackets and are cut to 40 characters. Portfolios left with no assets are dropped. A fragment that fails these rules, or is over 16,000 characters, shows `链接中的组合无法读取，已忽略。`.
- Nothing changes until the user acts on the banner above the portfolio cards: `替换当前组合`, `追加` (disabled when the total would exceed 3), or `忽略`. Appending collapses the existing cards so the new ones are in view. The banner repeats the survivorship-bias note.
- Asset names from the import fill `state.names` only where the API has not already resolved one, so the editor shows them before the first run.
- The applied portfolios go through the normal sanitizers and run validation, and persist like hand-entered ones.
- The survivorship-bias note shows only for `source: 'pam'`.
- `替换当前组合` shows a toast with `撤销` for 10 s that restores the previous portfolios. Any later portfolio edit withdraws the undo.

### Saved Portfolios And Links

- Each portfolio card has `保存` and `链接`. Both first run the normal portfolio validation and show the first error in a toast instead of acting.
- `保存` adds the card's portfolio to the list, newest first. An entry with the same content (rebalance mode, band, and asset market/code/weight in order) is renamed and moved to the top instead of duplicated. An empty card name is saved as its display name (`组合 N`). The list holds at most 50 entries; saving a new one into a full list is refused with a toast.
- Entries are copies: loading one does not link it to a slot, and editing a slot never changes an entry. To update an entry, save again.
- Each list entry shows its name, asset count, rebalance mode, cash %, saved date (local), and the asset list, with `载入`, `链接`, `重命名`, and `删除`.
  - `载入` opens the import banner (`载入已保存的组合“…”`) with replace / append / dismiss, exactly like a link.
  - `重命名` edits the name inline; Enter or blur commits, Escape cancels.
  - `删除` removes the entry and shows a toast with `撤销`.
- `复制全部组合链接` above the list copies one link holding every current portfolio.
- Links are `location.origin + pathname + #import=…`, copied with `navigator.clipboard`. When the clipboard is unavailable, the toast shows the link in a selected read-only field to copy by hand.
- Loading a saved entry or a copied link changes only portfolios; dates, amount, risk-free rate, and benchmark stay as set on the page. The list hint says so, and that the list lives only in this browser.

### Benchmarks

| Code | 中文 | English |
|---|---|---|
| 000300 | 沪深300 | CSI 300 |
| 000905 | 中证500 | CSI 500 |
| 000852 | 中证1000 | CSI 1000 |
| 000016 | 上证50 | SSE 50 |
| 000001 | 上证指数 | SSE Composite |
| 399006 | 创业板指 | ChiNext |

## 3. Data And Calculation Spec

### Price Series

- Every series is ascending `[date, value]` pairs; dates are `YYYY-MM-DD` in Asia/Shanghai.
- A fund series starts at the first unit NAV, then compounds `1 + equityReturn / 100` each day.

### Simulation

1. **Calendar**: the union of all trading dates of the portfolio's assets within the range. Each asset's price is forward-filled over days it has no point (holiday differences, QDII funds, suspensions).
2. **Effective start**: the latest first-available date across the portfolio's assets. An asset whose data starts more than 7 days after the requested start is reported as late-listed.
3. **Carry-in**: when the start is moved later (for example, to align portfolios), an asset with no point on that exact day uses its last earlier value.
4. **Effective end**: the earliest last-available date across assets.
5. **Day 0**: units = `initialAmount × weight / price`. Weights are normalized to sum to 1.
   - Cash (weight `100 − Σ asset weights`, when positive) is an asset with a constant price of 1. It adds no calendar dates and does not affect the effective start or end. A portfolio of only cash is rejected.
6. **Rebalancing**: units are reset to target weights at the close of the day that triggers it.
   - Calendar modes: the first calendar trading day of a new month, quarter, or year.
   - Drift band (`threshold`): checked at every close. It triggers when any asset, the cash leg included, has `|weight − target| > min(absolute pp, target × relative%)`. This is the same 5/25 rule and limits (absolute 0.5–20, relative 5–100) as PAM's allocation alerts, applied per asset because a Backtest portfolio has no categories. The whole portfolio goes back to target, not just to the band edge.
   - Forward-filled prices (holidays, QDII lag, suspensions) count as real closes, so a stale price can delay or trigger a band check by a day.
   - Turnover: each rebalance adds `Σ|value after − value before| / 2 / portfolio value` (one-way: what is bought, which equals what is sold). The initial purchase is not counted.
7. **Value**: `Σ units × price` each day; NAV = value / initialAmount.

### Multi-Portfolio Alignment

- Each portfolio is first simulated on the requested range to find its effective start and end.
- When more than one portfolio runs, all portfolios and the benchmark are re-simulated from the latest effective start to the earliest effective end, so every metric covers the same period. A notice states the shared start date when alignment moved any portfolio.
- The benchmark is a single-asset portfolio with no rebalancing.

### Metrics

- Total return: `NAV_end / NAV_start − 1`.
- CAGR: `(NAV_end / NAV_start)^(1 / years) − 1`, with `years = calendar days / 365.25`.
- Max drawdown: the minimum of `NAV / running peak − 1`, with its peak and trough dates.
- Annualized volatility: sample standard deviation of daily returns × √252.
- Sharpe: `(CAGR − risk-free) / volatility`.
- Calmar: `CAGR / |max drawdown|`.
- Annual turnover: cumulative one-way turnover / `years`. The cell's tooltip shows the cumulative figure. The benchmark shows `--`. No trading cost is applied; at zero cost, frequent rebalancing can look better than it would be in practice.
- Calendar-year return: last NAV of the year ÷ last NAV of the previous year (or the first NAV) − 1.
  - The first year is partial when it starts after Jan 10. The last year is partial when it ends before Dec 20.
  - Best and worst year exclude partial years, unless only one year exists.

### Invalid And Error Cases

- Start date not before end date → blocked with an inline error.
- Initial amount ≤ 0 → blocked.
- Asset weight total above 100% (+0.01 tolerance), a zero weight, a non-6-digit code, or a duplicate asset in one portfolio → blocked, naming the portfolio. A total below 100% is valid; the rest is cash.
- An asset that fails to load → listed in an error; any portfolio containing it is skipped; other portfolios still run.
- Assets that share no trading days → an error for that portfolio.
- Benchmark failure → error message; portfolios still render.
- Chart library unavailable → one notice; all tables still render.

### Data Versioning

- Storage values are wrapped as `{ schemaVersion: 1, data }`. A mismatched version falls back to defaults.

## 4. Technical Design Draft

See `technical-design.md`.

### Storage Keys

- `backtest:v1:config`: `{ params, portfolios }`
- `backtest:v1:preferences`: `{ lang, theme }`
- `backtest:v1:library`: `[{ id, savedAt /* ISO */, payload /* v1 import payload with one portfolio */ }]`, newest first, at most 50

### Dependencies

- ECharts 5.6.0, loaded at runtime from cdnjs with unpkg as fallback.
- Tencent A-share kline, Sina index kline, and Eastmoney kline (fallback) and fund NAV endpoints, through `/api/history`.

## 5. Acceptance Criteria

### Functional Acceptance

- A single 100% A-share portfolio without rebalancing returns exactly `last / first` of its back-adjusted series.
- Duplicate, add, and remove portfolio work; add is hidden at 3 portfolios, and remove is disabled with 1.
- A late-listed asset produces a notice, and every result starts on the same date.
- Selecting "None" as benchmark removes the benchmark row, line, and bars.
- Config, theme, and language survive a reload.
- A 50/50 portfolio of a rising and a flat asset with the 5/25 band rebalances on the first close where the rising asset's weight passes 55%, and its turnover matches a hand calculation. A band that never triggers shows `再平衡 0 次`.
- An imported `threshold` portfolio keeps its band; an old link without `band` gets 5/25.
- An `#import=` link shows the banner, is cleared from the address bar, and changes no portfolio until replace or append; append is disabled when it would exceed 3 portfolios; a malformed link shows the invalid notice.
- Replace shows an undo toast that restores the previous portfolios.
- Saving the same portfolio twice leaves one entry; the list survives a reload; delete can be undone.
- A copied link opened in a new tab shows the banner with the same portfolio; params on that page do not change.
- Saving or linking an invalid portfolio shows the validation error and changes nothing.
- A link or entry from PAM's v1 payload parses unchanged.

### Data Acceptance

- On dividend and split days, fund series follow `equityReturn`, not the unit NAV jump.
- Partial years are marked and excluded from best/worst year.

### UI Acceptance

- No horizontal page overflow at 400px; wide tables scroll inside their own container.
- Phone shows metric cards instead of the wide metrics table.
- Charts re-render with theme colours after a theme switch.
- Run messages re-translate after a language switch.
