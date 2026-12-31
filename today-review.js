/* Today's fixed daily deck; its schedule is stored independently from global known words. */
(function () {
  'use strict';
  const STORAGE_KEY = 'voca_today_review_v1';
  const SYNC_KEY = 'voca_today_review_sync_v1';
  const GOAL = 30;
  const INTERVALS = [1, 2, 4, 7, 14, 30];
  const MAX_HISTORY = 100;
  function dayKey(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Seoul', year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
    return ['year','month','day'].map(type=>parts.find(p=>p.type===type).value).join('-');
  }
  function addDays(day, count) {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0,10);
  }
  function freshData() { return { version: 2, cards: {}, session: null }; }
  function validData(value) {
    if (!value || ![1,2].includes(value.version) || !value.cards || typeof value.cards !== 'object' || Array.isArray(value.cards)) return freshData();
    const session = value.version === 2 && value.session;
    return { version: 2, cards: value.cards, session: session && Array.isArray(session.queue) && Array.isArray(session.completed) && Array.isArray(session.history) ? session : null };
  }
  // Estimate recall from the first response to each distinct word, not eventual completion.
  // Existing v2 sessions can be reconstructed from their undo snapshots when evidence is available.
  function firstAttempts(session) {
    if (!session) return {};
    if (session.firstAttempts && typeof session.firstAttempts==='object' && !Array.isArray(session.firstAttempts)) return session.firstAttempts;
    const attempts={};
    for(let i=0;i<session.history.length;i++){
      const entry=session.history[i];
      if(!entry || !entry.id || Object.hasOwn(attempts,entry.id) || entry.prior?.lastDay===session.day) continue;
      const after=session.history[i+1]?.completed || session.completed;
      attempts[entry.id]=entry.rating || (after.includes(entry.id)?'known':'again');
    }
    session.firstAttempts=attempts;
    return attempts;
  }
  function freshTarget(previous, day) {
    // A short or missing previous session is not enough evidence to raise/lower the baseline.
    const observed=previous?.day===addDays(day,-1) ? Object.values(firstAttempts(previous)).filter(r=>r==='known'||r==='again') : [];
    const accuracy=observed.length>=10 ? observed.filter(r=>r==='known').length/observed.length : null;
    let target=accuracy===null?10:accuracy>=.8?15:accuracy>=.6?10:5;
    // Temporary exam taper; normal adaptive behavior resumes after the exam.
    if(day>='2027-01-09' && day<='2027-01-12')target=Math.min(target,5);
    if(day>='2027-01-13' && day<='2027-01-16')target=0;
    return target;
  }
  function startSession(data, words, day, tier = () => 3, known = new Set(), favorites = new Set()) {
    if (!words.length) return false;
    const pool = new Map(words.filter(w=>w?.id).map(w=>[w.id,w]));
    if (data.session?.day === day) return false; // stable daily list across reloads, edits and favorites
    const prev = data.session;
    const completed = !prev ? [...pool.keys()].filter(id=>data.cards[id]?.lastDay === day && data.cards[id]?.lastRating === 'known').slice(0,GOAL) : [];
    const selected = new Set(completed), queue = [];
    const cmp = (a,b) => tier(pool.get(a))-tier(pool.get(b)) ||
      Number(favorites.has(b))-Number(favorites.has(a)) ||
      pool.get(a).word.localeCompare(pool.get(b).word,'en') || String(a).localeCompare(String(b));
    function add(list, limit = GOAL) {
      for (const id of list) {
        if (selected.size >= limit) break;
        if (!pool.has(id) || selected.has(id)) continue;
        selected.add(id); queue.push(id);
      }
    }
    // Yesterday's unresolved cards come first; previous failed cards before unseen carryover.
    if (prev) {
      add(prev.queue.filter(id=>data.cards[id]?.lastRating==='again'));
      add(prev.queue);
    }
    const all = [...pool.keys()].filter(id=>!selected.has(id));
    // For migration from the previous mode, never drop already attempted misses.
    add(all.filter(id=>data.cards[id]?.lastRating!=='known' && data.cards[id]?.lastDay===day).sort(cmp));
    const due = all.filter(id=>data.cards[id] && data.cards[id].due<=day).sort((a,b)=>
      Number(data.cards[b].lastRating!=='known')-Number(data.cards[a].lastRating!=='known') ||
      String(data.cards[a].due).localeCompare(String(data.cards[b].due)) || cmp(a,b));
    const unseen = all.filter(id=>!data.cards[id] && !known.has(id)).sort(cmp);
    // Unfinished cards and overdue failed cards are always more important than fresh quota.
    add(due.filter(id=>data.cards[id].lastRating!=='known'));
    const target=freshTarget(prev,day);
    // Cards carried over without an attempt count as fresh exposure, not an additional fresh quota.
    const freshAlready=queue.filter(id=>!data.cards[id]&&!known.has(id)).length;
    const reserve=Math.min(Math.max(0,target-freshAlready),unseen.filter(id=>!selected.has(id)).length,GOAL-selected.size);
    add(due,GOAL-reserve);
    const taper=day>='2027-01-09'&&day<='2027-01-16';
    if(target>0) add(unseen,taper?selected.size+reserve:GOAL);
    add(due);
    if(taper) {
      // In the exam taper, fill from familiar cards before adding beyond the fresh target.
      add(all.filter(id=>!data.cards[id]&&known.has(id)).sort(cmp));
    } else {
      add(all.filter(id=>!data.cards[id]).sort(cmp));
    }
    add(all.filter(id=>data.cards[id]).sort((a,b)=>String(data.cards[a].due).localeCompare(String(data.cards[b].due))||cmp(a,b)));
    if(taper&&target>0) add(unseen); // only if there are too few familiar cards to fill 30

    // If the user has too few familiar cards in the final days, leave the smaller review deck
    // rather than introducing new material against the exam taper.
    data.session = { day, queue, completed, history: [], firstAttempts:{} };
    return true;
  }
  function rate(data, id, rating, day, actionId = null, allowRebase = false) {
    const s = data.session;
    if (!s || s.day!==day || (allowRebase ? !s.queue.includes(id) : s.queue[0]!==id) || !['again','known'].includes(rating)) return false;
    const prior = data.cards[id];
    const attempts=firstAttempts(s);
    const firstAttemptBefore=Object.hasOwn(attempts,id)?attempts[id]:null;
    // An already-attempted card imported from a partial old history has no proven first result.
    if(firstAttemptBefore===null && prior?.lastDay!==day) attempts[id]=rating;
    s.history.push({ id, actionId, rating, firstAttemptBefore, queue:s.queue.slice(), completed:s.completed.slice(), prior:prior ? {...prior} : null });
    if (s.history.length > MAX_HISTORY) s.history.shift();
    s.queue.splice(s.queue.indexOf(id),1);
    if (rating === 'again') {
      s.queue.push(id); // no count, no retry cap, repeat until right
      data.cards[id] = { firstDay:prior?.firstDay||day, lastDay:day, lastRating:'again', stage:0, due:day };
    } else {
      s.completed.push(id);
      const stage = prior?.lastRating==='again' ? 0 : Math.max(0, Math.min(INTERVALS.length-1, Number(prior?.stage)||0));
      data.cards[id] = { firstDay:prior?.firstDay||day, lastDay:day, lastRating:'known', stage:Math.min(stage+1,INTERVALS.length-1), due:addDays(day,INTERVALS[stage]) };
    }
    return true;
  }
  function undo(data, day) {
    const s=data.session;
    if (!s || s.day!==day || !s.history.length) return false;
    const attempts=firstAttempts(s);
    const last=s.history.pop();
    if(Object.hasOwn(last,'firstAttemptBefore')){
      if(last.firstAttemptBefore===null)delete attempts[last.id];
      else attempts[last.id]=last.firstAttemptBefore;
    }else if(last.prior?.lastDay!==day)delete attempts[last.id];
    s.queue=last.queue;
    s.completed=last.completed;
    if (last.prior) data.cards[last.id]=last.prior;
    else delete data.cards[last.id];
    return true;
  }
  // Durable per-device action queue, revisioned server record, and deterministic reconciliation.
  const copy = val=>JSON.parse(JSON.stringify(val));
  function blankRecord() { return { revision:0, applied:{}, data:freshData() }; }
  function checkedRecord(value) {
    if (!value || !Number.isInteger(value.revision) || value.revision<0 || !value.applied || !value.data || value.data.version!==2) throw new Error('Invalid today review cloud record');
    return value;
  }
  function mergeSeed(data, legacy) {
    legacy=validData(legacy);
    // First device keeps its full previous session, including undo history.
    if (!data.session && !Object.keys(data.cards).length) return copy(legacy);
    for (const [id,card] of Object.entries(legacy.cards)) {
      if (!card) continue;
      const old=data.cards[id];
      if (!old || card.lastDay>old.lastDay || (card.lastDay===old.lastDay && card.lastRating==='known' && old.lastRating!=='known')) data.cards[id]=copy(card);
    }
    if (!data.session || (legacy.session && legacy.session.day>data.session.day)) {
      if (legacy.session) data.session=copy(legacy.session);
    } else if (legacy.session?.day===data.session.day) {
      // Keep the server's 30 IDs; import matching completions without counting extra cards.
      const done=new Set(legacy.session.completed);
      const overlap=data.session.queue.filter(id=>done.has(id));
      const sharedAttempts=firstAttempts(data.session), legacyAttempts=firstAttempts(legacy.session);
      const sharedIds=new Set([...data.session.queue,...data.session.completed]);
      for(const [id,result] of Object.entries(legacyAttempts)){
        if(sharedIds.has(id)&&!Object.hasOwn(sharedAttempts,id)&&['known','again'].includes(result))sharedAttempts[id]=result;
      }
      if(overlap.length) {
        data.session.completed.push(...overlap);
        data.session.queue=data.session.queue.filter(id=>!done.has(id));
        data.session.history=[]; // old snapshots no longer match the merged queue
      }
    }
    return data;
  }
  function undoToken(entry) { return entry ? entry.actionId || JSON.stringify(entry) : null; }
  function applyActions(record, actions, context) {
    const next=copy(record||blankRecord());
    let changed=false;
    const rejected=[];
    for (const action of actions) {
      if ((next.applied[action.client]||0)>=action.seq) continue;
      let accepted=true;
      if (action.type==='seed') next.data=mergeSeed(next.data,action.legacy);
      else if (action.type==='ensure') {
        if(!next.data.session || next.data.session.day<action.day) {
          if (!context.words.length) throw new Error('Vocabulary not loaded');
          startSession(next.data,context.words,action.day,context.tier,context.known,context.favorites);
        }
      } else if (action.type==='rate') {
        accepted=rate(next.data,action.id,action.rating,action.day,action.client+':'+action.seq,true);
      } else if (action.type==='undo') {
        accepted=undoToken(next.data.session?.history.at(-1))===action.target && undo(next.data,action.day);
      }
      else throw new Error('Unknown review operation');
      if(!accepted) rejected.push(action.seq);
      next.applied[action.client]=action.seq;
      // Acknowledgements are committed even if an already completed card is skipped.
      changed=true;
    }
    if(changed) next.revision++;
    return { record:next,rejected };
  }
  function newSyncState(legacy,client) {
    return { client,seq:1,base:blankRecord(),pending:[{client,seq:1,type:'seed',legacy:validData(legacy)}] };
  }
  function adopt(sync, record) {
    record=checkedRecord(record);
    if(record.revision<sync.base.revision) return false;
    sync.base=copy(record);
    sync.pending=sync.pending.filter(a=>a.seq>(record.applied[a.client]||0));
    return true;
  }
  function enact(sync,action,context) {
    sync.pending.push({...action,client:sync.client,seq:++sync.seq,at:Date.now()});
    return applyActions(sync.base,sync.pending,context).record.data;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { GOAL, dayKey, addDays, freshData, validData, startSession, rate, undo, firstAttempts, freshTarget, blankRecord, newSyncState, adopt, enact, applyActions, undoToken, mergeSeed };
    return;
  }

  let data=freshData(), sync=null, bound=false, signature=null, animating=false;
  let connected=false, syncing=false, initialSync=false, retryTimer=null, connectionError=false, unsubscribe=null, networkRetry=0, reconnecting=false;
  const el=id=>document.getElementById(id);
  function context() { return { words:state.words, tier:frequency, known:state.knownWords, favorites:state.favorites }; }
  function project() { data=applyActions(sync.base,sync.pending,context()).record.data; }
  function persist() {
    try {
      localStorage.setItem(SYNC_KEY,JSON.stringify(sync));
      localStorage.setItem(STORAGE_KEY,JSON.stringify(data)); // compatibility/backup of prior version
    } catch (_) { showToast('오늘 학습 기록을 기기에 저장하지 못했습니다.'); }
  }
  function read() {
    try {
      const stored=JSON.parse(localStorage.getItem(SYNC_KEY)||'null');
      if (stored && stored.client && Number.isInteger(stored.seq) && Array.isArray(stored.pending)) {
        checkedRecord(stored.base);sync=stored;
        // Independent operation IDs even if another tab opens on the same browser.
        sync.client=crypto.randomUUID ? crypto.randomUUID() : Date.now()+'-'+Math.random().toString(36).slice(2);
        sync.seq=0;
      } else {
        const legacy=JSON.parse(localStorage.getItem(STORAGE_KEY)||'null');
        sync=newSyncState(legacy,crypto.randomUUID ? crypto.randomUUID() : Date.now()+'-'+Math.random().toString(36).slice(2));
      }
    } catch (_) { sync=newSyncState(null,Date.now()+'-'+Math.random().toString(36).slice(2)); }
    project();persist();
  }
  function enqueue(action) {
    data=enact(sync,action,context());persist();
    if(!connected&&action.type==='rate'&&!connectionError){connectionError=true;showToast('복습 기록은 기기에 저장됐어요. 연결되면 자동 동기화됩니다.');}
    flush();
  }
  function onRemote(record) {
    if(!record)return;
    try {
      if(adopt(sync,record)){project();persist();signature=null;}
      if(!sync.pending.length){initialSync=false;connectionError=false;networkRetry=0;}
      renderTodayReview();
    } catch(err){console.warn('[Today Review] sync read failed',err);}
  }
  function scheduleRetry() {
    if(retryTimer)return;
    retryTimer=setTimeout(()=>{retryTimer=null;connect();flush();},Math.min(30000,2000*2**Math.min(networkRetry++,4)));
  }
  async function flush() {
    if (!sync || !connected || syncing || !sync.pending.length) return;
    syncing=true;
    const batch=sync.pending.slice();
    let rejected=[];
    try {
      const result=await cloudTransactTodayReview(before=>{
        const base=before?checkedRecord(before):blankRecord();
        const next=applyActions(base,batch,context());rejected=next.rejected;
        return next.record;
      });
      onRemote(result);
      initialSync=false;connectionError=false;networkRetry=0;
      console.info('[Today Review] cloud synchronized',result.revision);
      if(rejected.length) showToast('다른 기기에서 변경된 복습 기록을 최신 상태로 맞췄습니다.');
    } catch(err){
      console.warn('[Today Review] cloud sync pending',err);
      if(!connectionError)showToast('복습 기록은 기기에 저장됐어요. 연결되면 자동 동기화됩니다.');
      initialSync=false;connectionError=true;scheduleRetry();
    } finally {
      syncing=false;renderTodayReview();
      if(sync.pending.length&&!connectionError)flush();
    }
  }
  function connect() {
    if(connected)return;
    if(typeof cloudListenTodayReview!=='function'||typeof cloudTransactTodayReview!=='function')return;
    unsubscribe=cloudListenTodayReview(onRemote,err=>{
      console.warn('[Today Review] listener failed',err);
      if(unsubscribe)unsubscribe();
      connected=false;initialSync=false;connectionError=true;scheduleRetry();renderTodayReview();
    });
    connected=!!unsubscribe;
    if(!connected) {
      // The app may have started offline; retry the existing Firebase connection when network returns.
      if(!reconnecting && navigator.onLine && typeof initCloudDB==='function') {
        reconnecting=true;
        Promise.resolve(initCloudDB()).then(()=>{
          reconnecting=false;
          if(state.isCloudSynced){connect();flush();}else scheduleRetry();
        }).catch(()=>{reconnecting=false;scheduleRetry();});
      }
      scheduleRetry();
    }
  }
  const frequency=w=>TOEFL_WORD_FREQUENCY[w.word.toLowerCase().trim()] || TOEFL_WORD_FREQUENCY[w.word.trim()] || 3;
  function current() { return state.words.find(w=>w.id===data.session?.queue[0]); }
  function toggleFavorite() {
    const w=current();
    if (!w || animating || initialSync || state.currentTab!=='tabToday') return;
    const on=!state.favorites.has(w.id);
    if (on) {
      state.favorites.add(w.id); w.isFavorite=true;
      if (!state.favCardStack.some(item=>item.id===w.id)) state.favCardStack.push(w);
    } else {
      state.favorites.delete(w.id); w.isFavorite=false;
      state.favCardStack=state.favCardStack.filter(item=>item.id!==w.id);
    }
    saveFavorites();
    if (state.isCloudSynced && typeof cloudToggleFavorite==='function') cloudToggleFavorite(w.id,on);
    showToast(on ? '"'+w.word+'" 찜 목록에 추가됨 ⭐' : '"'+w.word+'" 찜 해제됨');
    updateUI();
  }
  function rateTodayCard(direction,id=current()?.id) {
    if (state.currentTab!=='tabToday'||animating||initialSync||!id) return;
    if (data.session?.day!==dayKey()) { signature=null; renderTodayReview(); return; }
    if (data.session?.queue[0]!==id) return;
    animating=true;
    enqueue({type:'rate',id,rating:direction==='right'?'known':'again',day:dayKey()});
    const top=el('todayDeck').querySelector('.flashcard.stack-0');
    if (top) {
      top.dataset.swiping='true'; top.style.pointerEvents='none';
      void top.offsetWidth;
      top.style.transition='transform .24s ease-out, opacity .2s ease-out';
      top.style.transform='translate3d('+((direction==='right'?1:-1)*window.innerWidth*1.2)+'px,50px,0) rotate('+(direction==='right'?35:-35)+'deg)';
      top.style.opacity='0';
      const next=el('todayDeck').querySelector('.flashcard.stack-1');
      if (next) { next.style.transition='transform .24s ease-out, opacity .24s ease-out'; next.style.transform='translateY(0) scale(1)'; next.style.opacity='1'; }
    }
    setTimeout(()=>{animating=false; signature=null; renderTodayReview();},240);
  }
  function undoToday() {
    if (animating || initialSync || state.currentTab!=='tabToday') return;
    const target=undoToken(data.session?.history.at(-1));
    if(target && data.session.day===dayKey()){enqueue({type:'undo',day:dayKey(),target});signature=null;renderTodayReview();}
  }
  function init() {
    if (bound) return;
    bound=true; read();connect();
    initialSync=connected;
    if(initialSync)setTimeout(()=>{if(initialSync){initialSync=false;renderTodayReview();}},6000);
    flush();
    el('todayAgain').addEventListener('click',()=>rateTodayCard('left'));
    el('todayKnown').addEventListener('click',()=>rateTodayCard('right'));
    el('todayUndo').addEventListener('click',undoToday);
    el('todayFavorite').addEventListener('click',toggleFavorite);
    window.addEventListener('online',()=>{connect();flush();});
    // Merge any pending actions saved by a sibling tab instead of dropping them.
    window.addEventListener('storage',e=>{
      if(e.key!==SYNC_KEY || !e.newValue)return;
      try {
        const other=JSON.parse(e.newValue);checkedRecord(other.base);
        const pending=[...sync.pending,...(other.pending||[])];
        if(other.base.revision>=sync.base.revision)adopt(sync,other.base);
        const unique=new Map();
        for(const a of pending)if(a.seq>(sync.base.applied[a.client]||0))unique.set(a.client+':'+a.seq,a);
        sync.pending=[...unique.values()].sort((a,b)=>(a.at||0)-(b.at||0)||a.seq-b.seq);
        project();signature=null;renderTodayReview();flush();
      }catch(err){console.warn('[Today Review] local reconciliation failed',err);}
    });
    const newDay=()=>{connect();flush();if(state.currentTab==='tabToday')renderTodayReview();};
    window.addEventListener('focus',newDay);
    document.addEventListener('visibilitychange',newDay);
    document.addEventListener('keydown',e=>{
      if(state.currentTab!=='tabToday'||e.repeat||document.activeElement?.matches('input,textarea,select,button,[contenteditable]')||document.querySelector('#dbModal.show,#editWordModal.show'))return;
      if(['ArrowLeft','a','A'].includes(e.key)){e.preventDefault();rateTodayCard('left');}
      else if(['ArrowRight','d','D'].includes(e.key)){e.preventDefault();rateTodayCard('right');}
      else if(['ArrowDown','z','Z','Backspace'].includes(e.key)){e.preventDefault();undoToday();}
      else if(['f','F','s','S'].includes(e.key)){e.preventDefault();toggleFavorite();}
      else if(['ArrowUp',' '].includes(e.key)){e.preventDefault();el('todayDeck').querySelector('.flashcard.stack-0')?.click();}
    });
  }
  function renderTodayReview() {
    if (state.currentTab!=='tabToday'||!state.todayWordsReady||!el('todayDeck')||animating) return;
    init();
    const day=dayKey();
    if(state.words.length && (!data.session || data.session.day<day)) {enqueue({type:'ensure',day});signature=null;}
    const s=data.session?.day===day?data.session:null;
    const pool=new Map(state.words.map(w=>[w.id,w]));
    // A different device may still be fetching custom words. Never drop shared IDs locally.
    const queue=s?.queue||[], count=s?.completed.length||0, target=s ? count+queue.length : GOAL;
    el('todayProgressText').textContent=count+'/'+target;
    el('todayProgressBar').style.width=(target?count/target*100:0)+'%';
    el('todayProgressTrack').setAttribute('aria-valuenow',String(count));
    el('todayProgressTrack').setAttribute('aria-valuemax',String(target||GOAL));
    const w=pool.get(queue[0]), favorited=!!w&&state.favorites.has(w.id);
    el('todayAgain').disabled=!w||initialSync; el('todayKnown').disabled=!w||initialSync; el('todayFavorite').disabled=!w||initialSync;
    el('todayUndo').disabled=!s?.history.length||initialSync;
    el('todayFavorite').classList.toggle('active',favorited);
    el('todayFavorite').setAttribute('aria-pressed',String(favorited));
    const deck=el('todayDeck');
    const nextSignature=JSON.stringify([day,count,queue.slice(0,3).map(id=>[id,pool.get(id)?.word,pool.get(id)?.meaning]),!!s,initialSync]);
    if(signature===nextSignature){
      const star=deck.querySelector('.flashcard.stack-0 .card-fav-star');
      if(star) star.classList.toggle('is-fav',favorited);
      return;
    }
    signature=nextSignature;
    deck.replaceChildren();
    if(!w){
      const empty=document.createElement('div');empty.className='empty-stack-card';
      const title=document.createElement('h3'); title.textContent=queue.length?'단어를 동기화하는 중':s&&count?'오늘의 학습을 완료했어요!':s?'학습할 단어가 없습니다':'단어를 불러오는 중';
      empty.append(title);
      if(s&&count&&!queue.length){const p=document.createElement('p');p.textContent=count+'개 모두 기억했어요.';empty.append(p);}
      deck.append(empty);return;
    }
    const visible=queue.slice(0,3).reverse();
    visible.forEach((id,i)=>{
      const index=visible.length-1-i, word=pool.get(id);
      if(!word)return;
      const card=createFlashcardElement(word,index,index===0,'tabToday');
      card.querySelector('.swipe-badge.fav').textContent='모름';
      card.querySelector('.swipe-badge.know').textContent='기억남';
      deck.append(card);
      if(index===0)attachCardEvents(card,word,'tabToday');
    });
  }
  window.rateTodayCard=rateTodayCard;
  window.renderTodayReview=renderTodayReview;
})();
