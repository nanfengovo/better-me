# 00 — BetterMe 全域知识架构图谱与演化宪章（Master Knowledge Map）

- **审计基准日**：`2026-12-07`（工作分支 `agent-os`，全仓受审清单 `2,896` 个文件，覆盖 `4` 个应用、`7` 个共享包、`evals/`、`scripts/`、`templates/`、`config/`、`docker/`、`.agent-memory/` 与 `docs/`）
- **核心评估标尺**：**可开源发布的通用桌面 Agent 操作系统（Open-Source-Ready General Desktop Agent OS）**——考察内核与垂直业务解耦度、多租户（`ownerId + sessionEpoch`）隔离严密性、零隐私/本机路径泄漏、许可证纯净度与外部贡献者可复现性。
- **事实依据**：严格锚定根契约（[CONTEXT.md](../../CONTEXT.md)、[AGENTS.md](../../AGENTS.md)、[README.md](../../README.md)）、记忆库（[.agent-memory/projectbrief.md](../../.agent-memory/projectbrief.md)、[.agent-memory/decisionLog.md](../../.agent-memory/decisionLog.md)）、规划与研究库（`docs/planning/*`、`docs/research/*`）及分片逐行台账（`02-FILE-BY-FILE-LEDGER/01..07`）。

---

## 1. 产品双重身份与架构总定位

今日的 BetterMe（中文名「迈向更好」）在代码形态上已演化为一个**「双核叠加态」系统**：

1. **显性业务身份——证据锚定的个人职业与成长工作台（Career & Personal Growth Workspace）**
   - 以结构化 `FactBase` 为唯一事实源（SSOT），向多份中英文 `ResumeView` 投影排版（[README.md](../../README.md#L61-L69)、[.agent-memory/projectbrief.md](../../.agent-memory/projectbrief.md#L68-L79)）；
   - 联动三维空间岗位地图（3D Job Atlas）、四级企业办公地址核验、通勤租房测算、JD 证据对齐、训练工坊与模拟面试（[README.md](../../README.md#L80-L106)、[personal-growth-os-system-design-2026-11-12.md](../../docs/planning/personal-growth-os-system-design-2026-11-12.md#L11-L20)）。
2. **隐性底座身份——本地优先桌面 Agent 操作系统雏形（Local-First Desktop Agent OS）**
   - 拥有 macOS Sequoia 风格窗口化桌面壳层、程序坞（Dock）、全局命令面板、悬浮 HUD 与沙箱微应用宿主（[README.md](../../README.md#L71-L79)、[.agent-memory/activeContext.md](../../.agent-memory/activeContext.md#L49)）；
   - 拥有统一受治理的任务内核（`AgentTaskKernel`）、账户级派送预算（`Account Dispatch Budget`）、Casdoor OIDC 多身份映射、多平台模型账号额度中枢（ChatGPT SIWC / Claude / Gemini / Google Antigravity ACP / Ollama / Codex）、本地 MCP Server，以及跨桌面浏览器与 iPhone 真机镜像（`phone-use`）的多模态执行桥（[CONTEXT.md](../../CONTEXT.md#L17-L35)、[.agent-memory/activeContext.md](../../.agent-memory/activeContext.md#L9-L55)）。

> [!IMPORTANT]
> **核心架构张力**：BetterMe 的运行时底座已经具备通用 Desktop Agent OS 的 70% 骨架，但其类型契约（`@better-me/agent-contracts`）、宿主流转、浏览器存储键名及部分提示词/正则仍深度硬编码在「单一求职域、中文优先、甚至创作者个人履历特征」之上。将**通用 Agent OS 内核（`@agent-os/*`）**与**首个官方垂直插件（`@better-me/plugin-career`）**彻底解耦，是迈向高质量开源产品的第一主线。

---

## 2. 四纪元演化编年史（2026-10-16 → 2026-12-07）

通过交叉比对 `projectbrief.md`、`decisionLog.md`、30 份规划文档与 185 份阶段交付报告，BetterMe 在短短 8 周内经历了**四个截然不同的架构纪元**。理解这四个纪元的叠层关系，是解释仓内所有重复模块、命名漂移与未闭合回路的钥匙：

```mermaid
flowchart LR
    E1["纪元 I (10.16–10.29)<br/>非 Agent 纸面工坊与 3D 岗位地图"] --> E2["纪元 II (10.30–11.23)<br/>多租户身份、受治理任务内核与成长 OS"]
    E2 --> E3["纪元 III (11.24–11.29)<br/>外企冲刺北极星收敛与范围冻结"]
    E3 --> E4["纪元 IV (11.30–12.07)<br/>Sequoia 桌面 Agent OS、phone-use 与多号中枢"]
```

| 纪元与时间窗 | 核心战略命题 | 关键落地产物与架构里程碑 | 遗留的技术债与跨纪元断层 |
| :--- | :--- | :--- | :--- |
| **纪元 I：纸面工坊与空间岗位地图**<br>`2026-10-16` – `2026-10-29` | **「Agent 层先不急，先做好非 Agent 底座」**（[projectbrief.md](../../.agent-memory/projectbrief.md#L37-L48)、[v1-scope.md](../../docs/v1-scope.md#L7-L9)） | 1. `packages/core`：`FactBase` 与 `ResumeView` 分离、防编造 Proposal 校验、119 套简历模板 + 10 套纸面主题（[ROADMAP.md](../../docs/ROADMAP.md#L31-L35)）；<br>2. `packages/source-adapters` + `apps/job-service`：Greenhouse/Lever/SmartRecruiters/腾讯官网适配、SQLite + FTS5 + R-tree 空间索引、`{ epoch, revision }` 增量同步；<br>3. `apps/web/src/components/atlas/*`：MapLibre GL + CesiumJS 全球/国内 3D 地图与空间诚实计数口径（[map-reference-and-counting.md](../../docs/research/map-reference-and-counting.md#L42-L58)）。 | - 引入了 `CC BY-NC-SA 4.0`（`rickosborne`）、`CC BY-SA` 与 `LPPL-1.3c` 模板资产（[jsonresume-external-inventory.json](../../docs/reports/sources/jsonresume-external-inventory.json#L115-L124)）；<br>- `packages/core` 与 `apps/agent-host` 反向直接引用 `apps/web/src/components/atlas/*` 内部文件；<br>- 地图样式叠加出 5 层 CSS 特异性军备竞赛。 |
| **纪元 II：受治理 Agent 内核与六域成长 OS**<br>`2026-10-30` – `2026-11-23` | **从单机工具转向多账号受控 Agent 与终身成长飞轮**（[personal-career-os-2026-11-04.md](../../docs/planning/personal-career-os-2026-11-04.md#L11-L20)、[personal-growth-os-system-design-2026-11-12.md](../../docs/planning/personal-growth-os-system-design-2026-11-12.md#L11-L20)） | 1. Casdoor OIDC `issuer + sub → owner` 身份映射与 `privateStorage` 隔离（[social-login-2026-11-04.md](../../docs/planning/social-login-2026-11-04.md#L13-L21)）；<br>2. `AgentTaskKernel` 四原语（`createTask`/`dispatch`/`readTask`/`watch`）、账户派送日预算、上下文编译（[unified-agent-kernel-and-tool-growth-2026-11-10.md](../../docs/planning/unified-agent-kernel-and-tool-growth-2026-11-10.md#L61-L75)）；<br>3. 八步能力闭环 M0/M1/M2（QuickJS 沙箱纯转换工具生成与复用）及微应用宿主；<br>4. 训练工坊、模拟面试与 R1–R8 Gold Benchmark 评测体系（[gold-benchmark-sources-2026-11-12.md](../../docs/research/gold-benchmark-sources-2026-11-12.md#L73-L75)）。 | - `job-service` 仅 6 张表补了 `owner_id` 且 V8 迁移存在先建索引后加列崩溃缺陷（[03-services-desktop-evals-scripts.md](../../docs/architecture-audit-2026-12/02-FILE-BY-FILE-LEDGER/03-services-desktop-evals-scripts.md)）；<br>- 能力闭环停在 M2（通用工具晋级注册表 M3/M4 未建）；<br>- PDF 双语精排本地 `0/3` 验收失败、OXR 与 DeepTutor 未集成（[betterme-voice-ocr-pdf-learning-status-2026-11-17.md](../../docs/research/betterme-voice-ocr-pdf-learning-status-2026-11-17.md#L10-L12)）。 |
| **纪元 III：外企北极星收敛与范围冻结**<br>`2026-11-24` – `2026-11-29` | **「先帮本人拿到满意国内外企 offer，其余暂停」**（[north-star-2026-11-28.md](../../docs/planning/north-star-2026-11-28.md#L9-L39)） | 1. 接入 `packages/siwc-local` + `packages/siwc-react`（Sign-in with ChatGPT 本地套件，[.agent-memory/progress.md](../../.agent-memory/progress.md#L510)）；<br>2. 外企 ATS 英文一页预设、满意标准红线与外企情报标签；<br>3. 明令冻结地图打磨、新模板、国内采集深挖与治理层新抽象（[north-star-2026-11-28.md](../../docs/planning/north-star-2026-11-28.md#L38)）。 | - **许可证重大回退**：此前 `2026-11-01` 因非商用限制拒绝的 OpenAI SIWC DevKit 被直接 vendored 入仓并打进 `Dockerfile`（`SIGN-IN WITH CHATGPT DEVKIT NONCOMMERCIAL LICENSE v1.0`）；<br>- 部分创作者专属履历特征（`.NET/C#`、特定年限/学历正则）被写死进前端代码路径。 |
| **纪元 IV：Sequoia 桌面 Agent OS 跃迁**<br>`2026-11-30` – `2026-12-07` | **突破冻结令，全面转向多模态桌面 Agent OS 与多账号运行时中枢**（[.agent-memory/activeContext.md](../../.agent-memory/activeContext.md#L9-L55)） | 1. macOS Sequoia 桌面壳层、多窗口、Dock、Today Hub 与桌面悬浮 HUD（`apps/desktop` + `apps/web/src/components/desktop/*`）；<br>2. iPhone 镜像联动 + Swift `iphone-mirror-helper.swift`（`4,239L`）Apple Vision OCR / OpenCV `phone-use` 视觉守护进程；<br>3. 领域无关双层规划引擎 `plans/`（Strategic Plan + Daily Execution）；<br>4. Google Antigravity ACP（`agy acp --stdio`）+ SSE 实时执行流可视化；<br>5. T3-Code 风格多平台多账号配额池化中枢。 | - **零 ADR、零规划规格书**：`decisionLog.md:3-14` 从 `11-28` 直接跳至 `12-07`，上述四大子系统完全脱离正式架构契约；<br>- Electron 生产/辅助进程出现运行时调 `swiftc`、TCC 哈希二进制路径错配、HUD `data:text/html` 挂载全权限 preload 等系统安全隐患。 |

---

## 3. 限界上下文（Bounded Contexts）与 Monorepo 拓扑映射

依据 [CONTEXT.md](../../CONTEXT.md#L7-L141) 与 [personal-growth-os-system-design-2026-11-12.md](../../docs/planning/personal-growth-os-system-design-2026-11-12.md#L11-L53)，我们将现有 `4 apps + 7 packages` 按**「通用 Agent OS 内核层」**与**「职业/成长垂直领域层」**进行正交解构：

### 3.1 逻辑限界上下文矩阵

| 层次 | 限界上下文 | 核心职责与权威对象（SSOT） | 现行承载包 / 应用路径 | 面向通用开源 Agent OS 的可复用度 |
| :--- | :--- | :--- | :--- | :--- |
| **OS 内核层**<br>*(Domain-Agnostic)* | **Identity & Principal Isolation** | `ownerId`、`sessionEpoch`、Casdoor OIDC 身份映射、退出前写保护、跨窗租约吊销 | `apps/agent-host/src/identity/*`、`apps/web/src/lib/identity.ts`、`packages/agent-contracts/src/social-login.ts` | 高（需剥离国内四渠道硬编码枚举） |
| **OS 内核层**<br>*(Domain-Agnostic)* | **Governed Task & Budget Kernel** | `Task → Run → Step` 状态机、账户派送日预算、上下文编译、游标事件流（`watch`）、暂停/审批恢复 | `apps/agent-host/src/tasks/*`、`apps/agent-host/src/runs/*`、`packages/agent-contracts/src/agent-task.ts` | 高（需将闭合职业任务枚举改为开放插件 Schema 注册） |
| **OS 内核层**<br>*(Domain-Agnostic)* | **Provider & Multi-Account Hub** | 本地 CLI/API/ACP 适配（Claude / Codex / Gemini / Antigravity `agy acp` / Ollama / OpenAI 兼容）、多号额度轮询 | `apps/agent-host/src/runtime/*`、`packages/siwc-local`、`packages/siwc-react` | 中（**必须剥离非商用 `siwc-*` 为外部可选插件**） |
| **OS 内核层**<br>*(Domain-Agnostic)* | **Capability Sandbox & Micro-Apps** | QuickJS 纯函数沙箱构建/独立验证/版本复用、受限 `iframe` 微应用宿主、MCP Server/Client 桥 | `apps/agent-host/src/capabilities/*`、`apps/agent-host/src/sandbox/*`、`apps/agent-host/src/career-mcp/*` | 高（需补齐 M3/M4 注册表与修复浏览器回退检查伪造） |
| **OS 内核层**<br>*(Domain-Agnostic)* | **Desktop Shell & Device Actuation** | Electron 主进程/HUD 窗、macOS Sequoia Web Shell、Playwright 受控浏览器、`phone-use` 真机视觉桥 | `apps/desktop/*`、`apps/web/src/components/desktop/*` | 中高（需预编译签名 Swift Helper 并收紧 Electron 沙箱） |
| **OS 内核层**<br>*(Domain-Agnostic)* | **Scoped Persistence & History** | 本地 IndexedDB + `localStorage` 双写历史链、50 版本快照、乐观修订检查 | `packages/storage/*` | 高（需强制所有存储键注入 `ownerId` 命名空间） |
| **垂直插件层**<br>*(Career & Growth)* | **Career Asset & Grounding (`Career`)** | `FactBase`、双语 `ResumeView`、119 模板引擎、防编造 `grounding.ts`、ATS 诊断、PDF/DOCX/MD/YAML 导出 | `packages/core/*`、`templates/*`、`apps/web/src/components/FactEditor.tsx`、`ResumePreview.tsx` | 作为 `@better-me/plugin-career` 旗舰示例包发布 |
| **垂直插件层**<br>*(Career & Growth)* | **Opportunity & Spatial Atlas (`Opportunities`)** | 多源公开 ATS/官网采集、SSRF/DNS/预算网关、SQLite+FTS5+R-tree 岗位库、3D 地球、通勤租房与企业背调 | `packages/opportunities/*`、`packages/source-adapters/*`、`apps/job-service/*`、`apps/web/src/components/atlas/*` | 作为 `@better-me/plugin-opportunities` 发布（需解除反向依赖） |
| **垂直插件层**<br>*(Career & Growth)* | **Goals, Plans & Learning (`Growth`)** | 双层 `plans/`、Mastery Path、训练工坊、模拟面试原句引用与复盘 | `apps/agent-host/src/plans/*`、`apps/agent-host/src/growth/*`、`apps/web/src/components/LearningPathWorkspace.tsx`、`apps/web/src/components/LearningOriginalPage.tsx`、`apps/web/src/components/LearningTranslationPanel.tsx`、`apps/web/src/components/learning-path-workspace.css` | `plans/` 可下沉内核，题库/模拟面试归入垂直插件 |

### 3.2 现行进程与包依赖拓扑图（含实测反向依赖警示）

```mermaid
flowchart TD
    subgraph DesktopProcess["Electron Desktop Shell (apps/desktop)"]
        EMain["Main Process & Window Manager"]
        EHud["Floating HUD Window"]
        SwiftHelper["Native Swift Helper (iphone-mirror-helper.swift, 4239L)<br/>Apple Vision OCR + OpenCV + CGEvent"]
        EMain --> EHud
        EMain --> SwiftHelper
    end

    subgraph WebFrontend["React 19 Frontend Shell (:5173, apps/web)"]
        SequoiaShell["Sequoia Desktop Shell & Dock"]
        ResumeUI["Resume Studio & Paper Preview"]
        AtlasUI["3D Job Atlas (MapLibre + Cesium + Worker)"]
        AgentUI["Agent Workspace, Copilot & MicroApp Host"]
    end

    subgraph LocalDaemons["Local Node/TS Daemons"]
        AgentHost["Agent Host (:5179, apps/agent-host)<br/>Identity + AgentTaskKernel + ACP/CLI/MCP + QuickJS"]
        JobService["Job Service (:5178, apps/job-service)<br/>SQLite WAL + FTS5 + R-tree + Enrichment Worker"]
    end

    subgraph SharedPackages["Workspace Packages (packages/*)"]
        PkgContracts["@better-me/agent-contracts"]
        PkgCore["@better-me/core (FactBase & Grounding)"]
        PkgOpp["@better-me/opportunities"]
        PkgAdapters["@better-me/source-adapters (SSRF/DoH Transport)"]
        PkgStorage["@better-me/storage (IDB + LocalStorage)"]
        PkgSiwc["@better-me/siwc-local & siwc-react<br/>[NONCOMMERCIAL LICENSE!]"]
    end

    EMain -->|"spawns & supervises"| AgentHost
    EMain -->|"embeds runtime"| JobService
    SequoiaShell --> ResumeUI
    SequoiaShell --> AtlasUI
    SequoiaShell --> AgentUI

    AgentUI -->|"HTTP + SSE (/api/v1/agent/*)"| AgentHost
    AtlasUI -->|"HTTP + Revision Sync (/api/v1/atlas/*)"| JobService

    ResumeUI --> PkgCore
    ResumeUI --> PkgStorage
    AgentUI --> PkgContracts
    AgentUI --> PkgSiwc
    AgentHost --> PkgContracts
    AgentHost --> PkgCore
    AgentHost --> PkgOpp
    AgentHost --> PkgAdapters
    AgentHost --> PkgSiwc
    JobService --> PkgOpp
    JobService --> PkgAdapters
    PkgOpp --> PkgCore
    PkgAdapters --> PkgOpp

    %% Layering Inversions Discovered in Audit
    PkgCore -.->|"❌ 反向依赖 UI 层 (demo.ts)"| AtlasUI
    PkgAdapters -.->|"❌ 反向依赖 UI 层 (coverage.ts)"| AtlasUI
    AgentHost -.->|"❌ 反向依赖 UI 层 (coverage.ts)"| AtlasUI
    AtlasUI -.->|"❌ 跨应用私引源码 (../../job-service/src/*)"| JobService
```

---

## 4. 核心受控执行流与信任边界图谱

### 4.1 受治理任务、上下文编译与事实锚定写回时序（Governed Task & Grounded Proposal Flow）

BetterMe 最具独创性的核心工程设计在于**「模型只拥有下一步建议权，Host 掌握派送准入与验证权，Workspace 掌握业务资产最终写权」**（[CONTEXT.md](../../CONTEXT.md#L17-L35)、[unified-agent-kernel-and-tool-growth-2026-11-10.md](../../docs/planning/unified-agent-kernel-and-tool-growth-2026-11-10.md#L38-L63)）：

```mermaid
sequenceDiagram
    autonumber
    actor User as "用户 (Owner + SessionEpoch)"
    participant UI as "Web / Desktop Workspace"
    participant Host as "Agent Host (AgentTaskKernel)"
    participant Budget as "Account Dispatch Budget"
    participant LLM as "Model / CLI / ACP Adapter"
    participant Ground as "@better-me/core Grounding"
    participant Store as "Authoritative Workspace Store"

    User->>UI: 发起任务并显式勾选授权材料快照 (Task Contract)
    UI->>Host: createTask(contract, ownerId, sessionEpoch)
    Host->>Budget: 预检并冻结账户当日派送配额 + 任务根预算
    Budget-->>Host: 准入回执 (Admission Receipt)
    Host->>Host: Task Context Compilation (仅组装获准片段 + 公开省略计数)
    Host->>LLM: 隔离派送 (禁用未授权宿主工具 / 绑定当前代次)
    LLM-->>Host: 结构化下一步决策 (ToolCall | AskUser | ProposeArtifact)

    alt 需补充事实 (awaiting_input) 或高风险动作审批 (awaiting_approval)
        Host-->>UI: SSE 游标推送暂停事件 (after=cursor)
        User->>UI: 补充真实经历 / 明确点击批准指定版本哈希
        UI->>Host: dispatch(taskId, command, expectedRevision)
    end

    Host->>Ground: 逐句校验来源锚点、数字基线、中英同源与角色归属
    Ground-->>Host: Verification Receipt (拦截夸大倍数/错挂经历/无源数字)
    Host-->>UI: 交付待审候选差异 (Candidate Artifact + Evidence Diff)
    User->>UI: 审阅原文对照并确认采用 (Adopt Proposal)
    UI->>Store: Deterministic Business Command (校验 owner + sessionEpoch + revision)
    Store-->>UI: 写入新版本快照并返回 Business Receipt
```

### 4.2 五大安全与多租户信任边界（Trust & Isolation Boundaries）

```mermaid
flowchart LR
    subgraph B1["边界 1：不可信外部输入域"]
        ExtWeb["招聘站网页 / 第三方 ATS JSON / 导入 PDF & 图片"]
        PhoneScreen["iPhone 镜像画面像素流"]
    end

    subgraph B2["边界 2：采集与净化网关"]
        SafeTransport["source-adapters/transport.ts<br/>HTTPS + DoH + 私网 IP 阻断 + RPM 预算"]
        TextSanitizer["sanitizeUntrustedPublicText<br/>提示词注入剥离与长度截断"]
    end

    subgraph B3["边界 3：身份与派送治理核 (agent-host)"]
        AuthGate["Casdoor OIDC (issuer+sub -> owner)<br/>+ SessionEpoch 租约复核"]
        KernelGate["AgentTaskKernel + Account Dispatch Budget"]
    end

    subgraph B4["边界 4：受限代码与微应用沙箱"]
        QuickJS["QuickJS WASM 纯转换验证器<br/>(无网络 / 无宿主 FS / 内存时间限额)"]
        IframeBox["SandboxedAppHost (iframe allow-scripts)<br/>禁止 allow-same-origin"]
        SubprocBox["CLI / ACP / MCP 子进程隔离"]
    end

    subgraph B5["边界 5：共享索引 vs 租户私有持久层"]
        SharedSQLite["job-service SQLite<br/>公共岗位快照 vs owner_id 决策表"]
        PrivateIDB["浏览器 privateStorage + IndexedDB<br/>按 ownerId 隔离职业资产与草稿"]
    end

    ExtWeb --> SafeTransport --> TextSanitizer --> KernelGate
    PhoneScreen --> SubprocBox --> KernelGate
    AuthGate --> KernelGate
    KernelGate --> QuickJS
    KernelGate --> IframeBox
    KernelGate --> SubprocBox
    KernelGate --> SharedSQLite
    AuthGate --> PrivateIDB
```

---

## 5. 十条核心领域与架构不变量（Architectural Invariants）

这十条不变量构成了整个项目的设计灵魂（详见 [CONTEXT.md](../../CONTEXT.md)、[personal-career-os-2026-11-04.md](../../docs/planning/personal-career-os-2026-11-04.md#L53-L76)、[personal-growth-os-system-design-2026-11-12.md](../../docs/planning/personal-growth-os-system-design-2026-11-12.md#L55-L83)），也是后续 `01-INTENT-VS-REALITY-GAP.md` 检验代码实现是否失真的黄金标尺：

1. **事实单一权威与零编造铁律（`FactBase` SSOT & Zero Fabrication）**
   - 简历视图（`ResumeView`）只是 `FactBase` 的筛选与排版投影；AI 永远只能输出带原句锚点的 `Proposal`，严禁无中生有编造经历、数字或将学术成果张冠李戴到在职经历下（[projectbrief.md](../../.agent-memory/projectbrief.md#L68-L79)）。
2. **Workspace 业务权威不向 Agent 转移（Workspace Authority over Agent Output）**
   - 模型回复结束、CLI 退出码为 `0` 或工具发出请求均**不等于**业务状态变更；只有确定性业务命令核验修订号并落盘后返回 `Business Receipt`，才算正式采纳（[CONTEXT.md](../../CONTEXT.md#L33-L35,L87-L89)）。
3. **冻结执行归属与 `A → B → A` 代次隔离（Frozen Execution Ownership）**
   - 任务创建瞬间冻结 `ownerId`、`sessionEpoch`、资源修订号与预算；中途退登或切号（哪怕切回原账号 `A → B → A`）必须吊销旧交互租约，迟到回调严禁读取「当前前台登录账号」错写资产（[personal-career-os-2026-11-04.md](../../docs/planning/personal-career-os-2026-11-04.md#L69-L70)）。
4. **身份唯一锚定 `issuer + sub`，严禁按邮箱/手机号/昵称自动合并（Explicit Principal Binding）**
   - 所有上游 OAuth Provider 的 `bindingRule` 必须显式为空数组 `[]`；新社交身份首次登录创建独立空白 `owner`，仅允许本人核验原会话后显式关联（[social-login-2026-11-04.md](../../docs/planning/social-login-2026-11-04.md#L53-L56)）。
5. **三层验证证据严格分离（Three-Tier Evidence Separation）**
   - 「能力包资格验证通过（合成测试绿）」≠「本次任务输出验证通过（覆盖率与引用真）」≠「业务系统实际采纳」；单个布尔 `enabled` 不能混表成熟度与当前任务可执行权（[personal-career-os-2026-11-04.md](../../docs/planning/personal-career-os-2026-11-04.md#L57-L64)）。
6. **三种「能力/学习」概念绝不混同（Orthogonal Competency Model）**
   - 用户的**职业技能（Career Competency）**、系统对用户的**可审阅阶段理解（L2/L3 Memory）**、以及 Agent 沉淀的**可复用执行能力包（Agent Capability Package）**分属三个独立账本；出题成功或跑通一次脚本绝不自动变成用户的简历资历（[CONTEXT.md](../../CONTEXT.md#L49-L51,L67-L69)、[personal-growth-os-system-design-2026-11-12.md](../../docs/planning/personal-growth-os-system-design-2026-11-12.md#L76)）。
7. **双暂停语义分离与分级授权（`awaiting_input` vs `awaiting_approval`）**
   - 缺少事实材料触发 `awaiting_input`（绝不允许靠写代码编造事实）；涉及安装、外网发送、费用或写库触发 `awaiting_approval`；拒绝授权后保留停点，严禁换用隐蔽工具绕过（[career-dialogue-agent-patterns-2026-10-29.md](../../docs/research/career-dialogue-agent-patterns-2026-10-29.md#L20-L25,L36)、[career-capability-loop-2026-11-04.md](../../docs/planning/career-capability-loop-2026-11-04.md#L34-L40)）。
8. **空间与时间统计诚实性（Honest Spatial & Temporal Counting）**
   - 地图上多城岗位落点之和不冒充总岗位实体数；缺坐标进「未知地点桶」而非伪造省会中心；未采集覆盖 ≠ 零岗位；源站请求失败或本批未见 ≠ 岗位已关闭；`LastUpdateTime` 绝不冒充首次发布时间 `postedAt`（[map-reference-and-counting.md](../../docs/research/map-reference-and-counting.md#L42-L58)、[domestic-official-source-2026-10-17.md](../../docs/research/domestic-official-source-2026-10-17.md#L52-L61)）。
9. **三层记忆显式升层与可撤回溯源（L1 Trajectory → L2 Record → L3 Time-Bounded Insight）**
   - 原件修订生成新 `SourceVersion`；删除或撤权原件立即停止检索/外发，并令下游投影降级为「依据不可用／待复核」（[personal-growth-os-system-design-2026-11-12.md](../../docs/planning/personal-growth-os-system-design-2026-11-12.md#L66-L75)）。
10. **人类接管反爬/验证码与私密会话不越界（Human-in-the-Loop Gatekeeping）**
    - 招聘站登录与验证码仅在隔离持久浏览器 profile 或真机屏幕由本人完成，绝不劫持日常主浏览器 Cookie，绝不自动化破解验证码或无人值守批量投递（[projectbrief.md](../../.agent-memory/projectbrief.md#L76,L84)、[north-star-2026-11-28.md](../../docs/planning/north-star-2026-11-28.md#L39)）。
