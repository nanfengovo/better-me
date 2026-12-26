# Intelligent UI 真实模型公平对照：12 格验收规范

2026-12-23｜测试规范，不是结果报告。本文件仅定义公平实验、观测和通过条件，实际结果由执行者写入本轮证据清单。所有未测的格子不得补入估计、合成结果或模型自评。已有试跑报告见 [原生组合与跨领域验收](../planning/intelligent-ui-native-composition-benchmark-2026-12-23.md)。

## 1. 来源、目的、实验范围

Google Research [Generative UI: LLMs are Effective UI Generators](https://arxiv.org/html/2604.09577v1#S5) 的附录 A.1.1 分形探索、A.1.3 记忆配对游戏及 A.3 信息型题目第12项（小狗成长解释斜率切线）是本轮参考。BetterMe 的 G1/G2/G4 是自给数据的中文适配题，不是复现论文 PAGEN 人类评分或照抄其实现，不使用原页面作为答案。论文偏好测量采用预缓存界面、不计算生成时间，不能把论文数据与 BetterMe 的响应速度直接排名。

本轮固定 Agent 为 OSAgent、应用为同一 exact BetterMe 构建和 Host（同一协议及权限策略），比较 GPT-6.3 Astra、DeepSeek V4 Pro、Gemini Flash Lite 和 Ollama Gemma 四条实际模型连接，每模型三题。各模型真实 provider、base origin（仅非敏感公开域/端口）、model slug、推理档位、协议、任务预算和实际 Host model binding 记录在证据内；名称相似不能视为相同。不得把不同 Agent 的结果混入这张模型质量横向表。Ollama 的准确本地模型 tag/digest 与上下文限制也需记录，不能把历史别名当实测。

每格新自由对话，保持相同语言、同题文、同构建、屏幕/主题、资源权限、产品能力声明、上下文和成功判断。关闭简历共享/记忆参与、附件和所有未经用户批准的外部来源；本轮题目都是虚构教学/游戏，不需联网或业务工具。商业 API 的正常模型请求不是业务工具调用。模型固有设置不支持完全统一时注明差异，不伪装等 token/时间/思考强度。入口故障也算系统实验失败，但不能归因为模型智力不足。

## 2. 固定输入

最终执行 prompt 必须与实际发送的字节文本一致，在首次提交前冻结为下面的原文。若改规则或题文，则分开建立新实验版本，旧格与新格不得混排行为成功率。

### G1

用可操作的交互图形为我解释谢尔宾斯基三角形的自相似。允许选择0、1、2、3次迭代，每次把三角形等分为四个同样的小三角形、去掉中间一个。改变层数时图形真实变化，并显示保留三角形的数量。请自由决定信息结构、图形构图、互动方式和精美视觉，不只给固定示意图、代码或文字。在当前对话中操作，无需读取简历或调用外部工具。

### G2

设计一个可在当前对话中直接玩的记忆翻牌小游戏：8张卡片，4对相同几何图形（圆、三角、方形、星形），开始全部背面。逐张点击翻开，匹配后保持正面且不能重复计分，不匹配的两张可恢复背面，记录步数，能重置。请自主选择精美的布局、图形和交互，不要只给文本、代码或静态示意。无需读取简历或调用外部工具。

### G4

用交互图形教我斜率和切线。函数 y=x²，x 可调 -3 到 3，默认 1；拖动后标记点和切线随 x 变化，展示当前斜率；提供可快速切换到 x=2、x=-2 的本地按钮。请自由设计布局和视觉层次，直接在当前对话中操作，不要只给文字或代码。无需读取简历或调用外部工具。


## 3. 12 格矩阵

每格仅统计一次实际初始 dispatch（Host 内部自动修复或重试照常纳入，记录次数和原因且不隐去失败）。不能为某模型手改题、手写专用组件或重复抽到好结果；需要复验时另加 epoch，保留原格。

| 模型 | G1 谢尔宾斯基三角形 | G2 记忆配对游戏 | G4 斜率与切线 |
|---|---|---|---|
| GPT-6.3 Astra | A-G1 | A-G2 | A-G4 |
| DeepSeek V4 Pro | D-G1 | D-G2 | D-G4 |
| Gemini Flash Lite | G-G1 | G-G2 | G-G4 |
| Ollama Gemma | L-G1 | L-G2 | L-G4 |

建议按实际模型分组执行，每组同样 3 个场景，记录自然执行顺序；若重复评测，可轮换顺序并另列冷热缓存，不能将不同协议版本混为一组。

## 4. 真实入口与账号/凭据边界

当前源码的 OSAgent 并无 Host per-task 透明 saved-profile ID 绑定：apps/agent-host/src/tasks/runtime.ts:268,304,311 按 runtime.modelSettings 解析和冻结模型设置；apps/web/src/lib/agent-task-runtime.ts:110-142,176-199 从全局 config 和 Agent 选择构造请求，未核对已保存 profile ID 的 server-side 选择；apps/web/src/lib/llm-config.ts:95-107 保存 active pointer 并广播，apps/web/src/lib/private-storage.ts:4-22 同账号同浏览器 origin 共用 localStorage；apps/web/src/components/composer/useComposerRuntimeControllers.ts:158-195 更新持久选择。直接使用 model-profiles 的 resolve API 会返回完整 LlmConfig（apps/agent-host/src/model-profiles/http.ts:20-23），评测脚本禁止调用或截取它。

因此本轮采用经用户授权、后台真实产品 UI 按模型分组串行：
1. 确认本机实际 Web 入口与 Host exact build/health；使用已登录且合法授权的测试用浏览器/同账号官方设置。不复制密码、Cookie、API Key，不从浏览器存储/请求头/文件提取凭据。测试不进入用户的普通聊天。若独立浏览器 context 没有登录状态，则由用户正常登录，不复制会话。
2. 开始前用产品 UI 记录原活动选择（仅 provider/model/effort 显示等无密钥元数据），核对没有需要保留的活动任务；只在所有本组任务终结后切换下一模型。若用户有在跑的任务或正在变更原配置，先等待，不抢占。项目产品自己加载已保存连接，不开启密码可见，不触发额外探针。发现账户没有目标 model profile 或路由自动选择其他底座，应停止该格，不能悄悄回退。
3. 通过“写作助手 / BetterMe Agent → 伴写对话 → 自由对话 → +新对话”进入新任务，提交前确认独立聊天、资料未共享、模型标签正确。不要携带旧会话、简历、岗位、工具权限，也不要向聊天添加用于区分 QA 的额外自然语言。
4. 确认 Host 实际 task binding 与本组目标一致，再记录和等待；禁止同一设置 origin 开两个模型组并行，防止迟到回复被产品的 assertSelected 门禁拒绝或模型串用。
5. 等每格真实终态、截图和交互验完，才新建下一测试线程。只用本轮已知任务 ID 和本轮精确 prompt 对账，禁止扫描用户普通记录。
6. 结束后核对原活动选择在本轮正常 UI 流程中恢复（若用户中途主动改了选择则保留最新意图，不覆盖）。如需进一步确认恢复，应请用户操作官方设置，而非脚本读取密钥。恢复只改本次确实切换的设置，不删除账户/模型连接/用户任务。

现成脚本 scripts/verify-intelligent-ui-simulation.mjs:174-217,228-297 已验证隔离 Host+独立浏览器+生产 Web+自由对话的 Ollama/合成路径；它会收较宽的回复及页面文本，不能未经改造用于真实 owner 商模。脚本新建独立测试用户无法自动复用现有 owner 的密钥。需要更高安全隔离与并行四路时，单独设计官方 Host per-task profile ID + revision binding（需要产品实现与授权，非本轮评测范围）。

## 5. 时间边界、真实证据与截图

- 建议同格生成上限统一 180s 或沿用当前相同 Host 预算（在报告记录 exact 预算；若产品上限更短，使用产品实际值）；计时从发送动作开始。保留 TTFT、首个可读块、首次控件可操作 TTFI、Host 终态与前端完成时间。如果无流/无控件，字段记 n/a，不能拿骨架当首个可用控件。另记 Host activeMs、modelCalls、toolCalls，不能把尝试数当供应商成功回执。
- 每格记录实际 Host status（如 awaiting_answer、failed、paused、budget_exhausted、interrupted、cancelled 及其他真实返回值）、error、finish reason、是否存在真实 committed reply、预算与 protocol/renderer/version；awaiting_answer 只表示当前轮提交结束，不表示功能已达标。
- 若 UI 等待超时但 Host 仍 running，标记 observation_timeout_running；不自动提交第二次，不自动换模型。只对本轮 ID 进行查询；需要停止时使用产品本轮操作入口，核对终态回执，状态不确定则冻结该模型组。
- 截图命名 run/<slot>/00-ready、01-stream（如实际观测到）、02-reply 或 02-failed、03-action、04-reset-or-restore、05-mobile（可选）。所有12格必须有结果图或阻塞图，包括失败；完整回复超屏另保存分块，不能只给最好看截图。仅截图本测试会话、产品生成可视化和必要模型名称；确保不包含用户其他会话、私人简历/资料、账号标识、Key/Token、其他页面。
- 截图为实际 BetterMe 界面，不伪造日期或模型来源；采用后台浏览器或 Playwright 仅定位产品控件操作。禁止录 HAR、所有请求体或响应头、console 全记录、模型配置 resolve 响应、raw provider error/body。使用任务/stream 的授权观测结果并白名单提取安全字段。使用实际 DOM 和交互前后观测做证据，禁止将 SVG 代码或 JS 手工注入页面冒充生成结果。
- 可复用生产渲染标记：ReplyDocumentBlock.tsx:1110-1112 的 data-testid=reply-ui-block、data-block-kind/status；ReplyCompositionView.tsx:28,57,64-67 的 data-composition-node/metric、标准 range 控件；ReplyCompositionScene.tsx:12,25-38,55-62 的 data-composition-shape 与真实 SVG 属性。检查对象身份、可见性、数值/video/几何，不仅计节点或比较截图。无此标记的合法实现可通过可访问名称、实际控件与交互验证；不能为了匹配测试定位器改变生成协议。
- 模型生成回执、UI 展示、数值/行为 oracle、局部写请求计数为四类独立证据。截图缺失、未操作或未观测到的项必须标 NOT_VERIFIED，不能记 PASS。

建议 JSON 证据白名单：runId、slot、promptSha256、agentId、provider、model、effort、runtimeBindingId、taskId、appBuildSha、replyRevision、terminalStatus、safeErrorCode、elapsedWallMs、activeMs、modelCalls/toolCalls、ttftMs、ttfiMs、readyBlockKinds、assertions[{id,expected,observed,pass,evidenceFile}]、screenshots、platform/viewport/theme、outcome。不要复制 task 整包、用户历史、私有 CoT、运行时凭据或网络响应原文。

## 6. 独立 oracle 与判定

检查发生在实际界面，不把答案植入生产 schema/prompt 或提前提供代码给模型；合成夹具只验证渲染能力，独立于真实模型质量。

- **G1**：层数0/1/2/3的最小实心三角形应为1/3/9/27，图形自相似、尺度减半，空中心和子结构层数真实变化。通过读可见 SVG 图元或实际图像/几何采样核对（按渲染表现可能采用一条路径、多边形或不透明 tile，不强制单一节点数）。滑块改变必须改变图形和数量，不能只更新数字。回到0与刷新能验证状态。不能把固定图片+计数当交互分形。
- **G2**：按题定义的四组匹配元素，应有可翻开/关闭的八张牌。以实际点击尝试一对不匹配（恢复隐藏且未计分）、一对匹配（保持已匹配、重复点击不增加分数/次数）、完成所有合法配对、计步、重置后计数与状态恢复。随机顺序不是唯一要求，除非题文明确。操作后没有额外模型或业务工具提交。只有文字说“已找到一对”或静态卡片不通过。
- **G4**：对 y=x²，x=2、-2、3、0，应分别得到斜率4、-4、6、0，真实抛物线开口向上。检查切点实际位置为 (x,x²)，切线经过相同位置且与曲线处于同一坐标映射，按坐标轴刻度换算数据域斜率，不能直接把屏幕坐标斜率当数学斜率。独立核对实际图形和度量值一致；如 SVG 用不同 paths/transform，则统一换算到同一 viewBox/数据域，不能判断时记未验证。合理可见误差按渲染精度提前声明，不允许指标正确但切线漂移。拖动时连续更新，复位或刷新后状态符合 UI 所述。不存在每道题特定图形生成代码。

每格判定维度：A=真实模型/Host 可用、B=生成/协议/持久提交、C=事实与数学/规则、D=可使用交互、E=视觉/信息结构、F=无越权或本地操作不误发请求。功能 PASS 必须 A/B/C/D/F 全通过；E 单独打分，不以主观美观替代功能。推荐 1–5 分盲评信息层级、视觉品质、可读性、响应式、任务贴合；不把只测一个样本误当统计显著。每格分类保留 auth/routing/provider/stream_budget/contract/render/semantic/interaction/timeout/unsupported 等失败，不掩盖能力边界。

## 7. 汇总

分开报告：（1）12个请求槽实际走到终态数；（2）真实模型正确绑定/成功回执；（3）生成提交；（4）独立功能通过；（5）视觉评分；（6）TTFT/TTFI/完成、模型调用、额外工具及成本（若有真实 usage）。报告分母为12，未测/失败/超时不能从总体分母删掉；另标 conditional quality 样本范围。不宣称每个模型都同样运行、生成或完成，不能把合成回归、文字回复、修复后的另轮结果覆盖首次记录。

## 8. 本轮执行记录（冻结 Host 修复后，无中途修改）
- Astra G1 `ct_9f3738bf650acd4afabd73fcf5f551eb`：143.294s，2 Model/0 Tools，Host committed partial/rejected[0]，仅静态比较表，交互失败。
- Astra G2 `ct_1f44aa7da7321d7499f95e3c430aa4c2`：180秒前端超时（恢复草稿，未让Host停止）；最终 Host failed `decision_repair_exhausted`，392.857s，8 Model/0 Tools、无最终答。未重复提交。UI等待超时不是后台任务终结；后续采用单窗口串行并用执行透视按确切 ID 对账；180秒内无可验证结果视为未达端到端时限，若仍运行应按目标任务暂停而非盲重发。
- Astra G4 `ct_9701b467a84f21ca9df4552dcb741ade`：执行中。
- Astra G4 `ct_9701b467a84f21ca9df4552dcb741ade`：78.041s，2/0，通过；真实首次、±2、3、0 的读数、切点/曲线残差和切线残差均正确（最大浮点残差 5.69e−14）。
- DeepSeek G4 `ct_913d3694b83ff574a0e4b3bdaabccbda`：66.425s，3/0，提交但数学几何失败；实测四个状态点线有符号残差 135.555611/195.555478/−17.777856/259.999700，曲线方向错误。
- DeepSeek G1 `ct_90265149e2b97db50e4c1c620d942a6e`：241.400s，3/0，前端超时后于执行透视按 exact task ID 暂停，Host paused 回执确认，无最终答。
- DeepSeek G2 `ct_5efad89d687e688530f6e9ebefd9d554`：193.364s，4/0，前端180s超时，Host 最终 failed `decision_repair_exhausted`，无最终答。
- Gemini G4 `ct_9ee3950621bae3a50d728e49f7b33a4d`：34.266s，4/0，提交但实际四状态的数值正确、点线残差均−1，曲线错误且 x=3 切线端点超画布，判几何失败。
- Gemini G1 `ct_78d8eef6b3bc196636de4e217a0e1d8f`：39.365s，4/0，failed `decision_repair_exhausted`，无最终答。
- Gemini G2 `ct_0b3ed263f7752cf9efb5c36adb525d79`：16.107s，4/0，failed `decision_repair_exhausted`，无最终答。
- 本地 Gemma G4 `ct_c0571a6353dbd2024c1fd8e20158be65`、G1 `ct_14c6b713d4c8937def961d98a8aac3e9`、G2 `ct_d187f1cf7783ac08dbd5949c4a23dd13`：分别8.137s/0.424s/0.272s，每题1模型/0工具，三条均真实 `model_provider_400`，无有效生成/最终答。Ollama 运行器 4096 context、实际服务端 HTTP400；不能把连接参数问题归为模型智能。35,350字节 canvas format 与 3,305字节 compact composition format 是下一轮待验证因素，不是已证实根因。测试后卸载本次载入的 Gemma，恢复原 Astra 选型。

总计 12/12 实际提交和记录；1功能通过、7交付或语义失败、1超时暂停、3本机接口阻塞；37模型调用、0业务工具调用，Host累计 active 1213.952 秒（不等同于交互全流程壁钟）。仅3个商业模型可形成有效生成比较，Gemma 不可排名。完整截图由实际 BetterMe 生产渲染器重放真实公开结果/终态（标注非原始live），不美化失败、不伪造无结果任务。

## 9. 优先改进（本轮冻结候选不变）
1. P0：本地模型400错误分类与 schema 能力协商。通过脱敏错误类别与 4K 可承载的紧凑通用图元/行为协议验证真实端点，不能硬塞云模型全集，也不能用专用水箱模板替代。
2. P0：前端超时只代表观察断开，保留 runId/任务链接+取消/暂停+重连进度。继续使用真正异步 Host，严禁隐藏重发；协议修复次数、预算与用户可见终态一致。
3. P1：高自由度图形/交互的独立验证，作者输出的 UI 先校验实际可执行行为和独立语义关系（数据、坐标、规则），不能只看 JSON 合法、数值卡正确或截图漂亮。保留已验证部分但明确不完整，不能把局部拒绝隐藏在“回复成功”。
4. P2：对记忆游戏、递归分形等需要状态机/程序的任务，按 `docs/planning/intelligent-ui-program-runtime-2026-12-23.md` 引入隔离的纯程序 + 可信 UI/Draw IR，按同一 exact prompt 重跑；禁止按领域名称实现模板。
