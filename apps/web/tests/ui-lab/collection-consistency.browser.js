// Run only with playwright-cli run-code --filename on the dedicated fixture.
async page => {
  if (page.url() !== "http://127.0.0.1:5197/tests/ui-lab/collection-consistency.html") throw new Error("Requires the isolated temporary-SQLite fixture on port 5197");
  const check = (value, message) => { if (!value) throw new Error(message); };
  await page.setViewportSize({ width: 1440, height: 1100 });
  const errors = [], requests = [], imported = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", async response => {
    if (response.url().endsWith("/api/v1/jobs/reviewed-cards/import")) {
      const body = await response.json(); imported.push({ status: response.status(), ok: body.ok, counts: body.value?.counts });
    }
  });
  const platforms = { liepin: "猎聘", "51job": "51JOB", boss: "BOSS直聘", linkedin: "LinkedIn" };
  const pages = { liepin: "https://www.liepin.com/zhaopin/?key=C%23&city=020&dq=020", "51job": "https://we.51job.com/pc/search?keyword=C%23", boss: "https://www.zhipin.com/web/geek/job?query=C%23", linkedin: "https://www.linkedin.com/jobs/search?keywords=C%23&location=Shanghai" };
  const makeCard = (provider, url, title, locationText) => ({ platform: platforms[provider], url, title, company: "上海纯合成验收公司",
    ...(locationText ? { locationText } : {}), cardText: `${title} 上海纯合成验收公司 ${locationText ?? ""}`,
    evidence: { pageUrl: pages[provider], cardSelector: ".fixture-card", fields: [
      { field: "url", selector: "a", text: url }, { field: "title", selector: ".title", text: title },
      { field: "company", selector: ".company", text: "上海纯合成验收公司" },
      ...(locationText ? [{ field: "locationText", selector: ".location", text: locationText }] : []),
    ] } });
  await page.route("**/api/jd/search-session", async route => {
    const request = route.request().postDataJSON();
    if (request.action === "capabilities") {
      await route.fulfill({ json: { batch: "ready", dedicated: true } });
      return;
    }
    if (request.action === "harvest-visual-status") {
      await route.fulfill({ json: { configured: false, model: "gpt-6.1-sol", ocr: false, maxCalls: 4, maxOutputTokensPerCall: 1200 } });
      return;
    }
    check(request.action === "live-batch-search-stream", `Unexpected synthetic collection action: ${request.action}`);
    requests.push(request.input);
    const cards = {
      linkedin: [makeCard("linkedin", requests.length === 1
        ? "https://cn.linkedin.com/jobs/view/csharp-fixture-4483096821?trackingId=first"
        : "https://www.linkedin.com/jobs/view/different-slug-4483096821?trackingId=second", "C# LinkedIn 合成岗位", "Shanghai, China")],
      liepin: [makeCard("liepin", "https://www.liepin.com/job/9000000001.shtml", ".NET 合成工程师【上海-静安区】"),
        makeCard("liepin", "https://www.liepin.com/job/9000000002.shtml", "C# 合成深圳岗位", "深圳市南山区"),
        makeCard("liepin", "https://www.liepin.com/job/9000000003.shtml", "C# 合成未披露地点岗位")],
    };
    const results = (request.input.providers ?? Object.keys(platforms)).map(provider => ({
      provider, platform: platforms[provider], pageUrl: pages[provider], cards: cards[provider] ?? [],
      status: cards[provider]?.length ? "ready" : "empty", rawCardCount: cards[provider]?.length ?? 0, warnings: [],
      coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "exhausted", partial: false },
    }));
    const events = [...results.map(result => ({ type: "provider-result", result })),
      { type: "complete", capturedAt: "2026-10-31T00:00:00.000Z", providers: results.map(result => result.provider) }];
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") });
  });
  const detailReads = [];
  await page.route("**/api/jd/extract", async route => {
    const { input: url } = route.request().postDataJSON();
    detailReads.push(url);
    if (!url.includes("/9000000001.shtml")) {
      await route.fulfill({ status: 422, json: { error: "This synthetic detail has no published address." } });
      return;
    }
    const observedAt = new Date().toISOString();
    const raw = "上海市静安区验收合成路100号 2号楼";
    await route.fulfill({ json: { text: "隔离验收职位原文。工作职责和任职条件为合成文本。", method: "isolated-fixture",
      provenance: { kind: "link", platform: "猎聘", url, observedAt },
      detailLocations: { version: 2, provider: "liepin", url, capturedAt: observedAt, workMode: "unknown", locations: [
        { raw, streetAddress: raw, evidence: { kind: "visible-labelled-address", selector: "liepin-work-address[0]",
          quote: JSON.stringify({ selector: "liepin-work-address", label: "工作地址", text: raw }) } },
      ] } } });
  });
  // These stores belong solely to the fresh dedicated QA browser origin.
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.reload();
  await page.getByRole("button", { name: "采集新岗位", exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector(".atlas-map-footer")?.textContent.includes("22"));
  const mapToolbar = page.locator("details.atlas-view-fold");
  if (!await mapToolbar.evaluate(element => element.open)) await mapToolbar.locator("summary").click();
  await page.getByRole("button", { name: "国内", exact: true }).click();
  const province = page.getByRole("combobox", { name: "工作省份", exact: true });
  if (!await province.isVisible()) await page.getByText("全国", { exact: true }).first().click();
  await province.selectOption("31");
  await page.getByRole("textbox", { name: "搜索地图岗位", exact: true }).fill("C#");
  await page.waitForFunction(() => document.querySelector(".atlas-results-heading h2 span")?.textContent === "2");
  const baseline = await page.evaluate(async () => {
    const { token } = await (await fetch("/__collection-consistency/session", { method: "POST" })).json();
    return (await (await fetch("/api/v1/dataset/export", { headers: { authorization: `Bearer ${token}` } })).json()).value;
  });
  await page.getByRole("button", { name: "采集新岗位", exact: true }).click();
  await page.waitForFunction(() => {
    const select = document.querySelector("#atlas-collection-channel");
    return select?.value === "platforms" || select?.value === "both";
  });
  await page.getByRole("button", { name: "确认开始采集", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".atlas-live-card-index:not(:disabled)").length === 2, undefined, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('button[aria-busy="true"].atlas-source-search'));
  await page.waitForFunction(() => document.querySelector('[aria-label="本轮与地图关联口径"]')?.textContent.includes("已入库且匹配 2 岗"));
  const scope = await page.getByLabel("本轮与地图关联口径", { exact: true }).innerText();
  check(await page.locator(".atlas-job-card").count() === 2, "Indexed run jobs should be visible without opening the raw receipt");
  check(!await page.locator(".atlas-live-card-fold").evaluate(element => element.open), "Raw cards should start collapsed");
  await page.getByRole("button", { name: "查看原站卡片", exact: true }).click();
  const receipt = await page.getByLabel("地区过滤回执", { exact: true }).innerText();
  const statistics = await page.locator(".atlas-map-footer .atlas-precision").innerText();
  check(scope.includes("本轮地区匹配 2 张平台卡片") && scope.includes("已入库且匹配 2 岗") && scope.includes("地图覆盖 0 岗"), "Unique live/index/map mismatch: " + scope);
  check(/0\s*\/\s*2\s*岗已定位/u.test(statistics), "Expected two collected jobs with zero positions: " + statistics);
  check(receipt.includes("地区匹配 2 张") && receipt.includes("范围外 1 张") && receipt.includes("地点待核实 1 张"), "Location evidence partition mismatch: " + receipt);
  check(await page.locator(".atlas-live-harvest-card").count() === 2, "Tracking variants counted as distinct jobs");
  const audit = await page.evaluate(async baseline => {
    const { token } = await (await fetch("/__collection-consistency/session", { method: "POST" })).json();
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const snapshot = (await (await fetch("/api/v1/dataset/export", { headers })).json()).value;
    const result = (await (await fetch("/api/v1/jobs/search", { method: "POST", headers, body: JSON.stringify({
      search: { text: "C#", mode: "fuzzy" }, market: "domestic", workCountryCodes: ["CN"], workRegionGroups: [["上海", "上海市", "Shanghai"]],
    }) })).json()).value;
    const liepin = snapshot.listings.find(listing => listing.canonicalUrl?.includes("9000000001"));
    const job = snapshot.jobs.find(job => job.listingIds.includes(liepin?.id));
    const location = snapshot.locations.find(location => job?.locationIds.includes(location.id));
    const linkedin = snapshot.listings.find(listing => listing.sourceId === "reviewed-platform-linkedin");
    const englishJob = snapshot.jobs.find(job => job.listingIds.includes(linkedin?.id));
    const englishLocation = snapshot.locations.find(location => englishJob?.locationIds.includes(location.id));
    return { baselineJobs: baseline.jobs.length, jobs: snapshot.jobs.length,
      oldJobsPreserved: baseline.jobs.every(job => snapshot.jobs.some(value => JSON.stringify(value) === JSON.stringify(job))),
      oldListingsPreserved: baseline.listings.every(listing => snapshot.listings.some(value => JSON.stringify(value) === JSON.stringify(listing))),
      apiTotal: result.totalJobs, location, englishLocation, importedTitles: snapshot.jobs.filter(job => !baseline.jobs.some(old => old.id === job.id)).map(job => job.title.value),
    };
  }, baseline);
  check(audit.jobs === audit.baselineJobs + 2 && audit.oldJobsPreserved && audit.oldListingsPreserved, "Existing synthetic index was overwritten or duplicate jobs imported");
  check(audit.location?.raw === "上海-静安区" && !audit.location.coordinates, "Title evidence must be indexed without guessed office coordinates");
  check(audit.englishLocation?.raw === "Shanghai, China" && audit.englishLocation.countryCode === "CN"
    && audit.englishLocation.city === "上海市" && !audit.englishLocation.coordinates
    && audit.englishLocation.evidence.some(evidence => evidence.quote === "Shanghai, China" && evidence.selector === ".location"),
    "English location must become queryable while preserving literal source evidence and no office point");
  check(imported.length > 0 && imported.every(receipt => receipt.status === 200 && receipt.ok), "Actual import route did not succeed");
  const coverageAction = page.getByRole("button", { name: "核对待补办公地址", exact: true });
  await coverageAction.click();
  const review = page.getByLabel("批量核对岗位办公地点", { exact: true });
  await review.waitFor({ state: "visible" });
  check((await review.innerText()).includes("选择前 2 岗") && detailReads.length === 0, "Opening a run-scoped review must not read external sources");
  await review.getByRole("button", { name: "读取所选岗位的办公地点", exact: true }).click();
  const officeEvidence = review.getByRole("checkbox", { name: /我已核对该岗位及地址出处/ });
  await officeEvidence.waitFor({ state: "visible" });
  check(await review.locator("[data-job-id]").count() === 2 && detailReads.some(url => url.includes("/9000000001.shtml")), "The plan should use exactly the two linked index jobs");
  await officeEvidence.check();
  await review.getByRole("button", { name: "确认保存选中来源地址", exact: true }).click();
  await review.getByRole("button", { name: "核对具体办公点", exact: true }).click();
  const mapCoverage = page.getByLabel("本轮与地图关联口径", { exact: true });
  await page.waitForFunction(() => document.querySelector('[aria-label="本轮与地图关联口径"]')?.textContent.includes("地图覆盖 0 岗"));
  check((await mapCoverage.innerText()).includes("地图覆盖 0 岗"), "Published street alone must not create a map point");
  await review.getByLabel("办公地址国家地区", { exact: true }).selectOption("CN");
  await review.getByLabel("完整办公地址", { exact: true }).fill("上海市静安区验收合成路100号 2号楼");
  await review.getByLabel("办公地址纬度", { exact: true }).fill("31.226");
  await review.getByLabel("办公地址经度", { exact: true }).fill("121.449");
  await review.getByLabel("办公地址依据链接", { exact: true }).fill("https://www.liepin.com/job/9000000001.shtml");
  await review.getByLabel("办公地址核对说明", { exact: true }).fill("隔离验收使用合成地址与坐标核对写回");
  await review.getByRole("button", { name: "预览办公地址变更", exact: true }).click();
  await review.getByRole("checkbox", { name: /我已核对岗位与具体办公地址/ }).check();
  check((await mapCoverage.innerText()).includes("地图覆盖 0 岗"), "Preview must not mutate the map");
  await review.getByRole("button", { name: "确认保存办公地址", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="本轮与地图关联口径"]')?.textContent.includes("地图覆盖 1 岗"));
  const confirmedCoverage = await mapCoverage.innerText();
  const backToBatch = review.getByRole("button", { name: "返回批量结果", exact: true });
  if (await backToBatch.isVisible()) await backToBatch.click();
  await review.getByRole("button", { name: "关闭批量地址核对", exact: true }).click();
  for (let index = 0; index < 2; index++) {
    await page.getByRole("button", { name: "查看关联岗位／补全地址", exact: true }).nth(index).click();
    await page.getByLabel("地图岗位详情", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "关闭岗位详情", exact: true }).click();
  }
  await page.locator(".atlas-map-footer").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "output/playwright/collection-consistency-desktop.png", fullPage: false });
  await page.getByRole("button", { name: "查看索引", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".atlas-live-harvest-results"));
  await page.waitForFunction(total => Number(document.querySelector(".atlas-results-heading h2 span")?.textContent) === total, audit.apiTotal);
  check(audit.apiTotal === 4, "Backend default C# aliases must include historical WPF and new .NET jobs");
  await page.getByRole("button", { name: "查看实时结果", exact: true }).click();
  await page.getByLabel("本轮与地图关联口径", { exact: true }).waitFor({ state: "visible" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("group", { name: "地图与列表切换" }).getByRole("button", { name: "岗位列表", exact: true }).click();
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Mobile overflow");
  const rawCards = page.locator(".atlas-live-card-fold > summary");
  if (!await page.getByLabel("地区过滤回执", { exact: true }).isVisible()) await rawCards.click();
  await page.getByLabel("地区过滤回执", { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "output/playwright/collection-consistency-mobile.png", fullPage: false });
  check(requests.length >= 2 && requests.every(request => request.regionId.includes("上海")), "Synonym requests must retain Shanghai scope");
  check(errors.length === 0, "Browser runtime errors: " + errors.join("; "));
  return { passed: true, scope, confirmedCoverage, receipt, statistics, audit, importRequests: imported.length, searchTerms: requests.map(request => request.keyword), errors };
}
