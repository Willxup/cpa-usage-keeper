# Cached quota visualization

LedgiFi patch base: upstream v2.2.3,
`fc2ebd7830c274bc030982461f1b43b8202353c7` (December 18, 2026).
The safe endpoint adapts only the quota portion of reference commit
`4504d36718bfb02bd75cdf81c6a6b8b582877e5b` from
`bjoern-sobolewski/cpa-usage-keeper`; PR #597 was closed and unmerged.

## Scope and access

Admin **Credentials** (`/credentials`) uses upstream card and list layouts,
management controls, health panels and quota panels. Credentials and the
API-key viewer's **Quotas** page (`/quotas`) share quota freshness and the
quota-window timeline. Credentials also shows a **Quota pool** chart
above the timeline; the viewer gets its weekly cards without controls or per-key
data. The viewer shows the small subscription list directly,
without search, filters, sorting or pagination.
Routes respect `APP_BASE_PATH`.

Enable teammate access in the local private environment, then restart Keeper:

```dotenv
AUTH_ENABLED=true
API_KEY_VIEWER_QUOTA_ENABLED=true
```

The new permission defaults off. Existing private API-key login and personal
usage stay in place. Session capability `api_key.quota_enabled` controls viewer
navigation; `GET /api/v1/quotas` independently enforces authentication, active-key
middleware and permission. Admin sessions may read this endpoint regardless of
the flag. Anonymous, expired or revoked sessions cannot read it, including when
normal admin authentication is disabled. Admin identity, config, inspection,
refresh, reset and other mutation routes remain blocked to viewers.

The endpoint selects enabled, nondeleted auth-file accounts server-side. OMC
plugin providers and health-only OpenCode Zen Free credentials stay in admin
Credentials. The endpoint returns dedicated allowlisted display fields. Opaque
IDs and generated labels avoid exposing admin aliases, emails, auth indexes or
file names/paths. Known plan values are allowlisted. Arbitrary plans, tiers and
provider strings are omitted. No credentials, full identities, raw provider responses/errors, request
logs or local token/cost accounting are returned. Responses use `no-store`.

## Visualization contract

- Meters show provider-defined headroom and available quantities, not personal
  teammate usage or billing. Claude/Codex window percentages preserve missing
  versus explicit zero using upstream's existing presence flags. Percentages
  never imply exact request/token limits.
- The viewer omits Gemini/Kimi numeric values and Claude extra-usage quantities:
  stock normalization loses numeric presence there. Their safe reset/freshness
  metadata can still display; Claude's optional extra-usage percentage is retained.
  These optional fields remain unknown rather than adding parser fixes. Existing
  admin provider behavior is retained. The viewer shows Muse cache data under a
  generic provider label and omits its upstream subscription tier.
- Upstream OMC balances appear as facts in admin Credentials. The timeline uses
  quota windows and excludes balance facts.
- Countdowns use the server clock and tick each second. Relative resets,
  including zero, are anchored to the cache observation. Passed resets mark the
  snapshot stale. Viewer timestamps use browser local time. Cards, the quota list
  and the detail drawer use upstream reset tooltips in Keeper's selected timezone
  when the browser recognizes it. Codex and Claude manual-reset expiry displays
  also use Keeper's timezone. Drop the formatter patch when upstream does the same.
- Freshness follows the existing quota scheduler's next due time plus two
  minutes of queue grace. Without an enabled configured schedule, data is
  not classified against a refresh deadline; the UI shows its update age without
  a health label. Missing/invalid observation times are stale. A failed
  latest refresh is unavailable even if an older successful snapshot exists;
  upstream v2.0.1 failure semantics are preserved.
  Update age and warnings sit below account badges, outside the quota meters.
- The timeline compares **quota used** (fill edge) with **time elapsed** (Now).
  Its span is estimated as reset minus normalized window duration. This is not
  usage history or a provider pacing rule. Weekly and five-hour filters match
  exact durations; unknown durations/resets remain in All windows.
- Dashed **Projected cycle** spans repeat a known duration after the reported
  reset, without usage fill or promised refills. Only future cycles are inferred;
  an old observation never becomes an invented current cycle. Unknown windows
  have no projections. Rendering clips to the range and caps at 128 cycles/lane.
- The calendar covers fourteen inclusive local dates from Sunday; the five-hour
  view covers twelve absolute hours. Either starts earlier when a lane's
  current window (at most fourteen days long) began before that, at the
  window's local date or hour, so every current window is visible since its
  reset; navigation steps from that start. Calendar ticks handle DST independently.
  Mobile scrolling stays inside the chart. Admin lanes follow the current
  Credentials page/filter and exclude disabled/deleted accounts.
- Entry, Refresh, foreground return and visible-page polling every 60 seconds
  read cache and recorded history only. Reload and timeline navigation never queue a quota task or
  contact providers. The existing administrator-controlled collector/scheduler
  remains responsible for observations. Read failures clear previous data.

### Admin quota pool

- The admin chart reads `/usage/identities` and upstream's
  `GET /quota/history/:auth_index` through upstream's `fetchCodexQuotaHistory`;
  only the **By API key** toggle adds the fork's read-only
  `GET /quota/pool/estimate`. It never queues refreshes, prunes the quota cache
  or writes data. Unlike the timeline, the **Recorded** line is usage history:
  upstream's persisted 1% segments, drawn as steps.
- Membership is every enabled, nondeleted Claude/Codex credential, independent
  of the Credentials page, filter and sort. Antigravity (per-group pools) and
  xAI history are not pooled yet; other providers have no history.
- Each account counts as 100%; plans are not weighted. Accounts without a known
  value now are excluded and counted as unknown. The recorded total is a gap
  wherever an included account is unknown; it is never filled with zero or full.
  Time before a cycle's first observation is unknown unless that observation was
  100%. A reading reported seconds before a window's nominal start holds from the
  start. After a recorded reset with no newer cycle the account is assumed full
  for one window (tooltips say so), then unknown.
- A direct Claude or Codex weekly check reporting zero usage after exhaustion
  can indicate a refill with the same deadline. More than two minutes before
  reset, the history writer closes the exhausted period at the first such
  reading and starts a shorter period ending at the scheduled reset. This is
  the observation time, not necessarily when the refill happened. Partial
  rises still follow upstream correction rules.
- Burn rate counts recorded drops over the selected window; refills never offset
  it. The dashed **Projected** line drains the pooled burn (times the Future
  usage multiplier) across accounts in proportion to their recent burn, shifting
  demand to accounts with quota left as others empty. Known resets refill to
  100% and repeat each window; accounts without a pending reset start a window
  when first drained. Forecast says whether quota lasts until the next reset or
  when it runs out. Forecast, First empty and Next reset come from this
  estimate, which is not a CPA routing prediction.
- Weekly shows fourteen local days starting three days before today; five-hour
  shows 24 hours starting six hours ago, so most of the view is projection.
  All cards share one range, which starts earlier (at that local date or hour)
  when any shown account's current window began before it, so every window is
  visible since its reset.
  Burn defaults to three days for weekly and one hour for five-hour windows. It
  divides by the whole period, so it reads low until an account has that history.
  Navigation stays within the 30-day history and a 45-day projection, and never
  rereads history. History is first read when the section nears the viewport;
  then Reload, foreground return and visible polling every five minutes reread
  it. Cost recalculation (`costs_busy`) and read failures clear the chart; a
  single account's failure only makes it unknown. First empty is hidden when it
  repeats Forecast, including single-account pools.
- **By API key** separates measured from estimated use. The provider readings
  stay the measurement: the recorded line, used quota, Drain rate, headroom and
  forecasts never use estimates. Per-key use is estimated from each key's proxy
  requests: stored subscription-equivalent cost / $0.50 per weekly point. That
  single conversion applies only to weekly windows of Codex Pro (`pro-20x`) and
  Claude Max 20x (`max-20x`) credentials, for steps starting at or after
  2026-12-01 00:00 America/Santiago (03:00Z), when every request in the step is
  priced and its usage is ingested. Ordinary API dollars, earlier costs, other
  or unknown plans and five-hour windows are never converted. Recorded cycle
  plans use upstream's effective plan, including any correction. Mixed-plan
  cycles stay unestimated because a correction does not establish which plan
  applied when each request's cost was stored. Older Claude credentials without a
  persisted plan still need a successful cached observation after restart.
- Each credential window is split into steps between readings: from the window
  start (100% at its reset) or the previous reading's first observation to the
  next reading's first observation, `(start, end]`. These intervals tile the
  window, so every request counts once at its full cost, however small; a
  short idle tail before a reading says nothing about the rest of its interval.
  Status alone classifies each step. Settled, converted steps are compared
  cumulatively per window: measured drops minus the estimate is
  **Unexplained** (possible outside use, rounding, delay or model error) and is
  never shown as a key's activity; an estimate above the measurement is shown
  as overestimation, not scaled down. Per-step residuals are never clipped and
  added, and estimates are never scaled up to the meter. Steps that cannot be
  converted are measured but **Not estimated** (with the reason), and steps
  newer than the last ingested request are **Pending**. Signed drops keep
  correction steps consistent with the meter.
- The breakdown covers the current window since its reset (or the current
  windows, for multi-account pools): measured used, estimated keys (one
  decimal, marked ≈), and the measured categories. Remaining splits each
  window's used area into estimated key bands and neutral measured bands.
  Drawing bounds are fitted per credential window before pooling, so one
  account's overestimate never hides another's unexplained use; the hover and
  breakdown keep the actual estimates. Drain rate stays
  measured only. Five-hour views note that estimates cover weekly windows.
  Estimates never reach the API-key viewer.
- The viewer's cards use the optional `history` field of `GET /quotas`: weekly
  Claude/Codex windows still open within the last 16 days as start, end, reset
  and timed remaining percentages under the same opaque account ID, read from the
  same stored history and window role as the admin chart. It carries no usage,
  cost, key or identity data. If history cannot be read, the meters still load.
- `GET /quota/pool/estimate?auth_index=…&days=…` (admin route, 1–100 active
  Claude/Codex credentials, at most 30 days, `no-store`) returns each
  credential's recognized plan and weekly cycles with their steps (boundaries,
  status and per-key requests, cost and points), and keys as opaque IDs with
  masked labels; raw API keys and individual
  events never leave the server, consistent with `HIDE_API_KEY_PLAINTEXT`. It
  aggregates OAuth usage events per credential with upstream's DST-safe
  time-range reads and resolves plans from upstream's persisted metadata.
  Older Claude credentials can fall back to the non-pruning `PeekCachedQuota`.
  The route holds a cost-read permit (`costs_busy` during recalculation) and filters
  deleted and AI-provider identities server-side.

The LedgiFi patch adds no collector, provider integration, role/password system,
schema migration, leaderboard, viewer-visible per-teammate charts, compatibility routes or
dependencies beyond upstream. Fable and model integrations absent from
this proxy remain out of scope.
Unknown windows use generic safe labels. IDs change if database rows are recreated.
The existing memory-only cache clears on restart.

## Build and local setup

Use Go 1.26.11+, a C compiler with SQLite prerequisites, and Node.js 24.23.0+.
The `.nvmrc` selects the latest Node.js 24.x release.

```sh
npm --prefix web ci
npm --prefix web run build
go build -o /tmp/keeper ./cmd/server
/tmp/keeper --env /absolute/path/to/private/keeper.env
```

Use an isolated `WORK_DIR`, unused `APP_PORT` and appropriate `APP_HOST`.
For frontend development, set `VITE_API_PROXY_TARGET` to that local backend.
Keep credentials in private files, never source or chat. Use fixtures or a separate
proxy for development: a second Keeper against the production proxy can consume
its destructive usage queue and steal observations from the primary collector.

## Upgrading an existing v1 installation

This is a source upgrade; publication and deployment require separate explicit
user authorization. Test migration with synthetic v1 fixtures or an isolated copy
of the database and a fixture CPA server. Never point a second Keeper at the
production usage queue, including during migration rehearsals.

Before deployment:

1. Verify the target CPA is **v8.0.12 or later**, including its grouped provider
   and access configuration. Keeper's version probe is advisory: a successful
   Keeper startup does not prove that the installed proxy is compatible.
2. Schedule a maintenance window, pause new CPA requests and stop the old Keeper.
   Preserve a verified pre-upgrade database backup, private environment and the
   previous image digest. Snapshot the stopped persistent data directory so any
   SQLite WAL/SHM files are captured consistently; validate a backup copy with
   SQLite `PRAGMA integrity_check`. Keep the original backup untouched and record
   its protected location only in the private operations repository.
3. Check free disk space for the database backup, cost backfill, rebuilt summaries
   and SQLite journals. Rehearse with an isolated data copy to estimate time and
   space for the actual database; fixture timings do not establish a production
   estimate. Preserve the intended Keeper timezone and existing pricing settings.
4. Deploy an explicitly authorized, digest-pinned v2 image as the sole Keeper.
   First startup protects the v1 database, captures pricing, persists request
   costs and rebuilds summaries. Leave requests paused until the startup page
   reports ready and `/readyz` (under `APP_BASE_PATH`, if set) returns success.
   Interrupted migrations resume from checkpoints; do not start the old binary
   against their database.
5. Verify totals against the retained history, pricing, ingestion and credential
   synchronization, plus separate administrator and API-key viewer sessions.
   Enable the viewer only through `API_KEY_VIEWER_QUOTA_ENABLED=true`. Confirm
   `/credentials` administration, `/quotas` cache-only reads and blocked viewer
   mutations before resuming traffic. Replace saved `/auth-files` bookmarks;
   upstream does not preserve that route or its old list preferences.

V2 stores request costs at ingestion time. Editing prices no longer changes past
costs automatically; historical recalculation is explicit. Migration rebuilds
historical totals from retained details, so totals may decrease where older
request details were already deleted. The v2.0 migration removes the legacy
Local and Community Ranking data. OIDC remains optional and defaults off.

To roll back, stop v2, preserve its failed/migrated data and restore a **copy** of
the verified pre-upgrade v1 backup as `app.db` in a separate data directory. Start
the previous digest-pinned LedgiFi v1 image against that restored directory and
its original private environment. Never open a migrated or partially migrated
v2 database with v1, and never combine v2 WAL/SHM files with the restored v1 copy.
Rollback returns usage to the backup point. See upstream's
[v2 upgrade notes](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.0.0)
and the repository README for the upstream migration behavior.

## Internal releases

Source and public image live under `ledgifi/cpa-usage-keeper`. Keep upstream
history and a small maintained patch on `main`; the `upstream` remote tracks
`Willxup/cpa-usage-keeper`. Release tags use `v<upstream>-ledgifi.<revision>`
(for example, `v2.2.3-ledgifi.1`). Use the existing Dockerfile and
upstream release workflow, targeting only `linux/amd64` for the internal Unraid
host. The shared release policy accepts the LedgiFi revision suffix and still
requires the tagged v2 commit to be on `origin/main`. The release workflow runs
full CI before Docker publishing. Binary/Homebrew and static demo deployment
are restricted to the upstream repository. Upstream renamed its workflow files
in v2.2.2. Before publishing, verify the standalone binary and development
publishing workflows are disabled in this fork's GitHub settings.

Pin the Unraid Keeper template to the release image digest, keeping its existing
private environment, persistent data, network and Tailscale identity. Enable
`API_KEY_VIEWER_QUOTA_ENABLED=true` in that private environment. Remove the legacy
`API_KEY_VIEWER_LOCAL_RANKING_ENABLED` flag. Record the
source commit, tag, digest, previous image and protected backup location in the
private operations repository. This source upgrade does not deploy or configure
the proxy; verify its v8 compatibility before deploying Keeper v2.

## Maintenance and verification

Keep presentation changes in `web/src/components/usage/quotas/`. The existing
Credentials views use `quotas/credentialQuotaPresentation.tsx` as their display
adapter.
`QuotasPage.tsx` uses the upstream Key Viewer shell and reads only the safe endpoint.
The quota capability is independent of the upstream Ranking capability. Backend integration is the default-off
config/session capability, route registration, `internal/api/key_quota.go`, and
freshness metadata added to the existing admin cache response. Scheduler deadline
calculation is reused. The admin cache handler adds metadata through
`internal/api/quota_display.go`; viewer route middleware and the allowlisted
projection stay in `internal/api/key_quota.go`. Viewer reads use
`PeekCachedQuota`, which omits expired
snapshots without deleting task entries or advancing cleanup deadlines. Existing
admin cache reads retain upstream maintenance behavior. The viewer projection
omits local costs, so its snapshot route remains readable during historical
cost recalculation. Provider parsers and types follow upstream.
Only Claude/Codex window normalization consumes existing presence flags for
missing percentages and explicit zero resets; other normalization is unchanged.

### Customization boundaries

- Keep viewer meters, shared freshness and timeline logic in
  `web/src/components/usage/quotas/`. The admin pool keeps its math in
  `quotas/quotaPool.ts`, history reads in `quotas/useQuotaPoolHistory.ts` and
  presentation in `quotas/QuotaPoolSection.tsx`; per-key estimate math and its
  fetch live in `quotas/quotaPoolKeys.ts`. The Credentials adapter mounts it
  beside the timeline. Its only backend is the estimate read:
  `internal/api/quota_pool_estimate.go` (route), `internal/quota/pool_estimate.go`
  (convention, gating, steps and key masking) and
  `internal/repository/quota_pool_estimate.go` (cycles, readings and events),
  hooked in with two lines in `router.go`. The card and quota list layouts use
  `quotas/credentialQuotaPresentation.tsx` to add freshness above the upstream
  quota panel. The same adapter renders the timeline beside either layout. The
  detail drawer keeps its upstream Overview, Quota History and tooltip lifecycle. Pass the
  server clock to the quota panel for live countdowns. Keep normalized view-model
  fields in `credentialViewModels.ts`. Follow the upstream capability check in
  the cards, list and drawer, and leave balance facts in the upstream quota panel.
- Keep viewer selection, sanitization and DTO projection in
  `internal/api/key_quota.go`. Config, session capabilities, app startup and router
  wiring remain small hooks into upstream patterns. Preserve the default-off
  flag and separate viewer/admin authorization fixtures.
- Keep the scheduler-based freshness helper, existing numeric-presence checks
  and `PeekCachedQuota` safeguard narrowly scoped. Reuse upstream cache
  serialization; viewer reads must not prune entries or advance cleanup state.
  Collection, provider parsing, pricing, storage and authentication architecture
  follow upstream. Remove a local safeguard once upstream provides equivalent
  behavior and the regression tests verify it.
- Keep publishing differences limited to the existing release workflow's
  LedgiFi tag acceptance, amd64 target and binary/Homebrew restriction. Maintain
  deployment records in the private operations repository.

### v2.1 upgrade notes

Upstream v2.1.1 adds nullable Codex Sign in with ChatGPT fields to SQLite
usage identities. Preserve a consistent database snapshot with the previous image
digest before upgrading. Pricing management moved to **Models**. For live
**Request Events** through a reverse proxy, verify that updates arrive before the
stream closes and that proxy timeouts clear the 15-second heartbeat. See the
[v2.1.0](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.1.0) and
[v2.1.1](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.1.1) release notes.

Upstream v2.1.2 adds list layouts, per-model usage in credential and AI Provider
details, and Muse quota support. It adds no database migration or change to the
CPA v8.0.12 minimum. The viewer allows the new canonical Codex plan names and
still accepts the earlier `pro-5x` value. See the
[v2.1.2 release notes](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.1.2).

### v2.2 upgrade notes

Keeper backs up SQLite on first startup before merging the Overview rollups and
preserves historical totals. Quota History backfills in the background from the
last 90 days of requests and now includes Antigravity and xAI. Before upgrading,
keep a verified stopped database snapshot and the previous image digest. Verify
Overview totals when Keeper reports ready and check Quota History after its
backfill. Request Events uses HTTP for initial results and paging and a separate
stream for live updates. The CPA minimum remains v8.0.12.
See the [v2.2.0 release notes](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.2.0).

The upstream community Ranking page is visible by default and participation
requires an administrator to opt in. To hide the page for both roles and stop
background sync, set `RANKING_ENABLED=false`. The independent
`HIDE_API_KEY_PLAINTEXT=true` setting masks keys in admin API Key Settings after
restart. SQLite and unencrypted backups can still contain the original keys.
See the [v2.2.1 release notes](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.2.1).

Upstream v2.2.2 adds SQLite columns for cache-write tiers on price rules and
live and archived requests, subscription billing on credentials, and
subscription plans on credentials and quota cycles. The migrations leave
stored historical costs as they were. Existing Claude rules default to the
short tier, existing OpenAI rules keep tiering off, and older requests retain
unknown tier splits. Keep the stopped database snapshot and previous image
digest for rollback. Verify stored totals and saved pricing rules after
startup. Recheck the documented $0.50 pool convention before changing the
prices used to record subscription-equivalent costs.

Credentials gains local subscription billing and Codex reset-credit selection.
Analysis gains subscription quota value from recorded cycles. The admin quota
pool still uses the history endpoint for headroom and projections and stored
request costs for per-key estimates. Request Events now imports CSV/XLSX and
exports additional details. Verify totals before importing history so later
changes can be attributed to the import. The CPA minimum remains v8.0.12.
See the [v2.2.2 release notes](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.2.2).

Upstream v2.2.3 creates two SQLite indexes for Request Sessions and adds
credential plugin metadata, a nullable quota-cycle plan override and a
mixed-plan flag. Allow time for indexing on first startup and retain the stopped
database snapshot and previous image digest. Existing cycles keep their sampled
plans. Admins can record a separate correction in Quota History. Check Request
Sessions once Keeper reports ready and verify that OMC quota controls appear
after credential sync when CPA reports the matching plugin. CPA v8.0.12 remains
the general minimum.
See the [v2.2.3 release notes](https://github.com/Willxup/cpa-usage-keeper/releases/tag/v2.2.3).

Keep future merges focused on these integration points.

| Upstream integration | Feature-owned implementation | Recheck on sync |
| --- | --- | --- |
| Credential cards, list and drawer | `quotas/credentialQuotaPresentation.tsx`, server clock | Upstream subscription controls, reset-credit selection and tooltips, unknown/zero values, cache freshness and timeline. |
| Admin cache response and viewer route registration | `internal/api/quota_display.go`, `internal/api/key_quota.go` | Cached metadata stays additive; active-key authorization, default-off capability and DTO allowlist remain enforced. |
| Quota cache and normalization | `PeekCachedQuota`, presence checks, scheduler-based freshness | Retire each safeguard only when upstream supplies equivalent behavior and its existing regression tests pass against that behavior. |
| Quota history endpoint and client | `quotas/quotaPool.ts`, `quotas/useQuotaPoolHistory.ts` | `fetchCodexQuotaHistory` name, window roles, cycle effective bounds, first percentage and transition `interval_*` fields, `costs_busy` gating and the 30-day range. |
| Weekly refill preservation | `repository/codex_quota_history.go` | Remove the split and start-boundary guard together once upstream preserves same-deadline refills. Check that recalibration still respects existing shortened periods. |
| Quota history tables, usage events and API keys | `quota/pool_estimate.go`, `repository/quota_pool_estimate.go`, `quotas/quotaPoolKeys.ts` | `quota_cycles`/`quota_percent_segments` columns, effective periods (`buildCodexQuotaEfficiencyCyclePeriods`) and cycle plans (`quotaCyclePlan`), `usage_events` OAuth columns and `usageEventTimeReads`, persisted plans with a cache fallback for older Claude credentials, `cpa_api_keys` labels and the cost-read gate. Recheck the $0.50 convention, plan names and cutover if pricing changes. |

In v2.2.3, upstream cache reads still prune task state and zero-valued normalized
Claude/Codex percentages still lose presence. Both local safeguards remain
necessary. Keep upstream collection, provider parsing, pricing, storage and
authentication lifecycle intact; prefer current upstream props and hooks over
compatibility wrappers. Review new Key Viewer restrictions when upstream adds
key sources or changes active-key eligibility.

### Upstream sync checklist

1. Start with a clean checkout, fetch upstream and select a reviewed stable tag.
   Read its release and migration notes before merging; retain upstream history
   and existing published fork history.
2. Merge that tag into the maintained branch. Resolve conflicts using upstream's
   current APIs, names and lifecycle, then reconnect the small integration hooks
   above. Remove custom code that upstream now supplies.
3. Review the complete customization against the target tag. While the merge is
   staged, use `git diff --cached --stat v2.2.3` and
   `git diff --cached v2.2.3`; after committing, use `git diff v2.2.3 HEAD`.
   Substitute the reviewed tag on later upgrades. Every remaining difference
   should serve quota presentation, safe viewer access, its regression coverage,
   maintenance documentation or the existing fork publishing adjustments.
4. Verify authorization, DTO sanitization, unknown versus zero values, cache-only
   reads and unchanged task state. Check both roles, default-off access and
   `APP_BASE_PATH` using fixtures, then run the checks below. Keep unrelated
   upstream repairs outside this customization.
5. Update the upstream base in `AGENTS.md` and this document, plus any changed
   integration or migration requirements. Commit the reviewed merge with signing
   available. Publication and deployment remain separately authorized actions.

Security tests use separate viewer/admin sessions and isolated databases. They
cover v2 application startup wiring, default-off access, active/revoked/anonymous
keys, blocked direct admin routes, sanitization and cache-only reads without task
state mutation. Display tests cover missing/zero values,
plans, failed/stale/no cache, absolute/relative resets, countdowns, timeline fill,
projections, range clipping, DST and both page integrations. Pool tests cover
history parsing, unknown versus zero, assumed refills, misaligned sums, burn,
projection shifting and multipliers, role fallback, membership, `costs_busy`
and navigation without history rereads. Estimate tests cover the Dec 13 replay (15 measured
vs 5.685092343128 estimated points, 8 vs 3.80 for rows 4-11, and the
overnight step keeping its 131 earlier requests despite an idle tail, from an
anonymized live replay in `quotas/test/quotaPoolRegression.test.ts`),
unsupported steps with zero quiet-gap requests, concurrent outside use,
overestimation, cumulative rather than clipped comparison, pending and
correction steps, resets, per-window band fitting without cross-account
cancellation, missing estimate data, measured-only Drain rate and five-hour
views; Go tests cover first-to-first step boundaries, plan, cutover, unpriced
and pending gates, the single conversion, masked opaque keys, read-only table counts,
validation, admin-only access and `costs_busy`. On this 8-GB VM use
bounded workers and allow 15 seconds for the large virtualized-list tests:

```sh
GOMAXPROCS=1 GOMEMLIMIT=256MiB go build -p 1 -tags sqlite_trace -o /tmp/keeper-pricingbench ./internal/benchmark/cmd/pricingbench
TZ=UTC GOMAXPROCS=1 GOMEMLIMIT=256MiB go test -p 1 ./cmd/... ./internal/...
NODE_OPTIONS=--max-old-space-size=512 npm --prefix web run test -- --maxWorkers=1 --no-file-parallelism --testTimeout=15000
npm --prefix web run typecheck
npm --prefix web run lint
RAYON_NUM_THREADS=1 NODE_OPTIONS=--max-old-space-size=512 npm --prefix web run build
GOMAXPROCS=1 go build -p 1 -o /tmp/keeper ./cmd/server
```

The first command warms the trace-enabled SQLite build before upstream's
benchmark CLI tests start their two-minute subprocess timers. It only builds
the fixture tool; it does not start a Keeper or connect to a proxy.

Browser checks should use intercepted fixture APIs and isolated roles, without
provider calls. Regression coverage is in the Go and Vitest suites. Deployment
state and private runbooks belong outside this public source repository.
