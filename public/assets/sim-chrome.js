/* sim-chrome.js — new simulation chrome around the untouched engine.
   Loaded AFTER /assets/sim.js. It only observes what the engine
   does (step-count text, terminal hint lines) and wires the new chrome:
   top progress bar, done flash, hint toggle, tap-to-insert command pill,
   quick keys (Tab / ArrowUp), and 100dvh + visualViewport keyboard
   handling. It never touches engine/sim.js or SIM_DATA.

   ORDER MATTERS: the terminal-output observer is registered BEFORE the
   step-count observer. The engine prints "— Step done." and only then
   advances the step count, in one synchronous block; observers fire in
   registration order, so the flash must read the step number first. */
(function () {
  'use strict';
  var term = document.getElementById('term');
  if (!term) return;
  var out = document.getElementById('term-out');
  var input = document.getElementById('term-input');
  var stepCard = document.getElementById('step-card');
  var stepText = document.getElementById('step-text');
  var stepCount = document.getElementById('step-count');
  var progFill = document.getElementById('sim-prog-fill');
  var doneBadge = document.getElementById('step-done-badge');
  var hintBtn = document.getElementById('btn-hint');
  var tabBtn = document.getElementById('btn-tab');
  var upBtn = document.getElementById('btn-up');
  if (!out || !input || !stepCard || !stepCount) return;

  var totalSteps = 0, currentStep = 1, freePlay = false;
  var m = /Step (\d+) of (\d+)/.exec(stepCount.textContent || '');
  if (m) { currentStep = parseInt(m[1], 10); totalSteps = parseInt(m[2], 10); }

  function setProgress() {
    if (!progFill) return;
    var pct = freePlay ? 100 : (totalSteps > 1
      ? Math.round(((currentStep - 1) / totalSteps) * 100) : 0);
    progFill.style.width = pct + '%';
  }
  function scrollBottom() { out.scrollLeft = 0; out.scrollTop = out.scrollHeight; }

  /* Mobile nudge (Gemini 7.8 fix 2026-12-09): at phone widths a
     small in-flow hint under the topbar — long labs are easier
     on a laptop. In-flow (never an overlay), so it cannot cover
     the terminal input or controls. Dismissal persists in
     localStorage ('dk-mobile-nudge-v1', shared with sim2). */
  (function mobileNudge() {
    try {
      if (window.localStorage.getItem('dk-mobile-nudge-v1') === '1') return;
      if (!window.matchMedia || !window.matchMedia('(max-width: 680px)').matches) return;
      var shell = document.querySelector('.sim-shell');
      var topbar = document.querySelector('.sim-topbar');
      if (!shell || !topbar) return;
      var nudge = document.createElement('div');
      nudge.className = 'sim-nudge';
      nudge.setAttribute('role', 'note');
      var text = document.createElement('span');
      text.textContent = 'Best on a laptop for long labs — this works on your phone too.';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sim-nudge-x';
      btn.textContent = 'Got it';
      btn.setAttribute('aria-label', 'Dismiss this hint');
      btn.addEventListener('click', function () {
        try { window.localStorage.setItem('dk-mobile-nudge-v1', '1'); } catch (e) {}
        if (nudge.parentNode) nudge.parentNode.removeChild(nudge);
      });
      nudge.appendChild(text);
      nudge.appendChild(btn);
      topbar.parentNode.insertBefore(nudge, topbar.nextSibling);
    } catch (e) { /* storage blocked: no nudge, sim unaffected */ }
  })();

  /* Focus-scroll guard (mirrors engine/sim.js): focusing the input makes
     the browser scroll scrollable ancestors to reveal it; any horizontal
     scrollable overflow then shifts the terminal left and clips labels
     and the prompt while the learner types. Reset every horizontal
     scroll position on focus, and bring the input into view with a
     vertical-only scroll — never scrollIntoView, which also moves
     ancestors horizontally. */
  function resetHScroll() {
    if (out) out.scrollLeft = 0;
    var term = document.getElementById('term');
    if (term) {
      term.scrollLeft = 0;
      var wraps = term.querySelectorAll('.ttablewrap');
      for (var i = 0; i < wraps.length; i++) wraps[i].scrollLeft = 0;
    }
    var se = document.scrollingElement;
    if (se && se.scrollLeft) se.scrollLeft = 0;
  }
  function bringInputIntoView() {
    if (!input) return;
    var rect = input.getBoundingClientRect();
    var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    var dy = 0;
    if (rect.bottom > vh - 8) dy = rect.bottom - (vh - 8);
    else if (rect.top < 8) dy = rect.top - 8;
    if (dy) window.scrollBy(0, dy);
    resetHScroll();
  }

  /* --- done flash: the engine prints "— Step done. Next: —" into the
         terminal right when a step completes. Flash the card green for
         900ms with a "✓ STEP N COMPLETE" badge. Skips print a different
         line, so they never flash. Registered FIRST (see note above). --- */
  function flashDone(n) {
    if (!doneBadge || !stepCard) return;
    doneBadge.textContent = '✓ STEP ' + n + ' COMPLETE';
    stepCard.classList.add('done-flash');
    setTimeout(function () { stepCard.classList.remove('done-flash'); }, 900);
  }

  /* Honest activity log for the streak (Gemini-fix 2026-12-08):
     a completed classic-sim step is a real pass event for today. */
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
  }
  if (out && 'MutationObserver' in window) {
    var outObs = new MutationObserver(function (records) {
      records.forEach(function (rec) {
        rec.addedNodes.forEach(function (node) {
          if (!node || node.nodeType !== 1) return;
          var txt = node.textContent || '';
          if (txt.indexOf('— Step done.') === 0) {
            flashDone(currentStep);
            markActivity();
            currentStep++;
            setProgress();
          } else if (txt.indexOf('— Skipped step ') === 0) {
            var sm = /Skipped step (\d+)/.exec(txt);
            if (sm) { currentStep = parseInt(sm[1], 10) + 1; setProgress(); }
          } else if (txt.indexOf('— Guided steps done.') === 0 ||
                     txt.indexOf('— Free play:') === 0) {
            freePlay = true;
            setProgress();
          }
        });
      });
    });
    outObs.observe(out, { childList: true });
  }

  /* --- progress bar follows the engine's step-count text --- */
  if (stepCount && 'MutationObserver' in window) {
    var countObs = new MutationObserver(function () {
      var t = stepCount.textContent || '';
      var mm = /Step (\d+) of (\d+)/.exec(t);
      if (mm) {
        currentStep = parseInt(mm[1], 10);
        totalSteps = parseInt(mm[2], 10);
        freePlay = false;
      } else if (t.indexOf('Guided steps done') === 0) {
        freePlay = true;
      }
      setProgress();
    });
    countObs.observe(stepCount, { childList: true, characterData: true, subtree: true });
  }
  setProgress();

  /* --- hint toggle: hide/show the step note (the engine re-renders the
         note on every step, but the state lives as a class on the card,
         so it survives re-renders) --- */
  if (hintBtn && stepCard) {
    hintBtn.addEventListener('click', function () {
      var hidden = stepCard.classList.toggle('hint-hidden');
      hintBtn.textContent = hidden ? 'Show hint' : 'Hide hint';
      hintBtn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      /* Showing the hint must bring it into view (Brain QC 2026-12-08:
         hint feedback landed off-screen). Vertical-only scroll. */
      if (!hidden) {
        var note = stepCard.querySelector('.snote');
        if (note) {
          /* Vertical-only: scroll the window just enough to show
             the note's bottom; never scrollIntoView. */
          try {
            var r = note.getBoundingClientRect();
            if (r.bottom > window.innerHeight) {
              window.scrollBy(0, r.bottom - window.innerHeight + 8);
            }
          } catch (e) { /* ignore */ }
        }
      }
    });
  }

  /* --- tap-to-insert: tapping the command pill fills the input --- */
  if (stepText) {
    stepText.addEventListener('click', function (e) {
      var pill = e.target.closest ? e.target.closest('.scmd') : null;
      if (!pill) return;
      input.value = pill.textContent.trim();
      try { input.focus({ preventScroll: true }); } catch (err) { input.focus(); }
    });
  }

  /* --- quick keys: dispatch the same keydown the engine listens for --- */
  function sendKey(key) {
    var ev = new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true });
    input.dispatchEvent(ev);
    try { input.focus({ preventScroll: true }); } catch (err) { input.focus(); }
  }
  if (tabBtn) tabBtn.addEventListener('click', function () { sendKey('Tab'); });
  if (upBtn) upBtn.addEventListener('click', function () { sendKey('ArrowUp'); });

  /* --- 100dvh + visualViewport: when the phone keyboard slides up,
         shrink the shell to the visible height and keep the output
         scrolled to the bottom. The keyboard also collapses the
         lesson card (kbd-open) so the terminal input stays visible
         instead of being squeezed behind the keyboard. --- */
  var shell = term.closest ? term.closest('.sim-shell') : null;
  var fullH = 0; /* tallest viewport seen = keyboard closed */
  function setKbd(open) {
    if (!shell) return;
    if (open) shell.classList.add('kbd-open');
    else shell.classList.remove('kbd-open');
  }
  function updateKbd() {
    var h = (window.visualViewport && window.visualViewport.height) ||
      window.innerHeight;
    if (h > fullH) fullH = h;
    /* keyboard open = visible height dropped well below full height.
       BOTH conditions must hold. The ratio guard (visual height vs
       the layout height) can never fire on desktop, where the two are
       equal even after a window resize — so desktop users are
       untouched even if they shrink the window and focus the input.
       (On iOS innerHeight shrinks with the keyboard, so the ratio
       guard blocks there; the shell still shrinks via fitViewport,
       as before — this fix targets Android.) */
    var dropped = (fullH - h) > 150;
    var shrunk = h < window.innerHeight * 0.9;
    setKbd(dropped && shrunk);
  }
  function fitViewport() {
    var h = (window.visualViewport && window.visualViewport.height) ||
      window.innerHeight;
    document.documentElement.style.setProperty('--sim-h', h + 'px');
    updateKbd();
    scrollBottom();
  }
  var vvTimer = null;
  function onViewportResize() {
    clearTimeout(vvTimer);
    vvTimer = setTimeout(fitViewport, 100);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onViewportResize);
  }
  window.addEventListener('orientationchange', function () {
    fullH = 0;
    fitViewport();
  });
  fitViewport();

  /* --- blinking block cursor (look only): a green block parked at
         the caret, measured from the input's own font. Hidden when
         unfocused, when text is selected, or when measuring fails
         (the native caret-color caret remains the fallback). --- */
  var cursorEl = term.querySelector('.term-cursor');
  var measureCtx = null;
  function placeCursor() {
    if (!cursorEl) return;
    var show = document.activeElement === input &&
      input.selectionStart === input.selectionEnd;
    if (!show) { cursorEl.classList.remove('on'); return; }
    try {
      if (!measureCtx) {
        measureCtx = document.createElement('canvas').getContext('2d');
      }
      var cs = window.getComputedStyle(input);
      measureCtx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      var before = input.value.slice(0, input.selectionStart || 0);
      var w = measureCtx.measureText(before).width;
      var left = w - (input.scrollLeft || 0);
      var maxLeft = input.clientWidth - 10;
      if (left < 0 || left > maxLeft) {
        cursorEl.classList.remove('on');
        return;
      }
      cursorEl.style.left = left + 'px';
      cursorEl.classList.add('on');
    } catch (e) { cursorEl.classList.remove('on'); }
  }
  ['input', 'keyup', 'click', 'focus', 'select'].forEach(function (ev) {
    input.addEventListener(ev, placeCursor);
  });
  input.addEventListener('blur', function () {
    if (cursorEl) cursorEl.classList.remove('on');
  });

  /* --- keyboard nudge: on focus, re-check the viewport once the
         keyboard animation has settled, and bring the input into
         view. Secondary to the card collapse. --- */
  input.addEventListener('focus', function () {
    resetHScroll();
    if (window.requestAnimationFrame) requestAnimationFrame(resetHScroll);
    updateKbd();
    setTimeout(updateKbd, 350);
    setTimeout(function () {
      if (document.activeElement !== input) return;
      bringInputIntoView();
      scrollBottom();
    }, 300);
  });
  input.addEventListener('blur', function () {
    /* viewport resize (keyboard closing) re-evaluates; re-check here
       too in case no resize fires. */
    setTimeout(updateKbd, 100);
  });
})();
