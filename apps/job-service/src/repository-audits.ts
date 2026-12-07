import { randomUUID } from "node:crypto";
import {
  AtlasDatasetSchema, CompensationSchema, classifyCompany, normalizeCompensation, resolveCompanyColor,
  PreviewCompanyControllerOverrideInputSchema, ConfirmCompanyControllerOverrideInputSchema, RevokeCompanyControllerOverrideInputSchema,
  CompanyControllerOverridePreviewSchema, CompanyControllerOverrideReceiptSchema,
  PreviewCompensationAuditInputSchema, ConfirmCompensationAuditInputSchema, RevokeCompensationAuditInputSchema,
  CompensationAuditPreviewSchema, CompensationAuditReceiptSchema,
  type AtlasDataset, type Company, type CompanyManualOverride, type Compensation,
  type ConfirmCompanyControllerOverrideInput, type RevokeCompanyControllerOverrideInput,
  type CompanyControllerOverridePreview, type CompanyControllerOverrideReceipt,
  type ConfirmCompensationAuditInput, type RevokeCompensationAuditInput,
  type CompensationAuditPreview, type CompensationAuditReceipt,
} from "@better-me/opportunities";
import type { RepositoryStore } from "./repository-store.js";
import type { RepositoryReceipts } from "./repository-receipts.js";
import {
  RepositoryError, assertWriteVersion, checked, same, signature, validateOptions,
  type ReconciliationWriteOptions,
} from "./repository-types.js";

export function createRepositoryAudits(store: RepositoryStore, receipts: RepositoryReceipts) {
  const { transaction, now, projectionSlice, aliasId, write } = store;
  const { receipt, saveReceipt, activeCompensationAudit } = receipts;

  return {
    async previewCompanyControllerOverride(input: unknown): Promise<CompanyControllerOverridePreview> {
      const parsed = checked(PreviewCompanyControllerOverrideInputSchema, input);
      return transaction(() => {
        const { current } = projectionSlice.read({ seeds: { companies: [parsed.companyId] }, companyContext: true });
        if (current.revision !== parsed.expectedRevision) throw new RepositoryError("stale-version");
        const company = current.companies.find(c => c.id === parsed.companyId);
        if (!company) throw new RepositoryError("not-found");
        const obsIds = new Set(current.observations.map(o => o.id));
        if (parsed.proposal.evidence.some(ref => !obsIds.has(ref.observationId))) throw new RepositoryError("invalid-data");
        const proposedControllers = {
          value: parsed.proposal.controllers,
          evidence: parsed.proposal.evidence,
          method: "manual" as const,
          verification: "verified" as const,
          revision: company.ultimateControllers.revision + 1,
        };
        const simulatedOverride: CompanyManualOverride = {
          id: "ctrl-override-preview",
          field: "ultimateControllers",
          reason: parsed.proposal.reason,
          at: now(),
          actor: "preview",
          basedOnRevision: company.ultimateControllers.revision,
          value: proposedControllers,
        };
        const simulatedCompany: Company = {
          ...company,
          manualOverrides: [...company.manualOverrides, simulatedOverride],
        };
        const classification = classifyCompany(simulatedCompany);
        const colorMatch = resolveCompanyColor(simulatedCompany);
        const previewFingerprint = signature({ input: parsed, companyId: parsed.companyId, controllers: parsed.proposal.controllers });
        return checked(CompanyControllerOverridePreviewSchema, {
          companyId: parsed.companyId,
          previewFingerprint,
          proposedControllers,
          classification,
          colorMatch,
        });
      });
    },
    async confirmCompanyControllerOverride(input: ConfirmCompanyControllerOverrideInput, options: ReconciliationWriteOptions): Promise<CompanyControllerOverrideReceipt> {
      validateOptions(options);
      const parsed = checked(ConfirmCompanyControllerOverrideInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      return transaction(() => {
        const cached = receipt<CompanyControllerOverrideReceipt>(options.actorScope, "companies.confirm-controller-override", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(CompanyControllerOverrideReceiptSchema, cached);
        options.throwIfCancelled?.();
        const { current } = projectionSlice.read({ seeds: { companies: [parsed.companyId] }, companyContext: true });
        assertWriteVersion(options, current);
        const company = current.companies.find(c => c.id === parsed.companyId);
        if (!company) throw new RepositoryError("not-found");
        const obsIds = new Set(current.observations.map(o => o.id));
        if (parsed.proposal.evidence.some(ref => !obsIds.has(ref.observationId))) throw new RepositoryError("invalid-data");
        const previewInput = { companyId: parsed.companyId, expectedRevision: parsed.expectedRevision, proposal: parsed.proposal };
        const previewFingerprint = signature({ input: previewInput, companyId: parsed.companyId, controllers: parsed.proposal.controllers });
        if (previewFingerprint !== parsed.previewFingerprint) throw new RepositoryError("stale-version");
        const nextRevision = current.revision + 1;
        const decisionId = `ctrl-override_${randomUUID()}`;
        const override: CompanyManualOverride = {
          id: decisionId,
          field: "ultimateControllers",
          reason: parsed.proposal.reason,
          at: now(),
          actor: options.actorScope,
          basedOnRevision: company.ultimateControllers.revision,
          value: {
            value: parsed.proposal.controllers,
            evidence: parsed.proposal.evidence,
            method: "manual",
            verification: "verified",
            revision: company.ultimateControllers.revision + 1,
          },
        };
        const updatedCompany: Company = {
          ...company,
          manualOverrides: [...company.manualOverrides, override],
        };
        const nextDataset: AtlasDataset = {
          ...current,
          revision: nextRevision,
          companies: current.companies.map(c => c.id === company.id ? updatedCompany : c),
        };
        write(checked(AtlasDatasetSchema, nextDataset), false, new Set(current.jobs.map(job => job.id)));
        const classification = classifyCompany(updatedCompany);
        const colorMatch = resolveCompanyColor(updatedCompany);
        const result: CompanyControllerOverrideReceipt = {
          ok: true,
          revision: nextRevision,
          decisionId,
          activeDecisionId: decisionId,
          company: updatedCompany,
          classification,
          colorMatch,
        };
        saveReceipt(options.actorScope, "companies.confirm-controller-override", options.idempotencyKey, requestSignature, result, options.ownerId);
        return result;
      });
    },
    async revokeCompanyControllerOverride(input: RevokeCompanyControllerOverrideInput, options: ReconciliationWriteOptions): Promise<CompanyControllerOverrideReceipt> {
      validateOptions(options);
      const parsed = checked(RevokeCompanyControllerOverrideInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      return transaction(() => {
        const cached = receipt<CompanyControllerOverrideReceipt>(options.actorScope, "companies.revoke-controller-override", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(CompanyControllerOverrideReceiptSchema, cached);
        options.throwIfCancelled?.();
        const { current } = projectionSlice.read({ seeds: { companies: [parsed.companyId] }, companyContext: true });
        assertWriteVersion(options, current);
        const company = current.companies.find(c => c.id === parsed.companyId);
        if (!company) throw new RepositoryError("not-found");
        const targetOverride = company.manualOverrides.find(o => o.id === parsed.decisionId);
        if (!targetOverride) throw new RepositoryError("not-found");
        if (targetOverride.actor && targetOverride.actor !== options.actorScope) throw new RepositoryError("not-authorized");
        const nextRevision = current.revision + 1;
        const updatedCompany: Company = {
          ...company,
          manualOverrides: company.manualOverrides.filter(o => o.id !== parsed.decisionId),
        };
        const nextDataset: AtlasDataset = {
          ...current,
          revision: nextRevision,
          companies: current.companies.map(c => c.id === company.id ? updatedCompany : c),
        };
        write(checked(AtlasDatasetSchema, nextDataset), false, new Set(current.jobs.map(job => job.id)));
        const classification = classifyCompany(updatedCompany);
        const colorMatch = resolveCompanyColor(updatedCompany);
        const result: CompanyControllerOverrideReceipt = {
          ok: true,
          revision: nextRevision,
          decisionId: parsed.decisionId,
          company: updatedCompany,
          classification,
          colorMatch,
        };
        saveReceipt(options.actorScope, "companies.revoke-controller-override", options.idempotencyKey, requestSignature, result, options.ownerId);
        return result;
      });
    },
    async previewCompensationAudit(input: unknown): Promise<CompensationAuditPreview> {
      const parsed = checked(PreviewCompensationAuditInputSchema, input);
      return transaction(() => {
        const current = projectionSlice.read({ seeds: { jobs: [parsed.jobId] } }).current;
        if (current.revision !== parsed.expectedRevision) throw new RepositoryError("stale-version");
        const canonicalJobId = aliasId(parsed.jobId);
        const job = current.jobs.find(j => j.id === canonicalJobId);
        if (!job || !job.compensationIds.includes(parsed.compensationId)) throw new RepositoryError("not-found");
        const target = current.compensations.find(c => c.id === parsed.compensationId);
        if (!target) throw new RepositoryError("not-found");
        const obsIds = new Set(current.observations.filter(o => job.listingIds.includes(o.listingId)).map(o => o.id));
        if (parsed.proposal.evidence.some(ref => !obsIds.has(ref.observationId))) throw new RepositoryError("invalid-data");
        const proposed: Compensation = checked(CompensationSchema, {
          id: target.id,
          locationIds: target.locationIds,
          raw: target.raw,
          currency: parsed.proposal.currency,
          period: parsed.proposal.period,
          min: parsed.proposal.min,
          max: parsed.proposal.max,
          tax: parsed.proposal.tax,
          kind: parsed.proposal.kind,
          monthsPerYear: parsed.proposal.monthsPerYear,
          hoursPerYear: parsed.proposal.hoursPerYear,
          daysPerYear: parsed.proposal.daysPerYear,
          weeksPerYear: parsed.proposal.weeksPerYear,
          verification: "verified",
          evidence: parsed.proposal.evidence,
        });
        const normalized = normalizeCompensation(proposed);
        const previewFingerprint = signature({ input: parsed, target });
        return checked(CompensationAuditPreviewSchema, {
          jobId: parsed.jobId,
          compensationId: parsed.compensationId,
          previewFingerprint,
          proposed,
          normalized,
        });
      });
    },
    async confirmCompensationAudit(input: ConfirmCompensationAuditInput, options: ReconciliationWriteOptions): Promise<CompensationAuditReceipt> {
      validateOptions(options);
      const parsed = checked(ConfirmCompensationAuditInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      return transaction(() => {
        const cached = receipt<CompensationAuditReceipt>(options.actorScope, "compensations.confirm-audit", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(CompensationAuditReceiptSchema, cached);
        options.throwIfCancelled?.();
        const current = projectionSlice.read({ seeds: { jobs: [parsed.jobId] } }).current;
        assertWriteVersion(options, current);
        const canonicalJobId = aliasId(parsed.jobId);
        const job = current.jobs.find(j => j.id === canonicalJobId);
        if (!job || !job.compensationIds.includes(parsed.compensationId)) throw new RepositoryError("not-found");
        const target = current.compensations.find(c => c.id === parsed.compensationId);
        if (!target) throw new RepositoryError("not-found");
        const obsIds = new Set(current.observations.filter(o => job.listingIds.includes(o.listingId)).map(o => o.id));
        if (parsed.proposal.evidence.some(ref => !obsIds.has(ref.observationId))) throw new RepositoryError("invalid-data");
        const previewInput = { jobId: parsed.jobId, compensationId: parsed.compensationId, expectedRevision: parsed.expectedRevision, proposal: parsed.proposal };
        const previewFingerprint = signature({ input: previewInput, target });
        if (previewFingerprint !== parsed.previewFingerprint) throw new RepositoryError("stale-version");
        const nextRevision = current.revision + 1;
        const decisionId = `comp-audit_${randomUUID()}`;
        const updatedCompensation: Compensation = checked(CompensationSchema, {
          id: target.id,
          locationIds: target.locationIds,
          raw: target.raw,
          currency: parsed.proposal.currency,
          period: parsed.proposal.period,
          min: parsed.proposal.min,
          max: parsed.proposal.max,
          tax: parsed.proposal.tax,
          kind: parsed.proposal.kind,
          monthsPerYear: parsed.proposal.monthsPerYear,
          hoursPerYear: parsed.proposal.hoursPerYear,
          daysPerYear: parsed.proposal.daysPerYear,
          weeksPerYear: parsed.proposal.weeksPerYear,
          verification: "verified",
          evidence: parsed.proposal.evidence,
        });
        const normalized = normalizeCompensation(updatedCompensation);
        const nextDataset: AtlasDataset = {
          ...current,
          revision: nextRevision,
          compensations: current.compensations.map(c => c.id === target.id ? updatedCompensation : c),
        };
        write(checked(AtlasDatasetSchema, nextDataset), false, new Set(current.jobs.map(job => job.id)));
        const result: CompensationAuditReceipt = {
          ok: true,
          revision: nextRevision,
          decisionId,
          activeDecisionId: decisionId,
          previousCompensation: target,
          compensation: updatedCompensation,
          normalized,
        };
        saveReceipt(options.actorScope, "compensations.confirm-audit", options.idempotencyKey, requestSignature, result, options.ownerId);
        return result;
      });
    },
    async revokeCompensationAudit(input: RevokeCompensationAuditInput, options: ReconciliationWriteOptions): Promise<CompensationAuditReceipt> {
      validateOptions(options);
      const parsed = checked(RevokeCompensationAuditInputSchema, input);
      if (options.expectedRevision !== parsed.expectedRevision) throw new RepositoryError("invalid-data");
      const requestSignature = signature({ input: parsed });
      return transaction(() => {
        const cached = receipt<CompensationAuditReceipt>(options.actorScope, "compensations.revoke-audit", options.idempotencyKey, requestSignature, options.ownerId);
        if (cached) return checked(CompensationAuditReceiptSchema, cached);
        options.throwIfCancelled?.();
        const current = projectionSlice.read({ seeds: { jobs: [parsed.jobId] } }).current;
        assertWriteVersion(options, current);
        const canonicalJobId = aliasId(parsed.jobId);
        const job = current.jobs.find(j => j.id === canonicalJobId);
        if (!job || !job.compensationIds.includes(parsed.compensationId)) throw new RepositoryError("not-found");
        const target = current.compensations.find(c => c.id === parsed.compensationId);
        if (!target) throw new RepositoryError("not-found");
        const nextRevision = current.revision + 1;
        const latest = activeCompensationAudit(target.id);
        if (latest && latest.actorScope !== options.actorScope) throw new RepositoryError("not-authorized");
        const active = latest?.entry;
        if (!active || active.decisionId !== parsed.decisionId || !same(target, active.compensation)) throw new RepositoryError("conflict");
        const revertedCompensation = active.previousCompensation ?? checked(CompensationSchema, { ...target, verification: "unverified" });
        const normalized = normalizeCompensation(revertedCompensation);
        const nextDataset: AtlasDataset = {
          ...current,
          revision: nextRevision,
          compensations: current.compensations.map(c => c.id === target.id ? revertedCompensation : c),
        };
        write(checked(AtlasDatasetSchema, nextDataset), false, new Set(current.jobs.map(job => job.id)));
        const result: CompensationAuditReceipt = {
          ok: true,
          revision: nextRevision,
          decisionId: parsed.decisionId,
          compensation: revertedCompensation,
          normalized,
        };
        saveReceipt(options.actorScope, "compensations.revoke-audit", options.idempotencyKey, requestSignature, result, options.ownerId);
        return result;
      });
    },
  };
}
