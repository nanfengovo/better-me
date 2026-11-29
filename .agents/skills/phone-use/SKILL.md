---
name: phone-use
description: Autonomous visual mobile perception, recruitment app discovery/launch/search, read-only job collection, and honest evidence ingestion across iOS Continuity (`iPhone镜像`) and Android `scrcpy`. Use when discovering installed recruitment apps, launching BOSS直聘 (`boss`), 51JOB (`51job`), 猎聘 (`liepin`), LinkedIn (`linkedin`), or 智联招聘 (`zhaopin`), searching jobs by keyword/city, running autonomous multi-page collection with screen-state recovery, handling HITL login/CAPTCHA pauses, or importing phone-captured jobs into `job-service`.
---

# Phone-Use Skill (`phone-use`)

Local autonomous visual perception, app navigation, and read-only job collection engine over macOS iPhone Mirroring (`com.apple.ScreenContinuity` + Apple `Vision` OCR + OpenCV 5.0) and Android `adb` / `scrcpy`.

## Autonomous Collection Workflow

Run every collection session through these gated stages:

1. **Probe Readiness & Discover Installed Recruitment Apps (`/status` + `/apps/discover`)**
   - Verify `GET /api/v1/agent/phone-use/status` reports `ready: true`, `activeDeviceType` (`"ios-continuity"` or `"android-scrcpy"`), `permissions.screenRecording !== "denied"`, and `appleVisionAvailable`.
   - Call `POST /api/v1/agent/phone-use/apps/discover` (`phone_discover_apps`) with `{ strategy?: "auto" | "fast" | "spotlight" | "homescreen", platforms? }`:
     - **Android**: instant `adb shell pm list packages` + `dumpsys activity activities` foreground check (`< 150ms`).
     - **iOS**: current-screen OCR (`foreground-ocr` / `homescreen-ocr`) plus Spotlight (`Cmd+3`) probing (`ios-spotlight`) that distinguishes installed Top Hit entries from App Store `获取`/`GET` results, or multi-page Home Screen icon scanning (`homescreen`).
   - Discovery results are cached and surfaced on `GET /api/v1/agent/phone-use/status` (`discoveredApps`, `activePlatform`, `lastDiscoveryAt`).
   - **Completion criterion**: Device is ready and target recruitment platform installation state is known (never fail silently on an uninstalled app).

2. **Launch Target App & Search Jobs (`/apps/launch` & `/apps/search`, or Autonomous `/collect/start`)**
   - Standalone launch: call `POST /api/v1/agent/phone-use/apps/launch` (`phone_launch_app`) with `{ platform }`. Automatically taps visible Home Screen icons or opens iOS Spotlight (`Cmd+3`) / Android `monkey`, returns `{ installed: false, error: "app_not_installed" }` if absent, and auto-dismisses up to 2 benign splash/update modals (`跳过`, `稍后再说`, `暂不更新`).
   - Standalone keyword search: call `POST /api/v1/agent/phone-use/apps/search` (`phone_search_jobs`) with `{ platform, keyword, city? }`. Ensures app launch, exits wrong tabs (`消息`/`我的`/`Home` -> `职位`/`Jobs`), clears and types the keyword (`clear` + `type(submit: true)`), taps explicit `搜索` submit if still on `target_app_search_input`, and returns parsed `cards`.
   - End-to-end autonomous collection: call `POST /api/v1/agent/phone-use/collect/start` with `{ platform, keyword?, city?, autoNavigate?: true, maxJobs?, openDetail?, maxScrolls?, autoRun? }`. With `autoNavigate: true` (the default), the collector autonomously transitions through `launching_app` -> `dismissing_popup` -> `navigating_tab` -> `searching` -> `collecting` -> `enriching_detail` while recording bounded human-readable `trace` entries (latest 30).
   - **Completion criterion**: Session reaches `status: "completed"` (`jobs.length >= maxJobs` or OpenCV `scroll-delta` confirms 2 consecutive `reachedBottom` frames), returns `error: "app_not_installed"` when the app is missing, OR halts cleanly at `status: "paused_for_human"`.

3. **Honor Mandatory HITL Human Gates (`paused_for_human`)**
   - The deterministic Screen-State Classifier (`classifyScreenState`) always gives Priority 1 to `device_locked` and `human_gate` (`login`, `captcha`, `risk_control`) before checking benign popups (`benign_popup`), Spotlight (`spotlight_search`), foreground app states (`target_app_job_list`, `target_app_search_input`, `target_app_wrong_tab`, `target_app_job_detail`), or `home_screen`.
   - When `humanGate` triggers, stop all touch/key actions immediately and prompt the user to complete verification directly inside the mirror window.
   - Only call `POST /api/v1/agent/phone-use/collect/resume` after the user explicitly confirms completion; the collector tracks `navigationReady` and `searchApplied` so resumption continues right where it paused without redundant relaunch or re-search.
   - **Completion criterion**: Zero automated attempts are ever made to solve, drag, click through, or bypass CAPTCHAs, sliders, login walls, or risk-control dialogs.

4. **Preview & Import Reviewed Cards (`job-service` `/phone-cards/*`)**
   - Present collected `PhoneCollectedJob[]` for user review.
   - Read current Atlas index `revision`, call `POST /api/v1/jobs/phone-cards/preview`, then commit user-approved cards via `POST /api/v1/jobs/phone-cards/import` with `reviewed: true`, `previewFingerprint`, and an `Idempotency-Key` header.
   - **Completion criterion**: `ImportReceipt` returns `ok: true` with `newJobs` / `updatedJobs` counts and preserved `phone-vision-ocr:<hash12>` evidence refs.

## HTTP Primitives & Contracts

All `agent-host` routes require `Authorization: Bearer <token>`, authenticated session cookie, and matching `X-BetterMe-Owner` header. Coordinates are normalized `[0, 1]` with top-left `(0, 0)` origin.

| Primitive | Endpoint | Request Body / Params | Key Response Fields |
| :--- | :--- | :--- | :--- |
| **Status** | `GET /api/v1/agent/phone-use/status` | — | `{ ok, activeDeviceType, appleVisionAvailable, opencvAvailable, opencvVersion?, ready, permissions, discoveredApps?, activePlatform?, lastDiscoveryAt? }` |
| **Discover Apps** (`phone_discover_apps`) | `POST /api/v1/agent/phone-use/apps/discover` | `{ strategy?: "auto" \| "fast" \| "spotlight" \| "homescreen", platforms?, deviceType?, serial? }` | `{ ok, strategy, elapsedMs, apps: PhoneDiscoveredApp[], activePlatform, screenState, humanGate, trace }` |
| **Launch App** (`phone_launch_app`) | `POST /api/v1/agent/phone-use/apps/launch` | `{ platform, deviceType?, serial? }` | `{ ok, platform, platformName, installed?, launched, alreadyForeground?, screenState, humanGate, trace, error?, message? }` |
| **Search Jobs** (`phone_search_jobs`) | `POST /api/v1/agent/phone-use/apps/search` | `{ platform, keyword, city?, deviceType?, serial? }` | `{ ok, platform, keyword, city?, screenState, cards, humanGate, trace, error?, message? }` |
| **Observe** | `POST /api/v1/agent/phone-use/observe` | `{ platform?, deviceType?, serial?, renderSom?, fast? }` | `{ ok, elapsedMs, width, height, sha256, ocrEngine, blocks, cards, humanGate, screenState?, detectedPlatform?, somPngBase64? }` |
| **Tap** | `POST /api/v1/agent/phone-use/tap` | `{ x?, y?, targetText?, index?, deviceType?, serial? }` | `{ ok, blockedBySafety?, reason?, matchedBlock?, error? }` |
| **Swipe** | `POST /api/v1/agent/phone-use/swipe` | `{ from: [x1, y1], to: [x2, y2], durationMs?, deviceType?, serial? }` | `{ ok, error? }` |
| **Type** | `POST /api/v1/agent/phone-use/type` | `{ text, submit?, deviceType?, serial? }` | `{ ok, error? }` |
| **Key** | `POST /api/v1/agent/phone-use/key` | `{ key: "home" \| "back" \| "switcher" \| "enter" \| "spotlight" \| "escape" \| "clear", deviceType?, serial? }` | `{ ok, error? }` |
| **Collect Start** | `POST /api/v1/agent/phone-use/collect/start` | `{ platform, keyword?, city?, autoNavigate?, maxJobs?, openDetail?, maxScrolls?, autoRun?, deviceType?, serial? }` | `{ ok, session: PhoneCollectSessionState }` (includes `phase`, `screenState?`, `autoNavigate`, `trace[]`) |
| **Collect Status** | `GET /api/v1/agent/phone-use/collect/status` | `?sessionId=...` (defaults to owner's latest) | `{ ok, session: PhoneCollectSessionState \| null }` |
| **Collect Step / Resume / Stop** | `POST /api/v1/agent/phone-use/collect/{step,resume,stop}` | `{ sessionId? }` | `{ ok, session: PhoneCollectSessionState }` |
| **Preview Phone Cards** | `POST /api/v1/jobs/phone-cards/preview` (`job-service`) | `{ provider, capturedAt, expectedRevision, cards }` | `{ expectedRevision, previewFingerprint, sourceId, completeness, availability, cards, warnings }` |
| **Import Phone Cards** | `POST /api/v1/jobs/phone-cards/import` (`job-service`) | `{ provider, capturedAt, expectedRevision, previewFingerprint, reviewed: true, cards }` + `Idempotency-Key` | `{ ok: true, revision, jobIds, snapshotIds, counts }` |

## 5-Platform Visual & Navigation Playbooks

| Platform (`provider`) | Android Package / Spotlight Query | Navigation & Search Fingerprints | Card Structure & Detail Enrichment (`openDetail: true`) |
| :--- | :--- | :--- | :--- |
| **BOSS直聘 (`boss`)** | `com.hpbr.bosszhipin` / `BOSS直聘` | Bottom bar `职位` + `有了` + `消息` + `我的`; top filter chips `推荐`/`附近`/`最新`; fallback search tap `[0.89, 0.105]`. | Top row: title + cyan salary (`20-40K`, `30-60K·18薪`); company + tags; bottom recruiter + district. Detail: tap upper-left title (`x ≈ 0.38`), read `职位描述`/`任职要求` above `y = 0.89`, then `key: "back"`. |
| **前程无忧 (`51job`)** | `com.job.android` / `前程无忧` | Brand `前程无忧`/`51JOB`; tabs `职位`/`首页` vs `消息`/`我的`/`社区`; fallback search tap `[0.48, 0.105]`. | Title + salary (`1.5-2.5万`, `20-35万/年`), company + headcount, city/exp/edu tags. Detail: read `职位信息` & `上班地址`, never tap `立即申请`. |
| **猎聘 (`liepin`)** | `com.lietou.mishu` / `猎聘` | Bottom bar `职位` + `社区` + `消息` + `我的`; fallback search tap `[0.48, 0.105]`. | Title (may carry `急聘`) + salary, confidential company kept verbatim (`某...公司`), recruiter + city. Detail: read `职责描述` & `任职要求`, never tap `立即沟通`. |
| **LinkedIn (`linkedin`)** | `com.linkedin.android` / `LinkedIn` | Bottom bar `Jobs`/`职位` vs `Home`/`My Network`/`Notifications`/`Messaging`; fallback search tap `[0.48, 0.095]`. | Role title, company, `City, Country (Hybrid/Remote/On-site)`, optional salary + `Easy Apply` footer. Detail: capture `About the job`, never tap `Easy Apply`. |
| **智联招聘 (`zhaopin`)** | `com.zhaopin.social` / `智联招聘` | Bottom bar `职位` + `消息` + `简历` + `我的` (`职言`); fallback search tap `[0.48, 0.105]`. | Title + salary (`1.5-2.5万/月`), company + scale, tags, recruiter + district. Detail: capture `职位描述` & `工作地址`, never tap `立即投递`. |

## Strict Safety & Data Integrity Guardrails

1. **Read-Only Collection Only (`confirm_action` Block)**:
   - `PhoneDriver` blocks semantic and coordinate taps targeting write/apply/chat CTAs (`立即沟通`, `继续沟通`, `投递简历`, `立即投递`, `一键投递`, `确认投递`, `立即申请`, `打招呼`, `发送`, `交换微信`, `交换电话`, `Easy Apply`, `Apply now`, `Submit application`), returning `{ ok: false, blockedBySafety: true, reason: "confirm_action" }`.
   - Benign popup dismissal (`benign_popup`) ONLY matches non-write dismiss buttons (`跳过`, `跳过广告`, `稍后再说`, `暂不更新`, `不允许`, `我知道了`, `Not Now`, `Skip`, `Dismiss`) and NEVER clicks login/CAPTCHA/apply actions.
2. **Zero CAPTCHA / Login Bypass**:
   - Never compute, drag, click through, or retry past `captcha`, `login`, `risk_control`, or `device_locked` states. Leave the session in `paused_for_human` until the human resolves it directly in the mirror window.
3. **Honest Provenance & Zero Fabricated URLs**:
   - Mobile app cards do not expose standalone per-job HTTPS URLs. Always ingest via `phone-mirror-${provider}` (`adapterId: "phone-use-vision-ocr"`) using deterministic `sourceRecordId = "phone:${provider}:<sha256_24>"`, the platform's official search `entryUrl`, `availability: "unknown"`, `completeness: "detail" | "excerpt"`, and immutable `phone-vision-ocr:<screenshotHash12>` evidence selectors.
