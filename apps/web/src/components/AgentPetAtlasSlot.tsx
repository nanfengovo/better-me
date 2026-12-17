import { createContext, useContext, type RefCallback } from "react";

export const AgentPetAtlasSlotContext = createContext<RefCallback<HTMLSpanElement> | null>(null);

export function AgentPetAtlasSlot() {
  const register = useContext(AgentPetAtlasSlotContext);
  return <span className="atlas-agent-slot" ref={register} />;
}
