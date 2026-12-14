export const agentCompanionPath = "/__better-me/desktop-agent-companion";

export const agentCompanionDocument = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'">
<title>BetterMe Agent · 悬浮窗</title>
<style>
  * { box-sizing: border-box; }
  html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: transparent; }
  body { display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 6px;
    color: #f9fcff; font: 12px system-ui, sans-serif; user-select: none; }
  #agent { display: flex; flex-direction: column; flex: 1; min-height: 0; align-items: center; width: 100%; padding: 0;
    border: 0; color: inherit; background: transparent; cursor: grab; touch-action: none; }
  #agent:active { cursor: grabbing; }
  #art { flex: 1; position: relative; width: 100%; min-height: 0; }
  #art:has(img)::before { content: ""; position: absolute; inset: auto 20% -2px; height: 6px;
    background: radial-gradient(ellipse at center, #1011248c, transparent 72%); }
  #art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; object-position: center bottom;
    pointer-events: none; -webkit-user-drag: none; }
  #art img[data-frame] { transition: opacity 150ms ease-out; }
  #art img[data-back] { transform-origin: 50% 24%; animation: sway 5.2s ease-in-out infinite; }
  #agent:active img[data-back] { animation-play-state: paused; }
  @keyframes sway { 35% { transform: rotate(.7deg); } 74% { transform: rotate(-.45deg); } }
  #initials { position: absolute; left: 50%; bottom: 6px; transform: translateX(-50%); display: grid; place-items: center;
    width: min(73px, 80%); aspect-ratio: 1; border-radius: 24px; background: linear-gradient(150deg,#323c57,#1c253b);
    border: 1px solid #e1e9ff62; color: #f3f6ff; box-shadow: 0 5px 14px #0e101a45; font-size: 20px; font-weight: 680; }
  [hidden] { display: none !important; }
  #caption { display: grid; justify-items: center; gap: 2px; max-width: 100%; flex: 0 0 auto; margin-top: 6px;
    min-width: 49px; border-radius: 10px; border: 1px solid #dce7ff50; background: #212531f2; color: #f9fcff;
    padding: 4px 8px; box-shadow: 0 1px 5px #10132055; line-height: 1.15; }
  #row, #details { display: flex; gap: 5px; align-items: center; min-width: 0; max-width: 100%; }
  #dot { width: 5px; height: 5px; flex: 0 0 5px; background: #adb9cf; border-radius: 50%; }
  [data-phase=running] #dot { background: #70e5b9; }
  [data-phase=attention] #dot { background: #ffcb88; }
  #name, #model { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 100%; }
  #name { font-size: 11px; font-weight: 650; }
  #phase { flex-shrink: 0; font-size: 9px; color: #f0f1f6; }
  #model { font-size: 10px; color: #cbd3e2; }
  #effort { flex-shrink: 0; font-size: 9px; color: #a5ead9; }
  #agent:focus-visible #caption { outline: 2px solid #a9deff; outline-offset: 2px; }
  #phone-task { display: grid; grid-template-columns: 6px minmax(0, 1fr); align-items: center; gap: 6px;
    max-width: 100%; min-height: 30px; margin: 5px 0 0; padding: 5px 7px; border-radius: 10px;
    border: 1px solid #dce7ff54; background: #212531f5; color: inherit; font: 11px/1.2 system-ui, sans-serif;
    text-align: left; cursor: pointer; }
  #phone-task:hover { background: #30374a; }
  #phone-task::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: #70e5b9; }
  #phone-task[data-tone=attention]::before { background: #ffcb88; }
  #phone-detail { display: block; margin-top: 2px; color: #cbd3e2; font-size: 10px; }
  #hud-model, #telemetry { border: 1px solid #b0c8ed50; background: #191e2bee; color: #edf3ff;
    border-radius: 9px; box-shadow: 0 3px 10px #080e1f50; font: 500 10px/1.2 system-ui;
    font-variant-numeric: tabular-nums; max-width: 100%; }
  #hud-model { display: flex; align-items: center; gap: 5px; flex: none; padding: 3px 7px; }
  #hud-model::before { content: ""; width: 5px; height: 5px; border-radius: 50%; flex: none; background: #9eacc5; }
  #agent[data-phase=running] #hud-model::before { background: #6af3c2; }
  #agent[data-phase=attention] #hud-model::before { background: #ffc478; }
  #hud-model-text, #hud-stage, .reading { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #telemetry { position: relative; display: grid; gap: 2px; width: 100%; flex: none; margin-top: 10px;
    padding: 4px 6px; text-align: left; }
  #hud-stage { color: #9df6db; font-weight: 680; }
  #agent[data-phase=attention] #hud-stage { color: #ffd299; }
  .reading { color: #cdd9ed; }
  #hud-speed { color: #fff; font-weight: 680; flex: none; }
  #hud-rate { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #hud-cost { flex: none; }
  #hud-today { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .split { display: flex; justify-content: space-between; align-items: baseline; gap: 3px; min-width: 0; }
  #ring { position: absolute; width: 77%; aspect-ratio: 1; left: 11.5%; top: 0;
    transform: translateY(-58%) scaleY(.17); pointer-events: none; }
  #ring::before, #ring i { content: ""; position: absolute; inset: 0; border-radius: 50%;
    mask-image: radial-gradient(farthest-side, transparent calc(100% - 2.7px), #000 calc(100% - 2.3px)); }
  #ring::before { background: repeating-conic-gradient(#bde6df80 0deg 2deg, transparent 2deg 5deg); }
  #ring i { opacity: .4; background: conic-gradient(from 10deg, transparent 0deg 263deg, color-mix(in srgb, var(--ring-color, #52f8b8) 14%, transparent) 267deg, var(--ring-color, #52f8b8) 323deg, #ffffff 351deg, transparent 359deg); }
  #agent[data-phase=running] #ring i { opacity: 1; animation: speed-ring var(--ring-period, 3.8s) linear infinite; }
  @keyframes speed-ring { to { transform: rotate(1turn); } }
  #agent:focus-visible #telemetry { outline: 2px solid #a9deff; }
  @media (prefers-reduced-motion: reduce) { :is(#art img, #ring i) { animation: none !important; transition: none !important; } }
  html[data-still] :is(#art img, #ring i) { animation: none !important; transition: none !important; }
</style>
</head><body>
<button type="button" id="agent">
  <span id="hud-model" hidden><span id="hud-model-text"></span></span>
  <span id="art" aria-hidden="true"><span id="initials"></span></span>
  <span id="caption"><span id="row"><i id="dot" aria-hidden="true"></i><b id="name"></b><span id="phase"></span></span>
    <span id="details"><span id="model"></span><span id="effort"></span></span></span>
  <span id="telemetry" hidden>
    <span id="ring" aria-hidden="true"><i></i></span>
    <span id="hud-stage"></span>
    <span class="reading split"><b id="hud-speed"></b><span id="hud-rate"></span></span>
    <span id="hud-performance" class="reading"></span>
    <span id="hud-network" class="reading"></span>
    <span class="reading split"><span id="hud-cost"></span><span id="hud-today"></span></span>
  </span>
</button>
<button type="button" id="phone-task" hidden><span><b id="phone-label"></b><small id="phone-detail"></small></span></button>
</body></html>`;
