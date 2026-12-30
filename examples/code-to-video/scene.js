(() => {
  'use strict';
  const doc = window.__VOXWEAVE_TIMELINE__;
  const $ = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const make = (length, fn) => Array.from({length}, (_,i)=>fn(i)).join('');
  const clock = window.VOXWEAVE = {
    timeline:doc, durationSec:doc.durationSec,
    atScene(index) {return doc.scenes[index]},
    // Keep phrase matching continuous across cue boundaries, including English.
    atWord(key,index) {
      const words=(index===undefined?doc.cues:this.atScene(index).cues).flatMap(c=>c.words);
      const text=words.map(w=>w.text).join('');
      const pos=text.indexOf(key.replace(/\s/g,''));
      if(pos<0)throw Error('Missing word '+key);
      let n=0;
      return words.find(w=>(n+=w.text.length)>pos).startSec;
    }
  };
  const tl=window.__timelines['voxweave-main']=gsap.timeline({paused:true});
  const cc=window.__timelines['voxweave-captions']=gsap.timeline({paused:true});
  const duration=clock.durationSec;
  const cuts=all('.act');
  const [a,b,c,d,e]=cuts.map((el,i)=>{
    const scene=VOXWEAVE.atScene(i);
    tl.set(el,{display:'block',visibility:'visible'},scene.startSec);
    if(i<4)tl.set(el,{display:'none'},scene.endSec);
    return scene.startSec;
  });
  function land(el,t,from,dur=.32,ease='power3.out'){
    tl.fromTo(el,from,{...Object.fromEntries(Object.keys(from).map(k=>[k,['opacity','scale','autoAlpha','scaleX','scaleY'].includes(k)?1:0])),duration:dur,ease},t);
  }
  function ping(el,t,scale=1.055){
    tl.to(el,{scale,duration:.085,ease:'power2.out'},t)
      .to(el,{scale:1,duration:.215,ease:'power3.out'},t+.085);
  }
  const wave=window.wave, max=Math.max(...wave);
  function bars(el,n) {
    $(el).innerHTML=make(n,i=>'<b style="height:'+Math.round(8+54*Math.pow(wave[(i*3+10)%wave.length]/max,.65))+'px"></b>');
  }
  // 01. The audio trace comes from the exported edit.
  $('.film').innerHTML=make(6,i=>'<i style="background-image:url(./assets/ridge-'+(i+1)+'.svg)"></i>');
  $('.ruler').innerHTML=make(6,i=>'<span>00:0'+i+':00</span>');
  $('#soundline').innerHTML='<path d="'+make(241,i=>{
    const h=+(2+62*Math.pow(wave[i]/max,.62)).toFixed(2);
    return 'M'+(15+i*6)+' '+(74-h)+'v'+(2*h);
  })+'"/>';
  const split=VOXWEAVE.atWord('为什么'),off=VOXWEAVE.atWord('错位'),burn=VOXWEAVE.atWord('狂烧');
  tl.fromTo('.tracks',{scale:1.058},{scale:1,duration:.47,ease:'power3.out'},a);
  tl.fromTo('.picture',{x:-68},{x:0,duration:.39,ease:'power3.out'},a);
  tl.fromTo('.sound',{x:68},{x:0,duration:.45,ease:'power3.out'},a);
  tl.fromTo('.error',{scale:.88},{scale:1,stagger:.043,duration:.26,ease:'back.out(2)'},a);
  tl.to('.picture .head',{x:256,ease:'none',duration:b},a);
  tl.to('.sound .head',{x:220,ease:'none',duration:b},a);
  function glitch(selector,start,dir) {
    [24,-17,10,-5,0].forEach((v,i)=>tl.set(selector,{x:v*dir,y:(i%2?-.32:.32)*v},start+i*.037));
  }
  [VOXWEAVE.atWord('AI'),VOXWEAVE.atWord('视频')].forEach(t=>{glitch('.e1',t,1);glitch('.e2',t,-1)});
  tl.fromTo('.splice',{autoAlpha:0,scaleX:0},{autoAlpha:1,scaleX:1,duration:.08},split-.07)
    .to('.splice',{autoAlpha:0,duration:.092},split+.01);
  tl.to('.picture',{x:-82,y:-153,duration:.27,ease:'expo.out'},split)
    .to('.sound',{x:82,y:138,duration:.27,ease:'expo.out'},split)
    .to('.e1',{left:195,top:261,rotation:-4,duration:.25,ease:'power3.out'},split)
    .to('.e2',{right:189,top:631,rotation:4,duration:.25,ease:'power3.out'},split);
  tl.fromTo('.question',{scale:.68,opacity:0,clipPath:'inset(50% 0% 50% 0%)'},
    {scale:1,opacity:1,clipPath:'inset(0% 0% 0% 0%)',duration:.26,ease:'expo.out'},split);
  glitch('.e1',off,1);glitch('.e2',burn,-1);
  ping('.e1',VOXWEAVE.atWord('音画'),1.09);ping('.e2',VOXWEAVE.atWord('Token'),1.1);
  tl.to('.question',{scale:1.028,duration:.75,ease:'power3.out'},off);
  tl.to('#hook',{scale:1.09,duration:.155,ease:'power3.in'},b-.155);
  // 02. Numeric text is a property setter so seek(..., true) and playback agree.
  const meter={v:0,get amount(){return this.v},set amount(v){
    this.v=v;$('.counter strong').textContent=String(v>=90?90:Math.floor(v));
    $('.gauge-fill').style.transform='scaleX('+(v/100)+')';
  }};
  const ninety=VOXWEAVE.atWord('九成');
  tl.fromTo(meter,{amount:0},{amount:90,duration:ninety-b,ease:'power1.out'},b);
  land('.measure',b,{x:-52,scale:.94},.32);
  tl.to('.orbital',{scale:1.085,duration:c-b,ease:'none'},b);
  ping('.measure',ninety,1.055);
  bars('.services .bars',21);
  const features=all('.services article');
  features.forEach((item,i)=>{
    const when=VOXWEAVE.atWord(['本地配音','毫秒','稳定'][i],1);
    tl.fromTo(item,{opacity:.24,x:54,scale:.98},{opacity:1,x:0,scale:1,duration:.29,ease:'back.out(1.45)'},when);
    tl.fromTo(item,{borderColor:'#6beaff'},{borderColor:'#41516a',duration:.58},when);
    land(item.querySelector('.glyph'),when,{scale:.44},.4,'back.out(1.56)');
  });
  tl.to('.services .bars b',{scaleY:.3,stagger:.021,repeat:3,yoyo:true,duration:.33},VOXWEAVE.atWord('配音'));
  tl.fromTo('.slices i',{x:-62},{x:60,duration:1.32,ease:'power1.inOut'},VOXWEAVE.atWord('词轨'));
  ping('.services article:last-child .glyph',VOXWEAVE.atWord('导出'),1.14);
  tl.to('.measure',{x:-55,duration:.17,ease:'power2.in'},c-.17);
  tl.to('.services',{x:55,duration:.17,ease:'power2.in'},c-.17);
  // 03. Terminal typing uses real monospace advances measured before capture.
  const review=VOXWEAVE.atWord('看图审片'),snap=VOXWEAVE.atWord('自动'),render=VOXWEAVE.atWord('一键');
  const timings=[VOXWEAVE.atWord('四行'),VOXWEAVE.atWord('再自由'),snap,render];
  land('.console',c,{y:65,scale:.96},.3);
  const cursor=$('.cursor');
  const canvas=document.createElement('canvas').getContext('2d');canvas.font='35px "Cascadia Mono",Consolas,monospace';
  const em=canvas.measureText('M').width-.8;
  const status=['ready','timeline.json','scene.js','contact-sheet.png','film.mp4'];
  const step={get line(){return this.n||0},set line(v){
    this.n=v;const n=Math.round(v);$('.console-foot strong').textContent=status[n];
    $('.console-foot em').textContent=['00 / 04','22.00 s','HTML + GSAP','2 × 2','1920 × 1080   30 FPS'][n];
  }};
  tl.set(step,{line:0},c);
  tl.set(cursor,{x:41},c);
  all('.lines p').forEach((p,i)=>{
    const t=timings[i],time=[.612,.756,.475,.35][i];
    const code=p.querySelector('code'),n=code.textContent.length;
    const ease='steps('+n+')';
    tl.fromTo(p,{opacity:0},{opacity:1,duration:.03},t);
    tl.fromTo(code,{clipPath:'inset(0px 100% 0px 0px)'},{clipPath:'inset(0px 0% 0px 0px)',duration:time,ease},t);
    tl.set(cursor,{x:45,y:i*79},t).to(cursor,{x:48+n*em,ease,duration:time},t);
    tl.set(step,{line:i+1},t+time);
  });
  tl.to(cursor,{opacity:0,duration:.04},VOXWEAVE.atWord('出片')+.1);
  tl.to('.console',{scale:.795,x:-162,duration:.39,ease:'power3.inOut'},review-.29);
  tl.fromTo('.review',{x:100,scale:.88,rotation:4,opacity:0},{x:0,scale:1,rotation:0,opacity:1,duration:.31,ease:'power3.out'},review);
  tl.fromTo('.cells i',{scale:.87,opacity:0},{scale:1,opacity:1,stagger:.04,duration:.2,ease:'power2.out'},review+.03);
  tl.to('.console,.review',{y:-30,duration:.124,ease:'power2.in'},d-.124);
  // 04. Draw normalized links, then send light along each path.
  const nodes=all('.rig article');
  $('.wires').innerHTML=make(3,i=>{
    const x=335+455*i;
    const path='M'+x+' 180h120';
    return '<path class="rail" pathLength="1" d="'+path+'"/><path class="lead" pathLength="1" d="'+path+'"/>'+
      '<g class="signal"><circle cx="'+x+'" cy="180" r="21" fill="#56e3ff16"/><circle cx="'+x+'" cy="180" r="13" fill="#56e3ff45"/><circle cx="'+x+'" cy="180" r="7" fill="#cefeff"/></g>';
  });
  bars('.voice',10);
  const timings4=[d,VOXWEAVE.atWord('本地',3),VOXWEAVE.atWord('CPU'),VOXWEAVE.atWord('运行')];
  nodes.forEach((node,i)=>{
    const when=timings4[i];
    tl.fromTo(node,{scale:.93,y:24,opacity:.27},{scale:1,y:0,opacity:1,duration:.29,ease:'back.out(1.38)'},when);
    if(!i)return;
    const path=all('.lead')[i-1],dot=all('.signal')[i-1];
    tl.fromTo(path,{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:.265,ease:'power2.inOut'},when-.265);
    tl.fromTo(dot,{x:0,opacity:0},{x:120,opacity:1,duration:.71,repeat:3,repeatDelay:.052,ease:'none'},when-.18)
      .to(dot,{opacity:0,duration:.08},when+2.86);
  });
  tl.fromTo('.sync i',{x:-43},{x:97,duration:1.43,ease:'power1.inOut'},timings4[1]);
  tl.to('.voice b',{scaleY:.35,duration:.34,stagger:.02,repeat:5,yoyo:true},d+.08);
  land('.processor',VOXWEAVE.atWord('CPU'),{y:27,opacity:0},.27);
  land('.processor b',VOXWEAVE.atWord('零显卡'),{scale:.72,opacity:0},.25,'back.out(1.8)');
  ping('.photo',VOXWEAVE.atWord('实拍'),1.19);
  ping('.mp4',VOXWEAVE.atWord('混合'),1.16);
  tl.to('.rig',{scale:1.045,duration:.12,ease:'power2.in'},e-.12);
  // 05. The project icon resolves into the brand lockup.
  $('.orbits').innerHTML=make(4,i=>'<i style="transform:rotate(-13deg) scale('+(1+i*.26)+')"><b style="left:20%;top:22px"></b><b style="right:20%;bottom:22px"></b></i>');
  land('.mark',e,{scale:.63,y:105},.44,'back.out(1.55)');
  tl.fromTo('.orbits',{scale:.48,opacity:0},{scale:1,opacity:.76,duration:1.26,ease:'power3.out'},e);
  tl.to('.orbits',{rotation:8,duration:duration-e,ease:'power1.inOut'},e);
  tl.fromTo('.halo',{scale:.5},{scale:1.18,duration:2.44,yoyo:true,repeat:1,ease:'sine.inOut'},e);
  land('.wordmark',e+.07,{y:38,opacity:0},.39);
  land('#brand h2',VOXWEAVE.atWord('这条片'),{y:26,opacity:0},.31);
  tl.fromTo('#brand h2 span',{color:'#e5ebf6'},{color:'#d9ff69',duration:.105},VOXWEAVE.atWord('AI Agent'));
  tl.fromTo('.mark i',{xPercent:-120},{xPercent:120,duration:.69,ease:'power2.inOut'},VOXWEAVE.atWord('调用'));
  land('footer',VOXWEAVE.atWord('Agent'),{y:15,opacity:0},.35);
  tl.to('footer b',{color:'#d9ff69',duration:.12},VOXWEAVE.atWord('开源'));
  ping('.mark',VOXWEAVE.atWord('帧舟开源'),1.048);
  [b,c,d,e].forEach(t=>{
    tl.fromTo('.cut',{xPercent:-86,autoAlpha:0},{xPercent:0,autoAlpha:.32,duration:.09,ease:'power2.in'},t-.09)
      .to('.cut',{xPercent:86,autoAlpha:0,duration:.12,ease:'power2.out'},t);
  });
  // Separate, seekable word track. Never change character widths mid-cue.
  for(const cue of doc.cues){
    const row=document.createElement('p');row.className='caption';
    $('#caption-layer').append(row);
    let rest=cue.text;
    for(const w of cue.words){
      const span=document.createElement('span');
      const end=rest.indexOf(w.text)+w.text.length;
      span.textContent=rest.slice(0,end).replaceAll(' ','\u00a0');
      rest=rest.slice(end);
      row.append(span);
      cc.set(span,{color:'#d9ff69'},w.startSec);
      cc.set(span,{color:'#dae0ee'},w.endSec);
    }
    row.append(rest);
    cc.set(row,{autoAlpha:1},cue.startSec);
    cc.set(row,{autoAlpha:0},cue.endSec);
  }
  tl.set({},{},duration);cc.set({},{},duration);
})();
