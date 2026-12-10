import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";

const packDirectory = fileURLToPath(new URL("../../../output/agent-speed/pack/", import.meta.url));

/** Mount the optional local character pack in Vite dev and preview. Public builds omit it. */
export function localAgentArtPlugin(): Plugin {
  function mount(server: ViteDevServer | PreviewServer) {
    const base = server.config.base.replace(/\/?$/, "/");
    server.middlewares.use(`${base}agent-characters/local/agent-speed`, async (request, response, next) => {
      const filename = (request.url ?? "").split("?", 1)[0]!.slice(1);
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD" }).end();
        return;
      }
      const packImage = /^[a-z0-9-]+\/(?:[a-z0-9-]+|effort\/(?:low|medium|high|xhigh)(?:-detail|-thumb)?)\.webp$/.test(filename);
      if (filename !== "credits.json" && !packImage) {
        response.writeHead(404).end();
        return;
      }
      try {
        const bytes = await readFile(path.join(packDirectory, filename));
        response.writeHead(200, {
          "Content-Type": filename === "credits.json" ? "application/json; charset=utf-8" : "image/webp",
          "Content-Length": bytes.length,
          "Cache-Control": "private, max-age=300",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(request.method === "HEAD" ? undefined : bytes);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") response.writeHead(404).end();
        else next(error);
      }
    });
  }
  return { name: "better-me-local-agent-art", configureServer: mount, configurePreviewServer: mount };
}
