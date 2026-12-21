import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createStudio } from './studio.js'
import { cast } from './cast.js'

import {director as makeDirector} from './choreography.js'
import {createExchange} from './exchange.js'
const el = selector => document.querySelector(selector)
const english = new URLSearchParams(location.search).get('lang') === 'en'
const labels = english
  ? {working:'Working', waiting:'Waiting', done:'Completed', error:'Error'}
  : {working:'执行中', waiting:'等待中', done:'已完成', error:'异常'}
const blank = { name:'', label:'', count:0, status:'waiting', events:[], action:'' }
const text = (value, size) => typeof value === 'string' ? value.slice(0,size) : ''
function actorsFrom(list) {
  const used = new Set()
  const slotFor = name => cast.findIndex(p=>name.toLowerCase().includes(p.key) || p.key==='qwen' && /千问/.test(name))
  const reserved = new Set(list.slice(0,6).map(a=>slotFor(text(a?.name,48))))
  return list.slice(0,6).flatMap(actor => {
    if (!actor || !Object.hasOwn(labels,actor.status) || !Array.isArray(actor.events)) return []
    const name = text(actor.name,48)
    const events = actor.events.slice(-60).map(e=>({time:text(e?.time,32),title:text(e?.title,100)})).filter(e=>e.title)
    if (!name || !events.length) return []
    const preferred = slotFor(name)
    const slot = preferred>=0 && !used.has(preferred) ? preferred : cast.findIndex((_,i)=>!used.has(i)&&!reserved.has(i))
    used.add(slot)
    return [{name,slot,status:actor.status,events,count:events.length,action:events.at(-1).title,label:labels[actor.status]}]
  })
}
const canvas = el('canvas')
let director,exchange,overview=false,room=false,auto=true,links=[],roster='',lastLink,active,noticeUntil=0
let presented=false, frameHandle=0, resizeObserver, stopped=false, lastSlots='', studio, camera, controls, renderer, current, actors=[], state, dark=true, prev=0, clock=0, focus=true, parentHidden=false, lastInteractionAt=performance.now()
const v=(...xyz)=>new T.Vector3(...xyz)
const select=slot=>actors.find(a=>a.slot===slot)
const say=(cn,en)=>english?en:cn
const modes={walk:say('漫游','Walk'),visit:say('串门','Visit'),meet:say('开会','Meet'),screen:say('共屏','Share'),home:say('归位','Return')}
function notice(msg,seconds=5){
 el('#notice').textContent=msg
 noticeUntil=clock+seconds
}
function frame(smooth=false){
 if(!studio||!current)return
 const {mode,lead,peer,moving}=director
 const wide=Math.max(1,1.35/camera.aspect)
 let center=v(0,1,0),offset=v(0,.62,.84).normalize().multiplyScalar(Math.max(18,20/camera.aspect))
 if(!overview){
  const st=studio.stations[current.slot]
  center=st.p.clone();center.y-=.38
  const direction=director.group.find(p=>p.id===current.slot)?.yaw??st.g.rotation.y
  offset=v(.1,.16,1).normalize().applyAxisAngle(v(0,1,0),direction).multiplyScalar(Math.max(5.25,4.4/camera.aspect))
 }else if(!moving&&mode!=='walk'){
  if(mode==='visit'){
   center=v((lead.x+peer.x)/2,1.57,(lead.z+peer.z)/2)
   offset=v(0,1.85,7).multiplyScalar(wide)
  }
  if(mode==='screen'||mode==='meet'){
   center=v(0,1.6,mode==='screen'?-.45:0)
   offset=v(0,mode==='meet'?5.3:4.7,mode==='screen'&&actors.length>4?10.7:9.3).multiplyScalar(wide)
  }
 }
 const alpha=smooth?.087:1
 controls.target.lerp(center,alpha)
 camera.position.lerp(center.add(offset),alpha)
 controls.update()
}
function size() {
 if(!camera)return
 const w=Math.max(1,canvas.clientWidth),h=Math.max(1,canvas.clientHeight)
 renderer.setSize(w,h,false)
 camera.aspect=w/h
 camera.updateProjectionMatrix()
 if(focus)frame()
}
function pick(actor,reset=true){
 current=actor
 el('section').hidden=!actor
 el('#actions').hidden=!actor
 el('#loading').hidden=!!actor
 el('#loading').textContent=say('暂无执行记录','No execution records')
 el('strong').textContent=actor?.name??''
 el('header span').textContent=actor?.label??''
 el('header span').dataset.status=actor?.status??''
 const rows=el('ol')
 rows.replaceChildren()
 if(!actor)return
 for(const button of el('#people').children)button.setAttribute('aria-pressed',String(+button.value===actor.slot))
 const target=el('#target'),previous=target.value
 target.replaceChildren()
 for(const p of actors)if(p!==actor)target.add(new Option(p.name,p.slot))
 if([...target.options].some(o=>o.value===previous))target.value=previous
 for(const event of actor.events.slice().reverse()){
  const row=document.createElement('li'),time=document.createElement('time')
  time.textContent=event.time
  row.append(time,event.title);rows.append(row)
 }
 if(reset){focus=true;el('section').scrollTop=0;size()}
}
function action(mode,destination,link){
 if(!current)return
 const to=link?.to??Number(el('#target').value)
 const id=link?.from??current.slot
 if(mode==='visit'&&(!select(to)||to===id))return
 director.go(mode,actors,id,to,destination??v(0,0,.86),link)
 overview=true;focus=true
 for(const k in modes)el('#'+k).setAttribute('aria-pressed',String(mode===k))
 if(link)notice(select(id).name+' → '+select(to).name+' · '+link.title,7.8)
 else if(mode==='walk')notice(current.name+say(' · 点击甲板选择目的地',' · Click the deck to move'),8)
 else if(!room&&mode!=='home')notice(say('场景动作 · 不触发任务','Scene only · no task changes'),3)
 else notice('',0)
}
function show(snapshot){
 actors=actorsFrom(snapshot.actors)
 const states=cast.map(()=>blank)
 room=snapshot.room===true
 document.body.dataset.room=String(room)
 const next=JSON.stringify([room,actors.map(a=>[a.slot,a.name])])
 const changed=next!==roster
 if(changed){
  roster=next;director=makeDirector(studio);overview=false;auto=true;lastLink=undefined;notice('',0)
  for(const k in modes)el('#'+k).removeAttribute('aria-pressed')
 }
 for(const id of ['all','target','visit','meet','screen'])el('#'+id).hidden=actors.length<2
 const bar=el('#people')
 bar.replaceChildren()
 studio.stations.forEach(st=>{st.g.visible=false})
 for(const actor of actors){
  states[actor.slot]=actor
  const st=studio.stations[actor.slot]
  st.g.visible=true
  if(state?.states[actor.slot]?.status!==actor.status&&actor.status==='done')st.command={n:st.command.n+1,i:2}
  else if(actor.status!=='done')st.command={n:0,i:0}
  const b=document.createElement('button')
  b.textContent=actor.name;b.value=actor.slot
  b.onclick=()=>{lastInteractionAt=performance.now();overview=false;auto=false;pick(actor)}
  bar.append(b)
 }
 state={states,links:[],progress:0}
 active=actors[snapshot.active]?.slot??actors[0]?.slot
 const actor=!changed&&!auto&&select(current?.slot)||select(active)
 pick(actor,changed||current?.slot!==actor?.slot&&!overview)
 links=[]
 const rail=el('#links')
 rail.replaceChildren()
 for(const raw of Array.isArray(snapshot.links)?snapshot.links.slice(-30):[]){
  const from=actors[raw?.from],to=actors[raw?.to]
  if(!from||!to||from===to||!text(raw.id,64))continue
  const link={id:text(raw.id,64),from:from.slot,to:to.slot,title:text(raw.title,100),kind:raw.kind}
  links.push(link)
  const replay=document.createElement('button')
  replay.textContent='▷ '+text(raw.time,32)+'  '+from.name+' → '+to.name+' · '+link.title
  replay.onclick=()=>{lastInteractionAt=performance.now();auto=false;pick(to,false);action(room?'screen':'visit',null,link)}
  rail.prepend(replay)
 }
 rail.hidden=!links.length
 const old=director.link
 if(old&&!links.some(l=>l.id===old.id&&l.from===old.from&&l.to===old.to&&l.title===old.title)){
  lastLink=undefined
  action(room?'meet':'home')
  notice('',0)
 }
 const latest=links.at(-1)
 if(auto&&latest&&latest.id!==lastLink){
  action(room?'screen':'visit',null,latest)
  if(!room)notice(say('交接回放 · ','Replay · ')+select(latest.from).name+' → '+select(latest.to).name+' · '+latest.title,7.8)
 }
 else if(room&&changed)action('meet')
 else if(room&&auto&&!latest&&lastLink)action('meet')
 lastLink=latest?.id
}
function draw(now){
 if(stopped)return
 frameHandle=requestAnimationFrame(draw)
 if(!current||document.hidden||parentHidden||canvas.clientWidth===0||canvas.clientHeight===0)return
 const idle=!director.moving&&!state.links.length&&!actors.some(a=>a.status==='working')&&now-lastInteractionAt>1500
 if(now-prev<(idle?160:30))return
 const dt=Math.min(.12,(now-prev)/1000)
 clock+=dt;prev=now
 state.motions=director.step(dt,clock)
 state.clear=director.mode!=='home'||director.moving
 // Keep the visitor and host in frame as the camera closes in. Manual
 // orbit restores the rest of the cast so the deck can be explored.
 state.pair=focus&&overview&&!director.moving&&director.mode==='visit'
  ?[director.lead.id,director.peer.id]:null
 const link=director.link
 state.links=link?[link]:[]
 if(room&&state.motions[active]&&select(active)?.status==='working'&&!link)state.motions[active].talk=true
 const speaker=link?(director.age<4.7?link.from:link.to):(room?active:current.slot)
 exchange(director,actors,speaker,dt)
 el('#notice').hidden=clock>=noticeUntil
 if(focus&&(state.clear||overview))frame(true)
 else controls.update()
 studio.update(clock,state,overview?null:current.slot,false,false,true,[],'',null,false,overview?null:controls.target)
 try{
  renderer.render(studio.scene,camera)
  if(renderer.getContext().isContextLost())return
 }catch{fail();return}
 if(!presented){
  presented=true
  parent.postMessage({type:'cove:presented'},location.origin)
 }
 const slots=actors.map(a=>a.slot)
 const key=slots.join(',')
 if(key!==lastSlots){
  lastSlots=key
  // Do not compete for the first paint with model IO and decoding.
  setTimeout(()=>{if(key===lastSlots&&!stopped)studio.enhance(slots)},0)
 }
}
function actions(){
 for(const k in modes){
  const button=el('#'+k)
  button.textContent=modes[k]
  button.onclick=()=>{lastInteractionAt=performance.now();auto=false;action(k)}
 }
 let start
 canvas.addEventListener('pointerdown',e=>{lastInteractionAt=performance.now();start=[e.clientX,e.clientY]})
 canvas.addEventListener('wheel',()=>{lastInteractionAt=performance.now()},{passive:true})
 canvas.addEventListener('pointerup',e=>{
  lastInteractionAt=performance.now()
  if(!current||!start||Math.hypot(e.clientX-start[0],e.clientY-start[1])>5)return
  const r=canvas.getBoundingClientRect(),ray=new T.Raycaster()
  ray.setFromCamera({x:(e.clientX-r.x)*2/r.width-1,y:1-(e.clientY-r.y)*2/r.height},camera)
  if(director.mode==='walk'){
   const point=ray.ray.intersectPlane(new T.Plane(v(0,1,0),0),v())
   if(point&&point.length()<6.5)action('walk',point)
   return
  }
  const hit=actors.filter(a=>!studio.stations[a.slot].operator.group.userData.passThrough)
   .map(a=>({a,d:ray.intersectObject(studio.stations[a.slot].operator.actor,true)[0]?.distance??Infinity})).sort((a,b)=>a.d-b.d)[0]
  if(hit&&isFinite(hit.d)){overview=false;auto=false;pick(hit.a)}
 })
}
function start(){
  renderer=new T.WebGLRenderer({canvas,antialias:true})
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5))
  renderer.shadowMap.enabled=true
  renderer.shadowMap.type=T.PCFShadowMap
  renderer.toneMapping=T.ACESFilmicToneMapping
  renderer.toneMappingExposure=1.04
  camera=new T.PerspectiveCamera(39,1,.11,300)
  studio=createStudio(renderer,camera)
  exchange=createExchange(studio.scene,english)
  actions()
  controls=new OrbitControls(camera,canvas)
  controls.enableDamping=true;controls.enablePan=false
  controls.minDistance=1.2;controls.maxDistance=48;controls.maxPolarAngle=1.46
  controls.addEventListener('start',()=>{focus=false;lastInteractionAt=performance.now()})
  resizeObserver=new ResizeObserver(size);resizeObserver.observe(el('main'))
  el('#light').onclick=()=>{lastInteractionAt=performance.now();dark=!dark;studio.night(dark);el('#light').textContent=dark?'☼':'☾'}
  el('#target').setAttribute('aria-label',say('拜访对象','Visit target'))
  el('#all').textContent=english?'All':'全景'
  el('#all').onclick=()=>{lastInteractionAt=performance.now();auto=true;overview=true;focus=true;frame()}
  el('#reset').onclick=()=>{lastInteractionAt=performance.now();overview=false;focus=true;frame()}
  for(const [k,cn,en] of [['light','切换昼夜','Toggle daylight'],['reset','回到正面','Reset view']]){
    const button=el('#'+k)
    button.title=english?en:cn
    button.setAttribute('aria-label',button.title)
  }
  show({actors:[]})
  window.addEventListener('message',({source,origin,data})=>{
    if(stopped||source!==parent||parent===window||origin!==location.origin)return
    if(data?.type==='cove:visibility'){
      parentHidden=data.visible===false
      if(!parentHidden)lastInteractionAt=performance.now()
      return
    }
    if(data?.type!=='cove:snapshot'||!Array.isArray(data.actors))return
    lastInteractionAt=performance.now()
    show(data)
  })
  canvas.addEventListener('webglcontextlost',fail,{once:true})
  window.addEventListener('pagehide',dispose,{once:true})
  if(parent!==window) parent.postMessage({type:'cove:ready'},location.origin)
  frameHandle=requestAnimationFrame(draw)
}
function dispose(){
  stopped=true
  cancelAnimationFrame(frameHandle)
  resizeObserver?.disconnect()
  controls?.dispose()
  studio?.dispose()
  renderer?.dispose()
}
function fail(){
  if(stopped)return
  dispose()
  el('#loading').hidden=false
  el('#loading').textContent=say('3D 加载失败，请检查 WebGL 2 或切回执行记录。','3D unavailable. Check WebGL 2.')
  parent.postMessage({type:'cove:error'},location.origin)
}
try{start()}catch{fail()}
