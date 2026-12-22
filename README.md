<div align="center">
  <img src="apps/web/public/brand/betterme-icon.png" alt="BetterMe" width="88" />

  <h1>BetterMe</h1>

  <p>
    <strong>Local-First Career OS &amp; Evidence-Grounded AI Agent Workspace</strong><br/>
    Turn real experience into structured career assets, explore real employers in 3D, and keep AI execution strictly auditable and local.
  </p>

  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="https://nanfengovo.github.io/better-me-site/"><strong>🏠 Website</strong></a> ·
    <a href="https://nanfengovo.github.io/better-me-site/app/"><strong>🌐 Live Web Preview</strong></a> ·
    <a href="https://github.com/nanfengovo/better-me/releases/latest"><strong>📦 Download v1.6.0</strong></a> ·
    <a href="#-quick-start"><strong>🚀 Quick Start</strong></a> ·
    <a href="docs/media/showcase-v1.6.0/betterme-v1.6.0-walkthrough.webm"><strong>🎬 Watch Walkthrough</strong></a> ·
    <a href="CONTEXT.md"><strong>📐 Product Boundaries</strong></a>
  </p>

  <p>
    <a href="https://github.com/nanfengovo/better-me/actions/workflows/ci-pages.yml"><img src="https://github.com/nanfengovo/better-me/actions/workflows/ci-pages.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://github.com/nanfengovo/better-me/releases/latest"><img src="https://img.shields.io/github/v/release/nanfengovo/better-me?color=1b5147" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/Templates-131%20Layouts%20%7C%2010%20Themes-0f766e" alt="131 Templates" />
    <img src="https://img.shields.io/badge/Local--First-SQLite%20%2B%20IndexedDB-0f766e" alt="Local-First" />
    <img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-334155" alt="Cross-Platform" />
    <img src="https://img.shields.io/badge/3D%20Atlas-MapLibre%20%2B%20Cesium%20%2B%20Blender-0284c7" alt="3D Atlas" />
    <img src="https://img.shields.io/badge/License-Apache--2.0-475569" alt="Apache-2.0" />
  </p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/showcase-v1.6.0/02-resume-studio-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/media/showcase-v1.6.0/01-resume-studio-light.png" />
    <img src="docs/media/showcase-v1.6.0/01-resume-studio-light.png" alt="BetterMe v1.6.0 Resume Studio — FactBase, live A4 preview, Dynamic Island, and Agent companion" width="100%" />
  </picture>
</p>

<p align="center">
  <img src="docs/media/showcase-v1.6.0/showcase-overview.gif" alt="BetterMe v1.6.0 walkthrough — Today Hub, Memory Nebula v2, 3D Agent Cove, MCP Settings, and 3D Job Atlas" width="900" />
</p>

---

## Why BetterMe?

Most "AI resume builders" are single-shot prompt wrappers: models invent metrics out of thin air, switching templates scatters your edits, and job applications vanish into disconnected tabs.

**BetterMe separates Career Assets from Controlled Agent Execution:**

| Dimension | Typical AI Resume Tools | **BetterMe v1.6.0** |
| :--- | :--- | :--- |
| **Data Ownership** | Cloud lock-in, opaque retention | **100% Local-First** — SQLite + IndexedDB, multi-tenant `owner_id` isolation, standard JSON Resume, checkpoints & local **MCP Server** |
| **Factual Integrity** | Hallucinated numbers & silent rewrites | **Unified `@better-me/core/grounding` + Claimify** — unverified metrics are automatically filtered out of exports & ATS views; novel numbers in rewrites are blocked |
| **Templates & 3D Portfolio** | A handful of rigid layouts | **131 layouts** (+12 signature & designer styles) + **10 themes** + **3D Interactive Portfolio Stage** (`2× HD` snapshots, single-file HTML) + PDF/DOCX/MD/RenderCV/JSON Resume |
| **Job Exploration & Discovery** | Flat lists with stale links | **3D Job Atlas** (Blender 5.3.1 landmarks, global theme sync, 3-layer cache, Bento `AtlasJobDetail`, commute isochrones & housing sweet spots) + **13 ATS adapters** + **Real-Device Mirror & `phone-use`** |
| **Agent OS & Runtime** | One black-box chat box | **3D Agent Cove V3 Roundtable**, **Memory Nebula v2.0** (4-arm RRF), **AG-UI streaming**, **Dynamic Island QuotaView**, **20-Node Autopilot Studio**, **QuickJS sandbox**, & **Background recovery** |
| **Cross-Platform Craft** | Generic web forms | **macOS Sequoia-Style Desktop OS** (Electron 45.2.3) + **Mobile/Tablet adaptive layouts** across all 10 workspace domains |

---

## ✨ Key Features

### 1. Resume Studio: 131 Layouts (+12 Signature Styles), ATS Parser & 3D Interactive Portfolio
- **Single Source of Truth (`FactBase`)**: Maintain experiences, verified metrics, causal context, and bilingual fields once; project into multiple role-targeted resume views without duplicating edits. Unverified claims stay visibly flagged and are automatically filtered from exported PDFs and the **ATS Parser** view.
- **131 Resume Layouts & 10 Themes** (`自研 18 · RenderCV 9 · JSON Resume 65 · NewFuture 3 · Community 36`), including **12 new signature & designer styles** with isolated print/PDF stylesheets:
  - *Signature*: `swiss-grid` (Swiss grid), `bauhaus-poster` (Bauhaus), `bento-studio` (Bento grid), `neo-brutalist` (Neo-brutalist), `blueprint-spec` (Blueprint), `editorial-monograph` (Monograph)
  - *Designer*: `vermilion-seal` (Vermilion seal), `industrial-rams` (Industrial minimal), `tufte-margin` (Margin notes), `olympic-spectrum` (Spectrum grid), `ivory-executive` (Ivory executive), `instrument-panel` (Instrument panel)
- **NEW · 3D Interactive Portfolio Stage (`3D Interactive`)**: Toggle directly inside Resume Preview to explore your resume as a parallax 3D stage (`ResumeInteractiveStage3D` + `PortfolioShowcaseCard3D`) with `180°` flippable business card, skill-keycap filtering, theme-adaptive materials (auto / light gallery / obsidian dark / blueprint), single-file interactive `.html` export (raster-only sanitized snapshots), and SSRF-protected local **`2880×1800` 2× Retina** snapshot capture (`/api/portfolio-preview/capture`).
- **One-Click English ATS (`ats-en`) & Bilingual Interview Loop**: Switch directly into a clean English ATS preset with built-in checklist verification, run English technical or behavioral mock interviews grounded in verbatim citations, and send weak answers straight into targeted training drills.

<p align="center">
  <img src="docs/media/showcase-v1.6.0/showcase-resume-3d-templates.gif" alt="Switching between 131 resume templates (Swiss grid, Vermilion seal, Blueprint, Bento) and the 3D Interactive Portfolio Stage" width="900" />
</p>

| Swiss Grid (`swiss-grid`) | Vermilion Seal (`vermilion-seal`) |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/03-signature-template-swiss.png" alt="Swiss grid signature template" width="440" /> | <img src="docs/media/showcase-v1.6.0/04-signature-template-seal.png" alt="Vermilion seal designer template" width="440" /> |

| Engineering Blueprint (`blueprint-spec`) | 3D Interactive Portfolio Stage |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/04b-signature-template-blueprint.png" alt="Blueprint signature template" width="440" /> | <img src="docs/media/showcase-v1.6.0/05-resume-interactive-3d.png" alt="3D Interactive Portfolio Stage with 2x HD snapshots" width="440" /> |

### 2. 3D Job Atlas: Blender Landmarks, Global Themes, 3-Layer Cache & Bento Detail
- **Multi-Scale 3D Rendering & Blender 5.3.1 Landmarks**: Continuous zoom from global orbital Earth to city clusters, streets, and building footprints powered by **MapLibre GL WebGL2** and **Cesium**—featuring **9 procedural Shanghai/Shenzhen landmarks + 4 street-furniture models** (`13 GLB assets, 39,700 triangles`), daylight/evening/night lighting, and graceful **2D SVG / Natural Earth offline fallback** when WebGL2 or network access is unavailable.
- **Global Theme Sync & 3-Layer Persistent Cache**: Automatically tracks all 4 workspace palettes and Light/Dark mode without rebuilding the map canvas. Persistent caching spans account-scoped session continuity (`L1+L2`), reviewed JD translations (`L1+IDB+L2` with `preferredView` restoration), and map tiles (`Browser Cache API + /api/map-cache`).
- **Bento `AtlasJobDetail` Redesign**: Container-query responsive (`@container jd`) 2-column / 4-column facts / drawer layout with unified light & dark contrast, verbatim foreign-employer decision signals (headcount vs. vendor, hybrid days, English environment, team mandate), opt-in reversible JD translation, and isolated original-posting preview.
- **4-Tier Office Reverse Lookup & 13 Official ATS Adapters**: Resolve real office coordinates across **JD text → Amap/OSM → public web → verified same-company reuse**. `@better-me/source-adapters` includes **13 adapter modules**: `greenhouse`, `lever`, `ashby`, `workday`, `workable`, `smartrecruiters`, `eightfold-pcs`, `tencent`, `jobposting-jsonld`, `mapped-json`, and shared policy/field resolvers, plus a curated **15-employer China-MNC pack** and **15/30/45/60-minute** transit isochrones & housing sweet spots.

| 3D Job Atlas · Dark Radar | 3D Job Atlas · Light Theme |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/07b-atlas-globe-dark.png" alt="3D Job Atlas dark radar globe" width="440" /> | <img src="docs/media/showcase-v1.6.0/07-atlas-globe-light.png" alt="3D Job Atlas light globe" width="440" /> |

### 3. Desktop OS, Dynamic Island QuotaView, Memory Nebula v2 & 3D Agent Cove
- **Today & Goals Hub + Knowledge Hub**: Start from a zero-auto-LLM **Today & Goals Hub** (readiness index, pending tasks, due retests, FactBase verification badge) and manage authorized remote evidence sources in the **Knowledge & Evidence Hub**.
- **3D Agent Cove V3 Roundtable (`3D 工位`)**: Progressive-loading 3D roundtable (`atelier.glb` + character models for **Claude, Codex, Gemini, Kimi, Qwen**) with multi-seat discussions, roam/meeting/co-screen modes, and local model binding.
- **Memory Nebula v2.0 (`记忆星云`)**: Explore five long-term memory tiers as a live spreading-activation graph powered by **local 4-arm RRF retrieval** (`LEX · ACT · GRAPH · PROFILE`) that packs compact `≤5 KB` working-memory context prefixes with zero cloud token waste.
- **Dynamic Island QuotaView & Live Wallpaper Controls**: Live telemetry strip tracking active engines (`Codex`, `Claude Code`, `OpenCode`, `Antigravity`, `DeepSeek`, `Gemini`), tok/s, CPU/RAM/network, background off-foreground model pricing refresh, live wallpaper playback controls, Windowed Launchpad, Genie minimize transitions, and **STAR Prompter HUD** window.
- **Standard AG-UI Streaming & Background Recovery**: Streams safe incremental text and redacted read-only tool events, keeps Agent tasks running after closing the workspace window, and reconnects by cursor on reopen.

<p align="center">
  <img src="docs/media/showcase-v1.6.0/showcase-desktop-agent-os.gif" alt="Today Hub, Memory Nebula v2 4-arm RRF graph, 3D Agent Cove roundtable, and MCP Local Connector settings" width="900" />
</p>

| Memory Nebula v2.0 (4-Arm RRF) | 3D Agent Cove V3 Roundtable |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/11b-memory-nebula.png" alt="Memory Nebula v2.0 interactive graph" width="440" /> | <img src="docs/media/showcase-v1.6.0/11c-agent-cove-3d.png" alt="3D Agent Cove V3 roundtable" width="440" /> |

| Today & Goals Hub | Dynamic Island QuotaView |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/06-today-hub.png" alt="Today and Goals Hub" width="440" /> | <img src="docs/media/showcase-v1.6.0/14d-dynamic-island.png" alt="Dynamic Island QuotaView Bento" width="440" /> |

### 4. Autopilot 20-Node Studio, Local MCP Server & Real-Device Mirror (`phone-use`)
- **20-Node Autopilot Studio & QuickJS Sandbox**: Orchestrate sourcing, JD guard, verbatim breakdown, evidence alignment, reviewer checks, ATS verification, material snapshots, human handover, STAR practice, compensation modeling, and sandboxed micro-apps while keeping logins, CAPTCHAs, and submissions strictly human-in-the-loop.
- **BetterMe Local MCP Server**: Expose read-only `FactBase`, verified claims, ATS scoring, and rewrite grounding guard to **Claude Desktop**, **Cursor**, or **Antigravity** over stdio (`pnpm mcp:start`), with PII redacted by default and copy-ready configuration in **Settings → MCP Local Connector** ([docs/guides/mcp-server.md](docs/guides/mcp-server.md)).
- **Real-Device Mirror & `phone-use` Visual Collector**: Supports macOS **iPhone Mirroring** (ScreenCaptureKit pass-through, Swift helper) and Android **`adb + scrcpy`**, backed by a persistent **Apple Vision OCR (`.accurate`) + OpenCV 5.0** daemon (~708ms/screen warm recognition) for strictly read-only collection across **BOSS Zhipin, 51JOB, Liepin, LinkedIn, and Zhaopin** with owner isolation, paginated card queues, and human takeover on CAPTCHAs, sign-ins, or lock screens.
- **Full Mobile & Tablet Adaptation**: Every workspace domain and the desktop OS shell adapt cleanly down to `390×844` mobile viewports with enlarged Dock hit targets and landscape scrolling.

| 20-Node Autopilot Studio | Settings → MCP Local Connector |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/13-autopilot-studio.png" alt="20-Node Autopilot Studio" width="440" /> | <img src="docs/media/showcase-v1.6.0/14b-settings-mcp.png" alt="MCP Local Connector settings" width="440" /> |

<details>
<summary>📸 View More Screenshots (Login Showcase, ATS Parser, Knowledge Hub, AI Advisor, Mobile 390×844)</summary>
<br/>

| Login Showcase (3D Orbital Earth) | ATS Plain-Text Parser View |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/00-login-showcase.png" alt="Login Showcase" width="440" /> | <img src="docs/media/showcase-v1.6.0/05b-ats-parser.png" alt="ATS Plain-Text Parser View" width="440" /> |

| Knowledge & Evidence Hub | AI Career Advisor |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/12-knowledge-hub.png" alt="Knowledge Hub" width="440" /> | <img src="docs/media/showcase-v1.6.0/11-ai-advisor.png" alt="AI Career Advisor" width="440" /> |

| Mobile Resume Studio (390×844) | Mobile 3D Job Atlas (390×844) |
| :---: | :---: |
| <img src="docs/media/showcase-v1.6.0/16-mobile-resume.png" alt="Mobile Resume Studio" width="240" /> | <img src="docs/media/showcase-v1.6.0/15-mobile-atlas.png" alt="Mobile Job Atlas" width="240" /> |

</details>

> **🎬 Full Screen Recording**: Watch or download the VP9 WebM walkthrough — [`docs/media/showcase-v1.6.0/betterme-v1.6.0-walkthrough.webm`](docs/media/showcase-v1.6.0/betterme-v1.6.0-walkthrough.webm) (synthetic demo account, `0` console errors; SHA-256 checksums in [`manifest.json`](docs/media/showcase-v1.6.0/manifest.json)).

---

## 📦 Download & Try Now

### 🌐 Online Preview & Zero-Auth Tools
Try the static preview in your browser (no backend, no upload, no API key required):
- **Official Website**: 👉 **[https://nanfengovo.github.io/better-me-site/](https://nanfengovo.github.io/better-me-site/)**
- **Agent OS Workspace**: 👉 **[https://nanfengovo.github.io/better-me-site/app/](https://nanfengovo.github.io/better-me-site/app/)**
- **Zero-Auth ATS & JD Diagnostics**: 👉 **[https://nanfengovo.github.io/better-me-site/app/?view=ats](https://nanfengovo.github.io/better-me-site/app/?view=ats)**
- **CI-Approved `agent-os` Branch Preview**: 👉 **[https://nanfengovo.github.io/better-me/agent-os/](https://nanfengovo.github.io/better-me/agent-os/)** (isolated storage namespace)

### 💻 Desktop Installers & Docker Archives (v1.6.0)
Every release asset is built, smoke-tested, and checksummed by GitHub Actions on clean runners ([`ci-pages.yml`](.github/workflows/ci-pages.yml)) and published to **[GitHub Releases](https://github.com/nanfengovo/better-me/releases/latest)**:

| Platform | Architecture | Installer / Archive | Checksum Manifest |
| :--- | :--- | :--- | :--- |
| **macOS** | Apple Silicon (`arm64`) | `BetterMe-1.6.0-macos-arm64.dmg` · `.zip` | `SHA256SUMS-darwin-arm64.txt` |
| **macOS** | Intel (`x64`) | `BetterMe-1.6.0-macos-x64.dmg` · `.zip` | `SHA256SUMS-darwin-x64.txt` |
| **Windows** | `x64` | `BetterMe-1.6.0-windows-x64-setup.exe` | `SHA256SUMS-win32-x64.txt` |
| **Linux** | `x64` (glibc ≥ 2.34) | `BetterMe-1.6.0-linux-x64.AppImage` | `SHA256SUMS-linux-x64.txt` |
| **Docker Runtime** | `linux/amd64` | `BetterMe-1.6.0-docker-runtime-linux-amd64.tar.gz` | `SHA256SUMS-docker-linux-amd64.txt` |
| **Docker Static** | `linux/amd64` | `BetterMe-1.6.0-docker-static-linux-amd64.tar.gz` | `SHA256SUMS-docker-linux-amd64.txt` |

> **Note**: macOS builds use ad-hoc signing and Windows builds are currently unsigned. Always verify the published `SHA256SUMS-*.txt` checksums before installation.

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

Open `http://localhost:5173/`. The dev entrypoint starts Web Studio (`5173`), `agent-host` (`5179`), and `job-service` (`5178`).

### Option 2: Docker Compose (Self-Hosted Full Runtime)

The default `runtime` Docker target bundles Web Studio, `agent-host`, and SQLite `job-service` behind one loopback gateway with read-only rootfs, `cap_drop: ALL`, `no-new-privileges`, `pids_limit: 200`, and persistent `/data` volume:

```bash
git clone https://github.com/nanfengovo/better-me.git
cd better-me
docker compose up -d --build --wait
```

Open `http://127.0.0.1:8080/`. Pure Apache-2.0 images exclude optional noncommercial `@siwc/*` extensions by default (`INCLUDE_NONCOMMERCIAL_SIWC=0`). Optional overlays exist in `compose.hosted.yaml` (persistent HTTPS origin) and `compose.oidc.yaml` (external OIDC IdP).

Or load the verified **Linux `amd64`** Docker archive from GitHub Releases:

```bash
sha256sum -c SHA256SUMS-docker-linux-amd64.txt
docker load -i BetterMe-1.6.0-docker-runtime-linux-amd64.tar.gz
BETTER_ME_IMAGE=better-me:1.6.0 docker compose up -d --no-build --wait
```

Static preview target: `docker build --target static -t better-me:static .` (or load `BetterMe-1.6.0-docker-static-linux-amd64.tar.gz` as `better-me:1.6.0-static`). See [docs/docker.md](docs/docker.md) and [docs/deployment.md](docs/deployment.md).

---

## 📐 Repository Architecture

A TypeScript monorepo (`1,903` source files, `950` test files) organized into **4 apps**, **5 shared packages**, and **3 extensions**:

```mermaid
flowchart LR
  subgraph Client["Desktop (Electron 45.2.3) & Web Studio (React 19 + Vite)"]
    RS["Resume Studio<br/>131 Templates · 10 Themes<br/>3D Portfolio Stage"]
    AT["3D Job Atlas<br/>MapLibre · Cesium · Blender<br/>Bento Job Detail"]
    OS["Desktop OS Shell<br/>Dynamic Island · Launchpad<br/>Mobile Adaptive"]
    AG["Agent Cove V3 &<br/>Memory Nebula v2 (RRF)<br/>20-Node Autopilot"]
  end

  subgraph Core["Shared Workspace Packages"]
    PC["@better-me/core<br/>FactBase · Grounding · Themes"]
    PS["@better-me/storage<br/>Checkpoints & Diff"]
    PO["@better-me/opportunities<br/>Pipeline & Scoring"]
    PA["@better-me/source-adapters<br/>13 Official ATS Adapters"]
    CT["@better-me/agent-contracts<br/>59 Protocol & A2UI Schemas"]
  end

  subgraph LocalServices["Local-First Runtime (Loopback Only)"]
    AH["agent-host :5179<br/>LangGraph · QuickJS · MCP<br/>AG-UI · phone-use · IdP/OIDC"]
    JS["job-service :5178<br/>Node SQLite · Browse Cache<br/>Office Lookup & Watch"]
  end

  Client --> Core
  Client <--> LocalServices
  LocalServices --> Core
```

### Verification Commands

```bash
pnpm lint               # ESLint (--max-warnings 0)
pnpm typecheck          # Full Turborepo TypeScript check (19 tasks)
pnpm perf:guard         # Static performance anti-pattern guard (2,025+ files)
pnpm perf:ci            # Bundle, SQLite query-plan, compression & telemetry budgets
pnpm test               # Complete unit & resume-quality suites
pnpm test:golden        # Golden Flow Chromium E2E smoke test
pnpm test:docker        # Full Docker Compose runtime, persistence & crash-recovery test
pnpm desktop:build      # Build & sync native Electron desktop runtime
pnpm desktop:dist       # Package native desktop installers + SHA256SUMS
pnpm mcp:start          # Launch local stdio MCP Server
```

---

## 🛡️ Privacy & Safety Boundaries

- **Local by Default**: Resumes, checkpoints, job indices, and learning logs stay on your machine—zero telemetry, zero forced cloud sync.
- **No Silent Fabrication**: Unverified metrics are visually flagged and automatically stripped from exported resumes and ATS views until explicitly confirmed.
- **SSRF & Controlled Egress**: External fetches and `/api/portfolio-preview/capture` enforce `validateControlledEgressUrl` + public DNS verification, blocking loopback, private IPs, metadata hosts, and non-standard ports, and downgrading immediately on anti-bot challenges.
- **Human-in-the-Loop**: External logins, CAPTCHAs, lock screens, final job submissions, and sandboxed tools always require explicit user confirmation.
- **Hardened Runtime**: Containers run non-root (`node` / `nginx`) with read-only rootfs, `cap_drop: ALL`, `no-new-privileges`, `pids_limit: 200`, and strict owner-scoped SQLite isolation.

---

## 📄 Documentation & Releases

- [简体中文 README](README.zh-CN.md)
- [v1.6.0 Release Notes](docs/releases/v1.6.0.md)
- [v1.5.0 Release Notes](docs/releases/v1.5.0.md)
- [Showcase Media & Checksums (`docs/media/README.md`)](docs/media/README.md)
- [Product Boundaries (`CONTEXT.md`)](CONTEXT.md)
- [Docker Local Runtime (`docs/docker.md`)](docs/docker.md) · [Deployment Guide (`docs/deployment.md`)](docs/deployment.md)
- [MCP Server Guide (`docs/guides/mcp-server.md`)](docs/guides/mcp-server.md)
- [Atlas Blender Landmarks (`scripts/atlas-blender/README.md`)](scripts/atlas-blender/README.md)
- [Roadmap (`docs/ROADMAP.md`)](docs/ROADMAP.md) · [Security Policy (`SECURITY.md`)](SECURITY.md) · [Contributing (`CONTRIBUTING.md`)](CONTRIBUTING.md)
