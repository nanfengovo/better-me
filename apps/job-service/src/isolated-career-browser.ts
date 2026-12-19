import { spawn, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { OfficialJobDiscoveryExecution } from "@better-me/source-adapters";

type Render = NonNullable<OfficialJobDiscoveryExecution["renderPublicPage"]>;
type LaunchBrowser = (command: string, args: readonly string[],
  options: SpawnOptionsWithStdioTuple<"pipe", "pipe", "ignore">) => ChildProcessByStdio<Writable, Readable, null>;
const maxBytes = 2 * 1024 * 1024;

const worker = [
  'browser="$(find /ms-playwright -type f -name chrome | head -n 1)"',
  'test -n "$browser" && test -x "$browser" || exit 3',
  'cat > /tmp/public-page.html',
  'exec "$browser" --headless=new --no-sandbox --disable-gpu --disable-extensions --disable-background-networking --disable-sync --disable-component-update --disable-dev-shm-usage --no-first-run --user-data-dir=/tmp/chrome --virtual-time-budget=1500 --dump-dom file:///tmp/public-page.html',
].join("\n");

/** Optional operator-provisioned Playwright/Chromium image. The Host supplies
 * only the already-fetched public document. The guest receives no Host bind
 * mounts, credentials, account context, or network. */
export function configuredCareerBrowser(env: NodeJS.ProcessEnv = process.env, launchBrowser: LaunchBrowser = spawn): Render | undefined {
  const image = env.BETTERME_CAREER_BROWSER_IMAGE;
  const socket = env.BETTERME_CAREER_BROWSER_DOCKER_SOCKET;
  const docker = env.BETTERME_CAREER_BROWSER_DOCKER_BINARY;
  if (!image || !/^sha256:[0-9a-f]{64}$/.test(image) ||
      !socket || !isAbsolute(socket) || socket.includes("\0") ||
      !docker || !isAbsolute(docker) || docker.includes("\0")) return;
  const connection = ["--host", `unix://${socket}`];
  let busy = false;
  return async ({ html, signal }) => {
    if (busy || signal.aborted || Buffer.byteLength(html) > maxBytes) return;
    busy = true;
    const name = "betterme-career-" + randomUUID();
    const subprocessEnv = { PATH: "/usr/bin:/bin", DOCKER_CONFIG: "/nonexistent" };
    try {
      return await new Promise<string | undefined>(resolve => {
        const child = launchBrowser(docker, [...connection, "run", "--interactive", "--rm", "--pull", "never", "--name", name,
          "--network", "none", "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m",
          "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65532:65532", "--env", "HOME=/tmp",
          "--pids-limit", "128", "--memory", "512m", "--cpus", "1", "--entrypoint", "/bin/sh", image, "-ec", worker],
        { stdio: ["pipe", "pipe", "ignore"], env: subprocessEnv });
        const chunks: Buffer[] = [];
        let bytes = 0, stopped = false;
        const stop = () => {
          if (stopped) return;
          stopped = true;
          child.kill("SIGKILL");
          const cleanup = spawn(docker, [...connection, "rm", "--force", name], { stdio: "ignore", env: subprocessEnv,
            timeout: 1500, killSignal: "SIGKILL" });
          cleanup.on("error", () => undefined);
          cleanup.unref();
        };
        const timer = setTimeout(stop, 5500);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        child.stdout.on("data", (chunk: Buffer) => {
          if (stopped) return;
          bytes += chunk.length;
          if (bytes > maxBytes) stop();
          else chunks.push(chunk);
        });
        child.stdin.on("error", stop);
        child.on("error", stop);
        child.on("close", code => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          resolve(!stopped && code === 0 ? Buffer.concat(chunks).toString("utf8") : undefined);
        });
        child.stdin.end(html);
      });
    } finally {
      busy = false;
    }
  };
}
