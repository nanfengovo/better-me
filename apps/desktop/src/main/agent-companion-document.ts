export function agentCompanionDocument(origin: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${origin}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'">
<title>BetterMe Agent · 悬浮窗</title>
<style>
  * { box-sizing: border-box; }
  html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: transparent; }
  body { padding: 6px; color: #f9fcff; font: 12px system-ui, sans-serif; user-select: none; }
  #agent { display: flex; flex-direction: column; align-items: center; height: 100%; width: 100%; padding: 0;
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
  #initials[hidden], #caption[hidden], #details[hidden], #model[hidden], #phase[hidden], #effort[hidden] { display: none; }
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
  @media (prefers-reduced-motion: reduce) { #art img { animation: none !important; transition: none !important; } }
  html[data-still] #art img { animation: none !important; transition: none !important; }
</style>
</head><body>
<button type="button" id="agent">
  <span id="art" aria-hidden="true"><span id="initials"></span></span>
  <span id="caption"><span id="row"><i id="dot" aria-hidden="true"></i><b id="name"></b><span id="phase"></span></span>
    <span id="details"><span id="model"></span><span id="effort"></span></span></span>
</button>
</body></html>`)}`;
}
