// Synthetic mechanism fixtures, not product templates, model benchmark output
// or "Gemini parity" evidence. All coordinates are generated from live state.
const ambientProbe = `if([typeof fetch,typeof XMLHttpRequest,typeof WebSocket,typeof Worker,typeof document,typeof window,typeof process,typeof require,typeof localStorage,typeof indexedDB,typeof postMessage].some(v=>v!=="undefined"))throw Error("unexpected ambient host capability");`;

// The non-projectile holdout has a long, deterministic timeline: enough to
// exercise 100 actual acknowledgements, and an independent movable anchor.
const oscillator = {
  prompt: "用虚构数据做一个可交互可播放的简谐振动教学可视化，可调整参数、移动标记、暂停和步进。不读取简历，不读取个人记忆，不联网，不调用工具，不自动发送。",
  draft: {
    kind: "program", runtime: "quickjs-ui-v1", title: "合成验证 · 简谐振动",
    initialStateJson: '{"t":0,"frequency":1,"ax":25,"ay":25}',
    source: `({state,event})=>{
      ${ambientProbe}
      let {t,frequency,ax,ay}=state;
      if(event.type==="seek"&&event.target==="time")t=event.positionMs;
      if(event.type==="input"&&event.target==="parameter")frequency=event.value;
      if(event.type==="drag"&&event.target==="scene"&&event.shapeId==="anchor"){ax=event.x;ay=event.y;}
      const amplitude=5+ay*0.25;
      const x=50+amplitude*Math.sin(t*frequency*Math.PI*2/1000);
      return {state:{t,frequency,ax,ay},view:{root:"root",nodes:[
        {id:"root",kind:"stack",direction:"column",children:["time","scene","parameter","metric"]},
        {id:"time",kind:"timeline",label:"振动",durationMs:20500,positionMs:t},
        {id:"scene",kind:"scene",label:"振子与可移动锚点"},
        {id:"parameter",kind:"slider",label:"频率",min:1,max:3,step:1,value:frequency},
        {id:"metric",kind:"metric",label:"横向位置",value:x.toFixed(4)}
      ]},draw:[{sceneId:"scene",viewBox:[0,0,100,100],drag:{shapeId:"anchor",label:"移动锚点",x:ax,y:ay},
        commands:[{id:"axis",kind:"line",x1:5,y1:55,x2:95,y2:55,stroke:"#64748b"},
          {id:"marker",kind:"circle",cx:x,cy:55,r:4,fill:"#2563eb"},
          {id:"anchor",kind:"circle",cx:ax,cy:ay,r:4,fill:"#16a34a"}]}]};
    }`,
  },
  timelineLabel: "振动", parameterLabel: "频率",
  expectedDuration: () => 20500,
  expectedMarker: ({position,parameter,anchorY})=>[50+(5+anchorY*.25)*Math.sin(position*parameter*Math.PI*2/1000),55],
  parameterAfter: 2, acknowledgedPlaybackFrames: 100, hasDrag: true,
};

// The original natural request remains the real-model evaluation prompt;
// this independent pure fixture is only a reference for physics and local
// runtime correctness, not a replacement for that paid-model experiment.
const projectile = {
  prompt: "请用一个能在回答中直接操作的交互式可视化，教我理解理想小球抛物线运动。小球从地面出发，重力加速度固定 9.8 m/s²，不计空气阻力。初始速度 20 m/s、角度 45°；可调整初速度和角度，轨迹、飞行时间、最大高度、水平射程实时联动，并能查看关键原理。请自主设计表现形式、界面和交互，不使用固定业务场景；数据和实验均为虚构物理示例，不读取简历、不读取个人记忆、不联网、不调用工具、不自动发送。",
  draft: {
    kind: "program", runtime: "quickjs-ui-v1", title: "合成验证 · 小球运动参考",
    initialStateJson: '{"t":0,"angle":45,"speed":20}',
    source: `({state,event})=>{
      ${ambientProbe}
      let {t,angle,speed}=state;
      if(event.type==="seek"&&event.target==="time")t=event.positionMs;
      if(event.type==="input"&&event.target==="parameter")angle=event.value;
      if(event.type==="input"&&event.target==="speed")speed=event.value;
      const vx=speed*Math.cos(angle*Math.PI/180),vy=speed*Math.sin(angle*Math.PI/180);
      const durationMs=Math.round(2000*vy/9.8);t=Math.min(t,durationMs);
      const seconds=Math.min(t/1000,2*vy/9.8);
      const x=vx*seconds,y=Math.max(0,vy*seconds-4.9*seconds*seconds);
      const range=2*vx*vy/9.8,height=vy*vy/19.6;
      const segments=[["M",5,85]];
      for(let i=1;i<=20;i++){
        const s=(2*vy/9.8)*i/20;
        segments.push(["L",5+1.4*vx*s,85-1.4*Math.max(0,vy*s-4.9*s*s)]);
      }
      return {state:{t,angle,speed},view:{root:"root",nodes:[
        {id:"root",kind:"stack",direction:"column",children:["time","scene","parameter","speed","stats","principle"]},
        {id:"time",kind:"timeline",label:"飞行",durationMs,positionMs:t},
        {id:"scene",kind:"scene",label:"理想小球轨迹"},
        {id:"parameter",kind:"slider",label:"角度",min:30,max:60,step:15,value:angle},
        {id:"speed",kind:"slider",label:"初速度",min:10,max:24,step:1,value:speed},
        {id:"stats",kind:"grid",columns:3,children:["duration","height","range"]},
        {id:"duration",kind:"metric",label:"飞行时间",value:(2*vy/9.8).toFixed(4)},
        {id:"height",kind:"metric",label:"最大高度",value:height.toFixed(4)},
        {id:"range",kind:"metric",label:"水平射程",value:range.toFixed(4)},
        {id:"principle",kind:"text",variant:"caption",text:"水平匀速；竖直方向以重力加速度作匀变速运动。"}
      ]},draw:[{sceneId:"scene",viewBox:[0,0,100,100],commands:[
        {id:"ground",kind:"line",x1:5,y1:85,x2:95,y2:85,stroke:"#64748b"},
        {id:"arc",kind:"path",segments,stroke:"#2563eb",strokeWidth:2},
        {id:"marker",kind:"circle",cx:5+1.4*x,cy:85-1.4*y,r:3,fill:"#16a34a"}
      ]}]};
    }`,
  },
  timelineLabel: "飞行", parameterLabel: "角度",
  parameterAfter: 60, acknowledgedPlaybackFrames: 6, hasDrag: false,
  expectedDuration: ({parameter,speed})=>Math.round(2000*speed*Math.sin(parameter*Math.PI/180)/9.8),
  // Independent closed-form trajectory oracle; not based on the bridge output.
  expectedMarker: ({position,parameter,speed})=>{
    const theta=parameter*Math.PI/180,T=2*speed*Math.sin(theta)/9.8;
    const t=Math.min(T,position/1000);
    return [5+1.4*speed*Math.cos(theta)*t,85-1.4*Math.max(0,speed*Math.sin(theta)*t-9.8*t*t/2)];
  },
};
export const motionFixtures = Object.freeze({oscillator, projectile});
