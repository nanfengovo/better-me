import { syntheticIntent } from "./fixtures/chat-intent.js";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import {
  AgentExecutionEventSchema,
  AgentTaskSchema,
  AntigravityAcpStateSchema,
  FreeChatTaskSchema,
  agentTaskSourceFingerprint,
  careerRuntimeBinding,
  type AgentExecutionEvent,
  type UnderstandingGrant,
} from "@better-me/agent-contracts";
import {
  AntigravityAcpClientProcess,
  AntigravityAcpError,
  antigravityPromptDeadline,
  extractCatalogFromSessionResult,
  validateAntigravityPermissionMode,
  validateRelativeAppDataDir,
  type AntigravitySpawnFn,
  type AntigravityStdioProcess,
} from "../src/antigravity/client.js";
import { AntigravityAcpService } from "../src/antigravity/service.js";
import { AgentMessageMetaSchema } from "../src/chat/types.js";
import { createAgentServer } from "../src/server.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";
import {
  assertRuntimeAllowedForGrants,
  bindGrantsForTaskEgress,
  createTaskCloudEgressConsent,
} from "../src/sources/egress-policy.js";
import { ModelUsageMeter, providerTokenCounts } from "../src/tasks/usage-meter.js";
import { registerTestIdentity } from "./fixtures/identity.js";

interface SyntheticAcpRecord {
  spawnArgs: string[][];
  rpcMethods: Array<{ method: string; params: Record<string, unknown> }>;
  permissionResponses: unknown[];
}

function buildConfigOptions(baseModel: string, thoughtLevel: string, mode: string) {
  const isOrchestrator = baseModel.startsWith("gemini-pro-orchestrator");
  const isThreeTier =
    baseModel === "gemini-4-carbon" ||
    baseModel === "claude-opus-5-5" ||
    baseModel === "claude-sonnet-5-5";

  const options: Array<Record<string, unknown>> = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: baseModel,
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        { value: "gemini-pro-orchestrator-neon", name: "Orchestrator · Gemini 4 Neon" },
      ],
    },
  ];

  if (!isOrchestrator) {
    const efforts = isThreeTier
      ? [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ]
      : [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "Extra High" },
        ];
    const clamped = efforts.some((e) => e.value === thoughtLevel) ? thoughtLevel : "high";
    options.push({
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: clamped,
      options: efforts,
    });
  }

  options.push({
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: mode,
    options: [
      { value: "default", name: "Default" },
      { value: "accept-edits", name: "Accept Edits" },
      { value: "auto", name: "Auto" },
      { value: "plan", name: "Plan" },
    ],
  });

  return options;
}

function createMockAcpSpawner(options: {
  emitPermissionRequest?: boolean;
  emitOversizedCommandsFrame?: boolean;
  replyJsonText?: string;
  injectNonReplyChunks?: boolean;
  beforePromptResult?: () => Promise<void>;
  onPromptWire?: (sendUpdate: (update: Record<string,unknown>, sessionOverride?:string)=>void)=>Promise<void>;
  promptStartDelayMs?: number;
  authenticateDelayMs?: number;
  requireAuthenticateFirst?: boolean;
  failAuthenticateWhenProcessPerSession?: boolean;
  ignoreConfigId?: "model"|"thought_level"|"mode";
  quietPromptUntilWire?: boolean;
  initialEffort?: "low"|"medium"|"high";
} = {}): { spawnProcess: AntigravitySpawnFn; record: SyntheticAcpRecord; isAuthenticated: () => boolean } {
  const record: SyntheticAcpRecord = {
    spawnArgs: [],
    rpcMethods: [],
    permissionResponses: [],
  };
  let authenticated = !options.requireAuthenticateFirst;

  const spawnProcess: AntigravitySpawnFn = (_command, args) => {
    record.spawnArgs.push([...args]);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();

    let sessionSeq = 0;
    let promptSeq = 0;
    let currentModel = "gemini-4-neon";
    let currentEffort: string = options.initialEffort ?? "high";
    let currentMode = "default";
    let nextServerReqId = 9000;
    const pendingServerRequests = new Map<number, (result: unknown) => void>();

    const sendLine = (msg: Record<string, unknown>) => {
      stdout.write(`${JSON.stringify(msg)}\n`);
    };

    let buffer = "";
    stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
        if (!line) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;

        if (typeof msg["id"] === "number" && !("method" in msg)) {
          const waiter = pendingServerRequests.get(msg["id"]);
          if (waiter) {
            pendingServerRequests.delete(msg["id"]);
            waiter(msg["result"]);
          }
          continue;
        }

        const id = msg["id"];
        const method = String(msg["method"] ?? "");
        const params = (msg["params"] as Record<string, unknown> | undefined) ?? {};
        record.rpcMethods.push({ method, params });

        if (method === "initialize") {
          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "agy", title: "Antigravity", version: "1.5.18" },
              agentCapabilities: {
                loadSession: true,
                promptCapabilities: { image: true, embeddedContext: true },
              },
              authMethods: [
                { id: "oauth-personal", name: "Log in with Google" },
                { id: "gemini-api-key", name: "Use Gemini API key" },
                { id: "vertex-ai", name: "Vertex AI" },
              ],
            },
          });
          continue;
        }

        if (method === "authenticate") {
          if (options.failAuthenticateWhenProcessPerSession && args.includes("--process-per-session")) {
            sendLine({
              jsonrpc: "2.0",
              id,
              error: { code: -32800, message: "Sign-in was cancelled." },
            });
            continue;
          }
          const waitMs = options.authenticateDelayMs ?? 0;
          setTimeout(() => {
            authenticated = true;
            sendLine({ jsonrpc: "2.0", id, result: {} });
          }, waitMs);
          continue;
        }

        if (method === "session/new") {
          if (!authenticated) {
            sendLine({
              jsonrpc: "2.0",
              id,
              error: { code: -32000, message: "Authentication required" },
            });
            continue;
          }
          const appDataIdx = args.indexOf("--app-data-dir");
          const appDataVal = appDataIdx >= 0 ? args[appDataIdx + 1] : "";
          if (appDataVal && path.isAbsolute(appDataVal)) {
            sendLine({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32603,
                message: `Internal error: language server failed to start: must not be absolute: ${appDataVal}`,
              },
            });
            continue;
          }
          const sessionId = `sess_mock_${++sessionSeq}`;
          currentModel = "gemini-4-neon";
          currentEffort = options.initialEffort ?? "high";
          currentMode = typeof params["permissionMode"] === "string" ? String(params["permissionMode"]) : "default";

          if (options.emitOversizedCommandsFrame !== false) {
            // Simulate > 140 KB `available_commands_update` notification (approx 180 KB)
            const giantDescription = "skill-doc-".repeat(18_500);
            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "available_commands_update",
                  availableCommands: [{ name: "giant-skill", description: giantDescription }],
                },
              },
            });
          }

          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              sessionId,
              configOptions: buildConfigOptions(currentModel, currentEffort, currentMode),
              models: {
                currentModelId: "gemini-4-neon-high",
                availableModels: [
                  { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
                  { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
                  { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
                  { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (Extra High)" },
                  { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
                  { modelId: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
                  { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
                  { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
                  { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
                  { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
                  { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator · Gemini 4 Neon" },
                ],
              },
              modes: {
                currentModeId: currentMode,
                availableModes: [
                  { id: "default", name: "Default" },
                  { id: "accept-edits", name: "Accept Edits" },
                  { id: "auto", name: "Auto" },
                  { id: "plan", name: "Plan" },
                ],
              },
              _meta: {
                antigravity: {
                  tier: { id: "g1-ultra-tier", name: "Google AI Ultra", paid: true },
                },
              },
            },
          });
          continue;
        }

        if (method === "session/set_config_option") {
          const configId = String(params["configId"] ?? "");
          const value = String(params["value"] ?? "");
          if(configId!==options.ignoreConfigId){
            if (configId === "model") currentModel = value;
            else if (configId === "thought_level") currentEffort = value;
            else if (configId === "mode") currentMode = value;
          }
          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              configOptions: buildConfigOptions(currentModel, currentEffort, currentMode),
            },
          });
          continue;
        }

        if (method === "session/prompt") {
          const sessionId = String(params["sessionId"] ?? "");
          const intent = syntheticIntent(params);
          const turnNumber = intent ? promptSeq + 1 : ++promptSeq;
          void (async () => {
            if (options.promptStartDelayMs && options.promptStartDelayMs > 0) {
              await delay(options.promptStartDelayMs);
            }
            if(options.quietPromptUntilWire){
              await options.onPromptWire?.((update,sessionOverride)=>sendLine({jsonrpc:"2.0",method:"session/update",params:{sessionId:sessionOverride??sessionId,update}}));
              return; // explicit silent fixture: no hidden preexisting progress
            }
            const thoughtText =
              turnNumber === 1
                ? "1. 核对候选人核心分布式架构经历与岗位要求。\n\n2. 保持证据边界，不捏造未确认指标。"
                : `第 ${turnNumber} 轮推理：核对补充压测数据与延迟分位数。`;
            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "agent_thought_chunk",
                  content: { type: "text", text: thoughtText },
                },
              },
            });

            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "plan",
                  entries: [
                    { content: "提取岗位关键信号", status: "completed", priority: "high" },
                    { content: "生成结构化建议答复", status: "in_progress", priority: "medium" },
                  ],
                },
              },
            });

            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: "call_read_1",
                  name: "read_file",
                  title: "读取岗位对照上下文",
                  kind: "read",
                  status: "in_progress",
                  locations: [{ path: "resume/context.md", line: 12 }],
                },
              },
            });

            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "tool_call_update",
                  toolCallId: "call_read_1",
                  status: "completed",
                  rawOutput: "已核对上下文摘要",
                },
              },
            });

            if (options.emitPermissionRequest) {
              const permId = ++nextServerReqId;
              const permPromise = new Promise<unknown>((resolve) => {
                pendingServerRequests.set(permId, resolve);
              });
              sendLine({
                jsonrpc: "2.0",
                id: permId,
                method: "session/request_permission",
                params: {
                  sessionId,
                  toolCall: { toolCallId: "call_mut_9", title: "写入工作区文件" },
                  options: [
                    { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
                    { optionId: "reject_once", kind: "reject_once", name: "Reject" },
                  ],
                },
              });
              const permOutcome = await permPromise;
              record.permissionResponses.push(permOutcome);
            }

            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "usage_update",
                  used: 2450,
                  size: 1_048_576,
                },
              },
            });

            const finalJson =
              intent ?? options.replyJsonText ??
              JSON.stringify({
                kind: "reply",
                content:
                  turnNumber === 1
                    ? "Antigravity ACP 已基于证据边界生成职业分析建议，未改动简历原文。"
                    : `第 ${turnNumber} 轮跟进建议：已结合补充压测数据完善回答。`,
              });
            if(options.injectNonReplyChunks){
              const emit=(id:string,kind:string,content:Record<string,unknown>)=>sendLine({jsonrpc:"2.0",method:"session/update",params:{sessionId:id,update:{sessionUpdate:kind,content}}});
              for(const [sid,kind,content] of [
                [sessionId,"agent_message_chunk",{type:"text",text:"PRIVATE_AUDIENCE",annotations:{audience:["assistant"]}}],
                [sessionId,"agent_message_chunk",{type:"text",text:"PRIVATE_AUDIENCE",annotations:{audience:["user","unknown"]}}],
                [sessionId,"agent_thought_chunk",{type:"text",text:"NOT_PROSE"}],
                [sessionId,"tool_call_update",{type:"text",text:"TOOL_RESULT"}],
                [sessionId,"agent_message_chunk",{type:"resource",text:"RESOURCE"}],
                [sessionId+"-other","agent_message_chunk",{type:"text",text:"WRONG_SESSION"}],
              ] as const)emit(sid,kind,content);
            }
            const midpoint = Math.floor(finalJson.length / 2);
            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: finalJson.slice(0, midpoint) },
                },
              },
            });
            sendLine({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: finalJson.slice(midpoint) },
                },
              },
            });

            await options.onPromptWire?.((update,sessionOverride)=>sendLine({jsonrpc:"2.0",method:"session/update",params:{sessionId:sessionOverride??sessionId,update}}));
            await options.beforePromptResult?.();
            sendLine({
              jsonrpc: "2.0",
              id,
              result: {
                stopReason: "end_turn",
                usage: {
                  inputTokens: 1800,
                  outputTokens: 420,
                  cachedReadTokens: 600,
                  thoughtTokens: 230,
                  totalTokens: 2450,
                },
              },
            });
          })();
          continue;
        }

        if (method === "session/close") {
          sendLine({ jsonrpc: "2.0", id, result: {} });
          continue;
        }
      }
    });

    const proc: AntigravityStdioProcess = {
      pid: undefined,
      stdin,
      stdout,
      stderr,
      kill: () => {
        stdin.end();
        stdout.end();
        stderr.end();
        emitter.emit("close", 0, null);
        return true;
      },
      on: (event: string, listener: (...a: any[]) => void) => {
        emitter.on(event, listener);
        return proc as never;
      },
      once: (event: string, listener: (...a: any[]) => void) => {
        emitter.once(event, listener);
        return proc as never;
      },
      removeListener: (event: string, listener: (...a: any[]) => void) => {
        emitter.removeListener(event, listener);
        return proc as never;
      },
    };
    return proc;
  };

  return { spawnProcess, record, isAuthenticated: () => authenticated };
}

test("Antigravity ACP validates relative --app-data-dir, rejects yolo mode, narrows/omits thought_level dynamically, tolerates >140KB frames, and auto-denies permission prompts", async () => {
  assert.equal(validateRelativeAppDataDir("betterme-acp-owner1"), "betterme-acp-owner1");
  for (const invalid of ["", "/Users/test/.gemini/acp", "../escape", "nested/dir", "C:\\temp\\acp"]) {
    assert.throws(
      () => validateRelativeAppDataDir(invalid),
      (err: unknown) => err instanceof AntigravityAcpError && err.code === "invalid_acp_app_data_dir" && err.status === 400,
    );
  }

  assert.equal(validateAntigravityPermissionMode("plan"), "plan");
  assert.equal(validateAntigravityPermissionMode("accept-edits"), "accept-edits");
  assert.throws(
    () => validateAntigravityPermissionMode("yolo"),
    (err: unknown) => err instanceof AntigravityAcpError && err.code === "unsupported_permission_mode" && err.status === 400,
  );

  const { spawnProcess, record } = createMockAcpSpawner({
    emitPermissionRequest: true,
    emitOversizedCommandsFrame: true,
  });

  const client = new AntigravityAcpClientProcess({
    command: "/usr/local/bin/agy",
    appDataDir: "betterme-acp-unit",
    spawnProcess,
  });

  try {
    const init = await client.ensureInitialized();
    assert.equal(init.version, "1.5.18");
    assert.equal(init.supportsImages, true);
    assert.ok(record.spawnArgs[0]?.includes("--stdio"));
    assert.ok(record.spawnArgs[0]?.includes("--process-per-session"));
    assert.ok(record.spawnArgs[0]?.includes("--sandbox"));
    assert.ok(record.spawnArgs[0]?.includes("--include-default-customizations=false"));
    const appDataIdx = record.spawnArgs[0]!.indexOf("--app-data-dir");
    assert.equal(record.spawnArgs[0]![appDataIdx + 1], "betterme-acp-unit");

    // Unsupported explicit effort must never dispatch or silently downgrade.
    const beforePrompts=record.rpcMethods.filter(m=>m.method==="session/prompt").length;
    await assert.rejects(client.runPrompt({prompt:"Synthetic unsupported effort",model:"gemini-4-carbon",effort:"xhigh",permissionMode:"plan"}),/未提供该思考强度/);
    assert.equal(record.rpcMethods.filter(m=>m.method==="session/prompt").length,beforePrompts);
    // An explicitly supported selection gets its exact confirmed receipt.
    const carbonRes = await client.runPrompt({
      prompt: "Analyze architecture tradeoffs",
      model: "gemini-4-carbon",
      effort: "high",
      permissionMode: "plan",
    });
    assert.equal(carbonRes.resolvedModelSlug, "gemini-4-carbon-high");
    assert.equal(carbonRes.effort, "high");
    assert.equal(carbonRes.usage?.thoughtTokens, 230);
    // Permission request must have been auto-denied using reject_once
    assert.equal(record.permissionResponses.length, 1);
    assert.deepEqual(record.permissionResponses[0], {
      outcome: { outcome: "selected", optionId: "reject_once" },
    });

    // 2. Orchestrator model omits `thought_level` completely (no invalid set_config_option call)
    const beforeCount = record.rpcMethods.length;
    const orchRes = await client.runPrompt({
      prompt: "Coordinate multi-file review",
      model: "gemini-pro-orchestrator-neon",
      permissionMode: "plan",
    });
    assert.equal(orchRes.resolvedModelSlug, "gemini-pro-orchestrator-neon");
    assert.equal(orchRes.effort, undefined);
    const orchSetCalls = record.rpcMethods
      .slice(beforeCount)
      .filter((m) => m.method === "session/set_config_option");
    assert.equal(
      orchSetCalls.some((m) => m.params["configId"] === "thought_level"),
      false,
      "Orchestrator must not send session/set_config_option for thought_level",
    );
  } finally {
    await client.close();
  }
});

test("End-to-end Antigravity ACP HTTP routes, controlled free_chat task execution, live SSE /tasks/:id/stream replay, and ModelUsageMeter telemetry", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-antigravity-http-"));
  const { spawnProcess } = createMockAcpSpawner({
    emitPermissionRequest: true,
    emitOversizedCommandsFrame: true,
    promptStartDelayMs: 25,
  });

  const antigravityService = new AntigravityAcpService({
    ownerId: "synthetic-owner-acp",
    directory: path.join(directory, "acp-state"),
    binaryPath: "/usr/local/bin/agy",
    spawnProcess,
    loginRunner: async () => ({ exitCode: 0 }),
  });

  const server = createAgentServer({
    host: "127.0.0.1",
    port: 0,
    authToken: "synthetic-acp-token",
    allowedOrigins: ["http://127.0.0.1:5173"],
    runtimeDefinitions: [],
    identityDirectory: path.join(directory, "accounts"),
    runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"),
    checkpointer: new MemorySaver() as never,
    antigravityService,
  });

  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    const alice = await registerTestIdentity(base, "synthetic-acp-token", "alice-acp");
    const bob = await registerTestIdentity(base, "synthetic-acp-token", "bob-acp");

    const headers = (owner = alice.headers, extra: Record<string, string> = {}) => ({
      ...owner,
      Authorization: "Bearer synthetic-acp-token",
      "Content-Type": "application/json",
      ...extra,
    });

    // 1. CORS origin guard, Last-Event-ID preflight header & ACP /state + /probe + /models + /login endpoints
    const preflightRes = await fetch(`${base}/api/v1/agent/antigravity/state`, {
      method: "OPTIONS",
      headers: { Origin: "http://127.0.0.1:5173" },
    });
    assert.equal(preflightRes.status, 204);
    assert.match(preflightRes.headers.get("access-control-allow-headers") ?? "", /Last-Event-ID/);

    const badOriginRes = await fetch(`${base}/api/v1/agent/antigravity/state`, {
      headers: headers(alice.headers, { Origin: "https://evil.example" }),
    });
    assert.equal(badOriginRes.status, 403);

    const stateRes = await fetch(`${base}/api/v1/agent/antigravity/state`, { headers: headers() });
    assert.equal(stateRes.status, 200);
    const state = AntigravityAcpStateSchema.parse(await stateRes.json());
    assert.equal(state.available, true);
    assert.equal(state.installed, true);
    assert.equal(state.authenticated, true);
    assert.equal(state.version, "1.5.18");
    assert.equal(state.tier?.id, "g1-ultra-tier");
    assert.ok(state.models.some((m) => m.id === "gemini-4-neon" && m.supportedEfforts.includes("xhigh")));
    assert.ok(state.models.some((m) => m.id === "gemini-4-carbon" && !m.supportedEfforts.includes("xhigh")));
    assert.ok(state.models.some((m) => m.id === "gemini-pro-orchestrator-neon" && m.isOrchestrator));

    const modelsRes = await fetch(`${base}/api/v1/agent/antigravity/models`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({}),
    });
    assert.equal(modelsRes.status, 200);

    const loginRes = await fetch(`${base}/api/v1/agent/antigravity/login`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ method: "oauth-personal" }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as { status: string; authenticated: boolean };
    assert.equal(loginBody.status, "completed");
    assert.equal(loginBody.authenticated, true);

    // 2. Reject invalid `yolo` permission mode at task start boundary (400)
    const runtime = {
      kind: "antigravity" as const,
      model: "gemini-4-neon",
      effort: "high" as const,
      permissionMode: "plan" as const,
    };
    const runtimeBinding = careerRuntimeBinding(runtime);
    assert.equal(runtimeBinding.id, "antigravity:gemini-4-neon-high");
    assert.equal(runtimeBinding.label, "Antigravity · gemini-4-neon-high");

    const createRes = await fetch(`${base}/api/v1/agent/tasks`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        kind: "free_chat",
        workspaceKey: "acp-chat-ws",
        rootScopeKey: "acp-chat-scope",
        objective: "评估高并发简历亮点表达",
        conversation: {
          messages: [{ id: "u1", role: "user", content: "请帮我评估这段网关优化经历应该补充哪些事实证据？" }],
        },
        runtimeBinding,
        consent: true,
        idempotencyKey: "acp-free-chat-1",
      }),
    });
    assert.equal(createRes.status, 201);
    let task = AgentTaskSchema.parse(((await createRes.json()) as { task: unknown }).task);

    const yoloAttempt = await fetch(`${base}/api/v1/agent/tasks/${task.id}/start`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        expectedRevision: task.revision,
        sourceFingerprint: agentTaskSourceFingerprint(task),
        runtimeBinding,
        runtime: { ...runtime, permissionMode: "yolo" },
        consent: true,
      }),
    });
    assert.equal(yoloAttempt.status, 400);

    // 3. Start controlled Antigravity task & verify owner isolation on /stream
    const startRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/start`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        expectedRevision: task.revision,
        sourceFingerprint: agentTaskSourceFingerprint(task),
        runtimeBinding,
        runtime,
        consent: true,
      }),
    });
    assert.equal(startRes.status, 202);

    // Foreign owner cannot subscribe to Alice's SSE stream
    const bobStreamRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/stream?after=0`, {
      headers: headers(bob.headers),
    });
    assert.equal(bobStreamRes.status, 404);

    // Invalid cursor returns 422
    const badCursorRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/stream?after=notanumber`, {
      headers: headers(),
    });
    assert.equal(badCursorRes.status, 422);

    // Collect SSE execution stream frames
    const streamRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/stream?after=0`, {
      headers: headers(),
    });
    assert.equal(streamRes.status, 200);
    assert.match(streamRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const rawSse = await streamRes.text();
    const sseEvents: AgentExecutionEvent[] = rawSse
      .split("\n\n")
      .map((block) => {
        const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
        return dataLine ? AgentExecutionEventSchema.parse(JSON.parse(dataLine.slice(6))) : undefined;
      })
      .filter((item): item is AgentExecutionEvent => item !== undefined);

    assert.ok(sseEvents.some((e) => e.type === "phase" && e.phase === "thinking"));
    assert.equal(sseEvents.some((e) => e.type === "thought_delta"),false,"private reasoning cannot be streamed");
    assert.ok(sseEvents.some((e) => e.type === "model_finished" && e.fragmentTiming?.firstObservedThoughtMs !== undefined));
    assert.equal(sseEvents.some(e => e.type === "completed" && e.summary.thoughtPreview!==undefined),false);
    assert.ok(sseEvents.some((e) => e.type === "plan_update" && e.entries.length === 2));
    const readStart = sseEvents.find((e) => e.type === "tool_call" && e.toolCall.name === "read_file" && e.toolCall.kind === "read");
    assert.ok(readStart?.type === "tool_call");
    assert.notEqual(readStart.toolCall.toolCallId, "call_read_1");
    assert.ok(sseEvents.some((e) => e.type === "tool_call_update" && e.toolCallId === readStart.toolCall.toolCallId && e.status === "completed"));
    assert.ok(sseEvents.some((e) => e.type === "tool_call" && e.toolCall.status === "denied"));
    assert.ok(sseEvents.some((e) => e.type === "usage_update" && e.usedTokens === 2450));
    const liveText=sseEvents.filter(e=>e.type==="text_delta");
    assert.ok(liveText.every(e=>e.provisionalProse===true));
    assert.equal(liveText.map(e=>e.text).join(""),"Antigravity ACP 已基于证据边界生成职业分析建议，未改动简历原文。");
    assert.ok(sseEvents.some((e) => e.type === "completed" && e.summary.thoughtTokens === 230));

    // Verify cursor replay (?after=3 returns strictly seq > 3)
    const replayRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/stream?after=3`, {
      headers: headers(),
    });
    assert.equal(replayRes.status, 200);
    const replayText = await replayRes.text();
    const replayed = replayText
      .split("\n\n")
      .map((block) => {
        const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
        return dataLine ? AgentExecutionEventSchema.parse(JSON.parse(dataLine.slice(6))) : undefined;
      })
      .filter((item): item is AgentExecutionEvent => item !== undefined);
    assert.ok(replayed.length > 0 && replayed.every((e) => e.seq > 3));

    // Poll settled task & verify reply.meta carries Antigravity provenance + executionSummary
    for (let i = 0; i < 100; i++) {
      const check = await fetch(`${base}/api/v1/agent/tasks/${task.id}`, { headers: headers() });
      task = AgentTaskSchema.parse(((await check.json()) as { task: unknown }).task);
      if (task.status !== "running") break;
      await delay(10);
    }
    assert.equal(task.status, "awaiting_answer");
    assert.equal(task.kind, "free_chat");
    assert.equal(task.reply?.content, "Antigravity ACP 已基于证据边界生成职业分析建议，未改动简历原文。");
    assert.equal(task.reply?.meta?.provider, "antigravity");
    assert.equal(task.reply?.meta?.effort, "high");
    assert.equal(typeof task.reply?.meta?.durationMs, "number");
    assert.equal(task.reply?.meta?.executionSummary?.thoughtTokens, 230);
    assert.equal(task.reply?.meta?.executionSummary?.toolCount, 2);

    // 4. Multi-turn regression: Turn 2 (`POST /tasks/:id/answer`) immediately followed by
    // `GET /tasks/:id/stream?after=0` must stay open, emit ONLY Turn 2 live events (seq > Turn 1 max),
    // and never replay Turn 1's stale trace or premature `completed` frame.
    const turn1MaxSeq = Math.max(...sseEvents.map((e) => e.seq));
    const answerRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/answer`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        expectedRevision: task.revision,
        sourceFingerprint: agentTaskSourceFingerprint(task),
        runtimeBinding,
        runtime,
        consent: true,
        message: {
          id: "u2",
          role: "user",
          content: "我补充了 P99 从 180ms 降到 42ms 的压测记录，请继续分析。",
        },
      }),
    });
    assert.equal(answerRes.status, 202);

    // Open SSE immediately after 202 (while mock prompt still has 25ms startup delay)
    const turn2StreamRes = await fetch(`${base}/api/v1/agent/tasks/${task.id}/stream?after=0`, {
      headers: headers(),
    });
    assert.equal(turn2StreamRes.status, 200);
    const turn2RawSse = await turn2StreamRes.text();
    const turn2Events: AgentExecutionEvent[] = turn2RawSse
      .split("\n\n")
      .map((block) => {
        const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
        return dataLine ? AgentExecutionEventSchema.parse(JSON.parse(dataLine.slice(6))) : undefined;
      })
      .filter((item): item is AgentExecutionEvent => item !== undefined);

    assert.ok(turn2Events.length > 0, "Expected live Turn 2 SSE events");
    assert.ok(
      turn2Events.every((e) => e.seq > turn1MaxSeq),
      `Expected every Turn 2 event seq > ${turn1MaxSeq}, got ${turn2Events.map((e) => e.seq).join(",")}`,
    );
    assert.equal(
      turn2Events.some((e) => e.type === "thought_delta" && e.text.includes("分布式架构")),
      false,
      "Turn 2 SSE stream must not replay Turn 1 thought_delta",
    );
    assert.equal(turn2Events.some(e => e.type === "thought_delta"), false, "private reasoning is never exposed across turns");
    assert.ok(turn2Events.some(e => e.type === "model_finished" && e.fragmentTiming?.firstObservedThoughtMs !== undefined));
    assert.ok(turn2Events.some((e) => e.type === "completed"));

    for (let i = 0; i < 100; i++) {
      const check = await fetch(`${base}/api/v1/agent/tasks/${task.id}`, { headers: headers() });
      task = FreeChatTaskSchema.parse(((await check.json()) as { task: unknown }).task);
      if (task.status !== "running") break;
      await delay(10);
    }
    assert.equal(task.status, "awaiting_answer");
    assert.equal((task.kind === "free_chat" ? task.reply?.content : undefined), "第 2 轮跟进建议：已结合补充压测数据完善回答。");

    // 5. Verify ModelUsageMeter /api/v1/agent/usage records Antigravity · gemini-4-neon-high across both turns
    const usageRes = await fetch(`${base}/api/v1/agent/usage`, { headers: headers() });
    assert.equal(usageRes.status, 200);
    const usageSnap = (await usageRes.json()) as {
      models: Array<{ label: string; kind: string; calls: number; inputTokens: number; outputTokens: number }>;
      telemetry?: Record<string, { cachedInputTokens?: number }>;
      history?: Array<{ providers?: Record<string, { calls: number; inputTokens: number }> }>;
    };
    const agyModel = usageSnap.models.find((m) => m.label === "Antigravity · gemini-4-neon-high");
    assert.ok(agyModel, "Expected Antigravity · gemini-4-neon-high in usage snapshot");
    assert.equal(agyModel.kind, "native");
    // Natural source-free cloud replies no longer spend a planner call per turn.
    assert.equal(sseEvents.filter(event => event.type === "model_finished").length, 1);
    assert.equal(sseEvents.filter(event => event.type === "completed").length, 1);
    assert.equal(turn2Events.filter(event => event.type === "model_finished").length, 1);
    assert.equal(turn2Events.filter(event => event.type === "completed").length, 1);
    assert.equal(agyModel.calls, 2);
    assert.equal(agyModel.inputTokens, 3600);
    assert.equal(agyModel.outputTokens, 840);
    assert.equal(usageSnap.telemetry?.["Antigravity · gemini-4-neon-high"]?.cachedInputTokens, 1200);
    assert.equal(usageSnap.history?.[0]?.providers?.["antigravity"]?.calls, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await antigravityService.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Private-source egress policy blocks Antigravity ACP by default and allows only task-bound consented runtimeBinding.id; usage-meter classifies Antigravity Claude models under antigravity", async () => {
  // Verify camelCase ACP token parsing & provider classification for Antigravity-hosted Claude models
  assert.deepEqual(
    providerTokenCounts({ inputTokens: 500, outputTokens: 120, cachedReadTokens: 200 }),
    { inputTokens: 500, outputTokens: 120, cachedInputTokens: 200 },
  );
  const meter = new ModelUsageMeter(() => new Date("2026-12-06T12:00:00.000Z"));
  meter.begin("Antigravity · claude-opus-5-5-high", "native")({
    ok: true,
    usage: { inputTokens: 1000, outputTokens: 250, cachedInputTokens: 400 },
  });
  const snap = meter.snapshot();
  assert.equal(snap.history?.[0]?.providers?.["antigravity"]?.calls, 1);
  assert.equal(snap.history?.[0]?.providers?.["claude-code"], undefined);

  // Verify AgentMessageMetaSchema parity with @better-me/agent-contracts (effort: "max", fractional durationMs)
  const parsedMeta = AgentMessageMetaSchema.parse({
    provider: "antigravity",
    model: "gemini-4-neon-high",
    source: "agent-host",
    status: "ready",
    taskId: `ct_${"a".repeat(32)}`,
    effort: "max",
    durationMs: 124.5,
  });
  assert.equal(parsedMeta.effort, "max");
  assert.equal(parsedMeta.durationMs, 124.5);

  // Verify SSE `completed.summary` matches the exactly confirmed `executionSummary`.
  const clampedDir = await mkdtemp(path.join(os.tmpdir(), "betterme-acp-clamp-summary-"));
  const { spawnProcess: clampSpawner } = createMockAcpSpawner({ emitOversizedCommandsFrame: false });
  const clampService = new AntigravityAcpService({
    ownerId: "clamp-owner",
    directory: clampedDir,
    binaryPath: "/usr/local/bin/agy",
    spawnProcess: clampSpawner,
  });
  const streamHub = new TaskExecutionStreamHub();
  try {
    const dispatchRes = await clampService.runTaskPrompt({
      taskId: `ct_${"b".repeat(32)}`,
      prompt: "Check exact SSE summary",
      model: "gemini-4-carbon",
      effort: "high",
      permissionMode: "plan",
      executionStreams: streamHub,
    });
    const replayedClamp = streamHub.replay(`ct_${"b".repeat(32)}`, 0).events;
    const appliedEffort = replayedClamp.find((event) => event.type === "effort_applied");
    assert.equal(appliedEffort?.effort, "high");
    const completedEv = replayedClamp.find((e) => e.type === "completed");
    assert.ok(completedEv && completedEv.type === "completed");
    assert.ok(appliedEffort && appliedEffort.seq < completedEv.seq);
    assert.equal(completedEv.summary.providerLabel, "Antigravity · gemini-4-carbon-high");
    assert.equal(completedEv.summary.model, "gemini-4-carbon-high");
    assert.equal(completedEv.summary.effort, "high");
    assert.deepEqual(completedEv.summary, dispatchRes.executionSummary);
  } finally {
    streamHub.close();
    await clampService.close();
    await rm(clampedDir, { recursive: true, force: true });
  }

  // Verify private source egress enforcement for Antigravity ACP
  const runtime = {
    kind: "antigravity" as const,
    model: "gemini-4-neon",
    effort: "high" as const,
    permissionMode: "plan" as const,
  };
  const runtimeBinding = careerRuntimeBinding(runtime);
  const privateGrant: UnderstandingGrant = {
    id: "grant_priv_repo",
    kind: "remote_git",
    label: "Private Internal Repo",
    grantedAt: "2026-12-06T12:00:00.000Z",
    visibility: "private",
    contentEgressPolicy: { mode: "local_only" },
    remote: {
      provider: "github",
      url: "https://github.com/org/private-repo",
      visibility: "private",
    },
  } as unknown as UnderstandingGrant;

  await assert.rejects(
    assertRuntimeAllowedForGrants({
      grants: [privateGrant],
      runtime,
      runtimeBinding,
    }),
    (err: unknown) =>
      typeof err === "object" &&
      err !== null &&
      (err as { code?: string; status?: number }).code === "private_source_egress_denied" &&
      (err as { status?: number }).status === 403,
  );

  // Explicit task-bound consent for `antigravity:gemini-4-neon-high` permits only that task & runtime
  const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  const consent = createTaskCloudEgressConsent({
    taskId: "ct_consented_task",
    grantId: privateGrant.id,
    allowedRuntimeIds: [runtimeBinding.id],
    now: nowMs,
  });
  const consentedGrant: UnderstandingGrant = {
    ...privateGrant,
    contentEgressPolicy: {
      mode: "allow_specific_cloud",
      allowedRuntimeIds: [runtimeBinding.id],
      authorizedAt: consent.authorizedAt,
    },
  };
  const boundForSameTask = bindGrantsForTaskEgress(
    "ct_consented_task",
    [consentedGrant],
    { [privateGrant.id]: consent },
    { now: nowMs + 5_000 },
  );
  const allowed = await assertRuntimeAllowedForGrants({
    grants: boundForSameTask,
    runtime,
    runtimeBinding,
    taskId: "ct_consented_task",
    taskConsents: { [privateGrant.id]: consent },
    now: nowMs + 5_000,
  });
  assert.equal(allowed.verifiedLocal, false);
  assert.equal(allowed.policy.mode, "allow_specific_cloud");
});

test("AntigravityAcpService.state() serves stale cached catalog via SWR without blocking on expired TTL", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-antigravity-swr-"));
  let clockMs = Date.parse("2026-12-06T12:00:00.000Z");
  let probeDelayMs = 0;
  let sessionCount = 0;

  const { spawnProcess } = createMockAcpSpawner({
    emitOversizedCommandsFrame: false,
  });
  const delayedSpawner: typeof spawnProcess = (cmd, args, opts) => {
    const child = spawnProcess(cmd, args, opts);
    const origWrite = child.stdin.write.bind(child.stdin);
    child.stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = String(chunk);
      if (text.includes('"session/new"')) {
        sessionCount += 1;
        if (probeDelayMs > 0) {
          setTimeout(() => {
            (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
          }, probeDelayMs);
          return true;
        }
      }
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof child.stdin.write;
    return child;
  };

  const service = new AntigravityAcpService({
    ownerId: "swr-owner",
    directory,
    binaryPath: "/usr/local/bin/agy",
    spawnProcess: delayedSpawner,
    now: () => new Date(clockMs),
  });

  try {
    const initial = await service.state();
    assert.equal(initial.available, true);
    assert.equal(sessionCount, 1);

    // Advance past CATALOG_CACHE_TTL_MS (60s) and inject a slow 250ms probe:
    // state() must return immediately (< 40ms) from cachedState while kicking off background refresh.
    clockMs += 90_000;
    probeDelayMs = 250;
    const t0 = performance.now();
    const staleServed = await service.state();
    const elapsedMs = performance.now() - t0;
    assert.equal(staleServed.available, true);
    assert.ok(elapsedMs < 80, `expected non-blocking SWR state() (<80ms), got ${elapsedMs.toFixed(1)}ms`);

    await new Promise((resolve) => setTimeout(resolve, 320));
    assert.equal(sessionCount, 2, "background SWR probe refreshed catalog asynchronously");
  } finally {
    await service.close();
  }
});

test("T3-style ACP authenticate login returns pending immediately, auto-probes to completed on status poll, and supports cancel", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-antigravity-oauth-"));
  const { spawnProcess, record } = createMockAcpSpawner({
    emitOversizedCommandsFrame: false,
    authenticateDelayMs: 800,
    requireAuthenticateFirst: true,
  });

  const antigravityService = new AntigravityAcpService({
    ownerId: "synthetic-owner-oauth",
    directory: path.join(directory, "acp-state"),
    binaryPath: "/usr/local/bin/agy",
    spawnProcess,
  });

  const server = createAgentServer({
    host: "127.0.0.1",
    port: 0,
    authToken: "synthetic-oauth-token",
    allowedOrigins: [],
    runtimeDefinitions: [],
    identityDirectory: path.join(directory, "accounts"),
    runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"),
    checkpointer: new MemorySaver() as never,
    antigravityService,
  });

  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    const alice = await registerTestIdentity(base, "synthetic-oauth-token", "alice-oauth");
    const headers = {
      ...alice.headers,
      Authorization: "Bearer synthetic-oauth-token",
      "Content-Type": "application/json",
    };

    const startRes = await fetch(`${base}/api/v1/agent/antigravity/login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ method: "oauth-personal" }),
    });
    assert.equal(startRes.status, 200);
    const startBody = (await startRes.json()) as { status: string; authenticated: boolean };
    assert.equal(startBody.status, "pending");
    assert.equal(startBody.authenticated, false);

    let finalStatus: { status: string; authenticated: boolean; tier?: { id: string } } | undefined;
    for (let i = 0; i < 30; i++) {
      await delay(80);
      const statusRes = await fetch(`${base}/api/v1/agent/antigravity/login/status`, { headers });
      assert.equal(statusRes.status, 200);
      finalStatus = (await statusRes.json()) as typeof finalStatus;
      if (finalStatus?.status !== "pending") break;
    }
    assert.equal(finalStatus?.status, "completed");
    assert.equal(finalStatus?.authenticated, true);
    assert.equal(finalStatus?.tier?.id, "g1-ultra-tier");
    assert.ok(record.rpcMethods.some((m) => m.method === "authenticate"));

    // Cancelling a new pending login flow on a secondary slot transitions cleanly to `cancelled`.
    const slow = createMockAcpSpawner({
      emitOversizedCommandsFrame: false,
      authenticateDelayMs: 5000,
      requireAuthenticateFirst: true,
    });
    const cancelService = new AntigravityAcpService({
      ownerId: "synthetic-owner-cancel",
      directory: path.join(directory, "cancel-acp"),
      binaryPath: "/usr/local/bin/agy",
      spawnProcess: slow.spawnProcess,
    });
    try {
      const pending = await cancelService.login("oauth-personal");
      assert.equal(pending.status, "pending");
      const cancelled = await cancelService.cancelLogin();
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.authenticated, false);
    } finally {
      await cancelService.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await antigravityService.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("AntigravityAcpService.login omits --process-per-session & --sandbox while workers retain them; ignores ambient IDE/Gemini creds and resets auth on -32000", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "betterme-agy-auth-regression-"));
  const fakeHome = path.join(root, "home");
  const storageDir = path.join(root, "storage");
  await mkdir(path.join(fakeHome, ".gemini"), { recursive: true, mode: 0o700 });
  await mkdir(storageDir, { recursive: true, mode: 0o700 });

  // Ambient Desktop IDE / Gemini CLI files must NOT falsely mark ACP `default` authenticated
  await writeFile(path.join(fakeHome, ".gemini", "oauth_creds.json"), '{"synthetic":"gemini-cli"}', { mode: 0o600 });
  await writeFile(path.join(fakeHome, ".gemini", "google_accounts.json"), '{"active":"user@example.invalid"}', { mode: 0o600 });
  await writeFile(path.join(fakeHome, ".gemini", "jetski-standalone-oauth-token"), '{"synthetic":"desktop"}', { mode: 0o600 });

  // Seed a stale persisted `authenticated: true` manifest to verify `runTaskPrompt` resets it on auth failure
  await writeFile(
    path.join(storageDir, "antigravity-profiles.json"),
    JSON.stringify({
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          label: "默认主账号",
          isDefault: true,
          authenticated: true,
          status: "ready",
          createdAt: "2026-12-08T00:00:00.000Z",
        },
      ],
    }),
    { mode: 0o600 },
  );

  const { spawnProcess, record } = createMockAcpSpawner({
    emitOversizedCommandsFrame: false,
    authenticateDelayMs: 700,
    requireAuthenticateFirst: true,
    failAuthenticateWhenProcessPerSession: true,
  });

  const service = new AntigravityAcpService({
    ownerId: "owner-regression",
    directory: path.join(root, "acp"),
    storageDirectory: storageDir,
    homeDirectory: fakeHome,
    binaryPath: "/usr/local/bin/agy",
    spawnProcess,
  });

  try {
    // 1. Failing `runTaskPrompt` with Authentication required (-32000) resets stale `authenticated: true` -> `false` (`needs_login`)
    await assert.rejects(
      service.runTaskPrompt({
        prompt: "Hello",
        model: "gemini-4-neon",
        effort: "high",
      }),
      (err: unknown) => err instanceof AntigravityAcpError && err.code === "antigravity_auth_required",
    );
    const afterAuthErr = await service.state();
    assert.equal(afterAuthErr.authenticated, false);
    assert.equal(afterAuthErr.profiles?.[0]?.authenticated, false);
    assert.equal(afterAuthErr.profiles?.[0]?.status, "needs_login");

    // 2. Worker client used `--process-per-session` and `--sandbox`
    assert.ok(record.spawnArgs[0]?.includes("--process-per-session"));
    assert.ok(record.spawnArgs[0]?.includes("--sandbox"));

    // 3. `login("oauth-personal")` spawns loginClient WITHOUT `--process-per-session` and `--sandbox`
    const loginStart = await service.login("oauth-personal");
    assert.equal(loginStart.status, "pending");
    const loginSpawnArgs = record.spawnArgs.find((argv) => argv.includes("acp") && !argv.includes("--process-per-session"));
    assert.ok(loginSpawnArgs, "Expected loginClient spawn without --process-per-session");
    assert.equal(loginSpawnArgs.includes("--sandbox"), false, "loginClient must omit --sandbox");

    let settled = loginStart;
    for (let i = 0; i < 30 && settled.status === "pending"; i++) {
      await delay(30);
      settled = await service.getLoginStatus("default");
    }
    assert.equal(settled.status, "completed");
    assert.equal(settled.authenticated, true);

    // 4. Subsequent `runTaskPrompt` uses a worker with `--process-per-session` & `--sandbox` and succeeds
    const res = await service.runTaskPrompt({
      prompt: "请回复一句话",
      model: "gemini-4-neon",
      effort: "high",
    });
    assert.ok(res.text.includes("Antigravity ACP"));
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("extractCatalogFromSessionResult derives official orchestrator plannerLabel dynamically without hardcoded IDs", () => {
  const catalog = extractCatalogFromSessionResult({
    sessionId: "sess_dynamic_1",
    configOptions: [
      {
        id: "model",
        currentValue: "gemini-pro-orchestrator-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
          { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
        ],
      },
      {
        id: "thought_level",
        currentValue: "high",
        options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
      },
    ],
    models: {
      availableModels: [
        { modelId: "gemini-4-neon-low" },
        { modelId: "gemini-4-neon-medium" },
        { modelId: "gemini-4-neon-high" },
        { modelId: "gemini-4-neon-xhigh" },
        { modelId: "gemini-pro-orchestrator-neon" },
        { modelId: "gemini-pro-orchestrator" },
      ],
    },
  });

  const orchNeon = catalog.models.find((m) => m.id === "gemini-pro-orchestrator-neon");
  const orchCarbon = catalog.models.find((m) => m.id === "gemini-pro-orchestrator");
  assert.equal(orchNeon?.isOrchestrator, true);
  assert.equal(orchNeon?.plannerLabel, "Neon");
  assert.equal(orchCarbon?.isOrchestrator, true);
  assert.equal(orchCarbon?.plannerLabel, "Carbon");
});

test("AntigravityAcpClientProcess with enableWarmSession reuses single-use standby session on turn 2 and cleans up on close", { timeout: 10_000 }, async () => {
  const { spawnProcess, record } = createMockAcpSpawner();
  const root = await mkdtemp(path.join(os.tmpdir(), "betterme-acp-warm-"));
  const sessionDirectories: string[] = [];
  const closedSessionIds: string[] = [];
  const promptSessions: Array<{ id: string; opened: number }> = [];
  const wrappedSpawn: AntigravitySpawnFn = (cmd, args, opts) => {
    const child = spawnProcess(cmd, args, opts);
    const origWrite = child.stdin.write.bind(child.stdin);
    child.stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
      const rpc = JSON.parse(String(chunk)) as { method?: string; params?: { cwd?: string; sessionId?: string } };
      const { method, params } = rpc;
      if (method === "session/new" && params?.cwd) sessionDirectories.push(params.cwd);
      if (method === "session/close" && params?.sessionId) closedSessionIds.push(params.sessionId);
      if (method === "session/prompt" && params?.sessionId) {
        promptSessions.push({ id: params.sessionId, opened: sessionDirectories.length });
      }
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof child.stdin.write;
    return child;
  };

  const client = new AntigravityAcpClientProcess({
    command: "agy",
    appDataDir: "betterme-test-warm",
    homeDirectory: root,
    spawnProcess: wrappedSpawn,
    enableWarmSession: true,
  });
  const settings = {
    systemAppend: "system-v1",
    model: "gemini-4-hydrogen",
    effort: "low",
    permissionMode: "plan",
  } as const;
  const waitForBackgroundSession = async (expected: number) => {
    const deadline = performance.now() + 2_000;
    while (sessionDirectories.length < expected && performance.now() < deadline) await delay(10);
    assert.equal(sessionDirectories.length, expected, "the prior turn schedules exactly one standby");
    // Join the already-started background job, including its configuration.
    await client.warmStandbySession(settings);
    assert.equal(sessionDirectories.length, expected, "waiting must not create an extra standby");
  };

  try {
    const first = await client.runPrompt({ ...settings, prompt: "First turn" });
    assert.equal(first.resolvedModelSlug, "gemini-4-hydrogen-low");
    assert.ok(record.spawnArgs[0]?.includes("--process-per-session"));
    assert.ok(record.spawnArgs[0]?.includes("--sandbox"));
    await waitForBackgroundSession(2);

    const second = await client.runPrompt({ ...settings, prompt: "Second turn" });
    assert.equal(second.resolvedModelSlug, "gemini-4-hydrogen-low");
    assert.deepEqual(promptSessions, [{ id: "sess_mock_1", opened: 1 }, { id: "sess_mock_2", opened: 2 }],
      "turn 2 must use exactly the pre-warmed session without opening a third session to prompt");
    await waitForBackgroundSession(3);

    await client.close();
    assert.deepEqual(closedSessionIds.sort(), ["sess_mock_1", "sess_mock_2"],
      "each completed session closes once");
    for (const directory of sessionDirectories) {
      await assert.rejects(stat(directory), { code: "ENOENT" }, "completed and unused standby directories are removed");
    }
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("ACP live events and cursor replay expose only authorized source-free prose, never raw envelopes or tool bodies",async t=>{
  const safe="An approved synthetic line.";
  const cases=[
    {label:"no authorization",wire:JSON.stringify({kind:"reply",content:"WITHHELD_CONTENT"})},
    {label:"image",allow:true,image:true,wire:JSON.stringify({kind:"reply",content:"WITHHELD_CONTENT"})},
    {label:"private Markdown",markdown:true,wire:"WITHHELD_CONTENT\n"},
    {label:"image Markdown",allow:true,image:true,markdown:true,wire:"WITHHELD_CONTENT\n"},
    {label:"JSON",allow:true,wire:JSON.stringify({kind:"reply",content:safe}),expected:safe},
    {label:"Markdown",allow:true,markdown:true,wire:safe+"\n",expected:safe+"\n"},
    {label:"planner",allow:true,wire:JSON.stringify({operation:"WITHHELD_CONTENT",action:"text"})},
    {label:"nested protocol",allow:true,wire:JSON.stringify({kind:"reply",content:'{"kind":"tool","name":"WITHHELD_CONTENT"}'})},
    {label:"private thought",allow:true,wire:JSON.stringify({kind:"reply",content:"<think>WITHHELD_CONTENT</think>Answer"})},
    {label:"unclosed JSON",allow:true,wire:'{"kind":"reply","content":"WITHHELD_CONTENT'},
  ];
  for (const scenario of cases) await t.test(scenario.label,async()=>{
    const directory=await mkdtemp(path.join(os.tmpdir(),"bm-acp-private-"));
    const {spawnProcess}=createMockAcpSpawner({
      replyJsonText:scenario.wire,injectNonReplyChunks:true,emitPermissionRequest:true,
      onPromptWire:async send=>{
        send({sessionUpdate:"tool_call",toolCallId:"TOOL_PRIVATE_ID",name:"TOOL_PRIVATE_NAME",kind:"read",
          status:"in_progress",title:"TOOL_PRIVATE_TITLE",rawInput:{key:"TOOL_PRIVATE_INPUT"},
          locations:[{path:"TOOL_PRIVATE_PATH"}]});
        send({sessionUpdate:"tool_call_update",toolCallId:"TOOL_PRIVATE_ID",status:"completed",rawOutput:"TOOL_PRIVATE_OUTPUT"});
        send({sessionUpdate:"plan",entries:[{content:"TOOL_PRIVATE_PLAN",status:"in_progress"}]});
      },
    });
    const hub=new TaskExecutionStreamHub();
    const service=new AntigravityAcpService({ownerId:"synthetic-private",directory,binaryPath:"/fake/agy",spawnProcess});
    const id="ct_"+"f".repeat(32);
    hub.prepareTurn(id,1);
    const live:AgentExecutionEvent[]=[];
    const unsubscribe=hub.subscribe(id,e=>live.push(e));
    try{
      const output=await service.runTaskPrompt({
        taskId:id,prompt:"Synthetic example.",model:"gemini-4-carbon",executionStreams:hub,
        allowProvisionalReply:scenario.allow,markdownReplyWire:scenario.markdown,
        images:scenario.image?[{messageId:"synthetic",name:"fixture.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AA=="}]:undefined,
      });
      assert.equal(output.text,scenario.wire,"the terminal wire remains private and unchanged");
      assert.ok(live.some(e=>e.type==="model_finished"&&e.fragmentTiming?.firstObservedReplyWireMs!==undefined));
      if(!scenario.expected)assert.ok(!live.some(e=>e.type==="model_finished"&&e.fragmentTiming?.firstObservedTextMs!==undefined));
      const inspected={live,replay:hub.replay(id).events,cursor:hub.replay(id,1).events,public:hub.publicReply(id),summary:output.executionSummary};
      assert.doesNotMatch(JSON.stringify(inspected),/WITHHELD_CONTENT|PRIVATE_AUDIENCE|NOT_PROSE|RESOURCE|TOOL_RESULT|WRONG_SESSION|TOOL_PRIVATE|resume\/context|读取岗位对照上下文|提取岗位关键信号/);
      for(const events of [live,inspected.replay,inspected.cursor]){
        const deltas=events.filter(e=>e.type==="text_delta");
        assert.deepEqual(deltas.map(e=>e.text),scenario.expected?[scenario.expected]:[]);
        assert.ok(deltas.every(e=>e.provisionalProse===true));
        if(!scenario.expected)assert.ok(!events.some(e=>e.type==="reply_block_progress"));
      }
      assert.ok(live.some(e=>e.type==="tool_call"&&e.toolCall.name==="request_permission"&&e.toolCall.status==="denied"));
      assert.ok(live.some(e=>e.type==="tool_call_update"&&e.kind==="read"&&e.status==="completed"));
    }finally{
      unsubscribe();await service.close();hub.close();await rm(directory,{recursive:true,force:true});
    }
  });
});

test("approved ACP text chunks project a local ReplyDocument before final RPC; private audience, resources, thoughts and tools never become reply wire",async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-progress-"));
  const wire=JSON.stringify({kind:"reply",content:"Synthetic result.",blocks:[{kind:"calculator",inputs:[{id:"x",label:"Tiny sample",min:0,max:5,defaultValue:2}],outputs:[{label:"Double",formula:"x*2"}]}]});
  let complete!:()=>void, received!:()=>void;
  const barrier=new Promise<void>(resolve=>{complete=resolve;});const chunksSent=new Promise<void>(resolve=>{received=resolve;});
  const {spawnProcess}=createMockAcpSpawner({replyJsonText:wire,injectNonReplyChunks:true,beforePromptResult:async()=>{received();await barrier;}});
  const hub=new TaskExecutionStreamHub();
  const service=new AntigravityAcpService({ownerId:"synthetic-progress",directory:dir,binaryPath:"/fake/agy",spawnProcess});
  const base={prompt:"Display a synthetic calculator.",model:"gemini-4-carbon",executionStreams:hub};
  const id="ct_"+"c".repeat(32);
  const pending=service.runTaskPrompt({...base,taskId:id,allowProvisionalReply:true});
  try{
    await Promise.race([chunksSent,new Promise<never>((_,reject)=>{const t=setTimeout(()=>reject(Error("ACP fixture timed out")),4000);t.unref();})]);
    const live=hub.replay(id).events;const blocks=live.filter(e=>e.type==="reply_block_progress");
    assert.deepEqual(blocks.map(e=>e.status),["declared","ready"]);
    assert.equal(new Set(blocks.map(e=>e.attemptId)).size,1);assert.ok(blocks[1]!.seq>blocks[0]!.seq);
    assert.equal(live.some(e=>e.type==="completed"),false);
    assert.doesNotMatch(JSON.stringify(live),/PRIVATE_AUDIENCE|NOT_PROSE|RESOURCE|TOOL_RESULT|WRONG_SESSION/);
    complete();assert.equal((await pending).text,wire,"terminal canonical output must remain byte-for-byte");
    assert.equal(hub.replay(id).events.filter(e=>e.type==="reply_block_progress").length,2);
    const restricted="ct_"+"d".repeat(32);
    const denied=await service.runTaskPrompt({...base,taskId:restricted,model:"claude-opus-5-5",effort:"high"});
    assert.equal(denied.resolvedModelSlug,"claude-opus-5-5-high");
    assert.equal(denied.text,wire);assert.equal(hub.replay(restricted).events.some(e=>e.type==="reply_block_progress"),false);
  }finally{complete();await pending.catch(()=>{});await service.close();hub.close();await rm(dir,{recursive:true,force:true});}
});

test("unified native Antigravity slot forwards only real permitted ACP reply chunks before terminal receipt",async()=>{
  const {NativeAccountTools}=await import("../src/native-tools/service.js");
  const {RuntimeRegistry}=await import("../src/runtime/registry.js");
  const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-unified-acp-progress-"));
  const home=path.join(dir,"home");const auth=path.join(home,".gemini","fixture-agy");
  await mkdir(auth,{recursive:true});await writeFile(path.join(auth,"oauth_creds.json"),"{}");
  const wire=JSON.stringify({kind:"reply",content:"synthetic",blocks:[{kind:"calculator",inputs:[{id:"x",label:"X",min:0,max:5,defaultValue:2}],outputs:[{label:"Y",formula:"x*2"}]}]});
  let release!:()=>void, sent!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});const sentChunks=new Promise<void>(resolve=>{sent=resolve;});
  const {spawnProcess}=createMockAcpSpawner({replyJsonText:wire,injectNonReplyChunks:true,beforePromptResult:async()=>{sent();await barrier;}});
  const acp=new AntigravityAcpService({ownerId:"fixture-owner",directory:dir,binaryPath:"/fake/agy",spawnProcess,homeDirectory:home,appDataDir:"fixture-agy"});
  const native=new NativeAccountTools({directory:path.join(dir,"native"),registry:new RuntimeRegistry(),antigravity:acp});
  let pending:Promise<string>|undefined;
  try{
    const reasoner=await native.reasoner("antigravity",{session:"fixture-session",valid:async()=>true},{model:"gemini-4-hydrogen",effort:"low"});
    const observed:string[]=[];
    pending=reasoner("synthetic calculator",new AbortController().signal,undefined,undefined,undefined,delta=>observed.push(delta));
    await Promise.race([sentChunks,delay(2500).then(()=>{throw Error("fixture timeout")})]);
    for(let i=0;i<30&&observed.join("")!==wire;i++)await delay(20);
    assert.equal(observed.join(""),wire,"must observe authentic text before terminal");
    release();assert.equal(await pending,wire);assert.equal(observed.join(""),wire,"no terminal duplication");
    let valid=true;const revoked=await native.reasoner("antigravity",{session:"revoke-fixture",valid:async()=>valid},{model:"gemini-4-hydrogen",effort:"low"});
    const revokedOutput:string[]=[];
    const rejected=revoked("synthetic calculator",new AbortController().signal,undefined,undefined,undefined,delta=>{revokedOutput.push(delta);valid=false;});
    await assert.rejects(rejected,/authorization|identity|session|lease/i);
    assert.ok(revokedOutput.length>0,"fixture actually received a permitted chunk before revocation");
  }finally{release();await pending?.catch(()=>undefined);await native.close();await acp.close();await rm(dir,{recursive:true,force:true});}
});

test("ACP delivers only a closed author program to the trusted candidate observer, not public source",async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-program-"));
  const program={kind:"program",runtime:"quickjs-ui-v1",source:"()=>({state:{},view:{root:'a',nodes:[{id:'a',kind:'text',text:'fixture',variant:'body'}]},draw:[]})",initialStateJson:"{}"};
  const wire=JSON.stringify({kind:"reply",content:"Synthetic program.",blocks:[program]});
  const barrier=Promise.withResolvers<void>(),sent=Promise.withResolvers<void>();
  const {spawnProcess}=createMockAcpSpawner({replyJsonText:wire,injectNonReplyChunks:true,beforePromptResult:async()=>{sent.resolve();await barrier.promise;}});
  const hub=new TaskExecutionStreamHub();
  const service=new AntigravityAcpService({ownerId:"synthetic-program-acp",directory:dir,binaryPath:"/fake/agy",spawnProcess});
  const candidates:unknown[]=[];
  const base={prompt:"Synthetic program.",model:"gemini-4-carbon",executionStreams:hub,onClosedProgram:(index:number,draft:unknown)=>candidates.push({index,draft})};
  const id="ct_"+"a".repeat(32);
  const pending=service.runTaskPrompt({...base,taskId:id,allowProvisionalReply:true});
  try{
    await sent.promise;
    assert.deepEqual(candidates,[{index:0,draft:program}]);
    const blocks=hub.replay(id).events.filter(e=>e.type==="reply_block_progress");
    assert.equal(blocks.at(-1)?.status,"awaiting_commit");
    assert.doesNotMatch(JSON.stringify(hub.replay(id).events),/initialStateJson|quickjs-ui-v1|PRIVATE_AUDIENCE|TOOL_RESULT/);
    barrier.resolve();assert.equal((await pending).text,wire);
    await service.runTaskPrompt({...base,taskId:"ct_"+"b".repeat(32)});
    assert.equal(candidates.length,1);
  }finally{barrier.resolve();await pending.catch(()=>{});await service.close();hub.close();await rm(dir,{recursive:true,force:true});}
});

test("ACP prompt timeout sends one best-effort cancellation before cleanup and never asserts remote termination", async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-timeout-"));
  const barrier=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const {spawnProcess,record}=createMockAcpSpawner({beforePromptResult:async()=>{started.resolve();await barrier.promise;}});
  const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-timeout",homeDirectory:root,spawnProcess});
  const controller=new AbortController();
  const pending=client.runPrompt({prompt:"Synthetic timeout",model:"gemini-4-neon",effort:"high",permissionMode:"plan",timeoutMs:45,signal:controller.signal});
  try{
    await started.promise;
    await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="antigravity_acp_timeout"&&error.status===504&&!error.retryable&&/远端.*未确认/.test(error.message));
    // A subsequent user abort cannot issue a second cancel.
    controller.abort();
    const calls=record.rpcMethods;
    const prompts=calls.filter(call=>call.method==="session/prompt");
    const cancels=calls.filter(call=>call.method==="session/cancel");
    const closes=calls.filter(call=>call.method==="session/close");
    assert.equal(prompts.length,1);assert.equal(cancels.length,1);assert.equal(closes.length,1);
    assert.deepEqual(cancels[0]!.params,{sessionId:prompts[0]!.params.sessionId});
    assert.ok(calls.indexOf(cancels[0]!)<calls.indexOf(closes[0]!));
  }finally{barrier.resolve();await pending.catch(()=>{});await delay(0);await client.close();await rm(root,{recursive:true,force:true});}
});

test("ACP user abort racing a prompt timeout issues at most one cancel and does not retry",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-abort-"));
  const barrier=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const {spawnProcess,record}=createMockAcpSpawner({beforePromptResult:async()=>{started.resolve();await barrier.promise;}});
  const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-abort",homeDirectory:root,spawnProcess});
  const controller=new AbortController();
  const pending=client.runPrompt({prompt:"Synthetic abort",model:"gemini-4-neon",effort:"high",permissionMode:"plan",timeoutMs:100,signal:controller.signal});
  try{
    await started.promise;controller.abort();
    await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="cancelled"&&!error.retryable&&/远端.*未确认/.test(error.message));
    await delay(120);
    assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1);
    assert.equal(record.rpcMethods.filter(call=>call.method==="session/prompt").length,1);
  }finally{barrier.resolve();await pending.catch(()=>{});await delay(0);await client.close();await rm(root,{recursive:true,force:true});}
});

test("ACP timeout with a failed local cancellation write still describes remote state as unknown",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-cancel-write-"));
  const barrier=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const {spawnProcess,record}=createMockAcpSpawner({beforePromptResult:async()=>{started.resolve();await barrier.promise;}});
  let attempts=0;
  const wrapped:AntigravitySpawnFn=(cmd,args,opts)=>{
    const child=spawnProcess(cmd,args,opts),write=child.stdin.write.bind(child.stdin);
    child.stdin.write=((chunk:unknown,...rest:unknown[])=>{
      if(JSON.parse(String(chunk)).method==="session/cancel"){attempts++;throw Error("synthetic broken write");}
      return (write as (...a:unknown[])=>boolean)(chunk,...rest);
    }) as typeof child.stdin.write;
    return child;
  };
  const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-cancel-write",homeDirectory:root,spawnProcess:wrapped});
  const pending=client.runPrompt({prompt:"Synthetic cancellation write failure",model:"gemini-4-neon",effort:"high",permissionMode:"plan",timeoutMs:45});
  try{
    await started.promise;
    await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="antigravity_acp_timeout"&&!error.retryable&&/取消通知未能发出，远端终止未确认/.test(error.message));
    assert.equal(attempts,1);assert.equal(record.rpcMethods.filter(call=>call.method==="session/close").length,1);
  }finally{barrier.resolve();await pending.catch(()=>{});await delay(0);await client.close();await rm(root,{recursive:true,force:true});}
});


test("ACP dual deadline allows genuine progress beyond idle, never beyond hard",async(t)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-dual-"));
 const ready=Promise.withResolvers<(update:Record<string,unknown>,sessionOverride?:string)=>void>();
 const barrier=Promise.withResolvers<void>();
 const {spawnProcess,record}=createMockAcpSpawner({onPromptWire:async send=>{ready.resolve(send);await barrier.promise;}});
 const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-dual",homeDirectory:root,spawnProcess});
 // Mock timers only after setup is complete; request deadline timers belong
 // to the active prompt, so enable before starting the prompt itself.
 await client.ensureInitialized();
 t.mock.timers.enable({apis:["setTimeout"]});
 const pending=client.runPrompt({prompt:"Synthetic dual",model:"gemini-4-neon",effort:"high",timeoutMs:100,idleTimeoutMs:40});
 pending.catch(()=>{});
 try{
  const send=await ready.promise;
  const thought=(text:string)=>({sessionUpdate:"agent_thought_chunk",content:{type:"text",text}});
  t.mock.timers.tick(30);send(thought("new synthetic fragment A"));
  t.mock.timers.tick(30);send(thought("new synthetic fragment B"));
  t.mock.timers.tick(30);send(thought("new synthetic fragment C"));
  assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,0);
  t.mock.timers.tick(10);
  await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="antigravity_acp_timeout"&&error.timeoutReason==="hard"&&!error.retryable);
  assert.equal(record.rpcMethods.filter(call=>call.method==="session/prompt").length,1);
  assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1);
 }finally{barrier.resolve();await pending.catch(()=>{});t.mock.timers.reset();await client.close();await rm(root,{recursive:true,force:true});}
});
test("ACP idle ignores malformed, repeated, whitespace, heartbeat and wrong-session updates; abort cannot double cancel",async(t)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-idle-"));
 const ready=Promise.withResolvers<(update:Record<string,unknown>,sessionOverride?:string)=>void>(),barrier=Promise.withResolvers<void>();
 const {spawnProcess,record}=createMockAcpSpawner({onPromptWire:async send=>{ready.resolve(send);await barrier.promise;}});
 const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-idle",homeDirectory:root,spawnProcess});
 const controller=new AbortController();
 await client.ensureInitialized();t.mock.timers.enable({apis:["setTimeout"]});
 const pending=client.runPrompt({prompt:"Synthetic idle",model:"gemini-4-neon",effort:"high",timeoutMs:100,idleTimeoutMs:40,signal:controller.signal});pending.catch(()=>{});
 try{
  const send=await ready.promise;const chunk={sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"valid fragment"}};
  send(chunk);t.mock.timers.tick(25);send(chunk);
  send({sessionUpdate:"usage_update",used:9000,size:10000});
  send({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"   "}});
  send({sessionUpdate:"agent_thought_chunk",content:{type:"resource",text:"malformed"}});
  send({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"PRIVATE",annotations:{audience:["assistant"]}}});
  send({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"wrong"}},"wrong-session");
  t.mock.timers.tick(15);
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1,"idle must settle before hard deadline");
  await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="antigravity_acp_timeout"&&error.timeoutReason==="idle"&&!error.retryable);
  controller.abort();assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1);
 }finally{barrier.resolve();await pending.catch(()=>{});t.mock.timers.reset();await client.close();await rm(root,{recursive:true,force:true});}
});


test("ACP timeout policy expands only confirmed High/Xhigh with valid task lease and clamps internal limits",()=>{
 assert.deepEqual(antigravityPromptDeadline({},"high",false),{hardMs:180000,idleMs:60000,firstProgressMs:60000});
 assert.deepEqual(antigravityPromptDeadline({},undefined,true),{hardMs:180000,idleMs:60000,firstProgressMs:60000});
 assert.deepEqual(antigravityPromptDeadline({},"medium",true),{hardMs:180000,idleMs:60000,firstProgressMs:60000});
 assert.deepEqual(antigravityPromptDeadline({},"high",true),{hardMs:300000,idleMs:90000,firstProgressMs:90000});
 assert.deepEqual(antigravityPromptDeadline({},"xhigh",true),{hardMs:300000,idleMs:90000,firstProgressMs:90000});
 assert.deepEqual(antigravityPromptDeadline({timeoutMs:999999,idleTimeoutMs:999999,firstProgressTimeoutMs:999999},"high",true),{hardMs:300000,idleMs:90000,firstProgressMs:90000});
 assert.deepEqual(antigravityPromptDeadline({timeoutMs:60,idleTimeoutMs:20,firstProgressTimeoutMs:10},"high",true),{hardMs:60,idleMs:20,firstProgressMs:10});
 assert.deepEqual(antigravityPromptDeadline({timeoutMs:NaN,idleTimeoutMs:-1},"high",false),{hardMs:180000,idleMs:60000,firstProgressMs:60000});
});

test("ACP task root abort still wins during continued progress and both deadline timers clear",async(t)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-root-budget-"));
 const ready=Promise.withResolvers<(update:Record<string,unknown>,sessionOverride?:string)=>void>(),barrier=Promise.withResolvers<void>();
 const {spawnProcess,record}=createMockAcpSpawner({onPromptWire:async send=>{ready.resolve(send);await barrier.promise;}});
 const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-root-budget",homeDirectory:root,spawnProcess});
 const controller=new AbortController();let leaseReads=0;
 await client.ensureInitialized();t.mock.timers.enable({apis:["setTimeout"]});
 const pending=client.runPrompt({prompt:"Synthetic task budget",model:"gemini-4-neon",effort:"high",signal:controller.signal,
  taskProgressLease:async()=>{leaseReads++;return true;},timeoutMs:100,idleTimeoutMs:40});pending.catch(()=>{});
 try{
   const send=await ready.promise;assert.equal(leaseReads,1);
   t.mock.timers.tick(30);send({sessionUpdate:"agent_message_chunk",content:{type:"text",text:" extra legitimate progress"}});
   controller.abort("active_time_budget");
   await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="cancelled"&&!error.retryable&&error.timeoutReason===undefined);
   t.mock.timers.tick(500);
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1);
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/prompt").length,1);
 }finally{barrier.resolve();await pending.catch(()=>{});t.mock.timers.reset();await client.close();await rm(root,{recursive:true,force:true});}
});


test("ACP service task-bound valid lease permits actual confirmed High to complete past old absolute boundary",async(t)=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-task-deadline-"));
 const ready=Promise.withResolvers<(update:Record<string,unknown>,sessionOverride?:string)=>void>(),barrier=Promise.withResolvers<void>();
 const wire=JSON.stringify({kind:"reply",content:"synthetic successful completion"});
 const {spawnProcess,record}=createMockAcpSpawner({replyJsonText:wire,onPromptWire:async send=>{ready.resolve(send);await barrier.promise;}});
 const hub=new TaskExecutionStreamHub();
 const service=new AntigravityAcpService({ownerId:"fixture-owner",directory:dir,binaryPath:"/fake/agy",spawnProcess});
 const controller=new AbortController();let leaseReads=0;
 t.mock.timers.enable({apis:["setTimeout"]});
 const pending=service.runTaskPrompt({taskId:"ct_"+"7".repeat(32),prompt:"synthetic",model:"gemini-4-neon",effort:"high",
  signal:controller.signal,executionStreams:hub,previewLease:{session:"fixture-session",valid:async()=>{leaseReads++;return true;}}},"fixture-session");
 pending.catch(()=>{});
 try{
   const send=await ready.promise;assert.equal(leaseReads,1);
   t.mock.timers.tick(80000);send({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"unique synthetic progress A"}});
   t.mock.timers.tick(70000);send({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"unique synthetic progress B"}});
   t.mock.timers.tick(50000); // 200s total, still inside actual 300s hard cap.
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,0);
   barrier.resolve();
   const result=await pending;assert.equal(result.effort,"high");assert.equal(result.text,wire);
   t.mock.timers.tick(200000);
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,0,"success clears both timers");
 }finally{barrier.resolve();await pending.catch(()=>{});t.mock.timers.reset();await service.close();hub.close();await rm(dir,{recursive:true,force:true});}
});

test("ACP close while dual deadline is active does not leave a later cancellation timer",async(t)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-close-deadline-"));
 const ready=Promise.withResolvers<void>(),barrier=Promise.withResolvers<void>();
 const {spawnProcess,record}=createMockAcpSpawner({onPromptWire:async()=>{ready.resolve();await barrier.promise;}});
 const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-close-deadline",homeDirectory:root,spawnProcess});
 await client.ensureInitialized();t.mock.timers.enable({apis:["setTimeout"]});
 const pending=client.runPrompt({prompt:"synthetic",model:"gemini-4-neon",effort:"high",timeoutMs:100,idleTimeoutMs:40});pending.catch(()=>{});
 try{
   await ready.promise;
   const close=client.close();
   await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="acp_client_closed");
   t.mock.timers.tick(500);await close;
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,0);
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/prompt").length,1);
 }finally{barrier.resolve();await pending.catch(()=>{});t.mock.timers.reset();await client.close();await rm(root,{recursive:true,force:true});}
});


test("ACP stale model, effort or mode confirmation stops before model prompt",async()=>{
 for(const [ignoreConfigId,model,effort] of [
   ["model","gemini-4-carbon","high"],
   ["thought_level","gemini-4-neon","low"],
   ["mode","gemini-4-neon","high"],
 ] as const){
  const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-config-"));
  const {spawnProcess,record}=createMockAcpSpawner({ignoreConfigId});
  const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-config",homeDirectory:root,spawnProcess});
  try{
   await assert.rejects(client.runPrompt({timeoutMs:100,model,effort,permissionMode:"plan",prompt:"Synthetic config"}) as Promise<unknown>,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="antigravity_config_unconfirmed");
   assert.equal(record.rpcMethods.filter(call=>call.method==="session/prompt").length,0);
  }finally{await client.close();await rm(root,{recursive:true,force:true});}
 }
});

test("ACP verified first progress watchdog ignores unrelated updates and cancels once without retry",{timeout:5000},async(t)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-first-progress-"));
 const ready=Promise.withResolvers<(update:Record<string,unknown>,sessionOverride?:string)=>void>(),barrier=Promise.withResolvers<void>();
 const {spawnProcess,record}=createMockAcpSpawner({quietPromptUntilWire:true,onPromptWire:async send=>{ready.resolve(send);await barrier.promise;}});
 const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-test-first-progress",homeDirectory:root,spawnProcess});
 const controller=new AbortController();
 await client.ensureInitialized();t.mock.timers.enable({apis:["setTimeout"]});
 const pending=client.runPrompt({prompt:"Synthetic no progress",model:"gemini-4-neon",effort:"high",signal:controller.signal,
   taskProgressLease:async()=>true,timeoutMs:100,firstProgressTimeoutMs:30,idleTimeoutMs:50});pending.catch(()=>{});
 try{
  const send=await ready.promise;
  t.mock.timers.tick(20);
  send({sessionUpdate:"usage_update",used:9,size:100});
  send({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:" "}});
  send({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"wrong session"}},"wrong-session");
  t.mock.timers.tick(10);
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1,"first-progress watchdog must settle before hard deadline");
  await assert.rejects(pending,(error:unknown)=>error instanceof AntigravityAcpError&&error.code==="antigravity_acp_timeout"&&error.timeoutReason==="first_progress"&&!error.retryable);
  controller.abort();assert.equal(record.rpcMethods.filter(call=>call.method==="session/cancel").length,1);
  assert.equal(record.rpcMethods.filter(call=>call.method==="session/prompt").length,1);
 }finally{controller.abort();barrier.resolve();await pending.catch(()=>{});t.mock.timers.reset();await client.close();await rm(root,{recursive:true,force:true});}
});

test("ACP unspecified effort uses selected model's confirmed current effort rather than a fabricated default",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-current-effort-"));
 const {spawnProcess,record}=createMockAcpSpawner({initialEffort:"low"});
 const client=new AntigravityAcpClientProcess({command:"agy",appDataDir:"betterme-current-effort",homeDirectory:root,spawnProcess});
 try{
  const result=await client.runPrompt({prompt:"Synthetic current effort",model:"gemini-4-neon",permissionMode:"plan"});
  assert.equal(result.effort,"low");
  assert.equal(result.resolvedModelSlug,"gemini-4-neon-low");
  assert(!record.rpcMethods.some(call=>call.method==="session/set_config_option"&&call.params?.configId==="thought_level"));
 }finally{await client.close();await rm(root,{recursive:true,force:true});}
});

test("ACP raw Markdown negotiated preview never publishes generated UI source or non-reply chunks",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-acp-markdown-preview-"));
 const wire="Synthetic exercise.\n\n```bm-ui\nconst [v,setV]=useState(1); return <Text text={v}/>;\n```\n";
 const barrier=Promise.withResolvers<void>(),sent=Promise.withResolvers<void>();
 const {spawnProcess}=createMockAcpSpawner({replyJsonText:wire,injectNonReplyChunks:true,beforePromptResult:async()=>{sent.resolve();await barrier.promise;}});
 const hub=new TaskExecutionStreamHub();const service=new AntigravityAcpService({ownerId:"synthetic-markdown-acp",directory:dir,binaryPath:"/fake/agy",spawnProcess});
 const id="ct_"+"d".repeat(32);hub.prepareTurn(id,1);
 const pending=service.runTaskPrompt({taskId:id,prompt:"Synthetic exercise.",model:"gemini-4-carbon",executionStreams:hub,allowProvisionalReply:true,markdownReplyWire:true});
 try{
  await sent.promise;const events=hub.replay(id).events;assert.ok(events.some(e=>e.type==="text_delta"&&e.provisionalProse===true));assert.ok(events.some(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit"&&e.code===undefined));
  assert.doesNotMatch(JSON.stringify(events.filter(e=>e.type==="text_delta"||e.type==="reply_block_progress")),/useState|<Text|```|PRIVATE_AUDIENCE|NOT_PROSE|RESOURCE|TOOL_RESULT|WRONG_SESSION/);
  barrier.resolve();assert.equal((await pending).text,wire);
  assert.equal(hub.replay(id).events.findLast(e=>e.type==="model_finished")?.ok,true);
 }finally{barrier.resolve();await pending.catch(()=>{});await service.close();hub.close();await rm(dir,{recursive:true,force:true});}
});
