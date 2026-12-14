# AGENTS.md — 迈向更好

## 每次会话开始（必须）

1. 阅读 `.agent-memory/activeContext.md`
2. 阅读 `.agent-memory/progress.md`
3. 若 `activeContext` 中 **「必读附加」** 列出文件 → **一并阅读**（用户说「聊到哪了 / 继续 / resume」时同样适用，无需用户点名）
4. 若涉及产品边界或历史取舍 → 再读 `decisionLog.md` / `projectbrief.md`
5. 若涉及改简历、面试、生成 Fact → 读 `careerObjectives.md` + `factBase.md` + `resumeGuidelines.md`（`careerStrategy.md` 仅为索引）

地图与拆分规则：`.agent-memory/README.md`。

## 每次收工或切换会话前（必须）

1. 更新 `activeContext.md`：**当前焦点**（一句人话停点）、**卡点**、**下一步**、**必读附加**（下一会话无感续聊用；无关则写「无」）
2. 更新 `progress.md`（勾选完成项、补充待办）
3. 若有新的架构/产品/记忆结构取舍，追加 `decisionLog.md`（含「不选的方案」）
4. 个人求职事实变更 → 改对应 SSOT（`careerObjectives` / `factBase` / `resumeGuidelines`），**禁止**往 `careerStrategy.md` 或 `activeContext` 堆长正文

Agent **无法检测**你何时关闭聊天窗口。及时保存靠：

- 里程碑结束就写（功能落地、决策拍板）
- 你说「保存 / 收工 / 换窗」立刻写
- 本轮有实质进展时，回复结束前默认短更新 memory

## 产品约束（摘要）

- V1：写好简历（Fact 防编造、模板库、导出、中英、JD 匹配、API Key + 本地模型）
- V1 不做：打卡学习、自动投递、插件
- 模板：自研为主；禁止爬取商业简历站模板

## 代码约定（随实现补充）

- **开放任务优先使用 Agent Loop、ReAct 与 Harness**。每轮从用户目标、授权上下文和最新反馈推导验收条件。Agent 按能力说明自行选择直接回答、追问、技能或工具，观察结果后调整行动。Harness 核对实际交付与证据，管理权限、预算、重试、恢复与停止。
- 新场景优先复用能力描述和通用验收机制。示例中的措辞、数量、语言、题目和技能组合只作输入。仅当业务步骤和验收标准确实固定时采用专用 workflow。改动后用变更要求、跨场景和未完成反例验证。

- **双端同步演进规则（强制核心铁律）**：
  - **以后每一个改动 Web 端改了，桌面端（Electron / `@better-me/desktop` / `BetterMe.app`）也必须同步修改、构建与验证**。
  - 严禁出现 Web 端更新了功能、样式、壁纸或系统配置，而桌面端遗留未改或落后失效的情况。
  - 每次前端（`apps/web`）发生改动后，必须执行 `pnpm desktop:build` 并同步刷新 `BetterMe.app`，确保桌面客户端无论是 UI、3D 动效、壁纸、主题还是本地服务逻辑都与 Web 端 100% 保持最新。
- 用户数据与 API Key 不进 Git
- 模板带 `LICENSE` / `NOTICE`（若移植开源主题）
- UI 与排版：Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.
- 开源借鉴：遇到不熟悉的功能别直接从零开发，先检索GitHub上维护活跃、许可证明确的同类开源项目，对比后优先借鉴成熟方案，避免用来源不明、兼容性差的代码，能有效减少项目返工~

## Project

BetterMe（迈向更好）is a local-first Personal Career & Growth OS monorepo built with TypeScript, React + Vite + MapLibre/Cesium (`apps/web`, `:5173`), Node + SQLite (`apps/job-service`, `:5178`; `apps/agent-host`, `:5179`), shared domain packages (`packages/{core,storage,opportunities,source-adapters,agent-contracts,siwc-*}`), and Electron (`apps/desktop` packaged to `../BetterMe.app`). Grounded resume authoring, ATS job discovery, office-location verification, and agent workflows keep private career SSOT files strictly untracked on disk.

## Commands (agents may run read/verify commands without asking)

- install: `pnpm install`
- dev: `pnpm dev`
- typecheck: `pnpm typecheck`
- lint: `pnpm lint`
- test: `pnpm test:unit` / `pnpm test:desktop`
- perf: `pnpm perf:guard` / `pnpm perf:ci`
- desktop: `pnpm desktop:build && pnpm desktop:dist -- --dir && pnpm desktop:smoke`
- memory: `pnpm memory:check`

## Ownership (/swarm & subagent tracks)

- `packages/*` → shared domain/contracts track; downstream consumers coordinate interface changes via `@coordinator`
- `apps/agent-host/` → agent kernel, identity, pricing, phone-use & CUA backend track
- `apps/job-service/` → SQLite job index, browse compression & harvest service track
- `apps/web/src/components/atlas/` → Atlas map, commute/housing & spatial UI track
- `apps/web/src/components/autopilot/` → Autopilot Studio & sandbox micro-app UI track
- `apps/web/src/components/desktop/` & `apps/desktop/` → macOS Sequoia shell & Electron runtime track
- Shared entrypoints (`package.json`, `apps/web/vite.config.ts`, `apps/web/src/App.tsx`) → nobody edits in parallel without `@coordinator` assignment
- Security & anti-fabrication boundaries (`packages/core/src/grounding*`, `apps/agent-host/src/identity/`, `apps/web/server/controlled-egress.ts`) → require `@verifier` sign-off

## Done means

- `pnpm typecheck`, `pnpm lint`, `pnpm perf:guard`, and affected tests pass
- Any `apps/web` change is built, smoke-tested, and synced to `../BetterMe.app` per `双端同步演进规则`
- Every claim in a worker report cites a repo-relative path + 1-based line number
- Post `@verifier [done]` with a summary under 15 lines

## Never

- `git push`, deploy, or touch `.env*` unless explicitly requested by the user
- Stage or commit private SSOT/data files (`.agent-memory/{careerObjectives,factBase,resumeGuidelines,careerStrategy,targetCompanies,englishInterviewSprint}.md`, `*.sqlite*`, `BetterMe.app/`)
- Rewrite files outside your owned paths
- Invent numbers: if you did not measure it, write `not measured`

## Gemini API CLI (`gemini-api`)

```text
You have access to gemini-api through the shell.
Use it to call Gemini models, generate or edit media, analyze files, or launch managed agents.
1. Inspect --help to choose a command, and pipe --schema through jq when building a --body JSON payload.
2. Preview API calls with --dry-run (or --dry-run --output-format json).
3. For discrete JSON output or --jq filtering on streaming commands (generate, agent run, agent status --stream), pass --stream=false --output-format json (--background on agent run returns a single interaction without streaming unless --stream is passed).
4. Capture returned file paths (from media commands) and interaction IDs (from agent/model runs) to continue multi-step tasks. Keep multimodal tool outputs (video, audio, PDF) inside tool results rather than pasting them back as plain user text.
```
