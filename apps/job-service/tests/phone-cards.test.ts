import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createJobApplication } from "../src/application.js";
import { createJobHttpServer } from "../src/http.js";
import {
  PHONE_MIRROR_ENTRY_URLS,
  phoneCardRecordId,
  phoneCardsPage,
  phoneMirrorSource,
} from "../src/phone-cards.js";
import { openJobRepository } from "../src/repository.js";

const HASH_1 = createHash("sha256").update("phone-frame-boss-01").digest("hex");
const HASH_2 = createHash("sha256").update("phone-frame-boss-detail-01").digest("hex");
const HASH_LINKEDIN = createHash("sha256").update("phone-frame-linkedin-01").digest("hex");

test("phone-cards preview and import preserve honest phone-mirror provenance, parse domestic salary/location, upgrade excerpt to full JD, and enforce CAS + idempotency over HTTP", async () => {
  const at = "2026-11-29T09:20:00Z";
  const token = "synthetic-phone-cards-http-token-0123456789";
  const repository = openJobRepository(":memory:", { now: () => at });
  const app = createJobApplication({ repository, now: () => at, backgroundEnrichment: false });
  const server = createJobHttpServer({
    registry: app.registry,
    token,
    allowedOrigins: ["http://atlas-ui.invalid"],
    port: 0,
  });
  const { url } = await server.listen();

  async function postRaw(path: string, payload: unknown, idempotencyKey?: string) {
    return fetch(`${url}/api/v1/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "http://atlas-ui.invalid",
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(payload),
    });
  }

  async function request(path: string, payload?: unknown, idempotencyKey?: string) {
    const response =
      payload === undefined
        ? await fetch(`${url}/api/v1/${path}`, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              Origin: "http://atlas-ui.invalid",
            },
          })
        : await postRaw(path, payload, idempotencyKey);
    const result = (await response.json()) as { ok: boolean; value: any };
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    return result.value;
  }

  try {
    // 1. Verify reserved source metadata invariants across providers
    const bossSrc = phoneMirrorSource("boss");
    assert.equal(bossSrc.sourceId, "phone-mirror-boss");
    assert.equal(bossSrc.name, "BOSS直聘 · 手机镜像采集");
    assert.equal(bossSrc.adapterId, "phone-use-vision-ocr");
    assert.equal(bossSrc.enabled, false);
    assert.equal(bossSrc.status, "disabled");
    assert.equal(bossSrc.entryUrl, PHONE_MIRROR_ENTRY_URLS.boss);

    const teslaCard = {
      platform: "boss" as const,
      title: "自动化控制工程师，软件 (MJ012919)",
      company: "特斯拉 Tesla",
      salaryText: "20-40K",
      locationText: "上海 浦东新区 临港",
      experienceText: "3-5年",
      educationText: "本科",
      recruiterText: "崔女士·Recruiter",
      tags: ["PLC", "运动控制", "已上市"],
      cardText:
        "自动化控制工程师，软件 (MJ012919)\n20-40K\n特斯拉 Tesla 已上市 10000人以上\n3-5年 本科 PLC 运动控制\n崔女士·Recruiter 浦东新区 临港",
      screenshotHash: HASH_1,
      capturedAt: "2026-11-29T09:10:00Z",
    };

    const pddCard = {
      platform: "boss" as const,
      title: "仓库自动化专家",
      company: "拼多多集团-PDD",
      salaryText: "30-60K·18薪",
      locationText: "上海 长宁区",
      tags: ["AGV调度", "仓储物流"],
      cardText: "仓库自动化专家\n30-60K·18薪\n拼多多集团-PDD\n上海 长宁区",
      screenshotHash: HASH_1,
      capturedAt: at,
    };

    // 2. Preview does NOT mutate repository
    const previewInput = {
      provider: "boss" as const,
      capturedAt: at,
      expectedRevision: 0,
      cards: [teslaCard, pddCard],
    };
    const preview = await request("jobs/phone-cards/preview", previewInput);
    assert.equal((await repository.readSnapshot()).jobs.length, 0);
    assert.equal(preview.sourceId, "phone-mirror-boss");
    assert.equal(preview.completeness, "excerpt");
    assert.equal(preview.availability, "unknown");
    assert.equal(preview.cards.length, 2);
    assert.equal(preview.cards[0].url, PHONE_MIRROR_ENTRY_URLS.boss, "never fabricates a fake single-job URL");
    assert.equal(
      preview.cards[0].sourceRecordId,
      phoneCardRecordId("boss", teslaCard),
    );

    // 3. Reject missing reviewed:true or missing Idempotency-Key
    const unreviewedRes = await postRaw(
      "jobs/phone-cards/import",
      { ...previewInput, previewFingerprint: preview.previewFingerprint, reviewed: false },
      "phone-key-unreviewed",
    );
    assert.equal(unreviewedRes.status, 400);

    const missingKeyRes = await postRaw("jobs/phone-cards/import", {
      ...previewInput,
      previewFingerprint: preview.previewFingerprint,
      reviewed: true,
    });
    assert.equal(missingKeyRes.status, 400);

    // 4. Commit reviewed cards + verify idempotent replay
    const importCmd = {
      ...previewInput,
      previewFingerprint: preview.previewFingerprint,
      reviewed: true as const,
    };
    const receipt = await request("jobs/phone-cards/import", importCmd, "phone-import-key-1");
    assert.equal(receipt.counts.newJobs, 2);
    assert.deepEqual(
      await request("jobs/phone-cards/import", importCmd, "phone-import-key-1"),
      receipt,
      "replaying with same Idempotency-Key returns cached receipt without duplicating writes",
    );

    // 5. Verify searchable in Atlas & honest evidence selector
    const searchRes = await request("jobs/search", {
      search: { text: "特斯拉 自动化", mode: "fuzzy" },
      market: "global",
    });
    assert.equal(searchRes.totalJobs, 1);

    const detail = await request(`jobs/${preview.cards[0].jobId}`);
    assert.equal(detail.job.title.value, teslaCard.title);
    assert.equal(detail.company.names[0], "特斯拉 Tesla");
    assert.equal(detail.listings[0].canonicalUrl, PHONE_MIRROR_ENTRY_URLS.boss);
    assert.equal(detail.snapshots[0].completeness, "excerpt");
    assert.equal(detail.observations[0].availability, "unknown");
    assert.equal(detail.listings[0].recordLastSeenAt, teslaCard.capturedAt);
    assert.equal(detail.observations[0].fetchedAt, teslaCard.capturedAt);
    assert.equal(detail.snapshots[0].createdAt, teslaCard.capturedAt);
    assert.equal(detail.job.title.evidence[0].observedAt, teslaCard.capturedAt);
    assert.equal(detail.compensations[0].min, 20_000);
    assert.equal(detail.compensations[0].max, 40_000);
    assert.equal(
      detail.job.title.evidence[0].selector,
      `phone-vision-ocr:${HASH_1.slice(0, 12)}`,
    );

    // Check 18-month salary parsing on PDD card
    const pddDetail = await request(`jobs/${preview.cards[1].jobId}`);
    assert.equal(pddDetail.compensations[0].min, 30_000);
    assert.equal(pddDetail.compensations[0].max, 60_000);
    assert.equal(pddDetail.compensations[0].monthsPerYear, 18);

    // 6. Upgrade existing excerpt job with full detail JD (`jdText`) -> completeness upgrades to "detail"
    const fullJdCard = {
      ...teslaCard,
      jdText:
        "职位描述\n1. 负责超级工厂产线自动化软件与PLC控制逻辑研发；\n2. 参与设备视觉引导与运动控制调试。\n任职要求\n精通 IEC61131-3、C++ 或 C#，具备大型自动化产线落地经验。",
      screenshotHash: HASH_2,
      capturedAt: "2026-11-29T09:19:00Z",
    };
    const older = { ...fullJdCard, capturedAt: teslaCard.capturedAt, jdText: "上一次详情" };
    for (const cards of [[older, fullJdCard], [fullJdCard, older], [fullJdCard, { ...teslaCard, capturedAt: at }]]) {
      const page = phoneCardsPage({ provider: "boss", cards, capturedAt: at });
      assert.equal(page.records.length, 1);
      assert.equal(page.records[0]!.description, fullJdCard.jdText);
    }
    const upgradePreviewInput = {
      provider: "boss" as const,
      capturedAt: at,
      expectedRevision: receipt.revision,
      cards: [fullJdCard],
    };
    const upgradePreview = await request("jobs/phone-cards/preview", upgradePreviewInput);
    assert.equal(upgradePreview.completeness, "detail");
    assert.equal(upgradePreview.cards[0].existing, true);
    assert.equal(upgradePreview.cards[0].jobId, preview.cards[0].jobId);

    const upgradeReceipt = await request(
      "jobs/phone-cards/import",
      {
        ...upgradePreviewInput,
        previewFingerprint: upgradePreview.previewFingerprint,
        reviewed: true,
      },
      "phone-import-key-upgrade",
    );
    assert.equal(upgradeReceipt.counts.updatedJobs, 1);

    const upgradedDetail = await request(`jobs/${preview.cards[0].jobId}`);
    assert.ok(upgradedDetail.job.description.includes("负责超级工厂产线自动化软件"));
    const selectedSnap = upgradedDetail.snapshots.find(
      (s: { id: string }) => s.id === upgradedDetail.job.selectedSnapshotId,
    );
    assert.equal(selectedSnap.completeness, "detail");

    // 7. Also verify LinkedIn international card ingestion + provider mismatch rejection
    const badProviderRes = await postRaw("jobs/phone-cards/preview", {
      provider: "linkedin",
      capturedAt: at,
      expectedRevision: upgradeReceipt.revision,
      cards: [teslaCard], // platform: "boss" != provider: "linkedin"
    });
    assert.equal(badProviderRes.status, 400);

    const linkedInInput = {
      provider: "linkedin" as const,
      capturedAt: at,
      expectedRevision: upgradeReceipt.revision,
      cards: [
        {
          platform: "linkedin" as const,
          title: "Senior AI Systems Engineer",
          company: "Microsoft",
          locationText: "Shanghai, China (Hybrid)",
          salaryText: "$150K - $190K/yr",
          cardText: "Senior AI Systems Engineer\nMicrosoft\nShanghai, China (Hybrid)\n$150K - $190K/yr",
          screenshotHash: HASH_LINKEDIN,
          capturedAt: at,
        },
      ],
    };
    const liPreview = await request("jobs/phone-cards/preview", linkedInInput);
    assert.equal(liPreview.sourceId, "phone-mirror-linkedin");
    const liReceipt = await request(
      "jobs/phone-cards/import",
      { ...linkedInInput, previewFingerprint: liPreview.previewFingerprint, reviewed: true },
      "phone-import-linkedin-1",
    );
    assert.equal(liReceipt.counts.newJobs, 1);
    // An accepted Host selection can be re-previewed against a later index version
    // after a lost response. Changed card content must still conflict with the old key.
    const memoryInput = { ...previewInput, cards: [{ ...pddCard, title: "独立批次测试工程师" }], expectedRevision: (await repository.readSnapshot()).revision };
    const admit = { reviewed: true, collectionCommandId: HASH_2 };
    const prepare = await request("jobs/phone-cards/preview", memoryInput);
    const accepted = await request("jobs/phone-cards/import", { ...memoryInput, ...admit, previewFingerprint: prepare.previewFingerprint }, "memory-selection-1");
    assert.equal(accepted.revision, memoryInput.expectedRevision + 1);
    const retryInput = { ...memoryInput, expectedRevision: accepted.revision };
    const repreview = await request("jobs/phone-cards/preview", retryInput);
    const retry = { ...retryInput, ...admit, previewFingerprint: repreview.previewFingerprint };
    assert.deepEqual(await request("jobs/phone-cards/import", retry, "memory-selection-1"), accepted);
    assert.equal((await repository.readSnapshot()).revision, accepted.revision);
    const tampered = await postRaw("jobs/phone-cards/import", { ...retry, previewFingerprint: HASH_1 }, "memory-selection-1");
    assert.equal(tampered.status, 409);
    const different = { ...retryInput, cards: [pddCard] };
    const differentPreview = await request("jobs/phone-cards/preview", different);
    const conflict = await postRaw("jobs/phone-cards/import", {
      ...different, ...admit, previewFingerprint: differentPreview.previewFingerprint,
    }, "memory-selection-1");
    assert.equal(conflict.status, 409);
  } finally {
    await app.shutdown();
    await server.close();
    repository.close();
  }
});
