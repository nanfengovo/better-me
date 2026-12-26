/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import type { ProgramUiBlock } from "@better-me/agent-contracts";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "https://reply-ui-fixture.invalid/" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { AgentMarkdownRenderer } = await import("../src/components/AgentMarkdownRenderer");
const { ReplyDocumentBlock } = await import("../src/components/agent-workspace/ReplyDocumentBlock");
const { LiveStreamingReplyPreview } = await import("../src/components/agent-workspace/LiveStreamingReplyPreview");
const { summarizeA2uiPending } = await import("../src/components/agent-workspace/AgentA2ui");
const {
  clearReplyBlockStateMemoryForTests,
  loadReplyBlockStates,
  saveReplyBlockState,
} = await import("../src/lib/reply-block-state");

test.afterEach(() => {
  dom.localStorage.clear();
  clearReplyBlockStateMemoryForTests();
});

test("streaming bm-ui and provisional closed blocks stay strictly non-interactive; invalid closed blocks degrade in isolation", () => {
  const streamingMd = `前文分析如下。\n\n\`\`\`bm-ui\n{"kind":"comparison","title":"Offer 对比","rows":[{"label":"A"`;
  const streamingHtml = renderToStaticMarkup(<AgentMarkdownRenderer content={streamingMd} replyId="r-stream" isDark={false} />);
  assert.match(streamingHtml, /data-block-status="streaming"/);
  assert.match(streamingHtml, /Offer 对比/);
  assert.doesNotMatch(streamingHtml, /<button|<input/);

  const closedCalc = JSON.stringify({
    kind: "calculator",
    title: "未校验计算器",
    inputs: [{ id: "x", label: "基数", min: 1, max: 10, defaultValue: 5 }],
    outputs: [{ label: "结果", formula: "x * 2" }],
    actionPromptTemplate: "按 {{x}} 继续",
  });
  const provisionalHtml = renderToStaticMarkup(
    <AgentMarkdownRenderer
      content={`\`\`\`bm-ui\n${closedCalc}\n\`\`\``}
      replyId="r-prov"
      isDark={false}
      verificationState="provisional"
    />,
  );
  assert.match(provisionalHtml, /data-block-status="provisional"/);
  assert.match(provisionalHtml, /预览中 · 待 Host 校验/);
  assert.doesNotMatch(provisionalHtml, /<button|<input/);

  const failedHtml = renderToStaticMarkup(
    <AgentMarkdownRenderer
      content={`\`\`\`bm-ui\n${closedCalc}\n\`\`\``}
      replyId="r-fail"
      isDark={false}
      verificationState="failed"
    />,
  );
  assert.match(failedHtml, /data-block-status="failed"/);
  assert.doesNotMatch(failedHtml, /<button|<input/);

  const mixedMd = [
    "核心结论保留。",
    "",
    "```bm-ui",
    "{ invalid json",
    "```",
    "",
    "```bm-ui",
    JSON.stringify({
      kind: "timeline",
      title: "求职节奏",
      items: [
        { period: "W1", title: "定稿简历", status: "done", detail: "完成证据核验" },
        { period: "W2", title: "投递首批目标", status: "active" },
      ],
    }),
    "```",
  ].join("\n");
  const mixedHtml = renderToStaticMarkup(<AgentMarkdownRenderer content={mixedMd} replyId="r-mixed" isDark />);
  assert.match(mixedHtml, /核心结论保留/);
  assert.match(mixedHtml, /data-block-status="degraded"/);
  assert.match(mixedHtml, /data-block-status="ready"/);
  assert.match(mixedHtml, /求职节奏/);
  assert.match(mixedHtml, /定稿简历/);
});

test("model-supplied identical blockIds never collide across replies or accounts", async () => {
  const scopeKey = "ws-iso";
  const sharedCalc = JSON.stringify({
    blockId: "shared-calc",
    kind: "calculator",
    title: "隔离计算器",
    inputs: [{ id: "n", label: "系数", min: 1, max: 10, step: 1, defaultValue: 3 }],
    outputs: [{ label: "结果", formula: "n * 1", precision: 0 }],
  });
  const md = `\`\`\`bm-ui\n${sharedCalc}\n\`\`\``;
  const container = document.createElement("div");
  document.body.append(container);
  let root = createRoot(container);
  try {
    await React.act(async () => {
      root.render(
        <div>
          <div data-testid="reply-one">
            <AgentMarkdownRenderer content={md} replyId="msg-1" scopeKey={scopeKey} isDark={false} />
          </div>
          <div data-testid="reply-two">
            <AgentMarkdownRenderer content={md} replyId="msg-2" scopeKey={scopeKey} isDark={false} />
          </div>
        </div>,
      );
    });
    const firstBlock = container.querySelector('[data-testid="reply-one"] [data-testid="reply-ui-block"]')!;
    const secondBlock = container.querySelector('[data-testid="reply-two"] [data-testid="reply-ui-block"]')!;
    const firstId = firstBlock.getAttribute("data-block-id")!;
    const secondId = secondBlock.getAttribute("data-block-id")!;
    assert.notEqual(firstId, secondId);
    assert.match(firstId, /msg-1:ui:0:v1_0/);
    assert.match(secondId, /msg-2:ui:0:v1_0/);

    saveReplyBlockState(scopeKey, firstId, { inputs: { n: 9 } });
    await React.act(async () => root.unmount());
    root = createRoot(container);
    await React.act(async () => {
      root.render(
        <div>
          <div data-testid="reply-one">
            <AgentMarkdownRenderer content={md} replyId="msg-1" scopeKey={scopeKey} isDark={false} />
          </div>
          <div data-testid="reply-two">
            <AgentMarkdownRenderer content={md} replyId="msg-2" scopeKey={scopeKey} isDark={false} />
          </div>
        </div>,
      );
    });
    assert.equal(
      container.querySelector('[data-testid="reply-one"] .bm-rui-output-value')?.textContent,
      "9",
    );
    assert.equal(
      container.querySelector('[data-testid="reply-two"] .bm-rui-output-value')?.textContent,
      "3",
    );

    // Account-level isolation
    saveReplyBlockState(scopeKey, firstId, { inputs: { n: 7 } }, "principal-A");
    saveReplyBlockState(scopeKey, firstId, { inputs: { n: 2 } }, "principal-B");
    assert.deepEqual(loadReplyBlockStates(scopeKey, "principal-A").blocks[firstId]?.inputs, { n: 7 });
    assert.deepEqual(loadReplyBlockStates(scopeKey, "principal-B").blocks[firstId]?.inputs, { n: 2 });
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
  }
});

test("comparison sorting, calculator local formula state, and persistence survive remount", async () => {
  const scopeKey = "ws-persist";
  const compCode = JSON.stringify({
    kind: "comparison",
    title: "方案对比",
    columns: [{ key: "pay", label: "总包", align: "right" }],
    rows: [
      { id: "a", label: "A 公司", values: { pay: 50 }, prompt: "分析 A 公司风险" },
      { id: "b", label: "B 公司", values: { pay: 65 }, highlight: true, badge: "推荐" },
    ],
  });
  const calcCode = JSON.stringify({
    kind: "calculator",
    title: "年包推演",
    inputs: [
      { id: "monthly", label: "月薪", min: 20, max: 80, step: 1, defaultValue: 30, unit: "k" },
      { id: "months", label: "薪数", min: 12, max: 20, step: 1, defaultValue: 14, unit: "个月" },
    ],
    outputs: [
      { label: "年总包", formula: "monthly * months", unit: "k", precision: 0, highlight: true },
    ],
    actionPromptTemplate: "按月薪 {{monthly}}k、{{months}} 个月帮我评估税后与性价比",
  });

  const prompted: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  let root = createRoot(container);
  try {
    await React.act(async () => {
      root.render(
        <div>
          <ReplyDocumentBlock
            blockId="b-comp:ui:0:v1_0"
            code={compCode}
            closed
            isDark={false}
            scopeKey={scopeKey}
            onQuickPrompt={(p) => prompted.push(p)}
          />
          <ReplyDocumentBlock
            blockId="b-calc:ui:1:v1_0"
            code={calcCode}
            closed
            isDark={false}
            scopeKey={scopeKey}
            onQuickPrompt={(p) => prompted.push(p)}
          />
        </div>,
      );
    });

    const deepBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("深入此项"));
    assert.ok(deepBtn);
    await React.act(async () => deepBtn.click());
    assert.deepEqual(prompted, ["分析 A 公司风险"]);

    assert.match(container.textContent ?? "", /420k/);
    saveReplyBlockState(scopeKey, "b-calc:ui:1:v1_0", { inputs: { monthly: 40, months: 16 } });
    await React.act(async () => root.unmount());

    root = createRoot(container);
    await React.act(async () => {
      root.render(
        <ReplyDocumentBlock
          blockId="b-calc:ui:1:v1_0"
          code={calcCode}
          closed
          isDark={false}
          scopeKey={scopeKey}
          onQuickPrompt={(p) => prompted.push(p)}
        />,
      );
    });
    assert.match(container.textContent ?? "", /640k/);
    assert.deepEqual(loadReplyBlockStates(scopeKey).blocks["b-calc:ui:1:v1_0"]?.inputs, { monthly: 40, months: 16 });
    const continueBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("按当前参数继续分析"),
    );
    assert.ok(continueBtn);
    await React.act(async () => continueBtn.click());
    assert.equal(prompted.at(-1), "按月薪 40k、16 个月帮我评估税后与性价比");
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
  }
});

test("signed charts preserve negative values accurately below the zero baseline", () => {
  const signedSeries = [
    { name: "现金流", data: [{ label: "Q1", value: -10 }, { label: "Q2", value: 0 }, { label: "Q3", value: 20 }] },
  ];

  // Line chart
  const lineHtml = renderToStaticMarkup(
    <ReplyDocumentBlock
      blockId="signed-line:ui:0:v1_0"
      code={JSON.stringify({ kind: "chart", title: "现金流变化", chartType: "line", series: signedSeries })}
      closed
      isDark={false}
    />,
  );
  const lineWin = new Window();
  lineWin.document.body.innerHTML = lineHtml;
  assert.ok(lineWin.document.querySelector('[data-zero-line="true"]'));
  const negCy = Number(lineWin.document.querySelector('circle[data-value="-10"]')?.getAttribute("cy"));
  const zeroCy = Number(lineWin.document.querySelector('circle[data-value="0"]')?.getAttribute("cy"));
  const posCy = Number(lineWin.document.querySelector('circle[data-value="20"]')?.getAttribute("cy"));
  assert.ok(negCy > zeroCy && zeroCy > posCy, `expected negCy(${negCy}) > zeroCy(${zeroCy}) > posCy(${posCy})`);
  void lineWin.happyDOM.close();

  // Bar chart
  const barHtml = renderToStaticMarkup(
    <ReplyDocumentBlock
      blockId="signed-bar:ui:0:v1_0"
      code={JSON.stringify({ kind: "chart", title: "月度盈亏", chartType: "bar", series: signedSeries })}
      closed
      isDark
    />,
  );
  const barWin = new Window();
  barWin.document.body.innerHTML = barHtml;
  assert.ok(barWin.document.querySelector('[data-zero-line="true"]'));
  const negRect = barWin.document.querySelector('rect[data-sign="negative"]');
  const zeroRect = barWin.document.querySelector('rect[data-sign="zero"]');
  const posRect = barWin.document.querySelector('rect[data-sign="positive"]');
  assert.ok(negRect && zeroRect && posRect);
  assert.ok(Number(negRect.getAttribute("height")) > Number(zeroRect.getAttribute("height")));
  assert.ok(Number(negRect.getAttribute("y")) > Number(posRect.getAttribute("y")));
  void barWin.happyDOM.close();

  // Donut with negative values switches to signed bar chart with notice
  const donutHtml = renderToStaticMarkup(
    <ReplyDocumentBlock
      blockId="signed-donut:ui:0:v1_0"
      code={JSON.stringify({ kind: "chart", title: "含负值环形图", chartType: "donut", series: signedSeries })}
      closed
      isDark={false}
    />,
  );
  assert.match(donutHtml, /含负值，已切换为有符号柱状图/);
  assert.match(donutHtml, /data-sign="negative"/);
});

test("chart block renders interactive SVG across types and summarizeA2uiPending extracts readable items", () => {
  for (const chartType of ["bar", "radar", "line", "donut"] as const) {
    const code = JSON.stringify({
      kind: "chart",
      title: `测试${chartType}`,
      chartType,
      unit: "k",
      series: [{ name: "方案一", data: [{ label: "北京", value: 40 }, { label: "上海", value: 45 }, { label: "杭州", value: 38 }] }],
    });
    const html = renderToStaticMarkup(<ReplyDocumentBlock blockId={`c-${chartType}:ui:0:v1_0`} code={code} closed isDark />);
    assert.match(html, /<svg/);
    assert.match(html, /导出高清图/);
    assert.match(html, /data-risk-tier="local_only"/);
  }

  const summary = summarizeA2uiPending(
    {
      replyId: "a1",
      actionIndex: 0,
      messages: [
        {
          version: "1.0",
          action: {
            surfaceId: "form",
            sourceComponentId: "submit",
            name: "save_preferences",
            timestamp: "2026-12-22T10:00:00.000Z",
            context: { city: "上海" },
          },
        },
      ],
      a2uiRendererCapabilities: { "1.0": { supportedCatalogIds: ["https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"] } },
      a2uiRendererDataModel: { version: "1.0", surfaces: { form: { targetRole: "后端架构师" } } },
    },
    (zh) => zh,
  );
  assert.deepEqual(summary, [
    { label: "操作", value: "save_preferences" },
    { label: "city", value: "上海" },
    { label: "targetRole", value: "后端架构师" },
  ]);
});

test("incomplete charts distinguish 0, missing, and N/A without fabricating zero trends", () => {
  const incompleteSeries = [
    {
      name: "A",
      data: [
        { label: "Q1", value: 10 },
        { label: "Q2", value: null, status: "missing" },
        { label: "Q3", value: 20 },
      ],
    },
    {
      name: "B",
      data: [
        { label: "Q1", value: null, status: "na" },
        { label: "Q2", value: 0 },
        { label: "Q3", value: 15 },
      ],
    },
  ];

  // Line chart splits segments across missing points and never emits data-value="0" for A
  const lineHtml = renderToStaticMarkup(
    <ReplyDocumentBlock
      blockId="miss-line:ui:0:v1_0"
      code={JSON.stringify({ kind: "chart", title: "不完整折线", chartType: "line", series: incompleteSeries })}
      closed
      isDark={false}
    />,
  );
  const lineWin = new Window();
  lineWin.document.body.innerHTML = lineHtml;
  const groupA = lineWin.document.querySelector('[data-series-name="A"]');
  const groupB = lineWin.document.querySelector('[data-series-name="B"]');
  assert.ok(groupA && groupB);
  assert.equal(groupA.getAttribute("data-missing-points"), "1");
  assert.equal(groupA.querySelectorAll("circle").length, 2, "series A must skip Q2 missing point");
  assert.equal(groupA.querySelector('circle[data-value="0"]'), null, "series A must not synthesize 0");
  assert.equal(groupA.querySelectorAll("polyline").length, 0, "single isolated points on either side of a gap must not connect");
  assert.equal(groupB.querySelectorAll('circle[data-value="0"]').length, 1, "series B must keep real numeric 0");
  assert.equal(groupB.querySelectorAll("polyline").length, 1, "series B connects contiguous Q2->Q3");
  assert.ok(lineWin.document.querySelector('[data-value-state="na"]'));
  assert.ok(lineWin.document.querySelector('[data-value-state="value"]'));
  void lineWin.happyDOM.close();

  // Bar chart distinguishes missing / N/A from real 0 bar
  const barHtml = renderToStaticMarkup(
    <ReplyDocumentBlock
      blockId="miss-bar:ui:0:v1_0"
      code={JSON.stringify({ kind: "chart", title: "不完整柱状图", chartType: "bar", series: incompleteSeries })}
      closed
      isDark
    />,
  );
  const barWin = new Window();
  barWin.document.body.innerHTML = barHtml;
  assert.ok(barWin.document.querySelector('[data-missing-bar="missing"]'));
  assert.ok(barWin.document.querySelector('[data-missing-bar="na"]'));
  assert.equal(barWin.document.querySelectorAll('rect[data-sign="zero"]').length, 1, "only real 0 gets a zero bar");
  assert.match(barHtml, /缺失或不适用项已留空标注/);
  void barWin.happyDOM.close();

  // Out-of-range calculator degrades instead of computing 198
  const badCalcHtml = renderToStaticMarkup(
    <ReplyDocumentBlock
      blockId="bad-calc:ui:0:v1_0"
      code={JSON.stringify({
        kind: "calculator",
        title: "越界计算器",
        inputs: [{ id: "x", label: "系数", min: 0, max: 10, defaultValue: 99 }],
        outputs: [{ label: "结果", formula: "x * 2" }],
      })}
      closed
      isDark={false}
    />,
  );
  assert.match(badCalcHtml, /data-block-status="degraded"/);
  assert.doesNotMatch(badCalcHtml, /198/);
});

test("companion and advisor keep the prose but withhold raw bm-ui until a Host receipt", () => {
  const previewState = {
    status: "running" as const,
    streamingPreviewText: '分析如下：\n\n```bm-ui\n{"kind":"comparison","title":"Offer 对比","rows":[{"label":"A"',
    previewHasText: true,
    provisionalProse: true,
    steps: [],
  } as unknown as Parameters<typeof LiveStreamingReplyPreview>[0]["state"];
  const t = (zh: string) => zh;

  for (const variant of ["companion", "advisor"] as const) for (const provisionalProse of [true, false]) {
    const html = renderToStaticMarkup(
      <LiveStreamingReplyPreview variant={variant} state={{ ...previewState, provisionalProse }} isDark={false} t={t} />,
    );
    assert.match(
      html,
      variant === "companion" ? /data-testid="agent-companion-live-stream"/ : /data-testid="advisor-live-reply"/,
    );
    assert.match(html, /分析如下：/);
    assert.doesNotMatch(html, /Offer 对比|data-block-status=/);
    assert.doesNotMatch(html, /<button|<input|```bm-ui|&quot;kind&quot;/);
  }
});


test("donut shares retain category colors, true zero, and separate missing values; multi-series degrades visibly", async () => {
  const render = (series: unknown[]) => renderToStaticMarkup(<ReplyDocumentBlock
    blockId="donut-data:ui:0:v1_0" code={JSON.stringify({ kind: "chart", chartType: "donut", series })} closed isDark={false} />);
  const series = [{ name: "One", data: [{ label: "A", value: null }, { label: "B", value: 10 }, { label: "C", value: 30 }, { label: "D", value: 0 }, { label: "E", value: null, status: "na" }] }];
  const win = new Window();
  win.document.body.innerHTML = render(series);
  for (const label of ["B", "C"]) {
    const wedge = win.document.querySelector(`[data-donut-slice="${label}"]`);
    const legend = win.document.querySelector(`[data-donut-legend="${label}"] circle`);
    assert.ok(wedge && legend);
    assert.equal(wedge.getAttribute("stroke"), legend.getAttribute("fill"));
  }
  assert.equal(win.document.querySelectorAll("[data-donut-slice]").length, 2);
  assert.match(win.document.querySelector('[data-donut-legend="B"]')?.textContent??"", /25%/);
  assert.match(win.document.querySelector('[data-donut-slice="B"] title')?.textContent??"", /25%（已知合计）/);
  assert.equal(win.document.querySelector('[data-donut-total]')?.textContent, "40");
  assert.match(win.document.querySelector('[data-donut-legend="A"]')?.textContent ?? "", /缺失/);
  assert.match(win.document.querySelector('[data-donut-legend="D"]')?.textContent ?? "", /0/);
  assert.match(win.document.querySelector('[data-donut-legend="E"]')?.textContent ?? "", /不适用/);
  win.document.body.innerHTML = render([{ name: "Zero", data: [{ label: "A", value: 0 }, { label: "B", value: 0 }] }]);
  assert.equal(win.document.querySelectorAll("[data-donut-slice]").length, 0);
  assert.equal(win.document.querySelector('[data-donut-total]')?.textContent, "0");
  win.document.body.innerHTML = render([...series, { name: "Two", data: [{ label: "A", value: 90 }, { label: "B", value: 5 }] }]);
  assert.match(win.document.body.textContent ?? "", /多系列/);
  assert.ok(win.document.querySelector('rect[data-value="90"]'));
  assert.ok(win.document.querySelector('rect[data-value="10"]'));
  await win.happyDOM.close();
});


test("ordinary deltas with closed UI blocks and encoded envelope never expose model JSON or enable controls", () => {
  const body = '```reply-ui\n' + JSON.stringify({ kind: "calculator", title: "Synthetic calc", inputs: [{ id: "x", label: "X", min: 0, max: 10, defaultValue: 3 }], outputs: [{ label: "Y", formula: "x + 1" }] }) + '\n```';
  const render = (text: string, provisionalProse: boolean) => renderToStaticMarkup(<LiveStreamingReplyPreview variant="companion" state={{ status: "running", streamingPreviewText: text, provisionalProse, previewHasText: true, steps: [] } as unknown as Parameters<typeof LiveStreamingReplyPreview>[0]["state"]} isDark={false} t={zh => zh} />);
  for (const provisional of [true, false]) {
    const closed = render(body, provisional);
    assert.match(closed, /交互内容生成中/);
    assert.doesNotMatch(closed, /Synthetic calc|data-block-status=/);
    assert.doesNotMatch(closed, /<input|<button|&quot;formula&quot;|```reply-ui/);
    const envelope = render(JSON.stringify({ kind: "reply", content: body }), provisional);
    assert.match(envelope, /交互内容生成中/);
    assert.doesNotMatch(envelope, /&quot;kind&quot;|```reply-ui|<input|<button/);
  }
});


test("native blocks stream previews only root-level array placeholders while preserving decoded prose", () => {
  const render = (rawOutputText: string, prose = "") => renderToStaticMarkup(<LiveStreamingReplyPreview variant="advisor" state={{ status: "running", streamingPreviewText: prose, rawOutputText, previewHasText: Boolean(prose), steps: [] } as unknown as Parameters<typeof LiveStreamingReplyPreview>[0]["state"]} isDark={false} t={zh => zh} />);
  for (const raw of ['{"kind":"reply","blocks":[', '{"kind":"reply","content":"Read me","blocks":[{"kind":"calculator","inputs":[']) {
    const html = render(raw, raw.includes('Read me') ? "Read me" : "");
    assert.match(html, /data-native-block-preview="provisional"/);
    if (raw.includes('Read me')) assert.match(html, /Read me/);
    assert.doesNotMatch(html, /&quot;inputs&quot;|<button|<input/);
  }
  assert.doesNotMatch(render(JSON.stringify({ kind: "reply", content: 'literal "blocks": [ sample' }), "Plain"), /data-native-block-preview/);
  assert.doesNotMatch(render('{"kind":"reply","context":{"blocks":[', "Plain"), /data-native-block-preview/);
  assert.doesNotMatch(render('{"kind":"reply","blocks":[]}', "Plain"), /data-native-block-preview/);
  const incremental=render('{"kind":"reply","blocks":[{"kind":"timeline","title":"First","items":[{"period":"1","title":"A"}]},{"kind":"composition","title":"Second","nodes":[', "Result");
  assert.equal((incremental.match(/data-block-status="provisional"/g)??[]).length,2);
  assert.match(incremental,/First/);
  assert.match(incremental,/Second/);
  assert.doesNotMatch(incremental,/<button|<input|&quot;nodes&quot;/);
});

test("composition renders a shared numeric model with tabs, restores local state and never exposes provisional controls", async () => {
  const code = JSON.stringify({
    kind: "composition", root: "root", title: "Machine capacity",
    inputs: [{id:"rate",label:"Rate",min:1,max:10,defaultValue:5}],
    nodes:[
      {id:"root",kind:"stack",children:["slider","select","metrics","chart","tabs"]},
      {id:"slider",kind:"slider",input:"rate"},
      {id:"select",kind:"select",input:"rate",options:[{label:"Normal",value:5},{label:"Peak",value:8}]},
      {id:"metrics",kind:"grid",children:["a","b"]},
      {id:"a",kind:"metric",label:"Daily capacity",formula:"rate*10"},
      {id:"b",kind:"metric",label:"Weekly capacity",formula:"rate*50"},
      {id:"chart",kind:"boundChart",chartType:"bar",series:[{name:"Capacity",data:[{label:"Daily",formula:"rate*10"},{label:"Weekly",formula:"rate*50"}]}]},
      {id:"tabs",kind:"tabs",children:["intro","next"]},
      {id:"intro",kind:"text",title:"Overview",text:"Inspect the assumptions"},
      {id:"next",kind:"button",title:"Next",label:"Ask follow-up",prompt:"Explore additional capacity",includeInputs:true},
    ],
  });
  const scopeKey="compose-fixture", blockId="compose-msg:structured:0:v1_0";
  const prompts:string[]=[];
  const container=document.createElement("div");
  document.body.append(container);
  let root=createRoot(container);
  const render=(verificationState:"verified"|"provisional"="verified")=><ReplyDocumentBlock blockId={blockId} code={code} closed isDark scopeKey={scopeKey} verificationState={verificationState} onQuickPrompt={p=>prompts.push(p)}/>;
  try {
    await React.act(async()=>root.render(render("provisional")));
    assert.equal(container.querySelectorAll("input,button").length,0);
    await React.act(async()=>root.render(render()));
    assert.match(container.querySelector('[data-composition-metric="a"]')?.textContent??"",/50/);
    assert.match(container.querySelector('[data-composition-metric="b"]')?.textContent??"",/250/);
    assert.deepEqual(prompts,[]);
    const select=container.querySelector("select");
    assert.ok(select);
    await React.act(async()=>{select.value="8";select.dispatchEvent(new dom.Event("change",{bubbles:true}) as unknown as Event);});
    assert.match(container.querySelector('[data-composition-metric="a"]')?.textContent??"",/80/);
    assert.match(container.querySelector('[data-composition-metric="b"]')?.textContent??"",/400/);
    assert.equal(container.querySelector("input")?.value,"8");
    assert.ok(container.querySelector('[data-value="80"]'));
    assert.ok(container.querySelector('[data-value="400"]'));
    assert.deepEqual(prompts,[]);
    const next=Array.from(container.querySelectorAll("button")).find(b=>b.textContent==="Next");
    assert.ok(next);
    await React.act(async()=>next.click());
    assert.deepEqual(prompts,[]);
    const action=Array.from(container.querySelectorAll("button")).find(b=>b.textContent==="Ask follow-up");
    assert.ok(action);
    await React.act(async()=>action.click());
    assert.deepEqual(prompts,["Explore additional capacity\n\n当前用户选择：Rate = 8"]);
    await React.act(async()=>root.unmount());
    root=createRoot(container);
    await React.act(async()=>root.render(render()));
    assert.match(container.querySelector('[data-composition-metric="a"]')?.textContent??"",/80/);
    assert.match(container.querySelector('[data-composition-metric="b"]')?.textContent??"",/400/);
    assert.ok(Array.from(container.querySelectorAll("button")).some(b=>b.textContent==="Ask follow-up"));
  } finally { await React.act(async()=>root.unmount()); container.remove(); }
});

test("Host local-ready calculator opens before final reply, keeps local edits and adopts only identical final block",async()=>{
 const {activatePrincipal}=await import("../src/lib/identity");
 const {createInitialExecutionState,applyExecutionEvent}=await import("../src/components/agent-visualizer/execution-state");
 const {progressivePreviewBlockId,adoptProgressiveReplyState}=await import("../src/lib/reply-block-state");
 const {progressiveLocalBlocks,deriveReplyBlockId}=await import("@better-me/agent-contracts");
 const owner={id:"33333333-3333-4333-8333-333333333333",username:"fixture",displayName:"Fixture"};
 const block={kind:"calculator" as const,title:"Progressive fixture",inputs:[{id:"x",label:"X",min:0,max:10,defaultValue:2}],outputs:[{label:"Y",formula:"x*2"}]};
 const code=progressiveLocalBlocks(JSON.stringify({kind:"reply",blocks:[block]}))[0]!.code;
 const receipt={type:"reply_block_progress" as const,status:"ready" as const,seq:2,taskId:"fixture-task",timestamp:new Date().toISOString(),attemptId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",blockIndex:0,code};
 const scope="fixture-thread";
 const el=dom.document.createElement("div");dom.document.body.append(el);
 const root=createRoot(el as unknown as HTMLElement);
 const state=applyExecutionEvent(createInitialExecutionState({taskId:receipt.taskId}),receipt);
 const render=(variant:"companion"|"advisor"="companion")=>root.render(<LiveStreamingReplyPreview variant={variant} state={state} isDark={false} scopeKey={scope} t={zh=>zh}/>);
 try {
   await React.act(async()=>{activatePrincipal(owner);render();});
   assert.ok(el.querySelector('[data-block-status="local-ready"] input'));
   assert.ok(!el.querySelector('[data-block-status="local-ready"]')?.closest("[inert]"));
   assert.equal(applyExecutionEvent(state,receipt),state,"duplicate replay suppressed");
   await React.act(async()=>saveReplyBlockState(scope,progressivePreviewBlockId(receipt),{inputs:{x:7}}));
   assert.match(el.textContent??"",/14/);
   assert.ok(!Object.keys(dom.localStorage).some(key=>key.startsWith("betterme.replyBlocks")),"uncommitted preference must remain memory-only");
   const completed=applyExecutionEvent(state,{type:"model_finished",ok:true,taskId:receipt.taskId,seq:3,timestamp:receipt.timestamp});
   const newAttempt=applyExecutionEvent(completed,{type:"phase",phase:"thinking",taskId:receipt.taskId,seq:4,timestamp:receipt.timestamp});
   assert.equal(newAttempt.progressiveBlocks,undefined,"subsequent attempt cannot interact with stale preview");
   assert.equal(newAttempt.progressiveCompletedBlocks,undefined,"retry discards uncommitted prior interactions even after successful model return");
   assert.equal(completed.progressiveCompletedBlocks?.length,1,"same accepted attempt still transfers to exact final");
   const replacement=applyExecutionEvent(completed,{...receipt,seq:4,attemptId:"cccccccc-cccc-4ccc-8ccc-cccccccccccc"});
   assert.equal(replacement.progressiveCompletedBlocks,undefined,"new attempt receipt without phase also discards old interactions");
   await React.act(async()=>{render("advisor");});
   assert.match(el.textContent??"",/14/);
   const reply={id:"msg_fixture",blocks:[block],meta:{source:"agent-host",status:"ready",taskId:receipt.taskId}};
   await React.act(async()=>adoptProgressiveReplyState(scope,[receipt],{...reply,blocks:[{...block,title:"changed"}]}));
   const finalId=deriveReplyBlockId(reply.id,0,"structured");
   assert.equal(loadReplyBlockStates(scope).blocks[finalId],undefined);
   await React.act(async()=>adoptProgressiveReplyState(scope,[receipt],reply));
   assert.equal(loadReplyBlockStates(scope).blocks[finalId]?.inputs?.x,7);
   const shifted={...receipt,attemptId:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",blockIndex:1};
   await React.act(async()=>saveReplyBlockState(scope,progressivePreviewBlockId(shifted),{inputs:{x:8}}));
   const partial={...reply,id:"msg_partial",documentFailure:{kind:"partial" as const,rejected:[0]}};
   await React.act(async()=>adoptProgressiveReplyState(scope,[shifted],partial));
   assert.equal(loadReplyBlockStates(scope).blocks[deriveReplyBlockId(partial.id,0,"structured")]?.inputs?.x,8,"Host rejection compacts original block indexes");

   await React.act(async()=>activatePrincipal({...owner,id:"44444444-4444-4444-8444-444444444444"}));
   assert.equal(el.querySelector("input"),null);
   adoptProgressiveReplyState(scope,[receipt],reply);
   assert.equal(loadReplyBlockStates(scope).blocks[finalId],undefined);
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("model-defined composition combines responsive weighted layout, safe vectors and atomic local controls", async () => {
  const code=JSON.stringify({
    kind:"composition",root:"root",title:"Movement lab",
    inputs:[{id:"x",label:"Position",min:2,max:8,step:2,defaultValue:2},{id:"level",label:"Level",min:0,max:8,step:2,defaultValue:0}],
    nodes:[
      {id:"root",kind:"stack",direction:"column",gap:"sm",children:["heading","row","grid","divider","move","note"]},
      {id:"heading",kind:"heading",text:"Trajectory inspector",level:2},
      {id:"row",kind:"stack",direction:"row",align:"center",justify:"between",gap:"xs",children:["badge","caption"]},
      {id:"badge",kind:"badge",text:"Local only",tone:"success"},
      {id:"caption",kind:"text",variant:"caption",text:"Drag or advance"},
      {id:"grid",kind:"grid",columns:3,columnWidths:[2,1,1],gap:"md",children:["scene","m"]},
      {id:"scene",kind:"scene",title:"Position graph",columnSpan:2,viewBox:[0,0,12,12],shapes:[
        {id:"body",kind:"rect",x:"x",y:2,width:2,height:2,tone:"accent"},
        {id:"point",kind:"circle",cx:"x",cy:6,r:1,tone:"success"},
        {id:"line",kind:"line",x1:0,y1:0,x2:"x",y2:"level",tone:"info"},
        {id:"label",kind:"text",x:1,y:10,text:"Position",value:"x",unit:"m"},
        {id:"tri",kind:"polygon",points:[[1,1],[2,1],[2,2]],tone:"neutral"},
        {id:"track",kind:"path",d:"M 0 1 L 10 1",tone:"neutral"},
        {id:"curve",kind:"boundPath",segments:[["M",0,0],["Q","x/2","level","x",2]],stroke:"strong",tone:"accent"},
      ]},
      {id:"m",kind:"metric",label:"Level",formula:"level"},
      {id:"divider",kind:"divider"},
      {id:"move",kind:"localButton",label:"Advance",updates:[{input:"x",formula:"x+2"},{input:"level",formula:"x"}]},
      {id:"note",kind:"text",variant:"muted",text:"Both values use the previous state."},
    ]
  });
  const container=document.createElement("div");document.body.append(container);
  let root=createRoot(container);
  const prompts:string[]=[];
  const render=(verificationState:"verified"|"provisional"="verified",interactiveDisabled=false)=><ReplyDocumentBlock blockId="dynamic-lab:structured:0:v1_0" code={code} closed isDark scopeKey="dynamic-composition-fixture" verificationState={verificationState} interactiveDisabled={interactiveDisabled} onQuickPrompt={prompt=>prompts.push(prompt)}/>;
  try {
    await React.act(async()=>root.render(render("provisional")));
    assert.equal(container.querySelectorAll("input,button,svg[role=img]").length,0);
    await React.act(async()=>root.render(render()));
    assert.ok(container.querySelector('[data-composition-node="root"][data-composition-kind="stack"][data-layout-direction="column"]'));
    assert.ok(container.querySelector('[data-composition-node="root"] > [data-group-kind="stack"]'));
    assert.ok(container.querySelector('[data-composition-node="grid"][data-composition-kind="grid"] > [data-group-kind="grid"]'));
    assert.ok(container.querySelector('[data-composition-node="row"][data-layout-align="center"][data-layout-justify="between"]'));
    assert.equal(container.querySelector('[data-composition-metric="m"] output[aria-label="Level"]')?.textContent,"0");
    assert.ok(container.querySelector('[data-composition-node="scene"][data-column-span="2"]'));
    assert.ok(container.querySelector('[data-composition-node="badge"][data-semantic-tone="success"]'));
    assert.equal(container.querySelector('svg[aria-label="Position graph"]')?.getAttribute("viewBox"),"0 0 12 12");
    assert.equal(container.querySelector('[data-composition-shape="body"]')?.getAttribute("x"),"2");
    assert.equal(container.querySelector('[data-composition-shape="point"]')?.getAttribute("cx"),"2");
    assert.equal(container.querySelector('[data-composition-shape="line"]')?.getAttribute("x2"),"2");
    assert.match(container.querySelector('[data-composition-shape="label"]')?.textContent??"",/Position 2m/);
    assert.equal(container.querySelector('[data-composition-shape="tri"]')?.getAttribute("points"),"1,1 2,1 2,2");
    assert.equal(container.querySelector('[data-composition-shape="track"]')?.getAttribute("d"),"M 0 1 L 10 1");
    assert.equal(container.querySelector('[data-composition-shape="curve"]')?.getAttribute("d"),"M 0 0 Q 1 0 2 2");
    assert.match(container.querySelector('[data-composition-node="grid"] .bm-compose-grid')?.getAttribute("style")??"",/2fr/);
    const advance=()=>Array.from(container.querySelectorAll("button")).find(b=>b.textContent==="Advance")!;
    await React.act(async()=>advance().click());
    assert.equal(container.querySelector('[data-composition-shape="body"]')?.getAttribute("x"),"4");
    assert.equal(container.querySelector('[data-composition-metric="m"] output[aria-label="Level"]')?.textContent,"2");
    assert.equal(container.querySelector('[data-composition-shape="line"]')?.getAttribute("y2"),"2");
    assert.equal(container.querySelector('[data-composition-shape="curve"]')?.getAttribute("d"),"M 0 0 Q 2 2 4 2");
    assert.equal(container.querySelector('[data-composition-shape="track"]')?.getAttribute("d"),"M 0 1 L 10 1");
    assert.match(container.querySelector('[data-composition-shape="label"]')?.textContent??"",/Position 4m/);
    await React.act(async()=>advance().click());
    await React.act(async()=>advance().click());
    assert.equal(container.querySelector('[data-composition-shape="body"]')?.getAttribute("x"),"8");
    assert.ok(advance().disabled,"an update outside declared input range is rejected atomically");
    assert.deepEqual(prompts,[],"local state changes cannot submit a follow-up");
    await React.act(async()=>root.unmount());root=createRoot(container);
    await React.act(async()=>root.render(render()));
    assert.equal(container.querySelector('[data-composition-shape="body"]')?.getAttribute("x"),"8");
    assert.match(container.querySelector('[data-composition-metric="m"]')?.textContent??"",/6/);
    await React.act(async()=>root.render(render("verified",true)));
    assert.ok(advance().disabled);
  }finally{await React.act(async()=>root.unmount());container.remove();}
});

test("a different model-composed scene can change visibility and degrade bad runtime geometry without affecting sibling metrics",async()=>{
  const code=JSON.stringify({
    kind:"composition",title:"Budget scenario",root:"root",
    inputs:[{id:"x",label:"Allowance",min:0,max:2,defaultValue:2,step:1}],
    nodes:[
      {id:"root",kind:"grid",columns:2,children:["scene","metric","show","hide"]},
      {id:"scene",kind:"scene",title:"Balance projection",columnSpan:2,shapes:[
        {id:"bar",kind:"rect",x:0,y:0,width:"80/x",height:12},
        {id:"flag",kind:"text",x:0,y:20,text:"Scenario A",visible:"x-1"},
      ]},
      {id:"metric",kind:"metric",label:"Remaining",formula:"x*10"},
      {id:"show",kind:"localButton",label:"Toggle scenario",updates:[{input:"x",formula:"1"}]},
      {id:"hide",kind:"localButton",label:"Zero allowance",updates:[{input:"x",formula:"0"}]},
    ],
  });
  const container=document.createElement("div");document.body.append(container);
  const root=createRoot(container);const prompts:string[]=[];
  try{
    await React.act(async()=>root.render(<ReplyDocumentBlock blockId="budget-lab" code={code} closed isDark={false} scopeKey="budget" onQuickPrompt={prompt=>prompts.push(prompt)}/>));
    const button=(name:string)=>Array.from(container.querySelectorAll("button")).find(item=>item.textContent===name)!;
    assert.ok(container.querySelector('[data-composition-shape="flag"]'));
    assert.equal(container.querySelector("[data-scene-validation]")?.getAttribute("data-scene-validation"),"structure-only");
    assert.match(container.querySelector("[data-scene-validation]")?.textContent??"",/关系未独立校验/);
    await React.act(async()=>button("Toggle scenario").click());
    assert.equal(container.querySelector('[data-composition-shape="flag"]'),null);
    assert.equal(container.querySelector('[data-composition-shape="bar"]')?.getAttribute("width"),"80");
    await React.act(async()=>button("Zero allowance").click());
    assert.equal(container.querySelector('.bm-compose-vector'),null,"nonfinite geometry must not render");
    assert.match(container.querySelector('.bm-compose-scene-invalid')?.textContent??"",/无法绘制/);
    assert.equal(container.querySelector('[data-composition-metric="metric"] strong')?.textContent,"0");
    assert.deepEqual(prompts,[]);
  }finally{await React.act(async()=>root.unmount());container.remove();}
});

test("composition visual grammar emits bounded semantic fill, stroke, radius, dash, text and scene attributes without changing legacy defaults",async()=>{
  const code=JSON.stringify({
    kind:"composition",root:"scene",title:"Visual grammar",
    nodes:[{id:"scene",kind:"scene",title:"Styled vector",viewBox:[0,0,100,60],height:320,background:"none",shapes:[
      {id:"legacy",kind:"rect",x:1,y:1,width:8,height:8,tone:"accent"},
      {id:"styled",kind:"rect",x:12,y:1,width:25,height:8,cornerRadius:2,fill:"solid",fillTone:"success",stroke:"strong",strokeTone:"warning",strokeWidth:1.5,dash:"dashed"},
      {id:"arrow",kind:"line",x1:1,y1:15,x2:40,y2:15,stroke:"muted",strokeTone:"info",dash:"dotted"},
      {id:"closed",kind:"path",d:"M 1 22 L 10 22 L 10 28 Z",fill:"subtle",fillTone:"danger",stroke:"none"},
      {id:"label",kind:"text",x:30,y:42,text:"Styled label",anchor:"middle",textSize:5,weight:"bold",fillTone:"warning"},
    ]}],
  });
  const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
  try{
    await React.act(async()=>root.render(<ReplyDocumentBlock blockId="styled" code={code} closed isDark scopeKey="styled-fixture"/>));
    const shape=(id:string)=>container.querySelector(`[data-composition-shape="${id}"]`)!;
    const legacy=shape("legacy"),styled=shape("styled");
    assert.equal(legacy.getAttribute("data-fill"),null);assert.equal(legacy.getAttribute("data-stroke"),null);
    assert.equal(legacy.getAttribute("vector-effect"),"non-scaling-stroke");
    assert.equal(styled.getAttribute("data-fill"),"solid");assert.equal(styled.getAttribute("data-fill-tone"),"success");
    assert.equal(styled.getAttribute("data-stroke"),"strong");assert.equal(styled.getAttribute("data-stroke-tone"),"warning");
    assert.equal(styled.getAttribute("stroke-width"),"1.5");assert.equal(styled.getAttribute("rx"),"2");
    assert.equal(styled.getAttribute("vector-effect"),null,"explicit widths use viewBox units");
    assert.equal(styled.getAttribute("stroke-dasharray"),"4 3");
    assert.equal(shape("arrow").getAttribute("stroke-dasharray"),"1 3");
    assert.equal(shape("closed").getAttribute("data-stroke"),"none");assert.equal(shape("closed").getAttribute("data-fill-tone"),"danger");
    assert.equal(shape("label").getAttribute("text-anchor"),"middle");assert.equal(shape("label").getAttribute("font-size"),"5");
    assert.equal(shape("label").getAttribute("data-text-weight"),"bold");
    const scene=container.querySelector('.bm-compose-scene')!;
    assert.equal(scene.getAttribute("data-background"),"none");
    assert.equal(scene.getAttribute("data-scene-height"),"320");
    assert.match(scene.getAttribute("style")??"",/--bm-compose-scene-height:\s*320px/);
  }finally{await React.act(async()=>root.unmount());container.remove();}
});

test("partial delivery precedes model prose, preserves accepted local controls, and only explicitly requests missing presentation",async()=>{
  const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
  const requests:string[]=[];
  const block={kind:"calculator" as const,title:"Accepted control",inputs:[{id:"x",label:"X",min:0,max:10,defaultValue:5}],outputs:[{label:"Value",formula:"x*2"}]};
  const render=(disabled=false,repair=true)=><AgentMarkdownRenderer content="下面是可互动的答复。" replyBlocks={[block]} documentFailure={{kind:"partial",rejected:[1]}} isDark replyId="partial-reply" scopeKey="partial-fixture" interactiveDisabled={disabled} onPartialRetry={repair?prompt=>requests.push(prompt):undefined}/>;
  try{
    await React.act(async()=>root.render(render()));
    const body=container.querySelector('[data-chat-reply="partial-reply"]')!;
    const notice=body.querySelector('[data-document-status="partial"]')!;
    assert.equal(body.firstElementChild,notice,"delivery gap must be visible before model promises");
    assert.match(notice.textContent??"",/第 2 个组件未通过校验/);
    assert.match(notice.textContent??"",/未交付的交互不可用/);
    assert.ok(body.querySelector('[data-block-status="ready"] input'));
    assert.deepEqual(requests,[]);
    const retry=Array.from(notice.querySelectorAll("button")).find(b=>b.textContent?.includes("补齐"))!;
    assert.ok(retry);
    await React.act(async()=>retry.click());
    assert.equal(requests.length,1);assert.match(requests[0],/第 2 个/);assert.match(requests[0],/不要再次执行/);
    await React.act(async()=>root.render(render(true)));
    assert.ok(notice.querySelector("button")?.disabled);
    await React.act(async()=>root.render(render(false,false)));
    assert.equal(notice.querySelector("button"),null);
    await React.act(async()=>root.render(<AgentMarkdownRenderer content="" replyBlocks={[]} documentFailure={{kind:"partial",rejected:[0]}} isDark replyId="all-rejected"/>));
    assert.match(container.textContent??"",/未交付的交互不可用/,"all-rejected document must not disappear");
  }finally{await React.act(async()=>root.unmount());container.remove();}
});


test("closed program candidate presents a truthful verification status, not failed code or active controls",async()=>{
  const {activatePrincipal}=await import("../src/lib/identity");
  const {createInitialExecutionState,applyExecutionEvent}=await import("../src/components/agent-visualizer/execution-state");
  const owner={id:"33333333-3333-4333-8333-333333333333",username:"fixture",displayName:"Fixture"};
  const el=dom.document.createElement("div");dom.document.body.append(el);
  const root=createRoot(el as unknown as HTMLElement);
  const receipt={type:"reply_block_progress" as const,status:"awaiting_commit" as const,seq:1,taskId:"fixture-program",timestamp:new Date().toISOString(),attemptId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",blockIndex:0,programCandidateDigest:"a".repeat(64)};
  const state=applyExecutionEvent(createInitialExecutionState({taskId:receipt.taskId}),receipt);
  try{
    await React.act(async()=>{activatePrincipal(owner);root.render(<LiveStreamingReplyPreview variant="companion" state={state} isDark={false} scopeKey="fixture" t={zh=>zh}/>);});
    assert.match(el.querySelector('[data-testid="program-candidate-pending"]')?.textContent??"",/正在验证/);
    assert.equal(el.querySelector("button,input,iframe"),null);
    assert.doesNotMatch(el.textContent??"",/aaaa|源代码/);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("committed program shows a repeated leading title once while preserving details and unique headings", async () => {
  const { activatePrincipal } = await import("../src/lib/identity");
  const owner = {id:"33333333-3333-4333-8333-333333333333",username:"fixture",displayName:"Fixture"};
  const identity = {artifactId:"heading_fixture",revision:1,codeHash:"a".repeat(64)};
  const block: ProgramUiBlock = {
    kind: "program" as const, title: "Practice workspace",
    artifact:{...identity,kind:"program" as const,runtime:"quickjs-ui-v1" as const,source:"source fixture",initialState:null,resources:[],capabilities:[]},
    snapshot:{...identity,sequence:0,output:{state:null,view:{root:"root",nodes:[
      {id:"root",kind:"stack" as const,direction:"column" as const,children:["heading","body"]},
      {id:"heading",kind:"text" as const,variant:"heading" as const,text:"Practice workspace"},
      {id:"body",kind:"text" as const,variant:"body" as const,text:"An explanation for a learner"},
    ]},draw:[]}},
    receipt:{...identity,runtime:"quickjs-ui-v1" as const,status:"init_checked" as const},
  };
  const el=dom.document.createElement("div");dom.document.body.append(el);
  const root=createRoot(el as unknown as HTMLElement);
  const render=(title:string)=> <AgentMarkdownRenderer content="" isDark={false} replyBlocks={[{...block,title}]} replyId="heading_reply" scopeKey="heading_scope" programTaskId="ct_heading_fixture" programInteractive />;
  try {
    await React.act(async()=>{activatePrincipal(owner);root.render(render(block.title!));});
    const headings=()=>Array.from(el.querySelectorAll("h4,h5")).map(node=>node.textContent);
    assert.deepEqual(headings(),["Practice workspace"]);
    const card=el.querySelector('[data-block-kind="program"]')!;
    assert.equal(card.getAttribute("aria-label"),"Practice workspace");
    const summary=card.querySelector('summary[aria-label="组件详情"]')!;
    assert.ok(summary,"artifact details remain available");
    await React.act(async()=>root.render(render("Different title")));
    assert.deepEqual(headings(),["Different title","Practice workspace"]);
  } finally {await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});
