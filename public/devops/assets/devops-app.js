/* devops-app.js — DevOps Kit login, payment (Razorpay + UPI), progress
   and resume. Runs on every page of the site.
   Rules: prices come from the server, never from this file. The secret
   key never appears here. Lessons and sims are locked on the page until
   the server says the phase is owned. */
(function () {
  'use strict';

  var LESSON_TITLES = {
    "lesson-0": "Lesson 0 — Before the Terminal",
    "error-decoder": "Error Decoder",
    "linux-basics": "Linux Command Line", "git-basics": "Git Basics", "linux-server": "Linux Server Lab",
    "p1-start": "Start Here — Phase 1", "p1-kafka": "Kafka Lab",
    "p1-postgresql": "PostgreSQL Lab", "p1-redis": "Redis Lab",
    "p1-object-store": "Object Store Lab", "p1-load-balancer": "Load Balancer Lab",
    "p1-end-to-end": "End-to-End Lab", "p2-start": "Start Here — Phase 2",
    "p2-zero-cost": "Zero-Cost Lab", "p2-kubernetes": "Kubernetes Lab",
    "p2-break-fix": "Break-and-Fix Labs", "p2-cheat-sheets": "Cheat Sheets",
    "p2-interview": "Interview Pack", "p2-portfolio": "Portfolio Projects",
    "p2-resume": "Resume Bullets", "p2-best-sites": "Best Sites"
  };
  var PHASE1_LESSONS = ["p1-start", "p1-kafka", "p1-postgresql", "p1-redis", "p1-object-store", "p1-load-balancer", "p1-end-to-end"];
  var PHASE2_LESSONS = ["p2-start", "p2-zero-cost", "p2-kubernetes", "p2-break-fix", "p2-cheat-sheets", "p2-interview", "p2-portfolio", "p2-resume", "p2-best-sites"];
  var FREE_SIMS = { kafka: true, 'lesson-0': true, 'error-decoder': true, 'linux-basics': true, 'git-basics': true, 'linux-server-demo': true, 'v2-docker-fix': true, 'quiz-lesson-0': true, 'quiz-error-decoder': true, 'quiz-checkpoint-free': true, 'quiz-review': true,
    /* Python track wave 1: free for now (owner pricing pending). */
    'py-0-sim': true, 'py-1-sim': true, 'py-2-sim': true, 'py-3-sim': true, 'py-4-sim': true, 'py-5-sim': true, 'py-6-sim': true, 'py-7-sim': true,
    'quiz-py-0': true, 'quiz-py-1': true, 'quiz-py-2': true, 'quiz-py-3': true, 'quiz-py-4': true, 'quiz-py-5': true, 'quiz-py-6': true, 'quiz-py-7': true, 'quiz-py-checkpoint': true };
  var FREE_LESSONS = { "lesson-0": true, "error-decoder": true, "linux-basics": true, "git-basics": true,
    "py-0": true, "py-1": true, "py-2": true, "py-3": true, "py-4": true, "py-5": true, "py-6": true, "py-7": true };
  var PHASE_NAMES = { phase1: "Phase 1", phase2: "Phase 2", bundle: "Both phases" };
  var PHASE_PRICES = { phase1: "₹399", phase2: "₹799", bundle: "₹999" };

  var state = null; /* { entitlements, progress } from /api/devops-state */
  var stateLoaded = false;
  var currentUser = null;
  /* While either is true, the page must not show signed-out UI:
     no "Sign in" button, no locked buy buttons, no lock screen text.
     authPending = Firebase has not said who is signed in yet.
     statePending = signed in, but ownership/progress not loaded yet. */
  var authPending = true;
  var statePending = false;
  function isPending() { return authPending || statePending; }
  function updatePending() {
    document.body.classList.toggle('app-pending', isPending());
  }

  function page() { return (document.body && document.body.getAttribute('data-page')) || ''; }
  function pagePhase() { return (document.body && document.body.getAttribute('data-phase')) || ''; }
  function pageLesson() { return (document.body && document.body.getAttribute('data-lesson')) || ''; }
  function pageSim() { return (document.body && document.body.getAttribute('data-sim')) || ''; }
  function owns(phase) {
    /* Python track wave 1 is free for everyone (owner pricing
       pending) — owned without any entitlement. */
    if (phase === 'python' || phase === 'free') return true;
    /* The bundle is owned only when both phases are owned. */
    if (phase === 'bundle') return owns('phase1') && owns('phase2');
    /* Hands-on Labs (/labs/): open to every paying buyer — any phase. */
    if (phase === 'paid') return owns('phase1') || owns('phase2');
    return !!(state && state.entitlements && state.entitlements[phase]);
  }
  function isLocked(phase) { return !owns(phase); }
  /* Read-only ownership hook for the quiz review queue: paid-phase
     review questions stay locked until the phase is owned. The
     devops-state event tells the review page to re-render. */
  window.__DEVOPS_OWNS__ = function (phase) { return owns(phase); };
  function announceState() {
    try { document.dispatchEvent(new Event('devops-state')); } catch (e) { /* older browsers */ }
  }

  /* ---- toast ---- */
  var toastEl = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toastEl.hidden = true; }, 5000);
  }

  /* ---- API ---- */
  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    function run(token) {
      if (token) headers.Authorization = 'Bearer ' + token;
      return fetch(path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) {
            var err = new Error(data.message || ('Request failed (' + res.status + ')'));
            err.status = res.status;
            err.code = data.code;
            throw err;
          }
          return data;
        });
      });
    }
    if (opts.auth === false) return run(null);
    if (!window.DevOpsAuth) return Promise.reject(new Error('Sign-in did not load.'));
    return window.DevOpsAuth.getIdToken().then(function (token) {
      if (!token) throw new Error('Sign in first.');
      return run(token);
    });
  }

  function refreshState() {
    if (!currentUser) { state = null; stateLoaded = false; statePending = false; applyPage(); announceState(); return Promise.resolve(null); }
    statePending = true;
    updatePending();
    return api('/api/devops-state', { method: 'GET' }).then(function (data) {
      state = data;
      stateLoaded = true;
      statePending = false;
      applyPage();
      announceState();
      return data;
    }).catch(function (err) {
      /* Keep the last good state: a failed load must never flash the
         page back to locked for someone who owns the phase. */
      statePending = false;
      applyPage();
      throw err;
    });
  }

  function saveProgress(body) {
    if (!currentUser) return Promise.resolve(null);
    return api('/api/devops-state', { method: 'POST', body: body }).then(function (data) {
      if (data && data.progress && state) state.progress = data.progress;
      return data;
    }).catch(function () { return null; });
  }

  /* ---- gating ---- */
  function applyPage() {
    updatePending();
    var p = page();
    if (p === 'landing') applyLanding();
    else if (p === 'lesson') applyLesson();
    else if (p === 'sim') applySim();
    /* pay buttons everywhere: show the right label for the state.
       Buttons inside a lock screen are managed by applyLesson/applySim
       (sign-in first when logged out), so skip them here.
       While the sign-in state is unknown, buttons stay visible but
       unclickable — never a buy button for an owner, never a dead
       button for a buyer. */
    document.querySelectorAll('.pay-btn').forEach(function (btn) {
      if (btn.closest('#lock-screen')) return;
      /* The sticky bar's buy button is fully managed by applyLanding
         (it hides for ANY owned phase); the generic rule below would
         un-hide it for a Phase 2-only buyer. Skip it here. */
      if (btn.id === 'sticky-buy') return;
      var ph = btn.getAttribute('data-phase');
      if (ph === 'bundle') {
        /* The bundle only makes sense when you own neither phase:
           owning one already, that phase alone costs less than ₹999. */
        btn.hidden = owns('phase1') || owns('phase2');
        btn.disabled = isPending();
        return;
      }
      if (owns(ph)) { btn.hidden = true; }
      else { btn.hidden = false; btn.disabled = isPending(); }
    });
    document.querySelectorAll('.owned-download').forEach(function (btn) {
      var ph = btn.getAttribute('data-phase');
      btn.hidden = !owns(ph);
    });
    document.querySelectorAll('.owned-note').forEach(function (el) {
      var ph = el.getAttribute('data-phase');
      el.hidden = !owns(ph);
    });
  }

  function applyLanding() {
    /* curriculum rows: lock / done / continue marks */
    document.querySelectorAll('.lesson-row').forEach(function (row) {
      var slug = row.getAttribute('data-lesson');
      var ph = row.getAttribute('data-phase');
      var main = row.querySelector('.lr-main');
      if (!main || !slug || !ph) return;
      var old = row.querySelector('.row-flag');
      if (old) old.remove();
      var prog = state && state.progress && state.progress.lessons ? state.progress.lessons[slug] : null;
      var flag = document.createElement('span');
      flag.className = 'row-flag';
      if (prog && prog.completed) {
        flag.textContent = ' ✓ Done';
        flag.classList.add('done');
        row.classList.add('row-done');
      } else if (state && state.progress && state.progress.lastLesson === slug) {
        flag.textContent = ' ← Continue here';
        flag.classList.add('continue');
        row.classList.add('row-continue');
      } else if (!FREE_LESSONS[slug] && isLocked(ph) && !isPending()) {
        flag.textContent = ' 🔒 ' + PHASE_PRICES[ph];
        flag.classList.add('locked');
        row.classList.add('row-locked');
      } else {
        return;
      }
      main.appendChild(flag);
    });
    /* sim cards: gated sims show the lock (never while still loading) */
    document.querySelectorAll('.simcard').forEach(function (card) {
      var sim = card.getAttribute('data-sim');
      var ph = card.getAttribute('data-phase');
      var btn = card.querySelector('.btn');
      if (!sim || !btn) return;
      if (FREE_SIMS[sim]) return;
      if (isPending()) return;
      if (isLocked(ph)) {
        btn.textContent = '🔒 ' + PHASE_NAMES[ph] + ' — ' + PHASE_PRICES[ph];
      } else {
        btn.textContent = 'Launch Terminal →';
      }
    });
    /* Hero CTA: owners see Continue, never "Unlock ₹999" (2026-12-13). */
    var heroCta = document.getElementById('hero-cta-primary');
    if (heroCta) {
      var heroAlt = document.getElementById('hero-cta-alt');
      if (owns('phase1') || owns('phase2')) {
        var lastHero = state && state.progress ? state.progress.lastLesson : null;
        heroCta.href = lastHero && LESSON_TITLES[lastHero] ? '/lessons/' + lastHero + '.html' : '/lessons/lesson-0.html';
        heroCta.textContent = 'Continue learning \u2192';
        if (heroAlt) heroAlt.hidden = true;
      } else if (!isPending()) {
        /* Signed out (incl. just signed out): Start-here is primary
           again, never a leftover Continue (2026-12-13 r4). */
        heroCta.href = '/lessons/lesson-0.html';
        heroCta.textContent = 'New here? Start here \u2014 Lesson 0 (free) \u2192';
        if (heroAlt) heroAlt.hidden = false;
      }
    }
    /* Sim cards: real step progress from server state, not static 0/N. */
    document.querySelectorAll('.simcard').forEach(function (card) {
      var simId = card.getAttribute('data-sim');
      var prog = card.querySelector('.simprog');
      if (!simId || !prog) return;
      var cells = prog.querySelectorAll('i');
      var label = prog.querySelector('span');
      var total = cells.length;
      var sp = state && state.progress && state.progress.sims
        ? state.progress.sims[simId] : null;
      var doneSteps = sp ? Math.min(sp.completed ? total : (sp.step || 0), total) : 0;
      cells.forEach(function (c, i) { c.classList.toggle('on', i < doneSteps); });
      if (label && total) label.textContent = doneSteps + '/' + total;
    });
    /* continue banner */
    var banner = document.getElementById('continue-banner');
    if (banner) {
      var last = state && state.progress ? state.progress.lastLesson : null;
      var lessons = state && state.progress ? state.progress.lessons : {};
      var allLessons = ["lesson-0", "error-decoder"].concat(PHASE1_LESSONS, PHASE2_LESSONS); /* 18 lessons: 2 free + 7 + 9; linux/git are practices, not counted */
      var done = allLessons.filter(function (k) { return lessons[k] && lessons[k].completed; }).length;
      if (currentUser && last && LESSON_TITLES[last]) {
        banner.hidden = false;
        banner.innerHTML = '';
        var b = document.createElement('b');
        var wbName = (currentUser && (currentUser.displayName ||
          (currentUser.email ? currentUser.email.split('@')[0] : ''))) || '';
        b.textContent = wbName ? 'Welcome back, ' + wbName + ' — ' : 'Welcome back — ';
        var a = document.createElement('a');
        a.href = '/lessons/' + last + '.html';
        a.textContent = 'Continue: ' + LESSON_TITLES[last];
        var s = document.createElement('span');
        /* done (lesson completed) and solid (quiz mastery) are
           different states — show both, labelled, so the home
           count never contradicts /lessons/ (2026-12-13 r3). */
        var solid = 0;
        try {
          var qd = JSON.parse(window.localStorage.getItem('quiz:v1') || 'null');
          if (qd && qd.lessons) {
            allLessons.forEach(function (k) {
              var ql = qd.lessons[k];
              if (ql && (ql.solid || ql.mastered)) solid += 1;
            });
          }
        } catch (e) {}
        s.textContent = '  ·  ' + done + ' of ' + allLessons.length +
          ' lessons done · ' + solid + ' of ' + allLessons.length + ' quizzes solid';
        banner.appendChild(b);
        banner.appendChild(a);
        banner.appendChild(s);
      } else if (currentUser) {
        banner.hidden = false;
        banner.innerHTML = '';
        var b2 = document.createElement('b');
        b2.textContent = 'You are signed in. ';
        var a2 = document.createElement('a');
        a2.href = '/lessons/p1-start.html';
        a2.textContent = 'Start Phase 1';
        banner.appendChild(b2);
        banner.appendChild(a2);
      } else {
        banner.hidden = true;
      }
    }
    /* Sticky bar: text AND button follow what the user owns.
       Anonymous (or not yet loaded): the static prices text and
       the Buy Phase 1 button. Owns a phase: the bar shows the
       plan — owned phases get a ✓ and no price, the other phase
       keeps its price — and the button becomes "Continue learning".
       While the sign-in state is unknown, show neither button and
       leave the anonymous prices text alone — never flash "owned"
       to a visitor. Sign-in without a reload re-runs this via
       onAuth -> refreshState -> applyPage, so the swap happens
       there too. */
    var stickyBuy = document.getElementById('sticky-buy');
    var stickyGo = document.getElementById('sticky-continue');
    var stickyAnon = document.getElementById('sticky-anon');
    var stickyOwned = document.getElementById('sticky-owned');
    var stickySub = document.getElementById('sticky-sub');
    var stickyBarEl = document.querySelector('.stickybar');
    if (stickyBuy && stickyGo && stickyAnon && stickyOwned && stickySub) {
      var own1 = owns('phase1');
      var own2 = owns('phase2');
      var ownedAny = own1 || own2;
      if (isPending() || !ownedAny) {
        stickyAnon.hidden = false;
        stickyOwned.hidden = true;
        stickySub.hidden = false;
        if (stickyBarEl) stickyBarEl.setAttribute('aria-label', 'Buy the course');
      } else {
        stickyAnon.hidden = true;
        stickyOwned.hidden = false;
        stickyOwned.textContent = own1 && own2 ? '✓ Phase 1 · ✓ Phase 2'
          : own1 ? '✓ Phase 1 · Phase 2 — ' + PHASE_PRICES.phase2
          : '✓ Phase 2 · Phase 1 — ' + PHASE_PRICES.phase1;
        /* Nothing left to buy only when both phases are owned. */
        stickySub.hidden = own1 && own2;
        if (stickyBarEl) stickyBarEl.setAttribute('aria-label', 'Your plan');
      }
      if (isPending()) {
        stickyBuy.hidden = true;
        stickyGo.hidden = true;
      } else if (ownedAny) {
        stickyBuy.hidden = true;
        var last2 = state && state.progress ? state.progress.lastLesson : null;
        stickyGo.hidden = false;
        /* No last lesson yet: start at the first phase owned, not
           always Phase 1 — a Phase 2-only buyer must not land on
           a Phase 1 lesson they do not own. */
        stickyGo.href = last2 ? '/lessons/' + last2 + '.html'
          : own1 ? '/lessons/p1-start.html' : '/lessons/p2-start.html';
        stickyGo.textContent = 'Continue learning →';
      } else {
        stickyBuy.hidden = false;
        stickyGo.hidden = true;
      }
    }
    /* Sticky price bar: keep it hidden until the reader has scrolled
       past the free section — prices should never appear before they
       have tried anything free. Shown once the end of #free-sims is
       on screen (on a tall screen it is already visible, so the bar
       shows at once). */
    var stickyBar = document.querySelector('.stickybar');
    var freeSection = document.getElementById('free-sims');
    if (stickyBar && freeSection) {
      var showSticky = function () {
        var past = freeSection.getBoundingClientRect().bottom < window.innerHeight;
        stickyBar.classList.toggle('show', past);
      };
      window.addEventListener('scroll', showSticky, { passive: true });
      showSticky();
    }
  }

  function applyLesson() {
    var slug = pageLesson();
    var ph = pagePhase();
    var locked = !FREE_LESSONS[slug] && isLocked(ph);
    var pending = isPending();
    document.body.classList.toggle('locked', locked);
    var lock = document.getElementById('lock-screen');
    if (lock) {
      /* While the sign-in state is unknown AND the phase looks locked,
         show "Checking your sign-in…" — never the locked message or a
         buy button. An owned phase never shows a lock screen, even
         while a state load is still in flight. */
      var loadingEl = lock.querySelector('.lock-loading');
      if (pending && locked) {
        lock.hidden = false;
        lock.classList.add('loading');
        if (loadingEl) loadingEl.hidden = false;
      } else {
        lock.classList.remove('loading');
        if (loadingEl) loadingEl.hidden = true;
        lock.hidden = !locked;
        var signinBtn = lock.querySelector('.lock-signin');
        var buyBtn = lock.querySelector('.pay-btn');
        if (signinBtn) signinBtn.hidden = !!currentUser;
        if (buyBtn) buyBtn.hidden = !currentUser;
      }
    }
    /* progress bar: real completion when signed in, scroll when not */
    var fill = document.getElementById('lesson-progress-fill');
    if (fill && currentUser && stateLoaded) {
      var list = ph === 'phase1' ? PHASE1_LESSONS : (ph === 'phase2' ? PHASE2_LESSONS : [slug]);
      var lessons = state.progress.lessons || {};
      var done = list.filter(function (s) { return lessons[s] && lessons[s].completed; }).length;
      window.__DEVOPS_COMPLETION_BAR__ = true;
      fill.style.width = Math.round((done / list.length) * 100) + '%';
    } else if (fill) {
      window.__DEVOPS_COMPLETION_BAR__ = false;
    }
    /* mark-as-done button */
    var doneBtn = document.getElementById('btn-mark-done');
    if (doneBtn) {
      var prog = state && state.progress && state.progress.lessons ? state.progress.lessons[slug] : null;
      if (!currentUser || locked) {
        doneBtn.hidden = true;
      } else if (prog && prog.completed) {
        doneBtn.hidden = false;
        doneBtn.disabled = true;
        doneBtn.textContent = '✓ Done';
      } else {
        doneBtn.hidden = false;
        doneBtn.disabled = false;
        doneBtn.textContent = 'Mark this lesson as done';
      }
    }
    /* record the visit once, when signed in and unlocked */
    if (currentUser && !locked && slug && !applyLesson._recorded) {
      applyLesson._recorded = true;
      saveProgress({ lesson: slug });
    }
  }

  function applySim() {
    var sim = pageSim();
    var ph = pagePhase();
    var locked = !FREE_SIMS[sim] && isLocked(ph);
    var pending = isPending();
    document.body.classList.toggle('locked', locked);
    /* Belt-and-braces lock: hide the sim content itself with inline
       styles, not only through the body.locked CSS rule. A locked
       page has been seen rendering the step card with an empty white
       space where the terminal should be, so the lock must not
       depend on one stylesheet rule taking effect. Only elements
       this block hid are restored, so sim.js keeps owning the
       free-play banner and the step card in free play. */
    var simBits = [
      document.querySelector('.sim-topbar'),
      document.querySelector('.sim-about'),
      document.getElementById('step-card'),
      document.getElementById('free-banner'),
      document.getElementById('term'),
      document.getElementById('quiz-root')
    ];
    for (var i = 0; i < simBits.length; i++) {
      var bit = simBits[i];
      if (!bit) continue;
      if (locked) {
        if (bit.style.display !== 'none') bit.setAttribute('data-lock-hidden', '1');
        bit.style.display = 'none';
      } else if (bit.getAttribute('data-lock-hidden')) {
        bit.removeAttribute('data-lock-hidden');
        bit.style.display = '';
      }
    }
    var lock = document.getElementById('lock-screen');
    if (lock) {
      /* While the sign-in state is unknown AND the sim looks locked,
         show "Checking your sign-in…" — never the locked message or a
         buy button. An owned phase never shows a lock screen, even
         while a state load is still in flight. */
      var loadingEl = lock.querySelector('.lock-loading');
      if (pending && locked) {
        lock.hidden = false;
        lock.classList.add('loading');
        if (loadingEl) loadingEl.hidden = false;
      } else {
        lock.classList.remove('loading');
        if (loadingEl) loadingEl.hidden = true;
        lock.hidden = !locked;
        var signinBtn = lock.querySelector('.lock-signin');
        var buyBtn = lock.querySelector('.pay-btn');
        if (signinBtn) signinBtn.hidden = !!currentUser;
        if (buyBtn) buyBtn.hidden = !currentUser;
      }
    }
    /* resume note: show where they stopped */
    var note = document.getElementById('sim-resume-note');
    if (note) {
      var sp = state && state.progress && state.progress.sims ? state.progress.sims[sim] : null;
      if (!locked && currentUser && sp && sp.step > 1 && !sp.completed) {
        note.hidden = false;
        note.textContent = 'Last time you reached step ' + sp.step + '. The terminal starts fresh — use Skip to jump back, or run the steps again.';
      } else if (!locked && currentUser && sp && sp.completed) {
        note.hidden = false;
        note.textContent = 'You finished this simulation before. Run it again for practice, or use Skip all for free play.';
      } else {
        note.hidden = true;
      }
    }
  }

  /* ---- payment ---- */
  var rzpPromise = null;
  function loadRazorpay() {
    if (typeof Razorpay !== 'undefined') return Promise.resolve();
    if (!rzpPromise) rzpPromise = new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.onload = ok;
      s.onerror = function () { rzpPromise = null; fail(new Error('razorpay')); };
      document.head.appendChild(s);
    });
    return rzpPromise;
  }
  /* warm the payment script when the buy button is hovered/focused */
  document.addEventListener('pointerover', function (e) { if (e.target.closest && e.target.closest('.pay-btn')) loadRazorpay().catch(function () {}); }, { passive: true });
  document.addEventListener('focusin', function (e) { if (e.target.closest && e.target.closest('.pay-btn')) loadRazorpay().catch(function () {}); });

  function pay(phase) {
    if (!window.DevOpsAuth) { toast('Sign-in did not load. Check your connection and refresh.'); return; }
    if (!currentUser) {
      toast('Sign in first, then buy.');
      window.DevOpsAuth.openModal('signin');
      return;
    }
    if (typeof Razorpay === 'undefined') {
      toast('Opening secure payment…');
      loadRazorpay().then(function () { pay(phase); }, function () {
        toast('Payment window did not load. Check your connection and try again.');
      });
      return;
    }
    var btns = document.querySelectorAll('.pay-btn[data-phase="' + phase + '"]');
    btns.forEach(function (b) { b.disabled = true; });
    toast('Starting payment…');
    api('/api/devops-order', { method: 'POST', body: { phase: phase } }).then(function (data) {
      btns.forEach(function (b) { b.disabled = false; });
      var user = window.DevOpsAuth.user() || {};
      var rzp = new Razorpay({
        key: data.keyId,
        amount: data.amount,
        currency: data.currency,
        name: 'PromptStudio — DevOps Kit',
        description: phase === 'phase1' ? 'Phase 1: The Data Tier' : phase === 'bundle' ? 'Both phases: Phase 1 + Phase 2' : 'Phase 2: The Rest of DevOps',
        order_id: data.orderId,
        prefill: { name: user.displayName || '', email: user.email || '' },
        theme: { color: '#0b5fff' },
        method: { upi: true, card: true, netbanking: true, wallet: true, emi: false },
        config: {
          display: {
            blocks: {
              upi: { name: 'UPI', instruments: [{ method: 'upi' }] },
              card: { name: 'Card', instruments: [{ method: 'card' }] },
              netbanking: { name: 'Netbanking', instruments: [{ method: 'netbanking' }] },
              wallet: { name: 'Wallets', instruments: [{ method: 'wallet' }] }
            },
            sequence: ['block.upi', 'block.card', 'block.netbanking', 'block.wallet'],
            preferences: { show_default_blocks: true }
          }
        },
        modal: {
          ondismiss: function () {
            toast('Payment not done. No money was taken. Try again when ready.');
          }
        },
        handler: function (resp) { verifyPayment(resp, phase); }
      });
      rzp.on('payment.failed', function (resp) {
        var why = (resp && resp.error && resp.error.description) || 'Try again.';
        toast('Payment failed — no money was taken. ' + why);
      });
      rzp.open();
    }).catch(function (err) {
      btns.forEach(function (b) { b.disabled = false; });
      if (err && err.code === 'already_owned') {
        toast(phase === 'bundle' ? 'You already own both phases.' : 'You already own this phase.');
        refreshState();
      } else {
        toast((err && err.message) || 'Could not start payment. Try again.');
      }
    });
  }

  /* Re-fetch ownership until the phase shows as owned (or retries run
     out). Covers the settle delay between "payment done" and the
     entitlement being readable, without ever asking for a reload. */
  function refreshStateWithRetry(phase) {
    var tries = 0;
    function isDone() {
      if (!phase) return true;
      if (phase === 'bundle') return owns('phase1') && owns('phase2');
      return owns(phase);
    }
    function one() {
      tries += 1;
      return refreshState().then(function () {
        if (!isDone() && tries < 4) {
          return new Promise(function (r) { setTimeout(r, 1500); }).then(one);
        }
      }).catch(function (err) {
        if (tries < 3) {
          return new Promise(function (r) { setTimeout(r, 1500); }).then(one);
        }
        throw err;
      });
    }
    return one();
  }

  function verifyPayment(resp, phase) {
    toast('Checking your payment…');
    var attempts = 0;
    function attempt() {
      attempts += 1;
      api('/api/devops-verify', {
        method: 'POST',
        body: {
          razorpay_order_id: resp.razorpay_order_id,
          razorpay_payment_id: resp.razorpay_payment_id,
          razorpay_signature: resp.razorpay_signature
        }
      }).then(function (data) {
        var donePhase = data.phase || phase;
        /* Unlock on the page at once — then confirm it from the
           server. No reload, no sign-in again, for the unlock to show. */
        if (!state) state = { entitlements: {}, progress: { lessons: {}, lastLesson: null, sims: {} } };
        state.entitlements = state.entitlements || {};
        state.entitlements[donePhase] = true;
        stateLoaded = true;
        applyPage();
        return refreshStateWithRetry(donePhase).then(function () {
          toast(donePhase === 'bundle' ? 'Payment done — both phases are yours. Enjoy learning.' : 'Payment done — ' + PHASE_NAMES[donePhase] + ' is yours. Enjoy learning.');
        });
      }).catch(function (err) {
        /* The payment can land a moment before Razorpay reports the
           order as paid. Retry the check instead of giving up. */
        if (err && err.code === 'payment_not_captured' && attempts < 5) {
          toast('Payment done — waiting for it to settle…');
          setTimeout(attempt, 2000);
          return;
        }
        toast('Payment went through but we could not unlock it yet. ' + ((err && err.message) || 'Try refreshing the page.'));
      });
    }
    attempt();
  }

  /* ---- download ---- */
  function downloadKit(phase) {
    if (!window.DevOpsAuth) { toast('Sign-in did not load. Check your connection and refresh.'); return; }
    if (!currentUser) {
      toast('Sign in first, then download.');
      window.DevOpsAuth.openModal('signin');
      return;
    }
    toast('Getting your kit…');
    window.DevOpsAuth.getIdToken().then(function (token) {
      if (!token) throw new Error('Sign in first.');
      var n = phase === 'phase1' ? 1 : 2;
      return fetch('/api/devops-download?phase=' + n, { headers: { Authorization: 'Bearer ' + token } });
    }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          throw new Error(data.message || ('Download failed (' + res.status + ')'));
        });
      }
      return res.blob();
    }).then(function (blob) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = phase === 'phase1' ? 'devops-kit-phase1-v5.zip' : 'devops-kit-phase2-v5.zip';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      toast('Download started.');
    }).catch(function (err) {
      toast((err && err.message) || 'Download failed. Try again.');
    });
  }

  /* ---- wiring ---- */
  function wire() {
    document.addEventListener('click', function (e) {
      var payBtn = e.target.closest ? e.target.closest('.pay-btn') : null;
      if (payBtn && !payBtn.disabled) { pay(payBtn.getAttribute('data-phase')); return; }
      var dlBtn = e.target.closest ? e.target.closest('.owned-download') : null;
      if (dlBtn) { downloadKit(dlBtn.getAttribute('data-phase')); return; }
      var signinBtn = e.target.closest ? e.target.closest('.lock-signin') : null;
      if (signinBtn && window.DevOpsAuth) { window.DevOpsAuth.openModal('signin'); return; }
    });
    var doneBtn = document.getElementById('btn-mark-done');
    if (doneBtn) {
      doneBtn.addEventListener('click', function () {
        var slug = pageLesson();
        if (!slug) return;
        doneBtn.disabled = true;
        saveProgress({ lesson: slug, completed: true }).then(function () {
          doneBtn.textContent = '✓ Done';
          applyLesson();
        });
      });
    }
    /* sim step recording: watch the step count the engine updates */
    var stepCount = document.getElementById('step-count');
    if (stepCount && page() === 'sim') {
      var sim = pageSim();
      var lastStep = 0;
      var totalSteps = 0;
      var saveStep = function () {
        var t = stepCount.textContent || '';
        var m = /Step (\d+) of (\d+)/.exec(t);
        if (m) {
          var n = parseInt(m[1], 10);
          totalSteps = parseInt(m[2], 10);
          if (n > lastStep) { lastStep = n; saveProgress({ sim: sim, step: n }); }
        } else if (t.indexOf('Guided steps done') === 0) {
          if (totalSteps > 0 && lastStep < totalSteps) {
            lastStep = totalSteps;
            saveProgress({ sim: sim, step: totalSteps, completed: true });
          }
        }
      };
      if ('MutationObserver' in window) {
        var obs = new MutationObserver(saveStep);
        obs.observe(stepCount, { childList: true, characterData: true, subtree: true });
      }
      saveStep();
    }
  }

  function boot() {
    wire();
    applyPage();
    if (window.DevOpsAuth) {
      /* If sign-in state never resolves (scripts blocked, storage
         off), do not leave the page in "checking" forever: after
         20 seconds, fall back to the signed-out view. */
      setTimeout(function () {
        if (authPending) { authPending = false; applyPage(); }
      }, 20000);
      window.DevOpsAuth.onAuth(function (user) {
        currentUser = user || null;
        authPending = false;
        applyLesson._recorded = false;
        refreshState().catch(function () {});
      });
    } else {
      /* sign-in scripts failed: keep the page locked-safe, pay asks to retry */
      authPending = false;
      applyPage();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.DevOpsApp = {
    refreshState: refreshState,
    pay: pay,
    downloadKit: downloadKit,
    state: function () { return state; }
  };
})();
