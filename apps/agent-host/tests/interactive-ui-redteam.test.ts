import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getQuickJS } from "quickjs-emscripten";
import {
  buildIsolatedHtmlAppSrcDoc,
  evaluateInteractiveUiInQuickJs,
  INTERACTIVE_HTML_CSP,
  INTERACTIVE_HTML_LIMITS,
  sanitizeInteractiveHtmlThemeVars,
  validateInteractiveHtmlApp,
  type InteractiveUiElementNode,
} from "@better-me/agent-contracts";
import { IsolatedNativeProcess } from "../src/native-tools/process.js";
import { nativeProcessStopReceipt } from "../src/native-tools/dispatch-observation.js";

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

const ENV = { locale: "zh" as const, theme: "light" as const, reducedMotion: false };

test("Red-team: QuickJS guest blocks exfil APIs, host escapes, dangerous tags, and inline styles", async () => {
  const engine = await getQuickJS();

  const probeSource = `
    const leaked = [
      typeof fetch,
      typeof XMLHttpRequest,
      typeof WebSocket,
      typeof EventSource,
      typeof navigator,
      typeof window,
      typeof document,
      typeof process,
      typeof require,
    ].join(",");
    return <Text text={leaked} />;
  `;
  const probe = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: probeSource }],
    env: ENV,
  });
  assert.equal(probe.ok, true);
  assert.equal(probe.blocks[0]!.tree?.props.text, "undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined");

  // Disallowed HTML/SVG escape tags must fail closed
  const badTags = [
    '<script>alert(1)</script>',
    '<iframe src="https://evil.example" />',
    '<img src="x" onerror="alert(1)" />',
    '<svg><foreignObject><div /></foreignObject></svg>',
    '<a href="javascript:alert(1)" />',
    '<form action="https://evil.example" />',
    '<object data="evil.swf" />',
  ];
  for (const snippet of badTags) {
    const res = evaluateInteractiveUiInQuickJs(engine, {
      blocks: [{ blockIndex: 0, source: `return ${snippet};` }],
      env: ENV,
    });
    const block = res.blocks[0]!;
    if (block.ok && block.tree) {
      // If the outer tag aliases Scene, dangerous inner children must be stripped completely.
      assert.equal(findNode(block.tree, (n) => /foreignObject|script|iframe|img|div|form|object/i.test(n.tag)), undefined, `Dangerous child survived: ${snippet}`);
    } else {
      assert.equal(block.ok, false, `Expected tag rejected: ${snippet}`);
    }
  }

  // Raw inline style prop must be stripped by host validator
  const styled = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'return <Text text="ok" style={{ position: "fixed", inset: 0 }} />;' }],
    env: ENV,
  });
  assert.equal(styled.ok, true);
  assert.equal(styled.blocks[0]!.tree?.props.style, undefined);
});

test("Red-team: QuickJS guest survives prototype pollution, memory bomb, recursion bomb, and infinite loop", async () => {
  const engine = await getQuickJS();

  const protoAttack = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'const o = {}; o.__proto__.polluted = "yes"; return <Text text="ok" />;' }],
    env: ENV,
  });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(protoAttack.ok, true);

  // Memory bomb (caught per-block so healthy sibling blocks survive)
  const memBomb = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'const a = new Array(50000000).fill(1); return <Text text={String(a.length)} />;' }],
    env: ENV,
  });
  assert.equal(memBomb.ok === false || memBomb.blocks[0]?.ok === false, true);

  // Deep recursion bomb (caught per-block or at VM level)
  const recBomb = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'function f(n){ return f(n+1)+1; } return <Text text={String(f(0))} />;' }],
    env: ENV,
  });
  assert.equal(recBomb.ok === false || recBomb.blocks[0]?.ok === false, true);

  // Infinite loop watchdog
  const loop = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'while(true){} return <Text text="never" />;' }],
    env: ENV,
  });
  assert.equal(loop.ok, false);
  assert.equal(loop.error, "quickjs_runtime_error");

  // StageDraft prop preserved cleanly on Button
  const staged = evaluateInteractiveUiInQuickJs(engine, {
    blocks: [{ blockIndex: 0, source: 'return <Button label="Send draft" stageDraft="Draft summary" />;' }],
    env: ENV,
  });
  assert.equal(staged.ok, true);
  const btn = findNode(staged.blocks[0]!.tree!, (n) => n.tag === "Button");
  assert.equal(btn?.props.stageDraft, "Draft summary");
});

test("Red-team: bm-html validator blocks CSP overrides, external URLs, network APIs, and cookie/frame escapes", () => {
  const maliciousCases: [string, string][] = [
    ["csp_override_forbidden", '<meta http-equiv="Content-Security-Policy" content="default-src *"><div>hi</div>'],
    ["base_tag_forbidden", '<base href="https://evil.example/"><div>hi</div>'],
    ["external_url_forbidden", '<script src="https://evil.example/a.js"></script>'],
    ["external_url_forbidden", '<img src="https://evil.example/pixel.png">'],
    ["external_url_forbidden", '<a href="javascript:alert(1)">click</a>'],
    ["external_import_forbidden", '<style>@import url("https://evil.example/x.css");</style>'],
    ["external_css_url_forbidden", '<style>body{background:url(https://evil.example/bg.png)}</style>'],
    ["network_api_forbidden", '<script>fetch("/api/secret")</script>'],
    ["network_api_forbidden", '<script>new XMLHttpRequest()</script>'],
    ["network_api_forbidden", '<script>new WebSocket("wss://evil.example")</script>'],
    ["network_api_forbidden", '<script>new EventSource("/stream")</script>'],
    ["network_api_forbidden", '<script>navigator.sendBeacon("/x")</script>'],
    ["frame_escape_forbidden", '<script>window.top.location="https://evil.example"</script>'],
    ["frame_escape_forbidden", '<script>window.parent.document.body</script>'],
    ["cookie_access_forbidden", '<script>const c = document.cookie;</script>'],
    ["html_size_limit_exceeded", `<div>${"x".repeat(INTERACTIVE_HTML_LIMITS.maxBytes + 10)}</div>`],
  ];

  for (const [expectedCode, html] of maliciousCases) {
    const res = validateInteractiveHtmlApp(html);
    assert.equal(res.ok, false, `Expected rejection (${expectedCode}) for: ${html.slice(0, 60)}`);
    if (!res.ok) assert.equal(res.error, expectedCode);
  }

  // Valid self-contained mini-app passes and gets strict CSP + sanitized theme vars + nonce bridge
  const clean = validateInteractiveHtmlApp("<title>Bill Splitter</title><div>Ready</div>");
  assert.equal(clean.ok, true);
  if (clean.ok) {
    assert.equal(clean.title, "Bill Splitter");
    const sanitized = sanitizeInteractiveHtmlThemeVars({
      "--ui-surface": "#111827",
      "--bm-accent": "rgba(19, 100, 200, 0.2)",
      "--evil-var": "red",
      "--ui-text": "red; background:url(https://evil.example)",
    });
    assert.deepEqual(sanitized, {
      "--ui-surface": "#111827",
      "--bm-accent": "rgba(19, 100, 200, 0.2)",
    });

    const srcDoc = buildIsolatedHtmlAppSrcDoc({
      html: clean.html,
      nonce: "nonce-test-123",
      isDark: true,
      themeVars: sanitized,
    });
    assert.ok(srcDoc.includes(INTERACTIVE_HTML_CSP.replace(/"/g, "&quot;")));
    assert.ok(srcDoc.includes("--ui-surface:#111827;"));
    assert.ok(srcDoc.includes('"nonce-test-123"'));
    assert.ok(!srcDoc.includes("--evil-var"));
    assert.ok(!srcDoc.includes("evil.example"));
  }
});

test("CLI firstProgressTimeoutMs extends wait before first frame and snaps back to noProgressTimeoutMs afterward", { skip: process.platform !== "darwin", timeout: 12_000 }, async (t) => {
  const runner = new IsolatedNativeProcess();
  if (!(await runner.isolation())) {
    t.skip("OS sandbox unavailable");
    return;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bm-first-progress-"));
  try {
    // Early lifecycle frame (`step_started`) advances progressVersion while hasContentProgress stays false:
    // the extended firstProgressTimeoutMs window must remain active until real content arrives.
    let progress = 0;
    let hasContent = false;
    const result = await runner.run({
      command: process.execPath,
      args: [
        "--max-old-space-size=64",
        "-e",
        "setTimeout(() => process.stdout.write('step\\n'), 150); setTimeout(() => process.stdout.write('ok\\n'), 1350);",
      ],
      directory,
      hosts: [],
      timeoutMs: 5_000,
      noProgressTimeoutMs: 700,
      firstProgressTimeoutMs: 2_500,
      hasContentProgress: () => hasContent,
      progressVersion: () => progress,
      onOutput: (chunk) => {
        progress++;
        if (chunk.includes("ok")) hasContent = true;
      },
    });
    assert.ok(result.includes("ok"));
    assert.ok(progress >= 2);
    assert.equal(hasContent, true);

    // After first content frame arrives, subsequent silence must trip the shorter noProgressTimeoutMs
    let seen = 0;
    let seenContent = false;
    await assert.rejects(
      runner.run({
        command: process.execPath,
        args: ["--max-old-space-size=64", "-e", "process.stdout.write('first\\n'); setInterval(() => {}, 1000)"],
        directory,
        hosts: [],
        timeoutMs: 5_000,
        noProgressTimeoutMs: 600,
        firstProgressTimeoutMs: 3_000,
        hasContentProgress: () => seenContent,
        progressVersion: () => seen,
        onOutput: () => {
          if (seen === 0) {
            seen = 1;
            seenContent = true;
          }
        },
      }),
      (err) => nativeProcessStopReceipt(err)?.timeoutKind === "no_observed_progress",
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
