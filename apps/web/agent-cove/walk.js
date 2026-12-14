import * as T from 'three'

const {PI,sin,cos,abs,min,max,hypot,acos,atan2}=Math
const {lerp,clamp,smoothstep}=T.MathUtils
const thigh=.365,shin=.465,ankle=.105,hipY=.582,rise=.305,cycle=.91
const still={x:0,z:0,yaw:0,stand:0,walk:0,stride:0,point:0,look:0,talk:false}

function pivot(parent,name,x=0,y=0,z=0){
 const node=new T.Group()
 node.name=name
 node.position.set(x,y,z)
 parent.add(node)
 return node
}

// The seated GLBs contain loose boot pieces batched with the skirt by
// material. Reindex whole triangles once, keeping the original boot trim.
function split(source,choose,parents,offset){
 const {position,normal}=source.geometry.attributes
 const index=source.geometry.index.array
 const batches=parents.map(()=>({lookup:new Map(),points:[],normals:[],faces:[]}))
 for(let i=0;i<index.length;i+=3){
  const a=index[i],b=index[i+1],c=index[i+2]
  const n=choose((position.getX(a)+position.getX(b)+position.getX(c))/3,
    (position.getY(a)+position.getY(b)+position.getY(c))/3)
  const batch=batches[n]
  for(let j=i;j<i+3;j++){
   const v=index[j]
   if(!batch.lookup.has(v)){
    batch.lookup.set(v,batch.lookup.size)
    const [x,y,z]=offset[n]
    batch.points.push(position.getX(v)+x,position.getY(v)+y,position.getZ(v)+z)
    batch.normals.push(normal.getX(v),normal.getY(v),normal.getZ(v))
   }
   batch.faces.push(batch.lookup.get(v))
  }
 }
 source.removeFromParent()
 source.geometry.dispose()
 for(const [n,b] of batches.entries()){
  if(!b.faces.length)continue
  const geometry=new T.BufferGeometry()
  geometry.setIndex(b.faces)
  geometry.setAttribute('position',new T.Float32BufferAttribute(b.points,3))
  geometry.setAttribute('normal',new T.Float32BufferAttribute(b.normals,3))
  const mesh=new T.Mesh(geometry,source.material)
  mesh.name=source.name+(n?'_'+parents[n].name:'')
  parents[n].add(mesh)
 }
}

// Swept silhouettes with overlapping caps keep the knee closed in flexion.
function limb(parent,mat,profile){
 const points=profile.map(([r,y])=>new T.Vector2(r,y))
 const shape=new T.LatheGeometry(points,24)
 const mesh=new T.Mesh(shape,mat)
 mesh.name=parent.name+'_Leg'
 parent.add(mesh)
}
function leg(body,side,skin){
 const dir=side==='R'?-1:1
 const hip=pivot(body,'Hip'+side,dir*.094,hipY,0)
 const knee=pivot(hip,'Knee'+side,0,-thigh,0)
 const foot=pivot(knee,'Ankle'+side,0,-shin,0)
 limb(hip,skin,[[0,-.432],[.035,-.424],[.058,-.403],[.071,-.374],
   [.075,-.32],[.083,-.236],[.091,-.105],[.091,0],[.07,.047],[0,.078]])
 limb(knee,skin,[[0,-.49],[.044,-.475],[.046,-.407],[.052,-.351],[.064,-.26],
   [.072,-.194],[.075,-.154],[.07,-.068],[.068,-.015],[.061,.024],[.041,.048],[0,.065]])
 return {hip,knee,foot,dir}
}

function skirtPanel(mesh){
 const g=mesh.geometry,p=g.attributes.position
 p.setUsage(T.DynamicDrawUsage)
 const rest=p.array.slice()
 const hem=new Float32Array(p.count)
 const fall=new Float32Array(p.count)
 const raised=rest.slice()
 for(let j=0;j<p.count;j++){
  const x=p.getX(j),y=p.getY(j),z=p.getZ(j)
  const t=1-smoothstep(y,-.13,.166)
  hem[j]=t
  fall[j]=smoothstep(z,.04,.325)*smoothstep(t,.085,.71)
  raised[3*j]=x*(1+.12*t)
  raised[3*j+1]=y-.293*t
  raised[3*j+2]=z*(1-(z>0?.38:.01)*smoothstep(z,.1,.378))-.013*t
 }
 let prev=-1
 return (s,phase,moving,kneeR,kneeL)=>{
  if(!moving&&prev===s)return
  prev=moving?-1:s
  // Lift the front folds over the advancing knee before letting the
  // weighted hem settle. Apply the same displacement to the piping.
  const slack=.465-.223*s
  const r=max(0,kneeR+.129-slack)*smoothstep(s,0,.23)
  const l=max(0,kneeL+.129-slack)*smoothstep(s,0,.23)
  for(let j=0;j<p.count;j++){
   const i=j*3,swish=hem[j]*moving
   const x=raised[i],z=raised[i+2]
   p.setXYZ(j,lerp(rest[i],x,s)+swish*.018*cos(phase),
    lerp(rest[i+1],raised[i+1],s)+swish*(.024+.015*cos(2*phase)),
    lerp(rest[i+2],z,s)+fall[j]*lerp(r,l,smoothstep(x,-.091,.091))+swish*.027*Math.sign(z))
  }
  p.needsUpdate=true
  g.computeVertexNormals()
  g.computeBoundingSphere()
 }
}

// A stance foot moves back at exactly travel speed. The swing phase begins
// and ends with that same velocity, so steps stay planted through handoff.
function solveLeg({hip,knee,foot},s,moving,distance,bob){
 const t=distance/cycle-Math.floor(distance/cycle)
 const u=max(0,t-.5)*2
 const lift=sin(PI*u)**2
 const stride=cycle*(.25-t+u*u*(3-2*u))
 const z=.315*(1-smoothstep(s,0,.98))+moving*stride
 const pitch=moving*lift*.28*sin(PI*u*2)
 const y=ankle+moving*lift*(.105+.03*cos(PI*u))
 hip.position.y=hipY+rise*s+bob
 const dy=hip.position.y-y
 const d=clamp(hypot(dy,z),abs(thigh-shin)+.00001,thigh+shin-.00001)
 const bend=acos(clamp((d*d-thigh*thigh-shin*shin)/(2*thigh*shin),-1,1))
 const forward=atan2(z,dy)+atan2(shin*sin(bend),thigh+shin*cos(bend))
 hip.rotation.x=-forward
 knee.rotation.x=bend
 foot.rotation.x=pitch+forward-bend
 return thigh*sin(forward)
}

export function makeWalk(body,rig,profile){
 const {waist,headBase,arms,hair,group}=rig
 const bone=name=>body.getObjectByName(name)
 const chair=bone('Chair'),lap=bone('LowerBody')
 group.attach(chair)
 const skin=bone('LowerBody_Porcelain')
 const legs=['R','L'].map(side=>leg(body,side,skin.material))
 skin.removeFromParent()
 skin.geometry.dispose()
 for(const mesh of [...lap.children]){
  split(mesh,(x,y)=>y>-.36?0:x<0?1:2,
   [lap,legs[0].foot,legs[1].foot],[[0,0,0],[.094,.63-ankle,-.315],[-.094,.63-ankle,-.315]])
 }
 const panels=lap.children.map(skirtPanel)
 const curled=arms.map(([, , ,fingers],j)=>{
  const knuckles=pivot(fingers,'Curl'+(j?'L':'R'))
  for(const mesh of [...fingers.children]){
   if(mesh.isMesh)split(mesh,x=>x*(j?1:-1)<-.022?0:1,[fingers,knuckles],[[0,0,0],[0,0,0]])
  }
  return knuckles
 })
 return function follow(t,cue){
  const m=cue.motion||still
  const s=clamp(m.stand||0,0,1),moving=clamp(m.walk||0,0,1)*s
  const distance=m.stride||0
  const phase=distance*2*PI/cycle
  const bob=-moving*(.011+.014*cos(2*phase))
  chair.position.z=-.56*smoothstep(s,.02,.88)
  body.position.set(m.x||0,0,m.z||0)
  body.rotation.y=m.yaw||0
  lap.position.y=.63+rise*s+bob
  const kneeR=solveLeg(legs[0],s,moving,distance,bob)
  const kneeL=solveLeg(legs[1],s,moving,distance+cycle*.5,bob)
  for(const panel of panels)panel(s,phase,moving,kneeR,kneeL)
  const point=clamp(m.point||0,0,1)
  const look=clamp(m.look||0,-1.16,1.16)
  const explain=m.talk?1:0
  const sway=sin(phase)*moving
  const step=cos(phase)*moving
  const breath=sin(t*profile.tempo*2.6)
  const reach=smoothstep(s,.015,.87)
  const lean=sin(PI*s)
  waist.position.y+=rise*s+bob
  waist.rotation.x+=lean*.26+moving*.057
  waist.rotation.y=lerp(waist.rotation.y,look*.22-step*.108+point*.085,s)
  waist.rotation.z+=.031*sway
  headBase.rotation.y=lerp(headBase.rotation.y,look*.78+.044*breath+step*.073,s)
  headBase.rotation.x=lerp(headBase.rotation.x,.032+.025*breath+.065*explain*sin(t*4.2)-.032*moving,s)-lean*.19
  for(const bank of hair)bank.rotation.x-=.054*moving+.023*step
  for(let j=0;j<2;j++){
   const [shoulder,elbow,wrist,fingers]=arms[j]
   const dir=j?1:-1,main=profile.hand===j
   const aim=main?point:0
   const gesture=explain*(main?.83:.46)*(1-moving)*(.71+.29*sin(3.13*t+j*2))*(1-aim)
   const swing=dir*step
   const blend=max(reach,aim)
   shoulder.rotation.x=lerp(shoulder.rotation.x,lerp(.356-swing*.354-.33*gesture,-.80+.06*breath,aim),blend)
   shoulder.rotation.z=lerp(shoulder.rotation.z,dir*(.116+.23*gesture+.087*aim+.067*lean),blend)
   elbow.rotation.x=lerp(elbow.rotation.x,lerp(1.13-.13*moving-.93*gesture,.42,aim),blend)
   elbow.rotation.y=lerp(elbow.rotation.y,dir*(.35+.53*gesture-.18*aim),blend)
   wrist.rotation.x=lerp(wrist.rotation.x,-.16+.103*aim+.18*gesture,blend)
   wrist.rotation.z=lerp(wrist.rotation.z,dir*(.34+.76*gesture+.63*aim),blend)
   fingers.rotation.x=lerp(fingers.rotation.x,.19-.33*gesture-.27*aim,blend)
   curled[j].rotation.x=aim*1.17
  }
 }
}
