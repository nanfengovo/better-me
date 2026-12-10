import { AGENT_CHARACTER_EFFORT_FORMS } from "@better-me/agent-contracts/agent-character-art";
import { Maximize2, X } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { AgentPetCharacter } from "../AgentPetCharacter";
import { agentPetEffortLabel, type AgentPetEffortForm } from "../AgentPetEffortBadge";
import { getAgentPetCharacter, type AgentPetCharacterId } from "../../lib/agent-pet-characters";
import "./thinking-character-preview.css";

export function ThinkingCharacterPreview({
  character, effortForm, locale, onSelect, supportedForms,
}: {
  character: AgentPetCharacterId;
  effortForm: AgentPetEffortForm;
  locale: "zh" | "en";
  onSelect?: (form: AgentPetEffortForm) => void;
  supportedForms?: readonly AgentPetEffortForm[];
}) {
  const [detailView, setDetailView] = useState<AgentPetEffortForm | "current">();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement>(null);
  const titleId = useId();
  const controlled = Boolean(onSelect);
  const detailForm = !detailView || detailView === "current" ? effortForm : detailView;
  const name = getAgentPetCharacter(character).name[locale];
  const zh = locale === "zh";
  const originalLabel = zh ? "原画" : "Original";
  const actionLabel = controlled ? (zh ? "推理等级和立绘预览" : "Reasoning levels and artwork") : (zh ? "思考形态预览" : "Thinking form previews");

  function openDetail(trigger: HTMLElement, initial: NonNullable<typeof detailView> = controlled ? "current" : effortForm) {
    if (!dialog.current || dialog.current.open) return;
    opener.current = trigger;
    setDetailView(initial);
    dialog.current.showModal();
  }

  function selectForm(next: AgentPetEffortForm, viewingDetail: boolean, trigger: HTMLElement) {
    if (next === "default" || !onSelect) {
      if (viewingDetail) setDetailView(next);
      else openDetail(trigger, next);
    } else if (!supportedForms || supportedForms.includes(next)) {
      if (viewingDetail) setDetailView("current");
      onSelect(next);
    }
  }

  function closeDetail() {
    setDetailView(undefined);
    opener.current?.focus();
  }

  function handleDetailKey(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if (event.key !== "Escape") return;
    event.preventDefault();
    dialog.current?.close();
  }

  function formButtons(viewingDetail = false) {
    const displayed = viewingDetail ? detailForm : effortForm;
    return (
      <div className="bm-thinking-forms" role="group" aria-label={actionLabel}>
        {AGENT_CHARACTER_EFFORT_FORMS.map(tier => {
          const original = tier === "default";
          const label = original ? originalLabel : agentPetEffortLabel[tier];
          const unavailable = !original && controlled && supportedForms && !supportedForms.includes(tier);
          const buttonLabel = original
            ? zh ? "查看原画" : "View original artwork"
            : controlled
            ? zh ? `切换到 ${label}` : `Set ${label} reasoning level`
            : zh ? `预览 ${label} 形态` : `Preview ${label} form`;
          return (
            <button key={tier} type="button" className="bm-thinking-form" aria-label={buttonLabel}
              aria-pressed={displayed === tier} data-preview-form={tier} disabled={unavailable}
              aria-haspopup={!viewingDetail && (original || !controlled) ? "dialog" : undefined}
              title={unavailable ? zh ? "此模型未开放该档位" : "Unavailable for this model" : undefined}
              onClick={event => selectForm(tier, viewingDetail, event.currentTarget)}>
              <span className="bm-thinking-form-art">
                <AgentPetCharacter character={character} effortForm={tier} motion={false} thumbnail />
              </span>
              <span className="bm-thinking-form-label">{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="bm-thinking-character" data-character-preview={character} data-current-form={effortForm}>
      <div className="bm-thinking-character-stage">
        <div className="bm-thinking-character-toolbar">
          <div className="bm-thinking-character-caption" aria-live="polite">
            <strong>{name}</strong>
            <span>{agentPetEffortLabel[effortForm]}</span>
          </div>
          <button type="button" className="bm-character-detail-button" aria-haspopup="dialog"
            aria-label={zh ? "查看高清大图" : "View full-size artwork"} title={zh ? "查看高清大图" : "View full-size artwork"}
            onClick={event => openDetail(event.currentTarget)}>
            <Maximize2 size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="bm-thinking-character-stage-art">
          <AgentPetCharacter character={character} effortForm={effortForm} motion={false} />
        </div>
      </div>
      {formButtons()}
      <dialog ref={dialog} className="bm-character-detail" aria-labelledby={titleId}
        onClose={closeDetail} onKeyDown={handleDetailKey}
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        {detailView && (
          <div className="bm-character-detail-content">
            <div className="bm-thinking-character-toolbar">
              <div className="bm-thinking-character-caption">
                <strong id={titleId}>{name}</strong>
                <span aria-live="polite">{detailForm === "default" ? originalLabel : detailView === "current" ? agentPetEffortLabel[detailForm]
                  : zh ? `预览 ${agentPetEffortLabel[detailForm]}` : `${agentPetEffortLabel[detailForm]} preview`}</span>
              </div>
              <button type="button" className="bm-character-detail-button" aria-label={zh ? "关闭大图" : "Close artwork"}
                onClick={() => dialog.current?.close()}><X size={19} aria-hidden="true" /></button>
            </div>
            <div className="bm-character-detail-art">
              <AgentPetCharacter character={character} effortForm={detailForm} motion={false} detail />
            </div>
            {formButtons(true)}
          </div>
        )}
      </dialog>
    </div>
  );
}
