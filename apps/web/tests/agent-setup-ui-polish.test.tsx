import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { parseFactBase } from "@better-me/core";
import type { EvidenceWorkspace } from "../src/lib/requirement-evidence";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
const { RequirementEvidencePanel } = await import("../src/components/RequirementEvidencePanel");

const evidenceCss = readFileSync(new URL("../src/components/requirement-evidence.css", import.meta.url), "utf8");
const compactCss = readFileSync(new URL("../src/components/advisor-compact.css", import.meta.url), "utf8");

test("requirement-evidence.css and advisor-compact.css enforce single-line custom selects, bounded setup height, and scroll-safe motion", () => {
  const activeCss = evidenceCss.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(activeCss, /transition\s*:\s*all\b/i, "never use transition: all");
  assert.doesNotMatch(activeCss, /backdrop-filter\s*:/i, "never inject backdrop-filter inside scrollable setup panels");
  assert.match(evidenceCss, /\.requirement-evidence\s+\.req-evidence-select-shell\s+select\s*\{[^}]*appearance:\s*none/s);
  assert.match(evidenceCss, /\.requirement-evidence\s+\.req-evidence-select-shell\s+select\s*\{[^}]*height:\s*38px/s);
  assert.match(evidenceCss, /details\.requirement-evidence\s*>\s*summary::-webkit-details-marker/);
  assert.match(evidenceCss, /details\.advisor-job-options\s*>\s*summary::-webkit-details-marker/);
  assert.match(evidenceCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)/);
  assert.match(evidenceCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(compactCss, /@import\s+"\.\/requirement-evidence\.css";/);
  assert.match(compactCss, /\.advisor-panes\[data-setup-single="true"\]>div:first-child\{[^}]*max-height:100%!important/);
});

test("RequirementEvidencePanel wraps every select in a single-line chevron shell and renders live header telemetry", async (t) => {
  const dom = new Window({ url: "http://127.0.0.1:52993" });
  const globals = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const prev = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });

  const container = dom.document.createElement("div");
  dom.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);

  t.after(async () => {
    await act(async () => root.unmount());
    await dom.happyDOM.close();
    for (const [k, v] of prev) {
      if (v) Object.defineProperty(globalThis, k, v);
      else Reflect.deleteProperty(globalThis, k);
    }
  });

  const job = {
    id: "ui-polish-role",
    title: "高级全栈工程师",
    company: "测试研发团队",
    description: "任职要求：\n1. 3 年以上 TypeScript / React 全栈或大型前端工程实践；\n2. 熟悉状态管理与性能优化。",
  };
  const facts = parseFactBase({
    schemaVersion: 1,
    updatedAt: "2026-11-25T00:00:00.000Z",
    profile: { displayName: { zh: "测试用户" } },
    experiences: [
      {
        id: "exp-1",
        type: "work",
        org: { zh: "测试研发团队" },
        title: { zh: "全栈工程师" },
        start: "2022-01",
        end: null,
        claims: [{ id: "claim-1", kind: "action", text: { zh: "主导大型 TypeScript / React 前端工作台架构重构与性能优化。" } }],
      },
    ],
  });

  function Wrapper() {
    const [links] = useState<EvidenceWorkspace["links"]>([]);
    return createElement(RequirementEvidencePanel, {
      job,
      workspace: {
        facts,
        links,
        async loadRetests() {
          return [];
        },
        async save() {},
      },
      onTrain() {},
    });
  }

  await act(async () => root.render(createElement(Wrapper)));

  const details = container.querySelector("details.requirement-evidence")!;
  assert.ok(details);
  assert.match(details.querySelector(".req-disclosure-pill")?.textContent ?? "", /已核对 0\/2/);

  await act(async () => {
    (details as unknown as HTMLDetailsElement).open = true;
    details.dispatchEvent(new dom.Event("toggle", { bubbles: true }));
  });

  const selects = [...container.querySelectorAll("select")];
  assert.equal(selects.length, 2, "renders requirement select and work-claim select initially");
  for (const sel of selects) {
    const shell = sel.closest(".req-evidence-select-shell");
    assert.ok(shell, "every select is wrapped inside .req-evidence-select-shell");
    assert.ok(shell.querySelector(".req-evidence-select-chevron"), "every select shell renders a dedicated chevron icon");
  }

  const claimSelect = selects[1]!;
  const firstOption = claimSelect.querySelectorAll("option")[1]!;
  await act(async () => {
    claimSelect.value = firstOption.getAttribute("value")!;
    claimSelect.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });

  const allSelectsAfterPick = [...container.querySelectorAll("select")];
  assert.equal(allSelectsAfterPick.length, 3, "renders contribution role select when an action claim is chosen");
  assert.ok(allSelectsAfterPick[2]!.closest(".req-evidence-select-shell"));
  assert.ok(container.querySelector(".req-evidence-callout"), "renders left-accented requirement specimen callout");
  assert.ok(container.querySelector(".req-evidence-draft"), "renders structured draft verification card");
});
