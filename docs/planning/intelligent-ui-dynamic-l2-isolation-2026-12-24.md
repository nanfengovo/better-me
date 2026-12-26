# Dynamic L2 execution: isolated guest, not browser-origin sandbox

## Status / decision

This is a local engineering feasibility examination, not a new executable admission. Keep `execution: blocked_pending_isolation` and the static preview route unchanged. Browser-origin separation, CSP, content filtering, and successful static admission are not evidence of arbitrary script execution safety. In particular an opaque-origin script may navigate its own frame, attempt WebRTC/network-adjacent channels, and consume CPU/memory independently of host DOM rights. Browser flags and request interception are defense-in-depth only.

## What exists in this checkout

| Boundary | Evidence | Reusable or missing |
|---|---|---|
| Private runtime input | `apps/agent-host/src/runs/sandbox.ts:54-94` | Explicit network-denied macOS sandbox-exec profile: deny default, bounded read paths, read-only system resources, writable run directory, deny network*. **Allows process***. No independent aggregate guest CPU, resident memory or PID quota. Existing shell canary is not a Chromium test. |
| Linux sandbox | `apps/agent-host/src/runs/sandbox.ts:110-133` | bubblewrap private network namespace for offline mode, read-only system mount set, private working directory, die-with-parent. Not itself aggregate resource quotas. Native macOS environment has no bubblewrap in current PATH. |
| Current run cancellation | `apps/agent-host/src/runs/run-manager.ts:209-233` | Child launched without private process group; timeout signals one child and marks failure, no demonstrated whole Chromium process-tree death. Do not reuse as a trusted dynamic guest lifecycle. |
| Installed renderer | `apps/agent-host/src/career-studio/final-export-renderer.ts:169-174` | Existing isolated temporary profile, small sanitized environment, browser sandbox, offline, no service workers, JavaScript explicitly disabled. This safe resume export route must stay static; do not enable JavaScript there. Installed Chrome executable exists; no profile opened/read. |
| Existing OS smoke | `scripts/verify-intelligent-ui-os-sandbox.mjs` | Synthetic own-directory reads, explicitly granted file, denied synthetic foreign file/write, denied loopback TCP; no arbitrary generated code or network target. |
| Existing L2 author path | `apps/agent-host/src/sandbox/offline-html-admission.ts` | Validated static tree only; no direct raw generated code to frontend. Remains unchanged. |

The current macOS shell reports unlimited CPU time, process virtual/resident memory; setting per-process limits would still not prove Chromium process-tree containment. No actual browser launch is justified merely by the available sandbox plan. A future guest with reliable resource budgets must be isolated from the user's current browser profile, credential stores, session, workspace, cookies, keychain, host IPC and local network. No `--no-sandbox` workaround.

## Proposed real dynamic execution architecture (Web and Electron share one client)

1. **Private draft admission**: source-free task + independently granted runtime capability, exact owner/task/turn/attempt/revision, bounded source size/hash; separate explicit execute request, one guest at a time. Source remains private on Host, never in ordinary conversation/SSE/history.
2. **Isolated guest**: dedicated browser executable/hash and empty profile in a separate OS guest, ideally Linux worker with no network namespace egress, mount isolation, cgroup v2 memory.max/pids.max/cpu.max and total deadline; or dedicated microVM with no NIC, no host mounts/agent credentials, fixed vCPU/RAM plus destroy-on-deadline. A macOS sandbox-exec wrapper alone is not adequate production proof; its independent Chromium compatibility and recursive hard CPU/memory/PID containment are unverified.
3. **Private rendering channel**: supervisor controls Chromium through inherited pipe (not an exposed host debugging port), loads source **only inside guest**. Host receives bounded raster frames (e.g. 960×540 at bounded 10–15 fps initially), optionally a sanitized accessibility snapshot, and small event acknowledgements. Capture and input via trusted fixed messages, no caller-specified URL, CDP method, process command, file path, hooks, storage handle or raw script source.
4. **Frontend native surface**: render decoded image frames in trusted React/Canvas and route bounded viewport-relative pointer, keyboard, pause/speed inputs. Web + Electron use identical safe protocol; no guest code, arbitrary HTML, unrestricted postMessage, or Electron native bridge. Host maps the exact active lease. Accessibility tree and lower-frame-rate mode need actual testing, not a claim that streaming raster is equivalent to native UI. If blocked, show the existing safe static preview. Preserve L1/L1.5 preferred native rendering when sufficient.
5. **Resource and lifecycle**: admission limits guest count, bytes and event rate; supervisor has monotonic deadline and hard guest resource quotas, terminates entire process tree and confirms it is gone before acknowledging completion/releasing lease. Revocation on new attempt, task terminal, logout, disconnect/reconnect scope changes, timeout, failed integrity. Frames and replies are accepted only in matching active task+guest sequence and never durable by default. Dedicated persistent final artifact consent is a future contract.
6. **Alternative**: use existing bounded QuickJS runtime plus typed SVG/Canvas commands for procedural local calculations without unrestricted browser APIs. This is a safer and cheaper intermediate dynamic route but deliberately not general HTML/DOM/CSS/JS.

## Acceptance before any dynamic execution flag

- Two independent synthetic author domains (e.g. queue visualization and geometric interference), actual changed raster/frame hashes and correct state after pause/drag/speed. Both must be novel cases, not business templates.
- Local-only synthetic TCP/UDP canary with positive control, then no actual connections/datagrams from fetch/WebSocket/image/CSS/self-navigation/WebRTC paths. No real external request target. Synthetic file canary in a separate forbidden temp directory; approved data remains in guest only. Confirm no keychain/profile/host IPC access by configured isolation, not reading actual secrets.
- Oversized frames/messages, malformed input, forged sequence, cross-scope, expired authority, CPU infinite loop and bounded memory-pressure workloads in a hardware/cgroup-contained guest; measure resource enforcement and full process-tree teardown. A successful timeout of a single child is insufficient.
- Real Web and Electron native input/visibility/reduced-motion/resize/close/reconnect and frame timing. No additional model call for pointer interaction; record time-to-first-usable, frame rate, input round trip, CPU peak, memory peak, guest startup, terminal reason, actual accepted frames and screenshots separately. Real Gemini comparison remains separate.
- Default production and nonlocal must still reject until verified on exact deployed boundary. Static success never implies executable success.

## Actual local synthetic probes (passed)

With the shared QA PID lock, bounded Node heap 384 MiB, no Chrome or model:

- Existing `verify-intelligent-ui-os-sandbox.mjs`: exited 0; macOS sandbox-exec, local read/write passed, explicitly approved synthetic read passed, private synthetic read and write denied; one TCP positive control connection, zero isolated loopback connections.
- New `verify-intelligent-ui-guest-boundary.mjs`: exited 0; TCP and UDP positive controls each received 1, sandbox attempts received 0/0. Synthetic foreign file read/write denied, own write passed. A fixed shell CPU loop plus fixed sleep descendant in a dedicated process group was killed at the 500 ms watchdog, pipes closed at measured 503 ms, and synthetic descendant process was absent or non-running (no user process touched).
- This does **not** prove hard aggregate CPU/memory/PID limits, host IPC isolation, browser/WebRTC/self-navigation behavior, arbitrary HTML or generated JS execution, or visual/interaction fidelity. Neither browser nor dynamic guest was started. No changes to product runtime configuration, permissions, routing, dependencies or user profile. Dynamic guest remains blocked.

Reproduce on macOS from `apps/agent-host` using `NODE_OPTIONS=--max-old-space-size=384 node --import tsx ../../scripts/verify-intelligent-ui-os-sandbox.mjs` then the same command with `verify-intelligent-ui-guest-boundary.mjs`. Both are synthetic opt-in probes, not normal runtime or deployment configuration.
