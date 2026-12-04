<div align="center">
  <img src="apps/web/public/brand/betterme-icon.png" alt="BetterMe" width="88" />

  <h1>BetterMe · 迈向更好</h1>

  <p>
    <strong>本地优先的个人职业工作台 &amp; 有依据的 AI Agent 协作操作系统</strong><br/>
    把真实经历沉淀为可积累的职业资产，在 3D 地图中探索真实企业，让 AI 在可追溯的边界内替你推进目标。
  </p>

  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>

  <p>
    <a href="https://nanfengovo.github.io/better-me-site/"><strong>🏠 官网</strong></a> ·
    <a href="https://nanfengovo.github.io/better-me-site/app/"><strong>🌐 在线网页预览</strong></a> ·
    <a href="https://nanfengovo.github.io/better-me-site/#download"><strong>📦 下载桌面客户端</strong></a> ·
    <a href="#-快速开始"><strong>🚀 快速开始</strong></a> ·
    <a href="CONTEXT.md"><strong>📐 产品边界</strong></a> ·
    <a href="docs/ROADMAP.md"><strong>🗺️ 路线图</strong></a>
  </p>

  <p>
    <a href="https://github.com/nanfengovo/better-me/actions/workflows/ci-pages.yml"><img src="https://github.com/nanfengovo/better-me/actions/workflows/ci-pages.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://github.com/nanfengovo/better-me/releases/latest"><img src="https://img.shields.io/github/v/release/nanfengovo/better-me?color=1b5147" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/Local--First-SQLite%20%2B%20IndexedDB-0f766e" alt="Local-First" />
    <img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-334155" alt="Cross-Platform" />
    <img src="https://img.shields.io/badge/3D%20Atlas-MapLibre%20%2B%20Cesium-0284c7" alt="3D Atlas" />
  </p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/showcase-20261121/02-resume-studio-dark-hd.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/media/showcase-20261121/01-resume-studio-light-hd.png" />
    <img src="docs/media/showcase-20261121/01-resume-studio-light-hd.png" alt="BetterMe 简历工作室 — Calm Craft OS 双栏实时预览" width="100%" />
  </picture>
</p>

---

## 为什么做 BetterMe？

大多数「AI 写简历」工具只是一次性对话改写器：模型随手编造量化数字、换套模板内容散落、投完就忘，也看不到真实企业到底分布在哪里。

**BetterMe 把「职业资产管理」与「受控 Agent 执行」彻底分层：**

| 维度 | 常见 AI 简历工具 | **BetterMe** |
| :--- | :--- | :--- |
| **数据主权** | 云端锁定，迁移困难 | **100% 本地优先** — SQLite + IndexedDB、多租户隔离、标准 JSON Resume、版本检查点与本地 **MCP Server** |
| **真实性边界** | 随手编造数字、静默篡改经历 | **统一 `@better-me/core/grounding` 防编造引擎** — 未核实指标自动隔离；改写引入未知数字自动拦截；远程取证来源库与 Domain Evals |
| **排版与导出** | 少数固定样式 | **119 套版式** + 一键 **英文 ATS（`ats-en`）** → PDF、DOCX、Markdown、RenderCV YAML、**JSON Resume** 与 **双模式交互主页 HTML** |
| **岗位探索与采集** | 静态列表、失效链接 | **3D 岗位地图**（多模态通勤等时圈、黄金居住圈、四级真实办公地址反查、在华外企视角与 15 家精选包）+ **真机镜像与 `phone-use` 只读视觉采集** + **免登录 ATS 诊断** |
| **桌面交互质感** | 普通后台表单 | **macOS Sequoia 风格桌面 OS** — 今日与目标中枢、知识中心、灵动岛定价同步、Windowed Launchpad、`⌘ K` 全局命令面板与可配置快捷键 |

---

## ✨ 核心亮点

### 1. 有依据的简历工作室（Calm Craft OS）与外企全链路闭环
- **唯一事实源（`FactBase`）**：一份结构化履历库同时驱动多版本岗位定制简历与中英双语切换，改一处全局同步。
- **一键英文 ATS（`ats-en`）与英文模拟面试闭环**：支持一键切换英文 ATS 简历模式并内置 checklist 校验；支持英文技术/行为模拟面试与逐字原答诊断，可将薄弱题目直接送入成长工坊进行英文靶向复练。
- **桌面级写作手感 & ATS 视图**：60fps Pointer 丝滑拖拽排序、选中即现的局部写作气泡（含不编造数字的 `[X]` 量化占位支架）、实时 A4 页数统计与虚拟分页提示线、点击纸张段落直达编辑区，以及 **视觉 | ATS 解析** 一键切换。
- **技能-证据图谱 & 119 套模板导出**：CSS-3D 技能键帽映射真实经历证据，支持一键导出 100% 离线单文件 `.html` 交互主页（默认脱敏联系方式），以及 **PDF**、**DOCX**、**Markdown**、**RenderCV YAML** 与标准 **JSON Resume (`jsonresume.org`)** 双向导入导出。

<p align="center">
  <img src="docs/media/showcase-20261116/showcase-resume-copilot.gif" alt="BetterMe 简历编辑、119 套模板库切换与 Writing Copilot 批注联动演示" width="900" />
</p>

### 2. macOS Sequoia 风格桌面 OS、今日中枢与键盘优先体验
- **今日与目标中枢 & 知识中心**：零自动模型消耗的「今日与目标中枢」汇总资产就绪度、待续接任务、到期复测与在跟进岗位；「知识中心」集中管理远程取证来源库与精选参考资料。
- **桌面级系统质感与全栈性能**：Sequoia 动态航拍壁纸、桌面小组件层、Windowed Launchpad、Genie 最小化动效、灵动岛实时模型定价同步与可任意拖拽宽度的 Agent 侧栏；桌面冷启动 `p50` 提速 **6.72×**，首屏急切加载体积降低 **56.4%**。
- **全局命令面板（`⌘/Ctrl + K`）与可视化录键**：无需鼠标即可切换工作台、明暗主题、专注模式或导出产物；在 **系统设置 → 快捷键** 中支持任意键帽实时录制与冲突检测（`⌘/Ctrl + Z` 撤销、`⇧ ⌘ Z / Ctrl + Y` 重做、`⌘/Ctrl + J` 按简历找岗位、`⌥/Alt + 1~4` 工作台切换）。

<p align="center">
  <img src="docs/media/showcase-20261121/03-shortcuts-settings-hd.png" alt="BetterMe 系统设置 — 快捷键可视化配置面板" width="900" />
</p>

### 3. 3D 岗位地图：多模态通勤、黄金居住圈、办公地址反查与外企视角
- **连续多尺度三维渲染**：融合 **MapLibre GL WebGL2**（Worker 后台编译 3D 建筑 + 交互期 LOD 降载）与 **Cesium 三维地球**，修复沿海滩涂与卫星地形，无外网时毫秒级回退本地 Natural Earth 边界。
- **四级实证办公地址反查**：依次通过 **JD 原文街道 → 高德/OSM → 公开网页 → 同企同城复用** 反查真实办公坐标，拦截猎头匿名代称与非办公类 POI，支持可控分批流式反查与高置信人工确认标注。
- **通勤等时圈、黄金居住圈与生活微环境**：提供 **15 / 30 / 45 / 60 分钟** 地铁等时圈、多目标黄金居住圈、房源文案剪藏与扣租可支配净值 / 有效时薪对比，以及周边交通、餐饮、商超、医疗与高架/铁路距离雷达。
- **在华外企视角与官方 ATS 精选包**：支持 **Workday、Eightfold PCS、Workable、SmartRecruiters、Greenhouse** 官方源发现，内置 **15 家在华外企官网精选包**，提供控股方视角筛选与零编造 JD 外企决策信号（正编/外包、混合办公天数、英文环境、团队定位）。

<p align="center">
  <img src="docs/media/showcase-20261116/showcase-atlas-3d-radar.gif" alt="Job Atlas 3D 地图缩放、精准定位与周边全行业企业雷达探测演示" width="900" />
</p>

### 4. 真机镜像与视觉岗位采集（Device Mirror & `phone-use`）
- **双平台真机镜像**：支持 macOS **iPhone 镜像**（ScreenCaptureKit 窗口穿透采集与零焦点输入控制）及 Android **`adb + scrcpy`**。
- **低延迟本机视觉识别**：常驻 **Apple Vision OCR（`.accurate`）+ OpenCV 5.0** 守护进程实现约 708ms/屏热态识别。
- **严格只读采集与人工审核入库**：支持 **BOSS直聘 / 51JOB / 猎聘 / LinkedIn / 智联招聘** 自动发现、验证启动与只读采集；强制拦截投递与沟通写入，遇验证码、登录或锁屏立即暂停交由人工接管，并通过可展开双栏详情检视器一键审核导入本地岗位库。

### 5. 受控职业 Agent、对话寻岗、远程取证与本地 MCP Server
- **解耦 `AgentTaskKernel` 与统一 `@better-me/core/grounding`**：JD 拆解、证据伴写、模拟面试与多角色审阅委员会共用统一任务协议与防编造事实守卫，结合远程取证来源库与 Domain Evals 评测体系保障可核验性。
- **独立意向对话寻岗与 QuickJS 沙箱对比**：在专属对话中澄清岗位意向，并在受限 QuickJS 沙箱中完成临时岗位与 Offer 对比。
- **BetterMe 本地 MCP Server**：通过标准 stdio 协议（`pnpm mcp:start`）将本地 `FactBase`、已核实经历证据、ATS 评分与改写事实守卫安全暴露给 **Claude Desktop**、**Cursor** 或 **Antigravity** 调用（默认脱敏 PII），可在 **系统设置 → MCP 本地连接** 一键复制配置（详见 [docs/guides/mcp-server.md](docs/guides/mcp-server.md)）。
- **按需训练工坊 & 20 节点 Autopilot**：围绕 JD 与面试短板生成针对性练习（支持本机 Ollama 模型），并可视化编排求职任务，登录、验证码与最终提交全程保持人工授权。

<p align="center">
  <img src="docs/media/showcase-20261116/showcase-agent-autopilot.gif" alt="AI 顾问、Career Studio 演练与证据、机会空间及 20 节点 Autopilot 工坊演示" width="900" />
</p>

<details>
<summary>📸 查看更多超高清界面截图（浅色 / 深色 / 各功能工作台）</summary>
<br/>

| 浅色模式 · 简历工作室 | 深色模式 · 玻璃质感 |
| :---: | :---: |
| <img src="docs/media/showcase-20261121/01-resume-studio-light-hd.png" alt="浅色简历工作室" width="440" /> | <img src="docs/media/showcase-20261121/02-resume-studio-dark-hd.png" alt="深色简历工作室" width="440" /> |

| 3D 岗位地图全国全景 | 街道定位 × 周边企业雷达 |
| :---: | :---: |
| <img src="docs/media/showcase-20261116/05-atlas-panorama.png" alt="3D 岗位地图全景" width="440" /> | <img src="docs/media/showcase-20261116/06-atlas-3d-nearby-radar.png" alt="周边企业雷达" width="440" /> |

| AI 顾问 · JD 智能拆解 | Autopilot 20 节点自动化工坊 |
| :---: | :---: |
| <img src="docs/media/showcase-20261116/07-ai-advisor.png" alt="AI 顾问工作台" width="440" /> | <img src="docs/media/showcase-20261116/10-autopilot-studio.png" alt="Autopilot 自动化工坊" width="440" /> |

</details>

---

## 📦 在线预览与全平台桌面安装包

### 🌐 在线网页预览 & 免登录工具
无需安装或登录，立即在浏览器体验 Agent OS 工作台、119 套简历模板与纯本地 ATS 诊断工具（纯静态托管，不上传数据）：
- **产品官网**：👉 **[https://nanfengovo.github.io/better-me-site/](https://nanfengovo.github.io/better-me-site/)**
- **Agent OS 工作台**：👉 **[https://nanfengovo.github.io/better-me-site/app/](https://nanfengovo.github.io/better-me-site/app/)**
- **免登录 ATS & JD 纯文本诊断**：👉 **[https://nanfengovo.github.io/better-me-site/app/?view=ats](https://nanfengovo.github.io/better-me-site/app/?view=ats)**（纯浏览器确定性评分，无需 API Key）
- **产品概览 Landing Page**：👉 **[https://nanfengovo.github.io/better-me-site/app/?view=landing](https://nanfengovo.github.io/better-me-site/app/?view=landing)**
- **Agent OS 分支预览** · [打开最近通过 CI 的 `agent-os` 版本](https://nanfengovo.github.io/better-me/agent-os/)。预览中的 BetterMe 文档使用独立的存储命名空间。

### 💻 桌面客户端下载（macOS / Windows / Linux）
完整内置前端工作台、`agent-host` 与 `job-service`，所有平台均附带 `SHA256SUMS` 校验文件，前往 **[BetterMe 官网下载页](https://nanfengovo.github.io/better-me-site/#download)**（或 **[GitHub Releases](https://github.com/nanfengovo/better-me-site/releases/latest)**）下载：

| 平台 | 架构 | 安装包 / 压缩包 | 校验文件 |
| :--- | :--- | :--- | :--- |
| **macOS** | Apple Silicon (`arm64`) | [`.dmg`](https://nanfengovo.github.io/better-me-site/#download) · [`.zip`](https://github.com/nanfengovo/better-me/releases/latest) | `SHA256SUMS-darwin-arm64.txt` |
| **macOS** | Intel (`x64`) | [`.dmg`](https://nanfengovo.github.io/better-me-site/#download) · [`.zip`](https://github.com/nanfengovo/better-me/releases/latest) | `SHA256SUMS-darwin-x64.txt` |
| **Windows** | `x64` | [`-setup.exe`](https://nanfengovo.github.io/better-me-site/#download) | `SHA256SUMS-win32-x64.txt` |
| **Linux** | `x64` (glibc ≥ 2.34) | [`.AppImage`](https://nanfengovo.github.io/better-me-site/#download) | `SHA256SUMS-linux-x64.txt` |

> **说明**：macOS 使用 ad-hoc 签名，Windows 暂未签发商业代码证书，安装前请核对对应 `SHA256SUMS-*` 并遵循系统人工确认流程。


### BetterMe v1.5.0 更新亮点

- **macOS Sequoia 风格桌面 OS & 今日中枢**：新增零自动模型消耗的「今日与目标中枢」与「知识中心」一级工作台、Sequoia 动态航拍壁纸、桌面小组件层、Windowed Launchpad、Genie 最小化动效、灵动岛实时定价同步与可拖拽调节的 Agent 侧栏。
- **真机镜像与视觉岗位采集（Device Mirror & `phone-use`）**：支持 macOS `iPhone 镜像`（ScreenCaptureKit 穿透与零焦点控制）与 Android `adb + scrcpy`，常驻 Apple Vision OCR（`.accurate`）+ OpenCV 5.0 守护进程实现约 708ms/屏热态识别，覆盖 BOSS直聘 / 51JOB / 猎聘 / LinkedIn / 智联招聘只读采集，遇验证码/登录/锁屏立即人工接管，并支持双栏详情检视与一键审核入库。
- **3D 岗位地图与外企全链路求职**：新增四级实证办公地址反查、15/30/45/60 分钟地铁等时圈、多目标黄金居住圈、房源剪藏与扣租净值/有效时薪对比、生活微环境雷达；上线在华外企控股方视角、15 家在华外企官网精选包、零编造 JD 外企决策信号、一键英文 ATS（`ats-en`）与英文模拟面试/靶向训练闭环。
- **深模块化、安全加固与性能优化**：解耦 `AgentTaskKernel` 领域执行器、统一 `@better-me/core/grounding`、新增独立意向对话寻岗（含 QuickJS 沙箱对比）、远程取证来源库与 Domain Evals；强化内置 IdP / OIDC / SQLite 多租户隔离；桌面冷启动 `p50` 提速 **6.72×**、首屏急切加载资源减少 **56.4%**。[v1.5.0 发布说明](docs/releases/v1.5.0.md)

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

打开 `http://localhost:5173/`，开发入口会自动拉起前端工作台（`5173`）、`agent-host`（`5179`）与 `job-service`（`5178`）。

**v0 私有工作区预览**：在工作区的 `apps/web/.env.local` 中设置 `VITE_ATLAS_PREVIEW_ORIGIN` 为当前预览的完整 HTTPS Origin（不要带路径或末尾斜杠），启动上述开发工作台，只展示 `5173`。从 v0 面板进入「岗位地图」后自动连接该工作区的索引，不需要复制 `service.token` 或开放 `5178`。更换预览域名时需同步更新该值。获准访问同一预览的人共用该索引；不要把它作为公开多用户服务。需个人浏览器登录或验证码的招聘平台仍需在本机操作。

### 方式二：Docker Compose 一键自托管

```bash
git clone https://github.com/nanfengovo/better-me.git
cd better-me
docker compose up -d --build --wait
```

访问 `http://127.0.0.1:8080/`，完整持久化与 OIDC 配置见 [Docker 部署文档](docs/deployment.md)。

GitHub Releases 同时提供 **Linux amd64** 的完整运行镜像和静态预览镜像归档。核对 `SHA256SUMS-docker-linux-amd64.txt` 后，可在同版本源码目录直接加载完整镜像并启动。

```bash
docker load -i BetterMe-1.5.0-docker-runtime-linux-amd64.tar.gz
BETTER_ME_IMAGE=better-me:1.5.0 docker compose up -d --no-build --wait
```

---

## 📐 系统架构

```mermaid
flowchart LR
  subgraph Client["桌面端 (Electron) & 网页工作台 (React 19 + Vite)"]
    DS["design-system<br/>Calm Craft OS 原语库"]
    RS["简历工作室 &<br/>119 套版式模板"]
    AT["3D 岗位地图<br/>MapLibre + Cesium"]
    AG["AI 职业顾问 &<br/>按需训练工坊"]
  end

  subgraph Core["共享核心包"]
    PC["@better-me/core<br/>FactBase 与投影引擎"]
    PS["@better-me/storage<br/>版本检查点与 Diff"]
    PO["@better-me/opportunities<br/>机会流水线与评分"]
    PA["@better-me/source-adapters<br/>Workday / Eightfold / Workable"]
  end

  subgraph LocalServices["本地优先后台服务 (仅 Loopback)"]
    AH["agent-host :5179<br/>AgentTaskKernel + QuickJS 沙箱"]
    JS["job-service :5178<br/>SQLite 索引 + 后台寻岗"]
  end

  Client --> Core
  Client <--> LocalServices
  LocalServices --> Core
```

### 常用工程命令

```bash
pnpm lint               # ESLint 零警告检查
pnpm typecheck          # 全仓库 TypeScript 类型检查
pnpm test               # 全量单元测试与简历质量回归
pnpm desktop:build      # 构建并同步本地 Electron 桌面运行包
```

---

## 🛡️ 隐私与安全边界

- **本地优先**：简历、检查点、岗位索引与学习记录默认保存在本机，无遥测、无强制云同步。
- **拒绝幻觉**：未确认的量化指标会被标记并从导出简历中自动过滤，杜绝 AI 静默捏造数据。
- **人在回路**：第三方登录、验证码、最终投递以及受审沙箱工具均需本人显式确认。
- **回环桥接防护**：本地开发桥接仅监听回环地址，使用一次性过期 Bearer 令牌与严格来源校验。

---

## 📄 相关文档与版本记录

- [English README](README.md)
- [产品边界 (`CONTEXT.md`)](CONTEXT.md)
- [路线图 (`docs/ROADMAP.md`)](docs/ROADMAP.md)
- [Docker 部署文档 (`docs/deployment.md`)](docs/deployment.md)
- [v1.5.0 发布说明](docs/releases/v1.5.0.md)
- [v1.4.2 发布说明](docs/releases/v1.4.2.md)
- [v1.3.0 发布说明](docs/releases/v1.3.0.md)
