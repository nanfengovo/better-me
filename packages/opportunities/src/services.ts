import { createJobQueryService, DEFAULT_TECHNICAL_ALIASES, JobQueryError, JobQuerySchema, type JobQuery, type QueryOptions } from "./query.js";
import { JobQueryResultSchema } from "./query-output.js";
import type { AtlasDataset } from "./schema.js";
import { defineTool, ToolError, type ToolHandlerContext } from "./tools.js";

/** Strip explicit `undefined` object properties without round-tripping through JSON.stringify/parse. */
export function stripUndefinedProperties<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const cleaned = item === undefined ? null : stripUndefinedProperties(item);
      if (out) out[i] = cleaned;
      else if (cleaned !== item) {
        out = value.slice(0, i);
        out[i] = cleaned;
      }
    }
    return (out ?? value) as T;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  let out: Record<string, unknown> | undefined;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const item = obj[key];
    if (item === undefined) {
      if (!out) {
        out = {};
        for (let j = 0; j < i; j++) { const prevKey = keys[j]!; out[prevKey] = obj[prevKey]; }
      }
      continue;
    }
    const cleaned = item !== null && typeof item === "object" ? stripUndefinedProperties(item) : item;
    if (out) out[key] = cleaned;
    else if (cleaned !== item) {
      out = {};
      for (let j = 0; j < i; j++) { const prevKey = keys[j]!; out[prevKey] = obj[prevKey]; }
      out[key] = cleaned;
    }
  }
  return (out ?? value) as T;
}

export type JobQueryService = ReturnType<typeof createJobQueryService>;

/** Resolve trusted host options against the snapshot used by the indexed search. */
export function createJobsSearchTool(
  service: JobQueryService,
  resolveOptions: (query: JobQuery, context: ToolHandlerContext, snapshot: AtlasDataset) => QueryOptions | Promise<QueryOptions> = () => ({}),
) {
  return defineTool({
    name: "jobs.search", version: 1,
    description: "查询同一岗位索引，返回全量地图桶/统计、分页列表、原始来源及未知值；不执行来源采集。",
    effect: "read-index", inputSchema: JobQuerySchema, outputSchema: JobQueryResultSchema,
    execute: async (query, context) => {
      context.throwIfCancelled();
      try {
        const result = await service.search(query, async snapshot => {
          context.throwIfCancelled();
          const options = await resolveOptions(query, context, snapshot);
          context.throwIfCancelled();
          return { aliases: DEFAULT_TECHNICAL_ALIASES, ...options };
        });
        context.throwIfCancelled();
        // Zod domain inputs may contain explicit optional undefined. Strip undefined keys without
        // paying a full JSON stringify+parse roundtrip; the tool executor validates and detaches.
        return stripUndefinedProperties(result);
      } catch (error) {
        if (error instanceof JobQueryError) {
          throw new ToolError(error.code === "stale-cursor" ? "stale-version" : error.code === "anchor-required" ? "location-unresolved" : "invalid-input");
        }
        throw error;
      }
    },
  });
}
