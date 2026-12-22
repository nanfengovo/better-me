<div align="center">
  <img src="apps/web/public/brand/betterme-icon.png" alt="BetterMe" width="88" />

  <h1>BetterMe · 迈向更好</h1>

  <p>
    <strong>本地优先的个人职业工作台 &amp; 有依据的 AI Agent 协作操作系统</strong><br/>
    把真实经历沉淀为可积累的职业资产，在 3D 地图中探索真实企业，让 AI 在可审计、可追溯的边界内替你推进目标。
  </p>

  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>

  <p>
    <a href="https://nanfengovo.github.io/better-me-site/"><strong>🏠 产品官网</strong></a> ·
    <a href="https://nanfengovo.github.io/better-me-site/app/"><strong>🌐 在线网页预览</strong></a> ·
    <a href="https://github.com/nanfengovo/better-me/releases/latest"><strong>📦 下载 v1.6.0</strong></a> ·
    <a href="#-快速开始"><strong>🚀 快速开始</strong></a> ·
    <a href="docs/media/showcase-v1.6.0/betterme-v1.6.0-walkthrough.webm"><strong>🎬 观看录屏</strong></a> ·
    <a href="CONTEXT.md"><strong>📐 产品边界</strong></a>
  </p>

  <p>
    <a href="https://github.com/nanfengovo/better-me/actions/workflows/ci-pages.yml"><img src="https://github.com/nanfengovo/better-me/actions/workflows/ci-pages.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://github.com/nanfengovo/better-me/releases/latest"><img src="https://img.shields.io/github/v/release/nanfengovo/better-me?color=1b5147" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/模板库-131%20套版式%20%7C%2010%20套主题-0f766e" alt="131 套模板" />
    <img src="https://img.shields.io/badge/Local--First-SQLite%20%2B%20IndexedDB-0f766e" alt="本地优先" />
    <img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-334155" alt="全平台桌面" />
    <img src="https://img.shields.io/badge/3D%20Atlas-MapLibre%20%2B%20Cesium%20%2B%20Blender-0284c7" alt="3D 岗位地图" />
    <img src="https://img.shields.io/badge/License-Apache--2.0-475569" alt="Apache-2.0" />
  </p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/showcase-v1.6.0/02-resume-studio-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/media/showcase-v1.6.0/01-resume-studio-light.png" />
    <img src="docs/media/showcase-v1.6.0/01-resume-studio-light.png" alt="BetterMe v1.6.0 简历工作室 — 唯一事实源、实时 A4 预览、灵动岛与 BetterMe Agent 伴侣" width="100%" />
  </picture>
</p>

<p align="center">
  <img src="docs/media/showcase-v1.6.0/showcase-overview.gif" alt="BetterMe v1.6.0 实机总览：今日中枢、记忆星云 v2.0、3D Agent 圆桌、MCP 本地连接与 3D 岗位地图" width="900" />
</p>

---

## 为什么做 BetterMe？

大多数「AI 写简历」工具只是一次性对话改写器：模型随手编造量化数字、换套模板内容散落、投完就忘，也看不到真实企业到底分布在哪里。

**BetterMe 把「职业资产管理」与「受控 Agent 执行」彻底分层：**

| 维度 | 常见 AI 简历工具 | **BetterMe v1.6.0** |
| :--- | :--- | :--- |
| **数据主权** | 云端锁定，迁移困难 | **100% 本地优先** — SQLite + IndexedDB、多租户 `owner_id` 隔离、标准 JSON Resume、版本检查点与本地 **MCP Server** |
| **真实性边界** | 随手编造数字、静默篡改经历 | **统一 `@better-me/core/grounding` + Claimify** — 未核实指标自动从导出与 ATS 视图隔离；改写引入未知数字自动拦截 |
| **排版与 3D 作品集** | 少数固定样式 | **131 套版式**（新增 12 套特色与设计师模板）+ **10 套主题** + **3D 交互式作品集展台**（`2×` 高清快照、单文件交互 HTML）+ PDF/DOCX/MD/RenderCV/JSON Resume |
| **岗位探索与发现** | 静态列表、失效链接 | **3D 岗位地图**（Blender 5.3.1 地标、全局主题同步、三层持久缓存、Bento `AtlasJobDetail`、通勤等时圈与黄金居住圈）+ **13 类官方 ATS 适配器** + **真机镜像与 `phone-use`** |
| **Agent OS 内核** | 单一黑盒对话框 | **3D Agent 圆桌 V3**、**记忆星云 v2.0**（本地四臂 RRF 召回）、**AG-UI 增量流**、**灵动岛 QuotaView**、**20 节点 Autopilot**、**QuickJS 沙箱** 与 **后台任务续跑** |
| **全端交互质感** | 普通后台表单 | **macOS Sequoia 风格桌面 OS**（Electron 45.2.3）+ **10 大工作域移动端 / 平板全量适配** |

---

## ✨ 核心亮点

### 1. 简历工作室：131 套版式（新增 12 套特色/设计师模板）、ATS 解析与 3D 交互展台
- **唯一事实源（`FactBase`）**：一份结构化履历库同步驱动多版本定向简历与中英双语切换；未核实指标在左侧明确标记为黄底待核，并在右侧 **导出产物与 ATS 解析视图** 中自动安全过滤。
- **131 套版式 & 10 套主题**（`自研 18 · RenderCV 9 · JSON Resume 65 · NewFuture 3 · 开源社区 36`），本次 **v1.6.0 新增 12 套高辨识度模板**（带独立打印 / PDF 样式隔离）：
  - **特色系列**：`swiss-grid`（瑞士网格）、`bauhaus-poster`（包豪斯）、`bento-studio`（便当格）、`neo-brutalist`（新粗野派）、`blueprint-spec`（工程蓝图）、`editorial-monograph`（杂志专刊）
  - **设计师系列**：`vermilion-seal`（朱砂印）、`industrial-rams`（工业极简）、`tufte-margin`（学术边注）、`olympic-spectrum`（奥运色谱）、`ivory-executive`（象牙高管）、`instrument-panel`（仪表面板）
- **NEW · 3D 交互式作品集展台（`3D 交互` 视角）**：在预览底栏一键切换至 `ResumeInteractiveStage3D` + `PortfolioShowcaseCard3D`，支持 `180°` 翻转名片、技能键帽筛选、随极性与强调色自适应的展台材质、导出单文件交互 `.html` 作品集（仅嵌入经校验的光栅快照、剥离 SVG/JS 载荷），以及受控出境保护的本机 **`2880×1800` 2× 超高清快照采集**（`/api/portfolio-preview/capture`）。
- **一键英文 ATS（`ats-en`）与英文模拟面试闭环**：切换纯净英文 ATS 预设并内置 checklist 校验；支持英文技术/行为模拟面试与原答逐字诊断，将薄弱题目送入成长工坊靶向复练。

<p align="center">
  <img src="docs/media/showcase-v1.6.0/showcase-resume-3d-templates.gif" alt="131 套模板库（瑞士网格、朱砂印、工程蓝图、便当格）与 3D 交互式作品集展台演示" width="900" />
</p>

| 瑞士网格（`swiss-grid`） | 朱砂印（`vermilion-seal`） |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/03-signature-template-swiss.png" alt="瑞士网格模板" width="440" /> | <img src="docs/media/showcase-v1.6.0/04-signature-template-seal.png" alt="朱砂印设计师模板" width="440" /> |

| 工程蓝图（`blueprint-spec`） | 3D 交互式作品集展台 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/04b-signature-template-blueprint.png" alt="工程蓝图模板" width="440" /> | <img src="docs/media/showcase-v1.6.0/05-resume-interactive-3d.png" alt="3D 交互式作品集展台与 2x 超高清快照" width="440" /> |

### 2. 3D 岗位地图：Blender 地标漫游、全局主题同步、三层缓存与 Bento 详情页
- **多尺度 3D 渲染与 Blender 5.3.1 地标**：融合 **MapLibre GL WebGL2** 与 **Cesium 三维地球**，内置 **9 处上海/深圳地标与 4 类街头设施**（共 `13 份 GLB 模型、39,700 三角面`），支持地球 → 区域 → 城市 → 街道 → 建筑连续镜头、日间/夕照/夜景光照切换；无 WebGL2 或离线时自动回退至可用 **2D SVG / Natural Earth 概览**。
- **全局主题同步与三层持久缓存**：地图、街区、街头与离线概览实时跟随四套工作区配色及浅色/深色模式；落地账号级会话衔接（L1+L2 多账号隔离）、JD 译文缓存（L1+IDB+L2 恢复 `preferredView`）与地图瓦片持久化（`Cache API + /api/map-cache`）。
- **Bento `AtlasJobDetail` 响应式重构**：基于 `@container jd` 容器查询重构宽屏双栏 / 中屏 4 列 facts / 窄屏抽屉布局，统一明暗对比度，呈现原文链接、外企决策信号逐字引用（正编/外包、混合办公天数、英文环境、团队定位）、可逆光学 JD 翻译与隔离原文预览传输。
- **四级实证办公地址反查 & 13 类官方 ATS 适配器**：依次通过 **JD 原文街道 → 高德/OSM → 公开网页 → 同企同城复用** 反查真实办公坐标；`packages/source-adapters` 提供 **13 类适配器**（含 `greenhouse`、`lever`、`ashby`、`workday`、`workable`、`smartrecruiters`、`eightfold-pcs`、`tencent`、`jobposting-jsonld`、`mapped-json` 等），内置 **15 家在华外企官网精选包**、**15/30/45/60 分钟** 地铁等时圈与黄金居住圈。

| 3D 岗位地图 · 深色雷达地球 | 3D 岗位地图 · 浅色主题地球 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/07b-atlas-globe-dark.png" alt="3D 岗位地图深色雷达地球" width="440" /> | <img src="docs/media/showcase-v1.6.0/07-atlas-globe-light.png" alt="3D 岗位地图浅色主题地球" width="440" /> |

### 3. 桌面 OS、灵动岛 QuotaView、记忆星云 v2.0 与 3D Agent 圆桌
- **今日与目标中枢 & 知识中心**：零自动模型消耗的「今日与目标中枢」汇总就绪指数、待核实指标、待续接任务与本机遥测；「知识与取证中心」统一管理授权仓库、云文档与学术论文取证来源。
- **3D Agent Cove V3 圆桌（`3D 工位`）**：采用轻量状态先行 + 按席位渐进加载（`atelier.glb` 与 Claude / Codex / Gemini / Kimi / Qwen 模型角色），支持漫游、串门、开会、共屏及本地模型绑定。
- **记忆星云 v2.0（`记忆星云`）**：可视化五区长期记忆图谱，内置 **纯本地四臂 RRF 检索**（`LEX · ACT · GRAPH · PROFILE`），`0 Token` 离线溯源并自动蒸馏 `≤5 KB` 工作记忆前缀注入上下文。
- **灵动岛 QuotaView & 动态壁纸控制**：实时监测 `Codex`、`Claude Code`、`OpenCode`、`Antigravity`、`DeepSeek`、`Gemini` 等引擎状态、输出速率、CPU/内存/网络与今日用量；后台异步刷新模型官价不阻塞前台；支持动态壁纸播放控制、Windowed Launchpad、Genie 最小化动效与独立 **STAR 提词 HUD** 窗口。
- **标准 AG-UI 流式协议与后台续跑**：流式推送合格临时正文与脱敏只读工具事件，关闭工作区窗口后任务仍在后台运行，重开按游标无缝接续。

<p align="center">
  <img src="docs/media/showcase-v1.6.0/showcase-desktop-agent-os.gif" alt="今日与目标中枢、记忆星云 v2.0 四臂 RRF、3D Agent 圆桌与 MCP 本地连接设置演示" width="900" />
</p>

| 记忆星云 v2.0（四臂 RRF 召回） | 3D Agent Cove V3 圆桌 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/11b-memory-nebula.png" alt="记忆星云 v2.0 交互图谱" width="440" /> | <img src="docs/media/showcase-v1.6.0/11c-agent-cove-3d.png" alt="3D Agent Cove V3 圆桌" width="440" /> |

| 今日与目标中枢 | 灵动岛 QuotaView 遥测面板 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/06-today-hub.png" alt="今日与目标中枢" width="440" /> | <img src="docs/media/showcase-v1.6.0/14d-dynamic-island.png" alt="灵动岛 QuotaView 面板" width="440" /> |

### 4. 20 节点 Autopilot 工坊、本地 MCP Server 与真机镜像（`phone-use`）
- **20 节点 Autopilot Studio & QuickJS 沙箱**：可视化编排检索、JD Guard、原句拆解、证据链对齐、Reviewer、ATS 校验、材料快照、本人交接、STAR 对练、薪酬测算与受审微应用，登录、验证码与最终投递全程人工在环。
- **BetterMe 本地 MCP Server**：通过标准 stdio 协议（`pnpm mcp:start`）将本地 `FactBase`、已核实经历证据、ATS 评分与防编造守卫以默认只读、脱敏 PII 方式接入 **Claude Desktop**、**Cursor** 或 **Antigravity**；在 **系统设置 → MCP 本地连接** 一键复制配置（[docs/guides/mcp-server.md](docs/guides/mcp-server.md)）。
- **真机镜像与 `phone-use` 视觉只读采集**：支持 macOS **iPhone 镜像**（ScreenCaptureKit 穿透与 Swift 辅助进程）及 Android **`adb + scrcpy`**，常驻 **Apple Vision OCR（`.accurate`）+ OpenCV 5.0** 守护进程（约 `708ms/屏` 热态识别），支持 **BOSS直聘 / 51JOB / 猎聘 / LinkedIn / 智联招聘** 严格只读采集与分页审核入库，遇验证码、登录或锁屏立即暂停交由人工接管。
- **移动端与平板全量适配**：覆盖 10 大工作域与桌面外壳（适配 `390×844` 竖屏、横屏滚动与更大 Dock 点击热区）。

| 20 节点 Autopilot 自动化工坊 | 系统设置 → MCP 本地连接 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/13-autopilot-studio.png" alt="20 节点 Autopilot 工坊" width="440" /> | <img src="docs/media/showcase-v1.6.0/14b-settings-mcp.png" alt="MCP 本地连接配置面板" width="440" /> |

<details>
<summary>📸 查看更多高清截图（登录地球展台 / ATS 解析 / 知识中心 / AI 顾问 / 移动端 390×844）</summary>
<br/>

| 登录页 · 3D 轨道地球展台 | ATS 纯文本解析视角 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/00-login-showcase.png" alt="BetterMe 登录页 3D 地球展台" width="440" /> | <img src="docs/media/showcase-v1.6.0/05b-ats-parser.png" alt="ATS 纯文本解析视角" width="440" /> |

| 知识与取证中心 | AI 职业顾问工作台 |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/12-knowledge-hub.png" alt="知识与取证中心" width="440" /> | <img src="docs/media/showcase-v1.6.0/11-ai-advisor.png" alt="AI 职业顾问工作台" width="440" /> |

| 移动端简历工作室（390×844） | 移动端岗位地图（390×844） |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/16-mobile-resume.png" alt="移动端简历工作室" width="240" /> | <img src="docs/media/showcase-v1.6.0/15-mobile-atlas.png" alt="移动端岗位地图" width="240" /> |

</details>

> **🎬 完整实机录屏**：查看或下载 VP9 WebM 录屏 — [`docs/media/showcase-v1.6.0/betterme-v1.6.0-walkthrough.webm`](docs/media/showcase-v1.6.0/betterme-v1.6.0-walkthrough.webm)（隔离合成示例账号，0 控制台错误；文件哈希见 [`manifest.json`](docs/media/showcase-v1.6.0/manifest.json)）。

---

## 📦 在线预览与全平台下载

### 🌐 在线网页预览 & 免登录工具
无需安装或登录，立即在浏览器体验静态预览（不上传数据，无需 API Key）：
- **产品官网**：👉 **[https://nanfengovo.github.io/better-me-site/](https://nanfengovo.github.io/better-me-site/)**
- **Agent OS 工作台**：👉 **[https://nanfengovo.github.io/better-me-site/app/](https://nanfengovo.github.io/better-me-site/app/)**
- **免登录 ATS & JD 纯文本诊断**：👉 **[https://nanfengovo.github.io/better-me-site/app/?view=ats](https://nanfengovo.github.io/better-me-site/app/?view=ats)**
- **`agent-os` 分支预览（CI 通过）**：👉 **[https://nanfengovo.github.io/better-me/agent-os/](https://nanfengovo.github.io/better-me/agent-os/)**（独立存储命名空间）

### 💻 桌面安装包 & Docker 镜像归档（v1.6.0）
所有发布包均由 GitHub Actions 在干净 Runner 上构建、通过冒烟测试并生成 `SHA256SUMS-*` 校验清单（[`ci-pages.yml`](.github/workflows/ci-pages.yml)），发布于 **[GitHub Releases](https://github.com/nanfengovo/better-me/releases/latest)**：

| 平台 | 架构 | 安装包 / 归档 | 校验清单 |
| :--- | :--- | :--- | :--- |
| **macOS** | Apple Silicon (`arm64`) | `BetterMe-1.6.0-macos-arm64.dmg` · `.zip` | `SHA256SUMS-darwin-arm64.txt` |
| **macOS** | Intel (`x64`) | `BetterMe-1.6.0-macos-x64.dmg` · `.zip` | `SHA256SUMS-darwin-x64.txt` |
| **Windows** | `x64` | `BetterMe-1.6.0-windows-x64-setup.exe` | `SHA256SUMS-win32-x64.txt` |
| **Linux** | `x64` (glibc ≥ 2.34) | `BetterMe-1.6.0-linux-x64.AppImage` | `SHA256SUMS-linux-x64.txt` |
| **Docker Runtime** | `linux/amd64` | `BetterMe-1.6.0-docker-runtime-linux-amd64.tar.gz` | `SHA256SUMS-docker-linux-amd64.txt` |
| **Docker Static** | `linux/amd64` | `BetterMe-1.6.0-docker-static-linux-amd64.tar.gz` | `SHA256SUMS-docker-linux-amd64.txt` |

> **说明**：macOS 使用 ad-hoc 签名，Windows 暂未签发商业代码证书，安装前请先核对对应 `SHA256SUMS-*` 并遵循系统人工确认流程。

---

## 🚀 快速开始

### 方式一：源码本地运行（推荐）

环境要求：**Node.js `^24.15.0 || >=26`** 与 **pnpm `11.9.0`**。

```bash
git clone https://github.com/nanfengovo/better-me.git
cd better-me
pnpm install --frozen-lockfile
pnpm dev
```

打开 `http://localhost:5173/`，开发入口自动启动 Web Studio（`5173`）、`agent-host`（`5179`）与 `job-service`（`5178`）。

### 方式二：Docker Compose 一键自托管（完整运行时）

默认 `runtime` 镜像在单个容器内集成 Web 工作台、`agent-host` 与 SQLite `job-service`，采用只读根文件系统、`cap_drop: ALL`、`no-new-privileges`、`pids_limit: 200` 与 `/data` 持久卷：

```bash
git clone https://github.com/nanfengovo/better-me.git
cd better-me
docker compose up -d --build --wait
```

访问 `http://127.0.0.1:8080/`。纯 Apache-2.0 镜像默认排除可选非商业 `@siwc/*` 扩展（`INCLUDE_NONCOMMERCIAL_SIWC=0`）。如需固定 HTTPS 域名或 OIDC 统一登录，可叠加 `compose.hosted.yaml` 与 `compose.oidc.yaml`。

或直接加载 GitHub Releases 提供的 **Linux `amd64`** 已验证镜像归档：

```bash
sha256sum -c SHA256SUMS-docker-linux-amd64.txt
docker load -i BetterMe-1.6.0-docker-runtime-linux-amd64.tar.gz
BETTER_ME_IMAGE=better-me:1.6.0 docker compose up -d --no-build --wait
```

纯静态预览目标：`docker build --target static -t better-me:static .`（静态归档加载后镜像名为 `better-me:1.6.0-static`）。详见 [docs/docker.md](docs/docker.md) 与 [docs/deployment.md](docs/deployment.md)。

---

## 📐 系统架构

TypeScript Monorepo（共 `1,903` 个源码文件、`950` 个测试文件），拆分为 **4 个应用**、**5 个核心包** 与 **3 个扩展**：

```mermaid
flowchart LR
  subgraph Client["桌面端 (Electron 45.2.3) & 网页工作台 (React 19 + Vite)"]
    RS["简历工作室<br/>131 套模板 · 10 套主题<br/>3D 交互作品集展台"]
    AT["3D 岗位地图<br/>MapLibre · Cesium · Blender<br/>Bento 岗位详情"]
    OS["桌面 OS 外壳<br/>灵动岛 · Launchpad<br/>移动端全量适配"]
    AG["3D Agent 圆桌 V3 &<br/>记忆星云 v2 (RRF)<br/>20 节点 Autopilot"]
  end

  subgraph Core["共享核心包"]
    PC["@better-me/core<br/>FactBase · 防编造 · 主题"]
    PS["@better-me/storage<br/>版本检查点与 Diff"]
    PO["@better-me/opportunities<br/>机会流水线与评分"]
    PA["@better-me/source-adapters<br/>13 类官方 ATS 适配器"]
    CT["@better-me/agent-contracts<br/>59 个协议与 A2UI Schema"]
  end

  subgraph LocalServices["本地优先后台服务 (仅 Loopback)"]
    AH["agent-host :5179<br/>LangGraph · QuickJS · MCP<br/>AG-UI · phone-use · IdP/OIDC"]
    JS["job-service :5178<br/>Node SQLite · 浏览压缩<br/>地址反查与后台寻岗"]
  end

  Client --> Core
  Client <--> LocalServices
  LocalServices --> Core
```

### 常用工程命令

```bash
pnpm lint               # ESLint 零警告检查 (--max-warnings 0)
pnpm typecheck          # 全仓库 Turborepo TypeScript 检查 (19 任务)
pnpm perf:guard         # 静态性能反模式守卫 (2,025+ 文件)
pnpm perf:ci            # 包体积、SQLite 查询计划、压缩与遥测预算门禁
pnpm test               # 全量单元测试与简历质量回归
pnpm test:golden        # Golden Flow Chromium E2E 冒烟验收
pnpm test:docker        # 完整 Docker Compose 运行、持久化与崩溃恢复验收
pnpm desktop:build      # 构建并同步本地 Electron 桌面运行包
pnpm desktop:dist       # 打包各平台桌面安装包与 SHA256SUMS
pnpm mcp:start          # 启动本地 stdio MCP Server
```

---

## 🛡️ 隐私与安全边界

- **本地优先**：简历、检查点、岗位索引与学习记录默认保存在本机，无遥测、无强制云同步。
- **拒绝幻觉**：未确认的量化指标在 UI 中明确标注，并从导出简历与 ATS 视角自动安全过滤。
- **SSRF 与受控出境**：外链读取与 `/api/portfolio-preview/capture` 强制经过 `validateControlledEgressUrl` 与公网 DNS 校验，拦截回环、内网、云元数据与非标准端口地址，遇到人机验证自动降级。
- **人在回路**：第三方登录、验证码、锁屏、最终投递及受审沙箱工具均需本人显式确认。
- **容器与存储加固**：容器默认以非特权用户（`node` / `nginx`）+ 只读根文件系统运行，启用 `cap_drop: ALL`、`no-new-privileges`、`pids_limit: 200` 与 SQLite 多租户 `owner_id` 隔离。

---

## 📄 相关文档与版本记录

- [English README](README.md)
- [v1.6.0 发布说明](docs/releases/v1.6.0.md)
- [v1.5.0 发布说明](docs/releases/v1.5.0.md)
- [媒体素材与哈希清单 (`docs/media/README.md`)](docs/media/README.md)
- [产品边界 (`CONTEXT.md`)](CONTEXT.md)
- [Docker 本机运行指南 (`docs/docker.md`)](docs/docker.md) · [部署与持续交付 (`docs/deployment.md`)](docs/deployment.md)
- [MCP Server 使用指南 (`docs/guides/mcp-server.md`)](docs/guides/mcp-server.md)
- [Atlas Blender 地标说明 (`scripts/atlas-blender/README.md`)](scripts/atlas-blender/README.md)
- [路线图 (`docs/ROADMAP.md`)](docs/ROADMAP.md) · [安全策略 (`SECURITY.md`)](SECURITY.md) · [参与贡献 (`CONTRIBUTING.md`)](CONTRIBUTING.md)
