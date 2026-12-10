import { Check, Crosshair, Pin } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  AGENT_ART_POSES, AGENT_PET_CHARACTERS, resolveAgentPetArtwork,
  type AgentArtPose, type AgentPetCharacterId, type AgentPetCharacterState,
} from "../lib/agent-pet-characters";
import type { PetAgentIdentity } from "../lib/pet-agent-identity";
import { useUiPreferences, type AgentPetDisplay } from "../lib/ui-preferences";
import { AgentPetCharacter } from "./AgentPetCharacter";
import type { AgentPetEffortForm } from "./AgentPetEffortBadge";
import "./agent-pet-roles.css";

function OriginalArtPreview({ character, state, effortForm }: {
  character: AgentPetCharacterId;
  state: AgentPetCharacterState;
  effortForm?: AgentPetEffortForm;
}) {
  const { locale, t } = useUiPreferences();
  const { pack, portrait } = resolveAgentPetArtwork(character);
  const [pose, setPose] = useState<AgentArtPose>();
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      <div className="agent-pet-role-preview" data-original={Boolean(pack || portrait)}>
        <AgentPetCharacter character={character} state={state} pose={pose} effortForm={pose ? undefined : effortForm}
          onArtworkLoad={() => setLoaded(true)} />
      </div>
      {pack && loaded && <div className="agent-pet-art-details">
        <small>
          {t("画师", "Art by")} <a href={`https://genderswapai.com/zh-CN/ai-gijinka/${pack}`} target="_blank" rel="noreferrer">ZipZipPipe</a>
          {pack === "deepseek" && <> · {t("原设", "Design by")} 上善无形 · <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a></>}
        </small>
        <select aria-label={t("仅预览姿势", "Preview pose")} value={pose ?? ""}
          onChange={event => {
            const value = event.target.value;
            setPose(Object.hasOwn(AGENT_ART_POSES, value) ? value as AgentArtPose : undefined);
          }}>
          <option value="">{t("当前形态", "Current form")}</option>
          {Object.entries(AGENT_ART_POSES).map(([id, names]) => <option key={id} value={id}>{names[locale === "zh" ? 0 : 1]}</option>)}
        </select>
      </div>}
    </>
  );
}

export function AgentPetRolePicker({ display, character, matchedCharacter, identity, state, hasModel, modelControls, onChange }: {
  display: AgentPetDisplay;
  character?: AgentPetCharacterId;
  matchedCharacter: AgentPetCharacterId;
  identity?: PetAgentIdentity;
  state: AgentPetCharacterState;
  hasModel?: boolean;
  modelControls?: ReactNode;
  onChange: (display: AgentPetDisplay) => void;
}) {
  const { locale, t } = useUiPreferences();
  const followsAgent = display === "follow-agent";
  const phase = identity?.phase;
  const status = phase === "running"
    ? t("执行中", "Running")
    : phase === "attention"
      ? t("待关注", "Needs attention")
      : identity
        ? t("已选中", "Selected")
        : t("待命", "Standby");
  return (
    <>
      <div className="agent-pet-role-mode" aria-label={t("角色显示方式", "Character display mode")}>
        <button type="button" aria-pressed={followsAgent} onClick={() => onChange("follow-agent")}>
          <Crosshair size={14} aria-hidden="true" />{t("跟随 Agent", "Follow Agent")}
        </button>
        <button type="button" aria-pressed={!followsAgent} onClick={() => followsAgent && onChange(matchedCharacter)}>
          <Pin size={14} aria-hidden="true" />{t("固定角色", "Fixed character")}
        </button>
      </div>
      <div className="agent-pet-role-summary" data-phase={phase ?? "standby"}>
        {character && !hasModel && <OriginalArtPreview key={character} character={character} state={state}
          effortForm={character === identity?.family ? identity.effortForm : undefined} />}
        <div className="agent-pet-role-copy" role="status" aria-atomic="true">
          <span className="agent-pet-role-status"><i aria-hidden="true" />{status}</span>
          <strong>{identity?.provider ?? "BetterMe"}</strong>
          {identity?.model && <small title={identity.model}>{identity.model}</small>}
        </div>
      </div>
      {modelControls}
      {!followsAgent && (
        <div className="agent-pet-role-grid" role="group" aria-label={t("Agent 角色", "Agent characters")}>
          {AGENT_PET_CHARACTERS.map(item => (
            <button type="button" key={item.id} aria-pressed={item.id === character} onClick={() => onChange(item.id)}>
              <span className="agent-pet-role-thumb"><AgentPetCharacter character={item.id} thumbnail /></span>
              <span>{item.name[locale]}</span>
              {item.id === character && <Check size={12} className="agent-pet-role-check" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
