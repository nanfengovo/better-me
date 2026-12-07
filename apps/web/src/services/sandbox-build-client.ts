import { z } from "zod";
import { agentOrigin, captureIdentityLease, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { installMicroApp, type InstalledMicroApp, type MicroAppScope } from "../lib/micro-app-registry";

export interface SandboxBuildInput {
  appId: string;
  name: string;
  nameEn?: string;
  icon?: string;
  version?: string;
  description?: string;
  grantedScopes: MicroAppScope[];
  sourceCode: string;
  customCss?: string;
  htmlBody?: string;
  dependencies?: string[];
  syntheticMockData?: unknown;
}

export interface SandboxVerificationCheck {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

export interface SandboxVerificationResult {
  profile?: string;
  verificationMode?: "host_verified" | "offline_template";
  passed: boolean;
  timestamp: string;
  checks: SandboxVerificationCheck[];
}

export interface BuiltMicroAppArtifact extends InstalledMicroApp {
  description: string;
  compiledAt: string;
  verification: SandboxVerificationResult;
}

export interface MicroAppTemplate {
  name: string;
  nameEn: string;
  icon: string;
  version: string;
  description: string;
  grantedScopes: MicroAppScope[];
  htmlBody: string;
  customCss: string;
  sourceCode: string;
}

/**
 * Built-in templates selected manually. The Host checks the entire template against its release pins.
 */
export const PRESET_MICRO_APP_TEMPLATES: Record<string, MicroAppTemplate> = {
  "offer-backcheck-radar": {
    name: "Offer 背调与时薪决胜台",
    nameEn: "Offer Backcheck & True Net Hourly Radar",
    icon: "⚖",
    version: "1.1.0",
    description: "红线一票否决预警、保底 Offer 差额基准、7级个税+扣租+通勤真实净时薪折算与入职决胜台。",
    grantedScopes: ["selected_offers", "backcheck_summary"],
    htmlBody: `
  <div class="top mono">
    <span>🔒 零外部依赖原生沙箱 · 构建摘要 <b id="chash" style="color:var(--accent)">待宿主注入</b></span>
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:6px">
        <span>月房租扣除(¥)：</span>
        <input id="inGlobalRent" type="number" min="0" step="500" value="0" style="width:76px;background:var(--surface-soft);border:1px solid var(--border);color:var(--text);padding:3px 6px;border-radius:6px" />
      </label>
      <label style="display:flex;align-items:center;gap:6px">
        <span>WLB &amp; 净时薪权重：</span>
        <input id="wlb" type="range" min="10" max="70" value="45" style="accent-color:var(--accent)">
        <b id="wlbTxt" style="color:var(--accent)">45%</b>
      </label>
    </div>
  </div>
  <div id="cards" class="grid"></div>
  <div class="addbar mono">
    <input id="inCo" placeholder="企业名称" style="width:116px" />
    <input id="inRole" placeholder="岗位名称" style="width:136px" />
    <input id="inBase" type="number" placeholder="月薪(k)" value="40" style="width:78px" />
    <input id="inMonths" type="number" placeholder="月数" value="15" style="width:64px" />
    <input id="inHours" type="number" placeholder="周工时(h)" value="42.5" step="0.5" style="width:86px" />
    <input id="inCommute" type="number" placeholder="单程通勤(m)" value="30" style="width:92px" />
    <button type="button" class="sec" id="btnAddOffer">+ 临时沙箱测算</button>
  </div>
  <div id="verdict" class="verdict"></div>
  <div id="rpcStatus" class="mono" style="margin-top:8px;font-size:11.5px;color:var(--ok);display:none"></div>
  <div class="actions">
    <span class="mono" style="color:var(--muted);font-size:11.5px">🔒 null-origin 隔离域 · 仅接收你在窗口勾选授权的 Offer 记录</span>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="sec" id="btnDecline">写入谈薪锚点备忘</button>
      <button id="btnAccept">✓ 标记胜出项为首选跟进</button>
    </div>
  </div>
`,
    customCss: `
      .top{display:flex;justify-content:space-between;align-items:center;background:var(--surface);border:1px solid var(--border);padding:10px 14px;border-radius:10px;margin-bottom:14px;flex-wrap:wrap;gap:10px;font-size:12px}
      .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px}
      .card{border:1px solid var(--border);border-radius:12px;padding:13px;background:var(--surface);transition:border-color .18s}
      .card.win{border:1.5px solid var(--accent);background:linear-gradient(180deg,var(--accent-soft),var(--surface))}
      .h{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
      .title{font-size:14.5px;font-weight:750;color:var(--text)}
      .score{font:800 16px "JetBrains Mono",Menlo,monospace;color:var(--accent);white-space:nowrap}
      .card:not(.win) .score{color:var(--warn)}
      .meta{font:11.5px "JetBrains Mono",Menlo,monospace;color:var(--muted);margin:4px 0 8px}
      .badges{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px}
      .pill{font:600 10.5px "JetBrains Mono",monospace;padding:2px 6px;border-radius:5px;border:1px solid var(--border);background:var(--surface-soft);color:var(--accent)}
      .pill.red{color:#dc2626;border-color:rgba(220,38,38,.35);background:rgba(220,38,38,.08)}
      .box{font:11.5px/1.62 "JetBrains Mono",Menlo,monospace;padding:9px 11px;background:var(--surface-soft);border-radius:8px;border:1px solid var(--border)}
      .t1{color:var(--ok);font-weight:600}.t2{color:var(--accent);font-weight:600}.t3{color:var(--warn);font-weight:600}
      .card-foot{display:flex;justify-content:space-between;align-items:center;margin-top:8px;gap:8px;font:11px "JetBrains Mono",monospace}
      .mini-btn{padding:3px 8px;font-size:11px;border-radius:6px;background:var(--surface);color:var(--muted);border:1px solid var(--border)}
      .mini-btn.active{border-color:var(--accent);color:var(--accent);font-weight:700}
      .verdict{margin-top:12px;background:var(--surface);border:1px dashed var(--accent);border-radius:10px;padding:10px 14px;font:12px/1.55 "JetBrains Mono",Menlo,monospace}
      .empty{padding:22px;text-align:center;border:1px dashed var(--border);border-radius:12px;background:var(--surface);color:var(--muted);font:12.5px/1.7 "JetBrains Mono",Menlo,monospace}
      .addbar{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;background:var(--surface);padding:9px 12px;border-radius:10px;border:1px solid var(--border)}
      .addbar input{background:var(--surface-soft);border:1px solid var(--border);color:var(--text);padding:6px 8px;border-radius:6px;font:12px "JetBrains Mono",Menlo,monospace}
      .actions{display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid var(--border);flex-wrap:wrap;gap:10px}
      button{cursor:pointer;font:650 12px -apple-system,"PingFang SC",sans-serif;padding:7px 13px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink)}
      button.sec{background:var(--surface);color:var(--text);border-color:var(--border)}
    `,
    sourceCode: `
(() => {
  let offers = [];
  let winner = null;
  let fallbackId = null;
  const ANNUAL_BRACKETS = [
    [36000, 0.03, 0], [144000, 0.10, 2520], [300000, 0.20, 16920],
    [420000, 0.25, 31920], [660000, 0.30, 52920], [960000, 0.35, 85920], [1e12, 0.45, 181920]
  ];
  const BONUS_BRACKETS = [
    [3000, 0.03, 0], [12000, 0.10, 210], [25000, 0.20, 1410],
    [35000, 0.25, 2660], [55000, 0.30, 4410], [80000, 0.35, 7160], [1e12, 0.45, 15160]
  ];
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function annualTax(taxable) {
    if (taxable <= 0) return 0;
    const b = ANNUAL_BRACKETS.find(x => taxable <= x[0]) || ANNUAL_BRACKETS[6];
    return Math.max(0, taxable * b[1] - b[2]);
  }
  function sepBonusTax(bonus) {
    if (bonus <= 0) return 0;
    const avg = bonus / 12;
    const b = BONUS_BRACKETS.find(x => avg <= x[0]) || BONUS_BRACKETS[6];
    return Math.max(0, bonus * b[1] - b[2]);
  }
  function computeNetEconomics(o, overrideRent) {
    const baseMonthly = (o.monthlyBaseK || 35) * 1000;
    const bonusMonths = Math.max(0, (o.months || 15) - 12);
    const realizedBonus = baseMonthly * bonusMonths * (o.bonusRealizationRate || 0.9);
    const capBase = Math.min(36921, Math.max(7384, baseMonthly));
    const fundRate = o.providentFundRate || 0.12;
    const monthlySocial = capBase * (0.105 + fundRate);
    const annualSocial = monthlySocial * 12;
    const specialDed = 18000;
    const salTax = annualTax(Math.max(0, baseMonthly * 12 - annualSocial - 60000 - specialDed));
    const sepTotal = salTax + sepBonusTax(realizedBonus);
    const combTotal = annualTax(Math.max(0, baseMonthly * 12 + realizedBonus - annualSocial - 60000 - specialDed));
    const bestTax = Math.min(sepTotal, combTotal);
    const netCash = Math.max(0, Math.round(baseMonthly * 12 + realizedBonus - annualSocial - bestTax));
    const employerFund = Math.round(capBase * fundRate * 12);
    const rentMonthly = overrideRent > 0 ? overrideRent : (o.monthlyRentCny || 0);
    const disposableNet = netCash - rentMonthly * 12;
    const yearlyHours = Math.max(1, (o.weeklyHours || 42.5) * 50 + ((o.commuteMinutes || 0) / 60) * 2 * 240);
    const netHourly = Math.round((disposableNet + employerFund) / yearlyHours);
    return { netCashWan: Number((netCash / 10000).toFixed(2)), disposableWan: Number((disposableNet / 10000).toFixed(2)), netHourly, rentMonthly };
  }
  function render() {
    const wEl = document.getElementById('wlb');
    const rentEl = document.getElementById('inGlobalRent');
    const w = wEl ? parseInt(wEl.value, 10) / 100 : 0.45;
    const globalRent = rentEl ? Math.max(0, parseFloat(rentEl.value || '0') || 0) : 0;
    const wTxt = document.getElementById('wlbTxt');
    if (wTxt) wTxt.textContent = Math.round(w * 100) + '%';
    const cardsEl = document.getElementById('cards');
    const verdictEl = document.getElementById('verdict');
    if (!cardsEl || !verdictEl) return;
    if (!offers.length) {
      winner = null;
      cardsEl.innerHTML = '<div class="empty">当前未注入已勾选的 Offer 记录。可在窗口顶部点击「授权记录」勾选本地机会库岗位，或使用下方输入框做纯本地测算。</div>';
      verdictEl.innerHTML = '<span style="color:var(--muted)">等待勾选授权记录或手动录入对比项…</span>';
      return;
    }
    const scored = offers.map(o => {
      const econ = computeNetEconomics(o, globalRent);
      const redPenalty = Array.isArray(o.redlineFlags) ? o.redlineFlags.length * 14 : 0;
      const cashScore = Math.min(100, (econ.disposableWan / 65) * 100);
      const wlbScore = Math.max(25, 100 - Math.max(0, (o.weeklyHours || 40) - 40) * 2.4 - (o.commuteMinutes || 0) * 0.25);
      const rawScore = (1 - w) * cashScore + w * (wlbScore * 0.55 + Math.min(100, econ.netHourly / 2.6) * 0.45) - redPenalty;
      const total = Number(Math.max(10, rawScore).toFixed(1));
      return { ...o, ...econ, total };
    }).sort((a, b) => b.total - a.total);
    winner = scored[0];
    const fallbackItem = scored.find(x => x.id === fallbackId) || null;
    cardsEl.innerHTML = scored.map(o => {
      const isWin = o.id === winner.id;
      const isFb = o.id === fallbackId;
      const deltaWan = fallbackItem && !isFb ? Number((o.disposableWan - fallbackItem.disposableWan).toFixed(1)) : null;
      const badgesHtml = [
        ...(Array.isArray(o.redlineFlags) ? o.redlineFlags.map(f => '<span class="pill red">⚠ ' + esc(f) + '</span>') : []),
        ...(Array.isArray(o.foreignBadges) ? o.foreignBadges.map(f => '<span class="pill">✦ ' + esc(f) + '</span>') : [])
      ].join('');
      return '<div class="card ' + (isWin ? 'win' : '') + '">' +
        '<div class="h"><span class="title">' + esc(o.company) + ' · ' + esc(o.role) + '</span><span class="score">' + o.total + ' 分</span></div>' +
        '<div class="meta">税前 ' + o.nominalAnnualWan + 'w (' + o.monthlyBaseK + 'k×' + o.months + ') · 税后现金 ' + o.netCashWan + 'w · 通勤 ' + o.commuteMinutes + 'm · 作息 ' + esc(o.scheduleText) + '</div>' +
        (badgesHtml ? '<div class="badges">' + badgesHtml + '</div>' : '') +
        '<div class="box">' +
          (o.tier1Compliance ? '<div><span class="t1">[主体]</span> ' + esc(o.tier1Compliance) + '</div>' : '') +
          (o.tier2Business ? '<div><span class="t2">[特征]</span> ' + esc(o.tier2Business) + '</div>' : '') +
          (o.tier3Sentiment ? '<div><span class="t3">[摘录 · ' + (o.sampleCount || 1) + '条]</span> ' + esc(o.tier3Sentiment) + '</div>' : '') +
          '<div style="margin-top:5px">▸ 扣税' + (o.rentMonthly > 0 ? '+扣租(¥' + o.rentMonthly + '/m)' : '') + '+单边公积金 → <b style="color:' + (isWin ? 'var(--accent)' : 'var(--warn)') + '">真实税后净时薪 ¥' + o.netHourly + '/h</b></div>' +
        '</div>' +
        '<div class="card-foot">' +
          '<span>' + (isFb ? '<b style="color:var(--accent)">🛡 当前保底 Offer 基准</b>' : (deltaWan !== null ? '较保底净差额: <b>' + (deltaWan >= 0 ? '+' : '') + deltaWan + 'w/年</b>' : '未设保底基准')) + '</span>' +
          '<button type="button" class="mini-btn ' + (isFb ? 'active' : '') + '" data-fb="' + esc(o.id) + '">' + (isFb ? '取消保底' : '设为保底 Offer') + '</button>' +
        '</div></div>';
    }).join('');
    cardsEl.querySelectorAll('[data-fb]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-fb');
        fallbackId = fallbackId === id ? null : id;
        render();
      });
    });
    verdictEl.innerHTML = '<b style="color:var(--accent)">税后扣租决胜结论：</b>当前权重下 <b>' + esc(winner.company) + '</b> 综合得分 <b>' + winner.total + '</b> 居首（年税后可支配 <b>' + winner.disposableWan + 'w</b> · 真实税后净时薪 <b>¥' + winner.netHourly + '/h</b>）。';
  }
  function notifyHost(action) {
    if (!winner) return;
    parent.postMessage({
      jsonrpc: '2.0',
      method: 'workspace/proposeDecision',
      params: {
        action,
        company: winner.company,
        offerId: winner.id,
        summary: '税后净时薪 ¥' + winner.netHourly + '/h · 税后可支配 ' + winner.disposableWan + 'w/年'
      }
    }, '*');
    const st = document.getElementById('rpcStatus');
    if (st) {
      st.style.display = 'block';
      st.textContent = String(winner.id).startsWith('custom-')
        ? '提示：当前胜出项为沙箱临时测算项，未关联机会库记录；若需回写跟进，请先勾选真实机会记录。'
        : '✓ 已向宿主提交「' + winner.company + '」变更提案，请在窗口顶部确认栏核对后写入本地机会库。';
    }
  }
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || msg.jsonrpc !== '2.0') return;
    if (msg.method === 'ui/initialize' && msg.params) {
      if (msg.params.theme) document.documentElement.dataset.theme = msg.params.theme;
      if (typeof msg.params.codeHash === 'string') {
        const hEl = document.getElementById('chash');
        if (hEl) hEl.textContent = msg.params.codeHash.slice(0, 12);
      }
      if (Array.isArray(msg.params.offers)) offers = msg.params.offers;
      render();
    }
  });
  const start = () => {
    const wlb = document.getElementById('wlb');
    const rent = document.getElementById('inGlobalRent');
    if (wlb) wlb.addEventListener('input', render);
    if (rent) rent.addEventListener('input', render);
    const addBtn = document.getElementById('btnAddOffer');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        const coEl = document.getElementById('inCo');
        const roleEl = document.getElementById('inRole');
        const baseEl = document.getElementById('inBase');
        const monthsEl = document.getElementById('inMonths');
        const hoursEl = document.getElementById('inHours');
        const commuteEl = document.getElementById('inCommute');
        if (!coEl || !coEl.value.trim()) return;
        const monthlyBaseK = parseFloat(baseEl?.value || '40') || 40;
        const months = parseFloat(monthsEl?.value || '15') || 15;
        const weeklyHours = parseFloat(hoursEl?.value || '42.5') || 42.5;
        const commuteMinutes = parseFloat(commuteEl?.value || '30') || 30;
        offers.push({
          id: 'custom-' + Date.now(),
          company: coEl.value.trim(),
          role: roleEl?.value.trim() || '目标岗位',
          nominalAnnualWan: Number(((monthlyBaseK * months) / 10).toFixed(1)),
          monthlyBaseK,
          months,
          providentFundRate: 0.12,
          commuteMinutes,
          scheduleText: weeklyHours + 'h/周',
          weeklyHours,
          bonusRealizationRate: 0.9,
          tier1Compliance: '沙箱临时测算项（不自动写入机会库）',
          tier2Business: roleEl?.value.trim() || '目标岗位',
          tier3Sentiment: '使用 7 级个税与公积金模型测算税后净时薪',
          sampleCount: 1
        });
        coEl.value = '';
        if (roleEl) roleEl.value = '';
        render();
      });
    }
    const btnAccept = document.getElementById('btnAccept');
    if (btnAccept) btnAccept.addEventListener('click', () => notifyHost('onboard'));
    const btnDecline = document.getElementById('btnDecline');
    if (btnDecline) btnDecline.addEventListener('click', () => notifyHost('negotiate'));
    render();
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/ready', params: {} }, '*');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
`,
  },

  "star-prompter": {
    name: "STAR 实时面试提词与追问防线",
    nameEn: "STAR Bilingual Prompter & Verified Defense",
    icon: "🎙",
    version: "1.2.0",
    description: "零虚构故事：仅投影你勾选授权的真实 FactBase 经历，支持中/英 Behavioral 切换、防读稿关键词浓缩与桌面悬浮 HUD 同步。",
    grantedScopes: ["verified_star_cards"],
    htmlBody: `
  <div class="bar mono">
    <div id="card-pills" class="pills"></div>
    <div class="ctrls">
      <button type="button" class="chip" id="btnLang">中文 / EN</button>
      <button type="button" class="chip" id="btnCue">全文 / 关键词浓缩</button>
      <button type="button" class="chip" id="btnTimer">⏱ <span id="timerTxt">00:00</span> / 02:00</button>
      <button type="button" class="hud-btn" id="btnSyncHud">🎙 同步至浮动 HUD</button>
    </div>
  </div>
  <div class="tabs">
    <button type="button" class="star-tab-btn active" data-tab="S">S · 情境 (Situation)</button>
    <button type="button" class="star-tab-btn" data-tab="T">T · 任务 (Task)</button>
    <button type="button" class="star-tab-btn" data-tab="A">A · 行动 (Action)</button>
    <button type="button" class="star-tab-btn" data-tab="R">R · 成果 (Result)</button>
  </div>
  <div id="star-content"></div>
  <div id="hud-note" class="mono" style="margin-top:8px;font-size:11.5px;color:var(--ok);display:none"></div>
`,
    customCss: `
      .bar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;background:var(--surface);border:1px solid var(--border);padding:8px 12px;border-radius:10px}
      .pills{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
      .ctrls{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
      .chip{cursor:pointer;padding:5px 10px;border-radius:7px;border:1px solid var(--border);background:var(--surface-soft);color:var(--text);font:600 11.5px "JetBrains Mono",monospace}
      .chip.on{border-color:var(--accent);color:var(--accent)}
      .chip.warn{border-color:var(--warn);color:var(--warn)}
      .hud-btn{cursor:pointer;padding:5px 11px;border-radius:7px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink);font:700 11.5px -apple-system,"PingFang SC",sans-serif}
      .tabs{display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap}
      .star-tab-btn{cursor:pointer;padding:7px 14px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);font:700 12.5px "JetBrains Mono",monospace;transition:border-color .18s,background-color .18s}
      .star-tab-btn.active{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
      .star-card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:15px}
      .star-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--border)}
      .star-badge{font:750 13.5px "JetBrains Mono",monospace;color:var(--accent)}
      .owner-tag{font:600 11px "JetBrains Mono",monospace;padding:2px 7px;border-radius:6px;background:var(--surface-soft);border:1px solid var(--border);color:var(--muted)}
      .star-list{margin:0 0 14px 18px;padding:0;font-size:13px;line-height:1.72;color:var(--text)}
      .star-list li{margin-bottom:5px}
      .kw-grid{display:flex;gap:7px;flex-wrap:wrap;margin:6px 0 14px}
      .kw{padding:5px 10px;border-radius:8px;background:var(--accent-soft);border:1px solid var(--accent);color:var(--accent);font:700 12.5px "JetBrains Mono",monospace}
      .defense-zone{background:var(--surface-soft);border:1px dashed var(--accent);border-radius:10px;padding:11px 13px;font-size:12px}
      .defense-item{color:var(--text);line-height:1.65;margin-top:5px}
      .empty{padding:24px;text-align:center;border:1px dashed var(--border);border-radius:12px;background:var(--surface);color:var(--muted);font:12.5px/1.75 "JetBrains Mono",monospace}
    `,
    sourceCode: `
(() => {
  let cards = [];
  let activeCardId = '';
  let activeTab = 'S';
  let lang = 'zh';
  let cueOnly = false;
  let elapsedSec = 0;
  let timerId = null;

  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtSec(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const r = String(sec % 60).padStart(2, '0');
    return m + ':' + r;
  }
  function updateTimerUi() {
    const txt = document.getElementById('timerTxt');
    const btn = document.getElementById('btnTimer');
    if (txt) txt.textContent = fmtSec(elapsedSec);
    if (btn) {
      btn.classList.toggle('warn', elapsedSec >= 110);
      btn.classList.toggle('on', Boolean(timerId) && elapsedSec < 110);
    }
  }
  function activeCard() {
    return cards.find(c => c.id === activeCardId) || cards[0] || null;
  }
  function render() {
    const pillsEl = document.getElementById('card-pills');
    const container = document.getElementById('star-content');
    const langBtn = document.getElementById('btnLang');
    const cueBtn = document.getElementById('btnCue');
    if (langBtn) {
      langBtn.textContent = lang === 'zh' ? '语言: 中文 STAR' : 'Lang: EN Behavioral';
      langBtn.classList.toggle('on', lang === 'en');
    }
    if (cueBtn) {
      cueBtn.textContent = cueOnly ? '模式: 关键词防读稿' : '模式: 完整事实要点';
      cueBtn.classList.toggle('on', cueOnly);
    }
    document.querySelectorAll('.star-tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === activeTab);
    });
    if (!container || !pillsEl) return;
    const cur = activeCard();
    if (!cur) {
      pillsEl.innerHTML = '<span style="color:var(--muted);font-size:11.5px">0 段已授权真实经历</span>';
      container.innerHTML = '<div class="empty">当前未注入真实 FactBase 经历卡片（本工具严格遵循零虚构原则，不预置任何虚构项目或防守话术）。<br/>请在窗口顶部点击「授权记录」勾选要用于本场面试的真实经历，或先在「简历工作室」录入项目要点。</div>';
      return;
    }
    pillsEl.innerHTML = cards.map((c, idx) => {
      const label = lang === 'zh' ? (c.projectZh || c.orgZh) : (c.projectEn || c.orgEn);
      const isCur = c.id === cur.id;
      return '<button type="button" class="chip ' + (isCur ? 'on' : '') + '" data-cid="' + esc(c.id) + '">#' + (idx + 1) + ' ' + esc(label) + '</button>';
    }).join('');
    pillsEl.querySelectorAll('[data-cid]').forEach(b => {
      b.addEventListener('click', () => {
        activeCardId = b.getAttribute('data-cid') || '';
        render();
      });
    });

    const isEn = lang === 'en';
    const titleMap = {
      S: isEn ? 'Situation · Context & Baseline' : 'Situation · 真实项目背景与基线',
      T: isEn ? 'Task · Role & Responsibility' : 'Task · 角色定位与任务目标',
      A: isEn ? 'Action · Personal Engineering Execution' : 'Action · 个人核心行动（锚定 FactBase）',
      R: isEn ? 'Result · Verified Outcomes & Metrics' : 'Result · 已核实成果与因果链'
    };
    let items = [];
    if (activeTab === 'S') items = [isEn ? cur.situationEn : cur.situationZh];
    else if (activeTab === 'T') items = [isEn ? cur.taskEn : cur.taskZh];
    else if (activeTab === 'A') items = isEn ? cur.actionsEn : cur.actionsZh;
    else items = isEn ? cur.resultsEn : cur.resultsZh;

    const kws = isEn ? cur.keywordsEn : cur.keywordsZh;
    const defenses = isEn ? cur.defensesEn : cur.defensesZh;
    const headerTitle = isEn ? (cur.orgEn + ' · ' + cur.roleEn + ' (' + cur.period + ')') : (cur.orgZh + ' · ' + cur.roleZh + '（' + cur.period + '）');
    const ownerLabel = isEn ? cur.ownershipLabelEn : cur.ownershipLabelZh;

    const bodyHtml = cueOnly
      ? '<div class="kw-grid">' + (kws.length ? kws.map(k => '<span class="kw">' + esc(k) + '</span>').join('') : '<span class="owner-tag">暂无浓缩标签</span>') + '</div>' +
        '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">▸ 提词锚点：' + esc(items[0] || '').slice(0, 76) + (String(items[0] || '').length > 76 ? '…' : '') + '</div>'
      : '<ul class="star-list">' + items.map(line => '<li>' + esc(line) + '</li>').join('') + '</ul>';

    container.innerHTML = '<div class="star-card">' +
      '<div class="star-head">' +
        '<span class="star-badge">' + esc(titleMap[activeTab]) + '</span>' +
        '<span class="owner-tag">' + esc(headerTitle) + ' · ' + esc(ownerLabel) + '</span>' +
      '</div>' +
      bodyHtml +
      '<div class="defense-zone">' +
        '<b style="color:var(--accent)">' + (isEn ? '🛡 Verified Follow-up & Scope Defense:' : '🛡 已核实深水区追问与贡献边界防线：') + '</b>' +
        defenses.map(d => '<div class="defense-item">• ' + esc(d) + '</div>').join('') +
      '</div>' +
    '</div>';
  }

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || msg.jsonrpc !== '2.0') return;
    if (msg.method === 'ui/initialize' && msg.params) {
      if (msg.params.theme) document.documentElement.dataset.theme = msg.params.theme;
      if (Array.isArray(msg.params.starCards)) {
        cards = msg.params.starCards;
        if (!cards.some(c => c.id === activeCardId)) activeCardId = cards[0]?.id || '';
      }
      render();
    }
  });

  const start = () => {
    document.querySelectorAll('.star-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-tab') || 'S';
        render();
      });
    });
    const langBtn = document.getElementById('btnLang');
    if (langBtn) langBtn.addEventListener('click', () => { lang = lang === 'zh' ? 'en' : 'zh'; render(); });
    const cueBtn = document.getElementById('btnCue');
    if (cueBtn) cueBtn.addEventListener('click', () => { cueOnly = !cueOnly; render(); });
    const timerBtn = document.getElementById('btnTimer');
    if (timerBtn) {
      timerBtn.addEventListener('click', () => {
        if (timerId) { clearInterval(timerId); timerId = null; elapsedSec = 0; updateTimerUi(); }
        else { timerId = setInterval(() => { elapsedSec += 1; updateTimerUi(); }, 1000); updateTimerUi(); }
      });
    }
    const hudBtn = document.getElementById('btnSyncHud');
    if (hudBtn) {
      hudBtn.addEventListener('click', () => {
        const cur = activeCard();
        parent.postMessage({
          jsonrpc: '2.0',
          method: 'workspace/syncStarHud',
          params: { activeCardId: cur ? cur.id : '', lang, cueOnly }
        }, '*');
        const note = document.getElementById('hud-note');
        if (note) {
          note.style.display = 'block';
          note.textContent = cur
            ? '✓ 已请求宿主将真实 FactBase 提词卡同步至置顶浮动 HUD（快捷键 ⌘+Shift+H 可随时显隐）。'
            : '请先在窗口顶部勾选授权至少 1 段真实 FactBase 经历，再同步至浮动 HUD。';
        }
      });
    }
    render();
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/ready', params: {} }, '*');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
`,
  },

  "tax-fund-calculator": {
    name: "多维度五险一金与税后精算器",
    nameEn: "City Social, 7-Bracket IIT & Bonus Cliff Optimizer",
    icon: "🧮",
    version: "1.1.0",
    description: "上海/苏州/北深杭基数与补充公积金、7级累进个税、年终奖单计/并计自动寻优及计税盲区临界预警。",
    grantedScopes: ["selected_offers"],
    htmlBody: `
  <div class="calc-box mono">
    <div style="font-weight:750;font-size:13.5px;margin-bottom:12px;border-bottom:1px solid var(--border);padding-bottom:7px">🧮 全城五险一金 · 7级个税 · 年终奖盲区寻优精算器</div>
    <div class="input-group">
      <div class="input-field">
        <label>参保城市与公积金档位</label>
        <select id="inCity">
          <option value="sh_supp">上海 (7% + 补充公积金 5%)</option>
          <option value="sh_basic">上海 (7% 基础公积金)</option>
          <option value="sz_sip">苏州工业园区 (12% 公积金)</option>
          <option value="bj">北京 (12% 公积金)</option>
          <option value="shenzhen">深圳 (7% + 补充 5%)</option>
          <option value="hz">杭州 (12% 公积金)</option>
        </select>
      </div>
      <div class="input-field">
        <label>月薪 Base (元)</label>
        <input id="inBaseSalary" type="number" value="42000" step="1000" />
      </div>
      <div class="input-field">
        <label>全年年终奖 / 签字费 (元)</label>
        <input id="inBonus" type="number" value="126000" step="5000" />
      </div>
      <div class="input-field">
        <label>专项附加扣除 (元/月，如租房1500)</label>
        <input id="inSpecialDed" type="number" value="1500" step="500" />
      </div>
    </div>
    <div id="calc-result"></div>
  </div>
`,
    customCss: `
      .calc-box{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;max-width:660px}
      .input-group{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:14px}
      .input-field label{display:block;font-size:11px;color:var(--muted);margin-bottom:4px}
      .input-field input,.input-field select{width:100%;box-sizing:border-box;background:var(--surface-soft);border:1px solid var(--border);color:var(--text);padding:7px 10px;border-radius:8px;font:700 12.5px "JetBrains Mono",monospace}
      .calc-row{display:flex;justify-content:space-between;align-items:center;padding:5.5px 0;font:12px "JetBrains Mono",monospace;color:var(--text);gap:8px}
      .calc-row.divider{border-top:1px dashed var(--border);margin-top:6px;padding-top:9px}
      .highlight{color:var(--accent);font-size:15px;font-weight:800}
      .cliff{margin-top:10px;padding:9px 11px;border-radius:8px;background:rgba(245,158,11,.12);border:1px solid var(--warn);color:var(--warn);font:600 11.5px/1.55 "JetBrains Mono",monospace}
    `,
    sourceCode: `
(() => {
  const CITIES = {
    sh_supp: { cap: 36921, floor: 7384, soc: 0.105, fund: 0.12 },
    sh_basic: { cap: 36921, floor: 7384, soc: 0.105, fund: 0.07 },
    sz_sip: { cap: 34700, floor: 4879, soc: 0.105, fund: 0.12 },
    bj: { cap: 35283, floor: 6821, soc: 0.105, fund: 0.12 },
    shenzhen: { cap: 34860, floor: 3523, soc: 0.103, fund: 0.12 },
    hz: { cap: 35283, floor: 4812, soc: 0.105, fund: 0.12 }
  };
  const ANNUAL = [
    [36000, 0.03, 0], [144000, 0.10, 2520], [300000, 0.20, 16920],
    [420000, 0.25, 31920], [660000, 0.30, 52920], [960000, 0.35, 85920], [1e12, 0.45, 181920]
  ];
  const BONUS = [
    [0, 3000, 0.03, 0], [36000, 12000, 0.10, 210], [144000, 25000, 0.20, 1410],
    [300000, 35000, 0.25, 2660], [420000, 55000, 0.30, 4410], [660000, 80000, 0.35, 7160], [960000, 1e12, 0.45, 15160]
  ];
  function annualTax(t) {
    if (t <= 0) return 0;
    const b = ANNUAL.find(x => t <= x[0]) || ANNUAL[6];
    return Math.max(0, t * b[1] - b[2]);
  }
  function bonusDetail(bonus) {
    if (bonus <= 0) return { tax: 0, cliff: null };
    const avg = bonus / 12;
    let idx = BONUS.findIndex(x => avg <= x[1]);
    if (idx < 0) idx = 6;
    const cur = BONUS[idx];
    const tax = Math.max(0, bonus * cur[2] - cur[3]);
    let cliff = null;
    if (idx > 0) {
      const prev = BONUS[idx - 1];
      const th = cur[0];
      const thNet = th - Math.max(0, th * prev[2] - prev[3]);
      const curNet = bonus - tax;
      if (thNet > curNet) cliff = { th, extra: Math.round(bonus - th), gain: Math.round(thNet - curNet) };
    }
    return { tax, cliff };
  }
  function calculate() {
    const cityKey = document.getElementById('inCity')?.value || 'sh_supp';
    const baseSalary = Math.max(0, parseFloat(document.getElementById('inBaseSalary')?.value || '0') || 0);
    const bonus = Math.max(0, parseFloat(document.getElementById('inBonus')?.value || '0') || 0);
    const specialMonthly = Math.max(0, parseFloat(document.getElementById('inSpecialDed')?.value || '0') || 0);
    const c = CITIES[cityKey] || CITIES.sh_supp;
    const effBase = baseSalary <= 0 ? 0 : Math.min(c.cap, Math.max(c.floor, baseSalary));
    const monthlySoc = effBase * (c.soc + c.fund);
    const annualSoc = monthlySoc * 12;
    const dualFundYearly = Math.round(effBase * c.fund * 2 * 12);

    const salTaxable = Math.max(0, baseSalary * 12 - annualSoc - 60000 - specialMonthly * 12);
    const salTax = annualTax(salTaxable);
    const bDet = bonusDetail(bonus);
    const sepTotalTax = Math.round(salTax + bDet.tax);
    const combTotalTax = Math.round(annualTax(Math.max(0, baseSalary * 12 + bonus - annualSoc - 60000 - specialMonthly * 12)));
    const useSep = sepTotalTax <= combTotalTax;
    const bestTax = Math.min(sepTotalTax, combTotalTax);
    const savedTax = Math.abs(sepTotalTax - combTotalTax);

    const annualGross = Math.round(baseSalary * 12 + bonus);
    const annualNetCash = Math.max(0, Math.round(annualGross - annualSoc - bestTax));
    const avgMonthlyNet = Math.round((baseSalary * 12 - annualSoc - salTax) / 12);

    const resEl = document.getElementById('calc-result');
    if (!resEl) return;
    resEl.innerHTML =
      '<div class="calc-row"><span>个人五险一金月扣 (社保+公积金)：</span><b style="color:var(--warn)">-¥' + Math.round(monthlySoc).toLocaleString() + ' / 月</b></div>' +
      '<div class="calc-row"><span>日常月均税后到手现金 (不含年终)：</span><b>¥' + avgMonthlyNet.toLocaleString() + ' / 月</b></div>' +
      '<div class="calc-row divider"><span>年终奖单独计税总个税 vs 综合并计总个税：</span><b>¥' + sepTotalTax.toLocaleString() + ' vs ¥' + combTotalTax.toLocaleString() + '</b></div>' +
      '<div class="calc-row"><span>最优报税方式建议：</span><b style="color:var(--ok)">' + (useSep ? '推荐「单独计税」' : '推荐「并入综合所得」') + (savedTax > 0 ? '（立省 ¥' + savedTax.toLocaleString() + '）' : '') + '</b></div>' +
      '<div class="calc-row divider"><span>全年实际税后纯现金流入：</span><b class="highlight" style="font-size:17px">¥' + annualNetCash.toLocaleString() + '</b></div>' +
      '<div class="calc-row"><span>另计：全年双边公积金账户累积：</span><b style="color:var(--accent)">+¥' + dualFundYearly.toLocaleString() + '</b></div>' +
      '<div class="calc-row divider"><span style="font-weight:700">全年现金 + 双边公积金综合净值：</span><b class="highlight" style="font-size:17.5px">¥' + (annualNetCash + Math.round(dualFundYearly / 2)).toLocaleString() + ' (含单位侧公积金)</b></div>' +
      (useSep && bDet.cliff ? '<div class="cliff">⚠ 年终奖计税盲区预警：当前年终奖刚跨过 ¥' + bDet.cliff.th.toLocaleString() + ' 临界点 ¥' + bDet.cliff.extra.toLocaleString() + '，若将超出部分谈入日常月薪或延后发放，税后反而多拿 ¥' + bDet.cliff.gain.toLocaleString() + '！</div>' : '');
  }
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || msg.jsonrpc !== '2.0') return;
    if (msg.method === 'ui/initialize' && msg.params) {
      if (msg.params.theme) document.documentElement.dataset.theme = msg.params.theme;
      if (Array.isArray(msg.params.offers) && msg.params.offers[0]) {
        const first = msg.params.offers[0];
        const bEl = document.getElementById('inBaseSalary');
        const bonEl = document.getElementById('inBonus');
        if (bEl && first.monthlyBaseK) bEl.value = String(Math.round(first.monthlyBaseK * 1000));
        if (bonEl && first.monthlyBaseK && first.months) bonEl.value = String(Math.round(first.monthlyBaseK * 1000 * Math.max(0, first.months - 12)));
        calculate();
      }
    }
  });
  const start = () => {
    ['inCity', 'inBaseSalary', 'inBonus', 'inSpecialDed'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', calculate);
      if (el) el.addEventListener('change', calculate);
    });
    calculate();
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/ready', params: {} }, '*');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
`,
  },

  "equity-options-calculator": {
    name: "外企 RSU / ESPP 与期权测算器",
    nameEn: "MNC RSU, ESPP & Startup ESOP Vesting Calculator",
    icon: "📈",
    version: "1.1.0",
    description: "支持外企上市公司 RSU 四年归属税后净额 + ESPP 85折购股收益，以及初创企业期权 ESOP 行权浮盈测算。",
    grantedScopes: ["selected_offers"],
    htmlBody: `
  <div class="calc-box mono">
    <div class="mode-row">
      <div class="h-title">📈 股权激励税后净值模型 (RSU / ESPP / ESOP)</div>
      <div style="display:flex;gap:6px">
        <button type="button" class="m-btn active" id="modeRsu">外企 RSU + ESPP</button>
        <button type="button" class="m-btn" id="modeEsop">初创期权 ESOP</button>
      </div>
    </div>
    <div id="rsu-panel">
      <div class="input-grid">
        <div class="input-field">
          <label>4年授予 RSU 总额 (人民币等值 ¥)</label>
          <input id="inRsuTotal" type="number" value="480000" step="20000" />
        </div>
        <div class="input-field">
          <label>归属节奏 (4年)</label>
          <select id="inRsuSchedule">
            <option value="even">均分归属 (25% / 25% / 25% / 25%)</option>
            <option value="backloaded">阶梯归属 (5% / 15% / 40% / 40%)</option>
          </select>
        </div>
        <div class="input-field">
          <label>首年签字费 Sign-on (¥)</label>
          <input id="inSignOn" type="number" value="40000" step="5000" />
        </div>
        <div class="input-field">
          <label>ESPP 购股年投入额 (享 15% 折价, ¥)</label>
          <input id="inEsppAnnual" type="number" value="45000" step="5000" />
        </div>
      </div>
    </div>
    <div id="esop-panel" style="display:none">
      <div class="input-grid">
        <div class="input-field">
          <label>授予总期权股数 (Shares)</label>
          <input id="inTotalShares" type="number" value="20000" step="1000" />
        </div>
        <div class="input-field">
          <label>行权价格 (Strike Price / ¥)</label>
          <input id="inStrike" type="number" value="2.5" step="0.5" />
        </div>
        <div class="input-field">
          <label>当前预估公允价值 (FMV / ¥)</label>
          <input id="inFmv" type="number" value="12.0" step="0.5" />
        </div>
        <div class="input-field">
          <label>已工作月数 (0~48月 · 1年Cliff)</label>
          <input id="inMonthsWorked" type="number" value="18" min="0" max="48" />
        </div>
      </div>
    </div>
    <div id="option-results" class="results-box"></div>
  </div>
`,
    customCss: `
      .calc-box{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;max-width:660px}
      .mode-row{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;border-bottom:1px solid var(--border);padding-bottom:8px}
      .h-title{font-size:13.5px;font-weight:750;color:var(--text)}
      .m-btn{cursor:pointer;padding:5px 11px;border-radius:7px;border:1px solid var(--border);background:var(--surface-soft);color:var(--text);font:700 11.5px "JetBrains Mono",monospace}
      .m-btn.active{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
      .input-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(205px,1fr));gap:10px;margin-bottom:14px}
      .input-field label{display:block;font-size:11px;color:var(--muted);margin-bottom:4px}
      .input-field input,.input-field select{width:100%;box-sizing:border-box;background:var(--surface-soft);border:1px solid var(--border);color:var(--text);padding:7px 10px;border-radius:8px;font:700 12.5px "JetBrains Mono",monospace}
      .results-box{background:var(--surface-soft);border:1px solid var(--border);border-radius:10px;padding:13px}
      .calc-row{display:flex;justify-content:space-between;align-items:center;padding:5.5px 0;font:12px "JetBrains Mono",monospace;color:var(--text);gap:8px}
      .calc-row.divider{border-top:1px dashed var(--border);margin-top:6px;padding-top:9px}
      .highlight{color:var(--accent);font-size:15.5px;font-weight:800}
    `,
    sourceCode: `
(() => {
  let mode = 'rsu';
  const EQUITY_BRACKETS = [
    [36000, 0.03, 0], [144000, 0.10, 2520], [300000, 0.20, 16920],
    [420000, 0.25, 31920], [660000, 0.30, 52920], [960000, 0.35, 85920], [1e12, 0.45, 181920]
  ];
  function equityTax(gross) {
    if (gross <= 0) return 0;
    const b = EQUITY_BRACKETS.find(x => gross <= x[0]) || EQUITY_BRACKETS[6];
    return Math.max(0, Math.round(gross * b[1] - b[2]));
  }
  function calculate() {
    const res = document.getElementById('option-results');
    const rsuPanel = document.getElementById('rsu-panel');
    const esopPanel = document.getElementById('esop-panel');
    document.getElementById('modeRsu')?.classList.toggle('active', mode === 'rsu');
    document.getElementById('modeEsop')?.classList.toggle('active', mode === 'esop');
    if (rsuPanel) rsuPanel.style.display = mode === 'rsu' ? 'block' : 'none';
    if (esopPanel) esopPanel.style.display = mode === 'esop' ? 'block' : 'none';
    if (!res) return;

    if (mode === 'rsu') {
      const rsuTotal = Math.max(0, parseFloat(document.getElementById('inRsuTotal')?.value || '0') || 0);
      const sched = document.getElementById('inRsuSchedule')?.value || 'even';
      const signOn = Math.max(0, parseFloat(document.getElementById('inSignOn')?.value || '0') || 0);
      const esppIn = Math.max(0, parseFloat(document.getElementById('inEsppAnnual')?.value || '0') || 0);
      const weights = sched === 'backloaded' ? [0.05, 0.15, 0.40, 0.40] : [0.25, 0.25, 0.25, 0.25];
      const y1RsuGross = Math.round(rsuTotal * weights[0]);
      const y1RsuNet = y1RsuGross - equityTax(y1RsuGross);
      const signOnNet = Math.round(signOn * 0.8);
      const esppDiscountGainGross = Math.round(esppIn * (0.15 / 0.85));
      const esppNetGain = Math.round(esppDiscountGainGross * 0.8);
      const total4YrRsuNet = weights.reduce((sum, w) => {
        const g = Math.round(rsuTotal * w);
        return sum + (g - equityTax(g));
      }, 0);
      res.innerHTML =
        '<div class="calc-row"><span>首年 RSU 归属税前 / 单独计税后净额：</span><b>¥' + y1RsuGross.toLocaleString() + ' → ¥' + y1RsuNet.toLocaleString() + '</b></div>' +
        '<div class="calc-row"><span>首年 Sign-on 签字费税后预估：</span><b>¥' + signOnNet.toLocaleString() + '</b></div>' +
        '<div class="calc-row"><span>每年 ESPP 85折购股确定性折价净收益：</span><b style="color:var(--ok)">+¥' + esppNetGain.toLocaleString() + ' / 年</b></div>' +
        '<div class="calc-row divider"><span>首年股权+签字费+ESPP 税后总增厚：</span><b class="highlight">¥' + (y1RsuNet + signOnNet + esppNetGain).toLocaleString() + '</b></div>' +
        '<div class="calc-row divider"><span style="font-weight:700">4年全周期 RSU + ESPP + Sign-on 累计税后净值：</span><b class="highlight" style="font-size:17px">¥' + (total4YrRsuNet + signOnNet + esppNetGain * 4).toLocaleString() + '</b></div>';
      return;
    }

    const totalShares = Math.max(0, parseFloat(document.getElementById('inTotalShares')?.value || '0') || 0);
    const strike = Math.max(0, parseFloat(document.getElementById('inStrike')?.value || '0') || 0);
    const fmv = Math.max(0, parseFloat(document.getElementById('inFmv')?.value || '0') || 0);
    const monthsWorked = Math.max(0, Math.min(48, parseInt(document.getElementById('inMonthsWorked')?.value || '0', 10) || 0));
    const vestedShares = monthsWorked >= 12 ? Math.round(totalShares * (monthsWorked / 48)) : 0;
    const exerciseCost = Math.round(vestedShares * strike);
    const grossValue = Math.round(vestedShares * fmv);
    const preTaxGain = Math.max(0, grossValue - exerciseCost);
    const postTaxGain = Math.max(0, preTaxGain - equityTax(preTaxGain));
    const fullPreTax = Math.max(0, Math.round(totalShares * (fmv - strike)));
    const fullPostTax = Math.max(0, fullPreTax - equityTax(fullPreTax));
    res.innerHTML =
      '<div class="calc-row"><span>已归属股数 (Vested)：</span><b>' + vestedShares.toLocaleString() + ' / ' + totalShares.toLocaleString() + ' 股 (' + (totalShares > 0 ? Math.round((vestedShares / totalShares) * 100) : 0) + '%)</b></div>' +
      '<div class="calc-row"><span>已归属行权现金成本：</span><b style="color:var(--warn)">¥' + exerciseCost.toLocaleString() + '</b></div>' +
      '<div class="calc-row divider"><span>当前已归属税前浮盈 / 扣税后净浮盈：</span><b class="highlight">¥' + preTaxGain.toLocaleString() + ' → ¥' + postTaxGain.toLocaleString() + '</b></div>' +
      '<div class="calc-row divider"><span style="font-weight:700">4年全量归属扣税后潜在净收益：</span><b class="highlight" style="font-size:17px">¥' + fullPostTax.toLocaleString() + '</b></div>';
  }

  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.method === 'ui/initialize' && ev.data.params?.theme) {
      document.documentElement.dataset.theme = ev.data.params.theme;
    }
  });
  const start = () => {
    document.getElementById('modeRsu')?.addEventListener('click', () => { mode = 'rsu'; calculate(); });
    document.getElementById('modeEsop')?.addEventListener('click', () => { mode = 'esop'; calculate(); });
    ['inRsuTotal', 'inRsuSchedule', 'inSignOn', 'inEsppAnnual', 'inTotalShares', 'inStrike', 'inFmv', 'inMonthsWorked'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', calculate);
      if (el) el.addEventListener('change', calculate);
    });
    calculate();
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/ready', params: {} }, '*');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
`,
  },
};

/** Only the owner's running Host can issue a verification result for a reviewed preset. */
const presetAudit = z.object({
  profile: z.literal("reviewed-builtin-v2"),
  verificationMode: z.enum(["host_verified", "offline_template"]).optional(),
  passed: z.boolean(),
  timestamp: z.string().min(1),
  checks: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        passed: z.boolean(),
        detail: z.string(),
      }),
    )
    .length(2),
});

export function presetCanRun(artifact: Pick<BuiltMicroAppArtifact, "verification">): boolean {
  const audit = presetAudit.safeParse(artifact.verification);
  return (
    audit.success &&
    audit.data.verificationMode !== "offline_template" &&
    audit.data.passed &&
    audit.data.checks.every((check) => check.passed) &&
    ["template-integrity", "compile"].every((id) => audit.data.checks.some((check) => check.id === id))
  );
}

export function openReviewedPreset(
  artifact: BuiltMicroAppArtifact,
  pinToDock: boolean,
  open: (app: InstalledMicroApp) => void,
  authorizedRecordIds?: string[],
) {
  if (!presetCanRun(artifact)) throw new Error("这份宿主回执不能用于运行或安装。");
  const cleanAuthorizedIds = authorizedRecordIds
    ? Array.from(new Set(authorizedRecordIds.filter(Boolean))).slice(0, 20)
    : artifact.authorizedRecordIds;
  if (!pinToDock) {
    open({
      ...artifact,
      sessionOnly: true,
      pinnedToDock: false,
      ...(cleanAuthorizedIds !== undefined ? { authorizedRecordIds: cleanAuthorizedIds } : {}),
    });
    return;
  }
  const installed: InstalledMicroApp = {
    ...artifact,
    sessionOnly: false,
    pinnedToDock: true,
    installedAt: new Date().toISOString(),
    ...(cleanAuthorizedIds !== undefined ? { authorizedRecordIds: cleanAuthorizedIds } : {}),
  };
  installMicroApp(installed);
  open(installed);
}

const presetReply = z.object({
  ok: z.literal(true),
  app: z.object({
    appId: z.string(),
    name: z.string(),
    nameEn: z.string(),
    icon: z.string(),
    version: z.string(),
    description: z.string(),
    codeHash: z.string().regex(/^[a-f0-9]{64}$/i),
    compiledAt: z.string().min(1),
    grantedScopes: z.array(
      z.enum(["selected_offers", "backcheck_summary", "job_snapshots", "verified_star_cards"]),
    ),
    bundleHtml: z.string().min(1),
    verifierVersion: z.literal("reviewed-builtin-v2"),
    dependencies: z.record(z.string(), z.string()),
    verification: presetAudit,
  }),
  verification: presetAudit.optional(),
});

export async function buildSandboxedMicroApp(input: SandboxBuildInput): Promise<BuiltMicroAppArtifact> {
  const lease = captureIdentityLease();
  if (!lease.ownerId) throw new Error("请先登录本机账号。");
  lease.assert();
  const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/sandbox/build`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}`,
    },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify(input),
  }).catch(() => {
    lease.assert();
    throw new Error("未能连接本机宿主；未验证、运行或安装预设。");
  });
  if (!res.ok) throw new Error(`本机宿主拒绝预设构建（HTTP ${res.status}）；没有本地替代结果。`);
  const parsed = presetReply.safeParse(await res.json().catch(() => undefined));
  lease.assert();
  if (!parsed.success) throw new Error("宿主预设回执无效，无法确认构建。");
  const { app, verification } = parsed.data;
  if (
    app.appId !== input.appId ||
    app.version !== (input.version ?? "1.0.0") ||
    app.grantedScopes.length !== input.grantedScopes.length ||
    new Set(app.grantedScopes).size !== app.grantedScopes.length ||
    app.grantedScopes.some((s) => !input.grantedScopes.includes(s)) ||
    !presetCanRun(app) ||
    (verification && !presetCanRun({ verification }))
  ) {
    throw new Error("宿主回执与请求不符或有检查未通过；禁止运行或固定到 Dock。");
  }
  return {
    ...app,
    verification: {
      ...app.verification,
      verificationMode: app.verification.verificationMode ?? "host_verified",
    },
    pinnedToDock: false,
    installedAt: app.compiledAt,
  };
}
