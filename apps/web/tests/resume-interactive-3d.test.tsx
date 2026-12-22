import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { createDefaultResumeView, createDemoFactBase, projectResume } from "@better-me/core";

const css = registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://interactive-3d-fixture.invalid" });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ResumeTemplate } = await import("../src/components/ResumeTemplate.tsx");
const { ResumePreview } = await import("../src/components/ResumePreview.tsx");
const { extractPortfolioShowcaseItems } = await import("../src/lib/portfolio-links.ts");
const { exportInteractivePortfolioHtml } = await import("../src/lib/interactive-portfolio-export.ts");
const { capturePortfolioPreview } = await import("../server/portfolio-preview.ts");

let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await nextTurn();
    await nextTurn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(async () => {
  css.deregister();
  await dom.happyDOM.close();
  for (const [k, d] of descriptors) {
    if (d) Object.defineProperty(globalThis, k, d);
    else Reflect.deleteProperty(globalThis, k);
  }
});

test("ResumeTemplate tags targetRoles and prose competencies separately while keeping short tags non-prose", async () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  factBase.profile.targetRoles = [{ zh: "C# 软件工程师", en: "C# Software Engineer" }];
  factBase.profile.traits = [
    "具备智能制造软件开发经验，参与半导体客户 RCS、WMS/WCS 自动化系统研发。",
    "后端开发：精通 C# / ASP.NET Core，熟练掌握 ABP vNext 与 OpenIddict。",
  ];
  const view = createDefaultResumeView(factBase);
  view.locale = "zh";
  const projected = projectResume(factBase, view);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(h(ResumeTemplate, { resume: projected, templateId: "ivory-executive" })));
  const rolesSection = host.querySelector('[data-summary-part="target-roles"]');
  const traitsSection = host.querySelector('[data-summary-part="traits"]');
  assert.ok(rolesSection, "target-roles marker present");
  assert.ok(traitsSection, "traits marker present");
  assert.equal(rolesSection.querySelector("ul.resume-keywords")?.getAttribute("data-prose"), null);
  assert.equal(traitsSection.querySelector("ul.resume-keywords")?.getAttribute("data-prose"), "true");

  // Short tags should remain non-prose
  const shortResume = { ...projected, profile: { ...projected.profile, traits: ["系统架构", "高并发", "团队协作"] } };
  await flush(() => root!.render(h(ResumeTemplate, { resume: shortResume, templateId: "ivory-executive" })));
  assert.equal(host.querySelector('[data-summary-part="traits"] ul.resume-keywords')?.getAttribute("data-prose"), null);
});

test("extractPortfolioShowcaseItems extracts and deduplicates safe URLs and strips unsafe schemes", () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  for (const exp of factBase.experiences) delete exp.url;
  factBase.profile.links = [
    { label: "GitHub", url: "https://github.com/better-me/rcs-core" },
    { label: "Figma Design", url: "https://www.figma.com/file/abc123/Design-System" },
    { label: "Evil JS", url: "javascript:alert(1)" },
    { label: "Mail", url: "mailto:dev@example.com" },
  ];
  factBase.experiences[0]!.url = "https://github.com/better-me/rcs-core/";
  factBase.experiences[0]!.projectName = { zh: "RCS 调度核心", en: "RCS Core" };
  const view = createDefaultResumeView(factBase);
  const projected = projectResume(factBase, view);

  const items = extractPortfolioShowcaseItems(projected);
  assert.equal(items.length, 2, "deduplicates trailing-slash duplicate and drops mailto/javascript");
  assert.equal(items[0]!.platform, "github");
  assert.equal(items[0]!.iframeLikelyBlocked, true);
  assert.equal(items[0]!.title, "RCS 调度核心", "enriches profile link with experience project metadata");
  assert.equal(items[1]!.platform, "figma");
});

test("ResumePreview switches to 3D Interactive mode, filters experiences by skill keycap, and shows sample demo toggle when empty", async () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  factBase.profile.links = [];
  for (const exp of factBase.experiences) delete exp.url;
  const view = createDefaultResumeView(factBase);
  view.locale = "zh";
  const projected = projectResume(factBase, view);
  const before = JSON.stringify(projected);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(ResumePreview, { resume: projected, view, factBase }),
      ),
    ),
  );

  const interactiveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "3D 交互");
  assert.ok(interactiveBtn, "3D 交互 tab exists");
  await flush(() => interactiveBtn.click());
  // Wait for lazy chunk resolution
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });

  assert.ok(host.querySelector(".bm-stage3d"), "3D stage rendered");
  assert.ok(host.querySelector(".bm-hero3d-name")?.textContent?.trim(), "3D hero card displays candidate name");

  // Sample gallery demo toggle appears when 0 links exist
  const demoBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("体验示例展台"));
  assert.ok(demoBtn, "empty state offers read-only sample showcase toggle");
  await flush(() => demoBtn.click());
  assert.equal(host.querySelectorAll(".bm-pf-card").length, 2, "sample showcase renders 2 preview cards");
  assert.ok(host.querySelector(".bm-pf-demo-banner"), "demo banner clearly warns it is preview-only");

  // Toggle skill keycap cross-filtering
  const keycap = host.querySelector<HTMLButtonElement>("button.bm-s3-keycap");
  assert.ok(keycap, "renders tactile skill keycap");
  await flush(() => keycap.click());
  assert.equal(keycap.getAttribute("aria-pressed"), "true");

  assert.equal(JSON.stringify(projected), before, "3D stage never mutates resume facts");
});

test("capturePortfolioPreview blocks loopback, metadata, file, and non-standard port URLs before launching Chrome", async () => {
  const blockedUrls = [
    "http://127.0.0.1/secret",
    "http://localhost/admin",
    "http://169.254.169.254/latest/meta-data/",
    "file:///etc/passwd",
    "https://example.com:8443/custom-port",
    "javascript:alert(1)",
  ];
  for (const url of blockedUrls) {
    const res = await capturePortfolioPreview(url, { executablePath: null });
    assert.equal(res.ok, false, `must reject ${url}`);
    assert.ok(res.code === "ssrf_blocked" || res.code === "invalid_url", `unexpected code ${res.code} for ${url}`);
  }
});

test("exportInteractivePortfolioHtml embeds validated raster snapshots and strips SVG/JS snapshot payloads", () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  factBase.profile.links = [
    { label: "Live Portfolio", url: "https://example.com/portfolio" },
    { label: "SVG Attack", url: "https://example.com/evil" },
  ];
  const view = createDefaultResumeView(factBase);
  const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const evilSvg = "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+";

  const html = exportInteractivePortfolioHtml({
    factBase,
    view,
    locale: "zh",
    stageTheme: "obsidian",
    snapshots: {
      "https://example.com/portfolio": { dataUrl: validPng, width: 2880, height: 1800, source: "capture" },
      "https://example.com/evil": { dataUrl: evilSvg, width: 100, height: 100, source: "upload" },
    },
  });

  assert.ok(html.includes(validPng), "valid PNG snapshot is embedded");
  assert.equal(html.includes("image/svg+xml"), false, "SVG data URL snapshot is rejected");
  assert.ok(html.includes('id="hero-card"'), "3D hero card present in export");
  assert.ok(html.includes('id="portfolio-grid"'), "portfolio showcase grid present in export");
  assert.ok(html.includes('data-theme="dark"'), "obsidian stage theme reflected in export");
});

test("ResumeInteractiveStage3D defaults to auto theme following BetterMe polarity and active resume accent", async () => {
  const { default: ResumeInteractiveStage3D } = await import("../src/components/ResumeInteractiveStage3D.tsx");
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  const view = createDefaultResumeView(factBase);
  view.locale = "zh";
  view.templateId = "swiss-grid";
  view.layout = { accentColor: "#d13123" };
  const projected = projectResume(factBase, view);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { key: "light", initialPreferences: { locale: "zh", theme: "light" } },
        h(ResumeInteractiveStage3D, { resume: projected, view, factBase }),
      ),
    ),
  );
  const lightStage = host.querySelector<HTMLElement>(".bm-stage3d");
  assert.equal(lightStage?.getAttribute("data-appearance"), "light");
  assert.equal(lightStage?.getAttribute("data-stage-theme"), "auto-light");
  assert.equal(lightStage?.style.getPropertyValue("--s3-accent"), "#d13123");

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { key: "dark", initialPreferences: { locale: "zh", theme: "dark" } },
        h(ResumeInteractiveStage3D, { resume: projected, view, factBase }),
      ),
    ),
  );
  const darkStage = host.querySelector<HTMLElement>(".bm-stage3d");
  assert.equal(darkStage?.getAttribute("data-appearance"), "dark");
  assert.equal(darkStage?.getAttribute("data-stage-theme"), "auto-dark");
  assert.ok(darkStage?.style.getPropertyValue("--s3-accent"), "dark stage sets lifted accent");
});

test("PortfolioShowcaseCard3D blocks broken iframes on GitHub and auto-switches to snapshot when newly captured", async () => {
  const { PortfolioShowcaseCard3D } = await import("../src/components/PortfolioShowcaseCard3D.tsx");
  const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  const githubItem = {
    id: "gh-1",
    url: "https://github.com/example/repo",
    hostname: "github.com",
    displayPath: "/example/repo",
    title: "Example Repo",
    platform: "github" as const,
    source: "experience" as const,
    techStack: ["TypeScript"],
    highlights: ["Core engine"],
    iframeLikelyBlocked: true,
  };
  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(PortfolioShowcaseCard3D, {
          item: githubItem,
          locale: "zh",
          onCapture: () => {},
          onUploadCover: () => {},
          onClearCover: () => {},
          onOpenLightbox: () => {},
        }),
      ),
    ),
  );
  assert.equal(host.querySelector("iframe"), null, "blocked host renders no iframe");
  assert.equal(
    [...host.querySelectorAll("button")].some((b) => b.textContent?.includes("实时预览")),
    false,
    "blocked host hides broken live preview toggle",
  );

  // Non-blocked host: switch to live iframe, then receive a new snapshot -> must switch back to <img>
  const webItem = { ...githubItem, id: "web-1", url: "https://linear.app", hostname: "linear.app", platform: "vercel" as const, iframeLikelyBlocked: false };
  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(PortfolioShowcaseCard3D, {
          item: webItem,
          locale: "zh",
          onCapture: () => {},
          onUploadCover: () => {},
          onClearCover: () => {},
          onOpenLightbox: () => {},
        }),
      ),
    ),
  );
  const liveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("实时预览"));
  assert.ok(liveBtn, "non-blocked host offers live preview toggle");
  await flush(() => liveBtn.click());
  assert.ok(host.querySelector("iframe"), "live preview mounts iframe");

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(PortfolioShowcaseCard3D, {
          item: webItem,
          snapshot: { dataUrl: validPng, width: 2880, height: 1800, capturedAt: "2026-12-22T00:00:00Z", source: "capture" },
          locale: "zh",
          onCapture: () => {},
          onUploadCover: () => {},
          onClearCover: () => {},
          onOpenLightbox: () => {},
        }),
      ),
    ),
  );
  assert.equal(host.querySelector("iframe"), null, "newly captured snapshot exits live iframe mode");
  assert.ok(host.querySelector("img.bm-pf-snapshot-img"), "newly captured snapshot renders cleanly");
});
