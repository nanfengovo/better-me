// Use the normal isolated P0 Web entry with a scoped observer in that child
// only. Its actual Host owns the model and provider connection throughout.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { root } from "./agent-os-p0-runtime.mjs";

const { chromium } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("playwright-core");
export async function launchLinkedWeb({ provider, report, cleanup, out, prepareAcpHome }) {
  const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "betterme-agent-os-p0-"));
  cleanup.push(() => fs.rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const env = { HOME: home, TMPDIR: home, TMP: home, TEMP: home, LANG: "zh_CN.UTF-8",
    PATH: [path.dirname(process.execPath),"/usr/bin","/bin","/usr/sbin","/sbin"].join(path.delimiter),
    BETTERME_AUTH_MODE: "local", NODE_ENV: "test" };
  const html = await fs.readFile(path.join(root, "apps/web/dist/index.html"));
  report.webIndexSha256 = createHash("sha256").update(html).digest("hex");
  const acp = await prepareAcpHome?.(home);
  if (acp) cleanup.push(async () => { report.guard = await acp.blocked(); });
  const observer = new URL("./local-linked-observer.mjs", import.meta.url).href;
  const hostEnv = acp ? { ...env, USERPROFILE: home, PATH: acp.bin + path.delimiter + env.PATH } :
    { ...env, LINKED_VISUAL_OUTPUT: out };
  const host = fork(new URL("./agent-os-p0-web.mjs", import.meta.url), [], {
    cwd: root, execArgv: ["--import","tsx",...(acp ? [] : ["--import",observer])], env: hostEnv, silent: true,
  });
  const exited = once(host, "exit");
  host.stderr.resume();
  host.stdout.resume();
  cleanup.push(async () => {
    if (host.connected) host.disconnect();
    const fallback = setTimeout(() => host.kill("SIGKILL"), 15000);
    try { assert.equal((await exited)[0], 0); }
    finally { clearTimeout(fallback); }
  });
  const origin = await Promise.race([
    once(host, "message", { signal: AbortSignal.timeout(60000) }).then(([m]) => m.origin),
    exited.then(() => { throw Error("Isolated web service startup failed"); }),
  ]);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/u);
  assert(![5173,5178,5179,11434,11435].includes(Number(new URL(origin).port)));
  if (acp) report.gateway = origin;
  else provider.setBrowserOrigin(origin);
  const browser = await chromium.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, env,
    args: ["--use-mock-keychain","--password-store=basic","--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  cleanup.push(() => browser.close());
  report.browser = browser.version();
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1500, height: 1020 } });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin || (!acp && provider.origin === url.origin) || ["blob:", "data:"].includes(url.protocol)
      ? route.continue() : route.abort();
  });
  await context.routeWebSocket("**/*", ws => ws.close());
  const page = await context.newPage();
  page.setDefaultTimeout(22000);
  page.on("pageerror", e => report.pageErrors.push(e.name));
  page.on("request", req => {
    const pathname = new URL(req.url()).pathname;
    if (req.method() === "POST" && /^\/api\/v1\/agent\/tasks(?:\/|$)/u.test(pathname)) {
      (report.taskWrites ??= []).push(pathname.endsWith("/tasks") ? "create" : "T1/" + pathname.split("/").at(-1));
    }
  });
  await page.goto(origin + "/?workspace=resume", { waitUntil: "domcontentloaded" });
  if (!acp) return { page };
  const snapshot = file => page.screenshot({ path: file, animations: "disabled",
    mask: [page.locator('input[type="password"],#ai-api-key')] });
  return { page, snapshot, permit: acp.permit };
}
