import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { MemorySaver } from "@langchain/langgraph";
import { HostHardwareLeaseManager } from "../src/hardware/lease-manager.js";
import { createAgentServer } from "../src/server.js";
import {
  createCuaDriverService,
  CuaDriverError,
  toGeminiFunctionDeclarations,
} from "../src/cua-driver/service.js";
import { registerTestIdentity } from "./fixtures/identity.js";

const MOCK_MCP_SCRIPT = `
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const tools = [
  {
    name: "list_windows",
    description: "List visible or background windows for an application.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: false,
      properties: {
        app: { type: ["string", "null"], description: "Target app name" }
      }
    }
  },
  {
    name: "get_window_state",
    description: "Read narrow Accessibility tree state for a window.",
    inputSchema: {
      type: "object",
      properties: {
        window_id: { type: "integer" },
        query: { anyOf: [{ type: "string" }, { type: "null" }] },
        mode: { const: "ax" }
      },
      required: ["window_id"]
    }
  },
  {
    name: "check_permissions",
    description: "Check macOS Accessibility and Screen Recording status.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  }
];

rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "mock-cua-driver", version: "0.73.0-test" }
      }
    }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: { tools }
    }) + "\\n");
  } else if (req.method === "tools/call") {
    const name = req.params?.name;
    const args = req.params?.arguments ?? {};
    if (name === "check_permissions") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "permissions_pending: Accessibility pending" }],
          isError: true,
          structuredContent: {
            status: "refused",
            refusal: { code: "permissions_pending", message: "permissions_pending: Accessibility pending" }
          }
        }
      }) + "\\n");
      return;
    }
    if (name === "list_windows") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: JSON.stringify([{ window_id: 42, app: args.app ?? "Safari", title: "Docs" }]) }],
          isError: false
        }
      }) + "\\n");
      return;
    }
    if (name === "get_window_state") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: "Window 42 AXTree: [1] Button 'Save'" }],
          isError: false
        }
      }) + "\\n");
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: "Unknown tool" }
    }) + "\\n");
  }
});
`;

describe("CuaDriverService and HTTP routes", () => {
  let tmpDir: string;
  let mockMcpPath: string;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-cua-test-"));
    mockMcpPath = path.join(tmpDir, "mock-cua-mcp.mjs");
    await fs.writeFile(mockMcpPath, MOCK_MCP_SCRIPT, "utf8");
  });

  after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("reports uninstalled cleanly when no cua-driver binary exists", async () => {
    const svc = createCuaDriverService({
      existsSync: () => false,
    });
    try {
      const status = await svc.getStatus();
      assert.equal(status.installed, false);
      assert.equal(status.binaryPath, null);
      assert.equal(status.version, null);
      assert.equal(status.mcpReady, false);
      assert.deepEqual(status.tools, []);
      assert.equal(status.error, "cua_driver_not_installed");
    } finally {
      await svc.close();
    }
  });

  it("sanitizes MCP JSON Schemas for Gemini functionDeclarations", () => {
    const decls = toGeminiFunctionDeclarations([
      {
        name: "list_windows",
        description: "List windows",
        inputSchema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          additionalProperties: false,
          type: "object",
          properties: {
            app: { type: ["string", "null"], description: "App name" },
            mode: { const: "ax" },
          },
          required: ["app", "nonexistent"],
        },
      },
      {
        name: "check_permissions",
        description: "Check permissions",
        inputSchema: { type: "object", properties: {} },
      },
    ]);

    assert.equal(decls.length, 2);
    const listDecl = decls[0]!;
    assert.equal(listDecl.parameters?.$schema, undefined);
    assert.equal(listDecl.parameters?.additionalProperties, undefined);
    const props = listDecl.parameters?.properties as Record<string, Record<string, unknown>>;
    assert.equal(props.app?.type, "STRING");
    assert.equal(props.app?.nullable, true);
    assert.deepEqual(props.mode?.enum, ["ax"]);
    assert.deepEqual(listDecl.parameters?.required, ["app"]);

    const permDecl = decls[1]!;
    assert.equal(permDecl.parameters, undefined);
  });

  it("enforces consent and executes status, invokeTool, and runGeminiLoop deterministically", async () => {
    let geminiTurns = 0;
    const capturedBodies: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      geminiTurns++;
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capturedBodies.push(parsed);

      if (geminiTurns === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { functionCall: { name: "list_windows", args: { app: "Safari" } } },
                    { functionCall: { name: "get_window_state", args: { window_id: 42, query: "Save" } } },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Found Safari window 42 with Save button in background." }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const svc = createCuaDriverService({
      binaryPath: process.execPath,
      binaryArgs: [mockMcpPath],
      execVersion: async () => "cua-driver 0.73.0-test",
      fetchFn: mockFetch,
      idleTimeoutMs: 60_000,
    });

    try {
      const status = await svc.getStatus();
      assert.equal(status.installed, true);
      assert.equal(status.version, "cua-driver 0.73.0-test");
      assert.equal(status.mcpReady, true);
      assert.deepEqual(
        status.tools.map((t) => t.name),
        ["list_windows", "get_window_state", "check_permissions"],
      );
      assert.match(status.permissionsHint ?? "", /permissions_pending/);

      await assert.rejects(
        () => svc.invokeTool({ tool: "list_windows", args: {}, consent: false }),
        (err: unknown) => err instanceof CuaDriverError && err.code === "consent_required" && err.status === 403,
      );

      await assert.rejects(
        () => svc.invokeTool({ tool: "nonexistent_tool", args: {}, consent: true }),
        (err: unknown) => err instanceof CuaDriverError && err.code === "unknown_tool" && err.status === 400,
      );

      const invoked = await svc.invokeTool({
        tool: "list_windows",
        args: { app: "Safari" },
        consent: true,
      });
      assert.equal(invoked.ok, true);
      assert.equal(invoked.tool, "list_windows");
      assert.equal(typeof invoked.durationMs, "number");

      await assert.rejects(
        () => svc.runGeminiLoop({ goal: "Check Safari", apiKey: "fake-key", consent: false }),
        (err: unknown) => err instanceof CuaDriverError && err.code === "consent_required" && err.status === 403,
      );

      const runResult = await svc.runGeminiLoop({
        goal: "Find the Save button in Safari without focusing it",
        apiKey: "fake-gemini-key",
        targetApp: "Safari",
        consent: true,
      });

      assert.equal(runResult.ok, true);
      assert.equal(runResult.model, "gemini-2.5-pro");
      assert.equal(runResult.steps.length, 2);
      assert.equal(runResult.steps[0]?.tool, "list_windows");
      assert.equal(runResult.steps[0]?.ok, true);
      assert.equal(runResult.steps[1]?.tool, "get_window_state");
      assert.equal(runResult.steps[1]?.ok, true);
      assert.equal(runResult.finalAnswer, "Found Safari window 42 with Save button in background.");
      assert.equal(capturedBodies.length, 2);
    } finally {
      await svc.close();
    }
  });

  it("aborts a governed CUA loop on manual takeover before any additional tool call", async () => {
    const hardwareLeases = new HostHardwareLeaseManager();
    const owner = { ownerId: "owner", sessionDigest: "active-session" };
    const model = Promise.withResolvers<AbortSignal>();
    const service = createCuaDriverService({
      binaryPath: process.execPath,
      binaryArgs: [mockMcpPath],
      hardwareLeases,
      fetchFn: async (_url, options) => {
        const signal = options!.signal!;
        model.resolve(signal);
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });
    try {
      await assert.rejects(service.invokeTool({ tool: "list_windows", consent: true }), { code: "authentication_required" });
      const task = service.runGeminiLoop({ ...owner, consent: true, goal: "Read a test window", apiKey: "mock-only" });
      const rejection = assert.rejects(task, { code: "hardware_lease_revoked" });
      const signal = await model.promise;
      assert.equal(hardwareLeases.snapshot()?.lastChannel, "cua");
      const manual = await hardwareLeases.acquireControl({ ...owner, channel: "phone-use" }, async () => {});
      assert.ok(signal.aborted);
      await rejection;
      manual.release();
      assert.equal(hardwareLeases.snapshot()?.activeHolds, 0);
      const next = await service.invokeTool({ ...owner, tool: "list_windows", consent: true });
      assert.equal(next.ok, true);
    } finally {
      await service.close();
    }
  });

  it("exposes authenticated HTTP endpoints and shuts down cleanly", async () => {
    const svc = createCuaDriverService({
      binaryPath: process.execPath,
      binaryArgs: [mockMcpPath],
      execVersion: async () => "cua-driver 0.73.0-test",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Background check complete." }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const runsDir = await fs.mkdtemp(path.join(tmpDir, "http-"));
    const token = "test-cua-http-token";
    const server: http.Server = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: ["http://127.0.0.1:5173"],
      authToken: token,
      checkpointer: new MemorySaver() as never,
      runsDirectory: runsDir,
      cuaDriverService: svc,
    });
    await new Promise<void>((resolve) => server.once("listening", resolve));

    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const unauth = await fetch(`${baseUrl}/api/v1/agent/cua/status`);
      assert.equal(unauth.status, 401);

      const identity = await registerTestIdentity(baseUrl, token, "cua-http-owner");
      const headers = {
        ...identity.headers,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };

      const statusRes = await fetch(`${baseUrl}/api/v1/agent/cua/status`, { headers });
      assert.equal(statusRes.status, 200);
      assert.ok(statusRes.headers.get("server-timing"));
      const statusJson = (await statusRes.json()) as { installed: boolean; mcpReady: boolean; tools: Array<{ name: string }> };
      assert.equal(statusJson.installed, true);
      assert.equal(statusJson.mcpReady, true);
      assert.equal(statusJson.tools.length, 3);

      const noConsentRes = await fetch(`${baseUrl}/api/v1/agent/cua/invoke`, {
        method: "POST",
        headers,
        body: JSON.stringify({ tool: "list_windows", args: {}, consent: false }),
      });
      assert.equal(noConsentRes.status, 403);
      const noConsentJson = (await noConsentRes.json()) as { ok: boolean; error: string };
      assert.equal(noConsentJson.ok, false);
      assert.equal(noConsentJson.error, "consent_required");

      const invokeRes = await fetch(`${baseUrl}/api/v1/agent/cua/invoke`, {
        method: "POST",
        headers,
        body: JSON.stringify({ tool: "list_windows", args: { app: "Safari" }, consent: true }),
      });
      assert.equal(invokeRes.status, 200);
      const invokeJson = (await invokeRes.json()) as { ok: boolean; tool: string };
      assert.equal(invokeJson.ok, true);
      assert.equal(invokeJson.tool, "list_windows");

      const runRes = await fetch(`${baseUrl}/api/v1/agent/cua/run`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          goal: "Inspect Safari background window",
          apiKey: "fake-gemini-key",
          consent: true,
        }),
      });
      assert.equal(runRes.status, 200);
      const runJson = (await runRes.json()) as { ok: boolean; finalAnswer: string; steps: unknown[] };
      assert.equal(runJson.ok, true);
      assert.equal(runJson.finalAnswer, "Background check complete.");
      assert.deepEqual(runJson.steps, []);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
