import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright-core", { paths: ["./apps/web"] }));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.resolve(process.env.SITE_V2_OUT_DIR || path.join(rootDir, "docs/media/site-20261204-v2"));
const tempDir = path.resolve(process.env.SITE_V2_TMP_DIR || path.join(rootDir, "tmp/site-showcase-v2"));

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(tempDir, { recursive: true });

function findChromeExecutable() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  for (const candidate of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) return pwPath;
  } catch {
    // ignore
  }
  return undefined;
}

const TARGET_URL = process.env.TARGET_URL || "http://localhost:5173/";
const VIEWPORT = { width: 1440, height: 900 };

async function installPointerRing(page) {
  await page.evaluate(() => {
    if (document.getElementById("__showcase_pointer")) return;
    const ring = document.createElement("div");
    ring.id = "__showcase_pointer";
    Object.assign(ring.style, {
      position: "fixed",
      left: "-100px",
      top: "-100px",
      width: "22px",
      height: "22px",
      marginLeft: "-11px",
      marginTop: "-11px",
      borderRadius: "999px",
      border: "2.5px solid rgba(125, 211, 252, 0.95)",
      backgroundColor: "rgba(125, 211, 252, 0.18)",
      boxShadow: "0 0 0 4px rgba(5, 7, 10, 0.38), 0 4px 12px rgba(0, 0, 0, 0.45)",
      pointerEvents: "none",
      zIndex: "2147483647",
      transition: "transform 110ms ease-out, left 60ms linear, top 60ms linear",
      opacity: "0",
    });
    document.body.appendChild(ring);
    window.__moveShowcasePointer = (x, y, pulse = false) => {
      ring.style.opacity = "1";
      ring.style.left = `${x}px`;
      ring.style.top = `${y}px`;
      ring.style.transform = pulse ? "scale(0.76)" : "scale(1)";
    };
    window.__hideShowcasePointer = () => {
      ring.style.opacity = "0";
    };
  });
}

async function smoothClick(page, locatorOrSelector, options = {}) {
  const loc = typeof locatorOrSelector === "string" ? page.locator(locatorOrSelector).first() : locatorOrSelector.first();
  if (!(await loc.isVisible().catch(() => false))) return false;
  const box = await loc.boundingBox();
  if (!box) return false;
  const cx = Math.round(box.x + box.width * 0.5);
  const cy = Math.round(box.y + box.height * 0.5);
  await page.evaluate(({ x, y }) => window.__moveShowcasePointer?.(x, y, false), { x: cx, y: cy });
  await page.mouse.move(cx, cy, { steps: options.steps ?? 9 });
  await page.waitForTimeout(options.hoverPause ?? 100);
  await page.evaluate(({ x, y }) => window.__moveShowcasePointer?.(x, y, true), { x: cx, y: cy });
  await page.mouse.down();
  await page.waitForTimeout(45);
  await page.mouse.up();
  await page.waitForTimeout(100);
  await page.evaluate(({ x, y }) => window.__moveShowcasePointer?.(x, y, false), { x: cx, y: cy });
  return true;
}

async function dismissFirstRunTourIfPresent(page) {
  for (let i = 0; i < 6; i++) {
    const skipBtn = page.locator("dialog[open] button:has-text('跳过引导'), dialog[open] button:has-text('稍后再说'), dialog[open] button[aria-label*='跳过']").first();
    if (await skipBtn.isVisible().catch(() => false)) {
      await skipBtn.click();
      await page.waitForTimeout(250);
      return true;
    }
    await page.waitForTimeout(150);
  }
  return false;
}

async function fillSyntheticPersona(page) {
  const profileTab = page.locator('#resume-editor-panel button:has-text("个人信息")').first();
  if (!(await profileTab.isVisible().catch(() => false))) return;
  await profileTab.click();
  await page.waitForTimeout(250);

  const nameField = page.locator('[data-editor-anchor="profile:displayName"] textarea, [data-editor-anchor="profile:displayName"] input').first();
  if (await nameField.isVisible().catch(() => false)) {
    await nameField.fill("林致远（示例）");
  }

  const emailField = page.locator('#resume-editor-panel input[value*="example.com"]').first();
  if (await emailField.isVisible().catch(() => false)) {
    await emailField.fill("zhiyuan.lin@example.test");
  }

  await page.waitForTimeout(180);
  const expTab = page.locator('#resume-editor-panel button:has-text("经历与成果")').first();
  if (await expTab.isVisible().catch(() => false)) await expTab.click();
  await page.waitForTimeout(250);
}

async function main() {
  const execPath = findChromeExecutable();
  if (!execPath) throw new Error("Google Chrome / Chromium executable not found.");
  console.log(`Using browser binary: ${execPath}`);

  const videoTempDir = path.join(tempDir, "video");
  fs.rmSync(videoTempDir, { recursive: true, force: true });
  fs.mkdirSync(videoTempDir, { recursive: true });

  const browser = await chromium.launch({
    executablePath: execPath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--use-gl=angle",
      "--use-angle=swiftshader-webgl",
      "--enable-unsafe-swiftshader",
    ],
  });

  const consoleErrors = [];
  const manifest = {
    capturedAt: new Date().toISOString(),
    targetUrl: TARGET_URL,
    screenshots: [],
    skipped: [],
    segments: {},
    phoneUseEmptyState: true,
  };

  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "dark",
    locale: "zh-CN",
    recordVideo: {
      dir: videoTempDir,
      size: { width: 1280, height: 800 },
    },
  });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem("betterme:onboarding:v1", JSON.stringify({ version: 1, state: "completed" }));
    } catch {
      // ignore
    }
  });

  const recordEpochMs = Date.now();
  const page = await ctx.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    consoleErrors.push(`pageerror: ${err.message}`);
  });

  console.log(`Opening ${TARGET_URL}...`);
  await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForSelector(".identity-screen, .os-desktop", { timeout: 30000 });
  await page.waitForTimeout(800);

  if (await page.locator(".identity-screen").isVisible().catch(() => false)) {
    const modeBtn = page.locator("button.login-mode-switch").first();
    if (await modeBtn.isVisible().catch(() => false)) {
      const txt = await modeBtn.innerText();
      if (txt.includes("创建本机账号") || txt.includes("首次使用")) await modeBtn.click();
    }
    const uid = `site_v2_${Date.now().toString(36)}`;
    if (await page.locator('input[name="displayName"]').isVisible().catch(() => false)) {
      await page.fill('input[name="displayName"]', "林致远");
    }
    await page.fill('input[name="username"]', uid);
    await page.fill('input[name="password"]', "ShowcasePass!2026");
    await page.click('button[type="submit"]');

    for (let i = 0; i < 16; i++) {
      await page.waitForTimeout(300);
      const skipBoot = page.locator(".workspace-boot button").first();
      if (await skipBoot.isVisible().catch(() => false)) await skipBoot.click().catch(() => {});
      if (await page.locator(".os-stage").isVisible().catch(() => false)) break;
    }
  }

  await page.waitForSelector(".studio-document-bar", { timeout: 30000 });
  await dismissFirstRunTourIfPresent(page);
  await page.waitForTimeout(500);
  await fillSyntheticPersona(page);

  // Ensure dark theme inside app
  const moonBtn = page.locator("button:has(svg.lucide-moon)").first();
  if (await moonBtn.isVisible().catch(() => false)) {
    await moonBtn.click();
    await page.waitForTimeout(450);
  }
  await installPointerRing(page);

  // =========================================================================
  // 1. ATS Compare Screenshots (ats-visual.png & ats-parser.png)
  // =========================================================================
  let capturedAts = false;
  for (let attempt = 1; attempt <= 2 && !capturedAts; attempt++) {
    try {
      const preview = page.locator("section.resume-preview").first();
      await preview.waitFor({ state: "visible", timeout: 10000 });
      const visualBtn = preview.locator('button:has-text("视觉")').first();
      const atsBtn = preview.locator('button:has-text("ATS 解析")').first();
      if (!(await visualBtn.isVisible().catch(() => false)) || !(await atsBtn.isVisible().catch(() => false))) {
        throw new Error("Visual / ATS toggle buttons not found");
      }
      await visualBtn.click();
      await page.waitForTimeout(450);
      await page.evaluate(() => window.__hideShowcasePointer?.());
      await preview.screenshot({ path: path.join(outDir, "ats-visual.png") });
      manifest.screenshots.push("ats-visual.png");

      await atsBtn.click();
      await page.waitForTimeout(550);
      await page.evaluate(() => window.__hideShowcasePointer?.());
      await preview.screenshot({ path: path.join(outDir, "ats-parser.png") });
      manifest.screenshots.push("ats-parser.png");

      // Switch back to visual mode
      await visualBtn.click();
      await page.waitForTimeout(250);
      capturedAts = true;
      console.log("Captured ats-visual.png & ats-parser.png");
    } catch (err) {
      console.warn(`ATS capture attempt ${attempt} failed: ${err.message}`);
    }
  }
  if (!capturedAts) {
    manifest.skipped.push("ats-visual.png", "ats-parser.png");
  }

  // =========================================================================
  // 2. Desktop Shell Video (Desktop view -> Launchpad -> Meta+K)
  // =========================================================================
  let capturedShell = false;
  for (let attempt = 1; attempt <= 2 && !capturedShell; attempt++) {
    try {
      manifest.segments["desktop-shell"] = {
        startSec: Number(((Date.now() - recordEpochMs) / 1000).toFixed(2)),
      };

      // Step 2a: Show Desktop (minimize windows to show Sequoia desktop & widgets)
      const desktopMenuBtn = page.locator('button:has-text("桌面")').first();
      if (await desktopMenuBtn.isVisible().catch(() => false)) {
        await smoothClick(page, desktopMenuBtn);
        await page.waitForTimeout(250);
        const showDesktopItem = page.locator('button:has-text("显示桌面")').first();
        if (await showDesktopItem.isVisible().catch(() => false)) {
          await smoothClick(page, showDesktopItem);
          await page.waitForTimeout(1200);
        }
      }

      // Step 2b: Open Windowed Glass Launchpad via 桌面 menu
      if (await desktopMenuBtn.isVisible().catch(() => false)) {
        await smoothClick(page, desktopMenuBtn);
        await page.waitForTimeout(250);
        const launchpadItem = page.locator('button:has-text("窗口化毛玻璃启动台")').first();
        if (await launchpadItem.isVisible().catch(() => false)) {
          await smoothClick(page, launchpadItem);
          await page.waitForTimeout(1600);
        }
      }

      // Close Launchpad
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);

      // Step 2c: Open Meta+K command palette and type "岗位"
      await page.keyboard.press("Meta+k");
      await page.waitForTimeout(450);
      const paletteInput = page.locator('input[placeholder*="搜索"], input[aria-label*="命令"], [role="dialog"] input').first();
      if (await paletteInput.isVisible().catch(() => false)) {
        await paletteInput.fill("岗位");
        await page.waitForTimeout(1100);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(350);
      }

      manifest.segments["desktop-shell"].endSec = Number(((Date.now() - recordEpochMs) / 1000).toFixed(2));
      capturedShell = true;
      console.log("Captured desktop-shell segment:", manifest.segments["desktop-shell"]);
    } catch (err) {
      console.warn(`desktop-shell attempt ${attempt} failed: ${err.message}`);
    }
  }
  if (!capturedShell) manifest.skipped.push("desktop-shell");

  // =========================================================================
  // 3. Phone-Use / iPhone Mirror Window inspection
  // =========================================================================
  let capturedMirror = false;
  for (let attempt = 1; attempt <= 2 && !capturedMirror; attempt++) {
    try {
      await page.keyboard.press("Meta+k");
      await page.waitForTimeout(400);
      const paletteInput = page.locator('input[placeholder*="搜索"], input[aria-label*="命令"], [role="dialog"] input').first();
      if (await paletteInput.isVisible().catch(() => false)) {
        await paletteInput.fill("iPhone");
        await page.waitForTimeout(350);
        const mirrorItem = page.locator('button:has-text("iPhone 16 Pro 镜像")').first();
        if (await mirrorItem.isVisible().catch(() => false)) {
          await mirrorItem.click();
          await page.waitForTimeout(900);
        }
      }

      await page.evaluate(() => window.__hideShowcasePointer?.());
      await page.screenshot({ path: path.join(outDir, "iphone-mirror.png") });
      manifest.screenshots.push("iphone-mirror.png");
      const bodyText = await page.locator("body").innerText();
      manifest.phoneUseEmptyState =
        bodyText.includes("尚未连接手机画面") ||
        bodyText.includes("No Live Phone Stream") ||
        !bodyText.includes("iPhone 16 Pro");
      capturedMirror = true;
      console.log("Captured iphone-mirror.png, emptyState=", manifest.phoneUseEmptyState);
    } catch (err) {
      console.warn(`iphone-mirror attempt ${attempt} failed: ${err.message}`);
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
  if (!capturedMirror) manifest.skipped.push("iphone-mirror.png");

  const video = page.video();
  await ctx.close();

  if (video) {
    const rawVideoPath = await video.path();
    const targetVideoPath = path.join(outDir, "v2-raw-capture.webm");
    fs.copyFileSync(rawVideoPath, targetVideoPath);
    manifest.rawVideo = "v2-raw-capture.webm";
  }

  manifest.consoleErrorCount = consoleErrors.length;
  manifest.consoleErrors = consoleErrors.slice(0, 10);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log("v2 Capture summary:", JSON.stringify(manifest, null, 2));

  await browser.close();
}

main().catch((err) => {
  console.error("v2 capture failed:", err);
  process.exit(1);
});
