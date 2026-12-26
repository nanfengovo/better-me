# Intelligent UI — nested author projection, real first-pass control comparison (Dec 24)

## Contract / implementation

Opt-in `program-tree-experiment` is a third independent author cohort. Same fresh direct-cloud, source-free, owner-bound and explicit-presentation admission as the prior experiments, single first pass. Model supplies synchronous body statements and returns `{state,tree}`. Author tree uses ordinary native node kinds, nested children for stack/grid and inline draw data for a scene. Host and browser Worker use the same pure compiler *after* bounded guest JSON serialization. No execution of raw author code in either trusted renderer; no new permissions/runtime or domain-specific examples in runtime. Keep raw and compiled byte limits, canonical depth/nodes/draw/proof checks.

- Unkeyed static nodes get deterministic structural `auto:` IDs, shapes deterministic IDs scoped to their scene; all event-bearing controls/scenes and draggable shape require explicit semantic keys to survive reordering and conditional insertion. The reserved prefix, duplicate keys, unknown fields, missing controls, fabricated canonical projections, invalid drag binding and budgets reject. Nested scene lowering mechanically binds scene and commands; canonical renderer/events unchanged.
- Shared derived calculations are ordinary local variables evaluated in the existing bounded reducer per event; outputs reuse their values (metric and drawing). This is not yet a separate generic L1 formula DAG; do not claim automatic synthesis of event logic or proof of all physical semantics.
- Trusted negotiated lowering marks `projection:tree-v1`, which is bound to both candidate and artifact digests. Model-facing canonical/body schemas do not accept this marker, and legacy/unnegotiated final/preview paths reject it. Old artifacts omit the optional marker and retain their original canonical hash. Existing clients that predate this new experimental marker cannot be assumed to open the new artifact; keep experiment off by default. No raw source in public stream projection.
- A wrong block in an explicitly negotiated body/tree program-only stream no longer appears as a provisional calculator/simulation that the final contract rejects. RED regression first reproduced the premature ready block. No relaxation of old ordinary declarative previews.

## Local mechanism evidence

- 15 nodes/16 drawing primitives synthetic projection comparison: nested raw JSON 1,713 bytes, canonical flat JSON 2,371 bytes (27.75% fewer). 500 warm pure compiler+canonical validations p50 0.136ms / p95 0.337ms; canonical validation alone p50 0.033ms / p95 0.088ms. Not provider tokens, end-to-end latency or an animation frame benchmark.
- Host 139/139 expanded plus new drag/toggle test 1/1 = 140 unique. Web 60/60. Actual isolated HTTP/SSE canonical, body, tree three cases; same-digest pre-terminal verified candidate reused on final acceptance; one synthetic model request. Host/Worker parity for conditional layout, shared values, slider, network queue, timeline, toggle and drag. Test-source typecheck exit0, targeted ESLint and perf guard (2,131 files, 0 violations), diff-check. Web/Desktop build 9/9, 5 cached, 1m46.711s.
- Real isolated BetterMe Chrome `BM_PROGRAM_LOCAL_QA=1 BM_PROGRAM_TREE_AUTHOR_QA=1 node scripts/verify-progressive-ui.mjs`: one synthetic provider request, WASM200, pre-terminal triangle 1→3/sequence0→1, final preserves exact state and draft/caret/keyboard, zero additional model/interaction API requests, two task POST create/start, three preview GET, zero page/worker errors. No commercial calls in fixture. Evidence `output/verification/program-tree-author-2026-12-24/`.

## One real same-prompt DeepSeek V4 Pro comparison

User requested continued implementation and testing; after passing the above gates, one actual side-browser trial using existing account Model API connection and exactly same fictional source-free P01 prompt (SHA256 7846aba8da4f910fca6fc7cb6eba135d9a62e353a12691644dc08d25afb3111e). No résumé sharing, no tools, no repeated paid request. New separate side tab (8), previous tab preserved; user asked to observe live and tab marked deliverable.

| Same model / author variant | Input tokens | Output tokens (first) | First model wall | Total active | Model calls | Valid UI |
|---|---:|---:|---:|---:|---:|---:|
| Full contract control | 16,466 | 1,348 | 16.264s | 33.436s | 2 | 0 |
| Body-only | 2,505 | 2,319 | 21.148s | 21.269s | 1 | 0 |
| Tree | 2,632 | 2,525 | 23.005s | 23.124s | 1 | 1 |

New actual task `ct_5f871eb9216d9d835bd266fbd440b85d` 21:19:39.753→21:20:02.877 CST. Actual returned projection tree-v1. Validation accepted, complete, no documentFailure, 4 sampled events/4 changed/0 failed, slider/button/drag and geometry verified. Candidate timing: probe start 21,930.740ms, probe finish 22,368.954ms, reasoner return 23,020.735ms; final take wait 0.016ms, final program seal stage 0.611ms. It is a successful first-pass **single sample**, not a statistically established success rate or reduced first-token latency. Both earlier variants failed. Real browser observed post-commit interactions; separate isolated browser proved pre-terminal interaction.

Observable side-browser tests:
- Initial speed 20, angle 45: T=2.89s, max height 10.20m, range 40.82m, consistent with the specified ideal model.
- Actual speed slider keyboard change 20→20.5 at 45: local seq0→1, T=2.96s, H=10.72m, R=42.88m; SVG path and ball reflect new geometry.
- Actual key principle toggle: seq1→2, formulas and derived explanation expand in same card.
- Actual scene keyboard movement: seq2→3, bound circle x=199.2784→205.2784, same y, metrics and both parameters update. All three visible local interactions, journal still one model call/zero tools/23.124s active after interaction. No second real request.
- Remaining UX defect: after inverse drag, model returns continuous slider state speed 20.889685034966003 and angle 43.94090813078562, while native range with step .5 and 1 snaps thumb values to 21 and 44. `ProgramUiRangeControl.tsx` default formatter String and actual input step, `ProgramUiRenderer.tsx` prints raw node.value. Canonical slider schema only enforces range; event admission enforces step. Preserve physics/drag exactness; do not blindly round guest state or silently pretend current thumb matches. Next: explicitly distinguish continuous derived presentation value from snapped user event lattice, format display to suitable precision, verify pointer/keyboard/drag/reset and theme widths. This is not a failure of new tree compiler and not proof of all visual/animation requirements; no playback requested or independently exercised.

## Closeout

45 actual journals read-only, zero running, temporary dev Host 40334 stopped after exact test terminal, restored normal managed Host 44507 (21:22:09 CST), Web 200/unauth Host 401, body/tree experiment flag absent. Actual side tab remains for user observation. No push, install, remote/CI, wider model×Agent matrix or quality ranking claim.

## 21:43 user-reported drag rejection (read-only diagnosis)

Live selected side tab showed accepted sequence16 retained, "交互未确认，已保留原状态。没有自动重发" and disabled interaction. Last accepted speed 24.295896591350722, angle 83.21729817333372, H 29.70. Latest actual task journal unchanged at 13:20:02.877Z, one model/zero tools; Web200 Host unauth401. No browser console error or final pointer-event recorded. HostView catches arbitrary local exception and blocks whole program, so UI alone cannot identify exact cause.

Offline reproduced against exact previously admitted synthetic P01 artifact (prompt hash checked in conversation, current source only, isolated QuickJS; no new model call) and original tree compiler + `prepareProgramUiEvent` + `finalizeProgramUiEvent`. Model clamps x to 40..560 and y to 40..280; schema allows the entire 0..600 × 0..320 viewBox. Coordinates [90,43] and [90,40] accepted and identical. [90,39]→[90,40], [39,100]→[40,100], [561,100]→[560,100], [90,281]→[90,280], [0,0]→[40,40] all pass pre-admission and guest execution but reject final exact-anchor contract as program_ui_drag_mismatch. This is a verified reachable failure mechanism, not proof of the actual missing final user pointer sample. No application state modified/retry. The fix direction: declared optional drag bounds within viewBox, canonical/probe/client/worker agreement, exact accepted bounded anchor, boundary and continuous tests; distinguish deterministic local rejection with no side effects from ambiguous Host write outcome; retain last verified frame and do not replay automatically. Existing artifact without declared bounds must not infer silently or weaken exact acknowledgement. Independently address continuous derived numeric values vs slider input lattice and display formatting.
