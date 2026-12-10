import { agentCharacterEffortAssetPath } from "@better-me/agent-contracts/agent-character-art";
import { useCallback, useState, type CSSProperties } from "react";
import { AgentPetPoseTransition } from "./AgentPetPoseTransition";
import { AgentPetEffortBadge, type AgentPetEffortForm } from "./AgentPetEffortBadge";
import {
  AGENT_TASK_POSES, agentArtUrl, agentPortraitUrl, resolveAgentPetArtwork,
  type AgentArtPose, type AgentPetCharacterId, type AgentPetCharacterState,
} from "../lib/agent-pet-characters";
import { publicAssetUrl } from "../lib/public-assets";
import "./agent-pet-character.css";

export function AgentPetCharacter({
  character, state = "idle", pose, thumbnail = false, avatar = false, floating = false, motion = true, effortForm, detail = false, onArtworkLoad,
}: {
  character: AgentPetCharacterId;
  state?: AgentPetCharacterState;
  pose?: AgentArtPose;
  thumbnail?: boolean;
  avatar?: boolean;
  floating?: boolean;
  motion?: boolean;
  effortForm?: AgentPetEffortForm;
  detail?: boolean;
  onArtworkLoad?: () => void;
}) {
  const { accent, pack, portrait, monogram } = resolveAgentPetArtwork(character);
  const image = pose ?? (thumbnail ? "thumbnail" : avatar ? "portrait" : effortForm === "default" ? "idle" : AGENT_TASK_POSES[state]);
  const baseSrc = pack ? agentArtUrl(pack, image) : portrait && agentPortraitUrl(portrait);
  const effortPath = agentCharacterEffortAssetPath(character, effortForm);
  const variant = detail ? "detail" : thumbnail ? "thumbnail" : undefined;
  const alternatePath = variant && agentCharacterEffortAssetPath(character, effortForm, variant);
  const detailPortrait = detail && portrait ? agentPortraitUrl(portrait, true) : undefined;
  const [failedSources, setFailedSources] = useState<ReadonlySet<string>>(() => new Set());
  const available = (url: string | undefined) => url && !failedSources.has(url);
  const effortSrc = [alternatePath && publicAssetUrl(alternatePath), effortPath && publicAssetUrl(effortPath)].find(available);
  const src = effortSrc ?? [detailPortrait, baseSrc].find(available);
  const onArtworkError = useCallback(() => {
    if (src) setFailedSources(sources => new Set(sources).add(src));
  }, [src]);

  return (
    <span
      className="agent-pet-character"
      data-character={character}
      data-artwork={src ? pack ?? portrait : undefined}
      data-effort-form={effortForm}
      data-effort-artwork={Boolean(effortSrc) || undefined}
      data-state={state}
      data-avatar={avatar || undefined}
      data-floating={floating || undefined}
      style={{ "--agent-character-accent": accent } as CSSProperties}
      aria-hidden="true"
    >
      {src && floating && pack && !effortSrc
        ? <AgentPetPoseTransition key={pack} pack={pack} src={src} idle={image === "idle"} motion={motion} onError={onArtworkError} />
        : src ? <img key={src} className="agent-pet-character-image" src={src} alt="" draggable={false}
            loading={thumbnail ? "lazy" : undefined} decoding="async" onLoad={onArtworkLoad} onError={onArtworkError} />
        : <span className="agent-pet-character-monogram">{monogram}</span>}
      {effortForm && !effortSrc && <AgentPetEffortBadge form={effortForm} />}
      <span className="agent-pet-character-indicator" />
    </span>
  );
}
