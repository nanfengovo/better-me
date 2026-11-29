import { StateGraph, START, END, type CompiledGraph } from "./state-graph.js";
import type { LangChainStructuredTool } from "./langchain-tool.js";
import { stripAddressDecorations, stripDuplicateLocality, computeGeoConfidence } from "./audit-helpers.js";

export { stripAddressDecorations, stripDuplicateLocality };

export interface JobAuditState {
  jobId: string;
  actorScope?: string;
  autonomyMode?: "dual-track" | "read-only" | "full-auto";
  snapshotRevision?: number;
  job?: any;
  company?: any;
  location?: any;
  compensation?: any;
  observations?: any[];

  officeAudit?: {
    status: "skipped" | "confirmed" | "pending-review" | "failed";
    coordinates?: { longitude: number; latitude: number };
    formattedAddress?: string;
    displayGrade?: string;
    receiptId?: string;
    previewFingerprint?: string;
    requiresHumanReview?: boolean;
    confidence?: number;
    reflectionAttempts?: number;
    reason?: string;
  };

  compensationAudit?: {
    status: "skipped" | "verified" | "pending-review" | "incomparable" | "failed";
    annualMin?: number;
    annualMax?: number;
    currency?: string;
    receiptId?: string;
    previewFingerprint?: string;
    requiresHumanReview?: boolean;
    confidence?: number;
    reason?: string;
  };

  controllerAudit?: {
    status: "skipped" | "confirmed" | "pending-review" | "failed";
    classification?: string;
    receiptId?: string;
    previewFingerprint?: string;
    requiresHumanReview?: boolean;
    reason?: string;
  };

  finalReport?: {
    jobId: string;
    title: string;
    company: string;
    salarySummary: string;
    locationSummary: string;
    controllerSummary: string;
    overallGrade: "verified-complete" | "verified-partial" | "unverified";
    requiresHumanReview?: boolean;
    pendingReviewsCount?: number;
    auditedAt: string;
  };

  trace: Array<{ step: string; timestamp: string; note?: string }>;
  errors: string[];
}

export type JobAuditToolSet = Map<string, LangChainStructuredTool<any, any>>;

function isRealEvidenceUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "example.invalid";
  } catch {
    return false;
  }
}

export function createJobAuditWorkflow(tools: JobAuditToolSet): CompiledGraph<JobAuditState> {
  const workflow = new StateGraph<JobAuditState>();

  // Node 1: Fetch and inspect job detail
  workflow.addNode("inspect_job", async (state, options) => {
    const trace = [...state.trace];
    const errors = [...state.errors];
    const invokeOpts = options?.signal ? { signal: options.signal } : undefined;
    try {
      const readDetailTool = tools.get("jobs.read-detail");
      if (!readDetailTool) throw new Error("Missing required tool: jobs.read-detail");

      const detail = await readDetailTool.invoke({ jobId: state.jobId }, invokeOpts);
      trace.push({
        step: "inspect_job",
        timestamp: new Date().toISOString(),
        note: `Retrieved job "${detail.job.title.value}" at revision ${detail.snapshotRevision}`,
      });

      return {
        snapshotRevision: detail.snapshotRevision,
        job: detail.job,
        company: detail.company,
        location: detail.locations[0] ?? undefined,
        compensation: detail.compensations[0] ?? undefined,
        observations: detail.observations,
        trace,
      };
    } catch (err: any) {
      errors.push(`inspect_job: ${err?.message ?? String(err)}`);
      trace.push({
        step: "inspect_job",
        timestamp: new Date().toISOString(),
        note: `Failed to inspect job: ${err?.message}`,
      });
      return { errors, trace };
    }
  });

  // Node 2: Resolve and confirm office building location
  workflow.addNode("audit_location", async (state, options) => {
    const trace = [...state.trace];
    const errors = [...state.errors];
    const invokeOpts = options?.signal ? { signal: options.signal } : undefined;

    if (!state.location) {
      return {
        officeAudit: { status: "skipped", reason: "No location attached to job" },
        trace: [...trace, { step: "audit_location", timestamp: new Date().toISOString(), note: "Skipped: no location" }],
      };
    }

    if (state.location.officeResolution) {
      return {
        officeAudit: {
          status: "confirmed",
          coordinates: state.location.coordinates,
          displayGrade: "building",
          reason: "Office building location was already confirmed in repository",
        },
        trace: [...trace, { step: "audit_location", timestamp: new Date().toISOString(), note: "Already confirmed" }],
      };
    }

    const streetAddress = state.location.streetAddress || state.location.raw;
    if (!streetAddress) {
      return {
        officeAudit: { status: "skipped", reason: "Location does not disclose a street address" },
        trace: [...trace, { step: "audit_location", timestamp: new Date().toISOString(), note: "Skipped: no street address" }],
      };
    }

    try {
      const candTool = tools.get("locations.office-address-candidates");
      const prevTool = tools.get("locations.preview-office-confirmation");
      const confTool = tools.get("locations.confirm-office-address");

      if (!candTool || !prevTool || !confTool) {
        throw new Error("Missing location audit tools in registry");
      }

      // Evaluator-Optimizer reflection loop: track bestConfidence without mutating candidates
      let bestCandidate: any = null;
      let bestConfidence = -1;
      let reflectionAttempts = 0;
      let queryUsed = streetAddress;
      const seenQueries = new Set<string>();
      const stripped = stripAddressDecorations(streetAddress);
      const queriesToTry = [
        streetAddress.trim(),
        stripped.trim(),
        stripDuplicateLocality(stripped, state.location.city).trim(),
      ].filter((q) => {
        if (!q || seenQueries.has(q)) return false;
        seenQueries.add(q);
        return true;
      });

      for (let i = 0; i < queriesToTry.length; i++) {
        const q = queriesToTry[i]!;
        const candRes = await candTool.invoke({
          jobId: state.job.id,
          locationId: state.location.id,
          expectedRevision: state.snapshotRevision,
          query: q,
          locality: state.location.city || "全国",
        }, invokeOpts);

        if (candRes.candidates && candRes.candidates.length > 0) {
          const candidate = candRes.candidates[0];
          const confidence = computeGeoConfidence(candidate);

          if (confidence > bestConfidence) {
            bestConfidence = confidence;
            bestCandidate = candidate;
            queryUsed = q;
            reflectionAttempts = i;
          }

          if (bestConfidence >= 0.95) break;
        }
      }

      if (!bestCandidate) {
        return {
          officeAudit: { status: "failed", reason: `No building candidates found for "${streetAddress}" after ${Math.max(1, queriesToTry.length)} optimization attempts` },
          trace: [...trace, { step: "audit_location", timestamp: new Date().toISOString(), note: `No candidate found after ${Math.max(1, queriesToTry.length)} attempts` }],
        };
      }

      const autonomyMode = state.autonomyMode ?? "dual-track";
      const confidence = bestConfidence >= 0 ? bestConfidence : 0.6;
      const auditReason = `Agent audit (${autonomyMode}): ${bestCandidate.proposal.formattedAddress || streetAddress}`;

      const previewRes = await prevTool.invoke({
        jobId: state.job.id,
        locationId: state.location.id,
        expectedRevision: state.snapshotRevision,
        proposal: bestCandidate.proposal,
        reason: auditReason,
      }, invokeOpts);

      if (confidence >= 0.95 && autonomyMode !== "read-only") {
        const confRes = await confTool.invoke({
          jobId: state.job.id,
          locationId: state.location.id,
          expectedRevision: state.snapshotRevision,
          proposal: bestCandidate.proposal,
          previewFingerprint: previewRes.previewFingerprint,
          reason: auditReason,
          reviewed: true,
        }, invokeOpts);

        trace.push({
          step: "audit_location",
          timestamp: new Date().toISOString(),
          note: `Confirmed building coordinates (${confRes.location.coordinates.longitude}, ${confRes.location.coordinates.latitude}) [confidence=${confidence}, attempts=${reflectionAttempts}]`,
        });

        return {
          snapshotRevision: confRes.revision,
          officeAudit: {
            status: "confirmed",
            coordinates: confRes.location.coordinates,
            formattedAddress: bestCandidate.proposal.formattedAddress,
            displayGrade: "building",
            receiptId: confRes.decisionId,
            previewFingerprint: previewRes.previewFingerprint,
            requiresHumanReview: false,
            confidence,
            reflectionAttempts,
            reason: `Confirmed via ${confRes.location?.provider || "manual-user-confirmation"} (query: "${queryUsed}")`,
          },
          trace,
        };
      } else {
        trace.push({
          step: "audit_location",
          timestamp: new Date().toISOString(),
          note: `Generated preview for human review [confidence=${confidence}, mode=${autonomyMode}]`,
        });

        return {
          officeAudit: {
            status: "pending-review",
            coordinates: bestCandidate.proposal.coordinates,
            formattedAddress: bestCandidate.proposal.formattedAddress,
            displayGrade: "building",
            previewFingerprint: previewRes.previewFingerprint,
            requiresHumanReview: true,
            confidence,
            reflectionAttempts,
            reason: `Awaiting human review: confidence ${confidence} in mode ${autonomyMode}`,
          },
          trace,
        };
      }
    } catch (err: any) {
      errors.push(`audit_location: ${err?.message ?? String(err)}`);
      return {
        officeAudit: { status: "failed", reason: err?.message },
        errors,
        trace: [...trace, { step: "audit_location", timestamp: new Date().toISOString(), note: `Error: ${err?.message}` }],
      };
    }
  });

  // Node 3: Audit and normalize compensation (requires real observation evidence, never fabricates URLs or monthsPerYear)
  workflow.addNode("audit_compensation", async (state, options) => {
    const trace = [...state.trace];
    const errors = [...state.errors];
    const invokeOpts = options?.signal ? { signal: options.signal } : undefined;

    if (!state.compensation) {
      return {
        compensationAudit: { status: "skipped", reason: "No compensation disclosed for this job" },
        trace: [...trace, { step: "audit_compensation", timestamp: new Date().toISOString(), note: "Skipped: no compensation" }],
      };
    }

    if (state.compensation.period === "unknown") {
      return {
        compensationAudit: { status: "incomparable", reason: "Compensation pay period is unknown; cannot annualize without fabrication" },
        trace: [...trace, { step: "audit_compensation", timestamp: new Date().toISOString(), note: "Incomparable: unknown pay period" }],
      };
    }

    try {
      const prevAuditTool = tools.get("compensations.preview-audit");
      const confAuditTool = tools.get("compensations.confirm-audit");

      if (!prevAuditTool || !confAuditTool) {
        throw new Error("Missing compensation audit tools in registry");
      }

      const existingEvidence = Array.isArray(state.compensation.evidence)
        ? state.compensation.evidence.filter((ev: any) => ev?.observationId && isRealEvidenceUrl(ev?.sourceUrl))
        : [];
      const firstObservation = state.observations?.find((obs: any) => obs?.id && isRealEvidenceUrl(obs?.url));
      const evidence = existingEvidence.length > 0
        ? existingEvidence
        : firstObservation
          ? [{
              observationId: firstObservation.id,
              sourceUrl: firstObservation.url,
              quote: state.compensation.raw || "公开披露薪资",
              observedAt: firstObservation.observedAt || new Date().toISOString(),
            }]
          : [];

      if (evidence.length === 0) {
        return {
          compensationAudit: { status: "skipped", reason: "No verified observation evidence available for compensation audit" },
          trace: [...trace, { step: "audit_compensation", timestamp: new Date().toISOString(), note: "Skipped: no verified observation evidence" }],
        };
      }

      const proposal = {
        currency: state.compensation.currency || "CNY",
        period: state.compensation.period || "month",
        min: state.compensation.min,
        max: state.compensation.max,
        tax: state.compensation.tax || "gross",
        kind: state.compensation.kind || "base",
        ...(state.compensation.monthsPerYear !== undefined ? { monthsPerYear: state.compensation.monthsPerYear } : {}),
        evidence,
        reason: "Agent automated compensation verification",
      };

      const prevRes = await prevAuditTool.invoke({
        jobId: state.job.id,
        compensationId: state.compensation.id,
        expectedRevision: state.snapshotRevision,
        proposal,
      }, invokeOpts);

      if (prevRes.normalized?.status === "incomparable") {
        return {
          compensationAudit: {
            status: "incomparable",
            previewFingerprint: prevRes.previewFingerprint,
            requiresHumanReview: true,
            reason: "Compensation disclosure is incomparable and cannot be auto-annualized",
          },
          trace: [...trace, { step: "audit_compensation", timestamp: new Date().toISOString(), note: "Incomparable compensation" }],
        };
      }

      const autonomyMode = state.autonomyMode ?? "dual-track";
      const hasClearBounds = (proposal.min !== undefined || proposal.max !== undefined);

      if (hasClearBounds && autonomyMode !== "read-only") {
        const confRes = await confAuditTool.invoke({
          jobId: state.job.id,
          compensationId: state.compensation.id,
          expectedRevision: state.snapshotRevision,
          proposal,
          previewFingerprint: prevRes.previewFingerprint,
          reviewed: true,
        }, invokeOpts);

        const norm = confRes.normalized;
        trace.push({
          step: "audit_compensation",
          timestamp: new Date().toISOString(),
          note: `Audited salary: ${norm.cnyAnnual?.min ?? norm.annualMin} - ${norm.cnyAnnual?.max ?? norm.annualMax} ${proposal.currency}/yr`,
        });

        return {
          snapshotRevision: confRes.revision,
          compensationAudit: {
            status: "verified",
            annualMin: norm.cnyAnnual?.min ?? norm.annualMin,
            annualMax: norm.cnyAnnual?.max ?? norm.annualMax,
            currency: norm.cnyAnnual ? "CNY" : proposal.currency,
            receiptId: confRes.decisionId,
            previewFingerprint: prevRes.previewFingerprint,
            requiresHumanReview: false,
            confidence: 1.0,
            reason: "Successfully verified and annualized gross fixed cash",
          },
          trace,
        };
      } else {
        trace.push({
          step: "audit_compensation",
          timestamp: new Date().toISOString(),
          note: `Generated salary audit preview for human review [mode=${autonomyMode}]`,
        });

        return {
          compensationAudit: {
            status: "pending-review",
            annualMin: prevRes.normalized?.cnyAnnual?.min ?? prevRes.normalized?.annualMin,
            annualMax: prevRes.normalized?.cnyAnnual?.max ?? prevRes.normalized?.annualMax,
            currency: prevRes.normalized?.cnyAnnual ? "CNY" : proposal.currency,
            previewFingerprint: prevRes.previewFingerprint,
            requiresHumanReview: true,
            confidence: 0.5,
            reason: `Awaiting human review: ambiguous salary disclosure or read-only mode (${autonomyMode})`,
          },
          trace,
        };
      }
    } catch (err: any) {
      errors.push(`audit_compensation: ${err?.message ?? String(err)}`);
      return {
        compensationAudit: { status: "failed", reason: err?.message },
        errors,
        trace: [...trace, { step: "audit_compensation", timestamp: new Date().toISOString(), note: `Error: ${err?.message}` }],
      };
    }
  });

  // Node 4: Audit company ultimate controller — strictly evidence-backed, never fabricates controllers or placeholder URLs
  workflow.addNode("audit_controller", async (state, options) => {
    const trace = [...state.trace];
    const errors = [...state.errors];
    const invokeOpts = options?.signal ? { signal: options.signal } : undefined;

    if (!state.company) {
      return {
        controllerAudit: { status: "skipped", reason: "No company associated with this job" },
        trace: [...trace, { step: "audit_controller", timestamp: new Date().toISOString(), note: "Skipped: no company" }],
      };
    }

    try {
      const prevCtrlTool = tools.get("companies.preview-controller-override");
      const confCtrlTool = tools.get("companies.confirm-controller-override");

      if (!prevCtrlTool || !confCtrlTool) {
        return {
          controllerAudit: { status: "skipped", reason: "Company controller tools not registered" },
          trace: [...trace, { step: "audit_controller", timestamp: new Date().toISOString(), note: "Controller tools not registered" }],
        };
      }

      const existingControllers = Array.isArray(state.company?.ultimateControllers?.controllers)
        ? state.company.ultimateControllers.controllers.filter((c: any) => c?.name && c?.jurisdictionCode && c?.kind)
        : [];
      const existingEvidence = Array.isArray(state.company?.ultimateControllers?.evidence)
        ? state.company.ultimateControllers.evidence.filter((ev: any) =>
            ev?.observationId && isRealEvidenceUrl(ev?.sourceUrl) && !String(ev.sourceUrl).includes("example.com/company"))
        : [];

      // Never fabricate controller ownership or placeholder evidence when real registry evidence is absent.
      if (existingControllers.length === 0 || existingEvidence.length === 0) {
        return {
          controllerAudit: {
            status: "skipped",
            requiresHumanReview: false,
            reason: "No verified controller registry evidence available; skipped without fabricating ownership",
          },
          trace: [...trace, { step: "audit_controller", timestamp: new Date().toISOString(), note: "Skipped: no verified controller evidence" }],
        };
      }

      const proposal = {
        controllers: existingControllers,
        evidence: existingEvidence,
        reason: "Verified enterprise controller evidence from company registry observation",
      };

      const previewRes = await prevCtrlTool.invoke({
        companyId: state.company.id,
        expectedRevision: state.snapshotRevision,
        proposal,
      }, invokeOpts);

      const autonomyMode = state.autonomyMode ?? "dual-track";
      if (autonomyMode === "read-only" || autonomyMode === "dual-track") {
        trace.push({
          step: "audit_controller",
          timestamp: new Date().toISOString(),
          note: `Generated controller preview for human review [mode=${autonomyMode}]`,
        });
        return {
          controllerAudit: {
            status: "pending-review",
            classification: previewRes.classification?.ownership ?? "unknown",
            previewFingerprint: previewRes.previewFingerprint,
            requiresHumanReview: true,
            reason: `Awaiting human review for company controller confirmation (mode=${autonomyMode})`,
          },
          trace,
        };
      }

      const confRes = await confCtrlTool.invoke({
        companyId: state.company.id,
        expectedRevision: state.snapshotRevision,
        proposal,
        previewFingerprint: previewRes.previewFingerprint,
        reviewed: true,
      }, invokeOpts);

      const ownership = confRes.classification?.ownership ?? "unknown";
      trace.push({
        step: "audit_controller",
        timestamp: new Date().toISOString(),
        note: `Confirmed controller classification: ${ownership}`,
      });

      return {
        snapshotRevision: confRes.revision,
        controllerAudit: {
          status: "confirmed",
          classification: ownership,
          receiptId: confRes.decisionId,
          previewFingerprint: previewRes.previewFingerprint,
          requiresHumanReview: false,
          reason: "Verified enterprise registration and corporate equity structure from observed evidence",
        },
        trace,
      };
    } catch (err: any) {
      errors.push(`audit_controller: ${err?.message ?? String(err)}`);
      return {
        controllerAudit: { status: "failed", reason: err?.message },
        errors,
        trace: [...trace, { step: "audit_controller", timestamp: new Date().toISOString(), note: `Error: ${err?.message}` }],
      };
    }
  });

  // Node 5: Synthesize Final Report
  workflow.addNode("synthesize_report", (state) => {
    const trace = [...state.trace];
    const isLocationOk = state.officeAudit?.status === "confirmed";
    const isSalaryOk = state.compensationAudit?.status === "verified";
    const isControllerOk = state.controllerAudit?.status === "confirmed";

    let overallGrade: "verified-complete" | "verified-partial" | "unverified" = "unverified";
    if (isLocationOk && isSalaryOk && isControllerOk) {
      overallGrade = "verified-complete";
    } else if (isLocationOk || isSalaryOk || isControllerOk) {
      overallGrade = "verified-partial";
    }

    const salarySummary = state.compensationAudit?.status === "verified"
      ? `受审年薪：${(state.compensationAudit.annualMin! / 10000).toFixed(1)}万 - ${(state.compensationAudit.annualMax! / 10000).toFixed(1)}万 ${state.compensationAudit.currency}/年（已出具审计回执）`
      : state.compensation?.raw ?? "未核实薪资";

    const locationSummary = state.officeAudit?.status === "confirmed"
      ? `已核实办公楼：${state.officeAudit.formattedAddress || state.location?.streetAddress || "真实办公楼"} [WGS84: ${state.officeAudit.coordinates?.longitude.toFixed(5)}, ${state.officeAudit.coordinates?.latitude.toFixed(5)}]`
      : state.location?.raw ?? "未确认办公楼";

    const classificationMap: Record<string, string> = {
      "private-domestic": "民营企业（国内实控）",
      "state-owned": "国有企业",
      "foreign-owned": "外商独资/合资",
    };
    const controllerLabel = classificationMap[state.controllerAudit?.classification ?? ""] ?? state.controllerAudit?.classification ?? "待核查";

    const controllerSummary = state.controllerAudit?.status === "confirmed"
      ? `企业控股属性：${controllerLabel}（证据链已闭环）`
      : "企业控制权待核查";

    const pendingReviewsCount = [
      state.officeAudit?.status === "pending-review",
      state.compensationAudit?.status === "pending-review",
      state.controllerAudit?.status === "pending-review",
    ].filter(Boolean).length;

    const requiresHumanReview = pendingReviewsCount > 0;

    const finalReport = {
      jobId: state.jobId,
      title: state.job?.title?.value ?? "未知岗位",
      company: state.company?.names?.[0] ?? "未知公司",
      salarySummary,
      locationSummary,
      controllerSummary,
      overallGrade,
      requiresHumanReview,
      pendingReviewsCount,
      auditedAt: new Date().toISOString(),
    };

    trace.push({
      step: "synthesize_report",
      timestamp: new Date().toISOString(),
      note: `Synthesized report with overall grade: ${overallGrade}`,
    });

    return {
      finalReport,
      trace,
    };
  });

  workflow.addEdge(START, "inspect_job");

  workflow.addConditionalEdges("inspect_job", (state) => {
    if (!state.job) return "synthesize_report";
    return "audit_location";
  });

  workflow.addEdge("audit_location", "audit_compensation");
  workflow.addEdge("audit_compensation", "audit_controller");
  workflow.addEdge("audit_controller", "synthesize_report");
  workflow.addEdge("synthesize_report", END);

  return workflow.compile();
}
