import { resolveAgentPetCharacter } from "../../lib/agent-pet-characters";
import { usePetAgentSignal } from "../../lib/pet-agent-signal";
import { BUILTIN_PET_MEDIA_PACKS } from "../../lib/pet-media-store";
import { useUiPreferences } from "../../lib/ui-preferences";
import { AgentPetCharacter } from "../AgentPetCharacter";
import { agentPetEffortLabel } from "../AgentPetEffortBadge";
import { desktopIcons } from "../desktop/desktop-app-registry";
import "./agent-workspace-character-status.css";

export function AgentWorkspaceCharacterStatus() {
  const { agentIdentity, followAgentAvailable } = usePetAgentSignal();
  const { agentPetDisplay = "follow-agent", agentPetId = "pixar-corgi", t } = useUiPreferences();
  if (!followAgentAvailable) return null;

  const phase = agentIdentity?.phase ?? "standby";
  const state = phase === "running" ? "working" : phase === "attention" ? "attention" : "idle";
  const classic = agentPetDisplay === "classic";
  const character = agentPetDisplay === "follow-agent"
    ? resolveAgentPetCharacter(agentIdentity ?? {})
    : classic
      ? undefined
      : agentPetDisplay;
  const label = agentIdentity?.label ?? t("Agent 待命", "Agent on standby");
  const stateLabel = phase === "running"
    ? t("执行中", "Running")
    : phase === "attention"
      ? t("待关注", "Needs attention")
      : undefined;
  const effortForm = character === agentIdentity?.family ? agentIdentity?.effortForm : undefined;
  const effortLabel = effortForm && effortForm !== "default" ? agentPetEffortLabel[effortForm] : undefined;

  return (
    <div className="agent-workspace-character-status" role="status" aria-atomic="true" data-phase={phase}
      title={[label, stateLabel, effortLabel].filter(Boolean).join(" · ")}
    >
      <span className="agent-workspace-character-portrait">
        {character
          ? <AgentPetCharacter character={character} state={state} effortForm={effortForm} avatar />
          : <img src={BUILTIN_PET_MEDIA_PACKS[agentPetId]?.poster ?? desktopIcons.agent} width={26} height={26} alt="" draggable={false} />}
      </span>
      <span className="agent-workspace-character-label">{label}</span>
      {effortLabel && <span className="agent-workspace-character-phase">{effortLabel}</span>}
      {stateLabel && <span className="agent-workspace-character-phase">{stateLabel}</span>}
    </div>
  );
}
