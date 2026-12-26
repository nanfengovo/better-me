# 动态 UI 独立验收准备 · 2026-12-24

本条是独立 fixture/Host 验收和后续真实浏览器操作规程，不是新功能端到端验收结果。与主线 motion/V2 文档并列，由 root 汇总进 current context。所有验证只使用虚构任务、自建 loopback 合成 provider 与临时隔离账号；不启动商业模型、不接触用户的聊天/简历、现存账号和凭据。测试场景仅用于 QA，不能复制到产品路由、prompt、模板库或模型选择逻辑。

## 1. 机制验收与真实模型对照分离

- **独立 holdout** `oscillator`：受控二维简谐振动。20.5 秒时间轴中可生成 >=100 个连续绝对时间投影，频率变化、可拖拽自由锚点影响振幅；非抛物线，无网络或真实资料。
- **同题参考** `projectile`：原用户已提供自然语言 P01，采用合成、独立公式 oracle (T/H/R、端点 y≈0、物理参数) 检查 runtime。并非 Gemini 回答的复刻，不声称商业模型达到这一水平。实际它只展示了基础时间动画与参数联动，不是完整教学产品。
- **真实模型组**：同一原题/同模型+/同授权条件复验，与此合成测试完全独立；另外可采用未经脚本固定的陌生程序（例如二分查找过程、分子扩散等）。明确是新生成的真实模型、Agent及模型ID、任务receipt；不将实际模型答案过滤为合成 fixture。旧 P01 产物不能用于新动画能力的真实性证明。
- **完整性边界**：前端的实际 DOM 变更及 sequence 不是物理绘制 FPS、也不是 host/worker 单在途的完整证明。内部单在途和拒重放靠已有 unit / worker / Host tests，同时浏览器记录连续 sequence、真实几何、0额外调用；如发现序列跳号（DOM合并/丢帧）不猜测内部原因，记录失败与对应证据。

## 2. 运行命令（待资源充足、主 Agent 排期）

每条都单独执行，禁止同时重启四个浏览器。以下命令默认一个单独 browser，使用真实 BetterMe app + 独立 Host + 合成 provider；新脚本复用 `verify-progressive-ui.mjs` 的隔离端口、临时账号和网络白名单。非本机开发模式需明确指定候选构建目录及实际 Electron 入口；旧本地生产版不能作为候选产物。不要手工复制身份、模型密钥或账号数据。

```sh
NODE_OPTIONS=--max-old-space-size=384 node --test scripts/verify-program-ui-motion.test.mjs
# 上面仅 fixture oracle 算法检查；以下是 Host 实际 QuickJS 授权投影
(cd apps/agent-host && NODE_OPTIONS=--max-old-space-size=384 node --import tsx --test ../../scripts/verify-program-ui-motion-contract.test.mjs)
# 下面才是浏览器实测（暂缓）
BM_PROGRAM_LOCAL_QA=1 BM_PROGRAM_MOTION_QA=oscillator node scripts/verify-progressive-ui.mjs
BM_PROGRAM_LOCAL_QA=1 BM_PROGRAM_MOTION_QA=projectile node scripts/verify-progressive-ui.mjs
# 两个反例独立执行：请求失败；误发 HTTP200 text/html（先前实际资源路径问题）
BM_PROGRAM_LOCAL_QA=1 BM_PROGRAM_MOTION_QA=oscillator BM_PROGRAM_MISSING_WASM=1 node scripts/verify-progressive-ui.mjs
BM_PROGRAM_LOCAL_QA=1 BM_PROGRAM_MOTION_QA=oscillator BM_PROGRAM_MISSING_WASM=html node scripts/verify-progressive-ui.mjs
# 生产候选目前只能验证显式 Host 手动 seek，不假装自动播放可用。
BM_PROGRAM_LOCAL_QA=0 BM_PROGRAM_MOTION_QA=oscillator BM_PROGRESSIVE_WEB_DIST=/absolute/isolated/candidate/dist node scripts/verify-progressive-ui.mjs
BM_PROGRAM_LOCAL_QA=0 BM_PROGRAM_MOTION_QA=projectile BM_PROGRESSIVE_ELECTRON=1 BM_PROGRESSIVE_WEB_DIST=/absolute/isolated/candidate/dist node scripts/verify-progressive-ui.mjs
```

注意：`BM_PROGRESSIVE_ELECTRON=1` 原 harness 使用独立隐藏窗口及当前 `apps/desktop/dist/main/index.cjs`，并非已签名安装的 BetterMe.app。实际装包 smoke 另需在临时 profile 的 exact candidate 执行同一脚本入口或等价 fixture，不接触用户安装数据。生产/DEV 分界源于 `ProgramUiHostView.tsx:63` 和 `ProgramUiPreviewBridge.tsx:30` 的明确 opt-in；不要为过测试而删 gate。后续如通过正式 admission 启用 production local，再将该验收模式提升为全自动动画验收。

每次打印 `OUTPUT /tmp/bm-progressive-evidence-...`；通过则 `program-motion-qa-report.json` 记录 synthetic、fixture、执行模式、实际可见/实际可用/正式 DOM 首次时间、前后 task POST 及 fixture model calls、frame sequences、每帧几何和正确性、速度、拖拽、宽度检查、WASM响应；输出 `motion-early-commit.png`、`motion-fast-paused.png`、`motion-mobile.png` 等实际截图。首可用与 final 时间包括人工合成 barrier，**不可用于真实模型耗时比较**。缺 WASM 则断言最后有效快照保留，无自动重新提交或服务器执行，显式恢复按钮可见。截图只由实际浏览器生成。

实际验证顺序：等待 live candidate → 确认时间轴 0 → 单步成功、provider 尚未 terminal → 保持下一轮草稿和光标 → 正式 exact handoff 无自动重播 → 0.5x/2x/1x 独立播放并确认停止 → 长 holdout 100+ DOM frame receipts → 参数改动 → 拖拽键盘/指针（精确授权形状、实际视图坐标） → 刷新保留确认值且无自动播放 → 390px宽度无节点横向溢出与 reduced motion 手动路径。检测首可用不是只检测按钮；必须观察 sequence+1 和正确画面。冷/暖 worker 测量与实际 browser paint 分开。

本轮实际已运行：`verify-program-ui-motion.test.mjs` 3/3（96ms，Node vm fixture oracle/100输入，不是隔离安全证明）；`verify-program-ui-motion-contract.test.mjs` 2/2（1.24s，真实 Host QuickJS admission，两个 exact fixture 都获得 timeline proof + geometryChanged，oscillator 额外实际 manual drag 40/80、sequence2）；脚本语法检查通过，未启动浏览器。计时是单元测试进程 wall-clock，不是模型/浏览器延迟。

还待补：正式装包本地动画 admission、实际帧率/主线程占用（用 DevTools 独立测，不用 DOM acknowledgment 估计）、触屏实体、隐藏与失焦真实浏览器、还原后不同 owner、超窄侧栏实机、错误/撤销跨 owner 的 Host 负例复验、完整 builds/CI。未运行成功的浏览器/生产/商业项均保持待验。

## 3. 真实侧边页面对照规程（不是合成脚本）

使用独立 QA 会话且账号保持已有已授权 API/CLI 配置；旧草稿另存本地绑定、不要发送、不要重启/改账号默认或打开用户资料。发送原题一次，模型应自主选择表现，记录 t0/首可见/首可操作/terminal（已有 task receipt/模型计费记录另记）。有 timeline 才点击实际按钮：播放期间确认可见场景变化、指标/时间联动；暂停后等待一个在途帧再检查稳定；两种速度用同样观察窗；单步、拖拽有 proof 才执行。验证同一公式/条件、撤回/改需求是否保留独立局部状态，错误时不重复商业请求。没有自动播放/拖拽如实记录，不能用合成 fixture 截图代表该模型。页面录屏/截图仅包含自己创造的虚构内容；不得包含真实简历和用户其他窗口。

## 4. L2 MCP Apps 对当前源码的只读勘察（未联网，未改核心）

| 已有实现 | 证据 |
|---|---|
| 正式本地受审内置微应用构建器，hash pin + 固定 CSP + in-memory esbuild | `apps/agent-host/src/sandbox/build-service.ts:31–61` 明确拒绝任意模型代码，/sandbox/build HTTP `apps/agent-host/src/http/device-and-automation-routes.ts:644–647` |
| 可见 iframe 宿主 + opaque origin + 自有窄消息桥 | `apps/web/src/components/SandboxedAppHost.tsx:125–150,173–218,512–525`，sandbox=allow-scripts、srcDoc。上行允许 ui/ready 与少数业务动作，Offer/STAR 为专门受权投影；非 MCP Apps 通用协议 |
| 微应用注册/窗口路由 | `apps/web/src/lib/micro-app-registry.ts:12–35,336–363`；`apps/web/src/components/desktop/DesktopShell-stage.tsx:291–293`。本地注册与 mount 不能直接拿不可信 HTML 字段拼进同一信任路径 |
| MCP SDK 连接和已批准工具/资源 | `apps/agent-host/src/career-mcp/client.ts:34–38,98–112,116–145`：reviewed manifest、server/tool allowlist、exact-input、timeout、opaque result trust，client capabilities 当前为空；`apps/agent-host/src/career-studio/mcp-client-http.ts:127–160`：精确调用批准、配额、原子未知态、不重放 |
| 外部结果 UI | `apps/web/src/components/CareerTrustPanel.mcp.tsx:31–37,48–50`、`CareerTrustPanel.contracts.ts:34–41` 当前仅展示不可信文本；没有 `ui://` resource → iframe capability 执行路径 |
| 对话 ReplyDocument | `packages/agent-contracts/src/reply-document.ts:1010–1017` 当前仅既有受控 blocks/Program UI，没有 MCP Apps 资源 block、lease binding 或 verified HTML artifact |

**MVP 最小缺口**：不放宽 built-in pinned hash、不把远端 HTML 直接装进现有 registry。另设受审 Host adapter 消费 MCP 工具元数据与精确 URI，固定 MIME、size、hash、owner/connection/tool/call/response 绑定（需要完整、可验证的授权，当前 SDK 默认 capability 为空不能假装已经握手）。从已获批准的 resource/read 构造 immutable **临时** presentation receipt，不授予工具、内网请求、文件/存储能力。专门 frame host 使用独立无 cookie origin / opaque sandbox 与可靠 CSP（禁止脚本外连、导航外传和未授权资源；不能依赖 iframe 属性一层），受控消息 JSON-RPC schema/方法 allowlist/size/rate/lease，拒绝错 source/晚事件/未知方法；必要动作只转成 Host broker 的显式一次调用预览，尤其不把 iframe 的“已批准”当真。纯计算只收最小必要数据。安全例：恶意 html/fetch/navigation、假 window、跨 owner、stale resource/hash、未知 MIME、超预算与重播、disconnect/cancel 清除活跃 frame、重复消息 id。首先独立合成 MCP fixture 的 read-only UI 和 iframe 任何动作不触发 tool POST，再补合法交互与撤权。后端 sandbox 宿主输出用同样受审 artifact/预览路由，不把宿主端口、任意 HTML/JS 或原始工具结果提升为 trusted UI。

后续正式协议实现请独立核对官方版本、语法和安全边界；这里仅依据当前本地代码，不声称对任何 MCP Apps 版本已兼容。
