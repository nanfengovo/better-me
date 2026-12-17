/** @jsxRuntime automatic */
import { Bookmark, Check, ExternalLink, Search } from "lucide-react";
import type { DiscoveryRound } from "../lib/employer-discovery";
import { employerKey, historicalSource, type EmployerLead, type EmployerSource } from "../lib/employer-evidence";
import type { EmployerBookmark } from "../lib/employer-shortlist";
import type { EmployerSignal } from "@better-me/source-adapters/browser-contracts";

type DisplaySource = EmployerBookmark["source"];
function SourceLink({ url, label }: { url: string; label: string }) {
  return <a className="ed-link" href={url} target="_blank" rel="noopener noreferrer">{label}<ExternalLink size={12} aria-hidden/></a>;
}
function Attribution({ source }: { source: DisplaySource }) {
  const { kind, url, observedAt, publishedAt } = source;
  return <div className="ed-attribution">
    {url && <SourceLink url={url} label={new URL(url).hostname}/>}
    {kind === "excerpt" ? <span>手动摘录 · 未比对原页</span> : <span>{publishedAt ? "发布于 " + publishedAt.slice(0, 10) : "发布日期未知"}</span>}
    <span>{kind === "excerpt" ? "摘录于 " : "检索于 "}{observedAt.slice(0, 10)}</span>
  </div>;
}
function Sources({ sources }: { sources: EmployerSource[] }) {
  return <ol className="ed-list">{sources.map(item => <li key={item.id}>
    <strong>{item.id} · {item.title}</strong>
    {item.text && <p>{item.text}</p>}
    <Attribution source={item}/>
  </li>)}</ol>;
}

export type LeadActions = {
  busy: boolean; canSave: boolean; canSearch: boolean;
  followed: EmployerBookmark[];
  follow: (lead: EmployerLead) => void; remove: (key: string) => void;
  lookUp: (name: string) => void;
  links?: { name: string; results: EmployerSignal[]; partial?: boolean };
};
function CompanyActions({ name, actions, lead }: { name: string; actions: LeadActions; lead?: EmployerLead }) {
  const key = employerKey(name), following = actions.followed.some(f => employerKey(f.name) === key);
  const links = actions.links?.name === name ? actions.links : undefined;
  return <>
    <div className="ed-row">
      {actions.canSave && (following
        ? <button type="button" aria-label={"取消关注 " + name} className="js-btn-saved" onClick={() => actions.remove(key)}>
          <Check size={14} aria-hidden/>取消关注</button>
        : lead && <button type="button" aria-label={"关注 " + name} className="js-btn-secondary" onClick={() => actions.follow(lead)}>
          <Bookmark size={14} aria-hidden/>关注雇主</button>)}
      {actions.canSearch && <button type="button" className="js-btn-ghost" onClick={() => actions.lookUp(name)}
        aria-label={"搜索 " + name + " 的招聘入口"} disabled={actions.busy}><Search size={14} aria-hidden/>搜招聘入口</button>}
    </div>
    {links && <div className="ed-followup">
      <p role="status">{links.results.length ? "相关网页，需核对招聘主体和有效期" : "本次没有找到可用入口，招聘情况仍待核实。"}{links.partial && " · 结果不完整"}</p>
      {links.results.map(hit => <div key={hit.url}><SourceLink url={hit.url} label={hit.title}/><small>{new URL(hit.url).hostname}</small></div>)}
    </div>}
  </>;
}

export function FollowedEmployers({ actions }: { actions: LeadActions }) {
  return <ol className="ed-list">{actions.followed.map(entry => <li key={employerKey(entry.name)}>
    <strong>{entry.name}</strong><p>{entry.quote}</p><Attribution source={entry.source}/>
    <CompanyActions name={entry.name} actions={actions}/>
  </li>)}</ol>;
}

const issues = { partial: "结果不完整", limited: "次数受限，已停止", failed: "未能读取", blocked: "需要人工验证，已停止" };

export function EmployerLeads({ round, actions }: { round: DiscoveryRound; actions: LeadActions }) {
  const { leads, attempts, sources } = round;
  const failed = attempts.some(a => a.issue && a.issue !== "partial");
  return <section className="ed-results" aria-label="雇主发现结果">
    <h3>{!leads.length && (round.modelFailed || failed) ? "本轮发现未完成" : leads.length + " 条雇主线索"}</h3>
    <p className="ed-caption">同名线索放在一起。招聘、学历和实际工时都需另行核实。关注仅保存在本机。</p>
    {(failed || round.modelFailed || !!round.unread || !!round.rejected || !!round.invalidQueries || !!round.filtered) &&
      <p className="ed-note" role="status">
        {failed && "部分检索失败，请查看检索记录。"}
        {round.modelFailed && (round.modelNotice ?? "模型未完成本轮结构化分析，请检查模型连接或缩小范围。")}
        {!!round.unread && "另有 " + round.unread + " 份材料未经模型分析，可展开查看。"}
        {!!round.invalidQueries && "已拦截 " + round.invalidQueries + " 条不合规检索词。"}
        {!!round.rejected && "已排除 " + round.rejected + " 条无法核对的引用。"}
        {!!round.filtered && "已过滤 " + round.filtered + " 条可能含敏感信息的摘要。"}
      </p>}
    {!!(attempts.length || sources.length) && <details className="ed-disclosure">
      <summary>{attempts.length ? attempts.length + " 次检索 · " : ""}{sources.length} 份材料与来源</summary>
      {attempts.map(a => <p key={a.query}>{a.query} · 新增 {a.count} 条{a.issue && " · " + issues[a.issue]}</p>)}
      <Sources sources={sources}/>
    </details>}
    {!leads.length && !round.modelFailed && !failed &&
      <p>没有提取到可逐字核对的雇主。可换更宽的方向，或直接粘贴公开名录和报道。</p>}
    <ol className="ed-list">{leads.map(lead => {
      const first = lead.evidence.find(item => item.hint && item.hint === lead.hint) ?? lead.evidence[0]!;
      const other = lead.evidence.filter(item => item !== first);
      return <li key={lead.key}>
        <div className="ed-row"><h4>{lead.name}</h4>
          {lead.hint ? <span className="ed-match">偏好 {lead.hint.rank} · 文字提及</span> :
            <span className="ed-caption">{lead.evidence.every(e => historicalSource(e.source)) ? "历史线索" : "偏好待核实"}</span>}
        </div>
        <p>{first.quote}</p><Attribution source={first.source}/>
        {lead.hint && <p className="ed-caption">对应「{lead.hint.label}」的原文 · {lead.hint.basis}</p>}
        {!!other.length && <details><summary>另有 {other.length} 段引文</summary>{other.map((item, i) =>
          <div key={i}><p>{item.quote}</p><Attribution source={item.source}/></div>)}</details>}
        {first.question && <p className="ed-question">建议追问 · {first.question}</p>}
        <CompanyActions name={lead.name} lead={lead} actions={actions}/>
      </li>;
    })}</ol>
  </section>;
}
