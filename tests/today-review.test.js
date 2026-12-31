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
  assert.equal(data.session.queue.filter(id=>data.cards[id]).length,25);
  assert.equal(data.session.queue.filter(id=>!data.cards[id]).length,5);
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
