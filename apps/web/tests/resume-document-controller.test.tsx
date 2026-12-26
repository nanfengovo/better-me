import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { createDefaultResumeView, projectResume, type FactBase, type ResumeView } from "@better-me/core";
import { createInitialDocument, exportDocumentJson, type BetterMeDocument, type DocumentVersion } from "@better-me/storage";

const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
  },
});

const React = await import("react");
const dom = new Window({ url: "http://127.0.0.1:5173" });
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  HTMLInputElement: dom.HTMLInputElement,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
  React,
};
const originals = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { useDocumentUndo } = await import("../src/lib/useDocumentUndo.ts");
const { stabilizeSyncedResumeViews, useResumeDocumentController } = await import("../src/lib/use-resume-document-controller.ts");
const { buildCareerDiagnosticSnapshot, compileAndVerifyRefactorPlan } = await import("../src/lib/resume-agent-context.ts");
const { supplementFactBaseFromImportSource } = await import("../src/components/ImportSourceReview.tsx");
const { VersionHistoryPanel } = await import("../src/components/VersionHistoryPanel.tsx");
const { FactEditor } = await import("../src/components/FactEditor.tsx");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog.tsx");
const { primaryResumeSkills, resumeDiscoveryCriteria } = await import("../src/lib/resume-discovery-criteria.ts");

let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
      await nextTurn();
    });
    root = undefined;
  }
  dom.localStorage.clear();
  dom.document.body.innerHTML = "";
});

after(async () => {
  hooks.deregister();
  await dom.happyDOM.close();
  for (const [k, d] of originals) {
    if (d) Object.defineProperty(globalThis, k, d);
    else Reflect.deleteProperty(globalThis, k);
  }
});

test("stabilizeSyncedResumeViews preserves unchanged reference and detects changes across all ResumeView fields", () => {
  const doc = createInitialDocument();
  const baseView = doc.resumeViews[0]!;
  const identicalCopy: ResumeView = {
    ...baseView,
    includedClaimIds: [...baseView.includedClaimIds],
    includedExperienceIds: [...baseView.includedExperienceIds],
  };

  assert.equal(
    stabilizeSyncedResumeViews([baseView], [identicalCopy])[0],
    baseView,
    "unchanged view copy should reuse previous reference",
  );

  const mutatedVariants: ResumeView[] = [
    { ...baseView, themeId: "forest" },
    { ...baseView, themeOverrides: { colors: { accent: "#112233" } } },
    { ...baseView, layout: { ...baseView.layout, bodyFontSize: 9.5 } },
    { ...baseView, sectionOrder: ["skills", "experience", "projects", "education"] },
    { ...baseView, sectionVisibility: { projects: false } },
    { ...baseView, profileVisibility: { photo: false } },
    { ...baseView, resumePreset: "ats-en" },
    { ...baseView, targetJdId: "job-target-1" },
  ];

  for (const variant of mutatedVariants) {
    const res = stabilizeSyncedResumeViews([baseView], [variant]);
    assert.equal(res[0], variant, "mutated ResumeView field must not be swallowed by old reference");
  }
});

async function mountDocumentController(currentDoc = createInitialDocument()) {
  const docRef = { current: currentDoc as BetterMeDocument | null };
  const replaceCalls: Array<{ doc: BetterMeDocument; label: string; source?: "import" | "restore" }> = [];
  let controller!: ReturnType<typeof useResumeDocumentController>;

  function Harness() {
    const docUndo = useDocumentUndo<BetterMeDocument>();
    controller = useResumeDocumentController({
      doc: currentDoc,
      docRef,
      activeResume: currentDoc.resumeViews[0] ?? null,
      statusExternalConflict: false,
      update: (next) => {
        currentDoc = next;
        docRef.current = next;
      },
      replace: async (next, label, source) => {
        currentDoc = next;
        docRef.current = next;
        replaceCalls.push({ doc: next, label, source });
        return true;
      },
      restoreField: async () => true,
      protectEdit: async () => true,
      docUndo,
      confirm: async () => true,
      t: (_zh, en) => en,
      setPage: () => {},
      setWorkspaceTab: () => {},
      previewFollowChannel: { get: () => null, set: () => {}, subscribe: () => () => {} },
      issueRequestIdRef: { current: 0 },
      setIssueNavigation: () => {},
      setEditorFocusAnchor: () => {},
      setTranslationReveal: () => {},
      setEditorTranslationSync: () => {},
      setIsMenuOpen: () => {},
      setInventoryReview: () => {},
      setInventoryOpen: () => {},
      setInventoryInvite: () => {},
      onImportedRecommendation: () => {},
    });
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root!.render(h(Harness));
  });

  return { get controller() { return controller; }, get currentDoc() { return currentDoc; }, replaceCalls };
}

test("JSON Resume download uses the active edition and its visibility rules", async (t) => {
  const doc = createInitialDocument();
  const facts = structuredClone(doc.factBase);
  facts.profile.displayName = { zh: "PUBLIC_EDITION" };
  facts.profile.email = "hidden@example.invalid";
  facts.profile.phone = "000-12345678";
  const active = { ...createDefaultResumeView(facts), id: "public", isolatedFactBase: facts,
    profileVisibility: { email: false, phone: false }, experienceSelection: "selected" as const,
    includedExperienceIds: [facts.experiences[0]!.id] };
  doc.resumeViews.push(active);
  doc.activeResumeId = active.id;
  const { controller } = await mountDocumentController(doc);
  const downloads: Blob[] = [];
  t.mock.method(URL, "createObjectURL", (blob: Blob) => { downloads.push(blob); return "blob:fixture"; });
  t.mock.method(dom.HTMLAnchorElement.prototype, "click", () => {});
  controller.handleExportJsonResume();
  assert.equal(downloads.length, 1);
  const download = JSON.parse(await downloads[0]!.text());
  assert.equal(download.basics.name, "PUBLIC_EDITION");
  assert.equal(download.basics.email, undefined);
  assert.equal(download.basics.phone, undefined);
  assert.equal(download.work.length, 1);
  assert.equal(download.projects?.length ?? 0, 0);
});

test("useResumeDocumentController clears docUndo across full document replacements and records restore source for backups", async () => {
  const fixture = await mountDocumentController();
  const { replaceCalls } = fixture;
  const editedDoc: BetterMeDocument = {
    ...fixture.currentDoc,
    factBase: {
      ...fixture.currentDoc.factBase,
      profile: { ...fixture.currentDoc.factBase.profile, displayName: { zh: "修改前姓名", en: "Before Import" } },
    },
  };
  await act(async () => {
    fixture.controller.edit(editedDoc);
  });

  // 1. Importing a new resume replaces the document and clears stale undo history from the previous documentId
  const importedFacts = structuredClone(fixture.currentDoc.factBase);
  importedFacts.profile.displayName = { zh: "新导入候选人", en: "Imported Candidate" };
  await act(async () => {
    await fixture.controller.handleImportResumeSuccess(importedFacts, "raw", "candidate.pdf");
  });
  assert.equal(fixture.controller.undoCurrent(), false, "undo stack must be cleared after handleImportResumeSuccess");

  // 2. Restoring a BetterMe JSON backup clears undo and tags version source as 'restore' (not 'import')
  await act(async () => {
    fixture.controller.edit({
      ...fixture.currentDoc,
      factBase: {
        ...fixture.currentDoc.factBase,
        profile: { ...fixture.currentDoc.factBase.profile, email: "temp@example.org" },
      },
    });
  });
  const backupJson = exportDocumentJson(createInitialDocument());
  const backupFile = new File([backupJson], "backup.json", { type: "application/json" });
  await act(async () => {
    fixture.controller.handleFileSelected({
      target: { files: [backupFile], value: "backup.json" },
    } as unknown as React.ChangeEvent<HTMLInputElement>);
    for (let i = 0; i < 8; i++) await nextTurn();
  });
  assert.equal(replaceCalls.at(-1)?.source, "restore", "BetterMe backup restore must use 'restore' history kind");
  assert.equal(fixture.controller.undoCurrent(), false, "undo stack must be cleared after backup file restore");

  // 3. resetDemo also clears undo stack
  await act(async () => {
    fixture.controller.edit({
      ...fixture.currentDoc,
      factBase: {
        ...fixture.currentDoc.factBase,
        profile: { ...fixture.currentDoc.factBase.profile, email: "before-reset@example.org" },
      },
    });
  });
  await act(async () => {
    await fixture.controller.resetDemo();
  });
  assert.equal(fixture.controller.undoCurrent(), false, "undo stack must be cleared after resetDemo");
});

test("compileAndVerifyRefactorPlan preserves isolatedFactBase on tailored views and VersionHistoryPanel projects isolated facts", async () => {
  const baseDoc = createInitialDocument();
  const baseExp = baseDoc.factBase.experiences[0]!;
  const baseClaim = baseExp.claims[0]!;

  const tailoredFacts: FactBase = structuredClone(baseDoc.factBase);
  tailoredFacts.profile.headline = { zh: "专属岗位定制抬头", en: "Tailored Role Headline" };
  tailoredFacts.experiences[0]!.claims[0]!.text = {
    zh: "针对目标岗位定制的专属架构要点",
    en: "Custom-tailored architecture claim for target role",
  };

  const tailoredView: ResumeView = {
    ...createDefaultResumeView(tailoredFacts, baseDoc.factBase.updatedAt),
    id: "view-tailored-jd",
    name: "Tailored JD View",
    locale: "zh",
    isolatedFactBase: tailoredFacts,
  };

  const docWithTailored: BetterMeDocument = {
    ...baseDoc,
    resumeViews: [baseDoc.resumeViews[0]!, tailoredView],
    activeResumeId: baseDoc.resumeViews[0]!.id,
  };

  const { candidateDoc } = compileAndVerifyRefactorPlan(
    docWithTailored,
    {
      title: "Global Refactor",
      targetPageBudget: 2,
      modules: [
        {
          id: "mod-1",
          sectionLabel: "Core",
          targetRef: { kind: "claim_text", experienceId: baseExp.id, claimId: baseClaim.id, locale: "zh" },
          originalText: baseClaim.text.zh,
          proposedZh: "重构后的通用主版本要点",
          proposedEn: "Refactored shared claim",
          rationale: "clarity",
        },
      ],
    },
    new Set(["mod-1"]),
    { sensitiveRules: [] },
  );

  const preservedTailored = candidateDoc.resumeViews.find((v) => v.id === "view-tailored-jd");
  assert.ok(preservedTailored?.isolatedFactBase, "isolatedFactBase must never be wiped to undefined");
  assert.equal(
    preservedTailored.isolatedFactBase.experiences[0]!.claims[0]!.text.zh,
    "针对目标岗位定制的专属架构要点",
    "custom JD-tailored claim text must remain intact when base refactor runs",
  );

  // Verify VersionHistoryPanel renders view-isolated FactBase (and falls back when activeResumeId is missing)
  const snapshotDoc: BetterMeDocument = {
    ...candidateDoc,
    resumeViews: [preservedTailored],
    activeResumeId: "non-existent-view-id",
  };
  const versionEntry: DocumentVersion = {
    id: "ver-1",
    kind: "checkpoint",
    label: "Tailored Snapshot",
    createdAt: "2026-12-01T10:00:00.000Z",
    document: snapshotDoc,
  };
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(
          ConfirmationProvider,
          null,
          h(VersionHistoryPanel, {
            history: {
              list: async () => [versionEntry],
              delete: async () => {},
            } as unknown as Parameters<typeof VersionHistoryPanel>[0]["history"],
            currentDocument: baseDoc,
            onRestore: async () => true,
            onRestoreField: async () => true,
            onCheckpoint: async () => true,
            onClose: () => {},
          }),
        ),
      ),
    );
    await nextTurn();
    await nextTurn();
  });

  assert.match(
    host.textContent ?? "",
    /针对目标岗位定制的专属架构要点/,
    "VersionHistoryPanel preview must resolve view.isolatedFactBase and fallback to resumeViews[0]",
  );
});

test("ImportSourceReview preserves claim.text.en on line-wrap merge and retains unstructured unparsedLines", () => {
  const doc = createInitialDocument();
  const fb = structuredClone(doc.factBase);
  fb.experiences = [
    {
      id: "exp-wrap",
      type: "work",
      org: { zh: "示例科技", en: "Example Tech" },
      title: { zh: "软件工程师", en: "Software Engineer" },
      start: "2023-01",
      end: null,
      techStack: ["TypeScript"],
      claims: [
        {
          id: "c1",
          kind: "action",
          text: { zh: "设计高吞吐事件流管线并优化", en: "Designed high-throughput event pipeline and" },
          tags: ["streaming"],
        },
        {
          id: "c2",
          kind: "action",
          text: { zh: "端到端延迟降低 35%。", en: "reduced end-to-end latency by 35%." },
          tags: ["latency"],
        },
      ],
    },
  ];
  fb.importSource = {
    fileName: "resume.pdf",
    importedAt: "2026-12-01T00:00:00.000Z",
    rawText: "raw",
    unparsedLines: [
      "示例理工大学 本科 软件工程 2018-2022",
      "国家励志奖学金（2021）与校级优秀毕业生荣誉",
    ],
  };

  const supplemented = supplementFactBaseFromImportSource(fb);
  const mergedClaim = supplemented.experiences[0]!.claims[0]!;
  assert.equal(mergedClaim.text.zh, "设计高吞吐事件流管线并优化端到端延迟降低 35%。");
  assert.equal(
    mergedClaim.text.en,
    "Designed high-throughput event pipeline and reduced end-to-end latency by 35%.",
    "English claim text must be preserved and joined during line-wrap merge",
  );
  assert.deepEqual(mergedClaim.tags, ["streaming", "latency"]);
  assert.ok(supplemented.experiences.some((e) => e.type === "education" && e.org.zh === "示例理工大学"));
  assert.deepEqual(
    supplemented.importSource?.unparsedLines,
    ["国家励志奖学金（2021）与校级优秀毕业生荣誉"],
    "unclassified award/note lines must remain in unparsedLines instead of being wiped",
  );
});

test("FactEditor preserves non-CNY salaryRange.currency and diagnostics/discovery stay tech-stack & geo neutral", async () => {
  const doc = createInitialDocument();
  let latestFacts: FactBase = {
    ...doc.factBase,
    profile: {
      ...doc.factBase.profile,
      location: { zh: "Singapore", en: "Singapore" },
      salaryRange: { minK: 12, maxK: 18, currency: "USD" },
    },
  };

  // 1. Multi-skill discovery across Python/TS/Java & international location preservation
  assert.deepEqual(primaryResumeSkills(["TypeScript", "React", "Docker"]), ["TypeScript", "React"]);
  assert.deepEqual(primaryResumeSkills(["Python", "PyTorch", "Redis"]), ["Python", "PyTorch"]);
  assert.deepEqual(primaryResumeSkills(["Java", "Spring Boot", "PostgreSQL"]), ["Java", "Spring Boot"]);
  const criteria = resumeDiscoveryCriteria(projectResume(latestFacts, doc.resumeViews[0]!), latestFacts);
  assert.equal(criteria.location, "Singapore");

  // 2. Career diagnostic snapshot does not stigmatize PLC / WPF / Position: C#
  const industrialFacts = structuredClone(latestFacts);
  industrialFacts.profile.headline = { zh: "Position: C#", en: "Position: C#" };
  industrialFacts.experiences[0]!.techStack = ["WPF", "PLC", "Siemens S7", "Modbus"];
  const diag = buildCareerDiagnosticSnapshot(industrialFacts, doc.resumeViews[0]!);
  assert.equal(diag.onsiteStigmaSignals.length, 0, "WPF/PLC/Modbus tech stack alone must not trigger onsite stigma");
  assert.equal(
    diag.headerAntiPatterns.some((s) => s.includes("Position: C#")),
    false,
    "founder-specific Position: C# rule must be absent",
  );

  // 3. FactEditor preserves USD currency when minK or maxK changes
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(
          ConfirmationProvider,
          null,
          h(FactEditor, {
            factBase: latestFacts,
            resumeLocale: "en",
            onChange: (next) => {
              latestFacts = next;
            },
          }),
        ),
      ),
    );
  });

  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
  const profileTab = tabs.find((btn) => /个人信息|Personal information/.test(btn.textContent ?? ""));
  assert.ok(profileTab, "profile tab button should render");
  await act(async () => {
    profileTab.click();
  });

  const minInput = host.querySelector<HTMLInputElement>('input[aria-label*="Minimum expected salary"], input[aria-label*="最低期望薪资"]');
  assert.ok(minInput, "salary min input should render");
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(minInput, "15");
    minInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
    minInput.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  assert.equal(latestFacts.profile.salaryRange?.minK, 15);
  assert.equal(latestFacts.profile.salaryRange?.currency, "USD", "editing salary minK must preserve USD currency");
});
