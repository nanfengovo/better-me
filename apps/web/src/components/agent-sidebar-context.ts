import { createContext, useContext } from "react";
import type { CareerTask } from "@better-me/agent-contracts";
import type { CareerWritingFocus } from "../lib/career-task-focus";
import type { UnderstandingClient } from "../services/understanding-client";
import type { AgentLesson } from "./AgentWorkflowGuide";

export type AgentSidebarTab = "conversation" | "memory" | "settings";
export type AgentSidebarConversation = "writing" | "companion" | "task";
export type AgentSidebarTaskRequest = {
  inspect?: { id: string; key: string; restoreSequence?: number };
  job?: { id?: string; title: string; company?: string; description: string; version?: string } | null;
  objective?: string;
  focus?: CareerWritingFocus;
};
export type AgentSidebarSurface =
  | AgentSidebarConversation
  | "job-review"
  | "memory"
  | "writing-settings"
  | "companion-settings"
  | "tools";

export type AgentSidebarValue = {
  open: boolean;
  toolsSettingsActive: boolean;
  setToolsSettingsActive: (active: boolean) => void;
  tab: AgentSidebarTab;
  conversation: AgentSidebarConversation;
  show: (tab?: AgentSidebarTab, conversation?: AgentSidebarConversation) => void;
  hide: () => void;
  slots: Partial<Record<AgentSidebarSurface, HTMLDivElement>>;
  register: (name: AgentSidebarSurface, node: HTMLDivElement | null) => void;
  learn: (lesson?: AgentLesson) => void;
  readerRuntime: string;
  setReaderRuntime: (runtime: string) => void;
  understandingClient?: UnderstandingClient;
  taskRequest?: AgentSidebarTaskRequest;
  requestTask: (request: AgentSidebarTaskRequest) => void;
  taskState?: Pick<CareerTask, "id" | "status">;
  setTaskState: (state: Pick<CareerTask, "id" | "status"> | undefined) => void;
};

export const AgentSidebarContext = createContext<AgentSidebarValue | null>(null);
export const useAgentSidebar = () => useContext(AgentSidebarContext);
