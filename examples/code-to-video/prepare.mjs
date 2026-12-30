// Rebuild the historical v0.7 workspace from portable sources and pinned dependencies.
import { readFileSync as read, writeFileSync as write, copyFileSync as copy, mkdirSync, cpSync } from 'node:fs';
import path from 'node:path';
import { prepareRuntimeFiles } from '../../dist-electron/electron/renderers/template-compiler.js';

const repo = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] || 'work/frameskiff-v07');
mkdirSync(path.dirname(out), { recursive: true });
mkdirSync(out); // Refuse to overwrite a previously edited workspace.
for (const file of ['project.json', 'timeline.json', 'scene.js', 'styles.css', 'assets']) {
  cpSync(path.join(import.meta.dirname, file), path.join(out, file), { recursive: true });
}
await prepareRuntimeFiles(out);
process.chdir(out);
const timeline = JSON.stringify(JSON.parse(read('timeline.json', 'utf8'))).replaceAll('<', '\\u003c');
const html = read(path.join(import.meta.dirname, 'index.html'), 'utf8');
write('index.html', html.replace('/* TIMELINE */', () => timeline));

const dir='assets/',font=dir+'fonts/';
mkdirSync(font,{recursive:true});
const libs=path.join(repo, 'node_modules', '@fontsource-variable') + '/';
const chars=Array.from(read('index.html','utf8')+read('scene.js','utf8')).map(x=>x.codePointAt(0));
let css='';
for(const family of ['noto-sans-sc','manrope']){
 const src=libs+family+'/';
 copy(src+'LICENSE',font+family+'-LICENSE.txt');
 for(const [rule] of read(src+'wght.css','utf8').matchAll(/@font-face\s*\{[^}]+\}/g)){
  const file=rule.match(/files\/(.+?\.woff2)/)[1];
  const ranges=rule.match(/unicode-range: (.+?);/)[1].split(',');
  if(family==='manrope'?!file.includes('-latin-'):!ranges.some(r=>{
   const [lo,hi]=r.trim().slice(2).split('-').map(h=>parseInt(h,16));
   return chars.some(c=>c>255 && c>=lo && c<=(hi??lo));
  }))continue;
  copy(src+'files/'+file,font+file);
  css+=rule.replace('./files/','./assets/fonts/').replace('swap','block')+'\n';
 }
}
write('fonts.css',css);
copy(path.join(repo,'build/icon.svg'),dir+'icon.svg');
// Sample the conformed master waveform for the two audio displays.
const wav=read(dir+'narration.wav'), pcm=wav.subarray(wav.indexOf('data')+8);
const env=Array.from({length:245},(_,j)=>{
 let power=0;
 for(let i=0;i<620;i++)power+=Math.abs(pcm.readInt16LE((j*620+i)*2))/32768;
 return +(power/620).toFixed(5);
});
write(dir+'wave.js','window.wave = '+JSON.stringify(env)+';\n');
// Layered parallax topography for the filmstrip. Shared geometry with the hybrid node.
const {sin,cos,round,exp}=Math;
const fmt=n=>+n.toFixed(1);
for(let f=0;f<8;f++){
 const sx=360-f*24,sy=97+f*3;
 let svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 288"><defs>'+
 '<linearGradient id="sky" x2=".17" y2="1"><stop stop-color="#071834"/><stop offset=".33" stop-color="#116c91"/><stop offset=".62" stop-color="#64dce4"/><stop offset="1" stop-color="#b7ffe3"/></linearGradient>'+
 '<radialGradient id="aura"><stop stop-color="#faffc0"/><stop offset=".16" stop-color="#d8ffb6" stop-opacity=".87"/><stop offset=".64" stop-color="#5dffbb" stop-opacity=".18"/><stop offset="1" stop-color="#46c3fe" stop-opacity="0"/></radialGradient>';
 const colors=[['#6ccecb','#c6ffc6'],['#389eb1','#69bec9'],['#237692','#3d9ca9'],['#175072','#367f97'],['#092c53','#196177'],['#07172d','#0f384c'],['#030814','#071a26']];
 colors.forEach(([a,b],k)=>svg+='<linearGradient id="c'+k+'" x2=".22" y2="1"><stop stop-color="'+a+'"/><stop offset="1" stop-color="'+b+'"/></linearGradient>');
 svg+='</defs><path d="M0 0H512V288H0Z" fill="url(#sky)"/><circle cx="'+sx+'" cy="'+sy+'" r="216" fill="url(#aura)"/><circle cx="'+sx+'" cy="'+sy+'" r="32" fill="#fbffdd"/>';
 for(let j=0;j<40;j++)svg+='<circle cx="'+((j*159.25+132-f*2)%512)+'" cy="'+((j*51.475+9)%86)+'" r="'+(j%3===0?1:.5)+'" fill="#e8faff" opacity=".58"/>';
 for(let l=0;l<7;l++){
  const heights=[];
  for(let x=-4;x<=516;x++){
    const t=x+f*(16+l*5)+l*911;
    let h=136+18*l + 24*sin(t*.015+l)+11*cos(t*.031)+7*sin(t*.044)+3*sin(t*.106)+2*sin(t*.23)+1.2*sin(t*.61)+sin(t*.97)+sin(t*2.3)*.7;
    h-= (l===2?85:38)*exp(-(((t%765-225)/83)**2));
    h+=l*.027*(x-256)*((l%2)*2-1);
    heights.push(fmt(h));
  }
  const p=heights.map((v,i)=>(i?'L':'M')+(i-4)+' '+v).join('');
  svg+='<path d="'+p+'V300H-4Z" fill="url(#c'+l+')" stroke="'+(l<4?'#caffed':'#4c8e94')+'" stroke-opacity=".5" stroke-width=".75"/>';
  if(l===2||l===3)for(let j=1;j<519;j+=2){
   const h=heights[j],u=heights[j+1];
   if(h>u)svg+='<path d="M'+(j-4)+' '+h+'l-12 '+fmt(3+(h-u)*6)+' 15 -'+fmt(4+(h-u)*6)+'Z" fill="#d5fff5" opacity=".19"/>';
  }
 }
 write(dir+'ridge-'+f+'.svg',svg+'</svg>');
}
console.log('FrameSkiff v0.7 workspace', out);
