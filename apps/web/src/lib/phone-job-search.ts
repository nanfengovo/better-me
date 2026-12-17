import type { PhoneSearchPreferences } from "@better-me/agent-contracts";
import type { ChatMessage } from "../services/agent-client";
import type { PhoneCollectSessionState, StartPhoneCollectionRequest } from "../services/phone-use-client";
import { captureIdentityLease } from "./identity";
import { interpretJobSearchTurn, isJobSearchRequest } from "./job-search-intent";
import { isEmployerDiscoveryRequest } from "./employer-request";
import { revealPhoneCollection, trackPhoneCollection } from "./phone-collection-notice";

type Translate = (zh: string, en: string) => string;
type PhoneCommand =
  | { action: "start"; query: string }
  | { action: "resume" | "pause" | "stop" | "review" | "status" };
type SearchRoute = PhoneCommand | "website" | undefined;

const channel = /BOSS\s*(?:直聘)?(?![a-z])|(?:用|在|通过|从)\s*(?:我的)?\s*(?:iPhone|手机)|手机(?:镜像|上|端|查岗)|iPhone\s*(?:镜像|上)/iu;
const lead = /^(?:(?:请你?|帮我|麻烦你?|替我|给我|先|直接|现在|在后台|后台|开始|启动)\s*)+/u;
const control = /^(继续|恢复|暂停|停止|结束|查看|打开|看看)(?:一下)?(?:刚才没完成的|刚才的?|上次的?|这一轮的?|这轮的?|本轮的?|当前的?|原来的?)?(?:手机|iPhone|BOSS(?:直聘)?)?(?:查岗|找岗|搜岗|岗位采集|职位采集)(?:任务)?(?:的)?(进度|结果)?$/iu;
const actions = { 继续: "resume", 恢复: "resume", 暂停: "pause", 停止: "stop", 结束: "stop" } as const;

/** Only an explicit, directly composed command can allocate the phone. */
export function routeJobSearch(text: string, direct: boolean, history: ChatMessage[] = []): SearchRoute {
  const clean = text.normalize("NFKC").trim().replace(/[!。]+$/u, "")
    .replace(/[,。]\s*(?:测试岗位|结果)?(?:不要|别|不用)(?:自动)?(?:导入(?:正式)?岗位库|投递|发消息)$/u, "");
  const compact = clean.replace(lead, "").replace(/\s+/gu, "").replace(/吧$/u, "");
  const match = direct && control.exec(compact);
  if (match) {
    const verb = match[1]!;
    if (Object.hasOwn(actions, verb)) return { action: actions[verb as keyof typeof actions] };
    return { action: match[2] === "结果" ? "review" : "status" };
  }
  if (direct && /^(?:打开|查看)(?:这一轮|这轮|本轮)(?:的)?(?:查岗|手机采集)?结果$/u.test(compact)
    && history.some(message => message.role === "assistant" && message.phoneCollectionSessionId)) {
    return { action: "review" };
  }
  if (!channel.test(clean) || /官网|官方网站|网页端|浏览器/u.test(clean)) {
    return (direct && isEmployerDiscoveryRequest(text)) || isJobSearchRequest(text) ? "website" : undefined;
  }
  const discussion = /[?“”「」『』"`>\n]|怎么|如何|为什么|可否|能否|是否|能不能|教程|技巧|方法|解释|讨论|举例|示例|帮我写|简历|面试|求职信|假如|如果|吗$|呢$/u;
  const outOfScope = /不要|别|禁止|先不|不想|不需要|不用|暂时不|已经|之前|投递|沟通|私信|发消息|联系|导入|安卓|Android|猎聘|智联|51job|LinkedIn/iu;
  if (!direct || clean.length > 240 || discussion.test(clean.replace(/>=/gu, "≥")) || outOfScope.test(clean)) return;
  const request = clean
    .replace(/(?:在|用|使用|通过|打开|到|去)?\s*(?:我的)?\s*(?:iPhone|手机镜像|手机|BOSS\s*(?:直聘)?)(?:\s*(?:上|里|中|端|APP))?\s*的?/giu, " ")
    .trim().replace(lead, "").trim();
  const start = /^(?:帮我)?(?:找找|找(?!到|过|了)|查找|寻找|搜索|搜搜|搜|查岗|查询|查|看看|看|采集|收集)(?:一下|一批)?\s*(.*)$/u.exec(request);
  if (!start || !/岗位|职位|查岗|找岗|工作|开发|后端|前端|全栈|工程师|经理|设计师|分析师|架构师|C#|\.NET|Java|Python/iu.test(clean)) return;
  return { action: "start", query: start[1]! };
}

const salary = /(?:月薪|薪资|工资)?\s*(?:不低于|不少于|至少|最低|>=|≥)?\s*(\d+(?:\.\d+)?)\s*(k|万|元)\s*(?:人民币)?(?:及?以上|起|\+)?/giu;
const count = /(?:找到|找满|满|收集到|采集到|目标)?\s*(\d+)\s*(?:个|条|份|家)(?:符合(?:要求|条件)?的?|合适的?)?(?:岗位|职位)?(?:后)?(?:就|再)?(?:通知我|提醒我|告诉我)?/gu;

export async function phoneJobCriteria(query: string, t: Translate) {
  const anyCity = /全国|(?:城市|地区|地点)不限/u.test(query);
  const anyPay = /(?:月薪|薪资|工资)不限|不限(?:月薪|薪资|工资)/u.test(query);
  const amounts = [...query.matchAll(salary)];
  const quantities = [...query.matchAll(count)];
  const maxJobs = Number(quantities[0]?.[1] ?? 15);
  if (quantities.length > 1 || maxJobs < 1 || maxJobs > 100 || /[零一二三四五六七八九十百两]+\s*(?:个|条|份)/u.test(query)) {
    throw new Error(t("请用 1 到 100 之间的数字指定本轮岗位数量。", "Use a number from 1 to 100 for the job count."));
  }
  const amount = amounts[0];
  const unit = amount?.[2]?.toLowerCase();
  const floor = amount && Number(amount[1]) * (unit === "k" ? 1000 : unit === "万" ? 10000 : 1);
  if (amounts.length > 1 || (amount && anyPay) || (floor !== undefined && (!Number.isSafeInteger(floor) || floor <= 0))
    || /年薪|日薪|时薪|以内|以下|不超过|至多|上限|美元|美金|[<≤]|\d\s*[-~至]\s*\d/u.test(query)) {
    throw new Error(t("请给出一个人民币月薪下限，例如月薪 25K 以上。", "Specify one minimum monthly salary in CNY, for example 25K or more."));
  }
  const target = query.replace(count, "").replace(salary, "")
    .replace(/(?:月薪|薪资|工资)不限|不限(?:月薪|薪资|工资)|全国|(?:城市|地区|地点)不限|通知我|提醒我/gu, "")
    .replace(/(C#)\s*(?:、|,|和|或|\/|与)\s*(\.NET)/giu, "$1 $2")
    .replace(/^[\s,]+|[\s,。]+$/gu, "").trim();
  if (/(?:月薪|薪资|工资|通知|提醒|[<>≥≤])|\d+\s*(?:条|份|个)/u.test(target)) {
    throw new Error(t("请核对搜索条件，分别写出岗位、城市、月薪下限和数量。", "Check the role, city, monthly salary floor and job count."));
  }
  const listOnly = /^(?:最新|推荐|当前)(?:的)?(?:职位|岗位)$/u.test(target);
  const { intent, question } = listOnly
    ? { intent: { region: "", role: "", rules: [], skills: [] }, question: undefined }
    : await interpretJobSearchTurn("找" + target.replace(/^(\.NET(?: Core)?)$/iu, "$1岗位"), undefined);
  if (question || intent.rules.length || intent.skills.length || (anyCity && intent.region)) {
    throw new Error(t("请核对本轮条件。手机查岗支持一个城市、岗位关键词、月薪下限和目标数量。", "Use one city, a role, a monthly salary floor and a target count for phone search."));
  }
  return {
    keyword: intent.role || undefined, maxJobs,
    city: anyCity ? null : intent.region || undefined,
    minMonthlyCny: anyPay ? null : floor,
  };
}

type Criteria = Awaited<ReturnType<typeof phoneJobCriteria>>;
export function phoneJobRequest(criteria: Criteria, requestId: string, preference?: PhoneSearchPreferences | null): StartPhoneCollectionRequest {
  const city = criteria.city === undefined ? preference?.city : criteria.city;
  const floor = criteria.minMonthlyCny === undefined ? preference?.minMonthlyCny : criteria.minMonthlyCny;
  return {
    requestId, platform: "boss", deviceType: "ios-continuity", autoRun: true, autoNavigate: true,
    maxJobs: criteria.maxJobs, openDetail: false, visionConsent: false,
    ...(criteria.keyword ? { keyword: criteria.keyword } : {}),
    ...(city ? { city } : {}), ...(floor ? { minMonthlyCny: floor } : {}),
  };
}

function describeSession(session: PhoneCollectSessionState, action: PhoneCommand["action"], t: Translate) {
  const count = `${session.jobs.length} / ${session.maxJobs}`;
  if (session.status === "running") {
    const filters = [session.city, session.keyword, session.minMonthlyCny && t(`月薪 ≥ ${session.minMonthlyCny} 元`, `≥ CNY ${session.minMonthlyCny}/mo`)].filter(Boolean);
    if (action === "start") {
      return [t("已启动 BOSS 直聘后台查岗", "Started BOSS search in the background"), ...filters,
        t(`目标 ${session.maxJobs} 个符合岗位`, `Target: ${session.maxJobs} matching jobs`),
        session.adaptiveScrollLimit && t(`按结果调整搜索，最多翻页 ${session.adaptiveScrollLimit} 次`,
          `Adaptive search, up to ${session.adaptiveScrollLimit} scrolls`)].filter(Boolean).join(" · ");
    }
    return [t("正在后台查看 BOSS 直聘", "Checking BOSS in the background"), ...filters, t(`符合 ${count}`, `${count} matched`)].join(" · ");
  }
  if (session.status === "paused_for_human") return session.pauseMessage || t(`查岗已暂停，符合 ${count}。`, `Paused with ${count} matched.`);
  if (session.status === "failed") return t("查岗遇到问题，请查看本轮的执行记录。", "Phone search failed. Check this run’s activity.");
  if (session.status === "stopped") return t(`已停止查岗，符合 ${count}。`, `Stopped with ${count} matched.`);
  return t(`本轮查岗已结束，符合 ${count}，可查看筛选依据。`, `Search ended with ${count} matched. Review the evidence for this run.`);
}

/** Reconcile a lost start receipt only for a direct retry of the same failed message. */
function originalRequestId(message: ChatMessage, history: ChatMessage[]) {
  let requestId = message.id;
  for (let i = history.length - 1; i > 0; i -= 2) {
    const error = history[i]!;
    const source = history[i - 1]!;
    if (error.role !== "assistant" || !/^(?:msg-err-|companion-error-)/u.test(error.id)
      || source.role !== "user" || !source.id.startsWith("phone-chat-") || source.content !== message.content) break;
    requestId = source.id;
  }
  return requestId;
}

/** Bind controls to this thread's last receipt. Never fall back to another thread's active device session. */
export async function executePhoneJobSearch(
  command: PhoneCommand, message: ChatMessage, history: ChatMessage[], signal: AbortSignal, t: Translate,
): Promise<ChatMessage> {
  const lease = captureIdentityLease();
  const scoped = AbortSignal.any([lease.signal, signal]);
  const api = await import("../services/phone-use-client");
  scoped.throwIfAborted();
  function phoneError(error: unknown): never {
    scoped.throwIfAborted();
    if (!(error instanceof Error)) throw error;
    throw new Error(api.formatPhoneUseErrorMessage(error.message, t), { cause: error });
  }
  let session: PhoneCollectSessionState;
  if (command.action === "start") {
    const criteria = await phoneJobCriteria(command.query, t);
    scoped.throwIfAborted();
    const saved = criteria.city === undefined || criteria.minMonthlyCny === undefined
      ? (await api.phoneSearchPreference(undefined, scoped)).fact : null;
    scoped.throwIfAborted();
    session = await api.startPhoneCollect(phoneJobRequest(criteria, originalRequestId(message, history), saved), scoped).catch(phoneError);
  } else {
    const sessionId = [...history].reverse().find(item => item.role === "assistant" && item.phoneCollectionSessionId)?.phoneCollectionSessionId;
    if (!sessionId) throw new Error(t("请从原对话或桌面查岗提醒打开对应任务。", "Open the task from its original conversation or desktop notification."));
    const current = await api.getPhoneCollectionStatus(sessionId, scoped);
    scoped.throwIfAborted();
    if (current?.sessionId !== sessionId) throw new Error(t("当前账号找不到这轮查岗记录。", "This account has no matching phone search."));
    session = current;
    if (command.action === "resume" && (current.status === "paused_for_human" || current.status === "failed") && !current.recoveryPending) {
      session = await api.resumePhoneCollection({ sessionId }, scoped).catch(phoneError);
    } else if (command.action === "pause" && current.status === "running") {
      session = await api.pausePhoneCollection({ sessionId }, scoped).catch(phoneError);
    } else if (command.action === "stop" && (current.status === "running" || current.status === "paused_for_human")) {
      session = await api.stopPhoneCollection({ sessionId }, scoped).catch(phoneError);
    }
    if (session.sessionId !== sessionId) throw new Error(t("任务回执与本轮查岗不一致。", "The receipt belongs to a different search."));
  }
  scoped.throwIfAborted();
  if (session.status === "idle" || session.sessionId === "phone-collect-session") {
    throw new Error(t("未收到查岗回执，请先查看手机任务进度。", "Check phone search activity to confirm whether it started."));
  }
  if (command.action === "review" || (command.action === "resume" && session.recoveryPending)) {
    revealPhoneCollection(session.sessionId);
  } else if (command.action !== "status") {
    trackPhoneCollection(session.sessionId);
  }
  return {
    id: `phone-reply-${message.id}`, role: "assistant", createdAt: new Date().toISOString(),
    phoneCollectionSessionId: session.sessionId, content: describeSession(session, command.action, t),
  };
}
