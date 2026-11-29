import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { jdExtractorPlugin } from "./server/jd-extractor";
import { opportunitySourcesPlugin } from "./server/opportunity-sources";
import { networkProxyPlugin } from "./server/network-proxy";
import { atlasAssetsPlugin } from "./server/atlas-assets";
import { atlasDevIndexPlugin } from "./server/atlas-dev-index";
import { agentHostDevPlugin } from "./server/agent-host-dev";
import { cesiumAssetsPlugin } from "./server/cesium-assets";

const isWin = process.platform === "win32";
const appDir = path.dirname(fileURLToPath(import.meta.url));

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

export default defineConfig({
  plugins: [react(), tailwindcss(), atlasAssetsPlugin(), cesiumAssetsPlugin(), agentHostDevPlugin(), atlasDevIndexPlugin({ previewOrigin }), networkProxyPlugin(), jdExtractorPlugin({ useNativeLiepin: isWin, useNativeBoss: isWin, useNative51Job: isWin }), opportunitySourcesPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(appDir, "./src"),
    },
  },
  server: {
    port: 5173,
    allowedHosts: [".vercel.run", "3-web.v0.build", ...(previewOrigin ? [new URL(previewOrigin).host] : [])],
    // S6: Restrict dev proxy Origin normalization and SameSite cookie rewrite strictly to trusted local/configured origins.
    proxy: { "/api/v1/agent": {
      target: "http://127.0.0.1:5179",
      changeOrigin: false,
      configure(proxy) {
        proxy.on("proxyReq", (proxyReq, incomingReq) => {
          const reqOrigin = incomingReq.headers.origin;
          if (!reqOrigin || trustedDevProxyOrigins.has(reqOrigin)) {
            proxyReq.setHeader("Origin", "http://127.0.0.1:5173");
          }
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
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("vite/preload-helper")) {
            return "boot-runtime";
          }
          const normalized = id.split(path.sep).join("/");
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
          if (normalized.includes("/apps/web/src/components/FactEditor")) {
            return "fact-editor";
          }
          if (normalized.includes("/apps/web/src/components/templates/")) {
            if (normalized.endsWith(".css") || normalized.includes(".css?")) {
              return "resume-theme-styles";
            }
            return "template-catalogs";
          }
          if (
            normalized.includes("/apps/web/src/lib/ui-preferences") ||
            normalized.includes("/apps/web/src/lib/identity") ||
            normalized.includes("/apps/web/src/lib/private-storage") ||
            normalized.includes("/apps/web/src/lib/runtime-mode") ||
            normalized.includes("/apps/web/src/components/ConfirmationDialog") ||
            normalized.includes("/apps/web/src/components/ProductMark") ||
            normalized.includes("/apps/web/src/components/atlas/RecoverableModule") ||
            normalized.includes("/packages/agent-contracts/src/social-login") ||
            normalized.includes("/packages/agent-contracts/dist/social-login")
          ) {
            return "boot-runtime";
          }
          if (normalized.includes("/packages/core/") || normalized.includes("/packages/storage/") || normalized.includes("/packages/agent-contracts/")) {
            return "better-me-core";
          }
          if (normalized.includes("/packages/opportunities/") || normalized.includes("/packages/source-adapters/")) {
            return "better-me-opportunities";
          }
          if (normalized.includes("/apps/web/src/components/desktop/")) {
            return "desktop-shell";
          }
          if (
            normalized.includes("/apps/web/src/components/AgentSidebar") ||
            normalized.includes("/apps/web/src/components/AgentPetLauncher") ||
            normalized.includes("/apps/web/src/components/AgentWorkflowGuide") ||
            normalized.includes("/apps/web/src/components/AgentGuideCoach") ||
            normalized.includes("/apps/web/src/components/AgentHelpHome") ||
            normalized.includes("/apps/web/src/components/AgentReaderTools")
          ) {
            return "agent-sidebar-shell";
          }
          return undefined;
        },
      },
    },
  },
});
