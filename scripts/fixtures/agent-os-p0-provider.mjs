// The provider is the only simulated conversation participant. Each UI send
// gets a single-use expectation. Any silent retry or wrong model is a failure.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";

const surface = (...source) => ["\x60\x60\x60bm-ui", ...source, "\x60\x60\x60"].join("\n");
const question = surface(
  'const [choice, choose] = useState("");',
  'const [done, finish] = useState(false);',
  'return <Stack gap="md">',
  '  <Heading text="Handoff review" level={2}/>',
  '  <Radio label="When will the update ship?" options={["Thursday","Friday"]} value={choice} disabled={done} onChange={choose}/>',
  '  <Button label="Check answer" variant="primary" disabled={!choice || done} onClick={()=>finish(true)}/>',
  '  {done && <Text text={choice==="Friday" ? "Correct. The note says Friday." : "Try again. Thursday is for testing."}/>} ',
  '  <Button label="Start again" variant="secondary" onClick={()=>{choose("");finish(false);}}/>',
  '</Stack>;',
);
const writing = surface(
  'const [draft, setDraft] = useState("");',
  'return <Stack gap="md">',
  '  <Heading text="Review a cache change" level={2}/>',
  '  <Textarea label="Code review comment" rows={4} value={draft} onChange={setDraft}/>',
  '  <Button label="Prepare feedback" disabled={!draft.trim()} stageDraft={"Review my draft.\\n"+draft}/>',
  '</Stack>;',
);
const recovery = surface(
  'const [n, setN] = useState(3);',
  'return <Stack><Slider label="Boxes" min={1} max={9} value={n} step={1} onChange={setN}/><Text text={String(n*2)+" labels"}/></Stack>;',
);

export const scenarios = {
  ...Object.fromEntries([402, 429, 503].map(status => ["http" + status, {
    prompt: "请解释虚构订单编号 X-" + status + " 的用途。", body: "", status,
  }])),
  textOnly: {
    prompt: "请用纯文本回答，解释一次操作。",
    prose: "The status changed only once.",
    body: JSON.stringify({ kind: "reply", content:
      "The status changed only once.\n\n\x60\x60\x60bm-form\n{\"label\":\"HIDDEN_INPUT\"}\n\x60\x60\x60" }),
  },
  reading: {
    prompt: "阅读这段虚构通知：Testing starts Thursday. The update ships Friday. 出一道可选答案的交互题，提交后显示原文依据，允许重新作答。只用题内信息。",
    prose: "Read the short release note before choosing a day.",
    body: question,
    form: { items: [{
      prompt: "When will the update ship?", options: ["Thursday", "Friday"], answer: "Friday",
      explanation: "Thursday is for testing.", evidence: "The update ships Friday.",
    }] },
  },
  writing: {
    prompt: "用虚构项目练习英文代码评审。给我可编辑的多行写作区，允许我写好后把内容放到聊天草稿，再由我手动发送给你。",
    prose: "The cache misses the tenant identifier. Write a polite suggestion.",
    body: writing,
    // Some models copy part of the instruction into the answer field.
    form: { label: "Code review comment", placeholder: "Write a short comment", initial: "用虚构项目练习英文代码评审。" },
  },
  review: {
    prose: "Your question is polite and identifies the missing tenant identifier.",
    body: "Consider asking for a regression test as well.",
    requiredInput: "Please also check the tone of my question.",
  },
  partial: {
    prompt: "请为虚构仓库生成可拖动的箱数滑杆和对应标签数量，每箱两个标签。只用给定的假设，不使用任何工具。",
    prose: "Each box needs two labels.",
    retainedText: "Sample carton A",
    body: [
      surface('return <Text text="Sample carton A"/>;'),
      surface('return <UnknownFixtureTag text="REJECTED_UI_MUST_STAY_HIDDEN"/>;'),
    ].join("\n\n"),
  },
  recovery: {
    requiredInput: "请仅补齐上一条回复中未通过校验的",
    prose: "Adjust the box count below.",
    body: recovery,
  },
};

export async function startProvider(wire = "bm-form") {
  const apiKey = "p0-test-" + randomBytes(16).toString("hex");
  // Career runtime bindings classify loopback OpenAI models as "unknown"
  // unless the synthetic model explicitly advertises cloud capability.
  // Its only endpoint remains the private loopback socket below.
  const model = "p0-fixture-cloud";
  const calls = [], failures = [];
  const rejected = Promise.withResolvers();
  const reject = reason => {
    failures.push(reason);
    rejected.resolve(reason);
  };
  let expected, browserOrigin;
  const listener = http.createServer(async (req, res) => {
    try {
      if (req.headers.origin !== undefined) {
        assert.ok(browserOrigin && req.headers.origin === browserOrigin, "Unexpected fixture request origin");
        res.setHeader("Access-Control-Allow-Origin", browserOrigin);
        res.setHeader("Access-Control-Allow-Headers", "authorization,content-type");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      }
      if (req.method === "OPTIONS") return res.end();
      if (req.method === "GET" && req.url === "/v1/models") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ object: "list", data: [{ id: model, object: "model" }] }));
      }
      assert.ok(req.headers.authorization === "Bearer " + apiKey, "Unexpected synthetic credential");
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/chat/completions");
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        assert.ok(body.length < 1_000_000, "Unbounded fixture payload");
      }
      const input = JSON.parse(body);
      assert.equal(input.model, model);
      const active = expected;
      expected = undefined;
      assert.ok(active, "Unexpected extra model call");
      const { name, barrier } = active;
      const scenario = scenarios[name];
      const messages = input.messages.filter(m => m.role === "user").map(m => m.content);
      assert.ok(messages.length, "No user turn");
      const last = JSON.stringify(messages.at(-1));
      if (scenario.requiredInput) assert.ok(last.includes(scenario.requiredInput), "Missing explicit follow-up");
      if (scenario.prompt) assert.ok(last.includes(scenario.prompt), "Prompt not relayed");
      const instructions = input.messages.filter(m => ["system", "developer"].includes(m.role)).map(m => m.content).join("\n");
      const form = scenario.form && wire === "bm-form";
      if (form) assert.ok(instructions.includes("bm-form"), "Host did not request data-only controls");
      if (name === "review") {
        assert.ok(last.includes("Could we include the tenant identifier?") && last.includes("sharing an entry across users."),
          "Staged multiline draft did not reach the provider");
      }
      const reply = form ? ["\x60\x60\x60bm-form", JSON.stringify(scenario.form), "\x60\x60\x60"].join("\n") : scenario.body;
      const record = {
        name, stream: input.stream === true, sent: false, released: false,
        intent: /按 latestRequest 分类|你还没有权限执行、生成成品或与用户直接交谈/.test(instructions) || last.includes("latestRequest"),
        format: form ? "bm-form" : scenario.body.startsWith("\x60\x60\x60bm-ui") ? "bm-ui" : "text",
      };
      calls.push(record);
      assert.equal(record.intent, false, "Unexpected planner dispatch");
      assert.equal(record.stream, true, "Ordinary chat should request streaming");
      if (scenario.status) {
        record.sent = record.released = true;
        record.status = scenario.status;
        res.writeHead(scenario.status, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "SYNTH_PRIVATE_UPSTREAM", code: "synthetic" } }));
      }
      res.setHeader("Content-Type", "text/event-stream");
      res.flushHeaders();
      const send = (text, finish = null) => res.write("data: " + JSON.stringify({
        id: "completion-" + name, object: "chat.completion.chunk", created: 1, model,
        choices: [{ index: 0, delta: { content: text }, finish_reason: finish }],
      }) + "\n\n");
      if (name === "textOnly") {
        assert.match(instructions, /text-only/i);
        assert.doesNotMatch(instructions, /bm-form/i);
      } else send(scenario.prose + "\n\n");
      send(reply + "\n");
      record.sent = true;
      if (barrier) {
        const timeout = setTimeout(() => {
          reject("The renderer missed the provisional output deadline");
          barrier.resolve();
        }, 30_000);
        try { await barrier.promise; } finally { clearTimeout(timeout); }
      }
      record.released = true;
      send("", "stop");
      res.end("data: [DONE]\n\n");
    } catch (error) {
      reject(error instanceof assert.AssertionError ? error.message.slice(0, 140) : "Synthetic protocol mismatch");
      if (!res.headersSent) res.writeHead(400);
      res.end("Unexpected synthetic dispatch");
    }
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  return {
    origin: "http://127.0.0.1:" + listener.address().port, apiKey, model, calls, failures,
    setBrowserOrigin(origin) { browserOrigin = origin; },
    waitForUi(result) {
      return Promise.race([result, rejected.promise.then(reason => { throw Error(reason); })]);
    },
    expect(name, hold = false) {
      assert.ok(!expected && Object.hasOwn(scenarios, name));
      const barrier = hold ? Promise.withResolvers() : undefined;
      expected = { name, barrier };
      return () => barrier?.resolve();
    },
    async close() {
      listener.close();
      listener.closeAllConnections();
      await once(listener, "close");
    },
  };
}
