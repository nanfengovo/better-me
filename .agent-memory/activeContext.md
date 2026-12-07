# Active Context

## 当前焦点

**2026-12-07 Era-IV Priorities 1–3（Phase 0 安全合规与深模块化 + Wave 5 外壳/解耦/R-01–R-08 前沿引擎 + 4 份正式 ADR + `BetterMe.app` 原子同步）全面收口验收通过**：

1. **Priority 1 · 开源合规、隐私清洗与安全止血**：
   - 补齐根仓 `LICENSE`（Apache-2.0）、`NOTICE`、`CONTRIBUTING.md`、`SECURITY.md`，抽离 `CredentialEncryption` 至 `@better-me/agent-contracts`，将非商业 `@siwc/*` 隔离至 `extensions/siwc-{local,react}` 并在 `Dockerfile` 默认 `INCLUDE_NONCOMMERCIAL_SIWC=0` 剔除；按需动态加载 `ResumeThemeStyles` 并默认排除 `CC BY-NC-SA 4.0`（`jsonresume-rickosborne`）；在 `evals/resume-quality/gold/{sources,extract}.mjs` 落地加盐 SHA-256 PII 守卫并执行 `scripts/check-memory.mjs`。
   - 加固多租户 `ownerId` 隔离、`HostHardwareLeaseManager` 物理硬件互斥、`PhoneMirrorPermit` 与预编译稳定 `canonicalBin` `iphone-mirror-helper`、`bwrap` 最小只读挂载 + `--unshare-net`、SSRF/DNS-rebinding 固定 IP 抓取与 `visionModel.consent` / `local_only` 隐私墙。
2. **Priority 2 · 壳层重构、CSS 分层与跨端解耦（Wave 5）**：
   - `apps/web/src/App.tsx` 收敛至 `409L`，拆出 `apps/web/src/app-shell/`（`useAppCareerOrchestration.ts` `513L`、`useAppNavigationAndShortcuts.ts` `506L`、`AppWorkspaceStage.tsx` `364L`、`AppStatusFooter.tsx` `227L`、`KeepAliveSlot.tsx` `94L`、`StudioBootShell.tsx` `178L`），统一共享 `GrowthJourneyWorkspace` `KeepAliveSlot` 与规范 `workspaceKey = doc.documentId ?? "default"`；落地 `desktop-app-registry.ts`、有界窗口栈 `[30, 65]` + iPhone 镜像 `66`、`index.css` `@layer reset, tokens, primitives, shell, plugin, overrides;` 与 `workspace-theme.css` 暗黑桥接。
   - 清除 `apps/web/src` 对 `job-service/src` 的逆向私有导入（`0` 处），将共享契约沉淀至 `@better-me/opportunities`；升级全球化 `LocalizedStringSchema`（支持英文优先 `{ en }` 规范化并兼容 `DraftDocumentSchema` `ZodPipe`）与开放 `TaskKindPluginRegistry`（13 个受保护内置任务 + 可扩展领域插件）。
3. **Priority 3 · 前沿引擎 `R-01`–`R-08` 与正式 ADR 体系**：
   - 落地 `R-01` XY-Cut++ 多栏 PDF 切分、`R-02` `SqliteHybridVectorStore`（FTS5 + int8 向量 Weighted RRF `k=60` + `bilingual-tfidf-v3`）、`R-03` 无损指针折叠 `compileMultiTurnTaskContext`（撤权即清）、`R-04` *Claimify* / *FullCite* UTF-16 锚点与跨经历错引检测、`R-05` MCP SHA-256 防篡改钉扎 / BM25 懒检索 / *CaMeL* 污点外发阻断、`R-06` 守隐私 3 层 Pareto 级联路由、`R-07` 租约围栏 `cua-driver` + `phone-use` 反射 FSM、`R-08` `pass^k` 与 Rogan–Gladen 裁判无偏校准。
   - 新建 4 份正式架构决策记录 `docs/adr/0001..0004-*.md`（`38L`/`37L`/`39L`/`32L`，均 `< 150L`）。
4. **验证与 `BetterMe.app` 双端原子同步**：
   - Wave 5 异构验收全门禁通过：`pnpm perf:guard`（0 违规 / 1,506 文件）、`pnpm typecheck`（18/18）、`pnpm lint`（0 告警）、`pnpm test:resume-quality`（98/98）、`pnpm test:desktop`（45/45）、`pnpm test:unit`（6,311 pass / 0 fail / 20 skipped）、`pnpm perf:ci`（15/15 预算全过，0 环形分块）。
   - `pnpm desktop:build && pnpm desktop:dist -- --dir && pnpm desktop:smoke` 通过（`version: "1.5.0"`, `rendererMounted: true`, `recruitmentReady: true`, `code: 0`）；原子同步至 `../BetterMe.app`（`app.asar` SHA-256 `113b1c03cb4c45e6b07105baba0328f51c6878f8611a46b0c8a8259477a78360` 双端一致，`codesign --verify --deep --strict --verbose=2` 通过，仅保留最新备份 `output/.app-backups/era4-closure-20261207/BetterMe.app`）及 `pnpm memory:check` 通过。

- **卡点**：无
- **下一步**：按需推进求职冲刺业务迭代或开源发布准备
- **必读附加**：无
