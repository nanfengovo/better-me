# 04 — Web Shell、本地网关服务与基础设施逐行审计台账 (`audit-web-shell`)

- **审计分片 (`shard`)**：`shards["audit-web-shell"]`（共 **667 个文件**，约 **191,606 行文本代码/样式/配置** + 静态二进制资源）
- **覆盖范围**：`apps/web` 根构建与开发网关配置、`public/*` 静态资源、`scripts/*`、`apps/web/server/*`（本地运行时网关、网络代理、地理通勤与 CDP 招聘采集服务）、`src/{main.tsx,App.tsx,vite-env.d.ts}`、`src/app-shell/*`、`src/design-system/*` + `src/styles/*` + 根级全局 CSS、`src/services/*`、`src/lib/*`、`src/components/desktop/*`（Sequoia 桌面壳层、窗口管理、灵动岛、小组件、iPhone/Android 投屏与 Phone-Use 采集抽屉）、`src/components/composer/*` + 根级共享壳层组件，以及对应的 `apps/web/tests/*`（含 `tests/ui-lab/*`）全部测试套件。
- **核心评估标尺**：**面向开源就绪的通用桌面 Agent OS（Open-Source-Ready General Desktop Agent OS）**
  1. **模块化桌面 OS 壳层与窗口架构**：OS Shell / Window Manager / Dock / MenuBar / Dynamic Island 是否与单一垂直业务（简历编辑）彻底解耦，支持插件化 Micro-App 注册与生命周期治理。
  2. **CSS Token 纪律 vs 巨石覆盖战**：语义 Token 分层、`@layer` 级联秩序、`!important` 特异性军备竞赛、多层 `backdrop-filter` 合成器开销。
  3. **网关与服务端边界安全 (`apps/web/server/*`)**：多租户 `ownerId`/Session 隔离、CORS/CSRF、受控出网 SSRF 防护、本机子进程/AppleScript/Swift/Chrome CDP 调用安全、macOS 平台硬编码耦合。
  4. **状态管理、可扩展性与渲染性能**：巨型组件状态耦合、KeepAlive DOM 驻留膨胀、高频指针/流式解码重渲染、首屏包体积与懒加载边界。

---
## Batch 1 阶段总结：Web 根工程配置、静态资源与本地网关/地理核心服务 (`apps/web` Root / `public/*` / `scripts/*` / `server/*` Core)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **前端 SPA 包 (`@better-me/web`) 与重型 Node 宿主网关/爬虫依赖混装 (`apps/web/package.json:11,20-39`)**：`@better-me/web` 同时承载纯浏览器 UI、Docker 多租户统一反向代理网关 (`runtime-gateway.ts` / `runtime-server.ts`)、macOS 原生 Swift 定位/地图编译器 (`macos-corelocation.ts` / `macos-mapkit-geo.ts`) 以及 Playwright 招聘浏览器控制层。更严重的是，`package.json:11` 的 `"lint": "eslint src"` 完全漏掉了 `apps/web/server/*`（55 个服务端文件、2.16 万行）与 `apps/web/tests/*`，且 `tsconfig.node.json:1-14` 未开启 `noUnusedLocals` / `noUnusedParameters`。
- **严重跨应用源码越界引用（Layering Violations）**：
  - `server/runtime-server.ts:1-2,8-11,14` 直接使用相对路径跨越应用边界导入 `../../job-service/src/*` 与 `../../agent-host/src/*` 的内部文件；
  - `server/commute-router.ts:23` 与 `server/office-reverse-lookup.ts:7` 直接导入 `../../../apps/job-service/src/office-address-provider`；
  - `server/harvest-pipeline.ts:3,16` 与 `server/nearby-companies.ts:3-6` 反向导入前端 UI 目录 `../src/components/atlas/company-intelligence-catalog`！服务端与前端组件层形成双向网状缠绕。
- **网关多租户边界与内网探测漏洞（P0 安全缺陷）**：
  1. **`runtime-gateway.ts:184,608-618` 头透传风险**：在 `sessionGatedMode` 下转发 `/api/v1/jobs/*` 时会用会话验证后的 `session.principal.id` 强制覆盖 `X-BetterMe-Owner`；但转发 `/api/v1/agent/*` (`agent === true`) 时 `ownerOverride` 传了 `undefined` (`617`)，导致 `proxy()` 在注入最高权限内部 `Bearer <agentToken>` 的同时，原样透传了客户端伪造的 `req.headers["x-betterme-owner"]` (`184`)！
  2. **`network-proxy.ts:358-375,509` + `runtime-gateway.ts:562-569` 非管理员代理 SSRF / 内网端口扫描原语**：网关仅对 `PUT /api/network/settings` 与 `PUT /api/network/amap-key` 校验了 `session.isAdmin` (`runtime-gateway.ts:566`)，却允许任何普通登录用户调用 `POST /api/network/test` 提交任意 `proxyUrl`（如 `http://127.0.0.1:6379` 或容器内网地址）并返回精确的 `ECONNREFUSED` / `TIMEOUT` 连接诊断，同时 `GET /api/network/detect` 与 `GET /api/network/geolocate` 向任意租户暴露宿主机物理网卡地理位置、环境变量代理与本机开放端口。
  3. **`nearby-companies.ts:712-788` SQLite 跨租户数据泄漏**：`fetchLocalIndexedNearbyEmployers` 直接以 `node:sqlite` 打开 `jobs.sqlite` 全表查询 `locations / jobs / companies`，未附带任何 `owner_id` 过滤条件。
- **严重的个人化/单地域（中国上海/半导体）硬编码与算法重复**：
  - **WGS-84 ↔ GCJ-02 转换函数三处复制粘贴且外海边界误判**：在 `@better-me/opportunities` 已提供标准实现的情况下，`macos-mapkit-geo.ts:10-75` 与 `nearby-companies.ts:489-548` 各自分别重写了一套粗粒度矩形框 `[72.004..137.8347, 0.8293..55.8271]` 判断，将台湾、香港、澳门、韩国、日本九州/冲绳等地区全部误判为中国大陆并在调用 MapKit 前强行偏移约 500 米 (`macos-mapkit-geo.ts:302,378`)。
  - **全球地址被强制锁死为 `"CN"`**：`office-reverse-lookup.ts:490-491` 写出了 `else if (/[\u4e00-\u9fa5]/.test(...)) countryCode = "CN"; else countryCode = "CN";` 的恒真双分支 Bug，导致任何纯英文海外岗位地址在未显式传 `countryCode` 时全部被标记为 `CN`，进而在 Nominatim 检索 (`963`) 时附加 `countrycodes=cn` 导致海外地址 100% 检索失败；`network-geolocate.ts:455` 同样将 macOS CoreLocation 定位结果硬编码为 `countryCode: "CN"`。
  - **作者本机绝对路径与个人偏好硬编码**：`scripts/verify-ai-penetration-filter.mjs:5` 硬编码 `<USER_HOME>/.gemini/antigravity/brain/...`；`macos-corelocation.ts:33` 硬编码 `io.github.nanfengovo.betterme.location`；`macos-mapkit-geo.ts:176` 硬编码搜索 `"半导体"`；`harvest-pipeline.ts:67,204,300,350` 与 `commute-router.ts:263` 缺省城市全部回退 `"上海"`。
- **静态产物与构建体积隐患**：`public/speech/vosk-cn-v1/vosk.js` 在 Git 中直接提交了 **5.80 MB** 的内联 Base64 WASM 单文件（超过 `runtime-gateway.ts:260` 的 4MB 缓存上限，每次请求均触发流式实时 Brotli 压缩）；`cesium-assets.ts:59` 在每次 `vite build` 时无条件将整个 Cesium SDK 静态包（数十 MB）全量复制到 `dist/cesium/`，同时仓库还并存 `maplibre-gl`、`three`、`cobe` 四套地图/3D 引擎依赖。

---

### Batch 1 逐文件台账（共 41 个文件，11,722 行）

### `apps/web/dev-server.mjs`
- **基础画像**：`157 lines` | 本地开发进程守护器（监听 Workspace 包 `dist/` 产物哈希变化自动重启子 Vite 进程，并按需拉起本地 Casdoor 认证容器脚本） | **状态**：`ACTIVE`（`apps/web/package.json:7` `"dev": "node dev-server.mjs"` 入口，且被 `tests/vite-middleware-reload.test.tsx` 测试）。
- **目录与职责放置审视**：作为 `apps/web` 开发启动器放在根目录合理，但结尾混入了根仓 `../../scripts/casdoor-local.mjs` 的隐式后台拉起逻辑 (`140-149`)。
- **逐行缺陷、安全、多租户与性能审计**：
  - `dev-server.mjs:9`：`workspacePackages = ["core", "storage", "opportunities", "source-adapters"]` **漏掉了 `@better-me/agent-contracts` 与 `@siwc/react`**（均在 `package.json:14,19` 中声明依赖），导致修改 `agent-contracts` 重新构建后开发网关中间件不会自动重启，引发前后端契约热更新陈旧错配。
  - `dev-server.mjs:43`：对整个 `packages/<name>` 根目录开启 `fs.watch(directory, { recursive: true })` 再在回调里过滤 `dist/` (`44`)，导致编辑器修改 `src/` 或测试文件时也频繁触发内核态 FSEvents/inotify 事件；在 Linux 大仓下还可能触及 inotify watch 上限。
  - `dev-server.mjs:142-148`：`casdoor-local.mjs` 探测与后台 `detached: true` 启动完全静默吞掉 `error` 事件（若 `probe` 触发 `error` 未监听会导致未捕获异常或静默失败）。
- **更优替代方案**：从 `apps/web/package.json` 自动读取所有 `"workspace:*"` 依赖包名，仅监听各包 `dist` 目录（或在父目录监听 `dist` 创建），并为 `casdoor` 子进程补充 `probe.on("error", ...)` 容错与显式 `--with-auth` 开关。

### `apps/web/index.html`
- **基础画像**：`57 lines` | SPA 根 HTML 模板与首帧内联防白屏顶栏骨架样式 (`#bm-boot-shell-css`) | **状态**：`ACTIVE`（Vite 构建与开发服务器根入口，且由 `runtime-gateway.ts:674-710` 动态注入 `runtime.js`）。
- **目录与职责放置审视**：标准 Vite 根路径 `apps/web/index.html`，位置正确。
- **逐行缺陷、安全、多租户与性能审计**：
  - `index.html:2,10,50`：写死 `<html lang="zh-CN">`、`<title>迈向更好 · BetterMe</title>` 与顶栏文案 `迈向更好`；当英文用户（`locale === "en"`）打开页面时，首帧静态 HTML 与无障碍屏幕阅读器语言标签始终为中文，随后水合时才跳变为英文，且与 `StudioBootShell.tsx:143` 的“简历工作室”存在二次文案跳变。
  - `index.html:23-34`：内联顶栏 `.bm-boot-menubar` 高度固定 `34px`，而进入 Sequoia `DesktopShell` 后系统菜单栏高度为 `28px`，冷启动水合完成瞬间会产生 6px 纵向布局偏移（CLS）。
  - `index.html:3-44`：缺少基础 CSP `<meta>` 或在网关侧统一注入严格 `Content-Security-Policy` 响应头。
- **更优替代方案**：统一首帧骨架栏高度与 `DesktopShell` 顶栏令牌（`28px`），在网关/构建期按语言偏好或中性品牌标识渲染首帧标题，并在网关层下发带 Nonce 的 CSP 头。

### `apps/web/package.json`
- **基础画像**：`55 lines` | `@better-me/web` 包清单、构建/类型检查/Lint 脚本及依赖声明 | **状态**：`ACTIVE`（pnpm workspace 核心前端应用包清单）。
- **目录与职责放置审视**：位置正确，但职责严重膨胀——将纯前端 UI 依赖与 Node 服务端爬虫/网关依赖耦合在同一 `package.json` 中。
- **逐行缺陷、安全、多租户与性能审计**：
  - `package.json:11`：`"lint": "eslint src"` **完全遗漏了 `server/` 与 `tests/` 目录**，导致 55 个服务端网关与爬虫代码长期处于无 Lint 裸奔状态。
  - `package.json:6-12`：未声明 `"test"` 脚本，贡献者在 `apps/web` 目录执行 `pnpm test` 无效（测试被挂在根仓脚本中），不符合开源子包自治惯例。
  - `package.json:20-39`：同时引入四套重叠的地理/3D 渲染库（`cesium` 1.146.0、`maplibre-gl` 6.15.0、`three` 0.186.1、`cobe` 2.0.1），并将纯服务端包 `playwright-core`、`undici`、`cheerio` 混入前端 `"dependencies"`，大幅拖慢 `pnpm install` 与容器镜像构建。
- **更优替代方案**：将 `apps/web/server/*` 拆分为独立的 `@better-me/web-gateway`（轻网关）与 `@better-me/recruitment-harvester`（可选本机 CDP 插件包）；将 `lint` 扩展为 `eslint src server tests`，并收敛 3D 地球/地图技术栈。

### `apps/web/tsconfig.json`
- **基础画像**：`25 lines` | 浏览器端 `src/` TypeScript 编译配置（ES2022 + DOM + Strict + `noUncheckedIndexedAccess`） | **状态**：`ACTIVE`（`package.json:8,10` `tsc -b` 主配置）。
- **目录与职责放置审视**：位置合理，但缺少 `references` 指向 `tsconfig.node.json`，导致 `package.json:8` 必须手写串联 `tsc -b && tsc -p tsconfig.node.json`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `tsconfig.json:24`：`"include": ["src"]` 未包含 `tests/`，导致 `apps/web/tests/*` 中的 282 个测试文件不参与 `pnpm --filter @better-me/web typecheck` 类型门禁。
  - `tsconfig.json:19-22`：配置了 `"@/*": ["./src/*"]` 路径别名，但仓内绝大多数文件混用深层相对路径 `../../lib/...` 与少量 `@/`，风格不统一。
- **更优替代方案**：通过 TypeScript Project References 关联 `tsconfig.json`、`tsconfig.node.json` 与新增的 `tsconfig.test.json`，确保测试代码同样受 `strict` 与 `noUncheckedIndexedAccess` 约束。

### `apps/web/tsconfig.node.json`
- **基础画像**：`14 lines` | Node 侧 `vite.config.ts` 与 `server/` 的 TypeScript 编译配置 | **状态**：`ACTIVE`（由 `apps/web/package.json:8,10` 显式 `-p tsconfig.node.json` 调用）。
- **目录与职责放置审视**：位置合理，但因 `server/*` 反向 import 了 `../src/*` 与 `../../job-service/src/*`，实际类型检查范围隐式穿透到了前端和外部应用目录。
- **逐行缺陷、安全、多租户与性能审计**：
  - `tsconfig.node.json:2-12`：相比 `tsconfig.json:15-17`，**缺失了 `"noUnusedLocals": true`、`"noUnusedParameters": true` 与 `"noFallthroughCasesInSwitch": true`**，直接纵容了 `server/*` 中大量死导出与未用辅助函数堆积。
  - `tsconfig.node.json:4-5`：`lib: ["ES2023"]` 但 `server/jd-*.ts` 中多处通过 `page.evaluate(() => document.querySelector(...))` 在浏览器上下文执行代码，依赖隐式跨文件 DOM 类型污染才能通过编译。
- **更优替代方案**：补齐 `noUnusedLocals` / `noUnusedParameters` / `noFallthroughCasesInSwitch`；禁止 `server/` 直接引用 `src/components/*`，将页面内注入脚本抽离到单独声明 `DOM` lib 的 `page-scripts/` 子配置中。

### `apps/web/vite.config.ts`
- **基础画像**：`303 lines` | Vite 构建与开发服务器主配置（含 `simple-icons` 按需虚拟模块重写插件、开发代理 Origin/Cookie 归一化、10 个本地服务端插件挂载及 Rollup 手工分包策略） | **状态**：`ACTIVE`（Vite 默认加载入口）。
- **目录与职责放置审视**：位于 `apps/web/vite.config.ts` 合理，但内部内联了 60 行正则源码改写插件 `simpleIconsSubsetPlugin` (`14-77`) 以及硬编码文件名的庞大 `manualChunks` 排除表 (`161-300`)，应拆至 `build/` 配置模块。
- **逐行缺陷、安全、多租户与性能审计**：
  - `vite.config.ts:129`：`allowedHosts: [".vercel.run", "3-web.v0.build", ...]` 硬编码遗留了特定云沙箱域名（`.vercel.run` 通配整个二级域！），在公网隧道或云预览环境下放宽了 Vite DNS Rebinding Host 校验面。
  - `vite.config.ts:16-75`：`simpleIconsSubsetPlugin` 使用正则 `SIMPLE_ICONS_IMPORT_RE` 匹配单行/简单花括号 `import { ... } from "simple-icons"`；若出现带注释的换行导入或动态导入则会静默回退打包整包 **5.3 MB** `simple-icons`。
  - `vite.config.ts:266-287`：`desktop-shell` 手工分包通过 18 条脆弱的字符串取反硬编码（`!normalized.includes("/DesktopSettings") && !normalized.includes("/DesktopEvalSettings") ...`）排除懒加载桌面子窗口；每当新增一个桌面微应用窗口若忘记在此处补第 19 条 `!normalized.includes(...)`，该窗口就会被静默打进首屏核心 `desktop-shell` chunk！
  - `vite.config.ts:103`：在 `defineConfig` 中无条件挂载 `jdExtractorPlugin`、`cesiumAssetsPlugin`、`atlasDevIndexPlugin` 等全部重型插件，即使仅开发纯 Agent 或桌面壳层也会拉起后台探测与 Cesium 扫描。
- **更优替代方案**：移除硬编码 `.vercel.run` / `3-web.v0.build` 主机白名单（改由环境变量显式注入）；将 `desktop-shell` 的负向黑名单反转为正向白名单（仅收录 `DesktopShell`、`DesktopWindow`、`DesktopDock`、`DesktopMenuBar` 核心壳层），其余子窗口天然按动态 `import()` 自动分包。

### `apps/web/public/agent-icons/README.md`
- **基础画像**：`21 lines` | AI 生成的 Agent 3D 装饰图标资产来源、尺寸与商标合规说明文档 | **状态**：`ACTIVE`（资产合规文档，且由 `tests/agent-brand-icon.test.tsx` 等品牌合规测试校验）。
- **目录与职责放置审视**：随静态资产就近说明版权边界的做法清晰合理，但生产构建 `vite build` 会将 `public/` 下的 `.md` 原样复制到 `dist/agent-icons/README.md` 对外暴露。
- **逐行缺陷、安全、多租户与性能审计**：
  - `public/agent-icons/README.md:3-6`：文档注明图标生成自 `generated-prompts.json` 且非官方商标授权；作为开源项目发布时，需在根级 `THIRD_PARTY_NOTICES.md` 汇总说明，避免仅散落在 `public/` 子目录。
- **更优替代方案**：将生成溯源元数据与制作说明移至 `docs/assets/agent-icons/`，仅在 `public/agent-icons/` 保留实际渲染所需的 `.svg` / `.webp` 图像。

### `apps/web/public/agent-icons/antigravity-brand.svg`
- **基础画像**：`76 lines` | Antigravity 品牌风格彩色流光矢量图标 | **状态**：`ACTIVE`（由 `src/components/AgentBrandIcon.tsx` 等运行时图标映射引用）。
- **目录与职责放置审视**：位于 `public/agent-icons/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `antigravity-brand.svg:14-18` 与 `48-53`：`filter2_f_6001_409` 与 `filter3_f_6001_409` 渲染了两个坐标、旋转角与模糊半径（`stdDeviation="25.6957"`）**100% 完全重复**的绿色高斯模糊椭圆；且一个 24–32px 小图标内叠加了 **11 层大半径 `feGaussianBlur` SVG 滤镜** (`42-74`)，若内联或在多处列表同时渲染会造成不必要的光栅化开销。
- **更优替代方案**：删除重复的 `filter3` 图层，用径向渐变 (`radialGradient`) 替代 11 层实时 `feGaussianBlur` 滤镜，可将 SVG 体积与渲染开销同时降低 60% 以上。

### `apps/web/public/agent-icons/claude-code-brand.svg`
- **基础画像**：`7 lines` | Claude Code 像素蟹风格单色矢量图标 | **状态**：`ACTIVE`（由 Agent 运行时图标组件引用）。
- **目录与职责放置审视**：位于 `public/agent-icons/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `claude-code-brand.svg:3,6`：同一 `<path>` 上同时声明了 `clip-rule="evenodd"` 与 `fill-rule="evenodd"`，精简干净，无滤镜性能负担；商标层面在开源发行时需确保符合 Anthropic 品牌使用规范或提供中性终端图标开关。
- **更优替代方案**：在开源构建配置中提供 `VITE_USE_NEUTRAL_PROVIDER_ICONS` 选项以便下游商业分发一键切换中性图标。

### `apps/web/public/agent-icons/codex-brand.svg`
- **基础画像**：`5 lines` | Codex (OpenAI) 终端符号矢量图标 | **状态**：`ACTIVE`（由 Agent 运行时图标组件引用）。
- **目录与职责放置审视**：位于 `public/agent-icons/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `codex-brand.svg:1`：使用 `fill="currentColor"`，但如果通过 `<img src="/agent-icons/codex-brand.svg">` 外部加载，SVG 内部的 `currentColor` **无法继承宿主 HTML 元素的文字颜色**，在深色背景下会固定渲染为纯黑 `#000000` 导致对比度极低！
- **更优替代方案**：若通过 `<img>` 引用，改为显式高对比中性色或 `mask-image` 着色；若需跟随主题色则收敛为 React 内联 SVG 组件。

### `apps/web/public/agent-icons/generated-prompts.json`
- **基础画像**：`23 lines` | 4 个 3D Agent 图标的生图提示词溯源记录 JSON | **状态**：`PARTIAL_DEAD (TEST_ONLY)`（生产运行时零引用，仅被 `apps/web/tests/agent-brand-icon.test.tsx:23` 通过 `readFileSync` 读取断言）。
- **目录与职责放置审视**：**不应放在 `public/` 下**。放在 `public/` 会导致生产打包原样发布至线上 `/agent-icons/generated-prompts.json`（4,971 字节无用静态暴露）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `generated-prompts.json:1-23`：纯设计期提示词资产，放在 Web 静态公开目录无任何运行时价值。
- **更优替代方案**：迁移至 `docs/assets/agent-icons/generated-prompts.json` 并同步更新测试读取路径。

### `apps/web/public/atlas-art/README.md`
- **基础画像**：`22 lines` | 岗位地图空状态 3D 插画（`discovery-*.webp` / `search-*.webp`）生成来源与尺寸优化说明 | **状态**：`ACTIVE`（静态资产溯源文档）。
- **目录与职责放置审视**：与 `public/agent-icons/README.md` 相同，放在 `public/` 会被打包进 `dist/atlas-art/README.md`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `public/atlas-art/README.md:14`：提示词记录中写有 `"a calm premium Chinese job-search map workbench"`，无运行时风险，但属于开发期元数据。
- **更优替代方案**：统一归档至 `docs/assets/atlas-art/README.md`，保持 `public/` 仅含运行时静态资源。

### `apps/web/public/images/social/google.svg`
- **基础画像**：`1 lines` (8,169 bytes) | 社交登录 Google 彩色图标 | **状态**：`ACTIVE`（由 `apps/web/src/components/CasdoorAccess.tsx:78` 通过模板路径 `images/social/${channel.id}.svg` 动态引用）。
- **目录与职责放置审视**：位于 `public/images/social/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `google.svg:1`：一个简单的四色 Google “G” 字母图标竟然高达 **8.17 KB**，内部包含 8 个 `linearGradient`、7 个 `radialGradient` 与 2 个 `feGaussianBlur` 滤镜（系复杂矢量描摹导出），而标准官方四色平面 SVG 仅需 `<600` 字节！
- **更优替代方案**：替换为标准 4-path 纯色平面 Google G SVG（体积可从 8,169B 降至 ~520B，减少 93% 且消除 SVG 滤镜模糊开销）。

### `apps/web/public/images/social/qq.svg`
- **基础画像**：`1 lines` (665 bytes) | 社交登录 QQ 矢量图标 | **状态**：`ACTIVE`（由 `apps/web/src/components/CasdoorAccess.tsx:78` 动态路径引用）。
- **目录与职责放置审视**：位于 `public/images/social/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `qq.svg:1`：单路径 665 字节，无冗余滤镜或内联脚本；`CasdoorAccess.tsx:78` 已设 `alt=""` 与父级 `aria-hidden="true"`，无障碍处理得当。
- **更优替代方案**：保持现状，或与其余登录图标统一收敛至轻量图标精灵组件。

### `apps/web/public/images/social/wechat.svg`
- **基础画像**：`1 lines` (1,345 bytes) | 社交登录微信矢量图标 | **状态**：`ACTIVE`（由 `apps/web/src/components/CasdoorAccess.tsx:78` 动态路径引用）。
- **目录与职责放置审视**：位于 `public/images/social/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `wechat.svg:1`：单路径 1,345 字节，结构干净，无安全或性能缺陷。
- **更优替代方案**：保持现状。

### `apps/web/public/speech/vosk-cn-v1/LICENSE-APACHE-2.0.txt`
- **基础画像**：`202 lines` | Vosk 本地中文语音听写引擎随附 Apache-2.0 许可证全文 | **状态**：`ACTIVE`（随 `public/speech/vosk-cn-v1/` 发布的开源合规法律文件，由 `NOTICE.txt:8` 引用）。
- **目录与职责放置审视**：随第三方重分发二进制/WASM 资产同目录携带许可证符合 Apache-2.0 第 4(a) 条要求。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LICENSE-APACHE-2.0.txt:190`：保留了标准 Apache-2.0 附录模板占位符 `Copyright [yyyy] [name of copyright owner]`（实际版权归属在同目录 `UPSTREAM-NOTICE.txt` 中声明），合规无碍。
- **更优替代方案**：若未来将离线语音包改为按需下载插件包（而非随主仓 Git 分发），许可证随语音插件归档一并分发。

### `apps/web/public/speech/vosk-cn-v1/LICENSE-UUID.txt`
- **基础画像**：`9 lines` | `vosk.js` 内置 `uuid` 依赖的 MIT 许可证文本 | **状态**：`ACTIVE`（开源许可证合规文件，且由 `tests/local-speech.test.ts` 校验）。
- **目录与职责放置审视**：同 `vosk-cn-v1` 目录合规放置。
- **逐行缺陷、安全、多租户与性能审计**：无代码逻辑缺陷。
- **更优替代方案**：随 `vosk-browser` 包化管理统一生成第三方许可证清单。

### `apps/web/public/speech/vosk-cn-v1/NOTICE.txt`
- **基础画像**：`20 lines` | BetterMe 本地普通话听写资产包 (`vosk-cn-v1`) 的上游版本、SHA-256 校验值与重打包说明 | **状态**：`ACTIVE`（开源归属声明文件，被 `scripts/pack-inventory-speech.py` 与本地语音测试引用）。
- **目录与职责放置审视**：位于 `public/speech/vosk-cn-v1/` 清晰明确，SHA-256 锁定可复现性好。
- **逐行缺陷、安全、多租户与性能审计**：
  - `NOTICE.txt:1-18`：明确记录了 `vosk-browser 0.0.8` 与 `vosk-model-small-cn-0.22` 的固定哈希；但在通用桌面 Agent OS 视角下，将近 50MB+ 中文专用离线模型与 5.8MB JS 直接放进 `apps/web/public/` 会使所有语言/领域的用户及每次前端构建复制承受沉重体积负担。
- **更优替代方案**：将本地 ASR 语音模型拆分为 Desktop Agent OS 的可选按需下载 Capability Pack（首次开启离线语音时拉取并校验 SHA-256 存入 IndexedDB / AppData）。

### `apps/web/public/speech/vosk-cn-v1/UPSTREAM-NOTICE.txt`
- **基础画像**：`268 lines` | Vosk-Browser、Kaldi、OpenFST、CLAPACK、zlib、libarchive、Emscripten/musl 完整上游版权声明汇总 | **状态**：`ACTIVE`（开源合规文件，由 `NOTICE.txt:7` 与 `tests/local-speech.test.ts` 引用）。
- **目录与职责放置审视**：位置合规。
- **逐行缺陷、安全、多租户与性能审计**：无代码缺陷，归属链路完整。
- **更优替代方案**：在应用“关于 / 开源软件声明”窗口中增加指向该第三方声明的可读入口，完全满足二进制分发界面告知义务。

### `apps/web/public/speech/vosk-cn-v1/capture.js`
- **基础画像**：`21 lines` | 履历盘点离线语音采集专用的 `AudioWorkletProcessor`（16kHz 单声道 2048 采样块缓冲回传） | **状态**：`ACTIVE`（由 `src/lib/local-speech.ts` 通过 `audioContext.audioWorklet.addModule(...)` 加载）。
- **目录与职责放置审视**：作为独立 Worklet 脚本放在静态可加载路径合理，但命名与注释绑定“履历盘点” (`InventoryMono` / `"betterme-inventory-mono"`)。
- **逐行缺陷、安全、多租户与性能审计**：
  - `capture.js:12-17`：在实时音频线程 `process()` 每次满 2048 帧（16kHz 下约每 128ms 一次）时执行 `this.block = new Float32Array(2048)` 重新分配堆内存并 Transfer 旧 `ArrayBuffer`；虽然频率不高，但在 WebAudio Worklet 实时渲染线程中反复 `new Float32Array` 违背零分配（Zero-Allocation Audio Thread）最佳实践，偶发 GC 可能引起采样轻微抖动。
  - `capture.js:3,21`：类名 `InventoryMono` 与处理器名 `"betterme-inventory-mono"` 硬编码了“盘点”单一业务概念。
- **更优替代方案**：使用双缓冲 Ping-Pong `Float32Array`（主线程消费后将空 `ArrayBuffer` transfer 回 Worklet 复用）消除音频线程内存分配，并将处理器重命名为通用 `"betterme-pcm-mono-capture"`。

### `apps/web/public/speech/vosk-cn-v1/vosk.js`
- **基础画像**：`815 lines` (**5,804,767 bytes / 5.80 MB**) | Vendored `vosk-browser@0.0.8` UMD 构建产物（将整个 Kaldi/Vosk WebAssembly 二进制以单行多兆字节 Base64 字符串硬编码在 JS 内部） | **状态**：`ACTIVE`（由 `src/lib/local-speech.ts` 动态注入加载，并由 `tests/local-speech.test.ts` 校验）。
- **目录与职责放置审视**：**严重静态体积与仓库膨胀反模式**。把 5.8MB 的未拆分 Base64-in-JS 巨石直接提交进 Git `apps/web/public/`，每次 `vite build` 都会原样拷贝 5.8MB。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. 移除 `public/speech/vosk-cn-v1/vosk.js` 中内联 Base64 WASM 的一体式 UMD 打包方式，拆分为标准独立二进制 `public/speech/vosk-cn-v1/vosk.wasm`（纯二进制体积相比 Base64 缩减约 25%–33%，且支持 `WebAssembly.instantiateStreaming` 流式编译）与轻量 Worker 胶水层 `vosk-worker.js`（`<40KB`）；
  2. 将客户端模型加载与协议封装收敛至 `src/services/speech/vosk-adapter.ts`（承接原 `750-812` 识别器消息协议封装）；
  3. 将整个 `vosk-cn-v1` 移出主 Git 仓库构建主路径，改为按需下载缓存的语音能力扩展包。
- **逐行缺陷、安全、多租户与性能审计**：
  - `vosk.js:1-815`（单文件 `5,804,767` 字节）结合 `server/runtime-gateway.ts:260,717`：由于 `5.80MB > MAX_CACHEABLE_RAW_ASSET_BYTES (4MB)`，生产网关无法缓存其压缩结果，每次客户端请求 `/speech/vosk-cn-v1/vosk.js` 都会在网关主进程实时创建 `createBrotliCompress` 流对 5.8MB 文本重新压缩！
  - `vosk.js:768`：上游 `acceptWaveformFloat` 中 `const data = buffer.map((value) => value * 0x8000)` 每次音频块都在主线程额外克隆一份 `Float32Array`。
  - `vosk.js:801-806`：`createModel` 中 `if (message.result) { resolve(model); } reject();` 在 `resolve(model)` 后未写 `return` 仍紧跟调用 `reject()`（虽 Promise 状态已锁定但属典型上游低质量代码），且加载失败时 `reject()` 不带任何 `Error` 对象（返回 `undefined`）。
  - CSP 兼容性：内联 Base64 Data-URI Worker / WASM 编译在开启严格 `worker-src 'self'` 与无 `'wasm-unsafe-eval'` 的安全策略下极易受阻。
- **更优替代方案**：优先在 Electron / macOS 桌面端接入原生 Whisper.cpp / Apple SpeechAnalyzer 本地侧车，在纯 Web 端采用分离 `.wasm` + `instantiateStreaming` 的按需语音插件包。

### `apps/web/scripts/verify-ai-penetration-filter.mjs`
- **基础画像**：`98 lines` | 一次性人工 UI 截图验证脚本（使用 Playwright 打开 `localhost:5173` 搜索 `C#` 并截图检查 AI 穿透筛选横幅） | **状态**：`UNUSED`（全仓 `package.json`、CI 工作流与源码中均为 **0 引用**，经 `rg "verify-ai-penetration-filter"` 核实）。
- **目录与职责放置审视**：**P0 开源阻断级遗留脚本**。属于某次历史对话调试时遗留在 `apps/web/scripts/` 的私人临时脚本，应彻底删除或改写为标准 Playwright E2E 用例放入 `tests/e2e/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `verify-ai-penetration-filter.mjs:5`：**严重个人隐私路径泄漏**！硬编码作者本机私有目录 `const artifactDir = "<USER_HOME>/.gemini/antigravity/brain/1c53dd12-c792-4c43-987e-d0f16f35a0f6";`，在其他任何机器或 CI 上运行都会因目录不存在或无权限而崩溃，且直接暴露开发者系统用户名与 AI 会话 ID。
  - `verify-ai-penetration-filter.mjs:1`：`import { chromium } from "playwright"`——但 `apps/web/package.json:30` 仅安装了 `playwright-core` 而未安装 `playwright`，在干净环境下直接 `ERR_MODULE_NOT_FOUND`。
  - `verify-ai-penetration-filter.mjs:11`：硬编码 macOS Chrome 路径 `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`，Windows/Linux 完全不可用。
  - `verify-ai-penetration-filter.mjs:25,32,45,61,76`：充斥 `waitForTimeout(1000~2000)` 硬等待反模式且无任何 `expect(...)` 断言（即使按钮和卡片全部不可见，脚本也会静默打印 `"Verification finished successfully!"` 并以状态码 `0` 退出！）。
- **更优替代方案**：立即从仓库移除该脚本；将“AI 穿透筛选”交互回归测试并入标准组件测试或参数化的跨平台 E2E 测试套件。

### `apps/web/server/agent-host-dev.ts`
- **基础画像**：`177 lines` | Vite 开发期 `agent-host` 守护插件（探测 `127.0.0.1:5179` 健康度、按需通过 `tsx` 拉起子进程并在 Vite 关闭时回收） | **状态**：`PARTIAL_DEAD`（`agentHostDevPlugin` 被 `vite.config.ts:11,103` 挂载，`createDevAgentHostBroker` / `probeAgentHost` 被测试调用；但导出类型 `AgentHostProbeStatus` [`32`]、`StartedAgentHost` [`54`]、`AgentHostStartSpec` [`55`] 外部零导入）。
- **目录与职责放置审视**：作为 Vite 开发插件放在 `apps/web/server/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `agent-host-dev.ts:11,27,38`：硬编码静态开发令牌 `AGENT_HOST_DEV_TOKEN = "better-me-agent-token"` 并通过命令行参数 `--token better-me-agent-token` 传给子进程（同一机器多用户环境下 `ps aux` 可直接看到进程参数，且任何本机进程或未隔离浏览器上下文均已知该固定常量）。
  - `agent-host-dev.ts:76`：`stop()` 仅发送 `child.kill("SIGTERM")` 并立即返回 resolved Promise，**既未等待子进程真正退出，也无超时 `SIGKILL` 兜底**！对比 `dev-server.mjs:104` 有 5s SIGKILL，此处在第 `114-115` 行杀死卡死的 `agent-host` 后若其事件循环死锁阻塞 SIGTERM，`managed.exited()` 将永远为 `false`，导致开发服务永久卡在“正在等待受管理的进程退出后恢复”无法自愈！
  - `agent-host-dev.ts:36-48`：`probeAgentHost` 每次心跳（每 10 秒）串行循环发 3 次 `/api/v1/agent/health` 请求（遍历 `AGENT_HOST_DEV_ORIGINS` 的 3 个 Origin），产生 3 倍冗余健康检查请求与遥测噪音。
- **更优替代方案**：每次 `pnpm dev` 会话生成随机内存令牌并通过环境变量（而非 CLI 参数）注入子进程与 Vite 代理层；`stop()` 增加 `once(child, "exit")` 等待与 3 秒 `SIGKILL` 兜底；健康检查合并为单次探测。

### `apps/web/server/cesium-assets.ts`
- **基础画像**：`104 lines` | Cesium 3D 地球静态资源（Workers / Assets / ThirdParty / Widgets）构建发射与开发期内存缓存中间件插件 | **状态**：`ACTIVE`（由 `vite.config.ts:12,103` 挂载，4 个测试文件覆盖）。
- **目录与职责放置审视**：位于 `apps/web/server/` 合理，但属于重型地图专属构建插件，不应阻塞核心 OS Shell 构建。
- **逐行缺陷、安全、多租户与性能审计**：
  - `cesium-assets.ts:22-34,47-55`：**无上限常驻内存缓存**。`collectCesiumAssets()` 一次性将 `node_modules/cesium/Build/Cesium` 下所有 Worker JS、WASM、星空/地球纹理贴图与 JSON（总计约 60–90MB）全部 `readFile` 读入 Node 进程堆内存 `Map<string, Uint8Array>` 永不释放，还会继续追加缓存 `br` 与 `gzip` Buffer (`85,91`)！
  - `cesium-assets.ts:59`：`generateBundle()` 在每次生产构建时无条件将上千个 Cesium 静态文件通过 Rollup `this.emitFile` 写入 `dist/cesium/`，即便项目主推轻量化 MapLibre 视图也会造成巨大发布包体积。
  - `cesium-assets.ts:84,90`：`/\bbr\b/.test(acceptEncoding)` 未处理 `br;q=0` 显式拒绝 Brotli 的标准 HTTP 语义（对比 `runtime-gateway.ts:282` 处理了 `q=0`，两处静态压缩协商逻辑重复且不一致）。
- **更优替代方案**：开发期改为按需读取单文件 + 16MB 有界 LRU（复用 `runtime-gateway.ts` 的静态流式服务工具，消除重复压缩代码）；构建期支持按环境变量或懒加载路由拆分可选 3D Globe 资产包。

### `apps/web/server/commute-router.ts`
- **基础画像**：`835 lines` | 岗位地图多出行方式（公交地铁/骑行/步行/驾车）批量通勤路径规划引擎（高德 API → OSRM 公共路由 → 离线 L1 估算三级回退 + 100m 隐私网格缓存） | **状态**：`ACTIVE`（由 `server/network-proxy.ts:26,537` 挂载至 `POST /api/network/commute-routes`，由 `tests/commute-and-amenities-server.test.ts` 测试）。
- **目录与职责放置审视**：**职责错位且越界导入**。通勤路径规划属于 `Opportunities / Job Atlas` 垂直业务域后端能力，不应寄生在通用 Web Shell 的 `network-proxy`（网络代理设置）中间件下，更不应在 `23` 行跨应用直接导入 `../../../apps/job-service/src/office-address-provider`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `packages/opportunities/src/commute/amap-direction-client.ts`（抽离原 `150-200`、`224-560` 的高德 v3/v4 公交/骑行/步驾解析与折线抽稀，目标 `~310` 行）；
  2. `packages/opportunities/src/commute/osrm-direction-client.ts`（抽离原 `562-656` 的 OSRM 路网请求与速度物理下界修正，目标 `~110` 行）；
  3. `packages/opportunities/src/commute/commute-cache-store.ts`（抽离原 `35-135` 的磁盘/内存缓存读写与队列化原子刷盘，改为 SQLite 表或带租户隔离缓存，目标 `~120` 行）；
  4. `apps/job-service/src/routes/commute-router.ts`（保留原 `658-835` 的批量并发编排与契约校验，正式收归 `job-service` 统一承载，目标 `~180` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `commute-router.ts:23`：**跨应用源码直连违规** (`../../../apps/job-service/src/office-address-provider`)，破坏 monorepo 包边界与独立构建隔离。
  - `commute-router.ts:263`：**上海地域硬编码偏见**。`const cityHint = dest.cityHint?.trim() || originCityHint?.trim() || "上海";`——当用户在深圳、北京或海外未传 `cityHint` 时，高德跨城公交接口 `/v3/direction/transit/integrated` 被强行传入 `city=上海`，导致非上海同城公交规划直接失真或失败。
  - `commute-router.ts:184-188`：`extractCanonicalLineName` 仅正则特判了 `(?:\d+号线|昌平线|亦庄线)`（北京两条郊区线），漏掉了上海 `浦江线`/`磁浮线`/`市域机场线`、广州 `广佛线`/`APM线` 等全部非数字命名地铁线。
  - `commute-router.ts:571-576`：**开源合规与外部服务限流风险**。直接硬编码请求 OSM 志愿者演示服 `https://router.project-osrm.org/route/v1/...` 且以 `MAX_CONCURRENCY = 4` (`46,818`) 批量并发请求；OSRM 官方 Demo Server Policy 明确禁止生产/批量应用调用，极易在开源多用户使用后被封禁 IP 或持续超时（每次等待 `3,200ms`）。
  - `commute-router.ts:216-217`：先执行 `const text = await response.text()` 将完整响应读入内存，再判断 `text.length > 2MB`，未复用 `controlled-egress.ts` 的流式字节上限 `readResponseTextBounded`。
  - `commute-router.ts:86-125`：缓存文件 `commute-routes-cache.json` 全局共享且在内存保留最多 800 条含最多 4,000 点折线的重对象，多租户场景下尽管对起点做了 100m 网格量化，仍会在全局磁盘文件中留下所有租户居住地周边 `gridKey` 查询轨迹。
- **更优替代方案**：迁入 `job-service` 并按 `ownerId` 隔离缓存；移除对 `router.project-osrm.org` 公共演示服的硬编码批量依赖（改为可配置自建 Valhalla/OSRM 端点，未配置时直接走高精度地铁站点图 + L1 估算）；通过起点经纬度逆推城市编码替代硬编码 `"上海"`。

### `apps/web/server/controlled-egress.ts`
- **基础画像**：`293 lines` | 受控安全出站 HTTP 获取器（协议/标准端口/域名白名单校验、DNS 解析防内网/云元数据 SSRF、逐跳手动重定向重验、跨源敏感头剥离、流式响应体积硬上限） | **状态**：`PARTIAL_DEAD`（核心 `guardedFetchText` / `readResponseTextBounded` / `ControlledEgressError` 被 `jd-extractor.ts` 与 `office-reverse-lookup.ts` 使用；但导出类型 `EgressDnsAddress`、`ControlledEgressErrorCode`、`GuardedFetchOptions`、`GuardedTextResponse` 在外部未被具名导入，`matchesAllowedDomain` / `validateControlledEgressUrl` / `assertPublicDns` 主要供单测直接验证）。
- **目录与职责放置审视**：安全设计扎实，但作为全仓通用的 SSRF 防护基础设施，放在 `apps/web/server/` 导致 `agent-host` 和 `job-service` 无法共享同一套出站防护（`agent-host` 又另起炉灶写了 `egress-policy.ts`），应下沉至 `@better-me/source-adapters` 或新建 `@better-me/security-egress`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `controlled-egress.ts:232-242`：**经典 DNS Rebinding（TOCTOU）时间窗漏洞**！第 `232` 行先调用 `await assertPublicDns(currentUrl.hostname, ...)` 解析 DNS 并校验为公网 IP，但第 `237` 行调用 `await fetcher(currentUrl.href, ...)` 时**并未将已校验的公网 IP 绑定到套接字 `lookup` 钩子或 Undici `connect` 选项中**，而是让底层 `fetch` 发起第二次独立 DNS 查询！攻击者控制的短 TTL（`TTL=0`）恶意域名可在第一次 `assertPublicDns` 返回公网 IP、几毫秒后第二次 `fetch` 解析时返回 `127.0.0.1` 或 `169.254.169.254`（当未设置 `allowedDomains` 白名单时即可绕过 SSRF 防护）！
  - `controlled-egress.ts:12-28`（生态采纳率断层）：虽然本文件实现了良好的流式限额与重定向校验，但同目录的 `commute-router.ts`、`living-amenities.ts`、`nearby-companies.ts`、`nearby-web-discovery.ts`、`street-geocoder.ts`、`office-reverse-lookup.ts`（第 758/1222 行）均绕过了 `guardedFetchText` 直接裸调 `fetcher(url, { redirect: "follow" })`！
- **更优替代方案**：在 `guardedFetchText` 中将 `assertPublicDns` 返回的已验证 IP 通过自定义 Undici `Agent({ connect: { lookup } })` 钉死（Pinning）到当次 TCP/TLS 连接上彻底消除 DNS Rebinding TOCTOU，并强制 `server/*` 全部外部抓取统一经由此出口执行。

### `apps/web/server/dev-service-watch.ts`
- **基础画像**：`29 lines` | Vite 附属本地后台服务的串行健康轮询与去重错误上报小工具 | **状态**：`ACTIVE`（被 `server/agent-host-dev.ts:7,170` 与 `server/atlas-dev-index.ts` 引用）。
- **目录与职责放置审视**：轻量干净，位于 `apps/web/server/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `dev-service-watch.ts:24-28`：`close()` 调用 `clearTimeout(timer)` 后直接 `await broker.close()`，但若此时恰有一轮 `check()` 正在 `await broker.ensure()` 执行中，`close()` 不会等待当前 `check()` 排空便提前返回，极端时序下可能与测试 teardown 产生尾随异步日志。
- **更优替代方案**：在 `watchDevService` 内维护 `inFlightCheck: Promise<void> | undefined`，`close()` 中先置 `closing = true`、清除定时器、`await Promise.allSettled([inFlightCheck, broker.close()])`。

### `apps/web/server/harvest-pipeline.ts`
- **基础画像**：`396 lines` | 五阶段串联岗位采集流水线（意图同义词扩展 → 多平台实时并发抓取 → 企业控股性质穿透 → 办公地址地理编码 → 结果汇总回执） | **状态**：`PARTIAL_DEAD`（`OpportunityHarvestPipeline` / `DomainTaxonomyTool` / `SpatialGeocodingTool` 被路由与 6 个测试引用；但导出的 `HarvestPipelineInputSchema`、`HarvestPipelineInput`、`HarvestPipelineStage`、`HarvestPipelineProgressEvent`、`ExpandedSearchIntent`、`HarvestPipelineReceipt`、`PlatformHarvestTool`、`EnterpriseIntelligenceTool` 在本文件外无具名导入）。
- **目录与职责放置审视**：**前后端分层倒置**。第 `3` 行导入 `../src/lib/job-search-synonyms`，第 `16` 行直接导入前端 UI 组件目录 `../src/components/atlas/company-intelligence-catalog`！此外，`src/components/atlas/harvest-pipeline.ts` 中还存在一套同名领域流水线，形成前后端双轨镜像维护负担。
- **逐行缺陷、安全、多租户与性能审计**：
  - `harvest-pipeline.ts:67,204,300-301,350,352`：**5 处硬编码“上海/上海市”地域回退**！当调用方未显式传 `region` 或采集到的岗位卡片未标注具体城市时（例如全国远程岗或深圳/北京岗缺失文本），`cityHint` 与 `rawLocation` 被强行填充为 `"上海市"` (`300-301,350`)，甚至在 `352` 行直接读取 `intel?.knownShanghaiAddress` 字段名，导致外地企业办公点被错误锚定到上海分部！
  - `harvest-pipeline.ts:51,370`：契约定义了 `status: "success" | "partial" | "empty"` (`51`)，但 `stage5_AssembleReceipt` (`370`) 写死 `totalCards > 0 ? "success" : "empty"`，当 4 个招聘平台中有 3 个因风控验证码失败、仅 1 个返回少量卡片时仍报告 `"success"`，掩盖了部分平台失联状态。
  - `harvest-pipeline.ts:218`：进度文案写死 `"启动全网平台（BOSS · 51 · 猎聘 · 领英）多路实时并发抓取..."`，即使 `this.input.platforms` 仅选择了 `["linkedin"]` 也会播报全部四个国内平台。
  - `harvest-pipeline.ts:227-242`：JSDoc 声称多路并发，但同义词循环 `for (let idx = 0; ...)` 实际是串行等待上一轮全平台跑完再跑下一轮。
- **更优替代方案**：将企业图谱与同义词字典下沉至 `@better-me/opportunities` 共享包彻底切断 `server -> src/components` 反向引用；移除全部 `"上海"` 默认值（缺失地域时保持 `undefined` 原样传透）；当存在平台级错误且 `totalCards > 0` 时如实返回 `status: "partial"`。

### `apps/web/server/living-amenities.ts`
- **基础画像**：`562 lines` | 居住地/办公点周边 300m–1500m 生活配套（交通/餐饮/商超/公园健身/医疗）与 220m 环境风险信号（高架/铁路/变电站/工地）OSM Overpass 查询服务 | **状态**：`ACTIVE`（由 `server/network-proxy.ts:27,569` 挂载至 `GET /api/network/living-amenities`，由 `tests/commute-and-amenities-server.test.ts` 测试）。
- **目录与职责放置审视**：与 `commute-router.ts` 相同，属于求职安居地图（Job Atlas）垂直领域能力，挂在 `/api/network/living-amenities` 命名空间下名不副实，应归入 `job-service` 或 `@better-me/opportunities`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `living-amenities.ts:72` vs `543`：Zod Schema 声明 `provider: z.enum(["amap+osm", "osm-overpass", "offline-metro-only"])` (`72`)，但实现代码全程未接入高德周边接口，永远只返回 `"osm-overpass"` 或 `"offline-metro-only"` (`543`)，`"amap+osm"` 属于未实现的死枚举分支（而在中国大陆境内 OSM 餐饮/便利店/药房覆盖度远低于高德 POI，常出现繁华街区统计为 0 家的假阴性）。
  - `living-amenities.ts:221` vs `477`：**统计计数截断失真 Bug**！Overpass QL 末尾写死了 `out center tags 180;` (`221`)，将交通、餐饮、商超、医疗、公园及风险设施合在一起最多只返回前 180 个 OSM ID 较小的节点！在市中心 `radiusMeters=1500` 时，前 180 个元素往往被公交站和餐厅占满，导致医院 (`medical`) 或公园 (`fitnessPark`) 明明存在却在响应中被统计为 `0`！
  - `living-amenities.ts:446-447`：先 `await response.text()` 全量缓冲进内存再检查 `text.length <= 4MB`，存在大响应内存峰值风险。
  - `living-amenities.ts:105`：硬编码单一公共 `https://overpass-api.de/api/interpreter` 端点，国内直连极易超时（4.5s）退化为仅剩地铁站。
- **更优替代方案**：在国内已配置高德 Key 时优先调用高德周边分类计数/POI 接口实现真正的 `"amap+osm"` 策略；Overpass 查询拆分为按类别计数（`out count;`）+ 限量代表性 POI，避免 `out center tags 180` 造成跨品类挤占饥饿。

### `apps/web/server/local-bridge.ts`
- **基础画像**：`165 lines` | 浏览器扩展 / 书签脚本与本机工作台之间的一次性授权桥接服务（用于安全同步岗位正文或招聘平台登录 Cookie，纯内存 10 分钟 TTL 零落盘） | **状态**：`ACTIVE`（由 `runtime-gateway.ts:10,517`、`jd-extractor.ts`、`jd-desktop-bridge.ts` 调用，并由测试覆盖）。
- **目录与职责放置审视**：位于 `apps/web/server/` 合理，安全边界意识（回环地址校验、Origin 绑定、单次消费 Grant Token、禁止透传远程 CDP 端口）设计严密。
- **逐行缺陷、安全、多租户与性能审计**：
  - `local-bridge.ts:141-142` 与 `158-160`：**单次令牌过早销毁导致失败不可重试**。在第 `158` 行先执行 `consume(grantToken)` 删除一次性授权，随后第 `159` 行才调用 `await options.injectCookies(cookies)`；若此时独立招聘浏览器尚未完成冷启动或 CDP 瞬时忙碌返回 `{ success: false }`，用户的单次 Grant 已被销毁，必须切回工作台重新申请授权。
  - `local-bridge.ts:145`：解析分号拼接 Cookie 字符串 `raw.split(";")` 时，若某个合法 Cookie 值本身包含 `=`（`indexOf("=")` 正确保留了后续 `=`）尚可，但第 `150` 行根据通用 Cookie 名 `user_id` 盲猜默认域名为 `"liepin.com"` (`item.name === "lt_token" || item.name === "user_id" ? "liepin.com" : "zhipin.com"`)，在 `trusted === true` 且未指定 `platform` 时可能将其他平台的 `user_id` 误标到猎聘域下。
  - `local-bridge.ts:13`：硬编码仅支持 `{ boss, liepin, 51job, linkedin }` 四个招聘域名，缺乏可插拔数据源适配器注册机制。
- **更优替代方案**：从 `@better-me/source-adapters` 动态读取已注册连接器的合法 Cookie 域名清单；将 `consume(grantToken)` 改为两阶段原子占用（`inflight` 标记防止并发重放，仅在 `injectCookies` 成功或永久性客户端错误时销毁，瞬时浏览器未就绪返回 `503` 保留短期重试权）。

### `apps/web/server/macos-corelocation.ts`
- **基础画像**：`436 lines` | macOS 原生精准定位桥接器（在 `~/Library/Application Support/BetterMe/location-helper` 动态生成并调用 `swiftc` 编译签名 `BetterMeLocation.app`，通过 `open -W -n` 启动并通过本地一次性 Nonce HTTP 回调回传经纬度） | **状态**：`ACTIVE`（由 `server/network-geolocate.ts:5,441` 调用）。
- **目录与职责放置审视**：**重度平台耦合代码侵入 Web Server**。macOS 原生硬件能力（CoreLocation / TCC 权限辅助 App）应封装在 `apps/desktop`（Electron 主进程原生模块或打包期预编译 Helper）中，而不应在 Node Web 服务器运行时现场调 `swiftc` 编译 `.app`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `macos-corelocation.ts:94-124`：**Swift `CLAuthorizationStatus` 权限分支漏判 Bug**！第 `104` 行请求的是 `manager.requestWhenInUseAuthorization()`，但在第 `105` 行 `switch auth` 与第 `119` 行 `locationManagerDidChangeAuthorization` 中**只处理了 `.authorizedAlways`（值为 3），漏掉了 `.authorizedWhenInUse`（值为 4，macOS 11+ SDK 引入）**！一旦系统返回 `.authorizedWhenInUse`，第 `108` 行 `@unknown default:` 会直接报错 `"未知的 macOS 定位权限状态"`，导致用户明明点击了允许定位却定位失败！
  - `macos-corelocation.ts:33`：**个人 GitHub 账号命名空间硬编码** (`HELPER_BUNDLE_ID = "io.github.nanfengovo.betterme.location"`)，作为通用开源桌面 Agent OS 发布时需改为项目官方可配置 Bundle ID。
  - `macos-corelocation.ts:285-287`：运行时直接执行 `swiftc -O` 与 `codesign`——任何未安装 Xcode Command Line Tools 的普通 Mac 用户机器上都会触发弹窗提示安装开发者工具或静默编译失败 (`290-291`)。
  - `macos-corelocation.ts:240,276`：模块级单例 `let buildPromise` 未按 `baseDir` 参数分桶，若测试或不同配置传入自定义 `baseDir` 并发调用会复用错误的构建路径。
  - `macos-corelocation.ts:375-386`：本地回调 HTTP Server 在 `totalBytes > 16_384` 时停止 `chunks.push(chunk)` 但未主动销毁请求，随后 `JSON.parse` 解析被截断的 JSON 落入 `catch`；虽仅绑定 `127.0.0.1` 且校验 `x-helper-nonce`，仍应在超限时立即 `413` 断开。
- **更优替代方案**：在 `apps/desktop` 构建打包阶段预编译并签名原生定位扩展（或直接使用 Electron 主进程系统定位 API），在纯 Web 模式下优先使用标准浏览器 `navigator.geolocation`（经用户显式点击触发），彻底移除 Web Server 运行时 `swiftc` 编译逻辑；同时在 Swift 枚举中补齐 `.authorized` / `.authorizedWhenInUse`。

### `apps/web/server/macos-mapkit-geo.ts`
- **基础画像**：`410 lines` | macOS Apple MapKit 原生逆地理编码、地址解析与周边企业 POI 并发搜索桥接器（运行时 `swiftc` 编译 `BetterMeMapKitGeo` CLI） | **状态**：`ACTIVE`（由 `nearby-companies.ts:7`、`nearby-web-discovery.ts:1`、`street-geocoder.ts:1-4` 调用）。
- **目录与职责放置审视**：同样属于 macOS 专属原生能力侵入通用 Web Server 层，Linux / Docker / Windows 部署下完全不可用，导致不同操作系统下地图解析精度行为分裂。
- **逐行缺陷、安全、多租户与性能审计**：
  - `macos-mapkit-geo.ts:13-15,33-50,302,378`：**港/澳/台及日韩周边国家坐标被强行偏移 500 米的严重地理计算 Bug**！`isMainlandChinaCoord` 仅用粗暴经纬度矩形 `lon ∈ [72.004, 137.8347], lat ∈ [0.8293, 55.8271]` 判断“中国大陆”；虽然输出函数 `fromGcj02IfChina` (`52-55`) 根据 MapKit 返回的 `countryCode` 排除了 `HK / MO / TW`，但**输入函数 `toGcj02IfChina` (`33-50`) 在调用 MapKit 之前没有任何国家/地区边界信息**！因此当查询香港中环、台北信义区、首尔江南区、日本福冈/冲绳或马尼拉的真实 WGS-84 坐标时，`reverseGeocodeViaMacosMapKit` (`302`) 与 `searchNearbyViaMacosMapKit` (`378`) 先把真实坐标人为加上了 ~500 米火星坐标偏移发给 Apple MapKit，而返回时 `fromGcj02IfChina` 看到 `countryCode === "HK"` / `"KR"` / `"JP"` 又**不再反向减去偏移**，导致逆地理编码查歪两条街、周边 POI 距离全部错位！
  - `macos-mapkit-geo.ts:10-75`：与 `@better-me/opportunities` 及 `nearby-companies.ts:489-548` 重复造轮子复制粘贴了整套椭球偏转公式。
  - `macos-mapkit-geo.ts:100,110,176`：**强烈个人求职领域与语言硬编码**！Swift 源码写死 `Locale(identifier: "zh_CN")` (`100`)，且周边搜索固定并发搜 `["公司", "半导体", "研发", "科技", "制造", "大厦"]` (`176`)——将“半导体”和“制造”硬编码进底层地图基础设施，对设计、金融、医疗、法律或海外英文地区用户完全失配。
  - `macos-mapkit-geo.ts:213-214`：Swift 脚本靠 `RunLoop.main.run(until: Date().addingTimeInterval(6.0))` 死等 6 秒超时退出，若 `timeoutMs` 设为 `>6000ms` Swift 端会提前在 6 秒自杀返回 `{"ok":false}`。
- **更优替代方案**：删除重复的粗矩形 GCJ-02 代码，统一调用 `@better-me/opportunities` 中带精确海陆/港澳台多边形排除的坐标转换库；移除 `"半导体"` 等个人行业词硬编码（改由调用方按用户画像/搜索词动态传入查询词与 `locale`）；将原生辅助工具收归桌面客户端构建期产物。

### `apps/web/server/nearby-companies.ts`
- **基础画像**：`1062 lines` | 周边真实用人单位、研发中心与产业园多源融合发现引擎（融合本机 `jobs.sqlite` R-Tree、macOS MapKit、高德周边 POI、OSM Nominatim、OSM 0.6 原始要素、Komoot Photon 与街道网页线索） | **状态**：`ACTIVE`（由 `server/network-geolocate.ts:16,616` 挂载至 `GET /api/network/nearby-companies`，3 个测试文件覆盖）。
- **目录与职责放置审视**：**跨层违规严重且单文件过重（1,062 行）**。一方面在 `line 6` 反向导入前端 UI 目录 `../src/components/atlas/company-intelligence-catalog`，另一方面绕过 `job-service` API 直接在 Web Server 进程用 `node:sqlite` 裸读 `jobs.sqlite` (`676-718`)。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `packages/opportunities/src/nearby/employer-entity-classifier.ts`（抽离原 `107-247`、`264-414` 的企业/园区/噪音正则过滤、简称提取、品牌词干去重与控股配色映射，目标 `~280` 行）；
  2. `packages/opportunities/src/nearby/amap-nearby-provider.ts`（抽离原 `550-660` 的高德周边企业 POI 查询与统一使用 `@better-me/opportunities` 坐标转换，删除 `489-548` 重复 GCJ-02 代码，目标 `~130` 行）；
  3. `apps/job-service/src/nearby/indexed-employers-query.ts`（将原 `662-788` 的 SQLite R-Tree 邻近企业查询迁回 `job-service` 内部并强制注入 `owner_id` 隔离条件，目标 `~130` 行）；
  4. `apps/job-service/src/nearby/discover-nearby-companies.ts`（保留原 `794-1062` 的多源并发编排、5 分钟有界缓存与降级汇总，目标 `~260` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `nearby-companies.ts:681-708` 与 `712-788`：**P0 多租户隐私越权泄漏**！`fetchLocalIndexedNearbyEmployers` 直接以只读模式打开共享 `jobs.sqlite`，执行 `SELECT ... FROM locations JOIN job_locations JOIN jobs JOIN companies` **完全没有 `WHERE j.owner_id = ?` 过滤**！在 Docker 多用户部署下，任何登录用户请求 `/api/network/nearby-companies` 都会读出其他租户私下导入或采集的未公开岗位办公点与目标公司！
  - `nearby-companies.ts:89-105`：**进程生命周期内永不刷新的陈旧缓存 Bug**。`let cachedIntelMap` 一旦首次读取 `company-intelligence-cache.json`（哪怕文件当时尚不存在而置为空对象 `{}`，`line 103`），在整個服务器运行期间**永远不再重新读取磁盘**！后续采集流水线新写入的所有企业控股穿透结果在此处全部失效。
  - `nearby-companies.ts:489-548`：全仓**第三次复制粘贴** WGS-84 ↔ GCJ-02 数学公式及粗糙矩形边界 `gcjOutOfChina`。
  - `nearby-companies.ts:357-367`：`canonicalBrandStem` 硬编码了上海闵行/紫竹/漕河泾周边的 7 家特定企业（`sandisk|晟碟`、`neusoft|东软`、`microsoft|微软`、`omron|欧姆龙`、`cocacola|可口可乐`、`yamaha|雅马哈`、`exxon|埃克森美孚`）做特判合并，属于明显的开发者驻地样本过拟合。
  - `nearby-companies.ts:53,847,1060`：响应类型写死 `source: "osm-nominatim"` 字面量，哪怕返回结果实际来自 `atlas-index`、`mapkit-poi` 或 `amap-poi`。
  - `nearby-companies.ts:551`：读取环境变量 `AMAP_WEB_KEY` / `BETTERME_AMAP_KEY`，而相邻文件 `office-reverse-lookup.ts:1852` 读取 `AMAP_KEY`，同一服务内高德环境变量命名自相矛盾。
- **更优替代方案**：将该模块整体收敛至 `job-service` 并强制传入经网关鉴权的 `ownerId`；删除重复 GCJ-02 实现；为 `company-intelligence-cache.json` 增加基于 `mtimeMs` 的轻量热重载校验；统一高德 Key 读取入口。

### `apps/web/server/nearby-web-discovery.ts`
- **基础画像**：`667 lines` | 周边未入图企业补充发现器（调用 OSM 0.6 原始路网/建筑接口、Komoot Photon 检索以及 DuckDuckGo 网页摘要提取街道门牌企业并二次地理编码核验） | **状态**：`PARTIAL_DEAD`（`discoverStreetEmployersViaWeb`、`fetchPhotonBoundedEmployers`、`fetchRawOsmElementsAndRoads` 被 `nearby-companies.ts` 调用；但导出的 `parseDuckDuckGoStreetResults` [`393-428`] 生产环境 **0 调用**，仅被测试文件引用）。
- **目录与职责放置审视**：属于 `nearby-companies` 的子数据源模块，应随 `nearby-companies` 一并迁入 `packages/opportunities/src/nearby/`，脱离 Web Shell 网关目录。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `packages/opportunities/src/nearby/osm-corridor-client.ts`（抽离原 `108-268` 与 `500-580` 的 Overpass/Photon 空间包围盒实体与道路几何查询，目标 `~240` 行）；
  2. `packages/opportunities/src/nearby/street-snippet-extractor.ts`（抽离原 `55-97`、`270-386` 的网页搜索 HTML 清洗、中文工商门牌正则抽取与百科/历史语料去噪，目标 `~200` 行）；
  3. `packages/opportunities/src/nearby/web-employer-geocoder.ts`（抽离原 `430-492`、`586-667` 的候选企业门牌二次核验与限流退避逻辑，并彻底移除死代码 `parseDuckDuckGoStreetResults` [`393-428`]，目标 `~190` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `nearby-web-discovery.ts:135`：**违反 OpenStreetMap 官方 API 使用规范**！`fetchRawOsmElementsAndRoads` 直接请求 `https://api.openstreetmap.org/api/0.6/map.json?bbox=...`——OSM 官方明确规定 `/api/0.6/` 是供地图编辑器（iD/JOSM）贡献数据使用的**编辑接口**，严禁只读业务应用查询（只读查询应使用 Overpass API），大规模开源分发会导致 User-Agent `BetterMeJobAtlas/1.0` 被 OSM 封禁。
  - `nearby-web-discovery.ts:389-428`：**死代码且注释与实现相悖**。`parseDuckDuckGoStreetResults` 生产零调用，且其内部第 `417-427` 行将网页提到的多家公司按索引比例 `(index + 1) / (mentions.length + 1)` 等间距均匀摊派在 `localRoadPts` 折线顶点上并加减 14 米纬度偏移——这恰恰是在伪造街道门牌的精确坐标！幸好主流程 `discoverStreetEmployersViaWeb` (`631-661`) 已改用 `geocodeMentionCoordinate`，但旧函数仍留在模块中导出误导维护者。
  - `nearby-web-discovery.ts:148,466,534,628`：4 处外部网络请求全部未限制响应字节流大小直接 `res.json()` / `res.text()`，且未经过 `controlled-egress.ts`。
  - `nearby-web-discovery.ts:517,608-610`：查询词写死中文 `"公司"`、`"工业"`、`"有限公司"`、`"研发"`、`"制造"`，非中文城市完全无效。
- **更优替代方案**：立即将 `api.openstreetmap.org/api/0.6/map.json` 替换为合规的 Overpass API 查询；删除死导出 `parseDuckDuckGoStreetResults`；为所有外部请求接入 `guardedFetchText` / 流式大小保护。

### `apps/web/server/network-geolocate.ts`
- **基础画像**：`625 lines` | 宿主机地理位置与本地位置路由处理器（优先 macOS CoreLocation，回退绑定物理网卡绕过 Clash/TUN 虚拟网卡直连 Bilibili IP / ipinfo.io 定位，并分发 `/api/network/{geolocate,reverse-geocode,search-location,nearby-companies}` 四条路由） | **状态**：`ACTIVE`（由 `runtime-gateway.ts:9,573` 与 `network-proxy.ts:15-19,493` 引用，由 `tests/network-geolocate.test.ts` 测试）。
- **目录与职责放置审视**：职责混杂——既包含底层物理网卡筛选与自定义 DNS/HTTPS Socket 直连器 (`47-386`)，又包含高阶 HTTP 路由分发器 `handleLocalLocationRoute` (`513-625`)。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/geo/physical-nic-transport.ts`（抽离原 `47-207`、`286-386` 的虚拟网卡识别、Fake-IP `198.18.0.0/15` 过滤、物理网卡绑定 DNS 解析与受限 HTTPS JSON 请求器，目标 `~260` 行）；
  2. `apps/web/server/geo/host-geolocator.ts`（抽离原 `21-46`、`209-284`、`388-496` 的 CoreLocation + Bilibili/ipinfo 多源回退定位器，目标 `~210` 行）；
  3. `apps/web/server/geo/location-http-routes.ts`（抽离原 `498-625` 的 `/api/network/*` 4 个地理位置 HTTP 端点参数校验与 30s 缓存控制，目标 `~150` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `network-geolocate.ts:455`：**全球定位国家码硬编码错误**！当 macOS 原生 `CoreLocation` 成功返回真实 GPS/Wi-Fi 坐标时（第 `443-458` 行），代码直接写死 `countryCode: "CN"`！如果用户在东京、硅谷、新加坡或伦敦使用 MacBook，定位结果虽然经纬度正确，但 `countryCode` 被篡改为 `"CN"`，导致下游地图与地址反查误走中国大陆逻辑。
  - `network-geolocate.ts:519-546`：**Docker / 多租户部署语义错位与服务器位置泄露**！在服务端/容器部署模式下，浏览器请求 `GET /api/network/geolocate` 实际探测的是**运行容器的云服务器机房物理网卡公网 IP 位置**（而非远端浏览器用户所在地），不仅给所有用户返回错误的机房城市，还向普通租户暴露了源站服务器的真实出口地理位置（绕过了 CDN/反代隐藏）！
  - `network-geolocate.ts:51,192-193`：`DIRECT_DNS_SERVERS = ["223.5.5.5", "119.29.29.29", "1.1.1.1"]` 在海外网络环境下优先向阿里/腾讯国内公共 DNS 发起 UDP 查询，可能增加超时延迟或触发企业防火墙告警。
  - `network-geolocate.ts:348-353`：`fetchJsonOverInterface` 不跟随 `301/302` 重定向但未校验协议降级，且仅支持 IPv4（纯 IPv6 网络下 `family: 4` 直接失败）。
- **更优替代方案**：仅在 `isDesktop`（本机单用户桌面模式）下启用宿主机网卡/CoreLocation 探测；在多租户 Web/Docker 模式下禁用宿主机物理 IP 探测，改由前端 `navigator.geolocation` 授权获取客户端自身坐标；根据 `reverseGeocodeStreet` 返回的真实 `countryCode` 替代硬编码 `"CN"`。

### `apps/web/server/network-proxy.ts`
- **基础画像**：`591 lines` | 本机网络出站代理运行时与 `/api/network/*` 中间件（支持读取 macOS `scutil --proxy` / Windows 注册表代理、自动探测常见代理端口、国内招聘域名独立分流 `ProxyAgent` 池及高德 Key/反查/通勤路由挂载） | **状态**：`ACTIVE`（全服务端核心网络枢纽，被 23 个服务端模块与 11 个测试文件引用）。
- **目录与职责放置审视**：原本职责清晰（出站代理管理），但后期在 `createNetworkMiddleware` (`510-576`) 中顺手塞进了高德 Key 读写、企业办公楼反查、批量通勤路线与周边生活配套 6 条完全属于业务地图域的 API，变成了大杂烩路由器。
- **逐行缺陷、安全、多租户与性能审计**：
  - `network-proxy.ts:358-375` 与 `509`（结合 `runtime-gateway.ts:562-569`）：**P0 非特权用户代理 SSRF / 内网端口探测漏洞**！在 Docker/OIDC 多租户模式下，`POST /api/network/test` 未要求 `session.isAdmin`，却接收请求体中未经管理员授权的任意 `settings.proxyUrl`（`normalizeProxyUrl` 允许 `http://127.0.0.1:<port>` 及任意私网 IP），由服务端创建 `ProxyAgent({ uri: proxyUrl })` 发起真实连接并将精确的 TCP 错误类型（`端口拒绝连接` / `连接被对端重置` / `建立连接超时`）与耗时 `elapsedMs` 返回给前端，构成标准内网存活主机与端口扫描器！
  - `network-proxy.ts:491-492`：同理，`GET /api/network/settings` 与 `GET /api/network/detect` 在多租户模式下未限制仅管理员可访问，普通租户可读取服务器 `HTTPS_PROXY` 环境变量配置并主动扫描宿主机 `7890/7897/10809/8080` 端口 (`39,346-350`)。
  - `network-proxy.ts:380`：**模块导入即产生当前工作目录副作用**。模块顶层直接执行 `let defaultRuntime = createNetworkRuntime({ settingsFile: path.resolve(process.cwd(), "data/network-settings.json") })`；当 `process.cwd()` 在不同启动方式下分别为仓根或 `apps/web` 时，默认 `settingsFile` 路径会发生漂移。
  - `network-proxy.ts:292-295`：Dispatcher 连接池满 8 个淘汰最旧实例时立即调用 `first[1].close()`，若此时仍有长耗时流式请求正在使用该 Dispatcher，可能提前关闭空闲连接池。
- **更优替代方案**：在多租户/Docker 模式下将 `/api/network/settings`、`/api/network/detect`、`/api/network/test`、`/api/network/amap-key` 全部收敛为严格 `session.isAdmin` 专属运维接口；将 `/api/network/{reverse-office-lookup*,commute-routes,living-amenities,nearby-companies}` 剥离至 `/api/v1/atlas/*` 业务网关路由下。

### `apps/web/server/office-reverse-lookup.ts`
- **基础画像**：`1890 lines` | 收集岗位的四级真实办公地址反查引擎（岗位正文/详情页街址抽取 → 高德/Nominatim/Photon 地理编码与企业 POI 反查 → Bing 公开网页办公地址检索 → 同公司同城已核实办公点复用） | **状态**：`ACTIVE`（由 `server/network-proxy.ts:20-25,520-533` 暴露 HTTP 接口，由 `tests/atlas-office-reverse-lookup.test.ts` 等测试覆盖）。
- **目录与职责放置审视**：**1,890 行超巨型全栈混装文件**，是 `apps/web/server/` 中最大的单体文件，且在 `line 7` 跨应用导入 `../../../apps/job-service/src/office-address-provider`。该引擎完全服务于岗位空间定位，理应下沉至 `packages/opportunities/src/office-lookup/` 并由 `job-service` 托管。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `packages/opportunities/src/office-lookup/contracts.ts`（抽离原 `12-169` 的 Zod 输入输出 Schema、候选分级与步骤回执类型，目标 `~170` 行）；
  2. `packages/opportunities/src/office-lookup/address-extractor.ts`（抽离原 `184-231`、`267-319`、`396-743` 的城市提示解析、匿名猎头公司识别、中英文门牌楼宇正则抽取及 Cheerio 详情页 DOM/JSON-LD 解析，目标 `~450` 行）；
  3. `packages/opportunities/src/office-lookup/map-providers.ts`（抽离原 `745-1200` 的高德 Geocode/POI、OSM Nominatim 与 Komoot Photon 反查适配器及评分器，目标 `~430` 行）；
  4. `packages/opportunities/src/office-lookup/web-search-provider.ts`（抽离原 `1201-1256` 的公开搜索引擎街址线索提取并接入 `guardedFetchText`，目标 `~90` 行）；
  5. `packages/opportunities/src/office-lookup/orchestrator.ts`（保留原 `325-383`、`1258-1844` 的四级瀑布流编排、去重排序、批量请求合并与缓存管理，目标 `~480` 行）；
  6. `packages/opportunities/src/office-lookup/amap-key-store.ts`（统一原 `1846-1890`、`job-service/src/office-address-provider.ts` 与 `nearby-companies.ts:550` 的高德 Key 存取管理，目标 `~80` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `office-reverse-lookup.ts:486-492`：**恒定返回 `"CN"` 的严重逻辑笔误 Bug**！在 `parseJobLocationHints` 推断国家码时：
    ```ts
    else if (/[\u4e00-\u9fa5]/.test(`${raw}${city}${district}`)) countryCode = "CN";
    else countryCode = "CN";
    ```
    `else if` 与 `else` 两个分支赋了完全相同的 `"CN"`！导致任何未显式传 `input.countryCode` 的海外纯英文岗位（如伦敦、纽约、悉尼、新加坡岗位）全部被强制打上 `countryCode = "CN"`，进而在第 `962-964` 行请求 Nominatim 时附加 `countrycodes=cn` 过滤，致使海外办公地址反查 **100% 匹配失败**！
  - `office-reverse-lookup.ts:750-770` 与 `1209-1230`：**SSRF 防护不一致**。第 `1559` 行抓取岗位详情页时严格使用了 `guardedFetchText`（限域名、防内网、流式限额），但同文件的 `fetchJsonSafe` (`758`) 与 `searchPublicWebOfficeAddresses` (`1222`) 却使用 `redirect: "follow"` 且先 `await res.text()` 再校验长度。
  - `office-reverse-lookup.ts:1778-1805`：**批量并发合并 (`inFlight`) 的异常传播竞态**。当两个相同公司的条目并发进入 `worker()` 时，第 1 个条目向 `inFlight` 写入 `task`，第 2 个条目走到 `1789` 行 `await existingPromise`；若 `task` 抛错后正常应在 `finally` 清理 `inFlight.delete(coalesceKey)`，但成功完成后 `inFlight` Map 在当次批处理内从未释放已完成 Promise，更重要的是 `results[idx] = { ...shared, jobId: item.jobId, cached: true }` 浅拷贝共享了同一个 `candidates` / `steps` 数组引用。
  - `office-reverse-lookup.ts:1852`：读取 `process.env.AMAP_KEY`，与 `nearby-companies.ts:551` 的 `AMAP_WEB_KEY` / `BETTERME_AMAP_KEY` 命名分裂；且 `saveLocalAmapKey` (`1878-1888`) 在同步请求处理线程中执行阻塞式 `mkdirSync` / `writeFileSync`。
- **更优替代方案**：修复 `parseJobLocationHints` 非中文地址的国家码推断（未识别中文行政区时保持 `countryCode: undefined` 交由全球地理编码器自由解析）；统一所有外部请求走 `guardedFetchText`；合并全仓三套高德 Key 读取函数与环境变量名。

### `apps/web/server/runtime-gateway.ts`
- **基础画像**：`750 lines` | 生产/桌面统一运行时 HTTP 反向代理网关与静态资源服务器（负责 Origin/Loopback 信任门禁、OIDC/Session 认证校验与 2 秒缓存、服务端 Bearer Token 注入、不可变静态资源 32MB Brotli/Gzip LRU 缓存及 Ollama 容器地址重写） | **状态**：`ACTIVE`（Docker 一体化镜像与打包版桌面端的核心入口网关，由 `runtime-server.ts:12,56` 与 `apps/desktop` 引用，3 个安全与网关测试覆盖）。
- **目录与职责放置审视**：网关职责定位核心，但作为一个可独立部署的通用 Agent OS 边缘网关，放在 `apps/web/server/` 并与 Vite 插件混处模糊了部署边界，建议独立为 `packages/runtime-gateway` 或 `apps/gateway`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/gateway/origin-and-session-auth.ts`（抽离原 `40-143`、`476-495` 的回环地址判定、Origin 匹配、常量时间 Token 比对与 2s TTL 会话验证缓存，目标 `~180` 行）；
  2. `apps/web/server/gateway/upstream-proxy.ts`（抽离原 `145-223` 的 64MB 请求体限流缓冲、容器 Ollama 地址安全改写与上游 `agent-host`/`job-service` 反向代理流转，目标 `~130` 行）；
  3. `apps/web/server/gateway/static-asset-server.ts`（抽离原 `224-475`、`631-730` 的 MIME 映射、ETag/304 协商、32MB 有界不可变 Chunk 压缩缓存与 SPA `index.html` 注入服务，目标 `~280` 行）；
  4. `apps/web/server/runtime-gateway.ts`（保留原 `505-630`、`731-750` 的顶层路由表编排与优雅关停，目标 `~170` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `runtime-gateway.ts:184,191,608-618`：**P0 `/api/v1/agent/*` 多租户身份头 (`X-BetterMe-Owner`) 未覆写透传风险**！在 `sessionGatedMode` 下，第 `617` 行对 `!agent`（即 `job-service`）传入了 `session.principal.id` 强制覆盖 `X-BetterMe-Owner`，但对 `agent === true`（即 `agent-host`）却传入了 `undefined`！而在 `proxy()` 第 `184` 行：`const ownerHeader = ownerOverride !== undefined ? ownerOverride : req.headers["x-betterme-owner"];`，导致客户端伪造的任何 `X-BetterMe-Owner: other-tenant` 请求头会被网关附加上内部最高权限 `Authorization: Bearer <agentToken>` 一并转发给 `agent-host`！无论上游当前是否单独解析 Cookie，网关层必须在 `sessionGatedMode` 下对所有上游统一强制覆写或剥离客户端 `x-betterme-owner`！
  - `runtime-gateway.ts:561-577`：**重复死路由与非管理员权限遗漏**。第 `566` 行仅拦截了 `PUT /api/network/settings` 与 `PUT /api/network/amap-key` 的非管理员访问，放过了 `POST /api/network/test` 与 `GET /api/network/detect`；且第 `573-576` 行的 `handleLocalLocationRoute` 永远不可达——因为 `networkMiddleware` (`network-proxy.ts:468-578`) 对所有 `/api/network/*` 路径都会直接响应（未命中子路由时在第 `577` 行直接返回 `405` 而从不调用 `next()`）！
  - `runtime-gateway.ts:174-183`：`proxy()` 对所有非 `GET/HEAD` 请求（包括未来可能的 SSE/流式上传或语音分片）先在网关内存中缓冲完整请求体（最高 `64MB`！`178` 行），在高并发大负载下极易耗尽网关 Node 进程内存；实际上仅当配置了 `ollama` 且路由匹配模型调用时才需解析 JSON Body，其余代理请求完全可以直接流式 `req.pipe(upstream)`（配合字节计数熔断）。
  - `runtime-gateway.ts:631`：`decodeURIComponent(url.pathname)` 在遇到畸形百分号编码（如 `/%E0%A4%A`）时会直接抛 `URIError` 落入第 `730` 行全局 `catch` 返回 **`500 { error: "request_failed" }`** 而非标准的 `400 Bad Request`！
  - `runtime-gateway.ts:671-676`：静态 HTML 响应未设置 `X-Frame-Options: SAMEORIGIN` / `Content-Security-Policy: frame-ancestors 'self'` 防点击劫持头。
- **更优替代方案**：在 `runtime-gateway.ts:617` 无条件传入 `session.principal.id`（并在非会话公开引导路由上显式剥离客户端 `x-betterme-owner`）；将普通代理请求改为零缓冲流式管道转发；对畸形 URI 捕获返回 `400`；补充 `frame-ancestors 'self'` 安全响应头。

### `apps/web/server/runtime-server.ts`
- **基础画像**：`76 lines` | Docker 容器单进程一体化启动入口（按序初始化数据卷排他锁、`job-service`、SQLite Checkpointer、`agent-host` 与 `runtime-gateway`，并运行 10s 级联健康守护） | **状态**：`ACTIVE`（容器生产部署主入口，由 `Dockerfile` / 部署脚本及 3 个运行时测试引用）。
- **目录与职责放置审视**：**严重错放**。它编排的是整个 BetterMe 全栈后端（`job-service` + `agent-host` + `web/dist`），却藏在前端目录 `apps/web/server/runtime-server.ts` 中，导致在 `1-2,8-11,14` 行出现大量 `../../job-service/src/...` 与 `../../agent-host/src/...` 跨应用源码直连。应上移为顶层 `apps/runtime-all-in-one/src/index.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `runtime-server.ts:31` 与 `64-73`：**临时锁目录泄漏**。启动时在系统 `/tmp` 创建 `mkdtemp(resolve(tmpdir(), "better-me-runtime-lock-"))` (`31`)，但优雅退出 `close()` (`64-73`) 中从未 `rm(lockDirectory, { recursive: true, force: true })` 清理该临时目录。
  - `runtime-server.ts:69-70`：`gateway.close()` 与 `agent.close()` 未 `await` 其连接排空回调便立即执行 `await job.close()` 与 `volume.close(); process.exit(code)`！这会导致正在进行中的 Agent 任务流式落盘或网关在途响应在 `job-service` 率先关停瞬间被强制腰斩报错。
  - `runtime-server.ts:16-44`：使用顶层 `await` 直接执行全套端口绑定与副作用，导致该文件无法在单元测试中无副作用导入函数做细粒度测试。
- **更优替代方案**：上移为独立顶层编排包，仅通过各服务包公开导出的编译入口组合；在 `close()` 中按逆序 `await promisify(gateway.close)()` → `await promisify(agent.close)()` → `await job.close()` → `rm(lockDirectory)` → `volume.close()` 优雅排空。

### `apps/web/server/runtime-volume.ts`
- **基础画像**：`19 lines` | 基于 `node:sqlite` `BEGIN EXCLUSIVE` 事务的数据目录排他租约锁（防止两个容器/进程同时挂载读写同一 `/data` 目录损坏数据，且校验 `0700` 权限与非符号链接） | **状态**：`ACTIVE`（由 `server/runtime-server.ts:13,25` 调用，由 `tests/runtime-volume.test.ts` 测试）。
- **目录与职责放置审视**：小巧精悍、利用内核级文件锁（进程崩溃自动释放，不留陈旧 `.lock` 死锁文件）的设计非常优秀！但应随运行时基础设施下沉至 `@better-me/storage`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `runtime-volume.ts:9`：在 Linux Docker Bind Mount（例如宿主机 macOS/Windows Docker Desktop 映射卷或默认 `0755` 命名卷）场景下，挂载点根目录权限常为 `0755`（`mkdir` 仅对新建目录生效，对已存在的挂载点不会 `chmod 0700`），此时 `(info.mode & 0o077) !== 0` 会直接抛错拒绝启动容器，给自托管开源用户在非新建空目录挂载 `/data` 时造成困惑。
- **更优替代方案**：对于已存在但属主为当前 UID 的数据目录，先在内部专属子目录 `/data/.runtime-lock`（强制 `chmod 0o700`）上施加 `0700` 强校验或给出包含修复命令 `chmod 700 /data` 的明确诊断信息。

### `apps/web/server/street-geocoder.ts`
- **基础画像**：`434 lines` | 街道级逆地理编码与地点搜索服务（融合 OSM Nominatim、macOS MapKit 与 Komoot Photon，输出中文分级街道标签） | **状态**：`ACTIVE`（由 `nearby-companies.ts:16` 与 `network-geolocate.ts:10-14` 调用，并由测试覆盖）。
- **目录与职责放置审视**：属于地图地理编码基础库，应归入 `packages/opportunities/src/geo/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `street-geocoder.ts:167-193`：**`parsePhotonReverseResult` 丢失关键结构化字段 Bug**！对比 `parseNominatimReverseResult` (`158-164`) 返回了 `{ cityLabel, streetLabel, district, subdistrict, road }`，回退路径 `parsePhotonReverseResult` (`189-192`) 明明在第 `183-185` 行拿到了 `props.district`、`props.locality`、`props.street`，返回对象却**漏写了 `district`、`subdistrict`、`road` 三个可选字段**！这直接导致当 Nominatim 超时回退到 Photon 时，下游 `nearby-companies.ts:940-949` 拿到的 `rev.road` 和 `rev.subdistrict` 永远为 `undefined`，进而跳过整条街道企业发现流程！
  - `street-geocoder.ts:325-328`：在 macOS 上每次调用 `reverseGeocodeStreet` 都无条件同时向公网 `nominatim.openstreetmap.org` 和本机 `reverseGeocodeViaMacosMapKit` 并发发起双倍请求；实际上若本机 MapKit 已命中完整道路门牌，完全无需每次消耗 Nominatim 严格的 `1 req/s` 公共配额。
  - `street-geocoder.ts:111-112,324,393`：硬编码 `accept-language=zh-CN` 与中文兜底文案 `"当前位置"` / `"当前街道"`，缺少国际化 `locale` 参数透传。
  - `street-geocoder.ts:309-434`：高频逆地理编码与搜索无短期内存缓存，地图拖拽微调或重复解析相同街道时重复打公网接口。
- **更优替代方案**：补齐 `parsePhotonReverseResult` 返回的 `district / subdistrict / road` 字段；在 macOS 上优先本地 MapKit、仅在缺失子街道信息或非 macOS 平台时请求 Nominatim/Photon；增加 5 分钟有界坐标网格 LRU 缓存并透传用户 `locale`。

---
## Batch 2 阶段总结：招聘浏览器会话、CDP 快照投影与多平台实时采集服务 (`apps/web/server/jd-*.ts`)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **本应独立为插件/Sidecar 的 1.2 万行重型爬虫引擎被直接塞进 Web BFF (`apps/web/server/jd-*.ts`, 36 个文件, 12,105 行)**：一个面向开源的通用 Desktop Agent OS 的 Web Server 理应只负责通用认证网关、静态资源托管与标准 MCP/Browser 工具转发。然而当前 `apps/web/server/` 内嵌了 **4 套彼此重叠又互不兼容的浏览器运行时栈**：
  1. Playwright 持久上下文池 (`jd-persistent-browser.ts` + `jd-browser-session.ts` + `jd-managed-live-search.ts`)；
  2. Windows 专属 PowerShell + `msedge.exe` 原生 CDP 栈 (`jd-native-edge.ts` + `jd-native-liepin-browser.ts` + `jd-native-liepin.ts` + `jd-native-target-policy.ts`)；
  3. 本机 `9222` 调试端口真实 Chrome 启动器 (`jd-real-chrome-launcher.ts` + `jd-desktop-chrome.ts` + `jd-live-search-tabs.ts`)；
  4. Electron 内嵌 `WebContentsView` 桥接器 (`jd-embedded-session.ts` + `jd-embedded-batch.ts` + `jd-desktop-bridge.ts`，甚至导致 `apps/desktop/src/runtime/server.ts:23` 反向跨包直接引用 `apps/web/server/jd-desktop-bridge.ts`)。
- **进程级单实例排他锁与伪多租户隔离 (`owner = "${origin}\n${host}"`)**：
  - `jd-browser-session.ts:127,321` (`let active: Session | undefined`)、`jd-browser.ts:21,245` (`let rendering = false`)、`jd-native-liepin.ts:110,126` (`sessions.size`)、`jd-session-router.ts:47,186` (`let starting`) 以及 `jd-managed-live-search.ts:18-19,107` (`activePlatforms` / `heldGates`) 全部使用模块级全局单例锁，整台服务器同一时刻仅允许 1 个交互式岗位会话运行，任何第二个并发用户或后台 Agent 任务都会直接收到 `browser_unavailable`。
  - `jd-extractor.ts:696`、`jd-search-api.ts:164` 与 `jd-embedded-accounts-api.ts:63` 将租户 `owner` 硬编码拼接为 `${request.headers.origin}\n${request.headers.host}`，完全忽略 `runtime-gateway.ts` 已验签的 `session.principal.id`（即 `X-BetterMe-Owner`）。在 Docker 多账号或局域网共享部署下，同源的所有登录用户共享同一个 `owner` 标识，可互相抢占、读取或关闭对方的浏览器采集会话与平台登录态。
- **严重的安全边界不一致（SSRF 绕过、模板字符串脚本注入与协议白名单失守）**：
  - **公开抓取漏掉 DNS 重绑定防护 (`jd-extractor.ts:479-546`)**：`fetchPublicJd` 直接调用 `undici.request(source.url)` 而未经过 `controlled-egress.ts` 的 `assertPublicDns` 私网 IP 校验；且 `jd-extractor.ts:754-758` 在静态服务模式下对无 `Origin` 头的请求放行，`jd-extractor.ts:878` 在 Vite 开发中间件中甚至完全未调用 `isTrustedLocalRequest`。
  - **CDP `Runtime.evaluate` 字符串拼接注入隐患 (`jd-live-search-cards.ts:359,397,442,725`)**：在构造拼入页面主世界执行的 JS 脚本字符串时，第 `367` 行正确使用了 `${JSON.stringify(pageUrl)}`，但第 `359`、`397`、`442` 行却直接裸插值 ``url: href || ("${pageUrl}#" + cards.length)``！一旦重定向后的 `pageUrl` 含有双引号或异常字符即可破坏脚本语法甚至注入执行任意页面脚本。
  - **协议最小权限承诺与代码实现自相矛盾 (`jd-native-cdp.ts:19,54,102`)**：文件第 `54` 行注释庄严声明 `/** No Runtime enable/evaluate, Console, Log, page globals... */`，但第 `19` 行 `METHODS` 集合与第 `102` 行实际上已放开了 `"Runtime.evaluate"`。
- **开源可用性阻断项（写死单机 Windows 代理 SHA256、脆弱混淆类名与个人求职偏置）**：
  - `jd-managed-browser-proxy.ts:9-13,41-42,62,111,119` 写死了作者个人 Windows 机器上的 `mihomo-windows-amd64-compatible.exe`（精确字节数 `61,276,672` 与 SHA256）以及含本机网卡 `interface-name` 的 `config.yaml` SHA256 (`ab39c59d...`)——任何其他开源用户的机器（哪怕是另一台网卡名不同的 Windows 电脑）校验必然 100% 失败。
  - `jd-cdp-dom-snapshot.ts:550` 与 `jd-search-capture.ts:59` 双重硬编码了猎聘某次前端构建产物的 CSS Modules 混淆哈希类名 `_40108qjbMk`，目标站任意一次日常发版即会导致薪资提取静默失效。
  - `jd-harvest-visual-runtime.ts:11,111` 绕过系统统一的模型路由中心，写死单一模型枚举 `z.enum(["gpt-6.1-sol"])` 与直连 `https://api.openai.com/v1/responses`，且每次 OCR 现场调用 `swift -e` 实时编译 Swift 脚本 (`60-92`) 带来 1~3 秒冷编译开销。
  - `jd-live-search-cards.ts:824-858` 残留了带 `"上位机"` / `"C#"` 个人简历倾向的死导出函数 `getDomainSynonymKeywords`。

---

### Batch 2 逐文件台账（共 36 个文件，12,105 行）

### `apps/web/server/jd-boss-expand.ts`
- **基础画像**：`189 lines` | 基于 CDP `DOMSnapshot` 列式表的 BOSS直聘移动端折叠正文（`查看全部`）展开控制器规划器 | **状态**：`ACTIVE`（生产引用 2 处：`jd-native-liepin-browser.ts`、`jd-native-boss-expand.ts`；测试引用 2 处）。
- **目录与职责放置审视**：属于单一招聘站点的反折叠适配细节，不应放在通用 Web Server 根目录，应下沉至 `packages/source-adapters/src/providers/boss/` 或独立浏览器采集 Sidecar。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-boss-expand.ts:58-82`：重复手写了一套 CDP `DOMSnapshot` 字符串表、父子索引表与包围盒解码逻辑，未复用 `jd-cdp-dom-snapshot.ts:95-210` 已构建的快照树结构，一次折叠检测需对同一份原始 `raw` 快照做二次全表遍历。
  - `jd-boss-expand.ts:86-90,103,183`：硬编码 BOSS 移动端特定 DOM 类名组合 (`rec-detail`、`detail-text`、`show-switch`、`four-lines`、`link-all`) 与中文文案 `"查看全部"`，一旦站点改用新样式类名立即失效。
- **更优替代方案**：让 `jd-cdp-dom-snapshot.ts` 输出统一的轻量已解码节点树供站点插件消费，并将 BOSS 选择器声明收敛至 `@better-me/source-adapters` 配置表。

### `apps/web/server/jd-boss-response.ts`
- **基础画像**：`185 lines` | Playwright 页面被动监听 BOSS `/wapi/zpgeek/job/detail.json` 接口响应并与可见 DOM 文本交叉印证的辅助器 | **状态**：`PARTIAL_DEAD`（`observeBossJobDetailResponse` 与 `selectVerifiedBossDescription` 被 `jd-browser.ts`、`jd-browser-session.ts` 调用；导出类型 `BossDetail` [`11`] 与 `BossResponseEvidence` [`12`] 全仓无外部引用）。
- **目录与职责放置审视**：平台私有 API 路径（`/wapi/zpgeek/job/detail.json`）与字段结构耦合在 `apps/web/server/`，应迁入 `@better-me/source-adapters`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-boss-response.ts:11-12`：未使用的冗余类型导出 `BossDetail`、`BossResponseEvidence`。
  - `jd-boss-response.ts:75-94`：再次复制粘贴了一遍 Cheerio 内联隐藏样式正则过滤与登录/风控门禁正则（第 `84-89` 行手写 `/安全验证|完成验证.../`，未复用同目录 `jd-gate-patterns.ts`）。
  - `jd-boss-response.ts:128-144`：`responseReturned` 事件回调内启动未追踪的异步 IIFE (`void (async () => { ... })()`)，若 `page` 在 `response.text()` 等待期间关闭，所有异常在 `143` 行被静默吞掉且调用方读取时可能因竞态尚未写入 `latest` 而错过已返回的报文。
- **更优替代方案**：维护在途响应 Promise 集合以便读取前 `await` 已到达响应落地；统一调用 `jd-gate-patterns.ts` 与共享可见文本清洗工具，删除死导出类型。

### `apps/web/server/jd-browser-session.ts`
- **基础画像**：`937 lines` | Playwright 交互式岗位详情与搜索列表浏览器会话管理器（含超时续期、人工接续登录/验证轮询、网络资源诊断与默认双引擎路由装配） | **状态**：`ACTIVE`（生产引用 7 处，测试引用 10 处）。
- **目录与职责放置审视**：937 行单体文件混杂了会话类型契约、Playwright 页面生命周期、详情页轮询解析、搜索页轮询解析以及 `browserSessions` 顶层路由器组装（末尾 `900-937` 行甚至反向实例化 Windows 原生引擎与路由层，造成模块职责倒置）。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `server/jd-browser/session-contracts.ts`（抽离原 `22-109` 行的 `BrowserSessionInfo`、`BrowserSessionInspection`、资源分类与错误工厂，目标 `~95` 行）；
  2. `server/jd-browser/playwright-session-core.ts`（抽离原 `110-298` 行的会话槽位、续期定时器、取消信号绑定与资源/脚本错误采集器，目标 `~190` 行）；
  3. `server/jd-browser/playwright-session-start.ts`（抽离原 `299-555` 行的详情/搜索会话启动、导航门禁与焦点激活，目标 `~250` 行）；
  4. `server/jd-browser/playwright-session-readers.ts`（抽离原 `556-898` 行的 `read`、`readSearch`、`inspect`、`waitForVerification` 稳定帧轮询器，目标 `~330` 行）；
  5. `server/jd-browser/default-session-bootstrap.ts`（抽离原 `900-937` 行的默认多引擎路由实例装配，目标 `~45` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-browser-session.ts:127,321,341`：**全局单会话硬锁死多用户/多任务并发**。`let active: Session | undefined` 限制整个进程同一时刻只能存在 1 个会话 (`if (active || closing.size || launching.size) throw failure("browser_unavailable", ...)`)；在多租户或前台看详情 + 后台跑 Agent 搜索并行场景下直接互相阻塞。
  - `jd-browser-session.ts:361,384,389`：在跨平台分支中硬编码 `locale: "zh-CN"` (`389`) 与偏向 Windows Edge 的错误提示，英文求职平台（LinkedIn / Seek / Indeed）也被强制注入中文区域头。
  - `jd-browser-session.ts:586,593,676,707`：在最多 45 秒的读取循环中每 `400ms` 往页面主世界注入执行一次重型脚本 `VISIBLE_JOB_SNAPSHOT` / `VISIBLE_JOB_SEARCH_SNAPSHOT`（每次全量 `querySelectorAll("*")` + 祖先 `getComputedStyle`），在复杂 SPA 页面上造成显著渲染进程 CPU 抖动。
- **更优替代方案**：按 `ownerId + sessionId` 改为带最大并发配额的会话池（复用 `persistentJobBrowser` 的独立 `Page` 租约而非进程级单变量 `active`）；改用 `MutationObserver` / 生命周期事件触发采样代替高频 400ms 全 DOM 轮询。

### `apps/web/server/jd-browser-snapshot.ts`
- **基础画像**：`86 lines` | 浏览器可见 DOM 快照与搜索投影诊断计数的 Zod 校验器 | **状态**：`PARTIAL_DEAD`（`validateBrowserSnapshot` 等被 8 个服务端模块调用；导出类型 `SnapshotPosition` [`36`] 与 `BrowserSnapshotValidation` [`37`] 无外部引用）。
- **目录与职责放置审视**：通用浏览器快照契约内硬编码了 7 个具体招聘平台枚举 (`9` 行) 与猎聘专属字段 `visibleOfficeDisclosures` (`29,70` 行)。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-browser-snapshot.ts:9,29,70`：快照协议层与垂直招聘平台（尤其猎聘办公地点披露特判 `platform === "猎聘"`）强耦合，无法复用于通用 Agent 网页阅读工具。
  - `jd-browser-snapshot.ts:36-37`：冗余未使用的导出类型 `SnapshotPosition`、`BrowserSnapshotValidation`。
- **更优替代方案**：将快照层抽象为平台无关的 `{ html, url, title, pageLoad, metadata }`，平台特化披露结构放入 `@better-me/source-adapters` 二次校验。

### `apps/web/server/jd-browser.ts`
- **基础画像**：`571 lines` | 招聘平台白名单资源策略 (`allowedBrowserResource`)、主世界可见性快照脚本 (`VISIBLE_JOB_SNAPSHOT`) 与基于 Playwright 的单次岗位读取器 | **状态**：`PARTIAL_DEAD`（核心函数被 7 处生产模块引用；导出类型 `BrowserReadOptions` [`215`] 无外部引用）。
- **目录与职责放置审视**：将静态 URL/CDN 域名白名单表（`32-93` 行）、80 行浏览器端内联字符串脚本（`121-200` 行）与 Playwright 进程池单例（`202-213` 行）混于同一文件，且在第 `240` 行使用动态 `await import("./jd-browser-session")` 绕过与 `jd-browser-session.ts` 的循环依赖。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-browser.ts:21,245`：模块级布尔锁 `let rendering = false` 使 `extractJobWithBrowser` 全局串行失败（并发请求立即抛 `browser_unavailable`）。
  - `jd-browser.ts:121-200`：`VISIBLE_JOB_SNAPSHOT` 为无类型检查的拼接 JS 字符串，单次求值内连续执行两次 `document.querySelectorAll('*')` (`123, 177`)，并在 `visible()` (`125-128`)、`renderedText()` (`160-163`) 与 `disclosedOffices()` (`186`) 中反复向上遍历父节点调用 `getComputedStyle`，DOM 节点接近 25,000 上限时单次执行可达百毫秒级。
  - `jd-browser.ts:202`：默认浏览器数据目录回退到 `path.resolve(import.meta.dirname, "../../../data/recruitment-browser")`，直接写进代码仓库目录树而非操作系统用户数据目录，且与 `jd-persistent-browser.ts:96` (`process.cwd()/data/job-browser`)、`.betterme-chrome-profile` (`jd-real-chrome-launcher.ts:31`) 形成三套分裂的 Profile 路径约定。
  - `jd-browser.ts:240`：存在与 `./jd-browser-session` 的双向循环依赖，靠运行时动态 `import()` 掩盖。
- **更优替代方案**：消除循环依赖，将域名白名单抽入 `@better-me/source-adapters`；统一所有浏览器 Profile 根目录到应用运行时 `BMA_DATA_DIR/browser-profiles/`；将页面快照脚本独立为经 TypeScript 编译与单测覆盖的注入包并缓存节点可见性结果（`WeakMap<Element, boolean>`）。

### `apps/web/server/jd-cdp-dom-snapshot.ts`
- **基础画像**：`963 lines` | 纯 CDP `DOMSnapshot.captureSnapshot` 列式快照解码、CSS 可见性/裁剪/透明度几何证明与安全静态 HTML 投影器（覆盖详情页与搜索列表） | **状态**：`PARTIAL_DEAD`（核心投影函数被 3 处生产模块和 5 个测试引用；导出类型 `NativeProjectionOptions` [`37`] 无外部引用）。
- **目录与职责放置审视**：技术实现上非常严谨地避免了主世界 JS 执行，但 963 行内塞入了大量猎聘、BOSS、51JOB 的 DOM 结构硬编码特判，使一个本可成为通用 Agent OS 杀手级能力的“零脚本安全网页可见性投影器”退化为三家国内招聘网专用解析器。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `server/cdp-snapshot/columnar-decoder.ts`（抽离原 `8-244` 行的协议边界常量、字符串表/稀疏表解码与 DOM 树重建，目标 `~240` 行）；
  2. `server/cdp-snapshot/visibility-geometry.ts`（抽离原 `245-443` 行的 `computedStyles` 可见性、视口/滚动容器裁剪与颜色不透明度几何证明，目标 `~205` 行）；
  3. `server/cdp-snapshot/search-list-projector.ts`（抽离原 `444-653` 行的搜索卡片根筛选、排除区剥离与投影诊断统计，目标 `~215` 行）；
  4. `server/cdp-snapshot/job-detail-projector.ts`（抽离原 `655-963` 行的 BOSS/猎聘/51JOB 详情页作用域投影与安全 HTML 序列化，目标 `~300` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-cdp-dom-snapshot.ts:550`：**高危脆弱性 Bug**。硬编码了猎聘某次前端打包生成的混淆类名 `"_40108qjbMk"`（`hasAllClasses(current, ["_40108qjbMk"])`）用于判定薪资节点完整性；猎聘前端任意重新构建更换 CSS Modules hash 后，该判断立即失效并触发 `incompleteRoots` 误删整张职位卡片！
  - `jd-cdp-dom-snapshot.ts:621-627`：在通用 CDP 快照序列化循环中硬编码 `51JOB` 的 `sensorsdata` JSON 解析并伪造 `<a href="https://jobs.51job.com/all/...">` 节点，且与 `jd-search-capture.ts:458-460` 完全重复。
  - `jd-cdp-dom-snapshot.ts:756-763`：再次独立手写 BOSS 与猎聘安全验证/登录标题正则，未与 `jd-gate-patterns.ts` 或 `jd-browser.ts:94-110` 统一。
- **更优替代方案**：将通用 CDP `DOMSnapshot` 可见子树投影引擎抽成独立包（例如 `@better-me/cdp-dom-projector`），站点级卡片完整性规则与属性转链接钩子通过声明式 Adapter 注入；用结构与文本特征（如薪资正则/相邻语义容器）替代写死混淆哈希 `_40108qjbMk`。

### `apps/web/server/jd-chrome-profile.ts`
- **基础画像**：`17 lines` | 通过读取 Chromium `SingletonLock` 符号链接（`<hostname>-<pid>`）+ `process.kill(pid, 0)` 检测 Profile 目录本机进程占用的小工具 | **状态**：`ACTIVE`（被 `jd-desktop-chrome.ts`、`jd-native-edge.ts`、`jd-real-chrome-launcher.ts` 3 处生产模块引用，无直接独立单测）。
- **目录与职责放置审视**：文件过碎（仅 17 行），应并入统一的浏览器进程归属管理模块。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-chrome-profile.ts:7`：在 Windows (`process.platform === "win32"`) 下直接无条件返回 `"unknown"`，导致依赖它的 `jd-desktop-chrome.ts:26` 不得不特判跳过 Windows 检查。
  - `jd-chrome-profile.ts:12`：`host !== os.hostname()` 在 macOS Wi-Fi/DHCP 切换导致 `os.hostname()` 动态后缀变化（如 `.local` vs 路由器分配主机名）时，即使原 Chrome 进程已退出也会误判为 `"occupied"` 永久拒绝启动，且不会清理陈旧僵尸 `SingletonLock`。
- **更优替代方案**：当 `host !== os.hostname()` 或 PID 已不存在时结合 `SingletonSocket` 连接探测确认锁是否存活，避免 macOS 网络切换后锁死专用浏览器启动。

### `apps/web/server/jd-desktop-bridge.ts`
- **基础画像**：`104 lines` | Electron 桌面端专用招聘服务桥接层（装配内嵌 `WebContentsView` 会话、批量搜索、账号状态中间件与真实 Chrome 生命周期） | **状态**：`ACTIVE`（`apps/web` 内生产引用为 0，但被跨应用 `apps/desktop/src/runtime/server.ts:23` 直接导入，另有 3 个测试引用）。
- **目录与职责放置审视**：**跨应用架构边界倒置**！`apps/desktop` 作为宿主外壳反向去 `apps/web/server/` 源码目录里导入 `jd-desktop-bridge.ts`，使 `apps/web` 承担了桌面端进程胶水代码。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-desktop-bridge.ts:17-21,101-104`：模块级可变单例 `let embedded: EmbeddedSession | undefined` 在 `configureDesktopJdBrowser` 中赋值并注入 `browserSessions.configure(...)`，但在 `stopDesktopJdBrowser()` (`101-104`) 中仅关闭资源却**未将模块变量 `embedded` 重置为 `undefined` 且未解除 `browserSessions` 上的 `embedded` 引用**，热重启桌面运行态后残留已停止实例。
- **更优替代方案**：将该桥接器迁回 `apps/desktop/src/runtime/`（或抽成显式共享包接口），消除模块级全局可变变量，改为实例生命周期托管。

### `apps/web/server/jd-desktop-chrome.ts`
- **基础画像**：`81 lines` | 桌面端按需拉起独立 `--remote-debugging-port=0` 真实 Chrome 并轮询 `DevToolsActivePort` 文件的进程控制器 | **状态**：`ACTIVE`（被 `jd-real-chrome-launcher.ts:6` 引用，无独立单测）。
- **目录与职责放置审视**：与 `jd-real-chrome-launcher.ts` 职责高度重叠（一个管桌面态动态端口，一个管开发态固定 9222 端口），完全应当合并为统一的受管 Chrome 启动器。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-desktop-chrome.ts:29-34`：与 `jd-real-chrome-launcher.ts:289` 不同，此处启动参数未传 `--proxy-bypass-list` 且未在 macOS 下通过 `open -g -j` 抑制前台抢焦点，后台触发时 Chrome 新窗口会直接抢占用户当前焦点窗口！
  - `jd-desktop-chrome.ts:57-67`：`stop()` 发送 `SIGTERM` 后最多仅等 `10 * 150ms = 1.5s`，若 Chrome 因刷盘未在 1.5 秒内退出，不会升级发送 `SIGKILL` 也未抛错提醒，残留进程继续占用 Profile。
- **更优替代方案**：统一复用 `realChromeLaunchCommand` 的 macOS 无感后台启动能力，并在 `stop()` 超时后执行带归属校验的进程终止兜底。

### `apps/web/server/jd-embedded-accounts-api.ts`
- **基础画像**：`81 lines` | `/api/jd-accounts` HTTP 中间件，处理桌面内嵌招聘视图的平台登录态查询、打开登录窗与清空 Cookie 操作 | **状态**：`PARTIAL_DEAD`（`embeddedAccountsMiddleware` 被 `jd-desktop-bridge.ts` 引用；导出类型 `EmbeddedAccountReader` [`24`] 无外部引用）。
- **目录与职责放置审视**：仅服务 Electron 内嵌 WebContentsView 模式，却放在通用 Web Server 目录。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-embedded-accounts-api.ts:30-34`：响应头缺少 `X-Content-Type-Options: nosniff`。
  - `jd-embedded-accounts-api.ts:63`：`const owner = "${request.headers.origin}\n${request.headers.host}"` 仅按同源头区分租户，未绑定工作台账号身份，同源切换不同 BetterMe 账户时共享并可互相 `logout` 对方的招聘站点 Cookie。
- **更优替代方案**：从网关会话注入真实 `principal.id` 作为 `owner`，删除未使用的 `EmbeddedAccountReader` 导出。

### `apps/web/server/jd-embedded-batch.ts`
- **基础画像**：`106 lines` | 桌面内嵌浏览器模式下的多平台批量岗位搜索执行器（LinkedIn 走 HTTP 直连，国内 4 平台串行走内嵌视图单页快照） | **状态**：`PARTIAL_DEAD`（`createEmbeddedBatchRunner` 被 `jd-desktop-bridge.ts` 引用；导出常量 `EMBEDDED_CARD_LIMIT` [`11`] 无外部引用）。
- **目录与职责放置审视**：与 `jd-live-batch-search.ts` 存在大量重复的 `provider` 遍历、LinkedIn 并行回退与进度回调胶水代码。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-embedded-batch.ts:63,80`：完全忽略调用方传入的 `input.depth` 与 `input.maxPages` 翻页预算，硬编码只读第 1 页 (`pageLimit: 1, pagesCaptured: 1`)，用户在桌面端选择“深度采集”时实际行为与参数契约静默背离。
  - `jd-embedded-batch.ts:52`：国内多个平台固定 `for (const plan of plans)` 严格串行打开读取，4 个平台叠加耗时显著高于受控并发。
- **更优替代方案**：抽出统一的批量搜索编排骨架，将“浏览器帧获取策略”（CDP / Playwright / Embedded WebContentsView）抽象为可插拔 Transport，并支持内嵌视图按预算翻页。

### `apps/web/server/jd-embedded-session.ts`
- **基础画像**：`578 lines` | 基于宿主注入 `DesktopEmbeddedRecruitmentHost`（Electron `WebContentsView`）的招聘详情/搜索会话与平台登录状态管理器 | **状态**：`PARTIAL_DEAD`（核心工厂被 `jd-desktop-bridge.ts` 等 3 处引用；导出类型 `EmbeddedAccountState` [`27`] 无外部引用）。
- **目录与职责放置审视**：文件定义了庞大的 `DesktopEmbeddedRecruitmentHost` 契约 (`32-42`)，本应放在跨端共享包而非 `apps/web/server/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-embedded-session.ts:18-23`：`Accounts` 状态表写死 `"51JOB" | "BOSS直聘" | "猎聘" | "智联招聘"` 四个中文键，不支持国际平台或插件化扩展。
  - `jd-embedded-session.ts:44-66`：`ACCOUNT_SNAPSHOT` 又是手写拼接的浏览器端 JS 字符串，内部再次重复复制了 `visible()` 祖先 `getComputedStyle` 循环与登录门禁正则。
  - `jd-embedded-session.ts:161,186`：`localAccounts = new Map<string, Accounts>()` 按 `owner` 缓存在内存中且**永不淘汰清理**。
  - `jd-embedded-session.ts:226`：`if (views.size >= 32) throw ...` 为全局共享上限且在 `disposeSession` 失败时可能滞留条目。
- **更优替代方案**：将宿主视图契约迁至 `@better-me/desktop-contracts`，平台账号配置改为表驱动注册，给 `localAccounts` 增加有界容量。

### `apps/web/server/jd-extractor.ts`
- **基础画像**：`882 lines` | HTML 职位详情解析核心、公开 HTTP 直连抓取 (`fetchPublicJd`)、自动等待登录/验证辅助器以及 `/api/jd-extract`、`/api/jd-browser-session`、`/api/jd-real-chrome` 等全套 HTTP/Vite 中间件 | **状态**：`PARTIAL_DEAD`（被 7 处生产模块与 17 个测试引用；导出类型 `AutoBrowserWaitOptions` [`588`] 无外部引用）。
- **目录与职责放置审视**：**严重职责过载的上帝文件**！同一个 882 行文件里既包含纯 HTML/JSON-LD 解析算法，又包含外网 HTTP 抓取客户端，还塞进了 4 个完全不同的 HTTP 路由中间件与 Vite 插件进程信号处理器。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `server/jd-extract/html-detail-parser.ts`（抽离原 `19-437` 行的 JSON-LD、地点披露、正文评分与多站点 HTML 解析逻辑，下沉至 `@better-me/source-adapters`，目标 `~410` 行）；
  2. `server/jd-extract/public-jd-fetcher.ts`（抽离原 `439-546` 行的公开页面受控抓取与重定向校验，目标 `~110` 行）；
  3. `server/jd-extract/auto-browser-wait.ts`（抽离原 `560-639` 行的门禁自动聚焦与轮询等待策略，目标 `~85` 行）；
  4. `server/jd-extract/jd-http-middlewares.ts`（抽离原 `548-559`、`641-855` 行的 `/api/jd-extract`、`/api/jd-browser-session`、`/api/jd-real-chrome` HTTP 处理器，目标 `~225` 行）；
  5. `server/jd-extract/jd-vite-plugin.ts`（抽离原 `857-882` 行的 Vite dev server 插件与退出清理钩子，目标 `~40` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-extractor.ts:479-546`：**SSRF / DNS Rebinding 防护缺失**。`fetchPublicJd` 仅通过 `normalizeJobShare` 校验了域名白名单，随后直接调用 `undici.request(current.toString(), { dispatcher: route.dispatcher })` (`497`)，**未调用 `controlled-egress.ts` 的 `assertPublicDns` 校验解析出的 IP 是否为私网/回环地址**（若攻击者控制白名单子域 DNS 记录或内部 DNS 污染即可探测内网）。
  - `jd-extractor.ts:754-758,781,878`：**请求来源鉴权不一致漏洞**。
    1. 在静态生产模式 `jdExtractRequest` (`754-758`) 中，仅当请求携带了 `Origin` 头时才比对 `origin !== expected`；**不带 `Origin` 头的非浏览器请求（如本机其他不可信脚本或反向代理转发请求）只要满足 `isTrustedLocalRequest` 即可绕过同源校验**（对比 `browserSessionMiddleware:682` 强制要求 `!request.headers.origin` 返回 403）！
    2. 在开发模式 Vite 中间件 (`878`) 中，`extractJob` 直接处理 `/api/jd-extract` POST 请求，**既未校验 `isTrustedLocalRequest` 也未校验 `Origin` 头**，导致任意第三方网页可通过简单/表单或无预检请求触发跨站请求或探测开发机接口！
  - `jd-extractor.ts:819-828` vs `689-692`：**端口参数校验遗漏**。`realChromeMiddleware` (`690`) 严格校验了 `port >= 1024 && port <= 65535`，而 `browserSessionMiddleware` 的 `platform-auth-status` / `open-platform-login` / `inject-cookies` 分支 (`820`) 直接写 `typeof body.port === "number" ? body.port : 9222`，允许传入 `NaN`、负数、小数或系统特权端口 `<1024`。
  - `jd-extractor.ts:576-578`：再次手写中文门禁消息子串正则 `/安全验证|访问验证|验证码|完成验证/`，未复用统一错误码。
  - `jd-extractor.ts:869-871`：`attachCleanup` 在模块级注册 `process.on("SIGINT"/"SIGTERM")`，回调内异步清理后再次调用 `process.kill(process.pid, signal)`，与外层宿主 (`dev-server.mjs` / Electron) 的优雅停机钩子产生二次信号竞态。
- **更优替代方案**：所有出网 HTTP 请求强制走加固了自定义 `lookup` IP 锁定的 `controlled-egress.ts`；统一所有 `/api/jd-*` 路由的同源 + 网关会话身份校验中间件；移除库文件内的 `process.kill(process.pid)` 副作用。

### `apps/web/server/jd-gate-patterns.ts`
- **基础画像**：`12 lines` | 登录门禁与人机验证提示词/标题共享正则常量表 | **状态**：`ACTIVE`（被 6 个服务端模块引用）。
- **目录与职责放置审视**：本意是作为单一门禁词表源，但实际上同目录下的 `jd-boss-response.ts:84-89`、`jd-cdp-dom-snapshot.ts:756-763`、`jd-extractor.ts:576-578` 和 `jd-harvest-visual.ts:17-22,164-166` 仍各自维护了分散的重复正则！
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-gate-patterns.ts:1-12`：词表未收口全仓所有门禁判断点，导致不同链路对同一风控页的判定结论（`login_required` vs `verification_required` vs `unknown_layout`）不一致。
- **更优替代方案**：将该词表上移至 `@better-me/source-adapters` 并强制全仓所有 HTML/CDP/视觉门禁检测统一调用同一个纯函数 `classifyRecruitmentGate({ url, title, visibleText })`。

### `apps/web/server/jd-harvest-diagnostics.ts`
- **基础画像**：`101 lines` | 批量采集异常页面的脱敏结构化观测快照 Schema 与本地 JSON 落盘留存器 | **状态**：`PARTIAL_DEAD`（`retainHarvestDiagnostic` 与 `HARVEST_PAGE_OBSERVATION` 被 4 处生产模块引用；导出类型 `HarvestDiagnosticRetention` [`55`] 无外部引用）。
- **目录与职责放置审视**：属于采集器调试遥测组件，随爬虫栈下沉至采集 Sidecar 更合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-harvest-diagnostics.ts:60,65`：**容量写满后永久静默停摆 Bug**！默认目录直接指回源码树 `../../../output/harvest-diagnostics`，且第 `65` 行判断一旦目录内累计满 `200` 个 `.json` 文件（`existing.filter(...).length >= MAX_DIAGNOSTIC_FILES`），便永远直接返回 `{ stored: false, reason: "capacity" }`，**没有任何最旧文件轮转淘汰（ring buffer / FIFO eviction）机制**！运行几次异常采集后诊断功能即永久失效。
  - `jd-harvest-diagnostics.ts:10-36,96`：**Schema 与采集脚本字段失配 Bug**。第 `96` 行 `HARVEST_PAGE_OBSERVATION` 专门统计并返回了 `emptyMarkers` 数组，但第 `10-36` 行 `Observation` Zod 对象漏声明了 `emptyMarkers` 字段且调用了 `.strip()`，导致采集到的 `emptyMarkers` 在入盘校验时被 100% 静默丢弃！
- **更优替代方案**：在 `Observation` Schema 中补齐 `emptyMarkers: z.array(Count).max(12).optional()`；将落盘路径迁至运行时日志目录并按时间戳排序淘汰超出 200 上限的最旧诊断文件。

### `apps/web/server/jd-harvest-visual-runtime.ts`
- **基础画像**：`140 lines` | 采集页面受阻时的本地 macOS Vision OCR（`swift -e`）与多模态视觉恢复模型调用运行时 | **状态**：`PARTIAL_DEAD`（`harvestVisualStatus`、`createHarvestVisualRuntime` 被 2 处生产模块引用；导出类型 `VisualModelReceipt` [`103`] 无外部引用）。
- **目录与职责放置审视**：在 `apps/web/server/` 内私自实现了一套绕过系统 LLM 网关与多账号模型中心的独立 OpenAI Responses API 客户端，破坏了 Agent OS 统一的模型治理边界。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-harvest-visual-runtime.ts:11,111`：**硬编码单一私有模型名与直连端点**。`Settings` Schema 写死 `model: z.enum(["gpt-6.1-sol"]).default("gpt-6.1-sol")` 与硬编码 `https://api.openai.com/v1/responses`，完全不支持用户在工作台配置的 Claude / Gemini / 本地兼容端点或多账号故障转移。
  - `jd-harvest-visual-runtime.ts:52`：**任意本地文件读取隐患**。从 `data/harvest-visual-settings.json` 读取 `settings.envFile` 后未经路径白名单约束直接 `readKeyFromEnvFile(settings.envFile)` 读取磁盘任意路径文件。
  - `jd-harvest-visual-runtime.ts:60-92`：**严重冷编译性能损耗**。每次调用 `macosVisionOcr` 都通过 `execFileAsync("swift", ["-e", script, file])` 从头启动 Swift 编译器解释执行源码（对比 `macos-mapkit-geo.ts:242-265` 已采用 `swiftc -O` 预编译二进制缓存），单张截图白白耗费 1.5~3 秒 CPU 编译时间且非 macOS 系统完全无 OCR 回退方案。
- **更优替代方案**：复用 `agent-host` 统一的视觉/LLM Provider 路由层，移除独立 `envFile` 文件读取；macOS OCR 改为预编译缓存二进制（与 `macos-mapkit-geo.ts` 共享编译脚手架），跨平台提供可选 Tesseract/RapidOCR 适配器。

### `apps/web/server/jd-harvest-visual.ts`
- **基础画像**：`207 lines` | 采集异常页视觉恢复决策器（严格限制仅点击页面内“重试/展开”按钮，拒绝自动操作登录与验证码，带会话级模型调用预算） | **状态**：`PARTIAL_DEAD`（`HarvestVisualRecovery` 被 4 处生产模块引用；导出类型 `VisualGate` [`4`]、`VisualAction` [`8`]、`VisualResult` [`10`] 无外部引用）。
- **目录与职责放置审视**：安全克制原则（`SAFE_LABEL` + 禁止绕过验证码）设计得很好，但应作为通用 Browser Agent 的恢复策略组件而非焊死在 `jd-*` 命名空间。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-harvest-visual.ts:17-22,164-166`：再次重复编写了两组门禁正则 (`VERIFY_TEXT` / `LOGIN_TEXT` 及 `164` 行英文补充正则)，未与 `jd-gate-patterns.ts` 合并。
  - `jd-harvest-visual.ts:193-196`：解析 PNG 宽高直接执行 `bytes.readUInt32BE(16)` / `bytes.readUInt32BE(20)`，未校验字节 `12..15` 是否为 `"IHDR"` 块标识（若遇罕见前置块如 Apple `CgBI` 则读出错误尺寸）。
- **更优替代方案**：补充 `bytes.subarray(12, 16).toString("ascii") === "IHDR"` 断言，统一门禁词表并清理 3 个未使用类型导出。

### `apps/web/server/jd-liepin-description.ts`
- **基础画像**：`11 lines` | 猎聘详情页 `<dt>` 标题（`职位描述` / `任职要求`）识别微函数 | **状态**：`ACTIVE`（被 `jd-cdp-dom-snapshot.ts`、`jd-extractor.ts` 及 2 个测试引用）。
- **目录与职责放置审视**：仅 11 行的站点文本匹配规则单独占一个服务端文件，碎片化严重，应直接归入 `@better-me/source-adapters` 猎聘模块。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-liepin-description.ts:4-5`：仅匹配固定中文标题（如 `职位介绍`、`岗位描述` 变体未覆盖）。
- **更优替代方案**：并入 `@better-me/source-adapters` 的猎聘解析配置。

### `apps/web/server/jd-live-batch-search.ts`
- **基础画像**：`467 lines` | 多平台实时批量岗位搜索总控编排器（支持 `managed-background`、`managed` 与 `real-chrome` 9222 端口三种模式，外加 LinkedIn HTTP 访客直连通道与智联门禁校验） | **状态**：`ACTIVE`（被 `jd-embedded-batch.ts`、`jd-search-api.ts`、`atlas-preview.ts` 3 处生产模块与 6 个测试引用）。
- **目录与职责放置审视**：将多平台并发调度、LinkedIn HTML 抓取器（`141-249` 行）与 Chrome 9222 端口进程唤醒硬耦合在一起。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-live-batch-search.ts:159-165`：`fetchLinkedinDirectCards` 直接通过 `undici.request(targetUrl)` 请求外网，虽限制了固定构造的 `www.linkedin.com` URL，但未走统一的 `controlled-egress.ts` 审计与超时流控管道。
  - `jd-live-batch-search.ts:373,376,433`：在 `real-chrome` 分支中多处写死调试端口号 `9222`，不支持自定义端口或桌面动态端口透传。
  - `jd-live-batch-search.ts:260`：未传 `providers` 时默认写死 `["liepin", "51job", "boss", "linkedin"]`，面向海外求职用户时仍默认发起三家国内招聘站请求。
  - `jd-live-batch-search.ts:320,454`：对 `linkedinDirectResult` 重复调用两次 `reportResult`（虽靠 `304` 行 `reportedProviders` Set 幂等拦截，但控制流冗余易读性差）。
- **更优替代方案**：根据工作区目标求职区域/语言动态推导默认 `providers`；消除硬编码 `9222`，将 LinkedIn 公开列表抓取移入 `@better-me/source-adapters`。

### `apps/web/server/jd-live-cdp-capture.ts`
- **基础画像**：`746 lines` | 单平台原生 CDP 搜索列表多页抓取状态机（负责后台标签租约、网络静默等待、DOMSnapshot/Runtime 双轨卡片提取、视觉恢复、滚动加载与点击下一页循环） | **状态**：`ACTIVE`（被 `jd-live-batch-search.ts`、`jd-managed-live-search.ts` 2 处生产模块引用，无直接独立单测文件）。
- **目录与职责放置审视**：**全文件几乎由单个长达 698 行的巨型函数 `captureProviderViaNativeCdp` (`49-746`) 构成**，内部包含 30 余个可变局部状态变量与深层嵌套 `while/for/try` 循环，圈复杂度极高且极难单独测试中间分支。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `server/live-capture/cdp-network-quiet-tracker.ts`（抽离原 `64-158`、`730-745` 行的在途请求跟踪、文档加载状态与 `waitForQuiet` 静默判定器，目标 `~130` 行）；
  2. `server/live-capture/cdp-page-card-sampler.ts`（抽离原 `219-318` 行的原生 `DOMSnapshot` 投影优先 + `extractCardsViaEvaluate` 降级与门禁/空态合并器，目标 `~140` 行）；
  3. `server/live-capture/cdp-pagination-loop.ts`（抽离原 `330-650` 行的单页懒加载滚动循环、跨页指纹推进校验与进度上报循环，目标 `~260` 行）；
  4. `server/live-capture/cdp-capture-diagnostics.ts`（抽离原 `660-725` 行的异常诊断快照组装与结果收尾，目标 `~95` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-live-cdp-capture.ts:49-746`：698 行单一巨型函数、13 个位置参数 (`49-62`)，可维护性与可测性严重受限。
  - `jd-live-cdp-capture.ts:278`：在交互等待门禁恢复分支中硬编码调用 `focusForInteractiveWait(9222)`，忽略实际连接的动态 CDP 端口。
  - `jd-live-cdp-capture.ts:399`：通过 `Runtime.evaluate` 执行 `"window.scrollBy(0, 1200); true;"` 触发主世界脚本执行，与同链路推崇的零 `Runtime` 暴露原则冲突（完全可用已授权的 `Input.dispatchMouseEvent` `mouseWheel` [`jd-native-cdp.ts:39`] 替代）。
- **更优替代方案**：将 13 参数巨型函数重构为配置对象驱动的四阶段流水线类，用 `Input.dispatchMouseEvent({ type: "mouseWheel" })` 替代 `Runtime.evaluate` 滚动，并透传真实浏览器端口。

### `apps/web/server/jd-live-search-cards.ts`
- **基础画像**：`886 lines` | 实时批量搜索的数据契约、深度预算、主世界 DOM 卡片提取脚本 (`extractCardsViaEvaluate`)、分页指纹推进判定与跨平台点击“下一页”脚本 | **状态**：`PARTIAL_DEAD`（被 3 处生产模块引用；**存在 7 个死导出** [`289, 516, 522, 567, 602, 812, 824`]：`LIVE_BATCH_PROGRESS_CARD_LIMIT`、`PlatformSearchAdvance`、`LiveBatchAdvanceDecision`、`LiveSearchPageTransition`、`hasSearchPageAdvanced`、`safePlatformUrl`、`getDomainSynonymKeywords` 全仓无任何外部引用）。
- **目录与职责放置审视**：886 行混合了 Zod 协议 Schema、页面注入爬虫脚本、分页状态机以及一段早已废弃的关键词同义词表。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `server/live-capture/live-batch-contracts.ts`（抽离原 `18-220` 行的 `LiveBatchSearchInputSchema`、覆盖率模型与各深度档位页数/卡片预算函数，目标 `~205` 行）；
  2. `server/live-capture/card-sanitizer.ts`（抽离原 `221-317` 行的卡片去重键、乱码清洗与字段裁剪，目标 `~105` 行）；
  3. `server/live-capture/evaluate-card-extractor.ts`（抽离原 `319-514` 行的 7 平台 DOM 选择器评估器并修复参数序列化，目标 `~190` 行）；
  4. `server/live-capture/pagination-driver.ts`（抽离原 `516-810` 行的分页推进判定与下一页定位点击逻辑，删除死导出，目标 `~250` 行）；
  5. `server/live-capture/search-url-pagination.ts`（抽离原 `860-886` 行的 `buildPaginatedSearchUrl`，删除 `812-858` 死代码，目标 `~45` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-live-search-cards.ts:359,397,442`：**P0 模板字符串脚本注入/语法崩坏漏洞**！在 `extractCardsViaEvaluate` 拼接发给 `Runtime.evaluate` 的 JS 源码字符串时，第 `367` 行正确写了 `const base = ${JSON.stringify(pageUrl)};`，但第 `359` 行（猎聘）、第 `397` 行（51JOB）和第 `442` 行（BOSS）却直接写了裸模板插值：``url: href || ("${pageUrl}#" + cards.length)``！一旦目标站重定向后的 URL 包含未编码的 `"`、`\` 或换行符，拼接出的 JS 代码会立即语法报错甚至在目标页面上下文中构成脚本注入！同样地，第 `725` 行 `clickPlatformNextPage` 中也使用了裸插值 `"${provider}"`。
  - `jd-live-search-cards.ts:824-858`：**100% 死代码 + 个人简历方向硬编码污染**。`getDomainSynonymKeywords` 全仓零引用，且第 `829-830` 行硬编码了 `if (/c#|dotnet|\.net/i.test(kw)) return [base, "上位机", ".NET开发"]` 等开发者个人求职偏好，与前端 `src/lib/job-search-synonyms.ts` 重复。
  - `jd-live-search-cards.ts:289,516,522,567,602,812`：6 处未使用的死导出（`hasSearchPageAdvanced` 与 `safePlatformUrl` 等实现完后从未被 `jd-live-cdp-capture.ts` 接入）。
- **更优替代方案**：立即将所有 `Runtime.evaluate` 动态参数统一改为 `JSON.stringify(...)` 注入（或 `Runtime.callFunctionOn` 传结构化 `arguments`），彻底删除 `812-858` 行死代码与其余未使用导出。

### `apps/web/server/jd-live-search-tabs.ts`
- **基础画像**：`172 lines` | 真实 Chrome 模式下的平台后台搜索标签页租约注册表（保证仅复用/关闭本工具自己创建的标签页，绝不触碰用户个人标签页） | **状态**：`ACTIVE`（被 `jd-live-batch-search.ts`、`jd-search-api.ts` 等 3 处生产模块与 2 个测试引用）。
- **目录与职责放置审视**：所有权隔离语义（`Only targets created here are reusable. Never adopts an existing user tab`）设计清晰，归属合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-live-search-tabs.ts:21,32`：`retiredGenerations = new Set<string>()` 只增不减，无容量上限。
  - `jd-live-search-tabs.ts:118,126`：`collections` 全局硬上限为 `8` (`if (collections.size >= 8) throw ...`) 且空闲超时长达 `120_000ms` (`119`)；若前端未主动调用 `release-live-search-tabs`（如刷新页面或断网），8 次搜索即可在 2 分钟内耗尽全服配额。
  - `jd-live-search-tabs.ts:136`：`releaseLiveSearchTabs` 默认绑定无参 `connectRealChromeCdp`（固定 9222 端口）。
- **更优替代方案**：限制 `retiredGenerations` 保留最近 32 代；在 SSE 流断开时自动触发 `idleLiveSearchTabs` 缩短回收窗口，并按会话配置传入真实 CDP 端口。

### `apps/web/server/jd-managed-browser-proxy.ts`
- **基础画像**：`148 lines` | 受管国内直连代理进程（Windows Mihomo `127.0.0.1:17891`）只读二进制哈希、配置文件哈希与进程树归属证明器 | **状态**：`PARTIAL_DEAD`（`createManagedDomesticBrowserProxyVerifier`、`verifyManagedDomesticBrowserProxy` 被 `jd-browser-session.ts`、`jd-managed-browser-proxy.test.ts` 引用；导出类型 `ManagedProxyVerifierOptions` [`27`] 无外部引用）。
- **目录与职责放置审视**：**严重阻碍开源通用化的单机私有运维绑定代码**，不应存在于开源主仓库的核心 Web Server 中。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-managed-browser-proxy.ts:9-13,41-45,62,111,115,119`：**写死单台 Windows 开发机的私有二进制与网卡配置哈希**！代码中硬编码了：
    - 固定端口 `http://127.0.0.1:17891` (`9`)；
    - 固定 Windows 可执行文件名 `data/domestic-route/mihomo-windows-amd64-compatible.exe`、固定文件字节数 `61_276_672` (`62`) 与 SHA256 `04f8d7fc...` (`13`)；
    - 固定 `config.yaml` SHA256 `ab39c59d...` (`10`)——且第 `119` 行表明该 `config.yaml` 内写死了本机物理网卡 `interface-name: '...'`！这意味着**全世界除作者本人那一台特定网卡名称的 Windows 电脑外，没有任何其他用户的机器可能通过 `sha(before.config) === CONFIG_SHA` 校验**；macOS / Linux 在第 `111` 行更是直接返回 `false`。
  - `jd-managed-browser-proxy.ts:95-98`：每次校验并发拉起 `powershell.exe` 与 `netstat.exe -ano -p tcp`（最大缓冲 2MB），在高频页面 `verifyNetwork` (`jd-native-liepin.ts:166,231,282` 与每次 `current()` `jd-native-liepin-browser.ts:499`) 中反复产生重型子进程开销！
- **更优替代方案**：将本机代理证明机制改为可配置的通用策略（例如由应用自身生成启动随机 HMAC 令牌或自签名本地回环代理证书/运行时 manifest），移除写死的个人 `config.yaml` SHA256 与 Windows 专属限制。

### `apps/web/server/jd-managed-live-search.ts`
- **基础画像**：`232 lines` | 基于 Playwright `persistentJobBrowser` 单页 CDP 会话包装器的受管多平台实时搜索执行器（支持遇到登录/验证门禁时保留窗口供用户人工处理后接续） | **状态**：`PARTIAL_DEAD`（核心函数被 3 处生产模块与 2 个测试引用；导出类型 `ManagedLiveSearchDependencies` [`100`] 无外部引用）。
- **目录与职责放置审视**：通过 `pageConnection` (`29-84`) 把 Playwright `CDPSession` 适配成 `NativeCdp` 接口以复用 `captureProviderViaNativeCdp` 的思路巧妙，但全局静态 Map 锁限制了并发与容错。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-managed-live-search.ts:18-21,107,121`：`heldGates`、`activePlatforms`、`managedRuns`、`pendingCleanup` 均为模块级全局单例容器；一旦某个平台进入 `heldGates` 等待人工登录且用户未关闭窗口，其他 `owner` 访问同一平台将一直抛错 (`121`)。
  - `jd-managed-live-search.ts:86-98,202-203`：若 `page.release()` 偶发抛错，租约被塞入 `pendingCleanup` 且无后台定时重试或过期清理；只要达到 8 个残留 ID (`203`)，所有后续受管搜索将被永久拒绝。
- **更优替代方案**：为 `heldGates` 与 `pendingCleanup` 增加与 `jd-live-search-tabs.ts` 一致的 `IDLE_MS` 超时自动回收与重试释放机制，删除死导出 `ManagedLiveSearchDependencies`。

### `apps/web/server/jd-native-boss-expand.ts`
- **基础画像**：`112 lines` | 原生 CDP 下对 BOSS直聘“查看全部”折叠按钮执行视口滚动、几何命中测试 (`DOM.getNodeForLocation`) 与鼠标点击的受控执行器 | **状态**：`ACTIVE`（被 `jd-native-liepin-browser.ts` 与 1 个测试引用）。
- **目录与职责放置审视**：校验链（展开前规划 → 滚动 → 二次规划一致性比对 → 命中测试 → 同步身份核验 → 点击）严谨，但属于平台特化动作，应随原生采集器模块化归档。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-native-boss-expand.ts:47-48`：`clickPoint` 苛刻要求 `visual.clientWidth === layout.clientWidth`、`visual.clientHeight === layout.clientHeight` 且 `visual.scale === 1`；在用户手动缩放过浏览器页面或存在视口偏移时直接静默返回 `undefined` 放弃展开，导致详情读取失败。
- **更优替代方案**：支持按 `visual.scale` 与 `visual.offsetX/Y` 线性换算视口输入坐标，或在专用无状态采集页启动时重置页面缩放比。

### `apps/web/server/jd-native-cdp.ts`
- **基础画像**：`178 lines` | 零外部依赖的轻量 WebSocket CDP 客户端封装、协议方法强白名单拦截器与安全标签页关闭确认器 (`closeNativeTarget`) | **状态**：`PARTIAL_DEAD`（核心函数被 12 处生产模块与 12 个测试广泛引用；导出类型 `NativeSocket` [`52`]、`NativeTargetClose` [`148`] 无外部引用）。
- **目录与职责放置审视**：是整个原生 CDP 层的核心底座，适合提炼为独立内部基础包 `@better-me/cdp-transport`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-native-cdp.ts:19-20,54,102`：**安全边界注释与真实代码严重失实**！第 `54` 行 JSDoc 明确写道：`/** No Runtime enable/evaluate, Console, Log, page globals or remote error strings. Only resume owned paused targets. */`，然而第 `19` 行 `METHODS` 白名单与第 `102` 行实际上已经加入了 `"Runtime.evaluate"`（供批量搜索拼字符串脚本使用），这意味着任何拿到 `NativeCdp` + 已附着 `sessionId` 的调用方都能在目标页面主世界执行任意 JS，打破了原生通道引以为傲的“纯 DOMSnapshot 零脚本接触”安全假设！
  - `jd-native-cdp.ts:68-70`：`const text = (event as MessageEvent).data; if (typeof text !== "string" || text.length > 8 * 1024 * 1024) { end(); socket.close(); return; }`——1) 若大页面 `DOMSnapshot.captureSnapshot` 返回超过 `8 MiB` JSON，客户端直接静默掐断整个浏览器 WebSocket 连接导致所有共享会话雪崩（而非仅拒绝当前请求 `id`）；2) 未兼容二进制帧/`ArrayBuffer` 转字符串。
- **更优替代方案**：将 `createNativeCdp` 拆分为严格零脚本模式（`allowRuntimeEvaluate: false` 默认关闭）与显式受控模式；单条响应超限时若能解析出响应 `id` 应仅 `reject` 对应请求或提高快照帧阈值，避免直接 `socket.close()` 连坐整颗浏览器实例。

### `apps/web/server/jd-native-edge.ts`
- **基础画像**：`279 lines` | Windows 专属本机 Microsoft Edge 独立 Profile 启动器、PowerShell WMI 进程树归属证明、断线重连与退出核验器 | **状态**：`PARTIAL_DEAD`（被 4 处生产模块与 6 个测试引用；导出函数 `nativeProfileOccupancySnapshots` [`41`] 无外部引用——外部仅调用单数版或 `inspectNativeProfileOccupancies`）。
- **目录与职责放置审视**：深度绑定 `win32` + `msedge.exe` + `powershell.exe`，与 macOS/Linux 的 `jd-desktop-chrome.ts` / `jd-real-chrome-launcher.ts` 完全割裂，使 Windows 与 macOS 跑在两套截然不同的浏览器架构上。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-native-edge.ts:118-122,207,216-222,260-272`：**Windows 下灾难级的 PowerShell 子进程轮询风暴**！`machine(port)` 每次调用都会 `execFile("powershell.exe", ...)` 冷启动一个完整的 PowerShell 进程执行 `Get-CimInstance Win32_Process` + `Get-Process` + `Get-NetTCPConnection`；而在启动循环 (`261-272`, 15 秒窗口, 间隔 `100ms`) 与关闭循环 (`216-222`, 8 秒窗口, 间隔 `100ms`) 中连续串行调用 `machine(port)` 高达数十次，每次冷启动 PowerShell 耗费数百毫秒 CPU 与高昂系统调用开销！
  - `jd-native-edge.ts:123-128,152,155`：**端口预留 TOCTOU 竞态**。`reservePort()` 先绑定 `127.0.0.1:0` 取到空闲端口后立即 `server.close()` 释放，随后还要跑一次慢速 PowerShell `machine(port)` (`152`) 才去 `spawn(msedge.exe, "--remote-debugging-port=${port}")` (`155`)——在这数百毫秒空窗期内该临时端口随时可能被本机其他进程抢占（对比 `jd-desktop-chrome.ts:29` 直接使用 Chromium 原生 `--remote-debugging-port=0` + `DevToolsActivePort` 完全无竞态）。
  - `jd-native-edge.ts:141,156`：写死仅支持 Windows Microsoft Edge 与 `--lang=zh-CN`。
- **更优替代方案**：改用 Chromium 原生 `--remote-debugging-port=0` 读取 Profile 目录下的 `DevToolsActivePort` 消除端口竞态与高频 `Get-NetTCPConnection` 轮询；Windows 进程存活校验优先用 `process.kill(pid, 0)` + 轻量 `tasklist /FI "PID eq ..."`，仅在首次绑定归属时做一次 CIM 命令行核验。

### `apps/web/server/jd-native-liepin-browser.ts`
- **基础画像**：`585 lines` | 原生 Edge CDP 页面租约与生命周期协议状态机（名义叫 `NativeLiepinBrowser`，实际同时承载猎聘、BOSS直聘、51JOB 三个平台的原生抓取、网络拦截、文档提交身份证明与折叠展开） | **状态**：`ACTIVE`（被 3 处生产模块与 11 个测试引用）。
- **目录与职责放置审视**：**严重命名腐化（Naming Drift）**。最初仅为猎聘编写，后不断叠加 BOSS直聘与 51JOB 分支 (`41, 77, 273, 424-465, 482`)，但文件名、函数名 `createNativeLiepinBrowser` 与接口名 `NativeLiepinPage` 从未重命名，造成极高认知误导。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-native-liepin-browser.ts:41,43,55,82`：文件名与导出符号全部冠以 `Liepin`，实则通过 `platform: "猎聘" | "BOSS直聘" | "51JOB"` 硬分支驱动三套平台逻辑。
  - `jd-native-liepin-browser.ts:257`：`if (pages.size) throw nativeUnavailable(...)` 强制每个平台浏览器同一时刻最多打开 1 个页面租约。
  - `jd-native-liepin-browser.ts:425`：在底层浏览器帧捕获器中硬编码猎聘某个具体活动页路径 `url.hostname === "wow.liepin.com" && url.pathname === "/t1012695/4410f519.html"` 判定为 `login_required`，站点更换活动落地页 URL 后即失效。
- **更优替代方案**：重命名为平台无关的 `createNativeCdpBrowser`，将平台专属门禁 URL、根滚动模式与折叠展开钩子抽成 `PlatformNativeDriver` 策略表。

### `apps/web/server/jd-native-liepin.ts`
- **基础画像**：`376 lines` | 原生 CDP 会话生命周期编排器（包装 `createNativeLiepinBrowser` 提供 `start / startSearch / read / readSearch / inspect / extend / close` 会话语义） | **状态**：`PARTIAL_DEAD`（工厂函数 `createNativeLiepinSessions` 被 `jd-browser-session.ts` 及 6 个测试引用；**模块末尾第 `376` 行 `export const nativeLiepinSessions = createNativeLiepinSessions()` 全仓零引用**！）。
- **目录与职责放置审视**：同样存在 `Liepin` 命名腐化问题，且与 `jd-browser-session.ts` 的会话过期定时器、互斥 `run()`、稳定帧二次核验循环有约 60% 的同构重复逻辑。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-native-liepin.ts:376`：**模块加载期无用单例副作用**。`export const nativeLiepinSessions = createNativeLiepinSessions()` 在模块被导入时立即在后台实例化了一个无人使用的 `createNativeLiepinBrowser({ platform: "猎聘" })` 闭包对象，而真正的生产实例是在 `jd-browser-session.ts:905-929` 里重新调用 `createNativeLiepinSessions(...)` 创建的！
  - `jd-native-liepin.ts:110,126`：单平台全局单会话锁 (`sessions.size || launching.size`)，不支持多用户隔离。
  - `jd-native-liepin.ts:169-221,236-274`：以 `200ms` 高频间隔连续循环调用 `page.capture`（每次执行完整 `DOMSnapshot.captureSnapshot` + `DOM.getDocument` 两次 + `Page.getFrameTree` 三次），40 秒窗口内最多可发起 200 轮重型 CDP 往返。
- **更优替代方案**：删除第 `376` 行死单例 `nativeLiepinSessions`；与 `jd-browser-session.ts` 合并抽象出一套通用的 `SessionLeaseManager<TPage>`，并在 CDP 帧未发生 DOM/网络事件变化时自适应退避采样间隔（`200ms -> 500ms -> 1000ms`）。

### `apps/web/server/jd-native-target-policy.ts`
- **基础画像**：`280 lines` | 原生 CDP 浏览器级 `Target.setAutoAttach` 子目标/弹窗/Worker/ServiceWorker/WebSocket 零信任网络拦截策略机 | **状态**：`PARTIAL_DEAD`（`createNativeTargetPolicy` 与 `isNativeBrowserSetupTarget` 被 `jd-native-liepin-browser.ts` 及 1 个测试引用；导出类型 `NativeTargetPolicyOptions` [`3`]、`NativeTargetPolicy` [`13`] 无外部引用）。
- **目录与职责放置审视**：子目标继承拒绝（`inheritedDeny`）与 `waitForDebuggerOnStart` 首包拦截设计精良，适合随 `@better-me/cdp-transport` 一起沉淀为通用安全浏览器沙箱组件。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-native-target-policy.ts:30,105,195`：硬编码仅识别 Edge 专属同步弹窗 `edge://sync-confirmation-dialog/`，不兼容 Chrome/Chromium 的 `chrome://signin-dice-web-intercept` 等首次引导页。
  - `jd-native-target-policy.ts:51,265`：`forgotten = new Set<string>()` 每次释放页面调用 `forget(targetId)` 时只增不减，长驻浏览器进程下无上界淘汰。
- **更优替代方案**：扩展 Chromium 系内置引导页识别集合，将 `forgotten` 改为固定容量环形缓冲或随 `targetDestroyed` 后延迟清理，移除未使用导出类型。

### `apps/web/server/jd-persistent-browser.ts`
- **基础画像**：`486 lines` | Playwright 跨平台持久 Profile 上下文池（每个招聘平台独立目录、内置 `about:blank` 保活页、WebSocket/ServiceWorker 全局阻断与白名单路由守卫） | **状态**：`PARTIAL_DEAD`（`createPersistentJobBrowser`、`managedJobBrowserAvailable` 等被 5 处生产模块与 3 个测试引用；**5 个导出类型** `PersistentJobBrowserOptions` [`11`]、`PersistentJobPageOptions` [`20`]、`PersistentJobPageAcquisitionObserver` [`30`]、`PersistentJobBrowserStatus` [`35`]、`PersistentJobBrowser` [`486`] 全仓无外部具名导入）。
- **目录与职责放置审视**：相比单实例锁，该上下文池支持按平台隔离 Profile 与多页面租约，是 4 套浏览器底座中最适合作为跨平台统一底座的一套，但仍写死了 8 个招聘平台枚举。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-persistent-browser.ts:53-58`：**Linux 浏览器探测残缺 Bug**。`managedJobBrowserAvailable()` 在 Linux 下仅硬编码检查 `existsSync("/opt/google/chrome/chrome")` (`57`)，漏掉了 `/usr/bin/google-chrome`、`/usr/bin/google-chrome-stable`、`/usr/bin/chromium`、`/usr/bin/chromium-browser` 等主流发行版与 Docker 容器安装路径（甚至与隔壁 `jd-real-chrome-launcher.ts:148-159` 遍历 `PATH` 的逻辑自相矛盾！），导致 Linux/容器环境下 `/api/jd-search` `capabilities` 误报 `batch: "not-configured"`！
  - `jd-persistent-browser.ts:134`：在 macOS/Linux 实际启动的是 Google Chrome (`240` 行 `channel: "chrome"`)，但关闭失败报错文案却硬编码写死 `"未能确认专用 Edge 窗口已经关闭"`！
  - `jd-persistent-browser.ts:246`：对 LinkedIn、Seek、Indeed、GradConnection 等海外平台也无条件写死 `locale: "zh-CN"`。
  - `jd-persistent-browser.ts:299-306`：已初始化的浏览器上下文 (`slot`) 一旦打开便无限期常驻内存（无空闲自动休眠关闭定时器），8 个平台全开将常驻 8 套独立 Chromium 浏览器进程群（数 GB 内存）。
- **更优替代方案**：复用统一的跨平台浏览器可执行文件探测器；根据平台默认语言设置 `locale`；为长期零活动租约（如空闲 15 分钟）的 `Slot` 增加自动休眠关闭策略。

### `apps/web/server/jd-real-chrome-launcher.ts`
- **基础画像**：`750 lines` | 本机真实 Chrome/Edge 调试端口（默认 `9222`）进程启动、归属标记核验、多标签页投递、4 大平台登录态探测与 Cookie 注入器 | **状态**：`PARTIAL_DEAD`（核心函数被 5 处生产模块与 3 个测试引用；导出类型 `RealChromeLaunchOptions` [`19`]、`CookieInputParam` [`643`] 无外部引用）。
- **目录与职责放置审视**：750 行混杂了底层 OS 进程表查询（`lsof`/`ps`/`netstat`/`osascript`）、浏览器启动生命周期、招聘平台特定登录 URL 表以及业务 Cookie 启发式解析（`wt2` / `lt_token` / `li_at`）。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `server/real-chrome/ownership-verifier.ts`（抽离原 `24-88`、`202-227` 行的 `.betterme-chrome-owner.json` 标记读写、异步化 OS 监听进程核验与 macOS 窗口置顶，目标 `~150` 行）；
  2. `server/real-chrome/browser-launcher.ts`（抽离原 `11-23`、`90-186`、`229-388` 行的跨平台浏览器寻址、启动/关闭/聚焦控制，目标 `~240` 行）；
  3. `server/real-chrome/recruitment-tabs.ts`（抽离原 `188-200`、`390-447`、`622-641` 行的允许 URL 校验与单/多标签打开器，目标 `~120` 行）；
  4. `server/real-chrome/platform-cookie-auth.ts`（抽离原 `449-620`、`643-750` 行的平台登录态巡检与 Cookie 清洗注入，目标 `~240` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-real-chrome-launcher.ts:63,67,207,211,215`：**同步子进程阻塞 Node.js 事件循环**！`verifyDevProfileOwnershipOnPort` 与 `ownedListenerPid` 在每次 `/api/jd-real-chrome` 状态轮询、每次 `connectRealChromeCdp` 甚至每次 `probeRealChromeCdp` 时都同步执行 `execFileSync("lsof", ...)` + `execFileSync("ps", ...)`（Windows 下 `execFileSync("netstat.exe", ...)`），单次调用最多阻塞主线程 `1.6s`，高并发下直接卡死整个 Web 网关！
  - `jd-real-chrome-launcher.ts:68,216-217`：**含空格路径或末尾参数匹配脆弱性**。`command.includes(\` --user-data-dir=${profileDir} \`)` 强依赖参数两侧都恰好有一个空格；若 `--user-data-dir` 位于命令行末尾或路径在特定 shell/OS 输出中被引号包裹，归属校验将误判失败。
  - `jd-real-chrome-launcher.ts:112-113,426-427`：**硬编码 `"Google Chrome"` AppleScript 激活错误应用**！`findRealBrowserBinary()` (`124-130`) 支持回退选择 Microsoft Edge、Brave Browser 或 Chromium，但 `scheduleLaunchActivation` (`112`) 和 `openRealChromeTabs` (`426`) 却写死执行 `osascript -e 'tell application "Google Chrome" to activate'`——当用户机器只装了 Edge 或 Brave 时，不仅无法前置实际浏览器，反而会报错或意外唤醒未使用的 Chrome！
  - `jd-real-chrome-launcher.ts:510-613`：**平台登录态探测严重漏报 + CDP Session 泄漏**！
    1. `getPlatformAuthStatuses` 仅当当前恰好打开着 `zhipin.com` / `liepin.com` / `linkedin.com` 页面标签时 (`pageTargets.find(...)` 于 `511, 543, 580`) 才会去查 Cookie；一旦用户登录完顺手关掉了那个标签页（哪怕只剩 `about:blank` 或其他平台页，Cookie 依然完好保存在浏览器 Profile 中），BOSS直聘会被立即误判回 `"login_required"` (`474`)！其实只需附着任意一个已存在 `page` target 调用 `Network.getCookies({ urls: ["https://www.zhipin.com", "https://www.liepin.com", "https://www.linkedin.com"] })` 即可一次读出所有平台登录 Cookie！
    2. 第 `515`、`548`、`584`、`686` 行调用 `Target.attachToTarget` 后从未配对调用 `Target.detachFromTarget`（虽然后续关闭了整个 WebSocket 连接，但在浏览器侧留下短暂悬挂调试附着）。
  - `jd-real-chrome-launcher.ts:31`：默认开发 Profile 直接创建在用户主目录根下 `~/.betterme-chrome-profile`，污染 `$HOME`（应遵循 macOS `~/Library/Application Support/...` / XDG `~/.local/share/...` 规范）。
- **更优替代方案**：将 `lsof`/`ps`/`netstat` 改为异步 `execFile` 并带短期（如 1s）PID 归属缓存；在 `getPlatformAuthStatuses` 中附着单个页面一次性查询全部受支持域名 Cookie 并在 `finally` 中 `detachFromTarget`；AppleScript 激活改为按实际二进制对应的 Bundle 路径或 PID（复用第 `221` 行已有的 `activateOwnedMacProcess(pid)`！）。

### `apps/web/server/jd-search-api.ts`
- **基础画像**：`225 lines` | `/api/jd-search` 统一 POST RPC 与 SSE 流式实时搜索中间件（覆盖能力查询、单平台搜索会话、多平台 SSE 流式批量采集、门禁聚焦与企业情报查询） | **状态**：`ACTIVE`（被 `jd-extractor.ts`、`jd-desktop-bridge.ts` 及 1 个测试引用）。
- **目录与职责放置审视**：把与浏览器搜索无关的工商/企业情报接口 (`company-intelligence`、`company-intelligence-batch`，`208-220` 行) 塞进了 `/api/jd-search` 的 `body.action` 分发器中，API 语义边界混乱。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-search-api.ts:31-35,53-58`：JSON 与 SSE 响应均未设置 `X-Content-Type-Options: nosniff`。
  - `jd-search-api.ts:164`：`const owner = "${request.headers.origin}\n${request.headers.host}"` 未结合认证网关的用户主体 ID，多租户同源环境下无法隔离用户级采集会话。
  - `jd-search-api.ts:148,156`：5 秒请求体读取超时器 `timer` 仅保护 JSON body 接收阶段，一旦进入 `194` 行非流式 `live-batch-search` 或 `218` 行 `company-intelligence-batch`，服务端无顶层响应硬超时兜底。
- **更优替代方案**：将企业情报查询拆分为独立语义路由 `/api/company-intelligence`；从受信网关头提取已认证 `ownerId` 与同源标识组合隔离租户会话，补齐安全响应头。

### `apps/web/server/jd-search-capture.ts`
- **基础画像**：`481 lines` | 8 大招聘平台搜索结果卡片 DOM 选择器配置表、Cheerio 卡片结构化抽取器（含智联雇主-职位双向锚点核验）与主世界可见搜索卡片快照脚本生成器 (`buildVisibleJobSearchSnapshot`) | **状态**：`PARTIAL_DEAD`（核心函数与常量被 8 处生产模块和 5 个测试引用；导出类型 `JobSearchCaptureConfig` [`30`] 无外部具名引用）。
- **目录与职责放置审视**：480 行全是具体招聘网站的 CSS 选择器、URL 正则与卡片解析规则，理应 100% 归属 `packages/source-adapters`，而非驻留在 Web 壳层服务器中。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-search-capture.ts:59`：**硬编码猎聘构建期混淆类名 `_40108qjbMk`**（`.jobDetailBox > a > div > .jobTitleBox ~ span._40108qjbMk`），与 `jd-cdp-dom-snapshot.ts:550` 形成双点脆弱耦合。
  - `jd-search-capture.ts:112-135`：`detailIdentity` 完整复制了 `jd-extractor.ts:59-105` 的各平台单岗 URL 正则，两处独立演进极易失步。
  - `jd-search-capture.ts:402-479`：`buildVisibleJobSearchSnapshot` 生成的内联脚本中，`visible(element)` (`415-421`) 无任何记忆化缓存，在 `renderedText(document.body)` 遍历最多 10 万个文本节点 (`425-427`) 以及 `copyVisible` 深拷贝最多 500 张卡片子树 (`453, 469`) 时对每个节点的整条祖先链重复调用 `getComputedStyle` 与 `getBoundingClientRect`，在大列表页造成严重的布局强制同步回流（Layout Thrashing）。
  - `jd-search-capture.ts:458-460`：再次重复实现 51JOB `sensorsdata` 伪造 `<a href>` 逻辑。
- **更优替代方案**：整体迁入 `@better-me/source-adapters` 并与 `jd-extractor.ts` 共享唯一的 `detailIdentity`；在 `buildVisibleJobSearchSnapshot` 内用 `const visCache = new WeakMap()` 缓存元素的计算样式可见性，将复杂度从 $O(N \cdot D)$ 降至 $O(N)$。

### `apps/web/server/jd-session-router.ts`
- **基础画像**：`373 lines` | 多浏览器后端会话路由器（统一调度 Playwright 标准池、Windows 原生猎聘/BOSS/51JOB 引擎与桌面内嵌 `WebContentsView` 引擎，维护幂等 `requestId` 启动/取消状态表与一键式 `readOnce`） | **状态**：`ACTIVE`（被 9 处生产模块与 10 个测试引用）。
- **目录与职责放置审视**：作为浏览器采集子系统的门面路由器结构清晰，但硬编码了 `useNativeLiepin / useNativeBoss / useNative51Job` 三个具名平台布尔开关，新增原生平台需修改路由器签名与全链路分支。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-session-router.ts:47,186,216,222`：路由器顶层持有单一全局 `let starting` 互斥锁 (`if (starting || draining || stopping) throw unavailable()`)，哪怕两个请求分别命中互不干扰的后端（如桌面 `embedded` 平台 A 与外部引擎平台 B），只要前一个 `start` 尚在导航握手，后一个请求也会被无差别拒绝。
  - `jd-session-router.ts:299-305`：`readOnce` 内部靠匹配中文报错文案子串 `err.failure.message.includes("中转")` (`304`) 来决定是继续 `1500ms` 轮询等待还是立即向上抛错！文案一旦国际化或微调措辞，平台跳转中转页就会直接报错中断。
- **更优替代方案**：将后端注册表改为 `Map<JobPlatform, JobSessionBackend>` 插件路由表，将 `starting` 互斥锁下放到真正共享单槽位的引擎组内部；用显式错误码（如 `platform_transit`）替代 `.includes("中转")` 字符串猜测。

### `apps/web/server/jd-verification-network.ts`
- **基础画像**：`78 lines` | 被动式风控验证请求元数据记录器（仅记录 51JOB 滑块/验证码域名的请求序号、资源类型、HTTP 状态码与相对毫秒耗时，不触碰请求体与 Cookie） | **状态**：`ACTIVE`（被 5 处生产模块与 3 个测试引用）。
- **目录与职责放置审视**：隐私最小化设计优秀，但把 `platform === "51JOB"` 写死在通用记录器内部 (`29, 34, 37`)。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-verification-network.ts:29,34,37`：除 `"51JOB"` 以外的所有平台调用该记录器全部退化为空操作（no-op），BOSS直聘（极验 Geetest）、猎聘与智联的验证资源加载故障无法获得同等网络诊断信息。
- **更优替代方案**：改为表驱动传入目标平台的允许验证域名集合 `allowedVerificationHosts: ReadonlySet<string>`，低成本复用到所有站点的风控网络诊断。

---

## Batch 3 阶段总结：应用入口与 App Shell 壳层 (`main.tsx` / `App.tsx` / `vite-env.d.ts` / `src/app-shell/*`)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **垂直简历业务劫持了整个 OS 根生命周期 (`apps/web/src/App.tsx:264-1962`)**：作为整个 Web 前端的核心宿主，`App.tsx`（1,962 行）并非一个领域无关的 Desktop Agent OS 内核，而是一个重度绑定 `FactBase` 简历文档的超级上帝组件。`<DesktopShell>` 被包裹在 `App.tsx:1514` 内部，且在 `App.tsx:1440-1442` 处被 `!ready || !doc || !activeResume || !projected || !effectiveFactBase || !evidenceWorkspace` 硬性阻塞——即如果用户的简历底稿尚未完成投影或出现结构迁移异常，连桌面菜单栏、Dock、系统设置、Agent 工作台与终端沙箱都无法启动。
- **全局样式级联倒置与首屏同步阻塞 (`apps/web/src/main.tsx:13-26`, `App.tsx:23,32-38,60`)**：`main.tsx` 在入口处同步导入 14 个全局 CSS 文件，且基础设计令牌 `./design-system/tokens.css` (`main.tsx:24`) 与 `./design-system/primitives.css` (`main.tsx:25`) 竟然排在 `./index.css`、`./studio.css`、`./theme.css`、`./atelier.css`、`./themes/workspace-theme.css` 之后加载；随后 `App.tsx` 又静态导入 9 个全局 CSS（含 7,397 行的 `desktop.css` 与多个简历专属 CSS），导致无 `@layer` 约束下的跨文件选择器覆盖战。
- **多租户 / 工作区标识 (`workspaceKey`) 在同一组件树内分裂 (`App.tsx:1513,1517,1765,1804`)**：
  - `BetterMeAgentProvider` (`App.tsx:1513`) 使用 `doc.documentId ?? activeResume.id`；
  - `DeferredCareerTaskSurface` (`App.tsx:1517`)、`careerTaskConfig` (`App.tsx:1380`) 与 `CareerStudioWorkspace` (`App.tsx:1804`) 使用 `bgDoc.documentId ?? "default"`；
  - 而 `AgentWorkspace` (`App.tsx:1765`) 却传入了 `previewResume.id ?? "default"`（简历视图 ID 而非文档 ID）！当同一份文档下切换不同岗位定制简历视图时，`AgentWorkspace` 的会话存储键随之跳变，而其内部挂载的 `careerTaskConfig` 仍指向文档级 `workspaceKey`，造成状态错位。
- **KeepAlive 无限驻留与双实例挂载 (`App.tsx:1544-1836`, `KeepAliveSlot.tsx:66-70`)**：9 个重型工作区一旦访问过即通过 `KeepAliveSlot` (`hidden={!active}`) 永久保留在真实 DOM 中且无 LRU 淘汰上限；更严重的是 `GrowthJourneyWorkspace` 同时在 `App.tsx:1732`（顶层 `growth` 页）与 `App.tsx:1791`（`agent` 页下的 `growth` 子模式）各自独立挂载一份 `KeepAliveSlot` 实例，用户先后进入两处后 DOM 中将并存两个活动的成长工坊树并共享 `mockInterviewTrainingSeed`。
- **真实浏览器运行时缺陷与硬编码令牌泄漏**：
  - `workspace-preload.ts:183-193,204,228` 将 `window.requestIdleCallback` / `cancelIdleCallback` 解绑赋给局部变量 `ric` / `cic` 后直接调用 `ric(step, ...)`，在真实 Chromium/WebKit 浏览器中 15 秒空闲预热触发时必抛 `TypeError: Illegal invocation`（jsdom 单测因 mock 函数不校验 WebIDL `this` 绑定而漏检）。
  - `PerfMonitorOverlay.tsx:367-369` 在前端包内硬编码兜底鉴权头 `Authorization: "Bearer better-me-agent-token"` 并连同 `credentials: "include"` 发往 `/api/v1/agent/perf`。
  - `App.tsx:1529-1540` 存在 100% 不可达的死 JSX 分支（对 `WorkspacePage` 全部 8 个枚举值逐一取反后渲染 `<AgentTopBarStatus>`，导致 `App.tsx:96` 懒加载声明从不挂载）。

---

### Batch 3 逐文件台账（共 8 个文件，5,185 行）

### `apps/web/src/main.tsx`
- **基础画像**：`261 lines` | 应用冷启动入口、全局 CSS 级联挂载、公开落地页/ATS 诊断轻量路由、首屏错误恢复边界与权限门禁树 (`UiPreferencesProvider` → `PublicSurfaceRouter` → `IdentityGate` → `RecoverySpaceGate` → `ConfirmationProvider` → `App`) | **状态**：`ACTIVE`（由 `apps/web/index.html`、`apps/agent-host/src/career-studio/final-export-renderer.ts` 及 11 个前后端/桌面端测试引用）。
- **目录与职责放置审视**：位于 `src/main.tsx` 合理，但内部混入了自定义 URL 查询参数路由器 `PublicSurfaceRouter` (`70-116`)、新手引导早加载器 `EarlyFirstRunTour` (`132-144`) 与双阶段定时器引导壳 `App` (`146-224`——且与 `./App.tsx` 的导出组件同名遮蔽)，应拆入 `src/app-shell/BootRouter.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `main.tsx:13-26`：同步串行导入 14 个全局样式表，且基础令牌 `./design-system/tokens.css` (`24`) 和 `./design-system/primitives.css` (`25`) 置于业务样式 `./studio.css` (`14`)、`./theme.css` (`16`)、`./atelier.css` (`18`) 之后，破坏了“Token → Reset → Primitive → Shell → App”级联顺序，迫使下游大量使用高特异性选择器或 `!important`。
  - `main.tsx:122-130`：`shouldMountEarlyFirstRunGuide()` 硬编码假设默认工作区是 `"resume"` (`return !ws || ws === "resume"`)，将通用 Agent OS 启动流程绑定到简历单一业务。
  - `main.tsx:148-171`：当 `earlyTour === true` 时人为插入 `90ms` prefetch 延迟与 `170ms` mount 延迟（硬编码魔法数定时器），在快网/本地桌面端白白推迟主应用挂载 170ms。
  - `main.tsx:76-81`：监听全局无命名空间校验的 `CustomEvent("betterme:open-public-view")` 并直接 `history.pushState`，缺乏统一路由层抽象。
- **更优替代方案**：引入 CSS `@layer reset, tokens, primitives, shell, apps, overrides;` 在 `main.tsx` 首行统一声明层级；将公开页路由与 OS 内核引导解耦为独立轻量入口或标准 History Router，移除人为 `90ms/170ms` `setTimeout` 竞态延迟。

### `apps/web/src/vite-env.d.ts`
- **基础画像**：`137 lines` | TypeScript 环境声明文件，实际却承载了 Electron 桌面桥接 API (`DesktopBridgeApi`)、iOS ScreenCaptureKit / Android `scrcpy` 投屏控制协议类型与 `mammoth` 模块声明 | **状态**：`PARTIAL_DEAD`（`MirrorDeviceType`、`HostDeviceMirrorStatus` 等被 `services/iphone-mirror-client.ts:16`、`components/desktop/IPhoneMirrorWindow.tsx:64` 及测试显式导入；但导出接口 `DesktopBridgeApi` [`102`] 与 `MammothResult` [`131`] 无外部具名导入，仅靠 `declare global` / `declare module` 生效）。
- **目录与职责放置审视**：**严重错放**。`vite-env.d.ts` 应仅保留 `/// <reference types="vite/client" />`；在 `.d.ts` 顶层写 `export type` (`3-121`) 会将该文件变为外部模块，迫使业务代码写出 `from "../vite-env"` 这种反直觉导入路径，且与 `apps/desktop` preload 层的真实实现缺少跨包单一契约源。
- **逐行缺陷、安全、多租户与性能审计**：
  - `vite-env.d.ts:3-100`：将 iOS Continuity（硬编码 `iphoneMirroringBundleId: "com.apple.ScreenContinuity"` 于 `34` 行）与 Android `scrcpy` 协议直接塞进 Web 编译环境声明，跨端桌面端 `apps/desktop` 与 `apps/agent-host` 无法直接复用同一套 Zod/TS 契约。
  - `vite-env.d.ts:110`：`getAgentHostInfo?: () => Promise<{ endpoint: string; token: string; port: number }>` 将宿主管理特权 `token` 直接暴露给渲染进程全局 `window.desktopApi`，若任何工作区渲染富文本/第三方插件存在 XSS，可直接读取完整 `agent-host` bearer token。
  - `vite-env.d.ts:130-137`：在同一个已被 `export` 模块化的 `.d.ts` 文件末尾混写 `declare module "mammoth"`，易受 TS `isolatedModules` / `moduleResolution` 影响。
- **更优替代方案**：将 Electron Bridge 与设备投屏契约上移至 `@better-me/agent-contracts`（或新建 `packages/desktop-contracts`），在 `src/types/mammoth.d.ts` 独立存放第三方无类型包声明，`vite-env.d.ts` 缩减至 1 行。

### `apps/web/src/App.tsx`
- **基础画像**：`1962 lines` | Web 端总装协调器（同时承担简历文档状态机、撤销重做、快捷键、盘点/翻译/ATS/求职追踪弹窗编排、9 个工作区懒加载驻留以及 `<DesktopShell>` 宿主挂载） | **状态**：`ACTIVE`（由 `src/main.tsx:32` 动态导入，5 个集成测试直接引用）。
- **目录与职责放置审视**：**核心架构瓶颈**。作为 `src/App.tsx`，它把“Desktop OS 壳层宿主”与“Resume Studio 垂直应用控制器”焊死在同一个 1,962 行组件内，阻碍了将 BetterMe 演进为可独立安装/卸载业务 App 的通用 Desktop Agent OS。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/os-shell/OsRootHost.tsx`（承接原 `1511-1863` 的 Provider 栈、`<DesktopShell>`、微应用/工作区窗口注册表与懒加载生命周期，彻底剥离 `FactBase` 阻塞条件，目标 `~260` 行）；
  2. `src/apps/resume-studio/ResumeAppHost.tsx`（承接原 `267-290`、`405-677`、`733-952`、`1006-1054`、`1202-1268`、`1399-1469`、`1568-1664` 的简历持久化、底稿投影、盘点校验、恢复屏与 `<ResumeStudioPane>` 绑定，目标 `~420` 行）；
  3. `src/os-shell/useGlobalWorkspaceShortcuts.ts`（抽离原 `678-731`、`811-818` 的跨工作区键盘快捷键与模态框冲突守卫，目标 `~110` 行）；
  4. `src/os-shell/WorkspaceCrossNavigationBus.ts`（抽离原 `968-1005`、`1055-1201`、`1269-1323` 中 30+ 个跨工作区跳转回调如 `handleAnalyzeAtlasItem`、`handleSaveAgentOpportunity`、`openGrowthRequirement`，改用类型化 Intent 路由表代替顶层 prop drilling，目标 `~220` 行）；
  5. `src/os-shell/GlobalOverlaysController.tsx`（抽离原 `142-183`、`471-495`、`1470-1487`、`1864-1957` 中 15 个布尔弹窗开关与 70 个字段的 `overlayProps` 组装，改为按需订阅的轻量 Overlay Store，目标 `~240` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `App.tsx:1529-1540`：**100% 死代码分支**。条件 `page !== "home" && page !== "resume" && page !== "agent" && page !== "atlas" && page !== "autopilot" && page !== "opportunities" && page !== "growth" && page !== "resources"` 排除了 `WorkspacePage` 联合类型的全部 8 个合法取值，导致 `<header className="studio-header">...<AgentTopBarStatus .../></header>` 永远不可能渲染，`App.tsx:96` 处的 `AgentTopBarStatus` 懒加载定义在 `App.tsx` 内完全死置。
  - `App.tsx:1513,1517,1765,1804`：**工作区隔离键 (`workspaceKey`) 不一致缺陷**。`AgentWorkspace` (`1765`) 传入 `workspaceKey={previewResume.id ?? "default"}`（视图级 ID），而同组件接收的 `careerTaskConfig` (`1380`/`1772`)、`DeferredCareerTaskSurface` (`1517`) 与 `CareerStudioWorkspace` (`1804`) 均使用 `bgDoc.documentId ?? "default"`（文档级 ID），切换简历视图会导致 Agent 对话上下文与底层任务契约作用域脱节。
  - `App.tsx:1725-1735` 与 `App.tsx:1784-1794`：**双实例重复驻留 Bug**。`<GrowthJourneyWorkspace>` 在 `page === "growth"` 与 `page === "agent" && agentMode === "growth"` 两处各挂载一个独立的 `KeepAliveSlot`，两边同时驻留内存、重复拉取题库并竞争同一个 `mockInterviewTrainingSeed` 状态。
  - `App.tsx:142-152` 与 `App.tsx:1866-1951`：**伪冻结重渲染热点**。`FrozenGlobalOverlays` 的 `memo` 比较函数 `(prev, next) => !prev.activeNow && !next.activeNow` 仅在完全关闭时跳过渲染；一旦侧边栏打开（`sidebar?.open === true`，导致 `activeNow === true`），`App` 的每一次状态更新都会重新构造 70 个属性的 `overlayProps` 字面量 (`1868-1950`) 并穿透重渲染整个 `GlobalWorkspaceOverlays` 子树。
  - `App.tsx:242,289`：`const identityClone = <T,>(value: T): T => value` 传给 `useDocumentUndo` 作为快照克隆函数，完全依赖所有上游编辑路径 100% 结构不可变；一旦任何子编辑器出现原位属性修改，撤销栈历史帧将被静默污染。
  - `App.tsx:325-334`：`setFocused` 内部套用 `setTimeout(..., 0)` 包裹 `startTransition`，导致快速连按专注模式快捷键 (`725`) 时产生异步排队抖动。
  - `App.tsx:605-623` 与 `App.tsx:953-966`：`LLM_CONFIG_KEY = "better-me:llm-config"` 以单份扁平 JSON 存于 `privateStorage`，与新增的多账号模型路由中心（Multi-Account Hub）形成新旧两套并行模型配置源。
  - `App.tsx:780,788,803,1031-1035`：多处错误提示与锚点标签硬编码中文（未使用 `t(zh, en)`），在英文界面 (`locale === "en"`) 下直接泄漏中文文案。
- **更优替代方案**：采用“微内核 OS Shell + App Manifest 注册表 + 类型化 Intent 总线”架构：根组件直接挂载 `DesktopShell`，各业务域（Resume、Opportunities、Atlas、Growth、Autopilot）作为按需加载且带 LRU 休眠回收策略的独立 OS App 运行，弹窗状态移入各自 App 或独立 Zustand/ExternalStore。

### `apps/web/src/app-shell/KeepAliveSlot.tsx`
- **基础画像**：`94 lines` | 双帧工作区保活容器（利用 `useAfterPaintValue` 在第 1 帧立即切换 DOM `hidden` 属性，将子树重调和推迟到下一帧 `requestAnimationFrame` + `startTransition`） | **状态**：`PARTIAL_DEAD`（组件 `KeepAliveSlot` 与 `useAfterPaintValue` 被 `App.tsx`、`ResumeStudioPane.tsx`、`AgentWorkspace.tsx`、`DesktopSettings.tsx` 广泛使用；导出接口 `KeepAliveSlotProps` [`23`] 无外部引用）。
- **目录与职责放置审视**：位于 `src/app-shell/` 合理，属于通用壳层性能原语。
- **逐行缺陷、安全、多租户与性能审计**：
  - `KeepAliveSlot.tsx:79-94`：外层 `KeepAliveSlot` 的 `memo` 比较函数检查了 `id`、`role`、`className` (`87-89`)，但**漏检了 `prev.style === next.style`**；若调用方在非活动态更新 `style`（如窗口尺寸/布局槽位变化），更新会被静默吞掉。
  - `KeepAliveSlot.tsx:66`：仅使用 HTML `hidden={!active}` 隐藏非活动工作区，未配合 CSS `content-visibility: auto` 或最大驻留数淘汰机制；当用户在 8 个重型工作区间巡览后，数万个隐藏 DOM 节点（含复杂表单、SVG 与列表）持续占用主线程样式重算与堆内存。
  - `KeepAliveSlot.tsx:48-52`：当 `visible` 为 `false` 但 `prev.childActive && next.childActive` 仍为 `true`（切走工作区的第 1 帧）时跳过渲染，第 2 帧 `next.childActive` 变为 `false` 时触发一次完整重渲染以通知子组件 `active=false`；逻辑微妙但缺少对 `children` 引用变化在活动态之外的防护说明。
- **更优替代方案**：在 `KeepAliveSlot` 非活动态增加 `inert` 属性（防止隐藏子树内残留焦点或快捷键捕获）与 `style={{ contentVisibility: active ? "visible" : "hidden" }}`，并在上层窗口管理器中引入 `maxKeepAlive={3}` 的 LRU 卸载策略（保留轻量滚动/草稿快照而非整棵 DOM 树）。

### `apps/web/src/app-shell/PerfMonitorOverlay.tsx`
- **基础画像**：`1245 lines` | 悬浮式前后端全栈实时性能监测 HUD 与卡顿自动降级（Lite Mode）控制面板 | **状态**：`ACTIVE`（由 `src/App.tsx:92,1954` 懒加载挂载，由 `tests/perf-monitor-hud.test.tsx` 测试）。
- **目录与职责放置审视**：作为系统级调试/遥测工具放在 `app-shell/` 尚可，但更适合作为 Desktop OS 的独立系统小工具 `src/os-shell/devtools/PerfMonitorHud/`，且自动守护策略引擎不应寄生在 UI 浮层组件内。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/app-shell/perf-hud/useBackendPerfPoller.ts`（抽离原 `64-107`、`203-214`、`354-463` 的 `agent-host` / `job-service` 遥测轮询、连接解析与超时取消逻辑，目标 `~180` 行）；
  2. `src/app-shell/perf-hud/useDraggableHud.ts`（抽离原 `257-267`、`287-334` 的指针捕获拖拽与视口边界钳制，改为直接驱动 DOM ref `transform: translate3d(...)`，目标 `~90` 行）；
  3. `src/app-shell/perf-hud/PerfVitalsGrid.tsx`（抽离原 `109-194`、`481-499`、`883-1065` 的 Web Vitals、FPS/TBT/DOM/Heap 卡片与基线 Δ 计算展示，目标 `~280` 行）；
  4. `src/app-shell/perf-hud/PerfBackendWaterfallSection.tsx`（抽离原 `1067-1236` 的后端路由 P50/P95、SQLite 慢查询与前端 API `Server-Timing` 瀑布流表格，目标 `~220` 行）；
  5. `src/app-shell/perf-hud/PerfMonitorOverlay.tsx`（保留顶栏、紧凑胶囊态切换与调优建议编排壳层，目标 `~260` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `PerfMonitorOverlay.tsx:367-369`：**硬编码默认鉴权密钥泄漏**。当 `!connection?.agentToken && !connection?.sessionAuth` 时，客户端直接发送硬编码 `Authorization: "Bearer better-me-agent-token"` 且携带 `credentials: "include"` (`373`) 请求 `/api/v1/agent/perf`；开源发布后该静态默认 token 属于明显的安全反模式。
  - `PerfMonitorOverlay.tsx:336-352` 结合 `App.tsx:351,1952`：**Auto-Guard 守护逻辑挂载死锁**。`remediation.autoGuard` 的帧率/阻塞监测回调写在 `PerfMonitorOverlay` 的 `useEffect` 内，但 `App.tsx:1952` 只有在 `perfHudEverOpened === true`（用户手动打开过一次 HUD）后才会首次挂载 `PerfMonitorOverlay`！这意味着即便本地存储持久化开启了 `autoGuard`，只要用户在本次会话未手动呼出 HUD，这里的自动降级守护根本不会运行。
  - `PerfMonitorOverlay.tsx:311-321` 与 `511-513`：**性能监控面板自身的拖拽重渲染风暴**。拖拽标题栏时，每次 `pointermove`（高刷触控板 120Hz+）都直接调用 `setHudOffset({ x, y })`，触发整个 1,245 行 HUD（含路由排序 `503`、建议推导 `515` 及多张表格）全量 React 重渲染，且通过 `left` / `top` 触发布局计算而非 `transform: translate3d`。
  - `PerfMonitorOverlay.tsx:465-475`：全局 `window.addEventListener("keydown", ...)` 捕获 `Escape` 并 `event.stopPropagation()`，但未指定 `{ capture: true }` 或检查当前焦点是否在顶层确认框/下拉框中，会与其他非捕获 `keydown` 监听器产生注册顺序依赖。
  - `PerfMonitorOverlay.tsx:565-582`：导出快照 JSON 直接将 `snap.api.recent`（含完整请求 `url` `1215`）及后端 SQLite 慢查询标签原样落盘，未脱敏 URL 查询串中的一次性令牌或私有路径信息。
- **更优替代方案**：将 Auto-Guard 守护循环下沉到无 UI 的 `lib/perf-remediation.ts` 启动时常驻轻量监听器；移除前端硬编码默认 Bearer Token，统一走 `runtime-connection` 会话鉴权；拖拽改为 `hudRef.current.style.transform = ...` 并在 `pointerup` 时落盘一次坐标。

### `apps/web/src/app-shell/StudioBootShell.tsx`
- **基础画像**：`178 lines` | 冷启动与模块水合期间渲染的零外部 CSS 依赖内联骨架屏 | **状态**：`PARTIAL_DEAD`（`StudioBootShell` 被 `main.tsx:8,201,220` 与 `App.tsx:69,1441` 使用；导出接口 `StudioBootShellProps` [`4`] 无外部引用）。
- **目录与职责放置审视**：放在 `src/app-shell/` 合理，但内容完全写死为“简历工作室 / 我的简历 + 右侧简历纸张骨架”。
- **逐行缺陷、安全、多租户与性能审计**：
  - `StudioBootShell.tsx:142-164,171-173`：**产品定位硬编码耦合**。即使当前 URL 是 `?workspace=agent`、`?workspace=atlas` 或未来通用 Desktop Agent OS 的其他应用，冷启动骨架屏依然显示“简历工作室 / Resume Studio”、“我的简历”以及双栏简历纸张预览骨架 (`PAPER_SKELETON_STYLE`)，在切换到桌面壳层或地图工作区时造成视觉语义跳变。
  - `StudioBootShell.tsx:101-106`：`PROGRESS_BAR_STYLE` 写死 `width: "42%"` 静态条，无真实加载阶段反馈也无不确定态动效，长时间水合时易让用户误判为界面卡死。
  - `StudioBootShell.tsx:155,171`：注释声称独立内联样式防闪烁，但仍依赖 Tailwind 工具类 `grid grid-cols-1 md:grid-cols-2` 与 `hidden md:flex`（若 `index.css` 尚未完成解析会退化为纵向堆叠）。
- **更优替代方案**：重构为领域中立的 `OsDesktopBootShell`（匹配 `DesktopShell` 顶栏高度 `28px/32px`、壁纸底色与居中/窗口化启动脉冲），或根据 URL `?workspace=` 参数动态匹配目标工作区骨架。

### `apps/web/src/app-shell/perf-monitor.css`
- **基础画像**：`1078 lines` | `PerfMonitorOverlay` 专属样式表（含亮/暗色语义变量映射、紧凑胶囊态、指标网格、API 瀑布流表格及窄屏适配） | **状态**：`ACTIVE`（由 `PerfMonitorOverlay.tsx:62` 导入，并在 `vite.config.ts` / `static-perf-guard` 性能守卫白名单中引用）。
- **目录与职责放置审视**：与 `PerfMonitorOverlay.tsx` 同目录就近放置合理，且全部选择器严格使用 `.bm-perf-*` 命名空间前缀、零 `!important`，是仓内 CSS 隔离纪律较好的文件之一，但体量偏大（1,078 行）。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/app-shell/perf-hud/perf-hud-tokens.css`（抽离原 `8-190` 的亮/暗模式 `--perf-*` 变量矩阵、容器定位与 Lite 模式去毛玻璃规则，目标 `~190` 行）；
  2. `src/app-shell/perf-hud/perf-hud-controls.css`（抽离原 `192-679` 的可拖拽顶栏、预算门禁条與自动降级建议卡片样式，目标 `~420` 行）；
  3. `src/app-shell/perf-hud/perf-hud-tables.css`（抽离原 `680-1078` 的 Vitals 四宫格、后端遥测 KV、API 瀑布流表格与移动端媒体查询，目标 `~380` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `perf-monitor.css:67`：`z-index: 9850` 为孤立魔法数，未接入设计系统统一层级令牌（如 `--z-hud` / `--z-modal`），与桌面壳层通知、右键菜单或全屏模态框存在潜在层级碰撞风险。
  - `perf-monitor.css:75-76`：默认开启 `backdrop-filter: blur(20px) saturate(155%)`；当用户打开性能面板排查掉帧问题且尚未切换到 Lite 模式时，500px 宽的半透明实时模糊浮层本身就会在每帧滚动/动画上叠加一层额外 GPU 离屏合成开销。
  - `perf-monitor.css:68-69`：桌面端使用 `100vw` / `100vh` 而窄屏 (`1053`) 才改用 `100dvh`，在部分带底部栏的平板浏览器上可能产生高度计算偏差。
- **更优替代方案**：将 `--perf-good-*` / `--perf-warn-*` / `--perf-bad-*` 合并复用 `design-system/tokens.css` 的全局状态语义色令牌（可削减约 120 行重复亮暗色定义），并将性能面板默认背景改为高不透明度纯色面板（免去调试工具自身的 GPU 模糊税）。

### `apps/web/src/app-shell/workspace-preload.ts`
- **基础画像**：`230 lines` | 工作区与桌面微应用懒加载 Chunk 记忆化加载器及空闲期渐进预热调度器 | **状态**：`PARTIAL_DEAD`（核心预热函数被 `App.tsx`、`DesktopShell.tsx`、`DesktopDock.tsx` 等 9 个生产文件调用；但导出类型 `PreloadableDesktopTarget` [`3`] 与导出加载器 `loadAtlasMapViewport` [`34`] 无任何外部模块直接导入）。
- **目录与职责放置审视**：位于 `src/app-shell/` 合理，但其硬编码枚举了全部业务工作区组件路径 (`24-64`)，新增任何桌面 App 都必须修改此中心文件。
- **逐行缺陷、安全、多租户与性能审计**：
  - `workspace-preload.ts:183-193,204,228`：**真实浏览器必现 `TypeError: Illegal invocation` 运行时 Bug**！第 `183-193` 行将 `window.requestIdleCallback` 与 `window.cancelIdleCallback` 提取为未绑定局部变量 `ric` 和 `cic`，第 `204` 行直接执行 `idleId = ric(step, { timeout: 1_800 })`，第 `228` 行直接执行 `cic(idleId)`。在所有遵循 WebIDL 规范的现代浏览器（Chrome / Edge / Safari / Electron）中，`requestIdleCallback` 要求调用接收者 `this` 必须为 `Window` 实例，解绑调用会在开机 15 秒后直接抛出未捕获的 `TypeError: Failed to execute 'requestIdleCallback' on 'Window': Illegal invocation`，不仅污染全局错误日志，还导致整个后台空闲预热队列在第 1 步彻底中断！
  - `workspace-preload.ts:198`：`if (typeof document !== "undefined" && document.visibilityState === "hidden") return;` —— 若 15 秒定时器触发时标签页恰好切在后台，函数直接 `return` 而未注册 `visibilitychange` 恢复或重新 `scheduleNextStep`，导致用户切回前台后剩余工作区永远不再预热。
  - `workspace-preload.ts:137-147`：`ensureUserActivityTracking()` 向 `window` 永久挂载 4 个捕获阶段监听器（含高频 `wheel`），模块热更新（HMR）或测试多次加载时无清理句柄。
- **更优替代方案**：立即将 `ric(...)` / `cic(...)` 改为 `window.requestIdleCallback(step, { timeout: 1_800 })` 与 `window.cancelIdleCallback(idleId)`；在 `visibilityState === "hidden"` 时挂起至单次 `visibilitychange` 事件恢复后再继续预热；长期将硬编码 `switch (page)` 演进为从桌面 App Manifest 注册表自动读取 `preload()` 钩子。

---

## Batch 4 阶段总结：设计系统原语、全局主题令牌与根级样式级联层 (`src/{index,studio,theme,atelier}.css` / `src/design-system/*` / `src/styles/global-mobile.css`)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **四代视觉系统历史沉积层层叠压，引发跨文件特异性军备竞赛（共 5,517 行根级全局 CSS，零 `@layer` 隔离）**：
  逐行审阅 `main.tsx:13-26` 同步串行挂载的这批全局样式文件，可以清晰看到项目在演进中从未清理旧层、而是不断追加更高权重选择器的**四代沉积地层**：
  1. **第一代 · 鼠尾草绿编辑台 (`src/studio.css`, 197 行, 20 处 `!important`)**：硬编码 `#214f40` / `#f7f9f3` 橄榄绿配色与 `Georgia, serif` 衬线标题，并包含已被桌面 Dock 与顶部菜单栏取代的左侧 `.studio-rail` (`3-12`) 与 `.studio-header` (`22-36`) 样式。
  2. **第二代 · 冰晶蓝基础主题 + Tailwind 逆向补丁 (`src/theme.css`, 784 行, 2 处 `!important`)**：在 `:root` (`3-40`) 定义 `--ui-*` 变量，随后用 `html[data-theme="dark"] :is(.bg-white,[class~="bg-white/70"],...):not(:where(.a4-sheet,...))` (`215-250`) 暴力拦截改写数十个 Tailwind 原子类，并将本属业务弹窗/工作区的 `.ai-config-modal` (`256-646`, 391 行!) 与 `.opportunity-workspace` (`649-714`) 整块塞进全局主题表。
  3. **第三代 · Atelier 局部令牌重定义 (`src/atelier.css`, 548 行)**：以更高特异性 `html .studio-app` (`4-43`) 和 `html[data-theme="dark"] .studio-app` (`45-78`) 把与 `theme.css` 完全同名的 30 个 `--ui-*` 变量重新声明一遍（直接遮蔽 `:root` 级主题注入！），并用长达 8 层的脆弱结构选择器（如 `html .studio-app .fact-editor article > div:first-child > button > div > div > span:first-child` 于 `297` 行）逐条推翻 `studio.css`。
  4. **第四代 · MacDock 3.4 / iOS 26 液态玻璃与“小红书 23 关键词卡片工艺” (`design-system/tokens.css` 315 行 + `primitives.css` 2,998 行, 29 处 `!important`)**：名义上是独立纯粹的 `design-system`，实际上 `primitives.css` 花费了近千行（`848-1014` 行与 `2080-2376` 行）写出 `html .os-desktop[data-studio="true"] ...` 与 `html[data-theme] :is(.career-coach, .career-studio, .training-kit, .opportunity-workspace)` 去跨模块二次覆盖前三代业务样式！
- **`global-mobile.css` 沦为 `!important` 核武器试验场 (`src/styles/global-mobile.css`, 569 行, 高达 225 处 `!important`)**：
  由于上游 `desktop.css` 与 `primitives.css` 没有使用 CSS `@layer` 且大量使用高特异性复合选择器，`global-mobile.css` 在第 `126-129` 行注释中被迫承认：为了在移动端覆盖 `desktop.css` 的 `.os-dock-system[data-position="bottom"] .os-dock` (`(0,3,0)` + `!important`)，不得不堆出 `html body .os-desktop .os-dock-system .os-dock` (`(0,3,2)` + 全属性 `!important`)，导致全文件 569 行内出现 **225 个 `!important`**（平均每 2.5 行一个 `!important`），任何下游组件在移动端几乎无法再通过正常类名调整布局。
- **Design System 组件层的领域泄漏、交互/无障碍缺陷与桶文件掩盖的死组件**：
  - **桶文件掩盖的零生产引用组件 (`HoldButton.tsx`)**：`design-system/index.ts:5` 导出了 `HoldButton`（连同 `primitives.css:1290-1317` 样式），但全仓 `rg -w HoldButton` 证明其在生产代码中 **0 次使用**，仅存在于 `tests/design-system.test.tsx:27,210`。
  - **CJK 输入法 (`IME`) 回车误触提交 Bug (`CommandPalette.tsx:161-164`)**：全局 `⌘K` 命令面板在 `<input onKeyDown>` 处理 `Enter` 时未检查 `event.nativeEvent.isComposing || event.keyCode === 229`，中文用户在拼音候选词状态下按回车上屏英文/拼音时会直接误执行第一条命令并关闭面板！
  - **契约声明了但样式表漏实现的半成品变体 (`SplitButton.tsx:37` vs `primitives.css:457-519`)**：`SplitButton` 类型签名公开支持 `variant?: "primary" | "tinted" | "secondary"`，但 `primitives.css` 只实现了 `primary` 与 `secondary` 两个分支，传入 `variant="tinted"` 时按钮退化为无背景无边框的裸原生按钮。
  - **非 Portal 弹层裁切隐患 (`SelectMenu.tsx:185`, `SplitButton.tsx:136`)**：下拉菜单直接渲染在 `position: relative` 父节点内而未使用 `createPortal` 或原生 Popover API，置于 `overflow: hidden/auto` 卡片或分栏容器底部时会被父级容器硬裁切。
  - **拖拽排序卸载泄漏 (`useSortableList.ts:83-103,149-153`)**：拖拽中途若宿主组件卸载，绑定在 `window` 上的 4 个事件监听器及写入 `document.body.style` 的 `userSelect = "none"` / `cursor = "grabbing"` 缺少组件卸载清理钩子，会导致整页永久无法选中文本且鼠标指针卡死在抓取手型。

---

### Batch 4 逐文件台账（共 19 个文件，6,770 行）

### `apps/web/src/atelier.css`
- **基础画像**：`548 lines` | 第三代工作台壳层与简历事实编辑器视觉覆盖表（`0` 处 `!important`，但全文件每一条规则均以 `html .studio-app` 起步拔高特异性） | **状态**：`ACTIVE`（由 `src/main.tsx:18` 同步导入，12 个样式架构单测扫描断言）。
- **目录与职责放置审视**：放在 `src/atelier.css` 作为根级全局样式与 `studio.css`、`theme.css`、`themes/workspace-theme.css` 重叠严重；其内部 80% 选择器紧耦合 Resume Studio 内部 DOM 层级，不应在所有 Agent OS 应用启动时无条件全局加载。
- **逐行缺陷、安全、多租户与性能审计**：
  - `atelier.css:4-43` 与 `45-78`：在 `html .studio-app` 作用域上完整重定义了 `theme.css:13-39,58-85` 已在 `:root` / `html[data-theme="dark"]` 声明的 30 个 `--ui-*` 变量；由于 `.studio-app` 位于 `:root` 后代节点，任何只挂载在 `:root` 上的主题切换器如果不额外覆写 `html .studio-app`，其 `--ui-*` 变量都会被 `atelier.css` 静默截胡。
  - `atelier.css:272-301,513-527`：**极度脆弱的匿名 DOM 结构链选择器**！例如 `html .studio-app .fact-editor article > div:first-child > button > div > div > span:first-child` (`297`) 与 `.fact-editor .fact-editor-scroller > div > div:first-child > p + div > select` (`518`)——只要 `FactEditor.tsx` 调整一层包装 `<div>` 布局，整片排版立即静默崩坏。
  - `atelier.css:319-328`：局部重复劫持 `.text-slate-*`、`.bg-white`、`[class~="bg-white/70"]` 等 Tailwind 工具类，使组件源码类名与实际渲染颜色脱钩。
- **更优替代方案**：废除在 `.studio-app` 上重定义 `--ui-*` 的双轨制，统一由 `:root` `@layer tokens` 驱动；将 `FactEditor` 结构链选择器改写为组件局部语义类名并随 Resume Studio 懒加载导入。

### `apps/web/src/index.css`
- **基础画像**：`106 lines` | Tailwind v4 入口（`@import "tailwindcss"`）、`@theme` 基础色板字体声明、全局滚动条、简历预览画布与 A4 打印展开重置（`20` 处 `!important`，均位于 `@media print` 内） | **状态**：`ACTIVE`（由 `src/main.tsx:13` 首行导入，另被导出渲染器及 49 个测试引用）。
- **目录与职责放置审视**：作为根 CSS 入口位置合理，但未声明全局 `@layer` 顺序，且混入了 Resume 专属的 `.resume-preview-*` (`54-56`) 与 A4 打印解封规则 (`60-105`)。
- **逐行缺陷、安全、多租户与性能审计**：
  - `index.css:1-21`：首行 `@import "tailwindcss"` 未配合自定义级联层声明（如 `@layer reset, tokens, primitives, shell, apps, utilities, overrides;`），且第 `4-21` 行定义的 `--color-*` 令牌与后续 `theme.css` 的 `--ui-*`、`tokens.css` 的 `--bm-*` 形成**三套并行命名体系**（`--color-accent` vs `--ui-action` vs `--bm-cyan`）。
  - `index.css:38-51`：全局无作用域 `::-webkit-scrollbar-thumb { background: #cbd5e1 }` 硬编码浅色滑块，依赖后续 `theme.css:104` 再去暗色覆盖。
  - `index.css:83-104`：`@media print` 中 `#root > div` (`83`) 选择器过于宽泛，若用户在非简历工作区（如分析报告或看板页）触发浏览器打印，根容器也会被强制清零边距与边框并锁定 A4 纵向 (`61-63`)。
- **更优替代方案**：收敛 `--color-*` / `--ui-*` / `--bm-*` 为单一语义令牌层；将简历画布与 `@media print` A4 规则迁入 `resume-paper.css` 并限定在 `body:has(.resume-preview)` 下生效。

### `apps/web/src/studio.css`
- **基础画像**：`197 lines` | 第一代遗留工作台骨架、分栏拖拽条、高亮取色器、错误恢复屏与打印隐藏样式（`20` 处 `!important`） | **状态**：`ACTIVE`（由 `src/main.tsx:14` 同步导入，17 个测试引用；但内部大量规则已被 `atelier.css`、`primitives.css` 与 `desktop.css` 覆盖）。
- **目录与职责放置审视**：属于早期单页简历编辑器时代的遗产文件，与当前 Desktop OS Shell 架构脱节，且混杂了 `TextFormattingField` 专属的 `.highlight-color-*` (`123-159`) 样式。
- **逐行缺陷、安全、多租户与性能审计**：
  - `studio.css:3-12,22-36`：保留了旧版橄榄绿/冰晶混杂色值（如 `33` 行 `.studio-button.primary { background:#214f40 }`、`24` 行 `color:#243d32; font-family:Georgia,serif`），虽然运行时在屏幕端被后加载的 `atelier.css:236` 与 `primitives.css:2202` 覆盖了三次，但依然白白增加首屏 CSS 体积与样式重算成本；更严重的是 `.studio-rail` (`3-12`) 与 `App.tsx:1529-1540` 死分支对应的 `.studio-header` 在当前桌面壳层中已成僵尸/半废弃节点。
  - `studio.css:180`：`@media(prefers-reduced-motion:reduce)` 下写了高危通配符 `.studio-app *, .studio-app *::before, .studio-app *::after { animation-duration:0.01ms!important; animation-iteration-count:1!important; }`，用 `*` + `!important` 无差别击穿整个工作区子树，直接废掉了 `primitives.css:2881-2935` 精心设计的“保留 150ms 透明度渐变理解度（Comprehension-Preserving Reduced-Motion）”策略！
- **更优替代方案**：将仍在使用的分栏拖拽条 `.studio-splitter`、`.highlight-color-picker` 与 `.recovery-card` 分别迁入对应组件 CSS，彻底退役并删除根级 `studio.css`。

### `apps/web/src/theme.css`
- **基础画像**：`784 lines` | 全局暗黑模式适配器、Tailwind 浅色工具类暗黑逆向重映射表，以及硬塞入内的 `AiConfigModal`（391 行）和 `OpportunityWorkspace`（66 行）专属样式表（`2` 处 `!important`） | **状态**：`ACTIVE`（由 `src/main.tsx:16` 及导出器等 7 处生产代码与 34 个测试引用）。
- **目录与职责放置审视**：**严重错放与职责膨胀**。784 行中只有前 254 行与全局主题相关，第 `255-646` 行（占全文件 **50%**！）全是 `AiConfigModal.tsx` 弹窗私有样式，第 `648-714` 行全是 `OpportunityWorkspace` 业务页样式——导致用户哪怕只打开落地页或轻量窗口，首屏也必须解析编译弹窗与求职看板的全部 CSS。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/design-system/polarity-bridge.css`（保留原 `1-254`、`729-784` 行的 `:root` / `html[data-theme="dark"]` 核心 `--ui-*` 极性变量、纸张隔离守卫与 `data-ui-locale="en"` 排版微调，目标 `~260` 行）；
  2. `src/components/ai-config-modal.css`（拆出原 `255-647`、`715-728` 行的 `.ai-config-modal` 全套样式，由懒加载的 `AiConfigModal.tsx` 按需动态导入，目标 `~405` 行）；
  3. `src/components/opportunities-theme.css`（将原 `177-194`、`648-714` 行的 `.opportunity-workspace` 主题适配并入 `src/components/opportunities.css`，随工作区懒加载，目标 `~85` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `theme.css:215-250`：**反模式：用复杂 `:is(...)` + `:not(:where(.a4-sheet *, ...))` 篡改 Tailwind 原子类语义**！例如 `html[data-theme="dark"] :is(.bg-white, [class~="bg-white/70"], ..., [class~="bg-[#fbfaf7]"]):not(:where(.a4-sheet, .a4-sheet *, .resume-document, .resume-document *, .template-mini, .template-mini *))`——1) 浏览器在每个匹配元素上都要向上回溯整棵祖先链计算 `:not(:where(.a4-sheet *))`；2) 开发者在 JSX 写 `bg-emerald-600` 实际在暗色下变成蓝色的 `var(--ui-action)` (`223` 行)，视觉语义完全错乱；3) 未列入白名单的新增 Tailwind 透明度变体（如 `bg-white/85`）在暗色模式下立即出现刺眼白底黑字/白底白字 Bug！
  - `theme.css:107`：`html[data-theme="dark"] :is(dialog,[role="dialog"]):not(.first-run-guide):not(.os-control-center):not(.bm-cmd-dialog):not(.os-window-opacity-popover):not(.star-hud):not(.bm-model-picker-popover)` 维护了一长串手写排除黑名单——每新增一个毛玻璃浮层 `role="dialog"` 若忘记来 `theme.css:107` 登记 `:not(...)`，其液态玻璃背景就会被强行刷成纯色 `var(--ui-surface)`！
  - `theme.css:257,659`：使用 `.ai-config-modal.ai-config-modal` 与 `.opportunity-workspace.opportunity-workspace` 类名自我重复黑魔法人为抬高选择器权重 `(0,2,0)`。
- **更优替代方案**：组件内部直接使用语义令牌（`bg-[var(--ui-surface)]` / `bm-*` 原语类）替代硬写浅色 Tailwind 类再全局逆向打补丁；`dialog` 表面样式改为显式 opt-in 类（如 `.bm-modal-surface`）而非全局 `[role="dialog"]` 搭配不断膨胀的 `:not(...)` 豁免名单。

### `apps/web/src/design-system/index.ts`
- **基础画像**：`11 lines` | Design System 统一 Barrel 导出入口（聚合 10 个基础组件与 `useSortableList` Hook） | **状态**：`PARTIAL_DEAD`（入口文件本身被 26 处生产模块与 1 个测试导入；但其导出的组件 `HoldButton` [`5`] 及 **14 个 Props/辅助类型**如 `ButtonProps`、`EmptyStateProps`、`FilterBarProps`、`PageHeaderProps`、`SelectMenuOption` 等在 `design-system` 外部无任何生产模块具名导入）。
- **目录与职责放置审视**：位置规范，但作为唯一入口掩盖了内部未使用组件（如 `HoldButton`）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `design-system/index.ts:5,11`：无外部生产消费者的 `HoldButton` 与纯辅助函数 `reorderList` 挂在公共桶入口上（虽然 Vite ES module tree-shaking 可在构建产物中摇掉 JS，但对应的 `primitives.css:1290-1317` 样式无法被 CSS tree-shake）。
- **更优替代方案**：评估在破坏性删除确认点（如清空会话、删除简历视图）实际落地 `HoldButton` 或将其移出默认公共包并拆分按组件共置的 `.module.css` / 分片 CSS。

### `apps/web/src/design-system/tokens.css`
- **基础画像**：`315 lines` | 第四代双极性光学与几何设计令牌表（字号阶梯、同心圆角、三档控件高度、弹簧曲线、液态玻璃模糊档位、卡片光影与语义 Z-Index 标尺，`0` 处 `!important`） | **状态**：`ACTIVE`（由 `src/main.tsx:24` 及 12 个工作区/测试样式导入）。
- **目录与职责放置审视**：放在 `src/design-system/tokens.css` 非常契合开源 Design System 规范，也是当前全仓结构最清晰的一份样式表；问题在于它在 `main.tsx:24` 中的加载顺位过晚，且与旧 `--ui-*` / `--color-*` 并存。
- **逐行缺陷、安全、多租户与性能审计**：
  - `tokens.css:11-26`：同一份 `:root` 内同时定义了两套高度重叠的字号令牌：`--bm-text-page / --bm-text-section / --bm-text-body / --bm-text-control / --bm-text-caption` (`13-18`) 与紧随其后的 `--bm-type-hero / --bm-type-page / --bm-type-pane / --bm-type-section / --bm-type-body / --bm-type-control / --bm-type-caption` (`20-26`)，且数值存在 `0.5px~1px` 微妙差异（例如 `--bm-text-body: 14px` vs `--bm-type-body: 13.5px`），导致下游组件混用两套字阶。
  - `tokens.css:35-47` vs `154-160`：圆角令牌多达 15 个（`--bm-radius-xs/sm/md/lg/shell/bento/island/window/panel/card/control/nav-pill/pill` 外加 `--bm-card-r-feature: 28px`、`--bm-card-r-outer: 24px`），名义上注释写“6 Canonical Radii”，实则别名泛滥且 `--bm-radius-bento: 22px` (`40`) 与 `--bm-card-r-outer: 24px` (`155`) 数值冲突。
  - `tokens.css:189`：`--bm-grain-svg` 内联 SVG `feTurbulence` 噪点滤镜（`numOctaves='3'`），在大面积卡片平铺叠加 `mix-blend-mode: overlay` (`primitives.css:2499`) 时会触发高开销 CPU/GPU 光栅化合成。
  - `tokens.css:192-200`：定义了规范的 `--z-chrome (40) .. --z-toast (130)` 标尺，但 `primitives.css:391,541` (`z-index: 60`) 以及桌面层大量硬编码 `z-index: 9999` 并未严格遵守该标尺。
- **更优替代方案**：将 `tokens.css` 提至 `main.tsx` 第一个导入位置并放入 `@layer tokens`；合并 `--bm-text-*` 与 `--bm-type-*` 为唯一字阶，统一圆角别名指向 6 个基础几何常量；将实时 `feTurbulence` 替换为静态预烘焙的极小噪点 PNG/WebP data URI 以消除 SVG 滤镜重绘开销。

### `apps/web/src/design-system/primitives.css`
- **基础画像**：`2998 lines` | 第四代触觉原语组件样式、跨工作区全局归一化补丁与 23 关键词卡片视觉特效大合集（含 `29` 处 `!important`） | **状态**：`PARTIAL_DEAD`（由 `src/main.tsx:25` 及 11 处模块导入；但内部 `.bm-hold-btn` [`1291-1317`] 生产零使用，且多组实验性重度特效类耦合在核心基础包中）。
- **目录与职责放置审视**：**2,998 行单体巨无霸样式文件，严重违背 Design System 原子化与领域无感知原则**！一个本该纯粹描述 `.bm-btn`、`.bm-select`、`.bm-page-header` 的基础原语层，竟然直接点名侵入 `.os-desktop[data-studio="true"]`、`.fact-editor`、`.preview-export-split`、`.resource-workspace`、`.career-coach`、`.career-studio`、`.training-kit`、`.opportunity-workspace` 等全部垂直业务类名！
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/design-system/styles/controls.css`（抽离原 `1-763`、`1290-1318` 行的 `Button`、`SegmentedControl`、`SelectMenu`、`SplitButton`、`StatusPill`、`HoldButton` 原语样式，目标 `~580` 行）；
  2. `src/design-system/styles/command-palette.css`（抽离原 `1319-1733` 行的 `CommandPalette` 暗黑/亮色双极性样式，随 `CommandPalette.tsx` 共置导入，目标 `~415` 行）；
  3. `src/design-system/styles/shell-skeletons.css`（抽离原 `764-847`、`1015-1289`、`1799-2079` 行的 `PageHeader`、`FilterBar`、`EmptyState`、`Sortable`、快捷键键帽与通知条，目标 `~540` 行）；
  4. `src/design-system/styles/card-craft-effects.css`（抽离原 `2378-2998` 行的 Bento、Spotlight、Border Beam、Holo Card、Brushed Metal 与 Reduced-Motion 收口层，目标 `~520` 行）；
  5. **彻底剥离业务耦合段**：将原 `848-1014` 行与 `1734-1797` 行迁回 `src/components/resume-studio.css`，将原 `2080-2377` 行的跨工作区遗产兼容规则分别迁回对应工作区样式文件或通过 JSX 替换为 `<Button>` 原语后直接删除！
- **逐行缺陷、安全、多租户与性能审计**：
  - `primitives.css:457-519`：**漏实现 `SplitButton` 的 `tinted` 变体 Bug**！`SplitButton.tsx:37` 允许传入 `variant="tinted"`，`.bm-btn` (`96-106`) 也有 `[data-variant="tinted"]`，唯独 `.bm-split` 在 `457-519` 行只写了 `[data-variant="primary"]` 和 `[data-variant="secondary"]`，导致 `SplitButton` 使用 `tinted` 时文字与背景完全无样式！
  - `primitives.css:2-6,2610-2640`：**GPU/Paint 持续重绘性能炸弹 (`.bm-border-beam`)**！`@keyframes bm-border-beam-spin` 以 `4s linear infinite` 无限循环驱动自定义 `@property --bm-beam-angle` 在 `conic-gradient(from var(--bm-beam-angle), ...)` 中旋转；因为渐变角度动画属于非合成器属性（Paint-level animation），只要屏幕上有任何一个挂载了 `.bm-border-beam` 的卡片且未开启 `prefers-reduced-motion`，浏览器就会以 **60fps/120fps 每秒连续重绘整张卡片纹理**，而且第 `2795-2817` 行的 `[data-perf-lite="true"]` 降级规则竟然**漏掉了关闭 `.bm-border-beam::after` 动画与 `.bm-card-grain::before` `feTurbulence` 滤镜**！
  - `primitives.css:391,541`：`.bm-select-popover` 与 `.bm-split-menu` 硬编码 `z-index: 60`，既未使用 `tokens.css:195` 的 `var(--z-popover, 70)`，还低于顶栏/伴侣浮层，在靠近模态框或粘性头部（如移动端 `workspace-view-tabs` `z-index: 40` 或桌面工具栏）时易发生叠放冲突。
  - `primitives.css:848-1014,1734-1790,2080-2376`：超过 600 行高权重跨模块入侵代码（如 `html .os-desktop[data-studio="true"] .fact-editor ...`），将基础组件库锁死在特定宿主 DOM 结构上，外部独立复用 Design System 时这些规则全部成为死体积。
- **更优替代方案**：按上述 5 模块方案拆分并纳入 `@layer primitives`；补齐 `.bm-split[data-variant="tinted"]` 样式；将 `.bm-border-beam` 改为旋转伪元素 `transform: rotate(360deg)`（纯 GPU Compositor 动画，零 Paint 开销）并在 `[data-perf-lite="true"]` 中统一关闭重度光效与噪点层。

### `apps/web/src/design-system/components/Button.tsx`
- **基础画像**：`28 lines` | 支持 6 种语义变体与 4 档尺寸的基础 `<Button>` 原语组件（支持 `forwardRef`） | **状态**：`ACTIVE`（全仓 30 个前端组件与测试广泛使用，但其导出的 `ButtonProps`、`ButtonSize`、`ButtonVariant` 仅在 `design-system` 内部互引）。
- **目录与职责放置审视**：轻量干净，归属合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `Button.tsx:14-26`：当 `iconOnly={true}` 时未在类型层或开发期校验调用方是否提供了可访问名称（`aria-label` 或 `aria-labelledby`），易产生无读屏标签的纯图标按钮；此外缺少原生 `loading` / `busy` 属性封装（多处业务代码各自手写 `disabled={busy}` + 旋转图标）。
- **更优替代方案**：补充 `busy?: boolean`（自动挂载 `aria-busy` 与防重入点击）并在 `iconOnly` 分支约束必填 `aria-label`。

### `apps/web/src/design-system/components/CommandPalette.tsx`
- **基础画像**：`251 lines` | 全局 `⌘K` 液态玻璃命令面板与 8 宫格工作台启动台（Launchpad）组件 | **状态**：`ACTIVE`（由 `DesktopShell.tsx`、`GlobalWorkspaceOverlays.tsx` 及 `design-system.test.tsx` 使用）。
- **目录与职责放置审视**：位于 `design-system/components/`，但内部写死了 `"nav-"` ID 前缀筛选 (`49` 行) 与中英文双语文案 (`178-179,187` 行)。
- **逐行缺陷、安全、多租户与性能审计**：
  - `CommandPalette.tsx:153-165`：**P1 中文/日文输入法 (`IME`) 组词按回车误触发命令 Bug**！在 `<input onKeyDown>` 中，第 `161` 行 `else if (event.key === "Enter" && activeItem)` **未判断 `event.nativeEvent.isComposing || event.keyCode === 229`**！当中文用户输入拼音（如敲 `jianli` 尚未选词，想按 `Enter` 输入英文原文）时，回车键会直接触发 `run(activeItem)` 跳转页面并关闭命令面板！
  - `CommandPalette.tsx:113,178-179,187`：**脆弱的正则猜测语言反模式**。组件不接收 `locale` prop，而是用 `const isCjk = /[\u4e00-\u9fa5]/.test("${placeholder}${ariaLabel}")` 通过占位符里有没有汉字来倒推界面语言！一旦调用方传入英文或符号型 `placeholder`（如 `"⌘K..."`），中文界面下也会错误渲染英文 `"Launchpad"` / `"Commands"`。
  - `CommandPalette.tsx:48-51`：在通用设计系统组件里硬编码业务约定 `item.id.startsWith("nav-")`，非 `nav-` 前缀的置顶应用无法进入启动台宫格。
  - `CommandPalette.tsx:133-140`：声明了 `role="dialog" aria-modal="true"`，但未实现 `Tab` 焦点陷阱（Focus Trap），用户连按 `Tab` 键焦点会穿透背景遮罩跑到底层被遮挡的工作区按钮上。
  - `CommandPalette.tsx:206-247`：`role="listbox"` 内嵌套了带按钮子项的 `<div role="group">`，同时 `<input>` 既可以通过 `aria-activedescendant` 虚拟聚焦，用户又可以用 `Tab` 真实聚焦到底下的 `<button role="option">`，造成虚拟焦点 (`data-active`) 与真实 DOM `document.activeElement` 双焦点分裂。
- **更优替代方案**：在 `Enter` 分支首行加上 `if (event.nativeEvent.isComposing || event.keyCode === 229) return;`；显式接收 `locale`（或文案字典 props）与 `featuredItemIds`（或 `item.launchpad?: boolean` 标记），并使用原生 `<dialog>` 或轻量 Focus Trap 锁住模态焦点。

### `apps/web/src/design-system/components/EmptyState.tsx`
- **基础画像**：`44 lines` | 统一空状态与首次引导占位卡片原语 | **状态**：`ACTIVE`（被 8 个工作区与测试组件引用；导出接口 `EmptyStateProps` [`4`] 外部无直接具名导入）。
- **目录与职责放置审视**：职责单一清晰，位置合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `EmptyState.tsx:39`：标题写死渲染为 `<h2>`（`<h2 className="bm-empty-title">{title}</h2>`），当嵌入已经有 `<h2>` 标题的侧边栏或三级子卡片（`compact={true}`）内时破坏页面标题语义大纲层级（对比隔壁 `PageHeader.tsx:20,39` 支持可配置 `headingLevel`）。
- **更优替代方案**：补充可选 `headingLevel?: 2 | 3 | 4`（`compact` 模式默认 `h3`）。

### `apps/web/src/design-system/components/FilterBar.tsx`
- **基础画像**：`71 lines` | 统一列表搜索框、筛选下拉槽位、计数摘要与右侧动作条原语 | **状态**：`ACTIVE`（被 `OpportunityWorkspace.tsx`、`ResourceLibrary.tsx` 等引用；导出接口 `FilterBarProps`、`FilterBarSearch` 外部无具名导入）。
- **目录与职责放置审视**：位置合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `FilterBar.tsx:58`：**英文界面漏中文读屏标签 Bug**。`aria-label={search.clearLabel ?? "清除搜索"}` 在通用设计系统组件内硬编码了中文默认回退值；当外层未显式传 `clearLabel` 且界面处于 `locale === "en"` 时，无障碍树直接暴露中文 `"清除搜索"`。
  - `FilterBar.tsx:45-64`：将 `<button className="bm-filter-search-clear">` 嵌套在隐式关联的 `<label className="bm-filter-search">` 内部（`<label>` 同时包裹了 `<input>` 和 `<button>`），根据 HTML 规范一个 `<label>` 内包含多个可标记交互控件会导致辅助技术点击/关联歧义。
- **更优替代方案**：将外层 `<label>` 改为 `<div className="bm-filter-search">`（`<input>` 已有显式 `aria-label`，无需外层 `<label>` 包裹清除按钮），并将默认清除文案改为双语感知或必填属性。

### `apps/web/src/design-system/components/HoldButton.tsx`
- **基础画像**：`87 lines` | 长按进度条填充确认的破坏性操作按钮原语 | **状态**：`PARTIAL_DEAD`（**生产零引用 `TEST_ONLY`**——除 `design-system/index.ts:5` 桶重导出与 `tests/design-system.test.tsx:27,210` 单测外，全仓没有任何业务组件挂载过 `HoldButton`！）。
- **目录与职责放置审视**：组件本身交互构思很好，但造出来后未在任何删除/重置危险操作点替换旧的二次确认弹窗，成了孤立资产。
- **逐行缺陷、安全、多租户与性能审计**：
  - `HoldButton.tsx:64-70`：使用 `onPointerLeave={cancel}` 而未调用 `setPointerCapture`，手指在触屏上轻微滑出 28px 小按钮边缘即中断归零；且长按完成后未触发任何屏幕阅读器 `aria-live` 状态播报。
  - `HoldButton.tsx:30,42,46`：`confirmedRef` 写入了 `false` / `true` 但全文件**从未读取 `confirmedRef.current`**（死 ref 变量）。
- **更优替代方案**：清理未读取的 `confirmedRef`；在简历删除、清空聊天记录、移除岗位卡片等高频轻量删除点实际接入 `HoldButton`，否则从默认包与 `primitives.css` 中移除。

### `apps/web/src/design-system/components/PageHeader.tsx`
- **基础画像**：`59 lines` | 统一工作区顶栏标题、眉标、状态徽章与操作区骨架组件 | **状态**：`ACTIVE`（被 7 个核心工作区组件引用；`PageHeaderProps` 外部无具名导入）。
- **目录与职责放置审视**：干净规范，有效收敛了各工作区顶栏碎片化。
- **逐行缺陷、安全、多租户与性能审计**：
  - 无功能性缺陷；仅 `PageHeader.tsx:41` 固定使用 `<header>` 标签，在紧凑子面板 (`compact={true}`) 多次嵌套时建议支持 `as?: "header" | "div"` 以免同一页面产生过多平级 landmark `<header>`。
- **更优替代方案**：增加 `as?: "header" | "div"`（`compact` 时默认 `"div"`）。

### `apps/web/src/design-system/components/SegmentedControl.tsx`
- **基础画像**：`54 lines` | 带 GPU 滑块胶囊动画的泛型分段控制器原语 | **状态**：`ACTIVE`（被 9 个工作区与预览组件广泛使用；`SegmentedOption` 外部无具名导入）。
- **目录与职责放置审视**：位置合理，泛型签名简洁。
- **逐行缺陷、安全、多租户与性能审计**：
  - `SegmentedControl.tsx:29-50`：**无障碍键盘导航与等宽几何局限**。
    1. 使用 `role="group"` + 多个普通 `<button aria-pressed>`，未支持分段控件标准的左右方向键（`ArrowLeft` / `ArrowRight`）焦点漫游切换；
    2. 依赖 `primitives.css:184-198` 的等宽网格列公式 `width: calc((100% - ...) / var(--seg-count))`，强制所有分段项等宽——当某一项文案较长（如英文翻译后）而另一项只有 2 个字母时，短项两侧产生巨大空白且窄屏下极易挤压溢出。
- **更优替代方案**：补充 `ArrowLeft`/`ArrowRight` 键盘切换，或通过 `ResizeObserver` / CSS Anchor Positioning 读取当前选中按钮的实际 `offsetLeft` 与 `offsetWidth` 驱动滑块，支持不等宽自适应标签。

### `apps/web/src/design-system/components/SelectMenu.tsx`
- **基础画像**：`211 lines` | 自定义毛玻璃下拉选择器原语（支持分组、自动上下翻转定位、离焦关闭与上下方向键导航） | **状态**：`ACTIVE`（被 `FactEditor.tsx`、`DesktopSettings.tsx` 等 11 个生产文件使用；`SelectMenuGroup`、`SelectMenuOption` 外部无具名导入）。
- **目录与职责放置审视**：归属合理，解决了原生 `<select>` 跨系统样式不可控问题。
- **逐行缺陷、安全、多租户与性能审计**：
  - `SelectMenu.tsx:184-208`：**非 Portal 局部渲染导致被 `overflow: hidden/auto` 容器裁切 Bug**！`.bm-select-popover` 直接作为 `.bm-select-wrap` 子节点绝对定位渲染；当 `SelectMenu` 位于紧凑滚动面板、表格行或 `overflow: hidden` 卡片底部时，即使第 `59-71` 行按 `window.innerHeight` 算出了下方空间充足，弹层仍会被最近的 `overflow` 祖先容器硬生生截断！
  - `SelectMenu.tsx:53-76`：`updatePlacement` 仅监听了 `window` `resize` (`74` 行)，**未监听父级滚动容器 `scroll`**——展开下拉框后用户滚动外层列表时，翻转方向与 `maxHeight` 不会更新。
  - `SelectMenu.tsx:157,107-128`：触发器声明为 `role="combobox"`，但展开后却将真实 DOM `.focus()` 移入子按钮 `<button role="option">`（WAI-ARIA 1.2 中 `combobox` 焦点应保留在触发器上配合 `aria-activedescendant`，若移动真实焦点则触发器应使用 `aria-haspopup="listbox"` 按钮模式而非 `role="combobox"`）。
  - `SelectMenu.tsx:82`：`const current = flatOptions.find((opt) => opt.value === value) ?? flatOptions[0]`——当受控 `value` 为空字符串 `""`（未选择状态）且未提供 `placeholder` 时，触发器会误显示第一项 `flatOptions[0].label`，造成“界面显示已选第 1 项但实际状态为空”的视觉欺骗！
- **更优替代方案**：使用 `createPortal(..., document.body)` 配合 `fixed` 视口坐标（或原生 HTML `popover="auto"` + CSS Anchor Positioning）彻底消除父容器 `overflow` 裁切；增加显式 `placeholder?: string` 替代回退 `flatOptions[0]`；移除触发器上不匹配的 `role="combobox"`。

### `apps/web/src/design-system/components/SplitButton.tsx`
- **基础画像**：`192 lines` | 主操作 + 右侧下拉菜单二合一拆分按钮原语（用于简历预览导出等主锚点） | **状态**：`ACTIVE`（被 `ResumePreview.tsx` 与 `design-system.test.tsx` 使用）。
- **目录与职责放置审视**：位置合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `SplitButton.tsx:37,95` vs `primitives.css:457-519`：**`variant="tinted"` 样式缺失 Bug**。TS Props 明确暴露 `variant?: Extract<ButtonVariant, "primary" | "tinted" | "secondary">`，但 `primitives.css` 未实现 `.bm-split[data-variant="tinted"]`，传入后按钮完全透明失真。
  - `SplitButton.tsx:91-93`：`onBlur` 依赖 `event.relatedTarget` 判定焦点离开并关闭菜单；在 Safari / 部分触屏环境下点击滚动条或菜单容器空白内边距时 `relatedTarget` 为 `null`（焦点落回 `body`），可能与 `pointerdown` 产生竞态提前关窗。
  - `SplitButton.tsx:135-189`：与 `SelectMenu` 相同，菜单未通过 Portal 挂载且未做视口底部空间不足时的向上翻转检测（永远固定 `top: calc(100% + 8px)`），在屏幕下半区打开时菜单底部易超出视口。
- **更优替代方案**：在 `primitives.css` 补全 `[data-variant="tinted"]` 或收窄 TS 类型为 `"primary" | "secondary"`；与 `SelectMenu` 共享同一个基于 Portal / Popover API 的视口自适应定位 Hook。

### `apps/web/src/design-system/components/StatusPill.tsx`
- **基础画像**：`33 lines` | 带状态圆点的胶囊信号按钮原语（支持 `warn / accent / danger / neutral` 四种语义色） | **状态**：`ACTIVE`（被 10 个生产组件引用；导出类型 `StatusPillProps`、`StatusPillTone` 外部无具名导入）。
- **目录与职责放置审视**：简洁克制，归属合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `StatusPill.tsx:22-31`：强制固定渲染为交互式 `<button>`（`cursor: pointer` + `:active { transform: scale(0.97) }`），但部分业务场景仅将其用作只读状态徽章展示（未传 `onClick`），用户点击时会看到按压回弹动画却没有任何响应，误以为功能失效。
- **更优替代方案**：当未传 `onClick` 且非 `type="submit"` 时支持渲染为非交互式 `<span>`（或通过 `interactive={Boolean(props.onClick)}` 控制 `cursor` 与按压缩放）。

### `apps/web/src/design-system/hooks/useSortableList.ts`
- **基础画像**：`212 lines` | 零第三方依赖的指针拖拽 + 键盘方向键垂直列表排序 Hook（用于 `FactEditor.tsx` 经历模块排序） | **状态**：`ACTIVE`（`useSortableList` 被 `FactEditor.tsx` 引用；`reorderList` 外部仅被 `design-system.test.tsx` 直接测试）。
- **目录与职责放置审视**：轻量替代了庞大的 `@dnd-kit`，放在 `design-system/hooks/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `useSortableList.ts:83-103,149-153`：**P1 组件卸载时全局事件与 `document.body` 样式泄漏 Bug**！`startDrag` 往 `window` 注册了 `pointermove`、`pointerup`、`pointercancel`、`keydown` 四个监听器并修改了 `document.body.style.userSelect = "none"` 和 `document.body.style.cursor = "grabbing"`，但整个 Hook **没有在 `useEffect(() => () => activeCleanupRef.current?.(), [])` 中注册卸载清理**！若用户在按住鼠标拖拽中途触发快捷键切换工作区、Esc 关闭外层抽屉或文档重新加载导致组件卸载，`finish()` 直到松手前仍会尝试对已卸载组件执行 `onReorderRef.current`，若因异常中断则 `document.body` 将永久无法选中文字！
  - `useSortableList.ts:33,37-47`：`refCallbacks.current` Map 按条目 `id` 缓存回调但当条目被删除时只清理了 `itemRefs.current.delete(id)` (`42`)，**从未从 `refCallbacks.current` 删除已移除条目的闭包**，长会话反复增删条目会累积陈旧闭包。
  - `useSortableList.ts:67-79,105-115`：在 `pointerdown` 瞬间一次性快照所有卡片的视口坐标 `rects` (`67-71`)，拖拽过程中既不支持滚动容器边缘自动滚屏（Auto-scroll），也未补偿外层滚动条在拖拽期间用户滚轮滚动产生的 `scrollTop` 偏移，长列表跨屏拖拽时命中位置会整体漂移。
- **更优替代方案**：用 `cleanupRef` 在组件 unmount `useEffect` 中兜底解绑 `window` 监听器并还原 `body.style`；在 `node === null` 时同步清理 `refCallbacks`（或使用 React 19 ref cleanup 返回函数）；记录滚动容器初始 `scrollTop` 并在 `onPointerMove` 中加上 `scroller.scrollTop - initialScrollTop` 差值。

### `apps/web/src/styles/global-mobile.css`
- **基础画像**：`569 lines` | 全站移动端与窄分栏响应式兜底覆盖层（`<=940px` / `<=767px` / `<=640px`，**全文件包含惊人的 `225` 处 `!important`**） | **状态**：`ACTIVE`（由 `src/main.tsx:26` 在末尾压轴导入，2 个移动端/UI-Lab 测试引用）。
- **目录与职责放置审视**：作为 `src/styles/` 下唯一一个文件，实质上是一个横跨 Desktop Shell、Public Landing、Resume Studio、Agent Workspace、Atlas、Opportunities、Growth、Knowledge Hub 全部 9 大模块的**事后补丁总汇（Post-hoc Megapatch）**。
- **逐行缺陷、安全、多租户与性能审计**：
  - `global-mobile.css:50-569`：**225 处 `!important` 锁死响应式可扩展性**。因为上游 `desktop.css` 与各业务 CSS 混用了属性选择器与内联 `!important`，本文件被迫全篇采用 `html body .os-desktop ... !important` 的极限写法（见 `126-130` 行自述注释），导致后续任何组件想在移动端根据自身状态微调 `display`、`height` 或 `padding` 都必须写出更畸形的选择器。
  - `global-mobile.css:42-46`：`@media screen and (max-width: 767px) and (pointer: coarse)` 下全局无条件强制 `input:not(...), textarea, select { font-size: 16px !important; }`（防 iOS Safari 自动放大），但未排除 `.a4-sheet` / `.template-mini` 内可能存在的内联编辑框或紧凑数值输入，在部分 32px 高度窄胶囊输入框中会把文字撑贴上下边框。
  - `global-mobile.css:307-309`：`.bm-public-nav-actions a[href*="github.com"] { display: none !important; }` 用 URL 子串匹配粗暴隐藏公开落地页的 GitHub 开源仓库入口，对一个以开源为核心卖点的 Desktop Agent OS 而言，手机访问官网的用户连 GitHub Star 入口都找不到！
  - `global-mobile.css:521`：`height: calc(100dvh - 44px - 44px - 62px - 72px - env(safe-area-inset-bottom, 0px)) !important;` 硬编码连续减去 4 个魔法像素常量（`44 + 44 + 62 + 72 = 222px`），只要上方顶栏、标签栏或通知条高度变化或折行，预览窗高度立即计算失准产生双滚动条或截断。
- **更优替代方案**：在引入 `@layer reset, tokens, primitives, shell, apps, responsive;` 后，响应式层位于最外层 `@layer responsive`，无需任何 `html body` 前缀与 `!important` 即可自然覆盖基础层；将各业务工作区的移动端布局拆回各自模块 CSS（使用 CSS Container Queries `@container` 同时适配手机窄屏与桌面端窄窗口分栏！），并用 Flex `flex: 1; min-height: 0` 替代 `calc(100dvh - 222px)` 魔法数减法。

---

---

## Batch 5 阶段总结：前端通信与设备流服务层 (src/services/*)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **42 个文件全扁平堆叠与职责错位 (`apps/web/src/services/*`)**：`src/services/` 根目录下无子目录地平铺了 42 个模块（共 10,871 行），同时混杂了五类截然不同的职责：① Agent Kernel 统一任务传输底座（`agent-task-transport.ts`、`agent-task-scope.ts` 及 8 个 `*-task-client.ts`）；② 多账号推理通道控制面（`acp-client.ts`、`chatgpt-client.ts`、`native-accounts-client.ts`、`agent-routing-client.ts`）；③ iOS ScreenCaptureKit / Android `scrcpy` 60fps WebCodecs 视频解码器与手机 GUI Agent 控制客户端（`iphone-mirror-client.ts`、`phone-stream-decoder.ts`、`phone-use-client.ts`）；④ 简历/求职垂直业务胶水与静态模板源码（`career-final-export.tsx` 在服务层直接跑 `react-dom/server` SSR 并打包全部简历 CSS，`sandbox-build-client.ts` 硬塞了 785 行五险一金/RSU/STAR 内联 HTML+JS 字符串模板）；⑤ 与此同时，`src/lib/` 下却散落着 `background-enrichment-client.ts`、`local-bridge-client.ts`、`platform-search-client.ts`、`real-chrome-client.ts`、`recruitment-accounts-client.ts` 等多个 HTTP 客户端，导致服务边界两头失守。
- **服务层向上反向依赖 UI 组件层 (`career-final-export.tsx:3-4,9-12`, `phone-use-client.ts:2-4`, `system-status-client.ts:6`)**：本应处于底层基础设施的 `src/services/*` 直接向上 `import` 了 `../components/ResumeTemplate`、`../components/CareerLayoutPanel`、`../components/atlas/connection-session`、`../components/atlas/dev-index-bootstrap` 与 `../components/atlas/preview-origin`，形成 `components -> services -> components` 跨层逆向耦合，使设备流、系统状态与导出服务无法脱离 Atlas / Resume UI 独立测试或拆包。
- **三代 API 残骸并存且未清理 (`agent-client.ts:215-446`, `understanding-client.ts:19-25,139-184`, `chatgpt-client.ts:191-193`, `agent-routing-client.ts:39`)**：代码库已完成向统一 `/api/v1/agent/tasks` 内核账本的演进，但旧版独立 CLI 运行接口（`startLocalAgentRun` / `getLocalAgentRun` / `cancelLocalAgentRun` / `streamLocalAgentRun`）、旧版 LangGraph 职业工作流（`startCareerWorkflow` / `resumeCareerWorkflow` / `getLegacyCareerWorkflow`）以及单槽位原生登录接口（`understanding-client.ts:158-183` 与多槽位 `native-accounts-client.ts` 重复）仍滞留在核心门面文件中，产生大量 `UNUSED` 导出与仅测试调用的死桩。

### 2. 多租户身份边界、静态令牌与静默凭据外发风险
- **全服务层硬编码开发态静态 Bearer Token 兜底（涉及 24 个客户端文件）**：`vork-client.ts:5` 与 `cua-client.ts:4` 重复定义导出 `AGENT_HOST_DEV_TOKEN = "better-me-agent-token"`，另有 `acp-client.ts:143,305`、`agent-client.ts:203`、`agent-task-transport.ts:169`、`chatgpt-client.ts:121`、`native-accounts-client.ts:226`、`learning-client.ts:62`、`sandbox-build-client.ts:931`、`system-status-client.ts:122` 等逾 20 处直接内联 `readRuntimeConnection()?.agentToken ?? "better-me-agent-token"`；`phone-use-client.ts:389,1457` 更额外硬编码了静态岗位令牌 `DEFAULT_DEV_JOB_TOKEN = "better-me-dev-job-token-0123456789abcdef"`。当 `sessionAuth` 未显式命中时（多数客户端仅写 `connection?.agentToken ?? "better-me-agent-token"` 而根本未判 `connection?.sessionAuth === true`），即使运行在 Cookie 会话模式下也会随请求附带静态默认 Bearer 头。
- **手机 GUI 采集在无单次明确授权下静默读取并外发用户云端 `apiKey` (`phone-use-client.ts:501-529,996,1053,1114,1268`)**：`readOptionalVisionModelSettings()` 在每次扫描手机 App (`discoverPhoneApps`)、启动 App (`launchPhoneApp`)、搜索岗位 (`searchPhoneJobs`) 或开启采集 (`startPhoneCollection`) 时，直接从 `privateStorage.getItem("better-me:llm-config")` 读取用户的第三方云端 `apiKey` 与 `baseUrl` 并塞进请求体 `visionModel` 发给 `agent-host`，无任何 `consent: true` 显式授权门禁，也无视用户是否已切至本机无云模式或多账号路由中心，直接违背 `CONTEXT.md` 的隐私与明确授权原则。
- **跨账号并发请求合并（Inflight Deduplication）未按 `ownerId` / 会话代次隔离 (`acp-client.ts:116,186`, `chatgpt-client.ts:67-71,139,169`, `native-accounts-client.ts:202,275`)**：三处多账号客户端复制粘贴了同一套 41 行 `attachCallerSignal` 合并器，但其内存态 `inflightStates` / `inflightState` / `inflightModels` / `inflightProviders` 均未将 `currentPrincipal()?.id` 或 `captureIdentityLease()` 纳入缓存键，且在向第二个等待者 resolve 前未执行 `lease.assert()`。在 20s–45s 慢探测窗口内切换账号或锁定恢复空间，新身份调用方会复用旧身份挂起的 Promise。
- **跨通道逃逸 `ownedFetch` 与租约校验 (`iphone-mirror-client.ts:570-633`, `phone-use-client.ts:1481-1524,1656-1739`, `system-status-client.ts:198`)**：`PhoneMirrorWsSession` 建立实时 H.264 画面与键鼠远控 WebSocket 后不绑定任何 `IdentityLease`，切号或锁屏后投屏流与控制通道继续存活；`previewAndImportPhoneJobs` 分批写入岗位库时直接调用裸 `options.fetcher` 而非 `ownedFetch`，分片循环中切号不会中断写入。
- **`owned-records.ts:22-28` 丢弃服务端 CAS `revision` 导致并发版本契约断裂**：`request()` 明明校验解析了响应中的 `revision: z.number().int().nonnegative()` (`22`)，但 `load()` (`26`) 仅返回 `.value`、`save()` (`27`) 返回 `void`，导致下游 `betterme-agent/storage.ts` 与 `career-coach/storage.ts` 无法获知服务端真实版本号，只能靠本地猜测或缓存 revision 对账。

### 3. 流式通信、轮询风暴与前端性能瓶颈
- **任务完成等待退化为无退避 400ms 高频 HTTP 轮询 (`agent-task-transport.ts:246-261`, `jd-match-task-client.ts:70-74`, `inventory-client.ts:59-61`)**：`observeUntilSettled` 以固定 `400ms`（`inventoryProbe` 甚至 `350ms` 且在 `60` 行未使用 `AbortSignal` 取消睡眠定时器）死循环请求 `GET /api/v1/agent/tasks/:id`，无指数退避、无后台标签页降频，一个耗时 3 分钟的长推理任务会产生 450+ 次完整任务 JSON 拉取与 Zod 全量解析。
- **多轮对话每次重放全量历史执行 SSE 帧 (`free-chat-task-client.ts:52-57`, `acp-client.ts:280-350`)**：`observeWithStream` 在第 $N$ 轮对话恢复/追问时仍硬编码 `after: 0` (`free-chat-task-client.ts:53`)，迫使服务端与浏览器重传并逐帧 `safeParse` 第 $1 \dots N-1$ 轮全部历史 `AgentExecutionEvent`；且 `streamTaskExecutionEvents` (`acp-client.ts:308`) 与 `streamLocalAgentRun` (`agent-client.ts:357`) 均未设连接/空闲超时，半开连接将永久霸占同源 HTTP/1.1 连接池槽位。
- **全表任务拉取并在浏览器端 `JSON.stringify` 线性过滤 (`agent-task-transport.ts:209-222`, `project-task-client.ts:24-27`, `studio-committee-task-client.ts:40-43`)**：`coach-guidance`、`experience-refine`、`free-chat`、`mock-interview`、`studio-analysis` 调用 `listOwnedTasks` 时均漏传 `queryFiltered: true`，导致每次发送消息前先 `GET /api/v1/agent/tasks` 拉回该用户名下**所有类型、所有工作区**的历史任务全集（含长对话原文与报告载荷），再用非规范键序的 `JSON.stringify(a) === JSON.stringify(b)` 逐条比对。
- **WebSocket Blob 帧异步乱序与大载荷 Base64 内存放大 (`iphone-mirror-client.ts:610-616`, `career-final-export.tsx:19-20,42-48`, `learning-client.ts:139-151`)**：`PhoneMirrorWsSession` 处理 `Blob` 二进制帧时使用未串行化的 `void data.arrayBuffer().then(...)`，高帧率下会导致 H.264 SPS/PPS/IDR 与 P 帧乱序送入 WebCodecs 解码器；`career-final-export.tsx` 将最大 11MB 的 PDF/DOCX 在主线程用 `btoa`/`atob` 往返编码进 JSON，造成 3–4 倍瞬时堆内存峰值。

---

### Batch 5 逐文件台账（共 42 个文件，10,871 行）

### `apps/web/src/services/acp-client.ts`
- **基础画像**：`350 lines` | Antigravity ACP 本机多账号状态、探测、模型列表、登录控制面客户端，兼含通用任务执行事件 SSE 流读取器 `streamTaskExecutionEvents` | **状态**：`PARTIAL_DEAD`（生产环境 4 处引用、测试 3 处引用；导出类 `AntigravityAcpClientError` [`14`] 全仓零外部引用，工厂 `createAntigravityAcpClient` [`113`] 仅测试直接调用）。
- **目录与职责放置审视**：ACP 客户端位于 `src/services/acp-client.ts` 合理，但第 `254-350` 行的 `streamTaskExecutionEvents` 连接的是通用内核路由 `/api/v1/agent/tasks/:taskId/stream`，与 Antigravity ACP 协议毫无关系（导致 `free-chat-task-client.ts:8` 不得不反向导入 `./acp-client`），应迁入 `agent-task-transport.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `acp-client.ts:116-123,183-204`：**跨租户 Inflight 状态合并串扰**。`inflightStates` 仅以 `profileId` (`trimmed`) 为键，未拼入 `currentPrincipal()?.id` 或 `agentOrigin()`，且 `attachCallerSignal` (`72-111`) 在复用共享 Promise 返回前未校验调用方捕获的 `IdentityLease`；切换账号期间并发读取 `state()` 会共享前一个账号挂起的请求。
  - `acp-client.ts:46,52,61-63`：跨标签页广播直接使用裸 `window.localStorage.setItem("betterme.antigravity-state-change", ...)` 而未按 `ownerId` 命名空间隔离，同一浏览器多窗口不同账号操作会互相触发无谓的 `/state` 刷新风暴。
  - `acp-client.ts:140-145,305`：硬编码兜底 `Authorization: \`Bearer \${connection?.agentToken ?? "better-me-agent-token"}\``；且 `request()` 传了 `credentials: "include"` (`140`)，而同文件的 `streamTaskExecutionEvents` (`300-310`) 却漏传 `credentials: "include"`，在纯 Cookie 会话模式下 SSE 流鉴权行为与 REST 请求不一致。
  - `acp-client.ts:280-350`：`streamTaskExecutionEvents` 未配置连接建立超时或心跳读超时（当 `options?.signal` 未传或未触发时，半开 TCP 流会在 `reader.read()` [`323`] 永久挂起），且吞掉所有非 2xx/网络异常静默返回（连 `401` 鉴权失效也无诊断日志）。
- **更优替代方案**：将 `streamTaskExecutionEvents` 抽离至 `src/services/agent-task-stream.ts` 并补充 `credentials: "include"` 与首包/空闲超时；将 `acp-client`、`chatgpt-client`、`native-accounts-client` 三处重复的 `attachCallerSignal` 收敛到统一的身份感知请求合并工具（以 `principalId + sessionGen + origin + routeKey` 为键）。

### `apps/web/src/services/agent-client.ts`
- **基础画像**：`741 lines` | 历史演进形成的前端 Agent 超级门面（混合对话消息与 39 字段动作卡契约、本机 CLI 运行时扫描、已退役 CLI Run / CareerWorkflow 兼容桩、JD 匹配门面与纯前端正则降级、自由对话包装器、本机目录证据扫描及简历提案源文本核验） | **状态**：`PARTIAL_DEAD`（生产 24 处、测试 15 处引用；15 个导出类型/函数 `AgentResponseSource`、`AgentResponseStatus`、`JdMatchStartResponse`、`JdMatchResumeResponse`、`LocalAgentRun`、`LocalAgentRunStatusResponse`、`LocalAgentEvent`、`StartLocalAgentRunParams`、`StartLocalAgentRunResponse`、`getLocalAgentRun`、`cancelLocalAgentRun`、`CareerWorkflowArtifact`、`CareerWorkflowResponse`、`LegacyCareerWorkflowCheckpoint`、`AgentChatRequest` 全仓零外部引用；另有 6 个导出 `startLocalAgentRun`、`streamLocalAgentRun`、`startCareerWorkflow`、`resumeCareerWorkflow`、`getLegacyCareerWorkflow`、`bindResumeProposalSources` 仅测试引用）。
- **目录与职责放置审视**：**职责严重过载的遗留大泥球**。单一服务文件横跨 6 个子域，且承载大量本应归属 `@better-me/agent-contracts` 或 `src/types/` 的 UI 展示契约。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/services/chat/agent-chat-types.ts`（承接原 `35-179` 的 `ChatMessage`、拆分为判别联合类型的 `AgentActionCard`、`AgentMessageMeta` 等纯契约，移除 `173` 行无意义恒等函数 `chatMessagesForRequest`，目标 `~130` 行）；
  2. `src/services/chat/agent-chat-facade.ts`（承接原 `539-601`、`654-697` 的 `sendAgentChat`、`pauseAgentChatTask` 与 `bindResumeProposalSources` 提案源核验逻辑，目标 `~120` 行）；
  3. `src/services/runtimes/local-runtime-discovery-client.ts`（承接原 `199-214`、`274-301`、`448-475` 的 `listLocalAgentRuntimes`、`scanLocalAgentRuntimes`、`checkAgentHostHealth`，彻底删除原 `215-272`、`303-446` 已退役的 CLI Run 与旧 CareerWorkflow 死代码，目标 `~95` 行）；
  4. `src/services/jd/jd-match-facade.ts`（承接原 `181-197`、`477-537`、`699-740` 的 `startJdMatch`、`resumeJdMatch` 与离线确定性拆解 `executeClientSideJdMatch`，目标 `~135` 行）；
  5. `src/services/evidence/evidence-harvester-client.ts`（承接原 `603-652` 的 `scanLocalProjectDirectory` 与 `checkPublicResumeLinks`，目标 `~60` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `agent-client.ts:3`：`import { agentOrigin, ownedFetch as fetch, captureIdentity } from "../lib/identity"` 将 `ownedFetch` 重命名为局部标识符 `fetch` 遮蔽全局 Web API `fetch`，极易误导后续维护者对超时与身份守卫行为的判断。
  - `agent-client.ts:90-139`：`AgentActionCard` 将 9 种完全不同卡片的字段平铺为 37 个可选属性（无判别联合约束），导致消费端组件充斥着防御性空值判断与字段混用风险。
  - `agent-client.ts:488-499`：**离线降级分支绕过 `consent === true` 门禁**。当 `!isConfigured && !params.runtime` 时，代码在第 `498` 行校验 `params.consent !== true` 之前就直接执行 `executeClientSideJdMatch` 返回 `"browser-fallback"` 结果，使未授权调用在无模型配置时静默成功而在有模型配置时抛错，契约前后矛盾。
  - `agent-client.ts:503,517`：两处强行使用非空断言 `task.result!.proposals`，一旦底层任务回执因异常未携带 `result`，将直接抛出原生 `TypeError` 而非受控 `AgentTaskClientError`。
  - `agent-client.ts:722,731`：`executeClientSideJdMatch` 使用 `Date.now()` 生成 `prop-local-${index}-${Date.now()}` 与 `thread-local-${Date.now()}`，破坏了纯确定性分析的可复现性与幂等比对。
- **更优替代方案**：按上述 5 模块拆分并清理 21 个死导出/旧工作流桩；将 `AgentActionCard` 改造为基于 `type` 的严格 Zod 判别联合类型并下沉至 `@better-me/agent-contracts`。

### `apps/web/src/services/agent-plan-client.ts`
- **基础画像**：`109 lines` | 双周期 Agent 规划（`/api/v1/agent/plans`）REST 客户端，提供预设拉取、列表、详情、创建与命令派发 | **状态**：`PARTIAL_DEAD`（`defaultAgentPlanClient` 与 `AgentPlanClient` 被 `AgentPlannerWorkspace.tsx` 使用；`AgentPlanClientError` [`17`]、`AgentPlanClientOptions` [`24`]、`createAgentPlanClient` [`27`] 无外部引用）。
- **目录与职责放置审视**：位于 `src/services/` 合理，未来建议归入 `src/services/growth-plans/agent-plan-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `agent-plan-client.ts:43`：硬编码 `Authorization: \`Bearer \${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}\``，未区分 `sessionAuth` 模式。
  - `agent-plan-client.ts:53-57`：非 2xx 分支直接将后端 `error` 码原样既作为 `message` 又作为 `code` 抛出（无中英错误文案映射），导致 UI 直接展示机器错误码（如英文 snake_case）。
  - `agent-plan-client.ts:69,74,83,90,100`：使用 `.strict().parse(payload)`，若服务端热升级新增非破坏性扩展元数据字段（如 `requestId` 或分页游标），旧前端会直接因 `unrecognized_keys` 崩溃。
- **更优替代方案**：接入统一鉴权头构造器；顶层响应信封改用普通 `z.object(...)`（允许向前兼容扩展字段）并对已知业务错误码补齐双语映射。

### `apps/web/src/services/agent-routing-client.ts`
- **基础画像**：`42 lines` | Agent 底座路由策略状态查询与乐观锁更新客户端（`/api/v1/agent/routing`） | **状态**：`PARTIAL_DEAD`（生产 2 处、测试 3 处引用；`createAgentRoutingClient` [`25`] 仅测试直接调用，接口方法 `respond` [`23,39`] 为永久抛错的退役桩）。
- **目录与职责放置审视**：应与 `lib/agent-routing.tsx` 协同归入 `src/services/runtimes/agent-routing-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `agent-routing-client.ts:28`：**超时参数逻辑反常**。传入 `signal` 时合并 `AbortSignal.timeout(180_000)`（长达 3 分钟，遗留自已退役的 `respond` 推理接口），不传 `signal` 时却是 `15_000`ms；如今该客户端只剩轻量 `GET` / `PUT` 配置读写，传了 `signal` 反而使超时放宽了 12 倍。
  - `agent-routing-client.ts:32`：`await response.json()` 未加 `.catch(() => undefined)`，遇到网关返回非 JSON 错误页时直接抛 `SyntaxError` 而非 `AgentRoutingClientError`。
  - `agent-routing-client.ts:29`：硬编码 `"better-me-agent-token"` 兜底令牌，且全文件超长单行压缩排版（第 `16,27-40` 行），可读性较差。
- **更优替代方案**：移除已退役的 `respond` 方法，统一 `GET`/`PUT` 超时为 `15_000`ms，为 `response.json()` 增加容错兜底。

### `apps/web/src/services/agent-task-scope.ts`
- **基础画像**：`73 lines` | 工作区共享根账（`rootScopeKey` / `rootTaskId`）唯一性核验、历史旧账关联与工作区绑定查询客户端 | **状态**：`PARTIAL_DEAD`（生产 18 处、测试 3 处引用；工厂 `createTaskLedgerClient` [`27`] 仅测试直接导入，生产均用 `defaultTaskLedgerClient`）。
- **目录与职责放置审视**：属于内核任务传输核心原语，建议归入 `src/services/tasks/agent-task-scope.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `agent-task-scope.ts:46-51`：**严重 O(N) 全量拉取开销**。`defaultTaskLedgerClient.read(rootScopeKey)` 每次读取单个工作区账本时，都调用 `transport.request("", undefined, signal)` 拉取该用户名下**全部历史任务**并在前端执行 `selectTaskRoot(rows.tasks, rootScopeKey)` 过滤；同一模式在 `career-task-client.ts:139` 再次发生。
  - `agent-task-scope.ts:8-60`：大量无空格紧缩语法（如 `if(rootScopeKey!==undefined&&task.rootScopeKey!==rootScopeKey)`），未经过统一格式化器约束。
- **更优替代方案**：在后端 `/api/v1/agent/tasks` 支持 `?rootScopeKey=<scope>` 索引过滤查询，前端 `read(rootScopeKey)` 仅拉取目标根账成员而非全库扫描。

### `apps/web/src/services/agent-task-transport.ts`
- **基础画像**：`286 lines` | 全站统一 Agent 任务 HTTP 传输底座、乐观锁暂停、400ms 状态轮询器及任务错误码文案字典 | **状态**：`ACTIVE`（生产 22 处、测试 4 处引用，全部 8 个导出均在生产活跃使用）。
- **目录与职责放置审视**：作为所有 `*-task-client.ts` 的基石，职责清晰，建议归入 `src/services/tasks/agent-task-transport.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `agent-task-transport.ts:17-115`：**双语字典严重失衡导致英文模式大面积泄漏中文**。`taskIssueText` 定义了 59 个错误码 (`17-76`)，但 `taskIssueTextEn` (`78-97`) 仅翻译了末尾 18 个通用 HTTP 状态码，前 41 个核心业务/安全/配额错误码（如 `model_call_budget`、`private_source_egress_denied`、`ssrf_blocked_host`）完全缺失英文，在 `describeTaskIssue` (`103`) 中经 `en ?? zh` 回退为纯中文；且底层 `request()` (`189`) 直接用中文构造 `AgentTaskClientError.message`。
  - `agent-task-transport.ts:147-149`：`sha256Json` 直接对原始值调用 `JSON.stringify(value)` 计算幂等摘要，未对对象属性键做字典序规范化（Canonical JSON），跨序列化路径键序变化会导致幂等键漂移。
  - `agent-task-transport.ts:209-222`：`listOwnedTasks` 默认 `queryFiltered` 为 `false`，未显式开启时拉取全账号所有任务再在前端 `.filter(...)`，造成高昂的带宽与反序列化浪费。
  - `agent-task-transport.ts:246-261`：`observeUntilSettled` 以固定 `400ms` 间隔无限轮询 `read(task.id)`，无退避上限（如 `400ms -> 800ms -> 1500ms -> 3000ms`）也未监听页面 `visibilityState`，长任务期间造成每秒 2.5 次持续请求压力。
- **更优替代方案**：补齐全部 59 个错误码的双语映射；将 `sha256Json` 替换为递归排序对象键的规范化摘要函数；将 `listOwnedTasks` 默认改为服务端查询过滤；将 `observeUntilSettled` 升级为“SSE 事件驱动为主 + 指数退避轮询兜底”。

### `apps/web/src/services/capability-client.ts`
- **基础画像**：`45 lines` | Agent 能力目录、岗位对比能力验证、证据审阅与合成简历变更预览客户端（`/api/v1/agent/capabilities`） | **状态**：`ACTIVE`（由 `CareerCapabilityTask.tsx` 与 `ResumeProposalAdoption.tsx` 使用）。
- **目录与职责放置审视**：建议归入 `src/services/capabilities/capability-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `capability-client.ts:8-9`：在工厂创建时一次性固化 `const lease = captureIdentityLease()`，若上层组件跨会话重登复用客户端实例，所有方法将因旧代次 `lease.signal` 已中止而永久报错。
  - `capability-client.ts:17`：`await response.json()` 无异常捕获，当本地代理或服务崩溃返回纯文本/HTML 502 时会抛出未包装的 `SyntaxError`。
  - `capability-client.ts:26`：`return await call() as CapabilitySnapshot` 对顶层快照仅校验了 `ownerId` (`22`) 即强转类型，未像其他客户端一样用 `CapabilitySnapshotSchema.parse` 做结构校验。
- **更优替代方案**：补充 `CapabilitySnapshotSchema` 运行时校验与 `response.json().catch(() => undefined)` 兜底，明确客户端生命周期与 React 组件内 `useMemo([identityGeneration])` 绑定规则。

### `apps/web/src/services/career-architecture-client.ts`
- **基础画像**：`106 lines` | Career Studio 系统架构图访谈追问、评审、源码证据导入与 CAS 持久化适配器 | **状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx` 及 2 个测试使用）。
- **目录与职责放置审视**：属于 Career Studio 领域适配器，建议归入 `src/services/career-studio/career-architecture-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `career-architecture-client.ts:38-39`：`assertMetadata` 末尾写有 `|| meta.sourceFingerprint !== binding.contentHash || binding.revision !== binding.contentHash`，将入参 `binding.revision` 与 `binding.contentHash` 自比较硬编码耦合，一旦未来 `ArchitectureBinding.revision` 改为独立递增修订号即必挂。
  - `career-architecture-client.ts:73,89`：对 `result.record.value.value` 直接使用 `as ArchitectureDocument` 强转后再交由 `validateArchitectureDocument` 校验，若存储层混入原型链特殊字段或非对象原语易触发边界异常。
  - `career-architecture-client.ts:30,33,39,44,49`：所有错误消息硬编码中文且抛裸 `Error`（无错误码 `code`），调用方难以程序化区分权限变更、CAS 冲突或模型漂移。
- **更优替代方案**：改用结构化 `CareerArchitectureClientError(code, message)` 并移除 `binding.revision !== binding.contentHash` 的自锁耦合断言。

### `apps/web/src/services/career-final-export.tsx`
- **基础画像**：`50 lines` | 职业工作台最终版 PDF / DOCX 导出序列化与宿主哈希回执校验器 | **状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx` 调用，当前 `test_ref_count: 0` 缺少直接单测）。
- **目录与职责放置审视**：**严重跨层违规**。作为 `src/services/` 下的文件却使用 `.tsx` 扩展名，顶层静态导入 `react-dom/server` (`1`)、`../components/ResumeTemplate` (`3`) 以及 `import.meta.glob("../components/templates/*.css", { eager: true })` (`12`)，把 UI 渲染树和全套模板原始 CSS 文本强行拉入服务层 Chunk。
- **逐行缺陷、安全、多租户与性能审计**：
  - `career-final-export.tsx:1,12`：`eager: true` 在模块加载期即把所有简历模板 CSS 字符串与 `react-dom/server` 驻留内存，即便用户仅浏览分析面板从未点击导出。
  - `career-final-export.tsx:15,19-20,42-48`：**主线程大二进制 Base64 编解码阻塞**。允许高达 `11_000_000` 字符（约 8.2MB 二进制）的 `artifactBase64` 与 `renderedPdfBase64` 同时存在于单个 JSON 响应内（DOCX 导出时同时回传 DOCX 与渲染核验 PDF，JSON 体积可达 ~22MB），并在主线程执行同步 `atob` + 逐字节 `Uint8Array.from` 拷贝，极易触发长任务卡顿（Long Task > 200ms）与内存尖峰。
- **更优替代方案**：将该文件迁回 `src/components/career-studio/export/` 或改为按需动态 `import()` 加载 `react-dom/server` 与模板样式；前后端 `/layout/export` 改为 `multipart/mixed` 或二进制流 + `X-Rendered-SHA256` 响应头传输，彻底消除千万级字符串 `btoa`/`atob`。

### `apps/web/src/services/career-layout-model.ts`
- **基础画像**：`137 lines` | 简历排版局部压缩/扩写候选生成与独立新上下文 7 项等义性核查模型适配器 | **状态**：`PARTIAL_DEAD`（`createCareerLayoutModelAdapter` 在生产活跃；`CareerLayoutLocalRuntime` [`8`]、`CAREER_LAYOUT_REWRITE_CONTRACT` [`28`]、`CAREER_LAYOUT_REVIEW_CONTRACT` [`29`] 全仓零外部引用；`CareerLayoutModelRequest`、`CareerLayoutModelResponse`、`careerLayoutPayloadHash` 仅测试引用）。
- **目录与职责放置审视**：纯领域模型适配器（不含直接 `fetch`，网络由宿主注入），更适合与 `lib/career-studio-layout.ts` 合并放入 `src/services/career-studio/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `career-layout-model.ts:63-65`：`call()` 对 `{ contract, data }` 连续执行 **3 次** `JSON.stringify` + 2 次 `TextEncoder.encode`（第 `63` 行深拷贝一次、`64` 行测算 contract 字节一次、`65` 行测算 data 字节一次、`36` 行 `careerLayoutPayloadHash` 再序列化编码一次），单次排版调用对 96KB 简历载荷重复序列化 4 遍。
  - `career-layout-model.ts:97-130`：手写百余行命令式 `record()` / `onlyKeys()` / `boundedString()` 校验器，与仓内标准 Zod Schema 体系割裂，维护成本高。
- **更优替代方案**：一次 `TextEncoder.encode(JSON.stringify(...))` 复用字节数组同时完成体积上限判断与 SHA-256 计算；用 Zod `.strict()` Schema 替代手写属性白名单校验。

### `apps/web/src/services/career-studio-client.ts`
- **基础画像**：`78 lines` | Career Studio 配对宿主客户端（管理分析快照上下文 `StudioContext`、路由委员会审查与单点模型分析、统一错误翻译） | **状态**：`PARTIAL_DEAD`（生产 6 处、测试 4 处引用；导出错误类 `CareerStudioClientError` [`10`] 无外部具名引用）。
- **目录与职责放置审视**：建议作为 `src/services/career-studio/` 子目录入口。
- **逐行缺陷、安全、多租户与性能审计**：
  - `career-studio-client.ts:20,47-50,58`：`contexts = new Map<string, StudioContext>()` 只增不减——过期或已通过 `/context/revoke` 撤销 (`49`) 的上下文对象（含 `claimHashes` 等元数据）永远留在闭包 `Map` 中，长时间编辑会话存在渐进内存累积。
  - `career-studio-client.ts:43-45`：先拉取完整 `await response.text()` 再判断 `text.length > 16_000_000` (`44`)；若服务端未返回 `Content-Length`（如 chunked 传输），超大响应依然会先完整读入 JS 字符串堆才抛错。
  - `career-studio-client.ts:40`：同样存在 `"better-me-agent-token"` 静态兜底令牌。
- **更优替代方案**：在 `contexts.set` 时清理已过期或 `revoked === true` 的旧条目（保留最近 N 条撤销墓碑 ID 即可）；大响应读取改用流式字节计数上限守卫。

### `apps/web/src/services/career-task-client.ts`
- **基础画像**：`154 lines` | 职业任务（`CareerTask`）全生命周期客户端（列表合并读取、创建、启动/恢复/作答、预算调整、业务回执确认、事实提案与能力工具安装/撤销） | **状态**：`PARTIAL_DEAD`（`defaultCareerTaskClient`、`CareerTaskClient`、`CareerTaskError`、`CareerReceiptInput` 生产活跃；`CareerRunInput` [`12`] 零外部引用，`createCareerTaskClient` [`56`] 仅测试直接调用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/career-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `career-task-client.ts:51,88-139`：`listAllShared` 请求 `/api/v1/agent/tasks` 全量任务并对每条记录运行复杂的 `taskView.safeParse` 精炼校验 (`43-49`)，再在客户端过滤 `isCareerTask` (`138`) 或 `selectTaskRoot` (`139`)；随着历史自由对话、OCR、面试任务增多，任务面板每次刷新的反序列化耗时呈线性增长。
  - `career-task-client.ts:98-110` 与 `121-135`：两段 `new Promise` 信号桥接逻辑完全重复（28 行复制粘贴）。
  - `career-task-client.ts:66`：硬编码 `"better-me-agent-token"` 兜底令牌。
- **更优替代方案**：抽离共享 `racePromiseWithAbort(promise, signal, lease)` 辅助函数消除重复代码；后端提供 `?kind=career` 过滤参数减少无关任务传输。

### `apps/web/src/services/chatgpt-client.ts`
- **基础画像**：`197 lines` | ChatGPT 本机 OAuth 多账号状态查询、安全外链登录唤起、模型目录读取、退出与移除槽位客户端 | **状态**：`PARTIAL_DEAD`（生产 9 处、测试 9 处引用；工厂 `createChatGptClient` [`66`] 仅测试直接导入；方法 `respond` [`191`] 为永久抛 410 错误的退役桩）。
- **目录与职责放置审视**：建议归入 `src/services/accounts/chatgpt-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `chatgpt-client.ts:56-64`：**缺少 `typeof window === "undefined"` 守卫**。与 `acp-client.ts:60` 和 `native-accounts-client.ts:130` 不同，`onChatGptStateChanged` 直接访问全局 `window.addEventListener`，在 Node/SSR 环境调用即抛 `ReferenceError`。
  - `chatgpt-client.ts:67-71,138-152,166-186`：**跨租户请求合并无 `ownerId` 隔离**。`inflightState` 为无键单例引用，`inflightModels` 仅按 `profileId` 分桶，切换 BetterMe 登录账号期间并发调用会复用旧账号未决请求。
  - `chatgpt-client.ts:124,132-135`：`await response.json()` 未捕获 JSON 解析错误；一旦反向代理返回非 JSON 502 错误页，`SyntaxError` 落入外层 `catch` 被误报为 `"无法连接本机 ChatGPT 授权服务"` (`134`)，掩盖真实 HTTP 状态码。
- **更优替代方案**：补齐 SSR `window` 守卫与 `response.json().catch(() => undefined)`；将请求合并键升级为包含 `currentPrincipal()?.id` 的复合键，并移除退役的 `respond` 方法。

### `apps/web/src/services/coach-guidance-task-client.ts`
- **基础画像**：`104 lines` | 职业教练成长指导任务（`career_coach`）幂等对账、创建、恢复与轮询结算客户端 | **状态**：`PARTIAL_DEAD`（`defaultCoachGuidanceTaskClient` 在 `CareerCoachWorkspace.tsx` 活跃；类型 `CoachTaskParams` [`12`] 零外部引用，工厂 `createCoachGuidanceTaskClient` [`28`] 仅测试引用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/coach-guidance-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `coach-guidance-task-client.ts:40`：调用 `listOwnedTasks({ kind: "career_coach", workspaceKey: params.workspaceKey, signal: params.signal })` **漏传 `queryFiltered: true`**（对比 `jd-intake-task-client.ts:35` 已传 `queryFiltered: true`），导致每次生成成长建议前先拉取全账号所有类型的全量任务。
  - `coach-guidance-task-client.ts:10,41,78-79`：使用 `JSON.stringify(a) === JSON.stringify(b)` 判断 `task.request` 与 `safe` 相等性，对嵌套字段序列化顺序敏感。
- **更优替代方案**：在 `listOwnedTasks` 调用中显式开启 `queryFiltered: true`，并统一使用键序无关的深度结构等价函数（或规范化哈希）替代裸 `JSON.stringify` 比较。

### `apps/web/src/services/cua-client.ts`
- **基础画像**：`121 lines` | 本机 Computer-Use Agent（`cua-driver` MCP）状态探测、单步工具调用与 Gemini CUA 任务运行客户端 | **状态**：`PARTIAL_DEAD`（仅 `DesktopMcpSettings.tsx` 导入 `defaultCuaClient`、`CuaStatusResponse` 等；`AGENT_HOST_DEV_TOKEN` [`4`] 与 `vork-client.ts:5` 重复定义，且 `CuaToolInfo` [`6`]、`CuaRunStep` [`45`]、`fetchCuaStatus` [`88`]、`invokeCuaTool` [`97`]、`runGeminiCuaTask` [`107`] 全仓零外部引用，`CuaInvokeInput`、`CuaRunInput` 仅测试引用）。
- **目录与职责放置审视**：建议归入 `src/services/desktop-bridge/cua-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `cua-client.ts:88-115`：**三个核心端点全部缺失默认超时 (`AbortSignal.timeout`) 与身份租约校验 (`captureIdentityLease`)**！若调用方未传 `signal`，`runGeminiCuaTask`（多步 GUI 自动化）或卡死的 `cua-driver` 子进程会导致前端 Promise 无限挂起；且未对返回载荷做 Zod Schema 校验，直接 `return payload as T` (`85`)。
  - `cua-client.ts:35-43,107-115`：`CuaRunInput` 允许从前端请求体明文传递 `apiKey` 与自定义 `endpoint` (`37,39`) 直达 `/api/v1/agent/cua/run`，存在与统一多账号凭据库脱节的旁路传参面。
- **更优替代方案**：为 `getStatus`（5s）、`invokeTool`（30s）、`runTask`（180s）补齐 `AbortSignal.timeout` 与 Zod 响应校验，清理重复的 `AGENT_HOST_DEV_TOKEN` 与未使用的独立函数导出。

### `apps/web/src/services/eval-client.ts`
- **基础画像**：`104 lines` | 桌面端评测工作台（`/api/v1/agent/evals/*`）目录查询、历史运行列表、执行、删除与基线 Diff 客户端 | **状态**：`ACTIVE`（由 `DesktopEvalSettings.tsx` 及 `tests/desktop-eval-settings.test.tsx` 使用）。
- **目录与职责放置审视**：建议归入 `src/services/devtools/eval-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `eval-client.ts:25-31`：`authHeaders()` 无论 `GET` 还是无请求体的 `DELETE` (`72-78`) 均一律附加 `"Content-Type": "application/json"`（无 body 发送 `Content-Type: application/json` 在严格 Fastify/Node 解析器下易引发 `400 FST_ERR_CTP_EMPTY_JSON_BODY`），且硬编码 `"better-me-agent-token"` 兜底而不感知 `sessionAuth`。
  - `eval-client.ts:43-103`：全部 6 个 HTTP 方法均未设置 `AbortSignal.timeout` 兜底，`deleteRun(id)` (`20,72`) 甚至连可选 `signal` 参数都不接受。
- **更优替代方案**：仅在携带 `body` 时设置 `Content-Type: application/json`，接入会话鉴权感知逻辑，并为目录/列表查询（15s）和评测运行（300s）设置明确超时上限。

### `apps/web/src/services/experience-refine-task-client.ts`
- **基础画像**：`131 lines` | 简历经历伴写精修任务（`experience_refine`）多轮补充对话创建、续答与结算客户端 | **状态**：`PARTIAL_DEAD`（`defaultExperienceRefineTaskClient` 被 `ResumeWritingCopilot.tsx` 使用；工厂 `createExperienceRefineTaskClient` [`19`] 仅测试直接导入；注意重导出别名 `ExperienceRefineTaskError` 被生产使用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/experience-refine-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `experience-refine-task-client.ts:86-87`：**空数组非空断言崩溃风险**。`const previous = task.conversation.messages.filter(message => message.role === "user").at(-1)!; const duplicate = previous.content === params.supplement;` —— 若后端存量/异常任务中不存在 `role === "user"` 消息，`previous` 为 `undefined`，`previous.content` 直接抛出未捕获的 `TypeError`。
  - `experience-refine-task-client.ts:42-47`：`listOwnedTasks` 同样漏传 `queryFiltered: true`，每次点击伴写都拉取全账号任务总表。
- **更优替代方案**：将第 `86-87` 行改为 `const previous = ...at(-1); const duplicate = previous?.content === params.supplement;`，并为 `listOwnedTasks` 开启 `queryFiltered: true`。

### `apps/web/src/services/free-chat-task-client.ts`
- **基础画像**：`224 lines` | 连续职业对话及受控契约单轮任务（`free_chat`）追加发送、流式事件旁路监听、中断恢复与历史一致性校验客户端 | **状态**：`PARTIAL_DEAD`（生产 6 处、测试 18 处引用；末尾导出别名 `runFreeChatTask` [`224`] 全仓零外部引用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/free-chat-task-client.ts`；第 `8` 行从 `./acp-client` 导入通用 `streamTaskExecutionEvents` 属于模块归属错位。
- **逐行缺陷、安全、多租户与性能审计**：
  - `free-chat-task-client.ts:52-57`：**长对话 SSE 全量历史重放性能缺陷**。`observeWithStream` 在多轮对话每次 `/answer` 或 `/resume` 后连接 `streamTaskExecutionEvents` 时始终硬编码 `after: 0` (`53`)，未传入当前任务已知的 `latestEventSeq`，导致第 10 轮提问时浏览器仍从第 1 轮第 1 条工具事件开始重收重解析全部历史帧。
  - `free-chat-task-client.ts:26-28,121`：`list()` 未传 `queryFiltered: true`，导致每次发送聊天消息前先拉取全账号所有历史任务（包括其他所有工作区的完整长对话消息体！）再在浏览器内存里查找当前会话。
  - `free-chat-task-client.ts:167-169`：使用 `same(task.conversation.context ?? {}, context ?? {})`（基于 `JSON.stringify`）强制校验完整简历上下文完全不变；只要用户在侧边栏改了一个标点符号，原对话即被硬性封死报错 `"conversation_scope_changed"`，迫使用户频繁重开新对话。
- **更优替代方案**：为 `listOwnedTasks` 启用 `queryFiltered: true`（最好直接通过 `priorId` 走单条 `GET /tasks/:id` 避免列表扫描！）；记录上一轮 `lastExecutionSeq` 传给 `streamTaskExecutionEvents({ after })`；移除未使用的 `runFreeChatTask` 导出。

### `apps/web/src/services/growth-journey-client.ts`
- **基础画像**：`76 lines` | 个人成长旅程（`/api/v1/agent/growth`）来源、列表、详情、创建与命令提交客户端 | **状态**：`PARTIAL_DEAD`（`defaultGrowthJourneyClient` 与 `GrowthJourneyClient` 被 `GrowthJourneyWorkspace.tsx` 使用；`GrowthJourneyClientError` [`17`]、`GrowthJourneyClientOptions` [`21`] 零外部引用，`createGrowthJourneyClient` [`25`] 仅测试引用）。
- **目录与职责放置审视**：结构整洁，但与 `agent-plan-client.ts` 高度同构（近 70% 请求样板代码完全一致），建议归入 `src/services/growth/` 并共享通用认证 JSON 请求基底。
- **逐行缺陷、安全、多租户与性能审计**：
  - `growth-journey-client.ts:32`：硬编码 `"better-me-agent-token"` 兜底令牌。
  - `growth-journey-client.ts:38-39`：非 2xx 时直接把后端机器错误码 `parsed.data.error` 原样塞入面向用户的 `Error.message`。
- **更优替代方案**：与 `agent-plan-client.ts` 抽取共享的 `createAuthenticatedResourceClient` 基底，集中处理 `captureIdentityLease`、`ownerId` 断言、鉴权头与双语错误码映射。

### `apps/web/src/services/inventory-client.ts`
- **基础画像**：`64 lines` | 履历盘点会话（`/api/v1/agent/inventory`）状态读写、画像遗忘命令及单次追问内核任务 `inventoryProbe` | **状态**：`ACTIVE`（由 `App.tsx`、`CareerInventory.tsx`、`InventoryJobCheck.tsx` 使用）。
- **目录与职责放置审视**：建议归入 `src/services/inventory/inventory-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `inventory-client.ts:59-61`：**轮询睡眠未绑定 `AbortSignal` 取消监听**。`while (task.status === "running") { await new Promise(resolve => setTimeout(resolve, 350)); guard(); ... }` 在组件卸载或用户取消后仍需等满 350ms 才唤醒检查 `guard()`，且重复手写了 `agent-task-transport.ts` 已有的 `observeUntilSettled`。
  - `inventory-client.ts:17-18`：除 `409` 外的所有 HTTP 错误（400/401/403/413/500）被一刀切吞并为同一句模糊提示 `"本机盘点服务未接受请求..."`，丢失服务端返回的具体原因。
  - `inventory-client.ts:10-64`：全文件极致压缩无空格排版，降低可维护性。
- **更优替代方案**：`inventoryProbe` 直接复用 `transport.observeUntilSettled(task, signal)`，细化 401/413/429 状态码提示并统一代码格式。

### `apps/web/src/services/iphone-mirror-client.ts`
- **基础画像**：`1104 lines` | macOS iOS Continuity（`ScreenCaptureKit` / `iPhone Mirroring.app`）与 Android `scrcpy` 混合投屏客户端（涵盖环境探测、流票据签发、原生窗口隐藏/恢复、60fps 二进制+控制双向 WebSocket 会话、`getDisplayMedia`/UVC 采集、裁切几何与指针归一化映射、视频帧截图导出） | **状态**：`PARTIAL_DEAD`（仅 `IPhoneMirrorWindow.tsx` 与 `tests/iphone-mirror-window.test.tsx` 引用；多达 15 个具名导出 `MirrorVideoLayout`、`CapturedMirrorFrame`、`DeviceMirrorStreamTicketRequest`、`DeviceMirrorStreamTicketResponse`、`AndroidWifiConnectResponse`、`HideNativeMirrorWindowOptions`、`HideNativeMirrorWindowResponse`、`ShowNativeMirrorWindowResponse`、`MirrorStreamStatusMessage`、`MirrorStreamControlAckMessage`、`MirrorStreamPongMessage`、`MirrorServerMessage`、`PhoneMirrorWsSessionCallbacks`、`detectClientPlatform`、`fetchHostDeviceMirrorStatus` 全仓零外部引用）。
- **目录与职责放置审视**：单个文件混杂了 HTTP 控制面、WebSocket 传输状态机、WebRTC/MediaDevices 媒体流采集、2D 视口裁切数学模型与剪贴板/DOM 下载副作用，且第 `5-16` 行反向依赖 `../vite-env` 获取核心业务契约。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/services/device-mirror/mirror-contracts.ts`（承接原 `18-205` 及 `vite-env.d.ts:3-100` 迁出的跨端投屏协议契约，清理未使用的冗余响应包装类型，目标 `~190` 行）；
  2. `src/services/device-mirror/mirror-host-api.ts`（承接原 `207-558`、`711-797` 的宿主环境探测 `probeMirrorEnvironment`、App 唤起、Android Wi-Fi ADB 配对、流票据申请与原生窗口停靠 API，目标 `~320` 行）；
  3. `src/services/device-mirror/mirror-ws-session.ts`（承接原 `560-709` 的 `resolveMirrorWebSocketUrl` 与 `PhoneMirrorWsSession` 双向二进制/控制流会话类，目标 `~170` 行）；
  4. `src/services/device-mirror/mirror-media-capture.ts`（承接原 `799-940`、`1033-1104` 的 USB UVC 枚举、Electron/Web `getDisplayMedia` 采集与帧截图剪贴板导出，与 `phone-stream-decoder.ts` 合并重复的 PNG 下载工具，目标 `~210` 行）；
  5. `src/services/device-mirror/mirror-geometry.ts`（承接原 `942-1031` 的纯数学布局计算 `computeMirrorVideoLayout` 与指针归一化 `computeNormalizedMirrorPoint`，目标 `~100` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `iphone-mirror-client.ts:769`：**恒真逻辑 Bug (`hostReachable: Boolean(hostStatus) || true`)**！在 Electron 分支 (`747-770`) 中，即使 `agent-host` 完全离线导致 `fetchHostDeviceMirrorStatus` 失败并 `.catch(() => null)` 返回 `null`，第 `769` 行 `Boolean(hostStatus) || true` 依然永远返回 `true`！这会直接欺骗 `IPhoneMirrorWindow` 误以为后端流服务在线并发起必败的 `/stream-ticket` 请求。
  - `iphone-mirror-client.ts:570-633`：**WebSocket 会话脱离多租户 `IdentityLease` 生命周期管控**。`PhoneMirrorWsSession` 建立后不订阅身份切换或恢复空间锁定事件；当账号登出/切换时，物理手机实时画面流和远程触控输入通道不会自动断开。
  - `iphone-mirror-client.ts:610-616`：**`Blob` 二进制帧异步转 `ArrayBuffer` 无序竞态**。`void data.arrayBuffer().then(...)` 并发执行无队列保序，当浏览器或测试桩以 `Blob` 投递连续 H.264 分片时，微任务完成先后不确定会导致 SPS/PPS/IDR 与后续 P 帧乱序喂给解码器，引发花屏或解码器重置。
  - `iphone-mirror-client.ts:669-674,702-704`：心跳仅单向每 15 秒发送 `{ type: "ping" }`，收到 `"pong"` (`702`) 却不更新时间戳也不检测超时断连，半死连接无法自愈。
  - `iphone-mirror-client.ts:447-471`：`hideNativeMirrorWindow` 采用脆弱的三重联合重载参数嗅探，吞掉所有网络与鉴权异常静默返回 `{ ok: false }` (`514-516`)。
  - `iphone-mirror-client.ts:1033-1104`：与 `phone-stream-decoder.ts:297-351` 存在几乎逐行重复的临时 `<a>` PNG 下载与 `ClipboardItem` 写入代码。
- **更优替代方案**：立即修复 `769` 行为 `hostReachable: Boolean(hostStatus)`；在 `PhoneMirrorWsSession` 注入 `captureIdentityLease()` 的 `signal` 自动监听切号关流，并用串行 Promise 链保证 `Blob.arrayBuffer()` 帧序严格单调；按 5 个子模块完成拆解。

### `apps/web/src/services/jd-intake-task-client.ts`
- **基础画像**：`98 lines` | 岗位原文结构化提取任务（`jd_intake`）对账、创建、恢复与轮询结算客户端 | **状态**：`PARTIAL_DEAD`（`defaultJdIntakeTaskClient` 被 `AgentWorkspace.tsx` 使用；类型 `JdIntakeParams` [`10`] 零外部引用，工厂 `createJdIntakeTaskClient` [`24`] 仅测试引用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/jd-intake-task-client.ts`；已正确传入 `queryFiltered: true` (`35`)，是任务客户端中查询过滤较规范的一例。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-intake-task-client.ts:8,36,70-71`：同样依赖键序敏感的 `JSON.stringify(a) === JSON.stringify(b)` 比较 `task.request` 与 `runtimeBinding`。
  - `jd-intake-task-client.ts:84`：依赖底层 400ms 固定间隔 HTTP 轮询等待模型结构化提取完成。
- **更优替代方案**：统一接入键序无关的结构等价比较工具与退避式/SSE 任务观察器。

### `apps/web/src/services/jd-match-task-client.ts`
- **基础画像**：`123 lines` | 岗位匹配分析任务（`jd_match`）简历投影材料打包、任务去重对账、提案审阅确认（`/jd-review`）与完整报告恢复客户端 | **状态**：`ACTIVE`（生产 7 处、测试 5 处引用，全部 3 个具名导出均活跃）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/jd-match-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-match-task-client.ts:12`：在本地再次重复实现了第 3 套 `hash`（SHA-256 + `JSON.stringify`）函数，未直接复用第 `7` 行同源模块 `agent-task-transport.ts` 已经导出的 `sha256Json`。
  - `jd-match-task-client.ts:70-74`：没有调用 `createTaskTransport` 返回的 `observeUntilSettled`，而是手写拷贝了一模一样的 `while (task.status === "running")` 400ms `setTimeout` 轮询循环。
  - `jd-match-task-client.ts:25`：`put(\`experience:\${exp.id}\`, [..., exp.end ?? "至今", ...])` 将中文字符串 `"至今"` 硬编码写入发送给模型的 `sessionClaims` 载荷，在英文简历（`resume.locale === "en"`）分析场景下混入中文标记。
- **更优替代方案**：删除重复的 `hash` 与 `while` 轮询循环，统一调用 `sha256Json` 与 `observeUntilSettled`；`exp.end` 缺省文本根据 `resume.locale` 区分 `"Present"` 与 `"至今"`。

### `apps/web/src/services/jd-ocr-task-client.ts`
- **基础画像**：`160 lines` | 岗位截图多图保序 OCR 识别任务（`jd_ocr`）清单哈希生成、逐张分片上传、启动识别与私有原图回读校验客户端 | **状态**：`PARTIAL_DEAD`（`defaultJdOcrTaskClient`、`ocrManifest`、`JdOcrParams` 生产活跃；`OcrOriginalImage` [`16`] 零外部引用，`createJdOcrTaskClient` [`49`] 仅测试引用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/jd-ocr-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `jd-ocr-task-client.ts:38-42,109-120`：**大图 Base64 DataURL 主线程重复编码与串行上传瓶颈**。`ocrManifest` 对每张原图完整 `dataUrl` 字符串执行 `TextEncoder().encode` + SHA-256 (`39`)，随后 `generate()` (`109-120`) 按顺序逐张串行 `POST /images/:imageId` 发送完整 Base64 字符串；5 张高分长截图在慢速连接下会串行往返 5 次且每次回传并解析整份 `JdOcrTaskSchema`。
  - `jd-ocr-task-client.ts:40`：正则 `/^data:(image\/(?:png|jpeg|webp));base64,/` 未兼容 `image/jpg` 或带参数前缀（如 `data:image/png;charset=utf-8;base64,`），遇到非标准前缀时 `mimeType` 为 `undefined` 并在 `JdOcrRequestSchema.parse` 处抛原始 Zod 异常而非可读业务错误。
- **更优替代方案**：图片上传改用 `Blob` 二进制流或受控并发（`concurrency=2`）上传，并对不支持的 MIME 前缀给出明确的双语 `AgentTaskClientError`。

### `apps/web/src/services/job-search-comparison.ts`
- **基础画像**：`68 lines` | 岗位搜索自然语言临时排序比较器（先请求模型生成受限 JS 排序表达式，再交由 `agent-host` 沙箱执行并逐字核验原文引文） | **状态**：`ACTIVE`（由 `JobSearchConversation.tsx` 与 `tests/job-search-comparison.test.ts` 使用）。
- **目录与职责放置审视**：建议归入 `src/services/jobs/job-search-comparison.ts`；第 `12-25` 行的长段中文 Prompt 工程模板混在前端服务层，导致前端构建包暴露并固化了后端沙箱 `helpers.rankByTerms` 的内部函数签名。
- **逐行缺陷、安全、多租户与性能审计**：
  - `job-search-comparison.ts:13`：仅使用中文正则 `/(?:不同|多种|种类|种数).../` 检测计数意图，英文提问（如 `"sort by number of distinct benefits"`）完全无法命中 `countDifferent` 分支，且整段系统提示词硬编码中文。
  - `job-search-comparison.ts:37-50`：一次比较操作在前端串行发起两跳长链路（第 1 跳 `requestJobSearchModelReply` 走完整 `free_chat` 任务轮询，第 2 跳再发 `/api/v1/agent/job-search/compare` 把 `rows` 全量传给后端沙箱），中间断网需重跑模型调用。
  - `job-search-comparison.ts:48`：硬编码 `"better-me-agent-token"` 兜底令牌。
- **更优替代方案**：将 Prompt 组装与沙箱试算收敛为后端单一原子任务端点，前端仅传 `instruction` 与已授权 `rows` 引用，支持中英双语比较指令。

### `apps/web/src/services/learning-client.ts`
- **基础画像**：`469 lines` | 学习工坊全量客户端（覆盖 PDF/TXT 学习资料导入与字节流 SHA-256 核验、原文选段检索、学习路径 CRUD、本地/云端双轨文档翻译及训练包 `training` 子客户端） | **状态**：`PARTIAL_DEAD`（`defaultLearningClient` 与 `LearningClient` 在 7 个生产文件中活跃；工厂 `createLearningClient` [`30`] 仅测试直接调用）。
- **目录与职责放置审视**：469 行聚合了 `materials`、`paths`、`translations`、`training` 四个独立子资源域，建议拆入 `src/services/learning/` 子目录。
- **逐行缺陷、安全、多租户与性能审计**：
  - `learning-client.ts:33-40` 结合 `probe-cache.ts:59`：**恢复空间锁定 / 会话代次变更下的短时缓存越界**。`readCached` 使用 5,000ms TTL 的 `probe-cache` 缓存 `materials`、`paths`、`translations`、`training`，而 `own()` 与 `captureIdentityLease()` 校验写在 `fetcher` 回调内部 (`98-104`, `208-214`, `283-289`, `430-431`)；当命中 5 秒缓存时，外层调用完全跳过了 `captureIdentityLease().assert()`，若用户刚锁定恢复空间（`principalId` 未变但恢复空间锁已关），缓存仍会直接吐出锁前明文学习列表。
  - `learning-client.ts:136-152`：`importMaterial` 将最大 8 MiB 的 PDF 文件在渲染主线程读入 `Uint8Array`，拼接 8 MiB 单字节字符串并执行 `btoa(encoded)` 再 `JSON.stringify` 发往后端（峰值占用 ~35MB 主线程堆内存）。
  - `learning-client.ts:62`：硬编码 `"better-me-agent-token"` 兜底令牌。
  - `learning-client.ts:200-202,331`：使用 `JSON.stringify(a) === JSON.stringify(b)` 严格校验服务端回执对象与请求对象，一旦服务端字段序列化顺序不同即误判为篡改抛错。
- **更优替代方案**：在 `readCached` 返回给调用方前统一执行一次外部 `captureIdentityLease().assert()`；PDF 原件上传改为二进制 `application/pdf` 请求体 + `X-Request-Id` / `X-Content-SHA256` 请求头，消除 Base64 膨胀。

### `apps/web/src/services/mock-interview-task-client.ts`
- **基础画像**：`183 lines` | 模拟面试攻防对练任务（`mock_interview`）父 JD 任务关联、创建、逐题作答、结束评估与断点恢复客户端 | **状态**：`PARTIAL_DEAD`（`defaultMockInterviewTaskClient`、`MockInterviewTaskClient`、`InterviewTaskParams` 被 `MockInterviewPanel.tsx` 使用；工厂 `createMockInterviewTaskClient` [`37`] 仅测试引用）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/mock-interview-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `mock-interview-task-client.ts:59-64`：`found()` 调用 `listOwnedTasks` **漏传 `queryFiltered: true`**，每次查找、开始对练前均拉取全账号所有任务。
  - `mock-interview-task-client.ts:146-164`：`execute()` 先发一次 `GET /tasks/:id` (`146`) 校验 `fresh.revision === task.revision`，紧接着再发 `POST /tasks/:id/answer`（本身已带 `expectedRevision: task.revision` 乐观锁），每答一题多出一次完全冗余的串行往返 RTT。
- **更优替代方案**：为 `listOwnedTasks` 开启 `queryFiltered: true`；移除 `execute()` 中冗余的前置 `read(task.id)`，直接依赖服务端 `expectedRevision` 原子乐观锁拦截 `409 task_revision_conflict`。

### `apps/web/src/services/native-accounts-client.ts`
- **基础画像**：`403 lines` | 本机 CLI 多账号管理客户端（覆盖 Claude Code / Codex / Gemini CLI 等多槽位创建、切换、删除、OAuth 设备码/授权码登录、API Key 绑定与断开） | **状态**：`PARTIAL_DEAD`（生产 4 处、测试 2 处引用；`NativeAccountsClientError` [`12`]、`NativeApiKeyAuthorizationInput` [`59`] 全仓零外部引用，`createNativeAccountsClient` [`199`] 仅测试直接调用）。
- **目录与职责放置审视**：建议归入 `src/services/accounts/native-accounts-client.ts`，并吸收 `understanding-client.ts:158-183` 中遗留的单槽位原生登录接口。
- **逐行缺陷、安全、多租户与性能审计**：
  - `native-accounts-client.ts:202-206,274-293`：**跨账号 `inflightProviders` 合并未隔离 `ownerId`**。与 `acp-client`、`chatgpt-client` 相同，`inflightProviders` 为闭包级无键单例且复制粘贴了 42 行 `attachCallerSignal` (`142-183`)。
  - `native-accounts-client.ts:116,122`：跨标签页状态变更直接写裸 `window.localStorage.setItem("betterme.native-accounts-state-change", ...)`。
  - `native-accounts-client.ts:226`：硬编码 `"better-me-agent-token"` 兜底令牌。
- **更优替代方案**：并入 `probe-cache.ts` 的身份感知去重机制（已含 `principalId` 与登出清理），删除 `understanding-client.ts` 中的旧版重复路由封装。

### `apps/web/src/services/owned-records.ts`
- **基础画像**：`29 lines` | 按登录 Cookie `ownerId` 隔离的通用键值记录读写客户端（`/api/v1/agent/records/:namespace`） | **状态**：`ACTIVE`（由 `lib/betterme-agent/storage.ts`、`lib/career-coach/storage.ts` 及 `tests/identity-boundary.test.ts` 使用）。
- **目录与职责放置审视**：建议归入 `src/services/storage/owned-records.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `owned-records.ts:22-28`：**吞掉服务端 `revision` 的严重契约缺陷**！第 `22` 行明明从响应体解析出 `{ ownerId, revision, value }`，但第 `26` 行 `load(key)` 只返回 `.value ?? undefined`，第 `27` 行 `save(key, expectedRevision, value)` 完全丢弃返回值！这迫使上游 `betterme-agent/storage.ts` 与 `career-coach/storage.ts` 只能把业务 JSON 内部的自增字段当作 `expectedRevision` 猜测提交，一旦前后端初始修订号或历史导入偏移不一致，就会永久卡在 `409 OwnedRecordConflict` 死锁。
  - `owned-records.ts:11`：在 `createOwnedRecords` 工厂调用瞬间固化 `owner = currentPrincipal()?.id` 与 `assertIdentity = captureIdentity()`，且未暴露 `AbortSignal` 参数。
- **更优替代方案**：将 `load(key)` 返回类型改为 `{ revision: number; value: unknown } | undefined`、`save(...)` 返回 `{ revision: number }`，让存储层基于服务端权威 CAS 版本号推进而非盲猜。

### `apps/web/src/services/phone-stream-decoder.ts`
- **基础画像**：`732 lines` | iOS Continuity / Android `scrcpy` 60fps H.264 Annex-B 裸流解析器、WebCodecs `VideoDecoder` 硬件加速解码管线、无损 4:4:4 PNG 静止帧叠画器与 `<canvas>` 渲染器 | **状态**：`PARTIAL_DEAD`（生产由 `IPhoneMirrorWindow.tsx` 与 `iphone-mirror-client.ts` 引用；7 个导出接口 `ParsedBinaryStreamPacket`、`AnnexBNalUnit`、`AnnexBInspection`、`DecodedFrameDimensions`、`CapturedMirrorCanvasFrame`、`PhoneStreamDecoderStats`、`PhoneStreamDecoderOptions` 全仓零外部引用；4 个底层解析函数 `parseBinaryStreamPacket`、`splitAnnexBNalUnits`、`extractAvcCodecFromSps`、`inspectAnnexBFrame` 仅测试直接调用）。
- **目录与职责放置审视**：与 `iphone-mirror-client.ts` 高度内聚但属于媒体编解码基础设施，不应平铺在顶层 `src/services/`，应归入 `src/services/device-mirror/decoder/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/services/device-mirror/decoder/annexb-parser.ts`（承接原 `7-36`、`72-99`、`108-229` 的 5 字节二进制包头解析、Annex-B 起始码切分、SPS `avc1.PPCCLL` 编解码串提取与 IDR 关键帧检测，目标 `~185` 行）；
  2. `src/services/device-mirror/decoder/canvas-frame-exporter.ts`（承接原 `37-47`、`231-351` 的 `computeCanvasNormalizedPoint`、`encodeCanvasToPngBlob` 与剪贴板/文件导出，合并消除 `iphone-mirror-client.ts:1033-1104` 的重复实现，目标 `~130` 行）；
  3. `src/services/device-mirror/decoder/phone-stream-decoder.ts`（承接原 `49-70`、`100-106`、`353-732` 的 `PhoneStreamDecoder` WebCodecs 生命周期、关键帧门禁、背压丢帧与无损 PNG 合成类，目标 `~360` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `phone-stream-decoder.ts:592-596`：**异常 PTS 包导致单调时钟永久漂移 Bug**。当收到一个偶发乱序或异常偏大的 `ptsMs`（例如 `uint32` 回绕或服务端重连时间戳跳变）后，`this.lastTimestampUs` 被拉高至极大值；此后所有正常帧均触发 `timestampUs <= this.lastTimestampUs` 分支被强行累加 `+16_667`us，直到手动 `reset()` 前时间戳彻底脱离真实采集时钟。
  - `phone-stream-decoder.ts:528-531,662-670`：当手机横竖屏旋转触发 SPS 档位变化（`configChanged === true`）重新调用 `this.decoder.configure(...)` 时，未重置 `this.lastTimestampUs`，且未先隔离尚未排空的旧分辨率解码帧回调。
  - `phone-stream-decoder.ts:142-178`：`splitAnnexBNalUnits` 对每帧（60fps）分配新对象数组 `startPositions` 与 `units`；在 1080p60 高码率流下每秒产生数百个短生命周期数组对象增加年轻代 GC 压力。
- **更优替代方案**：对异常跳变的 `ptsMs`（如单步跃迁 `> 5_000ms`）重置基准 `lastTimestampUs`；横竖屏重配解码器时递增 `frameSequence` 丢弃旧代异步帧；按上述 3 文件完成职责拆分。

### `apps/web/src/services/phone-use-client.ts`
- **基础画像**：`1749 lines` | **Batch 5 最大单文件**——手机投屏 GUI Agent 全套客户端（涵盖平台/屏幕状态枚举与双语描述、手机 OCR 观察、招聘 App 自动发现/启动/搜索、点击/滑动/输入/按键控制、多屏自动滚动采集会话控制，以及跨 `job-service` 预览+乐观锁分批导入管线） | **状态**：`PARTIAL_DEAD`（仅被 `PhoneUseCollectorDrawer.tsx` 1 个生产组件及 `tests/phone-use-collector.test.tsx` 引用；多达 15 个导出类型 `PhonePlatformOption`、`PhoneObserveRequest`、`PhoneAppDiscoveryRequest`、`PhoneAppLaunchRequest`、`PhoneAppSearchRequest`、`PhoneTapRequest`、`PhoneTapResponse`、`PhoneSwipeRequest`、`PhoneActionResponse`、`StartPhoneCollectionRequest`、`PhoneCapturedCardPayload`、`PhoneCardsPreviewResponse`、`PhoneCardsImportReceipt`、`PreviewAndImportPhoneJobsOptions`、`PreviewAndImportPhoneJobsResult` 全仓零外部引用；另有 6 个导出函数 `searchPhoneJobs`、`tapPhoneScreen`、`swipePhoneScreen`、`typePhoneText`、`pressPhoneKey`、`toPhoneCapturedCardPayload` 仅测试直接调用；且存在 `getPhoneUseStatus = fetchPhoneUseStatus` [`934`]、`startPhoneCollect = startPhoneCollection` [`1300`] 冗余同义别名）。
- **目录与职责放置审视**：**典型巨石客户端 + 反向依赖污染**。单个 1,749 行文件同时连接 `agent-host`（`/api/v1/agent/phone-use/*`）和 `job-service`（`/api/v1/jobs/phone-cards/*`），并向上跨层引用 `../components/atlas/*` (`2-4`)。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/services/phone-use/phone-use-contracts.ts`（承接原 `10-387` 的平台定义、屏幕状态机、采集会话与导入回执契约，下沉核心类型至 `@better-me/agent-contracts` 并删除未使用的冗余请求包装接口，目标 `~260` 行）；
  2. `src/services/phone-use/phone-use-normalizers.ts`（承接原 `403-500`、`531-884` 的屏幕状态/门禁/岗位卡片清洗归一化与双语状态描述函数 `describePhoneScreenState` 等，目标 `~340` 行）；
  3. `src/services/phone-use/phone-use-agent-client.ts`（承接原 `886-1400` 的 `agent-host` 侧状态探测、画面观察、App 发现/启动/搜索与采集会话启停控制 API，统一别名，目标 `~350` 行）；
  4. `src/services/phone-use/phone-cards-import-client.ts`（承接原 `1402-1749` 的 `job-service` 连接解析、版本读取与 50 条分片预览导入管线，将 `../components/atlas/*` 连接辅助函数下沉至 `src/lib/job-service-connection.ts` 解除反向依赖，目标 `~280` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `phone-use-client.ts:501-529,996,1053,1114,1268`：**未授权静默读取并外发第三方云端 `apiKey`（高危隐私/安全越界）**！`readOptionalVisionModelSettings()` 直接读取 `privateStorage.getItem("better-me:llm-config")` (`504`) 中的明文 `apiKey` 和 `baseUrl`，在用户未做任何“允许将当前手机屏幕画面与 API Key 发送至外部视觉模型”单次确认的情况下，随 `discoverPhoneApps`、`launchPhoneApp`、`searchPhoneJobs`、`startPhoneCollection` 自动附带发送，且与新版多账号模型选择器和隐私禁云边界完全脱节。
  - `phone-use-client.ts:1481-1524,1612-1749`：**岗位导入管线绕过 `ownedFetch` 与 `IdentityLease`**。`callJobServiceJson` 直接调用裸 `options.fetcher` (`1498`)，在 `previewAndImportPhoneJobs` 的多平台 50 条分批写入循环 (`1656-1739`) 中既无租约捕获也无每批切号守卫；且 `389,1457` 硬编码静态令牌 `DEFAULT_DEV_JOB_TOKEN = "better-me-dev-job-token-0123456789abcdef"`。
  - `phone-use-client.ts:1549-1566`：**灾难级性能退化兜底**。`readJobServiceRevision` 在轻量状态接口未返回版本号时，竟然在 `1551` 行发起 `GET /api/v1/dataset/export` **全量导出整个岗位数据库 JSON** 到浏览器内存，只为读取顶层一个整数 `data.revision` (`1557`)；若仍失败则静默返回 `0` (`1566`) 触发后续必败的 `stale-version` 重试。
  - `phone-use-client.ts:403-414,829-834`：`normalizeGateReason` 将任何未知的暂停原因一律默认归类为 `"captcha"` (`413`, `831`)，会把网络异常或权限弹窗误导展示为“滑块或图形验证码”。
- **更优替代方案**：彻底移除 `readOptionalVisionModelSettings()` 的静默 `privateStorage` 偷读，改由抽屉 UI 显式传入经用户确认的模型运行时绑定；`readJobServiceRevision` 改调轻量 `/healthz` 或 `HEAD` 元数据接口，严禁拉取 `/dataset/export` 全库快照；按 4 模块完成拆解。

### `apps/web/src/services/probe-cache.ts`
- **基础画像**：`130 lines` | 按登录主体（`principalId`）与宿主源站隔离的只读探测请求并发去重与短时 TTL 内存缓存器 | **状态**：`PARTIAL_DEAD`（生产 7 处引用；`clearProbeCache` [`127`] 仅测试直接导入，生产仅靠内部事件回调触发）。
- **目录与职责放置审视**：通用传输基础设施，设计意图优秀（有效消除切页时的 `ERR_ABORTED` 探测风暴），建议归入 `src/services/core/probe-cache.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `probe-cache.ts:24-30,59`：**漏听恢复空间锁定与跨标签页登出事件**。`bindSignOutReset()` 仅监听同窗口自定义事件 `"betterme:before-sign-out"` (`27`)，未监听恢复空间锁定事件或跨标签页 `storage` 身份变更；且 `buildProbeCacheKey` (`59`) 仅拼入 `currentPrincipal()?.id ?? "anon"` 而未拼入会话代次（generation）或恢复锁状态，在 2.5s–15s TTL 窗口内存在锁屏后短暂读到锁前缓存对象的窗口。
  - `probe-cache.ts:9,99-101`：`resolved` Map 从不主动清理已过期条目（特别是 `system:proxy:${getNetworkSettingsRevision()}` 这类随修订号递增动态拼装的 key），长期运行会残留历史快照引用。
- **更优替代方案**：在 `buildProbeCacheKey` 中纳入 `identityGeneration`（来自 `lib/identity.ts`），并在 `resolved.set` 时附带简易惰性过期清扫或容量上限（如 `maxEntries = 64`）。

### `apps/web/src/services/project-task-client.ts`
- **基础画像**：`57 lines` | 项目深度理解任务（`project_understanding`）会话视图投影器与目录授权/撤销/公开上下文重建客户端 | **状态**：`PARTIAL_DEAD`（由 `understanding-client.ts` 调用；纯函数 `projectSessionView` [`11`] 仅测试直接导入）。
- **目录与职责放置审视**：建议归入 `src/services/tasks/project-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `project-task-client.ts:8`：又双叒局部手写了一份 `hash`（`crypto.subtle.digest` + `JSON.stringify`），未复用第 `3` 行已导入模块 `agent-task-transport.ts` 的 `sha256Json`。
  - `project-task-client.ts:24-27`：`create()` 直接 `request("")` 拉取全账号所有任务再过滤 `project_understanding`，未走服务端查询参数过滤。
  - `project-task-client.ts:44-50`：`grant`、`grantRemote`、`revoke`、`rebuildPublicContext`、`checkGrantLatest` 每次写操作前都串行多发一次 `await read(id, signal)` 获取最新 `revision`，未直接复用前端当前已持有的 `session.revision`。
- **更优替代方案**：复用 `sha256Json` 与 `listOwnedTasks({ queryFiltered: true })`；写方法允许调用方传入当前展示的 `expectedRevision` 以减少一半串行请求并防止盲目覆盖他处刚产生的变更。

### `apps/web/src/services/sandbox-build-client.ts`
- **基础画像**：`956 lines` | 沙箱微应用预设模板库（内置 Offer 背调决胜台、STAR 双语提词器、五险一金个税精算器、外企 RSU/ESOP 期权测算器共 4 套完整内联 HTML/CSS/JS 应用）及宿主校验构建客户端（`/api/v1/agent/sandbox/build`） | **状态**：`PARTIAL_DEAD`（由 `AutopilotStudioWorkspace.tsx`、`MicroAppPermissionModal.tsx` 及 4 个前后端测试引用；`SandboxVerificationResult` [`28`]、`MicroAppTemplate` [`41`] 无外部具名引用）。
- **目录与职责放置审视**：**严重源码与通信耦合**。`sandbox-build-client.ts` 真正的客户端构建与回执校验逻辑仅有约 170 行（`1-55`、`844-956`），中间 **786 行（`56-842`）全部是硬编码在 TS 字符串字面量里的原生 DOM/CSS/JS 微应用源码**，既失去语法高亮/类型检查/Lint 保护，又拖累主包体积。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/services/sandbox/sandbox-build-client.ts`（仅保留原 `1-55`、`844-956` 的 `buildSandboxedMicroApp`、`presetCanRun`、`openReviewedPreset` 与 Zod 回执校验，目标 `~175` 行）；
  2. `src/micro-apps/presets/offer-backcheck-radar.preset.ts`（抽离原 `57-317` 模板，按需动态 `import()` 加载，目标 `~265` 行）；
  3. `src/micro-apps/presets/star-prompter.preset.ts`（抽离原 `319-525` 模板，目标 `~210` 行）；
  4. `src/micro-apps/presets/tax-fund-calculator.preset.ts`（抽离原 `527-679` 模板，目标 `~155` 行）；
  5. `src/micro-apps/presets/equity-options-calculator.preset.ts`（抽离原 `681-841` 模板，目标 `~165` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `sandbox-build-client.ts:130-165,577-638,760-768` 与 `lib/compensation-economics.ts`：**核心税率与社保上下限常数四重硬编码漂移**。中国 7 级累进个税表、年终奖计税表以及上海社保基数上下限（`36921` / `7384`）在同一个仓库内被手写复制了 4 遍，且无年份版本标识，每年 7 月社保基数调整时极易出现主界面与沙箱微应用算出的税后净额不一致。
  - `sandbox-build-client.ts:234-243,252-264,311,469-480,504-508,519,651-665,673,821-825,835`：**沙箱内 `postMessage` 缺少来源校验与通配符广播**。全部 4 套微应用向父窗口发送含薪资/Offer 决策的 RPC 消息时均使用 `parent.postMessage(..., '*')`；接收 `ui/initialize` 时未校验 `ev.source === window.parent`（且 `821-825` 连 `jsonrpc === '2.0'` 都未校验）。
  - `sandbox-build-client.ts:496-498`：`star-prompter` 内置计时器 `setInterval` 在沙箱页卸载时无清理逻辑；且 `923` 行 `buildSandboxedMicroApp` 不支持外部传入 `AbortSignal` 取消构建请求。
- **更优替代方案**：将 4 套预设微应用拆分为独立按需加载预设包（使用真实 `.ts`/`.css` 文件经构建期 `?raw` 导入以恢复静态检查），抽离单一权威税率常量源并在初始化时随 `ui/initialize` 注入，补充 `ev.source === window.parent` 守卫。

### `apps/web/src/services/sandbox-coding-client.ts`
- **基础画像**：`86 lines` | 本机受控算法/函数沙箱编码实验台客户端（`/api/v1/agent/sandbox/coding/tasks`），含深度有界纯 JSON 递归校验与验收用例完整性精炼检查 | **状态**：`ACTIVE`（由 `SandboxCodingLab.tsx` 及 2 个测试全部使用）。
- **目录与职责放置审视**：安全性校验设计相当严谨（限制原型链、最大深度 20、节点数 8192、禁止 `cloud` 模型名），建议归入 `src/services/sandbox/sandbox-coding-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `sandbox-coding-client.ts:81-85`：`create`、`step`（超时高达 `310_000`ms = 5 分 10 秒！见第 `60` 行）、`run`、`pause` 四个长耗时变更方法均未接受可选 `signal?: AbortSignal` 参数，组件卸载或用户切走时无法在客户端主动中止挂起长达 5 分钟的 `/step` HTTP 连接。
  - `sandbox-coding-client.ts:62`：硬编码 `"better-me-agent-token"` 兜底令牌。
- **更优替代方案**：为 `create`、`step`、`run`、`pause` 补齐 `signal?: AbortSignal` 透传并去除硬编码默认令牌。

### `apps/web/src/services/sources-client.ts`
- **基础画像**：`122 lines` | 外部知识来源库、平台只读凭据与受信内网实例注册表客户端（`/api/v1/agent/sources/*`） | **状态**：`PARTIAL_DEAD`（`sourcesClient` 在 3 个生产组件中活跃；导出错误类 `SourcesClientError` [`20`] 无外部具名引用）。
- **目录与职责放置审视**：建议归入 `src/services/sources/sources-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `sources-client.ts:46-50`：对 `GET` 与无请求体的 `DELETE`（`removeLibraryItem` `100`、`removeCredential` `110`、`removeInstance` `120`）一律附加 `"Content-Type": "application/json"` 头，且第 `48` 行硬编码 `"better-me-agent-token"` 兜底令牌。
- **更优替代方案**：仅在 `body !== undefined` 时附带 `Content-Type: application/json`，统一走会话感知鉴权辅助函数。

### `apps/web/src/services/studio-analysis-task-client.ts`
- **基础画像**：`90 lines` | Career Studio 单次有界模型分析任务（`studio_analysis`）创建、启动、轮询与 `/analysis/current` 结果二次核验客户端 | **状态**：`ACTIVE`（由 `career-studio-client.ts` 与 `tests/studio-analysis-http.test.ts` 使用）。
- **目录与职责放置审视**：作为 `career-studio-client.ts` 的内部委托客户端，建议归入 `src/services/career-studio/studio-analysis-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `studio-analysis-task-client.ts:28`：`transport.listOwnedTasks({ kind: "studio_analysis", workspaceKey, signal })` **漏传 `queryFiltered: true`**，每次架构追问或排版重写都拉取全账号所有任务。
  - `studio-analysis-task-client.ts:72,80`：`observeUntilSettled` 刚在 `72` 行通过 `GET /tasks/:id` 拿到 `status === "completed"` 的完整任务，第 `80` 行又立即串行发一次 `GET /tasks/:id/analysis/current` 再拉一遍，增加一次额外 RTT。
- **更优替代方案**：传入 `queryFiltered: true`；若 `/tasks/:id` 已含完整核验字段则合并省去二次回读，或直接在结算读取时请求 `/analysis/current`。

### `apps/web/src/services/studio-committee-task-client.ts`
- **基础画像**：`71 lines` | Career Studio 多角色委员会审查任务（`studio_committee`）创建、派送、暂停、恢复与操作视图转换客户端 | **状态**：`ACTIVE`（由 `career-studio-client.ts` 调用，当前直接单测引用为 0，仅经 `tests/studio-committee-http.test.ts` 间接覆盖）。
- **目录与职责放置审视**：建议归入 `src/services/career-studio/studio-committee-task-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `studio-committee-task-client.ts:40-43`：直接手写 `transport.request("", undefined, signal)` 拉取全量任务表再在客户端过滤 `studio_committee`，既未复用 `transport.listOwnedTasks` 也未启用服务端查询过滤。
  - `studio-committee-task-client.ts:49-50`：再次手写内联 `crypto.subtle.digest("SHA-256", ...)` 十六进制转换，未复用 `agent-task-transport.ts` 导出的 `sha256Json`。
  - `studio-committee-task-client.ts:64`：`pause()` 先 `await transport.read(id)` 检查一次，再调 `await transport.pause(id)`（其内部第 `273` 行又会再 `await read(id)` 一次！），单次暂停产生 2 次 `GET` + 1 次 `POST`。
- **更优替代方案**：统一复用 `listOwnedTasks({ queryFiltered: true })` 与 `sha256Json`，消除 `pause()` 中的双重前置读取。

### `apps/web/src/services/system-status-client.ts`
- **基础画像**：`711 lines` | 桌面灵动岛（Dynamic Island）、桌面小组件与模型选择器共享的全系统健康状态、代理探测、CLI/Vork 引擎状态、模型计费目录清洗及账户日预算/Token 用量遥测客户端 | **状态**：`PARTIAL_DEAD`（生产 6 处、测试 3 处引用；导出类型 `StatusInspectorData` [`14`]、`ProviderDailyUsage` [`80`] 无外部直接具名引用）。
- **目录与职责放置审视**：将“服务健康探针（Host / JobService / Proxy / CLI / Vork）”与“LLM 价格表指纹计算 + Token 账单统计（`408-687`）”耦合在同一个 711 行文件中，且第 `6` 行跨层引用 `../components/atlas/dev-index-bootstrap`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/services/telemetry/system-health-probes.ts`（承接原 `12-50`、`126-406`、`689-698` 的 `fetchHostHealth`、`fetchJobServiceHealth`、`fetchProxyStatus`、`fetchEngineStatus` 与 `worstHealth` 聚合，目标 `~290` 行）；
  2. `src/services/telemetry/pricing-sanitizer.ts`（承接原 `408-541` 的模型计费目录 Zod 清洗、FNV-1a 指纹缓存 `computePricingFingerprint` 与 `refreshAgentPricing`，目标 `~150` 行）；
  3. `src/services/telemetry/model-usage-client.ts`（承接原 `52-125`、`543-687`、`700-711` 的 `fetchUsage`、日预算解析 `AccountBudgetSnapshot`、`modelStatus` 与 Token/时长格式化工具，目标 `~250` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `system-status-client.ts:198-201`：**裸调全局 `fetch` 脱离身份守卫**。`fetchJobServiceHealthUncached` 直接使用全局 `fetch(healthUrl, ...)` 而非 `ownedFetch`。
  - `system-status-client.ts:500-525`：模块级可变单例 `cachedSanitizedPricing` 未绑定 `principalId` 也未在登出时清理，而 `pricingRate` 允许包含 `"user_override"` (`418`) 用户自定义费率覆盖项，多账号切换且恰好指纹碰撞或同长度未变时缺乏租户隔离意识（虽指纹含价格数值降低了碰撞概率，但仍属全局跨会话残留状态）。
  - `system-status-client.ts:135-138,163-171,183,190,206,215,223,231,238,246,262-265,282-286,300-304,316-320,332-335,348-351,380-383,389-393,660-684`：**全文件近 40 处状态标签与诊断详情硬编码中文**（无 `locale` / `t()` 参数），导致英文界面下灵动岛和系统状态卡片混显中文。
  - `system-status-client.ts:122,531`：`refreshAgentPricing` 未判断 `sessionAuth === true` 即无条件携带静态默认 `Bearer better-me-agent-token`（与同文件第 `550` 行 `fetchUsageUncached` 的判断逻辑不一致）。
- **更优替代方案**：将 UI 展示文案改为返回结构化状态码由消费层 `t()` 本地化；统一 `refreshAgentPricing` 与 `fetchUsageUncached` 的会话鉴权逻辑；按上述 3 文件完成拆分。

### `apps/web/src/services/task-output-client.ts`
- **基础画像**：`43 lines` | 任务超长原始输出产物（`/api/v1/agent/tasks/:taskId/outputs/:outputId`）只读下载、字节数/SHA-256 完整性核验与严格 UTF-8 解码客户端 | **状态**：`PARTIAL_DEAD`（`defaultTaskOutputClient`、`TaskOutputSource`、`VerifiedTaskOutput` 被 `TaskOutputArtifacts.tsx` 使用；工厂 `createTaskOutputClient` [`11`] 仅测试直接调用）。
- **目录与职责放置审视**：安全边界与完整性核验非常扎实（包括保留 UTF-8 BOM 以匹配 SHA-256 摘要），建议归入 `src/services/tasks/task-output-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `task-output-client.ts:21`：硬编码 `"better-me-agent-token"` 兜底令牌，未感知 `sessionAuth`。
  - `task-output-client.ts:8`：`issue(code)` 对所有不同故障（404 找不到、类型错误、长度不符、哈希篡改、UTF-8 损坏）均向用户展示完全相同的笼统中文句子，掩盖了 `code` 区分度。
- **更优替代方案**：根据错误码提供精确的双语故障原因说明并接入统一鉴权头辅助函数。

### `apps/web/src/services/understanding-client.ts`
- **基础画像**：`192 lines` | 项目理解会话门面客户端、全局 `UnderstandingRuntime` 5 分支联合类型定义，以及本机原生运行时能力查询与旧版单槽位登录接口 | **状态**：`PARTIAL_DEAD`（生产 23 处、测试 19 处高频引用——多数文件仅为了导入 `UnderstandingRuntime` 类型而依赖此客户端文件！`NativeApiAuthorization` [`25`] 与 `createUnderstandingClient` [`90`] 仅测试直接导入）。
- **目录与职责放置审视**：**核心类型耦合热点**。全仓 20+ 个与“项目理解”完全无关的模块（如 `career-task-client`、`coach-guidance`、`jd-match`、`mock-interview`、`free-chat`）都不得不 `import { UnderstandingRuntime } from "./understanding-client"`，只因全局模型运行时联合类型定义在此处而非 `@better-me/agent-contracts`。此外第 `158-183` 行的单槽位 `/native/:id/login` 接口已被多槽位 `native-accounts-client.ts` 取代。
- **逐行缺陷、安全、多租户与性能审计**：
  - `understanding-client.ts:20`：**Zod `.refine()` 内未捕获 `new URL(value)` 异常导致 `safeParse` 直接崩溃 Bug**！对比 `native-accounts-client.ts:29-43` 使用了 `try { const url = new URL(value); ... } catch { return false; }`，此处第 `20` 行直接写 `refine(value => { const url = new URL(value); ... })` 无 `try/catch`；一旦后端返回非合法 URL 字符串，第 `133` 行的 `schema.safeParse(payload)` 会直接抛出未捕获的原生 `TypeError: Invalid URL` 击穿错误处理链！
  - `understanding-client.ts:140-149`：仍保留非 `ct_` 前缀的旧版 `/api/v1/agent/understanding/sessions/:id` 读写分支，与 `project-task-client.ts` 双轨并存。
- **更优替代方案**：将 `UnderstandingRuntime` 与 `understandingModelRuntime` 上移至 `@better-me/agent-contracts`（解除 20+ 个客户端对本文件的伪依赖）；修复第 `20` 行 `new URL` 缺失 `try/catch` 的崩溃隐患，或直接淘汰第 `158-183` 行旧版单槽位原生登录接口。

### `apps/web/src/services/vork-client.ts`
- **基础画像**：`103 lines` | Vork 3D 硬件渲染引擎状态探测与徽章/场景渲染触发客户端（`/api/v1/agent/vork/*`） | **状态**：`ACTIVE`（由 `VorkStudioCard.tsx`、`iphone-mirror-client.ts`、`phone-use-client.ts`、`system-status-client.ts` 引用，但 `test_ref_count: 0` 缺少直接单元测试）。
- **目录与职责放置审视**：`AGENT_HOST_DEV_TOKEN` 定义在此处 (`5`) 导致毫不相干的手机投屏客户端（`iphone-mirror-client.ts:3`、`phone-use-client.ts:8`）为了拿一个开发态常量而跨业务域依赖 3D 渲染客户端 `vork-client.ts`！
- **逐行缺陷、安全、多租户与性能审计**：
  - `vork-client.ts:66-103`：`triggerVorkRender` 完全缺失 `AbortSignal` 参数与 `AbortSignal.timeout` 超时保护（GPU 路径追踪渲染挂起时无法取消），且未执行 `captureIdentityLease()` 校验。
  - `vork-client.ts:93-100`：手写第 3 份 `atob` + 逐字节 `charCodeAt` 转 `Blob` 循环（与 `phone-stream-decoder.ts:264-275` 完全重复），且写死 MIME 为 `"image/png"` 忽略 `dataUrl` 头部实际类型。
- **更优替代方案**：将鉴权辅助逻辑收归 `lib/runtime-connection.ts`（并废除生产包中的硬编码开发 token），为 `triggerVorkRender` 增加 `signal` 与超时上限，补充单元测试。

---

## Batch 6 阶段总结：前端核心基础设施、多租户存储与运行时状态库 (`src/lib/*`)

1. **目录拓扑失控与五层职责混装（`141` 个分配文件 / `19,780` 行，`src/lib/` 根目录平铺 ~`136` 个条目）**：
   - 除 `architecture-lab/`、`betterme-agent/`、`career-coach/`、`layout-compiler/`、`skill-constellation/` 5 个子目录保持了较清晰的领域内聚外，`src/lib/` 根目录已退化为无边界的“万能倾倒区”，混装了 5 类截然不同的架构层：
     - **误置的 HTTP/SSE 通信客户端（8 处）**：`background-enrichment-client.ts`、`jd-import.ts`、`local-bridge-client.ts`、`network-settings.ts`、`platform-search-client.ts`、`real-chrome-client.ts`、`recovery.ts`、`recruitment-accounts-client.ts` 直接封装 `fetch` 端点调用，理应迁入 `src/services/` 并统一接入 `ownedFetch` 与 `IdentityLease`。
     - **跨前后端/桌面端边界倒置契约（6 处）**：`jd-capture-diagnostics.ts`、`jd-errors.ts`、`jd-source.ts`、`jd-start-request.ts`、`jd-verification-network.ts` 被 `apps/web/server/*` 乃至 `apps/desktop` 反向依赖；而 `job-search-types.ts` 在 `apps/web/src/` 内**零引用**，仅被服务端 `apps/web/server/jd-search-capture.ts` 引用，属典型的前后端包边界倒置，应下沉至 `@better-me/source-adapters` 或共享协议包。
     - **反向耦合 UI 组件与壳层的业务装配文件（9 处）**：`command-palette-items.tsx`、`use-career-task-bridge.ts`（486 行巨型 Hook）、`desktop-live-telemetry.ts`、`first-run-guide-loader.ts`、`job-search-intent.ts`、`micro-app-registry.ts`、`platform-search-client.ts`、`useDocumentPersistence.ts`、`skill-constellation/cesium-scene.ts` 反向 import `../components/*` 或 `../app-shell/*`，打破了 `components -> services -> lib` 的单向依赖原则。
     - **大体量静态媒体/Prompt/壁纸字典（3 处）**：`pet-media-store.ts`（523 行，含大量《喜羊羊》慢羊羊 IP Prompt 文本）、`preset-wallpapers.ts`（418 行）、`agent-tutorial.ts` 驻留核心库路径，应拆入 `src/data/` 按需动态加载。
     - **零生产引用死文件与仅测试/实验室文件（6 处）**：经全仓 `rg` 核验，`cn.ts`（`prod=0, test=0`）与 `writing-grounding.ts`（`prod=0, test=0`）全仓零引用；`chatgpt-writing.ts`（调用已废弃 410 接口 `client.respond`）与 `reviewed-writing-export.ts` 仅测试引用（`TEST_ONLY`）；`career-coach/model.ts`（及仅被其引用的 `career-coach/output-schema.ts`）仅用于单测与 UI Lab（`UI_LAB_ONLY`）。
   - **重组目标结构**：建议收敛为 `src/lib/identity-storage/`（身份租约与多租户存储）、`src/lib/os-shell/`（窗口、壁纸、快捷键、事件总线）、`src/lib/perf/`（拆解后的监控与自愈）、`src/lib/document/`（解析、排版与持久化），并将求职/简历专属逻辑归入 `src/features/career/*`。
2. **多租户隔离（`privateStorage` / `ownerDatabase` / `IdentityLease`）系统性击穿**：
   - **全局 `window.localStorage` 跨账号串租（9 处）**：`local-privacy-guard.ts:22,27,36` 将用户保密的 NDA 客户敏感词脱敏规则直接写入未分桶全局键 `betterme:local-sensitive-terms:v1`，导致同机账号 B 可直接读取账号 A 的保密客户名单；`ui-preferences.tsx:52,106,259`、`shortcuts.ts:48,212,230`、`agent-tutorial.ts:57-61`、`desktop-minimize-effect.ts:26,38`、`perf-monitor.ts:362,715`、`perf-remediation.ts:125,145`（会将账号 A 保存的毛玻璃快照 `savedVisuals` 错误恢复到账号 B！）、`useDocumentPersistence.ts:36,218` 均绕过了 `privateStorage`。
   - **全局 IndexedDB 跨账号泄露与句柄泄漏（4 处）**：`desktop-wallpaper.ts:164,177,191`（`betterme-desktop-wallpaper`）与 `pet-media-store.ts:372,391`（`betterme-pet-media-v1`，且每次操作打开 `IDBDatabase` 后从不 `db.close()`，并用 `store.getAll()` 全表读取最高 24MB 视频 Blob）未使用 `ownerDatabase(...)`；`betterme-agent/storage.ts:102` 与 `career-coach/storage.ts:51` 在未登录态同样共享全局库且 `career-coach/storage.ts:52-57` 超时后遗留未关闭连接。
   - **登录/切号生命周期悬空与死锁（8 处）**：
     - `identity.ts:166-194`：请求合并缓存 `summaryGetInFlight` 仅绑定登录周期 `lifetime.signal` 而丢弃首个调用方的 15s 超时 `init.signal`，一旦底层连接挂起，后续整个登录周期内的任务列表读取将永久死锁在同一悬空 Promise 上；
     - `agent-routing.tsx:63-94`：`useEffect` 依赖仅 `[client, deferInitialProbe]`，未登录首屏因 `!currentPrincipal()` 提前 return 后，用户完成登录也不会重新触发探测，导致路由策略永久 `blocked`；
     - `star-hud-bridge.ts:150-160`：`useStarHudSession` 仅在首次挂载捕获一次 `captureIdentityLease()`，账号切换后新账号退出登录不再触发 `clearStarHudSession()`，导致前任/继任账号的 STAR 面试提词器原生置顶悬浮窗跨账号残留；
     - `betterme-agent/react.tsx:15`、`career-coach/use-career-coach.ts:52`、`local-agent-runtime.tsx:8-10,51`、`use-system-status.ts:32-35`、`micro-app-registry.ts:384-394` 均存在切号不刷新仓库或 SWR 缓存串号问题。
3. **协议漂移、事实真实性护栏违背与核心算法缺陷**：
   - **会话恢复严格 Schema 漂移崩溃**：`advisor-recovery.ts:44-58` 的 `RecoveryMessageSchema` 使用 `.strict()` 且仅枚举 8 种旧 `actions.type`，漏掉了 `services/agent-client.ts:91-125` 新增的 `"resume_refactor_plan"`、`claimOwnership`、`companionInterviewNote`、`targetPageBudget`、`headlineProposal`、`modules`，一旦顾问返回新结构即触发整份恢复记录解析失败。
   - **违背 `CONTEXT.md` 反编造/反夸大铁律**：`boutique-outreach-advisor.ts:121,123-125` 注释宣称 `"Never fabricates claims"`，但对所有 `locale !== "en"` 的中文简历用户无视真实亮点，强行输出作者个人“跨国工业/半导体客户现场交付”英文自荐话术；`inline-writing-actions.ts:50,52,62` 将“负责”直接替换为“主导实现 / Owned and delivered”。
   - **模型配置、税率与正则逻辑缺陷**：`llm-config.ts:3,16` 的 `new URL(config.baseUrl)` 无 `try/catch`，且默认模型 `"gemini-3.1-flash-lite"` 被 `model-image-capability.ts:24`（`3-` 而非 `3.`）误判为图片能力 `"unknown"`；`compensation-economics.ts:250` 与 `services/sandbox-build-client.ts:764` 对 RSU 个税计税表不一致；`job-search-synonyms.ts:41` `exactAliases.slice(1)` 下标错位并混入个人“上位机/工控”词组；`layout-compiler/protection.ts:13-15` 对单字“不/仅/只/约”做双向词频与顺序强锁，误杀正常中文缩行重写。

---

### `apps/web/src/lib/advisor-recovery.ts`
- **基础画像**：175 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 1 处；未外部引用导出：`RecoveryJobSchema`、`RecoveryReferenceSchema`、`RecoveryImageSchema`、`RecoveryMessageSchema`） | 角色：AI 顾问工作区草稿与对话历史的本地恢复 Schema 清洗器。
- **目录与职责放置审视**：属于顾问对话特性，且与 `services/agent-client.ts` 的 `ChatMessage` 结构强耦合，应下沉至 `src/features/advisor/` 或与 `ChatMessageSchema` 共用同一 `@better-me/agent-contracts` 定义。
- **逐行缺陷、安全、多租户与性能审计**：
  - **严重协议漂移导致恢复崩溃**（`44-58` 对照 `services/agent-client.ts:91-125`）：`RecoveryMessageSchema`（`41-58`）启用了 `.strict()`（`58`），但 `actions[].type`（`44`）仅允许 8 个旧枚举，遗漏了 `"resume_refactor_plan"` 以及消息顶层的 `claimOwnership`、`companionInterviewNote`、`targetPageBudget`、`headlineProposal`、`modules` 字段；只要助手消息包含上述任一新字段，`AdvisorRecoverySchema` 解析即整体抛错，触发 `useWorkspaceRecovery` 的恢复损坏封锁！
  - `RecoveryJobSchema`（`13`）、`RecoveryReferenceSchema`（`15`）、`RecoveryImageSchema`（`16`）、`RecoveryMessageSchema`（`41`）仅文件内部使用，无需导出。
- **更优替代方案**：从 `@better-me/agent-contracts` 复用单一权威消息 Schema（或对演进扩展字段做显式版本兼容剥离而非 `.strict()` 全盘拒绝），收敛内部导出。

### `apps/web/src/lib/agent-guidance.ts`
- **基础画像**：408 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 1 处；未外部引用导出：`CompanionRecoveryAction`、`extractTaskClientError`） | 角色：将 Agent 任务与多提供方错误码映射为用户可操作的恢复指引卡片。
- **目录与职责放置审视**：仅服务于顾问/伴侣面板错误态渲染，放于扁平 `src/lib/` 偏重，宜归入 `src/features/agent-companion/guidance.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **脆弱的中文自然语言正则兜底分类**（`256-261`）：当结构化错误码缺失时，依赖 `/未登录|授权|过期|重新登录/` 等中文子串猜测鉴权/额度故障，英文环境或上游网关返回英文错误时无法命中。
  - 全文件恢复建议与按钮标题（`70-405`）存在大量中文硬编码，未接入双语 `t()`；`CompanionRecoveryAction`（`3`）与 `extractTaskClientError`（`24`）无外部引用。
- **更优替代方案**：完全以 `@better-me/agent-contracts` 机器错误码驱动恢复动作映射，补齐中英双语文案字典并清理死导出。

### `apps/web/src/lib/agent-guide.ts`
- **基础画像**：211 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 1 处；未外部引用导出：`AgentGuideTarget`，仅测试引用：`executeAgentGuide`） | 角色：页面内 DOM 高亮灯塔（Beacon）聚焦与定位引导器。
- **目录与职责放置审视**：重度耦合简历编辑器 DOM 选择器与中文按钮文本，不应放在通用 `src/lib/`，应迁入 `src/features/resume-studio/agent-guide.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **破坏宿主元素内联定位样式**（`192-194, 203-205`）：当目标元素 `position === "static"` 时直接写入 `targetEl.style.position = "relative"`（`193`），但灯塔销毁时（`203-205`）从未恢复原 `position`，可能改变后续编辑器层叠上下文。
  - **脆弱的文本与样式类耦合**（`67-81, 165`）：遍历全页 `button` 匹配硬编码中文 `"个人信息"` / `"经历与成果"`（`70`）及 Tailwind 类 `.space-y-4`（`165`），英文界面下定位必然失效；`17-18, 31, 85, 202` 使用模块级全局单例与多层未追踪嵌套 `setTimeout`，组件卸载或快速连续触发易产生竞态闪烁；`185` 硬编码中文提示。
- **更优替代方案**：统一改用稳定的 `data-guide-target` 属性定位，使用 Floating UI / CSS Anchor 或外层 Portal 浮层避免篡改目标节点 `style.position`，并在 `AbortController` 中集中回收定时器。

### `apps/web/src/lib/agent-navigation.ts`
- **基础画像**：14 行 | 状态：`ACTIVE`（生产引用 9 处，测试引用 2 处） | 角色：定义 `OPEN_PROJECT_EVENT` 等 3 个窗口级 `CustomEvent` 派发辅助函数。
- **目录与职责放置审视**：与 `shell-bus.ts`、`settings-navigation.ts`、`mock-interview-launch.ts` 职责高度重叠，属于典型的微型事件文件碎片化。
- **逐行缺陷、安全、多租户与性能审计**：
  - `6, 10, 13` 直接调用 `window.dispatchEvent(new CustomEvent(...))`，未做 `typeof window === "undefined"` 守卫，也未纳入 `shell-bus.ts` 的强类型事件表 `BetterMeShellEventMap`。
- **更优替代方案**：合并进统一的 `src/lib/os-shell/shell-bus.ts` 强类型事件总线。

### `apps/web/src/lib/agent-routing.tsx`
- **基础画像**：132 行 | 状态：`PARTIAL_DEAD`（生产引用 19 处，测试引用 2 处；未外部引用导出：`AgentBaseReply`） | 角色：Agent 路由策略（本地/云端许可与脱敏边界）Context Provider。
- **目录与职责放置审视**：属于 Agent 运行时核心基础设施，应与 `betterme-agent/` 合并至 `src/lib/agent-runtime/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **严重登录/切号后永久死锁 `blocked` 缺陷**（`63-94`）：`useEffect` 依赖数组仅为 `[client, deferInitialProbe]`（`94`）；应用未登录冷启动时 `65` 行 `if (isStaticPublicPreview() || !currentPrincipal()) return;` 直接提前退出且不注册轮询，当用户随后完成登录时 `useEffect` **不会重新执行**，导致 `policy` 永久保持 `undefined`、`blocked`（`124`）恒为 `true`，必须手动整页刷新才能解锁 AI 路由！
  - **残留已退役 410 接口调用**（`105-116`）：`respond` 方法仍调用 `client.respond(...)`，而 `services/agent-client.ts` 已将该端点退役并固定抛错；`AgentBaseReply`（`8`）无外部引用。
- **更优替代方案**：订阅 `identity.ts` 的身份代次变化（或将 `principalId` 纳入依赖并在切号时立即清空旧账号 `policy` 重新探测），移除已废弃的 `respond` 包装与死类型。

### `apps/web/src/lib/agent-task-runtime.ts`
- **基础画像**：194 行 | 状态：`ACTIVE`（生产引用 20 处，测试引用 2 处） | 角色：统一解析用户在 Antigravity ACP、ChatGPT 订阅、原生 CLI（Claude Code/Codex/Gemini CLI/OpenCode）与自定义模型间的任务运行时绑定。
- **目录与职责放置审视**：职责清晰，宜归入 `src/lib/agent-runtime/task-runtime.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `78, 140-161, 190` 将所有不可用原因与默认显示名硬编码为中文字符串（如 `"当前所选订阅账号尚未完成登录或就绪检查"`），英文 UI 下出现中英混排。
- **更优替代方案**：返回结构化不可用状态码（`reasonCode`），由展示层通过 `t()` 本地化渲染。

### `apps/web/src/lib/agent-tutorial.ts`
- **基础画像**：75 行 | 状态：`ACTIVE`（生产引用 4 处，测试引用 1 处；仅测试引用导出：`TutorialProgress`） | 角色：内置 8 节中文交互式教程定义与完成进度本地存储。
- **目录与职责放置审视**：静态求职简历教程配置不应放在 `src/lib/` 根目录，应移至 `src/features/onboarding/agent-tutorial.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **多租户存储未隔离**（`57-61`）：`readTutorialProgress` / `writeTutorialProgress` 直接读写 `window.localStorage`（键 `betterme.agent-tutorial.v1:${workspace}`），未使用 `privateStorage`，同浏览器切换账号会共享/污染教程进度并暴露 `workspace` 标识。
  - `2-55` 全部课程文案仅提供中文，无英文版本且绑定简历打磨场景，有悖通用 Agent OS 定位。
- **更优替代方案**：改用 `privateStorage` 按账号隔离进度，并将教程定义改为支持双语与插件化注册的声明式配置。

### `apps/web/src/lib/ai-model-usability.ts`
- **基础画像**：287 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，**测试引用 0 处**；未外部引用导出：`ModelUsabilityTier`、`ModelClassifyContext`） | 角色：基于模型 ID 正则对候选模型进行可用性分级（推荐 / 推理偏慢 / Embedding 不可对话 / 退役等）。
- **目录与职责放置审视**：与 `model-image-capability.ts`、`llm-config.ts` 及 `@better-me/agent-contracts` 模型目录重复维护模型家族元数据，应合并下沉至 `@better-me/agent-contracts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **模型代际硬编码快速腐化且零单测覆盖**（`96-157, 193`）：正则硬编码了 `deepseek-v4-pro`（`124`）、`gpt-5`（`138`）及推荐语 `gemini-2.5-pro`（`193`，甚至与 `llm-config.ts:3` 默认 `gemini-3.1-flash-lite` 脱节），且 287 行分支逻辑无任何单元测试。
  - `ModelUsabilityTier`（`8`）与 `ModelClassifyContext`（`22`）无外部引用。
- **更优替代方案**：将模型能力标签（对话、推理、视觉、Embedding、退役状态）统一收敛至 `@better-me/agent-contracts` 模型注册表并补齐参数化单测。

### `apps/web/src/lib/background-enrichment-client.ts`
- **基础画像**：87 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 2 处；未外部引用导出：`BackgroundEnrichmentStatusSchema`，仅测试引用：`BackgroundEnrichmentClientError`） | 角色：查询 `job-service` 后台岗位富化队列状态（`/api/v1/enrichment/status`）的 HTTP 客户端。
- **目录与职责放置审视**：**严重错放**——纯后端 API 客户端放在 `src/lib/` 中，且第 `2` 行反向引用组件层 `../components/atlas/preview-origin`，应迁入 `src/services/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `41` 行调用未设默认超时的原生 `fetch`（若调用方未传 `signal` 将无限挂起）；`30-81` 错误信息全中文硬编码；`BackgroundEnrichmentStatusSchema`（`5`）无外部引用。
- **更优替代方案**：迁至 `src/services/background-enrichment-client.ts`，将 `preview-origin` 鉴权辅助下沉到服务公共层并补齐默认 `AbortSignal.timeout(10_000)`。

### `apps/web/src/lib/boutique-outreach-advisor.ts`
- **基础画像**：162 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，**测试引用 0 处**；未外部引用导出：`PassabilityTier`、`BoutiqueOutreachAssessment`） | 角色：外企/精品岗位投递可通性与中英双语冷启动自荐信生成器。
- **目录与职责放置审视**：纯求职投递垂直业务逻辑，应移至 `src/features/opportunities/boutique-outreach-advisor.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **严重违背反编造承诺并强行注入作者个人履历画像**（`49` 对照 `121, 123-125`）：第 `49` 行注释明确承诺 `"Never fabricates claims"`，但：① 当用户无量化要点时，第 `121` 行凭空捏造 `"• 具备一线跨国客户生产环境从架构落地到现场稳定交付的完整闭环经验"`；② 更严重的是第 `123-125` 行判断 `resume?.locale === "en"` 才使用真实 `highlightClaims`，导致**所有使用中文简历（`locale === "zh"`）的用户**生成的英文自荐信全部被强行塞入作者本人的半导体/工业软件履历 `"• Hands-on end-to-end delivery across ... for global industrial/semiconductor clients"`！
  - 全文件零单测覆盖；`PassabilityTier`（`4`）与 `BoutiqueOutreachAssessment`（`6`）无外部引用。
- **更优替代方案**：立即删除第 `121, 123-125` 行的硬编码跨国工业/半导体履历兜底，当缺少英文要点或量化证据时诚实留空并提示用户补充英文 FactClaim，补充单测校验反编造不变量。

### `apps/web/src/lib/career-studio-adoption.ts`
- **基础画像**：32 行 | 状态：`ACTIVE`（生产引用 4 处，测试引用 1 处） | 角色：排版编译器候选参数与文本替换采纳到 `BetterMeDocument` 的纯转换器。
- **目录与职责放置审视**：与 `career-studio-evidence.ts`、`career-studio-layout.ts` 同属 Career Studio 子域，宜合并至 `src/features/career-studio/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `7-10` 再次手写一遍 `crypto.subtle.digest("SHA-256", ...)` 转十六进制（全仓重复至少 6 处）；`30` 使用对属性顺序敏感的 `JSON.stringify(view) === JSON.stringify(nextView)` 判断幂等。
- **更优替代方案**：抽离共享 `sha256Hex` 与稳定序列化比较工具，归入 `career-studio` 子目录。

### `apps/web/src/lib/career-studio-evidence.ts`
- **基础画像**：30 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，测试引用 2 处；未外部引用导出：`CareerEvidenceReviewSchema`） | 角色：将已审阅的 Git 高光条目转化为长期 `PersonalStatement`。
- **目录与职责放置审视**：应与 `career-studio-adoption.ts` 一并归入 `src/features/career-studio/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `25` 硬编码中文来源标签与报错；`28` 依赖 `JSON.stringify` 比较对象相等；`CareerEvidenceReviewSchema`（`5`）无外部引用。
- **更优替代方案**：移除未用导出，使用规范化指纹替代原始 `JSON.stringify` 判等。

### `apps/web/src/lib/career-studio-layout.ts`
- **基础画像**：221 行 | 状态：`PARTIAL_DEAD`（生产引用 5 处，测试引用 3 处；未外部引用导出：`careerLayoutParameters`） | 角色：连接 `layout-compiler` 与 Career Studio 模型重写/语义复核接口的适配器。
- **目录与职责放置审视**：属于 Career Studio 业务桥接层，应迁入 `src/features/career-studio/layout-adapter.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **指纹函数名实不符与高频深拷贝开销**（`27, 53, 132-133, 151, 157, 189`）：`careerLayoutSourceFingerprint(resume)`（`27`）并未计算哈希，而是直接返回整份 `JSON.stringify(resume)` 大字符串放入 `contentHash`；且单次迭代内执行 6 次 `JSON.parse(JSON.stringify(...))`。
  - `137, 174` 与 `193, 200` 在同一 `options.signal` 上重复注册两层 `abort` 监听；`24` 硬编码中文标题。
- **更优替代方案**：改用 SHA-256 摘要作为 `contentHash`，以 `structuredClone` 或不可变冻结对象替代重复 JSON 往返深拷贝，并移除死导出 `careerLayoutParameters`。

### `apps/web/src/lib/career-task-facts.ts`
- **基础画像**：25 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：将 `CareerTask` 中用户批准的事实提案写入 `FactBase.personalStatements`。
- **目录与职责放置审视**：与 `career-task-focus.ts`、`career-task-intent.ts`、`career-task-reconciliation.ts`、`career-task-ui.ts` 5 个微型文件高度碎片化，应合并至 `src/features/career-task/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `14` 使用 `excerpt.includes(proposal.text.trim())` 做原话核验，若用户提交的陈述跨两句或调整了标点空白即被拒绝；`21` 使用原始 `JSON.stringify` 比较相等。
- **更优替代方案**：归入 `src/features/career-task/`，对空白符做标准化后再比对原文子串。

### `apps/web/src/lib/career-task-focus.ts`
- **基础画像**：12 行 | 状态：`ACTIVE`（生产引用 2 处，**测试引用 0 处**） | 角色：仅声明单一接口 `CareerWritingFocus`。
- **目录与职责放置审视**：12 行纯类型文件平铺在 `src/lib/` 根目录，加剧目录噪音。
- **逐行缺陷、安全、多租户与性能审计**：无运行时逻辑，但与 `career-task-*` 拆散导致跨文件跳转碎片化。
- **更优替代方案**：并入 `src/features/career-task/types.ts`。

### `apps/web/src/lib/career-task-intent.ts`
- **基础画像**：6 行 | 状态：`ACTIVE`（生产引用 1 处，**测试引用 0 处**） | 角色：判断用户输入是否属于岗位简历定制意图的 6 行正则函数。
- **目录与职责放置审视**：微型碎片文件，应并入 `src/features/career-task/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **严重误杀正常岗位定制请求的正则 Bug**（`4-5`）：第 `4` 行 `if (/系统|模块|架构|设计/.test(text)) return false;` 无差别拦截任何含“系统/模块/架构/设计”字样的输入——例如用户输入 `"请针对系统架构师 JD 定制我的简历"` 或 `"帮我按前端架构岗位改简历"` 会直接返回 `false`！且仅支持中文关键词，零单测覆盖。
- **更优替代方案**：废除粗暴的单词黑名单拦截，改为基于当前是否已挂载目标 JD 上下文或显式意图分类器判断，并补齐中英文正反例单测。

### `apps/web/src/lib/career-task-reconciliation.ts`
- **基础画像**：48 行 | 状态：`PARTIAL_DEAD`（生产引用 3 处，测试引用 1 处；未外部引用导出：`ResumeReceiptPointer`） | 角色：核对本地文档中的岗位定制版回执与服务端 `CareerTask` 状态是否一致。
- **目录与职责放置审视**：应并入 `src/features/career-task/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `17` 硬编码中文简历版本后缀 `"定制版"`（英文简历也会生成中文名后缀）；`ResumeReceiptPointer`（`5`）无外部引用。
- **更优替代方案**：按简历 `locale` 生成版本后缀，移除未引用类型导出并归入 `career-task` 模块。

### `apps/web/src/lib/career-task-ui.ts`
- **基础画像**：142 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 1 处；未外部引用导出：`CareerFieldItem`、`CareerFieldGroup`、`ObjectivePreset`） | 角色：`CareerTaskPanel` 的字段分组、预设目标芯片与状态文案构建器。
- **目录与职责放置审视**：仅服务单一组件 `CareerTaskPanel.tsx`，应与组件同目录就近放置而非置于全局 `src/lib/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `70` 依赖正则 `/\s*·\s*(?:要点|Point)\s*\d+/i` 反向拆解展示标签以推断所属经历分组，一旦上游 label 文案格式微调即分组失效；3 个导出接口外部零引用。
- **更优替代方案**：直接在字段协议中携带结构化 `groupKey` / `experienceId` 而非反向解析人类可读标题，就近迁至组件目录并精简导出。

### `apps/web/src/lib/chat-images.ts`
- **基础画像**：34 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 1 处；仅测试引用导出：`MAX_CHAT_IMAGE_BYTES`） | 角色：聊天附图上传的 MIME 白名单、2MB 体积上限与 DataURL 校验读取器。
- **目录与职责放置审视**：通用聊天附件辅助模块，可归入 `src/lib/media/` 或 `agent-runtime/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - 仅校验 `file.type` 与 DataURL 前缀（`11, 27`），未校验文件魔数（Magic Bytes），伪造扩展名的损坏图像只有在下游解码时才会暴露；报错信息（`11-29`）硬编码中文。
- **更优替代方案**：补充 PNG/JPEG/WebP 文件头魔数校验与 `createImageBitmap` 尺寸探针，错误提示支持中英双语。

### `apps/web/src/lib/chatgpt-writing.ts`
- **基础画像**：15 行 | 状态：`TEST_ONLY`（**生产引用 0 处**，仅测试 `apps/web/tests/chatgpt-client.test.ts:4` 引用 1 处） | 角色：旧版直接调用 `chatgptClient.respond` 进行简历润色的残留包装函数。
- **目录与职责放置审视**：已彻底废弃的历史遗留死模块，不应继续保留在 `src/lib/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **100% 生产不可用死代码**（`8` 对照 `services/chatgpt-client.ts:191-193`）：内部直接调用 `client.respond(...)`，而 `services/chatgpt-client.ts` 已将该接口永久退役并无条件抛出 HTTP 410 `chatgpt_response_moved_to_tasks`。
- **更优替代方案**：连同过时测试断言一并删除，写作任务已统一由 `services/agent-task-client.ts` 承接。

### `apps/web/src/lib/cn.ts`
- **基础画像**：6 行 | 状态：`UNUSED`（经全仓 `rg` 精确路径核验：**生产引用 0 处，测试引用 0 处**） | 角色：`clsx` + `tailwind-merge` 的类名合并工具函数。
- **目录与职责放置审视**：全仓零引用的孤立工具文件。
- **逐行缺陷、安全、多租户与性能审计**：
  - 无任何组件引用该模块，平白保留对 `clsx` 与 `tailwind-merge` 的未用封装入口。
- **更优替代方案**：若项目采用原生 CSS / BEM 类名体系无需 `tailwind-merge`，直接删除该死文件及冗余依赖；若未来统一组件库样式工具，则在设计系统包中集中提供。

### `apps/web/src/lib/command-palette-items.tsx`
- **基础画像**：367 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，**测试引用 0 处**；未外部引用导出：`WorkspaceCommandItemsParams`） | 角色：全局 `Cmd+K` 命令面板的动作列表与 JSX 图标组装器。
- **目录与职责放置审视**：**职责错放**——包含大量 `lucide-react` JSX 图标渲染且仅被命令面板/壳层消费，不应放在 `src/lib/`，应迁入 `src/app-shell/command-palette/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **强绑定简历编辑器阻塞通用 Agent OS 扩展**（`108, 155, 167, 179, 190, 201, 212, 362`）：大量全局命令硬编码 `setPage("resume")` 并围绕简历模板/字号/导出展开，微应用与通用桌面插件无法动态注册命令项；全文件 367 行零单测覆盖；`WorkspaceCommandItemsParams`（`40`）外部未引用。
- **更优替代方案**：重构为支持各工作区/微应用按权限声明式注册命令的 `CommandRegistry`，迁入 `src/app-shell/` 并补齐命令过滤与快捷键派发单测。

### `apps/web/src/lib/compensation-economics.ts`
- **基础画像**：285 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 1 处；未外部引用导出：`CitySocialPreset`、`CompensationPackageInput`、`CompensationEconomicsResult`，仅测试引用：`computeComprehensiveAnnualTax`、`computeSeparateBonusTax`） | 角色：中国五城五险一金封顶基数、7 级累进个税、年终奖临界盲区与 RSU 折算净时薪计算引擎。
- **目录与职责放置审视**：纯领域精算逻辑，应下沉至 `@better-me/opportunities` 包，消除前端重复实现。
- **逐行缺陷、安全、多租户与性能审计**：
  - **全仓四重复制且 RSU 个税算法前后矛盾**（`247-250` 对照 `services/sandbox-build-client.ts:760-764`）：本模块逻辑在 `sandbox-build-client.ts` 的内联 HTML 模板中被手抄了 3 遍！且第 `247` 行注释写着按综合所得规则计税，第 `250` 行却错误调用了**按月换算税率表**的 `computeSeparateBonusTax(rsuTaxable)`（除以 12 找税率），与中国股权激励单独计税直接适用年度综合税率表（不除以 12，`sandbox-build-client.ts:760` 的做法）结果严重不一致，导致高额 RSU 税负被大幅低估！
  - `17-66` 社保公积金上下限写死单一年度静态常数且未标注生效社保年度，跨年即失准；仅覆盖中国大陆 5 城税制。
- **更优替代方案**：修正第 `250` 行股权激励年度税率表公式，下沉至 `@better-me/opportunities` 作为唯一权威税算源并标注税制年份，彻底移除沙箱模板中的重复手抄代码。

### `apps/web/src/lib/desktop-live-telemetry.ts`
- **基础画像**：328 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 1 处；未外部引用导出：`DesktopLiveCounts`、`ComputeDesktopResumeTelemetryParams`） | 角色：桌面小组件、菜单栏与启动台的实时求职/简历指标聚合器。
- **目录与职责放置审视**：第 `6-10` 行反向 import `../components/autopilot/autopilot-telemetry` 与 `../app-shell/workspace-preload`，属于壳层状态编排，应迁入 `src/app-shell/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **账号 A → B → A 来回切换漏刷岗位库 Bug**（`222, 244-246`）：挂载时记录 `initialOwnerId`（`222`），后续收到身份或机会更新时用 `ownerId !== initialOwnerId`（`244`）判断是否重读——当用户从账号 A 切到 B 再切回 A 时，因 `ownerId === initialOwnerId` 成立而不走重读分支，导致界面残留账号 B 的机会计数！
  - `DesktopLiveCounts`（`39`）与 `ComputeDesktopResumeTelemetryParams`（`51`）无外部引用。
- **更优替代方案**：用 `lastLoadedOwnerIdRef` 追踪上一次实际加载的 `ownerId`（而非挂载常量 `initialOwnerId`），迁入 `src/app-shell/`。

### `apps/web/src/lib/desktop-minimize-effect.ts`
- **基础画像**：92 行 | 状态：`PARTIAL_DEAD`（生产引用 3 处，测试引用 1 处；未外部引用导出：`isMinimizeEffectKind`，仅测试引用 5 项） | 角色：桌面窗口最小化动画偏好（神奇效果 Genie / 缩放 Scale）与编舞事件收发器。
- **目录与职责放置审视**：桌面窗口管理器专属状态，应迁入 `src/lib/os-shell/` 并收敛进 `ui-preferences.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **多租户偏好未隔离且游离于 `UiPreferences` 之外**（`26, 38`）：直接读写全局 `window.localStorage`（`betterme.desktop.minimizeEffect`），既未接入 `privateStorage` 按账号隔离，也与 `ui-preferences.tsx` 的桌面视觉配置割裂；`isMinimizeEffectKind`（`19`）外部零引用。
- **更优替代方案**：将 `minimizeEffect` 字段直接并入 `DesktopPreferences`（统一接入 `privateStorage`），仅保留窗口最小化坐标编舞事件至 `shell-bus.ts`。

### `apps/web/src/lib/desktop-wallpaper.ts`
- **基础画像**：199 行 | 状态：`PARTIAL_DEAD`（生产引用 7 处，测试引用 2 处；未外部引用导出：`WallpaperMediaKind`，仅测试引用 4 项） | 角色：桌面自定义图片/动态视频壁纸文件校验、实况播放开关与 IndexedDB 二进制存储。
- **目录与职责放置审视**：属于桌面 OS 壳层能力，应与 `use-desktop-wallpaper.ts`、`preset-wallpapers.ts` 收敛至 `src/lib/os-shell/wallpaper/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **严重跨账号私人照片/视频壁纸泄露**（`164, 177, 191`）：直接调用 `indexedDB.open("betterme-desktop-wallpaper", 1)`（未使用 `private-storage.ts` 的 `ownerDatabase(...)`），且 `37, 49` 使用全局 `window.localStorage`；同机切换账号会直接读取并展示上一位用户上传的私人相册照片或高达 150MB 的个人视频！
  - `173-183` 在 `tx.onerror` 时未 `reject`（仅监听 `req.onerror`），事务级配额超限会导致 Promise 永远悬空不 settle。
- **更优替代方案**：改用 `ownerDatabase("better-me:desktop-wallpaper:v1")` 与 `privateStorage` 隔离壁纸资产，在 `use-desktop-wallpaper.ts` 的 SWR key 中纳入 `ownerId`，补全 `tx.onerror` / `tx.onabort` 处理。

### `apps/web/src/lib/dialog-focus.ts`
- **基础画像**：16 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：模态框 `Tab` / `Shift+Tab` 焦点陷阱辅助函数。
- **目录与职责放置审视**：通用无障碍原语，应归入 `src/lib/a11y/dialog-focus.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `6-7` 每次按下 `Tab` 键时对弹窗内所有候选控件逐个调用 `getComputedStyle(element)`，复杂设置弹窗下易触发同步样式重算，且仅检查自身 `visibility !== "hidden"` 未检查祖先 `display: none`（`offsetParent === null` / `getClientRects().length === 0`）。
- **更优替代方案**：用 `element.getClientRects().length > 0` 快速过滤隐藏子树后再检查 `visibility`，归入 `src/lib/a11y/`。

### `apps/web/src/lib/dictation-review.ts`
- **基础画像**：40 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 1 处） | 角色：语音听写转写文本的可疑词、否定词、数值与专业术语高亮标记提取器。
- **目录与职责放置审视**：与 `inventory-dictation.ts` 同属语音盘点子特性，应迁入 `src/features/inventory/dictation-review.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `2` 将枚举类型 `ReviewMark["kind"]` 直接定义为中文字符串字面量（`"否定词" | "数值" | "术语" | "可能听错"`），且 `32-33` 仅匹配中文否定词与量词，不支持英文口述复核。
- **更优替代方案**：将枚举改为语言无关机器码（`"negation" | "numeric" | "term" | "low_confidence"`），补充英文否定词与数字匹配规则。

### `apps/web/src/lib/docx-export.ts`
- **基础画像**：211 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，测试引用 3 处；未外部引用导出：`DocxExportResult`，仅测试引用：`resumeDocxFilename`） | 角色：按需懒加载 `docx` 库生成简历 `.docx` 文档并清洗非法 OOXML 控制字符。
- **目录与职责放置审视**：简历专属导出器，应迁入 `src/features/resume-studio/exporters/docx-export.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `53-60, 190-191` 即使导出英文简历（`resume.locale === "en"`），生成的诊断警告文案仍全部硬编码为中文；`DocxExportResult`（`4`）无外部引用。
- **更优替代方案**：按 `resume.locale` 或 UI `t()` 输出双语导出诊断提示，迁入简历导出子目录并精简未用导出。

### `apps/web/src/lib/domestic-delivery.ts`
- **基础画像**：134 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，**测试引用 0 处**；8 个导出项 `DELIVERY_PLATFORMS`、`DELIVERY_ACTIONS`、`DELIVERY_STATUSES`、`DeliveryPlatform`、`DeliveryStatus`、`DeliveryMaterial`、`DeliveryJob`、`DELIVERY_LIMIT` 外部零引用） | 角色：国内三大招聘平台（BOSS/51job/猎聘）人工投递动作记录的纯状态机。
- **目录与职责放置审视**：纯求职投递领域模型，应下沉至 `@better-me/opportunities` 或迁入 `src/features/opportunities/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - 仅硬编码 `boss` / `51job` / `liepin` 三个国内平台（`3`），排斥智联招聘、LinkedIn、Greenhouse 等其余已接入渠道；全文件零直接单测引用，且导出了 8 个无外部消费者的符号；报错全中文硬编码（`23-125`）。
- **更优替代方案**：放开渠道枚举复用统一平台契约，补齐状态迁移单测并清理 8 个死导出。

### `apps/web/src/lib/editor-follow.ts`
- **基础画像**：43 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 1 处；未外部引用导出：`EditorFollowCandidate`） | 角色：编辑区与预览区双向滚动锚点跟随选择算法。
- **目录与职责放置审视**：仅服务简历分栏编辑器，应迁入 `src/features/resume-studio/editor-follow.ts`。
- **逐行缺陷、安全、多租户与性能审计**：逻辑简洁清晰，仅 `EditorFollowCandidate`（`3`）无外部引用。
- **更优替代方案**：迁入 `resume-studio` 子目录并取消内部辅助接口导出。

### `apps/web/src/lib/file-parsers.ts`
- **基础画像**：616 行 | 状态：`ACTIVE`（生产引用 1 处，直接模块测试引用 0 处） | 角色：本地浏览器端 PDF（`pdfjs-dist`）、DOCX/DOC（`mammoth`）、HTML、TXT/MD 与图片文件的文本抽取、页面栅格化与头像自动裁剪流水线。
- **目录与职责放置审视**：616 行单文件同时顶层静态引入重型 `pdfjs-dist` 与 `mammoth` 并混杂 Canvas 图像裁剪与多格式解析器，应拆入 `src/lib/document-parsers/` 子目录按文件类型动态 `import()`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/lib/document-parsers/index.ts`（原 `17-65` 行，约 65 行）：`ParsedFileResult` 接口定义与按扩展名/MIME 分发动态加载子解析器的轻量路由入口。
  2. `src/lib/document-parsers/pdf-extractor.ts`（原 `1-16, 67-389` 行，约 330 行）：按需懒加载 `pdfjs-dist`、文本流重排、扫描件/双栏判定、按需页面渲染与 PDF 内嵌头像提取。
  3. `src/lib/document-parsers/office-html-extractor.ts`（原 `3, 391-548` 行，约 160 行）：按需懒加载 `mammoth` 的 DOCX/DOC 解析及 HTML/纯文本解析器。
  4. `src/lib/document-parsers/image-crop.ts`（原 `550-616` 行，约 75 行）：零第三方重依赖的 `cropImageRegion` 与 `cropBboxFromImage` 纯 Canvas 裁剪工具。
- **逐行缺陷、安全、多租户与性能审计**：
  - **首屏/块体积膨胀与 `pdfjs-dist` 双版本冲突**（`1-16` 对照 `layout-compiler/pdfjs-final.ts:16-19`）：顶层静态 `import * as pdfjsLib from "pdfjs-dist"` 与 `import mammoth from "mammoth"`，且直接改写全局单例 `pdfjsLib.GlobalWorkerOptions.workerSrc`（`15`），与 `pdfjs-final.ts` 动态加载的 `pdfjs-dist/legacy/build/pdf.mjs` 存在全局 Worker 配置竞争与双份打包隐患。
  - **主线程无条件全页 Canvas 栅格化严重卡顿**（`339-367`）：即使是多页纯文字 PDF（`needsVision === false`），仍强制在主线程将每一页（`1..numPages`）以 `1.6x` 缩放渲染到 `<canvas>` 并编码 JPEG DataURL，导入 10 页文档会直接引发数百毫秒至数秒主线程 Long Task 与数十 MB 内存峰值！
  - **DOCX 双重解压解析与外链图片隐私泄露/Canvas 污染**（`397, 410-420`；`497-502, 562`）：对同一 `.docx` ArrayBuffer 先后执行 `mammoth.extractRawText` 与 `mammoth.convertToHtml` 两次完整 ZIP+XML 解析；`extractFromHtml`（`497-502`）未过滤远程 `http(s)://` 追踪像素或外链 `<img>`，收集进 `detectedAvatars` 后既可能触发外部网络请求泄露阅读行为，又会在 `cropImageRegion`（`562`）因无 CORS 头导致 `canvas.toDataURL` 抛出跨域污染异常。
- **更优替代方案**：按上述 4 模块拆分并全部改为按格式动态 `import()`；纯文字单栏 PDF 仅按需渲染含头像页而非全页栅格化；DOCX 单次调用 `convertToHtml` 提取结构化文本与内联 `data:image/*`；HTML 导入严格限制仅提取本地 `data:image/(png|jpeg|webp)` 头像。

### `apps/web/src/lib/first-run-guide-loader.ts`
- **基础画像**：36 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，**测试引用 0 处**；未外部引用导出：`FirstRunGuideProps`） | 角色：首次运行引导浮层的懒加载缓存器。
- **目录与职责放置审视**：第 `2, 25` 行反向 import `../components/FirstRunGuide`，属于组件加载器，应并入 `src/components/FirstRunGuide/` 或 `src/app-shell/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `13` 直接读取全局 `window.localStorage`（`GUIDE_KEY`），未使用 `privateStorage`，导致同机账号 B 登录后因账号 A 已看过引导而直接跳过首次引导；`FirstRunGuideProps`（`5`）外部未引用。
- **更优替代方案**：改用 `privateStorage` 按账号判断是否已完成首次引导，就近移入 `app-shell` 并用 `React.lazy` 替代手写模块级单例缓存。

### `apps/web/src/lib/first-run-guide.ts`
- **基础画像**：37 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 1 处；未外部引用导出：`GuideStorage`） | 角色：首次引导步骤定义与浮层视口防溢出坐标计算。
- **目录与职责放置审视**：应与 `first-run-guide-loader.ts` 合并至 `src/features/onboarding/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `28-37` 引导步骤写死求职简历三步流程且仅含中文文案，未兼容英文环境与通用 Agent OS 入口；`GuideStorage`（`2`）外部未引用。
- **更优替代方案**：支持双语与可配置引导卡片序列，移除死导出 `GuideStorage`。

### `apps/web/src/lib/identity.ts`
- **基础画像**：267 行 | 状态：`PARTIAL_DEAD`（生产引用 102 处，测试引用 48 处；未外部引用导出：`IdentityRequestError`） | 角色：全站多租户身份核心——管理当前登录账号 `principal`、会话代次 `epoch`、`IdentityLease`、`ownedFetch` 跨账号熔断及高频 GET 请求合并缓存。
- **目录与职责放置审视**：全站最关键的基础设施模块（102 处生产引用），应置于 `src/lib/identity-storage/identity.ts` 作为底层边界核心。
- **逐行缺陷、安全、多租户与性能审计**：
  - **严重请求合并死锁/缓存投毒 Bug**（`166-194`）：`ownedFetch` 对 `/api/v1/agent/tasks`、`/summary`、`/tools` 做并发 GET 合并时，`shared` 请求（`171`）仅传入登录周期信号 `lifetime.signal`（`128`），**完全丢弃了首个发起方的 `init.signal`（如 15s 超时信号）**！若本机 `agent-host` 套接字假死挂起，调用方虽在 15s 后通过 `race`（`195-203`）收到 `AbortError`，但底层 `fetch` 永不中止、`.finally()`（`193`）永不执行，`summaryGetInFlight` 将在整个登录周期内永久卡死在同一个悬空 Promise 上，后续所有刷新全部死锁！
  - **硬编码开发 Token 与非 JSON 响应异常**（`57, 68`）：`identityRequest` 在无网关注入时回退硬编码 `"Bearer better-me-agent-token"`（`57`）；第 `68` 行 `await response.json()` 无 `.catch(() => undefined)`，遇到反向代理 502 HTML 错误页会直接抛出未捕获 `SyntaxError` 而非 `IdentityRequestError`。
  - `25, 27` 的 `summaryGetCache` 在同一 `epoch` 内只增不删，缺少容量淘汰。
- **更优替代方案**：在合并请求内部为底层 `shared` 附加硬上限超时（如 `AbortSignal.any([lifetime.signal, AbortSignal.timeout(20_000)])`），确保任何挂起请求都能在有限时间内触发 `.finally()` 自愈；生产构建剔除硬编码 Token 并安全解析错误响应体。

### `apps/web/src/lib/inline-writing-actions.ts`
- **基础画像**：124 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 1 处；未外部引用导出：`BulletScaffold`） | 角色：简历编辑器离线纯规则单句动作（动词升级、STAR 槽位骨架、数字证据检查）。
- **目录与职责放置审视**：简历写作特性逻辑，应迁入 `src/features/resume-studio/inline-writing-actions.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **直接违背 `CONTEXT.md` 反资历夸大（Ownership Inflation）红线**（`50, 52, 62`）：`upgradeWeakActionVerbs` 将用户写的 `"主要负责"` 自动篡改为 `"主导设计与交付"`（`50`）、将 `"负责"` 篡改为 `"主导实现"`（`52`）、将 `"responsible for"` 篡改为 `"Owned and delivered"`（`62`）——把普通参与/执行职责直接拔高为架构设计与独立端到端主导，与仓库严禁捏造个人归属等级的核心准则正面冲突！
  - `BulletScaffold`（`5`）外部零引用。
- **更优替代方案**：将动词替换改为中性客观的行动动词（如 `"完成…实现与交付"` / `"Implemented and delivered"`），绝不在未经 `ownership` 核实的情况下自动注入 `"主导设计"` / `"Owned"`。

### `apps/web/src/lib/interactive-portfolio-export.ts`
- **基础画像**：342 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，**测试引用 0 处**；未外部引用导出：`InteractivePortfolioExportOptions`） | 角色：将已投影简历导出为单文件离线可交互作品集 `.html`。
- **目录与职责放置审视**：简历导出器，应与 `docx-export.ts` 一并迁入 `src/features/resume-studio/exporters/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **缺少内联 CSP 安全头且 235 行 HTML/CSS/JS 字符串拼接零单测**（`107-341`）：导出的独立 HTML 未声明 `<meta http-equiv="Content-Security-Policy" ...>`（对比 `micro-app-registry.ts:329` 有严格 CSP），用户分享给第三方打开时缺少外联资源防护；全文件 342 行无单元测试（尤其需测试姓名/经历含 `</script>` 或特殊字符时的 HTML 转义完整性）。
- **更优替代方案**：为导出 HTML 注入严格离线 CSP 头（`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:`），抽离静态样式模板并补齐 XSS 转义单测。

### `apps/web/src/lib/inventory-dictation.ts`
- **基础画像**：154 行 | 状态：`ACTIVE`（生产引用 2 处，**测试引用 0 处**） | 角色：基于本地 Vosk WebAssembly 与 AudioWorklet 的离线中文语音听写引擎。
- **目录与职责放置审视**：与 `inventory-interview.ts`、`inventory-refinements.ts`、`inventory-source.ts` 同属经历盘点子域，应迁入 `src/features/inventory/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **脚本加载重试残留与纯中文模型绑定**（`14-24, 91, 96`）：`loadVoskScript` 失败重置 `voskScript` Promise 时未从 `document.head` 移除失败的 `<script>` 节点（`22`）；固定写死加载中文小模型 `vosk-model-small-cn-0.22.tar.gz`（`91`），不支持英文离线听写；全文件零单测覆盖。
- **更优替代方案**：脚本 `onerror` 时清理失效 DOM 节点，按用户语言配置支持多语种离线语音包路径，并补充状态机与音频流释放单测。

### `apps/web/src/lib/inventory-interview.ts`
- **基础画像**：24 行 | 状态：`ACTIVE`（生产引用 2 处，**测试引用 0 处**） | 角色：经历事实盘点访谈的固定引导问题配置。
- **目录与职责放置审视**：微型碎片文件，应并入 `src/features/inventory/`。
- **逐行缺陷、安全、多租户与性能审计**：`2-23` 所有问题与提示全中文硬编码，英文界面未本地化，零单测。
- **更优替代方案**：并入 `inventory` 子模块并接入双语文案字典。

### `apps/web/src/lib/inventory-refinements.ts`
- **基础画像**：39 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 1 处） | 角色：将用户确认的盘点补充陈述关联至对应的简历写作锚点 `WritingSource`。
- **目录与职责放置审视**：应并入 `src/features/inventory/`。
- **逐行缺陷、安全、多租户与性能审计**：实现干净，仅多处字段匹配依赖未限长的全量数组线性查找，规模小尚可接受。
- **更优替代方案**：迁入 `src/features/inventory/refinements.ts`。

### `apps/web/src/lib/inventory-source.ts`
- **基础画像**：60 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：基于 `WeakMap` 缓存将 `FactBase` 映射为可盘点的 `InventorySource` 列表。
- **目录与职责放置审视**：应并入 `src/features/inventory/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `16-17, 40, 48-49` 即使 `FactBase` 仅填写了英文机构/职位（`org.zh` 为空），标题回退仍硬编码拼接中文 `"未命名经历"`、`"定位标题"`、`"要点"`，在英文界面产生中英混杂。
- **更优替代方案**：接收 `locale` 参数生成本地化来源标签并迁入 `src/features/inventory/`。

### `apps/web/src/lib/issue-guidance.ts`
- **基础画像**：106 行 | 状态：`ACTIVE`（生产引用 3 处，**测试引用 0 处**） | 角色：简历质量扫描问题（空洞套话、缺指标、弱动词等）的中英双语修复指引文案库。
- **目录与职责放置审视**：与 `issue-navigation.ts` 同属简历诊断辅助，应迁入 `src/features/resume-studio/diagnostics/`。
- **逐行缺陷、安全、多租户与性能审计**：双语支持完整，但 106 行映射分支零单测覆盖（若 `@better-me/core` 新增 `ClaimIssue["kind"]` 易遗漏测试校验）。
- **更优替代方案**：迁入简历诊断子目录并增加覆盖全部 `ClaimIssue["kind"]` 枚举的详尽性单测。

### `apps/web/src/lib/issue-navigation.ts`
- **基础画像**：31 行 | 状态：`ACTIVE`（生产引用 6 处，测试引用 1 处） | 角色：点击简历诊断问题时跳转到对应编辑字段/语言分栏的导航构建器。
- **目录与职责放置审视**：应与 `issue-guidance.ts` 一并迁入 `src/features/resume-studio/diagnostics/`。
- **逐行缺陷、安全、多租户与性能审计**：`21` 行在每次构造导航目标时同步重跑 `scanClaim(...)` 以区分中英文 `hollow_phrase`，若上游 `ClaimIssue` 直接携带 `locale` 字段即可省去重复扫描。
- **更优替代方案**：在 `@better-me/core` 的 `ClaimIssue` 中直接保留命中 `locale`，消除二次扫描开销。

### `apps/web/src/lib/jd-browser-cleanup.ts`
- **基础画像**：62 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，直接路径测试引用 0 处；未外部引用导出：`JdBrowserCleanupSnapshot`，仅测试引用：`createJdBrowserCleanupTracker`） | 角色：追踪待清理的后台采集标签页会话（`collectionSessionId`）。
- **目录与职责放置审视**：与 `jd-*` 系列 8 个文件同属职位采集子域，应归入 `src/features/jd-capture/` 或 `src/services/jd/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **跨账号全局单例与无界集合增长**（`6, 20, 61`）：模块底部导出全局单例 `jdBrowserCleanup`（`61`），内部 `confirmed = new Set<string>()`（`6, 20`）只增不删，且账号切换时从不清空前任账号遗留的 `pending` 会话标识；`JdBrowserCleanupSnapshot`（`1`）无外部引用。
- **更优替代方案**：绑定 `IdentityLease` 在账号切换时隔离或重置追踪器，对 `confirmed` 实施容量上限淘汰并移除死导出。

### `apps/web/src/lib/jd-capture-diagnostics.ts`
- **基础画像**：54 行 | 状态：`PARTIAL_DEAD`（生产引用 7 处——含 `apps/web/server/*` 与前端组件；未外部引用导出：`SNAPSHOT_FAILURE_STAGES`、`SNAPSHOT_FAILURE_REASONS`、`SNAPSHOT_VISIBILITY_DETAILS`、`SNAPSHOT_LAYOUT_DETAILS`） | 角色：JD 页面快照提取失败阶段与原因的结构化诊断 Schema。
- **目录与职责放置审视**：**前后端边界倒置**——被 Node 服务端 `apps/web/server/*` 从浏览器源码目录 `apps/web/src/lib/` 反向引用，应下沉至 `@better-me/source-adapters`。
- **逐行缺陷、安全、多租户与性能审计**：`40-53` 诊断文案全中文硬编码；4 个常量元组导出外部零引用。
- **更优替代方案**：下沉至 `@better-me/source-adapters`，精简未用常量导出并交由前端视图层做双语映射。

### `apps/web/src/lib/jd-errors.ts`
- **基础画像**：69 行 | 状态：`ACTIVE`（生产引用 20 处——跨 `apps/web/server/*` 与 `apps/web/src/*`） | 角色：JD 采集错误码 Schema、`JdExtractionError` 异常类与用户排障建议。
- **目录与职责放置审视**：**严重跨层共享错位**——多达十余个 `apps/web/server/*` 后端文件反向 import `apps/web/src/lib/jd-errors`，必须下沉至 `@better-me/source-adapters`。
- **逐行缺陷、安全、多租户与性能审计**：`48-68` `jdFailureGuidance` 硬编码纯中文排障指引，英文模式下无英文翻译。
- **更优替代方案**：将错误码与 `JdExtractionError` 下沉至 `@better-me/source-adapters`，前端本地化文案单独留在 UI 层按 `t()` 渲染。

### `apps/web/src/lib/jd-import.ts`
- **基础画像**：430 行 | 状态：`PARTIAL_DEAD`（生产引用 7 处；未外部引用导出：`JdDraft`、`JdBrowserSessionActivation`、`MAX_JD_IMAGES`、`MAX_JD_IMAGE_BYTES`，仅测试引用：`validateScreenshotFiles`、`parseJdOcrResponse`） | 角色：大杂烩式 JD 导入模块——同时承担本地草稿持久化、`/api/jd/*` 多个 HTTP 采集会话客户端以及截图 FileReader/OCR 调用。
- **目录与职责放置审视**：**严重职责混杂且错放**——430 行混装存储、4 组后端 HTTP RPC 客户端与图像读取，HTTP 客户端部分应拆入 `src/services/jd-capture-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **多处原生 `fetch` 无超时上限与租约校验**（`81, 134, 211, 275, 315`）：`extractJdLink`、`startJdBrowserSession`、`readJdBrowserSession` 等在调用方未传 `signal` 时无默认 `AbortSignal.timeout`，浏览器采集卡死时前端永久悬空；且全程未使用 `ownedFetch` 校验账号切换租约。
  - `429` 行使用非空断言 `task.result!.text`，若任务完成态回执异常缺少 `result` 将抛出 `TypeError`；4 个导出符号外部零引用，错误提示全中文硬编码。
- **更优替代方案**：拆分为 `services/jd-capture-client.ts`（统一加超时与 `IdentityLease` 校验）与 `features/jd-capture/draft-store.ts`，用安全判空替代 `task.result!` 并清理死导出。

### `apps/web/src/lib/jd-link-parser.ts`
- **基础画像**：352 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 2 处；仅测试引用导出：`cleanPlatformTitle`、`parseJobTextHeuristics`） | 角色：从粘贴的 JD 链接/分享口令与非结构化正文中启发式提取职位名、公司、薪资与城市。
- **目录与职责放置审视**：纯文本/URL 解析规则，应下沉至 `@better-me/source-adapters` 或 `@better-me/opportunities`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **注入占位假数据污染下游表单**（`265-266` 对照 `22`）：当启发式解析未能识别职位或公司名时，第 `265-266` 行强行填入占位字符串 `"目标职位"` 与 `"目标企业"`（而第 `22` 行 `applyJdMetadata` 的设计本意是空值保留用户原输入），导致下游表单被写入字面量 `"目标企业"`！
- **更优替代方案**：无法识别时返回空字符串 `""` 而非伪造 `"目标职位"` / `"目标企业"`，下沉至 `@better-me/opportunities`。

### `apps/web/src/lib/jd-source.ts`
- **基础画像**：128 行 | 状态：`ACTIVE`（生产引用 20 处——跨 `apps/web/server/*` 与前端，测试引用 1 处） | 角色：招聘平台域名白名单、移动端分享文本 URL 剥离与规范化校验器。
- **目录与职责放置审视**：**前后端共享契约错放于 `apps/web/src/lib/`**，应下沉至 `@better-me/source-adapters`。
- **逐行缺陷、安全、多租户与性能审计**：
  - 与同目录 `job-link.ts`（16 行）功能高度重复但规则不一致（`jd-source.ts:76` 强制升级/校验 `https:` 并支持 8 大平台，而 `job-link.ts` 仅认 3 个国内域名且放行明文 `http:`）；错误文案全中文硬编码。
- **更优替代方案**：下沉至 `@better-me/source-adapters`，合并删除重复的 `job-link.ts`。

### `apps/web/src/lib/jd-start-request.ts`
- **基础画像**：17 行 | 状态：`ACTIVE`（生产引用 6 处——含 `apps/web/server/*`） | 角色：带毫秒时间戳前缀的采集启动请求幂等 ID 生成与格式校验器。
- **目录与职责放置审视**：前后端共用微型协议辅助文件，应随 `jd-source.ts` 一并下沉至 `@better-me/source-adapters`。
- **逐行缺陷、安全、多租户与性能审计**：实现简洁严密（时间戳窗口 + UUID 正则校验）。
- **更优替代方案**：并入 `@better-me/source-adapters` 的采集会话协议模块。

### `apps/web/src/lib/jd-verification-network.ts`
- **基础画像**：63 行 | 状态：`ACTIVE`（生产引用 5 处——跨 `apps/desktop`、`apps/web/server` 与 `apps/web/src`！） | 角色：招聘平台人机验证（如 51job 阿里云验证码、安全滑块）关联子域名放行判定器。
- **目录与职责放置审视**：**跨三端（Desktop 主进程、Web 服务端、Web 前端）共享逻辑却放在 `apps/web/src/lib/`**，架构分层明显错位，必须下沉至 `@better-me/source-adapters`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `2-10` 写死了单一租户哈希子域名 `93bc86fc5f88a01515ccdf7ea6192e9f.captcha-pro-open.aliyuncs.com`，一旦上游平台轮换阿里云验证码实例 ID 即导致验证资源被拦截。
- **更优替代方案**：下沉至 `@better-me/source-adapters`，对受控验证码网关域名采用经端口/协议约束的后缀模式匹配并支持配置热更新。

### `apps/web/src/lib/job-link.ts`
- **基础画像**：16 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：从粘贴文本中提取单个招聘链接的简化辅助函数。
- **目录与职责放置审视**：与 `jd-source.ts:54-100` 完全重叠的冗余微型文件。
- **逐行缺陷、安全、多租户与性能审计**：
  - `6` 裸域名提取仅写死 `zhipin.com | liepin.com | 51job.com` 三家；`11` 放行不安全的 `http:` 协议且未剥离常见追踪参数，行为与 `jd-source.ts` 分裂。
- **更优替代方案**：删除本文件，调用方统一改用 `jd-source.ts` 的 URL 提取与白名单清洗函数。

### `apps/web/src/lib/job-search-intent.ts`
- **基础画像**：322 行 | 状态：`ACTIVE`（生产引用 4 处，测试引用 2 处） | 角色：自然语言找工作意图解析器（提取城市/行政区、薪资区间、远程诉求与岗位关键词）。
- **目录与职责放置审视**：第 `4` 行反向 import 组件目录 `../components/atlas/china-regions`，应连同区域字典下沉至 `@better-me/opportunities`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `17-219` 高度围绕中文口语句式与中国省市区构建，海外城市/英文自然语言搜索覆盖极弱；`288-289` 再次内联手写一遍 SHA-256 十六进制摘要逻辑。
- **更优替代方案**：将行政区字典与搜索意图解析统一下沉至 `@better-me/opportunities`，复用共享哈希工具并补齐英文岗位意图解析规则。

### `apps/web/src/lib/job-search-synonyms.ts`
- **基础画像**：53 行 | 状态：`ACTIVE`（生产引用 2 处，**测试引用 0 处**） | 角色：岗位搜索词的精确同义词与相关方向扩展词表。
- **目录与职责放置审视**：搜索词典配置，应与 `job-search-intent.ts` 一并归入 `@better-me/opportunities`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **数组切片下标 Bug 与强烈个人工控/上位机行业偏置**（`25, 32, 41`）：
    1. 第 `41` 行 `const groups = related ? [...exactAliases.slice(1), ...relatedExtraGroups] : exactAliases;` 无端用 `.slice(1)` 丢弃了 `exactAliases[0]`，靠 `relatedExtraGroups[0]` 硬编码兜底，维护者一旦调整 `exactAliases` 首项顺序就会静默丢失第一组同义词！
    2. 第 `25, 32` 行将 `"C#"` / `".NET"` 扩展绑定到 `"上位机"`、`"WPF"`、`"工控软件"`、`"设备软件"`，导致任何搜索 C# 后端/Unity 游戏开发的用户开启相关匹配时都会被强推工业上位机岗位！全文件零单测覆盖。
- **更优替代方案**：修复 `.slice(1)` 脆弱拼接逻辑，剥离作者个人工业上位机偏置（仅在用户简历本身含工控/WPF 标签时才注入该垂直扩展），补充单测。

### `apps/web/src/lib/job-search-types.ts`
- **基础画像**：27 行 | 状态：`ACTIVE`（全仓仅服务端 `apps/web/server/jd-search-capture.ts` 引用 1 处，**`apps/web/src/` 前端内部零引用**，测试引用 0 处） | 角色：平台搜索卡片与采集结果的基础 TypeScript 类型声明。
- **目录与职责放置审视**：**严重目录错放**——纯服务端消费的类型文件孤立躺在浏览器前端 `apps/web/src/lib/` 下，前端自身反而使用 `platform-search-client.ts` 中的 Zod 派生类型。
- **逐行缺陷、安全、多租户与性能审计**：前端与服务端各维护一套近似但独立的 `PlatformSearchCard` / `PlatformSearchResult` 定义，极易产生字段漂移。
- **更优替代方案**：迁入 `@better-me/source-adapters` 并与 `platform-search-client.ts` 共享同一套 Zod Schema 派生类型，删除前端 `src/lib/` 下的孤立文件。

### `apps/web/src/lib/llm-config.ts`
- **基础画像**：20 行 | 状态：`ACTIVE`（生产引用 7 处，测试引用 1 处） | 角色：单 Key 模型默认配置（`DEFAULT_LLM_CONFIG`）与旧版 `gemini-1.5-flash` 自动升级辅助函数。
- **目录与职责放置审视**：与 `ai-model-usability.ts`、`model-image-capability.ts` 分散维护默认模型常量，应合并下沉至 `@better-me/agent-contracts` 模型配置契约。
- **逐行缺陷、安全、多租户与性能审计**：
  - **未捕获的 `new URL()` 异常导致启动崩溃**（`14-19`）：`upgradeGeminiDefault` 在 `config.provider === "gemini"` 且 `config.model === "gemini-1.5-flash"` 时直接调用 `new URL(config.baseUrl)`（`16`）且**无 `try/catch`**；若本地存储或用户输入了非标准/残缺 `baseUrl`，将直接抛出未捕获的 `TypeError: Invalid URL` 阻断初始化。
  - **与同目录视觉能力检测正则脱节**（`3` 对照 `model-image-capability.ts:24`）：`DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite"`（`3`）使用点号 `3.1`，而 `model-image-capability.ts:24` 正则写作 `3-`，导致默认模型被误判为图片能力 `"unknown"`。
- **更优替代方案**：使用安全 URL 解析辅助函数替代裸 `new URL()`，并将默认模型 ID 与能力元数据统一收敛到 `@better-me/agent-contracts`。

### `apps/web/src/lib/local-agent-runtime.tsx`
- **基础画像**：60 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 5 处） | 角色：本机已安装 CLI Agent 运行时（Antigravity / Claude Code / Codex / Gemini CLI / OpenCode）的 SWR 轮询与首选运行时 Context。
- **目录与职责放置审视**：属于 Agent 运行时状态层，应与 `agent-routing.tsx`、`agent-task-runtime.ts` 一并归入 `src/lib/agent-runtime/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **SWR 缓存与首选运行时跨账号残留**（`8-11, 51`）：SWR 键固定为全局常量 `"betterme/local-agent-runtimes"`（`8`），且 `LocalAgentRuntimeProvider` 创建脱离身份代次的 `cache = new Map()`（`51`）与 `preferredId` 状态（`11`），账号切换时不会清空前任用户的运行时快照与首选提供方选择。
  - `35` 行错误兜底文案硬编码中文 `"本地 Agent 运行时暂时不可连接。"`，未走双语本地化。
- **更优替代方案**：将当前 `ownerId` / `sessionGeneration` 拼入 SWR Key 并在 `IdentityLease` 失效时清空 `preferredId`，错误状态改为结构化枚举交由 UI 翻译。

### `apps/web/src/lib/local-bridge-client.ts`
- **基础画像**：16 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 1 处） | 角色：获取本地桥接一次性授权码（`/api/jd/bridge-grant`）及生成第三方招聘站点 Cookie 同步 Bookmarklet 脚本。
- **目录与职责放置审视**：**职责错放且绑定垂直求职场景**——既是 HTTP 客户端又内嵌求职站点爬虫脚本，应从通用 `src/lib/` 剥离至 `src/features/job-capture/` 或 `src/services/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **缺少超时控制与招聘域名硬编码**（`4, 11-16`）：`fetchBridgeGrant`（`4`）裸调 `fetch("/api/jd/bridge-grant")` 无 `AbortSignal` 超时保护；`cookieBridgeBookmarklet`（`11-16`）硬编码 4 个招聘域名正则 `/zhipin\.com|liepin\.com|51job\.com|linkedin\.com/`（`15`）、中文 `alert(...)` 提示以及读取宿主页面 `document.cookie` 回传本地端口的桥接逻辑，不符合通用开源桌面 Agent OS 壳层边界。
- **更优替代方案**：迁入求职采集可选插件模块，为 `fetchBridgeGrant` 增加 `AbortSignal.timeout(5_000)`，并以浏览器受控扩展或 MCP 连接器替代注入式 `javascript:` Bookmarklet。

### `apps/web/src/lib/local-privacy-guard.ts`
- **基础画像**：155 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 1 处；未外部引用导出：`scrubSensitiveTerms`，仅测试使用） | 角色：本地保密客户名/内部代号敏感词登记表、简历隐私扫描器与外发文本脱敏替换器。
- **目录与职责放置审视**：本地隐私守卫理念契合 Agent OS，但当前扫描模型强绑定简历 `FactBase`（`86-138`），应拆分为通用 DLP 词典引擎（`src/lib/privacy/`）与简历扫描适配器（`src/features/resume-studio/`）。
- **逐行缺陷、安全、多租户与性能审计**：
  - **P0 多租户机密泄露（跨账号暴露 NDA 客户名单）**（`8, 22, 27, 36`）：`readSensitiveTerms`（`22`）与 `writeSensitiveTerms`（`36`）直接读写**未分桶的全局 `window.localStorage` 键 `"betterme:local-sensitive-terms:v1"`**，完全绕过 `privateStorage`！同一浏览器切换至账号 B 后，账号 B 可在隐私设置面板直接看到账号 A 录入的全部保密客户真名与 NDA 项目代号。
  - **简历扫描范围遗漏高危字段**（`86-138`）：`scanResumeSensitiveTerms` 仅扫描 `profile.headline` 与 `experiences`（`98-135`），漏掉了 `factBase.personalStatements`（本人陈述）与原始导入材料摘要，存在敏感词漏检外发风险。
  - **脱敏替换缺少英文单词边界破坏正常词汇**（`140-155` 对照 `80-81`）：`buildTermRegex`（`80-81`）对纯 ASCII 词条加了 `\b` 边界，但 `scrubSensitiveTerms`（`152`）直接用无边界的 `new RegExp(escapeRegExp(term.term), "gi")` 全局替换（例如词条 `"AI"` 或 `"Go"` 会把 `"gain"`、`"good"` 截断替换为脱敏占位符），且该函数在生产代码中**零调用**（外发链路并未真正接入脱敏器！）。
- **更优替代方案**：立即改用 `privateStorage` 按 `ownerId` 隔离存储敏感词表，在 `scrubSensitiveTerms` 复用 `buildTermRegex` 单词边界并接入云端模型外发网关拦截层，补齐 `personalStatements` 扫描覆盖。

### `apps/web/src/lib/local-speech.ts`
- **基础画像**：190 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 4 处；未外部引用导出：`SpeechPhase`、`SpeechSnapshot`、`SpeechEnvironment`） | 角色：严格限制仅调用系统离线语音（`voice.localService === true`）的 `SpeechSynthesis` 分句朗读状态机。
- **目录与职责放置审视**：纯客户端 TTS 语音能力，适合归入 `src/lib/os-shell/speech.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **Markdown 链接清洗正则遇到带括号 URL 截断失真**（`21`）：`\[([^\]]+)\]\([^)]*\)` 遇到形如 `[Rust (programming language)](https://en.wikipedia.org/wiki/Rust_(programming_language))` 的含括号 URL 时提前闭合，导致残余 `)` 与尾部 URL 被直接朗读出来。
  - **二元语种识别粗糙且切号不自动停止播报**（`36, 97-189`）：`speechChunks`（`36`）仅靠 `/\p{Script=Han}/u` 将所有非汉字文本硬判为 `"en-US"`（日文假名、韩文、法德西语均被强配美式英语音色）；且 `LocalSpeech` 实例未监听 `IdentityLease` 中断信号，用户退出登录或锁屏时正在朗读的私人面试反馈不会自动 `cancel()`。
- **更优替代方案**：改进括号平衡的 Markdown 文本剥离逻辑，支持按文本脚本/用户语言偏好选择多语种本地音色，并在身份租约失效时强制调用 `stop()`。

### `apps/web/src/lib/micro-app-registry.ts`
- **基础画像**：395 行 | 状态：`PARTIAL_DEAD`（生产引用 11 处，测试引用 4 处；未外部引用导出：`saveInstalledMicroApps`） | 角色：桌面微应用（Micro-App）本地安装注册表，混装 Offer 背调雷达与 STAR 面试提词器两套求职专属微应用模板生成逻辑。
- **目录与职责放置审视**：**通用 Agent OS 与垂直求职业务逻辑耦合最严重的枢纽文件之一**——第 `8` 行反向引用 `../components/atlas/commute-housing-storage`，并将 OS 级微应用安装表（`18-35, 333-395`）与求职薪资/公积金/房租换算器（`37-331`）硬塞在同一模块。
- **逐行缺陷、安全、多租户与性能审计**：
  - **恒同三元死分支 Bug**（`178, 187`）：`const isSuzhouOrBeijing = /北京|苏州|上海|深圳|杭州/.test(opp.location || "");` 后紧接 `providentFundRate: isSuzhouOrBeijing ? 0.12 : 0.12`（`187`），真假分支完全相同（均为 `0.12`），城市判断形同虚设！
  - **跨城市房租张冠李戴与虚假默认高薪注入**（`89-101, 103-114`）：`parseSalaryTextToPackage`（`97-99`）在岗位未标明薪资或面议时，静默编造 `35k × 15 薪 = 52.5 万` 默认年包；`matchShortlistedRentForCity`（`113`）当目标岗位所在城市无收藏房源时，竟回退取 `candidates.find(item => item.monthlyRentCny > 0)`——把用户在上海收藏的房租强行套用到成都/武汉 Offer 净结余测算中！
  - **切号后微应用列表跨账号残留与通配 `postMessage`**（`329, 384-394`）：`useInstalledMicroApps`（`384-394`）仅在首次挂载调用 `loadInstalledMicroApps()` 且监听自定义事件，未订阅 `ownerId` 切换，切号后内存态仍保留上一账号微应用；`329` 行内联脚本使用 `parent.postMessage(..., '*')`。
- **更优替代方案**：将通用微应用协议与存储拆出为纯粹的 `packages/os-micro-apps`（按 `IdentityLease` 自动重水合），把求职微应用迁入 `src/features/career-micro-apps/`，薪资缺失时显式标记 `unknown` 而非编造 `35k×15`，删除跨城房租错配回退与 `187` 行死分支。

### `apps/web/src/lib/mock-interview-launch.ts`
- **基础画像**：39 行 | 状态：`ACTIVE`（生产引用 4 处，测试引用 2 处） | 角色：模拟面试启动载荷签名（SHA-256 指纹）与窗口级唤醒事件分发。
- **目录与职责放置审视**：求职模拟面试特性代码，应迁入 `src/features/mock-interview/` 并复用 `shell-bus.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **依赖对象键序的非规范化序列化比对**（`14-22`）：`isInterviewSelectionCurrent`（`15`）与 `interviewResumeDigest`（`20`）直接对复杂对象执行 `JSON.stringify(...)` 比对/哈希而未像 `career-coach/state.ts:16` 那样做键序归一化，属性插入顺序差异会导致误判材料失效；`14-22` 多语句压缩成单行降低了可读性。
- **更优替代方案**：抽取全仓共享的 `canonicalJsonStringify` 工具计算 SHA-256 指纹，并将 `MOCK_INTERVIEW_LAUNCH_EVENT` 纳入强类型 `shell-bus.ts`。

### `apps/web/src/lib/model-image-capability.ts`
- **基础画像**：65 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，测试引用 1 处；未外部引用导出：`ModelImageCapability`） | 角色：根据模型名称与 Provider 推断是否支持多模态图片输入。
- **目录与职责放置审视**：应与 `ai-model-usability.ts` 合并下沉至 `@better-me/agent-contracts` 模型能力表。
- **逐行缺陷、安全、多租户与性能审计**：
  - **Gemini 3.x / 4.x 视觉能力误判 Bug**（`24`）：正则 `/^gemini-(?:1\.|2\.|2-|2\.5-|3-|pro|flash)/` 要求 `3` 后面必须紧跟连字符 `-`（漏写 `3\.` 与 `4-`/`4\.`），导致仓库自身的默认模型 `"gemini-3.1-flash-lite"`（`llm-config.ts:3`）、`"gemini-3.1-pro"` 及 `"gemini-4-*"` 全部落入 `"unknown"`（`64`）而非 `"supported"`！
  - **主流多模态家族大量缺失**（`29-56`）：完全遗漏 Anthropic `claude-3` / `claude-3.5` / `claude-3.7` / `claude-4` / `claude-sonnet` / `claude-opus`、OpenAI `o1` / `o3` / `o4-mini` / `chatgpt-4o`、xAI `grok-2-vision` 等支持图片输入的模型。
- **更优替代方案**：修正 Gemini 版本号正则为 `/^gemini-(?:[1-9](?:[.-]|$)|pro|flash)/` 并补齐 Claude / OpenAI o 系列多模态规则，最终迁移至声明式模型目录。

### `apps/web/src/lib/native-tool-status.ts`
- **基础画像**：20 行 | 状态：`ACTIVE`（生产引用 4 处，测试引用 2 处） | 角色：将原生本机工具授权状态格式化为单行状态文案。
- **目录与职责放置审视**：微型状态文案格式化器，可并入 `src/lib/agent-runtime/` 或对应设置面板组件。
- **逐行缺陷、安全、多租户与性能审计**：
  - `4, 6` 默认翻译器 `const chineseOnly: UiTranslator = (zh) => zh` 在调用方省略 `t` 参数时静默忽略英文模式返回中文。
- **更优替代方案**：将 `t: UiTranslator` 设为必填参数或接收 `locale: UiLocale`，杜绝调用点漏传导致的中英混排。

### `apps/web/src/lib/network-settings.ts`
- **基础画像**：76 行 | 状态：`PARTIAL_DEAD`（生产引用 6 处，测试引用 3 处；未外部引用导出：`NetworkProxyCandidate`） | 角色：本地网关网络代理读取、保存、自动探测与连通性测试（`/api/network/*`）客户端。
- **目录与职责放置审视**：**严重错放**——纯 HTTP API 客户端位于 `src/lib/`，应移入 `src/services/network-settings-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **连通性探测目标硬编码中国求职站点**（`9`）：`export type NetworkTestTarget = "51job" | "boss" | "liepin" | "tencent";` 将通用网络代理测速探针锁死在招聘网站，作为通用 Agent OS 系统设置网络面板极度违和（理应探测 LLM 提供商/GitHub/自定义端点）。
  - **缺少请求超时、无双语支持且全局修订号跨会话共享**（`2, 15-53, 56-75`）：`fetch` 调用均未绑定默认 `AbortSignal.timeout`，校验与报错全为硬编码中文（`15-53`），模块级 `let networkSettingsRevision = 0`（`2`）从不在会话切换时重置。
- **更优替代方案**：迁入 `src/services/`，将探测目标泛化为可配置端点集合，增加请求超时与错误码国际化。

### `apps/web/src/lib/pdf-local-assets.ts`
- **基础画像**：17 行 | 状态：`ACTIVE`（生产引用 2 处，**测试引用 0 处**） | 角色：为离线 PDF.js 提供打包内联的 CMap（`.bcmap`）与标准字体（`standard_fonts/*`）本地 Fetch 工厂。
- **目录与职责放置审视**：PDF 解析底层适配器，应与 `pdf-text.ts` 归拢至 `src/lib/document/pdf/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **主包体积膨胀与重复构造映射表隐患**（`4-9`）：在 `fetch()` 方法体内使用 `{ eager: true }` 调用 `import.meta.glob` 扫描整个 `node_modules/pdfjs-dist/cmaps/*.bcmap`（百余个 CMap 文件）与 `standard_fonts/*`，不仅将该模块被静态引入时的全量资源 URL 字典打入包体，且每次加载 CMap/字体都会重新合并构造 `assets` 对象；`12, 14` 错误信息硬编码中文且无单测覆盖。
- **更优替代方案**：将 `import.meta.glob` 提升至模块顶层单例并确保该模块仅通过动态 `import()` 按需加载，避免污染首屏主 chunk。

### `apps/web/src/lib/pdf-text.ts`
- **基础画像**：165 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：基于文本框几何坐标的双栏简历自动分栏检测与阅读顺序重排算法。
- **目录与职责放置审视**：纯几何文本重组算法，建议归入 `src/lib/document/pdf/pdf-text.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **大数组展开参数栈溢出风险**（`72-73, 94-95`）：`Math.min(...runs.map(...))` 与 `Math.max(...runs.map(...))` 将全页 glyph runs 直接展开到调用栈，若遇到超密集矢量/OCR 异常 PDF 页面（数万个碎片化文本块）会抛出 `RangeError: Maximum call stack size exceeded`。
- **更优替代方案**：改用单次线性遍历求上下界（`reduce` / `for..of`）替代 `Math.min(...array)`，既省去临时数组分配又彻底消除爆栈风险。

### `apps/web/src/lib/perf-monitor.ts`
- **基础画像**：1135 行 | 状态：`PARTIAL_DEAD`（生产引用 5 处，测试引用 1 处；**多达 15 个未外部引用死导出**：`PERF_MONITOR_OPEN_EVENT`、`PERF_MONITOR_CLOSE_EVENT`、`PERF_STATUS_EVENT`、`PERF_BASELINE_STORAGE_KEY`、`PerfHealthStatus`、`PerfAlertSeverity`、`PerfGuardrailSummary`、`PerfBaselineSnapshot`、`LongTaskRecord`、`ApiCallMetric`、`PerfFpsMetrics`、`BetterMePerfGlobal`、`PERF_LONG_TASK_WINDOW_MS`、`PERF_GUARDRAIL_BUDGETS`、`getPerfBaseline`） | 角色：前端全链路性能监控单例（Web Vitals、Long Tasks、FPS 卡顿帧、DOM/Heap 采样、全局 `window.fetch` 拦截与预算告警评估）。
- **巨型文件拆分方案（1135 行 >= 600 行强制拆分）**：
  1. `apps/web/src/lib/perf/perf-contracts.ts`（原 `1-181` 行）：性能指标类型契约、预算阈值常量与告警等级定义（清理 14 个无用导出）。
  2. `apps/web/src/lib/perf/vitals-and-observers.ts`（原 `182-520`、`989-1100` 行）：Web Vitals（LCP/CLS/INP/FCP/TTFB）、LongTask 归因与 DOM 规模采样观察器，支持显式 `dispose()`。
  3. `apps/web/src/lib/perf/fps-and-fetch-probe.ts`（原 `522-692`、`855-937` 行）：按需启停的 rAF 帧率探针与可卸载、经敏感参数脱敏的请求耗时统计器。
  4. `apps/web/src/lib/perf/perf-monitor-store.ts`（原 `694-853`、`939-988`、`1101-1135` 行）：按租户隔离的基线对比、`useSyncExternalStore` 订阅快照与生命周期管理。
- **目录与职责放置审视**：1135 行的监控系统单文件横跨 DOM 选择器、网络劫持、存储与全局调试对象，应拆分为独立的 `src/lib/perf/*` 子模块，并剥离硬编码的简历/地图业务工作区耦合。
- **逐行缺陷、安全、多租户与性能审计**：
  - **永久劫持全局 `window.fetch` 且跨账号保留带查询参数的请求轨迹**（`681-686, 855-937, 980`）：`installFetchInterceptor`（`874-936`）直接覆写 `window.fetch` 且无还原机制，硬编码本地端口 `:5178/` 与 `:5179/`（`859-860`），并将最近 60 条 API 请求的 `pathname + search.slice(0, 48)`（`868`）缓存在模块全局 `apiCallBuffer` 并暴露到 `window.__BETTERME_PERF__`（`980`）；账号退出或切换时从不清空 `apiCallBuffer`，前任用户的查询词与接口路径对后继会话完全可见！
  - **未隔离的全局 `localStorage` 基线存储与不可卸载的观察器泄漏**（`362, 715, 728, 984-1134`）：`PERF_BASELINE_STORAGE_KEY` 直接读写全局 `window.localStorage`（`362, 715, 728`）；`installPerfMonitor`（`984`）置 `installed = true` 后注册 5 个 `PerformanceObserver`、全局 `visibilitychange`/`pointerdown`/`keydown` 监听与 15s 轮询定时器（`989-1132`），无任何销毁清理句柄。
  - **通用监控硬编码业务工作区与 DOM 类名**（`184, 208, 344`）：`currentWorkspace` 默认写死 `"resume"`（`184`），DOM 热点选择器写死 `.studio-workspace, .atlas-workspace`（`208`）与 `[class*='backdrop-blur']` 全文档 `querySelectorAll` 扫描（`344`，大型 DOM 下自身即制造主线程开销）。
- **更优替代方案**：按上述 4 文件方案拆分，改为在 `ownedFetch` / 服务层中间件记录脱敏指标而非篡改全局 `window.fetch`，基线改走 `privateStorage`，并在身份注销时清空全部采样缓冲。

### `apps/web/src/lib/perf-remediation.ts`
- **基础画像**：477 行 | 状态：`PARTIAL_DEAD`（生产引用 8 处，测试引用 1 处；8 个未外部引用/仅测试导出：`PERF_REMEDIATION_STORAGE_KEY`、`PerfPerformanceTier`、`SavedVisualSnapshot`、`PerfRemediationState`、`PerfRecommendation`、`DeriveRecommendationsInput`、`parsePerfRemediationState`、`captureVisualSnapshot`） | 角色：性能降级自愈引擎（Lite 轻量档自动守护、毛玻璃/壁纸参数快照备份与一键恢复）。
- **目录与职责放置审视**：应迁入 `src/lib/perf/perf-remediation.ts` 并通过插件钩子解耦 `"atlas"` 3D 地图专属降级逻辑。
- **逐行缺陷、安全、多租户与性能审计**：
  - **跨账号篡改视觉偏好（多租户状态串号）**（`125, 145, 204-255`）：`PERF_REMEDIATION_STORAGE_KEY` 直接存储在未分桶的全局 `window.localStorage`（`125, 145`）；若账号 A 触发自动降级，其壁纸透明度与窗口模糊度被存入全局 `savedVisuals`（`212`），切换到账号 B 后点击“恢复标准画质”（`restoreStandardPerfMode`，`243-253`）会把账号 A 的 `savedVisuals` 强行刷入当前界面！
  - **OS 级性能引擎硬编码业务页面 `"atlas"`**（`10, 30, 292-312, 392-408`）：直接耦合 `ATLAS_FORCE_2D_EVENT` 与 `"atlas"` 工作区判断，违反壳层与上层应用解耦原则。
- **更优替代方案**：将自愈持久化迁入 `privateStorage`（或跟随同作用域的 `ui-preferences`），用通用的工作区图形档位降级协议（`betterme:graphics-tier-changed`）替代硬编码 `"atlas"`。

### `apps/web/src/lib/pet-media-store.ts`
- **基础画像**：523 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，测试引用 2 处；6 个未外部引用导出：`AgentPetStateMeta`、`PetPromptProfile`、`PET_PROMPT_PROFILES`、`isGrassPet`、`BuiltInMediaPack`、`isVideoMime`） | 角色：桌面 AI 萌宠内置静态媒体映射、AI 生图/生视频 Prompt 模板库与自定义萌宠媒体 IndexedDB 存储。
- **目录与职责放置审视**：**包含 280+ 行硬编码 Prompt 文本与 IndexedDB 数据访问层**，不应驻留核心 `src/lib/`，应拆为 `src/data/pet-prompt-profiles.ts`（懒加载）与 `src/services/pet-media-repository.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **P0 开源商用知识产权/商标侵权阻断项**（`45-65, 67-115, 163-180, 210-231`）：内置角色与生成 Prompt 直接硬编码受版权/商标保护的商业 IP 名称与高相似度复刻指令——如 `"Disney Pixar 3D animated"`（`45-52, 67-115`）及 `"《喜羊羊与灰太狼》官方经典 3D 风格「慢羊羊村长」 (95%+ official cartoon likeness) ... Pleasant Goat and Big Big Wolf"`（`54-65, 163-180, 210-231`），作为开源桌面 Agent OS 发布存在直接的法务合规风险！
  - **全局 IndexedDB 未按租户隔离、连接句柄从不关闭且全表加载大视频**（`372, 391-511`）：`openPetDb`（`390-405`）直接打开未分桶全局库 `"betterme-pet-media-v1"`（未使用 `ownerDatabase`），同机不同账号共享/互相覆盖自定义萌宠视频；`loadCustomPetMedia`、`saveCustomPetMedia`、`clearCustomPetMedia`、`clearAllCustomPetMedia`（`409-511`）每次调用均新建 `IDBDatabase` 连接但**从不调用 `db.close()`**（阻塞后续版本升级）；更严重的是 `loadCustomPetMedia`（`415-421`）执行 `store.getAll()` 将全部 7 只萌宠×6 状态（单文件最高 24MB，`377`）的二进制 Blob 一次性读入内存，再在 JS 层过滤 `row.petId !== petId`！
- **更优替代方案**：彻底移除第三方商业影视动漫 IP 名称与高仿 Prompt（改为原创开源吉祥物设定），使用 `ownerDatabase("betterme-pet-media-v1")` 隔离租户、为 `petId` 建立 IDB 索引或使用复合主键范围查询（`IDBKeyRange.bound`），并在 `finally` 中关闭或复用单例连接。

### `apps/web/src/lib/platform-search-client.ts`
- **基础画像**：442 行 | 状态：`PARTIAL_DEAD`（生产引用 9 处，测试引用 7 处；5 个未外部引用导出：`LiveBatchProviderProgressClient`、`focusManagedPlatformSearchGate`、`DynamicCompanyIntelligenceItem`、`DynamicCompanyIntelligenceResult`、`lookupCompanyIntelligenceBatchClient`） | 角色：多招聘平台实时搜索、登录门控探测、SSE 流式采集与企业情报查询的客户端封装。
- **目录与职责放置审视**：**严重错放且反向依赖组件目录**——442 行纯服务端 HTTP/SSE 客户端放在 `src/lib/`，且第 `8-9` 行反向 import `../components/atlas/preview-origin` 与 `../components/atlas/dev-index-bootstrap`，应迁入 `src/services/platform-search-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **SSE 流缓冲逐块重编码导致 $O(N^2)$ 分配开销**（`341-345`）：`streamLivePlatformJobsClient` 在每次收到分片累加 `buffer += decoder.decode(...)` 后，都对**整段累积 `buffer`** 重新执行 `new TextEncoder().encode(buffer).byteLength`（`343`）检查 8MB 上限，在大批量职位流式返回时产生无谓的二次方 UTF-8 编码开销（只需累加每次 `value.byteLength` 即可 $O(1)$ 精确计量！）。
  - **未绑定 `IdentityLease` 且硬编码中文错误**（`14, 19, 98, 224`）：全部请求使用裸 `fetch` 未经 `captureIdentityLease` 校验，账号切换后在途搜索流仍会继续消费；全文件十余处异常文案硬编码中文；末尾动态企业背调接口（`393-442`）与 `focusManagedPlatformSearchGate`（`381`）在生产代码中已成死代码。
- **更优替代方案**：迁入 `src/services/`，将 `preview-origin` 下沉至基础配置层消除反向依赖，用累计输入字节数替代 `TextEncoder().encode(buffer)`，接入 `IdentityLease` 并清理 5 个死导出。

### `apps/web/src/lib/preset-wallpapers.ts`
- **基础画像**：418 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 1 处） | 角色：桌面壳层内置高清静态/动态壁纸目录与分类元数据。
- **目录与职责放置审视**：418 行纯静态资源目录放在 `src/lib/` 根部加重目录噪音，应迁入 `src/data/preset-wallpapers.ts` 并在壁纸选择器打开时按需加载（首屏仅需当前激活壁纸 ID 解析）。
- **逐行缺陷、安全、多租户与性能审计**：
  - **徽章字段缺失英文翻译导致英文界面漏出中文**（`11, 49, 63, 77, 89, 109...`）：`name` 与 `subtitle` 均提供了 `{ zh, en }` 双语字段，唯独 `badge?: string`（`11`）硬编码单语中文（如 `"LIVE 动态"`、`"高清精选"`、`"vork 路径追踪"`），导致切换为英文 UI 时壁纸卡片角标依然显示中文。
- **更优替代方案**：将 `badge` 升级为 `{ zh: string; en: string }` 双语结构，并将完整目录数组拆至按需异步加载的数据模块，首屏仅保留轻量路径查找映射。

### `apps/web/src/lib/private-storage.ts`
- **基础画像**：49 行 | 状态：`ACTIVE`（生产引用 12 处，测试引用 4 处） | 角色：基于当前登录 `ownerId` 对 `localStorage` 键名与 `IndexedDB` 库名附加租户命名空间前缀的核心隔离原语。
- **目录与职责放置审视**：多租户存储基石，位置合理，建议归入 `src/lib/identity-storage/private-storage.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **未登录态静默退回无前缀全局命名空间**（`3-5, 23-24`）：`scopedKey`（`4`）在 `ownerId` 为空时直接返回裸 `key`（`id ? "betterme.owner.v1:${id}:${key}" : key`），`ownerDatabase`（`24`）同样直接返回裸库名 `base`；一旦任何业务模块在登录态尚未建立或匿名预览态下写入，数据即落入全局公共空间并在多用户间互相可见。
  - **`clear()` 循环触发 $O(K^2)$ 全量键枚举开销**（`14-20`）：`key(index)`（`15`）每次调用都执行 `Object.keys(globalThis.localStorage).filter(...)`；而 `clear()`（`19`）在 `for (let index = 0; index < this.length; index++)` 循环中反复读取 `this.length`（第 1 次全表扫描）与 `this.key(index)`（第 2 次全表扫描），在 `localStorage` 条目较多时退化为 $O(K^2)$ 数组分配！
- **更优替代方案**：在未登录态分配显式 `"guest"` / `"anonymous"` 独立前缀（绝不与根级裸键混用），并将 `clear()` 改为单次获取匹配键快照后直接遍历删除（$O(K)$）。

### `apps/web/src/lib/project-contribution.ts`
- **基础画像**：23 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：将项目共同理解会话中候选人确认的个人职责回答格式化为可追加到简历要点的单句文本。
- **目录与职责放置审视**：纯简历写作辅助逻辑，应归入 `src/features/resume-studio/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **仅识别中文拒答且强制拼出中文句式**（`14-22`）：拒答拦截正则（`15`）仅匹配 `/^(?:不是我做的|不确定|记不清|...)/`，若用户在英文模式下输入 `"not mine"`、`"unsure"`、`"team did it"` 会绕过拦截直接当成个人贡献拼入简历；且 `17-21` 行固定拼接中文 `"本人具体负责：..."` / `"（结果与指标：...）"`，破坏英文简历纯正度。
- **更优替代方案**：传入目标简历 `locale`（`"zh" | "en"`），补齐英文拒答词表并按对应语种生成规范句式。

### `apps/web/src/lib/public-assets.ts`
- **基础画像**：4 行 | 状态：`ACTIVE`（生产引用 6 处，测试引用 1 处） | 角色：基于 `import.meta.env.BASE_URL` 拼接 `public/` 静态资源 URL。
- **目录与职责放置审视**：基础工具函数，可并入 `src/lib/runtime-mode.ts` 或 `src/lib/url.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **自定义无尾斜杠 `BASE_URL` 拼接错位**（`2-3`）：`publicAssetUrl(file, base = ...)` 直接执行 `` `${base}${file.replace(/^\//, "")}` ``（`3`），当调用方或构建环境传入不带末尾 `/` 的 `base`（如 `"/betterme"`）时，会拼出错误的 `"/bettermewallpapers/..."`。
- **更优替代方案**：先归一化 `const normalizedBase = base.endsWith("/") ? base : `${base}/`;` 再拼接资源相对路径。

### `apps/web/src/lib/quota-fallback.ts`
- **基础画像**：300 行 | 状态：`PARTIAL_DEAD`（生产引用 3 处，测试引用 1 处；未外部引用导出：`BackupCandidateProviderKind`、`BuildBackupAccountCandidatesInput`） | 角色：识别上游 429/配额耗尽错误并按优先级构建已登录健康备用订阅账号候选列表（供用户手动切换）。
- **目录与职责放置审视**：属于多账号 Agent 路由层核心能力，设计克制（不自动静默切号计费），应归入 `src/lib/agent-runtime/quota-fallback.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **宽泛短语误判非配额业务错误为 429 限流**（`53-73`）：`QUOTA_OR_RATE_LIMIT_RE` 包含无上下文约束的 `window[_\s-]*limit`（`63`）与 `plan\s+limit`（`65`），若模型正常回复或工具输出提及“context window limit”（上下文窗口长度超限，属输入过长而非账号额度用尽），会被误归类为配额耗尽并引导用户切换备用账号（切换同模型账号依然会因上下文超长失败）。
  - **硬编码过时默认模型与单语中文徽章**（`155, 202, 235, 245, 279`）：兜底模型写死 `"gemini-4-neon"`（`155`）与 `"gpt-5"`（`235`），且 `accountLabel` / `badge` 硬编码中文 `"默认主账号"`、`"ChatGPT 套餐"`、`"CLI 已授权"`，英文界面下显示生硬。
- **更优替代方案**：在 `EXCLUDED_NON_QUOTA_RE`（`50-51`）中排除 `context[_\s-]*window|max[_\s-]*tokens|token[_\s-]*limit`，统一从 `@better-me/agent-contracts` 读取各 Provider 默认模型，并将徽章改为双语键值。

### `apps/web/src/lib/real-chrome-client.ts`
- **基础画像**：186 行 | 状态：`ACTIVE`（生产引用 5 处，测试引用 1 处） | 角色：控制本机真实 Chrome 调试实例（启动、重启、聚焦、打开职位标签页、查询 4 大招聘平台登录态与同步 Cookie）的 HTTP 客户端。
- **目录与职责放置审视**：**严重错放**——纯服务端 `/api/jd/real-chrome` 与 `/api/jd/cookie-bridge` 通信客户端放在 `src/lib/`，应迁入 `src/services/real-chrome-client.ts` 或求职采集插件包。
- **逐行缺陷、安全、多租户与性能审计**：
  - **`any[]` 类型逃逸、无默认超时且未接入 `IdentityLease`**（`11-185`）：`bridgePlatformCookies` 参数 `cookies: any[] | string`（`162`）使用裸 `any[]` 且未做响应 Zod 校验（全文件多处直接 `as RealChromeStatus` / `as PlatformAuthOverview` 强转，`15, 37, 51, 127`）；调用方未传 `signal` 时无默认超时保护；错误提示与平台状态兜底文案（`14, 35, 49, 126, 133-136, 176, 182`）全为硬编码中文。
- **更优替代方案**：迁入 `src/services/`，补齐 Zod 运行时响应校验与 `CookieRecord` 严格类型，增加默认请求超时与 `IdentityLease` 守卫。

### `apps/web/src/lib/recovery.ts`
- **基础画像**：59 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 6 处） | 角色：从 `agent-host` 读取归属当前账号的历史恢复档案（`/api/v1/agent/recovery`）并原子补种缺失的本地草稿副本。
- **目录与职责放置审视**：封装后端 `/api/v1/agent/recovery` API 与 IndexedDB 事务写入，应迁入 `src/services/recovery-client.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **硬编码开发态明文回退 Token**（`16`）：`Authorization: Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}` 与 `services/` 下多处客户端重复硬编码开发默认令牌，且绕过了 `SESSION_AUTH_TOKEN` 统一鉴权头构造逻辑。
  - **事务内 `assert()` 抛错被静默吞并转为通用写入失败提示**（`50-56`）：`request.onsuccess` 内 `try { assert(); ... } catch { transaction.abort(); }`（`51-52`）丢弃了 `IdentityBoundaryError` 原因，统一拒绝为 `"恢复工作副本未写入，已有资料未覆盖。"`（`55`），使用户无法获知失败是因为账号会话在中途切换。
- **更优替代方案**：迁入 `src/services/` 复用统一的宿主鉴权 Header 构造器，保留事务中止前的原始 `IdentityBoundaryError` 引用并在 `transaction.onabort` 中优先透出。

### `apps/web/src/lib/recruitment-accounts-client.ts`
- **基础画像**：47 行 | 状态：`ACTIVE`（生产引用 4 处，**测试引用 0 处**） | 角色：驱动桌面端内嵌招聘站点登录视图（`/api/jd/embedded-accounts`）的 HTTP 客户端与 Zod 校验。
- **目录与职责放置审视**：**严重错放**——纯 HTTP 客户端放在 `src/lib/`，且硬编码中国本土 4 家招聘网站（BOSS/智联/猎聘/51JOB，与 `real-chrome-client.ts` 的领英列表还不一致），应迁入 `src/services/` 或求职源连接器插件。
- **逐行缺陷、安全、多租户与性能审计**：
  - **缺少本地桥接 CSRF 头且零单测覆盖**（`31-36` 对照 `real-chrome-client.ts:29`）：向同一本地 `/api/jd/*` 网关发起 `POST /api/jd/embedded-accounts` 时未附带 `localBridgeHeaders`（仅传 `Content-Type: application/json`），鉴权契约前后不一；`hide` 操作启用 `keepalive: true`（`35`）但忽略传入 `signal`，且该客户端无任何单元测试覆盖。
- **更优替代方案**：迁入 `src/services/` 统一本地网关请求头与超时策略，将招聘平台枚举收敛到 `@better-me/source-adapters` 单一真源并补齐契约单测。

### `apps/web/src/lib/requirement-evidence.ts`
- **基础画像**：175 行 | 状态：`PARTIAL_DEAD`（生产引用 9 处，测试引用 4 处；未外部引用导出：`expectedContribution`，仅内部调用） | 角色：岗位 JD 要求原句与候选人工作事实/独立换情境复测证据之间的精细关联、过期检测与防重复绑定规则引擎。
- **目录与职责放置审视**：纯求职/简历证据匹配领域规则，内聚度高，建议从通用 `src/lib/` 迁入 `src/features/career-evidence/requirement-evidence.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **独立设计能力正则误判被动或否定句式**（`60-66`）：`ownDesign` 正则 `/(?:主导|独立|参与|负责|本人|我)(?:了)?[^，。；.!;]{0,10}(?:设计|选型|权衡)/` 会将 `"参与评审他人设计"` 或 `"我未参与架构设计"` 误判为 `ownDesign = true`（`followed` 正则 `62` 未覆盖 `"评审他人"` / `"未参与"`），在边界语料上产生假阳性放行。
  - **组织名仅取 `.zh` 导致纯英文经历 `sourceLabel` 为空**（`121`）：`sourceLabel: source.experience.org.zh.slice(0, 1000)` 未像紧随其后的 `sourceExcerpt` 那样回退 `|| source.experience.org.en`，纯英文简历经历会产生空字符串来源标签；`87, 94, 104, 111-119` 抛出的业务错误全为硬编码中文；`expectedContribution`（`50`）无需导出。
- **更优替代方案**：为 `sourceLabel` 补齐 `source.experience.org.zh || source.experience.org.en || ""` 回退，收紧 `ownDesign` 对否定词与“评审/阅读”动词的排除规则，收敛内部辅助函数导出。

### `apps/web/src/lib/reviewed-writing-export.ts`
- **基础画像**：18 行 | 状态：`PARTIAL_DEAD` / `TEST_ONLY`（**生产引用 0 处**，测试引用 1 处：`tests/reviewed-writing-export.test.ts`；其中 `downloadReviewedWriting` 全仓 0 引用） | 角色：将已逐条审批的 `CareerTask` 文本改写回执导出为 Markdown 文件。
- **目录与职责放置审视**：孤立的未接线特性代码（UI 层从未挂载导出按钮），若保留应归入 `src/features/career-tasks/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **整文件未接入生产 UI 形成孤岛代码**（`4-18`）：经全仓 `rg` 核实，`reviewedWritingText` 仅在单测中被调用，`downloadReviewedWriting`（`14-18`）连单测都未覆盖；且代码被压缩为无空格的极密单行风格（`4-18`），文件名 `BetterMe-${task.id}-approved.md`（`16`）未对 `task.id` 做文件系统非法字符清洗。
- **更优替代方案**：若产品确认需要独立导出审批稿，将其接入 `CareerTask` 审阅完成面板并补齐双语模板与文件名消毒；否则连同孤立测试一并归档清理。

### `apps/web/src/lib/runtime-connection.ts`
- **基础画像**：36 行 | 状态：`PARTIAL_DEAD`（生产引用 43 处，测试引用 13 处；未外部引用类型导出：`RuntimeConnection`） | 角色：读取并严格校验同源网关在页面加载前注入的 `window.__BETTER_ME_RUNTIME__` 连接配置（Docker / Electron Desktop 模式）。
- **目录与职责放置审视**：核心安全边界模块，校验严谨（强制校验 `origin === window.location.origin`、HTTPS 或环回地址、Token 长度与字符集），应归入 `src/lib/identity-storage/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **全局挂载属性可读且未阅后即焚**（`13`）：当 `sessionAuth` 不为 `true`（如 Electron Desktop 直连令牌模式）时，`43-128` 位高权限 `agentToken` 与 `jobToken` 长期明文挂在 `window.__BETTER_ME_RUNTIME__` 上，页面内任何第三方脚本或未沙箱化同源扩展均可随时读取；`RuntimeConnection`（`5`）无外部引用。
- **更优替代方案**：首次在模块初始化阶段读取验证 `window.__BETTER_ME_RUNTIME__` 后立即将其缓存至模块闭包私有变量并 `delete window.__BETTER_ME_RUNTIME__`，缩小内存暴露面；桌面端逐步全面统一切换至 `sessionAuth: true` 网关代注入模式。

### `apps/web/src/lib/runtime-mode.ts`
- **基础画像**：17 行 | 状态：`ACTIVE`（生产引用 15 处，测试引用 2 处） | 角色：检测当前是否处于无本地后端的纯静态公开预览模式（如 GitHub Pages 或 `VITE_STATIC_PREVIEW=true`）并派生固定演示租户 ID。
- **目录与职责放置审视**：简洁清晰，可与 `runtime-connection.ts` 归入 `src/lib/identity-storage/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **硬编码 `*.github.io` 域名后缀推断运行模式**（`11`）：`host.endsWith(".github.io")` 将部署托管商域名硬编码进运行时模式判断，若未来静态演示站迁移至 Cloudflare Pages（`*.pages.dev`）、Vercel 或自定义子域名且构建时漏设 `VITE_STATIC_PREVIEW=true`，前端会不断向不存在的 `5178/5179` 本地端口轮询报错。
- **更优替代方案**：统一依赖构建期显式注入的 `VITE_STATIC_PREVIEW=true`（或同源 `/runtime-config.json` 探针），仅保留 `.github.io` 作为向后兼容备选。

### `apps/web/src/lib/safe-href.ts`
- **基础画像**：75 行 | 状态：`PARTIAL_DEAD`（生产引用 11 处，测试引用 1 处；未外部引用导出：`SafeHrefOptions`） | 角色：外链 `href` 与图片 `src` 的协议白名单消毒器（显式拦截 `javascript:`、`vbscript:`、`data:text/html`、`data:image/svg+xml` 与控制字符）。
- **目录与职责放置审视**：高价值前端安全基础原语，位置合理，建议归入 `src/lib/security/safe-href.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **拒绝合法的站内相对路径资源**（`33-36, 63-68`）：`safeHref` 与 `safeImageSrc` 调用无基准地址的 `new URL(trimmed)`（`34, 65`），导致所有站内相对路径（如 `"/wallpapers/preset.webp"` 或 `"./avatar.png"`）直接进入 `catch` 返回 `undefined`；另外 `mailto:` / `tel:` 分支（`43-45`）返回原始 `trimmed` 而非 `parsed.toString()`，且允许 `http:`/`https:` URL 中携带内嵌凭证 `https://user:pass@host`（未清空 `parsed.username`/`parsed.password`）。
- **更优替代方案**：对 `http:`/`https:` 拒绝含 `username || password` 的凭据钓鱼链接，按可选配置支持受控同源相对路径，并收敛未使用的 `SafeHrefOptions` 导出。

### `apps/web/src/lib/sandbox-offer-projection.ts`
- **基础画像**：90 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 2 处） | 角色：按微应用显式获授的权限范围（`selected_offers`、`backcheck_summary`、`verified_star_cards`）对用户勾选的 Offer 与 STAR 卡片执行最小字段裁剪投影。
- **目录与职责放置审视**：权限最小化设计优秀（阻断了未授权备注与背调明细流入沙箱 iframe），但业务字段完全属于求职微应用，应随 `micro-app-registry.ts` 的求职部分一并迁入 `src/features/career-micro-apps/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **嵌套数组浅拷贝引用共享**（`51-52`）：`redlineFlags: o.redlineFlags` 与 `foreignBadges: o.foreignBadges` 直接透传原数组引用（而 `76, 81-88` 对 `techStack`/`actions` 做了 `.slice(...)` 浅复制），同进程调用方若就地修改投影结果会污染源对象。
- **更优替代方案**：对 `redlineFlags` 与 `foreignBadges` 同样执行 `.slice(0, 12)` 拷贝并限制长度上限，统一迁入求职微应用特性目录。

### `apps/web/src/lib/settings-navigation.ts`
- **基础画像**：17 行 | 状态：`ACTIVE`（生产引用 16 处，测试引用 1 处） | 角色：定义系统设置窗口的 10 个二级栏目枚举 `SettingsSection` 与打开事件辅助函数 `openSystemSettings`。
- **目录与职责放置审视**：与 `shell-bus.ts` 形成双向类型循环依赖（`settings-navigation.ts:1` import `emitShellEvent` from `./shell-bus`，而 `shell-bus.ts:3` import `type SettingsSection` from `./settings-navigation`）！
- **逐行缺陷、安全、多租户与性能审计**：
  - **与 `shell-bus.ts` 循环依赖**（`1` 对照 `shell-bus.ts:3`）：虽然 TypeScript `import type` 在编译后被擦除不会导致运行时报错，但两个不足 65 行的同级文件互相引用纯属多余拆分。
- **更优替代方案**：直接将 `SettingsSection` 与 `openSystemSettings` 合并进 `src/lib/os-shell/shell-bus.ts`，彻底消除循环引用。

### `apps/web/src/lib/shell-bus.ts`
- **基础画像**：61 行 | 状态：`PARTIAL_DEAD`（生产引用 9 处，测试引用 2 处；未外部引用类型导出：`BetterMeShellEventMap`、`BetterMeShellEventName`） | 角色：桌面壳层强类型 `window` `CustomEvent` 发布/订阅总线与 `useShellEvent` Hook。
- **目录与职责放置审视**：优秀的桌面 OS 壳层通信原语，应归入 `src/lib/os-shell/shell-bus.ts` 并收编全仓散落的裸 `window.dispatchEvent(new CustomEvent(...))`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **覆盖率不足（大量壳层事件仍游离在强类型总线之外）**（`5-17`）：目前仅收录 11 个事件，而 `agent-navigation.ts`（3 个事件）、`shortcuts.ts`（`betterme:shortcuts-changed`）、`star-hud-bridge.ts`（`betterme:star-hud-changed`）、`perf-monitor.ts`（3 个事件）、`mock-interview-launch.ts` 仍在各自手写裸 `CustomEvent`；此外 `useShellEvent`（`55-56`）在渲染阶段直接写 `latestHandler.current = handler`（React Compiler / 并发渲染严格模式下建议放在 `useInsertionEffect` 或 `useLayoutEffect` 中更新 ref）。
- **更优替代方案**：在 `useLayoutEffect` 中同步 `latestHandler.current`，并将散落在各文件的全部窗口级事件统一收口至 `BetterMeShellEventMap`。

### `apps/web/src/lib/shortcuts.ts`
- **基础画像**：273 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 2 处；6 个未外部引用/仅内部或测试导出：`ShortcutDefinition`、`ParsedShortcut`、`normalizeKeyToken`、`serializeShortcut`、`readShortcuts`、`writeShortcuts`） | 角色：全局快捷键注册表、跨平台（macOS `⌘` / Windows `Ctrl`）物理键位解析匹配、冲突检测与自定义绑定持久化。
- **目录与职责放置审视**：快捷键解析引擎属通用 OS 壳层能力（`src/lib/os-shell/shortcuts.ts`），但第 `30-44` 行 `SHORTCUT_DEFINITIONS` 硬编码了简历撤销、按简历找岗位、岗位地图等求职专属动作，应拆分为“通用快捷键引擎”+“应用命令注册表”。
- **逐行缺陷、安全、多租户与性能审计**：
  - **自定义快捷键未按多租户隔离**（`48, 212, 230`）：直接读写未分桶的全局 `localStorage` 键 `"better-me.shortcuts.v1"`，同浏览器多用户共享且互相覆盖自定义键位，切号时 `useShortcuts`（`240-251`）亦不会重读当前用户配置。
  - **遮罩/侧栏焦点判断硬编码耦合特定 CSS 类名**（`139-142`）：`isEditableOrOverlayShortcutTarget` 硬编码 `.agent-sidebar, .os-settings-window, .confirmation-dialog` 类选择器，一旦组件重命名类名即导致模态框内误触底层工作区快捷键；此外 `navigator.platform`（`53`）已被 Web 标准标记为废弃。
- **更优替代方案**：改用 `privateStorage` 按账号隔离快捷键映射，优先读取 `navigator.userAgentData?.platform` 回退 `navigator.userAgent`，并将命令定义改为由各注册应用声明式挂载。

### `apps/web/src/lib/skill-evidence-graph.ts`
- **基础画像**：263 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，测试引用 1 处；未外部引用类型导出：`EvidenceClaimNode`、`SkillNode`、`SkillEvidenceGraph`） | 角色：从 `FactBase` 与当前 `ResumeView` 确定性构建“技能 → 经历 → 已核实量化指标”证据图谱及单条经历/要点显隐切换纯函数。
- **目录与职责放置审视**：纯简历事实图谱投影逻辑，应归入 `src/features/resume-studio/skill-evidence-graph.ts`（或下沉至 `@better-me/core`）。
- **逐行缺陷、安全、多租户与性能审计**：
  - **短英文技能名无边界子串匹配导致严重误关联**（`82-86`）：`claimMentionsSkill` 直接执行 `hay.includes(skillLower)`（`85`）而无单词边界保护！当技能栈中存在 `"C"`、`"Go"`、`"R"`、`"AI"`、`"JS"`、`"UI"`、`"SQL"` 等短词时，任何包含英文字母 `c`、`r`、`"going"`、`"maintain"`、`"build"` 的中英文经历要点都会被错误挂载到该技能名下，导致技能证据计数与关联列表严重失真！
- **更优替代方案**：对 ASCII 技能词条（含 `C++` / `C#` / `.NET` 特殊符号边界，可复用 `local-privacy-guard.ts:80` 的边界处理并兼容 `+`/`#`/`.`）强制要求词边界匹配，避免短字母子串污染证据图谱。

### `apps/web/src/lib/star-hud-bridge.ts`
- **基础画像**：162 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 2 处；未外部引用导出：`StarHudSessionState`） | 角色：连接 Web 端 STAR 面试卡片与 Electron 原生置顶悬浮提词器窗口（`desktopApi.syncStarPrompterHud`）的会话状态桥。
- **目录与职责放置审视**：求职面试提词器专属状态桥，应迁入 `src/features/mock-interview/star-hud-bridge.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **P1 账号切换后原生悬浮窗与退出清理监听失效（跨账号隐私残留）**（`31-45, 148-161`）：
    1. `useStarHudSession`（`150-160`）的 `useEffect(..., [])` 仅在组件**首次挂载**时调用一次 `const lease = captureIdentityLease()` 并监听该初始 `lease.signal` 的 `abort`；当账号 A 退出（触发第一次 `abort`）、账号 B 随后在同一未卸载壳层中登录并打开 STAR 提词器、再退出账号 B 时，由于 `useEffect` 从未为账号 B 重新订阅新的 `IdentityLease`，**账号 B 退出登录时 `clearStarHudSession()` 根本不会被触发**，Electron 原生置顶提词器窗口将继续悬浮在桌面上展示账号 B 的私人项目经历！
    2. `ensureLeaseMatches()`（`34-43`）在检测到 `ownerId` 变化重置内存 `state` 时，没有同步调用 `window.desktopApi?.syncStarPrompterHud({ cards: [], close: true })` 关闭原生桌面窗口。
- **更优替代方案**：订阅全局身份代次变化（每次 `ownerId` / `sessionGeneration` 变更均重新绑定当前活跃 `lease.signal`），并在 `ensureLeaseMatches` 发现租户不一致时立即通知 `desktopApi` 清空并关闭原生 HUD 窗口。

### `apps/web/src/lib/text-formatting.ts`
- **基础画像**：94 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 1 处） | 角色：简历富文本区间样式（加粗、斜体、下划线、荧光笔高亮、字号缩放）的无重叠切分合并与编辑后字符偏移重定位（rebase）。
- **目录与职责放置审视**：纯 `@better-me/core` 数据模型上的文本区间算法，不含任何 DOM/React 依赖，应下沉至 `@better-me/core` 与 `rebaseTextStyles` 同处维护。
- **逐行缺陷、安全、多租户与性能审计**：
  - **样式对象深度比较频繁序列化与未覆盖 `personalStatements`**（`36-37, 43-51`）：`formatSelection` 在每次切分区间合并时通过 `Object.fromEntries(...)` + `JSON.stringify` 比较相邻区间样式（`36-37`）；`formattedFields`（`43-51`）仅提取 `displayName`、`headline` 与 `experience.claims`，若未来个人陈述或技能区启用富文本样式将无法自动 rebase。
- **更优替代方案**：用 6 个固定样式键的浅相等函数 `sameStyle(a, b)` 替代 `Object.fromEntries` + `JSON.stringify`，并将模块下沉至 `@better-me/core`。

### `apps/web/src/lib/ui-document-diff.ts`
- **基础画像**：114 行 | 状态：`ACTIVE`（生产引用 1 处，**测试引用 0 处**） | 角色：将 `@better-me/storage` 输出的文档字段级变更（`DocumentFieldChange`）标签、不可单独恢复原因与摘要精确翻译为英文 UI 文案。
- **目录与职责放置审视**：版本历史面板专用的多语言映射字典，应归入 `src/features/resume-studio/ui-document-diff.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **与 `@better-me/storage` 中文原因字符串形成脆弱的逐字精确匹配耦合且零单测**（`77-93, 101-113`）：`RESTORE_REASONS`（`77-93`）与 `DOCUMENT_SUMMARIES`（`101-113`）使用整句中文原文做 `Map` 查找键和正则匹配；一旦 `@better-me/storage` 微调标点或措辞，英文翻译即静默失效回退为中文，且本文件无单测守护该契约同步性。
- **更优替代方案**：在 `@better-me/storage` 的 `DocumentFieldChange.restore` 中增加稳定的机器原因码（`reasonCode`）与结构化计数元数据，前端按枚举码翻译并补齐契约对齐单测。

### `apps/web/src/lib/ui-preferences.tsx`
- **基础画像**：321 行 | 状态：`PARTIAL_DEAD`（生产引用 157 处，测试引用 92 处——全仓最高频依赖之一；未外部引用导出：`UiTheme`、`DockPosition`、`AGENT_PET_IDS`、`AGENT_PET_ACCESSORIES`、`applyUiAppearance`） | 角色：全局 UI 语言、亮暗主题、工作区配色方案、Dock 尺寸/位置/毛玻璃透明度与桌面萌宠偏好 Context Provider。
- **目录与职责放置审视**：OS 壳层核心外观基础设施，建议归入 `src/lib/os-shell/ui-preferences.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **网页标题硬编码“Career workspace”暴露垂直求职定位**（`120`）：`document.title = preferences.locale === "en" ? "BetterMe · Career workspace" : "迈向更好 · BetterMe"` 在通用桌面壳层核心偏好中将英文窗口标题写死为求职工作台。
  - **多租户外观与自定义壁纸路径未隔离、数值校验缺 `Number.isFinite`**（`52, 85-98, 106, 228-247, 259, 274-305`）：
    1. `UI_PREFERENCES_KEY` 直接读写全局 `localStorage`（`106, 259`），账号 A 设置的个人壁纸 URL/标识、语言和萌宠偏好会直接泄漏并作用到同机账号 B；
    2. `parseUiPreferences`（`85-98`）用 `typeof x === "number" && x >= ...` 校验（对 `NaN` 安全，因 `NaN >= 32` 为 `false`），但 `setDesktopPreferences`（`274-305`）使用 `!isNaN(patch.dockSize)` + `Math.max/min`（若传入 `Infinity` 未被 `!isNaN` 拦截但会被 `Math.min` 钳制，改用 `Number.isFinite` 更规范）；
    3. `onStorage`（`228-247`）手写长达 20 行的逐字段相等判断，每次新增桌面偏好字段极易漏加导致跨标签页同步失效；
    4. 默认萌宠 ID 硬编码 `"pixar-corgi"`（`21, 23, 70`），同样带有商业品牌名 `"pixar"`。
- **更优替代方案**：对登录态用户支持按 `privateStorage` 存储个人桌面外观（仅保留登录页基础亮暗/语言为设备级默认），重命名 `"pixar-corgi"` 为中性开源 ID（如 `"sunny-corgi"`），用浅对象比较辅助函数替代 20 行手写字段比对，并将 `document.title` 交由当前激活应用动态声明。

### `apps/web/src/lib/use-career-task-bridge.ts`
- **基础画像**：486 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处：仅 `App.tsx`，**测试引用 0 处**；未外部引用导出：`UseCareerTaskBridgeParams`） | 角色：将排版审阅采用、委员会逐句改写、Git 高光本人陈述、岗位选材替换版、职业任务保存、长期事实入库与岗位要求证据核对等 12 个重型跨模块事务桥接到顶层文档持久化控制器。
- **目录与职责放置审视**：**严重错放的顶层求职业务编排巨兽**——486 行 Hook 放在通用 `src/lib/`，反向依赖 `../components/ResumeReplacementEditor`（`14`）、`../components/ConfirmationDialog`（`25`）及 3 个 `../services/*` 客户端（`18, 24, 149`），且作为承载全部关键 CAS 写入与审批对账的核心事务层竟**零直接单测覆盖**！应迁入 `src/features/career-studio/use-career-task-bridge.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **大量的硬编码单语中文错误与确认弹窗文案**（`69, 88, 97, 100-101, 121, 124, 129, 132, 137, 147, 157, 165-170, 180, 185-186, 199, 202, 222, 233, 339-364, 374-402, 415, 421`）：尽管入参已传入双语翻译器 `t`（`40, 51`），但只有 `saveReplacementEdition`、`checkReplacementReadback` 与 `createEvidenceWorkspace` 使用了 `t(...)`，其余 **8 个核心写入/对账处理函数全部硬编码中文错误与确认对话框标题/按钮**！英文用户在执行排版采用、Git 高光入库或任务保存时将弹出纯中文确认框与报错。
  - **全量序列化解析与键序敏感对比开销**（`177, 257, 262, 424`）：`saveReplacementEdition` 在每次击键/外部状态检查回调 `verify` 中对整棵 `BetterMeDocument` 执行 `JSON.stringify(latest) !== expectedSaved`（`257, 262`），`handleStudioEvidence`（`177`）与 `reconcileCareerWorkspace`（`424`）同样使用键序敏感的 `JSON.stringify(a) === JSON.stringify(b)`。
- **更优替代方案**：迁入 `src/features/career-studio/` 并按“Studio 排版/措辞/高光”、“岗位版替换”、“CareerTask 审批与对账”、“岗位要求证据”拆分为 4 个独立专注 Hook，全面接入 `t()` 双语翻译，用 `documentFingerprint` 替代裸 `JSON.stringify` 比对，并补齐并发/切号/CAS 冲突单测。

### `apps/web/src/lib/use-desktop-wallpaper.ts`
- **基础画像**：30 行 | 状态：`ACTIVE`（生产引用 3 处，**测试引用 0 处**） | 角色：管理本地自定义壁纸 Blob 读取、ObjectURL 生命周期释放与写入互斥的 SWR Hook。
- **目录与职责放置审视**：桌面壳层壁纸状态层，应归入 `src/lib/os-shell/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **SWR 键未按账号隔离且报错文案硬编码中文**（`6, 26, 29`）：SWR 键固定为 `"desktop-wallpaper-local-v1"`（`6`），与底层 `desktop-wallpaper.ts` 一样未绑定 `ownerId`；`26, 29` 行错误提示硬编码中文。
- **更优替代方案**：将 `ownerId` 纳入 SWR Key（`["desktop-wallpaper-local-v1", ownerId]`）使切号自动重新拉取对应租户壁纸并触发旧 `URL.revokeObjectURL` 清理。

### `apps/web/src/lib/use-model-probe-check.ts`
- **基础画像**：44 行 | 状态：`ACTIVE`（生产引用 1 处，**测试引用 0 处**） | 角色：在用户打开固定文本检查时探测当前工作区模型运行时绑定是否首次使用、匹配或冲突。
- **目录与职责放置审视**：模型路由安全检查 Hook，建议归入 `src/lib/agent-runtime/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **刷新重试在旧状态为 `"first"` 时吞掉 `"checking"` 过渡态**（`42`）：`const result = current && (current.attempt === attempt || current.result.state === "first") ? current.result : { state: "checking" }`——当用户点击 `refresh()` 使 `attempt` 递增时，若上一次结果是 `"first"`，条件 `current.result.state === "first"` 依然为真，导致刷新期间 UI 不显示 `"checking"` 且若新探测仍进行中会一直展示旧 `"first"` 状态；且全文件压缩为无空格高密度代码、零独立单测。
- **更优替代方案**：移除 `|| current.result.state === "first"` 特判，确保每次显式 `refresh()` 均诚实反映最新 `attempt` 的核验进度，并补充格式化与单测。

### `apps/web/src/lib/use-system-status.ts`
- **基础画像**：83 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 3 处） | 角色：聚合 `agent-host`、`job-service`、代理连通性、本地引擎列表与 Token 用量计费的自适应轮询（Lite 档/移动端自动降频）Hook。
- **目录与职责放置审视**：桌面顶栏系统状态中心数据源，应归入 `src/lib/os-shell/use-system-status.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **用量计费 SWR 缓存未绑定 `ownerId` 导致跨账号短暂透出前任 Token 账单**（`32-35`）：`"system-status:usage"` 使用全局固定键且开启 `keepPreviousData: true`（`8`），账号切换后在新请求返回前仍展示上一登录用户的模型调用次数与费用明细。
  - **设备受限判断仅初始化一次且分组标签硬编码中文**（`23, 60-66`）：`useState(isConstrainedDevice)`（`23`）不会响应窗口尺寸缩放或平板外接鼠标切换；`61-65` 行分组标题 `"预览"` / `"代理"` / `"引擎"` / `"模型"` 硬编码中文，英文模式下顶栏状态面板分组名无法翻译。
- **更优替代方案**：为 `"system-status:usage"` 附加当前 `ownerId` 作用域键，监听 `matchMedia` 变化更新 `constrainedDevice`，并将分组标签改为双语键值。

### `apps/web/src/lib/use-workspace-recovery.ts`
- **基础画像**：109 行 | 状态：`ACTIVE`（生产引用 11 处，测试引用 1 处） | 角色：按租户隔离的同步工作区草稿日志（防跨窗口静默覆盖、卸载拦截、退出登录前未保存阻断与一键导出 JSON 备份）。
- **目录与职责放置审视**：极其扎实的本地优先防丢稿基础设施，应归入 `src/lib/identity-storage/use-workspace-recovery.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **组件挂载后动态切换 `key` 或切换账号不会重建 `scope`**（`13-36`）：`const [scope] = useState(() => ...)` 仅在组件首次挂载时捕获一次 `capturePrivateStorage()` 与 `key`；若上层父组件未给切换工作区/账号的子树加 `key={ownerId + ":" + workspaceKey}`，则 `useWorkspaceRecovery` 会继续向旧 `scope` 读写！
  - **模块级 `retainedDrafts` 内存表无容量上限与登出清理，且错误提示全为单语中文**（`8, 22, 29, 54, 62, 83`）：失败草稿存入模块全局 `retainedDrafts` Map 后在账号退出时不会清除旧租户内存引用；所有冲突与配额错误提示硬编码中文。
- **更优替代方案**：监听 `key` 与当前 `privateKey("")` 变化以安全重绑定 `scope`（或在偏离初始 `owner` 时显式抛错提示上层加 React `key`），在租户注销成功且用户确认放弃后清理对应 `retainedDrafts`，补齐双语错误消息。

### `apps/web/src/lib/useAnimatedPresence.ts`
- **基础画像**：71 行 | 状态：`PARTIAL_DEAD`（生产引用 22 处，**测试引用 0 处**；未外部引用类型导出：`PresencePhase`、`AnimatedPresenceState`） | 角色：为弹窗、抽屉与浮层提供受控离场动画延迟卸载与 `prefers-reduced-motion` 自动跳过能力的通用 Hook。
- **目录与职责放置审视**：通用 UI 动效基础 Hook（被 22 个组件复用），应下沉至 `src/design-system/hooks/useAnimatedPresence.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **渲染期调用 `setState` 并在生产代码中混入测试域名判断**（`16, 42-48`）：`shouldSkipExitAnimation`（`16`）硬编码 `if (window.location?.hostname?.endsWith(".invalid")) return true;` 将 happy-dom 测试桩判断塞进生产运行时；`42-48` 行在渲染函数体内直接调用 `setState(...)` 实现派生前态同步（虽为 React 允许的派生状态模式，但会导致开闭切换瞬间固定触发双次同步重渲染），且作为 22 处引用的底层动效原语缺少专属单测。
- **更优替代方案**：迁入 `src/design-system/`，补齐状态迁移与超时兜底卸载单测，收敛未使用的类型导出。

### `apps/web/src/lib/useDocumentPersistence.ts`
- **基础画像**：299 行 | 状态：`ACTIVE`（生产引用 5 处，**测试引用 0 处**） | 角色：封装 `DocumentPersistenceController`、击键草稿空闲合并（`requestIdleCallback`）、IME 输入法回车防误存、跨标签页同步与 Web Locks 正式提交锁的核心持久化 Hook。
- **目录与职责放置审视**：第 `12` 行反向依赖壳层 `../app-shell/workspace-preload`，且选择器 `#resume-editor-panel, .document-title-row`（`45`）紧耦合简历编辑器 DOM，应拆分为通用文档持久化内核与 `src/features/resume-studio/` 编辑器绑定层。
- **逐行缺陷、安全、多租户与性能审计**：
  - **自动保存偏好未按多租户隔离**（`15, 36, 218`）：`AUTO_SAVE_PREFERENCE_KEY = "better-me:auto-save:v1"` 直接读写全局 `window.localStorage`（`36, 218`），绕过 `privateStorage`，同浏览器不同账号互相覆盖自动保存开关与间隔设置。
  - **切号不重建 `controller` 的隐含前置假设与单语报错**（`39, 60-70, 220`）：`const [controller] = useState(...)`（`65`）在挂载时一次性固定 `captureDocumentStorage(space)` 与 `documentDatabase(..., space)`，若调用方未在账号切换时卸载重挂组件树将导致跨租户句柄错位；`39, 220` 错误提示硬编码中文，且 299 行复杂状态/定时器编排无直接 Hook 单测。
- **更优替代方案**：将自动保存偏好改走 `privateStorage`，将 `msSinceLastUserActivity` 下沉至 `src/lib/` 消除反向依赖，以 `data-document-editor` 属性替代硬编码 `#resume-editor-panel`，并补齐击键合并与 IME 回车边界单测。

### `apps/web/src/lib/useDocumentUndo.ts`
- **基础画像**：110 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 1 处） | 角色：带 400ms 连续击键合并与 `structuredClone` 深拷贝的泛型撤销/重做栈 `UndoStack<T>` 与 `useDocumentUndo` Hook。
- **目录与职责放置审视**：纯泛型编辑历史数据结构，无业务耦合，适合归入 `src/lib/document/useDocumentUndo.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **大体积文档全量深拷贝内存压力与 `reactiveCounts=false` 命名反转歧义**（`11, 21, 67-73, 107-108`）：
    1. 默认对最多 `maxSize = 50` 步整棵 `BetterMeDocument`（含长文本导入源 `rawText`/`ocrText`）执行全量 `structuredClone`（`11, 21`），长会话编辑可能占用数十 MB 堆内存；
    2. **严重逻辑反转 Bug**（`69-73, 107-108`）：当 `reactiveCounts = false` 时，`sync()` 在第 `70` 行直接 `if (!reactiveCountsRef.current) return;` **从不更新 `counts` state**，但第 `107-108` 行却返回 `canUndo: reactiveCounts ? stackRef.current!.canUndo : counts.canUndo`——结果 `reactiveCounts = false` 时 `canUndo`/`canRedo` 永远死锁在初始 `false`，而 `reactiveCounts = true` 时 `counts` 触发重渲染后读取 ref 才勉强正确！
- **更优替代方案**：修复 `107-108` 行的 `reactiveCounts` 状态返回语义（非响应式模式下不暴露过期布尔值或改为 getter），并对不可变字段采用结构共享/增量 Patch 降低 50 步撤销栈内存峰值。

### `apps/web/src/lib/useIdleCoalescedValue.ts`
- **基础画像**：140 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，测试引用 1 处；未外部引用导出：`IdleCoalesceOptions`） | 角色：将高频连续状态更新（如 60Hz 打字流）合并至输入静默期 + `requestIdleCallback` 并在 `startTransition` 中低优先级提交的性能优化 Hook。
- **目录与职责放置审视**：高质量通用 React 并发渲染性能原语，适合归入 `src/design-system/hooks/` 或 `src/lib/perf/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **每个挂载实例各自注册 4 个全局 `window`/`document` 监听器**（`113-137`）：每次调用该 Hook 都会独立在 `window` 与 `document`（含捕获阶段 `focusout`）挂载 `blur`、`pagehide`、`focusout`、`visibilitychange` 4 个事件监听器；若在列表/多面板中复用会造成全局监听器扇出膨胀；`55-57` 行在渲染期调用 `setState` 处理 `immediate` 同步刷新。
- **更优替代方案**：若在多实例场景推广，可将全局失焦/隐藏监听抽为模块级单播订阅中心，收敛未外部引用的 `IdleCoalesceOptions` 导出。

### `apps/web/src/lib/user-display-name.ts`
- **基础画像**：54 行 | 状态：`PARTIAL_DEAD`（生产引用 4 处，测试引用 1 处；未外部引用导出：`isPlaceholderDisplayName`，仅内部调用） | 角色：过滤模板默认占位姓名（`"你的名字"` / `"Your Name"`）并按语言优先级回退解析用户显示名与头像首字母。
- **目录与职责放置审视**：耦合简历 `FactBase.profile` 与身份 `principal`，建议归入 `src/lib/identity-storage/`（仅保留通用 `principal` 解析，将 `FactBase` 提取解耦为可选输入）。
- **逐行缺陷、安全、多租户与性能审计**：
  - **英文模式下头像首字母默认回退仍为中文 `"我"`**（`45-54`）：`resolveUserAvatarInitial` 的默认参数 `fallback = "我"`（`48`）未感知 `locale`，当未填写真实姓名且无登录用户名时，英文界面头像圆徽内仍显示汉字 `"我"`；此外 `Array.from(resolved)[0]`（`52`）对带零宽连接符的复合 Emoji（ZWJ sequence）会截断出半个组合码点。
- **更优替代方案**：为 `resolveUserAvatarInitial` 传入 `locale`（英文默认回退 `"U"` 或 `"M"`），并使用 `Intl.Segmenter` 提取完整字素簇（grapheme cluster）首字符。

### `apps/web/src/lib/workspace-navigation.ts`
- **基础画像**：70 行 | 状态：`PARTIAL_DEAD`（生产引用 8 处，测试引用 4 处；未外部引用导出：`PageSchema`、`AgentWorkspaceMode`） | 角色：管理顶层工作区路由状态（URL `?workspace=` 参数双向同步、浏览器前进后退 `popstate` 与本地恢复记忆）。
- **目录与职责放置审视**：桌面壳层应用切换路由层，应归入 `src/app-shell/`，但硬编码了 8 个求职专属工作区枚举。
- **逐行缺陷、安全、多租户与性能审计**：
  - **路由枚举硬编码死锁在求职业务（阻碍通用 Agent OS 扩展）**（`5, 36, 49`）：`PageSchema = z.enum(["home", "resume", "opportunities", "resources", "atlas", "agent", "growth", "autopilot"])`（`5`）且默认首页硬编码为 `"resume"`（`36, 49`），第三方微应用或通用 OS 插件无法注册顶层工作区路由。
  - **首次挂载带 URL 参数时产生冗余状态更新**（`36, 40-45`）：第 `36` 行初始化函数已经读取 `workspacePageFromSearch(window.location.search)`，但如果本地 `recovery` 恢复了旧 `page`，第 `42-45` 行 `useEffect` 在首帧渲染旧工作区后才异步调用 `updatePage(urlAtOpen)` 切回 URL 指定页面，造成首屏工作区闪跳与无谓重挂载！
- **更优替代方案**：在初始化状态阶段即赋予显式 URL 查询参数最高优先级避免首帧闪跳，并将硬编码的 8 个求职枚举重构为可扩展的 Desktop App Registry 路由表。

### `apps/web/src/lib/workspace-split.ts`
- **基础画像**：28 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：双栏编辑器分栏比例边界计算、拖拽指针换算与存档值解析纯函数。
- **目录与职责放置审视**：纯双栏布局数学计算工具，无外部依赖，可归入 `src/design-system/layout/workspace-split.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **极端窄视口下 `min > max` 导致钳制区间反转**（`6-17`）：`getWorkspaceSplitBounds` 将宽度下限钳为 `780`（`7`），此时 `min = max(22, 360/780*100) = 46.1538...`，而 `max = min(70, (1 - 420/780)*100) = 46.1538...`（因为 `360 + 420 = 780` 恰好相等）；若未来调整 `SPLIT_HANDLE_WIDTH = 20` 计入可用宽度或最小阈值微调导致 `min > max`，`Math.max(min, Math.min(max, ...))`（`16`）会静默退化为恒返回 `min`；此外 `WORKSPACE_SPLIT_KEY`（`1`）由调用方读写时需确保经过 `privateStorage`。
- **更优替代方案**：在 `getWorkspaceSplitBounds` 显式扣减 `SPLIT_HANDLE_WIDTH` 并保证 `max = Math.max(min, ...)` 不反转。

### `apps/web/src/lib/writing-anchor.ts`
- **基础画像**：33 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 3 处） | 角色：基于精确原文 + 前后 32 字符上下文的 UTF-16 文本选区引用定位与跨嵌套 `<span>` 的 DOM `Range` 构造器。
- **目录与职责放置审视**：精准克制的文本锚点定位原语（坚持绝不模糊匹配篡改后的事实），适合归入 `src/lib/document/writing-anchor.ts`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **UTF-16 码元切片可能截断代理对（Surrogate Pairs）产生孤立半码元**（`6`）：`prefix: text.slice(Math.max(0, start - 32), start)` 与 `suffix: text.slice(end, end + 32)` 直接按固定 32 个 UTF-16 code units 截断，若边界恰好落在 4 字节生僻汉字（CJK 扩展区）或 Emoji 中间，生成的 `prefix`/`suffix` 首尾会包含非法的孤立代理项（lone surrogate），经 JSON 序列化传输被替换为 `\uFFFD` 后将导致 `resolveWritingQuote`（`15-16`）上下文匹配失败！
- **更优替代方案**：在 `start - 32` 与 `end + 32` 边界检查高低代理项（`0xD800–0xDBFF` / `0xDC00–0xDFFF`），对齐到完整 Unicode 码点后再切片。

### `apps/web/src/lib/writing-annotations.ts`
- **基础画像**：98 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 1 处） | 角色：简历写作批注的跨语种回退去重、稳定色调分配与预览锚点映射。
- **目录与职责放置审视**：简历写作批注领域逻辑，应随 `resume-copilot.ts` 一并归入 `src/features/resume-studio/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **非要点目标统一坍缩为同一预览锚点**（`96-98`）：`writingPreviewAnchor` 将所有 `source.targetRef.kind !== "claim_text"` 的目标（无论将来扩展个人总结、职位头衔还是教育背景）一律硬编码映射为 `"profile:headline"`（`97`）。
- **更优替代方案**：对 `source.targetRef.kind` 使用穷尽 `switch` 分支映射对应预览锚点，避免新增字段类型时静默跳错位置。

### `apps/web/src/lib/writing-grounding.ts`
- **基础画像**：1 行 | 状态：`UNUSED`（**全仓生产引用 0 处，测试引用 0 处**——全仓所有调用方均直接 `import ... from "@better-me/core/writing-grounding"`） | 角色：重导出 `@better-me/core/writing-grounding` 三个写作事实核查函数的单行垫片文件。
- **目录与职责放置审视**：无任何引用者的历史迁移残留重导出垫片。
- **逐行缺陷、安全、多租户与性能审计**：
  - `1` 行纯重导出在 `apps/web` 内外均无消费者，徒增 `src/lib/` 文件数量与认知负担。
- **更优替代方案**：直接删除该冗余垫片文件，保持全仓统一从 `@better-me/core/writing-grounding` 导入。

### `apps/web/src/lib/architecture-lab/README.md`
- **基础画像**：70 行 | 状态：`ACTIVE`（模块级架构与契约文档） | 角色：阐述架构白板与离线故障推演舱的宿主注入边界、CAS 持久化、受控源码引证与导出安全约束。
- **目录与职责放置审视**：随 `src/lib/architecture-lab/` 内聚放置，边界说明极为清晰（明确区分离线模拟与真实系统认证）。
- **逐行缺陷、安全、多租户与性能审计**：
  - 文档第 `3`、`41`、`47` 行准确记录了其与 `components/CareerArchitectureLab.tsx`、`CareerStudioWorkspace` 及 `agent-host` `architecture-artifacts.ts` 的契约，但全文仅提供中文，作为面向全球开发者的开源项目缺少英文架构说明。
- **更优替代方案**：随 `architecture-lab` 抽离为独立可插拔面板包时补充英文契约说明与状态流转图。

### `apps/web/src/lib/architecture-lab/adapters.ts`
- **基础画像**：120 行 | 状态：`PARTIAL_DEAD`（生产引用 23 处，测试引用 5 处；未外部引用导出：`ArchitectureInterviewEnvelope`、`ArchitectureOperationResult`） | 角色：架构白板存储与面试官 Adapter 接口定义、有界超时/取消/防过期执行器 `runArchitectureOperation` 及响应信封强校验器。
- **目录与职责放置审视**：位于 `src/lib/architecture-lab/` 子模块内，零 DOM/网络直接耦合，分层干净。
- **逐行缺陷、安全、多租户与性能审计**：
  - **吞没底层具体错误细节不利于排障**（`78, 85-86`）：`options.invoke` 拒绝时（`78`）完全丢弃异常对象，统一返回硬编码中文 `"Adapter未返回可核对结果；不会自动更换模型或重试写入。"`，`85` 行 `catch` 同样吞掉异常；虽防止了原始内部路径直出，但连结构化机器错误码（如 401/429/网络断开）也一并抹除；全部校验文案（`55, 57, 70, 72, 96-117`）硬编码中文。
- **更优替代方案**：保留受控的分类错误枚举码并支持中英双语文案映射，清理未外部引用的类型导出。

### `apps/web/src/lib/architecture-lab/faults.ts`
- **基础画像**：85 行 | 状态：`ACTIVE`（经 `./index.ts` 桶文件被组件与测试广泛引用） | 角色：在用户绘制的架构有向图上确定性模拟磁盘写满、中途切号、网络超时与重复事件四类故障传播的纯函数。
- **目录与职责放置审视**：纯图论离线推演算法，内聚于 `src/lib/architecture-lab/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **网络超时反向传播策略存在覆盖冗余分支**（`46-50`）：第 `47-48` 行先按 `edge.failurePolicy === "isolate" || guard === "yes"` 计算 `state`，第 `49` 行又单独补丁式覆写 `if (fault.kind === "network-timeout" && edge.failurePolicy === "propagate") state = ...`（实际上当 `guard === "unknown"` 且 `edge.failurePolicy === "propagate"` 时，若无第 `49` 行特判，第 `48` 行 `guard === "unknown"` 会把显式声明 `"propagate"` 的边错误降级为 `"unknown"`，而 `disk-full` 在节点 `guards.diskFull === "unknown"` 且边显式声明 `failurePolicy === "propagate"` 时**恰好就掉进了这个 `guard === "unknown"` 陷阱，永远传播不出 `"at-risk"`**！）；
  - **BFS 队列使用 `pending.shift()` 且默认故障 ID 用数组长度易碰撞**（`28, 64`）：`fault-${document.faults.length + 1}`（`64`）若将来支持删除单条故障记录会产生重复 ID 触发 `validateArchitectureDocument` 拒绝；`pending.shift()` 在步数上限 10,000 时有数组头部移位开销。
- **更优替代方案**：修正第 `48` 行 `disk-full` 在 `edge.failurePolicy === "propagate"` 且 `guard !== "yes"` 时被 `guard === "unknown"` 吞掉 `"at-risk"` 的逻辑不一致，改用游标索引遍历队列并用单调递增序号或 `crypto.randomUUID()` 生成故障运行 ID。

### `apps/web/src/lib/architecture-lab/index.ts`
- **基础画像**：3 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 6 处） | 角色：`architecture-lab` 子模块统一出口桶文件。
- **目录与职责放置审视**：清晰的领域子目录入口，规范合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `1-3` 使用 `export *` 转发了内部辅助类型（如 `ArchitectureInterviewTurn`、`ArchitectureOperationResult`），略微扩大了公共 API 表面积。
- **更优替代方案**：改为显式具名导出对外公开的契约与函数，便于静态摇树与死导出审计。

### `apps/web/src/lib/architecture-lab/model.ts`
- **基础画像**：279 行 | 状态：`PARTIAL_DEAD`（生产引用 32 处，测试引用 14 处；未外部引用导出：`ArchitectureInterviewTurn`） | 角色：架构图文档模型、版本重绑定（`rebindArchitectureGraphDraft`）、有界结构验证器、不可变编辑命令与脱敏 JSON 快照导出器。
- **目录与职责放置审视**：领域建模严谨（显式限制节点/边/引证上限，导出时剥离 `ownerId`/原文/路径），位于 `src/lib/architecture-lab/` 恰当。
- **逐行缺陷、安全、多租户与性能审计**：
  - **每次命令编辑与指纹计算均执行全文档 `JSON.parse(JSON.stringify(...))`**（`105-107, 113-117, 211, 230`）：`cloneArchitectureDocument`（`106`）使用 `JSON.parse(JSON.stringify(document))`，而 `validateArchitectureDocument`（`183, 211`）在单次校验中连续调用 `architectureGraphFingerprint` 与 `architectureDocumentFingerprint` 将整份最高 4MB 文档重复序列化两次；节点高频拖拽坐标更新若走 `applyArchitectureCommand` 会产生显著 GC 抖动。
  - **指纹依赖属性键顺序**（`113-117`）：直接使用 `JSON.stringify` 而非键序归一化序列化，跨引擎/反序列化后键顺序不同会导致保存回执指纹（`adapters.ts:102`）误报不匹配；全文件标签与报错（`102-103, 109, 127, 158-212, 277`）硬编码中文。
- **更优替代方案**：改用结构共享（仅拷贝变更的 `nodes`/`edges` 数组分支）替代全量 JSON 深克隆，使用确定性键序哈希生成指纹，并支持双语节点/故障标签。

### `apps/web/src/lib/betterme-agent/backup.ts`
- **基础画像**：48 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 2 处） | 角色：Agent 记忆/任务/对话 JSON 备份文件的有界解析（8MB 硬上限）与跨工作区安全归档合并器。
- **目录与职责放置审视**：安全意识极佳（导入后自动将历史记忆置为 `valid: false, shared: false`、运行中任务置为 `interrupted`、消息置为 `archived: true`，绝不把外部备份当成授权或可执行指令），内聚于 `src/lib/betterme-agent/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **大数组合并采用双重嵌套 `.find()` 导致 $O(N \times M)$ 二次方复杂度**（`32-38`）：`parseAgentBackup` 允许最多 `20,000` 条消息与 `10,000` 个任务/事件（`17`），而 `append` 对每条待导入记录都在 `target` 数组上执行线性 `target.find(item => item.id === record.id)`（`34`），在满额备份重复导入核对时将产生高达 $4 \times 10^8$ 次比较阻塞主线程！
  - **未登录态向已登录态单边缺失 `ownerId` 时的导入边界**（`27`）：`if (current.ownerId && source.ownerId && current.ownerId !== source.ownerId)` 允许将一份无 `ownerId`（匿名/旧版导出）的备份直接并入当前登录账号，而未二次提示用户确认匿名来源。
- **更优替代方案**：在 `append` 中预先构建 `new Map(target.map(item => [item.id, item]))` 将去重与冲突检测降至 $O(N + M)$ 线性时间，并对缺失 `source.ownerId` 的备份增加显式用户确认约束。

### `apps/web/src/lib/betterme-agent/kernel.ts`
- **基础画像**：328 行 | 状态：`PARTIAL_DEAD`（生产引用 27 处，测试引用 6 处；未外部引用导出：`AgentSnapshot`、`AgentContext`） | 角色：前端 Agent 会话状态机内核（管理身份租约断言、CAS 串行持久化队列、项目共识共享/吊销、在途模型调用中止与伴侣对话历史归档）。
- **目录与职责放置审视**：设计精良的客户端状态内核（每次模型生成前后双检 `IdentityLease` 与记忆有效性，共识撤权立即 `abort("memory-revoked")`），位于 `src/lib/betterme-agent/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - **每次状态微调均对整棵 `AgentState`（最高数万条消息/事件）执行两次 `structuredClone`**（`67, 75`）：`change()` 在每次记录单条消息或更新任务进度时都全量 `structuredClone(this.snapshot.data)`（`67`），且在 `messages` / `events` / `tasks` 增长过程中没有滑动窗口上限裁剪，长周期重度使用后每次状态写入都会克隆数 MB 对象并串行整包写库。
  - **硬编码简历领域术语与全中文状态文案**（`173, 184, 235, 251-253`）：内核层直接拼写 `"简历原文已变化"`、`"请回到简历核对"`、`"项目理解 · 受控取证"`，将通用 Agent 记忆内核与“简历”领域文案锁死，且不支持英文模式。
- **更优替代方案**：用不可变数组浅拷贝更新替代全量 `structuredClone`，为活跃 `messages`/`events` 增加归档分页阈值，并将领域提示词外置为可注入的领域策略与双语文案码。

### `apps/web/src/lib/betterme-agent/react.tsx`
- **基础画像**：67 行 | 状态：`ACTIVE`（生产引用 25 处，测试引用 21 处） | 角色：`BetterMeAgent` 的 React Context Provider、远端理解任务可见性轮询与 `useBetterMeAgent` Hook。
- **目录与职责放置审视**：内聚于 `src/lib/betterme-agent/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **P1 登录/切换账号后若 `BetterMeAgentProvider` 未被卸载重建会导致 `IdentityBoundaryError` 崩溃或沿用未认证仓库**（`12-25`）：
    1. `const [store] = useState(() => provided ?? (currentPrincipal() && !isStaticPublicPreview() ? createOwnedAgentRepository() : repository));`（`15`）仅在首次挂载时求值一次，且第 `16` 行 `<AgentScope key={workspaceKey} ...>` 的 `key` **只包含 `workspaceKey` 而不包含 `currentPrincipal()?.id`**！
    2. 当用户从未登录态登录为账号 A（或从账号 A 切换到账号 B）而 `workspaceKey` 仍为 `"default"` 时，`store` 仍停留在模块级未归属 `IndexedDbAgentRepository`（或账号 A 的 `OwnedAgentRepository`），而 `agent` 实例内部的 `this.identity` 已因租约更替被 `abort`——后续任何 `agent.setSelection` / `agent.run` 调用都会立即抛出 `IdentityBoundaryError` 使整个 Agent 面板锁死在“本机账号需要重新确认”故障态！
- **更优替代方案**：订阅当前登录身份（`principalId` + `sessionGeneration`），将其纳入 `store` 选择与 `<AgentScope key={`${principalId ?? "anon"}:${sessionGeneration}:${workspaceKey}`}>` 的复合 `key` 中，实现切号无缝重建隔离实例。

### `apps/web/src/lib/betterme-agent/storage-issue.ts`
- **基础画像**：13 行 | 状态：`ACTIVE`（生产引用 3 处，测试引用 1 处） | 角色：将底层 IndexedDB / CAS / 身份边界异常清洗为用户安全的分类提示对象 `AgentStorageIssue`。
- **目录与职责放置审视**：清晰的安全展示边界层，位于 `src/lib/betterme-agent/` 合理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `7-12` 行全部 `title` 与 `message` 硬编码中文（且耦合 `"改用付费 API"` 等特定表述），英文模式下无法显示英文故障说明。
- **更优替代方案**：根据 `kind` 在展示层结合 `t()` 输出对应语言标题与恢复指引。

### `apps/web/src/lib/betterme-agent/storage.ts`
- **基础画像**：158 行 | 状态：`PARTIAL_DEAD`（生产引用 52 处，测试引用 62 处；未外部引用导出：`AgentMemory`） | 角色：`AgentState` Zod 持久化协议、宿主归属仓库（`createOwnedAgentRepository`）与本地 IndexedDB 仓库（`IndexedDbAgentRepository`）。
- **目录与职责放置审视**：内聚于 `src/lib/betterme-agent/`，CAS 乐观锁与事务创建级 `InvalidStateError` 安全重连（绝不重放已开始的写入事务，`120-130`）处理专业。
- **逐行缺陷、安全、多租户与性能审计**：
  - **本地 `IndexedDbAgentRepository` 库名未按租户隔离且缺少打开超时**（`100-118`）：固定打开全局 `"better-me:agent-continuity:v1"`（`102`），在静态预览或未登录态下多会话共用同一底层库；且不同于 `career-coach/storage.ts:52`，此处 `factory.open` 未设置超时保护，若浏览器存储层挂起将永久悬空。
- **更优替代方案**：通过 `ownerDatabase("better-me:agent-continuity:v1")` 统一命名空间，补齐打开超时守卫并清理未外部引用的 `AgentMemory` 类型导出。

### `apps/web/src/lib/career-coach/journey.ts`
- **基础画像**：57 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 2 处） | 角色：职业成长教练的目标确认指纹绑定、学习计划内容级差异比对与题目演练（Drill）作答/引用核验纯函数。
- **目录与职责放置审视**：纯求职成长领域状态演进逻辑，应随整个 `career-coach/` 从基础 `src/lib/` 迁入 `src/features/career-coach/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **评测引用校验对空白字符变化过于脆弱**（`49-50`）：`!attempt.answer.includes(record.payload.feedback.quote)` 要求模型摘录的 `quote` 必须与用户原答逐字节（含换行符 `\r\n` vs `\n` 与连续空格）100% 子串匹配，模型在 JSON 输出中将多行代码/段落折叠为单空格时会导致合法点评被直接抛错丢弃；`12, 35, 43-44, 50` 报错硬编码中文。
- **更优替代方案**：先对 `attempt.answer` 与 `feedback.quote` 做仅限连续空白折叠与 `\r\n -> \n` 的轻量归一化后再验证真实引用包含关系，避免换行格式差异误杀有效反馈。

### `apps/web/src/lib/career-coach/model.ts`
- **基础画像**：79 行 | 状态：`UI_LAB_ONLY` / `TEST_ONLY`（经全仓 `rg` 核实：**生产代码 `apps/web/src/` 引用 0 处**，仅被 `tests/career-coach-model.test.ts`、`tests/career-growth-loop.test.ts`、`tests/ui-lab/career-coach.tsx`、`tests/ui-lab/career-growth.tsx` 4 个测试/实验室文件引用！） | 角色：直接从浏览器端拼装 Prompt 调用模型生成职业教练结果的旧版生成器 `createCoachGenerator`（生产环境已迁移至后端 `CoachGuidanceTaskClient`）。
- **目录与职责放置审视**：文件第 `29` 行注释已自述 `"Explicit transport seam for isolated protocol tests; production uses CoachGuidanceTaskClient"`，将仅供测试与 UI Lab 使用的直连生成器留在 `src/lib/career-coach/` 易误导后续维护者以为前端仍直发 LLM 请求。
- **逐行缺陷、安全、多租户与性能审计**：
  - **测试/实验室接缝滞留生产源码树且 `new URL` 未捕获格式错误**（`18, 62`）：`validateConfig` 第 `18` 行直接执行 `const address = new URL(value.baseUrl)`，若 `LlmConfigSchema` 放行了非标准 URL 字符串会抛出原生 `TypeError: Invalid URL` 而非第 `15` 行的受控中文提示。
- **更优替代方案**：将该离线协议测试接缝迁入 `packages/agent-contracts` 测试辅助包或 `apps/web/tests/helpers/`，并对 `new URL(value.baseUrl)` 包裹 `try/catch`。

### `apps/web/src/lib/career-coach/output-schema.ts`
- **基础画像**：1 行 | 状态：`UI_LAB_ONLY` / `TEST_ONLY`（仅被同目录 `career-coach/model.ts:3` 引用 1 处，无任何生产运行时可达路径） | 角色：重导出 `@better-me/agent-contracts/career-coach-output` 的 `coachOutputSchema` 单行垫片。
- **目录与职责放置审视**：无意义的间接单行转发文件。
- **逐行缺陷、安全、多租户与性能审计**：
  - `1` 行仅做原样转发，随 `career-coach/model.ts` 一起脱离了生产调用链。
- **更优替代方案**：在 `career-coach/model.ts` 中直接从 `@better-me/agent-contracts/career-coach-output` 导入并删除此单行垫片文件。

### `apps/web/src/lib/career-coach/practice.ts`
- **基础画像**：128 行 | 状态：`ACTIVE`（生产引用 1 处：`components/CareerPractice.tsx`，测试引用 1 处） | 角色：内置状态迁移编程练习题定义，以及基于无同源权限 `sandbox="allow-scripts"` iframe + 冻结全局网络 API 的 Blob Worker 代码沙箱执行与宿主侧独立判分器。
- **目录与职责放置审视**：沙箱安全隔离设计非常考究（不加 `allow-same-origin`、CSP `connect-src 'none'`、`Object.defineProperty` 抹除 Worker 全局 API、在主线程而非不可信沙箱内判分），但硬编码唯一一道死题 `TRANSITION_EXERCISE`（`4-10`），应拆分为通用浏览器 JS 沙箱运行器（`src/lib/sandbox/opaque-js-runner.ts`）与题目数据包。
- **逐行缺陷、安全、多租户与性能审计**：
  - **内联 `<script>` 模板插值含 `</script>` 闭合标签截断风险**（`83-101`）：虽然 `workerScript`（`56-73`）是静态常量，但通过 `` `... ${JSON.stringify(workerScript)} ...` `` 直接拼入 HTML `srcdoc` `<script>` 块内时，若未来维护者在 `workerScript` 字符串中写入 `"</script>"` 字面量，`JSON.stringify` 不会转义 `</script>`，将直接提前截断外层 `<script>` 标签破坏沙箱脚本！
  - **双向 `postMessage(..., '*')` 通配目标源**（`86, 100, 105, 112`）：opaque iframe 与父窗口间使用随机 `token` 鉴别，但 `parent.postMessage({ token, ...result }, '*')`（`86`）会把用户练习执行输出广播给父窗口上下文。
- **更优替代方案**：在主窗口使用 `MessageChannel` 将专属 `MessagePort` 移交沙箱 iframe 替代全局 `window` 通配 `postMessage('*')`，并对注入 `<script>` 的 JSON 做 `<` -> `\u003c` 转义，同时支持多题库动态加载。

### `apps/web/src/lib/career-coach/state.ts`
- **基础画像**：166 行 | 状态：`ACTIVE`（生产引用 18 处，测试引用 41 处） | 角色：职业成长状态（分析记录、学习计划采纳、历史归档、任务打卡、训练营观测回执入库与逾期进度计算）纯状态变换函数集。
- **目录与职责放置审视**：高纯度不可变领域逻辑（包含键序无关的 `canonicalContext` FNV-1a 指纹 `16-31`），建议随 `career-coach/` 迁入 `src/features/career-coach/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **`addCareerTrainingEvidence` 使用键序敏感的 `JSON.stringify` 比对目标对象**（`103`）：同一文件第 `16-25` 行明明已经实现了抗键序重排的 `canonicalContext`，但第 `103` 行却直接写 `JSON.stringify(current) !== JSON.stringify(career)`，若服务端返回的 `career` 字段顺序与本地 `resolveCareerTrainingTarget` 构造顺序不同，会导致合法的训练证据被误拒报错 `"无法核对练习的原计划与任务关联"`！
  - **跨时区本地午夜解析隐患**（`155, 161`）：`new Date(`${active.startDate}T00:00:00`)` 与 `due.setDate(due.getDate() + task.week * 7)` 在夏令时切换日或跨时区旅行时会产生小时偏移；全文件异常文案（`49, 60-65, 72, 78, 88-91, 104-106`）硬编码中文。
- **更优替代方案**：在第 `103` 行复用 `canonicalContext` 进行结构等价核对，对纯日历日期采用 `YYYY-MM-DD` 整数天计算替代本地 `Date` 时分秒运算。

### `apps/web/src/lib/career-coach/storage.ts`
- **基础画像**：123 行 | 状态：`PARTIAL_DEAD`（生产引用 52 处，测试引用 62 处；未外部引用导出：`defaultCoachRepository`） | 角色：成长教练状态仓库接口、内存测试桩、本地 IndexedDB CAS 仓库与宿主归属仓库（`captureCoachRepository`）。
- **目录与职责放置审视**：清晰的数据持久化层（含防删除复活旧版本的墓碑单调递增 `revision` 设计 `92-96`），建议归入 `src/features/career-coach/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **`IndexedDbCoachRepository.open()` 超时后遗留悬空未关闭数据库连接**（`49-57`）：当 `indexedDB.open` 超过 5000ms 触发 `timer` `reject`（`52`）并将 `this.database = undefined` 清空后，若底层 `request.onsuccess` 随后延迟到达（`54`），它仍会持有已打开的 `IDBDatabase` 实例且未被 `db.close()` 关闭，导致后续窗口连接或升级被该幽灵连接阻塞！
  - **3MB 上限采用 UTF-16 `.length` 而非 UTF-8 字节长度计量，且模块缓存 `owned` 退出登录不主动清空**（`89, 99-119`）：`JSON.stringify(next).length > 3_000_000` 对中文字符（每字 3 字节 UTF-8 但 UTF-16 `length === 1`）实际放行接近 9MB 载荷；模块级 `let owned`（`99`）在用户登出切回匿名态时仍保留上一用户的 `owner` 字符串与闭包引用。
- **更优替代方案**：仿照 `betterme-agent/storage.ts:105` 增加 `let settled = false` 标志，确保超时后迟到的 `onsuccess` 立即执行 `request.result.close()`；在登出时清理 `owned` 缓存并移除死导出 `defaultCoachRepository`。

### `apps/web/src/lib/career-coach/types.ts`
- **基础画像**：2 行 | 状态：`ACTIVE`（生产引用 99 处，测试引用 28 处） | 角色：转发 `@better-me/agent-contracts/career-coach` 共享契约的桶文件。
- **目录与职责放置审视**：保持前端历史相对导入路径稳定的薄契约转发层。
- **逐行缺陷、安全、多租户与性能审计**：
  - 无运行时逻辑缺陷；但 `99` 处内部模块经此二次转发而非直接依赖 `@better-me/agent-contracts/career-coach`，多了一跳模块图解析。
- **更优替代方案**：随目录迁移逐步直接从 `@better-me/agent-contracts/career-coach` 导入，或仅在 `career-coach/index.ts` 保留统一出口。

### `apps/web/src/lib/career-coach/use-career-coach.ts`
- **基础画像**：194 行 | 状态：`ACTIVE`（生产引用 1 处，测试引用 1 处） | 角色：带跨卸载草稿暂存（`WeakMap<CoachRepository, ...>`）、串行写入排水、CAS 冲突保护与登出前防丢拦截的 `useCareerCoach` 状态管理 Hook。
- **目录与职责放置审视**：并发与生命周期边界考虑十分周密，应迁入 `src/features/career-coach/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **组件不卸载切换账号时默认仓库固定在挂载时刻**（`51-53`）：`const [defaultRepository] = useState(captureCoachRepository);` 仅在首次渲染捕获一次仓库实例；若父组件未按当前 `ownerId` 设置 React `key` 强制重挂载，用户登录或切换账号后 `useCareerCoach` 仍会继续读写挂载时的旧仓库（匿名 IndexedDB 或前任账号仓库）！
  - **全部恢复与冲突提示文案硬编码中文**（`33, 48, 105, 116, 129, 145, 158, 165`）：英文界面下出现存储异常时无法显示英文指引。
- **更优替代方案**：订阅当前 `principalId` 并在账号变更时自动重捕获 `captureCoachRepository()` 触发 `loadWorkspace()`，将错误提示接入 `t()` 本地化。

### `apps/web/src/lib/layout-compiler/README.md`
- **基础画像**：141 行 | 状态：`ACTIVE`（模块级英文技术契约文档） | 角色：详述简历版式编译器在隔离 DOM 测量、有界候选迭代、受保护词法守卫、独立语义复核与真实 PDF/DOCX 最终字节回读核验之间的严格证据边界。
- **目录与职责放置审视**：全仓文档质量最高的英文模块规范之一，明确界定了 `dom-estimate` 与 `pdf-final`/`docx-final` 不可混同的工程准则。
- **逐行缺陷、安全、多租户与性能审计**：
  - 第 `53` 行残留内部开发任务编号措辞 `"completion of feature #3"`，作为开源技术文档略显内部化。
- **更优替代方案**：将 `"feature #3"` 替换为自解释的架构里程碑描述，随排版引擎抽离为独立 `@better-me/layout-compiler` 包对外复用。

### `apps/web/src/lib/layout-compiler/compiler.ts`
- **基础画像**：323 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，测试引用 1 处；5 个未外部引用导出：`LayoutText`、`SemanticCheck`、`LayoutCompilerOptions`、`LayoutCompileEvent`、`LayoutProposal`） | 角色：有界多轮版式优化提议编译器（基线测量 → 候选生成 → 词法保护与独立语义复核 → 隔离重测 → 惩罚分下降选优）。
- **目录与职责放置审视**：纯宿主无关的文档排版求解器核心（完全不触碰业务持久化，可推广至报告、合同、学术简历等任意打印文档编排），非常适合提升为独立通用包 `packages/layout-compiler`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **8pt 字号向下兼容特判写死单一定点数 `=== 8`**（`133-134, 233`）：为兼容历史 8pt 简历视图，硬编码 `input.parameters?.bodyFontPt === 8`，若历史视图存有 `8.5`pt 则直接报 `"Layout parameter outside readability bounds: bodyFontPt"` 失败而非平滑保持原字号基线测量。
  - **每轮候选发现 `penalty === 0` 即刻提前终止，可能错过更少改字量的零惩罚方案**（`306`）：一旦同轮首个候选使 `penalty === 0` 立即 `return finish("proposed", ...)`，即便同批次后一个仅微调行距（零改字！）的候选也能达到 `penalty === 0` 也不会被评估。
- **更优替代方案**：优先评估纯排版参数候选（零文本替换）再评估改词候选，将 `bodyFontPt === 8` 泛化为允许不低于原始输入字号（`>= Math.min(9, input.parameters?.bodyFontPt ?? 9)`），并收敛内部类型导出。

### `apps/web/src/lib/layout-compiler/diagnostics.ts`
- **基础画像**：188 行 | 状态：`ACTIVE`（生产引用 3 处，经 `./index.ts` 被多项单测覆盖） | 角色：基于实测块/行几何矩形检测页面尾部大留白、孤立尾页、跨页悬空标题、末行单字寡行与容器溢出裁切的纯诊断评分器。
- **目录与职责放置审视**：零副作用纯几何规则诊断器，适合随 `layout-compiler` 升格为通用排版质量引擎。
- **逐行缺陷、安全、多租户与性能审计**：
  - **大页数/多块文档上使用 `Math.max(...array)` 展开参数与重复 `placementsFor` 计算**（`95-96, 110, 137, 143`）：第 `95` 行先 `flatMap` 计算了一次所有块的 `placementsFor`，第 `137` 与 `143` 行在遍历 `ordered` 时又对每个块及后续同栏块重复调用 `placementsFor`；且 `Math.max(...all.map(...))`（`96`）在上限 `50,000` 行（`31`）贴近栈参数帧阈值（约 65,536 参数）时有潜在调用栈压力。
- **更优替代方案**：按 `block.id` 缓存单次计算的 `Placement[]`，并用 `reduce` 替代大数组 `Math.max(...)` 展开。

### `apps/web/src/lib/layout-compiler/dom.ts`
- **基础画像**：306 行 | 状态：`PARTIAL_DEAD`（生产引用 1 处，经 `./index.ts` 被单测覆盖；未外部引用导出：`DomLayoutOptions`） | 角色：在真实 210mm 离屏打印宽度根节点上等待字体与图片就绪、逐码点测量 `Range.getClientRects()` 行框并剔除缩放矩阵的只读 DOM 几何采集器。
- **目录与职责放置审视**：处理了 CJK 单行标题字体 em-box 与 CSS `line-height` 差异（`270-279`）、3D/旋转非轴对齐拒绝等棘手浏览器排版细节，工程完成度极高。
- **逐行缺陷、安全、多租户与性能审计**：
  - **逐字符调用 `range.getClientRects()` 带来的长文档主线程同步测量耗时**（`112-140`）：`measureLines` 对全简历最高 `18,000` 个字符（`246`）在同步循环中**逐个码点**执行 `range.setStart` -> `range.setEnd` -> `Array.from(range.getClientRects())`！在数千字双页简历且迭代测试 9 个候选版式时，累计产生上万次同步浏览器强制布局读取（Layout / Text shaping query），易触发 >50ms Long Task（因 `check()` 仅同步检查超时而不 `await` 让出事件循环）。
  - **已废弃的 `range.detach()` 调用**（`144`）：`Range.prototype.detach()` 在现代 DOM 规范中早已是空操作（deprecated no-op）。
- **更优替代方案**：先检查整段文本节点 `range.getClientRects()` 行数——若单节点只有 1 个矩形则直接 $O(1)$ 生成单行，多行时用二分查找换行断点（将每段 $O(L)$ 次 `getClientRects` 降至 $O(K \log L)$，$K$ 为折行数！），并在块间适当让出宏任务时间片避免卡顿主线程。

### `apps/web/src/lib/layout-compiler/final-artifact.ts`
- **基础画像**：220 行 | 状态：`PARTIAL_DEAD`（生产引用 3 处，经 `./index.ts` 被单测覆盖；未外部引用导出：`FinalLayoutIntegrityCheck`、`FinalLayoutLinkCheck`、`FINAL_LAYOUT_LIMITATIONS`） | 角色：对可信导出器生成的真实 PDF / DOCX（含配套分页 PDF）字节流执行 SHA-256 复算、康熙部首/连字窄域对称兼容正文核对、超链接集合比对与页级几何独立诊断。
- **目录与职责放置审视**：极为严谨的最终产物防篡改/防退化验收门禁（明确禁止退回 DOM 估算且精细处理了 Chromium/Skia PDF 提取中的康熙部首 `U+2F00–U+2FD5` 陷阱 `112-119, 192-196`），内聚于 `src/lib/layout-compiler/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **每次检查对上限 20MB 的二进制文件连续制作 2–3 份完整内存拷贝**（`108, 178, 181`）：`artifact.bytes` 先在第 `178` 行被 `new Uint8Array(...)` 拷贝一份，传入 `finalArtifactSha256`（`108`）又 `new Uint8Array(bytes)` 拷贝第 2 份，传入 `parse`（`181`）再拷贝第 3 份（`pdfjs-final.ts:137` 内还会再拷贝第 4 份！）；对于 DOCX + 渲染 PDF 双产物（各最高 20MB），瞬时峰值内存翻倍明显。
  - **诊断文案混杂中英文**（`153-208` 中文 vs `diagnostics.ts` / `compiler.ts` 英文）：同一 `layout-compiler` 包内 `compiler.ts`/`diagnostics.ts`/`dom.ts` 全用英文返回 `detail`/`limitations`，而 `final-artifact.ts` 与 `pdfjs-final.ts` 却硬编码中文。
- **更优替代方案**：在入口处冻结或建立单一自有 `Uint8Array` 副本后直接将只读视图传入 `crypto.subtle.digest`（支持 `BufferSource` 无需二次拷贝），统一模块语言风格或返回结构化状态码由 UI 层本地化。

### `apps/web/src/lib/layout-compiler/final-source.ts`
- **基础画像**：48 行 | 状态：`ACTIVE`（生产引用 1 处，经 `./index.ts` 被单测覆盖） | 角色：从已挂载的源简历模板 DOM 独立抓取可见渲染文本（含 CSS `text-transform` 还原）、分块锚点与超链接列表，作为最终导出文件完整性对账基准。
- **目录与职责放置审视**：内聚于 `src/lib/layout-compiler/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **块选择器排除嵌套容器时漏掉混排直接文本子节点，且忽略 `<h4>`–`<h6>`**（`36-42`）：`element.querySelector("h1,h2,h3,p,li,footer")`（`37`）当 `<li>` 内嵌套了 `<p>` 且 `<li>` 自身还有前置裸文本节点时，外层 `<li>` 因包含 `<p>` 被整体跳过，导致前置裸文本只进全文 `bodyText` 而不进 `blocks`；此外 `dom.ts:73` 采集 `h1`–`h6`，此处仅采集 `h1`–`h3`（`36, 40`），两者块粒度定义不完全对称。
  - **对每个文本节点逐级向上重复调用 `getComputedStyle` 检查 `hidden`**（`10-17, 24`）：深层 DOM 树上对数千文本节点反复沿祖先链读取 `getComputedStyle` 存在冗余计算。
- **更优替代方案**：利用 `TreeWalker` 的 `NodeFilter.FILTER_REJECT` 在遇到隐藏子树时一次性剪枝整棵子树避免逐文本节点回溯祖先，并对齐 `h1`–`h6` 标题层级选择器。

### `apps/web/src/lib/layout-compiler/index.ts`
- **基础画像**：7 行 | 状态：`ACTIVE`（生产引用 7 处，测试引用 11 处） | 角色：`layout-compiler` 子模块统一桶导出入口（刻意不重导出重型 `pdfjs-final.ts` 以保持按需动态加载）。
- **目录与职责放置审视**：桶入口对 `pdfjs-final.ts` 的懒加载隔离意识很好，避免将 `pdfjs-dist` 拖入常规编译主路径。
- **逐行缺陷、安全、多租户与性能审计**：
  - `1-7` 全部采用宽泛 `export *`，将 14 个无外部消费者的内部辅助类型一并暴露。
- **更优替代方案**：收敛为精确的公共符号具名导出列表。

### `apps/web/src/lib/layout-compiler/pdfjs-final.ts`
- **基础画像**：197 行 | 状态：`ACTIVE`（生产引用 1 处：`final-artifact.ts:167` 动态按需导入，测试引用 1 处） | 角色：基于 PDF.js 真实解析导出 PDF 字节流的页尺寸、字形矩阵、Chromium Type3 内嵌 `FontBBox`/`FontMatrix` 纵向边界、图形状态栈图片变换与 URI 批注链接。
- **目录与职责放置审视**：深入解决了 Chromium/Skia 导出 CJK 子集 Type3 字体缺失 `ascent` 的硬核底层难题（`117-129`），内聚于 `src/lib/layout-compiler/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **设置模块全局 `sdk.GlobalWorkerOptions.workerSrc` 可能与其他 PDF.js 调用方互相覆写**（`17-20`）：每次调用 `loadBrowserPdfJs` 都会直接写全局单例 `sdk.GlobalWorkerOptions.workerSrc = workerUrl`；若主应用简历导入模块配置了不同的 Worker 包装器会产生全局副作用。
  - **源文本块重复出现时静默放弃块级锚点映射**（`38-41`）：`normalizedBody.indexOf(normalized, start + 1) >= 0` 对文档中出现两次及以上的相同短标题（如多段经历同名的 `"核心贡献"` 或相同时间段标题）全部退回 `unmatched`，无法按阅读顺序 `order` 贪心对齐；且 `10-13` 行 `union` 使用 `Math.min(...rects.map(...))` 数组展开。
- **更优替代方案**：在 `textBlocks` 中支持按单调递增的字符偏移游标顺序匹配重复短标题，用循环求极值替代 `union` 中的 `...rects.map` 展开。

### `apps/web/src/lib/layout-compiler/protection.ts`
- **基础画像**：51 行 | 状态：`PARTIAL_DEAD`（生产引用 2 处，经 `./index.ts` 被单测覆盖；未外部引用导出：`ProtectedTextKind`、`TextProtectionResult`） | 角色：版式微调改写候选文本的双侧受保护词法守卫（锁定数字单位、实体反引号、否定词、限定词、归因词、证据引用及其相对出现顺序）。
- **目录与职责放置审视**：内聚于 `src/lib/layout-compiler/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **单字中文高频虚词（`不`、`未`、`无`、`仅`、`只`、`约`、`人`、`个`、`次`）双向词频与顺序强锁导致高假阳性误杀**（`9-15, 39-49`）：
    1. 正则将单个汉字 `不|未|无`（`13`）、`仅|只|约`（`14`）、`设计|实现|维护|团队|个人`（`15`）全部列为受保护 span 且要求改写前后**出现次数与排列顺序 100% 恒等**；例如把啰嗦的 `"不仅实现了日志采集，还维护了告警面板"` 精简润色为 `"实现日志采集并维护告警面板"`（去掉关联词“不仅”中的 `"不"` 和 `"仅"`），本身完全保持原意甚至更精炼，却会立即被判定违反 `negation ("不")` + `qualifier ("仅")` 直接拒绝！
    2. `occurrences`（`18-23`）使用非重叠步进 `index + token.length` 且在英文标识符内部不做边界锚定时（如 `10` 行中文数字 `一` 出现在成语 `统一架构` -> `统一化` 时虽未命中单位，但 `"一行代码"` 精简掉量词即被锁死）。
- **更优替代方案**：在中文匹配中排除现代汉语常见非否定连词短语（如 `"不仅"`、`"不但"`、`"不论"`、`"不妨"`、`"不断"`），将硬性词频拦截聚焦于事实数字、专有实体、明确否定判断与个人/团队归属边界，降低对正常中文压缩改写的误伤率。

### `apps/web/src/lib/layout-compiler/types.ts`
- **基础画像**：172 行 | 状态：`PARTIAL_DEAD`（生产引用 99 处，测试引用 28 处；未外部引用导出：`LayoutUnavailableReason`、`UnavailableLayout`、`LayoutIssueKind`） | 角色：版式编译器核心几何、A4 页面规格（`210×297mm` @ `96dpi`）、诊断报告与最终文件回执类型契约。
- **目录与职责放置审视**：契约边界清晰，纯类型与无副作用常量（`Object.freeze` 保护 `A4_PAGE`，`24-28`），内聚于 `src/lib/layout-compiler/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `A4_PAGE`（`24-28`）目前仅内置 A4 单一纸张规格，面向北美市场开源时缺少 `US_LETTER_PAGE`（`215.9×279.4mm`）标准纸张常量；3 个辅助类型无外部直接引用。
- **更优替代方案**：补充 `US_LETTER_PAGE` 标准打印规格常量，方便国际化简历与文档排版复用。

### `apps/web/src/lib/skill-constellation/README.md`
- **基础画像**：83 行 | 状态：`ACTIVE`（模块级英文架构契约文档） | 角色：定义回执绑定的三维技能—岗位星图（`AtlasSkillConstellation`）宿主注入协议、虚拟节点非地理声明与 WebGL 失败无损回退 DOM 列表准则。
- **目录与职责放置审视**：文档诚实严谨（明确指出虚拟节点仅代表技能证据交集而非地理位置或录用概率），随 `src/lib/skill-constellation/` 放置恰当。
- **逐行缺陷、安全、多租户与性能审计**：
  - 第 `60-62` 行坦诚记录了当前架构技术债：`Job Atlas` 尚未暴露共享 `Viewer`，导致每次打开技能星图都会在 `CareerStudioWorkspace` 内额外实例化**第二个独立的重型 Cesium `Viewer` WebGL 上下文**！
- **更优替代方案**：按文档规划打通宿主共享 `Viewer` 图层挂载或提取轻量化 Canvas/SVG 球面投影模式，避免单页并存多个重型 Cesium WebGL 实例。

### `apps/web/src/lib/skill-constellation/cesium-scene.ts`
- **基础画像**：198 行 | 状态：`ACTIVE`（生产引用 1 处：`AtlasSkillConstellation.tsx` 懒加载，测试引用 1 处） | 角色：基于本地 Cesium SDK（无外部地图 Token/瓦片请求、按需渲染 `requestRenderMode: true`）构建技能虚拟节点与已核验岗位坐标连线的 3D 场景适配器。
- **目录与职责放置审视**：第 `2` 行反向引用 `../../components/atlas/map3d/config` 的 `SCENE_QUALITY` 与 `describeSceneFailure`，打破了 `components -> lib` 单向依赖；建议将共享 Cesium 配置下沉至 `src/lib/map3d/`，并将求职技能星图归入 `src/features/career-studio/skill-constellation/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **球面近似弧线与真实 WGS84 椭球终点拼接存在末段折角跳变**（`99-103, 159-162`）：中间弧线采样点通过 `point(vector)` 将单位向量线性换算经纬度并乘 `(radius - 1) * maximumRadius`（`100-102`），而最后一点被强行覆写为 `C.Cartesian3.fromDegrees(entry.longitude, entry.latitude)`（`162`）；由于地心纬度（geocentric latitude `asin(z/r)`）与 WGS84 大地纬度（geodetic latitude）在中纬度相差最多约 `0.19°`（~21km），第 `segments - 1` 个采样点到终点 `segments` 会出现近地段约 20km 的折线偏折（高倍率 `focus` 拉近至 `180km` 视角 `182` 时肉眼可见连线末端歪斜）！
  - **画布文案与错误全为硬编码中文**（`13, 61, 75, 153`）：Cesium 实体标签 `"技能证据 · 虚拟节点"`（`153`）与底部版权栏（`61`）硬编码中文，英文模式下 3D 球体上仍渲染中文标签。
- **更优替代方案**：在笛卡尔空间直接从虚拟节点 `C.Cartesian3` 向真实椭球面终点 `C.Cartesian3.fromDegrees(lon, lat)` 做球面插值抬升（消除地心/大地纬度混算导致的 21km 末段偏折），将 `map3d/config` 下沉消除反向依赖，并传入双语标签配置。

### `apps/web/src/lib/skill-constellation/index.ts`
- **基础画像**：2 行 | 状态：`ACTIVE`（生产引用 2 处，测试引用 3 处） | 角色：`skill-constellation` 纯数据模型与类型契约桶入口（刻意隔离 `cesium-scene.ts` 以避免首屏静态打包 Cesium）。
- **目录与职责放置审视**：动静分离合理，有效保护了非 WebGL 路径的包体积。
- **逐行缺陷、安全、多租户与性能审计**：
  - `1` 行 `export * from "./model"` 顺带暴露了 4 个无外部直接引用的内部类型/辅助函数，无运行时隐患。
- **更优替代方案**：改为显式具名导出对外契约。

### `apps/web/src/lib/skill-constellation/model.ts`
- **基础画像**：180 行 | 状态：`PARTIAL_DEAD`（生产引用 32 处，测试引用 14 处；4 个未外部引用导出：`SkillConstellationJobMetadata`、`SkillConstellationEntry`、`SKILL_CONSTELLATION_LIMITATIONS`、`validSkillConstellationBinding`） | 角色：校验回执绑定的技能—岗位坐标连线、剔除同岗位冲突坐标、计算地球外部虚拟证据节点向量与球面大圆弧采样路径。
- **目录与职责放置审视**：纯几何与数据契约层（拒绝静默截断超限输入、同岗位出现冲突坐标全部置未知不绘制），适合迁入 `src/features/career-studio/skill-constellation/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - **连线 ID 去重在循环内对全量已接受 Map 做数组展开线性扫描（$O(N^2)$）**（`149`）：`if ([...entries.values()].some(item => item.id === link.id))` 在每次循环（最多 500 条）都重新分配 `entries.values()` 数组并线性查找，维护一个 `seenLinkIds = new Set<string>()` 即可 $O(1)$ 完成且在冲突删除时同步清理。
  - **同岗位重复去重依赖 `JSON.stringify` 属性顺序与单语中文拒绝原因**（`69-74, 115-150, 162-164`）：`skillIds` 顺序不同但集合相同的同一连线会被判为冲突而非等价去重；所有校验详情与限制说明硬编码中文。
- **更优替代方案**：用 `Set<string>` 维护已占用 `link.id`，对 `skillIds` 排序归一化后再比对同岗位等价连线，补齐双语状态文案并收敛内部导出。

### `apps/web/src/lib/skill-constellation/types.ts`
- **基础画像**：30 行 | 状态：`ACTIVE`（生产引用 99 处，测试引用 28 处） | 角色：技能星图 3D 场景生命周期状态、相机控制句柄与共享 Cesium `Viewer` 注入契约。
- **目录与职责放置审视**：第 `2` 行 `import type { SceneFailure } from "../../components/atlas/map3d/config"` 同样反向引用了 `components/atlas/` 下的类型定义。
- **逐行缺陷、安全、多租户与性能审计**：
  - 除第 `2` 行跨层反向类型引用（`lib -> components`）外，契约简洁清晰（强制区分 `renderedFrame: boolean` 真实首帧与仅实例化的伪就绪态）。
- **更优替代方案**：将 `SceneFailure` 与 WebGL 质量档位契约下沉至 `src/lib/map3d/types.ts`，理顺 `components -> lib` 单向依赖关系。

---

## Batch 7 阶段总结：Sequoia 桌面 OS 壳层内核、窗口管理、Genie 动画与 desktop.css 样式巨石 (batch7_desktop_core)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **“伪多窗口管理器”与 6 处硬编码职业应用目录 (`DesktopShell.tsx:258-268,668-694,1265-1353,2103-2180`, `DesktopWindow.tsx:11-29,738-801`, `DesktopDock.tsx:10-24,260-270`, `DesktopStageRail.tsx:20-395`)**：
  - 表面上壳层提供了 macOS Sequoia 风格的窗口分屏磁贴（`SnapMode` 10 种模式，弹窗标题甚至写着“分屏与多窗口布局” `DesktopWindow.tsx:738`）、台前调度 3D 侧栏、Dock 与启动台；但底层**并非真正的窗口管理器（Window Manager）**。全部 8 个核心工作区共享**唯一一个** `<DesktopWindow className="os-business-window">` 实例 (`DesktopShell.tsx:2103`)，切换应用仅仅是在同一个 `<section>` 上替换 `layoutKey={page}` 与单一 `children` 插槽——用户根本无法将“简历工作室”贴靠左半屏、同时将“机会与投递”或“AI 顾问”贴靠右半屏并排对照工作。
  - 缺乏声明式 `AppManifest` 注册表：8 个职业域页面与图标在 `DesktopDock.tsx:10-24,260-270`、`DesktopAppMenu.tsx:35-44`、`DesktopMenuDropdowns.tsx:160-172`、`DesktopShell.tsx:668-680,1265-1353,1792-1939`、`DesktopStageRail.tsx:20-395`（手写 8 套求职业务微缩 DOM 骨架如 A4 简历纸、ATS 徽章、`20-Node DAG`、`FactBase`）及 `WindowedLaunchpad.tsx:28-117` 中**重复硬编码 6 次**。甚至连同属壳层的 `IPhoneMirrorWindow` 都因未进入 `DesktopDock` 的 `items` 列表，最小化时被迫借壳飞入当前激活的任意业务工作区图标 (`DesktopShell.tsx:2233,2245`: `resolveDockTarget(page, true)` / `targetAppId: page`)。
  - 桌面壳层直接耦合垂直求职写库逻辑：`DesktopShell.tsx:495-535` 在 OS Shell 内部直接调用 `readOpportunityLibrary()` / `updateApplication()` / `saveOpportunityLibrary()` 拼接中文谈薪/入职备忘（`504-506` 在英文界面下仍硬编码写入中文 `[沙箱决胜台确认] 标记为首选跟进意向`）。
- **7,397 行 `desktop.css` 沉积岩巨石、`728` 处 `!important` 特异性军备竞赛与多层 `backdrop-filter` 合成税 (`desktop.css:1-7397`, `desktop-settings-polish.css:1-1486`, `window-resize.css:1-48`, `windowed-launchpad.css:1-595`, `app-menu.css:1-312`)**：
  - Batch 7 的 7 个 CSS 文件共 `10,651` 行，累计包含 **`728` 个 `!important`**（其中 `desktop.css` 单文件 `551` 个、`desktop-settings-polish.css` `88` 个、`windowed-launchpad.css` `58` 个、`app-menu.css` `20` 个、`window-resize.css` `10` 个）以及 **`42` 处 `backdrop-filter`**（`desktop.css` 占 `38` 处）。
  - 典型的跨文件 `!important` 自相残杀链：`window-resize.css:2` 对 `.os-desktop .os-business-window:not(.is-maximized)` 强加 `left: var(--window-x, 0px) !important; top: var(--window-y, 0px) !important`（特异性 `(0,3,0) + !important`），直接击穿了 `desktop.css:634-658,708-746` 中 `.os-window.is-split-right` / `.is-centered` / `.is-bottom-right` 的 `(0,2,0) + !important` 分屏定位；后续维护者未清理根因，而是在 `desktop.css:660-706` 再堆叠一层 `.os-desktop .os-window.os-business-window.is-*`（`(0,4,0) + !important`）反制覆盖。
  - 同一选择器在单文件内被反复推翻 3~4 次：`.os-window` 在 `desktop.css:47`、`67`、`513`、`5169` 被四次重定义背景与模糊半径；`.os-dock` 在 `desktop.css:61` 定义为 `position: fixed`，又在 `1454` 用 `position: absolute !important` 强行改写；`.os-settings-*` 在 `desktop.css:56-60`、`72-80`、`581-591`、`7095-7397` 与 `desktop-settings-polish.css:10-757` 五处重复定义并互相覆盖；`@keyframes os-stage-window-enter` 与完全相同的克隆体 `os-stage-window-enter-b` 在 `desktop.css:4620-4640` 定义后又在 `5870-5906` 被二次重定义。
  - 浮动窗口态下的多层实时背景模糊叠加：当窗口处于 `centered` / `split-*` / `custom` 浮动模式或开启台前调度侧栏时，顶栏 `::before` (`blur(24px)`)、浮动业务窗口 (`blur(30px) saturate(195%)` `desktop.css:5178`)、设置窗口 (`blur(30px)`)、Dock (`blur(28px)` `desktop.css:1502`)、控制中心/下拉菜单 (`blur(36px~40px)`) 与后台 `<video className="os-wallpaper-video">` (`DesktopShell.tsx:1682`) 同时处于活动合成层，造成极高的离屏高斯模糊采样带宽开销。
- **Genie 最小化引擎的 WebGL2 上下文泄漏、96MB 离屏纹理驻留与跨租户登出像素残留 (`GenieMinimizeOverlay.tsx:249-262,820-828,1086`, `captureWindowTexture.ts:22-26,40,114-140,1049-1633`, `DesktopShell.tsx:541-544`)**：
  - **每次最小化/还原泄漏 2 个探测 WebGL2 上下文**：`canRunGenieCanvas()` (`GenieMinimizeOverlay.tsx:249-262`) 未做任何结果缓存，每次调用都新建离屏 `<canvas>` 并执行 `probe.getContext("webgl2")` (`255`) 且从不调用 `WEBGL_lose_context.loseContext()`；一次点击最小化会在 `DesktopShell.tsx:917` 与 `GenieMinimizeOverlay.tsx:830` 连续调用两次，加上动画结束即卸载 `<canvas>` (`1086`) 反复销毁重建主 WebGL2 上下文，高频操作极易触达 Chromium 单页 8~16 个活动 WebGL 上下文硬上限并挤掉 `Atlas` 3D 地图或 `LoginGlobe` 的 WebGL 上下文。
  - **跨账号隐私快照未在登出时清理**：`captureWindowTexture.ts:40` 的模块级 `textureCache` 最多缓存 6 张 `2048×2048` 窗口快照 Canvas（峰值约 `96 MB` 未压缩像素缓冲），但 `clearWindowTextureCache()` (`138-140`) 仅在单测中被调用（生产代码 0 引用）；`DesktopShell.tsx:541-544` 监听 `"betterme:before-sign-out"` 时**漏调 `clearWindowTextureCache()`**，导致前一个登录账号的简历姓名、联系方式、薪资笔记或设置面板像素纹理在切换账号后仍驻留在内存中。
  - **主线程同步 DOM 光栅化阻塞**：`captureWindowTexture.ts:1049-1633` 在点击最小化的同步帧内手写遍历最多 `1,400` 个 DOM 节点，逐节点触发 `getComputedStyle`、`getBoundingClientRect` 与 `Range.getClientRects`，预算上限高达 `MAX_CAPTURE_MS = 120` ms（阻塞 60Hz 主线程逾 7 帧），且未按 CSS `z-index` 层叠上下文排序，导致粘性顶栏/浮层被后序文档流节点错误覆盖。
- **开发者个人机器路径硬编码与后台隐藏组件持续解码泄漏 (`DesktopMcpSettings.tsx:20`, `DesktopSourcesSettings.tsx:240`, `DesktopSettings.tsx:301,601,614`, `DesktopWallpaperSettings.tsx:73-91,488-496`)**：
  - `DesktopMcpSettings.tsx:20` 硬编码开发者本机绝对路径 `DEFAULT_CUA_BINARY_PATH = "<USER_HOME>/.local/bin/cua-driver"`，`DesktopSourcesSettings.tsx:240` 硬编码个人账号占位符 `nanfengovo`。
  - `DesktopShell.tsx:620,2192` 一旦打开过系统设置即永久保持 `<DesktopSettings>` 挂载（仅外层 `DesktopWindow` 置 `hidden={!settingsOpen}`），而 `DesktopSettings` 未感知窗口隐藏状态，导致 `DesktopWallpaperSettings.tsx:488-496` 中的本地视频壁纸预览 `<video autoPlay loop>` 在关闭设置窗口后仍在后台永久循环解码播放！

---

### Batch 7 逐文件台账（共 26 个文件，23,689 行）

### `apps/web/src/components/desktop/DesktopAppMenu.tsx`
- **基础画像**：`201 lines` | 桌面顶栏左侧当前应用切换下拉菜单（基于原生 `<details className="os-app-menu">` + 退出动画延迟关闭与工作区预热） | **状态**：`ACTIVE`（由 `DesktopShell.tsx:44,1758` 挂载，`CLOSE_MENUBAR_DROPDOWNS_EVENT` / `CLOSE_APP_MENU_EVENT` 由 `DesktopMenuDropdowns.tsx:10` 联动引用；`0` 个直接单测引用）。
- **目录与职责放置审视**：位于 `components/desktop/` 合理，但内部硬编码了 8 个职业应用列表 `apps` (`35-44`)，且与紧邻的 `DesktopMenuDropdowns.tsx`（“前往 / Go”菜单 `160-171`）功能高度重叠。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopAppMenu.tsx:35-44`：硬编码枚举 `resume` / `agent` / `opportunities` / `atlas` / `home` / `growth` / `resources` / `autopilot` 8 个固定应用，未从统一桌面应用注册表读取，也不包含已安装沙箱微应用 (`useInstalledMicroApps`) 或系统设置/真机镜像窗口。
  - `DesktopAppMenu.tsx:129-199`：**无障碍角色与键盘导航缺失**。使用 `<details>` + `<nav>` + 普通 `<button>` 实现菜单栏下拉框，既无 `role="menu"` / `role="menuitemradio"`，也未实现 `ArrowDown` / `ArrowUp` / `Home` / `End` 方向键焦点游走（对比 `DesktopMenuDropdowns.tsx:190-232` 实现了完整方向键导航，同一顶栏相邻两个菜单键盘行为割裂）。
  - `DesktopAppMenu.tsx:78-80` 与 `121-126`：退出动画同时依赖 `setTimeout(finishClose, 185)` 与 `onAnimationEnd` 双重触发；当 CSS 因媒体查询或 `data-perf-lite` 禁用动画时，关闭菜单需白等 `185ms` 定时器超时。
- **更优替代方案**：并入统一的 `DesktopMenuBarMenus` 组件，复用同一套 WAI-ARIA `menubar` / `menu` 焦点控制器（左右方向键可在应用主菜单与“桌面 / 窗口 / 前往”之间无缝横移），数据源改为订阅统一 `DesktopAppRegistry`。

### `apps/web/src/components/desktop/DesktopControlCenter.tsx`
- **基础画像**：`382 lines` | macOS / iOS 26 风格顶栏右侧控制中心浮层（含 AI 引擎/台前调度/顶栏隐藏磁贴、小组件/镜像开关、深浅色/专注/浮动/减动效 4 颗球形按钮，以及窗口透明度与背景模糊双滑块） | **状态**：`ACTIVE`（由 `DesktopShell.tsx:47,102,2033` 挂载；`0` 个直接单测引用）。
- **目录与职责放置审视**：放在 `components/desktop/` 合理，属于纯粹的 OS 壳层控制面板。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopControlCenter.tsx:17`：**冷启动包体膨胀耦合**。从 `"../AgentSidebar"` 导入 `useAgentSidebar`（而非轻量上下文 `"../agent-sidebar-context"`），将整棵重型 `AgentSidebar` 组件依赖树拉入桌面壳层首屏同步包。
  - `DesktopControlCenter.tsx:27,42,268-284` 结合 `DesktopShell.tsx:2033-2047`：**“专注视图”开关状态错绑 Bug**！`DesktopShell` 传入了 `focused={page === "resume" && focused}` (`2037`)，但**漏传了 `onToggleFocus` 回调**！导致用户点击“专注视图 / Focus”圆球按钮时执行 `277` 行兜底分支 `setDesktopPreferences({ menuBarAutoHide: !menuBarAutoHide, dockAutoHide: true })`——不仅永远无法切换 `focused` 状态（按钮 `aria-pressed={focused}` 永远不会点亮），还会静默篡改用户持久化的顶栏和 Dock 自动隐藏设置。
  - `DesktopControlCenter.tsx:30,45,196-208,220-234`：**不可达死 JSX 分支与死 Prop**。唯一调用方 `DesktopShell.tsx:2043,2045` 始终传入函数 `onToggleDesktopWidgets` 和 `onToggleIphoneMirror`，使 `196-208`（`⌘K 启动台` 按钮）与 `220-234`（`伴写栏 / Copilot` 按钮）成为 100% 不可达死分支，`onOpenLaunchpad` prop 传入后从未被消费。
  - `DesktopControlCenter.tsx:103-111`：声明 `role="dialog"` 打开时不将焦点移入面板首个控件，也不支持 Tab 边界管理，但 `79-85` 在捕获阶段全局拦截 `Escape` 关闭并把焦点拉回 `triggerRef`。
  - `DesktopControlCenter.tsx:335-346,366-377`：拖动透明度或模糊滑块的每一次 `onChange` 都直接调用 `setDesktopPreferences(...)` 触发同步 `localStorage` JSON 序列化落盘与全树 Context 广播，高刷拖动时产生主线程卡顿。
- **更优替代方案**：改从 `"../agent-sidebar-context"` 导入 `useAgentSidebar`；在 `DesktopShell` 显式透传 `onToggleFocus`（或将专注模式收敛为 OS Shell 原生窗口状态，不再限定 `page === "resume"`）；删除死分支与冗余 `onOpenLaunchpad` prop；滑块拖动期间先通过 CSS 变量实时预览，`onPointerUp` / `onKeyUp` 再落盘 `setDesktopPreferences`。

### `apps/web/src/components/desktop/DesktopDock.tsx`
- **基础画像**：`755 lines` | macOS 程序坞组件（支持底/左/右三向停靠、自动隐藏边缘唤醒、4ms 固定步长半隐式弹簧物理放大引擎、Genie 四拍微交互联动、沙箱微应用固定图标及右侧 Agent 萌宠伴侣胶囊） | **状态**：`ACTIVE`（由 `DesktopShell.tsx:42,2303` 等 10 个生产文件与 6 个测试文件引用）。
- **目录与职责放置审视**：组件位于 `components/desktop/` 合理，但将全局路由联合类型 `DesktopPage` (`10`)、全局静态图标表 `desktopIcons` (`12-24`)、60Hz/120Hz 弹簧物理引擎 (`272-547`) 与业务伴写宠物胶囊 (`706-751`) 耦合在同一 755 行文件中。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/desktop/dock/desktopAppCatalog.ts`（抽离原 `10-24`、`260-270` 的应用 ID、多语言标题、图标资源 URL 与统一应用清单接口，同步供 MenuBar / Launchpad / StageRail 复用，目标 `~90` 行）；
  2. `src/components/desktop/dock/useDockMagnificationPhysics.ts`（抽离原 `26-31`、`272-547` 的高斯钟形曲线 + 4ms 子步长临界阻尼弹簧物理积分器与 `ResizeObserver` 几何测量缓存，目标 `~260` 行）；
  3. `src/components/desktop/dock/useDockMinimizeChoreo.ts`（抽离原 `33-38`、`130-258` 的 Genie 最小化四拍衔接状态机：自动探出、迎宾发光、水波纹冲击与还原弹跳定时器，目标 `~150` 行）；
  4. `src/components/desktop/dock/DockAgentCompanionCapsule.tsx`（抽离原 `75-80`、`706-751` 的右侧 3D 萌宠伴写状态胶囊，改从 `agent-sidebar-context` 订阅，目标 `~85` 行）；
  5. `src/components/desktop/DesktopDock.tsx`（仅保留 Dock 容器、边缘唤醒区与图标列表编排，目标 `~185` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopDock.tsx:2`：同 `DesktopControlCenter`，直接 `import { useAgentSidebar } from "../AgentSidebar"`，把重型伴写侧栏模块拉入首屏 Dock chunk。
  - `DesktopDock.tsx:281-282`：**未加空值守卫的 `window.matchMedia` 调用**。第 `104`、`109`、`114` 行均谨慎判断了 `window.matchMedia?.(...)`，但第 `281-282` 行 `useEffect` 内却直接调用 `window.matchMedia("(prefers-reduced-motion: reduce)")`，在未注入 `matchMedia` 桩的轻量 DOM / SSR 测试环境中会直接抛 `TypeError`。
  - `DesktopDock.tsx:599-610`：**违反 macOS 直觉的点击行为与虚假冷启动弹跳 Bug**。
    1. 第 `599-602` 行在 `!settingsOpen && page === id && !mainHidden` 时点击当前活跃应用图标会直接**最小化隐藏窗口**（这是 Windows 任务栏行为而非 macOS Sequoia Dock 行为，macOS 用户点击 Dock 图标预期是聚焦/置顶窗口）；
    2. 若当前 `settingsOpen === true`（系统设置浮在上方）且底层工作区已经是 `resume` (`!mainHidden`)，用户点击 Dock 上的 `resume` 图标想要切回底层窗口时，因 `!settingsOpen` 为假会跌落到 `608-609` 行执行 `triggerColdLaunch(id)`，对一个**早已打开的后台窗口**播放 620ms 冷启动弹跳动画。
  - `DesktopDock.tsx:12-24` vs `260-270`：`desktopIcons` 定义了 `mirror` 图标 (`21`)，但 `items` (`260-270`) 中没有 `mirror` 项，导致 `IPhoneMirrorWindow` 打开或最小化时在程序坞中完全没有对应槽位与运行指示点。
  - `DesktopDock.tsx:685-705`：固定的沙箱微应用图标全部写死复用同一个通用图标 `desktopIcons.microapp` (`700`)，忽略了 `InstalledMicroApp` 自身的图标/徽标元数据，且微应用不支持最小化态 (`data-minimized`) 与 Genie 目标停靠（`DesktopDock` 选择器仅用 `data-dock-microapp` 而 `GenieMinimizeOverlay.tsx:991` 仅查找 `[data-dock-app]`）。
- **更优替代方案**：建立动态 `DesktopWindowManager` + `AppManifest` 注册表，让核心工作区、系统工具（Settings、Device Mirror）与沙箱微应用共享统一的 Dock 槽位协议（含自定义图标、多窗口计数点、右键上下文菜单“置于前端 / 隐藏 / 固定在程序坞”），点击已激活应用聚焦最前窗口而非意外最小化。

### `apps/web/src/components/desktop/DesktopEvalSettings.tsx`
- **基础画像**：`776 lines` | 系统设置“领域基准评测 (Domain Evals)”面板（连接 `agent-host` 评测服务，支持离线 Meta-Eval、多通道矩阵启动器、SQLite 历史榜单、双运行回归 Diff 与单用例硬门禁检查器） | **状态**：`ACTIVE`（由 `DesktopSettings.tsx:29,622` 挂载，并在 `apps/web/vite.config.ts` 分包配置及 `tests/desktop-eval-settings.test.tsx` 中引用）。
- **目录与职责放置审视**：**职责错放**。长达 776 行的 AI 评测工作台（含完整排行榜表格、Diff 报告器、用例诊断树）并非轻量 OS 偏好设置项，塞在 `components/desktop/` 既污染了桌面壳层目录，又受限于 880×650 的窄设置窗口右栏，应迁移为独立的 `src/features/evals/` 模块或桌面“开发者评测工坊 (Eval Studio)”微应用。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/features/evals/useEvalWorkbench.ts`（抽离原 `21-33`、`62-299` 的目录/历史拉取、`AbortController` 竞态管理、多通道目标解析、运行触发与 Diff 状态机，目标 `~230` 行）；
  2. `src/features/evals/EvalMatrixLauncherCard.tsx`（抽离原 `307-544` 的离线 Meta-Eval 顶栏、API/ChatGPT/Native 通道勾选矩阵、套件芯片过滤与外发知情同意栏，目标 `~220` 行）；
  3. `src/features/evals/EvalRunHistoryTable.tsx`（抽离原 `35-52`、`546-618` 的 SQLite 历史运行排行榜与删除确认交互，目标 `~120` 行）；
  4. `src/features/evals/EvalRegressionDiffAndInspector.tsx`（抽离原 `620-773` 的双运行回归对比 KPI 与单用例硬门禁诊断列表，目标 `~180` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopEvalSettings.tsx:21-33,168-178`：**明文 API Key 二次回传与新旧配置源割裂**。直接从浏览器 `privateStorage` 读取旧版扁平 `better-me:llm-config` 中的明文 `savedLlm.apiKey`，并在 `173` 行将其拼入 HTTP POST 请求体发往 `client.runEval`；同时完全感知不到新版多账号模型选择器（Multi-Account Hub）中配置的多个 API 供应商账号。
  - `DesktopEvalSettings.tsx:50`：**国际化硬编码中文泄漏**。`formatRunCost` 未接收 `t` 函数，直接返回 `` `$0.00 (省 ${formatUsdCost(run.localReferenceUsd)})` ``，在英文界面 (`locale === "en"`) 下表格“Est. Cost”列出现中文“省”。
  - `DesktopEvalSettings.tsx:579-612`：**表格无障碍缺陷与高危删除零确认**。`<tr>` 绑定 `onClick={() => setSelectedRunId(run.id)}` (`582`) 无 `tabIndex` 或键盘选择入口；行尾删除按钮 (`600-610`) 单击即刻永久删除 SQLite 评测基线记录，无二次确认或撤销提示。
  - `DesktopEvalSettings.tsx:728-771`：当全量评测包含数十条用例×多门禁标签时，未做虚拟列表或折叠，且因外层 `<KeepAliveSlot active={tab === "evals"}>` (`DesktopSettings.tsx:621`) 永不卸载，全部 DOM 节点长期常驻内存。
- **更优替代方案**：API 评测目标改为仅向 `agent-host` 传递后端托管的 `accountId` / `credentialRef`（前端不接触也不回传明文 `apiKey`）；补齐 `formatRunCost(run, t)` 双语文案；为删除评测记录接入全局 `useConfirmation()` 确认框；将重型评测面板升级为独立可最大化的桌面开发者工具窗口。

### `apps/web/src/components/desktop/DesktopMcpSettings.tsx`
- **基础画像**：`542 lines` | 系统设置“MCP 本地连接”面板（生成 Claude Desktop / Cursor / Antigravity 的 stdio MCP JSON 配置，并提供本地 `cua-driver` 状态探测与 Gemini Computer Use 后台桌面任务执行器） | **状态**：`ACTIVE`（由 `DesktopSettings.tsx:28,501` 挂载，在 `vite.config.ts` 与 `tests/cua-mcp-settings.test.tsx` 中引用）。
- **目录与职责放置审视**：将“MCP 配置生成器”与“Gemini + Cua 实时桌面自动化交互控制台（含多步执行日志回显）”混在一个设置页内，后者属于任务执行器（Agent Runtime 动作台）而非静态系统设置，且内联了大量 `style={{ ... }}` 对象 (`37-63,231-539`) 绕过统一 CSS 令牌。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopMcpSettings.tsx:20,140`：**严重生产包个人路径泄漏**！第 `20` 行硬编码了开发者个人 macOS 用户名与家目录路径 `const DEFAULT_CUA_BINARY_PATH = "<USER_HOME>/.local/bin/cua-driver";`；当非本机用户或后端尚未返回 `binaryPath` 时，第 `140` 行直接回退到 `<USER_HOME>/.local/bin/cua-driver` 并渲染进面向用户的 Antigravity MCP JSON 配置框 (`170-174`)！应立即改为 PATH 命令名 `"cua-driver"` 或 `~/.local/bin/cua-driver`。
  - `DesktopMcpSettings.tsx:21,93`：硬编码旧版模型标识 `DEFAULT_CUA_GEMINI_MODEL = "gemini-2.5-pro"`，未与仓内当前主力 Gemini 模型配置源同步。
  - `DesktopMcpSettings.tsx:23-35,94,216,464-473`：从 `privateStorage` 读取明文 Gemini API Key 预填进 React `state` `<input type="password">`，并在 `runTask` (`216`) 中经请求体发往后端；且 `182` 行 `window.setTimeout(() => setCopied(false), 1800)` 在组件卸载时未清理定时器。
  - `DesktopMcpSettings.tsx:163-167`：生成的 Cursor / Antigravity MCP 配置硬编码开发态源码路径 `${cleanRepo}/apps/agent-host/src/career-mcp/local-cli.ts` 与 `node --import tsx`，在打包分发后的 Electron 桌面版（无源码树与 `tsx` 开发依赖）中完全无法启动。
- **更优替代方案**：移除 `<USER_HOME>/...` 个人路径，默认回退为 `"cua-driver"`，并在 Electron 环境下通过 `desktopApi` 自动探测真实安装路径与打包后 MCP 入口二进制；后台 Cua 任务执行统一走 `Agent Runtime` 宿主受控预算与审计回执通道（遵循 `CONTEXT.md:17-24`），不在设置面板另起一套独立模型调用循环。

### `apps/web/src/components/desktop/DesktopMenuBar.tsx`
- **基础画像**：`142 lines` | 桌面顶部菜单栏外层容器（负责自动隐藏与顶部 4px/8px 呼吸光丝边缘唤醒、`F10` 键盘呼出及右键“自动隐藏菜单栏”上下文菜单） | **状态**：`ACTIVE`（由 `DesktopShell.tsx:45,1747` 挂载；`0` 个直接单测引用）。
- **目录与职责放置审视**：放在 `components/desktop/` 非常契合，职责单一清晰（注释明确声明仅拥有共享桌面镀铬外壳）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopMenuBar.tsx:20,58`：**SSR / 无桩测试环境崩溃隐患**。`useState(() => window.matchMedia(POINTER_MEDIA).matches)` 与 `useEffect` 中的 `window.matchMedia(POINTER_MEDIA)` 未做 `typeof window !== "undefined" && typeof window.matchMedia === "function"` 守卫（同目录其他组件均有守卫）。
  - `DesktopMenuBar.tsx:40-41`：`hideLater` 通过 `!system.current?.querySelector("details[open]")` 判断子菜单是否打开，**只检查了原生 `<details[open]>`（即 `DesktopAppMenu`），漏检了基于 React 状态渲染的 `DesktopMenuDropdowns`（`.os-menubar-menu-trigger[aria-expanded="true"]`）**！当开启“自动隐藏菜单栏”后，用户用键盘展开“桌面 / 窗口 / 前往”菜单并将指针移出顶栏且焦点短暂落到非顶栏节点时，菜单栏会带着已展开的下拉框直接向上滑出屏幕隐藏。
  - `DesktopMenuBar.tsx:65-72`：全局监听无修饰键 `F10` 并 `event.preventDefault()`，未检查当前焦点是否位于终端模拟器、沙箱 iframe 或快捷键录制器。
- **更优替代方案**：为 `window.matchMedia` 补齐安全守卫；在 `hideLater` 中一并检查 `!system.current?.querySelector('[aria-expanded="true"]')` 以防止 React 下拉菜单展开期间误收起顶栏。

### `apps/web/src/components/desktop/DesktopMenuDropdowns.tsx`
- **基础画像**：`662 lines` | 桌面顶栏左侧三组系统菜单（“桌面 / Desktop”、“窗口 / Window”、“前往 / Go”）及全键盘方向键菜单栏控制器 | **状态**：`PARTIAL_DEAD`（组件 `DesktopMenuDropdowns` 由 `DesktopShell.tsx:46,101,1763` 挂载并被 `tests/desktop-minimize-choreo.test.tsx` 测试；导出接口 `DesktopMenuDropdownsProps` [`34`] 经 `rg` 全仓核查为 `0` 外部引用）。
- **目录与职责放置审视**：位于 `components/desktop/` 合理，但 3 个下拉菜单的全部静态 JSX 项、壁纸轮换表与菜单栏键盘控制器全堆在单一 662 行组件内，难以让当前活动应用动态注入应用专属菜单（如简历工作室的“文件 / 编辑 / 导出”菜单）。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/desktop/menubar/useMenuBarController.ts`（抽离原 `15-22`、`84-138`、`174-232` 的展开互斥、外部点击失焦关闭与 `ArrowLeft/Right/Up/Down/Home/End` 焦点状态机，目标 `~170` 行）；
  2. `src/components/desktop/menubar/DesktopMenuSections.tsx`（以声明式 `MenuSectionDescriptor[]` 数据结构抽离原 `24-31`、`140-172`、`290-656` 的“桌面 / 窗口 / 前往”菜单项配置与通用 `<MenuDropdownPanel>` 渲染器，目标 `~240` 行）；
  3. `src/components/desktop/DesktopMenuDropdowns.tsx`（保留菜单触发条与动态应用菜单扩展插槽，目标 `~120` 行，较原 662 行压缩声明式重复 JSX 约 130 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopMenuDropdowns.tsx:86-88`：**Render 期间同步 `setState` 反模式**。在函数组件渲染体顶层直接执行 `if (openMenuId !== null && openMenuId !== lastMenuId) { setLastMenuId(openMenuId); }`，每次切换菜单都会触发 React 额外的同步重渲染；用 `useRef` 记录退出动画期间的 `lastMenuId` 即可零重渲染解决。
  - `DesktopMenuDropdowns.tsx:465,565,162-169,653`：**虚假快捷键徽标与跨平台键符硬编码**！
    1. 第 `465` 行“最小化窗口”标注 `<kbd className="os-menubar-kbd">⌘M</kbd>`，但经 `rg` 核查全仓 `src/` **根本没有任何 `⌘M` / `Ctrl+M` 键盘监听器**（按下 `⌘M` 只会让浏览器/操作系统把整个浏览器窗口最小化，而不会触发 BetterMe 窗口最小化）！
    2. 第 `565` 行“窗口化毛玻璃启动台”标注 `<kbd>⌘K</kbd>`，但点击该菜单项打开的是 `WindowedLaunchpad`，而用户实际按下 `⌘K` 打开的却是 `CommandPalette` Spotlight 命令面板，快捷键提示与菜单动作货不对板！
    3. 全部快捷键文本（`⌘⇧W`、`⌘M`、`⌘K`、`⌘1`~`⌘8`、`⌘,`）硬编码 macOS `⌘` 符号，在 Windows/Linux 下未按 `isMacPlatform()` 映射为 `Ctrl+...`，也未读取用户在 `DesktopShortcutSettings` 中录制的自定义键位 (`useShortcuts()`)！
  - `DesktopMenuDropdowns.tsx:24-30,140-158`：`SCENIC_WALLPAPER_ROTATION` 硬编码了 5 张壁纸 URL 子集，与 `lib/preset-wallpapers.ts` 权威壁纸库脱节；且若用户当前启用了自定义本地上传壁纸（`customWallpaper.data?.enabled === true`），点击菜单“切换雪山/镜湖冰晶壁纸”只修改 `wallpaper` 偏好而不关闭 `customWallpaper.enabled`（对比 `DesktopWallpaperSettings.tsx:115-120` 专门处理了 `enabled: false`），导致在启用本地壁纸时点击该菜单弹出了“壁纸已切换” Toast 但桌面背景纹丝不动！
- **更优替代方案**：改用 `lastMenuIdRef` 消除渲染期 `setState`；所有菜单快捷键提示统一从 `useShortcuts()` + `formatShortcutTokens(..., isMacPlatform())` 动态派生，补齐窗口最小化真实快捷键或移除虚假的 `⌘M` 标签；切换预设壁纸动作抽为共享 `activatePresetWallpaper()` helper 以自动停用本地自定义壁纸覆盖态。

### `apps/web/src/components/desktop/DesktopSettings.tsx`
- **基础画像**：`684 lines` | macOS Sequoia 双栏系统设置总容器（承载外观、桌面与 Dock、快捷键、辅助功能、模型与推理、工具与授权、MCP 本地连接、外部来源与凭据、领域基准评测、联网与外部协作 10 个子面板及窄屏抽屉导航） | **状态**：`ACTIVE`（由 `app-shell/workspace-preload.ts:62` 与 `DesktopShell.tsx:93,2194` 懒加载挂载，在 `vite.config.ts` 与 `tests/agent-reader-settings-visibility.test.tsx` 中引用）。
- **目录与职责放置审视**：位于 `components/desktop/` 合理，但其中 5 个设置页（`appearance`、`desktop` 的 Dock 半部、`accessibility`、`connections`、`research`）仍直接内联在主文件 JSX 中，未像 `shortcuts` / `mcp` / `sources` / `evals` 一样拆分为独立子面板且缺少按标签页的 `lazy()` 按需分包（打开“外观”页即同步解析全部 10 个设置模块的 JS 与 CSS）。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/desktop/settings/AppearanceSettingsSection.tsx`（抽离原 `230-300` 的深浅外观卡片、工作台色板、语言切换与 3D 桌面萌宠/配饰设置，目标 `~110` 行）；
  2. `src/components/desktop/settings/DesktopAndDockSettingsSection.tsx`（抽离原 `301-493` 的壁纸挂载与 Dock 位置/尺寸/放大/透明度/模糊/最小化动效设置，目标 `~210` 行）；
  3. `src/components/desktop/settings/AccessibilitySettingsSection.tsx`（抽离原 `504-567` 的减少动效、暂停动态视频壁纸与 Lite 降级高可读模式面板，目标 `~95` 行）；
  4. `src/components/desktop/settings/ConnectionsAndResearchSections.tsx`（抽离原 `54-66`、`568-614`、`625-680` 的模型连接、ChatGPT 订阅账号、Agent 权限与外部检索协作边界卡片，目标 `~160` 行）；
  5. `src/components/desktop/DesktopSettings.tsx`（仅保留侧栏分类检索、窄屏导航头与 `lazy` 子面板按需路由壳层，目标 `~165` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopSettings.tsx:301,495,500,601,614,616,621` 结合 `DesktopShell.tsx:620,2187-2196`：**设置窗口关闭后子面板 `active` 状态永久悬空为 `true`**！`DesktopShell` 首次打开设置后令 `settingsMounted = true` 永不卸载 `DesktopSettings`，关闭设置仅将外层 `DesktopWindow` 设为 `hidden={true}`；由于 `DesktopSettings` 未接收 `windowOpen` / `visible` prop，当前停留的 `tab` 对应的 `<KeepAliveSlot active={tab === "..."}>`、`<ChatGptAgentControls active={tab === "connections"}>` (`601`) 与 `<AgentSettingsPanel active={tab === "tools"}>` (`614`) 在设置窗口关闭后依然认为自身处于前台激活态，持续运行后台轮询或预览视频解码！
  - `DesktopSettings.tsx:94` vs `DesktopDock.tsx:73`：**默认萌宠 ID 不一致缺陷**！当 `uiPreferences.agentPetId` 为 `undefined` 时，`DesktopDock.tsx:73` 默认解构为 `"pixar-corgi"`（桌面实际展示柯基），而 `DesktopSettings.tsx:94` 却默认解构为 `"mochi-cat"`（设置下拉框却显示选中糯米猫），造成初始状态显示与实际桌面宠物不一致。
  - `DesktopSettings.tsx:3`：直接 `import { AgentSettingsPanel } from "../AgentSidebar"`，并把 `DesktopEvalSettings` (`29`)、`DesktopMcpSettings` (`28`)、`DesktopSourcesSettings` (`30`) 全部静态顶层导入，导致用户仅仅打开系统设置改个深色主题，就要一次性下载并执行评测面板、MCP/Cua 面板、凭据管理面板与伴写侧栏全部代码。
  - `DesktopSettings.tsx:204-217`：窄屏快速分类条声明 `role="tablist"` 与 `role="tab"`，但缺少 `aria-controls` 且未实现 `ArrowLeft` / `ArrowRight` WAI-ARIA Tabs 键盘切换规范。
- **更优替代方案**：向 `DesktopSettings` 传入 `open={settingsOpen}`，使所有子面板 `active={open && tab === "..."}` 在窗口关闭时真正进入休眠态；统一从 `ui-preferences.ts` 导出单一 `DEFAULT_AGENT_PET_ID` 常量；对重型子标签页（`evals`、`mcp`、`sources`、`tools`）采用 `React.lazy` 独立 chunk 按需加载。

### `apps/web/src/components/desktop/DesktopShell.tsx`
- **基础画像**：`2329 lines` | Sequoia 桌面 OS 核心总装组件（统管动态航拍视频壁纸与遮挡裁剪、顶栏菜单与托盘、灵动岛、控制中心、通知栈、小组件层、台前调度 3D FLIP 换窗幻影、单实例业务窗口、系统设置窗口、沙箱微应用宿主、STAR 提词 HUD、iPhone 镜像窗口、窗口化启动台、Genie WebGL2 最小化编排与 Dock） | **状态**：`ACTIVE`（由 `App.tsx:75,1514` 挂载，在 `scripts/perf-bench/static-perf-guard.mjs` 及 12 个测试文件中引用）。
- **目录与职责放置审视**：**桌面壳层最大上帝组件**。2,329 行代码将“壁纸媒体播放器”、“顶栏系统状态栏”、“Genie 最小化飞行调度器”、“台前调度 FLIP 几何测量器”、“微应用机会库谈薪写库逻辑”与“全局键盘快捷键”全部塞进一个组件，任何微小状态变更（如 `ccOpen`、`trayExpanded`、`swapGhost`、`videoReadyState`）都在同一巨型闭包内调和。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/desktop/wallpaper/DesktopWallpaperStage.tsx`（抽离原 `247-257`、`1356-1745` 的预设/自定义本地壁纸 URL 安全校验、慢速航拍 `<video>` 生命周期、滚动期间暂停解码定时器与 420ms 交叉淡入淡出层，目标 `~340` 行）；
  2. `src/components/desktop/genie/useGenieWindowChoreography.ts`（抽离原 `258-268`、`376-428`、`586-611`、`796-1218`、`2229-2258`、`2277-2301` 的 Dock 落点反算、零闪烁 `pendingRecapture` 同步重采样、中途弹簧反转及主窗口/设置/镜像三端最小化与还原调度，目标 `~430` 行）；
  3. `src/components/desktop/stage/useStageSwapFlipGhost.ts`（抽离原 `300-309`、`402-406`、`696-791`、`2075-2101` 的台前调度 3D 换窗几何测量与出站飞回侧栏幻影渲染，目标 `~160` 行）；
  4. `src/components/desktop/menubar/DesktopStatusCluster.tsx`（抽离原 `108-242`、`1786-2030` 的 `MenuBarClock`、`MenuBarPerfButton`、Bartender 可折叠应用托盘与系统状态图标簇，目标 `~310` 行）；
  5. `src/components/desktop/DesktopShell.tsx`（仅保留 OS 桌面舞台编排、动态窗口槽位挂载与壳层事件总线桥接，目标 `~360` 行，并将原 `495-536` 的求职机会库写库逻辑外移至 `opportunities` 业务域监听器）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopShell.tsx:495-536`：**严重领域越界与英文模式中文硬编码污染用户资产**。OS 壳层直接读写职业机会库 `readOpportunityLibrary` / `saveOpportunityLibrary`，且 `504-506` 行将 `actionLine` 硬编码为纯中文 `` `[${stamp} 沙箱决胜台确认] 标记为首选跟进意向...` ``（未使用 `t()`），在英文语言环境下直接把中文字符串永久追加进用户的岗位 `application.notes` 数据资产中！
  - `DesktopShell.tsx:244-246,270-289`：**多租户 `localStorage` 未隔离**。`betterme.desktop.widgets.open`、`betterme.desktop.widgets.pinTop`、`betterme.desktop.tray.expanded` 直接读写全局裸 `localStorage` 而非按账号隔离的 `privateStorage`，共享设备切换账号时互相污染桌面布局开关。
  - `DesktopShell.tsx:541-544`：**登出钩子遗漏跨账号像素缓存清理**。`useShellEvent("betterme:before-sign-out", ...)` 仅重置了 `activeMicroApp` 与 `clearStarHudSession()`，**未调用 `clearWindowTextureCache()`**，也未关闭已打开的 `settingsOpen` / `iphoneMirrorOpen` / `iphoneRemoteControl` 会话状态，导致切换账号后上一用户的 Genie 窗口像素纹理快照及打开的子窗口状态残留。
  - `DesktopShell.tsx:330` vs `311-325`：`onHistory: () => void` 在 Props 类型中声明为必传属性 (`330`)，但在参数解构 (`311-325`) 中完全未取出、全文件 `0` 使用，属死 Prop 契约。
  - `DesktopShell.tsx:2233,2245`：**iPhone 镜像窗口最小化落点错位**。`IPhoneMirrorWindow` 最小化时调用 `resolveDockTarget(page, true)` 并将 `targetAppId` 设为当前业务 `page`（如 `resume` 或 `atlas`），导致手机投屏窗口被吸进毫不相干的“简历”或“岗位地图” Dock 图标，且无独立还原入口。
  - `DesktopShell.tsx:1964-1996`：**伪造系统硬件状态图标误导用户**。第 `1987` 行顶栏电池图标硬编码 `aria-label="电量与系统遥测状态 88%"` / `"Battery & system telemetry 88%"` 与固定电量条宽度，点击实际打开 AI Token 额度弹窗；第 `1964-1972` 行蓝牙图标 `aria-label="蓝牙与外设控制"` 点击仅开关控制中心，完全没有任何蓝牙/外设状态或能力。
  - `DesktopShell.tsx:2103-2180`：单实例 `<DesktopWindow>` 架构限制了整个桌面同一时刻只能展示 1 个业务工作区，且标题栏 `actions` (`2115-2177`) 硬编码了 `page === "resume"` 的“内容/设计/写作助手”按钮与 `page === "atlas" || page === "opportunities"` 的切换器，破坏了 OS Shell 对上层应用的领域无知性（Domain Agnosticism）。
- **更优替代方案**：引入多实例窗口栈 `WindowInstance[]`（支持任意两个工作区同时开启并排 `split-left` / `split-right`），各应用通过 `useRegisterWindowToolbarActions()` 或 `AppManifest` 声明自身标题栏动作；`before-sign-out` 统一调用 `clearWindowTextureCache()` 并重置所有打开的系统子窗口；将小组件/托盘偏好迁入账号隔离的 `uiPreferences`；移除伪造的 88% 电量与假蓝牙图标，替换为真实的 AI 预算徽章与连接健康指示器。

### `apps/web/src/components/desktop/DesktopShortcutSettings.tsx`
- **基础画像**：`161 lines` | 系统设置“快捷键”录制与冲突检测面板（支持按分类筛选、点击键帽实时捕获新组合键、`Backspace` 单项重置与一键全部恢复默认） | **状态**：`ACTIVE`（由 `DesktopSettings.tsx:27,496` 挂载并在 `vite.config.ts` 分包配置中引用；`0` 个直接单测引用）。
- **目录与职责放置审视**：位于 `components/desktop/` 合理，代码紧凑、职责边界干净。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopShortcutSettings.tsx:49-55`：**快捷键冲突检测覆盖不全**。`findShortcutConflict` 仅在 `SHORTCUT_DEFINITIONS` 内部互查冲突，**未校验 `DesktopShell.tsx:635-662` 中硬编码写死的全局快捷键**（`F8` 切换 iPhone 镜像、`F9` 镜像截图、`⌘⇧W` / `Ctrl+Shift+W` 切换桌面小组件、`⌘⇧H` / `Ctrl+Shift+H` 切换 STAR 提词器、`F10` 唤出隐藏顶栏、`Alt+Shift+P` 性能面板）！若用户将某个工作台动作录制为 `⌘⇧W` 或 `F8`，录制器不会报任何冲突，但按下时会同时触发两个全局动作。
  - `DesktopShortcutSettings.tsx:31-62`：当用户点击键帽进入 `recordingId !== null` 录制态后，如果用户未按 `Escape` 而是直接鼠标点击切换到其他设置分类或关闭系统设置窗口（因为外层 `<KeepAliveSlot active={tab === "shortcuts"}>` `DesktopSettings.tsx:495` **不会卸载组件**！），`recordingId` 仍保持非空！此时全局 `window.addEventListener("keydown", onKeyDown, true)` (`60`) 会**在后台劫持并吞掉用户后续在整个应用里的第一次键盘按键（`event.preventDefault(); event.stopPropagation()`）** 并意外改写快捷键！
- **更优替代方案**：给 `DesktopShortcutSettings` 传入 `active` prop（当 `!active` 或窗口失焦 `blur` / 外部点击 `pointerdown` 时自动清空 `recordingId`）；将 `F8`、`F9`、`F10`、`⌘⇧W`、`⌘⇧H`、`Alt+Shift+P` 全部纳入 `SHORTCUT_DEFINITIONS` 统一注册表，消除游离于冲突检测之外的暗桩热键。

### `apps/web/src/components/desktop/DesktopSourcesSettings.tsx`
- **基础画像**：`361 lines` | 系统设置“外部来源与凭据”面板（管理账号级外部来源库出境策略、OS 安全存储加密的只读 PAT 凭据库，以及遵循 OWASP SSRF 精确 Origin 绑定的受信企业内网实例） | **状态**：`ACTIVE`（由 `DesktopSettings.tsx:30,617` 挂载，在 `vite.config.ts` 与 `tests/track-d-workbench-regressions.test.tsx` 中引用）。
- **目录与职责放置审视**：安全模型设计扎实（三元组绑定 + OS Keychain 加密 + 精确协议/主机/端口内网白名单契合 `CONTEXT.md` 权威边界），可随设置子模块一起归入 `components/desktop/settings/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopSourcesSettings.tsx:240`：**硬编码个人账号标识**。平台登录名输入框占位符写死 `placeholder={t("如：nanfengovo", "e.g. nanfengovo")}`，暴露作者个人 GitHub ID，应改为中性示例 `octocat` / `your-handle`。
  - `DesktopSourcesSettings.tsx:222-227,304-309`：**多处下拉选项硬编码中文**。平台类型与内网实例 `<select>` 中的 `<option>` 文本（`"GitLab / 自建 GitLab"`、`"通用 Git"`、`"语雀"`、`"飞书"`、`"自建 GitLab"`、`"私有化 Gitee"`、`"内网 Git 服务"`、`"私有化语雀"`、`"私有化飞书"`、`"内网文档站点"`）全部未使用 `t(zh, en)`，在英文界面下直接显示中文下拉菜单。
  - `DesktopSourcesSettings.tsx:46-65`：`loadAll` 并发发出的 3 个异步请求无 `AbortController` 或卸载取消标志，慢网下快速重试易产生旧响应覆盖新状态竞态。
  - `DesktopSourcesSettings.tsx:182-193,272-285,341-353`：移除外部来源、删除加密 PAT 凭据、移除受信内网实例三个高危破坏性按钮均无二次确认，误触即刻物理删除系统钥匙串凭据。
  - `DesktopSourcesSettings.tsx:92-112`：`handleRegisterInstance` 在前端提交前未做基础 `new URL(instOrigin.trim())` 校验（例如用户粘贴带路径 `/group/repo` 或末尾斜杠的 URL 时未能即时给出前端字段级纠偏提示）。
- **更优替代方案**：清理个人 ID 占位符并为全部 `<option>` 补齐 `t(zh, en)` 国际化；为凭据与内网实例删除接入 `useConfirmation()` 二次确认；对 `instOrigin` 与 `credOrigin` 增加前端 URL Origin 规范化预览与 `AbortController` 请求生命周期保护。

### `apps/web/src/components/desktop/DesktopStageRail.tsx`
- **基础画像**：`554 lines` | macOS 台前调度（Stage Manager）左侧 3D 透视切换侧栏与 8 套工作区实时遥测微缩画布 (`StageWindowMiniPreview`) | **状态**：`ACTIVE`（由 `DesktopShell.tsx:48,103,684-691,2066,2094` 引用；`0` 个直接单测引用）。
- **目录与职责放置审视**：放在 `components/desktop/` 合理，但内部 `20-395` 行完完全全是针对 8 个求职/成长业务工作区手写的微缩 DOM 示意图（A4 简历纸、`FactBase`、`20-Node DAG`、岗位漏斗等），使通用桌面 OS 的台前调度器退化为硬编码业务静态画册。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopStageRail.tsx:20-395`：**通用扩展性为零**。每新增一个桌面应用或第三方沙箱微应用，都必须打开 `DesktopStageRail.tsx` 手写几十行微缩 DOM 与 `desktop.css`（`3783-4467` 行近 700 行专属微缩样式）！同时已打开的 `DesktopSettings`、`IPhoneMirrorWindow` 或 `SandboxedAppHost` 窗口完全不会出现在台前调度侧栏中。
  - `DesktopStageRail.tsx:431,439,495`：遗留属性 `recentPage?: DesktopPage | null` 已被 `recentPages` 数组取代，全仓无任何调用方传入 `recentPage`，属于死 Prop。
  - `DesktopStageRail.tsx:502-517`：**滚轮累积器跨时段误触发 Bug**。`handleWheel` 将 `event.deltaY` 累加进 `wheelAccumRef.current`，达到 `22px` 且间隔 `>=240ms` 即强制切换主工作区 `onNavigate(target)`！但当滚轮增量未满 `22px`（例如触控板轻扫 `15px`）时，**没有任何超时清零逻辑**；几分钟后用户指针再次掠过左侧边缘哪怕产生 `8px` 惯性滚轮，残留的 `15 + 8 = 23px` 会瞬间触发意外的工作区跳转！
- **更优替代方案**：在 `handleWheel` 中若 `now - lastWheelAtRef.current > 400` 先将 `wheelAccumRef.current` 归零再累加；移除死 Prop `recentPage`；将手写的 8 套业务微缩 DOM 替换为基于真实打开窗口栈的通用缩略图快照（可复用轻量化降采样的窗口预览帧或由各 `AppManifest` 自带的 `renderStagePreview` 插槽提供）。

### `apps/web/src/components/desktop/DesktopToastStack.tsx`
- **基础画像**：`155 lines` | 桌面右上角液态毛玻璃通知横幅栈（基于全局 `betterme:glass-toast` 自定义事件总线驱动，最多堆叠 3 条，悬停暂停自动消失） | **状态**：`PARTIAL_DEAD`（`DesktopToastStack` 与 `dispatchGlassToast` 被 `DesktopShell.tsx`、`DynamicIsland.tsx`、`IPhoneMirrorWindow.tsx` 等 5 个生产文件引用；`GLASS_TOAST_EVENT` [`5`] 与 `GlassToastPayload` [`9`] 仅被测试引用；导出类型 `GlassToastTone` [`7`] 全仓 `0` 外部引用）。
- **目录与职责放置审视**：位于 `components/desktop/` 合理，但与 `design-system` 通知原语及 `desktop.css:1346` 的 `.os-global-recovery-toast` 存在多套并行 Toast 体系。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopToastStack.tsx:83-95`：**高频 `setInterval(350ms)` 轮询反模式**。只要有通知在屏幕上，就启动 `350ms` 轮询定时器检查 `Date.now() - 4500`，且 `useEffect` 依赖数组包含 `[dismissToast, toasts]` (`95`)，每次新增或标记 `closing: true` 都会销毁并重建 `setInterval`；改为每条 Toast 绑定单次剩余时长 `setTimeout`（悬停时暂停计时、移出时按剩余毫秒续计）即可消除无意义的轮询唤醒。
  - `DesktopToastStack.tsx:133`：`<time>{toast.timestampLabel ?? t("刚刚", "Just now")}</time>` 既无标准 `dateTime={new Date(toast.createdAt).toISOString()}` 属性，也不会随悬停时间更新文案。
  - `DesktopToastStack.tsx:99-101,125`：外层容器已设置 `aria-live="polite"`，内层每条卡片又叠加 `role="status"`（隐式 `aria-live="polite"`），部分屏幕阅读器在新增 Toast 并裁剪超过 3 条旧队列时会产生重复播报。
- **更优替代方案**：改用单次精准 `setTimeout` 替代 `350ms` `setInterval` 轮询；补齐 `<time dateTime=...>`；在账号登出事件 `"betterme:before-sign-out"` 时主动清空屏幕上残留的上一账号业务通知横幅。

### `apps/web/src/components/desktop/DesktopWallpaperSettings.tsx`
- **规模与导出状态**：`582 lines` · 状态：`ACTIVE`（被 `DesktopSettings.tsx:26,303` 与 `vite.config.ts` 引用；`0` 直接测试引用）
- **职责概述**：桌面壁纸与玻璃材质设置面板，提供动态/静态壁纸分类筛选、缩略图网格、不透明度/磨砂/窗口毛玻璃/顶栏透明度 5 组滑杆，以及 IndexedDB 本地自定义图片/4K·8K 动态视频壁纸选择器。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopWallpaperSettings.tsx:70-91,488-496`：**双路 4K/8K 视频后台永久解码泄漏**。当用户启用本地动态视频壁纸时，`DesktopShell.tsx:1682` 已在桌面背景层解码播放同一 `objectURL`；此处又渲染第二个 `<video ref={previewVideoRef} src={url} autoPlay={shouldPlayPreview} loop preload="auto">`（`shouldPlayPreview` 仅判断 `!reduceMotion`，不感知设置窗口是否打开）。叠加 `DesktopSettings.tsx:301` 的 `<KeepAliveSlot active={tab === "desktop"}>` 在关闭系统设置后仍保持挂载（`DesktopShell.tsx:620,2187`），导致关闭设置窗口后该隐藏预览 `<video>` 仍在后台无限循环解码！
  - `DesktopWallpaperSettings.tsx:139,300,342,385,427,448,484,498,500,511,529,542`：**12 处硬编码中文文案未接入 `t()` 国际化**，涵盖 `aria-label="壁纸分类"` (`139`)、5 个滑杆 `aria-label` (`300,342,385,427,448`)、本地壁纸卡片 `aria-label`/`alt` (`484,498,529,542`) 以及可视徽标 `"正在使用" : "点击使用"` (`500`)、`" · 8K 原图"` (`511`)，英文模式下产生中英混杂与无障碍读屏失语。
  - `DesktopWallpaperSettings.tsx:292-302,334-344,377-387,419-429,440-450`：5 个 `<input type="range">` 在每次 `onChange` 拖动帧同步调用 `setDesktopPreferences`，高频触发 `localStorage` 序列化与根级 Context 广播。
- **更优替代方案**：通过 Context/prop 传入设置面板实际可见态 `panelVisible`，不可见时立即 `previewVideoRef.current?.pause()` 或改用首帧静态缩略图；补齐全部 12 处 `t()` 国际化；滑杆拖动期间先通过 CSS 变量实时预览，在 `onPointerUp`/`onKeyUp` 或 `requestAnimationFrame` 节流后再落盘 `setDesktopPreferences`。

### `apps/web/src/components/desktop/DesktopWindow.tsx`
- **规模与导出状态**：`951 lines`（**>=600L 巨石 #6**） · 状态：`PARTIAL_DEAD`（`DesktopWindow`、`SnapMode` 被 `DesktopShell.tsx`、`DesktopMenuDropdowns.tsx`、`SandboxedAppHost.tsx` 及 2 个测试引用；导出类型 `WindowLayoutState` [`DesktopWindow.tsx:23`] 全仓 `0` 外部引用）
- **职责概述**：桌面窗口容器，承载红黄绿交通灯、指针捕获拖拽、边缘吸附预览（10 种 `SnapMode`）、8 向缩放手柄、分屏宫格浮层、窗口级毛玻璃调节浮层、Stage Manager FLIP 位移动画与窗口层级聚焦管理。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopWindow.tsx:31,69-86`：**多租户状态串味**。`STORAGE_KEY = "betterme.window.layouts.v2"` 直接读写未隔离的裸 `window.localStorage`，未接入 `privateStorage` 或 `ownerScope`，同一浏览器切换账号后直接继承上一位用户的窗口坐标、尺寸与吸附模式。
  - `DesktopWindow.tsx:88,136-148,155`：**模块级 `globalZIndexCounter` 单调递增越界遮挡系统顶栏与弹层**。`let globalZIndexCounter = 30` 每次点击或激活窗口都无上限 `+1` (`140,147`)；用户在同一会话切换或点击窗口 40~66 次后，普通业务窗口的 `z-index` 就会超过控制中心（`z-index: 70`，`desktop.css:2929`）、Launchpad（`z-index: 72`，`windowed-launchpad.css:35`）乃至顶部菜单栏下拉框（`z-index: 95`，`desktop.css:1224`），造成严重层级穿模！
  - `DesktopWindow.tsx:240-259,403-449,485-515`：**120Hz 指针拖拽/缩放触发全子树 React 重渲染与高频同步 `localStorage` 读写**。每次 `pointermove` 都调用 `updateLayout` -> `setLayouts` 更新 React state，迫使窗口内复杂业务工作区高频重渲染；同时 `persistTimer` 每 `120ms` 执行一次 `loadLayouts()` (`JSON.parse`) + `JSON.stringify` 同步写盘 (`79-85`)。
  - `DesktopWindow.tsx:11-21,716-720,740-801`：**能力矩阵不一致（UI 死分支）**。`SnapMode` 定义了 10 种布局（含 `top-right`、`bottom-left`、`bottom-right`，`18-20`）且工具栏徽标为其编写了文案 (`716-720`)，但分屏选择菜单 (`740-801`) 与拖拽热区 (`194-213`) 仅开放了 6~7 种，导致右上/左下/右下四分屏在 UI 中永远无法触达。
  - `DesktopWindow.tsx:366-367`：全局事件 `betterme:toggle-window-float` / `betterme:set-window-snap` 同时绑定在所有 `active && windowKey !== "settings"` 的 `<DesktopWindow>` 实例上；当主窗口与 `SandboxedAppHost` 微应用窗口同时打开时，点击一次顶栏「窗口」菜单会令两个窗口同步跳变布局。
  - `DesktopWindow.tsx:9,931`：`edgeNames` 映射表仅定义中文（`"北"`、`"东北"` 等），传入 `t(\`调整窗口${edgeNames[edge]}边缘\`, ...)` 语义混杂且无键盘调整窗口大小通道。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/window/windowLayoutStorage.ts`（原 `L11-86, L228-260`，目标 `~140L`）：收纳 `SnapMode`、内部化 `WindowLayoutState`、`windowBounds`、`clampCustomLayout` 及接入 `privateStorage` 的租户级布局持久化。
  2. `apps/web/src/components/desktop/window/useWindowDragResize.ts`（原 `L190-226, L261-313, L374-516`，目标 `~240L`）：指针捕获拖拽、边缘吸附热区判定与 8 向缩放，拖动期间直接写 DOM `ref.style.setProperty("--window-*")`，仅在 `pointerup` 时提交一次 React state 与持久化。
  3. `apps/web/src/components/desktop/window/WindowToolbarPopovers.tsx`（原 `L517-598, L689-917`，目标 `~270L`）：补齐完整四分屏宫格浮层与窗口毛玻璃调节浮层及 `ResizeObserver` 视口防溢出逻辑。
  4. `apps/web/src/components/desktop/DesktopWindow.tsx`（原 `L88-189, L314-373, L600-688, L919-951`，目标 `~230L`）：有界窗口栈焦点管理器（归一化层级区间 `30..49`，只响应当前焦点窗口菜单广播）、标题栏交通灯与 Stage FLIP 动画壳层。

### `apps/web/src/components/desktop/GenieMinimizeOverlay.tsx`
- **规模与导出状态**：`1089 lines`（**>=600L 巨石 #7**） · 状态：`PARTIAL_DEAD`（`GenieMinimizeOverlay`、`canRunGenieCanvas`、`GenieJob` 被 `DesktopShell.tsx:51` 引用；`GenieFrameEvent` [`L52`] 与 `VERTEX_SHADER_SRC` [`L66`] 仅被 `tests/genie-minimize-engine.test.ts` 引用，属 `test_only_exports`）
- **职责概述**：macOS Genie 最小化/恢复全屏覆盖层动画引擎，内置 WebGL2 48×72 曲面网格两遍渲染器（软阴影 + 各向异性高光/菲涅尔曲面网格）、Canvas2D 160 切片降级光栅器、半途弹簧反转衔接与 Dock 图标 4 拍协同事件派发。
- **逐行缺陷、安全、多租户与性能审计**：
  - `GenieMinimizeOverlay.tsx:249-262,830`：**严重 WebGL2 上下文泄漏耗尽浏览器 GPU Context 配额**。`canRunGenieCanvas()` 未做缓存记忆化，每次调用都新建离屏 `document.createElement("canvas")` 并执行 `probe.getContext("webgl2")` (`255`) 且从不调用 `WEBGL_lose_context.loseContext()`；一次最小化/恢复在 `DesktopShell` 与 `GenieMinimizeOverlay:830` 各调一次，每次动画泄漏 2 个孤立 WebGL2 上下文！连续最小化 4~8 次即触发 Chromium/Safari WebGL 上下文上限（8~16 个），直接挤掉 `Atlas` 地图（MapLibre/Cesium）或登录 3D 地球的活跃 WebGL 上下文（报错 `WARNING: Too many active WebGL contexts. Oldest context will be lost`）！
  - `GenieMinimizeOverlay.tsx:402-412,820-828,845-851,1086`：**虚假的“持久化 WebGL2 管线”与反复重编译着色器**。`L845` 注释声称“Acquire persistent WebGL2 pipeline”，但 `L1086` 在 `!job` 时直接 `return null` 卸载 `<canvas>`，触发 `L820-828` cleanup 销毁渲染器，导致每次最小化都重新创建 WebGL2 context、重编译链接 GLSL 着色器并重分配 GPU 缓冲区，且 `disposeWebGL2Renderer` (`402-412`) 同样未调用 `loseContext()` 归还上下文槽位。
  - `GenieMinimizeOverlay.tsx:984-992`：**动画热路径 60~120Hz 全文档 DOM 查询与同步回流**。`updateLiveDockSpout` 在每一帧 `requestAnimationFrame` 内重复调用 `document.querySelector(".os-dock-system")`、`document.querySelector('[data-dock-app=...]')` 与 `getBoundingClientRect()`，强制每帧同步布局测量。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/genie/genieWebgl2Renderer.ts`（原 `L64-213, L241, L264-511`，目标 `~360L`）：GLSL ES 3.00 着色器、VAO/VBO/IBO/纹理生命周期、两遍绘制与显式 `WEBGL_lose_context` 释放。
  2. `apps/web/src/components/desktop/genie/genieCanvas2dFallback.ts`（原 `L63, L513-680`，目标 `~185L`）：Canvas2D 160 条带降级光栅化器。
  3. `apps/web/src/components/desktop/genie/genieSnapshotResolver.ts`（原 `L249-262, L682-752`，目标 `~110L`）：模块级一次性记忆化的 WebGL/Canvas 能力探测、纹理缓存读取与降级渐变画布构造。
  4. `apps/web/src/components/desktop/GenieMinimizeOverlay.tsx`（原 `L34-62, L215-248, L754-1089`，目标 `~330L`）：常驻轻量空 `<canvas hidden={!job}>` 真正复用单一 WebGL2 管线，飞行启动时缓存 Dock 目标元素引用并用 `ResizeObserver` 替代每帧 `querySelector` + `getBoundingClientRect`。

### `apps/web/src/components/desktop/WindowedLaunchpad.tsx`
- **规模与导出状态**：`370 lines` · 状态：`ACTIVE`（被 `app-shell/workspace-preload.ts:63`、`DesktopShell.tsx:97,2266` 与 `vite.config.ts` 懒加载引用；`0` 直接单测）
- **职责概述**：窗口化应用启动台（Launchpad），提供应用分类筛选、实时关键词搜索、4 列磁贴网格与标题栏拖拽移动。
- **逐行缺陷、安全、多租户与性能审计**：
  - `WindowedLaunchpad.tsx:28-117`：**第 6 份硬编码求职应用目录（漏接微应用）**。`LAUNCHPAD_ENTRIES` 再次硬编码 9 个求职/工具入口，完全未读取 `DesktopShell` 已安装的沙箱微应用（`installedMicroApps`），导致用户在应用商店安装微应用后在启动台中搜不到也打不开；同时 `L51` 在 AI 教练关键词中硬编码第三方竞品名 `"chatgpt", "deepseek"`。
  - `WindowedLaunchpad.tsx:180-195`：**打开真机投屏后未关闭 Launchpad 的交互 Bug**。激活 `"page"` (`183`) 与 `"settings"` (`192`) 均调用了 `onClose()`，唯独 `entry.action.kind === "mirror"` (`186-189`) 只调用 `onOpenMirror()` 漏调 `onClose()`，导致新打开的 iPhone 投屏窗口被 `z-index: 72` 的 Launchpad 死死挡在下方！
  - `WindowedLaunchpad.tsx:234-253`：标题栏拖拽在每次 `pointermove` 调用 `setOffset` 触发整窗重渲染，且使用魔法常数 `[-420, 420]` / `[-260, 260]` 裁剪偏移而非按真实 `window.innerWidth/innerHeight` 防移出视口。
  - `WindowedLaunchpad.tsx:344,351`：`<div role="list">` 内直接放 `<button role="listitem">`，用 `role="listitem"` 覆盖了 `<button>` 原生无障碍角色，且无方向键二维网格焦点漫游。
- **更优替代方案**：从统一 `AppRegistry`（合并内置应用与已安装微应用）派生启动台列表；修复 `mirror` 分支补调 `onClose()`；用 `<ul><li><button>` 恢复正确 ARIA 语义并改为 CSS 变量拖拽。

### `apps/web/src/components/desktop/app-menu.css`
- **规模与导出状态**：`312 lines` · 状态：`ACTIVE`（被 `DesktopAppMenu.tsx:7` 导入；`!important` = `20`，`backdrop-filter` = `2`）
- **职责概述**：应用切换胶囊菜单、浮层列表与窗口工具栏岗位分段切换器的样式表。
- **逐行缺陷与样式架构审计**：
  - `app-menu.css:78-96,136-145,193-225`：**`20` 处 `!important` 特异性内战与跨文件重复粘贴**。为压倒 `desktop.css` 中 `.os-menubar button` 的宽泛选择器，大量属性被迫叠加 `!important`，且 `L78-91` 被原样复制进 `desktop.css:1326-1344` 形成双份维护陷阱。
  - `app-menu.css:13-31,148-156`：**亮色主题适配缺失**。浮层固定写死深色背景 `rgba(28, 39, 56, 0.93)` 与亮白文字 `#f8fafc`，未响应 `html[data-theme="light"]`，亮色桌面下风格突兀割裂。
  - `app-menu.css:236-266`：**职责越界与死覆盖**。在应用菜单样式表里塞入窗口标题栏的 `.os-job-app-switch` 业务组件规则，随后又被 `desktop.css:2854-2918` 整段二次覆盖。
- **更优替代方案**：用 `@layer` 收敛菜单栏按钮基础样式，清零 20 处 `!important`；补齐亮/暗双主题语义变量；移除已被覆盖的 `.os-job-app-switch` 残留代码。

### `apps/web/src/components/desktop/captureWindowTexture.ts`
- **规模与导出状态**：`1634 lines`（**>=600L 巨石 #8**） · 状态：`PARTIAL_DEAD`（`captureWindowTexture`、`getCachedWindowTexture`、`WindowCaptureKey`、`WindowTextureSnapshot` 被 `DesktopShell.tsx` 与 `GenieMinimizeOverlay.tsx` 引用；`CaptureWindowOptions` [`L16`] 与 `cacheWindowTexture` [`L114`] 全仓 `0` 引用；`canCaptureWindowCanvas` [`L52`]、`isCanvasSafeUrl` [`L65`]、`clearWindowTextureCache` [`L138`] 仅测试引用）
- **职责概述**：纯前端零依赖 DOM→Canvas2D 窗口快照光栅化器，遍历可见 DOM 子树提取盒模型背景/渐变/边框/阴影、图片、内联 SVG、Canvas 地图底图与 `Range.getClientRects` 文本，为 Genie 最小化提供最高 `2048px` 的纹理贴图与 6 槽 LRU 缓存。
- **逐行缺陷、安全、多租户与性能审计**：
  - `captureWindowTexture.ts:24-26,40,118-123,138-140`：**严重跨租户隐私截图残留（PII 视觉泄漏）与 96MB 像素缓冲驻留**。模块级 `textureCache` 最多缓存 6 张 `2048×2048` 窗口快照（未压缩像素缓冲高达 `6 × 16MB = 96MB`），其中直接绘有用户私人简历姓名/电话、薪资谈薪与聊天记录；然而导出函数 `clearWindowTextureCache()` (`138`) **在生产代码中 `0` 调用**！账号登出切换后，新用户触发窗口恢复动画或读取 `getCachedWindowTexture` 时可能直接闪现上一位用户的私人简历画面，且缓存淘汰时未将旧 Canvas `width = 0; height = 0` 主动释放底层 GPU/RAM 位图内存。
  - `captureWindowTexture.ts:22-23,1216,1286,1294,1540-1633`：**主线程最高 120ms 同步样式/布局抖动**。在点击最小化的同一事件帧同步遍历最多 `1,400` 个 DOM 节点并逐一调用 `getComputedStyle`、`getBoundingClientRect` 及逐文本节点创建 `document.createRange().getClientRects()` (`1216`)，在复杂简历或岗位列表页极易造成最小化起飞前约 `80~120ms` 的点击卡顿。
  - `captureWindowTexture.ts:1540-1569`：**忽略 CSS 层叠上下文（`z-index` / `position: sticky`）导致快照绘制顺序错乱**。`walkElement` 严格按 DOM `childNodes` 顺序单遍绘制，DOM 靠前的吸顶工具栏（`position: sticky; z-index: 10`）先画、后方的滚动正文后画，导致截图中吸顶顶栏被下方正文覆盖。
  - `captureWindowTexture.ts:528-533`：通用窗口截图器内部硬编码业务地图类名 `.atlas-map, .maplibregl-map, .cesium-viewer, .atlas-globe`。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/genie/capture/windowTextureCache.ts`（原 `L3-27, L40, L52-140`，目标 `~150L`）：快照类型定义、同源/安全 URL 校验、带 `ownerScope` 隔离的 LRU 缓存（淘汰及监听 `betterme:before-sign-out` 时强制清零 `canvas.width = canvas.height = 0`；移除死导出 `CaptureWindowOptions`、`cacheWindowTexture`）。
  2. `apps/web/src/components/desktop/genie/capture/cssCanvasPrimitives.ts`（原 `L42-50, L142-446`，目标 `~310L`）：圆角路径、透明度/缩放/阴影解析与 CSS 线性/径向渐变解析器。
  3. `apps/web/src/components/desktop/genie/capture/svgAndMediaPainter.ts`（原 `L448-872`，目标 `~420L`）：`object-fit` 图像绘制、通用 `data-capture-backdrop` 钩子（解耦 `.atlas-map` 硬编码）与递归 SVG→Path2D 绘制器。
  4. `apps/web/src/components/desktop/genie/capture/textAndControlPainter.ts`（原 `L874-1047, L1140-1275`，目标 `~320L`）：CJK 自动折行、表单控件值绘制与复用单例 `Range` 的文本行盒绘制器。
  5. `apps/web/src/components/desktop/captureWindowTexture.ts`（原 `L28-39, L1049-1139, L1277-1634`，目标 `~360L`）：按层叠上下文分桶排序后光栅化的有界遍历调度器（优先接入浏览器原生 Element Capture / CSS Paint 渐进增强）。

### `apps/web/src/components/desktop/desktop-eval-settings.css`
- **规模与导出状态**：`564 lines` · 状态：`ACTIVE`（被 `DesktopEvalSettings.tsx:19` 与 `vite.config.ts` 引用；`!important` = `1` [`L284`]，`backdrop-filter` = `0`）
- **职责概述**：评测基准面板（Evals）专属样式表，定义 KPI 指标卡、评测套件卡片、维度进度条与对照抽屉表格。
- **逐行缺陷与样式架构审计**：
  - `desktop-eval-settings.css:1-3`：`.os-category-icon.evals` 与 `desktop-settings-polish.css:241-243` 重复定义且渐变色值冲突（`#5e9cf2 -> #2b67d1` vs `#6366f1 -> #4338ca`），最终颜色取决于异步 chunk 加载先后。
  - `desktop-eval-settings.css:284`：`.eval-num` 使用不必要的 `font-variant-numeric: tabular-nums !important`。
  - `desktop-eval-settings.css:460-497,499-556`：`@container desktop-content (max-width: 560px)` 与 `@media (max-width: 560px)` 近 85% 规则重复拷贝。
- **更优替代方案**：侧边栏分类图标统一收口至设置壳层样式表；抽取窄屏公共 mixin/CSS 变量消除 `@container` 与 `@media` 重复块并移除唯一一处 `!important`。

### `apps/web/src/components/desktop/desktop-settings-polish.css`
- **规模与导出状态**：`1486 lines`（**>=600L 巨石 #9**） · 状态：`ACTIVE`（被 `DesktopSettings.tsx:52` 导入；`!important` = `88`，`backdrop-filter` = `0`）
- **职责概述**：系统设置 Sequoia 风格“二次覆盖补丁样式表”，重塑双栏侧边栏、分组卡片、开关/滑杆/下拉框，并跨模块覆盖快捷键、MCP、Agent 连接器与数据源表单。
- **逐行缺陷与样式架构审计**：
  - `desktop-settings-polish.css:18-62,69,101,217-246,406,456-487,685,793`：**典型的“补丁叠补丁”特异性军备竞赛（`88` 处 `!important`）**。不去清理 `desktop.css:55-60,71-80,7095-7397` 中的旧版设置样式，反而通过拼装 `html[data-workspace-theme][data-theme] .os-settings-window` 超高权重选择器 + `88` 个 `!important` 强行覆盖；两处对 `.os-settings-window` 宽高（`880×650` vs `780×610`）、`.os-settings-sidebar` 宽度（`216px` vs `205px`）、`.os-switch` 尺寸（`38×22` vs `34×21`）定义完全矛盾，一旦懒加载顺序变化即整体错位。
  - `desktop-settings-polish.css:643-647,882-1384`：**严重跨组件样式侵入**。在桌面设置样式表中直接覆写外部业务/侧栏组件的内部私有类名（`.chatgpt-agent-controls`、`.agent-reader-tools`、`.native-tool-connections`、`.os-vork-card`、`.sources-form-grid`），导致外部组件重构类名时极易静默破相。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/settings/settings-chrome.css`（合并本文件 `L1-397` 与 `desktop.css:7095-7397`，目标 `~420L`）：唯一权威的系统设置双栏布局、侧边栏搜索、分类宝石图标与分组卡片样式，清零重复定义。
  2. `apps/web/src/components/desktop/settings/settings-controls.css`（原 `L405-659`，目标 `~260L`）：统一 `.os-switch`、细轨 `input[type="range"]`、下拉框与外观/调色板卡片，清零 `!important`。
  3. `apps/web/src/components/desktop/settings/settings-shortcuts-mcp.css`（原 `L660-812`，目标 `~160L`）：快捷键键帽录制器与 MCP/Cua 表单布局，随对应懒加载面板按需引入。
  4. `apps/web/src/components/desktop/settings/settings-agent-sources.css`（原 `L813-1486`，目标 `~480L`）：模型/推理状态链接卡及连接器宿主适配层（将组件内部样式下沉回 `NativeToolConnections` / `AgentReaderTools` 自身样式表）。

### `apps/web/src/components/desktop/desktop-sources-settings.css`
- **规模与导出状态**：`249 lines` · 状态：`ACTIVE`（被 `DesktopSourcesSettings.tsx:11` 与 `vite.config.ts` 引用；`!important` = `0`，`backdrop-filter` = `0`）
- **职责概述**：招聘信息源与本地目录设置面板样式表（`0` `!important`，结构相对清爽）。
- **逐行缺陷与样式架构审计**：
  - `desktop-sources-settings.css:1-3`：`.os-category-icon.sources` 与 `desktop-settings-polish.css:238-240` 重复定义且色值不一（`#30c48d` vs `#14b8a6`）。
  - `desktop-sources-settings.css:75`：`.sources-empty` 为无匹配 DOM 的死选择器（组件 `DesktopSourcesSettings.tsx:266` 实际渲染 `.sources-empty-box`，定义在 `desktop-settings-polish.css:1352`）。
  - `desktop-sources-settings.css:35-56,183-249`：`.sources-form-grid input/select` 在挂载后立即被 `desktop-settings-polish.css:1340-1384` 用 `!important` 推翻；`@container` (`183-208`) 与 `@media` (`210-249`) 窄屏规则重复。
- **更优替代方案**：将 `desktop-settings-polish.css:1340-1391` 中的 `.sources-*` 规则迁回本文件统一维护，删除死选择器 `.sources-empty` 与重复分类图标规则。

### `apps/web/src/components/desktop/desktop.css`
- **规模与导出状态**：`7397 lines`（**>=600L 巨石 #10 — 全批次最大样式巨石**） · 状态：`ACTIVE`（被 `App.tsx:23` 与 `SandboxedAppHost.tsx` 顶层全量导入，12 个生产文件与 16 个测试引用；**`!important` 高达 `551` 处**，**`backdrop-filter` 高达 `38` 处**）
- **职责概述**：全站常驻加载的桌面壳层巨型样式总表，塞入了 OS 设计令牌、动态壁纸、顶部菜单栏、窗口框架、10 种分屏模式、底部/左右 Dock、Vork 3D 光追工坊、控制中心、Stage Manager 3D 舞台导轨（含 8 套硬编码应用线框图）、Toast 通知、Genie 4 拍动画、135° 棱镜高光边框、容器查询、移动端断点、打印样式与旧版系统设置样式。
- **逐行缺陷、性能与样式架构审计**：
  - `desktop.css` 全文件（尤其 `L634-755, L1454-1755, L5260-5784, L6265-6996`）：**`551` 处 `!important` 特异性失控灾难**。仅窗口分屏定位一段（`L634-746`）就为了压过 `window-resize.css:2` 的 `!important`，把选择器从 `.os-window.is-centered` (`0,2,0`) 一路膨胀到 `.os-desktop .os-window.os-business-window.is-centered` (`0,4,0`) 并全部堆满 `!important`；而平板媒体查询 `L6335-6340` 对 `.os-settings-window` 硬写 `left: 50% !important; top: 50% !important`，直接废掉了 `.os-settings-window.is-custom` (`L748`) 的用户自定义拖拽定位！
  - `desktop.css:47,67,513,5169` 与 `L61,1454`：**同一核心组件在同一文件内被前后割裂重定义 4 次**。`.os-window` 在第 47、67、513、5169 行被四次重新声明背景、圆角、阴影与模糊度；`.os-dock` 在第 61 行与第 1454 行被重复定义；`L4620-4640` 与 `L5870-5906` 甚至把完全相同的 `@keyframes os-stage-window-enter` / `os-stage-window-enter-b` 前后重复定义了两遍！
  - `desktop.css` 全文件 **`38` 处独立 `backdrop-filter: blur(...)`**（覆盖菜单栏 `L26`、窗口本体 `L515,5170`、Dock `L1464`、Toast `L1348`、控制中心 `L2938` 及内部每张磁贴 `L3036`、Stage 缩略卡 `L3580` 等）：在 4K/5K Retina 屏幕上多层大面积实时高斯模糊叠加动态视频壁纸，产生极高的每帧离屏纹理采样与 GPU 合成带宽开销。
  - `desktop.css:103-106,112`：**高危通配后代选择器 `.os-desktop[data-reduced-motion=true] *`**。将通配符 `*`、 `*::before`、`*::after` 作用在包裹整个业务工作区的 `.os-desktop` 根容器上，迫使浏览器对窗口内上万个业务 DOM 节点逐一匹配重算样式。
  - `desktop.css:54,1326-1344,1354-1406,1787-2517,5233-5257,7094-7397`：**首屏 CSS 体积膨胀与向上耦合业务类名**。`App.tsx:23` 首屏同步阻塞加载全部 `7,397` 行，其中包含永不首屏出现的 `VorkStudioCard` 专属光追工坊样式（`L1787-2517`，整整 `731` 行）、已被 `desktop-settings-polish.css` 覆盖的旧设置样式（`L7094-7397`，`304` 行）、与 `app-menu.css` 重复的 `.os-app-menu>nav`（`L1326-1344`），以及反向侵入业务层的 `.studio-app`、`.coach-alert`、`.career-coach-shell`、`.advisor-workspace`、`.mock-interview`、`.continuity-home` 耦合选择器！
- **>=600L 模块化拆分方案**（引入 `@layer desktop.tokens, desktop.chrome, desktop.overlays, desktop.responsive;` 彻底根除 `551` 处 `!important`）：
  1. `apps/web/src/components/desktop/styles/desktop-tokens-wallpaper.css`（原 `L1-23, L65-66, L137-507, L4978-5166`，目标 `~620L`）：OS 色彩/材质令牌、动态壁纸双缓冲交叉淡入与 `.bm-prism-rim` 135° 棱镜边框。
  2. `apps/web/src/components/desktop/styles/desktop-menubar.css`（原 `L24-44, L76, L122-136, L1144-1325, L5260-5784`，目标 `~700L`）：顶栏、下拉菜单、Bartender 折叠托盘与 `@container menubar` 响应式规则（删去 `L1326-1344` 重复块）。
  3. `apps/web/src/components/desktop/styles/desktop-window.css`（原 `L45-55, L67-71, L81, L508-1143, L2853-2919, L5167-5232, L6998-7092`，目标 `~660L`）：合并 4 处 `.os-window` 为单一权威定义，统一 10 种分屏类与 `@container window-toolbar`（将 `L5233-5257` 业务工作区头部兼容样式下沉回各业务模块）。
  4. `apps/web/src/components/desktop/styles/desktop-dock.css`（原 `L61-64, L77, L82-97, L1408-1784, L2526-2852`，目标 `~690L`）：合并底部/左/右 Dock 停靠、鱼眼放大变量与右侧伴侣胶囊。
  5. `apps/web/src/components/VorkStudioCard.css`（迁出原 `L1787-2517`，目标 `~730L`）：将 731 行光追工坊样式与 `VorkStudioCard.tsx` 同目录就近懒加载，直接为首屏 CSS 瘦身 10%。
  6. `apps/web/src/components/desktop/styles/desktop-control-center.css`（原 `L2920-3485`，目标 `~560L`）：控制中心 Bento 面板与滑杆样式（随控制中心懒加载或独立层加载）。
  7. `apps/web/src/components/desktop/styles/desktop-stage-rail.css`（原 `L3486-4641, L5786-5949, L6355-6571`，目标初拆 `~1,320L` → 移除 8 套硬编码应用线框后收敛至 `~480L`）：Stage Manager 3D 导轨与去重后的单套切换关键帧。
  8. `apps/web/src/components/desktop/styles/desktop-toast-genie.css`（原 `L1346-1407, L4642-4972, L5950-6263`，目标 `~620L`）：玻璃 Toast 栈与 Genie 最小化 Dock 4 拍协同动画。
  9. `apps/web/src/components/desktop/styles/desktop-responsive-print.css`（原 `L94-121, L6265-6354, L6573-6996`，目标 `~520L`；原 `L56-60, L72-80, L7094-7397` 并入 `settings-chrome.css` 彻底退役）：桌面壳层自身移动端降级、精确类名减弱动态效果与 `@media print`。

### `apps/web/src/components/desktop/genieMeshMath.ts`
- **规模与导出状态**：`708 lines`（**>=600L 巨石 #11**） · 状态：`PARTIAL_DEAD`（**多达 `13` 个零引用死导出**：`MinimizeFlightDirection` [`L3`]、`RectLike` [`L5`]、`GenieCanonicalBasis` [`L21`]、`GenieRowSample` [`L37`]、`ScreenMeshVertex` [`L47`]、`FlightSample` [`L65`]、`smootherstep5` [`L94`]、`hermiteWallProfile` [`L104`]、`genieVenturiFactor` [`L132`]、`genieVenturiPhi` [`L138`]、`canonicalToScreen` [`L239`]、`canonicalToUv` [`L253`]、`solveCubicBezier` [`L565`]；另有 **6 个仅测试引用导出**：`SLOW_MOTION_MULTIPLIER` [`L74`]、`genieAlpha` [`L114`]、`genieBeta` [`L124`]、`genieVenturiDerivative` [`L144`]、`evaluateGenieRow` [`L327`]、`getFlightDurationMs` [`L599`]）
- **职责概述**：Genie / Scale 最小化网格几何与物理时序纯算法模块，实现 C² 连续五次曲线、Hermite 漏斗侧壁、文丘里颈缩拉伸、牛顿-二分三次贝塞尔求解器、临界阻尼弹簧半途反转以及 WebGL 交错顶点缓冲区生成。
- **逐行缺陷与性能审计**：
  - `genieMeshMath.ts:525-554`：**60~120Hz 动画热路径每帧分配约 `7,200` 个短命 JS 对象触发 GC 抖动**。`buildGenieVertexBuffer` 在每一帧内先 `new Array(73)` 创建 73 个 `GenieRowSample` 对象 (`525-527`)，随后在 `73 × 49 = 3,577` 次内层顶点循环 (`541-553`) 中逐点调用 `evaluateGeniePoint` -> `canonicalToScreen` (`239`，每次 `return { x, y }`) 与 `canonicalToUv` (`253`，每次 `return { uTex, vTex }`)，单次 420ms 动画即制造近 **20 万个** 临时堆对象！将坐标换算内联为标量局部变量直接写入预分配 `Float32Array` 即可实现零 GC 帧渲染。
  - `genieMeshMath.ts:561-592,648-652`：明明已编写三次贝塞尔解析导数辅助函数 `sampleCurveDerivative` (`561`)，但在 `sampleFlightProgress` (`648-652`) 中却弃用解析导数，改用中心差分额外调用 2 次 `evalRawCurve` -> `solveCubicBezier` 牛顿迭代求数值导数，每帧徒增 3 倍贝塞尔求解开销。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/genie/genieCurvesAndTiming.ts`（原 `L1-169, L557-708`，目标 `~310L`）：收敛对外导出面（清理 13 个死导出），封装五次/Hermite/文丘里标量曲线、解析导数贝塞尔时序与临界阻尼反转弹簧。
  2. `apps/web/src/components/desktop/genie/genieMeshEvaluator.ts`（原 `L171-555`，目标 `~385L`）：标准正交 Dock 基底、Genie/Scale 网格求值与零对象分配的 `Float32Array` 顶点缓冲填充器。

### `apps/web/src/components/desktop/window-resize.css`
- **规模与导出状态**：`48 lines` · 状态：`ACTIVE`（被 `DesktopWindow.tsx:5` 导入，`tests/remediation-ui-polish.test.tsx` 引用；`!important` = `10`，`backdrop-filter` = `0`）
- **职责概述**：窗口自定义尺寸/坐标变量绑定与 8 向缩放热区样式补丁。
- **逐行缺陷与样式架构审计**：
  - `window-resize.css:2`：**引爆 `desktop.css` 分屏 `!important` 大战的罪魁祸首**。第 1 行正确限定了 `[data-sized=true]`，第 2 行 `.os-desktop .os-business-window:not(.is-maximized){left:var(--window-x,0px)!important;top:var(--window-y,0px)!important}` 却漏掉了 `[data-sized=true]`（或 `.is-custom`），无条件给所有非最大化窗口强绑 `left: 0px !important; top: 0px !important`，迫使 `desktop.css:660-746` 为所有分屏/居中模式连写几十个更高权重的 `!important` 来救火！
  - `window-resize.css:11-21`：`.os-resize-handle` 与 `desktop.css:1125-1142` 重复定义且互相冲突（`z-index: 30` vs `50`、边宽 `10px/18px` vs `8px/14px`、光标 `nesw-resize` vs `ne-resize`）。
  - `window-resize.css:28-40`：**严重跨层职责污染**。在通用 OS 窗口缩放样式表中硬塞入 AI 顾问业务页面专属的 `.advisor-navigation-compact`、`.advisor-tasks`、`.advisor-pane-switch`、`.advisor-panes` 容器查询与 6 个 `!important`。
- **更优替代方案**：将该文件并入拆分后的 `desktop-window.css`（仅对 `.os-window.is-custom` 绑定 `--window-x/--window-y`，不加 `!important`），并将 `L28-40` 的 `.advisor-*` 规则迁回业务顾问组件样式表。

### `apps/web/src/components/desktop/windowed-launchpad.css`
- **规模与导出状态**：`595 lines` · 状态：`ACTIVE`（被 `WindowedLaunchpad.tsx:16` 与 `vite.config.ts` 引用；`!important` = `58`，`backdrop-filter` = `2`）
- **职责概述**：窗口化 Launchpad 玻璃面板、分类标签栏、搜索框与 4 列磁贴网格样式表。
- **逐行缺陷、性能与样式架构审计**：
  - `windowed-launchpad.css:32,68,81,92,197,217,224,319,348,378`：**`58` 处 `!important` 特异性升级**。大量使用 `html[data-theme] .os-desktop .os-launchpad-window` 叠满 `!important` 去重置全局 `input` / `button` 默认边框与圆角。
  - `windowed-launchpad.css:4-6,25-27,56-57,64-65`：**双重高斯模糊与布局宽高过渡掉帧**。`.os-launchpad-window` 本体已挂载沉重的 `backdrop-filter: blur(36px) saturate(195%)` (`56`)，进出场动画 (`4-6,25-27`) 又对其叠加 `filter: blur(4px) -> blur(0px)` 双通道离屏模糊，且 `L64-65` 直接对 `width` / `height` 做 `240ms` 布局过渡（全量/分类切换时 `720×460 <-> 548×376` 每帧触发网格回流与 `blur(36px)` 背景重采样）。
  - `windowed-launchpad.css:109-132`：手动复制了一份与 `desktop.css:5115-5141` `.bm-prism-rim::before` 相同的锥形棱镜边框伪元素。
- **更优替代方案**：复用公共 `.bm-prism-rim` 类；进出场仅做 `opacity + transform: scale(...)` 合成层动画（去掉 `filter: blur(4px)` 与 `transition: width, height`）；用 `@layer` 替代 `58` 处 `!important`。


---

## Batch 8 阶段总结：灵动岛、桌面小组件层、真机投屏与 Phone-Use 采集器 (batch8_desktop_island_widgets_mirror)

- **批次范围与规模**：覆盖 `apps/web/src/components/desktop/` 下其余 **9 个核心交互与多媒体大文件（合计 `16,712` 行，且 9/9 全部属于 `>=600L` 巨石文件）**，包含顶部灵动岛遥测中枢（`DynamicIsland.tsx` + `dynamic-island-analytics.ts` + `dynamic-island.css`，合计 `5,479L`）、桌面冰晶智能叠放小组件层（`DesktopWidgetLayer.tsx` + `desktop-widgets.css`，合计 `3,691L`）、60fps WebCodecs 真机投屏反控窗口（`IPhoneMirrorWindow.tsx` + `iphone-mirror.css`，合计 `4,091L`）以及视觉岗位采集侧翼抽屉（`PhoneUseCollectorDrawer.tsx` + `phone-use-collector.css`，合计 `3,451L`）。
- **面向开源级 General Desktop Agent OS 的核心架构诊断**：
  1. **Phone-Use 通用移动端 Agent 底座与垂直招聘抓取业务强耦合**：`IPhoneMirrorWindow.tsx:77,2227-2239,2401-2409` 在 OS 级手机投屏工具栏硬编码挂载 `1,763` 行的招聘专用爬虫面板 `PhoneUseCollectorDrawer.tsx`（写死 `"boss"`/`"BOSS直聘"`、JD 补全、`previewAndImportPhoneJobs` 与跳转 `atlas`）；同时灵动岛（`DynamicIsland.tsx:72,668-725,910`）与桌面小组件（`DesktopWidgetLayer.tsx:1639,1828-1856`）也硬编码了“岗位服务”“简历就绪度”“简历精修”。通用桌面 Agent OS 应将手机侧翼抽象为可插拔 `MobileAgentOverlaySlot`（通用屏幕状态、HITL 人工门禁与动作轨迹流），将招聘岗位采集下沉为独立业务插件；桌面小组件应改为声明式 `WidgetRegistry` 插件协议。
  2. **真机窗口托管、自主采集会话与解码缓冲的生命周期泄漏**：
     - **macOS 原生镜像窗口隐藏后失联**：`IPhoneMirrorWindow.tsx:815,817,2113` 在默认开启的「单窗模式」下调用 `hideNativeMirrorWindow` 将系统原生 `iPhone Mirroring.app` 移出视野停泊，但关闭投屏、最小化、WebSocket 异常断开或卸载组件时（`teardownAll` `IPhoneMirrorWindow.tsx:635-696` 与 unmount `IPhoneMirrorWindow.tsx:1021-1042`）**均未调用 `showNativeMirrorWindow()`**，一旦宿主桥异常或连接中断，用户的系统原生 iPhone 镜像窗口将永久滞留在屏幕外隐身状态；同时 `connectWebSocketStream` (`IPhoneMirrorWindow.tsx:769-786,918-928`) 在 `new PhoneMirrorWsSession` 同步抛错分支遗漏 `decoderRef.current?.destroy()`，断开或登出时也未清零 `<canvas>` 最后一帧最高 `2160p` 真机隐私画面缓冲。
     - **关闭采集抽屉导致后台无人看管的真机自动滑屏失控**：`PhoneUseCollectorDrawer.tsx:438-465,947` 在 `session.status === "running"` 时点击关闭或折叠侧翼仅清理前端 `1100ms` 轮询定时器，**未调用 `stopPhoneCollection`**，后台手机自动化引擎仍在用户物理手机上持续滑屏点击，且再次打开抽屉时 `session` 与已采岗位全部丢失（`PhoneUseCollectorDrawer.tsx:291-314` 未恢复活跃会话）导致无法停止！
  3. **多租户 `localStorage` 裸写与第三方公网请求隐私暴露**：`DesktopWidgetLayer.tsx:41,548,609`（`betterme.desktop.widgets.v1`）与 `IPhoneMirrorWindow.tsx:83-85,186-237`（3 个 `betterme.phoneMirror.*` 键）全部直接读写未隔离的裸 `localStorage`；`DesktopWidgetLayer.tsx:386-391,854-899` 在桌面默认挂载即未经用户授权主动直连第三方公网 `https://api.open-meteo.com`，暴露客户端公网 IP 与活跃时段，且内置城市列表 `WEATHER_CITIES` (`DesktopWidgetLayer.tsx:296-301`) 把 `cityZh` 误写为英文 `"Shanghai"` 等、中文底栏 `DesktopWidgetLayer.tsx:1930` 把标签写成 `高/低` 却填入 `low / high` 顺序颠倒。
  4. **层级标尺（`z-index`）跨模块失序与大面积 `backdrop-filter` 合成开销**：`iphone-mirror.css:63` 硬写 `z-index: 600`，直接凌驾于系统顶栏 (`80`)、顶栏下拉菜单 (`95`)、控制中心 (`70`)、Launchpad (`72`) 与灵动岛 (`32/60/96`) 之上造成全局遮挡；相反 `desktop-widgets.css:11` 置顶小组件 `z-index: 38` 又会在普通窗口点击 9 次后被单调递增的 `DesktopWindow` (`30 + N`) 压在底下。4 个样式表共含 **`52` 处 `!important`** 与 **`16` 处 `backdrop-filter`**（其中灵动岛展开态 `blur(48px)` 叠加 `width` + `grid-template-rows` 布局过渡，`dynamic-island.css` 残留近 `200` 行零引用历史死样式）。

---

### `apps/web/src/components/desktop/DesktopWidgetLayer.tsx`
- **规模与导出状态**：`2311 lines`（**>=600L 巨石 #12**） · 状态：`PARTIAL_DEAD`（组件 `DesktopWidgetLayer` 被 `DesktopShell.tsx:50,1738` 引用；但存在 **`12` 个零引用死导出**：`RESET_WIDGETS_EVENT` [`L40`]、`WidgetCardId` [`L58`]、`WidgetStackState` [`L60`]、`WidgetStageBounds` [`L74`]、`WidgetGuideLine` [`L81`]、`WidgetSnapSibling` [`L88`]、`ComputeWidgetSnapInput` [`L96`]、`ComputeWidgetSnapResult` [`L108`]、`WeatherIconKind` [`L277`]、`WeatherCitySpec` [`L279`]、`LiveWeatherSnapshot` [`L287`]、`DesktopWidgetLayerProps` [`L759`]；以及 **`11` 个仅测试引用导出**：`WIDGET_STORAGE_KEY` [`L41`]、`WIDGET_WIDTH` [`L44`]、`WIDGET_HEIGHT` [`L45`]、`MERGE_DISTANCE_PX` [`L47`]、`SNAP_THRESHOLD_PX` [`L48`]、`NEIGHBOR_GAP_PX` [`L49`]、`computeWidgetStageBounds` [`L116`]、`computeWidgetSnapAndGuides` [`L128`]、`WEATHER_CITIES` [`L296`]、`mapWmoWeatherCode` [`L303`]、`canFetchLiveWeather` [`L323`]）
- **职责概述**：macOS Sonoma / iOS 智能叠放（Smart Stack）桌面冰晶小组件层，内置磁吸对齐辅助线、拖拽合并/拆分/全部展开，以及时钟、专注冲刺番茄钟、实时天气、AI 额度管家、AI 通道矩阵 5 张卡片。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DesktopWidgetLayer.tsx:296-301,1929-1931`：**两处明显的展示文案与数据颠倒 Bug**。① `WEATHER_CITIES` (`296-301`) 的中文字段 `cityZh` 全部误填为英文 `"Shanghai"`、`"Beijing"`、`"Shenzhen"`、`"Hangzhou"`，导致中文界面下天气城市仍显示英文；② `L1929-1930` 中文文案写为 `` `高/低 ${Math.round(weatherSnapshot.low)}° / ${Math.round(weatherSnapshot.high)}°` ``，标签写“高/低”但数值先填最低温 `low` 后填最高温 `high`（如 `高/低 11° / 23°`），完全颠倒！
  - `DesktopWidgetLayer.tsx:386-391,854-899`：**未经用户授权的第三方公网外联（隐私合规隐患）**。桌面默认开启小组件时即自动请求外部 `https://api.open-meteo.com/v1/forecast`，在离线内网或隐私敏感环境下静默暴露用户公网 IP 与在线活跃时间，未走本机后端代理或提供显式开关。
  - `DesktopWidgetLayer.tsx:41,548,609`：**多租户状态泄漏**。`WIDGET_STORAGE_KEY = "betterme.desktop.widgets.v1"` 直接读写裸 `localStorage`，未接入 `privateStorage` 隔离不同登录账号的小组件排布与城市偏好。
  - `DesktopWidgetLayer.tsx:778,933-950,1728-1751`：**每秒 1Hz 触发 2,311 行根组件全量重渲染**。`setInterval(..., 1_000)` 每秒更新根级 `now`，即使时钟卡被叠放在背面不可见，也会每秒重渲染全部堆叠容器、重跑所有卡片 JSX，并在每次渲染中用 `Array.from({ length: 60 })` (`1728-1751`) 重新构造 60 个完全静态的表盘刻度 `<line>` 节点。
  - `DesktopWidgetLayer.tsx:779-780,952-964`：**番茄钟后台节流漂移与静默归零**。`sprintSeconds` 采用 `setInterval(1000)` 递减 `prev - 1` (`960`) 而非基于目标截止时间戳 `endAt - Date.now()` 计算，浏览器切后台标签页被节流至 1 分钟 1 次时计时严重失准；倒计时归零时 (`956-958`) 静默重置为 `25:00`，没有任何 Toast 或系统提醒。
  - `DesktopWidgetLayer.tsx:1639,1828-1856`：**通用 OS 小组件层硬编码简历业务卡片**。`focus-pulse` 硬编码 `"简历就绪度"` (`1829`)、`"待续接队列"` (`1838`) 与 `"简历精修"` 路由跳转 (`1853-1856`)，`ai-providers-7` 硬编码 `"岗位服务"` (`1639`)。
  - `DesktopWidgetLayer.tsx:1081-1089,2170-2174`：拖拽每帧 `pointermove` 调用 `setDragPreview` 触发全组件重渲染；且悬停即把 `stackZIndex` 抬升至 `45` (`2173`)，导致鼠标掠过底层重叠卡片时卡片前后顺序突跳。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/widgets/widgetSnapEngine.ts`（原 `L44-275, L467-544`，目标 `~260L`）：纯几何边界、磁吸对齐线计算、重叠检测与 Z 序归一化（仅供本目录与单测按需导入，清理根组件 23 个冗余导出）。
  2. `apps/web/src/components/desktop/widgets/widgetStorage.ts`（原 `L40-41, L58-73, L428-465, L546-613`，目标 `~150L`）：小组件注册协议 `WidgetDescriptor` 与接入 `privateStorage` 的租户隔离状态持久化。
  3. `apps/web/src/components/desktop/widgets/weatherClient.ts`（原 `L42-43, L277-426, L639-757`，目标 `~280L`）：修复中文城市名与高低温度顺序，支持离线优先/用户授权天气拉取与天气 SVG 图标组件。
  4. `apps/web/src/components/desktop/widgets/cards/ClockAndFocusCards.tsx`（原 `L933-964, L1477-1491, L1672-1681, L1702-1860`，目标 `~280L`）：将 `1Hz` `now` 状态局部化到独立 `<ClockWidgetCard>`（静态缓存 60 刻度 `<g>`），将番茄钟改为 `endAtMs` 时间戳驱动并接入完成 Toast，通过插件 Props 注入业务指标而非硬编码简历字段。
  5. `apps/web/src/components/desktop/widgets/cards/AiTelemetryCards.tsx`（原 `L619-637, L1493-1669, L1961-2116`，目标 `~310L`）：AI 额度管家卡与通用服务通道矩阵卡。
  6. `apps/web/src/components/desktop/DesktopWidgetLayer.tsx`（原 `L759-932, L966-1476, L2119-2311`，目标 `~430L`）：Smart Stack 舞台容器、滚轮翻页与直接操作 DOM CSS 变量的零重渲染拖拽合并控制器。

### `apps/web/src/components/desktop/DynamicIsland.tsx`
- **规模与导出状态**：`1987 lines`（**>=600L 巨石 #13**） · 状态：`ACTIVE`（导出 `OPEN_STATUS_EVENT`、`DynamicIsland`、`StatusDots`，全部被 `DesktopMenuBar.tsx`、`DesktopShell.tsx`、`DesktopWidgetLayer.tsx` 及 2 个测试活跃使用；`0` 死导出）
- **职责概述**：顶部菜单栏中央 macOS 灵动岛系统状态与 AI 遥测面板，支持悬停/点击/固定展开、服务健康度告警联动 Toast、按引擎/模型筛选、2×3 Bento 概览、22 周 Token 热力图、浮士德文学折算、每日配额、18 日成本柱状图、模型/最近调用/7 日历史三视图及单项服务诊断器。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DynamicIsland.tsx:1110-1146`：**Bento 顶栏「概览 / 模型 / 使用记录」分段标签状态陷阱（UI 假切换 Bug）**。点击「模型」(`1125-1129`) 或「使用记录」(`1138-1142`) 会修改 `overviewNav` 并展开底部明细，但 `overviewNav` 在整个渲染树中**没有任何消费处**——既不会隐藏上方 Bento 概览或自动滚动到底部明细，点击回「概览」(`1116`) 时更只执行 `setOverviewNav("overview")`，完全不收起明细也不复位视图，令用户点击毫无界面变化！
  - `DynamicIsland.tsx:1524,1528-1541`：**「今日已上报 Token」折叠按钮失效（永远无法收起）**。`const showBreakdownBody = breakdownExpanded || scopedModels.length > 0 || Boolean(usageMessage) || hasPricingAlert` (`1524`) 用逻辑或 `||` 硬性短路：只要当天有过任意 1 次模型调用（`scopedModels.length > 0`）或存在内置缓存单价提示，无论 `breakdownExpanded` 如何翻转，`showBreakdownBody` 恒为 `true`，点击折叠按钮 (`1532`) 完全无效！
  - `DynamicIsland.tsx:547-552,1164-1212`：**Bento 时间窗口口径不一致与未记忆化消息遍历**。切换 `30 天` / `7 天` 时，调用数、Token、活跃天数均按窗口裁剪，唯独第 1 格 `savedSessionsCount` (`548`) 与第 2 格副标题 `savedMessagesCount` (`550-551`) 始终展示全量历史会话/消息总数；且 `agentSnapshot.data.messages.filter(...)` 未用 `useMemo` 包裹，在每次鼠标划过热力图格子时都会全量遍历历史消息数组。
  - `DynamicIsland.tsx:213-214,1321-1324,1504-1505`：**鼠标划过 154 个热力图格或 18 根柱条引发 1,987 行巨型组件整树重渲染**。`hoveredCell` 与 `hoveredBar` 挂在 `DynamicIsland` 根组件 state 上，指针快速掠过热力图时每帧触发整棵面板（含所有卡片、模型列表与服务诊断树）重渲染。
  - `DynamicIsland.tsx:72,115-118,668-725,818-846,910`：**OS 级状态岛硬编码垂直求职服务与特定渲染器分支**。`renderInspector` 通过 `if (item.id === "jobs")` (`668`) 与 `if (item.id === "vork")` (`818`) 硬编码 `@better-me/job-service` 排障文案及“伴写、岗位匹配”提示 (`910`)，缺乏通用服务自描述诊断协议。
  - `DynamicIsland.tsx:221,1076-1102,1110,1164,1285,1836`：`servicesSectionRef` (`221,1836`) 为从未使用过的残留 Ref；4 处 `role="tablist"` (`1076,1110,1164,1285`) 内的 `role="tab"` 既无 `aria-controls` 关联 `tabpanel`，也未实现左右方向键焦点切换。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/island/islandFormatters.ts`（原 `L57-196`，目标 `~155L`）：健康状态徽标、服务行格式化与模型计费模式（API/套餐折算/本地免费参考价）文案生成器。
  2. `apps/web/src/components/desktop/island/IslandOverviewBento.tsx`（原 `L1107-1355`，目标 `~260L`）：Antigravity 2×3 KPI 概览卡与独立局部维护 `hoveredCell` 的 22 周热力图子组件（修复 `overviewNav` 真实视图切换或平滑滚动定位，统一时间窗口口径）。
  3. `apps/web/src/components/desktop/island/IslandQuotaAndCostCards.tsx`（原 `L1357-1517`，目标 `~185L`）：配额进度卡、账户徽章卡与独立局部维护 `hoveredBar` 的 18 日成本趋势柱状图组件。
  4. `apps/web/src/components/desktop/island/IslandUsageBreakdown.tsx`（原 `L1519-1833`，目标 `~320L`）：用受控用户显式开关修复折叠逻辑的「按 Agent / 最近调用 / 7 日历史」三标签明细组件。
  5. `apps/web/src/components/desktop/island/IslandServicesView.tsx`（原 `L608-922, L1836-1918`，目标 `~340L`）：基于可扩展 `ServiceInspectorDescriptor` 驱动的服务列表与诊断抽屉（解耦 `jobs`/`vork` 硬编码）。
  6. `apps/web/src/components/desktop/DynamicIsland.tsx`（原 `L1-56, L198-607, L924-1106, L1921-1987`，目标 `~420L`）：胶囊顶栏态、悬停/固定/快捷键状态机、告警 Toast 派发与 `StatusDots`。

### `apps/web/src/components/desktop/IPhoneMirrorWindow.tsx`
- **规模与导出状态**：`2907 lines`（**>=600L 巨石 #14 — Batch 8 最大 TSX 巨石**） · 状态：`PARTIAL_DEAD`（`IPHONE_SCREENSHOT_EVENT`、`IPHONE_TOGGLE_REMOTE_EVENT`、`IPhoneMirrorWindow` 被 `DesktopShell.tsx`、`DesktopMenuBar.tsx`、`DesktopMenuDropdowns.tsx` 引用；`MirrorScreenAnchor` [`L87`]、`ViewportScreenOffset` [`L94`]、`IPhoneMirrorWindowProps` [`L172`] 全仓 `0` 外部引用；`normalizeMirrorWheelDelta` [`L99`]、`computeMirrorScreenAnchor` [`L115`] 仅测试引用）
- **职责概述**：1:1 无边框悬浮真机投屏与反控窗口，统一承载 iOS ScreenCaptureKit 60fps WebSocket H.264/WebCodecs 硬解流、Android `scrcpy` 60fps 流、Electron/浏览器选窗 MediaStream 兜底与 USB 采集卡输入，支持单窗隐藏原生窗口锚点同步、F8 框内触控/滚轮/快捷键/中文输入法（IME）反控与 F9 原生 PNG 截屏。
- **逐行缺陷、安全、多租户与性能审计**：
  - `IPhoneMirrorWindow.tsx:635-696,809-819,998-1004,1021-1042,2113-2125`：**单窗模式下关闭/断开/卸载窗口导致系统原生 `iPhone Mirroring.app` 永久隐身泄漏**。默认 `singleWindowMode = true` (`224-230`) 连接成功后会调用 `hideNativeMirrorWindow` (`815,817`) 将 macOS 原生镜像窗口停泊隐藏在后方；但无论用户点击红色关闭钮 (`2300`)、断开连接 (`2332`)、`open` 变 `false` (`1003`) 还是组件卸载 (`1023-1041`)，`teardownAll` 都**从未调用 `showNativeMirrorWindow()`** 恢复原生窗口！若宿主守护进程未兜底或中途断连，用户桌面上系统原生 iPhone 镜像将彻底消失无法点按。
  - `IPhoneMirrorWindow.tsx:645-646,769-786,829,918-928`：**WebCodecs 解码器异常分支泄漏与 `<canvas>` 隐私帧残留**。① `connectWebSocketStream` 在 `L769` 已实例化 `new PhoneStreamDecoder` 并赋给 `decoderRef.current`，若 `L829` `new PhoneMirrorWsSession(wsUrl, ...)` 抛错进入 `catch` (`918-928`)，未调用 `decoderRef.current?.destroy()` 释放底层 `VideoDecoder`；② `teardownAll` (`645`) 销毁解码器后未清空 `canvasRef.current` 的宽高缓冲（最高 `2160p` 的用户私人手机微信/短信/验证码画面仍驻留在 `<canvas>` 位图内存中）。
  - `IPhoneMirrorWindow.tsx:83-85,183-241`：**多租户配置串味**。`PREFERRED_MODE_STORAGE_KEY`、`SCALE_PRESET_STORAGE_KEY`、`SINGLE_WINDOW_STORAGE_KEY` 全部直接读写裸 `window.localStorage`，未走 `privateStorage`。
  - `IPhoneMirrorWindow.tsx:77,2227-2239,2401-2409`：**通用真机投屏底座硬编码耦合招聘采集抽屉**。顶栏工具条直接内嵌招聘专属按钮「采集 (`Collect jobs`)」与 `<PhoneUseCollectorDrawer>`，违反通用 Desktop Agent OS 扩展边界。
  - `IPhoneMirrorWindow.tsx:1916-1938`：**连接态每次鼠标移动触发同步 `getBoundingClientRect()`**。`handleShellPointerMove` 在未拖拽时对每一次 `pointermove` 同步测量 `windowRef.current.getBoundingClientRect()` 仅用于判断鼠标是否在顶部 `30px`~`74px` 区间，而 `iphone-mirror.css:251` 本就具备纯 CSS `:hover` 浮现机制。
  - `IPhoneMirrorWindow.tsx:2150`：Android 标题兜底分支 `return model ? \`Android · ${model}\` : "Android 镜像"` 漏接 `t("Android 镜像", "Android Mirror")`。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/mirror/mirrorStorageAndGeometry.ts`（原 `L83-256, L411-518`，目标 `~240L`）：接入 `privateStorage` 的投屏偏好存储、屏幕锚点换算 `computeMirrorScreenAnchor`、滚轮归一化与机身体积自适应计算（移除死导出 `MirrorScreenAnchor`、`ViewportScreenOffset`、`IPhoneMirrorWindowProps`）。
  2. `apps/web/src/components/desktop/mirror/useMirrorStreamSession.ts`（原 `L258-292, L340-368, L560-1327, L2080-2126`，目标 `~580L`）：统一管理 WebSocket H.264 `PhoneStreamDecoder`、MediaStream 选窗/USB 流与环境探测，在 `teardownAll`、`catch` 与卸载时确保调用 `showNativeMirrorWindow()`、`decoder.destroy()` 及清零 `canvas.width = canvas.height = 0`。
  3. `apps/web/src/components/desktop/mirror/useMirrorRemoteControl.ts`（原 `L1329-1883, L1947-1970`，目标 `~430L`）：F9 原生帧截屏、F8 反控开关、指针坐标映射、非被动滚轮转发、硬件快捷键与中文 IME 合成输入控制钩子。
  4. `apps/web/src/components/desktop/mirror/MirrorStandbyPanels.tsx`（原 `L2466-2819`，目标 `~360L`）：待机态 iPhone Continuity / Android `scrcpy`（含 Wi-Fi ADB 抽屉）/ USB 采集卡三标签连接面板。
  5. `apps/web/src/components/desktop/IPhoneMirrorWindow.tsx`（原 `L294-339, L1884-2079, L2128-2465, L2820-2907`，目标 `~450L`）：无边框悬浮机身外壳、CSS 变量拖拽、顶部工具栏与可插拔 `renderSideWing` 扩展槽。

### `apps/web/src/components/desktop/PhoneUseCollectorDrawer.tsx`
- **规模与导出状态**：`1763 lines`（**>=600L 巨石 #15**） · 状态：`PARTIAL_DEAD`（`PhoneUseCollectorDrawer` 仅被 `IPhoneMirrorWindow.tsx:77,2228` 引用；`PhoneUseCollectorDrawerProps` [`L67`] 全仓 `0` 外部引用）
- **职责概述**：依附在手机镜像窗口侧翼的 `phone-use` 视觉岗位采集与审阅器，涵盖 5 大招聘 App 扫描与拉起、单屏 OCR 识别、全自动滑屏采集轮询、强制人工验证码门禁（HITL Gate）、双栏主从岗位详情检视器及勾选写入本地岗位索引。
- **逐行缺陷、安全、多租户与性能审计**：
  - `PhoneUseCollectorDrawer.tsx:260-269,291-314,438-465,947` + `IPhoneMirrorWindow.tsx:2227`：**高危真机自动化孤儿会话失控 Bug**。当全自动采集正在运行（`session.status === "running"`）时，若用户点击右上角关闭钮 (`947`) 或顶栏「采集」切换收起侧翼，组件直接卸载；`L461-464` 仅清除了前端轮询 `clearInterval(timer)`，**既未调用 `stopPhoneCollection` 终止后端自动滑屏点击任务，重新点开抽屉时 `L295` `getPhoneUseStatus` 也不会恢复正在运行的 `session` 和已采集 `jobs`**，导致物理手机仍在被后台无头操控滑屏而界面失去停止入口且已采数据清零！
  - `PhoneUseCollectorDrawer.tsx:1-1763`（尤其 `L35-60,215,358,808,1080-1149,1735-1760`）：**架构分层严重错位**。整个 1,763 行垂直招聘抓取业务（硬编码 `"boss"`/`"BOSS直聘"`、JD 详情补全、薪资/HR 字段解析、`previewAndImportPhoneJobs` 与跳转 `atlas`）直接放在 `components/desktop/` 桌面壳层目录下，阻碍桌面壳层作为独立通用 Agent OS 开源复用。
  - `PhoneUseCollectorDrawer.tsx:776-801,1524-1537`：**剪贴板写入静默吞错却虚假提示“已复制”**。`handleCopyJobDetails` 在 `navigator.clipboard.writeText` 抛错或权限受限时被空 `catch` 吞掉 (`783-785`)，随后无条件执行 `setCopiedJobId(job.id)` (`787`) 渲染绿色 `"✓ 已复制"` 徽标误导用户。
  - `PhoneUseCollectorDrawer.tsx:1657-1714`：**非法交互控件嵌套（无障碍缺陷）**。外层 `<div className="os-phone-collector-card-main" role="button" tabIndex={0}>` (`1657-1659`) 内部嵌套了子 `<button className="os-phone-collector-card-detail-btn">` (`1700-1711`)，违反 WAI-ARIA 禁止在 `role="button"` 内嵌套交互按钮的规范。
  - `PhoneUseCollectorDrawer.tsx:79-83`：`formatOpenCvLabel` 在后端未返回版本号（`!version`）时凭空硬编码返回并不存在的 `"OpenCV 5.0"` (`80`)，违背真实遥测原则。
  - `PhoneUseCollectorDrawer.tsx:272-289`：`updateSide` 仅按折叠宽度检测 `spaceLeft < 352` (`284`)，未将 `isInspectorExpanded` 加入依赖或按展开宽度 `652px` 重新判定左右停靠方向，导致展开详情时在常规笔记本视口下左侧列表栏直接溢出屏幕左边界被裁切！
- **>=600L 模块化拆分方案**（同时将业务部分迁出 `components/desktop/` 至 `features/phone-collector/`，在 `desktop/` 仅保留通用侧翼容器）：
  1. `apps/web/src/components/desktop/mirror/MobileAgentWingShell.tsx`（抽离自原 `L194-208, L271-290, L908-1000, L1248-1355`，目标 `~260L`）：通用 OS 级手机 Agent 侧翼容器（自适应视口剩余宽度的左右翻转、视觉引擎状态徽章、通用动作轨迹流 `TraceStrip` 与强制人工介入 `HumanGateBanner`）。
  2. `apps/web/src/features/phone-collector/usePhoneJobCollection.ts`（原 `L150-192, L209-269, L291-700, L803-869`，目标 `~440L`）：招聘 App 探测/启动、采集会话状态机（挂载时自动通过 `getPhoneCollectionStatus` 恢复活跃会话，关闭时提示或显式保持后台运行状态徽标）与入库逻辑。
  3. `apps/web/src/features/phone-collector/PhoneCollectorControls.tsx`（原 `L1000-1247`，目标 `~260L`）：5 平台选择器、关键词/城市目标输入与采集参数控制栏。
  4. `apps/web/src/features/phone-collector/PhoneJobInspector.tsx`（原 `L85-149, L701-802, L873-905, L1357-1760`，目标 `~450L`）：修复剪贴板真实校验与按钮嵌套语义的岗位卡片列表及双栏完整 JD 审阅器。

### `apps/web/src/components/desktop/desktop-widgets.css`
- **规模与导出状态**：`1380 lines`（**>=600L 巨石 #16**） · 状态：`ACTIVE`（被 `DesktopWidgetLayer.tsx:38` 导入；`!important` = `16`，`backdrop-filter` = `5`）
- **职责概述**：桌面冰晶小组件层样式表，包含磁吸对齐线、智能叠放卡片容器、悬停胶囊工具栏、光学折射边框伪元素及 5 张小组件卡片专属视觉样式。
- **逐行缺陷、性能与样式架构审计**：
  - `desktop-widgets.css:5,10-12` 与 `DesktopWindow.tsx:88,140`：**「置顶悬浮」层级失效 Bug**。`.os-desktop-widgets[data-pinned="true"]` 固定设为 `z-index: 38` (`11`)，而 `DesktopWindow.tsx` 的窗口层级从 `30` 起每次点击无界递增；用户在正常使用中聚焦切换窗口超过 8 次后，普通业务窗口（`z-index >= 39`）就会直接盖住用户明确开启了「已置顶」的桌面小组件！
  - `desktop-widgets.css:100-102,175-176,374-375,927-928`：**悬停常驻合成层与多层高半径模糊开销**。`.os-widget-stack:hover { will-change: transform; }` 在仅悬停未拖拽时即升级独立合成层，且每张小组件表面均挂载 `backdrop-filter: blur(28px~30px) saturate(185%~190%)`（展开全部 5 张卡片时桌面上同时存在 5 块独立实时背景模糊纹理 + 悬停工具栏 `blur(16px)`）。
  - `desktop-widgets.css:116-118`：`.os-widget-stack[data-dragging="true"] * { cursor: grabbing !important; }` 在拖拽期使用通配后代选择器 `*` + `!important`。
  - `desktop-widgets.css:1334-1368`：减弱动态效果规则在 `@media (prefers-reduced-motion: reduce)` 与 `html:is([data-reduce-motion="true"], [data-reduced-motion="true"])`（混用两种属性拼写！）之间整段重复，连用 `12` 个 `!important`。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/widgets/widgets-stage-and-stack.css`（原 `L1-384, L1294-1380`，目标 `~450L`）：小组件舞台容器（对齐归一化后的窗口层级标尺）、磁吸线、悬停工具条、折射边框与去重后的单套减弱动态效果规则。
  2. `apps/web/src/components/desktop/widgets/widgets-cards-horology-weather.css`（原 `L385-915`，目标 `~520L`）：精密时钟、专注冲刺与五种天象配色天气卡样式。
  3. `apps/web/src/components/desktop/widgets/widgets-cards-ai.css`（原 `L916-1293`，目标 `~380L`）：AI 额度管家与 AI 通道矩阵卡片样式。

### `apps/web/src/components/desktop/dynamic-island-analytics.ts`
- **规模与导出状态**：`684 lines`（**>=600L 巨石 #17**） · 状态：`PARTIAL_DEAD`（**`9` 个零引用死导出**：`ProviderScope` [`L21`]、`TokenRollups` [`L29`]、`QuotaSummary` [`L37`]、`HeatmapMonthTick` [`L69`]、`TokenHeatmapData` [`L74`]、`ScopedHistoryProjection` [`L132`]、`TOKENS_PER_FAUST` [`L518`]、`formatModelHumanName` [`L529`]、`OverviewBentoMetrics` [`L563`]；另有 **1 个仅测试引用导出** `formatFaustCopies` [`L520`]）
- **职责概述**：灵动岛纯数据聚合与可视化计算引擎，负责模型供应商归桶、历史按引擎投影、今日/30日/累计汇总、午夜配额倒计时、18 日成本火花图、22×7 贡献热力图及 2×3 Bento KPI 统计。
- **逐行缺陷与算法正确性审计**：
  - `dynamic-island-analytics.ts:606-627,657-660,681`：**`computeOverviewBentoMetrics` 跨时间窗口（`30d` / `all`）的 2 处统计失真 Bug**。
    1. **`topModelLabel` 仅看今日忽略历史 (`607,623-626,681`)**：`topModel` 只遍历当日 `models`（`status.usage.models`），完全未读取 `history` 中过去 7 天 / 30 天 / 全部历史的引擎调用权重；导致用户次日清晨尚未发起当天首调（`todayCalls === 0`）但切换到 `30 天` 或 `全部`（显示数千次历史调用、数百万 Token）时，「最常用模型」却荒谬地返回 `null`（UI 显示“待命就绪 / Standby”）！
    2. **`cacheHitPct` 仅按当日输入分母计算却展示在 30 天/全部卡片上 (`619-622,657-660`)**：`cachedTokens` 与 `todayInput` 均只取自当天内存态，当 `range` 为 `"30d"` 或 `"all"` 时，仍直接把「仅今日缓存命中率」当成 30 天/全量缓存命中率展示。
  - `dynamic-island-analytics.ts:138-152`：**`inferProviderKey` 子串贪婪匹配误判**。`L141` `normalized.includes("o3")` 无词边界校验，任何含 `"o3"` 子串的非 OpenAI 模型（如 `"mistral-nemo3"`、自定义微调名）都会被误判归入 `"codex"`；而 OpenAI 的 `"o1"` / `"o1-mini"` / `"o1-preview"` 因既不含 `"o3"`/`"o4-"` 也不含 `"gpt-"`/`"chatgpt"`/`"openai"` (`150`)，反而掉入 `"other"`（其他引擎）！
  - `dynamic-island-analytics.ts:106-113`：`parseDayUtc` 在日期格式异常时回退为带本地时分秒的 `new Date()` (`108`) 而非当日 UTC 零点。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/island/analytics/providerAndQuotaMath.ts`（原 `L1-48, L82-336, L529-561`，目标 `~310L`）：带词边界正则的模型供应商归桶（补齐 `o1` 系列与通用可扩展映射）、历史投影、30 日汇总与配额倒计时计算（收敛未使用的死导出类型）。
  2. `apps/web/src/components/desktop/island/analytics/chartsAndBentoMath.ts`（原 `L49-81, L338-527, L563-684`，目标 `~350L`）：18 日趋势图、22 周热力图与修复 `30d`/`all` 历史权重回退后的 `computeOverviewBentoMetrics`。

### `apps/web/src/components/desktop/dynamic-island.css`
- **规模与导出状态**：`2808 lines`（**>=600L 巨石 #18**） · 状态：`ACTIVE`（被 `DynamicIsland.tsx:35` 导入；`!important` = `18`，`backdrop-filter` = `5`）
- **职责概述**：灵动岛全生命周期样式表，涵盖胶囊常态/活跃波形/告警态、展开态液态玻璃面板、供应商筛选栏、Antigravity 2×3 Bento 卡片、热力图、配额/账户宝石卡、火花图、服务检查器及容器/视口双轨响应式断点。
- **逐行缺陷、性能与样式架构审计**：
  - `dynamic-island.css:1062-1074,1084-1217,1928-1942,1952-1992,2055-2067`：**残留约 `200` 行 100% 零引用的历史迭代死样式**。包含旧版“crop_13 三栏黑曜石 Bento”整套 `.os-island-bento*` (`1084-1217`，134 行)、`.os-island-usage-footnote` (`1062-1074`)、`.os-island-provider-icon.is-lg` (`1928-1942`)、`.os-island-brand-head/.os-island-brand-mark/.os-island-brand-title` (`1952-1992`) 与 `.os-island-live-tag` (`2055-2067`)，在 `DynamicIsland.tsx` 中均已无任何对应 DOM。
  - `dynamic-island.css:38-45,94-111,284-305`：**展开/收起动画同时过渡 `width` + `grid-template-rows` 叠加 `blur(48px)` 高开销重排重绘**。灵动岛展开时从 `210px` 过渡到 `588px` (`39,94`)，内部同时做 `grid-template-rows: 0fr -> 1fr` (`291,302`)，而背景挂着高达 `blur(48px) saturate(1.9~2.05)` (`109,131`) 的超大半径实时背景模糊，导致 240ms 动画每帧触发内部复杂网格回流与高成本模糊重采样。
  - `dynamic-island.css:1297-1381` 与 `L1383-1523`：**`@container menubar` 与 `@media` 双重断点规则重复且数值打架**。两套响应式块定义了几乎相同的锚点与胶囊规则，但展开态在 `@container menubar (max-width: 1260px)` 下为 `width: min(568px, ...); z-index: 60` (`1319-1320`)，在 `@media (max-width: 1120px)` 下却突变为 `width: min(520px, ...); z-index: 96` (`1405-1406`)。
  - `dynamic-island.css:1269-1295,1702-1727`：向上耦合外部布局类 `.agent-layout.is-agent-open` (`1269`)；滚动条伪元素重复并列声明 `html[data-workspace-theme][data-theme] .os-island` 与 `html .os-island` (`1702-1727`)。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/island/island-shell.css`（原 `L1-358, L1218-1268, L1562-1606, L1697-1951, L2758-2780`，目标 `~620L`）：胶囊顶栏态、展开容器、顶/底工具栏、引擎筛选胶囊与 `StatusDots`（删除约 200 行历史死选择器）。
  2. `apps/web/src/components/desktop/island/island-bento-charts.css`（原 `L1994-2757`，目标 `~680L`）：Antigravity 2×3 KPI 概览、22 周热力图、配额/账户卡与 18 日成本火花图样式。
  3. `apps/web/src/components/desktop/island/island-usage-services.css`（原 `L359-1082, L1607-1695`，目标 `~640L`）：模型/最近调用/7 日历史明细列表、定价告警与服务诊断抽屉样式。
  4. `apps/web/src/components/desktop/island/island-responsive.css`（原 `L1269-1560, L2781-2808`，目标 `~310L`）：统一以 `@container menubar` 为主的响应式与减弱动态效果规则（解耦 `.agent-layout` 外部类名依赖）。

### `apps/web/src/components/desktop/iphone-mirror.css`
- **规模与导出状态**：`1184 lines`（**>=600L 巨石 #19**） · 状态：`ACTIVE`（被 `IPhoneMirrorWindow.tsx:78` 导入；`!important` = `11`，`backdrop-filter` = `4`）
- **职责概述**：真机投屏悬浮机身外壳、悬停自适应顶栏、红黄绿交通灯、待机三模式连接面板、实时 `<canvas>`/`<video>` 舞台与框内触控/IME 隐藏输入层样式表。
- **逐行缺陷、性能与样式架构审计**：
  - `iphone-mirror.css:63`：**`z-index: 600` 越权遮挡整个桌面 OS 顶栏与所有系统弹层**。桌面壳层其余系统级浮层均处于 `30..96` 标尺内（菜单栏 `80`、菜单下拉框 `95`、控制中心 `70`、Launchpad `72`、灵动岛 `60/96`、Toast `85`），而 `.os-iphone-mirror` 直接硬写 `z-index: 600`！当手机镜像停靠在右上或拖至顶部附近时，打开顶栏菜单、控制中心、灵动岛或 Launchpad 都会被手机镜像窗口严密遮挡（触发 `[occluded]` 交互故障）！
  - `iphone-mirror.css:454-456,1124,1144`：**全局未加命名空间的 `.is-spinning` 类污染**。在顶层作用域直接声明 `.is-spinning { animation: os-iphone-spin 720ms linear infinite; }`，未限定在 `.os-iphone-mirror` 下，污染全应用同名工具类。
  - `iphone-mirror.css:908-928,991-1045`：为压过全局表单样式，对输入框和 `<select>` 连写 3~4 行 `html[data-workspace-theme][data-theme] .os-iphone-mirror .os-iphone-screen select` 高权重并列选择器。
  - `iphone-mirror.css:1121-1178`：`@media (prefers-reduced-motion: reduce)` 与 `html:is([data-reduce-motion="true"], [data-reduced-motion="true"])` 重复抄写两遍减弱动画规则并堆叠 `10` 个 `!important`。
- **>=600L 模块化拆分方案**：
  1. `apps/web/src/components/desktop/mirror/iphone-mirror-chassis.css`（原 `L1-457, L1047-1184`，目标 `~580L`）：悬浮机身轮廓（将 `z-index` 纳入桌面窗口管理器统一层级 `40..65` 低于顶栏菜单 `80+`）、悬停顶栏、实时 `<canvas>`/`<video>` 舞台、作用域限定的 `.os-iphone-mirror .is-spinning` 及合并后的单套减弱动画规则。
  2. `apps/web/src/components/desktop/mirror/iphone-mirror-standby.css`（原 `L458-1046`，目标 `~560L`）：待机态 iOS Continuity、Android 设备列表/Wi-Fi 调试抽屉与 USB 视频选择面板样式（随待机面板按需加载，用 `@layer` 消除高权重选择器前缀）。

### `apps/web/src/components/desktop/phone-use-collector.css`
- **规模与导出状态**：`1688 lines`（**>=600L 巨石 #20**） · 状态：`ACTIVE`（被 `PhoneUseCollectorDrawer.tsx:62` 导入；`!important` = `7`，`backdrop-filter` = `2`）
- **职责概述**：视觉岗位采集侧翼抽屉样式表，定义毛玻璃侧翼容器、引擎状态徽章、5 平台分段按钮、自主轨迹条、人工介入告警卡、岗位卡片列表与 `640px` 展开态双栏主从详情阅读器。
- **逐行缺陷、性能与样式架构审计**：
  - `phone-use-collector.css:26,51,67-77`：**展开态 `640px` 侧翼越出视口左边缘裁切与 `blur(26px)` 宽度布局动画**。`.os-phone-collector-wing` 默认锚定在手机窗口左侧 `right: calc(100% + 12px)` (`26`)，展开详情时宽度从 `336px` 暴增至 `min(640px, calc(100vw - 360px))` (`68`) 且对 `width` 做 `200ms` 布局过渡 (`51`)；一方面在带 `backdrop-filter: blur(26px)` (`34`) 的容器上动画 `width` 每帧引发双栏文本回流与背景模糊重采样，另一方面当手机窗口距屏幕左缘在 `352px~652px` 之间时（`PhoneUseCollectorDrawer.tsx:284` 仍判定 `data-side="left"`），展开后的左侧筛选框与勾选列会直接溢出视口左边界被截断不可点击！
  - `phone-use-collector.css:477-517,668-676,1129-1135`：再次使用 `html[data-workspace-theme][data-theme] .os-phone-collector-wing.os-phone-collector-drawer input...`（特异性高达 `(0,5,2)`）硬刚全局输入框样式。
  - `phone-use-collector.css:1651-1682`：减弱动态效果规则不一致——`@media (prefers-reduced-motion: reduce)` (`1651-1676`) 限制了 17 个子按钮/卡片的 `transition-property`，而应用内开关 `html:is([data-reduce-motion="true"], ...)` (`1678-1682`) 仅禁用了外层 `.os-phone-collector-wing`，漏掉了全部子控件过渡与 `.is-spinning` 旋转动画。
- **>=600L 模块化拆分方案**（随组件拆分同步拆为通用侧翼壳层 + 业务采集器样式）：
  1. `apps/web/src/components/desktop/mirror/mobile-agent-wing.css`（原 `L1-288, L678-909, L1650-1688`，目标 `~520L`）：通用手机侧翼毛玻璃容器（用 `max-width` 视口钳制 + `transform` 替代 `width` 布局过渡防溢出裁切）、能力芯片、动作轨迹条、人工门禁横幅与统一的减弱动态效果规则。
  2. `apps/web/src/features/phone-collector/phone-collector-controls.css`（原 `L289-677`，目标 `~390L`）：平台探索条、5 平台分段器、关键词/城市输入框与采集操作按钮样式。
  3. `apps/web/src/features/phone-collector/phone-collector-inspector.css`（原 `L910-1649`，目标 `~730L` → 提炼卡片公共令牌后收敛至 `~540L`）：岗位卡片列表、双栏主从筛选器、完整 JD 阅读器与底部入库栏样式。

---

## Batch 9 阶段总结：多账号模型选择器 (composer/*) 与根级共享壳层/身份/学习组件群 (components/*)

### 1. 架构意图 vs 真实实现偏差（通用桌面 Agent OS 视角）
- **根级 `src/components/` 扁平堆砌失控与跨层反向耦合（60 个根文件 + `composer/*` 3 个文件，共 63 个文件 / 26,005 行）**：`apps/web/src/components/` 未按 OS 内核层与业务微应用层分治，而是将 7 类职责迥异的模块直接平铺在根目录：① 身份鉴权与恢复门禁（`IdentityGate` / `CasdoorAccess` / `LoginShowcase` / `LoginGlobe` / `RecoveryArchives` / `WorkspaceBoot`）；② 壳层顶栏、主题偏好与全局确认框/引导（`WorkspaceMenu` / `WorkspacePreferences` / `ConfirmationDialog` / `FirstRunGuide` / `SpotlightGuide`）；③ 微应用沙箱权限与桌面悬浮提词器 HUD（`MicroAppPermissionModal` / `StarPrompterHudOverlay`）；④ 简历工作室耦合件（`AutoSaveControls` / `DocumentSaveStatus` / `IssuesPanel` / `ProjectUnderstandingPanel` / `ProjectContributionReview`）；⑤ 求职跟进与后台盯梢（`ApplicationFollowups` / `BackgroundJobWatch` / `domestic-delivery.css` / `job-search-conversation.css`）；⑥ PDF 学习路径与双语译稿工坊（`LearningPathWorkspace` / `LearningTranslationPanel` / `LearningOriginalPage`）；⑦ 零鉴权营销落地页（`PublicLanding` / `public-showcase.css`）。更严重的是，根组件 `BackgroundJobWatch.tsx:16-23` 反向深入导入 6 个 `./atlas/*` 子目录内部模块，`GlobalWorkspaceOverlays.tsx:63-155` 用 92 个透传属性充当上帝弹窗漏斗，彻底模糊了 Desktop Agent OS 壳层与上层业务 App 的模块边界。
- **四套新旧模型配置与账号授权界面并存割裂，且各自存在高危状态缺陷**：
  - **新一代多账号中心（`composer/ModelPickerPopover.tsx` 2,137 行 + `ThinkingDepthSlider.tsx` 537 行）**：虽已支持 Antigravity ACP、Claude Code、Codex、Gemini CLI 多槽位切换，但 `apiKeyDraft` 在全 Provider 间共享单一 React state，切换左侧 Provider Rail 时未清空 (`ModelPickerPopover.tsx:405,1038,1454-1545`)，导致在 Claude/Codex 输入一半的 API Key 切到 Gemini 标签页时直接在 `GEMINI_API_KEY` 输入框内回显串槽；底栏状态判定写为 `activeAcpProfile.authenticated || acpState?.authenticated` (`ModelPickerPopover.tsx:2030`)，只要主账号已登录，新建未登录副槽位也会被误判为已认证 `"Google AI Pro"`，导致副槽位的 `"Google 账号登录"` 按钮 (`2047-2057`) **100% 不可达**；同时 `ThinkingDepthSlider.tsx:150` 将瞬态 `disabled={busy}` 与模型能力锁定 `locked` 混为一谈，发送消息瞬间滑块跳回默认档并误标为 `"Instant"` / `"Auto-managed by Orchestrator"` (`390,518`)。
  - **旧世代单 Key 弹窗与碎片化入口并存**：`AiConfigModal.tsx`（706 行，维护扁平 `privateStorage` 单 `LlmConfig`，且 `handleTestConnection("generation")` 在 `233-235` 提前 `return` 触发同步 `finally { setTesting(false) }` `258`，令生成测试加载态 `635-638` 与成功横幅 `661-662` 沦为 100% 死代码）、`AiModelSelect.tsx`（555 行独立下拉框）、`NativeToolConnections.tsx`（104 行无 `profileId` 概念的旧版单槽位 CLI 面板）、`ProjectUnderstandingPanel.tsx:458,554`（原生 `<select>` 运行时选择器与 `<ChatGptComposerMenu>` 并列）以及 `LearningTranslationPanel.tsx:171`（硬编码锁死官方 DeepSeek Key）同时暴露，造成严重的认知分裂与路由状态不一致。
- **身份门禁、恢复空间与多租户边界漏洞**：
  - **同账号重登强制整页刷新摧毁内存草稿（违背自身 UI 承诺）**：`IdentityGate.tsx:50` 在会话过期锁定遮罩上明确提示 `"本页已锁定，草稿保留。重新登录后恢复"`，并在 `105` 行用 `hidden` / `inert` 保活 `{children}` 子树；但过期回调未清空 `user` 状态，重登提交时 `IdentityGate.tsx:96` 仅判断 `if (user) { window.location.reload(); return; }` **漏判了 `result.principal.id !== user.id`**，导致同一用户重新输入密码后必定触发整页 `reload()`，瞬间清空所有未落盘内存态；首次本地登录还会被 `WorkspaceBoot.tsx:13` 硬编码 `1800ms` 假加载屏无故阻塞。
  - **多租户/作用域键不一致与越界存储**：`GlobalWorkspaceOverlays.tsx:441` 给 `ResumeTranslateModal` 传视图级 `activeResume.id`，而 `480` 行给 `ResumeOptimizationModal` 传文档级 `doc.documentId ?? activeResume.id`；`ResizableWorkspace.tsx:19,34` 直接读写未按租户命名空间隔离的 `window.localStorage`；`RemoteSourceGrantControl.tsx:63-200` 发起授权与刷新请求未接入 `captureIdentityLease` 租户切换熔断；`LearningPathWorkspace.tsx:426,511` 绕过恢复抽象直接拼接底层存储键 `"betterme.recovery.v1:learning-path:v1"`。
- **登录地球仪 WebGL/Canvas 渲染税与 `KeepAliveSlot` 后台轮询风暴**：
  - `LoginGlobe.tsx`（684 行）采用 `cobe` WebGL 球体 + 全尺寸 2D `fxCanvas` 双画布叠加（非 Three.js）：挂载即新建抛弃型 WebGL 上下文读取 `UNMASKED_RENDERER_WEBGL` 指纹 (`6-12`)，忽略应用级 `reduceMotion` 设置，每帧 60Hz 执行约 240 次 `ctx.save()/restore()`、15 次 `createRadialGradient` 与未缓存 `ctx.measureText` (`311-496`)，卸载时 `globe.destroy()` (`621`) 未主动调用 `WEBGL_lose_context` 回收浏览器稀缺 WebGL 上下文配额。
  - 配合 `KeepAliveSlot` 隐藏驻留机制后，`LearningPathWorkspace.tsx:379-408`（选中任意教材后每 `3000ms` 永久轮询 `client.material()`，即便切走工作区甚至双实例挂载也绝不停止）、`LearningTranslationPanel.tsx:251-262`（`<details>` 收起时仍每 `2500ms` 轮询）、`BackgroundJobWatch.tsx:95-134,230-240`（`job-service` 离线时双定时器每 `12_000ms` 无退避空转报错）、`ApplicationFollowups.tsx:17-22`（无投递记录仍每 `30_000ms` 空转刷新时钟）形成持续后台资源泄漏。
- **CSS 特异性军备竞赛、跨组件样式污染与大面积中英文国际化断层**：
  - 本批次 23 个 CSS 文件累计包含 **131 处 `!important`**。典型重灾区包括：`job-search-conversation.css:5,49,138` 堆叠四重 `.job-search-conversation` 自重复选择器并用 `h2::after { content: "自然语言定标 · 官网原文核验" }` 把中文焊死在样式层；`learning-path-workspace.css:579-597` 对 `:disabled` 按钮强行设置 `opacity: 1 !important; color: #1E293B !important` 抹除禁用视觉反馈并跨文件污染 `.training-kit`；`identity.css:2` 与 `public-showcase.css:5-6` 在组件级 CSS 内重复 `@import` 全局 `tokens.css` / `primitives.css`；`autosave-controls.css:2,210` 与 `workspace-chrome.css:134,137` 重复定义冲突的 `.save-status-trigger`；`ai-model-select.css:680-716` 在子下拉框样式表内反向注入父级 `dialog.ai-config-modal` `!important` 覆盖。
  - 国际化与死代码：`LearningTranslationPanel.tsx`（912 行）、`LearningOriginalPage.tsx`（170 行）、`ProjectContributionReview.tsx`（64 行）完全未接入 `useUiPreferences`（100% 硬编码中文），`LearningPathWorkspace.tsx` 残留 60+ 处硬编码中文，`IdentityGate.tsx:47,50,94,99` 在已有 `t` 函数作用域内仍硬编码中文报错；`WorkspaceTaskSummary.tsx` 在生产环境零引用（`UNUSED` / `TEST_ONLY`）。

---

### Batch 9 逐文件台账（共 63 个文件，26,005 行）

### `apps/web/src/components/AiConfigModal.tsx`
- **基础画像**：`706 lines` | 旧世代单 Key 云端大模型（OpenAI 兼容 / Gemini / DeepSeek 等）连接配置与在线连通性探测 `<dialog>` 模态框 | **状态**：`PARTIAL_DEAD`（组件 `AiConfigModal` [`50`] 被 `GlobalWorkspaceOverlays.tsx:30,306` 挂载及 4 个测试文件引用；但第 `36` 行重导出 `export { DEFAULT_LLM_CONFIG } from "../lib/llm-config"` 在全仓生产与测试代码中**零外部导入**，所有消费方均直接从 `../lib/llm-config` 导入）。
- **目录与职责放置审视**：错放在根级 `src/components/`。它既维护传统单份 `LlmConfig`（与 `composer/ModelPickerPopover.tsx` 及桌面系统设置中的多账号模型中心职责重叠），又在弹窗内直接内嵌 `<OneOffAgentTask>` 真实推理探针，应合并收口至 `src/os-shell/settings/model-hub/` 并降级为“自定义 OpenAI-Compatible BYOK 端点子面板”。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/os-shell/settings/model-hub/llmProviderPresets.ts`（抽离原 `58-94`、`159-168`、`289-315` 的厂商预设表 `PRESETS`、DeepSeek UUID 追踪码误填检测及 Gemini/兼容端点归一化纯函数，目标 `~110` 行）；
  2. `src/os-shell/settings/model-hub/useLlmEndpointProbe.ts`（抽离原 `97-105`、`113-157`、`200-262` 的表单校验、`/models` 列表拉取、AbortController 竞态版本守卫与探针状态机，修复同步 `finally` 缺陷，目标 `~160` 行）；
  3. `src/os-shell/settings/model-hub/LlmConnectionProbeBar.tsx`（抽离原 `615-679` 的双阶连通性测试按钮组、`<OneOffAgentTask>` 探针桥接与结果反馈条，目标 `~120` 行）；
  4. `src/os-shell/settings/model-hub/AiConfigModal.tsx`（保留 `<dialog>` 生命周期、预设药丸切换、表单输入与保存编排壳层，目标 `~240` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `AiConfigModal.tsx:222-260,635-638,661-662`：**生成探测加载态与成功提示 100% 死代码 Bug**。点击“验证文本生成”调用 `handleTestConnection("generation")` 时，第 `227` 行刚执行 `setTesting(true)`，紧接着第 `233-235` 行命中 `if (kind === "generation") { setProbeConfig(checkedConfig); return; }` 立即退出 `try` 块，并在同一同步微任务内执行第 `258` 行 `finally { setTesting(false) }`！这导致第 `635,638` 行的 `testing && testKind === "generation"` 旋转加载态连 1 帧都不会渲染；同时第 `643` 行的 `<OneOffAgentTask onProbeStatus={handleProbeStatus}>` 仅更新 `probeOutcomes` (`113-120`) 而从不写入 `testResult`，致使第 `661-662` 行的 `testResult.kind === "generation" && testResult.success`（`"文本生成已验证"`）永远不可达。
  - `AiConfigModal.tsx:58-94`：`PRESETS` 在每次组件渲染时于函数体内重新构造含 `t(...)` 的大数组，且第 `165` 行用 `baseUrl` 字符串相等反推 `currentPreset`，一旦用户在 URL 末尾多输一个 `/` 即丢失当前厂商高亮。
  - `AiConfigModal.tsx:95-158`：弹窗关联单槽位 `LlmConfig`，未接入 `captureIdentityLease`；当底层会话租户切换而弹窗未卸载时，`availableModels` 与 `probeOutcomes` 缓存残留上一租户探测记录。
  - `AiConfigModal.tsx:36`：无用重导出 `DEFAULT_LLM_CONFIG` 增加模块耦合面。
- **更优替代方案**：废除独立顶层单 Key `AiConfigModal`，将自定义 OpenAI-Compatible BaseURL + API Key 统一纳入多账号 Provider Profile 体系（作为 `ModelPickerPopover` 与系统设置共享的“自定义 API 槽位”），并将文本生成探针改为单次轻量后端健康检查接口而非挂载整套 `<OneOffAgentTask>` 组件。

### `apps/web/src/components/AiModelSelect.tsx`
- **基础画像**：`555 lines` | 专供 `AiConfigModal` 使用的可搜索模型下拉选择器（通过 `createPortal` 将浮层挂载回父级 `<dialog>` Top Layer 内） | **状态**：`ACTIVE`（仅被 `AiConfigModal.tsx:33,560` 1 处生产文件引用，**零直接单元测试**）。
- **目录与职责放置审视**：仅服务于 `AiConfigModal` 单一父组件却平铺在 `src/components/` 根目录，且与 `composer/ModelPickerPopover.tsx` 重复造了两套独立的模型搜索、分组、徽标与键盘导航下拉实现；应随 `AiConfigModal` 迁入 `src/os-shell/settings/model-hub/` 或直接复用设计系统通用 `Combobox` 原语。
- **逐行缺陷、安全、多租户与性能审计**：
  - `AiModelSelect.tsx:487-535`：**无障碍 ID 抢占与 ARIA Combobox 契约残缺**。第 `487-500` 行渲染了一个 `tabIndex={-1}`、`aria-hidden="true"` 的隐藏原生 `<select id={id}>` 抢占了外部 `<label htmlFor={id}>` 传入的 `id`，导致用户或辅助技术点击外部 `<label>` 时焦点尝试落入 `aria-hidden` 隐藏节点而非第 `502` 行真正的交互按钮 `button[role="combobox"]`；同时第 `502-516` 行的 `role="combobox"` 未维护 `aria-activedescendant`，上下方向键移动 `activeIndex` (`348-378`) 时屏幕阅读器完全失聪。
  - `AiModelSelect.tsx:221-258`：`updatePosition` 在窗口 `scroll`（捕获阶段 `true`，即页面任意内部滚动容器滚动每一帧）与 `resize` 时同步调用 `triggerRef.current.getBoundingClientRect()` 并直接 `setPopoverStyle({...})`，未经 `requestAnimationFrame` 节流。
  - `AiModelSelect.tsx:66-148`：硬编码维护了一套静态模型元数据正则猜测表（匹配 `deepseek-r1`、`gemini-2.5`、`gpt-4o`、`claude-3` 等），与 `@better-me/agent-contracts` 中的模型目录元数据脱节，新型号（如 Gemini 4 / Claude 5.5）全部退化为未知默认分组。
- **更优替代方案**：移除隐藏 `<select id={id}>`，将 `id` 直接赋给触发器按钮并补齐标准 `aria-activedescendant`；模型能力标签统一读取 `@better-me/agent-contracts` 模型注册表，消除前端私有正则猜测。

### `apps/web/src/components/ApplicationFollowups.tsx`
- **基础画像**：`91 lines` | 投递机会跟进提醒列表 (`ApplicationFollowups`) 与沟通时间线日志 (`ApplicationCommunicationLog`) 双组件文件 | **状态**：`ACTIVE`（两个导出函数均被 `OpportunityWorkspace.tsx:13,678` 引用，但无独立单测）。
- **目录与职责放置审视**：**职责错放**。仅被 `OpportunityWorkspace` 使用的纯垂直求职业务子组件，不应放在根级 `src/components/`，应迁入 `src/apps/opportunities/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ApplicationFollowups.tsx:17-22`：**无条件后台 30 秒定时器空转**。无论 `due` / `jobs` 是否为空，也无论父级 `OpportunityWorkspace` 是否处于 `KeepAliveSlot` 隐藏状态，`useEffect` 均永久挂载 `window.setInterval(() => setNow(new Date()), 30_000)` 每 30 秒触发重渲染。
  - `ApplicationFollowups.tsx:81`：**英文界面硬编码中文时区后缀**。时间展示写死 `${item.occurredAt.replace("T", " ")} 北京时间`，在 `locale === "en"` 下直接拼出半英半中的 `"2026-... 北京时间"`，且未校验 `occurredAt` 本身是否真为 `Asia/Shanghai` 偏移。
  - `ApplicationFollowups.tsx:85-89`：**破坏性删除缺少二次确认**。第 `86` 行“取消草稿”调用了 `await confirm(...)` 二次确认，但紧邻的第 `89` 行“删除记录”按钮却直接调用 `onDelete(item.id)` 立即物理删除沟通记录，交互安全边界前后矛盾。
- **更优替代方案**：迁入 `opportunities/` 子目录；仅在组件可见且存在待跟进项时激活分钟级时钟对齐定时器；用 `Intl.DateTimeFormat(locale, { timeZoneName: "short" })` 替代硬编码 `"北京时间"`，并为删除记录补齐 `confirm()` 守卫。

### `apps/web/src/components/AutoSaveControls.tsx`
- **基础画像**：`186 lines` | 简历顶栏保存状态胶囊按钮与自动保存开关/手动保存/丢弃草稿弹出面板 | **状态**：`ACTIVE`（由 `components/resume/ResumeStudioHeader.tsx:25,216` 挂载，由 `tests/workspace-chrome.test.tsx` 测试）。
- **目录与职责放置审视**：已存在 `src/components/resume/` 目录（且唯一调用方就在 `resume/ResumeStudioHeader.tsx`），却将该简历专属控件遗留在根级 `src/components/`，应迁入 `src/components/resume/AutoSaveControls.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `AutoSaveControls.tsx:85-95`：**全局 `Escape` 事件穿透与外部点击时机缺陷**。第 `88` 行在 `document.addEventListener("keydown", onKey)` 中捕获 `Escape` 关闭气泡时未调用 `event.stopPropagation()`，若此时 `AutoSaveControls` 嵌在抽屉或窗口内，按一次 `Escape` 会同时关闭气泡并触发上层容器的 `Escape` 关闭逻辑；第 `92` 行使用 `document.addEventListener("click", ...)` 而非 `pointerdown`，用户在气泡内按下鼠标拖拽选字滑出边界松手即会误关面板。
  - `AutoSaveControls.tsx:6`：导入 `./autosave-controls.css`，其内部的 `.save-status-trigger` 与 `.autosave-compact-actions` 选择器与 `workspace-chrome.css:134-139` 发生跨文件重复定义冲突（详见对应 CSS 台账）。
- **更优替代方案**：迁入 `src/components/resume/`；将外部关闭监听改为 `pointerdown` 并在 `Escape` 处理中调用 `event.preventDefault(); event.stopPropagation()`；收口重复样式至单一模块。

### `apps/web/src/components/BackgroundJobWatch.tsx`
- **基础画像**：`480 lines` | 后台职位盯梢中心（管理多条定时巡检规则、立即巡检触发、命中职位分组卡片与桌面铃铛/Toast 通知） | **状态**：`ACTIVE`（`BackgroundJobWatchCenter` 与 `BackgroundWatchTarget` 被 `App.tsx:17,97,338,1278`、`GlobalWorkspaceOverlays.tsx:12,140` 及 `tests/background-job-watch-ui.test.tsx` 引用）。
- **目录与职责放置审视**：**严重目录边界倒挂**。文件放在根级 `src/components/`，但第 `16-23` 行连续深入导入 6 个 `./atlas/*` 子目录内部模块（`atlas/types`、`atlas/constants`、`atlas/api`、`atlas/utils`、`atlas/useWatchlist`、`atlas/CompanyLogo`），证明它本质上是 Atlas / 求职监控子应用的组成部分，却反向污染了根组件层并被挂进全局 `GlobalWorkspaceOverlays`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `BackgroundJobWatch.tsx:95-134,230-240`：**双路 `12_000ms` 无退避并发轮询风暴**。组件挂载后同时启动两条独立的 `12_000ms` 轮询循环（分别拉取盯梢列表状态与最新命中通知），当本地 `job-service` 未启动或端口不可达时，无指数退避、无断路器、也不感知 `KeepAliveSlot` 隐藏状态，每 12 秒持续触发失败请求与控制台异常。
  - `BackgroundJobWatch.tsx:312`：**非空断言潜在崩溃 (`hit.job.company!`)**。外层分组键虽过滤或兜底了空公司名，但卡片渲染处直接对可选字段写 `hit.job.company!`，一旦后端返回结构化缺省字段记录将传入 `undefined` 给下游 Logo/标题渲染器。
  - `BackgroundJobWatch.tsx:68,302,388`：**硬编码地区与中文渠道名泄漏**。第 `68` 行默认国家写死 `"中国"`，第 `302,388` 行回退标签硬编码 `"企业官网"` 等中文文本，在英文界面或海外求职场景下出现语言错配。
- **更优替代方案**：迁入 `src/components/atlas/job-watch/`（或独立 `src/apps/job-watch/`）；将双轮询合并为单一带指数退避与 `visibilitychange` 挂起能力的共享后台 Store / SSE 订阅，消除非空断言并全面接入 `t()`。

### `apps/web/src/components/CasdoorAccess.tsx`
- **基础画像**：`170 lines` | 第三方 OAuth / Casdoor 社交登录按钮网格与已有本地账号密码绑定确认表单 | **状态**：`ACTIVE`（由 `IdentityGate.tsx:10,112,124,160` 挂载，由 `tests/social-login.test.tsx` 测试）。
- **目录与职责放置审视**：与 `IdentityGate.tsx`、`LoginPreferences.tsx`、`LoginShowcase.tsx`、`LoginGlobe.tsx` 同属身份认证域，却散落在根级 `src/components/`，应整体归入 `src/os-shell/auth/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `CasdoorAccess.tsx:59-63`：**绑定失败时无条件清空用户刚输入的复杂密码**。在 `linkAccount` 提交处理中，`finally` 块 (`63`) 无条件执行 `form?.reset()`——即使服务端返回验证码/密码错误或网络瞬断失败，用户输入的 12–128 位长密码也会被立刻清空重填。
  - `CasdoorAccess.tsx:48-59`：**跳转取消后 `starting.current` 永久死锁**。点击社交登录设置 `starting.current = true` 后调用 `window.location.assign(url)` (`59`)；若桌面 WebView 拦截外跳、用户取消协议弹窗或浏览器从 bfcache (`pageshow`) 恢复页面，`starting.current` 永远停留在 `true`，所有 OAuth 按钮在整页刷新前彻底失灵。
  - `CasdoorAccess.tsx:10`：**死图标分支**。内置 `icons` 映射表包含 `microsoft` SVG 路径定义，但后端协议枚举与前端渲染分支仅消费 GitHub / Google / WeChat / Feishu 等渠道，该分支未被真实激活或缺少多色品牌规范校验。
- **更优替代方案**：迁入 `src/os-shell/auth/`；仅在绑定成功分支执行 `form?.reset()`；监听 `window.addEventListener("pageshow", ...)` 重置 `starting.current` 与加载态。

### `apps/web/src/components/ConfirmationDialog.tsx`
- **基础画像**：`77 lines` | 全局命令式二次确认框 Context Provider (`ConfirmationProvider`) 及 `useConfirm` / `useConfirmOrFallback` Hook | **状态**：`ACTIVE`（全仓 15 个生产组件与 15 个测试文件高频引用）。
- **目录与职责放置审视**：属于全局基础交互原语，应下沉至 `src/design-system/ConfirmationDialog.tsx` 或 `src/os-shell/primitives/`，而非混在业务组件根目录。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ConfirmationDialog.tsx:34-44`：**并发 `confirm()` 静默吞没前序请求**。状态仅保存单个 `pending` 对象而非 FIFO 队列；当某异步流程刚唤起确认框，另一组件紧接着调用 `confirm()` 时，第 `36` 行直接 `prev.resolve(false)` 静默拒绝前一个确认请求并瞬间替换弹窗文案，极易导致用户在不知情下点击“确认”执行了后弹出的危险操作！
  - `ConfirmationDialog.tsx:11`：`useConfirm` 在 Provider 缺失时直接抛出硬编码中文异常 `new Error("确认对话框未挂载")`；且第 `19-25` 行的 `useConfirmOrFallback` 在回退分支调用同步阻塞的 `window.confirm()`（在 Electron 沙箱或现代无头宿主中常被禁用直接返回 `false`）。
  - `ConfirmationDialog.tsx:69-70`：标题与正文使用静态全局字符串 `id="confirmation-title"` / `id="confirmation-message"` 而非 `useId()`，在测试或多根挂载场景下产生重复 DOM ID。
- **更优替代方案**：迁入 `src/design-system/`；将内部 `pending` 改为显式 FIFO 请求队列 `PendingConfirm[]`（当前弹窗关闭并动画结束后再弹出下一条），并用 `useId()` 生成无障碍关联 ID。

### `apps/web/src/components/DocumentSaveStatus.tsx`
- **基础画像**：`11 lines` | 简历顶栏纯展示型持久化与历史备份状态徽标 | **状态**：`ACTIVE`（由 `components/resume/ResumeStudioHeader.tsx:26,235` 及 2 个测试文件引用）。
- **目录与职责放置审视**：**职责错放 + 垂直领域耦合**。仅 11 行的简历专属指示器（第 `9` 行文案写死 `"简历已保存" / "Resume saved"`），唯一生产调用方是 `components/resume/ResumeStudioHeader.tsx`，却单独拆在根级 `src/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `DocumentSaveStatus.tsx:9-10`：超长嵌套五重三元表达式挤在单行内，可读性极差；且当 `status.kind === "saved"` 但 `status.hasPendingChanges === true` 时，第 `10` 行图标分支渲染绿色对勾 `<Check size={12} />`，而文字却是 `"等待保存 / Save pending"`，造成“勾号已保存 vs 文案待保存”的视觉语义自相矛盾。
  - `DocumentSaveStatus.tsx:10`：外层 `<span>` 设置了 `role="status" aria-live="polite"`，每次用户输入字符触发 `draft` → `pending` → `saved` 高频切换时，屏幕阅读器会不断播报打断用户打字。
- **更优替代方案**：迁入 `src/components/resume/` 并与 `AutoSaveControls.tsx` 内聚；在 `hasPendingChanges` 为真时渲染脉冲圆点而非 `<Check>`，且仅在 `status.kind === "error"` 时提升无障碍播报优先级。

### `apps/web/src/components/FirstRunGuide.tsx`
- **基础画像**：`78 lines` | 首次进入工作区时的分步聚光灯漫游与全屏电影感欢迎引导控制器 | **状态**：`ACTIVE`（由 `lib/first-run-guide-loader.ts:2,25` 动态加载，2 个测试引用）。
- **目录与职责放置审视**：应与 `SpotlightGuide.tsx`、`first-run-guide.css` 及 `lib/first-run-guide.ts` 一起收敛至 `src/os-shell/onboarding/`，不应散落在根级 `components/` 与 `lib/` 两处。
- **逐行缺陷、安全、多租户与性能审计**：
  - `FirstRunGuide.tsx:26,42,52-57`：**未按用户/租户隔离引导完成状态**。直接读写全局 `window.localStorage`（`FIRST_RUN_GUIDE_KEY`），同一台设备上切换第二个本地/Casdoor 账号登录时，因前一个账号已写入 `completed`，新用户将永远看不到首次引导。
  - `FirstRunGuide.tsx:67,73`：品牌与收尾文案（如 `"bm."` 纸张模拟图与 `"开始写我的故事 / Start my story"`）仍以单页简历编辑器为唯一叙事中心，未适配 Desktop Agent OS 多应用桌面定位。
  - `FirstRunGuide.tsx:62,70`：静态硬编码 `id="guide-title"` 与 `id="guide-description"`，未使用 `useId()`。
- **更优替代方案**：归入 `src/os-shell/onboarding/`；将引导已读状态迁入跟当前 `principal.id` 绑定的 `privateStorage` 命名空间，并将引导步骤解耦为“OS 桌面壳层核心导览 + 各微应用可选上下文提示”。

### `apps/web/src/components/GlobalWorkspaceOverlays.tsx`
- **基础画像**：`579 lines` | 全局悬浮层与业务弹窗大杂烩挂载器（集中渲染 `AgentCompanion`、`AiConfigModal`、`NetworkSettingsModal`、`ResumeImportModal`、`JdMatchDrawer`、`JdMatchModal`、`BackgroundJobWatchCenter`、`ResumeTranslateModal`、`ResumeOptimizationModal`、`AtsDiagnosticTool` 等 10+ 个跨领域浮层） | **状态**：`PARTIAL_DEAD`（`GlobalWorkspaceOverlays` [`157`] 与 `JdSelectionState` [`50`] 被 `App.tsx` 引用；但导出接口 `GlobalWorkspaceOverlaysProps` [`63`] 在全仓**零外部导入**，且该 579 行核心编排文件**零直接单元测试**）。
- **目录与职责放置审视**：**典型架构反模式（God Modal Funnel）**。本应属于 Resume Studio 的导入/翻译/润色/JD 匹配弹窗、属于求职监控的 `BackgroundJobWatchCenter`、属于公开诊断工具的 `AtsDiagnosticTool` 与属于系统层的网络/AI 配置弹窗被硬生生塞进同一个根组件，通过 `63-155` 行整整 **92 个 Props** 从 `App.tsx` 一路透传下来。
- **逐行缺陷、安全、多租户与性能审计**：
  - `GlobalWorkspaceOverlays.tsx:336-399`：**两套 `<JdMatchModal>` 分支能力不一致 Bug**。第 `336-370` 行（顶栏触发态）向 `<JdMatchModal>` 传入了 `onSaveOpportunity`，而紧接着第 `372-399` 行（文本划词 `jdSelection` 触发态）复制粘贴了几乎相同的 `<JdMatchModal>` JSX 却**漏传了 `onSaveOpportunity`**，导致用户从划词入口打开 JD 匹配弹窗时“保存到机会库”功能静默消失！
  - `GlobalWorkspaceOverlays.tsx:441` vs `480`：**多租户/文档作用域键 (`workspaceKey`) 前后分裂**。第 `441` 行给 `<ResumeTranslateModal>` 传入视图级 `workspaceKey={activeResume.id}`，而第 `480` 行给 `<ResumeOptimizationModal>` 却传入文档级 `workspaceKey={doc.documentId ?? activeResume.id}`，同一份多视图简历在翻译与优化两个弹窗中落入不同恢复/任务账本作用域。
  - `GlobalWorkspaceOverlays.tsx:547-563`：**内嵌 ATS 诊断模态框缺失无障碍焦点陷阱与 `Escape` 关闭**。用普通 `<div className="bm-ats-modal-backdrop"><div role="dialog" aria-modal="true" className="bm-ats-modal-dialog">` 手写弹窗（未使用原生 `<dialog>`），既无 `Escape` 键盘监听，也无 `inert` / Tab 焦点环限制，键盘焦点可直接穿透到底层桌面窗口。
  - `GlobalWorkspaceOverlays.tsx:287`：异步导入错误处理直接 `throw new Error("导入失败")` 硬编码中文异常消息。
- **更优替代方案**：彻底拆解并废弃 `GlobalWorkspaceOverlays.tsx`：将 Resume 相关 5 个弹窗下沉回 `ResumeAppHost` 内部就近挂载，将网络与模型配置收口至 `DesktopSettings` 系统设置窗口，将 `AtsDiagnosticTool` 升级为标准 Desktop OS 窗口或原生 `<dialog>`，消弭 92-prop 透传漏斗。

### `apps/web/src/components/IdentityGate.tsx`
- **基础画像**：`168 lines` | 应用根级身份鉴权门禁 (`IdentityGate`) 与应用内账号状态/登出菜单卡片 (`IdentityMenu`) | **状态**：`ACTIVE`（由 `main.tsx:5,251` 与 `WorkspaceMenu.tsx:4,46` 挂载，3 个测试引用）。
- **目录与职责放置审视**：核心 OS 会话门禁组件，应与 `CasdoorAccess`、`LoginShowcase`、`LoginGlobe`、`LoginPreferences`、`WorkspaceBoot` 一并迁入 `src/os-shell/auth/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `IdentityGate.tsx:48-51,96,105`：**同账号重登整页强刷摧毁未保存草稿（直接违背锁定界面承诺）**！当会话中途过期触发锁定回调时，第 `50` 行向用户展示 `"本页已锁定，草稿保留。重新登录后恢复"`，且第 `105` 行特意保留 `<div hidden inert>{children}</div>` 不卸载子树；然而过期处理并未清空 `user` state，当用户重新输入同一账号密码提交 `submit()` 时，第 `96` 行写的是 `if (user) { window.location.reload(); return; }`（**完全没判断 `result.principal.id !== user.id`**）！结果同一用户重登也会 100% 触发 `window.location.reload()`，把保留在内存中的所有编辑草稿、流式会话与未保存状态当场清零！
  - `IdentityGate.tsx:47,50,94,99`：**已有 `t` 函数却硬编码中文提示**。第 `20` 行已解构 `const { t } = useUiPreferences()`，但第 `47` 行、第 `50` 行、第 `94` 行、第 `99` 行的会话过期锁定说明与登录失败兜底提示全部直接写死纯中文字符串，英文界面下完全失语。
  - `IdentityGate.tsx:97,105-106` 结合 `WorkspaceBoot.tsx:13`：本地密码登录成功后强制设 `booting = true` 渲染全屏 `WorkspaceBoot` 阻塞动画长达 `1800ms`，平白拖慢进入桌面的交互响应。
- **更优替代方案**：迁入 `src/os-shell/auth/`；将第 `96` 行修正为仅当 `user && result.principal.id !== user.id`（即切换到了不同租户账号）时才执行 `window.location.reload()`，同一账号续期成功后直接调用 `setLocked(false); setUser(result.principal)` 无损恢复保活子树；补齐全部 `t(zh, en)` 双语文案并移除人为 `1800ms` 启动阻塞。

### `apps/web/src/components/IssuesPanel.tsx`
- **基础画像**：`297 lines` | 简历真实性、完整性与排版超页风险实时体检面板（支持顶栏紧凑浮层与内嵌面板双形态） | **状态**：`ACTIVE`（由 `components/resume/ResumeStudioHeader.tsx:27,245` 引用，由 `tests/editor-ui-locale.test.tsx` 测试）。
- **目录与职责放置审视**：100% 简历领域专属组件，唯一生产调用方位于 `src/components/resume/ResumeStudioHeader.tsx`，却散落在根级 `src/components/`，应迁入 `src/components/resume/IssuesPanel.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `IssuesPanel.tsx:58-60`：**视口底部边缘浮层向下溢出裁切缺陷**。紧凑模式计算浮层尺寸时固定向下展开并写死 `maxHeight = Math.max(220, window.innerHeight - rect.bottom - 16)`；当桌面窗口被用户拖到屏幕下半区（使得 `window.innerHeight - rect.bottom < 236`）时，`Math.max(220, ...)` 强行赋予至少 `220px` 高度且不向上翻转 (`flipUp`)，导致浮层底部直接冲出浏览器视口被截断。
  - `IssuesPanel.tsx:45-78`：打开浮层时在全局 `window` 注册 `resize` 与捕获阶段 `scroll` 同步调用 `getBoundingClientRect()` 更新内联坐标，缺少 `rAF` 合并节流。
- **更优替代方案**：迁入 `src/components/resume/`；复用统一带视口碰撞自动上下翻转能力（Floating UI / CSS Anchor Positioning 降级封装）的 Popover 定位 Hook。

### `apps/web/src/components/LearningOriginalPage.tsx`
- **基础画像**：`170 lines` | 基于 `pdfjs-dist` 的学习资料 PDF 单页 Canvas 渲染器与段落高亮框叠加组件（同时导出 `LearningOriginalPage` 与 `LearningPdfPreview`） | **状态**：`ACTIVE`（由 `LearningPathWorkspace.tsx:19,1091` 与 `LearningTranslationPanel.tsx:18,795` 引用，测试中以模块桩形式引用）。
- **目录与职责放置审视**：与 `LearningPathWorkspace.tsx`、`LearningTranslationPanel.tsx`、`learning-path-workspace.css` 同属学习/PDF 研读垂直应用，应整体迁入 `src/apps/learning/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LearningOriginalPage.tsx:70-156` 结合 `LearningPathWorkspace.tsx:1092`：**同页切换段落触发整份 8MiB PDF 反复销毁重下载与全量重解析**！`LearningPathWorkspace.tsx:1092` 传入 `key={`${material.id}:${page.number}:${block?.id ?? "page"}`}`，且 `LearningPdfPreview` 的 `useEffect` (`70-156`) 把高亮框坐标 `box` 放进同一个加载 PDF 的 Effect 依赖中——导致用户在同一页 PDF 上点击不同段落核对原文时，都会销毁整个 `pdfjs` `loadingTask`、重新通过 `client.file(material.id)` 拉取整份二进制 PDF 并重新光栅化整页 Canvas！
  - `LearningOriginalPage.tsx:94-102`：**高分屏（Retina 2x/3x）PDF 字迹模糊**。直接将 `canvas.width = viewport.width; canvas.height = viewport.height` 设为 1x 逻辑像素而未乘以 `window.devicePixelRatio`（也未传入 `transform` 缩放矩阵给 `page.render`），在 macOS Retina 屏幕上小号英文/公式边缘明显发虚。
  - `LearningOriginalPage.tsx:1-170`：**100% 硬编码中文**（如 `"加载原文页…"`、`"原文页暂时无法渲染"`、`"原文第 X 页"` 等），完全未接入 `useUiPreferences`。
- **更优替代方案**：迁入 `src/apps/learning/`；将“按 `material.id` 缓存 `PDFDocumentProxy` 实例”→“按 `(doc, pageNumber, dpr)` 光栅化底图 Canvas”→“纯 CSS/SVG 绝对定位叠加 `box` 高亮层”三层彻底解耦，实现同页段落零重绘秒切与 Retina 超清渲染，并补齐双语 `t()`。

### `apps/web/src/components/LearningPathWorkspace.tsx`
- **基础画像**：`1713 lines` | PDF 教材导入、原文段落引用核验、AI 学习计划生成、费曼复述录音转写、练习作答批改与双语译稿联动的一体化学习工坊巨石组件 | **状态**：`ACTIVE`（由 `GrowthWorkspace.tsx:7,110` 挂载，1 个回归测试引用）。
- **目录与职责放置审视**：**严重巨石化与错放**。1,713 行完整业务工作区平铺在根级 `src/components/`，内部同时塞入 Zod 恢复 Schema、身份订阅胶水、全息卡片鼠标光效、文件上传校验、后台轮询、语音朗读与 4 阶段主视图，应独立为 `src/apps/learning/` 模块树。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/apps/learning/learningRecoverySchema.ts`（抽离原 `25-140` 的 `Draft` / `Operation` / `Recovery` Zod 契约、身份租约外部存储桥接与错误语义映射表，目标 `~130` 行）；
  2. `src/apps/learning/useLearningSessionController.ts`（抽离原 `246-629` 的资料列表加载、按需条件轮询、文件导入、恢复重放 `dispatch` 与导出逻辑，修复无休止轮询与漏传 `signal` 问题，目标 `~310` 行）；
  3. `src/apps/learning/MaterialReaderDrawer.tsx`（抽离原 `980-1215` 的教材目录、页码切换、段落引文定位与 `<LearningOriginalPage>` 联动抽屉，目标 `~240` 行）；
  4. `src/apps/learning/PracticeAttemptComposer.tsx`（抽离原 `1216-1595` 的学习计划卡片、费曼口述/文字作答编辑器、AI 评估反馈对照与语音播报控件，目标 `~340` 行）；
  5. `src/apps/learning/LearningPathWorkspace.tsx`（保留里程碑头部、阶段导航壳层与 `<LearningTranslationPanel>` 编排，目标 `~260` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LearningPathWorkspace.tsx:379-408`：**永久后台 `3000ms` 轮询风暴（无视教材解析完成态与 `KeepAliveSlot` 隐藏态）**！只要 `material?.id` 非空，该 `useEffect` 就启动 `window.setInterval(..., 3000)` 无限调用 `client.material(material.id)`，**既未判断教材是否早已处于 `ready`/`failed` 终态，也未感知父级 `KeepAliveSlot` 是否隐藏**！更糟的是，结合 `App.tsx:1732,1791` 双挂载 `<GrowthJourneyWorkspace>` 的缺陷，用户访问后后台将并存两个每 3 秒发一次请求的永恒定时器。
  - `LearningPathWorkspace.tsx:426,511`：**硬编码底层私有存储键破坏封装与多租户演进**。绕过 `useWorkspaceRecovery("learning-path:v1", ...)` 的公开 API，直接手写 `privateStorage().getItem("betterme.recovery.v1:learning-path:v1")` 判断持久化是否成功，一旦底层 `useWorkspaceRecovery` 升级键前缀或工作区隔离维度，此处校验将立即静默失效并误报恢复失败。
  - `LearningPathWorkspace.tsx:738,1653`：**异步请求漏传租户身份 `scope.lease.signal`**。大部分动作通过 `scope.lease.signal` 绑定了身份租约中止信号，但第 `738` 行与第 `1653` 行的刷新/操作调用漏传了 `signal`，切换账号瞬间仍在飞行中的请求无法被底层 HTTP 层立即取消。
  - `LearningPathWorkspace.tsx:101-131` 及 `630-1710` 多处：**严重的半国际化断层**。`errors` 映射表 (`113-126`) 与正文内超过 **60 处**按钮、表单占位符、状态说明硬编码纯中文（未使用 `t()`），在英文界面下呈现大面积中英混杂。
- **更优替代方案**：拆入 `src/apps/learning/`；仅当 `material.status === "processing"` 且当前工作区 `active === true` 时开启带超时的指数退避轮询；在 `useWorkspaceRecovery` 返回值中暴露标准 `persisted: boolean` 状态以删除硬编码存储键读取；补齐 100% 双语词条。

### `apps/web/src/components/LearningTranslationPanel.tsx`
- **基础画像**：`912 lines` | PDF 教材本地引擎 / 云端大模型双通道排版级译稿生成、逐项质量核验清单与单语/双语 PDF 预览下载面板 | **状态**：`ACTIVE`（由 `LearningPathWorkspace.tsx:20,921` 挂载，**零直接单元测试**）。
- **目录与职责放置审视**：912 行高复杂度子系统直接平铺在根级 `src/components/`，应迁入 `src/apps/learning/translation/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/apps/learning/translation/translationRecoverySchema.ts`（抽离原 `21-145` 的 `Pending` / `ReviewDraft` / `Recovery` Zod 模型、状态/阶段/问题字典与 Blob 下载辅助函数，补齐双语映射，目标 `~140` 行）；
  2. `src/apps/learning/translation/useTranslationJobsController.ts`（抽离原 `156-448` 的后端探测、任务轮询、恢复日志重放 `reconcile`、创建与采纳/驳回状态机，目标 `~260` 行）；
  3. `src/apps/learning/translation/TranslationQualityChecklist.tsx`（抽离原 `675-895` 的术语/公式/版式核对表、单双语 PDF 产物预览 `<LearningPdfPreview>` 与采纳签署区，目标 `~230` 行）；
  4. `src/apps/learning/translation/LearningTranslationPanel.tsx`（保留折叠外框、本地/云端通道表单与任务队列概览，目标 `~240` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LearningTranslationPanel.tsx:1-912`：**全文件 912 行 100% 硬编码中文（零国际化）**。整份文件完全没有导入 `useUiPreferences`，所有标题、按钮、错误字典 (`74-135`)、表单标签与合规声明全部写死中文，英文模式下整块面板原样输出中文。
  - `LearningTranslationPanel.tsx:171`：**硬编码锁死官方 DeepSeek 单一云厂商**。`savedKey` 提取逻辑写死 `cloudConfig?.provider === "openai-compatible" && isOfficialDeepSeek(cloudConfig) ? cloudConfig.apiKey.trim() : ""`，且模型默认锁死 `"deepseek-chat"` (`168`)——即便用户已在系统多账号中心授权了 Antigravity / Claude / ChatGPT / Gemini 或其他兼容端点，此处一律无法复用，强迫用户单独手填 DeepSeek API Key。
  - `LearningTranslationPanel.tsx:251-262`：**折叠态后台持续 `2500ms` 轮询**。整个面板包裹在 `<details className="learning-translation">` (`459`) 内，默认处于收起状态，但初始化第 `199` 行即拉取后端状态，且只要历史任务或恢复槽处于 `shouldPollTranslations` (`251`)，即便 `<details>` 未展开或工作区被隐藏，仍每 `2500ms` 发起轮询请求。
  - `LearningTranslationPanel.tsx:562-605`：**云端调用上限输入框清空时产生 `0` / `NaN` 文案异常**。`cloudLimit` 数字输入框变更时若用户退格清空准备重输，`Number("")` 变为 `0`（或非法字符产生 `NaN`），导致第 `605` 行确认提示实时渲染出 `"最多 0 次"` 甚至阻塞合法编辑体验。
- **更优替代方案**：迁入 `src/apps/learning/translation/`；接入统一多账号模型网关替代官方 DeepSeek 硬编码锁死；监听 `<details onToggle>` 实现展开后按需水合与轮询；用字符串草稿态 + 失焦钳制 `[1, 500]` 处理 `cloudLimit` 输入，并全面补齐中英双语支持。

### `apps/web/src/components/LegacyTaskScopeAssociation.tsx`
- **基础画像**：`43 lines` | 旧版本未绑定根作用域的历史 Agent 任务账本手动预览与只读关联折叠小部件 | **状态**：`ACTIVE`（由 `AgentTaskLedger.tsx:6,46` 引用，无独立单测）。
- **目录与职责放置审视**：仅服务于 `AgentTaskLedger`，应迁入 `src/components/agent-workspace/ledger/`，不应占用根级 `src/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LegacyTaskScopeAssociation.tsx:1-43`：**单行超长压缩代码反模式**。为压缩物理行数将多个 `useState`、完整 `useEffect` 清理逻辑与复杂嵌套 JSX 全部挤在单行 350~520 字符内（无空格紧缩语法），严重损害代码审计、断点调试与 Git 行级 diff 可读性。
  - `LegacyTaskScopeAssociation.tsx:10,12-15`：`[lease] = useState(captureIdentityLease)` 在组件首次挂载时捕获一次快照，当 `invalid` 置为 `true` (`13`) 后没有重捕新租约的自愈路径，只能提示用户手动重开工作区 (`31`)。
- **更优替代方案**：迁入 `src/components/agent-workspace/` 并用标准 Prettier 格式化展开；外层以当前 `principal?.id` 作为 React `key` 自动重建新账号租约上下文。

### `apps/web/src/components/LoginGlobe.tsx`
- **基础画像**：`684 lines` | 登录页左侧展示区交互式全球求职枢纽地球仪（底层基于 `cobe` WebGL 球体着色器 + 上层全尺寸 2D Canvas 跨洋航线弧线、脉冲光晕与防碰撞城市浮标叠加渲染） | **状态**：`PARTIAL_DEAD`（`LoginGlobe` [`149`] 被 `LoginShowcase.tsx:2,212` 挂载；`computeGlobeCalloutRect` [`125`] 仅被本文件内部与 `tests/remediation-ui-polish.test.tsx:51` 引用 [`TEST_ONLY` 外部导出]；导出接口 `GlobeClipBounds` [`117`] 在全仓**零外部导入**）。
- **目录与职责放置审视**：与登录展示页强绑定却放在根级 `src/components/`，应迁入 `src/os-shell/auth/showcase/LoginGlobe/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/os-shell/auth/showcase/globeHubsCatalog.ts`（抽离原 `15-68` 的全球城市经纬度枢纽表 `GLOBAL_HUBS`、跨洋连接拓扑与配色常量，目标 `~90` 行）；
  2. `src/os-shell/auth/showcase/globeProjectionMath.ts`（抽离原 `69-148` 的球面坐标转三维向量 `latLngToVec3`、透视正交投影 `project3D`、二次贝塞尔航线采样 `evalArcPoint` 与浮标视口防裁切算法 `computeGlobeCalloutRect`，目标 `~110` 行）；
  3. `src/os-shell/auth/showcase/renderGlobeOverlay2D.ts`（抽离原 `305-520` 的 2D Canvas 航线彗星尾迹、枢纽呼吸光环与预缓存标签位图绘制管线，目标 `~190` 行）；
  4. `src/os-shell/auth/showcase/LoginGlobe.tsx`（保留 `cobe` WebGL 实例生命周期、DPR/ResizeObserver 同步、可见性/减动效启停与静态 SVG 降级兜底，目标 `~210` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LoginGlobe.tsx:6-12`：**挂载即创建抛弃型 WebGL 上下文读取硬件指纹且未主动释放**。`shouldUseAnimatedGlobe` 每次执行都新建离屏 `<canvas>` 获取 `webgl2`/`webgl` 上下文并调用高敏扩展 `WEBGL_debug_renderer_info` (`UNMASKED_RENDERER_WEBGL`) 正则匹配 `swiftshader|llvmpipe|software`：一方面触发浏览器隐私指纹告警，另一方面探测完未调用 `gl.getExtension("WEBGL_lose_context")?.loseContext()`，白白占用 Chromium 每页有限（通常 16 个）的活动 WebGL 上下文槽位；同理第 `621` 行卸载执行 `globe.destroy()` 时也未强制释放底层 WebGL 上下文。
  - `LoginGlobe.tsx:3,240`：**忽略应用内“减弱动态效果”偏好**。仅检查系统级 `window.matchMedia("(prefers-reduced-motion: reduce)")`，未读取项目自身的 `document.documentElement.dataset.reduceMotion` / `data-perf-lite="true"` 设置。
  - `LoginGlobe.tsx:253`：**跨显示器拖拽窗口时 `devicePixelRatio` 失步**。`const dpr = Math.min(window.devicePixelRatio || 1, 2)` 仅在 Effect 初始化时读取一次常量，当桌面窗口在 1x 外接屏与 2x MacBook 内屏间移动触发 `ResizeObserver` 时，仍沿用旧 `dpr` 导致球体与标注错位或模糊。
  - `LoginGlobe.tsx:311-496`：**60fps 主线程 2D Canvas 绘制热路径高分配开销**。在 `cobe` 的每帧 `onRender` 回调中，同步遍历全部航线（每条细分 20 段独立 `beginPath` + `stroke` + `save/restore`，累计 ~240 次状态栈压弹）并每帧新建 ~15 个 `ctx.createRadialGradient(...)` 对象，第 `457` 行还对固定不变的城市名每帧重复调用高开销的 `ctx.measureText(hub.label)`！
  - `LoginGlobe.tsx:481,510`：在已登录进入工作区但锁定层尚未完全销毁过渡期，若 `paused` 切换时序存在微缝隙，双全尺寸高清画布仍驻留显存。
- **更优替代方案**：迁入 `src/os-shell/auth/showcase/`；在初始化时一次性预算所有城市标签的 `measureText` 宽度（或预渲染为离屏 `OffscreenCanvas` 图集），合并同色段航线 `Path2D` 批处理以消除每帧 240 次 `save/restore` 与 `createRadialGradient` 垃圾回收压力；探测及卸载时显式调用 `WEBGL_lose_context`，并同步响应 `data-reduce-motion` / `data-perf-lite`。

### `apps/web/src/components/LoginPreferences.tsx`
- **基础画像**：`14 lines` | 登录页右上角中英文语言下拉与明暗主题切换胶囊条 | **状态**：`ACTIVE`（仅被 `IdentityGate.tsx:5,108` 1 处引用，无独立单测）。
- **目录与职责放置审视**：14 行微组件独立占一个根级文件，且第 `3` 行反向导入 `890` 行的重型样式表 `./login-global.css`（其中前 639 行全是地球仪与玻璃展示窗样式！），应合并迁入 `src/os-shell/auth/` 并拆分各自专属样式。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LoginPreferences.tsx:3`：**样式导入粒度错位**。一个 14 行的语言/主题切换条负责引入整个 890 行的 `./login-global.css`，若未来单独复用 `LoginShowcase` 或按需拆包，样式依赖链极易断裂或冗余打包。
  - `LoginPreferences.tsx:10`：`<label>` 内同时放置了 `<span className="sr-only">{t("界面语言", "Language")}</span>` 与 `<select aria-label={t("界面语言", "Language")}>`，部分屏幕阅读器会重复朗读两次“界面语言”。
- **更优替代方案**：迁入 `src/os-shell/auth/`，将 `login-global.css:640-725` 的 `.login-preferences*` 样式抽回认证顶栏小样式片段，去掉冗余 `sr-only` 文本或 `aria-label` 二选一。

### `apps/web/src/components/LoginShowcase.tsx`
- **基础画像**：`396 lines` | 登录页左侧交互式产品特性轮播舞台（含 `<LoginGlobe>` 背景地球仪与 4 幕拟真桌面微缩玻璃窗口卡片） | **状态**：`ACTIVE`（由 `IdentityGate.tsx:4,110` 挂载，无直接单测）。
- **目录与职责放置审视**：属于认证门禁展示层，应迁入 `src/os-shell/auth/showcase/LoginShowcase.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `LoginShowcase.tsx:256-358`：**违反 HTML5 交互内容嵌套与无障碍规范**。将整张复杂的微缩产品演示窗口（内含 `<h3>` 标题、多段列表、滚动数字指标与模拟操作条）整体包裹在一个巨大的 `<button type="button" className="ss-window-card">` 内！屏幕阅读器会将整张卡片内上百字的碎片化演示文本拼成一条冗长混乱的按钮可访问名称，且内部不允许再放置任何真实可聚焦子控件。
  - `LoginShowcase.tsx:143-176`：**后台标签页持续定时器节拍与忽略应用减动效开关**。4 拍场景自动轮播链式 `window.setTimeout` 未监听 `document.visibilitychange` 暂停，也未读取应用内 `data-reduce-motion="true"` / `data-perf-lite="true"` 状态。
- **更优替代方案**：迁入 `src/os-shell/auth/showcase/`；将外层 `<button>` 改为语义化 `<section aria-roledescription="slide">` 并在底部提供独立、轻量的场景切换 `role="tablist"` 控制条；在 `document.hidden` 或减动效模式下冻结自动节拍定时器。

### `apps/web/src/components/MicroAppPermissionModal.tsx`
- **基础画像**：`340 lines` | Autopilot 微应用沙箱运行前能力授权审批模态框（展示文件读写、网络、剪贴板、终端等细粒度权限开关与风险分级） | **状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:33,2236` 引用，2 个沙箱测试覆盖）。
- **目录与职责放置审视**：作为 Desktop Agent OS 微应用权限沙箱的核心安全门禁，概念价值极高，但目前仅挂在 `AutopilotStudioWorkspace` 下且放在根级 `src/components/`，应上移至 `src/os-shell/security/MicroAppPermissionModal.tsx` 作为全系统微应用统一权限网关。
- **逐行缺陷、安全、多租户与性能审计**：
  - `MicroAppPermissionModal.tsx:74-80`：**安全审批弹窗缺失原生 Top Layer、焦点陷阱与 `Escape` 拒绝快捷键，且层级仅 `z-50`**！未使用原生 `<dialog showModal()>`，而是手写 `<div className="fixed inset-0 z-50 ..."><div role="dialog" aria-modal="true">`：其一，`z-50`（即 `z-index: 50`）远低于桌面壳层浮层/HUD（普遍 `100~9999`），极易被悬浮面板遮挡；其二，按 `Escape` 键无法触发 `onDeny` 关闭；其三，未做 Tab 焦点囚禁，键盘焦点可溜出权限审批框直接操作后方未授权页面。
  - `MicroAppPermissionModal.tsx:62-64,205`：**硬编码中文泄漏**。第 `62-64` 行权限作用域回退与第 `205` 行风险/授权说明直接包含硬编码中文，在 `locale === "en"` 下破坏英文界面一致性。
- **更优替代方案**：迁入 `src/os-shell/security/`；改用原生 `<dialog ref={...}>` + `showModal()` 获得浏览器级 Top Layer 置顶、背景 `inert` 隔离与原生 `cancel`（`Escape` -> `onDeny`）安全语义，并修复全部双语词条。

### `apps/web/src/components/NativeToolConnections.tsx`
- **基础画像**：`104 lines` | 旧版单槽位本地 CLI 工具（Claude Code / Codex / Gemini CLI / OpenCode）检测与连接操作卡片列表 | **状态**：`ACTIVE`（仅被 `AgentReaderTools.tsx:8,104` 1 处生产文件引用，3 个测试引用）。
- **目录与职责放置审视**：**新旧双轨冗余组件**。在 `composer/ModelPickerPopover.tsx` 与 `desktop/DesktopSettings.tsx` 均已升级为支持多账号隔离槽位（`profileId`）的 Native CLI 管理面板后，`NativeToolConnections.tsx` 仍停留在无 `profileId` 参数的旧版单槽位接口，且散落在根级 `src/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `NativeToolConnections.tsx:16-103`：**多账号槽位感知缺失导致状态覆写风险**。调用检测/登录/切换操作时不传递 `profileId`，总是隐式操作默认槽位；当用户在 `ModelPickerPopover` 中创建并切换到第 2 个 Claude Code / Codex 隔离账号槽位时，`AgentReaderTools` 内嵌入的 `NativeToolConnections` 显示的却是默认槽位状态，点击操作还会导致激活槽位意外回跳。
  - `NativeToolConnections.tsx:24-58`：异步连接与刷新请求未绑定组件卸载 `AbortController` 与 `captureIdentityLease` 信号。
- **更优替代方案**：废除旧版单槽位 `NativeToolConnections.tsx`，将 `AgentReaderTools` 中的工具授权入口统一替换为唤起多账号感知的 `ModelPickerPopover` 或跳转 `openSystemSettings("models")`。

### `apps/web/src/components/NetworkSettingsModal.tsx`
- **基础画像**：`277 lines` | 系统网络与代理路由策略（直连 / 全局代理 / 国内外分流代理）配置、本地环境自动探测与目标站点连通性测试 `<dialog>` 模态框 | **状态**：`ACTIVE`（由 `App.tsx:91,110,1865` 与 `GlobalWorkspaceOverlays.tsx:28,41,267` 引用，**零组件级单元测试**）。
- **目录与职责放置审视**：属于 Desktop Agent OS 宿主网络基础设施配置面板，应与 `DesktopSettings` 合并迁入 `src/os-shell/settings/network/`，而非挂在 `GlobalWorkspaceOverlays` 与根级 `src/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `NetworkSettingsModal.tsx:48-58,77`：**强烈国内招聘源中心化硬编码（开源国际化阻碍）**。连通性测试默认目标写死 `"51job"` (`77`)，`TARGETS` 列表绑定国内招聘与特定平台枚举，且配置结构区分“国际代理 vs 国内直连/国内代理”，未抽象为通用地理区域或自定义域名分流规则（PAC/CIDR）。
  - `NetworkSettingsModal.tsx:66-69,151-220`：维护 4 个独立 `AbortController` ref（`loadRef`、`detectionRef`、`testRef`、`saveRef`），但未绑定 `captureIdentityLease` 租户切换信号；且代理 URL 输入框允许填写任意内网主机端口并交由后端代发探测请求，在多租户自托管部署下需严格依赖后端 SSRF 私网地址拦截。
- **更优替代方案**：迁入 `src/os-shell/settings/network/` 并内嵌为系统设置标准页签；将探测目标改为可配置健康探针列表（默认指向当前启用的 Provider/Adapter 端点），补充组件级单测。

### `apps/web/src/components/ProductMark.tsx`
- **基础画像**：`7 lines` | 跨登录页、启动屏与桌面顶栏复用的品牌图标 `<img>` 纯展示包装组件 | **状态**：`ACTIVE`（全仓 6 个生产文件引用）。
- **目录与职责放置审视**：全局最小品牌原子组件，应放入 `src/design-system/ProductMark.tsx`，消除根级 `src/components/` 零碎微文件。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ProductMark.tsx:5-6`：硬编码引用位图路径 `${base}brand/betterme-icon.png` 且设 `decoding="async"`；在首屏 `WorkspaceBoot` 或顶栏 16~24px 小尺寸下使用 PNG 位图而非内联矢量 SVG，在极端缩放或未命中缓存首帧易出现短暂空白占位，也不便于开源下游一键白标替换主题色。
- **更优替代方案**：迁入 `src/design-system/`，提供矢量 SVG Symbol（支持 `currentColor` 或品牌渐变变量）并通过统一白标配置注入品牌名称与图标。

### `apps/web/src/components/ProjectContributionReview.tsx`
- **基础画像**：`64 lines` | 项目经历个人真实贡献边界与证据分级核对子列表组件 | **状态**：`ACTIVE`（由 `ProjectUnderstandingPanel.tsx:13,515` 引用，1 个测试引用）。
- **目录与职责放置审视**：100% 依附于 `ProjectUnderstandingPanel`（简历写作副驾子件），却平铺在根级 `src/components/`，应迁入 `src/components/resume/copilot/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ProjectContributionReview.tsx:1-64`：**双语父容器内的 100% 硬编码中文孤岛**！其宿主 `ProjectUnderstandingPanel.tsx` 已全面接入 `useUiPreferences` 的 `t(zh, en)`，但子组件 `ProjectContributionReview.tsx` 完全没有导入 `useUiPreferences`，所有角色分类、核对提示与警告徽标全部写死纯中文，导致切换到英文界面时面板中部突兀插出一整块中文卡片。
- **更优替代方案**：迁入 `src/components/resume/copilot/` 并补齐 `useUiPreferences()` 双语词条覆盖。

### `apps/web/src/components/ProjectUnderstandingPanel.tsx`
- **基础画像**：`563 lines` | 简历项目背景深度理解、远程代码仓/文档只读授权接入、AI 追问澄清与个人贡献边界确认面板 | **状态**：`PARTIAL_DEAD`（`ProjectUnderstandingPanel` [`117`] 被 `ResumeWritingCopilot.tsx:22-23,710` 挂载；但具名导出 `understandingScope` [`47`] 在生产代码中仅本文件 `182` 行自调，外部仅测试文件导入 [`TEST_ONLY`]；具名导出 `extractUnderstandingUserSupplement` [`57`] 外部同样仅 `tests/project-understanding-panel.test.tsx:28` 导入 [`TEST_ONLY`]，因为 `ResumeWritingCopilot.tsx:26` **直接复制粘贴了一份同名私有函数副本**而未导入本导出！）。
- **目录与职责放置审视**：简历写作副驾子模块，应与 `ResumeWritingCopilot.tsx`、`ProjectContributionReview.tsx`、`project-understanding-panel.css` 一并迁入 `src/components/resume/copilot/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ProjectUnderstandingPanel.tsx:57` vs `ResumeWritingCopilot.tsx:26`：**核心领域纯函数跨文件复制粘贴漂移**。`extractUnderstandingUserSupplement` 已在本文件 `export`，但唯一消费方 `ResumeWritingCopilot.tsx:26` 却手抄了一份本地副本，后续任一端修改补充材料拼接规则都会引发静默不一致。
  - `ProjectUnderstandingPanel.tsx:458,554`：**同一面板内新旧两套运行时选择器并列冲突**。第 `458` 行与第 `554` 行既渲染原始 `<select>` 运行时下拉框，旁边又挂载新一代 `<ChatGptComposerMenu>`，破坏了全应用统一的 `ModelPickerPopover` 模型路由体验。
  - `ProjectUnderstandingPanel.tsx:180-212`：`useEffect` 内嵌链式 `.then(...)` 异步读取作用域会话，错误分支吞没底层存储损坏细节。
- **更优替代方案**：迁入 `src/components/resume/copilot/`；将 `understandingScope` 与 `extractUnderstandingUserSupplement` 提取至 `src/lib/understanding-session.ts` 供 `ResumeWritingCopilot` 单一源导入；移除遗留 `<select>` 运行时选择器，统一收敛至 `ModelPickerPopover`。

### `apps/web/src/components/PublicLanding.tsx`
- **基础画像**：`502 lines` | 零登录公开产品营销落地页（Hero 视觉、真实性宣言、功能 Bento 矩阵、多平台桌面安装包下载卡片与页脚） | **状态**：`PARTIAL_DEAD`（`PublicLanding` [`40`] 被 `main.tsx:44,99` 懒加载挂载；导出接口 `PublicLandingProps` [`28`] 在全仓**零外部导入**，且全文件**零直接单元测试**）。
- **目录与职责放置审视**：公开官网营销页与应用内工作区组件毫无共享逻辑，不应混在根级 `src/components/`，应迁入独立 `src/public-site/PublicLanding.tsx`（或拆分为独立静态站点包 `apps/site`）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `PublicLanding.tsx:28-31,40`：**声明了交互 Prop `onOpenStandaloneAts` 却在组件签名处直接丢弃忽略**！第 `30` 行 `PublicLandingProps` 明确声明了 `onOpenStandaloneAts?: () => void`，`main.tsx:99` 也可能期望从落地页直达独立零登录 ATS 诊断页，但第 `40` 行函数解构写为 `export function PublicLanding({ onEnterStudio }: PublicLandingProps)`，完全丢弃了 `onOpenStandaloneAts`，落地页内没有任何按钮调用该回调！
  - `PublicLanding.tsx:50-75`：包含针对卡片聚光灯的 `PointerEvent` `requestAnimationFrame` 手写 DOM 样式写入逻辑，与 `ResourceLibrary.tsx:8-42`、`LearningPathWorkspace.tsx:141-207` 形成**三处高度雷同的复制粘贴实现**（均各自维护 `WeakMap<HTMLElement, number>` 与 `--spot-x` / `--spot-y`）。
  - `PublicLanding.tsx:340-415`：平台下载链接与架构说明静态写死在组件内，未从统一发行清单读取版本号与校验和。
- **更优替代方案**：迁入 `src/public-site/`；修复并接线 `onOpenStandaloneAts` 入口按钮；将三处重复的 `WeakMap + rAF` 卡片聚光灯逻辑收敛为 `src/design-system/hooks/useSpotlightPointer.ts` 单一共享工具。

### `apps/web/src/components/RecoveryArchives.tsx`
- **基础画像**：`70 lines` | 历史未绑定会话只读恢复归档门禁 (`RecoverySpaceGate`) 与设置菜单内归档入口折叠列表 (`RecoveryArchives`) | **状态**：`ACTIVE`（由 `main.tsx:6,252` 与 `WorkspaceMenu.tsx:5,46-47` 引用，1 个回归测试覆盖）。
- **目录与职责放置审视**：属于身份与数据恢复安全层，应迁入 `src/os-shell/auth/RecoveryArchives.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `RecoveryArchives.tsx:8-12`：**路由参数读取缺少 `popstate` 响应式订阅**。`RecoverySpaceGate` 在渲染期间直接同步读取 `new URLSearchParams(window.location.search).get("recovery")`，未监听浏览器前进/后退 `popstate` 事件；若通过 History API 变更 URL 而不触发父组件重渲染，门禁视图不会切换。
  - `RecoveryArchives.tsx:57-61`：**重试展开时残留陈旧错误状态**。`<details onToggle>` 打开拉取归档列表时，第 `58` 行发起请求前**未先执行 `setError("")`**，若首次加载因瞬时网络抖动失败，后续重新展开即使拉取成功，旧的 `error` 提示仍残留在界面上与正常列表同时显示！
- **更优替代方案**：迁入 `src/os-shell/auth/`；通过 `useSyncExternalStore` 订阅 History / `popstate` 状态，并在每次读取归档前清空 `setError("")` 且绑定 `AbortController`。

### `apps/web/src/components/RemoteSourceGrantControl.tsx`
- **基础画像**：`433 lines` | 外部资料源（GitHub 仓库 / 本地目录 / 在线文档链接）细粒度只读授权、连接状态巡检与一键撤权控制面板 | **状态**：`ACTIVE`（由 `CareerTaskPanel.tsx:22,608` 与 `ProjectUnderstandingPanel.tsx:19,433` 引用，**零直接单元测试**）。
- **目录与职责放置审视**：作为通用 Desktop Agent OS 的“外部数据源只读授权控制器”，抽象方向契合 Agent OS 愿景，应提炼至 `src/os-shell/security/RemoteSourceGrantControl.tsx` 并剥离简历专属话术。
- **逐行缺陷、安全、多租户与性能审计**：
  - `RemoteSourceGrantControl.tsx:63-200`：**异步授权/撤权与列表刷新完全缺失 `captureIdentityLease` 租户隔离守卫与卸载 `AbortSignal`**！与同仓 `TaskOutputArtifacts.tsx` / `LegacyTaskScopeAssociation.tsx` 严格校验 `lease.assert()` 相反，本组件所有异步请求均未传入 `AbortSignal` 也未校验会话租约，在慢网下切换账号后飞行中的旧账号授权列表响应仍会写入状态。
  - `RemoteSourceGrantControl.tsx:206-218`：**违反 WAI-ARIA `tablist` 结构规范**。在 `<div role="tablist">` 容器内部，除了渲染 `role="tab"` 的切换按钮外，第 `215` 行还直接塞入了一个无 `role="tab"` 的普通操作 `<button>`（刷新/收起动作），破坏了屏幕阅读器对标签页集合计数与左右方向键焦点的语义解析。
- **更优替代方案**：迁入 `src/os-shell/security/`；全面补齐 `captureIdentityLease()` + `AbortController` 请求生命周期管理；将非 Tab 动作按钮移出 `role="tablist"` 至并列工具栏槽位，并补充授权/撤权状态机单测。

### `apps/web/src/components/ResizableWorkspace.tsx`
- **基础画像**：`151 lines` | 双栏可拖拽分隔条工作区容器（支持键盘微调、双击复位与宽度比例持久化） | **状态**：`ACTIVE`（由 `app-shell/ResumeStudioPane.tsx:8,825` 引用，3 个测试覆盖）。
- **目录与职责放置审视**：通用双栏布局容器原语，应移入 `src/design-system/layout/ResizableWorkspace.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ResizableWorkspace.tsx:19,34`：**未按租户隔离的裸 `window.localStorage` 读写**。直接以固定键名调用 `window.localStorage.getItem(storageKey)` / `setItem`，未走按 `ownerId` 隔离的 `privateStorage`，多用户共用浏览器时互相覆盖分栏比例。
  - `ResizableWorkspace.tsx:90-110`：**拖拽热路径同步强制回流（Forced Synchronous Layout）+ 全子树 React 重渲染**！在高频 `pointermove` 回调中，每一帧都同步调用 ` container.getBoundingClientRect()` 与 `window.getComputedStyle(container)` 读取尺寸/内边距，并立即调用 `setRatio(...)` 触发左右两个重型面板（含 `FactEditor` 与 `ResumePreview` 数千节点）在拖拽途中每帧同步 React 重调和！
- **更优替代方案**：迁入 `src/design-system/layout/`；在 `pointerdown` 时一次性缓存容器 `rect` 与 `padding` 几何快照，`pointermove` 期间仅通过 `containerRef.current.style.setProperty("--split-ratio", ...)` 驱动纯 CSS Grid/Flex 布局，直至 `pointerup` 再提交一次 `setRatio` 并落盘 `privateStorage`。

### `apps/web/src/components/ResourceLibrary.tsx`
- **基础画像**：`129 lines` | 求职开源工具、面经仓库与简历模板导航卡片库工作区 | **状态**：`ACTIVE`（由 `KnowledgeHubWorkspace.tsx:29,188` 挂载，2 个测试引用）。
- **目录与职责放置审视**：仅作为 `KnowledgeHubWorkspace` 下的静态求职目录子页，且第 `5-6` 行跨模块导入 `./opportunities.css` 与 `./knowledge-hub.css`，应迁入 `src/apps/knowledge-hub/ResourceLibrary.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ResourceLibrary.tsx:53-71`：**每次敲击搜索框都在渲染函数体内重建全部 16 条双语资源数组对象**，且所有链接写死在前端 TSX 源码内（包含 `"2027 秋招信息"` `60`、2017 年失效爬虫仓库特殊 `url.includes("Hopetree")` 硬编码分支 `120`），无法作为通用 Agent OS 插件化知识源扩展。
  - `ResourceLibrary.tsx:8-42`：第 3 处重复手写的 `WeakMap + rAF` `--spot-x/--spot-y` 聚光灯事件处理器（与 `PublicLanding.tsx`、`LearningPathWorkspace.tsx` 重复）。
  - `ResourceLibrary.tsx:123`：渲染循环内每次直接执行 `new URL(resource.url).hostname`，若未来资源列表改为外部配置驱动且混入相对路径或格式瑕疵 URL，将导致整页渲染抛错白屏。
- **更优替代方案**：迁入 `src/apps/knowledge-hub/`；将静态目录外置为通过 Zod 校验的 JSON 数据清单（预解析 `hostname` 并用 `warningNotice?: boolean` 字段替代 `url.includes("Hopetree")` 特判），复用统一的 `useSpotlightPointer`。

### `apps/web/src/components/SpotlightGuide.tsx`
- **基础画像**：`126 lines` | SVG 镂空遮罩聚光灯定位引擎 (`SpotlightGuide`) 与引导动效偏好 Hook (`useGuideEffects`) | **状态**：`ACTIVE`（由 `FirstRunGuide.tsx:6` 与 `AgentWorkflowGuide.tsx:4` 引用，**零直接单元测试**）。
- **目录与职责放置审视**：应与 `FirstRunGuide.tsx`、`first-run-guide.css` 一同归入 `src/os-shell/onboarding/SpotlightGuide.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `SpotlightGuide.tsx:81-82`：**全文档子树 `MutationObserver` 性能炸弹**！引导打开期间向 `document.body` 挂载 `new MutationObserver(measure)` 并开启 `{ subtree: true, childList: true }` 且无 `rAF` 节流合并——此时后台流式输出、倒计时或列表刷新引起的任何 DOM 节点增删都会同步触发 `querySelector` 与 `getBoundingClientRect()` 全量重测与重绘。
  - `SpotlightGuide.tsx:6-16`：**忽略应用级减动效与性能精简模式**。`useGuideEffects` 仅监听系统 `prefers-reduced-motion: reduce` 与私有 `localStorage` 键，未检查应用全局 `data-reduce-motion="true"` 或 `data-perf-lite="true"`。
- **更优替代方案**：迁入 `src/os-shell/onboarding/`；移除 `document.body` 全局 `subtree` `MutationObserver`，改为仅对当前命中的目标锚点元素挂载 `ResizeObserver` + `rAF` 节流的窗口 `resize/scroll` 监听，并接入全局 `useReducedMotion` 语义。

### `apps/web/src/components/StarPrompterHudOverlay.tsx`
- **基础画像**：`353 lines` | 模拟面试与实战口述场景下的可拖拽悬浮 STAR 法则提词器 HUD（支持语音实时状态联动、透明度调节与要点折叠） | **状态**：`ACTIVE`（由 `components/desktop/DesktopShell.tsx:98,2213` 挂载，2 个测试覆盖）。
- **目录与职责放置审视**：唯一生产宿主是 `components/desktop/DesktopShell.tsx`，却散落在根级 `src/components/`；从通用 Agent OS 视角看，它本质上是“面试辅助微应用”注册的悬浮伴侣窗口（Widget），不应硬编码焊死在桌面内核 `DesktopShell` 根部，应迁入 `src/apps/interview-coach/StarPrompterHudOverlay.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `StarPrompterHudOverlay.tsx:107-116`：**拖拽期间每帧触发整棵 HUD React 重渲染**。`pointermove` 事件回调中直接调用 `setOffset({ x, y })`（与 `PerfMonitorOverlay` 同类通病），120Hz 触控板拖动时每 8ms 全量重调和 353 行组件树。
  - `StarPrompterHudOverlay.tsx:138`：**无障碍角色误用与 `Escape` 缺失**。一个非模态、伴随用户边看其他窗口边口述的常驻悬浮小部件被标为 `role="dialog"`（无 `aria-modal`，也未处理 `Escape` 关闭键），易干扰辅助技术的对话框栈导航。
- **更优替代方案**：迁入面试/成长微应用目录并通过通用 Desktop HUD Slot API 按需挂载；拖拽期直接操作 `hudRef.current.style.transform = translate3d(...)`，`pointerup` 时再持久化偏移量；语义角色改为 `<aside aria-label={...}>`。

### `apps/web/src/components/TaskOutputArtifacts.tsx`
- **基础画像**：`50 lines` | 经过字节长度与 SHA-256 完整性核验的 Agent 任务原始模型输出按需读取、复制与下载归档阅读器 | **状态**：`ACTIVE`（由 `AgentTaskLedger.tsx`、`MockInterviewPanel.tsx`、`OneOffAgentTask.tsx` 3 处生产组件及 2 个测试引用）。
- **目录与职责放置审视**：通用 Agent 任务产物审计原语，实现了严谨的 `captureIdentityLease` 租户切换自动清屏与 `URL.revokeObjectURL` 清理，设计质量较高，但应归入 `src/os-shell/task-ledger/TaskOutputArtifacts.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `TaskOutputArtifacts.tsx:9-33`：同样采用极端单行高密度压缩写法（第 `14` 行单行近 400 字符），降低可维护性。
  - `TaskOutputArtifacts.tsx:28-31`：`download()` 创建 Blob URL 触发 `link.click()` 后使用硬编码 `setTimeout(() => URL.revokeObjectURL(url), 1000)`，未保存 timer ID（虽在卸载 `17` 行做了兜底遍历释放，但大体积文本在低速磁盘保存对话框未弹出前 1 秒释放偶发下载中断）。
- **更优替代方案**：迁入 `src/os-shell/task-ledger/`，恢复标准多行代码排版，将 Blob URL 延迟释放延长至 `10_000ms` 或统一交由 `urls.current` 集合在下次下载/卸载时回收。

### `apps/web/src/components/WorkspaceBoot.tsx`
- **基础画像**：`27 lines` | 本地账号登录成功后播放的带跳过按钮的全屏品牌进度条过渡屏 | **状态**：`ACTIVE`（仅被 `IdentityGate.tsx:2,106` 引用，1 个测试覆盖）。
- **目录与职责放置审视**：应随 `IdentityGate.tsx` 迁入 `src/os-shell/auth/`（或直接移除）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `WorkspaceBoot.tsx:10-16`：**纯人为 `1800ms` 阻塞延迟反模式（Fake Loading Theater）**！`useEffect` 挂载一个与真实资源加载完全无关的硬编码 `window.setTimeout(onFinish, reduced ? 0 : 1800)`，强迫每次本地登录用户多看 1.8 秒假进度条动画（`workspace-boot-fill 1.4s`）才能操作底层其实已经挂载就绪的桌面！
  - `WorkspaceBoot.tsx:10`：仅检测系统 `prefers-reduced-motion: reduce`，未检测应用自身的 `data-reduce-motion="true"` 或 `data-perf-lite="true"`。
  - `WorkspaceBoot.tsx:18`：非交互式过渡动画屏声明了 `role="dialog" aria-modal="true"`，却未将初始焦点移入“直接进入工作空间”按钮，也未监听 `Escape` 键跳过。
- **更优替代方案**：删除 `1800ms` 人为假等待定时器——若底层工作区 Chunk 尚未就绪则展示真实 `Suspense` 骨架态，若已就绪则立即以 `<200ms` 淡入呈现桌面。

### `apps/web/src/components/WorkspaceMenu.tsx`
- **基础画像**：`50 lines` | 窗口顶栏右上角用户头像缩写下拉菜单（聚合界面语言/明暗/配色偏好、新手引导、AI 配置、系统设置、账号登出与恢复归档） | **状态**：`ACTIVE`（由 `App.tsx:47,200,221,233` 引用，1 个测试覆盖）。
- **目录与职责放置审视**：属于壳层顶栏控件，应迁入 `src/os-shell/chrome/WorkspaceMenu.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `WorkspaceMenu.tsx:17,46-47`：**主体状态非响应式读取隐患**。第 `17` 行直接调用普通函数 `const hasPrincipal = Boolean(currentPrincipal())` 而非响应式订阅 Hook；若身份状态在菜单未重渲染期间更新，第 `47` 行 `{!hasPrincipal && <RecoveryArchives />}` 与 `<IdentityMenu beforeSignOut={<RecoveryArchives />} />` 可能短暂失步或产生重复归档入口风险。
  - `WorkspaceMenu.tsx:43`：仍暴露旧版单 Key `"AI 配置 / AI settings"` (`onAiConfig` -> `AiConfigModal`) 入口，紧挨着第 `44` 行的 `"系统设置 / System settings"`（内含新版多账号模型中心），令用户困惑该去何处配模型。
- **更优替代方案**：迁入 `src/os-shell/chrome/`；将 `"AI 配置"` 按钮直接路由至 `openSystemSettings("models")` 统一模型中心，并用响应式身份 Hook 驱动 `hasPrincipal`。

### `apps/web/src/components/WorkspacePreferences.tsx`
- **基础画像**：`175 lines` | 界面语言（中/英）、工作台多套配色主题（带色板预览 Combobox 或原生 `<select>`）与明暗模式分段控制器 | **状态**：`ACTIVE`（由 `App.tsx:46,1404` 与 `WorkspaceMenu.tsx:3,39` 引用，2 个测试覆盖）。
- **目录与职责放置审视**：壳层偏好设置控件，应迁入 `src/os-shell/chrome/WorkspacePreferences.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `WorkspacePreferences.tsx:78-155`：**自定义 `role="combobox"` 焦点管理违背 ARIA Combobox 规范**。触发器 `<button role="combobox">` 展开下拉列表后，第 `26-34` 行直接调用 `.focus()` 将真实 DOM 焦点移入子节点 `<button role="option">`（这是 `menu` / `listbox` 按钮模式而非 `combobox` 模式，且 `role="option"` 内用 `<button>` 在部分读屏器中语义冲突），同时触发器缺少 `aria-activedescendant`。
  - `WorkspacePreferences.tsx:59,87,158,169`：多处 `title` 提示文案硬编码耦合 `"简历语言单独设置"` / `"简历纸张和导出配色保持不变"`，在非简历微应用上下文展示时暴露单一领域假设。
- **更优替代方案**：迁入 `src/os-shell/chrome/`；触发按钮改用标准 `aria-haspopup="listbox"` 弹出按钮模式（去掉触发器上误标的 `role="combobox"`），并将说明文案中性化为“仅作用于系统壳层，不影响文档导出样式”。

### `apps/web/src/components/WorkspaceRecoveryNotice.tsx`
- **基础画像**：`35 lines` | 跨工作区复用的本地恢复状态与手动重试/清除提示条 | **状态**：`ACTIVE`（全仓 8 个生产组件与 1 个测试引用）。
- **目录与职责放置审视**：通用恢复提示原语，应移入 `src/os-shell/primitives/WorkspaceRecoveryNotice.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `WorkspaceRecoveryNotice.tsx:4-10,16`：**极其脆弱的“整句中文精确字典查表翻译”反模式**！由于上游恢复层直接硬编码产出了中文状态句子，`WorkspaceRecoveryNotice` 在第 `4-10` 行建了一张以完整中文长句（含标点符号！）为 Key、英文翻译为 Value 的静态对象表，第 `16` 行通过 `englishMessages[notice]` 强行反查英文——上游只要改一个逗号、加一个空格或带入任何动态变量，英文界面立刻静默回退泄漏原始中文长句！
- **更优替代方案**：迁入 `src/os-shell/primitives/`；上游恢复 Hook 统一返回结构化枚举码 `RecoveryNoticeCode`（如 `"restored_unverified" | "write_failed"`），在展示层用类型完备的 `Record<RecoveryNoticeCode, [zh: string, en: string]>` 渲染。

### `apps/web/src/components/WorkspaceTaskSummary.tsx`
- **基础画像**：`12 lines` | 四栏 `<dl>` 任务目标/材料/当前状态/下一步摘要条 | **状态**：`UNUSED`（`TEST_ONLY`：全仓生产代码引用数为 **0**，仅被 `tests/ui-audit-regressions.test.tsx:189` 与 `tests/ui-lab/ui-audit.tsx:10` 引用；连带 `workspace-ui.css:22-27` 的 `.workspace-task-summary` 样式在生产环境也一并闲置）。
- **目录与职责放置审视**：已无生产宿主的孤立遗留死组件，滞留在根级 `src/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `WorkspaceTaskSummary.tsx:1-12`：生产零调用死代码，同时保留其配套 CSS (`workspace-ui.css:22-27`) 与回归单测，徒增维护噪音与首屏全局 CSS 字节数。
- **更优替代方案**：确认不再接入新版 `AgentWorkspace` 顶栏后，连同 `workspace-ui.css:22-27` 及对应死组件测试一并清理归档。

### `apps/web/src/components/ai-model-select.css`
- **基础画像**：`789 lines` | `AiModelSelect.tsx` 专属下拉触发器、搜索框、分组列表、模型能力徽标及父级弹窗窄屏适配样式表 | **状态**：`ACTIVE`（由 `AiModelSelect.tsx:14` 导入）。
- **目录与职责放置审视**：放在根级 `src/components/`，且在子控件样式文件第 `680-716` 行越权覆写父组件 `dialog.ai-config-modal` 的几何尺寸，破坏样式所有权边界。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/os-shell/settings/model-hub/ai-model-trigger.css`（抽离原 `1-240` 的触发器按钮、状态呼吸圆点与能力胶囊样式，目标 `~220` 行）；
  2. `src/os-shell/settings/model-hub/ai-model-popover.css`（抽离原 `241-678` 的 Top-Layer 浮层容器、进出场关键帧、搜索过滤头、选项行与底栏图例，目标 `~410` 行）；
  3. 将原 `679-789` 中越权修改父级 `dialog.ai-config-modal` 的移动端规则 (`680-716`) 迁回 `AiConfigModal` 自身样式模块，保留本组件窄屏与 `prefers-reduced-motion` 规则（目标 `~70` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ai-model-select.css:680-716`：**子组件 CSS 反向劫持父级 `<dialog>` 布局并堆砌 5 处 `!important`**。在 `@media (max-width: 600px)` 内直接对 `dialog.ai-config-modal` 刷入 `width / max-width / max-height / padding / border-radius !important`，导致父弹窗的窄屏表现隐式依赖子下拉组件是否被打包加载。
  - `ai-model-select.css:15,719,772,781,788`：累计 **10 处 `!important`**，其中第 `15` 行 `min-height: 0 !important` 用于对抗全局表单控件最小高度污染，暴露出缺少 `@layer` 重置边界。
  - 与 `composer/model-picker-popover.css` 存在大量重复的浮层玻璃质感、搜索栏与标签徽章视觉代码。
- **更优替代方案**：短期按上述三段拆分并剥离父级 `dialog.ai-config-modal` 越界规则；中长期随 `AiConfigModal` 并入统一多账号模型中心后整表退役，复用单一模型列表样式原语。

### `apps/web/src/components/autosave-controls.css`
- **基础画像**：`290 lines` | `AutoSaveControls.tsx` 保存状态按钮与自动保存弹出卡片样式表 | **状态**：`ACTIVE`（由 `AutoSaveControls.tsx:6` 导入）。
- **目录与职责放置审视**：应随 `AutoSaveControls.tsx` 迁入 `src/components/resume/autosave-controls.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `autosave-controls.css:2-45,210-235` vs `workspace-chrome.css:134-139`：**跨文件同名选择器重复定义与级联顺序竞态**！两个独立组件分别导入的 CSS 文件均在顶层定义了 `.save-status-trigger` 与 `.autosave-compact-actions`（且属性集不完全一致：一处设 `height: 28px` 胶囊半透明玻璃态，另一处设常规边框内边距），最终渲染表现完全取决于 Vite 打包块与异步挂载插入 `<head>` 的先后顺序！
  - `autosave-controls.css` 内含 **2 处 `!important`**，混合使用 `--ui-*` 新令牌与 `--color-*` 旧令牌。
- **更优替代方案**：迁入 `src/components/resume/`，删除 `workspace-chrome.css:133-139` 中越界代管的 `.autosave-*` / `.save-status-trigger` 规则，确立唯一样式归属源。

### `apps/web/src/components/background-job-watch.css`
- **基础画像**：`1039 lines` | `BackgroundJobWatch.tsx` 专属样式表（含盯梢规则切换条、四宫格指标 Bento、条件配置表单、命中公司/职位折叠卡片与右下角 Toast 通知） | **状态**：`ACTIVE`（由 `BackgroundJobWatch.tsx:23` 导入）。
- **目录与职责放置审视**：1,039 行垂直业务样式堆在根级 `src/components/`，应随 `BackgroundJobWatch.tsx` 迁入 `src/components/atlas/job-watch/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/atlas/job-watch/job-watch-dashboard.css`（抽离原 `1-389` 的来源顶栏、多规则切换器、状态脉冲 Bento 卡片、四宫格指标与条件摘要条，目标 `~370` 行）；
  2. `src/components/atlas/job-watch/job-watch-form.css`（抽离原 `390-641` 的巡检条件配置表单、偏好开关、频率选择、操作栏与统一折叠说明卡，目标 `~250` 行）；
  3. `src/components/atlas/job-watch/job-watch-results-toast.css`（抽离原 `642-1039` 的分段筛选器、公司/职位命中卡片、铃铛与浮动 Toast 通知及响应式/减动效规则，目标 `~390` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `background-job-watch.css:234-242`：`.job-watch-phase-dot[data-phase="searching"]` 执行无限脉冲动画，雖在 `prefers-reduced-motion: reduce` (`952`) 下关闭，但未同步接入应用级 `:root[data-reduce-motion="true"]` 与 `:root[data-perf-lite="true"]` 暂停守卫。
  - `background-job-watch.css:943,970`：包含 **7 处 `!important`**（如第 `943` 行 `color: var(--ui-accent) !important` 与第 `970` 行移动端输入框 `font-size: 16px !important` 防 iOS 缩放），且 Bento 卡片阴影、分段控制器 (`655-693`) 与设计系统 `SegmentedControl` / `Card` 原语高度重复。
- **更优替代方案**：拆入 `atlas/job-watch/` 子目录，复用 `design-system` 的 `SegmentedControl` 与 Bento 卡片基础类（预计可净减 ~280 行重复样式），并补齐 `[data-perf-lite="true"]` 动效静默规则。

### `apps/web/src/components/confirmation.css`
- **基础画像**：`31 lines` | 全局二次确认框 `<dialog class="confirmation-dialog">` 基础排版与按钮配色样式 | **状态**：`ACTIVE`（由 `main.tsx:15` 全局同步导入）。
- **目录与职责放置审视**：应随 `ConfirmationDialog.tsx` 下沉至 `src/design-system/confirmation.css`，并与 `workspace-refinements.css:37-43` 中散落的 `.confirmation-dialog` 补丁合并。
- **逐行缺陷、安全、多租户与性能审计**：
  - `confirmation.css:1-31` vs `workspace-refinements.css:37-43`：**同一 77 行小组件的样式被分裂在两个全局 CSS 文件中，且写死旧版鼠尾草绿暖米色静态色板**！`confirmation.css:1-10` 仍硬编码早期原型的米白背景 `#fbfaf5` 与深绿主色 `#285545`（未接入 `--ui-surface` / `--ui-action` 语义令牌，也缺少完整暗黑模式适配），随后又靠 `workspace-refinements.css:37-43` 跨文件追加圆角、入场动画与毛玻璃遮罩。
- **更优替代方案**：合并 `confirmation.css` 与 `workspace-refinements.css:37-43` 至 `src/design-system/confirmation.css`，100% 改用 `--ui-surface-raised`、`--ui-border`、`--ui-action`、`--ui-danger` 令牌自动适配亮/暗及多套工作台主题。

### `apps/web/src/components/domestic-delivery.css`
- **基础画像**：`529 lines` | 国内招聘平台（BOSS 直聘 / 猎聘 / 前程无忧 / 智联 / 拉勾等）投递辅助动作卡片、二维码/外跳状态与回执记录样式表 | **状态**：`ACTIVE`（由 `DomesticDeliveryPanel.tsx:6` 导入）。
- **目录与职责放置审视**：仅服务于 `DomesticDeliveryPanel`（求职投递垂直模块），应迁入 `src/apps/opportunities/domestic-delivery.css`，不应留在根级 `src/components/`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `domestic-delivery.css:313,315,461,505-528`：累计 **9 处 `!important`**，其中第 `313,315` 行在布局容器上强刷 `display: flex !important; gap: 9px !important` 以对抗上游工作区容器的通配选择器污染。
  - `domestic-delivery.css:1-529`：命名与视觉结构绑定国内特定招聘渠道概念，在通用 Agent OS 架构下应作为可选区域性插件包样式按需加载，而非核心仓常驻组件样式。
- **更优替代方案**：迁入 `src/apps/opportunities/`（长远归入 `plugins/career-cn/` 扩展包），引入 `@layer apps` 消除第 `313-315` 行的布局 `!important`。

### `apps/web/src/components/first-run-guide.css`
- **基础画像**：`153 lines` | `FirstRunGuide.tsx` 与 `SpotlightGuide.tsx` 的聚光灯镂空遮罩、全屏电影感纸张轨道场景、极光背景与 18 颗闪烁星粒样式表 | **状态**：`ACTIVE`（由 `FirstRunGuide.tsx`、`SpotlightGuide.tsx`、`AgentGuideCoach.tsx`、`lib/first-run-guide-loader.ts` 等 5 处生产文件导入，2 个测试覆盖）。
- **目录与职责放置审视**：应随 `FirstRunGuide.tsx` / `SpotlightGuide.tsx` 迁入 `src/os-shell/onboarding/first-run-guide.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `first-run-guide.css:17-24,73-76,86,91-94`：**密集并发无限动画税**。开启 `has-effects` 时同时运行 3 个 `65vw×65vw` 巨型径向渐变极光层 (`guide-aurora`)、双环 3D 轨道 (`guide-orbit-one/two`)、纸张悬浮扫描 (`guide-float` / `guide-scan`)、3 个浮动标签 (`guide-tag`) 以及 **18 个独立 `.guide-spark` 节点**的无限 `guide-sparkle` 动画（合计近 30 个并发动画图层），且未监听全局 `:root[data-perf-lite="true"]` 自动降级。
  - `first-run-guide.css:53,110,112,117-121,153`：累计 **9 处 `!important`**，其中第 `117-121` 行在窄屏下用 5 个连续 `!important` 暴力覆盖 `SpotlightGuide.tsx` 通过 JS 写入的内联 `left/top/width` 定位属性，反映出 JS 定位引擎未原生感知移动端底部抽屉布局模式。
- **更优替代方案**：迁入 `src/os-shell/onboarding/`；在 `SpotlightGuide.tsx` 侧检测 `<700px` 窄屏时不输出内联像素坐标以删除第 `117-121` 行 `!important`；增加 `:root[data-perf-lite="true"]` 禁用极光与星粒动画规则。

### `apps/web/src/components/identity.css`
- **基础画像**：`1211 lines` | 登录门禁页双栏布局（左侧午夜极光展示舞台 + 右侧本地密码与 Casdoor OAuth 登录面板）及应用内 `IdentityMenu` 气泡样式表 | **状态**：`ACTIVE`（由 `IdentityGate.tsx:9` 导入）。
- **目录与职责放置审视**：1,211 行认证域巨型样式表混放在根级 `src/components/`，且内部混杂了左侧营销舞台、右侧登录表单与应用内顶栏下拉账号卡三套独立视图样式。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/os-shell/auth/identity-screen-layout.css`（抽离原 `1-415` 的 `.identity-screen` 双栏壳层、Electron 红绿灯拖拽安全区与左侧极光舞台容器样式，移除重复 `@import` 与过时选择器，目标 `~360` 行）；
  2. `src/os-shell/auth/identity-form-social.css`（抽离原 `416-880` 的本地账号表单、主登录胶囊按钮与社交登录 OAuth 网格样式，目标 `~430` 行）；
  3. `src/os-shell/auth/identity-menu-popover.css`（抽离原 `881-1211` 的应用内 `.identity-menu` 账号浮层卡片、响应式断点与减动效规则，目标 `~310` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `identity.css:2`：**组件级 CSS 内重复 `@import "../design-system/tokens.css"`**！`main.tsx:24` 已经全局导入了 `tokens.css`，此处再次 `@import` 会导致打包产物或开发态样式表重复注入整套 `:root` 令牌声明，扰乱级联覆盖顺序。
  - `identity.css:4-9`：**全局根元素 `html:has(.identity-screen)` 污染与 `!important` 锁死**。当会话过期弹出锁屏层（此时工作区仍在后台 `hidden` 保活）时，`html/body` 被强行刷入 `overflow: hidden !important; height: 100dvh !important`。
  - `identity.css:111-114` vs `login-global.css:3-6`：**跨文件过时选择器与层级博弈**。第 `111` 行写 `.login-showcase > *:not(.login-art) { position: relative; z-index: 2; }`（`.login-art` 是早已废弃的旧类名），迫使 `login-global.css:3-5` 不得不用更高特异性的 `.identity-screen .login-showcase > .login-globe-stage { position: absolute; z-index: 1; }` 抢回绝对定位层级。
  - `identity.css:476-490`：**OAuth 配置加载期间把本地账号登录框强行隐藏 `900ms` 的反直觉闪烁 Hack**！利用 `:has(.login-loading)` 配合 `login-providers-fallback 900ms step-end` 把 `<details>` 本地账号入口设为 `visibility: hidden` 长达 900ms，慢网下用户前 0.9 秒面对空白区无法直接点开本地密码登录，900ms 到期瞬间界面又突然跳出。
- **更优替代方案**：按上述三模块拆入 `src/os-shell/auth/`；删除第 `2` 行重复 `@import`；将第 `111` 行 `:not(.login-art)` 更新为 `:not(.login-globe-stage)`；用固定高度骨架占位替代第 `476-490` 行隐藏本地登录入口的 `900ms` `visibility: hidden` Hack。

### `apps/web/src/components/job-search-conversation.css`
- **基础画像**：`1461 lines` | `JobSearchConversation.tsx`（对话式自然语言寻岗 `<dialog>`）完整视觉体系样式表 | **状态**：`ACTIVE`（由 `JobSearchConversation.tsx:26` 导入）。
- **目录与职责放置审视**：1,461 行垂直求职功能样式表平铺在根级 `src/components/`，应随 `JobSearchConversation.tsx` 迁入 `src/apps/opportunities/job-search/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/apps/opportunities/job-search/js-dialog-shell.css`（抽离原 `1-501` 的 `<dialog>` 令牌映射、顶栏方向切换器、表单控件与按钮系统，清除四重类名堆叠，目标 `~420` 行）；
  2. `src/apps/opportunities/job-search/js-chat-composer.css`（抽离原 `502-790` 的引导画布、消息气泡流、底部胶囊输入框与状态告警横幅，目标 `~280` 行）；
  3. `src/apps/opportunities/job-search/js-intent-results.css`（抽离原 `791-1461` 的求职意向 Bento 摘要卡、结构化意向编辑器、官网候选职位卡片及窄屏/减动效规则，目标 `~580` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `job-search-conversation.css:5,49`：**荒谬的特异性军备竞赛选择器**！为压过 `atlas` 与 `resume` 的全局 `<dialog>` 样式，写出了 `html[data-workspace-theme][data-theme] dialog.atlas-settings.atlas-settings-dialog.resume-job-dialog.job-search-dialog`（单条规则串联 4 个跨业务域类名 + 双属性选择器，特异性高达 `(0, 6, 2)`），耦合了 `atlas`、`resume` 与 `job-search` 三个本不该纠缠的样式命名空间！
  - `job-search-conversation.css:137-146`：**在 CSS 伪元素中硬编码中文业务文案（严重国际化 Bug）**！第 `138` 行 `.job-search-dialog > header h2::after { content: "自然语言定标 · 官网原文核验"; }` 直接将中文副标题写死在样式表 `content` 属性中——其一，屏幕阅读器对此伪元素播报行为不一致；其二，当用户将语言切换为英文 (`locale === "en"`) 时，英文标题右侧依然顽固挂着一串中文胶囊徽标！
- **更优替代方案**：拆入 `src/apps/opportunities/job-search/`；立即将 `h2::after` 的 `content` 移回 `JobSearchConversation.tsx` 的真实 JSX `<span className="js-header-badge">{t("自然语言定标 · 官网原文核验", "NL calibration · Official source verified")}</span>`；剥离 `<dialog>` 上借壳混挂的 `.atlas-settings-dialog.resume-job-dialog` 类名，用独立 `.js-dialog` 命名空间配合 `@layer apps` 收敛特异性至 `(0, 1, 0)`。

### `apps/web/src/components/learning-path-workspace.css`
- **基础画像**：`1474 lines` | `GrowthWorkspace.tsx` 与 `LearningPathWorkspace.tsx` 共享的全息里程碑头部、聚光灯 Bento 卡片、PDF 原文对照、练习作答与译稿核验样式表 | **状态**：`ACTIVE`（由 `GrowthWorkspace.tsx:9` 与 `LearningPathWorkspace.tsx:23` 导入，2 个测试引用）。
- **目录与职责放置审视**：1,474 行巨型样式表同时跨管 `GrowthWorkspace`（`.growth-workspace` / `.training-kit`）与 `LearningPathWorkspace`（`.learning-workspace` / `.learning-translation`）两套大模块，应拆分迁入 `src/apps/learning/` 与 `src/apps/growth/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/apps/growth/growth-bento-primitives.css`（抽离原 `1-495` 的亮暗主题令牌、全息里程碑横幅、噪点微网格纹理与聚光灯卡片原语，或上移并入 `design-system/primitives.css`，目标 `~360` 行）；
  2. `src/apps/learning/learning-workspace-core.css`（抽离原 `496-985` 的学习路径按钮表单、PDF 章节阅读器、原文引文高亮与练习评估区样式，目标 `~450` 行）；
  3. `src/apps/learning/translation/learning-translation.css`（抽离原 `986-1474` 的 `.learning-translation*` 译稿面板、核验清单及容器查询 `@container` / 窄屏规则，目标 `~460` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `learning-path-workspace.css:579-597`：**严重 UI 可用性反模式——用 8 个 `!important` 把 `:disabled` 禁用按钮强刷成 100% 不透明深色正常态，并跨文件污染 `.training-kit`**！第 `583-587` 行对 `.learning-workspace button:disabled` 乃至外部组件 `html .growth-workspace .training-kit button:disabled` 强行设置 `opacity: 1 !important; color: #1E293B !important; border: 1px solid var(--ui-border-strong, #94A3B8) !important`（暗色模式 `596` 行甚至刷成高对比亮白 `#E2E8F0 !important`），导致禁用态次要按钮与可点击正常按钮在视觉上几乎无法区分，用户频繁点击无响应才会发现鼠标变成 `not-allowed`！
  - `learning-path-workspace.css:291-340`：再次重复定义了一套与 `design-system/primitives.css` 及 `public-showcase.css` 高度重合的 Spotlight 径向遮罩卡片样式，全文件累计多达 **15 处 `!important`**。
- **更优替代方案**：按成长壳层、学习路径、译稿面板三块拆分；立即移除第 `579-597` 行反直觉的 `:disabled { opacity: 1 !important; color: #1E293B !important }` 覆盖，改用语义化柔和次级对比色区分禁用态；统一复用 `design-system/primitives.css` 的 `.bm-spotlight-card`。

### `apps/web/src/components/login-global.css`
- **基础画像**：`890 lines` | 登录地球仪舞台 (`LoginGlobe`)、iOS 26 折射玻璃微缩演示窗 (`LoginShowcase`)、右上角语言主题胶囊 (`LoginPreferences`) 及浅色冰晶登录极性覆盖样式表 | **状态**：`PARTIAL_DEAD`（由 `LoginPreferences.tsx:3` 导入；但第 `30-34` 行的 `.login-globe-orbit--front` 与第 `129-138` 行的 `.login-globe-caption` 在全仓 TSX/HTML 中**零匹配节点**，属残留死样式）。
- **目录与职责放置审视**：由仅 14 行的 `LoginPreferences.tsx` 跨责导入整份 890 行展示舞台与浅色覆盖样式，职责归属混乱，应拆入 `src/os-shell/auth/`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/os-shell/auth/showcase/login-globe-showcase.css`（抽离原 `1-639` 的 `.login-globe-*` 地球仪层与 `.ss-*` 4 幕微缩演示窗口样式，清理 `.login-globe-orbit--front` 与 `.login-globe-caption` 死规则，由 `LoginShowcase.tsx` 直接导入，目标 `~580` 行）；
  2. `src/os-shell/auth/login-preferences-daylight.css`（抽离原 `640-890` 的 `.login-preferences*` 胶囊控件及 `html[data-theme="light"] .identity-screen` 浅色主题令牌重映射，合并入认证主样式，目标 `~240` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `login-global.css:30-34,129-138`：**未清理的死 CSS 规则**。`LoginGlobe.tsx` 重构后仅保留了 `.login-globe-orbit--back` 与 Canvas 标注，`.login-globe-orbit--front` 和 `.login-globe-caption` 已无任何 DOM 消费者。
  - `login-global.css:61-78`：云层漂移动画 `bm-globe-clouds-drift` 持续执行背景层变换，在 `888-889` 行 `@media (prefers-reduced-motion: reduce)` 中仅关停了 `.login-preferences * { transition: none !important }`，漏关了本文件自身的 `.ss-*` 演示窗过渡与云层关键帧（虽部分依赖 `identity.css:1183` 跨文件兜底，但单独加载时减动效契约不自洽）。
- **更优替代方案**：按组件真实所有权拆分为 `LoginShowcase` 样式与认证顶栏样式，清理死选择器并在本文件内闭环 `@media (prefers-reduced-motion: reduce)` 及 `[data-reduce-motion="true"]` 规则。

### `apps/web/src/components/network-settings.css`
- **基础画像**：`133 lines` | `NetworkSettingsModal.tsx` 网络与代理配置弹窗专属样式表 | **状态**：`ACTIVE`（由 `NetworkSettingsModal.tsx:17` 导入）。
- **目录与职责放置审视**：应随 `NetworkSettingsModal.tsx` 迁入 `src/os-shell/settings/network/network-settings.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `network-settings.css:1-73`：**完全脱离当前设计令牌体系的旧版硬编码鼠尾草绿亮色色板（暗色模式对比度崩坏风险）**！全文件硬编码了多达 25+ 个冷门静态绿/米黄十六进制色值（如 `#18312766`、`#7c8878`、`#edf1e7`、`#5c725d`、`#edf3e9`、`#38503c`、`#fbf5e7` 等），**零处引用 `--ui-*` 语义令牌，也完全没有 `html[data-theme="dark"]` 适配分支**！当用户在暗黑模式下打开网络设置弹窗时，弹窗文字与底色出现严重的亮暗主题割裂甚至局部深底深字可读性退化。
- **更优替代方案**：迁入 `src/os-shell/settings/network/`，彻底替换全部静态绿色系十六进制色值为 `--ui-surface`、`--ui-surface-soft`、`--ui-text`、`--ui-text-secondary`、`--ui-action`、`--ui-warning-soft`、`--ui-danger-soft` 设计令牌。

### `apps/web/src/components/project-understanding-panel.css`
- **基础画像**：`125 lines` | `ProjectUnderstandingPanel.tsx` 与 `ProjectContributionReview.tsx` 面板样式表 | **状态**：`ACTIVE`（由 `ProjectUnderstandingPanel.tsx:11` 导入）。
- **目录与职责放置审视**：应迁入 `src/components/resume/copilot/project-understanding-panel.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `project-understanding-panel.css:1-16` vs `20-125`：**同文件内新旧两代样式原位堆叠自相覆盖**！第 `1-16` 行保留了旧版单行压缩样式（如第 `2` 行 `.understanding-sticky { padding: 12px 16px; ... }`、第 `3` 行 `.understanding-panel h2 { font-size: ... }`），紧接着第 `20-125` 行第二轮改版不去清理第 `1-16` 行，而是直接用更高特异性的 `.understanding-panel .understanding-sticky { padding: 15px 16px; }` (`21`)、`.understanding-panel .understanding-heading h2 { font-size: 16px; }` (`25`) 原地二次覆盖，造成死声明与选择器膨胀。
  - `project-understanding-panel.css:4`：**脆弱的第三方子组件反向排除链**。因第 `3-4` 行对 `.understanding-panel button` 施加了宽泛后代选择器，不得不写出 `button:not(.siwc):not([class*="siwc-"]):not([class*="chatgpt-composer-"]):active:not(:disabled)` 逐一点名豁免内部嵌套的子组件，任何新嵌入的通用按钮组件（如 `ModelPickerPopover`）都会被外层通配规则误伤。
- **更优替代方案**：迁入 `src/components/resume/copilot/`，合并删除第 `1-16` 行被覆盖的旧版遗留规则，将宽泛 `.understanding-panel button` 改为显式类选择器 `.understanding-btn`。

### `apps/web/src/components/public-showcase.css`
- **基础画像**：`1096 lines` | 公开营销落地页 (`PublicLanding.tsx`) 与零鉴权 ATS 简历诊断工具 (`AtsDiagnosticTool.tsx`) 共享样式表 | **状态**：`ACTIVE`（由 `PublicLanding.tsx:23` 与 `AtsDiagnosticTool.tsx:7` 导入）。
- **目录与职责放置审视**：将“应用外营销官网落地页样式 (`1-718`)”与“应用内也会通过 `GlobalWorkspaceOverlays` 打开的 `AtsDiagnosticTool` 样式 (`719-997`)”绑死在同一份 1,096 行文件内——导致已登录用户在桌面工作区内打开 ATS 诊断弹窗时，被迫连带下载并向全局 `<head>` 注入 700 多行公开落地页样式与 `:root` 令牌重定义！
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/public-site/public-landing.css`（抽离原 `1-718` 的顶部毛玻璃导航、Hero、真实性对照卡、特性 Bento 网格与平台下载卡片样式，仅由 `PublicLanding.tsx` 懒加载导入，目标 `~660` 行 -> 可再拆 `public-hero.css` `~320` 行 + `public-sections.css` `~340` 行）；
  2. `src/apps/ats-diagnostic/ats-workbench.css`（抽离原 `719-1096` 的 `.bm-ats-*` 诊断工作台、评分条动画、应用内模态遮罩及窄屏/减动效规则，仅由 `AtsDiagnosticTool.tsx` 导入，目标 `~360` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `public-showcase.css:5-6`：**组件按需加载时重复 `@import` 全局 `tokens.css` 与 `primitives.css`**！当已登录用户在工作区内懒加载打开 `AtsDiagnosticTool` 时，这两行 `@import` 会在运行时将 `tokens.css` 和 `primitives.css` 在样式表末尾重新注入一遍，后加载的基础原语规则反而压过前序业务样式！
  - `public-showcase.css:9-61`：在 `@media screen` 下直接向全局 `:root` / `.bm-public-page` 注入大量 `--bm-*` 变量（以及 **11 处 `!important`**），缺少严格组件根作用域收敛。
- **更优替代方案**：立即移除第 `5-6` 行冗余 `@import`，并将 `PublicLanding` 官网样式与 `AtsDiagnosticTool` 工具样式物理拆离，确保工作区内打开 ATS 诊断工具零官网样式泄漏。

### `apps/web/src/components/remote-source-grant-control.css`
- **基础画像**：`365 lines` | `RemoteSourceGrantControl.tsx` 外部资料源授权卡片、分段标签栏与连接状态胶囊样式表 | **状态**：`ACTIVE`（由 `RemoteSourceGrantControl.tsx:26` 导入）。
- **目录与职责放置审视**：应随 `RemoteSourceGrantControl.tsx` 迁入 `src/os-shell/security/remote-source-grant-control.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `remote-source-grant-control.css:41-45,181,186,312,320-321`：短短 365 行内密集使用了 **10 处 `!important`**（如第 `41-45` 行连续 5 个 `!important` 强刷按钮 `min-height / padding / border-radius / font-size / color`），根源是宿主 `CareerTaskPanel` 与 `ProjectUnderstandingPanel` 各自对后代 `button` 写了无作用域隔离的元素选择器。
- **更优替代方案**：迁入 `src/os-shell/security/`，在清理宿主宽泛后代 `button` 选择器并引入 `@layer` 后移除全部 10 处 `!important`。

### `apps/web/src/components/responsive-workspace.css`
- **基础画像**：`165 lines` | 窄屏/移动端下针对简历工作室（`.fact-editor` / `.studio-document-bar`）、`JdMatchDrawer` 与 `JdMatchModal` 的跨组件响应式补丁样式表 | **状态**：`ACTIVE`（由 `main.tsx:20` 首屏同步全局导入，3 个测试覆盖）。
- **目录与职责放置审视**：**典型“事后跨文件打补丁（Patch Stylesheet）”反模式**。把属于 `FactEditor`、`JdMatchDrawer`、`JdMatchModal` 的移动端规则抽离在各自组件之外，作为全局首屏阻塞 CSS 在 `main.tsx` 同步加载。
- **逐行缺陷、安全、多租户与性能审计**：
  - `responsive-workspace.css:61-64`：**极度脆弱的匿名 DOM 层级深度选择器**！直接写 `.fact-editor > div:first-child > div:first-child > div { width: 100%; }`——只要 `FactEditor.tsx` 顶栏重构增减一层包装 `<div>`，移动端布局瞬间静默崩塌。
  - `responsive-workspace.css:90-158`：**依赖硬编码 ARIA `aria-labelledby` ID 定位业务弹窗并连刷 8 个 `!important`**。用 `section[role="dialog"][aria-labelledby="drawer-title"]` (`90`) 与 `div[role="dialog"][aria-labelledby="jd-modal-title"]` (`123`) 匹配 `JdMatchDrawer` 与 `JdMatchModal`——一旦这两个组件按最佳实践改用 `useId()` 生成动态无障碍 ID，整段 68 行移动端全屏适配立即全部失效！
- **更优替代方案**：将第 `1-87` 行迁回 `resume/` 编辑器样式（改用语义类名 `.fact-editor-toolbar`），将第 `88-158` 行分别迁回 `JdMatchDrawer` 与 `JdMatchModal` 自身样式（改用 `.jd-match-drawer` / `.jd-match-modal` 类选择器），随后删除本全局补丁文件。

### `apps/web/src/components/scroll-perf.css`
- **基础画像**：`218 lines` | 全局滚动容器 GPU 合成层提升（`will-change: scroll-position` + 不透明底色保证 + `contain: layout style paint`）与 `:root[data-perf-lite="true"]` 去毛玻璃降级样式表 | **状态**：`ACTIVE`（由 `main.tsx:23` 导入，由 `tests/fact-editor-scroll-perf.test.tsx` 守卫校验）。
- **目录与职责放置审视**：属于全局壳层合成器优化层，放在 `src/components/` 语义偏窄，应移入 `src/app-shell/scroll-perf.css` 或 `src/design-system/compositor.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `scroll-perf.css:17-39,61-90`：**无条件预提升 40+ 个滚动容器合成层导致显存常驻膨胀**。在 Tier 1（17 个选择器）与 Tier 2（23 个选择器）上静态常驻设置 `transform: translate3d(0, 0, 0); will-change: scroll-position;`——结合 `KeepAliveSlot` 仅用 `[hidden]` 隐藏非活动工作区（Tier 2 第 `61-83` 行选择器均**未加 `:not([hidden])` 祖先过滤**），已访问过的隐藏工作区内数十个子列表仍维持独立 GPU 纹理备份层提示。
  - `scroll-perf.css:17-84`：中心化硬编码枚举了全仓所有业务模块内部类名（`.atlas-*`、`.rtp-list`、`.crfp-timeline`、`.coach-history-scroll` 等），违反开闭原则。
- **更优替代方案**：迁入 `src/app-shell/`；将硬编码业务类名清单重构为通用数据属性契约（如 `[data-scroll-tier="surface"]` / `[data-scroll-tier="leaf"]`），并统一加上 `:not([hidden] *)` 排除隐藏 `KeepAliveSlot` 子树以释放后台显存。

### `apps/web/src/components/siwc-theme.css`
- **基础画像**：`340 lines` | `@siwc/react`（Sign in with ChatGPT DevKit）官方样式包装、流式自适应与 BetterMe 暗黑模式配色桥接样式表 | **状态**：`ACTIVE`（由 `ChatGptAgentControls.tsx:25` 与 `ChatGptComposerMenu.tsx:69` 导入）。
- **目录与职责放置审视**：全文件零 `!important`、并使用了 `@container chatgpt-agent` 与 `@media (prefers-reduced-motion: reduce)`，样式质量整洁；但作为 ChatGPT 授权集成专属样式应迁入 `src/os-shell/settings/model-hub/siwc-theme.css`（同时需注意 Batch 1/Domains 已指出的 `@siwc/*` 非商业许可证合规边界）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `siwc-theme.css:121-133`：**在按需组件 CSS 中向全局 `:root[data-theme="dark"]` 注入变量**。虽变量带有 `--siwc-*` 前缀，但挂在 `:root` 上不如直接收敛在 `.siwc` 容器上干净。
  - `siwc-theme.css:135-142,149-151,163-165`：暗色模式下对 `.siwc-mark` 多次使用 `filter: invert(1)` 反转图标颜色，若上游组件未来替换为彩色状态图标会出现色相失真。
- **更优替代方案**：迁入 `model-hub/` 子目录；若开源发行版剥离非商业许可的 `@siwc/react` 包，本文件可通过可选插件入口一并解耦。

### `apps/web/src/components/task-output-artifacts.css`
- **基础画像**：`17 lines` | `TaskOutputArtifacts.tsx` 原始模型输出校验卡片与 `<pre>` 滚动区样式表 | **状态**：`ACTIVE`（由 `TaskOutputArtifacts.tsx:6` 导入）。
- **目录与职责放置审视**：全文件零 `!important`、全面使用 `--ui-*` 令牌且兼顾 `pointer: coarse` 44px 触控热区，实现干净；仅目录位置应随 `TaskOutputArtifacts.tsx` 一同迁入 `src/os-shell/task-ledger/task-output-artifacts.css`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `task-output-artifacts.css:12-13`：`.task-output-artifact-actions button:active:not(:disabled) { transform: scale(.97); }` 缺少 `@media (prefers-reduced-motion: reduce)` 归零守卫（微瑕）。
- **更优替代方案**：随 `TaskOutputArtifacts.tsx` 迁入 `src/os-shell/task-ledger/` 并补一行减动效 `transform: none` 规则。

### `apps/web/src/components/workspace-boot.css`
- **基础画像**：`95 lines` | `WorkspaceBoot.tsx` 登录过渡启动屏与 1.4s 进度条填充动画样式表 | **状态**：`ACTIVE`（由 `WorkspaceBoot.tsx:4` 导入）。
- **目录与职责放置审视**：应随 `WorkspaceBoot.tsx` 迁入 `src/os-shell/auth/`（或在移除人为 1.8s 假启动屏后一并退役）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `workspace-boot.css:1-19`：对 `.workspace-boot` 连续使用 **6 处 `!important`**（`background`、`color`、`border`、`box-shadow`）以压制全局 `[role="dialog"]` 规则，且 `z-index: 10000` (`5`) 硬编码万级魔法数。
  - `workspace-boot.css:94`：仅适配 `@media (prefers-reduced-motion: reduce)`，未响应应用内 `:root[data-reduce-motion="true"]`。
- **更优替代方案**：移除 `WorkspaceBoot` 人为等待屏；若保留真实冷启动骨架，则改用设计系统 `--z-boot` 层级令牌并去掉 `role="dialog"` 从而免除全部 `!important`。

### `apps/web/src/components/workspace-chrome.css`
- **基础画像**：`150 lines` | 顶栏 `WorkspaceMenu` 弹出面板、2×2 偏好矩阵、只读恢复归档列表，以及跨组件混入的简历顶栏 `.studio-document-bar` 与 `.save-status-trigger` 样式表 | **状态**：`ACTIVE`（由 `WorkspaceMenu.tsx:10` 导入，1 个测试引用）。
- **目录与职责放置审视**：**样式职责越界混杂**。文件由 `WorkspaceMenu.tsx` 导入，前 118 行属于系统菜单与恢复会话，但第 `119-150` 行却塞入了大量 `html .studio-app.compact-chrome .studio-document-bar / .resume-view-picker`（简历文档栏）与 `.save-status-trigger / .autosave-compact-actions`（自动保存控件）样式！
- **逐行缺陷、安全、多租户与性能审计**：
  - `workspace-chrome.css:133-139` vs `autosave-controls.css:2,210`：**跨文件重复定义 `.save-status-trigger` 与 `.autosave-compact-actions`**，产生打包顺序依赖。
  - `workspace-chrome.css:120-130` vs `workspace-refinements.css:2-12`：**同一批 `.studio-app.compact-chrome .studio-document-bar / .resume-view-picker select` 选择器在两个不同 CSS 文件中互相覆盖**（例如 `workspace-refinements.css:2` 设 `padding: 16px 24px; flex-wrap: wrap`，`workspace-chrome.css:122` 又用 `html` 前缀提权覆写为 `padding: 8px 14px; flex-wrap: nowrap`）。
  - `workspace-chrome.css:28-29`：依赖固定序号选择器 `.workspace-preference-group:first-child` 与 `:nth-child(3)` 编排网格列位置，一旦 `WorkspacePreferences.tsx` 调整子元素顺序即错位。
- **更优替代方案**：将第 `1-118` 行纯系统菜单样式迁入 `src/os-shell/chrome/workspace-menu.css`（改用具名修饰类替代 `:nth-child(3)`），将第 `119-150` 行简历文档栏样式合并回 `src/components/resume/` 并删除与 `autosave-controls.css` 重复的规则。

### `apps/web/src/components/workspace-refinements.css`
- **基础画像**：`46 lines` | 早期“工作区精修补丁”全局样式表（混装 `.studio-app.compact-chrome` 简历编辑器微调与 `.confirmation-dialog` 确认框圆角动效） | **状态**：`ACTIVE`（由 `App.tsx:34` 静态全局导入）。
- **目录与职责放置审视**：**纯历史增量补丁债文件**。无独立对应组件，一半内容被后来的 `workspace-chrome.css:120-130` 二次覆盖，另一半属于 `ConfirmationDialog.tsx`。
- **逐行缺陷、安全、多租户与性能审计**：
  - `workspace-refinements.css:2-12`：`.studio-document-bar`、`select`、`.document-actions` 等声明已被 `workspace-chrome.css:122-129` 更高特异性的 `html .studio-app.compact-chrome ...` 部分压制，形成半死冗余规则。
  - `workspace-refinements.css:21`：依赖全局硬编码 ID 选择器 `#editor-fields-help`。
  - `workspace-refinements.css:37-43`：将属于 `ConfirmationDialog` 的核心圆角、遮罩模糊与入场动画拆散在此处。
- **更优替代方案**：将仍在生效的编辑器规则迁入 `src/components/resume/`，将第 `37-43` 行并入 `src/design-system/confirmation.css`，彻底删除 `workspace-refinements.css`。

### `apps/web/src/components/workspace-ui.css`
- **基础画像**：`39 lines` | 通用工作区阅读卡片、简历导入 `<dialog>` 外框、已死置 `.workspace-task-summary` 网格与求职顾问窄屏补丁混合样式表 | **状态**：`PARTIAL_DEAD`（由 `main.tsx:17` 首屏全局导入；其中第 `22-27` 行的 `.workspace-task-summary` 对应生产零引用的死组件 `WorkspaceTaskSummary.tsx`）。
- **目录与职责放置审视**：同样属于无明确归属主的早期大杂烩全局 CSS（同时揉合通用卡片、简历导入弹窗 `.resume-import-dialog` `14-17` 与顾问面板 `.advisor-*` `28-39`）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `workspace-ui.css:22-27`：生产环境完全死置的 `.workspace-task-summary` 响应式网格代码仍随 `main.tsx` 首屏同步加载。
  - `workspace-ui.css:37`：窄屏下使用 `.advisor-navigation-compact .advisor-tasks { display: none !important; }` 直接隐藏整个任务切换栏，易造成小屏窗口下导航入口丢失。
- **更优替代方案**：删除第 `22-27` 行死样式；将 `.resume-import-dialog` (`14-17`) 迁回 `ResumeImportModal`，将 `.advisor-*` (`28-39`) 迁回顾问工作区，剩余通用卡片类并入 `design-system/primitives.css` 后移除本文件。

### `apps/web/src/components/composer/ModelPickerPopover.tsx`
- **基础画像**：`2137 lines` | 三栏式（左侧 Provider Rail + 中栏多账号槽位/授权/模型搜索列表 + 右栏推理深度星云卡与级联配额子浮层）统一模型路由与多账号切换中心 | **状态**：`PARTIAL_DEAD`（核心组件 `ModelPickerPopover` 及图标/辅助函数被 `ChatGptComposerMenu.tsx`、`AgentCompanion.tsx`、`agent-workspace/AgentEmptyPromptCards.tsx` 引用；但导出接口 `ModelPickerPopoverProps` [`170`] 在全仓**零外部导入**，且这颗 **2,137 行**的核心交互枢纽竟然**零直接单元测试**！）。
- **目录与职责放置审视**：位于 `src/components/composer/` 子目录方向正确，但单文件膨胀至 **2,137 行**，将 SVG 品牌图标库、多 Provider 账号槽位推导、OAuth/Device-Code/API-Key 4 种内联授权表单、模型过滤快捷键、级联配额环图子浮层与底栏治理栏全部塞在一个超级组件函数内。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/composer/model-picker/ProviderBrandMarks.tsx`（抽离原 `65-162` 的 `AntigravityArchMark`、`GeminiSparkleMark`、`OrchestratorClusterMark`、`ClaudeSparkMark`、`ChatGptBlossomMark` 与 `QuotaProgressRing` 纯视觉原子组件，目标 `~115` 行）；
  2. `src/components/composer/model-picker/useModelPickerDerivedState.ts`（抽离原 `253-330`、`410-555` 的目录过滤、当前激活 ACP/Native 槽位解析、快捷键与 Rail 徽标计数推导 Hook，目标 `~240` 行）；
  3. `src/components/composer/model-picker/QuotaCascadeSubPopover.tsx`（抽离原 `628-855` 的用量指标计算、视口左右翻转测量与 `renderQuotaDetailsCard` 级联用量明细浮层，目标 `~230` 行）；
  4. `src/components/composer/model-picker/AntigravityAccountDeck.tsx`（抽离原 `857-1015` 的 Antigravity 多账号卡片切换条、新建槽位输入框与切号刷新控制，目标 `~170` 行）；
  5. `src/components/composer/model-picker/NativeCliAccountAuthDeck.tsx`（抽离原 `1017-1411` 的 Claude Code / Codex / Gemini CLI 隔离槽位条、Device Code 复制授权流与按 Provider 独立作用域的 API Key 表单，目标 `~360` 行）；
  6. `src/components/composer/ModelPickerPopover.tsx`（保留三栏外框、左侧 Provider Rail、中栏模型列表、右侧 `<ThinkingDepthSlider>` 组合与底栏状态条，目标 `~430` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ModelPickerPopover.tsx:405,1038,1365-1402,1454-1545`：**跨 Provider API Key 明文串槽泄漏高危 Bug**！第 `400` 行注释写着切换时重置瞬态输入，但第 `405` 行仅定义了**全局唯一共享状态** `const [apiKeyDraft, setApiKeyDraft] = useState("")`，且第 `1454-1545` 行点击左侧 Provider Rail 按钮时只执行了 `setSearchQuery(""); setAddingAccountFor(null)`——**漏掉了重置 `apiKeyDraft`、`claudeCodeInput` 与 `showApiKeyFallbackFor`**！更致命的是，第 `1038` 行对 `gemini-cli` 设置 `showKeyBox` 为无条件展开（未登录时即显示输入框）：一旦用户在 Claude Code 或 Codex 展开 API Key 备用框输入一半密钥（尚未提交）后点击左侧 Gemini 图标，`apiKeyDraft` 原封不动直接回显在 Gemini 的 `GEMINI_API_KEY` 输入框内，若顺手点击“授权此槽位”即会把 Anthropic/OpenAI 密钥提交存进 Gemini 凭据槽！
  - `ModelPickerPopover.tsx:2030-2063`：**副槽位“Google 账号登录”按钮 100% 不可达死锁 Bug**！底栏第 `2030` 行条件写为 `} : activeAcpProfile.authenticated || acpState?.authenticated ? (`。当用户的默认主槽位已登录（此时全局 `acpState?.authenticated === true`），用户点击“+ 新增账号”切换到新建的**未认证第 2 槽位**（`activeAcpProfile.authenticated === false`）时，因为 `|| acpState?.authenticated` 短路求值为 `true`，UI 错误地渲染绿色圆点 + `"Google AI Pro"` 已登录状态 (`2031-2046`)，导致第 `2047` 行 `else if (acpState && acpState.installed && !activeAcpProfile.authenticated)` 分支下的 **`"Google 账号登录 / Sign in with Google"` 按钮 (`2049-2057`) 永远无法出现**，用户根本无法在选择器内为副槽位完成登录！
  - `ModelPickerPopover.tsx:582-613,1613,1674`：**全局 `keydown` 劫持浏览器原生标签页切换快捷键 `⌘1–⌘8` 且文案前后矛盾**。浮层打开期间向 `document` 挂载 `keydown` 监听拦截 `metaKey/ctrlKey + 1..8` 并 `event.preventDefault()`，既未检查当前焦点是否在输入框/外部区域，也直接抢占了 macOS Chrome/Safari 用户最高频的 `⌘1–⌘8` 切换浏览器标签页系统级热键；且第 `1613` 行搜索框占位符写 `⌘1–⌘7`，但第 `587` 行拦截逻辑与第 `1674,1769` 行行尾徽标实际绑定的是 `1..8`（8 个槽位）。
  - `ModelPickerPopover.tsx:867,1043,1283,1333-1335,1393`：**多处未捕获 Promise 拒绝与剪贴板假成功提示**。多处 `.then(...)` 链缺少 `.catch()` 错误兜底；第 `1283-1286` 行复制 Device Code 时调用 `void navigator.clipboard?.writeText(...)` 未 `await` 也未捕获拒绝就同步执行 `setCopiedDeviceCode(true)`，并启动未保存引用的 `setTimeout(..., 1800)`（卸载后触发更新或剪贴板权限被拒时谎报已复制）。
  - `ModelPickerPopover.tsx:657-665`：`quotaPopoverSide` 在 `useMemo` 内直接读取非响应式 `window.innerWidth` 且假设传入的 `style.left` / `style.width` 必为 `number`，窗口缩放后翻转方向不更新。
  - `ModelPickerPopover.tsx:165-167,1842`：**英文界面硬编码中文残留**。第 `165-167` 行本地 CLI 描述写死 `"统一路由"`，第 `1842` 行直接硬编码 `<span className="bm-picker-model-name">OpenCode CLI (直选隔离槽)</span>` 未使用 `t()`。
- **更优替代方案**：按上述 6 模块拆分并为 `ModelPickerPopover` 补齐专项交互与状态隔离单测；将 `apiKeyDraft` 改为按 `${providerId}:${slotId}` 键控或提取进带 `key={`${providerId}:${slotId}`}` 的独立子表单组件（切换天然销毁清空）；将第 `2030` 行判定修正为仅信任当前选中槽位自身的 `activeAcpProfile.authenticated`；将快速选模热键改为无修饰单键（仅当搜索框未输入字符时）或 `Alt+1..8`，避免劫持浏览器 `⌘1–⌘8`。

### `apps/web/src/components/composer/ThinkingDepthSlider.tsx`
- **基础画像**：`537 lines` | 带弹簧物理惯性阻尼（Spring Physics `rAF` 积分）与磁吸档位的模型推理深度（`low` / `medium` / `high` / `xhigh`）星云滑块控件 | **状态**：`PARTIAL_DEAD`（`ThinkingDepthSlider` [`137`] 与 `effortDisplayLabel` [`110`] 被 `ModelPickerPopover.tsx` 及 `ChatGptComposerMenu.tsx` 引用；但导出接口 `ThinkingDepthSliderProps` [`4`] 与导出函数 `effortHeaderLabel` [`114`] 在全仓**零外部导入**，且全文件**零直接单元测试**）。
- **目录与职责放置审视**：位于 `src/components/composer/` 合理，物理弹簧手感打磨细致，但状态模型混淆了“瞬态忙碌禁用”与“模型不支持调节”两种正交语义。
- **逐行缺陷、安全、多租户与性能审计**：
  - `ThinkingDepthSlider.tsx:150-163,308-311,336,389-391,426,517-519`：**将瞬态 `disabled={busy}` 与模型能力锁死 `locked` 混为一谈引发多重连锁 UI 错乱 Bug**！第 `150` 行写为 `const locked = Boolean(disabled || isOrchestrator || supportedEfforts.length === 0)`：
    1. 当用户在普通可调模型（如 `Gemini 4 Neon` 选在 `xhigh` 档）上发送一条消息或切换配置导致父级传入 `disabled={busy}` (`true`) 时，`locked` 瞬间翻转为 `true`；
    2. 第 `158-159` 行 `resolvedEffort` 立即从用户选中的 `xhigh` 强制跳回 `defaultEffort`，滑块圆点当着用户的面自己弹回默认档；
    3. 第 `390` 行右上角档位徽标变成与当前模型完全不符的 `"Instant"`，第 `426` 行 `aria-valuetext` 变成 `"Auto"`，第 `518` 行档位悬浮提示甚至在非 Orchestrator 模型上谎报 `"由编排器自动分配 / Auto-managed by Orchestrator"`！
    4. 更微妙的是，在拖拽途中第 `310` 行实时触发 `onChange(liveSpec.key)`，若父组件在 `onChange` 回调期间短暂将 `busy` 置为 `true`，第 `336` 行 `handlePointerMove` 因 `locked === true` 当场中断正在进行的指针拖拽！
  - `ThinkingDepthSlider.tsx:180-235`：虽然 `prefers-reduced-motion` 在系统级被部分检查，但弹簧 `requestAnimationFrame` 循环未统一接入应用内 `data-reduce-motion="true"` / `data-perf-lite="true"` 直接瞬移跳过帧积分。
- **更优替代方案**：严格拆解两个独立布尔量：`const capabilityLocked = Boolean(isOrchestrator || supportedEfforts.length === 0)`（仅能力锁定才收敛 `resolvedEffort` 与显示 `"Auto / Instant"` 文案）与 `const interactionDisabled = Boolean(disabled || capabilityLocked)`（`disabled` 时仅阻止新发起交互并降低透明度，绝不篡改当前已选档位数值与 Orchestrator 归因提示）；删除死导出 `ThinkingDepthSliderProps` / `effortHeaderLabel` 并补充单测。

### `apps/web/src/components/composer/model-picker-popover.css`
- **基础画像**：`1877 lines` | `ModelPickerPopover.tsx` 与 `ThinkingDepthSlider.tsx` 共享的三栏弹出壳层、多账号切换卡组、内联授权框、模型列表、宇宙星云推理滑块及级联配额明细子浮层样式表 | **状态**：`ACTIVE`（由 `ModelPickerPopover.tsx:45` 导入）。
- **目录与职责放置审视**：与 `ModelPickerPopover.tsx` 同处 `src/components/composer/`，但单份 CSS 长达 **1,877 行**，合并了 5 个视觉子系统的样式，应按子组件边界同步拆解。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `src/components/composer/model-picker/picker-shell-rail.css`（抽离原 `1-335` 的 `--bm-picker-*` 亮暗令牌、三栏容器框架、左侧 50px Provider Rail 与顶部子模式胶囊切换器，目标 `~320` 行）；
  2. `src/components/composer/model-picker/picker-account-auth.css`（抽离原 `336-856` 的多账号切换卡组 `.bm-account-strip-wrap`、Device Code 卡片与内联新建槽位/API Key 表单样式，目标 `~460` 行）；
  3. `src/components/composer/model-picker/picker-model-list.css`（抽离原 `857-1105`、`1611-1877` 的搜索过滤条、紧凑模型行、快捷键徽标、底栏订阅状态条及窄屏/减动效规则，目标 `~450` 行）；
  4. `src/components/composer/model-picker/thinking-starfield-slider.css`（抽离原 `1106-1336` 的宇宙星云推理等级卡片、14 颗星点与发光滑块轨道样式，由 `ThinkingDepthSlider.tsx` 直接导入，目标 `~230` 行）；
  5. `src/components/composer/model-picker/picker-quota-popover.css`（抽离原 `1337-1610` 的“查看用量明细”触发行与侧边级联配额子浮层样式，目标 `~270` 行）。
- **逐行缺陷、安全、多租户与性能审计**：
  - `model-picker-popover.css:756-762,787,885-889`：**输入框样式被迫连刷 10 个 `!important` 对抗宿主全局表单污染**！因为 `App.tsx` / `studio.css` / `workspace-refinements.css` 对未加命名空间的后代 `input` 施加了高特异性边框与背景色，内联账号框与模型搜索框不得不对 `border`、`background`、`color`、`outline`、`box-shadow` 逐条追加 `!important` 才能恢复透明无框设计（全文件累计 **16 处 `!important`**）。
  - `model-picker-popover.css:1253-1275`：**面板展开期间 14 颗星点并发执行无限 `bmStarTwinkle` 关键帧动画**。在右侧星云推理卡打开期间持续触发合成器闪烁动画；虽然第 `1827-1876` 行适配了 `@media (prefers-reduced-motion: reduce)`，但未对应用级 `:root[data-perf-lite="true"]` 精简模式静态化星云背景与多层重阴影。
  - `ThinkingDepthSlider.tsx` 在被 `ChatGptComposerMenu.tsx` 单独引用时，其所需的第 `1106-1336` 行滑块样式实则寄生在 `ModelPickerPopover.tsx` 导入的 `model-picker-popover.css` 中，存在隐式样式传递耦合。
- **更优替代方案**：按上述 5 个高内聚样式模块拆分（尤其让 `ThinkingDepthSlider.tsx` 自带 `thinking-starfield-slider.css` 解除隐式寄生依赖）；通过全局 CSS `@layer` 收敛基础 `input` 重置以清空第 `756-889` 行的 10 处 `!important`，并为 `:root[data-perf-lite="true"]` 补齐星点静态降级。

---

## Batch 10 阶段总结：Web 壳层、网关、采集器、多账号模型中心与 UI-Lab 测试体系全景审计 (`apps/web/tests/*`, 共 282 个文件 / 58,767 行)

### 0. 全批次顶层架构总览（Batch 10A 95 文件 + Batch 10B 187 文件 = 282 文件）
- **整体规模与真实执行分层**：本批次完整审计 `shards["audit-web-shell"]` 分配的全部 **282 个测试与 UI-Lab 文件（合计 58,767 行）**，包含：
  - **`ACTIVE`（208 个文件）**：`202` 个根级 `apps/web/tests/*.test.{ts,tsx}` 单元测试（由 `scripts/run-unit-tests.mjs:16-17` 自动纳入 `pnpm test:unit` 与 CI 分片矩阵）+ `6` 个被活动测试直接导入的 `apps/web/tests/fixtures/*` 夹具；
  - **`UI_LAB_ONLY`（49 个文件）**：含因 `run-unit-tests.mjs:16-17` 非递归单层 glob 被 CI 漏跑的孤儿单测 `apps/web/tests/ui-lab/data.test.ts`（55 行），以及仅挂接手工脚本或 `ui-lab/README.md` 的沙盒页面/配置（**CI 自动化覆盖率 0%**）；
  - **`UNUSED`（25 个文件）**：全仓零脚本、零单测、零活动文档引用的死置一次性 `ui-lab` 排障三件套（`.config.ts` / `.html` / `.tsx`）与过时浏览器脚本。
- **跨分片五大核心治理结论**：
  1. **TypeScript 类型检查与 ESLint 100% 真空**：`apps/web/tsconfig.json:24` 与 `tsconfig.node.json:13` 完全排除 `tests/**`，`tsx` 仅做 esbuild 类型擦除而不校验类型，导致死导入（`admin-boundary-service.test.ts:6`）、`Record<DesktopPage, string>` 漏键编译损坏（`ui-lab/desktop-menubar.tsx:14-17`）及旧协议漂移长期静默潜伏。
  2. **62 个零 JSX 纯后端/纯函数测试误标 `.test.tsx` 且 400+ 文件扁平堆满根目录**：`10A` 中 25 个 + `10B` 中 37 个 `.test.tsx` 文件完全不含 React/JSX（含数十个纯 `apps/web/server/*` 后端测试）。
  3. **脆弱源码正则、`new Function` 动态抠源码与 0% 覆盖自引用假测试**：`jd-boss-url-normalization.test.ts:1-41` 零生产导入只测自身局部函数；`fact-editor-scroll-perf.test.tsx:473-477` 误用 `.match(...)?.input` 产生恒真盲区；`remediation-ui-polish.test.tsx:75-77,374-457` 读取 19 个生产文件跑 33 条正则锁死 `!important`；`ui-audit-regressions.test.tsx:307-327` 正则抠出 TSX 内联 `onKeyDown` 传给 `new Function(...)` 执行；`workspace-switch-perf.test.tsx:188-199` 因提前取消定时器而漏检 `workspace-preload.ts:183-193,204` 的 `requestIdleCallback` `Illegal invocation` 真机崩溃。
  4. **单元套件混入真实 Chrome 启动、跨平台挂点与进程级状态污染**：`commute-and-amenities-server.test.ts:318-319` 在 Windows NTFS 必挂的 POSIX `0o600` 断言；`card-badges.test.ts:114-116` 每日 `00:00-07:59` 必挂的 UTC vs 东八区跨日断言；多处无 skip 守卫冷启动系统 Chrome/Edge、TOCTOU 端口重绑竞态、泄漏数百个 `os.tmpdir()` 临时文件及未回收的 `registerHooks` / `globalThis`。
  5. **开源发布 PII / 个人路径阻断项与 `ui-lab` `0.0.0.0` 暴露**：`antigravity-composer-picker.test.tsx:87`、`cua-mcp-settings.test.tsx:53,135`、`multi-account-picker.test.tsx:130` 硬编码 `"<USER_HOME>/.local/bin/..."`；`iphone-mirror-window.test.tsx:772,982` 硬编码 `"Feng's iPhone"`；`multi-account-picker.test.tsx:967,1001,1019`、`jd-match-drawer.test.tsx:505-524`、`remediation-gateway-security.test.ts:482` 硬编码个人邮箱/院校/雇主/候选人明文；`ui-lab/ui-audit.config.ts:15` 绑定 `host: "0.0.0.0"` 且 `ui-lab` 存在 4 重 `5196` 端口冲突。

### Batch 10A 分片总结（前 95 个根级测试文件）

- **分片规模与运行器纳入状态**：
  - 本分片覆盖 `apps/web/tests/` 按字典序排列的前 **95 个根级测试文件**（`admin-boundary-alignment.test.ts` → `jd-live-search-tabs.test.ts`），共计 **`29,578` 行**（其中 `.test.ts` `47` 个、`.test.tsx` `48` 个）。
  - **纳入状态**：**`95 / 95` 全量为 `ACTIVE`**（无 `ORPHANED_TEST`），均命中根级运行器 `scripts/run-unit-tests.mjs:16-17`（`apps/web/tests/*.test.ts` 与 `apps/web/tests/*.test.tsx`），在 `.github/workflows/ci-pages.yml:65-89` 的 `windows-2025` 5 分片矩阵中通过 `tsx --tsconfig apps/web/tsconfig.json --test --test-concurrency=2` 执行（`dev-dependency-security.test.ts` 还在 `ci-pages.yml:56` 预检门禁额外执行一次）。
- **工具链系统性盲区（Typecheck / Lint / Script 三重失守）**：
  1. **`apps/web` 包自身缺失 `test` 脚本**：`apps/web/package.json:6-12` 未声明 `"test"`，开发者在 `apps/web` 子目录执行 `pnpm test` 直接失败。
  2. **`tsc` 类型检查 100% 漏检 `tests/`**：`apps/web/tsconfig.json:24`（`"include": ["src"]`）与 `apps/web/tsconfig.node.json:13`（`"include": ["vite.config.ts", "server"]`）将整个 `apps/web/tests/*` 排除在外；`tsx` 仅做 esbuild 语法级类型擦除，导致死导入（`admin-boundary-service.test.ts:6`）、残缺回执桩（`harvest-pipeline-commit-summary.test.ts:50-55`）及大量 `as any` / `as unknown as Client` 契约漂移长期逃逸 `pnpm typecheck`。
  3. **ESLint 与格式化门禁 100% 排除 `tests/`**：根 `package.json:22` 与 `apps/web/package.json:11` 仅检查 `src` 与 `server`，导致多处测试末尾出现无空格挤压的 minified 代码块（如 `jd-cdp-dom-snapshot.test.tsx:1993-2023`、`jd-intake-http.test.ts:16-68`、`jd-import.test.tsx:189-190,224,269-271`）。
- **目录架构扁平失控与 `.test.tsx` 大面积误标**：
  - 208 个根级测试文件无子目录分层，桌面窗口编排、Atlas 地理/通勤、职位采集流水线、服务端 CDP 协议快照与 Agent Host HTTP 集成混杂一堂；且 `harvest-pipeline-cas-retry.test.ts:4-6`、`jd-intake-http.test.ts:8-11`、`jd-link-parser.test.ts:9` 存在越界直接导入兄弟应用 `../../job-service/src/*` 与 `../../agent-host/{src,tests/fixtures}/*` 私有模块的问题。
  - **`25 / 48` 个 `.test.tsx` 文件（占比 `52.1%`）为纯 Node 服务端/Playwright/纯函数测试**：完全不含任何 React 或 HappyDOM/jsdom 调用（包括 `2,291L` 的 `jd-browser-session.test.tsx`、`2,023L` 的 `jd-cdp-dom-snapshot.test.tsx`、`1,119L` 的 `jd-browser.test.tsx`、`628L` 的 `jd-browser-session-client.test.tsx`、`614L` 的 `jd-extractor-reliability.test.tsx` 等）。
  - **重型真实浏览器进程混入单元测试**：`jd-browser-session-edge.test.tsx:33,136,263,366,447` 在 `pnpm test:unit` 中连续冷启动 5 个真实系统 Chrome/Edge 进程；`jd-browser.test.tsx:1022-1028` 仅在 `win32` 下探测 `msedge.exe`（`timeout: 90_000`），在 macOS/Linux 上永久 `skip` `VISIBLE_JOB_SNAPSHOT` 真实 DOM 验证。
- **12 个超 600 行巨型测试文件汇总（合计 `14,779` 行，占全分片 `50.0%` 行数，均已在台账给出精确拆分方案）**：
  1. `iphone-mirror-window.test.tsx`（`2,733L`）→ 拆为 `mirror-test-harness.ts` + 5 个子域测试（消除 9 段重复 45L `hostStatus`+`fetch` 桩共 ~450L）。
  2. `jd-browser-session.test.tsx`（`2,291L`）→ 拆为 `session-test-fixture.ts` + 6 个 `.test.ts` 服务端会话模块（每文件 `≤480L`）。
  3. `jd-cdp-dom-snapshot.test.tsx`（`2,023L`）→ 拆为 `cdp-snapshot-fixture.ts` + 5～6 个 `.test.ts` 协议投影模块（每文件 `≤400L`）。
  4. `jd-live-batch-search.test.ts`（`1,179L`）→ 拆为 `synthetic-search-snapshot-helper.ts` + 4 个 `.test.ts` 批量搜索模块（每文件 `≤375L`）。
  5. `jd-browser.test.tsx`（`1,119L`）→ 拆为 3 个 `.test.ts` 单测 + 1 个独立跨平台 `.e2e.test.ts`（每文件 `≤400L`）。
  6. `desktop-widgets.test.tsx`（`1,065L`）→ 拆为 4 个桌面小组件子测试文件（每文件 `210–300L`）。
  7. `genie-minimize-engine.test.ts`（`899L`）→ 拆为纯网格数学（零 DOM）、纹理光栅化、Overlay 组件 3 个文件（`240–310L`）。
  8. `desktop-minimize-choreo.test.tsx`（`810L`）→ 拆为纯几何编排、窗口生命周期与无障碍降级 3 个文件（`230–300L`）。
  9. `desktop-shell.test.tsx`（`715L`）→ 拆为窗口栈聚焦、菜单栏/Dock 交互与持久化恢复 3 个文件（`210–260L`）。
  10. `harvest-journal.test.ts`（`703L`）→ 拆为 Web Locks 租约、IndexedDB 迁移与 Journal CRUD 3 个文件（`150–400L`）。
  11. `jd-browser-session-client.test.tsx`（`628L`）→ 拆为生命周期客户端与 `inspect` 白名单清洗 2 个 `.test.ts` 文件（`310–330L`）。
  12. `jd-extractor-reliability.test.tsx`（`614L`）→ 拆为猎聘章节合并、跨站身份反推荐过滤与 HTTP 字节流传输 3 个 `.test.ts` 文件（`145–295L`）。
- **核心高危测试缺陷、反模式与开源去敏审计发现（Top Issues）**：
  1. **100% 自引用零生产导入“假测试”（P0）**：`apps/web/tests/jd-boss-url-normalization.test.ts:1-41` 全文件未导入任何生产代码，仅测试自己在第 `12-23` 行内联定义的局部函数 `normalizeBossInput`，真实生产覆盖率为 0%。
  2. **Windows CI 跨平台破坏与宿主机磁盘/内存泄漏（P0/P1）**：`commute-and-amenities-server.test.ts:318-319` 无条件断言 POSIX 文件权限 `mode & 0o777 === 0o600`（未加 `process.platform !== "win32"`，在 Windows NTFS 下必返回 `0o666`）；`card-badges.test.ts:114-116` 将 `Asia/Shanghai` 日期与 UTC `toISOString().slice(0, 10)` 比对，每日北京时间 `00:00–07:59` 必挂；`jd-harvest-diagnostics.test.ts:11,26-27` 每次运行向系统临时目录泄漏 201 个文件与 2 个未删除的 `mkdtemp` 目录；`jd-live-search-tabs.test.ts:144-147` 泄漏全局标签池条目；`domestic-delivery.test.ts:153` 与 `dynamic-island-redesign.test.tsx:10-24,37-58` 永久污染 `globalThis.localStorage` / `globalThis.window`。
  3. **脆弱源码/CSS `readFileSync` 正则断言与恒真漏洞（9 个文件）**：`fact-editor-scroll-perf.test.tsx:473-477` 误用 `.match(...)?.input`（返回整份 CSS 原文）叠加注释 `indexOf` 切片（注释改动时 `slice(-1)` 恒真绿灯），`desktop-minimize-choreo.test.tsx:509-510` 存在同类 `slice(indexOf("/* 8. Phase 12"))` 恒真隐患，`dev-dependency-security.test.ts:18-19` 用 `configFile: false` 测试内联假配置而非真实 `apps/web/vite.config.ts`，另有 `architecture-lab-ui.test.tsx:83-108`、`desktop-shell.test.tsx:480-528`、`desktop-widgets.test.tsx:280-296,876-942`、`first-run-guide-theme.test.ts:1-60`、`global-mobile-adaptation.test.tsx:121-162`、`iphone-mirror-window.test.tsx:454-496` 直接对源码/CSS 跑正则。
  4. **HappyDOM / 全局宿主漂移与真实挂钟睡眠**：20+ 个 UI 测试各自手写残缺的 `globalThis` 属性列表、穿插 `registerHooks` 劫持 `.css`（多处漏调 `deregister()`）并以同步 `dom.happyDOM.abort()` 替代 `await dom.happyDOM.close()`，`harvest-journal.test.ts:124-131,608` 甚至将 `globalThis.navigator` 覆盖为空壳 `{}`；`identity-gate.test.tsx:60` 硬睡 `1850ms`、`desktop-widgets.test.tsx:443,663` 硬睡 `220ms`、`iphone-mirror-window.test.tsx:665,1665,1855,1903,2047,2112,2125` 7 处硬睡 `185ms`、`jd-browser-session-edge.test.tsx:16,230-232,498-506` 硬等 `>6s`。
  5. **硬编码开发者个人 PII 与国内单区域强耦合**：3 个文件残留开发者个人真实路径与设备名——`antigravity-composer-picker.test.tsx:87`（`"<USER_HOME>/.local/bin/agy"`）、`cua-mcp-settings.test.tsx:53,135`（`"<USER_HOME>/.local/bin/cua-driver"`）、`iphone-mirror-window.test.tsx:772,982`（`"Feng's iPhone"`）；同时超过 45 个测试与 `apps/web/server/` 核心模块硬编码 `Asia/Shanghai`、`locale: "zh-CN"`、上海浦东/静安坐标及国内四站（BOSS/猎聘/51JOB/智联）中文文案，亟需按开源通用 Desktop Agent OS 标准完成 PII 清零、i18n 双语测试解耦与 `@better-me/source-adapters` 边界下沉。

---

### Batch 10A 逐文件台账（共 95 个文件，29,578 行）

### `apps/web/tests/admin-boundary-alignment.test.ts`
- **基础画像**：`86 lines` | 行政区划 GeoJSON 边界加载器 GCJ-02 → WGS84 坐标纠偏、Natural Earth 回退免偏移及远端 DataV 缓存幂等性单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：扁平散落在 208 个文件的根级 `apps/web/tests/` 中，与 `admin-boundary-service.test.ts`、`boundary-geometry-normalization.test.ts`、`china-regions.test.tsx` 同属 Atlas 地理边界子域，应归入 `apps/web/tests/atlas/geo/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `admin-boundary-alignment.test.ts:13,44-45,78-79`：**跨用例模块级缓存污染**。`resolveAdminBoundaryHighlight` 内部持有模块级内存缓存且未暴露清理钩子；第 `13` 行与第 `40-55` 行循环先把 `"31"`、`"11"`、`"12"`、`"50"`、`"44"`、`"32"`、`"33"` 写入进程缓存，迫使第 `58-60` 行用 `AbortController.abort()` 测 `"32"` 时与第 `44` 行的 `"3201"` 共享同一模块生命周期，第 `77` 行不得不专门挑选未出现在前序用例中的四川省代码 `"51"` / `"510104"` 才能触发 `fetch`，用例执行顺序一旦调整即隐式失真。
  - `admin-boundary-alignment.test.ts:28-38,77-80`：硬编码中国省市区行政代码（上海 `31`、北京 `11`、天津 `12`、重庆 `50`、广东 `44`、江苏 `32`、浙江 `33`、成都锦江 `510104`）与阿里云 DataV 端点 `https://geo.datav.aliyun.com/areas_v3/bound/510104.json`，缺乏非中国/国际行政边界 provider 契约抽象测试。
- **更优替代方案**：为 `admin-boundary-service` 注入可替换的缓存实例或导出 `clearAdminBoundaryCacheForTests()` 在 `afterEach` 中重置；迁入 `tests/atlas/geo/admin-boundary-alignment.test.ts`。

### `apps/web/tests/admin-boundary-service.test.ts`
- **基础画像**：`82 lines` | 行政边界层级配色（省/市/区亮暗色）与省/直辖市/浦东新区/深圳市边界包围盒解析测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应与 `admin-boundary-alignment.test.ts` 合并或迁入 `apps/web/tests/atlas/geo/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `admin-boundary-service.test.ts:6`：**未使用的死导入逃逸类型检查**。导入了 `calculateGeoJsonBounds` 但全文件 0 次调用；因 `apps/web/tsconfig.json:15,24` 开启了 `noUnusedLocals: true` 却未 `include` `tests/`，该死导入长期未被 `pnpm typecheck` 捕获，且 `calculateGeoJsonBounds` 本身的跨反子午线/空几何边界条件完全缺失单测。
  - `admin-boundary-service.test.ts:11-20,36,48,61,75`：直接硬编码具体十六进制色值（`#00f0ff`、`#a855f7`、`#f59e0b`），与 UI 视觉微调强耦合。
  - `admin-boundary-service.test.ts:31-77`：全量夹具写死中国城市地标（上海市、浦东新区及临港特斯拉超级工厂坐标 `[121.7712, 30.8728]`、深圳市）。
- **更优替代方案**：将 `"tests"` 纳入独立的 `apps/web/tsconfig.test.json` 并接入 `pnpm typecheck`；补齐 `calculateGeoJsonBounds` 对 MultiPolygon / 空 FeatureCollection 的独立断言。

### `apps/web/tests/ai-config-modal.test.tsx`
- **基础画像**：`372 lines` | 传统单通道 AI 配置弹窗 `AiConfigModal` 的模型列表拉取、请求取消、API Key 遮罩、DeepSeek Tracking ID 拦截与自定义下拉筛选测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：测试旧版单通道 `AiConfigModal`，应归入 `apps/web/tests/components/ai-config/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `ai-config-modal.test.tsx:12-21`：**HappyDOM 全局环境注入不完整（Mock 漂移）**。仅将 `window`、`document`、`navigator`、`localStorage`、`HTMLElement`、`HTMLInputElement`、`HTMLSelectElement` 挂到 `globalThis`，漏挂了 `CustomEvent`、`Event`、`KeyboardEvent`、`MouseEvent`、`PointerEvent`、`HTMLDialogElement`、`requestAnimationFrame` 与 `MutationObserver`；若组件内部改用全局 `new CustomEvent(...)` 而非 `window.CustomEvent`，在真实浏览器正常、在此单测必崩（或反之）。
  - `ai-config-modal.test.tsx:120-131`：**生命周期钩子穿插在文件中部且未清理 `localStorage`**。`afterEach` / `after` 被放在第 3 个与第 4 个 `test()` 之间，且 `afterEach` 未执行 `dom.localStorage.clear()` 与 `dom.document.body.replaceChildren()`，存在跨用例 DOM 与存储残留风险。
  - `ai-config-modal.test.tsx:66`：`fetch` 拦截正则硬编码白名单 `api.deepseek.com`，将通用 OpenAI-compatible 弹窗单测与特定国产模型域名绑定。
- **更优替代方案**：抽离统一的 `tests/helpers/happy-dom-env.ts` 标准化挂载/卸载全部 WebIDL 全局构造器（含绑定校验包装）与 `afterEach` 存储重置。

### `apps/web/tests/ai-job-relevance.test.ts`
- **基础画像**：`256 lines` | 泛化岗位标题（如“0-2年毕业生-开发工程师”）关键词规则穿透匹配 (`analyzeAiJobRelevance`) 单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于 Atlas 岗位检索相关性逻辑测试，应移至 `apps/web/tests/atlas/search/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `ai-job-relevance.test.ts:34,73,103,136,172,208,245`：7 处夹具全部调用非确定性系统时钟 `updatedAt: new Date().toISOString()`，违背确定性测试夹具原则。
  - `ai-job-relevance.test.ts:17-26,186-256`：高密度硬编码中国本土校招/社招企业与城市夹具（`上海·浦东新区·张江 特斯拉`、`西门子智能制造`、`字节跳动 2026届校园招聘-后端研发工程师（深圳）`），且文件命名与测试标题声称 `"AI Agent accurately penetrates..."`，实则第 `44` 行断言 `result.method === "keyword-rules"`（纯静态正则/关键词匹配，并无 AI Agent 参与）。
  - `ai-job-relevance.test.ts:6-256`：缺少负面边界用例（如 JD 中出现 `"不考虑 C#"` / `"从 C# 迁移至 Go"` 等否定语境时关键词规则误判穿透的回归测试）。
- **更优替代方案**：固定静态时间戳常量，补充否定词/跨语言大小写（如 `.net` / `C++` vs `C#` 词边界）反例，修正误导性的 `"AI Agent"` 用例命名。

### `apps/web/tests/antigravity-composer-picker.test.tsx`
- **基础画像**：`442 lines` | 多账号模型选择器 `ChatGptComposerMenu` / `ModelPickerPopover` 的窄边栏定位、懒加载零 `localStorage` 写入、思考档位滑块、Orchestrator 锁定与 ACP 登录引导测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/components/composer/`，与 `multi-account-picker.test.tsx` 同域管理。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `antigravity-composer-picker.test.tsx:87`：**硬编码开发者个人本机隐私路径**！`makeFakeAcpClient` 中直接写死 `binaryPath: "<USER_HOME>/.local/bin/agy"`，将作者个人 macOS 用户名 `feng` 固化进开源仓库测试源码。
  - `antigravity-composer-picker.test.tsx:16-22,126-132`：**`registerHooks` 泄漏且未 `await` HappyDOM 关闭**。第 `16` 行调用 `registerHooks(...)` 未保存返回句柄，第 `126` 行 `after()` 中完全没有 `deregister()`，且同步调用 `dom.happyDOM.abort()` 未 `await`，在同进程复用加载器时会持续劫持 `.css/.svg/.woff2` 模块解析。
  - `antigravity-composer-picker.test.tsx:112-117`：**真实墙钟定时器轮询刷帧**。每次 `flush()` 内部固定执行 `await new Promise(resolve => setTimeout(resolve, 20))`（全文件调用 27 次，累计空等 `~540ms`），在高负载 Windows CI 并发下若微任务/异步状态超过 20ms 则产生竞态抖动。
  - `antigravity-composer-picker.test.tsx:5`：顶层导入 `"fake-indexeddb/auto"` 永久改写全局 `indexedDB`，`after()` 未还原。
- **更优替代方案**：将 `binaryPath` 改为合成路径 `"/opt/synthetic/bin/agy"`；保存并调用 `hooks.deregister()`；用 `setImmediate` 微任务排空或受控 fake timers 替代硬编码 `20ms` `setTimeout`。

### `apps/web/tests/application-followups.test.tsx`
- **基础画像**：`213 lines` | 投递机会跟进队列分组、实际沟通记录白名单、CSV 公式注入转义及日期时间输入解析单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名失真 + 目录扁平**。文件内无任何 JSX、React 或 DOM 操作，纯测 `../src/lib/opportunities.ts` 纯函数，却命名为 `.test.tsx`；应改为 `apps/web/tests/opportunities/application-followups.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `application-followups.test.tsx:11,131-139,167-186,204-213`：**业务与测试双向焊死北京时间 (`UTC+8` / `Asia/Shanghai`)**。断言 `parseOpportunityDateTimeInput("2026-10-17T00:30")` 恒等于 `"2026-10-16T16:30:00.000Z"`，连报错文案正则都断言 `/北京时间/` (`212`)；若海外时区用户使用该 Desktop Agent OS 安排面试跟进，所有本地无时区输入都会被强制按东八区偏移。
- **更优替代方案**：重命名为 `.test.ts` 并迁入 `tests/opportunities/`；推进 `opportunities.ts` 支持显式 `timeZone` 参数（默认读取宿主 IANA 时区而非硬编码 `+08:00`）。

### `apps/web/tests/architecture-lab-client.test.ts`
- **基础画像**：`117 lines` | 架构推演实验室客户端适配器 `createCareerArchitectureAdapters` 的 CAS 读写校验、跨会话草稿裁剪、SHA-256 回执核对与迟到响应丢弃测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与 `architecture-lab-model.test.ts`、`architecture-lab-ui.test.tsx` 构成清晰的三层测试，应集中移入 `apps/web/tests/architecture-lab/` 子目录。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `architecture-lab-client.test.ts:9-24`：全部使用 `synthetic-owner` / `synthetic-workspace` 合成夹具、无真实定时器与文件系统耦合，多租户边界（`ownerId` / `workspaceKey` / `sessionGeneration`）覆盖扎实。
  - `architecture-lab-client.test.ts:80-85`：对 `request.payload` 做三层深层内联 `as { contract: { properties: ... } }` 强制断言转换，因 `tests/` 未纳入 `tsc`，一旦 `StudioRequest` 载荷契约变更，编译期不会报警。
- **更优替代方案**：迁入 `tests/architecture-lab/client.test.ts`，改用 `@better-me/agent-contracts` 导出的 Zod Schema 校验出站请求载荷结构。

### `apps/web/tests/architecture-lab-model.test.ts`
- **基础画像**：`190 lines` | 架构图状态机纯模型测试（命令不可变编辑、故障反向传播、幂等环路截断、原型链属性名注入防御、脱敏导出与超时取消） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/architecture-lab/model.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `architecture-lab-model.test.ts:152-154`：使用真实墙钟超时 `timeoutMs: 10` 测试 `runArchitectureOperation` 挂起超时；虽然 `10ms` 较短，但在极端阻塞下仍建议用 `mock.timers` 保证 0ms 确定性推进。
  - 其余断言质量极高（覆盖了 `"toString"` / `"constructor"` 原型污染节点类型防御 `98-102`）。
- **更优替代方案**：在 `144-155` 超时用例中启用 `t.mock.timers.enable({ apis: ["setTimeout"] })` 并精确 `tick(10)`。

### `apps/web/tests/architecture-lab-ui.test.tsx`
- **基础画像**：`254 lines` | `CareerArchitectureLab` 组件交互测试（SVG 节点拖拽、端口连线、离线故障推演、逐次授权提问、CAS 保存冲突与账号切换遮蔽） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/architecture-lab/ui.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `architecture-lab-ui.test.tsx:210-216`：**脆弱的 `readFileSync` CSS 源码正则断言**。直接读取 `../src/components/CareerArchitectureLab.css` 文本并正则匹配 `/@media \(max-width: 700px\)/`、`/grid-template-columns: minmax\(0, 1fr\)/`、`/:focus-visible/`、`/overflow: auto/`，只要 CSS 改用设计令牌、拆分选择器或调整断点为 `43.75rem` 即误报失败，且无法验证真实 DOM 类名是否命中这些选择器。
  - `architecture-lab-ui.test.tsx:205-207`：使用真实墙钟 `operationTimeoutMs: 15` + `await delay(25)` 测试保存超时，在 Windows CI 高并发抖动下易偶发竞态。
- **更优替代方案**：将 `delay(25)` 替换为 `mock.timers`；将纯静态 `transition: all` 禁令统一交给 `scripts/perf-bench/static-perf-guard.mjs`，响应式布局契约移入 Playwright 真实样式计算测试。

### `apps/web/tests/background-enrichment-client.test.ts`
- **基础画像**：`44 lines` | `readBackgroundEnrichmentStatus` 环回地址白名单、CRLF Header 注入拦截、Schema 严格校验与超大流截断取消测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与 `background-enrichment-state.test.tsx`、`background-enrichment-status.test.tsx` 同属 Atlas 后台补全模块，应迁入 `apps/web/tests/atlas/enrichment/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `background-enrichment-client.test.ts:14`：使用 `as unknown as [URL, RequestInit]` 双重强转提取 `fetcher.mock.calls[0]!.arguments`。整体安全边界（`credentials: "omit"`, `redirect: "error"`, 流字节上限 `cancel()`）断言严谨。
- **更优替代方案**：迁入 `tests/atlas/enrichment/client.test.ts` 并纳入 `tsconfig.test.json`。

### `apps/web/tests/background-enrichment-state.test.tsx`
- **基础画像**：`292 lines` | `useBackgroundEnrichment` 轮询 Hook 状态机单测（单飞快照合并、前后台可见性暂停恢复、凭据切换中止、退避重试与请求超时清理） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/enrichment/state.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `background-enrichment-state.test.tsx:1,38`：依赖 `./atlas-legacy-fetch` 辅助桩（非 `.test.ts` 文件混放于 `apps/web/tests/` 根目录）。
  - `background-enrichment-state.test.tsx:267`：直接对内部实现魔法数 `call.arguments[1] === 10_000` 进行间谍查找以验证超时定时器清理，耦合了 `10_000ms` 常量字面值。
  - 全文件标准使用 `mock.timers.enable({ apis: ["setTimeout"] })` (`35,77,116,140,162,194,217,232,260,275`) 精确 `tick()`，零真实墙钟睡眠。
- **更优替代方案**：将 `atlas-legacy-fetch.ts` 移入 `tests/helpers/`，从被测模块导出 `STATUS_REQUEST_TIMEOUT_MS` 常量替代硬编码 `10_000` 匹配。

### `apps/web/tests/background-enrichment-status.test.tsx`
- **基础画像**：`50 lines` | `AtlasBackgroundEnrichmentStatus` SSR 静态标记渲染与服务端诊断路径脱敏测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/enrichment/status.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `background-enrichment-status.test.tsx:8`：**无清理污染全局 `globalThis.React`**。顶层直接 `Object.assign(globalThis, { React })` 且无 `after()` 还原（`tsconfig.json:13` 已配置 `"jsx": "react-jsx"`，无需挂载全局 `React`）。
  - `background-enrichment-status.test.tsx:16-21,37,45`：对 `renderToStaticMarkup` 输出的原始 HTML 字符串做紧耦合标签正则匹配（如 `/待处理<\/dt><dd>3/`），一旦 `<dd>` 增加 `className` 即断裂。
- **更优替代方案**：删除 `Object.assign(globalThis, { React })`，改用轻量 DOM 查询语义元素文本与 `dl/dt/dd` 关联关系。

### `apps/web/tests/background-job-watch-ui.test.tsx`
- **基础画像**：`85 lines` | `BackgroundJobWatchCenter` 暂停态时间老化刷新、幂等 `Idempotency-Key` 失败重试及保存回执后跳转 JD 匹配抽屉测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/opportunities/background-job-watch-ui.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `background-job-watch-ui.test.tsx:36,81-84`：**全局会话存储未在 `finally` 中清理**。第 `36` 行调用 `writeAtlasConnectionSession({ ... })` 写入全局连接会话，但 `finally` (`81-84`) 仅调用了 `activatePrincipal(undefined)`，未清除 `connection-session` 状态。
  - `background-job-watch-ui.test.tsx:78-79`：断言 `sourcePlatform: "企业官网"` 硬编码中文平台标签，英文 locale 下存在文案一致性盲区。
- **更优替代方案**：在 `t.after` 中统一清理 `privateStorage` 与 `writeAtlasConnectionSession(null)`。

### `apps/web/tests/boundary-geometry-normalization.test.ts`
- **基础画像**：`99 lines` | `normalizeBoundaryGeometry` GCJ-02 → WGS84 几何变换、岛洞闭合环保持、三维海拔 bbox 重算、重复纠偏幂等保护与海外坐标免偏移测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/geo/boundary-geometry-normalization.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 纯函数数学契约测试，通过 `deepFreeze(raw)` (`38-43,57`) 强制验证输入不可变性，无定时器、无 `readFileSync` 反模式、无全局泄漏。
  - `boundary-geometry-normalization.test.ts:94-99`：仅测试了伦敦 `[-0.1276, 51.5072]` 落在适用矩形之外，缺少中国边境/台湾/港澳临界经纬度边界框两侧的连续性测试。
- **更优替代方案**：补充 `outOfChina` 矩形边界四角临界点与 `Polygon`（非 `MultiPolygon`）几何类型的覆盖用例。

### `apps/web/tests/capability-client.test.ts`
- **基础画像**：`64 lines` | `createCapabilityClient` 在 `Alice → Bob → Alice` 账号快速切换下的代次隔离 (`IdentityBoundaryError`) 与迟到响应拦截测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于多租户身份与能力客户端边界测试，应归入 `apps/web/tests/services/capability-client.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 使用 `Promise.withResolvers<Response>()` 构造确定性异步乱序场景，零定时器、零全局残留，多租户代次校验极为严密。
  - `capability-client.test.ts:17-64`：所有写操作（`startEvidenceReview`、`reviewEvidence`、`proposeEvidence`、`create/preview/save/revoke-preview`）仅覆盖了 `A→B→A` 失败拒绝路径，**缺少正常同代次 HTTP 200 成功解析与服务端 schema 错误返回的正向/异常双路径断言**（正向 `200` 仅测了 `client.load()` 于 `17-22`）。
- **更优替代方案**：为 6 个写接口补齐同会话代次下的成功响应 Schema 解析与 HTTP 4xx/5xx 错误映射断言。

### `apps/web/tests/card-badges.test.ts`
- **基础画像**：`332 lines` | Atlas 岗位卡片徽章格式化与筛选匹配（平台识别、人民币年薪/月薪换算、距家距离分级、相对发布时间推算）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/cards/card-badges.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `card-badges.test.ts:83-117,255,269,321`：**真实系统时钟 `Date.now()` / `new Date()` 跨午夜时区必败缺陷**！第 `114-116` 行断言 `res120Days.label === d120DaysAgo.toISOString().slice(0, 10)`（将按 `timeZone: "Asia/Shanghai"` 格式化的日历日期与 UTC `toISOString().slice(0,10)` 直接比较）——**每天北京时间 `00:00–07:59`（即 UTC 前一日 `16:00–23:59`）执行该测试时，东八区日期与 UTC 日期相差 1 天，第 `116` 行必然断言失败**！
  - `card-badges.test.ts:27,32,45,121,126,152,169,177,204,215,223,229,236,270,273,277,294,295,328`：全文件滥用 **19 处 `as any`** 绕过 `@better-me/opportunities` 的 `JobSearchItem` 强类型契约，一旦上游字段重命名或必填项变更，测试仍虚假通过。
  - `card-badges.test.ts:30,61-79,294`：重度硬编码中国招聘平台与本土城市企业夹具（`特斯拉上海超级工厂`、`51Job`、`BOSS直聘`、`猎聘`、`腾讯招聘`、`博世官网`、`上海市`）。
- **更优替代方案**：立即固定 `t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-18T04:00:00Z") })` 消除北京时间 `00:00–08:00` 必败时区 Bug；构建类型安全的 `makeJobSearchItemFixture()` 彻底清除 19 处 `as any`。

### `apps/web/tests/cesium-assets.test.ts`
- **基础画像**：`16 lines` | Vite 插件 `cesiumAssetsPlugin` 静态资源收集、WASM MIME 类型映射与 `CESIUM_BASE_URL` 子路径注入测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：测试 `apps/web/server/cesium-assets.ts`，应移入 `apps/web/tests/server/cesium-assets.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `cesium-assets.test.ts:5`：每次单测直接全量扫描真实 `node_modules/cesium/Build/Cesium` 目录树（数千个静态文件 IO），但仅校验 4 个顶层前缀与 MIME 字符串；且第 `13` 行对 `cesiumAssetsPlugin().config` 使用不安全函数签名强转。
- **更优替代方案**：保留 1 个轻量真实 SDK 目录存在性冒烟断言，路径遍历防御（`../../package.json`）用内存/临时小目录快速单测。

### `apps/web/tests/chat-images.test.ts`
- **基础画像**：`32 lines` | 聊天图片附件原字节 Base64 读取 (`readChatImage`)、体积上限（`MAX_CHAT_IMAGE_BYTES`）、格式白名单与超长文件名拒绝测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/lib/chat-images.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `chat-images.test.ts:6-7`：**全局 `FileReader` 污染且 HappyDOM 实例未关闭**。模块顶层 `const dom = new Window()` 并 `Object.defineProperty(globalThis, "FileReader", { configurable: true, value: dom.FileReader })`，全文件没有任何 `after()` 钩子还原 `globalThis.FileReader` 或关闭 `dom.happyDOM.close()`。
- **更优替代方案**：添加 `after(async () => { ...; await dom.happyDOM.close(); })` 清理全局 `FileReader`。

### `apps/web/tests/china-regions.test.tsx`
- **基础画像**：`267 lines` | 中国省市区行政目录 SHA-256 完整性、直辖市/镇街层级解析、重名区县（如南山区、朝阳市、吉林市/省、江苏苏州 vs 安徽宿州）中英文消歧与岗位查询联动测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名失真 + 跨包私有源码越界引用**。全文件无任何 JSX 或 DOM，却使用 `.test.tsx` 扩展名；且第 `9-10` 行直接相对路径穿透导入 `../../../packages/source-adapters/src/local-match.ts` 与 `../../../packages/source-adapters/src/contracts.ts`，破坏了 Monorepo `@better-me/source-adapters` 包导出边界！
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `china-regions.test.tsx:9-10`：绕过 `@better-me/source-adapters` 公共入口直接引用 `packages/source-adapters/src/*`，导致前端单测直接耦合后端采集适配器内部未导出模块路径。
  - `china-regions.test.tsx:24-25`：断言上游行政区划数据 `dataAsOf: "2023-06-30"` 且 `upstreamMaintenance: "discontinued"`，且仅覆盖中国大陆 31 省（港澳台 `catalogAvailable: false`），缺乏面向全球 Desktop Agent OS 的多国行政区划目录测试。
- **更优替代方案**：重命名为 `tests/atlas/geo/china-regions.test.ts`，通过 `@better-me/source-adapters` 正式公开导出接口导入 `assessSourceScopeMatch` 与 `SourceJobRecordSchema`。

### `apps/web/tests/coach-guidance-http.test.ts`
- **基础画像**：`43 lines` | `createCoachGuidanceTaskClient` 对接真实 `agent-host` HTTP 服务的六种教练模式、根任务账本共享、截断暂停恢复与跨租户 404 隔离端到端契约测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**跨应用边界错放**。位于 `apps/web/tests/`，但第 `8-11` 行直接穿透导入 `../../agent-host/src/server` 及 `../../agent-host/tests/fixtures/{checkpointer,identity,career-coach}` 在进程内启动完整后端服务器，应归入跨包集成测试层 `tests/integration/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `coach-guidance-http.test.ts:16-43`：27 行高密度单行压缩代码（大量语句以分号挤在同一行，如 `19-20`、`22-24`、`30-42`），报错栈行号定位极差。
  - `coach-guidance-http.test.ts:8-11`：`apps/web/package.json` 并未声明依赖 `@better-me/agent-host`，穿透导入隐式依赖根 workspace 的传递依赖解析。
- **更优替代方案**：格式化展开超长压缩行，将跨进程 HTTP 联调测试独立至顶层 `tests/integration/`。

### `apps/web/tests/commute-and-amenities-server.test.ts`
- **基础画像**：`517 lines` | 本地服务端通勤路由批处理 (`resolveCommuteRoutesBatch`：高德公交/骑行、GCJ-02↔WGS84 往返、10001 熔断降级 OSRM/离线地铁、100m 隐私网格量化缓存) 与周边生活配套 (`queryLivingAmenities`) 及环回中间件测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：测试 `apps/web/server/{commute-router,living-amenities,network-proxy}.ts`，应迁入 `apps/web/tests/server/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `commute-and-amenities-server.test.ts:318-319`：**Windows CI 必败的 POSIX 文件权限位硬编码断言**！
    `const modeBits = statSync(cacheFile).mode & 0o777; assert.equal(modeBits, 0o600);`
    主 CI `quality-unit` 运行在 `windows-2025`（`.github/workflows/ci-pages.yml:67`）；在 Windows NTFS 上 Node.js `fs.statSync().mode & 0o777` 对普通可读写文件恒返回 `0o666`（`438`）而非 POSIX `0o600`（`384`），此处缺少 `if (process.platform !== "win32")` 平台守卫！
  - `commute-and-amenities-server.test.ts:26`：`requestHttp` 返回值声明为 `body: any`，关闭了响应载荷静态类型约束。
  - `commute-and-amenities-server.test.ts:55-61,94-101,142,208-214,346-356,378,399`：全套测试夹具高度绑定上海地理坐标与地标（张江、人民广场、金科路、地铁2号线、徐家汇、静安寺、延安高架路、`Manner Coffee`、`本帮菜馆`）。
- **更优替代方案**：立即为 `318-319` 增加 `if (process.platform !== "win32")` 守卫（或在 Windows 上改用 `icacls` ACL 验证）；消除 `body: any`。

### `apps/web/tests/cua-mcp-settings.test.tsx`
- **基础画像**：`246 lines` | 桌面系统设置 `DesktopMcpSettings`（Cua Driver 状态探针、Antigravity MCP JSON 配置生成开关、`list_windows` 探测与 Gemini 后台任务授权门禁）测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/desktop/settings/cua-mcp-settings.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `cua-mcp-settings.test.tsx:53,135`：**硬编码开发者个人 macOS 隐私路径**！`makeStatus` 默认夹具与 `<pre>` 配置断言直接写死 `binaryPath: "<USER_HOME>/.local/bin/cua-driver"`，泄漏开发者本机用户名 `feng`。
  - `cua-mcp-settings.test.tsx:8-12,98-106`：**`registerHooks` 与 HappyDOM `Window` 双重资源泄漏**。第 `8` 行 `registerHooks` 未保存句柄也未在 `after()` 中 `deregister()`；第 `98-106` 行 `after()` 仅还原了 `globalThis` 属性，**完全漏调了 `dom.happyDOM.close()` / `abort()`**。
  - `cua-mcp-settings.test.tsx:5`：导入 `"fake-indexeddb/auto"` 污染全局 `indexedDB` 未清理。
- **更优替代方案**：将夹具路径替换为跨平台合成路径 `"/usr/local/bin/cua-driver"`；在 `after()` 中补齐 `hooks.deregister()` 与 `await dom.happyDOM.close()`。

### `apps/web/tests/deepseek-integration.test.ts`
- **基础画像**：`38 lines` | 浏览器端 Agent 聊天与简历伴写向宿主转发 DeepSeek 思考模式/JSON Object 参数及 HTTP 402 余额不足禁止自动重试测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/services/deepseek-integration.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 使用 `t.after(() => activatePrincipal(undefined))` 与 `t.mock.method(globalThis, "fetch", ...)` 自动还原，无真实定时器与源码正则反模式。
  - `deepseek-integration.test.ts:32-38`：仅测试了 HTTP `402` 不重试，未覆盖 `429` / `503` 或流中途断开时的幂等不重复扣费契约。
- **更优替代方案**：参数化遍历 `[400, 401, 402, 429, 500]` 验证浏览器侧绝不静默重发生成请求。

### `apps/web/tests/design-system.test.tsx`
- **基础画像**：`277 lines` | 设计系统基础原语（`Button`、`SegmentedControl`、`SelectMenu`、`SplitButton`、`StatusPill`、`reorderList`、`CommandPalette`、`HoldButton`、`PageHeader`、`FilterBar`、`EmptyState`）交互单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/design-system/primitives.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `design-system.test.tsx:17`：**同步立即回调的失真 `requestAnimationFrame` Mock**！`requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 0; }` 在同一调用栈内同步执行帧回调且恒返回句柄 `0`，掩盖了真实浏览器下一帧异步调度的时序竞态，若组件递归请求下一帧还会直接爆栈。
  - `design-system.test.tsx:55`：在同步 `after(() => { ... dom.close(); })` 中未 `await` 返回 Promise 的 `dom.close()`。
  - `design-system.test.tsx:211,223,231`：`HoldButton` 测试使用 `holdMs: 60` + 两次真实墙钟 `setTimeout(resolve, 120)`（共空等 `240ms`），未使用 `mock.timers`。
- **更优替代方案**：改用 `dom.requestAnimationFrame.bind(dom)` 或队列化帧调度器，`after` 改为 `async` 并 `await dom.close()`，`HoldButton` 改用受控 `mock.timers`。

### `apps/web/tests/desktop-boundaries.test.ts`
- **基础画像**：`19 lines` | 桌面最大化业务窗口贴边与侧边栏分隔线静态 CSS 文本检查 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**100% 纯源码字符串正则测试**，应废除或并入真实浏览器布局回归测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `desktop-boundaries.test.ts:6-19`：**全文件 100% 为脆弱的 `readFile` CSS 正则字符串匹配反模式**！不仅硬编码了声明书写顺序（`inset:\s*0\s*!important;[^}]*width:\s*100%\s*!important;...`），而且第 `15-18` 行连冒号后的空格都写死为无空格压缩态（`flex:0 0 12px;[^}]*width:12px;[^}]*margin:0 -6px;`、`box-shadow:none;`）——**只要对 `agent-sidebar.css` 执行一次标准 CSS 格式化加空格，该测试立即崩溃**，同时完全不验证任何组件是否渲染了这些类名！
- **更优替代方案**：删除源码文本正则断言，改为在 Playwright 视口测试中断言 `.os-business-window.is-maximized` 与 `.agent-sidebar-resizer` 的真实 `getBoundingClientRect()` 几何尺寸。

### `apps/web/tests/desktop-eval-settings.test.tsx`
- **基础画像**：`324 lines` | 系统设置评测中心 `DesktopEvalSettings` 目录加载、离线 Meta-Eval 运行、在线渠道授权门禁、回归 Diff 展示与跨账号 `privateStorage` 隔离测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/desktop/settings/desktop-eval-settings.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `desktop-eval-settings.test.tsx:15-19,136-142`：`registerHooks` 未保存句柄且未在 `after()` 中 `deregister()`；`dom.happyDOM.abort()` 未 `await`；`fake-indexeddb/auto` (`5`) 全局副作用未隔离。
  - `desktop-eval-settings.test.tsx:213-214`：断言组件在异步 `catalog` 尚未返回前的初始骨架态硬编码显示 `/33 道领域基准题/` 与 `/7 大核心套件/`——固化了生产组件未拿到服务端目录前先展示写死题数的伪状态问题。
- **更优替代方案**：保存并注销 `registerHooks`；推动 `DesktopEvalSettings` 加载态改为真实占位骨架而非硬编码魔法数字。

### `apps/web/tests/desktop-minimize-choreo.test.tsx`
- **基础画像**：`810 lines` | 桌面窗口最小化/恢复编排（Genie/Scale 偏好存储同步、Dock 自动揭示与冲击波纹、Shift 慢动作透传、CSS 遮罩契约、实时纹理捕获、主题切换重捕与半途打断反转）综合测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：810 行巨型混合测试文件，把纯存储 Hook、设置面板下拉框、Dock 波纹、4 个组件 Shift 透传、静态 CSS 正则扫描与端到端纹理动画打断全部塞在同一根级文件中，应迁入 `apps/web/tests/desktop/minimize/` 并按职责拆分。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `tests/desktop/minimize/minimize-effect-preference.test.tsx`（抽离原 `145-253` 的 `desktop-minimize-effect` 独立存储、跨窗口 `StorageEvent` 同步与 `DesktopSettings` 下拉切换，目标 `~150` 行）；
  2. `tests/desktop/minimize/dock-choreo-feedback.test.tsx`（抽离原 `255-492` 的 Dock 胶囊最小化态、自动隐藏悬停保持、减动效降级与 4 组件 `Shift+Click` `slowMotion` 透传，目标 `~260` 行）；
  3. `tests/desktop/minimize/shell-texture-capture-reversal.test.tsx`（抽离原 `513-810` 的共享 `makeFakeCanvas2dContext` 辅助桩、同步纹理捕获、暗色主题翻面重捕、半途反转及跨窗口打断解遮罩，目标 `~260` 行）；
  4. 原 `494-511` 的 `desktop.css` 源码正则扫描移交静态性能守卫或真实浏览器动画验收测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `desktop-minimize-choreo.test.tsx:329,333,593,614,630,725,732,742,749,765,771,786,801`：**高达 13 处真实墙钟 `delay(...)` 硬睡眠，单文件空等总时长达 `6,610ms`（6.6 秒）**！在 Windows CI 5 分片并发 CPU 争抢下极易因帧率抖动导致 `genieCloaked` 尚未解除就触发断言失败。
  - `desktop-minimize-choreo.test.tsx:494-511`：**脆弱的 `readFile("desktop.css")` 源码切片正则断言**。第 `509` 行通过注释字符串 `styles.slice(styles.indexOf("/* 8. Phase 12"))` 定位代码段（注释一旦改动，`indexOf` 返回 `-1`，`styles.slice(-1)` 只剩最后一个字符，导致第 `510` 行 `assert.doesNotMatch(..., /transition\s*:\s*all/i)` **永远静默假通过**！）。
  - `desktop-minimize-choreo.test.tsx:516-556,644-684`：两处完全相同的 40 行 `makeFakeCtx` Canvas 2D Mock 原样复制粘贴。
- **更优替代方案**：提炼 `tests/helpers/fake-canvas-2d.ts`，接入可控时钟（`mock.timers` + 手动推进 `performance.now` / `requestAnimationFrame`）将 6.6 秒墙钟等待降至 `<50ms`，移除基于注释锚点的 `styles.slice` 脆弱正则。

### `apps/web/tests/desktop-shell.test.tsx`
- **基础画像**：`715 lines` | `DesktopShell` 顶层桌面壳层全量回归（静态资源路径、壁纸降级、菜单栏与灵动岛开关、窗口最大化/八向缩放/拖拽吸附/视口钳制、菜单栏与 Dock 自动隐藏、设置焦点恢复、微应用沙箱 iframe 及工具栏弹层层级） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：715 行大一统桌面壳层单测，应迁入 `apps/web/tests/desktop/shell/` 按子系统拆解。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `tests/desktop/shell/window-geometry-and-gestures.test.tsx`（承接原 `52-71`、`145-182`、`394-630` 的八向缩放句柄、指针捕获所有权、拖拽边缘吸附与窄屏视口钳制持久化，目标 `~280` 行）；
  2. `tests/desktop/shell/menubar-and-dock-autohide.test.tsx`（承接原 `111-143`、`211-316`、`347-385`、`632-641`、`692-715` 的菜单栏右键开关、边缘悬停揭示、Dock 焦点保护与工具栏弹层交互，目标 `~240` 行）；
  3. `tests/desktop/shell/preferences-assets-and-microapps.test.tsx`（承接原 `28-38`、`88-108`、`184-210`、`317-346`、`386-393`、`642-690` 的 Pages 子路径资源、偏好异常处理、设置深链与 `sandbox="allow-scripts"` 微应用挂载，目标 `~195` 行）。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `desktop-shell.test.tsx:40-43,693-698`：**高脆弱度 `desktop.css` 源码正则提取**。第 `695-696` 行 `desktopCss.match(/\.os-window-toolbar\{[^}]*z-index:(\d+)/)` 在选择器与 `{` 之间、`z-index:` 与数字之间**未写 `\s*`**；只要加一个空格变为 `.os-window-toolbar { z-index: 60; }`，`match` 立即返回 `null` 并回退为 `"0"` 导致断言报错。
  - `desktop-shell.test.tsx:242,258,262,265,356,367,371,374,383,713`：10 处真实墙钟 `delay(180~260)` 硬等待（累计空等 `~2,420ms`），未使用 `mock.timers`。
  - `desktop-shell.test.tsx:678-683`：`installMicroApp(createOfferBackcheckRadarApp())` 向微应用注册表写入状态，`afterEach` 仅清空了 `dom.localStorage.clear()`。
  - `desktop-shell.test.tsx:109`：`after(...)` 钩子夹在文件第 109 行两个测试中间。
- **更优替代方案**：按上述 3 文件拆分，使用 `mock.timers` 替代 2.4 秒真实 `delay()`，移除无空白容错的 CSS 正则解析。

### `apps/web/tests/desktop-wallpaper.test.ts`
- **基础画像**：`289 lines` | 本地 8K 图片与 150MB 动态航拍视频壁纸 IndexedDB 存取、格式/大小校验、`<video>` 元数据尺寸探测与 Blob URL 回收、内置 Sequoia 航拍资产体积校验 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/desktop/wallpaper/desktop-wallpaper.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `desktop-wallpaper.test.ts:107-161`：**手工极简伪造 `globalThis.document` / `globalThis.window`（严重 Mock 漂移）**。仅伪造了 `document.createElement("video")` 与只含 `getItem/setItem` 的残缺 `window.localStorage`，且强耦合内部 `el.onloadedmetadata` 属性赋值而非标准 `EventTarget.addEventListener`。
  - `desktop-wallpaper.test.ts:4`：顶层 `"fake-indexeddb/auto"` 全局注入未在 `after` 隔离。
- **更优替代方案**：使用标准 `EventTarget` / HappyDOM `<video>` 元素桩同时支持 `addEventListener` 与 `onloadedmetadata`。

### `apps/web/tests/desktop-widgets.test.tsx`
- **基础画像**：`1065 lines` | 桌面小组件层 `DesktopWidgetLayer`（无虚假指标遥测、`.invalid` 天气外呼拦截、磁吸对齐参考线算法、GPU `translate3d` 零 `localStorage` 抖动拖拽、重叠自由放置、死区合并/拆分/键盘微调）及 `AgentSidebar` 头部图标测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**1,065 行跨模块杂糅大文件**。第 `186-245` 行测试的是 `AgentSidebar` 侧边栏顶栏按钮与 `agent-sidebar.css` / `agent-help-home.css`，与桌面小组件无关；其余部分把纯几何吸附函数、纯简历就绪度公式与重型 DOM 指针拖拽混为一谈。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `tests/components/agent-sidebar-header.test.tsx`（剥离原 `186-245` 的 `AgentSidebar` 顶栏按钮 SVG 尺寸与防挤压回归，目标 `~70` 行）；
  2. `tests/desktop/widgets/widget-telemetry-and-weather.test.tsx`（承接原 `247-499` 的 `computeDesktopResumeTelemetry` 纯公式、Open-Meteo 缓存与未计量 CLI 费用展示，目标 `~270` 行）；
  3. `tests/desktop/widgets/widget-snap-geometry.test.ts`（承接原 `525-641` 的 `computeWidgetSnapAndGuides` 与 `computeWidgetStageBounds` 纯数学单测，无需启动 HappyDOM，目标 `~130` 行）；
  4. `tests/desktop/widgets/widget-drag-and-stacking.test.tsx`（承接原 `501-523`、`643-1053` 的指针拖拽防误触、自由重叠 `zOrder`、合并/全部展开/键盘微调，目标 `~390` 行）。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `desktop-widgets.test.tsx:222-245,1055-1065`：**多文件紧凑 CSS 字符串死锁正则**。`readFileSync` 读取 `agent-sidebar.css`、`agent-help-home.css`、`desktop-widgets.css`，第 `238` 行正则 `/width:30px;height:30px;min-width:30px;min-height:30px;padding:0;border-radius:8px/` 与第 `240` 行 `/svg\{width:16px;height:16px/` **要求属性顺序 100% 固定且零空格**！
  - `desktop-widgets.test.tsx:668-684`：用 `Proxy` 包装 `globalThis.localStorage`，但 `dom.localStorage`（即 `window.localStorage`）未被替换；若组件改调 `window.localStorage.setItem`，间谍计数 `widgetStorageWrites` 将漏计并返回虚假的 `0`！
  - `desktop-widgets.test.tsx:454-455`：默认天气城市写死上海经纬度 `latitude=31.2304&longitude=121.4737` 与 `betterme.weather.v1:shanghai`。
- **更优替代方案**：按 4 文件拆解；在 `Proxy` 间谍上同时覆盖 `globalThis.localStorage` 与 `dom.localStorage`；移除零空格锁死的 CSS 正则。

### `apps/web/tests/dev-dependency-security.test.ts`
- **基础画像**：`49 lines` | 开发期安全门禁测试：验证 Vite `fs.deny` 拦截 `.env` 及其 `?raw` / `?import&raw` 变体绕过，以及 `eslint` / `electron-builder` 依赖树中 `minimatch` 的 `optimizationLevel` / `braceExpandMax` ReDoS 防护上限 | **状态**：`ACTIVE`（同时由 `scripts/run-unit-tests.mjs:16` 与 `.github/workflows/ci-pages.yml:56` 双重执行）。
- **目录与职责放置审视**：属于仓库级工程与供应链安全测试（跨包检查了 `../../desktop/package.json` 的 `electron-builder`），更适合顶层 `scripts/tests/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `dev-dependency-security.test.ts:18-19`：**测的是内联手工传入的合成 Vite 配置而非真实 `apps/web/vite.config.ts`**！测试传入 `configFile: false` 并手工写死 `fs: { strict: true, allow: [root], deny: ["**/.env"] }`——即使有人误删了真实 `apps/web/vite.config.ts` 中的 `server.fs.deny`，本测试依然 100% 绿灯假通过！
- **更优替代方案**：同时导入并断言真实 `apps/web/vite.config.ts` 导出的 `server.fs.strict === true` 与 `server.fs.deny` 规则列表。

### `apps/web/tests/dictation-review.test.ts`
- **基础画像**：`20 lines` | 离线语音听写后处理 `finishDictation` 与 `dictationReviewMarks`（保留原词不自动纠错、标注低置信度字/否定词/术语/数值及长度不匹配保护）纯函数测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/lib/dictation-review.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `dictation-review.test.ts:5-20`：仅覆盖中文否定词（`没有`、`不是`）与中文数字（`三十毫秒`），缺少英文语音听写（如 `"not"`, `"never"`, `"0.5%"`）及空输入边界用例。
- **更优替代方案**：补充英文/中英混排否定词与空段输入边界用例。

### `apps/web/tests/docker-dependency-licenses.test.ts`
- **基础画像**：`137 lines` | Docker 生产镜像许可证收集脚本 `docker/collect-licenses.mjs` 针对 `@esbuild/{linux-x64,darwin-arm64,win32-x64}` 平台二进制回溯父包 MIT 许可证与 14 种异常阻断 CLI 测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**严重错放**。被测对象是仓库根目录 `../../../docker/collect-licenses.mjs` (`14`)，与 `apps/web` 前端代码毫无关系，却放在 `apps/web/tests/` 中。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `docker-dependency-licenses.test.ts:15-20`：**模块顶层硬锁死 `esbuild@0.28.2` 版本与 SHA-256**。在任何 `test()` 注册之前，模块加载阶段即直接 `assert.equal(..., "0.28.2")`；一旦升级 `tsx` 带动传递依赖 `esbuild` 小版本更新（如 `0.28.3`），整个测试文件在 import 阶段直接崩溃。
  - `docker-dependency-licenses.test.ts:87-137`：循环启动 **17 个独立的 Node 子进程 (`execFile`)** 且每个子进程在磁盘创建临时目录与 11 个合成 `package.json`，在 Windows CI 上子进程 spawn + NTFS 小文件 IO 开销显著。
- **更优替代方案**：移至 `scripts/tests/docker-dependency-licenses.test.mjs`；让 `docker/collect-licenses.mjs` 导出纯函数 API 供 14 个负向用例在进程内毫秒级验证，仅保留 1~2 个真实 CLI 子进程冒烟用例。

### `apps/web/tests/docx-export.test.tsx`
- **基础画像**：`218 lines` | 简历 DOCX 导出引擎 (`projectedResumeToDocx`：中英双语段落顺序、隐藏字段剔除、危险链接过滤、OOXML 自定义 RGB 底纹 `<w:shd>` vs 传统黄底 `<w:highlight>`、文件名防路径穿越与本地头像内嵌) 测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：全文件为纯 Node Buffer / `zlib.inflateRawSync` / `mammoth` 解析测试，**零 JSX 与 DOM**，误用 `.test.tsx` 扩展名；应重命名为 `apps/web/tests/resume/docx-export.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `docx-export.test.tsx:118`：硬编码断言衬线模式东亚字体恒为 Windows 宋体 `/w:eastAsia="SimSun"/`，在 macOS/Linux Word 或 WPS 跨平台排版中缺少回退字体族验证。
  - 其余 ZIP 中央目录解析 (`9-26`)、XML 属性注入防御 (`170`, `'ffffff" w:fill="BAD'`) 与隐私字段零泄漏验证质量极高。
- **更优替代方案**：重命名为 `.test.ts` 并迁入 `tests/resume/`。

### `apps/web/tests/domestic-delivery.test.ts`
- **基础画像**：`161 lines` | 国内招聘平台（BOSS/51Job/猎聘）半自动投递计划状态机 (`createDeliveryPlan`、`transitionDelivery`、材料不可变快照、结果不明防重发与机会库 CAS 并发保护) 单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/opportunities/domestic-delivery.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `domestic-delivery.test.ts:151-161`：**严重全局 `localStorage` 泄漏与残缺桩**！第 `153` 行直接执行 `Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: ..., setItem: ... } })`，既未实现标准 `Storage` 接口的 `removeItem` / `clear` / `key` / `length`，又**完全没有 `try/finally` 或 `afterEach` 还原 `globalThis.localStorage`**，同 worker 后续运行的测试若读取 `globalThis.localStorage.clear()` 将直接抛 `TypeError`！
  - `domestic-delivery.test.ts:17-20`：业务与测试硬编码仅允许中国三家招聘域名（`zhipin.com`、`51job.com`、`liepin.com`），未抽象通用外部投递渠道注册协议。
- **更优替代方案**：立即在 `151-161` 用 `try/finally` 还原原始 `localStorage` 描述符，并提供完整内存 `Storage` 实现。

### `apps/web/tests/domestic-network-route.test.tsx`
- **基础画像**：`118 lines` | 国内招聘平台独立代理分流脚本 `scripts/domestic-route.ps1` 规则模板审计、`resolveNetworkRoute` 域名防伪装优先级及独立 HTTP `CONNECT` 失败不回退测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名失真 + 前后端混合**。无任何 JSX/DOM 却命名为 `.test.tsx`；测试对象为根脚本 `scripts/domestic-route.ps1` 与 `apps/web/server/network-proxy.ts`，应改为 `apps/web/tests/server/domestic-network-route.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `domestic-network-route.test.tsx:13-18`：**通过正则硬抠 PowerShell 脚本源码 here-string**（`/function Write-Configuration\([\s\S]*?\$text = @"\r?\n([\s\S]*?)\r?\n"@/`）提取代理规则，若 PowerShell 脚本将规则抽为常量或外部 YAML 模板即刻断裂。
  - `domestic-network-route.test.tsx:45-53`：硬编码 51Job 当前阿里云验证码租户哈希子域名（如 `93bc86fc5f88a01515ccdf7ea6192e9f.captcha-pro-open.aliyuncs.com`），属于高易变第三方实例标识。
- **更优替代方案**：将代理白名单主机抽离为独立 JSON/YAML 配置文件，由 `domestic-route.ps1` 与单测共同读取校验；重命名为 `.test.ts`。

### `apps/web/tests/dynamic-island-redesign.test.tsx`
- **基础画像**：`437 lines` | 桌面顶栏灵动岛 `DynamicIsland` 及分析引擎（额度摘要、供应商筛选隔离、18 日费用柱状图、22 周 Token 热力图、钉住防误关与 Antigravity 2.0 Bento《浮士德》折算）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/desktop/island/dynamic-island-redesign.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `dynamic-island-redesign.test.tsx:10-24,37-58,108-111`：**全量 `globalThis` 覆写零还原泄漏**！第 `10-24` 行在模块顶层直接覆写 `globalThis` 的 `window`、`document`、`navigator`、`localStorage`、`HTMLElement`、`requestAnimationFrame` 等 12 个全局属性（甚至未保存原始描述符！），第 `37` 行又挂载 `globalThis.__islandRedesignStatus`，而第 `108-111` 行 `after()` 仅调用了 `hooks.deregister()` 与 `dom.happyDOM.abort()`，**使已销毁的 HappyDOM 引用永久残留在 `globalThis` 上**！
- **更优替代方案**：保存全部 `originals` 属性描述符并在 `after()` 中完整还原及 `Reflect.deleteProperty(globalThis, "__islandRedesignStatus")`。

### `apps/web/tests/editor-follow.test.tsx`
- **基础画像**：`35 lines` | 简历编辑器滚动阅读线目标锚点选择算法 `selectEditorFollowTarget` 纯函数测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：零 JSX、零 DOM，纯数值区间几何测试，误用 `.test.tsx` 扩展名；应改为 `apps/web/tests/resume/editor-follow.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 纯函数断言清晰，无外部副作用。
  - `editor-follow.test.tsx:5-35`：缺少多个同深度子锚点边界重叠或 `height < 0` / `NaN` 异常矩形输入的防御性断言。
- **更优替代方案**：重命名为 `.test.ts` 并补充退化几何输入断言。

### `apps/web/tests/editor-ui-locale.test.tsx`
- **基础画像**：`282 lines` | 简历工作台组件群（`FactEditor`、`ResumeDesignPanel`、`ResumePreview`、`IssuesPanel`、`ImportSourceReview`、`VersionHistoryPanel`）在中英文 UI 切换下界面文案国际化与用户原始简历数据零篡改隔离测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/resume/editor-ui-locale.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `editor-ui-locale.test.tsx:243-246,268`：**固化了英文界面强制锁死北京时间的国际化缺陷**！测试标题直接写明 `"English history timestamps still use Beijing time"`，断言 `"2026-10-17T20:10:30.000Z"` 在 `"en"` locale 下格式化为 `/18\/10\/2026, 04:10:30/`（东八区 `+08:00`），导致非中国时区用户在英文界面看到的版本保存时间与本机系统时钟相差数小时。
- **更优替代方案**：让 `formatVersionTime(iso, locale, timeZone?)` 默认遵循宿主运行时 `Intl.DateTimeFormat` 时区，测试显式传入 `timeZone: "UTC"` 与 `timeZone: "Asia/Shanghai"` 双组断言。

### `apps/web/tests/experience-refine-http.test.ts`
- **基础画像**：`35 lines` | `createExperienceRefineTaskClient` 对接真实 `agent-host` HTTP 服务的两轮补充追问、同一任务/适配器复用、原文/底座变更冲突拦截与未登录阻断集成测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与 `coach-guidance-http.test.ts`、`free-chat-http.test.ts` 相同，第 `8-10` 行跨应用穿透引用 `../../agent-host/src/server` 与 `../../agent-host/tests/fixtures/*`，应迁入跨应用集成测试目录。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `experience-refine-http.test.ts:15-34`：严重单行代码压缩（第 `19-25` 行单行超过 350~500 字符、挤入多个异步闭包与断言），可读性与失败排障体验差。
- **更优替代方案**：迁入 `tests/integration/` 并用标准多行排版展开。

### `apps/web/tests/fact-editor-scroll-perf.test.tsx`
- **基础画像**：`574 lines` | 简历编辑器与全站滚动性能回归测试（CSS 合成层不透明性、快速滑动防抖节流与折叠锚点免测量、`ResumePreview` 属性幂等更新、滚动期间暂停动态视频壁纸零重渲染、`ResumeTemplatePicker` 滚动悬停抑制） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：混合了跨 9 个全局样式表的静态正则审计与 4 个不同组件（`FactEditor`、`ResumePreview`、`DesktopShell`、`ResumeTemplatePicker`）的滚动行为单测，应拆入 `apps/web/tests/perf/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `fact-editor-scroll-perf.test.tsx:473-477`：**极其隐蔽的正则 `.input` 误用与静默假通过 Bug**！
    ```ts
    const transparentRule = desktopCss.match(/background:\s*transparent\s*!important\s*;/)?.input ?? "";
    assert.doesNotMatch(
      transparentRule.slice(transparentRule.indexOf("Keep non-scrolling layout wrappers transparent")),
      /\.opportunity-workspace|\.knowledge-hub-workspace|\.learning-path-workspace|\.growth-journey-workspace/,
    );
    ```
    1. `RegExpMatchArray.input` 返回的不是匹配到的那条 CSS 规则，而是**整份 `desktop.css` 原文**！
    2. 一旦注释 `"Keep non-scrolling layout wrappers transparent"` 被修改或删除，`indexOf(...)` 返回 `-1`，`transparentRule.slice(-1)` 仅截取文件末尾最后 1 个字符（`"\n"` 或 `"}"`），`assert.doesNotMatch` **100% 永远假通过**！反之若注释存在，`.slice(indexOf(...))` 会一直扫描到文件末尾数千行，后续任何位置只要提及这 4 个类名（哪怕在注释或其他选择器里）都会误报失败！
  - `fact-editor-scroll-perf.test.tsx:77-87,89-155,449-509`：用不支持嵌套花括号的简易正则 `/([^{}]+)\{([^{}]*)\}/g` 解析 **9 个 CSS 源文件**，遇到 `@media` 包裹时会将 `@media (...) { .selector` 误切为同一个 selector 头。
  - `fact-editor-scroll-perf.test.tsx:230,240,250,253,408,410,426,552,564,566`：共 19 次真实墙钟 `delay(...)` 睡眠（累计 `~1,255ms`），对 `30ms` rAF 窗口 vs `140ms` settle 窗口 (`253`) 做真实墙钟竞速断言，在慢速 CI 机器上极易越过 140ms 阈值产生偶发抖动。
- **更优替代方案**：修复 `473-477` 假通过缺陷并改用 CSS AST（如 PostCSS / LightningCSS 或 `static-perf-guard.mjs`）校验样式不变量；将 19 处 `delay()` 全部迁移至确定性 `mock.timers`。

### `apps/web/tests/first-run-guide-theme.test.ts`
- **基础画像**：`64 lines` | 使用真实无头浏览器（`playwright-core` 启动系统 Chrome/Edge）验证新手引导 SVG 聚光灯镂空在全部工作区主题亮/暗模式下保持透明背景，且不破坏普通 `<dialog>` 主题着色 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**在单元测试运行器中直接拉起真实系统 Chrome/Edge 进程**！应移至 `tests/browser/` 或 Playwright 视觉/样式套件（如 `pnpm test:golden` / `pnpm test:visual`），不应混在纯 Node 并发 `pnpm test:unit` 中。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `first-run-guide-theme.test.ts:15`：`chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" })` 硬依赖宿主机预装商业发行版 Google Chrome（macOS/Linux）或 Edge（Windows）；在仅安装了开源 Chromium / Playwright bundled browser 的 Linux 开发机或容器环境中运行 `pnpm test:unit` 会直接崩溃报错！
  - `first-run-guide-theme.test.ts:10-14`：仅手工拼接注入了 `first-run-guide.css`、`theme.css`、`workspace-theme.css` 3 个文件，未按 `src/main.tsx:13-26` 的真实加载顺序包含 `tokens.css` 与 `primitives.css`（因此第 `54` 行不得不为 `theme.id === "atelier"` 写特判跳过普通弹窗断言！）。
- **更优替代方案**：允许回退到 Playwright 标准 `chromium.launch({ headless: true })`（无 `channel: "chrome"` 死锁），并移出纯 Node 单测队列至浏览器契约测试层。

### `apps/web/tests/first-run-guide.test.tsx`
- **基础画像**：`149 lines` | 新手引导 `FirstRunGuide` 存储容错、8 步双语文案、视口钳制定位 (`placeGuide`)、700ms 自动弹出抑制（编辑态/已有弹窗）、键盘焦点环绕与系统 `prefers-reduced-motion` 优先级测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/components/guide/first-run-guide.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `first-run-guide.test.tsx:64,71,80,85,90,145`：**5 次调用 `waitForAutoOpen()` 真实墙钟睡眠 `700ms`，单文件空等 `3,500ms`（3.5 秒）**！若 `FirstRunGuide` 的自动延迟定时器在负载高时晚于 700ms 触发，第 `71,145` 行会直接偶发失败。
  - `first-run-guide.test.tsx:7,67`：`registerHooks(...)` 未保存句柄且未在 `after()` 中 `deregister()`，`dom.happyDOM.abort()` 未 `await`。
- **更优替代方案**：使用 `mock.timers` 将 `3,500ms` 硬等待缩减为 `0ms` 确定性 `tick(700)`；补齐 `hooks.deregister()`。

### `apps/web/tests/free-chat-http.test.ts`
- **基础画像**：`30 lines` | `createFreeChatTaskClient` 与真实 `agent-host` HTTP 内核完成同一任务下两轮带图片附件对话、单适配器复用与幂等只读重连集成测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：第 `8-10` 行跨应用穿透导入 `../../agent-host/src/server` 与 `../../agent-host/tests/fixtures/*`，应归入 `tests/integration/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `free-chat-http.test.ts:14-30`：全文件高度单行压缩（第 `18-19`、`22-29` 行每行塞入 4~7 条语句），不利于代码审查与报错定位。
- **更优替代方案**：迁入 `tests/integration/` 并抽取与 `coach-guidance-http.test.ts`、`experience-refine-http.test.ts` 共用的 `withTestAgentHostServer()` 辅助夹具。


### `apps/web/tests/genie-minimize-engine.test.ts`
- **基础画像**：`899 lines`（**超 600 行巨型测试文件 #4**）| macOS 神奇效果（Genie）窗口最小化网格变形数学曲线、DOM-to-Canvas 纹理捕获及 WebGL/2D Canvas 降级动画叠加层测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：纯二维/三维网格几何数学、DOM 光栅化纹理采集与 React `GenieMinimizeOverlay` 生命周期混杂于同一 `.test.ts` 文件（第 `677-899` 行通过 `React.createElement` 渲染组件）。
- **巨型测试文件拆分方案（899L → 3 个独立文件）**：
  1. `apps/web/tests/desktop/minimize/genie-mesh-math.test.ts`（迁入第 `144-451` 行，目标 `~310 lines`）：纯函数网格细分、Bezier 漏斗包络连续性与反向展开对称性单测（零 HappyDOM 启动开销）。
  2. `apps/web/tests/desktop/minimize/capture-window-texture.test.ts`（迁入第 `68-127,453-675` 行，目标 `~280 lines`）：窗口 DOM 快照光栅化、子 Canvas 合成、跨域图像污染容错与空尺寸防护测试。
  3. `apps/web/tests/desktop/minimize/genie-minimize-overlay.test.tsx`（迁入第 `677-899` 行，目标 `~240 lines`）：WebGL 上下文丢失回退 Canvas 2D、`prefers-reduced-motion` 短路与 `onComplete` 帧步进生命周期测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `genie-minimize-engine.test.ts:435-436`：**对 GLSL 着色器源码字符串做正则语法断言**。通过正则匹配 `VERTEX_SHADER_SRC` 字符串中的变量名与公式片段，而非在受控 WebGL/软件桩或编译校验器中验证 attribute/uniform 绑定契约。
  - `genie-minimize-engine.test.ts:42-66`：在模块顶层无条件实例化 HappyDOM 并覆写 `globalThis`（含 `HTMLCanvasElement.prototype.getContext` 桩），使前半段占 300+ 行的纯数学单测也被迫承担 HappyDOM 全局污染。
  - `genie-minimize-engine.test.ts:137`：`after()` 钩子调用 `dom.happyDOM.abort()` 但未 `await dom.happyDOM.close()`，可能遗留未决异步微任务句柄。
- **更优替代方案**：按上述三文件方案拆分，将纯数学层彻底脱离 HappyDOM，并在 overlay/texture 测试中使用带 `await dom.happyDOM.close()` 的局部环境夹具。

### `apps/web/tests/global-mobile-adaptation.test.tsx`
- **基础画像**：`281 lines` | 移动端视口适配、汉堡抽屉导航、底部 Tab 切换与触控热区可达性测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/responsive/global-mobile-adaptation.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `global-mobile-adaptation.test.tsx:10-14,121-162`：**CSS 空桩 + `readFile` 源码正则断言导致“假响应式验证”**。第 `10-14` 行通过 `registerHooks` 将所有 `.css` 导入替换为空模块 `export {};`，导致 HappyDOM 中没有任何真实样式生效；随后第 `121-162` 行用 3 个纯 `readFile` 正则测试直接扫描 `../index.html`、`../src/main.tsx`、`../src/styles/global-mobile.css` 与 `../src/components/autopilot-studio.css` 的文本（如 `@media (max-width: 768px)`、`env(safe-area-inset-bottom)`），而第 `164-281` 行虽然把 `dom.innerWidth` 设为 `375`、`dom.innerHeight` 设为 `812`，却完全无法检测真实 CSS 媒体查询下的横向溢出、遮挡或 `44px` 触控尺寸。
  - `global-mobile-adaptation.test.tsx:7`：导入 `"fake-indexeddb/auto"` 永久污染当前 worker 进程的全局 IndexedDB。
  - `global-mobile-adaptation.test.tsx:114`：`after()` 调用 `dom.happyDOM.abort()` 未 `await` 关闭。
- **更优替代方案**：保留第 `164-281` 行中基于 `matchMedia` 状态驱动的抽屉开合交互单测，删除第 `121-162` 行 CSS 文本正则扫描，改由 Playwright 真实 `375×812` 视口测量 `scrollWidth <= clientWidth` 与按钮 `getBoundingClientRect()`。

### `apps/web/tests/harvest-checkpoint-queue.test.ts`
- **基础画像**：`391 lines` | 职位采集流水线断点续传队列（幂等入队、崩溃恢复、已完成分片跳过与失败重试）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与 `harvest-*` 系列共 12 个文件平铺在根级 `tests/`，应统一归入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-checkpoint-queue.test.ts:57,69`：使用 `as unknown as Client` 与 `as never` 绕过采集客户端完整接口契约（且因 `tests/` 未纳入 `tsc`，上游 `Client` 签名变更不会报错）。
  - `harvest-checkpoint-queue.test.ts:353-371`：内联手写 20 行内存版 `JournalStorage` 桩代码，与 `harvest-pipeline-checkpoint.test.ts:417-436` 等文件重复拷贝。
  - `harvest-checkpoint-queue.test.ts:12-21`：默认夹具写死 `liepin` / `"猎聘"` 平台标识。
- **更优替代方案**：在 `tests/atlas/harvest/helpers/in-memory-journal-storage.ts` 抽取类型完备的内存 `JournalStorage` 与类型安全的 Fake `HarvestSourceClient`。

### `apps/web/tests/harvest-index-revision.test.ts`
- **基础画像**：`27 lines` | `indexRevision()` 请求 `/api/v1/enrichment/status` 解析版本号及非法值（负数、字符串、超 `MAX_SAFE_INTEGER`）fail-closed 校验单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：微型单点纯逻辑测试，应并入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-index-revision.test.ts:8-19,23-26`：手动覆写 `globalThis.fetch` 并在 `finally` 还原，若新增用例遗漏 `try/finally` 易引发跨测试泄漏；改用 `t.mock.method(globalThis, "fetch", ...)` 更稳健。
- **更优替代方案**：迁入 `tests/atlas/harvest/harvest-index-revision.test.ts` 并统一采用 `t.mock.method` 拦截 `fetch`。

### `apps/web/tests/harvest-issue-presentation.test.ts`
- **基础画像**：`323 lines` | 采集异常与阻断状态的用户文案映射、敏感凭据（Token/Cookie/Authorization/代理密码）脱敏展示单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-issue-presentation.test.ts:29-36,40-45,54-58`：**全中文硬编码文案断言且缺失英文 locale 覆盖**。所有用例均绑定 `51JOB`、`猎聘`、`BOSS直聘` 平台名并正则断言中文提示词，对开源国际桌面 Agent OS 所需的 `"en"` 语言分支与通用平台适配器（LinkedIn/Indeed/Greenhouse 等）0 覆盖。
  - 亮点肯定：第 `206-235,290-302` 行对 URL 查询参数密钥、Bearer Token 与代理 Basic Auth 口令的红线脱敏断言扎实。
- **更优替代方案**：将错误呈现层解耦为结构化 `issueCode + params` 与 i18n 文案字典，单测同时覆盖 `zh-CN` 与 `en-US` 及国际招聘源。

### `apps/web/tests/harvest-journal.test.ts`
- **基础画像**：`703 lines`（**超 600 行巨型测试文件 #5**）| 采集日志 IndexedDB 持久化、Web Locks 跨标签页租约互斥、旧版 schema 迁移、TTL 过期清理与损坏记录容错测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：把浏览器 `navigator.locks` 租约协调、IndexedDB 版本升级迁移与日志 CRUD 状态机塞进同一 703 行文件中。
- **巨型测试文件拆分方案（703L → 3 个独立文件）**：
  1. `apps/web/tests/atlas/harvest/harvest-connection-and-lease.test.ts`（迁入第 `100-161,607-634` 行，目标 `~160 lines`）：Web Locks API 跨标签页互斥租约、锁不可用回退与连接关闭竞争测试。
  2. `apps/web/tests/atlas/harvest/harvest-journal-idb-migration.test.ts`（迁入第 `195-210,299-383` 行，目标 `~150 lines`）：IndexedDB schema 升级、历史脏记录清洗与数据库损坏重建测试。
  3. `apps/web/tests/atlas/harvest/harvest-journal-store.test.ts`（迁入第 `9-99,163-194,212-297,385-605,636-703` 行，目标 `~400 lines`）：采集批次生命周期 CRUD、checkpoint 推进与 `mock.timers` TTL 回收测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-journal.test.ts:113-119`：`afterEach` 生命周期钩子写在文件中部（前两个 `test()` 之后），阅读与维护时极易误判其作用范围。
  - `harvest-journal.test.ts:124-131,146-150,608,622-626`：**粗暴替换整个 `globalThis.navigator` 对象**。使用 `Object.defineProperty(globalThis, "navigator", { value: { locks: ... } })` 甚至 `{ value: {} }` 抹掉了 `navigator.userAgent`、`navigator.language`、`navigator.clipboard` 等全部标准属性，造成严重的全局宿主环境失真。
  - 亮点肯定：第 `300,345,363` 行按用例实例化独立 `new IDBFactory()`（避免 `"fake-indexeddb/auto"` 全局污染），第 `582,662,696` 行规范使用 `mock.timers`。
- **更优替代方案**：按三文件拆分后，通过向 `createHarvestJournal({ locks, indexedDB })` 显式注入依赖替代篡改 `globalThis.navigator`。

### `apps/web/tests/harvest-pipeline-cas-retry.test.ts`
- **基础画像**：`175 lines` | 采集落库遇到版本冲突（409 CAS mismatch）时的自动拉取最新 revision 并重试合并测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：跨应用导入后端服务内部模块，属于前后端契约集成测试，应迁入 `apps/web/tests/atlas/harvest/` 或提升至 workspace 级契约测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-pipeline-cas-retry.test.ts:4-6`：**跨应用越界直接导入私有源码**。直接相对路径导入 `../../job-service/src/repository`、`../../job-service/src/reviewed-cards` 与 `../../job-service/src/projection`，破坏了 monorepo `apps/web` 与 `apps/job-service` 的包边界。
  - `harvest-pipeline-cas-retry.test.ts:55,91,121,136,152,172`：6 处使用 `as unknown as Client` 或 `{} as Client` 强转残缺桩对象。
- **更优替代方案**：将共享数据结构与客户端契约下沉至 `@better-me/core` 或专用契约包，消除 `../../job-service/src/*` 跨应用源码直连。

### `apps/web/tests/harvest-pipeline-checkpoint.test.ts`
- **基础画像**：`513 lines` | 多平台多关键词采集流水线分片 checkpoint 持久化、中断恢复与跳过已完成页单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：接近 600 行阈值，应迁入 `apps/web/tests/atlas/harvest/` 并与共享夹具解耦。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-pipeline-checkpoint.test.ts:417-436`：第 3 次重复粘贴内存 `JournalStorage` 实现（与 `harvest-checkpoint-queue.test.ts:353-371` 重复）。
  - `harvest-pipeline-checkpoint.test.ts:50`：`as unknown as Client` 类型擦除强转。
  - `harvest-pipeline-checkpoint.test.ts:12-22,67,99-100`：全量夹具硬编码国内四大招聘平台（`猎聘`、`51JOB`、`BOSS直聘`、`智联招聘`）与上海浦东行政代码 `310115`。
- **更优替代方案**：复用统一的 `createInMemoryJournalStorage()` 辅助模块，补充跨国/多语言 provider 恢复用例。

### `apps/web/tests/harvest-pipeline-commit-summary.test.ts`
- **基础画像**：`205 lines` | 采集提交回执汇总（新增职位、重复合并、失败跳过计数）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-pipeline-commit-summary.test.ts:50-55,84-89,123-128,169,184-185`：**残缺回执 Mock 被 `as unknown as SourceClient` 掩盖**。5 处桩函数返回的 `HarvestImportReceipt` 漏掉了真实接口必填的 `ok`、`snapshotIds`、`newListings` 等字段；由于 `apps/web/tsconfig.json:24` 未覆盖 `tests/`，该契约漂移在 `pnpm typecheck` 中完全隐形。
- **更优替代方案**：提供带完整默认值的工厂函数 `makeImportReceipt(overrides?: Partial<HarvestImportReceipt>): HarvestImportReceipt`，杜绝 `as unknown as SourceClient`。

### `apps/web/tests/harvest-pipeline-live-merge.test.ts`
- **基础画像**：`203 lines` | 采集中途实时流式卡片去重合并、乐观展示与最终持久化修订对齐单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-pipeline-live-merge.test.ts:11`：**脆弱的非法 ISO 时间戳拼接隐患**。`capturedAt: \`2026-10-26T00:00:0${keyword.length}Z\`` 假定 `keyword.length < 10`；一旦传入长度 `>= 10` 的英文关键词（如 `"typescript"` 长度 10），即生成非法 ISO 字符串 `"2026-10-26T00:00:010Z"` 导致 `Date.parse` 返回 `NaN`。
  - `harvest-pipeline-live-merge.test.ts:142,192`：两处传入 `client: {} as never` 绕过类型约束。
- **更优替代方案**：将第 `11` 行改为 `new Date(Date.UTC(2026, 9, 26, 0, 0, keyword.length)).toISOString()`，并用类型完备的 Null Client 桩替代 `{} as never`。

### `apps/web/tests/harvest-pipeline-streaming.test.ts`
- **基础画像**：`440 lines` | 流式职位采集进度推送、并发背压、中途取消与部分批次失败隔离测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-pipeline-streaming.test.ts:27,57,122,171,201,218,243,284,306,328,348,373,429`：全文件高达 **13 处 `as unknown as Client` 强转**，各用例各自拼凑残缺客户端方法与回执结构。
  - `harvest-pipeline-streaming.test.ts:17,44,62,86,409`：夹具全部写死中文招聘站点及上海浦东地域参数。
  - 亮点肯定：第 `219,307` 行使用 `deferred()` 与显式注入的 `now` 时钟，无真实 `setTimeout` 睡眠。
- **更优替代方案**：提炼 `createFakeHarvestClient(handlers)` 类型安全测试替身，统一替换 13 处 `as unknown as Client`。

### `apps/web/tests/harvest-recovery-controller.test.ts`
- **基础画像**：`151 lines` | 未完成采集任务的启动期探测、恢复执行、放弃清理与并发重入防护控制器单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：纯状态控制器测试，应归入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 整体使用 `deferred()` 控制异步时序，无定时器和 DOM 泄漏；仅第 `50` 行夹具硬编码 `BOSS` 平台常量。
- **更优替代方案**：迁入 `tests/atlas/harvest/harvest-recovery-controller.test.ts`。

### `apps/web/tests/harvest-recovery-hook.test.tsx`
- **基础画像**：`192 lines` | React `useHarvestRecovery` Hook 的挂载探测、用户确认恢复/忽略及卸载竞态测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-recovery-hook.test.tsx:23-28`：**极脆弱的 `registerHooks` 相对路径字符串劫持**。通过 `if (specifier === "./harvest-journal")` 精确匹配被测模块内部的相对导入写法（若生产代码改为 `"./harvest-journal.ts"` 或路径别名 `@/lib/harvest-journal`，Hook 劫持立即静默失效并回落到真实 IndexedDB），且将假模块编码为内联 `data:text/javascript,...` URL 读写 `globalThis.__harvestRecoveryHookIO` 全局后门。
  - `harvest-recovery-hook.test.tsx:99`：`after()` 调用同步 `dom.happyDOM.abort()` 而非 `await dom.happyDOM.close()`，且未调用 `hooks.deregister()`。
- **更优替代方案**：让 `useHarvestRecovery(journal = defaultHarvestJournal)` 支持可选依赖参数或 React Context 注入，彻底删除 `registerHooks` `data:text/javascript` 与 `globalThis.__harvestRecoveryHookIO` 黑魔法。

### `apps/web/tests/harvest-scope.test.ts`
- **基础画像**：`86 lines` | 采集职位地域范围过滤（全国、省、市、区县匹配与标题地名提取）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/harvest/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `harvest-scope.test.ts:46,63`：两处使用 `as Parameters<typeof matchesHarvestScope>[1]` 强转部分夹具对象。
  - `harvest-scope.test.ts:70-86`：仅测试猎聘中文标题前缀 `【上海-静安区】` 的地名解析，缺乏英文/国际地点格式（如 `"San Francisco, CA (Hybrid)"`、`"London, UK"`）的范围匹配测试。
- **更优替代方案**：补齐国际化城市/远程办公（Remote/Hybrid）地点解析契约用例。

### `apps/web/tests/highlight-color-ui.test.tsx`
- **基础画像**：`312 lines` | 简历与编辑器高亮色板选择、自定义色值应用、清除高亮与无障碍焦点属性交互测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于编辑器 UI 组件测试，应归入 `apps/web/tests/components/editor/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `highlight-color-ui.test.tsx:9`：挂载 HappyDOM 全局对象时未导出 `MouseEvent`、`KeyboardEvent`、`PointerEvent`、`FocusEvent` 等事件构造器，与共享 DOM 环境存在细微漂移。
  - 亮点肯定：全部采用真实组件渲染与 DOM 事件行为断言，无源码正则扫描，且第 `82` 行规范 `await dom.happyDOM.close()`。
- **更优替代方案**：改用统一的 `withHappyDom()` 测试夹具并迁入 `tests/components/editor/`。

### `apps/web/tests/identity-boundary.test.ts`
- **基础画像**：`187 lines` | 多租户/多账号身份边界隔离（`ownedFetch` 凭据绑定、`privateStorage` 命名空间隔离、`ownerDatabase` IndexedDB 隔离及账号切换时 SSE 流立即熔断）测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于核心安全与多身份隔离测试，应归入 `apps/web/tests/security/` 或 `apps/web/tests/auth/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `identity-boundary.test.ts:20`：`after()` 调用 `dom.happyDOM.abort()` 未 `await dom.happyDOM.close()`，也未还原写到 `globalThis` 上的宿主属性。
  - `identity-boundary.test.ts:140`：使用实时 `new Date().toISOString()` 生成会话时间戳。
- **更优替代方案**：补齐 `globalThis` 属性描述符还原与 `await dom.happyDOM.close()`，固定测试时钟常量。

### `apps/web/tests/identity-gate.test.tsx`
- **基础画像**：`139 lines` | 工作区启动门禁 `WorkspaceBoot` 的身份加载态、未授权拦截与进入主界面过渡测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/auth/identity-gate.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `identity-gate.test.tsx:60`：**硬编码 1.85 秒真实挂钟睡眠（`await new Promise((resolve) => setTimeout(resolve, 1850))`）**！仅为了等待 `WorkspaceBoot` 启动动画定时器走完就让单测空等近 2 秒，严重拖慢 CI 分片耗时且在高负载机器上存在抖动风险。
  - `identity-gate.test.tsx:75-80`：`after()` 钩子被放置在文件中部（两个 `test()` 之间），缺失 `afterEach` 卸载与 DOM 清理，且使用未 `await` 的 `dom.happyDOM.abort()`。
- **更优替代方案**：使用 `node:test` 的 `mock.timers.enable({ apis: ["setTimeout"] })` 配合 `mock.timers.tick(1850)` 将 1.85s 真实等待降至 `<5ms`，并补齐 `afterEach` root unmount。

### `apps/web/tests/import-source.test.tsx`
- **基础画像**：`37 lines` | `ImportSourceReview` 组件的导入来源摘要渲染基础单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/components/import-source.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `import-source.test.tsx:7`：导入路径写成 `../src/components/ImportSourceReview.js`（`.js` 扩展名混用，仓库其余测试多为 `.tsx` 或无扩展名），仅靠 `tsx` 宽松解析放行。
  - `import-source.test.tsx:10,32`：直接调用 `createDemoFactBase()` 生成含实时系统时钟的演示夹具。
- **更优替代方案**：统一源码导入扩展名规范并为 `createDemoFactBase({ now })` 传入固定时间种子。

### `apps/web/tests/iphone-mirror-window.test.tsx`
- **基础画像**：`2733 lines`（**超 600 行巨型测试文件 #6 — Batch 10A 最大单文件**）| 桌面手机镜像窗口 `IPhoneMirrorWindow` 全栈大杂烩单测，涵盖 H.264/JPEG 帧流解码器、iOS Continuity 画面流与生命周期、Android `scrcpy` / USB 降级引导、单窗口锚点坐标标定、触控/滚轮/拖拽手势隔离及源码/CSS 正则扫描 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：2,733 行横跨底层二进制流解码器、跨平台设备连接状态机、窗口锚点几何学与指针事件隔离，且内部复制粘贴了 **9 段几乎一模一样的 45+ 行 `hostStatus` + `globalThis.fetch` 路由桩代码**（位于第 `513-565`、`765-828`、`1062-1118`、`1157-1198`、`1457-1516`、`1703-1752`、`1923-1975`、`2154-2214`、`2382-2428` 行，仅状态字段微调就膨胀出 450+ 行冗余噪音）。
- **巨型测试文件拆分方案（2733L → 1 个共享夹具 + 5 个职责专一测试文件，合计压降至 ~2,010L）**：
  1. `apps/web/tests/desktop/device-mirror/mirror-test-harness.ts`（提炼第 `100-326` 行及 9 处重复的 `createMirrorHostFetchMock(overrides)`，目标 `~210 lines`）：统一管理受控 HappyDOM 挂载、WebCodecs/Canvas/MediaStream 替身与设备宿主机 HTTP 路由桩，直接消除 ~450 行复制粘贴。
  2. `apps/web/tests/services/phone-stream-decoder.test.ts`（迁入第 `356-452,1284-1450` 行，目标 `~280 lines`）：帧包头解析、关键帧等待、解码器背压丢帧与断流恢复纯单测。
  3. `apps/web/tests/desktop/device-mirror/ios-continuity-stream-and-lifecycle.test.tsx`（迁入第 `508-756,1019-1282` 行，目标 `~420 lines`）：macOS iPhone 镜像开启、画面流挂载、剪贴板同步与关闭回收测试。
  4. `apps/web/tests/desktop/device-mirror/android-scrcpy-and-usb-fallback.test.tsx`（迁入第 `758-1017` 行，目标 `~270 lines`）：Android ADB/`scrcpy` 设备枚举、无线配对与 USB 授权引导测试。
  5. `apps/web/tests/desktop/device-mirror/single-window-anchor-calibration.test.tsx`（迁入第 `1452-1697,1918-2143` 行，目标 `~380 lines`）：宿主机镜像窗口跟随、坐标归一化映射与缩放标定测试。
  6. `apps/web/tests/desktop/device-mirror/pointer-wheel-and-drag-isolation.test.tsx`（迁入第 `1699-1916,2145-2733` 行，目标 `~450 lines`）：画布内点击/滑动/滚轮透传与桌面窗口标题栏拖拽隔离测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `iphone-mirror-window.test.tsx:772,982`：**硬编码开发者个人真实设备名 PII**！夹具直接写死 `deviceName: "Feng's iPhone"`（配 `serialSuffix: "9C4E"`），违反开源通用桌面 Agent OS 零个人隐私残留标准，必须替换为合成中性名 `"Test iPhone 16"` / `"ABCD"`。
  - `iphone-mirror-window.test.tsx:454-496`：**脆弱的源码与 CSS 文本 `readFile` 断言**。直接读取 `../src/components/desktop/IPhoneMirrorWindow.tsx` 与 `../src/styles/iphone-mirror.css` 源码做字符串/正则匹配，阻碍正常重构与样式模块化。
  - `iphone-mirror-window.test.tsx:55-64,835-853,875-882,1202-1217`：**原型链与 `navigator` 属性跨用例泄漏**。第 `55-64` 行永久篡改 `dom.HTMLMediaElement.prototype.srcObject`；第 `835-853`、`875-882`、`1202-1217` 行在单个测试内直接改写 `dom.navigator.mediaDevices` 与 `dom.navigator.clipboard` 却未在 `afterEach` 中恢复原始描述符。
  - `iphone-mirror-window.test.tsx:665,1665,1855,1903,2047,2112,2125`：散布 **7 处真实挂钟 `await delay(25)` / `await delay(30)` 睡眠**（累计 ~185ms 空等），且第 `534,553,791` 等多处混用实时 `Date.now()`。
- **更优替代方案**：按上述 6 文件方案拆分并收敛 `createMirrorHostFetchMock`，清除 `"Feng's iPhone"` PII，删除第 `454-496` 行源码扫描，将 7 处 `delay()` 替换为确定性微任务冲刷或虚拟时钟。

### `apps/web/tests/issue-navigation.test.tsx`
- **基础画像**：`65 lines` | 简历诊断问题列表点击跳转目标区块与字段定位纯逻辑单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**文件扩展名误标 `.test.tsx`**——全文件 0 JSX、0 React 渲染、0 DOM API，纯测试数据导航映射函数，应改为 `.test.ts` 并迁入 `apps/web/tests/editor/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `issue-navigation.test.tsx:7,28,39,55`：4 次调用 `createDemoFactBase()` 引入非确定性实时时间戳。
- **更优替代方案**：重命名为 `tests/editor/issue-navigation.test.ts` 并使用静态最小事实库夹具。

### `apps/web/tests/jd-auto-browser-reconnect.test.tsx`
- **基础画像**：`66 lines` | 自动招聘浏览器 CDP 连接断开后的自动重连与陈旧实例丢弃单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标为 `.test.tsx`**（0 JSX、0 DOM），与根级 27 个 `jd-*` 测试共同造成目录拥塞，应改名为 `.test.ts` 并归入 `apps/web/tests/server/jd-browser/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-auto-browser-reconnect.test.tsx:6,11`：夹具绑定 BOSS 直聘移动端链接 `m.zhipin.com`。
- **更优替代方案**：重命名为 `tests/server/jd-browser/jd-auto-browser-reconnect.test.ts`。

### `apps/web/tests/jd-auto-browser-wait.test.tsx`
- **基础画像**：`102 lines` | `../server/jd-extractor.ts` 自动浏览器提取时的动态文本稳定等待与早停策略单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标为 `.test.tsx`**（0 JSX、0 DOM），应重命名为 `apps/web/tests/server/jd-browser/jd-auto-browser-wait.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 亮点肯定：第 `11-21` 行通过自定义 `waitForTimeout` 累加虚拟时钟推进等待预算，零真实睡眠。
- **更优替代方案**：修正扩展名为 `.test.ts` 并迁入 `tests/server/jd-browser/`。

### `apps/web/tests/jd-boss-expand.test.tsx`
- **基础画像**：`221 lines` | `../server/jd-boss-expand.ts` 基于 CDP `DOMSnapshot` 识别 BOSS 职位描述四行折叠与安全边界诊断单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标为 `.test.tsx`**（0 JSX、0 DOM），应重命名为 `apps/web/tests/server/jd-adapters/jd-boss-expand.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 全部基于合成 CDP `DOMSnapshot` 结构化数组断言，无真实网络或挂钟依赖；但平台特化逻辑直接放在 `apps/web/server/` 而非 `@better-me/source-adapters`，导致适配器测试散落在 `apps/web/tests/`。
- **更优替代方案**：修正为 `.test.ts` 并随平台提取适配器一起收拢至 `tests/server/jd-adapters/`（长远下沉至 `packages/source-adapters`）。

### `apps/web/tests/jd-boss-response.test.tsx`
- **基础画像**：`273 lines` | `../server/jd-boss-response.ts` 监听页面同岗接口响应提取完整职位描述与防串岗校验单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标为 `.test.tsx`**（0 JSX、0 DOM），应重命名为 `apps/web/tests/server/jd-adapters/jd-boss-response.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-boss-response.test.tsx:27-35`：使用 `EventEmitter` 手写微型桩并通过 `as unknown as Page` / `Request` / `Response` 强转模拟 Playwright 对象，若 Playwright 事件参数签名调整无法被类型系统捕获。
- **更优替代方案**：提炼统一的 `createMockPlaywrightPage()` 类型化测试辅助器，并改为 `.test.ts` 迁入 `tests/server/jd-adapters/`。

### `apps/web/tests/jd-boss-share-header.test.tsx`
- **基础画像**：`40 lines` | BOSS 分享文本头部（岗位名/薪资/公司）剥离与链接提取协同单测（测 `../server/jd-extractor.ts` 与 `jd-link-parser.ts`） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标为 `.test.tsx`**（0 JSX、0 DOM），应改为 `.test.ts` 并并入 `jd-link-parser.test.ts` 或 `tests/server/jd-adapters/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-boss-share-header.test.tsx:13-17,25,33`：夹具硬编码上海静安办公地址（`上海静安区合成大厦1栋1楼`）。
- **更优替代方案**：并入 `tests/jd/jd-link-parser.test.ts`，消除零碎的 40 行 `.test.tsx` 文件。

### `apps/web/tests/jd-boss-url-normalization.test.ts`
- **基础画像**：`41 lines` | 名义上的 BOSS 分享 URL 规范化测试，**实为 0 生产代码导入的自嗨假测试** | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`，但**生产代码真实覆盖率为 0%**）。
- **目录与职责放置审视**：彻底无效的幽灵测试文件，平白占用测试套件名额并制造“URL 规范化已受保护”的虚假安全感。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-boss-url-normalization.test.ts:1-41`（特别是第 `1-3` 行导入区、第 `12-23` 行本地函数定义与第 `25-40` 行断言）：**P0 级 100% 自引用假单测（Self-Referential Fake Test）**！全文件仅导入 `node:test` 与 `node:assert/strict`，**未导入任何 `src/`、`server/` 或 `@better-me/*` 生产模块**；第 `12-23` 行直接在测试文件内部手写了一个局部函数 `function normalizeBossInput(raw: string)`，然后第 `25-40` 行调用这个局部函数断言它自己的返回值——哪怕生产代码里的 `parseJdShareInput` / `normalizeBossDetailUrl` 被彻底删空或改坏，本测试依然永远 100% 绿灯！
- **更优替代方案**：立即删除文件内的局部 `normalizeBossInput` 实现，改为导入真实生产函数（如 `../src/lib/jd-link-parser.ts` 中的 `parseJdShareInput` 或 `../server/jd-extractor.ts` 的规范化入口）并并入 `jd-link-parser.test.ts`。


### `apps/web/tests/jd-browser-cleanup-ui.test.tsx`
- **基础画像**：`381 lines` | `JdMatchModal` 独立浏览器会话取消、迟到响应清理提示、跨 Tab/卸载重开精确重试、会话续期（+10 分钟）及 Docker 模式引导 UI 集成测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：真正挂载 React 组件的 UI 行为测试，应迁入 `apps/web/tests/components/jd-match/jd-browser-cleanup-ui.test.tsx`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-browser-cleanup-ui.test.tsx:14`：HappyDOM 全局导出仅挂载 `window`、`document`、`navigator`、`localStorage`、`HTMLElement`、`HTMLTextAreaElement`，缺失 `Event`、`CustomEvent`、`MouseEvent`、`KeyboardEvent` 等构造器（第 `50` 行依赖 `new dom.Event(...)` 绕过）。
  - `jd-browser-cleanup-ui.test.tsx:254-258,327-330`：**手写猴子补丁篡改 `globalThis.setTimeout` 与 `Date.now`**。通过判断 `ms > 500_000 && ms <= 600_000` 或 `ms === 50_000 / 15_000` 拦截业务硬编码毫秒数常量，一旦生产代码超时阈值调整（如 15s 改为 20s），`expireOperation` 即变 `undefined` 崩溃，且旁路仍调用 `originalSetTimeout` 创建真实长定时器句柄。
  - `jd-browser-cleanup-ui.test.tsx:22-25,66,71,73,110,124,144,264,333`：全量按钮定位与夹具绑定中文文案与 `"猎聘"` 平台，无英文 locale 回归覆盖。
  - 亮点肯定：第 `94-101` 行 `after()` 完整执行 `css.deregister()`、`await dom.happyDOM.close()` 并还原 `globalThis` 描述符，第 `88-93` 行 `afterEach` 排空 `jdBrowserCleanupTracker`。
- **更优替代方案**：改用 `t.mock.timers.enable({ apis: ["setTimeout", "Date"] })` 替代对毫秒魔数的 `globalThis.setTimeout` 劫持，并用 `data-testid` 或国际化文案键解耦硬编码中文按钮查询。

### `apps/web/tests/jd-browser-cleanup.test.tsx`
- **基础画像**：`139 lines` | `createJdBrowserCleanupTracker` 纯状态追踪器（快照不可变引用、并发 `retry` 合并、外部 `confirm` 防迟到回滚、`subscribe`/`unsubscribe`）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**文件扩展名误标 `.test.tsx`**（0 JSX、0 React、0 DOM），应重命名为 `apps/web/tests/jd/jd-browser-cleanup.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 亮点肯定：全部采用 `deferred()` 精确编排异步交错，快照 `Object.isFrozen` 校验严谨，无任何定时器与全局污染；唯一问题是 `.test.tsx` 扩展名误标与平铺在根级目录。
- **更优替代方案**：重命名为 `.test.ts` 并迁入 `tests/jd/`。

### `apps/web/tests/jd-browser-session-client.test.tsx`
- **基础画像**：`628 lines`（**超 600 行巨型测试文件 #7**）| 前端浏览器会话客户端（`startJdBrowserSession`、`extendJdBrowserSession`、`focusJdBrowserSession`、`readJdBrowserSession`、`inspectJdBrowserSession`、`closeJdBrowserSession`）协议白名单清洗、取消信号隔离与诊断脱敏单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯客户端逻辑单测误标 `.test.tsx`**（全文件 0 JSX、0 React 渲染、0 DOM 节点），且将生命周期 RPC 与庞大的 `inspect` 诊断白名单校验堆叠在同一 628 行文件中。
- **巨型测试文件拆分方案（628L → 2 个 `.test.ts` 文件）**：
  1. `apps/web/tests/jd/session/jd-browser-session-lifecycle-client.test.ts`（迁入第 `8-16,17-103,206-415` 行，目标 `~310 lines`）：会话启动、`requestId` 取消收尾、续期边界、`focus` 激活、正文读取、关闭确认与草稿持久化无凭据污染测试。
  2. `apps/web/tests/jd/session/jd-browser-session-inspect-client.test.ts`（迁入第 `105-204,417-628` 行，目标 `~330 lines`）：`inspectJdBrowserSession` 快照状态机、DNS 主机严格白名单、资源错误去敏、BOSS 折叠诊断提示与解码期取消测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-browser-session-client.test.tsx:10,20-21,38,45-46,292`：多处直接调用实时 `Date.now()` 计算 `expiresAt`，在极端慢速 GC 停顿下可能触碰边界毫秒差。
  - `jd-browser-session-client.test.tsx:19-32,37-57,401-414,418-437`：全部 19 个异步用例逐一手写 `const original = globalThis.fetch` / `globalThis.localStorage = ... as Storage` 样板代码。
  - `jd-browser-session-client.test.tsx:8-12,45,107,154-155,270,292,442`：夹具与诊断提示高度绑定 `猎聘`、`51JOB`、`BOSS直聘` 平台域名及中文折叠文案。
- **更优替代方案**：按上述两文件拆分为 `.test.ts`，使用 `t.mock.method(globalThis, "fetch", ...)` 与固定基准时钟重构。

### `apps/web/tests/jd-browser-session-edge.test.tsx`
- **基础画像**：`522 lines` | 调用 `playwright-core` **启动 5 个真实本地 Chromium / MS Edge 浏览器进程**验证人工接续会话快照取消保留、登录态隔离、iframe/脚本错误计数与主世界 `window.eval` 防伪造测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**严重错位的重型浏览器集成测试且误标 `.test.tsx`**（0 JSX、0 React）。在 `pnpm test:unit` 单元测试阶段连续拉起 5 次真实系统 Chrome/Edge 进程（单测 `timeout` 高达 `25_000ms`～`35_000ms`），不仅极度拖慢单测分片执行，且一旦开发机或 Linux 容器未预装系统级 `chrome` / `msedge` channel（第 `33,136,263,366,447` 行硬编码 `channel: process.platform === "win32" ? "msedge" : "chrome"`），`pnpm test:unit` 将直接崩溃失败！
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-browser-session-edge.test.tsx:16,230-232,498-506`：**真实挂钟轮询与多处 >2 秒硬等待**。第 `16` 行 `setTimeout(resolve, 25)` 真实轮询；第 `230-232` 行与第 `498-506` 行分别在真实浏览器中实测等待空白页与来源不一致回退（`Date.now() - started >= 2_000`，单文件仅这两处就消耗 `>6s` 真实挂钟时间）。
  - `jd-browser-session-edge.test.tsx:50,71,487`：**与实现细节源码字符串强耦合**。测试注入脚本通过 `expression.includes('const unknownLoad=')` 嗅探服务端注入代码内部的局部变量名 `unknownLoad`，生产代码一旦重命名内部变量，测试劫持立即静默失效。
- **更优替代方案**：重命名为 `.e2e.test.ts` 并移出 `scripts/run-unit-tests.mjs`，归入独立的 Playwright 浏览器集成套件（`pnpm test:browser`），且共享单一浏览器实例创建隔离 `BrowserContext` 以将 5 次冷启动开销降为 1 次。

### `apps/web/tests/jd-browser-session.test.tsx`
- **基础画像**：`2291 lines`（**超 600 行巨型测试文件 #8**）| `createBrowserSessionManager` 与 `browserSessionMiddleware` 全量服务端会话编排单测，覆盖搜索与详情租约、平台登录/验证门禁、主文档导航代数提交、资源/弹窗/WebSocket 诊断去敏、HTTP 同源校验与窗口激活互斥 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标 `.test.tsx`**（0 JSX、0 React、0 DOM）！将搜索采集会话、持久浏览器连接池租约恢复、导航提交竞态、诊断脱敏、HTTP 中间件和 OS 窗口焦点控制全部堆砌在单一 2,291 行巨石文件中。
- **巨型测试文件拆分方案（2291L → 1 个共享夹具 + 6 个 `.test.ts` 文件，每文件 ≤480L）**：
  1. `apps/web/tests/server/jd-session/session-test-fixture.ts`（提炼第 `15-118` 行，目标 `~115 lines`）：基于 `EventEmitter` 和受控虚拟时钟的 Playwright `Browser`/`BrowserContext`/`Page` 合成测试底座。
  2. `apps/web/tests/server/jd-session/session-search-and-platform-gates.test.ts`（迁入第 `120-293,866-918,1077-1148,1946-1982` 行，目标 `~380 lines`）：智联/BOSS/猎聘/LinkedIn 搜索与详情门禁（游客折叠、中转页保留、空结果与时间预算）。
  3. `apps/web/tests/server/jd-session/session-lease-pool-recovery.test.ts`（迁入第 `522-803` 行，目标 `~295 lines`）：持久平台 Context 租约复用、取消迟到获取释放、`retryEnded` 精确恢复与并发 `close`/`closeAll` 排空。
  4. `apps/web/tests/server/jd-session/session-lifecycle-and-routing.test.ts`（迁入第 `295-520,851-864,1984-2105` 行，目标 `~430 lines`）：`isActive` 同步探活、读取取消/超时保活、TTL/外部关窗清理及逐资源/弹窗/WebSocket 路由拦截。
  5. `apps/web/tests/server/jd-session/session-navigation-and-commit-stability.test.ts`（迁入第 `920-1075,1203-1576` 行，目标 `~480 lines`）：`about:blank` 恢复、同文档 A→B→A 稳定计时重置、主文档响应未提交防读旧 DOM 与 `ERR_ABORTED` 恢复。
  6. `apps/web/tests/server/jd-session/session-inspect-diagnostics.test.ts`（迁入第 `1150-1201,1578-1944` 行，目标 `~430 lines`）：`pageerror` 封顶计数、30 条主机级资源错误分类、主文档请求代数计数与 `inspect`/`read` 互斥锁。
  7. `apps/web/tests/server/jd-session/session-http-and-focus.test.ts`（迁入第 `805-849,2107-2291` 行，目标 `~245 lines`）：`browserSessionMiddleware` 严格本机 `Origin`/`Host` 403 防护、`stop-browser` 降级回收与 `focus` (`bringToFront`) 激活状态机。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-browser-session.test.tsx:23,41-42,58,89,539,1305,1648,1762,1813,1849,1996`：密集使用 `EventEmitter` 手写部分方法并配合 20+ 处 `as unknown as Browser/Page/Frame/Route/Request/Response` 强转；一旦 Playwright 升级或被测代码调用未桩化的标准 Page 方法即在运行时抛 `TypeError`。
  - `jd-browser-session.test.tsx:488`：断言浏览器 Context 必须写死 `{ locale: "zh-CN" }`，限制了国际化多区域招聘源采集能力。
  - `jd-browser-session.test.tsx:326`：夹具直接写死特定阿里云验证码租户子域名哈希 `93bc86fc5f88a01515ccdf7ea6192e9f-verify.captcha-pro-open.aliyuncs.com`。
  - 亮点肯定：`fixture()`（第 `30,39,92-95` 行）统一注入虚拟时钟 `clock` 与可控 `timers` 表，2,291 行测试实现零真实挂钟睡眠。
- **更优替代方案**：按上述 7 文件方案拆分为 `.test.ts`，并将浏览器 Context `locale` 改为随目标平台/用户配置动态派生而非硬编码 `"zh-CN"`。

### `apps/web/tests/jd-browser-snapshot.test.tsx`
- **基础画像**：`73 lines` | `validateBrowserSnapshot` 与 `SearchProjectionDiagnosticsSchema` 搜索诊断计数边界及可见办公地址 sidecar 校验单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端 schema 校验单测误标 `.test.tsx`**（0 JSX、0 DOM），应重命名为 `apps/web/tests/server/jd-browser/jd-browser-snapshot.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-browser-snapshot.test.tsx:44-45,57-58,66-69`：**通用快照协议强耦合单一国内招聘网站**。服务端通用浏览器快照 schema 中的 `visibleOfficeDisclosures` 仅允许 `selector === "liepin-work-address"` 与中文标签 `"工作地址"` / `"工作地点"`（显式拒绝 `"boss-work-address"`、`"公司地址"` 及 LinkedIn URL），夹具硬编码 `"上海市浦东新区合成路100号 A座"`。
- **更优替代方案**：重命名为 `.test.ts`，并将平台专属地址披露规则抽象为可注册的 `SourceAdapter` schema 而非写死在核心快照验证器中。

### `apps/web/tests/jd-browser-stop-modes.test.tsx`
- **基础画像**：`84 lines` | 原生猎聘会话管理器、三引擎 `createJobSessionRouter` 与 Vite `jdExtractorPlugin.closeBundle` 中 `"owned-only"` 与 `"explicit"` 停止模式隔离单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标 `.test.tsx`**（0 JSX、0 DOM），应重命名为 `apps/web/tests/server/jd-session/jd-browser-stop-modes.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 亮点肯定：使用 `deferred()` 与 `context.mock.method`（第 `79` 行）干净利落，无定时器或全局残留；仅扩展名 `.test.tsx` 误标。
- **更优替代方案**：改为 `.test.ts` 并迁入 `tests/server/jd-session/`。

### `apps/web/tests/jd-browser.test.tsx`
- **基础画像**：`1119 lines`（**超 600 行巨型测试文件 #9**）| `fetchBrowserJd`、跨平台 HTTPS 资源白名单、登录/验证落地页识别、原生主文档提交与 WAF 竞态防护，以及末尾真实本地 MS Edge 可见快照子测试套件 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端 + 本地 Edge 浏览器集成测试误标 `.test.tsx`**（0 JSX、0 React），且将纯 URL/HTML 谓词单测、合成流控单测与 `timeout: 90_000` 的真实 Edge 进程测试混在同一文件中。
- **巨型测试文件拆分方案（1119L → 4 个 `.test.ts` 文件）**：
  1. `apps/web/tests/server/jd-browser/browser-resource-and-gate-rules.test.ts`（迁入第 `124-350` 行，目标 `~245 lines`）：`allowedBrowserResource` CDN 主机边界、`isBrowserVerificationUrl`、`isObservedBrowserLogin` 与 `isObservedLiepinVerification` 纯函数单测。
  2. `apps/web/tests/server/jd-browser/fetch-browser-jd-navigation-commit.test.ts`（迁入第 `14-122,352-654` 行，目标 `~400 lines`）：`snapshotBrowser` 夹具及 `fetchBrowserJd` 主文档提交、302 重定向、迟到 WAF body 拦截与启动期取消测试。
  3. `apps/web/tests/server/jd-browser/fetch-browser-jd-lease-and-stability.test.ts`（迁入第 `656-1020` 行，目标 `~380 lines`）：持久 `acquire` 租约释放、跨平台资源路由矩阵、`Execution context was destroyed` 重试与正文稳定窗口重置测试。
  4. `apps/web/tests/server/jd-browser/visible-job-snapshot-chromium.e2e.test.ts`（迁入第 `1022-1119` 行，目标 `~110 lines`）：移入独立浏览器集成测试套件，支持跨平台 Chromium/Chrome/Edge 验证 `VISIBLE_JOB_SNAPSHOT`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-browser.test.tsx:509,541,586,607,869,891,906,917,926,940,947,957,966,976,985,999,1008,1019`：**8 个异步测试反复直接覆写全局 `Date.now = () => now`**，且第 `988` 行在篡改 `Date.now` 的同时混用真实 `setTimeout(..., 0)` 触发导航事件，存在异步时序耦合。
  - `jd-browser.test.tsx:1022-1028`：**严重的跨平台测试盲区（仅 Windows 探测 `msedge.exe`）**！第 `1022` 行写死 `process.platform === "win32"` 查找 `Microsoft/Edge/Application/msedge.exe`，导致在 macOS（如当前开发环境）与 Linux 上整个 `VISIBLE_JOB_SNAPSHOT` 真实 DOM 可见性验证子套件被**永久 `skip`**，而在 Windows CI 上则在单元测试内挂起 `90_000ms` 超时预算启动真实 Edge。
  - `jd-browser.test.tsx:143-149,711,733-736`：硬编码阿里云验证码特定租户哈希域名 `93bc86fc5f88a01515ccdf7ea6192e9f.*.aliyuncs.com` 及浏览器 Context `{ locale: "zh-CN" }`。
- **更优替代方案**：按上述 4 文件拆分为 `.test.ts`；为 `fetchBrowserJd` 注入 `now` 时钟参数消除全局 `Date.now` 篡改；将真实浏览器快照验证迁入跨平台 Playwright E2E 套件。

### `apps/web/tests/jd-cdp-dom-snapshot.test.tsx`
- **基础画像**：`2023 lines`（**超 600 行巨型测试文件 #10**）| `projectNativeDomSnapshot` 基于 CDP `DOMSnapshot.captureSnapshot` 协议表进行可见性证明、搜索卡片裁切几何计算、51JOB WAF 提取、BOSS 分享页四行折叠诊断、猎聘根滚动比例证明及办公地址 sidecar 投影单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端协议算法单测误标 `.test.tsx`**（0 JSX、0 React、0 DOM）！2,023 行把通用 CDP 布局可见性引擎与三个国内招聘站点（51JOB、BOSS直聘、猎聘）高度定制的 HTML class/DT 标签规则紧耦合在同一巨型文件中。
- **巨型测试文件拆分方案（2023L → 1 个协议构造器 + 5 个 `.test.ts` 文件，每文件 ≤400L）**：
  1. `apps/web/tests/server/jd-cdp-snapshot/cdp-snapshot-fixture.ts`（提炼第 `11-80` 行，目标 `~80 lines`）：合成 CDP `DOMSnapshot` 字符串表、节点表、布局框表与 `searchGeometry` 构造器。
  2. `apps/web/tests/server/jd-cdp-snapshot/cdp-search-projection.test.ts`（迁入第 `81-402` 行，目标 `~335 lines`）：`purpose: "search"` 卡片根节点诊断、嵌套滚动/裁切包围盒交集、原子标量字段防截断与 `href`/`datetime` 保留测试。
  3. `apps/web/tests/server/jd-cdp-snapshot/cdp-generic-and-51job-projection.test.ts`（迁入第 `404-792` 行，目标 `~400 lines`）：51JOB Aliyun WAF 标记识别、主帧隔离、UTF-16 多语种区间合并、样式冲突、伪元素拒绝与节点深度/体积上限测试。
  4. `apps/web/tests/server/jd-cdp-snapshot/cdp-boss-share-projection.test.ts`（迁入第 `794-1140,1993-2023` 行，目标 `~395 lines`）：`scope: "boss-share"` 移动分享结构保留、四行折叠 CSSOM 几何诊断（`boss_description_collapsed`）与尾部缺口优先级测试。
  5. `apps/web/tests/server/jd-cdp-snapshot/cdp-liepin-root-scroll-proof.test.ts`（迁入第 `1142-1427` 行，目标 `~295 lines`）：`rootScroll: "liepin"` 设备像素比自适应推断、`NoQuirksMode` 校验、`contain`/`zoom`/书写方向约束测试。
  6. `apps/web/tests/server/jd-cdp-snapshot/cdp-liepin-scoped-duties-and-office.test.ts`（迁入第 `1429-1991` 行，目标 `~540` → 可再细分为 `cdp-liepin-office-and-requirements.test.ts` 第 `1429-1655` 行 `~240L` 与 `cdp-liepin-paragraph-and-duties.test.ts` 第 `1657-1991` 行 `~345L`）：猎聘办公地址 sidecar、职责+任职要求双 `<dl>` 合并及 `white-space: pre-line` 段落换行还原测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-cdp-dom-snapshot.test.tsx:131-132`：夹具直接依赖猎聘前端打包生成的易变 CSS Modules 哈希类名（`_40108V9EEZ`、`_40108qjbMk`）。
  - `jd-cdp-dom-snapshot.test.tsx:1763-1765`：中文标签白名单硬编码拒绝英文 `"Job description"`，表明核心 CDP 投影层缺乏多语种职位段落标题扩展点。
  - `jd-cdp-dom-snapshot.test.tsx:1993-2023`：文件末尾 31 行代码无空格挤压成单行 minified 风格（`const at=f.layoutIndex...`、`for(const index of [0,37]){...}`），直接暴露了 `apps/web/tests/*` 被排除在 ESLint 与代码格式化门禁之外的工程治理缺口。
- **更优替代方案**：拆分为上述 `.test.ts` 模块，将站点专属 DOM 选择器策略抽离至 `@better-me/source-adapters`，并将 `apps/web/tests` 纳入 ESLint/格式化检查。

### `apps/web/tests/jd-detail-locations.test.tsx`
- **基础画像**：`141 lines` | 职位详情页结构化 `JobPosting.jobLocation`（V1）与原生可见办公地址 sidecar（V2）提取、远程 `TELECOMMUTE` 识别及客户端传输防篡改校验单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node + 客户端数据契约单测误标 `.test.tsx`**（0 JSX、0 DOM），应重命名为 `apps/web/tests/jd/jd-detail-locations.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-detail-locations.test.tsx:29-33,69-78,132-140`：3 处手动覆写 `globalThis.fetch` 而未使用 `t.mock.method`。
  - `jd-detail-locations.test.tsx:9,47,81,117`：地址夹具固定为上海浦东（`addressRegion: "上海"`, `"上海市浦东新区合成办公路100号"`）。
- **更优替代方案**：重命名为 `.test.ts`，改用 `t.mock.method` 并补充非中国地址（美国州/邮编、欧洲多城市混合办公）提取用例。

### `apps/web/tests/jd-embedded-desktop.test.ts`
- **基础画像**：`94 lines` | 桌面内嵌招聘桥接器 `configureDesktopJdBridge` / `handleDesktopJdRequest` 的窗口 Token 鉴权（403）、多源并发搜索门禁保留、面板呼出与详情提取 HTTP 集成测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：命名规范（`.test.ts`），应归入 `apps/web/tests/server/jd-embedded/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-embedded-desktop.test.ts:17,88`：直接读写 `jd-desktop-bridge` 模块级全局单例状态（`configureDesktopJdBridge` / `stopDesktopJdBrowser`），若未来同进程并发执行多个桌面桥接测试将产生状态竞争。
  - `jd-embedded-desktop.test.ts:66`：使用 `Record<string, any>` 放弃响应结构类型约束（受 `tests/` 未接入 ESLint/tsc 纵容）。
  - `jd-embedded-desktop.test.ts:32-40,57`：夹具硬编码 `cn-shanghai` 与 `boss`/`zhaopin`/`51job`。
- **更优替代方案**：支持创建实例化 `createDesktopJdBridge()` 供测试隔离使用，消除模块级全局单例修改与 `any` 类型。

### `apps/web/tests/jd-embedded-session.test.ts`
- **基础画像**：`294 lines` | `createEmbeddedJobSessionBackend` 内嵌会话后端的多源门禁保留、账号登录状态持久化（`unchecked` → `connected`）、BOSS 导航栏登录态探测脚本 `ACCOUNT_SNAPSHOT` 与路由器绑定单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/server/jd-embedded/jd-embedded-session.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-embedded-session.test.ts:253`：在 HappyDOM 中运行 `ACCOUNT_SNAPSHOT` 时，因 HappyDOM 所有元素默认无布局尺寸而遍历 `*` 强行打补丁 `element.getClientRects = () => ({ length: 1 })`，导致即使 CSS `display: none` 元素在未检查 computedStyle 的分支上也会伪造非空 `ClientRectList`（目前仅靠 `hidden` 属性与 `getComputedStyle` 兜底）。
  - `jd-embedded-session.test.ts:89-91,176,202,248`：全部账号探针与搜索 URL 硬编码 `zhaopin`、`51job`、`boss` 及上海城市码 `101020100`。
  - 亮点肯定：第 `248,260` 行局部实例化 `new Window()`（未污染 `globalThis`）并在 `finally` 中 `await window.happyDOM.close()`，第 `111` 行规范使用 `t.mock.method(globalThis, "fetch", ...)`。
- **更优替代方案**：迁入 `tests/server/jd-embedded/`，并在 `getClientRects` 桩中联动检查 `element.hidden` 与 `display === "none"` 以避免掩盖真实可见性缺陷。

### `apps/web/tests/jd-errors-client.test.tsx`
- **基础画像**：`161 lines` | `extractJdLink`、`readJdFailure` 与 `jdFailureGuidance` 错误分类透传、旧版错误降级、非 JSON 服务故障隔离与取消信号保持单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯客户端函数单测误标 `.test.tsx`**（0 JSX、0 DOM），且与 `jd-link-reliability.test.tsx:25-44` 测试同一组 `readJdFailure` / `jdFailureGuidance` API，存在职责碎片化重叠。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-errors-client.test.tsx:11-38,42-53,57-71,75-81,85-100,104-123,127-145,149-160`：8 个测试全部重复手写 `globalThis.fetch` 覆盖与恢复。
  - `jd-errors-client.test.tsx:24,98,121,140,144`：错误指引标题与文案断言全部硬编码中文（含 Windows Edge 专属提示 `"请在专用 Edge 完成或跳过首次设置"`）。
- **更优替代方案**：与 `jd-link-reliability.test.tsx` 的错误处理部分合并为 `apps/web/tests/jd/jd-errors-client.test.ts`，统一使用 `t.mock.method`。

### `apps/web/tests/jd-extractor-reliability.test.tsx`
- **基础画像**：`614 lines`（**超 600 行巨型测试文件 #11**）| `extractPublicJobHtml`、`fetchPublicJd` 与 `readLimitedJobPage` 服务端静态/半结构化 HTML 职位提取可靠性、防串岗、反推荐污染、编码解码与流取消单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯 Node 服务端单测误标 `.test.tsx`**（0 JSX、0 React、0 DOM），超过 600 行阈值，混杂了猎聘新旧 DOM 章节拼装、跨平台 JSON-LD 身份核验与底层 HTTP 字节流传输三类职责。
- **巨型测试文件拆分方案（614L → 3 个 `.test.ts` 文件）**：
  1. `apps/web/tests/server/jd-extractor/liepin-native-section-composition.test.ts`（迁入第 `19-105,269-367` 行，目标 `~200 lines`）：猎聘原生双开关 `<section class="job-intro-container">` 职责与任职要求双 `<dl>` 合并、旧类名去重及多候选歧义拒绝单测。
  2. `apps/web/tests/server/jd-extractor/public-job-html-identity-and-dom-filtering.test.ts`（迁入第 `7-18,107-267,369-480` 行，目标 `~295 lines`）：`JobPosting` 摘要不截断全文、`nav`/`aside`/推荐区排除、Aliyun WAF 识别、BOSS 移动分享 token 对齐及 51JOB 成对元数据别名校验单测。
  3. `apps/web/tests/server/jd-extractor/public-jd-http-transport-and-encoding.test.ts`（迁入第 `482-614` 行，目标 `~145 lines`）：`readLimitedJobPage` BOM/charset/坏字节解码、HTTP 401/403/429 `Retry-After`、猎聘 `wow.liepin.com` 302 脚本中转拦截、正文流 `ECONNRESET` 与 `AbortSignal` 取消传播单测。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 全文件（第 `13-17,21,232,269,370,509` 行）100% 围绕国内三大平台（`BOSS直聘`、`猎聘`、`51JOB`）专属 HTML 结构展开，但被测实现却驻留在 `apps/web/server/jd-extractor.ts` 而非独立的 `@better-me/source-adapters` 包中。
  - 亮点肯定：全部采用纯函数或注入式 `fetch` 桩，零真实网络、零挂钟睡眠、边界条件极其详尽。
- **更优替代方案**：按上述 3 文件拆分为 `.test.ts`，逐步将站点特化 HTML 提取规则下沉至 `@better-me/source-adapters` 并补充英文/国际招聘页（Greenhouse/Lever/Ashby/Workday）提取契约。

### `apps/web/tests/jd-harvest-diagnostics.test.ts`
- **基础画像**：`81 lines` | `HarvestDiagnosticSchema` 去敏落盘（200 文件容量上限与 `0o600` 权限）、`HARVEST_PAGE_OBSERVATION` 页面结构探针及错误分类 `classifyHarvestFailure` 单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/server/jd-live-search/jd-harvest-diagnostics.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-harvest-diagnostics.test.ts:11,26-27`：**操作系统临时目录磁盘文件永久泄漏**！第 `11` 行与第 `26-27` 行两次调用 `mkdtemp(join(tmpdir(), ...))`（其中第 `27` 行一次性向系统临时目录写入 **200 个 `.json` 文件**），但两个测试均**完全没有 `try/finally` 调用 `rm(directory, { recursive: true, force: true })`**，每次运行测试都在宿主机 `/tmp` 或 Windows `%TEMP%` 留下 201 个垃圾文件与 2 个目录！（注：第 `20` 行正确添加了 `if (process.platform !== "win32")` 守卫再测 `0o600`，恰好印证了前文 `commute-and-amenities-server.test.ts:318-319` 漏写该平台守卫是确定性跨平台缺陷。）
  - `jd-harvest-diagnostics.test.ts:44,62`：两处 `finally` 调用 `await dom.happyDOM.abort()` 而未调用 `dom.happyDOM.close()`。
  - `jd-harvest-diagnostics.test.ts:66-67`：文件顶层第 `6,8` 行已经静态导入了 `runInNewContext` 与 `HARVEST_PAGE_OBSERVATION`，第 `66-67` 行又多余地执行动态 `await import(...)` 重复导入。
- **更优替代方案**：为第 `11` 行与第 `26` 行补齐 `try ... finally { await rm(directory, { recursive: true, force: true }); }`，将 `dom.happyDOM.abort()` 改为 `dom.happyDOM.close()`，删除第 `66-67` 行冗余动态导入。

### `apps/web/tests/jd-harvest-visual.test.ts`
- **基础画像**：`137 lines` | `HarvestVisualRecovery` 视觉兜底恢复器（登录/验证码前置熔断、4 次全局调用预算上限、控件位移/路由变化防陈旧点击、危险键盘/右键动作 fail-closed 拦截及 CDP 鼠标释放保障）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/server/jd-live-search/jd-harvest-visual.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-harvest-visual.test.ts:132-134`：使用 `as unknown as NativeCdp` 强转仅含 `send` 方法的局部桩。
  - `jd-harvest-visual.test.ts:7-8,27-29,42,48,114`：视觉安全按钮与验证码识别仅覆盖中文文本（`"重试"`、`"下一页"`、`"请完成安全验证"`），缺失英文站点按钮（`"Retry"` / `"Try again"` / `"Next"`）覆盖。
- **更优替代方案**：补充英文 UI 控件与国际站点视觉恢复边界用例，迁入 `tests/server/jd-live-search/`。

### `apps/web/tests/jd-import.test.tsx`
- **基础画像**：`274 lines` | 岗位链接规范化 `normalizeJobShare`、`JobPosting.datePosted` 发布时间精度保留、公开抓取大小/重定向约束、截图批次并发顺序/校验及本地 JD 草稿损坏备份恢复单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**纯逻辑单测误标 `.test.tsx`**（0 JSX、0 React、0 DOM），且横跨客户端 `src/lib/jd-import.ts`、`src/lib/jd-source.ts` 与服务端 `server/jd-extractor.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-import.test.tsx:106-121,230-251,265-273`：在同一文件内混用两种不同的 `globalThis.localStorage` 篡改手法（第 `109` 行用 `Object.defineProperty` 保存描述符，第 `233,267` 行直接赋值 `globalThis.localStorage = ... as Storage`）。
  - `jd-import.test.tsx:189-190,224,269-271`：多行代码未格式化挤压成无空格单行（因 `tests/` 被排除在 ESLint/Prettier 之外）。
- **更优替代方案**：重命名为 `.test.ts`，将服务端 `extractPublicJobHtml`/`fetchPublicJd` 用例归入 `tests/server/jd-extractor/`，客户端草稿与截图队列保留在 `tests/jd/jd-import.test.ts`。

### `apps/web/tests/jd-intake-http.test.ts`
- **基础画像**：`68 lines` | `createJdIntakeTaskClient` 对接真实 `agent-host` HTTP 服务的幂等元数据提取、截断 `paused` 恢复、跨工作区过滤与多租户 404 隔离集成测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：前后端跨包 HTTP 集成测试，应归入 `apps/web/tests/integration/jd-intake-http.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-intake-http.test.ts:8-11`：**越界直接导入兄弟应用私有源码与测试夹具**！跨包相对路径导入 `../../agent-host/src/server` 及 `../../agent-host/tests/fixtures/{checkpointer,identity,jd-intake}`，严重耦合 `apps/agent-host` 内部目录结构。
  - `jd-intake-http.test.ts:16-68`：全文件 50+ 行挤压为高密度无空格 minified 代码块（如第 `17,21,25-27,31-38,64-67` 行单行串联 5～8 条语句），可读性与 diff 可维护性极差，且第 `19` 行使用 `new MemorySaver() as never` 绕过类型检查。
- **更优替代方案**：格式化代码并迁入 `tests/integration/`，由 `@better-me/agent-host` 导出受控的测试服务器工厂而非跨应用深挖 `../../agent-host/tests/fixtures/*`。

### `apps/web/tests/jd-liepin-description.test.tsx`
- **基础画像**：`16 lines` | `isLiepinRequirementsHeading` 与 `isLiepinDescriptionHeading` 字符串标签精确匹配微型单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**16 行纯字符串函数单测误标 `.test.tsx`**（0 JSX、0 DOM），与 `jd-cdp-dom-snapshot.test.tsx:1762-1765` 及 `jd-extractor-reliability.test.tsx:26-34` 高度重叠。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-liepin-description.test.tsx:15`：显式断言英文 `"Requirements"` 返回 `false`，再次体现职位章节识别逻辑对国内单站中文文案的硬编码绑定。
- **更优替代方案**：重命名并直接并入拆分后的 `tests/server/jd-extractor/liepin-native-section-composition.test.ts`，消除根级 16 行碎片 `.test.tsx` 文件。

### `apps/web/tests/jd-link-parser.test.ts`
- **基础画像**：`138 lines` | `cleanPlatformTitle`、`parseJobTextHeuristics`、`extractAndParseJobLink` 与 `applyJdMetadata` 纯文本/分享消息规则解析及浏览器错误透传单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/jd/jd-link-parser.test.ts`（并吸收被修复后的 `jd-boss-url-normalization.test.ts` 与 `jd-boss-share-header.test.tsx`）。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-link-parser.test.ts:9`：跨应用直接导入 `../../agent-host/tests/fixtures/jd-intake` 私有测试夹具。
  - `jd-link-parser.test.ts:11-20` vs `22-36`：同一文件内风格割裂——第 `11-20` 行为无空格挤压代码并手写 `globalThis.fetch` 赋值，第 `24` 行则用规范格式与 `t.mock.method(globalThis, "fetch", ...)`。
  - `jd-link-parser.test.ts:96`：夹具使用非确定性 `observedAt: new Date().toISOString()`。
  - `jd-link-parser.test.ts:39-61,76-138`：启发式解析夹具 100% 为中文招聘格式（`阿里巴巴招聘-BOSS直聘`、`字节跳动招聘_猎聘`、`腾讯科技 - 51JOB`、`35k-50k · 16薪`、`上海 · 浦东新区`、`杭州`、`北京海淀区`），对英文 JD 文本（如 `"Location: Remote / New York, NY"`, `"Compensation: $160,000 - $200,000"`）0 覆盖。
- **更优替代方案**：补充英文/多语言 JD 启发式字段提取测试，消除跨包测试夹具直连，统一采用固定时间戳与 `t.mock.method`。

### `apps/web/tests/jd-link-reliability.test.tsx`
- **基础画像**：`44 lines` | 中文句尾标点剥离 `normalizeJobShare`、官方裸域补 `https://`、`readJdFailure` 白名单清洗与 `jdFailureGuidance` 阶段指引单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**44 行纯函数单测误标 `.test.tsx`**（0 JSX、0 DOM），前半部分（第 `6-23` 行）与 `jd-import.test.tsx:10-50` 重复，后半部分（第 `25-44` 行）与 `jd-errors-client.test.tsx` 重复。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-link-reliability.test.tsx:37`：断言通用网络连接错误指引文案必须匹配 `/TUN/`（国内翻墙/代理软件术语），对普通海外/开源桌面用户在断网或 DNS 失败场景下提示过于地域化。
- **更优替代方案**：删除独立 `.test.tsx` 文件，将第 `6-23` 行并入 `tests/jd/jd-source.test.ts`，第 `25-44` 行并入 `tests/jd/jd-errors-client.test.ts`。

### `apps/web/tests/jd-linkedin-streaming.test.ts`
- **基础画像**：`122 lines` | `fetchLinkedInDirect` 分页并发抓取、瞬态错误单页恢复、429 限流立即停发新页、流式到达即推送且最终回执保序及取消部分覆盖单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：测试 `../server/jd-live-batch-search` 中的 `fetchLinkedInDirect`，应与拆分后的 `jd-live-batch-search` 一同归入 `apps/web/tests/server/jd-live-search/`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - 亮点肯定：本批次少有的国际化招聘源（LinkedIn）专项测试，全程使用 `deferred()` 控制乱序响应到达，零定时器抖动。仅第 `81` 行警告断言硬编码中文 `/1\/2 个分页请求未成功/`。
- **更优替代方案**：迁入 `tests/server/jd-live-search/jd-linkedin-streaming.test.ts`。

### `apps/web/tests/jd-live-batch-search.test.ts`
- **基础画像**：`1179 lines`（**超 600 行巨型测试文件 #12**）| 多平台实时批量职位搜索（`LiveBatchSearchInputSchema`、分页/虚拟滚动预算、卡片去重清洗、`captureProviderViaNativeCdp` 原生 CDP 后台标签页采集、视觉兜底接缝、`runLiveBatchSearch` 托管池与 Chrome CDP 路由）综合单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：将纯输入 Schema/预算计算、卡片文本清洗、翻页/滚动纯决策状态机与复杂的 CDP + HappyDOM + `node:vm` 模拟浏览器交互混入单一 1,179 行文件。
- **巨型测试文件拆分方案（1179L → 1 个共享快照辅助器 + 4 个 `.test.ts` 文件，每文件 ≤375L）**：
  1. `apps/web/tests/server/jd-live-search/synthetic-search-snapshot-helper.ts`（提炼第 `30-40,116-134,627-687` 行，目标 `~105 lines`）：共享 `cdpReturning()`、`card()`、`readinessSnapshot()` 与 `syntheticSearchSnapshot()`，同时消除 `jd-live-search-tabs.test.ts:40-52` 中的重复快照构造代码。
  2. `apps/web/tests/server/jd-live-search/live-batch-schema-budget-and-sanitization.test.ts`（迁入第 `42-49,136-246,1082-1156` 行并吸收 16 行的 `jd-live-search-scope.test.ts`，目标 `~225 lines`）：输入 Schema、预算计算、`mapWithConcurrency`、URL 展开、卡片清洗、字体私用区乱码薪资剔除（`\uE001K`）及 `runLiveBatchSearch` 模式分发单测。
  3. `apps/web/tests/server/jd-live-search/live-batch-pagination-and-scroll-decisions.test.ts`（迁入第 `248-363,953-1045` 行，目标 `~225 lines`）：`decideLiveBatchAdvance`、`clickPlatformNextPage`、`decideBossScrollBoundary`、`confirmLiveSearchPageAdvance` 与 `createLiveBatchCoverage` 停止原因状态机单测。
  4. `apps/web/tests/server/jd-live-search/native-cdp-boss-and-tab-isolation.test.ts`（迁入第 `365-519,824-894,1047-1080,1158-1179` 行，目标 `~295 lines`）：BOSS 虚拟滚动跨批次采集、新建后台标签页免抢焦点、用户既有不同关键词标签页免覆盖、同路由旧行政区 `loaderId` 隔离与智联租约验证暂停测试。
  5. `apps/web/tests/server/jd-live-search/native-cdp-readiness-and-navigation-recovery.test.ts`（迁入第 `51-114,521-625,689-822,896-951` 行，目标 `~375 lines`）：首方字典请求启动宽限期、`HarvestVisualRecovery` 接缝、4s/12s 慢加载及脚本失败单次重试、猎聘翻页命令超时文档恢复与初始页面就绪矩阵测试。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-live-batch-search.test.ts:172`：在全文件其余异步测试均规范使用 `t.mock.timers` 的情况下，`mapWithConcurrency` 用例仍使用真实挂钟 `setTimeout(resolve, value)`（`[40, 10, 30, 20]` ms 真实睡眠），不仅白耗 ~60ms 挂钟时间，在极端 CPU 抢占下还可能抖动。
  - `jd-live-batch-search.test.ts:622,744,820`：3 个循环参数化测试（共展开 15 个子用例）在 `finally` 中调用 `await dom.happyDOM.abort()` 而非 `await dom.happyDOM.close()`。
  - `jd-live-batch-search.test.ts:117-131,145-146,293,367,526,858,1049,1085`：搜索与商圈隔离夹具高度绑定上海/浦东编码（`cn-shanghai`、`jobArea=020000`、`city=101020100`、`multiBusinessDistrict=310115`、`dq=020`）。
  - 亮点肯定：第 `53,85,366,523,690,749,825,857,898,1048` 行大规模采用 `t.mock.timers.enable({ apis: ["setTimeout", "Date"] })`，在毫秒级内确定性验证了 12s/32s/45s 超时状态机。
- **更优替代方案**：按上述 5 文件拆分，将第 `172` 行改为 `deferred()` 门控并发度断言，将 3 处 `dom.happyDOM.abort()` 统一替换为 `dom.happyDOM.close()`。

### `apps/web/tests/jd-live-search-scope.test.ts`
- **基础画像**：`16 lines` | `buildLiveBatchSearchPlans` LinkedIn 显式提交配置国家与最新排序（`sortBy=DD`）及 51job 未映射海外地区警告披露微型单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：仅 16 行的单函数补充测试，平铺在根级目录加剧文件碎片化，应直接并入拆分后的 `tests/server/jd-live-search/live-batch-schema-budget-and-sanitization.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-live-search-scope.test.ts:15`：警告匹配绑定中文子串 `"不代表已覆盖请求地区"`，宜补充结构化 `warningCode` 断言。
- **更优替代方案**：并入 `tests/server/jd-live-search/live-batch-schema-budget-and-sanitization.test.ts`。

### `apps/web/tests/jd-live-search-tabs.test.ts`
- **基础画像**：`189 lines` | `LiveSearchTabs` 后台搜索标签页池（跨关键词单标签复用、互斥租约、用户手改地址让渡、关闭失败保留所有权、Origin 绑定与浏览器代数失效）单测 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/server/jd-live-search/jd-live-search-tabs.test.ts`。
- **逐行缺陷、Mock 漂移、脆弱断言与夹具审计**：
  - `jd-live-search-tabs.test.ts:137-147`：**模块级全局注册表状态泄漏**！第 `129-135` 行与第 `178-188` 行在测试结束前均调用了 `await releaseLiveSearchTabs(id, ...)` 清理全局 Map，唯独第 `137-147` 行的用例在第 `144-146` 行再次调用 `liveSearchTabsFor(id, "origin-a")` 与 `idleLiveSearchTabs(id, "origin-a")` 后**漏调了 `releaseLiveSearchTabs(id, "origin-a")`**，导致会话 `55a30631-e3b0-41c0-adb7-7c001b002222` 永久残留在模块级全局池中。
  - `jd-live-search-tabs.test.ts:40-52`：手写复制了一整套 13 行 `emptySnapshot()` CDP `DOMSnapshot` 构造代码，与 `jd-live-batch-search.test.ts:627-649` 的 `readinessSnapshot()` 完全同构重复。
- **更优替代方案**：在第 `146` 行后补齐 `try/finally` 调用 `await releaseLiveSearchTabs(id, "origin-a")`，并复用 `synthetic-search-snapshot-helper.ts` 中的 `readinessSnapshot()`。

---

### Batch 10B 分片总结（后 113 个根级测试文件 + 74 个 ui-lab 测试与快照夹具）

#### 1. 分片覆盖口径与执行状态矩阵（`187/187` 文件，`29,189` 行）
- **审计范围**：完整覆盖 `slice_batch10b.json` 全部 **`187` 个文件（`29,189` 行）**，包含：
  1. `apps/web/tests/*.test.{ts,tsx}` 后半段根级测试 **`107` 个文件（`26,174` 行）**；
  2. `apps/web/tests/fixtures/**` 共享测试夹具 **`6` 个文件（`155` 行）**；
  3. `apps/web/tests/ui-lab/**` 隔离 UI 验收实验室 **`74` 个文件（`2,860` 行）**。
- **运行器纳入状态统计**：
  - `ACTIVE`：**`113` 个文件**（`107` 个根级 `*.test.{ts,tsx}` 由 `scripts/run-unit-tests.mjs:16-17` 自动纳入 `pnpm test:unit` 及 `.github/workflows/ci-pages.yml`；`6` 个 `fixtures/**` 均被活动根级单测直接导入或读取）。
  - `UI_LAB_ONLY`：**`49` 个文件**（含因单层 glob 被漏跑的孤儿单测 `apps/web/tests/ui-lab/data.test.ts:1-55`，以及仅挂接手工命令 `pnpm dev:capabilities*`［`scripts/capability-lab.mjs:42`］、手工预览 `apps/web/tests/social-login-preview.ts`、未被根 `package.json:14` `test:desktop` 匹配的手工 Electron 脚本 `apps/desktop/tests/*-{smoke,entry,acceptance}.cjs` 或 `ui-lab/README.md` 的手工沙盒入口，**CI 自动化覆盖率为 `0%`**）。
  - `UNUSED`：**`25` 个文件**（全仓零脚本、零单测、零活动文档引用的死置一次性排障三件套、过时代理配置与失效浏览器脚本：`background-recovery.{config.ts,html,tsx}`、`browser-flow.mjs`、`collection-scope.browser.js`、`delivery.{config.ts,html,tsx}`、`experience-refine-live.{config.ts,html,tsx}`、`identity.config.ts`、`map-alignment.{html,tsx}`、`project-task-live.{config.ts,html,tsx}`、`project-understanding.{config.ts,html}`、`source-refresh-recovery.{config.ts,html,tsx}`、`ui-audit.{config.ts,html,tsx}`）。

#### 2. 三大基础设施盲区（Runner 漏扫 · Typecheck 真空 · Lint 脱管）
1. **非递归测试扫描遗漏子目录单测并锁死目录演进（`scripts/run-unit-tests.mjs:16-17`）**：运行器仅硬编码单层 `"apps/web/tests/*.test.ts"` 与 `"apps/web/tests/*.test.tsx"`（无 `**/` 递归），直接导致标准 `node:test` 单元测试 `apps/web/tests/ui-lab/data.test.ts`（`55` 行）在 `pnpm test`、`pnpm test:unit` 与 GitHub Actions 中**从不执行**；同时也迫使所有新增测试只能继续往 `apps/web/tests/` 根层平铺堆放。
2. **全部测试与 `ui-lab` 处于 TypeScript 类型检查完全真空（`apps/web/tsconfig.json:24`, `apps/web/tsconfig.node.json:13`）**：两个 `tsconfig` 仅包含 `["src"]` 与 `["vite.config.ts", "server"]`，而 `tsx` 运行器（`scripts/run-unit-tests.mjs:59-61`）通过 esbuild 直接擦除类型而不做类型校验。这导致未运行的 `ui-lab` 页面已经发生**静默编译损坏与协议脱节**：
   - `apps/web/tests/ui-lab/desktop-menubar.tsx:14-17`：`const titles: Record<DesktopPage, string>` 仅含 6 个旧键，漏掉了 `DesktopDock.tsx:10` 新增的 `"home"` 与 `"growth"`，开启 `tsc` 即报 `TS2739`，运行时点击对应 Dock 项渲染空白 `undefined`；
   - `apps/web/tests/ui-lab/ui-audit.tsx:34,45`：将 `"growth" | "studio"` 混入 `AgentTaskView` 直接传给 `<AgentTaskNavigation active={task} onSelect={setTask} onOpenArea={setTask} />`，Props 回调类型已与生产组件漂移；
   - `apps/web/tests/ui-lab/workspace-recovery.tsx:16-27` 与 `apps/web/tests/ui-lab/main.tsx:70`：前者仍在拦截已废弃的旧 `/start`、`/chat` 响应格式（生产已切入 `/api/v1/agent/tasks`），后者 `?shell=1` 仍在手拼 `App.tsx:1529-1540` 中早已 100% 不可达的死分支 `<header className="studio-header">`。
3. **测试目录完全脱离 ESLint 与格式化门禁（根 `package.json:22`）**：`pnpm lint` 仅扫描 `apps/web/src apps/web/server apps/web/vite.config.ts`，致使多份测试出现单行 `300~680+` 字符的极限压缩代码（如 `task-root-scope-http.test.ts:24`、`jd-match-http.test.ts:28-62`、`project-understanding-http.test.ts:16-45`、`ui-lab/free-chat-live.tsx:44-47`）以及大量未回收的全局副作用。

#### 3. 扁平目录蔓延批判（`406` 个顶层文件）、`.test.tsx` 误标与跨包越界导入
- **根级平铺失控**：`apps/web/tests/` 顶层在磁盘上堆积了 **`406` 个直接子文件**（Git 跟踪 `394` 个；`audit-web-shell` Batch 10A+10B 合计 `208` 个根级测试文件），且混杂大量按阶段/工单命名的杂烩文件（`p3-features.test.ts`、`track-d-workbench-regressions.test.tsx`、`remediation-*.test.*`、`ui-audit-regressions.test.tsx`）与仅 `8~29` 行的碎片文件（`version-history.test.tsx` `8L`、`job-link.test.ts` `16L`、`legacy-inference-clients.test.ts` `17L`、`workspace-split.test.tsx` `23L`、`jd-native-close-guard.test.tsx` `29L`）。
- **`.test.tsx` 扩展名大面积滥用**：在 Batch 10B 的 `107` 个根级测试中，共有 **`37` 个 `.test.tsx` 文件完全未导入 `react`（零 JSX、零 React）**！其中 `30` 个纯属 `apps/web/server/*` Node 后端抓取/CDP/路由/代理单测（`jd-managed-browser-proxy.test.tsx`、`jd-native-*.test.tsx`［13 个］、`jd-persistent-*.test.tsx`［2 个］、`jd-search-*.test.tsx`［2 个］、`jd-session-*.test.tsx`［2 个］、`jd-standard-profile-stop.test.tsx`、`jd-start-*.test.tsx`［2 个］、`jd-verification-network*.test.tsx`［3 个］、`network-proxy*.test.tsx`［3 个］、`network-settings-client.test.tsx`），另有 `7` 个前端纯函数/构建脚本测试误标 `.tsx`（`pdf-text.test.tsx`、`platform-search-client.test.tsx`、`text-formatting.test.tsx`、`version-history.test.tsx`、`vite-middleware-reload.test.tsx`、`workspace-split.test.tsx`、`workspace-themes.test.tsx`）。
- **跨包私有路径与构建产物耦合**：`jd-match-http.test.ts:8-10`、`jd-ocr-http.test.ts:8-11`、`one-off-task-http.test.tsx:11-14`、`task-root-scope-http.test.ts:10-12`、`fixtures/free-chat-host.ts:7` 及 5 个 `ui-lab/*-live.config.ts` 直接相对导入 `../../agent-host/src/*`；`live-platform-location-refresh.test.ts:5-6`、`runtime-volume.test.ts:9`、`ui-lab/{data.ts,vite.config.ts,collection-consistency.config.ts}` 直接导入 `../../job-service/src/*`；`remediation-grounding-domain.test.tsx:19` 甚至硬导入未加构建前置守卫的 `../../../packages/siwc-local/dist/index.js`。
- **目标分层目录蓝图**：
  1. `apps/web/server/__tests__/{gateway,native-cdp,persistent-browser,location,proxy}/`（承接全部 Node 服务端测试并统一改为 `.test.ts`）；
  2. `apps/web/tests/{os-shell,app-shell,desktop,atlas,resume,agent,auth,services,i18n,security}/`（承接前端纯逻辑与 HappyDOM 组件单测，抽取单一 `withHappyDom` 基座）；
  3. `apps/web/tests/{integration,build-smoke,e2e}/`（隔离跨服务 `createAgentServer` 集成、Vite/Rollup 全量 `build()` 打包校验及真实 Chrome/Playwright 用例）。

#### 4. `>=600` 行巨石测试强制拆解总览表（共 8 个文件，全部已在台账内给出逐行落点）

| 超限文件 | 行数 | 核心混杂问题 | 拆解目标模块数与落点目录 |
| :--- | :---: | :--- | :--- |
| `apps/web/tests/phone-use-collector.test.tsx` | `1,913` | 混合投屏桥桩、11 条 CSS 正则、序列化器、E2E 导入（含 `3.6s` 真实睡眠）、App 门禁与主从检视器 | **5 个文件** → `apps/web/tests/desktop/phone-use/` |
| `apps/web/tests/jd-native-browser-review.test.tsx` | `1,130` | 零 JSX `.test.tsx`；140 行 CDP 快照构造器、跨平台门禁、11MB 字符串分配与中途改写 `globalThis.fetch` | **5 个文件** → `apps/web/server/__tests__/native-cdp/` |
| `apps/web/tests/multi-account-picker.test.tsx` | `1,027` | 泄漏个人邮箱与 `<USER_HOME>/...` 路径、`48×25ms` 真实睡眠、4 类模型渠道与 429 切换挤占单文件 | **5 个文件** → `apps/web/tests/composer/` |
| `apps/web/tests/network-geolocate.test.ts` | `946` | 单文件横跨本机定位、HTTP 路由、街道地理编码、OSM 周边企业与模块全局缓存清理 | **4 个文件** → `apps/web/server/__tests__/location/` |
| `apps/web/tests/jd-native-liepin.test.tsx` | `913` | 零 JSX `.test.tsx`；文件名为 `liepin` 实则混测猎聘/BOSS/51JOB 搜索、详情展开、租约恢复与底层 Socket 帧 | **5 个文件** → `apps/web/server/__tests__/{native-sessions,native-cdp}/` |
| `apps/web/tests/jd-persistent-browser.test.tsx` | `845` | 零 JSX `.test.tsx`；分支依赖宿主 `DISPLAY`、按 JS 源码子串拦截 `Runtime.evaluate`、混杂生命周期与共享搜索 | **4 个文件** → `apps/web/server/__tests__/persistent-browser/` |
| `apps/web/tests/track-d-workbench-regressions.test.tsx` | `633` | 按排期轨道杂糅 `LoginGlobe` Canvas、XSS 清洗、系统设置、静态预览（个人域名）、Autopilot 与 `App.tsx` 正则 | **5 个目标** → `tests/{auth,security,desktop,app-shell,os-shell,atlas}/` |
| `apps/web/tests/jd-session-router.test.tsx` | `625` | 零 JSX `.test.tsx`；单测内并发 `execFile` 拉起 4 个 `node --import tsx` 子进程验循环依赖，混测搜索/详情/关停 | **4 个文件** → `apps/web/server/__tests__/session-router/` |

> **准超限预警（`540~599` 行）**：`quota-fallback.test.ts`（`599L`，仅差 1 行）、`jd-native-lifecycle.test.tsx`（`590L`）、`remediation-grounding-domain.test.tsx`（`577L`）、`ui-audit-regressions.test.tsx`（`571L`）、`jd-match-drawer.test.tsx`（`556L`）、`platform-search-reader-ui.test.tsx`（`546L`）均已在对应台账条目中给出预防性拆分建议。

#### 5. 高危测试反模式、真机/定时器污染与隐私安全问题索引
- **`readFileSync`/`readFile` 源码字符串正则与 `new Function` 反模式**：
  - `remediation-ui-polish.test.tsx:75-77,374-457` 同步读取 **19 个生产 CSS/TSX 文件**跑 **33 条正则**（锁死 `!important`、固定 padding 与三元表达式文本）；
  - `ui-audit-regressions.test.tsx:307-327` 用正则从 `AgentWorkspace.tsx` / `AgentCompanion.tsx` 抠出内联 `onKeyDown` 源码再传给 **`new Function(...)`** 动态编译执行（一旦加 TS 参数类型或抽具名函数立即崩溃）；
  - 其余同类反模式见 `phone-use-collector.test.tsx:225-241`（11 条 CSS 正则）、`stage-manager.test.tsx:65-87`（匹配 CSS 注释标题）、`jd-managed-browser-proxy.test.tsx:12-15`（正则抠 PowerShell `domestic-route.ps1`）、`track-d-workbench-regressions.test.tsx:591-597,625-627`、`workspace-switch-perf.test.tsx:193-198`（漏检 `workspace-preload.ts:204` `requestIdleCallback` `Illegal invocation` Bug）、`skill-constellation-ui.test.tsx:132-137`、`pdf-import-compat.test.ts:161-168`、`jd-ocr-http.test.ts:50`。
- **单测混入真实品牌浏览器、端口抢占竞态与多秒级真实睡眠**：
  - `jd-verification-network-edge.test.tsx:30` 与 `recovery-archive-browser.test.ts:37-55` 在 `pnpm test:unit` 中直接调用 `chromium.launch({ channel: "chrome" | "msedge" })` **且无缺省 `skip` 守卫**；`jd-real-chrome-launcher.test.ts:43-65` 在无浏览器宿主机上退化为空测试并硬探本机 `49151` 端口；
  - `runtime-identity-deployment.test.ts:11-20` 与 `vite-middleware-reload.test.tsx:56-59` 存在先 `listen(0)` 取端口再 `close()` 交给子进程重绑的 **TOCTOU 端口抢占竞态**；
  - 真实墙钟睡眠拖慢套件：`phone-use-collector.test.tsx:689,714,1399`（`3.6s`）、`recruitment-accounts-panel.test.tsx:149`（`2.05s`）、`multi-account-picker.test.tsx:396-401`（`1.2s+`）、`perf-monitor-hud.test.tsx:185,239,313,455,508`（`~460ms`）。
- **开发者/候选人 PII 残留与 `ui-lab` 网络/密钥隐患**：
  - 个人账号与宿主机绝对路径泄漏：`multi-account-picker.test.tsx:130`（`"<USER_HOME>/.local/bin/agy"`）、`multi-account-picker.test.tsx:967,1001,1019`（开发者真实个人 Gmail 地址与槽位短指纹（`nanfeng***@gmail.com · c66683`））、`track-d-workbench-regressions.test.tsx:500`（`"https://nanfengovo.github.io/better-me/"`）；
  - 真实履历/企业痕迹残留：`jd-match-drawer.test.tsx:505-524`（`"梅特勒托利多"`、真实个人专科院校、学历层次与专业名称字面量）、`remediation-gateway-security.test.ts:482`（源码字面量硬编码 6 项真实候选人姓名、个人邮箱前缀、毕业高校与过往雇主明文字面量）；
  - `ui-lab` 安全与资源泄漏：`ui-lab/ui-audit.config.ts:15` 将预览服务绑定到全网卡 **`host: "0.0.0.0"`**；`ui-lab/social-login.tsx:16,22` 硬编码静态令牌 `"Bearer better-me-agent-token"`；端口 `5196` 四重撞车、端口 `5296` 双重撞车，且 `committee-task-live` / `experience-refine-live` / `free-chat-live` / `jd-ocr-live` / `project-task-live` 5 个 `.config.ts` 在服务关闭时均泄漏 `mkdtemp` 临时目录。
---

### Batch 10B 逐文件台账（共 187 个文件，29,189 行）

### `apps/web/tests/jd-local-bridge.test.ts`
- **基础画像**：`157 lines` | 验证本机岗位同步桥（`createLocalBridge` / `jdExtractionMiddleware`）的同源头校验、单次配对令牌防重放、Cookie 域白名单与 `/api/jd/real-chrome` 参数门禁 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**前后端测试混放**。被测目标完全是 Node 服务端中间件 `apps/web/server/local-bridge.ts` 与 `apps/web/server/jd-extractor.ts`，不含任何浏览器端代码，却平铺在前端 `apps/web/tests/` 根目录下。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-local-bridge.test.ts:19-30,37-73,79-104,108-122,135-156`：5 个用例全部启动真实 `127.0.0.1:0` HTTP Server 验证 Origin / Host / `X-BetterMe-Bridge` / `413` 载荷上限与并发互斥（`147-155`），安全边界断言扎实，无源码正则匹配。
  - `jd-local-bridge.test.ts:73,104,122,156`：`server.close(() => resolve())` 吞掉了潜在 `close` 错误回调（对比第 `30` 行带 `reject` 分支），风格不统一。
- **更优替代方案**：迁入 `apps/web/server/__tests__/local-bridge.test.ts`，抽离统一的 `withLoopbackServer()` 生命周期辅助函数。

### `apps/web/tests/jd-managed-browser-proxy.test.tsx`
- **基础画像**：`286 lines` | 校验受管国内代理校验器 `createManagedDomesticBrowserProxyVerifier` 对 `scripts/domestic-route.ps1` 生成的 Mihomo 配置哈希、规则白名单与进程/监听端口归属证明 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 目录平铺**。全文件零 JSX、零 React，纯测 `apps/web/server/jd-managed-browser-proxy.ts`，却使用 `.test.tsx` 扩展名混在 `apps/web/tests/` 根目录。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-managed-browser-proxy.test.tsx:12-15`：**脆弱跨脚本字符串正则解析反模式**。在模块顶层直接 `await readFile("../../../scripts/domestic-route.ps1")` 并用正则 `/function Write-Configuration\([\s\S]*?\$text = @"\r?\n([\s\S]*?)\r?\n"@/` 抠取 PowerShell Here-String 模板再做 `.replaceAll("$LocalPort", "17891")` 字符串替换；PowerShell 脚本缩进或变量名微调即导致模块导入阶段直接崩溃。
  - `jd-managed-browser-proxy.test.tsx:16-21,146,175-268`：**历史迭代快照哈希硬编码堆积**。硬编码 6 个历史阶段 SHA-256（`configSha`、`deviceConfigSha`、`cdnConfigSha`、`serviceConfigSha`、`previousConfigSha`、`oldConfigSha`）与精确字节长度（`2253`、`1479`、`1847`、`1955`、`2029`），且用例标题直接暴露开发过程临时编号 `checkpoint54` (`175`)、`checkpoint56` (`192`)、`checkpoint57` (`238`)、`checkpoint58` (`255`)。
- **更优替代方案**：改名为 `.test.ts` 并迁至 `apps/web/server/__tests__/proxy/`；将 Mihomo 配置生成器收敛为单一 TS/JSON 契约源供 PowerShell 与服务端共享，消除跨语言正则抠模板与多代历史 `checkpoint5x` 死哈希断言。

### `apps/web/tests/jd-match-drawer.test.tsx`
- **基础画像**：`556 lines` | `JdMatchDrawer` 抽屉组件 UI 测试（开关态、Host 健康探针降级文案、提案采纳、分屏宽度切换、`betterme:agent-guide` 事件、JD 原句拆解与面试攻防 Tab） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于 Resume / Career Studio 业务抽屉测试，却平铺在 `apps/web/tests/` 根目录而非 `tests/career/` 或组件就近目录。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-match-drawer.test.tsx:9-72`：**全局环境污染且无 `after()` 清理**。模块顶层调用 `registerHooks` 短路 `.css`、直接覆盖 `globalThis.window/document/navigator/localStorage`（未保存原始描述符）并直接覆写 `globalThis.fetch`（`38-72`），文件末尾无 `after()` 注销钩子或关闭 `dom.happyDOM.close()`。
  - `jd-match-drawer.test.tsx:505-524`：**真实企业与个人学历背景夹具混入**。硬编码 `"梅特勒托利多"` (`506`) 与高度具体的个人专科院校专业 真实个人专科院校、学历层次与专业名称字面量 (`520,523`)，存在真实简历画像痕迹外泄风险。
  - `jd-match-drawer.test.tsx:300-307,321,427`：**脆弱 Tailwind 类名耦合断言**。直接查询 `.fixed.inset-0`、`.bg-amber-500\/10` 并断言 `className.includes("max-w-4xl")`，样式重构即误报。
- **更优替代方案**：迁至 `apps/web/tests/career/jd-match-drawer.test.tsx`；用共享 HappyDOM 隔离夹具统一在 `after()` 恢复 `globalThis` 与 `fetch`；将学历/企业样本替换为中性合成数据，用 `data-state` / ARIA 属性替代 Tailwind 原子类断言。

### `apps/web/tests/jd-match-http.test.ts`
- **基础画像**：`70 lines` | 验证前端 `startJdMatch` / `resumeJdMatch` 门面与真实 `agent-host` 任务接口的端到端 HTTP 契约、多租户隔离（Alice/Bob 404）及旧路由 `410` 退役 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：跨应用契约集成测试，直接从 `apps/web/tests/` 越界相对路径导入 `../../agent-host/src/server` (`9`) 与 `../../agent-host/tests/fixtures/*` (`8,10`)，破坏了 Monorepo 包边界。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-match-http.test.ts:20-26`：覆盖 `__proto__` 原型污染键名与重复 claim ID 抛错，边界意识强。
  - `jd-match-http.test.ts:28-62`：单个 `test` 函数高度压缩（单行多语句无空格），串联 10 余个状态转换断言，任一中间步骤失败时排查定位成本高。
- **更优替代方案**：将 `agent-host` 测试宿主工厂导出为内部 workspace 测试辅助包（如 `@better-me/agent-host-testkit`），避免跨 `apps/*` 相对路径穿透 `src/`，并将长链路拆分为独立子用例。

### `apps/web/tests/jd-match-personal-statements.test.ts`
- **基础画像**：`78 lines` | 验证个人补充陈述（`PersonalStatement`）链式覆盖（`supersedes`）后在 JD 匹配材料、顾问恢复键与模拟面试启动快照中的一致性 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：纯领域/客户端服务单测，平铺在 `apps/web/tests/` 根目录，宜归入 `tests/career/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-match-personal-statements.test.ts:17,28-78`：测试了 500 字符长 ID、`supersedes` 链消解以及只读 `findReport` 不发起 `POST`，Mock 轻量且使用 Zod `JdMatchTaskCreateSchema.parse` (`63`) 校验入参保真度高，整体干净。
- **更优替代方案**：迁入 `apps/web/tests/career/jd-match-personal-statements.test.ts`。

### `apps/web/tests/jd-match-readiness-ui.test.tsx`
- **基础画像**：`413 lines` | `JdMatchModal` 端到端 UI + 真实 `createAgentServer` 集成测试（截图 OCR 暂停恢复、移除截图栅栏、示例/空简历门禁、迟到响应丢弃与未核实改写过滤） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于 Career / JD 诊断模态框集成测试，平铺在根级 `tests/`，且越界导入 `../../agent-host/src/server` (`11`)、`../../agent-host/src/kernel/model-protocol` (`16`) 与 `../../agent-host/tests/fixtures/*` (`12-15`)。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-match-readiness-ui.test.tsx:89-94,112`：`drainFixture()` 与 `waitUntil()` 均采用最多 `500 × 10ms = 5s` 的真实 `setTimeout` 自旋轮询，且每个 `afterEach` (`143-188`) 都重建 `mkdtemp` 临时目录并启停真实 `http.Server`（共 11 个用例启停 11 次完整 Agent Server + 2 MiB Base64 PNG `222`），拖慢单测分片耗时。
  - `jd-match-readiness-ui.test.tsx:221-413`：业务语义与状态栅栏断言深度极佳（验证 `73 / 100` 不写成 `73%` 录用率、排除虚构 `claimId`、切换简历阻断旧响应覆盖）。
- **更优替代方案**：在文件级 `before`/`after` 复用单个 `createAgentServer` 实例（按测试分配独立 `identity` + `workspaceKey`），消除 11 次重复建服与磁盘 I/O 开销。

### `apps/web/tests/jd-native-51job-identity.test.tsx`
- **基础画像**：`43 lines` | 验证 51job 桌面详情页 URL 数字身份识别 `detailIdentity`、`matchesJobUrl` 与 `extractPublicJobHtml` 防篡改 canonical/JSON-LD 校验 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 碎片化平铺**。零 JSX 的纯服务端解析函数单测，却命名为 `.test.tsx` 放在 `apps/web/tests/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-51job-identity.test.tsx:10-43`：纯函数表驱动断言清晰、无外部副作用，但体量仅 43 行，完全是 `server/jd-extractor.ts` 单平台分支补丁式测试文件。
- **更优替代方案**：改为 `.test.ts` 并合并入 `apps/web/server/__tests__/jd-extractor/platform-identities.test.ts`。

### `apps/web/tests/jd-native-51job-router.test.tsx`
- **基础画像**：`351 lines` | 验证 `createJobSessionRouter` 对 51job 桌面原生引擎与移动端标准引擎的分流、SID 归属权、失败关闭保留及取消墓碑语义 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 与同目录路由测试高度重叠**。零 JSX，纯测 `server/jd-session-router.ts`，且与 `jd-session-router.test.tsx`、`jd-start-request-router.test.tsx`、`jd-session-extension.test.tsx` 重复手写几乎同构的 `fake()` `JobSessionBackend` 桩 (`24-58`)。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-51job-router.test.tsx:24-68`：自定义 `fake()` 桩复制了会话过期、归属校验与 `closeFailure` 逻辑，与另外 3 个路由测试文件各自维护一套内存后端实现，接口演进时需四处同步改桩。
  - `jd-native-51job-router.test.tsx:85-351`：并发取消、跨引擎隔离与墓碑防误关活跃页的边界覆盖扎实。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/session-router/`，提取唯一共享的 `createFakeJobSessionBackend()` 测试夹具。

### `apps/web/tests/jd-native-boss-expand.test.tsx`
- **基础画像**：`235 lines` | 验证 `performBossDescriptionExpansion` 在原生 CDP 会话中展开 BOSS 直聘折叠 JD 时的滚动重验、CSS 视口/文档坐标换算、遮挡命中检测与并发取消安全性 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 目录错放**。零 JSX，纯测 `apps/web/server/jd-native-boss-expand.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-boss-expand.test.tsx:45-235`：针对 HiDPI 2x 缩放不误乘 CSS 坐标 (`61-75`)、`mousePressed`/`mouseReleased` 成对提交 (`200-216`) 与每一 `await` 阶段取消不发点击 (`182-191`) 的协议级状态机验证非常严密。
  - `jd-native-boss-expand.test.tsx:211`：使用 `for (let i = 0; i < 20 && !settleRelease; i++) await Promise.resolve()` 微任务固定步数冲洗等待内部队列推进，对内部 `await` 层数微调敏感。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/native-cdp/boss-expand.test.ts`，在 `hook` 收到 `mouseReleased` 时直接触发 `deferred` 事件代替 20 次微任务计数循环。

### `apps/web/tests/jd-native-boss-factory.test.tsx`
- **基础画像**：`183 lines` | 验证 `createNativeLiepinBrowser({ platform: "BOSS直聘" })` 在工厂层生成折叠展开计划、执行单次点击并在随后常规 `DOMSnapshot` 中返回完整可见正文 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 被测模块命名失真**。零 JSX；被测函数名为 `createNativeLiepinBrowser`，实际却承载了猎聘、BOSS 直聘、51JOB 三平台通用原生 CDP 浏览器工厂。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-boss-factory.test.tsx:17-44`：手写了 28 行平行数组格式的 `DOMSnapshot.captureSnapshot` 协议表构造器 `rawSnapshot`，与 `jd-native-browser-review.test.tsx:20-98`、`jd-native-lifecycle.test.tsx:18-33` 形成三处重复的底层 CDP 表结构组装代码。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/native-cdp/`，抽离共享 `buildSyntheticCdpDomSnapshot()` 构建器，并将生产函数重命名为领域准确的 `createNativeRecruitmentBrowser`。

### `apps/web/tests/jd-native-browser-review.test.tsx`
- **基础画像**：`1130 lines` | 原生 CDP 浏览器工厂（`createNativeLiepinBrowser`）综合审查回归集（涵盖主文档请求代次绑定、51JOB 同路径 History 变更、三平台 Profile 与资源白名单隔离、51JOB 阿里云 WAF 验证被动网络观测、BOSS 验证页门禁、猎聘根滚动/办公地址侧车及固定错误分类） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**超大服务端测试单体 + 扩展名错标**。1,130 行零 JSX 的 Node CDP 协议状态机测试使用 `.test.tsx` 堆在前端 `apps/web/tests/` 根目录，把三家招聘网站的页面结构规则、网络拦截策略、WAF 遥测脱敏与 CDP 异常分类全部塞进同一文件。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/__tests__/native-cdp/fixtures/cdp-snapshot-builder.ts`（抽离原 `19-158`、`858-889` 的内存 `NativeCdp` 传输桩与 `DOMSnapshot` 平行表构造器，供全部 `jd-native-*` 测试复用，目标 `~150` 行）；
  2. `apps/web/server/__tests__/native-cdp/document-navigation-identity.test.ts`（承接原 `160-277`、`569-657` 的主文档提交绑定、`urlFragment`/History API 演进、子帧隔离与请求计数上限测试，目标 `~240` 行）；
  3. `apps/web/server/__tests__/native-cdp/platform-isolation-and-gates.test.ts`（承接原 `279-567` 的三平台独立 Profile、CDN 资源策略、51JOB WAF 被动观测饱和截断与 BOSS 安全验证页重检测试，目标 `~300` 行）；
  4. `apps/web/server/__tests__/native-cdp/capture-diagnostics.test.ts`（承接原 `659-855` 的受管代理重验、预捕获/投影/后投影固定诊断码与异常脱敏测试，目标 `~210` 行）；
  5. `apps/web/server/__tests__/native-cdp/scoped-projection-liepin-boss.test.ts`（承接原 `891-1130` 的 BOSS 移动分享页选择器作用域、搜索链接保真、猎聘根滚动 `DOM.getDocument` 夹逼证明与办公地址侧车测试，目标 `~240` 行）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-browser-review.test.tsx:660,668-672`：在纯 CDP 单元测试中途直接覆写全局 `globalThis.fetch` 测试前端 `inspectJdBrowserSession` 客户端，职责跨层混杂。
  - `jd-native-browser-review.test.tsx:764`：单次测试构造 `"PRIVATE_SNAPSHOT_FIELD".repeat(500_000)`（约 `11 MB` 字符串）并执行 `JSON.stringify(result)` 正则扫描 (`775`)，在并发单测下产生不必要的短命大对象堆分配峰值。
- **更优替代方案**：按上述 5 模块拆入 `apps/web/server/__tests__/native-cdp/` 并统一改为 `.test.ts`；大快照上限测试通过注入可配置的 `maxSnapshotBytes` 阈值（如 `4 KiB`）代替真实分配 11 MB 字符串。

### `apps/web/tests/jd-native-close-guard.test.tsx`
- **基础画像**：`29 lines` | 验证 `closeNativeTarget` 在关闭 CDP Target 前后遇到 `edge://sync-confirmation-dialog/` 时的保护守卫 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 过度碎片化**。29 行零 JSX 的 `jd-native-cdp.ts` 辅助函数测试命名为 `.test.tsx`，且与 `jd-native-liepin.test.tsx:902-913` 测试的是同一个 `closeNativeTarget` 函数。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-close-guard.test.tsx:5-29`：微任务竞态（`queueMicrotask`）重检断言紧凑有效，但与 `jd-native-expand-protocol.test.tsx` 及 `jd-native-liepin.test.tsx` 尾部的 `closeNativeTarget` 用例割裂存放。
- **更优替代方案**：改为 `.test.ts` 并合并至统一的 `apps/web/server/__tests__/native-cdp/cdp-protocol.test.ts`。

### `apps/web/tests/jd-native-edge-exit.test.tsx`
- **基础画像**：`60 lines` | 验证 `nativeExitSnapshotConfirmed` / `nativeExitSnapshotAbsent` 对受管 Edge 根进程、孤儿孙进程、同 Profile 进程与调试端口监听器的退出证明逻辑 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 碎片化**。零 JSX，纯测 `server/jd-native-edge.ts` 纯函数，与紧邻的 `jd-native-edge-reconnect.test.tsx`（66 行）及 `jd-native-profile-occupancy.test.tsx` 同属进程快照判定规则。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-edge-exit.test.tsx:13-60`：纯内存快照表驱动断言，覆盖 PID 复用与孤儿进程追踪且不误扩杀进程集合（`47`），断言精准。
- **更优替代方案**：改为 `.test.ts` 并与 `jd-native-edge-reconnect` 合并为 `apps/web/server/__tests__/native-cdp/edge-process-attestation.test.ts`。

### `apps/web/tests/jd-native-edge-reconnect.test.tsx`
- **基础画像**：`66 lines` | 验证 `nativeReconnectSnapshotConfirmed` 仅在根进程身份、启动参数与环回调试监听器完全匹配时允许空闲重连，严禁接管日常浏览器 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 碎片化**。零 JSX，纯测 `server/jd-native-edge.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-edge-reconnect.test.tsx:14-66`：覆盖 PID 复用、非环回监听地址（`0.0.0.0`/`::`/`192.168.1.2`）与相对路径拒绝，纯函数零 I/O，质量良好。
- **更优替代方案**：改为 `.test.ts` 合并入 `apps/web/server/__tests__/native-cdp/edge-process-attestation.test.ts`。

### `apps/web/tests/jd-native-expand-protocol.test.tsx`
- **基础画像**：`134 lines` | 验证 `createNativeCdp` 对展开点击所需 6 个 CDP 命令的已确认会话绑定、参数结构/原型链/隐藏属性白名单校验，以及永久封禁 `Runtime.evaluate` / 键盘 / 拖拽命令 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `server/jd-native-cdp.ts` WebSocket 协议白名单。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-expand-protocol.test.tsx:108-134`：连不可枚举属性、`Symbol` 键、`toJSON` 原型污染与 getter 属性都做了防御性拒绝测试，安全深度极高；但与 `jd-native-liepin.test.tsx:845-900` 重复定义 `class Socket extends EventTarget`。
- **更优替代方案**：改为 `.test.ts`，将 `jd-native-liepin.test.tsx:845-913` 与 `jd-native-close-guard.test.tsx` 统一收口到 `apps/web/server/__tests__/native-cdp/cdp-protocol.test.ts`。

### `apps/web/tests/jd-native-liepin.test.tsx`
- **基础画像**：`913 lines` | 原生招聘会话管理器 `createNativeLiepinSessions` 全量状态机测试（覆盖猎聘/BOSS/51JOB 搜索与详情读取、8 秒 SPA 稳定窗口、BOSS 单次展开、超时/取消租约保护、人工验证等待、失败关闭恢复，以及末尾混入的 `createNativeCdp` / `closeNativeTarget` 协议测试） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**超大服务端测试单体 + 扩展名错标 + 命名与内容失配**。文件名为 `jd-native-liepin.test.tsx`，却有零行 JSX，且超过一半篇幅在测 BOSS 直聘与 51JOB 以及底层 `jd-native-cdp.ts`。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/__tests__/native-sessions/search-sessions.test.ts`（承接原 `39-178` 的三平台搜索会话租约、SPA 空壳等待宽限期、8 秒未知布局上限与搜索取消测试，目标 `~170` 行）；
  2. `apps/web/server/__tests__/native-sessions/detail-extraction-and-boss-expand.test.ts`（承接原 `180-214`、`251-333`、`401-626` 的结构化办公地点/发布时间保留、BOSS 折叠单次展开、猎聘 `DD` 结构与验证门禁测试，目标 `~310` 行）；
  3. `apps/web/server/__tests__/native-sessions/lease-lifecycle-and-recovery.test.ts`（承接原 `216-249`、`335-400`、`627-780` 的 3×2×2 取消/超时矩阵、TTL 到期释放、退出证明去重与失败关闭恢复测试，目标 `~250` 行）；
  4. `apps/web/server/__tests__/native-sessions/inspection-diagnostics.test.ts`（承接原 `781-843` 的 `inspect` 空白页/导航变更丢弃门禁/固定诊断脱敏测试，目标 `~90` 行）；
  5. 将原 `845-913` 的 `createNativeCdp` 与 `closeNativeTarget` 底层协议测试迁入 `apps/web/server/__tests__/native-cdp/cdp-protocol.test.ts`（消除跨层混放）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-liepin.test.tsx:335-400`：三层嵌套循环动态生成 `3 × 2 × 2 + 3 × 3 = 21` 个高度相似的异步状态机用例，虽覆盖全面但模板高度耦合。
  - `jd-native-liepin.test.tsx:583-605`：`waitForVerification("owner", session.sessionId, 5000)` 依赖注入的虚拟 `sleep` 时钟推进，但第 `845-913` 行突然降级去测底层 WebSocket 帧序列化，与上文会话管理器抽象层断裂。
- **更优替代方案**：按上述 5 个文件拆分并重命名被测模块为 `jd-native-sessions.ts`，消除“Liepin 命名装三平台逻辑”的历史包袱。

### `apps/web/tests/jd-native-lifecycle.test.tsx`
- **基础画像**：`590 lines` | 验证 `createNativeLiepinBrowser` 多轮生命周期（同实例多 Target 复用、断连退出证明、空闲重连基座校验、并发获取互斥、关闭期间迟到 Target 回收及 `edge://sync-confirmation-dialog/` 浏览器账号引导页保护） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标（590 行逼近拆分红线）**。零 JSX，纯测 `apps/web/server/jd-native-liepin-browser.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-lifecycle.test.tsx:18-119`：再次复制了一份 100 行的 `capture()` + `edgeFixture()` CDP 传输模拟器（与 `jd-native-browser-review.test.tsx:20-158` 高度重合）。
  - `jd-native-lifecycle.test.tsx:121-590`：异步重连、停止与 Edge 首次登录弹窗竞态边界覆盖极为细致，无真实定时器或外部进程依赖。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/native-cdp/`，进一步按“空闲重连恢复 (`154-463`)”与“Edge 引导弹窗保护 (`465-590`)”拆为两个 `<300` 行文件，并复用统一的 `cdp-snapshot-builder.ts`。

### `apps/web/tests/jd-native-profile-occupancy.test.tsx`
- **基础画像**：`146 lines` | 验证 `nativeProfileOccupancySnapshot` / `createWindowsProfileOccupancyInspector` 对浏览器命令行 `--user-data-dir` 占用的精确词法识别及无句柄 `stop()` 门禁 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `server/jd-native-edge.ts` 与 `server/jd-native-liepin-browser.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-profile-occupancy.test.tsx:15-44,134-146`：详尽覆盖大小写、引号未闭合、`\0` 字节、URL 参数伪装 `--user-data-dir` 以及 8 平台并发读取合并（coalescing），断言扎实。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/native-cdp/profile-occupancy.test.ts`。

### `apps/web/tests/jd-native-target-policy.test.tsx`
- **基础画像**：`298 lines` | 验证 `createNativeTargetPolicy` 对页面、Worker、OOPIF、Service Worker、恶意弹窗及 `edge://sync-confirmation-dialog/` 的 CDP `Target.setAutoAttach` 拦截顺序与调试器放行门禁 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `apps/web/server/jd-native-target-policy.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-native-target-policy.test.tsx:42-298`：严格验证 `Fetch.enable` / `Network.setBlockedURLs` 必须在唯一 `Runtime.runIfWaitingForDebugger` 之前执行，且 Service Worker 与被拒弹窗绝不触发 Runtime 恢复，Mock 纯内存且清理完整 (`policy.dispose()`)。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/native-cdp/target-policy.test.ts`。

### `apps/web/tests/jd-ocr-http.test.ts`
- **基础画像**：`63 lines` | 验证 `createJdOcrTaskClient` 与真实 `createAgentServer` 间 6 张图片（共 24 MiB）断点续传对账、暂停恢复、跨账号 `404` 隔离及切换登录态时的哈希中途拦截 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：越界相对路径导入 `../../agent-host/src/server` (`8`) 与 `../../agent-host/tests/fixtures/*` (`9-11`)，平铺在 `apps/web/tests/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-ocr-http.test.ts:50`：**脆弱源码字符串正则断言反模式**。直接 `await readFile(new URL("../src/lib/jd-import.ts", import.meta.url), "utf8")` 并断言 `assert.doesNotMatch(source, /fetchChatCompletion|jsonObjectOptions/)`——注释或类型名提及即误报，且无法阻止换名后的直连调用。
  - `jd-ocr-http.test.ts:18,32`：在常规单测中真实构造 `[10, 10, 1, 1, 1, 1]` 共 **24 MiB** PNG Base64 载荷走 HTTP 环回传输（被迫在第 `32` 行把超时放宽到 `60_000ms`），显著拖慢 Windows CI 分片内存与 I/O。
- **更优替代方案**：移除第 `50` 行 `readFile` 源码正则，改为在网络层断言零外部 `fetch` 调用；将单帧字节上限作为可注入参数测试（如 `6 × 64 KiB`），仅保留 1 个轻量边界测试覆盖 `16 MiB` 分片阈值。

### `apps/web/tests/jd-persistent-browser.test.tsx`
- **基础画像**：`845 lines` | 常驻 Playwright Edge 浏览器池 `createPersistentJobBrowser`、会话管理器与受管批量搜索（`jd-managed-live-search.ts`）的上下文复用、前后台互斥、取消回收及关闭确认状态机测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**超大服务端测试单体 + 扩展名错标**。845 行零 JSX 的 Playwright 服务端浏览器池测试命名为 `.test.tsx` 放在前端 `tests/`，且后半段混入了 `jd-browser-session`、`jd-session-router` 与 `jd-managed-live-search` 四个模块的交叉集成测试。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/__tests__/persistent-browser/fixtures/playwright-context-double.ts`（抽离原 `15-118` 的 `TestPage`、`TestContext` 与临时目录 `fixture` 辅助器，目标 `~110` 行）；
  2. `apps/web/server/__tests__/persistent-browser/context-lifecycle-and-isolation.test.ts`（承接原 `120-450` 的同平台复用、前后台 Headless 互斥、4 平台子目录防路径穿越、并发合并启动、代理变更重置与保活基座页重建测试，目标 `~330` 行）；
  3. `apps/web/server/__tests__/persistent-browser/close-confirmation-and-cancellation.test.ts`（承接原 `452-706` 的 `close_failed` 状态保留、未确认 resolve 拦截、迟到页面回收与 51job 池级恢复测试，目标 `~260` 行）；
  4. `apps/web/server/__tests__/persistent-browser/managed-live-search-sharing.test.ts`（承接原 `708-845` 的 `captureManagedLiveSearch` 与单岗详情共享平台 Context、后台门禁即关与释放等待测试，目标 `~150` 行）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-persistent-browser.test.tsx:154-181`：测试分支依赖宿主环境变量 `process.platform !== "linux" || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)`（`162`），在无头 Linux CI 与本地 macOS/Windows 上走不同断言分支，存在平台覆盖盲区。
  - `jd-persistent-browser.test.tsx:716-748,781-798`：通过 `Object.assign(context, { async newCDPSession(page) { ... } })` 猴子补丁模拟 `Runtime.evaluate` 脚本子串匹配（`expression.includes("marker:")`、`expression.includes("candidateLinks:")`），与被测实现内联 JS 表达式文本强耦合。
- **更优替代方案**：按上述 4 模块拆分为 `.test.ts`；将 `hasDisplay` 作为显式依赖注入 `createPersistentJobBrowser` 以便在任意 OS 上同时覆盖有显/无显两条分支；避免通过匹配内联 `Runtime.evaluate` 源码子串做桩。

### `apps/web/tests/jd-persistent-service.test.tsx`
- **基础画像**：`64 lines` | 验证 `/api/jd/browser-session` 的 `stop-browser` 同源校验及前端 `stopJdPersistentBrowser()` 响应契约校验 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，测试 HTTP 中间件与纯 TS 客户端函数，却命名为 `.test.tsx`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-persistent-service.test.tsx:11-64`：覆盖异源 `403`、先关页再关 Context 顺序及伪造 `{ closed: "true" }` 拒绝，断言清晰且恢复了 `globalThis.fetch`。
- **更优替代方案**：改为 `.test.ts` 并与 `jd-standard-profile-stop.test.tsx` 归入统一的浏览器生命周期服务测试目录。

### `apps/web/tests/jd-real-chrome-launcher.test.ts`
- **基础画像**：`74 lines` | 验证 `jd-real-chrome-launcher` 的 macOS 后台启动参数（`open -g -j -n -a`）、显式前台激活延迟、浏览器二进制探测、CDP 端口探测及招聘域名白名单 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：服务端启动器单测，应置于 `apps/web/server/__tests__/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-real-chrome-launcher.test.ts:43-51`：**弱条件空洞断言（Conditional Vacuous Pass）**。`findRealBrowserBinary()` 直接扫描宿主机真实文件系统，若 `binary` 为 `undefined` 则整个 `test` 零断言静默通过！
  - `jd-real-chrome-launcher.test.ts:53-65`：**写死宿主机真实端口 `49151`**。`checkCdpRunning(49151)` 与 `getRealChromeStatus(49151)` 直接连接本机真实 TCP 端口 `49151`（macOS 动态临时端口段起始值），一旦系统随机分配该临时端口即引发偶发假阳性失败。
- **更优替代方案**：向 `findRealBrowserBinary` 注入虚拟 `existsSync` 表以确定性测试 macOS/Windows/Linux 候选路径；用绑定后立即关闭的临时端口或注入 `fetch` 替代硬编码 `49151`。

### `apps/web/tests/jd-search-api.test.tsx`
- **基础画像**：`157 lines` | 验证 `jobSearchMiddleware` 同源/参数校验、能力探针、登录恢复意图传参与 `streamLiveBatchSearch` SSE 流式事件及断连取消传播 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 服务端测试混放**。零 JSX，纯测 `apps/web/server/jd-search-api.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-search-api.test.tsx:45-49`：直接操作模块级可变单例状态 `liveSearchTabsFor(capability, "another-origin")` / `idleLiveSearchTabs(...)` 而未在 `finally` 中兜底清理异常残留。
  - `jd-search-api.test.tsx:154`：使用 `setTimeout(resolve, 5)` 轮询等待 SSE 流关闭信号，建议改用 `deferred` Promise 确定性等待。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/`，将 `liveSearchTabs` 注册表改为实例化注入而非进程级全局单例。

### `apps/web/tests/jd-search-capture.test.tsx`
- **基础画像**：`457 lines` | 验证 8 大招聘平台（51JOB / BOSS / 猎聘 / LinkedIn / Seek / Indeed / GradConnection / 智联招聘）搜索结果卡片提取器 `extractJobSearchCards` 与浏览器端可见 DOM 快照脚本 `VISIBLE_JOB_SEARCH_SNAPSHOT` | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `apps/web/server/jd-search-capture.ts`（含 HappyDOM `dom.eval` 执行页面快照脚本）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-search-capture.test.tsx:120-146,393-395`：生产代码与单测硬编码依赖猎聘前端构建期 CSS Modules 混淆哈希类名 `span._40108qjbMk` 与 `._40108V9EEZ`！一旦猎聘前端重新打包发版，哈希类名改变，薪资提取立即失效而该离线合成测试依然全绿（典型离线夹具滞后风险）。
  - `jd-search-capture.test.tsx:352-363`：HappyDOM 无真实布局引擎，测试手动给所有 `*` 元素打补丁返回 `{ width: 200, height: 40 }` (`356`)，无法捕获真实浏览器中 `0x0` 折叠容器或绝对定位遮挡。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/`；避免依赖招聘网站 Webpack/Vite 随机哈希类名 `_40108qjbMk`，改为基于结构相对位置 + 薪资词法特征提取，并补充契约漂移告警。

### `apps/web/tests/jd-session-extension.test.tsx`
- **基础画像**：`238 lines` | 验证三平台浏览器会话显式续期 `extend`（仅重置 TTL 定时器、不重导航、拒绝跨租户/忙碌/已结束会话、刷新 `startRequest` 缓存回执及 HTTP 路由校验） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `server/jd-browser-session.ts`、`server/jd-native-liepin.ts` 与 `server/jd-session-router.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-session-extension.test.tsx:20-56`：再次手写一套 `EventEmitter` 假 `Page` + `NativeLiepinPage` 组合夹具，与 `jd-session-router.test.tsx:196-227` 几乎完全重复。
  - `jd-session-extension.test.tsx:95-113`：覆盖系统时钟回拨（`f.advance(-200_000)`）不缩短已有截止时间的单调性保护，断言细致。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/session-router/session-extension.test.ts`，复用共享后端夹具。

### `apps/web/tests/jd-session-router.test.tsx`
- **基础画像**：`625 lines` | `createJobSessionRouter` 综合路由测试（搜索/详情双通道原生开关、搜索 URL 条件冻结匹配、跨引擎失败关闭恢复、退出证明预检、模块循环依赖子进程自检及旧版 `mode=browser` 兼容门禁） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**超大服务端测试文件 + 扩展名错标 + 多文件职责重叠**。625 行零 JSX 的服务端路由测试命名为 `.test.tsx`，且与 `jd-native-51job-router.test.tsx`（351 行）、`jd-start-request-router.test.tsx`（327 行）共同测试同一个 `server/jd-session-router.ts`（三文件合计 1,303 行）。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/__tests__/session-router/search-routing-and-url-policy.test.ts`（承接原 `40-194` 的平台搜索原生开关路由、并发恢复预留与 `matchesPlannedJobSearchUrl` 冻结查询参数校验，目标 `~170` 行）；
  2. `apps/web/server/__tests__/session-router/ended-lease-and-exit-recovery.test.ts`（承接原 `196-330` 的跨三平台失败关闭同主重试与 `recoverExited` 共享预留测试，目标 `~150` 行）；
  3. `apps/web/server/__tests__/session-router/detail-routing-and-shutdown.test.ts`（承接原 `342-543` 的猎聘/BOSS 详情路由、不合作启动延迟关闭与双引擎 `stopBrowser` 重试测试，目标 `~210` 行）；
  4. `apps/web/server/__tests__/session-router/http-compat-and-module-init.test.ts`（承接原 `332-340`、`545-625` 的模块初始化检查与 `/api/jd/extract` `mode=browser` HTTP 兼容门禁测试，目标 `~110` 行）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-session-router.test.tsx:332-340`：**重型子进程派生性能热点**。在单测内部并发 `execFile(process.execPath, ["--import", "tsx", ...])` 拉起 **4 个全新 Node + `tsx` 子进程**仅用于验证 4 个服务端模块无循环依赖；在 CI 4 并发运行时会瞬间派生 16 个 Node 进程争抢 CPU。
- **更优替代方案**：按上述 4 文件拆分为 `.test.ts`；将循环依赖检查交给静态构建门禁（如 ESLint `import/no-cycle` 或单次打包检查），移除在运行期单测里派生 4 个 `tsx` 进程的做法。

### `apps/web/tests/jd-standard-profile-stop.test.tsx`
- **基础画像**：`121 lines` | 验证标准浏览器池 `createPersistentJobBrowser` 在 `owned-only` 与 `explicit` 两种 `stop` 模式下的 8 平台 Profile 占用扫描契约 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `server/jd-persistent-browser.ts` 与 `server/jd-browser-session.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-standard-profile-stop.test.tsx:96-102`：使用 `context.mock.method(persistentJobBrowser, "stop", ...)` 直接修改全局导出的单例 `persistentJobBrowser`，虽由 `node:test` 自动恢复，但体现了生产模块顶层急切创建全局单例的耦合问题。
- **更优替代方案**：改为 `.test.ts` 并入 `apps/web/server/__tests__/persistent-browser/`。

### `apps/web/tests/jd-start-request-router.test.tsx`
- **基础画像**：`327 lines` | 验证 `createJobSessionRouter` 幂等启动请求表（`startRequest` / `cancelStart` / `startSearchRequest` / `cancelSearchStart`）的丢包重放、跨条件防串用、预取消墓碑、超时及容量上限不驱逐规则 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `server/jd-session-router.ts` 与 `src/lib/jd-start-request.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-start-request-router.test.tsx:294-302`：前文全部使用虚拟时钟 `tick(ms)`，唯独第 `298` 行混入真实 `setTimeout(resolve, 20)` 等待 `startTimeoutMs: 10`，在高负载 Windows runner 上存在定时器抖动隐患。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/session-router/start-request-registry.test.ts`，为 `requestOptions` 注入可控定时器替代真实 `setTimeout(20)`。

### `apps/web/tests/jd-start-response-integration.test.tsx`
- **基础画像**：`408 lines` | 验证前端 `startJdBrowserSession` 客户端与服务端 `browserSessionMiddleware` + `createJobSessionRouter` 在响应丢失、连接断开、迟到请求到达与补偿取消（`keepalive: true`）下的端到端幂等闭环 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `src/lib/jd-import.ts` ↔ `server/jd-extractor.ts` 内存流式桥接契约。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-start-response-integration.test.tsx:25-46`：用 `Readable.from` + `EventEmitter` 构造内存级 `IncomingMessage`/`ServerResponse` 驱动真实中间件，免去了端口监听开销且精确模拟客户端断连，设计巧妙，断言严密。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/tests/integration/jd-start-response.test.ts`。

### `apps/web/tests/jd-verification-network-client.test.tsx`
- **基础画像**：`53 lines` | 验证客户端 `inspectJdBrowserSession` 与 `readVerificationNetworkSnapshot` 对 51JOB 验证网络快照的敏感字段剥离、事件序列合法性校验与深拷贝隔离 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `src/lib/jd-import.ts` 与 `src/lib/jd-verification-network.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-verification-network-client.test.tsx:12-53`：覆盖非法阶段序列、时间戳越界、状态码越界及返回对象防外部原地篡改（`47-50`），干净紧凑。
- **更优替代方案**：改为 `.test.ts` 并与 `jd-verification-network.test.tsx` 合并。

### `apps/web/tests/jd-verification-network-edge.test.tsx`
- **基础画像**：`129 lines` | 启动真实无头 Chrome/Edge（`playwright-core` `chromium.launch`）加载本地路由拦截的 51JOB 验证页，端到端验证浏览器真实网络事件记录与脱敏 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**重型浏览器 E2E 混入纯单测套件 + 扩展名错标**。零 JSX 却用 `.test.tsx`；作为真实启动宿主 Chrome/Edge 进程的重量级测试，被无条件混入 `pnpm test:unit`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-verification-network-edge.test.tsx:30`：**缺少宿主浏览器缺失降级/清晰前置门禁**。写死 `chromium.launch({ ...options, headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" })`；与 `scripts/verify-golden-flow.mjs:168-174` 不同，该单测在仅安装了开源 Chromium 而未安装品牌 Google Chrome（`channel: "chrome"`）的 Linux/macOS 开发机或容器内运行 `pnpm test:unit` 时会直接抛错失败！
- **更优替代方案**：改为 `.test.ts` 并归入独立浏览器契约套件（如 `test:browser`），复用 `findChromeExecutable()` 兼容 Chromium / Edge / Chrome 多渠道。

### `apps/web/tests/jd-verification-network.test.tsx`
- **基础画像**：`144 lines` | 验证服务端 `createVerificationNetworkRecorder` 对 51JOB 7 个精确阿里云验证码域名的被动记录、Proxy 毒化入参防御、32 条饱和截断与单调相对时钟 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `server/jd-verification-network.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `jd-verification-network.test.tsx:12,70`：使用抛错 `Proxy` 验证记录器绝不读取请求头/正文属性且异常时钟不拖垮主流程，防御性测试水准高。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/`。

### `apps/web/tests/job-link.test.ts`
- **基础画像**：`16 lines` | 验证 `extractJobLink` 从分享文本中提取移动端猎聘、BOSS 短链与企业官网职位 URL 并拒绝带凭据/`javascript:` 链接 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：超微型纯函数单测（仅 16 行），平铺在根级 `tests/` 加剧了目录文件数膨胀。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `job-link.test.ts:4-16`：未覆盖 URL 末尾粘连中文全角标点（如 `），。！`）、IPv6/内网 SSRF 地址过滤及多链接并存时的优先级边界。
- **更优替代方案**：合并入 `apps/web/tests/jd/jd-source.test.ts` 并补齐中文标点粘连与内网 URL 边界用例。

### `apps/web/tests/job-search-comparison.test.ts`
- **基础画像**：`83 lines` | 验证 `runJobSearchComparison` 在模型仅见脱敏样例生成排序函数源码、本机 Host 沙箱对冻结批次执行并核对原文引文回执的双阶段隐私隔离契约 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：服务层单测，宜归入 `apps/web/tests/job-search/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `job-search-comparison.test.ts:18-83`：验证了模型入参不含真实岗位字段 (`25`)、生成与沙箱执行间隙切换账号触发 `IdentityBoundaryError` (`60-61`) 以及拒绝沙箱伪造不存在的原文引文 (`65-76`)，契约断言严密。
- **更优替代方案**：迁入 `apps/web/tests/job-search/comparison.test.ts`。

### `apps/web/tests/job-search-conversation.test.tsx`
- **基础画像**：`395 lines` | `JobSearchConversation` 组件全流程交互测试（需求澄清门禁、分级证据展示、幂等收藏回执跨会话恢复、多求职方向持久化、跨窗口乐观锁冲突及临时模型比较排序） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：业务组件集成测试，平铺在 `apps/web/tests/` 根目录，宜归入 `apps/web/tests/job-search/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `job-search-conversation.test.tsx:71-76`：`waitForTask()` 采用 `setTimeout(resolve, 10)` 轮询 UI 文本消失。
  - `job-search-conversation.test.tsx:53-56`：具备完整的 `hooks.deregister()`、`dom.happyDOM.abort()` 与 `originals` 全局属性还原，多租户切换（`137-138`）与跨窗口 `revision` 冲突防护（`368-383`）覆盖到位。
- **更优替代方案**：迁入 `apps/web/tests/job-search/conversation.test.tsx`，抽离公共 HappyDOM 测试宿主消除顶部 20 行样板代码。

### `apps/web/tests/job-search-intent.test.ts`
- **基础画像**：`135 lines` | 验证自然语言求职意图解析器 `interpretJobSearchTurn` 与 `isJobSearchRequest`（过滤简历/面试非搜岗意图、剥离姓名手机号邮箱 PII、保留稳定规则 ID、区分“少出差”与“零出差”刚性底线） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：领域解析单测，宜归入 `apps/web/tests/job-search/intent.test.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `job-search-intent.test.ts:25-27,70-96,127-135`：覆盖 PII 剥离、模型返回弱化/未接地编辑时拒绝静默篡改用户红线（符合 `CONTEXT.md:105-107` Offer Criteria 领域约束），断言质量优秀。
- **更优替代方案**：迁入 `apps/web/tests/job-search/intent.test.ts`。

### `apps/web/tests/job-source-badges.test.tsx`
- **基础画像**：`208 lines` | 验证 `SourcePublicationBadges`、`AtlasListingBadges`、`OpportunityWorkspace` 与 `JdMatchModal` 对岗位来源徽章配色、防 CSS `url()` 注入、发布时间精度（精确时间戳 vs 仅日期 vs 原始文本转义）及跨端传递的一致性 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：跨 Atlas / Opportunity / JD Modal 三个组件的徽章契约测试，平铺在 `apps/web/tests/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `job-source-badges.test.tsx:84-103`：测试了 `javascript:` / 带账密 URL 拦截与恶意配色值 `url(https://example.invalid/pixel)` 清洗，安全与可访问性（`<time datetime>`）断言扎实。
- **更优替代方案**：迁入 `apps/web/tests/atlas/job-source-badges.test.tsx`。

### `apps/web/tests/job-working-conditions.test.ts`
- **基础画像**：`64 lines` | 验证 `extractWorkingConditions` 从岗位摘要中提取双休/大小周/工时/远程/值班原文声明并严格排除否定句、疑问句与“955公司名单”等非承诺文本 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：Atlas 子域纯函数单测，宜归入 `apps/web/tests/atlas/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `job-working-conditions.test.ts:10-64`：覆盖 23 种中英文否定/不确定变体与复合分句局部否定作用域（如“不支持居家办公但周末双休”），表驱动清晰。
- **更优替代方案**：迁入 `apps/web/tests/atlas/job-working-conditions.test.ts`。

### `apps/web/tests/layout-compiler-diagnostics.test.ts`
- **基础画像**：`145 lines` | 验证简历排版编译器 `diagnoseLayout` 与 `printGeometry`（毫米转 CSS 像素、CJK 末行孤字、英文孤词、双行孤页、跨栏孤立标题、横向长链溢出及 DOM 估算禁止冒充 PDF/DOCX 终稿证据） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与其余 5 个 `layout-compiler-*.test.ts` 平铺在 `apps/web/tests/` 根目录，极其适合收敛进 `apps/web/tests/layout-compiler/` 子目录。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `layout-compiler-diagnostics.test.ts:24-145`：纯几何与契约状态机测试，严格区分 `dom-estimate` 与带哈希回执的 `pdf-final`/`docx-final`，断言精准。
- **更优替代方案**：迁入 `apps/web/tests/layout-compiler/diagnostics.test.ts`。

### `apps/web/tests/layout-compiler-dom.test.ts`
- **基础画像**：`217 lines` | 验证 `measureDomLayout` DOM 几何测量适配器（缩放归一化、单行行盒字体上沿容差、字体就绪与图片解码门禁、隐藏/脱离节点拒绝及非对称矩阵变换拦截） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：平铺在根级 `tests/`，宜归入 `apps/web/tests/layout-compiler/dom.test.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `layout-compiler-dom.test.ts:10-11,30-37`：注释诚实声明 HappyDOM 无真实排版引擎并通过覆写 `Range.prototype.getClientRects` 提供合成几何，适配器逻辑覆盖完整，但缺乏一个基于真实 Chromium 计算样式的端到端排版测量烟雾用例互补。
- **更优替代方案**：迁入 `apps/web/tests/layout-compiler/dom.test.ts`，并在浏览器验收套件中补充 1 个真实 Chromium 字体排版几何回归。

### `apps/web/tests/layout-compiler-final-artifact.test.ts`
- **基础画像**：`154 lines` | 验证 `inspectFinalLayoutArtifact` 与 `normalizeFinalLayoutBody` 对最终导出 PDF/DOCX 字节流的 SHA-256 核验、连字/康熙部首窄兼容归一化、数字/否定词/引用篡改拦截、外链校验与超时/源变更丢弃 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：平铺在根级 `tests/`，宜归入 `apps/web/tests/layout-compiler/final-artifact.test.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `layout-compiler-final-artifact.test.ts:58-109`：连康熙部首（`\u2f00-\u2fd5`）反向碰撞与全角数字/单位（`１０ms`、`10㎳`）防NFKC静默改写都有专门用例，事实保真度极高。
  - `layout-compiler-final-artifact.test.ts:151-153`：临时将 `globalThis.crypto` 设为 `undefined` 测试 fail-closed，若与未隔离测试同进程并发运行需注意全局属性可见性（当前文件内同步后紧跟微任务恢复，风险可控）。
- **更优替代方案**：迁入 `apps/web/tests/layout-compiler/final-artifact.test.ts`。

### `apps/web/tests/layout-compiler-final-source.test.ts`
- **基础画像**：`27 lines` | 验证 `captureFinalLayoutExpectedDocument` 提取可见正文、`text-transform: uppercase`、超链接并排除 `display: none` 隐藏节点 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：27 行微型文件平铺在根级 `tests/`，与 `layout-compiler-final-artifact.test.ts` 同属终稿基准校验。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `layout-compiler-final-source.test.ts:6-27`：每次新建独立 `Window` 并在 `finally` 中 `abort()`，无全局污染。
- **更优替代方案**：合并入 `apps/web/tests/layout-compiler/final-artifact.test.ts`。

### `apps/web/tests/layout-compiler-iteration.test.ts`
- **基础画像**：`232 lines` | 验证 `compileLayoutProposals` 与 `checkTextProtection` 迭代排版提案循环（数字/单位/否定词/归属词词法硬保护优先于语义评审、独立评审强制校验、候选预算上限、截止时间中断与版本失焦作废） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：平铺在根级 `tests/`，宜归入 `apps/web/tests/layout-compiler/iteration.test.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `layout-compiler-iteration.test.ts:69-95`：验证了“参与 → 主导”、“10ms → 8ms”、“约 删去”及否定词移位在调用语义模型前即被词法保护器硬拦截，完全契合简历防幻觉核心红线。
- **更优替代方案**：迁入 `apps/web/tests/layout-compiler/iteration.test.ts`。

### `apps/web/tests/layout-compiler-pdfjs-final.test.ts`
- **基础画像**：`90 lines` | 使用真实安装的 `pdfjs-dist` 解析内存构造的 `%PDF-1.7`（含链接注释、图像矩阵与 Chromium Skia 负向矩阵 Type3 字体子集），验证 `createPdfJsFinalParser` 几何还原 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：平铺在根级 `tests/`，宜归入 `apps/web/tests/layout-compiler/pdfjs-final.test.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `layout-compiler-pdfjs-final.test.ts:9-47,80-90`：纯内存手写合法 PDF xref 流直接喂给真实 `pdfjs-dist` 引擎，兼顾零外部文件依赖与真实解析器保真度，是仓内高水准单测范本。
- **更优替代方案**：迁入 `apps/web/tests/layout-compiler/pdfjs-final.test.ts`。

### `apps/web/tests/learning-client.test.ts`
- **基础画像**：`324 lines` | 验证 `createLearningClient` 学习资料导入、云端 PDF 翻译 HTTPS 强制门禁与禁止重定向、账号切换时 `IdentityBoundaryError` 围栏、字节流长度/SHA-256 校验与只读恢复 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：客户端服务单测，宜归入 `apps/web/tests/growth/learning-client.test.ts`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `learning-client.test.ts:76-104,138-150,312-324`：通过 `SlowFile` 异步 `arrayBuffer()` 期间切换 `alice → bob` 验证旧账号文件字节绝不以新账号身份上传，多租户异步竞态防御测试极佳。
- **更优替代方案**：迁入 `apps/web/tests/growth/learning-client.test.ts`。

### `apps/web/tests/legacy-inference-clients.test.ts`
- **基础画像**：`17 lines` | 验证已退役的 `client.respond` 与浏览器端直连写作执行器 `generateWritingReply` 在发起任何网络请求前直接拒绝抛错 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：17 行退役守卫单测平铺在根级 `tests/`，与 `legacy-workflow-http.test.ts` 同属旧接口退役回归。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `legacy-inference-clients.test.ts:6-17`：反映出生产代码 `src/services/agent-routing-client.ts` 与 `src/lib/resume-copilot.ts` 中仍保留着总是抛错的死导出桩（dead stub），而非在类型层彻底移除。
- **更优替代方案**：合并至 `apps/web/tests/agent/legacy-retirement.test.ts`；确认无外部调用后直接移除已退役的 `generateWritingReply` / `respond` 死桩导出。

### `apps/web/tests/legacy-workflow-http.test.ts`
- **基础画像**：`46 lines` | 验证旧版 LangGraph 职业工作流历史只读查询 `getLegacyCareerWorkflow`（仅发 GET、零模型调用、跨账号与无主记录隔离、以及 `startCareerWorkflow`/`resumeCareerWorkflow` 拒绝执行） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：越界相对路径导入 `../../agent-host/src/server` (`9`) 与 `../../agent-host/tests/fixtures/*` (`7,8,10`)。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `legacy-workflow-http.test.ts:14-46`：单行超长压缩代码风格（每行 180~260 字符无格式化），可读性较差（因 `pnpm lint` 未覆盖 `apps/web/tests`），但对迟到响应期间切换账号的拦截验证到位 (`38-42`)。
- **更优替代方案**：纳入统一代码格式化与 `tests/agent/` 子目录，通过受控测试辅助包替代跨应用源码直引。

### `apps/web/tests/live-platform-import-utils.test.ts`
- **基础画像**：`155 lines` | 验证 `groupLiveCardsForReviewedImport` 按来源页分组、跨页去重、50 条分块上限以及仅从明确城市-区县标题或“工作地点：”字段恢复地点证据 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：Atlas 采集导入工具函数单测，宜归入 `apps/web/tests/atlas/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `live-platform-import-utils.test.ts:66,121,141`：每次结果均通过 `@better-me/source-adapters/browser-contracts` 的 `ReviewedCardsCaptureSchema.parse` 反向核验契约兼容性，Mock 保真度高。
- **更优替代方案**：迁入 `apps/web/tests/atlas/live-platform-import-utils.test.ts`。

### `apps/web/tests/live-platform-location-refresh.test.ts`
- **基础画像**：`102 lines` | 验证重新采集已有猎聘卡片时通过内存 SQLite `openJobRepository(":memory:")` 修复缺失的区县级地点而不产生重复岗位或伪造地图坐标点 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**跨服务越界导入**。从 `apps/web/tests/` 直接导入后端服务私有源码 `../../job-service/src/repository` (`5`) 与 `../../job-service/src/reviewed-cards` (`6`)。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `live-platform-location-refresh.test.ts:49-102`：使用真实内存 SQLite 跑通导入→富化→查询全链路并校验 `location.coordinates === undefined`（不凭区县名捏造经纬度），业务不变式验证扎实。
- **更优替代方案**：迁入 `apps/web/tests/atlas/` 或上移为跨包契约测试，通过 `@better-me/job-service` 公开测试入口代替 `../../job-service/src/*` 深层导入。

### `apps/web/tests/local-bridge-client.test.ts`
- **基础画像**：`37 lines` | 使用 `node:vm` `runInNewContext` 沙箱执行生成的 `cookieBridgeBookmarklet` 脚本，验证仅在受允许招聘域名读取一次 `document.cookie` 并校验配对头 `X-BetterMe-Bridge` | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与服务端 `jd-local-bridge.test.ts` 成对，但分散在扁平目录不同字母位置。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `local-bridge-client.test.ts:6-24`：用 `node:vm` 真实执行生成的 `javascript:...` 书签脚本而非做字符串包含匹配，行为级验证真实有效。
- **更优替代方案**：迁入 `apps/web/tests/jd/local-bridge-client.test.ts`。

### `apps/web/tests/local-speech.test.ts`
- **基础画像**：`168 lines` | 验证 `LocalSpeech` 本地语音合成状态机（强制 `localService: true` 拒绝云端默认音色、剥离 `<think>`/代码块/链接、冷启动 `voiceschanged` 等待、逐段权限重检与跨 owner 停止保护） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：语音基础库单测，宜归入 `apps/web/tests/speech/local-speech.test.ts`（与 `session-auto-speech.test.tsx` 同组）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `local-speech.test.ts:14-15,43-93,95-168`：覆盖未闭合 `<analysis>` 防推理过程朗读泄漏 (`45`)、逐段权限撤销即停 (`76-85`) 与 `t.mock.timers` 10 秒静音超时 (`68-74`)，零真实等待、断言深入。
- **更优替代方案**：迁入 `apps/web/tests/speech/local-speech.test.ts`。

### `apps/web/tests/model-image-capability.test.ts`
- **基础画像**：`57 lines` | 验证 `getModelImageCapability` 对官方域名与自定义网关的视觉多模态能力分级（`supported` / `unsupported` / `unknown`）及 `chatMessagesForRequest` 历史图片保留 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：模型能力辅助单测，宜归入 `apps/web/tests/agent/`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `model-image-capability.test.ts:11-23`：验证了自定义代理网关即使模型名写 `gpt-4o` 也返回 `"unknown"` 而非盲信 `"supported"` (`22`)，以及过滤请求消息不原地修改 UI 历史数组 (`52`)。
- **更优替代方案**：迁入 `apps/web/tests/agent/model-image-capability.test.ts`。

### `apps/web/tests/multi-account-picker.test.tsx`
- **基础画像**：`1027 lines` | 多账号模型路由中心端到端组件测试（7-Tab 左栏三列切换、Antigravity 多槽位 OAuth 与 429 徽章、Claude Code 授权码与 Codex 设备码多槽位隔离、`AgentWorkspace`/`AgentCompanion` 429 一键切号保留草稿不自动重发、ChatGPT Direct 过期重连面板） | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**超大 UI 集成测试单体**（1,027 行），横跨 `ChatGptComposerMenu`（`ModelPickerPopover`）、`AgentWorkspace`、`AgentCompanion` 三个大型组件树，平铺在 `apps/web/tests/` 根目录。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/tests/composer/fixtures/multi-account-clients.ts`（抽离原 `77-391` 的 `makeChatGptFixture`、`makeAcpFixture`、`makeNativeFixture` 三套协议内存桩与受控 DOM 输入工具，目标 `~240` 行）；
  2. `apps/web/tests/composer/picker-rail-and-thinking-slider.test.tsx`（承接原 `429-534` 的 7-Provider 左栏、2/3 列自适应宽度与 `ThinkingDepthSlider` 档位钳制测试，目标 `~140` 行）；
  3. `apps/web/tests/composer/antigravity-and-cli-slots.test.tsx`（承接原 `536-748` 的 Antigravity `agy_*` 槽位增删/429 计数徽章与 Claude/Codex `acct_*` 登录流防跨槽位串态测试，目标 `~240` 行）；
  4. `apps/web/tests/composer/quota-429-backup-switcher.test.tsx`（承接原 `750-958` 的 `AgentWorkspace` 与 `AgentCompanion` 429 一键切换备号且严禁自动重发草稿测试，目标 `~220` 行）；
  5. `apps/web/tests/composer/chatgpt-direct-reauth-craft.test.tsx`（承接原 `960-1027` 的 ChatGPT Direct 内部哈希脱敏、模型域纯净度与页脚状态对齐测试，目标 `~100` 行）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `multi-account-picker.test.tsx:130` 与 `967,1001,1019`：**真实开发者本机路径与个人邮箱硬编码外泄**！第 `130` 行硬编码开发者宿主机绝对路径 `binaryPath: "<USER_HOME>/.local/bin/agy"`，第 `967`、`1001`、`1019` 行直接在开源仓测试中写入真实个人 Gmail 邮箱 开发者真实个人 Gmail 地址与槽位短指纹（`nanfeng***@gmail.com · c66683`）！
  - `multi-account-picker.test.tsx:19-27,421-427`：**模块钩子泄漏**。顶层调用 `registerHooks(...)` 未保存返回句柄，在 `after()` 中未调用 `.deregister()`，且 `import "fake-indexeddb/auto"` (`5`) 永久污染同进程后续全局 IndexedDB。
  - `multi-account-picker.test.tsx:396-401`：**高频固定睡眠拖慢单测**。辅助函数 `flush()` 每次调用都无条件等待真实 `setTimeout(resolve, 25)`，全文件累计调用 `flush()` 48 次，仅空等定时器就白白消耗 `1.2s+` 墙钟时间！
- **更优替代方案**：立即将 `<USER_HOME>/.local/bin/agy` 与 `nanfeng***@gmail.com` 替换为合成路径 `/opt/synthetic/bin/agy` 与 `candidate@example.invalid`；把 `flush()` 改为 `await nextTurn()` 微任务冲洗；在 `after()` 中完整调用 `hooks.deregister()` 并按上述 5 模块拆分。

### `apps/web/tests/network-geolocate.test.ts`
- **基础画像**：`946 lines` | 物理网卡 IP 定位、macOS CoreLocation 街道定位、Nominatim/Photon 正反向地理编码、周边真实企业/园区 OSM 发现与 DuckDuckGo 街道工商过滤及 `/api/network/*` 中间件路由综合测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**5 个服务端模块塞进单一根级测试文件**。946 行全部在测 `apps/web/server/` 下的 5 个不同后端模块（`network-geolocate.ts`、`network-proxy.ts`、`street-geocoder.ts`、`nearby-companies.ts`、`nearby-web-discovery.ts`），却放在前端 `apps/web/tests/network-geolocate.test.ts` 单文件内。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/server/__tests__/location/host-network-geolocate.test.ts`（承接原 `33-184`、`351-420` 的物理网卡筛选、Clash Fake-IP `198.18/15` 拦截、Bilibili/IPinfo 解析与 macOS CoreLocation 降级测试，目标 `~240` 行）；
  2. `apps/web/server/__tests__/location/network-location-http.test.ts`（承接原 `186-349`、`687-732`、`913-946` 的 `/api/network/geolocate`、`reverse-geocode`、`search-location`、`nearby-companies` 同源/Host/CSRF 校验测试，目标 `~250` 行）；
  3. `apps/web/server/__tests__/location/street-geocoder.test.ts`（承接原 `422-536` 的中国直辖市街道格式化与 Nominatim/Photon 正反向回退测试，目标 `~130` 行）；
  4. `apps/web/server/__tests__/location/nearby-companies-and-osm.test.ts`（承接原 `538-686`、`734-912` 的企业简称推导、住宅/便利店/消防队噪点剔除、空结果不污染缓存、OSM 道路几何与百度百科历史语料防误判测试，目标 `~330` 行）。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `network-geolocate.test.ts:627,666`：依赖手动调用 `clearNearbyCompaniesCache()` 清理 `server/nearby-companies.ts` 模块级全局可变缓存，且未放入 `afterEach()`，一旦前序断言抛错将污染同进程后续测试。
- **更优替代方案**：按上述 4 个后端模块一对一拆分至 `apps/web/server/__tests__/location/`，并将周边企业缓存改为实例级 `createNearbyCompanyDiscoverer()` 注入。

### `apps/web/tests/network-proxy-cache.test.tsx`
- **基础画像**：`37 lines` | 验证 `createNetworkRuntime` 对 `network.json` 配置文件的缓存命中、`saveSettings` 更新、外部原子 `rename` 失效重读与删除回退 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标 + 碎片化**。37 行零 JSX 的服务端文件缓存测试命名为 `.test.tsx`。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `network-proxy-cache.test.tsx:12-36`：未在 `finally` 中调用 `await runtime.close()`（对比 `network-proxy.test.tsx:23` 调用了 `runtime.close()`），若后续 runtime 持有连接池可能遗留句柄。
- **更优替代方案**：改为 `.test.ts`，补齐 `await runtime.close()` 并合并入 `apps/web/server/__tests__/network/network-proxy.test.ts`。

### `apps/web/tests/network-proxy-macos.test.tsx`
- **基础画像**：`96 lines` | 验证 `parseMacProxyOutput` 解析 `scutil --proxy` 输出字典、多行 `ExceptionsList` 通配符绕过以及 SOCKS/PAC 明确报错 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `apps/web/server/network-proxy.ts` 纯函数。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `network-proxy-macos.test.tsx:22-96`：覆盖 `*zhihu.com` 不误匹配 `evilzhihu.com` (`79`) 以及 SOCKS-only / PAC 显式报错不静默直连，纯函数测试干净清晰。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/server/__tests__/network/network-proxy-macos.test.ts`。

### `apps/web/tests/network-proxy.test.tsx`
- **基础画像**：`285 lines` | 验证 `createNetworkRuntime` 与 `createNetworkMiddleware` 的真实 HTTP CONNECT 隧道转发、代理失效严禁静默直连回退、响应流 `cancel()` 透传断连、单次 `operation` 快照不可变性及 `/api/network/settings` 同源防护 | **状态**：`ACTIVE`（同时由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`，并在 `.github/workflows/ci-pages.yml:52` Windows CI 中额外循环复跑 5 次）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯 Node HTTP/TCP 代理服务端测试却使用 `.test.tsx` 扩展名。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `network-proxy.test.tsx:25-36,61-115,260-285`：搭建真实本地 TCP `CONNECT` 代理桩验证不可解析域名经代理可达且代理挂死时目标服务 `targetHits === 0`（绝不静默漏出直连流量），保真度极高。
- **更优替代方案**：改为 `.test.ts`（同步更新 `.github/workflows/ci-pages.yml:52` 路径）并迁入 `apps/web/server/__tests__/network/`。

### `apps/web/tests/network-settings-client.test.tsx`
- **基础画像**：`76 lines` | 验证前端 `validateNetworkSettings`、`getNetworkSettings`、`saveNetworkSettings`、`testNetworkConnection` 对 `domesticProxyUrl`（国内招聘独立代理）的规范化、非法协议拦截与不可变草稿保护 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:17` 纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名错标**。零 JSX，纯测 `src/lib/network-settings.ts` 纯 TS 模块。
- **测试质量、Mock 保真度与逐行缺陷审计**：
  - `network-settings-client.test.tsx:5-76`：验证了空白字段不序列化污染旧配置 (`10-11`)、调用方传入 `draft` 对象不被原地修改 (`24,57,74`)，断言完整。
- **更优替代方案**：改为 `.test.ts` 迁入 `apps/web/tests/network/network-settings-client.test.ts`。

### `apps/web/tests/one-off-task-http.test.tsx`
- **基础画像**：`252 lines` | 一次性 Agent 任务（`OneOffAgentTask` + `one-off-task-client`）跨前后端真实 HTTP / `AgentTaskKernel` 协议集成测试 | **状态**：`ACTIVE`（由 `scripts/run-unit-tests.mjs:16-17` 自动纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：放在扁平 `apps/web/tests/` 根目录不当，且在 `11-14` 行直接相对跨包导入 `../../agent-host/src/server` 与 `../../agent-host/tests/fixtures/*` 私有源码，破坏了 `apps/web` 与 `apps/agent-host` 的独立包边界；应迁往 `apps/web/tests/integration/agent-tasks/one-off-task-http.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `one-off-task-http.test.tsx:20-23`：模块顶层调用 `registerHooks` 短路 `.css` 并将 HappyDOM 全局对象挂到 `globalThis`，但**缺失 `after()` 钩子调用 `deregister()` 与 `dom.happyDOM.abort()`**，残留全局钩子与监听器。
  - `one-off-task-http.test.tsx:32-33`：`waitFor` 辅助函数使用 `delay(10)` 忙轮询真实事件循环，高负载 CI 下易受调度抖动影响。
  - `one-off-task-http.test.tsx:44-251`：单个单测文件在每次用例内独立创建临时目录并启停完整 `createAgentServer` HTTP 实例（共 8 次），且在 `79,98,155` 行重复构造 `~90 KB` 长文本载荷验证无截断传输，导致单测 I/O 与内存开销偏重。
- **更优替代方案**：通过测试基座共享单个临时 `createAgentServer` 实例（按 `ownerId` 隔离用例），补齐 `after()` 中 `hooks.deregister()` 与 `dom.happyDOM.abort()`，并用事件驱动或 `MutationObserver` 替代 `10ms` 轮询。

### `apps/web/tests/p3-features.test.ts`
- **基础画像**：`81 lines` | 里程碑杂糅单测：混合测试 `skill-evidence-graph.ts`、`inline-writing-actions.ts` 与 `interactive-portfolio-export.ts` 三个互不相关的业务模块 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**典型里程碑命名反模式（`p3-features`）**。后续维护者修改 `skill-evidence-graph` 或作品集导出时无法从文件名定位回归测试；应按模块拆散归并至各自领域子目录。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `p3-features.test.ts:10-35`：验证技能证据图谱节点/边生成，但仅检查节点非空与基础字段，未覆盖循环引用或空经历退化边界。
  - `p3-features.test.ts:37-58`：测试 `applyInlineWritingAction`，与 `remediation-grounding-domain.test.tsx:185-197` 存在职责重叠但分散在不同里程碑命名的文件中。
  - `p3-features.test.ts:60-81`：对 `exportInteractivePortfolioHtml` 仅用字符串 `.includes(...)` 检查 HTML 片段，缺少像 `track-d-workbench-regressions.test.tsx:318-333` 那样的 DOM 解析与 XSS 属性逃逸校验。
- **更优替代方案**：删除里程碑命名文件 `p3-features.test.ts`，将三段用例分别并入 `tests/resume/skill-evidence-graph.test.ts`、`tests/resume/inline-writing-actions.test.ts` 与 `tests/resume/interactive-portfolio-export.test.ts`。

### `apps/web/tests/pdf-import-compat.test.ts`
- **基础画像**：`242 lines` | PDF 导入与 `pdfjs-dist` 运行时兼容性、Node 子进程导入及完整 Vite/Rollup 生产打包回归测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：位于扁平根目录且将重量级 Vite 全量 `build()` 打包检查塞入高频 `pnpm test:unit`；应迁入 `apps/web/tests/build-smoke/pdf-import-compat.test.ts` 并归入构建冒烟层。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `pdf-import-compat.test.ts:23-34`：通过 `execFile(process.execPath, ...)` 连续拉起 **6 个 Node 子进程**验证模块导入兼容性，显著拖慢常规单元测试执行速度。
  - `pdf-import-compat.test.ts:161-168`：**源码正则匹配反模式**——使用 `readFile("src/lib/file-parsers.ts")` 配合正则提取 `pdfjs-dist` 与 worker 导入说明符，一旦源码换行、抽离常量或改为动态映射即误报断裂。
  - `pdf-import-compat.test.ts:171-174`：在单测内执行完整 Vite/Rollup `build()`，与同目录 `pdf-worker.test.ts:55-58` 重复打包同一套前端依赖图。
- **更优替代方案**：将 `pdf-import-compat.test.ts` 与 `pdf-worker.test.ts` 的 Rollup/Vite 打包断言合并为单一 `build-smoke` 用例（共享一次构建产物），并将 `161-168` 行的源码正则替换为导出模块级常量或直接调用解析函数校验。

### `apps/web/tests/pdf-text.test.tsx`
- **基础画像**：`79 lines` | `src/lib/pdf-text.ts`（`reflowPdfText` 段落重排、断词连字符合并、列表保留）纯函数单元测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**文件扩展名误标（Zero-JSX `.test.tsx`）**——全文件无任何 JSX 或 React 依赖，纯属字符串算法测试，却命名为 `.test.tsx` 并堆放在根目录；应重命名为 `apps/web/tests/resume/pdf-text.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `pdf-text.test.tsx:6-79`：纯函数输入输出断言清晰，覆盖中英文段落重排与项目符号保留，但缺少对双栏 PDF 坐标交错文本、页眉页脚页码噪声（如 `"1 / 3"`）及超长无换行 OCR 行的边界用例。
- **更优替代方案**：重命名为 `.test.ts` 并迁入 `tests/resume/`，补充页码剥离与中英混排标点断行边界样本。

### `apps/web/tests/pdf-worker.test.ts`
- **基础画像**：`64 lines` | Vite 开发服务器与 Rollup 生产构建下 `pdf.worker.min.mjs?url` 静态资源解析与产物完整性测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：属于构建工具链集成冒烟而非纯单元逻辑，混在 `apps/web/tests/` 根级单测中导致每次 `pnpm test:unit` 额外付出一次 Vite DevServer 启动 + 一次完整 Rollup 打包成本。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `pdf-worker.test.ts:17-21`：在单元测试内拉起真实 Vite `createServer()` 请求 worker 资源。
  - `pdf-worker.test.ts:55-58`：再次调用 Vite/Rollup `build()` 全量编译前端工程，与 `pdf-import-compat.test.ts:171-188` 完全重复构建。
- **更优替代方案**：与 `pdf-import-compat.test.ts` 的打包校验合并至 `tests/build-smoke/pdf-packaging.test.ts`，在单次构建产物上同时断言主入口与 `pdf.worker` 资源哈希产物。

### `apps/web/tests/perf-monitor-hud.test.tsx`
- **基础画像**：`516 lines` | 性能监控悬浮窗 `PerfMonitorOverlay`、`perf-remediation` 自动降级守护与 `useIdleCoalescedValue` 钩子的 HappyDOM 交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：将通用调度钩子 `useIdleCoalescedValue`（`209-256`）塞在 HUD UI 测试中，且堆放在扁平根目录；应迁入 `apps/web/tests/app-shell/perf-monitor-hud.test.tsx` 并将钩子单测独立。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `perf-monitor-hud.test.tsx:6-10`：顶层 `registerHooks` 短路 `.css` 后未保存返回句柄，**文件结束时从未 `deregister()`**。
  - `perf-monitor-hud.test.tsx:185,239,313,455,508`：**真实墙钟 `setTimeout` 睡眠反模式**——5 处硬编码等待真实定时器（`40ms + 110ms + 210ms + 60ms + 40ms ≈ 460ms`），既拖慢单测又在 CPU 抢占时存在竞态闪断风险。
  - `perf-monitor-hud.test.tsx:354-430`：模拟 `/api/v1/agent/perf` 返回时未覆盖 `PerfMonitorOverlay.tsx:367-369` 在匿名会话下泄漏硬编码 `Bearer better-me-agent-token` 的安全退化分支。
- **更优替代方案**：使用 `node:test` 的 `mock.timers` 控制节流与轮询窗口，补齐 `hooks.deregister()`，并新增断言禁止匿名态发送静态硬编码 Bearer Token。

### `apps/web/tests/phone-use-collector.test.tsx`
- **基础画像**：`1913 lines`（**Batch 10B 第一大巨石测试文件**） | 桌面端手机投屏采集器（`PhoneUseCollectorWindow`、`IPhoneMirrorWindow`、`phone-use-client`、iOS Continuity / Android `scrcpy` 设备状态机、App 自动探测门禁与主从详情检视器）全量测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**严重巨石膨胀（1,913 行）**——将纯客户端序列化器、CSS 文本正则检查、手机投屏 Mock 脚手架、端到端导入流、App 探索安全门禁以及 UI 主从面板全部塞入单个根级文件。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/tests/desktop/phone-use/fixtures/phone-mirror-harness.ts`（抽离原 `79-195`、`302-324` 的 HappyDOM 环境、`window.desktopApi` 投屏桥接替身与截图帧生成器，目标 `~155` 行）；
  2. `apps/web/tests/desktop/phone-use/phone-use-client-and-serializers.test.ts`（抽离原 `242-279`、`597-600`、`1335-1342` 的纯协议序列化、坐标映射与回执校验单测，改为纯 `.test.ts` 零 DOM 运行，目标 `~110` 行）；
  3. `apps/web/tests/desktop/phone-use/collector-e2e-and-import.test.tsx`（承接原 `281-796` 的采集会话生命周期、OCR 卡片抽取与审阅入库闭环，并将 `1200ms` 真实等待改为可注入轮询周期，目标 `~460` 行）；
  4. `apps/web/tests/desktop/phone-use/collector-app-discovery-and-gates.test.tsx`（承接原 `798-1727` 的招聘 App 图标定位、验证码/登录态人工接管暂停门禁与越权点击阻断，可再按 iOS/Android 拆分为两个 `<450` 行文件，目标 `~440` + `~440` 行）；
  5. `apps/web/tests/desktop/phone-use/collector-master-detail-inspector.test.tsx`（承接原 `1729-1913` 的采集记录主从列表、截图证据预览与状态过滤交互，目标 `~200` 行）。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `phone-use-collector.test.tsx:225-241`：**重度 CSS 源码正则字符串匹配反模式**——通过 `readFile("../src/components/desktop/phone-use-collector.css")` 连续执行 **11 条脆弱正则断言**，死锁具体像素与颜色字面量（如 `width:\s*336px`、`rgba\(255,\s*255,\s*255,\s*0\.14\)`、`right:\s*calc\(100%\s*\+\s*12px\)`），任何设计令牌收敛或格式化都会直接击碎单测，却完全无法验证真实浏览器下是否发生遮挡！
  - `phone-use-collector.test.tsx:689,714,1399`：**高达 `3.6 秒` 的真实墙钟睡眠**——3 处硬编码 `await delay(1200)` 死等组件内部 `1000ms` `setInterval` 轮询触发，既浪费测试时间又易在慢速机器上因抖动超时。
  - `phone-use-collector.test.tsx:12`：顶层导入 `"fake-indexeddb/auto"` 永久污染当前进程全局 `indexedDB` 对象。
- **更优替代方案**：删除 `225-241` 行的 CSS 正则文本断言（布局/遮挡移交 Playwright 视觉基线验证）；为 `PhoneUseCollectorWindow` 提供可选 `pollIntervalMs` prop 或在测试中启用 `t.mock.timers`，将 `3.6s` 真实阻塞压缩至 `<20ms`。

### `apps/web/tests/platform-auth-hub.test.tsx`
- **基础画像**：`231 lines` | 招聘平台统一登录与连接中心 `PlatformAuthHub` 组件状态与交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：置于扁平根目录；应归入 `apps/web/tests/atlas/platform-auth-hub.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `platform-auth-hub.test.tsx:6,13-14`：保存了 `const hooks = registerHooks(...)` 但全文件从未使用也未在 `after()` 中调用 `hooks.deregister()`；直接向 `(globalThis as any).window/document` 赋值且从不清理或关闭 `dom`。
  - `platform-auth-hub.test.tsx:87,203`：两次调用 `createRoot(container)` 挂载组件，但测试结束时**从未 `root.unmount()`**，导致前一个用例的组件树与副作用持续残留在 HappyDOM 文档中。
  - `platform-auth-hub.test.tsx:104-107`：使用最多 `20 × 50ms` 的真实 `setTimeout` 轮询等待异步状态切换。
- **更优替代方案**：补充标准 `afterEach`（`root.unmount()` + 清空 `document.body`）与 `after`（`hooks.deregister()` + `dom.happyDOM.abort()`），用 `act` 微任务冲刷取代 `50ms` 轮询。

### `apps/web/tests/platform-search-client.test.tsx`
- **基础画像**：`234 lines` | `src/services/platform-search-client.ts` SSE 流式分块解析、任意字节切分、背压与中止取消单元测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**文件扩展名误标（Zero-JSX `.test.tsx`）**——全文件零 JSX、零 React 组件渲染，纯属流式 HTTP/SSE 客户端协议测试，应重命名为 `apps/web/tests/services/platform-search-client.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `platform-search-client.test.tsx:127-203`：测试质量高——构造任意 UTF-8 多字节边界切片的 `ReadableStream` 验证 SSE 帧重组与异步消费背压，断言深度扎实；唯一问题是扩展名误用 `.tsx` 与根目录平铺。
- **更优替代方案**：重命名为 `.test.ts` 并迁入 `apps/web/tests/services/`。

### `apps/web/tests/platform-search-links.test.tsx`
- **基础画像**：`118 lines` | 招聘平台外链渲染、安全协议过滤与静态标记结构测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/platform-search-links.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `platform-search-links.test.tsx:14-22`：使用 `renderToStaticMarkup` 搭配局部 `Window` 解析 HTML，避免了全局 `globalThis.window` 污染，隔离性优于多数根级 UI 测试，但未调用 `window.happyDOM.close()` 释放实例。
- **更优替代方案**：迁入 `tests/atlas/` 并在解析辅助函数末尾同步调用 `dom.happyDOM.close()`。

### `apps/web/tests/platform-search-reader-ui.test.tsx`
- **基础画像**：`546 lines` | 平台搜索阅读器面板、实时卡片分页、筛选回执与异常恢复交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：体量已达 `546` 行（逼近 `600` 行红线），堆放在扁平根目录；应迁入 `apps/web/tests/atlas/platform-search-reader-ui.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `platform-search-reader-ui.test.tsx:115-123`：生命周期钩子组织错位——`afterEach` 与 `after` 被夹在文件第 2 个和第 3 个 `test(...)` 之间（`115-123` 行），阅读与维护时极易误判其作用范围（虽然 `node:test` 对顶层钩子按套件生效）。
  - `platform-search-reader-ui.test.tsx:125-546`：单文件承载了过多采集阶段场景，后续新增用例极易突破 `600` 行阈值。
- **更优替代方案**：将 `afterEach`/`after` 上移至紧接 `mount` 辅助函数之后，并按“实时卡片分页与筛选”与“门禁恢复与导出回执”预拆分为两个约 `280` 行的测试文件。

### `apps/web/tests/project-understanding-http.test.ts`
- **基础画像**：`45 lines` | 项目理解会话（`understanding-client` ↔ `agent-host`）跨端 HTTP 契约回归测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：`10-12` 行直接相对导入 `../../agent-host/src/server` 及 `../../agent-host/tests/fixtures/*` 内部模块；应归入跨端集成测试目录 `tests/integration/agent-tasks/`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `project-understanding-http.test.ts:16-45`：**单行超长压缩代码反模式**——多行逻辑被挤压成单行 `300+` 列的紧凑语句，堆栈报错行号定位困难，也未纳入根目录 ESLint/Prettier 约束。
- **更优替代方案**：将 `apps/web/tests/**` 纳入统一格式化与 `tsconfig` 类型检查，并通过共享 `agent-host` 测试夹具消除跨应用相对源码深层导入。

### `apps/web/tests/project-understanding-panel.test.tsx`
- **基础画像**：`391 lines` | `ProjectUnderstandingPanel` 多轮澄清问答、共同术语对齐、证据认领边界与取消中断交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应从扁平根目录迁入 `apps/web/tests/resume/project-understanding-panel.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `project-understanding-panel.test.tsx:15`：`registerHooks` 注册 `.css` 拦截后**未在 `after()` 中调用 `deregister()`**。
  - `project-understanding-panel.test.tsx:102-391`：业务不变量断言扎实（严格验证未确认前不泄露贡献结论、账号切换隐藏旧项目内容）。
- **更优替代方案**：补齐 `cssHook.deregister()`，并抽离公共 HappyDOM + CSS Hook 测试底座以消除 `40+` 个 `.test.tsx` 文件顶部的重复样板代码。

### `apps/web/tests/quota-fallback.test.ts`
- **基础画像**：`599 lines`（**距 `600` 行红线仅差 1 行！**） | 多账号 429 额度耗尽判定（`quota-fallback.ts`）、备选运行时排序（`agent-task-runtime.ts`）、`acp-client.ts` 与 `native-accounts-client.ts` 客户端错误处理综合测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：4 个不同模块的测试被塞进同一个 `599` 行根级文件，任何新增一行断言即触发 `>=600` 行超限。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `quota-fallback.test.ts:194-489`：针对纯函数 `classifyQuotaFailure` 与候选池回退排序逻辑，覆盖 429、余额不足、瞬态 503 与同提供商规避，断言严密。
  - `quota-fallback.test.ts:491-599`：测试 `acp-client` 与 `native-accounts-client` 的 HTTP 错误归一化，与前半部分纯算法测试职责分离明显。
- **更优替代方案**：立即预防性一分为二：`apps/web/tests/runtime/quota-fallback-selector.test.ts`（原 `1-489` 行）与 `apps/web/tests/services/native-and-acp-clients.test.ts`（原 `491-599` 行）。

### `apps/web/tests/recovery-archive-browser.test.ts`
- **基础画像**：`116 lines` | 恢复归档浏览器真实 Chromium 页面加载与归档下载端到端测试 | **状态**：`ACTIVE`（**误混入 `pnpm test:unit`！**）。
- **目录与职责放置审视**：**严重测试分层越界**——这不是单元测试，而是同时拉起 Vite 开发服务器与真实系统 Chrome/Edge 浏览器的重型 E2E 测试（`timeout: 120_000`），却因命名匹配 `apps/web/tests/*.test.ts` 被 `scripts/run-unit-tests.mjs:16` 无条件塞进 `pnpm test:unit`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `recovery-archive-browser.test.ts:37-55`：调用 Vite `createServer()` 紧接着执行 `playwright-core` `chromium.launch({ channel: "chrome" })`（失败回退 `msedge`），**完全没有检查宿主机是否安装品牌 Chrome/Edge 的 `skip` 守卫**！在仅装有开源 Chromium 或无 GUI 浏览器的精简 Linux 容器/CI Runner 上运行 `pnpm test:unit` 将直接硬失败。
- **更优替代方案**：立即移出 `pnpm test:unit` 扫描范围至 `apps/web/tests/e2e/recovery-archive.e2e.ts`，改由 `pnpm test:e2e` 显式注入受控浏览器二进制运行。

### `apps/web/tests/recovery-space.test.ts`
- **基础画像**：`61 lines` | 基于独立 `IDBFactory` 实例的多账号恢复空间（Recovery Space）并发竞争与隔离测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/storage/recovery-space.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `recovery-space.test.ts:10-61`：显式实例化独立的 `new IDBFactory()`（而非导入污染全局的 `"fake-indexeddb/auto"`），干净验证跨 owner 恢复空间互不串写，是仓内 IndexedDB 隔离测试的正面范本。
- **更优替代方案**：迁入 `tests/storage/`，并将其显式 `new IDBFactory()` 模式推广替代其他测试中的全局 `"fake-indexeddb/auto"` 副作用导入。

### `apps/web/tests/recruitment-accounts-panel.test.tsx`
- **基础画像**：`178 lines` | 桌面端招聘平台账号管理面板 `RecruitmentAccountsPanel` 状态展示、Cookie 校验与重连提示测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/desktop/recruitment-accounts-panel.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `recruitment-accounts-panel.test.tsx:6-16`：顶层 `registerHooks` 与 `Object.assign(globalThis, ...)` 未保存原始描述符，也无 `after()` 清理，污染全局环境。
  - `recruitment-accounts-panel.test.tsx:149`：**硬编码 `2,050ms` 真实墙钟睡眠**（`await new Promise((resolve) => setTimeout(resolve, 2_050))`）仅仅为了等待复制/状态提示横幅自动消失定时器！单个断言白白阻塞单测进程逾 2 秒。
- **更优替代方案**：使用 `t.mock.timers.enable({ apis: ["setTimeout"] })` 并 `tick(2100)` 瞬时推进时钟，补齐 `after()` 环境还原。

### `apps/web/tests/remediation-gateway-security.test.ts`
- **基础画像**：`535 lines` | 安全审计修复回归集（覆盖 Docker/OIDC 网关服务端注 Token、桌面端 Loopback Socket 强校验、`controlled-egress` SSRF/DNS Rebinding/流式字节上限、持久浏览器禁 ServiceWorker/WebSocket、`allowedBrowserResource` 注册域锚定、`/api/jd/*` 窗口令牌默认拒绝及脚本脱敏） | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**按审计批次命名（`remediation-*`）的大杂烩文件**，横跨 `11` 个 `server/*` 模块、`1` 个前端 `src/lib/*` 模块与 `4` 个全仓构建/运维脚本，后续改动任一子模块时难以发现此处的安全契约测试。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `remediation-gateway-security.test.ts:379,390`：调用 `configureDesktopJdBridge` 修改进程级单例状态，若测试中途并发或顺序调整易与 `runtime-gateway.test.ts:240` 相互干扰。
  - `remediation-gateway-security.test.ts:440-442,470-471,474-476,481-484`：**多处 `readFile` 源码字符串扫描反模式**——直接读取 `apps/web/server/runtime-server.ts`、`apps/web/vite.config.ts`、`scripts/clean-and-sync-real-atlas.ts` 与 `scripts/test-jd-alignment-zhanghaidong.mjs` 匹配正则；尤其 `482` 行为了断言目标脚本已脱敏，**反而在测试源码字面量中硬编码保留了真实候选人姓名、邮箱前缀、毕业院校与过往雇主列表（6 项真实候选人姓名、个人邮箱前缀、毕业高校与过往雇主明文字面量）**，造成仓库公开源码中的二次 PII 残留！
- **更优替代方案**：将各安全子项下沉至对应模块专属单测（`server/__tests__/runtime-gateway.test.ts`、`controlled-egress.test.ts`、`jd-browser-security.test.ts`）；将 `482` 行的明文候选人 PII 字符串改为 SHA-256 哈希黑名单比对或统一在 CI 秘密/PII 扫描器中配置规则，彻底清除测试源码中的真实人名与履历字面量。

### `apps/web/tests/remediation-grounding-domain.test.tsx`
- **基础画像**：`577 lines`（逼近 `600` 行阈值） | 领域事实保真与多包审计修复回归集（横跨 `@better-me/core`、`@better-me/opportunities`、`@better-me/storage`、`@better-me/agent-contracts`、`packages/siwc-local` 及 `apps/web/src` 共 14 个模块） | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：1) 全文件仅使用 `React.createElement`、**零 JSX 语法**却使用 `.test.tsx` 扩展名；2) 将本应属于 `packages/core`、`packages/opportunities`、`packages/storage`、`packages/siwc-local` 各自包内单测的用例全部堆在 `apps/web/tests/` 根目录下。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `remediation-grounding-domain.test.tsx:19`：**脆弱构建产物深层导入**——直接 `import { createChatGPT } from "../../../packages/siwc-local/dist/index.js"` 而非包名导入；在干净检出仓库未预先编译 `siwc-local/dist` 时直接导致 `apps/web` 单元测试模块解析崩溃。
  - `remediation-grounding-domain.test.tsx:37-57`：每次调用 `installDom(t)` 都会在同一个测试顶层新建 `Window` 并覆盖 `globalThis`，虽然注册了 `t.after` 还原，但 `272`、`341`、`425` 多处安装与 `activatePrincipal` 交织在同一大文件内。
- **更优替代方案**：按包归还领域单测（`D-7` 归 `@better-me/core`，`D-10/D-11` 归 `@better-me/opportunities`，`IndexedDbDraftRepository` 归 `@better-me/storage`，`siwc-local` 归 `packages/siwc-local`），Web 层仅保留组件与客户端契约测试（`D-2`、`S13`、`S14`、`D-9`）。

### `apps/web/tests/remediation-ui-polish.test.tsx`
- **基础画像**：`531 lines` | UI 审计修复回归集（涵盖用户昵称兜底、旧工作区 URL 别名重定向、`UiPreferencesProvider` 跨标签页透明度同步、地球标注防裁切、探测请求去重、侧栏 `940px` 折叠、壁纸外部 URL 拦截及 19 个文件的 CSS/TSX 静态快照正则） | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：按修复工单编号（`UI-INT-*` / `UI-LAY-*` / `UI-THM-*` / `UI-NET-*`）拼装的横切回归包，混放了网络探测缓存、登录页地球数学几何、桌面壳层壁纸安全与大段 CSS 文本匹配。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `remediation-ui-polish.test.tsx:75-77,374-457`：**全仓最密集的 `readFileSync` CSS/TSX 源码正则断言反模式**——一口气同步读取 **19 个生产 `.css` 与 `.tsx` 源文件**，并用 **33 条正则表达式**逐字匹配选择器结构、内联像素值与 `!important`（如 `405-407` 强制三个不同 CSS 文件都必须写出 `display:\s*none\s*!important`，`412` 硬锁 `html .os-desktop .studio-app .studio-footer{padding:7px 128px 7px 16px`，`436-438` 死锁 Tailwind 类名 `text-amber-700` 与十六进制色值 `#925509`，`456` 直接正则匹配 TSX 三元表达式源码字符！）。这不仅把级联覆盖债固化进测试，还对真实渲染几何零验证能力。
- **更优替代方案**：保留 `103-372` 与 `459-531` 的高质量行为/DOM/网络契约测试并按模块归位；移除 `374-457` 行的 33 条源码字符串正则，改为在 Playwright 窄屏/暗色视觉回归套件（`1024×768`、`940px`、`767px`）中直接断言元素的 `getBoundingClientRect()` 不重叠与计算对比度达标。

### `apps/web/tests/runtime-gateway.test.ts`
- **基础画像**：`340 lines` | `server/runtime-gateway.ts` Docker / HTTPS 反向代理 / Desktop 三态网关静态资源、Session 鉴权注入、Origin 防护、Ollama 容器地址映射与浏览器桥接配对集成测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：核心测试对象为 `apps/web/server/*` 服务端网关，应迁入 `apps/web/server/__tests__/runtime-gateway.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `runtime-gateway.test.ts:240,260,337`：3 个桌面端测试直接调用 `configureDesktopJdBridge(root)` 改写 `server/jd-desktop-bridge.ts` 的模块级全局目录与状态，测试结束删除了临时目录 `root` 却**未重置桥接单例状态**，使后续同进程测试残留指向已删除临时目录的路径引用。
  - `runtime-gateway.test.ts:167-193`：在 Node 网关测试中手动 `Object.defineProperty(globalThis, "window", ...)` 测试前端 `readRuntimeConnection`，与 `remediation-gateway-security.test.ts:487-535` 存在部分重叠。
- **更优替代方案**：为 `jd-desktop-bridge.ts` 提供显式 `resetDesktopJdBridgeForTests()` 或改为实例工厂注入，并将网关服务端测试统一收纳至 `apps/web/server/__tests__/`。

### `apps/web/tests/runtime-identity-deployment.test.ts`
- **基础画像**：`91 lines` | 打包入口 `apps/web/server/runtime-server.ts` 真实子进程三阶段重启（`local` → `unified` OIDC 绑定 → IdP 宕机/配置缺失降级恢复）端到端部署测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`，`timeout: 60_000`）。
- **目录与职责放置审视**：1) `9` 行跨包导入 `../../agent-host/tests/fixtures/social-idp.js`；2) 连续 3 次 `spawn` 完整 `tsx apps/web/server/runtime-server.ts` 进程树，属于重型系统集成测试而非单元测试。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `runtime-identity-deployment.test.ts:11-20`：**经典 `freePorts()` 端口抢占竞态（TOCTOU）**——先绑定 3 个随机端口并立即 `close()` 释放，随后传给 3 个阶段性重启的 `runtime-server.ts` 子进程（`24,59,66,88`）；在并行测试或高并发宿主机上，释放与子进程重新 `listen` 之间随时可能被其他进程抢占端口导致 `EADDRINUSE` 假阴性失败。
  - `runtime-identity-deployment.test.ts:41-47`：每 `100ms` 轮询 `/healthz` 最长 `25s`，3 次冷启动累计消耗数秒真实时间。
  - `runtime-identity-deployment.test.ts:22-91`：大量语句被压缩为 `180+` 列紧凑行，可读性较弱。
- **更优替代方案**：让 `runtime-server.ts` 支持端口 `0` 并通过 IPC fd 或标准输出 JSON 通报实际监听端口，彻底根除 `freePorts()` 竞态；将该测试划入 `test:runtime` / `test:integration` 层。

### `apps/web/tests/runtime-volume.test.ts`
- **基础画像**：`50 lines` | `server/runtime-volume.ts` 数据卷互斥租约、`SIGKILL` 崩溃内核自动释放与 `job-service` 临时锁目录测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：`9` 行跨服务导入 `../../job-service/src/lifecycle.ts` 内部源码，且全部为服务端进程锁逻辑，应迁入 `apps/web/server/__tests__/runtime-volume.test.ts`（`job-service` 锁测试归还 `apps/job-service/tests/`）。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `runtime-volume.test.ts:34-45`：通过 `spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script])` 启动真实子进程并发送 `SIGKILL` 验证 OS 级文件锁释放，设计真实有效（Mock 无法替代内核级 `flock` 语义），但混在普通前端单测目录中缺乏分层标识。
- **更优替代方案**：迁入 `server/__tests__/`，并将 `acquireDataDirectoryLock` 用例移回 `apps/job-service/tests/` 以消除跨服务源码耦合。

### `apps/web/tests/session-auto-speech.test.tsx`
- **基础画像**：`181 lines` | `useSessionAutoSpeech` 与 `AgentAutoSpeechToggle` 自动朗读状态机（历史消息跳过、报错消息跳过、会话切换/面板失活/后台标签页自动撤销授权）测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/agent/session-auto-speech.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `session-auto-speech.test.tsx:7-11,13-29`：模块顶层 `registerHooks` 未保存句柄、无 `after()` 注销；向 `globalThis` 写入 `window`/`document`/`React` 等 11 个全局属性后**从未还原，也未关闭 HappyDOM `dom` 实例**。
  - `session-auto-speech.test.tsx:55-180`：状态机边界覆盖非常完整（含 `visibilityState = "hidden"` 退后台撤销授权及回前台不重播）。
- **更优替代方案**：接入统一的 `withHappyDom()` 测试夹具管理 `registerHooks` 与 `globalThis` 生命周期。

### `apps/web/tests/shortcuts.test.ts`
- **基础画像**：`72 lines` | 跨平台键盘快捷键解析/格式化/冲突检测（`shortcuts.ts`）与文档撤销重做合并栈（`UndoStack`）纯函数单测 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：轻量快速，但同时测试了 `shortcuts.ts` 与 `useDocumentUndo.ts` 两个模块，应迁入 `apps/web/tests/os-shell/shortcuts.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `shortcuts.test.ts:22-33,49-72`：零外部副作用、显式传入虚拟时间戳（`1000, 1150, 2000...`）测试 `400ms` 编辑合并窗口，覆盖 macOS `Option+1` 产生特殊字符 `"¡"` 时按物理 `code: "Digit1"` 匹配的关键边界，是高信噪比纯单测典范。
- **更优替代方案**：将 `track-d-workbench-regressions.test.tsx:599-622` 中的 `isEditableOrOverlayShortcutTarget` 用例并入本文件统一维护。

### `apps/web/tests/skill-constellation-model.test.ts`
- **基础画像**：`83 lines` | 3D 技能星图纯数据模型 `src/lib/skill-constellation`（证据回执绑定、缺失坐标禁猜、跨日界线地心向量与球面弧段几何）单元测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与 `skill-constellation-scene.test.ts`、`skill-constellation-ui.test.tsx` 共同组成三层测试，散落在扁平根目录；应归入 `apps/web/tests/atlas/skill-constellation/model.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `skill-constellation-model.test.ts:25-27`：在用例中直接原地篡改模块顶层共享常量 `binding.revision = "mutated"` 后再手动改回 `"snapshot-1"`（`27` 行），若 `26` 行断言失败会导致后续全部用例共享被污染的 `binding`！
- **更优替代方案**：在 `input()` 工厂内对 `binding` 做浅拷贝 `{ ...binding }`，杜绝跨用例共享可变顶层对象。

### `apps/web/tests/skill-constellation-scene.test.ts`
- **基础画像**：`71 lines` | Cesium 3D 技能星图图层控制器 `cesium-scene.ts`（精确 WGS84 笛卡尔端点、`postRender` 帧确认、`webglcontextlost` 降级与取消清理）测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/skill-constellation/scene.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `skill-constellation-scene.test.ts:20-71`：巧妙复用真实 `cesium` 数学/实体容器（`Cartesian3`、`DataSourceCollection`、`Event`）配轻量 `Viewer` 桩，在不启动重型 WebGL 上下文的前提下验证了坐标零偏移、外部图层零误删与异步取消竞态，`afterEach`/`after` 清理完整。
- **更优替代方案**：迁入 `tests/atlas/skill-constellation/` 子目录即可，保持现有无 GPU 契约桩设计。

### `apps/web/tests/skill-constellation-ui.test.tsx`
- **基础画像**：`137 lines` | `AtlasSkillConstellation` 组件状态阶段、无 WebGL 列表兜底、重叠拾取消歧、跨账号世代隐藏与分页交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/atlas/skill-constellation/ui.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `skill-constellation-ui.test.tsx:59-130`：前 7 个交互测试通过注入 `sceneFactory` 替身完整覆盖了 `renderedFrame: false` 闭锁失败、权限世代切换自动销毁延迟渲染器等高价值边界，且 `afterEach`/`after` 严格校验 `network === 0` 并注销 `cssHook`。
  - `skill-constellation-ui.test.tsx:132-137`：**末尾混入 `readFileSync` CSS 正则断言**——直接读取 `AtlasSkillConstellation.css` 正则匹配 `@media (max-width: 960px)` 与 `\.asc-job-list\s*\{([^}]+)`（若规则中含嵌套括号或拆分选择器即失效）。
- **更优替代方案**：保留 `59-130` 行组件行为测试，将 `132-137` 行静态 CSS 文本匹配移交视觉回归或 Stylelint 规则。

### `apps/web/tests/social-login.test.tsx`
- **基础画像**：`162 lines` | 统一身份与第三方社交登录组件 `CasdoorAccess`（渠道白名单、退出前挂起写入保护、重复渠道闭锁、离线恢复、绑定本地密码校验、身份世代竞态与跨源重定向拦截）测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/auth/social-login.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `social-login.test.tsx:16-38,47-162`：隔离清理完整（`after` 还原 `originals`、重置 `activatePrincipal(undefined)` 并中止 `dom`），安全边界覆盖极佳（尤其是 `140-154` 登录请求飞行途中切换为 Bob 身份时阻止过期跳转、以及 `156-162` 拒绝跳往非目录固定源 `https://attacker.invalid/steal`）。
- **更优替代方案**：迁入 `tests/auth/` 子目录，并在 `afterEach` 中重置模块级可变状态 `catalog` / `methods` 以避免单测单独挑选运行时的顺序依赖。

### `apps/web/tests/stage-manager.test.tsx`
- **基础画像**：`149 lines` | 桌面壳层台前调度（Stage Manager）容器查询样式契约与控制中心开关挂载/切页交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/desktop/stage-manager.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `stage-manager.test.tsx:12`：顶层导入 `"fake-indexeddb/auto"` 产生全局副作用。
  - `stage-manager.test.tsx:65-87`：**近半篇幅为 `readFile` CSS 正则断言反模式**——读取 `desktop.css` 与 `global-mobile.css` 原文匹配 `@container desktop-stage (max-width: 1059px)` 及复杂 `:has(...)` 选择器字面量（`73` 行甚至匹配 CSS 注释标题 `/* 3. Calm 3D Stage Manager Workspace Rail` 后 120 个字符！注释改个词就会导致测试报错）。
  - `stage-manager.test.tsx:89-149`：第二段真实挂载 `DesktopShell` 操作控制中心切换按钮并验证 `.os-stage-rail` 挂载与工作区切换，有效且清理规范（`56-63`）。
- **更优替代方案**：删除 `65-87` 行对 CSS 注释与长选择器的脆弱正则匹配，在真实浏览器视口测试中验证 `<1059px` 与 `<759px` 容器尺寸下 `.os-stage-rail` 的计算几何。

### `apps/web/tests/tag-list-editor.test.tsx`
- **基础画像**：`172 lines` | `TagListEditor` 标签展示、删除、回车新增、逗号批量拆分新增与行内点击编辑测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/components/tag-list-editor.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `tag-list-editor.test.tsx:7-31,48-56`：**三重清理缺失**——1) `registerHooks` 未保存句柄且未注销；2) 向 `globalThis` 注入 12 个属性无 `after()` 还原且 `dom` 未关闭；3) `mount()` 每次直接 `dom.document.body.innerHTML = '<main id="fixture"></main>'` 覆盖宿主的子节点后重新 `createRoot`，**从未对上一轮 `root` 调用 `unmount()`**！
  - `tag-list-editor.test.tsx:58-172`：未覆盖标签去重、纯空白字符输入忽略、`Escape` 取消行内编辑与失焦（`blur`）提交等常见编辑器边界。
- **更优替代方案**：增加 `afterEach` 调用 `root?.unmount()` 与 `after` 还原全局环境，补充重复标签、空白输入与 `Escape` 取消编辑用例。

### `apps/web/tests/task-output-artifacts.test.tsx`
- **基础画像**：`41 lines` | `TaskOutputArtifacts` 大文本原始输出按需读取、`<script>` 纯文本防执行、一键复制、取消迟到响应与跨账号自动清空组件测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/agent/task-output-artifacts.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `task-output-artifacts.test.tsx:7-17`：全文件单行高密度压缩排版（单行超 `260` 字符）；`7` 行 `registerHooks` 未绑定变量，导致 `17` 行 `after()` 还原了 `globalThis` 却漏掉了 `hooks.deregister()`。
  - `task-output-artifacts.test.tsx:19-41`：断言质量高——明确验证 `<script>window.INJECTED=true</script>` 仅作为 `<pre>` 纯文本存在、BOM/首尾空白原样保留、切换 `principal` 立即清除已加载隐私正文并禁用重读按钮。
- **更优替代方案**：格式化展开超长压缩行，补齐 `registerHooks` 注销句柄，并迁入 `tests/agent/`。

### `apps/web/tests/task-output-client.test.ts`
- **基础画像**：`63 lines` | `src/services/task-output-client.ts` 输出工件字节长度/SHA-256 完整性校验、非法 UTF-8 拒绝、流中断无重试、响应途中账号切换拦截（`IdentityBoundaryError`）单元测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/services/task-output-client.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `task-output-client.test.ts:6-63`：除代码被压成紧凑长行外，安全与边界断言极度严密（覆盖同字节长度 1-bit 篡改哈希失配 `32-33`、非对称 UTF-8 坏字节 `[0xc3, 0x28]` `38`、409 服务端私有路径脱敏 `43`、以及响应头/响应体流式读取期间切换 Bob 账号立即抛 `IdentityBoundaryError` `50-57`）。
- **更优替代方案**：执行标准代码格式化并移入 `tests/services/`。

### `apps/web/tests/task-root-scope-http.test.ts`
- **基础画像**：`75 lines` | 跨工作区视图共享根任务账本（`rootScopeKey`）、模型调用硬上限（`maxModelCalls`）、整组暂停（`pause-group`）与旧版无作用域记录关联对账 HTTP 集成测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：`10-12` 行跨应用直接导入 `../../agent-host/src/server` 及 `../../agent-host/tests/fixtures/*`；应归入 `apps/web/tests/integration/agent-tasks/task-root-scope-http.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `task-root-scope-http.test.ts:20-28,57-67`：**极端单行压缩排版**（第 `24` 行单行长达 `680+` 字符！），严重阻碍代码审查与故障定位。
  - `task-root-scope-http.test.ts:33,50`：混合 `delay(5)` 循环轮询与固定 `await delay(20)` 等待异步暂停落盘。
- **更优替代方案**：格式化拆分超长行，将 `delay(20)` 改为基于任务账本修订号（`revision`）的确定性等待，并统一跨端测试夹具入口。

### `apps/web/tests/text-formatting.test.tsx`
- **基础画像**：`52 lines` | `src/lib/text-formatting.ts` 富文本区间加粗/高亮着色切分、编辑偏移重基线（`rebaseTextStyles`）与独立简历视图快照隔离纯函数单测 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**文件扩展名误标（Zero-JSX `.test.tsx`）**——全文件零 React / 零 DOM，纯属区间数据结构算法测试，应重命名为 `apps/web/tests/resume/text-formatting.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `text-formatting.test.tsx:6-52`：纯逻辑断言清晰高效，精准覆盖部分清除、相邻色块保持与跨视图 `isolatedFactBase` 样式隔离；可补充 Emoji 代理对（UTF-16 surrogate pairs）索引切分边界。
- **更优替代方案**：重命名为 `.test.ts` 迁入 `tests/resume/`，并增加含 Emoji/组合字符的区间重基线测试。

### `apps/web/tests/track-d-workbench-regressions.test.tsx`
- **基础画像**：`633 lines`（**Batch 10B 第 8 个 `>=600` 行超限测试文件**） | Track D 工作台综合回归大杂烩（横跨 `LoginGlobe` WebGL/2D Canvas 帧循环、`exportInteractivePortfolioHtml` 与 `AgentMarkdownRenderer` XSS 清洗、`DesktopShell` / `DesktopSourcesSettings` 系统设置异常捕获、GitHub Pages 静态预览 IndexedDB 回退、隐藏态 `AutopilotStudioWorkspace` 键盘静默、以及 `App.tsx` / `AtlasWorkspace.tsx` 源码正则守卫） | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**按开发排期轨道（`track-d-*`）命名的跨域杂糅巨石文件**——把登录 3D 地球、Markdown 安全渲染、桌面系统设置、静态部署模式、自动化工坊与全局快捷键塞在同一根级文件中，职责完全正交。
- **拆分方案（`>=600` 行强制拆解规划）**：
  1. `apps/web/tests/auth/login-globe-canvas.test.tsx`（承接原 `19-28`、`49-54`、`139-292` 的 `cobe` 桩、首帧负时间戳钳制、2D Canvas `arc()` 抛错时 `ctx.save/restore` 栈平衡及 `ResizeObserver` 拖拽 `phi` 保持测试，目标 `~180` 行）；
  2. `apps/web/tests/security/xss-link-sanitization.test.tsx`（承接原 `294-359` 的 `exportInteractivePortfolioHtml` 属性引号逃逸测试与 `AgentMarkdownRenderer` 危险协议转纯文本测试，目标 `~85` 行）；
  3. `apps/web/tests/desktop/sources-and-evals-settings.test.tsx`（承接原 `33-42`、`55-58`、`361-497` 的 `openSystemSettings("sources" | "evals")` 路由与 `DesktopSourcesSettings` 策略/删除失败横幅及零 `unhandledRejection` 测试，目标 `~165` 行）；
  4. `apps/web/tests/app-shell/static-preview-and-inactive-autopilot.test.tsx`（承接原 `499-588` 的静态公开预览 IndexedDB 零 404 回退与 `AutopilotStudioWorkspace` `active=false` 键盘/定时器静默测试，目标 `~115` 行）；
  5. 将原 `590-633` 行的 `isEditableOrOverlayShortcutTarget` 守卫与 `AtlasWorkspace` 私有存储隔离分别并入 `apps/web/tests/os-shell/shortcuts.test.ts` 与 `apps/web/tests/atlas/atlas-anchor-isolation.test.tsx`（移除源码正则，目标 `~60` 行）。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `track-d-workbench-regressions.test.tsx:7`：顶层导入 `"fake-indexeddb/auto"` 修改进程全局 `indexedDB`。
  - `track-d-workbench-regressions.test.tsx:49-58`：向 `globalThis` 定义 `__recordCobeUpdate` 与 `__getLocalRuntimeState`，但在 `129-137` 行的 `after()` 中仅还原了 `descriptors` 列表内的属性，**遗漏清理这两个自定义全局钩子**。
  - `track-d-workbench-regressions.test.tsx:483,540`：使用硬编码真实 `setTimeout(r, 15)` 与 `setTimeout(r, 30)` 等待异步状态落定。
  - `track-d-workbench-regressions.test.tsx:500`：硬编码个人 GitHub Pages 地址 `"https://nanfengovo.github.io/better-me/"` 触发静态预览分支，暴露开发者个人账号域名耦合（应使用通用受控静态预览标记或合成 `*.github.io` 域名）。
  - `track-d-workbench-regressions.test.tsx:591-597,625-627`：**源码正则字符串匹配反模式**——读取 `App.tsx` 正则匹配 `const modalOpen =` 变量名及 `window.removeEventListener("keydown", onKeyDown); }, [...]` 依赖数组文本格式，一旦抽离为自定义钩子 `useGlobalWorkspaceShortcuts`（如架构演进计划所要求）该正则将立即误报失败！
- **更优替代方案**：按上述 5 个领域文件彻底拆解并删除 `track-d-workbench-regressions.test.tsx`；用真实挂载快捷键宿主并派发 `KeyboardEvent` 替代对 `App.tsx` `useEffect` 依赖数组的正则扫描；将 `500` 行 URL 替换为 `https://preview.example.github.io/better-me/`。

### `apps/web/tests/ui-audit-regressions.test.tsx`
- **基础画像**：`571 lines`（逼近 `600` 行阈值） | UI 审计单号（`F01..F23`）大合集：混合测试 `DynamicIsland` 状态/遥测/计费折算、`OpportunityCard3D` 3D 翻转焦点与取消收藏、`ResumeDesignPanel`、`FactEditor` 单条撤销、`ResourceLibrary`、`AutopilotStudioWorkspace` 零演示薪资污染、对话框焦点环绕、6 个英文国际化零汉字泄漏用例以及 5 段源码 `readFile` 正则检查 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：与 `remediation-ui-polish.test.tsx` 类似，按历史审计编号（`F01..F23`）堆砌了十余个互不相干的组件，体量达 `571` 行且平铺在根目录。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `ui-audit-regressions.test.tsx:11,16,55`：`11` 行直接覆盖 `globalThis` 上的 `window`/`document`/`localStorage` 等 13 个属性而**未保存原始描述符**，`55` 行 `after()` 仅 `hooks.deregister()` 与 `dom.happyDOM.abort()`，**完全未还原 `globalThis` 属性与 `__auditStatus`**！
  - `ui-audit-regressions.test.tsx:261-305`：**4 个纯 `readFile` CSS/TSX 源码正则测试**——直接扫描 `RecoveryArchives.tsx`、`workspace-chrome.css`、`AutopilotStudioWorkspace.tsx`、`autopilot-studio.css`、`growth-journey-workspace.css` 等源码字符串匹配 `var(--ap-tone-\d+)` 与 `backdrop-filter: blur(18px)`。
  - `ui-audit-regressions.test.tsx:307-327`：**高危脆弱 `new Function(...)` 源码切片求值反模式**！第 `310-315` 行用正则 `/onKeyDown=\{\((e|event)\) => \{([\s\S]*?)\}\}/g` 从 `AgentWorkspace.tsx` 与 `AgentCompanion.tsx` 源码中抠出内联 JSX 事件函数体字符串，再用 `new Function(...)` 动态编译执行！只要源码把内联回调提取为具名函数 `handleInputKeyDown`、增加 TypeScript 类型注解（`e: React.KeyboardEvent` 会直接令 `new Function` 报 JS `SyntaxError`！）或调整内部花括号层级，测试就会直接崩溃！
- **更优替代方案**：立即废除 `307-327` 行的正则抠源码 + `new Function` 黑魔法，改为在 HappyDOM 中直接渲染 `<AgentWorkspace>` / `<AgentCompanion>` 输入框并派发带 `isComposing: true` / `keyCode: 229` 的真实 `KeyboardEvent("keydown")`；将 `DynamicIsland` 的 7 个详尽计费/健康度测试（`57-80,95-109,372-571`）独立为 `tests/desktop/dynamic-island-telemetry.test.tsx`。

### `apps/web/tests/ui-modal-locale.test.tsx`
- **基础画像**：`131 lines` | 英文界面（`locale: "en"`）下 `AiConfigModal`、`JdMatchModal` 与 `ResumeImportModal` 切换语言保留未保存草稿、不重发分析请求且不篡改中文原始简历内容测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/i18n/ui-modal-locale.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `ui-modal-locale.test.tsx:8-68,70-131`：环境隔离与还原完整（`afterEach`/`after` 齐全，并拦截未预期的 `fetch`），精准验证了 UI 界面语言与简历业务语种解耦、以及切换中英文不打断进行中的 `JdMatchModal` 报告请求。
- **更优替代方案**：迁入 `tests/i18n/` 并抽取共享 `withHappyDom` 辅助器减少前 `68` 行样板代码。

### `apps/web/tests/ui-preferences.test.tsx`
- **基础画像**：`256 lines` | `ui-preferences.tsx` 与 `WorkspacePreferences` 非法存储数据恢复、首屏同步主题应用、Dock 透明度迁移、跨窗口 `StorageEvent` 防回声写回、存储受阻降级提示及工作台调色板独立持久化测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/os-shell/ui-preferences.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `ui-preferences.test.tsx:59-256`：测试设计非常扎实——覆盖了脏 JSON / 越界数值白名单剥离、注入式 `workspaceThemeId: "url(evil)"` 拦截、`localStorage` getter 抛错时的会话内内存降级，以及跨窗口 `StorageEvent` 零写回防震荡，`afterEach`/`after` 清理严谨。
- **更优替代方案**：迁入 `tests/os-shell/`，并将 `defaultDesktopPreferences` 从生产单一默认常量导入以免偏好新增字段时手动同步字面量。

### `apps/web/tests/understanding-client.test.ts`
- **基础画像**：`37 lines` | `src/services/understanding-client.ts` 旧版记录禁用推理但保留手动撤权/取消、未登录拒建会话、409 供应商秘密脱敏与能力探测透传单元测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/services/understanding-client.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `understanding-client.test.ts:6-37`：零 DOM、纯注入 `fetch` 桩，快速验证闭锁失败与 `"SYNTHETIC_SECRET_PROVIDER_DETAIL"` 不向前端错误消息泄漏；仅代码行略紧凑（`6-19` 行）。
- **更优替代方案**：标准格式化后移入 `tests/services/`。

### `apps/web/tests/version-history-field-restore.test.tsx`
- **基础画像**：`267 lines` | `VersionHistoryPanel` 逐字段差异对比、单项精准恢复、Pending 期间全控件并发防重锁、依赖文本未恢复时禁用独立样式恢复、草稿态与历史追加失败分级告警交互测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应与同域的 `version-history.test.tsx` 合并迁入 `apps/web/tests/resume/version-history-panel.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `version-history-field-restore.test.tsx:31-267`：**本批次组件交互测试的标杆之作**——使用内存实现 `MemoryVersions`（零真实 IndexedDB/网络副作用）、可控 `deferred<boolean>()` 确定性悬停异步状态（零 `setTimeout` 睡眠），完整覆盖了连点防重、`Escape` 锁止、依赖项解锁联动与部分持久化失败提示，且 `afterEach`/`after` 完整还原全局描述符并关闭 `dom`。
- **更优替代方案**：吸收旁侧仅 `8` 行的 `version-history.test.tsx` 并迁入 `tests/resume/`。

### `apps/web/tests/version-history.test.tsx`
- **基础画像**：`8 lines` | `formatVersionTime` 东八区（`Asia/Shanghai`）跨日时间戳格式化单测 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**极端碎片化微文件（仅 8 行）且扩展名误标（Zero-JSX `.test.tsx`）**——纯字符串时间格式化函数完全无需独立占一个根级 `.test.tsx` 文件。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `version-history.test.tsx:5-8`：仅含 2 行 `assert.equal`，未覆盖非法日期字符串或空串容错。
- **更优替代方案**：直接并入 `version-history-field-restore.test.tsx`（迁至 `tests/resume/version-history-panel.test.tsx`），删除该 8 行碎片文件。

### `apps/web/tests/vite-middleware-reload.test.tsx`
- **基础画像**：`109 lines` | `apps/web/dev-server.mjs`（`isRuntimeBuildFile` 过滤与工作区依赖包 `dist/*.mjs` 变更触发真实 Vite 子进程热重启及去重）测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：1) **扩展名误标（Zero-JSX `.test.tsx`）**——测试对象是 Node CLI 守护脚本 `dev-server.mjs`，零 React/JSX；2) 拉起并重启 2 次真实 `vite.js` 子进程，属于开发工具链集成测试。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `vite-middleware-reload.test.tsx:56-59`：**临时端口释放后重绑竞态（TOCTOU）**——先用 `createServer()` 监听端口 `0` 取端口号后立刻 `close()`，再以 `--port <port> --strictPort` 启动真实 Vite 子进程，并行执行时存在端口抢占失败风险。
  - `vite-middleware-reload.test.tsx:98,101`：依赖真实文件监听器加固定 `setTimeout(..., 300)` / `setTimeout(..., 200)` 负向断言“未再次重启”，在慢速磁盘上若 fs 事件延迟超过 300ms 会产生漏检。
- **更优替代方案**：重命名为 `.test.ts` 移入 `apps/web/server/__tests__/dev-server-reload.test.ts`，通过注入模拟 watcher 或读取子进程 stdout 实际监听端口消除 `--strictPort` TOCTOU 竞态。

### `apps/web/tests/workspace-chrome.test.tsx`
- **基础画像**：`95 lines` | 工作台顶栏壳层控件（`AutoSaveControls`、`DocumentSaveStatus` 联动真实 `DocumentPersistenceController`、`WorkspaceMenu` 键盘 `Escape` 焦点归还、`AgentExecutionLog` 连续同构条目折叠）测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/app-shell/workspace-chrome.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `workspace-chrome.test.tsx:7,24`：`7` 行调用 `registerHooks` 未保存句柄，导致 `24` 行 `after()` 未注销模块加载钩子；其余部分借助 `./fixtures/synthetic-persistence` 在纯内存内驱动真实持久化状态机故障注入（`50-72`），断言干净紧凑。
- **更优替代方案**：补齐 `cssHook.deregister()` 并迁入 `tests/app-shell/`。

### `apps/web/tests/workspace-recovery.test.tsx`
- **基础画像**：`131 lines` | `useWorkspaceRecovery`（卸载前同步落盘、多账号/多工作区隔离、切号后旧控制器捕获原归属、损坏记录保留、跨窗口写入冲突保护、配额满时 `beforeunload` 守卫）与 `useWorkspaceNavigation` 浏览器前进后退恢复测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/os-shell/workspace-recovery.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `workspace-recovery.test.tsx:9-12,30`：模块顶层直接覆写 `globalThis` 上的 `window`/`document`/`localStorage` 等 9 个属性，`30` 行 `test.after` 仅中止 `dom.happyDOM.abort()`，**未还原 `globalThis` 原始描述符**。
  - `workspace-recovery.test.tsx:32-131`：7 个恢复与多租户边界用例设计极佳（特别是 `84-110` 验证用户 A 配额溢出草稿绝不阻塞用户 B 的 `beforeunload` 也绝不跨号可见）。
- **更优替代方案**：补齐 `after()` 中的 `globalThis` 描述符还原并迁入 `tests/os-shell/`。

### `apps/web/tests/workspace-split.test.tsx`
- **基础画像**：`23 lines` | `src/lib/workspace-split.ts` 分栏拖拽比例换算、窄视口最小可用宽度重钳制与损坏存储值回退默认 `38%` 纯函数单测 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名误标（Zero-JSX `.test.tsx`）+ 23 行微型文件平铺根目录**；应重命名为 `apps/web/tests/os-shell/workspace-split.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `workspace-split.test.tsx:5-23`：纯数学计算测试快速准确，可补充容器宽度为 `0` 或负数（隐藏容器 `getBoundingClientRect()` 全 0）时的除零防护断言。
- **更优替代方案**：改为 `.test.ts` 迁入 `tests/os-shell/` 并补充 `containerWidth <= 0` 边界用例。

### `apps/web/tests/workspace-switch-perf.test.tsx`
- **基础画像**：`199 lines` | 工作区切换性能原语（`KeepAliveSlot` 双帧隐藏与冻结重调和、`useWorkspaceNavigation` 稳定 `setPage` 引用、`useAfterPaintValue` 延后更新、`scheduleIdleWorkspaceWarmup` 取消句柄）测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：应迁入 `apps/web/tests/app-shell/workspace-switch-perf.test.tsx`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `workspace-switch-perf.test.tsx:4-8,12,32-37`：顶层 `registerHooks` 未注销、`"fake-indexeddb/auto"` 全局污染、`after()` 未关闭 `dom`。
  - `workspace-switch-perf.test.tsx:179`：使用真实 `await delay(35)` 等待 `requestAnimationFrame` + 宏任务落定。
  - `workspace-switch-perf.test.tsx:188-199`：**关键运行时 Bug 漏检 + 源码正则替代行为验证**！`189-191` 行在 `scheduleIdleWorkspaceWarmup(5000)` 触发前就立即调用 `cancel()`，随后在 `193-198` 行仅用 `readFile` 正则检查 `App.tsx` 与 `DesktopDock.tsx` 出现了函数名字符串——**完全没有让 15 秒空闲定时器真正走到 `workspace-preload.ts:204` 的 `ric(step, ...)` 分支**，从而漏检了真实浏览器下解绑调用 `window.requestIdleCallback` 必抛 `TypeError: Illegal invocation` 的致命缺陷！
- **更优替代方案**：在测试中构造严格校验 `this === window` 的 `requestIdleCallback` 替身并推进虚拟时钟触发首步预热，直接锁死 `Illegal invocation` 回归；删除 `193-198` 行的源码文本正则。

### `apps/web/tests/workspace-themes.test.tsx`
- **基础画像**：`84 lines` | 4 套工作台配色主题（`atelier`/`navy`/`plum`/`graphite`）亮暗模式 WCAG 对比度下限、深色曜石板岩色度约束、CSS 注入值拦截与 `theme.css` 变量映射测试 | **状态**：`ACTIVE`（纳入 `pnpm test:unit`）。
- **目录与职责放置审视**：**扩展名误标（Zero-JSX `.test.tsx`）**——全文件无任何 JSX/React，且第 `15` 行在第一个 `test(...)` 块之后才写静态 `import { WORKSPACE_THEMES ... }`，结构散乱；应改为 `apps/web/tests/os-shell/workspace-themes.test.ts`。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `workspace-themes.test.tsx:5-14`：使用 `readFileSync("../src/theme.css")` 和单层 `{([^}]+)}` 正则提取 `.opportunity-workspace` 块，若块内新增注释花括号或拆行易脆弱失效。
  - `workspace-themes.test.tsx:17-84`：WCAG 相对亮度与 `4.5:1` / `3:1` 对比度数学校验（`29-60`）以及 CSS 属性值注入拦截（`62-71`，拦截 `url(...)` 与 `#fff; color:red`）质量极高，是真正可替代手工视觉抽检的算法化设计系统守卫。
- **更优替代方案**：改为 `.test.ts` 整理顶部导入并迁入 `tests/os-shell/`，将 `theme.css` 字符串切片升级为轻量 PostCSS AST 规则检查。

### `apps/web/tests/fixtures/free-chat-host.ts`
- **基础画像**：`33 lines` | 真实 `AgentTaskKernel` 持久化 + 内存 `fetch` 路由拦截夹具 `chatHost`（零真实网络端口、零外部模型） | **状态**：`ACTIVE`（被 `resume-writing-method.test.ts`、`deepseek-integration.test.ts`、`agent-chat-client.test.ts`、`resume-copilot.test.tsx` 4 个活动根级单测直接导入）。
- **目录与职责放置审视**：位于 `tests/fixtures/` 合理，但 `7` 行跨应用直接导入 `../../../agent-host/src/kernel/service.js` 内部实现。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `fixtures/free-chat-host.ts:12-32`：单行紧凑压缩排版；通过 `t.mock.method(globalThis, "fetch", fetcher)` 与 `t.after(...)` 自动回收 `kernel.close()`、清理 `mkdtemp` 临时目录并重置 `activatePrincipal(undefined)`，比直接启停 HTTP Server 快一个数量级且清理无泄漏。
  - `fixtures/free-chat-host.ts:31`：`task()` 辅助函数硬性断言 `assert.equal(all.length, 1)`，无法在产生子任务或多会话的进阶场景下复用。
- **更优替代方案**：由 `@better-me/agent-host/testing` 正式导出测试内核工厂替代跨包相对路径导入，格式化展开压缩代码，并支持按 `taskId` 查询任务。

### `apps/web/tests/fixtures/project-understanding.ts`
- **基础画像**：`13 lines` | 项目理解合成数据夹具（导出 `fixtureUnderstanding` 与 `fixtureSession(patch)`） | **状态**：`ACTIVE`（被 `understanding-client.test.ts`、`project-understanding-panel.test.tsx`、`betterme-agent-kernel.test.ts`、`resume-copilot.test.tsx`、`identity-agent-tasks.test.ts`、`agent-backup.test.ts` 等 6 个活动单测，以及 `evals/resume-quality/project-evidence-live.mjs` 与多个 `ui-lab` 页面复用）。
- **目录与职责放置审视**：位于 `tests/fixtures/` 恰当。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `fixtures/project-understanding.ts:3-8`：**导出顶层可变对象风险**——`fixtureUnderstanding` 为未冻结（`Object.freeze`）的共享对象引用，任何单测若原地 push `fixtureUnderstanding.claims` 会跨用例污染后续读取者（而 `fixtureSession` 每次返回新对象但内部空数组全新创建，若传入引用仍浅合并）。
- **更优替代方案**：将 `fixtureUnderstanding` 改为每次返回 `structuredClone` 的工厂函数或深度 `Object.freeze`，并在 `evals/` 复用场景下上移至 `@better-me/agent-contracts/testing`。

### `apps/web/tests/fixtures/synthetic-persistence.ts`
- **基础画像**：`26 lines` | 纯内存 `DocumentPersistenceController` 故障注入夹具 `syntheticPersistence`（支持独立触发 `official` / `draft` / `history` 三路存储写入失败） | **状态**：`ACTIVE`（被 `workspace-chrome.test.tsx`、`requirement-evidence.test.ts` 2 个活动单测及 `tests/ui-lab/resume-layout.tsx` 引用）。
- **目录与职责放置审视**：位于 `tests/fixtures/` 合理，亦可下沉至 `@better-me/storage/testing` 供全仓共享。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `fixtures/synthetic-persistence.ts:21-22`：`draftRepository` 的 `load` 永远写死返回 `null`、`save` 仅检查 `faults.draft` 而不实际保存草稿内容，且 `draftRepository` 与 `previousDraftRepository` 共用同一个无状态桩对象——若测试需验证崩溃重开后从草稿槽恢复内容的闭环，该桩会产生假空结果。
- **更优替代方案**：在 `draftRepository` 内用一个内存变量保存最新草稿并在 `load()` 返回，使其具备完整的内存读写对称性。

### `apps/web/tests/fixtures/widget-chat.ts`
- **基础画像**：`11 lines` | Agent 聊天组件级轻量 HTTP Seam 替身 `widgetChat`（转发至 `http://ui-fixture.invalid/ui-chat-fixture` 并执行真实 `bindResumeProposalSources`） | **状态**：`ACTIVE`（被 `agent-workspace.test.tsx`、`agent-p0-interaction.test.tsx`、`agent-companion-output.test.tsx` 3 个活动单测导入）。
- **目录与职责放置审视**：位于 `tests/fixtures/` 合理。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `fixtures/widget-chat.ts:4-11`：保留了真实的 `AbortSignal` 检查与 `bindResumeProposalSources` 提案源绑定逻辑，避免组件测试 Mock 掉核心提案安全绑定层，小巧精悍；仅缺代码格式化空格。
- **更优替代方案**：保持现有薄层 Seam 设计，纳入统一格式化。

### `apps/web/tests/fixtures/zhaopin/search-visible-anchor-contract.html`
- **基础画像**：`49 lines` | 智联招聘搜索结果页合成 HTML 契约夹具（覆盖标准卡片、大小写重复别名链接、薪资脱敏掩码 `**-**元`、`display:none` 隐藏企业名、外域伪造链接、单卡片多岗位冲突与 `<aside>` 侧栏推荐噪声） | **状态**：`ACTIVE`（被 `jd-search-capture.test.tsx` 与 `jd-embedded-session.test.ts` 读取验证）。
- **目录与职责放置审视**：位于 `tests/fixtures/zhaopin/` 结构清晰（恰与扁平堆放的 400 个根级测试形成鲜明对比）。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `fixtures/zhaopin/search-visible-anchor-contract.html:1-49`：零真实企业/岗位侵权数据，9 个边界样本精准针对抓取器最易出错的去重、隐藏节点误读与侧栏推荐混入问题，夹具设计规范。
- **更优替代方案**：保持该按平台划分子目录的夹具组织方式，并将 Liepin / BOSS / 51JOB 的内联 HTML 字符串夹具也统一抽离至 `tests/fixtures/<platform>/`。

### `apps/web/tests/fixtures/zhaopin/standalone-guest.html`
- **基础画像**：`23 lines` | 智联招聘职位详情页未登录访客截断门禁（`--guest-clamp` + `.job-detail-login-gate` + `<aside>` 推荐干扰项）合成 HTML 夹具 | **状态**：`ACTIVE`（被 `jd-browser-session.test.tsx` 与 `jd-embedded-session.test.ts` 读取验证）。
- **目录与职责放置审视**：位于 `tests/fixtures/zhaopin/` 清晰得当。
- **逐行缺陷、Mock 失真、定时器与断言深度审计**：
  - `fixtures/zhaopin/standalone-guest.html:6,9-10`：真实复现了原站拼写特征类名 `describtion-card`（含原站拼写 `b`）与登录门禁遮罩结构，同时包含 `<aside>推荐职位的正文绝不能替代当前职位。</aside>` 负向哨兵，简洁有效。
- **更优替代方案**：无需改动内容，仅需在根级招聘抓取测试向 `server/__tests__/recruitment/` 迁移时同步维护相对路径引用。

### `apps/web/tests/ui-lab/README.md`
- **基础画像**：`163 lines` | Atlas UI 隔离验收实验室手工运行手册（涵盖 `5186` 合成数据实验室、Cesium 本地 3D Tiles 夹具、`5197` 临时 SQLite 一致性回归、`5190` 生产打包对照与 `harvest-clarity.html` 状态可读性场景说明） | **状态**：`UI_LAB_ONLY`（纯手工 QA 文档，无自动化 CI 联动）。
- **目录与职责放置审视**：放在 `tests/ui-lab/README.md` 位置合理，但仅覆盖了早期约 `1/4` 的 `ui-lab` 入口（对后续散落新增的 `20+` 个 `*-live.config.ts`、`ui-audit.*`、`background-recovery.*` 等实验页毫无登记，导致整个 `ui-lab/` 演变为只增不减的验收遗迹墓地）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/README.md:31`：文档写死 3D Tiles 夹具 URL 端口为 `http://127.0.0.1:5188/__atlas-ui-lab/3d-fixture/tileset.json`，而 `ui-lab/vite.config.ts:120` 实际监听的是 `5186`（虽在 `34` 行补了一句“Substitute the actual lab port if different”，仍易误导复制粘贴）。
  - `ui-lab/README.md:95`：显式记录了手工命令 `pnpm exec tsx --test apps/web/tests/ui-lab/data.test.ts`，侧面印证该单测从未接入根目录 `scripts/run-unit-tests.mjs:16-17` 自动运行。
  - `ui-lab/README.md:67,90,134,149,155,157,159,161,163`：多处数字与英文单词黏连缺空格（如 `approximately120`、`bounded to60`、`production4096-entity`、`on5186`、`discovered1220`）。
- **更优替代方案**：建立单一 `ui-lab` 场景清单表（或迁移至 Storybook / Playwright Component Testing），清理已落入正式单测的一次性临时验收页，并将 `data.test.ts` 正式纳入 `pnpm test:unit`。

### `apps/web/tests/ui-lab/background-recovery.config.ts`
- **基础画像**：`22 lines` | 端口 `5198` 独立 Vite 配置（用内联中间件模拟 `/api/v1/enrichment/status` 返回 `revision: 11`、其余 `/api/*` 返回 `503`） | **状态**：`UNUSED`（全仓无任何 `package.json` 脚本、CI 工作流、`apps/desktop` 冒烟脚本或 `README` 引用，纯历史一次性排障遗留）。
- **目录与职责放置审视**：为单一 Hook（`useBackgroundEnrichment`）专门新建一整套 `.config.ts` + `.html` + `.tsx` 三件套并独占 `output/background-recovery-cache`，维护颗粒度过碎。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/background-recovery.config.ts:8`：每次运行在仓库根目录 `output/background-recovery-cache` 下生成孤立 Vite 缓存目录。
  - `ui-lab/background-recovery.config.ts:15-17`：硬编码手写 JSON 响应体，未通过 `job-service` 真实 Zod Schema 校验，后端协议字段演进时静默漂移。
- **更优替代方案**：将该 503 刷新告警恢复场景沉淀为 `useBackgroundEnrichment` 的正式 `node:test` 单元测试，删除 `background-recovery.{config.ts,html,tsx}` 三件套。

### `apps/web/tests/ui-lab/background-recovery.html`
- **基础画像**：`1 line` | `background-recovery.tsx` 的单行 HTML 挂载入口壳 | **状态**：`UNUSED`（无任何自动化脚本、测试或文档引用）。
- **目录与职责放置审视**：与 `background-recovery.config.ts` / `.tsx` 配套的孤立一次性 HTML 壳。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/background-recovery.html:1`：缺少 `<meta name="viewport">`，且未加载应用全局样式令牌，仅服务于一次性肉眼观察。
- **更优替代方案**：随 `background-recovery.*` 三件套一并归档删除。

### `apps/web/tests/ui-lab/background-recovery.tsx`
- **基础画像**：`21 lines` | 挂载 `useBackgroundEnrichment` 的极简探针页面（手动点击按钮将 `revision` 从 `10` 切到 `12` 观察告警消退） | **状态**：`UNUSED`（仅被未引用的 `background-recovery.html` 加载，且不受 `pnpm typecheck` 与 `pnpm lint` 检查）。
- **目录与职责放置审视**：纯 Hook 状态迁移验证完全不需要真实浏览器页面与独立 Vite 端口。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/background-recovery.tsx:7`：硬编码 `if (location.origin !== "http://127.0.0.1:5198") throw new Error(...)`，端口写死且无自动化断言脚本消费该页面。
- **更优替代方案**：转化为 `tests/atlas/use-background-enrichment.test.tsx` 中的 15 行组件/Hook 单测后删除。

### `apps/web/tests/ui-lab/browser-flow.mjs`
- **基础画像**：`77 lines` | 面向端口 `5186`/`5190` Atlas UI Lab 的 Playwright 页面交互脚本（导出 `runStreamingFlow` 与 `runControlProbe`） | **状态**：`UNUSED`（经全仓检索，这两个导出函数在全仓代码、脚本、测试与 `README.md` 中**零导入、零调用**！）。
- **目录与职责放置审视**：孤立的 `.mjs` 库文件，既无 CLI 入口也无测试运行器调用，且不受 TypeScript 检查。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/browser-flow.mjs:6`：使用已废弃的 Web API `navigator.platform.includes("Mac")` 判断全选快捷键。
  - `ui-lab/browser-flow.mjs:19-32,68-71`：硬编码大量中文按钮可访问名称（`"开始合成增量"`、`"筛选"`、`"平面视角 2D"`、`"空间视角 3D"`）及固定 `waitForTimeout(400/900/1000/500)`（`25,38,45,47,73` 行）；由于从不在 CI 运行，UI 文案一旦微调即静默腐烂。
- **更优替代方案**：若需保留流式交互性能探针，将其接入 `scripts/perf-bench/` 下的受控基准命令；否则作为无主死脚本删除。

### `apps/web/tests/ui-lab/capability.config.ts`
- **基础画像**：`10 lines` | 能力闭环实验室 Vite 配置（按环境变量 `CAPABILITY_LAB_ADOPTION` / `HANDOFF` / `M2` 切换端口 `5393..5396` 并代理 `/api/v1/agent` 至 `5399..5402`） | **状态**：`UI_LAB_ONLY`（由 `scripts/capability-lab.mjs:42` 及根 `package.json` 的手工命令 `pnpm dev:capabilities*` 调用，不参与 CI）。
- **目录与职责放置审视**：属于手工本地 Ollama 联调沙盒配置，放在 `tests/ui-lab/` 尚可，但 4 组布尔环境变量三元嵌套可读性差。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/capability.config.ts:5,8-9`：三层三元运算符 `adoption ? 5396 : handoff ? 5395 : m2 ? 5394 : 5393` 与上游端口 `5402/5401/5400/5399` 硬编码隐式配对，若同时设置两个环境变量会静默按优先级覆盖。
- **更优替代方案**：改为由启动器 `scripts/capability-lab.mjs` 通过单个环境变量 `CAPABILITY_LAB_PORT` / `CAPABILITY_AGENT_UPSTREAM` 显式传入动态空闲端口。

### `apps/web/tests/ui-lab/capability.html`
- **基础画像**：`1 line` | `capability.tsx` 的 HTML 入口页 | **状态**：`UI_LAB_ONLY`（由 `scripts/capability-lab.mjs` 手工开发模式服务）。
- **目录与职责放置审视**：与 `capability.config.ts` 配套的手工沙盒入口。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/capability.html:1`：未像其他隔离页那样声明内联 CSP `meta` 标签限制外部连接。
- **更优替代方案**：补充 `connect-src 'self'` CSP 声明以对齐实验室隔离规范。

### `apps/web/tests/ui-lab/capability.tsx`
- **基础画像**：`16 lines` | 在 `IdentityGate` 内独立挂载 `<CareerCapabilityTask initiallyOpen />` 的手工验收页 | **状态**：`UI_LAB_ONLY`（仅由 `capability.html` 加载，且被排除在 `apps/web/tsconfig.json:24` 类型检查之外）。
- **目录与职责放置审视**：手工子功能沙盒页。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/capability.tsx:6-8`：仅导入了 `index.css`、`studio.css`、`identity.css`，漏掉了 `theme.css` 与 `themes/workspace-theme.css`，导致部分 `--ui-*` / `--workspace-*` 语义令牌回退缺失。
- **更优替代方案**：将 `tests/ui-lab/**/*.tsx` 纳入独立的 `tsconfig.tests.json` `noEmit` 检查，并统一实验室基础样式表导入栈。

### `apps/web/tests/ui-lab/collection-consistency.browser.js`
- **基础画像**：`183 lines` | 配合 `playwright-cli run-code --filename` 手工运行的岗位采集一致性、去重、同义词与办公地址核对全链路浏览器断言脚本 | **状态**：`UI_LAB_ONLY`（仅在 `ui-lab/README.md:119` 文档中说明手工执行方式，**未接入任何 `package.json` 测试命令或 CI**）。
- **目录与职责放置审视**：包含了极高业务价值的端到端契约断言（LinkedIn 追踪参数去重、猎聘标题地区提取、英文 `Shanghai, China` 归一化、未核实街道不上图、移动端横向溢出检查），却以无类型 `.browser.js` 形态沉睡在手工目录中！
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/collection-consistency.browser.js:2,69`：作为 `playwright-cli run-code` 匿名箭头函数片段编写，无法被 Node Test Runner 或标准 Playwright Runner 直接加载执行；且每次重跑依赖人工重启 `5197` 临时 SQLite 服务（`README.md:120`）。
  - `ui-lab/collection-consistency.browser.js:166,179`：硬编码相对路径截图输出 `output/playwright/collection-consistency-*.png`。
- **更优替代方案**：将该高价值回归脚本升级为标准自动化 E2E 测试（自动在 `beforeEach` 拉起随机端口临时 SQLite + Vite 实例并在 `afterEach` 销毁），纳入 CI 守护。

### `apps/web/tests/ui-lab/collection-consistency.config.ts`
- **基础画像**：`92 lines` | 端口 `5197` 隔离岗位一致性实验室 Vite 配置（在 OS 临时目录创建真实 SQLite `jobs.sqlite`、种子化 22 条禁用源岗位并挂载白名单 HTTP 代理中间件） | **状态**：`UI_LAB_ONLY`（仅手工通过 `vite --config` 启动）。
- **目录与职责放置审视**：`9-11` 行直接跨包相对导入 `../../../job-service/src/{application,http,repository}` 源码，且未被任何 `tsconfig` 覆盖。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/collection-consistency.config.ts:24,54`：`POST /__collection-consistency/session` 对同源任意请求直接返回完整内存 Bearer `token`，依赖 `127.0.0.1:5197` 单机隔离假设；若未来有人仿照 `ui-audit.config.ts` 误绑 `0.0.0.0` 将暴露接口。
  - `ui-lab/collection-consistency.config.ts:65`：长达 290 字符的单行正则路由白名单与 `job-service` 真实路由表手工双写维护，新增接口时易失步。
- **更优替代方案**：与 `collection-consistency.browser.js` 整合为自包含的自动化集成测试套件，使用随机端口 `0` 取代硬编码 `5197`。

### `apps/web/tests/ui-lab/collection-consistency.html`
- **基础画像**：`1 line` | `collection-consistency.tsx` 的单行 HTML 入口 | **状态**：`UI_LAB_ONLY`。
- **目录与职责放置审视**：手工实验室 HTML 壳。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑，随 `collection-consistency` 套件存续。
- **更优替代方案**：在合并入自动化 E2E 夹具时由统一虚拟 HTML 模板生成，减少三件套文件碎片。

### `apps/web/tests/ui-lab/collection-consistency.tsx`
- **基础画像**：`29 lines` | 获取临时会话 Token 并挂载真实 `<AtlasWorkspace active devJobIndex={bootstrap} />` 的隔离回归前端入口 | **状态**：`UI_LAB_ONLY`。
- **目录与职责放置审视**：不受 `tsconfig` 类型检查保护，若 `AtlasWorkspace` 必填 Props 变更仅在手工启动 Vite 时才会报错。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/collection-consistency.tsx:5-11`：手工罗列 6 个全局 CSS 导入（顺序与 `src/main.tsx:13-26` 不完全一致且缺少 `design-system/tokens.css` 与 `primitives.css`），导致实验室样式与真实生产入口存在细微级联差异！
- **更优替代方案**：抽取单一 `src/styles/app-foundation.ts` 供 `main.tsx` 与所有测试实验室共享，消除样式栈漂移。

### `apps/web/tests/ui-lab/collection-scope.browser.js`
- **基础画像**：`101 lines` | 早期针对端口 `5196` 5,000 岗实验室的地区过滤回执与工作制度披露 `playwright-cli run-code` 脚本 | **状态**：`UNUSED`（全仓无任何脚本、`README` 或测试引用，仅出现在历史归档报告 `docs/reports/job-collection-consistency-2026-10-31.md` 中，功能已被 `collection-consistency.browser.js` 取代）。
- **目录与职责放置审视**：**已腐烂的死脚本**。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/collection-scope.browser.js:3,51`：**严重端口冲突与前提失效**！第 `3` 行硬性要求 `http://127.0.0.1:5196/tests/ui-lab/`，第 `51` 行等待页脚出现 `"5000"` 个岗位；然而当前仓库中端口 `5196` 已被 `source-refresh-recovery.config.ts:42`（仅 22 岗）、`project-understanding.config.ts:11` 与 `ui-audit.config.ts:15` 三处抢占，而 5,000 岗主实验室早已迁至 `5186`（`ui-lab/vite.config.ts:120`）——该脚本按当前配置已无法运行通过！
- **更优替代方案**：直接删除该过时死脚本（其核心地区回执断言已在 `collection-consistency.browser.js` 与单元套件中覆盖）。

### `apps/web/tests/ui-lab/committee-task-live.config.ts`
- **基础画像**：`45 lines` | 评审委员会任务（`studio_committee`）隔离验收 Vite 配置（启动真实 `createAgentServer` 注入脚本化多轮审查回答与第 4 轮故意 `finishReason: "length"` 截断） | **状态**：`UI_LAB_ONLY`（仅配合手工桌面脚本 `apps/desktop/tests/committee-task-smoke.cjs` 使用，注意 `package.json:14` `test:desktop` 仅匹配 `*.test.{ts,cjs}`，故该冒烟脚本**不在 CI 执行**）。
- **目录与职责放置审视**：`11-12` 行跨包导入 `../../../agent-host/src/server` 与 `tests/fixtures/checkpointer`，且压缩为高密度长行。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/committee-task-live.config.ts:14,45`：**端口硬编码冲突**——硬编码 `port: 5296, strictPort: true`，与同目录 `free-chat-live.config.ts:13,42` 的 `port: 5296` **100% 冲突**，两个验收服务无法并行启动。
  - `ui-lab/committee-task-live.config.ts:18`：`mkdtemp` 创建临时目录 `betterme-committee-browser-` 后，在 `33` 行 `vite.httpServer.once("close")` 中只关闭了 `host.close()`，**遗漏 `rm(directory, { recursive: true, force: true })`**，每次运行泄漏临时目录。
- **更优替代方案**：补齐 `close` 时的临时目录清理，改用动态端口或独立端口段，并将 `committee-task-smoke.cjs` 升级为受 CI 调度的正式测试或归档清理。

### `apps/web/tests/ui-lab/committee-task-live.html`
- **基础画像**：`1 line` | `committee-task-live.tsx` 的 HTML 挂载壳 | **状态**：`UI_LAB_ONLY`（由手工脚本 `apps/desktop/tests/committee-task-smoke.cjs` 引用）。
- **目录与职责放置审视**：手工验收页入口壳。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑，依赖 `committee-task-live.config.ts:16` 的 `transformIndexHtml` 注入 `window.__BETTER_ME_RUNTIME__`。
- **更优替代方案**：随 `committee-task-live` 套件统一纳管。

### `apps/web/tests/ui-lab/committee-task-live.tsx`
- **基础画像**：`48 lines` | 注册临时合成账号并在真实 `/api/v1/agent/tasks` 上驱动 `<CareerAnalysisPanel kind="committee" />` 的验收页 | **状态**：`UI_LAB_ONLY`（脱离 `tsconfig` 类型检查）。
- **目录与职责放置审视**：手工浏览器验收入口。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/committee-task-live.tsx:21`：组件挂载即启动永久 `500ms` `setInterval` 轮询 `/__committee-task-qa/state`，页面停留期间无停止条件。
  - `ui-lab/committee-task-live.tsx:31`：`initialize` 中用 `for (let i = 0; i < 100; i++)` + `setTimeout(20)` 轮询根任务完成。
- **更优替代方案**：纳入 `tsconfig.tests.json` 类型检查，并在任务进入终态后停止 `/__committee-task-qa/state` 轮询。

### `apps/web/tests/ui-lab/companion-fixture.ts`
- **基础画像**：`20 lines` | Atlas UI Lab 可选（`?companion=1`）Agent Companion 拦截桩 `installCompanionFixture`（仅放行 `GET /api/v1/agent/runtimes` 返回 4 个合成 CLI 运行时，其余请求一律 `403`） | **状态**：`UI_LAB_ONLY`（由 `ui-lab/main.tsx:9,25` 导入）。
- **目录与职责放置审视**：作为 `ui-lab/main.tsx` 的内部辅助模块放在 `ui-lab/` 合理。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/companion-fixture.ts:11`：硬编码只拦截 `url.origin === "http://127.0.0.1:5179"` 的请求；若前端改为走同源相对路径 `/api/v1/agent/*`（如网关/代理模式），该拦截器将静默放行落向 Vite 中间件而非返回预期的 4 个合成 `runtimes`！
- **更优替代方案**：改为按 `url.pathname.startsWith("/api/v1/agent/")` 匹配拦截，彻底与固定端口号 `5179` 解耦。

### `apps/web/tests/ui-lab/configured-gold.html`
- **基础画像**：`26 lines` | “公开五例 · 云端模型对照”独立操作员页面 HTML（严格内联 CSP `connect-src http://127.0.0.1:5340`） | **状态**：`UI_LAB_ONLY`（仅在 `evals/resume-quality/README.md` 中作为人工云端模型评测桥前端引用）。
- **目录与职责放置审视**：实质上属于 `evals/resume-quality/` 的评测前端控制台，却寄居在 `apps/web/tests/ui-lab/` 下（仅为了借用同源 `localStorage.getItem("better-me:llm-config")` 读取本机已配模型密钥）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/configured-gold.html:6,24`：设计克制安全，通过强 CSP 锁死仅允许连接本机 `5340` 评测桥，防止页面向其他外站发包。
- **更优替代方案**：随着应用模型配置从旧扁平 `localStorage["better-me:llm-config"]` 迁移至多账号路由中心（Multi-Account Hub），需同步评估该评测桥读取配置的方式或迁入 `evals/resume-quality/ui/`。

### `apps/web/tests/ui-lab/configured-gold.ts`
- **基础画像**：`44 lines` | `configured-gold.html` 的原生 DOM 控制脚本（只读提取 `localStorage.getItem("better-me:llm-config")` 元数据展示，用户点击授权后 POST 至 `http://127.0.0.1:5340/run` 并轮询 `/state`） | **状态**：`UI_LAB_ONLY`。
- **目录与职责放置审视**：评测辅助脚本，不在 `tsconfig` 编译范围内。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/configured-gold.ts:5`：直接读取未按账号作用域隔离的遗留键 `"better-me:llm-config"`；在多账号体系或已登录不同 `owner` 的桌面端环境下可能读不到新模型路由池或读到旧残留配置。
  - `ui-lab/configured-gold.ts:37-38`：点击运行按钮时将包含明文 `apiKey` 的 `selected` 对象经纯 HTTP POST 发往本机 `127.0.0.1:5340/run`（依赖本机无恶意进程抢占 `5340` 端口）。
- **更优替代方案**：评测桥启动时生成一次性随机握手挑战码由操作员在 URL hash 传入，防止本机非授权端口监听截获 `apiKey`。

### `apps/web/tests/ui-lab/data.test.ts`
- **基础画像**：`55 lines` | `ui-lab/data.ts` 合成 5,000 / 15,000 岗位数据集生成、增量流式 60 批次上限与游标落后回退 `delta-too-large` 全量快照的 `node:test` 单元测试 | **状态**：`UI_LAB_ONLY`（**被 `pnpm test:unit` 遗漏的孤儿单元测试！**）。
- **目录与职责放置审视**：**典型测试运行器盲区受害者**——这是一个标准、无外部依赖的 `node:test` 契约单测，只因放在子目录 `apps/web/tests/ui-lab/data.test.ts`，而 `scripts/run-unit-tests.mjs:16-17` 仅使用单层非递归通配符 `apps/web/tests/*.test.ts`，导致它在日常 `pnpm test` 与 GitHub Actions CI 中**从不运行**！
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/data.test.ts:4`：跨服务相对导入 `../../../job-service/src/dataset-sync-contract`。
  - `ui-lab/data.test.ts:7-29`：同步循环构建并 `structuredClone` + `AtlasDatasetSchema.parse` 5,000 与 15,000 条完整岗位图谱（共 20,000 条记录二次 Zod 校验），单文件耗时约 `1~2s`，但断言严谨有效。
- **更优替代方案**：立即修改 `scripts/run-unit-tests.mjs:16-17` 支持子目录通配符 `apps/web/tests/**/*.test.{ts,tsx}`，使 `data.test.ts` 及重构后的领域子目录测试全部纳入 CI 自动化守卫！

### `apps/web/tests/ui-lab/data.ts`
- **基础画像**：`124 lines` | Atlas UI Lab 内存合成数据集与流式增量同步状态机（导出 `createLabDataset`、`createLabState`、`advanceLab`、`syncLab`） | **状态**：`UI_LAB_ONLY`（被 `ui-lab/vite.config.ts:8` 与孤儿测试 `ui-lab/data.test.ts:5` 导入）。
- **目录与职责放置审视**：作为 `ui-lab` 核心数据生成器位置合理，但 `3,7` 行直接跨包导入 `../../../job-service/tests/synthetic-atlas` 与 `../../../job-service/src/dataset-sync-contract`。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/data.ts:66-72,97-124`：完整复现了 `DATASET_SYNC_PROTOCOL` 的 `unchanged` / `delta` / `delta-too-large` 快照降级契约，且所有企业名、薪资与 `https://careers.example.test/` 链接均为纯合成样本，无真实数据污染。
  - `ui-lab/data.ts:19,75`：`LabState.timer` 将 Node `setInterval` 句柄混入数据状态对象中，略微耦合了纯数据转换与定时器控制。
- **更优替代方案**：将 `DATASET_SYNC_PROTOCOL` 常量与 Schema 下沉至共享契约包 `@better-me/opportunities`，消除跨服务 `../../../job-service/src/*` 私有导入。

### `apps/web/tests/ui-lab/delivery.config.ts`
- **基础画像**：`11 lines` | 端口 `5411`（`delivery-verification.localhost`）正式机会工作台投递行动卡手工验证 Vite 配置 | **状态**：`UNUSED`（全仓无任何脚本、测试或 `ui-lab/README.md` 引用，仅残留于 `docs/reports/domestic-delivery-2026-11-05.md`）。
- **目录与职责放置审视**：一次性手工验证遗留配置。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/delivery.config.ts:10`：要求浏览器必须通过自定义主机名 `delivery-verification.localhost:5411` 访问（配合 `delivery.tsx:10` 硬校验），在未配置本地 hosts 解析的环境下无法直接用 `127.0.0.1` 打开。
- **更优替代方案**：投递行动卡交互已可由 HappyDOM 组件测试或统一 Storybook 承载，建议清理 `delivery.{config.ts,html,tsx}` 三件套。

### `apps/web/tests/ui-lab/delivery.html`
- **基础画像**：`2 lines` | `delivery.tsx` 的 HTML 挂载入口 | **状态**：`UNUSED`（除 `opportunities.css` 一处注释提及外无任何运行时或脚本引用）。
- **目录与职责放置审视**：孤立一次性 HTML 壳。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：随 `delivery.*` 三件套一并清理。

### `apps/web/tests/ui-lab/delivery.tsx`
- **基础画像**：`23 lines` | 向 `localStorage` 写入 3 条合成 BOSS/51job/猎聘机会并挂载 `<OpportunityWorkspace>` 的手工验证页 | **状态**：`UNUSED`（无自动化执行入口且不受 `tsconfig` 类型检查）。
- **目录与职责放置审视**：孤立一次性手工沙盒页。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/delivery.tsx:6-7`：仅导入 `studio.css` 与 `confirmation.css`，漏掉了 `index.css`、`theme.css`、`themes/workspace-theme.css` 与 `opportunities.css`（依赖组件内部副作用导入），导致明暗切换（`21` 行）缺少顶层主题令牌支撑！
  - `ui-lab/delivery.tsx:11,17`：直接读写未隔离作用域的 `localStorage.getItem(OPPORTUNITY_STORAGE_KEY)`。
- **更优替代方案**：转化为 `tests/opportunities/opportunity-delivery-card.test.tsx` 单测后删除该孤立沙盒。

### `apps/web/tests/ui-lab/desktop-boundaries.html`
- **基础画像**：`2 lines` | `desktop-boundaries.tsx` 工作区窗口接缝验收 HTML 入口 | **状态**：`UI_LAB_ONLY`（由 Batch 10A 中的 `ui-lab/agent-panel.config.ts` 引用，仅手工运行）。
- **目录与职责放置审视**：手工视觉接缝检查入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：纳入统一的桌面壳层 Playwright 视觉基线用例后合并清理。

### `apps/web/tests/ui-lab/desktop-boundaries.tsx`
- **基础画像**：`55 lines` | 挂载真实 `<DesktopShell>` + `<BetterMeAgentCenter>` + `<AgentSidebarProvider>` 与内存合成任务列表的窗口铺满接缝验收页 | **状态**：`UI_LAB_ONLY`（不在 `tsconfig` 类型检查范围内）。
- **目录与职责放置审视**：手工 UI 接缝沙盒。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/desktop-boundaries.tsx:25`：使用模块顶层 `await repository.save(state, 0)`（Top-Level Await），对旧目标构建环境敏感。
  - `ui-lab/desktop-boundaries.tsx:17`：全局覆写 `window.fetch` 返回固定 `{ status: "unavailable", syntheticOnly: true }`，未区分静态资源或同源图标请求。
- **更优替代方案**：纳入 `tsconfig.tests.json` 类型检查，防止 `DesktopShell` 或 `AgentTaskRecord` 字段演进导致沙盒静默损坏。

### `apps/web/tests/ui-lab/desktop-menubar.html`
- **基础画像**：`1 line` | `desktop-menubar.tsx` 桌面顶栏自动隐藏验收 HTML 入口 | **状态**：`UI_LAB_ONLY`（由手工 Electron 冒烟脚本 `apps/desktop/tests/menubar-smoke.cjs` 引用，未纳入 `pnpm test:desktop`）。
- **目录与职责放置审视**：手工桌面冒烟入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：将 `menubar-smoke.cjs` 纳入可选桌面端回归套件或转为 Playwright 组件视口测试。

### `apps/web/tests/ui-lab/desktop-menubar.tsx`
- **基础画像**：`33 lines` | 挂载 `<DesktopShell>` 验证桌面菜单栏自动隐藏与唤出交互的隔离页面 | **状态**：`UI_LAB_ONLY`（**已发生真实 TypeScript 类型漂移损坏！**）。
- **目录与职责放置审视**：**失管 `ui-lab` 导致静默类型腐烂的铁证**！因为 `apps/web/tsconfig.json:24` 仅包含 `"include": ["src"]`，该文件完全逃过了 `pnpm typecheck`。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/desktop-menubar.tsx:14-17`：**真实 TypeScript 编译错误（TS2739）**！`DesktopDock.tsx:10` 中 `export type DesktopPage = "home" | "resume" | "agent" | "opportunities" | "growth" | "resources" | "atlas" | "autopilot"` 已扩展为 8 个成员，而本文件第 `14-17` 行的 `const titles: Record<DesktopPage, string>` 仍停留在旧版 6 个键，**缺失 `"home"` 与 `"growth"`**！不仅一旦开启类型检查即报错，而且在沙盒内点击 Dock 的“主页 (`home`)”或“成长 (`growth`)”图标时 `<h1>{titles[page]}</h1>`（`23` 行）会直接渲染为空白 `undefined`！
- **更优替代方案**：立即将 `tests/**` 纳入 `tsconfig.tests.json` 并接入 `pnpm typecheck` CI 门禁；补齐 `titles` 中的 `home` 与 `growth` 映射（或直接复用生产工作区标题字典）。

### `apps/web/tests/ui-lab/experience-refine-live.config.ts`
- **基础画像**：`40 lines` | 端口 `5298` 经历润色（`experience_refine`）隔离 Vite 配置（内置真实 `createAgentServer` + 脚本化润色追问响应） | **状态**：`UNUSED`（全仓无任何 `package.json` 脚本、`apps/desktop` 冒烟脚本或 `README` 引用）。
- **目录与职责放置审视**：与 `committee-task-live.config.ts`、`free-chat-live.config.ts`、`project-task-live.config.ts`、`jd-ocr-live.config.ts` 高度同构，5 个文件各自复制粘贴了 ~35 行几乎一模一样的 `createAgentServer` + HTTP 代理中间件 + `transformIndexHtml` 注入代码！
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/experience-refine-live.config.ts:18,24`：`mkdtemp` 创建临时目录 `betterme-experience-refine-browser-` 后，在 `vite.httpServer.once("close")` 中仅关闭 HTTP 服务，**从未删除临时目录**，造成系统临时盘泄漏。
  - `ui-lab/experience-refine-live.config.ts:10-11`：跨包直接导入 `../../../agent-host/src/server` 与 `tests/fixtures/checkpointer`。
- **更优替代方案**：经历润色任务已在根级自动化单测中覆盖；若保留手工联调模式，应将 5 个 `*-live.config.ts` 合并为一个支持 `?mode=chat|refine|project|committee|ocr` 的通用 `agent-tasks-lab.config.ts`（削减 80% 重复脚手架并统一清理 `mkdtemp`）。

### `apps/web/tests/ui-lab/experience-refine-live.html`
- **基础画像**：`2 lines` | `experience-refine-live.tsx` 的 HTML 挂载入口 | **状态**：`UNUSED`（仅被未引用的 `experience-refine-live.config.ts` 指定为 `optimizeDeps.entries`）。
- **目录与职责放置审视**：孤立一次性验收页入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：合并至统一 Agent Tasks Lab 入口或清理删除。

### `apps/web/tests/ui-lab/experience-refine-live.tsx`
- **基础画像**：`24 lines` | 自动注册临时账号并在真实 `AgentTaskKernel` 上挂载 `<ResumeWritingCopilot>` 的隔离验收页 | **状态**：`UNUSED`（无任何自动化或文档入口调用，且不在 `tsconfig` 检查范围内）。
- **目录与职责放置审视**：与 `free-chat-live.tsx`、`project-task-live.tsx`、`jd-ocr-live.tsx` 重复编写了完全相同的 `start()` 注册/登录引导样板（`11-15` 行）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/experience-refine-live.tsx:12`：`readRuntimeConnection()!.agentToken` 非空断言依赖必须由 `experience-refine-live.config.ts` 启动注入；若用默认 `ui-lab/vite.config.ts` 打开页面直接抛空指针异常。
- **更优替代方案**：合并入统一的 Agent 任务调试台并纳入类型检查，或直接清理。

### `apps/web/tests/ui-lab/free-chat-live.config.ts`
- **基础画像**：`42 lines` | 端口 `5296` 自由对话 / JD 匹配 / 模拟面试三合一真实 `AgentTaskKernel` 隔离 Vite 配置 | **状态**：`UI_LAB_ONLY`（配合手工 Electron 脚本 `apps/desktop/tests/mock-interview-smoke.cjs` 使用，未接入 CI）。
- **目录与职责放置审视**：同样复制粘贴了 40 行跨包 `createAgentServer` + 代理中间件代码。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/free-chat-live.config.ts:13,42`：**端口硬编码冲突**——写死 `port: 5296, strictPort: true`，与 `committee-task-live.config.ts:14,45` 完全撞车。
  - `ui-lab/free-chat-live.config.ts:18,26`：`mkdtemp` 创建 `betterme-free-chat-browser-` 临时目录后在服务器关闭时**未调用 `rm()` 清理**。
- **更优替代方案**：抽离共享 `createIsolatedAgentLabPlugin()` 统一管理随机端口、账号引导与 `mkdtemp` 销毁。

### `apps/web/tests/ui-lab/free-chat-live.html`
- **基础画像**：`2 lines` | `free-chat-live.tsx` 的 HTML 入口壳 | **状态**：`UI_LAB_ONLY`（由手工脚本 `apps/desktop/tests/mock-interview-smoke.cjs` 引用）。
- **目录与职责放置审视**：手工冒烟入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：纳入统一 Agent 任务实验室路由。

### `apps/web/tests/ui-lab/free-chat-live.tsx`
- **基础画像**：`52 lines` | 通过 `?pane=advisor|companion|drawer|interview|report|ledger|config-probe` 多面板切换挂载 `AgentWorkspace`、`AgentCompanion`、`JdMatchDrawer`、`JdMatchModal`、`AiConfigModal`、`AgentTaskLedger` 的手工验收工作台 | **状态**：`UI_LAB_ONLY`（脱离 `tsconfig` 类型检查与 ESLint）。
- **目录与职责放置审视**：单行超长压缩 JSX（第 `44`、`47` 行均超 `500` 字符！），难以阅读和维护。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/free-chat-live.tsx:41`：顶部导航使用原生 `<a href="?pane=...">` 触发整页刷新重跑 `start()`，而非局部状态或 `popstate` 路由。
  - `ui-lab/free-chat-live.tsx:44-47`：高度压缩的嵌套三元 JSX 且零类型检查守卫，任一业务组件 Props 签名重构都会令该文件静默失配。
- **更优替代方案**：格式化拆分长行并纳入 `tsconfig.tests.json` `noEmit` 编译门禁。

### `apps/web/tests/ui-lab/harvest-clarity.html`
- **基础画像**：`10 lines` | `harvest-clarity.tsx` 采集状态可读性验收页 HTML（含严格内联 CSP `connect-src 'self'; form-action 'none'`） | **状态**：`UI_LAB_ONLY`（在 `ui-lab/README.md:153` 文档化，并由手工脚本 `apps/desktop/tests/harvest-background-entry.cjs` 引用）。
- **目录与职责放置审视**：纯前端无后端依赖的组件状态画廊页入口，相当于手写的轻量 Storybook Canvas。
- **逐行缺陷、漂移风险与工程纪律审计**：CSP 约束良好，无功能缺陷。
- **更优替代方案**：未来演进至统一组件画廊（Storybook / Ladle）时直接转为 `AtlasHarvestProgress.stories.tsx`。

### `apps/web/tests/ui-lab/harvest-clarity.tsx`
- **基础画像**：`271 lines`（`ui-lab/` 目录中最大的文件） | 零后端依赖的招聘采集右栏状态可读性画廊（覆盖 `partial`/`login`/`verification`/`unknown`/`query-error`/`import-error`/`success`/`cancelled`/`running` 9 种采集回执场景 × 4 种后台补全状态 × 600px/380px/窄屏与明暗主题切换，含 1,220 张合成卡片） | **状态**：`UI_LAB_ONLY`。
- **目录与职责放置审视**：实质上是高质量的交互式组件状态画廊（Component Story），但因放在 `tests/ui-lab/` 下未纳入 `tsconfig` 类型检查。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/harvest-clarity.tsx:164`：内联 `fixtureCss` 使用了 `margin:0!important;padding:0!important;overflow:hidden!important;` 强行压制业务容器样式。
  - `ui-lab/harvest-clarity.tsx:241`：写出 `<AtlasLiveHarvestResults view={view} busy={busy} {...{ compactHeading: true }} />`——**故意使用对象展开 `{...{ compactHeading: true }}` 绕过或掩盖多余属性检查的痕迹**，一旦未开启 `tsconfig` 检查极易隐藏真实组件接口变更！
- **更优替代方案**：将该文件纳入 `tsconfig.tests.json` 类型检查，移除 `{...{ compactHeading: true }}` 绕过写法（直接对齐 `AtlasLiveHarvestResultsProps` 正式属性），并接入 Playwright 视觉快照矩阵自动巡检 9 种状态卡片有无裁切遮挡。

### `apps/web/tests/ui-lab/identity.config.ts`
- **基础画像**：`11 lines` | 端口 `5323`（`identity-regression.localhost`，代理 `/api/v1/agent` 至 `5329`）的身份门禁隔离 Vite 配置 | **状态**：`UNUSED`（全仓代码、脚本、测试与文档中**零引用**！）。
- **目录与职责放置审视**：无主的孤立配置文件，连对应的专用 `.html` 或启动上游 `5329` 的脚本都不存在。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/identity.config.ts:9-10`：写死 `allowedHosts: ["identity-regression.localhost"]` 与死上游 `http://127.0.0.1:5329`，单独启动必报 `502 Bad Gateway` 代理错误；相关身份流程已被自动化测试 `runtime-identity-deployment.test.ts` 与 `social-login.test.tsx` 完整覆盖。
- **更优替代方案**：直接删除该无主死配置文件。

### `apps/web/tests/ui-lab/index.html`
- **基础画像**：`3 lines` | Atlas UI 隔离验收主实验室 HTML 入口（挂载 `./main.tsx`） | **状态**：`UI_LAB_ONLY`（由 `ui-lab/vite.config.ts`、`ui-lab/production.config.ts:49`、`ui-lab/verify-production.mjs:15`、`apps/desktop/tests/atlas-browse-entry.cjs` 及 `ui-lab/README.md` 引用，不参与 CI）。
- **目录与职责放置审视**：`tests/ui-lab/` 主画布入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑，依赖 Vite 插件响应头注入 CSP。
- **更优替代方案**：保留为主实验室入口，与自动化视觉/性能门禁按需联动。

### `apps/web/tests/ui-lab/jd-ocr-live.config.ts`
- **基础画像**：`37 lines` | 端口 `5301` 原图 JD OCR 任务（`jd_ocr`）隔离 Vite 配置（启动真实 `createAgentServer` 校验图片 SHA-256 完整性，首轮故意返回 `finishReason: "length"` 测试截断处理，并对旧直连模型路由返回 `410`） | **状态**：`UI_LAB_ONLY`（配合手工脚本 `apps/desktop/tests/jd-ocr-smoke.cjs` 使用，不在 CI 执行）。
- **目录与职责放置审视**：第 4 份高度重复的 `createAgentServer` + Vite 代理中间件单行压缩配置，跨包导入 `../../../agent-host/*`（`11-12` 行）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/jd-ocr-live.config.ts:17,25`：`mkdtemp` 创建 `betterme-ocr-browser-` 临时目录后，在 `vite.httpServer.once("close")` 中仅关闭 `host.close()`，**遗漏 `rm(directory, { recursive: true, force: true })`** 导致临时文件泄漏。
- **更优替代方案**：合并入共享 `createIsolatedAgentLabPlugin()` 并补齐 `mkdtemp` 清理；核心协议已在 `jd-ocr-http.test.ts` 中覆盖。

### `apps/web/tests/ui-lab/jd-ocr-live.html`
- **基础画像**：`2 lines` | `jd-ocr-live.tsx` 的 HTML 挂载入口 | **状态**：`UI_LAB_ONLY`（由手工脚本 `apps/desktop/tests/jd-ocr-smoke.cjs` 引用）。
- **目录与职责放置审视**：手工桌面冒烟入口壳。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：收敛至统一 Agent 任务实验室。

### `apps/web/tests/ui-lab/jd-ocr-live.tsx`
- **基础画像**：`32 lines` | 挂载 `<AgentCompanion>` 与 `<JdMatchModal>` 验证截图上传走统一 `tasks` 内核的隔离验收页 | **状态**：`UI_LAB_ONLY`（脱离 `tsconfig` 类型检查）。
- **目录与职责放置审视**：与其余 `*-live.tsx` 重复相同的账号自动注册样板（`25-31` 行）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/jd-ocr-live.tsx:13`：硬编码 `baseUrl: "http://127.0.0.1:5301/__synthetic-model/v1"`，与 `jd-ocr-live.config.ts:37` 的固定端口强耦合。
- **更优替代方案**：改为使用 ` `${location.origin}/__synthetic-model/v1` ` 动态同源地址并纳入 `tsconfig.tests.json` 检查。

### `apps/web/tests/ui-lab/learning-path.config.ts`
- **基础画像**：`6 lines` | 端口 `5336` 资料学习路径隔离实验室 Vite 配置（包装 `./growth-loop-live.config.ts` 并注入可按周快进的合成时钟 `advanceWeek`） | **状态**：`UI_LAB_ONLY`（手工配置，不在 CI 执行）。
- **目录与职责放置审视**：轻量薄封装，复用 `growth-loop-live.config.ts` 的做法明显优于 5 个复制粘贴的 `*-live.config.ts`。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/learning-path.config.ts:4-6`：模块级可变时间 `let time = Date.now()` 在进程存活期间单向累加，多标签页访问共享同一突进时钟。
- **更优替代方案**：保持对 `growthLoopLab` 工厂的复用模式，纳入 `tsconfig` 检查。

### `apps/web/tests/ui-lab/learning-path.html`
- **基础画像**：`2 lines` | `learning-path.tsx` 的 HTML 入口壳 | **状态**：`UI_LAB_ONLY`（由 `learning-path.config.ts`、`learning-translation.config.ts`、`learning-translation-real.config.ts` 及手工脚本 `apps/desktop/tests/learning-path-entry.cjs`、`training-kit-acceptance.cjs` 共用）。
- **目录与职责放置审视**：3 个学习/翻译实验室配置共享同一 HTML 入口，复用度良好。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：保持单入口复用。

### `apps/web/tests/ui-lab/learning-path.tsx`
- **基础画像**：`31 lines` | 支持 `?user=synthetic-growth-*` 多租户账号切换并挂载 `<GrowthWorkspace />` 的资料学习隔离验收页 | **状态**：`UI_LAB_ONLY`（不在 `tsconfig` 类型检查范围内）。
- **目录与职责放置审视**：手工多账号学习工坊验收入口。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/learning-path.tsx:12,29`：**漏包 `<UiPreferencesProvider>` 上下文提供者**！第 `12` 行用原生 `document.documentElement.dataset.theme = ...` 切换明暗并直接裸挂载 `<GrowthWorkspace />`，而未在顶层包裹 `<UiPreferencesProvider>`——若 `<GrowthWorkspace />` 内部子组件调用 `useUiPreferences()` 读取 `locale`/`theme` 将只能拿到默认回退值，点击顶部“切换深色”按钮不会通知 React Context 订阅者！
- **更优替代方案**：用 `<UiPreferencesProvider>` 包裹 `<Lab />` 并通过 `setTheme` 驱动主题切换，纳入 `tsconfig.tests.json`。

### `apps/web/tests/ui-lab/learning-translation-real.config.ts`
- **基础画像**：`44 lines` | 端口 `5338` 本地真实 PDF2zh + Ollama 双语对照翻译手工联调配置（需显式传入 `BETTERME_PDF2ZH_PYTHON` 与 `BETTERME_PDF2ZH_ASSETS`） | **状态**：`UI_LAB_ONLY`（手工联调专用，文档见 `docs/operations/pdf2zh-local-runtime.md`）。
- **目录与职责放置审视**：`4` 行跨包导入 `../../../agent-host/src/growth/pdf2zh-engine.ts`。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/learning-translation-real.config.ts:18-22`：在 Vite Node 进程内直接覆写 `globalThis.fetch` 嗅探 `http://127.0.0.1:11434/api/generate` 计数。
  - `ui-lab/learning-translation-real.config.ts:32-33`：安全防护到位——通过 SHA-256 白名单锁死仅允许对固定公开脱敏样本记录 `model-trace-*.ndjson`（权限 `0o600`），防止误把私人 PDF 内容写入调试轨迹。
- **更优替代方案**：保留为手工本地推理联调入口，纳入 Node 侧 `tsconfig` 类型检查。

### `apps/web/tests/ui-lab/learning-translation.config.ts`
- **基础画像**：`48 lines` | 端口 `5337` 模拟 PDF 翻译进度流（`parsing` → `translating` → `typesetting`，含每步 `2000ms` 可取消延迟，原样返回输入字节且标记 `simulation: true`）隔离实验室配置 | **状态**：`UI_LAB_ONLY`（手工验收配置，不在 CI 运行）。
- **目录与职责放置审视**：复用 `growthLoopLab` 工厂，跨包导入 `LearningTranslationEngine` 类型（`3` 行）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/learning-translation.config.ts:24`：传递了 `{ signal }` 给 `timers/promises` 的 `delay(2000, undefined, { signal })`，能正确验证前端取消翻译时的后端中断语义，实现干净。
- **更优替代方案**：将该模拟 `LearningTranslationEngine` 下沉复用至自动化单测以验证翻译进度与取消状态机。

### `apps/web/tests/ui-lab/local-speech.config.ts`
- **基础画像**：`18 lines` | 端口 `5326` 本机语音朗读（Web Speech API）隔离验收 Vite 配置（所有 `/api/*` 请求一律 `403` 阻断） | **状态**：`UI_LAB_ONLY`（配合手工脚本 `apps/desktop/tests/local-speech-entry.cjs` 使用）。
- **目录与职责放置审视**：纯静态隔离配置，其实完全可由统一静态组件画廊服务器通过查询参数承载，无需独占端口 `5326` 与独立 `output/local-speech-vite-cache` 目录。
- **逐行缺陷、漂移风险与工程纪律审计**：无逻辑缺陷，仅增加配置文件碎片度。
- **更优替代方案**：合并入统一无后端 UI 画廊配置。

### `apps/web/tests/ui-lab/local-speech.html`
- **基础画像**：`1 line` | `local-speech.tsx` 的单行 HTML 入口 | **状态**：`UI_LAB_ONLY`（由 `apps/desktop/tests/local-speech-entry.cjs` 引用）。
- **目录与职责放置审视**：手工桌面语音冒烟入口壳。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：合并入统一组件画廊。

### `apps/web/tests/ui-lab/local-speech.tsx`
- **基础画像**：`69 lines` | 包装观察宿主真实 `window.speechSynthesis` 事件并在 `<AgentCompanion>` / `<AgentWorkspace>` 间切换测试中英双语本机朗读与卸载停止的验收页 | **状态**：`UI_LAB_ONLY`（不在 `tsconfig` 检查范围内）。
- **目录与职责放置审视**：针对 OS 原生 TTS 引擎（HappyDOM 无法真实发声）的真机验收页，存在合理性明确。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/local-speech.tsx:18-29`：在保留原生 `nativeSpeak`/`nativeCancel` 的同时向 `window.__localSpeechQA.speech` 记录事件流，设计得当；但 `21` 行重赋 `window.speechSynthesis.speak = ...` 在部分严格只读 WebIDL 实现的浏览器内核中可能抛只读属性异常（宜用 `try/catch` 或 `Object.defineProperty` 兜底）。
- **更优替代方案**：为 `window.speechSynthesis` 方法包装补充 `try/catch` 保护并纳入 `tsconfig.tests.json` 类型检查。

### `apps/web/tests/ui-lab/main.tsx`
- **基础画像**：`92 lines` | Atlas UI Lab 主前端入口（支持 `?size=5000|15000`、`?scenario=...`、`?companion=1`、`?shell=1`、`?controls=hidden`，挂载 `<AtlasWorkspace>`、暴露 `window.__atlasUiLab` 性能采样句柄并在 `pagehide` 时释放服务端内存会话） | **状态**：`UI_LAB_ONLY`（由 `ui-lab/index.html` 加载）。
- **目录与职责放置审视**：主实验室核心前端引导器，但未被 `apps/web/tsconfig.json` 覆盖。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/main.tsx:7,70`：**残留已废弃旧版顶栏壳层仿真**！当 `?shell=1` 时，`70` 行手工拼装旧式 `<header className="studio-header">...<AgentTopBarStatus .../></header>`——而生产代码 `src/App.tsx:1529-1540` 中这段 `<header className="studio-header">` 早已成为 100% 不可达死分支（真实产品早已全面切入 `<DesktopShell>` 窗口体系）！用 `?shell=1` 验收出来的顶栏布局与当前真实桌面端完全脱节。
  - `ui-lab/main.tsx:11-17`：手动导入 6 个旧全局 CSS，同样缺失 `design-system/tokens.css`、`primitives.css` 与 `desktop.css`。
- **更优替代方案**：将 `?shell=1` 升级为包裹真实的 `<DesktopShell page="atlas">`（对齐生产壳层），并纳入 `tsconfig.tests.json` 类型检查。

### `apps/web/tests/ui-lab/map-alignment.html`
- **基础画像**：`10 lines` | 上海市行政边界坐标对齐（生产 WGS84 vs 原始 DataV GCJ-02 偏移对照）HTML 入口 | **状态**：`UNUSED`（全仓无任何脚本、测试或 `ui-lab/README.md` 引用，仅残留于 `docs/reports/job-atlas-map-controls-alignment-2026-10-28.md`）。
- **目录与职责放置审视**：一次性地理坐标转换排障遗留页。
- **逐行缺陷、漂移风险与工程纪律审计**：内联 CSP 完整，无安全隐患，但长期无人维护。
- **更优替代方案**：坐标纠偏精度应通过纯数学单元测试断言边界顶点 WGS84 坐标值，手工对照页归档至统一地图调试 Story 或清理删除。

### `apps/web/tests/ui-lab/map-alignment.tsx`
- **基础画像**：`125 lines` | 加载 `MapLibrePrototype` 与 `shanghai-official-boundary.geojson?url` 对比 WGS84 纠偏前后首顶点坐标与地图叠合效果的独立实验室页 | **状态**：`UNUSED`（仅由未引用的 `map-alignment.html` 加载，不在 `tsconfig` 检查范围内）。
- **目录与职责放置审视**：注意第 `3` 行导入的是 `../../src/components/atlas/prototypes/MapLibrePrototype`（原型组件），脱离主应用类型检查。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/map-alignment.tsx:41-46`：由于 `8-15` 行全局工作区按钮样式最后加载污染了 MapLibre 原生缩放控件尺寸，不得不在内联样式中手写 `.map-alignment-scene .maplibregl-ctrl-group>button` 局部兼容重置——这恰好暴露了全局无 `@layer` 按钮选择器对第三方地图控件的样式污染问题。
- **更优替代方案**：将首顶点 WGS84 坐标数值比对沉淀为纯 Node 单测，删除或转入可选开发者地图调试工具。

### `apps/web/tests/ui-lab/metrics.ts`
- **基础画像**：`81 lines` | Atlas UI Lab 浏览器端性能采样器 `createLabMetrics`（采集前台窗口有效性、`requestAnimationFrame` 帧间隔分位数、Event Timing 16ms+ 交互耗时代理、`longtask` 与 DOM/Canvas 节点计数） | **状态**：`UI_LAB_ONLY`（由 `ui-lab/main.tsx:10,41` 导入）。
- **目录与职责放置审视**：实验室内部度量工具模块，设计诚实严谨（在返回 JSON 中明确标注实验室 Event Timing 非真实用户字段 INP、隐藏标签页数据作废）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/metrics.ts:27-29,37-39`：`createLabMetrics()` 在模块初始化调用时（`ui-lab/main.tsx:41`）即刻注册 `event` 与 `longtask` 两个 `buffered: true` 的 `PerformanceObserver` 常驻运行，即使操作员从未点击“开始性能记录”按钮；虽回调在 `!active` 时早退，但在高频事件流下仍产生无谓 Observer 分发开销。
- **更优替代方案**：将 `observer.observe(...)` 推迟至 `start()` 调用时开启（不使用跨历史会话的 `buffered: true`），并在 `stop()` 时 `disconnect()`。

### `apps/web/tests/ui-lab/production.config.ts`
- **基础画像**：`52 lines` | 端口 `5190` Atlas UI Lab 生产模式打包与预览配置（复用 `ui-lab/vite.config.ts` 的合成 API 插件挂载到 `configurePreviewServer`，输出至 `output/atlas-ui-lab-production/` 并写出含 `@better-me/opportunities` 产物 SHA-256 的 `__ui-lab-build.json`） | **状态**：`UI_LAB_ONLY`（在 `ui-lab/README.md:139-141` 文档化，手工运行）。
- **目录与职责放置审视**：服务于开发态 vs 生产包渲染性能 A/B 对照，结构清晰。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/production.config.ts:16`：将 `PreviewServer` 强转为 `ViteDevServer`（`server as unknown as ViteDevServer`）调用 `configureServer` 钩子；虽注释说明当前仅用 `httpServer` 与 `middlewares`，但若 Vite 主版本升级调整钩子上下文 `this` 或中间件签名易产生类型掩盖下的运行时异常。
  - `ui-lab/production.config.ts:29,33`：硬依赖 `packages/opportunities/dist/index.js` 已预先构建在磁盘上，否则 `readFileSync` 直接抛 `ENOENT`。
- **更优替代方案**：在 `ui-lab/vite.config.ts` 中显式导出独立的纯 HTTP `(req, res, next)` 中间件函数同时挂入 `configureServer` 与 `configurePreviewServer`，消除 `as unknown as ViteDevServer` 强转。

### `apps/web/tests/ui-lab/project-task-live.config.ts`
- **基础画像**：`39 lines` | 端口 `5299` 项目理解任务（`project_understanding`）真实 `AgentTaskKernel` 隔离 Vite 配置 | **状态**：`UNUSED`（全仓无任何 `package.json` 脚本、`apps/desktop` 冒烟脚本或 `README` 引用）。
- **目录与职责放置审视**：第 5 份复制粘贴的 `createAgentServer` + 代理中间件压缩配置，跨包导入 `../../../agent-host/*`（`10-11` 行）。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/project-task-live.config.ts:18,23`：同样在 `mkdtemp` 创建 `betterme-project-task-browser-` 临时目录后**未在服务器关闭时调用 `rm()` 删除**，泄漏临时目录。
- **更优替代方案**：合并入共享 Agent Tasks Lab 配置并修复临时目录泄漏，或清理删除（协议与 UI 已由 `project-understanding-http.test.ts` 与 `project-understanding-panel.test.tsx` 自动化覆盖）。

### `apps/web/tests/ui-lab/project-task-live.html`
- **基础画像**：`1 line` | `project-task-live.tsx` 的单行 HTML 入口 | **状态**：`UNUSED`（仅被未引用的 `project-task-live.config.ts` 引用）。
- **目录与职责放置审视**：孤立一次性验收页入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：合并入统一 Agent 任务实验室或清理。

### `apps/web/tests/ui-lab/project-task-live.tsx`
- **基础画像**：`25 lines` | 自动注册临时账号并挂载 `<ProjectUnderstandingPanel>` 对接真实 `AgentTaskKernel` 的隔离验收页 | **状态**：`UNUSED`（无外部脚本或文档引用，且不在 `tsconfig` 检查范围内）。
- **目录与职责放置审视**：与 `experience-refine-live.tsx` 等高度重复。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立业务逻辑，单行超长压缩代码。
- **更优替代方案**：合并入统一 Agent 任务实验室路由并纳入类型检查。

### `apps/web/tests/ui-lab/project-understanding.config.ts`
- **基础画像**：`15 lines` | 早期遗留的端口 `5196` 旧版 `/api/v1/agent/understanding` 独立路由代理配置 | **状态**：`UNUSED`（仅出现在 2026-11-01 历史报告中，对应旧直连路由早已被统一 `tasks` 内核取代，参见 `understanding-client.test.ts:6-13`）。
- **目录与职责放置审视**：**过时架构遗留物**。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/project-understanding.config.ts:11,13`：1) 默认端口 `5196` 与 `source-refresh-recovery.config.ts`、`ui-audit.config.ts` 冲突；2) 仅代理旧 `/api/v1/agent/understanding` 至不存在的 `5206` 端口，而生产执行早已禁用了旧客户端直连推理（`legacy_project_execution_disabled`）。
- **更优替代方案**：直接删除该旧协议遗留配置文件。

### `apps/web/tests/ui-lab/project-understanding.html`
- **基础画像**：`5 lines` | 旧版 `project-understanding.tsx` 的 HTML 挂载入口（内联注入写死的假 token `isolated_understanding_fixture_token_not_a_real_secret`） | **状态**：`UNUSED`（无任何脚本或测试引用）。
- **目录与职责放置审视**：与已废弃的 `project-understanding.config.ts` 配套。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/project-understanding.html:4`：内联 `<script>` 注入 `mode: "docker"` 假 token，而当前 Docker 网关已全面迁移至 `sessionAuth: true` 模式。
- **更优替代方案**：随 `project-understanding.config.ts` 一并清理（注意先检查 Batch 10A 中的 `ui-lab/chatgpt-plan.html` 是否仍复用 `project-understanding.tsx`）。

### `apps/web/tests/ui-lab/project-understanding.tsx`
- **基础画像**：`57 lines` | 双栏挂载 `<FactEditor>` + `<ResumeWritingCopilot>` + `<ResumePreview>` 的简历伴写与项目理解联调画布（同时支持确定性假 `generate`、`?live=true` Ollama 推理与 `?chatgpt=...` 模式） | **状态**：`UI_LAB_ONLY`（仍被 Batch 10A 的 `ui-lab/chatgpt-plan.html` 引用，脱离 `tsconfig` 类型检查）。
- **目录与职责放置审视**：承担了编辑器+伴写+预览联动沙盒职责，但文件名仍叫 `project-understanding.tsx` 易与新版 `project-task-live.tsx` 混淆。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/project-understanding.tsx:30`：硬编码模型名 `"gemma4:31b-cloud"` 与 `"gemma4:e2b-it-qat"`。
  - `ui-lab/project-understanding.tsx:13-19`：手写导入 7 个全局/组件 CSS，未受 `tsconfig` 类型检查保护。
- **更优替代方案**：重命名为语义清晰的 `writing-copilot-sandbox.tsx` 并纳入 `tsconfig.tests.json` 编译门禁。

### `apps/web/tests/ui-lab/social-login.html`
- **基础画像**：`3 lines` | 第三方社交登录（Casdoor / OIDC）合成验收页 HTML 入口 | **状态**：`UI_LAB_ONLY`（由根级手工预览服务器 `apps/web/tests/social-login-preview.ts` 引用，不在 CI 运行）。
- **目录与职责放置审视**：手工预览入口；与其配套的 `apps/web/tests/social-login-preview.ts` 散落在 `apps/web/tests/` 根目录而非同在 `tests/ui-lab/` 下，造成首尾分离。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：将 `apps/web/tests/social-login-preview.ts` 一并移入 `apps/web/tests/ui-lab/` 同目录管理。

### `apps/web/tests/ui-lab/social-login.tsx`
- **基础画像**：`45 lines` | 挂载 `<IdentityGate>` + `<IdentityMenu>` 并读写 `/api/v1/agent/records/continuity?key=social-fixture` 验证登录态连续性的合成工作区页 | **状态**：`UI_LAB_ONLY`（由 `social-login.html` 加载，不在 `tsconfig` 检查范围内）。
- **目录与职责放置审视**：手工身份与连续性记录沙盒。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/social-login.tsx:16,22`：**硬编码默认静态鉴权头 `Authorization: "Bearer better-me-agent-token"`**！与 `PerfMonitorOverlay.tsx:367-369` 同源的遗留静态默认密钥坏味道，既违背当前 `sessionAuth` 同源会话鉴权架构，也在代码库中扩散了固定默认 Bearer Token 模式。
  - `ui-lab/social-login.tsx:6-9`：漏导入 `src/theme.css` 与 `src/components/identity.css`（仅靠组件内部导入），导致明暗主题切换时部分顶层 `--ui-*` 变量缺失。
- **更优替代方案**：移除硬编码 `"Bearer better-me-agent-token"`，统一通过 `runtime-connection` 或同源 Cookie 会话鉴权，并补齐 `theme.css` 导入。

### `apps/web/tests/ui-lab/source-refresh-recovery.config.ts`
- **基础画像**：`44 lines` | 端口 `5196` 岗位来源同步后首次导出返回 `503`、重试恢复至 `revision: 2` 的内存故障注入 Vite 配置 | **状态**：`UNUSED`（全仓代码、脚本、测试、文档中**零外部引用**！）。
- **目录与职责放置审视**：孤立一次性排障三件套之一。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/source-refresh-recovery.config.ts:12,42`：1) `port: 5196` 与 `project-understanding.config.ts`、`ui-audit.config.ts` 三重撞车；2) 模块顶层可变布尔 `let synced = false, refreshReads = 0` 一旦触发一次便永久停留在 `synced = true`，刷新浏览器页面无法重现初始故障，必须人工重启进程。
- **更优替代方案**：将该“同步成功后首次快照导出 503 自动重试/恢复”场景沉淀为 `AtlasWorkspace` 或同步客户端的自动化单元测试，删除 `source-refresh-recovery.{config.ts,html,tsx}` 三件套。

### `apps/web/tests/ui-lab/source-refresh-recovery.html`
- **基础画像**：`2 lines` | `source-refresh-recovery.tsx` 的 HTML 挂载入口 | **状态**：`UNUSED`（零引用）。
- **目录与职责放置审视**：孤立一次性 HTML 壳。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：随 `source-refresh-recovery.*` 三件套一并清理删除。

### `apps/web/tests/ui-lab/source-refresh-recovery.tsx`
- **基础画像**：`19 lines` | 校验 `origin === "http://127.0.0.1:5196"` 并挂载 `<AtlasWorkspace>` 的一次性来源刷新恢复验证页 | **状态**：`UNUSED`（零外部引用且不在 `tsconfig` 检查范围内）。
- **目录与职责放置审视**：孤立一次性前端入口。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/source-refresh-recovery.tsx:11`：硬锁 `5196` 端口，且无任何自动化测试驱动。
- **更优替代方案**：转化为自动化单测后随三件套删除。

### `apps/web/tests/ui-lab/tiles3d-fixture.ts`
- **基础画像**：`22 lines` | 纯内存程序化生成 glTF 2.0 二进制包围盒（`.glb` 字节流 + ECEF 变换矩阵 + 3D Tiles 1.1 `tileset.json`）的无版权/无外网 Cesium 解码器测试夹具 `syntheticTiles3d` | **状态**：`UI_LAB_ONLY`（由 `ui-lab/vite.config.ts:7,19` 导入服务于 `/__atlas-ui-lab/3d-fixture/*`）。
- **目录与职责放置审视**：极小巧（22 行）、零二进制大文件入库、零外部 Google/Cesium Ion 密钥依赖的原创新颖夹具，放在 `ui-lab/`（或上移至 `tests/fixtures/cesium/`）非常合适。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/tiles3d-fixture.ts:2-22`：手工构造 glTF Magic Header `0x46546c67`、4 字节对齐填充与 WGS84 椭球法向 ECEF 矩阵数学无误；仅代码行较紧凑，且可复用于自动化 Cesium 3D Tiles 加载单测。
- **更优替代方案**：迁入 `apps/web/tests/fixtures/tiles3d-fixture.ts` 以便正式单元测试与 `ui-lab` 共享验证 Cesium 3D Tiles 管线。

### `apps/web/tests/ui-lab/ui-audit.config.ts`
- **基础画像**：`16 lines` | 构建并预览 `ui-audit.html` 的独立 Vite 配置 | **状态**：`UNUSED`（全仓无任何脚本、测试或文档引用）。
- **目录与职责放置审视**：对应已落入 `tests/ui-audit-regressions.test.tsx` 的历史人工审查临时画布配置。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/ui-audit.config.ts:15`：**网络安全边界违例（绑定全网卡 `0.0.0.0`）**！不同于 `ui-lab` 其余所有配置严格绑定回环地址 `host: "127.0.0.1"`，本文件第 `15` 行写成了 `preview: { host: "0.0.0.0", port: 5196, strictPort: true }`，启动预览时会将测试画布直接暴露给局域网所有设备，同时与另外两个 `5196` 配置端口冲突！
- **更优替代方案**：`F01..F23` 用例已固化在自动化单测中，建议直接删除 `ui-audit.{config.ts,html,tsx}` 三件套（若保留必须立即将 `host` 收紧为 `"127.0.0.1"`）。

### `apps/web/tests/ui-lab/ui-audit.html`
- **基础画像**：`1 line` | `ui-audit.tsx` 的单行 HTML 入口 | **状态**：`UNUSED`（仅被未引用的 `ui-audit.config.ts` 指向）。
- **目录与职责放置审视**：孤立一次性验收页入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无 CSP 限制且无自动化引用。
- **更优替代方案**：随 `ui-audit.*` 三件套一并清理删除。

### `apps/web/tests/ui-lab/ui-audit.tsx`
- **基础画像**：`49 lines` | 分标签页（`cards`/`island`/`import`/`resources`/`navigation`/`growth`）手工检视 `OpportunityCard3D`、`DynamicIsland`、`ResumeImportModal`、`ResourceLibrary`、`AgentTaskNavigation` 与 `GrowthJourneyWorkspace` 的临时拼盘页 | **状态**：`UNUSED`（无外部引用，**且已发生真实 TypeScript Props 类型漂移损坏！**）。
- **目录与职责放置审视**：又一处因排除在 `tsconfig.json` 之外而静默失配的孤立页面。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/ui-audit.tsx:34,45`：**真实组件 Props 类型漂移**——`task` 状态被声明为 `AgentTaskView | "growth" | "studio"`，在 `45` 行直接原样传给 `<AgentTaskNavigation active={task} onSelect={setTask} onOpenArea={setTask} ... />`（混淆了 `AgentTaskView` 与外部区域类型，且回调签名互不兼容，相比 `ui-audit-regressions.test.tsx:175` 的正确签名已漂移）。
  - `ui-lab/ui-audit.tsx:41`：点击卡片触发阻塞式原生弹窗 `window.alert("合成详情入口，不修改记录")`。
- **更优替代方案**：所有 6 个面板均已在 `ui-audit-regressions.test.tsx` 中有对应自动化断言，直接删除 `ui-audit.{config.ts,html,tsx}`。

### `apps/web/tests/ui-lab/ui-lab.css`
- **基础画像**：`11 lines` | Atlas UI Lab 顶部工具栏与全屏网格容器辅助样式（`.atlas-ui-lab`、`.atlas-ui-lab-toolbar`） | **状态**：`UI_LAB_ONLY`（被 `ui-lab/main.tsx:17` 与 `ui-lab/collection-consistency.tsx:11` 导入）。
- **目录与职责放置审视**：`ui-lab` 局部壳层样式，放在当前目录合理，选择器全部带 `.atlas-ui-lab*` 前缀不污染业务组件。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/ui-lab.css:8`：`.atlas-ui-lab-actions button` 仅有 `padding: 7px 10px`（高度约 `30px`），低于 `ui-lab/README.md:163` 提及的移动端 `44px` 触控目标标准（虽仅限工具栏按钮）。
- **更优替代方案**：保持 `.atlas-ui-lab*` 局部命名空间隔离即可。

### `apps/web/tests/ui-lab/verify-production.mjs`
- **基础画像**：`29 lines` | `output/atlas-ui-lab-production/` 生产包静态校验脚本（校验 `__ui-lab-build.json`、`opportunities` 运行时 SHA-256 未变、HTML 不含 `/@vite/client` 或 `@react-refresh`，以及所有 JS 产物不含 `jsxDEV` / `development.js` 标记） | **状态**：`UI_LAB_ONLY`（仅在 `ui-lab/README.md:140` 中说明手工执行，未接入 CI）。
- **目录与职责放置审视**：逻辑精炼实用的生产构建纯度校验器，放在 `ui-lab/` 仅服务于实验室略显可惜。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/verify-production.mjs:8,12`：若操作员未先运行 `vite build --config tests/ui-lab/production.config.ts`，直接执行会抛原始未格式化 `ENOENT` 堆栈。
- **更优替代方案**：将该脚本中的“禁止产物残留 `jsxDEV` / `@vite/client` / `react.development.js`”断言提炼进主应用的生产构建 CI 门禁（`.github/workflows/ci-pages.yml` / `publish-pages.yml`），让正式发布包也享受同等级别的构建纯度守卫。

### `apps/web/tests/ui-lab/vite.config.ts`
- **基础画像**：`121 lines` | 端口 `5186` Atlas UI Lab 核心 Vite 配置与内存合成后端中间件（`atlas-synthetic-ui-lab-only` 插件：提供多标签页独立 Bearer 会话、3D Tiles 二进制夹具、真实 `createAtlasBrowse` 查询/穿透/详情引擎、流式增量控制、CSP 隔离头及所有写/AI/采集接口的闭锁 `403` 拦截） | **状态**：`UI_LAB_ONLY`（被 `ui-lab/production.config.ts:5`、Batch 10A 的 `ui-lab/career-coach-live.config.ts` 及 `ui-lab/README.md:8` 引用）。
- **目录与职责放置审视**：整个 `ui-lab` 体系中最核心、最有工程价值的隔离仿真服务器配置；但 `9-11` 行直接跨服务相对导入 `../../../job-service/src/{browse,browse-contract,dataset-sync-contract}` 源码，且未被任何 `tsconfig` 类型检查覆盖。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/vite.config.ts:45,73`：`sessions` `Map` 仅在客户端正常触发非 bfcache `pagehide` 发送 `/__atlas-ui-lab/close`（或整个 Vite 进程关闭）时删除会话；若自动化浏览器崩溃、强制 `SIGKILL` 页面进程或反复打开 `15,000` 岗标签页强杀而不触发 `pagehide`，每个孤儿会话（含 `15,000` 岗图谱 + 最多 `60` 批流式历史及 `2s` `setInterval`）会一直驻留在开发服务器内存中直至达到最大批次。
  - `ui-lab/vite.config.ts:58`：`browse` 视图里的 `readSnapshot: async () => structuredClone(state.data)` 在每次首次构建浏览实例时深拷贝整份 `15,000` 岗对象图；但当 `advanceLab(state)`（`77-78` 行）原地修改 `state.data` 后，`browseViews` WeakMap（`56-62` 行）复用旧 `browse` 实例时是否感知增量取决于 `createAtlasBrowse` 内部缓存策略。
- **更优替代方案**：为 `sessions` 增加最大并发会话上限（如 LRU 16 个）或 `30` 分钟无请求自动回收 `clearInterval` 兜底；将该文件纳入 `tsconfig.node.json`（或 `tsconfig.tests.json`）类型检查，并通过 `@better-me/job-service` 包导出替代 `../../../job-service/src/*` 深层相对路径导入。

### `apps/web/tests/ui-lab/workspace-recovery.html`
- **基础画像**：`1 line` | `workspace-recovery.tsx` 的单行 HTML 挂载入口 | **状态**：`UI_LAB_ONLY`（由手工 Electron 冒烟脚本 `apps/desktop/tests/workspace-recovery-smoke.cjs` 引用，未纳入 `pnpm test:desktop`）。
- **目录与职责放置审视**：手工桌面交互恢复冒烟入口。
- **逐行缺陷、漂移风险与工程纪律审计**：无独立逻辑。
- **更优替代方案**：随桌面冒烟套件统一纳管。

### `apps/web/tests/ui-lab/workspace-recovery.tsx`
- **基础画像**：`41 lines` | 拦截 `window.fetch` 计数至 `sessionStorage` 并在 `<AgentWorkspace>` 与合成简历页之间切换验证不重发模型请求的隔离验收页 | **状态**：`UI_LAB_ONLY`（由 `workspace-recovery.html` 加载，脱离 `tsconfig` 检查）。
- **目录与职责放置审视**：手工恢复验收沙盒。
- **逐行缺陷、漂移风险与工程纪律审计**：
  - `ui-lab/workspace-recovery.tsx:16-27`：**协议漂移风险**——该沙盒仍在拦截旧版 `/start` 与 `/chat` 端点结构（返回 `{ threadId: "synthetic-matching-thread", ... }` 与 `{ reply: ... }`），而当前生产 `<AgentWorkspace>` 已全面切入 `/api/v1/agent/tasks` 统一任务内核协议！由于该页面与 `workspace-recovery-smoke.cjs` 均不在 CI 中自动运行，后端协议升级后该沙盒的拦截分支已与主干任务流脱节！
- **更优替代方案**：立即将 `tests/ui-lab/**` 与 `apps/desktop/tests/*-smoke.cjs` 纳入类型检查与周期性冒烟门禁（或直接删除已被 `tests/workspace-recovery.test.tsx` 与 `tests/agent-workspace.test.tsx` 覆盖的旧协议手工页），根治“手工实验室随架构演进而静默腐烂”的系统性通病。

---

## 全分片收官核验摘要 (`shards["audit-web-shell"]`)

- **覆盖率硬核验**：`_manifest.json` 分配路径 **`667 / 667` 100% 精确入账**（`missing == 0`、`duplicates == 0`、`extra == 0`），累计审计源码/样式/测试/配置共 **`191,606` 行**，覆盖 `Batch 1` 至 `Batch 10` 全部十个阶段模块总结与逐文件台账。
- **巨型文件强制拆分覆盖**：全分片所有 `>= 600` 行文件（共 **`79` 个**，其中 `>= 800` 行文件 **`54` 个**，含 `desktop.css` `7,397` 行、`primitives.css` `2,998` 行、`IPhoneMirrorWindow.tsx` `2,907` 行、`dynamic-island.css` `2,808` 行、`DesktopShell.tsx` `2,329` 行、`DesktopWidgetLayer.tsx` `2,311` 行、`App.tsx` `1,962` 行、`perf-monitor.ts` `1,135` 行等）均已给出带精确 1-based 行段边界的模块拆分与解耦落点方案（`missing_split == 0`）。
- **零越界与只读工作区基线核验**：全部 `file:line` 引用均经脚本与源码复核为有效 1-based 行号（`oob_citations == 0`、`line_mismatches == 0`），且仓库既有受管/未提交工作区文件保持 100% 只读零改动。
