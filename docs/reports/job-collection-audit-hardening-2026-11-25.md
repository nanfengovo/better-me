# BetterMe 岗位采集审计实施记录 · 2026-11-25

分支 `agent-os`，HEAD `8b147c9`。本次在已有未提交修改的工作区实施，沿用 SourceRegistry、现有岗位与观察模型、SQLite、Agent 内核及采集日志。改动从 11 月 25 日的本地实现继续推进。此前已经落地的搜索条件冻结、出差条件、详情内容哈希、抓取 checkpoint 和收件箱单岗进入 JD 匹配记录在同目录的 `betterme-job-collection-2026-11-25.md`。

## 从搜索到保存

| 审计项 | 本地实现及保留的行为 | 主要文件 |
| --- | --- | --- |
| P0-1、P1-4、P1-9 批次恢复 | 导入遇到较旧卡片时逐卡返回跳过回执，其余卡片可以提交。并发重放覆盖准备和正式提交两个阶段，使用原幂等键找回提交结果。切换工作台页面可以继续采集，停止期间等待在途请求排空。多词搜索保留后续词的登录或验证回执。 | `apps/job-service/src/reviewed-cards.ts`，`apps/web/src/components/atlas/{harvest-pipeline,harvest-journal-store,harvest-recovery-controller}.ts` |
| P0-4、P0-5、P1-1、P1-5、P1-6、P2-2 浏览器 | 默认受管入口让同一平台的教练、单岗位、批量搜索共用可见浏览器配置，各操作单独占用标签页。显式 CDP 仍可使用。收回失效标签，隔离平台连接，只关闭有归属证据的进程。Windows 原生预检移除了固定网卡编号和日期目录。搜索回执核对平台、当前词和页面身份；先做轻量轮询，再读取可见快照。BOSS 公司名、字体乱码薪资与隐藏推荐卡有专门回归。 | `apps/web/server/{jd-managed-live-search,jd-persistent-browser,jd-live-search-tabs,jd-live-cdp-capture,jd-live-search-cards,jd-managed-browser-proxy,jd-gate-patterns}.ts` |
| P1-3、P2-3 卡片证据 | 行政区、城市、薪资周期、薪数、实习和远程条件来自可见原文，保留原始字段。单岗完整 JD 与已确认的地点有独立证据。移除把推测的企业性质写为人工确认的路径。地图精确地址缓存区分区县与楼栋。未持久化的旧采集 HTTP 动作返回 410。仍有界面调用的公开岗位预览复用适配器字段处理。 | `packages/source-adapters/src/disclosed-card-fields.ts`，`apps/job-service/src/{background-enrichment,office-address-provider}.ts`，`apps/web/src/components/atlas/live-platform-auto-import.ts`，`apps/web/server/opportunity-sources.ts` |
| P0-2、P0-3 网络与运行时 | 直连和代理逐跳校验目的地址；代理在已校验的地址建立 CONNECT 隧道，在其中按原主机名建立 TLS。Workday 只读 CXS 搜索限定发布站、路径、请求字段与页数。桌面和服务端启动共享代理与可选地理配置，Agent 获得实际启动的本机岗位服务地址。网关按能力开放静态 JD、公开来源预览和地点搜索。 | `packages/source-adapters/src/{transport,contracts,workday-job-search}.ts`，`apps/job-service/src/{runtime-defaults,configured-application}.ts`，`apps/desktop/src/runtime/server.ts`，`apps/web/server/{runtime-server,runtime-gateway}.ts`，`apps/agent-host/src/career-studio/verified-jobs.ts` |
| P0-6、P1-2 身份与关闭 | 收件箱与主库核对发布系统、租户或来源和原生编号。同一 Workday 岗位的语言链接可以映射到原岗位；旧 URL 改发新编号时分别保留历史。明确关闭的证据从收件箱持久队列传入主库并追加观察。连续 404/410 需要分次核对同一详情三次；临时故障、列表未覆盖与其他岗位页面不构成关闭证据。复核有下次执行时间，队列可继续处理其他岗位。 | `apps/job-service/src/{official-job-identity,official-job-closure,official-job-discovery,background-job-watch,projection}.ts`，`packages/source-adapters/src/{official-job-page,web-job-discovery-agent}.ts` |
| P1-7 官方来源 | 修正 Workable 分页偏移、Lever 地点和欧洲站、Ashby 薪资周期、Greenhouse 地点及公开薪资。JSON-LD 支持 `mainEntity` 下的岗位与过期时间，HTML 转文本保留技术泛型。Workday 搜索后按规范详情再次核对，仍支持已配置的旧入口。 | `packages/source-adapters/src/adapters/{workable,lever,ashby-fields,greenhouse,common,jobposting-jsonld}.ts`，`packages/source-adapters/src/jobposting-jsonld-reader.ts` |
| P1-8、P2-5 存储与查询 | `jobs.sqlite` V8 增加九个索引。人工确认、薪资撤销、归并与拆分按涉及的岗位或裁决读取数据。撤销新薪资裁决可逐字段还原，旧回执缺少原值时保留可得证据并标为待核实。候选归并在循环前校验数据集。IndexedDB v2 兼容旧批次、减少卡片副本，并在事务中维护记录数。JD、OCR 和导入任务只查询当前账号内的任务类型和工作区。 | `apps/job-service/src/{repository,repository-schema}.ts`，`packages/opportunities/src/reconciliation.ts`，`apps/web/src/components/atlas/{harvest-journal-idb,harvest-journal-schema,harvest-journal-store}.ts`，`apps/agent-host/src/kernel/task-journal-store.ts`，`apps/web/src/services/jd-*-task-client.ts` |
| P2-1、P2-4、P2-6 搜索与匹配 | 关键词可在完整岗位名中替换。默认使用同义词，深度搜索才扩大至相邻方向，C# 和 .NET 可在深度搜索互相扩展，JavaScript 保持独立。学历按可比较等级判断。缺学历材料时单独标为待核对，经历中出现相同技术词也不能填补学历。入口按实际能力展示，浏览器名称适配运行环境。 | `apps/web/src/lib/job-search-synonyms.ts`，`packages/core/src/project/jd-decomposition.ts`，`apps/web/src/components/atlas/`，`apps/web/src/components/JdMatchModal.tsx` |

## 验证与复现

| 执行范围 | 结果 |
| --- | --- |
| `node --import tsx --test --test-concurrency=2 packages/source-adapters/tests/*.test.ts` | 完整适配器套件 362 通过 |
| `node --import tsx --test --test-concurrency=2 apps/job-service/tests/*.test.ts` | 最终完整岗位服务套件 382 通过，3 项可选规模基准跳过。含新增的 V7→V8 兼容用例 |
| `pnpm test:opportunities` | 岗位数据模型与归并等测试 152/152 |
| Web 的 Atlas、采集恢复、JD 与运行时，以及首轮失败的 4 个岗位服务测试文件，用 Node 测试运行器分组执行 | 164 个文件，共 2,038 通过，6 项可选规模基准跳过。含 657 项 Atlas、196 项采集、1,149 项 JD/运行时和 36 项岗位服务复验 |
| 浏览器生命周期、门禁、卡片提取与运行时集中回归 | 334 通过，1 个有条件用例跳过。与上一组部分重合 |
| `pnpm --filter @better-me/core build`，`node --test packages/core/tests/{jd-decomposition,e2e-jd-resume-flow}.test.mjs` | 10/10。含旧版 `profile.education` 及缺证时误用项目经历的反例 |
| `pnpm test:desktop`，`pnpm typecheck`，`pnpm lint`，`pnpm build`，`pnpm desktop:build` | 桌面 27/27，类型任务 20/20，ESLint 零警告，两项构建各 11/11 |
| `pnpm desktop:dist --dir` 与 `pnpm desktop:smoke` | 使用隔离暂存树、私有测试目录及本机缓存打包。仓库产物为 `release/darwin-arm64/mac-arm64/BetterMe.app`；校验 Web、桌面资源、ASAR、arm64 SQLite、签名与隔离启动 |
| `pnpm test` | 整仓首轮主测试组 5,587 通过、31 失败、20 跳过。4 项采集交叉用例在修复后通过（补全 outbox、旧卡片、归并回执、Atlas baseline HTTP）；1 项 OAuth 临时目录清理在 Node 24 单跑未复现。另 26 项随后仍可复现，涉及任务运行时与模型绑定、Studio、写作、偏好及 3D 场景等。首轮失败后未执行根脚本串联的简历质量评测 |

各测试组有交集，不能将通过数相加作为唯一用例数。SQLite 历史迁移使用临时构造的 V7 数据库，验证完整快照、原 revision/epoch、旧游标及新增岗位的增量同步，并检查快照与薪酬撤销查询的索引计划。代理通过本地 CONNECT 和 TLS 握手起始报文验证目标地址与 SNI。账号隔离使用合成账号及本机 HTTP，未触发真实推理。上述验证未读写用户的岗位和投递记录。

### 分组复验命令

以下命令从仓库根目录运行。Web 分组使用 Node 26.7.0，任务过滤的补充 HTTP 回归在 Node 24.22.3 上单独复核。两条 Edge 专项未计入 68 个文件的 JD 组。

```sh
rg --files apps/web/tests | rg '/(atlas-[^/]+|background-job-watch-ui)\.test\.tsx?$' | sort | xargs node --import tsx --test --test-concurrency=2
rg --files apps/web/tests | rg '/(harvest-[^/]+|opportunity-harvest-pipeline|live-platform-[^/]+|platform-[^/]+)\.test\.tsx?$' | sort | xargs node --import tsx --test --test-concurrency=2
rg --files apps/web/tests | rg '/(jd-[^/]+|agent-workspace|runtime-[^/]+|opportunity-sources(-recency)?|network-geolocate|job-source-badges)\.test\.tsx?$' | rg -v '/(jd-browser-session-edge|jd-verification-network-edge)\.test\.tsx?$' | sort | xargs node --import tsx --test --test-concurrency=2 --test-skip-pattern='真实本地Edge'
node --import tsx --test --test-concurrency=2 apps/job-service/tests/{background-enrichment-worker,reviewed-cards,reviewed-cards-http,reconciliation}.test.ts
node --import tsx --test apps/job-service/tests/incremental-projection.test.ts
node --import tsx --test apps/web/tests/jd-intake-http.test.ts
```

## 真实平台和发布边界

- 智联真实匿名页面提示登录才能查看完整内容，匿名折叠结构已有脱敏夹具。真实流程停在本人登录处。智联列表批量与拉勾适配仍未开放，四个平台均未完成授权账号下搜索、卡片核对、完整 JD 的全流程验收。未接入新的海外聚合商。
- Windows 原生浏览器/代理采用夹具验证；实际 Windows 设备、外部企业代理和真实高德调用仍待实测。Docker 走过本机网关的 HTTP 集成测试；此次未运行 Docker 容器。本轮也未执行大型数据量基准，不能据此报告耗时或内存改善比例。
- 为照顾现有调用，只读的公开岗位预览继续保留；`repository.ts` 的人工裁决使用局部读写，备份、恢复和全局候选枚举仍涉及全库。完整的物理模块拆分留待后续。既有学历分类规则继续决定混合条件归属。
- 开发前端在 `127.0.0.1:5173`，岗位服务和 Agent Host 分别在 `5178`、`5179`。岗位和 Agent 服务复用既有实例。仓库内 `.app` 是本机 ad-hoc 签名的 arm64 成品；相邻正在承载智联登录的运行实例继续使用原副本。首次打包前的仓库副本保存在 `output/.app-backups/collection-audit-final.iT4wrM/BetterMe.app`，最终替换前的中间版保存在 `output/.app-backups/collection-audit-current.ZKGMBC/BetterMe.app`。本次未提交、推送或发布安装包。
