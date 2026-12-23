# PAM Technical Design

## Scope

- Tool: PAM
- Path: `/pam/`
- Spec source: `docs/specs/pam/sdd.md`
- Design target: current implementation baseline

## Architecture

PAM is a standalone static ES module application. It does not import `fundmonitor` code. Authenticated PAM data uses `/api/pam/data` with D1-backed username/password login, recovery access keys, and sessions; holdings quote refresh continues to use `/api/quotes`.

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
   │  │  ├─ backtestDialog.js
   │  │  ├─ backtestLink.js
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

Cloud resources are implemented in `functions/api/pam/[[path]].js` and the numbered D1 migrations under `migrations/`. Operator-side user provisioning is implemented by `scripts/create-pam-user.mjs`.

Daily auto snapshots are produced by `POST /api/pam/jobs/auto-snapshot`, implemented in `functions/api/pam/_autoSnapshot.js` and called by the minimal Cron Worker in `workers/pam-auto-snapshot/`. Pure valuation rules live in `pam/js/modules/holdings/snapshotValuation.js` and are imported by both the browser and the Pages Function, so manual and scheduled snapshots value holdings the same way. That module must not import `state.js`, `i18n.js`, `formatter.js`, or any DOM or local-timezone helper. Shared quote fetching lives in `functions/api/_lib/quoteSources.js`; the underscore folder keeps it out of Pages routing.

## Runtime State

`state.js` owns in-memory state:

```js
{
  accounts: [],
  snapshots: [],
  holdings: [],
  selectedAccountId: '',
  selectedPeriod: '3M',
  selectedHighlightAccountId: '',
  holdingFilters: { accountId: 'all', assetClass: 'all', market: 'all' },
  holdingSortKey: 'marketValue',
  holdingSortOrder: -1,
  holdingView: 'table',
  accountTrendView: 'chart',
  comparisonSortKey: 'periodReturn',
  comparisonSortOrder: -1,
  editingHoldingId: '',
  editingSnapshotId: '',
  activeView: 'analysis',
  assetDataAction: 'snapshot',
  assetDataMaintenanceOpen: false,
  amountsHidden: false,
  theme: 'light',
  currentLang: 'zh'
}
```

## Persistence

Storage keys:

```text
pam:v1:accounts
pam:v1:snapshots
pam:v1:holdings
pam:v1:allocation
pam:v1:preferences
```

Stored objects include `schemaVersion: 1`. Reads must tolerate missing or malformed data and return safe defaults.

`localStorage` is a local cache, first-migration source, and offline safety net. D1 is the source of truth after the browser is linked to an authenticated PAM user. `pam:v1:cloud-sync` stores synchronization metadata: cloud revision, pending domains, and the last linked user identity. `pam:v1:cache-owner` prevents one user from seeing another user's cached PAM data in the same browser profile.

The existing `pam_user_state.email` column and `userEmail` synchronization metadata are reserved for a future optional contact or notification identity. They are currently blank, do not participate in login, authorization, ownership, or cache isolation, and must not be treated as a verified email address. Authentication continues to use `pam_users.username`; any future email feature must add explicit collection and verification behavior before relying on these fields.

Cloud storage uses authentication tables `pam_users`, `pam_credentials`, and `pam_sessions`, plus normalized business tables `pam_user_state`, `pam_accounts`, `pam_snapshots`, `pam_holdings`, `pam_allocation`, and `pam_preferences`. `pam_allocation` and `pam_preferences` each hold one JSON document per owner. D1 stores HMAC-SHA-256 access-key hashes, per-user password salts and PBKDF2-SHA-256 password hashes, and SHA-256 session-token hashes; raw access keys, passwords, and session tokens are never stored there. Password derivation first applies the encrypted `PAM_KEY_PEPPER`, then 10,000 PBKDF2 iterations with a random 16-byte user salt. The PBKDF2 cost is bounded for the Cloudflare Pages edge CPU budget; the separately stored pepper prevents a D1-only leak from enabling offline password guesses. The server validates the `pam_session` HttpOnly cookie and derives `owner_id` as `user:<uuid>` from the session. Client-supplied user identifiers are never accepted for authorization. `/api/pam/data` supports authenticated full reads and domain-level replacement writes. Writes claim the expected revision and a unique write token in one D1 batch, preventing a stale client from modifying data.

Username/password is the default daily login. Access keys use `pam_<key-id>_<secret>` format, are shown once when an operator provisions a user, and remain the first-time password setup and recovery mechanism. After Access-key authentication, the browser requires a 12–128 character password before entering the workspace; using an Access key again allows password replacement. A successful login creates a seven-day opaque session; the raw token exists only in a `HttpOnly; SameSite=Strict; Secure` production cookie. Login, password changes, logout, and data writes require a same-origin browser request. Logout revokes the server-side session, and disabling a user or increasing `auth_version` invalidates that user's sessions.

The browser groups local writes by domain and debounces synchronization. An HTTP `409 revision_conflict` pauses synchronization and requires an explicit user decision; cloud data never silently overwrites pending local changes.

`pam:v1:preferences` stores selected account, selected period, highlighted comparison account, comparison sort, active view, account-management action state, hide-amount state, holdings view (`table`, `allocation`, or `contribution`; the retired `treemap` maps to `allocation`, and other invalid values, including the removed `bubble`, fall back to `table`), account trend view (`chart` or `list`; invalid values fall back to `chart`), theme, and language. `currentLang` supports `zh` and `en`; missing or invalid values fall back to `zh`.

## Data Rules

Accounts:

- `id` is generated on creation.
- `name` is required and trimmed.
- `currency` is fixed to `CNY` in first release.
- `createdAt` and `updatedAt` are ISO strings.

Snapshots:

- `id` is generated on creation.
- `accountId` must reference an existing account.
- `date` is required in `YYYY-MM-DD` format.
- In account data, `totalValue` is manually entered and must be greater than 0.
- First valid performance snapshot must have `totalValue > 0`.
- `netFlow` must be numeric and can be positive, negative, or 0.
- `netFlow` remains manually maintained by the user and represents the net cash flow between snapshots.
- `totalValue` is stored independently per snapshot, so adding or correcting a past snapshot's `netFlow` does not change later snapshots by default. When saving would change the cumulative net flow up to any later same-account snapshot, the snapshot form shows an unchecked "adjust later snapshot totals" option. If checked, each later snapshot's `totalValue` shifts by its cumulative net-flow difference (counted flow on or before its date after saving minus before saving), which also covers moved dates and same-day overwrites. The account's earliest snapshot is excluded from counted flow on both sides because the unit-NAV baseline ignores its `netFlow`, so editing the earliest snapshot's flow never shifts later totals. Saving is blocked if any adjusted total would become negative. Use it only when later totals were recorded without the cash movement.
- `source` is omitted for manual snapshots, `holdings` for snapshots generated in the browser dialog, and `auto` for snapshots written by the scheduled job. Server validation and client normalization both accept exactly these values.
- In holdings management, users can generate account snapshots from current holdings market value for either the previous trading day or the current day. For previous-trading-day snapshots, A-shares use the close of the snapshot date (the quote's `latestPrice` when the quote's `tradeDate` equals the snapshot date, such as weekends and holidays; otherwise `previousClose`), funds use latest disclosed unit NAV, and the snapshot date is resolved before writing snapshots from built-in ordinary-fund NAV disclosure references: `110001` 易方达平稳增长混合, `000001` 华夏成长混合, and `270002` 广发稳健增长混合A. If the built-in reference disclosure date cannot be obtained, the confirmation prompt states that the date has fallen back to the local previous trading day. For current-day snapshots, A-shares use latest price and fall back to previous close when latest price is unavailable, while funds use latest disclosed unit NAV. Generated snapshots use `source = 'holdings'`. The preview shows an editable net-flow input per account, defaulting to the same-day snapshot's `netFlow` when one exists and `0` otherwise; values typed in the preview survive recalculation when the resolved date is unchanged. Confirming may overwrite same-account same-date snapshots: `totalValue` is replaced, while the existing note is kept and `netFlow` comes from the preview input.
- Same-account same-date overwrite requires confirmation.

Holdings:

- `accountId` must reference an existing account.
- `name` is required and trimmed.
- `assetClass` is one of `stock`, `fund`, `bond`, `cash`, `other`.
- `market` is one of `CN`, `Fund`, `Cash`, `Other`.
- `quantity`, `costPrice`, and `currentPrice` must be finite numbers greater than or equal to 0.
- First quote refresh supports `CN` and `Fund`; unsupported markets remain manual.
- Cash holdings use amount mode: `quantity = 1`, `costPrice = currentPrice = cash amount`.
- Quote refresh updates current price, optional name, price source, and price update time only; cost, quantity, account binding, and notes remain user-maintained.

## Calculation Flow

`metrics.js` exports:

- `PERIODS`
- `buildAccountMetrics(accounts, snapshots, periodKey)`
- `buildPortfolioMetrics(metrics)`
- `buildAccountSeries(account, snapshots)`
- `getPeriodStartDate(latestDate, periodKey)`

Calculation steps per account:

1. Filter snapshots by account.
2. Sort by date ascending.
3. Reject account performance if fewer than two snapshots exist.
4. Initialize first snapshot with `unitNav = 1`, `shares = totalValue`, `netContribution = totalValue`.
5. For each later snapshot, convert `netFlow` to shares using previous unit NAV.
6. Reject the series if shares become zero or negative.
7. Store point-level unit NAV, return percentage, total value, net contribution, and profit/loss.
8. Filter points by active period for chart and period metrics. `buildAccountMetrics` computes one `periodStartDate` from the latest point across all calculable accounts and passes it to every account. Each metric exposes it (the account trend list uses it to mark the pre-period anchor) together with `periodProfitLoss`.

`buildPortfolioMetrics(metrics)` merges the valid accounts' points into one item list (union of dates; total value forward-filled per account; net flows summed per date; an account's first point counts as a flow of its whole value after the first date) and runs it through the same series builder and summary as an account. It returns the same metric fields plus `accountCount` and `syncedCount`, or `null` when no account is calculable.

Annualized volatility uses observed intervals:

```text
annualizedVolatility = stdev(periodReturns) * sqrt(365 / averageIntervalDays)
```

This avoids treating sparse manual snapshots as daily market data.

Selected-period annualized return uses the actual day span between the active period anchor and latest snapshot:

```text
annualizedReturn = (latestUnitNav / anchorUnitNav) ^ (365 / days) - 1
```

It is not displayed when the span is shorter than 30 days. Calmar ratio uses the fund-style definition:

```text
calmarRatio = annualizedReturn / abs(maxDrawdown)
```

## UI Composition

`app.js` coordinates rendering:

1. Check the server-side session and keep the application shell hidden if unauthenticated.
2. Isolate or clear the browser cache when the authenticated user changes.
3. Load ECharts only after authentication, then load state from storage.
4. Initialize theme and language.
5. Render account list and snapshot form.
6. Calculate metrics and render overview cards, chart, account comparison table, account trend, holdings views, and snapshot table.
7. Keep the snapshot table account switch synchronized with the selected account. The table pages newest-first snapshots with the shared `pager.js` controls. From 1080px it pairs two records per row in one table with the same divider as the trend list (20 per page; below 1100px the note column is hidden), and below 1080px it shows one record per row (10 per page); crossing that breakpoint re-pages so the first visible row stays on screen. paging resets when the selected account changes and otherwise keeps the current page (clamped) across edits and deletes. At ≤720px `renderSnapshotTable` also renders `.snapshot-list` from the same page of rows and CSS hides the table, like holdings: rows toggle in place from a module-level `expandedSnapshots` set and reuse the `edit-snapshot`/`delete-snapshot` actions. `renderPager` tags first/last as `list-pager-edge` and page numbers as `list-pager-number` so phones hide them.
8. Bind global actions and initialize D1 synchronization.
9. Persist user preferences after view, period, privacy, sort, language, theme, and account-selection changes.

UI modules render into fixed DOM containers and expose bind functions through global event handlers only where simple static HTML event binding is pragmatic.

Destructive and overwrite actions use an in-app confirmation dialog rather than browser `confirm` prompts. This includes deleting accounts, snapshots, holdings, overwriting same-day snapshots, importing backup data, and adding demo data when existing records are present.

Renaming an account uses the in-app `renameAccountDialog` (same structure as the add-account dialog), not the browser `prompt`. It trims the name, rejects an empty name inline, and shows `accountNameUpdated` on save.

Delete dialogs pass `danger: true`: the confirm button is red and Cancel takes initial focus, so a stray Enter does not delete. Account deletion also passes `requireText` (the account name); the confirm button stays disabled until the trimmed input matches exactly. `showConfirmDialog` and `updateConfirmDialogGate` in `pam/js/app.js` own this behaviour.

## Chart Design

The performance chart uses ECharts from CDN. `pam/js/app.js` loads `echarts@5.6.0` from cdnjs first and falls back to unpkg if that source errors or does not finish within 10 seconds. If both fail, chart areas show a notice and account management keeps working.

- X axis: date.
- Y axis: active-period return percentage, normalized from each account's period anchor point and rendered on the right side of the plot.
- Series: one line per valid account.
- Lines use straight segments between manually entered snapshots instead of smoothed curves, avoiding implied unobserved performance between data points. Preset ranges use `metric.periodPoints[0]`, exactly matching the metric/table anchor; custom ranges use the latest snapshot on or before the visible start. Snapshot dots are enabled only when there are at most 12 visible points and their minimum horizontal spacing is at least 16px; this prevents daily `1M` series from appearing dotted while retaining point cues for genuinely sparse manual snapshots. With fewer than two visible snapshots, the line is suppressed and only the data point plus an insufficient-data hint is shown.
- Series colors come from `--chart-series-1..6` in `pam/css/shared.css` (validated light and dark steps, no red/green hues). The color slot is the account's index in the full account list; slots past six reuse the hues with a dotted line. Normal/highlighted strokes are 2.4px/3.6px; highlight and legend hover keep the account color and dim the other lines to 28% opacity.
- The y-axis bounds always include zero; its regular split line acts as the break-even reference and its `0%` label is emphasized through rich axis-label text, avoiding a duplicate zero-value series or `markLine`. The chart also includes a subdued dashed, compounded `10%` annualized benchmark line from the active period anchor date. There is a single return axis on the right. The benchmark uses the stable internal series name `__benchmark__`, appears in the legend through the localized `benchmarkShort` formatter, and remains omitted from the tooltip.
- Legend labels show account names plus the short benchmark item; active-period account returns live in the overview cards and comparison table. Hiding the benchmark excludes it from y-axis bounds.
- When the chart is narrower than 520px (`isNarrowChart`), the legend is hidden and the grid top shrinks from 46px to 14px. `buildLegendSelected` and `isAccountVisible` then treat every series as shown, so a line hidden earlier on desktop cannot get stuck invisible without a legend. The mobile comparison list's dots, which use the same color slot, name the lines, and a static `chartLegendMobile` caption under the chart explains the dashed benchmark. `resizeChart` reapplies legend visibility, `selected`, and the grid top when the chart crosses the breakpoint.
- Below 720px the period chips render into `#returnsPeriodSwitch` as well as `#periodSwitch` (desktop and full screen). `#returnsPeriodSwitch` is a bar at the top of `#analysisView` that is `position: sticky` under the header at `--pam-header-height`, which `syncStickyHeaderOffset` measures on render and resize. On phones `.workspace` uses `overflow: clip`, because `overflow: hidden` would disable sticky. `#returnsSummary` (`renderReturnsSummary(metrics, portfolio)`) is the summary: four `.alloc-stats` tiles (latest total assets, period P/L, period return, data status) that replace the old overview cards and phone hero.
- The returns chart head on phones is `#chartCollapseBtn` (a `.panel-collapse-btn`: accent bar, title, chevron) and the full-screen button; the description and in-head chips are hidden. `state.returnsChartOpen` (a synced preference, default `false`) drives `renderPanelCollapse`, which toggles `.is-collapsed` on the panel and `aria-expanded` on the button; CSS hides `#performanceChartBody` only at ≤720px and never in full screen. Opening calls `resizeChart` on the next frame because the chart was `display: none`. In the compact layout `buildReturnMarkPoints` puts the latest label on the left of the point, as `accountTrend.js` does, and drops high/low labels within `CHART_MARKER_COLLISION_PX` of it.
- `账户管理` uses the same toggle for `#accountTrendCollapseBtn` and `#assetRecordCollapseBtn`, driven by `state.accountTrendOpen` and `state.assetRecordOpen` (synced preferences, default `true`). `renderPanelCollapses` runs before `renderAccountTrend` in `renderApp`. A folded trend chart has zero width, so `renderAccountTrend` skips drawing it, and opening it calls `renderApp` again. A `(max-width: 720px)` media-query change also calls `renderApp`, so the chart is drawn when desktop ignores the fold.
- Desktop folds (`DESKTOP_FOLDS` in `app.js`): each foldable panel's `h2` sits in a `.desktop-fold-title` with a `button[data-desktop-fold="<key>"]` chevron; keys are `returnsChart`, `comparison`, `accountTrend`, `holdings`, and `assetRecord`. A click on the title wrapper calls `toggleDesktopFold`, which updates `state.desktopFolded` (a synced preference: an array of folded keys, default `[]`, filtered by `normalizeDesktopFolded`) and calls `renderApp`, then resizes the returns, holdings, and account trend charts on the next frame, so a chart measured at zero size while folded draws on open. `renderDesktopFolds` toggles `.is-desktop-folded` on the button's `.panel` and sets `aria-expanded` and the expand/collapse label. CSS hides `.desktop-fold-body` (`#performanceChartBody`, `#comparisonBody`, `#accountTrendBody`, `#holdingsBody`, `#assetRecordBody`) only under `@media (min-width: 720.02px)`; below that `.desktop-fold-title` is `display: contents` and the chevron is hidden, so phone folds (`.is-collapsed`, `.panel-collapse-btn`) are a separate mechanism. On desktop the returns chart and account comparison heads are two-row grids (`shared.css`, `#analysisView .returns-chart-section:not(.is-fullscreen) > .returns-section-head` and `#analysisView .returns-comparison-section > .returns-section-head`): the `h3` title spans row 1, and row 2 holds the description, the chart's `#periodSwitch` range chips, and the chevron at the right edge, inside one hairline frame (a stretched `::after` on the head) that stays whether the panel is open or folded. While open, the body (`#performanceChartBody`, `#comparisonBody`) joins the head frame into one box: the section has no row gap, the body has no top border (the head frame's bottom edge divides them), the head frame's bottom corners are square, and the body's bottom corners are rounded. Folded, the head frame keeps all four corners. The comparison table's own bordered box is cleared while open. `.desktop-fold-title` is `display: contents` there so its children place on the grid while the wrapper keeps the click handler.
- Compact layout (`isCompactLayout`: ≤720px and not full screen) draws only `__portfolio__` from `buildPortfolioMetrics`, at the account trend chart's 240px height: a `--primary-color` line with an area fill and high/low/latest markers, no legend, no benchmark data, and the slider hidden (grid 28px top, 32px bottom). `--primary-color` is none of the six account hues, so the portfolio stays distinct when full screen draws accounts in their usual slots. Full screen opened from a phone (`isChartFullscreenFromCompact`) draws the portfolio and every account with the legend and benchmark; desktop never draws the portfolio. `resizeChart` and `rebaseChart` use `replaceMerge: ['series']` because entering or leaving the compact layout changes which series exist, and `resizeChart` also re-applies the slider visibility and grid.
- The mobile ranking (`renderComparisonMobile`) rows are `<button data-expand-account>` toggles that open their details in place from a module-level `expandedComparisonRows` set, like the holdings list. Rows show a diverging `.cmp-row-bar` scaled to the largest absolute period return and period P/L; open rows add the risk metrics, cumulative P/L, and a `data-goto-account` button that selects the account and switches to `账户管理`. The phone sort select adds `periodProfitLoss`.
- `#chartFullscreenBtn` (`chartFullscreen.js`, phones only: hidden above 720px) opens `#performanceChartPanel` as a full-viewport landscape view (`.is-fullscreen`, `html.chart-fullscreen-open`). It requests element full screen plus `screen.orientation.lock('landscape')` (Android Chrome); if full screen is unavailable (iPhone Safari), or the lock fails while a touch screen is held upright, it uses a fixed overlay that CSS rotates 90deg under `(orientation: portrait) and (pointer: coarse)`, so turning the phone drops the rotation. The `.workspace` and panel `backdrop-filter` is removed while open because it would otherwise contain the fixed overlay. The view hides the description and mobile caption and puts the chips in the head row; at that width `isNarrowChart` is false, so the legend returns. The button, Esc, or leaving native full screen closes it, and each open/close calls `resizeChart`.
- Lowest, latest, and highest return point markers are shown only for single-account charts, the selected account, or the legend-hovered account in multi-account charts; if the highest or lowest return value matches the latest value, only the latest value marker is shown.
- Charts are created through `initChart` in `holdingsChartShared.js`, which passes the ECharts locale (`EN`/`ZH`) from `state.currentLang`, so time-axis month names follow the language toggle rather than `<html lang>` at load time. An instance cannot change locale, so the returns and account-trend charts are recreated when `isChartLocaleCurrent` reports a stale one; holdings charts are rebuilt on every render already.
- Tooltip rows use aligned account names, right-aligned percentage values, and a muted unit NAV (4 decimals, no label) for multi-account readability. The selected account is first, remaining rows sort by return, and a row whose nearest point is not on the title date shows its own snapshot date. Coarse-pointer devices trigger the tooltip by click and keep it visible. Tooltip, axes, legend, and slider read theme CSS variables, and the app re-renders after a theme toggle so the chart follows the theme.
- Marker labels use a surface-colored text halo; the high label moves to the left of its point when it is within 64px of the latest label, and the low label moves to the right when it sits on the axis floor.
- Active account highlight dims other series to 28% opacity and shows the max drawdown for the selected account (or the only account in a single-account chart). The drawdown series follows the peak-to-trough curve and uses `areaStyle.origin: 'start'` with a vertical `--negative-color` gradient (20% to 2% alpha) toward the plot floor. Peak and trough remain unlabelled marks. A third invisible `markPoint` carries only the numeric drawdown percentage at the peak/trough time midpoint; its y coordinate interpolates the curve there and then places the label 32% of the way up from the y-axis floor. The drawdown series is always emitted (empty when there is no drawdown) so merge-mode updates clear stale fills and points. Unselected accounts do not show drawdown.
- The performance chart supports `Ctrl` + wheel / pinch zoom, drag panning, and a visible ECharts slider. Presets retain the shared metric/table anchor; custom windows rebase accounts from the latest snapshot on or before the window start, while benchmark, markers, and drawdown follow that visible window. ECharts' inside dataZoom swallows every wheel event over the plot regardless of `zoomOnMouseWheel`, so a capture-phase `wheel` listener on the chart container stops non-`Ctrl` wheel events before they reach ECharts and the page keeps scrolling.
- A user zoom stores an absolute custom window (`customZoomWindow`) that clears the active chip and shows `#chartRangeNote`; it is reapplied on every re-render until a period chip or `#chartRangeReset` clears it, or until it no longer overlaps the data.
- The chart instance is reused across renders (`setOption` with `replaceMerge: ['series']`) instead of being disposed, so unrelated re-renders do not reset zoom or flash. Series have stable ids; legend visibility is kept per account name and excluded accounts are left out of the y-axis range and drawdown.
- ECharts `aria` is enabled with a generated description of the visible window and each visible account's latest return.
- The return axis range is calculated from the current visible window and snapped to compact, evenly spaced ticks on a 1-2-5 sequence with a `0.2%` minimum step. The snapped bounds provide natural margin without an additional padding interval; no separate hint is shown when the y-axis follows a partial visible window. Narrow charts (under 520px) request fewer date ticks.
- Period chips update chart and metrics together.
- If ECharts is unavailable, show an inline warning without blocking account management.

### Account Trend

`accountPerformance/accountTrend.js` renders `#accountTrendPanel` in `账户管理` for `state.selectedAccountId`, following the VSIX single-fund trend's chart/list switch.

- Rows come from `metric.periodPoints`, so the period anchor matches the overview cards and comparison table. Period return is `unitNav / anchor.unitNav - 1`; change compares each snapshot's unit NAV with the previous snapshot in the full series (the first snapshot has none).
- `chart` draws one straight-segment line with a light area fill, a right-side return axis that always includes 0% (same 1-2-5 tick snapping as the performance chart), and low/high/latest marks. The latest label opens to the left of the point; low/high labels are dropped when they equal the latest value, sit at 0%, or are within 72px of the latest point. The tooltip shows period return, unit NAV, change, and masked-aware total assets. It has no zoom, benchmark, or drawdown overlay.
- `list` shows newest-first rows of date, unit NAV (4 decimals), cumulative return, and change, 20 per page in one table that pairs two snapshots per row like the VSIX NAV list: the left half holds the first half of the page, the right half continues with the rest after a divider (`list-half-start`), and a short right half leaves a blank cell. Below 720px it is a single table with 10 rows per page; crossing that breakpoint re-pages the list so the first visible row stays on screen. Pages have first/prev/numbered/next/last controls from the shared `pager.js`. A pre-period anchor snapshot is a baseline only and is left out of the list. Paging resets when the account or period changes.
- The period chips and the chart/list switch share one toolbar in the panel header, period first. On desktop it sits beside the title; when it no longer fits there the whole toolbar moves to its own row, and below 720px the toolbar uses `display: contents` so the chart/list switch joins the title row and the period chips fill the next row as a seven-column grid.
- Period chips write the shared `state.selectedPeriod`. The view switch is hidden when the account has fewer than two valid snapshots; the panel then shows the metric error instead.
- The chart is created only when its container has a width, so it is disposed while `账户管理` is hidden and recreated on return. Without ECharts the chart view shows `chartLibraryFailed`; the list view still works.

## UI/UX Refinements

- Overview cards prioritize account readiness, total assets, profit/loss, best period performer, and data synchronization.
- Data synchronization is shown as accounts updated to the latest snapshot date over calculable accounts.
- Snapshot input includes short inline guidance for total value, net flow, and unit-NAV return logic.
- Account list items expose readiness status and selected-period return to reduce navigation ambiguity.
- Account performance is compared in a sortable table rather than per-account cards, because table rows make return, drawdown, volatility, asset value, and data freshness easier to compare across accounts.
- The header includes a lightweight hide-amount toggle. When enabled, rendered money amounts use `****`, while quantities, latest prices, percentages, chart returns, calculations, form inputs, and JSON backups remain unchanged. Money amounts render as localized numbers without a `CN`/currency prefix.
- Numeric display is formatted by value type: money amounts use localized grouping with exactly 2 decimal places; returns, drawdowns, volatility, and tooltips use 2 decimal places; portfolio weights use 2 decimal places without a leading positive sign; holding prices use fixed 4 decimal places for funds, fixed 3 decimal places for stocks, and fixed 2 decimal places for cash and other assets; chart axis percentages use 0-1 decimal places to reduce visual noise. User-entered and stored numeric values are not truncated by display formatting.
- The header includes a Chinese/English language toggle. Static HTML uses `data-i18n`, `data-i18n-title`, `data-i18n-placeholder`, and `data-i18n-aria-label`; dynamic render modules use `t()` from `pam/js/config/i18n.js`. The language preference is persisted separately from Fund Monitor and PAM does not import Fund Monitor i18n code.
- Comparison table labels use fund-style account performance terms. `区间收益`, `年化收益`, `最大回撤`, `年化波动`, and `卡玛比率` are controlled by the active period switch.
- The top module navigation includes `账户收益` and `账户管理` alongside disabled future modules, keeping performance review separate from data maintenance while combining account snapshots and holdings under one account-scoped page.
- The top navigation exposes module-specific context actions on the right for `账户管理` (snapshot and holding forms, add-account dialog). Batch actions `生成` (generate snapshots) and `刷新` (refresh quotes) sit in the `账户管理` panel head (`.alloc-head-actions` in `.accounts-head`), like the header actions of `资产配置` and `风险敞口`, and are not in the navigation bar. On desktop that head holds four icon-only ghost buttons (`.alloc-head-icon`, one 36px square each, shared size from `desktop.css`): `#generateSnapshotsBtn`, `#refreshQuotesBtn`, `#accountRenameBtn` (pencil), and `#accountDeleteBtn` (trash). Each keeps its text in `title` and `aria-label` through `data-i18n-title`. The rename and delete buttons start `hidden`, and `renderAccountList` toggles them off when there are no accounts. There is no `...` menu in the desktop head; the add actions live only in the floating `+` menu. On phones (≤720px) the module tabs move to a fixed bottom bar and the header stays sticky at the top. The head's `生成` and `刷新` icons are hidden (`#assetDataView .accounts-head .alloc-head-actions`). The account chip bar keeps its own `...` menu (`#accountMobileMenu`, beside the chips) with `生成快照`, `刷新行情`, `修改名称`, and `删除账户`. The floating `+` menu (`#accountFloatingActions`) carries only `新增账户`, `新增持仓`, and `新增快照`, on both desktop and phones. On desktop the `+` can be dragged and is clamped into the viewport on resize; the clamp skips the 0×0 rect it measures while another view hides it (which would otherwise pin it to the top-left) and runs again after `switchView`.
- `账户管理` is one `.management-panel` (`.accounts-panel`) holding one `.alloc-content` grid, styled with the shared `alloc-*` classes from `shared.css` and the account rules in `shared.css`. Its summary is `renderAccountSummary` (`#accountSummary`, four `alloc-stats` tiles). Accounts are picked from `#accountSwitchBar` in `accountList.js`, one `.account-chip` per account, rendered by `renderAccountList`. Rename and delete act on the selected account through `#accountRenameBtn` and `#accountDeleteBtn` on desktop, or through `#accountMobileRenameBtn` and `#accountMobileDeleteBtn` in the phone `...` menu. Trend, holdings, and records keep their IDs and fold toggles. On web, users drag account chips to reorder them; the persisted `accounts` array order is the display order. The floating `+` menu owns the `addAccountToolbarBtn`, `addSnapshotBtn`, and `addHoldingBtn` IDs, and the head's add actions were removed with the desktop `...` menu.
- Mobile type floor (≤720px): text fields and selects use 16px (weight 600, number fields 700) because iOS Safari zooms the page when a focused field is smaller; `text-size-adjust: 100%` stops iOS enlarging text in landscape.
- Mobile type scale (≤720px): one scale for every phone screen, in the "Phone type scale" block near the start of `mobile.css`, defined as `--type-*` tokens on `.app-shell` and `.asset-dialog`. Roles: display 19/700 (hero and allocation headline figures), title 16/700 (every panel title, fold toggle, and dialog title; the header title is 18/700), figure 15/700 (row names and primary figures, section heads), body 14 (descriptions and notices at 400, secondary table and detail figures at 600), control 13/600 (chips, tabs, buttons, menus; active chip or tab 700), caption 12/500 (labels, sub-lines, dates; signed secondary amounts 600). Labels step back by `--muted-text`, not weight. Weights stay within the loaded Inter weights (400-700), so nothing is synthesized; the global heading rule's 900 and negative tracking apply on desktop only. All phone text uses tabular numerals. The three-figure hero rows (`.returns-summary-stats`, `.account-summary-stats`) size with their card: the card is an inline-size container and the figures use `clamp(14px, 5cqi, 19px)`, so a 7-digit total stays whole at 360px without widening the page.
- Desktop design system (>720px): the "Desktop design system" block in `desktop.css` defines `--d-*` tokens on `.app-shell` and `.asset-dialog` and mirrors the phone scale one step larger. Type: display 28/700 (every headline figure: `账户收益` overview cards, `资产配置` stats, holdings summary, holdings chart stats), title 18/700 (panel and dialog titles; the header title is 30/700), section 15/700 (section heads, form steps, and account-card figures, sized so a 7-digit total fits a card's three columns), figure 14/600 (table cells, row names and figures), body 13/400 (descriptions, notices), control 13/600 (buttons, chips, tabs, selects; active chip or tab 700), caption 12/500 (labels, table heads, sub-lines; badges 600). Labels step back by `--muted-text`. Weights stay within 400-700 and figures use tabular numerals; the global heading (900) and control (800) rules are overridden here. Controls use three heights (32 compact for row actions, pager, and card menus; 36 standard for header icons, chips, toolbar actions, and selects; 40 for module tabs and primary submits) and one 10px radius. Surfaces: panels 24px, cards 18px. All tables share 12/500 heads, 14/600 cells, and 10px vertical padding. Phone styles are unaffected.
- Desktop surfaces (>720px), aligned with Backtest: the "Desktop surfaces" block after the desktop design system in `desktop.css`, overrides its title and surface sizes. The page background is flat `--background-color` (no gradient wash or grid). The header is one sticky bar (`position: sticky` at the top, on the page background with a bottom hairline) holding the brand, the module tabs, and the actions; the header title is 22/700 and the brand mark 42px. From 1280px the module tabs sit on the same line as the brand and actions; from above 720px to 1279px they take a full-width second row under them, so the sticky bar stays at two rows. The above-720px–1279px band also hides the sync status label. Module tabs are a segmented control (white bordered track, 34px tabs, active tab `--primary-soft` with `--primary-color` text). On phones the tabs remain a fixed bottom bar. The workspace is a plain 20px-gap stack of panels. Each panel is one `--surface-color` surface with `--border-color`, `--radius-lg` (14px), and `--shadow-md`; panel heads have no fill and panel titles are 16/700 with no accent bar. Overview cards are their own surfaces; cards inside a panel (account cards, allocation stats) use `--surface-muted` with no shadow. Table boxes use `--radius-md` and a `--surface-muted` head row. Buttons, chips, and switches are flat with a border and no shadow or gradient; period and view chips are pills like Backtest presets (active: primary border and `--primary-soft`). Primary buttons and the floating add button are solid `--primary-color`. Dialogs follow the panel surface. Data fills (allocation weight cells, position bars, rise/fall colours) are unchanged. Phone styles are unaffected.
- Phone surfaces (≤720px), aligned with Backtest: the "Phone surfaces" block in `mobile.css` (after the phone type scale), applies the same surface language to phones without changing layout, interaction, or the phone type scale. The page background is flat; the workspace is no longer a rounded card, so panels sit directly in the 12px page gutter and the sticky period/account bars bleed to the screen edge. The header, sticky bars, and bottom module tabs are solid `--surface-color` with a hairline (no blur). Each panel is one surface with `--border-color`, `--radius-lg`, and `--shadow-sm`; panel heads have no fill, and neither titles nor fold toggles carry an accent bar. Cards inside panels use `--surface-muted`. Segmented switches (period bar, account bar, chart and holdings view switches) are a muted track whose selected segment is a white tile with `--primary-color` text; the active bottom tab is a `--primary-soft` tint. The holdings filter row has no frame. Floating-menu items (both breakpoints) are white bordered tiles with primary text; the floating toggle and primary buttons are solid `--primary-color`. The returns chart full screen stays edge to edge. Data fills and rise/fall colours are unchanged.
- Returns layout (`账户收益`): one `.management-panel.returns-panel` laid out like `资产配置` and `风险敞口`. Its head holds the title and description; its `.alloc-content.returns-content` grid holds the summary (`#returnsSummary`, `.alloc-stats.four`), the chart section (`#performanceChartPanel`, `.returns-chart-section`), and the account comparison section (`.returns-comparison-section`). Section titles are `.alloc-section-title` (`h3`), and the comparison table and phone ranking reuse the `.comparison-table` and `.comparison-mobile` class names. Styles are split across `shared.css` (the returns head and section rules), `desktop.css`, and `mobile.css` (the phone ranking and full-screen rules), and reuse the `allocation` stat and head rules in `shared.css`'s stat and head rules. Account management keeps its own shared styles in `shared.css`, and the Returns-only overview, hero, and page-surface rules were removed from them.
- Returns on phones (≤720px): the sticky period bar sits under the header; each section head is one left-aligned row, with the chart's fold toggle on the left and the full-screen button on the right (`.returns-section-head`, set on the head itself because the shared `split-head` rules would otherwise centre it). The landscape full-screen view keeps the title and period chips and hides the fold toggle and description (`.returns-chart-section.is-fullscreen`, set last in `mobile.css`). Desktop folds use `.returns-section` as the panel for `is-desktop-folded`.
- Account management desktop heads (`shared.css`, `#assetDataView .accounts-section-head`, the same frame as the returns heads): the description (`.accounts-desc`, including `#holdingContext`, which JS writes) now sits in the head after the title, not in the body. Phones hide the trend and records descriptions and the holdings description (`#holdingContext`, `#assetDataView .asset-holdings-panel > .accounts-section-head > .accounts-desc`, `display: none`). The `.desktop-fold-body` joins the open head frame, and the holdings and records tables clear their own bordered box there. The holdings toolbar (view switch and filters) sits in the head's second row beside the description, and the filtered totals (`.holding-summary`, all three figures) sit at the right of that second row, before the chevron (`#assetDataView .asset-holdings-panel > .accounts-section-head` overrides the shared grid for this panel only; the title takes the first row alone).
- `renderAccountList` also renders `#accountSwitchBar`, a bar at the top of `#assetDataView` that is sticky under `--pam-header-height` like `#returnsPeriodSwitch`. Its `.period-chip.account-chip` buttons call `onSelect`, and the bar is hidden when there are no accounts. `scrollAccountCardIntoView` also centers the active chip in the bar. At ≤720px, `#holdingsPanel > .accounts-section-head > .accounts-desc` (`#holdingContext`) and a non-error `#holdingMessage` are hidden. The summary's three figures are a flex row sized to content, so a long total takes width from the shorter percentages instead of truncating.

The holdings figures exist twice in the markup: `#holdingSummary` in the desktop head, and `#holdingSummaryMobile` (`.holding-summary-mobile`) between the `持仓明细` fold toggle and the toolbar. `renderHoldingSummary` (`holdingsPanel.js`) writes the same markup into both and toggles `hidden` only on the head copy; CSS picks which copy shows. Phones show the mobile copy as an even three-column grid (`mobile.css`, ≤720px), hide the head copy, and hide the mobile copy when `#holdingsPanel.is-collapsed`. Desktop hides the mobile copy by default (`shared.css`). The mobile copy has no `order`, so it keeps its DOM position after the toggle.
- `renderHoldingTable` renders `.holding-list` after the table from the same sorted rows. At ≤720px CSS hides the table and shows the list. Row expansion is a module-level `expandedHoldings` set, toggled in place without a re-render, like the allocation class rows. Edit/delete inside a row reuse `data-holding-action`.
- Snapshot and holding forms are bound to the selected account. To record data for a different account, the user switches account cards before opening the form.
- When the holding type is cash, the form accepts a cash balance and hides instrument-only fields such as code, market, quantity, and cost price.
- The interface favors compact decision screens: shorter copy, fewer decorative elements, four summary tiles, and table-first comparisons.

## Demo Data

Demo data is generated only through user action.

- If no data exists, demo accounts are added directly.
- If data exists, user confirmation is required through an in-app dialog instead of the browser `confirm` prompt.
- Demo account names are prefixed with `示例`.
- Demo accounts include deterministic monthly snapshots covering more than one year and representative holdings for account-management views.

## Data Import And Export

PAM supports JSON backup import and export for portable recovery alongside cloud synchronization.

Export payload:

```js
{
  app: 'pam',
  schemaVersion: 1,
  exportedAt: '2026-08-05T10:00:00.000Z',
  data: {
    accounts: [],
    snapshots: [],
    holdings: [],
    allocation: { excludedAccountIds: [], updatedAt: '' },
    preferences: {}
  }
}
```

Import behavior:

- Accept only `app: 'pam'` and `schemaVersion: 1`.
- Normalize accounts, snapshots, holdings, allocation, and preferences before applying.
- Drop snapshots whose `accountId` does not exist in the imported accounts.
- Drop holdings whose `accountId` does not exist in the imported accounts.
- Drop excluded allocation ids that do not exist in the imported accounts.
- Older backups without holdings import with `holdings: []`; backups without allocation import with every account included.
- Replace current local PAM data only after confirmation.
- Cache imported data locally and queue it for authenticated cloud synchronization after confirmation.

## Auto Snapshots

The Cron Worker `workers/pam-auto-snapshot/` fires at `30 23 * * *` UTC (07:30 Beijing, phase `early`) and `30 1 * * *` UTC (09:30 Beijing, phase `final`). It has no D1 binding and no business logic: it only POSTs `{ "phase": "early" | "final" }` to `/api/pam/jobs/auto-snapshot` with `Authorization: Bearer <PAM_JOB_SECRET>`, logs the returned summary, and throws on a non-2xx response so the run shows as failed.

The endpoint accepts only `POST` (`405` otherwise) and only the bearer secret, compared through fixed-length digests. Session cookies are ignored so a signed-in browser can never trigger it cross-site. It returns `503` when `PAM_JOB_SECRET` is missing or shorter than 32 characters, `401` for a wrong or missing secret, and `400` for an invalid phase. Responses use `Cache-Control: no-store`.

Each run:

1. Resolves D as the latest `navDate` of the built-in reference funds. D must be before today in Beijing time and no older than 10 days; otherwise the run ends without writes. There is no weekend-only fallback.
2. Reads active users' revisions, accounts, whether a snapshot on or after D exists, and holdings in one D1 batch, so the revision used later matches the valued data.
3. Keeps only accounts that are holdings-valued (at least one `CN`/`Fund` holding with a symbol; the source of earlier snapshots, manual or not, is ignored), have no snapshot on or after D, and were created no later than the end of D in Beijing time. Runs with no such account end before fetching holding quotes, which is the normal weekend and holiday path.
4. Fetches de-duplicated holding quotes once and values accounts with the shared rules. Fund NAVs whose `navDate` is not D are stale; quotable holdings that fall back to the manual price are fallbacks. Phase `early` defers accounts with any stale or fallback price to `final`; `final` writes them and reports the counts. Non-finite or non-positive totals are skipped; totals are rounded to 2 decimals.
5. Writes all users in one batch. For each user it claims `revision = revision + 1` with a new `write_token` only if the revision still equals the value read in step 2, then inserts `{ netFlow: 0, note: '', source: 'auto' }` rows gated by that token with `ON CONFLICT DO NOTHING`. A lost claim skips that user until the next run. Users with nothing to insert keep their revision. The job never updates or deletes an existing snapshot.
6. Returns `{ phase, date, users, accounts, inserted, deferred, stalePrices, fallbackPrices, conflicts, skipped, reason, durationMs }`. The summary contains no amounts.

There is no history backfill: a missed day is not filled later. While D is unchanged, a deleted auto snapshot is regenerated by the next run; entering a manual snapshot for that date keeps it out.

## Sync Conflict Handling

Snapshot sync is full replace, so a stale browser must never PATCH over rows another writer added.

- The cloud wins whenever its revision has moved. A `409` on PATCH, or a page load with pending edits whose base revision differs from the cloud, loads the latest cloud data and discards the unsynced local edits. The client never uploads on a stale base revision, so another writer's rows (including `auto` snapshots) are never full-replaced away.
- When the discarded edits include accounts, snapshots, or holdings, the app shows a message asking the user to review and re-enter them. Preference-only losses (view, period, filters) are silent.
- If loading the cloud data fails after a `409`, sync pauses with the stale base revision kept. The next reload or `online` retry sees the moved cloud revision and loads it, never uploading.
- When a tab becomes visible with nothing pending, the client GETs `/api/pam/data` and silently applies it if the revision changed, so tabs left open overnight pick up auto snapshots before the next edit.

## Quote API

`/api/quotes` normalizes supported quote responses into JSON.

```text
/api/quotes?items=CN:600519,Fund:003026
```

- `CN` uses batched Sina A-share quote data first and batched Eastmoney stock quote data as fallback. Shanghai exchange-traded funds such as `510300` are treated as Shanghai `CN` instruments when they are stored as stock holdings.
- `Fund` uses Eastmoney fund comparison data and normalizes the refresh price to the latest disclosed unit NAV, not the intraday estimated NAV.
- Unsupported markets are returned in `failedItems`.
- A-share quotes include `tradeDate` in China time; fund quotes include `navDate` and `snapshotUnitNav`.
- Fetching and parsing live in `functions/api/_lib/quoteSources.js` (`fetchQuotes(items)`), shared with the auto-snapshot job; `functions/api/quotes.js` only parses the request and builds the response.
- Quote refresh updates only current price, name when available, price source, and price update time.
- The endpoint accepts up to 40 unique `market:symbol` items and returns `Cache-Control: no-store`.

## Asset Allocation

`风险敞口` details live in `docs/specs/pam/risk-exposure.md`. `app.js` builds risk metrics on every render from `buildHoldingsMetrics(...).allRows` filtered by `riskScope`, plus the scope's share-based NAV series (`buildAccountSeries` for one account, `buildPortfolioMetrics` over `ALL` for every account), and passes them to `renderRiskPanel`. `activeView` accepts `risk`. `riskScope` and `riskSettings` are preferences; `stopPrice` lives on holdings. The holdings sync write is an upsert that keeps `stop_price` when the key is missing, so clients that predate stops cannot clear them. `riskExposure.js` stays free of DOM, `state`, i18n, and local-date helpers.

`资产配置` details live in `docs/specs/pam/allocation.md`. `app.js` builds allocation metrics on every render from `buildHoldingsMetrics(...).allRows`, tagging each row with `isStalePrice`, and passes them to `renderAllocationPanel`. `activeView` accepts `allocation`. The account exclusion list, target weights, and tolerance band form the `allocation` sync domain, not a preference, so a conflict that discards them shows the loss message; `allocationRebalanceMode` is a preference. The Pages Function imports `normalizeTargets` and `normalizeBand` from `allocationMetrics.js` to validate writes, so that module must stay free of DOM, `state`, i18n, and local-date helpers.

## Verification

Minimum verification:

- Static file path exists at `/pam/`.
- ES modules load without syntax errors.
- Account and snapshot CRUD work locally.
- Holding CRUD, quote refresh, and snapshot generation from holdings work locally.
- The auto-snapshot endpoint rejects missing, wrong, and cookie-only credentials, inserts `auto` snapshots once per account and D, and leaves revisions unchanged on a no-op rerun.
- A `409` loads the latest cloud data without uploading, and a reload with pending edits on a moved cloud does the same.
- JSON backup export/import round-trips accounts, snapshots, holdings, and preferences.
- Refresh persists data.
- Deposits and withdrawals do not create artificial performance jumps.
- Mobile layout remains usable.
