import * as T from 'three'
export function addDust(scene){
 const geo=new T.BufferGeometry()
 const a=[]
 for(let i=0;i<440;i++){
  const theta=i*2.39996,r=1+Math.random()*9
  a.push(Math.sin(theta)*r,Math.random()*6,Math.cos(theta)*r)
 }
 geo.setAttribute('position',new T.Float32BufferAttribute(a,3))
 const mat=new T.ShaderMaterial({transparent:true,depthWrite:false,blending:T.AdditiveBlending,
  uniforms:{clock:{value:0},glow:{value:0}},
  vertexShader:`
  uniform float clock;
  varying float amt;
  void main(){
    float p=clock*.42+position.x;
    vec3 pos=position+vec3(.17*cos(p),.18*sin(p*.84),.09*cos(p*.61));
    vec4 mv=modelViewMatrix*vec4(pos,1.);
    gl_Position=projectionMatrix*mv;
    amt=pow(.5+.5*sin(p*2.25+pos.z*2.),2.);
    gl_PointSize=clamp((3.+7.*amt)*9./-mv.z,1.,13.);
  }`,
  fragmentShader:`
   varying float amt;
   uniform float glow;
   void main(){
    float dist=length(gl_PointCoord-.5);
    float a=exp(-35.*dist*dist)*.42+exp(-320.*dist*dist);
    gl_FragColor=vec4(1.,.7,.27,glow*a*amt);
   }`})
 const dust=new T.Points(geo,mat)
 scene.add(dust)
 return (time,night)=>{mat.uniforms.clock.value=time;mat.uniforms.glow.value=night?.74:.23}
}

// The depth buffer sets the circle of confusion. Distant point lights use
// brighter bokeh weights, with a sharp band spanning the face AND keyboard.
export function makeLens(renderer){
 const size=new T.Vector2()
 const target=new T.WebGLRenderTarget(1,1,{
  type:renderer.extensions.has('EXT_color_buffer_float')?T.HalfFloatType:T.UnsignedByteType,
  samples:Math.min(renderer.capabilities.maxSamples,2),depthTexture:new T.DepthTexture(1,1)
 })
 const pass=new T.Scene(),cam=new T.OrthographicCamera(-1,1,1,-1,0,1)
 const u={image:{value:target.texture},depth:{value:target.depthTexture},px:{value:new T.Vector2()},near:{value:0},far:{value:0},focal:{value:0},iris:{value:0}}
 const mat=new T.ShaderMaterial({
  uniforms:u,depthTest:false,depthWrite:false,toneMapped:false,
  vertexShader:`varying vec2 st; void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`,
  fragmentShader:`
  varying vec2 st;
  uniform sampler2D image,depth;
  uniform vec2 px;
  uniform float near,far,focal,iris;
  float distAt(vec2 q){return (near*far)/(far-texture2D(depth,q).x*(far-near));}
  void main(){
   float z=distAt(st);
   float b=smoothstep(.24,1.55,abs(z-focal)/focal);
   float radius=b*iris;
   vec3 col=texture2D(image,st).rgb, gleam=vec3(0.);
   float sum=1.;
   vec2 v=vec2(1.,0.);
   for(int k=0;k<14;k++){
     float reach=sqrt((float(k)+.6)/14.);
     v=mat2(-.7374,.6755,-.6755,-.7374)*v;
     vec2 q=st+px*v*reach*(radius+.42);
     vec3 tap=texture2D(image,q).rgb;
     float highlight=max(max(tap.r,tap.g),tap.b);
     float weight=(1.+1.05*smoothstep(.7,2.,highlight))*(1.-.84*step(distAt(q),focal*1.3)*b);
     col+=tap*weight;sum+=weight;
     if(k<7){
       vec3 cc=texture2D(image,st+px*v*reach*23.).rgb;
       gleam+=max(cc-.83,vec3(0.));
     }
   }
   col=col/sum+.019*gleam;
   col*=1.-.23*smoothstep(.29,.72,length(st-.5));
   col=col*(1.+col*.138)/(1.+col*.51);
   gl_FragColor=vec4(max(col,vec3(0.)),1.);
   #include <colorspace_fragment>
  }`
 })
 pass.add(new T.Mesh(new T.PlaneGeometry(2,2),mat))
 return (scene,camera,distance)=>{
  renderer.getDrawingBufferSize(size)
  if(target.width!==size.x||target.height!==size.y)target.setSize(size.x,size.y)
  u.px.value.set(1/size.x,1/size.y)
  u.near.value=camera.near;u.far.value=camera.far
  u.iris.value=Math.min(12,size.y*.0074)*T.MathUtils.smoothstep(10-distance,0,5)
  u.focal.value=distance
  renderer.setRenderTarget(target);renderer.render(scene,camera)
  renderer.setRenderTarget(null);renderer.render(pass,cam)
 }
}
