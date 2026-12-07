# ADR 0003: Open-Source Apache-2.0 Core, Optional SIWC/Template Isolation & Global-First Contracts

- **Status**: Accepted (2026-12-07)
- **Scope**: Root `LICENSE`/`NOTICE`/`CONTRIBUTING.md`/`SECURITY.md`, `Dockerfile`, `extensions/siwc-*`, `packages/agent-contracts/`, `packages/opportunities/`, `packages/core/`, `apps/web/src/components/resume/`
- **Audit Traceability**: Addresses Era-IV legal/OSS blockers (`G-01`, `G-02`, `G-04`, `G-08`, `G-11`, `G-20`, `G-28`, `G-29`)

## Context

Preparing BetterMe for public open-source release under `Apache-2.0` revealed license-contamination and coupling blockers: `@siwc/*` packages carry OpenAI Noncommercial License v1.0, `jsonresume-rickosborne` carries `CC BY-NC-SA 4.0`, `apps/web/src` directly imported private `apps/job-service/src/*` files, `LocalizedStringSchema` assumed mandatory Chinese fields, `TaskKind` was a closed enum, and legacy eval fixtures risked leaking personal PII or local home paths.

## Decision

### 1. Root Apache-2.0 Governance & Neutral Core Interfaces
- The repository ships root `LICENSE` (`Apache-2.0`), `NOTICE`, `CONTRIBUTING.md`, and `SECURITY.md`, with `"license": "Apache-2.0"` across `package.json` and `apps/desktop/package.json:10`.
- `packages/agent-contracts/src/credential-encryption.ts:8-14` defines the platform-neutral `CredentialEncryption` interface so `@better-me/agent-host` and `@better-me/desktop` never depend directly on `@siwc/local`.

### 2. Optional `extensions/siwc-{local,react}` Isolation & Docker Build Gate
- Noncommercial `@siwc/*` code is isolated under `extensions/siwc-local` and `extensions/siwc-react` and loaded dynamically with graceful Apache-2.0 fallbacks (`apps/agent-host/src/chatgpt/siwc-adapter.ts:120-129`, `apps/web/src/components/composer/siwc-ui-adapter.tsx:113,169,240-241`, `apps/desktop/scripts/build-runtime.mjs:15-38`).
- `Dockerfile:4,40` defaults `ARG INCLUDE_NONCOMMERCIAL_SIWC=0`, removing `extensions/siwc-local` and `extensions/siwc-react` during container builds unless explicitly enabled (`=1`).

### 3. On-Demand `ResumeThemeStyles` & `CC BY-NC-SA 4.0` Opt-In
- `apps/web/src/components/resume/ResumeThemeStyles.tsx:29-139` lazy-loads each third-party template family CSS on demand via Vite `?inline` dynamic imports instead of eagerly bundling all styles.
- `apps/web/src/components/template-catalog.ts:70-88` (`listResumeTemplates`) excludes noncommercial themes (`jsonresume-rickosborne`, `CC BY-NC-SA 4.0`) unless `includeNonCommercialTemplates: true` is passed, and `apps/web/src/services/career-final-export.tsx:24` guarantees isolated stylesheet injection per export.

### 4. Salted SHA-256 PII Guard & Repository Sanitization
- Eval fixtures enforce `saltedPersonalHashFindings` (`evals/resume-quality/gold/sources.mjs:63`, `evals/resume-quality/gold/extract.mjs:15-42`, `evals/resume-quality/gold.test.ts:9,57`) alongside `scripts/check-memory.mjs:14-43` and `apps/agent-host/src/privacy/content-guard.ts:4-43` to block personal emails, phone numbers, and local home path literals from tracked files.

### 5. Zero `job-service/src` Frontend Imports via `@better-me/opportunities`
- Shared browse, baseline, sync, and table contracts live in `packages/opportunities/src/{browse-contract,dataset-baseline-contract,dataset-sync-contract,dataset-tables}.ts` (`packages/opportunities/src/index.ts:37-40`), with `apps/job-service/src/` reduced to thin re-export shims and `apps/web/src` importing solely from `@better-me/opportunities` (`rg "\.\./.*job-service/src" apps/web/src` = `0`).

### 6. Global-First `LocaleSchema` & Open `TaskKindPluginRegistry`
- `packages/core/src/schema/locale.ts:1-64` (`LocalizedStringSchema`) accepts English-only `{ en }` payloads (normalizing `zh === undefined` -> `en`) while rejecting explicitly empty `{ zh: "" }`, preserving `.partial` and `DraftDocumentSchema` (`packages/storage/src/history-fingerprint.ts:90` `ZodPipe` unwrap).
- `packages/agent-contracts/src/social-login.ts:41-53`, `capabilities.ts:25-26`, `learning-translation.ts:18-107`, and `learning-path.ts:95-103,225` remove China-only / hardcoded model defaults.
- `packages/agent-contracts/src/task-plugin-registry.ts` (`313L`) seeds 13 protected built-in task kinds lazily and exposes `registerTaskKindPlugin` / `resolveTaskPluginBudget` for open domain plugins.

## Consequences

- **Positive**: Clean Apache-2.0 source and Docker distribution, strict frontend/backend package boundaries, English-first onboarding, and runtime plugin extensibility without modifying kernel enums.
- **Trade-offs**: Contributors wishing to bundle `@siwc/*` or `CC BY-NC-SA` themes for personal noncommercial builds must explicitly opt in via build/catalog flags.
