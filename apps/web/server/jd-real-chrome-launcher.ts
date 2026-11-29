import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { connectNativeCdp, nativeUnavailable, probeNativeCdpEndpoint, type NativeTargetList } from "./jd-native-cdp";
import { createDesktopChrome } from "./jd-desktop-chrome";
import { chromiumProfileOccupancy } from "./jd-chrome-profile";
import { allowedJobUrl } from "../src/lib/jd-source";
import { zhaopinSearchPage } from "@better-me/source-adapters/platform-job-identity";

export type RealChromeStatus = {
  running: boolean;
  port: number;
  message: string;
  binaryFound: boolean;
  binaryPath?: string;
};

export type RealChromeLaunchOptions = {
  /** Bring a newly launched browser to the foreground only after an explicit user action. */
  focusOnLaunch?: boolean;
};

const ownedLaunches = new Map<number, { process: ChildProcess; binary: string; profile: string; generation?: string }>();
const OWNER_MARKER_FILE = ".betterme-chrome-owner.json";
let desktopChrome: ReturnType<typeof createDesktopChrome> | undefined;
export function configureDesktopChrome(profile: string) { desktopChrome = createDesktopChrome(profile); }
export async function stopDesktopChrome() { await desktopChrome?.stop(); }

function defaultDevChromeProfileDir(): string {
  return path.join(os.homedir(), ".betterme-chrome-profile");
}

function hasOwnerProfileMarker(profileDir: string): boolean {
  try {
    const raw = fs.readFileSync(path.join(profileDir, OWNER_MARKER_FILE), "utf8");
    const parsed = JSON.parse(raw) as { owner?: string; profileDir?: string };
    return parsed?.owner === "betterme-recruitment-browser" && parsed?.profileDir === profileDir;
  } catch {
    return false;
  }
}

function writeOwnerProfileMarker(profileDir: string, port: number): void {
  try {
    fs.writeFileSync(
      path.join(profileDir, OWNER_MARKER_FILE),
      JSON.stringify({ owner: "betterme-recruitment-browser", profileDir, port, updatedAt: new Date().toISOString() }),
      { encoding: "utf8", mode: 0o600 },
    );
  } catch { /* best-effort */ }
}

function verifyDevProfileOwnershipOnPort(port: number): boolean {
  const launch = ownedLaunches.get(port);
  if (launch) {
    return hasOwnerProfileMarker(launch.profile) && Boolean(ownedListenerPid(port, launch));
  }
  const profileDir = defaultDevChromeProfileDir();
  if (!hasOwnerProfileMarker(profileDir)) return false;
  if (process.platform === "win32") return false;
  try {
    const ids = execFileSync("lsof", ["-ti", `TCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8", timeout: 800 }).trim().split(/\s+/);
    if (ids.length !== 1 || !/^\d+$/.test(ids[0] ?? "")) return false;
    const pid = Number(ids[0]);
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    const command = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "args="], { encoding: "utf8", timeout: 800 }).trim();
    return command.includes(` --remote-debugging-port=${port} `) && command.includes(` --user-data-dir=${profileDir} `);
  } catch {
    return false;
  }
}

function debugPort(port: number): number | undefined {
  if (desktopChrome) return desktopChrome.endpoint();
  return verifyDevProfileOwnershipOnPort(port) ? port : undefined;
}
export async function connectRealChromeCdp(port = 9222) {
  const activePort = debugPort(port);
  if (!activePort) throw nativeUnavailable("请先启动 BetterMe 的招聘专用浏览器（拒绝附着未归属的浏览器端口）。");
  const cdp = await connectNativeCdp(activePort);
  const launch = ownedLaunches.get(activePort);
  if (!desktopChrome && launch?.generation && cdp.browserGeneration && cdp.browserGeneration !== launch.generation) {
    cdp.close();
    throw nativeUnavailable("招聘专用浏览器实例已变化，已拒绝附着未知浏览器进程。");
  }
  return cdp;
}

export function realChromeLaunchCommand(
  binary: string,
  args: string[],
  options: RealChromeLaunchOptions = {},
  platform = process.platform,
): { command: string; args: string[] } {
  const bundlePath = binary.match(/^(.+?\.app)\/Contents\/MacOS\//)?.[1];
  if (platform === "darwin" && options.focusOnLaunch !== true && bundlePath) {
    // -g avoids activating the app; -j requests a hidden launch so a fresh
    // collector instance does not create a foreground window over the user's work.
    return { command: "open", args: ["-g", "-j", "-n", "-a", bundlePath, "--args", ...args] };
  }
  return { command: binary, args };
}

type TimeoutScheduler = (callback: () => void, delay: number) => NodeJS.Timeout;

/** Keep OS activation behind an explicit opt-in so background jobs never steal focus. */
export function scheduleLaunchActivation(
  options: RealChromeLaunchOptions = {},
  schedule: TimeoutScheduler = setTimeout,
  activate: () => void = () => {
    const script = 'tell application "Google Chrome" to activate';
    spawn("osascript", ["-e", script], { stdio: "ignore" }).unref();
  },
  platform = process.platform,
): boolean {
  if (platform !== "darwin" || options.focusOnLaunch !== true) return false;
  schedule(activate, 700);
  return true;
}

export function findRealBrowserBinary(): string | undefined {
  if (process.platform === "darwin") {
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
    return candidates.find((p) => fs.existsSync(p));
  }

  if (process.platform === "win32") {
    const progFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    const progFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = process.env["LocalAppData"] || "";
    const candidates = [
      path.join(progFiles, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(progFilesX86, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(localAppData, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(progFilesX86, "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(progFiles, "Microsoft\\Edge\\Application\\msedge.exe"),
    ];
    return candidates.find((p) => fs.existsSync(p));
  }

  // Linux candidates
  const linuxCandidates = ["google-chrome", "google-chrome-stable", "chromium-browser", "chromium"];
  for (const bin of linuxCandidates) {
    try {
      const paths = (process.env.PATH || "").split(":");
      for (const p of paths) {
        const full = path.join(p, bin);
        if (fs.existsSync(full)) return full;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

export async function probeRealChromeCdp(port = 9222) {
  const activePort = debugPort(port);
  return activePort ? probeNativeCdpEndpoint(activePort, 800) : "absent";
}

export async function checkCdpRunning(port = 9222): Promise<boolean> {
  return (await probeRealChromeCdp(port)) instanceof URL;
}

export async function getRealChromeStatus(port = 9222): Promise<RealChromeStatus> {
  const running = await checkCdpRunning(port);
  const binary = findRealBrowserBinary();
  return {
    running,
    port: debugPort(port) ?? port,
    binaryFound: Boolean(binary),
    binaryPath: binary,
    message: running
      ? "招聘专用浏览器已就绪。"
      : binary
        ? "点击启动招聘专用浏览器，可在打开的窗口中登录。"
        : "未在系统默认路径找到 Google Chrome 或 Edge 浏览器",
  };
}

export function isRealChromeRecruitmentUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  if (zhaopinSearchPage(value)) return true;
  try { allowedJobUrl(value); return true; }
  catch {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.port
        && (url.hostname === "passport.liepin.com" && url.pathname === "/account/v1/toLogin"
          || url.hostname === "login.51job.com" && url.pathname === "/login.php");
    } catch { return false; }
  }
}

function ownedListenerPid(port: number, launch: NonNullable<ReturnType<typeof ownedLaunches.get>>) {
  try {
    if (process.platform === "win32") {
      const pid = launch.process.pid;
      if (!pid || launch.process.exitCode !== null || launch.process.signalCode !== null) return;
      const listeners = execFileSync("netstat.exe", ["-ano", "-p", "tcp"], { encoding: "utf8", timeout: 1500, windowsHide: true })
        .split(/\r?\n/).map(line => line.trim().split(/\s+/)).filter(parts => parts[0] === "TCP" && parts[1] === `127.0.0.1:${port}` && parts[3] === "LISTENING");
      return listeners.length === 1 && Number(listeners[0]?.[4]) === pid ? pid : undefined;
    }
    const ids = execFileSync("lsof", ["-ti", `TCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8", timeout: 800 }).trim().split(/\s+/);
    if (ids.length !== 1 || !/^\d+$/.test(ids[0] ?? "")) return;
    const pid = Number(ids[0]);
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    const command = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "args="], { encoding: "utf8", timeout: 800 }).trim();
    if (command.startsWith(launch.binary + " ") && command.includes(` --remote-debugging-port=${port} `)
      && command.includes(` --user-data-dir=${launch.profile} `)) return pid;
  } catch { /* No ownership proof from the operating system. */ }
}

function activateOwnedMacProcess(pid: number | undefined) {
  if (process.platform !== "darwin" || !pid || !Number.isSafeInteger(pid)) return;
  const script = `tell application "System Events" to set frontmost of first process whose unix id is ${pid} to true`;
  const child = spawn("osascript", ["-e", script], { stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

export async function launchRealChromeCdp(
  port = 9222,
  targetUrl = "https://www.zhipin.com",
  options: RealChromeLaunchOptions = {},
): Promise<RealChromeStatus> {
  if (targetUrl !== "about:blank" && !isRealChromeRecruitmentUrl(targetUrl)) return { running: false, port, binaryFound: Boolean(findRealBrowserBinary()), message: "只允许打开招聘平台的 HTTPS 页面。" };
  const isAlreadyRunning = await checkCdpRunning(port);
  const binary = findRealBrowserBinary();

  if (isAlreadyRunning) {
    // If already running, do NOT steal focus; keep it running in background
    return {
      running: true,
      port: debugPort(port) ?? port,
      binaryFound: Boolean(binary),
      binaryPath: binary,
      message: `真实 Chrome 已在后台就绪（调试端口 ${port}）。`,
    };
  }

  if (!binary) {
    return {
      running: false,
      port,
      binaryFound: false,
      message: "未在系统默认路径检测到 Google Chrome 或 Microsoft Edge 浏览器，请先安装 Chrome。",
    };
  }

  if (desktopChrome) {
    const started = await desktopChrome.launch(binary, targetUrl).catch(() => undefined);
    if (started && options.focusOnLaunch) await focusRealChromeWindow();
    return { running: Boolean(started), port: started ?? port, binaryFound: true, binaryPath: binary,
      message: started ? "招聘专用浏览器已启动，可在该窗口登录。" : "招聘专用浏览器未能启动，请关闭遗留的 BetterMe 招聘窗口后重试。" };
  }

  const profileDir = defaultDevChromeProfileDir();
  await fs.promises.mkdir(profileDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && (await chromiumProfileOccupancy(profileDir)) !== "clear") return {
    running: false, port, binaryFound: true, binaryPath: binary, message: "招聘专用浏览器目录仍被占用或归属无法确认，请核对原有窗口。",
  };
  // S7: Reject launching onto a port already held by an unowned foreign browser (e.g. user's personal Chrome).
  const foreignProbe = await probeNativeCdpEndpoint(port, 400);
  if (foreignProbe !== "absent") {
    return {
      running: false,
      port,
      binaryFound: true,
      binaryPath: binary,
      message: `端口 ${port} 已被非 BetterMe 启动的浏览器占用，已拒绝附着以保护个人浏览器配置。`,
    };
  }
  writeOwnerProfileMarker(profileDir, port);

  const args = [
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--proxy-bypass-list=<-loopback>;*.zhipin.com;*.bosszhipin.com;*.51job.com;*.51jobcdn.com;*.liepin.com;*.liepin-pc.com;*.lagou.com;*.tianyancha.com;*.qcc.com;*.aiqicha.com",
    targetUrl,
  ];

  try {
    const launch = realChromeLaunchCommand(binary, args, options);
    const child = spawn(launch.command, launch.args, {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => undefined);
    child.unref();
    ownedLaunches.set(port, { process: child, binary, profile: profileDir });
  } catch (error) {
    return {
      running: false,
      port,
      binaryFound: true,
      binaryPath: binary,
      message: `启动浏览器进程失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  // Poll up to 8 seconds for port to open
  const start = Date.now();
  while (Date.now() - start < 8000) {
    await new Promise((r) => setTimeout(r, 350));
    const endpoint = await probeRealChromeCdp(port);
    if (endpoint instanceof URL) {
      const owned = ownedLaunches.get(port);
      if (owned && ownedListenerPid(port, owned)) owned.generation = endpoint.href;
      if (options.focusOnLaunch) await focusRealChromeWindow(port);
      return {
        running: true,
        port,
        binaryFound: true,
        binaryPath: binary,
        message: `真实 Chrome 浏览器已成功启动（调试端口 ${port}），可在该窗口登录。`,
      };
    }
  }

  return {
    running: false,
    port,
    binaryFound: true,
    binaryPath: binary,
    message: "已启动浏览器窗口，正在等待端口就绪，系统正在持续连接…",
  };
}

export async function killRealChromeCdp(port = 9222): Promise<boolean> {
  try {
    if (desktopChrome) {
      await desktopChrome.stop();
      return desktopChrome.processId() === undefined;
    }
    const endpoint = await probeRealChromeCdp(port);
    if (endpoint === "absent") { ownedLaunches.delete(port); return true; }
    const launch = ownedLaunches.get(port);
    if (!launch || !(endpoint instanceof URL) || launch.generation !== endpoint.href || !ownedListenerPid(port, launch)) return false;
    const cdp = await connectRealChromeCdp(port);
    try {
      if (cdp.browserGeneration !== launch.generation) return false;
      await cdp.send("Browser.close", {}, undefined, 1500).catch(() => undefined);
    } finally { cdp.close(); }
    for (let attempt = 0; attempt < 8; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      const current = await probeRealChromeCdp(port);
      if (current === "absent" || current instanceof URL && current.href !== launch.generation) {
        ownedLaunches.delete(port);
        return true;
      }
    }
    return false;
  } catch { return false; }
}

export async function focusRealChromeWindow(port = 9222): Promise<boolean> {
  try {
    const cdp = await connectRealChromeCdp(port);
    try {
      if (desktopChrome) activateOwnedMacProcess(desktopChrome.processId());
      else {
        const launch = ownedLaunches.get(port);
        if (launch && launch.generation === cdp.browserGeneration) activateOwnedMacProcess(ownedListenerPid(port, launch));
      }
      const targets = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 2500);
      const page = targets.targetInfos.find((t) => t.type === "page");
      if (page?.targetId) {
        await cdp.send("Target.activateTarget", { targetId: page.targetId }, undefined, 2000).catch(() => {});
      }
    } finally {
      cdp.close();
    }
    return true;
  } catch {
    return false;
  }
}

export async function openRealChromeTab(url: string, port = 9222): Promise<boolean> {
  try {
    if (!isRealChromeRecruitmentUrl(url)) return false;
    const isRunning = await checkCdpRunning(port);
    if (!isRunning) {
      const res = await launchRealChromeCdp(port, url, { focusOnLaunch: true });
      return res.running;
    }
    const cdp = await connectRealChromeCdp(port);
    try {
      const created = await cdp.send<{ targetId?: string }>("Target.createTarget", { url }, undefined, 4000);
      if (created.targetId) {
        await cdp.send("Target.activateTarget", { targetId: created.targetId }, undefined, 2000).catch(() => {});
      }
    } finally {
      cdp.close();
    }
    return true;
  } catch {
    return false;
  }
}

export async function openRealChromeTabs(urls: string[], port = 9222): Promise<boolean> {
  try {
    if (!urls.length || !urls.every(isRealChromeRecruitmentUrl)) return false;
    const isRunning = await checkCdpRunning(port);
    let targetUrls = urls;
    if (!isRunning) {
      const started = await launchRealChromeCdp(port, targetUrls[0], { focusOnLaunch: true });
      if (!started.running) return false;
      targetUrls = targetUrls.slice(1);
      // Wait a moment for CDP to be ready
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (process.platform === "darwin") {
      const script = 'tell application "Google Chrome" to activate';
      spawn("osascript", ["-e", script], { stdio: "ignore" }).unref();
    }
    if (!targetUrls.length) return true;
    const cdp = await connectRealChromeCdp(port);
    try {
      let lastTargetId: string | undefined;
      for (const u of targetUrls) {
        const created = await cdp.send<{ targetId?: string }>("Target.createTarget", { url: u }, undefined, 4000).catch(() => ({ targetId: undefined }));
        if (created.targetId) lastTargetId = created.targetId;
      }
      if (lastTargetId) {
        await cdp.send("Target.activateTarget", { targetId: lastTargetId }, undefined, 2000).catch(() => {});
      }
    } finally {
      cdp.close();
    }
    return true;
  } catch {
    return false;
  }
}

export type PlatformAuthItem = {
  platformId: "boss" | "liepin" | "51job" | "linkedin";
  name: string;
  status: "logged_in" | "login_required" | "ready" | "guest" | "unknown";
  statusText: string;
  loginUrl: string;
  cookieFound?: boolean;
  activeUrl?: string;
};

export type PlatformAuthOverview = {
  running: boolean;
  port: number;
  platforms: Record<"boss" | "liepin" | "51job" | "linkedin", PlatformAuthItem>;
};

export async function getPlatformAuthStatuses(port = 9222): Promise<PlatformAuthOverview> {
  const running = await checkCdpRunning(port);
  const defaultOverview: PlatformAuthOverview = {
    running,
    port: debugPort(port) ?? port,
    platforms: {
      boss: {
        platformId: "boss",
        name: "BOSS直聘",
        status: running ? "login_required" : "unknown",
        statusText: running ? "需微信扫码或短信登录" : "浏览器未运行",
        loginUrl: "https://www.zhipin.com/web/user/?intent=login",
      },
      liepin: {
        platformId: "liepin",
        name: "猎聘",
        status: running ? "ready" : "unknown",
        statusText: running ? "可尝试公开搜索" : "浏览器未运行",
        loginUrl: "https://passport.liepin.com/account/v1/toLogin",
      },
      "51job": {
        platformId: "51job",
        name: "前程无忧 51JOB",
        status: running ? "ready" : "unknown",
        statusText: running ? "可尝试公开搜索" : "浏览器未运行",
        loginUrl: "https://login.51job.com/login.php",
      },
      linkedin: {
        platformId: "linkedin",
        name: "领英 (LinkedIn)",
        status: running ? "guest" : "unknown",
        statusText: running ? "可尝试访客检索" : "浏览器未运行",
        loginUrl: "https://www.linkedin.com/login",
      },
    },
  };

  if (!running) return defaultOverview;

  try {
    const cdp = await connectRealChromeCdp(port);
    try {
      const targets = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 3000);
      const pageTargets = (targets.targetInfos || []).filter((t) => t.type === "page" && Boolean(t.url));

      // Check BOSS
      const bossPage = pageTargets.find((t) => t.url?.includes("zhipin.com"));
      if (bossPage?.targetId) {
        defaultOverview.platforms.boss.activeUrl = bossPage.url;
        try {
          const attached = await cdp.send<{ sessionId?: string }>(
            "Target.attachToTarget",
            { targetId: bossPage.targetId, flatten: true },
            undefined,
            3000,
          );
          if (attached.sessionId) {
            const cookiesRes = await cdp.send<{ cookies?: Array<{ name: string; value: string }> }>(
              "Network.getCookies",
              { urls: ["https://www.zhipin.com"] },
              attached.sessionId,
              3000,
            );
            const cookies = cookiesRes.cookies || [];
            const hasWt2 = cookies.some((c) => c.name === "wt2" && c.value.trim().length > 10);
            if (hasWt2) {
              defaultOverview.platforms.boss.status = "logged_in";
              defaultOverview.platforms.boss.statusText = "检测到登录标记";
              defaultOverview.platforms.boss.cookieFound = true;
            } else if (bossPage.url?.includes("/web/user/") || bossPage.url?.includes("/login")) {
              defaultOverview.platforms.boss.status = "login_required";
              defaultOverview.platforms.boss.statusText = "正在登录页面，等待扫码或验证码";
            }
          }
        } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
      }

      // Check Liepin
      const liepinPage = pageTargets.find((t) => t.url?.includes("liepin.com"));
      if (liepinPage?.targetId) {
        defaultOverview.platforms.liepin.activeUrl = liepinPage.url;
        try {
          const attached = await cdp.send<{ sessionId?: string }>(
            "Target.attachToTarget",
            { targetId: liepinPage.targetId, flatten: true },
            undefined,
            3000,
          );
          if (attached.sessionId) {
            const cookiesRes = await cdp.send<{ cookies?: Array<{ name: string; value: string }> }>(
              "Network.getCookies",
              { urls: ["https://www.liepin.com"] },
              attached.sessionId,
              3000,
            );
            const cookies = cookiesRes.cookies || [];
            const hasUser = cookies.some(
              (c) => (c.name === "lt_token" || c.name === "user_id") && c.value.trim().length > 3,
            );
            if (hasUser) {
              defaultOverview.platforms.liepin.status = "logged_in";
              defaultOverview.platforms.liepin.statusText = "检测到登录标记";
              defaultOverview.platforms.liepin.cookieFound = true;
            } else if (liepinPage.url?.includes("passport.liepin.com")) {
              defaultOverview.platforms.liepin.status = "login_required";
              defaultOverview.platforms.liepin.statusText = "正在登录页面";
            } else {
              defaultOverview.platforms.liepin.status = "ready";
              defaultOverview.platforms.liepin.statusText = "可尝试公开搜索";
            }
          }
        } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
      }

      // Check LinkedIn
      const linkedinPage = pageTargets.find((t) => t.url?.includes("linkedin.com"));
      if (linkedinPage?.targetId) {
        defaultOverview.platforms.linkedin.activeUrl = linkedinPage.url;
        try {
          const attached = await cdp.send<{ sessionId?: string }>(
            "Target.attachToTarget",
            { targetId: linkedinPage.targetId, flatten: true },
            undefined,
            3000,
          );
          if (attached.sessionId) {
            const cookiesRes = await cdp.send<{ cookies?: Array<{ name: string; value: string }> }>(
              "Network.getCookies",
              { urls: ["https://www.linkedin.com"] },
              attached.sessionId,
              3000,
            );
            const cookies = cookiesRes.cookies || [];
            const hasLiAt = cookies.some((c) => c.name === "li_at" && c.value.trim().length > 10);
            if (hasLiAt) {
              defaultOverview.platforms.linkedin.status = "logged_in";
              defaultOverview.platforms.linkedin.statusText = "检测到登录标记";
              defaultOverview.platforms.linkedin.cookieFound = true;
            } else {
              defaultOverview.platforms.linkedin.status = "guest";
              defaultOverview.platforms.linkedin.statusText = "可尝试访客检索";
            }
          }
        } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
      }

      // 51job is always ready for live extraction
      defaultOverview.platforms["51job"].status = "ready";
      defaultOverview.platforms["51job"].statusText = "可尝试公开搜索";
    } finally {
      cdp.close();
    }
  } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }

  return defaultOverview;
}

export async function openPlatformLoginTab(
  platform: "boss" | "liepin" | "51job" | "linkedin" | "all",
  port = 9222,
): Promise<boolean> {
  const loginUrls: Record<string, string> = {
    boss: "https://www.zhipin.com/web/user/?intent=login",
    liepin: "https://passport.liepin.com/account/v1/toLogin",
    "51job": "https://login.51job.com/login.php",
    linkedin: "https://www.linkedin.com/login",
  };

  if (platform === "all") {
    const urls = Object.values(loginUrls);
    return await openRealChromeTabs(urls, port);
  }

  const url = loginUrls[platform];
  if (!url) return false;
  return await openRealChromeTab(url, port);
}

export type CookieInputParam = {
  name?: string;
  key?: string;
  value?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: string;
  expires?: number;
  expirationDate?: number;
  url?: string;
};

export async function injectPlatformCookies(
  rawCookies: CookieInputParam[],
  options?: { defaultDomain?: string; port?: number },
): Promise<{ success: boolean; count: number; error?: string }> {
  const port = options?.port ?? 9222;
  if (!Array.isArray(rawCookies) || rawCookies.length === 0) {
    return { success: false, count: 0, error: "未提供有效的 Cookie 列表" };
  }

  const isRunning = await checkCdpRunning(port);
  if (!isRunning) {
    return { success: false, count: 0, error: "独立 Chrome 接管窗口尚未启动（端口 9222 未开放）" };
  }

  try {
    const cdp = await connectRealChromeCdp(port);
    try {
      const targets = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 3000);
      let page = targets.targetInfos?.find((t) => t.type === "page");
      if (!page?.targetId) {
        const created = await cdp.send<{ targetId?: string }>("Target.createTarget", { url: "about:blank" }, undefined, 3000);
        if (created.targetId) {
          page = { targetId: created.targetId, type: "page", url: "about:blank" };
        }
      }
      if (!page?.targetId) {
        return { success: false, count: 0, error: "无法找到或创建浏览器页面目标" };
      }

      const attached = await cdp.send<{ sessionId?: string }>(
        "Target.attachToTarget",
        { targetId: page.targetId, flatten: true },
        undefined,
        3000,
      );
      if (!attached.sessionId) {
        return { success: false, count: 0, error: "无法附着浏览器标签页调试会话" };
      }

      const sanitized: any[] = [];
      for (const item of rawCookies) {
        const name = String(item.name || item.key || "").trim();
        const value = typeof item.value === "string" ? item.value : item.value !== undefined ? String(item.value) : "";
        if (!name) continue;

        let domain = item.domain?.trim() || options?.defaultDomain?.trim();
        if (!domain) {
          if (name === "wt2" || name.startsWith("__zp_")) domain = ".zhipin.com";
          else if (name === "lt_token" || name === "user_id") domain = ".liepin.com";
          else if (name === "li_at") domain = ".linkedin.com";
          else continue; // S7: Never blindly assign domain-less cookies to .zhipin.com.
        }
        if (!domain.startsWith(".") && !domain.includes("/")) domain = `.${domain}`;

        let sameSite = item.sameSite;
        if (sameSite === "no_restriction" || sameSite === "None") sameSite = "None";
        else if (sameSite === "lax" || sameSite === "Lax") sameSite = "Lax";
        else if (sameSite === "strict" || sameSite === "Strict") sameSite = "Strict";
        else sameSite = undefined;

        let expires = typeof item.expires === "number" ? item.expires : typeof item.expirationDate === "number" ? item.expirationDate : undefined;
        if (expires && expires > 1e11) expires = Math.floor(expires / 1000);

        sanitized.push({
          name,
          value,
          domain,
          path: item.path?.trim() || "/",
          secure: Boolean(item.secure),
          httpOnly: Boolean(item.httpOnly),
          ...(sameSite ? { sameSite } : {}),
          ...(expires ? { expires } : {}),
        });
      }

      if (sanitized.length === 0) {
        return { success: false, count: 0, error: "提供的数据中未发现可识别的 Cookie 字段" };
      }

      await cdp.send("Network.enable", {}, attached.sessionId, 3000).catch(() => {});
      await cdp.send("Network.setCookies", { cookies: sanitized }, attached.sessionId, 5000);

      return { success: true, count: sanitized.length };
    } finally {
      cdp.close();
    }
  } catch (error) {
    return {
      success: false,
      count: 0,
      error: error instanceof Error ? error.message : "CDP 写入 Cookie 失败",
    };
  }
}
