const { test } = require('node:test');
const assert = require('node:assert/strict');
const { freshData, validData, startSession, rate, undo, addDays, GOAL } = require('../today-review');
const words = Array.from({length: 90}, (_, i) => ({id: 'w'+i, word: 'word'+String(i).padStart(2,'0'), tier: i<40 ? 1 : 2}));
const tier = w=>w.tier;
const day = '2026-12-31';
function start(data,d=day,known=new Set(),fav=new Set()){return startSession(data,words,d,tier,known,fav);}
function finish(data,d){while(data.session.queue.length) assert.equal(rate(data,data.session.queue[0],'known',d),true);}
test('fixed 30 distinct frequency-sorted cards, stable across same-day reload',()=>{
  const data=freshData(), snapshot=JSON.stringify(words);
  assert.equal(start(data),true);
  assert.deepEqual(data.session.queue,words.slice(0,30).map(w=>w.id));
  const reload=validData(JSON.parse(JSON.stringify(data)));
  assert.equal(start(reload,day,new Set(['w0']),new Set(['w38'])),false);
  assert.deepEqual(reload.session.queue,data.session.queue);
  assert.equal(JSON.stringify(words),snapshot);
});
test('unlimited unknown repeats never increment, only known finishes all 30',()=>{
  const data=freshData();start(data);
  for(let i=0;i<120;i++)assert.equal(rate(data,data.session.queue[0],'again',day),true);
  assert.equal(data.session.completed.length,0);
  assert.equal(data.session.queue.length,30);
  finish(data,day);
  assert.equal(data.session.completed.length,GOAL);
  assert.equal(new Set(data.session.completed).size,GOAL);
  assert.equal(rate(data,'w0','known',day),false);
});
test('remaining single card repeats until known; undo restores correct queue, count and history',()=>{
  const data=freshData();start(data);
  for(let i=0;i<29;i++)rate(data,data.session.queue[0],'known',day);
  const id=data.session.queue[0];
  for(let i=0;i<5;i++)rate(data,id,'again',day);
  assert.equal(data.session.completed.length,29);
  assert.equal(data.session.queue[0],id);
  rate(data,id,'known',day);
  assert.equal(data.cards[id].due,'2027-01-01');
  assert.equal(undo(data,day),true);
  assert.equal(data.session.completed.length,29);
  assert.equal(data.cards[id].lastRating,'again');
  assert.equal(data.session.queue[0],id);
  rate(data,id,'known',day);
  assert.equal(data.session.completed.length,30);
});
test('daily deck mixes due reviews and new high-frequency words, remains fixed',()=>{
  const data=freshData();start(data);finish(data,day);
  const next=addDays(day,1);start(data,next);
  assert.equal(data.session.queue.length,30);
  assert.equal(data.session.queue.filter(id=>data.cards[id]).length,15);
  assert.equal(data.session.queue.filter(id=>!data.cards[id]).length,15);
  assert.equal(data.session.completed.length,0);
  assert.equal(undo(data,next),false);
  const id=data.session.queue[0];rate(data,id,'known',next);
  assert.equal(data.cards[id].due,'2027-01-03');
});
test('unfinished failed words go first next day and remaining unfinished are preserved',()=>{
  const data=freshData();start(data);
  rate(data,'w0','again',day);rate(data,'w1','known',day);
  start(data,addDays(day,1));
  assert.equal(data.session.queue[0],'w0');
  assert.equal(data.session.queue.length,30);
  assert(data.session.queue.includes('w29'));
  assert.equal(data.session.completed.length,0);
});
test('legacy known ignored when fresh available; favorite priority within tier; v1 migrated',()=>{
  const known=new Set(['w0']), fav=new Set(['w3']);
  const data=validData({version:1,goal:10,cards:{w1:{lastDay:day,lastRating:'known',stage:1,due:'2027-01-01'},w2:{lastDay:day,lastRating:'again',stage:0,due:day}}});
  start(data,day,known,fav);
  assert.deepEqual(data.session.completed,['w1']);
  assert.equal(data.session.queue[0],'w2');
  assert.equal(data.session.queue[1],'w3');
  assert.equal(data.session.queue.length,29);
  assert(!data.session.queue.includes('w0'));
  assert.deepEqual([...known],['w0']);assert.deepEqual([...fav],['w3']);
});
test('last-day wrong resets spaced interval even if previously remembered',()=>{
  const data=freshData();start(data);finish(data,day);
  const next='2027-01-01';start(data,next);
  const id=data.session.queue[0];rate(data,id,'again',next);
  while(data.session.queue[0]!==id)rate(data,data.session.queue[0],'known',next);
  rate(data,id,'known',next);
  assert.equal(data.cards[id].due,'2027-01-02');
});

const { blankRecord, newSyncState, adopt, enact, applyActions, undoToken } = require('../today-review');
const ctx={words,tier,known:new Set(),favorites:new Set()};
function upload(client,server) {
  const result=applyActions(server,client.pending,ctx);
  adopt(client,result.record);
  return result.record;
}
test('two devices share exactly one 30-card deck, ratings, and undo',()=>{
  const a=newSyncState(null,'phone'),b=newSyncState(null,'pc');
  enact(a,{type:'ensure',day},ctx);
  let server=upload(a,blankRecord());
  enact(b,{type:'ensure',day},ctx);
  server=upload(b,server);
  assert.deepEqual(a.base.data.session.queue,b.base.data.session.queue);
  const id=server.data.session.queue[0];
  enact(a,{type:'rate',day,id,rating:'again'},ctx);
  server=upload(a,server);adopt(b,server);
  assert.equal(b.base.data.session.completed.length,0);
  assert.equal(b.base.data.session.queue.at(-1),id);
  const next=b.base.data.session.queue[0];
  enact(b,{type:'rate',day,id:next,rating:'known'},ctx);
  server=upload(b,server);adopt(a,server);
  assert.equal(a.base.data.session.completed.length,1);
  enact(a,{type:'undo',day,target:undoToken(a.base.data.session.history.at(-1))},ctx);
  server=upload(a,server);adopt(b,server);
  assert.equal(b.base.data.session.completed.length,0);
  assert.equal(b.base.data.session.queue[0],next);
});
test('queued offline action replays against concurrent cloud progress; retry is idempotent',()=>{
  const a=newSyncState(null,'phone'),b=newSyncState(null,'pc');
  enact(a,{type:'ensure',day},ctx);
  let server=upload(a,blankRecord());
  server=upload(b,server);
  const [first,second]=server.data.session.queue;
  enact(a,{type:'rate',day,id:first,rating:'known'},ctx);
  enact(b,{type:'rate',day,id:second,rating:'known'},ctx);
  const pending=JSON.parse(JSON.stringify(b.pending));
  server=upload(a,server);
  const reloaded=JSON.parse(JSON.stringify(b));
  server=upload(reloaded,server);
  assert.equal(server.data.session.completed.length,2);
  const replay=applyActions(server,pending,ctx).record;
  assert.deepEqual(replay,server);
  assert.equal(reloaded.pending.length,0);
});
test('concurrent known and again cannot count twice or resurrect a completed card',()=>{
  const a=newSyncState(null,'phone'), b=newSyncState(null,'pc');
  enact(a,{type:'ensure',day},ctx);
  let server=upload(a,blankRecord());server=upload(b,server);
  const id=server.data.session.queue[0];
  enact(a,{type:'rate',day,id,rating:'known'},ctx);
  enact(b,{type:'rate',day,id,rating:'again'},ctx);
  server=upload(a,server);server=upload(b,server);
  assert.equal(server.data.session.completed.length,1);
  assert(!server.data.session.queue.includes(id));
});
test('legacy local records migrate, later empty device cannot overwrite, old snapshots ignored',()=>{
  const legacy=freshData();start(legacy);rate(legacy,'w0','known',day);
  const a=newSyncState(legacy,'phone'),b=newSyncState(null,'pc');
  let server=upload(a,blankRecord());
  const old=JSON.parse(JSON.stringify(server));
  server=upload(b,server);adopt(a,server);
  assert.equal(server.data.session.completed.length,1);
  assert.equal(server.data.cards.w0.due,'2027-01-01');
  assert.equal(adopt(a,old),false);
  assert.equal(a.base.revision,server.revision);
});
test('day rollover is shared and late previous-day operations cannot overwrite new deck',()=>{
  const a=newSyncState(null,'phone'), b=newSyncState(null,'pc');
  enact(a,{type:'ensure',day},ctx);
  let server=upload(a,blankRecord());server=upload(b,server);
  const id=server.data.session.queue[0], next=addDays(day,1);
  enact(a,{type:'ensure',day:next},ctx);
  server=upload(a,server);
  enact(b,{type:'rate',day,id,rating:'known'},ctx);
  server=upload(b,server);
  assert.equal(server.data.session.day,next);
  assert.equal(server.data.session.completed.length,0);
});
test('Korea midnight is consistent regardless of browser timezone',()=>{
  const {dayKey}=require('../today-review');
  assert.equal(dayKey(new Date('2026-12-31T14:59:59Z')),'2026-12-31');
  assert.equal(dayKey(new Date('2026-12-31T15:00:00Z')),'2027-01-01');
});
test('Firebase adapter writes only isolated today document with transactional revision',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'), sandbox={window:{},console, firebase:{firestore:{FieldValue:{serverTimestamp:()=>123}}}};
  let persisted=null, path, writes=0, snapshotListener=null;
  sandbox.db={
    collection:name=>({doc:id=>{path=name+'/'+id;return {onSnapshot:(_opts,cb)=>{snapshotListener=cb;return ()=>{};}};}}),
    runTransaction:async cb=>cb({
      get:async()=>({exists:!!persisted,data:()=>persisted}),
      set:(_ref,payload)=>{persisted=payload;writes++;}
    })
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(require.resolve('../firebase-config.js'),'utf8')+'\nfirestoreDb=db;',sandbox);
  const first=await sandbox.cloudTransactTodayReview(before=>({revision:1,data:freshData(),applied:{phone:1}}));
  assert.equal(path,'voca_sync/today_review');
  assert.equal(first.revision,1);
  assert.equal(writes,1);
  await sandbox.cloudTransactTodayReview(before=>before);
  assert.equal(writes,1);
  let received;
  sandbox.cloudListenTodayReview(value=>received=value,err=>{throw err;});
  snapshotListener({exists:true,metadata:{hasPendingWrites:false,fromCache:false},data:()=>persisted});
  assert.equal(received.revision,1);
});

const { firstAttempts, freshTarget } = require('../today-review');
function completedWithRecall(remembered) {
  const data=freshData();start(data);
  for(let i=0;i<30;i++) rate(data,data.session.queue[0],i<remembered?'known':'again',day);
  finish(data,day);
  return data;
}
test('first-pass accuracy chooses 15/10/5 at exact 80% and 60% boundaries',()=>{
  for(const [remembered,target] of [[30,15],[24,15],[23,10],[18,10],[17,5],[0,5]]){
    const data=completedWithRecall(remembered);
    const next=addDays(day,1);
    assert.equal(freshTarget(data.session,next),target);
    start(data,next);
    assert.equal(data.session.queue.filter(id=>!data.cards[id]).length,target);
    assert.equal(data.session.queue.length,30);
  }
});
test('repeated misses and later success count as one initial miss, even beyond undo history limit',()=>{
  const data=freshData();start(data);
  for(let i=0;i<150;i++)rate(data,data.session.queue[0],'again',day);
  finish(data,day);
  assert.equal(Object.values(firstAttempts(data.session)).length,30);
  assert.equal(Object.values(firstAttempts(data.session)).filter(r=>r==='known').length,0);
  assert.equal(freshTarget(data.session,addDays(day,1)),5);
});
test('undo restores first-pass measurement and subsequent attempt can be rated again',()=>{
  const data=freshData();start(data);
  rate(data,'w0','again',day);
  assert.equal(firstAttempts(data.session).w0,'again');
  undo(data,day);
  assert.equal(firstAttempts(data.session).w0,undefined);
  rate(data,'w0','known',day);
  assert.equal(firstAttempts(data.session).w0,'known');
  undo(data,day);
  assert.equal(firstAttempts(data.session).w0,undefined);
});
test('old v2 history reconstructs first attempts without resetting today or inventing accuracy',()=>{
  const data=completedWithRecall(18);
  const old=JSON.parse(JSON.stringify(data));
  delete old.session.firstAttempts;
  for(const h of old.session.history){delete h.firstAttemptBefore;delete h.rating;}
  assert.equal(Object.values(firstAttempts(old.session)).filter(r=>r==='known').length,18);
  assert.equal(freshTarget(old.session,addDays(day,1)),10);
  assert.equal(start(old,day),false);
  assert.equal(old.session.completed.length,30);
  const short=freshData();start(short);rate(short,'w0','known',day);
  assert.equal(freshTarget(short.session,addDays(day,1)),10);
  assert.equal(freshTarget(data.session,addDays(day,2)),10);
});
test('exam taper caps fresh target, final days select familiar cards only, normal mode resumes',()=>{
  const data=freshData();start(data,'2027-01-08');finish(data,'2027-01-08');
  assert.equal(freshTarget(data.session,'2027-01-09'),5);
  start(data,'2027-01-09');
  assert.equal(data.session.queue.filter(id=>!data.cards[id]).length,5);
  finish(data,'2027-01-09');
  start(data,'2027-01-10');
  assert.equal(data.session.queue.filter(id=>!data.cards[id]).length,5);
  finish(data,'2027-01-10');
  start(data,'2027-01-13');
  assert.equal(data.session.queue.filter(id=>!data.cards[id]).length,0);
  assert.equal(data.session.queue.length,30);
  finish(data,'2027-01-13');
  assert.equal(freshTarget(data.session,'2027-01-14'),0);
  assert.equal(freshTarget(data.session,'2027-01-17'),10);
});
test('urgent failed due cards override the fresh quota and carryover is never dropped',()=>{
  const data=freshData();start(data);
  for(let i=0;i<30;i++)rate(data,data.session.queue[0],'again',day);
  const pending=data.session.queue.slice();
  start(data,addDays(day,1));
  assert.deepEqual(data.session.queue,pending);
  assert.equal(data.session.queue.length,30);
});
test('first-pass results synchronize consistently across two device transactions',()=>{
  const a=newSyncState(null,'adaptivePhone'),b=newSyncState(null,'adaptivePC');
  enact(a,{type:'ensure',day},ctx);
  let server=upload(a,blankRecord());server=upload(b,server);
  const id=server.data.session.queue[0];
  enact(a,{type:'rate',day,id,rating:'again'},ctx);
  server=upload(a,server);adopt(b,server);
  assert.equal(firstAttempts(b.base.data.session)[id],'again');
  enact(b,{type:'undo',day,target:undoToken(b.base.data.session.history.at(-1))},ctx);
  server=upload(b,server);adopt(a,server);
  assert.equal(firstAttempts(a.base.data.session)[id],undefined);
  enact(a,{type:'rate',day,id,rating:'known'},ctx);
  server=upload(a,server);adopt(b,server);
  assert.equal(firstAttempts(b.base.data.session)[id],'known');
});
