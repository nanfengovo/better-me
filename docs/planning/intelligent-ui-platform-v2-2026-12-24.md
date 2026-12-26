# BetterMe Intelligent UI 平台 V2：表达语言、增量编译与设计判断力

2026-12-24 · V1 的专项架构修订，设计稿，不是已实现功能。独立 Agent 对 OpenAI 官方资料及本机代码进行了只读校准；按用户批准使用当前可用模型。V1 的双沙箱验收证据、权限控制面、设计资产与 P0 验收继续有效。

## 1. 最重要的纠偏

OpenAI [工程博客](https://openai.com/index/how-we-built-intelligent-ui/) 公开的是一种接近 MDX 的 Markdown、JSX、JavaScript 回复格式，配套服务端增量编译、隔离的客户端执行与平台原生绘制。组件应足够基础以实现未知界面，同时具备精致的默认风格；提前完结的开始标签及独立逻辑片段可在剩余内容生成时使用。它不是高阶业务卡片目录，也不等于把 HTML 放进 iframe。公开资料没有披露完整内部语法、具体 JS 引擎、通信协议和训练数据；以下 BMUI 是 BetterMe 自有设计。

[产品发布说明](https://openai.com/zh-Hans-CN/index/gpt-6-for-everyone/) 表明模型还接受了针对布局、交互、内容质量和表现形式选择的训练。[官方帮助文档](https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt) 区分 ChatGPT 中调优的 Sol/Luna 和不支持产品 Intelligent UI 的 Pro Astra。此事实并不意味着 Astra API 无法生成 JSX，也不证明 API 中同名模型拥有产品内部训练或编译器。不能凭参数规模预测视觉效果，更不能靠增加推理力度补齐表达契约。

原则调整：**原生可组合表达是默认能力，成熟的通用复合块是可选捷径，业务模板只用于真正固定的业务闭环；代码/HTML 沙箱是能力逃生口，不是默认回答路径。** 投入方向从“造更多卡片”改为“造能稳定组合、选择、修改与执行界面的系统”。

## 2. 源码现状与实质缺口

| 目前证据 | 缺口 | V2 方向 |
|---|---|---|
| `packages/agent-contracts/src/progressive-reply.ts:59-74,89-169` | 当前只按完整 JSON block 发布，未闭合对象仅 declared；局部 program 要等其整体源代码闭合 | 新作者流 parser 边界：开标签属性就绪即可发已验证子树，闭合逻辑单元可提前操作 |
| `apps/agent-host/src/kernel/program-reply.ts:8-20,116-130` | 专有 JSON/reducer 长指导、单 program，非本地预算、source-free 与词形 affordance 门禁 | 保留真实授权，但表现选择和数据授权解耦；按实际模型与客户端能力、任务预算协商，减少词形决定表达类型 |
| `packages/agent-contracts/src/program-ui.ts:48-56,142-160` | stack/grid/text/metric/button/slider/scene 七原语，线性列表、显式 ID、JSON 字符串等负担 | 同一版本化 catalog 驱动 JSX prop schema、A2UI schema、ViewIR 与 native renderer；优先丰富通用基础块 |
| `apps/web/src/components/agent-workspace/ProgramUiRenderer.tsx:116-145` | 独立 switch 和审计壳，尚无共享细粒度原语的设计 defaults | 共享可访问原语，审计退到执行透视及必要风险点；布局自动响应容器，不以领域名写死 |
| `apps/web/src/components/agent-workspace/ProgramUiPreviewBridge.tsx:30-48,123-145` | 一个会话级 dev-only 候选，精确完整 artifact 终态交接；实机验证已通过 | 跨多个原子逻辑/视图 revision 的稳定同一 surface，复用已验 owner/attempt/authority 边界 |
| `packages/agent-contracts/src/program-ui-revision.ts:111-146` | 已支持可信数值 slider slot 的兼容迁移，非通用 hook 或任意状态 | compiler-issued semantic slots、强类型 version migration、用户操作优先和拒绝不兼容升级 |

当前可执行沙箱、验证回执和早期完整程序交互有实际证据；V2 不把这类完整 block 渐进当成真正的 JSX 部分结构渐进。现有源码未推送，不宣称发布版本已支持。

## 3. 目标架构与取舍

```text
Agent Loop / provider adapter (intent, data, tools)
  -> one-pass mixed author answer (BMUI or compatible ReplyDocument)
  -> streaming parser -> trusted AST/dependency validation -> compiler
  -> immutable program/segment revisions + authorized presentation journal
  -> AG-UI/SSE metadata + exact lease-bound revision fetch
  -> headless QuickJS guest (pure logic/local state/reconciler)
  -> validated ViewIR snapshot/TreePatch
  -> Shared Native Catalog (Web/Electron, future native client)
  -> local event or explicit action broker (never guest direct network)
```

普通文本不承担加载 worker 或编译开销。可信旧 JSON、A2UI、ReplyDocument 通过 adapter 收敛到语义组件目录和 RenderSurface；旧协议、历史回复、任务回执都保留。开放 HTML/MCP Apps/后端执行依 V1 独立隔离通道按需使用。不同时造第二套聊天、模型循环或账号记忆。按已有 V1 L0/L1/L1.5/L2 呈现和 L3 执行分层，但不设固定比例。AG-UI 是传输，作者语言不是 AG-UI，A2UI 是声明式适配而非任意 JS 运行规范。

## 4. 自有作者协议 bm-iu/0.1（待实现）

如供应商支持普通文本 token 流，允许正常 Markdown 混排；只有 Host 标记为模型 presentation 的专用区块才能被解析为 UI，普通代码围栏、用户引文、工具内容永不执行。首版以明确的 `bmui-js` / `bmui-view` 区块为边界，并在独立 response 协议版本中声明；JS fenced 单元完整闭合后 AST 验证。不将 HTML、任意 MDX、任意 npm 或完整 React runtime 导入主页面。若某个 API/CLI 仅承认 JSON final tool wire，则沿用原 JSON 块通道，并如实标为完整块或终态呈现，不假造流式。

示意（非模板，仅表达一个普通计算的能力，实际模型自主构造内容与语义）：

````md
## 旅行预算
```bmui-js
const [days, setDays] = useState(3);
const daily = 80;
```
```bmui-view
<Stack gap="medium">
  <Slider key="stay.days" label="住宿天数" min={1} max={14}
          value={days} onChange={setDays}/>
  <Metric label="住宿费用" value={days*daily} unit="元"/>
  <!-- model continues streaming; closed start tag can show current subtree -->
</Stack>
```
````

当 Stack 开标签完成、Slider 及 Metric 属性与依赖有效，即使 Stack 结束标签尚未到，可信临时 AST 可展示已生成子结点，用户将天数改为 7，后续追加文本或另一个图表不令值跳回 3。未完整的 JSX 属性/JS 字符串/表达式不猜测、不补任意代码、不执行。虚拟闭合只用于投影，不改写原始流；final 严格检查实际完整 AST。受限 JSX 可用静态 catalog tag、声明式 token variant、有限条件/列表与稳定 key；拒绝任意 spread、未知 tag/prop、HTML injection、外部资源/动态 import。首版 JS 纯函数/顶层命名 state bindings 与有限 callback，无动态 hooks 或宿主 API。

## 5. Compiler / Runtime 设计

1. 单遍 scanner 识别 Markdown、专用单元、JSX token 和依赖；跨流片处理转义、注释、字符串、Unicode、嵌套深度。选择经审计 parser/transpiler（复用已有成熟语法解析工具；尚未选定依赖）；esbuild/transpilation 不等于代码安全。仅 dirty unit 编译，结构边界合批、背压、有界缓存，避免每 token 全量重编。不开启猜测生成的副作用。
2. `UiProgramRevision { runScope, responseId, surfaceId, revision, baseRevision, parentDigest, grammarVersion, catalogVersion, segments:[unitId, kind, dependencies, sourceDigest, compiledDigest], slots:[trustedSlot], effectiveCapabilities, manifestDigest }`。每个逻辑单元严格 AST/依赖/配额检查，Host 发精确验证回执；SSE 只推可核验 metadata, 认证读取已验程序及安全 IR，不公开未验源码。首次合法 open-tag render 可只发布静态树，不需要 JS guest。
3. 编译局部逻辑进入现有 QuickJS 同核，前端 Worker 为可取消执行边界；Host 验证 guest init/有限交互，不扩大运行权限。初版依旧发完整小 ViewIR snapshot（现有渲染器可复用），随后实现 `ViewPatch { surfaceId, programHash, baseViewSequence, nextViewSequence, stateRevision, ops }`。批量 apply create/update/move/remove 全树校验、白名单、无环、唯一 ID、资源预算，非法 patch 不覆盖最后有效快照。程序和状态 sequence 分开，重复/乱序拉权威快照。用户操作实时递交 local guest，不经模型；工具请求只有经过 Host broker 授权才可以执行。
4. 稳定身份由 compiler 绑定 `(responseId, surfaceId, lexical binding/key, role, type, unit, schemaVersion)`，而非按节点数组序号或任意模型声称身份。初版命名顶层 state slots，`initIfAbsent`，用户操作值优先，衍生值重算。后续编译重排、加子树保留同语义 key；重复 key、类型单位变化、不兼容 schema 拒绝静默迁移，保留上个版本或明确提示重置。按 lease/attempt/owner/epoch 禁迟到 patch 与旧 worker 更新。
5. 原始完整回复、接受的 revision chain、精确 manifest 和用户局部 state receipt 对账再 durable commit。临时候选内存，取消、失效和模型重试终止且不得复活。只有同 manifest 的有验证状态可接管；跨轮演化是显式同 artifact 和可信 schema 的新 revision，旧版本可回退。不重跑用户的外部 action；未知支付/写入回执先核对。
6. 有证据的资源需求（例如受权图片检索）可在完整意图节点后并发执行，经现有工具权限与预算 gate；结果按同节点修订回填，不允许任意图片 URL 或 guest 发请求。无资料授权时纯本地组件即可继续。失败块有自然语言降级、不重新触发模型，手动重试独立；主正文、composer 与其它块不受影响。

## 6. 设计系统：让模型设计，不让模型造设计系统

初版共享 primitives：布局 Stack/Grid/Inline/Section/Divider，文字 Heading/Text/Label；Checkbox/Radio/Slider/Button/Select/Textarea/Disclosure，Metric/Chart/VectorScene/Code/Diff 等可组合表示。目录按能力集中，避免一气暴露完整 shadcn props。每一原语的默认间距、字号、语义颜色、边缘、响应式布局、键盘和焦点、disabled/loading/error、reduced-motion 都先由宿主提供。CSS token 与 DESIGN.md 独立于逻辑；主题可以热切换。高阶通用块只降低冗余，不支配场景；如 CodeDiff、Comparison 等组合是便捷模式，不强制用户走这类路径。

视觉约束：文字和图形有主次，少卡壳、少无效标签，分栏容器宽度自适应，操作与数据放在一起，风险提示只出现在必要授权/动作处。语义评分不能伪装成本地字面匹配；专业/教学要有真实公式、数据意义或有用练习。界面能否正确执行、是否有信息增量、是否美观三项独立评估。Design Studio 保留 V1 的 token/组件候选沙箱、跨主题对照和明确采纳机制，不在实时回复中动态 import 不可信新组件。

## 7. 实施切片（保留 V1，调整优先级）

| 顺序 | 具体工作 | 通过门槛 |
|---|---|---|
| P0 现有双沙箱 | 压测、失效 WASM 降级、实际构建 Web/Electron 同一合成屏障、授权反例 | 100 次本地交互无增加模型/Host action、状态与焦点保持；桌面实测、无越权；当前只验证基本链路 |
| P1a 解释和编译骨架 | 新版本 mixed parser、专用语法和 catalog schema；原生 open-tag 部分静态显示；兼容旧 JSON | 字符/随机块拆分与完整 AST 等价；输出截断、未知 tag、无效属性不会执行；真实 app 首段可见 |
| P1b 局部逻辑 | JS 增量单元、state/callback 编译器，现有 QuickJS + trusted ViewIR；稳定 surface 与 slot | 中断未闭合父标签时实际可操作；追加兄弟/重排后保持用户值；composer 草稿焦点不动，终态 manifest 匹配 |
| P1c 共享设计库 | catalog/adapter 同一原语、优雅默认主题、可访问性及组件录入；不同模型 A/B | 同一 catalog 生成未见任务，盲评内容/审美/操作；无需每个任务模板、token/重试真实收益 |
| P2 多段运行与可塑 | versioned patches/state migration、持久回放、跨轮同 artifact 编辑、撤销、多 surface，显式动作回流 | 多轮需求反转、重连、切账号、取消、旧 revision 拒绝、无重复动作。重启及用户草稿回流按授权 |
| P3-P5 V1 | Design Studio、MCP Apps、开放 HTML、后端 SandboxProvider、记忆 gate、个性化与独立开源 | 仍按 V1 实际安全与产品门禁，不扩大权限、不用隔离 fixture 推断公网/生产通过 |

不选择：直接全量任意 MDX/eval；重写全部 React 渲染；扩大现有关键词白名单或“某学科卡片”填槽当通用生成式 UI；复制 ChatGPT 私有协议；只改皮肤；每个 token 验证/编译全树；以更贵模型代替能力建设。先小切片再比较真实数据，不承诺未经测量的速度或 token 减半。

## 8. 对照实验与验收

先测官网说明支持的 GPT-6 Sol/Luna **产品基线**（账号有权限才运行）及 BetterMe 当前已配置 GPT-6.1/6.2 Sol API 系列；官方产品调优与 API 线路不可混为一类。用相同自然语言题、相同权限、预算、推理档位和素材对照 OSAgent×Sol/Astra/DeepSeek/Gemini；再比较 Codex/OpenCode/Antigravity 等与实际可用模型的交叉组合。仅使用已授权绑定，限流或协议不兼容记录，不盲重试、不暗降强度、不临时配置未知凭据。记录实际模型 ID、执行器、协议、响应版本、任务 ID 和 source-free 情况。产品官方、真实 API、真实 CLI、合成流机制与回放分开。

三类对照：A 同模型旧 JSON 与 BMUI 新表达，量隔离格式影响；B 同表达框架不同模型，量模型/积极判断与质量差异；C 同模型不同 Agent，量 Agent/adapter/额外规划与工具耗时。设文字优先组与明确交互组：测模型主动判断，不只测强制控件。覆盖生活、工程、数学/物理、统计、求职/学习、图文与无 UI 答案；至少独立留出30题的后续基准、同题改变人数/单位/约束及五轮演化；不硬编码题目到路由。真实 UI 至少验证核心控制、结果正确、状态连续、视觉/可访问性，截屏与真实回执对应，不拿“schema 过”冒充内容或操作正确。

数据：端到端/首 token/首文字/首 AST/首可见/首可用交互/末 token；实际模型调用/工具/重试/原因及耗时，输入输出 token 和费用以提供商回执为准；解析编译 CPU/内存/cache/patch bytes；验证工作及与流重叠、最终等待；Worker cold/warm、DOM commit/paint proxy、本地事件 p50/p95。以相同真实版本基线比较，重叠耗时不能相加。目标（未实测）：本地互动 p95<100ms、生成未结束即可操作局部；评估首可用与末 token 间的真实时间。正反例：未闭父结构、append/reorder、无效 JS/属性/不完整引号/未知组件/资源异常、CPU/内存/跨 owner/权限、取消、网络、断流、旧版冲突；正式回复后状态与草稿/光标、一致性、零额外 action，真实Web及Electron用同一隔离 fixture。所有失败单列，按 exact artifact/commit 标识，CI 未通过不能声称完成。

本轮用户在 14:35 追加真实模型和 Agent 自由组合实测、14:37 指定侧边浏览器观察。先按现有安全渐进能力做新基准；V2 尚未实现，不把这轮当前 JSON/QuickJS 实测误称 BMUI 新语法效果。第一题使用虚构理想小球抛物线可视化；待首组结果后依据同题回执再推进组合，勿强行把可用性同模型品牌关联。

## 9. Design Runtime / PresentationEnvironment 1.0（共享设计能力首片）

2026-12-24 16:38 用户明确主题、样式、多语言及不同尺寸适配必须属于基础能力，不得为单道题硬编码。真实 P01 24 节点的已验投影有 root 单列14子节点、另外两组单列及一个2列4指标 grid；这只是诊断现有表达边界，不作为固定布局样板。L1.5 原生作者 IR 保留既有 stack/grid/text/metric，可选语义原语为 gap（compact/normal/spacious）、align（start/center/end/stretch）、group role（section/toolbar/cluster，视觉意图，不伪造 ARIA toolbar 行为）、grid layout（balanced/feature，后者只准2列且窄屏可折叠）、text section/formula（纯文本）、有限语义 tone、独立 metric unit 与 emphasis。宿主负责主题 token、原生无障碍、语言文案及响应式默认，模型没有任意 HTML、CSS、DOM 操作或 URL 权限；不增加原有资源上限，不改写旧快照。验证回执按实际有意义的内容、数值/单位与几何变化，不让布局容器、间距、字体风格、语义颜色或勾选本身冒充功能证明。

共享 `PresentationEnvironmentSchema`（`packages/agent-contracts/src/program-ui.ts`）是 strict 版本化 data contract：

- `version:'1.0'`、`theme:'light'|'dark'`（设计 token 指派由宿主负责）、`chromeLocale:'zh'|'en'`（现产品语言，仅宿主文案；作者内容遵守用户问题语言）、`container:'compact'|'medium'|'wide'`（可信容器宽≤480、≤640、>640 CSS px）、`density:'compact'|'comfortable'`（1.0 未配置时由容器策略派生）、`motion:'full'|'reduced'`（受信偏好与系统设置）。
- `ProgramUiEnv` 仅增加可选 `presentation`，保留既有主题及宽高字段，envelope 出现时校验 theme 与现有 theme 一致、container 与测量 width 一致。Host canonical 初始探针仍 light / 480×360，不知道实际 chrome locale 时可缺 envelope；guest 不得假定 env 总有新字段。客户端可用 `createPresentationEnvironment` 在既有用户显式交互时传入实际受界宽、主题、宿主 locale 和 reduced motion，不新增模型调用或在 resize/theme/locale 变化时偷偷重放 reducer。确认的 state、artifact identity 和 sequence 不因外观变化重置；语义布局优先由 native CSS 容器响应。
- 此能力下发仅为展示偏好，不注入用户画像、长期记忆、token 值、任意样式文本、账户资料或 API Key，也不授予任何执行或网络访问。L1/A2UI 与未来 L2 的可信 adapter 可复用同一版本字段及语义 token 映射，但当前切片只接 L1.5；其他路线未接入，不以 L1.5 schema 通过冒充已实现跨所有路线的动态重绘或完整多语言翻译。
