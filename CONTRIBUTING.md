# Contributing to BetterMe

Thank you for contributing to **BetterMe (迈向更好)**!

## License & Scope

- Core BetterMe packages (`apps/*`, `packages/*`) are licensed under the **Apache License 2.0** (`LICENSE`).
- Optional extensions under `extensions/siwc-*` are governed separately by the **OpenAI Sign-in with ChatGPT DevKit Noncommercial License v1.0** (`extensions/siwc-*/LICENSE`). Keep core packages (`@better-me/agent-contracts`, `@better-me/core`, `@better-me/storage`, `@better-me/opportunities`, `@better-me/source-adapters`, and default runtime paths) free of direct `@siwc/*` imports — use the adapter seams (`siwc-adapter.ts` and `siwc-ui-adapter.tsx`) so pure Apache-2.0 builds stay clean.
- Any modified files in `extensions/siwc-*` must retain prominent Section 4(b) change notices.
- Do not commit personal career data, real resumes, API keys, OAuth tokens, local paths (`/Users/...`), or scraped third-party templates.

## Development Setup

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm test:desktop
```

## Pull Request Checklist

1. Keep TypeScript files focused and modular (`< 600` lines per `.ts`/`.tsx` file where practical).
2. Run `pnpm typecheck`, `pnpm lint` (`--max-warnings 0`), and relevant unit tests before submitting.
3. Ensure `pnpm perf:guard` and `pnpm memory:check` pass with zero violations.
4. For resume template or dataset additions, include exact upstream `LICENSE` and `NOTICE` provenance.
