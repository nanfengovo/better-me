/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const { AgentMarkdownRenderer } = await import("../src/components/AgentMarkdownRenderer");
const dom = new Window({ url: "https://formula-fixture.invalid/" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

const render = (content: string) => renderToStaticMarkup(<AgentMarkdownRenderer content={content} isDark={false}/>);

test("legacy chat formulas render as accessible inline math in prose, emphasis, lists and tables", () => {
  const html = render(String.raw`起点 $y_0=0$，重力 **$g = 9.8\text{ m/s}^2$**。

- 分量 $v_y$

| 比例 | 角度 |
| --- | --- |
| $1/4$ | \(\theta\) |`);
  assert.equal(html.match(/<math\b/g)?.length, 5);
  assert.match(html, /<msub\b/);
  assert.match(html, /<msup\b/);
  assert.match(html, /<mfrac\b/);
  assert.match(html, /m\/s/);
  assert.doesNotMatch(html, /\$y_0|\$v_y|\$1\/4/);
  assert.match(html, /<strong[^>]*>.*<math\b/s);
  assert.match(html, /<td[^>]*>.*<math\b/s);
});

test("both display delimiters span lines, preserve signs and finish before adjacent text", () => {
  const html = render(String.raw`前文
$$
y = \frac{a}{2}t^2
- \sqrt{x}
$$
正文 \[v=\sin(\theta)\]。`);
  assert.equal(html.match(/data-math-display="true"/g)?.length, 2);
  assert.match(html, /<msqrt\b/);
  assert.match(html, /<mfrac\b/);
  assert.match(html, /正文/);
  assert.doesNotMatch(html, /<ul\b/);
});

test("currency, escaped delimiters, URLs, raw and fenced code stay literal", () => {
  const html = render("USD $10.20 to $20, $5-$6, \\$x\\$ [quote](https://example.com/$one$) `$x$`\n\n```js\nconst cost = '$price$'\n```");
  assert.doesNotMatch(html, /<math\b/);
  assert.match(html, /\$10.20 to \$20/);
  assert.match(html, /<code[^>]*>\$x\$<\/code>/);
  assert.match(html, /\$price\$/);
  assert.match(html, /href="https:\/\/example.com\/\$one\$"/);
});

test("invalid, unsafe, incomplete and oversized expressions remain text", async () => {
  const { MathFormula } = await import("../src/components/MathFormula");
  for (const source of [String.raw`\def\a{b}\a`, String.raw`\href{https://example.com}{x}`,
      String.raw`\includegraphics{remote}`, String.raw`\htmlClass{evil}{x}`, String.raw`\input{file}`,
      String.raw`\text{<img src=x onerror=alert(1)>}`, "\\frac{1}", "{".repeat(120) + "x" + "}".repeat(120), "z".repeat(8000)]) {
    const html = renderToStaticMarkup(<MathFormula source={source}/>);
    assert.doesNotMatch(html, /<math\b|<a\b|<img\b|<script\b|class="evil"/);
    assert.ok(html.length > 0);
  }
  const html = render("等待 $y_0=0");
  assert.match(html, /\$y_0=0/);
  assert.doesNotMatch(html, /<math\b/);
});

test("plot captions and bare equations share the offline renderer", async () => {
  const { MathFormula, renderMathText } = await import("../src/components/MathFormula");
  const html = renderToStaticMarkup(<div>{renderMathText(String.raw`使用 $g$ 和 \(v_0\) 计算`)}
    <MathFormula source={String.raw`y(t)=v_0 \cdot \sin(\theta)t - \frac{1}{2}gt^2`} display/>
  </div>);
  assert.equal(html.match(/<math\b/g)?.length, 3);
  assert.equal(html.match(/data-math-display="true"/g)?.length, 1);
  assert.doesNotMatch(html, /<script|<img|<iframe/);
});

test("old escaped Markdown line breaks do not corrupt TeX commands", () => {
  const html = render(String.raw`角度 $\theta \neq \nu$。\n\n## 单位\n$9.8 \text{ m/s}^2$`);
  assert.equal(html.match(/<math\b/g)?.length, 2);
  assert.match(html, /<h3\b/);
  assert.match(html, /m\/s/);
});

test("streaming an unfinished display does not freeze a mistaken Markdown boundary", async () => {
  const { createRoot } = await import("react-dom/client");
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  const first = "前文 $v_0$\n\n$$\nx = y\n\n";
  try {
    await React.act(async () => root.render(<AgentMarkdownRenderer content={first}/>));
    assert.equal(element.querySelectorAll(".bm-math").length, 1);
    assert.match(element.textContent!, /\$\$/);
    await React.act(async () => root.render(<AgentMarkdownRenderer content={first + "- 2\n$$\n后文"}/>));
    assert.equal(element.querySelectorAll(".bm-math").length, 2);
    assert.equal(element.querySelectorAll("ul").length, 0);
    assert.match(element.textContent!, /后文/);
  } finally {
    await React.act(async () => root.unmount());
    element.remove();
  }
});

test("absolute-value bars in a formula do not shift neighbouring table cells", () => {
  const html = render("| 表达式 | 说明 |\n| --- | --- |\n| $|x|$ | 绝对值 |");
  assert.equal(html.match(/<td\b/g)?.length, 2);
  assert.match(html, /<math\b/);
  assert.match(html, /绝对值/);
});
