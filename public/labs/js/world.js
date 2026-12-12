/* The simulated machine: filesystem, environment, shell parser and runner.
   Every simulator (git, docker, kubectl, terraform, aws, ...) hangs off a World. */
(function () {
  "use strict";
  var DA = window.DA;

  /* ------------------------------------------------------------ Filesystem */
  function FS(world) { this.world = world; this.root = dir("root", 493); }
  function dir(owner, mode) { return { type: "dir", children: {}, owner: owner || "root", mode: mode == null ? 493 : mode, mtime: Date.now() }; }
  function file(content, owner, mode) { return { type: "file", content: content || "", owner: owner || "root", mode: mode == null ? 420 : mode, mtime: Date.now() }; }
  FS.prototype.norm = function (p, cwd) {
    var home = this.world ? this.world.env.HOME : "/home/student";
    if (p === "~" || p.indexOf("~/") === 0) p = home + p.slice(1);
    if (p[0] !== "/") p = (cwd || "/") + "/" + p;
    var parts = [], segs = p.split("/");
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (!s || s === ".") continue;
      if (s === "..") parts.pop(); else parts.push(s);
    }
    return "/" + parts.join("/");
  };
  FS.prototype.get = function (abs) {
    if (abs === "/") return this.root;
    var segs = abs.split("/").filter(Boolean), n = this.root;
    for (var i = 0; i < segs.length; i++) {
      if (!n || n.type !== "dir") return null;
      n = n.children[segs[i]];
    }
    return n || null;
  };
  FS.prototype.parent = function (abs) {
    var i = abs.lastIndexOf("/");
    return { dir: this.get(abs.slice(0, i) || "/"), name: abs.slice(i + 1) };
  };
  FS.prototype.mkdirp = function (abs, owner) {
    var segs = abs.split("/").filter(Boolean), n = this.root;
    for (var i = 0; i < segs.length; i++) {
      var c = n.children[segs[i]];
      if (!c) { c = n.children[segs[i]] = dir(owner || n.owner); }
      if (c.type !== "dir") return null;
      n = c;
    }
    return n;
  };
  FS.prototype.write = function (abs, content, opts) {
    opts = opts || {};
    var p = this.parent(abs);
    if (!p.dir) { this.mkdirp(abs.slice(0, abs.lastIndexOf("/")) || "/", opts.owner); p = this.parent(abs); }
    var ex = p.dir.children[p.name];
    if (ex && ex.type === "dir") return false;
    if (ex) {
      ex.content = opts.append ? ex.content + content : content;
      ex.mtime = Date.now();
      if (opts.size != null) ex.size = opts.size; else delete ex.size;
    } else {
      ex = p.dir.children[p.name] = file(content, opts.owner || (this.world ? this.world.user : "root"), opts.mode);
      if (opts.size != null) ex.size = opts.size;
    }
    if (this.world) this.world.changed("fs");
    return true;
  };
  FS.prototype.read = function (abs) { var n = this.get(abs); return n && n.type === "file" ? n.content : null; };
  FS.prototype.exists = function (abs) { return !!this.get(abs); };
  FS.prototype.remove = function (abs) {
    var p = this.parent(abs);
    if (!p.dir || !p.dir.children[p.name]) return false;
    delete p.dir.children[p.name];
    if (this.world) this.world.changed("fs");
    return true;
  };
  FS.prototype.list = function (abs) {
    var n = this.get(abs);
    return n && n.type === "dir" ? Object.keys(n.children).sort() : [];
  };
  FS.prototype.size = function (node) {
    if (!node) return 0;
    if (node.type === "file") return node.size != null ? node.size : node.content.length;
    var t = 4096;
    for (var k in node.children) t += this.size(node.children[k]);
    return t;
  };
  /* All file paths under a dir (relative), used by git and docker build. */
  FS.prototype.walk = function (abs, skip) {
    var out = [], self = this;
    (function rec(path, rel) {
      var n = self.get(path);
      if (!n) return;
      if (n.type === "file") { out.push(rel); return; }
      Object.keys(n.children).sort().forEach(function (k) {
        if (skip && skip(k, rel ? rel + "/" + k : k)) return;
        rec(path === "/" ? "/" + k : path + "/" + k, rel ? rel + "/" + k : k);
      });
    })(abs, "");
    return out;
  };
  FS.prototype.clone = function (node) { return JSON.parse(JSON.stringify(node)); };
  DA.FS = FS;

  /* ---------------------------------------------------------------- World */
  function World(opts) {
    opts = opts || {};
    DA.emitter(this);
    this.user = "student";
    this.host = opts.host || "devbox";
    this.env = { HOME: "/home/student", USER: "student", SHELL: "/bin/bash", PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "en_US.UTF-8" };
    this.fs = new FS(this);
    this.cwd = this.env.HOME;
    this.history = [];
    this.ticks = 0;
    this.pending = null;
    this.services = {};
    this.packages = { bash: "5.2", coreutils: "9.4", curl: "8.5", git: "2.43", openssh: "9.6" };
    this.procs = [];
    this.disk = { total: 20 * 1024 * 1024 * 1024, base: 6.2 * 1024 * 1024 * 1024 };
    this.mem = { total: 4096, used: 1180 };
    this.log = [];        // every command run, for checks
    this.ports = {};      // extra listeners: { 8080: {by:'port-forward', target:...} }
    this.seedFs();
    this.pid = 1000;
    var self = this;
    Object.keys(DA.sims).forEach(function (k) {
      if (DA.sims[k].create) self[k] = DA.sims[k].create(self);
    });
  }
  World.prototype.seedFs = function () {
    var fs = this.fs;
    ["/bin", "/usr/bin", "/usr/local/bin", "/tmp", "/var/log", "/var/www/html", "/etc", "/opt", "/srv"].forEach(function (d) { fs.mkdirp(d); });
    fs.get("/tmp").mode = 1023;
    fs.mkdirp("/home/student", "student");
    fs.get("/home").owner = "root";
    fs.write("/etc/hostname", this.host + "\n", { owner: "root" });
    fs.write("/etc/hosts", "127.0.0.1   localhost\n127.0.1.1   " + this.host + "\n", { owner: "root" });
    fs.write("/etc/resolv.conf", "nameserver 1.1.1.1\n", { owner: "root" });
    fs.write("/etc/os-release", 'NAME="Ubuntu"\nVERSION="24.04 LTS (Noble Numbat)"\nID=ubuntu\n', { owner: "root" });
    fs.write("/etc/passwd", "root:x:0:0:root:/root:/bin/bash\nstudent:x:1000:1000:Student:/home/student:/bin/bash\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\n", { owner: "root" });
    fs.write("/etc/shadow", "root:*:19700:0:99999:7:::\nstudent:$y$j9T$secret:19700:0:99999:7:::\n", { owner: "root", mode: 416 });
    fs.write("/var/log/syslog", "Dec 11 09:00:01 devbox systemd[1]: Started Daily apt download activities.\nDec 11 09:05:12 devbox CRON[812]: (root) CMD (run-parts /etc/cron.hourly)\n", { owner: "root", mode: 416 });
    fs.write("/home/student/.bashrc", "# ~/.bashrc\nalias ll='ls -la'\n", { owner: "student" });
    fs.write("/home/student/notes.txt", "Welcome to your practice machine!\nNothing you do here can break a real computer.\n", { owner: "student" });
  };
  World.prototype.changed = function (kind) {
    var self = this;
    if (this._batch) { this._batchKinds[kind] = true; return; }
    this.emit({ type: "change", kind: kind });
    void self;
  };
  World.prototype.tick = function (n) {
    n = n || 1;
    for (var i = 0; i < n; i++) {
      this.ticks++;
      var self = this;
      Object.keys(DA.sims).forEach(function (k) {
        if (self[k] && self[k].tick) self[k].tick();
      });
    }
    this.emit({ type: "tick" });
  };
  World.prototype.prompt = function () {
    var p = this.cwd === this.env.HOME ? "~" : this.cwd.indexOf(this.env.HOME + "/") === 0 ? "~" + this.cwd.slice(this.env.HOME.length) : this.cwd;
    if (this.pending) { var pp = this.pending.prompt; return typeof pp === "string" ? [[pp, ""]] : pp || [["> ", ""]]; }
    return [[this.user + "@" + this.host, "ok"], [":", ""], [p, "info"], [this.user === "root" ? "# " : "$ ", ""]];
  };
  World.prototype.abs = function (p) { return this.fs.norm(p, this.cwd); };

  /* ----------------------------------------------------------- Tokenizer */
  /* Find the end of a $( ... ) starting at i (pointing at "$"). Returns index of ")". */
  function substEnd(line, i) {
    var depth = 0, q = null;
    for (var j = i + 1; j < line.length; j++) {
      var c = line[j];
      if (q) { if (c === q) q = null; else if (c === "\\" && q === '"') j++; continue; }
      if (c === "'" || c === '"') { q = c; continue; }
      if (c === "(") depth++;
      else if (c === ")") { depth--; if (depth === 0) return j; }
    }
    return -1;
  }
  function tokenize(line, env, sub) {
    var toks = [], cur = null, i = 0, q = null;
    function substitute(quoted) {
      var end = substEnd(line, i);
      if (end < 0) throw new Error("unexpected end of line: missing closing )");
      var inner = line.slice(i + 2, end);
      var out = sub ? sub(inner) : "";
      out = out.replace(/\n+$/, "");
      if (!quoted) out = out.replace(/\s+/g, " ").trim();
      i = end + 1;
      return out;
    }
    function push() { if (cur !== null) { toks.push(cur); cur = null; } }
    function ensure() { if (cur === null) cur = { v: "", quoted: false, glob: false }; }
    function expand(name) { return env[name] != null ? String(env[name]) : ""; }
    /* ${#VAR} (length), ${VAR:-default}, ${VAR-default}, ${VAR:+alt} */
    function braced(str) {
      var m = /^\$\{(#?)([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+=])([^}]*))?\}/.exec(str);
      if (!m) return null;
      var val = env[m[2]], set = val != null, nonEmpty = set && String(val) !== "";
      if (m[1]) return { v: String(set ? String(val).length : 0), n: m[0].length };
      var op = m[3], alt = m[4] || "", out = set ? String(val) : "";
      if (op === ":-" && !nonEmpty) out = alt; else if (op === "-" && !set) out = alt;
      else if (op === ":=" && !nonEmpty) { env[m[2]] = alt; out = alt; } else if (op === "=" && !set) { env[m[2]] = alt; out = alt; }
      else if (op === ":+") out = nonEmpty ? alt : ""; else if (op === "+") out = set ? alt : "";
      return { v: out, n: m[0].length };
    }
    while (i < line.length) {
      var c = line[i];
      if (q === "'") {
        if (c === "'") { q = null; } else cur.v += c;
        i++; continue;
      }
      if (q === '"') {
        if (c === '"') { q = null; i++; continue; }
        if (c === "\\" && i + 1 < line.length && /["\\$`]/.test(line[i + 1])) { cur.v += line[i + 1]; i += 2; continue; }
        if (c === "$" && line[i + 1] === "(") { cur.v += substitute(true); continue; }
        if (c === "$" && line[i + 1] === "{") { var bq = braced(line.slice(i)); if (bq) { cur.v += bq.v; i += bq.n; continue; } }
        if (c === "$") {
          var m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*|[0-9#?])\}?/.exec(line.slice(i));
          if (m && !(m[0].indexOf("{") > 0 && m[0][m[0].length - 1] !== "}")) { cur.v += expand(m[1]); i += m[0].length; continue; }
        }
        cur.v += c; i++; continue;
      }
      if (c === " " || c === "\t") { push(); i++; continue; }
      if (c === "'" || c === '"') { ensure(); cur.quoted = true; q = c; i++; continue; }
      if (c === "\\" && i + 1 < line.length) { ensure(); cur.v += line[i + 1]; cur.quoted = true; i += 2; continue; }
      if (c === "#" && cur === null) break;
      var two = line.slice(i, i + 2);
      if (two === "&&" || two === "||" || two === ">>" || two === "2>") {
        push();
        if (two === "2>") {
          if (line.slice(i, i + 4) === "2>&1") { toks.push({ op: "2>&1" }); i += 4; continue; }
          toks.push({ op: "2>" }); i += 2; continue;
        }
        toks.push({ op: two }); i += 2; continue;
      }
      if (c === "|" || c === ";" || c === ">" || c === "<" || c === "&") { push(); toks.push({ op: c }); i++; continue; }
      if (c === "$" && line[i + 1] === "(") { ensure(); cur.v += substitute(false); continue; }
      if (c === "$" && line[i + 1] === "{") { var bb = braced(line.slice(i)); if (bb) { ensure(); cur.v += bb.v; i += bb.n; continue; } }
      if (c === "$") {
        var mm = /^\$\{?([A-Za-z_][A-Za-z0-9_]*|[0-9#?])\}?/.exec(line.slice(i));
        if (mm) { ensure(); cur.v += expand(mm[1]); i += mm[0].length; continue; }
      }
      ensure();
      if (c === "*" || c === "?") cur.glob = true;
      cur.v += c; i++;
    }
    if (q) throw new Error("unexpected end of line: missing closing " + q);
    push();
    return toks;
  }

  function splitChain(line) {
    var out = [], cur = "", q = null, then = null;
    for (var i = 0; i < line.length; i++) {
      var c = line[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === "\\" && q === '"' && i + 1 < line.length) { cur += line[++i]; } continue; }
      if (c === "\\" && i + 1 < line.length) { cur += c + line[++i]; continue; }
      if (c === "'" || c === '"') { q = c; cur += c; continue; }
      if (c === "$" && line[i + 1] === "(") { var e = substEnd(line, i); if (e > 0) { cur += line.slice(i, e + 1); i = e; continue; } }
      var two = line.slice(i, i + 2);
      if (two === "&&" || two === "||") { out.push({ text: cur, then: then }); then = two; cur = ""; i++; continue; }
      if (c === ";") { out.push({ text: cur, then: then }); then = ";"; cur = ""; continue; }
      cur += c;
    }
    if (q) throw new Error("unexpected end of line: missing closing " + q);
    out.push({ text: cur, then: then });
    return out;
  }

  /* Expand ~ and globs against the virtual filesystem. */
  World.prototype.expandArgs = function (toks) {
    var self = this, out = [];
    toks.forEach(function (t) {
      var v = t.v;
      if (!t.quoted && (v === "~" || v.indexOf("~/") === 0)) v = self.env.HOME + v.slice(1);
      if (t.glob && !t.quoted) {
        var slash = v.lastIndexOf("/");
        var dirPart = slash >= 0 ? v.slice(0, slash + 1) : "";
        var pat = v.slice(slash + 1);
        var base = self.abs(dirPart || ".");
        var re = DA.globRe(pat);
        var hits = self.fs.list(base).filter(function (n) { return re.test(n) && (n[0] !== "." || pat[0] === "."); });
        if (hits.length) { hits.forEach(function (h) { out.push(dirPart + h); }); return; }
      }
      out.push(v);
    });
    return out;
  };

  /* --------------------------------------------------------------- Runner
     Output is a list of lines; each line is a list of [text, cls] segments. */
  function Ctx(world, stdin) {
    this.world = world;
    this.stdin = stdin;
    this.lines = [];
    this.errs = [];
  }
  Ctx.prototype.out = function (x, cls) {
    var self = this;
    if (Array.isArray(x)) {
      // A line is [[text, cls], ...]; a list of lines is [line, line]; or plain strings.
      if (x.length && Array.isArray(x[0]) && typeof x[0][0] === "string") { self.lines.push(x); return; }
      x.forEach(function (l) { self.out(l, cls); });
      return;
    }
    String(x).split("\n").forEach(function (l) { self.lines.push([[l, cls || ""]]); });
  };
  Ctx.prototype.err = function (x) {
    var self = this;
    String(x).split("\n").forEach(function (l) { self.errs.push([[l, "err"]]); });
  };
  Ctx.prototype.text = function () {
    return this.lines.map(function (l) { return l.map(function (s) { return s[0]; }).join(""); }).join("\n");
  };
  DA.Ctx = Ctx;

  World.prototype.run = function (line, opts) {
    opts = opts || {};
    var result = { lines: [], code: 0 };
    var self = this;
    if (this.pending) {
      var p = this.pending;
      this.pending = null;
      var pctx = new Ctx(this, "");
      try { p.fn(line, pctx); } catch (e) { pctx.err(e.message); }
      result.lines = pctx.lines.concat(pctx.errs);
      this.changed("cmd");
      return result;
    }
    var trimmed = line.trim();
    if (!trimmed) return result;
    if (!opts.noHistory) this.history.push(trimmed);
    // Split into && / || / ; links first, so each link expands $VARS when it runs.
    var chain;
    try { chain = splitChain(trimmed); }
    catch (e) { result.lines.push([["bash: " + e.message, "err"]]); result.code = 2; return result; }
    var code = 0;
    for (var c = 0; c < chain.length; c++) {
      var link = chain[c];
      if (!link.text.trim()) continue;
      if (link.then === "&&" && code !== 0) continue;
      if (link.then === "||" && code === 0) continue;
      var toks;
      try { toks = tokenize(link.text, this.env, function (inner) { return self.capture(inner, result.lines); }); }
      catch (e) { result.lines.push([["bash: " + e.message, "err"]]); code = 2; continue; }
      if (!toks.length) continue;
      code = this.runPipeline(toks, result.lines);
      if (this._clear) { result.clear = true; this._clear = false; }
      if (this._editor) { result.openEditor = this._editor; this._editor = null; }
    }
    result.code = code;
    this.env["?"] = String(code);
    this.log.push({ line: trimmed, code: code, tick: this.ticks });
    this.changed("cmd");
    return result;
  };

  /* $( ... ): run a nested command line, return its stdout; stderr goes to the terminal. */
  World.prototype.capture = function (inner, sink) {
    if ((this._depth || 0) > 4) return "";
    this._depth = (this._depth || 0) + 1;
    var lines = [], code = 0, self = this;
    try {
      splitChain(inner.trim()).forEach(function (link) {
        if (!link.text.trim()) return;
        if (link.then === "&&" && code !== 0) return;
        if (link.then === "||" && code === 0) return;
        var toks = tokenize(link.text, self.env, function (x) { return self.capture(x, sink); });
        if (toks.length) code = self.runPipeline(toks, lines);
      });
    } finally { this._depth--; }
    var out = [];
    lines.forEach(function (l) { if (l.length && l.every(function (s) { return s[1] === "err"; })) sink.push(l); else out.push(l.map(function (s) { return s[0]; }).join("")); });
    this.env["?"] = String(code);
    return out.join("\n");
  };

  World.prototype.runPipeline = function (toks, sink) {
    var stages = [[]];
    toks.forEach(function (t) { if (t.op === "|") stages.push([]); else stages[stages.length - 1].push(t); });
    var stdin = "", code = 0, self = this;
    for (var s = 0; s < stages.length; s++) {
      var st = stages[s], words = [], redirect = null, append = false, errTo = null, inFile = null, background = false;
      for (var k = 0; k < st.length; k++) {
        var t = st[k];
        if (t.op === ">" || t.op === ">>") {
          var target = st[k + 1];
          if (!target || target.op) { sink.push([["bash: syntax error near unexpected token `newline'", "err"]]); return 2; }
          redirect = target.v; append = t.op === ">>"; k++;
        } else if (t.op === "2>") { errTo = st[k + 1] && st[k + 1].v; k++; }
        else if (t.op === "2>&1") { errTo = "&1"; }
        else if (t.op === "<") { inFile = st[k + 1] && st[k + 1].v; k++; }
        else if (t.op === "&") { background = true; }
        else words.push(t);
      }
      var args = this.expandArgs(words);
      // VAR=value assignments
      while (args.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0]) && !(words[0] && words[0].quoted && words[0].v.indexOf("=") < 0)) {
        var a = args.shift(), eq = a.indexOf("=");
        if (!args.length) { this.env[a.slice(0, eq)] = a.slice(eq + 1); }
      }
      if (!args.length) continue;
      if (inFile) {
        var ip = this.abs(inFile), ic = this.fs.read(ip);
        if (ic == null) { sink.push([["bash: " + inFile + ": No such file or directory", "err"]]); return 1; }
        stdin = ic;
      }
      var ctx = new Ctx(this, s > 0 ? stdin : (inFile ? stdin : null));
      ctx.piped = s < stages.length - 1 || !!redirect;
      ctx.errRedirected = !!errTo;
      code = this.exec(args, ctx);
      if (ctx.clear) this._clear = true;
      if (ctx.openEditor) this._editor = ctx.openEditor;
      if (background) ctx.out("[1] " + (this.pid += 7));
      if (redirect) {
        var rp = this.abs(redirect);
        var node = this.fs.get(rp);
        if (node && node.type === "dir") { sink.push([["bash: " + redirect + ": Is a directory", "err"]]); return 1; }
        var par = this.fs.parent(rp);
        if (!par.dir) { sink.push([["bash: " + redirect + ": No such file or directory", "err"]]); return 1; }
        if (!this.canWrite(node || par.dir)) { sink.push([["bash: " + redirect + ": Permission denied", "err"]]); return 1; }
        var txt = ctx.text();
        if (ctx.lines.length) txt += "\n";
        this.fs.write(rp, txt, { append: append });
        if (errTo === "&1") ctx.errs.length = 0;
      }
      var errs = ctx.errs;
      if (errTo && errTo !== "&1") {
        if (errTo !== "/dev/null") this.fs.write(this.abs(errTo), errs.map(function (l) { return l[0][0]; }).join("\n") + "\n");
        errs = [];
      }
      errs.forEach(function (l) { sink.push(l); });
      if (s === stages.length - 1 && !redirect) ctx.lines.forEach(function (l) { sink.push(l); });
      stdin = ctx.text() + (ctx.lines.length ? "\n" : "");
      void self;
    }
    return code;
  };

  World.prototype.exec = function (args, ctx) {
    var name = args[0], rest = args.slice(1);
    if (name === "sudo") {
      if (!rest.length) { ctx.err("usage: sudo command"); return 1; }
      var prev = this.user;
      this.user = "root"; ctx.sudo = true;
      try { return this.exec(rest, ctx); } finally { this.user = prev; }
    }
    if ((name[0] === "." || name[0] === "/") && name.indexOf("/") >= 0) return this.runScript(name, rest, ctx);
    var cmd = DA.commands[name];
    if (!cmd) {
      var hint = DA.installHints && DA.installHints[name];
      ctx.err(name + ": command not found" + (hint ? "\n  Hint: " + hint : ""));
      return 127;
    }
    try {
      var r = cmd.fn(rest, ctx, name);
      return typeof r === "number" ? r : 0;
    } catch (e) {
      ctx.err(name + ": " + (e && e.message ? e.message : String(e)));
      if (window.console && !e.userError) console.error(e);
      return 1;
    }
  };

  World.prototype.canWrite = function (node) {
    if (this.user === "root") return true;
    if (!node) return false;
    if (node.owner === this.user) return (node.mode & 128) !== 0;
    return (node.mode & 2) !== 0;
  };
  World.prototype.canRead = function (node) {
    if (this.user === "root") return true;
    if (!node) return false;
    if (node.owner === this.user) return (node.mode & 256) !== 0;
    return (node.mode & 4) !== 0;
  };

  /* Scripts: shebang + one command per line, $1..$9, variables, comments. */
  World.prototype.runScript = function (path, args, ctx) {
    var abs = this.abs(path), node = this.fs.get(abs);
    if (!node) { ctx.err("bash: " + path + ": No such file or directory"); return 127; }
    if (node.type === "dir") { ctx.err("bash: " + path + ": Is a directory"); return 126; }
    if (!(node.mode & 64) && this.user !== "root") { ctx.err("bash: " + path + ": Permission denied\n  Hint: make it executable first with  chmod +x " + path); return 126; }
    return this.runScriptText(node.content, args, ctx);
  };
  World.prototype.runScriptText = function (text, args, ctx) {
    var saved = {}, self = this, code = 0;
    for (var i = 0; i < 10; i++) { saved[i] = this.env[String(i)]; this.env[String(i)] = args[i - 1] || ""; }
    saved["#"] = this.env["#"]; this.env["#"] = String(args.length);
    try {
      var lines = text.split("\n");
      for (var l = 0; l < lines.length; l++) {
        var ln = lines[l].trim();
        if (!ln || ln[0] === "#") continue;
        if (ln === "set -e") { self._setE = true; continue; }
        var r = self.run(ln, { noHistory: true });
        r.lines.forEach(function (x) { ctx.lines.push(x); });
        code = r.code;
        if (code !== 0 && self._setE) break;
        if (/^exit(\s+\d+)?$/.test(ln)) { code = parseInt(ln.split(/\s+/)[1] || "0", 10); break; }
      }
    } finally {
      for (var k in saved) this.env[k] = saved[k];
      self._setE = false;
    }
    return code;
  };

  /* Completion candidates for Tab. */
  World.prototype.complete = function (line) {
    var parts = line.split(/\s+/), last = parts[parts.length - 1];
    if (parts.length === 1) {
      return Object.keys(DA.commands).filter(function (c) { return c.indexOf(last) === 0 && !DA.commands[c].hidden; }).sort();
    }
    var slash = last.lastIndexOf("/");
    var dirPart = slash >= 0 ? last.slice(0, slash + 1) : "";
    var base = this.abs(dirPart || ".");
    var self = this;
    var sub = DA.completers && DA.completers[parts[0]] ? DA.completers[parts[0]](parts, self) : [];
    var files = this.fs.list(base).filter(function (n) { return n.indexOf(last.slice(slash + 1)) === 0; }).map(function (n) {
      var node = self.fs.get(base === "/" ? "/" + n : base + "/" + n);
      return dirPart + n + (node && node.type === "dir" ? "/" : "");
    });
    return sub.filter(function (s) { return s.indexOf(last) === 0; }).concat(files);
  };

  DA.World = World;
  DA.tokenize = tokenize;

  DA.cmd = function (names, fn, meta) {
    meta = meta || {};
    [].concat(names).forEach(function (n) { DA.commands[n] = { fn: fn, help: meta.help || "", hidden: !!meta.hidden, group: meta.group || "" }; });
  };
  DA.userError = function (msg) { var e = new Error(msg); e.userError = true; return e; };
})();
