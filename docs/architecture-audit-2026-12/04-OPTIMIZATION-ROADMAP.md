# 04 — 面向开源通用桌面 Agent OS 的全仓重构与前沿演进总蓝图（Master Optimization Roadmap）

- **审计基准**：全仓 `2,896` 个文件 / `736,748` 行逐行审计合龙（覆盖 7 份分片台账 `01`–`07` 与前沿科研储备 `03-FRONTIER-RESEARCH-RESERVE.md`）。
- **北极星战略目标**：将当前「求职业务与操作系统底座深度缠绕」的 BetterMe（`v1.5.0`），平滑重构为**可合规开源发布、严格多租户隔离、微内核插件化、具备 2025–2026 前沿科研护城河的通用本地优先桌面 Agent 操作系统（General Local-First Desktop Agent OS v2）**，同时将现有简历工坊、三维岗位地图与成长训练工坊沉淀为首个旗舰官方插件包（`@better-me/plugin-career`）。
- **执行分期原则**：**先止血合规（Phase 0，第 1–2 周）→ 再消肿断耦（Phase 1，第 3–5 周）→ 继而攻克巨石与性能（Phase 2，第 6–8 周）→ 最终注入前沿科研引擎（Phase 3，第 9–12 周）**。每一阶段均可独立绿灯合并、不中断主干可用性。

---

## 1. 全仓逐行审计全景基线（Verified Baseline Scorecard）

| 审计分片（台账文件） | 覆盖文件数 | 精确总行数 | `>=600L` 文件数 | `>=800L` 文件数 | 核心债务特征摘要 |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `audit-domains`（[01-packages-and-infra.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/01-packages-and-infra.md)） | `393` | `69,691` | `18` | `11` | 非商用 `siwc-*` 包、闭合求职契约、背调净化回退原串、无租户前缀存储 |
| `audit-agent-host`（[02-agent-host.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/02-agent-host.md)） | `493` | `133,751` | `44` | `29` | 私有 Ollama 版本锁、三代执行栈并存、硬件控制脱离租户租约、`21,293L` 未脱敏基准 JSON |
| `audit-services-evals`（[03-services-desktop-evals-scripts.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/03-services-desktop-evals-scripts.md)） | `343` | `91,047` | `22` | `17` | `job-service` V8 迁移崩溃、Electron 禁用沙箱/运行期调 `swiftc`/TCC 失效、`51/79` 脚本废弃 |
| `audit-web-shell`（[04-web-shell-server-services.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/04-web-shell-server-services.md)） | `667` | `191,606` | `79` | `54` | 网关 `X-BetterMe-Owner` 伪造与 SSRF、Genie WebGL 泄漏、`7,397L` `desktop.css`（`551` `!important`） |
| `audit-web-agent`（[05-web-agent-autopilot-growth.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/05-web-agent-autopilot-growth.md)） | `264` | `73,472` | `36` | `22` | 5 套求职工作台重叠、通用 OS 面板被埋在 `Career*` 下、二次切号监听失效、商业动画 IP 提示词 |
| `audit-web-domain`（[06-web-resume-atlas-opportunities.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/06-web-resume-atlas-opportunities.md)） | `435` | `125,932` | `48` | `26` | `isolatedFactBase` 静默抹除、「北京市越秀区」坐标错拼、`CC BY-NC-SA` 模板双份急切入包 |
| `arch-historian`（[07-docs-and-governance.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/07-docs-and-governance.md)） | `301` | `51,249` | `9` | `8` | 缺根 `LICENSE`、12 月 4 大 OS 子系统零 ADR、`450+` 本机路径泄漏、`13,700L` 内联静态 HTML |
| **全仓总计（100% Manifest 对齐）** | **`2,896`** | **`736,748`** | **`256`** | **`167`** | **生产代码 `>=600L` 126 个、CSS 43 个、脚本/评测代码 5 个、测试 49 个、数据/文档 33 个** |

```mermaid
flowchart LR
    P0["Phase 0 (第 1–2 周)<br/>法务/PII 清洗 + 多租户/沙箱止血 + 门禁全开"] --> P1["Phase 1 (第 3–5 周)<br/>删除 4.5 万行死代码/冗余快照 + OS 内核与求职插件解耦"]
    P1 --> P2["Phase 2 (第 6–8 周)<br/>256 个 >=600L 巨石拆分 + CSS @layer + WebGL/SQLite 提速"]
    P2 --> P3["Phase 3 (第 9–12 周)<br/>R-01..R-08 前沿引擎落地 (XY-Cut++ / sqlite-vec / Claimify / Pareto)"]
```

---

## 2. Phase 0（第 1–2 周）：开源发布硬阻断清零（P0 Legal, Privacy, Security & Crash Fixes）

> [!CAUTION]
> 在完成本节 **P0-A 至 P0-E** 共五组止血修复并重写受污染 Git 历史之前，**严禁将 `agent-os` 分支直接公开设为开源生产发行版**。

### P0-A · 开源许可证确立与非商用/传染性资产物理剥离（对应 `G-01`, `G-03`, `G-28`）
1. **补齐根级开源法务四件套**：在仓库根目录新增 OSI 宽松许可证 `LICENSE`（推荐 `Apache-2.0`，自带专利授权条款，契合桌面 Agent 运行时生态）、聚合署名文件 `NOTICE`、`CONTRIBUTING.md` 与 `SECURITY.md`；同步修正 `apps/desktop/package.json:10`（移除 `UNLICENSED`）与 `docker/legal.html:11-21`。
2. **彻底剥离非商用专有包 `packages/siwc-local` 与 `packages/siwc-react`（40 文件 / `9,250L`）**：
   - 依据 `packages/siwc-local/LICENSE:16-48`（`SIGN-IN WITH CHATGPT DEVKIT NONCOMMERCIAL LICENSE v1.0`），将其移出主仓与 `Dockerfile:24-25,36-37`，改为独立的外部可选适配器接口 `ProviderAuthAdapter`（主仓仅保留零专有代码的通用 OAuth/本地桥接协议槽位）。
3. **隔离非宽松许可模板、底图、评测文本与第三方商业 IP**：
   - 从默认打包链路（`apps/web/src/components/resume/ResumeThemeStyles.tsx:1-12`、`apps/web/src/services/career-final-export.tsx:12,34-36`、`templates/catalog.json:39-41,2258-2300`）移除 `CC BY-NC-SA 4.0` 的 `jsonresume-rickosborne`，并将 `CC BY-SA 3.0/4.0`（`cc-community-themes.css`）与 `LPPL-1.3c`（`lppl-community-themes.css`）拆入按需下载的独立可选主题扩展包；
   - 将 `apps/web/src/components/atlas/geo/` 下无明确重分发许可的 9 份阿里云 DataV `.geojson` 替换为明确开放许可的 Natural Earth / OpenStreetMap ODbL 衍生边界（附合规署名），并移除 `admin-boundary-service.ts:248` 静默在线拉取；
   - 在 `evals/resume-quality/gold/` 下单独声明 `J01–J05`（GitLab Handbook `CC BY-SA 4.0`）的独立署名边界；将 `AGPL-3.0` 的 `PDF2zh-next` 运行时锁文件 `scripts/pdf2zh-runtime-macos14-arm64-py312.lock`（`3,465L`）移出主干至独立可选外部 MCP 工具仓；
   - 彻底清理 `docs/3d-pet-prompts.md:3,9,31-32`、`apps/web/src/lib/pet-media-store.ts:45-65`、`apps/web/src/components/AgentPetLauncher.tsx` 与 `apps/web/tests/chatgpt-ui.test.tsx:430-503` 中的商业电影工作室商标及知名卡通角色复刻提示词，替换为 100% 原创吉祥物设定。

### P0-B · 真实个人信息（PII）、NDA 客户、评测过拟合提示词与宿主机路径大清洗（对应 `G-02`, `G-04`, `G-20`）
1. **生产代码脱敏与去个人化**：
   - 重写 `apps/agent-host/src/chat/instructions.ts:10-25`（消除被 `apps/agent-host/src/kernel/free-chat.ts:3,41` 全局注入的创始人个人年龄、履历、离职口径与求职底线），改为零个人信息的通用 Agent OS 助手契约；
   - 清除 `apps/web/src/components/ChatGptComposerMenu.tsx:328` 私人邮箱占位符、`apps/web/src/components/agent-workspace/StrategyBriefingCanvas.tsx:266` 个人求职搜索串、`apps/web/src/components/ImportSourceReview.tsx:79,119` 真实毕业院校与项目名、`apps/web/src/components/ResumeWritingCopilot.tsx:27,214` 个人调试句式；
   - 删除 `apps/web/src/lib/resume-agent-context.ts:158-213` 中针对创始人个人简历拼写（`Position: C#`、`Vocation Education`、`plc|siemens s7|上位机`）的硬编码分支，以及 `apps/web/src/lib/resume-discovery-criteria.ts:26,45-50` 仅赋予 `C#/.NET` 多技能搜索的特权逻辑。
2. **评测、脚本与测试夹具全量合成化 + Git 历史清洗（`git filter-repo`）**：
   - 删除 `apps/agent-host/scripts/career-strategy-benchmark/results/*.json`（8 文件 `21,293L`）并将该 `results/` 加入 `.gitignore`；用完全虚构的合成人物替换 `apps/agent-host/scripts/career-strategy-benchmark/fixture.ts:24,48-90,324`、`packages/core/tests/e2e-jd-resume-flow.test.mjs:5-100`、`scripts/test-jd-alignment-zhanghaidong.mjs` 及 `apps/web/tests/` 下全部 11 个含真实姓名/雇主/NDA 客户的测试文件；
   - 将 `evals/resume-quality/gold/sources.mjs:61` 的 `forbiddenPersonalTerms` 明文手机号/生日/邮箱改为加盐 SHA-256 哈希比对；
   - 批量清洗 `.agent-memory/*`、`31` 个 `scripts/*`、`38` 份 `docs/reports/*.md` 与 `docs/planning/*.json` 中的 **450+ 处** `/Users/<user>/...` 路径及 **142 处** 断链，并在 `.githooks/pre-commit` 与 CI 中启用 PII / 绝对路径阻断扫描。

### P0-C · 多租户（`ownerId + sessionEpoch`）串号、网关伪造与物理硬件锁修复（对应 `G-05`–`G-07`, `G-15`, `G-17`）
1. **封堵 Web 网关身份伪造与内网 SSRF**：
   - 在 `apps/web/server/runtime-gateway.ts:608-618` 中对 `/api/v1/agent/*` 强制传入 `ownerOverride = session.principal.id`（绝不透传客户端 `req.headers["x-betterme-owner"]` `L184`）；
   - 在 `apps/web/server/runtime-gateway.ts:562-569` 与 `apps/web/server/network-proxy.ts:358-375,509` 的 `POST /api/network/test` 上强制校验管理员权限并接入私网/回环地址黑名单。
2. **修复 `job-service` V8 升级崩溃与多租户漏网表**：
   - 调整 `apps/job-service/src/repository.ts:356-379` 与 `repository-schema.ts:250-252` 执行顺序：必须先完成 `ALTER TABLE ... ADD COLUMN owner_id` 再创建 `(owner_id, revision)` 索引，并在 `apps/job-service/tests/remediation-data-plane.test.ts:175-203` 中新增真实 pre-A1 V7 架构升级回归测试；
   - `apps/job-service/src/http.ts:443-450` 改为仅在持有有效网签名令牌时采信服务端注入的 `ownerId`；补齐 20+ 处 `receipt()/saveReceipt()` 的 `explicitOwnerId`；将 `background-enrichment-worker.ts:35` 改为按活跃租户队列轮询；为 `apps/web/server/nearby-companies.ts:712-788` 补齐 `owner_id` 作用域。
3. **新增宿主物理硬件排他租约（`HostHardwareLeaseManager`）与租户目录收口**：
   - 将 `apps/agent-host/src/antigravity/service.ts:138-163,196-199` 的账号配置迁入 `owners/<principal.id>/antigravity/`；
   - 对 `cua-driver/service.ts`、`device-mirror/index.ts:717` 与 `phone-use` 实施进程级物理设备排他租约，登出/切号或前端抽屉卸载（修复 `PhoneUseCollectorDrawer.tsx:260-269,291-314`）立即触发后端 `abort()`，并在 `IPhoneMirrorWindow.tsx:635-696` `teardownAll` 中确保调用 `showNativeMirrorWindow()` 恢复系统镜像窗口。
4. **统一浏览器 `ScopedStorage(ownerId)` 与会话重绑**：
   - 为 `packages/storage/src/document-history.ts:187,350`、`browse-idb-cache.ts:62-80,293`、`local-privacy-guard.ts:8,22`、`DesktopShell.tsx:99-100`、`DesktopWindow.tsx:31`、`DesktopWidgetLayer.tsx:41`、`ClaimKindSelector.tsx:39-56`、`ats-english-preset.ts:17-41` 全部强制冠以 `ownerId` 作用域；
   - 修复 `SandboxCodingLab.tsx:67-71`、`GrowthJourneyWorkspace.tsx:41-45`、`use-atlas-commute-housing.ts:112-114`、`star-hud-bridge.ts:34-43` 的动态租约重订阅（确保 `A→B→C` 连续切号 100% 清空并重水合），在退登时调用 `clearWindowTextureCache()`（`captureWindowTexture.ts:138-140`）；
   - 修复 `IdentityGate.tsx:96`（仅当 `result.principal.id !== user.id` 时刷新页面，兑现同用户锁屏保留草稿承诺）与 `ModelPickerPopover.tsx:405,1454-1545,2030`（切厂商标签清空 `apiKeyDraft`，副槽位独立判断 `activeAcpProfile.authenticated`）。

### P0-D · 桌面特权逃逸、子进程沙箱、提示词注入与 XSS 加固（对应 `G-12`, `G-14`, `G-22`–`G-24`）
1. **Electron 桌面安全基线与预编译签名 Swift Helper**：
   - 开启 Electron 渲染进程沙箱（移除 `apps/desktop/src/runtime/server.ts:143` 的 `sandboxMode: "disabled"`）；将 `apps/desktop/src/main/hud-window.ts:134,317,338` 从内联 `data:text/html` 迁为独立受限本地协议页面并配备极小只读 `hud-preload.cjs`；将 `agent-host-manager.ts:28` 静态 `"better-me-agent-token"` 改为每次启动随机生成 `crypto.randomBytes(32)` 会话密钥；
   - 废除 `apps/desktop/src/main/iphone-mirror-bridge.ts:675` 运行期调用 `/usr/bin/swiftc`，改为构建期预编译 + 代码签名并统一返回固定 `canonicalBin` 路径（彻底根治 macOS TCC 权限随哈希失效），同时删除 `iphone-mirror-helper.swift:3859-3990` 中的任意文件读写指令。
2. **子进程环境净化与文件系统最小挂载**：
   - 将 `apps/agent-host/src/runs/run-manager.ts:160` 与 `cua-driver/service.ts:402-404` 改为最小环境变量白名单（`PATH`, `LANG`, `HOME=<isolated>`，严禁透传 `AGENT_HOST_TOKEN` 与宿主密钥）；将 `runs/sandbox.ts:98` 的 `--ro-bind / /` 收紧为仅挂载 `/usr`, `/lib*`, `/bin`, `/etc/ssl` 与显式授权工作目录。
3. **封堵提示词注入回退、虚假背调与 URL/SVG XSS**：
   - 修复 `packages/opportunities/src/company-backcheck.ts:156`（净化为空时返回空串而非回退 `|| item.summary`）、`L170-172`（无证据返回 `"unknown"` 而非正面合规）、`L236`（修正公积金重复乘 2）；修复 `apps/web/server/company-intelligence.ts:268,273`（未知外方合资国别标 `"UNKNOWN"`，严禁硬填 `"US"`）；修复 `apps/web/src/components/atlas/company-intelligence-catalog.ts:499-531`（先匹配省/市前缀锚点再解析区路，彻底消灭「广州市越秀区北京路 → 北京市越秀区」嵌合体 Bug，且企业性质分类只读企业名不拼 JD 客户描述）；
   - 在 `packages/core/src/project/markdown-export.ts:33` 拦截 `data:image/svg+xml`；统一在 `@agent-os/contracts` 提供 `HttpUrlSchema`（仅限 `http:`/`https:`），替换全仓裸 `z.string().url()` 及 `AutopilotNodeInspector.tsx:168-171`、`CareerAnalysisPanel.tsx:141` 外链渲染；为 `SandboxedAppHost.tsx:155-170` 增加 HUD 改写人工确认并在 `CareerPractice.tsx:42-47` 导入外部 JSON 时重置 `consent`。
   - 修复 `packages/source-adapters/src/transport.ts:462,470-508,647-653`（重试 IP 共享请求预算与限流器、DoH 单飞解耦调用方 `AbortSignal`）及 `packages/opportunities/src/tools.ts:265-275,286,351`（输出强校验与 LRU 回执缓存防永久 DoS）。

### P0-E · 官方 Ollama 兼容、静默丢数据修复与全仓 CI 门禁合龙（对应 `G-10`, `G-18`, `G-21`, `G-30`, `G-31`）
1. **统一官方 Ollama 传输层**：移除 `apps/agent-host/src/privacy/local-ollama.ts:29-30` 与 `apps/agent-host/src/sandbox/coding-engine.ts:186,220,296` 的私有 `0.40.15+` 版本锁与 `:local` 后缀限制，支持官方 `0.5.x+` 版本并通过模型 `sha256 digest` + `/api/ps` `num_ctx >= 32768` 探针确保推理质量；修复 `sources/egress-policy.ts:226-228` 对 Windows 本地回环推理的误杀。
2. **抢救四处用户数据静默丢失与计费漏记**：
   - 修复 `apps/web/src/lib/resume-agent-context.ts:809-811`（保留各视图 `isolatedFactBase`）并在 `VersionHistoryPanel.tsx:99-100` 接入 `resolveResumeFactBase`；
   - 修复 `apps/web/src/components/FactEditor.tsx:935,952`（保留用户原选币种，严禁硬覆写 `"CNY"`）；
   - 修复 `packages/storage/src/document-history.ts:643-648,669-671`（`localStorage` 解析异常或 `NaN` 时自动回退完好的 IndexedDB 快照）及 `use-resume-document-controller.ts:45-68,433-512`（补齐 9 个同步字段并在替换文档时清空 `docUndo`）；
   - 修复 `apps/agent-host/src/evals/runner.ts:201-204,240`，将 LLM Judge Token 与美元成本如实计入评测总账。
3. **开启 100% 无盲区 Typecheck / Lint / Test 门禁**：
   - 新增覆盖全部 `733` 个测试文件与 `32` 个宿主脚本（`166,056` 行）的 `tsconfig.test.json` 纳入 `pnpm typecheck`；
   - 将 `packages/agent-contracts/src`、`apps/desktop/src`、`apps/web/server/*`（61 文件）及 `tests/*` 全量纳入 ESLint，并将 `no-explicit-any` 设为 `"warn"`（新包 `"error"`）；
   - 将 `scripts/run-unit-tests.mjs:16-17` 升级为递归 glob（`**/*.test.{ts,tsx}`），移除 `apps/web/tests/atlas-legacy-fetch.ts:1-13` 对生产 `/api/v1/atlas/browse` 的 `404` 桩屏蔽，补齐 `remote-sources-e2e.test.ts:545-547` 的 `rm(publicRepo.bareDir)` 真正离线断言，并修复 `scripts/perf-bench/run-perf-gate.mjs:94`（`gte` 方向判断）与 `static-perf-guard.mjs:53-140`（正则字面量词法识别）。

---

## 3. Phase 1A（第 3–4 周）：死代码、退役世代与重复建设面大裁撤清单（>45,000 行净减负）

经跨分片 `rg` 引用核验，以下死代码、一次性历史遗留与 `100%` 重复快照可安全裁撤或归并，预计直接削减 **逾 `45,000` 行**仓库噪声：

| 处置动作 | 精确目标路径（含实测行数） | 验证状态与依据 | 预计净减行数 |
| :--- | :--- | :--- | ---: |
| **直接删除** | `apps/agent-host/scripts/career-strategy-benchmark/results/*.json`（8 文件，`21,293L`） | `UNUSED` 且含三倍重复会话与未脱敏个人信息（台账 `02`） | `-21,293` |
| **直接删除 / 归档清理** | 根 `scripts/` 下 `51 / 79` 个一次性废弃/无引用脚本（共 `8,165L`，含自标注废弃的 `scripts/seed-and-geocode-offices.ts` `1,373L`、无确认守卫破坏空间索引的 `scripts/cleanup-foreign-location-decisions.mjs` `54L`、含硬编码凭据的 `scripts/generate-aesthetic-showcase.py` `640L`） | `44 UNUSED + 7 ONE_OFF_LEGACY`（台账 `03` 逐一 `rg` 验证零引用） | `-8,165` |
| **外迁为独立可选仓** | `packages/siwc-local/*` + `packages/siwc-react/*`（40 文件，含两份字节级重复的 `3,174L × 2` `THIRD_PARTY_NOTICES.md`，共 `9,250L`） | OpenAI Noncommercial License v1.0 传染阻断（台账 `01`） | `-9,250` |
| **直接删除** | `packages/opportunities/src/agent/*`（5 文件：`audit-helpers.ts`, `index.ts`, `job-audit-workflow.ts`, `langchain-tool.ts`, `state-graph.ts`，共 `1,125L`） | `TEST_ONLY`，零生产调用且靠 `any` 掩盖 5 处坏契约（台账 `01`） | `-1,125` |
| **直接删除** | `apps/agent-host/src/graphs/{career,jd-match}/*`（7 文件 `596L`）+ `apps/agent-host/src/chat/chat-service.ts`（`340L`）+ `apps/agent-host/scripts/verify-casdoor-live.ts`（`89L`）+ 7 个孤儿 `apps/agent-host/tests/*-browser-host.ts` / `native-installed.acceptance.ts` | HTTP 早已返回 `410` 退役的第一代 LangGraph/旧聊天遗留，可顺带移除 `@langchain/langgraph` 重依赖（台账 `02`） | `-1,320` |
| **直接删除** | `apps/desktop` 内 `21` 个 `ONE_OFF_LEGACY` 历史脚本与冗余壳文件（共 `2,033L`） | 台账 `03` 逐文件核验已退出主构建链 | `-2,033` |
| **直接删除** | 前端零引用组件/原型/工具：`apps/web/src/components/atlas/PlatformAuthHub.tsx`（`465L`）+ `platform-auth-hub.css`（`923L`）、`ThreePrototype.tsx`（`214L`）+ `three-geometry.ts`（`85L`）+ `three-markers.ts`（`64L`）、`WorkspaceTaskSummary.tsx`（`12L`）、`apps/web/src/lib/cn.ts`（`6L`）、`writing-grounding.ts`（`1L`）、`live-platform-auto-import.ts:52-189`（`138L` 死函数） | 台账 `04`/`06` 经 `rg` 确认为 `UNUSED` | `-1,908` |
| **收敛删除** | `apps/web/tests/ui-lab/*` 中 `32+` 个无 CI 入口、端口互相冲突的一次性历史调试页及孤儿 `apps/web/tests/social-login-preview.ts` | 台账 `04`/`05`/`06` 核验无自动化运行入口，收敛为统一冒烟夹具工厂 | `~-2,200` |
| **直接删除** | `Agent.md`（`41L` 陈旧截断副本）、`.agent-memory/archive/decisionLog-history-20261107.md`（`1,184L` 100% 重复归档）、`docs/research/fixtures/agent-permission-probe.ts`（`4L` 错置垫片） | 台账 `07` SHA/标题逐条比对确认 100% 冗余 | `-1,229` |
| **合并去重** | 1. 废除 `JdMatchDrawer.tsx`（`1,935L`）旧执行流，与 `JdMatchModal.tsx`（`1,288L`）合并为共享同一内核 Hook 的 `<JdMatchView variant="modal \| drawer" />`；<br>2. 收敛 5 套重叠求职工作台外壳与 `autopilot-studio.css` 中 `>1,400L` 死样式 + 10 份 CSS 中 `>850L` 重复 `.bm-*` 类；<br>3. 将 4 套模型选择器统一收口至 `ModelPickerPopover`。 | 消除跨纪元 UI/CSS 叠床架屋（台账 `04`/`05`/`06`） | `~-4,500` |

---

## 4. Phase 1B（第 4–5 周）：通用 Desktop Agent OS 微内核与垂直插件解耦架构

为彻底终结 `@better-me/core → apps/web`、`apps/agent-host → apps/web`、`apps/web → ../../job-service/src/*` 等 **30+ 处分层穿刺**，并让外部开源开发者能在**不接触任何求职/简历代码**的前提下基于本底座开发编程、科研、财务或个人知识插件，Monorepo 重组为**「五层严格单向依赖拓扑」**：

```text
better-me-agent-os/
├── LICENSE                              # Apache-2.0 (新增)
├── NOTICE                               # 第三方开源组件与 CC-BY-SA 数据集署名总表 (新增)
├── CONTRIBUTING.md / SECURITY.md        # 社区贡献与漏洞披露规范 (新增)
├── packages/                            # 【Layer 1: 100% 领域无关的 Agent OS 核心包 (@agent-os/*)】
│   ├── os-contracts/                    # 纯通用协议：Principal, Lease, TaskEnvelope, Plan, Capability, MCP, A2A, HttpUrlSchema
│   ├── os-storage/                      # 强制带 ownerId 作用域的 ScopedIDB / ScopedLocalStorage / JCS(RFC 8785) 哈希历史链
│   ├── os-kernel/                       # 从 agent-host 提纯：AgentTaskKernel, TaskKindPluginRegistry, AccountBudget, TaskContextCompiler
│   ├── os-sandbox/                      # QuickJS WASM 纯函数沙箱、MCP Manifest SHA-256 锁定、CaMeL 污点标签策略网关
│   └── os-actuation/                    # HostHardwareLeaseManager、桌面 AX+SoM 融合 CUA 协议、移动端通用 FSM 导航底座
├── plugins/                             # 【Layer 2: 官方可插拔垂直业务插件 (@better-me/plugin-*)】
│   ├── career-core/                     # 原 packages/core (语言与地域中立化：Locale 至少一语必填、多币种、FactBase & Grounding)
│   ├── career-opportunities/            # 原 packages/opportunities + source-adapters + 共享地理/企业目录 (彻底消除跨 app 私引!)
│   └── career-growth/                   # Mastery Path、动态题库插件协议、模拟面试原句 -> 反事实练习连接器
├── apps/                                # 【Layer 3: 宿主守护进程与桌面壳应用】
│   ├── agent-host/                      # (:5179) 薄守护进程：装配 @agent-os/os-kernel + 多账号 Pareto 路由中枢 + 已启用 plugins/*
│   ├── job-service/                     # (:5178) 空间岗位索引守护进程 (仅依赖 plugins/career-opportunities 与 os-contracts)
│   ├── web/                             # (:5173) React 19 前端：
│   │   └── src/
│   │       ├── os-shell/                # Sequoia 桌面壳、窗口管理器、灵动岛、ModelPicker、MCP 控制台、隐私防火墙、时间旅行回放、白板
│   │       ├── design-system/           # CSS @layer tokens, primitives, bm-primitives (唯一基础样式源)
│   │       └── plugins/career/          # 简历工坊、3D Job Atlas、统一 ProposalReviewDeck (仅通过 DesktopAppManifest 注册进 os-shell)
│   └── desktop/                         # Electron 壳 + 构建期预编译签名的原生 Swift Helper (启用 sandboxMode: true)
├── extensions/                          # 【Layer 4: 默认不打包进核心镜像的可选扩展槽】
│   ├── desktop-pet/                     # 100% 原创 IP 的懒加载桌面萌宠扩展
│   └── templates-community/             # 按许可证隔离的可选简历模板加载器
├── evals/                               # 脱敏合成基准 + Rogan–Gladen 校准集 + Dual-Control E2E 轨迹套件
└── docs/
    ├── adr/                             # 按编号单调递增的正式 ADR (含补齐纪元 IV 四大 OS 子系统 ADR-0040..0043)
    ├── architecture/                    # 持续维护的系统拓扑与插件开发指南
    └── archive/                         # 历史阶段报告冷归档 (脱离 Agent 每次会话必读上下文)
```

### 核心解耦契约改造要点（消除单一用户/中文/上海硬编码）
1. **开放式插件注册表取代闭合联合类型**：
   - 将 `packages/agent-contracts/src/agent-task.ts:193-224` 的 13 种闭合求职任务 `z.union` 替换为 `TaskKindDescriptor<TInput, TOutput>` 动态注册机制；
   - 将 `DesktopDock.tsx:16` 等 7 处复制粘贴的 `DesktopPage` 闭合枚举替换为声明式 `DesktopAppManifest`（声明窗口图标、快捷键、权限 Scope、懒加载入口与沙箱微应用数据投影器）；
   - 将被埋没在 `CareerTrustPanel.{mcp,privacy}.tsx`、`CareerReplayFeedbackPanel.tsx` 与 `CareerArchitectureLab.tsx` 中的四大通用能力直接提升为 `apps/web/src/os-shell/` 一级系统应用。
2. **全球语言、币种与时区中立化（Global-First Neutrality）**：
   - `packages/core/src/schema/locale.ts:4-11` 改为 `LocalizedText` 至少包含用户主语言（`zh` 或 `en` 任一非空即可，不再强制 `zh` 必填）；
   - `packages/agent-contracts/src/social-login.ts:33-38` 改为动态渲染服务端实际启用的 OIDC Provider 列表；
   - 废除 `opportunities.ts:177-217` 强制拼接 `+08:00`、`presentation.json:3` 写死 `"Asia/Shanghai"`、`commute-housing.ts:1197` 海外城市回退上海贝壳租房、`company-intelligence.ts` 7 处回退 `"上海市"` 及 `atlas-filter-presets.ts:6` 写死 `Intl.DisplayNames(["zh"])`，统一读取 `Intl.DateTimeFormat().resolvedOptions().timeZone` 与当前 UI `locale`。

---

## 5. Phase 2A（第 6–7 周）：全仓 `256` 个 `>=600L` 巨石文件分级拆解主计划

全仓 `256` 个 `>=600L` 文件按性质分为四类治理轨道：**① 生产代码巨石 `126` 个（强制拆至单文件 `<500L`）**、**② 样式巨石 `43` 个（借 `@layer` 拆至 `<450L`）**、**③ 脚本/评测与测试巨石 `54` 个（删除废弃脚本 + 按子域拆分测试）**、**④ 静态数据/HTML/文档巨石 `33` 个（去重压缩或迁出源码树）**。下表列出 **Top 25 核心巨石（`1,300L`–`13,700L`）** 的精确拆解落点（其余 `600L–1,299L` 文件均已在分片台账 `01`–`07` 给出逐行切分表）：

| 排名 | 巨石文件路径 | 实测行数 | 目标拆解子模块与职责切分（每子文件控制在 `200L–480L`） |
| ---: | :--- | ---: | :--- |
| 1 | `docs/planning/personal-growth-os-architecture/overview.html` | `13,700` | 迁出 `docs/planning/` 至独立演示站点构建目录 `docs/site-demos/growth-os/`，拆分为 HTML 骨架 + 外部 CSS + 图表数据 JSON |
| 2 | `apps/web/src/components/desktop/desktop.css` | `7,397` | 按 `@layer shell` 拆为 `desktop-tokens.css`、`window-frame.css`、`dock-stage.css`、`menubar-control-center.css`、`launchpad.css`、`system-settings.css`，清除 `551` 处 `!important` 与 4 次重复 `.os-window` 定义 |
| 3 | `apps/desktop/src/native/iphone-mirror-helper.swift` | `4,239` | 拆为 Swift Package 多文件：`MirrorWindowTracker.swift`、`VisionOcrEngine.swift`、`OpenCvTemplateMatcher.swift`、`CgEventInjector.swift`、`JsonRpcDaemon.swift`（移除主线程 98s 阻塞与任意文件读写） |
| 4 | `apps/web/src/components/opportunities.css` | `4,202` | 迁入 `plugins/career/opportunities/styles/`，拆为 `kanban-board.css`、`card-3d.css`、`jd-match-view.css`、`event-timeline.css`，消除双类名叠加与自相矛盾 `:disabled` 规则 |
| 5 | `apps/web/src/components/atlas/prototypes/MapLibrePrototype.tsx` | `3,864` | 拆为 `useMapLibreInstance.ts`、`basemap-style-builder.ts`、`atlas-layer-sync.ts`、`map-camera-controller.ts`、`MapTooltipOverlay.tsx`（移除模块导入期 Worker 预热） |
| 6 | `apps/web/src/components/AtlasWorkspace.tsx` | `3,792` | 拆为 `useAtlasDeferredQueue.ts`（修复 `deferred-resume-0` 键覆盖）、`useAtlasSelectionState.ts`、`useAtlasHarvestController.ts`、`AtlasHeaderToolbar.tsx`、`AtlasMainStage.tsx` |
| 7 | `apps/agent-host/src/phone-use/navigator.ts` | `3,176` | 按 `R-07` 拆为 4 个 `<600L` 模块：`screen-classifier.ts`、`ios-spotlight-launcher.ts` + `home-grid-locator.ts`、`fsm-runner.ts`（带动作后视觉反射）、`policies/read-only-recruitment.ts` |
| 8 | `apps/web/src/components/AgentWorkspace.tsx` | `3,081` | 提炼通用对话流至 `os-shell/chat/`，求职顾问拆为 `CareerAdvisorSession.tsx`、`ProposalReviewDeck.tsx`（五工作台共享）、`JdContextBar.tsx`、`useAdvisorTaskStream.ts` |
| 9 | `apps/web/src/design-system/primitives.css` | `2,998` | 按组件原语拆为 `buttons.css`、`inputs-forms.css`、`dialogs-popovers.css`、`badges-cards.css`、`surfaces.css`，并统一收编散落 10 处的 `.bm-*` 原语 |
| 10 | `apps/web/src/components/desktop/IPhoneMirrorWindow.tsx` | `2,907` | 拆为 `useMirrorStreamSession.ts`（含 `showNativeMirrorWindow` 兜底恢复）、`MirrorCanvasViewport.tsx`、`MirrorTouchDispatcher.ts`、`MirrorDeviceToolbar.tsx` |
| 11 | `apps/web/src/components/desktop/dynamic-island.css` | `2,808` | 拆为 `island-pill.css`、`island-expanded-bento.css`、`island-usage-charts.css`（清理 ~200L 死样式） |
| 12 | `apps/web/src/components/autopilot-studio.css` | `2,547` | 先删 `>1,400L`（~55%）未引用死样式与三处重复窄屏网格，余下 ~1,100L 拆为 `pipeline-ring.css`、`node-inspector.css`、`cyber-card-3d.css` |
| 13 | `apps/web/src/components/atlas/prototypes/building-3d-scene.ts` | `2,385` | 拆为 `webgl2-context-lifecycle.ts`（修复 Context Restore 失效句柄与 FBO 状态缓存）、`extrusion-mesh-builder.ts`、`shadow-pass-renderer.ts`、`tile-chunk-cache.ts` |
| 14 | `apps/web/src/components/desktop/DesktopShell.tsx` | `2,329` | 拆为 `useWindowManager.ts`、`useDesktopPluginRegistry.ts`（`DesktopAppManifest` 驱动）、`StageManagerLayout.tsx`、`DesktopWorkspaceHost.tsx` |
| 15 | `apps/web/src/components/desktop/DesktopWidgetLayer.tsx` | `2,311` | 拆为 `WidgetGridEngine.tsx` + 独立懒加载小组件 `WeatherWidget.tsx`（改为显式授权才联网）、`QuotaBentoWidget.tsx`、`ClockFocusWidget.tsx` |
| 16 | `apps/web/src/components/AutopilotStudioWorkspace.tsx` | `2,246` | 统一节点状态投影器（解决 `autopilot-pipeline-mappers.ts` 与 `autopilot-stage-projector.ts` Node `#16`/`#19` 冲突），拆为 `AutopilotCanvas.tsx`、`useAutopilotKernelRun.ts`、`AutopilotDock.tsx` |
| 17 | `apps/job-service/src/repository.ts` | `2,193` | 拆为 `migrations/`（修复 V8）、`job-snapshot-repo.ts`、`owner-decision-repo.ts`、`spatial-fts-index.ts`（删除零调用的 `candidateIds()` `L1999-2019`）、`receipt-repo.ts` |
| 18 | `apps/web/src/components/atlas/atlas-spatial-craft.css` | `2,177` | 与五层 Atlas CSS 合并重构为 `@layer plugin.atlas` 下的 `atlas-layout.css`、`atlas-cards.css`、`atlas-controls.css`、`atlas-map-overlays.css` |
| 19 | `apps/web/src/components/composer/ModelPickerPopover.tsx` | `2,137` | 拆为 `ProviderRail.tsx`（修复 `apiKeyDraft` 跨槽泄漏）、`AntigravitySlotPanel.tsx`（修复副槽登录按钮不可达）、`ApiKeyConnectionForm.tsx`、`ModelCatalogList.tsx` |
| 20 | `apps/web/src/components/FactEditor.tsx` | `1,992` | 拆为 `ProfileSectionEditor.tsx`（修复 `CNY` 硬覆写）、`ExperienceCardList.tsx`（修复 `textStyles` 穿透破坏 `memo`）、`SkillGroupEditor.tsx`、`useScopedImagePaste.ts` |
| 21 | `apps/web/src/components/ChatGptComposerMenu.tsx` | `1,990` | 剥离专有 SIWC UI 后收敛通用 OAuth 槽位状态机 `useSingleFlightOAuthPoll.ts`（修复 `L677-712` 重叠轮询竞态）与紧凑状态徽章组件 |
| 22 | `apps/web/src/components/desktop/DynamicIsland.tsx` | `1,987` | 拆为 `IslandCollapsedCapsule.tsx`、`IslandOverviewBento.tsx`（接通 `overviewNav` 三标签切换与 `30d/all` 时间窗统计）、`IslandLiveTaskTicker.tsx` |
| 23 | `apps/web/src/App.tsx` | `1,962` | 瘦身为 `<350L` 的顶层路由与 `IdentityGate` + `OsShellProvider` 装配入口，将简历文档状态、全局弹窗与双挂载的 `GrowthJourneyWorkspace` 下沉至各自插件控制器 |
| 24 | `apps/web/src/components/AgentCompanion.tsx` | `1,960` | 拆为通用 `OsCopilotDrawer.tsx`、`useCopilotEventSubscription.ts`（用 SSE 游标替代无条件 30s/1.8s 轮询）、`FieldContextProposalAdapter.ts` |
| 25 | `apps/agent-host/src/kernel/service.ts` | `1,376` | 按 `R-03` 提纯为 `<450L` 的 `AgentTaskKernel`（锁、根账本、生命周期、事件游标），13 个求职任务工厂全部外迁至 `plugins/career-*/tasks/`，`server.ts`（`1,301L`）按子路由拆分为模块化 Fastify/HTTP Router |

*(注：`evals/resume-quality/gold/v1/{mappings,cases}/*.json` 共 10 个超大 JSON `26,681L` 通过提取共享 `sourceCorpus` 引用字典可无损压缩 45%+ 体积；`.agent-memory/decisionLog.md` `1,856L` 拆分为 `docs/adr/` 独立编号文件。)*

---

## 6. Phase 2B（第 7–8 周）：前端渲染、WebGL 显存、CSS 级联与 SQLite 性能专项升级

### 6.1 WebGL2 / GPU 显存与上下文生命周期治理
1. **终结 Genie 缩放 WebGL2 上下文耗尽（`GenieMinimizeOverlay.tsx:249-262,402-412,1086`）**：模块级缓存单次 `canRunGenieCanvas()` 探测结果并立即释放探测上下文；持久化单一共享 `<canvas>` 实例避免每次窗口收放重编译着色器，销毁时显式调用 `WEBGL_lose_context.loseContext()`；将 `captureWindowTexture.ts:24-26` 纹理上限降至 `2 × 1024×1024`（`96MB → 8MB`）并在动画结束 `3s` 后惰性释放；复用 `genieMeshMath.ts:525-554` 顶点 `Float32Array` 消除每帧 ~7,200 个堆对象分配。
2. **修复 3D 建筑与 Cesium 地球 GPU 泄漏（`building-3d-scene.ts:1635,1848`、`cesium-runtime.ts:252,373`、`CesiumAtlas.tsx:56`、`LoginGlobe.tsx:6-12,621`）**：在 `webglcontextrestored` 时重置 `programsReady = false` 与 `chunkUploaded = false`；缓存当前绑定 FBO 替代每帧同步阻塞 GPU 管线的 `gl.getParameter(FRAMEBUFFER_BINDING)`；在 Cesium 移除折线前显式销毁旧 `Material` 或复用静态颜色材质；为 `CesiumAtlas.tsx:56` 细化依赖数组避免父级 60s 时钟引发全量重绘；为 `LoginGlobe.tsx` 补齐 `loseContext()` 与 `reduceMotion` 暂停。

### 6.2 消灭后台幽灵轮询、重复重排与虚拟滚动失步
1. **挂起隐藏工作台轮询与视频解码**：为 `KeepAliveSlot` 注入 `isActive` Context——失活时立即暂停 `LearningPathWorkspace.tsx:379-408`（且解析完成后停止 `3000ms` 定时器）、`LearningTranslationPanel.tsx:251-262`、`BackgroundJobWatch.tsx:95-134` 与 `AgentCompanion.tsx:589-593` 轮询；关闭系统设置时卸载 `DesktopWallpaperSettings.tsx:488-496` 的第二路隐藏 4K/8K `<video>` 解码器；修复 `use-background-enrichment.ts:135-136,169` 对 `Number.isFinite(parsed)` 的守卫，根除 `NaN → setTimeout(0)` CPU 100% 死循环。
2. **修复 PDF 重复下载、9 次同步重排与全局 DOM 监听**：在 `LearningOriginalPage.tsx:70-156` 按 `(materialId, sha256)` 缓存 `PDFDocumentProxy` 并按 `devicePixelRatio` 高清渲染；将 `ResumeLayoutQuickControls.tsx:184-216` 的 `fitToPages` 改为离屏测量二分求参后**仅提交 1 次** `onViewChange`（消除 9 次全树重绘与 IDB 写放大）；用编辑器局部事件回调替代 `resume-writing-observer.ts:257-262` 绑在 `.agent-layout`/`document.body` 上的 `subtree: true` `MutationObserver`；对齐 `OpportunityWorkspace.tsx:107` 与 `OpportunityCard3D.tsx:198` 的 `.opportunity-3d-card` 类名修复虚拟滚动行高测量；以 `requestAnimationFrame` 批处理节流 `AgentExecutionVisualizer.tsx:148-156` 高频 SSE 状态更新。

### 6.3 CSS `@layer` 级联秩序重建与按需分包
1. **引入全仓统一级联层声明**：`@layer reset, tokens, primitives, shell, plugin, overrides;`，彻底根除 `desktop.css`（`551` `!important`）、`atlas-spatial-craft.css`（`(0,6,0)` 选择器）、`opportunities.css`、`learning-path-workspace.css:579-597`（修复禁用按钮 `opacity: 1 !important` 反常高亮）与 `workspace-theme.css:78-225`（修复默认 `"atelier"` 主题暗色桥接失效）的特异性混战。
2. **修复懒加载 CSS 黑洞与模板双份急切打包**：将 `FactEditor` 行内气泡工具栏 `.bm-inline-bubble` 从懒加载弹窗 `skill-evidence-atlas.css:440-495` 迁回核心 `primitives`；在 `RequirementEvidencePanel.tsx` 显式自导样式；将 12 份外部简历模板 CSS（`182.5KB`）改为按 `activeResume.templateId` 动态 `import()` 单套加载，并在服务端/导出侧按选中模板单套注入。

### 6.4 SQLite WAL、存储去重与生产构建提速
1. **任务日志 SQLite WAL 化**：将 `apps/agent-host/src/kernel/task-journal-store.ts:90-108,130,200-208` 从每次 Checkpoint 双重同步 `DELETE` 日志模式 + 全量 JSON 镜像重写，升级为持久连接 `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;` 增量事件追加（JSON 镜像仅在显式导出时按需生成）。
2. **消除写放大与阻塞压缩**：删除 `apps/job-service/src/repository.ts:1999-2019` 零生产调用的 `candidateIds()` 消除 FTS5/R-tree 冗余触发；合并 `packages/storage/src/document-history.ts:320,524` 每次自动保存的双次全历史 `getAll()` 扫描并缓存内容指纹；将 `packages/source-adapters/src/geocoding.ts:68` 同步 `gunzipSync` 改为异步流解压；将 `Dockerfile:88,100` 改为多阶段 `tsc` 预编译产物镜像（移除运行时 `tsx` 与全量源码复制），并在 `docker/nginx.conf` 开启 `gzip on` 与 CSP/安全响应头。

---

## 7. Phase 3（第 9–12 周）：前沿科研赋能的 Desktop Agent OS v2 目标架构（`R-01`–`R-08`）

在代码底座干净、模块解耦完成后，全面注入 `03-FRONTIER-RESEARCH-RESERVE.md` 经一手文献验证的八大高杠杆算法与系统机制：

```mermaid
flowchart TD
    subgraph IntakeAndRetrieval["感知、版面解析与本地混合检索层 (R-01, R-02, R-07)"]
        XYCut["R-01: XY-Cut++ 通栏预掩码分栏 + DOCX HTML 表格直转<br/>(+ 可选 olmOCR 坐标锚定本地 VLM / MinerU 2.5 Sidecar)"]
        HybridVec["R-02: 单文件 SQLite FTS5 + sqlite-vec (int8 Qwen3-Embedding)<br/>Weighted RRF (k=60) 跨中英混合检索"]
        UnifiedGUI["R-07: 桌面 AX 树优先 + OpenCV/OmniParser SoM 视觉兜底<br/>+ Mobile-Agent-v2 动作后视觉反射声明式 FSM"]
    end

    subgraph MicroKernel["通用 Agent OS 治理微内核 (@agent-os/os-kernel, R-03, R-05, R-06)"]
        PluginReg["R-03: 领域无关 TaskKindPlugin 注册表<br/>+ 跨任务通用无损 TaskContextCompiler (同摘要跨轮指针折叠)"]
        McpSecurity["R-05: MCP Manifest SHA-256 锁定 + defer_loading BM25 工具懒检索<br/>+ QuickJS 沙箱内 MCP 编排 + CaMeL 外部污点标签隔离 + Loopback A2A"]
        ParetoRouter["R-06: 严守隐私授权池的 3 层 Pareto 路由器 (RouteLLM + FrugalGPT)<br/>Tier-0 本地 Ollama -> Tier-1 高速主力 -> Tier-2 旗舰推理级联"]
    end

    subgraph GroundingAndEvolution["原子级事实核查与离线自进化评测层 (R-04, R-08)"]
        ClaimVerify["R-04: Tier-0 毫秒级多重集数字守卫 + Claimify 去语境原子命题拆解<br/>+ FullCite UTF-16 行内区间锚点 & Cited-vs-Alternate 错引核查"]
        EvalHarness["R-08: tau^2-Bench 双控中途撤权 pass^k 评测 + Rogan-Gladen 裁判无偏校准<br/>+ 离线只读轨迹树 Meta-Harness / Harness^2 / GEPA 帕累托能力进化"]
    end

    IntakeAndRetrieval --> MicroKernel --> GroundingAndEvolution
```

### 八大前沿科研升级工程落地路线表

| 编号 | 排期 | 核心技术机制与学术源点 | 精确改造落点模块 | 量化预期收益与安全边界 |
| :--- | :---: | :--- | :--- | :--- |
| **R-01** | 第 9 周 | **XY-Cut++ 通栏预掩码分栏 + Word `<table>` 无损提取 + `olmOCR` 坐标锚定三级导入**（`arXiv:2504.10258`, `arXiv:2502.18443`, `arXiv:2509.22186`） | `apps/web/src/lib/pdf-text.ts:70-101`、`apps/web/src/lib/file-parsers.ts:350,394-428`、`plugins/career-core/src/ai/resume-parser.ts:359-401` | **0 KB** 新增前端包体积即根治 70%+「顶通栏+双栏」简历左右串行与 Word 表格压平；逐页字符密度精准识别混合扫描件。 |
| **R-02** | 第 9 周 | **加权倒数秩融合（Weighted RRF, `k=60`）+ 租户独立 `FTS5 + sqlite-vec` 混合检索库**（SIGIR 2009 RRF, `sqlite-vec`, *Qwen3-Embedding* `arXiv:2506.05176`） | `packages/os-kernel/src/evidence-retrieval.ts`（原 `apps/agent-host/src/kernel/evidence-retrieval.ts:243`）、`apps/job-service/src/repository-schema.ts` | 立即消除无界 BM25 淹没 `[0,1]` 余弦的数学缺陷；单 `.sqlite` 文件内实现中英跨语种概念召回（无本地向量模型时无缝降级 `FTS5 + trigram RRF`）。 |
| **R-03** | 第 9–10 周 | **领域无关 `TaskKindPlugin` 内核注册表 + 跨轮重复读取指针折叠 `TaskContextCompiler`**（Anthropic *Context Engineering* 2025） | `packages/os-kernel/src/{service,task-context-compiler}.ts`（原 `kernel/service.ts:109-123` 与 `project-context-compiler.ts:42-120`） | 零幻觉（绝不以 LLM 摘要篡改事实原文）削减多轮代码库/长文档探索 **30%–55%** 输入 Token，实现 OS 内核零求职硬编码。 |
| **R-04** | 第 10 周 | **去语境原子命题拆解（*Claimify*）+ 行内 UTF-16 证据区间锚定（*FullCite*）+ 双范围错引判定**（`arXiv:2502.10855`, `arXiv:2606.07130`, *FACTS* `arXiv:2501.03200`, *MiniCheck* `arXiv:2404.10774`） | `plugins/career-core/src/ai/grounding.ts`、`packages/os-kernel/src/verification/semantic-verifier.ts`、提拔 `evals/resume-quality/judge-calibration-v2.mjs:115-131` | 保留 `<1ms` Tier-0 数字守卫（并修正「翻两倍」中文倍数语义与 NFKC 归一化），封堵改写后职责越界夸大与经历张冠李戴盲区。 |
| **R-05** | 第 10–11 周 | **MCP Manifest SHA-256 锁定 + `defer_loading` BM25 工具懒加载 + QuickJS 沙箱内 MCP 组合 + *CaMeL* 污点追踪 + Loopback A2A**（*MCPTox* `arXiv:2508.14925`, *CaMeL* `arXiv:2503.18813`, A2A Spec） | `packages/os-sandbox/`、`apps/agent-host/src/career-mcp/{grants,local-stdio-server}.ts`、`apps/agent-host/src/sources/egress-policy.ts` | 阻断第三方 MCP 工具描述投毒与 Rug Pull；插件扩展至百级工具时削减首轮 Schema Token **~80%**；从控制流层面杜绝外部网页诱导外发私有 `FactBase`。 |
| **R-06** | 第 11 周 | **严守隐私同意边界的三层帕累托路由器 + 硬门禁触发级联（*RouteLLM* + *FrugalGPT* + *ParetoSaddler*）**（`arXiv:2406.18665`, `arXiv:2305.05176`, `arXiv:2611.02079`） | `apps/agent-host/src/routing/pareto-router.ts`（升级 `routing/service.ts:118-151`）、联动 `pricing/sqlite-store.ts` 与 `account-dispatch.ts` | 绝不将本地隐私任务静默上云；在获准池内以既有 Zod + `grounding.ts` 硬门禁作为零标注级联触发器，节省 **60%+** 旗舰订阅/API 配额。 |
| **R-07** | 第 11–12 周 | **内核纳管的桌面 `AX 树 + SoM` 混合 CUA + 移动端动作后视觉反射声明式 FSM**（*UI-TARS* `arXiv:2501.12326`, *OS-ATLAS* `arXiv:2410.23218`, *Mobile-Agent-v2* `arXiv:2406.01014`, *OmniParser* `arXiv:2408.00203`） | `packages/os-actuation/`、重构 `apps/agent-host/src/phone-use/{navigator,vision-bridge}.ts` 与 `cua-driver/service.ts:631-815` | 彻底纳管 `cua-driver` 脱离账本的野生 Gemini 循环；保持 ~708ms 零模型快路径的同时支持任意桌面/移动只读自动化插件，严守验证码/登录 `HumanGate`。 |
| **R-08** | 第 12 周 | **`pass^k` 双控轨迹基准（*$\tau^2$-Bench*）+ Rogan–Gladen 统计无偏裁判校准 + 离线 `Meta-Harness` / `GEPA` 能力包帕累托进化**（`arXiv:2506.07982`, `arXiv:2511.21140`, `arXiv:2603.28052`, `arXiv:2610.14224`, `arXiv:2507.19457`） | `apps/agent-host/src/evals/{runner,kernel-e2e,reporter}.ts`、`evals/graders/rubric-judge.ts`、`capabilities/service.ts:178-224` | 以 `pass^3` 度量安全策略零违背稳定性；消除 LLM 裁判灵敏度/特异度偏差并给出 95% 置信区间；在只读隔离离线批处理中实现 `Skill`/QuickJS 能力包自进化，永不触碰安全内核代码。 |

---

## 8. 开源发布终局验收清单（Definition of Open-Source v2.0 Launch Ready）

1. **法务与供应链门禁**：根 `LICENSE`（Apache-2.0）+ `NOTICE` 齐全；`pnpm license:check` 确认主包与 Docker 镜像 **0 个** `Noncommercial` / `AGPL` / `CC BY-NC-SA` / `UNLICENSED` 依赖或资产；第三方商业商标与卡通 IP 零残留。
2. **隐私与宿主机中立门禁**：`git log -S` 与工作树扫描确认 **0 处**真实个人姓名、私人邮箱、NDA 客户名、第三方手机号或 `/Users/<user>` 宿主机绝对路径；远端默认分支切换并同步至最新稳定主干，新机器 Linux / macOS / Windows 克隆后无需 `../BetterMe.app` 即可一条命令完成构建。
3. **多租户与桌面安全门禁**：网关强制覆写 `X-BetterMe-Owner`；pre-A1 V7 → V8 SQLite 升级测试全绿；`A → B → C` 连续三次切号跨层存储、纹理缓存与硬件租约 **0 串号**；Electron `sandboxMode: true`、HUD 最小隔离 preload 与预编译签名 Swift Helper 通过 macOS TCC 升级不断权验收。
4. **架构纯度与质量门禁**：`@agent-os/*` 核心包对 `plugins/career-*` 与 `apps/web` **0 反向导入**；全仓生产代码与样式表 **0 个** `>=600L` 新巨石；覆盖 `src + server + tests + scripts` 的 `pnpm typecheck`、`pnpm lint`、`pnpm test` 与 `pass^3` 双控核心轨迹基准 **100% 全绿**。
