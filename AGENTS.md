# AGENTS.md

## Project Shape

- FinBox is a static ES-module app with Cloudflare Pages Functions; there is no root `package.json`, lockfile, CI workflow, or configured lint/test script in the repo.
- Run locally with `npx wrangler pages dev .`, then open `/fundmonitor/` or `/pam/` from the URL Wrangler prints so `/api/*` Pages Functions are available.
- Root `wrangler.toml` sets `compatibility_date = "2026-07-29"` and the `PAM_DB` D1 binding (`migrations_dir = "migrations"`).
- `workers/pam-auto-snapshot/` is a separate Cron Worker with its own `wrangler.toml`; it only POSTs to the PAM auto-snapshot endpoint and has no D1 binding or business logic.

## App Boundaries

- Root `index.html` is a self-contained landing page (inline CSS, no JS) linking to `/pam/`, `/fundmonitor/`, and `/backtest/`. Without it `/` returns an empty 404 on Pages.

- `fundmonitor/`, `pam/`, and `backtest/` are separate standalone browser tools. Do not import code between them unless explicitly requested.
- Fund Monitor entrypoints: `fundmonitor/index.html`, `fundmonitor/css/main.css`, `fundmonitor/css/variables.css`, `fundmonitor/js/app.js`.
- PAM entrypoints: `pam/index.html`, `pam/css/shared.css`, `pam/css/desktop.css`, `pam/css/mobile.css` (loaded in this order; later files win on equal specificity; `shared.css` holds tokens, base rules, and the non-desktop/phone breakpoints such as 460px and 1100px), `pam/js/app.js`.
- Backtest entrypoints: `backtest/index.html`, `backtest/css/main.css`, `backtest/css/variables.css`, `backtest/js/app.js`.
- VSIX entrypoints: `vsix/package.json`, `vsix/src/extension.ts`, `vsix/src/views/`, `vsix/src/services/`, `vsix/src/state/`, and `vsix/media/`.
- Cloudflare Pages Functions live under `functions/api/`: `fundgz.js`, `fundnav.js`, `history.js`, `quotes.js`, and `pam/[[path]].js`. Underscore-prefixed files and folders (`functions/api/_lib/`, `functions/api/pam/_autoSnapshot.js`) are shared modules that Pages does not route.

## SDD Workflow

- This project uses SDD docs under `docs/specs/` as the product/design record for implemented modules.
- Fund Monitor specs are in `docs/specs/fundmonitor/`; PAM specs are in `docs/specs/pam/`; Backtest specs are in `docs/specs/backtest/`.
- For feature work that changes product behavior, update the relevant SDD, technical design, or task file when the code change makes the current spec stale.
- Prefer executable source over prose if specs and implementation conflict, then reconcile the stale spec if the task scope includes behavior changes.

## Fund Monitor Notes

- Fund Monitor uses inline HTML handlers plus ES modules; `fundmonitor/js/app.js` deliberately exposes some functions on `window` for those handlers.
- Main module split: `js/ui/fundTable.js` renders grouped table rows/actions; `js/ui/modal.js` owns analysis/trend modal state; `js/api/fundApi.js` script-loads `/api/fundgz`; `js/api/fundNavApi.js` fetches `/api/fundnav`.
- Real-time fund data comes from `/api/fundgz` as JavaScript defining `window.fundinfo`, not JSON.
- Historical NAV comparison uses `/api/fundnav` JSON and is limited to 10 six-digit fund codes.
- Persisted keys include `fund-monitor-saved-codes`, `fund-monitor-groups`, `fund-monitor-fund-groups`, `fund-monitor-theme`, `fund-monitor-lang`, and `fund-nav-3y:<sorted-codes>`.
- The `default` fund group is reserved; deleting a custom group moves funds back to `default`.

## PAM Notes

- PAM `app.js` is the orchestration layer: it loads storage, binds global events, calls module render/bind functions, and switches views with `data-workspace-view`.
- Account performance code is under `pam/js/modules/accountPerformance/`; holdings code is under `pam/js/modules/holdings/`.
- PAM storage wraps data as `{ schemaVersion: 1, data }` under `pam:v1:accounts`, `pam:v1:snapshots`, `pam:v1:holdings`, and `pam:v1:preferences`; preserve migration safety when changing shapes.
- Account return calculations are cash-flow adjusted: net flows change shares at the previous unit NAV, and chart lines connect manual snapshots without smoothing.
- Holdings quote refresh only supports `CN` and `Fund` markets through `/api/quotes`; cash and unsupported markets remain manually priced.
- Snapshot `source` is omitted (manual), `holdings` (browser dialog), or `auto` (daily job). Valuation rules shared by the browser and the job live in `pam/js/modules/holdings/snapshotValuation.js`; keep it free of DOM, `state`, i18n, and local-timezone helpers because a Pages Function imports it.
- Allocation code is under `pam/js/modules/allocation/`; its exclusions, targets, band, custom dimensions, instrument assignments, and per-scope plans sync as one `allocation` JSON document (`pam_allocation`, migration `0004`). Top-level `targets`/`band` stay the all-accounts × asset-class plan for older clients, and the server copies stored `dimensions`/`assignments`/`plans` into writes that omit all three. `allocationMetrics.js` is imported by `functions/api/pam/[[path]].js` to validate writes, so keep it free of DOM, `state`, i18n, and local-timezone helpers too.
- PAM allocation hands portfolios to Backtest only through the versioned `/backtest/#import=<base64url JSON>` fragment: `pam/js/modules/allocation/backtestLink.js` builds it (pure, same rules as `allocationMetrics.js`) and `backtest/js/config/importLink.js` parses it. Keep both sides and the contract in `docs/specs/backtest/sdd.md` in step; bump `v` for incompatible changes.
- Risk exposure code is under `pam/js/modules/risk/`. Holdings carry an optional `stopPrice` (D1 `stop_price`, migration `0005`); the holdings sync write upserts and keeps `stop_price` when a client omits the key, so always send `stopPrice` (`null` when unset). `riskExposure.js` stays free of DOM, `state`, i18n, and local-timezone helpers.
- Snapshot sync is full replace guarded by `revision`. Anything else that writes snapshots must bump `revision` the same way, or a stale browser will delete its rows. When the cloud revision has moved, the browser always loads the latest cloud data and discards its unsynced edits, telling the user when snapshots, holdings, or accounts were lost.
- PAM imports ECharts from CDN in `pam/index.html`; handle ECharts absence without blocking account/holding management.
- PAM CSS is split by breakpoint, not by page: `shared.css` (all widths plus the 460/1100/1540/orientation breakpoints), `desktop.css` (min-width 720.02px, the exact complement of the phone query so fractional widths such as Firefox at 125% zoom always match one of the two), `mobile.css` (max-width 720px, loaded last). JS uses `(max-width: 720px)` for the same split; keep the two in step. Cascade order now matters across files: the 460px `.brand-area` and `.workspace-view.active` rules in `shared.css` lose to the 720px rules in `mobile.css` on phones (gap 10px, not 12px). Check computed styles at 390px and 1280px when editing any of them.

## Backtest Notes

- `backtest/js/engine/backtestEngine.js` and `backtest/js/engine/metrics.js` are pure: keep them free of DOM, `state`, i18n, and local-timezone helpers. Dates are `YYYY-MM-DD` strings compared lexically; they can be tested directly in Node.
- Storage keys are `backtest:v1:config`, `backtest:v1:preferences`, and `backtest:v1:library`, wrapped as `{ schemaVersion: 1, data }`. Price history is only cached in memory.
- Saved-list entries (`js/config/library.js`) store the same v1 `#import=` payload as links, one portfolio each, and are validated by `parseImportPayload` in `js/config/importLink.js`; change the payload rules there once for PAM links, copied links, and the list. Neither links nor entries carry backtest parameters.
- When several portfolios run, they and the benchmark are re-simulated on one shared period (latest effective start to earliest effective end). Keep that alignment when adding metrics so rows stay comparable.
- The benchmark list in `backtest/js/config/state.js` must stay within `INDEX_SECIDS` in `functions/api/history.js`.
- ECharts is loaded at runtime (cdnjs, then unpkg); tables must keep rendering without it.

## VSIX Notes

- VSIX source is isolated under `vsix/`; do not require a root `package.json` for extension work.
- Run VSIX commands from `vsix/`: `npm install`, `npm run compile`, and `npx @vscode/vsce package`.
- Debug from the repository root with the `Run FinBox VSIX` launch configuration; it uses `--extensionDevelopmentPath=${workspaceFolder}/vsix`.
- `vsix/README.md` is packaged into the VS Code extension details page, so keep it user-facing rather than development-focused.
- Keep VSIX development, debugging, packaging, and release process details in `AGENTS.md` and `docs/specs/vsix/technical-design.md`.
- Version numbers are not bumped for every source change. Bump `vsix/package.json` and `vsix/package-lock.json` only when preparing an installable/deliverable VSIX, and update `vsix/CHANGELOG.md` in the same change.
- VSIX file names are generated from `<name>-<version>.vsix`; current package name is `finbox`.
- Generated files and local dependencies stay out of git: `vsix/dist/`, `vsix/node_modules/`, and `vsix/*.vsix`.

## API Notes

- `/api/fundgz` proxies Eastmoney fund comparison scripts. For `t=0` and more than 10 codes, it chunks requests by 10 and merges `fundinfo`; `t=1` stays a single request path.
- `/api/fundnav` accepts up to 10 valid six-digit codes and returns `{ range, source, updatedAt, funds, failedCodes }` with cache headers.
- `/api/quotes` accepts up to 40 `market:symbol` items and currently supports A-share `CN` and funds `Fund`. Fetching lives in `functions/api/_lib/quoteSources.js`.
- `/api/history` accepts up to 25 `market:symbol` items (`CN`, `Fund`, allowlisted `Index`) plus an optional `start`. Eastmoney `push2his` returns 520 to Cloudflare, so `CN` reads Tencent back-adjusted klines first (640-bar windows, concurrency capped) and `Index` reads Sina first, both falling back to Eastmoney; items over the 45-subrequest budget come back in `deferredItems` and the client re-requests them; `Fund` is chained from `equityReturn` because unit NAV jumps on dividend and split days. Eastmoney script parsing is shared with `fundnav.js` through `functions/api/_lib/eastmoneyScript.js`.
- `POST /api/pam/jobs/auto-snapshot` accepts only `Authorization: Bearer <PAM_JOB_SECRET>` (session cookies are ignored) and a `{ "phase": "early" | "final" }` body. Deploy Pages before the Worker: `npx wrangler deploy -c workers/pam-auto-snapshot/wrangler.toml`. See `docs/specs/pam/cloud-deployment.md`.

## Verification

- There are no automated test/lint/typecheck scripts to run from this repo.
- For VSIX changes, run `npm run compile` from `vsix/`; when packaging behavior, also run `npx @vscode/vsce package`.
- For changes touching `/api/*`, use `npx wrangler pages dev .` and verify through the local `/api/...` paths rather than opening HTML files directly.
- For UI changes, manually check both desktop and mobile layouts for the touched tool; both apps rely on responsive CSS rather than a build step.

## Git Hygiene

- `.wrangler/` and `/bak` are ignored; do not rely on files there as source.
- Keep generated/local backup data out of commits unless the user explicitly asks.
