// Synthetic mechanism fixture only: a true recursive program, not precomputed
// frames, not a production template and not a commercial model quality test.
export const programQaPrompt="请生成一个可交互的教学画布，用按钮和滑块调整谢尔宾斯基三角形递归层数（0–3层）。无需读取简历或调用外部工具。";
export const programQaDraft={
  kind:"program",runtime:"quickjs-ui-v1",title:"谢尔宾斯基三角形 · 递归观察",
  subtitle:"虚构教学演示 · 程序在 Host 隔离运行时中计算图形",
  initialStateJson:'{"level":0}',
  source:`({state,event})=>{
    let level=state.level;
    if(event.type==="press"&&event.target==="next")level=Math.min(3,level+1);
    if(event.type==="press"&&event.target==="reset"||event.type==="reset")level=0;
    if(event.type==="input"&&event.target==="depth")level=Math.max(0,Math.min(3,Math.round(event.value)));
    const triangles=[];
    const midpoint=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];
    function split(a,b,c,n){
      if(n===0){triangles.push([a,b,c]);return;}
      const ab=midpoint(a,b),ac=midpoint(a,c),bc=midpoint(b,c);
      split(a,ab,ac,n-1);split(ab,b,bc,n-1);split(ac,bc,c,n-1);
    }
    split([50,8],[8,88],[92,88],level);
    return {state:{level},view:{root:"root",nodes:[
      {id:"root",kind:"stack",direction:"column",children:["heading","stats","canvas","controls","caption"]},
      {id:"heading",kind:"text",variant:"heading",text:"每一层都保留三个子三角形"},
      {id:"stats",kind:"grid",columns:2,children:["level","count"]},
      {id:"level",kind:"metric",label:"递归层数",value:String(level)},
      {id:"count",kind:"metric",label:"三角形数量",value:String(triangles.length)},
      {id:"canvas",kind:"scene",label:"谢尔宾斯基分形"},
      {id:"controls",kind:"stack",direction:"column",children:["depth","actions"]},
      {id:"depth",kind:"slider",label:"递归层数",min:0,max:3,step:1,value:level},
      {id:"actions",kind:"stack",direction:"row",children:["next","reset"]},
      {id:"next",kind:"button",label:"下一层",tone:"accent",disabled:level===3},
      {id:"reset",kind:"button",label:"重置",disabled:level===0},
      {id:"caption",kind:"text",variant:"caption",text:"每次操作在隔离 Host 运行纯计算，图形来自重新生成的有限绘图指令。"}
    ]},draw:[{sceneId:"canvas",viewBox:[0,0,100,96],commands:triangles.map((points,i)=>({kind:"polygon",id:"tri-"+i,points,fill:"#16a34a",stroke:"#15803d"}))}]};
  }`
};
