import test from "node:test";
import assert from "node:assert/strict";
import { getQuickJS } from "quickjs-emscripten";
import {
  BETTERME_UI_CATALOG_SPECS,
  BETTERME_UI_COMPONENT_NAMES,
  buildCompactUiCatalogPrompt,
  ChatMessageSchema,
  closeStreamingJsxPrefix,
  evaluateInteractiveUiInQuickJs,
  isInteractiveUiJsxBlock,
  scanInteractiveUiMarkdown,
  transpileInteractiveJsx,
  validChatMaterial,
  type InteractiveUiElementNode,
} from "@better-me/agent-contracts";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { admitsCloudPresentation } from "../src/kernel/conversation-preparation.js";
import { PROGRAM_UI_AUTHOR_GUIDANCE } from "../src/kernel/program-reply.js";

function findNode(
  node: InteractiveUiElementNode,
  predicate: (el: InteractiveUiElementNode) => boolean,
): InteractiveUiElementNode | undefined {
  if (predicate(node)) return node;
  for (const child of node.children) {
    if (typeof child !== "string") {
      const hit = findNode(child, predicate);
      if (hit) return hit;
    }
  }
  return undefined;
}

test("Registry exports all 24 canonical components and compact authoring prompt", () => {
  assert.equal(BETTERME_UI_CATALOG_SPECS.length, 24);
  assert.equal(BETTERME_UI_COMPONENT_NAMES.length, 24);
  const categories = new Map<string, number>();
  for (const spec of BETTERME_UI_CATALOG_SPECS) {
    categories.set(spec.category, (categories.get(spec.category) ?? 0) + 1);
    assert.ok(spec.tokenBindings.length > 0, `${spec.name} should declare tokenBindings`);
    assert.ok(spec.stories.length > 0, `${spec.name} should declare Design Studio stories`);
  }
  assert.equal(categories.get("layout"), 5);
  assert.equal(categories.get("display"), 8);
  assert.equal(categories.get("input"), 9);
  assert.equal(categories.get("graphics"), 2);

  const autoPrompt = buildCompactUiCatalogPrompt("auto");
  assert.ok(autoPrompt.length < 3200, `Prompt must stay compact (<3200 chars), got ${autoPrompt.length}`);
  assert.match(autoPrompt, /useValue/);
  assert.match(autoPrompt, /```bm-ui/);
  assert.match(autoPrompt, /Radio/);

  const textPrompt = buildCompactUiCatalogPrompt("text");
  assert.match(textPrompt, /text-only|plain Markdown/i);
});

test("Markdown scanner separates JSX bm-ui blocks, ignores legacy JSON bm-ui and 4-backtick examples", () => {
  const md = [
    "Intro prose.",
    "",
    "```bm-ui",
    'const [n, setN] = useValue("n", 3);',
    'return <Slider label="Count" min={1} max={10} value={n} onChange={setN} />;',
    "```",
    "",
    "Legacy JSON block:",
    "```bm-ui",
    '{"kind":"comparison","columns":[],"rows":[]}',
    "```",
    "",
    "Example fence:",
    "````markdown",
    "```bm-ui",
    'return <Text text="example only" />;',
    "```",
    "````",
    "",
    "Second interactive block:",
    "```bm-ui",
    'const [n] = useValue("n", 3);',
    'return <Metric label="Double" value={String(n * 2)} />;',
    "```",
  ].join("\n");

  const segs = scanInteractiveUiMarkdown(md);
  const uiBlocks = segs.filter((s) => s.kind === "interactive-ui");
  assert.equal(uiBlocks.length, 2);
  assert.equal(uiBlocks[0]!.blockIndex, 0);
  assert.equal(uiBlocks[0]!.closed, true);
  assert.equal(uiBlocks[1]!.blockIndex, 1);
  assert.equal(isInteractiveUiJsxBlock("bm-ui", '{"kind":"chart"}'), false);
  assert.equal(isInteractiveUiJsxBlock("bm-ui", 'return <Stack><Text text="ok"/></Stack>'), true);
});

test("JSX transpiler handles comparisons, template literals, fragments, bare JSX, and single component functions", () => {
  const code = `
    const score = 2;
    const passed = score < 3 && score > 0;
    function QuizCard() {
      return (
        <>
          <Row justify="between">
            <Heading level={2} text={\`Score: \${score}/3\`} />
            <Badge label={passed ? "In Progress" : "Done"} tone="accent" />
          </Row>
          <Divider />
        </>
      );
    }
  `;
  const res = transpileInteractiveJsx(code);
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  if (res.ok) {
    assert.match(res.code, /score < 3 && score > 0/);
    assert.match(res.code, /__bmJsx\(QuizCard, null\)/);
  }

  const bare = transpileInteractiveJsx('<Metric label="Total" value="42" />');
  assert.equal(bare.ok, true);

  const rejected = transpileInteractiveJsx('import React from "react"; return <Text text="no" />;');
  assert.equal(rejected.ok, false);
});

test("Streaming JSX prefix closer conservatively closes completed outer tags", () => {
  const partial = `
    const [n, setN] = useValue("n", 2);
    return (
      <Stack gap="md">
        <Heading level={2} text="Streaming Preview" />
        <Metric label="Value" value={String(n)} />
        <Button label="Still typ`;
  const closed = closeStreamingJsxPrefix(partial);
  assert.ok(closed, "Expected conservative streaming prefix to close cleanly");
  assert.match(closed!, /<\/Stack>/);
});

test("QuickJS guest runs multi-block useValue shared state and PR reading comprehension quiz end-to-end", async () => {
  const engine = await getQuickJS();

  // 1) Multi-block shared useValue: Slider in block 0 drives Metric in block 1
  const block0 = `
    const [guests, setGuests] = useValue("guests", 4);
    return <Slider label="Guests" min={1} max={12} step={1} value={guests} onChange={setGuests} />;
  `;
  const block1 = `
    const [guests] = useValue("guests", 4);
    return (
      <Stack gap="sm">
        <Metric label="Slices Needed" value={String(guests * 2)} unit="slices" />
        <Progress label="Capacity" value={guests} max={12} />
      </Stack>
    );
  `;

  const env = { locale: "zh" as const, theme: "light" as const, reducedMotion: false };
  const initial = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [
      { blockIndex: 0, source: block0 },
      { blockIndex: 1, source: block1 },
    ],
    env,
  });

  assert.equal(initial.ok, true, initial.error);
  assert.equal(initial.blocks[0]!.ok, true);
  assert.equal(initial.blocks[1]!.ok, true);
  const sliderNode = findNode(initial.blocks[0]!.tree!, (n) => n.tag === "Slider");
  assert.ok(sliderNode);
  const onChangeRef = sliderNode.props.onChange as { __bmCb: string };
  assert.match(onChangeRef.__bmCb, /^cb_\d+$/);

  const metricBefore = findNode(initial.blocks[1]!.tree!, (n) => n.tag === "Metric");
  assert.equal(metricBefore?.props.value, "8");

  // Dispatch slider change -> 7 guests -> block 1 must immediately reflect 14 slices!
  const updated = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [
      { blockIndex: 0, source: block0 },
      { blockIndex: 1, source: block1 },
    ],
    state: initial.state,
    env,
    action: { blockIndex: 0, callbackId: onChangeRef.__bmCb, payload: 7 },
  });

  assert.equal(updated.ok, true, updated.error);
  assert.equal(updated.state.shared.guests, 7);
  const metricAfter = findNode(updated.blocks[1]!.tree!, (n) => n.tag === "Metric");
  assert.equal(metricAfter?.props.value, "14");

  // 2) Full PR Reading Comprehension quiz with Callout highlightText + Radio + Progress + Submit
  const quizSource = `
    const qs = [
      {
        q: "What did Maya notice during the code review?",
        opts: ["Missing tenant ID in cache key", "Wrong Thursday date", "Broken database backup"],
        ans: 0,
        quote: "Maya noticed that the cache key did not include the tenant ID."
      }
    ];
    const [pick, setPick] = useState(null);
    const [done, setDone] = useState(false);
    const cur = qs[0];
    return (
      <Stack gap="md">
        <Progress label="进度" value={done ? 1 : 0} max={1} unit="题" />
        <Callout title="PR 原文" highlightText={done ? cur.quote : ""}>
          During Tuesday's code review, Maya noticed that the cache key did not include the tenant ID.
        </Callout>
        <Radio label={cur.q} options={cur.opts} value={pick} onChange={(v) => !done && setPick(v)} />
        <Button label="提交答案" variant="primary" disabled={done || pick === null} onClick={() => setDone(true)} />
      </Stack>
    );
  `;

  const q0 = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: quizSource }],
    env,
  });
  assert.equal(q0.ok, true);
  const radio0 = findNode(q0.blocks[0]!.tree!, (n) => n.tag === "Radio")!;
  const callout0 = findNode(q0.blocks[0]!.tree!, (n) => n.tag === "Callout")!;
  assert.equal(callout0.props.highlightText, "");

  // Pick option 0
  const q1 = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: quizSource }],
    state: q0.state,
    env,
    action: { blockIndex: 0, callbackId: (radio0.props.onChange as { __bmCb: string }).__bmCb, payload: 0 },
  });
  assert.equal(q1.ok, true);
  const submitBtn = findNode(q1.blocks[0]!.tree!, (n) => n.tag === "Button")!;
  assert.equal(submitBtn.props.disabled, false);

  // Click submit -> highlightText activates & progress advances to 1/1
  const q2 = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: quizSource }],
    state: q1.state,
    env,
    action: { blockIndex: 0, callbackId: (submitBtn.props.onClick as { __bmCb: string }).__bmCb },
  });
  assert.equal(q2.ok, true);
  const callout2 = findNode(q2.blocks[0]!.tree!, (n) => n.tag === "Callout")!;
  const progress2 = findNode(q2.blocks[0]!.tree!, (n) => n.tag === "Progress")!;
  assert.equal(callout2.props.highlightText, "Maya noticed that the cache key did not include the tenant ID.");
  assert.equal(progress2.props.value, 1);
});

test("QuickJS guest blocks ambient APIs, disallowed HTML tags, and infinite loops", async () => {
  const engine = await getQuickJS();
  const env = { locale: "en" as const, theme: "dark" as const, reducedMotion: false };

  // Ambient API probe
  const ambient = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'return <Text text={typeof fetch + ":" + typeof window + ":" + typeof process} />;' }],
    env,
  });
  assert.equal(ambient.ok, true);
  assert.equal(ambient.blocks[0]!.tree?.props.text, "undefined:undefined:undefined");

  // Disallowed HTML tag fails closed
  const xss = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'return <iframe src="https://evil.example" />;' }],
    env,
  });
  assert.equal(xss.blocks[0]!.ok, false);
  assert.equal(xss.blocks[0]!.error, "invalid_view_ir_tree");

  // Infinite loop interrupted by QuickJS watchdog
  const loop = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'while(true){} return <Text text="never" />;' }],
    env,
  });
  assert.equal(loop.ok, false);
  assert.equal(loop.error, "quickjs_runtime_error");
});

test("Free Chat uiMode routes cleanly without legacy program prompt interference", () => {
  for (const uiMode of ["auto", "interactive"] as const) {
    const protocol = careerTaskProtocol("free_chat", undefined, { mode: "cloud_presentation", program: false, uiMode });
    assert.ok(protocol.instructions.includes("BetterMe Interactive UI"));
    assert.ok(!protocol.instructions.includes(PROGRAM_UI_AUTHOR_GUIDANCE));
    assert.ok(!protocol.instructions.includes("quickjs-ui-v1"));
    assert.ok(protocol.instructions.length < 4500, `Expected compact catalog-first prompt, got ${protocol.instructions.length}`);
    assert.equal(protocol.schema.safeParse({ kind: "reply", content: "```bm-ui\nreturn <Stack><Text text=\"Hi\" /></Stack>;\n```" }).success, true);
    assert.equal(protocol.schema.safeParse({ kind: "reply", content: "Hi", blocks: [] }).success, false);
  }

  const textProtocol = careerTaskProtocol("free_chat", undefined, { mode: "cloud_presentation", program: false, uiMode: "text" });
  assert.ok(!textProtocol.instructions.includes("BetterMe Interactive UI"));
  assert.ok(!textProtocol.instructions.includes(PROGRAM_UI_AUTHOR_GUIDANCE));
  assert.match(textProtocol.instructions, /text-only/i);
  assert.ok(textProtocol.instructions.length < 1200);

  const userMsg = ChatMessageSchema.parse({ id: "u1", role: "user", content: "帮我练习理解英文任务交接", uiMode: "interactive" });
  assert.equal(validChatMaterial({ messages: [userMsg] }), true);
  assert.equal(validChatMaterial({ messages: [{ id: "a1", role: "assistant", content: "hi", uiMode: "text" }] }), false);

  const nativeBinding = { id: "native:codex:gpt-6.3-astra:low", label: "codex · gpt-6.3-astra", location: "unknown" as const };
  const nativeCap = { kind: "codex-json-oneshot-v1" as const, bindingId: nativeBinding.id };
  const makeTask = (uiMode?: "auto" | "interactive" | "text") => ({
    id: "ct_00000000000000000000000000000001",
    ownerId: "owner-1",
    kind: "free_chat" as const,
    workspaceKey: "companion:resume-default",
    objective: "chat",
    status: "running" as const,
    revision: 1,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    conversation: { messages: [{ id: "u1", role: "user" as const, content: "帮我规划周日烤羊腿晚餐", ...(uiMode ? { uiMode } : {}) }] },
    sourceFingerprint: "fp",
    turn: 1,
    runtimeBinding: nativeBinding,
    budget: { maxModelCalls: 12, maxToolCalls: 0, maxActiveMs: 60000 },
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    events: [],
  });
  assert.equal(admitsCloudPresentation(makeTask(undefined), undefined, undefined, nativeCap), false);
  assert.equal(admitsCloudPresentation(makeTask("auto"), undefined, undefined, nativeCap), true);
});

test("compact catalog supports natural open task design without forcing UI or promising unverified evaluation",()=>{
 for (const mode of ["auto","interactive"] as const) {
   const guidance=buildCompactUiCatalogPrompt(mode);
   assert.ok(guidance.length<3200,mode+" guidance chars: "+guidance.length);
   assert.match(guidance,/controlled Input\/Textarea/);
   assert.match(guidance,/preserve original beside edit\/compare/);
   assert.match(guidance,/start unanswered/);
   assert.match(guidance,/exact answers, counts and explicit rules only/);
   assert.match(guidance,/do not claim semantic accuracy, quality grades, model evaluation/);
   assert.match(guidance,/Keyword matches are not semantic grades/);
   assert.match(guidance,/current exact answer\/draft plus task context and review request/);
   assert.match(guidance,/<=4000 chars.*explicit click; user reviews and sends next turn/);
   assert.match(guidance,/Never auto-send or silently truncate/);
   assert.match(guidance,/locale \(zh\|en\), theme \(light\|dark\), reducedMotion/);
   assert.match(guidance,/If dynamics unsupported, explain limits; never promise execution/);
 }
 assert.match(buildCompactUiCatalogPrompt("auto"),/Plain Markdown for greetings, brief Q&A or uncertain goals/);
 assert.doesNotMatch(buildCompactUiCatalogPrompt("text"),/Textarea|stageDraft/);
});

test("open editing and comparison compose existing controlled components in two unrelated domains; local checks never impersonate review",async()=>{
 const engine=await getQuickJS();
 const examples=[
   {locale:"zh" as const,title:"网络故障复盘",original:"采样期间网络重连。",edited:"短线重连未恢复时触发告警。",review:"请分析故障复盘的证据及推理：",theme:"dark" as const},
   {locale:"en" as const,title:"Budget justification",original:"Spend was higher than planned.",edited:"Routine maintenance was brought forward.",review:"Review the budgeting justification and identify assumptions: ",theme:"light" as const},
 ];
 for(const example of examples){
   const source=`const original=${JSON.stringify(example.original)}; const [draft,setDraft]=useState(original); const request=${JSON.stringify(example.review)}+draft;
 return <Stack gap="sm"><Heading text={${JSON.stringify(example.title)}} level={2}/><Grid cols={2}><Callout title="Original"><Text text={original}/></Callout><Textarea label="Editable draft" value={draft} onChange={setDraft}/></Grid><Text variant="caption" text={String(draft.length)+" characters (local count)"}/><Row><Button label="Prepare review" disabled={!draft.trim()||request.length>4000} stageDraft={request}/><Button label="Reset" variant="secondary" onClick={()=>setDraft(original)}/></Row></Stack>;`;
   const env={locale:example.locale,theme:example.theme,reducedMotion:false};
   const blocks=[{blockIndex:0,source}];
   const initial=evaluateInteractiveUiInQuickJs(engine,{blocks,env});
   assert.ok(initial.ok,initial.error);
   const before=findNode(initial.blocks[0]!.tree!,node=>node.tag==="Textarea")!;
   assert.equal(before.props.value,example.original);
   const changed=evaluateInteractiveUiInQuickJs(engine,{blocks,env,state:initial.state,action:{blockIndex:0,callbackId:(before.props.onChange as {__bmCb:string}).__bmCb,payload:example.edited}});
   assert.ok(changed.ok,changed.error);
   const tree=changed.blocks[0]!.tree!;
   assert.equal(findNode(tree,node=>node.tag==="Textarea")?.props.value,example.edited);
   assert.equal(findNode(tree,node=>node.tag==="Text"&&node.props.text===example.original)?.props.text,example.original);
   assert.equal(findNode(tree,node=>node.tag==="Text"&&node.props.variant==="caption")?.props.text,example.edited.length+" characters (local count)");
   const prepare=findNode(tree,node=>node.tag==="Button"&&node.props.label==="Prepare review")!;
   assert.equal(prepare.props.stageDraft,example.review+example.edited);
   assert.equal(prepare.props.onClick,undefined,"staging is a host action, not a guest send callback");
   assert.equal(prepare.props.disabled,false);
   const tooLong=evaluateInteractiveUiInQuickJs(engine,{blocks,env,state:changed.state,action:{blockIndex:0,callbackId:(findNode(tree,node=>node.tag==="Textarea")!.props.onChange as {__bmCb:string}).__bmCb,payload:"x".repeat(4001)}});
   assert.ok(tooLong.ok,tooLong.error);
   assert.equal(findNode(tooLong.blocks[0]!.tree!,node=>node.tag==="Button"&&node.props.label==="Prepare review")?.props.disabled,true);
   const reset=findNode(tree,node=>node.tag==="Button"&&node.props.label==="Reset")!;
   const restored=evaluateInteractiveUiInQuickJs(engine,{blocks,env,state:changed.state,action:{blockIndex:0,callbackId:(reset.props.onClick as {__bmCb:string}).__bmCb}});
   assert.ok(restored.ok,restored.error);assert.equal(findNode(restored.blocks[0]!.tree!,node=>node.tag==="Textarea")?.props.value,example.original);
 }
 const story=BETTERME_UI_CATALOG_SPECS.find(spec=>spec.name==="Textarea")!.stories.find(story=>story.id==="textarea-review")!;
 const initial=evaluateInteractiveUiInQuickJs(engine,{blocks:[{blockIndex:0,source:story.code}],env:{locale:"en",theme:"light",reducedMotion:true}});
 assert.ok(initial.ok,initial.error);
 assert.equal(findNode(initial.blocks[0]!.tree!,node=>node.tag==="Textarea")?.props.value,"");
 assert.equal(findNode(initial.blocks[0]!.tree!,node=>node.tag==="Button")?.props.disabled,true);
});

test("rewrite/polish and code-review workbenches pass Markdown wire and catalog interaction proof",async()=>{
 const {parseSourceFreeMarkdownReply}=await import("../src/kernel/markdown-reply-wire.js");
 const {probeCatalogInteraction}=await import("../src/kernel/catalog-interaction-proof.js");
 const rewrite=[
  "Here is an interactive rewrite workbench.",
  "",
  "```bm-ui",
  'const original = "The release was postpone because we need more test.";',
  'const [variant, setVariant] = useState("Concise");',
  'const [draft, setDraft] = useState(original);',
  'const req = "Review my rewrite (" + variant + "): " + draft;',
  'return <Stack gap="sm"><Row justify="between"><Heading text="Rewrite Practice" level={2}/><Badge label={variant} tone="accent"/></Row><Callout title="Original"><Text text={original}/></Callout><Tabs options={["Concise","Formal"]} value={variant} onChange={setVariant}/><Textarea label="Your Revision" value={draft} onChange={setDraft} rows={3}/><Row gap="sm"><Button label="Send for Review" variant="primary" disabled={!draft.trim()||req.length>4000} stageDraft={req}/><Button label="Reset" variant="secondary" onClick={()=>setDraft(original)}/></Row></Stack>;',
  "```",
 ].join("\n");
 const review=[
  "Write constructive review comments below.",
  "",
  "```bm-ui",
  'const [clarity, setClarity] = useState(false);',
  'const [errors, setErrors] = useState(false);',
  'const [draft, setDraft] = useState("");',
  'const req = "Please review my code review comments: " + draft;',
  'return <Stack gap="sm"><Heading text="Code Review Workbench" level={2}/><Callout title="Checklist"><Checkbox label="Clarity & Readability" checked={clarity} onChange={setClarity}/><Checkbox label="Error Handling" checked={errors} onChange={setErrors}/></Callout><Textarea label="Your Review Comments" value={draft} onChange={setDraft} rows={4}/><Row gap="sm"><Button label="Stage Review" variant="primary" disabled={!draft.trim()||req.length>4000} stageDraft={req}/><Button label="Reset" variant="secondary" onClick={()=>setDraft("")}/></Row></Stack>;',
  "```",
 ].join("\n");
 for(const [name,md,prompt] of [
  ["rewrite",rewrite,"帮我练习改写这段英文句子并可提交点评"],
  ["code-review",review,"请出一段英文代码评审练习并给我编辑区提交"],
 ] as const){
  const parsed=parseSourceFreeMarkdownReply(md);
  const proof=await probeCatalogInteraction(parsed.content,prompt,AbortSignal.timeout(8000));
  assert.ok(proof,name+" proof missing");
  assert.equal(proof.valid,true,name+": "+JSON.stringify(proof.issues));
  assert.equal(proof.editors,1,name+" editors");
  assert.equal(proof.edited,1,name+" edited");
  assert.equal(proof.reset,true,name+" reset");
  assert.equal(proof.stageDraft,true,name+" stageDraft");
 }
});

test("Metric v1.1 numeric presentation uses a validated explicit opt-in and never coerces legacy or lossy values",async()=>{
 const {resolveMetricNumericPresentation,validateInteractiveUiTree,BETTERME_UI_CATALOG_VERSION}=await import("@better-me/agent-contracts");
 assert.equal(BETTERME_UI_CATALOG_VERSION,"1.1.0");assert.equal(BETTERME_UI_CATALOG_SPECS.find(spec=>spec.name==="Metric")?.version,"1.1.0");
 const baseline={label:"Balance",numericDisplay:"intl-v1",motion:"auto",fractionDigits:2};
 for(const value of ["1,234.50","-12.50",12.345,Number.MAX_SAFE_INTEGER+1]){
  const tree=validateInteractiveUiTree({kind:"element",tag:"Metric",props:{...baseline,value,unit:"EUR"},children:[]});assert.ok(tree);assert.equal(tree.props.value,value);assert.equal(tree.props.unit,"EUR");assert.equal(tree.props.numericDisplay,undefined);assert.equal(resolveMetricNumericPresentation(tree.props),null);
 }
 const engine=await getQuickJS();const response=await evaluateInteractiveUiInQuickJs(engine,{blocks:[{blockIndex:0,source:'<Stack><Metric label="Value" value={-12.5} numericDisplay="intl-v1" motion="auto" fractionDigits={2}/><Metric label="Legacy" value="-$12.50" numericDisplay="intl-v1" motion="auto" fractionDigits={2}/></Stack>'}],state:{shared:{},locals:{}},env:{locale:"en",theme:"dark",reducedMotion:false}});
 assert.ok(response.ok);const tree=response.blocks[0]?.tree;assert.ok(tree);const numeric=findNode(tree,n=>n.tag==="Metric"&&n.props.label==="Value");assert.ok(numeric);assert.equal(resolveMetricNumericPresentation(numeric.props)?.value,-12.5);const legacy=findNode(tree,n=>n.tag==="Metric"&&n.props.label==="Legacy");assert.ok(legacy);assert.equal(legacy.props.value,"-$12.50");assert.equal(resolveMetricNumericPresentation(legacy.props),null);
});
