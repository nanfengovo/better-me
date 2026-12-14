import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'


const gold = 0xf8c47f, bronze = 0xb17240, navy = 0x132d42, teal = 0x235667
const ivory = 0xffedc8, paper = 0xfff4d8, wood = 0x874626, mahogany = 0x512b20
const {sin, cos, PI} = Math
const V = (x, y, z) => new T.Vector3(x, y, z)
const Y = V(0, 1, 0)

// Bake the rigid pieces into indexed, vertex-tinted batches. Only moving
// parts and surfaces with different light responses need separate draws.
function batch() {
  const parts = []
  function add(g, x, y, z, color, a=0, b=0, c=0) {
    if (!g.index) {
      const indices = Array.from({ length: g.attributes.position.count }, (_,i) => i)
      g.setIndex(indices)
    }
    g.rotateX(a).rotateZ(c).rotateY(b).translate(x,y,z)
    g.deleteAttribute('uv')
    const rgb = new T.Color(color), values = new Float32Array(g.attributes.position.count * 3)
    for (let i=0; i<values.length; i+=3) rgb.toArray(values,i)
    g.setAttribute('color',new T.BufferAttribute(values,3))
    parts.push(g)
  }
  function box(x,y,z,w,h,d,color,r=0,rx=0,ry=0,rz=0) {
    add(r ? new RoundedBoxGeometry(w,h,d,1,r) : new T.BoxGeometry(w,h,d),x,y,z,color,rx,ry,rz)
  }
  function ring(x,y,z,r,t,color,a=0,b=0) {
    add(new T.TorusGeometry(r,t,6,28),x,y,z,color,a,b)
  }
  function disk(x,y,z,r,h,color,r2=r) {
    add(new T.CylinderGeometry(r,r2,h,20),x,y,z,color)
  }
  function ball(x,y,z,r,color,h=r,d=r,angle=0) {
    add(new T.SphereGeometry(1,12,8).scale(r,h,d),x,y,z,color,0,0,angle)
  }
  function rod(a,b,r,color,r2=r) {
    const v=V(...a), w=V(...b), center=v.clone().lerp(w,.5)
    const g=new T.CylinderGeometry(r2,r,v.distanceTo(w),10)
    g.applyQuaternion(new T.Quaternion().setFromUnitVectors(Y,w.sub(v).normalize()))
    add(g,center.x,center.y,center.z,color)
  }
  function curve(path,r,color) {
    const pts=path.map(a=>V(...a))
    add(new T.TubeGeometry(new T.CatmullRomCurve3(pts),16,r,6),0,0,0,color)
  }
  function bake(parent,name,settings={}) {
    const geometry=mergeGeometries(parts)
    for(const p of parts) p.dispose()
    const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({vertexColors:true,roughness:.54,...settings}))
    mesh.name=name
    mesh.castShadow=mesh.receiveShadow=true
    parent.add(mesh)
    return mesh
  }
  return {add,box,disk,ring,ball,rod,curve,bake}
}

function consoleScreen(parent,id,accent) {
  const canvas=document.createElement('canvas')
  canvas.width=576; canvas.height=180
  const c=canvas.getContext('2d'), texture=new T.CanvasTexture(canvas)
  texture.colorSpace=T.SRGBColorSpace
  texture.anisotropy=4
  const mat=new T.MeshBasicMaterial({map:texture,toneMapped:false})
  const glass=new T.PlaneGeometry(.84,.2625)
  // Two independent upright displays share one texture. The V-shaped case
  // leaves the operator's upper body visible from either side of the table.
  for(const s of [1,-1]) {
    const pane=new T.Mesh(glass,mat)
    pane.name='星图终端'
    pane.position.set(0,.938,1.084+s*.094)
    pane.rotation.order='YXZ'
    pane.rotation.y=s>0?0:PI
    pane.rotation.x=-.46
    parent.add(pane)
  }
  const bg=c.createLinearGradient(0,0,576,180)
  bg.addColorStop(0,'#113853')
  bg.addColorStop(1,'#071a30')
  const pigment='#'+new T.Color(accent).getHexString()
 
  let last=''
  return function screen(state) {
    const p=state.status==="done"?100:0, key=[state.status,p,state.action,state.name,state.label,state.count].join('/')
    if(key===last) return
    last=key
    const light=state.status==='error'?'#ff8179':state.status==='done'?'#84f0ad':state.status==='working'?'#69ffe6':'#ffcb84'
    c.fillStyle=bg;c.fillRect(0,0,576,180)
    for(let j=0;j<35;j++){
      c.fillStyle=j%4?'#356289':'#7aa4bd'
      c.fillRect((j*233)%576,(j*j*77)%180,2,2)
    }
    const arc=(r,width,color,step=1)=>{
      c.lineWidth=width;c.strokeStyle=color
      c.beginPath();c.arc(90,90,r,-PI/2,step*2*PI-PI/2);c.stroke()
    }
    arc(73,2,'#51778d');arc(59,11,'#254963');arc(59,11,light,p/100)
    for(let j=0;j<24;j++){
      const a=j*PI/12
      c.fillStyle='#f2c584';c.fillRect(89+72*cos(a),89+72*sin(a),3,3)
    }
    c.textAlign='center';c.fillStyle='#fff4d5';c.font='bold 33px sans-serif'
    c.fillText(String(state.count??0),90,101)
    c.textAlign='left';c.fillStyle='#ffe7bc';c.font='bold 35px sans-serif'
    c.fillText(state.name||'',188,56,251)
    c.font='bold 24px sans-serif';c.fillStyle=light
    c.fillText(state.label||'',442,54,116)
    c.fillStyle='#effaff';c.font='600 30px sans-serif'
    c.fillText(state.action,188,110,365)
    for(let i=0;i<28;i++){
      c.fillStyle=i<(state.count??0)?light:'#36536a'
      c.fillRect(188+13*i,139,10,11)
    }
    c.fillStyle=pigment;c.fillRect(0,0,6,180)
    texture.needsUpdate=true
  }
}

function characterProp(id,x,sign,accent,body,metal) {
  const z=1.075
  // A pocket orrery, field telescope, sand timer, quill, broadcast mic,
  // or loupe gives every station a silhouette tied to the agent's work.
  if(id===0) {
    metal.disk(x,.946,z,.11,.025,gold)
    metal.disk(x,.997,z,.024,.1,bronze)
    metal.ring(x,1.123,z,.149,.008,gold,0,.35)
    metal.ring(x,1.123,z,.159,.006,gold,.97,-.28)
    metal.ring(x,1.123,z,.145,.006,gold,1.9,.6)
    body.ball(x,1.123,z,.085,accent)
    metal.ring(x,1.123,z,.085,.005,gold,1.12)
    metal.ball(x+.138,1.166,z,.025,ivory)
  } else if(id===1) {
    for(let j=0;j<3;j++){
      const a=j*PI*2/3
      metal.rod([x+.114*cos(a),.934,z+.105*sin(a)],[x,1.101,z],.014,gold)
    }
    const pos=t=>[x+.28*t,1.14+.133*t,z+.154*t]
    body.rod(pos(-.52),pos(.42),.046,teal,.071)
    metal.rod(pos(-.64),pos(-.43),.036,bronze)
    metal.rod(pos(.39),pos(.55),.079,gold)
    body.rod(pos(.55),pos(.561),.061,0x519fc1)
    metal.rod(pos(-.21),pos(-.14),.062,gold)
  } else if(id===2) {
    metal.disk(x,.953,z,.129,.036,gold)
    body.disk(x,.975,z,.113,.015,0x174879)
    metal.ring(x,.99,z,.12,.006,0x84ffff,PI/2)
    body.disk(x,.99,z,.072,.018,0x36ddff)
  } else if(id===3) {
    body.disk(x,.987,z,.069,.106,navy,.09)
    metal.disk(x,1.043,z,.063,.026,gold)
    metal.rod([x,1.045,z],[x+.136*sign,1.311,z],.006,gold)
    for(let k=0;k<9;k++){
      const r=.019+.024*sin(PI*k/9)
      body.ball(x+sign*(.039+k*.0114),1.116+.021*k,z,r,k%2?paper:ivory,.041,.013,-sign*.49)
    }
    metal.rod([x,1.05,z+.014],[x+.135*sign,1.304,z+.016],.004,bronze)
  } else if(id===4) {
    metal.disk(x,.948,z,.104,.028,bronze)
    metal.disk(x,1.008,z,.015,.102,gold)
    body.ball(x,1.147,z,.074,navy,.122,.072)
    for(let k=-3;k<=3;k++) metal.ring(x,1.147+k*.027,z,.075-.0026*k*k,.008,gold,PI/2)
    metal.curve([[x-.103,1.15,z],[x-.087,1.057,z],[x,1.024,z],[x+.087,1.057,z],[x+.103,1.15,z]],.014,gold)
  } else {
    body.box(x,.94,z,.23,.012,.2,paper,0,0,.2)
    metal.ring(x,1.108,z,.106,.017,gold,-.29,.29)
    metal.ring(x,1.108,z,.086,.006,bronze,-.29,.29)
    body.rod([x-.065,1.035,z],[x-.149,.947,z+.07],.023,mahogany,.032)
    metal.ball(x-.149,.947,z+.07,.028,gold)
    body.rod([x+.045,1.15,z+.005],[x+.053,1.139,z+.003],.012,ivory)
  }
}

let haloTexture
function glowMap(){
  if(haloTexture)return haloTexture
  const c=document.createElement('canvas'); c.width=c.height=128
  const ctx=c.getContext('2d'),fill=ctx.createRadialGradient(64,64,0,64,64,64)
  for(const [r,a] of [[0,1],[.21,.71],[.48,.24],[1,0]]) fill.addColorStop(r,'rgba(255,255,255,'+a+')')
  ctx.fillStyle=fill;ctx.fillRect(0,0,128,128)
  return haloTexture=new T.CanvasTexture(c)
}

export function makeDesk(parent,id,accent) {
  const root=new T.Group()
  root.name='观星台 · '+(id+1)
  parent.add(root)
  const body=batch(),metal=batch(),moving=batch(),bulb=batch(),lights=batch()
  const s=id%2?1:-1
  const add=(g,m,x,y,z)=>{
    const node=new T.Mesh(g,m);node.position.set(x,y,z);root.add(node);return node
  }
  // Pedestal and pierced, arched apron.
  body.box(0,.668,.96,1.97,.129,.716,navy,.048)
  metal.box(0,.714,.96,2.013,.036,.788,gold,.017)
  body.box(0,.747,.96,2.055,.064,.81,wood,.03)
  body.box(0,.781,.96,2.003,.012,.764,mahogany,.005)
  metal.box(0,.789,.96,1.944,.006,.704,gold)
  body.box(0,.793,.96,1.926,.006,.688,teal)
  body.box(0,.589,1.265,1.627,.148,.083,navy,.02)
  for(const k of [-1,1]) {
    const x=.809*k
    body.box(x,.35,.955,.214,.553,.531,navy,.069)
    body.box(x,.351,1.215,.148,.479,.039,ivory,.018)
    body.box(x,.354,1.239,.081,.395,.013,teal,.006)
    for(const side of [-1,1]){
      metal.rod([x+side*.071,.125,1.226],[x+side*.071,.588,1.226],.012,gold)
      metal.rod([x,.25,1.253],[x+side*.036,.345,1.253],.006,gold)
      metal.rod([x,.44,1.253],[x+side*.036,.345,1.253],.006,gold)
    }
    for(const [y,w,h,d,c] of [[.049,.329,.078,.674,mahogany],[.1,.305,.036,.645,gold],[.14,.244,.053,.58,teal],[.559,.258,.047,.58,teal],[.599,.296,.033,.61,gold]]){
      const piece=c===gold?metal:body
      piece.box(x,y,.96,w,h,d,c,.015)
    }
    metal.curve([[k*.698,.233,1.24],[k*.65,.391,1.253],[k*.495,.49,1.263],[k*.224,.526,1.261]],.017,gold)
    metal.ring(.62*k,.451,1.244,.051,.011,bronze)
    metal.rod([k*.69,.541,1.309],[k*.118,.541,1.309],.006,gold)
    metal.rod([k*.685,.686,1.325],[k*.127,.686,1.325],.006,gold)
    for(let j=0;j<3;j++) metal.ball((.579+.037*j)*k,.613,1.326,.009,gold)
    lights.box(k*.339,.611,1.324,.374,.013,.009,ivory)
  }
  body.add(new T.CylinderGeometry(.117,.117,.03,36),0,.613,1.329,navy,PI/2)
  for(const r of [.113,.079])metal.ring(0,.613,1.35,r,.008,gold)
  for(let i=0;i<16;i++){
    const a=i*PI/8
    metal.ball(.095*cos(a),.613+.095*sin(a),1.352,i%4?.005:.009,gold)
  }
  for(let j=0;j<4;j++) {
    const a=j*PI/2
    moving.rod([0,0,0],[cos(a)*(j%2?.05:.073),sin(a)*(j%2?.05:.073),0],.022,j%2?bronze:gold,.001)
  }
  lights.ball(0,.613,1.377,.021,ivory)

  // Brass console, brass spine, mechanical keyboard and porcelain keycaps.
  body.box(0,.811,1.087,.98,.035,.402,navy,.016)
  for(const k of [-1,1]){
    metal.box(0,.933,1.084+k*.072,.942,.304,.032,gold,.015,-k*.46)
    body.box(0,.936,1.084+k*.086,.881,.289,.01,navy,.005,-k*.46)
    metal.ball(k*.464,1.068,1.084,.022,gold)
    for(let i=0;i<3;i++) lights.ball(k*.448,.884+i*.04,1.155-.02*i,.007,paper)
  }
  metal.rod([-.46,1.068,1.084],[.46,1.068,1.084],.016,bronze)
  body.box(0,.81,.727,.806,.028,.263,navy,.013)
  for(let i=0;i<13;i++)for(let j=0;j<4;j++){
    if(j===0&&i>3&&i<9)continue
    body.box(-.358+i*.0595,.835,.638+.057*j,.051,.023,.048,i===0||i===12?accent:ivory)
  }
  body.box(0,.835,.638,.289,.024,.048,gold)
  body.ball(.531*s,.824,.731,.065,ivory,.039,.087)
  metal.box(.531*s,.86,.761,.009,.008,.046,gold)

  // A miniature pile of bound books, opposite the lantern.
  const x=.727*s
  for(let j=0;j<2;j++){
    const y=.832+j*.067,angle=s*(j?.111:-.087)
    body.box(x,y,1.076,.391,.05,.334,ivory,.009,0,angle)
    for(const k of [-1,1]) body.box(x,y+.027*k,1.076,.419,.014,.356,j?accent:mahogany,.006,0,angle)
    body.box(x+s*.192,y,1.076,.031,.062,.346,j?accent:mahogany,.013,0,angle)
    body.box(x-.042*j,y-.019,1.249,.049,.05,.019,j?0xe07a3a:gold)
  }
  characterProp(id,x,s,accent,body,metal)
  // Handwritten folio, ink rules, brass-nib pen and wax seal.
  for(const a of [-.088,.045])body.box(-x,.805+a*.031,.797,.364,.007,.336,paper,0,0,a)
  for(let j=0;j<7;j++)body.box(-x-.015,.813,.707+j*.029,.176+.063*sin(j*3.91),.003,.006,mahogany,0,0,.045)
  body.disk(-x+.099,.816,.882,.036,.009,0xb34436)
  metal.ring(-x+.099,.822,.882,.022,.003,gold,PI/2)
  body.rod([-x-.13,.831,.662],[-x+.104,.829,.842],.012,navy)
  metal.rod([-x+.104,.829,.842],[-x+.148,.829,.875],.013,gold,.001)

  // Cage lantern with spun metal shade and an amber pool of light.
  const lx=-x, lz=1.112
  for(const [y,r,h,c,r2] of [[.816,.138,.032,bronze,.139],[.847,.103,.041,gold,.132],[.879,.121,.022,bronze,.12],[1.095,.125,.025,gold,.13],[1.15,.05,.092,teal,.145],[1.203,.053,.021,gold,.05]]){
    const piece=c===teal?body:metal
    piece.disk(lx,y,lz,r,h,c,r2)
  }
  metal.ball(lx,1.233,lz,.024,gold,.034)
  metal.ring(lx,1.232,lz,.049,.008,gold,0,.275)
  for(let j=0;j<6;j++){
    const a=PI*j/3+.44
    metal.disk(lx+.104*cos(a),.99,lz+.104*sin(a),.008,.219,bronze)
  }
  bulb.disk(lx,.99,lz,.092,.205,ivory)
  body.bake(root,'胡桃木与青釉')
  const trim=metal.bake(root,'鎏金镶边',{roughness:.34,metalness:.46})
  const needle=moving.bake(root,'星盘指针',{roughness:.31,metalness:.35})
  needle.position.set(0,.613,1.354)
  const lamp=bulb.bake(root,'琥珀灯')
  const active=lights.bake(root,'信号灯')
  const light=new T.Sprite(new T.SpriteMaterial({
    color:0xffad46,map:glowMap(),depthWrite:false,blending:T.AdditiveBlending,transparent:true,
  }))
  // Depth-bias the whole halo just in front of its cage from any angle.
  // Keep its screen-space center on the wick and let nearer objects occlude it.
  light.material.onBeforeCompile = shader => {
    shader.vertexShader=shader.vertexShader.replace('#include <logdepthbuf_vertex>',`
      vec4 wick = projectionMatrix * (mvPosition + vec4(0.,0.,.25*length(modelMatrix[2].xyz),0.));
      gl_Position.z = wick.z * gl_Position.w / wick.w;
      #include <logdepthbuf_vertex>
    `)
  }
  light.position.set(lx,.99,lz)
  light.scale.set(.584,.584,1)
  light.raycast=()=>{}
  root.add(light)
  const pool=add(new T.PlaneGeometry(.59,.536),new T.MeshBasicMaterial({
    color:0xffac42,map:glowMap(),blending:T.AdditiveBlending,transparent:true,depthWrite:false,
  }),lx,.799,1.023)
  pool.rotation.x=-PI/2

  const screen=consoleScreen(root,id,accent)
  let working=false,speaking=false,nightMode=false,focused=false
  function setActive(status,talking,selected,night){
    working=status==='working';speaking=talking;focused=selected;nightMode=night
    active.material.emissive.set(talking?0xffc77a:working?0x68ffdc:status==='done'?0xa7fda8:accent)
    lamp.material.emissive.set(0xff942a)
    trim.material.emissive.set(0x86431f).multiplyScalar(night?.32:.035)
    pool.material.opacity=night?.53:.24
  }
  function update(t){
    const shimmer=.07*sin(t*3.1+id)+.045*sin(t*8.4+id*1.7)
    lamp.material.emissiveIntensity=(nightMode?1.7:1.1)+shimmer
    active.material.emissiveIntensity=speaking?1.38+.31*sin(12*t):focused?1.16:working?.83+.16*cos(4*t):.41
    needle.rotation.z=id*.58-t*.46
    light.material.opacity=(nightMode?.77:.42)+shimmer
  }
  setActive('waiting',false,false,false)
  update(0)
  screen({status:'waiting',progress:0,action:'等待任务'})
  return {screen,setActive,update}
}
