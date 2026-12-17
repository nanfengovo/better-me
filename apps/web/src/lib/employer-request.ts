/** Route explicit employer discovery to an editable draft, never directly to an external provider. */
export function isEmployerDiscoveryRequest(message?: string): boolean {
  const text = message?.normalize("NFKC").trim();
  if (!text || text.length > 300 || /[\r\n?？]|怎么|如何|为什么|别帮|简历|手机|BOSS|iPhone|截图|视频|链接|https?:/iu.test(text)) return false;
  const search = text.replace(/^(?:(?:请你?|帮我|替我|给我|想要?|我想|先|麻烦你?)\s*)+/u, "");
  if (/^(?:找找?|寻找|发现|搜(?:索)?|筛选|查找|挖掘|推荐|列出)(?!到|过|了|不到)/u.test(search)) {
    const [subject, ...suffix] = search.split(/[,。!；;]/u);
    if (!/(?:雇主|公司|外企|企业|厂商)(?:名单|名录|清单|线索|有哪些|吧|们)?\s*$/u.test(subject ?? "")) return false;
    const remaining = suffix.join(" ").replace(/(?:不要求|无需|不需要|不必|未|没有|没|不)[^,。;!]{0,10}(?:在招(?:聘)?|招人|有?岗位|有?职位|招聘)/gu, "");
    return !/(?:岗位|职位|在招|投递|求职信|简章|JD|不要找|停止|不用搜)/iu.test(remaining);
  }
  return /^(?:please\s+)?(?:discover|find|list|search for)\s+[^!?.]{0,185}\b(?:employers|companies)\b/iu.test(text)
    && !/\b(?:roles?|jobs?|openings?|vacancies)\b/iu.test(text);
}
