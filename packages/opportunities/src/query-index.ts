import { AtlasDatasetSchema, type AtlasDataset, type CanonicalJob, type Company, type JobLocation } from "./schema.js";
import { classifyCompany } from "./colors.js";
import { extractForeignDecisionSignals, type ForeignDecisionSignals } from "./foreign-signals.js";
import { executeJobQuery, normalizeSearchText, type JobQueryInput, type JobQueryResult, type QueryOptions } from "./query.js";
import { isFrozenValidatedAtlasSnapshot } from "./validated-snapshot.js";

type SearchField = { field: string; weight: number; value: string };
type StaticFields = { title: string; role: string; description: string };
type PreparedText = { source: string; value: string };
// Delta snapshots retain unchanged entity identities. Weak keys neither retain
// old snapshots nor confuse two independent stores with the same revision.
const jobText = new WeakMap<CanonicalJob, { source: StaticFields; value: StaticFields }>();
const jobSignals = new WeakMap<CanonicalJob, { title: string; description: string; value: ForeignDecisionSignals }>();
const companyText = new WeakMap<Company, PreparedText>();
const locationText = new WeakMap<JobLocation, PreparedText>();

function normalized<K extends object>(cache: WeakMap<K, PreparedText>, key: K, source: string): string {
  const previous = cache.get(key);
  if (previous?.source === source) return previous.value;
  const value = normalizeSearchText(source); cache.set(key, { source, value }); return value;
}

function normalizedJob(raw: CanonicalJob, job: CanonicalJob): StaticFields {
  const source = { title: job.title.value, role: [job.roleFamily?.value, job.seniority?.value].filter(Boolean).join(" "), description: job.description };
  const previous = jobText.get(raw);
  if (previous && previous.source.title === source.title && previous.source.role === source.role && previous.source.description === source.description) return previous.value;
  const value = { title: normalizeSearchText(source.title), role: normalizeSearchText(source.role), description: normalizeSearchText(source.description) };
  jobText.set(raw, { source, value }); return value;
}

/** Internal execution state. The public boundary is only createJobQueryIndex(). */
export type QueryIndexContext = {
  dataset: AtlasDataset;
  companies: Map<string, Company>;
  locations: Map<string, JobLocation>;
  compensations: Map<string, AtlasDataset["compensations"][number]>;
  listings: Map<string, AtlasDataset["listings"][number]>;
  sources: Map<string, AtlasDataset["sources"][number]>;
  facts: Map<string, { countries: string[]; ownership: string[] }>;
  geographicFields: Map<string, string[]>;
  updatedMs: Map<string, number>;
  fuzzyDescriptionWords: Map<string, Map<number, string[]>>;
  candidates(query: import("./query.js").JobQuery): CanonicalJob[];
  fields(job: CanonicalJob, company: Company, locations: JobLocation[]): SearchField[];
  foreignSignals(job: CanonicalJob): ForeignDecisionSignals;
  fingerprint?: Promise<string>;
  publicationPlanKey?: ReturnType<typeof import("./publication.js").createPublicationPlanKey>;
  coverage?: JobQueryResult["sourceCoverage"];
  matches: Map<string, Promise<Omit<JobQueryResult, "queryId" | "normalizedQuery" | "nextCursor" | "mapBuckets">>>;
  plans: Map<string, Promise<Omit<JobQueryResult, "queryId" | "normalizedQuery" | "nextCursor">>>;
};

export type JobQueryIndex = {
  /** Snapshot and returned query facts are read-only. Create another index for
   * a new snapshot; never edit an indexed entity or returned map bucket in place. */
  search(input: JobQueryInput, options?: QueryOptions): Promise<JobQueryResult>;
};

/** One validated, immutable snapshot; bounded query plans and weak text indexes.
 * No persistence, UI state, worker lifecycle, network or revision-only identity. */
export function createJobQueryIndex(input: AtlasDataset): JobQueryIndex {
  const dataset = isFrozenValidatedAtlasSnapshot(input) ? input : AtlasDatasetSchema.parse(input);
  const companies = new Map(dataset.companies.map(row => [row.id, row]));
  const locations = new Map(dataset.locations.map(row => [row.id, row]));
  const facts = new Map(dataset.companies.map(company => {
    const value = classifyCompany(company);
    return [company.id, { countries: [...value.jurisdictions, ...(!value.jurisdictionComplete ? ["unknown"] : [])], ownership: [value.ownership] }];
  }));
  // Keep text preparation lazy: an initial unfiltered list need not process
  // every description, and selective postings may only need a handful of jobs.
  const rawJobs = dataset === input ? undefined : new Map(input.jobs.map(job => [job.id, job]));
  const rawCompanies = dataset === input ? companies : new Map(input.companies.map(company => [company.id, company]));
  const rawLocations = dataset === input ? locations : new Map(input.locations.map(location => [location.id, location]));
  const preparedJobs = new Map<string, StaticFields>();
  const preparedSignals = new Map<string, ForeignDecisionSignals>();
  const preparedCompanies = new Map<string, string>();
  const preparedLocations = new Map<string, string>();
  const listings = new Map(dataset.listings.map(row => [row.id, row]));
  // Large libraries often have a unique job and company ID per row.
  // Build only the posting lists that an actual filter asks for.
  type Field = "id" | "status" | "company" | "workMode" | "employment" | "source" | "controller" | "ownership";
  const postings = new Map<Field, Map<string, Set<CanonicalJob>>>();
  function postingsFor(field: Field) {
    const known = postings.get(field);
    if (known) return known;
    const values = new Map<string, Set<CanonicalJob>>();
    function add(value: string, job: CanonicalJob) {
      let jobs = values.get(value);
      if (!jobs) { jobs = new Set(); values.set(value, jobs); }
      jobs.add(job);
    }
    for (const job of dataset.jobs) {
      switch (field) {
        case "id": add(job.id, job); break;
        case "status": add(job.status, job); break;
        case "company": add(job.companyId, job); break;
        case "workMode": add(job.workMode, job); break;
        case "employment": add(job.employmentType, job); break;
        case "source": for (const id of job.listingIds) add(listings.get(id)!.sourceId, job); break;
        case "controller": for (const value of facts.get(job.companyId)!.countries) add(value, job); break;
        case "ownership": for (const value of facts.get(job.companyId)!.ownership) add(value, job); break;
      }
    }
    postings.set(field, values);
    return values;
  }
  const context: QueryIndexContext = {
    dataset, companies, facts, listings, locations,
    compensations: new Map(dataset.compensations.map(row => [row.id, row])),
    sources: new Map(dataset.sources.map(row => [row.sourceId, row])),
    geographicFields: new Map(),
    updatedMs: new Map(),
    fuzzyDescriptionWords: new Map(),
    matches: new Map(), plans: new Map(),
    candidates(query) {
      // OR within a filter, AND across filters. Spatial predicates still run on
      // the same office below; independent country/region postings would be wrong.
      const groups: Array<[Field, readonly string[] | undefined]> = [
        ["id", query.jobIds], ["status", query.statuses], ["company", query.companyIds],
        ["workMode", query.workModes], ["employment", query.employmentTypes],
        ["source", query.sourceIds], ["controller", query.controllerJurisdictions], ["ownership", query.ownershipKinds],
      ];
      const active: Array<{ sets: Array<Set<CanonicalJob>>; estimate: number }> = [];
      for (const [field, values] of groups) {
        if (values === undefined || (!values.length && field !== "id")) continue;
        if (!values.length) return [];
        const fieldPostings = postingsFor(field);
        const sets: Array<Set<CanonicalJob>> = [];
        let estimate = 0;
        for (const value of values) {
          const bucket = fieldPostings.get(value);
          if (bucket && bucket.size) { sets.push(bucket); estimate += bucket.size; }
        }
        if (!sets.length) return [];
        // Skip copying the entire dataset when a single filter covers every job (e.g. default statuses).
        if (sets.length === 1 && sets[0]!.size === dataset.jobs.length) continue;
        active.push({ sets, estimate });
      }
      if (!active.length) return dataset.jobs;
      active.sort((a, b) => a.estimate - b.estimate);
      const first = active[0]!;
      if (first.sets.length === 1 && active.length === 1) return [...first.sets[0]!];
      const candidates = new Set<CanonicalJob>();
      for (const bucket of first.sets) for (const job of bucket) candidates.add(job);
      for (let i = 1; i < active.length; i++) {
        const sets = active[i]!.sets;
        if (sets.length === 1) {
          const only = sets[0]!;
          for (const job of candidates) if (!only.has(job)) candidates.delete(job);
        } else {
          for (const job of candidates) {
            let hit = false;
            for (let j = 0; j < sets.length; j++) if (sets[j]!.has(job)) { hit = true; break; }
            if (!hit) candidates.delete(job);
          }
        }
        if (!candidates.size) return [];
      }
      return [...candidates];
    },
    fields(job, company, locations) {
      let values = preparedJobs.get(job.id);
      if (!values) { values = normalizedJob(rawJobs?.get(job.id) ?? job, job); preparedJobs.set(job.id, values); }
      let companyValue = preparedCompanies.get(company.id);
      if (companyValue === undefined) { companyValue = normalized(companyText, rawCompanies.get(company.id)!, company.names.join(" ")); preparedCompanies.set(company.id, companyValue); }
      const locationValues = locations.map(location => {
        let value = preparedLocations.get(location.id);
        if (value === undefined) {
          value = normalized(locationText, rawLocations.get(location.id)!, [location.raw, location.countryCode, location.region, location.city].filter(Boolean).join(" "));
          preparedLocations.set(location.id, value);
        }
        return value;
      });
      return [
        { field: "title", weight: 5, value: values.title },
        { field: "company", weight: 4, value: companyValue },
        { field: "role", weight: 3, value: values.role },
        { field: "location", weight: 2, value: locationValues.filter(Boolean).join(" ") },
        { field: "description", weight: 1, value: values.description },
      ];
    },
    foreignSignals(job) {
      let value = preparedSignals.get(job.id);
      if (!value) {
        const raw = rawJobs?.get(job.id) ?? job;
        const previous = jobSignals.get(raw);
        if (previous && previous.title === job.title.value && previous.description === job.description) {
          value = previous.value;
        } else {
          value = extractForeignDecisionSignals({ title: job.title.value, description: job.description });
          jobSignals.set(raw, { title: job.title.value, description: job.description, value });
        }
        preparedSignals.set(job.id, value);
      }
      return value;
    },
  };
  return { search: (query, options = {}) => executeJobQuery(input, query, options, context) };
}
