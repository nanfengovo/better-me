import {createPresentationEnvironment,ProgramUiEnvSchema} from "@better-me/agent-contracts";
import type {UiLocale} from "../../lib/ui-preferences";
import type {ProgramUiInteractionRequest} from "./ProgramUiRenderer";

/** Called only on already authorized user interaction. Prefer the same inner
 * container queried by program-ui.css; never trigger a guest evaluation on
 * presentation changes or send a user/profile identifier in this envelope. */
export function programUiInteractionEnvironment(container:HTMLElement|null,request:ProgramUiInteractionRequest,theme:"light"|"dark",chromeLocale:UiLocale,reduced:boolean){
  const bounds=(container?.querySelector<HTMLElement>(".bm-program-ui")??container)?.getBoundingClientRect();
  const bound=(value:number)=>Math.max(1,Math.min(4096,Math.round(value)||1));
  const width=bound(bounds?.width??1),height=bound(bounds?.height??1);
  return ProgramUiEnvSchema.parse({logicalTimeMs:Math.min(86_400_000,request.expectedSequence*16),deltaMs:0,seed:Number.parseInt(request.codeHash.slice(0,8),16),
    viewport:{width,height,pixelRatio:Math.max(.5,Math.min(4,window.devicePixelRatio||1))},theme,
    presentation:createPresentationEnvironment({theme,chromeLocale,width,motion:reduced?"reduced":"full"})});
}
