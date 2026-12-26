/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import {
  compactResumeContext,
  compileLocalChatContext,
  type ChatMessage,
  type ChatReference,
} from "@better-me/agent-contracts";
import { projectResume } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import { createComposerBudgetEstimator } from "../src/lib/fast-composer-budget";
import { createCompanionResumeSummary, createResumeAgentContext } from "../src/lib/resume-agent-context";
import { CompanionRecoverySchema } from "../src/lib/advisor-recovery";
import { useWorkspaceRecovery } from "../src/lib/use-workspace-recovery";
import { useAgentCompanionWindow, type AgentCompanionSnapshot } from "../src/lib/agent-companion-bridge";
import { importWithStyles } from "./fixtures/import-with-styles";

const { AgentMarkdownRenderer } = await importWithStyles(() => import("../src/components/AgentMarkdownRenderer"));

function installDom() {
  const dom = new Window({ url: "http://127.0.0.1:5173/?workspace=resume" });
  Object.defineProperty(dom, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    StorageEvent: dom.StorageEvent,
    CustomEvent: dom.CustomEvent,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return {
    dom,
    restore() {
      for (const [key, desc] of saved.entries()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

describe("Runtime Performance Optimizations Parity & Safety", () => {
  it("keeps createComposerBudgetEstimator 100% bit-for-bit identical to compileLocalChatContext across normal, folded, paged, and backspaced drafts", () => {
    const { factBase, resumeViews } = createInitialDocument("2026-12-13T00:00:00.000Z");
    const view = resumeViews[0]!;
    const baseClaim = factBase.experiences[0]!.claims[0]!;
    factBase.experiences[0]!.claims = Array.from({ length: 37 }, (_, i) => ({
      ...baseClaim,
      id: `claim-parity-${i}`,
      text: {
        zh: `第 ${i + 1} 项：负责半导体工厂 RCS 与电子料架 8 类搬运编排、MES 派工幂等冲突校验与跨系统日志时间线异常恢复。`,
        en: `Item ${i + 1}: Built RCS 8-flow material handling orchestration and MES idempotency conflict validation.`,
      },
    }));
    const projected = projectResume(factBase, view);
    const fullSharedResume = {
      resumeSummary: createCompanionResumeSummary(projected),
      resumeEditContext: createResumeAgentContext(factBase, view, projected, "2026-12-13"),
    };

    const lightDoc = createInitialDocument("2026-12-13T00:00:00.000Z");
    const lightProjected = projectResume(lightDoc.factBase, lightDoc.resumeViews[0]!);
    const lightSharedResume = {
      resumeSummary: createCompanionResumeSummary(lightProjected),
      resumeEditContext: createResumeAgentContext(
        lightDoc.factBase,
        lightDoc.resumeViews[0]!,
        lightProjected,
        "2026-12-13",
      ),
    };

    const history30: ChatMessage[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `turn-${idx}`,
      role: idx % 2 === 0 ? "user" : "assistant",
      content:
        idx % 2 === 0
          ? `第 ${idx} 轮提问：如何处理批次任务乱序回调与重复建单？`
          : `### 第 ${idx} 轮建议\n${"围绕工单号与搬运参数做幂等去重、参数冲突拒绝与全有效子任务完成聚合。".repeat(4)}`,
    }));

    const scenarios = [
      { label: "empty-no-resume", messages: [] as ChatMessage[], sharedResume: undefined, windowTokens: 4096 },
      { label: "light-resume-folding", messages: history30, sharedResume: lightSharedResume, windowTokens: 2048 },
      { label: "heavy-resume-can-page", messages: history30.slice(0, 6), sharedResume: fullSharedResume, windowTokens: 2048 },
      { label: "heavy-resume-500-turns", messages: Array.from({ length: 120 }, (_, i) => history30[i % history30.length]!), sharedResume: fullSharedResume, windowTokens: 4096 },
    ];

    const draftSequence = [
      "",
      "优",
      '请帮我改写 "MES 派工" 经历，包含 \\n 转义与 emoji 🚀',
      "补充长上下文验证：".repeat(80),
      "补充超长折叠跨越验证：".repeat(260),
      // Backspace across fold boundaries
      "补充长上下文验证：".repeat(30),
      "回到短草稿",
      "",
    ];

    const sampleRefs: ChatReference[] = [
      { type: "resume_text", sourceLabel: "工作经历", text: "负责 RCS 任务调度与设备适配层开发" },
    ];

    for (const scenario of scenarios) {
      const estimator = createComposerBudgetEstimator({
        messages: scenario.messages,
        sharedResume: scenario.sharedResume,
        referenceDate: "2026-12-13",
        windowTokens: scenario.windowTokens,
      });

      const context = scenario.sharedResume ? compactResumeContext(scenario.sharedResume) : undefined;
      const hasClaims = Boolean(
        scenario.sharedResume?.resumeEditContext?.experiences.some((s) => s.claims.length > 0),
      );

      for (const refs of [[], sampleRefs] as const) {
        for (const draft of draftSequence) {
          const fast = estimator.estimateDraft(draft, refs);
          const input = {
            messages: [
              ...scenario.messages,
              {
                id: "composer-preview",
                role: "user" as const,
                content: draft,
                ...(refs.length ? { references: [...refs] } : {}),
              },
            ],
            windowTokens: scenario.windowTokens,
            referenceDate: "2026-12-13",
          };
          const exactBudget = compileLocalChatContext({ ...input, context }).budget;
          const exactCanPage =
            !exactBudget.fits &&
            hasClaims &&
            compileLocalChatContext({ ...input, context: undefined }).budget.fits;

          assert.deepEqual(
            fast.budget,
            exactBudget,
            `Budget mismatch in ${scenario.label} (refs=${refs.length}, draftLen=${draft.length})`,
          );
          assert.equal(
            fast.canPage,
            exactCanPage,
            `canPage mismatch in ${scenario.label} (refs=${refs.length}, draftLen=${draft.length})`,
          );
        }
      }
    }
  });

  it("preserves exact localStorage JSON format and multi-window CAS conflict safety in incremental useWorkspaceRecovery", async () => {
    const env = installDom();
    try {
      const messages: ChatMessage[] = [
        { id: "u-1", role: "user", content: "检查简历文字层" },
        { id: "a-1", role: "assistant", content: "已检出矢量轮廓 0 字符隐患。" },
      ];
      const storageKey = "betterme.recovery.v1:companion:cas-test";
      env.dom.localStorage.setItem(
        storageKey,
        JSON.stringify({
          version: 1,
          value: {
            messages,
            draft: "",
            references: [],
            attachments: [],
            prompt: "",
            pending: false,
            threads: [],
          },
        }),
      );

      type RecoveryApi = ReturnType<typeof useWorkspaceRecovery<typeof CompanionRecoverySchema._output>>;
      const apiBox: { current: RecoveryApi | null } = { current: null };
      function Harness() {
        apiBox.current = useWorkspaceRecovery("companion:cas-test", CompanionRecoverySchema, () => ({
          messages: [],
          draft: "",
          references: [],
          attachments: [],
          prompt: "",
          pending: false,
          threads: [],
        }));
        return null;
      }

      env.dom.document.body.innerHTML = '<div id="rec-root"></div>';
      const root = createRoot(env.dom.document.getElementById("rec-root")!);
      await act(async () => {
        root.render(<Harness />);
      });
      const api = apiBox.current;
      assert.ok(api);
      assert.equal(api.value.messages.length, 2);

      await act(async () => {
        api.field("draft", "测试增量草稿保存");
      });
      assert.equal(apiBox.current!.value.draft, "测试增量草稿保存");
      assert.equal(apiBox.current!.error, "");
      const savedParsed = JSON.parse(env.dom.localStorage.getItem(storageKey)!);
      assert.equal(savedParsed.version, 1);
      assert.equal(savedParsed.value.draft, "测试增量草稿保存");
      assert.equal(savedParsed.value.messages.length, 2);

      // Simulate another window overwriting localStorage before next keystroke -> must block overwrite!
      const externalRaw = JSON.stringify({
        version: 1,
        value: { ...savedParsed.value, draft: "另一窗口写入" },
      });
      env.dom.localStorage.setItem(storageKey, externalRaw);

      await act(async () => {
        apiBox.current!.field("draft", "本窗口继续输入");
      });
      assert.match(apiBox.current!.error, /另一窗口已更新记录/);
      assert.equal(
        env.dom.localStorage.getItem(storageKey),
        externalRaw,
        "CAS check must never overwrite external window changes",
      );

      await act(async () => root.unmount());
    } finally {
      env.restore();
    }
  });

  it("renders identical DOM between incremental streaming deltas and one-shot Markdown parse (including blank lines inside code fences)", async () => {
    const env = installDom();
    try {
      const sampleMarkdown = [
        "# 架构诊断摘要",
        "围绕 **RCS 搬运编排** 与 `MesDispatchService` 做幂等防重。",
        "| 模块 | 策略 | 验证 |",
        "| :--- | :--- | ---: |",
        "| 派工幂等 | 参数冲突整批拒绝 | 20/20 |",
        "| 窄道死锁 | 支路避让恢复 | P95 < 50ms |",
        "```csharp\npublic async Task RunAsync()\n{\n\n  // Blank line inside code fence must never split the fence!\n  await ExecuteStepAsync();\n}\n```",
        "> 仿真环境测试指标不可直接写为产线实测指标。",
        "- 第一优先级：工业软件与机器人调度\n- 第二优先级：通用 .NET 后端",
      ].join("\n\n");

      env.dom.document.body.innerHTML = '<div id="stream-md"></div><div id="oneshot-md"></div>';
      const streamRoot = createRoot(env.dom.document.getElementById("stream-md")!);
      const oneshotRoot = createRoot(env.dom.document.getElementById("oneshot-md")!);

      const chunks = 45;
      const step = Math.ceil(sampleMarkdown.length / chunks);
      for (let i = 1; i <= chunks; i++) {
        const partial = sampleMarkdown.slice(0, Math.min(sampleMarkdown.length, i * step));
        await act(async () => {
          streamRoot.render(<AgentMarkdownRenderer content={partial} isDark replyId="r-stream" />);
        });
      }

      await act(async () => {
        oneshotRoot.render(<AgentMarkdownRenderer content={sampleMarkdown} isDark replyId="r-stream" />);
      });

      const streamHtml = env.dom.document.getElementById("stream-md")!.innerHTML;
      const oneshotHtml = env.dom.document.getElementById("oneshot-md")!.innerHTML;
      assert.equal(streamHtml, oneshotHtml);

      await act(async () => {
        streamRoot.unmount();
        oneshotRoot.unmount();
      });
    } finally {
      env.restore();
    }
  });

  it("deduplicates identical DesktopCompanionSnapshot IPC syncs across re-renders", async () => {
    const env = installDom();
    try {
      let syncCount = 0;
      (env.dom as unknown as { desktopApi: unknown }).desktopApi = {
        platform: "darwin",
        syncAgentCompanion: async () => {
          syncCount += 1;
          return true;
        },
        onAgentCompanionCommand: () => () => {},
      };

      function CompanionProbe({ pose }: { pose: "idle" | "boost" }) {
        const snapshot: AgentCompanionSnapshot = {
          pack: "shiba",
          pose,
          name: "BetterMe Agent",
          model: "gemini-4-neon",
          phase: pose === "boost" ? "running" : "idle",
          locale: "zh",
          motion: true,
          showName: true,
          speedTheme: "vehicle",
          idleHide: false,
          role: "follow-agent",
          roles: [{ id: "follow-agent", label: "跟随当前 Agent" }],
          surface: "desktop",
          telemetry: { cpuPct: 12.5, memPct: 58.0, todayUsd: 0.08 },
        };
        useAgentCompanionWindow(snapshot, () => {});
        return null;
      }

      env.dom.document.body.innerHTML = '<div id="companion-ipc"></div>';
      const root = createRoot(env.dom.document.getElementById("companion-ipc")!);

      for (let i = 0; i < 25; i++) {
        await act(async () => {
          root.render(<CompanionProbe pose="idle" />);
        });
      }
      assert.equal(syncCount, 1, "25 semantically identical renders should emit only 1 IPC sync");

      for (let i = 0; i < 10; i++) {
        await act(async () => {
          root.render(<CompanionProbe pose="boost" />);
        });
      }
      assert.equal(syncCount, 2, "Changing pose should emit exactly 1 additional IPC sync");

      await act(async () => root.unmount());
    } finally {
      env.restore();
    }
  });
});
