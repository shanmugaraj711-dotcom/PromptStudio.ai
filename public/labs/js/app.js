/* The app: routing, progress, lab runner, incidents, playground, references. */
(function () {
  "use strict";
  var DA = window.DA, UI = DA.ui, h = UI.h, esc = UI.esc;
  var $app = document.getElementById("app");
  /* A host site can embed the app and rename it: window.DA_SITE = { brand, titleHome, titleSuffix, defaultTheme }. */
  var SITE = window.DA_SITE || {};
  var BRAND = SITE.brand || "DevOps Academy";
  var TITLE_HOME = SITE.titleHome || "DevOps Academy — learn DevOps by doing, in your browser";
  var TITLE_SUFFIX = SITE.titleSuffix || "DevOps Academy";
  var TICK_MS = 700;

  /* ------------------------------------------------------------ progress */
  var prog = DA.store.get("progress", { tasks: {}, done: {}, quiz: {}, xp: 0, days: [], incidents: {}, assisted: {} });
  ["tasks", "done", "quiz", "incidents", "assisted"].forEach(function (k) { prog[k] = prog[k] || {}; });
  prog.days = prog.days || [];
  function save() { DA.store.set("progress", prog); }
  function today() { var d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
  function touchDay() { var t = today(); if (prog.days.indexOf(t) < 0) { prog.days.push(t); if (prog.days.length > 400) prog.days.shift(); save(); } }
  function streak() {
    var n = 0, d = new Date();
    if (prog.days.indexOf(today()) < 0) d.setDate(d.getDate() - 1);
    while (true) { var k = d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); if (prog.days.indexOf(k) < 0) break; n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function addXp(n, why) { prog.xp += n; save(); toast("+" + n + " XP · " + why, "xp"); updateNav(); }
  function level() { var xp = prog.xp, lv = 1, need = 100; while (xp >= need) { xp -= need; lv++; need = Math.round(need * 1.25); } return { lv: lv, into: xp, need: need }; }
  /* Credit for one lab: 1 when finished, otherwise the share of its
     tasks already ticked in the same progress store that awards XP.
     Counting only whole finished labs left Career at 0% after a learner
     had earned task XP inside a lab they had not finished yet. */
  function lessonCredit(l) {
    if (prog.done[l.id]) return 1;
    var total = (l.tasks || []).length;
    if (!total) return 0;
    var seen = {}, n = 0;
    (prog.tasks[l.id] || []).forEach(function (i) { if (i >= 0 && i < total && !seen[i]) { seen[i] = true; n++; } });
    return n / total;
  }
  function trackProgress(t) {
    var d = t.lessons.filter(function (l) { return prog.done[l.id]; }).length;
    var credit = t.lessons.reduce(function (a, l) { return a + lessonCredit(l); }, 0);
    /* One decimal, so real early progress reads 0.7% instead of rounding to 0%. */
    return { done: d, total: t.lessons.length, credit: credit, pct: t.lessons.length ? Math.round(credit / t.lessons.length * 1000) / 10 : 0 };
  }
  function totalDone() { return Object.keys(prog.done).filter(function (k) { return DA.lessons[k]; }).length; }
  function totalLessons() { return Object.keys(DA.lessons).length; }

  /* ------------------------------------------------------------ chrome */
  var theme = DA.store.get("theme", SITE.defaultTheme || (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"));
  document.documentElement.setAttribute("data-theme", theme);
  var nav = h(SITE.brand ? "nav" : "header", { "class": "nav", "aria-label": BRAND });
  var main = h("main", { id: "main", "class": "main", tabindex: "-1" });
  var toasts = h("div", { "class": "toasts", "aria-live": "polite" });
  $app.textContent = "";
  if (!SITE.brand) $app.appendChild(h("a", { "class": "skip", href: "#", onclick: function (e) { e.preventDefault(); var m = document.getElementById("main"); if (m) { m.setAttribute("tabindex", "-1"); m.focus(); } } }, "Skip to content"));
  $app.appendChild(nav);
  $app.appendChild(main);
  $app.appendChild(toasts);
  function updateNav() {
    var lv = level(), r = location.hash || "#/";
    /* Active tab from the exact first route segment (sub-pages map to
       their tab: lab/track -> Learn, incident -> Incidents,
       interview -> Career). The old prefix test could not tell e.g.
       #/career apart from a longer look-alike segment. */
    var seg = r.replace(/^#\/?/, "").split("/")[0] || "";
    var active = seg === "" || seg === "track" || seg === "lab" ? "#/"
      : seg === "incidents" || seg === "incident" ? "#/incidents"
      : seg === "playground" ? "#/playground"
      : seg === "cheats" ? "#/cheats"
      : seg === "career" || seg === "interview" ? "#/career" : "";
    var link = function (href, label) { var on = href === active; return h("a", { href: href, "class": on ? "on" : "", "aria-current": on ? "page" : null }, label); };
    nav.textContent = "";
    nav.classList.remove("links-end");
    nav.appendChild(h("a", { href: "#/", "class": "brand", "aria-label": BRAND + " home" }, [h("span", { "class": "logo", "aria-hidden": "true", text: "⎈" }), h("span", { text: BRAND })]));
    var linksEl = h("nav", { "class": "links", "aria-label": "Main" }, [link("#/", "Learn"), link("#/incidents", "Incidents"), link("#/playground", "Playground"), link("#/cheats", "Cheat sheets"), link("#/career", "Career")]);
    nav.appendChild(linksEl);
    nav.appendChild(h("div", { "class": "me" }, [
      h("span", { "class": "pill", title: "Day streak" }, "🔥 " + streak()),
      h("span", { "class": "pill", title: lv.into + " / " + lv.need + " XP to next level" }, [h("b", { text: "Lv " + lv.lv }), " · " + prog.xp + " XP"]),
      h("button", { "class": "ghost icon", title: "Switch light/dark theme", "aria-label": "Switch theme", onclick: function () { theme = theme === "dark" ? "light" : "dark"; document.documentElement.setAttribute("data-theme", theme); DA.store.set("theme", theme); } }, theme === "dark" ? "☀" : "☾")
    ]));
    /* On a phone the active label (e.g. Career, last in the bar) can sit
       off-screen, leaving a different tab looking highlighted. Scroll
       just the links bar so the active label is fully visible, and mark
       when the bar is at its end so CSS can drop the scroll cue. */
    var syncCue = function () {
      if (!linksEl.clientWidth) return;
      nav.classList.toggle("links-end", linksEl.scrollLeft + linksEl.clientWidth >= linksEl.scrollWidth - 2);
    };
    linksEl.addEventListener("scroll", syncCue, { passive: true });
    var reveal = function () {
      if (!linksEl.clientWidth) return;
      var on = linksEl.querySelector("a.on");
      if (on) {
        var left = on.offsetLeft - linksEl.offsetLeft, right = left + on.offsetWidth;
        if (left < linksEl.scrollLeft) linksEl.scrollLeft = left;
        else if (right > linksEl.scrollLeft + linksEl.clientWidth) linksEl.scrollLeft = right - linksEl.clientWidth;
      }
      syncCue();
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(reveal); else reveal();
  }
  function toast(msg, cls) {
    var t = h("div", { "class": "toast " + (cls || ""), text: msg });
    toasts.appendChild(t);
    setTimeout(function () { t.classList.add("out"); }, 2600);
    setTimeout(function () { t.remove(); }, 3100);
  }
  DA.toast = toast;

  /* ------------------------------------------------------------ router */
  var cleanup = null;
  function route() {
    if (cleanup) { cleanup(); cleanup = null; }
    var hash = location.hash.replace(/^#\/?/, ""), parts = hash.split("/");
    updateNav();
    main.textContent = "";
    window.scrollTo(0, 0);
    var page = parts[0] || "";
    if (page === "") home();
    else if (page === "track" && DA.tracks[parts[1]]) trackPage(DA.tracks[parts[1]]);
    else if (page === "lab" && DA.lessons[parts[1]]) cleanup = labPage(DA.lessons[parts[1]], null);
    else if (page === "incidents") incidentsPage();
    else if (page === "incident" && DA.incidents[parts[1]]) cleanup = labPage(null, DA.incidents[parts[1]]);
    else if (page === "playground") cleanup = playground(parts[1]);
    else if (page === "cheats") cheatsPage(decodeURIComponent(parts[1] || ""));
    else if (page === "career") careerPage();
    else if (page === "interview") interviewPage(decodeURIComponent(parts[1] || ""));
    else main.appendChild(h("section", { "class": "wrap" }, [h("h1", { text: "Page not found" }), h("p", {}, [h("a", { href: "#/" }, "Back to all tracks")])]));
    main.focus({ preventScroll: true });
    var h1 = document.querySelector("h1");
    document.title = !page ? TITLE_HOME : (h1 ? (h1.innerText || h1.textContent).replace(/\s+/g, " ").trim() + " · " : "") + TITLE_SUFFIX;
  }
  window.addEventListener("hashchange", route);

  /* ------------------------------------------------------------ home */
  function ring(pct, size, label) {
    var r = (size - 6) / 2, c = 2 * Math.PI * r;
    return '<svg class="ring" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + " " + size + '" aria-label="' + pct + '% complete" role="img"><circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" class="ring-bg"/><circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" class="ring-fg" stroke-dasharray="' + c + '" stroke-dashoffset="' + (c * (1 - pct / 100)) + '"/><text x="50%" y="54%" text-anchor="middle">' + (label || pct + "%") + "</text></svg>";
  }
  function nextLesson() {
    var last = DA.store.get("last", null);
    if (last && DA.lessons[last] && !prog.done[last]) return DA.lessons[last];
    for (var i = 0; i < DA.tracks.length; i++) for (var j = 0; j < DA.tracks[i].lessons.length; j++) if (!prog.done[DA.tracks[i].lessons[j].id]) return DA.tracks[i].lessons[j];
    return null;
  }
  function home() {
    var nx = nextLesson(), first = !totalDone();
    var hero = h("section", { "class": "hero" }, [
      h("div", { "class": "hero-text" }, [
        h("p", { "class": "eyebrow", text: SITE.eyebrow || "Free · runs 100% in your browser · nothing to install" }),
        h("h1", { html: "Learn DevOps by <em>doing it</em>,<br>not by watching it." }),
        h("p", { "class": "lead", text: "Real commands in a real-feeling terminal. Every command you type changes a live picture of the system — files, Git history, containers, Kubernetes pods, cloud servers, pipelines. Break things safely, fix them, and learn why." }),
        h("div", { "class": "hero-cta" }, [
          nx ? h("a", { "class": "btn primary big", href: "#/lab/" + nx.id }, first ? "Start your first lab →" : "Continue: " + nx.title + " →") : h("a", { "class": "btn primary big", href: "#/incidents" }, "All labs done — try the incidents →"),
          h("a", { "class": "btn big", href: "#/incidents" }, "🚨 Fix a production incident")
        ]),
        h("div", { "class": "stats" }, [
          stat(totalLessons(), "hands-on labs"), stat(DA.incidents.length, "incident drills"), stat(DA.tracks.length, "skill tracks"), stat(Object.keys(DA.commands).length, "commands simulated")
        ])
      ]),
      h("div", { "class": "hero-demo", "aria-hidden": "true", html: demoHtml() })
    ]);
    main.appendChild(hero);
    if (totalDone()) {
      main.appendChild(h("section", { "class": "wrap me-strip" }, [
        h("div", { html: ring(Math.round(totalDone() / totalLessons() * 100), 64) }),
        h("div", {}, [h("b", { text: totalDone() + " of " + totalLessons() + " labs complete" }), h("div", { "class": "dim", text: "Level " + level().lv + " · " + prog.xp + " XP · " + streak() + "-day streak" })])
      ]));
    }
    var road = h("section", { "class": "wrap" }, [h("h2", { text: "Your roadmap" }), h("p", { "class": "dim", text: "Tracks build on each other, top to bottom — but jump in anywhere. Each lab is 5–15 minutes." }), h("p", { "class": "dim small", text: "Labs XP stays on this device. Your lesson and quiz progress is saved to your account when you are signed in." })]);
    var grid = h("div", { "class": "tracks" });
    DA.tracks.forEach(function (t, i) {
      var tp = trackProgress(t);
      grid.appendChild(h("a", { "class": "track-card", href: "#/track/" + t.id, style: "--accent:" + t.color }, [
        h("div", { "class": "tc-top" }, [h("span", { "class": "tc-icon", "aria-hidden": "true", text: t.icon }), h("div", { html: ring(tp.pct, 46) })]),
        h("div", { "class": "tc-step", text: "Step " + (i + 1) + " · " + t.level }),
        h("h3", { text: t.title }),
        h("p", { text: t.blurb }),
        h("div", { "class": "tc-foot", text: t.lessons.length + " labs · " + t.lessons.reduce(function (a, l) { return a + (l.minutes || 10); }, 0) + " min" })
      ]));
    });
    road.appendChild(grid);
    main.appendChild(road);
    main.appendChild(h("section", { "class": "wrap how" }, [
      h("h2", { text: "How a lab works" }),
      h("div", { "class": "how-grid" }, [
        how("1", "Read a short idea", "Two minutes of plain-English explanation, with the words you need."),
        how("2", "Type real commands", "The terminal behaves like the real tool — same commands, same errors."),
        how("3", "Watch it happen", "A live diagram shows what your command did to the system."),
        how("4", "Tasks tick themselves", "No “mark complete” button. You finish by actually doing it. Stuck? Hints, then the full solution.")
      ])
    ]));
  }
  function stat(n, l) { return h("div", { "class": "stat" }, [h("b", { text: String(n) }), h("span", { text: l })]); }
  function how(n, t, d) { return h("div", { "class": "how-card" }, [h("span", { "class": "how-n", text: n }), h("h3", { text: t }), h("p", { text: d })]); }
  function demoHtml() {
    return '<div class="demo-term"><div class="term-bar"><span class="dots"><i></i><i></i><i></i></span></div><div class="demo-lines">' +
      '<div><span class="c-ok">student@devbox</span>:<span class="c-info">~</span>$ kubectl scale deploy/web --replicas=4</div>' +
      '<div>deployment.apps/web scaled</div>' +
      '<div><span class="c-ok">student@devbox</span>:<span class="c-info">~</span>$ kubectl get pods</div>' +
      '<div class="c-dim">NAME                 READY  STATUS</div><div>web-7d4b9c-x2k8f   1/1    <span class="c-ok">Running</span></div><div>web-7d4b9c-p9q2w   1/1    <span class="c-ok">Running</span></div><div>web-7d4b9c-m4n7z   0/1    <span class="c-warn">ContainerCreating</span></div>' +
      '<div><span class="c-ok">student@devbox</span>:<span class="c-info">~</span>$ <span class="caret"></span></div></div></div>' +
      '<div class="demo-cluster"><div class="k-node"><div class="k-node-h">🖥 worker</div><div class="k-pods"><div class="pod run"><span>web</span><small>Running</small></div><div class="pod start pulse"><span>web</span><small>Starting</small></div></div></div><div class="k-node"><div class="k-node-h">🖥 worker2</div><div class="k-pods"><div class="pod run"><span>web</span><small>Running</small></div><div class="pod run"><span>web</span><small>Running</small></div></div></div></div>';
  }

  /* ------------------------------------------------------------ track */
  function trackPage(t) {
    var tp = trackProgress(t), idx = DA.tracks.indexOf(t);
    var sec = h("section", { "class": "wrap" }, [
      h("a", { "class": "back", href: "#/" }, "← All tracks"),
      h("div", { "class": "track-head", style: "--accent:" + t.color }, [
        h("span", { "class": "tc-icon big", "aria-hidden": "true", text: t.icon }),
        h("div", {}, [h("h1", { text: t.title }), h("p", { "class": "lead", text: t.blurb }), t.why ? h("p", { "class": "dim", text: t.why }) : null]),
        h("div", { html: ring(tp.pct, 80, tp.done + "/" + tp.total) })
      ])
    ]);
    var list = h("ol", { "class": "lesson-list" });
    var firstOpen = t.lessons.filter(function (l) { return !prog.done[l.id]; })[0];
    t.lessons.forEach(function (l, i) {
      var done = prog.done[l.id];
      list.appendChild(h("li", {}, [h("a", { "class": "lesson-row" + (done ? " done" : "") + (l === firstOpen ? " next" : ""), href: "#/lab/" + l.id }, [
        h("span", { "class": "lr-n", "aria-hidden": "true", text: done ? "✓" : String(i + 1) }),
        h("span", { "class": "lr-body" }, [h("b", { text: l.title }), h("span", { "class": "dim", text: l.summary || "" })]),
        h("span", { "class": "lr-meta" }, [h("span", { "class": "badge", text: l.level || "beginner" }), h("span", { "class": "dim", text: (l.minutes || 10) + " min" })]),
        h("span", { "class": "sr", text: done ? "(completed)" : "" })
      ])]));
    });
    sec.appendChild(list);
    var nextT = DA.tracks[idx + 1];
    if (nextT) sec.appendChild(h("p", { "class": "next-track" }, ["Next track: ", h("a", { href: "#/track/" + nextT.id }, nextT.icon + " " + nextT.title + " →")]));
    var cheats = [];
    t.lessons.forEach(function (l) { (l.cheats || []).forEach(function (c) { cheats.push(c); }); });
    if (cheats.length) sec.appendChild(h("p", {}, [h("a", { href: "#/cheats/" + t.id }, "📋 " + t.title + " cheat sheet")]));
    main.appendChild(sec);
  }

  /* ------------------------------------------------------------ lab runner */
  function newWorld(spec) {
    var w = new DA.World({ host: spec.host });
    if (spec.setup) spec.setup(w);
    w.log = [];
    w.history = [];
    w.ticks = Math.max(w.ticks, 0);
    return w;
  }
  function labPage(lesson, incident) {
    var spec = lesson || incident, isInc = !!incident;
    if (lesson) DA.store.set("last", lesson.id);
    touchDay();
    var track = lesson ? DA.tracks[lesson.track] : null;
    var tasks = spec.tasks || [];
    var key = (isInc ? "inc:" : "") + spec.id;
    var doneSet = {};
    (prog.tasks[key] || []).forEach(function (i) { doneSet[i] = true; });
    if (isInc) doneSet = {};
    var w, term, panel, ticker, started = Date.now(), hintsUsed = 0, solved = false, offWorld;
    var el = h("div", { "class": "lab" + (isInc ? " incident" : "") });
    main.appendChild(el);

    // --- left column: lesson
    var left = h("div", { "class": "lab-left", id: "lab-learn" });
    var crumbs = lesson ? h("div", { "class": "crumbs" }, [h("a", { href: "#/" }, "Tracks"), " / ", h("a", { href: "#/track/" + track.id }, track.icon + " " + track.title), " / " + (lesson.index + 1) + " of " + track.lessons.length]) : h("div", { "class": "crumbs" }, [h("a", { href: "#/incidents" }, "← Incidents")]);
    left.appendChild(crumbs);
    if (isInc) {
      var pager = h("div", { "class": "pager", role: "alert" }, [h("div", { "class": "pager-top" }, [h("span", { "class": "sev", text: incident.severity || "SEV-2" }), h("b", { text: "🚨 " + incident.page }), h("span", { "class": "timer", id: "inc-timer", text: "00:00" })]), h("div", { "class": "small", text: "Paged at " + new Date().toLocaleTimeString() + " · on-call: you" })]);
      left.appendChild(pager);
    }
    left.appendChild(h("h1", { text: spec.title }));
    left.appendChild(h("div", { "class": "meta" }, [h("span", { "class": "badge", text: spec.level || (isInc ? "incident" : "beginner") }), h("span", { "class": "dim", text: "⏱ " + (spec.minutes || 10) + " min" })]));
    left.appendChild(h("div", { "class": "prose", html: spec.intro || spec.story || "" }));
    if (spec.concepts && spec.concepts.length) {
      left.appendChild(h("details", { "class": "concepts", open: !prog.done[spec.id] }, [h("summary", {}, "📖 Words to know (" + spec.concepts.length + ")"), h("dl", {}, spec.concepts.reduce(function (a, c) { a.push(h("dt", { text: c[0] })); a.push(h("dd", { html: c[1] })); return a; }, []))]));
    }
    var taskBox = h("ol", { "class": "tasks", "aria-label": "Tasks" });
    left.appendChild(h("h2", { "class": "tasks-h" }, [isInc ? "Objectives" : "Your tasks", h("span", { "class": "task-count", id: "task-count" })]));
    left.appendChild(taskBox);
    var quizBox = h("div", { "class": "quiz" });
    var finishBox = h("div", { "class": "finish" });
    left.appendChild(finishBox);
    left.appendChild(quizBox);

    // --- right column: visual + terminal
    var right = h("div", { "class": "lab-right" });
    var visual = h("div", { "class": "lab-visual", id: "lab-visual" });
    var termWrap = h("div", { "class": "lab-term", id: "lab-term" });
    var splitter = h("div", { "class": "splitter", role: "separator", "aria-orientation": "horizontal", "aria-label": "Resize the picture and the terminal", "aria-valuemin": "15", "aria-valuemax": "80", "aria-valuenow": "50", title: "Drag to resize", tabindex: "0" });
    right.appendChild(visual);
    right.appendChild(splitter);
    right.appendChild(termWrap);
    el.appendChild(left);
    el.appendChild(right);

    // mobile tabs
    var mtabs = h("div", { "class": "mtabs", role: "tablist" });
    [["learn", "📖 Learn"], ["term", "⌨ Terminal"], ["visual", "👁 Visual"]].forEach(function (t, i) {
      mtabs.appendChild(h("button", { "class": i === 0 ? "on" : "", "data-v": t[0], onclick: function () { el.setAttribute("data-m", t[0]); Array.prototype.forEach.call(mtabs.children, function (b) { b.classList.toggle("on", b.getAttribute("data-v") === t[0]); }); if (t[0] === "term") term.focus(); } }, t[1]));
    });
    el.setAttribute("data-m", "learn");
    el.appendChild(mtabs);

    // splitter drag
    (function () {
      var drag = false;
      splitter.addEventListener("pointerdown", function (e) { drag = true; splitter.setPointerCapture(e.pointerId); });
      splitter.addEventListener("pointermove", function (e) { if (!drag) return; var r = right.getBoundingClientRect(), pct = Math.max(15, Math.min(80, (e.clientY - r.top) / r.height * 100)); right.style.setProperty("--vis", pct + "%"); splitter.setAttribute("aria-valuenow", String(Math.round(pct))); });
      splitter.addEventListener("pointerup", function () { drag = false; });
      splitter.addEventListener("keydown", function (e) {
        var cur = parseFloat(getComputedStyle(right).getPropertyValue("--vis")) || 45, next = cur;
        if (e.key === "ArrowUp") next = Math.max(15, cur - 5);
        else if (e.key === "ArrowDown") next = Math.min(80, cur + 5);
        else return;
        e.preventDefault();
        right.style.setProperty("--vis", next + "%");
        splitter.setAttribute("aria-valuenow", String(Math.round(next)));
      });
    })();

    function boot(keepDone) {
      if (offWorld) offWorld();
      if (panel) panel.destroy();
      w = newWorld(spec);
      if (!keepDone) doneSet = {};
      solved = false;
      var panels = spec.panels || ["fs"];
      panel = new UI.PanelHost(w, panels, panels[0]);
      visual.textContent = "";
      visual.appendChild(panel.el);
      termWrap.textContent = "";
      term = new UI.Terminal(w, {
        welcome: [[["Practice machine ready. ", "dim"], ["Nothing here is real — you can't break anything.", "dim"]], [["Type ", "dim"], ["help", "info"], [" for commands, ", "dim"], ["Tab", "info"], [" to complete, ", "dim"], ["↑", "info"], [" for history.", "dim"]], [["", ""]]],
        onReset: function () { if (confirm(isInc ? "Restart this incident from the beginning?" : "Reset this lab? The machine starts fresh and the task list starts over.")) { boot(false); if (!isInc) { prog.tasks[key] = []; save(); } renderTasks(); term.focus(); } },
        onEdit: function (spec2) { UI.openEditor(w, spec2, function () { checkTasks(); term.focus(); }); },
        onRun: function () { checkTasks(); }
      });
      termWrap.appendChild(term.el);
      offWorld = w.on(function (ev) { if (ev.type === "tick") checkTasksSoon(); });
      renderTasks();
      checkTasks();
    }
    var checkTimer = null;
    function checkTasksSoon() { if (checkTimer) return; checkTimer = setTimeout(function () { checkTimer = null; checkTasks(); }, 120); }
    function checkTasks() {
      var changed = false;
      tasks.forEach(function (t, i) {
        if (doneSet[i]) return;
        var ok = false;
        try { ok = !!t.check(w); } catch (e) { ok = false; }
        if (ok) {
          doneSet[i] = true; changed = true;
          if (!isInc) { prog.tasks[key] = Object.keys(doneSet).map(Number); addXp(10, "task done"); }
        }
      });
      if (changed) { renderTasks(true); maybeFinish(); }
    }
    function current() { for (var i = 0; i < tasks.length; i++) if (!doneSet[i]) return i; return -1; }
    function renderTasks(flash) {
      var cur = current();
      taskBox.textContent = "";
      tasks.forEach(function (t, i) {
        var done = !!doneSet[i];
        var li = h("li", { "class": "task" + (done ? " done" : "") + (i === cur ? " cur" : "") + (flash && done && !li0[i] ? " pop" : "") });
        li.appendChild(h("div", { "class": "task-goal" }, [h("span", { "class": "tick", "aria-hidden": "true", text: done ? "✓" : String(i + 1) }), h("span", { html: t.goal }), h("span", { "class": "sr", text: done ? " (done)" : "" })]));
        if (t.why && (done || i === cur)) li.appendChild(h("div", { "class": "task-why", html: t.why }));
        if (!done && i === cur) {
          var help = h("div", { "class": "task-help" });
          if (t.hint) help.appendChild(h("details", { ontoggle: function (e) { if (e.target.open) hintsUsed++; } }, [h("summary", {}, "💡 Hint"), h("div", { html: t.hint })]));
          if (t.solution) {
            var sol = h("div", { "class": "sol" });
            [].concat(t.solution).forEach(function (s) {
              if (typeof s === "string") sol.appendChild(h("button", { "class": "chip", title: "Put this command in the terminal", onclick: function () { term.type(s); if (window.innerWidth < 900) el.querySelector('.mtabs [data-v="term"]').click(); } }, [h("code", { text: s }), h("span", { "class": "chip-go", text: "↵ type it" })]));
              else if (s.file) sol.appendChild(h("div", { "class": "sol-file" }, [h("div", { "class": "sol-file-h" }, [h("code", { text: s.file }), h("button", { "class": "sm", onclick: function () { var p = w.fs.norm(s.file, w.cwd); var dir = p.split("/").slice(0, -1).join("/"); if (!w.fs.exists(dir)) w.fs.mkdirp(dir, w.user); w.fs.write(p, s.content, { owner: w.user }); w.changed("fs"); term.print([[["(wrote " + s.file + " for you)", "dim"]]]); checkTasks(); } }, "Write this file for me")]), h("pre", { text: s.content })]));
              else if (s.note) sol.appendChild(h("p", { "class": "small", html: s.note }));
            });
            help.appendChild(h("details", { ontoggle: function (e) { if (e.target.open) { hintsUsed += 2; if (!isInc) { prog.assisted[spec.id] = true; save(); } } } }, [h("summary", {}, "🔑 Show solution"), sol]));
          }
          li.appendChild(help);
        }
        taskBox.appendChild(li);
      });
      li0 = Object.assign({}, doneSet);
      var n = Object.keys(doneSet).length;
      var tc = document.getElementById("task-count");
      if (tc) tc.textContent = n + " / " + tasks.length;
    }
    var li0 = Object.assign({}, doneSet);
    function maybeFinish() {
      if (current() !== -1 || solved) return;
      solved = true;
      if (isInc) return finishIncident();
      var first = !prog.done[spec.id];
      prog.done[spec.id] = true;
      save();
      if (first) { addXp(20, "lab complete"); confetti(); }
      renderFinish();
      updateNav();
    }
    function renderFinish() {
      finishBox.textContent = "";
      if (!prog.done[spec.id] || isInc) return;
      var t = DA.tracks[lesson.track], nx = t.lessons[lesson.index + 1] || (DA.tracks[DA.tracks.indexOf(t) + 1] || { lessons: [] }).lessons[0];
      finishBox.appendChild(h("div", { "class": "done-card" }, [
        h("div", { "class": "done-h", text: "🎉 Lab complete!" }),
        spec.recap ? h("div", { "class": "prose small", html: spec.recap }) : null,
        h("div", { "class": "done-actions" }, [nx ? h("a", { "class": "btn primary", href: "#/lab/" + nx.id }, "Next: " + nx.title + " →") : h("a", { "class": "btn primary", href: "#/incidents" }, "Try an incident drill →"), h("a", { "class": "btn", href: "#/track/" + t.id }, "Back to " + t.title)])
      ]));
      renderQuiz();
    }
    function renderQuiz() {
      quizBox.textContent = "";
      if (!spec.quiz || !spec.quiz.length || isInc) return;
      quizBox.appendChild(h("h2", { text: "Quick check" }));
      spec.quiz.forEach(function (q, qi) {
        var qk = spec.id + ":" + qi, answered = prog.quiz[qk];
        var box = h("fieldset", { "class": "q" }, [h("legend", { html: q.q })]);
        var fb = h("div", { "class": "q-fb", "aria-live": "polite" });
        q.options.forEach(function (o, oi) {
          var b = h("button", { "class": "q-opt" + (answered != null ? (oi === q.answer ? " right" : oi === answered ? " wrong" : "") : ""), disabled: answered != null, onclick: function () {
            prog.quiz[qk] = oi; save();
            if (oi === q.answer) addXp(5, "correct answer");
            renderQuiz();
          } }, [h("span", { "class": "q-l", text: "ABCD"[oi] }), h("span", { html: o })]);
          box.appendChild(b);
        });
        if (answered != null) fb.innerHTML = (answered === q.answer ? '<b class="good">Correct.</b> ' : '<b class="bad">Not quite.</b> ') + (q.why || "");
        box.appendChild(fb);
        quizBox.appendChild(box);
      });
    }
    function finishIncident() {
      var secs = Math.round((Date.now() - started) / 1000);
      var best = prog.incidents[spec.id];
      var first = !best;
      prog.incidents[spec.id] = { best: best ? Math.min(best.best, secs) : secs, hints: hintsUsed };
      save();
      if (first) addXp(50, "incident resolved");
      confetti();
      var pm = spec.postmortem || {};
      var back = h("div", { "class": "modal-back", role: "dialog", "aria-modal": "true", "aria-label": "Incident resolved" }, [h("div", { "class": "modal pm" }, [
        h("h2", { text: "✅ Resolved in " + fmtTime(secs) }),
        h("p", { "class": "dim", text: (hintsUsed ? hintsUsed + " hint" + (hintsUsed > 1 ? "s" : "") + " used" : "No hints used — excellent!") + (best ? " · your best: " + fmtTime(Math.min(best.best, secs)) : "") }),
        h("h3", { text: "Postmortem" }),
        h("dl", { "class": "pm-dl" }, [h("dt", { text: "What happened" }), h("dd", { html: pm.what || "" }), h("dt", { text: "Root cause" }), h("dd", { html: pm.cause || "" }), h("dt", { text: "The fix" }), h("dd", { html: pm.fix || "" }), h("dt", { text: "How to stop it happening again" }), h("dd", { html: pm.prevent || "" })]),
        h("div", { "class": "done-actions" }, [h("a", { "class": "btn primary", href: "#/incidents", onclick: function () { back.remove(); } }, "More incidents"), h("button", { onclick: function () { back.remove(); } }, "Stay and explore")])
      ])]);
      $app.appendChild(back);
      clearInterval(timerI);
    }
    var timerI = isInc ? setInterval(function () { var t = document.getElementById("inc-timer"); if (t && !solved) t.textContent = fmtTime(Math.round((Date.now() - started) / 1000)); }, 1000) : null;

    boot(true);
    if (prog.done[spec.id] && !isInc) renderFinish();
    if (!isInc && Object.keys(doneSet).length === tasks.length && tasks.length) solved = true;
    ticker = setInterval(function () { if (!document.hidden && w) w.tick(); }, TICK_MS);
    var onKey = function (e) { if (e.key === "/" && document.activeElement === document.body) { e.preventDefault(); term.focus(); } };
    document.addEventListener("keydown", onKey);
    if (window.innerWidth >= 900) setTimeout(function () { term.focus(); }, 50);
    firstVisitTip();
    return function () { clearInterval(ticker); if (timerI) clearInterval(timerI); if (panel) panel.destroy(); if (offWorld) offWorld(); document.removeEventListener("keydown", onKey); document.querySelectorAll(".modal-back").forEach(function (m) { m.remove(); }); };
  }
  function fmtTime(s) { return (s >= 3600 ? Math.floor(s / 3600) + ":" : "") + ("0" + Math.floor(s % 3600 / 60)).slice(-2) + ":" + ("0" + s % 60).slice(-2); }
  function firstVisitTip() {
    if (DA.store.get("seenTip", false)) return;
    DA.store.set("seenTip", true);
    var back = h("div", { "class": "modal-back", role: "dialog", "aria-modal": "true", "aria-label": "How labs work" }, [h("div", { "class": "modal" }, [
      h("h2", { text: "Welcome to your first lab 👋" }),
      h("ol", { "class": "tips" }, [
        h("li", { html: "<b>Read</b> the short lesson on the left (or the <b>Learn</b> tab on a phone)." }),
        h("li", { html: "<b>Type commands</b> in the black terminal and press <kbd>Enter</kbd>. <kbd>Tab</kbd> completes names, <kbd>↑</kbd> repeats the last command." }),
        h("li", { html: "<b>Watch</b> the picture above the terminal change as you work." }),
        h("li", { html: "Tasks <b>tick themselves</b> when you've really done them. Stuck? Open 💡 Hint, then 🔑 Show solution — and tap a command to put it in the terminal." })
      ]),
      h("p", { "class": "dim", text: "Everything runs in your browser. Nothing is real, nothing can break, and your lab progress is saved on this device (labs do not sync yet — lesson and quiz progress does, when you sign in)." }),
      h("button", { "class": "primary", onclick: function () { back.remove(); } }, "Let's go")
    ])]);
    $app.appendChild(back);
    back.querySelector("button").focus();
  }
  function confetti() {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var box = h("div", { "class": "confetti", "aria-hidden": "true" });
    for (var i = 0; i < 60; i++) { var s = h("i"); s.style.left = Math.random() * 100 + "%"; s.style.background = ["#4ade80", "#60a5fa", "#f472b6", "#fbbf24", "#a78bfa"][i % 5]; s.style.animationDelay = Math.random() * 0.4 + "s"; s.style.transform = "rotate(" + Math.random() * 360 + "deg)"; box.appendChild(s); }
    $app.appendChild(box);
    setTimeout(function () { box.remove(); }, 2600);
  }

  /* ------------------------------------------------------------ incidents */
  function incidentsPage() {
    var sec = h("section", { "class": "wrap" }, [
      h("h1", { text: "🚨 Incident drills" }),
      h("p", { "class": "lead", text: "Production is broken and you're on call. No step-by-step instructions — just symptoms, a terminal, and a clock. Find the root cause, fix it, then read the postmortem." }),
      h("p", { "class": "dim", text: "Tip: finish the matching track first. Hints are there if you need them; using them is how seniors learn too." })
    ]);
    var grid = h("div", { "class": "inc-grid" });
    DA.incidents.forEach(function (i) {
      var best = prog.incidents[i.id];
      grid.appendChild(h("a", { "class": "inc-card" + (best ? " solved" : ""), href: "#/incident/" + i.id }, [
        h("div", { "class": "inc-top" }, [h("span", { "class": "sev", text: i.severity || "SEV-2" }), h("span", { "class": "dim small", text: i.skills || "" })]),
        h("h2", { "class": "inc-title", text: i.title }),
        h("p", { text: i.page }),
        h("div", { "class": "tc-foot", text: best ? "✓ solved · best " + fmtTime(best.best) : "⏱ ~" + (i.minutes || 10) + " min · " + (i.level || "intermediate") })
      ]));
    });
    sec.appendChild(grid);
    main.appendChild(sec);
  }

  /* ------------------------------------------------------------ playground */
  var SCENARIOS = {
    blank: { name: "Empty machine", setup: null },
    web: { name: "Web server with nginx", setup: function (w) { w.run("sudo apt install -y nginx"); w.run("clear"); } },
    git: { name: "Git repo with history", setup: function (w) { ["mkdir -p shop && cd shop && git init", "git config --global user.name 'You' && git config --global user.email you@example.com", "echo '# Shop' > README.md && git add . && git commit -m 'Initial commit'", "echo 'console.log(1)' > app.js && git add . && git commit -m 'Add app'", "git checkout -b feature/cart && echo 'cart' > cart.js && git add . && git commit -m 'Add cart' && git checkout main"].forEach(function (c) { w.run(c); }); } },
    k8s: { name: "Kubernetes cluster with an app", setup: function (w) { w.run("kubectl create deployment web --image=demo/web:1.0 --replicas=3"); w.run("kubectl expose deployment web --port=80"); w.tick(6); } },
    cloud: { name: "AWS account (signed in)", setup: function (w) { w.cloud.configured = true; w.cloud.region = "us-east-1"; w.cloud.keyTail = "MPLE"; } },
    azure: { name: "Azure subscription (signed in)", setup: function (w) { w.azure.loggedIn = true; } },
    gcp: { name: "Google Cloud project (signed in)", setup: function (w) { w.gcp.account = "student@academy.dev"; w.gcp.cfg.project = "academy-dev-4821"; w.gcp.cfg.zone = "us-central1-a"; w.gcp.cfg.region = "us-central1"; } },
    python: { name: "Python project with a venv", setup: function (w) { ["python3 -m venv .venv", "source .venv/bin/activate", "pip install requests pytest", "clear"].forEach(function (c) { w.run(c); }); } },
    fleet: { name: "Ansible fleet", setup: function (w) { w.fs.write("/home/student/inventory.ini", "[web]\nweb1\nweb2\n\n[db]\ndb1\n"); } }
  };
  function playground(sc) {
    sc = SCENARIOS[sc] ? sc : "blank";
    var spec = { id: "playground", title: "Playground", host: "playground", panels: ["fs", "git", "docker", "k8s", "cloud", "azure", "gcp", "python", "ci", "fleet", "metrics", "net", "security"], setup: SCENARIOS[sc].setup, tasks: [] };
    var el = h("div", { "class": "lab play" });
    var left = h("div", { "class": "lab-left", id: "lab-learn" }, [
      h("h1", { text: "🧪 Playground" }),
      h("p", { "class": "lead", text: "A practice machine with every tool installed: Linux, Git, Python, Docker, Kubernetes, AWS, Azure, Google Cloud, Terraform, GitHub Actions, Ansible and Prometheus. No tasks — just explore." }),
      h("label", { "class": "field" }, ["Start from: ", (function () { var s = h("select", { onchange: function (e) { location.hash = "#/playground/" + e.target.value; } }); Object.keys(SCENARIOS).forEach(function (k) { s.appendChild(h("option", { value: k, selected: k === sc }, SCENARIOS[k].name)); }); return s; })()]),
      h("h2", { text: "Ideas to try" }),
      h("ul", { "class": "ideas" }, ["docker run -d -p 8080:80 nginx && curl localhost:8080", "kubectl create deployment api --image=demo/api:1.0 && kubectl get pods -w", "aws configure", "az login && az group create -n rg-demo -l eastus", "gcloud auth login && gcloud config set project academy-dev-4821", "python3 -m venv .venv && source .venv/bin/activate && pip install requests", "terraform init (after writing main.tf with nano)", "promql 'rate(http_requests_total[1m])'", "trivy image nginx:1.19", "ansible all -i inventory.ini -m ping"].map(function (c) { return h("li", {}, [h("code", { text: c })]); })),
      h("p", { "class": "dim small", html: "Type <code>help</code> for every command, or <code>man &lt;command&gt;</code> / <code>tldr &lt;command&gt;</code> for a quick explanation." })
    ]);
    var right = h("div", { "class": "lab-right" }), visual = h("div", { "class": "lab-visual", id: "lab-visual" }), termWrap = h("div", { "class": "lab-term", id: "lab-term" });
    right.appendChild(visual); right.appendChild(h("div", { "class": "splitter" })); right.appendChild(termWrap);
    el.appendChild(left); el.appendChild(right);
    var mtabs = h("div", { "class": "mtabs" });
    [["learn", "📖 Ideas"], ["term", "⌨ Terminal"], ["visual", "👁 Visual"]].forEach(function (t, i) { mtabs.appendChild(h("button", { "class": i === 1 ? "on" : "", "data-v": t[0], onclick: function () { el.setAttribute("data-m", t[0]); Array.prototype.forEach.call(mtabs.children, function (b) { b.classList.toggle("on", b.getAttribute("data-v") === t[0]); }); } }, t[1])); });
    el.setAttribute("data-m", "term");
    el.appendChild(mtabs);
    main.appendChild(el);
    var w = newWorld(spec);
    var panel = new UI.PanelHost(w, spec.panels, sc === "k8s" ? "k8s" : sc === "git" ? "git" : sc === "cloud" ? "cloud" : sc === "fleet" ? "fleet" : sc === "azure" || sc === "gcp" || sc === "python" ? sc : "fs");
    visual.appendChild(panel.el);
    var term = new UI.Terminal(w, { welcome: [[["Playground ready — every tool is installed. Type ", "dim"], ["help", "info"], [" to see them all.", "dim"]], [["", ""]]], onEdit: function (s) { UI.openEditor(w, s, function () { term.focus(); }); }, onReset: function () { route(); } });
    termWrap.appendChild(term.el);
    var ticker = setInterval(function () { if (!document.hidden) w.tick(); }, TICK_MS);
    setTimeout(function () { term.focus(); }, 50);
    touchDay();
    return function () { clearInterval(ticker); panel.destroy(); };
  }

  /* ------------------------------------------------------------ cheats */
  function cheatsPage(trackId) {
    var sec = h("section", { "class": "wrap" }, [h("h1", { text: "📋 Cheat sheets" }), h("p", { "class": "lead", text: "Every command from every lab, in one place. Search, then click to copy." })]);
    var q = h("input", { "class": "search", type: "search", placeholder: "Search commands… e.g. rollback, port, secret", "aria-label": "Search commands" });
    var chips = h("div", { "class": "chips filter" });
    var out = h("div", { "class": "cheats" });
    var cur = trackId;
    chips.appendChild(h("button", { "class": "chip" + (!cur ? " on" : ""), onclick: function () { location.hash = "#/cheats"; } }, "All"));
    DA.tracks.forEach(function (t) { chips.appendChild(h("button", { "class": "chip" + (cur === t.id ? " on" : ""), onclick: function () { location.hash = "#/cheats/" + t.id; } }, t.icon + " " + t.title)); });
    function render() {
      var term = q.value.toLowerCase();
      out.textContent = "";
      DA.tracks.filter(function (t) { return !cur || t.id === cur; }).forEach(function (t) {
        var rows = [];
        t.lessons.forEach(function (l) { (l.cheats || []).forEach(function (c) { if (!term || (c[0] + " " + c[1]).toLowerCase().indexOf(term) >= 0) rows.push([c, l]); }); });
        if (!rows.length) return;
        var card = h("div", { "class": "cheat-card" }, [h("h2", { text: t.icon + " " + t.title })]);
        rows.forEach(function (r) {
          card.appendChild(h("div", { "class": "cheat-row" }, [
            h("button", { "class": "cheat-cmd", title: "Copy", onclick: function () { if (navigator.clipboard) navigator.clipboard.writeText(r[0][0]).then(function () { toast("Copied: " + r[0][0]); }, function () {}); } }, [h("code", { text: r[0][0] })]),
            h("span", { html: r[0][1] }),
            h("a", { "class": "dim small", href: "#/lab/" + r[1].id, text: "lab →" })
          ]));
        });
        out.appendChild(card);
      });
      if (!out.childNodes.length) out.appendChild(h("p", { "class": "dim", text: "No commands match “" + q.value + "”." }));
    }
    q.addEventListener("input", render);
    sec.appendChild(q); sec.appendChild(chips); sec.appendChild(out);
    main.appendChild(sec);
    render();
    if (window.innerWidth > 900) q.focus();
  }

  /* ------------------------------------------------------------ career */
  function careerPage() {
    var sec = h("section", { "class": "wrap" }, [h("h1", { text: "🧭 Career paths" }), h("p", { "class": "lead", text: "DevOps is a family of jobs. Pick the one that sounds like you — each card shows the tracks that matter most for it, and how far along you are. The % counts tasks you finish inside labs in that path, not only whole labs, so it moves as soon as you earn XP there. You have " + prog.xp + " XP in labs so far." }), h("p", { "class": "dim small", text: "Labs XP stays on this device. Your lesson and quiz progress is saved to your account when you are signed in." })]);
    var grid = h("div", { "class": "roles" });
    DA.roles.forEach(function (r) {
      var ts = r.tracks.map(function (id) { return DA.tracks[id]; }).filter(Boolean);
      var tot = 0, dn = 0, credit = 0;
      ts.forEach(function (t) { var p = trackProgress(t); tot += p.total; dn += p.done; credit += p.credit; });
      grid.appendChild(h("div", { "class": "role" }, [
        h("div", { "class": "role-h" }, [h("span", { "class": "tc-icon", text: r.icon }), h("div", {}, [h("h2", { "class": "role-title", text: r.title }), h("div", { "class": "dim small", text: r.tagline })]), h("div", { html: ring(tot ? Math.round(credit / tot * 1000) / 10 : 0, 52) })]),
        h("p", { "class": "dim small", text: dn + " of " + tot + " labs finished" + (credit > dn ? " · part-finished labs count towards the % too" : "") }),
        h("p", { text: r.day }),
        h("div", { "class": "small b", text: "Skills to build" }),
        h("div", { "class": "chips" }, ts.map(function (t) { var p = trackProgress(t); return h("a", { "class": "chip" + (p.pct === 100 ? " on" : ""), href: "#/track/" + t.id }, t.icon + " " + t.title + (p.pct ? " · " + p.pct + "%" : "")); })),
        r.certs ? h("p", { "class": "small dim", text: "Certifications people often take: " + r.certs }) : null
      ]));
    });
    sec.appendChild(grid);
    var topics = {};
    DA.interview.forEach(function (x) { topics[x.topic] = (topics[x.topic] || 0) + 1; });
    sec.appendChild(h("h2", { text: "🎤 Interview practice" }));
    sec.appendChild(h("p", { "class": "dim", text: "Flashcards with the questions DevOps interviews really ask. Say your answer out loud, then flip." }));
    sec.appendChild(h("div", { "class": "chips" }, [h("a", { "class": "chip", href: "#/interview" }, "All topics (" + DA.interview.length + ")")].concat(Object.keys(topics).map(function (t) { return h("a", { "class": "chip", href: "#/interview/" + encodeURIComponent(t) }, t + " (" + topics[t] + ")"); }))));
    main.appendChild(sec);
  }
  function interviewPage(topic) {
    var cards = DA.interview.filter(function (x) { return !topic || x.topic === topic; });
    var i = 0, flipped = false;
    var sec = h("section", { "class": "wrap narrow" }, [h("a", { "class": "back", href: "#/career" }, "← Career paths"), h("h1", { text: "🎤 " + (topic || "All topics") })]);
    var card = h("button", { "class": "flash", "aria-live": "polite", onclick: function () { flipped = !flipped; draw(); } });
    var count = h("div", { "class": "dim center" });
    function draw() {
      var c = cards[i];
      card.classList.toggle("flipped", flipped);
      card.innerHTML = '<div class="flash-topic">' + esc(c.topic) + "</div>" + (flipped ? '<div class="flash-a">' + c.a + "</div>" : '<div class="flash-q">' + esc(c.q) + '</div><div class="dim small">Tap to reveal the answer</div>');
      count.textContent = (i + 1) + " / " + cards.length;
    }
    var nav2 = h("div", { "class": "flash-nav" }, [
      h("button", { onclick: function () { i = (i - 1 + cards.length) % cards.length; flipped = false; draw(); } }, "← Previous"),
      h("button", { onclick: function () { for (var k = cards.length - 1; k > 0; k--) { var j = Math.floor(Math.random() * (k + 1)), t = cards[k]; cards[k] = cards[j]; cards[j] = t; } i = 0; flipped = false; draw(); } }, "🔀 Shuffle"),
      h("button", { "class": "primary", onclick: function () { i = (i + 1) % cards.length; flipped = false; draw(); } }, "Next →")
    ]);
    sec.appendChild(card); sec.appendChild(count); sec.appendChild(nav2);
    main.appendChild(sec);
    if (cards.length) draw(); else card.textContent = "No cards for this topic.";
  }

  route();
})();
