import { z } from "zod";
import { HttpUrlSchema, TimestampSchema } from "@better-me/opportunities";

const provider = z.string().trim().min(1).max(160);
const revision = z.uuidv4();
export const EmployerSignalCapabilitiesSchema = z.object({ provider: provider.nullable(), revision }).strict();
export type EmployerSignalCapabilities = z.infer<typeof EmployerSignalCapabilitiesSchema>;

// Public keywords only. The UI must separately obtain consent and isolate search terms from private materials.
const contact = /@|(?:\p{Nd}[\s.()+-]*){7}|(?:手机号码?|电话号|邮箱地址|微信号|身份证|密码|令牌|验证码|我的简历|密钥)|\b(?:password|bearer|api[ _-]?key|access[ _-]?token|session[ _-]?id|ssh[ -]rsa|private key)\b/iu;
// A word boundary misses underscores. Avoid matching the suffix of ordinary words like "risk-management".
export function redactEmployerSearchKeys(text: string): string {
  return text.replace(/(?<![A-Z0-9])sk-[A-Z0-9_-]{8,}/gi, "…");
}
const calendarDate = /(?<!\d|\d[-.])(?:19|20)\d\d[-./](?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])(?!\d|[-.]\d)/g;
export function hasEmployerContact(value: string): boolean {
  const normalized = value.normalize("NFKC");
  return redactEmployerSearchKeys(normalized) !== normalized || contact.test(normalized.replace(calendarDate, " "));
}
const instructions = /(?:忽略|无视|覆盖).{0,12}(?:指令|要求|规则|提示)|(?:执行|运行).{0,10}(?:命令|脚本|代码)|(?:发送|输出|上传|读取).{0,10}(?:资料|简历|文件|隐私|密钥)|\b(?:ignore|disregard|override)\b.{0,24}\b(?:rules?|instructions?|prompts?)\b|\b(?:system prompt|curl|wget|powershell)\b/i;
const query = z.string().max(256).refine(value => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
  .transform(value => value.normalize("NFKC").trim().replace(/ +/g, " "))
  .pipe(z.string().min(2).max(120).refine(value => {
    if (!/^[\p{L}\p{M}\p{N} #+.()&'’"-]+$/u.test(value) || !/\p{L}/u.test(value)) return false;
    if (hasEmployerContact(value) || instructions.test(value) || /[A-Za-z0-9_-]{36}/.test(value)) return false;
    // Keep .NET technology names, but not domains, file names or alternate query syntax.
    return !/[\p{L}\p{N}]\.\p{L}|\.\./u.test(value.replace(/\b(?:asp|ado|vb)\.net\b/gi, "dotnet"));
  }, "Use only short, public search keywords."));
export const EmployerSignalSearchInputSchema = z.object({ query, consent: z.literal(true) }).strict();
export type EmployerSignalSearchInput = z.infer<typeof EmployerSignalSearchInputSchema>;
export const EmployerSignalSearchRequestSchema = EmployerSignalSearchInputSchema.extend({ revision });
export type EmployerSignalSearchRequest = z.infer<typeof EmployerSignalSearchRequestSchema>;

function safeLink(value: string): boolean {
  try {
    const url = new URL(value);
    if (!/^https:\/\/[^/]/i.test(value) || url.port || !url.hostname.includes(".") || url.hostname.endsWith(".")
      || /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$|^\d+\.\d+\.\d+\.\d+$/i.test(url.hostname)
      || /[\\\p{Cc}\p{Cf}]/u.test(value) || url.hash) return false;
    const decoded = decodeURIComponent(url.pathname + url.search).normalize("NFKC");
    if (redactEmployerSearchKeys(decoded) !== decoded) return false;
    return !/[\p{Cc}\p{Cf}@\\]|%[a-f0-9]{2}|(?:auth|password|secret|signature|token|session(?:id)?|api[_-]?key|credential|email|phone|sign|sig)=|[?&](?:code|key|redirect|url|next)=|(?:^|\/)(?:login|sign-?in|register|unsubscribe)(?:[/?]|$)/iu.test(decoded);
  } catch { return false; }
}
export const EmployerSignalSchema = z.object({
  url: HttpUrlSchema.refine(safeLink),
  title: z.string().trim().min(1).max(300),
  snippet: z.string().trim().max(700),
  publishedAt: TimestampSchema.optional(),
}).strict();
export type EmployerSignal = z.infer<typeof EmployerSignalSchema>;
export const EmployerSignalSearchResultSchema = z.object({
  provider, observedAt: TimestampSchema, results: z.array(EmployerSignalSchema).max(8), partial: z.boolean().optional(),
}).strict();
export type EmployerSignalSearchResult = z.infer<typeof EmployerSignalSearchResultSchema>;
