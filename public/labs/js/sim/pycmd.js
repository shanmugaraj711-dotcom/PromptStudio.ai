/* Terminal commands around the Python interpreter: python3 (scripts, -c, -m,
   interactive REPL), pip with real Ubuntu 24.04 behaviour (PEP 668), venv
   activate/deactivate, pytest, and ./script.py with a python shebang. */
(function () {
  "use strict";
  var DA = window.DA, PY = DA.py, cmd = DA.cmd;

  var PKGS = {
    requests: { v: "2.32.3", deps: ["charset-normalizer", "idna", "urllib3", "certifi"], size: "64 kB" },
    "charset-normalizer": { v: "3.4.0", deps: [], size: "49 kB" }, idna: { v: "3.10", deps: [], size: "70 kB" }, urllib3: { v: "2.2.3", deps: [], size: "126 kB" }, certifi: { v: "2024.8.30", deps: [], size: "167 kB" },
    boto3: { v: "1.35.76", deps: ["botocore", "jmespath", "s3transfer"], size: "139 kB" },
    botocore: { v: "1.35.76", deps: ["python-dateutil", "urllib3", "jmespath"], size: "13.1 MB" }, jmespath: { v: "1.0.1", deps: [], size: "20 kB" }, s3transfer: { v: "0.10.4", deps: [], size: "83 kB" }, "python-dateutil": { v: "2.9.0.post0", deps: ["six"], size: "229 kB" }, six: { v: "1.17.0", deps: [], size: "11 kB" },
    pyyaml: { v: "6.0.2", deps: [], size: "767 kB", display: "PyYAML" },
    pytest: { v: "8.3.4", deps: ["iniconfig", "packaging", "pluggy"], size: "343 kB" }, iniconfig: { v: "2.0.0", deps: [], size: "5.9 kB" }, packaging: { v: "24.2", deps: [], size: "65 kB" }, pluggy: { v: "1.5.0", deps: [], size: "20 kB" },
    "python-dotenv": { v: "1.0.1", deps: [], size: "19 kB" }
  };
  var ALIASES = { yaml: "pyyaml", dotenv: "python-dotenv", request: "requests", boto: "boto3", "py-yaml": "pyyaml" };
  PY.PKGS = PKGS;

  DA.sims.py = { create: function () { return { venvs: {}, system: { pip: "24.0" }, runs: 0, lastTests: null }; } };

  function active(w) { var v = w.env.VIRTUAL_ENV; return v && w.py.venvs[v] ? w.py.venvs[v] : null; }
  PY.installed = function (w, pkg) { var env = active(w); return !!((env && env.pkgs[pkg]) || w.py.system[pkg]); };
  PY.activeVenv = active;

  /* ------------------------------------------------- running programs */
  function makeInterp(ctx, file, src, argv, extra) {
    var w = ctx.world, out = [], err = [];
    var ip = new PY.Interp({ world: w, file: file, argv: argv, stdin: ctx.stdin || "", source: src, scriptDir: extra && extra.scriptDir, out: function (t) { out.push(t); }, err: function (t) { err.push(["e", t]); } });
    // keep stdout/stderr interleaved in order
    var seq = [];
    ip.out = function (t) { seq.push(["o", t]); };
    ip.errOut = function (t) { seq.push(["e", t]); };
    ip.flush = function () {
      var buf = { o: "", e: "" };
      function emit(kind, text) {
        if (!text) return;
        var lines = text.split("\n");
        lines.forEach(function (l) { if (kind === "o") ctx.out(l); else if (ctx.piped || ctx.errRedirected) ctx.err(l); else ctx.out(l, "err"); });
      }
      var cur = null, acc = "";
      seq.forEach(function (s) { if (cur !== s[0]) { if (cur) emit(cur, acc.replace(/\n$/, "")); cur = s[0]; acc = ""; } acc += s[1]; });
      if (cur) { if (cur === "o" && !/\n$/.test(acc)) ctx.out(acc); else emit(cur, acc.replace(/\n$/, "")); }
      seq = []; void buf;
    };
    void out; void err;
    return ip;
  }
  function hintFor(ip, e) {
    if (!(e instanceof PY.PyErr)) return null;
    var inst = e.inst;
    if (inst.pipHint) return PY.activeVenv(ip.w) ? "pip install " + inst.pipHint : "this package isn't installed. Create a virtual environment and install it:\n    python3 -m venv .venv && source .venv/bin/activate && pip install " + inst.pipHint;
    if (inst.didYouMean) return "did you mean  import " + inst.didYouMean + " ?";
    if (ip.inputHint && inst.cls === PY.EXC.EOFError) return "input() has nothing to read here. Pipe the answer in:  echo yes | python3 " + ip.file + "   (or use sys.argv / argparse)";
    return null;
  }
  function runProgram(ctx, file, src, argv, opts) {
    opts = opts || {};
    var w = ctx.world;
    var ip = makeInterp(ctx, file, src, argv, opts);
    if (opts.name) ip.globals.v.__name__ = opts.name;
    var code;
    try { code = ip.runMain(src); }
    catch (e) { ip.flush(); ctx.err("python3: internal simulator error: " + (e && e.message)); if (window.console) console.error(e); return 1; }
    var lastErr = ip.lastError;
    ip.flush();
    w.py.runs++;
    w.py.last = { file: file, code: code, argv: argv };
    if (code !== 0 && ip.lastPyErr) { var h = hintFor(ip, ip.lastPyErr); if (h) ctx.out("  Hint: " + h, "warn"); }
    void lastErr;
    return code;
  }
  // remember the last error for hints
  var origHandle = PY.Interp.prototype.handleTop;
  PY.Interp.prototype.handleTop = function (e) { if (e instanceof PY.PyErr) this.lastPyErr = e; return origHandle.call(this, e); };
  PY.runProgram = runProgram;

  /* ------------------------------------------------------- REPL */
  function startRepl(ctx) {
    var w = ctx.world, buf = [];
    var ip = makeInterp(ctx, "<stdin>", "", [""]);
    ip.replEcho = true;
    ctx.out("Python 3.12.3 (main, Nov  6 2024, 18:32:19) [GCC 13.2.0] on linux\nType \"help\", \"copyright\", \"credits\" or \"license\" for more information.");
    function needsMore(src) {
      var lines = src.split("\n"), last = lines[lines.length - 1];
      if (lines.length > 1 && last.trim() === "") return false;
      if (/:\s*(#.*)?$/.test(lines[0]) && lines.length >= 1 && !(lines.length > 1 && last.trim() === "")) return true;
      try { PY.parse(src + "\n"); return false; }
      catch (e) { return e instanceof PY.SyntaxErr && /was never closed|unterminated triple|expected an indented block/.test(e.msg); }
    }
    function ask(more) {
      w.pending = { prompt: [[more ? "... " : ">>> ", "info"]], fn: function (line, pctx) {
        var ctxSave = ip; void ctxSave;
        ip.flush = makeFlush(pctx);
        if (!more && /^\s*(exit|quit)\s*$/.test(line)) { pctx.out("Use exit() or Ctrl-D (i.e. EOF) to exit", "dim"); ask(false); return; }
        buf.push(line);
        var src = buf.join("\n");
        if (!more && line.trim() === "") { buf = []; ask(false); return; }
        if (needsMore(src)) { ask(true); return; }
        buf = [];
        ip.sources["<stdin>"] = src;
        var done = false;
        try { ip.run(src + "\n"); }
        catch (e) {
          if (e instanceof PY.PyErr && PY.isSub(e.inst.cls, PY.EXC.SystemExit)) done = true;
          else if (e instanceof PY.SyntaxErr) ip.errOut(ip.formatSyntax(e, "<stdin>") + "\n");
          else if (e instanceof PY.PyErr || e instanceof PY.Halt) { ip.handleTop(e); var h = hintFor(ip, e); if (h) ip.errOut("  Hint: " + h + "\n"); }
          else { ip.errOut("internal simulator error: " + (e && e.message) + "\n"); if (window.console) console.error(e); }
        }
        ip.flush();
        if (done) { w.changed("cmd"); return; }
        ask(false);
      } };
    }
    function makeFlush(pctx) {
      return function () { var seq = ip._seq || []; ip._seq = []; seq.forEach(function (s) { var t = s[1].replace(/\n$/, ""); if (s[0] === "o") pctx.out(t); else pctx.out(t, "err"); }); };
    }
    ip.out = function (t) { (ip._seq = ip._seq || []).push(["o", t]); };
    ip.errOut = function (t) { (ip._seq = ip._seq || []).push(["e", t]); };
    ask(false);
    return 0;
  }

  /* ------------------------------------------------------ python3 */
  function python(args, ctx, name) {
    var w = ctx.world;
    if (name === "python" && !active(w)) {
      ctx.err("Command 'python' not found, did you mean:\n  command 'python3' from deb python3\n  command 'python' from deb python-is-python3");
      return 127;
    }
    var i = 0;
    while (i < args.length && /^-[uBqsIE]+$/.test(args[i])) i++;
    var a = args[i];
    if (a === "-V" || a === "--version") { ctx.out("Python 3.12.3"); return 0; }
    if (a === "-h" || a === "--help") { ctx.out(["usage: python3 [option] ... [-c cmd | -m mod | file | -] [arg] ...", "  -c cmd : program passed in as string", "  -m mod : run library module as a script (venv, pip, pytest, json.tool, http.server)", "  file   : program read from script file", "  (no arguments) : start the interactive interpreter"]); return 0; }
    if (a === undefined) { if (ctx.stdin) return runProgram(ctx, "<stdin>", ctx.stdin, ["-"]); return startRepl(ctx); }
    if (a === "-") return runProgram(ctx, "<stdin>", ctx.stdin || "", ["-"].concat(args.slice(i + 1)));
    if (a === "-c") {
      var code = args[i + 1];
      if (code == null) { ctx.err("Argument expected for the -c option"); return 2; }
      return runProgram(ctx, "<string>", code, ["-c"].concat(args.slice(i + 2)));
    }
    if (a === "-m") return pyModule(args[i + 1], args.slice(i + 2), ctx);
    if (a[0] === "-") { ctx.err("Unknown option: " + a + "\nusage: python3 [option] ... [-c cmd | -m mod | file | -] [arg] ..."); return 2; }
    var abs = w.abs(a), node = w.fs.get(abs);
    if (!node) { ctx.err("python3: can't open file '" + abs + "': [Errno 2] No such file or directory"); return 2; }
    if (node.type === "dir") {
      var main = w.fs.read(abs + "/__main__.py");
      if (main == null) { ctx.err("/usr/bin/python3: can't find '__main__' module in '" + a + "'"); return 1; }
      return runProgram(ctx, a + "/__main__.py", main, [a].concat(args.slice(i + 1)), { scriptDir: abs });
    }
    if (!w.canRead(node)) { ctx.err("python3: can't open file '" + abs + "': [Errno 13] Permission denied"); return 2; }
    return runProgram(ctx, a, node.content, [a].concat(args.slice(i + 1)), { scriptDir: abs.slice(0, abs.lastIndexOf("/")) || "/" });
  }
  cmd(["python3", "python", "python3.12"], python, { help: "run Python code", group: "Python" });

  function pyModule(m, rest, ctx) {
    var w = ctx.world;
    if (!m) { ctx.err("Argument expected for the -m option"); return 2; }
    if (m === "venv") return venv(rest, ctx);
    if (m === "pip") return pip(rest, ctx, "pip");
    if (m === "pytest") { if (!PY.installed(w, "pytest")) { ctx.err((active(w) ? w.env.VIRTUAL_ENV + "/bin/python3" : "/usr/bin/python3") + ": No module named pytest"); return 1; } return pytest(rest, ctx); }
    if (m === "json.tool") {
      var src = rest[0] ? w.fs.read(w.abs(rest[0])) : ctx.stdin;
      if (src == null) { ctx.err("[Errno 2] No such file or directory: '" + rest[0] + "'"); return 1; }
      var ip = new PY.Interp({ world: w });
      try { ctx.out(PY.jsonDump(ip, PY.jsonParse(src), 4, rest.indexOf("--sort-keys") >= 0)); return 0; }
      catch (e) { if (e instanceof PY.PyErr) { ctx.err(PY.str(e.inst)); return 1; } throw e; }
    }
    if (m === "http.server") {
      var port = parseInt(rest.filter(function (x) { return /^\d+$/.test(x); })[0] || "8000", 10), root = w.cwd;
      if (w.listeners().some(function (l) { return l.port === port; })) { ctx.err("OSError: [Errno 98] Address already in use"); return 1; }
      w.ports[port] = { proc: "python3", pid: 5151, serve: function (req) {
        var p = req.path.split("?")[0], target = w.fs.norm("." + p, root), n = w.fs.get(target);
        if (n && n.type === "dir") { var idx = w.fs.read(target + "/index.html"); if (idx != null) return { status: 200, body: idx, type: "text/html", server: "SimpleHTTP/0.6 Python/3.12.3" }; return { status: 200, type: "text/html", server: "SimpleHTTP/0.6 Python/3.12.3", body: "<!DOCTYPE HTML>\n<html><title>Directory listing for " + p + "</title><body><h1>Directory listing for " + p + "</h1><ul>" + Object.keys(n.children).sort().map(function (k) { return "<li><a href=\"" + k + "\">" + k + "</a></li>"; }).join("") + "</ul></body></html>" }; }
        if (!n) return { status: 404, body: "Error response\nError code: 404\nMessage: File not found.", type: "text/html", server: "SimpleHTTP/0.6 Python/3.12.3" };
        return { status: 200, body: n.content, type: /\.html?$/.test(target) ? "text/html" : /\.json$/.test(target) ? "application/json" : "text/plain", server: "SimpleHTTP/0.6 Python/3.12.3" };
      } };
      w.changed("net");
      ctx.out("Serving HTTP on 0.0.0.0 port " + port + " (http://0.0.0.0:" + port + "/) ...");
      ctx.out("(running in the background in this simulator — try  curl localhost:" + port + "  — stop it with  kill %1 or fuser -k " + port + "/tcp)", "dim");
      return 0;
    }
    // run a stdlib or local module as a script
    var local = w.fs.read(w.abs(m.replace(/\./g, "/") + ".py"));
    if (local != null) return runProgram(ctx, m.replace(/\./g, "/") + ".py", local, [m].concat(rest), { name: "__main__" });
    ctx.err("/usr/bin/python3: No module named " + m);
    return 1;
  }

  /* ------------------------------------------------------ venv */
  function venv(args, ctx) {
    var w = ctx.world, dir = args.filter(function (x) { return x[0] !== "-"; })[0];
    if (!dir) { ctx.err("usage: venv [-h] [--system-site-packages] [--clear] ENV_DIR [ENV_DIR ...]\nvenv: error: the following arguments are required: ENV_DIR"); return 2; }
    var abs = w.abs(dir);
    if (!w.canWrite(w.fs.get(abs) || w.fs.parent(abs).dir)) { ctx.err("Error: [Errno 13] Permission denied: '" + abs + "'"); return 1; }
    w.fs.mkdirp(abs + "/bin", w.user);
    w.fs.mkdirp(abs + "/include", w.user);
    w.fs.mkdirp(abs + "/lib/python3.12/site-packages", w.user);
    w.fs.write(abs + "/pyvenv.cfg", "home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.12.3\nexecutable = /usr/bin/python3.12\ncommand = /usr/bin/python3 -m venv " + abs + "\n", { owner: w.user });
    w.fs.write(abs + "/bin/activate", "# This file must be used with \"source bin/activate\" *from bash*\n# venv-activate " + abs + "\nVIRTUAL_ENV=\"" + abs + "\"\nexport VIRTUAL_ENV\nPATH=\"$VIRTUAL_ENV/bin:$PATH\"\nexport PATH\n", { owner: w.user, mode: 420 });
    ["python", "python3", "pip", "pip3"].forEach(function (b) { w.fs.write(abs + "/bin/" + b, "#!" + abs + "/bin/python3\n# (simulated)\n", { owner: w.user, mode: 493 }); });
    w.py.venvs[abs] = { pkgs: { pip: "24.0" }, dir: abs };
    w.changed("fs"); w.changed("py");
    return 0;
  }

  /* ------------------------------------------- source / deactivate */
  cmd(["source", "."], function (args, ctx, name) {
    var w = ctx.world, f = args[0];
    if (!f) { ctx.err("bash: " + name + ": filename argument required\n" + name + ": usage: " + name + " filename [arguments]"); return 2; }
    var abs = w.abs(f), text = w.fs.read(abs);
    if (text == null) { ctx.err("bash: " + f + ": No such file or directory" + (/activate$/.test(f) ? "\n  Hint: create the virtual environment first:  python3 -m venv .venv" : "")); return 1; }
    var m = /# venv-activate (\S+)/.exec(text);
    if (m) {
      var dir = m[1];
      if (!w.py.venvs[dir]) w.py.venvs[dir] = { pkgs: { pip: "24.0" }, dir: dir };
      if (w.env.VIRTUAL_ENV) deactivate(w);
      w.env._OLD_PATH = w.env.PATH;
      w.env.VIRTUAL_ENV = dir;
      w.env.PATH = dir + "/bin:" + w.env.PATH;
      w.changed("py");
      return 0;
    }
    return w.runScriptText(text, args.slice(1), ctx);
  }, { help: "run a file in the current shell (e.g. activate a venv)", group: "Python" });
  function deactivate(w) { if (w.env._OLD_PATH) w.env.PATH = w.env._OLD_PATH; delete w.env._OLD_PATH; delete w.env.VIRTUAL_ENV; w.changed("py"); }
  cmd("deactivate", function (args, ctx) {
    var w = ctx.world;
    if (!w.env.VIRTUAL_ENV) { ctx.err("deactivate: command not found\n  (it only exists while a virtual environment is active)"); return 127; }
    deactivate(w); return 0;
  }, { help: "leave the active Python virtual environment", group: "Python" });

  /* prompt shows (.venv) like the real activate script */
  var origPrompt = DA.World.prototype.prompt;
  DA.World.prototype.prompt = function () {
    var p = origPrompt.call(this);
    if (!this.pending && this.env.VIRTUAL_ENV) return [["(" + this.env.VIRTUAL_ENV.split("/").pop() + ") ", "dim"]].concat(p);
    return p;
  };
  /* ./script.py with a python shebang */
  var origScript = DA.World.prototype.runScriptText;
  DA.World.prototype.runScript = (function (orig) {
    return function (path, args, ctx) {
      var abs = this.abs(path), node = this.fs.get(abs);
      if (node && node.type === "file" && /^#!.*python/.test(node.content)) {
        if (!(node.mode & 64) && this.user !== "root") { ctx.err("bash: " + path + ": Permission denied\n  Hint: make it executable first with  chmod +x " + path); return 126; }
        if (/^#!\/usr\/bin\/env python\s*$/m.test(node.content.split("\n")[0]) && !active(this)) { ctx.err("/usr/bin/env: 'python': No such file or directory\n  Hint: on Ubuntu the interpreter is python3 — use  #!/usr/bin/env python3"); return 127; }
        return runProgram(ctx, path, node.content, [path].concat(args), { scriptDir: abs.slice(0, abs.lastIndexOf("/")) });
      }
      return orig.call(this, path, args, ctx);
    };
  })(DA.World.prototype.runScript);
  void origScript;

  /* ------------------------------------------------------ pip */
  var PEP668 = ["error: externally-managed-environment", "", "× This environment is externally managed", "╰─> To install Python packages system-wide, try apt install", "    python3-xyz, where xyz is the package you are trying to", "    install.", "    ", "    If you wish to install a non-Debian-packaged Python package,", "    create a virtual environment using python3 -m venv path/to/venv.", "    Then use path/to/venv/bin/python to install it.", "", "note: If you believe this is a mistake, please contact your Python installation or OS distribution provider. You can override this, at the risk of breaking your Python installation or OS, by passing --break-system-packages.", "hint: See PEP 668 for the detailed specification."];
  function normName(n) { return n.toLowerCase().replace(/_/g, "-"); }
  function display(n) { return PKGS[n] && PKGS[n].display || n; }
  function pip(args, ctx, name) {
    var w = ctx.world, sub = args[0], rest = args.slice(1), env = active(w), target = env ? env.pkgs : w.py.system;
    var brk = rest.indexOf("--break-system-packages") >= 0;
    if (!sub || sub === "-h" || sub === "--help" || sub === "help") { ctx.out(["Usage:", "  " + name + " <command> [options]", "", "Commands:", "  install      Install packages.", "  uninstall    Uninstall packages.", "  freeze       Output installed packages in requirements format.", "  list         List installed packages.", "  show         Show information about installed packages."]); return 0; }
    if (sub === "--version" || sub === "-V") { ctx.out("pip 24.0 from " + (env ? env.dir + "/lib/python3.12/site-packages/pip" : "/usr/lib/python3/dist-packages/pip") + " (python 3.12)"); return 0; }
    if (sub === "list") {
      var rows = [["Package", "Version"], ["-------", "-------"]];
      Object.keys(target).sort(function (a, b) { return display(a).toLowerCase() < display(b).toLowerCase() ? -1 : 1; }).forEach(function (p) { rows.push([display(p), target[p]]); });
      ctx.out(DA.table(rows, 1)); return 0;
    }
    if (sub === "freeze") { Object.keys(target).filter(function (p) { return p !== "pip"; }).sort(function (a, b) { return display(a).toLowerCase() < display(b).toLowerCase() ? -1 : 1; }).forEach(function (p) { ctx.out(display(p) + "==" + target[p]); }); return 0; }
    if (sub === "show") {
      var p0 = normName(rest[0] || ""); p0 = ALIASES[p0] || p0;
      if (!target[p0]) { ctx.err("WARNING: Package(s) not found: " + (rest[0] || "")); return 1; }
      ctx.out(["Name: " + display(p0), "Version: " + target[p0], "Location: " + (env ? env.dir + "/lib/python3.12/site-packages" : "/usr/lib/python3/dist-packages"), "Requires: " + ((PKGS[p0] || {}).deps || []).join(", ")]);
      return 0;
    }
    if (sub === "uninstall") {
      if (!env && !brk) { ctx.err(PEP668.join("\n")); return 1; }
      rest.filter(function (x) { return x[0] !== "-"; }).forEach(function (p) { p = normName(p); if (target[p]) { ctx.out("Found existing installation: " + display(p) + " " + target[p] + "\nUninstalling " + display(p) + "-" + target[p] + ":\n  Successfully uninstalled " + display(p) + "-" + target[p]); delete target[p]; } else ctx.out("WARNING: Skipping " + p + " as it is not installed.", "warn"); });
      w.changed("py"); return 0;
    }
    if (sub !== "install") { ctx.err("ERROR: unknown command \"" + sub + "\""); return 1; }
    var wanted = [], ri = rest.indexOf("-r") >= 0 ? rest.indexOf("-r") : rest.indexOf("--requirement");
    if (ri >= 0) {
      var rf = rest[ri + 1], txt = rf ? w.fs.read(w.abs(rf)) : null;
      if (txt == null) { ctx.err("ERROR: Could not open requirements file: [Errno 2] No such file or directory: '" + rf + "'"); return 1; }
      txt.split("\n").forEach(function (l) { l = l.replace(/#.*/, "").trim(); if (l && l[0] !== "-") wanted.push(l); });
      rest = rest.filter(function (x, i) { return i !== ri && i !== ri + 1; });
    }
    rest.filter(function (x) { return x[0] !== "-"; }).forEach(function (x) { wanted.push(x); });
    if (!wanted.length) { ctx.err("ERROR: You must give at least one requirement to install (see \"pip help install\")"); return 1; }
    if (!env && !brk) { ctx.err(PEP668.join("\n")); return 1; }
    var specs = [];
    for (var i = 0; i < wanted.length; i++) {
      var m = /^([A-Za-z0-9_.\-]+)(\[[^\]]*\])?\s*(?:(==|>=|<=|~=|>|<)\s*([\w.]+))?/.exec(wanted[i]);
      if (!m) { ctx.err("ERROR: Invalid requirement: '" + wanted[i] + "'"); return 1; }
      var nm = normName(m[1]), real = ALIASES[nm] && nm !== ALIASES[nm] ? ALIASES[nm] : nm;
      if (!PKGS[nm]) {
        ctx.out("Collecting " + m[1]);
        ctx.out("ERROR: Could not find a version that satisfies the requirement " + wanted[i] + " (from versions: none)\nERROR: No matching distribution found for " + m[1], "err");
        if (PKGS[real] && real !== nm) ctx.out("  Hint: the package is called  " + display(real) + "  (e.g. you import yaml, but install pyyaml)", "warn");
        else ctx.out("  (Offline simulator: packages available here are requests, boto3, pyyaml, pytest and python-dotenv.)", "dim");
        return 1;
      }
      specs.push({ name: nm, op: m[3], ver: m[4] });
    }
    var installed = [], order = [];
    function collect(n, spec) { if (order.indexOf(n) >= 0) return; (PKGS[n].deps || []).forEach(function (d) { collect(d); }); order.push(n); if (spec && spec.op === "==") PKGS[n] = Object.assign({}, PKGS[n], { pin: spec.ver }); }
    specs.forEach(function (s) {
      if (target[s.name] && (!s.op || s.op !== "==" || target[s.name] === s.ver)) { ctx.out("Requirement already satisfied: " + display(s.name) + " in " + (env ? env.dir + "/lib/python3.12/site-packages" : "/usr/lib/python3/dist-packages") + " (" + target[s.name] + ")"); return; }
      collect(s.name, s);
    });
    order.forEach(function (n) {
      var spec = specs.filter(function (s) { return s.name === n; })[0], ver = spec && spec.op === "==" ? spec.ver : PKGS[n].v;
      if (target[n] && !(spec && spec.op === "==")) return;
      ctx.out("Collecting " + display(n) + (spec && spec.op ? spec.op + spec.ver : ""));
      ctx.out("  Downloading " + display(n).replace(/-/g, "_") + "-" + ver + "-py3-none-any.whl (" + PKGS[n].size + ")", "dim");
      installed.push([n, ver]);
    });
    if (!installed.length) return 0;
    ctx.out("Installing collected packages: " + installed.map(function (x) { return display(x[0]); }).join(", "));
    installed.forEach(function (x) { target[x[0]] = x[1]; if (env) w.fs.mkdirp(env.dir + "/lib/python3.12/site-packages/" + x[0].replace(/-/g, "_") + "-" + x[1] + ".dist-info", w.user); });
    ctx.out("Successfully installed " + installed.map(function (x) { return display(x[0]) + "-" + x[1]; }).join(" "), "ok");
    if (!env) ctx.out("WARNING: Running pip as the 'root' user or with --break-system-packages can break your system. Use a virtual environment instead.", "warn");
    w.changed("py");
    return 0;
  }
  cmd(["pip", "pip3"], function (args, ctx, name) { return pip(args, ctx, name); }, { help: "install Python packages", group: "Python" });

  /* ------------------------------------------------------ pytest */
  function pytest(args, ctx) {
    var w = ctx.world, verbose = args.indexOf("-v") >= 0 || args.indexOf("--verbose") >= 0, quiet = args.indexOf("-q") >= 0, stopFirst = args.indexOf("-x") >= 0 || args.indexOf("--exitfirst") >= 0;
    var kIdx = args.indexOf("-k"), kexpr = kIdx >= 0 ? args[kIdx + 1] : null;
    var paths = args.filter(function (a, i) { return a[0] !== "-" && !(kIdx >= 0 && i === kIdx + 1); });
    var files = [];
    function addDir(dir, rel) { w.fs.list(dir).forEach(function (n) { var p = dir + "/" + n, node = w.fs.get(p); if (n[0] === "." || n === "__pycache__" || /^(venv|\.venv|env|node_modules)$/.test(n)) return; if (node.type === "dir") addDir(p, rel ? rel + "/" + n : n); else if (/^test_.*\.py$|_test\.py$/.test(n)) files.push(rel ? rel + "/" + n : n); }); }
    var only = {};
    if (!paths.length) addDir(w.cwd, "");
    else paths.forEach(function (p) {
      var parts = p.split("::"), abs = w.abs(parts[0]), node = w.fs.get(abs);
      if (!node) { ctx.err("ERROR: file or directory not found: " + p); files = null; return; }
      if (node.type === "dir") addDir(abs, parts[0].replace(/\/$/, "")); else { files.push(parts[0]); if (parts[1]) only[parts[0]] = parts[1]; }
    });
    if (files === null) { ctx.out("\n============================ no tests ran in 0.01s =============================", "warn"); return 4; }
    var bar = function (t, ch, cls) { var n = Math.max(2, 80 - t.length - 2), l = Math.floor(n / 2); ctx.out(new Array(l + 1).join(ch || "=") + " " + t + " " + new Array(n - l + 1).join(ch || "="), cls); };
    if (!quiet) { bar("test session starts"); ctx.out("platform linux -- Python 3.12.3, pytest-8.3.4, pluggy-1.5.0" + (verbose ? " -- " + (w.env.VIRTUAL_ENV ? w.env.VIRTUAL_ENV + "/bin/python3" : "/usr/bin/python3") : "")); ctx.out("rootdir: " + w.cwd); }
    var results = [], collectErrors = [];
    var conftest = w.fs.read(w.cwd + "/conftest.py");
    var collected = files.map(function (f) {
      var abs = w.abs(f), src = w.fs.read(abs), outBuf = [];
      var ip = new PY.Interp({ world: w, file: f, argv: ["pytest"], scriptDir: abs.slice(0, abs.lastIndexOf("/")), source: src, out: function (t) { outBuf.push(t); }, err: function (t) { outBuf.push(t); } });
      ip.sources[f] = src;
      var fixtures = {};
      try {
        if (conftest != null) { ip.sources["conftest.py"] = conftest; var sf = ip.file; ip.file = "conftest.py"; ip.run(conftest); ip.file = sf; }
        ip.run(src);
      } catch (e) {
        collectErrors.push({ file: f, text: e instanceof PY.SyntaxErr ? ip.formatSyntax(e, f) : e instanceof PY.PyErr ? ip.formatError(e) : String(e && e.message) });
        return { file: f, tests: [], ip: ip };
      }
      Object.keys(ip.globals.v).forEach(function (k) { var v = ip.globals.v[k]; if (v instanceof PY.Func && v.attrs && v.attrs.__fixture) fixtures[k] = v; });
      var tests = [];
      Object.keys(ip.globals.v).forEach(function (k) {
        var fn = ip.globals.v[k];
        if (!/^test/.test(k) || !(fn instanceof PY.Func)) return;
        if (only[f] && only[f] !== k) return;
        var pm = fn.attrs && fn.attrs.__mark_parametrize;
        if (pm) {
          var names = typeof pm.args[0] === "string" ? pm.args[0].split(",").map(function (s) { return s.trim(); }) : ip.iterate(pm.args[0]);
          ip.iterate(pm.args[1]).forEach(function (vals) {
            var vs = names.length === 1 ? [vals] : ip.iterate(vals), params = {};
            names.forEach(function (n, i) { params[n] = vs[i]; });
            tests.push({ name: k + "[" + vs.map(function (v) { return typeof v === "string" || typeof v === "number" ? String(v) : PY.repr(v); }).join("-") + "]", fn: fn, params: params });
          });
        } else tests.push({ name: k, fn: fn, params: {} });
      });
      if (kexpr) tests = tests.filter(function (t) { var negate = /^not\s+/.test(kexpr), kk = kexpr.replace(/^not\s+/, ""); return negate ? t.name.indexOf(kk) < 0 : t.name.indexOf(kk) >= 0; });
      return { file: f, tests: tests, ip: ip, fixtures: fixtures, outBuf: outBuf };
    });
    var total = collected.reduce(function (s, c) { return s + c.tests.length; }, 0);
    if (!quiet) ctx.out(collectErrors.length ? "collected " + total + " items / " + collectErrors.length + " error" + (collectErrors.length > 1 ? "s" : "") : "collected " + total + " item" + (total === 1 ? "" : "s"), "b");
    if (!quiet) ctx.out("");
    var failures = [], passed = 0, skipped = 0, done = 0, stop = false;
    collected.forEach(function (c) {
      if (stop) return;
      var line = c.file + " ";
      c.tests.forEach(function (t) {
        if (stop) return;
        var ip = c.ip; c.outBuf.length = 0;
        var tmpRoot = "/tmp/pytest-of-" + w.user + "/pytest-0/" + t.name.replace(/\W/g, "_").slice(0, 30) + "0";
        var outcome = "PASSED", err = null;
        try {
          var args2 = t.fn.params.map(function (p) {
            if (p.name in t.params) return t.params[p.name];
            if (p.name === "tmp_path") { w.fs.mkdirp(tmpRoot, w.user); return ip.call(ip.importModule("pathlib").d.Path, [tmpRoot]); }
            if (p.name === "monkeypatch") { var os = ip.importModule("os"); return new PY.Native("MonkeyPatch", { setenv: new PY.Builtin("setenv", function (a) { PY.dictSet(ip.environ.store, a[0], a[1]); return null; }), delenv: new PY.Builtin("delenv", function (a) { ip.environ.store.m.delete(PY.hkey(a[0])); return null; }), setattr: new PY.Builtin("setattr", function (a) { ip.setattr(a[0], a[1], a[2]); return null; }) }); void os; }
            if (p.name === "capsys") { return new PY.Native("CaptureFixture", { readouterr: new PY.Builtin("readouterr", function () { var o = c.outBuf.join(""); c.outBuf.length = 0; var r = new PY.Tuple([o, ""], ["out", "err"]); r.tname = "CaptureResult"; return r; }) }); }
            if (c.fixtures[p.name]) { var fv = ip.call(c.fixtures[p.name], []); if (fv instanceof PY.Iter) fv = fv.items[0]; return fv; }
            if (p.hasDef) return p.def;
            throw { fixtureMissing: p.name };
          });
          ip.call(t.fn, args2);
        } catch (e) {
          if (e && e.fixtureMissing) { outcome = "ERROR"; err = { text: "E       fixture '" + e.fixtureMissing + "' not found\n>       available fixtures: capsys, monkeypatch, tmp_path" + Object.keys(c.fixtures).map(function (x) { return ", " + x; }).join("") }; }
          else if (e instanceof PY.PyErr && e.inst.cls.name === "Skipped") outcome = "SKIPPED";
          else if (e instanceof PY.PyErr) { outcome = "FAILED"; err = e; }
          else if (e instanceof PY.Halt) { outcome = "FAILED"; err = { text: "E       " + e.msg }; }
          else throw e;
        }
        done++;
        var pct = "[" + DA.lpad(Math.round(done / total * 100), 3) + "%]";
        if (verbose) ctx.out([[DA.pad(c.file + "::" + t.name + " ", 60), ""], [outcome, outcome === "PASSED" ? "ok" : outcome === "SKIPPED" ? "warn" : "err"], [" " + pct, "info"]]);
        else line += outcome === "PASSED" ? "." : outcome === "SKIPPED" ? "s" : outcome === "ERROR" ? "E" : "F";
        if (outcome === "PASSED") passed++; else if (outcome === "SKIPPED") skipped++; else { failures.push({ file: c.file, test: t, err: err, ip: ip, out: c.outBuf.join(""), outcome: outcome }); if (stopFirst) stop = true; }
      });
      if (!verbose && c.tests.length) { var segs = [[c.file + " ", ""]]; line.slice(c.file.length + 1).split("").forEach(function (ch) { segs.push([ch, ch === "." ? "ok" : ch === "s" ? "warn" : "err"]); }); segs.push([new Array(Math.max(1, 72 - line.length)).join(" ") + "[" + DA.lpad(Math.round(done / Math.max(total, 1) * 100), 3) + "%]", "info"]); ctx.out(segs); }
    });
    if (collectErrors.length) {
      ctx.out(""); bar("ERRORS", "=", "err");
      collectErrors.forEach(function (ce) { bar("ERROR collecting " + ce.file, "_", "err"); ce.text.split("\n").forEach(function (l) { ctx.out(l, /Error/.test(l) ? "err" : ""); }); });
    }
    if (failures.length) {
      ctx.out(""); bar("FAILURES", "=", "err");
      failures.forEach(function (fl) {
        bar(fl.test.name, "_", "err"); ctx.out("");
        if (fl.err && fl.err.text) { fl.err.text.split("\n").forEach(function (l) { ctx.out(l, "err"); }); ctx.out(""); return; }
        var e = fl.err, frame = e.tb.filter(function (t) { return t.file === fl.file; }).pop() || e.tb[e.tb.length - 1], fn = fl.test.fn;
        var srcLines = (fl.ip.sources[fl.file] || "").split("\n"), startL = fn.line, endL = startL;
        for (var j = startL; j < srcLines.length; j++) { if (j > startL - 1 && srcLines[j].trim() && !/^\s/.test(srcLines[j])) break; endL = j + 1; }
        var failLine = frame && frame.file === fl.file ? frame.line : endL;
        Object.keys(fl.test.params).forEach(function (p) { ctx.out(DA.pad(p, 12) + "= " + PY.repr(fl.test.params[p], fl.ip), "dim"); });
        if (Object.keys(fl.test.params).length) ctx.out("");
        for (var k = startL; k <= Math.min(failLine, endL); k++) { var sl = srcLines[k - 1]; if (sl === undefined) continue; ctx.out((k === failLine ? ">   " : "    ") + sl, k === failLine ? "b" : ""); }
        var inst = e.inst, msg;
        if (inst.cls === PY.EXC.AssertionError) { var userMsg = inst.d.args && inst.d.args.items.length ? PY.str(inst.d.args.items[0], fl.ip) : null; msg = "AssertionError: " + (userMsg ? userMsg + "\n" + inst.explain : inst.explain || "assert False"); }
        else msg = (inst.cls.qualname || inst.cls.name) + (PY.str(inst, fl.ip) ? ": " + PY.str(inst, fl.ip) : "");
        msg.split("\n").forEach(function (l) { ctx.out("E       " + l, "err"); });
        ctx.out("");
        ctx.out(fl.file + ":" + failLine + ": " + (inst.cls.qualname || inst.cls.name), "err");
        if (fl.out) { bar("Captured stdout call", "-"); ctx.out(fl.out.replace(/\n$/, "")); }
      });
      bar("short test summary info", "=", "info");
      failures.forEach(function (fl) { var inst = fl.err && fl.err.inst; var s = inst ? (inst.cls.name + " - " + (inst.cls === PY.EXC.AssertionError ? (inst.explain || "assert False") : PY.str(inst, fl.ip))) : "fixture error"; ctx.out(fl.outcome + " " + fl.file + "::" + fl.test.name + " - " + s.replace(/^\w+ - /, (inst ? inst.cls.name : "") + ": ").slice(0, 110), "err"); });
      collectErrors.forEach(function (ce) { ctx.out("ERROR " + ce.file, "err"); });
    } else if (collectErrors.length) { bar("short test summary info", "=", "info"); collectErrors.forEach(function (ce) { ctx.out("ERROR " + ce.file, "err"); }); }
    var failedN = failures.filter(function (f) { return f.outcome === "FAILED"; }).length, errN = failures.length - failedN + collectErrors.length;
    var parts = [];
    if (failedN) parts.push(failedN + " failed"); if (passed) parts.push(passed + " passed"); if (skipped) parts.push(skipped + " skipped"); if (errN) parts.push(errN + " error" + (errN > 1 ? "s" : ""));
    var summary = parts.length ? parts.join(", ") + " in 0." + (10 + total * 3) + "s" : "no tests ran in 0.01s";
    if (stop && failures.length) ctx.out("!!!!!!!!!!!!!!!!!!!!!!!!!! stopping after 1 failures !!!!!!!!!!!!!!!!!!!!!!!!!!!", "err");
    bar(summary, "=", failedN || errN ? "err" : total ? "ok" : "warn");
    var code = collectErrors.length ? 2 : failedN || errN ? 1 : total === 0 ? 5 : 0;
    w.py.lastTests = { passed: passed, failed: failedN, errors: errN, skipped: skipped, total: total, code: code, failedNames: failures.map(function (fl) { return fl.file + "::" + ((fl.test && (fl.test.id || fl.test.name)) || "?"); }) };
    w.changed("py");
    return code;
  }
  cmd("pytest", function (args, ctx) {
    var w = ctx.world;
    if (!PY.installed(w, "pytest")) { ctx.err("pytest: command not found\n  Hint: install it into your virtual environment:  pip install pytest"); return 127; }
    return pytest(args, ctx);
  }, { help: "run Python tests", group: "Python" });

  DA.completers = DA.completers || {};
  DA.completers.pip = DA.completers.pip3 = function (parts) { if (parts.length === 2) return ["install", "uninstall", "list", "freeze", "show"]; if (parts[1] === "install") return Object.keys(PKGS).filter(function (p) { return ["requests", "boto3", "pyyaml", "pytest", "python-dotenv"].indexOf(p) >= 0; }); return []; };
  DA.completers.python3 = function (parts) { if (parts[1] === "-m" && parts.length === 3) return ["venv", "pip", "pytest", "json.tool", "http.server"]; return []; };
  DA.installHints.python = "Ubuntu calls it  python3  (or activate a venv:  source .venv/bin/activate)";
  DA.installHints.pip = "pip is here — but on Ubuntu 24.04 install packages inside a virtual environment:  python3 -m venv .venv && source .venv/bin/activate";
  delete DA.installHints.pip;
})();
