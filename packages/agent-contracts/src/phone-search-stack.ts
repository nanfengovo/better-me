import { z } from "zod";

/** Only these public search labels may leave the résumé projection. */
export const PhoneSearchStackSchema = z.object({
  backend: z.enum([".NET", ".NET Core", "ASP.NET Core", "Java", "Node.js"]),
  frontend: z.enum(["Vue", "Vue 3", "React", "Angular"]),
}).strict();
export type PhoneSearchStack = z.infer<typeof PhoneSearchStackSchema>;

const targets = {
  dotnet: /(?:\.\s*net\b|dotnet\b|c\s*#)/iu,
  dotnetCore: /(?:\.\s*net|dotnet)\s*core\b/iu,
  aspnet: /\basp\s*\.\s*net\b/iu,
  java: /\bjava\b|spring\s*boot/iu,
  node: /\bnode(?:\.js)?\b|\bnestjs\b/iu,
  vue: /\bvue(?:\.js)?\s*[23]?\b/iu,
  vue2: /\bvue(?:\.js)?\s*2\b/iu,
  react: /\breact(?:\.js|js)?\b/iu,
  angular: /\bangular\b/iu,
};

export function supportsPhoneSearchStack(keyword: string, stack: PhoneSearchStack): boolean {
  const goal = keyword.normalize("NFKC");
  if (!/全[栈棧]|full[\s-]?stack/iu.test(goal)) return false;
  if (targets.dotnet.test(goal) && !stack.backend.includes(".NET")) return false;
  if (targets.dotnetCore.test(goal) && ![".NET Core", "ASP.NET Core"].includes(stack.backend)) return false;
  if (targets.aspnet.test(goal) && stack.backend !== "ASP.NET Core") return false;
  if (targets.java.test(goal) && stack.backend !== "Java") return false;
  if (targets.node.test(goal) && stack.backend !== "Node.js") return false;
  if (targets.react.test(goal) && stack.frontend !== "React") return false;
  if (targets.angular.test(goal) && stack.frontend !== "Angular") return false;
  if (targets.vue.test(goal) && !stack.frontend.startsWith("Vue")) return false;
  // Preserve an explicit Vue major version even when the résumé only says Vue.
  if (targets.vue2.test(goal)) return false;
  if (/\bvue(?:\.js)?\s*3\b/iu.test(goal) && stack.frontend !== "Vue 3") return false;
  // A stack outside the supported labels, e.g. Python full stack, keeps its original query.
  const residual = goal.replace(/全[栈棧]|full[\s-]?stack|(?:软件|开发|工程师|岗位|职位)|\b(?:web|developer|engineer)\b/giu, "")
    .replace(/(?:asp\s*)?(?:\.\s*net|dotnet)(?:\s*core)?|c\s*#|java\b|node(?:\.js)?\b|vue(?:\.js)?\s*3?|react(?:\.js|js)?|angular/giu, "");
  return !/[\p{L}\p{N}]/u.test(residual);
}

export function initialPhoneSearchQuery(keyword?: string, stack?: PhoneSearchStack): string | undefined {
  if (!keyword || !stack || !supportsPhoneSearchStack(keyword, stack)) return keyword;
  return `${stack.backend} ${stack.frontend} 全栈`;
}

export const PhoneSearchPreferences = z.object({
  city: z.string().trim().max(48),
  minMonthlyCny: z.number().int().positive().optional(),
}).strict();
export type PhoneSearchPreferences = z.infer<typeof PhoneSearchPreferences>;

export const PhoneSearchPreferenceSnapshot = z.object({
  revision: z.number().int().nonnegative(),
  fact: PhoneSearchPreferences.extend({
    confirmedAt: z.string().datetime(), source: z.literal("user_confirmation"),
  }).nullable(),
}).strict();
export type PhoneSearchPreferenceSnapshot = z.infer<typeof PhoneSearchPreferenceSnapshot>;
