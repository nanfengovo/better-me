import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { jdExtractorPlugin } from "./server/jd-extractor";
import { opportunitySourcesPlugin } from "./server/opportunity-sources";
import { isTrustedLocalRequest, networkProxyPlugin } from "./server/network-proxy";
import { stampOfflineHtmlDevRead } from "./server/offline-html-dev-origin";
import { atlasAssetsPlugin } from "./server/atlas-assets";
import { mapTileCachePlugin } from "./server/map-tile-cache";
import { atlasDevIndexPlugin } from "./server/atlas-dev-index";
import { agentHostDevPlugin } from "./server/agent-host-dev";
import { cesiumAssetsPlugin } from "./server/cesium-assets";
import { localAgentArtPlugin } from "./server/local-agent-art";
import { portfolioPreviewPlugin } from "./server/portfolio-preview";

const SIMPLE_ICONS_VIRTUAL_QUERY = "virtual:simple-icons?";
const SIMPLE_ICONS_RESOLVED_PREFIX = "\0virtual:simple-icons?";
const SIMPLE_ICONS_IMPORT_RE = /(^|\n)([ \t]*import\s+)\{([^}]+)\}(\s*from\s*["']simple-icons["'][ \t]*;?)/g;

let simpleIconsCatalogPromise: Promise<Record<string, unknown>> | null = null;
function loadSimpleIconsCatalog(): Promise<Record<string, unknown>> {
  if (!simpleIconsCatalogPromise) {
    simpleIconsCatalogPromise = import("simple-icons") as Promise<Record<string, unknown>>;
  }
  return simpleIconsCatalogPromise;
}

/**
 * Rewrites named value imports from the 5.3 MB `simple-icons` barrel into a tiny
 * virtual module containing only the requested icon definitions in both dev and build.
 */
function simpleIconsSubsetPlugin(): Plugin {
  return {
    name: "better-me:simple-icons-subset",
    enforce: "pre",
    configureServer() {
      setImmediate(() => {
        void loadSimpleIconsCatalog().catch(() => {});
      });
    },
    resolveId(id) {
      if (id.startsWith(SIMPLE_ICONS_VIRTUAL_QUERY)) {
        return `\0${id}`;
      }
      return null;
    },
    async load(id) {
      if (!id.startsWith(SIMPLE_ICONS_RESOLVED_PREFIX)) return null;
      const params = new URLSearchParams(id.slice(SIMPLE_ICONS_RESOLVED_PREFIX.length));
      const names = (params.get("icons") ?? "")
        .split(",")
        .map(s => s.trim())
        .filter(s => /^[A-Za-z0-9_]+$/.test(s));
      const catalog = await loadSimpleIconsCatalog();
      return names
        .map(name => `export const ${name} = ${JSON.stringify(catalog[name] ?? null)};`)
        .join("\n");
    },
    transform(code, id) {
      if (id.includes("node_modules") || !code.includes("simple-icons")) return null;
      if (!/\.[cm]?[jt]sx?(?:\?|$)/.test(id)) return null;
      let mutated = false;
      const next = code.replace(SIMPLE_ICONS_IMPORT_RE, (full, lead: string, prefix: string, rawSpecifiers: string, suffix: string) => {
        if (/^\s*import\s+type\b/.test(prefix)) return full;
        const valueExports: string[] = [];
        const keptSpecifiers: string[] = [];
        for (const rawPart of rawSpecifiers.split(",")) {
          const part = rawPart.trim();
          if (!part || /^type\s+/.test(part)) continue;
          const imported = part.split(/\s+as\s+/)[0]?.trim() ?? "";
          if (!/^[A-Za-z0-9_]+$/.test(imported)) return full;
          valueExports.push(imported);
          keptSpecifiers.push(part);
        }
        if (valueExports.length === 0) return full;
        mutated = true;
        const uniqueSorted = [...new Set(valueExports)].sort().join(",");
        const semi = suffix.trim().endsWith(";") ? ";" : "";
        return `${lead}${prefix}{ ${keptSpecifiers.join(", ")} } from "${SIMPLE_ICONS_VIRTUAL_QUERY}icons=${uniqueSorted}"${semi}`;
      });
      return mutated ? { code: next, map: null } : null;
    },
  };
}

const isWin = process.platform === "win32";
const appDir = path.dirname(fileURLToPath(import.meta.url));
// Resolve exactly the locked QuickJS release-sync asset via its owning
// dependency, not relative to Vite's relocated prebundled JS chunks.
const requireFromWeb=createRequire(import.meta.url);
const requireFromQuickJs=createRequire(requireFromWeb.resolve("quickjs-emscripten/package.json"));
const quickJsReleaseWasm=requireFromQuickJs.resolve("@jitl/quickjs-wasmfile-release-sync/wasm");

const configured = loadEnv('development', appDir, 'VITE_ATLAS_').VITE_ATLAS_PREVIEW_ORIGIN;
const previewOrigin = process.env.V0_WORKSPACE_ROOT && /^https:\/\/workspace-[a-z0-9-]+\.v0\.build$/.test(configured ?? '') ? configured : undefined;
const configuredPublicOrigin = (() => {
  const raw = process.env.BETTER_ME_PUBLIC_ORIGIN?.trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      return parsed.origin;
    }
  } catch { /* ignore invalid */ }
  return undefined;
})();
const trustedLocalDevOrigins = new Set(["http://127.0.0.1:5173", "http://localhost:5173"]);
const trustedHttpsDevOrigins = new Set([
  ...(previewOrigin ? [previewOrigin] : []),
  ...(configuredPublicOrigin ? [configuredPublicOrigin] : []),
]);
const trustedDevProxyOrigins = new Set([...trustedLocalDevOrigins, ...trustedHttpsDevOrigins]);
const devProxyAgent = new http.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15_000 });

export default defineConfig({
  // All bundled workers are instantiated as module workers. QuickJS loads its
  // WASM engine lazily, requiring ES chunks instead of single-file IIFE.
  worker: { format: "es" },
  plugins: [simpleIconsSubsetPlugin(), react(), tailwindcss(), atlasAssetsPlugin(), cesiumAssetsPlugin(), localAgentArtPlugin(), agentHostDevPlugin(), atlasDevIndexPlugin({ previewOrigin }), networkProxyPlugin(), mapTileCachePlugin(), jdExtractorPlugin({ useNativeLiepin: isWin, useNativeBoss: isWin, useNative51Job: isWin }), opportunitySourcesPlugin(), portfolioPreviewPlugin()],
  optimizeDeps: {
    exclude: [
      "simple-icons",
      "@better-me/core",
      "@better-me/agent-contracts",
      "@better-me/opportunities",
      "@better-me/storage",
    ],
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      // Lazy scene motion must not discover new optimizer chunks mid-conversation.
      "motion/mini",
      "lucide-react",
      "zod",
      "swr",
      "@better-me/agent-contracts > hash.js",
    ],
  },
  resolve: {
    // Keep the application and package peer imports on the same React instance.
    dedupe: ["react", "react-dom"],
    alias: [
      {find:"@",replacement:path.resolve(appDir,"./src")},
      {find:/^betterme-quickjs-release-wasm(?=\?|$)/,replacement:quickJsReleaseWasm},
    ],
  },
  server: {
    port: 5173,
    allowedHosts: [".vercel.run", "3-web.v0.build", ...(previewOrigin ? [new URL(previewOrigin).host] : [])],
    warmup: {
      clientFiles: [
        "./src/main.tsx",
        "./src/index.css",
        "./src/components/IdentityGate.tsx",
        "./src/components/LoginShowcase.tsx",
      ],
    },
    // S6: Restrict dev proxy Origin normalization and SameSite cookie rewrite strictly to trusted local/configured origins.
    proxy: { "/api/v1/agent": {
      target: "http://127.0.0.1:5179",
      agent: devProxyAgent,
      changeOrigin: false,
      ws: true,
      configure(proxy) {
        const normalizeDevOrigin = (proxyReq: http.ClientRequest, incomingReq: http.IncomingMessage) => {
          const reqOrigin = incomingReq.headers.origin;
          const host = incomingReq.headers.host;
          const isSameLoopbackHost = Boolean(
            host && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host) && reqOrigin === `http://${host}`,
          );
          stampOfflineHtmlDevRead(proxyReq,incomingReq,process.env.BETTERME_OFFLINE_HTML_AUTHOR_DEV==="1");
          proxyReq.removeHeader("x-betterme-local-employer");
          if (isSameLoopbackHost && isTrustedLocalRequest(incomingReq)
            && !Object.keys(incomingReq.headers).some(k => /^(?:forwarded|x-forwarded-.+|x-real-ip)$/i.test(k))) {
            proxyReq.setHeader("x-betterme-local-employer", "dev");
          }
          if (!reqOrigin || trustedDevProxyOrigins.has(reqOrigin) || isSameLoopbackHost) {
            proxyReq.setHeader("Origin", "http://127.0.0.1:5173");
          }
        };
        proxy.on("proxyReq", normalizeDevOrigin);
        proxy.on("proxyReqWs", (proxyReq, incomingReq) => {
          normalizeDevOrigin(proxyReq, incomingReq);
        });
        proxy.on("proxyRes", (response, request) => {
          const reqOrigin = request.headers.origin;
          if (!reqOrigin || !trustedHttpsDevOrigins.has(reqOrigin)) return;
          const cookies = response.headers["set-cookie"];
          if (!cookies) return;
          response.headers["set-cookie"] = cookies.map(cookie =>
            `${cookie.replace(/; SameSite=Strict/i, "; SameSite=None")}${/; Secure/i.test(cookie) ? "" : "; Secure"}`,
          );
        });
      },
    } },
    watch: {
      // Saving a test must not reload the workbench and end a live browser session.
      ignored: ["**/tests/**", "**/.agent-memory/.tmp/**"],
    },
    fs: {
      allow: [path.resolve(appDir, "../..")],
    },
  },
  build: {
    modulePreload: {
      resolveDependencies(_filename, deps, context) {
        if (context.hostType === "html") {
          return deps.filter(
            dep =>
              !dep.includes("fact-editor") &&
              !dep.includes("desktop-shell") &&
              !dep.includes("agent-sidebar-shell") &&
              !dep.includes("vendor-swr") &&
              !dep.includes("workspace-overlays") &&
              !dep.includes("writing-copilot") &&
              !dep.includes("vendor-maplibre") &&
              !dep.includes("vendor-three") &&
              !dep.includes("vendor-pdfjs") &&
              !dep.includes("vendor-docx") &&
              !dep.includes("vendor-mammoth") &&
              !dep.includes("vendor-cesium") &&
              !dep.includes("vendor-a2ui") &&
              !dep.includes("vendor-mermaid") &&
              !dep.includes("vendor-cobe"),
          );
        }
        return deps;
      },
    },
    rollupOptions: {
      input: {
        index: path.resolve(appDir, "index.html"),
        cove: path.resolve(appDir, "agent-cove/index.html"),
      },
      // Both entrypoints only re-export modules. Follow selected exports without
      // initializing every Atlas schema and exporter when the shell needs a helper.
      treeshake: {
        moduleSideEffects(id) {
          return !/\/packages\/(?:core|opportunities|storage|agent-contracts)\/(?:src|dist)\/index\.(?:ts|js)$/.test(id.split(path.sep).join("/"));
        },
      },
      output: {
        // A manual group must not capture unassigned shared dependencies. Doing
        // so made the shell import the whole lazy overlay and phone tool chunks.
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes("vite/preload-helper")) {
            return "boot-runtime";
          }
          // The two virtual icon subsets are consumed by different entrypoints.
          // Keep provider artwork out of the guest sign-in form.
          if (id.startsWith(SIMPLE_ICONS_RESOLVED_PREFIX)) return undefined;
          const normalized = id.split(path.sep).join("/");
          // The server renderer is used only when exporting a PDF. A broad
          // react-dom chunk would otherwise pull both SSR engines into login.
          if (/\/node_modules\/react-dom\/(?:cjs\/react-dom-)?server[.-]/.test(normalized)) {
            return "pdf-static-markup";
          }
          if (normalized.includes("/node_modules/react/") || normalized.includes("/node_modules/react-dom/") || normalized.includes("/node_modules/scheduler/")) {
            return "vendor-react";
          }
          if (normalized.includes("/node_modules/lucide-react/")) {
            return "vendor-lucide";
          }
          if (normalized.includes("/node_modules/zod/")) {
            return "vendor-zod";
          }
          if (normalized.includes("/node_modules/yaml/")) {
            return "vendor-yaml";
          }
          if (normalized.includes("/node_modules/swr/")) {
            return "vendor-swr";
          }
          if (normalized.includes("/node_modules/maplibre-gl/")) {
            return "vendor-maplibre";
          }
          if (normalized.includes("/node_modules/three/")) {
            return "vendor-three";
          }
          if (normalized.includes("/node_modules/pdfjs-dist/")) {
            return "vendor-pdfjs";
          }
          if (normalized.includes("/node_modules/docx/")) return "vendor-docx";
          if (normalized.includes("/node_modules/mammoth/")) return "vendor-mammoth";
          if (normalized.includes("/node_modules/cesium/") || normalized.includes("/node_modules/@cesium/")) {
            return "vendor-cesium";
          }
          if (
            normalized.includes("/node_modules/@a2ui/web_core/") ||
            normalized.includes("/node_modules/lit/") ||
            normalized.includes("/node_modules/lit-html/") ||
            normalized.includes("/node_modules/lit-element/") ||
            normalized.includes("/node_modules/@lit/")
          ) {
            return "vendor-a2ui";
          }
          if (normalized.includes("/node_modules/mermaid/") || normalized.includes("/node_modules/@mermaid-js/")) {
            return "vendor-mermaid";
          }
          if (normalized.includes("/node_modules/cobe/")) {
            return "vendor-cobe";
          }
          if (normalized.includes("/node_modules/simple-icons/")) {
            return "vendor-simple-icons";
          }
          if (normalized.includes("/apps/web/src/design-system/")) {
            return "design-system";
          }
          if (normalized.includes("/apps/web/src/components/FactEditor")) {
            return "fact-editor";
          }
          if (normalized.includes("/apps/web/src/components/GlobalWorkspaceOverlays")) {
            return "workspace-overlays";
          }
          // Keep each ?inline stylesheet behind its own theme-family loader.
          if (normalized.includes("/apps/web/src/components/templates/") && !normalized.includes(".css")) {
            return "template-catalogs";
          }
          if (
            normalized.includes("/apps/web/src/lib/ui-preferences") ||
            normalized.includes("/apps/web/src/lib/useAnimatedPresence") ||
            normalized.includes("/apps/web/src/themes/workspace-theme") ||
            normalized.includes("/apps/web/src/lib/identity") ||
            normalized.includes("/apps/web/src/lib/runtime-connection") ||
            normalized.includes("/apps/web/src/lib/private-storage") ||
            normalized.includes("/apps/web/src/lib/runtime-mode") ||
            normalized.includes("/apps/web/src/lib/perf-long-frame") ||
            normalized.includes("/apps/web/src/lib/perf-monitor") ||
            normalized.includes("/apps/web/src/lib/perf-remediation") ||
            normalized.includes("/apps/web/src/lib/desktop-wallpaper") ||
            normalized.includes("/apps/web/src/lib/first-run-guide") ||
            normalized.includes("/apps/web/src/app-shell/StudioBootShell") ||
            normalized.includes("/apps/web/src/components/ConfirmationDialog") ||
            normalized.includes("/apps/web/src/components/ProductMark") ||
            normalized.includes("/apps/web/src/components/atlas/RecoverableModule") ||
            normalized.includes("/apps/web/src/components/atlas/module-recovery") ||
            // The startup character picker reads this small, runtime-independent mapping.
            normalized.includes("/apps/web/src/lib/agent-pet-characters") ||
            normalized.includes("/apps/web/src/lib/public-assets") ||
            normalized.includes("/packages/agent-contracts/src/agent-character-art") ||
            normalized.includes("/packages/agent-contracts/dist/agent-character-art") ||
            normalized.includes("/packages/agent-contracts/src/social-login") ||
            normalized.includes("/packages/agent-contracts/dist/social-login")
          ) {
            return "boot-runtime";
          }
          // The phone review helpers are only needed inside the mirror window.
          if (
            normalized.includes("/apps/web/src/components/desktop/") &&
            !normalized.includes("/DesktopSettings") &&
            !normalized.includes("/DesktopEvalSettings") &&
            !normalized.includes("/DesktopMcpSettings") &&
            !normalized.includes("/DesktopSourcesSettings") &&
            !normalized.includes("/DesktopWallpaperSettings") &&
            !normalized.includes("/DesktopShortcutSettings") &&
            !normalized.includes("/VorkStudioCard") &&
            !normalized.includes("/DesktopWidgetLayer") &&
            !normalized.includes("/IPhoneMirrorWindow") &&
            !normalized.includes("/Phone") &&
            !normalized.includes("/phone-use-") &&
            !normalized.includes("/WindowedLaunchpad") &&
            !normalized.includes("/desktop-eval-settings.css") &&
            !normalized.includes("/desktop-sources-settings.css") &&
            !normalized.includes("/desktop-widgets.css") &&
            !normalized.includes("/iphone-mirror.css") &&
            !normalized.includes("/windowed-launchpad.css")
          ) {
            return "desktop-shell";
          }
          if (
            normalized.includes("/apps/web/src/components/AgentSidebar") ||
            normalized.includes("/apps/web/src/components/AgentPetLauncher") ||
            normalized.includes("/apps/web/src/components/AgentWorkflowGuide") ||
            normalized.includes("/apps/web/src/components/AgentGuideCoach") ||
            normalized.includes("/apps/web/src/components/AgentHelpHome")
          ) {
            return "agent-sidebar-shell";
          }
          return undefined;
        },
      },
    },
  },
});
