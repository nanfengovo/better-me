// Build the Web app first, then run: node apps/web/tests/workspace-responsive-smoke.mjs
// All requests use synthetic data. External network and real application writes are blocked.
import { chromium } from "playwright-core";
import { mkdirSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = resolve(process.env.WEB_ROOT ?? fileURLToPath(new URL('../dist', import.meta.url)));
let failures = 0;
const origin = 'http://127.0.0.1:5489';
const output = process.env.QA_OUTPUT;
if (output) mkdirSync(output, { recursive: true });
const principal={id:'2d0c94ed-55ff-4c70-8563-3ea4690779df',username:'qa',displayName:'响应式验收'};
const specs=[
 ['home','.continuity-home'],['agent','.advisor-workspace'],['growth','.growth-workspace'],
 ['resources','.knowledge-hub-workspace'],['autopilot','.studio-workshop'],['settings','.os-settings-content[data-section=appearance]'],
];
const sizes=[['ultrawide',2560,1080],['wide',1920,1080],['laptop',1366,768],['split',1440,900,520],['tablet',768,1024],['phone',390,844],['android',412,915],['small',320,640],['landscape',844,390]];
(async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',args:['--no-proxy-server']});
 try{
 for(const [name,selector] of specs.filter(([name])=>!process.env.ONLY||name===process.env.ONLY)) for(const [size,width,height,winWidth] of sizes){
   const mobile=['phone','android','small','landscape','tablet'].includes(size);
   const ctx=await browser.newContext({viewport:{width,height},locale:'zh-CN',hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce',serviceWorkers:'block'});
   const p=await ctx.newPage();p.setDefaultTimeout(5000);
   const action = (locator, options) => mobile ? locator.tap(options) : locator.click(options);
   const errors=[];p.on('pageerror',e=>errors.push(e.message));
   await p.route('**/*',async r=>{
     const req=r.request(),u=new URL(req.url()),path=u.pathname;
     if(u.origin!==origin)return r.abort();
     if(path.startsWith('/api/')||path.startsWith('/__better-me/')||req.method()!=='GET'){
       const responses = {
         '/api/v1/agent/growth/learning/materials': { materials: [] },
         '/api/v1/agent/growth/learning/paths': { paths: [] },
         '/api/v1/agent/growth/learning/training': { kits: [] },
       };
       const json = responses[path] ??
         (path.endsWith('/identity/session') ? { principal } :
           path.endsWith('/records/continuity') ? { ownerId: principal.id, revision: 0 } :
           path.endsWith('/tasks/summary') ? { tasks: [], total: 0 } :
           path.endsWith('/capabilities') ? { runtimes: [] } : {});
       return r.fulfill({status:200,json,headers:{'X-BetterMe-Owner':principal.id}});
     }
     const file = resolve(assets, '.' + (path==='/'?'/index.html':decodeURIComponent(path)));
     if (!file.startsWith(assets + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return r.fulfill({ status: 404, body: '' });
     return r.fulfill({ path: file });
   });
   try{
    await p.goto(origin+'/?workspace='+(name==='settings'?'home':name),{waitUntil:'domcontentloaded', timeout:20000});
    await p.locator('.os-desktop').first().waitFor({timeout:15000});
    const win=p.locator(name==='settings'?'.os-settings-window':'.os-business-window').first();
    if(name==='settings') await p.evaluate(()=>window.dispatchEvent(new CustomEvent('betterme:open-settings',{detail:'appearance'})));
    await win.waitFor();
    if(winWidth)await win.evaluate((el,w)=>{el.style.setProperty('width',w+'px','important');el.style.setProperty('left','12px','important');el.style.setProperty('right','auto','important');el.style.setProperty('min-width','0','important')},winWidth);
    const root=p.locator(selector+':visible').first();
    await root.waitFor({timeout:8000});
    const metric=await root.evaluate(el=>{
      const br=el.getBoundingClientRect(),window=el.closest('.os-window-content');
      return { width:Math.round(br.width), win:window?.clientWidth, overflow:el.scrollWidth-el.clientWidth, winOverflow:window?window.scrollWidth-window.clientWidth:0, doc:document.documentElement.scrollWidth-innerWidth, appearance:el.querySelector('.os-palette-dot')?.getBoundingClientRect().width, y:Math.round(br.y)};
    });
    const hit = root.locator(({home:'.continuity-hero button',agent:'textarea',growth:'.learning-tabs button',resources:'button',autopilot:'.studio-console-tab-group button',settings:'.os-appearance-options button'})[name]).first();
    if(!(await hit.count())) throw Error('Missing primary control');
    await action(hit,{trial:true,timeout:3500});
    if(metric.overflow>1||metric.winOverflow>1||metric.doc>1||errors.length||(winWidth && Math.abs(winWidth - metric.win) > 6)) throw Error(JSON.stringify({metric,errors}));
    if(name==='autopilot' && size==='wide'){
      const dock=p.locator('.os-dock-system');
      await dock.evaluate(el=>el.setAttribute('data-visible','true'));
      const panel=root.locator('.studio-dock').first();
      const dockBox = await dock.locator('.os-dock').boundingBox();
      const panelBox = await panel.boundingBox();
      if (!dockBox || !panelBox || panelBox.y + panelBox.height > dockBox.y + 1) throw Error('System Dock overlays workspace controls');
    }
    if(name==='agent'){
      const jd=root.locator('textarea').first();
      await jd.fill('隔离响应式验收：仅输入草稿，不提交分析。');
      const fields=root.getByText('岗位字段与来源导入',{exact:true});
      await action(fields);
      if(!(await jd.inputValue()).includes('隔离响应式验收')) throw Error('JD draft was lost');
    }
    if(name==='growth'){
      const plans=root.getByRole('button',{name:'长短期规划',exact:true});
      await action(plans);
      if(await plans.getAttribute('aria-pressed')!=='true') throw Error('Growth view did not change');
      await action(root.getByRole('button',{name:'资料与隔时复测',exact:true}));
    }
    if(name==='resources'){
      const sources=root.getByRole('button',{name:'来源与凭据设置',exact:true});
      await action(sources);
      await p.locator('.os-settings-content[data-section=sources]').waitFor();
      await p.keyboard.press('Escape');
    }
    if(name==='settings'){
      if(mobile && metric.appearance < 44) throw Error('Appearance swatch is below 44 px');
      const theme=root.getByRole('button',{name:'深色',exact:true});
      await action(theme);
      if(await theme.getAttribute('aria-pressed')!=='true') throw Error('Theme switch did not update');
      const back = root.getByRole('button',{name:'全部设置',exact:true});
      if (await back.isVisible()){
        await action(back);
        await action(win.locator('.os-settings-sidebar nav button').filter({hasText:'外观'}));
        await theme.waitFor();
        if(await theme.getAttribute('aria-pressed')!=='true') throw Error('Theme lost on return');
      }
    }
    if((size==='phone'||size==='wide'||size==='split') && output)await p.screenshot({path:output+'/'+name+'-'+size+'.png',animations:'disabled',timeout:15000});
    console.log(JSON.stringify({name,size,...metric,errors}));
   }catch(e){failures++;console.log(JSON.stringify({name,size,fail:String(e).split('\n')[0],errors}));}
   finally{await ctx.close();}
 }
 }finally{await browser.close();process.exitCode=failures?1:0;}
})();
