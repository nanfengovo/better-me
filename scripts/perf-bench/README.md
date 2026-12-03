# BetterMe Performance Benchmark, Static Guard & CI Regression Gate (`scripts/perf-bench/`)

Full-stack quantitative performance guardrails covering static source anti-pattern scanning (`6` rules), local worktree-safe `.githooks/pre-commit` checks, deterministic zero-external-DB GitHub Actions `pnpm perf:ci` verification (`15` CI budgets), Vite bundle chunk/cycle budgets, SQLite V8 index `EXPLAIN QUERY PLAN` assertions, RFC 7932 Brotli compression & `unchanged`-snapshot `< 2 KB` / `< 15 ms` delta checks, packaged desktop runtime Brotli/ETag/`immutable` static header verification, and `1440x900` live Playwright browser jank + IndexedDB Atlas warm-reload probes (**`30` enforced budgets**).

## Commands

Run from the repository root:

```bash
# Install worktree-safe local Git pre-commit performance & lint hook (sets core.hooksPath=.githooks)
pnpm hooks:install

# Fast (< 1.5s) static source scan for known performance anti-patterns (supports --json)
pnpm perf:guard

# Deterministic self-contained CI gate (15 budgets: static-perf-guard + bundle-check --reuse-dist + synthetic SQLite/HTTP/desktop-runtime backend-bench --ci)
# Writes output/perf-bench/ci-latest.{json,md} and appends Markdown report to $GITHUB_STEP_SUMMARY when set
pnpm perf:ci

# Full live benchmark suite (writes output/perf-bench/latest.{json,md} without non-zero exit on budget miss)
pnpm perf:bench

# Full 30-budget live regression gate (requires pnpm dev on :5173 / :5178 / :5179)
pnpm perf:gate
```

### Optional Flags (`run-perf-gate.mjs`)

- `--ci`: Deterministic CI mode (`static` + `bundle --reuse-dist` + `backend --ci` with isolated synthetic SQLite DB & ephemeral port-`0` servers including packaged desktop runtime gateway; writes `ci-latest.{json,md}` and appends to `$GITHUB_STEP_SUMMARY`).
- `--reuse-dist`: Inspect existing `apps/web/dist` chunk sizes, `index.html` preloads, and static ES chunk cycles in `< 0.5s` without re-running `vite build`.
- `--report-only`: Generate reports and print the gate table without non-zero exit on budget failure.
- `--skip-build`: Reuse existing `apps/web/dist` if present (falls back to `vite build` only if `dist/` is missing).
- `--strict-live`: Require live `:5178` (`job-service`) and `:5179` (`agent-host`) without ephemeral port-`0` fallback.
- `--only=static,bundle,backend,browser`: Run any comma-separated subset of phases during targeted iteration.
- `--screenshot=<path>`: Custom path for the `1440x900` Resume Studio workbench screenshot.

### Local Pre-Commit Hook Environment Variables (`.githooks/pre-commit`)

- `BETTER_ME_SKIP_PERF_HOOK=1`: Skip the pre-commit hook cleanly when needed.
- `BETTER_ME_PRECOMMIT_BUNDLE=1`: Force `bundle-check.mjs --reuse-dist` even when `vite.config.ts` / `package.json` is not staged.

## Architecture

| File | Responsibility |
| :--- | :--- |
| `perf-budgets.json` | Single source of truth for all **30** quantitative budgets across `staticGuard` (`1`), `bundle` (`4`), `browser` (`8`), `interactions` (`7`), and `backend` (`10`), plus Stage 0 / Round 1 / Round 2 / Round 3 historical baselines. |
| `static-perf-guard.mjs` | `< 1.5s` source scanner blocking bare `"simple-icons"` barrel imports without `simpleIconsSubsetPlugin`, unbounded `PRAGMA quick_check` on large DBs, un-occluded `.os-wallpaper-video` `autoPlay`, non-composited infinite `box-shadow` `@keyframes`, eager `< 4000ms` `scheduleIdleWorkspaceWarmup` calls, and regressions in `runtime-gateway.ts` Brotli/`immutable`/`ETag` static caching. |
| `bundle-check.mjs` | Builds `@better-me/web` or inspects existing `dist/` (`--reuse-dist` in `< 0.5s`), detects static Rollup chunk cycles directly from emitted `.js` chunks, and enforces raw/gzip budgets for `App`, `index.html` preloads, and Critical Boot JS. |
| `browser-bench.mjs` | Launches headless Chrome/Chromium at `1440x900` against `?workspace=resume`, measuring cold FCP (`< 800 ms`), cold LCP (`< 1500 ms`), warm reload LCP (`< 1200 ms`), cold boot TBT (`< 260 ms`), cold & post-sweep retained DOM (`< 3500 nodes`), JS heap, `.mp4` occluded wallpaper savings, `typing:resume-editor` INP & TBT (`< 100 ms`), workspace switch TBT (`< 100 ms`), `scroll:atlas-list` FPS/TBT, `pan:atlas-canvas-map` FPS (`>= 48 fps`) & TBT (`< 180 ms`), and `?workspace=atlas` IndexedDB snapshot cache warm reload (`< 2 KB` transfer). |
| `backend-bench.mjs` | Benchmarks live or `--ci` ephemeral `job-service` + `agent-host` + packaged desktop `runtime-gateway`, verifying `openJobRepository(readOnly)` (`< 50 ms`), SQLite `WAL` + `synchronous=NORMAL`, all 6 V8 indexes + `EXPLAIN QUERY PLAN` (`0` unexpected full-table `SCAN`s), `POST /api/v1/atlas/browse` RFC 7932 Brotli (`< 60 ms`) + `{ snapshot }` `unchanged` fast-path (`< 2048 B` & `< 15 ms` P50), desktop runtime `/assets/*.js` `br` + `immutable` + `ETag -> 304`, and `/api/v1/perf` + `/api/v1/agent/perf` JSON contracts. |
| `run-perf-gate.mjs` | Orchestrates phases (`perf:gate`, `perf:bench`, `perf:ci`), evaluates all 30 budgets, writes `output/perf-bench/{latest,ci-latest}.{json,md}`, and publishes Markdown tables to `$GITHUB_STEP_SUMMARY`. |
