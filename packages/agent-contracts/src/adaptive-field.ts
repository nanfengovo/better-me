import { z } from "zod";
export const field = (length: number) => z.string().trim().min(1).max(length)
  .refine(value => !/[\p{Cc}]/u.test(value.replace(/[\n\r\t]/gu,"")) &&
    !/\x60{3}|~{3}|<\/?[a-z!][^>]*>|\b(?:javascript|data|file):|\b(?:tool_calls|function_call)\s*:/iu.test(value));
