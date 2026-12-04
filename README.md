<div align="center">
  <img src="apps/web/public/brand/betterme-icon.png" alt="BetterMe" width="88" />

  <h1>BetterMe</h1>

  <p>
    <strong>Local-First Career OS &amp; Evidence-Grounded AI Agent Workspace</strong><br/>
    Turn real experience into structured career assets, explore real employers in 3D, and stay in full control of your data.
  </p>

  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="https://nanfengovo.github.io/better-me-site/"><strong>🏠 Website</strong></a> ·
    <a href="https://nanfengovo.github.io/better-me-site/app/"><strong>🌐 Live Web Preview</strong></a> ·
    <a href="https://nanfengovo.github.io/better-me-site/#download"><strong>📦 Download Desktop App</strong></a> ·
    <a href="#-quick-start"><strong>🚀 Quick Start</strong></a> ·
    <a href="CONTEXT.md"><strong>📐 Product Boundaries</strong></a> ·
    <a href="docs/ROADMAP.md"><strong>🗺️ Roadmap</strong></a>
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
    <source media="(prefers-color-scheme: light)" srcset="docs/media/showcase-20261121/04-resume-studio-en-hd.png" />
    <img src="docs/media/showcase-20261121/04-resume-studio-en-hd.png" alt="BetterMe Resume Studio — Calm Craft OS with live A4 preview" width="100%" />
  </picture>
</p>

---

## Why BetterMe?

Most "AI resume builders" are single-shot prompt wrappers: models invent metrics out of thin air, switching templates scatters your edits, and job applications disappear into disconnected tabs.

**BetterMe separates Career Assets from Controlled Agent Execution:**

| Capability | Typical AI Resume Tools | **BetterMe** |
| :--- | :--- | :--- |
| **Data Ownership** | Cloud lock-in, opaque retention | **100% Local-First** — SQLite + IndexedDB, multi-tenant isolation, standard JSON Resume, checkpoints & local **MCP Server** |
| **Factual Integrity** | Hallucinated numbers & silent rewrites | **Unified `@better-me/core/grounding`** — unverified metrics stay isolated; novel numbers in AI rewrites are blocked; remote evidence sources & Domain Evals |
| **Templates & Export** | A handful of rigid layouts | **119 layouts** + one-click **English ATS (`ats-en`)** → PDF, DOCX, Markdown, RenderCV YAML, **JSON Resume**, & **Dual-Mode Interactive HTML Portfolio** |
| **Job Exploration & Collection** | Flat lists with stale links | **3D Job Atlas** (commute isochrones, housing sweet spots, 4-tier office reverse lookup, **MNC** perspective & curated 15-source pack) + **Real-Device Mirror & `phone-use`** read-only collector + **Zero-Auth ATS Diagnostics** |
| **Desktop Craft** | Generic web forms | **macOS Sequoia-Style Desktop OS** — Today & Goals Hub, Knowledge Hub, Dynamic Island pricing sync, Windowed Launchpad, `⌘ K` Command Palette & customizable shortcuts |

---

## ✨ Key Features

### 1. Evidence-Grounded Resume Studio (`Calm Craft OS`) & Foreign-Employer (`MNC`) Loop
- **Single Source of Truth (`FactBase`)**: Maintain experiences, verified metrics, causal context, and bilingual fields once; project into multiple role-targeted resume views without duplicating edits.
- **One-Click English ATS (`ats-en`) & Bilingual Interview Loop**: Switch directly into a clean English ATS preset with built-in checklist verification, run English technical or behavioral mock interviews grounded in verbatim citations, and send weak answers straight into targeted training drills.
- **Tactile Desktop Editing & Live ATS View**: 60fps pointer drag-and-drop sorting, inline selection writing bubble (with non-fabricating `[X]` metric scaffolds), real-time A4 page counter & dashed page-break guides, click-to-edit directly from the A4 paper, and a **Visual | ATS Parser** preview switcher.
- **Skill-to-Evidence Atlas & 119 Templates**: Explore skills as tactile CSS-3D keycaps linked to verified claims, export a self-contained single-file `.html` portfolio (PII redacted by default), and export **PDF**, **DOCX**, **Markdown**, **RenderCV YAML**, or bidirectional **JSON Resume (`jsonresume.org`)**.

<p align="center">
  <img src="docs/media/showcase-20261116/showcase-resume-copilot.gif" alt="BetterMe Resume Studio, 119 templates, and evidence-anchored AI copilot" width="900" />
</p>

### 2. macOS Sequoia-Style Desktop OS, Today Hub & Keyboard-First Craft
- **Today & Goals Hub + Knowledge Hub**: Start from a zero-auto-LLM **Today & Goals Hub** (asset readiness, pending tasks, due retests, active opportunities) and organize remote evidence sources & reference materials in the **Knowledge Hub**.
- **Desktop OS Polish**: Sequoia dynamic aerial wallpapers, desktop widgets, Windowed Launchpad, Genie minimize motion, Dynamic Island live model pricing sync, and a freely resizable Agent sidebar—backed by a **6.72× faster** desktop cold-start `p50` and **56.4% smaller** initial eager web bundle.
- **Global Command Palette (`⌘/Ctrl + K`) & Live Keycap Recorder**: Jump across workspaces, toggle themes/focus mode, switch templates, or rebind any shortcut in **Settings → Keyboard Shortcuts** with conflict detection (`⌘/Ctrl + Z` Undo, `⇧ ⌘ Z / Ctrl + Y` Redo, `⌘/Ctrl + J` Find Jobs, `⌥/Alt + 1–4` Workspace switching).

<p align="center">
  <img src="docs/media/showcase-20261121/03-shortcuts-settings-hd.png" alt="BetterMe System Settings — Customizable Keyboard Shortcuts" width="900" />
</p>

### 3. 3D Job Atlas: Commute, Housing, 4-Tier Office Lookup & MNC Intelligence
- **Multi-Scale 3D Rendering**: Seamless zoom from global/national clusters to street-level 3D buildings powered by **MapLibre GL WebGL2** (worker-compiled 3D buildings + interactive LOD throttling) and **Cesium**, with coastal wetland/terrain fixes and offline Natural Earth fallback.
- **4-Tier Evidence-Backed Office Reverse Lookup**: Resolve real office locations across **JD text → Amap/OSM → public web → verified same-company reuse**, filtering anonymous recruiter placeholders and non-office POIs with controllable batch enrichment.
- **Multimodal Commute, Isochrones & Housing Decisions**: Compare **15/30/45/60-minute** transit isochrones, multi-target housing sweet spots, clipped rental listings (post-rent net disposable income & effective hourly wage), and a nearby living-environment radar.
- **Official ATS & China-MNC Discovery**: Explore openings from **Workday, Eightfold PCS, Workable, SmartRecruiters, and Greenhouse**, filter by verified China-MNC controller perspective with a one-click **15-employer China-MNC pack**, and inspect zero-fabrication JD decision signals (direct hire vs. vendor, hybrid days, English environment, team role).

<p align="center">
  <img src="docs/media/showcase-20261116/showcase-atlas-3d-radar.gif" alt="BetterMe 3D Job Atlas and Nearby Company Radar" width="900" />
</p>

### 4. Real-Device Mirror & `phone-use` Visual Job Collector
- **macOS iPhone Mirroring & Android `adb + scrcpy`**: Connect real devices via ScreenCaptureKit pass-through (zero-focus input on macOS) or local Android `adb + scrcpy`.
- **Fast On-Device Visual Recognition**: A persistent **Apple Vision OCR (`.accurate`) + OpenCV 5.0** daemon achieves ~708ms/screen warm recognition.
- **Strictly Read-Only Multi-Platform Collection**: Supports auto-discovery, verified launch, and read-only collection for **BOSS Zhipin, 51JOB, Liepin, LinkedIn, and Zhaopin**—blocking apply/message write actions, immediately handing over to the human on CAPTCHAs, sign-ins, or lock screens, and providing an expandable dual-pane detail inspector with one-click audited import into the local job library.

### 5. Controlled Career Agent, Conversational Search, Remote Evidence & Local MCP Server
- **Decoupled `AgentTaskKernel` & Unified `@better-me/core/grounding`**: JD breakdown, resume alignment, mock interviews, and multi-role review committees run on one auditable task protocol backed by a shared factual grounding guard, remote evidence source registry, and Domain Evals suite.
- **Conversational Job Search & Sandboxed Comparison**: Refine intent in a dedicated job-search conversation and run ad-hoc role/offer comparisons inside a restricted **QuickJS** sandbox.
- **BetterMe Local MCP Server**: Expose your local `FactBase`, verified claims, ATS scorer, and rewrite grounding guard to **Claude Desktop**, **Cursor**, or **Antigravity** over stdio (`pnpm mcp:start`), with PII redacted by default and copy-ready setup inside **Settings → MCP Connector** ([docs/guides/mcp-server.md](docs/guides/mcp-server.md)).
- **On-Demand Practice Workshop & 20-Node Autopilot**: Turn real JD and mock-interview gaps into targeted exercises (works with local Ollama models) and orchestrate reviewable workflows while keeping login, CAPTCHAs, and final submissions strictly under human control.

<p align="center">
  <img src="docs/media/showcase-20261116/showcase-agent-autopilot.gif" alt="AI Career Advisor, Career Studio, 3D Opportunities, and Autopilot Studio" width="900" />
</p>

<details>
<summary>📸 View More High-Resolution Screenshots (Light / Dark / Modules)</summary>
<br/>

| Light Mode (ZH) | Dark Mode |
| :---: | :---: |
| <img src="docs/media/showcase-20261121/01-resume-studio-light-hd.png" alt="Resume Studio Light" width="440" /> | <img src="docs/media/showcase-20261121/02-resume-studio-dark-hd.png" alt="Resume Studio Dark" width="440" /> |

| 3D Atlas Panorama | Nearby Company Radar |
| :---: | :---: |
| <img src="docs/media/showcase-20261116/05-atlas-panorama.png" alt="3D Atlas Panorama" width="440" /> | <img src="docs/media/showcase-20261116/06-atlas-3d-nearby-radar.png" alt="Nearby Company Radar" width="440" /> |

| AI Career Advisor | Autopilot 20-Node DAG Studio |
| :---: | :---: |
| <img src="docs/media/showcase-20261116/07-ai-advisor.png" alt="AI Career Advisor" width="440" /> | <img src="docs/media/showcase-20261116/10-autopilot-studio.png" alt="Autopilot Studio" width="440" /> |

</details>

---

## 📦 Download & Try Now

### 🌐 Online Preview & Zero-Auth Tools
Try the Agent OS UI, 119 resume templates, and zero-login browser tools directly (static build, no local backend):
- **Official Website**: 👉 **[https://nanfengovo.github.io/better-me-site/](https://nanfengovo.github.io/better-me-site/)**
- **Agent OS Workspace**: 👉 **[https://nanfengovo.github.io/better-me-site/app/](https://nanfengovo.github.io/better-me-site/app/)**
- **Zero-Auth ATS & JD Diagnostics**: 👉 **[https://nanfengovo.github.io/better-me-site/app/?view=ats](https://nanfengovo.github.io/better-me-site/app/?view=ats)** (pure browser deterministic scoring, no upload, no API key)
- **Editorial Product Overview**: 👉 **[https://nanfengovo.github.io/better-me-site/app/?view=landing](https://nanfengovo.github.io/better-me-site/app/?view=landing)**
- **Agent OS branch preview** · [Open the latest CI-approved `agent-os` build](https://nanfengovo.github.io/better-me/agent-os/). This preview uses its own BetterMe document storage namespace.

### 💻 Desktop Installers (macOS / Windows / Linux)
Pre-built native Electron installers with bundled local services (`agent-host` + `job-service`) and verified `SHA256SUMS` are published on **[BetterMe Download Page](https://nanfengovo.github.io/better-me-site/#download)** ([GitHub Releases](https://github.com/nanfengovo/better-me-site/releases/latest)):

| Platform | Architecture | Installer / Archive | Checksums |
| :--- | :--- | :--- | :--- |
| **macOS** | Apple Silicon (`arm64`) | [`.dmg`](https://nanfengovo.github.io/better-me-site/#download) · [`.zip`](https://github.com/nanfengovo/better-me/releases/latest) | `SHA256SUMS-darwin-arm64.txt` |
| **macOS** | Intel (`x64`) | [`.dmg`](https://nanfengovo.github.io/better-me-site/#download) · [`.zip`](https://github.com/nanfengovo/better-me/releases/latest) | `SHA256SUMS-darwin-x64.txt` |
| **Windows** | `x64` | [`-setup.exe`](https://nanfengovo.github.io/better-me-site/#download) | `SHA256SUMS-win32-x64.txt` |
| **Linux** | `x64` (glibc ≥ 2.34) | [`.AppImage`](https://nanfengovo.github.io/better-me-site/#download) | `SHA256SUMS-linux-x64.txt` |

> **Note**: macOS builds use ad-hoc signing and Windows builds are currently unsigned. Verify the published SHA-256 checksums before installation.


### What's New in BetterMe v1.5.0

- **macOS Sequoia-Style Desktop OS & Today Hub**: Zero-auto-LLM Today & Goals Hub, Knowledge Hub, Sequoia dynamic aerial wallpapers, desktop widgets, Windowed Launchpad, Genie minimize motion, Dynamic Island live model pricing sync, and a resizable Agent sidebar.
- **Real-Device Mirror & `phone-use` Visual Job Collector**: macOS iPhone Mirroring (ScreenCaptureKit pass-through, zero-focus control) and Android `adb + scrcpy`, backed by a persistent Apple Vision OCR (`.accurate`) + OpenCV 5.0 daemon (~708ms/screen warm recognition) for strictly read-only collection across BOSS Zhipin, 51JOB, Liepin, LinkedIn, and Zhaopin with human takeover on CAPTCHAs/sign-ins/lock screens and a dual-pane detail inspector for audited one-click import.
- **3D Job Atlas Upgrades & Foreign-Employer (`MNC`) Full-Chain**: 4-tier evidence-backed office reverse lookup, 15/30/45/60-minute transit isochrones, multi-target housing sweet spots, rental clipping with post-rent net disposable income/effective hourly wage comparison, living-environment radar, China-MNC controller perspective with a curated 15-employer ATS pack, zero-fabrication JD decision signals, one-click English ATS (`ats-en`) resumes, and English mock interviews linked to targeted training drills.
- **Architecture, Security & Performance**: Decoupled `AgentTaskKernel` executors, unified `@better-me/core/grounding`, conversational job search with QuickJS sandbox comparison, remote evidence sources & Domain Evals, built-in IdP / OIDC / SQLite multi-tenant hardening, **6.72× faster** desktop cold-start `p50`, and **56.4% smaller** initial eager web bundle. [v1.5.0 release notes](docs/releases/v1.5.0.md)

---

## 🚀 Quick Start

### Option 1: Run from Source (Recommended for Developers)

Requirements: **Node.js `^24.15.0 || >=26`** and **pnpm `11.9.0`**.

```bash
git clone https://github.com/nanfengovo/better-me.git
cd better-me
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://localhost:5173/`. The dev entrypoint automatically launches the Web Studio (`5173`), `agent-host` (`5179`), and `job-service` (`5178`).

### Option 2: Docker Compose (Self-Hosted)

```bash
git clone https://github.com/nanfengovo/better-me.git
cd better-me
docker compose up -d --build --wait
```

Open `http://127.0.0.1:8080/`. See [docs/deployment.md](docs/deployment.md) for persistent volume and OIDC options.

GitHub Releases also provides versioned **Linux amd64** Docker image archives for the full runtime and the static preview. Verify `SHA256SUMS-docker-linux-amd64.txt`, then load the runtime archive in a checkout of the same release.

```bash
docker load -i BetterMe-1.5.0-docker-runtime-linux-amd64.tar.gz
BETTER_ME_IMAGE=better-me:1.5.0 docker compose up -d --no-build --wait
```

---

## 📐 Architecture

```mermaid
flowchart LR
  subgraph Client["Desktop (Electron) & Web Studio (React 19 + Vite)"]
    DS["design-system<br/>Calm Craft OS Primitives"]
    RS["Resume Studio &<br/>119 Templates"]
    AT["3D Job Atlas<br/>MapLibre + Cesium"]
    AG["Career Agent &<br/>Practice Workshop"]
  end

  subgraph Core["Shared Workspace Packages"]
    PC["@better-me/core<br/>FactBase & Projection"]
    PS["@better-me/storage<br/>Checkpoints & Diff"]
    PO["@better-me/opportunities<br/>Pipeline & Scoring"]
    PA["@better-me/source-adapters<br/>Workday / Eightfold / Workable"]
  end

  subgraph LocalServices["Local-First Runtime (Loopback Only)"]
    AH["agent-host :5179<br/>AgentTaskKernel + QuickJS Sandbox"]
    JS["job-service :5178<br/>SQLite Index + Background Watch"]
  end

  Client --> Core
  Client <--> LocalServices
  LocalServices --> Core
```

### Verification Commands

```bash
pnpm lint               # ESLint (--max-warnings 0)
pnpm typecheck          # Full Turborepo TypeScript check
pnpm test               # Complete unit & resume-quality suites
pnpm desktop:build      # Build & sync native Electron desktop runtime
```

---

## 🛡️ Privacy & Safety Boundaries

- **Local by Default**: Resumes, checkpoints, job indices, and learning logs stay on your machine—zero telemetry, zero forced cloud sync.
- **No Silent Fabrication**: Unverified metrics are visually flagged and filtered out of exported resumes until explicitly confirmed.
- **Human-in-the-Loop**: External logins, CAPTCHAs, final submissions, and sandboxed tools always require explicit user confirmation.
- **Isolated Local Bridge**: Development bridge routes bind to loopback with one-time expiring bearer grants and custom origin checks.

---

## 📄 Documentation & Releases

- [简体中文 README](README.zh-CN.md)
- [Product Boundaries (`CONTEXT.md`)](CONTEXT.md)
- [Roadmap (`docs/ROADMAP.md`)](docs/ROADMAP.md)
- [Docker Deployment (`docs/deployment.md`)](docs/deployment.md)
- [v1.5.0 release notes](docs/releases/v1.5.0.md)
- [v1.4.2 release notes](docs/releases/v1.4.2.md)
- [v1.3.0 release notes](docs/releases/v1.3.0.md)
