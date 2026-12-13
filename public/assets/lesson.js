/* lesson.js — lesson pages: scroll progress bar + Copy buttons on
   command blocks. Loaded at the end of each lesson page. */
(function () {
  'use strict';
  /* Sticky 4px progress bar under the lesson header, driven by scroll.
     When devops-app.js switches it to real completion (signed in), the
     scroll driver stands down: __DEVOPS_COMPLETION_BAR__ is true. */
  var fill = document.getElementById('lesson-progress-fill');
  if (fill) {
    var ticking = false;
    function update() {
      ticking = false;
      if (window.__DEVOPS_COMPLETION_BAR__) return;
      var doc = document.documentElement;
      var max = doc.scrollHeight - window.innerHeight;
      var pct = max > 0 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0;
      fill.style.width = pct + '%';
    }
    window.addEventListener('scroll', function () {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    update();
  }

  /* Copy buttons on every command block. Copies the command text only
     (not the EXPECTED OUTPUT section). Button says "Copied ✓" for 1.5s. */
  document.querySelectorAll('.codeblock').forEach(function (block) {
    var btn = block.querySelector('.cb-copy');
    var pre = block.querySelector('pre');
    if (!btn || !pre) return;
    btn.addEventListener('click', function () {
      var text = pre.textContent || '';
      function done() {
        btn.textContent = 'Copied ✓';
        setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      } else {
        fallbackCopy(text);
        done();
      }
    });
  });
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  /* Sidebar toggle (narrow widths): the lessons list opens as a drawer
     over the page. On desktop the sidebar is always visible and the
     button is hidden by CSS. Tapping a lesson link closes the drawer. */
  var sbBtn = document.getElementById('btn-sidebar');
  var sbNav = document.getElementById('lesson-sidebar');
  if (sbBtn && sbNav) {
    sbBtn.addEventListener('click', function () {
      var open = document.body.classList.toggle('sidebar-open');
      sbBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    function closeSidebar() {
      document.body.classList.remove('sidebar-open');
      sbBtn.setAttribute('aria-expanded', 'false');
    }
    sbNav.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', closeSidebar);
    });
    /* Close × in the sidebar head, outside tap, and Escape — a phone
       user must never feel trapped in the drawer (2026-12-13). */
    var sbHead = sbNav.querySelector('.sb-head');
    if (sbHead && !sbHead.querySelector('.sb-close')) {
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'sb-close';
      closeBtn.setAttribute('aria-label', 'Close lessons list');
      closeBtn.textContent = '\u00d7';
      closeBtn.addEventListener('click', closeSidebar);
      sbHead.appendChild(closeBtn);
    }
    document.addEventListener('click', function (e) {
      if (!document.body.classList.contains('sidebar-open')) return;
      if (sbNav.contains(e.target) || sbBtn.contains(e.target)) return;
      closeSidebar();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSidebar();
    });
    /* Round 6: hide the "more lessons" cue once the drawer is scrolled
       to its end (cue itself is fixed-position CSS while open). */
    function sbCue() {
      var atEnd = sbNav.scrollTop + sbNav.clientHeight >= sbNav.scrollHeight - 8;
      sbNav.classList.toggle('sb-at-end', atEnd);
    }
    sbNav.addEventListener('scroll', sbCue, { passive: true });
    sbBtn.addEventListener('click', function () { setTimeout(sbCue, 0); });
  }
  /* Faded worked example (lesson template v2): Check validates the
     learner's completed text against authored patterns and names the
     first gap. Progress persists locally; opening the solution marks
     the step assisted. */
  var PKEY = 'dk-progress-v1';
  function loadProgress() {
    try { return JSON.parse(localStorage.getItem(PKEY) || '{}'); }
    catch (e) { return {}; }
  }
  function saveProgress(p) {
    try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch (e) {}
  }
  function markRail(stepId, assisted) {
    var link = document.querySelector('[data-rail="' + stepId + '"]');
    if (!link) return;
    link.classList.add('done');
    var tick = link.querySelector('.rail-tick');
    if (tick) tick.textContent = assisted ? '✓ (assisted) ' : '✓ ';
  }
  /* Honest activity log for the streak (Brain QC fix 2026-12-09):
     a passed Your-turn is a real pass event for today, same as a
     passed sim task or quiz answer. The progress strip refreshes
     immediately after the write. */
  function markActivity() {
    try {
      var d = new Date();
      var m = d.getMonth() + 1, day = d.getDate();
      var key = d.getFullYear() + '-' + (m < 10 ? '0' : '') + m +
        '-' + (day < 10 ? '0' : '') + day;
      var log = { v: 1, dates: {} };
      var raw = window.localStorage.getItem('dk-activity-v1');
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.dates) log = parsed;
      }
      log.dates[key] = (log.dates[key] || 0) + 1;
      window.localStorage.setItem('dk-activity-v1', JSON.stringify(log));
    } catch (e) { /* best-effort */ }
    if (window.__DK_REFRESH_PROGRESS__) window.__DK_REFRESH_PROGRESS__();
  }
  function fadedPassed(slug, result, extraText) {
    result.hidden = false;
    result.className = 'faded-result pass';
    result.textContent = '✓ Passed. Your completed version does the job. Open the expected output below to compare, then do the practice lab.' +
      (extraText ? '\n' + extraText : '');
    var p = loadProgress();
    p[slug] = p[slug] || {};
    var firstPass = !p[slug].faded;
    p[slug].faded = true;
    saveProgress(p);
    markRail('step-yourturn', !!p[slug].assisted);
    if (firstPass) markActivity();
    else if (window.__DK_REFRESH_PROGRESS__) window.__DK_REFRESH_PROGRESS__();
  }
  function fadedFailed(result, failMsg, stdout) {
    result.hidden = false;
    result.className = 'faded-result fail';
    result.textContent = 'Not yet — ' + failMsg;
    if (stdout && stdout.length && failMsg.indexOf('Your output:') === -1) {
      var out = document.createElement('span');
      out.className = 'faded-out';
      out.textContent = 'Your output:\n' + stdout.join('\n');
      result.appendChild(out);
    }
  }
  document.querySelectorAll('.faded-editor').forEach(function (ta) {
    var slug = ta.getAttribute('data-lesson');
    var starter = ta.value;
    var result = document.getElementById('faded-result-' + slug);
    var prog = loadProgress();
    if (prog[slug] && prog[slug].faded) {
      markRail('step-yourturn', !!prog[slug].assisted);
    }
    var checkBtn = document.querySelector('[data-faded-check="' + slug + '"]');
    var resetBtn = document.querySelector('[data-faded-reset="' + slug + '"]');
    if (resetBtn) resetBtn.addEventListener('click', function () {
      ta.value = starter;
      if (result) { result.hidden = true; result.textContent = ''; }
      ta.focus();
    });
    if (!checkBtn || !result) return;

    /* Python faded examples (data-run-checks): really execute via
       the Pyodide worker and grade output/state (Brain QC fix
       2026-12-09). DevOps faded examples keep the pattern checker
       below, unchanged. */
    var runChecks = ta.getAttribute('data-run-checks');
    if (runChecks) {
      var runCfg = null;
      try { runCfg = JSON.parse(runChecks); } catch (e) { runCfg = null; }
      /* Symbol bar + curly-quote normalize (same as the sim code
         editor): insert at cursor without stealing focus. */
      var symbar = document.querySelector('[data-faded-symbar="' + slug + '"]');
      if (symbar) {
        symbar.querySelectorAll('.faded-sym').forEach(function (b) {
          b.addEventListener('mousedown', function (e) { e.preventDefault(); });
          b.addEventListener('click', function () {
            var sym = b.getAttribute('data-sym');
            var insert = sym === 'Tab' ? '    ' : sym;
            var start = ta.selectionStart || 0;
            var end = ta.selectionEnd || 0;
            ta.setRangeText(insert, start, end, 'end');
            ta.focus();
          });
        });
      }
      ta.addEventListener('input', function () {
        var v = ta.value;
        if (!/[“”‘’]/.test(v)) return;
        var pos = ta.selectionStart;
        ta.value = v.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
        try { ta.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
      });
      var checking = false;
      checkBtn.addEventListener('click', function () {
        if (checking || !runCfg) return;
        checking = true;
        checkBtn.disabled = true;
        var btnLabel = checkBtn.textContent;
        checkBtn.textContent = 'Running…';
        result.hidden = false;
        result.className = 'faded-result fail';
        result.textContent = 'Running your code…';
        var done = function () {
          checking = false;
          checkBtn.disabled = false;
          checkBtn.textContent = btnLabel;
        };
        var runner = window.PYTHON_RUNNER;
        var checker = window.FADED_PYTHON;
        if (!runner || !checker) {
          fadedFailed(result, 'The Python engine could not load. Check your connection, then press Check my work again.');
          done();
          return;
        }
        var scenario = checker.scenarioFor(runCfg);
        runner.prepare({
          onStatus: function (text) {
            result.textContent = text;
          }
        }, scenario).then(function () {
          result.textContent = 'Running your code…';
          return checker.checkWithEvaluator(runner, ta.value || '', runCfg);
        }).then(function (res) {
          if (res.pass) {
            fadedPassed(slug, result, res.stdout && res.stdout.length
              ? 'Your output:\n' + res.stdout.join('\n') : '');
          } else {
            fadedFailed(result, res.message, res.stdout);
          }
          done();
        }, function () {
          fadedFailed(result, 'The Python engine could not load — you may be offline, or the download was blocked. The lesson still reads fine. Check your connection, then press Check my work again.');
          done();
        });
      });
      return;
    }

    checkBtn.addEventListener('click', function () {
      var checks = [];
      try { checks = JSON.parse(ta.getAttribute('data-checks') || '[]'); }
      catch (e) { checks = []; }
      var text = ta.value || '';
      var failMsg = '';
      for (var i = 0; i < checks.length; i++) {
        var ok = false;
        try { ok = new RegExp(checks[i].pattern, 'im').test(text); }
        catch (e) { ok = false; }
        if (!ok) { failMsg = checks[i].fail; break; }
      }
      if (failMsg) {
        fadedFailed(result, failMsg);
      } else {
        fadedPassed(slug, result);
      }
    });
  });
  document.querySelectorAll('[data-solution]').forEach(function (d) {
    d.addEventListener('toggle', function () {
      if (!d.open) return;
      var slug = d.getAttribute('data-solution');
      var p = loadProgress();
      p[slug] = p[slug] || {};
      p[slug].assisted = true;
      saveProgress(p);
      if (p[slug].faded) markRail('step-yourturn', true);
    });
  });
})();
