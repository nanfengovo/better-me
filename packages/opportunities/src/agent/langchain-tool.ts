import { z } from "zod";
import { createToolRegistry, type ToolDefinition, type ToolEffect, type TrustedToolContext, type ToolResult } from "../tools.js";

/**
 * Standard structured tool compatible with LangChain Core tool contracts.
 * Matches @langchain/core/tools StructuredTool / DynamicStructuredTool interfaces.
 */
export interface LangChainStructuredTool<TInput = any, TOutput = any> {
  readonly name: string;
  readonly description: string;
  readonly schema: z.ZodType<TInput, any>;
  call(input: TInput, options?: { signal?: AbortSignal }): Promise<TOutput>;
  invoke(input: TInput, options?: { signal?: AbortSignal }): Promise<TOutput>;
  asOpenAiFunction(): {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Context factory providing TrustedToolContext for an agent-initiated tool execution.
 */
export type AgentContextFactory<TInput = any> = (
  toolName: string,
  input: TInput,
  options?: { signal?: AbortSignal; actorScope?: string; allowedEffects?: readonly ToolEffect[]; idempotencyKey?: string }
) => TrustedToolContext;

/**
 * Default context factory with least-privilege read-only defaults for Agent execution.
 * Callers must explicitly pass `allowedEffects` (and deterministic retry `idempotencyKey`s)
 * before invoking mutating (`local-write`) or external (`external-read` / `external-action`) tools.
 */
export function createDefaultAgentContext(
  toolName: string,
  _input: any,
  options?: {
    signal?: AbortSignal;
    actorScope?: string;
    allowedEffects?: readonly ToolEffect[];
    idempotencyKey?: string;
  }
): TrustedToolContext {
  const actorScope = options?.actorScope ?? "agent";
  const idPrefix = toolName.replace(/[^a-zA-Z0-9]/g, "-");
  const nonce = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    requestId: `agent-${idPrefix}-${nonce}`,
    actorScope,
    ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    signal: options?.signal ?? new AbortController().signal,
    allowedEffects: options?.allowedEffects ?? ["read-index"],
    budget: {
      requests: 50,
      timeoutMs: 15_000,
      bytes: 10 * 1024 * 1024,
    },
  };
}

/**
 * Convert a Zod schema to an OpenAI/JSON-Schema compatible parameter dictionary.
 */
export function zodToJsonSchemaObject(schema: z.ZodType<any>): Record<string, unknown> {
  if (typeof z.toJSONSchema === "function") {
    try {
      const converted = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
      if (converted && typeof converted === "object" && converted.type === "object") {
        const { $schema: _ignored, ...rest } = converted;
        return rest;
      }
    } catch {
      // Fall back to structural inspection below for custom/non-representable schemas.
    }
  }
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, value] of Object.entries(shape)) {
      const field = value as z.ZodType<any>;
      const isOptional = field.isOptional();
      if (!isOptional) {
        required.push(key);
      }
      properties[key] = describeZodField(field);
    }

    return {
      type: "object",
      properties,
      required: required.length > 0 ? required : undefined,
      additionalProperties: false,
    };
  }

  return {
    type: "object",
    properties: {},
  };
}

function describeZodField(field: z.core.$ZodType): Record<string, unknown> {
  if (field instanceof z.ZodOptional || field instanceof z.ZodNullable || field instanceof z.ZodDefault || field instanceof z.ZodPrefault) {
    return describeZodField((field as unknown as { unwrap: () => z.core.$ZodType }).unwrap());
  }
  if (field instanceof z.ZodLiteral) {
    const values = Array.from((field as unknown as { values?: Iterable<unknown> }).values ?? []);
    if (values.length === 1) return { const: values[0] };
    if (values.length > 1) return { enum: values };
    return { type: "string" };
  }
  if (field instanceof z.ZodString) {
    return { type: "string" };
  }
  if (field instanceof z.ZodNumber) {
    return { type: "number" };
  }
  if (field instanceof z.ZodBoolean) {
    return { type: "boolean" };
  }
  if (field instanceof z.ZodArray) {
    return {
      type: "array",
      items: describeZodField(field.element),
    };
  }
  if (field instanceof z.ZodEnum) {
    return {
      type: "string",
      enum: field.options,
    };
  }
  if (field instanceof z.ZodTuple) {
    const items = ((field as unknown as { def?: { items?: z.core.$ZodType[] } }).def?.items ?? []).map(describeZodField);
    return { type: "array", prefixItems: items };
  }
  if (field instanceof z.ZodRecord) {
    const valueType = (field as unknown as { def?: { valueType?: z.core.$ZodType } }).def?.valueType;
    return { type: "object", ...(valueType ? { additionalProperties: describeZodField(valueType) } : {}) };
  }
  if (field instanceof z.ZodUnion || field instanceof z.ZodDiscriminatedUnion) {
    const options = ((field as unknown as { options?: z.core.$ZodType[] }).options ?? []).map(describeZodField);
    return { anyOf: options };
  }
  if (field instanceof z.ZodObject) {
    return zodToJsonSchemaObject(field);
  }
  return { type: "string" };
}

/**
 * Wraps a native ToolDefinition into a LangChain-compatible structured tool,
 * routing every execution through `createToolRegistry` so effect authorization,
 * budget limits, JSON validation, and idempotency guarantees are never bypassed.
 */
export function toLangChainTool<I, O>(
  definition: ToolDefinition<I, O>,
  contextFactory: AgentContextFactory<I> = createDefaultAgentContext
): LangChainStructuredTool<I, O> {
  const jsonSchema = zodToJsonSchemaObject(definition.inputSchema);
  const registry = createToolRegistry([definition]);

  async function invoke(input: I, options?: { signal?: AbortSignal }): Promise<O> {
    const context = contextFactory(definition.name, input, options);
    const res = await registry.execute(definition.name, input, context);
    if (!res.ok) {
      throw new Error(`[${definition.name}] Tool execution failed: ${res.error.code} - ${res.error.message}`);
    }
    return res.value as O;
  }

  return {
    name: definition.name,
    description: definition.description,
    schema: definition.inputSchema,
    call: invoke,
    invoke,
    asOpenAiFunction: () => ({
      name: definition.name,
      description: definition.description,
      parameters: jsonSchema,
    }),
  };
}

/**
 * Wraps an existing ToolRegistry instance into a collection of LangChain-compatible structured tools.
 */
export function toLangChainRegistryTools(
  registry: {
    list: () => readonly { name: string; description: string; inputSchema: z.ZodType<any>; outputSchema: z.ZodType<any> }[];
    execute: (name: string, input: unknown, context: TrustedToolContext) => Promise<ToolResult<any>>;
  },
  contextFactory: AgentContextFactory = createDefaultAgentContext
): Map<string, LangChainStructuredTool> {
  const tools = new Map<string, LangChainStructuredTool>();

  for (const item of registry.list()) {
    const jsonSchema = zodToJsonSchemaObject(item.inputSchema);

    async function invoke(input: any, options?: { signal?: AbortSignal }) {
      const context = contextFactory(item.name, input, options);
      const res = await registry.execute(item.name, input, context);
      if (!res.ok) {
        throw new Error(`[${item.name}] Tool execution failed: ${res.error.code} - ${res.error.message}`);
      }
      return res.value;
    }

    tools.set(item.name, {
      name: item.name,
      description: item.description,
      schema: item.inputSchema,
      call: invoke,
      invoke,
      asOpenAiFunction: () => ({
        name: item.name,
        description: item.description,
        parameters: jsonSchema,
      }),
    });
  }

  return tools;
}
