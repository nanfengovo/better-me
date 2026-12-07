# ADR 0002: Hardware Lease Exclusion, Native Bridge & Sandbox/Egress Safety Boundaries

- **Status**: Accepted (2026-12-07)
- **Scope**: `apps/agent-host/src/hardware/lease-manager.ts`, `apps/agent-host/src/runs/sandbox.ts`, `apps/agent-host/src/phone-use/`, `apps/agent-host/src/cua-driver/service.ts`, `apps/desktop/src/main/iphone-mirror-*.ts`, `packages/source-adapters/src/transport.ts`
- **Audit Traceability**: Addresses Era-IV Phase 0 security P0s & `G-13`, `G-16`

## Context

BetterMe coordinates physical mobile devices (`device-mirror`, `phone-use`), macOS GUI automation (`cua-driver`), ScreenCaptureKit iPhone mirroring, OS-level subprocess sandboxes (`bwrap` / `sandbox-exec`), and outbound HTTP/VLM fetches. Without tenant-scoped hardware fencing, SSRF/DNS-rebinding defenses, and strict consent gates, concurrent owners or malicious remote pages could hijack hardware, probe loopback/metadata IPs, or exfiltrate `local_only` private artifacts.

## Decision

### 1. Exclusive Tenant-Fenced Hardware Leases (`HostHardwareLeaseManager`)
- `HostHardwareLeaseManager` (`apps/agent-host/src/hardware/lease-manager.ts:53-183`, wired in `server.ts:30,155` and `cua-driver/service.ts:6,145`) enforces single-owner (`ownerId`) exclusive physical control across `device-mirror`, `phone-use`, and `cua-driver`.
- Active leases reject conflicting owners with `409 hardware_lease_held_by_another_owner`, revalidate holder sessions via `verifyCurrentOwner`, and immediately revoke/abort active hardware runs on sign-out or account switch (`A -> B -> C`).

### 2. ScreenCaptureKit `PhoneMirrorPermit`, Monotonic JSON-RPC & Precompiled TCC Helper
- `PhoneMirrorPermit` (`apps/desktop/src/main/iphone-mirror-bridge.ts:79-158`) restricts display/USB video capture arming to loopback `mainFrame` origins with a 15-second TTL and strict one-shot consumption; navigation or teardown disarms all permits.
- `iphone-mirror-daemon.ts` (`:261-281`) synchronizes daemon commands via monotonic `nextRequestId` / `pendingDaemonRequests` correlation and flushes pending requests deterministically on `stopRemoteControl()`.
- On macOS, `apps/desktop/scripts/build-runtime.mjs:43-66` precompiles `iphone-mirror-helper.swift` into `dist/native/iphone-mirror-helper` (unpacked via `electron-builder.json:5`) and `iphone-mirror-binary.ts:90-124,269-287` resolves/caches a stable `canonicalBin` path so ScreenCaptureKit and Accessibility TCC grants survive builds without invoking `/usr/bin/swiftc` on end-user machines.

### 3. Minimal Linux `bwrap` RO Mounts & Network Isolation
- `apps/agent-host/src/runs/sandbox.ts:92-120` replaces broad root read-only binds (`--ro-bind / /`) with `MINIMAL_LINUX_RO_MOUNTS` (`/usr`, `/bin`, `/sbin`, `/lib`, `/lib64`, `/etc/ssl`, `/etc/ca-certificates`, `/etc/resolv.conf`, `/etc/hosts`, `/etc/passwd`) plus explicitly declared `allowedReadPaths`.
- Network namespaces are disabled by default via `--unshare-net` unless `input.allowNetwork === true`, paired with `--die-with-parent`, `--new-session`, and minimal env whitelisting (stripping `DYLD_*`, `LD_PRELOAD`, `NODE_OPTIONS`, and host tokens).

### 4. SSRF / DNS-Rebinding Pinned Fetch & Loopback VLM Gates
- `apps/agent-host/src/phone-use/egress-guard.ts:55-109` (`assertSafeEgressUrl`) blocks non-HTTP(S) schemes, embedded credentials, RFC1918/link-local/metadata IPs, reserved hostnames, DNS-resolved private IPs, and loopback ports outside `{11434, 1234}` (unless explicitly allowlisted).
- `packages/source-adapters/src/transport.ts:132,264-265,386-389` validates endpoints and DNS answers per hop, pinning the resolved public IP via `pinnedAgent(url, address)` + custom `lookup` with `redirect: "error"` / hop-checked redirects so TOCTOU DNS rebinding cannot pivot to internal hosts.

### 5. `visionModel.consent` & `local_only` Privacy Wall
- `apps/agent-host/src/phone-use/vision-advisor.ts:411-430` enforces `if (!egress.isLoopback && params.consent !== true) throw new Error("vision_cloud_consent_required")` before transmitting base64 screenshots off-machine.
- `packages/agent-contracts/src/remote-sources.ts:68-73` and `apps/agent-host/src/kernel/cloud-consent-store.ts:79,101` default private/intranet sources to `{ mode: "local_only" }` and automatically reset expanded grants back to `local_only` upon scope changes until explicitly re-authorized.

## Consequences

- **Positive**: Multi-tenant hardware hijacking, DNS-rebinding SSRF, silent screenshot exfiltration, and TCC permission thrashing are blocked structurally at Host and Electron boundaries.
- **Trade-offs**: Cloud vision analysis and network-enabled sandbox jobs require explicit user consent flags; Linux hosts without `bwrap` fail closed rather than silently downgrading OS isolation.
