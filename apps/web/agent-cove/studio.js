import {concealForeground} from './framing.js'
import {cast} from './cast.js'

import * as T from 'three'
import {makeDesk} from './desks'
import {seatAgent} from './hero'
import {addDust} from './effects'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {createOcean} from './ocean'


import {createGlobe} from './globe'
const v=(...args)=>new T.Vector3(...args),twopi=Math.PI*2
export const colors=[0x8aeace,0xbd9df7,0x59ceff,0xffad7a,0xf5aaba,0x9fcbff]
const seats=[[-2.55,-4.12,.135],[2.55,-4.12,-.135],[-4.19,-.78,.22],[4.19,-.78,-.22],[-2.12,2.83,.21],[2.12,2.83,-.21]]
function group(parent,x=0,y=0,z=0){const g=new T.Group();parent.add(g);g.position.set(x,y,z);return g}
function mesh(parent,geo,mat,x=0,y=0,z=0){
 const obj=new T.Mesh(geo,mat);parent.add(obj);obj.position.set(x,y,z);return obj
}
function gradient(){
 const c=document.createElement('canvas');c.width=c.height=128
 const ctx=c.getContext('2d'),grad=ctx.createRadialGradient(64,64,0,64,64,64)
 for(let [r,o] of [[0,1],[.34,.63],[.72,.2],[1,0]])grad.addColorStop(r,'rgba(255,255,255,'+o+')')
 ctx.fillStyle=grad;ctx.fillRect(0,0,128,128);return new T.CanvasTexture(c)
}
const shade=gradient()
function ao(o,x,z,w,d,y=.012,opacity=.36){
 const s=mesh(o,new T.PlaneGeometry(w,d),new T.MeshBasicMaterial({map:shade,transparent:true,depthWrite:false,color:0x461d0c,opacity}),x,y,z)
 s.rotation.x=-Math.PI/2
 return s
}
async function loadCove(){
 const loader=new GLTFLoader()
 const model=(await loader.loadAsync('./models/atelier.glb')).scene
 model.traverse(n=>{if(n.isMesh){if(n.material.name==='WalnutMarquetry'){n.material.bumpMap=n.material.map;n.material.bumpScale=.0025;}n.receiveShadow=true;n.castShadow=true}})
 return model
}
export async function createStudio(renderer,camera){
 const scene=new T.Scene()
 const ocean=createOcean(scene),deskEarth=createGlobe().group
 scene.add(deskEarth);deskEarth.position.set(0,1.84,0);deskEarth.scale.setScalar(.92)
 const sun=new T.DirectionalLight(0xfff0de,2.12)
 sun.position.set(-9,11,8);sun.castShadow=true
 const shadow=sun.shadow
 Object.assign(shadow.camera,{left:-10,right:10,top:10,bottom:-10,near:1,far:39})
 shadow.mapSize.set(2048,2048);shadow.bias=-.00025;shadow.normalBias=.013;shadow.radius=3.4
 const ambient=new T.HemisphereLight(0xeaf6ff,0xffe4c7,1.18)
 const rim=new T.DirectionalLight(0xd1edff,1.17);rim.position.set(4,5,-7)
 const center=new T.PointLight(0x33f5ff,0,7,1.6);center.position.set(0,2.1,0)
 scene.add(sun,ambient,rim,center)
 const gen=new T.PMREMGenerator(renderer);const room=new RoomEnvironment();scene.environment=gen.fromScene(room,.04).texture;room.dispose();gen.dispose()
 scene.environmentIntensity=.32
 const [cove,operators]=await Promise.all([loadCove(),Promise.all(cast.map((_,i)=>seatAgent(i)))])
 const centerAO=ao(scene,0,0,4.15,4.15,.024,.75)
 scene.add(cove)
 const orrery=group(scene)
 for(const node of [...cove.children]){
   if(!node.name.startsWith('Orrery_'))continue
   node.material=node.material.clone()
   orrery.attach(node)
 }
 // Isolate the desktop globe from the job explorer's shared geometry.
 deskEarth.traverse(node=>{
   if(!node.material)return
   const source=node.material
   node.material=source.clone()
   node.material.uniforms={...source.uniforms}
 })
 orrery.add(deskEarth)
 const dust=addDust(scene)
 let dark=true
 const look={x:0,y:0}
 const stations=seats.map(([x,z,angle],i)=>{
  const g=group(scene,x,0,z);g.rotation.y=angle;g.name='Agent '+(i+1);g.userData.id=i
  const deskGroup=group(g,0,0,0)
  const size=1.31
  g.scale.setScalar(size)
  deskGroup.position.set(0,-.012,-.217)
  const desk=makeDesk(deskGroup,i,colors[i]),operator=operators[i]
  g.add(operator.group)
  const shadow=ao(g,0,0,1.85,1.36,.026,.79)
  const feet=[ao(g,0,.75,3.19,2.35,.024,.73)]
  for(const k of [-1,1])feet.push(ao(g,k*.81,.73,.79,1.56,.025,.83))
  const ring=mesh(g,new T.RingGeometry(1.18,1.193,128),new T.MeshBasicMaterial({color:colors[i],transparent:true,opacity:.85,depthWrite:false}),0,.028,.46)
  ring.rotation.x=-Math.PI/2
  const bulb=new T.PointLight(0xffb069,0,2.8,1.5)
  bulb.position.set(-.64,1.42,.85);g.add(bulb)
  return {g,shadow,feet,chair:operator.group.getObjectByName("Chair"),deskGroup,desk,operator,ring,bulb,p:v(x,operator.faceY*size,z),command:{n:0,i:0}}
 })
 const halos=[]
 for(let i=0;i<8;i++){
  const a=(i+.5)*Math.PI/4
  const glow=new T.Sprite(new T.SpriteMaterial({map:shade,color:0xffaf43,depthWrite:false,transparent:true,blending:T.AdditiveBlending}))
  glow.position.set(6.32*Math.cos(a),.685,6.32*Math.sin(a));glow.scale.setScalar(1.54);glow.material.opacity=.65
  scene.add(glow);halos.push(glow)
  const pool=mesh(scene,new T.PlaneGeometry(2.27,2.27),new T.MeshBasicMaterial({map:shade,blending:T.AdditiveBlending,color:0xff9843,opacity:.32,transparent:true,depthWrite:false}),6.12*Math.cos(a),.026,6.12*Math.sin(a))
  pool.rotation.x=-Math.PI/2;halos.push(pool)
 }
 const focus=new T.SpotLight(0xffe0bc,0,10,.58,.93,1.4)
 scene.add(focus,focus.target)
 function night(yes){
  dark=yes
  ocean.setNight(yes);sun.intensity=yes?1.03:2.37;sun.color.set(yes?0xb4ceff:0xffe1b6)
  ambient.intensity=yes?.79:1.02;ambient.color.set(yes?0x93adff:0xeaf6ff)
  rim.intensity=yes?2.08:1.24;rim.color.set(yes?0xffbb8a:0xd4ecff)
  scene.environmentIntensity=yes?.28:.32
  center.intensity=yes?4.2:1.3
  halos.forEach(h=>h.visible=yes)
 }
 night(true)
 const fade=concealForeground(camera,stations,orrery)

 function update(time,state,selected,isPlanet,showLinks,running,speakers,utterance,filmTarget,accepted,aimPoint,line){
  if(isPlanet)return
  ocean.update(time);deskEarth.rotation.y=Math.sin(time*.22)*.33;deskEarth.position.y=1.853+Math.sin(time*1.6)*.054
  dust(time,dark)
  const hot=selected??filmTarget??speakers.at(-1)
  if(hot!=null){
   const target=stations[hot].p
   focus.position.set(target.x-1.1,4.75,target.z+2.2);focus.target.position.copy(target)
  }
  focus.intensity+=( (hot!=null?(dark?14.2:5):0)-focus.intensity)*.085
  stations.forEach(({operator,desk,bulb,ring,command},i)=>{
   const {status}=state.states[i]
   desk.screen(state.states[i])
   const focusedLine=filmTarget===i&&line
   const talking=!!focusedLine||speakers.includes(i)
   const incoming=state.links.filter(l=>l.to===i).at(-1)
   const outgoing=state.links.filter(l=>l.from===i).at(-1)
   const peer=(talking?outgoing?.to:incoming?.from)??speakers.at(-1)??i
   const dx=seats[peer][0]-seats[i][0],dz=seats[peer][1]-seats[i][1]
   const delta=Math.atan2(dx,dz)-seats[i][2]
   const bearing=peer===i?0:T.MathUtils.clamp(Math.atan2(Math.sin(delta),Math.cos(delta)),-.66,.66)
   const centerStage=selected===i||filmTarget===i
   const cue={accepted,status,talking,receiving:!!incoming,selected:selected===i,bearing,peer,look:centerStage?look:null,command,night:dark,utterance:focusedLine?.id??utterance,hero:filmTarget===i,seconds:state.progress*90,state:state.states[i]}
   const motion=state.motions?.[i]
   cue.motion=motion
   const st=stations[i]
   st.clear=motion?.clear
   st.shadow.position.set(motion?.x||0,.026,motion?.z||0)
   st.feet.forEach(s=>s.visible=!st.clear)
   st.chair.visible=!(motion?.stand>.93)
   operator.update(time,cue)
   operator.face.getWorldPosition(stations[i].p)
   desk.setActive(status,talking,centerStage,dark)
   desk.update(time)
   ring.visible=!st.clear&&(talking||centerStage)
   ring.material.opacity=.57+.22*Math.cos(3.1*time)
   bulb.intensity=st.clear?0:(dark?.91:.17)*(talking?1.4:1)
  })
  // Keep the same foreground mask if the user grabs the director's
  // close-up and starts orbiting or zooming by hand.
  let subject=selected??filmTarget
  if(subject==null&&aimPoint&&aimPoint.distanceTo(camera.position)<9.5){
   const near=stations.findIndex(st=>st.p.distanceTo(aimPoint)<1.88)
   if(near>=0)subject=near
  }
  centerAO.visible=!state.clear
  fade(time,subject,state.clear,state.pair)

 }
 return {scene,stations,night,update,deskEarth,look}
}
