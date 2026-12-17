import { z } from "zod";

// The shared ACP service's plan mode still offers tools. The same adapter
// can be selected directly, through a native account slot or by routing.
export function supportsEmployerDiscoveryRuntime(binding: { id: string }): boolean {
  return !/^(?:(?:native|unified):)?antigravity(?:$|[:@])/.test(binding.id);
}

/** One read-only decision. Only the caller can resolve S-ids and verify exact quotes. */
export const EmployerDiscoveryStepSchema = z.object({
  queries: z.array(z.string().regex(/\S/).max(120)).max(2),
  leads: z.array(z.object({
    name: z.string().min(2).max(120).refine(name => name.trim().length >= 2),
    sourceId: z.string().regex(/^S[1-9][0-9]{0,2}$/),
    quote: z.string().regex(/\S/).max(300),
    preference: z.number().int().min(0).max(8),
    preferenceQuote: z.string().max(240),
    question: z.string().max(180),
  }).strict()).max(12),
}).strict();
export type EmployerDiscoveryStep = z.infer<typeof EmployerDiscoveryStepSchema>;
