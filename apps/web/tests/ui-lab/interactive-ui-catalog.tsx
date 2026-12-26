/** @jsxRuntime automatic */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import "../../src/theme.css";
import "../../src/themes/workspace-theme.css";
import "../../src/design-system/tokens.css";
import "../../src/design-system/primitives.css";
import "../../src/components/agent-companion.css";
import { UiPreferencesProvider, useUiPreferences } from "../../src/lib/ui-preferences";
import { WORKSPACE_THEMES } from "../../src/themes/workspace-theme";
import { AgentMarkdownRenderer } from "../../src/components/AgentMarkdownRenderer";

const PR_READING_MARKDOWN = `为你整理了 3 道职场 PR 阅读理解题。先选出答案再提交，系统会在原文中直接高亮对应依据。

\`\`\`bm-ui
const qs = [
  {
    q: "What did Maya notice during the code review?",
    opts: [
      "A. The cache key was missing the tenant ID.",
      "B. The tenant ID changed on Thursday.",
      "C. The regression test used the wrong release date."
    ],
    ans: 0,
    quote: "Maya noticed that the cache key did not include the tenant ID.",
    why: "第一句明确指出 Maya 在周二的代码评审中发现缓存键缺少 tenant ID。"
  },
  {
    q: "Why did the team postpone the release?",
    opts: [
      "A. Production data was corrupted.",
      "B. To add a regression test before shipping.",
      "C. Code review was incomplete."
    ],
    ans: 1,
    quote: "The team postponed the release until Thursday to add a regression test.",
    why: "第二句说明推迟到周四发布的直接原因是补充回归测试。"
  },
  {
    q: "Was any production data affected?",
    opts: [
      "A. Yes, one tenant was affected.",
      "B. Cached records had to be restored.",
      "C. No production data was affected."
    ],
    ans: 2,
    quote: "No production data was affected.",
    why: "末句直接给出结论：没有任何生产数据受到影响。"
  }
];
const [idx, setIdx] = useValue("qIdx", 0);
const [picks, setPicks] = useValue("picks", {});
const [submitted, setSubmitted] = useValue("submitted", {});
const cur = qs[idx];
const done = Object.keys(submitted).length;
const isSub = submitted[idx] !== undefined;
const isOk = isSub && submitted[idx] === cur.ans;

return (
  <Stack gap="md">
    <Row justify="between">
      <Heading level={2} text="职场英文 · PR 阅读理解" />
      <Badge label={\`第 \${idx + 1} / \${qs.length} 题\`} tone="accent" />
    </Row>
    <Progress label="练习进度" value={done} max={qs.length} unit="题" tone={done === qs.length ? "good" : "accent"} />
    <Callout title="PR 原文" highlightText={isSub ? cur.quote : ""}>
      During Tuesday's code review, Maya noticed that the cache key did not include the tenant ID. The team postponed the release until Thursday to add a regression test. No production data was affected.
    </Callout>
    <Radio
      label={cur.q}
      value={picks[idx]}
      disabled={isSub}
      options={cur.opts.map((label, i) => ({
        value: i,
        label,
        tone: isSub ? (i === cur.ans ? "good" : picks[idx] === i ? "bad" : "neutral") : "neutral"
      }))}
      onChange={(v) => !isSub && setPicks({ ...picks, [idx]: v })}
    />
    {isSub && (
      <Callout tone={isOk ? "good" : "warn"} title={isOk ? "回答正确 · 原文依据已高亮" : "回答有偏差 · 请核对原文高亮句"}>
        {cur.why}
      </Callout>
    )}
    <Row justify="between">
      <Row gap="sm">
        <Button label="上一题" variant="ghost" size="sm" disabled={idx === 0} onClick={() => setIdx(idx - 1)} />
        <Button label="下一题" variant="secondary" size="sm" disabled={idx === qs.length - 1} onClick={() => setIdx(idx + 1)} />
      </Row>
      <Button
        label={isSub ? "已提交" : "提交答案"}
        variant="primary"
        size="sm"
        disabled={isSub || picks[idx] === undefined}
        onClick={() => setSubmitted({ ...submitted, [idx]: picks[idx] })}
      />
    </Row>
    {done > 0 && (
      <Row justify="end">
        <Button
          label="带练习结果继续追问"
          variant="secondary"
          size="sm"
          stageDraft={\`我刚完成了 PR 阅读理解练习（已提交 \${done}/\${qs.length} 题），请围绕第 \${idx + 1} 题帮我进一步拆解难点表达。\`}
        />
      </Row>
    )}
  </Stack>
);
\`\`\`

下面的实时统计块与上方练习通过 \`useValue\` 跨区共享状态：

\`\`\`bm-ui
const [submitted] = useValue("submitted", {});
const done = Object.keys(submitted).length;
return (
  <Grid min={120}>
    <Metric label="已提交题数" value={String(done)} unit="/ 3 题" tone={done > 0 ? "good" : "neutral"} />
    <Metric label="新增模型调用" value="0" unit="次" />
    <Metric label="执行环境" value="QuickJS" unit="WASM" tone="accent" />
  </Grid>
);
\`\`\`
`;

const CATALOG_DEMO_MARKDOWN = `下面在一个 Markdown 回复里演示 24 组件目录的跨控件实时联动（全部在浏览器本地 QuickJS-WASM 沙箱中计算）：

\`\`\`bm-ui
const [dau, setDau] = useState(600);
const [hours, setHours] = useState(18);
const [tab, setTab] = useState("budget");
const [checks, setChecks] = useState([true, false, false]);
const [showNote, setShowNote] = useState(true);
const [draft, setDraft] = useState("We postponed the release until Thursday to add a regression test.");
const [pos, setPos] = useState(900);

const apiCost = Math.round(dau * 0.55);
const infraCost = Math.round(90 + dau * 0.12);
const logCost = Math.round(40 + dau * 0.05);
const total = apiCost + infraCost + logCost;
const weeks = (80 / hours).toFixed(1);
const doneChecks = checks.filter(Boolean).length;

return (
  <Stack gap="md">
    <Row justify="between">
      <Heading level={2} text="24 组件目录 · 综合联动演示" />
      <Tabs value={tab} options={[{value:"budget",label:"成本估算"},{value:"inputs",label:"自由输入与图形"}]} onChange={setTab} />
    </Row>
    {tab === "budget" ? (
      <Stack gap="md">
        <Grid min={120}>
          <Metric label="月度估算" value={\`¥\${total}\`} unit="/ 月" tone={total > 1800 ? "warn" : "good"} />
          <Metric label="开发周期" value={weeks} unit="周" />
          <Metric label="清单进度" value={\`\${doneChecks}/3\`} unit="项" tone="accent" />
        </Grid>
        <Grid cols={2}>
          <Slider label="日活用户 (DAU)" min={100} max={4000} step={100} value={dau} unit="人" onChange={setDau} />
          <Slider label="每周投入工时" min={5} max={40} step={1} value={hours} unit="小时" onChange={setHours} />
        </Grid>
        <Chart kind="bar" labels={["模型推理","云端主机","日志存储"]} data={[apiCost, infraCost, logCost]} unit="¥" />
        <Table columns={["模块","状态","月费用"]} rows={[["模型推理","实时联动",\`¥\${apiCost}\`],["云端主机","自动伸缩",\`¥\${infraCost}\`],["日志存储","本地优先",\`¥\${logCost}\`]]} />
        <Checkbox label="收敛 24 组件 Registry 元数据" checked={checks[0]} onChange={(v) => setChecks([v, checks[1], checks[2]])} />
        <Checkbox label="移除自由对话求职壳与正则门禁" checked={checks[1]} onChange={(v) => setChecks([checks[0], v, checks[2]])} />
      </Stack>
    ) : (
      <Stack gap="md">
        <Row justify="between">
          <Switch label="显示写作提示" checked={showNote} onChange={setShowNote} />
          <Badge label="自由输入原语已就绪" tone="good" />
        </Row>
        {showNote && <Accordion title="英文改写要点" defaultOpen={true}><Text text="保持原意不变，优先使用主动/精准技术动词。" /></Accordion>}
        <Textarea label="我的英文改写草稿" rows={2} value={draft} onChange={setDraft} />
        <Scene viewBox="0 0 360 90" label="动态矢量画布">
          <line x1={20} y1={70} x2={340} y2={70} stroke="currentColor" strokeWidth={1.5} />
          <circle cx={20 + Math.round((pos / 3000) * 320)} cy={40} r={12} fill="#0ea5e9" />
        </Scene>
        <Timeline label="时间轴预览" durationMs={3000} positionMs={pos} onSeek={setPos} />
      </Stack>
    )}
  </Stack>
);
\`\`\`
`;

const OPEN_HTML_APP_MARKDOWN = `下面是用独立源隔离沙箱（\`bm-html\`）承载的开放式小应用示例——**聚餐账单分摊剪贴板**，运行在 \`sandbox="allow-scripts"\`（无 \`allow-same-origin\`）、零网络 CSP 下，并自动跟随宿主明暗主题：

\`\`\`bm-html
<title>聚餐账单分摊剪贴板</title>
<style>
  .pad{padding:16px;display:grid;gap:12px}
  .top{display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px dashed var(--ui-border-strong,#9fb1c9);padding-bottom:8px}
  .brand{font-weight:700;letter-spacing:.03em;font-size:14px}
  .sub{font-size:11.5px;color:var(--ui-text-muted,#52627a)}
  .items{display:grid;gap:6px}
  .item{display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border-radius:8px;background:var(--ui-surface-raised,#f6f9fd);border:1px solid var(--ui-border,#d5dfec);font-size:13px}
  .controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
  .tips{display:flex;gap:5px;flex-wrap:wrap}
  .tip{border:1px solid var(--ui-border,#d5dfec);background:var(--ui-surface,#fff);color:var(--ui-text,#0f172a);border-radius:7px;padding:4px 10px;font-size:12px;cursor:pointer}
  .tip.active{background:var(--ui-action,#1364c8);border-color:var(--ui-action,#1364c8);color:var(--ui-on-action,#fff)}
  .people{display:flex;align-items:center;gap:6px;font-size:12.5px}
  .step{width:26px;height:26px;border-radius:7px;border:1px solid var(--ui-border,#d5dfec);background:var(--ui-surface,#fff);cursor:pointer}
  .summary{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--ui-border,#d5dfec);border:1px solid var(--ui-border,#d5dfec);border-radius:10px;overflow:hidden}
  .cell{background:var(--ui-surface,#fff);padding:9px 11px}
  .cell small{display:block;font-size:11px;color:var(--ui-text-muted,#52627a)}
  .cell strong{font-size:17px;font-variant-numeric:tabular-nums}
  .cell.accent strong{color:var(--ui-accent,#0b5cab)}
</style>
<div class="pad">
  <div class="top">
    <span class="brand">THE DINNER LEDGER</span>
    <span class="sub">无网络隔离 · 实时主题联动</span>
  </div>
  <div class="items">
    <div class="item"><span>玛格丽特披萨 ×2</span><strong>$28.00</strong></div>
    <div class="item"><span>黑胡椒芝士意面</span><strong>$16.00</strong></div>
    <div class="item"><span>番茄伏特加通心粉</span><strong>$17.00</strong></div>
    <div class="item"><span>田园沙拉 &amp; 餐酒</span><strong>$38.00</strong></div>
  </div>
  <div class="controls">
    <div class="tips" id="tips">
      <button type="button" class="tip" data-tip="0">无小费</button>
      <button type="button" class="tip" data-tip="15">15%</button>
      <button type="button" class="tip active" data-tip="18">18%</button>
      <button type="button" class="tip" data-tip="20">20%</button>
    </div>
    <div class="people">
      <span>人数</span>
      <button type="button" class="step" id="minus">−</button>
      <strong id="count">5</strong>
      <button type="button" class="step" id="plus">+</button>
    </div>
  </div>
  <div class="summary">
    <div class="cell"><small>小计 + 税 ($8.78)</small><strong id="subtotal">$107.78</strong></div>
    <div class="cell"><small>含小费总计</small><strong id="total">$125.60</strong></div>
    <div class="cell accent"><small>每人应付</small><strong id="each">$25.12</strong></div>
  </div>
</div>
<script>
  var base = 99, tax = 8.78, tipPct = 18, people = 5;
  function render(){
    var total = base + tax + base * tipPct / 100;
    document.getElementById('count').textContent = String(people);
    document.getElementById('total').textContent = '$' + total.toFixed(2);
    document.getElementById('each').textContent = '$' + (total / people).toFixed(2);
    var btns = document.querySelectorAll('.tip');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', Number(btns[i].dataset.tip) === tipPct);
    }
  }
  document.getElementById('tips').addEventListener('click', function(e){
    var btn = e.target.closest('.tip');
    if (!btn) return;
    tipPct = Number(btn.dataset.tip);
    render();
  });
  document.getElementById('minus').addEventListener('click', function(){ people = Math.max(1, people - 1); render(); });
  document.getElementById('plus').addEventListener('click', function(){ people = Math.min(20, people + 1); render(); });
  render();
</script>
\`\`\`
`;

function LabShell() {
  const { theme, setTheme, workspaceThemeId, setWorkspaceThemeId } = useUiPreferences();
  const [scenario, setScenario] = useState<"reading" | "catalog" | "html">("reading");
  const [stagedDraft, setStagedDraft] = useState("");
  const isDark = theme === "dark";

  return (
    <div style={{ minHeight: "100dvh", background: "var(--ui-canvas)", color: "var(--ui-text)", padding: "20px 16px" }}>
      <div style={{ maxWidth: 740, margin: "0 auto", display: "grid", gap: 16 }}>
        <header
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "12px 16px",
            borderRadius: 14,
            background: "var(--ui-surface)",
            border: "1px solid var(--ui-border)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 14 }}>BetterMe 自由对话 · 实机 QuickJS-WASM 验收集</strong>
            <div style={{ display: "inline-flex", gap: 4 }}>
              <button
                type="button"
                className="bm-iui-btn"
                data-size="sm"
                data-variant={scenario === "reading" ? "primary" : "secondary"}
                onClick={() => setScenario("reading")}
              >
                PR 阅读理解
              </button>
              <button
                type="button"
                className="bm-iui-btn"
                data-size="sm"
                data-variant={scenario === "catalog" ? "primary" : "secondary"}
                onClick={() => setScenario("catalog")}
              >
                24 组件联动
              </button>
              <button
                type="button"
                className="bm-iui-btn"
                data-size="sm"
                data-variant={scenario === "html" ? "primary" : "secondary"}
                onClick={() => setScenario("html")}
              >
                开放微应用 (bm-html)
              </button>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {WORKSPACE_THEMES.map((item) => (
              <button
                key={item.id}
                type="button"
                className="bm-iui-btn"
                data-size="sm"
                data-variant={workspaceThemeId === item.id ? "primary" : "ghost"}
                onClick={() => setWorkspaceThemeId(item.id)}
              >
                {item.name.zh}
              </button>
            ))}
            <button
              type="button"
              className="bm-iui-btn"
              data-size="sm"
              data-variant="secondary"
              data-testid="lab-theme-toggle"
              onClick={() => setTheme(isDark ? "light" : "dark")}
            >
              {isDark ? "🌙 深色" : "☀️ 浅色"}
            </button>
          </div>
        </header>

        <section
          className="agent-companion-chat"
          data-free-dialogue="true"
          style={{
            borderTop: 0,
            padding: 18,
            borderRadius: 16,
            background: "var(--ui-surface)",
            border: "1px solid var(--ui-border)",
          }}
        >
          <article className="agent-companion-chat-message is-assistant">
            <AgentMarkdownRenderer
              key={scenario}
              content={scenario === "reading" ? PR_READING_MARKDOWN : scenario === "catalog" ? CATALOG_DEMO_MARKDOWN : OPEN_HTML_APP_MARKDOWN}
              replyId={`lab-${scenario}`}
              scopeKey="ui-lab"
              isDark={isDark}
              onStageDraft={(text) => {
                setStagedDraft(text);
                return true;
              }}
            />
          </article>
        </section>
        {stagedDraft && (
          <div
            data-testid="lab-staged-draft"
            style={{
              padding: "10px 14px",
              borderRadius: 12,
              background: "var(--ui-surface)",
              border: "1px solid var(--ui-border)",
              fontSize: 13,
            }}
          >
            <strong>已暂存到输入框（未自动发送）：</strong> {stagedDraft}
          </div>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
    <LabShell />
  </UiPreferencesProvider>,
);
