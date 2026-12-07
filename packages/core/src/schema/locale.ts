import { z } from "zod";

const LocalizedStringBaseSchema = z.object({
  zh: z.string().optional(),
  en: z.string().optional(),
});

const LocalizedStringNormalizedSchema = LocalizedStringBaseSchema.superRefine(
  (value, ctx) => {
    const hasZhString = typeof value.zh === "string";
    if (hasZhString && value.zh!.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zh"],
        message: "zh must not be an empty string",
      });
      return;
    }
    const hasZhText = hasZhString && value.zh!.trim().length > 0;
    const hasEnText = typeof value.en === "string" && value.en.trim().length > 0;
    if (hasEnText && !hasZhString) return;
    if (!hasZhString) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zh"],
        message: "At least one of zh or en must be non-empty",
      });
      return;
    }
    if (value.en !== undefined && !hasZhText && !hasEnText) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zh"],
        message: "At least one of zh or en must be non-empty",
      });
    }
  },
).transform((value): { zh: string; en?: string } => {
  const zh = typeof value.zh === "string" ? value.zh : (value.en as string);
  return value.en !== undefined ? { zh, en: value.en } : { zh };
});

/** Homologous bilingual text — one fact, two locales (never two inventing sources). */
export const LocalizedStringSchema = Object.assign(
  LocalizedStringNormalizedSchema,
  {
    partial: LocalizedStringBaseSchema.partial.bind(LocalizedStringBaseSchema),
  },
) as typeof LocalizedStringNormalizedSchema & {
  partial: typeof LocalizedStringBaseSchema.partial;
};

export type LocalizedString = z.infer<typeof LocalizedStringSchema>;

export const LocaleSchema = z.enum(["zh", "en"]);
export type Locale = z.infer<typeof LocaleSchema>;

export function pickLocale(
  value: LocalizedString,
  locale: Locale,
): string {
  if (locale === "en" && value.en?.trim()) return value.en;
  return value.zh;
}
