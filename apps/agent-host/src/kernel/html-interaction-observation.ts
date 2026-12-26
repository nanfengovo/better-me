/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

// The Web server also imports this Host module under a Node-only tsconfig.
// DOM values are used exclusively inside functions sent to the browser.
/** Serialized into a fresh Chromium isolated world, never the author's JS
 * realm. Keep this function self-contained. Reject excessive or ambiguous
 * DOMs rather than exporting guest state, handlers or HTML to the Host. */
export function observeHtmlFrame() {
  if (document.URL !== "about:srcdoc" || !document.body || document.getElementsByTagName("*").length > 1200) return;
  const visible = (element: Element) => {
    if (!element.checkVisibility({checkVisibilityCSS:true, checkOpacity:true}) ||
        element.closest("[hidden],[inert]")) return false;
    const box = element.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    const center = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return element.contains(center);
  };
  const controls = Array.from(document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("input,select,button"));
  if (controls.length > 48) return;
  const fields = controls.map((field,index) => {
    if (!visible(field) || field.matches(":disabled,[aria-disabled=true],[readonly]")) return;
    const type = field.type;
    if (field instanceof HTMLInputElement && (type === "range" || type === "number")) {
      return {index, type, value:field.value, up: !field.max || Number(field.value) < Number(field.max)};
    }
    if (field instanceof HTMLSelectElement && !field.multiple) {
      const other = Array.from(field.options).findIndex(o=>!o.matches(":disabled") && !o.hidden && o.value !== field.value);
      if (other >= 0 && field.selectedIndex >= 0) return {index, type, value:field.value, other, original:field.selectedIndex};
    }
    if (field instanceof HTMLInputElement && type === "checkbox") return {index,type,value:String(field.checked)};
    if (field instanceof HTMLButtonElement || type === "button" || type === "submit") return {index,type:"button",value:""};
  }).filter(item=>item!==undefined);
  const text:string[] = [], times:string[] = [];
  const cells=new Map<HTMLTableCellElement,string>();
  const walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  let length = 0;
  for (let node=walker.nextNode();node;node=walker.nextNode()) {
    const parent = node.parentElement, line = node.textContent?.trim();
    if (!parent || !line || parent.closest("script,style,button,select,textarea,template,noscript") ||
        !visible(parent) || /^rgba\(.*,\s*0\)$/u.test(getComputedStyle(parent).color)) continue;
    length += line.length;
    if (length>16000) return;
    text.push(line);
    const cell=parent.closest<HTMLTableCellElement>("td,th");
    if(cell)cells.set(cell,(cells.get(cell)??"")+" "+line);
    if (parent.closest("time")) times.push(line);
  }
  const tables:string[][][]=[];
  for (const table of document.querySelectorAll("table")) {
    const rows = Array.from(table.rows, row=>Array.from(row.cells).filter(visible).map(cell=>cells.get(cell)??""));
    if (rows.length >= 2 && rows[0]!.length >= 2 && rows.every(row=>row.length===rows[0]!.length && row.some(Boolean))) tables.push(rows);
  }
  // A chart label, legend or a painted canvas with no observable series is
  // not evidence of plotted values. Support actual visible SVG data marks.
  const lines:string[]=[], bars:string[]=[];
  const transparent=(color:string)=>color==="none"||/^rgba\(.*,\s*0\)$/u.test(color);
  for (const svg of document.querySelectorAll("svg")) {
    if (!visible(svg))continue;
    for (const mark of svg.querySelectorAll("polyline,path")) {
      if (!(mark instanceof SVGGeometryElement) || !mark.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})) continue;
      const style=getComputedStyle(mark), box=mark.getBoundingClientRect();
      if (transparent(style.stroke) || Number(style.strokeOpacity)===0 || !parseFloat(style.strokeWidth) || box.width<4 ||
          box.right<0 || box.bottom<0 || box.left>innerWidth || box.top>innerHeight) continue;
      let points:[number,number][]=[];
      if (mark instanceof SVGPolylineElement && mark.points.numberOfItems<=256) {
        points=Array.from(mark.points,p=>[p.x,p.y]);
      } else if (mark instanceof SVGPathElement) {
        const d=mark.getAttribute("d")??"";
        if (d.length>2048 || !/^M[\s,0-9.+EeL-]+$/u.test(d) || mark.getTotalLength()<=0)continue;
        const xy=d.slice(1).trim().split(/[\s,L]+/u).map(Number);
        if(xy.length%2 || xy.some(n=>!Number.isFinite(n)))continue;
        for(let j=0;j<xy.length;j+=2)points.push([xy[j]!,xy[j+1]!]);
      }
      // A single stroke, a closed border or an arbitrary icon is insufficient.
      if(points.length>=3 && points.every(([x],i)=>!i||x>points[i-1]![0]))lines.push(JSON.stringify(points));
    }
    const rects=Array.from(svg.querySelectorAll("rect")).filter(visible).filter(r=>!transparent(getComputedStyle(r).fill)&&Number(getComputedStyle(r).fillOpacity)>0);
    if (rects.length>=2 && new Set(rects.map(r=>r.x.baseVal.value)).size>=2 && new Set(rects.map(r=>r.height.baseVal.value)).size>=2)
      bars.push(JSON.stringify(rects.map(r=>[r.x.baseVal.value,r.height.baseVal.value])));
  }
  if (lines.length>24 || bars.length>24) return;
  const result={fields,text,times,tables,lines,bars};
  if(JSON.stringify(result).length<=65536)return result;
}

export type HtmlObservation = NonNullable<ReturnType<typeof observeHtmlFrame>>;
