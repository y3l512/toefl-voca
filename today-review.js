/* Today mode: isolated, device-local spaced review. Existing word/favorite/known data is read-only here. */
(function () {
  'use strict';

  const STORAGE_KEY = 'voca_today_review_v1';
  const DEFAULT_GOAL = 30;
  const GOALS = [10, 20, 30, 40, 50, 60];
  const INTERVALS = [1, 2, 4, 7, 14, 30];

  function dayKey(date = new Date()) {
    const n = v => String(v).padStart(2, '0');
    return date.getFullYear() + '-' + n(date.getMonth() + 1) + '-' + n(date.getDate());
  }
  function addDays(day, count) {
    const [year, month, date] = day.split('-').map(Number);
    const result = new Date(year, month - 1, date + count, 12);
    return dayKey(result);
  }
  function freshData() { return { version: 1, goal: DEFAULT_GOAL, cards: {} }; }
  function validData(value) {
    if (!value || value.version !== 1 || !value.cards || typeof value.cards !== 'object' || Array.isArray(value.cards)) return freshData();
    return { version: 1, goal: GOALS.includes(value.goal) ? value.goal : DEFAULT_GOAL, cards: value.cards };
  }
  function stats(data, day, eligibleIds) {
    const records = Object.entries(data.cards).filter(([id, record]) => record && record.lastDay === day && (!eligibleIds || eligibleIds.has(id)));
    const learned = records.filter(([, record]) => record.firstDay === day).length;
    return { total: records.length, learned, reviewed: records.length - learned };
  }
  function candidates(words, data, day, tier = () => 3, known = new Set()) {
    const unique = new Map();
    for (const word of words) if (word && word.id && !unique.has(word.id)) unique.set(word.id, word);
    const ids = new Set(unique.keys());
    const progress = stats(data, day, ids);
    const compare = (a, b) => tier(a) - tier(b) || a.word.localeCompare(b.word, 'en') || String(a.id).localeCompare(String(b.id));
    const due = [], newWords = [], retries = [];
    for (const word of unique.values()) {
      const card = data.cards[word.id];
      if (!card) { newWords.push(word); continue; }
      if (card.lastDay === day) {
        if (card.lastRating === 'again' && card.attemptsToday < 2) retries.push(word);
      } else if (card.due <= day) due.push(word);
    }
    // Due cards and unseen cards retain TOEFL frequency priority. Legacy known cards are never cleared.
    due.sort(compare);
    newWords.sort((a, b) => Number(known.has(a.id)) - Number(known.has(b.id)) || compare(a, b));
    retries.sort((a, b) => (data.cards[a.id].retryAfter || 0) - (data.cards[b.id].retryAfter || 0) || compare(a, b));
    const readyRetry = retries.find(word => progress.total >= data.cards[word.id].retryAfter);
    const nextUnique = progress.total < data.goal ? (due[0] || newWords[0]) : null;
    // A failed card reappears after three other cards when possible, at most once today.
    return { word: readyRetry || nextUnique || retries[0] || null, due: due.length, retries: retries.length, progress };
  }
  function rate(data, id, rating, day, eligibleIds) {
    if (!['again', 'hard', 'known'].includes(rating)) throw new Error('Invalid review rating');
    const prior = data.cards[id];
    const sameDay = prior && prior.lastDay === day;
    const attemptsToday = sameDay ? (prior.attemptsToday || 1) + 1 : 1;
    const progress = stats(data, day, eligibleIds);
    const totalAfter = progress.total + (sameDay ? 0 : 1);
    const stage = Math.max(0, Math.min(INTERVALS.length - 1, Number(prior?.stage) || 0));
    let nextStage = 0, due = addDays(day, 1), retryAfter = 0;
    if (rating === 'known') {
      due = addDays(day, INTERVALS[stage]);
      nextStage = Math.min(stage + 1, INTERVALS.length - 1);
    } else if (rating === 'again' && attemptsToday === 1) {
      due = day;
      retryAfter = totalAfter + 3;
    }
    const item = { firstDay: prior?.firstDay || day, lastDay: day, lastRating: rating, attemptsToday, due, stage: nextStage, retryAfter };
    data.cards[id] = item;
    return item;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { dayKey, addDays, freshData, validData, stats, candidates, rate, INTERVALS, GOALS };
    return;
  }

  let data = freshData();
  let bound = false, currentId = null, currentDay = null, currentCard = null, finishedDay = null;
  const el = id => document.getElementById(id);
  function read() {
    try { data = validData(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')); }
    catch (_) { data = freshData(); }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); return true; }
    catch (_) { showToast('오늘 학습 기록을 이 기기에 저장하지 못했습니다.'); return false; }
  }
  function frequency(word) {
    return TOEFL_WORD_FREQUENCY[word.word.toLowerCase().trim()] || TOEFL_WORD_FREQUENCY[word.word.trim()] || 3;
  }
  function clearCard() { currentId = null; currentCard = null; }
  function reveal(card) {
    card.classList.add('is-revealed');
    const hint = card.querySelector('.hint-text');
    if (hint) hint.textContent = '기억한 정도를 선택하세요';
  }
  function grade(rating) {
    if (state.currentTab !== 'tabToday' || !currentId || !currentCard) return;
    const day = dayKey();
    if (currentDay !== day) { clearCard(); renderTodayReview(); return; }
    if (!currentCard.classList.contains('is-revealed')) { reveal(currentCard); return; }
    const ids = new Set(state.words.map(w => w.id));
    rate(data, currentId, rating, day, ids);
    save();
    clearCard();
    renderTodayReview();
  }
  function bindCard(card) {
    let down = null, moved = false, suppress = false;
    card.addEventListener('pointerdown', e => {
      if (e.target.closest('button') || e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
      moved = false;
      card.setPointerCapture?.(e.pointerId);
    });
    card.addEventListener('pointermove', e => {
      if (!down || e.pointerId !== down.id) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) moved = true;
      if (!moved) return;
      card.style.transition = 'none';
      card.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) rotate(' + dx * 0.07 + 'deg)';
      card.classList.toggle('swiping-left', dx < -50);
      card.classList.toggle('swiping-right', dx > 50);
    });
    function end(e, cancelled) {
      if (!down || e.pointerId !== down.id) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      down = null;
      card.style.transition = '';
      card.style.transform = '';
      card.classList.remove('swiping-left', 'swiping-right');
      if (moved) {
        suppress = true;
        setTimeout(() => { suppress = false; }, 250);
      }
      if (!cancelled && Math.abs(dx) >= 85 && Math.abs(dx) > Math.abs(dy) * 1.2) grade(dx < 0 ? 'again' : 'known');
    }
    card.addEventListener('pointerup', e => end(e, false));
    card.addEventListener('pointercancel', e => end(e, true));
    card.addEventListener('click', e => {
      if (suppress || e.target.closest('button')) return;
      if (card.classList.contains('is-revealed')) {
        card.classList.remove('is-revealed');
        card.querySelector('.hint-text').textContent = 'Tap to reveal';
      } else reveal(card);
    });
  }
  function init() {
    if (bound) return;
    bound = true;
    read();
    el('todayGoal').value = String(data.goal);
    el('todayGoal').addEventListener('change', e => {
      const goal = Number(e.target.value);
      if (!GOALS.includes(goal)) return;
      data.goal = goal;
      finishedDay = null;
      save(); clearCard(); renderTodayReview();
    });
    el('todayAgain').addEventListener('click', () => grade('again'));
    el('todayHard').addEventListener('click', () => grade('hard'));
    el('todayKnown').addEventListener('click', () => grade('known'));
    el('todayFinish').addEventListener('click', () => {
      finishedDay = dayKey(); clearCard(); renderTodayReview();
    });
    el('todayContinue').addEventListener('click', () => {
      finishedDay = null; renderTodayReview();
    });
    window.addEventListener('storage', event => {
      if (event.key === STORAGE_KEY) { read(); clearCard(); renderTodayReview(); }
    });
    const checkDay = () => {
      if (state.currentTab === 'tabToday' && currentDay !== dayKey()) { clearCard(); renderTodayReview(); }
    };
    window.addEventListener('focus', checkDay);
    document.addEventListener('visibilitychange', checkDay);
    document.addEventListener('keydown', e => {
      if (state.currentTab !== 'tabToday' || !currentCard || e.repeat || document.activeElement?.matches('input, textarea, select, button, [contenteditable]') || document.querySelector('#dbModal.show, #editWordModal.show')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); grade('again'); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); grade('known'); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); grade('hard'); }
      else if (e.key === ' ' || e.key === 'ArrowUp') { e.preventDefault(); reveal(currentCard); }
    });
  }
  function renderTodayReview() {
    if (state.currentTab !== 'tabToday' || !el('todayDeck')) return;
    init();
    const day = dayKey();
    if (currentDay !== day) { clearCard(); finishedDay = null; }
    currentDay = day;
    const result = candidates(state.words, data, day, frequency, state.knownWords);
    const progress = result.progress;
    const achieved = progress.total >= data.goal;
    const current = finishedDay === day ? null : result.word;
    el('todayGoal').value = String(data.goal);
    el('todayProgressText').textContent = progress.total + ' / ' + data.goal + '개';
    el('todayProgressBar').style.width = Math.min(100, progress.total / data.goal * 100) + '%';
    el('todayProgressTrack').setAttribute('aria-valuenow', String(Math.min(progress.total, data.goal)));
    el('todayProgressTrack').setAttribute('aria-valuemax', String(data.goal));
    el('todayNewCount').textContent = progress.learned + '개';
    el('todayReviewCount').textContent = progress.reviewed + '개';
    el('todayDueCount').textContent = (result.due + result.retries) + '개 남음';
    el('headerTitle').textContent = '오늘의 단어';
    el('headerSubtitle').textContent = achieved ? '오늘 목표 달성!' : '오늘의 신규 학습과 복습';
    const pill = el('cardProgressPill');
    pill.textContent = progress.total + '/' + data.goal;
    pill.style.display = 'inline-flex';
    el('todayFinish').hidden = !(achieved && result.retries > 0 && current);
    el('todayControls').hidden = !current;
    el('todayContinue').hidden = !(finishedDay === day && result.retries > 0);
    const deck = el('todayDeck');
    if (!current) {
      {
        clearCard();
        deck.replaceChildren();
        const empty = document.createElement('div');
        empty.className = 'empty-stack-card today-empty';
        const title = document.createElement('h3'), desc = document.createElement('p');
        title.textContent = achieved ? '오늘 목표를 달성했어요!' : state.words.length ? '오늘의 학습을 마쳤어요' : '단어를 불러오는 중';
        desc.textContent = achieved
          ? progress.total + '개 학습 완료 · 남은 복습은 다음 학습에 이어집니다.'
          : state.words.length ? '현재 복습할 단어가 없습니다.' : '단어장이 준비되면 바로 시작할 수 있어요.';
        empty.append(title, desc);
        deck.appendChild(empty);
      }
      return;
    }
    if (currentId === current.id && currentCard && deck.contains(currentCard)) return;
    currentId = current.id;
    const card = createFlashcardElement(current, 0, true, 'tabToday');
    card.classList.add('today-flashcard');
    card.querySelector('.swipe-badge.fav').textContent = '모름';
    card.querySelector('.swipe-badge.know').textContent = '기억남';
    const star = card.querySelector('.card-fav-star');
    if (star) {
      star.style.visibility = 'hidden'; // Today ratings must not toggle the old Favorites list.
    }
    deck.replaceChildren(card);
    currentCard = card;
    bindCard(card);
  }
  window.renderTodayReview = renderTodayReview;
})();
