/* DevOps Kit — horizontal learning layout (presentation only).
   Desktop >=1024px: lesson left, practice workspace right (sticky).
   Below 1024px: workspace stacks inline after the Practice step, with a
   sticky Check / Hint / Task bar and a task bottom sheet.
   The workspace is the existing simulation page in a same-origin frame:
   sim logic, locks, pricing and checkout are untouched. */
(function () {
  'use strict';
  var pane = document.querySelector('[data-sim-pane]');
  if (!pane) return;
  var frame = pane.querySelector('.sim-frame');
  var simCol = document.querySelector('.sim-col');
  var practiceStep = document.getElementById('step-practice');
  var bar = document.querySelector('[data-sim-actionbar]');
  var sheet = document.querySelector('[data-sim-sheet]');
  var sheetBody = sheet ? sheet.querySelector('[data-sim-sheet-body]') : null;
  var sheetClose = sheet ? sheet.querySelector('[data-sim-sheet-close]') : null;
  var backdrop = document.querySelector('[data-sim-backdrop]');
  var taskBanner = document.querySelector('[data-sim-taskbanner]');
  var taskBannerText = taskBanner ?
    taskBanner.querySelector('.sim-taskbanner-text') : null;
  var lastFocus = null;
  var splitQuery = window.matchMedia('(min-width: 1024px)');
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function frameDoc() {
    try { return frame && frame.contentDocument; } catch (e) { return null; }
  }

  /* Mark the framed sim page as embedded so its own top bar hides and the
     pane chrome carries the context instead. */
  function markEmbedded() {
    var doc = frameDoc();
    if (doc && doc.body) doc.body.classList.add('embedded');
    wireTaskBanner(doc);
  }
  if (frame) frame.addEventListener('load', markEmbedded);

  /* Phone: while the terminal input is focused, pin the current task
     above the keyboard so the learner never types blind. */
  function wireTaskBanner(doc) {
    if (!doc || !taskBanner || doc.__taskBannerWired) return;
    doc.__taskBannerWired = true;
    doc.addEventListener('focusin', function (ev) {
      var t = ev.target;
      if (!t || (t.id !== 'sim2-input' && t.id !== 'term-input' &&
                 t.id !== 'sim2-code')) return;
      if (splitQuery.matches) return;
      if (taskBannerText) taskBannerText.textContent = currentTaskText();
      taskBanner.hidden = false;
    });
    doc.addEventListener('focusout', function (ev) {
      var t = ev.target;
      if (!t || (t.id !== 'sim2-input' && t.id !== 'term-input' &&
                 t.id !== 'sim2-code')) return;
      taskBanner.hidden = true;
    });
  }

  /* Keep the workspace beside the lesson on wide screens and inline at
     its step on narrow ones. Moving the node keeps one mount; sim
     progress persists in the sim's own store across the move. */
  function placePane() {
    if (splitQuery.matches) {
      if (simCol && pane.parentNode !== simCol) {
        simCol.insertBefore(pane, simCol.firstChild);
      }
    } else if (practiceStep && pane.parentNode !== practiceStep.parentNode) {
      practiceStep.parentNode.insertBefore(pane, practiceStep.nextSibling);
    }
  }
  placePane();
  if (splitQuery.addEventListener) splitQuery.addEventListener('change', placePane);

  /* Deep links (#step-practice etc.) land before the pane is placed;
     re-apply the anchor once placement settles so the target is on
     screen, not past it. */
  if (window.location.hash) {
    var target = document.querySelector(window.location.hash);
    if (target) {
      window.requestAnimationFrame(function () {
        target.scrollIntoView({ block: 'start' });
      });
    }
  }

  function focusSimInput() {
    var doc = frameDoc();
    if (!doc) return;
    var input = doc.querySelector('.term-input-row input, #sim2-root input, #sim2-code, .term input');
    if (input) input.focus({ preventScroll: true });
  }

  function goToPractice() {
    pane.scrollIntoView({
      behavior: reducedMotion.matches ? 'auto' : 'smooth',
      block: 'start'
    });
    window.setTimeout(focusSimInput, reducedMotion.matches ? 0 : 350);
  }

  /* Lesson "Run it yourself" / "Open the practice lab" links jump to the
     workspace beside the lesson instead of leaving the page. The href
     stays as the no-JS fallback. */
  document.querySelectorAll('[data-sim-jump]').forEach(function (link) {
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      goToPractice();
    });
  });

  function clickInFrame(selector) {
    var doc = frameDoc();
    if (!doc) return false;
    var el = doc.querySelector(selector);
    if (!el) return false;
    el.click();
    return true;
  }

  var verdictTimer = null;
  function showVerdict(text) {
    /* Round 7: verdict must be visible in the OUTER page above the bar;
       the iframe diag can be locked, hidden or scrolled away. */
    if (!taskBanner || !text) return;
    if (taskBannerText) taskBannerText.textContent = text;
    var label = taskBanner.querySelector('.sim-taskbanner-label');
    if (label) label.textContent = 'Check';
    taskBanner.hidden = false;
    if (verdictTimer) clearTimeout(verdictTimer);
    verdictTimer = setTimeout(function () { taskBanner.hidden = true; }, 8000);
  }
  function doCheck() {
    closeSheet();
    /* v2 sims expose #sim2-check. Classic sims grade each command as it
       runs, so Check focuses the terminal and surfaces the step card. */
    if (clickInFrame('#sim2-check')) {
      /* Feedback renders inside the frame near its bottom, where the
         fixed outer action bar covers it on phones. Scroll the frame
         content up and the page so the verdict sits above the bar. */
      setTimeout(function () {
        var doc = frameDoc();
        if (doc) {
          var diag = doc.querySelector('.sim2-diag, #sim2-diag, .sim2-feedback');
          if (diag && diag.textContent.trim()) {
            showVerdict(diag.textContent.trim());
            var r = diag.getBoundingClientRect();
            var win = frame.contentWindow;
            if (win && r.bottom > win.innerHeight - 110) win.scrollBy(0, r.bottom - win.innerHeight + 110);
          }
        }
        if (!splitQuery.matches) {
          var wrap = pane.querySelector('.sim-frame-wrap');
          if (wrap) {
            var wr = wrap.getBoundingClientRect();
            var barH = bar ? bar.offsetHeight : 72;
            window.scrollBy(0, wr.bottom - (window.innerHeight - barH - 8));
          }
        }
      }, 80);
      return;
    }
    goToPractice();
  }

  function doHint() {
    closeSheet();
    if (clickInFrame('#btn-hint, #sim2-hint-btn')) {
      /* Belt and braces (Brain QC 2026-12-08): make sure the hint
         feedback is visible inside the frame after the click. */
      setTimeout(function () {
        var doc = frameDoc();
        if (!doc) return;
        var hints = doc.querySelectorAll('.sim2-hint');
        var el = hints.length ? hints[hints.length - 1]
          : doc.querySelector('.stepcard .snote');
        if (el && el.scrollIntoView) {
          try { el.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
        }
      }, 60);
      return;
    }
    openSheet();
  }

  function doReset() {
    closeSheet();
    /* Embedded mode hides the inner control row, so Reset lives here.
       v2: #sim2-reset. Classic: the engine's reset button if present,
       else reload the frame (progress persists in the sim store). */
    if (clickInFrame('#sim2-reset, #btn-reset')) return;
    try { frame.contentWindow.location.reload(); } catch (e) { /* ignore */ }
  }

  function currentTaskText() {
    var doc = frameDoc();
    if (doc) {
      var classic = doc.getElementById('step-text');
      if (classic && classic.textContent.trim()) return classic.textContent.replace(/\s+/g, ' ').replace(/([.!?])([A-Z])/g, '$1 $2').trim();
      var instr = doc.getElementById('sim2-instruction');
      if (instr && instr.textContent.trim()) return instr.textContent.trim();
    }
    var goal = pane.querySelector('.sim-pane-goal');
    return goal ? goal.textContent.trim() : '';
  }

  function openSheet() {
    if (!sheet) return;
    lastFocus = document.activeElement;
    if (sheetBody) sheetBody.textContent = currentTaskText();
    sheet.hidden = false;
    if (backdrop) backdrop.hidden = false;
    document.body.classList.add('sim-sheet-open');
    if (sheetClose) sheetClose.focus();
  }

  function closeSheet() {
    if (!sheet) return;
    sheet.hidden = true;
    if (backdrop) backdrop.hidden = true;
    document.body.classList.remove('sim-sheet-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.querySelectorAll('[data-sim-check]').forEach(function (b) {
    b.addEventListener('click', doCheck);
  });
  document.querySelectorAll('[data-sim-hint]').forEach(function (b) {
    b.addEventListener('click', doHint);
  });
  document.querySelectorAll('[data-sim-task]').forEach(function (b) {
    b.addEventListener('click', openSheet);
  });
  document.querySelectorAll('[data-sim-goto]').forEach(function (b) {
    b.addEventListener('click', goToPractice);
  });
  document.querySelectorAll('[data-sim-reset]').forEach(function (b) {
    b.addEventListener('click', doReset);
  });
  if (sheetClose) sheetClose.addEventListener('click', closeSheet);
  if (backdrop) backdrop.addEventListener('click', closeSheet);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && sheet && !sheet.hidden) closeSheet();
  });

  /* Dock the sticky bar above the on-screen keyboard. */
  function dockBar() {
    if (!bar || !window.visualViewport) return;
    var vv = window.visualViewport;
    var keyboard = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--sim-kbd', keyboard + 'px');
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', dockBar);
    window.visualViewport.addEventListener('scroll', dockBar);
    dockBar();
  }
})();
