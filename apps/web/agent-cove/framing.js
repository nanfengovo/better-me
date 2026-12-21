import {Vector3,MathUtils} from 'three'
const V=(...xyz)=>new Vector3(...xyz)
const up=V(0,1,0)

// Keep the projection in sync with the CSS layout. offsetLeft / offsetTop
// deliberately ignore the drawer's transient entrance transform.
export function stageBounds(w,h,side,wide,planet){
 const right=side.hidden||!wide?w:side.offsetLeft-10
 const bottom=side.hidden||wide?h:side.offsetTop-6
 const top=bottom===h?0:64
 return {right,bottom,top,dx:(w-right)/2,dy:planet?30:(h-bottom-top)/2}
}

// Solve each perspective inequality for the minimum dolly distance. The
// panel may be animated or temporarily invisible, so use its full extents.
export function fitDesk(st,target,dir,camera,w,h,stage,detail=false){
 const xAxis=V().crossVectors(up,dir).normalize(),yAxis=V().crossVectors(dir,xAxis)
 const focal=.5*h/Math.tan(MathUtils.degToRad(camera.fov*.5))
 const halfX=stage.right*.5-Math.min(42,stage.right*.068)
 const centreY=h*.5-stage.dy
 const topY=stage.top||Math.min(84,h*.16)
 const bottomY=stage.bottom===h?h-Math.min(108,h*.2):stage.bottom
 let d=detail?0:3.99
 function fit(x,y,z){
   const delta=st.g.localToWorld(V(x,y,z)).sub(target)
   const u=delta.dot(xAxis),v=delta.dot(yAxis)
   d=Math.max(d,delta.dot(dir)+focal*Math.max(Math.abs(u)/halfX,Math.abs(v)/Math.max(50,v>0?centreY-topY:bottomY-centreY)))
 }
 for(const sign of [-1,1]){
  if(detail){fit(sign*.38,1.7,.02);fit(sign*.47,.84,.68);continue}
  fit(sign*.36,st.operator.height,.04)
  fit(sign*.435,1.27,.24)
  fit(sign*.53,.79,.73)
  const {screen}=st.operator
  for(const s of [-1,1])fit(screen.position.x+sign*.36*Math.cos(screen.rotation.y),1.527+.204*s,.36-sign*.36*Math.sin(screen.rotation.y))
 }
 return d
}

// For the layered hair, facial features, solid props and clothing we
// use deterministic, screen-space coverage so a disappearing character
// never writes an invisible depth silhouette across the subject.
export function coverage(root){
 const fade={value:1},seen=new Set()
 root.traverse(node=>{
   const mat=node.material
   if(!mat||seen.has(mat))return
   seen.add(mat)
   const oldHook=mat.onBeforeCompile,oldKey=mat.customProgramCacheKey()
   mat.customProgramCacheKey=()=>oldKey+'-coverage'
   mat.onBeforeCompile=function(shader,renderer){
     oldHook.call(this,shader,renderer)
     shader.uniforms.shotCoverage=fade
     shader.fragmentShader='uniform float shotCoverage;\n'+shader.fragmentShader.replace(/void\s+main\s*\(\s*\)\s*\{/,m=>m+`
       if(shotCoverage<1. && fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))>=shotCoverage)discard;
     `)
   }
 })
 return fade
}
export function concealForeground(camera,stations,orrery){
 const earthOpacity=coverage(orrery),earthCentre=V(0,1.72,0)
 const smooth=MathUtils.smoothstep
 for(const st of stations){
  st.opacity=coverage(st.operator.group)
  st.deskOpacity=coverage(st.deskGroup)
  st.centre=st.deskGroup.localToWorld(V(0,.86,.95))
 }
 const line=V(),point=V(),fwd=V()
 let last=0
 return (time,id,clear,pair)=>{
   const dt=Math.max(0,time-last)
   last=time
   const eye=camera.position
   camera.getWorldDirection(fwd)
   const subject=stations[id]
   if(subject)line.subVectors(subject.p,eye)
   function amount(pos,radius,height,keepBack){
     const dx=pos.x-eye.x,dz=pos.z-eye.z
     const t=MathUtils.clamp((dx*line.x+dz*line.z)/Math.max(.001,line.x**2+line.z**2),0,1)
     point.copy(eye).addScaledVector(line,t)
     const gap=Math.hypot(point.x-pos.x,point.z-pos.z,Math.max(0,point.y-height))
     const near=Math.hypot(dx,dz,Math.max(0,eye.y-height))
     const along=dx*fwd.x+dz*fwd.z+(pos.y-eye.y)*fwd.y
     const front=smooth(line.dot(fwd)-along,-.4,1)
     const blocked=1-smooth(gap,radius,radius+.91)
     const proximity=1-smooth(near,keepBack,keepBack+1.2)
     return 1-Math.max(proximity,front*blocked)
   }
   function set(root,alpha,goal){
     // Fade in more slowly when the occluder clears the camera path.
     const next=MathUtils.lerp(alpha.value,goal,1-Math.exp(-dt*(goal<alpha.value?22:8)))
     alpha.value=Math.abs(next-goal)<.007?goal:next
     root.visible=alpha.value>.014
     root.userData.passThrough=alpha.value<.45
   }
   set(orrery,earthOpacity,clear?0:subject?amount(earthCentre,1.65,3.14,1.58):1)
   for(const st of stations){
     const check=subject&&subject!==st
     const actor=check?Math.min(amount(st.p,1.62,3.38,2.78),smooth(line.length(),6.35,9.5)):1
     const desk=check?amount(st.centre,1.48,1.32,1.39):1
     if(st===subject){st.opacity.value=1;if(!st.clear)st.deskOpacity.value=1}
     set(st.operator.group,st.opacity,pair&&!pair.includes(st.g.userData.id)?0:actor)
     set(st.deskGroup,st.deskOpacity,st.clear?0:desk)
   }
 }
}

// During a dolly the eventual framing may fit while the interpolated view
// still cuts a corner. Reveal the screen only after it clears every edge.
export function projectionGate(screen,camera){
 const corner=V(),eye=V()
 const xMax=screen.geometry.parameters.width/2,yMax=screen.geometry.parameters.height/2
 return (w,h,stage)=>{
  if(!screen.visible)return
  const localEye=screen.worldToLocal(eye.copy(camera.position))
  let margin=Infinity
  for(const dx of [-xMax,xMax])for(const dy of [-yMax,yMax]){
   screen.localToWorld(corner.set(dx,dy,0)).project(camera)
   const x=w*(1+corner.x)*.5,y=h*(1-corner.y)*.5
   if(Math.abs(corner.z)>1)margin=-1
   margin=Math.min(margin,x,stage.right-x,y-Math.max(55,stage.top),stage.bottom-y)
  }
  // Oblique or reverse views should never show mirrored type.
  const facing=localEye.z/localEye.length()
  screen.material.opacity*=MathUtils.smoothstep(margin,6,Math.min(stage.right*.065,36))*MathUtils.smoothstep(facing,.55,.85)
  screen.visible=screen.material.opacity>.01
 }
}
