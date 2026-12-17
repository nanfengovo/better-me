import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";

test("Agent chat, pane switch and sidebar controls remain reachable in a narrow window and with the keyboard up", { timeout: 60_000 }, async () => {
  const sheets = await Promise.all([
    "components/agent-task-workspace.css", "components/advisor-compact.css",
    "components/agent-sidebar.css", "components/agent-runs/run-launcher.css", "styles/global-mobile.css",
  ].map(file => readFile(new URL("../src/" + file, import.meta.url), "utf8")));
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome", headless: true });
  try {
    const page = await browser.newPage({ hasTouch: true });
    await page.route("**/*", route => route.abort());
    page.setDefaultTimeout(2500);
    const style = `<style>
      *{box-sizing:border-box}body{margin:0}
      .column{display:flex;flex-direction:column;min-height:0;overflow:hidden;flex:1}
      .fixed-row{flex:none}textarea{display:block;width:100%}
      ${sheets.join("\n")}
    </style>`;
    for (const [width, height, windowWidth, available] of [[320, 640, 320, 440], [844, 390, 816, 180], [1366, 768, 480, 504]] as const) {
      await page.setViewportSize({ width, height });
      await page.setContent(`<!doctype html>${style}<div style="width:${windowWidth}px;height:${available}px">
        <div class="advisor-workspace"><div style="display:contents">
          <header class="advisor-navigation advisor-navigation-compact"><div class="advisor-context">
            <span class="advisor-target"><span>Global career advisor</span></span>
            <button>执行透视</button><button>记忆星云</button><button>定制简历</button><button>配置模型</button>
          </div></header>
          <section class="advisor-job-panel column"><nav class="advisor-pane-switch"><button>资料</button><button>结果</button></nav>
            <div class="advisor-panes column" data-dual="true" data-pane="material" style="--advisor-left:50%">
              <div class="column">
                <div class="advisor-chat-header fixed-row" style="height:100px">会话操作</div>
                <div class="advisor-chat-body column"><div class="column">
                  <div class="advisor-chat-thread" style="flex:1;overflow:auto">历史消息</div>
                  <div class="advisor-chat-composer fixed-row" style="height:180px;padding-top:64px">
                    <textarea aria-label="草稿"></textarea><button>发送</button>
                  </div>
                </div></div>
              </div>
              <div class="column">分析结果</div>
            </div>
          </section>
        </div></div></div>`);
      assert.equal(await page.getByText("分析结果").isVisible(), windowWidth >= 720, "layout follows window width");
      await page.getByLabel("草稿").fill("offline");
      await page.getByRole("button", { name: "发送" }).click();
      assert.ok(await page.locator(".advisor-chat-thread").evaluate(el => el.clientHeight >= 90));
      assert.ok(await page.locator(".advisor-workspace").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }

    await page.setViewportSize({ width: 320, height: 640 });
    await page.setContent(`<!doctype html><html data-keyboard-open style="--bm-viewport-height:320px"><head>${style}</head>
      <body><div class="agent-layout is-agent-open" data-desktop-page="agent">
        <aside class="agent-sidebar" role="dialog">
          <header class="agent-sidebar-header"><div class="agent-sidebar-brand"><strong>BetterMe Agent</strong></div>
            <div class="agent-sidebar-header-actions">
              ${["执行透视", "3D 工位", "记忆星云"].map(label => `<button type="button" class="bm-run-trigger is-side" aria-label="${label}"><span>${label}</span></button>`).join("")}
              <button type="button">?</button><button type="button">收起</button>
            </div>
          </header>
          <div class="agent-sidebar-work"><div class="agent-companion-panel column">
            <div class="agent-companion-chat">
              <div class="fixed-row" style="height:165px">工作流</div>
              <div class="agent-companion-chat-thread">对话记录</div>
              <div class="fixed-row"><textarea aria-label="草稿"></textarea><button>发送</button></div>
            </div>
          </div></div>
        </aside>
      </div></body></html>`);
    const sidebar = page.getByRole("dialog");
    assert.equal((await sidebar.boundingBox())?.height, 320);
    const close = page.getByRole("button", { name: "收起" });
    assert.ok(await close.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
    await page.getByLabel("草稿").fill("offline");
    const send = page.getByRole("button", { name: "发送" });
    await send.click();
    assert.ok(await send.evaluate(el => Math.round(el.getBoundingClientRect().bottom) <= 320));
    await close.click();
  } finally { await browser.close(); }
});
