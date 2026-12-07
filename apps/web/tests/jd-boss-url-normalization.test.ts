import assert from "node:assert/strict";
import test from "node:test";
import { normalizeJobShare } from "../src/lib/jd-source";
import { extractJobLink } from "../src/lib/job-link";
import { autoExtractWithBrowser, detailIdentity, matchesJobUrl } from "../server/jd-extractor";

test("BOSS 直聘移动端短链与短路径通过生产规范化器正确解析与匹配", async () => {
  const mobileUrls = [
    {
      input: "https://m.zhipin.com/mpa/html/weijd/weijd-job/fb798685269e3fb10nN40tS8GFdZ?date8=20261022&sid=tosee_jd_2f369260e93318930nJy3t69EltV&openWeapp=1&fromSource=2",
      expectedId: "fb798685269e3fb10nN40tS8GFdZ",
    },
    {
      input: "http://m.zhipin.com/mpa/html/weijd/weijd-job/02d03c8563d57f3b0nN-09i7E1BZ",
      expectedId: "02d03c8563d57f3b0nN-09i7E1BZ",
    },
    {
      input: "m.zhipin.com/mpa/html/weijd/weijd-job/test_token_123/?fromSource=1",
      expectedId: "test_token_123",
    },
    {
      input: "https://www.zhipin.com/job_detail/fb798685269e3fb10nN40tS8GFdZ.html",
      expectedId: "fb798685269e3fb10nN40tS8GFdZ",
    },
  ];

  for (const { input, expectedId } of mobileUrls) {
    const normalized = normalizeJobShare(input);
    assert.equal(normalized.platform, "BOSS直聘");
    assert.ok(normalized.url.startsWith("https://"), `Expected HTTPS upgrade for ${input}`);
    const parsed = new URL(normalized.url);
    assert.equal(detailIdentity(parsed, normalized.platform), expectedId);
    const desktopUrl = `https://www.zhipin.com/job_detail/${expectedId}.html`;
    assert.equal(matchesJobUrl(desktopUrl, parsed, normalized.platform), true);
  }

  // Desktop short /job/ and /job_detail/ normalization in extractJobLink and autoExtractWithBrowser
  assert.equal(
    extractJobLink("https://www.zhipin.com/job/fb798685269e3fb10nN40tS8GFdZ"),
    "https://www.zhipin.com/job_detail/fb798685269e3fb10nN40tS8GFdZ.html",
  );
  assert.equal(
    extractJobLink("/job_detail/02d03c8563d57f3b0nN-09i7E1BZ"),
    "https://www.zhipin.com/job_detail/02d03c8563d57f3b0nN-09i7E1BZ.html",
  );

  const seenUrls: string[] = [];
  await autoExtractWithBrowser("https://www.zhipin.com/job/test_token_123", undefined, {
    async readOnce(_owner, url) {
      seenUrls.push(url);
      return { text: "synthetic jd", method: "test", url, platform: "BOSS直聘", provenance: { kind: "link", platform: "BOSS直聘", url, observedAt: "2026-12-07T00:00:00Z" } };
    },
  });
  assert.deepEqual(seenUrls, ["https://www.zhipin.com/job_detail/test_token_123.html"]);
});
