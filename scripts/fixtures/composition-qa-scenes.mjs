/** Synthetic UI acceptance documents only. No production prompt or model policy
 * imports this file. Two independent arbitrary trees use the same renderer. */
export const compositionQaScenes=[
  {
    prompt:"请用虚构数据制作一个可交互的上下文教学步进图。仅演示本地操作，勿读取简历或外部资料。",
    block:{
      kind:"composition",title:"上下文窗口 · 教学步进",subtitle:"虚构演示 · 每轮写入 10k，达到阈值后压缩到 40k",
      root:"root",inputs:[
        {id:"step",label:"轮次",min:0,max:8,step:1,defaultValue:0},
        {id:"used",label:"占用",min:20,max:100,step:10,defaultValue:20},
        {id:"threshold",label:"压缩阈值",min:60,max:100,step:10,defaultValue:80,unit:"k"},
      ],nodes:[
        {id:"root",kind:"stack",gap:"md",children:["header","metrics","detail","actions","note"]},
        {id:"header",kind:"stack",direction:"row",align:"center",justify:"between",children:["heading","badge"]},
        {id:"heading",kind:"heading",text:"窗口状态",level:2},{id:"badge",kind:"badge",text:"本地推演",tone:"success"},
        {id:"metrics",kind:"grid",columns:3,gap:"xs",children:["turnMetric","usedMetric","freeMetric"]},
        {id:"turnMetric",kind:"metric",label:"当前轮次",formula:"step"},
        {id:"usedMetric",kind:"metric",label:"窗口占用",formula:"used",unit:"k"},
        {id:"freeMetric",kind:"metric",label:"剩余空间",formula:"100-used",unit:"k"},
        {id:"detail",kind:"grid",columns:2,columnWidths:[2,1],align:"center",children:["scene","threshold"]},
        {id:"scene",kind:"scene",title:"Token 分布",viewBox:[0,0,100,48],height:220,background:"surface",shapes:[
          {id:"track",kind:"rect",x:5,y:15,width:90,height:12,tone:"neutral",fill:"subtle",stroke:"muted",cornerRadius:2},
          {id:"usedBar",kind:"rect",x:5,y:15,width:"used*0.9",height:12,fill:"solid",fillTone:"success",stroke:"none",cornerRadius:2},
          {id:"target",kind:"line",x1:"5+threshold*0.9",y1:8,x2:"5+threshold*0.9",y2:32,stroke:"strong",strokeTone:"warning",strokeWidth:0.7,dash:"dashed"},
          {id:"status",kind:"text",x:5,y:9,text:"占用",value:"used",unit:"k",fillTone:"success",textSize:3.2,weight:"semibold"},
          {id:"limit",kind:"text",x:50,y:42,text:"压缩阈值",value:"threshold",unit:"k",fillTone:"warning",textSize:3.2,weight:"medium"}
        ]},
        {id:"threshold",kind:"slider",input:"threshold"},
        {id:"actions",kind:"stack",direction:"row",gap:"xs",children:["advance","reset"]},
        {id:"advance",kind:"localButton",label:"下一轮",updates:[{input:"step",formula:"step+1"},{input:"used",formula:"choose(gte(used+10,threshold),40,used+10)"}]},
        {id:"reset",kind:"localButton",label:"重置演示",updates:[{input:"step",formula:"0"},{input:"used",formula:"20"}]},
        {id:"note",kind:"text",variant:"caption",text:"每一步从同一上一轮状态计算，不向服务器提交任何操作。"}
      ]
    },
    click:"下一轮",metric:"turnMetric",before:"0",after:"1",shape:"usedBar",attribute:"width",shapeBefore:"18",shapeAfter:"27",
  },
  {
    prompt:"请用另一组虚构数据制作交互预算体验，显示费用、余额和不同组成。不使用真实财务信息或任何外部工具。",
    block:{
      kind:"composition",title:"预算体验 · 方案对照",subtitle:"示例费用与算术演示，不代表实际预算",
      root:"root",inputs:[
        {id:"qty",label:"学习资源数量",min:1,max:8,step:1,defaultValue:2},
        {id:"travel",label:"交通预留",min:20,max:80,step:10,defaultValue:30},
      ],nodes:[
        {id:"root",kind:"grid",columns:2,columnWidths:[3,2],gap:"md",children:["heading","badge","scene","metrics","controls","chart","divider","note"]},
        {id:"heading",kind:"heading",text:"分配预算",level:1},{id:"badge",kind:"badge",text:"总额 ¥300",tone:"info"},
        {id:"scene",kind:"scene",title:"支出构成",viewBox:[0,0,100,60],height:240,background:"none",shapes:[
          {id:"base",kind:"rect",x:5,y:16,width:90,height:15,fill:"subtle",fillTone:"neutral",stroke:"muted",cornerRadius:2},
          {id:"books",kind:"rect",x:5,y:16,width:"qty*20*0.3",height:15,fill:"solid",fillTone:"accent",stroke:"none",cornerRadius:1},
          {id:"travelBar",kind:"rect",x:"5+qty*6",y:16,width:"travel*0.3",height:15,fill:"solid",fillTone:"warning",stroke:"none",cornerRadius:1},
          {id:"spentText",kind:"text",x:5,y:10,text:"支出 ¥",value:"qty*20+travel",fillTone:"accent",textSize:4,weight:"bold"},
          {id:"leftText",kind:"text",x:5,y:45,text:"剩余 ¥",value:"300-qty*20-travel",fillTone:"success",textSize:4,weight:"semibold"},
          {id:"marker",kind:"polygon",points:[[91,9],[97,9],[94,14]],fill:"solid",fillTone:"success",stroke:"none"}
        ]},
        {id:"metrics",kind:"stack",children:["cost","balance"]},
        {id:"cost",kind:"metric",label:"预计支出",formula:"qty*20+travel",unit:"元"},
        {id:"balance",kind:"metric",label:"预算余量",formula:"300-qty*20-travel",unit:"元"},
        {id:"controls",kind:"stack",gap:"xs",children:["qty","travel","add"]},
        {id:"qty",kind:"slider",input:"qty"},{id:"travel",kind:"slider",input:"travel"},
        {id:"add",kind:"localButton",label:"增加一份资源",updates:[{input:"qty",formula:"qty+1"}]},
        {id:"chart",kind:"boundChart",title:"费用对照",chartType:"bar",unit:"元",series:[{name:"假设费用",data:[{label:"资源",formula:"qty*20"},{label:"交通",formula:"travel"},{label:"余量",formula:"300-qty*20-travel"}]}]},
        {id:"divider",kind:"divider",columnSpan:2},
        {id:"note",kind:"text",variant:"muted",columnSpan:2,text:"修改资源数量会同步刷新图形、指标和对照图；这里不会发生真实交易。"}
      ]
    },
    click:"增加一份资源",metric:"cost",before:"70元",after:"90元",shape:"books",attribute:"width",shapeBefore:"12",shapeAfter:"18",
  },
];
