import { z } from "zod";
import {
  EmployerPrioritiesSchema, EmployerSourceSchema, employerKey, publicExcerpt, type EmployerLead,
} from "./employer-evidence";

const bookmark = z.object({
  name: z.string().trim().min(2).max(120).refine(publicExcerpt),
  quote: z.string().trim().min(2).max(300).refine(publicExcerpt),
  source: EmployerSourceSchema.omit({ text: true, id: true }),
}).strict().refine(row => row.quote.includes(row.name));
const saved = z.object({
  priorities: EmployerPrioritiesSchema,
  companies: z.array(bookmark).max(200),
}).strict();
type List = z.infer<typeof saved>;
export type EmployerBookmark = List["companies"][number];
export const EMPLOYER_LIST_KEY = "betterme:employer-shortlist:v1";

export function readEmployerShortlist(storage: Storage): List {
  try {
    const raw = storage.getItem(EMPLOYER_LIST_KEY);
    if (raw === null) return { priorities: [], companies: [] };
    return saved.parse(JSON.parse(raw));
  } catch { throw new Error("无法读取关注清单，已保留原记录。"); }
}

/** One owner's explicit local choices. Saving a company never creates a role, a source or a job watch. */
export function updateEmployerShortlist(storage: Storage, previous: List, edit: { priorities: string[] } | { add: EmployerLead } | { remove: string }) {
  const current = readEmployerShortlist(storage);
  if (JSON.stringify(previous) !== JSON.stringify(current)) throw new Error("其他窗口已更新关注和偏好，请重新打开发现雇主。");
  if ("priorities" in edit) current.priorities = edit.priorities;
  else if ("remove" in edit) current.companies = current.companies.filter(item => employerKey(item.name) !== edit.remove);
  else {
    const lead = edit.add;
    if (current.companies.some(item => employerKey(item.name) === lead.key)) return current;
    if (current.companies.length >= 200) throw new Error("关注清单已满，请先移除不再关注的公司。");
    const evidence = lead.evidence.find(e => e.hint && lead.hint === e.hint) ?? lead.evidence[0]!;
    const { kind, title, url, publishedAt, observedAt } = evidence.source;
    current.companies.unshift({ name: evidence.name, quote: evidence.quote, source: { kind, title, observedAt,
      ...(url ? { url } : {}), ...(publishedAt ? { publishedAt } : {}) } });
  }
  const checked = saved.safeParse(current);
  if (!checked.success) throw new Error("请核对偏好和摘录。最多 8 行偏好，每行 100 字，不含联系方式或链接。");
  try { storage.setItem(EMPLOYER_LIST_KEY, JSON.stringify(checked.data)); }
  catch { throw new Error("未能在本机保存，请检查存储空间。"); }
  return checked.data;
}
