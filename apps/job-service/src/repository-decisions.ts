import { randomUUID } from "node:crypto";
import {
  AtlasDatasetSchema, EntityIdSchema, MergeDecisionSchema, ReconciliationReceiptSchema, JobAliasEventSchema,
  ConfirmMergeInputSchema, RejectMergeInputSchema, RevokeMergeInputSchema, explainMergeCandidate,
  findMergeCandidates, projectReconciliation,
  LocationConfirmationDecisionSchema, LocationConfirmationPreviewSchema, LocationConfirmationReceiptSchema,
  PreviewLocationConfirmationInputSchema, ConfirmLocationInputSchema, RevokeLocationConfirmationInputSchema,
  applyLocationConfirmation, projectLocationConfirmations,
  applyOfficeAddressConfirmation, projectOfficeAddressConfirmations,
  OfficeAddressCandidatesInputSchema, OfficeAddressDecisionSchema, OfficeAddressPreviewSchema, OfficeAddressReceiptSchema,
  PreviewOfficeConfirmationInputSchema, ConfirmOfficeAddressInputSchema, RevokeOfficeAddressInputSchema,
  type OfficeAddressCandidatesInput, type OfficeAddressDecision, type OfficeAddressPreview, type OfficeAddressReceipt,
  type PreviewOfficeConfirmationInput, type ConfirmOfficeAddressInput, type RevokeOfficeAddressInput,
  type PreviewLocationConfirmationInput, type ConfirmLocationInput, type RevokeLocationConfirmationInput,
  type LocationConfirmationDecision, type LocationConfirmationPreview, type LocationConfirmationReceipt,
  type JobLocation, type MergeDecision, type ReconciliationReceipt, type ConfirmMergeInput,
  type OfficialRequisitionLink, type AtlasDataset,
} from "@better-me/opportunities";
import { DEFAULT_OWNER_ID, SyncRunSchema } from "./repository-schema.js";
import { resolveLocationArea } from "./location-catalog.js";
import type { OwnerReviewSlice, RepositoryStore } from "./repository-store.js";
import type { RepositoryReceipts } from "./repository-receipts.js";
import {
  RepositoryError, assertWriteVersion, checked, compareIds, json, ownerFor,
  projectPublicOfficeLocations, reconciliationSignature, signature, validateOptions,
  type OwnerFilterOptions, type ReconciliationWriteOptions,
} from "./repository-types.js";

export function createRepositoryDecisions(store: RepositoryStore, receipts: RepositoryReceipts) {
  const {
    prep, transaction, revision, now, read, baseSnapshot, rowOwnerId,
    decisions, locationDecisions, officeDecisions, projectOwnerDataset, canonicalProjection,
    sliceForOwner, saveAliases, advanceOwnerRevision, write, aliasId, sliceAliasId,
  } = store;
  const { receipt, saveReceipt, saveRun } = receipts;

  const ownerFromFilter = (filter?: OwnerFilterOptions) =>
    filter && (filter.ownerId !== undefined || filter.actorScope !== undefined)
      ? ownerFor(filter.actorScope, filter.ownerId)
      : DEFAULT_OWNER_ID;

  const sliceForJobs = (ownerId: string, ...jobs: string[]) => sliceForOwner({ seeds: { jobs }, ownerId });
  const locationSlice = (target: { jobId: string; locationId: string }, ownerId: string) =>
    sliceForOwner({ seeds: { jobs: [target.jobId], locations: [target.locationId] }, ownerId });

  function supersedeSources(dataset: AtlasDataset, jobIds: readonly string[], reason: string) {
    const jobIdSet = new Set(jobIds);
    const sources = new Set(dataset.listings.filter((listing) => listing.canonicalJobId && jobIdSet.has(listing.canonicalJobId)).map((listing) => listing.sourceId));
    const active = prep("SELECT document FROM runs WHERE status='running'").all() as Array<{ document: string }>;
    for (const row of active) {
      const run = checked(SyncRunSchema, JSON.parse(row.document));
      if (sources.has(run.sourceId)) saveRun({ ...run, status: "superseded", finishedAt: now(), summary: { partial: true, errorCode: reason } });
    }
  }

  function projectOwnerAliases(targetOwner: string): Array<{ jobId: string; canonicalJobId: string }> {
    const ownerFilter = { ownerId: targetOwner };
    const stored = read();
    const base = baseSnapshot(stored);
    return projectOwnerDataset(base, locationDecisions(ownerFilter), officeDecisions(ownerFilter), decisions(ownerFilter)).aliases;
  }

  function commitDecision(slice: OwnerReviewSlice, entry: MergeDecision, options: ReconciliationWriteOptions, tool: string, requestSignature: string): ReconciliationReceipt {
    const { current, base, merges: prior } = slice;
    const entryOwnerId = ownerFor(options.actorScope, options.ownerId);
    const revoked = entry.kind === "revoke" ? prior.find((decision) => decision.id === entry.targetDecisionId) : undefined;
    const affected = entry.kind === "merge" ? [entry.targetJobId, entry.sourceJobId] : revoked?.kind === "merge" ? [sliceAliasId(slice, revoked.targetJobId), sliceAliasId(slice, revoked.sourceJobId)].filter((id): id is string => Boolean(id)) : [];
    const projection = canonicalProjection(base, current, [...prior, entry], entry.at, slice.locations, slice.offices);
    projection.dataset.revision = entry.revision;
    prep("INSERT INTO merge_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(entry.id, entry.revision, json(entry), entryOwnerId);
    let aliases: Array<{ jobId: string; canonicalJobId: string }>;
    if (entryOwnerId === DEFAULT_OWNER_ID) {
      write(projection.dataset, false, new Set(current.jobs.map(job => job.id)));
      saveAliases(projection.aliases, entry.revision, entry.at, entry.id, true);
      if (affected.length) supersedeSources(current, affected, "reconciliation-changed");
      aliases = prep("SELECT job_id AS jobId,canonical_job_id AS canonicalJobId FROM job_aliases ORDER BY job_id").all() as Array<{ jobId: string; canonicalJobId: string }>;
    } else {
      advanceOwnerRevision(entry.revision);
      aliases = projectOwnerAliases(entryOwnerId);
    }
    const result = checked(ReconciliationReceiptSchema, { ok: true, revision: entry.revision, decision: entry, aliases });
    saveReceipt(options.actorScope, tool, options.idempotencyKey, requestSignature, result, options.ownerId);
    return result;
  }

  function locationTarget(slice: OwnerReviewSlice, jobId: string, locationId: string) {
    const { current, base } = slice;
    const canonicalJobId = sliceAliasId(slice, jobId);
    const job = current.jobs.find(value => value.id === canonicalJobId);
    const original = base.locations.find(value => value.id === locationId);
    if (!job || !original || !job.locationIds.includes(locationId)) throw new RepositoryError("not-found");
    if (!original.evidence.length) throw new RepositoryError("conflict");
    const owners = base.jobs.filter(value => value.locationIds.includes(locationId));
    const listings = base.listings.filter(value => value.locationIds?.includes(locationId));
    if (owners.length !== 1 || listings.length !== 1 || !owners[0]!.listingIds.includes(listings[0]!.id) || !job.listingIds.includes(listings[0]!.id)) throw new RepositoryError("conflict");
    if (original.evidence.some(ref => base.observations.find(value => value.id === ref.observationId)?.listingId !== listings[0]!.id)) throw new RepositoryError("conflict");
    return { base, original, owner: owners[0]!, listing: listings[0]!, job };
  }

  function prepareLocation(input: PreviewLocationConfirmationInput, slice: OwnerReviewSlice): { preview: LocationConfirmationPreview; target: ReturnType<typeof locationTarget>; area: Extract<LocationConfirmationDecision, { kind: "confirm" }>["area"] } {
    const { current } = slice;
    if (current.revision !== input.expectedRevision) throw new RepositoryError("stale-version");
    const target = locationTarget(slice, input.jobId, input.locationId);
    let area: Extract<LocationConfirmationDecision, { kind: "confirm" }>["area"];
    try { area = resolveLocationArea(input.proposal); } catch { throw new RepositoryError("invalid-data"); }
    const currentLocation = current.locations.find(value => value.id === input.locationId)!;
    const entry: Extract<LocationConfirmationDecision, { kind: "confirm" }> = { id: "location-preview", kind: "confirm", jobId: target.owner.id, listingId: target.listing.id, locationId: input.locationId, sourceLocation: target.original, area, actorScope: "preview", at: now(), revision: current.revision + 1, reason: input.reason };
    const preview = checked(LocationConfirmationPreviewSchema, {
      expectedRevision: current.revision, previewFingerprint: signature({ input, original: target.original, area }), jobId: input.jobId, locationId: input.locationId,
      original: target.original, current: currentLocation, proposed: applyLocationConfirmation(target.original, entry),
      ...(currentLocation.userResolution ? { activeDecisionId: currentLocation.userResolution.decisionId } : {}),
      warnings: [
        "这是本人确认的工作地区，原站地点原文及证据保持不变；不代表原站已核实该行政区域。",
        "本次不生成或沿用办公坐标。城市名称不是精确办公地址；地图参考点需另行明确选择。",
        ...(area.basis.kind === "china-catalog" ? ["省市区目录为2023年统计快照；分组、镇街及功能区按原目录保留，不声明为现行行政权威。"] : []),
      ],
    });
    return { preview, target, area };
  }

  function commitLocation(slice: OwnerReviewSlice, entry: LocationConfirmationDecision, options: ReconciliationWriteOptions, tool: string, requestSignature: string, requestedJobId: string): LocationConfirmationReceipt {
    const entries = [...slice.locations, entry];
    const { current } = slice;
    const entryOwnerId = ownerFor(options.actorScope, options.ownerId);
    const base = { ...slice.base, revision: entry.revision };
    const projection = canonicalProjection(base, current, slice.merges, entry.at, entries, slice.offices);
    projection.dataset.revision = entry.revision;
    prep("INSERT INTO location_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(entry.id, entry.revision, json(entry), entryOwnerId);
    if (entryOwnerId === DEFAULT_OWNER_ID) {
      write(projection.dataset, false, new Set(current.jobs.map(job => job.id)));
    } else {
      advanceOwnerRevision(entry.revision);
    }
    const location = projection.dataset.locations.find(value => value.id === entry.locationId)!;
    const result = checked(LocationConfirmationReceiptSchema, { ok: true, revision: entry.revision, jobId: requestedJobId, locationId: entry.locationId, decisionId: entry.id, ...(location.userResolution ? { activeDecisionId: location.userResolution.decisionId } : {}), location });
    saveReceipt(options.actorScope, tool, options.idempotencyKey, requestSignature, result, options.ownerId);
    return result;
  }

  function officeTarget(slice: OwnerReviewSlice, jobId: string, locationId: string) {
    const target = locationTarget(slice, jobId, locationId);
    const sourceLocation = projectLocationConfirmations(target.base, slice.locations).locations.find(value => value.id === locationId)!;
    if (sourceLocation.kind !== "office" || target.job.workMode === "remote") throw new RepositoryError("conflict");
    return { ...target, sourceLocation };
  }

  function prepareOffice(input: PreviewOfficeConfirmationInput, slice: OwnerReviewSlice) {
    const { current } = slice;
    if (current.revision !== input.expectedRevision) throw new RepositoryError("stale-version");
    const promotion = input.areaProposal && prepareLocation({
      jobId: input.jobId, locationId: input.locationId, expectedRevision: input.expectedRevision,
      proposal: input.areaProposal, reason: input.reason,
    }, slice);
    if (promotion) {
      const original = promotion.preview.current;
      if (original.kind !== "unknown" || promotion.target.job.workMode === "remote" ||
          original.verification === "conflicting" || original.coordinates ||
          promotion.area.countryCode !== input.proposal.countryCode ||
          (["countryCode", "region", "city", "district"] as const).some(key =>
            original[key] && original[key] !== promotion.area[key])) throw new RepositoryError("conflict");
    }
    const target = promotion
      ? { ...promotion.target, sourceLocation: promotion.preview.proposed }
      : officeTarget(slice, input.jobId, input.locationId);
    try { resolveLocationArea({ countryCode: input.proposal.countryCode, locationKind: "office", area: { kind: "manual-area" } }); } catch { throw new RepositoryError("invalid-data"); }
    const simple = (value: string | undefined) => value?.normalize("NFKC").replace(/\s/gu, "").toLowerCase();
    if ([target.sourceLocation.city, target.sourceLocation.region, target.sourceLocation.countryCode].some(value => value && simple(value) === simple(input.proposal.streetAddress))) throw new RepositoryError("invalid-data");
    const entry: Extract<OfficeAddressDecision, { kind: "confirm" }> = {
      id: "office-preview", kind: "confirm", jobId: target.owner.id, listingId: target.listing.id, locationId: input.locationId,
      sourceLocation: target.sourceLocation, proposal: input.proposal, actorScope: "preview", at: now(), revision: current.revision + 1, reason: input.reason,
    };
    let proposed: JobLocation;
    try { proposed = applyOfficeAddressConfirmation(target.sourceLocation, entry); } catch { throw new RepositoryError("invalid-data"); }
    const currentLocation = current.locations.find(value => value.id === input.locationId)!;
    // The projected area's preview timestamp is ephemeral. Bind the command to
    // the durable source, owning listing and resolved area instead.
    const previewFingerprint = promotion
      ? signature({ input, areaPreview: promotion.preview.previewFingerprint, currentLocation,
          ownerJobId: target.owner.id, listingId: target.listing.id })
      : signature({ input, sourceLocation: target.sourceLocation });
    const preview = checked(OfficeAddressPreviewSchema, {
      expectedRevision: current.revision, previewFingerprint, jobId: input.jobId,
      locationId: input.locationId, current: currentLocation, sourceLocation: target.sourceLocation, proposed,
      ...(currentLocation.officeResolution ? { activeDecisionId: currentLocation.officeResolution.decisionId } : {}),
      warnings: [
        ...(promotion ? ["工作地区和办公地址将一起保存，之后可以分别撤销。"] : []),
        "这是本人核对的具体街址与WGS84点，仍为待核实；不代表原站、地图provider或雇主认证办公地址。",
        "来源原文与证据保持不变。来源地点或有效地区确认变化后，本次办公位置不再自动采用；历史可撤销。",
        "楼宇、入口或园区点不代表具体楼层；离家直线距离仍为估算，不是通勤路线。",
      ],
    });
    return { preview, target, promotion };
  }

  function commitOffice(slice: OwnerReviewSlice, entry: Exclude<OfficeAddressDecision, { kind: "invalidate" }>, options: ReconciliationWriteOptions, tool: string, requestSignature: string, requestedJobId: string): OfficeAddressReceipt {
    options.throwIfCancelled?.();
    const { current } = slice;
    const entryOwnerId = ownerFor(options.actorScope, options.ownerId);
    const base = { ...slice.base, revision: entry.revision };
    const projection = canonicalProjection(base, current, slice.merges, entry.at, slice.locations, [...slice.offices, entry]);
    projection.dataset.revision = entry.revision;
    prep("INSERT INTO office_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(entry.id, entry.revision, json(entry), entryOwnerId);
    if (entryOwnerId === DEFAULT_OWNER_ID) {
      write(projection.dataset, false, new Set(current.jobs.map(job => job.id)));
    } else {
      advanceOwnerRevision(entry.revision);
    }
    const location = projection.dataset.locations.find(value => value.id === entry.locationId)!;
    const result = checked(OfficeAddressReceiptSchema, { ok: true, revision: entry.revision, jobId: requestedJobId, locationId: entry.locationId, decisionId: entry.id,
      ...(location.officeResolution ? { activeDecisionId: location.officeResolution.decisionId } : {}), location });
    saveReceipt(options.actorScope, tool, options.idempotencyKey, requestSignature, result, options.ownerId);
    return result;
  }

  return {
    async readOfficeAddressTarget(input: OfficeAddressCandidatesInput, filter?: OwnerFilterOptions) {
      const parsed = checked(OfficeAddressCandidatesInputSchema, input);
      const targetOwner = ownerFromFilter(filter);
      return transaction(() => {
        const slice = locationSlice(parsed, targetOwner), { current } = slice;
        if (current.revision !== parsed.expectedRevision) throw new RepositoryError("stale-version");
        const target = officeTarget(slice, parsed.jobId, parsed.locationId);
        return { revision: current.revision, jobId: parsed.jobId, locationId: parsed.locationId, sourceLocation: target.sourceLocation };
      });
    },
    async previewOfficeConfirmation(input: unknown, filter?: OwnerFilterOptions): Promise<OfficeAddressPreview> {
      const parsed = checked(PreviewOfficeConfirmationInputSchema, input);
      const targetOwner = ownerFromFilter(filter);
      return transaction(() => prepareOffice(parsed, locationSlice(parsed, targetOwner)).preview);
    },
    async findOfficeAddressReceipt(tool: "locations.confirm-office-address" | "locations.revoke-office-address", input: unknown, options: ReconciliationWriteOptions): Promise<OfficeAddressReceipt | undefined> {
      validateOptions(options);
      const parsed = tool === "locations.confirm-office-address" ? checked(ConfirmOfficeAddressInputSchema, input) : checked(RevokeOfficeAddressInputSchema, input);
      if (parsed.expectedRevision !== options.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      return transaction(() => { const saved = receipt<OfficeAddressReceipt>(options.actorScope, tool, options.idempotencyKey, requestSignature, options.ownerId); return saved ? checked(OfficeAddressReceiptSchema, saved) : undefined; });
    },
    async confirmOfficeAddress(input: ConfirmOfficeAddressInput, options: ReconciliationWriteOptions): Promise<OfficeAddressReceipt> {
      validateOptions(options); const parsed = checked(ConfirmOfficeAddressInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      const targetOwner = ownerFor(options.actorScope, options.ownerId);
      return transaction(() => {
        const cached = receipt<OfficeAddressReceipt>(options.actorScope, "locations.confirm-office-address", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(OfficeAddressReceiptSchema, cached);
        const slice = locationSlice(parsed, targetOwner), { current } = slice; assertWriteVersion(options, current);
        const { reviewed: _reviewed, previewFingerprint, ...previewInput } = parsed;
        const { preview, target, promotion } = prepareOffice(previewInput, slice);
        if (preview.previewFingerprint !== previewFingerprint) throw new RepositoryError("stale-version");
        const common = { kind: "confirm" as const, jobId: target.owner.id, listingId: target.listing.id, locationId: parsed.locationId,
          actorScope: options.actorScope, at: now(), reason: parsed.reason };
        // Separate revisions keep the existing ledgers replayable and independently
        // revocable. Only the final projection and one command receipt are published.
        let effective = slice, sourceLocation = target.sourceLocation;
        if (promotion) {
          const areaEntry: LocationConfirmationDecision = { ...common, id: `location-confirm_${randomUUID()}`,
            sourceLocation: target.original, area: promotion.area, revision: current.revision + 1 };
          sourceLocation = applyLocationConfirmation(target.original, areaEntry);
          effective = { ...slice, locations: [...slice.locations, areaEntry] };
          prep("INSERT INTO location_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)")
            .run(areaEntry.id, areaEntry.revision, json(areaEntry), targetOwner);
        }
        const entry: OfficeAddressDecision = { ...common, id: `office-confirm_${randomUUID()}`, sourceLocation,
          proposal: parsed.proposal, revision: current.revision + (promotion ? 2 : 1) };
        return commitOffice(effective, entry, options, "locations.confirm-office-address", requestSignature, parsed.jobId);
      });
    },
    async revokeOfficeAddress(input: RevokeOfficeAddressInput, options: ReconciliationWriteOptions): Promise<OfficeAddressReceipt> {
      validateOptions(options); const parsed = checked(RevokeOfficeAddressInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      const targetOwner = ownerFor(options.actorScope, options.ownerId);
      return transaction(() => {
        const cached = receipt<OfficeAddressReceipt>(options.actorScope, "locations.revoke-office-address", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(OfficeAddressReceiptSchema, cached);
        const slice = locationSlice(parsed, targetOwner), { current } = slice; assertWriteVersion(options, current);
        const entries = slice.offices;
        const target = entries.find(value => value.id === parsed.decisionId);
        if (!target) {
          const other = prep("SELECT document FROM office_decisions WHERE id=?").get(parsed.decisionId) as { document: string } | undefined;
          if (other) {
            const parsedOther = checked(OfficeAddressDecisionSchema, JSON.parse(other.document));
            if (parsedOther.kind === "confirm" && parsedOther.locationId === parsed.locationId) throw new RepositoryError("not-authorized");
          }
          throw new RepositoryError("not-found");
        }
        if (target.kind !== "confirm" || target.locationId !== parsed.locationId) throw new RepositoryError("not-found");
        if (target.actorScope !== options.actorScope || rowOwnerId("office_decisions", target.id, target.actorScope) !== targetOwner) throw new RepositoryError("not-authorized");
        const job = current.jobs.find(value => value.id === sliceAliasId(slice, parsed.jobId));
        if (!job?.listingIds.includes(target.listingId)) throw new RepositoryError("not-found");
        if (entries.some(value => value.kind === "revoke" && value.targetDecisionId === target.id)) throw new RepositoryError("conflict");
        const entry: OfficeAddressDecision = { id: `office-revoke_${randomUUID()}`, kind: "revoke", jobId: target.jobId, listingId: target.listingId, locationId: target.locationId,
          actorScope: options.actorScope, at: now(), revision: current.revision + 1, reason: parsed.reason, targetDecisionId: target.id,
          sourceLocation: projectLocationConfirmations(slice.base, slice.locations).locations.find(location => location.id === target.locationId)! };
        return commitOffice(slice, entry, options, "locations.revoke-office-address", requestSignature, parsed.jobId);
      });
    },
    async previewLocationConfirmation(input: unknown, filter?: OwnerFilterOptions): Promise<LocationConfirmationPreview> {
      const parsed = checked(PreviewLocationConfirmationInputSchema, input);
      const targetOwner = ownerFromFilter(filter);
      return transaction(() => prepareLocation(parsed, locationSlice(parsed, targetOwner)).preview);
    },
    async confirmLocation(input: ConfirmLocationInput, options: ReconciliationWriteOptions): Promise<LocationConfirmationReceipt> {
      validateOptions(options); const parsed = checked(ConfirmLocationInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      const targetOwner = ownerFor(options.actorScope, options.ownerId);
      return transaction(() => {
        const cached = receipt<LocationConfirmationReceipt>(options.actorScope, "locations.confirm", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(LocationConfirmationReceiptSchema, cached);
        const slice = locationSlice(parsed, targetOwner), { current } = slice; assertWriteVersion(options, current);
        const { reviewed: _reviewed, previewFingerprint, ...previewInput } = parsed;
        const { preview, target, area } = prepareLocation(previewInput, slice);
        if (preview.previewFingerprint !== previewFingerprint) throw new RepositoryError("stale-version");
        const entry: LocationConfirmationDecision = { id: `location-confirm_${randomUUID()}`, kind: "confirm", jobId: target.owner.id, listingId: target.listing.id, locationId: parsed.locationId, sourceLocation: target.original, area, actorScope: options.actorScope, at: now(), revision: current.revision + 1, reason: parsed.reason };
        return commitLocation(slice, entry, options, "locations.confirm", requestSignature, parsed.jobId);
      });
    },
    async revokeLocationConfirmation(input: RevokeLocationConfirmationInput, options: ReconciliationWriteOptions): Promise<LocationConfirmationReceipt> {
      validateOptions(options); const parsed = checked(RevokeLocationConfirmationInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      const targetOwner = ownerFor(options.actorScope, options.ownerId);
      return transaction(() => {
        const cached = receipt<LocationConfirmationReceipt>(options.actorScope, "locations.revoke-confirmation", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(LocationConfirmationReceiptSchema, cached);
        const slice = locationSlice(parsed, targetOwner), { current } = slice; assertWriteVersion(options, current);
        const entries = slice.locations;
        const target = entries.find(value => value.id === parsed.decisionId);
        if (!target) {
          const other = prep("SELECT document FROM location_decisions WHERE id=?").get(parsed.decisionId) as { document: string } | undefined;
          if (other) {
            const parsedOther = checked(LocationConfirmationDecisionSchema, JSON.parse(other.document));
            if (parsedOther.kind === "confirm" && parsedOther.locationId === parsed.locationId) throw new RepositoryError("not-authorized");
          }
          throw new RepositoryError("not-found");
        }
        if (target.kind !== "confirm" || target.locationId !== parsed.locationId) throw new RepositoryError("not-found");
        if (target.actorScope !== options.actorScope || rowOwnerId("location_decisions", target.id, target.actorScope) !== targetOwner) throw new RepositoryError("not-authorized");
        const job = current.jobs.find(value => value.id === sliceAliasId(slice, parsed.jobId));
        if (!job?.listingIds.includes(target.listingId)) throw new RepositoryError("not-found");
        if (entries.some(value => value.kind === "revoke" && value.targetDecisionId === target.id)) throw new RepositoryError("conflict");
        const entry: LocationConfirmationDecision = { id: `location-revoke_${randomUUID()}`, kind: "revoke", jobId: target.jobId, listingId: target.listingId, locationId: target.locationId, actorScope: options.actorScope, at: now(), revision: current.revision + 1, reason: parsed.reason, targetDecisionId: target.id,
          sourceLocation: slice.base.locations.find(location => location.id === target.locationId)! };
        return commitLocation(slice, entry, options, "locations.revoke-confirmation", requestSignature, parsed.jobId);
      });
    },
    async listMergeCandidates(options: { limit?: number; requisitionLinks?: readonly OfficialRequisitionLink[]; ownerId?: string; actorScope?: string } = {}) {
      const targetOwner = ownerFromFilter(options);
      const state = transaction(() => {
        const ownerFilter = { ownerId: targetOwner };
        const ownerDecisions = decisions(ownerFilter);
        if (targetOwner === DEFAULT_OWNER_ID) return { dataset: read(), decisions: ownerDecisions };
        const stored = read();
        const base = baseSnapshot(stored);
        const projected = projectOwnerDataset(base, locationDecisions(ownerFilter), officeDecisions(ownerFilter), ownerDecisions);
        return { dataset: checked(AtlasDatasetSchema, { ...projected.dataset, revision: stored.revision }), decisions: ownerDecisions };
      }, true);
      const revoked = new Set(state.decisions.filter((decision) => decision.kind === "revoke").map((decision) => decision.targetDecisionId));
      const rejected = new Set(state.decisions.filter((decision): decision is Extract<MergeDecision, { kind: "reject" }> => decision.kind === "reject" && !revoked.has(decision.id)).map((decision) => JSON.stringify([decision.leftJobId, decision.rightJobId].sort(compareIds))));
      return (await findMergeCandidates(state.dataset, options)).filter((candidate) => !rejected.has(JSON.stringify([candidate.leftJobId, candidate.rightJobId].sort(compareIds))));
    },
    async listMergeDecisions(filter?: OwnerFilterOptions): Promise<MergeDecision[]> { return transaction(() => decisions(filter), true); },
    async listLocationDecisions(filter?: OwnerFilterOptions): Promise<LocationConfirmationDecision[]> { return transaction(() => locationDecisions(filter), true); },
    async listOfficeDecisions(filter?: OwnerFilterOptions): Promise<OfficeAddressDecision[]> { return transaction(() => officeDecisions(filter), true); },
    async readReconciliationState(filter?: OwnerFilterOptions) {
      const targetOwner = ownerFromFilter(filter);
      return transaction(() => {
        const ownerFilter = { ownerId: targetOwner };
        const stored = read();
        const locEntries = locationDecisions(ownerFilter);
        const officeEntries = officeDecisions(ownerFilter);
        const mergeEntries = decisions(ownerFilter);
        const originDataset = projectPublicOfficeLocations(projectOfficeAddressConfirmations(projectLocationConfirmations(baseSnapshot(stored), locEntries), officeEntries), officeEntries);
        if (targetOwner === DEFAULT_OWNER_ID) {
          const dataset = projectPublicOfficeLocations(stored, officeEntries);
          return { dataset, originDataset, decisions: mergeEntries, aliases: (prep("SELECT job_id,canonical_job_id FROM job_aliases ORDER BY job_id").all() as Array<{ job_id: string; canonical_job_id: string }>).map(row => ({ jobId: row.job_id, canonicalJobId: row.canonical_job_id })) };
        }
        const projected = projectOwnerDataset(baseSnapshot(stored), locEntries, officeEntries, mergeEntries);
        const dataset = projectPublicOfficeLocations(checked(AtlasDatasetSchema, { ...projected.dataset, revision: stored.revision }), officeEntries);
        return { dataset, originDataset, decisions: mergeEntries, aliases: projected.aliases };
      }, true);
    },
    async findReconciliationReceipt(tool: "jobs.merge" | "jobs.reject-merge" | "jobs.revoke-merge", input: unknown, writeOptions: ReconciliationWriteOptions): Promise<ReconciliationReceipt | undefined> {
      validateOptions(writeOptions);
      const parsed = tool === "jobs.merge" ? checked(ConfirmMergeInputSchema, input) : tool === "jobs.reject-merge" ? checked(RejectMergeInputSchema, input) : checked(RevokeMergeInputSchema, input);
      return transaction(() => {
        const saved = receipt<ReconciliationReceipt>(writeOptions.actorScope, tool, writeOptions.idempotencyKey, reconciliationSignature(parsed, writeOptions), writeOptions.ownerId);
        return saved ? checked(ReconciliationReceiptSchema, saved) : undefined;
      });
    },
    async resolveJobId(jobId: string, options: { atRevision?: number; ownerId?: string; actorScope?: string } = {}) {
      checked(EntityIdSchema, jobId);
      if (options.atRevision !== undefined && (!Number.isSafeInteger(options.atRevision) || options.atRevision < 0)) throw new RepositoryError("invalid-data");
      const targetOwner = ownerFromFilter(options);
      return transaction(() => {
        if (targetOwner === DEFAULT_OWNER_ID) {
          const history = (prep("SELECT document FROM job_alias_history WHERE job_id=? ORDER BY revision,sequence").all(jobId) as Array<{ document: string }>).map((row) => checked(JobAliasEventSchema, JSON.parse(row.document)));
          const canonicalJobId = options.atRevision === undefined ? aliasId(jobId) : history.filter((event) => event.revision <= options.atRevision!).at(-1)?.canonicalJobId;
          if (!canonicalJobId) return undefined;
          return { requestedJobId: jobId, canonicalJobId, snapshotRevision: revision(), history };
        }
        const slice = sliceForOwner({ seeds: { jobs: [jobId] }, ownerId: targetOwner });
        if (!slice.base.jobs.some(job => job.id === jobId)) return undefined;
        const filteredMerges = options.atRevision === undefined ? slice.merges : slice.merges.filter(entry => entry.revision <= options.atRevision!);
        const projected = projectOwnerDataset(slice.base, slice.locations, slice.offices, filteredMerges);
        const canonicalJobId = projected.aliases.find(alias => alias.jobId === jobId)?.canonicalJobId;
        if (!canonicalJobId) return undefined;
        return { requestedJobId: jobId, canonicalJobId, snapshotRevision: revision(), history: [] };
      }, true);
    },
    async readReconciliationConflicts(jobId: string, filter?: OwnerFilterOptions) {
      checked(EntityIdSchema, jobId);
      const targetOwner = ownerFromFilter(filter);
      return transaction(() => {
        const current = read();
        const ownerDecisions = decisions({ ownerId: targetOwner });
        const projection = projectReconciliation(baseSnapshot(current), ownerDecisions);
        const canonicalJobId = targetOwner === DEFAULT_OWNER_ID
          ? aliasId(jobId)
          : projection.aliases.find(alias => alias.jobId === jobId)?.canonicalJobId;
        if (!canonicalJobId) throw new RepositoryError("not-found");
        return projection.conflicts.find((group) => group.canonicalJobId === canonicalJobId) ?? { canonicalJobId, summaryJobId: canonicalJobId, conflicts: [], decisionIds: [] };
      }, true);
    },
    async mergeJobs(input: ConfirmMergeInput, writeOptions: ReconciliationWriteOptions): Promise<ReconciliationReceipt> {
      validateOptions(writeOptions); const parsed = checked(ConfirmMergeInputSchema, input);
      const requestSignature = reconciliationSignature(parsed, writeOptions);
      const targetOwner = ownerFor(writeOptions.actorScope, writeOptions.ownerId);
      const state = transaction(() => {
        const cached = receipt<ReconciliationReceipt>(writeOptions.actorScope, "jobs.merge", writeOptions.idempotencyKey, requestSignature, writeOptions.ownerId);
        if (cached) return { cached: checked(ReconciliationReceiptSchema, cached) };
        const slice = sliceForJobs(targetOwner, parsed.targetJobId, parsed.sourceJobId), { current } = slice;
        assertWriteVersion(writeOptions, current);
        const targetJobId = sliceAliasId(slice, parsed.targetJobId); const sourceJobId = sliceAliasId(slice, parsed.sourceJobId);
        if (!targetJobId || !sourceJobId) throw new RepositoryError("not-found");
        if (targetJobId === sourceJobId) throw new RepositoryError("conflict");
        return { current, targetJobId, sourceJobId };
      });
      if (state.cached) return state.cached;
      const candidate = await explainMergeCandidate(state.current!, { leftJobId: state.targetJobId!, rightJobId: state.sourceJobId!, requisitionLinks: parsed.requisitionLinks });
      if (candidate.requiresCompanyConfirmation && !parsed.companyIdentityConfirmed) throw new RepositoryError("conflict");
      return transaction(() => {
        const cached = receipt<ReconciliationReceipt>(writeOptions.actorScope, "jobs.merge", writeOptions.idempotencyKey, requestSignature, writeOptions.ownerId);
        if (cached) return checked(ReconciliationReceiptSchema, cached);
        writeOptions.throwIfCancelled?.();
        const slice = sliceForJobs(targetOwner, parsed.targetJobId, parsed.sourceJobId), { current } = slice; assertWriteVersion(writeOptions, current);
        const entry: MergeDecision = { id: `merge_${randomUUID()}`, kind: "merge", at: now(), revision: current.revision + 1, actorScope: writeOptions.actorScope, reason: parsed.reason, targetJobId: state.targetJobId!, sourceJobId: state.sourceJobId!, companyIdentityConfirmed: parsed.companyIdentityConfirmed, candidate };
        return commitDecision(slice, entry, writeOptions, "jobs.merge", requestSignature);
      });
    },
    async rejectMerge(input: { leftJobId: string; rightJobId: string; reason: string }, writeOptions: ReconciliationWriteOptions): Promise<ReconciliationReceipt> {
      validateOptions(writeOptions); const parsed = checked(RejectMergeInputSchema, input);
      const requestSignature = reconciliationSignature(parsed, writeOptions);
      const targetOwner = ownerFor(writeOptions.actorScope, writeOptions.ownerId);
      const state = transaction(() => {
        const cached = receipt<ReconciliationReceipt>(writeOptions.actorScope, "jobs.reject-merge", writeOptions.idempotencyKey, requestSignature, writeOptions.ownerId);
        if (cached) return { cached: checked(ReconciliationReceiptSchema, cached) };
        const slice = sliceForJobs(targetOwner, parsed.leftJobId, parsed.rightJobId), { current } = slice;
        assertWriteVersion(writeOptions, current);
        const leftJobId = sliceAliasId(slice, parsed.leftJobId), rightJobId = sliceAliasId(slice, parsed.rightJobId);
        if (!leftJobId || !rightJobId) throw new RepositoryError("not-found");
        if (leftJobId === rightJobId) throw new RepositoryError("conflict");
        return { current, leftJobId, rightJobId };
      });
      if (state.cached) return state.cached;
      const candidate = await explainMergeCandidate(state.current!, { leftJobId: state.leftJobId!, rightJobId: state.rightJobId! });
      return transaction(() => {
        const cached = receipt<ReconciliationReceipt>(writeOptions.actorScope, "jobs.reject-merge", writeOptions.idempotencyKey, requestSignature, writeOptions.ownerId);
        if (cached) return checked(ReconciliationReceiptSchema, cached);
        writeOptions.throwIfCancelled?.();
        const slice = sliceForJobs(targetOwner, parsed.leftJobId, parsed.rightJobId), { current } = slice; assertWriteVersion(writeOptions, current);
        const entry: MergeDecision = { id: `merge-reject_${randomUUID()}`, kind: "reject", at: now(), revision: current.revision + 1, actorScope: writeOptions.actorScope, reason: parsed.reason, leftJobId: candidate.leftJobId, rightJobId: candidate.rightJobId, candidate };
        return commitDecision(slice, entry, writeOptions, "jobs.reject-merge", requestSignature);
      });
    },
    async revokeMerge(input: { decisionId: string; reason: string }, writeOptions: ReconciliationWriteOptions): Promise<ReconciliationReceipt> {
      validateOptions(writeOptions); const parsed = checked(RevokeMergeInputSchema, input);
      const requestSignature = reconciliationSignature(parsed, writeOptions);
      const targetOwner = ownerFor(writeOptions.actorScope, writeOptions.ownerId);
      return transaction(() => {
        const cached = receipt<ReconciliationReceipt>(writeOptions.actorScope, "jobs.revoke-merge", writeOptions.idempotencyKey, requestSignature, writeOptions.ownerId);
        if (cached) return checked(ReconciliationReceiptSchema, cached);
        writeOptions.throwIfCancelled?.();
        const row = prep("SELECT document FROM merge_decisions WHERE id=?").get(parsed.decisionId) as { document: string } | undefined;
        if (!row) throw new RepositoryError("not-found");
        const target = checked(MergeDecisionSchema, JSON.parse(row.document));
        if (target.actorScope !== writeOptions.actorScope || rowOwnerId("merge_decisions", target.id, target.actorScope) !== targetOwner) throw new RepositoryError("not-authorized");
        if (target.kind === "revoke") throw new RepositoryError("conflict");
        const slice = target.kind === "merge" ? sliceForJobs(targetOwner, target.targetJobId, target.sourceJobId) : sliceForJobs(targetOwner, target.leftJobId, target.rightJobId);
        const { current } = slice; assertWriteVersion(writeOptions, current);
        if (slice.merges.some(entry => entry.kind === "revoke" && entry.targetDecisionId === target.id)) throw new RepositoryError("conflict");
        const entry: MergeDecision = { id: `merge-revoke_${randomUUID()}`, kind: "revoke", at: now(), revision: current.revision + 1, actorScope: writeOptions.actorScope, reason: parsed.reason, targetDecisionId: target.id };
        return commitDecision(slice, entry, writeOptions, "jobs.revoke-merge", requestSignature);
      });
    },
  };
}
