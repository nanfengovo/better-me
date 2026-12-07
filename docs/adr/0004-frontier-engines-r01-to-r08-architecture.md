# ADR 0004: Frontier Engines R-01 to R-08 Architecture

- **Status**: Accepted (2026-12-07)
- **Scope**: `apps/web/src/lib/pdf-text.ts`, `packages/core/src/ai/claim-decomposition.ts`, `apps/agent-host/src/{kernel,verification,career-mcp,routing,cua-driver,phone-use,evals}/`
- **Audit Traceability**: Addresses Era-IV Phase 3 frontier roadmap `R-01`–`R-08` (`docs/architecture-audit-2026-12/03-FRONTIER-RESEARCH-RESERVE.md`)

## Context

BetterMe's local-first agent stack faced eight structural ceilings: multi-column PDF jumbling (`R-01`), unbounded BM25 overpowering `[0,1]` cosine similarity (`R-02`), multi-turn raw excerpt bloat (`R-03`), regex-only numeric grounding missing scope/cross-experience inflation (`R-04`), unpinned MCP tool schemas and untagged external web text (`R-05`), unoptimized model routing (`R-06`), un-fenced CUA/monolithic phone navigation (`R-07`), and single-run/uncalibrated LLM judge metrics (`R-08`).

## Decision

| Engine | Mechanism & Invariants | Primary Modules |
|---|---|---|
| **R-01** Layout Ingestion | XY-Cut++ multi-column PDF splitting with spanning header/footer masking + DOCX table expansion & scanned-PDF detection | `apps/web/src/lib/pdf-text.ts:138`, `apps/agent-host/src/sources/pdf-extractor.ts` |
| **R-02** Hybrid RRF Search | Owner-scoped SQLite FTS5 + int8-quantized cosine (`SqliteHybridVectorStore`) fused via Weighted RRF `k=60` (`0.65` lexical / `0.35` semantic) + deterministic EN↔ZH bridging (`bilingual-tfidf-v3`) | `apps/agent-host/src/kernel/hybrid-vector-index.ts:4-143`, `evidence-retrieval.ts:256,340`, `evidence-bilingual.ts` |
| **R-03** Lossless Context | `compileMultiTurnTaskContext` folds historical evidence excerpts into deterministic `[evidence-ref: ... sha256:...]` pointers (`0%` LLM lossy summarization) and purges revoked grants cleanly | `apps/agent-host/src/kernel/task-context-compiler.ts:80-119` |
| **R-04** Grounding & Claims | *Claimify* CN/EN atomic claim splitting + *FullCite* UTF-16 span anchors + `detectCrossExperienceMisattribution` alongside `<1ms` Tier-0 multiset numeric guard | `packages/core/src/ai/claim-decomposition.ts:123,250,290`, `apps/agent-host/src/verification/semantic-verifier.ts` |
| **R-05** MCP & CaMeL | SHA-256 MCP manifest pinning (rug-pull detection), `DeferredMcpToolCatalog` BM25 lazy search (`search_available_tools`), and `CaMeLTaintLedger` / `assertUntaintedEgress` taint wall | `apps/agent-host/src/career-mcp/security-guard.ts:47,69,97,201,321`, `local-stdio-server.ts:634` |
| **R-06** Pareto Cascade | Consent-preserving 3-tier Pareto router (`Tier 0 -> Tier 1 -> Tier 2`) escalating on deterministic Zod/grounding hard gates; `local_only` strictly enforces `isVerifiedLoopbackCandidate` | `apps/agent-host/src/routing/pareto-router.ts:55,90,170`, `routing/service.ts:20` |
| **R-07** CUA & Mobile FSM | `cua-driver` fenced by `HostHardwareLeaseManager`, metered via `ModelUsageMeter`, and ambient `GEMINI_API_KEY` disabled by default; declarative `createPhoneNavigator` FSM with `evaluatePostActionReflection` (stuck/modal/CAPTCHA detection) | `apps/agent-host/src/cua-driver/service.ts:6,145-148`, `apps/agent-host/src/phone-use/fsm-runner.ts:62,511` |
| **R-08** Eval Calibration | Exact combinatorial `pass^k = C(c,k)/C(n,k)` reliability + dual-control mid-run grant revocation check + Rogan–Gladen prevalence/95% CI debiasing with `uncalibrated_judge` warnings | `apps/agent-host/src/evals/rogan-gladen.ts:30,53`, `runner.ts:521-535`, `graders/rubric-judge.ts:156-164`, `reporter.ts:184-254` |

### Architectural Invariants
1. **Backward Compatibility**: `bm25-v1` and `hybrid-tfidf-v2` retrieval modes remain replayable for frozen `evals/resume-quality/` matrices; R-04 advisory diagnostics never relax strict Tier-0 rejections.
2. **Fail-Closed Privacy**: R-02 vector stores isolate by `ownerId`; R-05 blocks outbound egress whenever `CaMeLTaintLedger` mixes tainted external content with private scopes; R-06 never falls back to cloud endpoints on `local_only` workloads.
3. **Sub-600L Modularity**: All newly introduced frontier engine modules remain strictly under 550 lines (`hybrid-vector-index.ts` `430L`, `task-context-compiler.ts` `254L`, `claim-decomposition.ts` `370L`, `security-guard.ts` `347L`, `pareto-router.ts` `260L`, `rogan-gladen.ts` `92L`).

## Consequences

- **Positive**: Cross-lingual recall, multi-turn token efficiency, hallucination/misattribution detection, MCP supply-chain safety, hardware lease safety, and statistical eval rigor are unified without adding external DBs or cloud lock-in.
- **Trade-offs**: Deterministic int8 embeddings (`128`-dim) prioritize zero-dependency local determinism over heavyweight dense neural embeddings; true local neural vector weights remain an optional future plug-in behind `SqliteHybridVectorStore`.
