# Design Studio V2 · 组件资产生命周期与跨通道复用

**决策草案 / 实施契约**。只基于本仓库现状和已有技术规划，不代表上游最新版本、授权协议或所有沙箱能力已实测。此处不执行导入、安装、生成、Git 操作或发布。

## 1. 产品边界与当前底座

设计工作室是个人 Agent 的**设计资产管理器 + 受限创作工作台**，不是另一个 Chat、任意 React 执行器或 GitHub 客户端。设计语言、组件契约、内部实现、展示协议四者分离。用户要的是可编辑、组合、比较、保存和分享的组件，不是把一个问答场景固化成模板。

已在仓库中存在的接缝：

| 接缝 | 现状 / V2 约束 |
| --- | --- |
| `apps/web/src/components/design-studio/DesignStudio.tsx:53–59,68–118` | 现有 Autopilot 内嵌工作台，预览可信故事使用原有 InteractiveUiReplyProvider/FenceBlock、无持久会话或工具桥；主题保存有 owner 身份租约和原始存储值 CAS。候选仍是临时文本，未执行或授权。 |
| `apps/web/src/components/design-studio/design-studio-model.ts:14–67` | ThemeDraft、受限颜色覆盖、design.md 导出、24 项注册目录导出已有；扩展草稿管理而非替换已有主题/历史。 |
| `packages/agent-contracts/src/ui-catalog-registry.ts` | 现有 SSOT：组件名、aliases、设计规则、tokens、stories 和有限 ViewIR；紧凑作者说明。React renderer 和 QuickJS guest 是既有消费端；不再建并行硬编码原语目录。 |
| `packages/agent-contracts/src/a2ui.ts:4–17`、`apps/web/src/components/agent-workspace/a2ui-runtime.ts` | 目前只接受官方 Basic 和 task 函数 Catalog，组件 allowlist 各自明确；不是任意 shadcn React 代码或新 catalog 自动执行器。 |
| `apps/agent-host/src/sandbox/build-service.ts:25–54`、`apps/web/src/components/SandboxedAppHost.tsx:174–176,517–519` | 四个已人工审阅内置微应用通过完整 manifest hash 检查；可见 iframe 没有 same-origin 权限。此处不是开放候选安装接口；null origin / CSP 不能单独证明任意脚本安全。 |
| `packages/agent-contracts/src/offline-html-app.ts` | 存在封存源码及静态投影的约束，静态预览不能冒充已验证动态执行；开放代码需独立运行隔离机制。 |
| `docs/design/intelligent-ui-design-language.md`、`docs/planning/design-studio-genui-platform-2026-12-24.md` | 已有设计语言和分层规划；本文件将规划缩小为可验收资产生命周期。 |

现有 Web 使用 React、Tailwind 和 Motion；源码检索未发现 shadcn registry 配置或面向 MCP Apps 的标准桥接实现，不能宣称 MCP UI 已产品化。引入 shadcn/ui 的方向成立，但第一步应导入少量、明确许可证和依赖的真实源组件，而非把全套样式/依赖安装进正在运行的应用。保留现有 Catalog 24 原语和影响面，待确有独立复用价值再物理抽包。

## 2. 三类资产，共用一个目录

| 资产 | 可编辑物 | 运行权限 |
| --- | --- | --- |
| **Theme** | 当前主题草稿 + design.md + 语义 token 覆盖/布局密度/动效参数 | 已有受控 tokens 预览；不允许任意 CSS、JS、URL、字体下载。 |
| **Composition** | 使用现有 Catalog 原语的声明树、受限 bm-ui 示例及交互状态；可从通用编辑器、图表等组合 | 在当前 QuickJS 能力与 IR 约束内，先合成预览后 owner 采纳；不新增宿主执行权限，也不把场景塞进强制 prompt。 |
| **Component source / App** | 上游 shadcn 源文件、用户修订、测试/文档、可选适配器 | 未审核的 TSX/HTML **只作为文本资产**；隔离构建及预览须绑定内容哈希和权限。只有可信 release 后才进入原生 Catalog。 |

原生组件的实现可以借鉴 shadcn（React + 当前明确选定 Base UI 或 Radix 依赖，不两套并行默认安装），但它不是 A2UI 或 bm-ui 的协议。语义组件定义才是资产中心：它描述能显示什么、状态怎么变、用户能触发什么、主题 token 和可访问性。每个适配器分别声明支持的能力与版本。例如“可编辑文本”契约可映射到宿主 Textarea 或 A2UI TextField；“采纳批注”、“语义审阅”必须另外定义权限和后续 Agent 回合，不能从一个 React Button 推断。

## 3. 生命周期：版本即身份，不允许跳级

```text
Candidate source (pinned upstream / owner-authored)
        ↓ import + provenance and license review
owner/asset/version DRAFT -- edit --> next immutable saved revision
        ↓ validate safe contract & selected preview adapter
preview + QA evidence (exact source/design/token/adapter digest)
        ↓ owner review, accept or reject
accepted composition in owner library  /  reviewed source proposal
        ↓ optional explicit registry release (trusted code review + build)
active catalog version / capability mapping
        ↓ optional, separately confirmed export and GitHub publication
isolated Git checkout → new branch → exact diff → push receipt
```

- `draft` 可以反复保存，冲突不覆盖；每次保存生成不可变 version，当前编辑器以 baseRevision CAS 更新指针。历史已采纳版本仍引用旧 digest；重试不重复创建版本。
- `validated` 代表对应适配器契约/防护通过；`previewed` 代表真实画面或静态投影已出现。两者都不是语义或视觉通过；`QA` 是多个独立门槛。
- owner 采纳普通组合只允许未来按需检索并把**受限组合当作候选**，不会动态增加 Catalog 组件名或系统权限；首次运行仍走正常验证。拒绝或撤销后不再推荐。未采纳的候选不进入 Agent 的工具/组件列表。
- 新原生组件需要受信开发审查、明确 props/events schema、renderer、版本迁移、Web/Electron build 与回归；正式发布后宿主才加载。用户点击“采纳候选”不能直接 import 未审 TSX 进主 bundle。
- `publish` 是独立操作：注册本地目录不等于开源；开源组件也不自动成为生产注册项。
- 编辑、换依赖、切换 catalog/adapter、token 契约变化都产生新 digest，先前 QA/发布批准不能继承。撤销只停止未来推荐/激活，已锁定历史可以只读展示或关闭旧运行能力；不自动执行历史代码。

## 4. V2 最小接口（候选、QA、采纳；后续发布）

先在既有 Design Studio 工作区复用主题编辑和预览，新增 **Assets / Source / Preview & QA / Publish** 四个工作面，不先建空 monorepo。第一版受限组合可复用现有 owner 私有存储 + CAS；不要写入生产 repo、安装依赖或传外部 API。真实源码导入/隔离 build 与 release receipt 由 Host 后续拥有（本文件不实现 API）。

建议将普通 DTO 逐步放到 `packages/agent-contracts/src/design-assets.ts`（新文件），所有传输边界 strict schema、明确尺寸/数量/字节上限和 canonical 哈希。暂不改变当前 Catalog 公开 API。

```ts
type ComponentAssetVersion = {
  assetId: string; revision: number; parentDigest?: string; contentDigest: string;
  kind: "theme" | "composition" | "component-source" | "sandbox-app";
  label: string; contractId: string; contractVersion: string;
  provenance: SourcePin[]; designDigest: string; tokenProfileDigest: string;
  contract: {
    propsSchemaId: string; slots: readonly string[];
    events: readonly { id: string; payloadSchemaId: string;
      effect: "local-state" | "stage-draft" | "request-host-action" }[];
    permittedData: "synthetic-only" | "approved-scoped-projection";
    accessibility: { labelRequired: boolean; keyboard: boolean; reducedMotion: boolean };
  };
  adapters: readonly AdapterMapping[];
};
type SourcePin = {
  origin: "owner-authored" | "upstream-registry" | "upstream-git";
  repository?: string; registryItem?: string; commit?: string;
  files: readonly { path: string; sha256: string }[];
  license: string; noticeHashes: readonly string[];
  dependencies: readonly { name: string; version: string; integrity: string; license: string }[];
};
type AdapterMapping = {
  lane: "l1-a2ui" | "l1.5-native" | "l2-isolated" | "mcp-app";
  adapterVersion: string; mappingDigest: string; capabilities: readonly string[];
  status: "unmapped" | "proposed" | "tested" | "unsupported";
};
type QaReceipt = {
  assetDigest: string; buildDigest?: string; adapterDigest: string; tokenProfileDigest: string;
  testPlanDigest: string; scope: "synthetic" | "approved-fixture";
  checks: readonly { id: string; result: "pass" | "fail" | "not-measured";
    evidenceDigest?: string; detailCode?: string }[];
};
```

`ownerId` 和 session generation 从当前 Host 认证/identity lease 获取，而非模型、DTO 或客户端自报字段；本地存储使用现有 capturePrivateStorage。Path 必须是相对路径并校验目录穿越、符号链接、大小、文件类型；下载不执行安装脚本。对模型生成的 design.md/README、上游文本、候选源码一律按不可信数据处理，不赋予指令权力。

操作最小接口（可先用本地服务函数，第二阶段才 HTTP，现有权限不变）：

| 操作 | 输入 | 输出 / 约束 |
| --- | --- | --- |
| list/getVersion | owner scope + assetId + version | 只读；其他 owner 返回不可用，不枚举 |
| saveDraft | baseRevision + strict draft values | CAS 成功返回新 revision/digest；冲突显示差异，不覆盖 |
| preparePreview | exact digest + adapter + synthetic story + theme/width/locale | 只读候选；无动作支持/语义反馈时诚实标记 |
| recordQa | server/verifier 发出的 receipt | 不接受模型自报“通过”，签名/哈希及版本核对 |
| adopt | explicit user + digest + QA version | 只采纳指定版本，拒绝缺项/过期；受限组合与原生 proposal 分流 |
| revoke/rollback | 明确选择 revision | 更新 owner 激活指针；不重写历史或删除第三方 repo |
| previewPublication | exact adopted digest + target repo identity/base SHA + proposed branch + allowlist | 不推送，仅显示文件、依赖/许可证、完整 diff、目标可见性 |
| publish | explicit approval of plan digest/target/branch/content | 独立 checkout，校验原审批与远端状态，拒绝陈旧批准；记录 Git commit/branch/body-free receipt |

公开 manifest 与 owner 私有 draft 不同：不含 owner ID、聊天、建议证据原文、路径、密钥、授权材料或模型历史。禁止把该 DTO 整体上传。

## 5. 复用契约而不是复用任意 JSX 代码

- **L1/A2UI**：Basic Catalog 兼容层通过显式 props/data-binding/action adapter 生成受控 JSON。当前没有 custom component registration；先映射实际已支持的 Text/Row/Column/TextField/CheckBox/ChoicePicker/Slider/Button 等。复合布局可以由多个 Basic 组件组成；不能表达的交互明确标记 unsupported，不能伪造 action 回执或自动降成有副作用的动作。后续自定义 Catalog 同时更新版本协商、Host validation 和 renderer。
- **L1.5 / Intelligent UI**：语义同一组件/规则映射到现有 bm-ui + QuickJS ViewIR；宿主 React 只负责已审原语，不让生成代码直接运行在主域。可复用受限 editor、Radio、Tabs、Slider、Scene、Timeline；local-state 和阶段性的 `stageDraft`（预填不发送）仍遵循宿主现有规则。若新增通用 primitive，版本化 schema、事件、renderer 与可访问状态同时实现；旧 block 按旧 catalog/renderer 处理，不能静默改语义。渐进式仅展示已完成且核验的片段，使用 owner/run/turn/surface/revision/sequence/digest；早期安全操作不等于最终交付，通过真实追加/恢复回执保护状态。
- **L2 / 独立 Sandbox UI**：同一 tokens 和 semantic contract 可以用于新 React/HTML bundle，但这是独立 artifact；不把 npm/source 直接加载到宿主。已审核 manifest 先复用已有四个固定 app 路径，任意候选隔离执行需额外安全工程；无经过真实验证的隔离后端则只提供静态投影。运行环境必须隔绝 host home、cookie、Node/Electron bridge、父 DOM、密钥、网络和无限资源；独立 origin/租约/CSP、导航和外链策略按可核验机制设计，不把 iframe 单独视为执行安全。预览无业务写入。
- **MCP Apps**：当前仓库未观察到标准 AppBridge 接线。未来 MCP adapter 使用经审核的 `ui://` 资源 manifest、明确桥接协议和独立沙箱，组件/主题可复用，MCP Server 下发的是资源包而非可信原生组件。执行请求由 Host 以 manifest、任务授权、owner 与工具权限交集校验，每次用户确认及幂等回执；Design Studio 预览只读合成数据、工具调用全部禁用或模拟并明确标记，不能用测试通过宣称真实 MCP 插件上线。
- **后端执行沙箱 L3**：仅隔离构建、测试或计算（例如编译 TSX、产生截图/静态资产），不是前端展示协议；不能给后台代码用户 Git 凭据、Docker socket、全量 repo 或家目录。资源预算、取消、失败清理和 receipt 必须独立验收。

**例子，不是模板：** 用户希望设计一个“带可编辑版本和比较视图的审阅组件”。语义契约只描述 original/working copy、change/reset、review request；L1 A2UI Text + TextField + Button 回传，L1.5 controlled Textarea + 原文 + local state，L2 独立可选 React 实现并按映射测试，MCP Apps 只在资源桥支持时实现。模型根据当前任务选择是否需要它，不要求每次生成、固定问题数量或固定英语内容。自由组合、可替换实现，不把 React JSX 复制粘贴到四个协议里。

## 6. shadcn 来源、隔离编辑、开源 branch

### 上游导入

先确定具体来源（官方 registry item 或上游仓库），锁定完整 commit SHA、文件 digest、实际许可证文本和 notices；只有真实取到/读取校验过的内容才标记可编辑源。不得将已知文档链接或依赖名冒充具体 license 验证。拒绝缺许可证、禁止再分发或许可冲突的发布候选；内置实现不改许可证。依赖按锁定版本和 integrity 保存，依赖审计与许可证清单在候选 review 中展示。用户可先编辑合成设计规范，导入上游源则必须明确来源及数据外发授权（私有仓库尤其如此）。

最小第一批：挑一个低复杂度通用原语（如 Button）及一个有真实行为的组合（如 Textarea + review stage），与现有设计 tokens 保持兼容，输入/禁用/focus/键盘/错误状态/多语言/响应式逐项验证。不得为引入 shadcn 改造全部 BetterMe。只有新增代码确有复用价值才抽独立 `ui-primitives/ui-blocks`；新包禁止依赖 BetterMe 账号、应用记忆或 Agent Host。

### Github 计划与批准

当前主开发树约 **416 项改动**（记录本轮只读 `git status --short | wc -l`，可能随并行任务变化）。**绝不将这一工作树直接提交或推送**；不把全部 dirty diff 当作品，不复制私有 SSOT、密钥、历史、截图或未知文件。用户要求新分支，也不等于已确认具体 repo/base/公开方向/差异。

1. 默认导出本机预审文件清单（新独立组件包或 registry export），逐路径白名单：许可允许的源码、类型、合成 stories/tests、锁文件、公开 README、LICENSE/NOTICE/SBOM 等。排除 `.env*`、私有配置、API tokens、真实用户资料、日志、会话 SQLite、产物缓存、Git hooks/credential、用户本机路径及未知二进制；扫描结果附证据。
2. 向用户展示真实目标：owner/repository，当前可见性，base SHA，新分支名（建议 `design-studio-ui-library`，不是事实上的授权分支），新增/修改/删除清单，完整 diff，dependency changes，release manifest/hash。明确发布私有还是开源，以及 GitHub branch 并不是 npm 发布。
3. 仅在用户明确确认 exact target + branch + plan digest 后，在新的隔离 checkout/worktree 基于确认的 base SHA 操作。若同一仓库可用 clean worktree，不继承主树未提交改动；更稳妥的是目标 repo 独立 checkout。确认 branch 尚未存在或明确允许使用指定 branch，拒绝 force push/reset/覆盖他人。只从审阅过的 export 复制白名单，重新 diff/secret/license scan、build、tests。
4. 审批后若目标、base、branch 或文件 hash 变化，停止并展示差异，重新确认。提交前重新对照 `git diff --cached` 等于已审内容；push 单一明确 refspec，验证远端 exact commit SHA、分支及 CI 回执；CI 未完成写 pending，不当作 release 成功。主开发树原样保留。任何 npm publish、PR/merge、创建新 public repo 皆需额外明确范围，未获得授权则停在本地 export。
5. 分离预览/构建进程与 Git 发布进程：前者永远无 credential；后者仅使用已授权目标 repo 的账户能力，不把凭据放到模型 prompt、候选文件、工作区 env 或截图。发布失败保留本地审核包，不自动 retry/切 repo 或额外推送。

## 7. 威胁模型与验收

| 威胁 | 必须满足的门禁 / 反例 |
| --- | --- |
| 候选/上游 README 提示注入、恶意 script/依赖 | 源码纯文本先审，无自动安装/执行；孤立构建，固定依赖/禁止任意 postinstall，未知依赖/许可证拒绝，编译超时可取消清理 |
| sandbox 网络外泄、导航逃逸、父子 DOM/credential 访问、事件伪造 | 独立运行边界与网络拒绝、资源预算；恶意 fetch/导航/动态 import/child frame/Node 访问阻断；桥来源+租约+nonce/sequence/schema/授权校验，不从 payload 信 owner；无真实敏感输入 |
| 跨账号/过期回执/并发写覆盖 | owner/identity lease、revision CAS、digest 确认、异 owner 0 数据/0 写、迟到 build 不得成为新版本 QA，注销撤权停止 preview |
| 主题/Catalog 污染 | 候选仅 scope tokens，不给宿主任意 CSS，不改变实际主题、模型/工具选择；未审候选无法注册新 tag；旧 artifact 引用旧版本，不无声迁移 |
| 假通过/过度承诺 | 本地 count/格式检查不是模型语义 review；静态 preview 不是动态 App；未映射 lane 不可记通过；真实用户点击/控制/状态连续、显式 stageDraft 不发送都要单独验证 |
| 发布数据泄露、误推开发树、陈旧审批 | 白名单 export、origin/license/secret 检查、隔离 checkout + exact target/base/branch/content approval；非授权远端或文件、变更 base、已存在 branch、敏感 fixture 全部阻止；确认主树前后 unchanged |

### 实施次序（小步，代码与行为都可验）

**P0：本地可靠资产库**。扩展当前候选临时文本为 owner 草稿/版本历史，保存/比较/回滚、明确 source pin/license 状态；沿用 v1 主题 CAS，不新增真实业务授权。预览允许现有受信 story 或经受限 contract/QuickJS 审核的 composition，仅 synthetic props；新增一个可编辑文本/比较组合验证。验收：owner A/B 数据隔离、冲突仍保留两方草稿、同源 hash、撤销/旧版本、无模型/网络调用和原主题/Catalog 未变。

**P1：Catalog/adapter 候选验收**。把语义契约 + 版本 + 预览 receipts 放在同一资产页；支持现有 L1 Basic 和 L1.5 交叉覆盖矩阵，对未支持 capability 显示 unmapped/unsupported。测试 3 个不同任务（例如开放文本编辑、数值/图表联动、选择与反馈），均由现有原语组合；主题 light/dark、中文/英文、320/480/640/960px、长文本、keyboard/focus/reduced motion、reset 和渐进追加状态保持。必须真实动作验证，截图不能替代；未测语义质量/流畅度分别记录。Web 和 Electron 都验，现有样式/主题不被覆盖。

**P2：受控 source intake 和 isolation preview**。只有已有安全隔离机制能证明无 host/private data、无外网、可超时停止、可清理后才执行新 TSX/App。导入一个 pinned upstream item、修改 theme/source、生成 diff、合成故事/bundle receipts；不直接注册生产组件。若环境不能满足安全隔离，只交付可阅源文件/静态预览并如实标明；禁止回退本机直接运行。

**P3：注册与发布计划**。受限组合进入 owner 可检索 Catalog，可信新原语走代码审查/build/版本验证，不从 owner 草稿热安装。提供白名单 export 与本机 diff preview；GitHub 新分支只在用户明确指定 repo/base/branch/diff 后执行，第一轮先使用本地 bare 合成 repo 测篡改、重复、权限/错误、remote exact SHA，零真实推送。实际 GitHub 结果独立记录。

**P4：L2/MCP 与可选独立包**。逐 lane 独立验收，不夸大复用；MCP Apps 标准桥、L2 sandbox 及 L3 构建隔离后才标实际支持；先固定两个可复现组合样例，再跨领域留出题，避免硬写所有 UI。独立 publish repo/package 只迁移已审核资产，不迁移当前 BetterMe 整体代码/数据。

完成定义：验收记录明确区分 source provenance / schema / visual / behavioral / isolation / Git receipt；任何必需项 fail/not-measured 不得注册为 ready 或声称已发布。只要用户没有确认目标仓库、分支、base 和确切 diff，产品停在“本地已准备发布”状态。
