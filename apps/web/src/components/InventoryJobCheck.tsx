/** @jsxRuntime automatic */
import { useEffect, useState } from "react";
import { inventoryJobSignals, type InventoryProfile } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { inventoryClient } from "../services/inventory-client";

/** Private preferences are compared on this device. No profile ever enters the JD model material or score. */
export function InventoryJobCheck({description}:{description:string}){
  const { t } = useUiPreferences();
  const [profile,setProfile]=useState<InventoryProfile|null>(null),[open,setOpen]=useState(false),[error,setError]=useState(false);
  useEffect(()=>{
    if(!open)return;let active=true,n=0;
    const read=()=>{const seq=++n;setProfile(null);void inventoryClient.profile().then(p=>{if(active&&seq===n){setProfile(p);setError(false);}},()=>{if(active&&seq===n)setError(true);});};
    read();window.addEventListener("focus",read);window.addEventListener("betterme:inventory-profile",read);
    return()=>{active=false;window.removeEventListener("focus",read);window.removeEventListener("betterme:inventory-profile",read);};
  },[open]);
  const signals=profile?inventoryJobSignals(profile,description):[];
  return <details className="iv-context" onToggle={e=>setOpen(e.currentTarget.open)}><summary>{t("用我的私有偏好核对岗位", "Check this job against my private preferences")}</summary>
    {open&&(error?<p role="alert">{t("未能读取本人画像，没有推断岗位适合度。", "Could not read your profile. No fit was inferred.")}</p>:!profile?<p>{t("读取本人已确认的偏好…", "Reading confirmed preferences…")}</p>:!signals.length?<p>{t("还没有允许用于岗位提醒的偏好。", "No preferences are enabled for job alerts.")}</p>:signals.map(s=><div className="iv-row" key={s.id}><strong>{s.state==="conflict"?t("与本人偏好可能冲突", "May conflict with your preferences"):s.state==="check"?t("原句需核对", "Verify the original wording"):t("岗位未明确 · 建议面试时问", "Not stated · ask in the interview")}</strong><p>{t("本人：", "Your preference: ")}{s.preference}</p>{s.quote&&<p>{t("岗位原文：", "Job description: ")}{s.quote}</p>}</div>))}</details>;
}
