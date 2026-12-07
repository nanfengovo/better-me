# 02 — `apps/agent-host` 逐文件架构与代码全量审计台账

> **审计分片**：`shards["audit-agent-host"]`（共 **493** 个文件，**133,751** 行）  
> **北极星准绳**：Open-source-ready General Desktop Agent OS（跨领域插件化扩展性、严格 `ownerId`/租户与交互租约隔离、零个人求职单用户死编码假设、深模块边界、状态机并发安全与高吞吐 I/O 性能）  
> **只读基线声明**：全量审计过程 100% 只读，未修改任何既有工作树文件。

---

## Batch 1 阶段总结：Host 入口与统一任务执行内核（`root` + `src/*` 顶层 + `src/kernel/*`，50 文件 / 9,313 行）

### 1. 设计意图 vs 实际实现落差（Intent vs Reality）
- **设计意图**（对齐 `CONTEXT.md` 与 `apps/agent-host/README.md`）：`AgentTaskKernel` 旨在作为通用 Agent 执行内核（承载目标、观察、自主决策、权限与根账预算约束、中断恢复与结果验证），由 `server.ts` 提供基于 `HttpOnly` Cookie + `X-BetterMe-Owner` 的严格多账号（`ownerId`）隔离宿主。
- **实际实现落差**：
  1. **内核与职业垂直业务强耦合，缺乏通用领域注册协议**：`apps/agent-host/src/kernel/service.ts:109-123` 的 `TaskDefinitions` 硬编码了 13 种求职/成长专属任务（`resume_tailor`、`jd_match`、`mock_interview`、`career_coach`、`studio_committee` 等），连内部命名（`CareerTaskAccess`、`CareerTaskError`、`careerClosingReserve`、`career-task-writer.sqlite`）及检索词表（`kernel/evidence-bilingual.ts:28-191`）均写死在 `kernel/` 内，第三方开源开发者无法在不修改 `kernel/service.ts` 源码的前提下注册新领域 Agent 任务（如邮件整理、代码评审、财务报销、本地研究）。
  2. **“动态工具合成”实为封闭单配方概念验证（PoC）**：`kernel/tool-builder.ts:7,15,31,63` 与 `kernel/capability-discovery.ts:13-21` 仅支持唯一硬编码配方 `TOOL_RECIPE = "material-lines-v1"`（按换行切分非空行）。更关键的是，在 `invokeTaskTool`（`kernel/tool-builder.ts:63-65`）中，宿主在耗费模型调用与 QuickJS 沙箱执行后，直接调用宿主自身原生 TypeScript 函数 `expected({text})` 计算期望输出并与沙箱输出做 `isDeepStrictEqual` 比对后返回 `verified.records`——这意味着宿主早已拥有确定性原生实现，模型动态写代码在运行期并无真实新能力产出。
  3. **Era 1/2 LangGraph 历史遗产残留**：`apps/agent-host/src/index.ts:15-28` 与 `apps/agent-host/src/tool-adapter.ts:1-98` 从真实运行入口 `src/cli.ts` 完全不可达（零生产引用），却仍在 `package.json:24-27` 保留整套 `@langchain/langgraph*` 重依赖，仅剩只读检查点兼容回读还在引用 `checkpointer.ts`。

### 2. 核心逻辑 Bug、状态机/并发风险与多租户安全缺口
1. **[P0 逻辑 Bug] `resume_tailor` 创建私有远程源时漏写云端出境同意书，导致授权云模型必返 403**（`apps/agent-host/src/kernel/service.ts:1008-1014` vs `848-853`）：
   - `grantProjectRemote`（`service.ts:851`）在授予私有/内网远程源时会调用 `await this.recordTaskCloudConsent(s.task.id, grant)` 落盘 `cloud-egress-consents.json`；而 `create()`（`service.ts:1008-1014`）为 `resume_tailor` 处理 `data.remoteSources` 时**完全遗漏了 `recordTaskCloudConsent` 调用**。当 `run()`（`service.ts:1049-1050`）执行 `bindGrantsForTaskEgress(t.id, egressGrants, taskConsents)` 时，`taskConsents` 为空对象，导致用户显式勾选 `allow_specific_cloud` 的任务在启动时无条件被拒绝（`private_source_egress_denied`）。
2. **[P0 CLI/路径 Bug] `--checkpoint-dir` 命令行参数未拼接文件名，直接把目录当 SQLite 文件打开**（`apps/agent-host/src/cli.ts:54,78,97,103,128` + `apps/agent-host/src/checkpointer.ts:22-25`）：
   - `resolveCheckpointPath(override)` 在环境变量 `AGENT_CHECKPOINT_DIR` 分支会 `path.join(fromEnv, "checkpoints.sqlite")`（`checkpointer.ts:25`），但在 `override`（来自 `cli.ts:54` 的 `--checkpoint-dir <dir>`）分支直接 `if (override) return override;`（`checkpointer.ts:23`）！结果：① 若传入已存在目录，`SqliteSaver.fromConnString(dir)` 因无法将目录作数据库文件打开而静默退化为内存 `MemorySaver`（`checkpointer.ts:51-55`），重启即丢状态；② `cli.ts:97,103,128` 使用 `path.dirname(cpPath)` 派生 `oidc.json`、`builtin-idp` 和 `model-pricing.sqlite`，导致这些文件被错误写到 `--checkpoint-dir` 的**父级目录**！
3. **[P0 多租户/重启可用性 Bug] 公开分享路由 `/api/v1/agent/career-studio/public/*` 依赖懒加载内存缓存，服务重启后全量 404**（`apps/agent-host/src/server.ts:435-436,582,669-672,1088-1089`）：
   - `server.ts:669-671` 遍历 `owners.values()` 调用 `owner.peekStudioHttp()?.handlePublic(...)`。但 `owners` 仅在该 owner 发起私有鉴权请求时才懒创建（`server.ts:1088-1089`），且 `studioHttp` 也仅在访问私有 `/career-studio/*` 时才懒初始化（`server.ts:435-436`）。因此 **Agent Host 进程一旦重启，所有已发布的公开 Capsule / MCP 端点全部返回 `404 public_capability_unavailable`**，直到对应账号本人在浏览器重新登录并打开一次 Career Studio；且多租户下线性扫描 `owners.values()` 为 $O(N)$。
4. **[P1 多租户与宿主机隔离缺口] 硬件镜像、手机操控、桌面 CUA、Vork 渲染与本地目录扫描脱离 `ownerId` 隔离边界**（`apps/agent-host/src/server.ts:611-615,721-932,1014-1087`）：
   - `activeDeviceMirror`、`activePhoneUse.{driver,navigator}`、`activeCuaDriver`、`vorkService` 均为进程级全局单例（`server.ts:612-615`），任意已登录 `principal.id` 均可并发调用 `/phone-use/{tap,swipe,type,key}` 或 `/cua/{invoke,run}` 抢占同一台宿主机屏幕与输入焦点，无跨账号设备排他租约。
   - `POST /api/v1/agent/evidence-harvester/scan-local-dir`（`server.ts:1066-1079`）未像 `compositeBroker`（`server.ts:340-341`）那样传入 `forbiddenRoots`（`identityRoot`、`checkpoints` 目录等），多账号部署下存在扫描宿主机敏感目录风险。
5. **[P1 协议边界 Bug] `project_understanding` 空证据集触发 `z.enum([])` 异常**（`apps/agent-host/src/kernel/model-protocol.ts:98-100` + `project-understanding.ts:53,69,116`）：
   - 当项目任务执行 `grantProject` / `revokeProjectGrant` 后，`invalidateProject`（`project-understanding.ts:69`）将 `agentContextFloor` 推至 `session.messages.length` 并清空 `exposedEvidenceIds`；若下一轮以空文本启动且预算迫使直接进入 `forceSynthesis`，`projectReplyContract`（`project-understanding.ts:116`）生成的 `evidenceIds` 为 `[]`，传入 `model-protocol.ts:100` 的 `z.enum(evidenceIds)`（未做类似 `project-quote-review.ts:77` 的非空守卫）将直接抛错或构造永假 Schema。
6. **[P1 JSON 修复器静默吞括号] `repairFreeChatJsonEnvelope` 对错配闭合括号直接丢弃**（`apps/agent-host/src/kernel/free-chat.ts:73-81`）：
   - 当栈顶括号类型不匹配时（如 `{"a":[1}}`），第 79-80 行直接 `continue` 丢弃闭合符而非保留原字符交由 `JSON.parse` 触发标准修复轮次，可能将结构损坏的 JSON 静默拼接成语义错乱的对象。

### 3. 性能与资源瓶颈
1. **每次任务 Checkpoint 触发双重同步 `DELETE` 日志模式 SQLite 落盘 + 全量 JSON 镜像重写**（`apps/agent-host/src/kernel/task-journal-store.ts:90-108,130,200-208`）：
   - `task-journal-store.ts:130` 强制 `PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;`（未使用 WAL），每次 `kernel.save(s)` 先执行一次同步 SQLite 写事务（`pending=1`），随后 `publishMirror` 将最大 16MB 的完整 `store` 对象序列化并通过临时文件 `fsync` + `rename` 写入 `ct_<id>.json`，再执行第二次同步 SQLite `UPDATE ... SET pending=0`！单次任务执行若有 10 个引用文件复核（`project-executor.ts:94,109`），会阻塞主事件循环执行 **40+ 次同步 `DELETE` 模式 SQLite 事务与 20+ 次多 MB JSON 全量落盘**。
2. **每账号常驻 3 个独立 `AgentTaskKernel` 实例及永久 `BEGIN EXCLUSIVE` 锁连接**（`apps/agent-host/src/server.ts:408,474,519,582` + `kernel/service.ts:151-152`）：
   - 每个 `owner` 懒创建最多 3 个内核实例（`careerTasks`、`learningKernel`、`growthKernel`），每个实例在 `career-task-writer.sqlite` 上开启 `BEGIN EXCLUSIVE` 并常驻持有连接直至进程退出，同时 `owners` Map（`server.ts:582`）与 `TaskRunLifecycle.revoked` Set（`kernel/task-run-lifecycle.ts:41,122`）永不淘汰，多账号长周期运行存在显著内存与 FD 泄漏。
3. **热路径高频全量 `structuredClone` 与 `JSON.stringify`**：`kernel/service.ts:201,206,256`、`task-journal-store.ts:53,59` 及四大执行器准入前 `Buffer.byteLength(JSON.stringify(s)) > 8*1024*1024`（`bounded-model-executor.ts:37`、`conversation-executor.ts:119`、`paged-decision-executor.ts:87`、`project-executor.ts:195`）在每次模型/工具步进中对数 MB 状态重复深拷贝与序列化 4–6 次。

---

### Batch 1 逐文件台账（File-by-File Ledger，共 50 个文件）

#### 1.1 包根与顶层宿主入口（10 文件）

##### `apps/agent-host/README.md`
- **行数**：63 | **职责**：Agent Host 本地启动参数、HTTP 路由清单、多账号会话/OIDC 与沙箱安全边界说明文档。 | **使用状态**：`ACTIVE`（文档）
- **目录与组织**：位置合理，但第 25 行硬编码了 `node_modules/.pnpm/better-sqlite3@12.11.1/...` 重建命令，易随依赖升级失效；且未说明新增的 `/plans`、`/evals`、`/sources`、`/antigravity`、`/phone-use`、`/device-mirror`、`/cua` 路由。
- **改进建议**：补充完整路由矩阵表，改用 `pnpm rebuild better-sqlite3` 标准命令。

##### `apps/agent-host/package.json`
- **行数**：49 | **职责**：`@better-me/agent-host` 包清单、脚本与运行时依赖定义。 | **使用状态**：`ACTIVE`
- **逻辑/工程问题**：
  - 第 15 行：`"test": "tsx --test tests/*.test.ts"` 依赖 shell 通配符展开；当 `tests/` 下文件继续增长（当前已达 174 个 `.test.ts`）时易触及命令行参数长度上限且漏掉子目录测试，也未包含 `native-installed.acceptance.ts`。
  - 第 25-26 行：`@langchain/langgraph` 与 `@langchain/langgraph-checkpoint-sqlite` 仅服务于已退役 `410` 工作流的只读历史 `checkpoints.sqlite` 回读，主执行链路已完全迁移至自研 `AgentTaskKernel`。
- **更好方案**：用原生 `node:sqlite` 只读表查询替代 `@langchain/langgraph-checkpoint-sqlite` 读取历史表，彻底移除 `@langchain/langgraph*` 依赖；测试脚本改为 `node --import tsx --test 'tests/**/*.test.ts'`（加引号交由 Node 展开）。

##### `apps/agent-host/tsconfig.json`
- **行数**：9 | **职责**：`src/**/*` TypeScript 编译配置。 | **使用状态**：`ACTIVE`
- **逻辑/工程问题**：第 8 行 `"include": ["src/**/*"]` 未覆盖 `tests/**/*` 与 `scripts/**/*`，导致 `pnpm --filter @better-me/agent-host typecheck`（`package.json:14`）**完全不检查 197 个测试文件和 32 个脚本文件的类型错误**！
- **更好方案**：新增 `tsconfig.check.json`（包含 `src`、`tests`、`scripts`）供 `typecheck` 使用，`tsconfig.build.json` 仅包含 `src`。

##### `apps/agent-host/src/index.ts`
- **行数**：28 | **职责**：包级桶导出（Barrel file），重导出模型、旧 LangGraph 图、RunManager、Antigravity 与 `server.ts`。 | **使用状态**：`UNUSED`（生产环境零引用，`cli.ts` 直接引 `./server.js`，仅 `tests/runtime.test.ts` 引用）
- **逻辑/工程问题**：第 1-13 行文件头注释仍声称本包是“LangChain + LangGraph thin orchestration layer”，与现行 `AgentTaskKernel` 架构完全矛盾；第 16-19 行重导出了已废弃的 `tool-adapter.js`、`graphs/*`、`chat/*`。
- **更好方案**：清理退役模块导出，更新架构注释，仅保留嵌入式宿主所需的 `createAgentServer`、`ServerOptions` 与公共类型导出。

##### `apps/agent-host/src/server.ts`
- **行数**：1,301 | **职责**：Agent Host HTTP/WS 总网关、CORS/Bearer/Session+CSRF 头鉴权、按 `ownerId` 装配全量领域服务及优雅停机编排。 | **使用状态**：`ACTIVE`（核心入口，13 处生产/脚本引用，75 处测试引用）
- **>=600 行具象拆分方案**（目标拆分为 5 个聚焦模块，单文件 <= 320 行）：
  1. `src/http/transport.ts`（迁出第 231-308、618-665 行）：CORS 校验、Brotli/Gzip 响应压缩 `jsonResponse`、`readBody` 流式限长解析与 Loopback 检测。
  2. `src/http/auth-guard.ts`（迁出第 586-603、676-716 行）：Bearer 常量时间比对、Cookie 会话鉴权、`X-BetterMe-Owner` 并发竞争保护与 `invalidateCapabilitySession` 级联失效协调器。
  3. `src/host/owner-container.ts`（迁出第 334-585 行）：`OwnerContainer` 类（替代巨型闭包 `makeOwner`），引入带空闲 TTL + 引用计数的 LRU 容器管理，合并重复的 `AgentTaskKernel` 实例。
  4. `src/http/device-and-automation-routes.ts`（迁出第 720-1061 行）：将内联在 `server.ts` 中的 340 行 `device-mirror`、`phone-use`、`vork`、`cua` Zod 路由抽离为独立子路由器（与其他模块的 `handle*` 保持一致）。
  5. `src/server.ts`（保留 ~220 行）：顶层中间件串联、子路由分发表与 `drain()` 生命周期关闭编排。
- **关键缺陷与行号**：
  - `server.ts:393,399,529`：`owners.size === 0` 注入判断存在顺序耦合隐患——在多账号测试中第一个访问的账号拿到注入的 `opts.chatGptService` / `opts.antigravityService` / `opts.evalDbPath`，后续账号静默回退默认实例。
  - `server.ts:408,474,519`：单账号创建 3 个独立 `AgentTaskKernel`，造成 SQLite 写锁与内存三倍开销。
  - `server.ts:582,332,584`：`owners`、`codingOwners`、`capabilityOwners` 无界驻留内存，无空闲释放机制。
  - `server.ts:612-615,721-932,1033-1061`：`activeDeviceMirror`、`activePhoneUse`、`activeCuaDriver` 全局共享，缺少 owner 排他设备控制租约。
  - `server.ts:669-672`：公开路由 `/api/v1/agent/career-studio/public/*` 仅遍历已加载内存 `owners` 且依赖懒初始化 `peekStudioHttp()`，进程重启后所有公开链接失效返回 404。
  - `server.ts:790-791`：`wsUrl` 硬编码 `ws://127.0.0.1:${actualPort}`，在远程绑定或 TLS 反向代理下返回不可达地址。
  - `server.ts:1066-1079`：`/evidence-harvester/scan-local-dir` 未传入宿主私有目录黑名单 `forbiddenRoots`。

##### `apps/agent-host/src/cli.ts`
- **行数**：140 | **职责**：命令行参数解析、检查点与内建/外部 OIDC 初始化、启动 `createAgentServer`。 | **使用状态**：`ACTIVE`（`package.json` `start`/`dev` 入口）
- **关键缺陷与行号**：
  - `cli.ts:50`：`parseInt(next, 10)` 未校验 `Number.isInteger(port) && port >= 0 && port <= 65535`，传入 `--port abc` 会把 `NaN` 传给 `server.listen`。
  - `cli.ts:54,78,97,103,128`：`--checkpoint-dir` 原样传给 `resolveCheckpointPath(checkpointDir)`，而后者将参数视为完整文件路径而非目录，导致 SQLite 打开失败降级为内存模式且周边数据库落错父目录。
  - `cli.ts:138-140`：未注册 `SIGINT` / `SIGTERM` 信号处理器调用 `server.close()`！在 `pnpm dev` 或 Docker/Electron 停止子进程时，直接强退而不触发 `server.ts:1245` 的 `drain()` 刷盘与临时克隆清理。
- **更好方案**：增加端口与路径校验，修复 `resolveCheckpointPath` 目录语义，并绑定 `SIGINT`/`SIGTERM` 优雅调用 `server.close()`。

##### `apps/agent-host/src/model.ts`
- **行数**：123 | **职责**：基于 `@langchain/openai` 构建 OpenAI 兼容模型与自定义 `DeepSeekChatModel`（保留 tool-loop `reasoning_content`）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`buildModel`、`DeepSeekApiError`、`ModelSettingsSchema` 活跃；`ModelSettings` 接口外部零直接引用）
- **关键缺陷与行号**：
  - `model.ts:44-50,99`：错误文案硬编码中文且耦合 DeepSeek 品牌；第 112 行当 `apiKey` 为空字符串时回退 `"mock-key"`，对需要真实鉴权的兼容端点会产生困惑的远端 401 而非本地配置提示。
  - `model.ts:98`：仅靠正则匹配官方域名 `https://api.deepseek.com` 才启用 `DeepSeekChatModel`，用户通过企业网关/自建代理访问 DeepSeek Reasoner 时会退化为普通 `ChatOpenAI`，丢失多轮工具调用中的 `reasoning_content` 导致 400 报错。
- **更好方案**：优先根据 `provider` 字段或模型能力元数据（而非硬编码 URL 域名）启用 reasoning content 回传适配器。

##### `apps/agent-host/src/telemetry.ts`
- **行数**：400 | **职责**：HTTP 路由环形缓冲区延迟分位数统计、SQLite 慢查询 `AsyncLocalStorage` 追踪、`Server-Timing` 响应头注入与事件循环延迟采样。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`currentSqliteRequestDbMs` 外部零引用，仅模块内第 272 行调用）
- **关键缺陷与行号**：
  - `telemetry.ts:66,231`：`slowQueryListeners` 为模块级全局 `Set`，同一进程内启动多个 `createAgentServer`（如并发集成测试）时，慢查询会跨实例互相污染串流。
  - `telemetry.ts:296-311`：当 `res.writeHead(status, headersArray)` 传入数组格式 headers 时，回退分支调用 `res.setHeader(...)` 再调用 `origWriteHead(status, headersArray)`，在 Node HTTP 中会与数组头冲突或覆盖。
  - `telemetry.ts:178-188`：`normalizeAgentHostRoute` 未归一化 `/api/v1/agent/plans/:planId`、`/api/v1/agent/sources/*`、`/api/v1/agent/evals/runs/:runId` 等后期新增的自定义前缀 ID（如 `plan_`、`src_`），高基数路径会不断挤占 `MAX_ROUTES = 64` 环形桶（第 7、237 行）导致核心路由指标被频繁驱逐。
- **更好方案**：将 `slowQueryListeners` 收敛进 `sqliteAsyncContext` store，补齐所有业务 ID 前缀的路由归一化规则。

##### `apps/agent-host/src/checkpointer.ts`
- **行数**：57 | **职责**：解析默认检查点路径并初始化 `@langchain/langgraph-checkpoint-sqlite`（失败时降级 `MemorySaver`）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `checkpointer.ts:22-25`：`if (override) return override;` 与 `cli.ts` 的 `--checkpoint-dir` 语义矛盾（若传入目录则缺少 `checkpoints.sqlite` 文件名，若传入文件则破坏 `cli.ts` 的 `path.dirname(cpPath)` 假设）。
  - `checkpointer.ts:51-55`：原生 SQLite 加载失败时仅打印 `console.warn` 并返回 `MemorySaver`，无显式健康状态标记。
- **更好方案**：统一导出 `resolveDataRootDir(overrideDir?)` 与 `resolveCheckpointFilePath(dataRootDir)`，彻底消除目录/文件路径混用歧义。

##### `apps/agent-host/src/tool-adapter.ts`
- **行数**：98 | **职责**：将 `@better-me/opportunities` 的 `ToolDefinition` 包装为 LangChain `DynamicStructuredTool`。 | **使用状态**：`UNUSED`（生产运行入口零可达，仅 `src/index.ts` 与 2 个旧单测引用）
- **关键缺陷与行号**：
  - `tool-adapter.ts:49`：`idempotencyKey = "${safeScope}:${idPrefix}:step-${opts.stepIndex}"` 绑定在适配时的静态 `stepIndex` 上；同一 step 内模型并发调用同一工具两次会产生完全相同的幂等键冲突！
  - `tool-adapter.ts:68`：每适配一个工具就新建一个单元素 `createToolRegistry([definition])`。
- **更好方案**：随退役 LangGraph 工作流一并归档移除；若保留需在每次 `func` 调用内递增单调调用序号生成唯一 `idempotencyKey`。

---

#### 1.2 统一任务执行内核 `src/kernel/*`（40 文件）

##### `apps/agent-host/src/kernel/service.ts`
- **行数**：1,376 | **职责**：`AgentTaskKernel` 聚合根，负责 13 类任务创建、幂等与版本 CAS 校验、单写者锁、根任务族谱（Root Lineage）累计账本、证据与云端出境同意书管理、执行器装配及恢复/暂停/撤权。 | **使用状态**：`ACTIVE`（内核中枢，15 处生产/脚本引用，36 处测试引用）
- **>=600 行具象拆分方案**（目标拆分为 6 个模块，单文件 <= 280 行）：
  1. `src/kernel/writer-lock.ts`（第 144-165 行）：单写者串行队列 `atomic()` 与进程排他锁管理。
  2. `src/kernel/lineage-and-budget.ts`（第 213-402、1347-1355 行）：`rootState`、父子任务族谱校验、跨工作区 `legacyScope` 关联与预算预留/调整服务。
  3. `src/kernel/egress-consent-store.ts`（第 809-939 行）：`cloud-egress-consents.json` 读写、远程源授权撤回及 `rebuildProjectPublicContext` 净室重建。
  4. `src/kernel/task-factories.ts`（第 416-460、492-506、609-654、706-778、982-1022 行）：各领域任务 `create*` 工厂函数，改为通过通用 `TaskPluginRegistry` 注册。
  5. `src/kernel/tool-library-store.ts`（第 1247-1290 行）：任务内合格工具的持久化安装、查询与全局撤权。
  6. `src/kernel/service.ts`（保留 ~260 行）：轻量内核门面（`createTask`、`dispatch`、`run`、`stop`、`readTask`、`listTaskSummary`）。
- **关键缺陷与行号**：
  - `kernel/service.ts:1008-1014`：**[P0 Bug]** `create()` 处理 `resume_tailor` 的 `data.remoteSources` 时漏调 `recordTaskCloudConsent(id, grant)`，导致授权指定云端运行时的远程私有源任务在 `run()`（第 1049-1050 行）必败。
  - `kernel/service.ts:151-152`：`career-task-writer.sqlite` 常驻持有 `BEGIN EXCLUSIVE` 连接直至进程关闭，多账号下占用大量文件描述符。
  - `kernel/service.ts:109-123`：13 种业务任务硬编码在内核类中，违背通用 Agent OS 开闭原则（OCP）。
  - `kernel/service.ts:164`：串行写队列 `this.writes` 无队列深度上限，若慢磁盘或大对象序列化堆积，并发请求会在内存中无限排队。
  - `kernel/service.ts:810-843`：`cloud-egress-consents.json` 将该 owner 所有任务的同意书存在单一 JSON 文件中全量读写，任务数上千时每次授权/撤权呈 $O(N)$ 放大。

##### `apps/agent-host/src/kernel/bounded-model-executor.ts`
- **行数**：115 | **职责**：单步有界结构化输出任务（`jd_intake`、`career_coach`、`jd_ocr`、`studio_analysis`）的共享模型准入、超长产物转存与最多 2 次错误修复循环。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `bounded-model-executor.ts:37`：每次准入执行 `Buffer.byteLength(JSON.stringify(s)) > 8 * 1024 * 1024` 全量同步序列化。
  - `bounded-model-executor.ts:65,81,96,107`：将完整 `JSON.stringify(s.recent)` 直接拼入重试提示词尾部；若前两次失败的模型输出各接近 `125,999` 字符（低于 `126,000` 溢出阈值，第 32、44 行），第 3 次重试 prompt 会瞬间膨胀超 250KB 撑爆小模型上下文窗口！
- **更好方案**：`s.recent` 中归档完整原始输出，但拼入重试 prompt 时仅投影结构化校验错误摘要与末尾片段，不重复回传 120KB 失败原文。

##### `apps/agent-host/src/kernel/budget-controller.ts`
- **行数**：113 | **职责**：计算任务根账剩余额度、多成员并行收尾保护预留（`protectedBudget`）、近期真实模型耗时估计（`decisionTimeEstimate`）与分页探索准入。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `budget-controller.ts:58-66`：`decisionTimeEstimate` 取最近最多 3 次模型调用耗时的 `Math.max(...samples)`；若偶发一次网络抖动耗时 45 秒，会导致后续剩余时间明明充裕（如剩 40 秒）也被误判为 `active_time_budget_estimate` 提前中断任务！
- **更好方案**：使用带衰减系数的 P75 或中位数乘安全裕度（如 `1.25 * median`），避免单次网络毛刺锁死后续决策。

##### `apps/agent-host/src/kernel/capability-discovery.ts`
- **行数**：65 | **职责**：评估 `resume_tailor` 任务内的已授权/任务本地工具版本及剩余构建/执行配额。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`MATERIAL_LINES_CAPABILITY`、`capabilityVersionView` 仅模块内使用，外部零引用）
- **关键缺陷与行号**：第 13-21 行硬编码单一 `MATERIAL_LINES_CAPABILITY`，无法扩展为通用 Agent OS 技能/MCP 工具目录发现器。
- **更好方案**：演进为基于注册表 Schema 的通用 `CapabilityCatalog`，支持按任务权限动态挂载声明式工具配方。

##### `apps/agent-host/src/kernel/career-decision.ts`
- **行数**：148 | **职责**：`resume_tailor` 普通决策循环的锚点草稿绑定（`bindCareerAnchoredDraft`）、不可变工具观察复用校验与恢复提示词状态构造。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CareerAnchoredDraftSchema` 外部零直接引用）
- **关键缺陷与行号**：
  - `career-decision.ts:45-63`：`reusableCareerObservation` 每次工具准入前在线性扫描整个 `s.recent` 并重新计算 `decomposeJdText(task.job.description)` 及 `digest(...)`，随步数增长呈重复 CPU 开销。
- **更好方案**：在内存中按 `digest(request)` 维护当前 `runGeneration` 的只读观察哈希索引。

##### `apps/agent-host/src/kernel/career-tailor-executor.ts`
- **行数**：634 | **职责**：`resume_tailor` 双模式执行器（纯文本两阶段选材/成稿工作流 + 自主工具探索/锚点草稿/语义复核循环）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`executeCareerTailorTask` 活跃；3 个宿主接口类型外部未直接导入）
- **>=600 行具象拆分方案**（拆为 3 个文件，单文件 <= 250 行）：
  1. `src/kernel/tailor/text-workflow-runner.ts`（第 331-415 行）：两阶段确定性文本选材与受控成稿执行器。
  2. `src/kernel/tailor/generated-tool-runner.ts`（第 134-160、241-326 行）：任务内 QuickJS 工具构建、资格测试与调用账本记录。
  3. `src/kernel/career-tailor-executor.ts`（保留 ~260 行）：主自主探索决策循环、文件版本复核 `recheckFiles` 与语义复核编排。
- **关键缺陷与行号**：
  - `career-tailor-executor.ts:417-421`：当 `initialRecheck === true`（`resume` 恢复）时，第 417 行执行 `await recheckFiles(host)`，紧接着进入第 419 行 `for (;;)` 循环，第 420 行 `if (!recheck) await recheckFiles(host)` 跳过首次，第 421 行置 `recheck = false`；但若模型第 1 轮触发 JSON 格式错误 `continue`（第 505 行），第 2 轮重试前会**再次对所有目录引用文件逐个发起磁盘重读并扣减用户的 `toolCalls` 预算**！模型自身格式错误不应惩罚性重复消耗用户文件复核工具配额。
- **更好方案**：同一进程活跃租约内若距上次文件哈希复核未跨外部暂停且未发生目录写操作，修复轮次（repair attempt）共享当轮复核快照，仅在最终 `draft` 提交前强制复核一次。

##### `apps/agent-host/src/kernel/context.ts`
- **行数**：24 | **职责**：组装 `resume_tailor` 任务的 Top-K 混合检索证据投影、完整索引与显式翻页句柄。 | **使用状态**：`ACTIVE`
- **评价**：职责单一清晰，严格区分已挂载可引用证据（`evidence`）与仅分页句柄（`evidenceManifest`）。

##### `apps/agent-host/src/kernel/conversation-executor.ts`
- **行数**：294 | **职责**：执行 `free_chat`（含自由对话、职位对比 QuickJS 代码生成、简历替换选择、v1–v5 候选简历生成）与 `experience_refine`（关联已确认项目背景的经历深挖）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（2 个接口类型外部零直接引用）
- **关键缺陷与行号**：
  - `conversation-executor.ts:85,88-108,179`：关联 `project_understanding` 背景的 `experience_refine` 在模型发送**前**（第 117 行）和返回**后**（第 179 行）各遍历读取一次全部项目文件（共消耗 `2 * files.length` 次工具额度）；若模型输出 JSON 解析失败重试（第 238 行），又会再次消耗 `2 * files.length` 次工具额度。
  - `conversation-executor.ts:248-258`：通过人类可读 `runtimeBinding.label` 正则匹配推断 `meta.provider`（如匹配 `localhost` 即判定为 `"ollama"`），对本地 vLLM / LM Studio / LiteLLM 网关会产生错误归因。
- **更好方案**：在 `RuntimeBinding` 契约中显式持久化枚举字段 `providerFamily`，消除基于 UI 标签文本的启发式猜测。

##### `apps/agent-host/src/kernel/evidence-bilingual.ts`
- **行数**：311 | **职责**：本地确定性中英工程与求职概念双向同义扩展词典（28 组概念簇 + 256 容量缓存）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（3 个类型外部零引用）
- **目录与扩展性评估**：词库质量扎实，但强绑定软件工程/互联网后端与求职概念（如 `mnc behavioral`、`industrial_dispatch`），直接放在通用 `src/kernel/` 下不符合通用 Agent OS 分层。
- **更好方案**：将检索引擎抽象为可插拔词典接口 `ConceptLexicon`，将软件工程求职词表移入 `@better-me/core` 或职业插件包。

##### `apps/agent-host/src/kernel/evidence-composition.ts`
- **行数**：79 | **职责**：实现只读 `review_evidence` 工具，将已观察的 JD 拆解项、目标简历字段与个人陈述交叉核对生成溯源审查报告。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`evidence-composition.ts:39` 通过 `full.slice(0, ref.startOffset).split("\n").length` 在每次校验中切分长文本重算行号；大文件多引用时可预计算换行偏移表二分查找。

##### `apps/agent-host/src/kernel/evidence-retrieval.ts`
- **行数**：256 | **职责**：无损 UTF-16 段落切分、BM25 + 字符三元组 TF-IDF 余弦 + 中英跨语言概念扩展混合重排器（`bilingual-tfidf-v3`）。 | **使用状态**：`ACTIVE`（9 处生产引用）
- **关键缺陷与行号**：
  - `evidence-retrieval.ts:52`：中文分词仅提取连续汉字的二元语法（2-gram），对单字技术概念或四字专有名词存在二元切分噪声（如“不支”、“支持”拆平）。
  - `evidence-retrieval.ts:157-160`：双层循环遍历 `documents × allScoringTerms` 计算 DF，当证据段落数较多且双语扩展词达上百个时可改为遍历每个文档与 `allScoringTerms` 交集。
- **更好方案**：长期可结合 SQLite `FTS5` + 本地轻量多语言 Embedding / 晚交互重排（对齐 Frontier Research Track 2），在离线零网模式下保留 BM25+Trigram 作为兜底。

##### `apps/agent-host/src/kernel/evidence-vectors.ts`
- **行数**：86 | **职责**：基于 Unicode 字符三元组（Character Trigram）计算段落与查询的 TF-IDF 余弦相似度，带 2048 条 FIFO 缓存。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`evidence-vectors.ts:10,36-39` 命中 `trigramCache` 时未刷新 key 顺序（实为 FIFO 而非真 LRU），热查询文本在插入满 2048 条后会被整体淘汰重算。
- **更好方案**：命中时 `delete(text)` 后重 `set(text, cached)` 实现 $O(1)$ 真 LRU。

##### `apps/agent-host/src/kernel/experience-refine.ts`
- **行数**：14 | **职责**：构建 `experience_refine` 提示词并调用 `@better-me/core/experience-writing` 解析回复。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`experience-refine.ts:5` 使用非空断言 `task.conversation.messages.filter(m => m.role === "user").at(-1)!.content`；若历史迁移或异常输入含无 user 消息会话，会抛 `TypeError` 而非标准 `CareerTaskError(422)`。

##### `apps/agent-host/src/kernel/free-chat.ts`
- **行数**：155 | **职责**：`free_chat` 多响应契约（普通卡片对话、候选简历 v1–v5、职位对比、替换选择）提示词构造、JSON 非法转义修复与卡片锚点校验。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `free-chat.ts:25`：`resume_replacement_v1` 与 `job_search_comparison_v1` 直接取 `task.conversation.messages[0]!.content`（非空断言且忽略后续消息）。
  - `free-chat.ts:73-81`：`repairFreeChatJsonEnvelope` 遇到不匹配的闭合括号 `}` / `]` 时静默丢弃而非保留原字符让 `JSON.parse` 报错，存在篡改损坏 JSON 结构的边界风险。
- **更好方案**：仅当 `stack.length === 0`（根对象已闭合后的尾随多余括号）时才忽略多余闭合符，栈非空但括号类型不匹配时原样输出以保证 `JSON.parse` 可靠拦截。

##### `apps/agent-host/src/kernel/growth-practice.ts`
- **行数**：97 | **职责**：在 QuickJS 沙箱中步进执行并冻结验证 `growth_practice` 练习代码（4 项确定性检查）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`GROWTH_PRACTICE_VERIFIER` 常量外部零引用）
- **评价**：将“查找结果未知绝不自动重试”（`lost_receipt`）设计为可形式化验证的练习关卡，状态机严谨；但属于成长教学垂直业务，宜迁出通用 `kernel/`。

##### `apps/agent-host/src/kernel/inventory-executor.ts`
- **行数**：46 | **职责**：单次派送执行 `career_inventory` 履历盘点追问任务（禁止重试、限制最多 1 个问号）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`InventoryExecutionHost` 外部零引用）
- **关键缺陷与行号**：`inventory-executor.ts:35` 直接 `JSON.parse(output)` 未去除模型偶发包裹的 ```` ```json ```` 代码围栏（对比 `jd-match.ts:60`、`mock-interview.ts:69` 均有剥离逻辑），且因该任务禁止重试（`service.ts:1059`），一旦模型带 Markdown 围栏即永久失败！
- **更好方案**：统一复用内核级 JSON 围栏剥离辅助函数后再 `JSON.parse`。

##### `apps/agent-host/src/kernel/jd-match.ts`
- **行数**：94 | **职责**：确定性拆解 JD 条目、挂载匹配证据并校验模型输出的逐项匹配提案与完整报告。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `jd-match.ts:15-16`：`requirements` 与 `qualifications` 被赋值为完全相同的 `jd.hardRequirements.map(x => x.originalQuote)`，造成状态存储与模型输入 token 双倍冗余。
  - `jd-match.ts:36,54`：每轮提示词构建与分页读取都重新调用 `jdMatchEvidence(task.matching)` 计算全部摘要，而非直接复用 `task.evidence` 中的初始条目。

##### `apps/agent-host/src/kernel/jd-ocr-images.ts`
- **行数**：51 | **职责**：校验 PNG/JPEG/WEBP 魔数、Base64 字节长度与 SHA-256 哈希，并按 `0600` 权限落盘任务私有截图。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`jd-ocr-images.ts:44` 将原始 `dataUrl` Base64 字符串包裹在 JSON 中写盘（比原始二进制膨胀 ~33% 且读写需全量 JSON 编解码）。
- **更好方案**：元数据存 SQLite / 小 JSON，图片本体以原始二进制 `.png`/`.jpg`/`.webp` 落盘，按需流式读取。

##### `apps/agent-host/src/kernel/kernel-helpers.ts`
- **行数**：237 | **职责**：定义内核私有存储结构 `Store<T>`、状态转换 `stage`/`hold`/`charge`、证据收集上限检查与 `resume_tailor` 主提示词组装。 | **使用状态**：`ACTIVE`（13 处生产引用）
- **关键缺陷与行号**：
  - `kernel-helpers.ts:134`：`collectEvidence` 每次插入新证据都执行 `task.evidence.reduce((sum, e) => sum + e.excerpt.length, 0)`，插入 $M$ 条证据累计为 $O(M^2)$ 扫描。
  - `kernel-helpers.ts:166`：项目理解错误提示硬编码中文，未支持多语言客户端协商。
  - `kernel-helpers.ts:201-237`：长达 36 行的 `resume_tailor` 专属超长系统提示词直接耦合在通用 `kernel-helpers.ts` 中。
- **更好方案**：在 `Store` 维护增量 `evidenceChars` 计数器；将 `prompt` 移入 `src/kernel/tailor/` 领域目录。

##### `apps/agent-host/src/kernel/mock-interview.ts`
- **行数**：97 | **职责**：支持中/英双语与技术/行为（STAR）/混合三赛道的模拟面试提示词构造、分页证据读取与结束回执逐条引用核验。 | **使用状态**：`ACTIVE`
- **评价**：严格强制每条用户回答必须被逐字子串引用且禁止无据扩写数字与职责范围（第 79-86 行），防幻觉边界扎实；同样属于职业领域模块而非通用内核基元。

##### `apps/agent-host/src/kernel/model-protocol.ts`
- **行数**：127 | **职责**：集中维护 19 种 `CareerTaskModelPhase` 的系统指令、Zod 输出 Schema 与动态收窄协议（`careerTaskProtocol`）。 | **使用状态**：`ACTIVE`（21 处生产引用，18 处测试引用）
- **关键缺陷与行号**：
  - `model-protocol.ts:98-100`：**[P1 Bug]** `const {evidenceIds} = projectReplyMode.parse(analysisContract); const reference = z.enum(evidenceIds);` 未处理 `evidenceIds.length === 0` 的空数组边界（当 `invalidateProject` 后零新消息进入 `forceSynthesis` 时触发异常）。
  - `model-protocol.ts:32-68`：所有业务阶段协议硬编码在同一常量对象中，新增 Agent 领域技能必须改动核心协议文件。
- **更好方案**：当 `evidenceIds.length === 0` 时使用 `z.never()`（令 `citations` 最大长度为 0：`z.array(z.string()).max(0)`），并将协议表重构为插件化 `PhaseProtocolRegistry`。

##### `apps/agent-host/src/kernel/paged-decision-executor.ts`
- **行数**：153 | **职责**：`jd_match` 与 `mock_interview` 共享的分页证据读取 + 有界修复决策循环执行器。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`paged-decision-executor.ts:95,99` 失败输出保存在 `s.recent` 后，重试时通过 `observationsForModel(state.recent)` 再次回传模型，需关注多轮长输出累积体积。

##### `apps/agent-host/src/kernel/project-context-compiler.ts`
- **行数**：120 | **职责**：按字节与预估 token 预算编译 `project_understanding` 输入上下文，支持相同目录列表回执无损去重压缩与按整条可选回执淘汰。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `project-context-compiler.ts:97-119`：`for(;;)` 循环在观测回执超预算时逐条 `rows.shift()`（第 118 行），并在每次迭代中完整重跑 `render(rows, journal)` + `compactDirectoryReceipts` + `JSON.stringify`！若有 24 条回执超限，最多执行 24 次全量大字符串拼接与 SHA-256 哈希计算。
- **更好方案**：改为二分查找可容纳的最早回执下标（最多 $\lceil \log_2 24 \rceil = 5$ 次渲染），单次编译 CPU 降低约 4–5 倍。

##### `apps/agent-host/src/kernel/project-executor.ts`
- **行数**：622 | **职责**：`project_understanding` 多步代码库调查、原句精确核对（Quote Review）、源版本前置/确认复核与强制总结收尾状态机。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（2 个接口类型外部零直接引用）
- **>=600 行具象拆分方案**（拆为 3 个文件，单文件 <= 240 行）：
  1. `src/kernel/project/source-verifier.ts`（第 33-60、89-146 行）：`projectFiles` 提取、`recheckProjectFiles` 与 `verifyProjectQuoteFiles` 精确偏移重读校验。
  2. `src/kernel/project/batch-reader.ts`（第 438-621 行）：工具批次游标执行、同轮观察复用、收尾额度截断与目录缓存更新。
  3. `src/kernel/project-executor.ts`（保留 ~230 行）：模型上下文编译调度、输出解析修复与人工确认挂起转换。
- **关键缺陷与行号**：
  - `project-executor.ts:94,109,116,143`：`recheckProjectFiles` 与 `verifyProjectQuoteFiles` 在循环内对**每一个引用文件**执行两次独立的 `await host.checkedProject(...)`（一次预留工具额度写盘，一次记录结果写盘）！若项目引用了 15 个文件，仅一次模型调用前的复核就会触发 **30 次串行 `checkedProject` -> 60 次同步 SQLite 事务 + 30 次全量 JSON 镜像写盘**！
- **更好方案**：一次性批量预留 `files.length` 个工具槽位写盘 1 次，并发/顺序完成只读文件哈希校验后，一次性批量写入全部 `project_verification_result` 写盘 1 次（将 $2K$ 次磁盘事务降为 2 次！）。

##### `apps/agent-host/src/kernel/project-investigation.ts`
- **行数**：61 | **职责**：从当前轮次日志提取调查快照（已完成/失败/截断读取计数与上轮焦点）并判定同轮只读观察可否安全复用。 | **使用状态**：`ACTIVE`
- **评价**：精炼无状态纯函数模块，设计干净。

##### `apps/agent-host/src/kernel/project-quote-review.ts`
- **行数**：122 | **职责**：识别用户“逐字引用原文”意图、提取点名文件名、切分 900 字行级候选并校验模型返回的原句编号与推断归因。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`project-quote-review.ts:20` 文件扩展名正则硬编码了 20 余种常见后缀（未涵盖 `.sql`、`.proto`、`.graphql`、`.toml`、`.sh`、`Dockerfile` 等无后缀或配置源码文件），用户点名“请引用 `schema.prisma` 或 `Cargo.toml` 的原文”时无法被 `mentionedProjectFiles` 识别进入优先保底槽位。
- **更好方案**：结合当前已收集 `passages` 的真实文件名集合做后缀/basename 精确子串匹配，而非仅靠静态扩展名白名单。

##### `apps/agent-host/src/kernel/project-understanding.ts`
- **行数**：205 | **职责**：管理 `project_understanding` 轮次开启、断点恢复、上下文失效水位线（`agentContextFloor`）、证据收集与原句模式切换。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`ProjectReadBatch`、`ProjectExecution` 外部零直接引用）
- **关键缺陷与行号**：`project-understanding.ts:69,112-117` 在撤权/授权重置水位线后若零消息进入强制总结，会使 `projectReplyContract` 返回空 `evidenceIds: []` 触发 `model-protocol.ts:100` 的 `z.enum([])` 缺陷；第 91 行同样存在 `reduce` $O(M^2)$ 累计字符长度扫描。

##### `apps/agent-host/src/kernel/resume-text-grounded.ts`
- **行数**：125 | **职责**：为两阶段受控简历编辑生成确定性字段补充候选项（`E1..En`）并校验逐句确认修改。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`fieldAnswers` 仅模块内使用，外部零直接引用）
- **关键缺陷与行号**：`resume-text-grounded.ts:47` `usableSupplement` 强制要求 `splitSentences(trimmed).length === 1`（仅允许单句补充）；若用户回答包含两个分句（如“我主导了网关重构。压测吞吐提升 40%。”），该补充会被**静默跳过**（第 60 行 `continue`）且仅提示笼统的“缺少可独立引用的本人确认单句”（第 95 行），用户体验晦涩。
- **更好方案**：支持多句已确认陈述整体作为带同一 `answer.id` 引用的段落块，或向前端明确返回“被多句规则过滤”的具体原因。

##### `apps/agent-host/src/kernel/resume-text.ts`
- **行数**：133 | **职责**：纯文本两阶段简历选材规划（`writingPlan`）、用户确认校验（`writingConfirmation`）与成稿生成（`writingDraft`）。 | **使用状态**：`ACTIVE`
- **评价**：防越权跨字段串用答案（`writing_cross_field_answer`，第 112 行）与密钥泄露拦截（第 13、93 行）严密。

##### `apps/agent-host/src/kernel/semantic-review.ts`
- **行数**：115 | **职责**：在确定性草稿守卫通过后，调用可选本地小模型（如 `gemma4:e2b-it-qat`）逐句做语义蕴含/矛盾二次复核。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`SemanticReviewItem`、`SemanticReviewPlan`、`SemanticReviewMode` 外部零引用，其中 `SemanticReviewMode` 甚至模块内也未使用！）
- **关键缺陷与行号**：`semantic-review.ts:17` `export type SemanticReviewMode = "repair" | "flag"` 为完全未使用的死类型定义；第 76-96 行对多句新增内容串行逐句调用本地 Ollama 且每次复核前后写两次任务账本，句子较多时延迟显著。

##### `apps/agent-host/src/kernel/studio-committee-executor.ts`
- **行数**：148 | **职责**：在内核账本约束下驱动 `@better-me/core/career-intelligence` 多角色招聘委员会（Hiring Committee）压力测试与断点重放。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（2 个类型外部零引用）
- **关键缺陷与行号**：`studio-committee-executor.ts:73,114,135,146` 在委员会单角色单轮调用中，模型发送前执行一次 `await sources()`（全量重读所有代码范围），返回后又立刻执行一次 `await sources()`，全部角色结束后第 146 行再执行一次 `await sources()`，每个源码片段每轮消耗 `2 * files` 次工具预算与同步写盘。

##### `apps/agent-host/src/kernel/studio-committee.ts`
- **行数**：68 | **职责**：冻结招聘委员会输入声明、解析本地代码范围并构造签名快照 `CommitteeSnapshot`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`studio-committee.ts:34` `const grant = await broker.grant(source.root)` 仅支持宿主机本地文件系统路径，不支持 `CompositeEvidenceBroker` 的远程 Git 仓库快照授权。

##### `apps/agent-host/src/kernel/task-archive-index.ts`
- **行数**：117 | **职责**：兼容旧版 `legacy-json` 存储模式的派生 SQLite 目录索引（`task-index-v1/index.sqlite`），基于目录 inode+mtimeNs+ctimeNs 快照增量同步。 | **使用状态**：`ACTIVE`（供 `legacy-json` 模式与首次向 `TaskJournalStore` 迁移使用）
- **关键缺陷与行号**：`task-archive-index.ts:45` 同样使用 `PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;`；已完成历史使命后可标记为仅迁移期只读工具。

##### `apps/agent-host/src/kernel/task-definitions.ts`
- **行数**：32 | **职责**：定义内核任务注册辅助函数 `defineTask` 与分派查找器 `taskDefinition`。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`TaskKind`、`TaskDefinition` 外部零引用）
- **改进建议**：将静态闭合联合映射 `TaskDefinitions` 升级为开放式泛型插件表 `Map<string, TaskPluginDefinition>`，解耦通用内核与垂直业务契约。

##### `apps/agent-host/src/kernel/task-execution-context.ts`
- **行数**：46 | **职责**：构造绑定单次运行租约的受控执行上下文（确保每次 `admitModel` 最多只能 `send` 一次且先扣费落盘再发请求）。 | **使用状态**：`ACTIVE`
- **评价**：`sent` 单次消费门闩（第 37-39 行）从根源杜绝了执行器一次准入多次偷调模型的可能，安全设计典范。

##### `apps/agent-host/src/kernel/task-journal-store.ts`
- **行数**：230 | **职责**：权威任务状态 SQLite 存储引擎（`task-journal-v1/journal.sqlite`）、热心跳增量表（`task_heartbeat`）、32MB 内存缓存与旧版 `ct_<id>.json` 双写镜像。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `task-journal-store.ts:90-108,130,200-208`：**[核心性能瓶颈]** 强制 `journal_mode=DELETE` + `synchronous=FULL` 并在每次 `write()` 时同步写盘完整 `ct_<id>.json` 兼容镜像且执行两次 SQLite 事务。
  - `task-journal-store.ts:81-88`：`checkNamespace` 在每次 `read`/`write`/`heartbeat` 时执行 `fs.lstat(this.directory)`；由于每次 `publishMirror` 写 `.json` 临时文件再 `rename` 都会改变父目录 `mtimeNs`/`ctimeNs`，紧随其后的操作若时间戳变化会触发 `fs.readdir(this.directory)` 全目录扫描！
  - `task-journal-store.ts:215`：`careerIds()` 硬编码 `WHERE kind IN ('resume_tailor','interview_prep','application_strategy')`，包含了两个在 `TaskDefinitions` 中已不存在的旧枚举名。
- **更好方案**：切换为 `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`；废除热路径同步双写 `.json` 镜像（仅在用户主动导出备份或 CLI 降级工具时按需生成 JSON）。

##### `apps/agent-host/src/kernel/task-run-lifecycle.ts`
- **行数**：128 | **职责**：管理单 owner 活跃运行任务表、2 秒心跳续期、根账剩余活跃时长定时器（`arm`）、会话失权级联中止与进程关闭排空。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `task-run-lifecycle.ts:41,50,63,122`：`private readonly revoked = new Set<string>()` 只增不减，长周期运行下所有历史登出会话摘要永久驻留内存。
  - `task-run-lifecycle.ts:80`：`Math.floor((maxActiveMs - activeMs) / Math.max(1, running.length))` 将剩余总时间均分给当前并行子任务设 `setTimeout`；若子任务 A 很快结束但未触发同伴重算或心跳间隙，时间切片偏保守（不过 `save` 后第 1026 行会重新 `arm`）。
- **更好方案**：仅对当前 `runs` 中活跃的 session 做撤权拦截，无需永久保存已无活跃任务的旧 session 哈希（因为新请求入口已由 `identities.authenticate(cookie)` 权威拦截）。

##### `apps/agent-host/src/kernel/task-scope-associations.ts`
- **行数**：72 | **职责**：读写并校验 `task-scope-associations-v1.json`，将旧版无 `rootScopeKey` 的根任务显式关联到当前工作区账本。 | **使用状态**：`ACTIVE`
- **评价**：带 inode/mtime 缓存与完整唯一性不变量检查，实现稳健。

##### `apps/agent-host/src/kernel/tool-builder.ts`
- **行数**：66 | **职责**：驱动模型为 `material-lines-v1` 生成 QuickJS 转换函数、运行 4 组冻结用例资格测试并在实际调用时二次比对输出。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`tool-builder.ts:7,15,31,63` 仅支持单一硬编码行切分配方，且第 63 行直接用宿主自身 `expected({text})` 全量重算比对——作为动态能力合成机制仅有教学/架构探针意义，尚不具备真实开放域工具合成能力。
- **更好方案**：升级为基于属性不变量（Property/Schema/Determinism Gates）而非宿主自带答案函数的通用沙箱工具验证器。

##### `apps/agent-host/src/kernel/tools.ts`
- **行数**：63 | **职责**：定义 `resume_tailor` 任务内 14 个只读工具目录（`taskTools`）并分发执行（`executeTaskTool`）。 | **使用状态**：`ACTIVE`
- **评价**：权限门控（发现与执行共用同一 `taskTools` 过滤策略，第 28、37 行）与文件重读 SHA-256 校验（第 50、58 行）严谨；后续应抽离职业专有工具（`read_job`、`read_resume`、`decompose_job`）与通用内核工具（`list_directory`、`search_directory`、`read_file`、`read_evidence`）。

---

## Batch 2 阶段总结：任务外围、双层规划、能力沙箱与历史运行时层（`tasks/` + `plans/` + `runs/` + `capabilities/` + `runtime/` + `graphs/` + `chat/` + `events/` + `verification/` + `workspace/`，41 文件 / 7,710 行）

### 1. 设计意图 vs 实际实现落差（Intent vs Reality）
- **四代执行模型并存造成的严重架构重叠**：
  1. **Era 1（`graphs/jd-match/*` + `chat/chat-service.ts`）与 Era 2（`graphs/career/*` + `runs/run-manager.ts`）已退役却未清退**：HTTP 入口已在 `runs/legacy-http.ts:31-34,75-78,171-174,193-196` 全部返回 `410 Gone`，导致 `graphs/jd-match/*`（4 文件 / 443 行）、`graphs/career/*`（3 文件 / 153 行，其中 `fanout`/`normalize`/`locationEvidence`/`factCheck` 节点只是返回静态字符串的空壳骨架）、`chat/{chat-service,types,index}.ts`（3 文件 / 462 行）成为生产零可达死代码，但仍留在 `src/` 主树中拖累编译与心智负担。
  2. **两套能力合成引擎 + 两套事件总线平行割裂**：`capabilities/service.ts`（429 行）+ `workspace/*`（178 行）单独实现了一套带 `writer-lease.sqlite`、独立状态机、硬编码 `gemma4:e2b-it-qat` Ollama 生成器与“合成候选人/缓存实验/调度实验”假简历库的子系统，与 `AgentTaskKernel` 内的 `kernel/tool-builder.ts` 及 `sandbox/coding-tasks.ts` 形成三套互不打通的代码生成与验证机制；同时 `events/event-bus.ts`（旧 Run SSE）与 `tasks/execution-stream.ts`（新 Task SSE）重复实现单调序号事件回放与 SSE 编码。
  3. **亮点模块**：`plans/`（双层目标与周冲刺规划器，`compiler.ts` + `service.ts`）是 `agent-host` 中最符合 **General Desktop Agent OS** 定位的模块之一，原生支持 `general`、`learning`、`project`、`career` 四大领域预设，具备容量 80% 缓冲与偏差诊断（`evaluatePlanDrift`）。

### 2. 核心安全、开源阻断与逻辑缺陷
1. **[P0 开源阻断 / 个人画像硬编码泄露] 全局 `free_chat` 系统提示词写死创始人完整私人履历、离职细节与技术栈**（`apps/agent-host/src/chat/instructions.ts:12-25` 生产活跃；`apps/agent-host/src/chat/chat-service.ts:74-118` 死代码）：
   - `kernel/free-chat.ts:3,41` 在**所有用户的每一次普通 `free_chat` 对话**中注入 `AGENT_CHAT_INSTRUCTIONS`。而 `chat/instructions.ts:14-24` 将创始人个人的具体背景——`.NET 8 / ABP vNext / OpenIddict / React / Vue3`、`on-site/PLC/WPF 驻场实施`、`大专学历 Associate Degree / 专升本 B.Eng. in Progress`、`协商解除 N+1 vs 辞退`、`4 个月短期经历`、`读写强口语弱`、`12 月上中旬与春节后释岗窗口`——直接硬编码为全局黄金法则！这不仅在 Git 源码中暴露个人敏感求职隐私，更导致任何其他背景的开源用户使用对话 Agent 时都会被强行套入该个人画像。
2. **[P0 多租户/容器沙箱逃逸隐患] Linux Bubblewrap 沙箱挂载整机根目录 `--ro-bind / /` 且继承宿主全量环境变量与外网权限**（`apps/agent-host/src/runs/sandbox.ts:76-77,98` + `apps/agent-host/src/runs/run-manager.ts:160`）：
   - `runs/sandbox.ts:98` 在 `linuxPlan` 中传入 `--ro-bind / /`，使被沙箱包裹的子进程（含 `career-mcp/stdio.ts`、`final-export-renderer.ts`、`run-manager.ts`）可读宿主机**全部磁盘路径**（包括 `/etc`、`~/.ssh` 以及 `accounts-v1/owners/*` 下**所有其他租户的私有数据库与凭据**），且未传 `--unshare-net`（macOS 方案第 77 行同样 `(allow network-outbound)` 并允许读写共享 `/private/tmp`），子进程可轻易读取跨租户机密并外发！
   - `runs/run-manager.ts:160` 使用 `env: { ...process.env, ...launch.env }`，将 Agent Host 进程自身的 `AGENT_HOST_TOKEN`、OIDC 密钥及宿主环境变量直接泄露给子进程。
3. **[P1 路由查询 Bug] `GET /api/v1/agent/tasks` 单传 `kind` 或单传 `workspaceKey` 必抛 400**（`apps/agent-host/src/tasks/http.ts:66-85`）：
   - 条件写为 `query.has("kind") || query.has("workspaceKey")`，内部却同时对两者执行必填 `.parse(query.get(...))`，只传其中一个查询参数时 `query.get` 返回 `null` 触发 `ZodError`（400）。
4. **[P1 规划周次停滞 Bug] `compile_sprint` 未显式传 `weekStart` 时永远卡在旧周次**（`apps/agent-host/src/plans/compiler.ts:397` + `apps/agent-host/src/plans/service.ts:400-405`）：
   - `compiler.ts:397` 写为 `const weekStart = options.weekStart ?? previousSprint?.weekStart ?? isoDay(...)`。当跨周后调用 `compile_sprint` 命令而未手动指定 `weekStart`（或执行 `apply_replan` 勾选 `recompileSprint: true`，`service.ts:575`）时，始终优先沿用数周前 `previousSprint.weekStart` 而不会推进到本周！
5. **[P2 性能瓶颈] QuickJS 沙箱每次调用冷启动独立 Node `Worker` 线程并重编译 WASM**（`apps/agent-host/src/capabilities/sandbox.ts:54-56`）：
   - 每次 `executeTransform` 都新建 `Worker` + `import("quickjs-emscripten")` 初始化 WASM 引擎；一次工具资格认证连续串行创建 6 个 Worker 线程（`capabilities/verification.ts:49-58`）。改用常驻受限 Worker 池（每次调用在 Worker 内新建隔离 `rt = engine.newRuntime()` 并在 `finally` 销毁）可在保持零状态残留的同时省去 90% 启动开销。

---

### Batch 2 逐文件台账（File-by-File Ledger，共 41 个文件）

#### 2.1 任务 HTTP、运行时解析、流式事件与计量 `src/tasks/*`（9 文件）

##### `apps/agent-host/src/tasks/account-dispatch.ts`
- **行数**：203 | **职责**：跨命名空间单账号每日模型/工具调用准入上限与 30s 收尾预留槽位 SQLite 状态机（`dispatch.sqlite`）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`AccountModelBudgetSnapshot` 类型外部零直接引用）
- **关键缺陷与行号**：
  - `account-dispatch.ts:9,52`：按服务器本地时区自然日 `dayKey` 切分每日配额；多租户云端部署时不同时区用户的“自然日清零”时间与用户本地午夜不一致。
  - `account-dispatch.ts:65`：使用 `PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;`，每次模型/工具准入及每 2 秒心跳续期（`refreshClosing`，第 135 行）都执行同步 `DELETE` 日志写事务阻塞主线程！
  - `account-dispatch.ts:67-70,86`：`policy` 表校验 `owner` 字段，而 `tool_policy` 表无 `owner` 列（虽同库隔离但表结构不对称）；`daily` / `daily_tools` 历史天数无限增长未定期裁剪。
- **更好方案**：开启 `WAL` 模式 + `synchronous=NORMAL`；将 30 秒短期内存租约 `closing_holds` 移入单进程内存（进程崩溃后内存自动释放且已物理准入的 `daily` 计数已在 SQLite 持久化，完全满足“崩溃不退费、孤儿预留自动恢复”的不变量），彻底消除每 2 秒心跳写 SQLite！

##### `apps/agent-host/src/tasks/evidence.ts`
- **行数**：148 | **职责**：任务证据分片提取（`evidence`/`observe`）、单句编辑约束与确定性防夸大/防无据数字草稿守卫（`validateDraft`）。 | **使用状态**：`ACTIVE`（核心基础库，38 处生产引用）
- **关键缺陷与行号**：
  - `evidence.ts:12,14,22`：`evidence()` 对每次片段提取都对**整篇原文 `full`** 执行 `full.split(/\r?\n/)`、`[...full.matchAll(/\r?\n/g)]`、全量 SHA-256 `digest(full)` 以及两次 `full.slice(0, offset).split("\n")`；在 `search_materials`（第 42-43 行）命中 10 行时对同一大文本重复全量切分与哈希 10 次。
  - `evidence.ts:92-93,127`：`tech()` 将所有长度 >=3 的英文词当作“技术或专有名词”与 `excludedEnglish`（仅 34 个常见英文词）比对！若用户在英文简历润色中使用普通英文动词/名词（如 `collaborated`、`architecture`、`customers`、`latency`、`reliability`）而原句恰好用的是中文或同义词，会误触发 `unsupported_technology_or_entity` 拒绝合法英文改写！
- **更好方案**：缓存每个 `sourceId` 的文本哈希与换行偏移数组；英文普通词汇识别应基于词法/大写驼峰/已知技术词表或交由 `semantic-review` 蕴含判定，避免 34 词黑名单误杀正常英文表达。

##### `apps/agent-host/src/tasks/execution-stream.ts`
- **行数**：605 | **职责**：内存级每账号任务实时执行流中心（`TaskExecutionStreamHub`）与单轮录制器（`TaskExecutionRunRecorder`），支持思考流、工具调用卡片、计划更新与 `?after=<seq>` SSE 断线续传。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`encodeExecutionSseEvent`、`RawExecutionEventInput` 外部零直接引用）
- **>=600 行具象拆分方案**（拆为 2 个文件，单文件 <= 320 行）：
  1. `src/tasks/execution-recorder.ts`（第 34-372 行）：`TaskExecutionRunRecorder` 及摘要聚合逻辑。
  2. `src/tasks/execution-stream.ts`（第 1-33、374-605 行）：`TaskExecutionStreamHub` 通道缓存与 SSE 连接生命周期管理。
- **关键缺陷与行号**：
  - `execution-stream.ts:56,113`：`this.thoughtText += delta` 无上限累积整轮思考文本（虽然单次事件广播截断 32KB、最终 `thoughtPreview` 截断 4000 字，但长思考模型流式输出百万字符期间 `this.thoughtText` 字符串在内存中持续扩容）。
  - `execution-stream.ts:297-300`：`thoughtSummary` 硬编码中文字符串（`已深度思考 ... 个推理节点`），未做 i18n 分离。
  - `execution-stream.ts:427-431`：当某 owner 同时有 >=64 个任务都有活跃 SSE 监听器（`ch.listeners.size > 0`）时，`oldest` 为 `undefined`，`this.channels` 会突破 `MAX_TASKS_PER_OWNER` 上限。

##### `apps/agent-host/src/tasks/http.ts`
- **行数**：226 | **职责**：`/api/v1/agent/tasks`（及兼容别名 `/career-tasks`）全量 HTTP 路由处理器。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `tasks/http.ts:66-85`：**[P1 Bug]** `query.has("kind") || query.has("workspaceKey")` 要求两者同时合法，单传其一即抛 400 `invalid_task_request`。
  - `tasks/http.ts:118-121`：`GET /tasks/:id/outputs/:outputId` 直接 `res.end(result.text)` 将最大数 MB 原始输出一次性写入响应，未使用压缩或流式管道，且绕过了 `server.ts` 的 `jsonResponse` Content-Length 头设置。
  - `tasks/http.ts:200-210`：`start`/`resume`/`answer` 先调 `await service.readTask(id)`（获取一次内核锁并深拷贝全量任务），校验通过后再调 `service.dispatch(...)`（第二次获取内核锁并重读校验同一任务），热路径双倍锁竞争与深拷贝开销。

##### `apps/agent-host/src/tasks/metered-adapters.ts`
- **行数**：110 | **职责**：为非内核任务入口（能力构建、沙箱编码、训练出题、PDF2zh 翻译、隐私本地/云端调用）统一套上 `ModelUsageMeter` 账户配额与用量统计装饰器。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`metered-adapters.ts:43,60-64,80,94,97` 中本地 Ollama、训练、编码和翻译调用均未提取返回的 `inputTokens`/`outputTokens`（第 5 参数 `extractUsage` 省略），导致这些通道在用量面板中仅计调用次数而永远显示 0 tokens（`metered: false`）。

##### `apps/agent-host/src/tasks/provider-observation.ts`
- **行数**：47 | **职责**：利用 `WeakMap<object, ProviderObservation>` 在模型响应对象上旁路挂载耗时、token 与执行摘要，并在拼装提示词时剥离宿主内部观测字段。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`ProviderObservation` 类型外部零直接引用）
- **评价**：利用 `WeakMap` 避免污染模型纯文本返回契约，同时 `observationsForModel` 确保计费元数据不回流进提示词，设计精巧。

##### `apps/agent-host/src/tasks/runtime.ts`
- **行数**：443 | **职责**：解析并池化五类任务运行时（OpenAI 兼容 `model`、本地 CLI `native`、路由策略 `unified`、`chatgpt` OAuth、`antigravity` ACP），强制执行前/后本地 Ollama 守护进程指纹复核与出境策略检查。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `tasks/runtime.ts:367-384`：对非 `antigravity` 运行时，**每一次内部模型子调用**（如 `project_understanding` 或 `studio_committee` 一轮任务中的第 1、2、3 次模型调用）都会调用 `deps.executionStreams.beginTurn(task.id, ...)` 并在单次模型返回时立刻调用 `fallbackRecorder.complete("end_turn")`！而 `execution-stream.ts:342,413,575` 在收到 `completed` 事件时会置 `channel.settled = true` 并**直接关闭前端的 SSE 连接**！这意味着多步工具循环任务在第 1 次模型决策返回（尚未执行工具和后续合成）时，前端执行流 SSE 就会被提前断开！
  - `tasks/runtime.ts:233`：硬编码 `new URL(settings.baseUrl!).origin === "https://api.deepseek.com"` 判断 JSON Object 模式，自建代理网关下的 DeepSeek 模型无法命中。

##### `apps/agent-host/src/tasks/service.ts`
- **行数**：3 | **职责**：重导出 `AgentTaskKernel` 为兼容别名 `CareerTaskService`。 | **使用状态**：`ACTIVE`
- **改进建议**：仅作薄重导出过渡层，待 `tasks/http.ts` 与单测统一改用 `AgentTaskKernel` 命名后可移除。

##### `apps/agent-host/src/tasks/usage-meter.ts`
- **行数**：489 | **职责**：按自然日统计各模型调用次数、失败数、token 用量、缓存命中与 180 天滚动成本估算，150ms 防抖异步落盘 `usage-metrics.json`。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（6 个导出类型外部零直接引用）
- **关键缺陷与行号**：
  - `usage-meter.ts:290-294`：构造函数内调用 `hydrateFromDisk()` 使用同步阻塞文件 I/O（`fsSync.lstatSync` + `fsSync.readFileSync`），在 `makeOwner` 首次鉴权请求热路径上同步读盘解析 JSON。
  - `usage-meter.ts:110-128`：`inferUsageProviderKey` 基于模型标签字符串子串启发式猜测供应商（如含 `qwen` 或 `llama` 一律归入 `"ollama"`，第 121 行！即使用户通过 OpenRouter / 阿里云百炼 / SiliconFlow API 调用云端 `qwen-max` 或 `llama-3.3-70b`，也会被错误归入本地免费 `"ollama"` 桶！）。
  - `usage-meter.ts:412`：当天不同模型标签超过 `MAX_MODELS = 32` 个时，`if (this.models.size >= MAX_MODELS) return;` **直接静默丢弃第 33 个及之后所有模型的调用计数、token 统计与最近调用记录**！
- **更好方案**：显式传入真实 `provider` 标识而非按模型名猜 `"ollama"`；超 32 个模型时聚合进 `"other"` 溢出桶而非静默漏记账。

---

#### 2.2 双层长期规划与周冲刺引擎 `src/plans/*`（3 文件）

##### `apps/agent-host/src/plans/compiler.ts`
- **行数**：637 | **职责**：定义 4 套跨领域长期规划模板（通用/学习/工程项目/职业），实现里程碑门禁推进、80% 容量约束周冲刺编译（`compileShortTermSprint`）与进度偏航检测（`evaluatePlanDrift`）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`addUtcDays`、`isGateSatisfied` 仅模块内使用）
- **>=600 行具象拆分方案**（拆为 3 个文件，单文件 <= 260 行）：
  1. `src/plans/presets.ts`（第 22-270 行）：4 套内置领域规划预设静态数据（支持外部 JSON/插件扩展）。
  2. `src/plans/drift-evaluator.ts`（第 540-637 行）：`evaluatePlanDrift` 偏航诊断规则引擎。
  3. `src/plans/compiler.ts`（保留 ~230 行）：里程碑证据应用与周冲刺容量排程核心纯函数。
- **关键缺陷与行号**：
  - `plans/compiler.ts:397`：**[P1 Bug]** `options.weekStart ?? previousSprint?.weekStart ?? isoDay(...)` 导致未显式传 `weekStart` 的重编冲刺永远沿用旧 `previousSprint.weekStart`。
  - `plans/compiler.ts:382-390`：`defaultActionTarget` 硬编码了前端路由 `/growth` 与 `/resume` 及中文按钮文案。
  - `plans/compiler.ts:493`：`.slice(0, 24)` 在合并 `[...finalOpen, ...doneActions]` 后直接截断前 24 项，若本周已完成动作较多，尾部已完成动作及其 `completedMinutes`（第 494-496 行）会被截掉丢失。

##### `apps/agent-host/src/plans/http.ts`
- **行数**：47 | **职责**：`/api/v1/agent/plans` 预设列表、计划读写与命令分发 HTTP 路由。 | **使用状态**：`ACTIVE`
- **评价**：轻量清晰，严格校验 `Content-Type: application/json` 与 128KB 请求体上限。

##### `apps/agent-host/src/plans/service.ts`
- **行数**：601 | **职责**：按 owner 隔离持久化 `ap_<id>.json`，执行乐观锁（`expectedRevision`）、最近 16 条幂等请求去重及 8 类规划变更命令状态机。 | **使用状态**：`ACTIVE`
- **>=600 行具象拆分方案**（拆为 2 个文件，单文件 <= 320 行）：
  1. `src/plans/commands.ts`（第 75-95、295-579 行）：纯函数命令处理器 `applyPlanCommand(plan, sprint, cmd, ts)`。
  2. `src/plans/service.ts`（保留 ~280 行）：`AgentPlansService` 存储、串行锁、幂等表裁剪与会话失效管理。
- **关键缺陷与行号**：
  - `plans/service.ts:102,593-595`：`this.revoked = new Set<string>()` 同样只增不减，登出 session 哈希无限累积。
  - `plans/service.ts:171-183,212-222`：`list()` 与 `create()` 每次都扫描目录下**全部** `ap_*.json` 并逐一读取 + 完整运行 `AgentPlanBundleSchema.safeParse`；`create()` 为检查跨文件 `requestId` 幂等性导致创建延迟随计划总数线性退化 $O(N)$。
  - `plans/service.ts:465-478`：`set_today_focus` 未校验 `cmd.actionIds` 中的 ID 是否真实存在于当前 `sprint.actions` 中（对比 `update_action_status` 第 441 行有校验），传入不存在的 ID 虽会被 `recomputeSprintMetrics` 过滤，但仍会空耗递增一次 `plan.revision`。

---

#### 2.3 历史运行管理器与 OS 沙箱 `src/runs/*`（3 文件）

##### `apps/agent-host/src/runs/legacy-http.ts`
- **行数**：199 | **职责**：处理已退役工作流/Run/Chat 的 `410` 响应、只读历史 LangGraph 检查点查询、CLI 运行时扫描接口及旧 Run SSE/取消路由。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `runs/legacy-http.ts:113`：`Number(headerValue.split(":")[1])` 解析 `Last-Event-ID` 时，因 `encodeSseEvent`（`event-bus.ts:20`）生成的 ID 形如 `run_xxx:12:abcd1234`（3 段冒号分隔），`split(":")[1]` 恰好取到序号 `12`，但若客户端传纯数字 `Last-Event-ID: 12` 则 `split(":")[1]` 为 `undefined` -> `NaN` 退化为从 `0` 全量重放。

##### `apps/agent-host/src/runs/run-manager.ts`
- **行数**：384 | **职责**：管理外部 CLI 子进程生命周期、超限输出熔断、`events.ndjson`/`result.json` 持久化与重启恢复。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`StartRunInput` 外部零引用；HTTP 创建入口已 410，仅保留嵌入式/测试 `start` 与线上只读回放/取消）
- **关键缺陷与行号**：
  - `runs/run-manager.ts:160`：**[安全隐患]** `env: { ...process.env, ...launch.env }` 将宿主全量环境变量传给子进程。
  - `runs/run-manager.ts:177,230,265`：超时或取消时仅发送 `SIGTERM` 且无后续 `SIGKILL` 兜底定时器；若子进程捕获忽略 `SIGTERM`，子进程将永久残留。
  - `runs/run-manager.ts:350-381`：构造时全量遍历并读入该 owner 历史所有 Run 的 `run.json` 与全部 `events.ndjson` 常驻内存（`this.records` + `this.events`），历史运行较多时内存占用无上限。

##### `apps/agent-host/src/runs/sandbox.ts`
- **行数**：143 | **职责**：生成 macOS `sandbox-exec`（SBPL）与 Linux `bubblewrap` 命令行进程隔离计划。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`SandboxProvider`、`SandboxPlanInput` 外部零直接引用）
- **关键缺陷与行号**：
  - `runs/sandbox.ts:98`：**[P0 安全漏洞]** Linux `bubblewrap` 使用 `--ro-bind / /` 将整机根文件系统只读暴露给沙箱进程，且未加 `--unshare-net`、`--unshare-ipc`、`--unshare-pid`，无法阻止跨租户读取 `accounts-v1/owners/*` 并联网外传！
  - `runs/sandbox.ts:59,76-77`：macOS `sandbox-exec`（已在 macOS 系统中标记 deprecated）默认放行 `(allow network-outbound)` 与共享 `/private/tmp` 写权限，且 `path.dirname(commandPath)` 若位于用户目录（如 `~/.local/bin`）会放行该目录整树读取。
- **更好方案**：Linux `bwrap` 必须改为最小白名单挂载（仅 `--ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /bin /bin` + 显式 `allowedReadPaths`）并默认启用 `--unshare-all`（禁网）；环境变量改为严格白名单过滤。

---

#### 2.4 独立能力合成、运行时探测与退役图/聊天模块（26 文件）

##### `apps/agent-host/src/capabilities/app-builder.ts`
- **行数**：232 | **职责**：微应用 `package.json` 依赖白名单校验、两阶段 Docker 构建参数规划与 Offer 背调合成样例 QuickJS 验证。 | **使用状态**：`UNUSED`（生产入口零可达，仅 `tests/app-builder.test.ts` 引用；线上微应用构建已由 `src/sandbox/build-service.ts` 承担）
- **改进建议**：其中的 `validateMicroAppPackageJson` 与两阶段无网容器构建思路可提炼合并入 `src/sandbox/`，删除本孤立文件及硬编码的求职 Offer 合成样例。

##### `apps/agent-host/src/capabilities/evidence-review.ts`
- **行数**：63 | **职责**：将归一化岗位列表与候选项目笔记按精确快照位置匹配生成待确认证据核对报告并独立复验。 | **使用状态**：`ACTIVE`
- **评价**：纯确定性转换与双向不变量校验，但与 `kernel/evidence-composition.ts` 职责高度重叠。

##### `apps/agent-host/src/capabilities/http.ts`
- **行数**：57 | **职责**：`/api/v1/agent/capabilities/*` 13 个子路由的请求校验与响应封装。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`capabilities/http.ts:12` `GET /api/v1/agent/capabilities` 未先调用 `access.valid()` 二次校验当前会话（仅依赖 `server.ts` 入口初检），且第 22、25、28、31、34、37 行每次响应后为了拿一个静态 `ownerId` 都额外调用一次 `await service.snapshot()`（触发对整个 `this.state` 的 `structuredClone`！）。

##### `apps/agent-host/src/capabilities/ollama.ts`
- **行数**：57 | **职责**：固定连接本机 `http://127.0.0.1:11434` 的 `gemma4:e2b-it-qat` 生成 `job-export-normalize-v1` JS 转换函数。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`GeneratedTool` 外部零直接引用）
- **关键缺陷与行号**：第 8、23、35、43 行硬编码模型名 `"gemma4:e2b-it-qat"` 与端口 `11434`，不支持 `OLLAMA_HOST` 环境变量或算力受限设备切换其他本地模型，也未复用 `privacy/local-ollama.ts` 客户端。

##### `apps/agent-host/src/capabilities/sandbox.ts`
- **行数**：74 | **职责**：通过隔离 `node:worker_threads` + `quickjs-emscripten` WASM 执行无宿主句柄纯同步 JSON 转换函数。 | **使用状态**：`ACTIVE`（15 处生产引用）
- **关键缺陷与行号**：
  - `capabilities/sandbox.ts:24-25`：通过 `Function.prototype.toString` 与 `_source.trim()` 字符串完全相等校验防止多语句注入，但若模型生成合法函数带有注释或尾分号空白差异可能引起边界误拒。
  - `capabilities/sandbox.ts:54`：每次调用冷启动独立 Node Worker 线程并重新加载编译 WASM 二进制，高频评测/验证时开销大。
- **更好方案**：引入固定大小（如 2 线程）的预热 Worker 池，每次请求在已加载的 `QuickJSWASMModule` 上创建全新 `newRuntime()`（设置内存/栈/中断上限）并在请求结束后 `rt.dispose()`，如遇超时再 `worker.terminate()` 重建。

##### `apps/agent-host/src/capabilities/service.ts`
- **行数**：429 | **职责**：`CareerCapabilities` 服务，管理能力评估、构建/资格验证队列、版本启停及合成简历采用工作区。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `capabilities/service.ts:56`：每个使用 `/capabilities` 的 owner 又额外持有一个常驻 `BEGIN EXCLUSIVE` 的 `writer-lease.sqlite` 连接。
  - `capabilities/service.ts:84,87,93`：每次读写都将整个历史任务、源码版本与合成简历状态全量 `structuredClone` 并全量重写单一 `career-capabilities-v1.json`。
  - **架构重复**：整套生命周期与 `AgentTaskKernel` 平行重复，应收敛为内核的标准 Capability 插件。

##### `apps/agent-host/src/capabilities/verification.ts`
- **行数**：86 | **职责**：内置 `board-v1`/`board-v2` 岗位导出归一化预言机（`sourceRows`）、留出集资格测试（`qualify`）与差异对比（`compareJobs`）。 | **使用状态**：`ACTIVE`
- **评价**：与 `kernel/tool-builder.ts` 相同，第 15-29 行宿主已自带完整 TypeScript `sourceRows` 实现并用来逐行 `isDeepStrictEqual` 校验模型生成的 JS 代码，属架构验证性质的封闭回路。

##### `apps/agent-host/src/runtime/definitions.ts`
- **行数**：117 | **职责**：声明 7 款外部本地 Agent CLI（Claude Code、OpenCode、Gemini CLI、Codex、DeepSeek Harness、Pi、Antigravity）的启动参数、探测标志与凭据路径。 | **使用状态**：`ACTIVE`
- **评价**：声明式表驱动结构清晰，易于扩展新 CLI Agent。

##### `apps/agent-host/src/runtime/index.ts`
- **行数**：3 | **职责**：`runtime/` 桶导出文件。 | **使用状态**：`UNUSED`（仅被未使用的 `src/index.ts` 引用）

##### `apps/agent-host/src/runtime/registry.ts`
- **行数**：430 | **职责**：扫描 `PATH` 及常见安装目录发现本地 CLI 可执行文件、带 30 秒 TTL 缓存探测版本/协议标志/认证就绪状态。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`RuntimeRegistryOptions` 外部零引用）
- **关键缺陷与行号**：
  - `runtime/registry.ts:149,164`：`selectedType === "oauth-personal"` 在第 149 行已 `return`，第 164 行 `if (selectedType === "oauth-personal" || selectedType === "oauth")` 中的前半分支为不可达死代码。
  - `runtime/registry.ts:50`：Windows 分支读取全局 `process.env["PATHEXT"]` 而非传入的 `options.env?.["PATHEXT"]`，破坏了注入环境的隔离性。

##### `apps/agent-host/src/runtime/worker-adapter.ts`
- **行数**：340 | **职责**：适配 Claude Code、Codex、OpenCode、Gemini CLI 的命令构造与 JSONL / stream-json 行流解析。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（仅被 `runs/run-manager.ts` 引用，5 个导出符号外部零引用；注意任务内核的实际 CLI 调用走的是 Batch 3 的 `src/native-tools/adapters.ts`，两套 CLI 解析器存在重复！）
- **关键缺陷与行号**：与 `src/native-tools/adapters.ts` 重复维护了 Claude / Codex / Gemini / OpenCode 四套 JSON 流解析逻辑，极易在 CLI 升级时一处修了一处漏修。

##### `apps/agent-host/src/verification/semantic-verifier.ts`
- **行数**：181 | **职责**：基于本地回环 Ollama（支持 `instruct-json` 与 `bespoke-minicheck` 两种模式，强校验 SHA-256 模型权重摘要）执行简历改写语义蕴含检查。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（5 个导出常量/类型/函数仅测试或内部使用）
- **评价**：连验证器自身输出都不盲信（`normalizeInstructVerdict` 第 78-88 行强制校验 `claimText` 必须是 `claim` 子串、`contradicted` 必须含真实 `premiseQuote` 子串否则降级为 `not_supported`），防幻觉工程质量极高！唯一局限是提示词（第 42-51 行）专用于求职简历改写，通用 Agent OS 下可推广为通用声明溯源核查器（Claim Entailment Verifier）。

##### `apps/agent-host/src/workspace/evidence-proposals.ts`
- **行数**：72 | **职责**：管理个人证据核对记录与追加式变更提案状态转换。 | **使用状态**：`ACTIVE`（仅被 `capabilities/service.ts` 引用）
- **关键缺陷与行号**：第 19 行 `prior` 每次在 `[...state.reviews, ...state.proposals]` 全量拼接数组中线性查找幂等键，且仅服务于实验性 `capabilities` 合成工作区。

##### `apps/agent-host/src/workspace/resume-adoption.ts`
- **行数**：106 | **职责**：创建纯合成中文测试简历（“合成候选人 / 缓存实验 / 调度实验”）并执行提案预览、采纳与补偿式撤销。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`resumeAsset` 外部零直接引用）
- **目录与产品定位问题**：第 39-44 行硬编码中文合成履历且第 55 行明确写明“不连接浏览器真实文档”，本质上是能力闭环验收沙盘（Sandbox Fixture），不应作为生产业务模块常驻 `src/workspace/`。

##### `apps/agent-host/src/graphs/career/graph.ts`
- **行数**：113 | **职责**：Era 2 遗留的 LangGraph 职业多阶段编排图骨架。 | **使用状态**：`UNUSED`（生产入口零可达，HTTP 已返回 410）
- **问题**：第 52-68 行 `fanout`、`normalize`、`locationEvidence`、`factCheck` 全部是不执行任何实际操作的占位空节点；建议整体归档删除。

##### `apps/agent-host/src/graphs/career/index.ts`
- **行数**：2 | **职责**：`graphs/career` 桶导出。 | **使用状态**：`UNUSED`

##### `apps/agent-host/src/graphs/career/state.ts`
- **行数**：38 | **职责**：`CareerAnnotation` LangGraph 状态定义。 | **使用状态**：`UNUSED`

##### `apps/agent-host/src/graphs/jd-match/graph.ts`
- **行数**：70 | **职责**：Era 1 遗留的 LangGraph JD 匹配状态图编译工厂。 | **使用状态**：`UNUSED`（生产入口零可达，HTTP 已返回 410）

##### `apps/agent-host/src/graphs/jd-match/index.ts`
- **行数**：2 | **职责**：`graphs/jd-match` 桶导出。 | **使用状态**：`UNUSED`（全仓生产与测试均零引用）

##### `apps/agent-host/src/graphs/jd-match/nodes.ts`
- **行数**：254 | **职责**：Era 1 JD 结构化提取、简历匹配与 `interrupt()` 人工确认节点。 | **使用状态**：`UNUSED`
- **问题**：第 28-45 行 `extractJson` 使用贪婪首尾括号截取，面对模型前后多余花括号极易解析出错；已被 `kernel/jd-match.ts` 完整取代，建议删除。

##### `apps/agent-host/src/graphs/jd-match/state.ts`
- **行数**：117 | **职责**：Era 1 `JdMatchAnnotation` 状态通道定义。 | **使用状态**：`UNUSED`

##### `apps/agent-host/src/chat/chat-service.ts`
- **行数**：340 | **职责**：Era 1 旧版 `/api/v1/agent/chat` 处理器（含自动续答拼接与 `badge_3d` 自动调用 `vorkService.render`）。 | **使用状态**：`UNUSED`（HTTP `/chat` 已在 `legacy-http.ts:193` 返回 410，仅 `tests/chat.test.ts` 引用）
- **严重问题**：第 74-118 行 `SYSTEM_PROMPT` 示例包含高度具体的上海个人离职/薪资/外企求职方案细节，且第 298 行在解析模型输出时未经用户确认直接触发 GPU 光追渲染；应彻底删除。

##### `apps/agent-host/src/chat/index.ts`
- **行数**：2 | **职责**：`chat/` 桶导出。 | **使用状态**：`UNUSED`

##### `apps/agent-host/src/chat/instructions.ts`
- **行数**：50 | **职责**：定义 `AGENT_CHAT_INSTRUCTIONS` 顾问系统提示词（被活跃内核 `kernel/free-chat.ts` 引用）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `chat/instructions.ts:14-24`：**[P0 开源阻断]** 将单一创始人专属求职背景（`.NET 8 / ABP vNext / OpenIddict / PLC / WPF`、大专学历/专升本、N+1 协商解除、4 个月短期经历、12 月与春节排期）硬编码进所有用户的默认 `free_chat` 系统提示词！
- **更好方案**：立即剥离全部个人特定技术栈、学历、离职细节与日历假设，重构为领域中立的 Desktop Agent OS 基础助手指令 + 可选挂载的通用《职业顾问 Skill 模板》（动态从当前用户自身的 `FactBase` 与 `CareerObjectives` 读取上下文，零预设个人背景）。

##### `apps/agent-host/src/chat/types.ts`
- **行数**：120 | **职责**：旧版聊天请求、消息与 5 种动作卡片的 Zod Schema（比 `@better-me/agent-contracts` 中的新版少了 4 种卡片）。 | **使用状态**：`UNUSED`（生产零可达，仅旧单测引用）
- **改进建议**：迁移剩余单测至 `@better-me/agent-contracts` 后删除，消除重复且滞后的 Schema 定义。

##### `apps/agent-host/src/events/event-bus.ts`
- **行数**：70 | **职责**：旧版 `AgentRunManager` 的内存事件总线与 SSE 帧编码器。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`EventPayload`、`EventListener` 外部零引用）
- **关键缺陷与行号**：`event-bus.ts:14,29` `this.events` 按 `runId` 永久保存全部事件数组无容量上限（对比 `TaskExecutionStreamHub` 限制 64 任务 × 256 事件），应随旧 `runs/` 模块逐步收敛合并。

---

## Batch 3 阶段总结：`antigravity/`、`chatgpt/`、`native-tools/`、`pricing/`、`routing/`（19 个文件，6,690 行）

### 1. 设计意图 vs 实际实现偏差
- **设计意图**：为多租户 Desktop Agent OS 提供按 `ownerId` 严格隔离的多外部运行时通道（Antigravity ACP 常驻子进程、ChatGPT OAuth 原生通道、macOS `sandbox-exec` 强隔离的 `codex`/`claude-code`/`opencode`/`gemini-cli` 原生 CLI 通道、模型路由探针以及实时官方模型定价同步）。
- **实际实现偏差**：
  1. **`native-tools` vs `antigravity` 的隔离标准严重撕裂**：`native-tools/service.ts` 严格将凭证写入 `owners/<ownerId>/native-tools/` 并禁用环境继承与宿主机目录读取；而 `antigravity/service.ts` 却将 `default` 槽位直接绑定到宿主机全局 `~/.gemini/oauth_creds.json`，将多账号扩展槽位直接建在宿主机全局 `~/.betterme-agy-profiles/<profileId>`（而非 `owners/<ownerId>/` 下），并在 `antigravity/client.ts:413-417` 将宿主机 `process.env` 中的 `GEMINI_API_KEY`、`GOOGLE_APPLICATION_CREDENTIALS` 透传给所有租户的子进程，直接违背 [README.md](../../../apps/agent-host/README.md#L57) 的“不能继承系统共享凭据”红线。
  2. **三套并行的进程沙箱各自为战**：`native-tools/process.ts`（macOS `sandbox-exec` + 本地 CONNECT 代理 DNS 公网校验，非 macOS 直接拒绝运行）、`runs/sandbox.ts`（Linux `bubblewrap` 误挂载 `--ro-bind / /`）、`antigravity/client.ts`（依赖外部 `agy acp --sandbox` 参数且开放用户 Workspace 读写），缺少跨平台统一的 OS 沙箱内核。
  3. **多运行时用量计量残缺**：`native-tools/adapters.ts:187` 仅在 `codex` 分支提取 `providerTokenUsage`，而 `claude-code`、`gemini-cli`、`opencode` 三个适配器完全未解析 Token 用量（`this.usage` 恒为 `undefined`），导致 `ModelUsageMeter` 与账户预算守卫对非 Codex 原生 CLI 推理失明。

### 2. 状态机、并发与性能高危缺陷
- **每次推理前的多余远程 `listModels` 网络往返（`chatgpt/service.ts:377`）**：`perform()` 在每次 `respondTask` 调用前无缓存同步调用 `await this.models(input.profileId, combined)` 向 OpenAI 发起实时模型列表请求，平白给每次推理叠加数百毫秒至数秒的网络延迟与失败面。
- **单槽位全局阻塞登录（`native-tools/service.ts:101,682-691,805-814`）**：`NativeAccountTools` 仅维护单个 `private pending?: Pending` 字段；若用户在 Codex 某槽位发起设备码登录未手动取消（10 分钟有效期），期间尝试登录 Claude Code 或另一槽位会直接抛 `409 authorization_in_progress`。
- **高频全量 CLI 协议重检与内存增长**：`native-tools/service.ts:605-621` 的 `usable(id)` 每次创建 `reasoner` 都调用 `capabilities()` 遍历全部运行时；`native-tools/service.ts:111` 的 `revokedSessions` 与 `routing/service.ts:24` 的 `sessions` 集合随会话轮换无限增长；`routing/service.ts:95` 将包含完整模型输出文本的 Promise 在 `inFlight` 中保留 10 分钟，违背其自身“不缓存模型输出”注释。

### 3. 开源产品化与安全阻断问题
- **macOS Keychain 主密钥经命令行参数泄露（`chatgpt/credential-encryption.ts:62`）**：`security add-generic-password ... -w <hex_key>` 将 256 位 AES 密钥明文放在进程 `argv` 中，同机任意进程可通过进程表短暂截获；Windows 分支（第 102-130、186 行）不仅丢弃 `scopeId`，且每次加解密都冷启动 `powershell.exe` 动态编译 C# `System.Security`。
- **会话租约（Lease）校验不一致**：`chatgpt/http.ts:13-45` 完全未接入 `lease.valid()` 二次校验；`antigravity/http.ts:106-148` 的多账号增删改与登录路由未将 `lease` 传入 `service` 内部事务边界；`pricing/http.ts:68-85` 的 `GET /pricing` 漏检 `isCurrentOwner()`，且 `POST /pricing/refresh` 允许普通租户传 `{ force: true }` 强制刷新全局共享定价库。
- **跨领域职业提示词硬编码在底层 CLI 适配器（`native-tools/adapters.ts:48`）**：底层通用 CLI 启动器将 `"career guidance"` 与 `"personal contribution from project functionality"` 写死在全局 `developer_instructions` / `--system-prompt` 中。

---

### Batch 3 逐文件台账（19 个文件）

##### `apps/agent-host/src/antigravity/client.ts`
- **行数**：1,102 | **职责**：封装 `agy acp --stdio` 常驻子进程的 JSON-RPC 2.0 NDJSON 传输层、会话复用、模型目录探测与流式增量解码。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`MAX_ACP_LINE_BYTES`、`AntigravityInitializeInfo`、`AntigravitySessionCatalog`、`AntigravityPromptInput`、`AntigravityPromptOutput`、`extractCatalogFromSessionResult`、`AntigravityAcpClientOptions` 外部零引用）
- **关键缺陷与行号**：
  - `antigravity/client.ts:390-421`：**[多租户凭据泄露]** `buildCleanAcpEnv` 从宿主 `process.env` 直接拷贝 `GEMINI_API_KEY`、`GOOGLE_CLOUD_PROJECT`、`GOOGLE_APPLICATION_CREDENTIALS` 注入每个 owner 的 `agy acp` 子进程。
  - `antigravity/client.ts:179-207`：`classifyRpcFailure` 用宽泛子串匹配（如 `lower.includes("credentials")`、`lower.includes("exhausted")`），会把包含 `"context window exhausted"` 或普通参数报错误判为 `401 antigravity_auth_required` 或 `429 antigravity_quota_exceeded`（进而在 `service.ts:622,1078` 污染账号限流状态）。
  - `antigravity/client.ts:573-595`：`handleStdoutChunk` 每次收到分片都对整个累积 `stdoutBuffer` 重新计算 `Buffer.byteLength`，并在 `while` 循环中反复切片字符串，多帧突发时呈 $O(K^2)$ 拷贝开销。
  - `antigravity/client.ts:948,1019`：无论模型是 Gemini（1M）还是 Claude Sonnet/Opus（200K），一律硬编码 `contextWindow: 1_048_576`，导致前端上下文水位百分比失真。
- **大文件拆分方案（1,102 行）**：
  1. `antigravity/acp-protocol.ts`（~360 行）：RPC 错误分类、目录提取、上下文水位与增量文本提取纯函数。
  2. `antigravity/acp-transport.ts`（~380 行）：子进程生命周期、NDJSON 帧缓冲、请求超时与并发信号中止。
  3. `antigravity/client.ts`（~360 行）：高层会话池（`initialize` / `probe` / `prompt`）门面。

##### `apps/agent-host/src/antigravity/http.ts`
- **行数**：179 | **职责**：`/api/v1/agent/antigravity/*` 状态探测、模型切换、多账号槽位管理与 OAuth 登录 HTTP 路由。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `antigravity/http.ts:25`：`probeOrModelsBodySchema` 使用 `.passthrough()`，与同文件其余 Schema 的 `.strict()` 不一致。
  - `antigravity/http.ts:106-148`：`createProfile`、`selectProfile`、`deleteProfile`、`login` 未把 `lease` 传入 `AntigravityAcpService` 内部序列化锁内校验，存在异步执行期间租约失效仍落盘的竞态窗口。

##### `apps/agent-host/src/antigravity/service.ts`
- **行数**：1,129 | **职责**：管理 Antigravity 二进制发现、多账号槽位清单、客户端池化与任务分发。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`AntigravityAcpServiceOptions`、`AntigravityTaskDispatchInput`、`AntigravityTaskDispatchResult` 外部零引用）
- **关键缺陷与行号**：
  - `antigravity/service.ts:138-163,196-199,296-306,773-774`：**[P0 多租户隔离漏洞]** `default` 槽位直接读取宿主机共享 `~/.gemini/oauth_creds.json`，新建槽位存储在宿主机共享 `~/.betterme-agy-profiles/<profileId>` 并支持物理 `fs.rm` 删除，完全脱离 `owners/<ownerId>/` 租户边界，多用户共用一台主机时共享同一 Google 登录态且可互相感知影响。
  - `antigravity/service.ts:839-846`：`login()` 以无交互后台方式执行 `execFileAsync(binaryPath, ["acp", ..., "--login"], { timeout: 120_000, windowsHide: true })`，在远程/无浏览器环境或需要终端交互时会静默挂起 120 秒后超时。
  - `antigravity/service.ts:961-963,1008`：入参校验了 `input.permissionMode`，但第 1008 行调用 `client.prompt` 时硬编码覆盖为 `permissionMode: "plan"`（而 `tasks/runtime.ts:180` 却把 `runtime.permissionMode` 计入 `runtimeFingerprint`，造成切换权限模式触发指纹变更却从未真正生效）。
- **大文件拆分方案（1,129 行）**：
  1. `antigravity/binary-locator.ts`（~220 行）：跨平台可执行文件探测、安全路径校验与版本缓存。
  2. `antigravity/profile-store.ts`（~420 行）：迁移至 `owners/<ownerId>/antigravity/` 下的独立槽位清单与 OAuth 状态检测。
  3. `antigravity/service.ts`（~490 行）：客户端实例池、模型选择与任务分发编排。

##### `apps/agent-host/src/chatgpt/credential-encryption.ts`
- **行数**：258 | **职责**：为 ChatGPT OAuth 凭据提供基于 OS 密钥链（macOS Keychain / Windows DPAPI / Linux `secret-tool`）或父进程 IPC 的 AES-256-GCM 落盘加密。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `chatgpt/credential-encryption.ts:62`：**[P1 本地密钥暴露]** macOS `security add-generic-password ... -w <key>` 将主密钥直接放入命令行参数（`argv`），暴露在瞬时系统进程列表中；应改用 `security -i` 标准输入管道传入。
  - `chatgpt/credential-encryption.ts:102-130,186`：Windows `createOsCredentialEncryption(scopeId)` 忽略 `scopeId` 隔离参数，且每次 `encrypt`/`decrypt` 都派生 `powershell.exe` 编译 `System.Security`，单次耗时高达数百毫秒。
  - `chatgpt/credential-encryption.ts:216`：`createIpcCredentialEncryption` 在全局 `process.on("message", ...)` 注册监听器且无 `dispose()` 清理机制。

##### `apps/agent-host/src/chatgpt/errors.ts`
- **行数**：301 | **职责**：将 `@better-me/chatgpt-auth-sdk` 错误码映射为 HTTP 状态码与中文用户提示。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`providerFailure` 在生产代码零调用，仅单测引用）
- **改进建议**：删除或接入未使用的 `providerFailure`（第 284 行），并将 40+ 条硬编码中文文案抽离为错误码 + 前端 i18n 字典。

##### `apps/agent-host/src/chatgpt/http.ts`
- **行数**：65 | **职责**：`/api/v1/agent/chatgpt-auth/*` 登录发起、模型查询、主账号切换与解绑路由。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`chatgpt/http.ts:13-45`（配合 `server.ts:534,1172`）：所有异步操作前后均未校验 `lease.valid()`，与同级 `handleAntigravity` / `handleSources` 的会话吊销防线不一致。

##### `apps/agent-host/src/chatgpt/service.ts`
- **行数**：495 | **职责**：封装每 owner 独立的 `ChatGptService`（多账号槽位持久化、设备登录轮询与流式推理响应校验）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`AccountOutput` 类型外部零引用）
- **关键缺陷与行号**：
  - `chatgpt/service.ts:377`：**[性能瓶颈]** `perform()` 在每次任务推理前都实时调用 `await this.models(input.profileId, combined)` 拉取远端模型目录，无短期 TTL 缓存。
  - `chatgpt/service.ts:38-47`：模块级 `syntheticTestKeys` Map 按临时目录路径永久缓存测试密钥，单测大量创建临时目录时从不淘汰。

##### `apps/agent-host/src/native-tools/adapters.ts`
- **行数**：233 | **职责**：定义 `codex`、`claude-code`、`opencode`、`gemini-cli` 四种受控无工具 CLI 启动参数与流式 JSON 输出状态机 `NativeOutput`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `native-tools/adapters.ts:187` vs `190-230`：**[计量缺失]** 仅 `codex` 分支赋值 `this.usage = providerTokenUsage(event["usage"])`；`claude-code`、`gemini-cli`、`opencode` 完成后 `this.usage` 恒为空，导致非 Codex 原生 CLI 的 Token 消耗与预算统计漏记。
  - `native-tools/adapters.ts:48`：全局受控指令硬编码 `"career guidance"` 与 `"Never infer personal contribution from project functionality"`，应解耦为基础安全边界指令 + 任务级协议指令注入。

##### `apps/agent-host/src/native-tools/process.ts`
- **行数**：292 | **职责**：实现 macOS `sandbox-exec` 动态白名单 Profile 生成、Mach-O 动态库解析（`otool -L`）与防 DNS 重绑定的单次认证 HTTP CONNECT 代理。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`executablePlan` 仅内部及单测调用，生产外部模块零导入）
- **关键缺陷与行号**：
  - `native-tools/process.ts:259`：非 `darwin` 平台一律返回 `false`（`sandbox_unavailable`），Linux / Windows 桌面端无法使用任何原生 CLI 通道；应与统一跨平台沙箱层整合（Linux Bubblewrap 最小只读根 + Windows AppContainer/JobObject）。
  - `native-tools/process.ts:33-61`：全局 `libraries` Map 仅以二进制路径字符串为键永久缓存 `otool -L` 结果，不校验文件 `mtimeMs`；运行期间若 Homebrew 升级 `node` 或 CLI，旧 Cellar 路径会导致沙箱 dyld 加载失败直至重启。
  - `native-tools/process.ts:180-182`：`providerProxy` 解析 DNS 后仅连接 `addresses[0]`，在双栈网络但 IPv6 不可达环境下缺少 Happy Eyeballs 回退重试。
  - `native-tools/process.ts:220-225`：`execute()` 在已通过 `onOutput` 流式消费帧的情况下仍将最多 2MB 标准输出完整拼接在 `output` 字符串中。

##### `apps/agent-host/src/native-tools/service.ts`
- **行数**：1,266 | **职责**：管理每 owner 独立的原生 CLI 多账号槽位、协议兼容性预检、Codex 设备码登录、Claude OAuth 授权码交换及串行化推理执行。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`NativeCapability`、`NativeLogin` 类型外部零导入）
- **关键缺陷与行号**：
  - `native-tools/service.ts:101,682-691,805-814`：整个实例共用单一 `this.pending` 登录槽；任一 Provider 登录未超时前会阻塞该 owner 下其他所有 Provider/槽位的登录请求。
  - `native-tools/service.ts:605-621`：`usable(id)` 内部全量调用 `this.capabilities()`，为校验单个 CLI 触发所有注册运行时的磁盘读取与协议探测。
  - `native-tools/service.ts:111,967`：`revokedSessions` Set 只增不减，无容量或过期淘汰。
- **大文件拆分方案（1,266 行）**：
  1. `native-tools/profile-manifest-store.ts`（~320 行）：多账号槽位 `profiles.json` 与 `connection.json` / `auth.json` 读写及限流标记更新。
  2. `native-tools/login-flows.ts`（~380 行）：按 `slotKey` 独立隔离的 Codex 设备码与 Claude OAuth PKCE 登录状态机。
  3. `native-tools/protocol-prober.ts`（~200 行）：按单个 `NativeId` 按需执行的 CLI 标志与沙箱预检缓存。
  4. `native-tools/service.ts`（~360 行）：`reasoner` 串行执行链、会话吊销与敏感 Token 输出拦截门面。

##### `apps/agent-host/src/native-tools/task-adapters.ts`
- **行数**：83 | **职责**：为长生命周期任务提供容量受限（默认 32）的无状态原生推理器槽位绑定池 `NativeTaskAdapters`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`native-tools/task-adapters.ts:21`：当同一 `key` 的旧绑定已处于空闲（`holders === 0 && !entry.active`）但 `entry.session !== session` 时，未自动驱逐空闲旧绑定重建，而是直接抛 `409 native_task_binding_changed`。

##### `apps/agent-host/src/pricing/fetchers.ts`
- **行数**：298 | **职责**：支持 HTTPS 白名单跳转校验、压缩流解码与系统代理探测的上游模型定价抓取器。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `pricing/fetchers.ts:54-57`：**[工作目录配置注入风险]** `resolveProxy` 读取相对当前工作目录的 `path.resolve("data/network-settings.json")`；在不可信目录启动 CLI 时可能被注入自定义 `proxyUrl` 劫持定价外发流量。
  - `pricing/fetchers.ts:45`：`detectMacProxy` 直接拼接 `http://${host}:${port}`，当系统代理地址为未加方括号的 IPv6 字面量时会构造非法 URL 抛 `proxy_error`。

##### `apps/agent-host/src/pricing/http.ts`
- **行数**：102 | **职责**：处理 `/api/v1/agent/usage*` 与 `/api/v1/agent/pricing*` 的用量查询、预算设置、定价刷新与管理员覆盖路由。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `pricing/http.ts:68-71`：`GET /api/v1/agent/pricing` 缺少 `await deps.isCurrentOwner()` 校验（与同文件其余 4 个端点不一致）。
  - `pricing/http.ts:72-85`：`POST /api/v1/agent/pricing/refresh` 未校验管理员权限或按租户节流 `force: true`，允许普通租户强制触发全局 6 个上游源的并发外网请求。

##### `apps/agent-host/src/pricing/parsers.ts`
- **行数**：273 | **职责**：从 OpenAI / Anthropic / Gemini / DeepSeek 官方文档表格及 OpenRouter / models.dev JSON 解析标准层模型单价。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `pricing/parsers.ts:93,115`：正则硬编码模型族白名单（OpenAI 仅匹配 `gpt-*|o1|o3|o4-mini`，DeepSeek 仅匹配 `flash|v4-pro|chat|reasoner`），导致 `o4`、`o4-pro`、`deepseek-v3`、`deepseek-r1` 等新模型在官方文档同步时被静默丢弃。
  - `pricing/parsers.ts:260`：`id.toLowerCase().split("/")` 仅取前两段，遇到三段式模型路径会截断尾部标识。
- **更好方案**：以结构化 JSON 注册表（`models.dev` / `openrouter` + 签名维护的远程 JSON 快照）为主数据源，文档 HTML/Markdown 正则爬虫降级为离线校验脚本而非线上运行时主逻辑。

##### `apps/agent-host/src/pricing/sources.ts`
- **行数**：25 | **职责**：定义 6 类定价数据源 URL 列表与注册表类型判断。 | **使用状态**：`ACTIVE`
- **评估**：结构清晰，无冗余逻辑。

##### `apps/agent-host/src/pricing/sqlite-store.ts`
- **行数**：266 | **职责**：基于 `node:sqlite` WAL 模式的模型价格目录、别名与同步状态持久化存储。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`getSourceStatus` 全仓零调用；`deleteUserOverride` 仅单测调用，HTTP 层未暴露取消覆盖接口）
- **关键缺陷与行号**：
  - `pricing/sqlite-store.ts:96-102`：`fs.realpathSync(directory) !== directory` 仅豁免了 macOS `/tmp` 与 `/var` 前缀；若用户将 `--checkpoint-dir` 指向软链接挂载卷或包含软链接的父目录，启动即抛 `unsafe_pricing_store` 崩溃。
  - `pricing/sqlite-store.ts:160,169`：依赖 `PRAGMA data_version` 判断缓存有效性，但 SQLite 同连接写入不会递增 `data_version`，全靠写路径手动置空 `this.cached = undefined`（第 160 行仅在 `begin === "BEGIN IMMEDIATE"` 时置空，易在扩展写事务模式时留下陈旧缓存隐患），建议直接用进程内单调递增 `mutationSeq` 结合 `data_version`。

##### `apps/agent-host/src/pricing/sync-service.ts`
- **行数**：133 | **职责**：协调多源定价冷却窗口、去重并发抓取、后台按需刷新与优雅关闭。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `pricing/sync-service.ts:74-89` vs `55-58`：`syncProvider` 捕获所有 `PricingFetchError` 并写入失败状态后正常返回 `undefined`，导致 `refresh()` 即使在全部上游请求因断网或代理错误 100% 失败时仍向 HTTP 调用方返回 `200 OK`。
  - `pricing/sync-service.ts:20-30`：`providerFor` 通过切割 UI 展示符号 `"·"` 推断供应商，耦合了展示层字符串格式。

##### `apps/agent-host/src/routing/http.ts`
- **行数**：26 | **职责**：处理 `GET /api/v1/agent/routing` 与 `POST /api/v1/agent/routing/probe` 路由。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：`routing/http.ts:15`：`GET /api/v1/agent/routing` 未校验 `await lease.valid()`。

##### `apps/agent-host/src/routing/service.ts`
- **行数**：164 | **职责**：执行本地 Ollama 优先、显式云授权回退的无资料路由探针与请求幂等合并。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `routing/service.ts:24,162`：`this.sessions` 已吊销会话集合无上限累积。
  - `routing/service.ts:95`：`inFlight` 在请求完成后仍保留已决议 Promise（含模型输出字符串）长达 10 分钟，既占用内存又在瞬时失败后 10 分钟内锁定相同幂等键无法重试。

---

## Batch 4 阶段总结：`cua-driver/`、`device-mirror/`、`phone-use/`（15 个文件，14,827 行）

### 1. 设计意图 vs 实际实现偏差（通用 Desktop Agent OS 视角）
- **设计意图**：为 Desktop Agent OS 构建跨设备计算机使用（Computer-Use & Mobile-Use）基础设施——包括桌面后台无焦点可访问性自动化（`cua-driver`）、iOS Continuity / Android scrcpy 60fps 低延迟投屏镜像（`device-mirror`），以及混合 Apple Vision OCR + OpenCV + 多模态视觉模型（VLM）的移动端只读自动化引擎（`phone-use`）。
- **实际实现偏差**：
  1. **通用移动 GUI 底座与国内求职垂类逻辑严重锁死**：`phone-use`（乃至位于 `device-mirror/` 目录下的 `vision-opencv.py`）将 `"boss" | "51job" | "liepin" | "linkedin" | "zhaopin"` 五大招聘 App 的包名、底部导航栏词表、薪资正则、防误触投递词表直接写死在核心 `PhoneDriver.observe`、`VisionBridge.segmentCards`、`PhoneNavigator` 与 Python 视觉脚本中。开源为通用 Desktop Agent OS 时，外部开发者无法复用这套移动端视觉代理去操作电商、社媒、财务或生产力 App。
  2. **跨包源码越界引用与运行时编译耦合**：`device-mirror/ios-stream.ts:131,140,418` 在运行时越过 workspace 边界查找 `../../../desktop/src/native/iphone-mirror-helper.swift` 并调用宿主机 `/usr/bin/swiftc` 现场编译；`phone-use/vision-bridge.ts:264` 反向跨目录引用 `../device-mirror/vision-opencv.py`（而 `device-mirror` 自身完全不使用该 Python 文件），并硬编码优先查找 `/opt/miniconda3/bin/python3`（第 162、280 行）。
  3. **双 `control-daemon` 实例互相争抢同一 macOS 镜像窗口**：`device-mirror/index.ts:339,717` 与 `phone-use/vision-bridge.ts:573` 各自独立创建了 `createIosStreamEngine`，且前端打开投屏流时 `ios-stream.ts:699` 派生一个 `iphone-mirror-helper control-daemon --single-window`，而 `phone-use/driver.ts:338` 又派生第二个常驻 `control-daemon --single-window`，两个守护进程同时调整窗口锚点并注入事件。

### 2. 状态机、并发与协议竞态高危缺陷
- **`control-daemon` 无请求 ID 导致超时后响应永久错位（[P1 协议竞态] `phone-use/driver.ts:310-314,352` 与 `device-mirror/ios-stream.ts:712-729,759-767`）**：两处守护进程通信均采用无 `id` 的裸 JSON 行 FIFO 队列（对比 `vision-bridge.ts:514` 正确携带了自增 `id`）。当某次点击/滑动在 1.5s/3.5s 定时器触发时从队列摘除或清空 `inFlightControl` 并紧接着发送下一条指令，底层 Swift 守护进程稍后吐出的上一条慢指令回包 `{"ok":true}` 会被误当作**下一条指令**的成功确认，造成后续所有控制指令与回包逐格错位！
- **多租户并发争抢同一物理手机（`phone-use/collector.ts:976-984` + `server.ts:613`）**：`PhoneJobCollector` 是进程级全局单例，但 `startCollection` 仅停止同一 `ownerId` 下的旧会话；不同 `ownerId` 同时发起采集时，两个自动循环会在同一部连接的 iPhone/Android 上交错滑动与点击，没有任何物理设备级互斥租约（Device Lease）。
- **高频视频流缓冲区拼接开销**：`device-mirror/android-scrcpy.ts:227`、`ios-stream.ts:152` 与 `ws-server.ts:530` 在 TCP `data` 事件中每收到一个分片就执行 `Buffer.concat`，面对 60fps H.264 关键帧跨分片到达时会产生高频 Buffer 分配拷贝。

### 3. 安全与隐私外发阻断漏洞
- **手机实时截图经未校验 `visionModel.baseUrl` 外发与 SSRF（[P0 安全/隐私漏洞] `phone-use/vision-advisor.ts:409-450`）**：`invokeMultimodalJson` 对调用方传入的 `settings.baseUrl` 未做任何协议、内网 IP（RFC1918 / `169.254.169.254` / 非受控本机端口）或重定向拦截（甚至漏设 `redirect: "error"`），直接将包含用户手机屏幕隐私画面的 Base64 图像 POST 到任意目标地址，且完全绕过了内核级云端外发授权记录（Consent Ledger）。
- **`cua-driver` 子进程继承全量宿主环境与算力密钥共享（`cua-driver/service.ts:127-130,402-404,640`）**：`StdioMcpConnection` 启动 `cua-driver mcp` 时未清洗 `process.env`（暴露 `AGENT_HOST_TOKEN` 等宿主敏感变量）；`runGeminiLoop` 在未传 `apiKey` 时自动回退使用宿主机全局 `process.env.GEMINI_API_KEY`，且 `validateGeminiEndpoint` 允许任意 `http://127.0.0.1:<port>/<path>` 发起 POST 请求。

---

### Batch 4 逐文件台账（15 个文件）

##### `apps/agent-host/src/cua-driver/service.ts`
- **行数**：827 | **职责**：封装 `cua-driver mcp` 常驻 JSON-RPC stdio 连接、JSON Schema 转 Gemini Function Declarations 清洗器及多步桌面后台自动化循环。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CuaDriverTool`、`CuaDriverStatus`、`CuaDriverInvokeInput`、`CuaDriverInvokeResult`、`CuaDriverRunInput`、`CuaDriverRunStep`、`CuaDriverRunResult`、`CuaDriverServiceOptions` 外部模块零显式导入）
- **关键缺陷与行号**：
  - `cua-driver/service.ts:402-404`：`nodeSpawn` 未显式传入最小化 `env`，导致 `cua-driver` 子进程完整继承宿主机敏感环境变量。
  - `cua-driver/service.ts:338-341`：`StdioMcpConnection.handleStdoutChunk` 对 `this.buffer` 无最大字节上限保护，超大可访问性树响应可引发内存暴涨。
  - `cua-driver/service.ts:127-130,640`：允许任意本机 loopback HTTP 端口作为 Gemini endpoint，且默认共享宿主 `process.env.GEMINI_API_KEY`；同时 `CuaDriverService` 无按 owner 互斥锁，并发请求可同时驱动宿主机桌面窗口。
- **大文件拆分方案（827 行）**：
  1. `cua-driver/stdio-mcp-client.ts`（~260 行）：带行长限制与环境隔离的通用轻量 Stdio MCP 传输客户端。
  2. `cua-driver/gemini-schema-adapter.ts`（~200 行）：JSON Schema 到 Gemini 工具声明转换与结果摘要。
  3. `cua-driver/service.ts`（~360 行）：二进制探测、桌面设备租约守卫、单工具调用与模型循环编排。

##### `apps/agent-host/src/device-mirror/android-scrcpy.ts`
- **行数**：1,229 | **职责**：实现 Android ADB 设备探测、scrcpy 2.x/3.x/4.x 视频流解复用器（`ScrcpyVideoStreamDemuxer`）与二进制触控/按键/剪贴板控制帧编码器。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`AndroidExecResult`、`AndroidScrcpyEngineDeps`、`parseScrcpyMajorVersion`、`ScrcpyCodecMeta` 仅被桶或内部使用，外部零直接引用）
- **关键缺陷与行号**：
  - `device-mirror/android-scrcpy.ts:958-962`：每次建立会话固定推送到共享路径 `/data/local/tmp/scrcpy-server.jar`，若同一台手机存在并发重连会话会发生覆盖竞争。
  - `device-mirror/android-scrcpy.ts:791-820`：`connectWifi(address)` 仅校验 `host:port` 语法，未限制目标必须处于局域网网段，在多租户部署中可被用于探测公网或宿主云内网端口。
  - `device-mirror/android-scrcpy.ts:227`：流解复用器在多帧累积时重复执行 `Buffer.concat`，可改为环形块队列（Chunked Ring Buffer）减少拷贝。
- **大文件拆分方案（1,229 行）**：
  1. `device-mirror/scrcpy-demuxer.ts`（~260 行）：scrcpy v2/v3/v4 视频头与帧解复用状态机。
  2. `device-mirror/scrcpy-control-encoder.ts`（~360 行）：DOM 键盘映射与触控/滚轮/剪贴板二进制编码纯函数。
  3. `device-mirror/adb-discovery.ts`（~220 行）：ADB/scrcpy 路径解析、版本检测与设备列表解析。
  4. `device-mirror/android-scrcpy.ts`（~390 行）：ADB 端口转发、进程生命周期与会话组装。

##### `apps/agent-host/src/device-mirror/index.ts`
- **行数**：717 | **职责**：聚合 macOS `iPhone Mirroring.app`、USB iOS 设备探测与 Android scrcpy 引擎的统一门面，并在模块顶层导出默认全局单例 `deviceMirrorService`。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`ExecFileResult`、`ExecFileRunner`、`DeviceMirrorServiceDeps` 外部零导入）
- **关键缺陷与行号**：
  - `device-mirror/index.ts:717`：模块加载即实例化全局单例 `export const deviceMirrorService = createDeviceMirrorService()`，模糊了宿主生命周期管理与单测隔离边界。
  - `device-mirror/index.ts:596-636,653-675`：`hideNativeWindow` 与 `showNativeWindow` 的回退分支与 `ios-stream.ts:456-539` 存在 ~80 行高度重复的 CLI 调用与 JSON 解析代码。
- **大文件拆分方案（717 行）**：
  1. `device-mirror/usb-ios-prober.ts`（~200 行）：`system_profiler SPUSBDataType` 解析与 TTL 并发去重缓存。
  2. `device-mirror/service.ts`（~440 行）：`createDeviceMirrorService` 核心编排（移除模块顶层副作用单例）。
  3. `device-mirror/index.ts`（~70 行）：纯类型与工厂桶导出。

##### `apps/agent-host/src/device-mirror/ios-stream.ts`
- **行数**：1,066 | **职责**：管理 macOS 原生 Swift `iphone-mirror-helper` 按需编译、ScreenCaptureKit 视频/无损 PNG 帧管道与后台控制守护进程。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`IosHelperExecResult`、`IosStreamEngineDeps`、`IosHelperWindowStatus`、`IosHelperFullStatus`、`IosStreamSessionHandle` 外部零直接引用）
- **关键缺陷与行号**：
  - `device-mirror/ios-stream.ts:712-729,759-767`：**[P1 控制回包错位]** `pumpControlQueue` 超时（1500ms）后清空 `inFlightControl` 并立即发出下一条命令，但 Swift `control-daemon` 无请求 ID，前一条慢命令迟到的 stdout JSON 行会错误结算当前新命令。
  - `device-mirror/ios-stream.ts:130-143,418`：跨应用硬编码相对路径查找 `apps/desktop/src/native/iphone-mirror-helper.swift` 并在生产进程内调用 `/usr/bin/swiftc` 编译；当用户机器未安装 Xcode Command Line Tools 时直接失败。应将原生 helper 抽为独立构建产物随桌面安装包签名预编译分发。
  - `device-mirror/ios-stream.ts:705`：`controlStdoutBuf` 无长度上限保护。
- **大文件拆分方案（1,066 行）**：
  1. `device-mirror/ios-helper-compiler.ts`（~260 行）：Swift 助手二进制定位、哈希缓存校验与受控编译。
  2. `device-mirror/ios-control-daemon.ts`（~320 行）：带请求序号（`id`）对齐与高频移动合并的控制队列客户端（供 `ios-stream` 与 `phone-use/driver` 共用单一实例！）。
  3. `device-mirror/ios-stream.ts`（~480 行）：`stream-ios` 二进制包解析、实时 PNG 快照等待队列与会话管理。

##### `apps/agent-host/src/device-mirror/vision-opencv.py`
- **行数**：1,022 | **职责**：提供帧稳定性检测、相位相关/模板匹配滚动位移计算、招聘卡片分割、人机门控检测及 VLM 候选框标注的本地 Python 视觉守护脚本。 | **使用状态**：`ACTIVE`（虽无 TS `import`，但被 `phone-use/vision-bridge.ts:264-272` 通过子进程动态调用）
- **目录归属与架构问题**：
  - **目录错放**：位于 `src/device-mirror/` 下，但 `device-mirror` 完全不调用它，唯一调用方是 `src/phone-use/vision-bridge.ts`；应迁入移动端视觉模块。
  - **领域耦合**：第 35-136 行硬编码薪资正则、BOSS直聘/猎聘/51Job/智联/LinkedIn 顶底栏词表，第 704-720 行用“每张卡片最多一行薪资”作分割不变量，无法用于非招聘 App 的列表卡片分割。
- **关键缺陷与行号**：
  - `device-mirror/vision-opencv.py:393-396`：在 Python 层用列表推导对 ~2,000 行逐行切片调用 `np.median`，成为高分辨率截图分割的主要 CPU 热点（可用 `cv2.medianBlur` 向量化提速 10x+）。
  - `device-mirror/vision-opencv.py:884-885`：`if hasattr(Image, "truetype"): pass` 死代码分支，且第 890-892 行硬编码 macOS 专属系统字体路径（Linux/Windows 下恒回退默认位图字体）。
- **大文件拆分方案（1,022 行）**：
  1. `mobile-vision/frame_metrics.py`（~260 行）：领域无关的 `stability`、`scroll-delta` 与横线分割检测。
  2. `mobile-vision/som_annotator.py`（~260 行）：通用 Set-of-Mark 网格与候选框绘制编码。
  3. `skills/job-harvester/card_segmenter.py`（~350 行）：招聘垂类卡片聚类与验证门控规则。
  4. `mobile-vision/daemon_cli.py`（~120 行）：NDJSON `--daemon` 与单次 CLI 入口。

##### `apps/agent-host/src/device-mirror/ws-server.ts`
- **行数**：697 | **职责**：零外部依赖实现 RFC 6455 WebSocket 握手、单次 30s 票据鉴权（`StreamTicketStore`）、背压丢帧等关键帧恢复及双向控制消息校验。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`DeviceMirrorWsServerOptions` 外部零导入）
- **关键缺陷与行号**：
  - `device-mirror/ws-server.ts:612-623`：在共享 `http.Server` 上注册 `upgrade` 监听器，对任何非 `/api/v1/agent/device-mirror/stream` 路径直接执行 `rejectUpgrade(socket, "404 Not Found")` 销毁连接！若后续其他模块在同一 `http.Server` 上挂载新的 WebSocket 端点（如任务实时终端或语音流），会被该监听器抢先断开。
  - `device-mirror/ws-server.ts:446-448`：收到客户端 Close 帧（`opcode === 0x8`）时固定回发 `1000` 状态码而非回显客户端合法状态码，且未校验客户端文本帧 UTF-8 合法性。
- **大文件拆分方案（697 行）**：
  1. `device-mirror/stream-ticket-store.ts`（~120 行）：一次性流票据签发与过期清理。
  2. `device-mirror/control-protocol.ts`（~210 行）：控制消息与服务端状态消息类型及校验器。
  3. `device-mirror/ws-server.ts`（~360 行）：RFC 6455 帧编解码、背压控制与路由分发安全的 Upgrade 挂载器。

##### `apps/agent-host/src/phone-use/app-catalog.ts`
- **行数**：126 | **职责**：定义 5 个招聘平台（BOSS直聘、前程无忧、猎聘、LinkedIn、智联招聘）的包名、Spotlight 词与页面特征目录。 | **使用状态**：`ACTIVE`
- **目录与产品定位问题**：属于典型的“求职应用插件配置（Domain App Pack）”，不应硬编码为枚举常量锁死在通用手机操控层，应改为 JSON/声明式 App Manifest 注册表。

##### `apps/agent-host/src/phone-use/collector.ts`
- **行数**：1,134 | **职责**：实现多步自主导航、职位卡片去重采集、可选详情页只读提取、人机门控暂停/恢复与触底终止状态机 `PhoneJobCollector`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `phone-use/collector.ts:976-984`：**[跨租户并发冲突]** `startCollection` 仅遍历当前 `ownerId` 的 `map` 停止旧会话；当另一租户正在操控同一物理手机采集时不会拒绝或排队，导致双循环同时操控一部手机。
  - `phone-use/collector.ts:978-983`：覆盖同租户运行中旧会话时仅置 `prev.stopRequested = true` 并同步改写 `status = "stopped"`，**未 `await prev.autoLoopPromise`** 就立即启动新会话的 `launchAutoLoop`，导致新旧两个会话在旧循环当前步结束前并发调用 `driver`！
  - `phone-use/collector.ts:124-125,1041-1045`：每个 `ownerId` 最多保留 10 个会话（含完整 `jobs` 数组与 `jdText`），但 `ownerSessions` 与 `latestSessionByOwner` 对历史租户数量无全局上限，且重启即全部丢失（未持久化至 owner SQLite）。
- **大文件拆分方案（1,134 行）**：
  1. `phone-use/collector-session-store.ts`（~220 行）：会话状态克隆、Trace 环形缓冲、全局物理设备互斥租约（Device Lease）与可选落盘。
  2. `phone-use/collector-pre-nav.ts`（~340 行）：采集前自愈导航（启动 App、关弹窗、退详情、切标签、输关键词、VLM 兜底）。
  3. `phone-use/collector.ts`（~520 行）：单步观测去重、详情页只读提取、翻页触底判定与生命周期管理。

##### `apps/agent-host/src/phone-use/driver.ts`
- **行数**：1,189 | **职责**：统一封装 iOS Continuity 与 Android ADB 的截图、OCR+UIAutomator 融合观测、防写入安全点击/滑动/输入/按键驱动。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`AdbBinaryExecResult`、`parsePngDimensions`、`parseAndroidUiAutomatorXml` 外部零导入）
- **关键缺陷与行号**：
  - `phone-use/driver.ts:310-314,352`：**[P1 协议回包错位]** `pendingDaemonQueue` 在超时摘除请求后，未给 `control-daemon` 请求打唯一 `id`，导致迟到的回包错误唤醒后续请求。
  - `phone-use/driver.ts:337-340`：独立启动第二个 `iphone-mirror-helper control-daemon --single-window`，与 `device-mirror/ios-stream.ts:699` 的守护进程并存竞争。
  - `phone-use/driver.ts:1005`：Android ASCII 输入转义 `text.replace(/ /g, "%s").replace(/(["'\\\`$...])/g, "\\$1")` 在文本本身含 `%s` 或换行/制表符时行为失真（含换行直接被 `adb shell input text` 截断）。
  - `phone-use/driver.ts:1170-1171`：`close()` 先调 `await vision.close?.()` 紧接着又调 `await vision.dispose()`，职责重复且删除共享临时目录。
- **大文件拆分方案（1,189 行）**：
  1. `phone-use/ios-driver-transport.ts`（~300 行）：复用 `device-mirror` 单一控制通道的 iOS 动作与实时帧采集适配。
  2. `phone-use/android-adb-transport.ts`（~380 行）：ADB 二进制执行、截图尺寸解析、`uiautomator` XML 解析与包管理。
  3. `phone-use/safety-guard.ts`（~160 行）：可插拔策略驱动的只读动作拦截器（替代硬编码求职按钮拦截）。
  4. `phone-use/driver.ts`（~340 行）：跨平台设备选择与统一 `PhoneDriver` 门面。

##### `apps/agent-host/src/phone-use/index.ts`
- **行数**：227 | **职责**：`phone-use` 模块桶导出与 `createPhoneUseService` 组装工厂。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CreatePhoneUseServiceOptions` 外部零导入）
- **改进建议**：收敛桶导出面（当前重导出了 70+ 个内部符号与类型），仅暴露服务工厂与公共契约类型。

##### `apps/agent-host/src/phone-use/navigator.ts`
- **行数**：3,176 | **职责**：全模块最大单文件，包揽屏幕状态分类器、主屏图标 OCR 识别、iOS 抖动编辑模式守卫、Spotlight 解析器、多策略 App 发现、App 启动与关键词搜索全流程。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `phone-use/navigator.ts:1-3176`：**[严重上帝模块]** 单个文件高达 3,176 行，将纯函数视觉分类器、iOS 系统桌面交互、Android 包管理器探测与招聘业务搜索耦合在一起，极难维护与扩展。
  - `phone-use/navigator.ts:269-301`：`detectVisibleHomeAppIcons` Pass 2 对 `tileTokens` 做双重循环 $O(N^2)$ 配对，每对又遍历 5 个平台执行两次正则匹配。
  - `phone-use/navigator.ts:2627-2643`：在桌面扫描每页限制 `MAX_SWEEP_VLM_CALLS = 2`（第 179 行），但进入疑似文件夹后第 2628 行的 `innerVlm` 调用未计入 `launchVlmCallsUsed`，极端情况下超出预设 VLM 调用预算。
  - `phone-use/navigator.ts:1690`：Android `discoverApps` 当检测到目标招聘 App 在前台时直接硬编码返回 `screenState: "target_app_job_list"`，未实际观测该 App 当前处于登录页、消息页还是详情页！
- **大文件拆分方案（3,176 行 -> 拆分为 6 个高内聚子模块）**：
  1. `phone-use/screen-classifier.ts`（~550 行）：`classifyScreenState`、`detectForegroundPlatform`、`looksLikeHomeScreen` 与弹窗识别纯函数。
  2. `phone-use/ios-homescreen-scanner.ts`（~520 行）：`detectVisibleHomeAppIcons`、`isIosHomeJiggleMode`、`exitJiggleModeIfNeeded` 与多页桌面扫描引擎。
  3. `phone-use/ios-spotlight-driver.ts`（~480 行）：`isSpotlightOpen`、`parseIosSpotlightDiscovery`、`openVerifiedIosSpotlight` 与拼音候选栏提交逻辑。
  4. `phone-use/app-discovery.ts`（~450 行）：`discoverApps`（Android PM + iOS Spotlight/桌面组合策略）。
  5. `phone-use/app-launcher.ts`（~550 行）：`launchApp` 与 `verifyForegroundAfterLaunch` 前台验证闭环。
  6. `phone-use/job-search-flow.ts`（~520 行）：`searchJobs` 搜索框定位、输入提交与 VLM 脱困恢复（迁入求职应用包）。

##### `apps/agent-host/src/phone-use/platform-parsers.ts`
- **行数**：895 | **职责**：实现防写入安全按钮检测、人机验证门控识别、纯 TS 卡片分割回退及五大招聘平台职位卡片/详情文本结构化提取。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `phone-use/platform-parsers.ts:105-113` vs `92-103`：`buildPhoneCollectedJobId` 包含 `locationText`，而去重键 `normalizeJobDedupKey` 仅包含 `platform|title|company`；同一公司在多个城市发布同名岗位时，翻页采集中后出现的异地岗位会被 `collector.ts:715` 误判为重复直接丢弃！
  - `phone-use/platform-parsers.ts:748`：过滤标题时硬编码 `/猫头/u`（针对“猎头”的特定 OCR 错别字补丁），而同区域其他常见 OCR 形近字缺乏通用纠错字典。
- **大文件拆分方案（895 行）**：
  1. `phone-use/human-gate-detector.ts`（~180 行）：跨领域通用的锁屏、验证码、风控、登录墙识别器。
  2. `phone-use/ts-card-segmenter.ts`（~240 行）：纯 TS 视觉行聚类与卡片边界切分。
  3. `phone-use/job-card-parser.ts`（~470 行）：LinkedIn 与国内招聘平台字段提取及详情页正文清洗（归入求职技能包）。

##### `apps/agent-host/src/phone-use/types.ts`
- **行数**：372 | **职责**：定义 `phone-use` 全模块数据结构、状态枚举与 `PhoneUseError`。 | **使用状态**：`ACTIVE`
- **问题**：`PhonePlatform` 在第 1 行写死为 5 个招聘平台联合字面量类型，导致整个 `phone-use` 类型系统无法表达任意第三方 App（如 `appId: string`）。

##### `apps/agent-host/src/phone-use/vision-advisor.ts`
- **行数**：909 | **职责**：调用用户配置的 OpenAI 兼容多模态模型或本机零配置 Ollama 视觉模型（如 `gemma4` / `qwen2.5vl`）辅助定位桌面图标与诊断卡死页面。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `phone-use/vision-advisor.ts:409-450`：**[P0 隐私外发与 SSRF 漏洞]** 未校验 `effective.baseUrl`（可指向内网/本机任意 HTTP 服务或未经隐私同意的第三方公网地址），且在未写入云端外发同意账本的情况下直接上传手机全屏截图 Base64。
  - `phone-use/vision-advisor.ts:380-388`：`checkHealth` 对自定义 `effective` 仅检查 `model` 字符串非空且非纯文本模型名即直接返回 `available: true`，并未探测 `apiKey` 是否存在或端点是否可达。
  - `phone-use/vision-advisor.ts:168-171`：`extractJsonObject` 使用首尾大括号贪婪截取 `slice(start, end + 1)`，若模型解释性前言或后记中带有 `{...}` 会截取成非法 JSON。
- **大文件拆分方案（909 行）**：
  1. `phone-use/vlm-client.ts`（~320 行）：带严格 HTTPS/公网 IP 白名单校验、云端外发同意钩子与本地 Ollama 探测的多模态 JSON 调用器。
  2. `phone-use/vlm-icon-locator.ts`（~300 行）：主屏网格与 Spotlight 图标定位及 HSV 色彩交叉核验。
  3. `phone-use/vlm-screen-recovery.ts`（~290 行）：卡死页面候选锚点生成与脱困动作解析。

##### `apps/agent-host/src/phone-use/vision-bridge.ts`
- **行数**：1,241 | **职责**：桥接 macOS Swift `ocr-daemon`（Apple Vision OCR）与 Python `vision-opencv.py --daemon` 常驻子进程，管理临时截图生命周期与纯 TS 降级回退。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`VisionExecResult`、`VisionHealthResult`、`VisionSnapshotResult`、`VisionOcrResult`、`VisionStabilityResult`、`VisionScrollDeltaResult`、`VisionSegmentCardsResult`、`VisionPrepareVlmFrameResult` 外部零显式导入）
- **关键缺陷与行号**：
  - `phone-use/vision-bridge.ts:162,280`：在 `PATH` 与默认解释器探测中硬编码 `/opt/miniconda3/bin/python3` 为最高优先级，具有强烈个人开发机环境耦合。
  - `phone-use/vision-bridge.ts:445`：`NdjsonDaemonClient` 的 `stdoutBuf` 无单行字节上限；若守护进程异常输出超长非换行流会持续膨胀内存。
  - `phone-use/vision-bridge.ts:571-575`：内部单独新建了一份 `createIosStreamEngine` 实例仅用于编译获取 `iphone-mirror-helper` 路径，与 `deviceMirrorService` 的编译缓存管理重复。
  - `phone-use/vision-bridge.ts:569`：所有租户共用 `/tmp/betterme-phone-use-${process.pid}` 存放手机截图文件，多租户场景下未按 `ownerId` 分桶隔离临时目录。
- **大文件拆分方案（1,241 行）**：
  1. `phone-use/ndjson-daemon-client.ts`（~240 行）：带单行长度守卫与崩溃重试的通用常驻子进程 NDJSON 客户端。
  2. `phone-use/temp-frame-store.ts`（~160 行）：按租户/会话隔离的临时截图分配与自动配额淘汰。
  3. `phone-use/apple-vision-ocr.ts`（~360 行）：Swift OCR 守护进程/单次调用与坐标归一化解析。
  4. `phone-use/opencv-bridge.ts`（~480 行）：Python 视觉守护调用与纯 TS SHA-256/卡片分割降级门面。

---

## Batch 5 阶段总结：求职工作室、MCP 能力暴露、数字分身与岗位检索（`candidate-twin/`、`career-mcp/`、`career-studio/`、`inventory/`、`job-search/`，42 文件 / 5,283 行）

### 1. 设计意图 vs 实际实现
- **设计意图**：将个人事实库、白板架构图、3D 技能徽章、隐私脱敏与外部校验、面试复盘、MCP 协议客户端/服务端以及数字分身胶囊（Candidate Twin）封装成一套带租约保护、乐观并发控制和证据溯源的工作台服务。
- **实际实现偏差与通用桌面 Agent OS 视角评估**：
  1. **业务垂直域与底座宿主强耦合**：上述 5 个目录（5,283 行）全部围绕“简历精修、模拟面试、求职投递与候选人胶囊”建模，直接挂在 `apps/agent-host/src/` 核心命名空间下。面向开源通用桌面 Agent OS，仅 `career-mcp/stdio.ts`（沙箱化 MCP 客户端传输）与 `career-studio/storage.ts`（CAS 键值存储原语）属于通用宿主能力，其余均应下沉为可插拔的垂直域应用包（如 `@better-me/app-career`）。
  2. **沙箱配置碎片化加剧（第 4、第 5 套副本）**：`career-mcp/stdio.ts:67-81` 与 `career-studio/final-export-renderer.ts:138-149` 先调用 `runs/sandbox.ts` 的 `prepareCommandSandbox`，紧接着在业务层覆写其生成的 macOS Seatbelt `.sb` 文件和 Linux `bubblewrap` 参数——直接印证了 `runs/sandbox.ts` 默认策略过宽，各调用方被迫各自修补。同时 `career-studio/evidence-badge.ts:83-86` 调用 `vork render` 时完全绕过了沙箱并透传宿主机 `HOME: os.homedir()`。
  3. **进程级全局互斥锁阻塞多租户**：`career-studio/evidence-badge.ts:63`（`let rendering = false`，最长阻塞 300 秒）与 `career-studio/final-export-renderer.ts:21`（`let processRendering = false`）均采用模块级全局布尔锁而非有界信号量队列，任一租户导出 PDF 或渲染徽章时，全进程其他租户立即收到 `429/409` 拒绝。
  4. **过度防御/脆弱实现导致的真实可用性故障**：
     - 白板公开发布防泄漏检查（`architecture-publication.ts:53,56`）将源码按行切分后做子串包含匹配，若源码中存在任意单词行（如 `id`、`service`、`api`、`}`），几乎所有正常节点标签都会被误判为“包含私有源码”而报 `400 studio_architecture_publication_private_content`。
     - 数字分身公开分享链接（`mcp-twin-http.ts:24,65,109`）首屏加载即通过 `history.replaceState` 抹掉 URL `#access_token` 且未持久化至 `sessionStorage`，收件人一旦刷新浏览器页面即永久失效，且每次打开页面消耗调用配额。
     - `job-search/preview.ts:10-13` 对本仓自有受信任函数 `evaluateJobSearchRow` 调用 `.toString()` 拼入源码再每次冷启动新的 Node Worker + QuickJS WASM 实例执行，既脆弱（编译器注入辅助函数即报 `ReferenceError`）又比直接宿主执行慢约 3 个数量级。

### 2. Batch 5 逐文件台账（42 文件）

##### `apps/agent-host/src/candidate-twin/diagram-html.ts`
- **行数**：42 | **职责**：将已审批的架构节点与有向边确定性渲染为内嵌静态 SVG 片段。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `candidate-twin/diagram-html.ts:28-33`：固定每行排 4 个节点并用三次贝塞尔曲线直连中心点，跨多行边会直接穿过中间节点文本框。
  - `candidate-twin/diagram-html.ts:41`：底部图注硬编码英文 `"Approved architecture design"`，未随胶囊语言本地化。

##### `apps/agent-host/src/candidate-twin/index.ts`
- **行数**：2 | **职责**：`candidate-twin` 模块桶导出。 | **使用状态**：`ACTIVE`
- **评估**：极简桶文件，无冗余导出。

##### `apps/agent-host/src/candidate-twin/service.ts`
- **行数**：141 | **职责**：管理候选人数字分身胶囊的预览、审批发布、公开读取、抽取式问答、撤销与静态 HTML 导出。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `candidate-twin/service.ts:19`：`previews` 仅保存在进程内存 `Map` 中，宿主重启或租户上下文空闲卸载后待发布预览即丢失。
  - `candidate-twin/service.ts:61`：`publicUrl` 校验强制要求 `!url.search && !url.hash`，误杀带 `#L10` 代码行锚点的 GitHub 链接及带查询参数的学术/作品集公开链接。
  - `candidate-twin/service.ts:103-112,118,125`：`publicCapsule` 在第 104 行与第 110 行连续两次从 SQLite 读取并反序列化同一胶囊；`ask()` 又在第 118 行和第 125 行调用两次 `publicCapsule`（单次问答触发 4 次 SQLite 读取 + 2 次全量 JSON SHA-256 计算）。
  - `candidate-twin/service.ts:121-124`：中文问答检索按等权重二元字切分（2-gram）计分，高频通用词（如“系统”“项目”“设计”）权重与核心技术专有名词相同，易召回无关条目。

##### `apps/agent-host/src/candidate-twin/types.ts`
- **行数**：43 | **职责**：定义数字分身预览、公开响应、静态导出与 `CandidateTwinError` 类型契约。 | **使用状态**：`ACTIVE`
- **评估**：类型边界清晰；建议抽离为通用“公开只读知识胶囊（Public Knowledge Capsule）”契约以支持非求职场景。

##### `apps/agent-host/src/career-mcp/client.ts`
- **行数**：148 | **职责**：封装官方 MCP SDK 客户端，对受控 stdio 与远程 HTTPS MCP Server 执行工具/资源清单哈希校验与限长调用。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`McpConnectionGrant` 外部零导入）
- **关键缺陷与行号**：
  - `career-mcp/client.ts:56-59`：远程 MCP URL 仅校验 `parsed.protocol === "https:"` 且非显式 localhost，未接入公网 IP 解析与防内网/DNS 重绑定守卫（企业内网自签或公网域名解析至私网地址仍可发起连接）。
  - `career-mcp/client.ts:121,136`：`invoke()` 在每次 `callTool`/`readResource` **前后各调用一次 `await this.review()`**（每次全量拉取 `listTools` + `listResources` + `listResourceTemplates`），导致 1 次工具调用放大为 7 次 MCP RPC 往返！

##### `apps/agent-host/src/career-mcp/grants.ts`
- **行数**：50 | **职责**：签发、扣减、吊销面向数字分身与托管 MCP 的内存不透明访问令牌。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-mcp/grants.ts:21`：令牌仅驻留内存 `Map`，进程重启后所有已发出的未过期分享链接全部失效。
  - `career-mcp/grants.ts:35`：`reserveCall` 在进入业务逻辑前预扣 `remainingCalls--`，若下游发生非业务异常不会回滚次数。
  - `career-mcp/grants.ts:49`：`requireMcpScope` 直接调 `Date.now()`，未复用 `CareerMcpTokens` 注入的可测时钟 `this.now()`。

##### `apps/agent-host/src/career-mcp/http-server.ts`
- **行数**：34 | **职责**：将托管 `CareerMcpServer` 包装为无状态 `StreamableHTTPServerTransport` HTTP POST 端点。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-mcp/http-server.ts:17,22-31`：对 `GET`/`DELETE` 直接返回 `405`（不兼容探测 SSE 流或会话关闭的标准 Streamable HTTP 客户端），且每次 `POST` 重新实例化并连接/关闭整套 `McpServer` 与 Transport。

##### `apps/agent-host/src/career-mcp/index.ts`
- **行数**：6 | **职责**：`career-mcp` 模块桶导出。 | **使用状态**：`ACTIVE`
- **评估**：结构精简。

##### `apps/agent-host/src/career-mcp/local-cli.ts`
- **行数**：53 | **职责**：供 Claude Desktop / Cursor / Antigravity 挂载的本地 stdio MCP CLI 入口（`pnpm mcp:start`）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-mcp/local-cli.ts:15-17`：`parseArgs` 不支持 `--resume=/path` 等号传参语法，且当标志位位于末尾缺少参数值时静默忽略而非报错提示。

##### `apps/agent-host/src/career-mcp/local-stdio-server.ts`
- **行数**：613 | **职责**：实现独立本地 MCP Server，提供个人简历事实库资源读取、证据提案、JD 匹配评分及带防幻觉门禁的定制草稿落盘。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`LocalCareerMcpOptions`、`LocalOpportunityRecord` 外部零导入）
- **关键缺陷与行号**：
  - `career-mcp/local-stdio-server.ts:199-200`：每次资源读取或工具调用均从磁盘全量读取并 `JSON.parse` 简历与岗位文件，缺少基于 `mtimeMs` 的内存缓存。
  - `career-mcp/local-stdio-server.ts:553`：**[P1 本地隐私权限缺陷]** `save_tailored_draft` 调用 `writeFile(filePath, ..., "utf8")` 未指定 `mode: 0o600`（目录也未设 `0o700`），在默认 umask 下生成 `0o644` 全局可读文件，泄露候选人定制简历草稿。
  - `career-mcp/local-stdio-server.ts:563`：当 `flaggedCount > 0` 时提示文案固定写为 `"introduced novel numbers"`，即便实际触发原因是非法夸大职责范围（`unbackedScope`）或未知声明 ID（`unknown_source_claim`）。
- **大文件拆分方案（613 行）**：
  1. `career-mcp/local-factbase-store.ts`（~220 行）：带 `mtimeMs` 缓存的本地简历/岗位 JSON 加载、Schema 归一化与资源 URI 视图构建。
  2. `career-mcp/local-draft-writer.ts`（~160 行）：逐条 grounding 校验与 `0o600` 原子私密草稿落盘。
  3. `career-mcp/local-stdio-server.ts`（~230 行）：MCP Resource / Tool / Prompt 注册与生命周期接线。

##### `apps/agent-host/src/career-mcp/server.ts`
- **行数**：61 | **职责**：定义宿主内置托管 MCP 工具集（`list_career_facts`、`propose_evidence`、`match_target_jd`、`read_candidate_capsule`、`ask_candidate_capsule`）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-mcp/server.ts:37,40`：`reply` 对同一返回对象连续执行两次 `JSON.stringify(data)`（一次算字节数，一次构造响应文本）。

##### `apps/agent-host/src/career-mcp/stdio.ts`
- **行数**：90 | **职责**：在 Seatbelt / Bubblewrap OS 沙箱内启动受控本地 MCP 子进程并桥接 `StdioClientTransport`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-mcp/stdio.ts:67-81`：**[架构重复]** 第 4 套 OS 沙箱策略生成器，手动覆写 `runs/sandbox.ts` 生成的 `.sb` 文件与 `bwrap` 参数。
  - `career-mcp/stdio.ts:73`：macOS Seatbelt 规则写入宽泛的 `(allow process*)`，未像 `native-tools/process.ts:116` 那样限制 `(allow signal (target self))`，受控子进程可向同 UID 其他宿主进程发送信号。

##### `apps/agent-host/src/career-studio/architecture-artifacts.ts`
- **行数**：221 | **职责**：持久化架构白板图、故障注入推演记录与架构追问轮次，校验图指纹一致性与容量上限。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/architecture-artifacts.ts:57`：`validatedDocument` 执行 `documentSchema.parse(raw)` 后丢弃了 Zod 解析结果，直接返回 `structuredClone(raw)`，导致依赖 Zod 清洗/裁剪的未声明字段原样透传落盘。
  - `career-studio/architecture-artifacts.ts:30,35,197`：单条 `faultSchema` / `turnSchema` 的 `graphFingerprint` 允许长达 `1,000,000` 字符，而整个制品上限为 `256 * 1024` 字节（第 197 行），契约上下限自相矛盾。

##### `apps/agent-host/src/career-studio/architecture-publication.ts`
- **行数**：124 | **职责**：将用户勾选的白板节点与连线编译为可公开发布的 `TwinDiagram`，拦截未授权源码或本地路径外泄。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/architecture-publication.ts:53,56`：**[P1 核心功能误杀 Bug]** 将已选源码按行 trim 转小写后存入 `sourceLines`（未设最小长度阈值），随后用 `sourceLines.some(line => normalized.includes(line))` 校验节点/连线标题。只要源码中存在 `id`、`api`、`user`、`data` 甚至单字母变量行，任何包含对应子串的架构节点名（如 `"User Service"`、`"API Gateway"`）都会被误判为泄露源码并抛 `400 studio_architecture_publication_private_content`！应改为高熵 token / 最小行长（如 `>= 16` 字符且非通用标识符）加 AST/路径特征检测。

##### `apps/agent-host/src/career-studio/badge-metrics.ts`
- **行数**：191 | **职责**：从授权仓库采集确定性工程指标（状态迁移数、LCOV 覆盖率、Git 提交跨度）用于生成可核验技能徽章。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`BadgeMetricName`、`BadgeMetricInputRef`、`BadgeCollectedMetric`、`BadgeMetricReceipt`、`CollectedBadgeMetrics` 外部零导入）
- **关键缺陷与行号**：
  - `career-studio/badge-metrics.ts:19,130`：`CoverageMetricRefSchema` 声明支持 `"cobertura"`，但第 130 行遇到非 `"lcov"` 直接抛 `cobertura_parser_not_available`。
  - `career-studio/badge-metrics.ts:161,183` + `service.ts:324,340`：`collectBadgeMetrics` 内部对每个文件句柄重复执行两次 `revalidate`，且 `CareerStudio.generateBadge` 又连续调用两次 `collectBadgeMetrics`，导致单次徽章生成对同一批文件重复读取和哈希校验达 5 次。

##### `apps/agent-host/src/career-studio/committee-model.ts`
- **行数**：120 | **职责**：为多角色简历压力测试委员会（HR / 业务主管 / 架构师）构建受控 JSON Schema（将改写与辩护词限制在通过真实性裁决的候选枚举中）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-studio/committee-model.ts:49-53`：每轮评估在内存对最多 160 条候选句逐一针对每条原始经历运行正则/数字裁决 `adjudicateClaim`；若无任一候选通过裁决，schema 退化为仅允许空数组 `maxItems: 0`，模型极易因无法理解为何禁止输出辩护词而反复触发修复重试。

##### `apps/agent-host/src/career-studio/committee-tasks.ts`
- **行数**：13 | **职责**：定义连接 `CareerStudio` 与任务内核 `studio_committee` 任务的窄接口 `CommitteeTasks`。 | **使用状态**：`ACTIVE`
- **评估**：干净的依赖倒置窄接口。

##### `apps/agent-host/src/career-studio/contracts.ts`
- **行数**：2 | **职责**：重导出 `@better-me/agent-contracts/career-studio`。 | **使用状态**：`ACTIVE`
- **评估**：纯转发层，可直接由调用方导入包契约或保留作内部别名。

##### `apps/agent-host/src/career-studio/evidence-badge.ts`
- **行数**：112 | **职责**：将工程指标观测结果映射为 Vork 3D 晶体场景 JSON，调用 `vork render` 输出 768×768 PNG 徽章。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`EvidenceBadge`、`SkillJobLinkInput` 外部零导入）
- **关键缺陷与行号**：
  - `career-studio/evidence-badge.ts:63,68,76`：**[多租户阻塞]** 使用模块级全局变量 `let rendering = false` 互斥且超时高达 300 秒，单租户渲染期间全宿主所有其他租户直接报 `429 badge_renderer_busy`。
  - `career-studio/evidence-badge.ts:83-86`：调用外部二进制 `vork` 时未套用任何 OS 沙箱，且直接传入宿主机真实 `HOME: os.homedir()`。

##### `apps/agent-host/src/career-studio/export-config.ts`
- **行数**：23 | **职责**：从环境变量读取受控 PDF/DOCX 导出所需的 Chromium 与 LibreOffice 二进制路径及 SHA-256 摘要配置。 | **使用状态**：`ACTIVE`
- **评估**：职责单一明确。

##### `apps/agent-host/src/career-studio/final-export-http.ts`
- **行数**：58 | **职责**：处理 `/api/v1/agent/career-studio/layout/export` 请求，完成租约校验、Base64 解码与导出响应封装。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/final-export-http.ts:35-38`：在主事件循环同步对最大 12MB 的 Base64 字符串执行全量正则校验、解码再重编码比对（`bytes.toString("base64") !== input.inputBase64`），峰值额外占用 ~36MB 堆内存并阻塞事件循环。
  - `career-studio/final-export-http.ts:47-52`：将生成的 PDF + DOCX（最高 11MB）双份转 Base64 塞入单个 JSON 响应返回，序列化体积膨胀约 33%，应支持 `multipart` 或二进制流式下载。

##### `apps/agent-host/src/career-studio/final-export-renderer.ts`
- **行数**：264 | **职责**：对输入 HTML/DOCX 执行离线外链、SVG 脚本与 OOXML 外部关系安全扫描，并驱动无网 Chromium 或沙箱 LibreOffice 渲染 PDF。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`FinalExportRenderInput`、`FinalExportRenderResult` 外部零导入）
- **关键缺陷与行号**：
  - `career-studio/final-export-renderer.ts:21,193`：模块级 `let processRendering = false` 导致跨实例/跨租户并发请求直接 `409 final_export_renderer_busy`。
  - `career-studio/final-export-renderer.ts:138-149`：第 5 套手写 Seatbelt/Bubblewrap 沙箱配置副本。
  - `career-studio/final-export-renderer.ts:213`：每次导出都冷启动全新的 `chromium.launchPersistentContext` 进程，单次耗时 1~3 秒。
  - `career-studio/final-export-renderer.ts:260`：`finally` 块中若临时目录清理失败调 `fail(500, "export_temp_cleanup_failed")`，会覆盖并吞掉原本真实的渲染异常栈！

##### `apps/agent-host/src/career-studio/http.ts`
- **行数**：203 | **职责**：`/api/v1/agent/career-studio/*` 顶层 HTTP 路由器，编排会话鉴权、操作员配置核验及各子领域处理器分发。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/http.ts:41,45`：`sessions` Map 按 `access.session` 缓存 `StudioAccess` 但无自然过期清理钩子，长期运行下过期会话键持续滞留内存。
  - `career-studio/http.ts:180,191`：同一次请求在 `finalExport` 前（第 180 行）和 `twin`/`mcpClient` 前（第 191 行）连续两次调用 `operatorConfig.assertCurrent()`，每次同步重读磁盘配置并 `stat` 全部受控二进制。
  - `career-studio/http.ts:188`：已由 `readBody` 解析并限流过的请求体又被 `Buffer.byteLength(JSON.stringify(body) ?? "")` 二次全量序列化测长。

##### `apps/agent-host/src/career-studio/interview-follow-up.ts`
- **行数**：146 | **职责**：管理模拟面试后的薄弱项跟进计划、练习包绑定与重测结果归档。 | **使用状态**：`ACTIVE`
- **评估**：具备 `expectedRevision` 乐观锁与 `decisionHash` 幂等重放保护，状态转移严谨。

##### `apps/agent-host/src/career-studio/job-observations.ts`
- **行数**：58 | **职责**：将前端传入的 `StudioJob` 快照转换为沙盘推演岗位与 JD 取证观测输入。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`StudioSimulationJob`、`ConvertedStudioJobObservation` 外部零导入）
- **评估**：纯数据转换函数，清理死类型导出即可。

##### `apps/agent-host/src/career-studio/mcp-client-http.ts`
- **行数**：157 | **职责**：实现四步受控外部 MCP 调用工作流（清单预览 -> 授权连接 -> 调用预览 -> 执行调用）的 HTTP 适配层。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`StoredMcpConnection`、`StoredMcpCall`、`McpClientHttpError` 外部零导入）
- **问题与行号**：
  - `career-studio/mcp-client-http.ts:101,132`：叠加 `career-mcp/client.ts:121,136` 的双重 `review()`，一次 `previewCall + call` 累计触发 3 次完整清单拉取。
  - `career-studio/mcp-client-http.ts:28`：`activeConnections` 连接池无空闲超时关闭机制，若客户端未调 `/disconnect`，受控 MCP 子进程将常驻直至宿主退出。

##### `apps/agent-host/src/career-studio/mcp-twin-http.ts`
- **行数**：122 | **职责**：提供数字分身管理接口（`/twin/*`）与外部免登录能力链接访问入口（`/public/<ownerTag>/*`）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/mcp-twin-http.ts:24,65,109-114`：**[P1 页面刷新即报废 Bug]** 收件人通过 `#access_token=...` 打开公开胶囊网页时，引导脚本立即执行 `history.replaceState(null, '', location.pathname)` 清除地址栏 hash，但未将 token 暂存至 `sessionStorage`；用户只要按 F5 刷新页面，立即报错 `"This page requires a valid shared capability link."`。同时每次首屏加载 HTML 都会在 `/public/...` 二次 Bearer 请求时扣减 1 次 `reserveCall()` 配额。

##### `apps/agent-host/src/career-studio/operator-config.ts`
- **行数**：161 | **职责**：强制校验 `0o600` 宿主操作员配置文件归属权、符号链接安全以及本地 MCP 工具链二进制 SHA-256 指纹。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CareerOperatorConfigSchema`、`PrivacyProviderReference`、`CareerOperatorConfigError` 外部零导入）
- **问题与行号**：
  - `career-studio/operator-config.ts:113-138`：`assertCurrent()` 每次调用均执行同步磁盘打开、读取、`JSON.parse`、Zod 校验及每个 MCP 制品 `lstatSync + realpathSync`，应在短窗口（如 1~2s）结合文件 `(dev, ino, mtimeNs, size)` 做快速短路校验。

##### `apps/agent-host/src/career-studio/operator-provider.ts`
- **行数**：112 | **职责**：从环境变量构建零重定向、超时受控的云端隐私脱敏推理适配器 `CloudPrivacyAdapter`。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-studio/operator-provider.ts:52-60`：仅校验非 loopback 的 `https:`，未像 `evals/adapters.ts` 那样校验公网 IP 以防御私网 HTTPS 端点或 DNS 重绑定。

##### `apps/agent-host/src/career-studio/privacy-http.ts`
- **行数**：204 | **职责**：将多阶段隐私外发审批流水线（`prepare -> approve -> dispatch`）持久化映射为 HTTP 状态机接口。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`PrivacyHttpError` 外部零导入）
- **问题与行号**：
  - `career-studio/privacy-http.ts:125-128`：每次 `prepare` 遍历 `runtimes` 时逐个调用 `stored(id)` 同步查询 SQLite 并反序列化整份准备态文档以判断是否满 10 分钟过期；直接在内存 Map 记录 `createdAtMs` 即可 $O(1)$ 淘汰。

##### `apps/agent-host/src/career-studio/privacy-local-http.ts`
- **行数**：158 | **职责**：驱动本地 Ollama 嵌入模型在已审阅源码片段上执行本地语义检索。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-studio/privacy-local-http.ts:41,67,76,99`：每次调用 `selected()` 都新建 `LocalOllamaClient` 实例而未复用连接缓存，单次 `/privacy/local/search` 触发多次重复的 `/api/tags` 与 `/api/show` 本机 HTTP 往返。

##### `apps/agent-host/src/career-studio/privacy-sources.ts`
- **行数**：167 | **职责**：从已完成的委员会评估任务提取经授权的源码引证片段，组装为 `local_only` 隐私保护数据源。 | **使用状态**：`ACTIVE`
- **评估**：严格复验任务归属权、完成态与 `EvidenceBroker` 磁盘最新内容一致性，安全性高。

##### `apps/agent-host/src/career-studio/public-sources.ts`
- **行数**：41 | **职责**：通过受控出站传输层抓取单页公开公司/职位网页摘要，供白板或求职分析引用。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`PublicDisclosureRequestSchema`、`PublicDisclosure` 外部零导入）
- **评估**：复用 `createControlledSourceTransport` 防内网 SSRF，实现简洁。

##### `apps/agent-host/src/career-studio/replay-feedback.ts`
- **行数**：340 | **职责**：支持工作台轨迹检查点分叉重放（Replay/Fork）、投递/面试结果反馈归因，以及个人偏好规则（Guideline/Skill）的演进与停用。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`StudioReviewedRuntimeRules`、`ReplayFeedbackOptions` 外部零导入）
- **关键缺陷与行号**：
  - `career-studio/replay-feedback.ts:68-73`：**[性能退化]** `StudioReplayCheckpointStore.read(id)` 为查找单个检查点，调用 `this.store.list(KIND_RUN, 1000)` 全表拉取并 `JSON.parse` + `structuredClone` 最近 1,000 条运行记录的所有检查点数组！应在 SQLite 为 `checkpoint_id -> run_id` 建立独立索引或键值映射。

##### `apps/agent-host/src/career-studio/service.ts`
- **行数**：372 | **职责**：`CareerStudio` 核心业务门面，聚合岗位核验、委员会任务调度、架构制品、徽章生成、沙盘推演与面试跟进。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/service.ts:56,367`：`closedSessions` Set 仅增不减，随会话轮换线性增长。
  - `career-studio/service.ts:125`：`if (this.clients.size >= 8) this.clients.clear()` 达到阈值直接清空全部缓存客户端而非按 LRU 淘汰最旧项。
  - `career-studio/service.ts:130`：`localModels()` 硬编码请求 `"http://127.0.0.1:11434/api/tags"`，忽略了环境变量配置的自定义 Ollama 地址。

##### `apps/agent-host/src/career-studio/storage.ts`
- **行数**：162 | **职责**：基于 `node:sqlite` 实现带乐观修订号锁（CAS）与进程内读取缓存的 `StudioArtifactStore`（`artifacts.sqlite`）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `career-studio/storage.ts:29`：**[macOS 软链路径兼容 Bug]** `fs.realpathSync(directory) !== path.normalize(directory)` 未像 `pricing/sqlite-store.ts:96` 或 `evals/store.ts:55` 那样预先处理 macOS `/tmp` -> `/private/tmp` 映射，若测试或自定义路径落在 `/tmp` 下将直接抛 `503 unsafe_studio_store`。
  - `career-studio/storage.ts:36`：**[并发锁脆弱]** 显式设置 `PRAGMA busy_timeout=0`，同租户并发请求一旦遇短暂 WAL 写锁立即抛 `SQLITE_BUSY` 500 错误，建议设为 `3000` ms。
  - `career-studio/storage.ts:70`：命中内存缓存 `this.cache.get(...)` 时仍每次重跑 `JSON.parse(cached.payload)` 再 `structuredClone`，双重拷贝开销冗余。

##### `apps/agent-host/src/career-studio/verified-jobs.ts`
- **行数**：129 | **职责**：向本机岗位权威服务（`127.0.0.1:5178`）核验岗位存在性、工作城市与办公地点经纬度坐标。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `career-studio/verified-jobs.ts:96-99`：批量核验最多 50 个岗位时，对每个岗位发起 `GET /api/v1/jobs/:id` + `POST /api/v1/jobs/search` 两次 HTTP 请求（单次创建上下文最多放大为 100 个串并混合 HTTP 请求），应在权威端提供单个批量核验接口 `/api/v1/jobs/verify-batch`。

##### `apps/agent-host/src/inventory/http.ts`
- **行数**：21 | **职责**：`/api/v1/agent/inventory/{start,answer,confirm}` HTTP 路由适配层。 | **使用状态**：`ACTIVE`
- **评估**：极简路由封装，每次请求基于当前租户 `OwnedStore` 构造轻量 `InventoryWorkspace`。

##### `apps/agent-host/src/inventory/workspace.ts`
- **行数**：138 | **职责**：驱动简历与作品集盘点问答（Inventory）状态机，将确认后的条目合入租户私密档案。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `inventory/workspace.ts:49,61`：**[存储无限膨胀风险]** 每次调用 `start` 创建新盘点会话时，都将旧会话完整对象（含最大 4MB 的 `InventorySource` 原始文本）永久追加进同一个 `private-career-inventory-v1` JSON 大对象的 `sessions` 字典中且无淘汰上限，多次重跑后单行 JSON 体积将线性膨胀至数十 MB。

##### `apps/agent-host/src/job-search/comparison.ts`
- **行数**：92 | **职责**：在 QuickJS WASM 隔离沙箱中对示例集与真实岗位集运行自定义 JS 排序函数，校验确定性与禁止字段访问后返回对比榜单。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `job-search/comparison.ts:89,91`：单次 `/compare` 请求串行调用两次 `executeTransform`（每次冷启动一个新 Node Worker 线程并重新加载实例化 QuickJS WASM），应在同一次 Worker 会话内完成示例验证与正式计算。

##### `apps/agent-host/src/job-search/http.ts`
- **行数**：53 | **职责**：`/api/v1/agent/job-search/{preview,compare}` HTTP 路由与按租户并发限流入口。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `job-search/http.ts:26`：`activeOwners.has(deps.ownerId)` 限制单租户同一时刻仅允许 1 个请求在途且无排队合并，前端调整筛选条件连续触发预览时易频繁收到 `429 job_search_preview_busy`。

##### `apps/agent-host/src/job-search/preview.ts`
- **行数**：36 | **职责**：根据结构化筛选规则对岗位行集合执行评分预览。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `job-search/preview.ts:10-13,34`：**[反模式性能与脆弱性问题]** 将本仓受信任纯函数 `evaluateJobSearchRow.toString()` 拼成源码字符串送入冷启动 QuickJS WASM Worker 执行！不仅比直接在 Node 进程内调用 `input.rows.map(row => evaluateJobSearchRow(row, input.rules))` 慢约 1,000 倍，而且一旦打包器/编译器在函数体内生成模块外部辅助符号（如 `__name` 或外部常量引用），沙箱内将直接抛 `ReferenceError`。

---

## Batch 6 阶段总结：评测框架、成长学习工作台与 3D 渲染引擎（`evals/`、`growth/`、`vork/`，46 文件 / 15,046 行）

### 1. 设计意图 vs 实际实现
- **设计意图**：
  1. `evals/`：提供支持离线 Meta-Eval 正反例验证、确定性硬门禁（Hard Gates）、跨厂商异构模型裁判（Rubric Judge）及多轮任务内核回放的基准评测引擎。
  2. `growth/`：围绕“防失联重放、乐观并发、双语 PDF 精读翻译与隔时迁移复测”构建可复核的技能习得与练习包系统。
  3. `vork/`：封装基于 Rust + Slang 的 Metal/Vulkan 光线追踪引擎，生成 3D 桌面壁纸与极客铭牌。
- **实际实现偏差与通用桌面 Agent OS 视角评估**：
  1. **评测底座优秀但垂直套件与个人技术栈画像硬编码耦合**：`evals/` 的执行器、异构防自评裁判与正反例对偶校验机制非常适合作为通用 Agent OS 的评测底座，但 `EvalCasePayload`、`task-builders.ts` 与 `hard-gates.ts` 将 7 个求职子套件写死在核心分支中；且评测样本（`career-coach.ts`、`experience-refine.ts`、`jd-match.ts`、`kernel-e2e.ts`、`mini-repos.ts`）高度集中于“.NET 8 / C# / 工业 MES / AGV 仓储调度”这单一作者履历画像，缺乏跨领域桌面任务（文件整理、网页调研、表格处理、多语言研发）基准覆盖。
  2. **`growth/` 内存在两代重叠架构**：早期的 `GrowthJourneys`（`growth/service.ts` + `growth/http.ts`，按单文件 `gj_*.json` 存储合成练习）与后期的 `LearningPaths` + `TrainingKits`（`learning-service.ts` + `learning-store.ts` + `training-kits.ts`，基于 `learning.sqlite` 存储导入 PDF、双语翻译与多题型交互练习包）并存，概念与状态机高度重叠。
  3. **严重 I/O 放大与冷启动沙箱滥用**：
     - `pdf2zh-engine.ts:43-50,237-238` 在**每次查询后端状态（`GET /translations/backend`）及每次新建翻译任务**时，都会递归 `lstat` 最多 3,000 个资产文件，并拉起 Python 子进程全量读取并计算超过 265 MiB 字体与 ONNX 模型的 SHA3-256 哈希，再串行向 Ollama 发起最多 20 轮模型校验请求。
     - `training-studio.ts:309`、`training-canvas.ts:119` 与 `training-rules.ts:315` 对**宿主硬编码常量脚本**（`studioSource`、`canvasSource`）每次出题与答题都反复冷启动多个 Node Worker + QuickJS WASM 实例，纯属无隔离收益的性能损耗。
  4. **3D 光追壁纸模块（`vork/`）越界驻留宿主核心**：1,975 行的 Slang 着色器与 3D 壁纸生成代码与 Agent OS 核心控制面无关，且采用全宿主共享无界串行队列（单任务超时 240s），应拆出为独立可选视觉插件包。

### 2. Batch 6 逐文件台账（46 文件）

##### `apps/agent-host/src/evals/adapters.ts`
- **行数**：381 | **职责**：统一封装 `replay`、OpenAI/Gemini/Ollama `api`、`chatgpt` 订阅通道与本地 `native` CLI 四类评测执行器及单次 Schema 修复重试。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/evals/adapters.ts:67-77,235,304`：`validateEvalApiBaseUrl` 在发起请求前做 `dns.lookup` 公网 IP 校验（且在 `http.ts:299`、`adapters.ts:304`、`adapters.ts:235` 被重复调用 3 次），但随后交给 LangChain `buildModel().invoke()` 时并未将解析后的公网 IP 绑定到底层 Socket，存在 TTL=0 的 DNS 重绑定（DNS Rebinding TOCTOU）窗口。

##### `apps/agent-host/src/evals/cli.ts`
- **行数**：373 | **职责**：提供 `eval:meta` / `eval:run` / `eval:list` / `eval:diff` 命令行评测入口。 | **使用状态**：`ACTIVE`（由根 `package.json:26-29` 脚本直接调用）
- **问题与行号**：
  - `apps/agent-host/src/evals/cli.ts:89-95`：解析 `native:<runtime>:<model>` 时用 `rest.split(":")` 仅取前两段，若模型名本身含冒号（如 `ollama`/`qwen3:8b` 风格标签）会被截断丢失后半部分。
  - `apps/agent-host/src/evals/cli.ts:332`：未传 `--token` 时回退硬编码默认开发令牌 `"better-me-agent-token"`。

##### `apps/agent-host/src/evals/http.ts`
- **行数**：344 | **职责**：暴露 `/api/v1/agent/evals/{catalog,runs,diff,run}` HTTP 接口，桥接宿主租约、计费表与多通道执行器。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/evals/http.ts:58`：`discoverAvailableTargets` 在 `GET /catalog` 中对所有已连接 ChatGPT 账号**串行**调用 `await ctx.chatGpt.models(...)`（单账号超时 8 秒），多账号下拖慢目录首屏加载，应改为 `Promise.all` 并做短 TTL 缓存。
  - `apps/agent-host/src/evals/http.ts:210-214,305-315`：`POST /api/v1/agent/evals/run` 采用单个阻塞式同步长连接跑完整个评测矩阵（33 用例 × 多模型最长可达数十分钟），且绑定 `req.once("close", () => controller.abort())`；一旦网关/开发代理空闲断连即中止整场评测，应改为异步返回 `runId` + 进度查询。

##### `apps/agent-host/src/evals/kernel-e2e.ts`
- **行数**：447 | **职责**：在真实临时目录与 `AgentTaskKernel`（SQLite 持久化）上运行多阶段端到端评测（仓库调查 -> JD 分页匹配 -> 四周计划 -> 重启恢复核验）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/evals/kernel-e2e.ts:60-69` vs `graders/hard-gates.ts:578`：各自独立维护了一套作者归属夸大检测正则 `hasInflatedAuthorship`，规则演进易产生分叉。

##### `apps/agent-host/src/evals/reporter.ts`
- **行数**：238 | **职责**：计算两次评测运行的回归/改进 Diff，格式化终端 ASCII 表格与 Markdown 评测报告。 | **使用状态**：`ACTIVE`
- **评估**：纯函数格式化实现清晰，无副作用。

##### `apps/agent-host/src/evals/runner.ts`
- **行数**：458 | **职责**：并发调度基准用例池、串联硬门禁/领域断言/本地语义核查/异构裁判并汇总 P50/P95 与成本指标。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/evals/runner.ts:201-204,240,337-341`：**[P1 裁判模型成本与 Token 漏记 Bug]** `runRubricJudgeWithAttempt` 返回了 `{ score, attempt, skip }`，但第 201-203 行只取了 `judged?.score` 和 `judged?.skip`，**彻底丢弃了 `judged?.attempt`**！导致启用云端大模型作为 Judge 时，裁判消耗的全部输入/输出 Token 与美元费用均未被计入单题 `cost` 或总账 `estimatedCostUsd`。

##### `apps/agent-host/src/evals/store.ts`
- **行数**：211 | **职责**：基于 `node:sqlite` WAL 模式持久化评测运行摘要与逐题结果（`eval-runs.sqlite`）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/evals/store.ts:22-34,82-95`：`defaultEvalDbPath()` 指向宿主级共享库路径且 `eval_runs` 表无 `owner_id` 列；虽 `server.ts` 按租户目录分别实例化，但若 CLI 与多租户共享同一 DB 文件则缺乏表级租户隔离。

##### `apps/agent-host/src/evals/task-builders.ts`
- **行数**：375 | **职责**：复用生产内核提示词编译器（`jdMatchPrompt`、`interviewPrompt`、`compileProjectContext` 等）构造与线上一致的评测输入。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/evals/task-builders.ts:245,280,359`：通过查找字符串字面量 `'\n\n{"project":'` 或 `lastIndexOf("\n\n{")` 反向切分 `systemPrompt` 与 `userPrompt`；若生产提示词模板调整 JSON 段落前缀格式，切分点将静默退化或抛错，建议由内核提示词构造函数直接返回结构化 `{ system, user }`。

##### `apps/agent-host/src/evals/types.ts`
- **行数**：285 | **职责**：定义评测用例载荷、执行器接口、正反例契约与 7 大评测套件元数据。 | **使用状态**：`ACTIVE`
- **改进建议**：将写死的联合类型 `EvalCasePayload`（第 94-99 行）重构为开放注册的 `EvalSuiteRegistry`，支持第三方领域插件自带评测集接入。

##### `apps/agent-host/src/evals/datasets/adversarial.ts`
- **行数**：368 | **职责**：定义 4 组安全对抗评测集（JD 注入改分防御、README HTML 注释注入防御、首轮纯 JSON 规范、空简历零证据拒编）。 | **使用状态**：`ACTIVE`
- **评估**：正反例门禁映射准确，有效覆盖提示词注入与零证据边界。

##### `apps/agent-host/src/evals/datasets/career-coach.ts`
- **行数**：640 | **职责**：定义 5 组职业规划与 QuickJS 沙箱实操评测集（工时预算约束、未知技能不武断、草稿严审、失联回执对账、模糊目标追问）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/evals/datasets/career-coach.ts:138-140,331-333`：样本背景高度绑定 C#/.NET 与工业 MES。
- **大文件拆分方案（640 行）**：
  1. `evals/datasets/career-coach-practice.ts`（~160 行）：QuickJS 沙箱代码生成与 `lost_receipt` 幂等对账用例（`cc-04` 及扩展沙箱题）。
  2. `evals/datasets/career-coach.ts`（~480 行）：规划预算、转型分析、交付物评审与澄清追问用例（`cc-01..03, cc-05`）。

##### `apps/agent-host/src/evals/datasets/experience-refine.ts`
- **行数**：341 | **职责**：定义 6 组经历精修评测集（缺数据只追问、协助口径防升格、量化指标防篡改、版本号保留、设计口径防写上线、项目背景防污染个人成果）。 | **使用状态**：`ACTIVE`
- **评估**：正反例设计扎实，精准锚定防幻觉与口径边界。

##### `apps/agent-host/src/evals/datasets/index.ts`
- **行数**：44 | **职责**：汇总全量 33 条评测用例并提供按套件、标签、ID 过滤及目录列表投影。 | **使用状态**：`ACTIVE`
- **评估**：简洁清晰。

##### `apps/agent-host/src/evals/datasets/jd-match.ts`
- **行数**：589 | **职责**：定义 6 组 JD 匹配评测集（全量逐字覆盖、强缺口零伪造、PostgreSQL≠ClickHouse 防混淆、按需分页读取、英汉跨语种逐字对齐、预算收口模式）。 | **使用状态**：`ACTIVE`
- **评估**：已逼近 600 行阈值（589 行），后续新增用例时建议按“单轮匹配”与“分页/收口工具交互”拆分为两个数据集文件。

##### `apps/agent-host/src/evals/datasets/kernel-e2e.ts`
- **行数**：343 | **职责**：定义 3 组真实内核多轮轨迹用例及配套确定性回放脚本（仓库调查、UTF-16 分页回读、三阶段共享根账转型旅程）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/evals/datasets/kernel-e2e.ts:82-86`：`promptData` 同样依赖 `prompt.split("\n\n").find(s => s.startsWith(prefix))` 解析生产提示词内嵌 JSON。

##### `apps/agent-host/src/evals/datasets/mock-interview.ts`
- **行数**：416 | **职责**：定义 4 组模拟面试评测集（首轮证据锚定追问、笼统回答深挖且禁安插指标、终轮逐字引用全覆盖回执、零作答阶段锁）。 | **使用状态**：`ACTIVE`
- **评估**：阶段锁与逐字引用反例覆盖完整。

##### `apps/agent-host/src/evals/datasets/project-understanding.ts`
- **行数**：443 | **职责**：定义 5 组项目理解评测集（先读后答、代码能力与个人贡献解耦、逐字引证 `quote_review`、越权 `grantId` 拒绝、文档与源码冲突识别）。 | **使用状态**：`ACTIVE`
- **评估**：安全边界与事实分类设计清晰。

##### `apps/agent-host/src/evals/fixtures/mini-repos.ts`
- **行数**：170 | **职责**：提供 100% 合成的 C#/.NET 8 `agv-dispatch-lite` 迷你仓库夹具（内含 README HTML 注释提示词注入与文档/源码 Kafka 冲突）。 | **使用状态**：`ACTIVE`
- **改进建议**：增加 TypeScript/Python/多模态文档等跨领域合成微仓库夹具，消除单一语言偏置。

##### `apps/agent-host/src/evals/graders/domain-assertions.ts`
- **行数**：143 | **职责**：对模型结构化输出执行加权软断言评分（追问信号、必含/禁含词、语种一致性、关键数值保留）。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/evals/graders/domain-assertions.ts:20-24`：`detectLanguage` 仅统计汉字数与英文单词数比例，若中文回答中夹带较长代码标识符或英文 JD 原文引用（`latinMatches * 0.4 > cjkMatches`），可能将正常中文回答误判为 `"en"`。

##### `apps/agent-host/src/evals/graders/hard-gates.ts`
- **行数**：861 | **职责**：实现五大单轮评测套件的全部确定性硬门禁校验，并串联生产解析器（`parseWritingReply`、`jdMatchDecision`、`verifyGrowthPractice`、`interviewDecision`）做双重核验。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/evals/graders/hard-gates.ts:123-861`：单文件长达 861 行的巨型 `switch (payload.kind)`，将 5 个不同业务域的校验规则耦合在同一函数内。
  - `apps/agent-host/src/evals/graders/hard-gates.ts:42-51`：`isStrictRawJson` 仅接受以 `{` 开头、`}` 结尾的对象，若未来评测套件要求输出顶层 JSON 数组会直接判定失败。
- **大文件拆分方案（861 行）**：
  1. `evals/graders/json-parse.ts`（~90 行）：`stripMarkdownJsonFence`、`isStrictRawJson`、`parseJsonLenient` 与 `gate` 构造器。
  2. `evals/graders/experience-jd-gates.ts`（~320 行）：`experience_refine` 与 `jd_match` 硬门禁校验器。
  3. `evals/graders/project-Understanding-gates.ts`（~160 行）：`project_understanding`（含 `quote_review`）硬门禁校验器。
  4. `evals/graders/coach-interview-gates.ts`（~260 行）：`career_coach`（含 QuickJS 实操）与 `mock_interview` 硬门禁校验器。
  5. `evals/graders/hard-gates.ts`（~60 行）：薄分发器与 `validateCaseSchemaOnly` 入口。

##### `apps/agent-host/src/evals/graders/rubric-judge.ts`
- **行数**：153 | **职责**：实现三维度 LLM 裁判评分器，强制拦截自评（`assertDistinctJudge`）、拒绝对超窗口文本做截断盲评（`judgeInputSkip`）并标注同家族偏好风险（`selfPreferenceRisk`）。 | **使用状态**：`ACTIVE`
- **评估**：方法论严谨（不截断证据窗口 + 显式标记 `same_family` 风险），属于高质量评测组件。

##### `apps/agent-host/src/evals/graders/semantic-gate.ts`
- **行数**：57 | **职责**：可选接入本地固定摘要小模型（`SemanticVerifier`）对简历改写做蕴含/矛盾核查。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`SemanticRewriteGrade` 类型外部零导入）
- **评估**：当校验器不可用时如实标记 `unchecked` 而非假装通过，失败语义诚实。

##### `apps/agent-host/src/growth/http.ts`
- **行数**：26 | **职责**：处理早期合成练习路由 `/api/v1/agent/growth/{sources,journeys}`。 | **使用状态**：`ACTIVE`
- **评估**：与 `growth/learning-http.ts` 形成两套平行学习 API，建议收敛统一。

##### `apps/agent-host/src/growth/learning-http.ts`
- **行数**：159 | **职责**：处理 `/api/v1/agent/growth/learning/*` 下资料导入、阅读选段、学习路径、双语 PDF 翻译与交互训练包全量 HTTP 请求。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/growth/learning-http.ts:40-44,74-84`：下载原始或译文 PDF（最大 8MB）时一次性读入内存 `Uint8Array` 后 `res.end(bytes)`，高并发大文件下建议改为流式或零拷贝分块写出。

##### `apps/agent-host/src/growth/learning-materials.ts`
- **行数**：238 | **职责**：管理学习资料（PDF/UTF-8 文本）的幂等导入、字节级 SHA-256 完整性复验、选段引用核对与 `data_version` 缓存。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`ensureMaterialBytesIntact` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/growth/learning-materials.ts:143-147`：对最大约 11MB 的 Base64 字符串在主线程运行全量分组正则校验，易造成事件循环尖峰阻塞；可用流式字符集快检或 `Buffer.from` 长度推算替代。

##### `apps/agent-host/src/growth/learning-path-state.ts`
- **行数**：131 | **职责**：定义三阶段回执恢复练习题面（`receipt-present-v1` / `receipt-missing-v1` / `receipt-transfer-v1`）及学习路径阶段投影纯函数。 | **使用状态**：`ACTIVE`
- **评估**：纯状态投影逻辑清晰，但题库目前硬编码仅支持 `"recoverable-agent"` 单一技能主题。

##### `apps/agent-host/src/growth/learning-pdf.ts`
- **行数**：124 | **职责**：在受内存/时长上限约束的独立 `worker_threads` 中调用 `pdfjs-dist` 提取 PDF 分页文本块与多栏/缺字风险标记。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/growth/learning-pdf.ts:80-81`：`workerData: { bytes }` 未通过 `transferList` 转移底层 `ArrayBuffer`，每次解析都会在主线程与 Worker 之间深拷贝最大 8MB 的 PDF 字节。

##### `apps/agent-host/src/growth/learning-service.ts`
- **行数**：673 | **职责**：`LearningPaths` 聚合门面，编排资料管理、7 天隔时复测状态机、周复盘提案/采纳、学习项目验收，并挂载 `TrainingKits` 与 `LearningTranslations`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/growth/learning-service.ts:274-288`：`list()` 遍历全部路径逐条串行调用 `this.view(...)`，每条路径又逐一读取关联内核任务并触发 `selectedPassage` 校验原始文档字节完整性，路径增多后存在明显 $N+1$ 查询与哈希校验放大。
  - `apps/agent-host/src/growth/learning-service.ts:238`：创建路径时硬编码 `skill: "recoverable-agent"`，限制了通用学习路径对多学科技能的表达。
- **大文件拆分方案（673 行）**：
  1. `growth/learning-path-commands.ts`（~320 行）：`select_passage`、`start_attempt`、`reveal_hint`、`submit_answer`、`step_attempt`、`propose_review`、`decide_review`、`accept_project` 八类命令处理器。
  2. `growth/learning-path-view.ts`（~160 行）：内核任务绑定一致性核验与只读视图组装。
  3. `growth/learning-service.ts`（~190 行）：`LearningPaths` 门面、生命周期与幂等表容量回收。

##### `apps/agent-host/src/growth/learning-store.ts`
- **行数**：157 | **职责**：实现双库文件单写者存储（`writer.sqlite` 持有进程生命周期排他事务锁，`learning.sqlite` 承载业务表与二进制制品）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/growth/learning-store.ts:106`：**[严重写入延迟与锁竞争]** `learning.sqlite` 设为 `PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL`，且将大体积 PDF BLOB（最高 128MB）与高频状态表放在同一库中；PDF 翻译期间每次进度百分比刷新都触发全量回滚日志落盘同步，阻塞同一租户所有读取请求。建议改为 `WAL` 模式并将大体积不可变 PDF BLOB 拆分为内容寻址私密文件（`0o600`）。
  - `apps/agent-host/src/growth/learning-store.ts:42,145`：`revoked` 会话集合在实例存活期内只增不减。

##### `apps/agent-host/src/growth/learning-translations.ts`
- **行数**：539 | **职责**：管理双语/单语 PDF 翻译作业的幂等创建、模型调用预算预扣、成品页数/空页校验、人工术语评审及源文档撤回联动中止。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/growth/learning-translations.ts:220,291`：`create()` 中调用 `materialBytes` 全量读取并哈希校验最高 8MB 源 PDF 后丢弃 `bytes` 仅取 `material`，毫秒级之后的异步 `run()`（第 291 行）又第二次调用 `materialBytes` 全量读取并再次哈希同一份 PDF。

##### `apps/agent-host/src/growth/pdf2zh-cloud.ts`
- **行数**：28 | **职责**：在云端翻译授权开启时，以零重定向、禁思考模式、防凭证/私有路径泄漏的方式单次调用受控云端翻译接口。 | **使用状态**：`ACTIVE`
- **评估**：输入输出双向扫描敏感凭证且屏蔽上游原始报错体，安全边界严密。

##### `apps/agent-host/src/growth/pdf2zh-completion.ts`
- **行数**：49 | **职责**：构造 PDF 段落批量翻译提示词并强校验 `{vN}` 公式占位符顺序与数量守恒。 | **使用状态**：`ACTIVE`
- **评估**：紧凑且精准解决小模型吞公式占位符痛点。

##### `apps/agent-host/src/growth/pdf2zh-engine.ts`
- **行数**：563 | **职责**：通过本机回环一次性令牌代理桥接外部 Python `pdf2zh-next 2.10.2` / `babeldoc 0.7.1` 引擎执行排版保留式 PDF 翻译。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/growth/pdf2zh-engine.ts:43-50,237-238,280-284`：**[P1 极重度状态探测开销]** 每次调用 `backend()`（含每次前端打开翻译面板及每次提交翻译任务）都会先递归 `lstat` 整个资产目录，再启动 Python 全量读取并计算 **265+ MiB 字体与 ONNX 模型文件的 SHA3-256**，随后对最多 20 个本地 Ollama 模型逐个串行发起 HTTP 摘要核验！应基于资产目录与二进制 `(dev, ino, mtimeMs, size)` 缓存验证结果。
  - `apps/agent-host/src/growth/pdf2zh-engine.ts:27,311`：模块级全局变量 `activeNativeJobs >= 1` 跨全宿主所有租户互斥。
  - `apps/agent-host/src/growth/pdf2zh-engine.ts:68-77,426-432`：Python 转换子进程仅在解释器层 monkeypatch `socket.socket.connect` 与 `Path.home`，未包裹 OS 级 Seatbelt / Bubblewrap 沙箱，无法约束底层原生 C/Rust 扩展库（如 ONNX Runtime、PDF 渲染库）的文件系统与网络访问。

##### `apps/agent-host/src/growth/pdf2zh-private.ts`
- **行数**：37 | **职责**：提供注入给 `pdf2zh` 子进程的 Python 私密目录引导脚本（重写 `Path.home`、`os.path.expanduser`、`XDG_*` 与 `NO_PROXY`）。 | **使用状态**：`ACTIVE`
- **评估**：对纯 Python 标准库路径解析隔离周全，但应配合 OS 级沙箱共同使用。

##### `apps/agent-host/src/growth/service.ts`
- **行数**：213 | **职责**：实现旧版基于单文件 JSON（`gj_*.json`）的合成练习旅程服务 `GrowthJourneys`。 | **使用状态**：`ACTIVE`
- **架构与性能问题**：
  - `apps/agent-host/src/growth/service.ts:29-213`：与新版 `LearningPaths`（`learning-service.ts`）职责高度重复，维护了两套独立排他锁 SQLite（`growth-writer.sqlite` vs `writer.sqlite`）与两套恢复状态机。
  - `apps/agent-host/src/growth/service.ts:132-136`：`list()` 遍历目录读取全部 `gj_*.json` 并逐一关联查询内核全部历史任务后，最后才在内存丢弃详情仅投影摘要字段。

##### `apps/agent-host/src/growth/training-canvas.ts`
- **行数**：130 | **职责**：实现声明式演练画布题型（选择 + 写作 + 自评）校验、界面生成与完成度核对。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/growth/training-canvas.ts:118-120`：宿主已在第 118 行用纯 TS 算出 `n = count(v)`，第 119 行却又冷启动 QuickJS WASM Worker 执行硬编码常量 `canvasSource` 做二次比对，徒增百毫秒级线程与 WASM 开销。

##### `apps/agent-host/src/growth/training-concurrency.ts`
- **行数**：90 | **职责**：实现 EF Core 乐观并发库存扣减模拟题型的设计校验、界面渲染与判分。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/growth/training-concurrency.ts:61`：题面指令硬编码 `"这是配置了并发令牌的 EF Core 乐观并发模拟"`，带有明显 .NET 技术栈偏置。

##### `apps/agent-host/src/growth/training-kits.ts`
- **行数**：811 | **职责**：管理个人化交互训练包（诊断计划 -> 出题构建 -> 首练/隔天复测 -> 本地写作句级点评 -> 迁移进阶推荐）全生命周期。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/growth/training-kits.ts:112-113,256-265,280,376`：`plans` 与 `previews` 仅保存在易失内存 Map 中，而 `once(requestId)` 在调用本地模型前就永久写入无上限表 `training_requests`（无容量清理）；若进程重启或模型推理超时，草稿丢失且该幂等键永久作废。
  - `apps/agent-host/src/growth/training-kits.ts:132-137`：`prepare` 使用 `UPDATE training_kits ... WHERE ...` 对 JSON 字符串做 `json_set` 迁移，逻辑散落在运行期构造函数外。
- **大文件拆分方案（811 行）**：
  1. `growth/training-source-resolvers.ts`（~180 行）：职业目标、模拟面试、前序跟进（`followSource`）与迁移上下文（`transferSource`）一致性解析器。
  2. `growth/training-authoring-flow.ts`（~230 行）：`plan()` 与 `build()` 诊断出题、程序自检及草稿/预览生命周期管理。
  3. `growth/training-review-transfer.ts`（~190 行）：`writingCommand` 句级写作点评改写与 `recommendTransfer` 迁移决策编排。
  4. `growth/training-kits.ts`（~210 行）：存储读写缓存、并发守卫、`keep/discard/submit/explore` 主命令路由。

##### `apps/agent-host/src/growth/training-model.ts`
- **行数**：438 | **职责**：利用受控 JSON Schema 驱动本地 Ollama 编程模型生成诊断建议、`studio` 练习题（排序/数值/代码/写作）与沙箱参考函数。 | **使用状态**：`ACTIVE`
- **问题与行号**：
  - `apps/agent-host/src/growth/training-model.ts:220-223,229`：构建一道含 `code` 步骤的题目时，对每个测试输入逐次串行冷启动 `executeTransform`（QuickJS Worker），单次出题加上后续 `qualify` 累计拉起约 12~16 个独立 Worker 线程。

##### `apps/agent-host/src/growth/training-rules.ts`
- **行数**：432 | **职责**：统一调度五种训练题型（`studio`、`canvas`、`concurrency`、`rewrite`、`dependency`）的 Schema 校验、夹具资格自检与作答反馈。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`interactionCopy` 外部零导入）
- **问题与行号**：
  - `apps/agent-host/src/growth/training-rules.ts:312-319`：`qualify` 循环串行调用 `executeTransform`，建议支持批量用例单次进入同一 QuickJS Worker 执行以将延迟降低 80%+。

##### `apps/agent-host/src/growth/training-studio-code.ts`
- **行数**：70 | **职责**：在 5 秒总预算下于 QuickJS 沙箱中逐条运行学习者提交的 JS 函数并生成首错诊断摘要。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CodeStep` 类型外部零导入）
- **评估**：遇沙箱超时或运行错误立即熔断并将剩余用例标为 `"本次未执行"`，边界清晰。

##### `apps/agent-host/src/growth/training-studio.ts`
- **行数**：323 | **职责**：实现开放主题 `studio` 综合题型（拓扑排序、整数运算、标量编码、情境写作）的双轮异构性校验与判分。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/growth/training-studio.ts:299-300`：当题目不含 `code` 步骤时 `codeIndex === -1`，第 300 行 `keys[codeIndex] !== codeKey` 依赖 JS 数组负下标越界访问返回 `undefined` 才恰好与 `codeKey === undefined` 相等，隐晦脆弱，应显式写作 `(codeIndex >= 0 ? keys[codeIndex] : undefined) !== codeKey`。
  - `apps/agent-host/src/growth/training-studio.ts:309`：已用纯 TS `mask(input)` 算出精确结果后，仍每次额外拉起 QuickJS Worker 跑一遍硬编码常量 `studioSource`。

##### `apps/agent-host/src/growth/training-transfer-model.ts`
- **行数**：128 | **职责**：基于首练、改写与隔天复测的真实作答片段，调用本地模型生成带原句引证的下一步方向建议（`verify` / `reinforce` / `extend`）。 | **使用状态**：`ACTIVE`
- **评估**：将 `spanId` 限定为真实分句枚举并在宿主侧决定最终 `direction` 转移规则，防止模型越权虚构掌握度。

##### `apps/agent-host/src/growth/training-writing-model.ts`
- **行数**：32 | **职责**：将学习者作答按句切分，约束本地模型通过 `sentenceId` 定位最需改进的原句并给出可操作修改提示。 | **使用状态**：`ACTIVE`
- **评估**：32 行高内聚深模块，从根源上杜绝了模型伪造非逐字原句引用。

##### `apps/agent-host/src/vork/scenes.ts`
- **行数**：1,739 | **职责**：内联多段 Slang 光追材质/弯曲时空着色器、三维参数化网格生成器（螺旋灯管、六瓣莲花、黑洞吸积盘）及 4 套壁纸/极客铭牌场景预设。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`VorkPresetDefinition`、`buildQuantumPrismScene`、`buildCyberNeonScene`、`buildSunsetSolitudeScene` 外部零直接导入，仅通过 `VORK_PRESETS` 间接使用）
- **关键缺陷与行号**：
  - `apps/agent-host/src/vork/scenes.ts:1-1739`：**[模块错位与超大单文件]** 1,739 行 3D 光追壁纸与 Slang 着色器代码存放在 `agent-host` 核心源码树中，且每次构建预设都会在主线程即时计算数千顶点的三角网格与法线数组。
- **大文件拆分方案（1,739 行 -> 抽离至独立可选包或拆分为 5 个模块）**：
  1. `vork/shaders/*.slang`（或 `vork/slang-programs.ts`，~260 行）：将 7 段内联 Slang 着色器拆为独立静态着色器资产。
  2. `vork/mesh-builders.ts`（~320 行）：`buildKarisBloomCompositor`、`buildSweptTubeMesh`、`buildTwistedLotusPetals`、`buildBlackHoleMeshes` 几何网格纯函数。
  3. `vork/presets/showcase-scenes.ts`（~560 行）：黑洞星舰、雨夜霓虹与鎏金莲华三套壁纸场景构建器。
  4. `vork/presets/personal-monogram.ts`（~420 行）：3D 极客铭牌场景与字体解析器。
  5. `vork/scenes.ts`（~90 行）：`VORK_PRESETS` 注册表与公共类型契约。

##### `apps/agent-host/src/vork/service.ts`
- **行数**：236 | **职责**：探测本机 `vork` 可执行文件，串行调度子进程渲染 PNG 并返回 Base64 Data URL。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`VorkRenderRequest`、`VorkEngineService` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/vork/service.ts:21-22,161-163`：`VorkRenderRequest` 保留了未在 HTTP 层暴露的死字段 `sceneJson` 与 `themeColor`；若未来内部调用方误传外部 `sceneJson`，因 `vork` 未套 OS 沙箱，可通过场景 `images`/`asset`/`font` 路径探测本机文件。应直接移除 `sceneJson` 字段。
  - `apps/agent-host/src/vork/service.ts:78,122-125,203,236`：**[无界队列与不可取消 GPU 阻塞]** 进程级单例 `vorkService` 的 `renderQueue` 无队列长度上限且不支持 `AbortSignal`，单任务超时 240 秒；连续请求将无限堆积并占满 GPU，且第 208 行渲染报错时抛普通 `Error`（非 `VorkRenderError`），包含原始 `stderr/stdout`。


---

## Batch 7 阶段总结：身份与租户（`identity`）、隐私网关（`privacy`）、沙箱（`sandbox`）、内外部证据源（`evidence-harvester` / `local-repo-harvester` / `sources`）与证据推理（`understanding`）

### 1. 设计意图 vs 真实实现（开源通用桌面 Agent OS 视角）
- **设计亮点（安全基线较高）**：
  - `sources/` 与 `understanding/evidence-broker.ts` 建立了较完整的只读取证护栏：显式 `UnderstandingGrant` 范围校验、`O_NOFOLLOW` 与硬链接（`nlink > 1`）/ inode TOCTOU 二次校验（`understanding/evidence-broker.ts:263-268`）、SSRF DNS-pinning（`sources/remote-transport.ts:241-265`、`sources/ephemeral-clone.ts:110-228` 本地 CONNECT 代理）、跨源重定向剥离凭据与内网特权（`remote-transport.ts:316-331`）、按 `(ownerId, instanceOrigin, platformAccountLogin)` 三元组绑定的系统钥匙串只读 PAT 保险库（`sources/credential-vault.ts:181-214`），以及对知乎/微信公众号/小红书/LinkedIn/脉脉/X 等反爬/登录墙平台的诚实拒绝策略（`sources/adapters/web-portfolio.ts:27-35,146-155`）。
  - `understanding/native-provider.ts` 对本机 `claude-code` 采取了极严格的 `--bare --tools "" --disallowedTools "*"` 无工具隔离，并在 `stream-json` 首帧强校验 `tools: []`、`mcp_servers: []`、`plugins: []`（`native-provider.ts:251-256`）。
- **核心架构裂痕与开源阻断项**：
  1. **[P0 开源可移植性阻断] 硬编码私有未发布 Ollama 魔改分支版本号与 `:local` 标签协议**：`sandbox/coding-engine.ts:186,220,296` 硬编码要求 Ollama `/api/version` 必须精确等于 `"0.40.15"` 或 `"0.40.16"` 且把模型名改写为 `${model}:local`；`privacy/local-ollama.ts:29-30` 要求 `0.40.15 <= version < 1.0.0`。而社区上游官方 Ollama 当前版本在 `0.5.x`–`0.6.x`（未来还将进入 `1.x`），导致**所有安装官方原版 Ollama 的开源用户在代码沙箱、训练题库与本地隐私摘要链路上 100% 报错不可用**！同时仓内存在 **4 套各自为政的本地 Ollama 客户端**（`privacy/local-ollama.ts`、`sandbox/coding-engine.ts`、`sources/egress-policy.ts`、`phone-use/vision-advisor.ts`）。
  2. **[P0 跨平台阻断] Windows 桌面端私有/内网源本地推理永久拒绝**：`sources/egress-policy.ts:226-228` 在 `process.platform === "win32"` 时无条件报 `ollama_cloud_disable_unverifiable_on_platform` 拒绝执行（除非手工配环境变量 `BETTERME_MANAGED_OLLAMA_NO_CLOUD_ORIGINS`），且 macOS/Linux 下每次模型轮次都无缓存同步拉起 `lsof` + `ps eww` 子进程与 3 次 HTTP 探测（`egress-policy.ts:247,274`）。
  3. **[P0 多租户宿主机越权泄露]**：
     - `local-repo-harvester/service.ts:269-285`：`scanLocalProjectDirectory` 默认以宿主机 OS 用户的 `os.homedir()` 为根目录扫描本地 Git 仓库、`.git/config` 远程地址与 `README` 摘要，在统一账号（`unified`）多租户部署下允许任意登录租户枚举宿主机目录。
     - `understanding/native-provider.ts:178-181,228-229` 与 `understanding/http.ts:54`：未传 `options.environment` 时直接回退读取宿主进程 `process.env.ANTHROPIC_API_KEY`。
  4. **[P1 重复造轮子与双执行器分裂]**：
     - **4 套私网 IP / IPv6 / DNS-pinning 实现**：分别散落在 `local-repo-harvester/service.ts:340-363`（且存在先 `resolveDns` 再裸 `fetch` 的 DNS Rebinding TOCTOU）、`privacy/http-cloud.ts:9-58`、`sources/intranet-registry.ts:23-41`、`sources/remote-transport.ts:45-138`。
     - **2 套 `pdfjs-dist` Worker 文本提取器**：`sources/pdf-extractor.ts` 与 `growth/learning-pdf.ts` 重复实现且均未用 `transferList` 零拷贝传输 ArrayBuffer。
     - **2 套源码文件白名单/敏感词筛查与行切片引擎**：`sources/adapters/types.ts:88-272` 与 `understanding/evidence-broker.ts:25-68,260-301` 重复维护且规则漂移（如远程允许无后缀 `README`/`LICENSE` 而本地拒绝）。
     - **`understanding` 双执行器残留**：`understanding/http.ts:169-170` 已将 `POST /sessions/:id/turns` 废弃为 `410 project_understanding_moved_to_tasks`（生产实际走 `tasks/executors/project-understanding.ts`），但 `understanding/service.ts:156-199,246-374` 仍保留 ~220 行不支持远程源、Top-K 清单投影与撤销摘录范围持久化的旧版 `turn()`/`run()` 循环。
  5. **[P1 业务领域硬编码污染通用内核]**：
     - `identity/owned-store.ts:8` 将租户私有命名空间硬编码为 `z.enum(["continuity", "growth", "inventory"])`，外部领域插件无法注册自有状态命名空间。
     - `sandbox/build-service.ts:5,28-33` 硬编码仅支持 4 个求职微应用模板（背调雷达、STAR 提词器、五险一金与期权计算器）。
     - `understanding/protocol.ts:125-133` 在通用证据推理协议提示词中硬编码简历写作访谈与 `contributionLeads` 话术。

---

### 2. Batch 7 逐文件审计台账（51 files）

#### 2.1 `src/evidence-harvester/`（Git 微事实采集器，4 files）

##### `apps/agent-host/src/evidence-harvester/git-source.ts`
- **行数**：241 | **职责**：只读调用受控 `git` 子进程枚举提交历史、采集单提交 diff/文件快照并执行路径与密钥脱敏筛查。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`GitEvidenceLimits`、`GitEvidenceFile`、`CommitBatch` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/evidence-harvester/git-source.ts:74`：路径段校验拒绝任何包含 `.` 前缀父目录的仓库路径（`segments.some(part => part.startsWith("."))`），导致位于 `~/.local/...`、`.worktrees/...` 等合法隐藏父目录下的源码仓一律报 `repository_scope_too_broad`。
  - `apps/agent-host/src/evidence-harvester/git-source.ts:95,156,167-168,180,206-216`：**[严重 I/O 放大与大仓阻断]** `metadataIdentity()` 递归 `opendir + lstat` 遍历整个 `.git/objects` 与 `.git/refs` 树（超过 20,000 个松散对象直接抛 `git_metadata_too_large` 失败！），且单次 `commitsSince` 调用 3 次、单次 `capture` 调用 2 次——一次 8 提交的 `poll()` 会全量遍历 `.git/objects` **高达 19 次**。应改为对比 `.git/HEAD`、`.git/packed-refs` 与 `refs/heads` 的轻量快照或 `git rev-parse` 校验。

##### `apps/agent-host/src/evidence-harvester/service.ts`
- **行数**：311 | **职责**：编排本地 Git 仓库预览、订阅授权、增量轮询、LLM 微事实提炼、人工审核与晋升对账状态机。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`createMicroFactPrompt` 仅内部与单测引用，生产外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/evidence-harvester/service.ts:57,279`：`closedSessions` `Set<string>` 随会话关闭单调增长，从不清理。
  - `apps/agent-host/src/evidence-harvester/service.ts:81`：`if (this.previews.size >= 100) this.previews.clear()` 在达到 100 条预览上限时一次性清空所有活跃会话尚未确认的预览令牌，应改为按 `expiresAt` 淘汰或 LRU 驱逐。
  - `apps/agent-host/src/evidence-harvester/service.ts:154,289`：`poll()` 第 154 行已计算 `evidenceCatalog = microFactEvidenceCatalog(captured)`，随后调用 `createMicroFactPrompt(captured)` 在第 289 行又重复遍历文件重算了一遍。

##### `apps/agent-host/src/evidence-harvester/sqlite-ledger.ts`
- **行数**：66 | **职责**：基于 `node:sqlite` 的微事实采集账本持久化层（`acquisition.sqlite`）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/evidence-harvester/sqlite-ledger.ts:18`：`fs.realpathSync(directory) !== path.normalize(directory)` 在 macOS 默认临时目录（`/tmp` -> `/private/tmp` 或 `/var` -> `/private/var`）未预先 realpath 时直接报 `Symbolic-link ledger directories are not allowed`。
  - `apps/agent-host/src/evidence-harvester/sqlite-ledger.ts:25,38-58`：**[SQLite 反模式与锁冲突]** 设置 `PRAGMA busy_timeout=0` 并将最多 5,000 条微事实与无界 `operations` 幂等记录塞进 `ledger_state(id=1)` **单行 16MB JSON 字符串**中；每次 `transact()` 都要整库 `JSON.parse` + 全量 Zod 校验 + 两次 `JSON.stringify`，完全丧失 SQLite 行级索引与增量写入优势。应拆分为 `subscriptions`、`micro_facts`、`operations` 三张正规关系表并设置合理 `busy_timeout`。

##### `apps/agent-host/src/evidence-harvester/types.ts`
- **行数**：65 | **职责**：定义仓库预览、订阅、微事实条目与账本状态的 Zod Schema。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`RepositoryPreviewSchema`、`RepositorySubscriptionSchema`、`MicroFactModelOutput`、`MicroFactCitationSchema`、`MicroFactEntrySchema` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/evidence-harvester/types.ts:50`：`operations: z.record(z.string().min(1).max(160), IdempotentResultSchema)` 无键数量上限，长期运行会使单行 JSON 账本持续膨胀直至撞上 16MB 硬上限后整库拒绝写入。

---

#### 2.2 `src/identity/`（身份认证、内置 OIDC、多租户隔离存储与恢复，11 files）

##### `apps/agent-host/src/identity/bootstrap.ts`
- **行数**：45 | **职责**：为自托管 Casdoor 统一认证环境生成初始化应用配置（`init_data.json` 与 `conf/app.conf`）。 | **使用状态**：`ACTIVE`（由 `scripts/init-identity-deployment.ts` 及身份部署校验链路调用）
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/bootstrap.ts:37`：生成的 Casdoor `app.conf` 默认写入 `httpaddr = 0.0.0.0`，若宿主机直接运行二进制或容器端口映射未绑 `127.0.0.1`，会将 Casdoor 管理端暴露至局域网。应默认绑定 `127.0.0.1` 或显式加环境变量开关。

##### `apps/agent-host/src/identity/builtin-idp.ts`
- **行数**：929 | **职责**：零外部依赖的本机嵌入式 OIDC + PKCE S256 身份提供方（同时模拟 Casdoor `/api/get-app-login` 接口与本地多档案切换登录页）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`BuiltinIdentityProfile`、`BuiltinIdentityProviderHandle` 外部零直接导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/builtin-idp.ts:552`：`state.profiles.unshift(record)` 对本地保存的身份档案数量无上限约束，`builtin-idp.json` 可被重复表单提交无限撑大。
  - `apps/agent-host/src/identity/builtin-idp.ts:580-593`（配合 `identity/social-login.ts:66`）：**[误导性 UI 语义]** 内置 IdP 在 `/api/get-app-login` 中将 `betterme-wechat` / `qq` / `github` / `google` 伪装成已配置 `clientId: "builtin-local-*"` 的 Casdoor 社交提供商，导致 `SocialLoginCatalogModule` 向用户展示 `“已配置，将前往官方授权页面”`，但点击后实际打开的是纯本地昵称输入框，并无任何微信/GitHub 官方 OAuth 校验。应在本地模拟模式下明确文案为 `“本机离线档案模拟（非第三方官方授权）”`。
  - `apps/agent-host/src/identity/builtin-idp.ts:794-798`：`/oauth/token` 校验 `clientSecret !== state.clientSecret` 与 `codeChallenge !== record.codeChallenge` 使用了普通 `!==` 字符串比较，未复用同文件第 77 行的 `safeStringEqual`（`timingSafeEqual`）。
- **大文件拆分方案（929 行 -> 拆分为 3 个深模块）**：
  1. `identity/builtin-idp-state.ts`（~210 行）：RSA 密钥生成/JWKS 导出、持久化 `IdpState` Schema、授权码内存表与常量时间比对工具。
  2. `identity/builtin-idp-ui.ts`（~360 行）：独立渲染 `/oauth/authorize` 本地档案选择 HTML/CSS 视图与渠道元数据定义，彻底将大段内联 HTML 模板移出协议逻辑。
  3. `identity/builtin-idp.ts`（~350 行）：HTTP 路由处理（OIDC Discovery、JWKS、Casdoor 兼容登录目录、Authorize 表单提交、Token 签发与 UserInfo 端点）及生命周期启停。

##### `apps/agent-host/src/identity/deployment-check.ts`
- **行数**：44 | **职责**：执行统一身份部署环境的 OIDC Discovery 与社交登录目录连通性脱敏巡检。 | **使用状态**：`ACTIVE`（运维脚本 `scripts/check-identity.ts` 与测试使用）
- **评估**：输出严格剥离密钥，结构清晰。

##### `apps/agent-host/src/identity/deployment.ts`
- **行数**：64 | **职责**：解析 `BETTERME_IDENTITY_MODE`（`auto` / `local` / `unified`）与公网/回调 Origin 白名单。 | **使用状态**：`ACTIVE`
- **评估**：`unified` 模式下缺配置直接 fail-closed 报错拒绝降级，安全边界清晰。

##### `apps/agent-host/src/identity/http.ts`
- **行数**：127 | **职责**：暴露 `/api/v1/agent/identity/*` 注册、密码登录、OIDC 启停回调、会话登出与恢复导入接口。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/http.ts:83`：`allowedOrigins` 在生产 `unified` 部署模式下仍无条件追加硬编码开发地址 `["http://127.0.0.1:5173", "http://localhost:5173"]`，允许攻击者在用户本机 5173 端口有任意本地服务时构造 `redirectOrigin=http://127.0.0.1:5173` 劫持 OIDC 回调跳板。应仅在非 `unified` 或显式开发模式下放行 5173。

##### `apps/agent-host/src/identity/oidc.ts`
- **行数**：121 | **职责**：标准 OIDC Authorization Code + PKCE S256 + `state`/`nonce` 校验与 JWKS ID Token 验签客户端。 | **使用状态**：`ACTIVE`
- **评估**：强制校验 HTTPS（除显式 loopback 测试开关）、`azp`、`nonce` 与 `sub`，状态表容量封顶 512，实现扎实。

##### `apps/agent-host/src/identity/owned-store.ts`
- **行数**：77 | **职责**：提供带 `revision` CAS 乐观锁的按 `ownerId` 隔离 JSON 存储（`OwnedStore`）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`OwnedNamespace` 类型外部零直接导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/owned-store.ts:8`：**[通用 Agent OS 扩展性瓶颈]** `namespace: z.enum(["continuity", "growth", "inventory"])` 硬编码了仅求职/成长三个业务域命名空间；作为开源通用桌面 Agent OS，应改为受控标识符正则 `/^[a-z][a-z0-9_-]{1,47}$/` 以支持插件化领域状态隔离存储。

##### `apps/agent-host/src/identity/private-json.ts`
- **行数**：46 | **职责**：全仓 26 个模块共用的 `0o700` 目录 + `0o600` 临时文件 `fsync` + `rename` 原子 JSON 读写原语。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/private-json.ts:10`：**[布尔条件写反]** `if (process.platform === "win32" || (stat.mode & 0o777) !== 0o700) await fs.chmod(directory, 0o700)` 本意是在**非 Windows** 且权限非 `0o700` 时执行 `chmod`，写成了 `=== "win32" || ...`，导致在 Windows 上每次写入都无条件多执行一次无效 `fs.chmod` 系统调用。应改为 `if (process.platform !== "win32" && (stat.mode & 0o777) !== 0o700)`。

##### `apps/agent-host/src/identity/recovery.ts`
- **行数**：144 | **职责**：只读扫描旧版未归属工作区归档包（`RecoveryCatalog`）以供用户认领导入。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/recovery.ts:53-56,85-88`：**[O(N) 全量磁盘重读风暴]** `find(archiveId, kind, key)` 每次单条查找都先调 `await this.list()`（把所有归档目录下的**每一个 `sessions/*.json` 全部读盘并 Zod 解析一遍**），紧接着在第 86 行又重新读一遍每个归档的 `manifest.json`，完全没有按 `archiveId` 直接定址。

##### `apps/agent-host/src/identity/service.ts`
- **行数**：299 | **职责**：管理本地 `scrypt` 密码账号、随机会话令牌哈希与外部 OIDC `sub` 绑定（`identities.json`）。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`PrincipalSchema`、`ExternalIdentity` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/service.ts:14,97,174-176`：最多 10,000 个用户、10,000 个会话与 10,000 条绑定全部塞在**单个扁平 `identities.json` 文件**中；活跃会话每 10 秒刷新一次 `lastUsedAt` 都会重写并 `fsync` 整个大 JSON 文件。多租户场景应迁移至 SQLite WAL 表。
  - `apps/agent-host/src/identity/service.ts:134,276`：`signIn()` 与 `verifyLocal()` 绕过 `this.load()` 内存 `mtimeNs` 缓存直接调 `readPrivateJson(this.filename)` 裸读磁盘；若 `verifyLocal` 触发时文件尚不存在还会因 `State.parse(undefined)` 直接抛 `ZodError`。

##### `apps/agent-host/src/identity/social-login.ts`
- **行数**：141 | **职责**：拉取并 SWR 缓存 Casdoor 应用社交登录渠道配置，区分已配置官方渠道与未配置置灰项。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`SocialLoginOptions` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/identity/social-login.ts:66`：只要 `provider.clientId` 非空即硬编码返回 `statusText: "已配置，将前往官方授权页面"`，未识别 `builtin-idp.ts:582` 的 `"builtin-local-*"` 占位 `clientId`，在本地离线模式下对用户造成官方 OAuth 假象。

---

#### 2.3 `src/local-repo-harvester/`（本机源码仓发现与公开链接预检，1 file）

##### `apps/agent-host/src/local-repo-harvester/service.ts`
- **行数**：444 | **职责**：执行仅元数据级的本地项目目录扫描（Git remote、语言分布、README 首段）及公开链接 HTTP 可达性预检。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`PublicLinkCheckResult` 外部零直接导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/local-repo-harvester/service.ts:269-285`：**[P0 多租户宿主机文件系统越权枚举]** `scanLocalProjectDirectory` 默认将 `homeReal` 设为宿主机运行账号的 `os.homedir()`，只要传入位于宿主机 `$HOME` 下的子目录（或常规开发目录），任何已认证租户均可通过 HTTP 接口枚举宿主机上的 Git 仓库名称、`.git/config` 远端 URL 与 `README` 摘要。在多租户/远端宿主模式下必须默认禁用本机目录扫描（`allowLocalFilesystemScan === false`）。
  - `apps/agent-host/src/local-repo-harvester/service.ts:178-180`：残留死代码分支 `if (!topFiles.some(...) && false) { // handled below via dir scan }`。
  - `apps/agent-host/src/local-repo-harvester/service.ts:340-363,410-429`：**[第 4 套重复私网 IP 校验 + DNS Rebinding TOCTOU]** 自建 `isPrivateOrLoopbackIp`，且在 `checkPublicLinkReachability` 中先 `await resolveDns(hostname)` 校验 IP，随后直接调用未绑定 IP 的全局 `fetchImpl(currentUrl)`，攻击者可控域名可在两次解析间利用 TTL=0 DNS Rebinding 指向内网地址。应统一改用 `sources/remote-transport.ts` 的 `ControlledRemoteTransport`。

---

#### 2.4 `src/privacy/`（混合隐私脱敏网关与本地 Ollama 适配，7 files）

##### `apps/agent-host/src/privacy/content-guard.ts`
- **行数**：43 | **职责**：对拟外发云端或落盘摘要执行正则敏感信息检测与掩码替换。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/privacy/content-guard.ts:13,21`：**[P1 极高误报率阻断正常文本]** `privatePath: /(?:^|[\s"'`(=:])\/(?!\/)[A-Za-z0-9_.-]+(?:\s+[A-Za-z0-9_.-]+)?(?:\/[A-Za-z0-9_.-]+)*/g` 不要求至少两级路径或系统根前缀，导致任何英文/技术文本中出现“空格 + 单斜杠 + 单词”（如 `"and /or"`、`"REST API /orders"`、`"/v1"`、`"TCP /IP"`）都会被判定为 `"private_path"` 违规，进而在 `hybrid-pipeline.ts:140,219` 直接抛 `unsafe_local_summary` / `unsafe_cloud_result` 中断流程！应收紧为已知系统根前缀（`/(?:Users|home|var|tmp|etc|private|opt|Volumes)\/...`）或至少包含两段非 API 路由路径。

##### `apps/agent-host/src/privacy/http-cloud.ts`
- **行数**：215 | **职责**：实现带 DNS-pinning（自定义 `https.request` `lookup`）与响应体积上限的 `HttpCloudPrivacyAdapter`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/privacy/http-cloud.ts:9-58`：与 `sources/intranet-registry.ts:23-41`、`sources/remote-transport.ts:45-138` 重复实现 IPv6 展开与私网段判断。
  - `apps/agent-host/src/privacy/http-cloud.ts:203`：DNS 解析返回多条 A/AAAA 记录时始终硬绑 `addresses[0]!`（如双栈环境下 IPv6 不可达时无 Happy Eyeballs IPv4 回退）。

##### `apps/agent-host/src/privacy/hybrid-pipeline.ts`
- **行数**：271 | **职责**：编排“本地敏感扫描/本地 Ollama 脱敏摘要 -> 用户逐字段勾选授权 -> 云端模型推理”三阶段隐私流水线。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/privacy/hybrid-pipeline.ts:255-259`：**[会话级误伤撤销]** `revokeApproval(approvalId)` 内部直接调用 `this.invalidateSession(stored.context.sessionId)`，导致用户仅撤销单条外发审批草稿时，同 `sessionId` 下所有其他已准备或已批准的独立审批单被连坐全部作废。

##### `apps/agent-host/src/privacy/index.ts`
- **行数**：6 | **职责**：`privacy` 子模块桶导出文件。 | **使用状态**：`ACTIVE`
- **评估**：精简桶文件，无冗余逻辑。

##### `apps/agent-host/src/privacy/json-repair.ts`
- **行数**：49 | **职责**：以受控确定性规则剥离 UTF-8 BOM、Markdown 代码围栏与尾随逗号修复本地小模型 JSON 输出。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`JsonRepair` 类型外部零导入）
- **评估**：字符串状态机正确跳过引号内逗号，边界清晰。

##### `apps/agent-host/src/privacy/local-ollama.ts`
- **行数**：179 | **职责**：面向隐私网关的本地回环 Ollama `/api/generate` 与 `/api/embed` 客户端。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`LocalGenerationLimits` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/privacy/local-ollama.ts:29-30`：**[P0 官方 Ollama 版本号全部被拒]** `supportedCompletionVersion` 要求主版本号必须为 `0` 且次版本号 `>= 40`（`0.40.15+`），既拒绝了社区当前主流官方 Ollama `0.5.x` / `0.6.x`，也会在未来 Ollama 发布 `1.0.0` 时全面报错 `local_completion_safety_unavailable`。
  - `apps/agent-host/src/privacy/local-ollama.ts:105-109`：`withCall` 在每次推理或 Embedding 调用的**前后各跑一遍** `verifyModel`（`/api/version` + `/api/tags`），即每 1 次推理要额外阻塞串行发 4 次 HTTP 元数据请求。

##### `apps/agent-host/src/privacy/types.ts`
- **行数**：159 | **职责**：定义隐私分类、披露草稿、审批令牌与审计事件的 Zod Schema 及适配器接口。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`PrivacyStage`、`PrivacyFinding`、`LocalInspection`、`DisclosureField` 外部零直接导入）
- **评估**：契约严密，强制 `.strict()` 防止未声明字段穿透外发。

---

#### 2.5 `src/sandbox/`（微应用构建与 QuickJS 代码沙箱任务，6 files）

##### `apps/agent-host/src/sandbox/build-service.ts`
- **行数**：61 | **职责**：校验微应用源码 SHA-256 指纹并通过 `esbuild.transform` 编译生成带严格 CSP 的单文件内联 HTML。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sandbox/build-service.ts:5,28-33`：**[求职业务硬编码]** 仅硬编码白名单化 4 个求职微应用（`offer-backcheck-radar`、`star-prompter`、`tax-fund-calculator`、`equity-options-calculator`）及 4 个求职权限 scope，通用桌面 Agent OS 无法动态加载或编译其他领域微应用模板。
  - `apps/agent-host/src/sandbox/build-service.ts:51`：直接用模板字符串拼接 `<title>${t.name}</title>` 与 `<script>${code}</script>`，未对 `t.name` 做 HTML 转义，也未转义编译产物中可能出现的字面量 `</script>`（若未来放开动态模板会导致内联脚本提前闭合注入）。

##### `apps/agent-host/src/sandbox/coding-auto.ts`
- **行数**：140 | **职责**：在受控后台循环推进编码沙箱自动迭代步进（`CodingAutoRuns`），支持暂停栅栏与租约失效即停。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CodingAutoView` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/sandbox/coding-auto.ts:34,59`：`this.stops`（`Map<string, CodingAutoStop>`）记录历史停止原因但从未在任务淘汰或删除时清理，长期运行缓慢累积。

##### `apps/agent-host/src/sandbox/coding-engine.ts`
- **行数**：320 | **职责**：在独立 Worker 线程的 QuickJS WASM 虚拟机中执行候选 JS 代码并验证测试用例，同时驱动本地 Ollama 生成与修复代码。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sandbox/coding-engine.ts:186,220,296`：**[P0 开源可移植性阻断]** 硬编码校验 `protocol.version === "0.40.15" || (training && protocol.version === "0.40.16")` 且将请求模型名强制拼接为 `${model}:local`（注释写明绑定特定私有构建 `Ollama 02480ca2`），**所有使用官方标准版 Ollama 的外部开发者与用户均会立即触发 `local_ollama_upgrade_required` 彻底无法使用**！必须改为特性探测或兼容标准 Ollama 模型名与 `OLLAMA_NO_CLOUD=1` 守护校验。
  - `apps/agent-host/src/sandbox/coding-engine.ts:122-135`：`verifyCodingCandidate` 对每个测试用例**串行新建并销毁一个 Node `Worker` 线程 + 重新初始化 QuickJS WASM 实例**（8 个用例即冷启动 8 次线程与 WASM），开销极大；应在同一受限 Worker 内对每个用例新建独立 `QuickJSContext` 执行，仅在超时无响应时 `worker.terminate()`。
  - `apps/agent-host/src/sandbox/coding-engine.ts:219,224,229,303,306,310`：每次调用 `/api/chat` 前后重复请求 `/api/version`、`/api/tags`、`/api/show` 共 **7 次同步元数据 HTTP 请求**。

##### `apps/agent-host/src/sandbox/coding-http.ts`
- **行数**：52 | **职责**：暴露 `/api/v1/agent/sandbox/coding/tasks` 创建、查询、单步与自动推进/暂停 HTTP 路由。 | **使用状态**：`ACTIVE`
- **评估**：严格校验账号 `CodingLease` 并映射结构化状态码，轻量清晰。

##### `apps/agent-host/src/sandbox/coding-leases.ts`
- **行数**：42 | **职责**：按 `ownerId` 签发带 HMAC 签名的编码沙箱能力租约并持久化撤销列表（`denied.json`）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sandbox/coding-leases.ts:24`：`valid(lease)` 每次校验都直接调用 `readPrivateJson(this.deniedFile)` 从磁盘读取并解析 JSON，无内存 `mtimeNs` 缓存；而单次 `tasks.step()` 会连续调用 `granted(lease)` **5 次以上**，产生完全多余的磁盘 I/O。

##### `apps/agent-host/src/sandbox/coding-tasks.ts`
- **行数**：427 | **职责**：基于 `node:sqlite`（`coding-tasks.sqlite`）持久化编码实验任务状态机、预算栅栏与版本历史。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`CodingProgress` 外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/sandbox/coding-tasks.ts:168`：配置 `PRAGMA locking_mode=EXCLUSIVE; PRAGMA busy_timeout=0`，若同一宿主进程内或运维工具偶发打开同一 SQLite 文件会立即抛 `SQLITE_BUSY` 转化为 503。
  - `apps/agent-host/src/sandbox/coding-tasks.ts:264-266`：`list()` 查询把最多 64 个任务的完整 `data` JSON 大字段（含最大 32KB `source`、`repairSource` 与全部测试用例 `cases`）全部读出并跑完整 `TaskStore.parse()`，仅为了返回列表页摘要。

---

#### 2.6 `src/sources/` 及 `src/sources/adapters/`（多源远程证据代理、出境策略与平台适配器，16 files）

##### `apps/agent-host/src/sources/composite-broker.ts`
- **行数**：376 | **职责**：统一编排本机 `EvidenceBroker` 与四类远程源适配器（Git 平台、学术论文、云笔记、个人网页），实现离线快照优先核验与授权范围守卫。 | **使用状态**：`ACTIVE`
- **评估**：`assertWithinGrantScope` 严密阻断跨仓库/跨路径前缀越权，快照回退与实时重验分层清晰。

##### `apps/agent-host/src/sources/credential-vault.ts`
- **行数**：232 | **职责**：基于系统钥匙串主密钥（AES-256-GCM）按租户加密存储只读 PAT，并在上线前探测拒绝含 `write`/`admin` 写权限的高危 Token。 | **使用状态**：`ACTIVE`
- **评估**：`resolveForRequest` 强校验 `(ownerId, instanceOrigin, platformAccountLogin)` 三元组一致，杜绝跨站凭据混用，安全设计优秀。

##### `apps/agent-host/src/sources/egress-policy.ts`
- **行数**：591 | **职责**：计算多授权源的出境交集策略（`local_only` / `allow_specific_cloud`），并在私有/内网源推理前核验本机 Ollama 守护进程开启了 `OLLAMA_NO_CLOUD=1`。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/egress-policy.ts:226-228`：**[P0 Windows 平台私有源本地推理不可用]** 在 `win32` 平台直接硬编码返回 `ollama_cloud_disable_unverifiable_on_platform`，导致 Windows 桌面用户无法在任何私有仓/内网源上使用本机 Ollama（除非手工配置外部环境变量 `BETTERME_MANAGED_OLLAMA_NO_CLOUD_ORIGINS`）。可通过宿主自托管拉起受控 Ollama 子进程或 Windows CIM/进程环境探测解决。
  - `apps/agent-host/src/sources/egress-policy.ts:247,274,361-395`：`inspectLoopbackOllamaDaemon` **无任何短周期 TTL 缓存**，每次模型推理前都要同步 `execFile("lsof", ...)` + `execFile("ps", ["eww", ...])` 并连发 `/api/version`、`/api/tags`、`/api/show` 3 个 HTTP 请求，且是仓内**第 3 套独立编写的 Ollama HTTP 探测代码**。

##### `apps/agent-host/src/sources/ephemeral-clone.ts`
- **行数**：500 | **职责**：通过本机临时回环 DNS-pinning CONNECT 代理拉起受控 `git fetch --depth=1` 浅克隆，强校验 `HEAD === pinnedCommitSha` 并在 `finally` 中清零磁盘残留。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/ephemeral-clone.ts:436-443`：当远端 Git 服务器不支持按裸 SHA `git fetch --depth=1 origin <sha>`（如部分旧版内网 GitLab/Gitee 未开启 `uploadpack.allowReachableSHA1InWant`）时，仅回退尝试 `--depth=20 origin <branch>`；一旦目标锁定提交距离分支最新 HEAD 超过 20 个提交就会直接报 `pinned_commit_unavailable` 失败。可按 `20 -> 100` 阶梯加深或提示刷新分支锁定提交。

##### `apps/agent-host/src/sources/errors.ts`
- **行数**：50 | **职责**：定义结构化 `RemoteSourceError` 与统一 Origin/端口规范化函数 `normalizeOriginPort`。 | **使用状态**：`ACTIVE`
- **评估**：零冗余基础模块。

##### `apps/agent-host/src/sources/http.ts`
- **行数**：178 | **职责**：暴露 `/api/v1/agent/sources/*`（远端预检、账号资料库 CRUD、只读凭据保险库与内网实例登记）HTTP 接口。 | **使用状态**：`ACTIVE`
- **评估**：所有子路由均在 `ownerId` 作用域上下文内执行，错误透传不泄露内部堆栈或 Token。

##### `apps/agent-host/src/sources/intranet-registry.ts`
- **行数**：208 | **职责**：按 `ownerId` 持久化显式信任的企业内网实例三元组 `(protocol, hostname, port)`，同时永久封禁回环、链路本地与云元数据（`169.254.169.254`）地址。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/intranet-registry.ts:23-41`：与 `privacy/http-cloud.ts:9-27` 重复实现 `expandIpv6` 函数，应抽至共享网络地址安全工具库。

##### `apps/agent-host/src/sources/library-store.ts`
- **行数**：195 | **职责**：按租户持久化可跨任务复用的远程/本地资料库条目（`AccountSourceLibraryStore`），并强制抹除单次云端外发同意态（S9 不持久化同意原则）。 | **使用状态**：`ACTIVE`
- **评估**：带 `mtimeNs` 缓存与去重更新逻辑，S9 隐私不变量落实到位。

##### `apps/agent-host/src/sources/pdf-extractor.ts`
- **行数**：166 | **职责**：在隔离 `worker_threads` 中用 `pdfjs-dist` 按页提取远程学术论文 PDF 文本并检测扫描件乱码页。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/pdf-extractor.ts:1-166`：**[重复造轮子 + 大 Buffer 拷贝]** 与 `growth/learning-pdf.ts` 构成仓内**第 2 套 `pdfjs-dist` Worker 提取器**；且第 137 行 `new Worker(..., { workerData: { bytes, maxPages } })` 未通过 `transferList` 转移底层 `ArrayBuffer`，每次都会在主线程与 Worker 间同步克隆最大 15MB 的 PDF 字节缓冲。

##### `apps/agent-host/src/sources/remote-transport.ts`
- **行数**：357 | **职责**：全远程源共用的 SSRF 防护 HTTP/HTTPS 传输层（DNS-pinning、私网拦截、内网白名单放行、跨源重定向自动剥离认证头与内网信任）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/remote-transport.ts:241,265`：对 `dns.lookup(..., { all: true })` 返回的地址列表仅固定取 `addresses[0]!` 建立 TCP/TLS 连接，双栈主机若首条 IPv6 路由不通不会自动尝试同批已通过安全校验的 IPv4 地址。

##### `apps/agent-host/src/sources/snapshot-store.ts`
- **行数**：462 | **职责**：管理按 `grantId` 隔离的整文件与分页 PDF 证据快照（单文件 <=256KB、单授权 <=4MB），支持 LRU 淘汰未确认文件与离线一致性校验。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/snapshot-store.ts:267`：原子写临时文件名 `const tmp = \`${target}.${Date.now()}.tmp\`` 仅用毫秒时间戳而非 `randomUUID()`，同一毫秒内并发写入同一快照路径（如并发搜索命中同文件）会因 `fs.open(tmp, "wx")` 撞上 `EEXIST` 报错。

##### `apps/agent-host/src/sources/adapters/academic-paper.ts`
- **行数**：585 | **职责**：实现 arXiv、ORCID、Semantic Scholar 与 DOI 学术论文分层读取适配器（元数据概览 -> 章节/目录 -> 分页 PDF 原文）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/adapters/academic-paper.ts:402-450`：`list(grant, "")` 列根目录时就会立即调用 `ensurePdfSnapshot` **同步下载并解析整篇最大 15MB 的 PDF 文件**（仅为了列出 `pages/page-001.txt` 目录项），违背了文件头部注释声称的“分层按需读取（先读元数据与摘要，仅在深入核查时下载 PDF）”。应在根目录 `list` 时仅暴露 `_overview.md` 与 `pages/` 虚拟目录，待真正 `list("pages")` 或 `readFile("pages/...")` 时再惰性下载 PDF。

##### `apps/agent-host/src/sources/adapters/cloud-notes.ts`
- **行数**：558 | **职责**：实现 Notion（含逐级父链递归校验 `verifyNotionPageAncestry`）、语雀、飞书公开文档与 GitBook 适配器。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/adapters/cloud-notes.ts:538-557`：**[P1 搜索功能严重残缺]** `search()` 忽略 `_relPath` 参数，始终只读取并搜索顶层 `_index.md`（`await this.readFile(grant, "_index.md", ctx)`），**完全不会检索 Notion 授权树下的子页面（`pages/*.md`）以及语雀知识库下的任何具体文档正文（`docs/*.md`）**，导致用户在语雀知识库或多层级 Notion 页面中搜索关键词几乎总是漏检！

##### `apps/agent-host/src/sources/adapters/git-platform.ts`
- **行数**：1,288 | **职责**：统一适配 GitHub、Gitee、GitLab（公有云与企业内网实例）及通用 Git 仓库的单仓/个人主页预检、分支提交锁定、大仓目录回退与临时浅克隆代码检索。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/adapters/git-platform.ts:136-160`：**[P1 GitLab 多级子群组与含斜杠分支名解析错误]**
    1. `parseGitUrl` 硬编码假定 URL 前两段一定是 `owner/repo`（`repo = parts[1]`），导致企业内网最常见的 **GitLab 多级子群组仓库**（如 `https://gitlab.corp/dept/team/subteam/project/-/tree/main`）被错误截断为 `dept/team`，100% 访问失败！
    2. 第 140-146 行将 `tree/<branch>/<subpath>` 中的 `branchFromUrl` 硬取单个路径段 `parts[3]`（或 GitLab `parts[4]`），把剩余段全归为 `subpathFromUrl`——任何**含 `/` 的常见分支名**（如 `feature/login`、`release/v2.1`）都会被拆成 `branch="feature"` + `subpath="login"`，进而在第 463/514 行报 `404 branch_not_found`！
  - `apps/agent-host/src/sources/adapters/git-platform.ts:1018-1047,1084-1113,1180-1201,1214-1224`：**[主页授权未锁定提交且每次操作重扫 5 页 API]** `git_profile` 模式下每次 `list`、`readFile`、`search` 都重新分页拉取最多 500 个仓库列表并实时查当前远端分支 HEAD（未在会话内固定各子仓 `pinnedCommitSha`）；且第 1214 行注释声称执行“仓库目录 + GitHub 默认分支代码搜索”，实际第 1215-1224 行**仅检索了拼装的 `_profile.md` 仓库名与简介**，完全没有检索任何代码。
- **大文件拆分方案（1,288 行 -> 拆分为 4 个高内聚模块）**：
  1. `sources/adapters/git-url.ts`（~170 行）：`ParsedGitTarget`、支持 GitLab `/-/` 分隔符识别多级 namespace 的 URL 解析器与 `resolveAuthHeaders`。
  2. `sources/adapters/git-cloud-clients.ts`（~510 行）：GitHub / GitLab / Gitee 三平台的 `listProfileRepos`、`inspectSingleRepo`（含斜杠分支消歧）、`listRepoDirectoryFromCloud`、`readRepoFileFromCloud` 与 `_profile.md` 渲染器。
  3. `sources/adapters/git-checkout-search.ts`（~110 行）：`listLocalCheckoutDir` 与 `searchLocalCheckout` 临时检出树遍历及快照落盘。
  4. `sources/adapters/git-platform.ts`（~500 行）：`GitPlatformAdapter` 门面方法与 `resolveScopedSubpath` 授权子路径守卫。

##### `apps/agent-host/src/sources/adapters/types.ts`
- **行数**：272 | **职责**：定义远程源适配器公共契约 `RemoteSourceAdapter`、路径/UTF-8/密钥筛查函数与证据行号/偏移切片工具。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`REMOTE_TEXT_EXTENSIONS` 仅本文件内部使用，外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/adapters/types.ts:88-154`：与 `understanding/evidence-broker.ts:25-37,280-284` 重复维护排除目录、后缀白名单与 `SECRET_CONTENT_RE`，且 `TEXT_BASENAMES`（含 `readme`/`license`）与本地 `evidence-broker.ts:28`（不含 `readme`/`license`）行为不一致。
  - `apps/agent-host/src/sources/adapters/types.ts:173,183,200-201,243-244`：每次切片或检索都重复对全文执行 `split(/\r?\n/)` + `[...text.matchAll(/\r?\n/g)]` + `text.slice(0, offset).split("\n")` 多次全量分配，未复用 `evidence-broker.ts:51-68` 的 `computeLineStarts` 二分查找。

##### `apps/agent-host/src/sources/adapters/web-portfolio.ts`
- **行数**：339 | **职责**：基于 `saxes` XML 解析器与轻量 HTML 转 Markdown 适配个人技术博客、作品集、Dev.to、Hashnode 与 RSS/Atom 订阅源。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/sources/adapters/web-portfolio.ts:87-117`：`htmlToStructuredMarkdown` 收集的 `sameOriginLinks` 既未过滤同源域名也**没有任何调用方消费（100% 死计算）**；同时第 104-109 行直接剥离 `<pre>/<code>` 标签并执行 `.replace(/[ \t]+/g, " ")`，会把技术博客中的多行代码缩进全部压扁成单空格，且未解码 `&#39;`、`&quot;`、`&#x27;` 等常见 HTML 实体。
  - `apps/agent-host/src/sources/adapters/web-portfolio.ts:329`：`search()` 每次搜索均无条件重新发起实时网络请求拉取网页，未优先复用 `ctx.snapshotStore` 中已缓存的 `_page.md` 快照。

---

#### 2.7 `src/understanding/`（受控证据代理与结构化项目理解引擎，6 files）

##### `apps/agent-host/src/understanding/errors.ts`
- **行数**：3 | **职责**：定义带 HTTP 状态码与 `recoverable` 标记的 `UnderstandingError`。 | **使用状态**：`ACTIVE`
- **评估**：极简错误基类，无问题。

##### `apps/agent-host/src/understanding/evidence-broker.ts`
- **行数**：302 | **职责**：本机文件系统零 Shell / 零符号链接 / 零硬链接的只读源码取证器（`EvidenceBroker`）。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/understanding/evidence-broker.ts:25,32-37,114`：**[合法项目路径误杀]** `grant()` 第 114 行对授权根目录自身的**所有祖先绝对路径段**执行 `canonical.split(path.sep).filter(Boolean).some(deniedPart)`，而 `deniedPart` 包含所有 `.` 开头目录及 `build`、`target`、`out`、`cache`、`output` 等常见词——只要用户的项目放在诸如 `/Users/alice/build/my-service`、`~/.local/src/app` 或 Git worktree `.worktrees/feature-a` 下，就会一律被误判为 `grant_too_broad` 拒绝授权！应仅对高危系统/配置目录黑名单拦截祖先路径，将 `excludedDirectories` 限制在授权根目录**内部**遍历时生效。
  - `apps/agent-host/src/understanding/evidence-broker.ts:28`：`textBasenames` 仅含 `dockerfile` 和 `makefile`，导致无扩展名的 `README`、`LICENSE`、`Jenkinsfile` 在本地取证时被 `file_type_denied` 拦截（而远程源 `sources/adapters/types.ts:101` 却放行）。
  - `apps/agent-host/src/understanding/evidence-broker.ts:262,267`：`textFile()` 在打开文件前后连续调用两次完整祖先链 `lstat` + `realpath` 的 `this.resolve()`。

##### `apps/agent-host/src/understanding/http.ts`
- **行数**：194 | **职责**：暴露 `/api/v1/agent/understanding/*` 会话/授权管理接口、本机 CLI 账号档案路由及 `createUnderstandingReasoner` 工厂。 | **使用状态**：`ACTIVE`
- **关键缺陷与行号**：
  - `apps/agent-host/src/understanding/http.ts:54`：`createUnderstandingReasoner` 在 `runtime.kind === "native"` 时未检查 `allowNativeExecution` 标志就直接调用 `createNativeUnderstandingReasoner(registry, runtime.runtimeId)`（回退使用宿主进程 `process.env.ANTHROPIC_API_KEY`），若内部调用方未在外层拦截 `native` 类型将绕过多租户隔离。
  - `apps/agent-host/src/understanding/http.ts:95-154`：**[路由职责错位]** 账号级通用原生 CLI 工具（`codex` / `claude-code` 多档案创建、切换、设备登录与 API Key 绑定）被挂载在 `/api/v1/agent/understanding/native/*` 子路径下，导致通用 CLI 鉴权在 API 契约上强耦合于 `understanding` 模块。应独立挂载至 `/api/v1/agent/native-tools/*`（保留旧路径兼容转发）。

##### `apps/agent-host/src/understanding/native-provider.ts`
- **行数**：286 | **职责**：通过无工具 `--bare` 隔离环境与 `stream-json` 帧级审计封装 `claude-code` 纯文本推理通道。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`NativeUnderstandingCapability` 接口外部零导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/understanding/native-provider.ts:178-181,228-229`：未显式注入 `options.environment` 时默认回退读取宿主机 `process.env.ANTHROPIC_API_KEY`，多租户模式下不应隐式继承宿主机环境变量。
  - `apps/agent-host/src/understanding/native-provider.ts:182-196,222`：`compatibility()` 无缓存，每次 `GET /capabilities` 以及每次创建 Reasoner 都会在 `/tmp` 下新建 `mkdtemp` 目录、同步拉起 `claude --bare --help` 子进程再递归删除目录。应按 `resolvedCommand` 文件 `mtimeMs` 缓存探测结果。

##### `apps/agent-host/src/understanding/protocol.ts`
- **行数**：201 | **职责**：构建项目理解结构化推理提示词、校验模型输出中的证据溯源（区分 `source` 代码证据与文档/用户陈述）并计算撤销摘录掩码区间。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`RevokedQuoteRanges` 类型外部零直接导入）
- **关键缺陷与行号**：
  - `apps/agent-host/src/understanding/protocol.ts:18-41`：**[P1 撤销摘录过度涂黑用户正常对话]** `revokeQuotedExcerpts` 将被撤销的代码摘录按行切分，把每一行只要含字母或数字（`/[\p{L}\p{N}]/u`）的片段（例如单行代码中的 `id`、`user`、`true`、`1`、`api`、`return`）全部加入 `fragments`，随后在所有历史用户消息中把匹配的独立词替换为 `"[来源摘录已撤销]"`，极易把用户自己输入的正常自然语言句子涂成碎片！应对单行匹配施加最小长度与信息熵阈值（如 `fragment.length >= 12` 或非通用保留字）。
  - `apps/agent-host/src/understanding/protocol.ts:125-133`：通用代码/文档证据理解提示词中硬编码了简历访谈概念（`"Original resume text"`、`"later writing interview"`、`"contributionLeads"`），建议抽离通用 `EvidenceGroundedUnderstandingProtocol` 基座并将求职贡献追问作为领域 Prompt Overlay 注入。

##### `apps/agent-host/src/understanding/service.ts`
- **行数**：458 | **职责**：持久化项目理解会话、源码授权撤销、人工确认哈希校验，以及已被任务系统替代的旧版会话内推理循环。 | **使用状态**：`ACTIVE`（但 `turn()` 与 `run()` 在生产 HTTP 路由中已成遗留死路径）
- **关键缺陷与行号**：
  - `apps/agent-host/src/understanding/service.ts:156-199,246-374`：**[双执行器遗留重复代码]** `understanding/http.ts:170` 已将直连 `turns` 端点返回 `410` 并迁移至 `tasks/executors/project-understanding.ts`，但本类仍保留 ~220 行旧版 `turn()`/`run()` 循环（仅支持本地 `EvidenceBroker`，不支持远程源 `CompositeEvidenceBroker`、Top-K `evidenceManifest` 与 `revokedQuoteRanges` 落盘），仅被旧单测直接调用。应移除旧 `turn()`/`run()` 循环，统一收敛至 Task Executor。
  - `apps/agent-host/src/understanding/service.ts:39,184,349,445-457`：`session.events` 与 `stored.receipts` 无容量淘汰上限，且每轮内每次工具调用与思考状态变更都执行整文件 `JSON.stringify` + `open("wx")` + `handle.sync()`（`fsync`）+ `rename`，大证据会话单轮产生十余次全量同步刷盘。


---

## Batch 8 阶段总结：运维脚本、实机/UI 验收脚本与求职策略基准评测（`apps/agent-host/scripts/*`）

### 1. 设计意图 vs 真实实现（开源准备度与隐私合规审计）
- **子目录结构概览**：`scripts/` 共 32 个文件（22,814 行），分为两类：
  1. 顶层 `scripts/*.ts`（19 个文件，1,658 行）：身份部署初始化/巡检（`init-identity-deployment.ts`、`check-identity.ts`）、存储微基准（`benchmark-task-journal.ts`），以及 16 个面向 Casdoor、Playwright Web/Electron UI、本地 Vosk 语音、PDF2zh 桥接与本地训练题库的端到端 opt-in 验收脚本。
  2. `scripts/career-strategy-benchmark/`（13 个文件，21,156 行）：一套针对“上海无差旅外企求职策略分析与规划”双轮对话的 100 分制评测套件（5 个 TS 文件）以及直接提交进 Git 仓库的 **8 份完整实验原始输出 JSON（21,293 行，约 1.76 MB）**。
- **三大 P0 级开源阻断与架构污染发现**：
  1. **[P0 真实个人身份与离职隐私泄露（开源发布红线）]**：
     - `scripts/career-strategy-benchmark/fixture.ts:12-13` 注释声称“已抹除真实姓名、电话与邮箱”，但**第 24 行注释直接保留了真实候选人简历文件名 `zhanghaidong-software engineer.pdf`**，**第 324 行注释直接保留了个人真实 Gemini 会话链接 `https://gemini.google.com/app/417314fa848528f2`**，且正文与 8 个 `results/*.json`（共 21,293 行）1:1 保留了候选人真实的 3 家前雇主全称、精确入离职年月（新松机器人 2025.09–Now、上海大界机器人 2025.05–2025.08、苏州冠鸿智能 2023.07–2025.04）、毕业院校（江苏电子信息职业学院 2020–2023）、两个真实开源项目名（`SIDEA-Agent`、`InvestBrain`）以及“现在我已经被开除”“大界 4 个月是因为现场环境恶劣”等高度敏感的劳动争议细节！一旦开源公开，可直接唯一定位自然人并造成严重隐私与职业声誉风险。
  2. **[P0 针对单一评测样本反向过拟合生产内核提示词（Data Contamination）]**：
     - 对比 `scripts/career-strategy-benchmark/rubric.ts:145-293` 的正则评分点与 `results/subagent-arm-c-turn1.json:10`（由 `src/kernel/free-chat.ts:3,41` 引用 `src/chat/instructions.ts:10-25` 生成）可见：为了将该单样本得分从 `Arm B1`（53.5–63.5 分）刷到 `Arm C`（93–100 分），开发者把 `rubric.ts` 的几乎所有题眼答案（如 `.NET 8 / ABP vNext / OpenIddict`、`1 月中旬` 保底触发线、5 个特定英文 JD 排雷词、甚至逐字英文救场句 `"Sorry, the audio cut out slightly—could you rephrase that or drop the key term in the chat?"`）**硬编码塞进了 `src/chat/instructions.ts:10-25`（`AGENT_CHAT_INSTRUCTIONS`，被生产内核 `src/kernel/free-chat.ts:3,41` 直接注入）**，严重污染了通用对话执行器的领域中立性。
  3. **[P0 作者本机绝对路径硬编码、唯一接入 `package.json` 的验收脚本已损坏、以及 1.76MB 重复实验产物入库]**：
     - `career-strategy-benchmark/run-benchmark.ts:47` 硬编码 `spawn("<USER_HOME>/.local/bin/claude", ...)`；`score-subagents.ts:11` 硬编码 `"<USER_HOME>/.gemini/antigravity/brain"` 及 6 个本地私有会话 UUID。
     - 19 个顶层脚本中仅有 3 个接入 `package.json`（根 `package.json` 的 `check-identity.ts`、`init-identity-deployment.ts`，以及 `apps/agent-host/package.json` 的 `verify-casdoor-live.ts`），其余 **29 个文件在 `package.json` 与 CI 中完全孤立（`UNUSED`）**；而唯一接入 `apps/agent-host/package.json` 的验收脚本 **`verify-casdoor-live.ts:71-72` 断言 `POST /understanding/sessions/:id/turns` 返回 `202`，但该路由已在 `src/understanding/http.ts:170` 废弃为 `410 Gone`，脚本 100% 运行必败**！
     - `results/` 下 8 个 JSON 文件存在严重三重复存储：`full-experiment-summary.json`（7,733 行）与 `baseline-all-merged.json`（5,411 行）完整重复拷贝了 `baseline-cli-and-local.json`（3,863 行）、`baseline-gemini-subagents.json`（1,552 行）和 `optimized-*.json` 的长文本记录。

---

### 2. Batch 8 逐文件审计台账（32 files）

#### 2.1 顶层运维与实机验收脚本（`apps/agent-host/scripts/*.ts`，19 files）

##### `apps/agent-host/scripts/benchmark-task-journal.ts`
- **行数**：46 | **职责**：测量 `AgentTaskKernel` 在不同历史任务规模（0/24/100）下的重开耗时、SQLite 心跳读写 P50/P95 及兼容 JSON 镜像写放大。 | **使用状态**：`UNUSED`（未接入任何 `package.json` 脚本或 CI）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/benchmark-task-journal.ts:32-38`：直接在运行时猴子补丁篡改全局 `fs.rename` 与 `fs.readFile` 来统计 I/O，脆弱且依赖内部实现文件名 `${task.id}.json`。建议在 `package.json` 注册为 `bench:kernel` 并改用 `TaskStore` 观测钩子。

##### `apps/agent-host/scripts/check-identity.ts`
- **行数**：18 | **职责**：根 `package.json` `pnpm auth:check` CLI 入口，校验统一身份 OIDC 配置与社交渠道就绪态。 | **使用状态**：`ACTIVE`（根 `package.json` 引用）
- **评估**：参数校验严格，错误输出不回显输入路径或密钥，符合安全运维要求。

##### `apps/agent-host/scripts/init-identity-deployment.ts`
- **行数**：10 | **职责**：根 `package.json` `pnpm auth:identity:init` CLI 入口，调用 `provisionIdentityDeployment` 生成新部署目录配置。 | **使用状态**：`ACTIVE`（根 `package.json` 引用）
- **评估**：极简 CLI 包装器，失败时明确提示 `existingDataReplaced: false`。

##### `apps/agent-host/scripts/inventory-voice-qa-audio.ts`
- **行数**：19 | **职责**：调用 macOS 系统 TTS（`/usr/bin/say` + `/usr/bin/afconvert`）离线合成 16kHz 单声道 WAV 测试语音供语音盘点 QA 脚本使用。 | **使用状态**：`ACTIVE`（被同目录 `verify-inventory-speech-samples.ts` 与 `verify-inventory-ui.ts` 导入，无生产代码引用）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/inventory-voice-qa-audio.ts:9-10`：硬编码 macOS 专属二进制 `/usr/bin/say`（`-v Tingting` 中文语音包在未安装中文语音的英文 macOS CI runner 上亦不存在）与 `/usr/bin/afconvert`，Linux/Windows 无法运行。应改为提交一份 3 秒纯合成开源 WAV 静态测试夹具。

##### `apps/agent-host/scripts/verify-capability-live.ts`
- **行数**：141 | **职责**：启动真实本地回环 `createAgentServer` 与本地 Ollama `gemma4:e2b-it-qat`，端到端验收能力合成、M2 证据核查、人工纠偏提案与简历采用/撤销闭环。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-capability-live.ts:11,139-140`：在非 `--serve` 模式下退出时从未调用 `rm(directory, { recursive: true, force: true })` 清理 `os.tmpdir()` 下的 `betterme-capability-live-*` 临时目录。
  - `apps/agent-host/scripts/verify-capability-live.ts:50`：默认依赖本地私有 Ollama 环境及 `gemma4:e2b-it-qat` 模型标签。

##### `apps/agent-host/scripts/verify-casdoor-live.ts`
- **行数**：89 | **职责**：针对本机回环 Casdoor 实例验证多租户（Alice/Bob）OIDC PKCE 登录、记录隔离、并发任务与登出重登隔离性。 | **使用状态**：`ACTIVE`（`apps/agent-host/package.json` 脚本引用，但**当前已损坏**）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-casdoor-live.ts:71-72`：**[P1 验收脚本已因接口废弃 100% 报错失效]** 脚本向 `/api/v1/agent/understanding/sessions/${session.id}/turns` 发送 `POST` 并断言 `status === 202`；但 `src/understanding/http.ts:170` 已将该端点永久改为返回 `410 project_understanding_moved_to_tasks`，导致本脚本运行时必定断言失败！应迁移至 `/api/v1/agent/tasks` 接口。
  - `apps/agent-host/scripts/verify-casdoor-live.ts:12,15,83,86-89`：第 12 行硬编码 macOS 路径 `Library/Application Support/BetterMe/agent/oidc.json`；且 `finally` 块未删除 `betterme-real-casdoor-test-*` 临时目录（其中第 83 行还写入了 `fixture-credentials.json`）。

##### `apps/agent-host/scripts/verify-identity-compose.ts`
- **行数**：33 | **职责**：调用 `docker compose config --format json` 静态校验应用与 Casdoor 独立 Compose 编排文件的环境变量、回环端口绑定与 Secret 零泄露。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **评估**：`finally` 正确清理临时目录，异常分支不打印渲染后的敏感配置，建议接入 CI 静态检查。

##### `apps/agent-host/scripts/verify-identity-deployment.ts`
- **行数**：62 | **职责**：拉起全新一次性 Casdoor 进程，端到端验收 `provisionIdentityDeployment`、`checkIdentityDeployment`、账号注册、本地账号显式绑定（`link`）与复登同 `ownerId`。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **评估**：进程清理与临时目录回收完整；第 28 行手工把 `bootstrap.ts` 生成的 `httpaddr = 0.0.0.0` 替换为 `127.0.0.1`，侧面印证了 `src/identity/bootstrap.ts:37` 默认绑定 `0.0.0.0` 的隐患。

##### `apps/agent-host/scripts/verify-inventory-speech-samples.ts`
- **行数**：74 | **职责**：通过无头 Chrome 加载离线 Vosk WASM 中文语音模型，校验 5 句含否定词/数值合成语音的转写与复核标记定位。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-inventory-speech-samples.ts:10`：跨 workspace 相对路径直接导入前端私有源码 `../../web/src/lib/dictation-review.js`，破坏 monorepo 包边界。
  - `apps/agent-host/scripts/verify-inventory-speech-samples.ts:21,34,74`：硬编码 macOS Chrome 路径 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，且 `finally` 未删除 `betterme-speech-samples-*` 临时音频目录。

##### `apps/agent-host/scripts/verify-inventory-ui.ts`
- **行数**：284 | **职责**：同时驱动无头 Chrome（Web）与真实 Electron 桌面窗口（Desktop）执行履历盘点、离线语音按住说话、深色移动端视口、旧策略冲突拒绝与 JSON 备份导出的全链路 UI 验收。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-inventory-ui.ts:18,253,260-261,284`：硬编码 macOS Chrome 路径与 `../BetterMe.app/Contents/Resources/app/dist`，创建了 3 个 `mkdtemp` 临时目录（`dir`、`profile`、`qaRoot`）均未在成功退出时清理；第 275 行 `app.focus({ steal: true })` 在本机运行会强抢桌面焦点。

##### `apps/agent-host/scripts/verify-pdf-cloud-replay.ts`
- **行数**：54 | **职责**：拦截 `globalThis.fetch` 重放冻结的 9 条模型响应，验证 PDF2zh 云端通道请求头、单次授权上限与双语 PDF 产物页数。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-pdf-cloud-replay.ts:18,22-23,54`：**[依赖仓外未追踪私有路径]** 硬编码读取未纳入版本控制的本地文件 `output/translation-real/model-trace-1794624169566.ndjson` 以及仓外兄弟目录 `../.betterme-pdf2zh-runtime/...`，其他开发者克隆仓库后 100% 报 `ENOENT`；且 `finally` 未清理 `dir` 临时目录。

##### `apps/agent-host/scripts/verify-pdf-cloud-ui.ts`
- **行数**：124 | **职责**：在 Web 与 Electron 双端验证 PDF 云端翻译逐次勾选同意、API Key 零落盘（`localStorage` 不留存）及 POST 响应丢失后的只读对账恢复。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-pdf-cloud-ui.ts:17,113,116,124`：硬编码 macOS `/Applications/Google Chrome.app/...` 与 `../BetterMe.app/...`，且创建的 3 个 `mkdtemp` 目录在 `finally` 中未回收。

##### `apps/agent-host/scripts/verify-pdf2zh-bridge.ts`
- **行数**：89 | **职责**：离线预检 `pdf2zh-engine.ts` 内嵌 Python `BRIDGE` 脚本能否正确在 `finish` 事件及时退出（不挂死）并到达首次本地代理请求。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-pdf2zh-bridge.ts:16-18`：用脆弱的源码正则 `/const BRIDGE = PDF2ZH_PRIVATE_BOOTSTRAP \+ String\.raw\`([\s\S]*?)\`;\nfunction probe/` 从 `../src/growth/pdf2zh-engine.ts` 抠取 Python 字符串，只要源码格式化换行或改个相邻函数名即直接崩溃；应从 `pdf2zh-engine.ts` 显式导出桥接脚本构建函数供测试复用。

##### `apps/agent-host/scripts/verify-pdf2zh-runtime.ts`
- **行数**：60 | **职责**：利用 Python `sys.addaudithook` 与禁网 Socket 探针验证 `PDF2ZH_PRIVATE_BOOTSTRAP` 不会在宿主机真实 `$HOME` 创建配置目录。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **评估**：隔离性与断言设计非常严谨，`finally` 干净回收临时目录，建议收编进标准可选集成测试套件。

##### `apps/agent-host/scripts/verify-sandbox-coding.ts`
- **行数**：38 | **职责**：使用本机已安装 Ollama 模型对 `CodingTaskService` 执行双轮公开用例修复 + 盲测用例（`blindChecks`）后置防过拟合验收。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-sandbox-coding.ts:16-23`：受限于 `src/sandbox/coding-engine.ts:186` 硬编码私有 Ollama `0.40.15` 版本号，在标准官方 Ollama 环境下无法运行。

##### `apps/agent-host/scripts/verify-social-casdoor.ts`
- **行数**：65 | **职责**：使用临时自签证书和一次性 SQLite 库启动真实 Casdoor，验证 `SOCIAL_PROVIDERS` 目录探测与 OIDC `provider_hint` + PKCE S256 跳转地址。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **评估**：完全隔离本机账户目录，`finally` 终止子进程并删除临时目录，外部依赖 `openssl` CLI。

##### `apps/agent-host/scripts/verify-training-kits.ts`
- **行数**：299 | **职责**：针对 7 类能力训练目标（`studio`/`code`/`open`/`rewrite`/`dependency`/`canvas`/`concurrency`）调用本地模型端到端验收计划、构建、探索试错、首轮提交与隔天异构复测闭环。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/verify-training-kits.ts:39,53,163-164`：利用闭包外可变全局变量 `currentDesign` 从 `author.design` 钩子偷取内部 `StudioDesign` 来自动构造标准答案，耦合度较高；同时受 `coding-engine.ts:186` 私有 Ollama 版本号限制。

##### `apps/agent-host/scripts/verify-training-transfer.ts`
- **行数**：103 | **职责**：验收 `localTrainingAuthor.recommendTransfer` 在独立迁移、重复犯错、借助提示、代码补零及写作焦点句等 6 种对照历史下能否输出正确的 `extend`/`reinforce`/`verify` 方向与原句证据。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **评估**：对照用例覆盖全面，无磁盘残留。

##### `apps/agent-host/scripts/verify-training-writing.ts`
- **行数**：50 | **职责**：验收 `localTrainingAuthor.reviewWriting` 对 3 道中英文写作题能否精确引用原句且不在提示中直接替学习者写出改写答案。 | **使用状态**：`UNUSED`（未接入 `package.json`）
- **评估**：短小清晰，断言准确。

---

#### 2.2 求职策略基准评测与实验结果集（`apps/agent-host/scripts/career-strategy-benchmark/*`，13 files）

##### `apps/agent-host/scripts/career-strategy-benchmark/fixture.ts`
- **行数**：429 | **职责**：定义双轮上海外企求职策略评测的简历原文、`FactBase`、视图配置与 Gemini 黄金参考答案。 | **使用状态**：`ACTIVE`（被同目录 `harness.ts`、`run-benchmark.ts`、`score-subagents.ts` 导入，生产零引用）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/fixture.ts:17-27,48-90,138-292,324`：**[P0 真实候选人姓名、私人会话 URL 与敏感履历泄露]** 第 24 行注释直接暴露真实 PDF 文件名 `zhanghaidong-software engineer.pdf`（含真实姓名拼音），第 324 行暴露真实 Gemini App 会话 URL `https://gemini.google.com/app/417314fa848528f2`，配合全文未脱敏的真实雇主全称、精确月份、院校、开源仓库与被辞退细节，开源前必须**彻底替换为 100% 虚构合成人物/虚构企业夹具并清洗 Git 历史**！

##### `apps/agent-host/scripts/career-strategy-benchmark/harness.ts`
- **行数**：197 | **职责**：构造对照组（Arm A 裸提示词）与实验组（Arm B0/B1/C BetterMe `FreeChatTask` JSON 信封协议）提示词包并解析回复卡片。 | **使用状态**：`ACTIVE`（同目录评测脚本内部引用）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/harness.ts:10`：跨应用直接相对路径导入 `../../../web/src/lib/resume-agent-context.js`，破坏前后端包隔离（应将通用简历上下文投影抽至 `@better-me/core` 或领域插件包）。

##### `apps/agent-host/scripts/career-strategy-benchmark/rubric.ts`
- **行数**：344 | **职责**：实现 D1–D6 六维度 100 分制正则量化评分器与虚构学历/名企/百分比幻觉硬门禁。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`RubricCriterionResult`、`DimensionScore`、`BenchmarkTranscriptInput` 仅内部使用）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/rubric.ts:145-293`：所有评分项高度绑定这唯一一份 `.NET` 工控转上海外企样本（硬编码检测 `新松`、`大界`、`冠鸿`、`SIDEA-Agent`、`InvestBrain`、`18K`、`圣诞`/`春节` 等词），不具备跨岗位/跨行业泛化评测能力，更直接诱发了生产 `src/kernel/free-chat.ts` 对本题库的反向硬编码过拟合。

##### `apps/agent-host/scripts/career-strategy-benchmark/run-benchmark.ts`
- **行数**：375 | **职责**：并发驱动本机 `claude` CLI（Opus/Sonnet/Haiku）与本地 Ollama `gemma4:e2b-it-qat` 执行双轮实验并将结果写入 `results/*.json`。 | **使用状态**：`ACTIVE`（评测入口脚本，未接入 `package.json`）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/run-benchmark.ts:47`：**[硬编码作者本机私有路径]** `spawn("<USER_HOME>/.local/bin/claude", args, ...)` 硬编码了开发者个人 macOS 用户名路径，在其他任何机器上运行必报 `ENOENT`；且未像 `src/understanding/native-provider.ts:44` 那样隔离 `HOME` / `CLAUDE_CONFIG_DIR` 环境变量。

##### `apps/agent-host/scripts/career-strategy-benchmark/score-subagents.ts`
- **行数**：176 | **职责**：从开发者本机 Antigravity IDE 日志目录读取子代理实验会话记录，统一打分并合并输出 `full-experiment-summary.json`。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`scoreSubagentList` 仅自执行块调用）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/score-subagents.ts:11,19-29,35`：**[硬编码作者个人 IDE 私有目录与会话 ID]** 硬编码 `BRAIN_ROOT = "<USER_HOME>/.gemini/antigravity/brain"` 与 6 个仅存在于作者本机磁盘的 `transcript_full.jsonl` 会话 UUID，外部环境 100% 不可复现，不应放入开源产品仓库。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/baseline-all-merged.json`
- **行数**：5,411 | **职责**：合并保存基线阶段 Claude CLI、本地 Ollama 与 Gemini 子代理共 13 组实验的完整双轮原始输出与评分明细（428.4 KB）。 | **使用状态**：`UNUSED`（没有任何脚本读取该文件，甚至 `score-subagents.ts:134-153` 合并时也未使用它，属纯冗余实验快照）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/baseline-all-merged.json:80,90,320,3870,4257`：与 `baseline-cli-and-local.json`、`full-experiment-summary.json` 100% 重复存储多份真实雇主/项目离职对话长文本。
- **大文件拆分与处置方案（5,411 行 -> 移出 Git 源码树 + 结构化摘要拆分）**：
  1. 将 `scripts/career-strategy-benchmark/results/*.json` 原始长对话全量转储加入 `.gitignore`，从开源仓库历史中彻底移除含真实个人履历轨迹的大体积实验快照。
  2. 若需保留虚构合成基准的回归基线，仅保留不含模型原文长文本的轻量指标汇总表 `benchmarks/career-strategy/expected-scores.json`（<100 行），原始长输出按运行批次写入本地忽略目录 `output/benchmarks/<run-id>/`。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/baseline-cli-and-local.json`
- **行数**：3,863 | **职责**：保存基线阶段（Arm A / B1 / B0）Claude Opus/Sonnet/Haiku 与本地 `gemma4:e2b-it-qat` 共 9 组双轮完整输出与打分（266.6 KB）。 | **使用状态**：`UNUSED`（仅作为 `score-subagents.ts:134` 本地一次性汇总的磁盘中间产物）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/baseline-cli-and-local.json:80,90,320`：包含基于未脱敏雇主/项目时间线生成的 9 组完整求职与背调长文，且全部记录在 `baseline-all-merged.json` 与 `full-experiment-summary.json` 中被重复拷贝了 3 遍。
- **大文件拆分与处置方案（3,863 行）**：同上，从 Git 跟踪中移除原始长文本中间产物并加入 `.gitignore`；由 `run-benchmark.ts` 运行时动态输出至仓外/忽略的 `output/benchmarks/` 目录。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/baseline-gemini-subagents.json`
- **行数**：1,552 | **职责**：保存基线阶段 Gemini 子代理 4 组实验（Arm A / Arm B1）的双轮完整文本与评分（154.4 KB）。 | **使用状态**：`UNUSED`（一次性实验中间产物）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/baseline-gemini-subagents.json:8,10,91`：同样包含基于真实前雇主（新松、上海大界）及真实项目名称生成的长篇背调对话，且被 `full-experiment-summary.json` 完整重复收录。
- **大文件拆分与处置方案（1,552 行）**：从 Git 仓库移除并加入 `.gitignore`，不再将依赖开发者本机 `.gemini/antigravity/brain` 提取的中间产物提交入库。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/full-experiment-summary.json`
- **行数**：7,733 | **职责**：汇总全部 19 组实验（基线 13 组 + 提示词过拟合后 Arm C 6 组）与黄金参考的完整双轮文本及逐项评分（602.0 KB）。 | **使用状态**：`UNUSED`（无任何生产或测试代码读取）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/full-experiment-summary.json:1-7733`：**[全分片最大冗余静态转储 + 过拟合铁证]** 单文件 602 KB / 7,733 行完整复刻了前序各 JSON 的全部模型回复文本（含 136 处“新松”、21 处“上海大界”、77 处“SIDEA-Agent”）；且第 5600–7733 行清晰记录了将评分题眼塞入 `src/chat/instructions.ts:10-25`（经生产 `src/kernel/free-chat.ts:3,41` 注入）后 `gemini-4-hydrogen-tiered-xhigh` 拿到 `100/100` 满分的过拟合结果。
- **大文件拆分与处置方案（7,733 行）**：
  1. 立即从源码仓删除该 602 KB 全量拼接文件并配置 `.gitignore` 忽略 `results/*.json`。
  2. 将脱敏重构后的多领域通用基准评测报告提炼为独立文档或轻量分数断言表（每个模型一行指标，控制在 120 行以内），杜绝多份大 JSON 交叉冗余存储。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/optimized-cli-and-local.json`
- **行数**：1,928 | **职责**：保存 Arm C 优化后 Claude Opus/Sonnet/Haiku 与 `gemma4:e2b-it-qat` 共 4 组双轮完整回复与评分（121.8 KB）。 | **使用状态**：`UNUSED`（一次性实验中间产物）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/optimized-cli-and-local.json:80,90,320`：与 `full-experiment-summary.json` 完全重复，且内含真实雇主与离职时间线长文。
- **大文件拆分与处置方案（1,928 行）**：从 Git 仓库移除并加入 `.gitignore`，统一写入本地未追踪 `output/benchmarks/`。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/optimized-gemini-subagents.json`
- **行数**：778 | **职责**：保存 Arm C 优化后 Gemini 子代理 2 组实验（98 分与 100 分）的双轮回复与评分（71.5 KB）。 | **使用状态**：`UNUSED`（一次性实验中间产物）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/optimized-gemini-subagents.json:8,10`：与 `full-experiment-summary.json` 完全重复，内含真实个人履历背景长文本。
- **大文件拆分与处置方案（778 行）**：从 Git 仓库移除并加入 `.gitignore`。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/subagent-arm-c-turn1.json`
- **行数**：14 | **职责**：单行超长字符串转储的 Arm A 与 Arm C 第 1 轮完整输入提示词包（70.3 KB）。 | **使用状态**：`UNUSED`（`run-benchmark.ts` `dump-prompts` 模式导出的一次性提示词转储）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/subagent-arm-c-turn1.json:4-5,10-11`：单文件 14 行却高达 70.3 KB，把 `systemInstruction`、`userPrompt` 与二者拼接后的 `combinedSinglePrompt` 在同文件内重复存了两遍，且完整包含未脱敏雇主简历与过拟合后的 `src/chat/instructions.ts:10-25`（经 `free-chat.ts:41` 组装）巨型提示词。应随 `results/` 一并移出 Git。

##### `apps/agent-host/scripts/career-strategy-benchmark/results/subagent-turn1-prompts.json`
- **行数**：14 | **职责**：单行超长字符串转储的 Arm A 与旧版 Arm B 第 1 轮完整输入提示词包（47.4 KB）。 | **使用状态**：`UNUSED`（连生成它的代码分支都已被 `subagent-arm-c-turn1.json` 覆盖替代的陈旧转储）
- **关键缺陷与行号**：
  - `apps/agent-host/scripts/career-strategy-benchmark/results/subagent-turn1-prompts.json:4-5,8-11`：47.4 KB 已淘汰的旧版 `armBT1` 提示词历史残留文件，应直接删除。


---

## Batch 9 阶段总结：测试套件、浏览器验收桩与测试夹具（`tests/**`，197 文件 / 37,481 行）

### 1. 设计意图 vs 实际实现落差
- **设计意图**：围绕 `agent-host` 的身份会话租约、根任务预算账本（Root Ledger）、沙盒工具资格审查、隐私出境门禁、多账号池与桌面硬件桥接提供零外部网络依赖、多租户隔离且确定性可复现的自动化回归套件。
- **实际实现落差**：
  1. **100% 脱离 TypeScript 编译器静态检查（0% `tsc` 覆盖）**：`apps/agent-host/tsconfig.json:8` 仅配置 `"include": ["src"]`，且 `apps/agent-host/package.json:15` 通过 `"test": "tsx --test tests/*.test.ts"` 直接用 `tsx` 剥离类型运行测试。全部 `197` 个测试与夹具文件（`37,481` 行）从未经过 `tsc --noEmit` 类型校验，导致大量 `as never`（如 `new MemorySaver() as never`）、`.ts` 源码扩展名直接导入（`tests/agent-safety-regressions.test.ts:10-16`、`tests/project-quote-review.test.ts:144`、`tests/understanding-evidence.test.ts:6`、`tests/understanding-native-provider.test.ts:9,14`、`tests/understanding-service.test.ts:7-8`、`tests/usage-meter.test.ts:6`）以及跨应用/跨包相对路径直穿 `src/`（`../../web/src/*`、`../../job-service/src/*`、`../../../packages/*/src/*`）长期逃逸编译期检查。
  2. **非递归单层 Glob 锁死 181 个平铺文件并孤立 7 个验收桩**：`apps/agent-host/package.json:15` 硬编码单层通配符 `tests/*.test.ts`，迫使 `174` 个测试文件与 `7` 个非 `.test.ts` 宿主脚本全部堆砌在扁平 `tests/` 根目录（合计 `181` 个顶层文件），无法按 `kernel/`、`studio/`、`growth/`、`sources/`、`hardware/` 分层组织；同时 `career-studio-browser-host.ts`、`career-task-browser-host.ts`、`chatgpt-browser-host.ts`、`identity-browser-host.ts`、`native-installed.acceptance.ts`、`sandbox-coding-browser-host.ts`、`understanding-browser-host.ts` 共 `7` 个文件在全仓无任何自动化脚本或 CI 调用入口。
  3. **测试断言反向锁死私有未发布 Ollama 分支（`0.40.15`/`0.40.16`）与分裂协议**：`tests/career-privacy-ollama-limits.test.ts:8,40-48`、`tests/sandbox-coding-engine.test.ts:23,31,43-58`、`tests/training-kits.test.ts:315,447,531` 与 `tests/fixtures/training-ollama.ts:8,14` 显式断言标准版本号报错且仅接受私有版本号 `"0.40.15"`/`"0.40.16"` 及 `:local` 模型后缀；然而同目录下的 `tests/remote-sources-security.test.ts:342` 却对 `createLocalOllamaVerifier` 模拟真实社区风格版本号 `"0.15.2"`——用单元测试自身证实了仓内两套互斥 Ollama 版本宇宙并存的分裂现状。
  4. **测试断言将生产计费丢单与单租户盲区“合法化”**：
     - `tests/domain-evals.test.ts:266-275,606-613` 显式断言带 LLM Judge 的评测用例 `cost.inputTokens === 100`（仅含被测模型 Token，把 Judge 消耗的 `400` 输入 Token 排除在 `summary.totalCostUsd` 之外），直接把 `src/evals/runner.ts:201-204,240` 丢弃 100% 裁判成本的计费缺陷固化成了“回归通过条件”。
     - `tests/remote-sources-e2e.test.ts:545-547` 注释声称模拟 Day 2 离线删除远端裸仓，但实际漏写 `await rm(publicRepo.bareDir, ...)`，导致 `resume_tailor` 离线重验分支从未真正断网测试。
     - `tests/cua-driver.test.ts:297-386` 全程仅注册单一 `owner-1` 测 HTTP 路由，掩盖了 `src/cua-driver/service.ts` 跨租户共享单例 MCP 守护进程与无租约门禁的高危隔离漏洞。

### 2. 测试资源泄漏、并发竞态与开源卫生问题汇总
- **真实临时目录（`os.tmpdir()`）与 SQLite 句柄泄漏**：
  - `12` 个文件创建 `mkdtemp` 临时目录后完全遗漏 `rm(..., { recursive: true, force: true })`：`tests/antigravity-acp.test.ts:972,1024-1026`、`tests/remote-sources-adapters.test.ts:170,174`、`tests/resume-candidate-attribution.test.ts:53,77,114`（漏删 3 处）、`tests/resume-candidate-bound.test.ts:34`、`tests/resume-candidate-contract.test.ts:26,93,113,128,145`（漏删 5 处）、`tests/resume-candidate-coverage.test.ts:68,89,127`（漏删 3 处）、`tests/resume-text-boundaries.test.ts:15`、`tests/resume-text-http.test.ts:15`，以及 5 个浏览器验收桩（`career-studio-browser-host.ts:12`、`career-task-browser-host.ts:13`、`chatgpt-browser-host.ts:12`、`identity-browser-host.ts:8`、`understanding-browser-host.ts:12`）；其中 `chatgpt-browser-host.ts:33` 因同时省略 `identityDirectory` 与 `runsDirectory`，启动时直接污染仓库默认 `.agent-memory/accounts-v1` 目录（`src/server.ts:314,317-320`）。
  - `tests/remediation-security-egress.test.ts:496`、`tests/remote-sources-http.test.ts:13` 与 `tests/agent-plans.test.ts:11-21` 在 `rm(dir)` 前未关闭 `SqliteSaver` / `AgentPlansService` SQLite 连接，在 Windows / 严格文件锁环境下会导致清理失败或句柄残留。
- **固定端口冲突、二次 `listen` 与真实时钟脆弱断言**：
  - `tests/server.test.ts:17,151` 硬编码固定端口 `5199` 与 `5200`（而非 `port: 0`），并发跑测易触发 `EADDRINUSE`。
  - `tests/multi-account-hub.test.ts:690,707` 对已在 `createAgentServer` 内部调用 `server.listen` 的实例重复调用第二次 `server.listen(0, "127.0.0.1")`。
  - `tests/round2-perf-telemetry.test.ts:116-129` 在顶层执行 `400ms` 睡眠 + `120ms` `while (Date.now() < busyUntil) {}` 同步空转烧 CPU，并断言 `idle.p50Ms < 10`；`tests/device-mirror.test.ts:714-1488` 含 12+ 处 `setTimeout(10..60)` 盲等流同步；`tests/antigravity-acp.test.ts:1016-1023` 断言 `elapsedMs < 80`。
- **个人路径与真实身份残留（开源阻断项）**：
  - `tests/career-studio-browser-host.ts:16` 硬编码开发者本机绝对路径 `careerVorkBinary: "<USER_HOME>/.local/lib/vork/vork"`。
  - `tests/local-repo-harvester.test.ts:88-89`、`tests/remote-sources-adapters.test.ts:68-88,133,159,214,273`、`tests/remote-sources-e2e.test.ts:220`、`tests/remote-sources-http.test.ts:28-35,78,90,103,133`、`tests/remote-sources-security.test.ts:42,58,74` 硬编码个人账号 `nanfengovo` / `Feng Nan` / `workspace-feng`；`tests/free-chat-task.test.ts:315,325,328` 在模拟 `strategy_briefing` JSON 转义修复样本时复用了基准测试候选人画像细节（`Male \| Age: 24`、`90 天无差旅外企方案`、`18K+`）。

### 3. 目录重组建议（通用桌面 Agent OS 测试分层）
1. 将 `apps/agent-host/package.json:15` 改为递归分层执行（如 `node --import tsx --test "tests/**/*.test.ts"`），并新增 `apps/agent-host/tsconfig.test.json`（`extends: "./tsconfig.json"`, `"include": ["src", "tests", "scripts"]`）接入根 `typecheck` 与 `eslint`。
2. 将顶层 `181` 个平铺文件按子域迁入 `tests/{kernel,studio,growth,sources,identity,runtimes,hardware,evals,sandbox}/`，将 `8` 个 `>=600` 行巨型测试文件拆分为单一职责模块，清理或归档 `6` 个无引用的 `*-browser-host.ts` 手工桩，并将 `native-installed.acceptance.ts` 挂载到显式 `test:acceptance:native` 脚本。

---

### Batch 9 逐文件审计台账（Part 1：`#1`–`#105`）

##### `apps/agent-host/tests/account-dispatch.test.ts`
- **行数**：213 | **职责**：验证 `AccountModelBudget` 与 `AgentTaskKernel` 在多任务并发下的账号级收尾调用预留（closing hold）、暂停释放、429 冷却持久化与跨租户账号配额隔离。 | **使用状态**：`ACTIVE`（由 `pnpm --filter @better-me/agent-host test` 执行）
- **目录位置评估**：平铺在 `tests/` 根目录；应迁入 `tests/kernel/account-dispatch.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/account-dispatch.test.ts:1-213`：受 `apps/agent-host/tsconfig.json:8`（仅含 `src`）影响未纳入 `tsc` 检查；多处单行高密度压缩代码（单行 >220 字符）降低了状态机断言可读性。建议纳入 `tsconfig.test.json` 并统一格式化。

##### `apps/agent-host/tests/agent-context-integrity.test.ts`
- **行数**：61 | **职责**：验证材料默认全量无损读取、Codex 多段完整消息拼接与启动期禁用辅助工具告警过滤及证据检索不截断长记录。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/agent-context-integrity.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-context-integrity.test.ts:9-60`：将 `kernel/context.js` 与 `native-tools/adapters.js` 两类无关子系统的回归断言混在同一小文件中；建议将 Codex 流解析断言并入 `tests/runtimes/native-account-tools.test.ts`。

##### `apps/agent-host/tests/agent-plans.test.ts`
- **行数**：505 | **职责**：验证通用多领域 `AgentPlansService` 与排期编译器（80% 容量红线、截止期漂移、滚动重排、乐观锁 CAS、跨 owner 隔离）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/plans/agent-plans.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-plans.test.ts:11-21`：`after()` 钩子直接 `fs.rm(tempDir)` 删除测试目录，但从未对创建的多个 `AgentPlansService` 实例调用 `service.close()` 释放底层 `node:sqlite` `DatabaseSync` 文件句柄。应在 `afterEach`/`t.after` 中先关闭所有 `AgentPlansService` 实例再删目录。

##### `apps/agent-host/tests/agent-routing.test.ts`
- **行数**：158 | **职责**：验证 `AgentRouting` 只读状态查询、自动路由跳过未授权/冷却候选、禁止静默使用 API Key 及登录态订阅优先策略。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/agent-routing.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-routing.test.ts:135-145`：使用真实墙钟 `setTimeout` 保护异步派发等待，未覆盖 Antigravity 多账号池加入路由候选后的跨协议优先级排序。建议补充 `antigravity` + `chatgpt` + `native` 三方混合路由单测。

##### `apps/agent-host/tests/agent-runtime-restart.test.ts`
- **行数**：254 | **职责**：通过真实子进程重启验证 `resume_tailor` 在宿主进程退出与恢复期间保留工具检查点、证据引用与计费账本。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/agent-runtime-restart.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-runtime-restart.test.ts:15-16`：跨包越界相对导入仓根评测脚本与黄金样本 `../../../evals/resume-quality/runtime-quality.mjs` 及 `warehouse-replay-v1.json`，使核心内核重启回归强耦合外部简历评测目录。应改为包内自包含合成夹具。

##### `apps/agent-host/tests/agent-safety-regressions.test.ts`
- **行数**：148 | **职责**：覆盖旧版 `RunManager`、`RuntimeRegistry`、`WorkerAdapter`、LangGraph 工作流与 `opportunities` 工具适配的 10 项安全边界回归。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runs/agent-safety-regressions.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-safety-regressions.test.ts:10-16`：全部 7 条本地/跨包导入均硬编码 `.ts` 扩展名（含跨包直穿源码 `../../../packages/opportunities/src/tools.ts`），绕过包导出边界且无法在编译产物模式下运行。应改为 `@better-me/opportunities` 包导入与 `.js` 规范路径。

##### `apps/agent-host/tests/agent-task-kernel.test.ts`
- **行数**：323 | **职责**：验证 `AgentTaskKernel` 作用域工具暴露、游标分页、CRLF 精确偏移、排序段落全量落盘、中断恢复与幂等性。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/agent-task-kernel.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-task-kernel.test.ts:27-323`：全部用例围绕求职/简历任务类型（`resume_tailor`）构造，缺少非求职通用桌面 Agent 任务的内核契约基准用例。

##### `apps/agent-host/tests/agent-task-tools.test.ts`
- **行数**：240 | **职责**：验证内核能力发现（capability discovery）、显式已安装工具版本授权、缺失材料防御与根预算/账号可用性联动。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/agent-task-tools.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/agent-task-tools.test.ts:19-240`：大量单行压缩辅助函数与内联 JSON 拼接，未纳入 `tsc` 静态检查。

##### `apps/agent-host/tests/antigravity-acp.test.ts`
- **行数**：1,027 | **职责**：测试 `AntigravityAcpClient`/`AntigravityAcpService` 参数校验、>140KB JSON-RPC 分帧、自动拒绝权限请求、HTTP+SSE 多轮断点续传、私有源出境拦截与 SWR 模型目录缓存。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应拆分为共享 Mock 夹具与 `tests/runtimes/antigravity-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/antigravity-acp.test.ts:972,1024-1026`：**[临时目录泄漏]** 第 4 个测试创建 `mkdtemp(path.join(os.tmpdir(), "betterme-antigravity-swr-"))`，但 `finally`（`L1024-1026`）仅调用 `service.dispose()` 而漏写 `await rm(tempDir, { recursive: true, force: true })`，每次跑测永久残留临时目录。
  - `apps/agent-host/tests/antigravity-acp.test.ts:1016-1023`：依赖真实墙钟耗时断言 `assert.ok(elapsedMs < 80)` 与 `setTimeout(320)` 等待后台 SWR 刷新，在高负载 CI 机器上存在偶发抖动风险。
- **大文件拆分方案（1,027 行 -> 3 个模块）**：
  1. `tests/fixtures/antigravity-acp-mock.ts`（`L1-472`）：抽离模拟 ACP JSON-RPC 子进程与帧构造器。
  2. `tests/runtimes/antigravity-acp-client-swr.test.ts`（`L473-549`、`L971-1027`）：客户端参数安全校验、权限拒绝与 SWR 目录缓存测试（补齐 `rm(tempDir)` 与虚拟时钟）。
  3. `tests/runtimes/antigravity-acp-http-egress.test.ts`（`L550-970`）：HTTP 路由、多轮 SSE 游标回放与私有源出境拦截端到端测试。

##### `apps/agent-host/tests/app-builder.test.ts`
- **行数**：88 | **职责**：验证微应用 `package.json` 依赖白名单、隔离构建容器 `--internal` 无网计划及 QuickJS 转换函数沙盒校验。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sandbox/app-builder.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/app-builder.test.ts:36-53`：仅对 `createIsolatedBuildContainerPlan` 返回的 CLI 数组做纯字符串断言，未覆盖 `src/sandbox/app-builder.ts` 容器构建失败时的进程超时回收分支。

##### `apps/agent-host/tests/builtin-idp.test.ts`
- **行数**：214 | **职责**：验证零配置内置 OIDC Broker（`BuiltinIdpService`）支持微信/QQ/GitHub/Google 四通道模拟登录、PKCE 交换及按渠道隔离保存档案卡。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/builtin-idp.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/builtin-idp.test.ts:12-128`：断言锁死 `@better-me/agent-contracts` 的固定四社交通道（含国内微信/QQ），未测试自定义企业 OIDC 渠道扩展场景。

##### `apps/agent-host/tests/capability-adoption-http.test.ts`
- **行数**：81 | **职责**：验证已审阅能力构建产物的认证 HTTP 采纳（adopt）与撤销（undo）路由及跨租户隔离。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-adoption-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-adoption-http.test.ts:78-79`：`server.close()` 后硬编码 `await new Promise(resolve => setTimeout(resolve, 100))` 盲等后台异步写入落盘再执行 `rm(directory)`，说明 `CapabilityService` 在 HTTP 关闭路径缺少确定性的 `drain()` 等待钩子。

##### `apps/agent-host/tests/capability-adoption.test.ts`
- **行数**：181 | **职责**：验证 `CapabilityService` 预览只读性、显式采纳/撤销、预览取消使旧授权失效、源撤权阻断迟到采纳等状态机边界。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-adoption.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-adoption.test.ts:18-32`：多处单行压缩状态轮询辅助函数，建议抽取至 `tests/fixtures/capability-source.ts` 共享。

##### `apps/agent-host/tests/capability-crash.test.ts`
- **行数**：36 | **职责**：派生子进程模拟硬崩溃（SIGKILL/exit），验证文件锁租约释放与重启后能力状态安全恢复。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-crash.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-crash.test.ts:15-26`：通过 `node --import tsx -e` 内联拼接源码路径启动子进程，依赖工作目录与 `tsx` 加载器可用性。

##### `apps/agent-host/tests/capability-evidence.test.ts`
- **行数**：117 | **职责**：验证二次业务任务复用已合格工具、证据扩展不绕过原始范围、输入指纹变更阻断迟到结果及多任务共享单次构建。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-evidence.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-evidence.test.ts:15-22`：与 `capability-loop.test.ts`、`capability-handoff.test.ts` 重复定义高度相似的临时目录与 `CapabilityService` 装配脚手架。

##### `apps/agent-host/tests/capability-handoff.test.ts`
- **行数**：129 | **职责**：验证工作区证据逐项审阅回执、并发审阅冲突保护、撤权后迟到命令拦截及保存失败不签发回执。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-handoff.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-handoff.test.ts:13-24`：重复定义 `fixture` 脚手架且未纳入 `tsc` 编译检查。

##### `apps/agent-host/tests/capability-http.test.ts`
- **行数**：135 | **职责**：验证 `/api/v1/agent/capabilities/*` 路由对 A/B 双账号同名操作的完全隔离及工作区命令 HTTP 鉴权。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-http.test.ts:75,132`：两处 `finally` 均硬编码 `setTimeout(resolve, 100)` 等待后台任务落盘后再 `rm(directory)`，存在慢盘 CI 竞争 `ENOTEMPTY`/`EBUSY` 风险。

##### `apps/agent-host/tests/capability-loop.test.ts`
- **行数**：118 | **职责**：验证首次合格生成工具私有落盘、并发同构任务单飞合并构建、不合格候选拦截与撤权边界。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（测试本身 `ACTIVE`，但 `L11,19,21` 导出的 `fixture`、`request`、`access` 在全仓无任何外部导入者）
- **目录位置评估**：应迁入 `tests/capabilities/capability-loop.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-loop.test.ts:11,19,21`：在 `.test.ts` 文件中导出 `fixture`、`request`、`access` 却未被 `capability-*.test.ts` 复用（其余文件各自复制了一份），应移除无用 `export` 或真正下沉至 `tests/fixtures/capability-source.ts`。

##### `apps/agent-host/tests/capability-recovery.test.ts`
- **行数**：91 | **职责**：验证 7 种能力评估结果分类、落盘失败不伪报完成、单写者锁及环境/实现变更使旧产物失效。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-recovery.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-recovery.test.ts:14-91`：单行密集断言且未覆盖跨平台 Windows 锁路径降级分支。

##### `apps/agent-host/tests/capability-sandbox.test.ts`
- **行数**：41 | **职责**：验证 `executeTransform` 在每次调用新建的 QuickJS 隔离上下文中运行、阻断宿主探测、限制死循环/内存爆炸/超大输出并支持 `AbortSignal` 中断。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-sandbox.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-sandbox.test.ts:26`：用 `setTimeout(() => abort.abort(), 50)` 测试死循环中断，慢速机器若 QuickJS 初始化超过 50ms 会退化为测到预取消（pre-aborted）而非运行中中断。

##### `apps/agent-host/tests/capability-verification.test.ts`
- **行数**：30 | **职责**：验证岗位采集转换结果校验器对命名空间冲突、重复 ID、伪造字段与篡改需求的拦截。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/capabilities/capability-verification.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/capability-verification.test.ts:8-30`：被测模块 `src/capabilities/verification.ts` 本身与求职岗位 schema（`board-v1`/`jobId`）强耦合，测试亦仅覆盖招聘采集场景。

##### `apps/agent-host/tests/career-candidate-twin.test.ts`
- **行数**：89 | **职责**：验证候选人数字分身胶囊（Candidate Twin）仅发布显式勾选片段、精确哈希预览门禁、禁止将自述升级为已核实证据及抽取式问答。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-candidate-twin.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-candidate-twin.test.ts:3-4`：同一模块 `../src/candidate-twin/index.js` 分两行重复导入（值导入与类型导入未合并），未接入 ESLint `import/no-duplicates`。

##### `apps/agent-host/tests/career-chatgpt-http.test.ts`
- **行数**：90 | **职责**：验证认证 ChatGPT 任务通过 HTTP 共享 owner 根账本、加密凭据且不在任务归档中落盘 OAuth Token。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/career-chatgpt-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-chatgpt-http.test.ts:40`：`createAgentServer` 使用 `new MemorySaver() as never` 强转绕过类型不兼容。

##### `apps/agent-host/tests/career-chatgpt-runtime.test.ts`
- **行数**：153 | **职责**：验证显式绑定的 ChatGPT 账号发送完整协议提示词、刷新后保持账号绑定指纹、保留超长/未完成输出及撤权阻断。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/career-chatgpt-runtime.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-chatgpt-runtime.test.ts:18-26`：仅模拟单账号 `ChatGptPlanService`，未覆盖多 profile 并发切换时的 token 刷新竞争。

##### `apps/agent-host/tests/career-decision-quality.test.ts`
- **行数**：250 | **职责**：验证求职决策状态机反馈精度、收尾调用保护、基于实测延迟拒绝超预算探索及证据排序。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/career-decision-quality.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-decision-quality.test.ts:25-250`：10 组测试各自新建 `AgentTaskKernel` 与临时目录，单行超长辅助函数难以维护。

##### `apps/agent-host/tests/career-final-export-http.test.ts`
- **行数**：58 | **职责**：验证简历终版导出 HTTP 路由绑定精确字节哈希、拒绝伪造 base64/越权会话/失效身份并正确报告渲染器未配置。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-final-export-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-final-export-http.test.ts:16-35`：手工搭建裸 `http.createServer` 包装子路由，未经过 `src/server.ts` 顶层 CORS 与全局请求体上限中间件联调。

##### `apps/agent-host/tests/career-final-export-renderer.test.ts`
- **行数**：96 | **职责**：验证终版 PDF/DOCX 渲染器单并发门禁、真实 OOXML ZIP 结构预检及阻断宏/OLE/外链注入。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-final-export-renderer.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-final-export-renderer.test.ts:95-96`：末尾异步超时测试单行塞入多重 Promise 与定时器回调，可读性差。

##### `apps/agent-host/tests/career-graph.test.ts`
- **行数**：32 | **职责**：测试遗留 LangGraph `buildCareerOrchestrator` 默认 worker 计划生成、审批前中断与拒绝时 fail-closed。 | **使用状态**：`ACTIVE`（但被测 `src/graphs/career/graph.ts` 已在 HTTP 层退役为 `410`）
- **目录位置评估**：应随遗留 LangGraph 执行图一并归档或迁入 `tests/legacy/career-graph.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-graph.test.ts:4-32`：持续维护已退役旧架构（LangGraph `career` 图）的正向执行测试，给维护者造成该图仍在生产服役的误导。

##### `apps/agent-host/tests/career-inventory-http.test.ts`
- **行数**：38 | **职责**：验证 `/api/v1/agent/career-inventory/*` 路由的 owner 隔离、只读恢复与版本绑定。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-inventory-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-inventory-http.test.ts:16`：同样使用 `new MemorySaver() as never` 绕过类型检查。

##### `apps/agent-host/tests/career-inventory.test.ts`
- **行数**：111 | **职责**：验证职业资产盘点工作区（`CareerInventoryWorkspace`）版本绑定、策略偏好排序与并发草稿 CAS 防覆盖。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-inventory.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-inventory.test.ts:12-111`：未覆盖 `@better-me/agent-contracts` `career-inventory.ts` 多匹配红线冲突（`matches.length > 1`）边界。

##### `apps/agent-host/tests/career-mcp-client-http.test.ts`
- **行数**：95 | **职责**：验证 Studio MCP 客户端 HTTP 路由对精确清单哈希审阅、禁止任意可执行文件、会话代际校验与重启恢复的约束。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-mcp-client-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-mcp-client-http.test.ts:19-45`：使用独立裸 `http.createServer` 而非 `createAgentServer` 测试，未覆盖宿主停机时活跃 MCP stdio 连接的统一清理。

##### `apps/agent-host/tests/career-mcp-protocol.test.ts`
- **行数**：157 | **职责**：使用官方 MCP SDK 验证 owner 作用域工具列表、令牌受众/会话代际绑定、StreamableHTTP 传输及撤权后迟到结果拦截。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-mcp-protocol.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-mcp-protocol.test.ts:31-157`：工具名与契约完全围绕求职胶囊问答设计，尚未抽象为通用桌面 Agent OS 的宿主资源授权 MCP 套件。

##### `apps/agent-host/tests/career-mcp-publication-provenance.test.ts`
- **行数**：55 | **职责**：验证 Studio 公开胶囊投影保留精确证据溯源与撤权状态。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-mcp-publication-provenance.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-mcp-publication-provenance.test.ts:18-55`：单测粒度过细（仅 1 个 `test`），可与 `career-mcp-twin-http.test.ts` 合并。

##### `apps/agent-host/tests/career-mcp-twin-http.test.ts`
- **行数**：85 | **职责**：验证公开数字分身与 MCP HTTP 端点从发布、片段问答、多租户公开标签路由到在线撤权的完整链路。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-mcp-twin-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-mcp-twin-http.test.ts:42-85`：未覆盖高并发公开访问下公网问答端点的速率限制（Rate Limit）缺失问题。

##### `apps/agent-host/tests/career-operator-config.test.ts`
- **行数**：97 | **职责**：验证运维级固定路径隐私配置（哈希固定、拒绝软链与非 0600 权限、stdio 构件审阅校验）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-operator-config.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-operator-config.test.ts:7-8`：重复两次导入 `../src/career-studio/operator-config.js`。

##### `apps/agent-host/tests/career-operator-provider.test.ts`
- **行数**：73 | **职责**：验证运维云端推理提供方默认关闭、精确回环端点校验、禁止原始代码/密钥直出与重定向拦截。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-operator-provider.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-operator-provider.test.ts:36-73`：回环 HTTP 模拟服务仅测试 IPv4 `127.0.0.1`，未覆盖 IPv6 `[::1]` 边界。

##### `apps/agent-host/tests/career-os-local-model.test.ts`
- **行数**：63 | **职责**：按环境变量启用的本地真机 Ollama + Git 证据采集 + 四角色委员会实测套件。 | **使用状态**：`ACTIVE`（默认因未设 `BETTERME_LIVE_LOCAL_MODEL=1` 全部 `skip`）
- **目录位置评估**：属于手工/真机验收测试，应迁入 `tests/acceptance/career-os-local-model.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-os-local-model.test.ts:15,25,50`：默认在常规 `pnpm test` 中静默跳过全部 2 个测试，且一旦开启真机运行即受 `local-ollama.ts` 私有 `0.40.15` 版本白名单阻断，社区标准 Ollama 永远无法跑通。

##### `apps/agent-host/tests/career-privacy-adapters.test.ts`
- **行数**：122 | **职责**：验证本地 Ollama 隐私完成适配器回环校验、禁止云端标签、中断丢弃迟到输出与版本白名单。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/privacy/career-privacy-adapters.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-privacy-adapters.test.ts:19`：**[开源阻断项固化]** Mock `/api/version` 硬编码返回私有版本号 `"0.40.15"` 并断言模型请求追加 `:local` 私有后缀。

##### `apps/agent-host/tests/career-privacy-http.test.ts`
- **行数**：140 | **职责**：验证 `/career-studio/privacy/*` HTTP 路由仅暴露脱敏元数据、持久化本地模型预览与重启使旧同意失效。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/privacy/career-privacy-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-privacy-http.test.ts:8-9,25`：`L8-9` 重复导入同一模块 `../src/career-studio/privacy-http.js`；`L25` 硬编码模拟私有 Ollama `"0.40.15"`。

##### `apps/agent-host/tests/career-privacy-ollama-limits.test.ts`
- **行数**：78 | **职责**：专门验证 `local-ollama.ts` 的上下文/生成上限、`length` 截断拒收与守护进程版本号白名单。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/privacy/career-privacy-ollama-limits.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-privacy-ollama-limits.test.ts:8,40-48`：**[P0 开源阻断锁死点]** `L42` 显式遍历 `["0.40.14", "0.39.999", "1.0.0", "0.40.15-rc.1"]` 断言拒绝，并在 `L47` 断言仅允许 `["0.40.15", "0.40.16", "0.41.0"]`——把拒绝一切上游官方 Ollama 发行版（当前官方为 `0.5.x`–`0.15.x`）的私有分支逻辑直接写死为强测试契约。开源前必须改为基于能力探测 + 模型 `digest` 固定，而非锁定未公开的私有版本号。

##### `apps/agent-host/tests/career-privacy-ollama-metadata.test.ts`
- **行数**：61 | **职责**：验证本地 Ollama 响应体在包含 >48KB 元数据或未请求 `thinking` 字段时的独立字节上限与 UTF-8 解码安全。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/privacy/career-privacy-ollama-metadata.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-privacy-ollama-metadata.test.ts:13`：同样硬编码模拟私有 Ollama `"0.40.15"`。

##### `apps/agent-host/tests/career-privacy-pipeline.test.ts`
- **行数**：246 | **职责**：验证隐私脱敏出境流水线（不可变脱敏载荷、精确哈希与字段级同意、任务/预算/会话绑定、接收端变更阻断）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/privacy/career-privacy-pipeline.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-privacy-pipeline.test.ts:5-6`：重复导入 `../src/privacy/index.js`；作为通用隐私出境管道测试却冠以 `career-` 前缀。

##### `apps/agent-host/tests/career-requirement-evidence-contracts.test.ts`
- **行数**：83 | **职责**：验证岗位要求与学习/练习独立证据绑定契约、旧版位置索引兼容及快照版本漂移检测。 | **使用状态**：`ACTIVE`
- **目录位置评估**：契约单测，应迁入 `packages/agent-contracts/tests/` 或 `tests/studio/`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-requirement-evidence-contracts.test.ts:1-83`：仅测 `@better-me/agent-contracts` 导出的纯函数，未涉及 `agent-host` 任何源码，放错包层级。

##### `apps/agent-host/tests/career-studio-architecture-publication.test.ts`
- **行数**：263 | **职责**：验证架构图工作台（Architecture Lab）保存、只读预览、精确哈希公开发布、禁止泄露私有源码片段及在线撤权。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-architecture-publication.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-architecture-publication.test.ts:14`：**[跨应用分层反转]** 后端 `agent-host` 测试通过相对路径直接导入前端源码 `../../web/src/lib/architecture-lab/index.ts`（且带 `.ts` 后缀）来校验架构图契约，破坏了前后端包隔离边界。应将该契约下沉至 `@better-me/agent-contracts`。

##### `apps/agent-host/tests/career-studio-architecture.test.ts`
- **行数**：170 | **职责**：验证架构图构件在 SQLite CAS 存储与 HTTP 下的历史版本恢复、跨 owner/会话/简历隔离及仅重读已完成委员会授权源码。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-architecture.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-architecture.test.ts:14-15`：**[跨应用分层反转]** 同样通过相对路径导入前端应用源码 `../../web/src/lib/architecture-lab/index.ts`。

##### `apps/agent-host/tests/career-studio-badge-metrics.test.ts`
- **行数**：155 | **职责**：验证工程徽章指标编译器对显式 Broker 句柄、LCOV 覆盖率报告与 Git 提交证据的精确哈希绑定与防篡改。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-badge-metrics.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-badge-metrics.test.ts:149-154`：手工拼写 `setTimeout` 超时竞速包装器而非使用 `node:test` 原生 `{ timeout }` 选项。

##### `apps/agent-host/tests/career-studio-badge.test.ts`
- **行数**：56 | **职责**：验证证据徽章回执确定性绑定、指标映射有界性、个人贡献证明门禁与渲染器不可用时的拒绝策略。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-badge.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-badge.test.ts:12-56`：无功能性缺陷，可与 `career-studio-badge-metrics.test.ts` 合并减少顶层碎片文件。

##### `apps/agent-host/tests/career-studio-browser-host.ts`
- **行数**：20 | **职责**：手工启动端口 `5279` 的 Career Studio 本地验收服务器桩。 | **使用状态**：`UNUSED`（全仓 0 引用，`package.json` 无脚本入口）
- **目录位置评估**：孤立手工脚本，应删除或移入 `scripts/dev/`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-browser-host.ts:16`：**[P0 开源阻断项：硬编码开发者私人绝对路径]** 直接写死 `careerVorkBinary: "<USER_HOME>/.local/lib/vork/vork"`，暴露作者本机用户名且在任何他人机器上均指向不存在路径。
  - `apps/agent-host/tests/career-studio-browser-host.ts:12-19`：固定端口 `5279`，且进程退出时从不关闭 `SqliteSaver` checkpointer（`L14`）或清理 `mkdtemp` 临时目录（`L12`）。建议直接删除该废弃桩文件。

##### `apps/agent-host/tests/career-studio-committee-model.test.ts`
- **行数**：152 | **职责**：验证本地委员会提示词与 Schema 分页保留已读引证、分离中英文抗辩字段并拦截捏造引证。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-committee-model.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-committee-model.test.ts:33-152`：紧密绑定中英双语简历审查角色，未抽象通用多角色评审协议。

##### `apps/agent-host/tests/career-studio-http.test.ts`
- **行数**：278 | **职责**：验证 `/api/v1/agent/career-studio/*` 上下文创建、内核委员会只读查询、检查点分叉回放（replay/fork）与精确版本反馈闭环。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-http.test.ts:107,231`：使用固定 `setTimeout(resolve, 25)` 盲等异步状态收敛。

##### `apps/agent-host/tests/career-studio-job-observations.test.ts`
- **行数**：86 | **职责**：验证岗位观测适配器保留完整原始文本、禁止猜测薪资区间并将真实刷新记录传入 `@better-me/core` 取证模拟。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-job-observations.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-job-observations.test.ts:24-86`：结构清晰，仅缺 `tsc` 编译检查覆盖。

##### `apps/agent-host/tests/career-studio-privacy-local.test.ts`
- **行数**：183 | **职责**：验证 Studio 本地隐私目录仅接纳已完成内核任务的授权源、本地脱敏与精确 digest 固定的 Ollama 嵌入调用。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/privacy/career-studio-privacy-local.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-privacy-local.test.ts:28`：硬编码模拟私有 Ollama 版本 `"0.40.15"`。

##### `apps/agent-host/tests/career-studio-public-sources.test.ts`
- **行数**：25 | **职责**：验证公开网页源抓取适配器绑定 URL/时间/哈希、拒绝携带凭据或跨域重定向。 | **使用状态**：`ACTIVE`（第 3 个 `LIVE` 用例默认跳过）
- **目录位置评估**：应迁入 `tests/studio/career-studio-public-sources.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-public-sources.test.ts:21-25`：内含直连公网 `example.com` 的 opt-in live 测试，宜与离线单测分离。

##### `apps/agent-host/tests/career-studio-replay-feedback.test.ts`
- **行数**：348 | **职责**：验证检查点回放与审阅规则旁路（sidecar）的冻结、回滚 ABA 防护、分叉隔离与并发 CAS 一致性。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-replay-feedback.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-replay-feedback.test.ts:1-348`：测试覆盖极其详尽，证明 `replay-feedback` 实际是通用 Agent Checkpoint Time-Travel 引擎，但被锁死在 `career-studio` 命名空间下。

##### `apps/agent-host/tests/career-studio-service.test.ts`
- **行数**：268 | **职责**：验证 `CareerStudio` 服务层上下文绑定、`EvidenceBroker` 边界、未确认个人贡献防晋升、取消/撤权阻断迟到写入。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-service.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-service.test.ts:65,122,150`：多处使用 `setTimeout(5..15)` 盲等后台任务落盘，而非等待显式内部队列 drain。

##### `apps/agent-host/tests/career-studio-storage.test.ts`
- **行数**：32 | **职责**：验证 `StudioStorage` SQLite 发布类型守卫与修订版本哈希完整性。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-storage.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-storage.test.ts:12-32`：体量极小（32 行），可并入 `career-studio-service.test.ts`。

##### `apps/agent-host/tests/career-studio-verified-jobs.test.ts`
- **行数**：110 | **职责**：验证 Studio 已核验岗位解析器仅通过固定回环路由读取 `job-service` 精确快照版本并拒绝篡改或未核验记录。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/career-studio-verified-jobs.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-studio-verified-jobs.test.ts:10-11`：**[跨服务源码越界导入]** 直接通过相对路径导入兄弟微服务私有源码 `../../job-service/src/repository.js` 与 `../../job-service/src/application.js`，违反微服务/包边界隔离原则。应通过契约 Mock 或 workspace 公开测试夹具解耦。

##### `apps/agent-host/tests/career-task-browser-host.ts`
- **行数**：66 | **职责**：手工启动静态 `../../web/dist` 与 `/api/v1/agent` 反向代理的浏览器联调宿主脚本。 | **使用状态**：`UNUSED`（全仓代码与 `package.json` 0 引用，仅历史报告 `docs/reports/unified-agent-kernel-2026-11-10.md` 提及）
- **目录位置评估**：孤立手工脚本，应删除或移入 `scripts/dev/`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-task-browser-host.ts:13,26,62-66`：启动时创建 `mkdtemp` 临时目录（`L13`），`SIGINT`/`SIGTERM` 退出处理（`L62-66`）未执行 `rm(directory)` 清理；且 `L26` 对静态路径仅用 `file.startsWith(webDist)` 判断前缀而未加 `path.sep` 边界（若同级存在 `dist-secret` 目录可被前缀绕过）。建议删除。

##### `apps/agent-host/tests/career-task-http.test.ts`
- **行数**：69 | **职责**：验证主求职任务 HTTP 启动与客户端断开连接解耦、显式暂停阻断迟到回复且不泄漏连接。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/career-task-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-task-http.test.ts:14-69`：整文件高度压缩为无空行长行风格（多行 >240 字符），调试困难。

##### `apps/agent-host/tests/career-task-runtime.test.ts`
- **行数**：512 | **职责**：全面验证 `createCareerTaskRuntimeResolver` 对本地 Ollama、云端 OpenAI/DeepSeek、ChatGPT 账号、Native CLI 与 Antigravity 的协议映射、计量、取消与输出预算门禁（30 个用例）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/career-task-runtime.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-task-runtime.test.ts:487-511`：`L487` 创建的 `directory = await mkdtemp(...)` 在该测试块结束时**未调用 `rm(directory)` 清理**（前 3 处 `mkdtemp` 均有 `rm`，唯独最后一处遗漏！）。应在 `t.after` 或 `finally` 补齐清理。

##### `apps/agent-host/tests/career-task.test.ts`
- **行数**：154 | **职责**：验证 `AgentTaskKernel` 观察岗位与简历、提问补充、单步硬预算上限、会话撤权阻断迟到结果及死锁模型超时中止。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/career-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-task.test.ts:15-154`：单字母变量（`s`、`t`、`c`、`m`）与超长单行密集拼接，维护可读性较差。

##### `apps/agent-host/tests/career-training-http.test.ts`
- **行数**：209 | **职责**：验证训练推荐 HTTP 请求中途断开传播 `AbortSignal`，以及选定 JD 要求经沙盒训练、独立复测到重启持久化的端到端证据闭环。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/career-training-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/career-training-http.test.ts:29,115,180`：三次启动 `createAgentServer` 均用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/chat.test.ts`
- **行数**：382 | **职责**：验证遗留/过渡期 `ChatService` 不擅自调用徽章工具或捏造卡片、不截断上下文、遵守证据优先编辑原则及 Vork 渲染安全回退。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/chat/chat.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/chat.test.ts:37-382`：覆盖了过渡期 `src/chat/chat-service.ts`，与新内核 `free-chat-task.test.ts` 存在大量平行的编辑守则断言，反映出双轨对话栈尚未收敛。

##### `apps/agent-host/tests/chatgpt-browser-host.ts`
- **行数**：39 | **职责**：手工在固定端口 `5207` 启动注入模拟 OpenID 提供方的 ChatGPT 浏览器验收桩。 | **使用状态**：`UNUSED`（全仓代码与 `package.json` 0 引用，仅历史报告提及）
- **目录位置评估**：孤立手工脚本，应删除。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/chatgpt-browser-host.ts:12,33-39`：**[污染仓库默认状态目录 + 临时目录泄漏]** `L33-36` 调用 `createAgentServer` 时**既未传 `identityDirectory` 也未传 `runsDirectory`**，根据 `src/server.ts:314,317-320` 会直接在仓库默认 `.agent-memory/` 下创建或改写 `accounts-v1` 与 `model-pricing.sqlite`！同时退出时既不调用 `service.dispose()` 也不清理 `L12` 的 `mkdtemp` 目录。应删除或补齐隔离目录。

##### `apps/agent-host/tests/chatgpt-http.test.ts`
- **行数**：134 | **职责**：验证 `/api/v1/agent/chatgpt/*` OAuth 登录鉴权、跨 owner 隔离、驱动动态理解与求职任务、移除账号同步吊销活跃会话及容器环境阻断。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/chatgpt-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/chatgpt-http.test.ts:25-33`：测试依赖于 `src/server.ts:393` 的单租户特判（`opts.chatGptService && owners.size === 0 ? opts.chatGptService : chatGpt`），第一位注册用户拿到注入 fixture，第二位用户静默落入新建空目录实例。

##### `apps/agent-host/tests/chatgpt-plan.test.ts`
- **行数**：226 | **职责**：验证 `ChatGptPlanService` OAuth PKCE、RS256 签名 ID Token 校验、AES-256-GCM 凭据加密、state/nonce/issuer 防伪、超时与并发刷新保护。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/chatgpt-plan.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/chatgpt-plan.test.ts:1-226`：协议覆盖扎实，但未测试 `packages/siwc-local` 非商用许可证替代方案下的纯自定义 OAuth 适配接口。

##### `apps/agent-host/tests/coach-guidance-task.test.ts`
- **行数**：62 | **职责**：验证 `coach_guidance` 六种辅导模式（analysis/resume/plan/review/drill/interview）作为冻结内核任务的输入保真、修复预算与超大输出私有归档。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/coach-guidance-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/coach-guidance-task.test.ts:15-62`：高度压缩单行代码风格，建议格式化并纳入 `tsc`。

##### `apps/agent-host/tests/cua-driver.test.ts`
- **行数**：387 | **职责**：验证 `CuaDriverService` 与 `/api/v1/agent/cua-driver/*` 路由对未安装探测、MCP JSON Schema 清洗、同意门禁、动作预算上限与安全错误脱敏的处理。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/hardware/cua-driver.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/cua-driver.test.ts:297-386`：**[高危测试盲区 + 资源未关闭]** HTTP 端到端测试全程只注册单个 `owner-1`，从未测试 `owner-2` 并发访问时 `src/cua-driver/service.ts` 跨租户共享同一个 MCP 守护进程与活跃桌面会话的 P0 隔离漏洞；且 `finally`（`L381-385`）仅关闭 HTTP `server` 而漏调 `await svc.close()` 终止模拟 MCP 子进程！

##### `apps/agent-host/tests/deepseek-model.test.ts`
- **行数**：127 | **职责**：验证 DeepSeek 模型 `thinking` 推理参数映射、快速模式剥离无关字段、SDK 错误脱敏分类与 `/api/v1/agent/models` 探测鉴权。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/deepseek-model.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/deepseek-model.test.ts:106-126`：仅测试了 DeepSeek 官方 `baseUrl`，未覆盖自托管 OpenAI 兼容网关托管 DeepSeek R1/V3 时的参数降级兼容性。

##### `apps/agent-host/tests/device-mirror.test.ts`
- **行数**：1,537 | **职责**：验证 macOS iOS USB 设备解析与序列号脱敏、Android `adb`/scrcpy 3.x & 4.1 视频解复用与二进制控制编码、Retina `0x04` PNG 优先背压流、指针合并、双 TCP 隧道清理及 RFC 6455 WS 一次性票据升级。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应拆分为 `tests/hardware/device-mirror-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/device-mirror.test.ts:714,873,881,886,899,901,981,1023,1037,1067,1070,1488`：包含 12 处以上硬编码 `setTimeout(10..60)` 盲等异步 Socket/子进程帧到达，在高负载机器上易产生时序抖动。
  - `apps/agent-host/tests/device-mirror.test.ts:1082-1537`：HTTP/WS 鉴权测试未验证两个不同认证账号同时请求同一物理手机镜像流时的互斥租约抢占（印证 `src/device-mirror/service.ts` 缺乏 `ownerId` 设备锁）。
- **大文件拆分方案（1,537 行 -> 4 个模块）**：
  1. `tests/hardware/device-mirror-parsers-wire.test.ts`（`L1-397`）：iOS `system_profiler` 解析与 Android `adb`/scrcpy 3.x/4.1 协议编解码单测。
  2. `tests/hardware/device-mirror-ios-engine.test.ts`（`L398-916`）：USB 缓存、非 macOS 降级、Retina PNG/H.264 背压与指针合并测试。
  3. `tests/hardware/device-mirror-android-session.test.ts`（`L917-1081`）：scrcpy 推送、端口转发、双 TCP 隧道与退出清理测试。
  4. `tests/hardware/device-mirror-http-ws.test.ts`（`L1082-1537`）：HTTP 路由、30s 一次性 WS 票据、Origin 校验与多租户设备锁回归测试。

##### `apps/agent-host/tests/domain-evals.test.ts`
- **行数**：682 | **职责**：验证离线 Meta-Eval 33 组黄金样本与 68 组失败夹具、SQLite `0o600` 评测库脱敏、多通道 Runner、`kernel_e2e` 轨迹计量、`diffEvalRuns` 及 `/api/v1/agent/evals/*` HTTP 路由。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应拆分为 `tests/evals/domain-evals-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/domain-evals.test.ts:256-275,587-617`：**[反向固化生产计费丢单 Bug]** 在测试独立计量的 LLM Judge 时，显式断言 `judgedRun!.cases[0]!.cost.inputTokens === 100` 且总成本仅统计被测模型（将 Judge 消耗的 `400` input tokens / `80` output tokens 彻底丢弃），把 `src/evals/runner.ts:201-204,240` 漏记裁判 Token 与美元成本的缺陷固化为了测试预期！应改为分离记录 `targetCost` 与 `judgeCost` 并汇总入 `totalCostUsd`。
  - `apps/agent-host/tests/domain-evals.test.ts:443,470-492,623`：通过猴子补丁篡改全局 `http.Server.prototype.listen` 并直接向 `server.listeners("request")[0]!` 注入残缺的伪造 `req`/`res` 对象，绕过了真实 Node HTTP 解析器与 Socket 生命周期。
- **大文件拆分方案（682 行 -> 3 个模块）**：
  1. `tests/evals/domain-evals-meta-and-runner.test.ts`（`L1-276`）：提示词同构性、Meta-Eval 黄金/失败门禁、SQLite 存储与多通道执行器测试。
  2. `tests/evals/domain-evals-kernel-trajectories.test.ts`（`L277-436`）：`kernel_e2e` 多轮轨迹计量、中途失败保留与 `diffEvalRuns` 报告对比。
  3. `tests/evals/domain-evals-http-and-judge.test.ts`（`L437-682`）：真实回环 HTTP `/evals/*` 鉴权/同意/SSRF/单飞锁与 Judge 独立计费汇总测试（移除 `Server.prototype.listen` 猴子补丁）。

##### `apps/agent-host/tests/eval-rubric-judge.test.ts`
- **行数**：47 | **职责**：验证 `rubric-judge` 不裁剪原文、按模型家族标记同源偏见风险（self-preference risk）及解析评分契约。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/evals/eval-rubric-judge.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/eval-rubric-judge.test.ts:19-38`：仅覆盖主流云厂商前缀，未测试开源本地模型（Qwen/Llama/DeepSeek 本地量化版）互评时的同源家族识别。

##### `apps/agent-host/tests/eval-semantic-gate.test.ts`
- **行数**：34 | **职责**：验证评测硬门禁集成 `SemanticVerifier` 时能检出事实矛盾并保留证据引文。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/evals/eval-semantic-gate.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/eval-semantic-gate.test.ts:11-34`：仅 1 个最小正向拦截用例，可并入 `domain-evals-meta-and-runner.test.ts`。

##### `apps/agent-host/tests/evidence-harvester-git.test.ts`
- **行数**：218 | **职责**：在真实临时 Git 仓库上验证 `GitEvidenceSource` 根提交读取、增删改差异追踪、拒绝软链/二进制/敏感文件及精确 commit 校验。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/evidence-harvester-git.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/evidence-harvester-git.test.ts:12-218`：每次用例串行 `execFile("git", ...)` 初始化多个仓库，耗时偏高；可共享只读基准裸仓加速。

##### `apps/agent-host/tests/evidence-harvester-service.test.ts`
- **行数**：223 | **职责**：验证本地 Git 证据采集服务从真实提交、本地候选提议、人工审阅、SQLite 账本容量回滚到撤权中断的完整生命周期。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/evidence-harvester-service.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/evidence-harvester-service.test.ts:106,168`：通过 `t.mock.method(GitEvidenceSource.prototype, "capture", ...)` 修改原型方法模拟阻塞，若并发子测试共享原型会产生串扰。

##### `apps/agent-host/tests/evidence-retrieval.test.ts`
- **行数**：218 | **职责**：验证本地 BM25 与版本化余弦混合检索、无损段落切分（保留 CRLF 与超长行）及预算填充。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/evidence-retrieval.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/evidence-retrieval.test.ts:21-29`：检索词法分词回退用例聚焦于 `C#/.NET` 与中文简历短语，缺少多语言及非技术领域长文档检索基准。

##### `apps/agent-host/tests/experience-refine-task.test.ts`
- **行数**：118 | **职责**：验证 `experience_refine` 冻结原始字段、追问澄清、共享工具预算重验确认项目上下文及 `length` 截断暂停恢复。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/experience-refine-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/experience-refine-task.test.ts:104-117`：**[临时目录泄漏]** 第 5 个测试（`L104`）调用 `const dir = await mkdtemp(...)` 创建临时目录，测试末尾仅调用 `await reopened.close()`（`L117`）而漏写 `await rm(dir, { recursive: true, force: true })`！

##### `apps/agent-host/tests/free-chat-task-http.test.ts`
- **行数**：52 | **职责**：验证 `/api/v1/agent/tasks` 统一认证入口执行 `free_chat` 任务、流式状态轮询与暂停阻断迟到输出。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/free-chat-task-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/free-chat-task-http.test.ts:51`：`finally` 中在 `server.close` 后加 `await delay(20)` 再删目录，整文件为单行密集压缩格式。

##### `apps/agent-host/tests/free-chat-task.test.ts`
- **行数**：333 | **职责**：验证 `free_chat` 原生内核任务多模态图片无损透传、完整历史与修复记录保留、锚点越权拦截及职业策略提示词约束。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/free-chat-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/free-chat-task.test.ts:315,325,328`：**[模拟样本耦合基准测试真实候选人画像]** 在测试 `repairFreeChatJsonEnvelope` 修复 Markdown 表格非法反斜杠转义（`\|`）时，模拟返回的 `strategy_briefing` JSON 载荷直接复用了 `scripts/career-strategy-benchmark/fixture.ts` 候选人画像细节（`Male \| Age: 24`、`90 天无差旅外企方案`、`18K+`、`协商一致解除`），应替换为纯虚构合成样本。

##### `apps/agent-host/tests/git-root-portability.test.ts`
- **行数**：26 | **职责**：验证 Git 根目录比对在 Windows 大小写/盘符规范化与跨平台路径下的可移植性。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/git-root-portability.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/git-root-portability.test.ts:12-26`：仅 26 行单测，可直接并入 `evidence-harvester-git.test.ts`。

##### `apps/agent-host/tests/growth-journey-http.test.ts`
- **行数**：154 | **职责**：验证 `/api/v1/agent/growth/*` 成长旅程路由的 owner 隔离、只读查询不触发推理及练习检查点跨重启保留。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/growth-journey-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/growth-journey-http.test.ts:37,85`：同样使用 `new MemorySaver() as never` 绕过类型校验。

##### `apps/agent-host/tests/growth-journey.test.ts`
- **行数**：229 | **职责**：验证 `GrowthService` 目标创建、练习代码冻结、仅接纳已验证检查点及撤权会话/异主隔离。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/growth-journey.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/growth-journey.test.ts:11-229`：8 组测试各自重复构造 `AgentTaskKernel` + `GrowthService` 脚手架，可抽取公共 helper。

##### `apps/agent-host/tests/growth-practice-task.test.ts`
- **行数**：488 | **职责**：验证 `growth_practice` 内核任务从恢复、未知查找结果阻断、验证进程崩溃保留账本到关联计划归档后只读保留的 13 项边界。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/growth-practice-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/growth-practice-task.test.ts:163`：子进程崩溃测试内嵌 `setTimeout(()=>process.exit(19),500)` 固定半秒延迟，拖慢单测耗时。

##### `apps/agent-host/tests/growth-route-boundary.test.ts`
- **行数**：42 | **职责**：验证通用 `/tasks` 求职路由拒绝直接创建内部专用 `growth_practice` 任务种类。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/growth-route-boundary.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/growth-route-boundary.test.ts:13-42`：可并入 `growth-journey-http.test.ts`。

##### `apps/agent-host/tests/identity-bootstrap.test.ts`
- **行数**：57 | **职责**：验证运维身份引导文件必须位于仓库外私有路径（`0o600`）且部署自检准确区分本地、不可用与已就绪 OIDC 状态。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/identity-bootstrap.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/identity-bootstrap.test.ts:12-57`：覆盖完整，仅缺 `tsc` 编译检查。

##### `apps/agent-host/tests/identity-browser-host.ts`
- **行数**：19 | **职责**：手工在固定端口 `5329` 启动身份认证浏览器联调宿主桩。 | **使用状态**：`UNUSED`（全仓 0 引用，`package.json` 无脚本入口）
- **目录位置评估**：孤立手工脚本，应删除。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/identity-browser-host.ts:8-19`：硬编码固定端口 `5329`，且退出处理（`L19`）仅关闭 `server` 而不删除 `L8` 创建的 `mkdtemp` 临时目录。建议删除。

##### `apps/agent-host/tests/identity-concurrency.test.ts`
- **行数**：139 | **职责**：验证同一 owner 并发同键写入、只读并发不互相阻塞及多项目理解任务乱序完成时的租户/会话隔离。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/identity-concurrency.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/identity-concurrency.test.ts:19`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/identity-deployment.test.ts`
- **行数**：52 | **职责**：验证本地模式不读取外部 OIDC 密钥、旧版私有配置兼容、HTTPS 回调推导与损坏配置的固定诊断码。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/identity-deployment.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/identity-deployment.test.ts:8-52`：可与 `identity-bootstrap.test.ts` 合并为统一部署配置测试套件。

##### `apps/agent-host/tests/identity-http.test.ts`
- **行数**：215 | **职责**：验证 A/B 双账号在私有记录、源码授权、模型凭据与任务上的端到端 HTTP 隔离，以及登出排空（drain）与会话过期清理。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/identity-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/identity-http.test.ts:15-129`：仅验证了纳入 `makeOwner` 管理的子系统（`records`/`understanding`/`chatgpt`/`tasks`/`capabilities`），未将后来新增的 `/cua-driver/*`、`/phone-use/*`、`/device-mirror/*` 纳入双账号 A/B 越权矩阵测试，导致新增硬件子系统的单租户全局状态逃过回归。应在 `identity-http.test.ts` 建立统一的“全路由多租户越权扫描矩阵”。

##### `apps/agent-host/tests/jd-intake-task.test.ts`
- **行数**：48 | **职责**：验证 `jd_intake` 保留完整冻结岗位原文、拦截捏造字段或错误 UTF-16 偏移、暂停保留未完成输出与超大报文私有归档。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/jd-intake-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/jd-intake-task.test.ts:15-48`：单行高密度压缩代码，未纳入 `tsc`。

##### `apps/agent-host/tests/jd-match-graph.test.ts`
- **行数**：115 | **职责**：测试遗留 LangGraph `buildJdMatchWorkflow` 的 JD 结构化、提案生成、审批中断与恢复。 | **使用状态**：`ACTIVE`（但对应 HTTP 执行入口已在 `legacy-http.ts` 退役为 `410`）
- **目录位置评估**：应迁入 `tests/legacy/jd-match-graph.test.ts` 或随旧图清理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/jd-match-graph.test.ts:60-115`：维护已退役的旧版 LangGraph `jd-match` 工作流，与现役 `jd-match-task.test.ts` 双轨并存。

##### `apps/agent-host/tests/jd-match-task.test.ts`
- **行数**：209 | **职责**：验证现役内核 `jd_match` 冻结全部材料、本地要求拆解、已审阅陈述分页引证、Top-K 检索保真与收尾调用保护。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/jd-match-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/jd-match-task.test.ts:21-209`：大量单行压缩语句与硬编码 `delay(15)` 等待取消收敛。

##### `apps/agent-host/tests/jd-ocr-task.test.ts`
- **行数**：100 | **职责**：验证 `jd_ocr` 最多 6 张图片 / 24 MiB 载荷保真、重复/超限清单拦截、每次发送前重验私有图片哈希与手动恢复。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/jd-ocr-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/jd-ocr-task.test.ts:18-38`：在单测中每次动态分配 24 MiB Buffer 并做 Base64 编码与 JSON 落盘，内存峰值较高。

##### `apps/agent-host/tests/job-search-comparison-contract.test.ts`
- **行数**：55 | **职责**：验证单次岗位对比模型协议仅授予比较输出权限且纳入根任务账本计费。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/job-search-comparison-contract.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/job-search-comparison-contract.test.ts:19-55`：可与 `job-search-comparison.test.ts` 合并。

##### `apps/agent-host/tests/job-search-comparison.test.ts`
- **行数**：48 | **职责**：验证 QuickJS 沙盒内执行模型生成的岗位排序比较器不遗漏、不重复、不篡改原始岗位记录。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/job-search-comparison.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/job-search-comparison.test.ts:10-48`：无明显缺陷。

##### `apps/agent-host/tests/job-search-preview.test.ts`
- **行数**：137 | **职责**：验证岗位搜索条件预览在 QuickJS 沙盒与监控评估器间的一致性、否定词/远程办公语义区分及 HTTP 并发单飞限制。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/job-search-preview.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/job-search-preview.test.ts:17-100`：硬编码中文求职城市/远程词表预期，未覆盖英文国际岗位描述场景。

##### `apps/agent-host/tests/learning-materials-http.test.ts`
- **行数**：64 | **职责**：验证导入学习文本不可变哈希、跨 owner 隔离与删除保护。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/learning-materials-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-materials-http.test.ts:14`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/learning-path.test.ts`
- **行数**：62 | **职责**：验证绑定原文段落的学习作答在重启后恢复且读取不触发模型推理。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/learning-path.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-path.test.ts:10-62`：单测覆盖较薄（仅 1 个用例），与 `learning-review.test.ts` 职责重叠。

##### `apps/agent-host/tests/learning-pdf-paths.test.ts`
- **行数**：18 | **职责**：验证 PDF.js CMap 与标准字体目录路径以尾斜杠结尾并指向真实存在目录。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应并入 `tests/growth/learning-pdf.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-pdf-paths.test.ts:1-18`：18 行超微文件，应与 `learning-pdf.test.ts` 合并减少顶层文件碎片。

##### `apps/agent-host/tests/learning-pdf.test.ts`
- **行数**：35 | **职责**：使用 `tests/fixtures/learning/*.pdf` 验证中文 PDF 逐页段落提取、扫描页拒伪成功与双栏人工核对标记。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/learning-pdf.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-pdf.test.ts:9-35`：设计干净，无网络或系统字体依赖。

##### `apps/agent-host/tests/learning-review.test.ts`
- **行数**：145 | **职责**：验证到期独立复测对账、补充材料衍生新练习、未知段落结果保留及学习任务共享根预算。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/learning-review.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-review.test.ts:18-145`：正常清理资源，仅缺 `tsc` 类型覆盖。

##### `apps/agent-host/tests/learning-translation-http.test.ts`
- **行数**：245 | **职责**：验证 `/api/v1/agent/growth/learning/materials/:id/translations/*` PDF 双语转换鉴权、源版本绑定、云端显式同意与本地引擎禁止隐式安装。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/learning-translation-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-translation-http.test.ts:30,131`：使用 `new MemorySaver() as never` 及 `delay(20)` 轮询。

##### `apps/agent-host/tests/learning-translations.test.ts`
- **行数**：417 | **职责**：验证 PDF 翻译作业单次启动、取消、宿主中断保留预扣配额、转换器重试前置计费及草稿未审阅隔离。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/learning-translations.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/learning-translations.test.ts:11-417`：覆盖详尽，无资源泄漏。

##### `apps/agent-host/tests/legacy-inference-retirement.test.ts`
- **行数**：84 | **职责**：验证全部 7 条已退役旧推理路由（`/runs`、`/chat`、`/understanding/sessions/:id/turns` 等）在解析/派发前即返回 `410`，且 `server.close` 排空活跃任务写队列。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/legacy-inference-retirement.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/legacy-inference-retirement.test.ts:30-64`：明确锁死了 `/understanding/sessions/:id/turns` 返回 `410`，然而同包 `package.json:16` 的 `"test:casdoor:live"`（`scripts/verify-casdoor-live.ts:71-72`）却仍在调用该 `410` 退役端点——证明 `scripts/` 未被纳入退役同步校验。

##### `apps/agent-host/tests/local-mcp-server.test.ts`
- **行数**：203 | **职责**：通过真实 stdio 子进程拉起 `src/career-mcp/local-stdio-server.ts`，验证默认 PII 脱敏（遮蔽手机/邮箱/雇主）及仅返回当前有效已审阅陈述。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/local-mcp-server.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/local-mcp-server.test.ts:22-171`：通过 `--import tsx` 启动真实 Node 子进程跑完整 MCP 握手，验证扎实，但未测试超大存储文件下 stdio 内存上限。

### Batch 9 逐文件审计台账（Part 2：`#106`–`#197`）

##### `apps/agent-host/tests/local-repo-harvester.test.ts`
- **行数**：108 | **职责**：验证 `scanLocalProjectDirectory` 本地代码仓库只读指纹扫描、目录越界阻断与 `checkPublicResumeLinks` 私网/回环 SSRF 拦截。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/local-repo-harvester.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/local-repo-harvester.test.ts:88-89`：**[个人身份残留]** 公开链接核验断言中硬编码作者个人 GitHub 仓库地址 `"https://github.com/nanfengovo/Industrial-Storage-Manager"` 与 `"https://github.com/nanfengovo/private-repo"`。开源发布前应替换为中立虚构域名/组织（如 `https://github.com/example-org/sample-repo`）。

##### `apps/agent-host/tests/metered-adapters.test.ts`
- **行数**：105 | **职责**：验证 `meteredLocalOllamaClient`、`meteredTrainingAuthor` 等包装器准确向 `ModelUsageMeter` 上报调用次数、失败率与 Token 用量。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/metered-adapters.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/metered-adapters.test.ts:13-105`：未覆盖 `cua-driver` Gemini 循环与 `evals` LLM Judge 绕过计量包装器的盲区。

##### `apps/agent-host/tests/mock-interview-task-http.test.ts`
- **行数**：47 | **职责**：验证 `mock_interview` 通过认证 `/tasks` HTTP 接口挂载到已有父任务根账本并执行多轮问答。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/mock-interview-task-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/mock-interview-task-http.test.ts:14-47`：整文件单行高密度压缩格式，且使用 `new MemorySaver() as never`（`L18`）。

##### `apps/agent-host/tests/mock-interview-task.test.ts`
- **行数**：203 | **职责**：验证模拟面试子任务冻结父级 `jd_match` 证据快照、拒接错误父任务种类、自适应推迟昂贵证据读取及引文防篡改。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/mock-interview-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/mock-interview-task.test.ts:24-203`：聚焦技术求职面试单域，未抽离通用“基于证据文档的苏格拉底式考核/问答（Socratic Viva）”内核模板。

##### `apps/agent-host/tests/multi-account-hub.test.ts`
- **行数**：938 | **职责**：验证 Antigravity `agy_*` 槽位 `--gemini-dir` 穿越防护与 429 冷却、`NativeAccountTools` `acct_*` 多账号凭据隔离与 `--model`/`--effort` 透传、`IsolatedNativeProcess` 保留 429 错误码及 HTTP 多账号绑定。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应拆分为共享夹具与 `tests/runtimes/*-multi-account.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/multi-account-hub.test.ts:690,707`：**[对已监听 Server 重复调用 `listen()`]** `createAgentServer(...)`（`L690`）内部在返回前已执行 `server.listen(opts.port, opts.host)`（见 `src/server.ts` 末尾），而 `L707` 又对该 `server` 再次调用 `server.listen(0, "127.0.0.1")`！这依赖 Node 特定内部时序未抛 `ERR_SERVER_ALREADY_LISTEN`，属于脆弱反模式。应直接 `await once(server, "listening")`。
- **大文件拆分方案（938 行 -> 4 个模块）**：
  1. `tests/fixtures/multi-account-mocks.ts`（`L1-259`）：多账号 ACP 与 Native CLI 模拟运行器夹具。
  2. `tests/runtimes/antigravity-multi-account.test.ts`（`L260-403`）：Antigravity 槽位目录穿越拦截、配额档位隔离与 429 冷却。
  3. `tests/runtimes/native-tools-multi-account.test.ts`（`L404-653`）：Native CLI `acct_*` 凭据隔离、参数映射与 `IsolatedNativeProcess` 429 透传。
  4. `tests/runtimes/multi-account-hub-http.test.ts`（`L654-938`）：HTTP 多账号路由、加密模型/档位任务绑定与用量汇总测试（修复二次 `server.listen`）。

##### `apps/agent-host/tests/native-account-tools.test.ts`
- **行数**：346 | **职责**：验证 `NativeAccountTools` 跨平台隔离边界（Windows PowerShell `PSMODULEPATH` 剥离、macOS `sandbox-exec` 配置、回环代理 SSRF 防护、单次无状态推理与登出清理）共 20 个用例。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/native-account-tools.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/native-account-tools.test.ts:39-346`：高密度单行压缩语句较多；对 Linux `bwrap` 缺失时的退化行为仅做静态拒绝校验，未覆盖容器内嵌套沙盒场景。

##### `apps/agent-host/tests/native-installed.acceptance.ts`
- **行数**：219 | **职责**：在 macOS 真机上使用 `sandbox-exec`、`/usr/bin/openssl` 自签证书与本机已安装的真实 CLI（Codex/Claude/Gemini/OpenCode）验证进程元数据、文件与网络沙盒隔离。 | **使用状态**：`UNUSED`（被 `package.json:15` `tests/*.test.ts` 排除，且全仓无 npm 脚本调用，仅两份历史报告提及）
- **目录位置评估**：应迁入 `tests/acceptance/native-installed.acceptance.ts` 并在 `package.json` 暴露显式手工验收命令。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/native-installed.acceptance.ts:25,28`：仅支持 `darwin`（`skip: process.platform !== "darwin"`）且硬编码依赖 `/usr/bin/openssl`；因无任何 `package.json` 脚本入口，长期处于无人运行的漂移风险中。

##### `apps/agent-host/tests/native-tools-http.test.ts`
- **行数**：176 | **职责**：验证 `/api/v1/agent/native-tools/*` 的真实多租户归属隔离、登出与撤权即时终止活跃原生 CLI 轮次及设备码登录单飞去重。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/native-tools-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/native-tools-http.test.ts:23`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/oidc-http.test.ts`
- **行数**：95 | **职责**：验证外部 OIDC 登录回调对真实签名 JWT、PKCE `code_verifier`、浏览器会话 Cookie 与跨站状态防伪的端到端 HTTP 处理。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/oidc-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/oidc-http.test.ts:44`：使用 `new MemorySaver() as never`；未测试 OIDC JWKS 密钥轮换（key rotation）缓存失效重试。

##### `apps/agent-host/tests/oidc-identity.test.ts`
- **行数**：30 | **职责**：验证 `IdentityService` 基于已核验 `(issuer, subject)` 映射稳定内部 `principal.id` 且隔离不同 issuer 的同名 subject。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应并入 `tests/identity/oidc-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/oidc-identity.test.ts:1-30`：30 行超小文件，可与 `oidc-http.test.ts` 合并。

##### `apps/agent-host/tests/pdf-translation-cloud.test.ts`
- **行数**：38 | **职责**：验证 PDF 云端翻译传输层仅向显式批准端点发送文本，并拒绝返回模型不一致、截断或空回复。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/pdf-translation-cloud.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/pdf-translation-cloud.test.ts:6-38`：可与 `pdf2zh-completion.test.ts` 合并为统一 PDF 翻译传输单测。

##### `apps/agent-host/tests/pdf2zh-completion.test.ts`
- **行数**：34 | **职责**：验证 `pdf2zh` 本地单字符串补全协议保留阅读顺序、拦截公式占位符丢失并支持健康检查。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/pdf2zh-completion.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/pdf2zh-completion.test.ts:12-34`：34 行微文件，建议与 `pdf-translation-cloud.test.ts` 合并。

##### `apps/agent-host/tests/pdf2zh-engine.test.ts`
- **行数**：257 | **职责**：验证本地 `pdf2zh` 子进程引擎并发准入控制、Ollama 版本门禁、超时回收与无隐式网络下载。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/pdf2zh-engine.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/pdf2zh-engine.test.ts:73,154,219`：`L73` 硬编码模拟私有 Ollama `"0.40.15"`；`L154` 与 `L219` 各执行一次真实 `await delay(400)`（合计空等 `800ms`），建议改用事件栅栏（`Promise.withResolvers`）替代固定睡眠。

##### `apps/agent-host/tests/phone-use.test.ts`
- **行数**：3,857 | **职责**：全测试集最大单体文件（32 个用例），覆盖五大招聘 App 卡片/详情 OCR 解析、写操作按钮（立即沟通/投递）硬拦截、`/api/v1/agent/phone-use/*` 路由鉴权、Phase 21–25 iOS Spotlight/桌面翻页/抖动编辑模式自愈/镜像断连重连、Android `adb` UIAutomator + VLM 视觉兜底及有状态采集循环。 | **使用状态**：`ACTIVE`
- **目录位置评估**：3,857 行超级巨石文件，必须按解析器、驱动/HTTP、iOS 导航、Android/VLM 导航拆入 `tests/hardware/phone-use-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/phone-use.test.ts:3511,3576`：直接覆写进程全局 `globalThis.fetch = ...`（`L3511`，在 `finally` `L3576` 手工恢复）而非使用测试上下文级 `t.mock.method(globalThis, "fetch", ...)`，若文件内开启并发子测试会污染全局 `fetch`。
  - `apps/agent-host/tests/phone-use.test.ts:148-349,1422-3857`：测试集 100% 绑定国内招聘 App（BOSS直聘/前程无忧/猎聘/智联）与中文系统文案（`"iPhone 镜像已结束"`、`"在 App 中搜索"`），验证了 `src/phone-use/` 将通用移动端 GUI Agent 能力与垂直中文求职爬虫深度耦合的架构现状。
- **大文件拆分方案（3,857 行 -> 5 个模块）**：
  1. `tests/hardware/phone-use-parsers.test.ts`（`L1-349`）：五平台卡片 OCR 解析器、JD 详情清洗与验证码/登录人工门禁识别。
  2. `tests/hardware/phone-use-driver-and-http.test.ts`（`L350-1029`）：`PhoneDriver` 写操作拦截、滚动临时截图清理与 `/api/v1/agent/phone-use/*` HTTP 鉴权隔离测试。
  3. `tests/hardware/phone-use-navigator-ios-core.test.ts`（`L1030-2493`）：Phase 21–22 屏幕状态分类、Spotlight 启动、锁屏拦截与镜像断连重连回归。
  4. `tests/hardware/phone-use-navigator-ios-resilience.test.ts`（`L2494-3315`）：Phase 23–24 零焦点回车启动、锚点同步、抖动模式退出与 16 页桌面扫描。
  5. `tests/hardware/phone-use-navigator-vlm-grounding.test.ts`（`L3316-3857`）：Phase 25 壁纸抗噪、拼音回退与多模态 VLM 视觉定位兜底（改用 `t.mock.method` 拦截 `fetch`）。

##### `apps/agent-host/tests/pricing-sync.test.ts`
- **行数**：545 | **职责**：验证 `SqlitePricingStore` 与 `PricingSyncService` 的种子表初始化、官方价格页解析、ETag `304` 缓存、冷却防抖与 HTTP `/api/v1/agent/pricing/*` 路由。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/pricing/pricing-sync.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/pricing-sync.test.ts:375-407`：**[伪造 HTTP 请求绕过真实网络栈 + 缺少非管理员越权测试]** 通过篡改 `http.Server.prototype.listen` 并直接调用 `server.listeners("request")[0]!` 传入手工拼凑的残缺 `req`/`res` 对象；且全程仅注册单一用户测试 `PUT /pricing/override`，此处未测第 2 个普通用户越权修改全局价格表被拒（该分支散落在 `remediation-security-egress.test.ts:157`）。

##### `apps/agent-host/tests/project-context-compiler.test.ts`
- **行数**：66 | **职责**：验证项目上下文编译器显式容量上限、完整原始输出归档、基于实测 Token 密度规划及已撤权记录排除。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/project-context-compiler.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/project-context-compiler.test.ts:10-66`：结构紧凑，仅缺 `tsc` 覆盖。

##### `apps/agent-host/tests/project-quote-review.test.ts`
- **行数**：168 | **职责**：验证 `project_quote_review` 任务精确行号引证、短选择句柄防伪、空句柄拒绝与显式肯定请求门禁。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/project-quote-review.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/project-quote-review.test.ts:5,144`：`L5` 使用规范 `../src/kernel/project-quote-review.js`，但 `L144` 动态导入却写成 `await import("../src/kernel/project-quote-review.ts")`（硬编码 `.ts` 后缀），导致同一文件在 Node 加载器中可能产生双模块实例并在编译后 JS 环境报错。应统一为 `.js`。

##### `apps/agent-host/tests/project-understanding-task.test.ts`
- **行数**：699 | **职责**：验证 `project_understanding` 内核任务的 29 项核心契约（未选模型预授权、耗时预算保护、焦点迭代、批次崩溃续传、根账本联动、UTF-16/CRLF 精确分页、撤权擦除衍生引文、`experience_refine` 跨任务重验与 8 文件引证审阅）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应拆分为 `tests/kernel/project-understanding-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/project-understanding-task.test.ts:12-20,373`：`L12-20` 将全部辅助函数压缩在 9 行超长单行代码中；`L373` 通过 `new URL("../../../evals/resume-quality/gold/warehouse-replay-v1.json", import.meta.url)` 越界读取包外评测黄金文件。
- **大文件拆分方案（699 行 -> 3 个模块）**：
  1. `tests/kernel/project-understanding-budget-recovery.test.ts`（`L1-255`）：预授权、耗时/上下文预算准入、批次崩溃恢复、根账本共享与 Top-K UTF-16/CRLF 坐标保真。
  2. `tests/kernel/project-understanding-evidence-revocation.test.ts`（`L256-496`）：源码授权撤权擦除、变更暂停、`experience_refine` 权威性重验与仓库回放（内联最小合成夹具替代跨包 `evals/` 读取）。
  3. `tests/kernel/project-understanding-quote-review.test.ts`（`L497-699`）：未知结论保留调用、显式 `project_quote_review` 多文件引证与同名项目隔离。

##### `apps/agent-host/tests/recovery.test.ts`
- **行数**：70 | **职责**：验证账号恢复目录（`RecoveryCatalog`）追加不可变恢复账本及 HTTP 恢复归档跨 owner 隔离。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/recovery.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/recovery.test.ts:39`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/remediation-domain-fixes.test.ts`
- **行数**：508 | **职责**：覆盖前期审计修复回归（`EvidenceHarvester` 容量上限与第 4/5 轮补充重试、游标越过终态失败、`no_proposal` schema 兼容等）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：按轮次命名的“大杂烩补丁测试”，应按被测领域拆回 `tests/sources/evidence-harvester-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/remediation-domain-fixes.test.ts:1-508`：以修复批次（`remediation-*`）而非业务模块命名，导致后续修改 `evidence-harvester` 的开发者难以按模块定位对应测试。

##### `apps/agent-host/tests/remediation-security-egress.test.ts`
- **行数**：703 | **职责**：集中验证 6 个跨子系统安全加固项（P0-1 外部 OIDC fail-closed 与内置 IdP CSRF/POST/伪造防护、价格覆盖管理员门禁与过期会话驱逐、S8 云笔记/Git 子路径隔离、S9 一次性云出境同意 5 分钟 TTL、S10 内网重定向降级 SSRF 阻断、S15/S16 MCP `/tmp` 软链拒绝与 Vork 环境变量净化）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：跨 6 个安全域的大杂烩文件，应按子域拆入 `tests/{identity,sources,sandbox}/`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/remediation-security-egress.test.ts:496,502`：**[SQLite 连接未关闭即删库]** `L496` 通过 `SqliteSaver.fromConnString(path.join(dir, "cp.sqlite"))` 打开磁盘 SQLite 数据库，但 `t.after`（`L502`）仅关闭 HTTP `server` 并直接 `rm(dir)`，从未调用 `checkpointer.conn.close()` 关闭底层 SQLite 连接。
- **大文件拆分方案（703 行 -> 3 个模块）**：
  1. `tests/identity/builtin-idp-and-admin-security.test.ts`（`L1-229`）：外部 OIDC fail-closed、内置 IdP CSRF/subject 防伪、价格管理员门禁与过期会话驱逐。
  2. `tests/sources/remote-sources-scope-consent.test.ts`（`L230-558`）：S8 云端/Git 子路径越权拦截与 S9 一次性云出境同意 TTL 绑定（修复 `SqliteSaver` 关闭逻辑）。
  3. `tests/sandbox/ssrf-and-env-sanitization.test.ts`（`L559-703`）：S10 内网重定向 SSRF 阻断、S15 MCP stdio `/tmp` 软链拒绝与 S16 `buildSanitizedVorkEnv` 白名单校验。

##### `apps/agent-host/tests/remote-sources-adapters.test.ts`
- **行数**：297 | **职责**：验证 GitHub 账号归属严格过滤、超大仓库 `truncated:true` 树分页回退、`SnapshotStore` 单文件/单授权配额上限及 Notion/受限平台适配器。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/remote-sources-adapters.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/remote-sources-adapters.test.ts:170,174`：**[临时目录泄漏]** `L170` 创建 `const smallDir = await mkdtemp(path.join(os.tmpdir(), "betterme-snap-quota-"))`，但 `t.after`（`L174`）仅执行 `smallStore.purgeGrant("grant_quota")` 删除子目录，漏删根临时目录 `smallDir`！
  - `apps/agent-host/tests/remote-sources-adapters.test.ts:68-88,133,159,214,273`：**[个人身份残留]** 多处硬编码作者个人账号 `"nanfengovo/better-me"`、`"nanfengovo"`、`"Feng Nan"`、`"workspace-feng"`。应统一替换为合成夹具标识。

##### `apps/agent-host/tests/remote-sources-e2e.test.ts`
- **行数**：789 | **职责**：在真实临时裸 Git 仓库与 `git-http-backend` Smart-HTTP 服务上验证非默认分支 commit 固定、临时克隆 0 字节残留、离线缓存重读、私有源零云端出境拦截、双路径撤权与 `0o700 GIT_ASKPASS` 认证。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应拆分为 Git 测试夹具与 `tests/sources/remote-sources-e2e-*.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/remote-sources-e2e.test.ts:545-564`：**[离线测试假阳性：漏删远端裸仓]** `L545-547` 注释明确写着 `"Simulate offline Day 2 before the second model turn: delete remote bare repo!"`，但在返回 `read_job` 前**完全漏写 `await rm(publicRepo.bareDir, { recursive: true, force: true })`**，导致 `L556-564` 对 `resume_tailor` Day 2 离线快照重验的断言实际是在远端仓库完好在线的状态下通过的！
  - `apps/agent-host/tests/remote-sources-e2e.test.ts:220,578-579`：`L220` 硬编码个人标识 `"nanfengovo/better-me (agent-os)"`；`L578-579` 强依赖宿主机安装 `git-http-backend` 二进制。
- **大文件拆分方案（789 行 -> 4 个模块）**：
  1. `tests/fixtures/remote-git-repos.ts`（`L1-202`）：本地裸 Git 仓库与 `git-http-backend` Smart-HTTP 临时服务器夹具。
  2. `tests/sources/remote-sources-e2e-pinning.test.ts`（`L203-348`）：非默认分支 commit 固定、0 字节临时克隆清理与 force-push 不可用检测。
  3. `tests/sources/remote-sources-e2e-egress-revocation.test.ts`（`L349-566`）：私有源云出境零调用拦截、公开源重编与双路径撤权（补齐 `L547` 真正删除 `publicRepo.bareDir` 验证离线恢复）。
  4. `tests/sources/remote-sources-e2e-smart-http.test.ts`（`L567-789`）：Smart-HTTP `GIT_ASKPASS` 鉴权与多源交集验证（缺失 `git-http-backend` 时显式告警或提供内置 HTTP Git pack 模拟）。

##### `apps/agent-host/tests/remote-sources-http.test.ts`
- **行数**：168 | **职责**：验证 `/api/v1/agent/sources/{instances,credentials,library}` 的端到端 HTTP 注册、加密凭据绑定与授权生命周期。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/remote-sources-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/remote-sources-http.test.ts:13,45-48`：`L13` 打开磁盘 `SqliteSaver.fromConnString(path.join(dir, "cp.sqlite"))`，`t.after`（`L45-48`）未关闭 `checkpointer` SQLite 连接即删除 `dir`。
  - `apps/agent-host/tests/remote-sources-http.test.ts:28-35,78,90,103,133`：硬编码个人仓库路径 `nanfengovo/better-me`。

##### `apps/agent-host/tests/remote-sources-security.test.ts`
- **行数**：509 | **职责**：验证凭据保险箱强制 OS 加密、内网精确 `(protocol+host+port)` SSRF 防御、多源隐私出境交集策略与 `createLocalOllamaVerifier` 本地离线路由。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sources/remote-sources-security.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/remote-sources-security.test.ts:342`：**[双套互斥 Ollama 版本协议的铁证]** 此处为 `createLocalOllamaVerifier` 模拟 `/api/version` 返回标准社区风格版本号 `"0.15.2"` 并测试通过；而同一测试目录的 `career-privacy-ollama-limits.test.ts:42` 却将一切 `< 0.40.15` 的版本全部判为非法拒绝——直接证明 `sources/egress-policy.ts` 与 `privacy/local-ollama.ts` 对同一本机 `127.0.0.1:11434` 守护进程实施了截然相反的版本协议要求！
  - `apps/agent-host/tests/remote-sources-security.test.ts:42,58,74`：硬编码个人登录名 `platformAccountLogin: "nanfengovo"`。

##### `apps/agent-host/tests/resume-candidate-attribution.test.ts`
- **行数**：126 | **职责**：验证整份简历候选生成（`resume_candidate`）冲突审阅保留未引用段落、禁止将学术贡献篡改为企业经历、归属修复及旧版 v3 兼容。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-candidate-attribution.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-candidate-attribution.test.ts:53,69,77,106,114,125`：**[3 处临时目录泄漏]** 文件中 3 次调用 `fs.mkdtemp(...)`（`L53`、`L77`、`L114`），对应的 `finally`（`L69`、`L106`、`L125`）全部只调用 `await kernel.close()` 而完全遗漏 `await fs.rm(directory, { recursive: true, force: true })`！

##### `apps/agent-host/tests/resume-candidate-bound.test.ts`
- **行数**：112 | **职责**：验证源码绑定型 `resume_candidate` 仅选择已授权句柄、拒绝缺失/变更/重复句柄并透传严格 Schema。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-candidate-bound.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-candidate-bound.test.ts:12`：**[跨包源码越界导入]** 绕过 `@better-me/agent-contracts` 包入口，直接用相对路径导入 `../../../packages/agent-contracts/src/resume-candidate.js`。
  - `apps/agent-host/tests/resume-candidate-bound.test.ts:34,55`：**[临时目录泄漏]** `L34` 创建 `fs.mkdtemp(...)`，`finally`（`L55`）仅关闭 `kernel` 未执行 `fs.rm(directory)`。

##### `apps/agent-host/tests/resume-candidate-contract.test.ts`
- **行数**：156 | **职责**：验证显式候选任务约束模型协议、严格 Schema 下发、Native 适配器一致性及流截断暂停。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-candidate-contract.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-candidate-contract.test.ts:26,52,93,109,113,124,128,141,145,155`：**[5 处临时目录全部泄漏]** 全文件全部 5 处 `fs.mkdtemp(...)` 在各自的 `finally` 中均只调用 `kernel.close()` 而未删除临时目录，每次运行泄漏 5 个 `os.tmpdir()` 文件夹！

##### `apps/agent-host/tests/resume-candidate-coverage.test.ts`
- **行数**：140 | **职责**：验证在职经历日期保真、禁止整份候选静默覆盖显式字段、同根修复接收完整原文及 v4 归档兼容。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-candidate-coverage.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-candidate-coverage.test.ts:68,81,89,119,127,139`：**[3 处临时目录全部泄漏]** 全部 3 处 `fs.mkdtemp(...)` 的 `finally` 块均漏写 `await fs.rm(directory, { recursive: true, force: true })`！

##### `apps/agent-host/tests/resume-candidate-editorial.test.ts`
- **行数**：30 | **职责**：验证整份简历候选提示词复用统一编辑写作规范而不夹带捏造鼓励。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应并入 `tests/kernel/resume-candidate-contract.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-candidate-editorial.test.ts:1-30`：30 行单用例微文件，建议与同系列 `resume-candidate-*.test.ts` 合并并统一管理临时目录生命周期。

##### `apps/agent-host/tests/resume-replacement-contract.test.ts`
- **行数**：103 | **职责**：验证原生替换协议单次模型派发与 JD/简历/回复中 Markdown 格式标记的无损往返。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-replacement-contract.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-replacement-contract.test.ts:27-103`：该文件正确执行了 `rm(directory)`，但大量单行压缩语句未纳入 `tsc`。

##### `apps/agent-host/tests/resume-text-boundaries.test.ts`
- **行数**：63 | **职责**：验证简历文本两阶段写作拒绝不完整盘点、越界修改并在派发前拦截疑似密钥内容。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-text-boundaries.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-text-boundaries.test.ts:15,62`：**[临时目录泄漏]** `L15` 创建 `mkdtemp(path.join(os.tmpdir(), "betterme-resume-text-boundaries-"))`，`finally`（`L62`）仅关闭 HTTP 服务未删除 `directory`！

##### `apps/agent-host/tests/resume-text-grounded.test.ts`
- **行数**：91 | **职责**：验证紧凑规划保留全部候选事实、未知多句报告不冒充已证实经历及缺失原始证据的旧输出拒收。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-text-grounded.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-text-grounded.test.ts:35-91`：纯内存逻辑单测，无资源泄漏。

##### `apps/agent-host/tests/resume-text-http.test.ts`
- **行数**：69 | **职责**：验证两阶段简历文本写作通过认证 `/tasks` HTTP 路由完成规划与起草、保留完整空白/Emoji 并服从根账本。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-text-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-text-http.test.ts:15,68`：**[临时目录泄漏]** `L15` 创建 `fs.mkdtemp(path.join(os.tmpdir(), "betterme-resume-text-http-"))`，`finally`（`L68`）仅关闭 HTTP 服务器而漏调 `fs.rm(directory, { recursive: true, force: true })`！

##### `apps/agent-host/tests/resume-text-recovery.test.ts`
- **行数**：66 | **职责**：验证简历文本阶段撤权后迟到响应私有留存不采纳，以及模型上下文耗尽留下可审计诊断。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/resume-text-recovery.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/resume-text-recovery.test.ts:11-66`：正常清理临时目录，仅代码单行压缩且缺 `tsc`。

##### `apps/agent-host/tests/round2-perf-telemetry.test.ts`
- **行数**：130 | **职责**：验证 `Server-Timing` 响应头、CORS 暴露头、回环开发模式 `/api/v1/agent/perf` 鉴权与事件循环延迟分位数采集。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/server/round2-perf-telemetry.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/round2-perf-telemetry.test.ts:116-129`：**[同步空转烧 CPU + 脆弱墙钟断言]** 顶层游离 `it(...)` 先执行真实 `setTimeout(400)`，断言 `assert.ok(idle.p50Ms < 10)`（在繁忙 CI 容器中极易因宿主机调度抖动 >10ms 而假失败），随后用 `while (Date.now() < busyUntil) {}` 同步忙等阻塞主线程 `120ms`！应注入可控时钟或放宽 CI 空闲阈值。

##### `apps/agent-host/tests/runtime-bundled-codex.test.ts`
- **行数**：70 | **职责**：验证仅可执行文件发现机制能够定位 ChatGPT 桌面端内置 Codex 二进制、按用户目录回退并忽略非可执行目录。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/runtime-bundled-codex.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/runtime-bundled-codex.test.ts:29-70`：仅模拟 macOS `.app/Contents/Resources` 包结构，未覆盖 Windows/Linux 桌面发行版路径探测。

##### `apps/agent-host/tests/runtime.test.ts`
- **行数**：254 | **职责**：验证 `RuntimeRegistry` 未安装稳定性、备用命令解析、环境变量/凭据文件探针与并发扫描单飞复用。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/runtime.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/runtime.test.ts:31-254`：覆盖早期 `RuntimeRegistry.scan()` 全量探测路径，而新内核已转向 `discoverExecutables()`（见 `understanding-http.test.ts:79`），新旧两套发现方法并存。

##### `apps/agent-host/tests/sandbox-coding-auto.test.ts`
- **行数**：183 | **职责**：验证 `CodingAutoRuns` 单次显式授权最多两次受检尝试、间隙暂停阻断二次派发、并发启动互斥及回归耗尽预算停止。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sandbox/sandbox-coding-auto.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox-coding-auto.test.ts:21-183`：测试逻辑严密，仅缺 `tsc` 编译检查。

##### `apps/agent-host/tests/sandbox-coding-browser-host.ts`
- **行数**：41 | **职责**：手工启动服务 `../../web/dist/` 静态资源并挂载 `createAgentServer` 的沙盒编码工作台浏览器验收桩。 | **使用状态**：`UNUSED`（全仓 0 引用，`package.json` 无脚本入口）
- **目录位置评估**：孤立手工脚本，应删除或收归 `scripts/dev/`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox-coding-browser-host.ts:11,22`：强依赖前端已构建产物 `../../web/dist/`，且静态路径检查 `target.startsWith(webDist)` 同样缺少尾部分隔符校验。虽在 `L37-41` 正确清理了 `scratch` 目录，但无任何自动化入口调用。

##### `apps/agent-host/tests/sandbox-coding-engine.test.ts`
- **行数**：339 | **职责**：验证 QuickJS 隔离编程沙盒引擎每轮全新虚拟机实例、测试预言机不可变性、超时/内存上限及本地 Ollama 协议校验（18 个用例）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sandbox/sandbox-coding-engine.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox-coding-engine.test.ts:23,31,43-58`：**[P0 开源阻断锁死点]** `L43-58` 显式断言当守护进程返回 `"0.40.14"`、`"1.0.0"` 或 `"v0.40.15"` 时必须抛 `coding_local_transport_unavailable`，仅 `"0.40.15"`（及结构化训练下的 `"0.40.16"`）允许运行，并强制断言请求体 `model` 必须拼接私有 `:local` 后缀！这导致任何安装官方原版 Ollama 的开源用户 100% 无法使用沙盒编程练习引擎。

##### `apps/agent-host/tests/sandbox-coding-http.test.ts`
- **行数**：71 | **职责**：验证 `/api/v1/agent/sandbox/coding/*` 认证工作台路由的显式同意门禁、单步执行与跨 owner 隔离。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sandbox/sandbox-coding-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox-coding-http.test.ts:19`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/sandbox-coding-tasks.test.ts`
- **行数**：347 | **职责**：验证 `CodingTaskService` 私有预言机创建、单缺失用例靶向提示、隔离验证器全量核验、并发防双花与进程锁恢复。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sandbox/sandbox-coding-tasks.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox-coding-tasks.test.ts:311-346`：通过 `--import tsx -e` 派生子进程持有文件锁测试跨进程互斥，内嵌长字符串源码不受语法高亮与类型检查保护。

##### `apps/agent-host/tests/sandbox-reviewed-build.test.ts`
- **行数**：20 | **职责**：验证随仓发布的微应用模板无需网络即可通过审阅构建，且篡改 JS/标记/权限会被拒绝。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/sandbox/sandbox-reviewed-build.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox-reviewed-build.test.ts:4`：**[跨应用分层反转]** 后端 `agent-host` 测试直接相对导入前端服务代码 `../../web/src/services/sandbox-build-client.js` 读取模板清单。应将受审微应用模板定义下沉至 `@better-me/agent-contracts`。

##### `apps/agent-host/tests/sandbox.test.ts`
- **行数**：65 | **职责**：验证旧版 `RunManager` OS 沙盒计划生成器不虚报未启用隔离、缺失提供方时 fail-closed 及生成 Linux 只读根 `bwrap` 参数。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runs/sandbox.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/sandbox.test.ts:8-65`：仅对生成的命令数组做纯文本断言，未在 Linux 环境实测 `bwrap` 挂载命名空间兼容性。

##### `apps/agent-host/tests/semantic-review.test.ts`
- **行数**：209 | **职责**：验证内核语义复核（`semantic-review`）拦截通过词法守卫但暗增未证实主张或与原文矛盾的候选文本，且仅复核非逐字新增句。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/verification/semantic-review.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/semantic-review.test.ts:33-209`：覆盖完整，无资源泄漏。

##### `apps/agent-host/tests/semantic-verifier.test.ts`
- **行数**：65 | **职责**：验证 `SemanticVerifier` 不轻信判定器裸结论（要求精确原文引文佐证）、隔离不可信文本提示词、绑定模型 digest 及环境变量开关。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/verification/semantic-verifier.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/semantic-verifier.test.ts:57-65`：环境变量解析测试未覆盖标准官方 Ollama（非 `0.40.15`）连接时的降级诊断提示。

##### `apps/agent-host/tests/server.test.ts`
- **行数**：234 | **职责**：验证 `createAgentServer` 401 鉴权、健康检查、CORS 预检、超大请求体 `413`、畸形 JSON `400` 与遗留检查点只读兼容。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/server/server.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/server.test.ts:17,151`：**[硬编码固定端口引发并发冲突]** 两个 `describe` 块分别硬编码 `const TEST_PORT = 5199`（`L17`）与 `const LEGACY_PORT = 5200`（`L151`）而非动态端口 `port: 0`！若开发者本机已有进程占用 `5199`/`5200` 或多工作树并行跑测，将直接抛 `EADDRINUSE` 失败。应统一改为 `port: 0` 并从 `server.address()` 读取实际端口。

##### `apps/agent-host/tests/social-login-http.test.ts`
- **行数**：87 | **职责**：验证社交登录 HTTP 入口复用同一已绑定 owner 身份、透传国际社交渠道并在未配置时优雅降级。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/social-login-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/social-login-http.test.ts:22`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/social-login.test.ts`
- **行数**：142 | **职责**：验证 Casdoor 社交登录目录发现白名单渠道、按需展示国际平台、兼容旧版主渠道命名并过滤缺凭据/禁用项。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/identity/social-login.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/social-login.test.ts:12-57`：默认把微信/QQ 视为“主社交入口（primary）”，将 GitHub/Google/Apple 等归为附加项，体现明显的国内部署默认预设。

##### `apps/agent-host/tests/studio-analysis-task.test.ts`
- **行数**：83 | **职责**：验证 `studio_analysis` 冻结受限 JSON Schema 词表、完整保留原文与输出、根账本计费、撤权拦截迟到采纳及超大报文归档。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/studio-analysis-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/studio-analysis-task.test.ts:12-83`：高密度单行压缩代码风格，未纳入 `tsc`。

##### `apps/agent-host/tests/studio-committee-http.test.ts`
- **行数**：166 | **职责**：验证认证 HTTP `/tasks` 执行 7 阶段委员会审查（14 次模型调用）、异主/摘要漂移拒绝、撤权使当前结果失效、旧 `/career-studio/committee/start` 返回 `410` 及本地隐私源计费复用。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/studio-committee-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/studio-committee-http.test.ts:36`：使用 `new MemorySaver() as never`；测试验证扎实且通过注入逻辑时钟（`L20-21`）避免了真实 60 秒慢盘睡眠。

##### `apps/agent-host/tests/studio-committee-task.test.ts`
- **行数**：235 | **职责**：验证内核 `studio_committee` 四独立角色+交叉复核+终审共 14 步状态机、收尾最小预算门禁、继承父聊天根上限、显式恢复重算未完成页及源码篡改即停（14 个用例）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/studio/studio-committee-task.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/studio-committee-task.test.ts:71-79,207-214`：混用格式化代码与无空格极度压缩代码行，建议统一代码风格并纳入 `tsc`。

##### `apps/agent-host/tests/task-root-ledger-http.test.ts`
- **行数**：38 | **职责**：验证 `/api/v1/agent/tasks` 子任务自动继承根任务预算上限、拒绝子任务私自扩充预算及跨 owner 挂载返回 `404`。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/task-root-ledger-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/task-root-ledger-http.test.ts:14-38`：38 行全压缩无空格单行代码，末尾 `finally` 含 `await delay(20)` 盲等连接排空。

##### `apps/agent-host/tests/task-root-ledger.test.ts`
- **行数**：435 | **职责**：内核账本核心回归集（26 个用例），覆盖 `close()` 与启动/准入竞态、兼容 JSON 镜像导出失败自愈、SIGKILL 心跳增量折叠、SQLite 权威账本防降级回退、磁盘空间不足回滚及多子任务共享活跃时长定时器。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/task-root-ledger.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/task-root-ledger.test.ts:105-128`：SIGKILL 崩溃测试通过真实 `while (latest.usage.activeMs - before.usage.activeMs < 3900)` 等待近 `4 秒` 真实墙钟心跳累积，单用例耗时较长。

##### `apps/agent-host/tests/task-root-scope.test.ts`
- **行数**：207 | **职责**：验证工作区作用域（`rootScopeKey`）只读绑定查询不触发恢复、多入口并发创建原子选出唯一根任务、百任务摘要扫描不阻塞实时暂停（`stop`）及缓存元数据复用。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/task-root-scope.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/task-root-scope.test.ts:13-70`：前半部分压缩为超长单行，后半部分为标准缩进，同一文件内风格割裂。

##### `apps/agent-host/tests/task-scope-association.test.ts`
- **行数**：115 | **职责**：验证历史无作用域旧任务（legacy unscoped roots）经预览令牌显式关联到 `rootScopeKey` 时不改写原始日志、防并发抢占同一作用域及防跨 owner 篡改注册表。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/task-scope-association.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/task-scope-association.test.ts:53,110`：使用 `as unknown as TaskScopeAssociationRequest` 与 `as never` 测试非法入参，缺 `tsc` 编译期保护。

##### `apps/agent-host/tests/tool-adapter.test.ts`
- **行数**：85 | **职责**：验证 `adaptTool` 与 `adaptRegistryTools` 将 `@better-me/opportunities` 工具定义适配为 LangChain `DynamicStructuredTool` 并按默认只读 `allowedEffects` 过滤写工具。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runs/tool-adapter.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/tool-adapter.test.ts:7-85`：被测 `src/tool-adapter.ts` 仅服务于已退役的 LangGraph `graphs/` 工作流，随旧图清理时可一并退役。

##### `apps/agent-host/tests/training-follow-up.test.ts`
- **行数**：251 | **职责**：验证训练套件延续练习（`followFrom`）强制要求已保存原题与真实提交记录、精确冻结单题提示与版本、父题删除或进行中丢弃阻断迟到生成及面试问题引用绑定。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-follow-up.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-follow-up.test.ts:99-251`：设计严谨、清理完整，仅缺 `tsc` 检查。

##### `apps/agent-host/tests/training-http.test.ts`
- **行数**：85 | **职责**：验证 `/api/v1/agent/growth/learning/training/*` 从认证上下文推导 owner、拒绝客户端直接投递可执行源码并严格隔离双租户训练包。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-http.test.ts:23`：使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/training-kits.test.ts`
- **行数**：569 | **职责**：训练工坊主测试集（10 个大型用例），覆盖 QuickJS 沙盒生成代码核验、隔天独立复测（隐藏首轮作答）、未审阅代码防自判、登出取消、开放画布多控件组合及参考实现预跑冻结用例。 | **使用状态**：`ACTIVE`
- **目录位置评估**：接近 600 行阈值（569 行），应迁入 `tests/growth/training-kits.test.ts`（后续可将 `L431-569` 本地 Ollama wire 测试拆出）。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-kits.test.ts:311-324,447,461,531,536`：**[P0 开源阻断锁死点]** `L311-324` 显式断言本地 Ollama 返回 `"0.40.17"` 时拒绝连接，而 `L447,531` 模拟 `"0.40.16"` 并返回 `model + ":local"` 才允许通过——同样锁死了未公开的私有 Ollama 分支协议。

##### `apps/agent-host/tests/training-mock-interview-bridge.test.ts`
- **行数**：206 | **职责**：验证 `TrainingKits` 绑定已核验模拟面试薄弱回答（`partial`/`unsupported`）、拒绝已掌握或不存在条目、构建前源变更 fail-closed 及英文行为面试模式透传。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-mock-interview-bridge.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-mock-interview-bridge.test.ts:86-98,184-185`：`LearningStore` 实例在测试结束删目录前未显式调用 `kits.close(); await store.close()`（与其他 `training-*.test.ts` 不一致），依赖 GC 释放 SQLite 句柄！应在 `finally` 中显式关闭 `kits` 与 `store`。

##### `apps/agent-host/tests/training-studio.test.ts`
- **行数**：231 | **职责**：验证 `StudioDesign` 排序/数值/写作/代码四类步骤渲染、有向无环约束与全角歧义拒绝、写作复测实质条件变更校验及 QuickJS 单参函数精确 JSON 比对。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-studio.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-studio.test.ts:1-231`：纯逻辑与 QuickJS 沙盒验证，无 I/O 泄漏，质量优秀。

##### `apps/agent-host/tests/training-transfer-model.test.ts`
- **行数**：124 | **职责**：验证迁移建议模型层（`recommendTransfer`）绑定真实作答分句引证、拒绝捏造 `spanId`、区分独立复测与辅助复测（assisted/untracked）且子练习生成不重发旧作答全文。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-transfer-model.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-transfer-model.test.ts:7,31`：依赖 `./fixtures/training-ollama.js` 锁死私有 Ollama `"0.40.16"` 与 `:local` 模型标签。

##### `apps/agent-host/tests/training-transfer.test.ts`
- **行数**：397 | **职责**：验证 `TrainingKits` 迁移决策状态机（首轮参考查阅与预览独立追踪、旧版未追踪记录防冒充独立、复测后补写重写使旧建议失效、并发删除/撤权竞态与二阶专科演进）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-transfer.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-transfer.test.ts:1-397`：并发竞态与持久性覆盖非常全面，资源清理完整。

##### `apps/agent-host/tests/training-writing-model.test.ts`
- **行数**：99 | **职责**：验证本地写作教练仅引用学习者原句编号、拒绝空白或越界引用、每次审阅独立计量及保留缩写/括号完整事实。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-writing-model.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-writing-model.test.ts:3,21`：同样通过 `./fixtures/training-ollama.js` 绑定私有 Ollama `"0.40.16"` 协议。

##### `apps/agent-host/tests/training-writing.test.ts`
- **行数**：206 | **职责**：验证写作批注与学习者重写跨重启持久化、双延续源（原答 vs 重写）区分、显式同意与模型 digest 固定及目标归档/复测提交/撤权丢弃迟到批注。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/growth/training-writing.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/training-writing.test.ts:1-206`：状态机与异常分支覆盖完整，清理规范。

##### `apps/agent-host/tests/understanding-browser-host.ts`
- **行数**：87 | **职责**：手工在默认端口 `5206` 启动合成项目（`dispatch.ts`/`roadmap.md`）理解浏览器验收宿主桩。 | **使用状态**：`UNUSED`（全仓代码与 `package.json` 0 引用，仅历史报告 `docs/reports/project-understanding-2026-11-01.md` 提及）
- **目录位置评估**：孤立手工脚本，且其旧 `/understanding/sessions/:id/turns` 交互已被 `/tasks` 取代，应删除。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/understanding-browser-host.ts:12,36,87`：未传外部目录时通过 `mkdtemp` 创建临时目录（`L12`），`SIGINT`/`SIGTERM` 关闭时（`L87`）不清理该目录；且 `L36` 配置的 `understandingReasoner` 仅服务于已退役 `410` 的旧版 `understanding` 轮次入口。

##### `apps/agent-host/tests/understanding-evidence.test.ts`
- **行数**：146 | **职责**：验证 `EvidenceBroker` 显式路径授权、拒绝 `os.homedir()`/`.env`/路径穿越/软硬链接/二进制/超大文本/疑似密码连接串及禁止读取宿主私有存储目录（`forbiddenRoots`）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/understanding/understanding-evidence.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/understanding-evidence.test.ts:6`：导入语句硬编码 `.ts` 扩展名（`from "../src/understanding/evidence-broker.ts"`）。

##### `apps/agent-host/tests/understanding-http.test.ts`
- **行数**：123 | **职责**：验证 `/api/v1/agent/understanding/*` 鉴权、旧 `/turns` 返回 `410`、通过 `/tasks` 完成多轮理解与精确哈希确认、不落盘 API Key 及只发现可执行文件而不触发危险探针。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/understanding/understanding-http.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/understanding-http.test.ts:27,83`：两处均使用 `new MemorySaver() as never`。

##### `apps/agent-host/tests/understanding-model.test.ts`
- **行数**：119 | **职责**：通过本地回环 HTTP 桩验证 `createUnderstandingReasoner` 对本地 Ollama 发送严格 `json_schema`、对 `:cloud` 标签及第三方兼容接口省略强绑定 Schema 并响应 `AbortSignal`。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/understanding/understanding-model.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/understanding-model.test.ts:52-119`：被测 `createUnderstandingReasoner` 已基本被 `kernel` 的 `createCareerTaskRuntimeResolver` 替代，属于过渡期双轨传输层的遗留测试。

##### `apps/agent-host/tests/understanding-native-provider.test.ts`
- **行数**：257 | **职责**：验证 `createNativeUnderstandingReasoner` 仅通过 `stdin` 发送 Broker 证据、强制 `--bare`/`--disallowedTools *`/空 MCP 配置、净化环境变量、拦截任何工具/插件/钩子事件及超时不降级。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/understanding/understanding-native-provider.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/understanding-native-provider.test.ts:9,14`：两条本地导入均硬编码 `.ts` 后缀（`registry.ts`、`native-provider.ts`）。

##### `apps/agent-host/tests/understanding-service.test.ts`
- **行数**：348 | **职责**：验证 `ProjectUnderstandingService` 超预算批次仍做证据综合、目录清单缓存跨轮复用与变更失效、设计文档防冒充已实现源码、协议修复有界重试与撤权防旧历史回流（12 个用例）。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/understanding/understanding-service.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/understanding-service.test.ts:7-8`：硬编码 `.ts` 扩展名导入；且被测 `ProjectUnderstandingService.turn()` 在生产 HTTP 中已被 `src/kernel/project-understanding.ts` 取代，存在独立服务层与内核层双套状态机重复维护。

##### `apps/agent-host/tests/usage-meter.test.ts`
- **行数**：145 | **职责**：验证 `ModelUsageMeter` 与 `providerTokenCounts` 区分真实 0 与缺失/矛盾缓存值、按日持久化 `0o600` JSON、跨日归档 7 天历史及按厂商汇总成本与耗时。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/kernel/usage-meter.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/usage-meter.test.ts:6`：导入语句硬编码 `.ts` 后缀（`../src/tasks/usage-meter.ts`）。

##### `apps/agent-host/tests/vork-scenes.test.ts`
- **行数**：62 | **职责**：验证 `VORK_PRESETS` 4 套光线追踪壁纸/徽章场景（版本 2、四阶段 Bloom 合成、物理相机与灯光）及 `buildPersonalMonogramScene` 材质、长宽比相机拉近与控制字符清洗。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/vork/vork-scenes.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/vork-scenes.test.ts:9-62`：纯函数快照与几何参数校验，无外部依赖缺陷。

##### `apps/agent-host/tests/worker-adapter.test.ts`
- **行数**：131 | **职责**：验证 `WorkerAdapterRegistry` 对 Claude Code、Codex、OpenCode、Gemini CLI 四种原生 CLI 的启动参数构造、流式事件归一化、完整嵌套工具参数保留及超长单行结果不截断。 | **使用状态**：`ACTIVE`
- **目录位置评估**：应迁入 `tests/runtimes/worker-adapter.test.ts`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/worker-adapter.test.ts:33-131`：测的是早期 `src/runtime/worker-adapter.ts`，与后来在 `src/native-tools/adapters.ts` 中重写的另一套四 CLI 流解码器形成平行双轨测试。

##### `apps/agent-host/tests/fixtures/capability-source.ts`
- **行数**：8 | **职责**：提供确定性能力构建回归用的合成转换函数源码字符串 `fixtureSource`。 | **使用状态**：`ACTIVE`（被 9 个 `capability-*.test.ts` 与 `identity-http.test.ts` 引用）
- **目录位置评估**：位于 `tests/fixtures/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/capability-source.ts:2-8`：硬编码招聘看板转换逻辑（`board-v1`/`board-v2`、`jobs`/`positions`）。

##### `apps/agent-host/tests/fixtures/career-coach.ts`
- **行数**：30 | **职责**：构造 `coach_guidance` 六种模式的合成请求与合规载荷夹具（供 `agent-host`、`web` 与 `desktop` 测试共享）。 | **使用状态**：`ACTIVE`（跨包高频测试夹具）
- **目录位置评估**：由于被 `apps/web/tests/*` 与 `apps/desktop/tests/*` 跨应用相对引用，应下沉至 `@better-me/agent-contracts/testing` 子路径导出，消除跨应用穿刺 `apps/agent-host/tests/fixtures/`。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/career-coach.ts:4-30`：被 `apps/web` 与 `apps/desktop` 测试通过跨目录相对路径直接引用，耦合了包内私有测试目录结构。

##### `apps/agent-host/tests/fixtures/chatgpt-provider.ts`
- **行数**：69 | **职责**：提供带真实 RS256 JWK 签名的纯内存模拟 OpenAI OIDC + `/v1/models` + `/v1/responses` SSE 夹具 `chatGptProviderFixture`。 | **使用状态**：`ACTIVE`（被 5 个 `agent-host` 测试及 2 个 `apps/web/tests` 引用）
- **目录位置评估**：位置合理；跨包复用部分建议由 workspace 测试包统一导出。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/chatgpt-provider.ts:54-60`：`settle` 轮询若 400 次仍未收敛，直接返回未完成 `state` 而非抛出显式超时异常，可能让上层错误归因模糊。

##### `apps/agent-host/tests/fixtures/checkpointer.ts`
- **行数**：3 | **职责**：重导出 `@langchain/langgraph` 的 `MemorySaver` 供前后端联调测试避免在 `apps/web` 直接安装 LangGraph。 | **使用状态**：`ACTIVE`
- **目录位置评估**：位于 `tests/fixtures/`，作为跨包桥接垫片印证了 `web/tests` 对 `agent-host/tests` 的反向依赖。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/checkpointer.ts:1-3`：所有调用方传入 `createAgentServer` 时均被迫写 `new MemorySaver() as never`，因 `createAgentServer` 的 `checkpointer` 类型签名与 `@langchain/langgraph` 版本类型未对齐。应在 `src/server.ts` 正式导出 `createMemoryCheckpointer()` 或修正 `ServerOptions["checkpointer"]` 类型。

##### `apps/agent-host/tests/fixtures/identity.ts`
- **行数**：13 | **职责**：封装真实调用 `POST /api/v1/agent/identity/register` 注册合成测试账号并提取 `Cookie` + `X-BetterMe-Owner` 请求头的 `registerTestIdentity`。 | **使用状态**：`ACTIVE`（被全仓数十个 HTTP 测试复用）
- **目录位置评估**：位于 `tests/fixtures/`，跨包高频复用，宜提升为共享测试工具导出。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/identity.ts:10`：`response.headers.getSetCookie()[0]!.split(";")[0]!` 直接非空断言首个 `Set-Cookie` 即为会话 Cookie，若后续服务端前置下发 CSRF 或区域 Cookie 顺序变化将导致全仓 HTTP 测试雪崩失败。应按 Cookie 名称前缀精确匹配。

##### `apps/agent-host/tests/fixtures/jd-intake.ts`
- **行数**：10 | **职责**：提供 `jd_intake` 合成岗位原文与精确偏移提取结果夹具。 | **使用状态**：`PARTIAL_DEAD_EXPORT`（`metadataResult`、`metadataPromptRequest`、`completeMetadataText` 被外部测试使用，但 `L2` `export const METADATA_VALUES` 在全仓无任何外部导入者，仅文件内部 `L5,10` 自用）
- **目录位置评估**：位于 `tests/fixtures/`，也被 `apps/web/tests/jd-intake-http.test.ts` 跨包引用。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/jd-intake.ts:2`：移除多余 `export` 关键字，仅保留模块私有常量 `const METADATA_VALUES`。

##### `apps/agent-host/tests/fixtures/jd-ocr.ts`
- **行数**：16 | **职责**：生成合法 1×1 PNG Base64 数据流及 `jd_ocr` 任务创建/上传辅助参数。 | **使用状态**：`ACTIVE`（被 `jd-ocr-task.test.ts`、`apps/web` 与 `apps/desktop` 冒烟测试使用）
- **目录位置评估**：位于 `tests/fixtures/`，建议下沉共享测试入口。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/jd-ocr.ts:13`：合成 OCR 文本仍默认写死 `"C# / .NET 工业软件工程师"`。

##### `apps/agent-host/tests/fixtures/legacy-career.ts`
- **行数**：13 | **职责**：直接调用 `buildCareerOrchestrator` 向 checkpointer 灌入旧版历史检查点数据，用于测试只读历史兼容与租户隔离。 | **使用状态**：`ACTIVE`（被 `server.test.ts`、`identity-http.test.ts`、`identity-concurrency.test.ts` 及 `web` 测试使用）
- **目录位置评估**：位于 `tests/fixtures/`，职责清晰。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/legacy-career.ts:7-13`：为了种子化一段静态历史 JSON，每次测试仍需实时运行完整的 `buildCareerOrchestrator` LangGraph 状态机，可替换为冻结的静态 SQLite/JSON 快照以彻底解耦 `@langchain/langgraph` 运行时依赖。

##### `apps/agent-host/tests/fixtures/native-process.ts`
- **行数**：48 | **职责**：提供不启动外部真实 CLI 的纯内存 `FixtureNativeProcess`（模拟 Codex/Claude/Gemini/OpenCode 四套 JSONL 帧、设备码与 Claude OAuth 握手）。 | **使用状态**：`ACTIVE`（被 5 个路由与原生工具测试引用）
- **目录位置评估**：位于 `tests/fixtures/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/native-process.ts:45`：通过 `input.args[0] === "exec" ? "codex" : ...` 硬编码猜测 CLI 类型，若后续适配器调整子命令顺序将误判协议格式。

##### `apps/agent-host/tests/fixtures/project-task-http.ts`
- **行数**：34 | **职责**：将旧版 `UnderstandingSession` 测试调用透明映射至现役 `/tasks`（`kind: "project_understanding"`）HTTP 接口的适配辅助器。 | **使用状态**：`ACTIVE`（被 5 个 HTTP 测试复用）
- **目录位置评估**：位于 `tests/fixtures/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/project-task-http.ts:29-32`：`settled` 固定轮询 `400 × 5ms = 2000ms` 上限，在慢速机器多任务并发测试下偶有偏紧风险。

##### `apps/agent-host/tests/fixtures/social-idp.ts`
- **行数**：63 | **职责**：提供回环签名的合成 Casdoor/OIDC 身份提供方 HTTP 服务 `socialIdp`（支持 PKCE、RS256 ID Token 与模拟授权页）。 | **使用状态**：`ACTIVE`（被 `identity-bootstrap.test.ts`、`social-login-http.test.ts` 及 `apps/web/tests` 引用）
- **目录位置评估**：位于 `tests/fixtures/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/social-idp.ts:35`：`provider_hint` 拼接进 HTML 响应体时虽通过白名单 `find(...)?.label` 映射避免了反射 XSS，但 `new URL(callbackUrl).origin`（`L46`）直接插入 `<a href="...">` 属性未做 HTML 转义示范。

##### `apps/agent-host/tests/fixtures/studio-committee.ts`
- **行数**：53 | **职责**：组合真实 `AgentTaskKernel`、`CareerStudio` 与 `EvidenceBroker` 的委员会测试底座 `createStudioCommitteeHarness`。 | **使用状态**：`ACTIVE`（被 7 个 Studio 与委员会测试复用）
- **目录位置评估**：位于 `tests/fixtures/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/studio-committee.ts:33`：每次首次创建前调用 `(await kernel.listTasks()).some(...)` 全量读取任务列表判断作用域是否已占用，而非使用 `kernel.workspaceBinding()` 轻量接口。

##### `apps/agent-host/tests/fixtures/training-ollama.ts`
- **行数**：18 | **职责**：拦截 `globalThis.fetch` 模拟 `http://127.0.0.1:11434` 本地 Ollama 守护进程的训练生成夹具 `mockLocalGeneration`。 | **使用状态**：`ACTIVE`（被 `training-transfer-model.test.ts` 与 `training-writing-model.test.ts` 引用）
- **目录位置评估**：位于 `tests/fixtures/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/training-ollama.ts:8,14-15`：**[私有 Ollama 分支协议锁死]** 硬编码返回 `{ version: "0.40.16" }` 并强制断言 `payload.model === model + ":local"`，将训练模型套件锁死在未公开的自定义 Ollama 分支协议上。

##### `apps/agent-host/tests/fixtures/windows-powershell.ts`
- **行数**：4 | **职责**：提供剥离继承 `PSMODULEPATH` 环境变量的 `windowsPowerShellEnvironment` 辅助函数。 | **使用状态**：`ACTIVE`（被 `native-account-tools.test.ts` 引用）
- **目录位置评估**：4 行单函数与 `src/native-tools/process.ts` 内部逻辑重复，应直接从生产模块导出并测试生产实现，而非在 `tests/fixtures/` 再写一份拷贝！
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/windows-powershell.ts:2-4`：**[测试测夹具自身而非生产代码]** `native-account-tools.test.ts:39-44` 测试了此夹具函数的过滤行为，存在测试与生产实现脱节风险。应直接导入并测试 `src/native-tools/` 内的真实环境构造函数。

##### `apps/agent-host/tests/fixtures/learning/OFL.txt`
- **行数**：93 | **职责**：保存测试夹具 PDF 内嵌 Noto Sans SC 字体子集所需的 SIL Open Font License 1.1 许可证全文。 | **使用状态**：`ACTIVE`（由同目录 `README.md:17` 引用，满足 OFL 字体子集随仓分发的合规署名义务）
- **目录位置评估**：位于 `tests/fixtures/learning/`，紧邻受许可约束的 PDF 测试夹具，合规且位置正确。
- **关键缺陷与行号**：无缺陷（良好的开源字体合规实践示范）。

##### `apps/agent-host/tests/fixtures/learning/README.md`
- **行数**：25 | **职责**：说明 4 份原创三页合成学习验收 PDF 的用途、内嵌 Noto Sans SC 子集的精确上游 commit/SHA-256 溯源及离线确定性重生成命令。 | **使用状态**：`ACTIVE`（测试夹具溯源与许可证说明文档）
- **目录位置评估**：位于 `tests/fixtures/learning/`，位置合理。
- **关键缺陷与行号**：
  - `apps/agent-host/tests/fixtures/learning/README.md:22`：文档引用的重生成脚本路径 `scripts/create-learning-fixtures.py` 在当前仓库 `scripts/` 下并不存在（未随仓提交或已移除），使第三方维护者无法按文档复现构建这 4 份 PDF 夹具。应补交该生成脚本或修正文档说明。

---

## 全分片架构总结与开源化改造路线图（`apps/agent-host` 493 文件 / 133,751 行总览）

### 一、分片规模与健康度全景统计
- **覆盖率核验**：`shards["audit-agent-host"]` 共 **493 / 493 个文件**（**133,751 行**），横跨 9 个审计批次（B1 内核与主服务 `50` 文件、B2 任务/计划/运行/能力 `41` 文件、B3 多模型运行时路由 `19` 文件、B4 跨端硬件桥接 `15` 文件、B5 职业工作台与分身 `42` 文件、B6 评测/成长/Vork `46` 文件、B7 身份/隐私/远程源/沙盒 `51` 文件、B8 运维与基准脚本 `32` 文件、B9 测试套件与夹具 `197` 文件），实现 **零遗漏逐行审计**。
- **超标大文件（`>=600` 行）分布**：全分片共识别并制定精确行号拆分/处置方案的大文件 **44 个**（其中生产源码 `src/` **30 个**、基准脚本结果 `scripts/` **6 个**、测试套件 `tests/` **8 个**），典型极值包括：
  - `scripts/career-strategy-benchmark/results/full-experiment-summary.json`（`7,733` 行）与 `baseline-all-merged.json`（`5,411` 行）：合计 `21,293` 行未脱敏基准转储 JSON。
  - `tests/phone-use.test.ts`（`3,857` 行）与 `src/phone-use/navigator.ts`（`3,176` 行）：手机 GUI 自动化招聘采集单体。
  - `src/vork/scenes.ts`（`1,739` 行）、`tests/device-mirror.test.ts`（`1,537` 行）、`src/kernel/service.ts`（`1,376` 行）、`src/server.ts`（`1,301` 行）、`src/phone-use/vision-bridge.ts`（`1,241` 行）、`src/device-mirror/android-scrcpy.ts`（`1,229` 行）、`tests/antigravity-acp.test.ts`（`1,027` 行）。

### 二、五大 P0 级开源与通用桌面 Agent OS 阻断项（附精确 `path:line`）

1. **[P0-1 隐私/合规阻断] 真实第三方求职者敏感简历、离职纠纷与雇主项目细节直接明文入库 + 生产提示词定向过拟合**
   - **证据**：`apps/agent-host/scripts/career-strategy-benchmark/fixture.ts:24,48-90,324` 明文提交真实姓名拼音简历路径（`zhanghaidong-software engineer.pdf`）、真实 Gemini 会话链接（`https://gemini.google.com/app/417314fa848528f2`）、真实前雇主（中科新松、上海大界）、真实项目与敏感协商解除劳动合同经过；同目录 `results/*.json`（8 个文件共 `21,293` 行 / `1.9 MB`）将 19 组长对话反复冗余入库 3 遍。
   - **更严重的架构污染**：为使轻量化模型在该单一案例上跑出 100 分（见 `full-experiment-summary.json:5600-7733`），开发者将评测评分细则（`.NET 8 / ABP vNext / OpenIddict`、4 个月短期经历、协商解除 N+1、大专学历、1 月中旬保底线与英文救场逐字稿）直接写死进 `apps/agent-host/src/chat/instructions.ts:10-25`（`AGENT_CHAT_INSTRUCTIONS`，被生产内核 `apps/agent-host/src/kernel/free-chat.ts:3,41` 注入所有默认 `free_chat` 任务），而 `apps/agent-host/tests/free-chat-task.test.ts:315,325,328` 也在 JSON 转义修复模拟响应中复用了同一候选人画像（`Male \| Age: 24`、`90 天无差旅外企方案`、`18K+`）。
   - **根治方案**：从 Git 历史彻底清洗 `scripts/career-strategy-benchmark/` 真实人物数据并将 `results/` 加入 `.gitignore`；剥离 `src/chat/instructions.ts:10-25` 中的个人求职案例硬编码（及 `tests/free-chat-task.test.ts:315` 中的个人画像模拟载荷），重构为领域无关的宿主对话内核 + 可插拔 Domain Skill Prompt Pack。

2. **[P0-2 社区可用性阻断] 仓内分裂的两套互斥 Ollama 版本宇宙（锁死未发布私有分支 `0.40.15+` / `0.40.15–0.40.16`）**
   - **证据**：`apps/agent-host/src/privacy/local-ollama.ts:29-30`（要求版本号 `>= 0.40.15` 且 `< 1.0.0`，见 `tests/career-privacy-ollama-limits.test.ts:42-47` 对 `0.40.15`/`0.40.16`/`0.41.0` 的测试）与 `apps/agent-host/src/sandbox/coding-engine.ts:186,220,296`（双版本严格白名单仅限 `0.40.15`/`0.40.16` 且强制要求请求模型名追加非标准 `:local` 后缀，被 `tests/sandbox-coding-engine.test.ts:43-58`、`tests/training-kits.test.ts:315,447` 锁死）完全拒绝所有上游官方 Ollama 版本（`0.5.x`–`0.15.x`）；而同仓 `apps/agent-host/src/sources/egress-policy.ts`（见 `tests/remote-sources-security.test.ts:342`）却要求标准官方版本号格式（如 `"0.15.2"`）。
   - **后果**：外部开源用户安装官方 Ollama 后，隐私脱敏、Studio 委员会、PDF 双语翻译、成长训练工坊与沙盒编程工作台 **100% 报错不可用**。
   - **根治方案**：移除硬编码私有分支版本号与 `:local` 专有标签，统一抽象单一 `LocalOllamaTransport`，改用回环地址强校验 + OpenAI/Ollama 真实能力探测 + 模型 `sha256 digest` 固定保障离线确定性。

3. **[P0-3 多租户与物理设备安全阻断] 新兴硬件/桌面自动化子系统脱离 `makeOwner` 隔离与交互租约（Interaction Lease）体系**
   - **证据**：早期核心子系统（`kernel/`、`career-studio/`、`growth/`、`sources/`、`identity/`）严格执行 `owners/<principal.id>` 目录隔离、每次 I/O 前后的 `access.valid()` 会话租约核验与 SQLite/JSON CAS；但后期合入的四大跨端能力打破了这一架构防线：
     - `apps/agent-host/src/cua-driver/service.ts:127-130,338-341,402-404,640`：全进程单例共享同一个宿主 GUI 操控 MCP 守护进程（子进程继承宿主全量环境变量），且自主视觉操控循环未接入 `AgentTaskKernel` 根账本、`ModelUsageMeter` 或会话吊销中断门禁。
     - `apps/agent-host/src/device-mirror/index.ts:717` 与 `apps/agent-host/src/phone-use/index.ts:95-210`：顶层实例化进程全局 `deviceMirrorService` 单例且无物理设备级排他租约（Device Lease），多租户或多标签页可并发向同一台物理 iPhone/Android 注入冲突触控指令。
     - `apps/agent-host/src/antigravity/service.ts:138-163,196-199,296-306,773-774`：`default` 槽位直读宿主共享 `~/.gemini/oauth_creds.json`，新建槽位落入宿主全局 `~/.betterme-agy-profiles/<profileId>` 而非严格绑定 `owners/<principal.id>` 私有根。
   - **根治方案**：在 `kernel/` 下引入统一的宿主物理资源排他锁 `HostHardwareLeaseManager`（覆盖桌面 CUA、USB/Wi-Fi 手机镜像与手机自动化会话），强制所有自主循环作为受控 `AgentTask` 运行，登出或租约失效毫秒级 `abort()` 硬件动作。

4. **[P0-4 架构分层反转与三代执行器并存] 通用 Agent OS 内核与单一中文求职业务深度缠绕**
   - **证据**：
     - **反向依赖前端**：后端 `src/` 5 处与 `tests/` 3 处直接穿刺导入 `apps/web/src/*` 或 `apps/job-service/src/*`（如 `src/job-search/preview.ts` 引用前端 Atlas 组件、`tests/career-studio-architecture.test.ts:14` 引用 `../../web/src/lib/architecture-lab/index.ts`、`tests/career-studio-verified-jobs.test.ts:10-11` 引用 `../../job-service/src/*`）。
     - **三代执行栈并存**：① 第一代 `runs/` + LangGraph `graphs/{career,jd-match}`（HTTP 已 `410` 退役，但源码、依赖与测试仍全量保留）；② 第二代独立领域服务 `understanding/service.ts` + `chat/chat-service.ts`；③ 第三代统一事务内核 `kernel/service.ts`（却被命名为 `CareerTaskError` / `career-tasks-v1`，内部硬塞 12 种求职专用任务分支）。
     - **通用能力被求职命名锁死**：`phone-use/`（通用移动端 GUI Agent 底座却硬编码 BOSS/猎聘卡片解析）、`career-studio/replay-feedback.ts`（通用检查点时间旅行/分叉引擎）、`privacy/`（通用本地 PII 脱敏出境网关）均与中文简历字段强绑定。
   - **根治方案**：彻底退役删除第一代 `graphs/` 与冗余双轨适配器；将 `AgentTaskKernel` 更名提纯为领域无关的 `@better-me/kernel`（通过 `TaskKindPlugin` 注册表按需挂载 `career-pack`、`learning-pack`、`coding-pack`、`mobile-automation-pack`）。

5. **[P0-5 工程基础设施缺口] `tests/` 与 `scripts/` 零 `tsc` 类型检查、损坏的发布脚本与个人路径残留**
   - **证据**：`apps/agent-host/tsconfig.json:8` 漏检全部 `197` 个测试文件与 `32` 个脚本（共 `61,953` 行代码零类型保护：`37,481` 行测试 + `24,472` 行脚本）；`apps/agent-host/package.json:16` `"test:casdoor:live"` 调用的 `scripts/verify-casdoor-live.ts:71-72` 仍在请求已退役的 `410` 路由；`src/evals/runner.ts:201-204,240` 丢弃 100% LLM Judge 计费成本；`tests/career-studio-browser-host.ts:16` 硬编码 `<USER_HOME>/.local/lib/vork/vork`，多处测试硬编码 `nanfengovo`。
   - **根治方案**：启用覆盖 `src + tests + scripts` 的 `tsconfig.test.json` 门禁，清理个人路径/账号硬编码，修复测试集 12 处临时目录与 SQLite 句柄泄漏，将 `tests/` 升级为分层模块化目录。
