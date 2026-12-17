import { greenhousePosting, leverDescription, leverLocations, leverSalary, sourcePlaces, sourcePlainText, sourceTimeValue, sourceWorkMode, tencentSearchPosting } from "@better-me/source-adapters";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { PostingInput as OpportunityInput, WorkMode } from "../src/lib/opportunity-posting";
import { getNetworkFetch } from "./network-proxy";

const MAX_REQUEST_BYTES = 32_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_JOBS = 300;
const TIMEOUT_MS = 65_000;
const GREENHOUSE_HOST = "boards-api.greenhouse.io";
const LEVER_HOST = "api.lever.co";
const TENCENT_HOST = "careers.tencent.com";
const TENCENT_PAGE_SIZE = 100;
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/i;

export type OpportunitySourceProvider = "greenhouse" | "lever" | "tencent";
export type OpportunitySourceRequest = { provider: OpportunitySourceProvider; company: string; keyword?: string; jobId?: string };
export type OpportunitySourceResult = {
  provider: OpportunitySourceProvider;
  company: string;
  sourceUrl: string;
  observedAt: string;
  jobs: OpportunityInput[];
  truncated: boolean;
};
export type OpportunitySourceOptions = { timeoutMs?: number; now?: () => Date };

function validateRequest(value: unknown): OpportunitySourceRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("机会来源请求格式不正确。");
  const body = value as Record<string, unknown>;
  if (body.provider !== "greenhouse" && body.provider !== "lever" && body.provider !== "tencent") throw new Error("仅支持 Greenhouse、Lever 或腾讯招聘官网来源。");
  if (body.jobId !== undefined && (body.provider !== "greenhouse" || typeof body.jobId !== "string" || !/^[1-9]\d{0,19}$/.test(body.jobId))) {
    throw new Error("单个职位仅支持 Greenhouse 的数字岗位编号，请检查原始链接。");
  }
  if (body.provider === "tencent") {
    if (body.company !== "tencent") throw new Error("腾讯招聘来源仅允许固定公司 tencent。");
    if (body.keyword !== undefined && (typeof body.keyword !== "string" || body.keyword.trim().length > 80 || Array.from(body.keyword).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))) throw new Error("腾讯岗位关键词应为 80 字以内的普通文本。");
    return { provider: "tencent", company: "tencent", keyword: typeof body.keyword === "string" ? body.keyword.trim() : "" };
  }
  if (typeof body.company !== "string" || !SLUG_PATTERN.test(body.company.trim())) {
    throw new Error("公司 board slug 只能包含字母、数字和连字符。");
  }
  return { provider: body.provider, company: body.company.trim().toLowerCase(), jobId: body.jobId };
}

function endpoint(input: OpportunitySourceRequest): string {
  if (input.provider === "tencent") {
    const params = new URLSearchParams({ keyword: input.keyword ?? "", pageIndex: "1", pageSize: String(TENCENT_PAGE_SIZE), language: "zh-cn" });
    return `https://${TENCENT_HOST}/tencentcareer/api/post/Query?${params}`;
  }
  const encoded = encodeURIComponent(input.company);
  if (input.provider === "greenhouse") {
    const board = `https://${GREENHOUSE_HOST}/v1/boards/${encoded}/jobs`;
    return input.jobId ? `${board}/${input.jobId}` : `${board}?content=true`;
  }
  return `https://${LEVER_HOST}/v0/postings/${encoded}?mode=json&limit=${MAX_JOBS + 1}`;
}

function text(value: unknown): string {
  if (typeof value !== "string") return "";
  // The opportunity editor preserves visual list bullets in its plain-text draft.
  return sourcePlainText(value.replace(/<li\b[^>]*>/gi, "• "));
}

function isoDate(value: unknown): string | undefined {
  if (typeof value === "string") return sourceTimeValue(value).at;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 8.64e15) return undefined;
  return new Date(value).toISOString();
}

function publicLink(value: unknown): string {
  if (typeof value !== "string" || value.length > 8_000) throw new Error("招聘来源包含无效的岗位链接。");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("招聘来源包含无效的岗位链接。"); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port || !host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || /(?:^|\.)(?:localhost|local|internal|lan)$/.test(host) || host.endsWith(".home.arpa")) {
    throw new Error("招聘来源的岗位链接必须为公共 HTTPS 地址。");
  }
  return url.toString();
}

function locationText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const record = value as Record<string, unknown>;
  return typeof record.name === "string" ? record.name.trim() : "";
}

function baseJob(input: OpportunitySourceRequest, observedAt: string, values: {
  id?: unknown; title?: unknown; description?: unknown; sourceUrl?: unknown; applicationUrl?: unknown;
  sourcePublishedAt?: unknown; sourceUpdatedAt?: unknown; locationText?: unknown; workMode?: WorkMode;
  company?: unknown; discoveryUrl?: string;
}): OpportunityInput {
  const title = text(values.title);
  const company = text(values.company) || input.company;
  const details = text(values.description);
  const place = text(values.locationText);
  const description = place ? `工作地点（原文）：${place}\n\n${details}`.trim() : details;
  const sourceUrl = publicLink(values.sourceUrl);
  const applicationUrl = values.applicationUrl === undefined || values.applicationUrl === values.sourceUrl
    ? sourceUrl
    : publicLink(values.applicationUrl);
  if (!title || title.length > 500 || company.length > 300 || description.length > 120_000) throw new Error("招聘来源包含缺失或过长的职位信息，请打开原页面核对。");
  const sourceJobId = typeof values.id === "string" || typeof values.id === "number" ? String(values.id) : undefined;
  if (sourceJobId && sourceJobId.length > 300) throw new Error("招聘来源岗位编号过长。");
  const job: OpportunityInput = {
    company, title, description, sourceUrl, applicationUrl, discoveryUrl: values.discoveryUrl ?? endpoint(input),
    sourcePlatform: input.provider === "greenhouse" ? "Greenhouse" : input.provider === "lever" ? "Lever" : "腾讯招聘官网",
    publisherType: "company", market: "unknown", workMode: values.workMode ?? "unknown",
    location: { country: "", region: "", city: "" }, remoteEligibleRegions: [], salaryText: "", employmentType: "unknown",
    sourceJobId,
    sourcePublishedAt: isoDate(values.sourcePublishedAt), sourceUpdatedAt: isoDate(values.sourceUpdatedAt),
    sourcePublishedText: typeof values.sourcePublishedAt === "string" && values.sourcePublishedAt.length <= 1_000 ? values.sourcePublishedAt : undefined,
    firstDiscoveredAt: observedAt, collectedAt: observedAt, lastVerifiedAt: observedAt, lastVerificationMethod: "source-read", status: "unknown",
  };
  return job;
}

function recordTimestamp(value: unknown): number {
  const iso = isoDate(value);
  return iso ? Date.parse(iso) : Number.NEGATIVE_INFINITY;
}

function newestRawSlice(rows: readonly unknown[], getTime: (row: Record<string, unknown>) => unknown): Record<string, unknown>[] {
  const items = rows.map((value, index) => ({
    row: value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {},
    index,
  }));
  if (items.length <= MAX_JOBS) return items.map(({ row }) => row);
  return items
    .sort((left, right) => {
      const leftTs = recordTimestamp(getTime(left.row));
      const rightTs = recordTimestamp(getTime(right.row));
      if (leftTs === rightTs) return left.index - right.index;
      return leftTs > rightTs ? -1 : 1;
    })
    .slice(0, MAX_JOBS)
    .map(({ row }) => row);
}

function greenhouseRows(input: OpportunitySourceRequest, payload: unknown): unknown[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Greenhouse 返回格式不正确。");
  const row = payload as Record<string, unknown>;
  if (input.jobId === undefined) {
    if (!Array.isArray(row.jobs)) throw new Error("Greenhouse 返回格式不正确。");
    return row.jobs;
  }
  // A single-job request must never degrade into a board preview, even after an error.
  const id = Number.isSafeInteger(row.id) ? String(row.id) : row.id;
  if (id !== input.jobId || "jobs" in row) throw new Error("Greenhouse 返回的岗位编号不一致，请核对职位链接后重试。");
  const url = new URL(publicLink(row.absolute_url));
  const path = "/" + input.company + "/jobs/" + input.jobId;
  if (!["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(url.hostname) || url.pathname.replace(/\/$/, "").toLowerCase() !== path) {
    throw new Error("Greenhouse 原岗位链接与请求的公司或职位不一致，请核对链接后重试。");
  }
  return [{ ...row, absolute_url: url.origin + path }];
}

function greenhouseJobs(input: OpportunitySourceRequest, rows: unknown[], observedAt: string): OpportunityInput[] {
  const discoveryUrl = endpoint(input);
  return newestRawSlice(rows, job => job.updated_at ?? job.first_published).map((job, index) => {
    const normalized = greenhousePosting(job, discoveryUrl, index, input.company, text);
    if (input.jobId && !normalized.description?.trim()) throw new Error("Greenhouse 未返回岗位正文，请检查原始职位或重试。");
    const departments = Array.isArray(job.departments) ? job.departments.map(locationText).filter(Boolean).join(", ") : "";
    const description = [departments, normalized.description].filter(Boolean).join("\n\n");
    const opportunity = baseJob(input, observedAt, { id: normalized.sourceRecordId, title: normalized.title,
      company: normalized.companyName, description, sourceUrl: job.absolute_url, applicationUrl: job.absolute_url,
      sourcePublishedAt: job.first_published, sourceUpdatedAt: normalized.sourceUpdatedAt, locationText: locationText(job.location), discoveryUrl });
    // The map needs a structured city. Never silently pick one of several offices or infer it from the employer.
    const rawLocation = locationText(job.location);
    const places = /(?:\b(?:or|and)\b|或|以及|、|[&／/;；|])/iu.test(rawLocation) ? [] : sourcePlaces(rawLocation);
    const place = places.length === 1 ? places[0] : undefined;
    if (place?.countryCode === "CN" && place.city) {
      opportunity.location = { country: "中国", region: place.region ?? "", city: place.city };
      opportunity.market = "domestic";
    }
    opportunity.salaryText = normalized.compensations.map(item => item.raw).join("；").slice(0, 1000);
    return opportunity;
  });
}

function leverJobs(input: OpportunitySourceRequest, payload: unknown, observedAt: string): OpportunityInput[] {
  if (!Array.isArray(payload)) throw new Error("Lever 返回格式不正确。");
  const discoveryUrl = endpoint(input);
  return newestRawSlice(payload, (job) => job.createdAt).map((job) => {
    const { primary, additional } = leverLocations(job);
    const location = additional.length ? additional.join(", ") : primary;
    const opportunity = baseJob(input, observedAt, { id: job.id, title: job.text, description: leverDescription(job, text),
      sourceUrl: job.hostedUrl, applicationUrl: job.applyUrl ?? job.hostedUrl, sourcePublishedAt: job.createdAt,
      locationText: location, workMode: sourceWorkMode(job.workplaceType), discoveryUrl });
    opportunity.salaryText = leverSalary(job.salaryRange)?.raw ?? "";
    return opportunity;
  });
}

function tencentData(payload: unknown): { Posts: unknown[]; Count: number } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("腾讯招聘返回格式不正确。");
  const response = payload as Record<string, unknown>;
  if (response.Code !== 200) throw new Error("腾讯招聘暂未返回成功结果，请打开官网核对。");
  const data = response.Data && typeof response.Data === "object" && !Array.isArray(response.Data) ? response.Data as Record<string, unknown> : {};
  if (!Array.isArray(data.Posts) || typeof data.Count !== "number" || !Number.isSafeInteger(data.Count) || data.Count < 0 || data.Count < data.Posts.length) throw new Error("腾讯招聘返回格式不正确。");
  return { Posts: data.Posts, Count: data.Count };
}

function tencentJobs(input: OpportunitySourceRequest, posts: unknown[], observedAt: string): OpportunityInput[] {
  const discoveryUrl = endpoint(input);
  return posts.slice(0, TENCENT_PAGE_SIZE).map((value) => {
    const post = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const { country, city, singleCity, sourceUrl, title, updated, dateCreated, responsibility } = tencentSearchPosting(post, text);
    if (!sourceUrl) throw new Error("腾讯招聘岗位编号或岗位链接无效。");
    const details = [
      "【官网搜索结果摘录】以下为搜索接口提供的岗位职责，可能不含完整任职要求；请打开原岗位核对后再用于匹配。",
      text(post.BGName) && `事业群（原文）：${text(post.BGName)}`,
      text(post.CategoryName) && `类别（原文）：${text(post.CategoryName)}`,
      text(post.RequireWorkYearsName) && `经验（原文）：${text(post.RequireWorkYearsName)}`,
      typeof post.RecruitPostId === "number" && Number.isSafeInteger(post.RecruitPostId) && `招聘编号（非唯一岗位编号）：${post.RecruitPostId}`,
      updated.raw && `来源最后更新日期（原文）：${text(updated.raw)}。${updated.at ? "" : "来源未给出时分秒和时区，未补造精确时间；"}此日期不是原始发布日期。`,
      dateCreated && `来源 DateCreated 原文（字段语义待核对）：${dateCreated}`,
      typeof post.IsValid === "boolean" && `来源列表 IsValid 标记（原文）：${post.IsValid}。申请状态待核对。`,
      responsibility,
    ].filter(Boolean).join("\n\n");
    const job = baseJob(input, observedAt, { id: post.PostId, title, company: "腾讯", description: details, sourceUrl,
      sourceUpdatedAt: updated.at, locationText: [country, city].filter(Boolean).join(" · "), discoveryUrl });
    job.location = { country, region: "", city: singleCity ?? "" };
    // Only this exact source country value has a defined domestic interpretation here.
    // Other country/region labels remain available verbatim for the user to classify.
    job.market = country === "中国" ? "domestic" : "unknown";
    return job;
  });
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) { await response.body?.cancel(); throw new Error("招聘来源响应超过 8 MB，已停止读取。"); }
  if (!response.body) throw new Error("招聘来源没有返回内容。");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error("招聘来源响应超过 8 MB，已停止读取。"); }
      chunks.push(value);
    }
    signal.throwIfAborted();
  } finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown; } catch { throw new Error("招聘来源返回的不是有效 JSON。"); }
}

export async function fetchOpportunitySource(inputValue: unknown, request: typeof fetch = fetch, options: OpportunitySourceOptions = {}): Promise<OpportunitySourceResult> {
  const input = validateRequest(inputValue);
  const sourceUrl = endpoint(input);
  const observedAt = (options.now?.() ?? new Date()).toISOString();
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await request(sourceUrl, { redirect: "manual", signal: controller.signal, headers: { Accept: "application/json", "User-Agent": "BetterMe/0.1 (user-requested public opportunity source)" } });
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new Error("招聘来源发生了跳转，已拒绝读取非固定官方接口。"); }
    if (!response.ok) {
      await response.body?.cancel();
      if (input.jobId) throw new Error(`Greenhouse 职位读取失败（HTTP ${response.status}），请核对原职位链接或稍后重试。`);
      throw new Error(`招聘来源返回 HTTP ${response.status}。请核对公司 board slug。`);
    }
    if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") { await response.body?.cancel(); throw new Error("招聘来源返回的不是 JSON。"); }
    const payload = await readJson(response, controller.signal);
    if (input.provider === "tencent") {
      const data = tencentData(payload);
      const jobs = tencentJobs(input, data.Posts, observedAt);
      return { provider: input.provider, company: input.company, sourceUrl, observedAt, jobs, truncated: data.Count > jobs.length || data.Posts.length > TENCENT_PAGE_SIZE };
    }
    const rawJobs = input.provider === "greenhouse" ? greenhouseRows(input, payload) : Array.isArray(payload) ? payload : [];
    const jobs = input.provider === "greenhouse" ? greenhouseJobs(input, rawJobs, observedAt) : leverJobs(input, payload, observedAt);
    return { provider: input.provider, company: input.company, sourceUrl, observedAt, jobs, truncated: rawJobs.length > MAX_JOBS };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`招聘来源读取超时（${timeoutMs / 1_000} 秒），请稍后重试。`, { cause: error });
    throw error;
  } finally { clearTimeout(timer); }
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

export function createOpportunitySourceMiddleware(fetcher?: typeof fetch, allowedOrigins?: readonly string[]) {
  return async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
  if (request.url?.split("?")[0] !== "/api/opportunities/source") { next(); return; }
  if (request.method !== "POST") { sendJson(response, 405, { error: "请使用 POST 获取机会来源。" }); return; }
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") { sendJson(response, 415, { error: "仅接受 JSON 格式的机会来源请求。" }); return; }
  try {
    if (!request.headers.origin || !request.headers.host) throw new Error("missing origin");
    const origin = new URL(request.headers.origin);
    if (origin.origin !== request.headers.origin) throw new Error("origin mismatch");
    if (allowedOrigins?.length) {
      if (!allowedOrigins.includes(origin.origin) || origin.host !== request.headers.host) {
        throw new Error("origin mismatch");
      }
    } else {
      const secure = "encrypted" in request.socket && request.socket.encrypted;
      if (origin.origin !== `${secure ? "https" : "http"}://${request.headers.host}`) throw new Error("origin mismatch");
    }
    if (request.headers["sec-fetch-site"] && !["same-origin", "none"].includes(String(request.headers["sec-fetch-site"]))) throw new Error("cross-site");
  } catch { sendJson(response, 403, { error: "机会来源仅允许当前工作台的同源请求访问。" }); return; }
  try {
    let size = 0; const chunks: Buffer[] = [];
    for await (const chunk of request) { size += chunk.length; if (size > MAX_REQUEST_BYTES) { sendJson(response, 413, { error: "请求内容过长。" }); return; } chunks.push(Buffer.from(chunk)); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    sendJson(response, 200, await fetchOpportunitySource(body, fetcher ?? await getNetworkFetch()));
  } catch (error) { sendJson(response, 422, { error: error instanceof Error ? error.message : "招聘来源读取失败。" }); }
  };
}

export function opportunitySourcesPlugin(): Plugin {
  const middleware = createOpportunitySourceMiddleware();
  return {
    name: "betterme-opportunity-sources",
    configureServer(server) { server.middlewares.use((request, response, next) => { void middleware(request, response, next); }); },
    configurePreviewServer(server) { server.middlewares.use((request, response, next) => { void middleware(request, response, next); }); },
  };
}
