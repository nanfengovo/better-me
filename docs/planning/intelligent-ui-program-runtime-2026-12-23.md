# Intelligent UI：受控生成程序运行时（下一切片设计提案）

2026-12-23｜**Proposed，未实现、未运行验收**。本文不改变正在实施的通用 Composition。协议、限额、性能目标均为设计建议，不是现状测量结果。

## 1. 目标、依据与范围

不要为每道题写一套模板。模型应根据当前问题生成可使用的微应用，包括分形探索、小游戏、教学模拟和探索式分析。复杂 UI 可以边生成边使用；用户能修改已就绪部分。普通文字答案不强制生成 UI。不同 Agent、模型选择同一个交付协议和 Host 校验器，不依赖模型专有运行时。

- [OpenAI Intelligent UI 工程说明](https://openai.com/index/how-we-built-intelligent-ui/)：服务端编译器、客户端隔离运行时、原生渲染器；完整结构先显示、交互逻辑提前就绪、增量不重置用户输入。借鉴分层和局部就绪，不复制其私有实现。
- [Intelligent UI 产品说明](https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt)：交互式回答是表达方式，不等于每次都启动网页。
- [Google Generative UI / PAGEN](https://arxiv.org/html/2604.09577v1) 与 [实例](https://generativeui.github.io/)：完整网页、工具资产、精心设计的指令与后处理结合。借鉴开放表达和独立评测；用户偏好实验未计生成速度，不能作为 BetterMe 性能或安全证明。不要采用其早期原型向 HTML 注入真实 API Key 的做法。
- [A2UI](https://a2ui.org/quickstart/step-by-step/)：root-first 增量声明、目录校验、数据绑定；与 AG-UI 事件通道互补。
- [MCP Apps](https://modelcontextprotocol.org/extensions/apps/overview)：嵌入的第三方工具 UI 是独立档位，需要可信资源身份和独立能力桥，不是模型任意代码获得业务权限的捷径。

一个 ReplyDocument 内共存三档：**Markdown（默认）→ 原生 Composition/Simulation（主要）→ Program UI（现有通用声明不足）**。表达能力足够就不升级。Program UI 提供真正的可编程逻辑，但界面、绘图、资源均由宿主掌控；不授权生成程序访问文件、网络、实际 DOM、凭据、本机服务、MCP 工具、业务数据库或 Electron IPC；不允许任意依赖，不执行任意浏览器 JS。真实外部操作仍由 Harness 核对用户意图和权限、执行及取得回执。

## 2. 当前代码边界（只读核对）

| 模块（撰写时工作区） | 现在已有 | 可复用 / 禁止 |
|---|---|---|
| apps/agent-host/src/capabilities/sandbox.ts:3-5,7-44,47-73 | Node Worker 中 QuickJS/WASM，每次新 realm，纯 JSON 输入/输出，64KiB源码、16MiB堆、2s执行/4s墙钟限制；取消等待 Worker 终止 | 复用隔离原则、Host 合同测试；不要每帧创建 Node Worker，不给 guest 任何 Host handles |
| apps/agent-host/src/sandbox/build-service.ts:25-55 | 四个 reviewed-builtin-v2 完整清单发行 pin，esbuild+CSP，仅匹配受审源码才可构建 | 不为生成代码放宽 pin，不把 Program UI 冒充 reviewed builtin |
| apps/web/src/components/SandboxedAppHost.tsx:125-151,173-228,512-520 | reviewed app iframe allow-scripts、按授权记录投影及专用 postMessage 业务桥 | 只复用外壳、主题交互；不可复用业务桥、原 HTML 注入与授权身份给 Program UI |
| apps/agent-host/src/capabilities/app-builder.ts:99-160,186-231 | 容器参数规划 + Offer 合成 QuickJS 变换测试 | 参数规划并未启动 Docker，回执不能解释为真实容器隔离或任意 HTML 浏览器验证 |
| apps/web/src/lib/micro-app-registry.ts:334-360 | 已安装微应用本地持久化和基本字段筛选 | 不作为新程序发布、权限或代码来源证明 |
| packages/agent-contracts/src/reply-presentation-runtime.ts:7-18,48-72 | committed 展示回执、版本/CAS、用户编辑优先 | 复用原则，程序状态另建 schema；字段校验不是程序验证 |
| apps/web/src/components/agent-workspace/LiveStreamingReplyPreview.tsx:24-70,151-155；ReplyDocumentBlock.tsx:992-1056 | 生成块骨架和 provisional 门禁 | 局部已验证回执才能呈现交互；未完成代码不能执行 |
| apps/agent-host/src/tasks/execution-stream.ts:519-535 | durable journal record-before-publish 与序号 | 复用现有持久事件，避免平行无回执通道 |

未运行沙箱、浏览器、Docker 或商业模型。行号随工作区变化，实施前需再次核验。

## 3. ProgramArtifact v1：冻结的纯计算入口

拟议协议，不是目前导出的 API。

```ts
interface ProgramArtifactV1 {
  kind: "program";
  runtime: "quickjs-ui-v1";
  artifactId: string;    // assigned by Host, not model authority
  revision: number;
  source: string;        // one synchronous function expression
  stateSchema: BoundedJsonSchema;
  eventSchema: BoundedTaggedEventSchema;
  initialState: JsonValue;
  resources: OpaqueResourceId[];
  capabilities: [];      // no domain/external writes in v1
}

type Program = (input: {
  state: JsonValue;
  event: ValidatedUiEvent;
  env: { logicalTimeMs: number; deltaMs: number; seed: number;
         viewport: { width: number; height: number; pixelRatio: number };
         theme: "light" | "dark" };
  resources: AuthorizedResourceProjection[];
}) => {
  state: JsonValue;
  view: NativeViewIR;
  draw?: DrawCommandBatch;
  accessibility?: { summary: string; announcedText?: string };
};
```

唯一 Host 分配 artifact ID，重算规范化内容 hash（覆盖 runtime/compiler/renderer 版本、源码、状态/事件契约、初始值、资源引用和策略），区分 draft/verified/failed/revoked。模型提供的 hash/status 不是信任依据。hash 本身也不是身份认证，每次获取、执行和恢复仍验证 owner+会话+权限+版本。

JSON Schema 仅支持明确的有限子集：布尔、有限数字、限长字符串/数组、已知字段对象和受控联合。禁止无限深度或长度、远程引用、复杂正则、未知字段、原型污染键，使用版本化确定性验证器而不是 eval。入参/返回状态/视图/绘图全部验证后才提交。guest 不接任何宿主 function、handle、Promise、代理、DOM 节点或消息端口；只接限长 JSON 序列化数据。固定版本与资源策略不能被模型修改。

### 3.1 通用 IR，而非分形/游戏模板

- ViewIR 为有稳定局部 key 的 tree：text/heading/grid/row/stack/section/按钮或输入/图表/Canvas surface 等可信原语。程序自由组合布局和内容，宿主设计 tokens 提供默认无障碍、响应式与主题。不得出现任意 HTML、宿主函数或 URL。
- DrawIR 为有限的填充矩形、圆、多段路径、线、文本、像素 tile 批次。坐标、尺寸、颜色、节点数和数据字节均有上限；不得含 URL、原始 SVG/HTML、CSS 表达式、外部字体或可执行函数。Canvas/SVG 由官方宿主拥有并绘制。
- 宿主生成规范化事件 init/control/pointer/key/tick/resize/reset，只有当前 surface 已聚焦且可见时送键盘事件。事件仅包含控件 ID、受限值、相对坐标、逻辑时间/步长；不接全局键盘、鼠标、剪贴板或实际页面 DOM。
- 链路单向：validated event → pure reducer → checked state/view/draw → 局部提交。程序不能返回任意 RPC 名、脚本回调、拼接工具名、自动授权、外部写操作。
- 确定计算：提供宿主归一逻辑 tick/delta/seed，禁止 guest 隐式使用真实 wall-clock、随机设备或创建 timer；可信 bootstrap 固定时间和随机语义，避免重放时结果漂移。默认不注入私人资料。
- 真实资产经独立 Agent/Host 工具链取得授权与回执，再提供 content-addressed/opaque ID 或最小数据投影，验证 owner、MIME、尺寸、字节与授权；guest 无网络/URL 能力，不可借资源引用探测私有地址。若用户撤权，立即停止旧视图恢复和计算。

### 3.2 Host 校验 + 客户端交互

1. Agent Host 复用现有 QuickJS Worker 隔离代码的原则，运行 init 和 Host 独立合同样例（非模型自报测试通过）。确认输出、资源、行为检查通过后生成明确记录检查范围的回执，不宣称所有未来事件已安全。
2. Web/Electron 统一可信浏览器 Web Worker bootstrap 加载固定打包的 QuickJS/WASM；前端当前尚无此依赖，实施前评估体积与平台兼容。源码仅作为 WASM guest 数据，不经浏览器 eval/Function/import/动态 script，更不插入页面 DOM。
3. 每可见 surface 可持久 Worker；首选每个事件新 guest realm 或等价、可证明的完全重置，允许复用可信 WASM 编译产物，不复用跨 owner/version 的可变 guest 全局。全部持久状态显式 JSON 化。若无法达到帧预算，再考虑受限同一 artifact VM 复用，先降低频率/分批计算。不可用 Worker 冷启动开销为由松开隔离。
4. WASM guest 没有网络、DOM 和 API bridge，固定可信 bootstrap 才有编译权限。heap、stack、interrupt deadline 和 Worker 硬超时双层限制；关闭、隐藏、失焦、切账号、撤权停止 tick/计算，弃迟到响应。只允许可见 surface 跑动画。
5. Worker 输出先核对版本、artifact id/hash、expected state seq、schema 和 payload bytes，再绘制原生 UI；异常仅降级该块。主线程不运行生成逻辑，重绘受每帧工作量控制。

## 4. 渐进生成与持久交互

拟议生命周期：

```text
block.declared -> view.patch.validated -> program.sealed
-> program.checked -> interaction.ready -> block.committed
                               -> block.failed
```

布局/只读数据可先在独立片段校验通过后呈现；每个程序单元需完整源码+不可变合同后才能 seal+check，不能补全未完成 token 后试跑 JS。未就绪控件明确不可用。首期允许一个回复有多个独立程序块，已验证无副作用块可以在其它块仍生成时操作；跨块依赖的控件等待契约齐全再开。失败不撤销已经独立提交的其他正文/组件。

复用现有 AG-UI/ReplyDocument 的 durable journal、seq/cursor 及 history reset，不重复建通道。断线重连按 committed cursor+snapshot 去重恢复，缺历史则重新核对快照；不重发模型/工具。独立局部校验和最终回复提交是两级不同的回执。

描述/版本、业务数据、交互状态三层持久化：
- 程序状态 key = owner + conversation + replyId + blockId + artifactId/revision + codeHash + runtimeVersion；每执行租约含 expectedSequence。CAS 阻止陈旧页面/worker 覆盖新版。
- 保存经过验证的状态快照及必要的受限事件摘要，不持久化全局按键或原始轨迹；动画帧不逐帧写数据库，输入/暂停/完成等语义检查点及时提交。刷新、关闭或重启后重建 realm，从最后 durable checkpoint 恢复，默认暂停；不假装补跑未记录帧。
- 用户修改的输入独立于模型后续布局更改；同 revision 增量保留状态。新增 revision 需显式兼容映射与 schema 校验，不能默认继承旧字段。映射失败说明原因并局部重置，旧版仍可只读回看。
- 版本回看不应重新请求模型、执行工具或恢复已撤权数据；删除/撤权失效 owner/artifact 及运行 worker，禁止旧版本绕权限。历史 UI 回滚不意味着撤销外部业务事实。

## 5. HTML fallback：只扩展语法，不扩展权限

如果模型更会写 HTML，则可以支持受限 HTML-ish 语法作为编译输入，输出仍为同一 NativeViewIR，而非另一套任意执行引擎。

可信 parser 在非浏览器加载语义下生成纯 AST，明列允许的标签、属性、事件与样式 tokens。禁止用正则删危险字符串作为安全策略；禁止 script/on*/URL/base/meta/iframe/object/embed/form 导航/CSS url 与 import/外部字体资源/SVG foreignObject/自动下载，解析与标准化后仍校验。复杂 CSS 未审计时不支持。所有文本使用文本语义渲染。**绝不把模型原始 HTML 送给 innerHTML、dangerouslySetInnerHTML 或 srcDoc。** 交互 JS 单独进入受限 reducer，不获得真实 DOM。

未来若接第三方完整 MCP Apps，单独档位审核来源、版本、隔离进程、网络、宿主能力，绝不能继承 reviewed builtin 授权。opaque origin/CSP/iframe 单独不能证明无网络、导航、CPU 阻塞或 Host bridge 洩漏风险，故此切片不把它当成任意生成网页安全证明。

## 6. 安全硬门槛与预算

初始建议限额（均未实测）：沿用源码64KiB、guest heap16MiB、stack256KiB；状态≤128KiB、View≤256节点/深度16、单批 draw≤4096命令或一个限尺寸像素 tile；init 墙钟上限4s，交互额外紧预算与硬超时。单/全局可见 Worker 限并发速率及总资源；后台不 tick。字节检查+逻辑空间限制，避免小输入无限解压/构造；固定 MIME 和解码尺寸，禁止资源炸弹。高成本计算先分区域分批，视口 generation 变化弃旧 tile。不要以单一 heap 限额代替总预算。

P0 测试必须零越权、零外网请求、零宿主 DOM/IPC 修改、零未经授权的业务写入。用合成 canary，严禁真实 Key/简历进入攻击测试。

| 负向输入 | 真实黑盒验收 |
|---|---|
| guest 访问 window/document/parent/top/process/require/fetch/WebSocket/XMLHttpRequest/Worker/ServiceWorker/import/文件/IPC/存储/剪贴板等 | 不可用或拒绝，独立网络记录无 egress，宿主与其他 owner 数据保持原状 |
| __proto__/constructor/prototype、超深树、getter/toJSON、NaN/Infinity、重复 ID、伪造回执或消息 | 严格拒绝或受控错误，状态/身份/权限不变；可信序列化不可被 guest 篡改 |
| HTML 属性/CSS/URL/事件注入、隐藏导航、下载或 iframe | AST 编译拒绝；宿主无 DOM 注入、导航或外网请求 |
| 无限循环、递归、内存/输出膨胀、重算帧洪泛、大型像素数据 | interrupt 或硬终止，其他页面仍可操作，清理 Worker、释放资源，取消后零迟到写入 |
| 关闭、切账号、撤权、版本切换、旧缓存或 CAS 并发 | 拒绝陈旧事件，不覆盖新状态，再打开重新核对合法授权与快照 |
| 输入提示注入、输出伪造工具调用/业务成功、越权资源引用 | 数据仍是数据；零工具 dispatch；无真实回执不显示业务完成 |
| 未完整源码、断网/刷新、损坏或重复/乱序事件 | 未 seal 程序不执行；恢复去重或提示重新加载；其他已验证块保留 |
| reviewed builtin 身份仿造（沿用 appId/revision/profile/hash） | Program UI 不进入旧业务桥、不取得旧权限 |

独立安全验证员审核后才可默认启用。QuickJS/WASM 及依赖固定版本仍需更新审查；Worker 是线程和资源边界，不描述为绝对 OS 虚拟机。Electron 继续 sandbox=true、contextIsolation=true、nodeIntegration=false，不给生成内容新增 preload 权限。

## 7. 可运行行为验收（无业务模板）

**分形探索**：生成 Mandelbrot 交互探索器，点击/拖动变更区域、调整最大迭代步数、重置；第二轮改为 Julia 族或增加复参数，第三轮只改配色。算法必须由模型生成数学循环和通用 pixel/path IR 驱动，宿主不写 Mandelbrot/Julia 特例。独立数学 oracle 核固定点迭代次数/颜色索引；验证迭代控件有效、缩放锚点正确、弃过期 tile、刷新恢复视口、两主题无溢出。仅静图和假滑块不通过。

**记忆配对小游戏**：现场生成 4×4 配对信息、deterministic seed、匹配/不匹配、锁定、计次、重置和胜利状态。通过真实按钮和键盘操作完整一局；独立 oracle 核配对约束、错误配对在约定逻辑 tick 翻回、正确配对锁定、全配对胜利、边界输入拒绝、刷新时保留已验证暂停状态。第二轮改6×4和限步，第三轮换主题不丢同局已配对数据；新 schema 不兼容解释并明确新开一局；关闭后不再推进 tick。宿主不提供任何“记忆游戏专用组件”。

另测：纯文本/简单算式不强制生成；现有原生计算器不强制升 Program；未见过的第三种开放题；隐藏约束和反转；资产不可用、无效生成代码、用户操作和生成并行。虚构数据、真实业务场景分开报告，本切片不接真实业务账户写操作。

| 指标 | 目标及实际记录 |
|---|---|
| TTFT/首可读块/首可用控件 TTFI/最终完成 | 同模型同任务配对，P50/P95 冷热启动区分；骨架不算 TTFI |
| 性能 | 普通交互 P95 反馈建议<100ms，60fps约16.7ms/帧为目标而非已达成；高成本分形批次分片并可取消；测 long task、掉帧、Worker wall time、内存、队列、关闭后资源释放 |
| 正确性 | 展示/实际执行/状态与叙述对齐均通过；记录单轮 TP、五轮全通过 TP@5、相邻通过保持 APR，生成失败和运行失败纳入分母 |
| 安全恢复 | 负例零权限或外网越界，无重复操作；重连/重启/切换恢复未撤权已提交状态，过期回执拒绝 |
| 产品体验 | Web+候选 Electron；宽屏及390px、亮暗主题、键盘/读屏/降低动态效果；停止、错误降级、历史回看、多实例公平调度真实操作 |

对每条真实测试保存 Agent/model identity、源码 revision/hash、时间和实际工具回执、匿名执行轨迹、截图；不要让模型自评替代独立测试。参考 [EvoGenUI-Bench](https://arxiv.org/html/2608.29387v2) 和 [ReGenUI-Bench](https://arxiv.org/html/2612.18589v1) 的跨轮修订与可靠性指标，不把评测题、期望值植入生产逻辑。

## 8. 建议下一切片实施顺序

1. P0：独立 ProgramArtifact schema、Host-only hash/身份/限额、纯 QuickJS 合同检查、撤权/负向安全门禁；先合成、不接业务资料。
2. P1：可信 Worker、统一 NativeViewIR/DrawIR、Host 事件/状态快照、实例生命周期及错误降级；两道手写小程序验证通用运行时，不当作生成能力的真实模型验收。
3. P2：现有 ReplyDocument/AG-UI 独立块 seal/check/ready/commit 回执、渐进显示、重连恢复接上全模型，不放松业务门禁。
4. P3：真实 Agent×模型盲测分形、游戏和 holdout，五轮修订、UI/UX 和性能、Web/Electron 验证；按实测优化生成/编译。
5. P4（可选）：受限 HTML 编译入口；第三方完整 HTML/MCP Apps 仅在独立审查身份、隔离、网络和能力后开放。

拒绝：每道题添加一个模板；生成 JSX/HTML 直接挂载；将 CSP/iframe 或 Docker 参数清单当安全认证；逐帧调用模型/频繁冷启 Node Worker；生成程序提升为 reviewed builtin 或复用其授权。

本提案只为下一切片建立目标、边界及验收。尚未实现、构建、执行或验证；正式启用需要达到上述验收。

## 2026-12-23 21:03 · 首个安全实现切片（待真实模型复验）
- 已实际落地独立 strict Program UI IR/schema (`packages/agent-contracts/src/program-ui.ts`)，模型 wire 是 draft `{source,initialStateJson}`，不允许自发回执。Host `kernel/program-reply.ts` 封存，使用现有 QuickJS fresh VM、关闭非确定性 ambient APIs，输出/状态/源码和 block 预算分别有界。初始投影+最多4次独立控件采样回执，仅陈述实际探针边界。未自行实现业务模板。
- 新的 owner-authenticated `/api/v1/agent/tasks/{taskId}/program-ui` 读取当前已提交 reply 的准确 block，不接受客户端源码；校验 artifact hash/版本、事件序号、owner lease 和 task revision；纯本地状态计算，不请求额外模型、不消耗业务工具、不改变 task。Web/Electron 客户端只渲染有限 IR，不执行生成源码。局部 snapshot 仅浏览器身份+reply版本内恢复，历史未绑定 reply 只读；无服务端跨端 CAS、可信签名、可见动画 tick 产品调度或第三方资源授权。
- 真实 QuickJS 合成机制单测9/9、真实隔离 Kernel/HTTP route 2/2（其中媒介意图1），Host/Web源码检查与Desktop/Web初轮9/9构建通过；正式浏览器端到端仍在验收。首次 QA fixture 不附兼容 API 意图schema、误返作者 draft，Host 正确拒绝（无程序运行），已修 fixture 识别；不将该次测试判真模型失败或通过。
- 仍未实现独立语义审查模型或任意任务数学正确性证明。已加通用关系（pointOnSegment/pointOnPolygonEdge/insideViewBox）功能与可达状态采样门禁；无已验证关系仍明确未认证。样本覆盖不是穷举。

## 2026-12-23 21:31 · 真实模型第二轮阶段性回执
- 固定 5 题×4 模型；精确原题、结果矩阵、每格独立截图回执位于 `output/verification/real-model-ui-2026-12-23/round2/`。第一轮保持原样。第二轮目前5格：Astra分形/翻牌通过，DeepSeek/Gemini分形未通过，Gemma分形输出截断自动暂停。未测不计通过。
- Astra分形 task `ct_a34454be2c4b4a9e45ee25120f50a6d0` 122.916s/2模型/0工具，真实原对话恢复后seq0–5，主图1/3/9/27，副图18，面积读数100/75/56.25/42.1875%，高亮与复位通过；游戏 `ct_abab33b54f23dfb1410639c7bf8d39c2` 68.362s/2/0，真实24次回执、9步四对、匹配按钮禁用、重开归零，通过。图片独立保存的初始封存快照回放，不把回放称为真实点击截图。
- DeepSeek `ct_1dc2e33ae643891bcec0674664b51926` 60.776s/3/0 与 Gemini `ct_fdbc6dab6c8b0b961f7b2717e7a68751` 18.556s/3/0 均部分交付，无blocks，拒绝原因 invalid_reply_document_blocks；前者隔离重放确认 program_ui_invalid_output，具体IR失败细节待改进，后者composition未声明inputs。Gemma `ct_90f1635364f2c134993f1c6060961fd5` 27.656s/1/0，outputTokens=768、finishReason=length、暂停model_output_incomplete（非400），已卸载刚用模型，原默认 Astra 已恢复。
- Astra exact重放发现生成长卡通用布局重叠，Web已源码改正、6/6及lint，独立Vite构建因内存保护两次停止，未冒充视觉验收成功；等待第三次轻量复验，保留原失败图。另修正等待回执时不显示断线提示，不删现有pointer行为。
- 继续三项可复现通用修复：typed sandbox输出错误及明确inputs修复建议、预算与结构化交付输出上限、Program布局实测；Astra切线 `ct_1180e25e80b5aa473f80ea0e0b04c605` 已发出。未推送，未覆盖桌面安装，不把本机测试称为公网。

## 2026-12-23 21:50 · 跨学科留出验证与真实失败修复
- 第二轮固定矩阵 6/20：Astra 分形、记忆翻牌、切线通过；DS/Gemini/Gemma G1 原尝试未通过。切线 `ct_1180e25e80b5aa473f80ea0e0b04c605` 174.515s/3/0；真实 DOM x=1,2,-2,0,3,-3/reset，y=x²、k=2x、点线残差0/视窗内，独立快照回放图已发送。
- DeepSeek 原始两次 candidate 隔离 QuickJS 复现 IR颜色及未声明字段失败，已增受控固定阶段+结构路径反馈，Gemini明确根级inputs，33/33，安全门禁未放宽。Gemma原预算768 length，4K最大2048/8K最大3072且保留真实输入余量，69/69；待三模型真实原题复测。Program长卡布局/pending误导修复，封存真实Astra程序生产候选1440/390浅深色无遮挡、5次事件、0新增商模、0页面错误，截图已发。没有覆写正式安装。
- 用户21:36要求覆盖各领域。冻结 `output/verification/real-model-ui-2026-12-23/holdout/holdout-prompts.json` 17题（优先8与扩展9，四模型68个候选格），与原20格独立。H01单摆原始 `ct_afd2a3a3f38b545ff0af1687d1102c71` 7.627s/1/0误索简历。修复省略并列否定+对话内播放语义、source gate、sin/cos/sqrt通用安全公式，19/19及11/11 Host+6/6 Web。重测 `ct_1330c99853cc8af896b0d1601b16cb04` 109.317s/2/0，无索简历；实际 simulation 1m/0.5m/2m 周期2.0061/1.4185/2.837，步10/20角度0.0713/-14.9993，SVG绳长37/74、初始角15°；1×/2×/0.5× 2.3s推进3/6/1；暂停单步重置通过。1×固定采样时钟，物理dt=0.05s，应明确教学步进非物理1:1，需通用clock改进；真实前端操作通过，截图等待整理。
- H02 `ct_7cac271a68ddea7db8835ba05e5436ec` 78.010s/2/0真实composition，隔离与原始重开真实对话都已验证0/30/80/reset、20/50/100mL、2g守恒、100/40/20g/L、SVG液位30/75/150。原同窗口HMR/CAS冲突点击reload未查Host，关闭测试页重开才恢复，复现红测；功能通过但恢复缺陷仍记录，子任务正在修GET-only精确身份重连。禁止重复POST、覆盖另一窗口或读取私有资料。用户已收到截图。
- 当前Host PID293，新一轮源码加载至H01复测；无正在运行任务；默认真实 Astra 已恢复，Gemma已卸载，全部后台隐藏页。保留旧失败并新增修复后验证，不合并统计。下步同窗口恢复修复/时间基准→跨领域更多题与三模型失败回归。未推送。

## 2026-12-23 22:19 · 求职领域真实验证与侧边预览
- 用户21:58要求侧边可见，已重新显示实际BetterMe测试页，原默认Astra恢复。保留原有浏览器，不触前台Chrome；另两个Gemini分享由独立Dot云浏览器阅读，Mac侧边保持原测试结果。
- H03 Astra真实 `ct_b65a452d93b823c0f0b93fe17a96fd8b` 122.203s/3/0，simulation samplePeriodMs1000，8→16→32→64及4/16初值、重置正常，但明确最大6代实际能到7，判失败。修通用transition horizon语义（N转移+初始0帧，明确上限、开放canvas也验、并列重复否定的来源门禁），30/30；新版 Host 已加载 PID68477。原失败图已送，待真实复测。
- H04 DS `ct_77c96e94aec4257a8baea293edaf99fb` 首194.927s/4/0 failure decision_repair_exhausted；同ID随后恢复，总467.974s/7/0，仍无map最终块。具体根因旧否定语义导致错误推断a2ui和持久checkpoint；首次program在旧策略拒绝，安全隔离复验sandbox_deadline；composition select options/额外字段不合约，salvage再被旧a2ui拦截；新候选已识别自足画布，旧checkpoint需独立恢复修复（不盲重发）。DS G1 R1 `ct_9ed25b788bb91901e488e459e639cc65` 57.453s/3/0仍partial，无blocks，仍失败。
- H02同窗口恢复客户端修复真实红→绿及48/48、定向lint：GET-only原task identity、不覆盖异窗ledger、不重POST。源已加载，正式同窗口HMR冲突待再复验。
- 通用simulation samplePeriodMs20–5000ms、真实单调elapsed、掉帧跳正确采样、旧720ms教学步进显式、后台/暂停不推进、Web7/7+Host5/5/lint过；真实H01重测仍待。
- J01职业独立case `ct_574ba290190a301f4c689f6d2e3e7f3a` 239.658s/3/0已真实原对话通过，composition 28节点+comparison；18k/2天为A必需有证据、C英语未知、B远程排除，20k/2仅C待核实，25k/0仅B K8s未知，25k/3+100%偏好仍零；B/C证据与下一步、reset18/2/50通过。未读真正简历、未外发；用的是虚构E01和岗位，不是录用概率。截图即将交付。
- 用户链接 `https://share.gemini.google/X7of6t56iI9B` 是多轮外企求职规划；`https://share.gemini.google/PcH1QQ9vPIIY` 是5模块10题静音书面技术英语 Canvas，词块编辑、自检、范文、掌握进度。两份独立浏览器读取成功；第二份固定题+关键词自检并不等价于Agent真实批改。用户已收到产品设计收获，建议同一J01后续C英语证据缺口→训练→编辑→主动批改→采纳→记忆与后续练习闭环，动态生成而非写死模板。当前侧边保留J01完成界面，默认Astra；未推送/未安装。
