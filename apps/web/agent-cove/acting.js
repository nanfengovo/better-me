import {Vector3} from 'three'
import {cast} from './cast.js'
const {sin,cos,min,max,exp}=Math
const clamp=x=>max(0,min(1,x))
const ease=x=>(x=clamp(x),x*x*(3-2*x))
const pulse=(x,c,r)=>exp(-(((x-c)/r)**2))
const hold=(x,a,b,d)=>ease((x-a)/d)*ease((b-x)/d)
const neutral={x:0,y:0}

// Shoulder, elbow, wrist, finger and waist pivots come directly from the
// Blender bind pose. The performances share reach and keyboard constraints.
export function animateAgent(id,rig){
 const {group,waist,headBase,eye,shut,mouth,smile,hair,pupils,arms,head}=rig
 const crest=head.getObjectByName('Crest')
 const profile=cast[id],side=profile.hand?1:-1
 const tip=new Vector3()
 const shift=[.3,2.14,0,1.1,2.63,1.65][id]
 const blinkPeriod=[4.13,3.51,3.78,4.34,3.18,4.05][id]
 const dip=[.19,.26,.24,.147,.23,.16][id]
 const extent=[1.02,.93,1,.81,.94,.99][id]
 let cmd=0,cmdAt=-20,action=0,since=-20,token='',then=0,mode=0,neckY=0,neckX=0,emote=0
 let wasAccepted=false,nodAt=-20,partner=-1,listenAt=-20,attention=0,typing=0
 return function pose(t,cue){
  const dt=min(.15,max(0,t-then));then=t
  const approach=(a,b,k)=>a+(b-a)*(1-exp(-dt*k))
  const now=t*profile.tempo+shift
  if(cue.command.n!==cmd){cmd=cue.command.n;cmdAt=cmd?t:-20;action=cue.command.i}
  const voice=cue.motion?.talk||cue.talking
  if(voice&&cue.utterance!==token)since=t
  token=voice?cue.utterance:''
  if(!wasAccepted&&cue.accepted&&[2,3,5].includes(id))nodAt=t+(id===3?.56:id===5?.84:0)
  wasAccepted=cue.accepted
  if(cue.receiving&&partner!==cue.peer)listenAt=t
  partner=cue.receiving?cue.peer:-1
  const passed=t-cmdAt,manual=passed<4.2
  const talking=manual?action===1:voice
  const eventT=manual?passed:t-since
  const respond=manual?action===2?passed:20:t-nodAt
  const inspect=cue.selected||cue.hero
  const listen=cue.receiving&&!talking&&!manual?hold(t-listenAt,0,4.8,.54):0
  const engaged=respond>=0&&respond<2.13
  const nod=pulse(respond,.52,.17)+[.55,.9,.68,.34,.81,.53][id]*pulse(respond,.99,.18)+listen*.31*pulse(t-listenAt,1.42,.28)
  const speaking=talking&&(cue.motion?.talk||eventT<4.64)
  const hand=speaking?hold(eventT,.07,4.03,.56):0
  const breathe=sin(now*1.79)
  const scan=.5+.5*sin(now*.895+.8*sin(now*.39))
  const ready=cue.status==='working'
  const rest=ready?.12+.29*scan:.42+.27*scan
  const wanted=manual?action===0?0:1:speaking||engaged?1:inspect?.61+.21*scan:listen*.79+rest
  mode=approach(mode,wanted,5.8)
  const reading=1-mode
  const q=cue.look||neutral
  const point=hand*ease((sin(eventT*profile.tempo*2.38)+1)*.5)
  const direct=inspect?0:cue.bearing??0
  attention=approach(attention,direct*(speaking?.85:listen),5)
  const glance=inspect?profile.turn:0
  const interested=hand*(id===5||id===4?1:0)
  const sway=profile.tilt*(.23+.7*mode)*(1.04+.16*sin(now*2.6))
  neckY=approach(neckY,glance+.092*reading+attention*.78+mode*q.x*.25+side*point*.31+.042*sin(now*1.55),7)
  neckX=approach(neckX,((inspect?.212:.106)+.02*scan)*reading-(inspect?.044:.114)*mode+.067*q.y*mode+dip*nod+.018*breathe-.033*interested,10)
  headBase.rotation.set(neckX,neckY,sway+.023*sin(1.88*now)+side*.066*point,'YXZ')
  waist.rotation.set(.029*reading+.013*breathe+.052*nod+.023*interested,attention*.23+.012*mode+side*.056*hand,.012*sin(now*1.56)+side*.02*point)
  waist.position.y=.71+.0038*breathe
  for(let j=0;j<2;j++){
    const strand=hair[j]
    strand.rotation.z=(j?1:-1)*(.018+.013*sin(now*1.92+j))+.01*cos(now*2.78+j)
    strand.rotation.x=-.114*reading+.023*sin(now*1.89+j)-.093*nod
    strand.rotation.y=-attention*.14+sin(now*1.44+j)*.017
  }
  if(crest){crest.rotation.x=.019*sin(2.24*now)+.051*nod;crest.rotation.z=.019*cos(2.13*now)}
  const blink=(t+shift+.27)%blinkPeriod
  const close=blink<.116||(id===1||id===4)&&blink>.253&&blink<.352||nod>.94||respond>.28&&respond<.56
  shut.visible=close;eye.visible=!close
  for(const p of pupils){
    p.position.x=.00225*(mode*q.x+side*point+attention)+.0007*sin(now*5.36)
    p.position.y=-.0015*reading-.001*q.y*mode+.00043*sin(now*2.1)
  }
  const syllable=(eventT*profile.tempo*4.06+.16*sin(2.7*eventT))%1
  mouth.visible=speaking&&syllable>.12&&syllable<.76&&eventT%1.88<1.53||engaged&&respond<.88
  smile.visible=!mouth.visible
  emote=approach(emote,hand,7.7)
  const active=manual?action===0:ready&&!speaking&&!engaged
  typing=approach(typing,active?reading*(.5+.5*ease(.58+.9*sin(1.69*now))):0,8)
  for(let j=0;j<2;j++){
    const [shoulder,elbow,wrist,fingers]=arms[j]
    const dir=j?1:-1
    const key=typing*(.5+.5*sin(now*18.6+j*4.4+.4*sin(now*4.72)))
    const main=j===profile.hand
    const secondary=id===0?.34:id===1?.54:id===4?.23:.08
    const lift=emote*(main?extent:secondary)
    const beat=sin(now*3.34+shift)
    shoulder.rotation.z=dir*(lift*(id===4?.48:.64)+.033*key)
    shoulder.rotation.x=-lift*(id===1?.36:.23)+.01*key-.012*reading
    elbow.rotation.x=-lift*(.97+.16*beat+(id===4?.21:0))+.019*key-.034*reading
    elbow.rotation.y=dir*lift*(id===3?.98:id===5?.53:.72)+.025*reading*sin(now*5.91+j)
    wrist.rotation.z=dir*lift*(.71+.23*beat+(id===5?.31:0))
    wrist.rotation.x=-.084+.084*key+(.12+.115*cos(4.08*now))*lift
    fingers.rotation.x=-.14+.27*key-(.16+.095*beat)*lift
    if(lift<.08&&!(cue.motion?.stand>0)){
      tip.set(0,-.041,.072)
      group.worldToLocal(fingers.localToWorld(tip))
      const plane=.8355+.011*(1-key)-.001*key
      elbow.rotation.x+=max(-.115,min(.115,(tip.y-plane)/.38))
    }
  }
  const show=inspect&&(manual?action===1:talking||id===2&&cue.seconds>=23&&cue.seconds<32||cue.hero&&id!==2)
  return {show,emote}
 }
}
