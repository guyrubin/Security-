/* Bounded logic regression checks: Node VM only, no browser or network. */
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const appPath = process.argv[2] || require('node:path').resolve(__dirname, '../index.html');
const html = fs.readFileSync(appPath, 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n');
const source = scripts.replace(/^upgradeState\(\);[^\n]*$/m, '/* startup called explicitly by VM harness */');
assert(source.includes('const PROGRAM_REVISION = 3'), 'Integrated v3 source required');
let tests = 0, failures = 0, buildCases = 0;
function createVm(initialStorage = {}) {
  const values = {...initialStorage};
  const storage = {};
  Object.defineProperties(storage, {
    getItem: {value: key => values[key] ?? null},
    setItem: {value: (key, value) => { values[key] = String(value); Object.defineProperty(storage, key, {enumerable:true, configurable:true, get:()=>values[key]}); }},
    removeItem: {value: key => {delete values[key]; delete storage[key];}},
    clear: {value: () => {for (const key of Object.keys(values)) storage.removeItem(key);}}
  });
  for (const [key,value] of Object.entries(initialStorage)) storage.setItem(key,value);
  const elements = new Map();
  const element = key => {
    if (!elements.has(key)) elements.set(key, {
      innerHTML:'', textContent:'', value:'', checked:false, hidden:false, open:false, dataset:{},
      classList:{add(){},remove(){},toggle(){}}, addEventListener(){}, removeEventListener(){},
      focus(){},click(){},scrollIntoView(){}, getBoundingClientRect(){return {top:0,left:0,right:500,bottom:800};},
      showModal(){this.open=true;},close(){this.open=false;},querySelector(){return null;},querySelectorAll(){return [];}
    });
    return elements.get(key);
  };
  const document = {hidden:false,title:'',activeElement:null,querySelector:element,querySelectorAll:()=>[],
    getElementById:element,addEventListener(){},createElement:()=>element('created')};
  const window = {addEventListener(){},scrollTo(){},scrollY:0,location:{href:'https://example.invalid/'}};
  const sandbox = {assert,Buffer,console,document,window,localStorage:storage,navigator:{},Blob,URL:{
    createObjectURL(blob){sandbox.lastBlob=blob;return 'blob:test';},revokeObjectURL(){}},
    setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},
    structuredClone,TextEncoder,TextDecoder,Intl,Date};
  const context = vm.createContext(sandbox);
  vm.runInContext(source, context, {filename:appPath,timeout:15000});
  vm.runInContext(`
    const originalRender = render;
    render = function(){};
    toast = function(msg){ globalThis.lastToast = msg; };
    openSheet = function(title, body){globalThis.lastSheet={title,body};};
    closeSheet = function(){};
    scrollRail = function(){};
    finishPrompt = function(){globalThis.finishRequested=true;};
    upgradeState(); migrateProgram(); state.config.supersets??=true; ui.planView??='week'; save();
    function testFresh(){
      state=blank();ui={tab:'today',stage:'train',recipe:'All',summary:null,video:false,libraryFilter:'All'};
      upgradeState();migrateProgram();state.config.plan='split';state.config.supersets=true;state.config.rest=90;
      state.config.recoveryWeeks=true;state.schedule={anchor:dateKey(),days:[0,1,3,4],overrides:{}};
      state.pairing={mode:'recommended',transition:20,recovery:120,custom:{}};
    }
    function testSession(r,extra={}){
      return {id:'test_'+r.key,name:r.name,focus:r.focus,date:dateKey(),startedAt:Date.now(),endedAt:Date.now(),
        timerStartedAt:Date.now(),elapsedMs:0,minutes:40,plan:'split',length:'full',routineKey:r.key,
        week:r.week,phase:r.phase,programRevision:3,optional:r.optional,recovery:r.recovery,easier:r.easier,
        index:0,stage:'train',rest:null,items:clone(r.items),...extra};
    }
    function testComplete(s){s.status='completed';s.effort='steady';s.items.forEach(i=>i.sets.forEach(x=>{
      x.kg=['bodyweight','seconds'].includes(catalogueMeta(i.id).unit)?0:20;
      x.reps=i.targetHigh;x.rir=i.rir;x.done=true;x.loggedAt=Date.now();}));return s;}
  `, context);
  return {context,values,run: code => vm.runInContext(code,context,{timeout:15000})};
}
const env = createVm();
function check(name,body){
  tests++;
  try {env.run(`(()=>{${body}\n})()`); console.log('PASS '+name);}
  catch(error){failures++;console.error('FAIL '+name+'\n  '+error.message);}
}

check('Every catalogue entry has a valid embedded exercise image', `
  assert.equal(exercises.length,60);assert.equal(exercises.filter(e=>!catalogueMeta(e.id).legacy).length,53);
  for(const e of exercises){
    const src=IMAGES[e.id];assert(src&&(src.startsWith('data:image/webp;base64,')||src.startsWith('data:image/jpeg;base64,')),'missing image: '+e.id);
    const bytes=Buffer.from(src.split(',')[1],'base64');
    if(src.startsWith('data:image/webp;base64,')){assert.equal(bytes.subarray(0,4).toString(),'RIFF',e.id);assert.equal(bytes.subarray(8,12).toString(),'WEBP',e.id)}
    else {assert.equal(bytes[0],0xff,e.id);assert.equal(bytes[1],0xd8,e.id)}assert(bytes.length>1000,e.id);
    const markup=img(e.id);assert(markup.includes('data-exercise-image=\"'+e.id+'\"'));
    assert(!markup.includes('exercise-symbol'),'placeholder: '+e.id);
  }
  const current=exercises.filter(e=>!catalogueMeta(e.id).legacy);
  assert.equal(new Set(current.map(e=>IMAGES[e.id])).size,53,'current exercises need distinct movement images');
`);
check('Historical combined exercise labels identify the illustrated variation', `
  const legacy=exercises.filter(e=>catalogueMeta(e.id).legacy);assert.equal(legacy.length,7);
  for(const e of legacy){
    assert(LEGACY_IMAGE_LABELS[e.id]);assert(IMAGES[LEGACY_IMAGE_IDS[e.id]]);
    assert(visual(e,false).includes('Pictured: '+LEGACY_IMAGE_LABELS[e.id]));
    assert(img(e.id).includes('alt=\"'+LEGACY_IMAGE_LABELS[e.id]+' illustration\"'));
  }
`);

check('Fresh installation selects the four-day physique programme', `
  assert.equal(state.config.plan,'split');assert.equal(sessionDays(),4);
  assert.equal(JSON.stringify(routineKeys()),JSON.stringify(['uppera','lowera','upperb','lowerb']));
`);
check('One-time physique upgrade activates four days without altering records or later choices', `
  testFresh();const r=buildRoutine('a',1);
  state.config.plan='starter';delete state.config.physiquePlanRevision;
  state.schedule.days=[0,3];state.schedule.overrides[addDays(dateKey(),3)]={routine:'b',length:'short'};
  state.sessions=[testComplete(testSession(r,{id:'old_starter_log',plan:'starter'}))];
  state.active=testSession(r,{id:'old_starter_active',plan:'starter'});
  state.active.items[0].sets[0]={kg:16,reps:10,rir:3,done:true};
  state.pairing={mode:'custom',transition:15,recovery:135,custom:{'uppera:foundation':[{members:['curl','triceps'],rounds:2}]}};
  const before={sessions:JSON.stringify(state.sessions),active:JSON.stringify(state.active),
    overrides:JSON.stringify(state.schedule.overrides),pairing:JSON.stringify(state.pairing)};
  migrateProgram();assert.equal(state.config.plan,'split');assert.equal(state.config.physiquePlanRevision,1);
  assert.equal(JSON.stringify(state.schedule.days),JSON.stringify(defaultDays('split')));
  assert.equal(JSON.stringify(state.sessions),before.sessions);assert.equal(JSON.stringify(state.active),before.active);
  assert.equal(JSON.stringify(state.schedule.overrides),before.overrides);assert.equal(JSON.stringify(state.pairing),before.pairing);
  state.config.plan='starter';state.schedule.days=[0,3];migrateProgram();
  assert.equal(state.config.plan,'starter');assert.equal(JSON.stringify(state.schedule.days),JSON.stringify([0,3]));
  assert.equal(JSON.stringify(state.active),before.active);
`);
check('All 432 routine/week/length/readiness builds are internally valid', `
  testFresh();let cases=0;
  for(const key of Object.keys(PHYSIQUE_ROUTINES))for(let week=1;week<=12;week++)for(const length of ['full','short'])for(const easier of [false,true]){
    const r=buildRoutine(key,week,length,{easier});cases++;
    assert.equal(r.ids.length,new Set(r.ids).size,key+' duplicate IDs');
    assert.equal(r.setTotal,r.items.reduce((n,i)=>n+i.sets.length,0));
    assert.equal(r.items.length,length==='short'?Math.min(4,workoutDefinition(key,week).ids.length):workoutDefinition(key,week).ids.length);
    for(const i of r.items){
      assert(ex(i.id),key+' unknown '+i.id);assert(CATALOG[i.id]);assert(i.name);
      assert(Number.isInteger(i.targetLow)&&i.targetLow>=1);assert(i.targetHigh>=i.targetLow);
      assert(i.sets.length>=1&&i.sets.length<=4);assert(Number.isFinite(i.restSeconds));
      assert(!i.anchor||!i.pair,'anchor paired');assert(i.unit===catalogueMeta(i.id).unit);
      if(easier){assert(!i.pair);assert(i.rir>=3);}
    }
    for(const p of r.pairs){const group=r.items.filter(i=>i.pair===p);
      assert.equal(group.length,2);assert.equal(group[0].pairPosition,1);assert.equal(group[1].pairPosition,2);
      assert.equal(group[0].sets.length,group[1].sets.length);
      assert.equal(r.items.indexOf(group[1]),r.items.indexOf(group[0])+1);
    }
  }
  assert.equal(cases,432);globalThis.buildCases=cases;
`);
check('All four core days have distinct movement sets in every block', `
  testFresh();for(const week of [1,5,9]){
    const routines=routineKeys().map(key=>buildRoutine(key,week));
    assert.equal(new Set(routines.map(r=>r.ids.slice().sort().join('|'))).size,4);
    for(const [a,b]of [[routines[0],routines[2]],[routines[1],routines[3]]]){
      assert(a.ids.filter(id=>!b.ids.includes(id)).length>=3,'insufficient day distinction');
    }
  }
`);
check('Phase volume and optional recovery controls behave coherently', `
  testFresh();for(const week of [4,8,12])for(const key of routineKeys()){
    const recovery=buildRoutine(key,week),before=buildRoutine(key,week-1);
    assert(recovery.recovery);assert(recovery.setTotal<before.setTotal);
    assert(recovery.items.every(i=>i.rir===4));
  }
  state.config.recoveryWeeks=false;
  for(const week of [4,8,12]){const r=buildRoutine('uppera',week);assert(!r.recovery);assert.equal(weekSpec(week).main,3);assert(r.items.every(i=>i.rir===2));}
`);
check('Custom pairing order, rounds and rest are stored in the session prescription', `
  testFresh();state.config.rest=180;
  state.pairing={mode:'custom',transition:10,recovery:75,custom:{'uppera:foundation':[
    {members:['row','machinepress'],rounds:4},{members:['curl','triceps'],rounds:3}]}};
  assert(validPairing(state.pairing));const r=buildRoutine('uppera',1);
  assert.equal(r.pairs.length,2);
  assert.equal(r.items.filter(i=>i.pair==='A').map(i=>i.id).join(','),'row,machinepress');
  assert.equal(r.items.filter(i=>i.pair==='B').map(i=>i.id).join(','),'curl,triceps');
  assert(r.items.filter(i=>i.pair==='A').every(i=>i.sets.length===4));
  assert(r.items.filter(i=>i.pair).every(i=>i.pairTransition===10&&i.pairRecovery===75));
  state.active=testSession(r);const first=state.active.items.findIndex(i=>i.pair==='A');
  state.active.index=first;state.active.items[first].sets[0].done=true;
  let route=afterSetRoute(state.active);assert.equal(route.nextIndex,first+1);assert(route.transition);assert.equal(route.duration,10);
  state.active.index=first+1;state.active.items[first+1].sets[0].done=true;
  route=afterSetRoute(state.active);assert.equal(route.nextIndex,first);assert(!route.transition);assert.equal(route.duration,75);
  const short=buildRoutine('uppera',1,'short');assert.equal(short.pairs.length,1);
  assert(!buildRoutine('uppera',1,'full',{easier:true}).pairs.length);
  assert(buildRoutine('uppera',4).items.filter(i=>i.pair).every(i=>i.sets.length<=2));
`);
check('Custom mode keeps recommended pairs for untouched keys but honors an explicitly empty list', `
  testFresh();const before=buildRoutine('upperb',1);
  assert(before.pairs.length>0);const recommended=before.pairs.map(p=>before.items.filter(i=>i.pair===p).map(i=>i.id).join(','));
  state.pairing={mode:'custom',transition:15,recovery:105,custom:{
    'uppera:foundation':[{members:['curl','triceps'],rounds:3}]
  }};
  const untouched=buildRoutine('upperb',1);
  assert.equal(JSON.stringify(untouched.pairs.map(p=>untouched.items.filter(i=>i.pair===p).map(i=>i.id).join(','))),JSON.stringify(recommended));
  assert(untouched.items.filter(i=>i.pair).every(i=>i.pairTransition===15&&i.pairRecovery===105));
  assert(buildRoutine('uppera',5).pairs.length>0,'untouched training block lost recommended pairs');
  state.pairing.custom['upperb:foundation']=[];
  const empty=buildRoutine('upperb',1);assert.equal(empty.pairs.length,0);assert(empty.items.every(i=>!i.pair));
  assert(buildRoutine('upperb',5).pairs.length>0,'explicitly empty foundation affected another block');
`);
check('Timed exercise coaching uses hold position instead of repetitions in reserve', `
  testFresh();state.active=testSession(buildRoutine('a',1));
  const item=state.active.items.find(i=>i.id==='deadbug');item.id='plank';item.unit='seconds';
  item.reps='20–45 sec';item.targetLow=20;item.targetHigh=45;
  state.active.index=state.active.items.indexOf(item);
  const cue=pairCue(item);assert(/hold|position|technique/i.test(cue),'timed movement lacks hold-position cue');
  assert(!/reps in reserve|clean reps|RIR/i.test(cue),'timed movement has repetition-reserve cue');
`);
check('Every prescribed set is reached exactly once and final recovery is zero', `
  testFresh();for(const key of routineKeys())for(const week of [1,5,9]){
    const r=buildRoutine(key,week),a=testSession(r),visited=[];a.index=nextWorkIndex(a);
    while(a.index>=0){assert(visited.length<100,'routing loop');const i=a.items[a.index],n=i.sets.findIndex(s=>!s.done);
      assert(n>=0);visited.push(i.id+':'+n);i.sets[n].done=true;
      const route=afterSetRoute(a);if(route.nextIndex<0)assert.equal(route.duration,0);a.index=route.nextIndex;
    }
    assert.equal(visited.length,r.setTotal);assert.equal(new Set(visited).size,r.setTotal);
  }
`);
check('Fallback enters the first member when a pair is stored in reverse array order', `
  testFresh();const r=buildRoutine('uppera',1),pair=r.items.filter(i=>i.pair==='A');
  const done=clone(r.items[0]);done.sets.forEach(s=>s.done=true);
  const a={items:[pair[1],pair[0],done],index:2};assert.equal(nextWorkIndex(a),1);
`);
check('Skip and disable-pairs operations preserve already logged values', `
  testFresh();const r=buildRoutine('uppera',1);state.active=testSession(r);
  const first=state.active.items.findIndex(i=>i.pair==='A'),second=first+1;
  state.active.index=first;const s=state.active.items[first].sets[0];Object.assign(s,{kg:22,reps:10,rir:2,done:true});
  state.active.items[second].skipped=true;
  assert.equal(nextWorkIndex(state.active),first);const before=JSON.stringify(state.active.items.map(i=>i.sets));
  disablePairs();assert.equal(JSON.stringify(state.active.items.map(i=>i.sets)),before);
  assert(state.active.items.every(i=>i.pair===null&&i.pairPosition===undefined));
  assert.equal(state.active.items[second].skipped,true);
`);
check('Catalogue metadata and every suggested substitute resolve', `
  testFresh();assert.equal(exercises.length,new Set(exercises.map(e=>e.id)).size);
  for(const e of exercises){const m=CATALOG[e.id];assert(m,'metadata '+e.id);
    assert(m.primary.length);assert(m.equipment);assert(m.pattern);assert(m.level);
    assert(['kg','kg-per-db','bodyweight','seconds'].includes(m.unit));
    assert(m.sourceUrl.startsWith('https://'));assert(m.sourceLabel);
    assert(e.setup.length&&e.steps.length&&e.cues.length&&e.mistakes.length);
    for(const id of m.alternatives){assert(ex(id),'alternative '+id);assert.notEqual(id,e.id);}
    assert.equal(DEMOS[e.id].sourceLabel,m.sourceLabel);
  }
  assert.equal(catalogueMeta('assistedchin').assistance,true);
  assert.equal(catalogueMeta('plank').unit,'seconds');
  assert(loggedSetText('assistedchin',{kg:20,reps:10}).includes('assistance'));
  assert(loggedSetText('incline',{kg:20,reps:10}).includes('/ DB'));
`);
check('Logging accepts timed/bodyweight work and rejects malformed set inputs', `
  testFresh();assert.equal(validateSet({kg:'',reps:180,rir:''},'plank'),'');
  assert.equal(validateSet({kg:'',reps:10,rir:2},'pushup'),'');
  for(const set of [{kg:'',reps:10,rir:2},{kg:20,reps:0,rir:2},{kg:20,reps:10.5,rir:2},{kg:20,reps:10,rir:11},{kg:20,reps:10,rir:1.5}])assert(validateSet(set,'incline'));
  assert(validateSet({kg:0,reps:601,rir:''},'plank'));
`);
check('Progression requires two comparable records with explicit adequate reserve', `
  testFresh();const r=buildRoutine('uppera',1);state.active=testSession(r);
  const item=state.active.items.find(i=>i.id==='incline');
  const a=testComplete(testSession(r,{id:'record_a',endedAt:1000})),b=testComplete(testSession(r,{id:'record_b',endedAt:2000}));
  state.sessions=[a,b];assert(progressionReady(item));
  for(const modify of [s=>s.effort='hard',s=>s.recovery=true,s=>s.optional=true,s=>s.easier=true,
    s=>s.items.find(i=>i.id===item.id).sets[0].rir='',
    s=>s.items.find(i=>i.id===item.id).sets[0].rir=0,
    s=>s.items.find(i=>i.id===item.id).sets[0].kg=25,
    s=>s.items.find(i=>i.id===item.id).targetHigh=15]){
      state.sessions=[clone(a),clone(b)];modify(state.sessions[1]);assert(!progressionReady(item));
  }
  state.sessions=[clone(a),clone(b)];state.active.recovery=true;assert(!progressionReady(item));
  state.active.recovery=false;assert(!progressionReady({...item,id:'pushup'}));
`);
check('Completed core dates advance the cycle once per date and exclude optional/old records', `
  testFresh();state.config.cycleStart=addDays(dateKey(),-35);const r=buildRoutine('uppera',1);
  for(let i=0;i<4;i++)state.sessions.push(testComplete(testSession(r,{id:'c'+i,date:addDays(dateKey(),-i),endedAt:i})));
  assert.equal(trainingWeek(),2);
  for(let i=0;i<5;i++)state.sessions.push(testComplete(testSession(r,{id:'dupe'+i,date:dateKey()})));
  assert.equal(trainingWeek(),2);
  state.sessions.push(testComplete(testSession(r,{id:'old',date:addDays(state.config.cycleStart,-1)})));
  state.sessions.push(testComplete(testSession(r,{id:'optional',date:addDays(dateKey(),-7),optional:true})));
  state.sessions.push(testComplete(testSession(r,{id:'revision',date:addDays(dateKey(),-8),programRevision:2})));
  assert.equal(trainingWeek(),2);
`);
check('Starting a new cycle preserves history, excludes earlier same-day logs, and blocks active sessions', `
  testFresh();const r=buildRoutine('uppera',1),startedAt=Date.now()-60000;
  state.sessions=[testComplete(testSession(r,{id:'previous_cycle',date:dateKey(),startedAt,endedAt:startedAt+30000}))];
  state.config.cycleStart=addDays(dateKey(),-90);state.config.cycleStartedAt=startedAt-90000;
  const history=JSON.stringify(state.sessions);
  newCycle();assert.equal(JSON.stringify(state.sessions),history,'history altered by new cycle');
  assert.equal(state.config.cycleStart,null);assert(state.config.cycleStartedAt>startedAt);
  assert.equal(state.schedule.anchor,dateKey());assert.equal(trainingWeek(),1);assert.equal(coreCompleted().length,0);
  assert.equal(ui.previewWeek,1);assert.equal(ui.selectedWorkout,routineKeys()[0]);
  const freshRecord=testComplete(testSession(r,{id:'new_cycle',date:dateKey(),startedAt:state.config.cycleStartedAt+1}));
  state.sessions.push(freshRecord);assert.equal(coreCompleted().length,1);
  assert.equal(coreCompleted()[0].id,'new_cycle');
  state.active=testSession(r,{id:'in_progress'});const snapshot=JSON.stringify(state);
  newCycle();assert.equal(JSON.stringify(state),snapshot,'active-session cycle reset must be blocked');
`);
check('New settings and programme builds do not mutate an active session snapshot', `
  testFresh();state.active=testSession(buildRoutine('uppera',1));state.active.items[0].sets[0]={kg:20,reps:10,rir:2,done:true};
  const before=JSON.stringify(state.active);state.config.plan='three';state.config.recoveryWeeks=false;
  state.pairing.mode='straight';buildRoutine('c',5);migrateProgram();assert.equal(JSON.stringify(state.active),before);
`);
check('Same-day completion selects the next core session and renders recovery', `
  testFresh();const p=previewRoutine();state.sessions=[testComplete(testSession(p,{id:'today_done'}))];
  assert.notEqual(previewRoutine().key,p.key);assert(todayScreen().includes('recovery-home'));
`);
check('Backup validation accepts valid old and new states', `
  testFresh();const legacy={version:2,config:{plan:'starter',length:'full',startDate:null,rest:90,sound:false},
    sessions:[],active:null,habits:{},checkins:[],nutrition:{calories:'',protein:''}};
  assert(validateStateImport(legacy),'legacy backup rejected');
  state.sessions=[testComplete(testSession(buildRoutine('uppera',1),{id:'saved'}))];
  state.active=testSession(buildRoutine('lowerb',5),{id:'active'});
  state.exerciseNotes.incline='Seat 3';state.favorites=[recipes[0].name];state.habits[dateKey()]={walk:true};
  state.checkins=[{date:dateKey(),weight:'80',waist:'90',note:'Synthetic test'}];
  state.schedule.overrides[addDays(dateKey(),2)]={routine:'pump',length:'short'};
  assert(validateStateImport(clone(state)),'new active backup rejected');
  globalThis.validBackup=clone(state);
`);
check('Backup validation rejects malformed pair metadata and configuration without mutation', `
  const baseline=JSON.stringify(state),badCases=[
    x=>x.pairing.transition=-1,x=>x.pairing.recovery=0,
    x=>x.config.physiquePlanRevision=2,x=>x.config.physiquePlanRevision='1',
    x=>x.pairing.custom={'uppera:foundation':[{members:['incline','row'],rounds:2}]},
    x=>x.pairing.custom={'uppera:foundation':[{members:['row','row'],rounds:2}]},
    x=>x.pairing.custom={'uppera:foundation':[{members:['row','machinepress'],rounds:9}]},
    x=>x.active.items[0].sets[0].rir=99,
    x=>x.active.items[0].pair='Z',
    x=>x.active.items[0].unit='invented',
    x=>x.active.items[0].id='missing-exercise'
  ];
  for(const modify of badCases){const x=clone(validBackup);modify(x);assert(!validateStateImport(x),'malformed backup accepted: '+modify.toString());}
  assert.equal(JSON.stringify(state),baseline);
`);
check('Custom-pair validation rejects duplicate use and invalid references', `
  testFresh();const base={mode:'custom',transition:0,recovery:30,custom:{'uppera:foundation':[{members:['row','machinepress'],rounds:1}]}};
  assert(validPairing(base));for(const modify of [x=>x.custom['uppera:foundation'].push({members:['row','triceps'],rounds:2}),
    x=>x.custom={'bad:foundation':[]},x=>x.custom={'uppera:invalid':[]},x=>x.custom['uppera:foundation'][0].members=['missing','triceps']]){
    const x=clone(base);modify(x);assert(!validPairing(x));
  }
`);

(async()=>{
  tests++;
  try{
    env.run(`state=clone(validBackup);localStorage.setItem('mtosSets:2026-11-30',JSON.stringify({legacy:true}));exportData();`);
    const exported=JSON.parse(await env.context.lastBlob.text());
    assert.equal(exported.schema,2);assert(exported.storage['marvel.v2']);assert(exported.storage['mtosSets:2026-11-30']);
    env.context.backupText=JSON.stringify(exported);
    await env.run(`importFile({size:backupText.length,text:async()=>backupText})`);
    assert.equal(env.run('!!pendingImport'),true);
    env.run(`const beforeRestore=clone(state);commitImport();assert.equal(JSON.stringify(state.sessions),JSON.stringify(beforeRestore.sessions));assert.equal(JSON.stringify(state.active.items),JSON.stringify(beforeRestore.active.items));assert.equal(state.exerciseNotes.incline,'Seat 3');assert.equal(state.favorites[0],recipes[0].name);assert.equal(state.active.timerStartedAt> Date.now()-2000,true);`);
    console.log('PASS JSON export/import round trip preserves records, active sets and legacy storage');
  }catch(error){failures++;console.error('FAIL JSON export/import round trip\n  '+error.message);}
  tests++;
  try{
    env.run(`testFresh();state.active=testSession(buildRoutine('uppera',1));const i=state.active.items.findIndex(x=>x.pair==='A');state.active.index=i;state.active.items[i].sets[0]={kg:20,reps:10,rir:2,done:true};const r=afterSetRoute(state.active);state.active.rest={...r,end:Date.now()+30000,paused:30};state.active.stage='rest';save();`);
    const raw=env.values['marvel.v2'];const prior=JSON.parse(raw);const resumed=createVm({'marvel.v2':raw});
    const actual=JSON.parse(resumed.run('JSON.stringify(state.active)'));
    assert.deepEqual(actual.items,prior.active.items);assert.equal(actual.index,prior.active.index);
    assert.equal(actual.stage,'rest');assert.equal(actual.rest.paused,30);
    assert.equal(resumed.run('nextWorkIndex(state.active)'),env.run('nextWorkIndex(state.active)'));
    console.log('PASS Reload resumes the same pair, logged sets and paused recovery');
  }catch(error){failures++;console.error('FAIL reload preservation\n  '+error.message);}

  check('Four scheduled sessions specialize upper body without a single leg movement', `
    testFresh();
    assert.equal(routineKeys().join(','),'uppera,lowera,upperb,lowerb');
    for(const week of [1,5,9]){
      const rs=routineKeys().map(k=>buildRoutine(k,week));
      assert(rs.every(r=>!r.optional));
      for(const r of rs)assert(r.items.every(i=>ex(i.id).cat!=='Legs'),r.name+' contains leg work');
      assert(rs[1].items.filter(i=>ex(i.id).cat==='Arms').length>=2,'back/biceps lacks direct curls');
      assert(rs[2].items.some(i=>ex(i.id).cat==='Shoulders'),'shoulder day missing delts');
      assert(rs[3].items.filter(i=>ex(i.id).cat==='Core').length>=2,'finisher lacks abs');
    }
  `);
  check('Fortnightly legs are extra and never count as a core session', `
    testFresh();
    const leg=buildRoutine('legs14',2),core=buildRoutine('uppera',1);
    assert(leg.optional);assert(leg.items.some(i=>ex(i.id).cat==='Legs'));
    assert(!routineKeys().includes('legs14'));
    state.sessions=[testComplete(testSession(core,{id:'main_1'}))];
    const before=coreCompleted().length;
    state.sessions.push(testComplete(testSession(leg,{id:'optional_leg'})));
    assert.equal(coreCompleted().length,before);
    ui.previewWeek=1;assert(!roadmap().includes('data-routine="legs14"'));
    ui.previewWeek=2;assert(roadmap().includes('data-routine="legs14"'));
  `);
  check('One-time upper-body migration keeps past logs and any active set snapshot', `
    testFresh();state.config.upperBodyPlanRevision=3;
    const core=buildRoutine('uppera',1);
    state.sessions=[testComplete(testSession(core,{id:'historical'}))];
    state.active=testSession(core,{id:'old-active'});state.active.items[0].sets[0]={kg:18,reps:9,rir:2,done:true};
    state.checkins=[{date:'2026-11-30',weight:75}];
    const history=JSON.stringify(state.sessions),active=JSON.stringify(state.active),checkins=JSON.stringify(state.checkins);
    migrateProgram();
    assert.equal(state.config.upperBodyPlanRevision,4);
    assert.equal(JSON.stringify(state.sessions),history);
    assert.equal(JSON.stringify(state.active),active);
    assert.equal(JSON.stringify(state.checkins),checkins);
  `);
  buildCases=env.run('globalThis.buildCases||0');
  console.log(JSON.stringify({app:appPath,tests,failures,buildCases,catalogueEntries:env.run('exercises.length')}));
  process.exitCode=failures?1:0;
})();
