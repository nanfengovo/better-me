import { z } from "zod";
import { JobQuerySchema, QueryOptionsSchema } from "./query.js";
import { JobQueryResultSchema } from "./query-output.js";
import {
  AtlasDatasetObjectSchema,
  CanonicalJobSchema,
  CompanySchema,
  CompensationSchema,
  EntityIdSchema,
  JdSnapshotSchema,
  JobLocationSchema,
  RevisionSchema,
  SourceDefinitionSchema,
  SourceListingSchema,
  SourceObservationSchema,
  validateAtlasDatasetReferences,
  type EvidenceRef,
  type Evidenced,
} from "./schema.js";
import { DatasetUpsertsSchema, DatasetDeletesSchema, DATASET_TABLES, datasetEntityId, MAX_DELTA_ENTITIES, type DatasetUpserts } from "./dataset-sync-contract.js";

export const BROWSE_PROTOCOL = "better-me/atlas-browse-v1" as const;
export const BrowseIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
/** Deliberately not a complete AtlasDataset: import/export schemas reject the view marker. */
export const BrowseDatasetSchema = AtlasDatasetObjectSchema.extend({ view: z.literal("browse") }).superRefine((data, context) => {
  if (data.snapshots.length || data.jobs.some(job => job.description || job.selectedSnapshotId)
      || data.observations.some(row => row.rawText !== undefined || row.snapshotId !== undefined)) context.addIssue({ code: "custom", message: "Browse views cannot contain full text." });
  for (const issue of validateAtlasDatasetReferences(data)) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
});
export type BrowseDataset = z.infer<typeof BrowseDatasetSchema>;
export const BrowseRequestSchema = z.object({ snapshot: BrowseIdSchema.optional() }).strict();
export const BrowseResponseSchema = z.discriminatedUnion("kind", [
  z.object({ protocol: z.literal(BROWSE_PROTOCOL), kind: z.literal("view"), snapshot: BrowseIdSchema, dataset: BrowseDatasetSchema }).strict(),
  z.object({ protocol: z.literal(BROWSE_PROTOCOL), kind: z.literal("unchanged"), snapshot: BrowseIdSchema }).strict(),
  z.object({ protocol: z.literal(BROWSE_PROTOCOL), kind: z.literal("delta"), snapshot: BrowseIdSchema, base: BrowseIdSchema,
    revision: z.number().int().nonnegative(), upserts: DatasetUpsertsSchema, deletes: DatasetDeletesSchema }).strict(),
]).superRefine((value, context) => {
  if (value.kind !== "delta") return;
  let count = 0;
  for (const table of DATASET_TABLES) {
    const ids = [...value.upserts[table].map(row => datasetEntityId(table, row)), ...value.deletes[table]];
    count += ids.length;
    if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", path: [table], message: "Duplicate browse delta entity." });
  }
  if (count > MAX_DELTA_ENTITIES) context.addIssue({ code: "custom", message: "Browse delta entity budget exceeded." });
});
export type BrowseResponse = z.infer<typeof BrowseResponseSchema>;
export const BrowsePageSchema = z.object({
  cursor: z.string().max(500).optional(),
  pageIndex: z.number().int().nonnegative().optional(),
  selectedJobIds: JobQuerySchema.shape.jobIds,
  selectedLocationIds: JobQuerySchema.shape.locationIds,
}).strict();
export const COMPACT_BROWSE_ACCEPT = "application/json; profile=betterme-atlas-compact";
export const BrowseQuerySchema = z.object({ compact: z.literal(true).optional(), snapshot: BrowseIdSchema, query: JobQuerySchema, options: QueryOptionsSchema.optional(), page: BrowsePageSchema.optional() }).strict();
export const BrowseQueryResultSchema = z.object({ summary: JobQueryResultSchema, page: JobQueryResultSchema, pageIndex: z.number().int().nonnegative().optional() }).strict();
// Only negotiated responses may alias an identical, unselected page.
export const BrowseQueryWireSchema = BrowseQueryResultSchema.extend({
  page: z.union([z.literal("summary"), JobQueryResultSchema]),
});
export const BrowsePenetrationSchema = z.object({ snapshot: BrowseIdSchema, text: z.string().max(300) }).strict();
export const BrowsePenetrationResultSchema = z.object({ snapshot: BrowseIdSchema, penetratedIds: z.array(EntityIdSchema).max(100_000) }).strict();
export const BrowseDetailInputSchema = z.object({ snapshot: BrowseIdSchema, jobId: EntityIdSchema }).strict();
export const AtlasJobEvidenceSchema = z.object({ snapshotRevision: RevisionSchema, job: CanonicalJobSchema, company: CompanySchema,
  locations: z.array(JobLocationSchema), compensations: z.array(CompensationSchema), listings: z.array(SourceListingSchema), observations: z.array(SourceObservationSchema), snapshots: z.array(JdSnapshotSchema), sources: z.array(SourceDefinitionSchema) }).strict();
export type AtlasJobEvidence = z.infer<typeof AtlasJobEvidenceSchema>;

function compactEvidenceRefs(refs: readonly EvidenceRef[], referenced: Set<string>): EvidenceRef[] {
  let out: EvidenceRef[] | undefined;
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]!;
    referenced.add(ref.observationId);
    if (ref.quote !== undefined || ref.selector !== undefined) {
      if (!out) out = refs.slice(0, i);
      out.push({ observationId: ref.observationId, sourceUrl: ref.sourceUrl, observedAt: ref.observedAt });
    } else if (out) {
      out.push(ref);
    }
  }
  return (out ?? refs) as EvidenceRef[];
}

function compactEvidencedField<T>(field: Evidenced<T>, referenced: Set<string>): Evidenced<T> {
  const evidence = compactEvidenceRefs(field.evidence, referenced);
  return evidence === field.evidence ? field : { ...field, evidence };
}

/** Keep structured facts, source provenance and publication/conflict metadata.
 * Diagnostic history, evidence excerpts/selectors and full text are detail-only.
 * No durable entity or history record is changed by this projection. */
export function projectBrowseRows(rows: DatasetUpserts): DatasetUpserts {
  const referenced = new Set<string>();
  const companies = rows.companies.map((company) => {
    const ultimateControllers = compactEvidencedField(company.ultimateControllers, referenced);
    const legalEntity = company.legalEntity ? compactEvidencedField(company.legalEntity, referenced) : undefined;
    let manualOverrides = company.manualOverrides;
    let overridesChanged = false;
    for (let i = 0; i < company.manualOverrides.length; i++) {
      const override = company.manualOverrides[i]!;
      if (override.field === "legalEntity") {
        const nextVal = compactEvidencedField(override.value, referenced);
        if (nextVal !== override.value) {
          if (!overridesChanged) { manualOverrides = company.manualOverrides.slice(0, i); overridesChanged = true; }
          manualOverrides.push({ ...override, value: nextVal });
        } else if (overridesChanged) manualOverrides.push(override);
      } else if (override.field === "ultimateControllers") {
        const nextVal = compactEvidencedField(override.value, referenced);
        if (nextVal !== override.value) {
          if (!overridesChanged) { manualOverrides = company.manualOverrides.slice(0, i); overridesChanged = true; }
          manualOverrides.push({ ...override, value: nextVal });
        } else if (overridesChanged) manualOverrides.push(override);
      } else if (overridesChanged) {
        manualOverrides.push(override);
      }
    }
    if (ultimateControllers === company.ultimateControllers && legalEntity === company.legalEntity && !overridesChanged) {
      return company;
    }
    return {
      ...company,
      ultimateControllers,
      ...(legalEntity !== undefined ? { legalEntity } : {}),
      manualOverrides,
    };
  });
  const jobs = rows.jobs.map((job) => {
    const title = compactEvidencedField(job.title, referenced);
    const roleFamily = job.roleFamily ? compactEvidencedField(job.roleFamily, referenced) : undefined;
    const seniority = job.seniority ? compactEvidencedField(job.seniority, referenced) : undefined;
    const { selectedSnapshotId: _snapshot, ...rest } = job;
    return {
      ...rest,
      title,
      ...(roleFamily !== undefined ? { roleFamily } : {}),
      ...(seniority !== undefined ? { seniority } : {}),
      description: "",
    };
  });
  const locations = rows.locations.map((location) => {
    const evidence = compactEvidenceRefs(location.evidence, referenced);
    return evidence === location.evidence ? location : { ...location, evidence };
  });
  const compensations = rows.compensations.map((comp) => {
    const evidence = compactEvidenceRefs(comp.evidence, referenced);
    return evidence === comp.evidence ? comp : { ...comp, evidence };
  });
  // Keep every publication disclosure (including simultaneous conflicts), plus
  // every observation still referenced by a structured fact. History is fetched
  // for one selected job, never represented as a complete backup by this view.
  const observations: DatasetUpserts["observations"] = [];
  const kept = new Set<string>();
  for (let i = 0; i < rows.observations.length; i++) {
    const row = rows.observations[i]!;
    if (referenced.has(row.id) || ((row.result === "read" || row.result === "partial") && Boolean(row.sourcePublishedAt || row.sourcePublishedRaw?.trim()))) {
      kept.add(row.id);
      const { rawText: _text, snapshotId: _snapshot, contentHash: _hash, warnings: _warnings, ...clean } = row;
      observations.push({ ...clean, warnings: [] });
    }
  }
  const listings = rows.listings.map((row) => {
    let filtered: string[] | undefined;
    for (let i = 0; i < row.observationIds.length; i++) {
      const id = row.observationIds[i]!;
      if (!kept.has(id)) {
        if (!filtered) filtered = row.observationIds.slice(0, i);
      } else if (filtered) {
        filtered.push(id);
      }
    }
    return filtered ? { ...row, observationIds: filtered } : row;
  });
  return {
    sources: rows.sources,
    companies,
    jobs,
    locations,
    compensations,
    listings,
    observations,
    snapshots: [],
  };
}
