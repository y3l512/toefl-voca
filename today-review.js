/* Today's fixed daily deck; its schedule is stored independently from global known words. */
(function () {
  'use strict';
  const STORAGE_KEY = 'voca_today_review_v1';
  const GOAL = 30;
  const INTERVALS = [1, 2, 4, 7, 14, 30];
  const MAX_HISTORY = 100;
  function dayKey(date = new Date()) {
    const n = v => String(v).padStart(2, '0');
    return date.getFullYear() + '-' + n(date.getMonth() + 1) + '-' + n(date.getDate());
  }
  function addDays(day, count) {
    const [year, month, date] = day.split('-').map(Number);
    return dayKey(new Date(year, month - 1, date + count, 12));
  }
  function freshData() { return { version: 2, cards: {}, session: null }; }
  function validData(value) {
    if (!value || ![1,2].includes(value.version) || !value.cards || typeof value.cards !== 'object' || Array.isArray(value.cards)) return freshData();
    const session = value.version === 2 && value.session;
    return { version: 2, cards: value.cards, session: session && Array.isArray(session.queue) && Array.isArray(session.completed) && Array.isArray(session.history) ? session : null };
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
    // Keep a small stream of fresh high-frequency words when possible, but never displace unfinished cards.
    const reserve = Math.min(5, unseen.filter(id=>!selected.has(id)).length, GOAL-selected.size);
    add(due,GOAL-reserve);
    add(unseen);
    add(due);
    add(all.filter(id=>!data.cards[id]).sort(cmp)); // legacy-known cards only when fresh/due are exhausted
    add(all.filter(id=>data.cards[id]).sort((a,b)=>String(data.cards[a].due).localeCompare(String(data.cards[b].due))||cmp(a,b)));
    data.session = { day, queue, completed, history: [] };
    return true;
  }
  function rate(data, id, rating, day) {
    const s = data.session;
    if (!s || s.day!==day || s.queue[0]!==id || !['again','known'].includes(rating)) return false;
    const prior = data.cards[id];
    s.history.push({ id, queue:s.queue.slice(), completed:s.completed.slice(), prior:prior ? {...prior} : null });
    if (s.history.length > MAX_HISTORY) s.history.shift();
    s.queue.shift();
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
    const last=s.history.pop();
    s.queue=last.queue;
    s.completed=last.completed;
    if (last.prior) data.cards[last.id]=last.prior;
    else delete data.cards[last.id];
    return true;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { GOAL, dayKey, addDays, freshData, validData, startSession, rate, undo };
    return;
  }

  let data=freshData(), bound=false, signature=null, animating=false;
  const el=id=>document.getElementById(id);
  function read() {
    try { data=validData(JSON.parse(localStorage.getItem(STORAGE_KEY)||'null')); } catch (_) { data=freshData(); }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (_) { showToast('오늘 학습 기록을 저장하지 못했습니다.'); }
  }
  const frequency=w=>TOEFL_WORD_FREQUENCY[w.word.toLowerCase().trim()] || TOEFL_WORD_FREQUENCY[w.word.trim()] || 3;
  function current() { return state.words.find(w=>w.id===data.session?.queue[0]); }
  function toggleFavorite() {
    const w=current();
    if (!w || animating || state.currentTab!=='tabToday') return;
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
    if (state.currentTab!=='tabToday'||animating||!id) return;
    if (data.session?.day!==dayKey()) { signature=null; renderTodayReview(); return; }
    if (!rate(data,id,direction==='right'?'known':'again',dayKey())) return;
    save();
    animating=true;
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
    if (animating || state.currentTab!=='tabToday') return;
    if (undo(data,dayKey())) { save(); signature=null; renderTodayReview(); }
  }
  function init() {
    if (bound) return;
    bound=true; read();
    el('todayAgain').addEventListener('click',()=>rateTodayCard('left'));
    el('todayKnown').addEventListener('click',()=>rateTodayCard('right'));
    el('todayUndo').addEventListener('click',undoToday);
    el('todayFavorite').addEventListener('click',toggleFavorite);
    window.addEventListener('storage', e=>{if(e.key===STORAGE_KEY){read(); signature=null; renderTodayReview();}});
    const newDay=()=>{if(state.currentTab==='tabToday' && data.session?.day!==dayKey()) renderTodayReview();};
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
    if (state.currentTab!=='tabToday'||!el('todayDeck')||animating) return;
    init();
    const day=dayKey();
    if(startSession(data,state.words,day,frequency,state.knownWords,state.favorites)) {save();signature=null;}
    const s=data.session?.day===day?data.session:null;
    const pool=new Map(state.words.map(w=>[w.id,w]));
    // If a word is removed from the source, skip it instead of creating an impossible card.
    if(s && s.queue.some(id=>!pool.has(id))) { s.queue=s.queue.filter(id=>pool.has(id)); s.history=[]; save(); }
    const queue=s?.queue||[], count=s?.completed.length||0, target=s ? count+queue.length : GOAL;
    el('todayProgressText').textContent=count+'/'+target;
    el('todayProgressBar').style.width=(target?count/target*100:0)+'%';
    el('todayProgressTrack').setAttribute('aria-valuenow',String(count));
    el('todayProgressTrack').setAttribute('aria-valuemax',String(target||GOAL));
    const w=pool.get(queue[0]), favorited=!!w&&state.favorites.has(w.id);
    el('todayAgain').disabled=!w; el('todayKnown').disabled=!w; el('todayFavorite').disabled=!w;
    el('todayUndo').disabled=!s?.history.length;
    el('todayFavorite').classList.toggle('active',favorited);
    el('todayFavorite').setAttribute('aria-pressed',String(favorited));
    const deck=el('todayDeck');
    const nextSignature=JSON.stringify([day,count,queue.slice(0,3).map(id=>[id,pool.get(id)?.word,pool.get(id)?.meaning]),!!s]);
    if(signature===nextSignature){
      const star=deck.querySelector('.flashcard.stack-0 .card-fav-star');
      if(star) star.classList.toggle('is-fav',favorited);
      return;
    }
    signature=nextSignature;
    deck.replaceChildren();
    if(!w){
      const empty=document.createElement('div');empty.className='empty-stack-card';
      const title=document.createElement('h3'); title.textContent=s&&count?'오늘의 학습을 완료했어요!':s?'학습할 단어가 없습니다':'단어를 불러오는 중';
      empty.append(title);
      if(s&&count){const p=document.createElement('p');p.textContent=count+'개 모두 기억했어요.';empty.append(p);}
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
