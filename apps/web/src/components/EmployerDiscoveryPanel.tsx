/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, FileText, Globe2, LoaderCircle, Search } from "lucide-react";
import { MAX_EMPLOYER_REVIEWS, type DiscoveryRound } from "../lib/employer-discovery";
import { EmployerPrioritiesSchema, rankEmployerLeads } from "../lib/employer-evidence";
import { captureIdentityLease } from "../lib/identity";
import { readEmployerShortlist, updateEmployerShortlist } from "../lib/employer-shortlist";
import type { JobSearchModelSelection } from "../lib/job-search-intent";
import { defaultCareerTaskClient } from "../services/career-task-client";
import { connectEmployerChannel, EmployerChannelChanged, modelIssue, runEmployerDiscovery, type EmployerChannel } from "../services/employer-discovery";
import { EmployerLeads, FollowedEmployers, type LeadActions } from "./EmployerLeads";

type Props = {
  storage: Storage; initialGoal: string; active: boolean; workspaceKey: string; rootScopeKey: string;
  model?: JobSearchModelSelection; modelLabel: string;
};

function initialList(storage: Storage) {
  try { return readEmployerShortlist(storage); } catch { return undefined; }
}
const priorityLines = (raw: string) => [...new Set(raw.split(/\r?\n/u).map(v => v.trim()).filter(Boolean))];

export function EmployerDiscoveryPanel({ storage, active, initialGoal, model, modelLabel, workspaceKey, rootScopeKey }: Props) {
  const [lease] = useState(captureIdentityLease);
  const [list, setList] = useState(() => lease.ownerId ? initialList(storage) : undefined);
  const [preferences, setPreferences] = useState(() => list?.priorities.join("\n") ?? "");
  const [goal, setGoal] = useState(initialGoal);
  const [excerpt, setExcerpt] = useState(""), [url, setUrl] = useState("");
  const [source, setSource] = useState<"search" | "excerpt">("search");
  const [channel, setChannel] = useState<EmployerChannel>();
  const [connecting, setConnecting] = useState(true), [retry, setRetry] = useState(0);
  const [round, setRound] = useState<DiscoveryRound>();
  const priorities = useMemo(() => priorityLines(preferences), [preferences]);
  const valid = EmployerPrioritiesSchema.safeParse(priorities).success;
  const ranked = useMemo(() => round && valid ? { ...round, leads: rankEmployerLeads(round.leads, priorities) } : round,
    [round, priorities, valid]);
  const [gpt, setGpt] = useState<{ model: string; revision: string }>();
  const [links, setLinks] = useState<LeadActions["links"]>();
  const [stage, setStage] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const operation = useRef<AbortController | undefined>(undefined);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (round) result.current?.scrollIntoView?.({ block: "start" });
  }, [round]);

  useEffect(() => {
    if (!active) { setStage(""); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, lease.signal]);
    setConnecting(true); setChannel(undefined);
    void connectEmployerChannel(signal).catch(() => undefined).then(connection => {
      if (signal.aborted) return;
      setChannel(connection); setConnecting(false);
      if (!connection) setSource("excerpt");
    });
    return () => {
      controller.abort();
      operation.current?.abort();
      operation.current = undefined;
    };
  }, [active, retry, lease]);

  if (!active || lease.signal.aborted) return null;
  if (!lease.ownerId) return <p role="status">请先登录 BetterMe，再发现和关注雇主。</p>;
  const changed = priorities.join("\n") !== list?.priorities.join("\n");
  const online = source === "search";
  const selected: JobSearchModelSelection | undefined = gpt ? {
    workspaceKey, rootScopeKey, runtime: { kind: "model", modelSettings: {
      provider: "openai-compatible", model: gpt.model, baseUrl: "https://api.openai.com/v1",
      apiKey: "", employerConnection: gpt.revision,
    } },
  } : model;
  const issue = modelIssue(selected);
  const busy = Boolean(stage);
  function save(edit: Parameters<typeof updateEmployerShortlist>[2]) {
    if (!list) return;
    try {
      lease.assert();
      setList(updateEmployerShortlist(storage, list, edit)); setError("");
      setNotice("priorities" in edit ? edit.priorities.length ? "已在本机保存排序偏好" : "已清除排序偏好"
        : "add" in edit ? "已关注 " + edit.add.name : "已取消关注");
    } catch (e) { setError(e instanceof Error ? e.message : "保存失败，请重试。"); }
  }

  function cancel() {
    operation.current?.abort(); operation.current = undefined; setStage("");
    setNotice("已停止后续操作。已发送的请求仍可能产生费用。");
  }
  async function chooseGPT() {
    if (operation.current || lease.signal.aborted) return;
    setError(""); setNotice("");
    if (gpt) { setGpt(undefined); return; }
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([lease.signal, controller.signal]);
    setStage("检查本机 GPT 连接");
    try {
      const connection = await defaultCareerTaskClient.employerOpenAI(signal);
      signal.throwIfAborted();
      if (connection) { setGpt(connection); setNotice("已选择 GPT API，仅用于当前雇主发现。"); }
      else setError("此账号尚未绑定本机 GPT API。未调用模型，请先配置本机连接。");
    } catch {
      if (!signal.aborted) setError("未能确认本机 GPT API 连接，请检查登录和 Agent 服务。");
    } finally {
      if (operation.current === controller) { operation.current = undefined; setStage(""); }
    }
  }
  async function run(name?: string) {
    if (operation.current || lease.signal.aborted) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([controller.signal, lease.signal]);
    setStage(name ? "搜索 " + name + " 的招聘入口" : "准备材料");
    setLinks(undefined); setNotice(""); setError("");
    try {
      if (name && channel) {
        const query = name + (/\p{Script=Han}/u.test(name) ? " 招聘 官网" : " careers");
        const found = await channel.search(query, signal);
        signal.throwIfAborted();
        setLinks({ name, results: found.results, partial: found.partial });
      } else if (!name && selected && (!online || channel)) {
        setRound(undefined);
        const value = await runEmployerDiscovery({ goal, ...(!online ? { excerpt, url: url.trim() || undefined } : {}) },
          selected, online ? channel : undefined, signal, label => { if (!signal.aborted) setStage(label); });
        signal.throwIfAborted();
        setRound(value);
      }
    } catch (e) {
      if (!signal.aborted && e instanceof EmployerChannelChanged) {
        setChannel(undefined); setError(e.message);
      } else if (!signal.aborted) setError(name ? "本次未能检索招聘入口，请稍后重试或用短公司名另行查找。"
        : e instanceof Error ? e.message : "未完成本轮发现，请重试。");
    } finally {
      if (operation.current === controller) { operation.current = undefined; setStage(""); }
    }
  }
  const actions: LeadActions = {
    busy, followed: list?.companies ?? [], canSave: Boolean(list && lease.ownerId), canSearch: !!channel, links,
    follow: add => save({ add }), remove: remove => save({ remove }), lookUp: name => { void run(name); },
  };
  return <section className="ed-panel" aria-label="发现雇主">
    <div className="ed-intro">
      <h3>先找到值得关注的公司</h3>
      <p>从公开材料找团队和业务线索，暂时没有合适岗位也能关注。</p>
    </div>
    {!!list?.companies.length && <details className="ed-disclosure">
      <summary><Bookmark size={14} aria-hidden/>已关注的雇主 · {list.companies.length}</summary>
      <FollowedEmployers actions={actions}/>
    </details>}
    {!list && <p className="ed-note" role="alert">无法读取关注清单，已保留本机原记录。</p>}
    <div className="ed-form" role="group" aria-label="本次发现条件">
      <label className="ed-field">寻找方向
        <textarea rows={2} value={goal} disabled={busy} onChange={e => setGoal(e.target.value)} maxLength={300}
          placeholder="输入地区、产品或业务方向，不用先知道公司名" required/>
      </label>
      <div className="ed-source" role="group" aria-label="线索来源">
        <button type="button" aria-pressed={online} onClick={() => setSource("search")} disabled={busy || !channel}>
          <Globe2 size={15} aria-hidden/>搜索公开资料</button>
        <button type="button" aria-pressed={!online} onClick={() => setSource("excerpt")} disabled={busy}>
          <FileText size={15} aria-hidden/>粘贴原文</button>
      </div>
      {!channel && !connecting && <div className="ed-row ed-caption">公开检索暂不可用，可分析已有材料
        <button type="button" className="js-btn-ghost js-btn-compact" onClick={() => {
          setError(""); setRetry(n => n + 1);
        }} disabled={busy}>重新连接</button></div>}
      {!online && <>
        <label className="ed-field">公开材料
          <textarea value={excerpt} onChange={e => setExcerpt(e.target.value)} rows={4} disabled={busy} maxLength={6000}
            placeholder="粘贴名录、报道、活动介绍等公开文字，去掉个人联系方式" required/>
        </label>
        <label className="ed-field">原文链接（选填）
          <input type="url" placeholder="https://" disabled={busy} value={url} onChange={e => setUrl(e.target.value)}/>
        </label>
      </>}
      <details className="ed-disclosure">
        <summary>排序偏好{priorities.length ? " · " + priorities.length + " 条" : "（可选）"}</summary>
        <label className="ed-field">每行一个偏好，从上到下排序
          <textarea value={preferences} rows={4} maxLength={820} disabled={busy} aria-invalid={!valid}
            onChange={e => { setPreferences(e.target.value); setNotice(""); }}
            placeholder="最多 8 行，每行 100 字。留空则不按个人偏好排序。"/>
        </label>
        <div className="ed-row">
          {valid ? <span className="ed-caption">只在本机按引文重排。修改即时生效，清空恢复原顺序。</span>
            : <span role="alert">最多 8 条，每条 100 字以内，请去掉联系方式、链接和密钥。</span>}
          {actions.canSave && <button type="button" className="js-btn-secondary js-btn-compact" disabled={!valid || !changed || busy}
            onClick={() => save({ priorities })}>{!priorities.length && changed ? "清除本机偏好" : "保存到本机"}</button>}
        </div>
      </details>
      <div className="ed-submit">
        <div className="ed-caption">
          <div className="ed-row">
            <strong>{gpt ? "OpenAI · " + gpt.model : issue ?? ("模型 · " + modelLabel)}</strong>
            <button type="button" disabled={busy} className="js-btn-ghost js-btn-compact" onClick={() => void chooseGPT()}>
              {gpt ? "切回当前模型" : "选择 GPT API"}</button>
          </div>
          <p>{online ? connecting ? "正在检查检索服务…" : channel ? channel.provider + " 接收公开关键词，最多 4 次检索。" : "需要先连接检索服务。"
            : "仅分析粘贴的材料，链接只作出处。"}
            模型接收方向和材料，{online ? "最多调用 " + (2 + MAX_EMPLOYER_REVIEWS) + " 次" : "调用 1 次"}。不附带排序偏好、简历或岗位库。{gpt && "GPT API 按用量计费。"}</p>
        </div>
        {busy ? <button key="cancel" type="button" className="js-btn-secondary" onClick={cancel}>停止</button> :
          <button key="discover" type="button" className="js-btn-primary" onClick={() => void run()}
            disabled={!valid || !!issue || goal.trim().length < 2 || (online ? !channel : !excerpt.trim())}>
            <Search size={15} aria-hidden/>{online ? "联网发现" : "分析摘录"}</button>}
      </div>
    </div>
    {busy && <p className="ed-row ed-status" role="status"><LoaderCircle size={16} aria-hidden/>{stage}</p>}
    {notice && <p className="ed-status" role="status">{notice}</p>}
    {error && <p className="ed-note" role="alert">{error}</p>}
    {ranked && <div ref={result} aria-live="polite"><EmployerLeads round={ranked} actions={actions}/></div>}
  </section>;
}
