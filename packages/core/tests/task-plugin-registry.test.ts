import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  BUILTIN_TASK_KINDS,
  CapabilityTaskRequest,
  LearningCommandSchema,
  LearningPathSchema,
  SocialLoginCatalogSchema,
  TranslationBackendSchema,
  TranslationCreateSchema,
  getTaskKindPlugin,
  listTaskKindPlugins,
  registerTaskKindPlugin,
  resolveTaskPluginBudget,
  syntheticJobComparison,
  translationCloudModel,
  unregisterTaskKindPlugin,
} from "../../agent-contracts/src/index.js";
import { LocalizedStringSchema, pickLocale } from "../src/schema/locale.js";

test("TaskKindPluginRegistry seeds built-in task kinds and guards against override/removal", () => {
  const listed = listTaskKindPlugins();
  for (const kind of BUILTIN_TASK_KINDS) {
    const entry = getTaskKindPlugin(kind);
    assert.ok(entry, `expected built-in task kind ${kind}`);
    assert.equal(entry.builtin, true);
    assert.ok(listed.some((item) => item.kind === kind));
  }

  assert.throws(
    () =>
      registerTaskKindPlugin({
        kind: "jd_match",
        domain: "career",
        displayName: "Override",
        inputSchema: z.object({}),
        outputSchema: z.object({}),
        budgetPolicy: { defaultBudget: { maxModelCalls: 1, maxToolCalls: 1, maxActiveMs: 1000 } },
      }),
    /cannot_override_builtin_task_kind:jd_match/,
  );

  assert.throws(() => unregisterTaskKindPlugin("free_chat"), /cannot_unregister_builtin_task_kind:free_chat/);
});

test("TaskKindPluginRegistry registers, resolves budget, and unregisters custom domain-neutral plugins", () => {
  const kind = "study_flashcard_drill";
  try {
    unregisterTaskKindPlugin(kind);
  } catch {
    // ignore if absent
  }

  const descriptor = registerTaskKindPlugin({
    kind,
    domain: "learning",
    displayName: "Flashcard Drill",
    description: "Spaced repetition drill plugin",
    inputSchema: z.object({ deckId: z.string().min(1), count: z.number().int().min(1).max(50) }).strict(),
    outputSchema: z.object({ reviewed: z.number().int().nonnegative() }).strict(),
    budgetPolicy: {
      defaultBudget: { maxModelCalls: 2, maxToolCalls: 4, maxActiveMs: 30_000 },
      maxBudget: { maxModelCalls: 6, maxToolCalls: 10, maxActiveMs: 120_000 },
    },
  });

  assert.equal(descriptor.builtin, false);
  assert.equal(getTaskKindPlugin(kind)?.displayName, "Flashcard Drill");
  assert.equal(descriptor.inputSchema.safeParse({ deckId: "rust-basics", count: 10 }).success, true);
  assert.equal(descriptor.inputSchema.safeParse({ deckId: "", count: 10 }).success, false);
  assert.deepEqual(resolveTaskPluginBudget(kind), { maxModelCalls: 2, maxToolCalls: 4, maxActiveMs: 30_000 });
  assert.deepEqual(resolveTaskPluginBudget(kind, { maxModelCalls: 5, maxToolCalls: 8, maxActiveMs: 60_000 }), {
    maxModelCalls: 5,
    maxToolCalls: 8,
    maxActiveMs: 60_000,
  });
  assert.throws(
    () => resolveTaskPluginBudget(kind, { maxModelCalls: 99, maxToolCalls: 1, maxActiveMs: 1000 }),
    /task_plugin_budget_exceeded/,
  );

  assert.throws(
    () =>
      registerTaskKindPlugin({
        kind,
        domain: "learning",
        displayName: "Duplicate",
        inputSchema: z.object({}),
        outputSchema: z.object({}),
        budgetPolicy: { defaultBudget: { maxModelCalls: 1, maxToolCalls: 1, maxActiveMs: 1000 } },
      }),
    /task_plugin_already_registered/,
  );

  assert.equal(unregisterTaskKindPlugin(kind), true);
  assert.equal(unregisterTaskKindPlugin(kind), false);
  assert.equal(getTaskKindPlugin(kind), undefined);
});

test("LocalizedStringSchema supports English-only payloads while rejecting empty values and preserving .partial", () => {
  const enOnly = LocalizedStringSchema.parse({ en: "Staff Engineer" });
  assert.equal(enOnly.zh, "Staff Engineer");
  assert.equal(enOnly.en, "Staff Engineer");
  assert.equal(pickLocale(enOnly, "zh"), "Staff Engineer");
  assert.equal(pickLocale(enOnly, "en"), "Staff Engineer");

  const bilingual = LocalizedStringSchema.parse({ zh: "后端工程师", en: "Backend Engineer" });
  assert.equal(pickLocale(bilingual, "zh"), "后端工程师");
  assert.equal(pickLocale(bilingual, "en"), "Backend Engineer");

  assert.equal(LocalizedStringSchema.safeParse({ zh: "", en: "" }).success, false);
  assert.equal(LocalizedStringSchema.safeParse({ zh: "", en: "Lin Zhiyao" }).success, false);
  assert.equal(LocalizedStringSchema.safeParse({}).success, false);
  assert.equal(LocalizedStringSchema.safeParse({ en: "   " }).success, false);
  assert.equal(LocalizedStringSchema.safeParse({ zh: "   ", en: "   " }).success, false);
  assert.equal(LocalizedStringSchema.partial({ zh: true }).safeParse({ en: "Only English" }).success, true);
});

test("Global-first contracts allow self-hosted OIDC, configurable models, bidirectional translation, and custom learning slugs", () => {
  const selfHostedCatalog = {
    casdoor: true,
    service: "ready",
    message: "OIDC ready",
    authorizeOrigin: "https://auth.example.org",
    unifiedLoginAvailable: true,
    channels: [
      { id: "github", label: "GitHub", state: "available", message: "Ready", canSignUp: true },
      { id: "google", label: "Google", state: "available", message: "Ready", canSignUp: true },
    ],
  };
  assert.equal(SocialLoginCatalogSchema.safeParse(selfHostedCatalog).success, true);

  const defaultCap = CapabilityTaskRequest.parse({
    input: syntheticJobComparison(),
    idempotencyKey: "cap-default-1",
    expectedCatalogRevision: 0,
    consent: true,
  });
  assert.equal(defaultCap.model, "gemma4:e2b-it-qat");

  const customCap = CapabilityTaskRequest.parse({
    input: syntheticJobComparison(),
    idempotencyKey: "cap-custom-1",
    expectedCatalogRevision: 0,
    consent: true,
    model: "qwen2.5:7b-instruct",
  });
  assert.equal(customCap.model, "qwen2.5:7b-instruct");
  assert.equal(
    CapabilityTaskRequest.safeParse({
      input: syntheticJobComparison(),
      idempotencyKey: "cap-empty-1",
      expectedCatalogRevision: 0,
      consent: true,
      model: "   ",
    }).success,
    false,
  );

  const origin = "https://openrouter.example.com/v1";
  const backendId = "openai-compat-v1";
  const model = translationCloudModel("gpt-4o-mini", origin, backendId);
  assert.equal(
    TranslationBackendSchema.safeParse({
      id: backendId,
      engine: "OpenAI-compatible translator",
      ready: true,
      simulation: false,
      location: "cloud",
      recipientOrigin: origin,
      models: [model],
    }).success,
    true,
  );
  assert.equal(
    TranslationCreateSchema.safeParse({
      requestId: "req-en-to-zh",
      consent: true,
      materialId: "mat-1",
      materialHash: "a".repeat(64),
      materialRevision: 1,
      backendId,
      model,
      cloudGrant: {
        recipientOrigin: origin,
        model: model.name,
        materialHash: "a".repeat(64),
        scope: "document_text_and_glossary",
        maxCalls: 4,
      },
      sourceLanguage: "en",
      targetLanguage: "zh",
      bilingual: true,
      glossary: [],
    }).success,
    true,
  );
  assert.equal(
    TranslationCreateSchema.safeParse({
      requestId: "req-same-lang",
      consent: true,
      materialId: "mat-1",
      materialHash: "a".repeat(64),
      materialRevision: 1,
      backendId,
      model,
      cloudGrant: {
        recipientOrigin: origin,
        model: model.name,
        materialHash: "a".repeat(64),
        scope: "document_text_and_glossary",
        maxCalls: 4,
      },
      sourceLanguage: "en",
      targetLanguage: "en",
      bilingual: false,
      glossary: [],
    }).success,
    false,
  );

  assert.equal(
    LearningCommandSchema.safeParse({
      kind: "start_attempt",
      requestId: "req-1",
      expectedRevision: 1,
      consent: true,
      questionId: "systems-design-drill-v1",
    }).success,
    true,
  );
  assert.equal(
    LearningCommandSchema.safeParse({
      kind: "start_attempt",
      requestId: "req-2",
      expectedRevision: 1,
      consent: true,
      questionId: "Invalid Slug!",
    }).success,
    false,
  );

  const parsedPath = LearningPathSchema.parse({
    id: "lp-1",
    ownerId: "owner-1",
    revision: 1,
    title: "Distributed Systems",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    skill: "distributed-systems",
    sourceRevoked: false,
    stage: "choose_source",
    next: { title: "Pick source", reason: "Select material", minutes: 10 },
    attempts: [],
    plans: [],
    reviews: [],
    usage: { lookupCalls: 0, modelCalls: 0, toolCalls: 0 },
  });
  assert.equal(parsedPath.skill, "distributed-systems");
});
