import { z } from "zod";

/** These are wire contracts. Parsing never supplies invented domain values. */
export const EntityIdSchema = z.string().min(1).max(240).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const TimestampSchema = z.string().datetime({ offset: true }).max(64);
export const RevisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const CountryCodeSchema = z.string().regex(/^[A-Z]{2}$/);
export const CurrencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);
export const VerificationSchema = z.enum(["verified", "unverified", "conflicting", "unknown"]);
export type Verification = z.infer<typeof VerificationSchema>;

const MAX_VALID_HTTP_URL_CACHE = 32_768;
const validHttpUrlCache = new Set<string>();

/** Syntax validation only; an executor must separately enforce DNS/redirect/endpoint policy. */
export const HttpUrlSchema = z.string().min(1).max(4096).refine((value) => {
  if (validHttpUrlCache.has(value)) return true;
  if (value !== value.trim()) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 32 || code === 127) return false;
  }
  try {
    const url = new URL(value);
    const ok = (url.protocol === "https:" || url.protocol === "http:") &&
      Boolean(url.hostname) && !url.username && !url.password;
    if (ok) {
      if (validHttpUrlCache.size >= MAX_VALID_HTTP_URL_CACHE) validHttpUrlCache.clear();
      validHttpUrlCache.add(value);
    }
    return ok;
  } catch {
    return false;
  }
}, "Expected an HTTP(S) URL without credentials or unescaped whitespace.");

export const DomainSchema = z.string().min(1).max(253).refine((value) =>
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(value),
"Expected a hostname, without a URL, credentials, path, or port.");

function uniqueArray<T extends z.ZodType<string>>(schema: T, max: number) {
  return z.array(schema).max(max).superRefine((values, context) => {
    const len = values.length;
    if (len <= 1) return;
    if (len === 2) {
      if (values[0] === values[1]) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate array values are not allowed." });
      }
      return;
    }
    if (len === 3) {
      if (values[0] === values[1] || values[0] === values[2] || values[1] === values[2]) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate array values are not allowed." });
      }
      return;
    }
    if (new Set(values).size !== len) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate array values are not allowed." });
    }
  });
}

export const EvidenceRefSchema = z.object({
  observationId: EntityIdSchema,
  sourceUrl: HttpUrlSchema,
  selector: z.string().min(1).max(1000).optional(),
  quote: z.string().min(1).max(20_000).optional(),
  observedAt: TimestampSchema,
}).strict();
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;
export const EvidenceMethodSchema = z.enum(["source-structured", "parser", "model-proposal", "manual"]);
export type EvidenceMethod = z.infer<typeof EvidenceMethodSchema>;

export function createEvidencedSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.object({
    value: valueSchema,
    evidence: z.array(EvidenceRefSchema).max(200),
    method: EvidenceMethodSchema,
    verification: VerificationSchema,
    revision: RevisionSchema,
  }).strict().superRefine((field, context) => {
    if (field.verification === "verified" && field.evidence.length === 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["evidence"], message: "Verified values require source evidence." });
    }
    if (field.verification === "verified" && field.method === "model-proposal") {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["verification"], message: "A model proposal is not verified evidence." });
    }
  });
}
export type Evidenced<T> = {
  value: T;
  evidence: EvidenceRef[];
  method: EvidenceMethod;
  verification: Verification;
  revision: number;
};

export const ControllerKindSchema = z.enum(["state", "private", "dispersed", "joint", "unknown"]);
export type ControllerKind = z.infer<typeof ControllerKindSchema>;
export const CompanyControllerSchema = z.object({
  name: z.string().trim().min(1).max(500),
  jurisdictionCode: CountryCodeSchema.optional(),
  kind: ControllerKindSchema,
}).strict();
export type CompanyController = z.infer<typeof CompanyControllerSchema>;
export const CompanyControllersSchema = createEvidencedSchema(z.array(CompanyControllerSchema).max(100));
export const EvidencedTextSchema = createEvidencedSchema(z.string().trim().min(1).max(2000));

const OverrideMetadata = {
  id: EntityIdSchema,
  reason: z.string().trim().min(1).max(2000),
  at: TimestampSchema,
  actor: z.string().min(1).max(240).optional(),
  basedOnRevision: RevisionSchema,
};
export const CompanyManualOverrideSchema = z.discriminatedUnion("field", [
  z.object({ ...OverrideMetadata, field: z.literal("legalEntity"), value: EvidencedTextSchema }).strict(),
  z.object({ ...OverrideMetadata, field: z.literal("ultimateControllers"), value: CompanyControllersSchema }).strict(),
  z.object({ ...OverrideMetadata, field: z.literal("names"), value: uniqueArray(z.string().trim().min(1).max(500), 100) }).strict(),
  z.object({ ...OverrideMetadata, field: z.literal("domains"), value: uniqueArray(DomainSchema, 100) }).strict(),
  z.object({ ...OverrideMetadata, field: z.literal("parentCompanyIds"), value: uniqueArray(EntityIdSchema, 100) }).strict(),
]);
export type CompanyManualOverride = z.infer<typeof CompanyManualOverrideSchema>;
export const CompanySchema = z.object({
  id: EntityIdSchema,
  names: uniqueArray(z.string().trim().min(1).max(500), 100).refine((names) => names.length > 0, "A company requires at least one name."),
  domains: uniqueArray(DomainSchema, 100),
  legalEntity: EvidencedTextSchema.optional(),
  parentCompanyIds: uniqueArray(EntityIdSchema, 100),
  ultimateControllers: CompanyControllersSchema,
  manualOverrides: z.array(CompanyManualOverrideSchema).max(1000),
}).strict().superRefine((company, context) => {
  if (company.parentCompanyIds.includes(company.id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parentCompanyIds"], message: "A company cannot be its own parent." });
  }
});
export type Company = z.infer<typeof CompanySchema>;

export const WorkModeSchema = z.enum(["on-site", "hybrid", "remote", "unknown"]);
export type WorkMode = z.infer<typeof WorkModeSchema>;
export const EmploymentTypeSchema = z.enum(["social", "campus", "internship", "unknown"]);
export type EmploymentType = z.infer<typeof EmploymentTypeSchema>;
export const AvailabilitySchema = z.enum(["open", "closed", "unknown"]);
export type Availability = z.infer<typeof AvailabilitySchema>;
export const CanonicalJobSchema = z.object({
  id: EntityIdSchema,
  companyId: EntityIdSchema,
  title: createEvidencedSchema(z.string().trim().min(1).max(1000)),
  description: z.string().max(2_000_000),
  roleFamily: EvidencedTextSchema.optional(),
  seniority: EvidencedTextSchema.optional(),
  locationIds: uniqueArray(EntityIdSchema, 1000),
  compensationIds: uniqueArray(EntityIdSchema, 100),
  listingIds: uniqueArray(EntityIdSchema, 1000),
  selectedSnapshotId: EntityIdSchema.optional(),
  workMode: WorkModeSchema,
  employmentType: EmploymentTypeSchema,
  remoteEligibleRegions: uniqueArray(z.string().trim().min(1).max(240), 500),
  status: AvailabilitySchema,
  revision: RevisionSchema,
  updatedAt: TimestampSchema,
}).strict();
export type CanonicalJob = z.infer<typeof CanonicalJobSchema>;

export const CoordinatesSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  coordinateSystem: z.literal("WGS84"),
}).strict();
export type Coordinates = z.infer<typeof CoordinatesSchema>;
export const OriginalCoordinatesSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  coordinateSystem: z.enum(["WGS84", "GCJ02", "BD09"]),
}).strict();
export type OriginalCoordinates = z.infer<typeof OriginalCoordinatesSchema>;
export const LocationPrecisionSchema = z.enum(["country", "region", "city", "street", "address", "manual", "unknown"]);
export type LocationPrecision = z.infer<typeof LocationPrecisionSchema>;
export const JobLocationSchema = z.object({
  id: EntityIdSchema,
  raw: z.string().min(1).max(5000),
  kind: z.enum(["office", "remote-region", "unknown"]).optional(),
  regionId: z.string().min(1).max(240).optional(),
  countryCode: CountryCodeSchema.optional(),
  region: z.string().min(1).max(500).optional(),
  city: z.string().min(1).max(500).optional(),
  district: z.string().min(1).max(500).optional(),
  streetAddress: z.string().trim().min(1).max(1000).refine(value => !/[\p{Cc}\p{Cs}]/u.test(value), "Use plain address text.").optional(),
  postalCode: z.string().trim().min(1).max(100).refine(value => !/[\p{Cc}\p{Cs}]/u.test(value), "Use plain postal text.").optional(),
  coordinates: CoordinatesSchema.optional(),
  originalCoordinates: OriginalCoordinatesSchema.optional(),
  precision: LocationPrecisionSchema,
  provider: z.string().min(1).max(240).optional(),
  resolvedAt: TimestampSchema.optional(),
  evidence: z.array(EvidenceRefSchema).max(200),
  verification: VerificationSchema,
  /** A manually checked office point, with its immutable source basis retained by the decision log. */
  officeResolution: z.object({
    decisionId: EntityIdSchema, method: z.literal("manual-user-confirmation"), at: TimestampSchema, originalLocationId: EntityIdSchema,
    formattedAddress: z.string().trim().min(1).max(2000), streetAddress: z.string().trim().min(1).max(1000), postalCode: z.string().trim().min(1).max(100).optional(),
    coordinateMeaning: z.enum(["building", "entrance", "site"]), evidenceUrl: HttpUrlSchema,
  }).strict().optional(),
  /** A local area selection is separate from the unchanged source text/evidence. */
  userResolution: z.object({
    decisionId: EntityIdSchema, method: z.literal("explicit-user-confirmation"), at: TimestampSchema,
    originalLocationId: EntityIdSchema,
    basis: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("manual-area") }).strict(),
      z.object({ kind: z.literal("china-catalog"), datasetId: EntityIdSchema, version: EntityIdSchema,
        provinceCode: z.string().regex(/^\d{2}$/), cityCode: z.string().regex(/^\d{4}$/).optional(),
        districtCode: z.string().regex(/^\d{6}(?:\d{3})?$/).optional() }).strict(),
    ]),
  }).strict().optional(),
}).strict().superRefine((location, context) => {
  if (location.verification === "verified" && location.evidence.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["evidence"], message: "Verified locations require evidence." });
  }
  if (location.coordinates && location.precision === "unknown") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["precision"], message: "Coordinates require an explicit precision." });
  }
  if (location.kind === "remote-region" && location.coordinates) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["coordinates"], message: "A remote eligibility region is not an office point." });
  }
  if (location.userResolution && (location.userResolution.originalLocationId !== location.id || location.verification !== "unverified"
    || !location.countryCode || !location.officeResolution && (location.coordinates || location.originalCoordinates || location.precision !== (location.city ? "city" : location.region ? "region" : "country")))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["userResolution"], message: "A confirmed area stays unverified, retains its source identity and has no inferred office coordinates." });
  }
  if (location.officeResolution && (location.officeResolution.originalLocationId !== location.id || location.kind !== "office" || location.verification !== "unverified"
    || !location.countryCode || !location.coordinates || location.precision !== "address" || location.provider !== "manual-user-confirmation" || location.originalCoordinates
    || location.streetAddress !== location.officeResolution.streetAddress || location.postalCode !== location.officeResolution.postalCode || location.resolvedAt !== location.officeResolution.at)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["officeResolution"], message: "Office confirmation requires an explicit WGS84 office point and remains unverified." });
  }
});
export type JobLocation = z.infer<typeof JobLocationSchema>;

export const CompensationPeriodSchema = z.enum(["hour", "day", "week", "month", "year", "unknown"]);
export type CompensationPeriod = z.infer<typeof CompensationPeriodSchema>;
export const CompensationKindSchema = z.enum(["base", "bonus", "equity", "total", "unknown"]);
export type CompensationKind = z.infer<typeof CompensationKindSchema>;
export const CompensationSchema = z.object({
  id: EntityIdSchema,
  /** Absent means source-wide / unscoped; never infer a specific office from array order. */
  locationIds: uniqueArray(EntityIdSchema, 1000).optional(),
  raw: z.string().min(1).max(5000),
  currency: CurrencyCodeSchema.optional(),
  period: CompensationPeriodSchema,
  min: z.number().finite().nonnegative().max(1_000_000_000_000).optional(),
  max: z.number().finite().nonnegative().max(1_000_000_000_000).optional(),
  tax: z.enum(["gross", "net", "unknown"]),
  kind: CompensationKindSchema,
  monthsPerYear: z.number().finite().positive().max(36).optional(),
  hoursPerYear: z.number().finite().positive().max(8784).optional(),
  daysPerYear: z.number().finite().positive().max(366).optional(),
  weeksPerYear: z.number().finite().positive().max(53).optional(),
  verification: VerificationSchema,
  evidence: z.array(EvidenceRefSchema).max(200),
}).strict().superRefine((salary, context) => {
  if (salary.min !== undefined && salary.max !== undefined && salary.min > salary.max) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["max"], message: "The upper salary bound cannot be below the lower bound." });
  }
  if (salary.verification === "verified" && salary.evidence.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["evidence"], message: "Verified compensation requires evidence." });
  }
});
export type Compensation = z.infer<typeof CompensationSchema>;

export const SourceCapabilitySchema = z.enum(["discover-sources", "search-remote", "list-jobs", "read-detail", "verify-status", "delta-sync"]);
export type SourceCapability = z.infer<typeof SourceCapabilitySchema>;
export const SourceRuntimeSchema = z.enum(["local-service", "browser-companion", "server"]);
export type SourceRuntime = z.infer<typeof SourceRuntimeSchema>;
export const SourceEntityTypeSchema = z.enum(["job-posting", "recruitment-campaign", "company-directory"]);
export type SourceEntityType = z.infer<typeof SourceEntityTypeSchema>;
export const SourceOptionValueSchema = z.union([
  z.string().max(4096), z.number().finite(), z.boolean(), z.null(),
  z.array(z.union([z.string().max(4096), z.number().finite(), z.boolean(), z.null()])).max(100),
]);
export const SourceOptionsSchema = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/), SourceOptionValueSchema)
  .superRefine((options, context) => {
    const keys = Object.keys(options);
    if (keys.length > 100) context.addIssue({ code: z.ZodIssueCode.custom, message: "Too many source options." });
    for (const key of keys) {
      if (/^(?:api[-_]?key|authorization|password|cookie|secret|access[-_]?token|refresh[-_]?token|client[-_]?secret)$/i.test(key)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: "Credentials belong in a secret store referenced by secretRef, not public source options." });
      }
    }
  });
export type SourceOptions = z.infer<typeof SourceOptionsSchema>;
export const EndpointPolicySchema = z.object({
  allowedHosts: uniqueArray(DomainSchema, 100),
  allowedPathPrefixes: uniqueArray(z.string().min(1).max(1000).regex(/^\/(?!\/)/), 100),
  requireHttps: z.boolean(),
  allowRedirects: z.boolean(),
  maxRedirects: z.number().int().min(0).max(10),
}).strict().superRefine((policy, context) => {
  if (!policy.allowRedirects && policy.maxRedirects !== 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["maxRedirects"], message: "Disabled redirects require a zero redirect budget." });
  }
});
export type EndpointPolicy = z.infer<typeof EndpointPolicySchema>;
export const AttributionPolicySchema = z.object({
  label: z.string().trim().min(1).max(240),
  homepageUrl: HttpUrlSchema.optional(),
  license: z.string().min(1).max(500).optional(),
  usage: z.enum(["link-only", "metadata", "full-text", "unknown"]),
  requiresAttribution: z.boolean(),
  notes: z.string().max(5000).optional(),
}).strict();
export type AttributionPolicy = z.infer<typeof AttributionPolicySchema>;
export const RefreshPolicySchema = z.object({
  mode: z.enum(["manual", "scheduled"]),
  minIntervalSeconds: z.number().int().min(0).max(31_536_000),
  maxRecords: z.number().int().min(1).max(100_000),
  maxPages: z.number().int().min(1).max(10_000),
  requestsPerMinute: z.number().int().min(1).max(6000),
}).strict();
export type RefreshPolicy = z.infer<typeof RefreshPolicySchema>;
export const SourceDefinitionSchema = z.object({
  sourceId: EntityIdSchema,
  name: z.string().trim().min(1).max(240),
  adapterId: EntityIdSchema,
  adapterVersion: z.string().min(1).max(80),
  capabilities: uniqueArray(SourceCapabilitySchema, 6),
  runtime: uniqueArray(SourceRuntimeSchema, 3).refine((values) => values.length > 0, "A source needs an execution runtime."),
  entityType: SourceEntityTypeSchema,
  enabled: z.boolean(),
  status: z.enum(["active", "needs-review", "disabled", "unavailable"]),
  entryUrl: HttpUrlSchema.optional(),
  options: SourceOptionsSchema.optional(),
  remoteFilters: uniqueArray(z.string().min(1).max(80), 100),
  endpointPolicy: EndpointPolicySchema,
  attribution: AttributionPolicySchema,
  refreshPolicy: RefreshPolicySchema,
  secretRef: EntityIdSchema.optional(),
}).strict();
export type SourceDefinition = z.infer<typeof SourceDefinitionSchema>;
/** The registry contains configuration and secret references, never secret values. */
export const SourceConfigSchema = SourceDefinitionSchema;
export type SourceConfig = SourceDefinition;

export const SourceListingSchema = z.object({
  id: EntityIdSchema,
  sourceId: EntityIdSchema,
  sourceRecordId: z.string().min(1).max(1000).optional(),
  canonicalUrl: HttpUrlSchema.optional(),
  applicationUrl: HttpUrlSchema.optional(),
  discoverySourceIds: uniqueArray(EntityIdSchema, 100).optional(),
  discoveredViaUrls: uniqueArray(HttpUrlSchema, 100).optional(),
  canonicalJobId: EntityIdSchema.optional(),
  /** Current source contributions keep refreshes from removing another listing's locations/pay. */
  locationIds: uniqueArray(EntityIdSchema, 1000).optional(),
  compensationIds: uniqueArray(EntityIdSchema, 1000).optional(),
  observationIds: uniqueArray(EntityIdSchema, 10_000),
  firstDiscoveredAt: TimestampSchema,
  recordLastSeenAt: TimestampSchema.optional(),
}).strict().superRefine((listing, context) => {
  if (!listing.sourceRecordId && !listing.canonicalUrl) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["canonicalUrl"], message: "A listing requires a source record ID or canonical URL." });
  }
});
export type SourceListing = z.infer<typeof SourceListingSchema>;

export const ObservationResultSchema = z.enum(["read", "partial", "failed", "needs-human"]);
export type ObservationResult = z.infer<typeof ObservationResultSchema>;
export const CompletenessSchema = z.enum(["detail", "excerpt", "lead"]);
export type Completeness = z.infer<typeof CompletenessSchema>;
/** Append-only. fetchedAt does not imply publication or availability verification. */
export const SourceObservationSchema = z.object({
  id: EntityIdSchema,
  listingId: EntityIdSchema,
  fetchedAt: TimestampSchema,
  feedFetchedAt: TimestampSchema.optional(),
  detailFetchedAt: TimestampSchema.optional(),
  sourcePublishedRaw: z.string().max(1000).optional(),
  sourcePublishedAt: TimestampSchema.optional(),
  sourceUpdatedRaw: z.string().max(1000).optional(),
  sourceUpdatedAt: TimestampSchema.optional(),
  availabilityVerifiedAt: TimestampSchema.optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  snapshotId: EntityIdSchema.optional(),
  result: ObservationResultSchema,
  availability: AvailabilitySchema,
  availabilityMethod: z.enum(["source-explicit", "detail-explicit", "manual"]).optional(),
  completeness: CompletenessSchema,
  rawText: z.string().max(2_000_000).optional(),
  warnings: z.array(z.string().min(1).max(2000)).max(100),
  errorCode: z.string().min(1).max(120).optional(),
}).strict().superRefine((observation, context) => {
  if (observation.availabilityVerifiedAt &&
      (observation.availability === "unknown" || !observation.availabilityMethod)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["availabilityVerifiedAt"], message: "Availability verification requires an explicit status and method." });
  }
  if ((observation.result === "failed" || observation.result === "needs-human") && observation.availability !== "unknown") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["availability"], message: "A failed or human-blocked read cannot establish availability." });
  }
});
export type SourceObservation = z.infer<typeof SourceObservationSchema>;
export const ObservationSchema = SourceObservationSchema;
export type Observation = SourceObservation;

/** Snapshots are immutable content versions; mutable current projections only hold their IDs. */
export const JdSnapshotSchema = z.object({
  id: EntityIdSchema,
  listingId: EntityIdSchema,
  observationId: EntityIdSchema,
  text: z.string().min(1).max(2_000_000),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: TimestampSchema,
  sourceUrl: HttpUrlSchema.optional(),
  extractionMethod: z.enum(["source-structured", "parser", "browser", "manual", "model-transcription"]),
  completeness: CompletenessSchema,
}).strict();
export type JdSnapshot = z.infer<typeof JdSnapshotSchema>;

export const AtlasDatasetObjectSchema = z.object({
  schemaVersion: z.literal(1),
  revision: RevisionSchema,
  sources: z.array(SourceDefinitionSchema).max(10_000),
  companies: z.array(CompanySchema).max(100_000),
  jobs: z.array(CanonicalJobSchema).max(100_000),
  locations: z.array(JobLocationSchema).max(200_000),
  compensations: z.array(CompensationSchema).max(200_000),
  listings: z.array(SourceListingSchema).max(300_000),
  observations: z.array(SourceObservationSchema).max(1_000_000),
  snapshots: z.array(JdSnapshotSchema).max(1_000_000),
}).strict();
export type AtlasDataset = z.infer<typeof AtlasDatasetObjectSchema>;
export type DatasetReferenceIssue = {
  code: "duplicate-id" | "missing-reference" | "inconsistent-reference";
  path: Array<string | number>;
  message: string;
};

/** Public for repositories that validate transactions without reparsing large unchanged text. */
export function validateAtlasDatasetReferences(dataset: AtlasDataset): DatasetReferenceIssue[] {
  const issues: DatasetReferenceIssue[] = [];
  const tables = ["sources", "companies", "jobs", "locations", "compensations", "listings", "observations", "snapshots"] as const;
  const ids: Record<typeof tables[number], Set<string>> = {
    sources: new Set(), companies: new Set(), jobs: new Set(), locations: new Set(),
    compensations: new Set(), listings: new Set(), observations: new Set(), snapshots: new Set(),
  };
  for (let t = 0; t < tables.length; t++) {
    const table = tables[t]!;
    const rows = dataset[table];
    const tableIds = ids[table];
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!;
      const id = table === "sources" ? (row as SourceDefinition).sourceId : (row as { id: string }).id;
      if (tableIds.has(id)) issues.push({ code: "duplicate-id", path: [table, index], message: `Duplicate ${table} ID: ${id}` });
      tableIds.add(id);
    }
  }
  const observationIds = ids.observations;
  const checkEvidenceRefs = (refs: readonly EvidenceRef[], buildBasePath: () => Array<string | number>) => {
    for (let i = 0; i < refs.length; i++) {
      const obsId = refs[i]!.observationId;
      if (!observationIds.has(obsId)) {
        issues.push({ code: "missing-reference", path: [...buildBasePath(), i, "observationId"], message: `Missing observations reference: ${obsId}` });
      }
    }
  };
  for (let index = 0; index < dataset.companies.length; index++) {
    const company = dataset.companies[index]!;
    for (let i = 0; i < company.parentCompanyIds.length; i++) {
      const id = company.parentCompanyIds[i]!;
      if (!ids.companies.has(id)) issues.push({ code: "missing-reference", path: ["companies", index, "parentCompanyIds", i], message: `Missing companies reference: ${id}` });
    }
    checkEvidenceRefs(company.ultimateControllers.evidence, () => ["companies", index, "ultimateControllers", "evidence"]);
    if (company.legalEntity) checkEvidenceRefs(company.legalEntity.evidence, () => ["companies", index, "legalEntity", "evidence"]);
    for (let i = 0; i < company.manualOverrides.length; i++) {
      const override = company.manualOverrides[i]!;
      if (override.field === "legalEntity" || override.field === "ultimateControllers") {
        checkEvidenceRefs(override.value.evidence, () => ["companies", index, "manualOverrides", i, "value", "evidence"]);
      } else if (override.field === "parentCompanyIds") {
        for (let j = 0; j < override.value.length; j++) {
          const id = override.value[j]!;
          if (!ids.companies.has(id)) issues.push({ code: "missing-reference", path: ["companies", index, "manualOverrides", i, "value", j], message: `Missing companies reference: ${id}` });
        }
      }
    }
  }
  const listingById = new Map<string, SourceListing>();
  for (let i = 0; i < dataset.listings.length; i++) { const r = dataset.listings[i]!; listingById.set(r.id, r); }
  const jobById = new Map<string, CanonicalJob>();
  for (let i = 0; i < dataset.jobs.length; i++) { const r = dataset.jobs[i]!; jobById.set(r.id, r); }
  const observationById = new Map<string, SourceObservation>();
  for (let i = 0; i < dataset.observations.length; i++) { const r = dataset.observations[i]!; observationById.set(r.id, r); }
  const snapshotById = new Map<string, JdSnapshot>();
  for (let i = 0; i < dataset.snapshots.length; i++) { const r = dataset.snapshots[i]!; snapshotById.set(r.id, r); }
  const compensationById = new Map<string, Compensation>();
  for (let i = 0; i < dataset.compensations.length; i++) { const r = dataset.compensations[i]!; compensationById.set(r.id, r); }
  const listingObservationSetCache = new Map<string, Set<string>>();
  const listingHasObservation = (listing: SourceListing, obsId: string): boolean => {
    const list = listing.observationIds;
    if (list.length <= 16) return list.includes(obsId);
    let set = listingObservationSetCache.get(listing.id);
    if (!set) {
      set = new Set(list);
      listingObservationSetCache.set(listing.id, set);
    }
    return set.has(obsId);
  };
  const listingOwners = new Map<string, string>();
  for (let index = 0; index < dataset.jobs.length; index++) {
    const job = dataset.jobs[index]!;
    if (!ids.companies.has(job.companyId)) issues.push({ code: "missing-reference", path: ["jobs", index, "companyId"], message: `Missing companies reference: ${job.companyId}` });
    for (let i = 0; i < job.locationIds.length; i++) {
      const id = job.locationIds[i]!;
      if (!ids.locations.has(id)) issues.push({ code: "missing-reference", path: ["jobs", index, "locationIds", i], message: `Missing locations reference: ${id}` });
    }
    let jobLocationSet: Set<string> | undefined;
    for (let i = 0; i < job.compensationIds.length; i++) {
      const id = job.compensationIds[i]!;
      if (!ids.compensations.has(id)) issues.push({ code: "missing-reference", path: ["jobs", index, "compensationIds", i], message: `Missing compensations reference: ${id}` });
      const compLocs = compensationById.get(id)?.locationIds;
      if (compLocs?.length) {
        const hasMissing = job.locationIds.length > 16
          ? (() => { jobLocationSet ??= new Set(job.locationIds); return compLocs.some(locId => !jobLocationSet!.has(locId)); })()
          : compLocs.some(locId => !job.locationIds.includes(locId));
        if (hasMissing) {
          issues.push({ code: "inconsistent-reference", path: ["jobs", index, "compensationIds", i], message: "Compensation location does not belong to this job." });
        }
      }
    }
    for (let i = 0; i < job.listingIds.length; i++) {
      const id = job.listingIds[i]!;
      if (!ids.listings.has(id)) issues.push({ code: "missing-reference", path: ["jobs", index, "listingIds", i], message: `Missing listings reference: ${id}` });
      const owner = listingOwners.get(id);
      if (owner && owner !== job.id) {
        issues.push({ code: "inconsistent-reference", path: ["jobs", index, "listingIds", i], message: "A source listing cannot belong to multiple canonical jobs." });
      }
      listingOwners.set(id, job.id);
      const listing = listingById.get(id);
      if (listing?.canonicalJobId && listing.canonicalJobId !== job.id) {
        issues.push({ code: "inconsistent-reference", path: ["jobs", index, "listingIds", i], message: "Listing belongs to a different canonical job." });
      }
    }
    if (job.selectedSnapshotId) {
      if (!ids.snapshots.has(job.selectedSnapshotId)) issues.push({ code: "missing-reference", path: ["jobs", index, "selectedSnapshotId"], message: `Missing snapshots reference: ${job.selectedSnapshotId}` });
      const snapshot = snapshotById.get(job.selectedSnapshotId);
      if (snapshot && !job.listingIds.includes(snapshot.listingId)) {
        issues.push({ code: "inconsistent-reference", path: ["jobs", index, "selectedSnapshotId"], message: "Selected snapshot is not from this job's listings." });
      }
    }
    checkEvidenceRefs(job.title.evidence, () => ["jobs", index, "title", "evidence"]);
    if (job.roleFamily) checkEvidenceRefs(job.roleFamily.evidence, () => ["jobs", index, "roleFamily", "evidence"]);
    if (job.seniority) checkEvidenceRefs(job.seniority.evidence, () => ["jobs", index, "seniority", "evidence"]);
  }
  for (let index = 0; index < dataset.locations.length; index++) {
    checkEvidenceRefs(dataset.locations[index]!.evidence, () => ["locations", index, "evidence"]);
  }
  for (let index = 0; index < dataset.compensations.length; index++) {
    const compensation = dataset.compensations[index]!;
    checkEvidenceRefs(compensation.evidence, () => ["compensations", index, "evidence"]);
    if (compensation.locationIds) {
      for (let i = 0; i < compensation.locationIds.length; i++) {
        const id = compensation.locationIds[i]!;
        if (!ids.locations.has(id)) issues.push({ code: "missing-reference", path: ["compensations", index, "locationIds", i], message: `Missing locations reference: ${id}` });
      }
    }
  }
  for (let index = 0; index < dataset.listings.length; index++) {
    const listing = dataset.listings[index]!;
    if (!ids.sources.has(listing.sourceId)) issues.push({ code: "missing-reference", path: ["listings", index, "sourceId"], message: `Missing sources reference: ${listing.sourceId}` });
    if (listing.locationIds) {
      for (let i = 0; i < listing.locationIds.length; i++) {
        const id = listing.locationIds[i]!;
        if (!ids.locations.has(id)) issues.push({ code: "missing-reference", path: ["listings", index, "locationIds", i], message: `Missing locations reference: ${id}` });
      }
    }
    if (listing.compensationIds) {
      for (let i = 0; i < listing.compensationIds.length; i++) {
        const id = listing.compensationIds[i]!;
        if (!ids.compensations.has(id)) issues.push({ code: "missing-reference", path: ["listings", index, "compensationIds", i], message: `Missing compensations reference: ${id}` });
      }
    }
    if (listing.discoverySourceIds) {
      for (let i = 0; i < listing.discoverySourceIds.length; i++) {
        const id = listing.discoverySourceIds[i]!;
        if (!ids.sources.has(id)) issues.push({ code: "missing-reference", path: ["listings", index, "discoverySourceIds", i], message: `Missing sources reference: ${id}` });
      }
    }
    if (listing.canonicalJobId) {
      if (!ids.jobs.has(listing.canonicalJobId)) issues.push({ code: "missing-reference", path: ["listings", index, "canonicalJobId"], message: `Missing jobs reference: ${listing.canonicalJobId}` });
      const owner = jobById.get(listing.canonicalJobId);
      if (owner && !owner.listingIds.includes(listing.id)) {
        issues.push({ code: "inconsistent-reference", path: ["listings", index, "canonicalJobId"], message: "Canonical job does not include this listing." });
      }
    }
    for (let i = 0; i < listing.observationIds.length; i++) {
      const id = listing.observationIds[i]!;
      if (!observationIds.has(id)) issues.push({ code: "missing-reference", path: ["listings", index, "observationIds", i], message: `Missing observations reference: ${id}` });
      const obsListingId = observationById.get(id)?.listingId;
      if (obsListingId !== undefined && obsListingId !== listing.id) {
        issues.push({ code: "inconsistent-reference", path: ["listings", index, "observationIds", i], message: "Observation belongs to a different listing." });
      }
    }
  }
  for (let index = 0; index < dataset.observations.length; index++) {
    const observation = dataset.observations[index]!;
    if (!ids.listings.has(observation.listingId)) issues.push({ code: "missing-reference", path: ["observations", index, "listingId"], message: `Missing listings reference: ${observation.listingId}` });
    const listing = listingById.get(observation.listingId);
    if (listing && !listingHasObservation(listing, observation.id)) {
      issues.push({ code: "inconsistent-reference", path: ["observations", index, "listingId"], message: "Listing does not include this observation." });
    }
    if (observation.snapshotId) {
      if (!ids.snapshots.has(observation.snapshotId)) issues.push({ code: "missing-reference", path: ["observations", index, "snapshotId"], message: `Missing snapshots reference: ${observation.snapshotId}` });
      const snapshot = snapshotById.get(observation.snapshotId);
      if (snapshot && snapshot.listingId !== observation.listingId) {
        issues.push({ code: "inconsistent-reference", path: ["observations", index, "snapshotId"], message: "Snapshot and observation belong to different listings." });
      }
    }
  }
  for (let index = 0; index < dataset.snapshots.length; index++) {
    const snapshot = dataset.snapshots[index]!;
    if (!ids.listings.has(snapshot.listingId)) issues.push({ code: "missing-reference", path: ["snapshots", index, "listingId"], message: `Missing listings reference: ${snapshot.listingId}` });
    if (!observationIds.has(snapshot.observationId)) issues.push({ code: "missing-reference", path: ["snapshots", index, "observationId"], message: `Missing observations reference: ${snapshot.observationId}` });
    const observation = observationById.get(snapshot.observationId);
    if (observation && observation.listingId !== snapshot.listingId) {
      issues.push({ code: "inconsistent-reference", path: ["snapshots", index, "observationId"], message: "Snapshot and observation belong to different listings." });
    }
  }
  return issues;
}

export const AtlasDatasetSchema = AtlasDatasetObjectSchema.superRefine((dataset, context) => {
  for (const issue of validateAtlasDatasetReferences(dataset)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: issue.path, message: issue.message });
  }
});
