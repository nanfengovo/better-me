/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { PlatformSearchRequest, PlatformSearchInput } from "@better-me/source-adapters/browser-contracts";
import { closeJdBrowserSession, focusJdBrowserSession, inspectJdBrowserSession, type JdBrowserSession, type JdBrowserSessionInspection } from "../../lib/jd-import";
import { startPlatformSearch, readPlatformSearch, cancelPlatformSearch, type PlatformSearchReceipt, type PlatformSearchCard } from "../../lib/platform-search-client";
import { recruitmentProviderForPlatform, type RecruitmentProvider } from "../../lib/recruitment-accounts-client";
import { createJdStartRequestId } from "../../lib/jd-start-request";
import { JdExtractionError } from "../../lib/jd-errors";
import { snapshotFailureMessage } from "../../lib/jd-capture-diagnostics";
import { SourcePublicationBadges } from "./JobSourceBadges";
import "./PlatformSearchSessionPanel.css";

type Props = { requests: PlatformSearchRequest[]; available?: boolean; embedded?: boolean; onOpenRecruitmentAccounts?: (provider?: RecruitmentProvider) => void; onReviewCard?: (card: PlatformSearchCard, capturedAt: string) => void;
  onIndexCard?: (card: PlatformSearchCard, receipt: PlatformSearchReceipt, provider: PlatformSearchRequest["provider"]) => void;
  onIndexCards?: (cards: PlatformSearchCard[], receipt: PlatformSearchReceipt, provider: PlatformSearchRequest["provider"]) => void };
const labels: Record<PlatformSearchReceipt["status"], string> = {
  ready: "已读取当前页岗位卡片", empty: "原站当前页明确显示暂无结果", login_required: "原站需要登录，请在专用窗口完成后再次读取",
  verification_required: "原站需要人工验证，完成后可再次读取", unknown_layout: "尚未识别到可靠的岗位卡片，请核对页面是否加载完成",
  oversized: "当前页超过读取上限，未采用不完整内容", unsupported_page: "当前页面不属于本次搜索范围，请结束后重新搜索",
};
const snapshotLabels: Record<JdBrowserSessionInspection["snapshotState"], string> = {
  ready: "页面状态检查已完成，搜索结果仍需单独读取确认。",
  navigation_in_progress: "页面仍在跳转，请稍后再次检查；本次无法判断登录或访问验证状态。",
  failed: "本次未能检查当前页面，登录或访问验证状态尚未确认。",
  oversized: "当前页面超过状态检查上限，页面内容及登录或访问验证状态尚未确认。",
};
const pageLabels: Record<JdBrowserSessionInspection["pageState"], string> = {
  original_job: "当前窗口被识别为岗位详情页，请核对并返回本次搜索列表后读取。",
  platform_intermediate: "当前窗口处于平台中转、登录或验证页面，请在专用窗口核对后继续。",
  different_job: "当前页面与本次搜索范围不一致，请返回原搜索列表。",
  blank: "当前窗口是空白页，尚未取得搜索页面内容。",
  unknown: "尚未确认当前页面类型，请核对专用窗口中的搜索列表。",
};
const loadLabels: Record<JdBrowserSessionInspection["pageLoad"]["readyState"], string> = {
  loading: "主页面仍在加载。", interactive: "主页面文档已就绪，部分资源可能仍在加载。",
  complete: "主页面已完成加载，动态内容仍可能继续更新。", unknown: "暂未确认主页面加载阶段。",
};
const contentLabels: Record<JdBrowserSessionInspection["pageLoad"]["content"], string> = {
  empty: "本次安全读取未保留主页面文字，未发现可见内嵌页面；不能据此认定原站没有内容或岗位。",
  visible_text: "安全读取保留了主页面文字，是否为可靠岗位卡片仍需再次读取确认。",
  embedded_content: "检测到可见内嵌页面，本次未检查其中内容；主页面未保留安全文字。",
  unknown: "本次无法确认页面显示内容。",
};
const resourceOutcomes: Record<JdBrowserSessionInspection["resources"][number]["outcome"], string> = {
  blocked_by_tool: "被本工具限制", load_failed: "加载失败或已取消", http_error: "HTTP 错误",
};
const resourceDetails: Record<JdBrowserSessionInspection["resources"][number]["detail"], string> = {
  unknown: "失败原因未知", blocked_by_tool: "资源范围限制", cancelled: "请求已取消", dns: "域名解析失败",
  proxy: "代理连接失败", connection: "连接中断或失败", tls: "TLS 连接失败", timeout: "请求超时", http: "HTTP 响应错误", other: "其他加载失败",
};

/** One visible browser session, explicit read/close, no automatic applications or account actions. */
export function PlatformSearchSessionPanel({ requests, available = true, embedded = false, onOpenRecruitmentAccounts, onReviewCard, onIndexCard, onIndexCards }: Props) {
  const [provider, setProvider] = useState("liepin");
  const [session, setSession] = useState<JdBrowserSession>();
  const [scope, setScope] = useState<PlatformSearchRequest>();
  const [receipt, setReceipt] = useState<PlatformSearchReceipt>();
  const [inspection, setInspection] = useState<JdBrowserSessionInspection>();
  const [readGate, setReadGate] = useState<JdBrowserSessionInspection["gate"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ input: PlatformSearchInput; requestId: string }>();
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const operationAbort = useRef<AbortController | undefined>(undefined);
  const binding = useRef<typeof pending>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; operationAbort.current?.abort();
      if (binding.current) void cancelPlatformSearch(binding.current.input, binding.current.requestId, true).catch(() => {});
    };
  }, []);
  const plan = requests.find((entry) => entry.provider === provider) ?? requests[0];
  const inspectionGate = inspection?.navigationGate ?? inspection?.gate;
  const searchGate = inspectionGate ?? (receipt?.status === "login_required" || receipt?.status === "verification_required" ? receipt.status : readGate);
  async function run(operation: (signal: AbortSignal) => Promise<void>, preserveSessionOnFailure = false) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    const abort = new AbortController(); operationAbort.current = abort;
    const timer = setTimeout(() => abort.abort(new Error("本次读取超时。可重试恢复同一搜索，或结束本次请求。")), 55_000);
    try { await operation(abort.signal); } catch (cause) {
      if (mounted.current) {
        if (!preserveSessionOnFailure && cause instanceof JdExtractionError && cause.failure.code === "browser_session_expired") setSession(undefined);
        setError(cause instanceof Error ? cause.message : "读取未完成，请核对专用窗口。");
      }
    } finally { clearTimeout(timer); inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  async function capture(current: JdBrowserSession, signal: AbortSignal, resumeAfterLogin?: true) {
    try {
      const next = await readPlatformSearch(current, signal, resumeAfterLogin);
      if (mounted.current) { setReceipt(next); setReadGate(undefined); }
    } catch (cause) {
      const code = cause instanceof JdExtractionError ? cause.failure.code : undefined;
      if (mounted.current) setReadGate(code === "login_required" || code === "verification_required" ? code : undefined);
      throw cause;
    }
  }
  const read = (current: JdBrowserSession, resumeAfterLogin?: true) => run(async (signal) => {
    setReceipt(undefined); setInspection(undefined);
    await capture(current, signal, resumeAfterLogin);
  });
  const inspect = (current: JdBrowserSession) => run(async signal => {
    setInspection(undefined);
    const next = await inspectJdBrowserSession(current, signal);
    if (mounted.current) setInspection(next);
  }, true);
  function start() {
    if ((!plan && !pending) || session) return;
    void run(async (signal) => {
      const launch = pending ?? { input: plan!.input, requestId: createJdStartRequestId() };
      binding.current = launch; setPending(launch);
      setReceipt(undefined); setInspection(undefined); if (!pending) setScope(plan);
      const current = await startPlatformSearch(launch.input, signal, launch.requestId);
      if (!mounted.current) return;
      setSession(current);
      await capture(current, signal);
    });
  }
  const end = () => run(async () => {
    if (binding.current) await cancelPlatformSearch(binding.current.input, binding.current.requestId);
    else if (session) await closeJdBrowserSession(session.sessionId);
    binding.current = undefined;
    if (mounted.current) { setSession(undefined); setPending(undefined); setReceipt(undefined); setInspection(undefined); setReadGate(undefined); setScope(undefined); }
  });
  if (!available && !pending) return null;
  return <section className="atlas-platform-reader" aria-label="平台真实搜索列表工具">
    <strong>读取原站搜索结果</strong>
    <p>{embedded ? "在 BetterMe 内读取当前页，最多 50 张可见岗位卡片。需要登录或验证时，可从招聘账号面板处理。" : "使用本机专用浏览器读取当前页，最多 50 张可见岗位卡片。需要登录或验证时，在窗口中完成后继续；可在原站翻页后再次读取。卡片摘要与完整 JD 分开，缺失薪资、地址坐标和发布时间保持未知。"}</p>
    <div className="atlas-platform-reader-actions">
      {requests.length > 0 && (
        <div className="atlas-platform-tab-group" role="tablist" aria-label="选择平台">
          {requests.map((entry) => (
            <button
              key={entry.provider}
              type="button"
              className={`atlas-platform-tab-btn ${(scope?.provider ?? plan?.provider) === entry.provider ? "active" : ""}`}
              disabled={busy || Boolean(pending)}
              onClick={() => setProvider(entry.provider)}
            >
              {entry.platform}
            </button>
          ))}
        </div>
      )}
      <select aria-label="读取岗位平台" disabled={busy || Boolean(pending)} value={scope?.provider ?? plan?.provider ?? ""} onChange={(event) => setProvider(event.target.value)}>
        {scope && !requests.some((request) => request.provider === scope.provider) && <option value={scope.provider}>{scope.platform} · 本次会话</option>}
        {!requests.length && <option value="">请先选择支持的地区</option>}
        {requests.map((entry) => <option key={entry.provider} value={entry.provider}>{entry.platform}</option>)}
      </select>
      <button type="button" disabled={busy || Boolean(session) || (!plan && !pending)} onClick={start}>{busy && !session ? "正在打开并读取…" : pending && !session ? "重试恢复本次搜索" : "搜索并读取当前页"}</button>
      {busy && <button type="button" onClick={() => operationAbort.current?.abort(new Error("已中止等待；启动结果未知时，请恢复或结束本次请求。"))}>取消本次等待</button>}
      {session && <>
        <button type="button" disabled={busy} onClick={() => void read(session)}>{busy ? "正在读取…" : "再次读取当前页"}</button>
        <button type="button" disabled={busy} onClick={() => void inspect(session)}>检查页面状态</button>
        {!embedded && <button type="button" disabled={busy} onClick={() => void run(async (signal) => { await focusJdBrowserSession(session, signal); })}>显示专用窗口</button>}
      </>}
      {pending && <button type="button" disabled={busy} onClick={() => void end()}>{session ? "结束搜索会话" : "结束本次搜索请求"}</button>}
    </div>
    {busy && <p className="atlas-platform-reader-loading" role="status"><Loader2 size={16} className="animate-spin" aria-hidden="true" />正在等待原站页面并核对可见卡片… 页面加载、身份与字段检查完成后会显示结果。</p>}
    {scope && <p className="atlas-small">本次搜索：{scope.platform} · {scope.keyword || "不限关键词"} · {scope.region?.name ?? "原站默认地区"}{scope.input.districtCode && (scope.provider === "boss" ? ` · 区县 ${scope.input.districtCode}` : " · 原站仅支持城市范围")}。上方筛选改变后，结束本次会话再发起新的搜索。</p>}
    {error && <p role="alert" className="atlas-platform-search-error">{error}</p>}
    {searchGate === "verification_required" && session && (
      <div className="atlas-platform-verification-box" role="alert">
        <div className="atlas-platform-verification-header">
          <strong>⚠️ 触发平台安全人机验证 / 滑块验证码</strong>
          <span>已自动熔断暂停采集以保护您的账号与 IP 信誉</span>
        </div>
        <p>{embedded ? "请在招聘账号面板完成原站验证，然后返回这里继续读取。" : "请在专用浏览器中完成原站验证，然后继续读取。"}</p>
        <div className="atlas-platform-verification-actions">
          <button
            type="button"
            className="atlas-platform-verification-btn"
            disabled={busy}
            onClick={() => void read(session)}
          >
            {busy ? "正在读取…" : "已完成验证，立即恢复读取"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={embedded ? () => onOpenRecruitmentAccounts?.(recruitmentProviderForPlatform(session.platform)) : () => void run(async (signal) => { await focusJdBrowserSession(session, signal); })}
          >
            {embedded ? "招聘账号" : "再次置顶浏览器窗口"}
          </button>
        </div>
      </div>
    )}
    {searchGate === "login_required" && session && (
      <div className="atlas-platform-verification-box login" role="alert">
        <div className="atlas-platform-verification-header">
          <strong>🔒 原站需要账号登录</strong>
          <span>独立用户目录已启用，登录态与 Cookie 将自动持久化保存</span>
        </div>
        <p>{embedded ? "请在招聘账号面板完成原站登录，然后返回这里继续读取。" : "请在专用浏览器中登录，完成后继续读取。"}</p>
        <div className="atlas-platform-verification-actions">
          <button
            type="button"
            className="atlas-platform-verification-btn"
            disabled={busy}
            onClick={() => void read(session, embedded ? true : undefined)}
          >
            {busy ? "正在读取…" : "已完成登录，立即继续读取"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={embedded ? () => onOpenRecruitmentAccounts?.(recruitmentProviderForPlatform(session.platform)) : () => void run(async (signal) => { await focusJdBrowserSession(session, signal); })}
          >
            {embedded ? "招聘账号" : "再次置顶浏览器窗口"}
          </button>
        </div>
      </div>
    )}
    {inspection && <div className="atlas-small atlas-search-inspection" role="status" aria-label="搜索页面状态检查结果">
      <strong>上次页面状态检查</strong>
      <p>{inspection.navigationGate ? "原站已跳转到登录或验证页面，当前搜索内容尚未读取。" : snapshotLabels[inspection.snapshotState]}</p>
      {!inspection.navigationGate && <p>{pageLabels[inspection.pageState]}</p>}
      {(inspectionGate || inspection.snapshotState === "ready") && <p>{inspectionGate
        ? `当前页面要求${inspectionGate === "login_required" ? "登录" : "访问验证"}，请在${embedded ? "招聘账号面板" : "专用窗口"}自行完成后再次读取当前页。`
        : "本次未检测到登录或访问验证提示，搜索结果是否可读仍需再次读取确认。"}</p>}
      {inspection.snapshotFailure && <p>{snapshotFailureMessage(inspection.snapshotFailure)}</p>}
      <p>{inspection.mainDocument.state === "response"
        ? `最近一次主文档请求收到 HTTP ${inspection.mainDocument.status} 响应；这不代表已取得岗位结果。`
        : { pending: "主文档请求尚未收到响应。", failed: "最近一次主文档请求失败，请结合资源记录核对网络。", unknown: "暂未记录到主文档请求结果。" }[inspection.mainDocument.state]}
        {inspection.mainDocumentRequests !== undefined && ` 本次主文档请求${inspection.mainDocumentRequests === 1000 ? "至少 1000" : ` ${inspection.mainDocumentRequests}`} 次（包含跳转）。`}</p>
      <p>{loadLabels[inspection.pageLoad.readyState]} {contentLabels[inspection.pageLoad.content]} 可见内嵌页面：{inspection.pageLoad.visibleFrames} 个。</p>
      <details className="atlas-search-resource-diagnostics">
        <summary>加载与资源诊断（{inspection.resources.length} 项资源问题）</summary>
        <p>{inspection.scriptErrorsCollected === false
          ? "当前读取方式未采集脚本错误，无法判断页面是否发生脚本异常。"
          : inspection.scriptErrors > 0 ? `本次会话已记录 ${inspection.scriptErrors} 次未处理的脚本错误，尚不能据此确定故障原因。`
            : "本次会话暂未记录到未处理的脚本错误；这不代表页面全部正常。"}</p>
        {inspection.resources.length > 0 ? <ul>{inspection.resources.map((resource, index) => <li key={index}>
          <strong>{resourceOutcomes[resource.outcome]}</strong> · {resource.host} · {resource.type} · {{ main: "主页面", child: "内嵌页面", unknown: "所属页面未知" }[resource.frame]} · {resourceDetails[resource.detail]}{resource.httpStatus !== undefined && `（HTTP ${resource.httpStatus}）`}
        </li>)}</ul> : <p>暂未记录到资源错误；这不能确认所有资源均已成功加载。</p>}
        {inspection.truncated && <p>资源问题最多记录 30 项，以上列表可能未包含全部问题。</p>}
        {inspection.blockedPopups > 0 && <p>本工具已阻止 {inspection.blockedPopups} 个新窗口。</p>}
        {inspection.blockedSockets > 0 && <p>本工具已阻止 {inspection.blockedSockets} 个实时连接。</p>}
      </details>
    </div>}
    {receipt && <div className="atlas-platform-reader-result" role="status">
      <strong>{labels[receipt.status]}{receipt.status === "ready" || receipt.status === "empty" ? ` · ${receipt.cards.length} 岗` : " · 岗位数量尚未确认"}</strong>
      <p>仅本次单页读取，未自动遍历全站。核对后可加入统一索引继续搜索，或预填机会库；缺少坐标的岗位仍列为待定位。</p>
      {receipt.warnings.map((warning, index) => <p className="atlas-small" key={index}>{warning}</p>)}
      {scope && receipt.cards.length > 0 && onIndexCards && (
        <div className="atlas-platform-batch-actions">
          <span>当前页读取到 {receipt.cards.length} 岗（{receipt.cards.filter((card) => card.company?.trim()).length} 岗具备雇主信息可入库）</span>
          <button
            type="button"
            className="atlas-platform-batch-btn"
            disabled={!receipt.cards.some((card) => card.company?.trim())}
            onClick={() => onIndexCards(receipt.cards.filter((card) => card.company?.trim()), receipt, scope.provider)}
          >
            一键全选并加入统一地图索引（{receipt.cards.filter((card) => card.company?.trim()).length} 岗）
          </button>
        </div>
      )}
      <ul className="atlas-platform-card-list">{receipt.cards.map((card) => <li key={card.url}>
        <SourcePublicationBadges sourceLabel={card.platform} platform={card.platform} publishedRaw={card.publicationText} sourceUrl={card.url} link />
        <a href={card.url} target="_blank" rel="noopener noreferrer"><strong>{card.title}</strong></a>
        <span>{card.company || "雇主待核对"} · {card.locationText || "工作地点未披露"}</span>
        <span>{card.salaryText || "薪资未披露"}</span>
        <details><summary>查看实际读取的卡片原文</summary><pre>{card.cardText}</pre></details>
        {onReviewCard && <button type="button" onClick={() => onReviewCard(card, receipt.capturedAt)}>核对并收藏此岗位</button>}
        {onIndexCard && scope && <button type="button" disabled={!card.company?.trim()} title={!card.company?.trim() ? "雇主未披露，请先打开原文核对" : undefined} onClick={() => onIndexCard(card, receipt, scope.provider)}>核对并加入统一索引</button>}
      </li>)}</ul>
    </div>}
  </section>;
}
