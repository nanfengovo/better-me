import {cast} from './cast.js'
import * as T from 'three'

// Project the actual forelocks down onto a fixed plane in head space. This
// small mask moves with the face and remains stable in low-res shadow maps.
function hairShadow(head){
 const n=512,can=document.createElement('canvas')
 can.width=can.height=n
 const ctx=can.getContext('2d')
 ctx.fillStyle='#000';ctx.fillRect(0,0,n,n);ctx.fillStyle='#fff'
 for(const name of ['Fringe','Crown']){
  const g=head.getObjectByName(name).geometry,p=g.attributes.position,index=g.index.array
  const x=[],y=[]
  for(let i=0;i<p.count;i++){
   const off=Math.max(.014,p.getZ(i)-.18)
   x.push(n*(.5+(p.getX(i)+.19*off)/.54))
   y.push(n*(.5+(p.getY(i)-.31*off)/.54))
  }
  ctx.beginPath()
  for(let i=0;i<index.length;i+=3){
   let a=index[i],b=index[i+1],c=index[i+2]
   if(p.getZ(a)<.132||y[a]>n+4)continue
   if((x[b]-x[a])*(y[c]-y[a])<(x[c]-x[a])*(y[b]-y[a]))[b,c]=[c,b]
   ctx.moveTo(x[a],y[a]);ctx.lineTo(x[b],y[b]);ctx.lineTo(x[c],y[c]);ctx.closePath()
  }
  ctx.fill()
 }
 const tex=new T.CanvasTexture(can);tex.flipY=false
 return tex
}

// head.py exports the contiguous rings of each swept lock in order. Keep
// periodic cross-section coordinates (no UV seam) and a per-lock phase.
function strandFlow(g){
 const a=g.index.array,p=g.attributes.position
 const data=new Float32Array(4*p.count)
 let start=0,max=-1
 for(let i=0;i<=a.length;i+=3){
  if(i>0&&(i===a.length||Math.min(a[i],a[i+1],a[i+2])>max)){
   const first=Math.min(...a.subarray(start,start+6))
   const stride=Math.max(...a.subarray(start,start+6))-first-1
   const phase=first*.037
   for(let j=first;j<=max;j++){
    const angle=2*Math.PI*(j-first)/stride
    data[4*j]=Math.sin(angle);data[4*j+1]=Math.cos(angle)
    data[4*j+2]=phase;data[4*j+3]=(j-first)/(max-first)
   }
   start=i
  }
  if(i<a.length)max=Math.max(max,a[i],a[i+1],a[i+2])
 }
 g.setAttribute('flow',new T.BufferAttribute(data,4))
}

const vertex=/* glsl */`
varying vec3 P,N,V,C;
uniform vec3 tint;
#ifdef SILK
 attribute vec4 flow;
 varying vec4 F;
#endif
void main(){
 P=position;
 #ifdef SILK
 F=flow;
 #endif
 #ifdef IRIS
 float dx=P.x-sign(P.x)*.104;
 P.x+=dx*.115;
 P.z-=abs(P.x)/.104*sign(P.x)*dx*.035;
 #endif
 N=normalMatrix*normal;
 vec4 view=modelViewMatrix*vec4(P,1.);
 V=-view.xyz;
 C=tint;
 #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
 C*=color.rgb;
 #endif
 gl_Position=projectionMatrix*view;
}`

const shader=/* glsl */`
varying vec3 P,N,V,C;
uniform float night,clockTime,emote,irisHeight;
uniform vec3 outlineInk,irisLake,irisArc;
#ifdef SILK
 varying vec4 F;
#endif
#ifdef FACE
 uniform sampler2D fringe;
#endif
float sq(float t){return t*t;}
float oval(vec2 p,vec2 center,vec2 width){
 vec2 q=(p-center)/width;
 return exp(-dot(q,q));
}
float band(float x,float threshold,float penumbra){
 float d=max(.65*fwidth(x),penumbra);
 return smoothstep(threshold-d,threshold+d,x);
}
void main(){
 vec3 n=normalize(N),v=normalize(V);
 if(dot(n,v)<0.)n=-n;
 vec3 key=normalize(vec3(-.56,.69,.54));
 float light=dot(n,key);
 float nv=clamp(dot(n,v),0.,1.);
 float edge=1.-band(nv,.24,.085);
 float leftRim=max(0.,-n.x*.8+n.y*.56);
 float rightRim=max(0.,n.x*.93+n.y*.36);
 vec3 glint=vec3(1.,.65,.53)*sq(leftRim)+vec3(.38,.59,1.)*sq(rightRim);
 vec3 ink=vec3(.012,.009,.044);
 vec3 rgb=C;
 #ifdef LIPS
 rgb=C*vec3(1.15,1.14,.96)+vec3(.064,.032,.023);
 #endif
 #ifdef FACE
 // Use a smooth face proxy for the key. The nose bridge gets painted
 // detail, but its small triangles never cast a gray shadow on the cheeks.
 vec2 q=vec2(abs(P.x),P.y);
 vec3 smoothFace=normalize(vec3(P.x*3.9,(P.y+.035)*3.3,max(.08,P.z*5.2)));
 float side=smoothFace.x*.45-smoothFace.y*.6;
 float warm=band(side,.32,.045);
 float deep=band(side,.55,.05);
 float fringeMask=texture2D(fringe,P.xy/.54+.5).r;
 float contact=texture2D(fringe,(P.xy+vec2(-.007,.01))/.54+.5,2.3).r;
 rgb=mix(vec3(1.,.785,.718),C,.36);
 rgb=mix(rgb,vec3(1.,.54,.51),warm*.43+contact*.22);
 rgb=mix(rgb,vec3(.93,.395,.39),deep*.32+fringeMask*.42);
 float flush=oval(q,vec2(.136,-.117),vec2(.057,.031));
 rgb=mix(rgb,vec3(1.,.215,.278),flush*(.34+.1*emote));
 rgb+=vec3(.10,.12,.10)*oval(q,vec2(.138,-.112),vec2(.011,.0035));
 rgb=mix(rgb,vec3(.99,.31,.26),.15*oval(q,vec2(0.,-.116),vec2(.022,.015)));
 rgb=mix(rgb,vec3(.94,.30,.33),.2*oval(q,vec2(.005,-.176),vec2(.032,.013)));
 rgb+=edge*glint*.14;
 rgb+=vec3(.016,.022,.019)*oval(q,vec2(.04,-.123),vec2(.083,.078));
 rgb=mix(rgb,vec3(.44,.166,.19),.55*smoothstep(.03,.09,q.x)*(1.-band(nv,.104,.033)));
 #endif
 #ifdef IRIS
 // The iris is a separate convex shell following the eye controller.
 vec2 q=(P.xy-vec2(sign(P.x)*.104,-.051))/vec2(.03791,irisHeight);
 float r=length(q),h=-q.y;
 float phi=atan(q.y,q.x);
 vec3 top=vec3(.012,.006,.035)+.09*irisLake,lake=irisLake;
 rgb=mix(top,lake,smoothstep(-.66,.58,h));
 float rays=.5+.5*cos(phi*23.+1.3*sin(7.*phi));
 float arc=oval(vec2(q.x,h),vec2(.0,.64),vec2(.67,.37));
 rgb=mix(rgb,irisArc*1.17,arc*(.78+.22*rays));
 rgb+=vec3(.22,.14,.35)*oval(q,vec2(.5,.18),vec2(.28,.16));
 float pupil=length((q-vec2(0.,.15))/vec2(.406,.638));
 rgb=mix(rgb,mix(vec3(.006,.003,.039),lake*.38,smoothstep(-.15,.54,h)),1.-band(pupil,.96,.068));
 rgb=mix(rgb,vec3(.016,.009,.071),band(r,.864,.061));
 rgb+=irisArc*.84*oval(q,vec2(.02,-.677),vec2(.24,.09));
 // Keep the two sculpted window reflections and small lower catchlights.
 rgb=mix(rgb,C*1.08,smoothstep(.41,.63,min(C.g,C.b)));
 float twinkle=.75+.08*sin(clockTime*2.4);
 rgb=max(rgb,vec3(1.48,1.6,1.7)*twinkle*(1.-band(length((q-vec2(-.41,.51))/vec2(.23,.245)),1.,.025)));
 rgb=max(rgb,vec3(1.08,1.12,1.22)*(1.-band(length(q-vec2(.40,-.31)),.121,.012)));
 #endif
 #ifdef PAINT
 if(C.g>.32&&C.b>.39){
   float lid=smoothstep(-.063,-.015,P.y);
   rgb=mix(vec3(1.04,1.015,1.1),vec3(.74,.705,.93),lid*.66);
 }else{
   rgb=rgb*vec3(.87,.71,.90)+vec3(.018,.006,.017);
 }
 #endif
 #ifdef SILK
 // A broad two-step mass and a narrow stroked highlight both follow the
 // locks. The glint breaks up at each parting instead of following a sphere.
 float u=F.x,k=F.z;
 float body=abs(F.y);
 float tip=1.-smoothstep(-.83,-.29,P.y);
 float frontCurl=step(.06,P.z)*(1.-smoothstep(-.425,-.24,P.y));
 tip=max(tip,.82*frontCurl);
 float shade=band(light+.16*body,.16,.036);
 float lit=band(light,.59,.053);
 #ifdef CUSTOM_HAIR
 // Hair swatches are painted per lock, including secondary streaks,
 // multicolour tips, fringe tips and the darker nape.
 vec3 shadow=C*vec3(.66,.6,.77)+outlineInk*.10;
 vec3 base=mix(shadow,C*1.03,shade);
 base*=.92+.095*sin(k+1.7)+.13*(body-.6);
 rgb=mix(base,C*1.11,lit*.33);
 vec3 pearl=mix(C,vec3(1.,.89,1.),.39);
 #else
 vec3 base=mix(vec3(.023,.031,.112),vec3(.043,.071,.229),shade);
 base+=vec3(.018,.023,.056)*lit;
 base*=.91+.12*sin(k+1.7)+.24*(body-.6);
 rgb=mix(base,vec3(.14,.443,.812)*(.6+.4*shade),tip);
 rgb=mix(rgb,C,.17);
 vec3 pearl=vec3(.15,.33,.79);
 #endif
 float flow=u+.024*sin(P.y*24.+k);
 float line=1.-band(abs(flow+.5),.027,.009);
 float silk=1.-band(abs(flow-.42),.053,.014);
 float reflected=smoothstep(-.2,.85,light);
 rgb+=(.021*line+.043*silk)*vec3(.46,.84,1.53)*reflected;
 float ray=P.y-.105+.042*sq(P.x/.3)+.013*sq(u)+.006*sin(k+u*5.)+.003*cos(14.*u)+.012*v.y;
 float width=.013+.007*sin(u*7.+k)+.006*reflected;
 float shine=(1.-band(abs(ray),width,.0015))*smoothstep(.18,.78,body);
 rgb=mix(rgb,pearl,shine*(.44+.39*reflected));
 rgb+=vec3(.054,.141,.23)*shine*silk;
 float under=1.-band(abs(ray+.144),.007,.002);
 rgb+=vec3(.008,.016,.04)*under*max(0.,light);
 rgb+=pearl*.24*tip*(silk+.38*line);
 rgb=mix(rgb,outlineInk,.39*(1.-band(body,.29,.068)));
 float sweep=band(nv,.122,.04)*(1.-band(nv,.39,.054));
 rgb+=glint*(sweep*(.43+.17*tip)+.05*sq(1.-nv));
 // Secondary reflected band at the top of each lock.
 float bounce=1.-band(abs(P.y-.263+.42*sq(P.x)),.005,.002);
 rgb+=vec3(.054,.093,.17)*bounce*body*reflected;
 rgb=mix(rgb,outlineInk,.66*(1.-band(nv,.108,.039)));
 #endif
 #ifdef SKIN
 rgb=mix(vec3(1.,.752,.675),C,.34);
 rgb=mix(rgb,vec3(.97,.484,.443),.64*(1.-band(light,.19,.044)));
 rgb=mix(rgb,vec3(.722,.27,.29),.29*(1.-band(light,-.19,.041)));
 rgb+=edge*glint*.15;
 #ifdef NECK
 float underChin=band(P.y-.34*P.x,.537,.003);
 rgb=mix(rgb,vec3(.67,.273,.30),.23+.46*underChin);
 #endif
 #endif
 #ifdef FABRIC
 float deep=1.-band(light,-.06,.055);
 float dim=1.-band(light,.36,.068);
 rgb=C*mix(vec3(1.04,.89,1.),vec3(.54,.48,.68),dim);
 rgb*=1.-deep*.3;
 rgb+=.011*vec3(1.08,.66,1.32);
 rgb+=glint*(1.-band(nv,.32,.073))*.23;
 rgb*=.87+.16*max(0.,light);
 // Preserve the cable-knit weave close up, filtering it away on wide shots.
 float weave=(P.x+P.z*.51)*1510.;
 rgb*=1.+.034*sin(weave)*(1.-smoothstep(1.,3.1,fwidth(weave)));
 rgb=mix(rgb,ink,.45*(1.-band(nv,.115,.032)));
 #endif
 #ifdef ENAMEL
 float sheen=band(dot(n,normalize(key+v)),.90,.028);
 rgb=C*(.66+.34*band(light,.1,.047))+sheen*vec3(.148,.156,.219)+edge*glint*.3;
 #endif
 rgb*=mix(vec3(1.),vec3(.994,.986,1.05),night);
 // The portrait pass works in linear light, then rolls off highlights.
 // Account for its shoulder here. Direct rendering keeps authored swatches.
 #ifndef TONE_MAPPING
 rgb=min(rgb*(1.+rgb*(.34+.078*rgb)),vec3(1.47));
 #endif
 gl_FragColor=vec4(max(rgb,vec3(0.)),1.);
 #include <colorspace_fragment>
}`


// Back faces of a thin second skin trace the silhouette, including the
// overlap between adjacent locks. Offset in the model's own metre units.
function contour(skin,profile){
 return new T.ShaderMaterial({
   side:T.BackSide, name:'Ink contour',toneMapped:false,
   uniforms:{width:{value:skin?.00152:.00164},ink:{value:new T.Color(skin?0xb26c71:profile.ink)}},
   vertexShader:`
   uniform float width;
   void main(){
     vec3 p=position+normal*width;
     gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
   }`,
   fragmentShader:`
   uniform vec3 ink;
   void main(){
     gl_FragColor=vec4(ink,1.);
     #include <colorspace_fragment>
   }`
 })
}

const partStyles={
 Porcelain:'FACE',MouthOpen:'LIPS',MouthClosed:'LIPS',Crown:'SILK',Fringe:'SILK',HairL:'SILK',HairR:'SILK',Crest:'SILK',
 PupilL:'IRIS',PupilR:'IRIS',Eyeliner:'PAINT',Bow:'ENAMEL',Headset:'ENAMEL'
}

export function applyToon(head,body,id){
 const profile=cast[id]
 const common={irisHeight:{value:.038},outlineInk:{value:new T.Color(profile.ink)},fringe:{value:hairShadow(head)},night:{value:0},clockTime:{value:0},emote:{value:0}}
 const materials=new Map()
 const replaced=new Set()
 function dress(o,style){
   const original=o.material
   const neck=o.name==='Waist_Rosepetal'
   const iris=o.name==='PupilR'&&profile.other?profile.other:profile.eye
   const key=style+' '+original.uuid+neck+iris[0]
   if(style==='SILK')strandFlow(o.geometry)
   if(!materials.has(key)){
     const material=new T.ShaderMaterial({
       name:profile.key+' '+style+' '+original.name,
       side:T.DoubleSide,vertexColors:!!o.geometry.attributes.color,
       uniforms:{...common,irisLake:{value:new T.Color(iris[0])},irisArc:{value:new T.Color(iris[1])},tint:{value:original.color.clone()}},
       defines:neck?{SKIN:1,NECK:1}:style==='SILK'?{SILK:1,CUSTOM_HAIR:1}:{[style]:1},vertexShader:vertex,fragmentShader:shader
     })
     if(style==='FACE')material.addEventListener('dispose',()=>common.fringe.value.dispose())
     materials.set(key,material)
   }
   o.material=materials.get(key)
   if(original&&original!==o.material)replaced.add(original)
   o.receiveShadow=false
 }
 head.traverse(o=>{if(o.isMesh)dress(o,partStyles[o.name]||'DETAIL')})
 body.traverse(o=>{
   if(!o.isMesh||o.name.startsWith('Chair_')||o.material.isShaderMaterial)return
   const mat=o.material.name
   const style=/Porcelain|Rose petal/.test(mat)?'SKIN':/twill|gabardine|sateen|poplin|facing/.test(mat)?'FABRIC':'ENAMEL'
   dress(o,style)
 })
 for(const mat of replaced)mat.dispose()
 const contours=[],blueInk=contour(false,profile),roseInk=contour(true,profile)
 // Cull the secondary skin on wide shots. Reuse the projected size
 // observed on the last draw, without adding another camera dependency.
 const face=head.getObjectByName('Porcelain')
 let size=0
 face.material.onBeforeRender=(_renderer,_scene,camera)=>{
   const depth=camera.isPerspectiveCamera?Math.max(.01,-face.modelViewMatrix.elements[14]):1
   size=camera.projectionMatrix.elements[5]*face.matrixWorld.getMaxScaleOnAxis()/depth
 }
 for(const key of ['Porcelain','Fringe','Crown','HairL','HairR']){
   const source=head.getObjectByName(key)
   const line=new T.Mesh(source.geometry,key==='Porcelain'?roseInk:blueInk)
   line.name=key+' contour'
   line.raycast=()=>{}
   contours.push(line)
   source.add(line)
 }
 return function updateToon(time,night,emote){
   for(const line of contours)line.visible=size>.62
   common.night.value=Number(night)||0
   common.clockTime.value=time
   common.emote.value=emote||0
 }
}

