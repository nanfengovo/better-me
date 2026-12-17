import type { AtlasDataset } from "@better-me/opportunities";
import type { ReviewedCardCompanyConflict } from "@better-me/source-adapters/browser-contracts";
import type { LiveBatchSearchReceipt } from "../../lib/platform-search-client";
import type { ChinaRegionSelection } from "./china-regions";
import { harvestProviderIntervention } from "./harvest-checkpoint";
import { groupLiveCardsForReviewedImport } from "./live-platform-import-utils";
import type { createAtlasSourceClient } from "./service-client";

export type LivePlatformImportSummary = {
  snapshot?: AtlasDataset;
  confirmedJobIds?: readonly string[];
  importedPlatforms: string[];
  importFailures: Array<{
    platform: string;
    pageUrl: string;
    cards: number;
    error: string;
    conflict?: ReviewedCardCompanyConflict;
  }>;
  loginRequiredPlatforms: string[];
  verificationRequiredPlatforms: string[];
  totalCardsFetched: number;
  totalAdded: number;
  totalUpdated: number;
  failedQueryTerms?: number;
  skippedStaleCards?: number;
  locationsConfirmed: number;
  officeAddressesConfirmed: number;
  companiesClassified: number;
  platformCoverage: Array<{
    provider: LiveBatchSearchReceipt["results"][number]["provider"];
    platform: string;
    status: LiveBatchSearchReceipt["results"][number]["status"];
    cardsCollected: number;
    coverage: LiveBatchSearchReceipt["results"][number]["coverage"];
    error?: string;
  }>;
};

export function companyConflictImportFailure(platform: string, conflict: ReviewedCardCompanyConflict): LivePlatformImportSummary["importFailures"][number] {
  return { platform, pageUrl: conflict.pageUrl, cards: 1, conflict,
    error: `公司归属冲突：${conflict.title}（${conflict.url}）；来源公司“${conflict.company}”，已有归属“${conflict.existingCompanyNames.join(" / ")}”。已隔离，未覆盖原岗位或公司；同批其他岗位继续处理。` };
}

export type SnapshotEnrichmentSummary = {
  snapshot: AtlasDataset;
  locationsConfirmed: number;
  officeAddressesConfirmed: number;
  companiesClassified: number;
};

/** Compatibility readback. Source-derived enrichment is persisted only by the job service. */
export async function enrichSnapshotCompaniesAndOffices(options: {
  client: ReturnType<typeof createAtlasSourceClient>;
  snapshot?: AtlasDataset;
  jobIds?: Iterable<string>;
  fallbackChinaSelection?: ChinaRegionSelection;
  enableWebSearch?: boolean;
  signal?: AbortSignal;
}): Promise<SnapshotEnrichmentSummary> {
  return { snapshot: options.snapshot ?? await options.client.snapshot({ signal: options.signal }),
    locationsConfirmed: 0, officeAddressesConfirmed: 0, companiesClassified: 0 };
}

export async function importAndConfirmLivePlatformResults(options: {
  client: ReturnType<typeof createAtlasSourceClient>;
  batchReceipt: LiveBatchSearchReceipt;
  fallbackChinaSelection?: ChinaRegionSelection;
  signal?: AbortSignal;
}): Promise<LivePlatformImportSummary> {
  const { client, batchReceipt, signal } = options;
  const importedPlatforms: string[] = [];
  const importFailures: LivePlatformImportSummary["importFailures"] = [];
  const loginRequiredPlatforms: string[] = [];
  const verificationRequiredPlatforms: string[] = [];
  let totalCardsFetched = 0;
  let totalAdded = 0;
  let totalUpdated = 0;
  let skippedStaleCards = 0;

  for (const res of batchReceipt.results) {
    const intervention = harvestProviderIntervention(res);
    if (intervention === "login_required") loginRequiredPlatforms.push(res.platform);
    else if (intervention === "verification_required") verificationRequiredPlatforms.push(res.platform);
    if (res.status === "ready" && res.cards.length > 0) {
      totalCardsFetched += res.cards.length;
    }
  }

  const readyProviders = batchReceipt.results.filter(
    (r) => r.status === "ready" && r.cards.length > 0,
  );
  if (readyProviders.length === 0) {
    return {
      importedPlatforms,
      importFailures,
      loginRequiredPlatforms,
      verificationRequiredPlatforms,
      totalCardsFetched,
      totalAdded,
      totalUpdated,
      locationsConfirmed: 0,
      officeAddressesConfirmed: 0,
      companiesClassified: 0,
      platformCoverage: batchReceipt.results.map((result) => ({
        provider: result.provider, platform: result.platform, status: result.status,
        cardsCollected: result.cards.length, coverage: result.coverage,
        ...(result.error ? { error: result.error } : {}),
      })),
    };
  }

  let snapshot = await client.snapshot({ signal });

  for (const providerResult of readyProviders) {
    if (signal?.aborted) break;
    let providerImportedCount = 0;
    const chunks = groupLiveCardsForReviewedImport(providerResult.cards, providerResult.provider);
    for (const { pageUrl, cards: chunk } of chunks) {
      if (signal?.aborted) break;
      try {
        const preview = await client.previewReviewedCards(
          {
            provider: providerResult.provider,
            pageUrl,
            capturedAt: batchReceipt.capturedAt,
            cards: chunk,
            expectedRevision: snapshot.revision,
          },
          { signal },
        );
        const receipt = await client.importReviewedCards(
          {
            provider: providerResult.provider,
            pageUrl,
            capturedAt: batchReceipt.capturedAt,
            cards: chunk,
            expectedRevision: preview.expectedRevision,
            previewFingerprint: preview.previewFingerprint,
            reviewed: true,
          },
          { signal, idempotencyKey: `live-batch-${crypto.randomUUID()}` },
        );
        snapshot = { ...snapshot, revision: receipt.revision };
        totalAdded += receipt.counts.newJobs;
        totalUpdated += receipt.counts.updatedJobs;
        const staleCards = receipt.skippedStaleCards?.length ?? 0;
        skippedStaleCards += staleCards;
        providerImportedCount += chunk.length - (receipt.conflicts?.length ?? 0) - staleCards;
        for (const conflict of receipt.conflicts ?? []) importFailures.push(companyConflictImportFailure(providerResult.platform, conflict));
      } catch (error) {
        importFailures.push({
          platform: providerResult.platform,
          pageUrl,
          cards: chunk.length,
          error: error instanceof Error ? error.message : "岗位卡片入库失败",
        });
        try {
          snapshot = await client.snapshot({ signal });
        } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
      }
    }
    if (providerImportedCount > 0) {
      importedPlatforms.push(`${providerResult.platform}(${providerImportedCount}岗)`);
    }
  }

  if (totalAdded > 0 || totalUpdated > 0) {
    snapshot = await client.snapshot({ signal });
  }

  return {
    snapshot,
    importedPlatforms,
    importFailures,
    loginRequiredPlatforms,
    verificationRequiredPlatforms,
    totalCardsFetched,
    totalAdded,
    totalUpdated,
    skippedStaleCards,
    locationsConfirmed: 0,
    officeAddressesConfirmed: 0,
    companiesClassified: 0,
    platformCoverage: batchReceipt.results.map((result) => ({
      provider: result.provider, platform: result.platform, status: result.status,
      cardsCollected: result.cards.length, coverage: result.coverage,
      ...(result.error ? { error: result.error } : {}),
    })),
  };
}
