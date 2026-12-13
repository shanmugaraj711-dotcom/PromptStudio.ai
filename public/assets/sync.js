/* sync.js — cloud-synced progress + habit engine (2026-12-10).
 *
 * Signed out: everything stays on this device, exactly as before.
 * Signed in: the local stores (quiz:v1, dk-activity-v1, sim2:*
 * lab progress, dk-progress-v1 worked examples, dk-habit-v1
 * streak freezes, dk-last-v1 last lesson) merge with the account
 * copy at /api/devops-sync — union of completions, best scores
 * kept, streak days unioned. Pushes are debounced; a failed push
 * sets dk-sync-pending-v1 and retries on reconnect / next visit.
 * No progress is ever deleted by a merge.
 *
 * Habit rules (honest, earned only):
 *  - Daily goal: one real pass today (quiz answer, review, sim
 *    task, worked example) — the dk-activity-v1 log is the only
 *    source, same as the streak.
 *  - Streak freeze: one missed day per ISO week is forgiven.
 *    The freeze is spent automatically and recorded; two missed
 *    days in one week still end the streak.
 *  - Today's review: questions whose Day 1/4/14 due time passed.
 *  - Weekly ring: active days this week (Mon-Sun), real days only.
 *
 * Pure merge/habit functions are exported for node tests
 * (tests/test_sync.js); browser wiring runs only in a browser. */
(function (root) {
  'use strict';

  var DAY_MS = 24 * 60 * 60 * 1000;
  var INTERVALS = [1, 4, 14];

  /* ---------- pure helpers ---------- */

  function dayKey(ms) {
    var d = new Date(ms);
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' +
      (day < 10 ? '0' : '') + day;
  }

  /* ISO week key, e.g. 2026-W50. Weeks start Monday. */
  function weekKey(ms) {
    var d = new Date(ms);
    var date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var dayNum = (date.getUTCDay() + 6) % 7; /* Mon=0 */
    date.setUTCDate(date.getUTCDate() - dayNum + 3); /* Thursday */
    var firstThu = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
    var fDay = (firstThu.getUTCDay() + 6) % 7;
    firstThu.setUTCDate(firstThu.getUTCDate() - fDay + 3);
    var week = 1 + Math.round((date - firstThu) / (7 * DAY_MS));
    return date.getUTCFullYear() + '-W' + (week < 10 ? '0' : '') + week;
  }

  function num(v, dflt) {
    return (typeof v === 'number' && isFinite(v)) ? v : (dflt || 0);
  }

  function mergeQuestion(a, b) {
    if (!a) return b;
    if (!b) return a;
    /* Higher stage wins (more spaced-repetition progress); tie ->
       later due wins (more recent answer). Counts never shrink. */
    var win = a;
    if (num(b.stage) > num(a.stage)) win = b;
    else if (num(b.stage) === num(a.stage) &&
             num(b.due) > num(a.due)) win = b;
    var out = {};
    Object.keys(win).forEach(function (k) { out[k] = win[k]; });
    out.attempts = Math.max(num(a.attempts), num(b.attempts));
    out.correct = Math.max(num(a.correct), num(b.correct));
    out.seen = Math.max(num(a.seen), num(b.seen));
    out.firstCorrect = !!(a.firstCorrect || b.firstCorrect);
    out.mastered = !!(a.mastered || b.mastered);
    return out;
  }

  function mergeLesson(a, b) {
    if (!a) return b;
    if (!b) return a;
    var best = Math.max(num(a.best), num(b.best));
    return {
      attempts: Math.max(num(a.attempts), num(b.attempts)),
      best: best,
      last: num(b.last) >= num(a.last) ? num(b.last) : num(a.last),
      solid: !!(a.solid || b.solid) || best >= 0.8,
      mastered: !!(a.mastered || b.mastered)
    };
  }

  function mergeCheckpoint(a, b) {
    if (!a) return b;
    if (!b) return a;
    var best = Math.max(num(a.best), num(b.best));
    return {
      attempts: Math.max(num(a.attempts), num(b.attempts)),
      best: best,
      passed: !!(a.passed || b.passed) || best >= 0.8
    };
  }

  function mergeMap(a, b, fn) {
    var out = {};
    a = a || {}; b = b || {};
    Object.keys(a).forEach(function (k) { out[k] = a[k]; });
    Object.keys(b).forEach(function (k) {
      out[k] = out[k] ? fn(out[k], b[k]) : b[k];
    });
    return out;
  }

  /* Merge two sync blobs. Union/max everywhere: a merge can only
     add earned progress, never remove it. */
  function mergeSync(a, b) {
    a = a || {}; b = b || {};
    var aq = a.quiz || {}, bq = b.quiz || {};
    var dates = {};
    var ad = (a.activity && a.activity.dates) || {};
    var bd = (b.activity && b.activity.dates) || {};
    Object.keys(ad).forEach(function (k) { dates[k] = num(ad[k]); });
    Object.keys(bd).forEach(function (k) {
      dates[k] = Math.max(num(dates[k]), num(bd[k]));
    });
    var freeze = {};
    ((a.habit && a.habit.freezeWeeks) || []).forEach(function (w) { freeze[w] = true; });
    ((b.habit && b.habit.freezeWeeks) || []).forEach(function (w) { freeze[w] = true; });
    var lastLesson = a.lastLesson || null, lastAt = num(a.lastAt);
    if (b.lastLesson && num(b.lastAt) >= lastAt) {
      lastLesson = b.lastLesson; lastAt = num(b.lastAt);
    }
    return {
      v: 1,
      quiz: {
        q: mergeMap(aq.q, bq.q, mergeQuestion),
        lessons: mergeMap(aq.lessons, bq.lessons, mergeLesson),
        checkpoints: mergeMap(aq.checkpoints, bq.checkpoints, mergeCheckpoint)
      },
      activity: { dates: dates },
      labs: mergeMap(a.labs, b.labs, function (x, y) {
        return Math.max(num(x), num(y));
      }),
      examples: mergeMap(a.examples, b.examples, function () { return true; }),
      lastLesson: lastLesson,
      lastAt: lastAt,
      habit: { freezeWeeks: Object.keys(freeze).sort() }
    };
  }

  /* Activity day set: explicit log days + quiz-derived answer days
     (due minus stage interval = last answer moment, see quiz.js). */
  function activityDays(sync) {
    var days = {};
    var dates = (sync && sync.activity && sync.activity.dates) || {};
    Object.keys(dates).forEach(function (k) {
      if (num(dates[k]) > 0) days[k] = true;
    });
    var q = (sync && sync.quiz && sync.quiz.q) || {};
    Object.keys(q).forEach(function (qid) {
      var r = q[qid];
      if (r && r.due != null && num(r.stage) < 3 && num(r.attempts) > 0) {
        days[dayKey(r.due - INTERVALS[num(r.stage)] * DAY_MS)] = true;
      }
    });
    return days;
  }

  /* Streak with one freeze per ISO week. Returns {days, freezes}
     where freezes lists week keys spent by this computation
     (including previously recorded ones that were used).
     Today is still open: an inactive today does not spend a
     freeze and does not break the streak. */
  function streakWithFreeze(sync, nowMs) {
    var days = activityDays(sync);
    var spent = {};
    ((sync && sync.habit && sync.habit.freezeWeeks) || [])
      .forEach(function (w) { spent[w] = true; });
    var used = {};
    var bridged = {};
    var t = nowMs;
    if (!days[dayKey(t)]) t -= DAY_MS; /* today still open */
    var n = 0;
    var guard = 0;
    while (guard < 4000) {
      guard += 1;
      if (days[dayKey(t)]) { n += 1; t -= DAY_MS; continue; }
      /* Missed day: this week's freeze bridges it once. A freeze
         recorded earlier bridges the same way — it was spent for
         a missed day in this week — but is not counted as new. */
      var wk = weekKey(t);
      if (!bridged[wk]) {
        /* A freeze only helps if the day before it was active —
           otherwise it would bridge an empty gap forever. */
        if (days[dayKey(t - DAY_MS)]) {
          bridged[wk] = true;
          if (!spent[wk]) used[wk] = true;
          spent[wk] = true;
          t -= DAY_MS; continue;
        }
      }
      break;
    }
    return { days: n, freezes: Object.keys(used).sort() };
  }

  function dailyGoal(sync, nowMs) {
    var days = activityDays(sync);
    return { done: !!days[dayKey(nowMs)] };
  }

  /* Mon-Sun of the current week: [{key,label,active,today}] + pct. */
  function weekRing(sync, nowMs) {
    var days = activityDays(sync);
    var d = new Date(nowMs);
    var dow = (d.getDay() + 6) % 7; /* Mon=0 */
    var monday = nowMs - dow * DAY_MS;
    var labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    var out = [], active = 0;
    for (var i = 0; i < 7; i += 1) {
      var ms = monday + i * DAY_MS;
      var key = dayKey(ms);
      var isActive = !!days[key];
      if (isActive) active += 1;
      out.push({
        key: key, label: labels[i], active: isActive,
        today: key === dayKey(nowMs), future: ms > nowMs && key !== dayKey(nowMs)
      });
    }
    return { days: out, active: active, pct: Math.round((active / 7) * 100) };
  }

  /* Lessons with review questions due now, most due first. */
  function reviewQueue(sync, nowMs) {
    var q = (sync && sync.quiz && sync.quiz.q) || {};
    var byLesson = {};
    Object.keys(q).forEach(function (qid) {
      var r = q[qid];
      if (r && r.due != null && r.due <= nowMs && num(r.stage) < 3 && r.lesson) {
        byLesson[r.lesson] = (byLesson[r.lesson] || 0) + 1;
      }
    });
    return Object.keys(byLesson)
      .map(function (slug) { return { slug: slug, count: byLesson[slug] }; })
      .sort(function (x, y) { return y.count - x.count; });
  }

  function lessonDone(sync, slug) {
    var l = sync && sync.quiz && sync.quiz.lessons &&
      sync.quiz.lessons[slug];
    return !!(l && (l.solid || l.mastered));
  }

  /* Resume pick: the last lesson touched (if not already solid),
     else the first unfinished lesson in the given order. */
  function pickResume(sync, order) {
    order = order || [];
    if (sync && sync.lastLesson && !lessonDone(sync, sync.lastLesson)) {
      return { slug: sync.lastLesson, reason: 'last' };
    }
    for (var i = 0; i < order.length; i += 1) {
      if (!lessonDone(sync, order[i])) {
        return { slug: order[i], reason: 'next' };
      }
    }
    return null;
  }

  var Pure = {
    dayKey: dayKey, weekKey: weekKey, mergeSync: mergeSync,
    activityDays: activityDays, streakWithFreeze: streakWithFreeze,
    dailyGoal: dailyGoal, weekRing: weekRing,
    reviewQueue: reviewQueue, pickResume: pickResume
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Pure;
  }
  if (!root || !root.document) return;

  /* ---------- browser wiring ---------- */

  var LABS = {
    'lesson-0': 'sim2:docker-fix-web',
    'p1-redis': 'sim2:redis-replica',
    'p2-kubernetes': 'sim2:k8s-crashloop',
    'py-0': 'sim2:py-0-obey', 'py-1': 'sim2:py-1-decisions',
    'py-2': 'sim2:py-2-loops', 'py-3': 'sim2:py-3-collections',
    'py-4': 'sim2:py-4-functions', 'py-5': 'sim2:py-5-files',
    'py-6': 'sim2:py-6-errors', 'py-7': 'sim2:py-7-modules'
  };
  var PENDING_KEY = 'dk-sync-pending-v1';
  var user = null;
  var pushTimer = null;
  var pushing = false;

  function lsGet(key, dflt) {
    try {
      var raw = root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : dflt;
    } catch (e) { return dflt; }
  }
  function lsSet(key, val) {
    try { root.localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  function readLocal() {
    var quiz = lsGet('quiz:v1', null) || { q: {}, lessons: {}, checkpoints: {} };
    var act = lsGet('dk-activity-v1', null) || { dates: {} };
    var labs = {};
    Object.keys(LABS).forEach(function (slug) {
      var d = lsGet(LABS[slug], null);
      if (d && num(d.taskIndex) > 0) labs[slug] = num(d.taskIndex);
    });
    var examples = {};
    var prog = lsGet('dk-progress-v1', {}) || {};
    Object.keys(prog).forEach(function (slug) {
      if (prog[slug] && prog[slug].faded) examples[slug] = true;
    });
    var habit = lsGet('dk-habit-v1', { freezeWeeks: [] }) || { freezeWeeks: [] };
    var last = lsGet('dk-last-v1', null) || {};
    return {
      v: 1,
      quiz: {
        q: quiz.q || {}, lessons: quiz.lessons || {},
        checkpoints: quiz.checkpoints || {}
      },
      activity: { dates: act.dates || {} },
      labs: labs, examples: examples,
      lastLesson: last.slug || null, lastAt: num(last.at),
      habit: { freezeWeeks: habit.freezeWeeks || [] }
    };
  }

  function writeLocal(sync) {
    var quiz = lsGet('quiz:v1', null) || { v: 1, tuning: {} };
    quiz.v = 1;
    quiz.q = sync.quiz.q; quiz.lessons = sync.quiz.lessons;
    quiz.checkpoints = sync.quiz.checkpoints;
    lsSet('quiz:v1', quiz);
    lsSet('dk-activity-v1', { v: 1, dates: sync.activity.dates });
    Object.keys(sync.labs || {}).forEach(function (slug) {
      var key = LABS[slug];
      if (!key) return;
      var d = lsGet(key, {}) || {};
      if (num(sync.labs[slug]) > num(d.taskIndex)) {
        d.taskIndex = num(sync.labs[slug]);
        lsSet(key, d);
      }
    });
    var prog = lsGet('dk-progress-v1', {}) || {};
    Object.keys(sync.examples || {}).forEach(function (slug) {
      prog[slug] = prog[slug] || {};
      prog[slug].faded = true;
    });
    lsSet('dk-progress-v1', prog);
    lsSet('dk-habit-v1', { freezeWeeks: sync.habit.freezeWeeks });
    if (sync.lastLesson) {
      lsSet('dk-last-v1', { slug: sync.lastLesson, at: sync.lastAt });
    }
  }

  function recordFreezes() {
    var local = readLocal();
    var st = streakWithFreeze(local, Date.now());
    if (!st.freezes.length) return;
    var have = {};
    local.habit.freezeWeeks.forEach(function (w) { have[w] = true; });
    var changed = false;
    st.freezes.forEach(function (w) {
      if (!have[w]) { have[w] = true; changed = true; }
    });
    if (changed) {
      lsSet('dk-habit-v1', { freezeWeeks: Object.keys(have).sort() });
      schedulePush();
    }
  }

  function api(method, body) {
    return root.DevOpsAuth.getIdToken().then(function (token) {
      if (!token) throw new Error('signed-out');
      return fetch('/api/devops-sync', {
        method: method,
        headers: {
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      }).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
          return data;
        });
      });
    });
  }

  function pullMerge() {
    if (!user) return Promise.resolve(null);
    return api('GET').then(function (data) {
      var merged = mergeSync(readLocal(), (data && data.sync) || {});
      writeLocal(merged);
      recordFreezes();
      refreshUI();
      /* Push back so the account copy gains anything local-only. */
      return pushNow();
    }).catch(function () {
      lsSet(PENDING_KEY, 1);
      return null;
    });
  }

  function pushNow() {
    if (!user || pushing) return Promise.resolve(null);
    pushing = true;
    return api('POST', { sync: readLocal() }).then(function (data) {
      pushing = false;
      try { root.localStorage.removeItem(PENDING_KEY); } catch (e) {}
      if (data && data.sync) {
        writeLocal(mergeSync(readLocal(), data.sync));
        refreshUI();
      }
      return data;
    }).catch(function () {
      pushing = false;
      lsSet(PENDING_KEY, 1);
      return null;
    });
  }

  function schedulePush() {
    if (!user) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { pushNow(); }, 3000);
  }

  function refreshUI() {
    if (root.__DK_REFRESH_PROGRESS__) root.__DK_REFRESH_PROGRESS__();
    renderHabit();
  }

  /* ---------- habit UI ---------- */

  function signedIn() { return !!user; }

  function syncNoteText() {
    return signedIn()
      ? 'Progress saved to your account — it follows you to any device.'
      : 'Saved on this device — sign in to sync across devices.';
  }

  function prettySlug(slug) {
    if (slug === 'lesson-0') return 'Lesson 0: Before the Terminal';
    if (slug === 'error-decoder') return 'Error Decoder';
    var py = slug.match(/^py-(\d)$/);
    if (py) return 'Python ' + py[1];
    return slug.replace(/^p[12]-/, '').split('-')
      .map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); })
      .join(' ');
  }

  function renderHabit() {
    var local = readLocal();
    var now = Date.now();
    var st = streakWithFreeze(local, now);
    var goal = dailyGoal(local, now);
    var ring = weekRing(local, now);
    var queue = reviewQueue(local, now);

    document.querySelectorAll('[data-sync-note]').forEach(function (el) {
      el.textContent = syncNoteText();
    });
    document.querySelectorAll('[data-habit-streak]').forEach(function (el) {
      el.textContent = st.days === 0
        ? 'No streak yet — one pass today starts it.'
        : st.days + '-day streak' +
          (st.freezes.length ? ' (freeze used this week)' : '');
    });
    document.querySelectorAll('[data-habit-goal]').forEach(function (el) {
      el.textContent = goal.done
        ? '✓ Today\'s goal done — one pass banked. Anything more is bonus.'
        : 'Today\'s goal: pass one check, lab task or review. Two minutes counts.';
    });
    document.querySelectorAll('[data-habit-week]').forEach(function (el) {
      el.innerHTML = '';
      var wrap = document.createElement('span');
      wrap.className = 'habit-week';
      ring.days.forEach(function (d) {
        var dot = document.createElement('span');
        dot.className = 'habit-dot' + (d.active ? ' on' : '') +
          (d.today ? ' today' : '');
        dot.textContent = d.label;
        dot.setAttribute('aria-label',
          d.key + (d.active ? ' active' : ' no activity'));
        wrap.appendChild(dot);
      });
      var pct = document.createElement('span');
      pct.className = 'habit-week-pct';
      pct.textContent = ring.active + ' of 7 days this week';
      el.appendChild(wrap);
      el.appendChild(pct);
    });
    document.querySelectorAll('[data-habit-review]').forEach(function (el) {
      el.innerHTML = '';
      if (!queue.length) {
        el.textContent = 'No reviews due today. Missed questions return on Day 1, Day 4 and Day 14.';
        return;
      }
      var total = queue.reduce(function (s, r) { return s + r.count; }, 0);
      var head = document.createElement('span');
      head.textContent = 'Today\'s review: ' + total +
        (total === 1 ? ' question' : ' questions') + ' due — ';
      el.appendChild(head);
      queue.slice(0, 4).forEach(function (r, i) {
        if (i) el.appendChild(document.createTextNode(', '));
        var a = document.createElement('a');
        a.href = '/lessons/' + r.slug + '.html';
        a.textContent = r.slug + ' (' + r.count + ')';
        el.appendChild(a);
      });
      var more = document.createElement('a');
      more.href = '/quizzes/review.html';
      more.textContent = ' · open review queue →';
      el.appendChild(more);
    });
    document.querySelectorAll('[data-resume-card]').forEach(function (el) {
      var order = (el.getAttribute('data-resume-order') || '')
        .split(',').filter(Boolean);
      var pick = pickResume(local, order);
      el.innerHTML = '';
      var title = document.createElement('strong');
      if (!pick) {
        title.textContent = 'Every lesson quiz is solid or mastered.';
        var sub = document.createElement('span');
        sub.textContent = 'Keep the review queue green — that is what makes it stick.';
        el.appendChild(title); el.appendChild(sub);
        return;
      }
      title.textContent = pick.reason === 'last'
        ? 'Continue where you left'
        : (Object.keys(local.quiz.lessons).length ? 'Your next lesson' : 'Start here');
      var link = document.createElement('a');
      link.className = 'btn amber';
      link.href = '/lessons/' + pick.slug + '.html';
      link.textContent = prettySlug(pick.slug) + ' →';
      el.appendChild(title);
      el.appendChild(link);
    });
  }

  /* Record the current lesson as last-touched (lesson pages carry
     data-lesson-slug on the progress strip). */
  function noteLastLesson() {
    var el = document.querySelector('[data-lesson-slug]');
    if (!el) return;
    var slug = el.getAttribute('data-lesson-slug');
    if (!slug) return;
    var prev = lsGet('dk-last-v1', null) || {};
    if (prev.slug !== slug) {
      lsSet('dk-last-v1', { slug: slug, at: Date.now() });
      schedulePush();
    }
  }

  var inited = false;
  function init(auth) {
    if (inited) return; inited = true;
    auth.onAuth(function (u) {
      user = u || null;
      renderHabit();
      if (user) pullMerge();
    });
    noteLastLesson();
    recordFreezes();
    renderHabit();
    root.addEventListener('storage', function (e) {
      if (!e.key) return;
      if (e.key === 'quiz:v1' || e.key === 'dk-activity-v1' ||
          e.key === 'dk-progress-v1' || e.key.indexOf('sim2:') === 0) {
        recordFreezes();
        renderHabit();
        schedulePush();
      }
    });
    root.addEventListener('online', function () {
      if (user && lsGet(PENDING_KEY, 0)) pushNow();
    });
    var orig = root.__DK_REFRESH_PROGRESS__;
    root.__DK_REFRESH_PROGRESS__ = function () {
      if (orig) orig();
      recordFreezes();
      renderHabit();
      schedulePush();
    };
  }

  root.__DK_SYNC__ = {
    pure: Pure, readLocal: readLocal, writeLocal: writeLocal,
    pullMerge: pullMerge, pushNow: pushNow, renderHabit: renderHabit,
    signedIn: signedIn
  };

  if (root.__DK_TEST_AUTH__) {
    init(root.__DK_TEST_AUTH__);
  } else if (root.DevOpsAuth) {
    init(root.DevOpsAuth);
  } else {
    /* auth.js loads async via boot.js AFTER this script: wait for it
       (round-2 fix 2026-12-13 — without this, signed-in users were
       stuck with device-only copy and no cloud pull). */
    renderHabit();
    var waited = 0;
    var iv = setInterval(function () {
      waited += 250;
      if (root.DevOpsAuth) { clearInterval(iv); init(root.DevOpsAuth); }
      else if (waited >= 20000) { clearInterval(iv); renderHabit(); }
    }, 250);
  }
})(typeof window !== 'undefined' ? window : null);
