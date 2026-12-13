/* UI building blocks: terminal, editor, and live visual panels. */
(function () {
  "use strict";
  var DA = window.DA;
  var UI = DA.ui = {};

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "html") el.innerHTML = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    [].concat(kids || []).forEach(function (c) { if (c == null || c === false) return; el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  UI.h = h;
  var esc = DA.esc;
  UI.esc = esc;

  /* ================================================================ Terminal */
  function Terminal(world, opts) {
    opts = opts || {};
    var self = this;
    this.w = world;
    this.opts = opts;
    this.hist = world.history.slice();
    this.hi = this.hist.length;
    this.el = h("div", { "class": "term", role: "region", "aria-label": "Practice terminal" });
    this.bar = h("div", { "class": "term-bar" }, [
      h("span", { "class": "dots", "aria-hidden": "true" }, [h("i"), h("i"), h("i")]),
      h("span", { "class": "term-title", text: (world.user + "@" + world.host) }),
      h("span", { "class": "term-actions" }, [
        h("button", { "class": "ghost sm", title: "Clear screen (Ctrl+L)", onclick: function () { self.clear(); self.focus(); } }, "Clear"),
        opts.onReset ? h("button", { "class": "ghost sm", title: "Start this lab again", onclick: function () { opts.onReset(); } }, "Reset") : null
      ])
    ]);
    this.out = h("div", { "class": "term-out", "aria-live": "polite" });
    this.promptEl = h("span", { "class": "term-prompt" });
    this.input = h("input", { "class": "term-input", type: "text", autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", "aria-label": "Type a command and press Enter", enterkeyhint: "send" });
    this.line = h("div", { "class": "term-line" }, [this.promptEl, this.input]);
    this.suggest = h("div", { "class": "term-suggest" });
    this.scroller = h("div", { "class": "term-scroll", onclick: function (e) { if (!window.getSelection || !String(window.getSelection())) self.focus(); void e; } }, [this.out, this.line, this.suggest]);
    this.el.appendChild(this.bar);
    this.el.appendChild(this.scroller);
    this.input.addEventListener("keydown", function (e) { self.key(e); });
    this.input.addEventListener("input", function () { self.suggest.textContent = ""; });
    if (opts.welcome) this.print(opts.welcome);
    this.renderPrompt();
  }
  Terminal.prototype.focus = function () { if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches && document.activeElement !== this.input) { this.input.focus({ preventScroll: true }); return; } this.input.focus({ preventScroll: true }); };
  Terminal.prototype.renderPrompt = function () {
    var p = this.w.prompt();
    this.promptEl.innerHTML = p.map(function (s) { return '<span class="c-' + (s[1] || "").split(" ").join(" c-") + '">' + esc(s[0]) + "</span>"; }).join("");
    this.input.type = this.w.pending && this.w.pending.secret ? "password" : "text";
  };
  Terminal.prototype.lineHtml = function (l) {
    return l.map(function (s) { var c = (s[1] || "").trim(); return c ? '<span class="c-' + c.split(/\s+/).join(" c-") + '">' + esc(s[0]) + "</span>" : esc(s[0]); }).join("");
  };
  Terminal.prototype.print = function (lines) {
    var self = this, frag = document.createDocumentFragment();
    [].concat(lines).forEach(function (l) {
      if (typeof l === "string") l = [[l, ""]];
      var d = document.createElement("div");
      /* Column-aligned output (2+ spaces between fields, or a table
         border) must not wrap or its columns crush on a phone: mark it
         .tl-pre so labs.css keeps it at natural width and the terminal
         pane scrolls sideways. Plain sentences still wrap. */
      var plain = l.map(function (s) { return s[0]; }).join("");
      d.className = "tl" + (/\S {2,}\S/.test(plain) || /^[+|][-+| ]+[+|]$/.test(plain.trim()) ? " tl-pre" : "");
      d.innerHTML = self.lineHtml(l) || "&#8203;";
      frag.appendChild(d);
    });
    this.out.appendChild(frag);
    // keep the DOM small
    while (this.out.childNodes.length > 1500) this.out.removeChild(this.out.firstChild);
    this.scrollDown();
  };
  Terminal.prototype.scrollDown = function () { var s = this.scroller; requestAnimationFrame(function () { s.scrollTop = s.scrollHeight; }); };
  Terminal.prototype.clear = function () { this.out.textContent = ""; };
  Terminal.prototype.echo = function (cmd, secret) {
    var p = this.w.prompt();
    this.print([p.concat([[secret ? "" : cmd, "cmd"]])]);
  };
  Terminal.prototype.run = function (cmd, opts) {
    opts = opts || {};
    var pend = this.w.pending, secret = pend && pend.secret;
    this.echo(cmd, secret);
    if (cmd.trim() && !pend) { this.hist.push(cmd); if (this.hist.length > 200) this.hist.shift(); }
    this.hi = this.hist.length;
    var r;
    try { r = this.w.run(cmd); }
    catch (e) { r = { lines: [[["Internal simulator error: " + e.message, "err"]], [["Please press Reset lab — and sorry about that.", "dim"]]], code: 1 }; if (window.console) console.error(e); }
    if (r.clear) this.clear();
    if (r.lines && r.lines.length) this.print(r.lines);
    this.renderPrompt();
    if (r.openEditor && this.opts.onEdit) this.opts.onEdit(r.openEditor);
    if (this.opts.onRun) this.opts.onRun(cmd, r);
    return r;
  };
  Terminal.prototype.type = function (cmd, autorun) {
    this.input.value = cmd;
    this.focus();
    this.input.setSelectionRange(cmd.length, cmd.length);
    if (autorun) { this.input.value = ""; this.run(cmd); }
  };
  Terminal.prototype.key = function (e) {
    var inp = this.input, self = this;
    if (e.key === "Enter") {
      e.preventDefault();
      var v = inp.value;
      inp.value = "";
      this.suggest.textContent = "";
      this.run(v);
      return;
    }
    if (e.key === "ArrowUp" && !this.w.pending) { e.preventDefault(); if (this.hi > 0) { this.hi--; inp.value = this.hist[this.hi]; } setTimeout(function () { inp.setSelectionRange(inp.value.length, inp.value.length); }); return; }
    if (e.key === "ArrowDown" && !this.w.pending) { e.preventDefault(); if (this.hi < this.hist.length) { this.hi++; inp.value = this.hist[this.hi] || ""; } return; }
    if (e.key === "Tab") {
      e.preventDefault();
      if (this.w.pending) return;
      var v2 = inp.value, opts2 = this.w.complete(v2);
      if (!opts2.length) return;
      var parts = v2.split(/\s+/), last = parts[parts.length - 1];
      if (opts2.length === 1) { parts[parts.length - 1] = opts2[0] + (/\/$/.test(opts2[0]) ? "" : " "); inp.value = parts.join(" "); }
      else {
        var pre = opts2.reduce(function (a, b) { var i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); });
        if (pre.length > last.length) { parts[parts.length - 1] = pre; inp.value = parts.join(" "); }
        else this.suggest.textContent = opts2.slice(0, 30).join("   ");
      }
      return;
    }
    if (e.ctrlKey && (e.key === "l" || e.key === "L")) { e.preventDefault(); this.clear(); return; }
    if (e.ctrlKey && (e.key === "c" || e.key === "C") && !String(window.getSelection())) {
      e.preventDefault();
      this.print([this.w.prompt().concat([[inp.value + "^C", "dim"]])]);
      inp.value = "";
      if (this.w.pending) { this.w.pending = null; this.renderPrompt(); }
      return;
    }
    if (e.ctrlKey && (e.key === "u" || e.key === "U")) { e.preventDefault(); inp.value = ""; return; }
    void self;
  };
  UI.Terminal = Terminal;

  /* ================================================================ Editor (nano) */
  UI.openEditor = function (world, spec, onClose) {
    var path = spec.path, ro = spec.readOnly, orig = world.fs.read(path);
    var isNew = orig == null;
    var back = h("div", { "class": "modal-back", role: "dialog", "aria-modal": "true", "aria-label": "Editing " + path });
    var ta = h("textarea", { "class": "ed-text", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "off" });
    ta.value = orig || "";
    var gutter = h("div", { "class": "ed-gutter", "aria-hidden": "true" });
    var status = h("div", { "class": "ed-status" });
    var lint = h("div", { "class": "ed-lint" });
    function lines() { var n = ta.value.split("\n").length, s = ""; for (var i = 1; i <= n; i++) s += i + "\n"; gutter.textContent = s; gutter.scrollTop = ta.scrollTop; }
    function check() {
      lint.textContent = ""; lint.className = "ed-lint";
      var v = ta.value;
      if (/\.ya?ml$/.test(path)) {
        if (/\t/.test(v)) { lint.textContent = "⚠ YAML does not allow tab characters for indentation — use spaces."; lint.className = "ed-lint bad"; return; }
        try { DA.yamlAll(v); lint.textContent = "✓ valid YAML"; lint.className = "ed-lint good"; } catch (e) { lint.textContent = "⚠ " + e.message; lint.className = "ed-lint bad"; }
      } else if (/\.tf$/.test(path) && DA.hclParse) {
        try { DA.hclParse(v, path.split("/").pop()); lint.textContent = "✓ HCL syntax OK"; lint.className = "ed-lint good"; } catch (e) { lint.textContent = "⚠ line " + e.line + ": " + e.message; lint.className = "ed-lint bad"; }
      } else if (/\.json$/.test(path)) {
        try { JSON.parse(v); lint.textContent = "✓ valid JSON"; lint.className = "ed-lint good"; } catch (e) { lint.textContent = "⚠ " + e.message; lint.className = "ed-lint bad"; }
      }
    }
    function save() {
      if (ro && !spec.asRoot) { status.textContent = "[ " + path + " is read-only for you — reopen it with  sudo nano " + path + " ]"; return false; }
      var dir = path.split("/").slice(0, -1).join("/") || "/";
      if (!world.fs.exists(dir)) { status.textContent = "[ Directory '" + dir + "' does not exist ]"; return false; }
      var prevUser = world.user;
      if (spec.asRoot) world.user = "root";
      try {
        if (!world.canWrite(world.fs.get(world.fs.exists(path) ? path : dir))) { status.textContent = "[ Error writing " + path + ": Permission denied ]  — open it with  sudo nano " + path; return false; }
        world.fs.write(path, ta.value, world.fs.exists(path) ? {} : { owner: world.user });
      } finally { world.user = prevUser; }
      world.changed("fs");
      orig = ta.value; isNew = false;
      status.textContent = "[ Wrote " + ta.value.split("\n").length + " lines ]";
      return true;
    }
    function close() {
      if (!ro && ta.value !== (orig || "") && !confirm("Save changes to " + path + " before closing?\n\nOK = save, Cancel = discard")) { /* discard */ }
      else if (!ro && ta.value !== (orig || "")) save();
      document.removeEventListener("keydown", onKey, true);
      back.remove();
      if (onClose) onClose();
    }
    function onKey(e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "o" || e.key === "S" || e.key === "O")) { e.preventDefault(); save(); }
      else if ((e.ctrlKey && (e.key === "x" || e.key === "X")) || e.key === "Escape") { e.preventDefault(); close(); }
    }
    ta.addEventListener("input", function () { lines(); check(); status.textContent = "Modified"; });
    ta.addEventListener("scroll", function () { gutter.scrollTop = ta.scrollTop; });
    ta.addEventListener("keydown", function (e) {
      if (e.key === "Tab") { e.preventDefault(); var s = ta.selectionStart; ta.setRangeText("  ", s, ta.selectionEnd, "end"); lines(); check(); }
      if (e.key === "Enter") { var s2 = ta.selectionStart, before = ta.value.slice(0, s2), ind = /(^|\n)([ ]*)[^\n]*$/.exec(before)[2], extra = /:\s*$/.test(before.split("\n").pop()) && /\.ya?ml$/.test(path) ? "  " : /\{\s*$/.test(before.split("\n").pop()) ? "  " : ""; e.preventDefault(); ta.setRangeText("\n" + ind + extra, s2, ta.selectionEnd, "end"); lines(); check(); }
    });
    document.addEventListener("keydown", onKey, true);
    var box = h("div", { "class": "editor" }, [
      h("div", { "class": "ed-head" }, [h("span", { "class": "ed-app", text: "GNU nano 7.2" }), h("span", { "class": "ed-path", text: path + (isNew ? "  (new file)" : "") + (ro ? "  [read-only]" : "") })]),
      h("div", { "class": "ed-body" }, [gutter, ta]),
      lint,
      status,
      h("div", { "class": "ed-foot" }, [
        h("button", { "class": "primary", onclick: function () { save(); ta.focus(); } }, ["Save ", h("kbd", { text: "Ctrl+S" })]),
        h("button", { onclick: close }, ["Close ", h("kbd", { text: "Ctrl+X" })]),
        h("span", { "class": "ed-tip", text: /\.ya?ml$/.test(path) ? "YAML: indent with 2 spaces, never tabs." : /\.tf$/.test(path) ? "HCL: blocks use { }, arguments are name = value." : "Tip: Tab inserts two spaces." })
      ])
    ]);
    back.appendChild(box);
    back.addEventListener("mousedown", function (e) { if (e.target === back) close(); });
    (document.getElementById("app") || document.body).appendChild(back);
    lines(); check();
    setTimeout(function () { ta.focus(); }, 30);
    return { save: save, close: close, textarea: ta };
  };

  /* ================================================================ Panels */
  var P = UI.panels = {};
  function badge(text, cls) { return '<span class="badge ' + (cls || "") + '">' + esc(text) + "</span>"; }
  function empty(msg) { return '<div class="p-empty">' + msg + "</div>"; }

  P.fs = { title: "Files", icon: "📁", render: function (w) {
    var root = w.cwd === "/" ? "/" : w.cwd, html = '<div class="p-sub">You are here: <b class="mono">' + esc(w.cwd) + "</b> as <b>" + esc(w.user) + "</b></div>";
    var showDir = w.cwd.indexOf(w.env.HOME) === 0 ? w.env.HOME : w.cwd;
    function rec(path, depth) {
      var node = w.fs.get(path);
      if (!node || node.type !== "dir" || depth > 4) return "";
      var names = Object.keys(node.children).sort(), out = "";
      names.slice(0, 40).forEach(function (n) {
        var p = path === "/" ? "/" + n : path + "/" + n, c = node.children[n], here = p === w.cwd;
        var perm = c.mode != null ? (c.mode & 511).toString(8) : "";
        out += '<div class="fs-row' + (here ? " here" : "") + '" style="padding-left:' + (depth * 14 + 6) + 'px">' + (c.type === "dir" ? "📂 " : /\.(sh)$/.test(n) ? "⚙️ " : "📄 ") + '<span class="mono">' + esc(n) + (c.type === "dir" ? "/" : "") + "</span>" + (perm ? ' <span class="perm">' + perm + "</span>" : "") + (c.owner && c.owner !== w.env.USER ? ' <span class="perm">' + esc(c.owner) + "</span>" : "") + "</div>";
        if (c.type === "dir" && n !== ".git" && n !== "node_modules" && n !== ".terraform" && (here || w.cwd.indexOf(p + "/") === 0 || depth < 1)) out += rec(p, depth + 1);
      });
      if (names.length > 40) out += '<div class="fs-row dim" style="padding-left:' + (depth * 14 + 6) + 'px">… ' + (names.length - 40) + " more</div>";
      return out;
    }
    void root;
    html += '<div class="fs-tree"><div class="fs-row root">🏠 <span class="mono">' + esc(showDir) + "</span></div>" + rec(showDir, 1) + "</div>";
    var svcs = Object.keys(w.services || {});
    if (svcs.length) html += '<div class="p-h">Services</div><div class="chips">' + svcs.map(function (s) { var a = w.services[s].active; return badge(s + (a ? " ● running" : " ○ stopped"), a ? "ok" : "off"); }).join("") + "</div>";
    if (w.diskUsed) { var pct = Math.round(w.diskUsed() / w.disk.total * 100); html += '<div class="p-h">Disk /</div>' + meter(pct, pct > 90 ? "bad" : pct > 75 ? "warn" : "ok", pct + "% used"); }
    return html;
  } };
  function meter(pct, cls, label) { return '<div class="meter ' + cls + '"><i style="width:' + Math.min(100, pct) + '%"></i><span>' + esc(label) + "</span></div>"; }
  UI.meter = meter;

  P.net = { title: "Network", icon: "🌐", render: function (w) {
    var ls = w.listeners(), html = '<div class="p-h">Listening on this machine</div>';
    html += ls.length ? '<div class="net-list">' + ls.map(function (l) { return '<div class="net-row"><span class="port">:' + l.port + "</span><span>" + esc(l.proc) + '</span><span class="dim">' + esc(l.addr) + "</span></div>"; }).join("") + "</div>" : empty("Nothing is listening yet.");
    var hosts = w.fs.read("/etc/hosts") || "";
    html += '<div class="p-h">/etc/hosts (checked before DNS)</div><pre class="mini">' + esc(hosts.trim()) + "</pre>";
    if (w.net) {
      html += '<div class="p-h">Firewall (ufw)</div>' + (w.net.ufw.enabled ? badge("active", "ok") + " " + w.net.ufw.rules.map(function (r) { return badge(r.action + " " + r.port, r.action === "allow" ? "ok" : "bad"); }).join(" ") : badge("inactive", "off"));
      var recent = (w.log || []).slice(-30).filter(function (x) { return /^(curl|ping|dig|nslookup|ssh|nc|wget)\b/.test(x.line); }).slice(-5);
      if (recent.length) html += '<div class="p-h">Recent requests</div>' + recent.map(function (x) { return '<div class="net-row"><span class="' + (x.code ? "bad" : "good") + '">' + (x.code ? "✗" : "✓") + '</span><span class="mono">' + esc(x.line.slice(0, 48)) + "</span></div>"; }).join("");
    }
    return html;
  } };

  P.git = { title: "Git", icon: "🌿", render: function (w) {
    var r = DA.gitRepoFor && DA.gitRepoFor(w);
    if (!r) return empty("No Git repository here yet.<br>Run <code>git init</code> inside a project folder.");
    var st = DA.gitStatus(w, r);
    var col = function (title, items, cls, tip) { return '<div class="gcol ' + cls + '"><div class="gcol-h" title="' + esc(tip) + '">' + title + " <b>" + items.length + "</b></div>" + (items.length ? items.slice(0, 8).map(function (x) { return '<div class="gfile">' + esc(x.path || x) + "</div>"; }).join("") : '<div class="gfile dim">—</div>') + "</div>"; };
    var html = '<div class="gstage">' +
      col("Working dir", st.untracked.concat(st.unstaged).concat(st.conflicts.map(function (c) { return c + " ⚔"; })), "wd", "Changed files not yet staged") + '<div class="garrow">git add →</div>' +
      col("Staging", st.staged, "ix", "What the next commit will contain") + '<div class="garrow">git commit →</div>' +
      '<div class="gcol repo"><div class="gcol-h">Repository <b>' + Object.keys(r.commits).length + "</b></div>" + '<div class="gfile dim">commits</div></div></div>';
    html += '<div class="p-h">Commit graph</div>' + gitGraph(r);
    if (r.remotes && Object.keys(r.remotes).length) html += '<div class="p-h">Remotes</div>' + Object.keys(r.remotes).map(function (n) { return '<div class="mono small">' + esc(n) + " → " + esc(r.remotes[n]) + "</div>"; }).join("");
    if (r.stash && r.stash.length) html += '<div class="p-h">Stash</div>' + r.stash.map(function (s, i) { return '<div class="mono small">stash@{' + i + "}: " + esc(s.msg || "WIP") + "</div>"; }).join("");
    return html;
  } };
  function gitGraph(r) {
    var ids = Object.keys(r.commits);
    if (!ids.length) return empty("No commits yet. Stage files and run <code>git commit -m \"message\"</code>.");
    ids.sort(function (a, b) { return r.commits[b].time - r.commits[a].time; });
    ids = ids.slice(0, 18);
    var lanes = [], laneOf = {}, rows = [];
    var branchesAt = {};
    Object.keys(r.branches).forEach(function (b) { (branchesAt[r.branches[b]] = branchesAt[r.branches[b]] || []).push(b); });
    Object.keys(r.remoteRefs || {}).forEach(function (b) { (branchesAt[r.remoteRefs[b]] = branchesAt[r.remoteRefs[b]] || []).push(b); });
    var headId = r.head.ref ? r.branches[r.head.ref] : r.head.id;
    ids.forEach(function (id, i) {
      var lane = lanes.indexOf(id);
      if (lane < 0) { lane = lanes.indexOf(null); if (lane < 0) { lane = lanes.length; lanes.push(id); } else lanes[lane] = id; }
      laneOf[id] = lane;
      var ps = r.commits[id].parents;
      lanes[lane] = ps[0] || null;
      for (var k = 1; k < ps.length; k++) { if (lanes.indexOf(ps[k]) < 0) { var f = lanes.indexOf(null); if (f < 0) lanes.push(ps[k]); else lanes[f] = ps[k]; } }
      // collapse duplicates
      lanes = lanes.map(function (x, j) { return x && lanes.indexOf(x) !== j ? null : x; });
      rows.push({ id: id, lane: lane, i: i });
    });
    var colors = ["#4ade80", "#60a5fa", "#f472b6", "#fbbf24", "#a78bfa", "#2dd4bf"];
    var W = 24, H = 30, maxLane = Math.max.apply(null, rows.map(function (x) { return x.lane; })) + 1, svgW = maxLane * W + 10;
    var svg = '<svg class="ggraph" width="' + svgW + '" height="' + rows.length * H + '" aria-hidden="true">';
    var pos = {};
    rows.forEach(function (row) { pos[row.id] = [row.lane * W + 12, row.i * H + 15]; });
    rows.forEach(function (row) {
      r.commits[row.id].parents.forEach(function (p) {
        var a = pos[row.id], b = pos[p] || [a[0], rows.length * H];
        svg += '<path d="M' + a[0] + " " + a[1] + " C " + a[0] + " " + (a[1] + 15) + ", " + b[0] + " " + (b[1] - 15) + ", " + b[0] + " " + b[1] + '" stroke="' + colors[(pos[p] ? laneOf[p] : row.lane) % colors.length] + '" stroke-width="2.5" fill="none"/>';
      });
    });
    rows.forEach(function (row) { var p = pos[row.id]; svg += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + (row.id === headId ? 7 : 5.5) + '" fill="' + colors[row.lane % colors.length] + '"' + (row.id === headId ? ' stroke="#fff" stroke-width="2.5"' : "") + "/>"; });
    svg += "</svg>";
    var labels = rows.map(function (row) {
      var c = r.commits[row.id], tags = (branchesAt[row.id] || []).map(function (b) { var cur = r.head.ref === b; return '<span class="gref' + (cur ? " head" : "") + (b.indexOf("/") > 0 ? " remote" : "") + '">' + (cur ? "HEAD → " : "") + esc(b) + "</span>"; }).join("");
      if (!r.head.ref && row.id === headId) tags = '<span class="gref head">HEAD (detached)</span>' + tags;
      return '<div class="gline" style="height:' + H + 'px"><span class="mono dim">' + row.id.slice(0, 7) + "</span> " + tags + " " + esc(c.msg.split("\n")[0].slice(0, 50)) + "</div>";
    }).join("");
    return '<div class="ggraph-wrap">' + svg + '<div class="glabels">' + labels + "</div></div>";
  }

  P.docker = { title: "Docker", icon: "🐳", render: function (w) {
    var d = w.docker, imgs = Object.keys(d.images);
    var html = '<div class="p-h">Images <span class="dim">(blueprints)</span></div>';
    html += imgs.length ? '<div class="chips">' + imgs.map(function (k) { return badge("📦 " + k, "img"); }).join("") + "</div>" : empty("No images yet — <code>docker pull nginx</code> or <code>docker build</code>.");
    html += '<div class="p-h">Containers <span class="dim">(running copies)</span></div>';
    if (!d.containers.length) html += empty("No containers. Try <code>docker run -d -p 8080:80 nginx</code>.");
    else html += '<div class="cards">' + d.containers.map(function (c) {
      var cls = c.state === "running" ? "ok" : c.exit ? "bad" : "off";
      return '<div class="card ' + cls + '"><div class="card-h"><span class="dot"></span><b>' + esc(c.name) + "</b></div>" +
        '<div class="small mono">' + esc(c.imageRef) + "</div>" +
        '<div class="small">' + (c.state === "running" ? "running" : c.state === "exited" ? "exited (" + c.exit + ")" : c.state) + "</div>" +
        (c.ports.length ? '<div class="small">' + c.ports.map(function (p) { return "🔌 localhost:" + p.host + " → " + p.cont; }).join("<br>") + "</div>" : "") +
        (c.mounts.length ? '<div class="small dim">💾 ' + c.mounts.map(function (m) { return esc(m.source.split("/").pop() + ":" + m.target); }).join(", ") + "</div>" : "") +
        (c.network !== "bridge" ? '<div class="small dim">🕸 ' + esc(c.network) + "</div>" : "") + "</div>";
    }).join("") + "</div>";
    var nets = Object.keys(d.networks).filter(function (n) { return ["bridge", "host", "none"].indexOf(n) < 0; }), vols = Object.keys(d.volumes);
    if (nets.length || vols.length) html += '<div class="p-h">Networks & volumes</div><div class="chips">' + nets.map(function (n) { return badge("🕸 " + n); }).join("") + vols.map(function (v) { return badge("💾 " + v); }).join("") + "</div>";
    if (Object.keys(d.registry).length) html += '<div class="p-h">Pushed to registry</div><div class="chips">' + Object.keys(d.registry).map(function (k) { return badge("☁ " + k, "ok"); }).join("") + "</div>";
    return html;
  } };

  P.k8s = { title: "Kubernetes", icon: "☸️", render: function (w) {
    var k = w.k8s, html = '<div class="k-nodes">';
    k.nodes.forEach(function (n) {
      var pods = k.pods.filter(function (p) { return p.node === n.name; });
      html += '<div class="k-node' + (n.ready ? "" : " down") + (n.schedulable === false && n.role !== "control-plane" ? " cordoned" : "") + '"><div class="k-node-h">🖥 ' + esc(n.name.replace("cluster-", "")) + (n.ready ? "" : ' <span class="bad">NotReady</span>') + (n.schedulable === false && n.role !== "control-plane" ? ' <span class="warn">cordoned</span>' : "") + "</div><div class=\"k-pods\">" +
        (n.role === "control-plane" ? '<div class="k-sys">api-server · scheduler · etcd</div>' : "") +
        pods.map(function (p) { var s = k.podStatus(p), cls = p.deleting || s === "Terminating" ? "term" : s === "Running" && p.ready ? "run" : s === "Running" ? "start" : /Pending|ContainerCreating/.test(s) ? "pend" : "fail"; return '<div class="pod ' + cls + '" title="' + esc(p.name + " — " + s + (p.restarts ? " · " + p.restarts + " restarts" : "")) + '"><span>' + esc((p.labels && p.labels.app) || p.name.split("-")[0]) + "</span><small>" + esc(s === "Running" && !p.ready ? "Starting" : s) + "</small></div>"; }).join("") + "</div></div>";
    });
    var pend = k.pods.filter(function (p) { return !p.node; });
    html += "</div>";
    if (pend.length) html += '<div class="p-h">Waiting to be scheduled</div><div class="k-pods">' + pend.map(function (p) { return '<div class="pod pend"><span>' + esc(p.name.split("-")[0]) + "</span><small>Pending</small></div>"; }).join("") + "</div>";
    var deps = Object.keys(k.deployments);
    if (deps.length) html += '<div class="p-h">Deployments</div>' + deps.map(function (key) {
      var d = k.deployments[key], owned = k.owned ? k.owned(d) : [], ready = owned.filter(function (p) { return p.phase === "Running" && p.ready && !p.deleting; }).length;
      return '<div class="k-dep"><b>' + esc(d.name) + '</b> <span class="mono small">' + esc(d.tpl.image) + "</span> " + badge(ready + "/" + d.replicas + " ready", ready >= d.replicas ? "ok" : "warn") + "</div>";
    }).join("");
    var svcs = Object.keys(k.services).filter(function (s) { return !k.services[s].system; });
    if (svcs.length) html += '<div class="p-h">Services</div>' + svcs.map(function (s) { var sv = k.services[s], eps = k.pods.filter(function (p) { return sv.selector && p.phase === "Running" && p.ready && !p.deleting && Object.keys(sv.selector).every(function (l) { return p.labels && p.labels[l] === sv.selector[l]; }); }).length; return '<div class="k-dep">🔀 <b>' + esc(sv.name) + '</b> <span class="small">' + esc(sv.type) + " :" + sv.port + " → " + sv.targetPort + "</span> " + badge(eps + " endpoint" + (eps === 1 ? "" : "s"), eps ? "ok" : "bad") + "</div>"; }).join("");
    var hp = Object.keys(k.hpas || {});
    if (hp.length) html += '<div class="p-h">Autoscalers</div>' + hp.map(function (x) { var a = k.hpas[x]; return '<div class="k-dep">📈 <b>' + esc(a.target ? a.target.split("/").pop() : x) + "</b> " + (a.current != null ? a.current + "% / " : "") + a.targetPct + "% CPU, " + a.min + "–" + a.max + " pods</div>"; }).join("");
    var ev = k.events.slice(-4).reverse();
    if (ev.length) html += '<div class="p-h">Recent events</div>' + ev.map(function (e) { return '<div class="small ' + (e.type === "Warning" ? "warn" : "dim") + '">' + esc(e.reason + ": " + e.obj + " " + e.msg).slice(0, 110) + "</div>"; }).join("");
    if (!deps.length && !k.pods.length) html += empty("The cluster is empty. Create something: <code>kubectl create deployment web --image=demo/web:1.0 --replicas=3</code>");
    return html;
  } };

  P.cloud = { title: "AWS", icon: "☁️", render: function (w) {
    var c = w.cloud, html = "", m = c.monthly();
    html += '<div class="cost"><div><div class="small dim">Estimated monthly bill</div><div class="cost-n' + (m.total > 50 ? " bad" : m.total > 10 ? " warn" : "") + '">$' + m.total.toFixed(2) + '</div></div><div class="small dim">' + (c.configured ? "account 1234-5678-9012 · " + esc(c.region || "us-east-1") : '<span class="warn">not signed in — run aws configure</span>') + "</div></div>";
    var b = Object.keys(c.buckets);
    html += '<div class="p-h">S3 buckets</div>' + (b.length ? '<div class="chips">' + b.map(function (n) { var bk = c.buckets[n], cnt = Object.keys(bk.objects).length; return badge("🪣 " + n + " · " + cnt + " object" + (cnt === 1 ? "" : "s") + (bk.public ? " · PUBLIC" : ""), bk.public ? "bad" : "img"); }).join("") + "</div>" : empty("none"));
    var vpcIds = Object.keys(c.vpcs);
    html += '<div class="p-h">Networks (VPC → subnets → servers)</div>';
    html += vpcIds.map(function (v) {
      var vp = c.vpcs[v], subs = Object.keys(c.subnets).filter(function (s) { return c.subnets[s].vpc === v; });
      var loose = Object.keys(c.instances).filter(function (i) { return c.instances[i].vpc === v && subs.indexOf(c.instances[i].subnet) < 0; });
      return '<div class="vpc"><div class="vpc-h">🏢 ' + esc(vp.tags && vp.tags.Name || (vp.isDefault ? "default VPC" : v)) + ' <span class="mono small dim">' + esc(vp.cidr) + "</span></div>" + subs.map(function (s) {
        var sn = c.subnets[s], ins = Object.keys(c.instances).filter(function (i) { return c.instances[i].subnet === s; });
        return '<div class="subnet"><div class="small"><b>' + esc(sn.tags && sn.tags.Name || s.slice(0, 15)) + '</b> <span class="mono dim">' + esc(sn.cidr) + " · " + esc(sn.az) + '</span></div><div class="cards">' + ins.map(function (i) { return inst(c.instances[i]); }).join("") + "</div></div>";
      }).join("") + loose.map(function (i) { return inst(c.instances[i]); }).join("") + "</div>";
    }).join("");
    function inst(x) { var cls = x.state === "running" ? "ok" : x.state === "pending" ? "warn" : x.state === "terminated" ? "gone" : "off"; return '<div class="card ' + cls + '"><div class="card-h"><span class="dot"></span><b>' + esc(x.tags.Name || x.id.slice(0, 12)) + '</b></div><div class="small">' + esc(x.type) + " · " + esc(x.state) + '</div><div class="small mono dim">' + esc(x.publicIp || x.privateIp) + "</div></div>"; }
    var sg = Object.keys(c.sgs).filter(function (s) { return s !== "sg-0default"; });
    if (sg.length) html += '<div class="p-h">Security groups</div>' + sg.map(function (s) { var g = c.sgs[s]; return '<div class="small">🛡 <b>' + esc(g.name) + "</b> " + (g.ingress.length ? g.ingress.map(function (r) { var open = r.cidr === "0.0.0.0/0" && (r.port == 22 || r.port == 3306 || r.port == 5432); return badge(r.port + " ← " + r.cidr, open ? "bad" : ""); }).join(" ") : '<span class="dim">no inbound rules</span>') + "</div>"; }).join("");
    var u = Object.keys(c.users);
    if (u.length) html += '<div class="p-h">IAM users</div><div class="chips">' + u.map(function (n) { var pol = c.users[n].policies; return badge("👤 " + n + (pol.length ? " · " + pol.map(function (p) { return p.split("/").pop(); }).join(", ") : ""), pol.some(function (p) { return /AdministratorAccess/.test(p); }) ? "warn" : ""); }).join("") + "</div>";
    var extra = Object.keys(c.dbs).map(function (d) { return badge("🗄 RDS " + d, c.dbs[d].public ? "bad" : ""); }).concat(Object.keys(c.nats).map(function (n) { return badge("🔁 NAT " + n.slice(0, 12), "warn"); }));
    if (extra.length) html += '<div class="p-h">Other</div><div class="chips">' + extra.join("") + "</div>";
    // terraform state in cwd
    var st = DA.tfReadState ? DA.tfReadState(w, w.cwd) : null;
    if (st && st.resources.length) html += '<div class="p-h">Managed by Terraform here</div><div class="chips">' + st.resources.map(function (r) { return badge("🧱 " + r.type + "." + r.name + (r.index != null ? "[" + r.index + "]" : ""), "tf"); }).join("") + "</div>";
    if (m.items.length) html += '<div class="p-h">Where the money goes</div>' + m.items.slice().sort(function (a, b) { return b[1] - a[1]; }).slice(0, 6).map(function (i) { return '<div class="cost-row"><span>' + esc(i[0]) + "</span><b>$" + i[1].toFixed(2) + "</b></div>"; }).join("");
    return html;
  } };

  P.ci = { title: "Pipeline", icon: "🚀", render: function (w) {
    var runs = w.ci.runs;
    var html = "";
    var sk = Object.keys(w.ci.secrets);
    html += '<div class="p-sub">Secrets: ' + (sk.length ? sk.map(function (s) { return badge("🔑 " + s, "ok"); }).join(" ") : '<span class="dim">none</span>') + "</div>";
    if (!runs.length) return html + empty("No pipeline runs yet.<br>Commit a <code>.github/workflows/ci.yml</code> and <code>git push</code>.");
    runs.slice(0, 3).forEach(function (run, ri) {
      var icon = run.status !== "completed" ? "⏳" : run.conclusion === "success" ? "✅" : "❌";
      html += '<div class="run' + (ri ? " old" : "") + '"><div class="run-h">' + icon + " <b>" + esc(run.name) + '</b> <span class="small dim">#' + run.id + " · " + esc(run.branch) + " · " + esc(run.msg.slice(0, 40)) + "</span></div>";
      if (run.invalid) { html += '<div class="small bad">' + esc(run.invalid) + "</div></div>"; return; }
      if (ri) { html += "</div>"; return; }
      html += '<div class="jobs">' + run.jobs.map(function (j, ji) {
        var cls = j.status !== "completed" ? (j.status === "in_progress" ? "running" : "queued") : j.conclusion;
        return (ji && j.needs.length ? '<div class="job-arrow">→</div>' : ji ? '<div class="job-gap"></div>' : "") + '<div class="job ' + cls + '"><div class="job-h">' + esc(j.name) + "</div>" + j.steps.map(function (s, si) {
          var sc = s.status === "success" ? "ok" : s.status === "failure" ? "bad" : s.status === "skipped" ? "skip" : (j.status === "in_progress" && si === j.cursor) ? "now" : "wait";
          var ic = { ok: "✓", bad: "✗", skip: "–", now: "◐", wait: "○" }[sc];
          return '<div class="step ' + sc + '">' + ic + " " + esc(s.name.slice(0, 34)) + "</div>";
        }).join("") + "</div>";
      }).join("") + "</div></div>";
    });
    if (w.deployed) html += '<div class="p-h">Deployed</div><div class="small">' + badge("🌍 " + w.deployed.env + " @ " + String(w.deployed.sha).slice(0, 7), "ok") + "</div>";
    return html;
  } };

  P.fleet = { title: "Servers", icon: "🖧", render: function (w) {
    var f = w.fleet, html = '<div class="cards">';
    Object.keys(f.hosts).forEach(function (n) {
      var hst = f.hosts[n], pk = Object.keys(hst.packages).filter(function (p) { return p !== "python3"; }), sv = Object.keys(hst.services);
      html += '<div class="card ' + (hst.up ? "ok" : "bad") + '"><div class="card-h"><span class="dot"></span><b>' + esc(n) + '</b> <span class="small mono dim">' + esc(hst.ip) + "</span></div>" +
        '<div class="small">' + (hst.up ? esc(hst.os) : '<span class="bad">unreachable</span>') + "</div>" +
        (pk.length ? '<div class="small">📦 ' + esc(pk.join(", ")) + "</div>" : '<div class="small dim">📦 base image</div>') +
        (sv.length ? '<div class="small">' + sv.map(function (s) { return (hst.services[s].state === "started" ? "🟢 " : "⚪ ") + esc(s); }).join(" ") + "</div>" : "") +
        (Object.keys(hst.files).filter(function (x) { return !/\/$/.test(x); }).length ? '<div class="small dim">📄 ' + Object.keys(hst.files).filter(function (x) { return !/\/$/.test(x); }).length + " managed file(s)</div>" : "") + "</div>";
    });
    html += "</div>";
    var last = f.runs[f.runs.length - 1];
    if (last) {
      html += '<div class="p-h">Last playbook run' + (last.check ? " (dry run)" : "") + "</div>";
      html += Object.keys(last.recap).map(function (hn) { var r = last.recap[hn]; return '<div class="mono small"><b class="' + (r.failed || r.unreachable ? "bad" : r.changed ? "warn" : "good") + '">' + esc(DA.pad(hn, 8)) + "</b> ok=" + r.ok + " changed=" + r.changed + " failed=" + r.failed + " unreachable=" + r.unreachable + "</div>"; }).join("");
    }
    return html;
  } };

  P.metrics = { title: "Monitoring", icon: "📈", render: function (w, el, state) {
    var m = w.metrics;
    var q = (state && state.query) || m.lastQuery || "sum by (status) (rate(http_requests_total[1m]))";
    var html = '<form class="pq"><input class="mono" name="q" value="' + esc(q) + '" aria-label="PromQL query"><button class="primary sm">Graph</button></form>';
    var series = [];
    try { series = m.t > 30 ? m.range(q, 10) : []; } catch (e) { html += '<div class="small bad">' + esc(e.message) + "</div>"; }
    html += chart(series);
    var f = m.firing(), pend = Object.keys(m.alerts).length - f.length;
    html += '<div class="p-h">Alerts</div>' + (f.length ? f.map(function (a) { return '<div class="alert-fire">🔥 <b>' + esc(a.labels.alertname) + "</b> " + esc(a.annotations.summary || "") + "</div>"; }).join("") : '<div class="small good">✓ No alerts firing</div>') + (pend > 0 ? '<div class="small warn">' + pend + " pending (waiting for <code>for:</code>)</div>" : "") + (m.ruleErrors.length ? '<div class="small bad">' + esc(m.ruleErrors[0]) + "</div>" : "");
    return html;
  }, bind: function (w, el, state) {
    var form = el.querySelector("form.pq");
    if (form) form.onsubmit = function (e) { e.preventDefault(); state.query = form.q.value; w.metrics.lastQuery = form.q.value; w.changed("metrics"); };
  } };
  function chart(series) {
    if (!series.length) return '<div class="chart empty">Waiting for data… (metrics are scraped every few seconds)</div>';
    var W = 520, H = 170, pad = 34, all = [];
    series.forEach(function (s) { s.pts.forEach(function (p) { if (isFinite(p[1])) all.push(p); }); });
    if (!all.length) return '<div class="chart empty">No data points yet</div>';
    var t0 = Math.min.apply(null, all.map(function (p) { return p[0]; })), t1 = Math.max.apply(null, all.map(function (p) { return p[0]; })) || t0 + 1;
    var vmax = Math.max.apply(null, all.map(function (p) { return p[1]; })), vmin = Math.min(0, Math.min.apply(null, all.map(function (p) { return p[1]; })));
    if (vmax === vmin) vmax = vmin + 1;
    vmax *= 1.1;
    var x = function (t) { return pad + (t - t0) / ((t1 - t0) || 1) * (W - pad - 8); }, y = function (v) { return H - 18 - (v - vmin) / (vmax - vmin) * (H - 28); };
    var colors = ["#60a5fa", "#f87171", "#4ade80", "#fbbf24", "#a78bfa", "#2dd4bf", "#f472b6"];
    var svg = '<svg viewBox="0 0 ' + W + " " + H + '" class="chart" role="img" aria-label="Metric graph">';
    for (var g = 0; g <= 4; g++) { var gv = vmin + (vmax - vmin) * g / 4, gy = y(gv); svg += '<line x1="' + pad + '" x2="' + W + '" y1="' + gy + '" y2="' + gy + '" class="grid"/><text x="2" y="' + (gy + 4) + '" class="axis">' + fmtShort(gv) + "</text>"; }
    series.slice(0, 7).forEach(function (s, i) {
      var d = s.pts.filter(function (p) { return isFinite(p[1]); }).map(function (p, j) { return (j ? "L" : "M") + x(p[0]).toFixed(1) + " " + y(p[1]).toFixed(1); }).join(" ");
      svg += '<path d="' + d + '" stroke="' + colors[i % colors.length] + '" stroke-width="2" fill="none"/>';
    });
    svg += "</svg>";
    var legend = '<div class="legend">' + series.slice(0, 7).map(function (s, i) { var l = Object.keys(s.labels).filter(function (k) { return k !== "__name__"; }).map(function (k) { return k + "=" + s.labels[k]; }).join(", ") || "value"; var last = s.pts[s.pts.length - 1]; return '<span><i style="background:' + colors[i % colors.length] + '"></i>' + esc(l) + " <b>" + fmtShort(last ? last[1] : 0) + "</b></span>"; }).join("") + "</div>";
    return svg + legend;
  }
  function fmtShort(v) { if (!isFinite(v)) return String(v); var a = Math.abs(v); return a >= 1e9 ? (v / 1e9).toFixed(1) + "G" : a >= 1e6 ? (v / 1e6).toFixed(1) + "M" : a >= 1e3 ? (v / 1e3).toFixed(1) + "k" : a >= 10 ? v.toFixed(0) : a >= 1 ? v.toFixed(1) : v.toFixed(2); }
  UI.chart = chart;

  P.security = { title: "Security", icon: "🛡", render: function (w) {
    var s = w.security || { scans: [] }, html = "";
    html += '<div class="p-h">Image scans</div>' + (s.scans.length ? s.scans.slice(-6).reverse().map(function (x) { return '<div class="k-dep">🔍 <b class="mono">' + esc(x.image) + "</b> " + badge(x.critical + " critical", x.critical ? "bad" : "ok") + " " + badge(x.high + " high", x.high ? "warn" : "ok") + "</div>"; }).join("") : empty("No scans yet — try <code>trivy image nginx:1.19</code>"));
    var r = DA.gitRepoFor && DA.gitRepoFor(w);
    if (r) {
      var leaks = [];
      Object.keys(r.commits).forEach(function (id) { var t = r.commits[id].tree; Object.keys(t).forEach(function (p) { (DA.secretPatterns || []).forEach(function (sp) { if (sp[0].test(t[p]) && leaks.indexOf(p) < 0) leaks.push(p); }); }); });
      html += '<div class="p-h">Secrets in Git history</div>' + (leaks.length ? leaks.map(function (p) { return '<div class="small bad">⚠ ' + esc(p) + " contains a secret in at least one commit</div>"; }).join("") : '<div class="small good">✓ none found</div>');
    }
    var c = w.cloud, risks = [];
    Object.keys(c.sgs).forEach(function (g) { c.sgs[g].ingress.forEach(function (rr) { if (rr.cidr === "0.0.0.0/0" && [22, 3306, 5432, 3389].indexOf(+rr.port) >= 0) risks.push("Security group " + c.sgs[g].name + " opens port " + rr.port + " to the internet"); }); });
    Object.keys(c.buckets).forEach(function (b) { if (c.buckets[b].public) risks.push("Bucket " + b + " is public"); });
    Object.keys(c.users).forEach(function (u) { if (c.users[u].policies.some(function (p) { return /AdministratorAccess/.test(p); })) risks.push("IAM user " + u + " has AdministratorAccess"); });
    var az = w.azure; if (az) { Object.keys(az.nsgs).forEach(function (k) { az.nsgs[k].rules.forEach(function (rr) { if ((rr.src === "*" || rr.src === "Internet" || rr.src === "0.0.0.0/0") && rr.access === "Allow" && /^(22|3389|3306|5432|1433)$/.test(rr.port)) risks.push("Azure NSG " + az.nsgs[k].name + " opens port " + rr.port + " to the internet"); }); }); Object.keys(az.vms).forEach(function (k) { if (az.vms[k].power === "VM stopped") risks.push("Azure VM " + az.vms[k].name + " is stopped but NOT deallocated — still billed"); }); }
    var gc = w.gcp; if (gc) { Object.keys(gc.projects).forEach(function (p) { var pr = gc.projects[p]; Object.keys(pr.firewalls).forEach(function (k) { var r = pr.firewalls[k]; if (!r.disabled && r.src.indexOf("0.0.0.0/0") >= 0 && r.allow.some(function (a) { return /^tcp:(22|3389|3306|5432)$/.test(a); })) risks.push("GCP firewall " + k + " (" + p + ") opens " + r.allow.join(",") + " to the internet"); }); Object.keys(pr.sas).forEach(function (e) { if (pr.sas[e].keys.length) risks.push("GCP service account " + pr.sas[e].name + " has " + pr.sas[e].keys.length + " long-lived key file(s)"); }); }); Object.keys(gc.buckets).forEach(function (b) { if (gc.buckets[b].public) risks.push("GCS bucket gs://" + b + " is public"); }); }
    if (risks.length) html += '<div class="p-h">Cloud risks</div>' + risks.map(function (x) { return '<div class="small warn">⚠ ' + esc(x) + "</div>"; }).join("");
    return html;
  } };

  function costBlock(m, who) {
    return '<div class="cost"><div><div class="small dim">Estimated monthly bill</div><div class="cost-n' + (m.total > 50 ? " bad" : m.total > 10 ? " warn" : "") + '">$' + m.total.toFixed(2) + '</div></div><div class="small dim">' + who + "</div></div>";
  }
  function costRows(m) { return m.items.length ? '<div class="p-h">Where the money goes</div>' + m.items.slice().sort(function (a, b) { return b[1] - a[1]; }).slice(0, 6).map(function (i) { return '<div class="cost-row"><span>' + esc(i[0]) + "</span><b>$" + i[1].toFixed(2) + "</b></div>"; }).join("") : ""; }
  P.azure = { title: "Azure", icon: "🔷", render: function (w) {
    var az = w.azure, html = "", m = az.monthly(), sub = az.sub();
    html += costBlock(m, az.loggedIn ? "subscription " + esc(sub.name) : '<span class="warn">not signed in — run az login</span>');
    var groups = Object.keys(az.groups).map(function (k) { return az.groups[k]; }).filter(function (g) { return az.inSub(g); });
    function inG(coll, g) { return Object.keys(coll).map(function (k) { return coll[k]; }).filter(function (r) { return az.inSub(r) && r.group.toLowerCase() === g.name.toLowerCase(); }); }
    if (!groups.length) html += empty(az.loggedIn ? "No resource groups yet. Everything in Azure lives in one: <code>az group create -n rg-demo -l eastus</code>" : "Sign in first: <code>az login</code>");
    groups.forEach(function (g) {
      html += '<div class="vpc"><div class="vpc-h">📦 ' + esc(g.name) + ' <span class="mono small dim">' + esc(g.location) + "</span></div>";
      var vms = inG(az.vms, g);
      if (vms.length) html += '<div class="cards">' + vms.map(function (v) { var cls = v.power === "VM running" ? "ok" : v.power === "VM deallocated" ? "gone" : v.power === "VM stopped" ? "bad" : "warn"; return '<div class="card ' + cls + '"><div class="card-h"><span class="dot"></span><b>' + esc(v.name) + '</b></div><div class="small">' + esc(v.size) + '</div><div class="small">' + esc(v.power.replace("VM ", "")) + (v.power === "VM stopped" ? ' <span class="bad">· still billed!</span>' : "") + '</div><div class="small mono dim">' + esc(v.power === "VM deallocated" ? v.ip : (v.pip || v.ip)) + "</div></div>"; }).join("") + "</div>";
      inG(az.nsgs, g).forEach(function (n) { html += '<div class="small">🛡 <b>' + esc(n.name) + "</b> " + (n.rules.length ? n.rules.slice().sort(function (a, b) { return a.priority - b.priority; }).map(function (r) { var open = (r.src === "*" || r.src === "Internet" || r.src === "0.0.0.0/0") && /^(22|3389|3306|5432|1433)$/.test(r.port); return badge(r.priority + " " + r.access + " " + r.port + " ← " + r.src, open ? "bad" : r.access === "Deny" ? "warn" : ""); }).join(" ") : '<span class="dim">no custom rules</span>') + "</div>"; });
      inG(az.vnets, g).forEach(function (v) { html += '<div class="small">🕸 <b>' + esc(v.name) + '</b> <span class="mono dim">' + esc(v.prefix) + "</span> " + v.subnets.map(function (sn) { return badge(sn.name + " " + sn.prefix, ""); }).join(" ") + "</div>"; });
      var chips = inG(az.sas, g).map(function (sa) { var n = 0; Object.keys(sa.containers).forEach(function (c) { n += Object.keys(sa.containers[c].blobs).length; }); return badge("🗄 " + sa.name + " · " + Object.keys(sa.containers).length + " containers · " + n + " blobs", sa.publicAccess ? "warn" : "img"); })
        .concat(inG(az.kvs, g).map(function (k) { return badge("🔑 " + k.name + " · " + Object.keys(k.secrets).length + " secrets", "tf"); }))
        .concat(inG(az.aks, g).map(function (a) { return badge("☸ AKS " + a.name + " · " + a.nodeCount + " nodes", "img"); }));
      if (chips.length) html += '<div class="chips">' + chips.join("") + "</div>";
      if (!vms.length && !chips.length && !inG(az.nsgs, g).length && !inG(az.vnets, g).length) html += '<div class="small dim">empty group</div>';
      html += "</div>";
    });
    if (az.roles.length) html += '<div class="p-h">Role assignments (RBAC)</div>' + az.roles.map(function (r) { return '<div class="small">👤 ' + esc(r.principal.split("@")[0]) + " → <b>" + esc(r.role) + '</b> <span class="dim mono">' + esc(r.scope.replace(/^\/subscriptions\/[^/]+/, "").replace(/\/providers\/Microsoft\.\w+\//, "/") || "/ (subscription)") + "</span></div>"; }).join("");
    return html + costRows(m);
  } };
  P.gcp = { title: "Google Cloud", icon: "🟦", render: function (w) {
    var g = w.gcp, html = "", m = g.monthly(), pr = g.proj();
    html += costBlock(m, g.account ? (g.cfg.project ? "project " + esc(g.cfg.project) + (g.cfg.zone ? " · " + esc(g.cfg.zone) : "") : '<span class="warn">no project — gcloud config set project …</span>') : '<span class="warn">not signed in — run gcloud auth login</span>');
    if (!pr) return html + empty(g.account ? "Pick a project: <code>gcloud projects list</code> then <code>gcloud config set project academy-dev-4821</code>" : "Sign in first: <code>gcloud auth login</code>");
    html += '<div class="p-h">Enabled APIs</div><div class="chips">' + Object.keys(pr.apis).sort().map(function (a) { return badge(a.replace(".googleapis.com", ""), /compute|container|run/.test(a) ? "ok" : ""); }).join("") + "</div>";
    var inst = Object.keys(pr.instances).map(function (k) { return pr.instances[k]; });
    html += '<div class="p-h">Compute Engine VMs</div>' + (inst.length ? '<div class="cards">' + inst.map(function (i) { var cls = i.status === "RUNNING" ? "ok" : i.status === "TERMINATED" ? "gone" : "warn"; return '<div class="card ' + cls + '"><div class="card-h"><span class="dot"></span><b>' + esc(i.name) + '</b></div><div class="small">' + esc(i.mt) + " · " + esc(i.zone) + '</div><div class="small">' + esc(i.status) + (i.web ? " · " + esc(i.web) : "") + '</div><div class="small mono dim">' + esc(i.status === "RUNNING" && i.extIp ? i.extIp : i.ip) + "</div>" + (i.tags.length ? '<div class="small dim">tags: ' + esc(i.tags.join(", ")) + "</div>" : "") + "</div>"; }).join("") + "</div>" : empty("none"));
    var fw = Object.keys(pr.firewalls).sort().map(function (k) { return pr.firewalls[k]; });
    html += '<div class="p-h">Firewall rules (network default)</div>' + fw.map(function (r) { var open = r.src.indexOf("0.0.0.0/0") >= 0 && r.allow.some(function (a) { return /^tcp:(22|3389|3306|5432)$/.test(a); }); return '<div class="small">' + (r.disabled ? "⏸ " : "🧱 ") + "<b>" + esc(r.name) + "</b> " + badge(r.allow.join(",") + " ← " + r.src.join(","), open ? "bad" : "") + (r.tags.length ? ' <span class="dim">→ tag ' + esc(r.tags.join(",")) + "</span>" : ' <span class="dim">→ all VMs</span>') + "</div>"; }).join("");
    var bks = Object.keys(g.buckets).filter(function (b) { return g.buckets[b].project === g.cfg.project; });
    if (bks.length) html += '<div class="p-h">Cloud Storage</div><div class="chips">' + bks.map(function (b) { var x = g.buckets[b], n = Object.keys(x.objects).length; return badge("🪣 gs://" + b + " · " + n + " object" + (n === 1 ? "" : "s") + (x.public ? " · PUBLIC" : x.pap === "enforced" ? " · locked" : ""), x.public ? "bad" : "img"); }).join("") + "</div>";
    var runs = Object.keys(pr.runs);
    if (runs.length) html += '<div class="p-h">Cloud Run</div>' + runs.map(function (k) { var s = pr.runs[k]; return '<div class="k-dep">🏃 <b>' + esc(k) + '</b> <span class="small mono">' + esc(s.image.split("/").pop()) + "</span> " + badge("rev " + s.rev, "ok") + " " + badge(s.public ? "public" : "private (IAM)", s.public ? "warn" : "") + '<div class="small mono dim">' + esc(s.url) + "</div></div>"; }).join("");
    var cls = Object.keys(pr.clusters);
    if (cls.length) html += '<div class="p-h">GKE clusters</div><div class="chips">' + cls.map(function (k) { var c = pr.clusters[k]; return badge("☸ " + k + " · " + (c.autopilot ? "Autopilot" : c.nodes + " × " + c.mt) + " · " + c.loc, "img"); }).join("") + "</div>";
    var sas = Object.keys(pr.sas);
    var iam = pr.iam.filter(function (b) { return b.role !== "roles/owner" || b.members.length > 1; });
    if (sas.length || iam.length) html += '<div class="p-h">IAM</div>' + sas.map(function (e) { var sa = pr.sas[e]; return '<div class="small">🤖 <b>' + esc(sa.name) + "</b>" + (sa.keys.length ? ' <span class="warn">· ' + sa.keys.length + " key file" + (sa.keys.length > 1 ? "s" : "") + "</span>" : "") + (sa.disabled ? ' <span class="dim">disabled</span>' : "") + "</div>"; }).join("") + iam.map(function (b) { return '<div class="small">🔐 <b>' + esc(b.role) + '</b> <span class="dim">' + esc(b.members.map(function (x) { return x.split("@")[0]; }).join(", ")) + "</span></div>"; }).join("");
    return html + costRows(m);
  } };
  P.python = { title: "Python", icon: "🐍", render: function (w) {
    var st = w.py || {}, html = "", venv = w.env.VIRTUAL_ENV && st.venvs && st.venvs[w.env.VIRTUAL_ENV] ? w.env.VIRTUAL_ENV : null;
    html += '<div class="p-h">Environment</div><div class="small">🐍 Python 3.12.3 · ' + (venv ? 'virtualenv <b class="good">' + esc(venv.replace(w.env.HOME, "~")) + "</b> (active)" : '<span class="dim">system interpreter (no venv active)</span>') + "</div>";
    var venvs = Object.keys(st.venvs || {});
    if (venvs.length) {
      html += '<div class="p-h">Virtual environments</div>' + venvs.map(function (v) { var pk = Object.keys(st.venvs[v].pkgs || {}); return '<div class="k-dep">📦 <b class="mono">' + esc(v.replace(w.env.HOME, "~")) + "</b>" + (v === venv ? " " + badge("active", "ok") : "") + '<div class="chips">' + (pk.length ? pk.sort().map(function (p) { return badge(p + " " + st.venvs[v].pkgs[p], "img"); }).join("") : '<span class="small dim">no packages yet — pip install …</span>') + "</div></div>"; }).join("");
    } else html += empty("No virtual environment yet: <code>python3 -m venv .venv &amp;&amp; source .venv/bin/activate</code>");
    var t = st.lastTests;
    if (t) html += '<div class="p-h">Last pytest run</div><div class="k-dep">' + badge(t.passed + " passed", t.passed ? "ok" : "") + " " + badge(t.failed + " failed", t.failed ? "bad" : "ok") + (t.skipped ? " " + badge(t.skipped + " skipped", "warn") : "") + (t.failedNames && t.failedNames.length ? '<div class="small bad mono">' + t.failedNames.slice(0, 4).map(esc).join("<br>") + "</div>" : "") + "</div>";
    if (st.last) html += '<div class="p-h">Last script</div><div class="small mono">' + esc(st.last.file) + " → exit " + badge(String(st.last.code), st.last.code ? "bad" : "ok") + "</div>";
    var py = [];
    (function walk(dir, depth) { if (depth > 2) return; (w.fs.list(dir) || []).forEach(function (n) { var p = dir + "/" + n, node = w.fs.get(p); if (!node || /^\./.test(n) || n === "__pycache__") return; if (node.type === "dir") walk(p, depth + 1); else if (/\.py$/.test(n)) py.push(p); }); })(w.env.HOME, 0);
    if (py.length) html += '<div class="p-h">Python files</div><div class="chips">' + py.slice(0, 14).map(function (p) { return badge("📄 " + p.replace(w.env.HOME + "/", ""), /test_/.test(p) ? "tf" : ""); }).join("") + "</div>";
    return html;
  } };

  /* Panel host with tabs; re-renders on world changes (throttled). */
  function PanelHost(world, names, primary) {
    var self = this;
    this.w = world;
    this.names = names;
    this.cur = primary || names[0];
    this.state = {};
    this.el = h("div", { "class": "panel" });
    this.tabs = h("div", { "class": "ptabs", role: "tablist" });
    this.body = h("div", { "class": "pbody", role: "tabpanel", tabindex: "0", "aria-label": "Live picture of the system" });
    this.el.appendChild(this.tabs);
    this.el.appendChild(this.body);
    this.renderTabs();
    this.dirty = true;
    this.off = world.on(function (ev) { if (ev.type === "change" || ev.type === "tick") self.schedule(ev.type === "tick"); });
    this.render();
  }
  PanelHost.prototype.renderTabs = function () {
    var self = this;
    this.tabs.textContent = "";
    this.names.forEach(function (n) {
      var p = P[n];
      self.tabs.appendChild(h("button", { "class": "ptab" + (n === self.cur ? " on" : ""), role: "tab", "aria-selected": n === self.cur ? "true" : "false", onclick: function () { self.cur = n; self.renderTabs(); self.render(); } }, [h("span", { "aria-hidden": "true", text: p.icon + " " }), p.title]));
    });
  };
  PanelHost.prototype.schedule = function (isTick) {
    var self = this;
    if (this.pending) return;
    // ticks re-render at most ~1/s; real changes right away
    this.pending = true;
    (isTick ? function (f) { setTimeout(f, 250); } : requestAnimationFrame)(function () { self.pending = false; self.render(); });
  };
  PanelHost.prototype.render = function () {
    var p = P[this.cur], st = this.state[this.cur] = this.state[this.cur] || {};
    var active = document.activeElement && this.body.contains(document.activeElement);
    if (active && this.cur === "metrics") return; // don't clobber typing
    var html;
    try { html = p.render(this.w, this.body, st); } catch (e) { html = '<div class="bad small">Panel error: ' + esc(e.message) + "</div>"; if (window.console) console.error(e); }
    if (html !== this.last) { this.body.innerHTML = html; this.last = html; if (p.bind) p.bind(this.w, this.body, st); }
  };
  PanelHost.prototype.destroy = function () { if (this.off) this.off(); };
  UI.PanelHost = PanelHost;
})();
