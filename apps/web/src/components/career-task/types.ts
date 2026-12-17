import { type RefObject } from "react";
import { type LlmConfig, type ProjectedResume } from "@better-me/core";
import { type CareerTask, type ResumeEditContext } from "@better-me/agent-contracts";
import type { DocumentVersion } from "@better-me/storage";
import { type CareerJobRequest } from "../../lib/career-task-session";
import type { CareerWritingFocus } from "../../lib/career-task-focus";
import type { WorkspaceReceiptRequest, WorkspaceReceiptInspection } from "../../lib/career-task-reconciliation";
import { type CareerTaskClient } from "../../services/career-task-client";
export interface CareerTaskPanelProps {
  initialTaskId?: string;
  initialRestoreSequence?: number;
  workspaceKey: string;
  job?: CareerJobRequest | null;
  resumeFields?: ResumeEditContext;
  sourceResumeId?: string;
  sourceResumeName?: string;
  sourceFingerprint?: string;
  llmConfig?: LlmConfig;
  sourceOpportunityId?: string;
  sourceProjection?: ProjectedResume;
  projectDelivery?: (omitted: string[]) => ProjectedResume | undefined;
  onSwitchJobLanguage?: (jobId: string, sourceId: string, locale: "zh" | "en") => void;
  onSelectJobBase?: (id: string) => void;
  onEditJobResume?: (id: string) => void;
  onOpenAiConfig?: () => void;
  onEditionAction?: (resumeId: string, action: "preview" | "export" | "apply") => void;
  onSave?: (
    task: CareerTask,
    approvedPatchIds: string[],
    acknowledgedSemanticPatchIds: string[],
    omittedClaimIds?: string[],
  ) => Promise<{ versionId: string; receiptId?: string }>;
  onCommitFact?: (task: CareerTask, fact: CareerTask["facts"][number]) => Promise<void>;
  onReconcile?: (task: CareerTask, request: WorkspaceReceiptRequest) => Promise<WorkspaceReceiptInspection>;
  onCaptureSourceVersion?: (
    resumeId: string,
    fingerprint: string,
    reference: string,
    onRollback?: (release: () => Promise<void>) => void,
  ) => Promise<string | undefined>;
  onReadSourceVersion?: (task: CareerTask) => Promise<DocumentVersion | undefined>;
  onShareSource?: (task: CareerTask) => Promise<CareerTask>;
  onProtectSourceVersion?: (task: CareerTask, reference: string, retain: boolean) => Promise<void>;
  initialObjective?: string;
  client?: CareerTaskClient;
  pollIntervalMs?: number;
  initialFocus?: CareerWritingFocus;
  initialTextWorkflow?: boolean;
  onTaskChange?: (task: CareerTask | undefined) => void;
}
export type EditionReceiver = (task: CareerTask, versionId: string) => void;
export interface TaskSessionProps extends CareerTaskPanelProps {
  slot: string;
  localJob: CareerTaskPanelProps["job"];
  setLocalJob: (job: CareerTaskPanelProps["job"]) => void;
  invalidJob?: CareerTaskPanelProps["job"];
  editionReceiver: RefObject<EditionReceiver | undefined>;
  pickerFocusPending: RefObject<boolean>;
  client: CareerTaskClient;
}
