import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { chromium } from "playwright-core";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Render the real controls without mounting effects, account reads or model calls.
const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
Object.assign(globalThis, { React });
const { UiPreferencesProvider, parseUiPreferences } = await import("../src/lib/ui-preferences");
const { AdvisorJobSetupPane } = await import("../src/components/agent-workspace/AdvisorJobSetupPane");
const { KnowledgeHubWorkspace } = await import("../src/components/KnowledgeHubWorkspace");
hooks.deregister();

function setupPage(description = "") {
  const noop = () => undefined;
  return renderToStaticMarkup(
    <UiPreferencesProvider initialPreferences={parseUiPreferences(null)}>
      <div className="advisor-workspace">
        <section className="advisor-job-panel flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="advisor-panes flex flex-1 min-h-0 overflow-hidden" data-setup-single="true" data-dual="false">
            <div className="flex flex-col min-h-0 overflow-hidden">
              <AdvisorJobSetupPane
                t={zh => zh} isDark={false} isEditingJob={false} currentJob={null} resume={null} hasMessagesOrRefs={false}
                inputTitle="" inputCompany="" inputSalary="" inputLocation="" inputDescription={description}
                linkInputValue="" isLinkInputOpen isExtractingLink={false} extractingStepMessage={null}
                intakeResumeConsent={false} taskRuntimeLabel="" linkError={null} linkSuccessNotice={null}
                browserReadingAvailable setupSummaryOpen={false} loading={false} evidencePanel={null}
                jdTextarea={<textarea rows={4} className="advisor-jd-textarea" defaultValue={description} />}
                linkTextarea={<textarea rows={2} className="advisor-link-textarea" />}
                onEnterGlobalAdvisor={noop} onCancelJobEdit={noop} onSelectTask={noop} onLoadQuickSample={noop}
                onChangeTitle={noop} onChangeCompany={noop} onChangeSalary={noop} onChangeLocation={noop}
                onAutoExtractFromDescription={noop} onToggleSetupSummary={noop} onPasteClipboard={noop}
                onExtractLink={noop} onToggleIntakeResumeConsent={noop} onResumeMetadata={noop}
                onPauseMetadataTask={noop} onPasteClipboardAndExtract={noop} onSubmitJobSetup={noop}
              />
            </div>
          </div>
        </section>
      </div>
      <KnowledgeHubWorkspace onOpenProjectUnderstanding={noop} onOpenGrowthMaterials={noop} />
    </UiPreferencesProvider>,
  );
}

test("job setup and evidence controls reflow inside the actual window, not just the viewport", { timeout: 90_000 }, async () => {
  const sheets = await Promise.all([
    "design-system/primitives-buttons.css", "design-system/primitives-surfaces.css", "components/agent-task-workspace.css",
    "components/requirement-evidence.css", "components/advisor-compact.css", "components/knowledge-hub.css",
  ].map(file => readFile(new URL("../src/" + file, import.meta.url), "utf8")));
  const content = setupPage();
  const withDescription = setupPage("JD");
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome", headless: true });
  try {
    const page = await browser.newPage({ hasTouch: true, reducedMotion: "reduce" });
    await page.route("**/*", route => route.abort());
    page.setDefaultTimeout(4000);
    for (const [width, height, pane, available] of [
      [320, 640, 320, 510], [390, 844, 390, 700], [844, 390, 816, 180], [1366, 768, 480, 504],
      [1440, 900, 1280, 760], [2560, 1440, 2250, 1180],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.setContent(`<!doctype html><style>
        *{box-sizing:border-box}body{margin:0}.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1}
        .min-h-0{min-height:0}.overflow-hidden{overflow:hidden}.overflow-y-auto{overflow-y:auto}.shrink-0{flex:none}
        ${sheets.join("\n")}
        main{width:${pane}px;height:${available}px}main[data-view="job"] .knowledge-hub-workspace,
        main[data-view="hub"] .advisor-workspace{display:none}
      </style><main data-view="job">${content}</main>`);
      const editor = page.locator(".advisor-jd-textarea");
      await editor.fill("JD");
      const editorBox = await editor.boundingBox();
      const actions = await page.locator(".advisor-factbase-banner").boundingBox();
      assert.ok(editorBox && actions);
      assert.ok(pane >= 1200 ? actions.x > editorBox.x + editorBox.width : actions.y > editorBox.y, "editor comes first");
      if (pane > 1800) assert.ok(editorBox.height > 400 && editorBox.width > 1150);
      // Re-render the populated state: the quick actions disappear, but the
      // details row must not collapse to its borders above the fixed footer.
      await page.locator("main").evaluate((el, markup) => { el.innerHTML = markup; }, withDescription);
      const details = page.locator(".advisor-job-options");
      assert.ok((await details.boundingBox())!.height >= 44, `collapsed job fields at ${pane}px`);
      await details.locator(":scope > summary").click();
      await page.locator(".advisor-meta-input").last().fill("上海");
      assert.ok(await page.locator(".advisor-setup-body").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await page.locator(".advisor-setup-footer button").click();
      await page.locator("main").evaluate(el => { el.dataset.view = "hub"; });
      const hub = page.locator(".knowledge-hub-workspace");
      assert.ok(await hub.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `hub overflow at ${pane}px`);
      const tabs = hub.locator(".bm-segmented-item");
      await tabs.nth(1).click();
      await hub.locator(".knowledge-hub-quick-links button").first().click();
      const stats = await hub.locator(".knowledge-hub-stat").evaluateAll(items => items.map(el => el.getBoundingClientRect().top));
      assert.equal(stats.length, 3);
      assert.equal(new Set(stats).size, 1);
      if (pane <= 480) assert.ok(await tabs.evaluateAll(items => items.every(el => el.getBoundingClientRect().height >= 44)));
      if (pane > 1800) assert.ok((await hub.locator(".knowledge-hub-topbar").boundingBox())!.width > 1600);
    }
  } finally {
    await browser.close();
  }
});
