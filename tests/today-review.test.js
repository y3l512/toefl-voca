const { test } = require('node:test');
const assert = require('node:assert/strict');
const { freshData, validData, candidates, rate, stats, addDays } = require('../today-review');
const words = Array.from({length: 45}, (_, i) => ({id: 'w'+i, word: 'word'+String(i).padStart(2,'0'), tier: i<20 ? 1 : 2}));
const ids = new Set(words.map(w=>w.id));
const tier = w=>w.tier;
const d = '2026-12-31';
const select = (data, day=d, known=new Set())=>candidates(words,data,day,tier,known);
test('30 distinct words, frequency order, daily cap, no mutation of source',()=>{
  const data=freshData(), snapshot=JSON.stringify(words);
  for(let i=0;i<30;i++){
    const next=select(data).word;
    assert.equal(next.id,'w'+i);
    rate(data,next.id,'known',d,ids);
  }
  assert.equal(select(data).word,null);
  assert.deepEqual(stats(data,d,ids),{total:30,learned:30,reviewed:0});
  assert.equal(JSON.stringify(words),snapshot);
});
test('due first next day, legacy known deprioritized, unchanged',()=>{
  const data=freshData(), known=new Set(['w0']);
  assert.equal(select(data,d,known).word.id,'w1');
  rate(data,'w35','hard',d,ids);
  assert.equal(select(data,addDays(d,1),known).word.id,'w35');
  rate(data,'w35','known',addDays(d,1),ids);
  assert.deepEqual(stats(data,addDays(d,1),ids),{total:1,learned:0,reviewed:1});
  assert.deepEqual([...known],['w0']);
});
test('again after 3 other distinct words, repeat not counted; second miss tomorrow',()=>{
  const data=freshData();
  rate(data,'w0','again',d,ids);
  for(let i=1;i<=3;i++){
    assert.equal(select(data).word.id,'w'+i);
    rate(data,'w'+i,'known',d,ids);
  }
  assert.equal(select(data).word.id,'w0');
  assert.equal(rate(data,'w0','again',d,ids).due,'2027-01-01');
  assert.equal(select(data).progress.total,4);
  assert.equal(select(data).word.id,'w4');
});
test('correct intervals D+1, D+3, D+7, reset on hard',()=>{
  const data=freshData();
  assert.equal(rate(data,'w0','known',d).due,'2027-01-01');
  assert.equal(rate(data,'w0','known','2027-01-01').due,'2027-01-03');
  assert.equal(rate(data,'w0','known','2027-01-03').due,'2027-01-07');
  assert.equal(rate(data,'w0','hard','2027-01-07').due,'2027-01-08');
  assert.equal(rate(data,'w0','known','2027-01-08').due,'2027-01-09');
});
test('custom goal respected, repeat after goal still available, invalid data defaults',()=>{
  const data=freshData(); data.goal=10;
  for(let i=0;i<9;i++)rate(data,'w'+i,'known',d,ids);
  rate(data,'w9','again',d,ids);
  assert.equal(select(data).word.id,'w9');
  rate(data,'w9','known',d,ids);
  assert.equal(select(data).word,null);
  assert.equal(select(data).progress.total,10);
  assert.equal(validData({version:1,goal:5,cards:{}}).goal,30);
});
