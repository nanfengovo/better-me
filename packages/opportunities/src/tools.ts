import { z } from "zod";

export const TOOL_EFFECTS = ["read-index", "external-read", "local-write", "external-action"] as const;
export type ToolEffect = typeof TOOL_EFFECTS[number];
export const TOOL_ERROR_CODES = [
  "invalid-input", "invalid-output", "invalid-context", "not-authorized", "unsupported-capability",
  "needs-auth", "needs-human-verification", "rate-limited", "partial-result", "source-changed", "dns-error",
  "timeout", "cancelled", "stale-version", "incomparable-salary", "location-unresolved",
  "budget-exceeded", "idempotency-conflict", "internal-error",
] as const;
export type ToolErrorCode = typeof TOOL_ERROR_CODES[number];

const MESSAGES: Record<ToolErrorCode, string> = {
  "invalid-input": "工具输入格式无效。", "invalid-output": "工具返回数据不符合契约。",
  "invalid-context": "执行器上下文无效。", "not-authorized": "当前执行身份未获准执行此类操作。",
  "unsupported-capability": "当前工具不支持所请求的能力。", "needs-auth": "来源需要授权后继续。",
  "needs-human-verification": "来源需要人工验证后继续。", "rate-limited": "来源正在限流，请稍后重试。",
  "partial-result": "来源只返回了部分结果。", "source-changed": "来源结构变化，需要核查适配器。",
  "dns-error": "采集服务域名解析失败（DNS），请稍后重试。",
  "timeout": "工具执行超时。", "cancelled": "工具执行已取消。", "stale-version": "记录版本已变化，请重新读取。",
  "incomparable-salary": "该薪资缺少统一比较所需信息。", "location-unresolved": "该地点尚未定位。",
  "budget-exceeded": "本次操作超过执行预算。", "idempotency-conflict": "幂等键已用于不同的请求。",
  "internal-error": "工具执行失败；请核对操作状态后再重试。",
};

/** Only typed, fixed public errors cross the UI / HTTP / future Agent boundary. */
export class ToolError extends Error {
  readonly code: ToolErrorCode;
  constructor(code: ToolErrorCode) {
    super(MESSAGES[code]);
    this.name = "ToolError";
    this.code = code;
  }
}

export type ToolBudget = { requests: number; timeoutMs: number; bytes: number };

/** Supplied by a trusted executor, never accepted as part of model-controlled tool arguments. */
export type TrustedToolContext = {
  requestId: string;
  signal: AbortSignal;
  budget: ToolBudget;
  idempotencyKey?: string;
  actorScope: string;
  allowedEffects: readonly ToolEffect[];
};

export type ToolHandlerContext = {
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly budget: Readonly<ToolBudget>;
  readonly idempotencyKey?: string;
  readonly actorScope: string;
  /** Adapters must account for every outbound request and received byte, including retries. */
  consumeRequests(count?: number): void;
  consumeBytes(count: number): void;
  throwIfCancelled(): void;
};

export type ToolDefinition<I = unknown, O = unknown> = {
  readonly name: string;
  readonly version: number;
  readonly description: string;
  readonly inputSchema: z.ZodType<I, unknown>;
  readonly outputSchema: z.ZodType<O, unknown>;
  readonly effect: ToolEffect;
  readonly execute: (input: I, context: ToolHandlerContext) => O | Promise<O>;
  /** Opt-in for re-previewable writes. Verify the preview before returning the
   * durable operation identity. Undefined retains exact-body idempotency. */
  readonly receiptFingerprint?: (input: I) => string | undefined;
  /** Trusted, read-only durable-receipt lookup after a failed write result. Never resubmit the mutation here. */
  readonly recoverInterrupted?: (input: I, context: ToolHandlerContext) => O | undefined | Promise<O | undefined>;
};

export type ToolResult<O = unknown> =
  | { ok: true; requestId: string; value: O }
  | { ok: false; requestId: string; error: { code: ToolErrorCode; message: string } };

const CONTEXT_SCHEMA = z.object({
  requestId: z.string().min(1).max(150).regex(/^[A-Za-z0-9._:-]+$/),
  actorScope: z.string().min(1).max(200).regex(/^[A-Za-z0-9._:/-]+$/),
  idempotencyKey: z.string().min(1).max(200).regex(/^[A-Za-z0-9._:-]+$/).optional(),
  budget: z.object({
    requests: z.number().int().min(0).max(10_000),
    timeoutMs: z.number().int().min(1).max(300_000),
    bytes: z.number().int().min(1).max(96 * 1024 * 1024),
  }).strict(),
  allowedEffects: z.array(z.enum(TOOL_EFFECTS)).max(TOOL_EFFECTS.length),
}).strict();

export function defineTool<I, O>(definition: ToolDefinition<I, O>): ToolDefinition<I, O> {
  if (!definition || typeof definition !== "object" || !/^[a-z][a-z0-9]*(?:[._-][a-z][a-z0-9]*)*$/.test(definition.name)
    || definition.name.length > 150 || !Number.isSafeInteger(definition.version) || definition.version < 1
    || typeof definition.description !== "string" || !definition.description.trim() || definition.description.length > 2_000
    || !TOOL_EFFECTS.includes(definition.effect) || typeof definition.execute !== "function"
    || !(definition.inputSchema instanceof z.ZodType) || !(definition.outputSchema instanceof z.ZodType)
    || definition.receiptFingerprint !== undefined && (typeof definition.receiptFingerprint !== "function" || definition.effect !== "local-write" || !definition.recoverInterrupted)
    || definition.recoverInterrupted !== undefined && (typeof definition.recoverInterrupted !== "function" || !["local-write", "external-action"].includes(definition.effect))) {
    throw new ToolError("invalid-input");
  }
  return Object.freeze({ ...definition });
}

/** JSON-only validation/serialization also rejects hidden getters, Date, undefined, cycles and non-finite numbers. */
function stringJsonBytes(value: string): number {
  let delta = 2;
  for (let index = 0; index < value.length; index++) {
    const point = value.charCodeAt(index);
    if (point >= 32 && point < 128) {
      delta += point === 34 || point === 92 ? 2 : 1;
    } else if (point < 32) {
      delta += point === 8 || point === 9 || point === 10 || point === 12 || point === 13 ? 2 : 6;
    } else if (point < 2048) {
      delta += 2;
    } else if (point >= 0xd800 && point <= 0xdbff && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) {
      delta += 4; index++;
    } else if (point >= 0xd800 && point <= 0xdfff) {
      delta += 6;
    } else {
      delta += 3;
    }
  }
  return delta;
}

/** Zero-allocation validator enforcing the exact JSON-only + byte-budget invariants. */
function validateJsonValue(value: unknown, code: ToolErrorCode, maxBytes = Number.POSITIVE_INFINITY): number {
  const seen = new Set<object>();
  let bytes = 0;
  const charge = (count: number) => {
    bytes += count;
    if (bytes > maxBytes) throw new ToolError("budget-exceeded");
  };
  function visit(item: unknown, depth: number): void {
    if (depth > 100) throw new ToolError(code);
    if (item === null) { charge(4); return; }
    if (typeof item === "string") { charge(stringJsonBytes(item)); return; }
    if (typeof item === "boolean") { charge(item ? 4 : 5); return; }
    if (typeof item === "number" && Number.isFinite(item)) { charge(String(item).length); return; }
    if (typeof item !== "object" || !item) throw new ToolError(code);
    if (seen.has(item) || Object.getOwnPropertySymbols(item).length) throw new ToolError(code);
    const prototype: unknown = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) throw new ToolError(code);
    seen.add(item);
    if (Array.isArray(item)) {
      charge(2 + Math.max(0, item.length - 1));
      if (Object.getOwnPropertyNames(item).length !== item.length + 1) throw new ToolError(code);
      for (let index = 0; index < item.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, index);
        if (!descriptor || !("value" in descriptor)) throw new ToolError(code);
        visit(descriptor.value, depth + 1);
      }
    } else {
      const keys = Object.getOwnPropertyNames(item);
      charge(2 + Math.max(0, keys.length - 1));
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new ToolError(code);
        charge(stringJsonBytes(key) + 1);
        visit(descriptor.value, depth + 1);
      }
    }
    seen.delete(item);
  }
  visit(value, 0);
  return bytes;
}

function jsonText(value: unknown, code: ToolErrorCode, maxBytes = Number.POSITIVE_INFINITY, canonical = true): { text: string; bytes: number } {
  if (!canonical) {
    const bytes = validateJsonValue(value, code, maxBytes);
    return { text: JSON.stringify(value), bytes };
  }
  const seen = new Set<object>();
  let bytes = 0;
  const charge = (count: number) => {
    bytes += count;
    if (bytes > maxBytes) throw new ToolError("budget-exceeded");
  };
  function visit(item: unknown, depth: number): unknown {
    if (depth > 100) throw new ToolError(code);
    if (item === null) { charge(4); return item; }
    if (typeof item === "string") { charge(stringJsonBytes(item)); return item; }
    if (typeof item === "boolean") { charge(item ? 4 : 5); return item; }
    if (typeof item === "number" && Number.isFinite(item)) { charge(String(item).length); return item; }
    if (typeof item !== "object" || !item) throw new ToolError(code);
    if (seen.has(item) || Object.getOwnPropertySymbols(item).length) throw new ToolError(code);
    const prototype: unknown = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) throw new ToolError(code);
    seen.add(item);
    let output: unknown;
    if (Array.isArray(item)) {
      charge(2 + Math.max(0, item.length - 1));
      if (Object.getOwnPropertyNames(item).length !== item.length + 1) throw new ToolError(code);
      output = Array.from({ length: item.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(item, index);
        if (!descriptor || !("value" in descriptor)) throw new ToolError(code);
        return visit(descriptor.value, depth + 1);
      });
    } else {
      const keys = Object.getOwnPropertyNames(item).sort();
      charge(2 + Math.max(0, keys.length - 1));
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new ToolError(code);
        charge(stringJsonBytes(key) + 1);
        result[key] = visit(descriptor.value, depth + 1);
      }
      output = result;
    }
    seen.delete(item);
    return output;
  }
  return { text: JSON.stringify(visit(value, 0)), bytes };
}

function failure(error: unknown, requestId: string): ToolResult<never> {
  const code = error instanceof ToolError && TOOL_ERROR_CODES.includes(error.code) ? error.code : "internal-error";
  return { ok: false, requestId, error: { code, message: MESSAGES[code] } };
}

function detachedResult<O>(result: ToolResult, requestId: string): ToolResult<O> {
  // A caller must not mutate the process-local receipt through a previously returned value.
  return { ...JSON.parse(JSON.stringify(result)), requestId } as ToolResult<O>;
}

async function withinDeadline<T>(pending: Promise<T>, context: TrustedToolContext, deadline: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new ToolError("cancelled"));
    context.signal.addEventListener("abort", onAbort, { once: true });
    timeout = setTimeout(() => reject(new ToolError("timeout")), Math.max(0, deadline - Date.now()));
    if (context.signal.aborted) onAbort();
  });
  try { return await Promise.race([pending, interrupted]); }
  finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (onAbort) context.signal.removeEventListener("abort", onAbort);
  }
}

const immutableToolOutputs = new WeakSet<object>();
const uncachedOutputSchemas = new WeakMap<object, z.ZodTypeAny>();
const immutableValidatedJson = new WeakMap<object, { text: string; bytes: number; utf8?: Uint8Array; schema?: z.ZodTypeAny }>();
const utf8ByteEncoder = new TextEncoder();

function deepFreezeValue(value: object, seen = new Set<object>()): void {
  if (Object.isFrozen(value) || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i] as unknown;
      if (child && typeof child === "object") deepFreezeValue(child, seen);
    }
  } else {
    const keys = Object.keys(value);
    const record = value as Record<string, unknown>;
    for (let i = 0; i < keys.length; i++) {
      const child = record[keys[i]!];
      if (child && typeof child === "object") deepFreezeValue(child, seen);
    }
  }
  Object.freeze(value);
}

/** Deep-freeze a read-only tool output so repeated executions returning the same
 * immutable object can reuse its validated JSON serialization safely. */
export function markImmutableToolOutput<T extends object>(value: T, options?: { prevalidatedSchema?: z.ZodTypeAny; cacheSerialization?: boolean }): T {
  if (!immutableToolOutputs.has(value)) {
    deepFreezeValue(value);
    immutableToolOutputs.add(value);
  }
  if (options?.prevalidatedSchema && options.cacheSerialization === false) {
    // Full exports can approach the entire response budget. Keep the trusted
    // schema identity, never a second resident copy in text and UTF-8.
    uncachedOutputSchemas.set(value, options.prevalidatedSchema);
  } else if (options?.prevalidatedSchema && !immutableValidatedJson.has(value)) {
    const text = JSON.stringify(value);
    const bytes = utf8ByteEncoder.encode(text).byteLength;
    immutableValidatedJson.set(value, { text, bytes, schema: options.prevalidatedSchema });
  }
  return value;
}

export function isImmutableToolOutput(value: unknown): value is object {
  return Boolean(value && typeof value === "object" && immutableToolOutputs.has(value));
}

const DEFAULT_MAX_RECEIPTS = 10_000;

/** Shared runtime for HTTP, UI and future Agent wrappers; it never performs network or storage itself. */
export function createToolRegistry(
  definitions: readonly ToolDefinition<any, any>[],
  options: { maxReceipts?: number } = {},
) {
  const maxReceipts =
    options.maxReceipts !== undefined && Number.isSafeInteger(options.maxReceipts) && options.maxReceipts >= 1
      ? options.maxReceipts
      : DEFAULT_MAX_RECEIPTS;
  const tools = new Map<string, ToolDefinition<any, any>>();
  const serializedOutputCache = new Map<string, WeakMap<object, { text: string; bytes: number; utf8?: Uint8Array }>>();
  const receipts = new Map<string, { signature: string; pending: Promise<ToolResult>; settled: boolean }>();
  const evictReceiptsIfFull = (incomingKey: string) => {
    if (receipts.has(incomingKey)) return;
    while (receipts.size >= maxReceipts) {
      let evictKey: string | undefined;
      for (const [key, entry] of receipts) {
        if (entry.settled) {
          evictKey = key;
          break;
        }
      }
      if (evictKey === undefined) {
        evictKey = receipts.keys().next().value;
      }
      if (evictKey === undefined) break;
      receipts.delete(evictKey);
    }
  };
  for (const raw of definitions) {
    const tool = defineTool(raw);
    if (tools.has(tool.name)) throw new ToolError("invalid-input");
    tools.set(tool.name, tool);
    serializedOutputCache.set(tool.name, new WeakMap());
  }

  type ExecutionOutcome = {
    result: ToolResult;
    serializedJson?: string;
    serializedBytes?: Uint8Array;
    matchedSnapshotHit?: { snapshotId: string; prefix: Uint8Array };
  };

  const SNAPSHOT_VALUE_HEAD = utf8ByteEncoder.encode('{"protocol":"better-me/atlas-browse-v1","kind":"view","snapshot":"');

  async function executeInternal(
    name: string,
    input: unknown,
    context: TrustedToolContext,
    mode: "object" | "string" | "bytes",
    knownSnapshots?: readonly string[],
  ): Promise<ExecutionOutcome> {
    let requestId = "invalid-context";
    try {
      const trusted = CONTEXT_SCHEMA.safeParse({
        requestId: context?.requestId, actorScope: context?.actorScope, idempotencyKey: context?.idempotencyKey,
        budget: context?.budget, allowedEffects: context?.allowedEffects,
      });
      if (!trusted.success || !(context.signal instanceof AbortSignal)) throw new ToolError("invalid-context");
      requestId = trusted.data.requestId;
      const deadline = Date.now() + trusted.data.budget.timeoutMs;
      const tool = tools.get(name);
      if (!tool) throw new ToolError("unsupported-capability");
      if (!trusted.data.allowedEffects.includes(tool.effect)) throw new ToolError("not-authorized");
      if (context.signal.aborted) throw new ToolError("cancelled");
      const inputText = jsonText(input, "invalid-input", trusted.data.budget.bytes, true).text;
      const mutating = tool.effect === "local-write" || tool.effect === "external-action";
      if (mutating && !trusted.data.idempotencyKey) throw new ToolError("invalid-context");
      const receiptKey = mutating ? JSON.stringify([trusted.data.actorScope, tool.name, trusted.data.idempotencyKey]) : undefined;
      const validated = tool.receiptFingerprint
        ? await withinDeadline(tool.inputSchema.safeParseAsync(JSON.parse(inputText)), context, deadline)
        : undefined;
      if (context.signal.aborted) throw new ToolError("cancelled");
      if (validated && !validated.success) throw new ToolError("invalid-input");
      const fingerprint = validated ? tool.receiptFingerprint!(validated.data) : undefined;
      const signature = JSON.stringify([tool.version, fingerprint === undefined ? "body" : "intent", fingerprint ?? inputText]);
      if (Date.now() >= deadline) throw new ToolError("timeout");
      let recoveryOf: Extract<ToolResult, { ok: false }> | undefined;
      if (receiptKey) {
        // Retain the original identity even when the first caller lost its result. A recovery
        // only reads the durable receipt; it cannot start a second mutation or accept a new body.
        while (true) {
          const existing = receipts.get(receiptKey);
          if (!existing) break;
          if (existing.signature !== signature) throw new ToolError("idempotency-conflict");
          // Refresh LRU position for active receipts before awaiting.
          receipts.delete(receiptKey);
          receipts.set(receiptKey, existing);
          const result = await withinDeadline(existing.pending, context, deadline);
          if (context.signal.aborted) throw new ToolError("cancelled");
          if (Date.now() >= deadline) throw new ToolError("timeout");
          if (receipts.get(receiptKey) !== existing) continue;
          // The write may have committed before cancellation, serialization, schema or budget
          // validation failed. Lookup is read-only for any cached failure; absent a receipt the
          // original failure remains and the mutation is never submitted a second time.
          // A verified preview can retry a rejected CAS. The write handler checks the
          // durable receipt first and the current revision again inside the transaction.
          if (!result.ok && result.error.code === "stale-version" && fingerprint !== undefined) break;
          if (!result.ok && tool.recoverInterrupted) { recoveryOf = result; break; }
          if (result.ok) validateJsonValue(result.value, "invalid-output", trusted.data.budget.bytes);
          const detached = detachedResult(result, requestId);
          if (Date.now() >= deadline) throw new ToolError("timeout");
          return { result: detached };
        }
      }
      if (receiptKey) evictReceiptsIfFull(receiptKey);

      let directSerializedValue: string | undefined;
      let directSerializedEntry: { text: string; bytes: number; utf8?: Uint8Array } | undefined;
      const run = async (): Promise<ToolResult> => {
        const controller = new AbortController();
        let abortCode: "cancelled" | "timeout" = "cancelled";
        const forwardAbort = () => controller.abort();
        context.signal.addEventListener("abort", forwardAbort, { once: true });
        if (context.signal.aborted) forwardAbort();
        const timeout = setTimeout(() => { abortCode = "timeout"; controller.abort(); }, Math.max(0, deadline - Date.now()));
        let requests = 0;
        let bytes = 0;
        const check = () => {
          if (Date.now() >= deadline && !controller.signal.aborted) { abortCode = "timeout"; controller.abort(); }
          if (controller.signal.aborted) throw new ToolError(abortCode);
        };
        const consume = (kind: "requests" | "bytes", count: number) => {
          check();
          if (!Number.isSafeInteger(count) || count < 0) throw new ToolError("budget-exceeded");
          if (kind === "requests") requests += count; else bytes += count;
          if (requests > trusted.data.budget.requests || bytes > trusted.data.budget.bytes) throw new ToolError("budget-exceeded");
        };
        const handlerContext: ToolHandlerContext = Object.freeze({
          requestId, signal: controller.signal, budget: Object.freeze({ ...trusted.data.budget }),
          actorScope: trusted.data.actorScope, idempotencyKey: trusted.data.idempotencyKey,
          consumeRequests: (count = 1) => consume("requests", count),
          consumeBytes: (count: number) => consume("bytes", count), throwIfCancelled: check,
        });
        let onAbort: (() => void) | undefined;
        const aborted = new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new ToolError(abortCode));
          controller.signal.addEventListener("abort", onAbort, { once: true });
        });
        try {
          const work = async () => {
            check();
            const parsed = validated ?? await tool.inputSchema.safeParseAsync(JSON.parse(inputText));
            if (!parsed.success) throw new ToolError("invalid-input");
            check();
            const output: unknown = recoveryOf ? await tool.recoverInterrupted!(parsed.data, handlerContext) : await tool.execute(parsed.data, handlerContext);
            if (recoveryOf && output === undefined) throw new ToolError(recoveryOf.error.code);
            check();
            const toolCache = !mutating ? serializedOutputCache.get(tool.name) : undefined;
            const cachedOutput = toolCache && isImmutableToolOutput(output)
              ? (toolCache.get(output) ?? (immutableValidatedJson.has(output) ? (() => {
                  const pre = immutableValidatedJson.get(output)!;
                  if (pre.schema !== tool.outputSchema) return undefined;
                  toolCache.set(output, pre);
                  return pre;
                })() : undefined))
              : undefined;
            let serialized: string;
            let serializedBytes: number;
            let cacheEntry = cachedOutput;
            if (cacheEntry) {
              if (cacheEntry.bytes > trusted.data.budget.bytes - bytes) throw new ToolError("budget-exceeded");
              serialized = cacheEntry.text;
              serializedBytes = cacheEntry.bytes;
            } else if (toolCache && isImmutableToolOutput(output) && uncachedOutputSchemas.get(output) === tool.outputSchema) {
              // Check the JSON shape and stop at the current byte ceiling before
              // materializing the response. The repository validated the schema.
              const encoded = jsonText(output, "invalid-output", trusted.data.budget.bytes - bytes, false);
              serialized = encoded.text;
              serializedBytes = encoded.bytes;
            } else {
              // Validate before and after parsing: coercions must not conceal an unserializable service result.
              validateJsonValue(output, "invalid-output", trusted.data.budget.bytes - bytes);
              const validated = await tool.outputSchema.safeParseAsync(output);
              if (!validated.success) throw new ToolError("invalid-output");
              check();
              const encoded = jsonText(validated.data, "invalid-output", trusted.data.budget.bytes - bytes, false);
              serialized = encoded.text;
              serializedBytes = encoded.bytes;
              if (toolCache && isImmutableToolOutput(output)) {
                cacheEntry = { text: serialized, bytes: serializedBytes };
                toolCache.set(output, cacheEntry);
              }
            }
            consume("bytes", serializedBytes);
            if (mode !== "object" && !receiptKey) {
              check();
              directSerializedValue = serialized;
              directSerializedEntry = cacheEntry;
              return undefined;
            }
            const detached: unknown = JSON.parse(serialized);
            check();
            return detached;
          };
          const value: unknown = await Promise.race([work(), aborted]);
          return { ok: true, requestId, value };
        } catch (error) {
          return failure(error, requestId);
        } finally {
          clearTimeout(timeout);
          context.signal.removeEventListener("abort", forwardAbort);
          if (onAbort) controller.signal.removeEventListener("abort", onAbort);
        }
      };
      const pending = run();
      if (receiptKey) {
        evictReceiptsIfFull(receiptKey);
        const entry = { signature, pending, settled: false };
        receipts.set(receiptKey, entry);
        void pending.finally(() => { entry.settled = true; });
        // Mutations never rerun here. Only an explicitly supplied read-only recovery callback
        // can replace an interrupted result with its durable receipt under the original key/body.
      }
      const resolved = await pending;
      if (Date.now() >= deadline) throw new ToolError("timeout");
      if (mode === "bytes" && !receiptKey && resolved.ok && directSerializedValue !== undefined) {
        const valueBytes = directSerializedEntry
          ? (directSerializedEntry.utf8 ??= utf8ByteEncoder.encode(directSerializedEntry.text))
          : utf8ByteEncoder.encode(directSerializedValue);
        if (knownSnapshots?.length && valueBytes.byteLength > SNAPSHOT_VALUE_HEAD.byteLength + 33) {
          let headMatches = true;
          for (let i = 0; i < SNAPSHOT_VALUE_HEAD.byteLength; i++) {
            if (valueBytes[i] !== SNAPSHOT_VALUE_HEAD[i]) { headMatches = false; break; }
          }
          if (headMatches && valueBytes[SNAPSHOT_VALUE_HEAD.byteLength + 32] === 34) {
            let snapshotId = "";
            for (let i = 0; i < 32; i++) snapshotId += String.fromCharCode(valueBytes[SNAPSHOT_VALUE_HEAD.byteLength + i]!);
            if (knownSnapshots.includes(snapshotId)) {
              const prefix = utf8ByteEncoder.encode(`{"ok":true,"requestId":${JSON.stringify(requestId)}`);
              return { result: resolved, matchedSnapshotHit: { snapshotId, prefix } };
            }
          }
        }
        const prefix = utf8ByteEncoder.encode(`{"ok":true,"requestId":${JSON.stringify(requestId)},"value":`);
        const combined = new Uint8Array(prefix.byteLength + valueBytes.byteLength + 1);
        combined.set(prefix, 0);
        combined.set(valueBytes, prefix.byteLength);
        combined[combined.byteLength - 1] = 0x7d;
        return { result: resolved, serializedBytes: combined };
      }
      if (mode === "string" && !receiptKey && resolved.ok && directSerializedValue !== undefined) {
        return { result: resolved, serializedJson: `{"ok":true,"requestId":${JSON.stringify(requestId)},"value":${directSerializedValue}}` };
      }
      // Read-only tools are never stored in `receipts` and `resolved.value` was freshly JSON.parsed.
      const result = receiptKey ? detachedResult(resolved, requestId) : resolved;
      return { result };
    } catch (error) {
      return { result: failure(error, requestId) };
    }
  }

  async function execute<O = unknown>(name: string, input: unknown, context: TrustedToolContext): Promise<ToolResult<O>> {
    const outcome = await executeInternal(name, input, context, "object");
    return outcome.result as ToolResult<O>;
  }

  async function executeSerialized(name: string, input: unknown, context: TrustedToolContext): Promise<{ ok: boolean; errorCode?: ToolErrorCode; json: string }> {
    const outcome = await executeInternal(name, input, context, "string");
    const json = outcome.serializedJson ?? JSON.stringify(outcome.result);
    return {
      ok: outcome.result.ok,
      ...(!outcome.result.ok ? { errorCode: outcome.result.error.code } : {}),
      json,
    };
  }

  async function executeSerializedBytes(
    name: string,
    input: unknown,
    context: TrustedToolContext,
    options?: { knownBrowseSnapshots?: readonly string[] },
  ): Promise<{ ok: boolean; errorCode?: ToolErrorCode; browseViewHit?: { snapshotId: string; prefix: Uint8Array }; json: Uint8Array }> {
    const outcome = await executeInternal(name, input, context, "bytes", options?.knownBrowseSnapshots);
    if (outcome.matchedSnapshotHit) {
      return {
        ok: true,
        browseViewHit: outcome.matchedSnapshotHit,
        json: new Uint8Array(0),
      };
    }
    const json = outcome.serializedBytes ?? utf8ByteEncoder.encode(outcome.serializedJson ?? JSON.stringify(outcome.result));
    return {
      ok: outcome.result.ok,
      ...(!outcome.result.ok ? { errorCode: outcome.result.error.code } : {}),
      json,
    };
  }

  return Object.freeze({
    list: () => [...tools.values()].map(({ name, version, description, inputSchema, outputSchema, effect }) => ({ name, version, description, inputSchema, outputSchema, effect })),
    execute,
    executeSerialized,
    executeSerializedBytes,
  });
}
