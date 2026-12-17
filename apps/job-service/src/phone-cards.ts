import { createHash } from "node:crypto";
import { z } from "zod";
import {
  CompletenessSchema,
  defineTool,
  deriveEntityId,
  EntityIdSchema,
  HttpUrlSchema,
  RevisionSchema,
  SourceDefinitionSchema,
  TimestampSchema,
  ToolError,
  type SourceDefinition,
  type ToolHandlerContext,
} from "@better-me/opportunities";
import {
  parseDisclosedCardFields,
  REVIEWED_PLATFORM_NAMES,
  ReviewedCardCompanyConflictSchema,
  ReviewedCardStaleEvidenceSchema,
  type SourceFieldEvidence,
  type SourceJobRecord,
  type SourcePage,
} from "@better-me/source-adapters";
import { projectSourcePage, sourceProjectionSelection } from "./projection.js";
import { type JobRepository, RepositoryError } from "./repository.js";
import { ImportReceiptSchema } from "./repository-schema.js";

const VERSION = 1;

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, stable(item)]),
    );
  }
  return value;
}

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), "Expected plain visible text.");

const visibleText = z
  .string()
  .trim()
  .min(1)
  .max(20_000)
  .refine(
    (value) => !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\n\r\t]/gu, "")),
    "Expected visible card text.",
  );

const readableJdText = z
  .string()
  .trim()
  .min(1)
  .max(200_000)
  .refine(
    (value) => !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\n\r\t]/gu, "")),
    "Expected readable job detail text.",
  );

const normalized = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim();

const WARNINGS = [
  "手机镜像 OCR 采集的职位卡片或详情文本由用户本地核对入库，不代表平台授权接口或在招核实结论。",
  "移动端原生卡片不含单职位公开网页 URL；来源链接统一保留该平台官方搜索入口，绝不伪造职位详情链接。",
  "位置与薪资保留屏幕可见原文及截图 SHA-256 证据指纹；未提供的字段保持未知，未自动推断精确办公坐标或企业控股关系。",
] as const;

export const PhonePlatformSchema = z.enum([
  "boss",
  "51job",
  "liepin",
  "linkedin",
  "zhaopin",
]);
export type PhonePlatform = z.infer<typeof PhonePlatformSchema>;

export const PHONE_MIRROR_ENTRY_URLS: Readonly<Record<PhonePlatform, string>> = {
  boss: "https://www.zhipin.com/web/geek/job",
  "51job": "https://we.51job.com/pc/search",
  liepin: "https://www.liepin.com/zhaopin/",
  linkedin: "https://www.linkedin.com/jobs/search",
  zhaopin: "https://www.zhaopin.com/jobs/?jl=489&kw=",
};

export const PhoneCapturedCardSchema = z
  .object({
    platform: PhonePlatformSchema,
    hostJobId: z.string().regex(/^phone-job-[a-f0-9]{16}$/).optional(),
    title: text(500),
    company: text(500),
    salaryText: text(1000).optional(),
    locationText: text(1000).optional(),
    experienceText: text(500).optional(),
    educationText: text(500).optional(),
    recruiterText: text(500).optional(),
    tags: z.array(text(200)).max(50).optional(),
    cardText: visibleText,
    jdText: readableJdText.optional(),
    screenshotHash: z.string().regex(/^[a-f0-9]{64}$/),
    capturedAt: TimestampSchema,
  })
  .strict();
export type PhoneCapturedCard = z.infer<typeof PhoneCapturedCardSchema>;

const captureShape = {
  provider: PhonePlatformSchema,
  capturedAt: TimestampSchema,
  expectedRevision: RevisionSchema,
  cards: z.array(PhoneCapturedCardSchema).min(1).max(50),
};

function validatePhoneCapture(
  capture: { provider: PhonePlatform; cards: readonly PhoneCapturedCard[] },
  context: z.RefinementCtx,
): void {
  capture.cards.forEach((card, index) => {
    if (card.platform !== capture.provider) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cards", index, "platform"],
        message: "Provider and card platform must agree.",
      });
    }
  });
}

export const PreviewPhoneCardsInputSchema = z
  .object(captureShape)
  .strict()
  .superRefine(validatePhoneCapture);
export type PreviewPhoneCardsInput = z.infer<typeof PreviewPhoneCardsInputSchema>;

export const ImportPhoneCardsInputSchema = z
  .object({
    ...captureShape,
    previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    reviewed: z.literal(true),
    collectionCommandId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict()
  .superRefine(validatePhoneCapture);
export type ImportPhoneCardsInput = z.infer<typeof ImportPhoneCardsInputSchema>;

export const PhoneCardsPreviewSchema = z
  .object({
    expectedRevision: RevisionSchema,
    previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    sourceId: EntityIdSchema,
    completeness: z.enum(["detail", "excerpt"]),
    availability: z.literal("unknown"),
    cards: z
      .array(
        z
          .object({
            jobId: EntityIdSchema,
            listingId: EntityIdSchema,
            sourceRecordId: text(500),
            url: HttpUrlSchema,
            title: text(500),
            company: text(500),
            locationText: text(1000).optional(),
            salaryText: text(1000).optional(),
            completeness: z.enum(["detail", "excerpt"]),
            screenshotHash: z.string().regex(/^[a-f0-9]{64}$/),
            existing: z.boolean(),
          })
          .strict(),
      )
      .max(50),
    conflicts: z.array(ReviewedCardCompanyConflictSchema).min(1).max(50).optional(),
    skippedStaleCards: z.array(ReviewedCardStaleEvidenceSchema).min(1).max(50).optional(),
    warnings: z.array(text(2000)).min(1).max(20),
  })
  .strict()
  .refine((value) => {
    const total =
      value.cards.length +
      (value.conflicts?.length ?? 0) +
      (value.skippedStaleCards?.length ?? 0);
    return total >= 1 && total <= 50;
  });
export type PhoneCardsPreview = z.infer<typeof PhoneCardsPreviewSchema>;

type PhoneCardIdentity = Pick<PhoneCapturedCard, "title" | "company" | "locationText" | "hostJobId">;

// Ordinary rows must still resolve to the existing listing and import receipt.
// The Host may also retain the original ID after filling in a cropped location.
function variantId(provider: PhonePlatform, card: PhoneCardIdentity): string | undefined {
  if (!card.hostJobId) return;
  const part = (s: string) => s.replace(/[\u200B-\u200D\uFEFF]/gu, "").replace(/\s+/gu, " ").trim().normalize("NFKC").toLowerCase();
  const stem = `${provider}|${part(card.title)}|${part(card.company)}|`;
  const ordinary = (place: string) => "phone-job-" + createHash("sha256").update(stem + place).digest("hex").slice(0, 16);
  if (card.hostJobId === ordinary(part(card.locationText ?? "")) || card.hostJobId === ordinary("")) return;
  return card.hostJobId;
}

export function phoneCardRecordId(
  provider: PhonePlatform,
  card: PhoneCardIdentity,
): string {
  const key = `${normalized(card.title).toLowerCase()}|${normalized(card.company).toLowerCase()}|${normalized(card.locationText ?? "").toLowerCase()}`;
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 24);
  const variant = variantId(provider, card);
  return `phone:${provider}:${hash}` + (variant ? ":" + variant : "");
}

/** Metadata-only reserved source for local phone-mirror OCR captures; never performs background network crawling. */
export function phoneMirrorSource(provider: PhonePlatform): SourceDefinition {
  const platformName = REVIEWED_PLATFORM_NAMES[provider];
  const entryUrl = PHONE_MIRROR_ENTRY_URLS[provider];
  return SourceDefinitionSchema.parse({
    sourceId: `phone-mirror-${provider}`,
    name: `${platformName} · 手机镜像采集`,
    adapterId: "phone-use-vision-ocr",
    adapterVersion: String(VERSION),
    capabilities: [],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled: false,
    status: "disabled",
    entryUrl,
    remoteFilters: [],
    endpointPolicy: {
      allowedHosts: [],
      allowedPathPrefixes: [],
      requireHttps: true,
      allowRedirects: false,
      maxRedirects: 0,
    },
    attribution: {
      label: platformName,
      homepageUrl: entryUrl,
      usage: "metadata",
      requiresAttribution: true,
      notes:
        "用户通过本机手机镜像与本地视觉 OCR 采集并核对的职位摘要或详情文本；非平台授权接口，不含伪造详情链接，不认证在招状态。",
    },
    refreshPolicy: {
      mode: "manual",
      minIntervalSeconds: 0,
      maxRecords: 50,
      maxPages: 1,
      requestsPerMinute: 1,
    },
  });
}

function deduplicateCapturedCards(
  provider: PhonePlatform,
  cards: readonly PhoneCapturedCard[],
): PhoneCapturedCard[] {
  const byId = new Map<string, PhoneCapturedCard>();
  for (const original of cards) {
    let card = original;
    let id = phoneCardRecordId(provider, card);
    const prior = byId.get(id);
    // Older clients omitted Host IDs. Two conflicting salaries visible on the
    // same screen are not a newer observation of the same posting.
    if (prior && prior.screenshotHash === card.screenshotHash && prior.capturedAt === card.capturedAt &&
        prior.salaryText && card.salaryText && payKey(prior.salaryText) !== payKey(card.salaryText)) {
      card = { ...card, hostJobId: salaryCandidates(provider, card).sibling };
      id = phoneCardRecordId(provider, card);
    }
    const existing = byId.get(id);
    const detail = Boolean(card.jdText?.trim());
    const priorDetail = Boolean(existing?.jdText?.trim());
    if (!existing || (detail && !priorDetail) ||
        (detail === priorDetail && Date.parse(card.capturedAt) > Date.parse(existing.capturedAt))) {
      byId.set(id, card);
    }
  }
  return [...byId.values()];
}

// A new OCR session can give either salary the ordinary Host ID. Pin the
// original listing to its saved pay, then resolve siblings by disclosed pay
// even if the current frame shows only one of the offers.
const payKey = (salary: string) => normalized(salary).toLowerCase().replace(/\s+/gu, "")
  .replace(/[–—~至]/gu, "-").replace(/k-(?=\d+(?:\.\d+)?k)/u, "-").replace(/[•*×x-](?=\d{1,2}薪$)/u, "·");

function salaryCandidates(provider: PhonePlatform, card: PhoneCapturedCard) {
  const base = phoneCardRecordId(provider, { ...card, hostJobId: undefined });
  const pay = card.salaryText && payKey(card.salaryText);
  const sibling = pay && "phone-job-" + digest([base, pay]).slice(0, 16);
  return { card, base, pay, sibling, variant: variantId(provider, card) };
}

function resolveSalaryVariants(
  candidates: ReturnType<typeof salaryCandidates>[],
  saved: ReadonlyMap<string, string>,
) {
  const primary = new Map(saved);
  const byPay = new Map<string, string | undefined>();
  for (const { base, pay, sibling, variant } of candidates) {
    if (!pay || !sibling) continue;
    const current = primary.get(base);
    if (!current || (!saved.has(base) && pay < current)) primary.set(base, pay);
    // Keep explicit Host variants for separate rows with the same pay.
    if (!byPay.has(sibling) || !variant) byPay.set(sibling, variant);
  }
  return candidates.map(({ card, base, pay, sibling, variant }) => {
    if (!pay || !sibling || byPay.get(sibling) !== variant) return card;
    if (variant && saved.get(base + ":" + variant) === pay) return card;
    return { ...card, hostJobId: primary.get(base) === pay ? undefined : sibling };
  });
}

export function phoneCardsPage(
  capture: Pick<PreviewPhoneCardsInput, "provider" | "capturedAt" | "cards">,
  options: { rawOnly?: boolean } = {},
): SourcePage {
  const parseDomestic =
    !options.rawOnly &&
    ["boss", "51job", "liepin", "zhaopin"].includes(capture.provider);
  const entryUrl = PHONE_MIRROR_ENTRY_URLS[capture.provider];
  const uniqueCards = deduplicateCapturedCards(capture.provider, capture.cards);

  const records: SourceJobRecord[] = uniqueCards.map((card) => {
    const sourceRecordId = phoneCardRecordId(capture.provider, card);
    const hasFullJd = Boolean(card.jdText?.trim());
    const description = hasFullJd ? card.jdText!.trim() : card.cardText;
    const completeness = CompletenessSchema.parse(hasFullJd ? "detail" : "excerpt");
    const selector = `phone-vision-ocr:${card.screenshotHash.slice(0, 12)}`;

    const evidence: SourceFieldEvidence[] = [
      { field: "title", selector, quote: card.title, sourceUrl: entryUrl },
      { field: "companyName", selector, quote: card.company, sourceUrl: entryUrl },
      ...(card.locationText
        ? [{ field: "locations", selector, quote: card.locationText, sourceUrl: entryUrl }]
        : []),
      ...(card.salaryText
        ? [{ field: "compensations", selector, quote: card.salaryText, sourceUrl: entryUrl }]
        : []),
      {
        field: "description",
        selector,
        quote: description.slice(0, 20_000),
        sourceUrl: entryUrl,
      },
    ];

    const linkedInWorkMode =
      card.locationText && /\bremote\b|远程/iu.test(card.locationText)
        ? ("remote" as const)
        : card.locationText && /\bhybrid\b|混合/iu.test(card.locationText)
          ? ("hybrid" as const)
          : ("unknown" as const);

    return {
      entityType: "job-posting",
      sourceRecordId,
      url: entryUrl,
      title: card.title,
      companyName: card.company,
      description,
      ...(parseDomestic
        ? parseDisclosedCardFields({
            title: card.title,
            ...(card.locationText ? { locationText: card.locationText } : {}),
            ...(card.salaryText ? { salaryText: card.salaryText } : {}),
          })
        : {
            locations: card.locationText ? [{ raw: card.locationText }] : [],
            compensations: card.salaryText
              ? [
                  {
                    raw: card.salaryText,
                    period: "unknown" as const,
                    tax: "unknown" as const,
                    kind: "unknown" as const,
                  },
                ]
              : [],
            workMode: options.rawOnly ? ("unknown" as const) : linkedInWorkMode,
            employmentType: "unknown" as const,
          }),
      remoteEligibleRegions: [],
      availability: "unknown",
      completeness,
      evidence,
      warnings: [...WARNINGS],
    };
  });

  return {
    records,
    observedAt: capture.capturedAt,
    coverage: {
      complete: false,
      partial: true,
      fetchedRecords: records.length,
      appliedFilters: [],
      ignoredFilters: [],
    },
    warnings: [...WARNINGS],
  };
}

const normalizePreviewInput = (input: PreviewPhoneCardsInput): PreviewPhoneCardsInput =>
  PreviewPhoneCardsInputSchema.parse({
    provider: input.provider,
    capturedAt: input.capturedAt,
    expectedRevision: input.expectedRevision,
    cards: input.cards.map(card => ({ ...card, hostJobId: variantId(input.provider, card) })),
  });

export const phoneCardsPreviewFingerprint = (input: PreviewPhoneCardsInput): string =>
  digest({ version: VERSION, input: normalizePreviewInput(input) });

export function createPhoneCardsTools(options: {
  repository: JobRepository;
  now?: () => string;
}) {
  const repository = options.repository;
  const now = options.now ?? (() => new Date().toISOString());

  function assertCaptureTime(capture: PreviewPhoneCardsInput) {
    const current = TimestampSchema.safeParse(now());
    if (!current.success) throw new ToolError("invalid-input");
    const maxAllowedMs = Date.parse(current.data) + 5 * 60_000;
    if (Date.parse(capture.capturedAt) > maxAllowedMs) {
      throw new ToolError("invalid-input");
    }
    for (const card of capture.cards) {
      if (Date.parse(card.capturedAt) > maxAllowedMs) {
        throw new ToolError("invalid-input");
      }
    }
  }

  async function prepare(input: PreviewPhoneCardsInput, context: ToolHandlerContext) {
    context.throwIfCancelled();
    assertCaptureTime(input);

    const source = phoneMirrorSource(input.provider);
    const entryUrl = PHONE_MIRROR_ENTRY_URLS[input.provider];
    const candidates = input.cards.map(card => salaryCandidates(input.provider, card));
    const selection = await sourceProjectionSelection(source, phoneCardsPage(input));
    // Limit reads to this batch's possible identities, including a sibling
    // that was not visible on the current screen.
    const ids = new Set(candidates.flatMap(({ base, sibling }) => sibling ? [base, base + ":" + sibling] : [base]));
    const alternatives = await Promise.all([...ids].map(id => deriveEntityId("listing", [source.sourceId, id])));
    const before = await repository.readProjectionSnapshot(
      { ...selection, listings: [...new Set([...(selection.listings ?? []), ...alternatives])] },
      undefined,
      { includeConfirmedLocations: true },
    );
    context.throwIfCancelled();

    if (before.revision !== input.expectedRevision) {
      throw new ToolError("stale-version");
    }

    const existingSource = before.sources.find((entry) => entry.sourceId === source.sourceId);
    if (existingSource && digest(existingSource) !== digest(source)) {
      throw new ToolError("source-changed");
    }

    const currentListings = new Map(
      before.listings
        .filter((entry) => entry.sourceId === source.sourceId)
        .map((entry) => [entry.sourceRecordId, entry]),
    );
    const payById = new Map(before.compensations.map(item => [item.id, payKey(item.raw)]));
    const saved = new Map<string, string>();
    for (const [id, listing] of currentListings) {
      const pay = listing.compensationIds?.map(key => payById.get(key)).find(Boolean);
      if (id && pay) saved.set(id, pay);
    }
    const uniqueCards = deduplicateCapturedCards(input.provider, resolveSalaryVariants(candidates, saved));
    const page = phoneCardsPage({ ...input, cards: uniqueCards });

    const skippedStaleCards = uniqueCards.flatMap((card) => {
      const recordId = phoneCardRecordId(input.provider, card);
      const latestObservedAt = currentListings.get(recordId)?.recordLastSeenAt;
      const effectiveAt = card.capturedAt || input.capturedAt;
      return latestObservedAt && Date.parse(latestObservedAt) > Date.parse(effectiveAt)
        ? [{ sourceRecordId: recordId, url: entryUrl, latestObservedAt }]
        : [];
    });

    const staleIds = new Set(skippedStaleCards.map((item) => item.sourceRecordId));
    const currentPage: SourcePage = {
      ...page,
      records: page.records.filter(
        (record) => !record.sourceRecordId || !staleIds.has(record.sourceRecordId),
      ),
    };
    const skipped = skippedStaleCards.length ? { skippedStaleCards } : {};
    const fingerprint = phoneCardsPreviewFingerprint(input);

    const captureFingerprint = digest({
      version: VERSION,
      provider: input.provider,
      capturedAt: input.capturedAt,
      hashes: uniqueCards.map((c) => c.screenshotHash),
      ...(uniqueCards.some(card => card.capturedAt !== input.capturedAt)
        ? { observedAt: uniqueCards.map(card => card.capturedAt) } : {}),
    });

    const rawRecords = new Map(
      phoneCardsPage({ ...input, cards: uniqueCards }, { rawOnly: true }).records.map(
        (record) => [record.sourceRecordId!, record],
      ),
    );

    const projection = await projectSourcePage(
      before,
      source,
      currentPage,
      `phone-cards:${captureFingerprint}`,
      {
        mode: "user-reviewed-browser",
        isolateCompanyConflicts: true,
        reviewedCardRawRecords: rawRecords,
        reviewedCardTimes: new Map(uniqueCards.map(card => [phoneCardRecordId(input.provider, card), card.capturedAt])),
        reviewedCardConfirmedLocations: new Set(before.confirmedLocationIds),
      },
    );
    context.throwIfCancelled();

    // Unverified city/district strings are not street-level office confirmations
    for (const location of projection.delta.locations) {
      location.kind = "unknown";
    }

    const rejected = new Set([
      ...staleIds,
      ...(projection.conflicts ?? []).map((conflict) => conflict.sourceRecordId),
    ]);

    const cards: PhoneCardsPreview["cards"] = uniqueCards
      .filter((card) => !rejected.has(phoneCardRecordId(input.provider, card)))
      .map((card) => {
        const recordId = phoneCardRecordId(input.provider, card);
        const listing =
          projection.delta.listings.find((entry) => entry.sourceRecordId === recordId) ??
          before.listings.find(
            (entry) => entry.sourceId === source.sourceId && entry.sourceRecordId === recordId,
          );
        if (!listing?.canonicalJobId) {
          throw new ToolError("invalid-output");
        }
        return {
          jobId: listing.canonicalJobId,
          listingId: listing.id,
          sourceRecordId: recordId,
          url: entryUrl,
          title: card.title,
          company: card.company,
          ...(card.locationText ? { locationText: card.locationText } : {}),
          ...(card.salaryText ? { salaryText: card.salaryText } : {}),
          completeness: card.jdText?.trim() ? ("detail" as const) : ("excerpt" as const),
          screenshotHash: card.screenshotHash,
          existing: before.listings.some((entry) => entry.id === listing.id),
        };
      });

    const batchCompleteness =
      cards.length > 0 && cards.every((c) => c.completeness === "detail")
        ? ("detail" as const)
        : ("excerpt" as const);

    const preview = PhoneCardsPreviewSchema.parse({
      expectedRevision: before.revision,
      previewFingerprint: fingerprint,
      sourceId: source.sourceId,
      completeness: batchCompleteness,
      availability: "unknown",
      cards,
      ...skipped,
      ...(projection.conflicts ? { conflicts: projection.conflicts } : {}),
      warnings: [...WARNINGS],
    });

    return { projection, preview, skipped };
  }

  function selectionFingerprint(input: ImportPhoneCardsInput) {
    if (phoneCardsPreviewFingerprint(input) !== input.previewFingerprint) throw new ToolError("stale-version");
    return input.collectionCommandId ? digest({ version: VERSION, command: input.collectionCommandId,
      provider: input.provider, capturedAt: input.capturedAt, cards: normalizePreviewInput(input).cards }) : undefined;
  }

  function importOptions(input: ImportPhoneCardsInput, context: ToolHandlerContext) {
    context.throwIfCancelled();
    if (!context.idempotencyKey) throw new ToolError("invalid-context");
    const fingerprint = selectionFingerprint(input);
    if (fingerprint) {
      // The accepted selection is immutable across re-preview. Still fence the actual write
      // against the previewed dataset revision, including a race inside the transaction.
      return {
        actorScope: context.actorScope,
        idempotencyKey: `phone-cards:${digest(context.idempotencyKey)}`,
        requestFingerprint: fingerprint,
        projectedRevision: input.expectedRevision,
      };
    }
    return {
      actorScope: context.actorScope,
      idempotencyKey: `phone-cards:${digest(context.idempotencyKey)}`,
      requestFingerprint: digest({ version: VERSION, input: { ...input, cards: normalizePreviewInput(input).cards } }),
      expectedRevision: input.expectedRevision,
    };
  }

  async function lookup(input: ImportPhoneCardsInput, context: ToolHandlerContext) {
    const receipt = await repository.findImportReceipt(importOptions(input, context));
    context.throwIfCancelled();
    return receipt;
  }

  return [
    defineTool({
      name: "jobs.preview-phone-cards",
      version: VERSION,
      effect: "read-index",
      description:
        "预览本机手机镜像 OCR 采集并经用户核对的五平台职位卡片与稳定岗位身份，不联网、不写索引、不伪造职位详情链接。",
      inputSchema: PreviewPhoneCardsInputSchema,
      outputSchema: PhoneCardsPreviewSchema,
      execute: async (input, context) => (await prepare(input, context)).preview,
    }),
    defineTool({
      name: "jobs.import-phone-cards",
      version: VERSION,
      effect: "local-write",
      description:
        "用户明确核对后将手机镜像 OCR 采集的五平台职位写入统一岗位索引；要求预览指纹、索引版本及持久幂等键，保留截图哈希证据。",
      inputSchema: ImportPhoneCardsInputSchema,
      outputSchema: ImportReceiptSchema,
      receiptFingerprint: selectionFingerprint,
      recoverInterrupted: lookup,
      execute: async (input, context) => {
        const write = importOptions(input, context);
        const cached = await lookup(input, context);
        if (cached) return cached;
        try {
          const { projection, skipped } = await prepare(normalizePreviewInput(input), context);
          context.throwIfCancelled();
          return await repository.importSnapshot(projection.delta, {
            ...write,
            ...skipped,
            ...(projection.conflicts ? { conflicts: projection.conflicts } : {}),
          });
        } catch (error) {
          if (
            !(error instanceof RepositoryError || error instanceof ToolError) ||
            error.code !== "stale-version"
          ) {
            throw error;
          }
          const committed = await lookup(input, context);
          if (!committed) throw error;
          return committed;
        }
      },
    }),
    defineTool({
      name: "jobs.lookup-phone-cards-receipt",
      version: VERSION,
      effect: "read-index",
      description:
        "只读核对手机镜像卡片提交的持久回执；绑定原执行身份、完整请求和幂等键，不写入或重新采集。",
      inputSchema: ImportPhoneCardsInputSchema,
      outputSchema: z.object({ receipt: ImportReceiptSchema.nullable() }).strict(),
      execute: async (input, context) => ({ receipt: (await lookup(input, context)) ?? null }),
    }),
  ] as const;
}
