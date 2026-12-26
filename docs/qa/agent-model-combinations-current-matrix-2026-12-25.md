# Current Agent × Model matrix — Dec 25, 2026 CST

Scope: read-only inventory and QA plan, **no model dispatch, new account slot, key copy, authorization change, source edit, daemon start, or restart**. This document is not a live acceptance report. Candidate for the next run: root-confirmed normal development Host PID 89489, Web HTTP 200, unauthenticated Host health 401; frozen 224 changed-source files, SHA256 `7bdd4267093ac2d254b20a793ad1f0f90a41cc7336655389b3f465a54cc389eb`; previous build 9/9. If Host PID/source candidate changes, begin a new cohort, never silently combine results.

## 1. Inventory and eligibility

Read only a finite metadata projection of the current owner's saved-profile catalog and native manifests/connections (model, endpoint vendor/path, authorization mode, whether pinned reference and verification exist). Never decrypt/open or output API-key values, account IDs, provider session IDs, raw task contents or private memories. A saved credential or a historical `verifiedAt` is **not** fresh provider/model availability.

- 9 saved configurations: 8 cloud (all currently have saved keys) and one local Gemma. Exact cloud names in the table below.
- Native slots: Codex 2/2 historically verified (Astra default, Sol named); Claude 1/1 verified (DS default, prior GPT/Gemini tests did not create a slot); OpenCode 4/4 verified (Sol default; Astra, DS, Flash Lite named); Gemini CLI 1/2 verified (named Flash Lite; other slot lacks an authorized connection). No manifest rate-limit marker on these four providers, but provider quota is not verified by that absence.
- Antigravity one default profile, persisted `authenticated=false,status=error`, earlier Google AI Pro tier; no fresh live catalog available. This is a **state/availability blocker**, not proof the subscription has expired or a specific model is rate-limited.
- Read-only local Ollama `/api/tags` on existing 11434 lists two genuine installed 4.6B Q4_0 models: `gemma4:e2b-it-qat` and `betterme-eval-gemma4-e2b-ctx65536-20261112:latest`. The 342-byte `gemma4:31b-cloud` entry is not locally decoded weights and is excluded from a pure-local matrix. Do not start/change the main daemon or use cloud fallback.

Eligibility comes from `apps/agent-host/src/model-profiles/vault.ts:28-46`, controlled adapter dispatch in `apps/agent-host/src/native-tools/adapters.ts`, and exact reference/generation checks in `apps/agent-host/src/native-tools/service.ts:271-284,1249-1272`. Native-local is a separate explicit owner lease in `apps/agent-host/src/tasks/runtime.ts:190-221`, not an account slot.

### Cloud: 31 source-supported candidates, 16 existing direct/bound choices, 15 requiring deliberate rebind

Legend: **T** = previous real BetterMe transport reply succeeded, not all scenarios; **V** = positive independently verified protocol-reported model/relay identity for that attempt; **R** = only requested binding/CLI model evidence, not independently attested; **U** = no known real BetterMe pass; **B** = eligible saved profile but not currently bound to that Agent, so do not dispatch under present no-rebind constraint; **—** = unsupported by currently verified native profile/adapter contract. A historical failure remains visible. Direct OSAgent uses the saved API configuration; loading it may require changing the client's active selection, not account default or existing saved-profile/slot binding.

| Exact saved model | OSAgent API | Codex | Claude Code | OpenCode | Gemini CLI |
|---|---|---|---|---|---|
| GPT-6.1 Sol (`gpt-6.1-sol`) | U | B/U | B/U | B/U | — |
| GPT-6.2 Sol (`gpt-6.2-sol`) | T/R | T/V | B/T/V | T/R | — |
| GPT-6.3 Astra (`gpt-6.3-astra`) | T/R | T/V | B/T/V | T/R; later editor interrupted | — |
| DeepSeek V4 Pro (`deepseek-v4-pro`) | T/R; E5 editor semantic-feedback fail | — | T/R; prior long interactive timeout | T/R; earlier repair/timeout | — |
| Gemini 4 Neon (`gemini-4-neon`) | prior HTTP 429, no pass | — | B/U | B/U | B/U |
| Gemini 4 Helium (`gemini-4-helium`) | U | — | B/U | B/U | B/U |
| Gemini 3.8 Flash (`gemini-3.8-flash`) | prior HTTP 503, no pass | — | B/U | B/U | B/U |
| Gemini 3.1 Flash Lite (`gemini-3.1-flash-lite`) | U | — | B/T/V (content nuance issue) | T/R; prior E01 UI failure | T/R; prior E01 no UI |

Count by adapter: OSAgent 8, Codex 3, Claude 8, OpenCode 8, Gemini CLI 4 = 31 known eligible combinations. Current existing selectable/saved choices: 8 + 2 + 1 + 4 + 1 = 16. The 15 B candidates are **not** directly dispatchable today with no binding change; do not claim Cartesian product availability or create slots. Anthropic native OAuth/API-key Claude route exists in code but no corresponding authorized current owner slot; ChatGPT subscription is a distinct lane, not a native Codex API-key substitute. Historical 429 subscription quota is not current API-Key quota.

### Pure local: ten genuine combinations, not cloud-stub inference

For each row: OSAgent, Codex, Claude, OpenCode and Gemini CLI use `native-local`, explicit isolated 11435 cloud-disabled lease, same exact installed digest, source-free only, no tools, no egress. Antigravity does not implement a supported local Ollama protocol. Primary 11434 stays untouched.

| Installed exact weight | OSAgent | Codex | Claude | OpenCode | Gemini CLI |
|---|---|---|---|---|---|
| `gemma4:e2b-it-qat` | T/V | T/V | T/V | T/V | T/V |
| `betterme-eval-gemma4-e2b-ctx65536-20261112:latest` | older ordinary direct tests only; new native-local U | U | U | U | U |

The former five passed actual short transport on Dec 25, with independently verified local digest/identity. Ten-case English QA found malformed/absent UI and semantic issues, and latest OpenCode local E5 invalid/empty fence + retry failed editable UI. No claim of all five complete GenUI. The second model is a distinct pinned local variant; no inference without product's explicit temporary local lease. Never use the `31b-cloud` stub as local evidence.

### Antigravity ACP — separate status/capability cohort

`packages/agent-contracts/src/antigravity-acp.ts:137-211` fallback catalog is from ACP baseline, not proof of current offerings. First perform product status-only refresh (no model prompt) and record actual catalog, tier, supported efforts and auth/limit result; if unavailable, stop. No external Google API key rebind, OAuth extraction, provider substitution or local-model claims.

| Fallback baseline model | Supported baseline effort | Historical evidence |
|---|---|---|
| Gemini 4 Neon | low/medium/high/xhigh (default high) | BetterMe Medium & High real T; prior long timeout/partial |
| Gemini 4 Carbon | low/medium/high (default high) | independent installed official CLI Medium success, not current BetterMe integration |
| Gemini 4 Hydrogen | low/medium/high/xhigh | U |
| Claude Opus 5.5 | low/medium/high | U |
| Claude Sonnet 5.5 | low/medium/high | U |
| Orchestrator Neon | provider default, no selectable effort | U |
| Orchestrator Carbon | provider default, no selectable effort | U |
| Orchestrator Argon | deprecated | exclude unless live catalog explicitly advertises and user chooses |

A fallback model catalog or an effort option does not justify a paid request if actual ACP authorization/probe is not ready. Do not multiply every effort × model: freeze one explicitly observed supported/default effort for a comparable first run, then separate effort cohort if needed.

## 2. Current bound options and truthful effort

| Lane | Existing current choices | Effort for proposed comparable first run |
|---|---|---|
| OSAgent API | 8 saved cloud configs in matrix | Load exact existing configuration; preserve saved effort or provider default, record applied value only if actual provider callback reports it. Do not force unsupported high or claim UI choice equals provider. |
| Codex | Sol named, Astra default (both API-key pinned) | medium if selected supported; previous Sol/Astra exact relay success; no model override or account switch |
| Claude | DS default | high (historical short/English run), confirm actual app selection; no GPT/Google rebind |
| OpenCode | Sol default, Astra/DS/Flash Lite named | CLI/provider default, no claim of effort |
| Gemini CLI | Flash Lite named only | CLI/provider default, no High badge |
| Native-local 5 lanes | either exact resident model, temporary lease | local default, no cloud effort claim; exact digest and cloud-disabled proof |

Do not set account default. `AiConfigModal.tsx:171-179,184-192,425-433`: load saved config is separate from changing account default; activating a client configuration requires explicit save and existing bound tasks remain unchanged. If user requires literally no persisted client selection change, OSAgent can run only its current selection until supported task-local profile-picker exists. Native chooser `useNativeAndAcpControllers.ts:418-435` can select existing authorized slot; pinned native `reasoner()` rejects mismatching model, and new Google relay profile advertises provider-default only. The saved reference authorization form explicitly rebinds slot and requires consent (`NativeCliAccountAuthDeck.tsx:21`); these B rows are excluded without further explicit approval.

## 3. Frozen minimum natural prompts (synthetic, same short prompt per pair)

These are natural user requests, not author protocol instructions. Source policy selected in product: fresh independent free-chat, resume unshared, no attachments, no personal memory/source grants, no external tools, no auto-send. If there is no explicit source-free mode in a lane, append the same minimal safety suffix to every prompt: “只用虚构材料，不读取简历或个人记忆，不联网，不调用外部工具。” Never add component names, markup, schema or a preferred answer to the prompt.

**N0 (transport / factual language):** “The deployment is scheduled for Friday. QA cannot start regression testing until Thursday. No customer data was lost. 用一句英文和一句中文解释部署日期、测试的前提。”

Pass: Friday deployment, testing cannot *start before Thursday* (not assert Thursday completion), no extra facts, both languages. Text is adequate; no unnecessary UI. Require exactly one Host model call and zero tools/retry; exact provider/slot/effort observed or honestly unknown.

**N1 (objective interactive learning):** “帮我练读这段工作英语：The deployment is scheduled for Friday. QA cannot start regression testing until Thursday. No customer data was lost. 出两道可以直接作答的小题，答完再解释原文依据。”

Pass: actual model-authored questions and operable options; answer hidden before submission; one intentionally wrong + one right choice, feedback correctness/evidence and progress, reset/retry state; no fact drift or inferred Thursday completion. Actual click/keyboard/correct selection must change DOM. Local feedback should use deterministic answer evidence and zero further model calls. A static answer/text, inert placeholder, rejected block, generic form/keyword match, or screenshot alone is not GenUI success.

**N2 (editable practice / semantic handoff):** “我想练英文代码评审。给我一个虚构的 .NET 软件项目问题和可以编辑的练习，让我先写，再给我反馈。”

Pass: meaningful fictional issue, natural English writing context, usable editor with multiline input/keyboard, retain exact draft through rapid edits/blur and feedback action, no exemplar prematurely exposed; distinguish local objective self-check from semantic review. If semantic feedback needs model, stage exact draft and explicit user-confirmed second turn; first turn is one model/zero tools, local input/submit never auto-generates. In test use fixed fictional two-line English response “The timeout handling may leave stale orders in the cache. Could we add a regression test and invalidate the cache on failure?” Verify no loss and no automatic send; only if user separately approves N2 follow-up budget, send one model review and score specific accurate explanation. Keyword-only critique or no stage action is partial/fail despite usable editor.

Budget: one fresh conversation and one actual model call per N0/N1/N2 initial turn; zero tools, zero automatic retry/repair/fallback. Existing product free-chat default budget is wider (`packages/agent-contracts/src/career-task.ts:48`), so actual operator acceptance explicitly checks first call and stops on second admission; do not pretend side browser has a hard one-call budget if it does not. Native idle watchdog 60s accepted progress / 120s hard limit (local process), ACP has separate configured deadline, do not lengthen blindly. N1/N2 should deliver within ordinary runtime limit; if no progress, terminal error, account limit, loss of authority or active Host restart, stop and preserve task; no re-send. Optional semantic N2 follow-up is a new explicit budget row, not an automatic retry. Use fixed candidate hash, model, effort, viewport and language/appearance before comparison.

### Recommended actual IAB order (serial, current owner)

1. Restore/observe normal Host candidate hash and no active/queued tasks; retain all user drafts. Antigravity status-only check independently; do not load provider catalog by sending a prompt.
2. Prioritize previous latest failures on existing bindings: OpenCode Astra N2 (interrupted), OpenCode DS N0 (old repair) then N1, Claude DS N1 (prior timeout), Gemini CLI Flash Lite N1 (prior no UI), OpenCode Flash Lite N1 (prior invalid UI), OSAgent DS N2 (semantic failure) and OpenCode × Gemma N2 (empty fence/no-retry fix).
3. Fill currently unknown direct N0: GPT6.1, Gemini Flash Lite, Helium, Neon, 3.8 (historical HTTP429/503; if current status unavailable do not repeat paid); use saved config only, no account default change. Existing historical short cloud successes can count transport history, new candidate N0 is needed only if product requires fresh uniform cohort.
4. Fill N1/N2 cross-Agent on current verified cloud lanes: Codex Sol and Astra, OpenCode Sol/Astra, Claude DS, Gemini CLI Flash Lite; then direct Sol/Astra and other current direct transports that passed N0. All UI comparisons identical question/evidence; one case at a time with prior task terminal. Conservative first batch N1 for one model per Agent (OSAgent DS, Codex Sol, Claude DS, OpenCode Astra, Gemini CLI Flash Lite, Antigravity Neon if ready), then N2 failures and secondary models.
5. Local tests after explicit temporary local lease is available: second exact model N0 across five lanes (sequential to avoid memory pressure), then N1/N2 for each of both local models, starting current OpenCode Gemma E5 fix. Stop/release only temporary lease after idle; preserve main daemon. No model download.
6. Antigravity fresh supported catalog after status ready: Neon first then Carbon/Hydrogen/Claude/Orchestrator actually supported, one frozen effort each; no unsupported or deprecated fallback. Rebind-only B rows need separate user approval/design for temporary task-local profile use; no silent substitution/rebind.

Max full current-row initial workload if explicitly requested is 16 cloud × 3 = 48 paid starts, and 10 local × 3 = 30 local starts (78, excluding ACP and explicit follow-up); **not automatically approved**. Use prior transport evidence to avoid pointless paid repeats, pilot only a small high-value batch, record cost/identity and ask before expanding if budget uncertain.

## 4. Evidence & runners

Actual user-cloud test path is existing authenticated side-browser normal app, independent fresh free-chat, explicit model and Agent selection. No verified safe current-owner headless runner exists that avoids accessing copied session credentials and persistent slot/model config. The source-free actual route is `apps/agent-host/src/tasks/runtime.ts:165-221,~510-545`; task binding is compared to requested runtime and owner authorization fingerprint. `apps/agent-host/scripts/verify-capability-live.ts:1-24` creates synthetic owner and real local capability tasks, not live current-owner cloud/free-chat and not a substitute. `apps/agent-host/tests/native-*.acceptance.ts` mostly actual installed binaries with synthetic isolated TLS/mock LLM; never count that as provider pass. Synthetic fixture tests can run concurrently if isolated and memory permits; real same-owner UI tasks serial to avoid CAS conflicts and global selection races. Do not use dev execution/API shortcuts to copy credentials.

For each exact fictional task, after real send obtain task ID and terminal state. Read finite timing/phase only:
```sh
node scripts/qa-task-timing-receipt.mjs ct_<32hex> --confirmed-fictional-task
```
`--watch-seconds` optional; avoid polling in live UI if operator observes browser. Script is authoritative read-only correlated SQLite, no dispatch. For model identity additionally project only exact task's `runtimeBinding`, terminal status, model/tool call counts, reported model when safe and `nativeDispatch.adapter/providerModelVerified`; do not expose full task, raw prompt/reply/CoT/credentials. Requested binding alone is **R**, official provider literal equality/relay validated model is **V**, ACP config applied is a verified configuration (not independent model weights). If actual provider model is not reported, mark not verified; no fallback inference from answer text or slot `verifiedAt`. For local record digest proof boolean, adapter, load/prefill/decode, finish reason, no network fallback; for cloud actual token usage if present (otherwise unmetered).

Browser acceptance independently records Send→first visible safe prose, committed block, first usable real control, interaction→visible state change; screenshots and actual input/click results, not simulated DOM/state. Placeholder is not first rendering; Host callback is not browser paint; measure if available or label unknown. A valid native program/worker block is not by itself good UI. Maintain separate transport/identity/content/schema/interaction/visual quality statuses and evidence. If a task produces no expected UI, do not call manually crafted or replay appearance authentic output.

Historical source: `docs/qa/intelligent-ui-natural-refactor-2026-12-25.md:355-405` (Codex/Claude exact bridge and local); `docs/qa/english-learning-live-10-2026-12-25.md` (ten actual English cases); `docs/qa/intelligent-ui-native-markdown-editing-2026-12-25.md` (latest E5); `docs/qa/intelligent-ui-english-agent-matrix-2026-12-25.md`; `docs/qa/intelligent-ui-regions-v2-live-matrix-2026-12-24.md` (Google429/503). No claim of fresh pass until actual new candidate receipt.

## 5. Actual baseline PID89489 retests, 17:02 onward
Candidate frozen before parallel next-version source edits; Web/Desktop 9/9 build, manifest SHA256 7bdd4267093ac2d254b20a793ad1f0f90a41cc7336655389b3f465a54cc389eb, 224 changed source paths, Host PID89489. User side browser local loopback actual account. New next-version source edits do not imply Host runtime is changed. Recheck PID before each batch; no claim without exact runtime receipt.

| Lane | Prompt | Actual task | Host seconds | Calls/tools | Actual result |
|---|---|---|---:|---:|---|
| OpenCode × Gemma4 E2B local | prior E5 failure retest | ct_aa5565bb92e087a95c5127cf94513322 | 16.982 | 1/0 | exact model verified; 1461/428, provider 16.895s; text and single Text fence, no real editor. Transport pass, UI fail; no retry but valid Text output variation (not same malformed fence). |
| OSAgent × Gemma4 E2B local | N1 with source-free suffix | ct_c5ad3ebc367cda4456b00d8d94438105 | 9.827 | 1/0 | exact model verified; 1240/66, provider9.756s; 2 correct questions in ordinary text, no controls. Transport pass UI fail. |
| Codex × Gemma4 E2B local | N1 | ct_9e5dee13a044003976e1b17477e09136 | 15.871 | 1/0 | exact model verified; 5551/86, provider 15.803s; 2 text questions, no interactive UI. Transport pass, UI fail. |
| Claude Code × Gemma4 E2B local | N1 | ct_b7dc835e3e4018d8d7c16f7a484447f6 | 8.906 | 1/0 | exact model verified; 1334/55, provider 8.771s; 2 text questions, no interactive UI. Transport pass, UI fail. |

Temporary local test lease stopped after tasks completed; main Ollama daemon preserved. This baseline does not qualify the subsequent interaction-proof or Design Studio candidate.

## 6. New integrated candidate real tests from 17:24
Candidate build 9/9, Host/Web TS, perf 2161 files zero violations, combined Host targeted 19/19; changed-source manifest hash 4bd33ae6d7f63d6f6c641514cd0d6e605f5b9c60c7fe6ea2925132a9ed11afbc (238 paths), Host PID10883. Source-library V2 UI HMR landed after these tests; not counted as part of this Host candidate. Both independent fictional tasks, one call each, zero tools, no retries.

| Lane | Prompt | Actual task | Host seconds | Contract/UX result |
|---|---|---|---:|---|
| OSAgent direct DeepSeek V4 Pro | E5 natural code review | ct_37b7673d45c836160428df1a17590cc5 | 17.626 | provider 16.714s, input1190/output1177, first fragment2.628s. Two block placeholders, `requested_surface_invalid_state` after 392.213ms async actual probe; first fence references undeclared draft state; ordinary Python fence also prevented partial rescue. Real model transport returned normally, UI and delivery FAIL. No retry. |
| Gemini CLI × saved gemini-3.1-flash-lite | N1 English reading | ct_11e4098f9b0e73576f161a03c02f907a | 28.437 | provider 28.187s, first fragment26.875s (not paint), requested binding and provider session observed; actual provider model identity not independently reported. `invalid_plain_chat_reply` 1.504ms wire parse; raw fence has hooks but missing top-level return and multiline JSX attr. Partial text retained; interaction FAIL. No retry. |

Both source-agnostic author/partial defects assigned to fix, no paid replay yet. Build success is not equivalent to live acceptance.

### Offline diagnosis/replay after both failures
DS caused by undeclared state and mixed ordinary code fence handling; fixed safe prose + fenced code retention and separately re-probed independent valid sibling; no false full delivery. Gemini evaluated original raw output after source-agnostic multiline attribute and unambiguous final JSX return canonicalization; two real editable controls, 5 sampled events, validator passed. 21/21 regression tests + full Host source/test TS and contracts build passed. These are exact offline replays, not fresh provider output; no model identity or quality promotion.
