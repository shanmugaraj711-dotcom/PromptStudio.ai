/* DevOps Kit quiz layer (Step 3).
 *
 * Sits on the sim2 quiz runner: SIM2.createRunner scores answers;
 * this file owns everything around it —
 *   - spaced return (Day 1 / Day 4 / Day 14) in localStorage,
 *   - honest mastery (New -> Getting there -> Solid -> Mastered),
 *   - modes: Review, Timed, Section, Review-Mistakes,
 *   - module checkpoints with an 80% gate,
 *   - the quiz page UI (one question per card, rationale after each
 *     answer in Review mode, end reveal in Timed/checkpoint mode).
 *
 * No fake scores: every number shown comes from answers the learner
 * actually gave. First-try score is tracked separately from the
 * retry score, and mastery only moves on real answers.
 */
(function (global) {
  'use strict';

  var DAY = 24 * 60 * 60 * 1000;
  var INTERVALS = [1, 4, 14]; /* days: miss -> +1, then +4, then +14, then graduated */
  var GATE = 0.8;
  var STORE_KEY = 'quiz:v1';

  function nowDefault() { return Date.now(); }

  /* ---------------- store ----------------
   * storage: anything with getItem/setItem (localStorage in the
   * browser, an in-memory shim in tests). clock: () -> ms epoch.
   *
   * Per question record:
   *   { lesson, phase, skill, stage (0..3, 3 = graduated),
   *     due (ms epoch | null), seen, attempts, correct, firstCorrect,
   *     lastResult, mastered }
   * Per lesson record:
   *   { attempts, best (0..1), last (0..1), solid, mastered }
   * Per checkpoint record:
   *   { attempts, best (0..1), passed }
   */
  function createStore(storage, clock) {
    var now = clock || nowDefault;
    var data = load();

    function blank() { return { v: 1, q: {}, lessons: {}, checkpoints: {}, tuning: {} }; }
    function load() {
      try {
        var raw = storage.getItem(STORE_KEY);
        if (!raw) return blank();
        var d = JSON.parse(raw);
        if (!d || d.v !== 1) return blank();
        d.q = d.q || {}; d.lessons = d.lessons || {};
        d.checkpoints = d.checkpoints || {}; d.tuning = d.tuning || {};
        return d;
      } catch (e) { return blank(); }
    }
    function save() {
      try { storage.setItem(STORE_KEY, JSON.stringify(data)); } catch (e) { /* private mode: keep in-memory */ }
    }

    /* Honest activity log for the streak (Gemini-fix 2026-12-08):
       one entry per device-local day with a real pass event — a
       correct answer, or a completed review question. Written
       through the same injected storage/clock as the quiz store. */
    function markActivity() {
      try {
        var d = new Date(now());
        var m = d.getMonth() + 1, day = d.getDate();
        var key = d.getFullYear() + '-' + (m < 10 ? '0' : '') + m +
          '-' + (day < 10 ? '0' : '') + day;
        var log = { v: 1, dates: {} };
        var raw = storage.getItem('dk-activity-v1');
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.dates) log = parsed;
        }
        log.dates[key] = (log.dates[key] || 0) + 1;
        storage.setItem('dk-activity-v1', JSON.stringify(log));
      } catch (e) { /* activity log is best-effort */ }
    }
    function qrec(qid) {
      if (!data.q[qid]) {
        data.q[qid] = { lesson: '', phase: '', skill: '', stage: 0, due: null,
          seen: 0, attempts: 0, correct: 0, firstCorrect: false, lastResult: null, mastered: false };
      }
      return data.q[qid];
    }

    /* Record one answered question. meta: {lesson, phase, skill}.
     * context: 'lesson' | 'checkpoint' | 'review' | 'section'.
     * SRS rule: a miss sends the question to Day 1 (stage 0, due +1d).
     * A correct answer climbs one stage: stage 0 -> due +4d,
     * stage 1 -> due +14d, stage 2 -> graduated (no due date).
     * A correct answer in a checkpoint or at stage 2+ marks the
     * question mastered (mixed/returned proof, not same-day proof). */
    function recordAnswer(qid, correct, meta, context) {
      var r = qrec(qid);
      meta = meta || {};
      if (meta.lesson) r.lesson = meta.lesson;
      if (meta.phase) r.phase = meta.phase;
      if (meta.skill) r.skill = meta.skill;
      r.seen += 1;
      r.attempts += 1;
      if (r.attempts === 1) r.firstCorrect = !!correct;
      r.lastResult = !!correct;
      if (correct) {
        r.correct += 1;
        if (context === 'checkpoint' || r.stage >= 2) r.mastered = true;
        if (r.stage >= 2) { r.stage = 3; r.due = null; }
        else { r.stage += 1; r.due = now() + INTERVALS[r.stage] * DAY; }
      } else {
        r.stage = 0;
        r.due = now() + INTERVALS[0] * DAY;
        r.mastered = false;
      }
      if (correct || context === 'review') markActivity();
      save();
      return r;
    }

    /* One passed question per finished lesson enters the return
     * queue as a sample (stage 1, due +4d) so good answers are
     * re-checked too, not only misses. */
    function samplePassed(qid, meta) {
      var r = qrec(qid);
      if (r.seen > 0 && r.stage > 0) return r; /* already in the queue */
      meta = meta || {};
      if (meta.lesson) r.lesson = meta.lesson;
      if (meta.phase) r.phase = meta.phase;
      if (meta.skill) r.skill = meta.skill;
      r.stage = 1;
      r.due = now() + INTERVALS[1] * DAY;
      save();
      return r;
    }

    function dueItems() {
      var t = now();
      return Object.keys(data.q).filter(function (qid) {
        var r = data.q[qid];
        return r.due != null && r.due <= t && r.stage < 3;
      }).sort(function (a, b) { return data.q[a].due - data.q[b].due; });
    }

    function dueCount() { return dueItems().length; }

    function missedItems() {
      return Object.keys(data.q).filter(function (qid) {
        return data.q[qid].lastResult === false;
      });
    }

    /* Queued for a future Day 1/4/14 return but not due yet. */
    function waitingItems() {
      var t = now();
      return Object.keys(data.q).filter(function (qid) {
        var r = data.q[qid];
        return r.due != null && r.due > t && r.stage < 3;
      }).sort(function (a, b) { return data.q[a].due - data.q[b].due; });
    }

    function waitingCount() { return waitingItems().length; }

    /* Any quiz history at all (answered questions or finished runs).
     * Distinguishes a returning learner with a clear queue from a
     * first-time visitor who has never taken a quiz. */
    function hasHistory() {
      return Object.keys(data.q).length > 0 ||
        Object.keys(data.lessons).length > 0 ||
        Object.keys(data.checkpoints).length > 0;
    }

    function recordLessonResult(slug, score, total, firstScore) {
      var l = data.lessons[slug] || { attempts: 0, best: 0, last: 0, solid: false, mastered: false };
      l.attempts += 1;
      l.last = total ? score / total : 0;
      l.lastFirst = total ? (firstScore || 0) / total : 0;
      if (l.last > l.best) l.best = l.last;
      if (total && score === total) l.solid = true;
      data.lessons[slug] = l;
      refreshLessonMastery(slug);
      save();
      return l;
    }

    function lessonQuestions(slug) {
      return Object.keys(data.q).filter(function (qid) { return data.q[qid].lesson === slug; });
    }

    /* Mastered = Solid (100% on the lesson quiz) AND every question
     * of the lesson has been answered correctly again later — in a
     * checkpoint or a spaced return (record.mastered). */
    function refreshLessonMastery(slug) {
      var l = data.lessons[slug];
      if (!l || !l.solid) return false;
      var qs = lessonQuestions(slug);
      var m = qs.length > 0 && qs.every(function (qid) { return data.q[qid].mastered; });
      l.mastered = m;
      return m;
    }

    function lessonMastery(slug) {
      var l = data.lessons[slug];
      if (!l || !l.attempts) return 'new';
      if (l.mastered) return 'mastered';
      if (l.solid) return 'solid';
      return 'getting';
    }

    function recordCheckpointResult(id, score, total) {
      var c = data.checkpoints[id] || { attempts: 0, best: 0, passed: false };
      c.attempts += 1;
      var pct = total ? score / total : 0;
      if (pct > c.best) c.best = pct;
      if (pct >= GATE) c.passed = true;
      data.checkpoints[id] = c;
      Object.keys(data.lessons).forEach(refreshLessonMastery);
      save();
      return { passed: pct >= GATE, pct: pct, best: c.best, attempts: c.attempts };
    }

    function checkpointState(id) {
      var c = data.checkpoints[id];
      if (!c) return { attempts: 0, best: 0, passed: false };
      return { attempts: c.attempts, best: c.best, passed: c.passed };
    }

    function setTuning(qid, dir) { /* 'easy' | 'hard' | null */
      if (dir) data.tuning[qid] = dir; else delete data.tuning[qid];
      save();
    }
    function getTuning(qid) { return data.tuning[qid] || null; }

    function questionState(qid) { return data.q[qid] || null; }
    function lessonState(slug) { return data.lessons[slug] || null; }

    return {
      recordAnswer: recordAnswer,
      samplePassed: samplePassed,
      dueItems: dueItems,
      dueCount: dueCount,
      missedItems: missedItems,
      waitingItems: waitingItems,
      waitingCount: waitingCount,
      hasHistory: hasHistory,
      recordLessonResult: recordLessonResult,
      recordCheckpointResult: recordCheckpointResult,
      checkpointState: checkpointState,
      lessonMastery: lessonMastery,
      lessonState: lessonState,
      questionState: questionState,
      setTuning: setTuning,
      getTuning: getTuning,
      _data: function () { return data; },
      _save: save
    };
  }

  /* ---------------- session builder ----------------
   * bank: {lesson, phase, title, questions:[...]} (lesson bank) or a
   * checkpoint bank {id, phase, questions:[...]}.
   * modes:
   *   review   - every question, untimed, rationale after each answer
   *   timed    - every question, timer on, answers revealed at the end
   *   section  - only questions with the chosen skill tag (or one
   *              lesson's slice of a checkpoint bank)
   *   mistakes - only missed + due questions (needs the store)
   */
  function buildSession(bank, mode, opts) {
    opts = opts || {};
    var qs = (bank.questions || []).slice();
    if (mode === 'section') {
      if (opts.skill) qs = qs.filter(function (q) { return q.skill === opts.skill; });
      if (opts.lesson) qs = qs.filter(function (q) { return (q.lesson || bank.lesson) === opts.lesson; });
    } else if (mode === 'mistakes' && opts.store) {
      var wanted = {};
      opts.store.dueItems().forEach(function (id) { wanted[id] = true; });
      opts.store.missedItems().forEach(function (id) { wanted[id] = true; });
      qs = qs.filter(function (q) { return wanted[q.id]; });
    }
    if (opts.shuffle) {
      var rnd = opts.rng || Math.random;
      for (var i = qs.length - 1; i > 0; i--) {
        var j = Math.floor(rnd() * (i + 1));
        var tmp = qs[i]; qs[i] = qs[j]; qs[j] = tmp;
      }
    }
    return {
      mode: mode,
      reveal: mode === 'timed' ? 'end' : 'immediate',
      questions: qs,
      secondsPerQuestion: mode === 'timed' ? (opts.secondsPerQuestion || 90) : 0
    };
  }

  function skillsOf(bank) {
    var seen = {}, out = [];
    (bank.questions || []).forEach(function (q) {
      if (q.skill && !seen[q.skill]) { seen[q.skill] = true; out.push(q.skill); }
    });
    return out;
  }

  /* Checkpoint fail -> targeted review list: the lessons the wrong
   * answers came from, with counts. Honest: only from real answers
   * in this run. ONE grouping (by lesson) so the counts always sum
   * to the missed total: cross-lesson checkpoint questions (no
   * lesson of their own) go in a single "mixed" bucket instead of
   * leaking into a second, skill-keyed grouping. */
  var MIXED_KEY = '__mixed__';
  function reviewList(questions, answersById, fallbackLesson) {
    var byLesson = {};
    questions.forEach(function (q) {
      var a = answersById[q.id];
      if (a && a.answered && !a.correct) {
        var key = q.lesson || fallbackLesson || MIXED_KEY;
        byLesson[key] = (byLesson[key] || 0) + 1;
      }
    });
    return Object.keys(byLesson).map(function (k) {
      return { key: k, missed: byLesson[k], mixed: k === MIXED_KEY };
    }).sort(function (a, b) {
      if (a.mixed !== b.mixed) return a.mixed ? 1 : -1;
      return b.missed - a.missed;
    });
  }

  var API = {
    createStore: createStore,
    buildSession: buildSession,
    skillsOf: skillsOf,
    reviewList: reviewList,
    GATE: GATE,
    INTERVALS: INTERVALS,
    DAY: DAY,
    STORE_KEY: STORE_KEY
  };

  if (typeof module !== 'undefined' && module.exports) { module.exports = API; }
  global.Quiz = API;

  /* ---------------- browser UI ---------------- */
  if (typeof document === 'undefined') return;

  var KIND_LABEL = {
    prediction: 'Predict the output',
    fix: 'Fix the error',
    scenario: 'Real-world call',
    typed: 'Type it from memory',
    review: 'Mixed review'
  };
  var MASTERY_LABEL = {
    new: 'Not tried yet', getting: 'Getting there', solid: 'Solid', mastered: 'Mastered'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtCode(s) { return esc(s); }

  function browserStore() {
    var st;
    try { st = global.localStorage; st.getItem(STORE_KEY); }
    catch (e) {
      var mem = {};
      st = { getItem: function (k) { return mem[k] || null; }, setItem: function (k, v) { mem[k] = v; } };
    }
    return createStore(st);
  }

  /* Mount a quiz session UI.
   * cfg: { bank, kind: 'lesson'|'checkpoint'|'review',
   *        lessonTitle, backHref, backLabel,
   *        banksByLesson: {slug: bank} (review page only),
   *        ownsPhase: function(phase)->bool (review page only) }
   */
  function mount(root, cfg) {
    var store = browserStore();
    var bank = cfg.bank;
    var state = {
      mode: null, session: null, runner: null, idx: 0,
      picks: [], timer: null, secondsLeft: 0, finished: false,
      sampled: false
    };

    function metaFor(q) {
      return { lesson: q.lesson || bank.lesson || '', phase: q.phase || bank.phase || '', skill: q.skill || '' };
    }
    function contextFor() {
      if (cfg.kind === 'checkpoint') return 'checkpoint';
      if (cfg.kind === 'review') return 'review';
      return state.mode === 'section' ? 'section' : 'lesson';
    }

    function header() {
      var m = cfg.kind === 'lesson' ? store.lessonMastery(bank.lesson) : null;
      var cp = cfg.kind === 'checkpoint' ? store.checkpointState(bank.id) : null;
      var bits = [];
      if (m) bits.push('<span class="quiz-mastery" data-level="' + m + '">' + esc(MASTERY_LABEL[m]) + '</span>');
      if (cp && cp.attempts) bits.push('<span class="quiz-mastery" data-level="' + (cp.passed ? 'solid' : 'getting') + '">' +
        (cp.passed ? 'Checkpoint passed' : 'Best ' + Math.round(cp.best * 100) + '%') + '</span>');
      var due = store.dueCount();
      if (due) bits.push('<span class="quiz-due">' + due + ' review' + (due === 1 ? '' : 's') + ' due</span>');
      return '<div class="quiz-head"><h1>' + esc(cfg.title) + '</h1>' +
        (cfg.subtitle ? '<p class="quiz-sub">' + esc(cfg.subtitle) + '</p>' : '') +
        (bits.length ? '<p class="quiz-badges">' + bits.join(' ') + '</p>' : '') + '</div>';
    }

    function modePicker() {
      var skills = skillsOf(bank);
      var due = store.dueCount();
      var missed = store.missedItems().filter(function (id) {
        return bank.questions.some(function (q) { return q.id === id; });
      }).length;
      var h = header();
      h += '<div class="quiz-modes" role="group" aria-label="Choose how to practise">';
      h += '<button type="button" class="quiz-mode" data-mode="review"><b>Review</b><span>Untimed. See why after every answer.</span></button>';
      h += '<button type="button" class="quiz-mode" data-mode="timed"><b>Timed</b><span>' + bank.questions.length + ' questions, about 90 seconds each. Answers at the end.</span></button>';
      if (skills.length > 1) {
        h += '<div class="quiz-mode quiz-mode-section"><b>Section</b><span>One skill at a time:</span><div class="quiz-chips">' +
          skills.map(function (s) {
            return '<button type="button" class="quiz-chip" data-mode="section" data-skill="' + esc(s) + '">' + esc(s) + '</button>';
          }).join('') + '</div></div>';
      }
      if (missed || due) {
        h += '<button type="button" class="quiz-mode" data-mode="mistakes"><b>Review mistakes</b><span>' +
          (missed ? missed + ' missed' : 'Nothing missed') + (due ? ' · ' + due + ' due for return' : '') + '.</span></button>';
      }
      h += '</div>';
      h += '<p class="quiz-note">Predict first, then answer. Wrong answers come back tomorrow, then in 4 days, then in 14 — that return is how they stick.</p>';
      if (cfg.backHref) h += '<p><a class="quiz-back" href="' + esc(cfg.backHref) + '">' + esc(cfg.backLabel || 'Back') + '</a></p>';
      root.innerHTML = h;
      Array.prototype.forEach.call(root.querySelectorAll('[data-mode]'), function (btn) {
        btn.addEventListener('click', function () {
          start(btn.getAttribute('data-mode'), { skill: btn.getAttribute('data-skill') || undefined });
        });
      });
    }

    function start(mode, opts) {
      opts = opts || {};
      state.mode = mode;
      state.session = buildSession(bank, mode, {
        skill: opts.skill, store: store, shuffle: mode === 'timed'
      });
      if (!state.session.questions.length) { modePicker(); return; }
      var scenario = {
        id: 'quiz-' + (bank.lesson || bank.id || 'review'),
        runner: 'quiz',
        quiz: { questions: state.session.questions, reveal: state.session.reveal },
        tasks: [{
          id: 'answer-all', instruction: 'Answer every question.',
          checks: [{ type: 'STATE_MATCH', all: [{ path: 'quiz.answered', op: 'gte', value: state.session.questions.length }] }]
        }]
      };
      state.runner = global.SIM2.createRunner(scenario, null);
      state.idx = 0; state.picks = []; state.finished = false; state.sampled = false;
      if (state.session.secondsPerQuestion) {
        state.secondsLeft = state.session.secondsPerQuestion * state.session.questions.length;
        state.timer = setInterval(function () {
          state.secondsLeft -= 1;
          var el = root.querySelector('.quiz-timer');
          if (el) el.textContent = fmtTime(state.secondsLeft);
          if (state.secondsLeft <= 0) finish();
        }, 1000);
      }
      renderQuestion();
    }

    function fmtTime(s) {
      s = Math.max(0, s);
      return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    }

    function currentQ() { return state.session.questions[state.idx]; }

    function renderQuestion() {
      var q = currentQ();
      var total = state.session.questions.length;
      var view = state.runner.getState().view;
      var st = view.quiz.questions[q.id] || {};
      var answered = !!st.answered;
      var reveal = state.session.reveal === 'immediate';
      var h = '<div class="quiz-progress"><span>Question ' + (state.idx + 1) + ' of ' + total + '</span>' +
        (state.session.secondsPerQuestion ? '<span class="quiz-timer" aria-label="Time left">' + fmtTime(state.secondsLeft) + '</span>' : '') +
        '<span class="quiz-kind">' + esc(KIND_LABEL[q.kind] || 'Question') + '</span></div>';
      h += '<div class="quiz-bar" aria-hidden="true"><i style="width:' + Math.round((state.idx / total) * 100) + '%"></i></div>';
      h += '<section class="quiz-card" aria-label="Question ' + (state.idx + 1) + '">';
      h += '<h2 class="quiz-prompt">' + esc(q.prompt) + '</h2>';
      if (q.code) h += '<pre class="quiz-code">' + fmtCode(q.code) + '</pre>';
      if (q.type === 'typed') {
        h += '<label class="quiz-typed-label" for="quiz-typed">Type the exact command or answer</label>' +
          '<div class="quiz-typed"><input id="quiz-typed" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value="' + esc(st.typed || '') + '"' + (answered && reveal ? ' readonly' : '') + '>' +
          '<button type="button" class="quiz-check" data-act="check">Check</button></div>';
      } else {
        h += '<div class="quiz-options" role="' + (q.type === 'multi' ? 'group' : 'radiogroup') + '" aria-label="Answer choices">';
        q.options.forEach(function (o, ci) {
          var picked = state.picks.indexOf(ci) >= 0 || (st.choices || []).indexOf(ci) >= 0;
          var cls = 'quiz-option';
          if (picked) cls += ' picked';
          if (answered && reveal) {
            if (o.correct) cls += ' correct';
            else if (picked) cls += ' wrong';
          }
          h += '<button type="button" class="' + cls + '" data-choice="' + ci + '" aria-pressed="' + (picked ? 'true' : 'false') + '">' +
            '<span class="quiz-option-text">' + esc(o.text) + '</span></button>';
        });
        h += '</div>';
        if (q.type === 'multi') h += '<p class="quiz-multi-note">Pick every correct answer, then check.</p>';
        h += '<div class="quiz-actions"><button type="button" class="quiz-check" data-act="check">Check answer</button></div>';
      }
      if (answered && reveal) h += rationale(q, st);
      h += '<div class="quiz-nav">' +
        (state.idx > 0 ? '<button type="button" class="quiz-prev" data-act="prev">Previous</button>' : '<span></span>') +
        (state.idx < total - 1
          ? '<button type="button" class="quiz-next" data-act="next">' + (answered ? 'Next question' : 'Skip for now') + '</button>'
          : '<button type="button" class="quiz-next" data-act="finish">Finish</button>') +
        '</div>';
      h += '</section>';
      root.innerHTML = h;
      wire(q, st);
    }

    function rationale(q, st) {
      var h = '<div class="quiz-rationale" role="status">';
      h += '<p class="quiz-verdict ' + (st.correct ? 'ok' : 'no') + '">' +
        (st.correct ? 'Correct.' : 'Not quite — here is why.') + '</p>';
      if (q.type === 'typed') {
        h += '<p class="quiz-why ' + (st.correct ? 'ok' : 'no') + '"><b>' + esc(q.answerText) + '</b>' +
          (q.explain ? ' — ' + esc(q.explain) : '') + '</p>';
      } else {
        q.options.forEach(function (o, ci) {
          var picked = (st.choices || []).indexOf(ci) >= 0;
          h += '<p class="quiz-why ' + (o.correct ? 'ok' : 'no') + '">' +
            (o.correct ? '✓ ' : '✗ ') + '<b>' + esc(o.text) + '</b>' +
            (picked && !o.correct ? ' (your pick)' : '') +
            (o.why ? ' — ' + esc(o.why) : '') + '</p>';
        });
        if (q.explain) h += '<p class="quiz-explain">' + esc(q.explain) + '</p>';
      }
      if (q.doc && q.doc.url) {
        h += '<p class="quiz-doc">Official docs: <a href="' + esc(q.doc.url) + '" target="_blank" rel="noopener">' + esc(q.doc.label || q.doc.url) + '</a>' +
          (q.version ? ' · <span class="quiz-version">' + esc(q.version) + '</span>' : '') + '</p>';
      }
      var tune = store.getTuning(q.id);
      h += '<p class="quiz-tune">How was this one? ' +
        '<button type="button" class="quiz-tune-btn' + (tune === 'easy' ? ' on' : '') + '" data-tune="easy">Too easy</button> ' +
        '<button type="button" class="quiz-tune-btn' + (tune === 'hard' ? ' on' : '') + '" data-tune="hard">Too hard</button></p>';
      h += '</div>';
      return h;
    }

    function wire(q, st) {
      Array.prototype.forEach.call(root.querySelectorAll('.quiz-option'), function (btn) {
        btn.addEventListener('click', function () {
          var ci = parseInt(btn.getAttribute('data-choice'), 10);
          if (q.type === 'multi') {
            var at = state.picks.indexOf(ci);
            if (at >= 0) state.picks.splice(at, 1); else state.picks.push(ci);
            btn.classList.toggle('picked', at < 0);
            btn.setAttribute('aria-pressed', at < 0 ? 'true' : 'false');
          } else {
            state.picks = [ci];
            Array.prototype.forEach.call(root.querySelectorAll('.quiz-option'), function (b) {
              b.classList.toggle('picked', b === btn);
              b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
            });
          }
        });
      });
      Array.prototype.forEach.call(root.querySelectorAll('[data-act]'), function (btn) {
        btn.addEventListener('click', function () {
          var act = btn.getAttribute('data-act');
          if (act === 'check') checkAnswer(q);
          else if (act === 'next') { state.idx += 1; state.picks = []; renderQuestion(); }
          else if (act === 'prev') { state.idx -= 1; state.picks = []; renderQuestion(); }
          else if (act === 'finish') finish();
        });
      });
      Array.prototype.forEach.call(root.querySelectorAll('.quiz-tune-btn'), function (btn) {
        btn.addEventListener('click', function () {
          var dir = btn.getAttribute('data-tune');
          store.setTuning(q.id, store.getTuning(q.id) === dir ? null : dir);
          renderQuestion();
        });
      });
      var typed = root.querySelector('#quiz-typed');
      if (typed) {
        typed.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); checkAnswer(q); }
        });
      }
    }

    function checkAnswer(q) {
      var value;
      if (q.type === 'typed') {
        var inp = root.querySelector('#quiz-typed');
        value = inp ? inp.value : '';
        if (!String(value).trim()) return;
      } else if (q.type === 'multi') {
        if (!state.picks.length) return;
        value = state.picks.slice();
      } else {
        if (!state.picks.length) return;
        value = state.picks[0];
      }
      var before = state.runner.getState().view.quiz.questions[q.id] || {};
      /* Timed/checkpoint runs are exam-like: one attempt per question.
       * Review runs allow retries while wrong; once correct, the
       * question locks (the rationale already explains every option). */
      if (state.session.reveal === 'end' && before.answered) return;
      if (before.answered && before.correct) return;
      state.runner.answer(q.id, value);
      var after = state.runner.getState().view.quiz.questions[q.id] || {};
      /* SRS records the FIRST attempt of this session per question;
       * retries inside the same sitting do not move the schedule. */
      if (!before.answered) {
        store.recordAnswer(q.id, !!after.correct, metaFor(q), contextFor());
      }
      renderQuestion();
    }

    function finish() {
      if (state.finished) return;
      state.finished = true;
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
      var view = state.runner.getState().view;
      var total = view.quiz.total;
      var score = view.quiz.score;
      var first = view.quiz.firstScore;
      var pct = total ? Math.round((score / total) * 100) : 0;
      /* Record the result BEFORE building the header: the header
       * chip reads store state, so building it first left the chip
       * stale ("Not tried yet" after a finished run). */
      var h = '';
      h += '<section class="quiz-card quiz-summary" aria-label="Your result">';
      h += '<h2>' + score + ' of ' + total + ' correct (' + pct + '%)</h2>';
      h += '<p class="quiz-first">First try: ' + first + ' of ' + total + '. ' +
        (first === score ? 'No retries needed.' : 'Retries fixed ' + (score - first) + ' — those come back for a spaced return.') + '</p>';

      if (cfg.kind === 'checkpoint') {
        var res = store.recordCheckpointResult(bank.id, score, total);
        if (res.passed) {
          h += '<p class="quiz-gate ok">Checkpoint passed — ' + pct + '% clears the 80% gate.</p>';
        } else {
          h += '<p class="quiz-gate no">Not yet — the gate is 80% and this run is ' + pct + '%. Review these, then try again:</p>';
          var list = reviewList(state.session.questions, view.quiz.questions, bank.lesson);
          var missedTotal = list.reduce(function (n, r) { return n + r.missed; }, 0);
          h += '<ul class="quiz-review-list">' + list.map(function (r) {
            if (r.mixed) return '<li>Mixed questions (across lessons) — ' + r.missed + ' missed</li>';
            var title = cfg.titles && cfg.titles[r.key];
            var label = title || r.key;
            return '<li>' + (title ? '<a href="/lessons/' + esc(r.key) + '.html">' + esc(label) + '</a>' : esc(label)) +
              ' — ' + r.missed + ' missed</li>';
          }).join('') + '</ul>';
          h += '<p class="quiz-note">' + missedTotal + ' missed in total.</p>';
        }
        /* End reveal for timed/checkpoint runs: full rationales. */
        h += '<h3>Every answer, explained</h3>' + state.session.questions.map(function (q, i) {
          var st = view.quiz.questions[q.id] || {};
          return '<div class="quiz-reveal"><p class="quiz-reveal-q">' + (i + 1) + '. ' + esc(q.prompt) + '</p>' + rationale(q, st) + '</div>';
        }).join('');
      } else if (cfg.kind === 'lesson') {
        var fullRun = state.mode === 'review' || state.mode === 'timed';
        if (fullRun && total === bank.questions.length) {
          var l = store.recordLessonResult(bank.lesson, score, total, first);
          if (!state.sampled) {
            state.sampled = true;
            var passed = state.session.questions.filter(function (q) {
              return view.quiz.questions[q.id] && view.quiz.questions[q.id].firstCorrect;
            });
            if (passed.length) {
              var pick = passed[Math.floor(Math.random() * passed.length)];
              store.samplePassed(pick.id, metaFor(pick));
            }
          }
          var m = store.lessonMastery(bank.lesson);
          h += '<p class="quiz-mastery-line">Mastery: <span class="quiz-mastery" data-level="' + m + '">' + esc(MASTERY_LABEL[m]) + '</span>' +
            (m === 'solid' ? ' — 100% on this quiz. Mastered comes when these answers survive a checkpoint or a spaced return.' : '') +
            (m === 'getting' ? ' — reach 100% on the full quiz to become Solid.' : '') + '</p>';
        }
        var due = store.dueCount();
        if (due) h += '<p class="quiz-note">' + due + ' question' + (due === 1 ? '' : 's') + ' scheduled to return. <a href="/quizzes/review.html">Open your review queue</a></p>';
      } else {
        var due2 = store.dueCount();
        h += '<p class="quiz-note">' + (due2 ? due2 + ' still due. Correct answers move to the next return; misses restart at tomorrow.' : 'Queue clear. Everything answered correctly has moved on or graduated.') + '</p>';
      }

      h += '<div class="quiz-nav"><button type="button" class="quiz-next" data-act="again">Practise again</button>' +
        (cfg.backHref ? '<a class="quiz-back" href="' + esc(cfg.backHref) + '">' + esc(cfg.backLabel || 'Back') + '</a>' : '') + '</div>';
      h += '</section>';
      root.innerHTML = header() + h;
      Array.prototype.forEach.call(root.querySelectorAll('[data-act="again"]'), function (btn) {
        btn.addEventListener('click', modePicker);
      });
      Array.prototype.forEach.call(root.querySelectorAll('.quiz-tune-btn'), function (btn) {
        btn.addEventListener('click', function () {
          var wrap = btn.closest('.quiz-reveal');
          /* tuning in summary: find question id from preceding reveal order */
          var idx = Array.prototype.indexOf.call(root.querySelectorAll('.quiz-reveal'), wrap);
          var q = state.session.questions[idx];
          if (!q) return;
          var dir = btn.getAttribute('data-tune');
          store.setTuning(q.id, store.getTuning(q.id) === dir ? null : dir);
          btn.classList.toggle('on');
        });
      });
    }

    if (cfg.kind === 'review') renderReviewHome();
    else modePicker();

    /* Review page: due + missed questions across lessons. Paid-phase
     * questions stay locked until the phase is owned (the learner
     * answered them before, but the content is still paid content). */
    function renderReviewHome() {
      var due = store.dueItems();
      var missed = store.missedItems().filter(function (id) { return due.indexOf(id) < 0; });
      var all = due.concat(missed);
      var h = header();
      if (!all.length) {
        h += '<section class="quiz-card"><h2>Nothing due</h2><p>Your return queue is clear. Misses and sampled passes come back here on Day 1, Day 4 and Day 14.</p></section>';
        root.innerHTML = h;
        return;
      }
      var open = [], locked = [];
      all.forEach(function (qid) {
        var st = store.questionState(qid);
        var phase = st ? st.phase : '';
        var owned = !phase || phase === 'free' || (cfg.ownsPhase && cfg.ownsPhase(phase));
        (owned ? open : locked).push(qid);
      });
      h += '<section class="quiz-card"><h2>Still got it?</h2><p>' + all.length + ' question' + (all.length === 1 ? '' : 's') + ' waiting: ' +
        due.length + ' due for return' + (missed.length ? ', ' + missed.length + ' missed last time' : '') + '.</p>';
      if (open.length) h += '<div class="quiz-actions"><button type="button" class="quiz-check" data-act="start-review">Start review (' + open.length + ')</button></div>';
      if (locked.length) {
        h += '<p class="quiz-note">' + locked.length + ' waiting question' + (locked.length === 1 ? ' is' : 's are') + ' from a phase you do not own right now — sign in with that phase to answer ' + (locked.length === 1 ? 'it' : 'them') + '.</p>';
      }
      h += '</section>';
      root.innerHTML = h;
      var btn = root.querySelector('[data-act="start-review"]');
      if (btn) btn.addEventListener('click', function () {
        var qs = [];
        open.forEach(function (qid) {
          var st = store.questionState(qid);
          var b = cfg.banksByLesson && st ? cfg.banksByLesson[st.lesson] : null;
          if (b) {
            var q = b.questions.filter(function (x) { return x.id === qid; })[0];
            if (q) qs.push(q);
          }
        });
        if (!qs.length) return;
        bank = { lesson: '', phase: '', questions: qs };
        start('review', {});
      });
    }
  }

  /* Lesson page widget: quiz status + due count, filled from the
   * same store. Markup comes from build_site.py. */
  function mountLessonWidget(el) {
    var slug = el.getAttribute('data-lesson');
    if (!slug) return;
    var store = browserStore();
    var m = store.lessonMastery(slug);
    var l = store.lessonState(slug);
    var due = store.dueItems().filter(function (qid) {
      var st = store.questionState(qid);
      return st && st.lesson === slug;
    }).length;
    var bits = [];
    if (l && l.attempts) bits.push('Best ' + Math.round(l.best * 100) + '% · ' + MASTERY_LABEL[m]);
    else bits.push('Not tried yet — 5 questions, about 5 minutes');
    if (due) bits.push(due + ' due for return');
    var out = el.querySelector('[data-quiz-status]');
    if (out) out.textContent = bits.join(' · ');
  }

  /* Homepage "Still got it?" card. Honest states only, all from the
   * real store: due today N (plus waiting M when both exist),
   * nothing due but N waiting for their Day 1/4/14 return, or a
   * clear queue for a returning learner. A first-time visitor with
   * no quiz history sees no card (returning-learner surface). */
  function mountReviewCard(el) {
    var store = browserStore();
    var due = store.dueCount();
    var waiting = store.waitingCount();
    if (!due && !waiting && !store.hasHistory()) { el.hidden = true; return; }
    el.hidden = false;
    var out = el.querySelector('[data-review-count]');
    if (!out) return;
    if (due) {
      out.textContent = due + ' question' + (due === 1 ? '' : 's') + ' due for a spaced return today' +
        (waiting ? ' · ' + waiting + ' more waiting' : '') +
        ' — answer them now so they stick. Wrong answers return tomorrow, then in 4 days, then in 14.';
    } else if (waiting) {
      out.textContent = 'Nothing due today — ' + waiting + ' question' + (waiting === 1 ? '' : 's') +
        ' waiting for their spaced return (Day 1 · Day 4 · Day 14). They will be here when their day comes.';
    } else {
      out.textContent = 'Nothing due — your return queue is clear. Misses and sampled passes come back here on Day 1, Day 4 and Day 14.';
    }
  }

  global.Quiz.mount = mount;
  global.Quiz.mountLessonWidget = mountLessonWidget;
  global.Quiz.mountReviewCard = mountReviewCard;
  global.Quiz.browserStore = browserStore;

  document.addEventListener('DOMContentLoaded', function () {
    Array.prototype.forEach.call(document.querySelectorAll('[data-quiz-lesson-widget]'), mountLessonWidget);
    Array.prototype.forEach.call(document.querySelectorAll('[data-quiz-review-card]'), mountReviewCard);
  });
})(typeof window !== 'undefined' ? window : globalThis);
