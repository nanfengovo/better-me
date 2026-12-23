/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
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

test("LiveStreamingReplyPreview renders provisional bm-ui placeholders consistently for companion and advisor", () => {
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
    assert.match(html, /data-block-status="provisional"/);
    assert.match(html, /Offer 对比/);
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
    assert.match(closed, /data-block-status="provisional"/);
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
