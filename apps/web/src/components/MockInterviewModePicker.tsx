import {mockInterviewMode,type MockInterviewMode,type MockInterviewLanguage,type MockInterviewTrack} from "@better-me/agent-contracts";
import {useUiPreferences} from "../lib/ui-preferences";
import "./mock-interview.css";

const languages:readonly {id:MockInterviewLanguage;zh:string;en:string}[]=[{id:"zh",zh:"中文",en:"Chinese"},{id:"en",zh:"English",en:"English"}];
const tracks:readonly {id:MockInterviewTrack;zh:string;en:string}[]=[
  {id:"technical",zh:"技术深挖",en:"Technical"},{id:"behavioral",zh:"行为面 STAR",en:"Behavioral STAR"},{id:"mixed",zh:"混合",en:"Mixed"},
];

/** Local launch preference only; the chosen mode becomes part of the frozen selection identity. */
export function MockInterviewModePicker({value,onChange,disabled}:{value:MockInterviewMode;onChange:(next:MockInterviewMode)=>void;disabled?:boolean}){
  const {t}=useUiPreferences(),mode=mockInterviewMode(value);
  return <div className="mock-interview-mode" data-testid="mock-interview-mode">
    <div role="group" aria-label={t("语言","Language")}>{languages.map(item=><button key={item.id} type="button" aria-pressed={mode.interviewLanguage===item.id} disabled={disabled}
      onClick={()=>onChange({...mode,interviewLanguage:item.id})}>{t(item.zh,item.en)}</button>)}</div>
    <div role="group" aria-label={t("题型","Track")}>{tracks.map(item=><button key={item.id} type="button" aria-pressed={mode.interviewTrack===item.id} disabled={disabled}
      onClick={()=>onChange({...mode,interviewTrack:item.id})}>{t(item.zh,item.en)}</button>)}</div>
  </div>;
}

export function mockInterviewModeLabel(value:Parameters<typeof mockInterviewMode>[0],locale:"zh"|"en"="zh"){
  const mode=mockInterviewMode(value);
  return `${languages.find(item=>item.id===mode.interviewLanguage)![locale]} · ${tracks.find(item=>item.id===mode.interviewTrack)![locale]}`;
}
