'use strict';
const assert=require('node:assert/strict');
const L=require('../layout.js'), P=require('../project.js');
const clone=o=>JSON.parse(JSON.stringify(o));
let checks=0;
const check=(v,message)=>{assert.ok(v,message);checks++;};
const near=(a,b)=>check(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const area=points=>Math.abs(points.reduce((s,a,i)=>{const b=points[(i+1)%points.length];return s+a[0]*b[1]-b[0]*a[1];},0))/2;
function overlaps(a,b){
  for(const polygon of [a,b])for(let i=0;i<polygon.length;i++){
    const p=polygon[i],q=polygon[(i+1)%polygon.length],axis=[-(q[1]-p[1]),q[0]-p[0]];
    const project=pts=>pts.map(r=>r[0]*axis[0]+r[1]*axis[1]);const aa=project(a),bb=project(b);
    if(Math.max(...aa)<=Math.min(...bb)+1e-5||Math.max(...bb)<=Math.min(...aa)+1e-5)return false;
  }
  return true;
}
function valid(layout,settings){
  const geo=L.geometry(layout,settings);
  for(const points of geo.polygons){
    check(area(points)>0,'positive panel area');
    for(const [x,y]of points)check(Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&x<=L.W&&y>=0&&y<=L.H,'finite coordinates inside the page');
  }
  for(let i=0;i<geo.polygons.length;i++)for(let j=i+1;j<geo.polygons.length;j++)check(!overlaps(geo.polygons[i],geo.polygons[j]),'no polygon overlap');
  return geo;
}
const dialogue=Array.from({length:5},()=>({summary:'두 사람이 대화를 나눈다.',importance:2,aspect:'square',beat:'dialogue'}));
const reveal=clone(dialogue);reveal[4]={summary:'눈앞에서 비밀을 발견한다.',importance:5,aspect:'wide',beat:'reveal'};
const normal=L.auto(dialogue), dramatic=L.auto(reveal);
assert.notDeepEqual(normal.rows,dramatic.rows);checks++;
const geo=valid(dramatic,{});
check(area(geo.polygons[4])>area(geo.polygons[0])*2,'the reveal receives a larger panel');
const right=L.geometry(dramatic,{direction:'rtl'});
geo.polygons.forEach((poly,i)=>poly.forEach(([x,y],j)=>{near(right.polygons[i][j][0],1000-x);near(right.polygons[i][j][1],y);}));

let seed=7023;
const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32;};
for(let n=1;n<=8;n++)for(let trial=0;trial<25;trial++){
  const panels=Array.from({length:n},(_,i)=>({summary:`beat ${i}`,importance:1+Math.floor(rand()*5),aspect:['wide','square','tall'][Math.floor(rand()*3)],beat:['dialogue','pause','action'][Math.floor(rand()*3)]}));
  const layout=L.auto(panels);layout.rows.forEach(r=>r.slant=rand()*36-18);
  const settings={direction:trial%2?'rtl':'ltr',gapX:rand()*50,gapY:rand()*60,margin:12+rand()*88};
  let g=valid(layout,settings);
  for(const h of g.handles){L.resizePair(layout,h,(rand()-.5)*10000,settings.direction);valid(layout,settings);}
  for(let i=0;i<n;i++){
    const b=L.geometry(layout,settings).boxes[i];L.setShare(layout,b.row,b.col,'x',rand());L.setShare(layout,b.row,b.col,'y',rand());valid(layout,settings);
  }
  const normalized=L.normalize(clone(layout),panels);valid(normalized,settings);
  assert.deepEqual(normalized.rows.flatMap(r=>r.panels),panels.map((_,i)=>i));checks++;
}

const isolated=L.isolate(clone(normal),1,dialogue);
check(isolated.rows.some(r=>r.panels.length===1&&r.panels[0]===1),'isolate selected panel');
assert.deepEqual(isolated.rows.flatMap(r=>r.panels),[0,1,2,3,4]);checks++;
const joined=L.joinNext(isolated,0,dialogue);valid(joined,{});
assert.deepEqual(joined.rows.flatMap(r=>r.panels),[0,1,2,3,4]);checks++;
const bad={rows:[{panels:[0,0,2,3,4],height:1,widths:[1,1,1,1,1],slant:0}]};
assert.deepEqual(L.normalize(bad,dialogue).rows.flatMap(r=>r.panels),[0,1,2,3,4]);checks++;

const legacy={schemaVersion:1,story:'원본 스토리',planMinCuts:5,planMaxCuts:7,globals:{base:'original-style',negative:'original-negative',character1:'original-1',character2:'original-2',width:1472,height:832,steps:31,scale:6,model:'nai-diffusion-5-full'},pages:[[...dialogue.map((p,i)=>({...p,character1:'action'+i,character2:'reply'+i,common:'common'+i}))]],pageLayouts:['manga']};
const migrated=P.normalizeProject(legacy);
assert.equal(migrated.story,legacy.story);assert.equal(migrated.globals.base,'original-style');assert.equal(migrated.globals.width,1472);assert.deepEqual(migrated.pages[0][3].actors,[{id:1,tags:'action3',states:[],side:'auto'},{id:2,tags:'reply3',states:[],side:'auto'}]);checks+=4;
assert.deepEqual(migrated.globals.cast,[{id:1,name:'캐릭터 1',kind:'character',look:'original-1',outfit:''},{id:2,name:'캐릭터 2',kind:'character',look:'original-2',outfit:''}]);assert.ok(!('character1' in migrated.globals)&&!('character1' in migrated.pages[0][3])&&!('present1' in migrated.pages[0][3]));checks+=2;
const fakeImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBb8AAAAASUVORK5CYII=';
migrated.pages[0][2].image={image:fakeImage,seed:42,width:1,height:1};migrated.pages[0][2].border=0;migrated.pages[0][2].actors=[migrated.pages[0][2].actors[1]];
const roundtrip=P.normalizeProject(clone(migrated));
assert.deepEqual(roundtrip,migrated);checks++;
const survivor=roundtrip.pages[0][2];roundtrip.pages[0].splice(0,1);roundtrip.layouts[0]=L.auto(roundtrip.pages[0]);roundtrip.settings.direction='ltr';
check(roundtrip.pages[0][1].uid===survivor.uid&&roundtrip.pages[0][1].image.image===fakeImage,'image identity survives deletion and relayout');
assert.throws(()=>P.normalizeProject({pages:[Array(9).fill({})]}));assert.throws(()=>P.safeImage({image:'https://example.com/secret.png'}));checks+=2;
const withSecrets=P.normalizeProject({...legacy,GEMINI_API_KEY:'NOT_A_REAL_KEY',globals:{...legacy.globals,NOVELAI_TOKEN:'NOT_A_REAL_TOKEN'}});
check(!JSON.stringify(withSecrets).includes('NOT_A_REAL'),'import allowlist excludes credentials');
const box={x:20,y:30,w:200,h:100},im={width:100,height:100};
const cover=P.imageRect(im,box,{imageFit:'cover',focusX:50,focusY:50});near(cover.x,20);near(cover.y,-20);near(cover.w,200);near(cover.h,200);
const contain=P.imageRect(im,box,{imageFit:'contain',focusX:50,focusY:50});near(contain.x,70);near(contain.y,30);near(contain.w,100);near(contain.h,100);
// V6.11: each panel is drawn at its own shape, never above 1024×1024 pixels (free for NovelAI Opus), sides 512-1536 in steps of 64
assert.deepEqual([[1000,300],[300,1000],[500,500],[2000,1000],[1000,2000],[1216,832],[832,1216],[3000,100],[100,3000],[1000,1000]].map(([w,h])=>L.resolution({w,h})),
  [[1536,640],[640,1536],[1024,1024],[1408,704],[704,1408],[1216,832],[832,1216],[1536,640],[640,1536],[1024,1024]]);checks++;
for(let w=60;w<=2000;w+=37)for(let h=60;h<=2000;h+=41){const[x,y]=L.resolution({w,h}),want=Math.min(2.4,Math.max(1/2.4,w/h));
  assert.ok(x%64===0&&y%64===0&&x>=512&&y>=512&&x<=1536&&y<=1536&&x*y<=1048576&&x*y>=0.85*1048576,`${w}x${h} -> ${x}x${y}`);
  assert.ok(Math.abs(Math.log(x/y/want))<0.09,`${w}x${h} -> ${x}x${y} keeps the shape`);checks+=2;}
// V5: preserve V4 project data, allow independent tall panels, reposition and resize.
for(let n=1;n<=8;n++)for(const direction of ['ltr','rtl'])for(const preset of ['tall','spotlight']){
  const items=Array.from({length:n},(_,i)=>({...P.emptyPanel(),summary:`frame ${i}`}));
  const free=L.freePreset(items,{margin:32,gapX:16,gapY:20},preset,direction);
  const g=valid(free,{direction});
  check(free.mode==='free'&&free.rects.length===n, 'free template has exact panel count');
  if(n>=5&&preset==='tall')check(free.rects[1].h>free.rects[2].h*1.5, 'real tall panel spans short panels');
  const moved=clone(free);L.moveFree(moved,0,99999,-99999);valid(moved,{direction});
  check(moved.rects[0].x+moved.rects[0].w<=L.W&&moved.rects[0].y===0,'free panel movement clamped');
  const adjusted=clone(free);L.resizeFree(adjusted,0,'se',99999,99999);
  check(adjusted.rects[0].x+adjusted.rects[0].w<=L.W&&adjusted.rects[0].y+adjusted.rects[0].h<=L.H,'free resize bounded');
  const migratedFree=P.normalizeProject({pages:[items],layouts:[free]});
  assert.deepEqual(migratedFree.layouts[0].rects,free.rects);checks++;
  check(migratedFree.schemaVersion===5,'V5 schema');
}
const sampleFree=L.freeFromRows(dramatic,reveal,{margin:32,gapX:16,gapY:20});
check(sampleFree.mode==='free'&&sampleFree.rects.length===reveal.length,'V4 row layout becomes editable free rectangles');
const sampleProject=P.normalizeProject({schemaVersion:4,pages:[reveal],layouts:[dramatic]});
check(sampleProject.layouts[0].rows.length>0,'V4 row layout is preserved upon import');
const zoomed=P.imageRect(im,box,{imageFit:'cover',imageZoom:2,focusX:50,focusY:50});
near(zoomed.w,400);near(zoomed.h,400);near(zoomed.x,-80);
const imageProject=P.normalizeProject({pages:[[{...P.emptyPanel(),imageZoom:2.5,image:{image:fakeImage,width:400,height:400}}]],layouts:[L.freePreset([{}])]});
check(imageProject.pages[0][0].imageZoom===2.5,'image zoom is persisted');
assert.deepEqual(P.normalizeProject(clone(imageProject)),imageProject);checks++;
// V5.1: magnetic snapping (including page margins and other panels).
const snapLayout={mode:'free',rects:[L.freeRect({x:26,y:31,w:140,h:180}),L.freeRect({x:350,y:200,w:120,h:160})]};
let guide=L.freeSnap(snapLayout,0,null,12,16,32).guides;
check(snapLayout.rects[0].x===32&&snapLayout.rects[0].y===32,'snaps close move to page margins');
check(guide.length===2,'shows both snap axes');
const beside={mode:'free',rects:[L.freeRect({x:203,y:200,w:125,h:110}),L.freeRect({x:350,y:200,w:140,h:110})]};
guide=L.freeSnap(beside,0,null,12,16,32).guides;
check(beside.rects[0].x===209,'snaps to equal gutter between adjacent panels');
const edgeSnap={mode:'free',rects:[L.freeRect({x:100,y:100,w:150,h:150}),L.freeRect({x:350,y:100,w:100,h:100})]};
L.resizeFree(edgeSnap,0,'e',83,0);L.freeSnap(edgeSnap,0,'e',20,16,32);
check(edgeSnap.rects[0].x+edgeSnap.rects[0].w===334,'snaps resized right edge to neighboring panel gutter');
// Individual edge edits change only the intended pair of vertices.
const angled={mode:'free',rects:[L.freeRect({x:100,y:100,w:500,h:600})]};
const before=L.geometry(angled).polygons[0];L.setFreeSlant(angled,0,'top',60);
const topPoints=L.geometry(angled).polygons[0];
check(topPoints[0][1]===160&&topPoints[1][1]===100,'top edge independently tilted');
check(topPoints[2][1]===before[2][1]&&topPoints[3][1]===before[3][1],'bottom edge unchanged');
L.setFreeSlant(angled,0,'right',-50);
check(L.geometry(angled).polygons[0][1][0]===550,'right edge independently tilted');
check(P.normalizeProject({pages:[[{...P.emptyPanel()}]],layouts:[angled]}).layouts[0].rects[0].slants.top===60,'slant survives project normalize');
// Slanted legacy row geometry survives conversion to free mode (no rectangular reset).
const rowSlant=L.auto(Array.from({length:2},()=>({importance:2,aspect:'square'})),'grid');rowSlant.rows[0].slant=11;
const orig=L.geometry(rowSlant,{direction:'rtl'}).polygons;
const freeSlant=L.freeFromRows(rowSlant,[{},{}],{direction:'rtl'});
const newPts=L.geometry(freeSlant,{direction:'rtl'}).polygons;
for(let i=0;i<2;i++){const expected=[orig[i][1],orig[i][0],orig[i][3],orig[i][2]];for(let j=0;j<4;j++)for(let k=0;k<2;k++)near(expected[j][k],newPts[i][j][k]);}
check(freeSlant.rects.some(r=>r.slants.left||r.slants.right),'row slant retained in free geometry');
const thirteen=P.normalizeProject({pages:Array.from({length:13},()=>[P.emptyPanel()]),planPages:13});
check(thirteen.pages.length===13&&thirteen.planPages===13,'13-page manual project imports without 48-cut AI limitation');
const withBreakout=P.normalizeProject({pages:[[{...P.emptyPanel(),border:0,breakoutImage:{image:fakeImage,width:1,height:1},breakoutScale:1.8,breakoutX:22,breakoutY:-10}]]});
check(withBreakout.pages[0][0].border===0&&withBreakout.pages[0][0].breakoutImage.image===fakeImage,'borderless and transparent overlay data retained');
assert.deepEqual(P.normalizeProject(clone(withBreakout)),withBreakout);checks++;
const b=P.breakoutRect({width:100,height:200},{x:100,y:100,w:200,h:400},{breakoutScale:1,breakoutX:0,breakoutY:0});
near(b.x,100);near(b.y,100);near(b.w,200);near(b.h,400);
// The story writer's work travels with the project (V6.8); older projects open with an empty writer.
assert.deepEqual(migrated.writer,{idea:'',plots:[],plotIndex:0,notes:'',novel:'',novelNotes:'',novelPrev:'',model:'',provider:'',style:{genre:'',mood:'',pov:'',dialogue:'',length:''},useCast:false,helper:{open:false,tab:'mix',place:'',event:'',lockPlace:false,lockEvent:false,theme:'',skip:[]},ideaPrev:'',ideaFrom:null});checks++;
// V6.12 idea helper: its state travels with the project, cleaned
assert.deepEqual([migrated.writer.helper,migrated.writer.ideaPrev,migrated.writer.ideaFrom],[{open:false,tab:'mix',place:'',event:'',lockPlace:false,lockEvent:false,theme:'',skip:[]},'',null]);checks++;
{const w=P.normalizeProject({...legacy,writer:{idea:'a',helper:{open:true,tab:'theme',place:'숲',event:'저주',lockPlace:true,lockEvent:'yes',theme:'마법의 거울',skip:[2,'3',2,-1,'x',1.5]},ideaPrev:'전 아이디어',ideaFrom:{place:'숲',event:'저주',theme:''}}}).writer;
assert.deepEqual([w.helper,w.ideaPrev,w.ideaFrom],[{open:true,tab:'theme',place:'숲',event:'저주',lockPlace:true,lockEvent:false,theme:'마법의 거울',skip:[2,3]},'전 아이디어',{place:'숲',event:'저주'}]);checks++;
assert.deepEqual([P.normalizeProject({...legacy,writer:{ideaFrom:{theme:'마법의 거울',place:'x'}}}).writer.ideaFrom,P.normalizeProject({...legacy,writer:{ideaFrom:{place:'숲'}}}).writer.ideaFrom,P.normalizeProject({...legacy,writer:{helper:'x',ideaFrom:'y'}}).writer.helper.tab],[{theme:'마법의 거울'},null,'mix']);checks++;}
assert.equal(migrated.settings.planSplit,'auto');checks++; // older projects plan long stories in two steps
assert.deepEqual(['once','auto','bogus',undefined].map(v=>P.normalizeProject({...legacy,settings:{...legacy.settings,planSplit:v}}).settings.planSplit),['once','auto','auto','auto']);checks++;
const written=P.normalizeProject({...legacy,writer:{idea:'문어 이야기',plots:[{text:'1. 출항',notes:''},{text:'  ',notes:'x'},'bad',{text:'1. 출항\n2. 입질',notes:'2번 추가'}],plotIndex:7,notes:'다음 수정',novel:'소설 본문',model:'glm-4-6',useCast:true,token:'NOT_A_REAL_TOKEN'}});
assert.deepEqual(written.writer,{idea:'문어 이야기',plots:[{text:'1. 출항',notes:''},{text:'1. 출항\n2. 입질',notes:'2번 추가'}],plotIndex:1,notes:'다음 수정',novel:'소설 본문',novelNotes:'',novelPrev:'',model:'glm-4-6',provider:'',style:{genre:'',mood:'',pov:'',dialogue:'',length:''},useCast:true,helper:{open:false,tab:'mix',place:'',event:'',lockPlace:false,lockEvent:false,theme:'',skip:[]},ideaPrev:'',ideaFrom:null});checks++;
// V6.18: the writer's AI choice and 문체 설정 travel with the project; bad values fall back
{const w=P.normalizeProject({pages:[[{summary:'a'}]],writer:{provider:'grok',style:{genre:'코미디',mood:'따뜻한',pov:'3인칭',dialogue:'많게',length:'long'}}}).writer;check(w.provider==='grok'&&w.style.genre==='코미디'&&w.style.length==='long'&&w.style.pov==='3인칭','the writer provider and style are kept');}
{const w=P.normalizeProject({pages:[[{summary:'a'}]],writer:{provider:'bogus',style:{length:'huge',genre:5}}}).writer;check(w.provider===''&&w.style.length===''&&w.style.genre==='','a bad provider or style value becomes empty');}
check(!JSON.stringify(written).includes('NOT_A_REAL')&&P.normalizeProject(clone(written)).writer.plots.length===2,'empty or broken plot versions are dropped, the index stays on a real version, nothing else rides along');
const many=P.normalizeProject({pages:[[{summary:'a'}]],writer:{plots:Array.from({length:25},(_,i)=>({text:'v'+i})),plotIndex:'abc',novel:'가'.repeat(70000),idea:5}});
check(many.writer.plots.length===20&&many.writer.plots[0].text==='v5'&&many.writer.plotIndex===0&&many.writer.novel.length===60000&&many.writer.idea==='','the newest 20 versions are kept and every field has a size limit');
{const w=P.normalizeProject({pages:[[{summary:'a'}]],writer:{novel:'고친 소설',novelPrev:'가'.repeat(70000),novelNotes:'나'.repeat(3000)}}).writer;check(w.novelPrev.length===60000&&w.novelNotes.length===2000&&w.novel==='고친 소설','V6.16: the novel notes and the novel before the last revision travel with the project, size-limited');}
{const w=P.normalizeProject({pages:[[{summary:'a'}]],writer:{novelPrev:5,novelNotes:null}}).writer;check(w.novelPrev===''&&w.novelNotes==='','bad values become empty');}
// Pages and cuts for a novel from the writer (V6.9): a page a scene at least, ~800 characters a page, ≤ 48 panels.
assert.deepEqual([P.planFit(3,3000),P.planFit(5,5000),P.planFit(6,7200),P.planFit(0,300),P.planFit(1,60000),P.planFit(3,160),P.planFit(2,4400)],
  [{pages:4,min:4,max:6},{pages:6,min:4,max:6},{pages:9,min:4,max:5},{pages:1,min:3,max:5},{pages:12,min:4,max:4},{pages:3,min:3,max:5},{pages:6,min:4,max:6}]);checks++;
for(let s=0;s<=10;s++)for(const c of[0,500,2000,9000,30000,60000]){const f=P.planFit(s,c);check(f.pages>=1&&f.pages<=20&&f.min>=1&&f.max<=8&&f.min<=f.max&&f.pages*f.max<=48,`planFit(${s},${c}) stays inside the planner's limits`);}
console.log(`PASS: ${checks} layout/project assertions including V5.1 slants, snapping, breakout, migration, the story writer and its page fit.`);
