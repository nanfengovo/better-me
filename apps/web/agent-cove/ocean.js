import * as THREE from 'three'

// All coordinates are in the same world as the studio. x, z, shoreline radii,
// elevation and island type. Keeping the shoreline in one place also lets the
// water shader draw the shallow shelf and surf around the outlying islands.
const coast = [
  [0, 0, 6.73, 6.73, 0, 'studio'],
  [-20.8, -28, 9.7, 6.9, 5.46, 'ridge'],
  [8.3, -14.3, 3.93, 3.18, .92, 'beacon'],
  [28, -39, 10, 7.7, 1.6, 'town'],
  [-11.5, -53, 15.9, 9, 8.5, 'ridge'],
  [32, 2, 9.5, 5.8, 5.1, 'ridge'],
  [-28, 4, 6.5, 4.6, 3.3, 'ridge'],
  [-41, 17, 9, 8.6, 8.1, 'ridge'],
  [16, 34, 12.2, 6.1, 5.8, 'ridge'],
  [-6, 27, 5.1, 3.9, 1.25, 'port'],
  [48, 30, 13, 7.8, 10.2, 'ridge'],
  [-30, -54, 10, 6, 12, 'ridge']
]
const TAU = Math.PI * 2
const seaLevel = -1.65
const { sin, cos } = Math

const skyVert = `
varying vec3 dir;
void main() {
  dir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
  gl_Position = p.xyww;
}`
const skyFrag = `
varying vec3 dir;
uniform float night,time;
uniform sampler2D field;
float hash(vec2 p){
  vec3 q=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
float stars(vec2 p, float seed){
  vec2 id=floor(p);
  float k=hash(id+seed);
  vec2 pt=(fract(p)-.15-.7*vec2(fract(k*95.73),fract(k*564.1)));
  vec2 uv=abs(pt)/max(fwidth(p),vec2(.001));
  float r=length(uv);
  float g=exp(-r*r*1.37)+.1*exp(-r*.83);
  g+=smoothstep(.988,1.,k)*.33*max(exp(-dot(uv,vec2(.55,3.))),exp(-dot(uv,vec2(3.,.55))));
  return .83*g*smoothstep(.85,.98,k)*(.79+.21*sin(k*1155.+time*1.47));
}
void main(){
  vec3 n=normalize(dir);
  float h=clamp(n.y,0.,1.);
  vec3 s=normalize(vec3(.087,.175,-1.));
  float radius=distance(s,n);
  float halo=exp(-3.3*radius);
  vec2 p=vec2(atan(n.x,-n.z),asin(h));
  vec3 day=mix(vec3(.945,.959,.993),vec3(.196,.546,.922),sqrt(h));
  vec3 dusk=mix(vec3(.768,.545,.648),vec3(.25,.278,.554),smoothstep(-.04,.209,h));
  dusk=mix(dusk,vec3(.042,.056,.211),smoothstep(.09,.52,h));
  dusk+=vec3(.21,.099,.053)*halo;
  vec2 wind=vec2(.0015*time,0.);
  vec2 skyCoord=vec2(.49*n.x+.17*n.z,2.15*p.y+.083*n.z);
  float veil=texture2D(field,skyCoord-wind).b+.36*texture2D(field,skyCoord*2.3-wind).g;
  float strata=smoothstep(.85,1.05,veil)*(1.-smoothstep(.12,.36,h));
  dusk=mix(dusk,vec3(.862,.542,.597),strata*.38);
  vec3 sky=mix(day,dusk,night);
  vec2 st=n.xz/(n.y+1.12)+vec2(3.1,1.4);
  float sparkle=stars(st*64.,4.)+.28*stars(st*134.,37.);
  sky+=sparkle*night*smoothstep(.035,.22,h)*vec3(.82,.92,1.);
  vec2 lunar=vec2(n.x-s.x,n.y-s.y)/.039;
  float detail=texture2D(field,lunar*.15).g;
  float sun=1.-smoothstep(.038,.0397,radius);
  sky+=vec3(.96,.806,.573)*(.38*exp(-10.*radius)+.24*exp(-26.*radius));
  sky+=vec3(.12,.122,.148)*exp(-75.*abs(radius-.044));
  sky=mix(sky,vec3(1.,.956,.808)+detail*vec3(.05,.072,.165),sun);
  gl_FragColor=vec4(pow(sky,vec3(2.2)),1.);
  #include <colorspace_fragment>
}`
const seaVert = `
varying vec3 world;
void main(){
  world=(modelMatrix*vec4(position,1.)).xyz;
  gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
}`
const seaFrag = `
varying vec3 world;
uniform float night, time;
uniform vec4 coast[${coast.length}];
uniform vec4 boats[6];
uniform sampler2D field;
void main(){
  vec2 p=world.xz;
  vec3 v=normalize(cameraPosition-world);
  float d=length(cameraPosition-world);
  vec2 flow=texture2D(field,p*.028+vec2(.006,-.01)*time).rg-.5;
  float closest=120.;
  float isRemote=0.;
  for(int i=0;i<${coast.length};i++){
    vec4 island=coast[i];
    vec2 q=(p-island.xy)/island.zw;
    float delta=(length(q)-1.)*min(island.z,island.w);
    if(delta<closest){closest=delta;isRemote=i==0?0.:1.;}
  }
  vec2 uv=mat2(.998,.058,-.058,.998)*p;
  vec3 n1=texture2D(field,uv*vec2(.104,.472)+flow*.153+vec2(.012,.035)*time).rgb;
  vec3 n2=texture2D(field,uv*vec2(.213,.934)+vec2(-.021,.026)*time+n1.rb*.073).rgb;
  vec3 n3=texture2D(field,uv*vec2(.47,1.66)+vec2(.024,-.039)*time+n2.rr*.07).rgb;
  float ripple=.48*n1.r+.34*n2.b+.18*n3.g;
  float edge=closest+.54*flow.x+.26*flow.y+.117*(n1.b-.5)+isRemote*(n2.b-.5)*.36;
  float shoal=smoothstep(-.57,3.9,edge+flow.x*1.06);
  float deep=smoothstep(.4,15.,edge+.97*flow.y);
  vec3 clear=mix(vec3(.364,.912,.867),vec3(.04,.409,.509),night);
  vec3 bay=mix(vec3(.067,.683,.831),vec3(.086,.167,.387),night);
  vec3 farSea=mix(vec3(.109,.444,.777),vec3(.087,.077,.243),night);
  vec3 col=mix(clear,mix(bay,farSea,deep),shoal);
  float wave=.46+.24*sin(time*.9+flow.y*4.);
  float foam=(1.-smoothstep(.0,.22,edge))*.58;
  foam+=(1.-smoothstep(.025,.19,abs(edge-wave)))*smoothstep(.18,.69,n1.g)*.81;
  foam+=(1.-smoothstep(.02,.11,abs(edge-.72-wave-.23*flow.y)))*smoothstep(.39,.68,n2.g)*.47;
  float glint=smoothstep(.704,.836,ripple);
  float glitter=smoothstep(.75,.88,(n3.b+n1.g+n2.b)/3.);
  col+=vec3(.082,.073,.168)*(flow.y*.87+(ripple-.48)*.84);
  col*=.73+.27*smoothstep(-.28,.94,closest);
  vec3 white=mix(vec3(.982,1.,1.),vec3(.383,.939,.966),night);
  float fresnel=pow(1.-max(v.y,0.),4.);
  col=mix(col,white,clamp(foam+.18*glint+.245*glitter,0.,1.));
  col+=night*vec3(.0,.205,.222)*exp(-abs(edge-.34)*2.5)*(.52+n2.b);
  vec2 sight=normalize(-v.xz+vec2(.0001));
  vec2 across=vec2(sight.y,-sight.x);
  float along=max(0.,dot(sight,vec2(.0867,-.9962)));
  float width=abs(sight.x-.0867+.18*(n1.b-.51)+.092*(n2.r-.51));
  float moon=along*along*exp(-width*14.)*(1.-smoothstep(.31,.996,v.y)*.91);
  col+=vec3(.761,.769,.992)*moon*(.19+glint*1.27+.77*smoothstep(.486,.659,ripple));
  col+=night*(.68*glitter+.35*glint)*vec3(.47,.665,.94);
  col+=vec3(.243,.125,.134)*night*fresnel;
  vec2 beacon=coast[2].xy-p;
  float lamp=max(dot(beacon,sight),0.);
  float streak=abs(dot(beacon,across)+(n1.b-.49)*1.31+(n2.g-.5)*.86);
  float pulse=.48+.47*pow(.5+.5*sin(time*1.32),4.);
  col+=night*vec3(1.,.556,.123)*pulse*exp(-.104*lamp-streak*.99)*smoothstep(2.,4.,lamp)*(.43+2.94*smoothstep(.494,.74,ripple));
  vec2 town=coast[3].xy-p;
  float row=abs(dot(town,across)+1.6*(n1.b-.5));
  float lamps=smoothstep(.38,.91,sin(2.73*row+1.56*n3.r));
  col+=night*vec3(1.,.538,.149)*exp(-abs(dot(town,sight)-6.4)*.178)*lamps*(1.-smoothstep(4.8,8.3,row))*smoothstep(.41,.76,ripple);
  float edgeDist=length(p)-6.71;
  float rim=sin(atan(p.x,p.y)*15.+flow.y*1.75+2.*(n1.r-.48));
  col+=vec3(.82,.357,.1)*night*smoothstep(.52,.932,rim)*exp(-abs(edgeDist)*.831)*smoothstep(.29,.82,ripple)*.66;
  for(int i=0;i<6;i++){
    vec4 boat=boats[i];
    vec2 offset=p-boat.xy;
    if(dot(offset,offset)<6.) {
      vec2 q=mat2(boat.z,boat.w,-boat.w,boat.z)*offset;
      float radius=length(q*vec2(.82,2.2))+.08*flow.y;
      col*=.66+.34*smoothstep(.55,1.37,radius);
      col=mix(col,white,.56*(1.-smoothstep(.02,.16,abs(radius-1.06)))*n1.g);
      col+=vec3(.862,.312,.052)*night*exp(-dot(offset,offset)*1.13)*n2.r;
    }
  }
  vec3 mist=mix(vec3(.894,.949,.984),vec3(.512,.368,.553),night);
  float nearCoast=(1.-smoothstep(.0,3.75,closest))*isRemote;
  vec3 veil=mix(vec3(.746,.902,.946),vec3(.348,.335,.562),night);
  col=mix(col,veil,nearCoast*(.31+.38*smoothstep(26.,69.,d)));
  col=mix(col,mist,smoothstep(29.,125.,d)*.84);
  gl_FragColor=vec4(pow(max(col,vec3(.0)),vec3(2.2)),1.);
  #include <colorspace_fragment>
}`

// A small, seamless noise texture is shared by water currents, foam, and
// highlights. The mip chain smooths the small waves at high camera altitudes.
function makeField(random) {
  const size = 256
  const pixels = new Uint8Array(size * size * 4)
  const smooth = t => t*t*(3-2*t)
  for (let channel=0;channel<3;channel++) {
    const samples = new Float32Array(size*size)
    for(const [n,strength] of [[8,.57],[16,.26],[32,.125],[64,.045]]) {
      const grid=Float32Array.from({length:n*n},random)
      const at=(x,y)=>grid[(y%n)*n+x%n]
      for(let j=0;j<size;j++)for(let i=0;i<size;i++){
        const x=i*n/size,y=j*n/size,u=x|0,v=y|0
        const a=smooth(x-u),b=smooth(y-v)
        const lo=at(u,v)*(1-a)+a*at(u+1,v)
        const hi=at(u,v+1)*(1-a)+a*at(u+1,v+1)
        samples[j*size+i]+=strength*(lo*(1-b)+hi*b)
      }
    }
    for(let i=0;i<samples.length;i++) {
      pixels[4*i+channel]=Math.max(0,Math.min(255,128+(samples[i]-.5)*395))
      pixels[i*4+3]=255
    }
  }
  const texture=new THREE.DataTexture(pixels,size,size)
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping
  texture.minFilter=THREE.LinearMipmapLinearFilter
  texture.magFilter=THREE.LinearFilter
  texture.generateMipmaps=true
  texture.needsUpdate=true
  return texture
}

// Merge coloured parts into one mesh per moving object instead of issuing a
// separate draw call for every pyramid, roof, tree or window in the harbour.
function builder() {
  const vertices=[],colors=[],color=new THREE.Color()
  function tri(a,b,c,tint,shade=1) {
    color.set(tint).multiplyScalar(shade)
    vertices.push(...a,...b,...c)
    for(let i=0;i<3;i++)colors.push(color.r,color.g,color.b)
  }
  function quad(a,b,c,d,tint,shade=1) {
    tri(a,b,c,tint,shade);tri(a,c,d,tint,shade)
  }
  function lathe(x,y,z,r,top,h,tint,n=8,rz=r,angle=0) {
    const point=(i,t)=>{
      const a=angle+TAU*i/n,f=t?top:r
      return [x+f*cos(a),y+h*t,z+rz*(f/r)*sin(a)]
    }
    for(let i=0;i<n;i++) {
      const a=point(i,0),b=point(i+1,0),c=point(i+1,1),d=point(i,1)
      tri(a,d,b,tint)
      if(top>0) {
        tri(b,d,c,tint);tri([x,y+h,z],d,c,tint)
      }
      tri([x,y,z],a,b,tint)
    }
  }
  function box(x,y,z,w,h,l,tint) {
    const a=[x-w/2,y,z-l/2],b=[x+w/2,y,z-l/2],c=[x+w/2,y,z+l/2],d=[x-w/2,y,z+l/2]
    const [e,f,g,i]=[a,b,c,d].map(p=>[p[0],p[1]+h,p[2]])
    quad(a,e,f,b,tint);quad(b,f,g,c,tint)
    quad(c,g,i,d,tint);quad(d,i,e,a,tint)
    quad(e,i,g,f,tint);quad(a,b,c,d,tint)
  }
  function mesh(name,material) {
    const geo=new THREE.BufferGeometry()
    geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3))
    geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
    geo.computeVertexNormals()
    const result=new THREE.Mesh(geo,material)
    result.name=name
    return result
  }
  return {tri,quad,lathe,box,mesh}
}

export function createOcean(scene) {
  let seed=45264
  const rand=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296
  const choose=colors=>colors[(rand()*colors.length)|0]
  const root=new THREE.Group()
  root.name='Ocean / archipelago'
  scene.add(root)
  root.position.y=seaLevel
  const uniforms={time:{value:0},night:{value:1},field:{value:makeField(rand)},boats:{value:Array.from({length:6},()=>new THREE.Vector4())},
    coast:{value:coast.map(([x,z,w,l])=>new THREE.Vector4(x,z,w,l))}}
  const sea=new THREE.Mesh(new THREE.PlaneGeometry(440,440),new THREE.ShaderMaterial({
    uniforms,vertexShader:seaVert,fragmentShader:seaFrag,toneMapped:false
  }))
  sea.rotation.x=-Math.PI/2
  sea.name='Tidal shelf'
  root.add(sea)
  const sky=new THREE.Mesh(new THREE.SphereGeometry(1,32,20),new THREE.ShaderMaterial({
    uniforms,vertexShader:skyVert,fragmentShader:skyFrag,side:THREE.BackSide,depthWrite:false,toneMapped:false
  }))
  sky.name='Dome'
  sky.frustumCulled=false
  sky.renderOrder=50
  sea.renderOrder=40
  root.add(sky)
  // Distant ridges have a separate aerial perspective and do not follow
  // the interaction controller's zoom-adjusted fog on the studio.
  const farMesh=builder()
  for(let i=0;i<3;i++){
    const r=79+i*29
    const point=(a,lower)=>{
      const k=a+i*13
      const altitude=8+3*i+4.68*cos(k*9)+1.84*sin(k*16)+2.7*cos(k*24)+1.29*sin(k*59)+.63*sin(k*137)
      const gap=1-.56*Math.exp(-74*(cos(a)-.09)**2)
      const dist=r+6*sin(5*k)+3*cos(16*k)
      return [dist*cos(a),lower?-1:Math.max(.2,altitude*gap),dist*sin(a)]
    }
    for(let j=0;j<650;j++) {
      const a=TAU*j/650,b=TAU*(j+1)/650
      farMesh.quad(point(a,true),point(a,false),point(b,false),point(b,true),[0x010101,0x404040,0xffffff][i])
    }
  }
  const ridges=farMesh.mesh('Twilight ridges',new THREE.ShaderMaterial({
    uniforms,side:THREE.DoubleSide,toneMapped:false,
    vertexShader:`attribute vec3 color; varying vec2 t;
      void main(){t=vec2(position.y,sqrt(color.r));
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`uniform float night;varying vec2 t;
      void main(){float h=smoothstep(.1,15.,t.x);
      vec3 day=mix(vec3(.68,.86,.961),vec3(.332,.615,.799),h);
      vec3 blue=mix(vec3(.343,.34,.569),vec3(.158,.199,.394),h);
      blue=mix(blue,vec3(.786,.518,.599),t.y*.62);
      gl_FragColor=vec4(pow(mix(day+.096*t.y,blue,night),vec3(2.2)),1.);
      #include <colorspace_fragment>
      }`
  }))
  root.add(ridges)
  const material=new THREE.MeshLambertMaterial({vertexColors:true,side:THREE.DoubleSide})
  // The background has its own distance layers. Unlike the foreground, its
  // aerial perspective is independent of the key light on the characters.
  const townMaterial=new THREE.ShaderMaterial({
    uniforms,side:THREE.DoubleSide,toneMapped:false,
    vertexShader:`
    attribute vec3 color;
    varying vec3 p, pigment;
    varying float key;
    void main(){
      p=(modelMatrix*vec4(position,1.)).xyz;
      pigment=pow(color,vec3(.455));
      key=clamp(.52+.44*dot(normal,vec3(.44,.73,-.48)),.0,1.);
      gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
    }`,
    fragmentShader:`
    uniform sampler2D field;uniform float night,time;
    varying vec3 p,pigment;varying float key;
    void main(){
      float d=distance(p,cameraPosition);
      float range=length(p.xz);
      float shore=1.-smoothstep(4.,7.4,distance(p.xz,vec2(8.3,-14.3)));
      float ridge=(1.-shore)*smoothstep(14.,30.,range);
      vec2 noise=texture2D(field,p.xz*.028+p.y*.027+vec2(time*.0019,.0)).rb;
      float light=dot(pigment,vec3(.25,.57,.18));
      float relief=clamp(.66*light+.27*key+.07*noise.r,0.,1.);
      vec3 shade=mix(vec3(.057,.071,.194),vec3(.332,.338,.563),relief);
      shade+=vec3(.043,.011,.039)*key*key;
      vec3 blue=mix(shade,vec3(.078,.116,.245)+pigment*vec3(.42,.343,.353)*(.48+key*.7),.79*shore);
      blue*=.79+.21*shore;
      vec3 daylight=mix(vec3(.125,.286,.376),vec3(.348,.59,.646),relief);
      daylight=mix(daylight,pigment*(.64+.41*key),.26+.64*shore);
      vec3 colour=mix(daylight,blue,night);
      float shelf=smoothstep(.0,2.35,1.74-p.y+noise.r*.72+noise.g*.22);
      float haze=clamp(.39*smoothstep(12.,79.,d)+.125*ridge+.237*shelf+.042*noise.g-.11*shore,0.,.77)*(.81+.19*night);
      vec3 fogColor=mix(vec3(.695,.842,.933),mix(vec3(.344,.338,.544),vec3(.451,.396,.588),smoothstep(33.,84.,d)),night);
      colour=mix(colour,fogColor,haze);
      colour+=vec3(.026,.121,.127)*night*exp(-max(.0,p.y+1.65)*4.);
      gl_FragColor=vec4(pow(colour,vec3(2.2)),1.);
      #include <colorspace_fragment>
    }`
  })
  const litMaterial=new THREE.MeshBasicMaterial({vertexColors:true,toneMapped:false,fog:false})
  const halos=[],intensity=[]
  function lamp(x,y,z,size){
    halos.push(x,y,z);intensity.push(size)
  }
  const landscape=builder(),lights=builder()
  const {tri,quad,lathe,box}=landscape
  function pine(x,y,z,size) {
    const tint=choose([0x143451,0x223959,0x305571,0x194258,0x253864])
    // Uneven cypress silhouettes break up the ridge without large cones.
    const r=(.164+rand()*.164)*size
    const h=(.74+rand()*.63)*size
    const drift=(rand()-.5)*r*.64
    const levels=[[.015,.26],[.21,.91],[.35,1.],[.62,.82],[.87,.47],[1,.007]]
    let prev
    for(const [height,radius] of levels) {
      const next=Array.from({length:5},(_,i)=>{
        const a=i*TAU/5+height*.69
        const width=r*radius*(.85+rand()*.24)
        return [x+width*cos(a)+drift*height,y+height*h,z+width*sin(a)]
      })
      if(prev)for(let i=0;i<5;i++){
        const j=(i+1)%5
        quad(prev[i],next[i],next[j],prev[j],tint,.6+.43*height)
      }
      prev=next
    }
  }
  function lighthouse(x,y,z) {
    lathe(x,y,z,.97,.88,.28,0xb29e8e,16)
    const brass=0xc18a48,steel=0x233657
    for(let i=0;i<5;i++){
      const b=y+.28+.7*i,r=.716-.059*i
      lathe(x,b,z,r+.028,r-.031,.7,i%2?0xbe3a32:0xffedd2,20)
      lathe(x,b,z,r+.057,r+.057,.052,brass,20)
      if(i%2===0) for(let j=0;j<5;j++){
        const a=TAU*j/5+1.63
        lights.lathe(x+cos(a)*r,b+.16,z+sin(a)*r,.077,.073,.26,0xffbc64,8)
      }
    }
    lathe(x,y+3.78,z,.54,.81,.17,steel,20)
    lathe(x,y+3.95,z,.81,.81,.06,brass,20)
    lights.lathe(x,y+4.01,z,.43,.43,.62,0xfff2c8,16)
    for(let i=0;i<12;i++){
      const a=i*TAU/12
      lathe(x+.77*cos(a),y+4,z+.77*sin(a),.022,.022,.29,steel,5)
      if(i%2===0)lathe(x+.458*cos(a),y+4,z+.458*sin(a),.04,.04,.66,steel,5)
    }
    lathe(x,y+4.63,z,.71,.71,.071,brass,20)
    lathe(x,y+4.70,z,.72,.27,.219,steel,16)
    lathe(x,y+4.919,z,.27,.054,.362,steel,16)
    lathe(x,y+5.22,z,.055,.032,.36,brass,8)
    lights.lathe(x,y+5.57,z,.07,.02,.09,0xffcf79,8)
    lamp(x,y+4.313,z,5.4)
    lamp(x,y+5.65,z,.86)
  }
  function home(x,y,z,w,h,highRise) {
    const l=.82*w
    box(x,y-.15,z,w,h+.15,l,choose([0x677595,0x696480,0x786c7b,0x48668a]))
    if(highRise) {
      box(x,y+h,z,w+.09,.18,l+.07,0x465075)
      const tall=rand()<.52
      lathe(x,y+h+.18,z,w*.75,.085,(tall?1.27:.43)*w,choose([0x333a60,0x287a86,0x67648d]),4,l*.761,TAU/8)
      if(tall) {
        lathe(x,y+h+.18+w*1.25,z,.061,.024,.53,0xe99538,6)
        lights.lathe(x,y+h+.68+w*1.25,z,.061,.023,.1,0xffcc81,6)
      }
      for(let j=.42;j<h-.16;j+=.54) {
        for(const side of [-1,1])for(let k=-1;k<=1;k++){
          const m=rand()<.51
          const window=m?lights.box:box
          window(x+k*w*.26,y+j,z+l*.5*side,w*.135,.21,.036,m?0xffc577:0x364e6b)
          window(x+w*.5*side,y+j,z+k*l*.26,.036,.21,l*.135,m?0xffdc94:0x364e6b)
        }
      }
    } else {
      const top=y+h
      lathe(x,top,z,w*.81,.035,w*.45,choose([0xf59050,0xdc4739,0x48769c]),4,w*.71,TAU/8)
      box(x,y,z+l/2,w*.23,.54,.05,0x4f7582)
      lights.box(x+w*.274,y+.4,z+l/2,.18,.23,.04,0xffcc77)
      box(x+w*.27,top,z-.12,.164,.57,.18,0xae765d)
      lights.box(x-w*.21,y+.41,z-l/2,.158,.21,.042,0xffbb65)
      lights.box(x+w*.21,y+.41,z-l/2,.158,.21,.042,0xffcf77)
      lights.box(x-w*.5,y+.35,z-.06,.039,.17,.18,0xffcc88)
      lamp(x,y+.5,z-l*.51,w*.95)
    }
    lamp(x,y+.53*h,z+l*.53,w*1.46)
  }
  for(const [cx,cz,rx,rz,h,kind] of coast.slice(1)) {
    const mount=kind==='ridge'
    const sides=mount?68:44
    const jitter=Array.from({length:sides},(_,i)=>.936+rand()*.078+.074*sin(TAU*3*i/sides)+.037*cos(TAU*7*i/sides))
    const shape=t=>mount?Math.pow(1-t*t,1.47)*h*.76:Math.min(1,(1-t)*3.5)*h
    let last=null
    const faces=[]
    for(const r of [1.04,.978,.934,.89,.82,.73,.64,.56,.46,.38,.305,.22,.12,0]) {
      const ring=Array.from({length:sides},(_,i)=>{
        const a=i/sides*TAU
        const edge=sin(5*a+cx)+.5*cos(8*a+cz)+.23*sin(11*a+r*4.)
        const y=shape(Math.min(r,1))+(r>1?-.4:0)+(mount&&r<.935?h*r*(1-r)*(.5*edge+.136*rand()):0)
        return [cx+rx* cos(a)*r*jitter[i],y,cz+rz*sin(a)*r*jitter[i]]
      })
      if(last)for(let i=0;i<sides;i++) {
        const j=(i+1)%sides
        const tint=r>=.89?0x768291:mount&&r<.38?0x495774:r<.57?0x375277:0x40637b
        quad(last[i],ring[i],ring[j],last[j],tint,.89+.12*rand())
        faces.push([last[i],ring[i],ring[j]],[last[i],ring[j],last[j]])
      }
      last=ring
    }
    for(let j=0;j<22;j++) {
      const a=rand()*TAU, scale=.14+rand()*.29
      const r=.97+rand()*.15
      const x=cx+r*rx*cos(a),z=cz+r*rz*sin(a)
      if(!mount&&Math.abs(x-cx)<.7)continue
      const tint=choose([0x736676,0x677482,0x8b8ba1,0x9f9496])
      lathe(x,-.13,z,scale*1.36,scale*.78,scale*1.2,tint,6,scale*.88,a)
    }
    function ground(x,z){
      for(const [a,b,c] of faces) {
        const bx=b[0]-a[0],bz=b[2]-a[2],cx=c[0]-a[0],cz=c[2]-a[2]
        const den=bx*cz-bz*cx
        if(Math.abs(den)<1e-8)continue
        const u=((x-a[0])*cz-(z-a[2])*cx)/den
        if(u<0||u>1)continue
        const v=(bx*(z-a[2])-bz*(x-a[0]))/den
        if(v>=0&&v+u<=1)return a[1]+(b[1]-a[1])*u+(c[1]-a[1])*v
      }
      return 0
    }
    for(let i=0;i<(mount?148:32);i++) {
      const a=TAU*rand(),r=mount?.19+.7*rand():.53+.26*rand()
      const x=cx+r*rx*cos(a),z=cz+r*rz*sin(a)
      if(!mount&&z>cz&&Math.abs(x-cx)<2.8)continue
      const y=ground(x,z)
      pine(x,y-.12,z,.29+rand()*(mount?.88:.66))
      if(mount&&i%12===0&&r>.57){
        lights.lathe(x,y+.3,z,.07,.068,.094,0xffb558,6)
        lamp(x,y+.354,z,1.15)
      }
    }
    if(kind==='beacon'){
      lighthouse(cx,h,cz)
      home(cx-1.38,h,cz+.73,1.22,.91,false)
    }
    if(kind==='port'||kind==='town') {
      const wide=kind==='town'
      for(let i=wide?-3:-1;i<=(wide?3:1);i++)for(let j=wide?-2:-1;j<=(wide?2:1);j++) {
        const x=cx+i*(wide?1.63:1.34),z=cz+j*(wide?1.48:1.2)
        const high=(wide&&j<1)||(!wide&&i===0&&j===0)
        home(x,h,z,1+rand()*.48,high?(wide?1.6+rand()*4.6+(2-Math.abs(i))*.92:2.36):.8+rand()*.59,high)
      }
    }
    if(!mount){
      for(let i=0;i<20;i++)box(cx,.42,cz+rz-1.8+i*.19,.88,.15,.175,i%2?0xab7547:0x966946)
      for(let i=-1;i<=1;i+=2)for(let j=0;j<4;j++){
        const x=cx+i*.4,z=cz+rz-1.42+.99*j
        box(x,-.08,z,.104,1.05,.104,0x624735)
        lights.box(x,.97,z,.114,.133,.114,0xffc378)
        lamp(x,1.04,z,.97)
      }
    }
  }
  root.add(landscape.mesh('Far islands / lighthouse / town',townMaterial))
  root.add(lights.mesh('Harbour lanterns',litMaterial))
  const glowGeo=new THREE.BufferGeometry()
  const glowPos=new THREE.Float32BufferAttribute([...halos,...Array(6*3).fill(0)],3)
  glowGeo.setAttribute('position',glowPos)
  glowGeo.setAttribute('intensity',new THREE.Float32BufferAttribute([...intensity,...Array(6).fill(1.29)],1))
  const glowUniform={height:{value:900},time:uniforms.time}
  const glow=new THREE.Points(glowGeo,new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false,
    uniforms:glowUniform,
    vertexShader:`attribute float intensity;uniform float height;varying float power;
      void main(){
        power=intensity;
        vec4 q=modelViewMatrix*vec4(position,1.);
        q.z+=min(.69,intensity*.19);
        gl_Position=projectionMatrix*q;
        gl_PointSize=clamp(intensity*height*projectionMatrix[1][1]/max(1.,-2.*q.z),3.,380.);
      }`,
    fragmentShader:`varying float power;uniform float time;
      void main(){
        vec2 p=abs(gl_PointCoord-.5)*2.;float r=length(p);
        float pulse=.78+.22*sin(1.32*time);
        float disc=exp(-8.*r)+.178*exp(-3.4*r);
        if(power>3.)disc=disc*1.6*pulse+.15*exp(-p.x*2.-p.y*52.)*pulse;
        gl_FragColor=vec4(1.,.503,.099,disc*(1.-smoothstep(.63,1.,r)));
      }`
  }))
  const viewport=new THREE.Vector2()
  glow.onBeforeRender=renderer=>{glowUniform.height.value=renderer.getDrawingBufferSize(viewport).y}
  glow.frustumCulled=false
  glow.name='Warm lantern aureoles'
  root.add(glow)
  // A short, softly fading searchlight always stays outside the central
  // island. Polys of the taper are lit only on the viewer-facing side.
  const beamShape=new THREE.CylinderGeometry(.16,.92,6.4,24,1,true)
  beamShape.translate(0,-3.2,0)
  beamShape.rotateZ(Math.PI/2)
  const beam=new THREE.Mesh(beamShape,new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false,
    vertexShader:`varying float coverage;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        float a=clamp(1.-position.x/6.4,0.,1.);
        float f=max(dot(normalize(normalMatrix*normal),normalize(-p.xyz)),.0);
        coverage=a*a*f*f*smoothstep(.12,.62,position.x);
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`varying float coverage;
      void main(){gl_FragColor=vec4(1.,.716,.34,coverage*.47);}`
  }))
  beam.position.set(coast[2][0],coast[2][4]+4.313,coast[2][1])
  beam.name='Fresnel lantern'
  beam.renderOrder=1
  root.add(beam)

  const boats=[]
  for(const [x,z,a,s,c] of [[-10.7,-5,.42,.91,0xff7045],[10.65,-6.45,-.7,.73,0x3378bb],
    [-6.9,11.4,1.35,.9,0xf2b737],[14.3,9,-.63,1.08,0xf46252],[-2,-29,.1,1.12,0x26a7aa],[-18,20,-.73,1.24,0xd93b33]]) {
    const model=builder(),ivory=0xfff8df
    model.lathe(0,-.09,0,.89,1.17,.32,0x244e66,10,.32)
    model.lathe(0,.23,0,1.17,1.2,.1,ivory,10,.43)
    model.lathe(0,.33,0,1.11,1.11,.022,0xb77c4f,10,.389)
    model.box(.19,.335,0,.49,.18,.43,ivory)
    model.box(.19,.473,0,.55,.061,.49,0x633c39)
    for(let i=0;i<3;i++) model.box(.035+i*.151,.37,0,.094,.072,.438,0xffad3c)
    model.lathe(-.05,2.41,0,.069,.041,.089,0xffba5e,8)
    model.lathe(-.05,.33,0,.027,.022,2.14,0x344e5f,6)
    model.tri([-.04,2.47,0],[-.04,2.27,0],[.43,2.37,.074],c)
    for(const sign of [1,-1]) {
      const sail=(f,t)=>[(sign===1?.81:.97)*sign*(1-t)*f+sign*.104-.05,.57+(sign===1?1.64:1.34)*t,.164*sin(f*Math.PI)*(1-t)]
      for(let i=0;i<5;i++){
        const f=i/5,g=f+.2
        for(let j=0;j<5;j++){
          const t=j/5,u=t+.2
          model.quad(sail(f,t),sail(g,t),sail(g,u),sail(f,u),sign===1&&j===1||j===4?c:ivory)
        }
      }
    }
    const mesh=model.mesh('Sailboat',material)
    mesh.scale.setScalar(s)
    root.add(mesh)
    boats.push({mesh,x,z,a})
  }

  const clouds=builder()
  const puff=new THREE.IcosahedronGeometry(1,1).attributes.position
  for(let i=0;i<23;i++) {
    const a=i*TAU/23,d=51+rand()*37
    const x=d*cos(a),z=d*sin(a),y=8+rand()*13
    for(let j=-2;j<=2;j++){
      const r=(3.65-Math.abs(j))*(.75+rand()*.43)
      const pos=k=>[x+j*2.08+r*1.15*puff.getX(k),y+r*.71*puff.getY(k),z+r*.96*puff.getZ(k)]
      for(let k=0;k<puff.count;k+=3)clouds.tri(pos(k),pos(k+1),pos(k+2),0xfffcf3,.87+.13*puff.getY(k))
    }
  }
  const cloudMesh=clouds.mesh('Trade clouds',material)
  root.add(cloudMesh)
  const birds=builder()
  for(let i=0;i<5;i++){
    const x=i*.89,z=Math.abs(i-2)*.85,y=rand()*.54
    for(const side of [-1,1]) {
      birds.tri([x,y,z-.12],[x+side*.26,y+.124,z+.02],[x,y,z+.19],0xfffefa)
      birds.tri([x+side*.26,y+.124,z+.02],[x+side*.53,y+.06,z+.19],[x,y,z+.19],0xfffefa)
    }
  }
  const flock=birds.mesh('Gulls',material)
  root.add(flock)
  const fog=new THREE.FogExp2(0xd7f3fd,.0113)
  scene.fog=fog
  function setNight(enabled){
    uniforms.night.value=enabled?1:0
    fog.color.setHex(enabled?0x615482:0xd7f3fd)
    litMaterial.color.setHex(enabled?0xffffff:0xccaf9f)
    glow.visible=enabled
    beam.visible=enabled
    cloudMesh.visible=!enabled
    flock.visible=!enabled
  }
  function update(t){
    uniforms.time.value=t
    beam.rotation.y=t*.42+1.59
    for(let i=0;i<boats.length;i++){
      const {mesh,x,z,a}=boats[i]
      const offset=.88*sin(t*.058+i*2.18)
      mesh.position.set(x+offset*cos(a),.02+.036*sin(t*1.64+i),z-offset*sin(a))
      mesh.rotation.set(.039*sin(t*1.49+i),a+.048*cos(t*.22+i),.029*cos(t*1.26+i))
      const s=mesh.scale.x
      uniforms.boats.value[i].set(mesh.position.x,mesh.position.z,cos(mesh.rotation.y)/s,sin(mesh.rotation.y)/s)
      glowPos.setXYZ(intensity.length+i,mesh.position.x-.05*s,mesh.position.y+2.448*s,mesh.position.z)
    }
    glowPos.needsUpdate=true
    cloudMesh.rotation.y=t*.0012
    const angle=t*.072+1.72
    flock.position.set(16.1*cos(angle),4.5+.39*sin(t*.42),-16.1*sin(angle))
    flock.rotation.set(.1*sin(t*.46),angle,.09*cos(t*1.13))
  }
  setNight(true)
  update(0)
  return {update,setNight}
}
