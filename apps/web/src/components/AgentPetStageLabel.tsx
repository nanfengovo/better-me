import type { PetAgentIdentity } from "../lib/pet-agent-identity";
import { useUiPreferences } from "../lib/ui-preferences";
import "./agent-pet-float-stage.css";

export function AgentPetStageLabel({ identity, characterName }: {
  identity?: PetAgentIdentity;
  characterName?: string;
}) {
  const { t } = useUiPreferences();
  const name = identity?.provider ?? characterName ?? "BetterMe Agent";
  const state = identity?.phase === "running" ? t("执行中", "Running") :
    identity?.phase === "attention" ? t("待关注", "Needs attention") : undefined;
  return (
    <div className="agent-pet-role-indicator agent-pet-stage-label" role="status" aria-atomic="true"
      title={[name, identity?.model, state].filter(Boolean).join(" · ")}>
      <span className="agent-pet-stage-primary">
        <i aria-hidden="true" />
        <strong>{name}</strong>
        {state && <small>{state}</small>}
      </span>
      {identity?.model && <span className="agent-pet-stage-model">{identity.model}</span>}
    </div>
  );
}
