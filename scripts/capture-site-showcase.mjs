import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright-core", { paths: ["./apps/web"] }));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.resolve(process.env.SITE_SHOWCASE_OUT_DIR || path.join(rootDir, "docs/media/site-20261204"));
const tempDir = path.resolve(process.env.SITE_SHOWCASE_TMP_DIR || path.join(rootDir, "tmp/site-showcase-capture"));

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
      border: "2.5px solid rgba(56, 189, 248, 0.95)",
      backgroundColor: "rgba(56, 189, 248, 0.18)",
      boxShadow: "0 0 0 4px rgba(15, 23, 42, 0.28), 0 4px 12px rgba(0, 0, 0, 0.35)",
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

async function takeCleanScreenshot(page, fileName, manifest) {
  await page.evaluate(() => window.__hideShowcasePointer?.());
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(outDir, fileName) });
  manifest.screenshots.push(fileName);
  console.log(`Captured ${fileName}`);
}

async function smoothClick(page, locatorOrSelector, options = {}) {
  const loc = typeof locatorOrSelector === "string" ? page.locator(locatorOrSelector).first() : locatorOrSelector.first();
  if (!(await loc.isVisible().catch(() => false))) return false;
  const box = await loc.boundingBox();
  if (!box) return false;
  const cx = Math.round(box.x + box.width * 0.5);
  const cy = Math.round(box.y + box.height * 0.5);
  await page.evaluate(({ x, y }) => window.__moveShowcasePointer?.(x, y, false), { x: cx, y: cy });
  await page.mouse.move(cx, cy, { steps: options.steps ?? 10 });
  await page.waitForTimeout(options.hoverPause ?? 120);
  await page.evaluate(({ x, y }) => window.__moveShowcasePointer?.(x, y, true), { x: cx, y: cy });
  await page.mouse.down();
  await page.waitForTimeout(50);
  await page.mouse.up();
  await page.waitForTimeout(120);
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

async function navigateViaAppMenu(page, labelMatch) {
  const summary = page.locator(".os-app-menu summary").first();
  if (await summary.isVisible().catch(() => false)) {
    await summary.click();
    await page.waitForTimeout(150);
    const btn = page.locator(`.os-app-menu nav button:has-text("${labelMatch}")`).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await page.waitForTimeout(650);
      return true;
    }
  }
  // Fallback: Launchpad or dock button
  const dockBtn = page.locator(`.os-dock button[title*="${labelMatch}"], .os-dock button[aria-label*="${labelMatch}"]`).first();
  if (await dockBtn.isVisible().catch(() => false)) {
    await dockBtn.click();
    await page.waitForTimeout(650);
    return true;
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

async function seedSyntheticOpportunities(page) {
  const saveBtn = page.locator('.opportunity-actions button:has-text("收藏岗位")').first();
  if (!(await saveBtn.isVisible().catch(() => false))) return;

  const samples = [
    {
      company: "星汉智能科技（示例）",
      title: "高级分布式系统架构师",
      platform: "BOSS直聘",
      city: "上海 · 张江科学城",
      salary: "35-55K · 16薪",
      desc: "负责智能调度中台与高可用事件总线架构演进，主导千万级并发通信链路优化、服务治理与跨集群容灾。",
    },
    {
      company: "云起智算平台（示例）",
      title: "AI Infra / 推理引擎工程师",
      platform: "猎聘",
      city: "北京 / 上海",
      salary: "40-65K · 15薪",
      desc: "负责多模型推理路由、异构算力调度与分布式缓存加速，要求熟悉 Kubernetes、Go / C# / TypeScript 与高并发系统调优。",
    },
  ];

  for (const job of samples) {
    await page.locator('.opportunity-actions button:has-text("收藏岗位")').first().click();
    await page.waitForSelector(".opportunity-form", { timeout: 6000 });
    await page.locator('.opportunity-form label:has-text("公司名称") input').fill(job.company);
    await page.locator('.opportunity-form label:has-text("岗位名称") input').fill(job.title);
    await page.locator('.opportunity-form label:has-text("来源平台") input').fill(job.platform);
    await page.locator('.opportunity-form label:has-text("工作城市") input').fill(job.city);
    await page.locator('.opportunity-form label:has-text("薪资原文") input').fill(job.salary);
    await page.locator('.opportunity-form textarea').fill(job.desc);
    await page.locator('.opportunity-form button[type="submit"]').click();
    await page.waitForTimeout(260);
    const closeDialog = page.locator('.opportunity-dialog-header button[aria-label*="关闭"]').first();
    if (await closeDialog.isVisible().catch(() => false)) {
      await closeDialog.click();
      await page.waitForTimeout(200);
    }
  }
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
  };

  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "light",
    locale: "zh-CN",
    geolocation: { latitude: 31.2047, longitude: 121.5878, accuracy: 24 },
    permissions: ["geolocation"],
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
    const uid = `site_showcase_${Date.now().toString(36)}`;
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
  await installPointerRing(page);

  const markStart = (key) => {
    manifest.segments[key] = { startSec: Number(((Date.now() - recordEpochMs) / 1000).toFixed(2)) };
  };
  const markEnd = (key) => {
    if (manifest.segments[key]) {
      manifest.segments[key].endSec = Number(((Date.now() - recordEpochMs) / 1000).toFixed(2));
    }
  };

  // =========================================================================
  // 1. Inventory & FactBase (履历盘点 + 事实库)
  // =========================================================================
  let capturedInventory = false;
  for (let attempt = 1; attempt <= 2 && !capturedInventory; attempt++) {
    try {
      markStart("inventory-factbase");
      await page.waitForTimeout(800);
      const expBtn = page.locator('#resume-editor-panel button:has-text("经历与成果")').first();
      if (await expBtn.isVisible().catch(() => false)) {
        await smoothClick(page, expBtn);
        await page.waitForTimeout(900);
      }
      const toolsBtn = page.locator('button[aria-label="AI 与资产工具"]').first();
      if (await toolsBtn.isVisible().catch(() => false)) {
        await smoothClick(page, toolsBtn);
        await page.waitForTimeout(450);
        const invMenu = page.locator('[role="menuitem"]:has-text("盘点履历与近期变化")').first();
        if (await invMenu.isVisible().catch(() => false)) {
          await smoothClick(page, invMenu);
          await page.waitForTimeout(900);
        }
      }
      const invHeader = page.locator('.iv-eyebrow:has-text("履历工作台")').first();
      if (await invHeader.isVisible().catch(() => false)) {
        await page.waitForTimeout(1600);
        await takeCleanScreenshot(page, "inventory-factbase.png", manifest);
        await page.waitForTimeout(2200);
        const closeInv = page.locator('button[aria-label="关闭履历盘点"]').first();
        if (await closeInv.isVisible().catch(() => false)) await closeInv.click();
        await page.waitForTimeout(350);
        capturedInventory = true;
      } else {
        throw new Error("CareerInventory dialog not visible");
      }
      markEnd("inventory-factbase");
    } catch (err) {
      markEnd("inventory-factbase");
      console.warn(`Inventory attempt ${attempt} failed: ${err.message}`);
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(300);
    }
  }
  if (!capturedInventory) manifest.skipped.push("inventory-factbase.png");

  // =========================================================================
  // 2. Seed synthetic jobs -> Today Hub (今日与目标)
  // =========================================================================
  await navigateViaAppMenu(page, "岗位与投递");
  await page.waitForTimeout(450);
  await seedSyntheticOpportunities(page);
  await page.waitForTimeout(400);

  let capturedToday = false;
  for (let attempt = 1; attempt <= 2 && !capturedToday; attempt++) {
    try {
      const ok = await navigateViaAppMenu(page, "今日与目标");
      if (!ok) throw new Error("Today Hub menu item not found");
      await page.waitForSelector('.continuity-home', { timeout: 10000 });
      await page.waitForTimeout(900);
      await takeCleanScreenshot(page, "today-hub.png", manifest);
      capturedToday = true;
    } catch (err) {
      console.warn(`Today Hub attempt ${attempt} failed: ${err.message}`);
    }
  }
  if (!capturedToday) manifest.skipped.push("today-hub.png");

  // =========================================================================
  // 3. Mock Interview (模拟面试)
  // =========================================================================
  let capturedInterview = false;
  for (let attempt = 1; attempt <= 2 && !capturedInterview; attempt++) {
    try {
      markStart("mock-interview");
      const ok = await navigateViaAppMenu(page, "成长工坊");
      if (!ok) throw new Error("Growth studio menu item not found");
      await page.waitForTimeout(800);
      const interviewTab = page.locator('button:has-text("模拟面试")').first();
      if (await interviewTab.isVisible().catch(() => false)) {
        await smoothClick(page, interviewTab);
        await page.waitForTimeout(1000);
        await takeCleanScreenshot(page, "mock-interview.png", manifest);
        await page.waitForTimeout(3800);
        capturedInterview = true;
      } else {
        // Fallback: try AI 顾问 -> 直接进入模拟面试
        await navigateViaAppMenu(page, "AI 顾问");
        await page.waitForTimeout(700);
        const jumpBtn = page.locator('button:has-text("直接进入模拟面试"), [data-testid="workspace-guide-interview"]').first();
        if (await jumpBtn.isVisible().catch(() => false)) {
          await smoothClick(page, jumpBtn);
          await page.waitForTimeout(1000);
          await takeCleanScreenshot(page, "mock-interview.png", manifest);
          await page.waitForTimeout(3500);
          capturedInterview = true;
        } else {
          throw new Error("Mock interview UI not visible");
        }
      }
      markEnd("mock-interview");
    } catch (err) {
      markEnd("mock-interview");
      console.warn(`Mock interview attempt ${attempt} failed: ${err.message}`);
    }
  }
  if (!capturedInterview) manifest.skipped.push("mock-interview.png");

  // =========================================================================
  // 4. Atlas Commute Isochrone (3D 岗位地图 · 通勤等时圈, dark theme)
  // =========================================================================
  let capturedCommute = false;
  for (let attempt = 1; attempt <= 2 && !capturedCommute; attempt++) {
    try {
      const moonBtn = page.locator("button:has(svg.lucide-moon)").first();
      if (await moonBtn.isVisible().catch(() => false)) {
        await smoothClick(page, moonBtn);
        await page.waitForTimeout(350);
      }
      const ok = await navigateViaAppMenu(page, "岗位地图");
      if (!ok) throw new Error("Atlas menu item not found");
      await page.waitForSelector(".maplibregl-canvas", { timeout: 25000 });
      await page.waitForTimeout(1500);

      // Switch basemap to offline for reliable fast rendering
      const filterSettingsBtn = page.locator('button:has-text("筛选与设置")').first();
      if (await filterSettingsBtn.isVisible().catch(() => false)) {
        await filterSettingsBtn.click();
        await page.waitForTimeout(300);
        const mapConnBtn = page.locator(".atlas-top-actions summary").first();
        if (await mapConnBtn.isVisible().catch(() => false)) {
          await mapConnBtn.click();
          await page.waitForTimeout(200);
          const mapServiceBtn = page.locator('button:has-text("地图服务")').first();
          if (await mapServiceBtn.isVisible().catch(() => false)) {
            await mapServiceBtn.click();
            await page.waitForTimeout(200);
            const basemapSelect = page.locator(".atlas-basemap-select select").first();
            if (await basemapSelect.isVisible().catch(() => false)) {
              await basemapSelect.selectOption("offline");
              await page.waitForTimeout(300);
            }
          }
        }
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(250);
      }

      const domesticBtn = page.locator('.atlas-mode-switch button:has-text("国内")').first();
      if (await domesticBtn.isVisible().catch(() => false)) {
        await smoothClick(page, domesticBtn);
        await page.waitForTimeout(1200);
      }

      markStart("atlas-commute-isochrone");
      const geoBtn = page.locator(".atlas-map-geolocate-btn").first();
      if (await geoBtn.isVisible().catch(() => false)) {
        await smoothClick(page, geoBtn);
        await page.waitForTimeout(1400);
      }
      const commuteBtn = page.locator('.atlas-spatial-lens-bar button:has-text("通勤等时圈")').first();
      if (await commuteBtn.isVisible().catch(() => false)) {
        await smoothClick(page, commuteBtn);
        await page.waitForTimeout(1800);
        await takeCleanScreenshot(page, "atlas-commute-isochrone.png", manifest);
        await page.waitForTimeout(3200);
        capturedCommute = true;
      } else {
        throw new Error("Commute lens button not visible");
      }
      markEnd("atlas-commute-isochrone");
    } catch (err) {
      markEnd("atlas-commute-isochrone");
      console.warn(`Atlas commute attempt ${attempt} failed: ${err.message}`);
    }
  }
  if (!capturedCommute) manifest.skipped.push("atlas-commute-isochrone.png");

  const video = page.video();
  await ctx.close();

  if (video) {
    const rawVideoPath = await video.path();
    const targetVideoPath = path.join(outDir, "site-raw-capture.webm");
    fs.copyFileSync(rawVideoPath, targetVideoPath);
    manifest.rawVideo = "site-raw-capture.webm";
  }

  manifest.consoleErrorCount = consoleErrors.length;
  manifest.consoleErrors = consoleErrors.slice(0, 10);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log("Capture summary:", JSON.stringify(manifest, null, 2));

  await browser.close();
}

main().catch((err) => {
  console.error("Site showcase capture failed:", err);
  process.exit(1);
});
