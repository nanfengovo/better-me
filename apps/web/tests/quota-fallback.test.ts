import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  type AntigravityAcpState,
  type ChatGptState,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import {
  buildBackupAccountCandidates,
  isQuotaOrRateLimitError,
} from "../src/lib/quota-fallback";
import {
  formatAntigravitySelectionLabel,
  formatNativeSelectionLabel,
  resolveNativeSelectionSlot,
  selectAgentTaskRuntime,
} from "../src/lib/agent-task-runtime";
import { createAntigravityAcpClient } from "../src/services/acp-client";
import { createNativeAccountsClient } from "../src/services/native-accounts-client";
import {
  AgentTaskClientError,
  describeTaskIssue,
  taskIssueText,
} from "../src/services/agent-task-transport";
import { buildCompanionTaskGuidance } from "../src/lib/agent-guidance";

const sampleConfig: LlmConfig = {
  provider: "openai-compatible",
  baseUrl: "https://api.example.invalid/v1",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.3,
};

function makeAcpState(overrides: Partial<AntigravityAcpState> = {}): AntigravityAcpState {
  return {
    available: true,
    installed: true,
    version: "1.5.18",
    authenticated: true,
    activeProfileId: "default",
    profiles: [
      {
        id: "default",
        label: "默认主号",
        isDefault: true,
        authenticated: true,
        status: "rate_limited",
        tier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
        rateLimitedAt: "2026-12-06T12:00:00.000Z",
        createdAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "agy_backup01",
        label: "个人副号",
        isDefault: false,
        authenticated: true,
        status: "ready",
        tier: { id: "g1-pro-tier", name: "Google AI Pro" },
        createdAt: "2026-12-02T00:00:00.000Z",
      },
      {
        id: "agy_unauth02",
        label: "未登录号",
        isDefault: false,
        authenticated: false,
        status: "needs_login",
        createdAt: "2026-12-03T00:00:00.000Z",
      },
    ],
    models: [...DEFAULT_ANTIGRAVITY_MODEL_CATALOG],
    defaultModelId: "gemini-4-neon",
    defaultEffort: "high",
    ...overrides,
  };
}

function makeChatGptState(overrides: Partial<ChatGptState> = {}): ChatGptState {
  return {
    activeProfileId: "cgpt_main",
    profiles: [
      {
        id: "cgpt_main",
        label: "ChatGPT Plus",
        state: "connected",
        sharing: true,
      },
      {
        id: "cgpt_limited",
        label: "ChatGPT Limited",
        state: "connected",
        sharing: true,
        issue: {
          kind: "limit",
          code: "subscription_sharing_usage_limit_exceeded",
          message: "Plan limit reached",
          status: 429,
        },
      },
      {
        id: "cgpt_signed_out",
        label: "Signed Out",
        state: "signed-out",
      },
    ],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
    ...overrides,
  };
}

function makeNativeProviders(): NativeProviderProfilesState[] {
  return [
    {
      providerId: "claude-code",
      installed: true,
      supported: true,
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          providerId: "claude-code",
          label: "Claude 主号",
          isDefault: true,
          authorized: true,
          authorizationMode: "native",
          status: "ready",
          model: "opus",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "acct_work9999",
          providerId: "claude-code",
          label: "Claude 工作号",
          isDefault: false,
          authorized: true,
          authorizationMode: "native",
          status: "ready",
          model: "sonnet",
          createdAt: "2026-12-02T00:00:00.000Z",
        },
        {
          id: "acct_lim8888",
          providerId: "claude-code",
          label: "Claude 限流号",
          isDefault: false,
          authorized: true,
          authorizationMode: "native",
          status: "rate_limited",
          createdAt: "2026-12-03T00:00:00.000Z",
        },
      ],
    },
    {
      providerId: "codex",
      installed: true,
      supported: true,
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          providerId: "codex",
          label: "Codex 主号",
          isDefault: true,
          authorized: true,
          authorizationMode: "native",
          status: "ready",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    {
      providerId: "gemini-cli",
      installed: false,
      supported: false,
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          providerId: "gemini-cli",
          label: "Gemini CLI",
          isDefault: true,
          authorized: true,
          status: "ready",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
  ];
}

test("isQuotaOrRateLimitError matches quota and 429 errors accurately", () => {
  const positives = [
    "HTTP 429 Too Many Requests",
    "upstream failed with status 429",
    "429",
    "RESOURCE_EXHAUSTED: model capacity exceeded",
    "quota_exhausted",
    "antigravity_quota_exceeded",
    "rate_limit",
    "rate_limited",
    "error: rate_limit_exceeded",
    "model_provider_429",
    "window_limit reached for current tier",
    "subscription_sharing_usage_limit_exceeded",
    "当前账号额度已用尽，请切换备用账号",
    "请求过于频繁，请稍后再试",
  ];
  for (const sample of positives) {
    assert.equal(isQuotaOrRateLimitError(sample), true, `expected true for: ${sample}`);
  }
});

test("isQuotaOrRateLimitError strictly rejects local budgets, egress, network, and auth errors", () => {
  const negatives = [
    "",
    "   ",
    "active_time_budget",
    "task stopped: active_time_budget exceeded",
    "tool_call_budget",
    "model_call_budget",
    "private_source_egress_denied",
    "Failed to fetch: network offline",
    "ECONNREFUSED 127.0.0.1:14290",
    "HTTP 401 Unauthorized: invalid_api_key",
    "HTTP 403 Forbidden: authorization_required",
    "task_id_42912 failed unexpectedly",
    "active_time_budget reached while waiting on 429 retry",
  ];
  for (const sample of negatives) {
    assert.equal(isQuotaOrRateLimitError(sample), false, `expected false for: ${sample}`);
  }
  assert.equal(isQuotaOrRateLimitError(undefined), false);
  assert.equal(isQuotaOrRateLimitError(null), false);
});

test("buildBackupAccountCandidates prioritizes same-provider healthy profiles before other providers", () => {
  const candidates = buildBackupAccountCandidates({
    currentSelection: {
      kind: "antigravity",
      profileId: "",
      model: "gemini-4-neon",
      effort: "high",
    },
    acpState: makeAcpState(),
    chatGptState: makeChatGptState(),
    nativeProviders: makeNativeProviders(),
    chatGptModelsByProfile: {
      cgpt_main: [{ slug: "gpt-5.4" }],
    },
  });

  // 1. Same-provider healthy backup profile comes FIRST
  assert.equal(candidates[0]?.key, "antigravity:agy_backup01");
  assert.equal(candidates[0]?.providerKind, "antigravity");
  assert.equal(candidates[0]?.providerLabel, "Antigravity");
  assert.equal(candidates[0]?.accountId, "agy_backup01");
  assert.equal(candidates[0]?.accountLabel, "个人副号");
  assert.equal(candidates[0]?.defaultModel, "gemini-4-neon");
  assert.equal(candidates[0]?.defaultEffort, "high");
  assert.equal(candidates[0]?.badge, "Google AI Pro");
  assert.deepEqual(candidates[0]?.selection, {
    kind: "antigravity",
    profileId: "agy_backup01",
    model: "gemini-4-neon",
    effort: "high",
  });

  // 2. Other healthy subscription providers follow in deterministic order
  assert.deepEqual(
    candidates.map((c) => c.key),
    [
      "antigravity:agy_backup01",
      "chatgpt:cgpt_main",
      "claude-code:default",
      "claude-code:acct_work9999",
      "codex:default",
    ],
  );

  // Unhealthy / unauthenticated / uninstalled profiles are excluded
  assert.equal(candidates.some((c) => c.accountId === "agy_unauth02"), false);
  assert.equal(candidates.some((c) => c.accountId === "cgpt_limited"), false);
  assert.equal(candidates.some((c) => c.accountId === "cgpt_signed_out"), false);
  assert.equal(candidates.some((c) => c.accountId === "acct_lim8888"), false);
  assert.equal(candidates.some((c) => c.providerKind === "gemini-cli"), false);

  // Check ChatGPT & Native selection normalization
  const chatGptCandidate = candidates.find((c) => c.key === "chatgpt:cgpt_main");
  assert.deepEqual(chatGptCandidate?.selection, {
    kind: "chatgpt",
    profileId: "cgpt_main",
    model: "gpt-5.4",
  });
  const claudeDefault = candidates.find((c) => c.key === "claude-code:default");
  assert.deepEqual(claudeDefault?.selection, {
    kind: "native",
    providerId: "claude-code",
    profileId: "",
    model: "opus",
    effort: "high",
  });
});

test("buildBackupAccountCandidates prioritizes sibling native CLI profiles when a native slot hits 429", () => {
  const candidates = buildBackupAccountCandidates({
    currentSelection: {
      kind: "native",
      providerId: "claude-code",
      profileId: "",
      model: "opus",
      effort: "high",
    },
    acpState: makeAcpState(),
    chatGptState: makeChatGptState(),
    nativeProviders: makeNativeProviders(),
  });

  // Claude Code secondary healthy account comes FIRST, default active slot is excluded
  assert.equal(candidates[0]?.key, "claude-code:acct_work9999");
  assert.deepEqual(candidates[0]?.selection, {
    kind: "native",
    providerId: "claude-code",
    profileId: "acct_work9999",
    model: "sonnet",
    effort: "high",
  });
  assert.equal(candidates.some((c) => c.key === "claude-code:default"), false);
  assert.equal(candidates[1]?.key, "antigravity:agy_backup01");
});

test("buildBackupAccountCandidates handles legacy single-profile Antigravity state without profiles array", () => {
  const legacyAcp = makeAcpState({ profiles: undefined, activeProfileId: undefined });
  const fromChatGpt = buildBackupAccountCandidates({
    currentSelection: { kind: "chatgpt", profileId: "cgpt_main", model: "gpt-5" },
    acpState: legacyAcp,
    chatGptState: makeChatGptState(),
  });
  assert.equal(fromChatGpt.length, 1);
  assert.equal(fromChatGpt[0]?.key, "antigravity:default");
  assert.equal(fromChatGpt[0]?.selection.profileId, "");

  const fromAntigravity = buildBackupAccountCandidates({
    currentSelection: { kind: "antigravity", profileId: "", model: "gemini-4-neon" },
    acpState: legacyAcp,
  });
  assert.equal(fromAntigravity.length, 0);

  // Legacy single-profile state with available=false must NOT be suggested
  const degradedLegacy = buildBackupAccountCandidates({
    currentSelection: { kind: "chatgpt", profileId: "cgpt_main", model: "gpt-5" },
    acpState: makeAcpState({ profiles: undefined, activeProfileId: undefined, available: false }),
  });
  assert.equal(degradedLegacy.length, 0);
});

test("buildBackupAccountCandidates retains healthy secondary Antigravity profiles when active slot sets available=false", () => {
  const candidates = buildBackupAccountCandidates({
    currentSelection: {
      kind: "antigravity",
      profileId: "",
      model: "gemini-4-neon",
      effort: "high",
    },
    acpState: makeAcpState({ available: false }),
    chatGptState: makeChatGptState(),
  });
  assert.equal(candidates[0]?.key, "antigravity:agy_backup01");
  assert.equal(candidates[0]?.accountLabel, "个人副号");
  assert.equal(candidates[1]?.key, "chatgpt:cgpt_main");
});

test("taskIssueText and buildCompanionTaskGuidance translate all real 429 provider codes into quota-switchable copy", () => {
  const codes = [
    "antigravity_quota_exceeded",
    "rate_limited",
    "subscription_sharing_usage_limit_exceeded",
    "model_provider_429",
  ] as const;

  for (const code of codes) {
    assert.equal(isQuotaOrRateLimitError(code), true, `raw code should match: ${code}`);
    const zh = taskIssueText[code];
    assert.ok(zh, `taskIssueText should define ${code}`);
    assert.match(zh, /输入保留，没有自动重发/);
    assert.equal(isQuotaOrRateLimitError(zh), true, `translated zh copy should match: ${code}`);

    const en = describeTaskIssue(code, (_zh, english) => english);
    assert.ok(en, `describeTaskIssue en should define ${code}`);
    assert.equal(isQuotaOrRateLimitError(en), true, `translated en copy should match: ${code}`);

    const err = new AgentTaskClientError(zh, code, "ct_0123456789abcdef0123456789abcdef");
    const zhGuidance = buildCompanionTaskGuidance(err, (z) => z);
    assert.ok(zhGuidance, `buildCompanionTaskGuidance should handle ${code}`);
    assert.equal(zhGuidance.code, code);
    assert.match(zhGuidance.detail, /输入保留，没有自动重发/);
    assert.equal(
      isQuotaOrRateLimitError(zhGuidance.code) &&
        isQuotaOrRateLimitError(zhGuidance.codeTag) &&
        isQuotaOrRateLimitError(zhGuidance.detail),
      true,
      `guidance fields should trigger QuotaAccountSwitchBar for ${code}`,
    );

    const enGuidance = buildCompanionTaskGuidance(err, (_z, e) => e);
    assert.ok(enGuidance);
    assert.equal(isQuotaOrRateLimitError(enGuidance.detail), true);
  }
});

test("selectAgentTaskRuntime and formatting helpers handle Antigravity & Native multi-account slots", () => {
  // Antigravity default omits profileId; non-default forwards profileId
  const agyDefault = selectAgentTaskRuntime(sampleConfig, undefined, {
    kind: "antigravity",
    profileId: "",
    model: "gemini-4-neon",
    effort: "high",
    ready: true,
  });
  assert.deepEqual(agyDefault.runtime, {
    kind: "antigravity",
    model: "gemini-4-neon",
    effort: "high",
  });
  assert.equal(agyDefault.label, "Antigravity · 4 Neon · High");

  const agySecondary = selectAgentTaskRuntime(sampleConfig, undefined, {
    kind: "antigravity",
    profileId: "agy_backup01",
    model: "gemini-4-neon",
    effort: "high",
    ready: true,
  });
  assert.deepEqual(agySecondary.runtime, {
    kind: "antigravity",
    profileId: "agy_backup01",
    model: "gemini-4-neon",
    effort: "high",
  });

  // Native Claude Code secondary profile
  const claudeSecondary = selectAgentTaskRuntime(sampleConfig, undefined, {
    kind: "native",
    providerId: "claude-code",
    profileId: "acct_work9999",
    model: "opus",
    effort: "high",
    ready: true,
  });
  assert.deepEqual(claudeSecondary.runtime, {
    kind: "native",
    runtimeId: "claude-code@acct_work9999",
    model: "opus",
    effort: "high",
  });
  assert.equal(claudeSecondary.label, "Claude Code · Claude Opus · High");
  assert.equal(claudeSecondary.error, undefined);

  // Native Codex default profile
  const codexDefault = selectAgentTaskRuntime(sampleConfig, undefined, {
    kind: "native",
    providerId: "codex",
    profileId: "default",
    model: "gpt-5.4",
    effort: "high",
    ready: true,
  });
  assert.deepEqual(codexDefault.runtime, {
    kind: "native",
    runtimeId: "codex",
    model: "gpt-5.4",
    effort: "high",
  });
  assert.equal(codexDefault.label, "Codex · gpt-5.4 · High");

  // Stale saved Gemini CLI effort is not an applied/requested transport parameter.
  assert.equal(
    formatNativeSelectionLabel({ providerId: "gemini-cli", model: "gemini-2.5-pro", effort: "high" }),
    "Gemini CLI · 2.5 Pro",
  );
  const geminiCli = selectAgentTaskRuntime(sampleConfig, undefined, {
    kind:"native", providerId:"gemini-cli", profileId:"", model:"gemini-2.5-pro", effort:"high", ready:true,
  });
  assert.deepEqual(geminiCli.runtime,{kind:"native",runtimeId:"gemini-cli",model:"gemini-2.5-pro"});
  assert.equal(formatAntigravitySelectionLabel("gemini-4-neon", "high"), "Antigravity · 4 Neon · High");
  assert.deepEqual(resolveNativeSelectionSlot({ profileId: "claude-code@acct_abcd1234" }), {
    providerId: "claude-code",
    profileId: "acct_abcd1234",
    runtimeId: "claude-code@acct_abcd1234",
  });
});

test("createAntigravityAcpClient and createNativeAccountsClient issue expected multi-account HTTP requests", async () => {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const acpStatePayload = makeAcpState();
  const nativeProviders = makeNativeProviders();

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url.includes("/api/v1/agent/antigravity/login")) {
      return new Response(
        JSON.stringify({ status: "completed", authenticated: true, profileId: "agy_new01" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/v1/agent/antigravity/")) {
      return new Response(JSON.stringify(acpStatePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/v1/agent/understanding/native/profiles")) {
      return new Response(JSON.stringify({ providers: nativeProviders }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/profiles") && method === "POST" && !url.endsWith("/select")) {
      return new Response(
        JSON.stringify({ provider: nativeProviders[0], createdProfileId: "acct_new12345" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/profiles/select") || (url.includes("/profiles/") && method === "DELETE")) {
      return new Response(JSON.stringify({ provider: nativeProviders[0] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/claude-code/login-code")) {
      return new Response(JSON.stringify({ submitted: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/login") && method !== "DELETE") {
      return new Response(
        JSON.stringify({
          state: "pending",
          runtimeId: "codex",
          userCode: "ABCD-1234",
          verificationUrl: "https://auth.openai.com/codex/device",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const acpClient = createAntigravityAcpClient({ baseUrl: "http://127.0.0.1:5179", fetch: mockFetch });
  await acpClient.state(undefined, "agy_backup01");
  await acpClient.probe(undefined, "agy_backup01");
  await acpClient.createProfile?.("工作号");
  await acpClient.selectProfile?.("agy_backup01");
  await acpClient.deleteProfile?.("agy_backup01");
  await acpClient.login("oauth-personal", undefined, { newProfile: true, label: "个人副号" });

  const nativeClient = createNativeAccountsClient({ baseUrl: "http://127.0.0.1:5179", fetch: mockFetch });
  const providers = await nativeClient.listProviders();
  assert.equal(providers.length, 3);
  const created = await nativeClient.createProfile("claude-code", "副号");
  assert.equal(created.createdProfileId, "acct_new12345");
  await nativeClient.selectProfile("claude-code", "acct_work9999");
  await nativeClient.deleteProfile("claude-code", "acct_work9999");
  await nativeClient.startLogin("codex", { profileId: "acct_work9999" });
  await nativeClient.submitClaudeCode("code-123", { profileId: "acct_work9999" });
  await nativeClient.loginStatus("codex");
  await nativeClient.cancelLogin("codex");
  await nativeClient.authorizeApiKey("gemini-cli", {
    apiKey: "sk-test",
    model: "gemini-2.5-pro",
    profileId: "acct_work9999",
  });
  const binding={modelProfileId:"mp_"+"a".repeat(32),expectedRevision:"b".repeat(64),profileId:"acct_work9999"};
  await nativeClient.authorizeApiKey("codex",binding);
  assert.deepEqual(calls.at(-1)?.body,{mode:"saved-model-profile",consent:true,...binding});
  await nativeClient.disconnect("gemini-cli", "acct_work9999");

  assert.equal(calls[0]?.url, "http://127.0.0.1:5179/api/v1/agent/antigravity/state?profileId=agy_backup01");
  assert.deepEqual(calls[1]?.body, { profileId: "agy_backup01" });
  assert.deepEqual(calls[2], {
    url: "http://127.0.0.1:5179/api/v1/agent/antigravity/profiles",
    method: "POST",
    body: { label: "工作号" },
  });
  assert.deepEqual(calls[4], {
    url: "http://127.0.0.1:5179/api/v1/agent/antigravity/profiles/agy_backup01",
    method: "DELETE",
    body: undefined,
  });
  assert.deepEqual(calls[5]?.body, { method: "oauth-personal", newProfile: true, label: "个人副号" });
  assert.equal(
    calls.at(-1)?.url,
    "http://127.0.0.1:5179/api/v1/agent/understanding/native/gemini-cli/authorization?profileId=acct_work9999",
  );
  assert.equal(calls.at(-1)?.method, "DELETE");
});

test("workspace and account budget error codes map cleanly without triggering quota-switch UI or generic HTTP 409", () => {
  const workspaceCodes = [
    "active_time_budget",
    "active_time_budget_estimate",
    "model_call_budget",
    "tool_call_budget",
  ] as const;
  for (const code of workspaceCodes) {
    const zh = taskIssueText[code];
    const en = describeTaskIssue(code, (_z, e) => e);
    assert.ok(zh, `taskIssueText should define ${code}`);
    assert.ok(en, `describeTaskIssue en should define ${code}`);
    assert.equal(isQuotaOrRateLimitError(code), false, `code should not match quota filter: ${code}`);
    assert.equal(isQuotaOrRateLimitError(zh), false, `zh copy should not match quota filter: ${code}`);
    assert.equal(isQuotaOrRateLimitError(en), false, `en copy should not match quota filter: ${code}`);

    const err = new AgentTaskClientError(zh, code, "ct_0123456789abcdef0123456789abcdef");
    const zhGuidance = buildCompanionTaskGuidance(err, (z) => z);
    assert.ok(zhGuidance, `buildCompanionTaskGuidance should handle ${code}`);
    assert.equal(zhGuidance.primaryAction, "open_budget");
    assert.equal(isQuotaOrRateLimitError(zhGuidance.detail), false);
    const enGuidance = buildCompanionTaskGuidance(err, (_z, e) => e);
    assert.ok(enGuidance);
    assert.equal(enGuidance.primaryAction, "open_budget");
    assert.equal(isQuotaOrRateLimitError(enGuidance.detail), false);
  }

  const accountCodes = ["account_model_budget_exhausted", "account_tool_budget_exhausted"] as const;
  for (const code of accountCodes) {
    const zh = taskIssueText[code];
    const en = describeTaskIssue(code, (_z, e) => e);
    assert.ok(zh, `taskIssueText should define ${code}`);
    assert.ok(en, `describeTaskIssue en should define ${code}`);
    assert.equal(isQuotaOrRateLimitError(code), false);
    assert.equal(isQuotaOrRateLimitError(zh), false);
    assert.equal(isQuotaOrRateLimitError(en), false);

    const err = new AgentTaskClientError(zh, code, "ct_0123456789abcdef0123456789abcdef");
    const guidance = buildCompanionTaskGuidance(err, (z) => z);
    assert.ok(guidance, `buildCompanionTaskGuidance should handle ${code}`);
    assert.equal(guidance.primaryAction, "open_settings");
    assert.equal(isQuotaOrRateLimitError(guidance.detail), false);
  }

  assert.equal(
    buildCompanionTaskGuidance(new Error("任务未接受本次操作（HTTP 409）；输入保留，没有自动重发。"), (z) => z),
    undefined,
  );
});

test("local provider format/thinking/options rejection is compatibility guidance, never provider body or automatic retry",()=>{
  const privateBody="PRIVATE_PROVIDER_BODY_AND_TOKEN_DO_NOT_DISPLAY";
  for(const code of ["local_chat_format_rejected","local_chat_thinking_unsupported","local_chat_option_rejected"]){
    assert.ok(taskIssueText[code]);assert.match(describeTaskIssue(code,(z)=>z)??"",/未自动重发/);
    const guide=buildCompanionTaskGuidance(new AgentTaskClientError(privateBody,code,"ct_"+"b".repeat(32)),z=>z);
    assert.ok(guide);assert.match(guide.detail,/不是模型智能测评结果/);assert.doesNotMatch(JSON.stringify(guide),new RegExp(privateBody));
    assert.equal(guide.actions.includes("retry_send"),false);assert.equal(guide.primaryAction,"open_sidebar_models");
    const en=buildCompanionTaskGuidance(new AgentTaskClientError(privateBody,code),(_z,e)=>e);assert.ok(en);assert.match(en.detail,/not a measure of model intelligence/);
  }
  const unknown=buildCompanionTaskGuidance(new AgentTaskClientError(privateBody,"model_provider_400"),z=>z);
  assert.ok(unknown);assert.doesNotMatch(JSON.stringify(unknown),new RegExp(privateBody));
});
