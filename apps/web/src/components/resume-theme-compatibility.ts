import { getResumeTemplate, resolveResumeTemplate, SIGNATURE_TEMPLATE_IDS } from "./template-catalog";

/** Layouts retain their geometry. Source adaptations and signature originals keep their own ornaments. */
export function getResumeThemeCompatibility(templateId: string) {
  const template = getResumeTemplate(resolveResumeTemplate(templateId));
  const keepTemplateDecoration = template.source !== "original" || SIGNATURE_TEMPLATE_IDS.has(template.id);
  return { palette: true, typography: true, decoration: keepTemplateDecoration ? "template" as const : "full" as const };
}

export function recommendedResumeTheme(templateId: string): string {
  if (templateId === "en-ats" || /engineering|harvard|sb2nov|ink|mono|academic|blueprint|brutalist|tufte|rams|instrument/.test(templateId)) return "mono-minimal";
  if (/editorial|elegant|desert|creative|monograph|bauhaus|vermilion/.test(templateId)) return "editorial-warm";
  if (/modern|stackoverflow|tech|bento|spectrum/.test(templateId)) return "tech-teal";
  if (/classic|executive|professional|swiss|ivory/.test(templateId)) return "corporate-navy";
  return "forest-professional";
}
