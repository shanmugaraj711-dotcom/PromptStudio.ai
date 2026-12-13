/* progress.js — Step 4 roadmap + quizzes-list progress display.
 * Reads the Step 3 quiz store (localStorage 'quiz:v1', written by
 * engine/quiz.js) and fills earned states into the page. Progress
 * itself is read-only here (the one write is the planned-track
 * vote key 'dk-track-votes-v1', Gemini-fix 2026-12-08). States use
 * icon + text, never colour alone. Safe when storage is empty or
 * blocked. */
(function () {
  'use strict';
  var STORE_KEY = 'quiz:v1';
  var LESSON_TOTAL = 18;

  function load() {
    try {
      var raw = window.localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (!d || d.v !== 1) return null;
      d.q = d.q || {}; d.lessons = d.lessons || {};
      d.checkpoints = d.checkpoints || {};
      return d;
    } catch (e) { return null; }
  }

  function lessonState(data, slug) {
    if (!data) return 'new';
    var l = data.lessons[slug];
    if (!l || !l.attempts) return 'new';
    if (l.mastered) return 'mastered';
    if (l.solid) return 'solid';
    return 'getting';
  }

  function stateLabel(state, best) {
    var pct = Math.round((best || 0) * 100);
    if (state === 'mastered') return '★ Mastered · best ' + pct + '%';
    if (state === 'solid') return '✓ Solid · best ' + pct + '%';
    if (state === 'getting') return 'Getting it · best ' + pct + '%';
    return 'Not started';
  }

  function dueCount(data) {
    if (!data) return 0;
    var t = Date.now();
    return Object.keys(data.q).filter(function (qid) {
      var r = data.q[qid];
      return r.due != null && r.due <= t && r.stage < 3;
    }).length;
  }

  function dueByLesson(data) {
    var out = {};
    if (!data) return out;
    var t = Date.now();
    Object.keys(data.q).forEach(function (qid) {
      var r = data.q[qid];
      if (r.due != null && r.due <= t && r.stage < 3 && r.lesson) {
        out[r.lesson] = (out[r.lesson] || 0) + 1;
      }
    });
    return out;
  }

  function nextDue(data) {
    if (!data) return null;
    var t = Date.now(), best = null;
    Object.keys(data.q).forEach(function (qid) {
      var r = data.q[qid];
      if (r.due != null && r.due > t && r.stage < 3) {
        if (best == null || r.due < best) best = r.due;
      }
    });
    return best;
  }

  /* Break-fix lab progress (sim2 store) + worked-example completion
     (lesson store). Read-only, same honesty rule: only earned state
     shows. Scenario id -> lesson slug + task total. */
  var LABS = {
    'lesson-0': { key: 'sim2:docker-fix-web', total: 5 },
    'p1-redis': { key: 'sim2:redis-replica', total: 5 },
    'p2-kubernetes': { key: 'sim2:k8s-crashloop', total: 4 },
    'py-0': { key: 'sim2:py-0-obey', total: 5 },
    'py-1': { key: 'sim2:py-1-decisions', total: 5 },
    'py-2': { key: 'sim2:py-2-loops', total: 5 },
    'py-3': { key: 'sim2:py-3-collections', total: 5 },
    'py-4': { key: 'sim2:py-4-functions', total: 5 },
    'py-5': { key: 'sim2:py-5-files', total: 5 },
    'py-6': { key: 'sim2:py-6-errors', total: 5 },
    'py-7': { key: 'sim2:py-7-modules', total: 5 }
  };
  var PYTHON_TOTAL = 8;

  function isPythonSlug(slug) { return slug.indexOf('py-') === 0; }

  function labState(slug) {
    var lab = LABS[slug];
    if (!lab) return null;
    try {
      var raw = window.localStorage.getItem(lab.key);
      if (!raw) return { done: 0, total: lab.total };
      var d = JSON.parse(raw);
      var idx = Math.min(d.taskIndex || 0, lab.total);
      return { done: idx, total: lab.total };
    } catch (e) { return null; }
  }

  function exampleDone(slug) {
    try {
      var p = JSON.parse(window.localStorage.getItem('dk-progress-v1') || '{}');
      return !!(p[slug] && p[slug].faded);
    } catch (e) { return false; }
  }

  function hasHistory(data) {
    return !!data && (Object.keys(data.q).length > 0 ||
      Object.keys(data.lessons).length > 0 ||
      Object.keys(data.checkpoints).length > 0);
  }

  /* ---- streak (Gemini-fix 2026-12-08) ----
   * Honest activity days only: the dk-activity-v1 log written on
   * real pass events (quiz correct / review answered / sim task
   * pass), plus past answer days derivable from the quiz store —
   * each question's due timestamp minus its stage interval is the
   * exact moment of its last recorded answer (see quiz.js
   * recordAnswer). No other source, no invented days. */
  var ACTIVITY_KEY = 'dk-activity-v1';
  var INTERVALS = [1, 4, 14];
  var DAY_MS = 24 * 60 * 60 * 1000;

  function dayKey(ms) {
    var d = new Date(ms);
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' +
      (day < 10 ? '0' : '') + day;
  }

  function activityDays(data) {
    var days = {};
    try {
      var raw = window.localStorage.getItem(ACTIVITY_KEY);
      if (raw) {
        var log = JSON.parse(raw);
        var dates = (log && log.dates) || {};
        Object.keys(dates).forEach(function (k) {
          if (dates[k] > 0) days[k] = true;
        });
      }
    } catch (e) { /* storage blocked: quiz-derived days only */ }
    if (data) {
      Object.keys(data.q).forEach(function (qid) {
        var r = data.q[qid];
        if (r.due != null && r.stage < 3 && r.attempts > 0) {
          days[dayKey(r.due - INTERVALS[r.stage] * DAY_MS)] = true;
        }
      });
    }
    return days;
  }

  function weekKey(ms) {
    var d = new Date(ms);
    var date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var dayNum = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - dayNum + 3);
    var firstThu = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
    var fDay = (firstThu.getUTCDay() + 6) % 7;
    firstThu.setUTCDate(firstThu.getUTCDate() - fDay + 3);
    var week = 1 + Math.round((date - firstThu) / (7 * DAY_MS));
    return date.getUTCFullYear() + '-W' + (week < 10 ? '0' : '') + week;
  }

  /* Freeze-aware streak (2026-12-10): one missed day per ISO week
     is forgiven. Mirrors sync.js streakWithFreeze; sync.js records
     spent freezes in dk-habit-v1, this stays read-only. */
  function streakDays(data) {
    var days = activityDays(data);
    var spent = {};
    try {
      var habit = JSON.parse(
        window.localStorage.getItem('dk-habit-v1') || '{}');
      (habit.freezeWeeks || []).forEach(function (w) { spent[w] = true; });
    } catch (e) { /* no recorded freezes */ }
    var used = {};
    var bridged = {};
    var t = Date.now();
    /* Streak stays current through yesterday while today is still
       open; today never spends a freeze. */
    if (!days[dayKey(t)]) t -= DAY_MS;
    var n = 0, guard = 0;
    while (guard < 4000) {
      guard += 1;
      if (days[dayKey(t)]) { n += 1; t -= DAY_MS; continue; }
      var wk = weekKey(t);
      if (!bridged[wk] && days[dayKey(t - DAY_MS)]) {
        bridged[wk] = true;
        if (!spent[wk]) used[wk] = true;
        spent[wk] = true;
        t -= DAY_MS; continue;
      }
      break;
    }
    return n;
  }

  function streakLabel(data) {
    var n = streakDays(data);
    if (n === 0) return 'Start today — pass one check to begin your streak';
    return n + '-day streak';
  }

  function renderProgress() {
    var data = load();

    document.querySelectorAll('[data-quiz-state]').forEach(function (el) {
      var slug = el.getAttribute('data-quiz-state');
      var state = lessonState(data, slug);
      var best = data && data.lessons[slug] ? data.lessons[slug].best : 0;
      el.setAttribute('data-state', state);
      el.textContent = stateLabel(state, best);
    });

    document.querySelectorAll('[data-checkpoint-state]').forEach(function (el) {
      var cid = el.getAttribute('data-checkpoint-state');
      var c = data && data.checkpoints[cid];
      if (!c || !c.attempts) {
        el.setAttribute('data-state', 'new');
        el.textContent = 'Not started';
      } else if (c.passed) {
        el.setAttribute('data-state', 'passed');
        el.textContent = '✓ Passed · best ' + Math.round(c.best * 100) + '%';
      } else {
        el.setAttribute('data-state', 'getting');
        el.textContent = 'Best ' + Math.round(c.best * 100) + '% · 80% passes';
      }
    });

    var dueMap = dueByLesson(data);
    var labsFinished = 0;
    document.querySelectorAll('[data-lesson-node]').forEach(function (el) {
      var slug = el.getAttribute('data-lesson-node');
      var state = lessonState(data, slug);
      el.setAttribute('data-state', state);
      var label = el.querySelector('[data-node-state]');
      if (label) {
        var best = data && data.lessons[slug] ? data.lessons[slug].best : 0;
        var text = stateLabel(state, best);
        if (isPythonSlug(slug) && data && data.checkpoints && data.checkpoints['py-checkpoint'] && data.checkpoints['py-checkpoint'].passed) {
          text += ' · \u2713 Code check passed (quiz makes it solid)';
        }
        var lab = labState(slug);
        if (lab) {
          if (lab.done >= lab.total) {
            text += ' · Lab done';
            if (!isPythonSlug(slug)) labsFinished += 1;
          }
          else if (lab.done > 0) text += ' · Lab ' + lab.done + '/' + lab.total;
        } else if (exampleDone(slug)) {
          text += ' · Example done';
        }
        label.textContent = text;
      }
      var oldPill = el.querySelector('.rm-node-review');
      if (oldPill) oldPill.parentNode.removeChild(oldPill);
      if (dueMap[slug]) {
        var pill = document.createElement('span');
        pill.className = 'rm-node-review';
        pill.textContent = '↩ ' + dueMap[slug] + ' review due';
        el.appendChild(pill);
      }
    });

    var due = dueCount(data);
    var upcoming = nextDue(data);
    document.querySelectorAll('[data-review-due]').forEach(function (el) {
      if (due > 0) {
        el.textContent = due + (due === 1 ? ' question is' : ' questions are') +
          ' due for review today — two minutes keeps them stuck.';
      } else if (hasHistory(data)) {
        el.textContent = 'No reviews due right now. Missed questions return on Day 1, Day 4 and Day 14.' +
          (upcoming ? ' Next review lands ' +
            new Date(upcoming).toLocaleDateString(undefined,
              { weekday: 'short', day: 'numeric', month: 'short' }) + '.' : '');
      }
    });

    /* Continue CTA: first lesson in roadmap order that is not yet
       solid/mastered. Honest: earned states only, device-local. */
    document.querySelectorAll('[data-continue]').forEach(function (el) {
      var nodes = document.querySelectorAll('[data-lesson-node]');
      var next = null;
      nodes.forEach(function (n) {
        if (next) return;
        var s = n.getAttribute('data-state');
        if (s !== 'solid' && s !== 'mastered') next = n;
      });
      if (next) {
        var a = next.querySelector('a');
        var title = a ? a.textContent.trim() : 'your next lesson';
        var href = a ? a.getAttribute('href') : '/lessons/lesson-0.html';
        el.innerHTML = '';
        var link = document.createElement('a');
        link.className = 'btn amber';
        link.href = href;
        link.textContent = (hasHistory(data) ? 'Continue: ' : 'Start: ') +
          title + ' →';
        el.appendChild(link);
      } else {
        el.textContent = 'Every lesson quiz is solid or mastered. Keep the review queue green — that is what makes it stick.';
      }
    });

    var solid = 0, passed = 0, pySolid = 0, pyPassed = false;
    if (data) {
      Object.keys(data.lessons).forEach(function (slug) {
        var s = lessonState(data, slug);
        if (s === 'solid' || s === 'mastered') {
          if (isPythonSlug(slug)) pySolid += 1; else solid += 1;
        }
      });
      Object.keys(data.checkpoints).forEach(function (cid) {
        if (data.checkpoints[cid].passed) {
          if (cid === 'py-checkpoint') pyPassed = true; else passed += 1;
        }
      });
    }
    var pyPct = Math.round((pySolid / PYTHON_TOTAL) * 100);
    document.querySelectorAll('[data-python-progress]').forEach(function (el) {
      el.textContent = 'Python track: ' + pySolid + ' of ' + PYTHON_TOTAL +
        ' lesson quizzes solid or mastered' +
        (pyPassed ? ' · Python checkpoint passed.' : '.');
    });
    document.querySelectorAll('[data-python-progress-bar]').forEach(function (el) {
      el.style.width = pyPct + '%';
    });
    document.querySelectorAll('[data-python-progressbar]').forEach(function (el) {
      el.setAttribute('aria-valuenow', String(pyPct));
    });
    var pct = Math.round((solid / LESSON_TOTAL) * 100);
    document.querySelectorAll('[data-devops-progress]').forEach(function (el) {
      if (hasHistory(data)) {
        el.textContent = solid + ' of ' + LESSON_TOTAL +
          ' lesson quizzes solid or mastered · ' + passed +
          ' checkpoint' + (passed === 1 ? '' : 's') + ' passed · ' +
          labsFinished + ' of 3 break-fix labs finished. ' +
          'Keep going — the next lesson is one tap away.';
      }
    });
    document.querySelectorAll('[data-devops-progress-bar]').forEach(function (el) {
      el.style.width = pct + '%';
    });
    document.querySelectorAll('[data-devops-progressbar]').forEach(function (el) {
      el.setAttribute('aria-valuenow', String(pct));
    });

    /* Streak line (roadmap card + lesson strip share the math).
       Cloud sync 2026-12-10: signed in, progress (quiz mastery,
       labs, streak days, freezes) syncs via sync.js to
       /api/devops-sync; signed out it stays device-only. The
       line says which is true right now. */
    var signedIn = !!(window.DevOpsAuth && window.DevOpsAuth.user &&
      window.DevOpsAuth.user());
    var sLabel = streakLabel(data);
    document.querySelectorAll('[data-streak]').forEach(function (el) {
      el.textContent = sLabel +
        ' · ' + solid + ' of ' + LESSON_TOTAL + ' DevOps quizzes solid' +
        ' · ' + pySolid + ' of ' + PYTHON_TOTAL + ' Python quizzes solid.' +
        (signedIn
          ? ' Progress saved to your account.'
          : ' Saved on this device — sign in to sync.');
    });

    /* Lesson header strip: streak + this lesson's track bar. */
    document.querySelectorAll('[data-lesson-progress]').forEach(function (el) {
      var slug = el.getAttribute('data-lesson-slug') || '';
      var py = isPythonSlug(slug);
      var done = py ? pySolid : solid;
      var total = py ? PYTHON_TOTAL : LESSON_TOTAL;
      var trackPct = Math.round((done / total) * 100);
      var text = el.querySelector('.lps-text');
      if (text) {
        var stripText = sLabel + ' · ' + done + ' of ' + total +
          ' quizzes solid';
        var lab = labState(slug);
        if (lab) {
          stripText += lab.done >= lab.total
            ? ' · Lab done'
            : ' · Lab ' + lab.done + '/' + lab.total;
        } else if (exampleDone(slug)) {
          stripText += ' · Example done';
        }
        /* "Saved on this device" rides in the static .lps-note
           beside this text (build_site.py) — no duplicate here. */
        text.textContent = stripText;
      }
      var bar = el.querySelector('[data-lps-bar]');
      if (bar) bar.style.width = trackPct + '%';
      var barWrap = el.querySelector('.lps-bar');
      if (barWrap) barWrap.setAttribute('aria-valuenow', String(trackPct));
    });

  }

  /* Live refresh (Brain QC fix 2026-12-09): a pass inside the
     workspace sim iframe writes localStorage in another document,
     which fires a storage event here; a Your-turn pass in this
     page calls __DK_REFRESH_PROGRESS__ directly. Either way the
     streak + progress strip advance immediately, no reload. */
  window.__DK_REFRESH_PROGRESS__ = renderProgress;
  window.addEventListener('storage', function (e) {
    if (!e.key) { renderProgress(); return; }
    if (e.key === ACTIVITY_KEY || e.key === STORE_KEY ||
        e.key === 'dk-progress-v1' ||
        e.key.indexOf('sim2:') === 0) {
      renderProgress();
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    renderProgress();

    /* Planned-track vote: local pick only, honest label. */
    var VOTE_KEY = 'dk-track-votes-v1';
    var votes = {};
    try {
      votes = JSON.parse(window.localStorage.getItem(VOTE_KEY) || '{}') || {};
    } catch (e) { votes = {}; }
    function paintVote(btn) {
      var tid = btn.getAttribute('data-track-vote');
      var on = !!votes[tid];
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.textContent = on ? '✓ Picked on this device' : 'I’d learn this';
      var note = document.querySelector('[data-vote-note="' + tid + '"]');
      if (note) {
        note.textContent = on
          ? 'Picked on this device. Mail us to make it count beyond this phone.'
          : 'Your pick saves on this device only — no fake totals.';
      }
    }
    document.querySelectorAll('[data-track-vote]').forEach(function (btn) {
      paintVote(btn);
      btn.addEventListener('click', function () {
        var tid = btn.getAttribute('data-track-vote');
        if (votes[tid]) delete votes[tid]; else votes[tid] = true;
        try {
          window.localStorage.setItem(VOTE_KEY, JSON.stringify(votes));
        } catch (e) { /* private mode: pick lives for this view */ }
        paintVote(btn);
      });
    });

    /* Door links (#track-sql) target tracks inside the collapsed
       planned section — open it when the hash points inside. */
    function openPlannedForHash() {
      if (!window.location.hash) return;
      var target = document.querySelector(window.location.hash);
      if (!target) return;
      var det = target.closest ? target.closest('details') : null;
      if (det && !det.open) det.open = true;
    }
    openPlannedForHash();
    window.addEventListener('hashchange', openPlannedForHash);
  });
})();
