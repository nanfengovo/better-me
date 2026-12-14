// Paths and poses are presentation only. They never create ledger events.
import * as T from 'three'
const {abs,atan2,sin,cos,hypot,min,max,PI}=Math
const clearance=1.29
const turn=a=>atan2(sin(a),cos(a))
const dist=(a,b)=>hypot(a.x-b.x,a.z-b.z)
const angle=(a,b)=>atan2(b.x-a.x,b.z-a.z)
const clamp=T.MathUtils.clamp
const ease=(value,goal,dt)=>T.MathUtils.lerp(value,goal,1-Math.exp(-8*dt))
const offset=(p,x,z)=>({x:p.x+x,z:p.z+z})
function limit(p){
 const r=max(1,hypot(p.x,p.z)/5.3)
 return {x:p.x/r,z:p.z/r}
}

// When two agents cross, keep a personal space around the slower walker.
// Assign the six places by minimum total travel to avoid unnecessary crossings.
function assign(group,places){
 let best,score=Infinity
 function trySeat(remaining,chosen,cost){
  if(cost>=score)return
  if(!remaining.length){best=chosen;score=cost;return}
  const p=group[chosen.length]
  for(const seat of remaining)trySeat(remaining.filter(s=>s!==seat),[...chosen,seat],cost+dist(p,seat))
 }
 trySeat(places,[],0)
 group.forEach((p,i)=>{p.goal=best[i]})
}

export function director(studio){
 const people=studio.stations.map(({g},id)=>{
  const {x,z}=g.position
  return {id,x,z,home:{x,z},goal:{x,z},yaw:g.rotation.y,base:g.rotation.y,stand:0,walk:0,stride:0,point:0}
 })
 let mode='home',lead,peer,group=[],elapsed=0,exchange,sceneTime=0
 const board={x:0,z:-2.35}
 const together=()=>mode==='meet'||mode==='screen'
 function go(next,actors,id,to,destination,link){
  elapsed=0
  group=actors.map(a=>people[a.slot])
  mode=next;lead=people[id];peer=people[to];exchange=link
  for(const p of group)p.goal=p.home
  if(next==='walk'){
   const wanted=limit(destination)
   // Find the nearest valid landing spot even when the click lies at
   // the outside rail, where radial clamping alone could trap a visitor.
   const free=q=>group.every(p=>p===lead||dist(q,p.home)>clearance+.18)
   let target=wanted
   for(let ring=1;!free(target)&&ring<=25;ring++){
    for(let j=0;j<48;j++){
     const a=j*PI/24
     const q=limit(offset(wanted,.1*ring*sin(a),.1*ring*cos(a)))
     if(free(q)){target=q;break}
    }
   }
   lead.goal=target
  }
  if(next==='visit')lead.goal=offset(peer.home,peer.home.x>0?-1.75:1.75,-.61)
  if(together()){
   const n=group.length
   const places=group.map((_,i)=>{
    const a=(i-(n-1)/2)*min(1.63,4.65/max(1,n-1))
    if(next==='meet')return {x:sin(a)*1.94,z:-cos(a)*1.65}
    const side=i%2===0?-1:1
    const row=Math.floor(i/2)
    return {x:side*(2.58+.52*row),z:-1.49+row*1.66}
   })
   assign(group,places)
  }
 }
 function advance(dt,time){
  sceneTime=time;elapsed+=dt
  const motions=[]
  for(const p of group){
   const atHome=p.goal===p.home
   const d=dist(p,p.goal)
   const up=!atHome||d>.0001||abs(turn(p.yaw-p.base))>.06
   p.stand=clamp(p.stand+(up?1:-1)*dt*1.72,0,1)
   let heading=p.base
   const walking=p.stand>.93&&d>.0001
   let speed=0
   if(walking){
    // Test steering cones together. Sequential tangent projection can
    // push a walker straight back into a neighbour's exclusion circle.
    const desired=angle(p,p.goal)
    const obstacles=[]
    for(const other of group){
     if(other===p)continue
     const gap=dist(p,other)
     if(gap>2.2||gap>=d+clearance)continue
     const tangent=Math.asin(min(1,(clearance+.03)/max(gap,.01)))
     if(d<gap*cos(tangent)&&dist(p.goal,other)>clearance+.01)continue
     obstacles.push({bearing:angle(p,other),tangent})
    }
    let score=Infinity
    function consider(a){
     if(obstacles.some(o=>abs(turn(o.bearing-a))<o.tangent-.0001))return
     const candidate=offset(p,min(d,.58)*sin(a),min(d,.58)*cos(a))
     const edge=max(0,hypot(candidate.x,candidate.z)-5.3)
     const cost=abs(turn(a-desired))+.34*abs(turn(a-p.yaw))+edge*14
     if(cost<score){score=cost;heading=a}
    }
    heading=desired
    consider(desired)
    if(score===Infinity)for(const o of obstacles){
     consider(o.bearing+o.tangent)
     consider(o.bearing-o.tangent)
    }
    const unitX=sin(heading),unitZ=cos(heading)
    speed=max(0,cos(turn(heading-p.yaw)))
    let delta=min(d,dt*1.62*speed)
    // Clip each swept step against the other agents, including those
    // that stepped earlier in this tick. Never correct by teleporting.
    for(const other of group){
     if(other===p)continue
     const dx=other.x-p.x,dz=other.z-p.z
     const along=dx*unitX+dz*unitZ,across=dx*unitZ-dz*unitX
     if(along<=0||abs(across)>=clearance)continue
     delta=min(delta,max(0,along-Math.sqrt(clearance**2-across**2)))
    }
    const dest=limit(offset(p,unitX*delta,unitZ*delta))
    const traveled=dist(p,dest)
    speed=traveled/max(.0001,dt*1.62)
    p.x=dest.x;p.z=dest.z
    p.stride+=traveled/1.31
   }else if(!up){
    p.x=p.home.x;p.z=p.home.z
   }else if(!atHome&&d<=.0001){
    if(mode==='screen')heading=angle(p,board)-Math.sign(angle(p,board))*.33
    if(mode==='meet')heading=angle(p,{x:0,z:0})
    if(mode==='visit')heading=angle(p,peer)-.48*Math.sign(peer.x-p.x)
    if(mode==='walk')heading=0
   }
   if(p.stand>.91||atHome)p.yaw+=clamp(turn(heading-p.yaw),-dt*6.4,dt*6.4)
   if(!p.stand)p.yaw=p.base
   p.walk=ease(p.walk,speed,dt)
   const aiming=(mode==='screen'&&p===lead)||(mode==='visit'&&p===lead)
   p.point=ease(p.point,aiming&&!walking&&p.stand>.96&&d<.12?.85+.1*cos(3*time):0,dt)
   const speaking=exchange&&elapsed<7.8 && p.id===(elapsed<4.7?exchange.from:exchange.to)
   const lookAt=p===lead?peer:lead
   const want=together()&&lookAt&&!walking&&lookAt!==p&&mode!=='screen'?clamp(turn(angle(p,lookAt)-p.yaw),-.8,.8):0
   p.look=ease(p.look||0,want,dt)
   const x=p.x-p.home.x,z=p.z-p.home.z,a=p.base
   motions[p.id]={x:(x*cos(a)-z*sin(a))/1.31,z:(x*sin(a)+z*cos(a))/1.31,yaw:turn(p.yaw-a),
    stand:p.stand,walk:p.walk,stride:p.stride,point:p.point,talk:!!speaking,look:p.look,
    clear:(mode!=='home'||p.stand>0)&&!(mode==='visit'&&p===peer)}
  }
  // Desks are wider than people. Delay their return until all guests
  // have cleared the rotated desktop and its two adjacent pedestals.
  for(const owner of group){
   const out=motions[owner.id]
   if(out.clear)continue
   out.clear=owner.stand>.08||group.some(p=>{
    if(p===owner)return false
    const x=p.x-owner.home.x,z=p.z-owner.home.z,a=owner.base
    return abs(x*cos(a)-z*sin(a))<1.94&&abs(x*sin(a)+z*cos(a)-.97)<1.14
   })
  }
  return motions
 }
 function step(dt,time){
  const steps=max(1,Math.ceil(dt*40))
  let result
  for(let j=1;j<=steps;j++)result=advance(dt/steps,time-dt+j*dt/steps)
  return result
 }
 return {go,step,get mode(){return mode},get group(){return group},get lead(){return lead},get peer(){return peer},
  get link(){return elapsed<8?exchange:null},get age(){return elapsed},get time(){return sceneTime},
  get moving(){return group.some(p=>dist(p,p.goal)>.001||(p.goal===p.home?p.stand>.01:p.stand<.99)||p.walk>.05)}}
}
