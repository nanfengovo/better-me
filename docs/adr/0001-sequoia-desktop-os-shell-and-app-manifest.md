# ADR 0001: Sequoia Desktop OS Shell, App Manifest, CSS Layer Cascade & Canonical Workspace Key

- **Status**: Accepted (2026-12-07)
- **Scope**: `apps/web/src/App.tsx`, `apps/web/src/app-shell/`, `apps/web/src/components/desktop/`, `apps/web/src/index.css`, `apps/web/src/themes/workspace-theme.css`
- **Audit Traceability**: Addresses Era-IV gap items `G-13`, `G-16`, `G-24`, `G-25`

## Context

Prior iterations accumulated a 2,400+ line `App.tsx` god-component, duplicated app definitions across Dock / MenuBar / Launchpad / Command Palette, unlayered Tailwind v4 + component CSS specificity collisions in dark mode, dual-mounted `GrowthJourneyWorkspace` subtrees, and divergent workspace keys (`documentId` vs `"default"`) between `BetterMeAgentProvider` and `CareerStudioWorkspace`.

## Decision

### 1. Declarative App Manifest (`desktop-app-registry.ts`)
- Centralize all desktop application metadata in `DESKTOP_APP_MANIFESTS` (`apps/web/src/components/desktop/desktop-app-registry.ts:51`): `id`, `kind` (`"page" | "mirror" | "settings"`), `page`, `iconSrc`, bilingual `dockLabel` / `windowTitle` / `appMenuLabel` / `goMenuLabel` / `launchpadLabel` / `paletteLabel`, `shortcut` (`⌘1`–`⌘0`), `keywords`, and explicit ordering (`dockOrder`, `appMenuOrder`, `goMenuOrder`).
- Dock, Window Manager, App Menu, Go Menu, Windowed Launchpad, and Command Palette derive exclusively from this single manifest table rather than maintaining parallel switches.

### 2. Bounded Window Z-Stack & iPhone Mirror Overlay
- Window stacking is normalized within `[WINDOW_Z_MIN, WINDOW_Z_MAX]` = `[30, 65]` (`apps/web/src/components/desktop/DesktopWindow-zstack.ts:5-56`) via `useSyncExternalStore` (`DesktopWindow.tsx:129`).
- System chrome remains strictly above all regular app windows (`ControlCenter` `70`, `WindowedLaunchpad` `72`, `MenuBar` `80`, `Toast` `85`, `MenuBar Dropdowns` `95`).
- The native-bridged iPhone Mirror floating window sits at `z-index: 66` (`apps/web/src/components/desktop/iphone-mirror.css:63`), floating immediately above regular windows (`<= 65`) while still yielding to system overlays (`>= 70`).

### 3. Deterministic CSS `@layer` Cascade & Dark-Mode Bridge
- `apps/web/src/index.css:1` declares `@layer reset, tokens, primitives, shell, plugin, overrides;` before `@import "tailwindcss";`, enclosing base resets inside `@layer reset { ... }` (`index.css:24-54`) so unlayered utility/component overrides remain predictable and zero-specificity-war.
- `apps/web/src/themes/workspace-theme.css:78-224` uses `:is(:not([data-workspace-theme="atelier"]), [data-theme="dark"])` so the default `"atelier"` theme inherits dark semantic tokens under `html[data-theme="dark"]` without altering light mode.
- Large stylesheets (`primitives.css`, `dynamic-island.css`, `atlas-spatial-craft.css`) are split into `< 550L` domain sub-sheets imported through thin barrel entrypoints (`10L–38L`).

### 4. Thin `App.tsx` Shell (`409L`), Shared `GrowthJourneyWorkspace`, and Canonical `workspaceKey`
- `apps/web/src/App.tsx` (`409L`) acts solely as composition root, delegating orchestration to `apps/web/src/app-shell/`:
  - `useAppCareerOrchestration.ts` (`513L`): idle-coalesced document state, fingerprint, inventory, telemetry, and career task bridge.
  - `useAppNavigationAndShortcuts.ts` (`506L`): page/tab navigation, preview-follow debouncing, and command palette actions.
  - `AppWorkspaceStage.tsx` (`364L`): lazy workspace stage and single shared `KeepAliveSlot` (`.cs-growth-slot` at `:281`) serving both `page === "growth"` and `page === "agent" && agentMode === "growth"`.
  - `AppStatusFooter.tsx` (`227L`): recovery screen, status footer, account controls slot, and deferred overlays.
- Canonical `workspaceKey = doc.documentId ?? "default"` (`App.tsx:288,309,313`, `AppWorkspaceStage.tsx:323`) binds `BetterMeAgentProvider`, `DeferredCareerTaskSurface`, and `CareerStudioWorkspace` to one authoritative identity.

## Consequences

- **Positive**: Adding a new OS app or view requires editing one manifest entry; window z-order never obscures MenuBar/ControlCenter; dark mode no longer leaks light Tailwind surfaces; `App.tsx` and all `app-shell` modules stay `< 550L` with zero circular chunks (`pnpm perf:ci` 15/15).
- **Trade-offs**: Third-party or plugin CSS outside `@layer` automatically sits in the highest cascade layer, requiring future plugin stylesheets to declare `@layer plugin { ... }`.
