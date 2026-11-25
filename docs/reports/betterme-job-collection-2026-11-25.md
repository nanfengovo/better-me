# BetterMe 岗位采集与后台寻岗 · 2026‑11‑25

在本地 `agent-os` 的 `8b147c9c8ac2105aaa98cb1c10fefd0b3a4998e0` 上实施。开工时工作区已有 168 项未提交变更。本轮沿用原工作区和现有依赖，验证使用合成岗位、合成身份、临时 SQLite 和独立桌面配置目录。

## 实现与主要文件

| 范围 | 实现 | 主要文件 |
| --- | --- | --- |
| Workday 关闭和失败恢复 | 详情证据先核对发布租户、招聘站、原生 ID 和 URL。三种明确关闭信号传到后台收件箱。临时故障有次数上限和退避，遵守 Retry-After。需要登录或验证的请求暂停，SQLite 保存处理位置、关闭证据及可恢复结果。 | `packages/source-adapters/src/{workday-job-search,web-discovery-request,web-job-discovery-agent}.ts`、`apps/job-service/src/background-job-watch.ts` |
| 候选身份和历史兼容 | 岗位身份以发布系统和租户或来源为作用域。经证据支持的同源 URL 进入别名表，跨来源记录保留独立身份。迁移保留现存旧记录 ID 和首次发现时间，并按原文重算出差匹配。历史上已经覆盖的数据需要重新发现。 | `apps/job-service/src/{official-job-identity,background-job-watch,official-job-discovery}.ts` |
| 搜索输入和运行时能力 | 公司点击冻结本次关键词、公司、来源和地区。官网用同地点上的城市与区县证据核对。平台链接、专用窗口、浏览器恢复和取消复用规范化搜索请求。根据宿主能力提供采集渠道，提示能力未配置、读取失败与实际返回空结果。 | `apps/web/src/components/{AtlasWorkspace.tsx,atlas/atlas-search-plan.ts,atlas/PlatformSearchSessionPanel.tsx}`、`apps/web/server/{jd-search-api,jd-session-router}.ts`、`packages/source-adapters/src/{platform-search,local-match}.ts` |
| 观察与 JD 版本 | 相同原站链接继续使用既有岗位 ID。再次观察保留时间记录，正文变化追加不可变快照，同内容复用快照。旧详情迟到时写入历史，公开当前版本依据较新的观察。收件箱经授权保存单岗后，携带已保存快照进入既有 JD 匹配入口。 | `apps/job-service/src/{official-job-discovery,projection,http,repository}.ts`、`apps/web/src/components/{BackgroundJobWatch,AtlasWorkspace}.tsx` |
| 出差、技术词与新鲜度 | 按出差字段和相关子句解析明确无出差、百分比和频率。矛盾与未知进入核对或相关线索。JavaScript 的默认扩展只包含技术同义表达。收件箱按实际当前时钟计算新鲜度，暂停期间也会变旧。 | `packages/source-adapters/src/{official-job-preferences,job-watch-match}.ts`、`apps/web/src/lib/job-search-synonyms.ts`、`apps/web/src/components/BackgroundJobWatch.tsx` |
| JSON‑LD 续采 | 按执行身份、来源配置和搜索范围在仓库 SQLite 保存游标。页写入失败时保留原位置，跨次刷新和重启可推进至清单队尾，超时详情下轮优先重试一次。清单或配置变化时重新枚举，旧岗位的可申请状态沿用已有证据。 | `packages/source-adapters/src/adapters/jobposting-jsonld.ts`、`apps/job-service/src/{application,repository}.ts` |
| 国内平台读页 | BOSS、猎聘和 51job 的批量搜索发现登录或验证后保持在可见窗口，原搜索页面再次出现可核对内容才继续。去掉采集路径上的浏览器指纹伪装和 Cookie 存在性推断。单岗详情校验来源身份和可见正文。智联增加单职位链接的专用窗口读取，并拒绝匿名折叠、其他岗位或推荐摘要。 | `apps/web/server/{jd-live-cdp-capture,jd-persistent-browser,jd-browser,jd-extractor,jd-real-chrome-launcher}.ts`、`apps/web/src/lib/{jd-source,jd-link-parser}.ts`、`apps/web/tests/fixtures/zhaopin/standalone-guest.html` |

复用了 SourceRegistry、既有来源、观察、快照、SQLite 和前端任务恢复。后台网页检查点写入原寻岗 SQLite，交接 JD 匹配沿用既有 Agent 入口。队列设计参考 Crawlee 的重试与最终失败回执，平台适配参考 community-portals 的来源隔离和脱敏夹具。JobSpy 保留为需要海外覆盖时再评估的候选。 [Crawlee](https://crawlee.dev/js/api/basic-crawler/interface/BasicCrawlerOptions) · [community-portals](https://github.com/ai-job-search-dev/community-portals)

## 证据边界

- 智联真实匿名可见页面显示“登录查看完整内容”，正文区使用 `describtion-card__detail-content--guest-clamp`。结构夹具替换了岗位内容和身份。登录后完整正文流程通过合成浏览器会话验证。本轮真实验收止于匿名遮挡，智联批量采集未开放。
- Workday、BOSS、猎聘与 51job 的本轮自动化回归使用合成响应、浏览器结构夹具和临时数据库。四家国内平台的真实授权账号、验证码处理后的实际可见页和覆盖率仍待验证。
- 后台寻岗跨进程恢复。前台官网探索会话仍使用既有内存有效期。真实站点长期限流、清单反复变动以及来源页面结构迁移均可能降低单轮覆盖。
- 本轮没有导入真实简历、岗位或私人投递信息，没有修改原数据库、提交代码或推送。

## 验证命令和结果

| 命令 | 结果 |
| --- | --- |
| `node --import tsx --test --test-concurrency=4`，输入全套来源适配器、岗位服务和 15 个采集／平台／后台收件箱前端测试文件 | 1,040 通过，3 项条件跳过 |
| `node --import tsx --test --test-concurrency=2`，输入 `atlas-workspace.test.tsx` 和 `atlas-connection-restore.test.tsx` | 111/111，包含首轮整仓发现的 Atlas 失败 |
| `node --import tsx --test`，输入 `jd-standard-profile-stop.test.tsx` 与 `harvest-pipeline-cas-retry.test.ts` | 15/15，通过八个固定平台配置目录核对和两条 C# 同义词的逐项失败回执 |
| `node --import tsx --test --test-name-pattern='读取或检查取消'`，输入 `jd-browser-session-edge.test.tsx` | 51job 的本地 Chromium 隔离合成读页重新通过 |
| `pnpm typecheck`、`pnpm lint` | 类型任务 20/20，ESLint 零警告 |
| `pnpm build`、`pnpm desktop:build` | 各 11/11 |
| `pnpm test:desktop` | 27/27 |
| `pnpm desktop:dist --dir`、`pnpm desktop:smoke` | 独立目录离线打出 macOS arm64 应用，隔离用户目录启动、渲染和自有 runtime 退出通过 |
| `pnpm test` | 首轮整仓测试 5,529 通过、51 失败、1 取消、20 跳过，期间修复的采集相关用例随后定向重跑 |
| `pnpm test:resume-quality` | 97 通过，1 个比较流程测试超过 300 秒 |
| `git diff --check` | 通过 |

首轮整仓用例中，岗位地图能力探测的触发边界、首轮平台捕获竞态、两组旧前端夹具的预期已修正。其余失败涉及 Agent 运行时或任务根、3D 场景、写作草稿、Studio 和偏好等。写作草稿与 3D 场景的四个断言在干净 HEAD 重现。两条 Agent Host 断言在干净 HEAD 通过，在原工作区单独复跑仍失败。

真实 Chrome 与临时 SQLite 运行 `tests/ui-lab/collection-consistency.config.ts` 和 `collection-consistency.browser.js`，使用合成平台回执。两条上海匹配岗位入库，原 22 条合成岗位及来源记录仍可访问，索引／本轮结果可切换，详情可打开。390 px 窗口确认列表无横向溢出。BOSS 浦东参数由搜索计划和专用会话的集成测试核对。

桌面构建缓存增加了对实际打包的 Web 服务和共享源码的依赖。将 `turbo run build --filter=@better-me/desktop --dry=json` 与成品资源比对，确认新版服务代码进入 Electron 包。 [Turborepo 构建输入配置](https://turborepo.dev/docs/reference/configuration#inputs)

独立成品和两个本机目标的 704 个 Web 文件、4 个桌面构建文件均逐项通过 SHA‑256 对照，ASAR 头和严格签名通过，包内 arm64 原生 SQLite 在 Electron 中使用内存数据库执行查询成功。相邻 `BetterMe.app` 和仓库 `release/darwin-arm64/mac-arm64/BetterMe.app` 已同步。仓库内成品同步后的第二次隔离启动也通过。旧应用保存在 `output/.app-backups/job-collection-2q539i1v/`。本轮生成本机临时签名 app，分发用安装包和公证未更新。
