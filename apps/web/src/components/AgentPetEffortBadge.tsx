/** @jsxRuntime automatic */
import type { AgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";
import "./agent-pet-effort-badge.css";

export type AgentPetEffortForm = AgentCharacterEffortForm;

export const agentPetEffortLabel: Record<AgentPetEffortForm, string> = {
  default: "Default",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
};

export function AgentPetEffortBadge({ form = "default" }: { form?: AgentPetEffortForm }) {
  return <span className="agent-pet-effort-badge" data-effort-form={form} aria-hidden="true" />;
}
