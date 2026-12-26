# Region V3/V3.1 — author budgets, semantic depth, and fleet replay

Scope: local dirty candidate based on 05d5aac1; no Git push, production release, installed app overwrite, provider credential changes or private source/tool access. V3.1 candidate manifest and safe journal receipts under `output/verification/program-regions-v3-2026-12-24/`. The experimental flag remains off by default. V3 and V3.1 are separate author cohorts; no claim of a new V3.1 commercial pass.

## General fixes
- Shared tree preflight separates raw structural transport (existing QuickJS depth hard cap 20) from semantic layout and arbitrary state depth (16), validates only declared layout/geometry roles, and retains canonical typed geometry, UTF-8, node/command/array/coordinate and sandbox bounds. Warehouse geometry at depths 17/19 passes; raw 21, state 17, arbitrary nested fields and malformed geometry fail with safe paths. No global limit increase.
- Region compiler parses reducer as pure JS, captures trusted intrinsics before author code and bundles a single factory builder; fresh guest-local factory for each view. Identical synthetic 1/2/3/4 region source: 4025/5111/6197/7283 → 3469/3794/4119/4444 bytes. Four regions 39% smaller; this is compiled bytes, not model tokens or live latency. Same 12KiB compiled source cap, 14KiB raw/canonical output cap, state and runtime bounds. Exact safe source/guest byte diagnostics and up to six bounded failure reasons by event type. Failed append preserves previous verified region; no automatic model retry in experimental region path.
- V3.1: timeline duration/position/event values explicitly elapsed integer milliseconds, with explicit unit conversion or a domain-unit slider for negative/discrete domains; diagnostics identify declared limits. Standalone catalog JSX view is parsed in return-expression context, with no changes to imperative reducer or domain data. Exact schema checks remain authoritative; never silently scale a model's duration or rewrite its state. Malformed mixed expressions fail syntax; unknown nodes still rejected. Bump cohort to v3.1, not counted as V3 real comparison.

## Original V2 model outputs — exact offline replay, zero new API calls
Verified owner-bound task ID and exact synthetic prompt hash before replay. Source/output digests and only safe measurements in `offline-replay.jsonl`.

| Original | Prefix | Compiled B | Raw init UTF8 B | Result |
|---|---:|---:|---:|---|
| DS V4 Pro | 1 | 10191 | 13613 | Lowering now passes; 7 probes, 4 changed, 2 failed |
| DS V4 Pro | 2 | 11516 | 14716 | Raw output budget 14336 exceeded |
| GPT-6.2 Sol | 1 | 7308 | 4462 | 5/4/0 |
| GPT-6.2 Sol | 2 | 9133 | 5846 | 5/4/0 |

Exact original DS first prefix probe failures independently replayed: seek and speed input both canonical output byte budget, not event acknowledgement or rendering failure. Second prefix now compiles under unchanged 12KiB; raw UTF8 output exceeds 14KiB by 380 bytes. Do not claim the original DS response is accepted. New author guidance calls for compact geometry and headroom under every valid event. Sol original passes both prefixes under V3.1. No third attempt to repair old model output.

## Cross-domain actual isolated Chrome, synthetic provider
Frozen fictional two-vehicle replay: A moving/B idle at 0; A waiting/B moving at 4; A moving/B idle at 9. Starts before first observation => unknown. Held-out second fixture adds A idle at 7, without modifying fixture replay algorithm. No real FMS, dispatch or account data. Both initial browser runs: one synthetic model / zero paid / zero program interaction POSTs / zero page or Worker errors. Native unforced key and click operations, A at 6 waiting since 4, B at 6 moving since 4, back A, at 7 baseline waiting vs held-out idle, at 9 moving. Actual append preserved original DOM slider and prior sequence 8, selected B/time 6; committed sequence 10 and then 11 worked. Screenshots and safe timings saved for both variants.

| Synthetic | Verified preview GET response end | First visible local observed | First action confirmed | Terminal visible observed |
|---|---:|---:|---:|---:|
| baseline | 699.3 ms | 1053.2 ms | 1143.6 ms | 3128.3 ms |
| held-out | 705.4 ms | 1054.2 ms | 1142.1 ms | 3216.7 ms |

Same browser performance.now clock relative to immediately pre-submit observation; resource responseEnd is preview retrieval, not validation start or first paint. Action confirmed by visible state change, before terminal gate deliberately released. Final exact V3.1 held-out repeat also passed: preview GET 741.6ms, visible 1043.0ms, first confirmed action 1132.3ms, terminal 3137.0ms; one synthetic call, zero paid/interaction POSTs/errors. Evidence under fleet-heldout-v31. Fixture timings do not represent model latency. First timing-only attempt failed because browser resource timing buffer was full from dev assets; fix limited to isolated QA (clear buffer, size 4096), no production change or paid call.

## Real side browser DeepSeek (exact same fleet task)
- Noncohort environment failure ct_f21de11c16717412e7e31aa9e1ff8cfa: temporary detached Host became unavailable and Vite recovered ordinary managed Host before dispatch; actual 2 calls, 0 tools, 28.167s, partial. This is **not** V3 and is explicitly excluded. No silent reclassification.
- Foreground candidate Host PID verified flag before and after actual turn. V3 ct_23f47802e88e4653947aacca83844078: 14.086s, 1 call/0 tools/no retry, input1646/output1124, partial 0 validated regions. Two authored frames. First rejected at `view.nodes.6.durationMs`: authored 9 seconds as durationMs=9 (minimum 100). Separate offline original second prefix also failed because appendix consisted of standalone JSX (missing explicit return); V3.1 syntax adapter makes second prefix initialize, and both now precisely reject at same durationMs field, preserving unit contract. The model still has not delivered a usable fleet UI. No first operable time observed; the read-only side-browser eval cannot use performance.now, and no component passed. Do not claim semantic accuracy or a V3.1 paid result.

## Final verification
41/41 exact final focused Host tests (region author, depth, contract, canonical QuickJS), earlier 49/49 Host body/tree/legacy cohort and 34/34 depth/worker integration overlap (not additive); final targeted lint, diff-check, script syntax and Web/Desktop build 9/9; perf guard 2136 files, 0 violations. Actual isolated Chrome baseline/heldout as above. No remote CI or packaged installed app acceptance. Normal managed Host restored; no active current-owner task, saved DeepSeek profile unchanged.

Next: new commercial V3.1 author-generation cohort and broader task/Agent matrix, measuring actual first usable time via safe product instrumentation or browser resource timing; no repeated charges merely to tune a single sample. Preserve successful Sol regression, measure provider availability separately, improve model author semantics without a hardcoded fleet template or weakened validator.
