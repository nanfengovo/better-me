# Intelligent UI — phase-aware deadline and truthful live progress

## Actual evidence

Previous Neon ACP P01: 184.326s active, ~4.2s setup, old 180s absolute session/prompt timeout; first thought fragment 12.842s, no visible reply or validation. See output/verification/neon-p01-acp-timeout-2026-12-24/receipt.md. P0 corrected once-only best-effort cancellation, P1 permits 300s immutable hard + 180s idle for protocol-confirmed High/Xhigh tasks only under the existing root budget and matching authenticated lease. The 200s success in tests is synthetic, not a real provider success.

Latest real P01 dispatch was 17:26:10.797. At approximately two minutes, the parent observer reported only initial phase, effort and usage observation, with no user-visible text or validation. This identifies the latest visible stage, NOT whether ACP has subsequently received valid thought fragments. No new model call, browser, user data, private thought content, restart or runtime code change accompanies this review.

## Source diagnosis

| Phase | Source evidence | Actual inference |
|---|---|---|
| Admission, binding, reservation | apps/agent-host/src/tasks/runtime.ts:583–620 checks binding/egress/admission before send; antigravity/service.ts:1352–1408 resolves profile/binary/directory before recorder | Task elapsed includes local admission/queue, not necessarily generation. Model charge is not proof the provider received prompt. |
| Spawn + initialize | antigravity/client.ts:552–642 spawn and initialize; default RPC timeout 30s; runPrompt:1088 awaits initialize. Shared initialize itself does not take dispatch signal. | Need aggregate bounded waiter independent of shared process lifecycle. Do not terminate another task's initialization. |
| Session setup/config | client.ts:1107–1150 session/new then applyConfig; client.ts:890–984 model and mode/effort RPCs each have independent timeout. | Generic thinking/effort event establishes local config completion, not cloud prompt progress. Multiple RPC timeouts inflate setup. |
| Prompt dispatch | client.ts:1296–1316 abort handler + single session/prompt; 776–840 independent hard/idle clocks. | Local JSON-RPC write is not provider compute ack; no independent live timestamp of prompt write. |
| Thought fragment | client.ts:1160–1200 accepts current session updates and hashes meaningful text for idle; tasks/execution-stream.ts:209–218 updates first timing in memory, emits thinking phase only if phase differs. | **Crucial blind spot:** if already thinking, valid thought fragments create zero visible events. Never expose thought content or infer zero work from event count. |
| Reply | client.ts:1189–1212 accepts text with allowed audience, records text and optional reply wire; tasks/execution-stream.ts:365–379 emits drafting/text, 120–143 frames permitted prose/presentation. | Raw accepted reply starts before usable validated UI. No whitespace, malformed, or assistant-only reply is useful progress. |
| Native/unified path | tasks/runtime.ts:504–521, native-tools/service.ts:1208–1241 use separate native observer with onReplyDelta/effort/terminal usage. No ACP recorder passed. | No comparable live thought timing in this path. Need capability-aware progress callback; never invent zero fragments. |
| Model terminal | antigravity/client.ts:1337–1407 assembles stopReason and actual terminal usage; service.ts:1449–1477,1520–1536 calls recorder complete/fail. tasks/execution-stream.ts:623–639 converts to model_finished{ok,fragmentTiming}. | First fragment/first text/first reply wire timings are **terminal backfill** (execution-stream.ts:80–100,408–447,452–466). Managed model_finished failure omits specific safe reason until later task terminal. |
| Validation/commit | kernel/conversation-executor.ts:153–177 model return then validation; 213–229,303–311 wire parse, scope, program probe, document/schema. conversation-validation-timing.ts:9–60 records completed stage timings at exact answer/decision writer transaction. | No validation receipt before model returns is expected, not a validation bug. Speculative partial program probe distinct from whole-document validation. |
| Cleanup | antigravity/client.ts:860–872 detaches handlers, tracks separate bounded 3s best-effort close; 1296–1334 cancel once, no automatic retry. | Neither local write nor session close proves cloud termination or final billing. Local terminal should not wait on cleanup. |

Additional protocol gap: client.ts:681–727 drops invalid JSON and resolves a matching RPC id even with missing result; 1337–1338 defaults malformed/missing stopReason to end_turn. A provably invalid matching response should be a safe protocol rejection, not synthetic success or idle wait. Stray logs, wrong session/id, unsupported notifications are ignored or counted as bounded metadata only; unrelated noise must not abort a valid request. Explicit RPC/auth/rate-limit error, permission/revocation, oversized frame, actual process exit, matching malformed result and schema rejection have distinct outcomes. Silence/timeout is local evidence only, not confirmed provider outage.

## Phase-aware architecture

One exact owner/task/turn/revision/generation/dispatch/runtime/connection state; trusted lifecycle enters/exits stages. Maintain independent stage-local monotonic deadlines, absolute dispatch ceiling, and existing root AbortSignal. Use earliest deadline. Long/background mode authorized before dispatch by task budget/user choice, not model content. Never reset hard deadline.

admission → connecting → session/config → prompt_sent → awaiting_first_progress → first_thought_metadata/first_reply_wire → generating → model_terminal → validate → commit → render

At each stage known failure → immediate local stop; unknown silence or stall → local deadline, one cancel if prompt dispatched, remote termination unknown.

- Publish local enter/exit/elapsed and sent flag with capability-aware observation. Reuse P1's same accepted classifier for liveness and metadata. Emit first actual accepted thought metadata immediately even if already thinking, then bounded 1Hz activity/lastProgressAgeMs/accepted count. Do not expose private thought text, hashes, provider IDs, prompts, raw stderr or raw wire. Keep only bounded numeric stage/attempt receipt. Do not infer progress from usage, queued RPC, heartbeat, connection pings or polling.
- Capability states: streaming_supported, stream_observation_unavailable, no_progress_observed, progress_observed, confirmed terminal, unknown terminal. Non-streaming provider shows an explicitly unobservable bounded wait, not percentage or simulated thinking; local write is no proof of remote computation.
- Binder chooses policy from actual protocol acknowledgement, runtime capability and user-approved task class/budget. Root budget includes setup and all running siblings; no model or UI shortcut can override it. Early task/cancel checks apply to shared init waiter, before send and before accepting final results; no hidden re-dispatch.
- Once a local stage fails, publish safe stage/reason immediately, fence current preview and delayed frames, detach request, close once. Session/cancel notification best effort once, remote state unknown; distinguish failed write as unknown. Preserve observed charges, don't estimate final billing from absence. Explicit user stop and root budget have separate outcomes. Never create another paid invocation just to see whether old request is alive.
- Only independently verified safe partial output may survive as incomplete/stopped, not successful delivery. Keep original input. If no usable response, show that directly. Manual retry/switch requires a clear warning of possible outstanding upstream call/billing; ideally reconcile actual terminal receipt before redispatch. Existing bounded repair on genuinely rejected returned document is separate, not silence-repair.
- Separate returned output from validation and durable commit. Known local validator error stops immediately; use bounded worker/probe rather than trying to cancel synchronous unbounded main-thread code. No new model call to fix a wait state.

## Initial thresholds (engineering UX targets, not measured SLA)

Exact cold/warm/provider distributions must be measured and calibrated before rollout. Values are target ceilings; root budget/user cancel/known failure win sooner. Long High/Xhigh is deliberate, not unlimited silent wait.

| Phase | Interactive warning | Interactive cutoff | Explicit long High/Xhigh |
|---|---:|---:|---:|
| Local admission/binding/queue, before paid send | 3s | 10s, display correct local cause | 20s |
| Start + initialize | 5s | 15s aggregate; detach waiter, not shared client | 20s |
| session/new + model/effort/mode config | 5s | 15s aggregate across RPCs | 25s |
| First effective progress after prompt sent | 15–20s | 45s ordinary / 60s confirmed High | 90s only deliberate long task |
| Actual activity gap after first progress | 15s | 30–45s ordinary / 60s High | 90s; only real progress resets gap |
| No first usable answer despite meaningful thought | 45s notice + Stop | 90s ordinary / 150s High max before local stop | 240s |
| Entire dispatch including local setup | 60s notice when not usable | 120s ordinary / 180s High interactive | 300s hard, root may end earlier |
| Returned output parse/validation/commit | >1s report actual stage | initial target 5s normal, 10s bounded program or transaction | same unless separate verified heavy task |
| Local dispose | local terminal immediate | existing separate best-effort ≤3s | same, don't claim remote stopped |

Known non-streaming providers need capability-specific bounded one-shot response policy, not a false missing-fragment failure. Warn about observability. An optional explicit long/background mode should never override exhausted root budget or restart active invocation merely from polling/continue action.

## Minimal next implementation and acceptance

1. Instrument first: exact stage enter/exit, prompt sent after local write, real accepted progress during pending prompt. Metadata only, attempt identity and cursor; first and throttled updates, no raw content. Compare model/Host/transport/render separately; unknown remains unknown. Native progress callback optional, unsupported states explicitly displayed. Keep P0/P1 semantics.
2. Add task-scoped phase policy with first progress, first usable answer, inactivity gap, aggregate setup and immutable hard time. Root AbortSignal earlier; shared initialization waiter detaches safely, no stale authorization or delayed dispatch. Shorten interactive early silence specifically rather than just stretching 180s.
3. Add safe model-finished reason (confirmed_rpc_error, protocol_error, first_progress_timeout, reply_stall_timeout, hard_timeout, root_budget, user_cancel, output_incomplete, provider_terminal), independent phase and cancellation state. UI shows elapsed/last observed, supported state, Stop; no fake percentages, no private reasoning. Returned answer may still require validation/commit.
4. Deterministic synthetic ACP tests for timed initialize/session/config, first real thought/live metadata, first reply, duplicate/malformed/wrong-session/usage/pings, malformed matching response, actual errors, silent timeout and once-only cancel, useful progress across idle but hard still wins, root earlier, success/close/revoke and late frame fencing. Reconnect must not extend any clock. Native buffered provider capability explicitly unavailable rather than forcing streaming idle. No extra model to probe.
5. With later exact candidate and authorized real model, compare same prompt across direct/ACP/native providers: task admitted, setup complete, local prompt sent, first accepted thought metadata, first reply wire, first usable verified output, provider terminal, validation, commit/DOM. Record actual outcome/screenshot and stop on policy rather than repeat. Don't claim current request's success or provider failure from this read-only review.
