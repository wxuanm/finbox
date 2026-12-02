# PAM Spec-Driven Development

## Document Scope

- Spec namespace: `pam`
- Spec path: `docs/specs/pam/sdd.md`
- Related tool path: `/pam/`
- Status: Current implementation baseline

This document belongs only to PAM. Other FinBox tools should use their own folders under `docs/specs/<tool-name>/` to avoid naming, storage, and acceptance-criteria conflicts.

## 1. Requirements Spec

### Product Identity

- Tool name: PAM
- Full English name: Portfolio & Asset Manager
- Chinese name: 投资组合与资产管理
- Path: `/pam/`
- Current modules: 账户收益, 账户管理

### Product Goal

PAM helps users manually track multiple investment accounts, calculate account-level performance after excluding cash flow impact, compare return trends and risk metrics, and manage current holdings under each account.

The current implementation covers account performance and account-scoped data maintenance. Account maintenance combines manual snapshots, current holdings, quote refresh, snapshot generation from holdings, local JSON backup/import, demo data, language/theme preferences, and a lightweight hide-amount display mode.

### Confirmed Decisions

- The first release supports Chinese and English UI switching, following the Fund Monitor pattern of a local dictionary plus persisted language preference.
- Deleting an account requires confirmation and removes all snapshots for that account.
- A demo data button is allowed, but no demo data is shown by default.
- PAM is an independent static tool and must not be mixed into `fundmonitor`.
- PAM may reference good product and implementation patterns from `fundmonitor`, but it must not share runtime state, localStorage keys, or business modules with it.
- PAM specs, design notes, and implementation tasks live under `docs/specs/pam/`.
- 账户管理 combines account snapshots and current holdings in one account-scoped maintenance page.
- Current holdings track current positions only in the first release, and holdings must be bound to accounts.
- A-share and fund quote refresh are the first supported real-time quote targets for holdings.
- Cash is a supported holding type and is manually maintained as CNY-equivalent amount; no currency conversion is performed.
- PAM provides a lightweight hide-amount toggle for personal privacy. It masks displayed money amounts only and does not hide quantities, latest prices, percentages, calculations, form inputs, imports, or backup data.
- Money amounts are displayed as localized numbers without a currency prefix. Stored account and holding records still keep `currency: "CNY"` for schema clarity.
- PAM provides a Chinese/English language toggle in the header. The selected language is saved in `pam:v1:preferences.currentLang`; supported values are `zh` and `en`, with Chinese as the safe fallback.

### In Scope For First Release

- Create the independent `/pam/` static tool.
- Create, rename, and delete investment accounts.
- Manually add account snapshots.
- Edit and delete historical snapshots.
- Update an existing snapshot when the same account already has a snapshot on the same date.
- Calculate account unit NAV and performance using cash-flow-adjusted logic.
- Compare multiple accounts in one performance chart.
- Support chart periods: `1M`, `3M`, `6M`, `YTD`, `1Y`, `3Y`, `ALL`.
- The default account return period is `3M`; saved user preference takes precedence.
- Show account metrics: latest value, net contribution, cumulative profit/loss, cumulative return, selected-period return, selected-period annualized return, max drawdown, annualized volatility, Calmar ratio, and latest date.
- In the account comparison table, fund-style account performance columns include `区间收益`, `年化收益`, `最大回撤`, `年化波动`, and `卡玛比率`, all controlled by the active period switch.
- Persist authenticated user data in Cloudflare D1 through `/api/pam/data`, with browser `localStorage` retained as a cache and first-migration source.
- Authenticate daily with username and password, retain operator-issued personal access keys for first-time setup and recovery, and keep opaque sessions in HttpOnly cookies.
- Isolate all D1 business rows by the user identity derived by the server from the validated session.
- Support dark mode.
- Provide empty, insufficient-data, and invalid-data states.
- Support desktop and mobile layouts.
- Manage current holdings bound to accounts.
- Refresh supported A-share and fund prices through `/api/quotes`.
- Generate previous-trading-day or current-day account snapshots from current holdings after preview and confirmation.
- Automatically add a previous-trading-day snapshot every morning for holdings-valued accounts, without overwriting any existing snapshot.
- Export and import all PAM local data as JSON backup files.
- Hide displayed money amounts through a global header toggle.

### Out Of Scope For First Release

- Brokerage or platform integrations.
- CSV or Excel import/export.
- Self-service registration, email verification, and self-service password recovery.
- Historical holdings and transaction-level position history.
- Transaction ledger.
- Multi-currency conversion.
- Brokerage APIs.
- Reusing `fundmonitor` groups, state, storage, or UI modules.
- Sharing Fund Monitor i18n runtime code or localStorage keys.

### Core User Stories

- As a user with multiple investment accounts, I want to create account records so that I can track them separately.
- As a user, I want to record a date, total account value, net cash flow, and optional note so that PAM can calculate account performance.
- As a user, I want account data to support fully manual account snapshots, while holdings management can generate snapshots from current holdings market value with net cash flow defaulting to 0.
- As a user, I want cash deposits and withdrawals excluded from return calculations so that account comparisons are fair.
- As a user, I want to compare multiple account return curves in one chart so that I can see which account performs better.
- As a user, I want to inspect return, drawdown, and volatility metrics so that I can compare both performance and risk.
- As a user, I want my authenticated data synchronized to my isolated cloud space while retaining a local cache and portable JSON backup.
- As a user, I want demo data available on demand so that I can understand the tool before entering real data.

## 2. Product Spec

### Information Architecture

First release:

```text
PAM
├─ 账户收益
└─ 账户管理
```

Future modules:

```text
PAM
├─ 总览
├─ 账户收益
├─ 资产配置
├─ 交易记录
├─ 收益归因
└─ 风险分析
```

### Page Structure

```text
/pam/
├─ Header: product name, description, demo/import/export, amount privacy, language toggle, theme toggle
├─ Unified module navigation: 账户收益 / 账户管理 / future modules
├─ 账户收益: summary stats, performance chart, sortable account comparison table
└─ 账户管理: one management panel on the 资产配置 grid (summary tiles, account list, account trend chart/list, holdings, asset records), snapshot/holding/generate dialogs, add-account dialog
```

UI direction:

- Keep the default experience decision-first: account return overview, chart, and sortable comparison table.
- Keep account snapshots and current holdings together under `账户管理`, organized by the selected account rather than by separate modules.
- Show module-specific actions on the right side of the top navigation; when `账户管理` is active, show icon actions for snapshot entry, holding entry, and add-account. Batch actions for snapshot generation and quote refresh sit in the panel head, like the header actions of `资产配置` and `风险敞口`. On desktop the panel head shows four square icon buttons in one row after the account chips: `生成` (snapshot generation), `刷新` (quote refresh), `修改名称` (pencil), and `删除账户` (trash). The rename and delete icons show only when an account is selected. There is no `...` menu on desktop; the add actions (`新增账户`, `新增快照`, `新增持仓`) live in the floating `+` menu, which works with no accounts. On phones the panel head drops `生成` and `刷新`, and a `...` menu beside the account chips carries `生成快照`, `刷新行情`, `修改名称`, and `删除账户`; rename and delete show only when an account is selected.
- On small screens the header stays pinned with its `...` menu, the module tabs sit in a fixed bottom bar (the not-yet-available `交易记录` tab is hidden there), and account-management actions collapse into a floating `+` menu above that bar, so the main controls stay in thumb reach while scrolling.
- Use short operational copy. Explanations should be one-line hints unless they prevent financial misunderstanding.
- Use a sortable comparison table instead of per-account metric cards for cross-account performance review on desktop. On phones (≤720px) `账户收益` is portfolio-first and kept short:
  - The period chips move out of the chart head into the `账户收益` panel head, on the row under the description, because the period drives the summary, chart, and ranking together. The panel head is pinned under the header while the panel scrolls. Once pinned, the title and description fold away and only the period chips stay; the chips span the head's full width. The same pinned head applies to `账户管理`, `资产配置`, and `风险敞口`: once pinned, only the controls stay (the account chips for `账户管理`, the action buttons for `资产配置` and `风险敞口`), spanning the head's full width. On phones the `账户管理` account chips use the same segmented track as the period chips, with a white selected tile and primary text. The chips keep their natural width and the row scrolls sideways when there are more accounts than fit, so names are never truncated. `app.js` `syncPinnedPanelHeads` sets `.is-head-stuck` on each panel from the head's scroll position, and CSS applies the fold on phones only.
  - The summary is a four-tile row in the `资产配置` stat style: latest total assets, period P/L, period return, and data status. The tile hints carry cumulative P/L, the best account, and the latest snapshot date. The phone layout keeps the same four tiles in two columns, under the period chips.
  - The returns chart is folded under its title by default; tapping the title opens it, and the choice is saved as a preference. The title carries the same accent bar as the other panel titles. The full-screen button stays on the title row, so full screen can be opened while folded. Open, it follows the `账户管理` account trend chart: one portfolio line in the theme's primary color with a light area fill and high/low/latest labels, no legend, benchmark, zoom slider, or description. The latest label opens to the left of the last point so it never covers the right-hand axis labels, and a high or low label too close to it is dropped.
  - The `账户对比` head shows no period badge; the period chips in the `账户收益` head already name the period.
  - The comparison list becomes a ranking ordered by the shared comparison sort (period return by default; period P/L is an extra phone sort key). Each row shows the account's line-color dot, name, latest assets, a diverging bar of its period return scaled to the largest absolute return in the list, and the period return with period P/L. A tap expands the row in place to annualized return, max drawdown, volatility, Calmar ratio, cumulative P/L, and a `去账户管理` link that selects the account in `账户管理`.
  - Landscape full screen opened from a phone draws the portfolio and every account with the legend, benchmark, and all seven period chips, so all accounts can be compared at once.
- On desktop, `账户收益` (`收益走势`, `账户对比`) and `账户管理` (`账户走势`, `持仓明细`, `资产记录`) panels fold under their titles in the phone toggle's style: a muted chevron right after the title, no border, pointing up while open. Clicking the title or the chevron toggles the panel. On the returns chart and the account comparison the title takes the first row, and the description, the range chips (chart only), and the chevron (at the far right) share the row below it, inside a hairline frame that stays when the panel is folded. Folding hides the body and keeps the title and description; the returns chart and account trend keep their period chips (and the trend its `曲线`/`列表` switch) in the head, and the holdings summary hides with the body. All start expanded. The choices are saved as one desktop-only preference, separate from the phone fold preferences, so folding on one layout does not change the other. The returns chart's full-screen button appears on phones only.
- Keep holdings focused on current positions, valuation, unrealized profit/loss, and portfolio weight.
- `账户管理` is one management panel laid out like `资产配置` and `风险敞口`: four summary tiles (latest total assets, period P/L, period return, account count), then a bordered account list with one row per account (name and update date, total assets, cumulative P/L, annualized return, and a `...` menu for rename and delete), then account trend, holdings detail, and asset records as sections. On web, account rows support drag reordering and persist the user-defined order. On phones the account is picked from an account bar pinned under the header, styled like the `账户收益` period bar, that drives the whole view (it scrolls sideways when the accounts do not fit). The card strip, which showed one card at a time, becomes one compact card for the selected account: its name, last update date, and rename/delete `...` menu on one line, then total assets, cumulative P/L, and annualized return in a divided row. Drag reordering is desktop-only. Because the bar names the account, the account trend, holdings, and asset record heads drop their account badge; the trend and records descriptions are hidden on phones. The holdings head on phones shows only the `持仓明细` title with its fold toggle, then the three holdings figures in an even row beneath it, then the filters: the `当前筛选…` description line is hidden there. On desktop each head follows the returns page: the title on the first row, and the description (in the head, not the body), the tools or holdings summary, and the chevron on a second row inside one hairline frame that joins the open body. The holdings filter-count line and success notices (for example `持仓已更新`) are hidden; errors still show. `账户走势`, `资产记录`, `账户对比` (on 账户收益), and `持仓明细` (on 账户管理) fold under their titles on phones; all start open and each choice is saved as its own preference (`accountTrendOpen`, `assetRecordOpen`, `comparisonOpen`, `holdingsOpen`). Folded, only the title stays: the body hides, and for holdings the summary, toolbar, and description hide with it. The phone toggle is the title, so the desktop title and chevron hide on phones. The trend's `曲线`/`列表` switch is a pair of icon buttons (their text stays as the accessible name and hover title) on the same row as the period chips: the chips take the free width and scroll sideways, and the icons sit at their right. The whole row hides when the trend is folded. On desktop the two icons sit in one segmented control (muted track, white selected tile, the same as the phone), not as two separate buttons; the period chips keep their own style.
- On phones the holdings `列表` view is a divided list like the `资产配置` class rows: each holding takes two lines: name and market value, then class, code (omitted when empty), and weight beside the P/L amount and percent, with a thin weight bar along the row's bottom edge. Tapping a row expands quantity, market, cost price, current price, price time, and edit/delete buttons; expanded rows survive re-renders but not a reload.
- On phones `资产记录` is a divided list in the same style: each snapshot shows its date (with the `自动` badge) and total assets, and a second line only when it has a non-zero net flow or a note. Tapping a row reveals edit/delete. The pager shrinks to the page summary with previous/next.
- Show a single-account trend above holdings in `账户管理`, mirroring the VSIX single-fund trend: a `曲线` view plots the selected account's cash-flow-adjusted period return, and a `列表` view pages the snapshots (date, unit NAV, cumulative return, change since the previous snapshot) as one table that pairs two snapshots per row on desktop, split by a divider like the VSIX NAV list, and one snapshot per row on phones. Its period chips share `selectedPeriod` with `账户收益`.

### Account Data Model

```js
{
  id: "account-001",
  name: "招商证券",
  currency: "CNY",
  createdAt: "2026-08-05T10:00:00.000Z",
  updatedAt: "2026-08-05T10:00:00.000Z"
}
```

### Snapshot Data Model

```js
{
  id: "snapshot-001",
  accountId: "account-001",
  date: "2026-08-05",
  totalValue: 120000,
  netFlow: 5000,
  note: "追加资金"
}
```

### Field Definitions

| Field | Meaning | Rule |
| --- | --- | --- |
| Date | Snapshot date | Required |
| Total value | Manual account total value in account data; generated from holdings through the holdings management action for the previous trading day or current day, or by the daily auto-snapshot job for the previous trading day. Previous-trading-day snapshots use the A-share close of the snapshot date and fund latest disclosed unit NAV; current-day snapshots use A-share latest price and fund latest disclosed unit NAV. | Required, must be greater than 0 for new snapshots |
| Net flow | Net deposit or withdrawal between snapshots | Required, deposit is positive, withdrawal is negative, no cash flow is 0 |
| Note | Optional user note | Optional |

### Default Copy

Main title:

```text
PAM 投资组合与资产管理
```

Subtitle:

```text
从账户资产快照开始，追踪多个投资账户的收益曲线、回撤和风险指标。
```

Input help:

```text
总资产填账户总额；净流入填本次与上次之间的投入/取出。账户管理可用当前持仓市值生成上个交易日或当日快照。
```

Empty state:

```text
还没有投资账户。创建一个账户，并录入两条以上资产快照后，即可生成账户收益曲线。
```

### Demo Data

- Demo data is not displayed by default.
- A user-triggered demo data button may create sample accounts, more than one year of monthly snapshots with varied returns, and sample holdings.
- Demo data must be clearly labeled.
- If real user data already exists, demo data may only be added after confirmation.
- Demo data should be added as separate demo accounts rather than merged into real accounts.

### Data Portability

- Users can export all PAM local data as a JSON backup file.
- Users can import a PAM JSON backup file into the current browser.
- Import replaces current PAM accounts, snapshots, holdings, and preferences only after user confirmation.
- Import validates schema version, account records, snapshot records, and account references before applying data.
- Import normalizes holdings and drops holdings whose account references are not present in the imported account list.
- CSV import/export is out of scope for the first backup feature and can be added later for batch snapshot entry.
- Holdings are included in PAM JSON backups. Older backups without holdings are imported with an empty holdings list.
- The hide-amount preference is included in preferences, but exported account, snapshot, and holding data remains unchanged.

### Holdings

See `docs/specs/pam/holdings.md` for detailed holdings requirements, data model, quote scope, and acceptance criteria.

### Risk Exposure

See `docs/specs/pam/risk-exposure.md` for the `风险敞口` module: per-holding stop prices (a default distance below price when unset), planned principal loss against net contribution (survival line), projected drawdown from the unit-NAV peak after every stop-out (quality line), per-position risk, and a new-position calculator sized by 1R and the room under the survival line.

### Asset Allocation

See `docs/specs/pam/allocation.md` for the `资产配置` module. It covers cross-account allocation by holding asset class, coverage and stale-price share, per-account mix, account inclusion, target weights with a 5/25 tolerance band, drift and status, and class-level rebalancing amounts (buy-only new money or buy and sell). Allocation history (P3) is planned.

## 3. Calculation Spec

### Default Performance Method

PAM uses an account unit NAV method for the first release. The purpose is to exclude deposits and withdrawals from return calculations and make account performance comparable.

### Unit NAV Rules

- Sort snapshots by date ascending before calculation.
- The first valid snapshot initializes `unitNav = 1` and establishes the initial capital baseline.
- Account shares represent capital units.
- `netFlow` is treated as cash flow that occurred during the period ending on the snapshot date and is converted using the previous snapshot's unit NAV.
- Deposits increase shares and do not directly increase return.
- Withdrawals decrease shares and do not directly decrease return.
- Return series uses `unitNav / initialUnitNav - 1`.
- At least two valid snapshots are required for a visible performance curve.
- A first snapshot with `totalValue <= 0` is invalid for performance calculation.
- Any calculation step that creates zero or negative shares is invalid for that account.

### Suggested Formula

Initial snapshot:

```text
unitNav = 1
shares = totalValue / unitNav
netContribution = totalValue
```

Next snapshots:

```text
flowShares = netFlow / previousUnitNav
shares = previousShares + flowShares
unitNav = totalValue / shares
return = unitNav / initialUnitNav - 1
netContribution = previousNetContribution + netFlow
```

This formula is intentionally approximate for manual snapshot tracking. It is designed for clear user input and fair account comparison, not for precise intraday cash-flow attribution.

### Metrics

- Latest value: latest snapshot total value.
- Net contribution: first snapshot total value plus all later net flows.
- Cumulative profit/loss: latest value minus net contribution.
- Cumulative return: latest unit NAV relative to initial unit NAV.
- Selected-period return: latest unit NAV divided by the first available unit NAV at or before the selected period start, minus 1. If no anchor point exists before the period start, use the first point inside the selected period.
- Selected-period annualized return: selected-period return annualized by the actual number of days between the period anchor and latest snapshot. Do not display it when the span is shorter than 30 days.
- Max drawdown: largest decline from a unit NAV peak.
- Annualized volatility: standard deviation of snapshot-to-snapshot returns annualized by observed date intervals. The implementation should avoid pretending sparse manual snapshots are daily market data.
- Calmar ratio: selected-period annualized return divided by absolute max drawdown when drawdown is negative.
- Latest date: latest valid snapshot date.
- Overview latest snapshot date: the most recent valid manually entered snapshot date across calculable accounts.
- Overview data freshness: show how many calculable accounts share the latest snapshot date, so users can spot account data lag before comparing performance.
- Selected-period P/L: cumulative P/L at the latest snapshot minus cumulative P/L at the period anchor (value minus net contribution at each point), the same definition as cumulative P/L.
- Portfolio: all calculable accounts treated as one account and run through the same share-based unit NAV. On each date on which any account has a snapshot, the portfolio's total value is the sum of each account's latest snapshot on or before that date, and its net flow is the sum of the net flows recorded that day. An account's first snapshot counts as an inflow of its whole value, except on the portfolio's first date, where it forms the opening value. Portfolio total assets and cumulative P/L equal the sums over accounts, and the portfolio's period P/L equals the sum of the accounts' period P/L.
- Known portfolio limits: a lagging account is carried at its last snapshot value until it is updated, so the portfolio line steps on the day a catch-up snapshot arrives, and sparse accounts add small steps too. The portfolio return is time-weighted, so it is not the asset-weighted average of the account returns. An account whose shares reach zero (fully withdrawn) is invalid and drops out of totals and the portfolio, as before.

### Period Rules

- `1M`, `3M`, `6M`, `1Y`, and `3Y` are calendar lookback windows from the latest valid snapshot date across all calculable accounts. Every account uses that one start date, so a lagging account's window is not shifted back by its lag, and per-account period P/L adds up to the portfolio's.
- `YTD` starts from January 1 of the year of that latest snapshot date.
- `ALL` starts from the first valid snapshot.
- Summary cards, chart series, and account comparison table must use the same active period.
- Chart series are normalized to the active period anchor, so the latest chart value matches the account comparison table's selected-period return.
- When the user zooms or pans the chart manually, the chart enters a custom-range state: no period chip is shown as active, a note shows `自定义 <start> 至 <end>` with a `恢复<period>` button, and the hint explains that summary cards and the comparison table still use the selected period. Clicking any period chip or the reset button leaves the custom range. The custom range survives unrelated re-renders (privacy toggle, edits, theme switch).
- Preset-period chart returns must use the same anchor snapshot as the summary cards and account comparison table. A custom zoom uses the latest snapshot on or before the custom window start (falling back to the first available snapshot), so a range change never silently switches to a later snapshot as its baseline.
- The chart should keep personal-user review compact: use the y-axis `0%` tick and its normal gridline as the break-even reference rather than drawing a duplicate zero series, emphasize the `0%` tick label, include the subdued dashed annualized benchmark as a short `年化10%` legend item without adding it to the tooltip, and show max drawdown only for the selected highlighted account (or the only account in a single-account chart) as a faded area beneath the peak-to-trough curve. Peak and trough points have no text; the numeric drawdown percentage sits around the horizontal midpoint and lower third of the filled area so it does not collide with the latest-return label when the trough is the latest point. Hiding the benchmark through the legend also removes it from the y-axis range calculation.
- The chart return axis is placed on the right and should use the current visible period's values with compact, evenly spaced ticks on a 1-2-5 step sequence (`0.2%`, `0.5%`, `1%`, `2%`, `5%`, `10%`...). Tick rounding provides the natural top/bottom margin without adding another full interval, so short-range curves retain useful vertical separation. No extra hint is shown when the y-axis is scaled to the current window; accounts hidden through the legend do not affect the axis range.
- The chart labels lowest, latest, and highest return values only when one account is shown, when an account is selected, or while an account legend item is hovered in a multi-account chart; when the highest or lowest value matches the latest value, only the latest value is shown. The latest value uses the rise/fall color.
- Account lines use a dedicated six-hue series palette (`--chart-series-1..6`, blue, amber, magenta, cyan, violet, brown) that avoids red and green, which stay reserved for rise/fall and drawdown; from the seventh account on, hues repeat with a dotted line. Normal lines use a clearly visible 2.4px stroke; selecting or hovering an account keeps its own color and increases it to 3.6px while dimming the others to about 28% opacity. Snapshot dots appear only for genuinely sparse ranges with at most 12 visible snapshots and sufficient horizontal spacing, so daily `1M` data remains a continuous line.
- If fewer than two snapshots fall inside the visible range, the account is shown as data points without a connecting trend line and the chart explains that the range has insufficient snapshots.
- Tooltip rows are ordered with the selected account first and the remaining accounts by return, show each account's unit NAV alongside its return, retain each account's actual snapshot date, and stay open after a tap on coarse-pointer/mobile devices.
- Plain mouse-wheel scrolling over the chart scrolls the page; `Ctrl` + wheel (or trackpad pinch), drag, and the slider zoom or pan the chart.

### Invalid Data Cases

- Non-numeric total value or net flow.
- Negative total value.
- First snapshot total value less than or equal to 0.
- Missing date.
- Duplicate same-account same-date snapshot without update confirmation when the existing snapshot would be overwritten.
- Snapshot sequence that creates zero or negative shares.
- Insufficient snapshots for performance calculation.

### Data Versioning

Stored data should include a schema version so that future holdings, transactions, or allocation modules can migrate local data without corrupting account performance records.

## 4. Technical Design

### Directory Structure

```text
pam/
├─ index.html
├─ css/
│  ├─ shared.css         # tokens, base chrome, every module, and breakpoints that are not desktop/phone (460, 1100, 1540, orientation)
│  ├─ desktop.css        # min-width 720.02px rules (above 720px)
│  └─ mobile.css         # max-width 720px rules (loaded last)
└─ js/
   ├─ app.js
   ├─ config/
   │  ├─ i18n.js
   │  └─ state.js
   ├─ core/
   │  ├─ cloudSync.js
   │  └─ theme.js
   ├─ modules/
   │  ├─ accountPerformance/
   │  │  ├─ accountList.js
   │  │  ├─ accountTrend.js
   │  │  ├─ chartFullscreen.js
   │  │  ├─ metrics.js
   │  │  ├─ metricsPanel.js
   │  │  ├─ pager.js
   │  │  ├─ performanceChart.js
   │  │  ├─ snapshotForm.js
   │  │  ├─ snapshotTable.js
   │  │  └─ storage.js
   │  ├─ allocation/
   │  │  ├─ allocationMetrics.js
   │  │  ├─ allocationPanel.js
   │  │  └─ storage.js
   │  ├─ holdings/
   │  │  ├─ holdingsAllocation.js
   │  │  ├─ holdingsChartShared.js
   │  │  ├─ holdingsContribution.js
   │  │  ├─ holdingsMetrics.js
   │  │  ├─ holdingsPanel.js
   │  │  ├─ quoteApi.js
   │  │  ├─ snapshotValuation.js
   │  │  └─ storage.js
   │  └─ risk/
   │     ├─ riskExposure.js
   │     └─ riskPanel.js
   └─ utils/
      └─ formatter.js
```

### Storage Keys

```text
pam:v1:accounts
pam:v1:snapshots
pam:v1:holdings
pam:v1:preferences
```

Preferences include selected account, selected period, highlighted comparison account, comparison sort, active view, account-management action state, hide-amount state, theme, and language. Future modules should use the same `pam:v1:<domain>` pattern and must not use `fund-monitor-*` keys.

### Dependencies

- Native ES modules.
- ECharts CDN for charts (cdnjs primary, unpkg backup, 10-second timeout per source).
- Cloudflare D1 with browser `localStorage` as a local cache.
- Cloudflare Pages static hosting.

Account performance data synchronizes through the session-authenticated `/api/pam/data` Pages Function. Username/password login is the default; a personal high-entropy access key remains the bootstrap and recovery path. Either successful method creates a D1-backed session in an HttpOnly cookie, and the server derives the row owner from that session. Holdings quote refresh and holdings-generated snapshots continue to use `/api/quotes` for supported A-share and fund prices.

Daily auto snapshots run without a browser. A minimal Cron Worker (`workers/pam-auto-snapshot/`) calls the secret-protected `POST /api/pam/jobs/auto-snapshot` Pages Function at 07:30 and 09:30 Beijing time.
- It applies to every active user's holdings-valued accounts: at least one A-share or fund holding with a symbol. Manual snapshot add or edit does not change this, so an account keeps receiving auto snapshots. Accounts without CN/Fund holdings are skipped.
- It only adds the snapshot for the previous trading day D, taken from the reference-fund NAV date. It skips any account that already has a snapshot on or after D, never updates or deletes a snapshot, and does not backfill missed days.
- Auto snapshots store `source: 'auto'`, `netFlow: 0`, and an empty note; the snapshot table shows a localized "自动 / Auto" badge, and users edit the net flow afterwards when there was a deposit or withdrawal.

## 5. Acceptance Criteria

### Functional Acceptance

- `/pam/` opens an independent PAM page.
- PAM does not import or depend on `fundmonitor` business modules.
- Users can create, rename, and delete accounts.
- Deleting an account requires confirmation, including typing the account name exactly (after trimming), and removes its snapshots and holdings.
- Users can add, edit, and delete snapshots.
- Historical snapshots can be switched by account inside the snapshot table panel.
- The snapshot table pages newest-first records with the same pager as the account trend list. Wide screens pair two records per row in one table, split by a divider (20 per page); narrower screens show one record per row (10 per page). Phones keep it as one compact single-column table (date, total assets, net flow, actions; the note stays in the edit dialog) instead of per-record cards.
- Same-account same-date entries update the existing snapshot only after confirmation.
- Accounts and snapshots persist after page refresh.
- Two or more valid snapshots generate a performance curve.
- Deposits do not appear as artificial return jumps.
- Withdrawals do not appear as artificial return drops.
- Multiple accounts can be compared in one chart.
- Period switches update chart and metrics.
- Dark mode persists after refresh.
- Language selection persists after refresh.
- The amount privacy toggle masks money amounts while leaving latest prices, quantities, percentages, charts, and form inputs visible.
- Demo data can be generated only by user action.
- JSON backup export includes accounts, snapshots, holdings, and preferences.
- JSON backup import validates and normalizes data, then replaces local PAM data only after confirmation.
- Holdings quote refresh updates supported A-share and fund positions without blocking manual unsupported holdings.
- Snapshot generation from holdings previews date, account count, total value, overwrite warnings, and quote fallback warnings before writing snapshots.
- The daily job adds at most one `auto` snapshot per holdings-valued account and previous trading day, never overwrites or precedes an existing snapshot, and a tab left open overnight picks it up without a conflict prompt.
- Unauthenticated users cannot load PAM business data, and changing users in one browser cannot expose the previous user's cache.

### Data Acceptance

- Dates are sorted ascending before calculation.
- Invalid money inputs cannot be saved.
- Negative total value cannot be saved.
- A first snapshot with zero total value does not produce a performance series.
- Snapshot sequences that create zero or negative shares show an error state.
- Insufficient data shows a clear empty or guidance state.
- Two authenticated users cannot read or overwrite each other's owner-scoped D1 rows through the PAM API.

### UI Acceptance

- Desktop layout shows account performance, account management, holding entry, snapshot entry, chart, metrics, and tables clearly.
- Mobile layout remains usable for account switching, snapshot entry, holding entry, quote refresh, chart viewing, and table review.
- ECharts loading failure does not break the full page.
- Sensitive-data messaging makes it clear that authenticated business data is stored in D1 and cached locally in the current browser.

## 6. Implementation Tasks

- Create `/pam/` static page skeleton.
- Add independent PAM CSS variables and layout styles.
- Implement runtime state.
- Implement dark mode.
- Implement account and snapshot storage.
- Implement account unit NAV and metrics calculation.
- Implement account list and account actions.
- Implement snapshot form.
- Implement snapshot table.
- Implement performance chart and period switch.
- Implement overview cards and account comparison table.
- Implement demo data action.
- Implement empty, invalid, and insufficient-data states.
- Implement mobile responsive layout.
- Implement holdings management and `/api/quotes` integration.
- Implement per-user access-key authentication, D1-backed sessions and persistence, local-cache migration, and revision conflict protection.
- Implement JSON backup import/export.
- Implement snapshot generation from holdings.
- Implement hide-amount and language preferences.
- Update `README.md` and PAM specs with current behavior.
- Run local static verification.
