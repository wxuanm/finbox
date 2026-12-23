# PAM Implementation Tasks

## Phase 1: SDD Baseline

- [x] Create PAM SDD requirements document.
- [x] Review and namespace PAM spec under `docs/specs/pam/`.
- [x] Create technical design document.
- [x] Create implementation task document.

## Phase 2: Static Tool Skeleton

- [x] Create `pam/index.html`.
- [x] Create `pam/css/variables.css`.
- [x] Create `pam/css/main.css`.
- [x] Create `pam/js/app.js`.
- [x] Create module directories.

## Phase 3: Data And Calculation

- [x] Implement runtime state.
- [x] Implement storage with `pam:v1:*` keys.
- [x] Implement account unit NAV calculation.
- [x] Implement period filtering and metrics.
- [x] Implement format helpers.

## Phase 4: UI Modules

- [x] Implement account list and account actions.
- [x] Implement snapshot form and edit mode.
- [x] Implement snapshot table with account switch.
- [x] Implement overview and metric cards.
- [x] Implement performance chart and period switch.
- [x] Implement demo data action.

## Phase 5: Polish And Docs

- [x] Implement dark mode persistence.
- [x] Implement empty, insufficient-data, and invalid-data states.
- [x] Implement responsive mobile layout.
- [x] Update `README.md` with PAM details.
- [x] Run local verification.

## Phase 6: Holdings Management

- [x] Add holdings SDD and technical design.
- [x] Integrate holdings into `账户管理` navigation.
- [x] Implement holdings storage with `pam:v1:holdings`.
- [x] Implement holdings metrics.
- [x] Implement holding form, filters, and sortable table.
- [x] Include holdings in demo data and JSON import/export.
- [x] Add `/api/quotes` for A-share and fund quotes.
- [x] Implement quote refresh for supported holdings.
- [x] Update README and run verification.

## Phase 7: Current Baseline Synchronization

- [x] Implement Chinese/English language persistence.
- [x] Implement JSON backup import/export.
- [x] Implement in-app confirmation dialog for destructive and overwrite actions.
- [x] Implement holdings-generated snapshot preview and confirmation.
- [x] Implement amount privacy without hiding latest prices.
- [x] Render money amounts without a visible `CN`/currency prefix.
- [x] Sync SDD, technical design, holdings spec, and task status with completed implementation.

## Phase 8: Authenticated Cloud Persistence

- [x] Add the normalized D1 schema and migration.
- [x] Add per-user access-key login, D1-backed sessions, and HttpOnly session cookies.
- [x] Scope every `/api/pam/data` query by the server-derived PAM user identity.
- [x] Add operator-side user provisioning without storing raw access keys.
- [x] Retain `localStorage` as a cache and add confirmed first-run migration.
- [x] Add domain-level debounced synchronization and revision conflict protection.
- [x] Add cloud status UI and deployment documentation.

## Phase 9: Production Rollout And Credential Recovery

Current checkpoint (2026-09-29):

- [x] Configure the production Pages D1 binding as `PAM_DB` for database `finbox-pam` (`ae3d617e-42e4-4c32-8d07-f192e40244fc`).
- [x] Configure `PAM_KEY_PEPPER` as an encrypted Pages production secret. Its value must not be written to this repository or repeated in task documentation.
- [x] Apply and verify all three migrations locally.
- [x] Verify the local authentication flow: unauthenticated rejection, invalid-key rejection, valid login, session access, owner-scoped data access, logout, and post-logout rejection.
- [x] Remove the temporary local `.dev.vars` and stop the local Wrangler verification server.
- [x] Add operator commands to reissue and revoke credentials for an existing user without changing that user's ID or losing owner-scoped business data.
- [x] Add an operator command or documented SQL procedure to disable a user and invalidate all of that user's sessions.
- [x] Document `PAM_KEY_PEPPER` loss/rotation recovery, including that existing sessions can remain valid until expiry unless explicitly revoked.
- [x] Apply migration `0002_pam_key_auth.sql` to production with `npx wrangler d1 migrations apply PAM_DB --remote`.
- [x] Verify the production `pam_users`, `pam_credentials`, and `pam_sessions` tables exist.
- [x] Provision the first production administrator after obtaining the desired username and display name. The operator must set the already-configured pepper temporarily in the local `PAM_KEY_PEPPER` environment variable; never paste it into source files or task documents.
- [x] Redeploy Cloudflare Pages after the migration, secret, and first user are ready.
- [ ] Complete the remaining production verification: two-user row and browser-cache isolation, plus concurrent-edit revision conflict handling. All other production checklist items were verified on 2026-09-29.

## Phase 10: Username And Password Login

- [x] Add per-user password salt, hash, iteration count, and update timestamp migration.
- [x] Make username/password the default daily login while retaining Access key recovery.
- [x] Add first-time password setup and Access-key password replacement flow.
- [x] Verify locally: invalid password rejection, Access-key bootstrap, password setup, password login, session access, logout, and post-logout rejection.
- [x] Apply and verify migration `0003_pam_password_auth.sql` in production.
- [x] Deploy and verify Access-key bootstrap plus username/password login for the production administrator.

## Phase 11: Daily Auto Snapshots

- [x] Accept `source: 'auto'` in server snapshot validation and client normalization.
- [x] When the cloud revision has moved (409, or a reload with pending edits), load the latest cloud data instead of prompting; warn when snapshots, holdings, or accounts were discarded.
- [x] Refresh silently when a tab becomes visible with nothing pending, so tabs left open overnight pick up auto snapshots before the next edit.
- [x] Extract shared valuation rules to `pam/js/modules/holdings/snapshotValuation.js` and quote fetching to `functions/api/_lib/quoteSources.js`.
- [x] Add `POST /api/pam/jobs/auto-snapshot` (bearer secret) and the `workers/pam-auto-snapshot/` Cron Worker.
- [x] Show a localized auto badge in the snapshot table.
- [x] Verify locally: job rules on SQLite with the real migrations, sync conflict scenarios, endpoint auth and live-quote run through `wrangler pages dev`, Cron Worker `--test-scheduled`, and desktop/mobile snapshot table.
- [ ] Production: set `PAM_JOB_SECRET` in Pages and the Worker, deploy Pages, then deploy the Worker with the real `PAM_JOB_URL`.
- [ ] Confirm on the Cloudflare limits page that the free plan's Cron Trigger count and per-invocation subrequest limit cover this job.

## Phase 12: Account Trend

- [x] Add a single-account trend panel to `账户管理` with a chart/list switch modeled on the VSIX single-fund trend.
- [x] Share period chips with `账户收益` and persist `accountTrendView` in preferences, import/export, and cloud sync.
- [x] Verify through `wrangler pages dev` with a local D1 user: chart and list render, paging, period sync, view persistence across reload, analysis-view round trip, 390px mobile layout without horizontal overflow, dark theme, and English.
- [x] Page the 资产记录 snapshot table 10 per page with the trend list pager (moved to shared `pager.js`), replacing the 5-row preview and 查看全部 toggle.
- [x] Show 资产记录 on phones as one compact paged table (note column hidden) instead of per-record cards; verified at 390px and 360px without horizontal scroll.
- [x] Pair two records per row in one divided table for the trend list and, from 1080px, the 资产记录 table, like the VSIX NAV list.

## Phase 13: Asset Allocation

Spec: `docs/specs/pam/allocation.md`.

P1: Current allocation

- [x] Add `pam:v1:allocation` storage with normalization, the `allocation` sync domain, the `pam_allocation` D1 migration, server validation, and JSON import/export.
- [x] Implement pure `allocationMetrics.js`: class values, weights, coverage, stale share, and per-account mix.
- [x] Enable the `资产配置` tab and render stats, class bars with expandable holdings, coverage notice, and account mix.
- [x] Add the account inclusion dialog.
- [x] Verify through `wrangler pages dev` with a local D1 user: API round trip, validation rejections, and stale-revision `409`; weights against holdings, exclusion and sync across reload, missing-holdings notice and its jump to `账户管理`, empty states, deleting an excluded account, export/import (including backups without allocation), privacy, English, dark theme, ECharts blocked, and 390/360px phones with no page scroll or panel clipping.
- [ ] Production: apply migration `0004_pam_allocation.sql` before deploying Pages.

P2: Targets and rebalancing

- [x] Add the targets dialog with bands, fill-from-current, and clear.
- [x] Implement drift, 5/25 band status, and `新增资金` / `买卖调整` rebalancing amounts, including the blocked case (a 0% target that still holds value).
- [x] Render target ticks, bands, and status on class bars, plus the rebalance panel; persist `allocationRebalanceMode`.
- [x] Include allocation in the sync-conflict loss message and demo data.
- [x] Validate targets and bands on the server with the shared normalizers from `allocationMetrics.js`.
- [x] Verify: calculations against hand-checked examples (minimum new money, no overshoot below it, trades summing to 0, blocked class); through `wrangler pages dev`, server acceptance of P1- and P2-shaped data and rejection of broken targets/bands; dialog validation, drift and status, both modes, mode and targets across reload and cloud, privacy, English, dark theme, 1000px stacking, and 390/360px phones with no page scroll or clipping.

Backtest handoff

- [x] Add pure `backtestLink.js`: current and target portfolios, unsupported/unfunded/over-20 handling in `drop` or `cash` mode, largest-remainder weights, and the v1 `#import=` fragment.
- [x] Add the `回测` header action and preview dialog (`backtestDialog.js`) with coverage, exclusions, and a survivorship-bias note; open Backtest through a plain new-tab link.
- [x] Verify: weights against hand-checked examples (target split within category, unfunded bond, cash target, 25-asset cap, thirds rounding to 100.00); through `wrangler pages dev`, PAM → Backtest replace/append, a backtest run on the imported portfolios, English, and 1280px / 390px layouts.

## Phase 14: Risk Exposure

Spec: `docs/specs/pam/risk-exposure.md`.

- [x] Add optional holding `stopPrice`: D1 migration `0005`, server read/validate, upsert that keeps stops on writes from older clients, local cache, JSON import/export, demo stops.
- [x] Implement pure `riskExposure.js`: per-position exposure and principal loss, default stop estimate, triggered stops, unit-NAV peak drawdown, line status, and the new-position calculator.
- [x] Add the `风险敞口` tab with scope select, two warning lines, figures, notices, position table and phone list, calculator, stop dialog, and settings dialog; stop input in the holding dialog.
- [x] Check the math against the article's examples and the upsert SQL against SQLite in Node.
- [ ] Verify through `wrangler pages dev` with a local D1 user: stop round trip, old-client write keeps stops, import/export, privacy, English, dark theme, and 390/360px phones.
- [ ] Production: apply migration `0005_pam_holding_stop_price.sql` before deploying Pages.

## Recommended Future Hardening

- [ ] Replace full-replace snapshot sync with a row diff and drop the redundant `idx_pam_snapshots_owner_account_date` index. Daily auto snapshots grow the table, and each full replace rewrites every snapshot row; with several accounts the 1 MB PATCH body limit is reached in a few years and heavy editing can approach the D1 free daily write quota.

- [ ] Add lightweight automated checks for account metrics, import normalization, quote parsing, and holdings-generated snapshots.
- [ ] Add optional CSV import/export for account snapshots if batch entry becomes important.
- [ ] Add historical holdings or transaction ledger only after defining storage migration rules.
- [ ] Add more quote markets only with explicit currency conversion and market-data behavior.
