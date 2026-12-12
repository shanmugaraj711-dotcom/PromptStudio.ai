/* Python standard library (the parts DevOps scripts use) and a few PyPI
   packages, all wired to the simulated machine: os sees the same files,
   subprocess runs real terminal commands, requests talks to the simulated
   network and boto3 to the simulated AWS account. */
(function () {
  "use strict";
  var DA = window.DA, PY = DA.py;
  var Float = PY.Float, Tuple = PY.Tuple, Bytes = PY.Bytes, Dict = PY.Dict, Builtin = PY.Builtin, Cls = PY.Cls, Inst = PY.Inst, Native = PY.Native, Iter = PY.Iter, Func = PY.Func, Module = PY.Module, PyErr = PY.PyErr;
  var raise = PY.raise, repr = PY.repr, str = PY.str, num = PY.num, isNum = PY.isNum, truthy = PY.truthy, typeName = PY.typeName, kwv = PY.kwv, EXC = PY.EXC;
  var dictItems = PY.dictItems, dictGet = PY.dictGet, dictSet = PY.dictSet, dictFrom = PY.dictFrom, setFrom = PY.setFrom, setItems = PY.setItems;
  function B(name, fn) { return new Builtin(name, fn); }
  function isInt(v) { return typeof v === "number" || v === true || v === false; }
  function F(v) { return new Float(v); }
  function mod(name, d) { var m = new Module(name, d); m.builtinMod = true; return m; }
  function excCls(name, base, module) { var c = new Cls(name, [base]); c.isExc = true; c.module = module; c.builtin = false; c.qualname = module + "." + name; return c; }
  function throwExc(cls, msg) { throw new PyErr(PY.mkExc(cls, msg == null ? [] : [msg])); }
  /* A class implemented in JS whose instances are Natives. */
  function NCls(name, ctor, check, d) { var c = new Cls(name, [], d || {}); c.builtin = true; c.native = ctor; c.nativeCheck = check; return c; }

  /* JS <-> Python data conversion (JSON-shaped data) */
  function toPy(v) {
    if (v === undefined || v === null) return null;
    if (Array.isArray(v)) return v.map(toPy);
    if (typeof v === "object") { var d = new Dict(); Object.keys(v).forEach(function (k) { if (v[k] !== undefined) dictSet(d, k, toPy(v[k])); }); return d; }
    if (typeof v === "number" && !Number.isInteger(v)) return F(v);
    return v;
  }
  function fromPy(v) {
    if (v === null || v === undefined) return null;
    if (v instanceof Float) return v.f;
    if (Array.isArray(v)) return v.map(fromPy);
    if (v instanceof Tuple) return v.items.map(fromPy);
    if (v instanceof Dict) { var o = {}; dictItems(v).forEach(function (kv) { o[String(kv[0])] = fromPy(kv[1]); }); return o; }
    if (v instanceof PY.Set) return setItems(v).map(fromPy);
    return v;
  }
  PY.toPy = toPy; PY.fromPy = fromPy;

  /* ================================================== shell bridge */
  function shell(ip, line, cwd) {
    var w = ip.w, saved = w.cwd, sink = [], out;
    w.cwd = cwd ? w.fs.norm(cwd, ip.cwd) : ip.cwd;
    var savedEnv = {};
    if (ip.environ) dictItems(ip.environ.store).forEach(function (kv) { if (w.env[kv[0]] !== kv[1]) { savedEnv[kv[0]] = w.env[kv[0]]; w.env[kv[0]] = kv[1]; } });
    try { out = w.capture(line, sink); }
    finally { w.cwd = saved; Object.keys(savedEnv).forEach(function (k) { if (savedEnv[k] === undefined) delete w.env[k]; else w.env[k] = savedEnv[k]; }); }
    var err = sink.map(function (l) { return l.map(function (s) { return s[0]; }).join(""); }).join("\n");
    return { out: out ? out + "\n" : "", err: err ? err + "\n" : "", code: parseInt(w.env["?"] || "0", 10) };
  }
  function shq(a) { return /^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'"; }
  PY.shell = shell;

  /* ================================================== import system */
  var MODS = PY.MODS = {};
  var THIRD = PY.THIRD = { requests: "requests", boto3: "boto3", botocore: "boto3", yaml: "pyyaml", dotenv: "python-dotenv", pytest: "pytest", _pytest: "pytest" };
  PY.Interp.prototype.importModule = function (name) {
    if (this.modules[name]) return this.modules[name];
    var w = this.w, self = this;
    // local .py files: next to the script, then cwd
    var rel = name.replace(/\./g, "/"), dirs = [this.scriptDir, this.cwd];
    for (var i = 0; i < dirs.length; i++) {
      var base = w.fs.norm(rel, dirs[i]), file = w.fs.read(base + ".py"), pkg = !file && w.fs.get(base) && w.fs.get(base).type === "dir";
      if (file != null || pkg) {
        var path = file != null ? base + ".py" : base + "/__init__.py", src = file != null ? file : (w.fs.read(base + "/__init__.py") || "");
        var m = new Module(name, {}); m.file = path; m.isPkg = !!pkg;
        this.modules[name] = m;
        var sc = new PY.Scope(null, null, "module"); sc.v = m.d; sc.globals = sc;
        m.d.__name__ = name; m.d.__file__ = path;
        var saveFile = this.file; this.file = path; this.sources[path] = src;
        this.frames.push({ file: path, name: "<module>", line: 0, id: Math.random() });
        try { this.execBlock(PY.parse(src), sc); }
        catch (e) { delete this.modules[name]; if (e instanceof PY.SyntaxErr) { var se = PY.mkExc(EXC.SyntaxError, [e.msg]); se.syntax = this.formatSyntax(e, path); throw new PyErr(se); } throw e; }
        finally { this.file = saveFile; this.frames.pop(); }
        return m;
      }
    }
    var top = name.split(".")[0];
    if (THIRD[top] && !PY.installed(w, THIRD[top])) {
      var e2 = PY.mkExc(EXC.ModuleNotFoundError, ["No module named '" + top + "'"]); e2.d.name = top; e2.pipHint = THIRD[top]; throw new PyErr(e2);
    }
    if (MODS[name]) { var mm = MODS[name](this); mm.name = name; this.modules[name] = mm; if (name.indexOf(".") > 0) { var parent = this.importModule(name.slice(0, name.lastIndexOf("."))); parent.d[name.slice(name.lastIndexOf(".") + 1)] = mm; } return mm; }
    var known = Object.keys(MODS).filter(function (k) { return k.indexOf(".") < 0; });
    var e3 = PY.mkExc(EXC.ModuleNotFoundError, ["No module named '" + name + "'"]); e3.d.name = name;
    var best = PY.closest(name, known.concat(Object.keys(THIRD)));
    if (best && best !== name) e3.didYouMean = best;
    void self;
    throw new PyErr(e3);
  };

  /* ================================================== sys */
  MODS.sys = function (ip) {
    var stdin = new Native("_io.TextIOWrapper", {}, {});
    function lines() { if (ip.stdinLines == null) ip.stdinLines = (ip.stdin || "").split("\n").filter(function (l, i, a) { return i < a.length - 1 || l !== ""; }); return ip.stdinLines; }
    stdin.a = { read: B("read", function () { var l = lines(), s = l.length ? l.join("\n") + "\n" : ""; ip.stdinLines = []; return s; }), readline: B("readline", function () { var l = lines(); return l.length ? l.shift() + "\n" : ""; }), readlines: B("readlines", function () { var l = lines().map(function (x) { return x + "\n"; }); ip.stdinLines = []; return l; }), isatty: B("isatty", function () { return !ip.stdin; }), name: "<stdin>" };
    stdin.iter = function () { var l = lines().map(function (x) { return x + "\n"; }); ip.stdinLines = []; return l; };
    function stream(name, fn) { var s = new Native("_io.TextIOWrapper", { name: name, write: B("write", function (a) { if (typeof a[0] !== "string") raise("TypeError", "write() argument must be str, not " + typeName(a[0])); fn(a[0]); return a[0].length; }), flush: B("flush", function () { return null; }), isatty: B("isatty", function () { return true; }) }); s.repr = function () { return "<_io.TextIOWrapper name='" + name + "' mode='w' encoding='utf-8'>"; }; return s; }
    var stdout = stream("<stdout>", function (t) { ip.out(t); }), stderr = stream("<stderr>", function (t) { ip.errOut(t); });
    ip.stdoutObj = stdout;
    var vi = new Tuple([3, 12, 3, "final", 0], ["major", "minor", "micro", "releaselevel", "serial"]); vi.tname = "sys.version_info";
    return mod("sys", {
      argv: ip.argv.slice(), platform: "linux", version: "3.12.3 (main, Nov  6 2024, 18:32:19) [GCC 13.2.0]", version_info: vi,
      executable: ip.w && ip.w.env.VIRTUAL_ENV ? ip.w.env.VIRTUAL_ENV + "/bin/python3" : "/usr/bin/python3", maxsize: 9223372036854775807, byteorder: "little",
      path: [ip.scriptDir, "/usr/lib/python312.zip", "/usr/lib/python3.12", "/usr/lib/python3.12/lib-dynload", ip.w && ip.w.env.VIRTUAL_ENV ? ip.w.env.VIRTUAL_ENV + "/lib/python3.12/site-packages" : "/usr/lib/python3/dist-packages"],
      stdin: stdin, stdout: stdout, stderr: stderr, modules: new Dict(),
      exit: B("exit", function (a) { throw new PyErr(PY.mkExc(EXC.SystemExit, a.length ? [a[0]] : [])); }),
      getrecursionlimit: B("getrecursionlimit", function () { return 1000; }),
      getsizeof: B("getsizeof", function (a) { return 49 + (typeof a[0] === "string" ? a[0].length : 8); })
    });
  };

  /* ================================================== os / os.path */
  function pathArg(p) { if (p instanceof Native && p.type === "PosixPath") return p.p; if (typeof p !== "string") raise("TypeError", "expected str, bytes or os.PathLike object, not " + typeName(p)); return p; }
  PY.pathArg = pathArg;
  MODS["os.path"] = function (ip) {
    var w = ip.w;
    function abs(p) { return w.fs.norm(pathArg(p), ip.cwd); }
    function node(p) { return w.fs.get(abs(p)); }
    return mod("posixpath", {
      sep: "/",
      join: B("join", function (a) { var out = ""; a.forEach(function (p) { p = pathArg(p); if (p[0] === "/") out = p; else out = out === "" ? p : (out.replace(/\/$/, "") + "/" + p); }); return out; }),
      exists: B("exists", function (a) { return !!node(a[0]); }),
      isfile: B("isfile", function (a) { var n = node(a[0]); return !!n && n.type === "file"; }),
      isdir: B("isdir", function (a) { var n = node(a[0]); return !!n && n.type === "dir"; }),
      islink: B("islink", function () { return false; }),
      isabs: B("isabs", function (a) { return pathArg(a[0])[0] === "/"; }),
      basename: B("basename", function (a) { var p = pathArg(a[0]); return p.slice(p.lastIndexOf("/") + 1); }),
      dirname: B("dirname", function (a) { var p = pathArg(a[0]), i = p.lastIndexOf("/"); return i < 0 ? "" : i === 0 ? "/" : p.slice(0, i); }),
      split: B("split", function (a) { var p = pathArg(a[0]), i = p.lastIndexOf("/"); return new Tuple([i < 0 ? "" : i === 0 ? "/" : p.slice(0, i), p.slice(i + 1)]); }),
      splitext: B("splitext", function (a) { var p = pathArg(a[0]), b = p.slice(p.lastIndexOf("/") + 1), i = b.lastIndexOf("."); if (i <= 0) return new Tuple([p, ""]); var cut = p.length - (b.length - i); return new Tuple([p.slice(0, cut), p.slice(cut)]); }),
      abspath: B("abspath", function (a) { return abs(a[0]); }),
      realpath: B("realpath", function (a) { return abs(a[0]); }),
      normpath: B("normpath", function (a) { var p = pathArg(a[0]); return p[0] === "/" ? w.fs.norm(p, "/") : w.fs.norm(p, "/").slice(1) || "."; }),
      relpath: B("relpath", function (a) { var t = abs(a[0]), b = a.length > 1 ? abs(a[1]) : ip.cwd; if (t === b) return "."; if (t.indexOf(b + "/") === 0) return t.slice(b.length + 1); return t; }),
      expanduser: B("expanduser", function (a) { var p = pathArg(a[0]); return p === "~" || p.indexOf("~/") === 0 ? w.env.HOME + p.slice(1) : p; }),
      expandvars: B("expandvars", function (a) { return pathArg(a[0]).replace(/\$\{?(\w+)\}?/g, function (m, k) { return w.env[k] != null ? w.env[k] : m; }); }),
      getsize: B("getsize", function (a) { var n = node(a[0]); if (!n) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[0])); return w.fs.size(n) - (n.type === "dir" ? 0 : 0); }),
      getmtime: B("getmtime", function (a) { var n = node(a[0]); if (!n) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[0])); return F((n.mtime || Date.now()) / 1000); })
    });
  };
  function environ(ip) {
    var store = new Dict();
    Object.keys(ip.w.env).forEach(function (k) { if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) dictSet(store, k, String(ip.w.env[k])); });
    var e = new Native("os._Environ", {}, {
      store: store,
      getitem: function (k) { var v = dictGet(store, k); if (v === undefined) throw new PyErr(PY.mkExc(EXC.KeyError, [k])); return v; },
      setitem: function (k, v) { if (typeof v !== "string") raise("TypeError", "str expected, not " + typeName(v)); dictSet(store, k, v); },
      delitem: function (k) { store.m.delete(PY.hkey(k)); },
      contains: function (k) { return dictGet(store, k) !== undefined; },
      iter: function () { return dictItems(store).map(function (kv) { return kv[0]; }); },
      len: function () { return store.m.size; },
      repr: function (i2) { return "environ(" + repr(store, i2) + ")"; }
    });
    ["get", "items", "keys", "values", "setdefault", "pop", "update", "copy"].forEach(function (m) { e.a[m] = B(m, function (a, k, i2) { return PY.typeMethods(store)[m](a, k, i2, store); }); });
    return e;
  }
  MODS.os = function (ip) {
    var w = ip.w;
    if (!ip.environ) ip.environ = environ(ip);
    function abs(p) { return w.fs.norm(pathArg(p), ip.cwd); }
    function need(p) { var n = w.fs.get(abs(p)); if (!n) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(p)); return n; }
    function statRes(n, p) {
      var size = n.type === "file" ? (n.size != null ? n.size : n.content.length) : 4096;
      var r = new Tuple([(n.type === "dir" ? 16384 : 32768) | n.mode, 0, 0, 1, n.owner === "root" ? 0 : 1000, n.owner === "root" ? 0 : 1000, size, 0, F((n.mtime || Date.now()) / 1000), 0], ["st_mode", "st_ino", "st_dev", "st_nlink", "st_uid", "st_gid", "st_size", "st_atime", "st_mtime", "st_ctime"]);
      r.tname = "os.stat_result"; void p; return r;
    }
    var osmod = mod("os", {
      name: "posix", sep: "/", linesep: "\n", pathsep: ":", curdir: ".", devnull: "/dev/null",
      environ: ip.environ, path: ip.importModule("os.path"),
      getenv: B("getenv", function (a) { var v = dictGet(ip.environ.store, a[0]); return v === undefined ? (a.length > 1 ? a[1] : null) : v; }),
      putenv: B("putenv", function (a) { dictSet(ip.environ.store, a[0], a[1]); return null; }),
      getcwd: B("getcwd", function () { return ip.cwd; }),
      chdir: B("chdir", function (a) { var n = need(a[0]); if (n.type !== "dir") PY.osErr("NotADirectoryError", 20, "Not a directory", pathArg(a[0])); ip.cwd = abs(a[0]); return null; }),
      listdir: B("listdir", function (a) { var p = a.length ? a[0] : "."; var n = need(p); if (n.type !== "dir") PY.osErr("NotADirectoryError", 20, "Not a directory", pathArg(p)); return Object.keys(n.children); }),
      scandir: B("scandir", function (a) { var p = abs(a.length ? a[0] : "."), n = need(p); return new Iter(Object.keys(n.children).map(function (k) { var c = n.children[k]; return new Native("posix.DirEntry", { name: k, path: (a.length ? pathArg(a[0]) : ".") + "/" + k, is_file: B("is_file", function () { return c.type === "file"; }), is_dir: B("is_dir", function () { return c.type === "dir"; }), stat: B("stat", function () { return statRes(c); }) }); }), "scandir"); }),
      mkdir: B("mkdir", function (a) { var p = abs(a[0]); if (w.fs.get(p)) PY.osErr("FileExistsError", 17, "File exists", pathArg(a[0])); var par = w.fs.parent(p); if (!par.dir) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[0])); if (!w.canWrite(par.dir)) PY.osErr("PermissionError", 13, "Permission denied", pathArg(a[0])); w.fs.mkdirp(p, w.user); w.changed("fs"); return null; }),
      makedirs: B("makedirs", function (a, k) { var p = abs(a[0]), n = w.fs.get(p); if (n && !truthy(kwv(k, "exist_ok", a[2] || false))) PY.osErr("FileExistsError", 17, "File exists", pathArg(a[0])); if (!n) { w.fs.mkdirp(p, w.user); w.changed("fs"); } return null; }),
      remove: B("remove", function (a) { var n = need(a[0]); if (n.type === "dir") PY.osErr("IsADirectoryError", 21, "Is a directory", pathArg(a[0])); var par = w.fs.parent(abs(a[0])); if (!w.canWrite(par.dir)) PY.osErr("PermissionError", 13, "Permission denied", pathArg(a[0])); w.fs.remove(abs(a[0])); return null; }),
      rmdir: B("rmdir", function (a) { var n = need(a[0]); if (Object.keys(n.children || {}).length) PY.osErr("OSError", 39, "Directory not empty", pathArg(a[0])); w.fs.remove(abs(a[0])); return null; }),
      rename: B("rename", function (a) { var n = need(a[0]), src = abs(a[0]), dst = abs(a[1]); var par = w.fs.parent(dst); if (!par.dir) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[1])); par.dir.children[par.name] = n; w.fs.remove(src); w.changed("fs"); return null; }),
      stat: B("stat", function (a) { return statRes(need(a[0])); }),
      chmod: B("chmod", function (a) { var n = need(a[0]); n.mode = num(a[1]) & 511; w.changed("fs"); return null; }),
      walk: B("walk", function (a) {
        var out = [], top = pathArg(a[0]);
        (function rec(p) { var n = w.fs.get(abs(p)); if (!n || n.type !== "dir") return; var ks = Object.keys(n.children).sort(), ds = ks.filter(function (k) { return n.children[k].type === "dir"; }), fs = ks.filter(function (k) { return n.children[k].type !== "dir"; }); out.push(new Tuple([p, ds, fs])); ds.forEach(function (d) { rec(p.replace(/\/$/, "") + "/" + d); }); })(top);
        return new Iter(out, "generator");
      }),
      system: B("system", function (a) { var r = shell(ip, a[0]); if (r.out) ip.out(r.out); if (r.err) ip.errOut(r.err); return r.code * 256; }),
      popen: B("popen", function (a) { var r = shell(ip, a[0]), done = false; if (r.err) ip.errOut(r.err); return new Native("os._wrap_close", { read: B("read", function () { var o = done ? "" : r.out; done = true; return o; }), close: B("close", function () { return r.code ? r.code * 256 : null; }), __enter__: B("__enter__", function (x) { return x[0]; }), readlines: B("readlines", function () { return r.out.match(/[^\n]*\n/g) || []; }) }, { iter: function () { return r.out.match(/[^\n]*\n/g) || []; } }); }),
      getpid: B("getpid", function () { return 4242; }), getppid: B("getppid", function () { return 4200; }),
      getuid: B("getuid", function () { return w.user === "root" ? 0 : 1000; }), geteuid: B("geteuid", function () { return w.user === "root" ? 0 : 1000; }),
      getlogin: B("getlogin", function () { return w.user; }),
      cpu_count: B("cpu_count", function () { return 2; }),
      uname: B("uname", function () { var t = new Tuple(["Linux", w.host, "6.8.0-49-generic", "#49-Ubuntu SMP", "x86_64"], ["sysname", "nodename", "release", "version", "machine"]); t.tname = "posix.uname_result"; return t; }),
      urandom: B("urandom", function (a) { var s = ""; for (var i = 0; i < num(a[0]); i++) s += String.fromCharCode(Math.floor(Math.random() * 256)); return new Bytes(s); }),
      access: B("access", function (a) { var n = w.fs.get(abs(a[0])); if (!n) return false; var m = num(a[1]); if (m & 2) return w.canWrite(n); if (m & 4) return w.canRead(n); return true; }),
      F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
      kill: B("kill", function () { return null; })
    });
    osmod.d.unlink = osmod.d.remove;
    return osmod;
  };

  /* ================================================== json */
  function jsonParse(s) {
    var i = 0;
    function err(msg) {
      var line = s.slice(0, i).split("\n").length, col = i - s.lastIndexOf("\n", i - 1);
      var e = PY.mkExc(JSONDecodeError, [msg + ": line " + line + " column " + col + " (char " + i + ")"]); e.d.msg = msg; e.d.pos = i; e.d.lineno = line; e.d.colno = col;
      throw new PyErr(e);
    }
    function ws() { while (i < s.length && /\s/.test(s[i])) i++; }
    function val() {
      ws();
      var c = s[i];
      if (c === "{") {
        i++; var d = new Dict(); ws();
        if (s[i] === "}") { i++; return d; }
        for (;;) {
          ws(); if (s[i] !== '"') err(s[i] === "'" ? "Expecting property name enclosed in double quotes" : s[i] === "}" ? "Illegal trailing comma before end of object" : "Expecting property name enclosed in double quotes");
          var k = strv(); ws(); if (s[i] !== ":") err("Expecting ':' delimiter"); i++;
          dictSet(d, k, val()); ws();
          if (s[i] === ",") { i++; continue; }
          if (s[i] === "}") { i++; return d; }
          err("Expecting ',' delimiter");
        }
      }
      if (c === "[") {
        i++; var arr = []; ws();
        if (s[i] === "]") { i++; return arr; }
        for (;;) {
          ws(); if (s[i] === "]") err("Illegal trailing comma before end of array");
          arr.push(val()); ws();
          if (s[i] === ",") { i++; continue; }
          if (s[i] === "]") { i++; return arr; }
          err("Expecting ',' delimiter");
        }
      }
      if (c === '"') return strv();
      var m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?/.exec(s.slice(i));
      if (m && m[0]) { i += m[0].length; return m[2] || m[3] ? F(parseFloat(m[0])) : parseInt(m[0], 10); }
      if (s.substr(i, 4) === "true") { i += 4; return true; }
      if (s.substr(i, 5) === "false") { i += 5; return false; }
      if (s.substr(i, 4) === "null") { i += 4; return null; }
      if (s.substr(i, 3) === "NaN") { i += 3; return F(NaN); }
      err("Expecting value");
    }
    function strv() {
      i++; var out = "";
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\") { var e = s[i + 1]; if (e === "u") { out += String.fromCharCode(parseInt(s.substr(i + 2, 4), 16)); i += 6; continue; } out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "/": "/", "\\": "\\", '"': '"' }[e]; i += 2; continue; }
        if (s[i] === "\n") err("Invalid control character at");
        out += s[i++];
      }
      if (i >= s.length) err("Unterminated string starting at");
      i++; return out;
    }
    var r = val(); ws();
    if (i < s.length) err("Extra data");
    return r;
  }
  function jsonDump(ip, v, indent, sortKeys, dflt, level) {
    level = level || 0;
    var nl = indent != null ? "\n" + new Array((level + 1) * indent + 1).join(" ") : "", nlEnd = indent != null ? "\n" + new Array(level * indent + 1).join(" ") : "", sep = indent != null ? "," : ", ";
    if (v === null || v === undefined) return "null";
    if (v === true) return "true"; if (v === false) return "false";
    if (typeof v === "number") return String(v);
    if (v instanceof Float) return v.f !== v.f ? "NaN" : v.f === Infinity ? "Infinity" : PY.fmtFloat(v.f);
    if (typeof v === "string") return JSON.stringify(v).replace(/[\u007f-\uffff]/g, function (c) { return "\\u" + ("000" + c.charCodeAt(0).toString(16)).slice(-4); });
    if (Array.isArray(v) || v instanceof Tuple) { var items = Array.isArray(v) ? v : v.items; if (!items.length) return "[]"; return "[" + nl + items.map(function (x) { return jsonDump(ip, x, indent, sortKeys, dflt, level + 1); }).join(sep + nl) + nlEnd + "]"; }
    if (v instanceof Dict) {
      var kv = dictItems(v);
      if (!kv.length) return "{}";
      kv = kv.map(function (p) { var k = p[0]; if (typeof k !== "string") { if (isNum(k) || k === null) k = k === null ? "null" : k === true ? "true" : k === false ? "false" : str(k); else raise("TypeError", "keys must be str, int, float, bool or None, not " + typeName(k)); } return [k, p[1]]; });
      if (sortKeys) kv.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
      return "{" + nl + kv.map(function (p) { return JSON.stringify(p[0]) + ": " + jsonDump(ip, p[1], indent, sortKeys, dflt, level + 1); }).join(sep + nl) + nlEnd + "}";
    }
    if (v instanceof Native && v.type === "dict_keys" || v instanceof Native && v.iter && /^dict_/.test(v.type)) raise("TypeError", "Object of type " + v.type + " is not JSON serializable");
    if (dflt) return jsonDump(ip, ip.call(dflt, [v]), indent, sortKeys, null, level);
    raise("TypeError", "Object of type " + typeName(v) + " is not JSON serializable");
  }
  var JSONDecodeError = excCls("JSONDecodeError", EXC.ValueError, "json.decoder");
  JSONDecodeError.qualname = "json.decoder.JSONDecodeError";
  MODS.json = function (ip) {
    function ind(k) { var i = kwv(k, "indent", null); return i === null ? null : typeof i === "string" ? i.length : num(i); }
    return mod("json", {
      loads: B("loads", function (a) { var s = a[0]; if (s instanceof Bytes) s = PY.utf8Decode(s.s); if (typeof s !== "string") raise("TypeError", "the JSON object must be str, bytes or bytearray, not " + typeName(s)); return jsonParse(s); }),
      load: B("load", function (a, k, i2) { return jsonParse(i2.call(i2.getattr(a[0], "read"), [])); }),
      dumps: B("dumps", function (a, k, i2) { return jsonDump(i2, a[0], ind(k), truthy(kwv(k, "sort_keys", false)), kwv(k, "default", null)); }),
      dump: B("dump", function (a, k, i2) { i2.call(i2.getattr(a[1], "write"), [jsonDump(i2, a[0], ind(k), truthy(kwv(k, "sort_keys", false)), kwv(k, "default", null))]); return null; }),
      JSONDecodeError: JSONDecodeError, decoder: mod("json.decoder", { JSONDecodeError: JSONDecodeError })
    });
  };
  PY.jsonParse = jsonParse; PY.jsonDump = jsonDump;

  /* ================================================== re */
  var RE_FLAGS = { I: 2, IGNORECASE: 2, M: 8, MULTILINE: 8, S: 16, DOTALL: 16, X: 64, VERBOSE: 64, A: 256, ASCII: 256 };
  function compileRe(pat, flags) {
    if (pat instanceof Native && pat.type === "re.Pattern") return pat;
    if (pat instanceof Bytes) pat = pat.s;
    if (typeof pat !== "string") raise("TypeError", "first argument must be string or compiled pattern");
    flags = flags ? num(flags) : 0;
    var src = pat, inl = /^\(\?([aimsx]+)\)/.exec(src);
    if (inl) { src = src.slice(inl[0].length); inl[1].split("").forEach(function (c) { flags |= { i: 2, m: 8, s: 16, x: 64, a: 256 }[c]; }); }
    if (flags & 64) src = src.replace(/\\#/g, "\u0001").replace(/#.*$/gm, "").replace(/\s+/g, "").replace(/\u0001/g, "\\#");
    var js = src.replace(/\(\?P<(\w+)>/g, "(?<$1>").replace(/\(\?P=(\w+)\)/g, "\\k<$1>").replace(/\\A/g, "^").replace(/\\Z/g, "$").replace(/\(\?#[^)]*\)/g, "");
    var jf = "g" + (flags & 2 ? "i" : "") + (flags & 8 ? "m" : "") + (flags & 16 ? "s" : "");
    var re;
    try { re = new RegExp(js, jf); } catch (e) { throwExc(ReError, e.message.replace(/^Invalid regular expression: /, "")); }
    var groups = (new RegExp(js + "|")).exec("").length - 1, names = {};
    var nm = /\(\?P?<(\w+)>/g, mm, gi = 0, scan = /\\.|\((?!\?)|\(\?P?<(\w+)>/g, t;
    while ((t = scan.exec(src))) { if (t[0][0] === "\\") continue; gi++; if (t[1]) names[t[1]] = gi; }
    void nm; void mm;
    var p = new Native("re.Pattern", {}, { re: re, src: pat, flags: flags, groupsN: groups, names: names });
    p.repr = function () { return "re.compile(" + repr(pat) + (flags ? ", re." + Object.keys(RE_FLAGS).filter(function (k) { return k.length > 1 && flags & RE_FLAGS[k]; }).map(function (k) { return k.toUpperCase(); }).join("|re.") : "") + ")"; };
    p.a = {
      pattern: pat, flags: flags, groups: groups,
      search: B("search", function (a) { return reSearch(p, a[0], a.length > 1 ? num(a[1]) : 0, "search"); }),
      match: B("match", function (a) { return reSearch(p, a[0], a.length > 1 ? num(a[1]) : 0, "match"); }),
      fullmatch: B("fullmatch", function (a) { return reSearch(p, a[0], 0, "full"); }),
      findall: B("findall", function (a) { return reFindall(p, a[0]); }),
      finditer: B("finditer", function (a) { return new Iter(reAll(p, a[0]).map(function (m) { return matchObj(p, m, a[0]); }), "callable_iterator"); }),
      sub: B("sub", function (a, k, ip) { return reSub(ip, p, a[0], a[1], a.length > 2 ? num(a[2]) : num(kwv(k, "count", 0)))[0]; }),
      subn: B("subn", function (a, k, ip) { var r = reSub(ip, p, a[0], a[1], a.length > 2 ? num(a[2]) : 0); return new Tuple(r); }),
      split: B("split", function (a, k) { return reSplit(p, a[0], a.length > 1 ? num(a[1]) : num(kwv(k, "maxsplit", 0))); })
    };
    return p;
  }
  function needS(s) { if (typeof s !== "string") raise("TypeError", "expected string or bytes-like object, got '" + typeName(s) + "'"); return s; }
  function reAll(p, s) { needS(s); var re = new RegExp(p.re.source, p.re.flags), out = [], m; while ((m = re.exec(s))) { out.push(m); if (m[0] === "") re.lastIndex++; } return out; }
  function reSearch(p, s, pos, mode) {
    needS(s);
    var src = p.re.source, fl = p.re.flags.replace("g", "");
    var re = mode === "search" ? new RegExp(src, fl + "g") : mode === "match" ? new RegExp("(?:" + src + ")", fl + "y") : new RegExp("(?:" + src + ")$", fl + "y");
    re.lastIndex = pos || 0;
    var m = re.exec(s);
    return m ? matchObj(p, m, s) : null;
  }
  function matchObj(p, m, s) {
    var o = new Native("re.Match", {}, {});
    function grp(g) {
      if (typeof g === "string") { if (!(g in (m.groups || {}))) raise("IndexError", "no such group"); var v = m.groups[g]; return v === undefined ? null : v; }
      g = num(g); if (g < 0 || g >= m.length) raise("IndexError", "no such group"); return m[g] === undefined ? null : m[g];
    }
    function start(g) { if (!g) return m.index; var v = grp(g); return v === null ? -1 : s.indexOf(v, m.index); }
    o.a = {
      string: s, re: p, pos: 0, lastindex: m.length > 1 ? m.length - 1 : null,
      group: B("group", function (a) { if (a.length <= 1) return grp(a.length ? a[0] : 0); return new Tuple(a.map(grp)); }),
      groups: B("groups", function (a) { var d = a.length ? a[0] : null; return new Tuple(m.slice(1).map(function (x) { return x === undefined ? d : x; })); }),
      groupdict: B("groupdict", function (a) { var d = new Dict(), gs = m.groups || {}; Object.keys(gs).forEach(function (k) { dictSet(d, k, gs[k] === undefined ? (a.length ? a[0] : null) : gs[k]); }); return d; }),
      start: B("start", function (a) { return start(a[0]); }),
      end: B("end", function (a) { var g = a.length ? a[0] : 0; if (!g) return m.index + m[0].length; var v = grp(g); return v === null ? -1 : start(g) + v.length; }),
      span: B("span", function (a) { var g = a.length ? a[0] : 0, st = start(g), v = grp(g); return new Tuple([st, v === null ? -1 : st + v.length]); }),
      expand: B("expand", function (a) { return String(a[0]).replace(/\\(\d+)|\\g<(\w+)>/g, function (x, d, n) { return grp(d ? +d : /^\d+$/.test(n) ? +n : n) || ""; }); })
    };
    o.getitem = function (k) { return grp(k); };
    o.truthy = function () { return true; };
    o.repr = function () { return "<re.Match object; span=(" + m.index + ", " + (m.index + m[0].length) + "), match=" + repr(m[0]) + ">"; };
    return o;
  }
  function reFindall(p, s) {
    return reAll(p, s).map(function (m) {
      if (m.length === 1) return m[0];
      if (m.length === 2) return m[1] === undefined ? "" : m[1];
      return new Tuple(m.slice(1).map(function (x) { return x === undefined ? "" : x; }));
    });
  }
  function reSub(ip, p, repl, s, count) {
    needS(s);
    var n = 0, out = "", last = 0, ms = reAll(p, s);
    for (var i = 0; i < ms.length; i++) {
      if (count && n >= count) break;
      var m = ms[i], r;
      if (typeof repl === "string") r = repl.replace(/\\(\d+)|\\g<(\w+)>|\\(.)/g, function (x, d, nm, esc) {
        if (d) { var v = m[+d]; if (+d >= m.length) throwExc(ReError, "invalid group reference " + d); return v || ""; }
        if (nm) { var gv = /^\d+$/.test(nm) ? m[+nm] : (m.groups || {})[nm]; return gv || ""; }
        return { n: "\n", t: "\t", "\\": "\\" }[esc] || "\\" + esc;
      });
      else r = str(ip.call(repl, [matchObj(p, m, s)]), ip);
      out += s.slice(last, m.index) + r; last = m.index + m[0].length; n++;
    }
    return [out + s.slice(last), n];
  }
  function reSplit(p, s, max) {
    var out = [], last = 0, n = 0;
    reAll(p, s).forEach(function (m) {
      if (max && n >= max) return;
      if (m[0] === "" && m.index === last && m.index !== 0) {}
      out.push(s.slice(last, m.index)); m.slice(1).forEach(function (g) { out.push(g === undefined ? null : g); });
      last = m.index + m[0].length; n++;
    });
    out.push(s.slice(last));
    return out;
  }
  var ReError = excCls("error", EXC.Exception, "re"); ReError.qualname = "re.error";
  MODS.re = function () {
    var d = {
      compile: B("compile", function (a, k) { return compileRe(a[0], a[1] || kwv(k, "flags", 0)); }),
      escape: B("escape", function (a) { return a[0].replace(/[.*+?^${}()|[\]\\\-#&~ ]/g, "\\$&"); }),
      error: ReError, Pattern: NCls("Pattern"), Match: NCls("Match")
    };
    ["search", "match", "fullmatch", "findall", "finditer", "split"].forEach(function (f) {
      d[f] = B(f, function (a, k, ip) { var p = compileRe(a[0], a[2] || kwv(k, "flags", 0)); var args = [a[1]]; if (f === "split") args.push(a.length > 2 ? a[2] : kwv(k, "maxsplit", 0)); if (f === "split") { p = compileRe(a[0], kwv(k, "flags", 0)); } return ip.call(p.a[f], args, {}); });
    });
    d.sub = B("sub", function (a, k, ip) { var p = compileRe(a[0], a[4] || kwv(k, "flags", 0)); return reSub(ip, p, a[1], a[2], a.length > 3 ? num(a[3]) : num(kwv(k, "count", 0)))[0]; });
    d.subn = B("subn", function (a, k, ip) { var p = compileRe(a[0], kwv(k, "flags", 0)); return new Tuple(reSub(ip, p, a[1], a[2], a.length > 3 ? num(a[3]) : 0)); });
    Object.keys(RE_FLAGS).forEach(function (f) { d[f] = RE_FLAGS[f]; });
    return mod("re", d);
  };

  /* ================================================== subprocess */
  var CalledProcessError = excCls("CalledProcessError", EXC.Exception, "subprocess"), TimeoutExpired = excCls("TimeoutExpired", EXC.Exception, "subprocess");
  CalledProcessError.qualname = "subprocess.CalledProcessError"; TimeoutExpired.qualname = "subprocess.TimeoutExpired";
  MODS.subprocess = function (ip) {
    var PIPE = -1, STDOUT = -2, DEVNULL = -3;
    function cmdline(args, shellMode) {
      if (typeof args === "string") return args;
      var list = ip.iterate(args).map(function (x) { return str(pathArg(x)); });
      if (!list.length) raise("IndexError", "list index out of range");
      if (!shellMode && !DA.commands[list[0]] && !/^[./]/.test(list[0])) PY.osErr("FileNotFoundError", 2, "No such file or directory", list[0]);
      if (shellMode) return list.join(" ");
      return list.map(shq).join(" ");
    }
    function run(a, k) {
      var args = a[0], sh = truthy(kwv(k, "shell", false));
      if (typeof args === "string" && !sh && /\s/.test(args.trim())) PY.osErr("FileNotFoundError", 2, "No such file or directory", args);
      var line = cmdline(args, sh), r = shell(ip, line, kwv(k, "cwd", null));
      var cap = truthy(kwv(k, "capture_output", false)), so = kwv(k, "stdout", null), se = kwv(k, "stderr", null), text = truthy(kwv(k, "text", false)) || truthy(kwv(k, "universal_newlines", false)) || kwv(k, "encoding", null) !== null;
      var outV = null, errV = null;
      if (cap || so === PIPE) outV = r.out; else if (so !== DEVNULL && r.out) ip.out(r.out);
      if (cap || se === PIPE) errV = r.err; else if (se === STDOUT) { if (outV !== null) outV += r.err; else if (r.err) ip.out(r.err); } else if (se !== DEVNULL && r.err) ip.errOut(r.err);
      function wrap(x) { return x === null ? null : text ? x : new Bytes(PY.utf8Encode(x)); }
      var cp = new Native("CompletedProcess", { args: args, returncode: r.code, stdout: wrap(outV), stderr: wrap(errV) });
      cp.repr = function (i2) { return "CompletedProcess(args=" + repr(args, i2) + ", returncode=" + r.code + (outV !== null ? ", stdout=" + repr(wrap(outV), i2) : "") + (errV !== null ? ", stderr=" + repr(wrap(errV), i2) : "") + ")"; };
      cp.a.check_returncode = B("check_returncode", function () { if (r.code) cpe(args, r.code, wrap(outV), wrap(errV)); return null; });
      if (truthy(kwv(k, "check", false)) && r.code !== 0) cpe(args, r.code, wrap(outV), wrap(errV));
      return cp;
    }
    function cpe(args, code, out, err) {
      var e = PY.mkExc(CalledProcessError, [code, args]); e.d.returncode = code; e.d.cmd = args; e.d.output = out; e.d.stdout = out; e.d.stderr = err;
      e.osMsg = "Command " + repr(args) + " returned non-zero exit status " + code + ".";
      throw new PyErr(e);
    }
    return mod("subprocess", {
      PIPE: PIPE, STDOUT: STDOUT, DEVNULL: DEVNULL, CalledProcessError: CalledProcessError, TimeoutExpired: TimeoutExpired, SubprocessError: EXC.Exception,
      run: B("run", run),
      call: B("call", function (a, k) { return run(a, k).a.returncode; }),
      check_call: B("check_call", function (a, k) { k = Object.assign({}, k, { check: true }); return run(a, k).a.returncode; }),
      check_output: B("check_output", function (a, k) { k = Object.assign({}, k, { check: true, stdout: PIPE }); return run(a, k).a.stdout; }),
      getoutput: B("getoutput", function (a) { var r = shell(ip, a[0]); return (r.out + r.err).replace(/\n$/, ""); }),
      getstatusoutput: B("getstatusoutput", function (a) { var r = shell(ip, a[0]); return new Tuple([r.code, (r.out + r.err).replace(/\n$/, "")]); }),
      Popen: B("Popen", function () { raise("NotImplementedError", "subprocess.Popen is not available in this simulator — use subprocess.run(..., capture_output=True, text=True)"); })
    });
  };

  /* ================================================== time / datetime */
  function nowMs(ip) { return Date.now() + (ip.timeOffset || 0) * 1000; }
  PY.nowMs = nowMs;
  function sleep(ip, s) {
    s = num(s); if (s < 0) raise("ValueError", "sleep length must be non-negative");
    ip.timeOffset = (ip.timeOffset || 0) + s;
    if (ip.w) { var t = Math.min(300, Math.ceil(s / 2)); for (var i = 0; i < t; i++) ip.w.tick(1); }
    ip.slept = (ip.slept || 0) + s;
    if (ip.slept > 3600 * 6) throw new PY.Halt("Execution stopped: the program slept for more than 6 simulated hours (is a retry loop stuck?)");
    return null;
  }
  var DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], MONS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function p2(n) { return (n < 10 ? "0" : "") + n; }
  function strftime(d, fmt, utcOff) {
    var wd = (d.getUTCDay() + 6) % 7, start = Date.UTC(d.getUTCFullYear(), 0, 1), doy = Math.floor((d - start) / 864e5) + 1;
    var map = { Y: d.getUTCFullYear(), y: p2(d.getUTCFullYear() % 100), m: p2(d.getUTCMonth() + 1), d: p2(d.getUTCDate()), H: p2(d.getUTCHours()), I: p2(d.getUTCHours() % 12 || 12), M: p2(d.getUTCMinutes()), S: p2(d.getUTCSeconds()), f: ("00" + d.getUTCMilliseconds()).slice(-3) + "000", p: d.getUTCHours() < 12 ? "AM" : "PM", a: DAYS[wd].slice(0, 3), A: DAYS[wd], b: MONS[d.getUTCMonth()].slice(0, 3), B: MONS[d.getUTCMonth()], j: ("00" + doy).slice(-3), w: (wd + 1) % 7, Z: utcOff != null ? "UTC" : "", z: utcOff != null ? "+0000" : "", "%": "%", s: Math.floor(d / 1000), e: (d.getUTCDate() < 10 ? " " : "") + d.getUTCDate() };
    map.F = map.Y + "-" + map.m + "-" + map.d; map.T = map.H + ":" + map.M + ":" + map.S; map.D = map.m + "/" + map.d + "/" + map.y; map.c = map.a + " " + map.b + " " + map.e + " " + map.T + " " + map.Y; map.x = map.D; map.X = map.T;
    return fmt.replace(/%([A-Za-z%])/g, function (m, k) { return map[k] != null ? String(map[k]) : m; });
  }
  MODS.time = function (ip) {
    return mod("time", {
      time: B("time", function () { return F(nowMs(ip) / 1000); }),
      time_ns: B("time_ns", function () { return Math.floor(nowMs(ip)) * 1e6; }),
      sleep: B("sleep", function (a) { return sleep(ip, a[0]); }),
      perf_counter: B("perf_counter", function () { return F((ip.steps / 2e6) + (ip.timeOffset || 0)); }),
      monotonic: B("monotonic", function () { return F(1000 + (ip.steps / 2e6) + (ip.timeOffset || 0)); }),
      strftime: B("strftime", function (a) { return strftime(new Date(nowMs(ip)), a[0]); }),
      ctime: B("ctime", function () { return strftime(new Date(nowMs(ip)), "%a %b %e %H:%M:%S %Y"); }),
      localtime: B("localtime", function () { var d = new Date(nowMs(ip)); var t = new Tuple([d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()], ["tm_year", "tm_mon", "tm_mday", "tm_hour", "tm_min", "tm_sec"]); t.tname = "time.struct_time"; return t; })
    });
  };
  MODS.datetime = function (ip) {
    var TD, DT, DATE, utc = new Native("datetime.timezone", {}, { str: "UTC", repr: function () { return "datetime.timezone.utc"; } });
    function td(ms) {
      var o = new Native("datetime.timedelta", {}, { ms: ms });
      var totalS = Math.floor(ms / 1000), days = Math.floor(totalS / 86400), secs = totalS - days * 86400, micro = Math.round((ms - Math.floor(ms / 1000) * 1000) * 1000);
      o.a = { days: days, seconds: secs, microseconds: micro, total_seconds: B("total_seconds", function () { return F(ms / 1000); }) };
      o.str = function () { var h = Math.floor(secs / 3600), mi = Math.floor(secs % 3600 / 60), s = secs % 60; return (days ? days + " day" + (Math.abs(days) !== 1 ? "s" : "") + ", " : "") + h + ":" + p2(mi) + ":" + p2(s) + (micro ? "." + ("00000" + micro).slice(-6) : ""); };
      o.repr = function () { var parts = []; if (days) parts.push("days=" + days); if (secs) parts.push("seconds=" + secs); if (micro) parts.push("microseconds=" + micro); return "datetime.timedelta(" + parts.join(", ") + ")"; };
      o.cmp = function (b) { return ms - b.ms; }; o.eq = function (b) { return b instanceof Native && b.type === o.type && b.ms === ms; };
      o.neg = function () { return td(-ms); }; o.abs = function () { return td(Math.abs(ms)); };
      o.truthy = function () { return ms !== 0; };
      o.op = function (op, b, rev) {
        if (b instanceof Native && b.type === "datetime.timedelta") { if (op === "+") return td(ms + b.ms); if (op === "-") return td(rev ? b.ms - ms : ms - b.ms); if (op === "/" && !rev) return F(ms / b.ms); if (op === "//" && !rev) return Math.floor(ms / b.ms); }
        if (isNum(b)) { if (op === "*") return td(ms * num(b)); if (op === "/" && !rev) return td(ms / num(b)); if (op === "//" && !rev) return td(Math.floor(ms / num(b))); }
        return undefined;
      };
      return o;
    }
    function dt(ms, aware, dateOnly) {
      var d = new Date(ms), o = new Native(dateOnly ? "datetime.date" : "datetime.datetime", {}, { ms: ms, aware: aware, dateOnly: dateOnly });
      o.a = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), tzinfo: aware ? utc : null,
        strftime: B("strftime", function (a) { return strftime(d, a[0], aware ? 0 : null); }),
        isoformat: B("isoformat", function (a, k) { var sep = a.length ? a[0] : kwv(k, "sep", "T"); if (dateOnly) return strftime(d, "%Y-%m-%d"); var s = strftime(d, "%Y-%m-%d" + sep + "%H:%M:%S"); if (kwv(k, "timespec", "") !== "seconds" && d.getUTCMilliseconds()) s += "." + ("00" + d.getUTCMilliseconds()).slice(-3) + "000"; return s + (aware ? "+00:00" : ""); }),
        weekday: B("weekday", function () { return (d.getUTCDay() + 6) % 7; }),
        isoweekday: B("isoweekday", function () { return (d.getUTCDay() + 6) % 7 + 1; }),
        timestamp: B("timestamp", function () { return F(ms / 1000); }),
        date: B("date", function () { return dt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), false, true); }),
        replace: B("replace", function (a, k) { var n = new Date(ms); if ("year" in k) n.setUTCFullYear(num(k.year)); if ("month" in k) n.setUTCMonth(num(k.month) - 1); if ("day" in k) n.setUTCDate(num(k.day)); if ("hour" in k) n.setUTCHours(num(k.hour)); if ("minute" in k) n.setUTCMinutes(num(k.minute)); if ("second" in k) n.setUTCSeconds(num(k.second)); if ("microsecond" in k) n.setUTCMilliseconds(Math.floor(num(k.microsecond) / 1000)); return dt(+n, "tzinfo" in k ? k.tzinfo !== null : aware, dateOnly); }),
        astimezone: B("astimezone", function () { return dt(ms, true, false); }),
        ctime: B("ctime", function () { return strftime(d, "%a %b %e %H:%M:%S %Y"); })
      };
      if (!dateOnly) { o.a.hour = d.getUTCHours(); o.a.minute = d.getUTCMinutes(); o.a.second = d.getUTCSeconds(); o.a.microsecond = d.getUTCMilliseconds() * 1000; }
      o.str = function () { return dateOnly ? strftime(d, "%Y-%m-%d") : strftime(d, "%Y-%m-%d %H:%M:%S") + (d.getUTCMilliseconds() ? "." + ("00" + d.getUTCMilliseconds()).slice(-3) + "000" : "") + (aware ? "+00:00" : ""); };
      o.repr = function () { if (dateOnly) return "datetime.date(" + [o.a.year, o.a.month, o.a.day].join(", ") + ")"; var parts = [o.a.year, o.a.month, o.a.day, o.a.hour, o.a.minute]; if (o.a.second || o.a.microsecond) parts.push(o.a.second); if (o.a.microsecond) parts.push(o.a.microsecond); return "datetime.datetime(" + parts.join(", ") + (aware ? ", tzinfo=datetime.timezone.utc" : "") + ")"; };
      o.format = function (spec) { return spec ? strftime(d, spec, aware ? 0 : null) : o.str(); };
      o.cmp = function (b) { if (!!b.aware !== !!aware && !dateOnly) raise("TypeError", "can't compare offset-naive and offset-aware datetimes"); return ms - b.ms; };
      o.eq = function (b) { return b instanceof Native && b.type === o.type && b.ms === ms; };
      o.op = function (op, b, rev) {
        if (b instanceof Native && b.type === "datetime.timedelta") { if (op === "+") return dt(ms + b.ms, aware, dateOnly); if (op === "-" && !rev) return dt(ms - b.ms, aware, dateOnly); }
        if (op === "-" && b instanceof Native && b.type === o.type) { if (!!b.aware !== !!aware) raise("TypeError", "can't subtract offset-naive and offset-aware datetimes"); return td(rev ? b.ms - ms : ms - b.ms); }
        return undefined;
      };
      return o;
    }
    function parseIso(s) {
      var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(s).trim());
      if (!m) raise("ValueError", "Invalid isoformat string: " + repr(s));
      var ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), m[7] ? Math.floor(+(m[7] + "000000").slice(0, 6) / 1000) : 0);
      if (m[8] && m[8] !== "Z") { var sign = m[8][0] === "-" ? -1 : 1, hh = +m[8].slice(1, 3), mm = +m[8].slice(-2); ms -= sign * (hh * 60 + mm) * 60000; }
      return { ms: ms, aware: !!m[8] };
    }
    function strptime(s, fmt) {
      var names = [], re = "^" + fmt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%([YmdHMSbBjfpyaAzZ%])/g, function (m, k) {
        names.push(k);
        return { Y: "(\\d{4})", m: "(\\d{1,2})", d: "(\\d{1,2})", H: "(\\d{1,2})", M: "(\\d{1,2})", S: "(\\d{1,2})", b: "([A-Za-z]{3})", B: "([A-Za-z]+)", j: "(\\d{1,3})", f: "(\\d{1,6})", p: "(AM|PM|am|pm)", y: "(\\d{2})", a: "([A-Za-z]{3})", A: "([A-Za-z]+)", z: "([+-]\\d{4}|Z)", Z: "([A-Z]+)", "%": "(%)" }[k];
      }) + "$";
      var m = new RegExp(re).exec(s);
      if (!m) raise("ValueError", "time data " + repr(s) + " does not match format " + repr(fmt));
      var v = { Y: 1900, m: 1, d: 1, H: 0, M: 0, S: 0, f: 0 }, pm = null, aware = false;
      names.forEach(function (k, i) { var x = m[i + 1]; if (k === "b" || k === "B") v.m = MONS.map(function (n) { return n.slice(0, 3).toLowerCase(); }).indexOf(x.slice(0, 3).toLowerCase()) + 1; else if (k === "p") pm = x.toUpperCase() === "PM"; else if (k === "y") v.Y = 2000 + +x; else if (k === "z" || k === "Z") aware = true; else if (k === "f") v.f = +(x + "000000").slice(0, 6); else if (/[YmdHMS]/.test(k)) v[k] = +x; });
      if (pm !== null) { if (pm && v.H < 12) v.H += 12; if (!pm && v.H === 12) v.H = 0; }
      return dt(Date.UTC(v.Y, v.m - 1, v.d, v.H, v.M, v.S, Math.floor(v.f / 1000)), aware);
    }
    TD = NCls("timedelta", function (a, k) {
      var names = ["days", "seconds", "microseconds", "milliseconds", "minutes", "hours", "weeks"], mult = [864e5, 1000, 0.001, 1, 60000, 3600000, 6048e5], ms = 0;
      names.forEach(function (n, i) { var v = i < a.length ? a[i] : kwv(k, n, 0); ms += num(v) * mult[i]; });
      return td(ms);
    }, function (v) { return v.type === "datetime.timedelta"; });
    function nowDt(k, a) { var tz = a && a.length ? a[0] : kwv(k, "tz", null); return dt(nowMs(ip), tz !== null && tz !== undefined); }
    DT = NCls("datetime", function (a, k) {
      var names = ["year", "month", "day", "hour", "minute", "second", "microsecond"], v = names.map(function (n, i) { return num(i < a.length ? a[i] : kwv(k, n, i < 3 ? null : 0)); });
      if (v[0] === null || v[1] === null || v[2] === null) raise("TypeError", "function missing required argument 'year' (pos 1)");
      if (v[1] < 1 || v[1] > 12) raise("ValueError", "month must be in 1..12");
      if (v[2] < 1 || v[2] > 31) raise("ValueError", "day is out of range for month");
      return dt(Date.UTC(v[0], v[1] - 1, v[2], v[3], v[4], v[5], Math.floor(v[6] / 1000)), kwv(k, "tzinfo", null) !== null);
    }, function (v) { return v.type === "datetime.datetime"; }, {
      now: B("now", function (a, k) { return nowDt(k, a); }),
      utcnow: B("utcnow", function () { return dt(nowMs(ip), false); }),
      today: B("today", function () { return dt(nowMs(ip), false); }),
      fromisoformat: B("fromisoformat", function (a) { var r = parseIso(a[0]); return dt(r.ms, r.aware); }),
      strptime: B("strptime", function (a) { return strptime(String(a[0]), String(a[1])); }),
      fromtimestamp: B("fromtimestamp", function (a, k) { return dt(num(a[0]) * 1000, (a.length > 1 ? a[1] : kwv(k, "tz", null)) !== null); }),
      combine: B("combine", function (a) { return dt(a[0].ms, false); })
    });
    DATE = NCls("date", function (a) { return dt(Date.UTC(num(a[0]), num(a[1]) - 1, num(a[2])), false, true); }, function (v) { return v.type === "datetime.date" || v.type === "datetime.datetime"; }, {
      today: B("today", function () { var d = new Date(nowMs(ip)); return dt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), false, true); }),
      fromisoformat: B("fromisoformat", function (a) { var r = parseIso(a[0]); return dt(r.ms, false, true); })
    });
    var TZ = NCls("timezone", function () { return utc; }, function (v) { return v === utc; }, { utc: utc });
    return mod("datetime", { datetime: DT, date: DATE, timedelta: TD, timezone: TZ, UTC: utc, MINYEAR: 1, MAXYEAR: 9999 });
  };

  /* ================================================== collections & co. */
  MODS.collections = function (ip) {
    var CounterCls = NCls("Counter", function (a, k) { var d = new Dict(); d.counter = true; d.typeCls = CounterCls; if (a.length) PY.countInto(ip, d, a[0]); Object.keys(k).forEach(function (x) { dictSet(d, x, k[x]); }); return d; }, null);
    CounterCls.dictLike = function (v) { return !!v.counter; };
    var DD = NCls("defaultdict", function (a) { var d = new Dict(); d.factory = a.length ? a[0] : null; d.typeCls = DD; if (a.length > 1) PY.fillDict(ip, d, a[1]); return d; }, null);
    DD.dictLike = function (v) { return v.factory !== undefined; };
    var OD = NCls("OrderedDict", function (a, k) { var d = PY.TYPES.dict.native.call(ip, a, k); return d; }, null);
    OD.dictLike = function () { return true; };
    function deque(a, k) {
      var items = a.length && a[0] !== null ? ip.iterate(a[0]) : [], maxlen = a.length > 1 ? a[1] : kwv(k, "maxlen", null);
      function trim(left) { if (maxlen !== null) while (items.length > num(maxlen)) { if (left) items.pop(); else items.shift(); } }
      trim(false);
      var q = new Native("collections.deque", {}, { iter: function () { return items.slice(); }, len: function () { return items.length; }, getitem: function (i) { var n = num(i); if (n < 0) n += items.length; if (n < 0 || n >= items.length) raise("IndexError", "deque index out of range"); return items[n]; }, contains: function (x) { return items.some(function (y) { return PY.eq(x, y, ip); }); }, truthy: function () { return items.length > 0; } });
      q.repr = function (i2) { return "deque(" + repr(items, i2) + (maxlen !== null ? ", maxlen=" + maxlen : "") + ")"; };
      q.a = { maxlen: maxlen,
        append: B("append", function (x) { items.push(x[0]); trim(false); return null; }), appendleft: B("appendleft", function (x) { items.unshift(x[0]); trim(true); return null; }),
        pop: B("pop", function () { if (!items.length) raise("IndexError", "pop from an empty deque"); return items.pop(); }), popleft: B("popleft", function () { if (!items.length) raise("IndexError", "pop from an empty deque"); return items.shift(); }),
        extend: B("extend", function (x) { ip.iterate(x[0]).forEach(function (y) { items.push(y); }); trim(false); return null; }), clear: B("clear", function () { items.length = 0; return null; }),
        rotate: B("rotate", function (x) { var n = x.length ? num(x[0]) : 1; for (var i = 0; i < Math.abs(n); i++) { if (n > 0) items.unshift(items.pop()); else items.push(items.shift()); } return null; })
      };
      return q;
    }
    function namedtuple(a, k) {
      var name = a[0], fields = typeof a[1] === "string" ? a[1].replace(/,/g, " ").split(/\s+/).filter(Boolean) : ip.iterate(a[1]);
      var defaults = kwv(k, "defaults", null), dflt = defaults ? ip.iterate(defaults) : [];
      var c = NCls(name, function (args, kw) {
        var vals = fields.map(function (f, i) { if (i < args.length) return args[i]; if (f in kw) return kw[f]; var di = i - (fields.length - dflt.length); if (di >= 0) return dflt[di]; raise("TypeError", name + ".__new__() missing 1 required positional argument: '" + f + "'"); });
        var t = new Tuple(vals, fields); t.tname = name; return t;
      }, function (v) { return v instanceof Tuple && v.tname === name; });
      c.d._fields = new Tuple(fields);
      return c;
    }
    return mod("collections", { Counter: CounterCls, defaultdict: DD, OrderedDict: OD, deque: NCls("deque", deque), namedtuple: B("namedtuple", namedtuple), ChainMap: OD, abc: mod("collections.abc", { Mapping: PY.TYPES.dict, Iterable: PY.TYPES.object, Sequence: PY.TYPES.list, Callable: PY.TYPES.object }) });
  };
  MODS.math = function () {
    function f1(name, fn, intRes) { return B(name, function (a) { var v = a[0]; if (!isNum(v)) raise("TypeError", "must be real number, not " + typeName(v)); var r = fn(num(v), a[1] !== undefined ? num(a[1]) : undefined); if (r !== r && name !== "nan") raise("ValueError", "math domain error"); return intRes ? r : F(r); }); }
    return mod("math", {
      pi: F(Math.PI), e: F(Math.E), tau: F(2 * Math.PI), inf: F(Infinity), nan: F(NaN),
      sqrt: f1("sqrt", function (x) { return x < 0 ? NaN : Math.sqrt(x); }), floor: f1("floor", Math.floor, true), ceil: f1("ceil", Math.ceil, true), trunc: f1("trunc", Math.trunc, true),
      fabs: f1("fabs", Math.abs), exp: f1("exp", Math.exp), log2: f1("log2", Math.log2), log10: f1("log10", Math.log10),
      log: f1("log", function (x, b) { if (x <= 0) return NaN; return b === undefined ? Math.log(x) : Math.log(x) / Math.log(b); }),
      pow: f1("pow", Math.pow), sin: f1("sin", Math.sin), cos: f1("cos", Math.cos), tan: f1("tan", Math.tan), atan2: f1("atan2", Math.atan2),
      isnan: B("isnan", function (a) { return num(a[0]) !== num(a[0]); }), isinf: B("isinf", function (a) { return Math.abs(num(a[0])) === Infinity; }), isfinite: B("isfinite", function (a) { return isFinite(num(a[0])); }),
      isclose: B("isclose", function (a, k) { var x = num(a[0]), y = num(a[1]), rt = num(kwv(k, "rel_tol", F(1e-9))), at = num(kwv(k, "abs_tol", 0)); return Math.abs(x - y) <= Math.max(rt * Math.max(Math.abs(x), Math.abs(y)), at); }),
      gcd: B("gcd", function (a) { var x = Math.abs(num(a[0])), y = Math.abs(num(a[1])); while (y) { var t = y; y = x % y; x = t; } return x; }),
      factorial: B("factorial", function (a) { var n = num(a[0]); if (n < 0) raise("ValueError", "factorial() not defined for negative values"); var r = 1; for (var i = 2; i <= n; i++) r *= i; return r; }),
      prod: B("prod", function (a, k, ip) { return ip.iterate(a[0]).reduce(function (x, y) { return ip.binop("*", x, y); }, 1); }),
      fsum: B("fsum", function (a, k, ip) { return F(ip.iterate(a[0]).reduce(function (x, y) { return x + num(y); }, 0)); }),
      hypot: B("hypot", function (a) { return F(Math.hypot.apply(null, a.map(num))); }),
      comb: B("comb", function (a) { var n = num(a[0]), r = num(a[1]), c = 1; for (var i = 1; i <= r; i++) c = c * (n - r + i) / i; return Math.round(c); })
    });
  };
  function rng(ip) {
    if (ip.rngSeed == null) return Math.random();
    var t = ip.rngSeed += 0x6D2B79F5; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  MODS.random = function (ip) {
    return mod("random", {
      seed: B("seed", function (a) { var s = a.length ? a[0] : 0; ip.rngSeed = typeof s === "string" ? s.split("").reduce(function (h, c) { return (h * 31 + c.charCodeAt(0)) | 0; }, 7) : num(s) | 0; return null; }),
      random: B("random", function () { return F(rng(ip)); }),
      uniform: B("uniform", function (a) { return F(num(a[0]) + rng(ip) * (num(a[1]) - num(a[0]))); }),
      randint: B("randint", function (a) { var lo = num(a[0]), hi = num(a[1]); if (lo > hi) raise("ValueError", "empty range in randrange(" + lo + ", " + (hi + 1) + ")"); return lo + Math.floor(rng(ip) * (hi - lo + 1)); }),
      randrange: B("randrange", function (a) { var lo = a.length > 1 ? num(a[0]) : 0, hi = a.length > 1 ? num(a[1]) : num(a[0]), st = a.length > 2 ? num(a[2]) : 1; return lo + st * Math.floor(rng(ip) * Math.ceil((hi - lo) / st)); }),
      choice: B("choice", function (a, k, i2) { var it = i2.iterate(a[0]); if (!it.length) raise("IndexError", "Cannot choose from an empty sequence"); return it[Math.floor(rng(ip) * it.length)]; }),
      choices: B("choices", function (a, k, i2) { var it = i2.iterate(a[0]), n = num(kwv(k, "k", 1)), out = []; for (var i = 0; i < n; i++) out.push(it[Math.floor(rng(ip) * it.length)]); return out; }),
      sample: B("sample", function (a, k, i2) { var it = i2.iterate(a[0]), n = num(a.length > 1 ? a[1] : kwv(k, "k", 1)); if (n > it.length) raise("ValueError", "Sample larger than population or is negative"); for (var i = it.length - 1; i > 0; i--) { var j = Math.floor(rng(ip) * (i + 1)), t = it[i]; it[i] = it[j]; it[j] = t; } return it.slice(0, n); }),
      shuffle: B("shuffle", function (a) { var it = a[0]; for (var i = it.length - 1; i > 0; i--) { var j = Math.floor(rng(ip) * (i + 1)), t = it[i]; it[i] = it[j]; it[j] = t; } return null; })
    });
  };
  MODS.itertools = function (ip) {
    return mod("itertools", {
      chain: (function () { var c = B("chain", function (a) { var out = []; a.forEach(function (x) { out = out.concat(ip.iterate(x)); }); return new Iter(out, "itertools.chain"); }); return c; })(),
      islice: B("islice", function (a) { var it = ip.iterate(a[0]), st = a.length > 2 ? num(a[1] || 0) : 0, en = a.length > 2 ? a[2] : a[1], step = a.length > 3 ? num(a[3]) : 1, out = []; for (var i = st; i < (en === null ? it.length : Math.min(num(en), it.length)); i += step) out.push(it[i]); return new Iter(out, "itertools.islice"); }),
      product: B("product", function (a, k) { var lists = a.map(function (x) { return ip.iterate(x); }), rep = num(kwv(k, "repeat", 1)), all = []; for (var r = 0; r < rep; r++) all = all.concat(lists); var out = [[]]; all.forEach(function (l) { var n = []; out.forEach(function (p) { l.forEach(function (x) { n.push(p.concat([x])); }); }); out = n; }); return new Iter(out.map(function (p) { return new Tuple(p); }), "itertools.product"); }),
      permutations: B("permutations", function (a) { var it = ip.iterate(a[0]), r = a.length > 1 ? num(a[1]) : it.length, out = []; (function rec(p, rest) { if (p.length === r) { out.push(new Tuple(p)); return; } rest.forEach(function (x, i) { rec(p.concat([x]), rest.slice(0, i).concat(rest.slice(i + 1))); }); })([], it); return new Iter(out, "itertools.permutations"); }),
      combinations: B("combinations", function (a) { var it = ip.iterate(a[0]), r = num(a[1]), out = []; (function rec(st, p) { if (p.length === r) { out.push(new Tuple(p)); return; } for (var i = st; i < it.length; i++) rec(i + 1, p.concat([it[i]])); })(0, []); return new Iter(out, "itertools.combinations"); }),
      groupby: B("groupby", function (a, k) { var it = ip.iterate(a[0]), key = a.length > 1 ? a[1] : kwv(k, "key", null), out = [], cur = null; it.forEach(function (x) { var kv = key ? ip.call(key, [x]) : x; if (cur && PY.eq(cur[0], kv, ip)) cur[1].push(x); else { cur = [kv, [x]]; out.push(cur); } }); return new Iter(out.map(function (g) { return new Tuple([g[0], new Iter(g[1], "itertools._grouper")]); }), "itertools.groupby"); }),
      accumulate: B("accumulate", function (a) { var it = ip.iterate(a[0]), f = a[1], out = [], acc; it.forEach(function (x, i) { acc = i === 0 ? x : f ? ip.call(f, [acc, x]) : ip.binop("+", acc, x); out.push(acc); }); return new Iter(out, "itertools.accumulate"); }),
      zip_longest: B("zip_longest", function (a, k) { var ls = a.map(function (x) { return ip.iterate(x); }), n = Math.max.apply(null, ls.map(function (l) { return l.length; })), fv = kwv(k, "fillvalue", null), out = []; for (var i = 0; i < n; i++) out.push(new Tuple(ls.map(function (l) { return i < l.length ? l[i] : fv; }))); return new Iter(out, "itertools.zip_longest"); }),
      repeat: B("repeat", function (a, k) { var n = a.length > 1 ? num(a[1]) : num(kwv(k, "times", 1000)), out = []; for (var i = 0; i < n; i++) out.push(a[0]); return new Iter(out, "itertools.repeat"); }),
      count: B("count", function (a) { var st = a.length ? num(a[0]) : 0, step = a.length > 1 ? num(a[1]) : 1, out = []; for (var i = 0; i < 10000; i++) out.push(st + i * step); return new Iter(out, "itertools.count"); })
    });
  };
  MODS.functools = function (ip) {
    function ident(a) { return a[0]; }
    return mod("functools", {
      reduce: B("reduce", function (a) { var it = ip.iterate(a[1]), acc; if (a.length > 2) acc = a[2]; else { if (!it.length) raise("TypeError", "reduce() of empty iterable with no initial value"); acc = it.shift(); } it.forEach(function (x) { acc = ip.call(a[0], [acc, x]); }); return acc; }),
      partial: B("partial", function (a, k) { var f = a[0], pre = a.slice(1), pk = k; return new Native("functools.partial", {}, { call: function (args, kw, i2) { return i2.call(f, pre.concat(args), Object.assign({}, pk, kw)); } }); }),
      lru_cache: B("lru_cache", function (a) { if (a.length && (a[0] instanceof Func)) return a[0]; return B("decorator", ident); }),
      cache: B("cache", ident),
      wraps: B("wraps", function () { return B("decorator", ident); }),
      total_ordering: B("total_ordering", ident),
      cmp_to_key: B("cmp_to_key", function (a) { var f = a[0]; return B("key", function (x) { var v = x[0]; return new Native("functools.KeyWrapper", {}, { v: v, cmp: function (b) { return num(ip.call(f, [v, b.v])); } }); }); })
    });
  };
  MODS.copy = function (ip) {
    function deep(v, memo) {
      if (Array.isArray(v)) return v.map(function (x) { return deep(x, memo); });
      if (v instanceof Tuple) { var t = new Tuple(v.items.map(function (x) { return deep(x, memo); }), v.fields); t.tname = v.tname; return t; }
      if (v instanceof Dict) { var d = PY.typeMethods(v).copy([], {}, ip, v); d.m.forEach(function (kv) { kv[1] = deep(kv[1], memo); }); return d; }
      if (v instanceof PY.Set) return setFrom(setItems(v), v.frozen);
      if (v instanceof Inst) { var o = new Inst(v.cls); Object.keys(v.d).forEach(function (k) { o.d[k] = deep(v.d[k], memo); }); return o; }
      return v;
    }
    return mod("copy", {
      copy: B("copy", function (a) { var v = a[0]; if (Array.isArray(v)) return v.slice(); if (v instanceof Dict) return PY.typeMethods(v).copy([], {}, ip, v); if (v instanceof PY.Set) return setFrom(setItems(v)); if (v instanceof Inst) { var o = new Inst(v.cls); Object.keys(v.d).forEach(function (k) { o.d[k] = v.d[k]; }); return o; } return v; }),
      deepcopy: B("deepcopy", function (a) { return deep(a[0], {}); })
    });
  };
  MODS.statistics = function (ip) {
    function nums(a) { var it = ip.iterate(a[0]).map(num); if (!it.length) throwExc(StatErr, "mean requires at least one data point"); return it; }
    var StatErr = excCls("StatisticsError", EXC.ValueError, "statistics");
    function mean(x) { return x.reduce(function (s, v) { return s + v; }, 0) / x.length; }
    function sd(x, pop) { var m = mean(x); if (x.length < 2 && !pop) throwExc(StatErr, "stdev requires at least two data points"); return Math.sqrt(x.reduce(function (s, v) { return s + (v - m) * (v - m); }, 0) / (x.length - (pop ? 0 : 1))); }
    return mod("statistics", {
      StatisticsError: StatErr,
      mean: B("mean", function (a) { var x = nums(a), r = mean(x); var allInt = ip.iterate(a[0]).every(isInt); return allInt && Number.isInteger(r) ? r : F(r); }),
      fmean: B("fmean", function (a) { return F(mean(nums(a))); }),
      median: B("median", function (a) { var x = nums(a).sort(function (p, q) { return p - q; }), n = x.length; if (n % 2) { var v = ip.iterate(a[0]).slice().sort(function (p, q) { return num(p) - num(q); })[(n - 1) / 2]; return v; } return F((x[n / 2 - 1] + x[n / 2]) / 2); }),
      mode: B("mode", function (a) { var it = ip.iterate(a[0]), c = {}, best = null, bc = 0; it.forEach(function (v) { var h = PY.hkey(v); c[h] = (c[h] || 0) + 1; if (c[h] > bc) { bc = c[h]; best = v; } }); return best; }),
      stdev: B("stdev", function (a) { return F(sd(nums(a), false)); }),
      pstdev: B("pstdev", function (a) { return F(sd(nums(a), true)); }),
      quantiles: B("quantiles", function (a, k) { var x = nums(a).sort(function (p, q) { return p - q; }), n = num(kwv(k, "n", 4)), out = []; for (var i = 1; i < n; i++) { var pos = i * (x.length + 1) / n - 1, lo = Math.max(0, Math.min(x.length - 1, Math.floor(pos))), hi = Math.min(x.length - 1, lo + 1); out.push(F(x[lo] + (x[hi] - x[lo]) * (pos - Math.floor(pos)))); } return out; })
    });
  };
  MODS.string = function () {
    return mod("string", { ascii_letters: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", ascii_lowercase: "abcdefghijklmnopqrstuvwxyz", ascii_uppercase: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", digits: "0123456789", hexdigits: "0123456789abcdefABCDEF", punctuation: "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~", whitespace: " \t\n\r\x0b\x0c", printable: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~ \t\n\r\x0b\x0c",
      Template: NCls("Template", function (a) { var t = a[0]; return new Native("string.Template", { template: t, substitute: B("substitute", function (x, k) { var m = x.length ? x[0] : null; return t.replace(/\$(\$|\{(\w+)\}|(\w+))/g, function (s, all, b, c) { if (all === "$") return "$"; var key = b || c, v = m ? dictGet(m, key) : k[key]; if (v === undefined) v = k[key]; if (v === undefined) throw new PyErr(PY.mkExc(EXC.KeyError, [key])); return str(v); }); }), safe_substitute: B("safe_substitute", function (x, k) { var m = x.length ? x[0] : null; return t.replace(/\$(\{(\w+)\}|(\w+))/g, function (s, all, b, c) { var key = b || c, v = m ? dictGet(m, key) : k[key]; if (v === undefined) v = k[key]; return v === undefined ? s : str(v); }); }) }); }) });
  };
  MODS.textwrap = function () {
    function dedent(s) { var lines = s.split("\n"), ind = null; lines.forEach(function (l) { if (!l.trim()) return; var n = /^[ \t]*/.exec(l)[0].length; ind = ind === null ? n : Math.min(ind, n); }); return lines.map(function (l) { return l.trim() ? l.slice(ind || 0) : l.replace(/^[ \t]+$/, ""); }).join("\n"); }
    function wrap(s, w) { var out = [], cur = ""; s.split(/\s+/).filter(Boolean).forEach(function (word) { if (cur && (cur + " " + word).length > w) { out.push(cur); cur = word; } else cur = cur ? cur + " " + word : word; }); if (cur) out.push(cur); return out; }
    return mod("textwrap", {
      dedent: B("dedent", function (a) { return dedent(a[0]); }),
      indent: B("indent", function (a) { return a[0].split("\n").map(function (l) { return l.trim() ? a[1] + l : l; }).join("\n"); }),
      wrap: B("wrap", function (a, k) { return wrap(a[0], num(a.length > 1 ? a[1] : kwv(k, "width", 70))); }),
      fill: B("fill", function (a, k) { return wrap(a[0], num(a.length > 1 ? a[1] : kwv(k, "width", 70))).join("\n"); }),
      shorten: B("shorten", function (a, k) { var w = num(a.length > 1 ? a[1] : kwv(k, "width", 70)), s = a[0].split(/\s+/).join(" "), ph = kwv(k, "placeholder", " [...]"); if (s.length <= w) return s; var words = s.split(" "), out = ""; for (var i = 0; i < words.length; i++) { var nx = out ? out + " " + words[i] : words[i]; if ((nx + ph).length > w) break; out = nx; } return out + ph; })
    });
  };
  MODS.typing = function () {
    var any = new Native("typing._SpecialForm", {}, { getitem: function () { return any; }, call: function (a) { return a[0]; }, str: "typing.Any" });
    var d = {};
    ["Any", "List", "Dict", "Optional", "Union", "Tuple", "Set", "FrozenSet", "Callable", "Iterable", "Iterator", "Generator", "Sequence", "Mapping", "Type", "Literal", "Final", "ClassVar", "TypedDict", "Protocol", "NoReturn", "Annotated", "Self", "IO", "TextIO"].forEach(function (n) { d[n] = any; });
    d.TYPE_CHECKING = false;
    d.cast = B("cast", function (a) { return a[1]; });
    d.NamedTuple = PY.TYPES.tuple;
    d.TypeVar = B("TypeVar", function () { return any; });
    return mod("typing", d);
  };
  MODS.dataclasses = function (ip) {
    var MISSING = new Native("dataclasses._MISSING_TYPE", {}, { str: "<dataclasses._MISSING_TYPE object>" });
    function fieldObj(k) { return new Native("dataclasses.Field", {}, { isField: true, dflt: kwv(k, "default", MISSING), factory: kwv(k, "default_factory", MISSING), reprOn: truthy(kwv(k, "repr", true)) }); }
    function make(cls, opts) {
      var fields = (cls.ann || []).map(function (an) { var dv = cls.d[an.name], f = { name: an.name, dflt: MISSING, factory: MISSING, reprOn: true }; if (dv instanceof Native && dv.isField) { f.dflt = dv.dflt; f.factory = dv.factory; f.reprOn = dv.reprOn; delete cls.d[an.name]; if (f.dflt !== MISSING) cls.d[an.name] = f.dflt; } else if (an.hasDefault) f.dflt = dv; return f; });
      // inherit fields from dataclass bases
      cls.bases.forEach(function (b) { if (b.dcFields) fields = b.dcFields.concat(fields.filter(function (f) { return !b.dcFields.some(function (g) { return g.name === f.name; }); })); });
      cls.dcFields = fields;
      if ([Array, Dict].some(function () { return false; })) {}
      fields.forEach(function (f) { if (Array.isArray(f.dflt) || f.dflt instanceof Dict) raise("ValueError", "mutable default " + typeName(f.dflt) + " for field " + f.name + " is not allowed: use default_factory"); });
      cls.d.__init__ = new Builtin("__init__", function (args, kw, i2) {
        var self = args[0], pos = args.slice(1);
        if (pos.length > fields.length) raise("TypeError", cls.name + ".__init__() takes " + (fields.length + 1) + " positional arguments but " + (pos.length + 1) + " were given");
        fields.forEach(function (f, i) {
          var v;
          if (i < pos.length) v = pos[i]; else if (f.name in kw) v = kw[f.name]; else if (f.factory !== MISSING) v = i2.call(f.factory, []); else if (f.dflt !== MISSING) v = f.dflt;
          else raise("TypeError", cls.name + ".__init__() missing 1 required positional argument: '" + f.name + "'");
          self.d[f.name] = v;
        });
        Object.keys(kw).forEach(function (k) { if (!fields.some(function (f) { return f.name === k; })) raise("TypeError", cls.name + ".__init__() got an unexpected keyword argument '" + k + "'"); });
        var post = PY.findAttr(cls, "__post_init__"); if (post) i2.call(post, [self]);
        if (opts.frozen) self.frozen = true;
        return null;
      });
      if (!Object.prototype.hasOwnProperty.call(cls.d, "__repr__")) cls.d.__repr__ = new Builtin("__repr__", function (args, kw, i2) { var s = args[0]; return cls.name + "(" + fields.filter(function (f) { return f.reprOn; }).map(function (f) { return f.name + "=" + repr(s.d[f.name], i2); }).join(", ") + ")"; });
      if (!Object.prototype.hasOwnProperty.call(cls.d, "__eq__")) cls.d.__eq__ = new Builtin("__eq__", function (args, kw, i2) { var a = args[0], b = args[1]; if (!(b instanceof Inst) || b.cls !== a.cls) return false; return fields.every(function (f) { return PY.eq(a.d[f.name], b.d[f.name], i2); }); });
      if (opts.order) { cls.d.__lt__ = new Builtin("__lt__", function (args, kw, i2) { return PY.cmp(new Tuple(fields.map(function (f) { return args[0].d[f.name]; })), new Tuple(fields.map(function (f) { return args[1].d[f.name]; })), "<", i2) < 0; }); }
      return cls;
    }
    var dataclass = B("dataclass", function (a, k) { if (a.length && a[0] instanceof Cls) return make(a[0], {}); return B("dataclass", function (b) { return make(b[0], { frozen: truthy(kwv(k, "frozen", false)), order: truthy(kwv(k, "order", false)) }); }); });
    function asdict(v) { if (v instanceof Inst && v.cls.dcFields) return dictFrom(v.cls.dcFields.map(function (f) { return [f.name, asdict(v.d[f.name])]; })); if (Array.isArray(v)) return v.map(asdict); return v; }
    return mod("dataclasses", { dataclass: dataclass, field: B("field", function (a, k) { return fieldObj(k); }), asdict: B("asdict", function (a) { if (!(a[0] instanceof Inst) || !a[0].cls.dcFields) raise("TypeError", "asdict() should be called on dataclass instances"); return asdict(a[0]); }), astuple: B("astuple", function (a) { return new Tuple(a[0].cls.dcFields.map(function (f) { return a[0].d[f.name]; })); }), fields: B("fields", function (a) { var c = a[0] instanceof Inst ? a[0].cls : a[0]; return new Tuple((c.dcFields || []).map(function (f) { return new Native("dataclasses.Field", { name: f.name }); })); }), MISSING: MISSING, is_dataclass: B("is_dataclass", function (a) { var c = a[0] instanceof Inst ? a[0].cls : a[0]; return !!(c && c.dcFields); }) });
  };
  MODS.enum = function (ip) {
    var Enum = new Cls("Enum", []); Enum.builtin = true;
    Enum.d.__enum = true;
    return mod("enum", { Enum: Enum, IntEnum: Enum, StrEnum: Enum, auto: B("auto", function () { return ++ip.autoN || (ip.autoN = 1); }) });
  };

  /* ================================================== files & system */
  MODS.pathlib = function (ip) {
    var w = ip.w, PathCls;
    function P(p) {
      p = p === "" ? "." : p.length > 1 ? p.replace(/\/+$/, "") : p;
      var o = new Native("PosixPath", {}, { p: p });
      function abs() { return w.fs.norm(p, ip.cwd); }
      function node() { return w.fs.get(abs()); }
      var name = p === "/" ? "" : p.slice(p.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
      o.str = p; o.repr = function () { return "PosixPath(" + repr(p) + ")"; };
      o.eq = function (b) { return b instanceof Native && b.type === "PosixPath" && b.p === p; };
      o.cmp = function (b) { return p < b.p ? -1 : p > b.p ? 1 : 0; };
      o.op = function (op, b, rev) { if (op === "/") { b = pathArg(b); return rev ? P(b.replace(/\/$/, "") + "/" + p) : P(b[0] === "/" ? b : (p === "." ? b : p.replace(/\/$/, "") + "/" + b)); } return undefined; };
      o.a = {
        name: name, suffix: dot > 0 ? name.slice(dot) : "", stem: dot > 0 ? name.slice(0, dot) : name,
        suffixes: name.split(".").slice(1).map(function (s) { return "." + s; }),
        parts: new Tuple((p[0] === "/" ? ["/"] : []).concat(p.split("/").filter(Boolean))),
        exists: B("exists", function () { return !!node(); }),
        is_file: B("is_file", function () { var n = node(); return !!n && n.type === "file"; }),
        is_dir: B("is_dir", function () { var n = node(); return !!n && n.type === "dir"; }),
        is_absolute: B("is_absolute", function () { return p[0] === "/"; }),
        read_text: B("read_text", function () { var f = PY.openFile(ip, p, "r"); return ip.call(f.a.read, []); }),
        read_bytes: B("read_bytes", function () { var f = PY.openFile(ip, p, "rb"); return ip.call(f.a.read, []); }),
        write_text: B("write_text", function (a) { var f = PY.openFile(ip, p, "w"); return ip.call(f.a.write, [a[0]]); }),
        write_bytes: B("write_bytes", function (a) { var f = PY.openFile(ip, p, "wb"); return ip.call(f.a.write, [a[0]]); }),
        open: B("open", function (a, k) { return PY.openFile(ip, p, a.length ? a[0] : kwv(k, "mode", "r")); }),
        touch: B("touch", function () { if (!node()) w.fs.write(abs(), "", { owner: w.user }); return null; }),
        mkdir: B("mkdir", function (a, k) { var n = node(); if (n) { if (truthy(kwv(k, "exist_ok", false))) return null; PY.osErr("FileExistsError", 17, "File exists", p); } var par = w.fs.parent(abs()); if (!par.dir && !truthy(kwv(k, "parents", false))) PY.osErr("FileNotFoundError", 2, "No such file or directory", p); w.fs.mkdirp(abs(), w.user); w.changed("fs"); return null; }),
        unlink: B("unlink", function (a, k) { if (!node()) { if (truthy(kwv(k, "missing_ok", false))) return null; PY.osErr("FileNotFoundError", 2, "No such file or directory", p); } w.fs.remove(abs()); return null; }),
        rmdir: B("rmdir", function () { w.fs.remove(abs()); return null; }),
        rename: B("rename", function (a) { var n = node(), dst = w.fs.norm(pathArg(a[0]), ip.cwd), par = w.fs.parent(dst); par.dir.children[par.name] = n; w.fs.remove(abs()); return P(pathArg(a[0])); }),
        iterdir: B("iterdir", function () { var n = node(); if (!n) PY.osErr("FileNotFoundError", 2, "No such file or directory", p); return new Iter(Object.keys(n.children).sort().map(function (k) { return P(p === "." ? k : p + "/" + k); }), "generator"); }),
        glob: B("glob", function (a) { return new Iter(globPaths(ip, (p === "." ? "" : p + "/") + a[0], true).map(P), "generator"); }),
        rglob: B("rglob", function (a) { return new Iter(globPaths(ip, (p === "." ? "" : p + "/") + "**/" + a[0], true).map(P), "generator"); }),
        resolve: B("resolve", function () { return P(abs()); }), absolute: B("absolute", function () { return P(abs()); }),
        expanduser: B("expanduser", function () { return P(p === "~" || p.indexOf("~/") === 0 ? w.env.HOME + p.slice(1) : p); }),
        joinpath: B("joinpath", function (a) { var r = o; a.forEach(function (x) { r = r.op("/", x); }); return r; }),
        with_suffix: B("with_suffix", function (a) { return P(p.slice(0, p.length - (dot > 0 ? name.length - dot : 0)) + a[0]); }),
        with_name: B("with_name", function (a) { return P(p.slice(0, p.length - name.length) + a[0]); }),
        stat: B("stat", function () { return ip.call(ip.importModule("os").d.stat, [p]); }),
        relative_to: B("relative_to", function (a) { var b = pathArg(a[0]).replace(/\/$/, ""); if (p.indexOf(b + "/") !== 0) raise("ValueError", repr(p) + " is not in the subpath of " + repr(b)); return P(p.slice(b.length + 1)); }),
        as_posix: B("as_posix", function () { return p; })
      };
      o.getattr = function (n2) { if (n2 === "parent") { var i = p.lastIndexOf("/"); return P(i < 0 ? "." : i === 0 ? "/" : p.slice(0, i)); } if (n2 === "parents") { var out = [], cur = o; while (true) { var par = cur.getattr("parent"); if (par.p === cur.p) break; out.push(par); cur = par; if (par.p === "." || par.p === "/") break; } return new Tuple(out); } return undefined; };
      return o;
    }
    PathCls = NCls("Path", function (a) { var parts = a.length ? a.map(pathArg) : ["."], p = parts.reduce(function (acc, x) { return x[0] === "/" ? x : acc === "." ? x : acc.replace(/\/$/, "") + "/" + x; }, "."); return P(p); }, function (v) { return v.type === "PosixPath"; }, {
      cwd: B("cwd", function () { return P(ip.cwd); }), home: B("home", function () { return P(w.env.HOME); })
    });
    return mod("pathlib", { Path: PathCls, PosixPath: PathCls, PurePath: PathCls });
  };
  function globPaths(ip, pattern, recursive) {
    var w = ip.w, absPat = pattern[0] === "/", segs = pattern.split("/").filter(function (s, i) { return s !== "" || i === 0 && absPat; }), out = [];
    var start = absPat ? "/" : ip.cwd;
    if (absPat) segs = segs.filter(Boolean);
    (function rec(dirAbs, rel, i) {
      if (i >= segs.length) { out.push(rel); return; }
      var seg = segs[i], n = w.fs.get(dirAbs);
      if (!n || n.type !== "dir") return;
      if (seg === "**" && recursive) {
        rec(dirAbs, rel, i + 1);
        Object.keys(n.children).sort().forEach(function (k) { if (k[0] === "." || n.children[k].type !== "dir") return; rec((dirAbs === "/" ? "" : dirAbs) + "/" + k, rel ? rel + "/" + k : (absPat ? "/" + k : k), i); });
        return;
      }
      var re = DA.globRe(seg);
      Object.keys(n.children).sort().forEach(function (k) {
        if (!re.test(k) || (k[0] === "." && seg[0] !== ".")) return;
        if (i < segs.length - 1 && n.children[k].type !== "dir") return;
        rec((dirAbs === "/" ? "" : dirAbs) + "/" + k, rel ? rel + "/" + k : (absPat ? "/" + k : k), i + 1);
      });
    })(start, "", 0);
    return out.filter(function (v, i, a) { return a.indexOf(v) === i; });
  }
  MODS.glob = function (ip) { return mod("glob", { glob: B("glob", function (a, k) { return globPaths(ip, pathArg(a[0]), truthy(kwv(k, "recursive", false))); }), iglob: B("iglob", function (a, k) { return new Iter(globPaths(ip, pathArg(a[0]), truthy(kwv(k, "recursive", false))), "generator"); }) }); };
  MODS.shutil = function (ip) {
    var w = ip.w;
    function abs(p) { return w.fs.norm(pathArg(p), ip.cwd); }
    function copyNode(src, dst) { var n = w.fs.get(abs(src)); if (!n) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(src)); var d = abs(dst), dn = w.fs.get(d); if (dn && dn.type === "dir") d = d + "/" + abs(src).split("/").pop(); w.fs.write(d, n.content, { owner: w.user, mode: n.mode }); return d; }
    return mod("shutil", {
      disk_usage: B("disk_usage", function (a) { if (!w.fs.get(abs(a[0]))) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[0])); var used = w.diskUsed ? Math.round(w.diskUsed()) : 6e9, total = w.disk ? w.disk.total : 20 * 1073741824; var t = new Tuple([total, used, Math.max(0, total - used)], ["total", "used", "free"]); t.tname = "usage"; return t; }),
      copy: B("copy", function (a) { return copyNode(a[0], a[1]); }), copyfile: B("copyfile", function (a) { return copyNode(a[0], a[1]); }), copy2: B("copy2", function (a) { return copyNode(a[0], a[1]); }),
      copytree: B("copytree", function (a) { var s = abs(a[0]), d = abs(a[1]); w.fs.walk(s).forEach(function (rel) { w.fs.write(d + "/" + rel, w.fs.read(s + "/" + rel), { owner: w.user }); }); w.fs.mkdirp(d, w.user); return pathArg(a[1]); }),
      move: B("move", function (a) { var s = abs(a[0]), n = w.fs.get(s); if (!n) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[0])); var d = abs(a[1]), dn = w.fs.get(d); if (dn && dn.type === "dir") d += "/" + s.split("/").pop(); var par = w.fs.parent(d); par.dir.children[par.name] = n; w.fs.remove(s); return d; }),
      rmtree: B("rmtree", function (a, k) { var p = abs(a[0]); if (!w.fs.get(p)) { if (truthy(kwv(k, "ignore_errors", false))) return null; PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(a[0])); } w.fs.remove(p); return null; }),
      which: B("which", function (a) { return DA.commands[a[0]] ? "/usr/bin/" + a[0] : null; })
    });
  };
  MODS.platform = function (ip) { return mod("platform", { system: B("system", function () { return "Linux"; }), node: B("node", function () { return ip.w.host; }), release: B("release", function () { return "6.8.0-49-generic"; }), machine: B("machine", function () { return "x86_64"; }), python_version: B("python_version", function () { return "3.12.3"; }), platform: B("platform", function () { return "Linux-6.8.0-49-generic-x86_64-with-glibc2.39"; }), freedesktop_os_release: B("freedesktop_os_release", function () { return dictFrom([["NAME", "Ubuntu"], ["VERSION_ID", "24.04"], ["ID", "ubuntu"]]); }) }); };
  MODS.getpass = function (ip) { return mod("getpass", { getuser: B("getuser", function () { return ip.w.user; }), getpass: B("getpass", function (a, k, i2) { var save = i2.out; i2.out = function () {}; try { return i2.call(PY.builtins.input, []); } finally { i2.out = save; if (a.length) i2.out(String(a[0]) + "\n"); } }) }); };
  MODS.socket = function (ip) {
    var gai = excCls("gaierror", EXC.OSError, "socket"); gai.qualname = "socket.gaierror";
    var timeoutE = EXC.TimeoutError, refused = excCls("ConnectionRefusedError", EXC.ConnectionError, "builtins"); refused.qualname = "ConnectionRefusedError"; refused.builtin = true;
    function probe(host, port) {
      var w = ip.w, ipAddr = w.resolve(host);
      if (!ipAddr) { var e = PY.mkExc(gai, [-2, "Name or service not known"]); e.osMsg = "[Errno -2] Name or service not known"; throw new PyErr(e); }
      if (ipAddr === "127.0.0.1" || ipAddr === "127.0.1.1" || ipAddr === "10.0.0.5") return w.listeners().some(function (l) { return l.port === port; }) ? 0 : 111;
      var r = w.net.remote[ipAddr]; if (!r || !r.ports[port]) return 110; return 0;
    }
    function sock() {
      var timeout = null, s = new Native("socket.socket", {});
      s.a = {
        settimeout: B("settimeout", function (a) { timeout = a[0]; return null; }),
        connect_ex: B("connect_ex", function (a) { var t = ip.iterate(a[0]); var r = probe(t[0], num(t[1])); if (r === 110 && timeout !== null) ip.timeOffset = (ip.timeOffset || 0) + num(timeout); return r; }),
        connect: B("connect", function (a) { var t = ip.iterate(a[0]), r = probe(t[0], num(t[1])); if (r === 111) PY.osErr("ConnectionRefusedError" in EXC ? "ConnectionRefusedError" : "ConnectionError", 111, "Connection refused"); if (r === 110) raise(timeoutE, "timed out"); return null; }),
        close: B("close", function () { return null; }), __enter__: B("__enter__", function () { return s; }), __exit__: B("__exit__", function () { return false; })
      };
      return s;
    }
    EXC.ConnectionRefusedError = refused;
    return mod("socket", {
      AF_INET: 2, SOCK_STREAM: 1, gaierror: gai, timeout: timeoutE, error: EXC.OSError,
      gethostname: B("gethostname", function () { return ip.w.host; }),
      gethostbyname: B("gethostbyname", function (a) { var r = ip.w.resolve(a[0]); if (!r) { var e = PY.mkExc(gai, [-2, "Name or service not known"]); e.osMsg = "[Errno -2] Name or service not known"; throw new PyErr(e); } return r; }),
      socket: NCls("socket", function () { return sock(); }),
      create_connection: B("create_connection", function (a, k) { var t = ip.iterate(a[0]), r = probe(t[0], num(t[1])); if (r === 111) PY.osErr("ConnectionRefusedError", 111, "Connection refused"); if (r === 110) { ip.timeOffset = (ip.timeOffset || 0) + num(a[1] !== undefined ? a[1] : kwv(k, "timeout", 5)); raise(timeoutE, "timed out"); } return sock(); })
    });
  };
  MODS.io = function () {
    return mod("io", { StringIO: NCls("StringIO", function (a) { var buf = a.length ? a[0] : "", pos = 0; var s = new Native("_io.StringIO", {}); s.a = { write: B("write", function (x) { buf += x[0]; return x[0].length; }), getvalue: B("getvalue", function () { return buf; }), read: B("read", function () { var r = buf.slice(pos); pos = buf.length; return r; }), readline: B("readline", function () { var i = buf.indexOf("\n", pos), e = i < 0 ? buf.length : i + 1, r = buf.slice(pos, e); pos = e; return r; }), close: B("close", function () { return null; }), __enter__: B("__enter__", function () { return s; }), __exit__: B("__exit__", function () { return false; }) }; s.iter = function () { var r = buf.slice(pos); pos = buf.length; return r.match(/[^\n]*\n|[^\n]+$/g) || []; }; return s; }), TextIOWrapper: PY.TYPES.object });
  };
  MODS.csv = function (ip) {
    function parseLine(line, delim, q) {
      var out = [], cur = "", inq = false;
      for (var i = 0; i < line.length; i++) { var c = line[i]; if (inq) { if (c === q && line[i + 1] === q) { cur += q; i++; } else if (c === q) inq = false; else cur += c; } else if (c === q) inq = true; else if (c === delim) { out.push(cur); cur = ""; } else cur += c; }
      out.push(cur); return out;
    }
    function lines(f) { return ip.iterate(f).map(function (l) { return str(l).replace(/\r?\n$/, ""); }).filter(function (l) { return l !== ""; }); }
    function fmtRow(row, delim) { return row.map(function (v) { var s = v === null ? "" : str(v, ip); return /[",\n]/.test(s) || s.indexOf(delim) >= 0 ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(delim) + "\r\n"; }
    return mod("csv", {
      reader: B("reader", function (a, k) { var d = kwv(k, "delimiter", ","); return new Iter(lines(a[0]).map(function (l) { return parseLine(l, d, '"'); }), "_csv.reader"); }),
      DictReader: NCls("DictReader", function (a, k) { var d = kwv(k, "delimiter", ","), ls = lines(a[0]), fn = kwv(k, "fieldnames", null); var head = fn ? ip.iterate(fn) : parseLine(ls.shift() || "", d, '"'); var rows = ls.map(function (l) { var v = parseLine(l, d, '"'); return dictFrom(head.map(function (h, i) { return [h, i < v.length ? v[i] : null]; })); }); var it = new Native("csv.DictReader", { fieldnames: head }, { iter: function () { var r = rows; rows = []; return r; } }); return it; }),
      writer: B("writer", function (a, k) { var f = a[0], d = kwv(k, "delimiter", ","); return new Native("_csv.writer", { writerow: B("writerow", function (x) { ip.call(ip.getattr(f, "write"), [fmtRow(ip.iterate(x[0]), d)]); return null; }), writerows: B("writerows", function (x) { ip.iterate(x[0]).forEach(function (r) { ip.call(ip.getattr(f, "write"), [fmtRow(ip.iterate(r), d)]); }); return null; }) }); }),
      DictWriter: NCls("DictWriter", function (a, k) { var f = a[0], fields = ip.iterate(a.length > 1 ? a[1] : kwv(k, "fieldnames", [])), d = kwv(k, "delimiter", ","); function row(r) { return fields.map(function (h) { var v = dictGet(r, h); return v === undefined ? "" : v; }); } return new Native("csv.DictWriter", { fieldnames: fields, writeheader: B("writeheader", function () { ip.call(ip.getattr(f, "write"), [fmtRow(fields, d)]); return null; }), writerow: B("writerow", function (x) { ip.call(ip.getattr(f, "write"), [fmtRow(row(x[0]), d)]); return null; }), writerows: B("writerows", function (x) { ip.iterate(x[0]).forEach(function (r) { ip.call(ip.getattr(f, "write"), [fmtRow(row(r), d)]); }); return null; }) }); })
    });
  };
  MODS.base64 = function () {
    function b(v) { if (typeof v === "string") return v; if (v instanceof Bytes) return v.s; raise("TypeError", "a bytes-like object is required, not '" + typeName(v) + "'"); }
    function dec(s) { s = b(s).replace(/\s/g, ""); try { return new Bytes(atob(s)); } catch (e) { throwExc(new Cls("Error", [EXC.ValueError]), "Incorrect padding"); } }
    return mod("base64", {
      b64encode: B("b64encode", function (a) { if (typeof a[0] === "string") raise("TypeError", "a bytes-like object is required, not 'str'"); return new Bytes(btoa(b(a[0]))); }),
      b64decode: B("b64decode", function (a) { return dec(a[0]); }),
      urlsafe_b64encode: B("urlsafe_b64encode", function (a) { return new Bytes(btoa(b(a[0])).replace(/\+/g, "-").replace(/\//g, "_")); }),
      urlsafe_b64decode: B("urlsafe_b64decode", function (a) { return dec(b(a[0]).replace(/-/g, "+").replace(/_/g, "/")); }),
      standard_b64encode: B("standard_b64encode", function (a) { return new Bytes(btoa(b(a[0]))); })
    });
  };
  /* hashing: sha256, sha1 and md5 (on latin1 byte strings) */
  function sha256(s) {
    var K = [], H = [1779033703, -1150833019, 1013904242, -1521486534, 1359893119, -1694144372, 528734635, 1541459225], i, j;
    var primes = []; for (var c = 2; primes.length < 64; c++) { var ok = true; for (j = 2; j * j <= c; j++) if (c % j === 0) { ok = false; break; } if (ok) primes.push(c); }
    primes.forEach(function (p) { K.push((Math.pow(p, 1 / 3) % 1) * 4294967296 | 0); });
    var bytes = []; for (i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 255);
    var l = bytes.length * 8; bytes.push(128); while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (l >>> (i * 8)) & 255);
    for (i = 0; i < bytes.length; i += 64) {
      var Wd = [], a = H[0], b = H[1], cc = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (j = 0; j < 64; j++) {
        if (j < 16) Wd[j] = bytes[i + j * 4] << 24 | bytes[i + j * 4 + 1] << 16 | bytes[i + j * 4 + 2] << 8 | bytes[i + j * 4 + 3];
        else { var x = Wd[j - 15], y = Wd[j - 2]; Wd[j] = (((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + Wd[j - 16] + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10) + Wd[j - 7]) | 0; }
        var t1 = (h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[j] + Wd[j]) | 0;
        var t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & cc ^ b & cc)) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = cc; cc = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = H[0] + a | 0; H[1] = H[1] + b | 0; H[2] = H[2] + cc | 0; H[3] = H[3] + d | 0; H[4] = H[4] + e | 0; H[5] = H[5] + f | 0; H[6] = H[6] + g | 0; H[7] = H[7] + h | 0;
    }
    return H.map(function (v) { return ("00000000" + (v >>> 0).toString(16)).slice(-8); }).join("");
  }
  function md5(s) {
    function add(x, y) { return (x + y) | 0; }
    function rol(x, n) { return x << n | x >>> (32 - n); }
    var k = [], r = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    for (var i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    var bytes = []; for (i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 255);
    var l = bytes.length * 8; bytes.push(128); while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 0; i < 8; i++) bytes.push(i < 4 ? (l >>> (i * 8)) & 255 : 0);
    var h0 = 1732584193, h1 = -271733879, h2 = -1732584194, h3 = 271733878;
    for (i = 0; i < bytes.length; i += 64) {
      var M = []; for (var j = 0; j < 16; j++) M[j] = bytes[i + j * 4] | bytes[i + j * 4 + 1] << 8 | bytes[i + j * 4 + 2] << 16 | bytes[i + j * 4 + 3] << 24;
      var a = h0, b = h1, c = h2, d = h3;
      for (j = 0; j < 64; j++) {
        var f, g;
        if (j < 16) { f = b & c | ~b & d; g = j; } else if (j < 32) { f = d & b | ~d & c; g = (5 * j + 1) % 16; } else if (j < 48) { f = b ^ c ^ d; g = (3 * j + 5) % 16; } else { f = c ^ (b | ~d); g = (7 * j) % 16; }
        var t = d; d = c; c = b; b = add(b, rol(add(add(a, f), add(k[j], M[g])), r[j])); a = t;
      }
      h0 = add(h0, a); h1 = add(h1, b); h2 = add(h2, c); h3 = add(h3, d);
    }
    return [h0, h1, h2, h3].map(function (v) { var o = ""; for (var q = 0; q < 4; q++) o += ("0" + ((v >>> (q * 8)) & 255).toString(16)).slice(-2); return o; }).join("");
  }
  MODS.hashlib = function () {
    function hasher(name, fn) {
      return B(name, function (a) {
        var data = a.length ? a[0] : new Bytes("");
        if (typeof data === "string") raise("TypeError", "Strings must be encoded before hashing");
        var buf = data.s, h = new Native("_hashlib.HASH", {}, {});
        h.a = { name: name, update: B("update", function (x) { if (typeof x[0] === "string") raise("TypeError", "Strings must be encoded before hashing"); buf += x[0].s; return null; }), hexdigest: B("hexdigest", function () { return fn(buf); }), digest: B("digest", function () { return new Bytes(fn(buf).match(/../g).map(function (x) { return String.fromCharCode(parseInt(x, 16)); }).join("")); }) };
        h.repr = function () { return "<" + name + " _hashlib.HASH object>"; };
        return h;
      });
    }
    return mod("hashlib", { sha256: hasher("sha256", sha256), md5: hasher("md5", md5) });
  };
  MODS.uuid = function () { return mod("uuid", { uuid4: B("uuid4", function () { var h = DA.hex(32), s = h.slice(0, 8) + "-" + h.slice(8, 12) + "-4" + h.slice(13, 16) + "-" + "89ab"[Math.floor(Math.random() * 4)] + h.slice(17, 20) + "-" + h.slice(20, 32); return new Native("uuid.UUID", { hex: s.replace(/-/g, "") }, { str: s, repr: function () { return "UUID('" + s + "')"; } }); }) }); };
  MODS.secrets = function () { return mod("secrets", { token_hex: B("token_hex", function (a) { return DA.hex(2 * (a.length ? num(a[0]) : 32)); }), token_urlsafe: B("token_urlsafe", function (a) { var n = a.length ? num(a[0]) : 32, c = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_", s = ""; for (var i = 0; i < Math.ceil(n * 4 / 3); i++) s += c[Math.floor(Math.random() * 64)]; return s; }), choice: B("choice", function (a, k, ip) { var it = ip.iterate(a[0]); return it[Math.floor(Math.random() * it.length)]; }) }); };

  /* ================================================== argparse */
  MODS.argparse = function (ip) {
    var ArgumentError = excCls("ArgumentError", EXC.Exception, "argparse");
    function Parser(a, k) {
      var prog = kwv(k, "prog", null) || String(ip.argv[0] || "prog").split("/").pop(), desc = kwv(k, "description", null), epilog = kwv(k, "epilog", null), specs = [];
      var p = new Native("argparse.ArgumentParser", {});
      specs.push({ flags: ["-h", "--help"], dest: "help", action: "help", help: "show this help message and exit" });
      function usage() { return "usage: " + prog + " [-h]" + specs.filter(function (s) { return s.flags && s.action !== "help"; }).map(function (s) { var m = s.flags[0] + (s.action === "store_true" || s.action === "store_false" || s.action === "count" ? "" : " " + (s.metavar || s.dest.toUpperCase())); return s.required ? " " + m : " [" + m + "]"; }).join("") + specs.filter(function (s) { return !s.flags; }).map(function (s) { return " " + (s.metavar || s.dest) + (s.nargs === "+" ? " [" + s.dest + " ...]" : s.nargs === "*" ? " ..." : ""); }).join(""); }
      function help() {
        var out = [usage(), ""];
        if (desc) out.push(desc, "");
        var pos = specs.filter(function (s) { return !s.flags; });
        if (pos.length) { out.push("positional arguments:"); pos.forEach(function (s) { out.push("  " + DA.pad(s.metavar || s.dest, 20) + (s.help || "")); }); out.push(""); }
        out.push("options:");
        specs.filter(function (s) { return s.flags; }).forEach(function (s) { var f = s.flags.join(", ") + (s.action === "store_true" || s.action === "store_false" || s.action === "help" || s.action === "count" ? "" : " " + (s.metavar || s.dest.toUpperCase())); var h = (s.help || "").replace(/%\(default\)s/g, str(s.dflt)); out.push("  " + (f.length > 22 ? f + "\n" + new Array(25).join(" ") + h : DA.pad(f, 22) + h)); });
        if (epilog) out.push("", epilog);
        return out.join("\n") + "\n";
      }
      function fail(msg) { ip.errOut(usage() + "\n" + prog + ": error: " + msg + "\n"); throw new PyErr(PY.mkExc(EXC.SystemExit, [2])); }
      function conv(s, v) {
        if (s.type && s.type !== null) {
          try { v = ip.call(s.type, [v]); }
          catch (e) { if (e instanceof PyErr && (PY.isSub(e.inst.cls, EXC.ValueError) || PY.isSub(e.inst.cls, EXC.TypeError))) fail("argument " + (s.flags ? s.flags.join("/") : s.dest) + ": invalid " + (s.type.name || "value") + " value: " + repr(v)); throw e; }
        }
        if (s.choices) { var ch = ip.iterate(s.choices); if (!ch.some(function (c) { return PY.eq(c, v, ip); })) fail("argument " + (s.flags ? s.flags.join("/") : s.dest) + ": invalid choice: " + repr(v) + " (choose from " + ch.map(function (c) { return repr(c, ip); }).join(", ") + ")"); }
        return v;
      }
      p.a = {
        prog: prog, description: desc,
        add_argument: B("add_argument", function (names, kw) {
          var s = { help: kwv(kw, "help", null), action: kwv(kw, "action", "store"), type: kwv(kw, "type", null), choices: kwv(kw, "choices", null), required: truthy(kwv(kw, "required", false)), nargs: kwv(kw, "nargs", null), metavar: kwv(kw, "metavar", null) };
          if (names[0][0] === "-") { s.flags = names; var long = names.filter(function (n) { return n.indexOf("--") === 0; })[0] || names[0]; s.dest = kwv(kw, "dest", long.replace(/^-+/, "").replace(/-/g, "_")); }
          else { s.dest = names[0]; if (s.nargs !== "?" && s.nargs !== "*") s.required = true; }
          s.dflt = "default" in kw ? kw["default"] : s.action === "store_true" ? false : s.action === "store_false" ? true : s.action === "count" ? null : (s.nargs === "*" && !s.flags ? [] : null);
          specs.push(s); return null;
        }),
        add_mutually_exclusive_group: B("add_mutually_exclusive_group", function () { return p; }),
        add_argument_group: B("add_argument_group", function () { return p; }),
        set_defaults: B("set_defaults", function (a2, kw) { p.extraDefaults = kw; return null; }),
        print_help: B("print_help", function () { ip.out(help()); return null; }),
        format_help: B("format_help", function () { return help(); }),
        print_usage: B("print_usage", function () { ip.out(usage() + "\n"); return null; }),
        error: B("error", function (a2) { fail(a2[0]); }),
        parse_args: B("parse_args", function (a2) {
          var argv = a2.length && a2[0] !== null ? ip.iterate(a2[0]).map(String) : ip.argv.slice(1), ns = {}, posSpecs = specs.filter(function (s) { return !s.flags; }), posVals = [], seen = {};
          specs.forEach(function (s) { if (s.action !== "help") ns[s.dest] = s.dflt; });
          Object.keys(p.extraDefaults || {}).forEach(function (k2) { ns[k2] = p.extraDefaults[k2]; });
          for (var i = 0; i < argv.length; i++) {
            var arg = argv[i];
            if (arg === "--") { posVals = posVals.concat(argv.slice(i + 1)); break; }
            if (arg[0] === "-" && arg.length > 1 && !/^-\d/.test(arg)) {
              var eq = arg.indexOf("="), flag = eq > 0 ? arg.slice(0, eq) : arg, inline = eq > 0 ? arg.slice(eq + 1) : null;
              var s = specs.filter(function (x) { return x.flags && x.flags.indexOf(flag) >= 0; })[0];
              if (!s) { var cand = specs.filter(function (x) { return x.flags && x.flags.some(function (f) { return f.indexOf(flag) === 0 && flag.indexOf("--") === 0; }); }); if (cand.length === 1) s = cand[0]; }
              if (!s) fail("unrecognized arguments: " + argv.slice(i).join(" "));
              seen[s.dest] = true;
              if (s.action === "help") { ip.out(help()); throw new PyErr(PY.mkExc(EXC.SystemExit, [0])); }
              if (s.action === "store_true") { ns[s.dest] = true; continue; }
              if (s.action === "store_false") { ns[s.dest] = false; continue; }
              if (s.action === "count") { ns[s.dest] = (ns[s.dest] || 0) + 1; continue; }
              if (s.nargs === "+" || s.nargs === "*") { var vals = []; while (i + 1 < argv.length && argv[i + 1][0] !== "-") vals.push(conv(s, argv[++i])); if (s.nargs === "+" && !vals.length) fail("argument " + s.flags.join("/") + ": expected at least one argument"); ns[s.dest] = vals; continue; }
              var v = inline !== null ? inline : (i + 1 < argv.length ? argv[++i] : fail("argument " + s.flags.join("/") + ": expected one argument"));
              if (s.action === "append") { ns[s.dest] = (ns[s.dest] || []).concat([conv(s, v)]); continue; }
              ns[s.dest] = conv(s, v);
            } else posVals.push(arg);
          }
          var pi = 0;
          posSpecs.forEach(function (s, si) {
            if (s.nargs === "+" || s.nargs === "*") { var rest = posVals.slice(pi, posVals.length - (posSpecs.length - si - 1)); pi += rest.length; if (s.nargs === "+" && !rest.length) return; ns[s.dest] = rest.map(function (x) { return conv(s, x); }); seen[s.dest] = true; return; }
            if (pi < posVals.length) { ns[s.dest] = conv(s, posVals[pi++]); seen[s.dest] = true; }
          });
          var missing = specs.filter(function (s) { return s.required && !seen[s.dest]; }).map(function (s) { return s.flags ? s.flags.join("/") : s.dest; });
          if (missing.length) fail("the following arguments are required: " + missing.join(", "));
          if (pi < posVals.length) fail("unrecognized arguments: " + posVals.slice(pi).join(" "));
          return namespace(ns);
        })
      };
      p.a.parse_known_args = B("parse_known_args", function (a2) { return new Tuple([ip.call(p.a.parse_args, a2), []]); });
      return p;
    }
    function namespace(ns) { var o = new Native("Namespace", ns); o.repr = function (i2) { return "Namespace(" + Object.keys(ns).map(function (k) { return k + "=" + repr(ns[k], i2); }).join(", ") + ")"; }; o.eq = function (b) { return b === o; }; return o; }
    return mod("argparse", { ArgumentParser: NCls("ArgumentParser", Parser), Namespace: NCls("Namespace", function (a, k) { return namespace(Object.assign({}, k)); }), ArgumentError: ArgumentError, FileType: B("FileType", function () { return PY.TYPES.str; }), RawDescriptionHelpFormatter: PY.TYPES.object, ArgumentDefaultsHelpFormatter: PY.TYPES.object, SUPPRESS: "==SUPPRESS==" });
  };

  /* ================================================== logging */
  MODS.logging = function (ip) {
    var LV = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50, NOTSET: 0 }, NAMES = { 10: "DEBUG", 20: "INFO", 30: "WARNING", 40: "ERROR", 50: "CRITICAL" };
    var cfg = ip.logCfg = ip.logCfg || { level: 30, fmt: "%(levelname)s:%(name)s:%(message)s", datefmt: null, configured: false, stream: "err", file: null };
    var loggers = {};
    function emit(name, lvl, msg, args, own, excInfo) {
      var eff = own != null && own !== 0 ? own : cfg.level;
      if (lvl < eff) return null;
      var m = str(msg, ip);
      if (args.length) m = PY.percentFormat(m, args.length === 1 && args[0] instanceof Dict ? args[0] : new Tuple(args), ip);
      var d = new Date(PY.nowMs(ip));
      var rec = { levelname: NAMES[lvl] || "Level " + lvl, name: name, message: m, asctime: cfg.datefmt ? strftime(d, cfg.datefmt) : strftime(d, "%Y-%m-%d %H:%M:%S") + "," + ("00" + d.getUTCMilliseconds()).slice(-3), levelno: lvl, filename: String(ip.file).split("/").pop(), funcName: "<module>", lineno: (ip.frames[ip.frames.length - 1] || {}).line || 0, process: 4242, module: String(ip.file).split("/").pop().replace(/\.py$/, "") };
      var line = cfg.fmt.replace(/%\((\w+)\)([-\d]*)([sdf])/g, function (x, k, w2, t) { var v = rec[k] != null ? String(rec[k]) : ""; var wd = parseInt(w2 || "0", 10); if (wd < 0) return DA.pad(v, -wd); if (wd > 0) return DA.lpad(v, wd); return v; });
      if (excInfo && ip.handling && ip.handling.length) line += "\n" + ip.formatError(ip.handling[ip.handling.length - 1]);
      if (cfg.file) { var abs = ip.w.fs.norm(cfg.file, ip.cwd); ip.w.fs.write(abs, line + "\n", { append: true, owner: ip.w.user }); }
      else if (cfg.stream === "out") ip.out(line + "\n"); else ip.errOut(line + "\n");
      return null;
    }
    function logger(name) {
      if (loggers[name]) return loggers[name];
      var lg = new Native("logging.Logger", { name: name, level: 0 });
      lg.repr = function () { return "<Logger " + name + " (" + (NAMES[lg.a.level || cfg.level] || "NOTSET") + ")>"; };
      ["debug", "info", "warning", "error", "critical", "exception"].forEach(function (m) { var lv = m === "exception" ? 40 : LV[m.toUpperCase()]; lg.a[m] = B(m, function (a, k) { return emit(name, lv, a[0], a.slice(1), lg.a.level, m === "exception" || truthy(kwv(k, "exc_info", false))); }); });
      lg.a.warn = lg.a.warning;
      lg.a.log = B("log", function (a) { return emit(name, num(a[0]), a[1], a.slice(2), lg.a.level); });
      lg.a.setLevel = B("setLevel", function (a) { lg.a.level = typeof a[0] === "string" ? LV[a[0]] : num(a[0]); return null; });
      lg.a.addHandler = B("addHandler", function () { return null; }); lg.a.handlers = [];
      lg.a.isEnabledFor = B("isEnabledFor", function (a) { return num(a[0]) >= (lg.a.level || cfg.level); });
      loggers[name] = lg; return lg;
    }
    var root = logger("root");
    var d = {
      basicConfig: B("basicConfig", function (a, k) {
        if (cfg.configured && !truthy(kwv(k, "force", false))) return null;
        cfg.configured = true;
        if ("level" in k) cfg.level = typeof k.level === "string" ? LV[k.level] : num(k.level);
        if ("format" in k) cfg.fmt = k.format; if ("datefmt" in k) cfg.datefmt = k.datefmt;
        if ("filename" in k) cfg.file = pathArg(k.filename);
        if ("stream" in k && k.stream && k.stream.a && k.stream.a.name === "<stdout>") cfg.stream = "out";
        return null;
      }),
      getLogger: B("getLogger", function (a) { return a.length && a[0] !== null ? logger(a[0]) : root; }),
      StreamHandler: B("StreamHandler", function () { return new Native("logging.StreamHandler", { setFormatter: B("setFormatter", function () { return null; }), setLevel: B("setLevel", function () { return null; }) }); }),
      FileHandler: B("FileHandler", function () { return new Native("logging.FileHandler", { setFormatter: B("setFormatter", function () { return null; }), setLevel: B("setLevel", function () { return null; }) }); }),
      Formatter: B("Formatter", function () { return new Native("logging.Formatter", {}); }),
      getLevelName: B("getLevelName", function (a) { return NAMES[num(a[0])] || "Level " + a[0]; }),
      disable: B("disable", function () { cfg.level = 100; return null; })
    };
    Object.keys(LV).forEach(function (k) { d[k] = LV[k]; }); d.WARN = 30; d.FATAL = 50;
    ["debug", "info", "warning", "error", "critical", "exception"].forEach(function (m) { d[m] = root.a[m]; });
    d.warn = d.warning;
    d.log = root.a.log;
    return mod("logging", d);
  };

  /* ================================================== third party: requests */
  MODS.requests = function (ip) {
    var RequestException = excCls("RequestException", EXC.OSError, "requests.exceptions"), HTTPError = excCls("HTTPError", RequestException, "requests.exceptions"), ConnErr = excCls("ConnectionError", RequestException, "requests.exceptions"), Timeout = excCls("Timeout", RequestException, "requests.exceptions"), ConnectTimeout = excCls("ConnectTimeout", ConnErr, "requests.exceptions"), ReadTimeout = excCls("ReadTimeout", Timeout, "requests.exceptions"), JSONErr = excCls("JSONDecodeError", JSONDecodeError, "requests.exceptions"), TooMany = excCls("TooManyRedirects", RequestException, "requests.exceptions"), MissingSchema = excCls("MissingSchema", RequestException, "requests.exceptions");
    ConnectTimeout.bases.push(Timeout);
    var exceptions = mod("requests.exceptions", { RequestException: RequestException, HTTPError: HTTPError, ConnectionError: ConnErr, Timeout: Timeout, ConnectTimeout: ConnectTimeout, ReadTimeout: ReadTimeout, JSONDecodeError: JSONErr, TooManyRedirects: TooMany, MissingSchema: MissingSchema });
    var REASON = { 200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently", 302: "Found", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 429: "Too Many Requests", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" };
    function request(method, a, k, session) {
      var url = a[0];
      if (typeof url !== "string") raise("TypeError", "url must be a string");
      if (!/^https?:\/\//.test(url)) throwExc(MissingSchema, "Invalid URL " + repr(url) + ": No scheme supplied. Perhaps you meant https://" + url + "?");
      var params = kwv(k, "params", null);
      if (params instanceof Dict) url += (url.indexOf("?") >= 0 ? "&" : "?") + dictItems(params).map(function (kv) { return encodeURIComponent(str(kv[0])) + "=" + encodeURIComponent(str(kv[1])); }).join("&");
      var timeout = kwv(k, "timeout", null);
      var hostm = /^(https?):\/\/([^/:]+)(?::(\d+))?/.exec(url), port = hostm[3] || (hostm[1] === "https" ? 443 : 80);
      var r = ip.w.http(url, method);
      var redirects = 0;
      while (r.res && (r.res.status === 301 || r.res.status === 302) && r.res.headers && r.res.headers.Location && truthy(kwv(k, "allow_redirects", true)) && redirects++ < 3) { var loc = r.res.headers.Location.replace("https://www.google.com/", "http://google.com/ok"); r = ip.w.http(loc, method); }
      if (r.error) {
        var pool = (hostm[1] === "https" ? "HTTPSConnectionPool" : "HTTPConnectionPool") + "(host='" + hostm[2] + "', port=" + port + ")";
        if (r.error === 6) throwExc(ConnErr, pool + ": Max retries exceeded with url: " + (url.replace(/^https?:\/\/[^/]+/, "") || "/") + " (Caused by NameResolutionError(\"Failed to resolve '" + hostm[2] + "' ([Errno -2] Name or service not known)\"))");
        if (r.error === 28) { ip.timeOffset = (ip.timeOffset || 0) + (timeout !== null ? num(timeout instanceof Tuple ? timeout.items[0] : timeout) : 30); throwExc(ConnectTimeout, pool + ": Max retries exceeded with url: " + (url.replace(/^https?:\/\/[^/]+/, "") || "/") + " (Caused by ConnectTimeoutError(connection to " + hostm[2] + " timed out. (connect timeout=" + (timeout === null ? "None" : str(timeout)) + ")))"); }
        throwExc(ConnErr, pool + ": Max retries exceeded with url: " + (url.replace(/^https?:\/\/[^/]+/, "") || "/") + " (Caused by NewConnectionError('Failed to establish a new connection: [Errno 111] Connection refused'))");
      }
      var res = r.res, body = res.body || "", status = res.status;
      var headers = new Dict(); dictSet(headers, "Content-Type", res.type || "text/plain"); dictSet(headers, "Content-Length", String(body.length)); Object.keys(res.headers || {}).forEach(function (h) { dictSet(headers, h, res.headers[h]); });
      if (res.server) dictSet(headers, "Server", res.server);
      var o = new Native("requests.models.Response", {});
      o.repr = function () { return "<Response [" + status + "]>"; };
      o.truthy = function () { return status < 400; };
      o.a = {
        status_code: status, text: body, content: new Bytes(PY.utf8Encode(body)), url: url, ok: status < 400, reason: REASON[status] || "", headers: headers, encoding: "utf-8",
        elapsed: null,
        json: B("json", function () { try { return jsonParse(body); } catch (e) { if (e instanceof PyErr) { var je = PY.mkExc(JSONErr, [str(e.inst)]); throw new PyErr(je); } throw e; } }),
        raise_for_status: B("raise_for_status", function () { if (status >= 400) { var e = PY.mkExc(HTTPError, [status + " " + (status < 500 ? "Client" : "Server") + " Error: " + (REASON[status] || "") + " for url: " + url]); e.d.response = o; throw new PyErr(e); } return null; })
      };
      if (session) session.count++;
      return o;
    }
    var api = { exceptions: exceptions, codes: new Native("requests.codes", { ok: 200, not_found: 404, created: 201, unauthorized: 401, forbidden: 403, server_error: 500 }) };
    ["get", "post", "put", "delete", "patch", "head"].forEach(function (m) { api[m] = B(m, function (a, k) { return request(m.toUpperCase(), a, k); }); });
    api.request = B("request", function (a, k) { return request(String(a[0]).toUpperCase(), a.slice(1), k); });
    api.Session = NCls("Session", function () { var s = { count: 0 }, o = new Native("requests.Session", { headers: new Dict() }); ["get", "post", "put", "delete", "patch"].forEach(function (m) { o.a[m] = B(m, function (a, k) { return request(m.toUpperCase(), a, k, s); }); }); o.a.close = B("close", function () { return null; }); o.a.__enter__ = B("__enter__", function () { return o; }); o.a.__exit__ = B("__exit__", function () { return false; }); return o; });
    Object.keys(exceptions.d).forEach(function (k) { api[k] = exceptions.d[k]; });
    var m = mod("requests", api); m.d.__version__ = "2.32.3";
    return m;
  };
  MODS["requests.exceptions"] = function (ip) { return ip.importModule("requests").d.exceptions; };

  /* ================================================== third party: boto3 */
  MODS.botocore = function (ip) {
    var BotoCoreError = excCls("BotoCoreError", EXC.Exception, "botocore.exceptions"), NoCred = excCls("NoCredentialsError", BotoCoreError, "botocore.exceptions"), NoRegion = excCls("NoRegionError", BotoCoreError, "botocore.exceptions"), ClientError = excCls("ClientError", EXC.Exception, "botocore.exceptions"), ParamErr = excCls("ParamValidationError", BotoCoreError, "botocore.exceptions");
    ip.boto = { NoCred: NoCred, NoRegion: NoRegion, ClientError: ClientError, ParamErr: ParamErr };
    var ex = mod("botocore.exceptions", { BotoCoreError: BotoCoreError, NoCredentialsError: NoCred, NoRegionError: NoRegion, ClientError: ClientError, ParamValidationError: ParamErr });
    return mod("botocore", { exceptions: ex });
  };
  MODS["botocore.exceptions"] = function (ip) { return ip.importModule("botocore").d.exceptions; };
  MODS.boto3 = function (ip) {
    ip.importModule("botocore");
    var E = ip.boto, w = ip.w, c = w.cloud;
    function clientErr(code, op, msg) { var e = PY.mkExc(E.ClientError, ["An error occurred (" + code + ") when calling the " + op + " operation: " + msg]); e.d.response = toPy({ Error: { Code: code, Message: msg }, ResponseMetadata: { HTTPStatusCode: 400 } }); e.d.operation_name = op; throw new PyErr(e); }
    function creds(region) {
      var env = ip.environ ? ip.environ.store : null, envKey = env && dictGet(env, "AWS_ACCESS_KEY_ID");
      if (!c.configured && !envKey) throwExc(E.NoCred, "Unable to locate credentials");
      if (!region && !c.region && !(env && dictGet(env, "AWS_DEFAULT_REGION"))) throwExc(E.NoRegion, "You must specify a region.");
    }
    function need(k, name, op) { if (!(name in k)) throwExc(E.ParamErr, "Parameter validation failed:\nMissing required parameter in input: \"" + name + "\""); void op; return k[name]; }
    function instJson(i) { return { InstanceId: i.id, ImageId: i.ami, InstanceType: i.type, State: { Name: i.state, Code: { pending: 0, running: 16, "shutting-down": 32, terminated: 48, stopping: 64, stopped: 80 }[i.state] }, PrivateIpAddress: i.privateIp, PublicIpAddress: i.publicIp || undefined, SubnetId: i.subnet, VpcId: i.vpc, LaunchTime: i.launch || "2026-12-11T08:00:00+00:00", Tags: Object.keys(i.tags).map(function (t) { return { Key: t, Value: i.tags[t] }; }) }; }
    function ec2(region) {
      var o = new Native("botocore.client.EC2", {});
      o.repr = function () { return "<botocore.client.EC2 object at 0x7f3a2c0>"; };
      function filtered(k) {
        var ids = "InstanceIds" in k ? ip.iterate(k.InstanceIds) : [], filters = "Filters" in k ? fromPy(k.Filters) : [];
        return Object.keys(c.instances).map(function (x) { return c.instances[x]; }).filter(function (i) {
          if (ids.length && ids.indexOf(i.id) < 0) return false;
          return filters.every(function (f) {
            var vals = f.Values || [];
            if (f.Name === "instance-state-name") return vals.indexOf(i.state) >= 0;
            if (f.Name === "instance-type") return vals.indexOf(i.type) >= 0;
            var tm = /^tag:(.+)$/.exec(f.Name); if (tm) return vals.indexOf(i.tags[tm[1]]) >= 0 || vals.indexOf("*") >= 0 && i.tags[tm[1]] != null;
            if (f.Name === "tag-key") return vals.some(function (v) { return i.tags[v] != null; });
            return true;
          });
        });
      }
      function change(op, state, key) {
        return B(op, function (a, k) {
          creds(region);
          var ids = ip.iterate(need(k, "InstanceIds", op)), out = [];
          ids.forEach(function (id) {
            var i = c.instances[id];
            if (!i) clientErr("InvalidInstanceID.NotFound", key.replace(/Instances$/, "Instances").replace(/^(\w+?)ing/, "$1") , "The instance ID '" + id + "' does not exist");
            if (truthy(kwv(k, "DryRun", false))) clientErr("DryRunOperation", op, "Request would have succeeded, but DryRun flag is set.");
            var prev = i.state; if (prev !== "terminated") { i.state = state; i.since = w.ticks; }
            out.push({ InstanceId: id, CurrentState: { Name: i.state }, PreviousState: { Name: prev } });
          });
          w.changed("cloud");
          var r = {}; r[key] = out; r.ResponseMetadata = { HTTPStatusCode: 200 }; return toPy(r);
        });
      }
      o.a = {
        describe_instances: B("describe_instances", function (a, k) { creds(region); var list = filtered(k); if ("InstanceIds" in k && !list.length && ip.iterate(k.InstanceIds).length) clientErr("InvalidInstanceID.NotFound", "DescribeInstances", "The instance ID '" + ip.iterate(k.InstanceIds)[0] + "' does not exist"); return toPy({ Reservations: list.map(function (i) { return { ReservationId: "r-0" + i.id.slice(3, 17), OwnerId: c.account, Instances: [instJson(i)] }; }), ResponseMetadata: { HTTPStatusCode: 200 } }); }),
        stop_instances: change("stop_instances", "stopping", "StoppingInstances"),
        start_instances: change("start_instances", "pending", "StartingInstances"),
        terminate_instances: change("terminate_instances", "shutting-down", "TerminatingInstances"),
        create_tags: B("create_tags", function (a, k) { creds(region); var ids = ip.iterate(need(k, "Resources", "CreateTags")), tags = fromPy(need(k, "Tags", "CreateTags")); ids.forEach(function (id) { var i = c.instances[id]; if (!i) clientErr("InvalidID", "CreateTags", "The ID '" + id + "' is not valid"); tags.forEach(function (t) { i.tags[t.Key] = t.Value; }); }); w.changed("cloud"); return toPy({ ResponseMetadata: { HTTPStatusCode: 200 } }); }),
        describe_regions: B("describe_regions", function () { creds(region); return toPy({ Regions: ["us-east-1", "us-west-2", "eu-west-1", "ap-south-1"].map(function (r) { return { RegionName: r }; }) }); }),
        describe_security_groups: B("describe_security_groups", function () { creds(region); return toPy({ SecurityGroups: Object.keys(c.sgs).map(function (x) { var g = c.sgs[x]; return { GroupId: g.id, GroupName: g.name, VpcId: g.vpc, IpPermissions: g.ingress.map(function (r) { return { FromPort: r.port, ToPort: r.port, IpProtocol: r.proto, IpRanges: [{ CidrIp: r.cidr }] }; }) }; }) }); }),
        revoke_security_group_ingress: B("revoke_security_group_ingress", function (a, k) { creds(region); var g = c.sgs[need(k, "GroupId", "RevokeSecurityGroupIngress")]; if (!g) clientErr("InvalidGroup.NotFound", "RevokeSecurityGroupIngress", "The security group does not exist"); var perms = fromPy(k.IpPermissions || []); perms.forEach(function (p) { (p.IpRanges || []).forEach(function (rg) { g.ingress = g.ingress.filter(function (r) { return !(r.port === p.FromPort && r.cidr === rg.CidrIp); }); }); }); w.changed("cloud"); return toPy({ Return: true }); }),
        get_paginator: B("get_paginator", function (a) { var op = a[0]; return new Native("botocore.paginate.Paginator", { paginate: B("paginate", function (x, k) { return [ip.call(o.a[op], [], k)]; }) }); })
      };
      return o;
    }
    function s3() {
      var o = new Native("botocore.client.S3", {});
      o.repr = function () { return "<botocore.client.S3 object at 0x7f3a2d8>"; };
      function bucket(k, op) { creds("us-east-1"); var b = c.buckets[need(k, "Bucket", op)]; if (!b) clientErr("NoSuchBucket", op, "The specified bucket does not exist"); return b; }
      o.a = {
        list_buckets: B("list_buckets", function () { creds("us-east-1"); return toPy({ Buckets: Object.keys(c.buckets).sort().map(function (n) { return { Name: n, CreationDate: "2026-12-11T09:30:01+00:00" }; }), Owner: { ID: "student" } }); }),
        create_bucket: B("create_bucket", function (a, k) { creds("us-east-1"); var r = c.createBucket(need(k, "Bucket", "CreateBucket")); if (r.error) { var m = /\((\w+)\)[^:]*: ([^\n]*)/.exec(r.error); clientErr(m ? m[1] : "InvalidBucketName", "CreateBucket", m ? m[2] : r.error); } return toPy({ Location: "/" + k.Bucket }); }),
        list_objects_v2: B("list_objects_v2", function (a, k) { var b = bucket(k, "ListObjectsV2"), pre = kwv(k, "Prefix", ""), keys = Object.keys(b.objects).sort().filter(function (x) { return x.indexOf(pre) === 0; }); var r = { Name: b.name, Prefix: pre, KeyCount: keys.length, IsTruncated: false }; if (keys.length) r.Contents = keys.map(function (x) { return { Key: x, Size: b.objects[x].length, LastModified: "2026-12-11T09:30:01+00:00", StorageClass: "STANDARD" }; }); return toPy(r); }),
        put_object: B("put_object", function (a, k) { var b = bucket(k, "PutObject"), body = kwv(k, "Body", ""); b.objects[need(k, "Key", "PutObject")] = body instanceof Bytes ? body.s : str(body); w.changed("cloud"); return toPy({ ETag: '"' + md5(String(b.objects[k.Key])) + '"' }); }),
        get_object: B("get_object", function (a, k) { var b = bucket(k, "GetObject"), key = need(k, "Key", "GetObject"); if (b.objects[key] == null) clientErr("NoSuchKey", "GetObject", "The specified key does not exist."); var data = b.objects[key]; var d = toPy({ ContentLength: data.length }); dictSet(d, "Body", new Native("botocore.response.StreamingBody", { read: B("read", function () { return new Bytes(PY.utf8Encode(data)); }) })); return d; }),
        delete_object: B("delete_object", function (a, k) { var b = bucket(k, "DeleteObject"); delete b.objects[need(k, "Key", "DeleteObject")]; w.changed("cloud"); return toPy({}); }),
        upload_file: B("upload_file", function (a, k) { var file = a.length ? a[0] : k.Filename, bn = a.length > 1 ? a[1] : k.Bucket, key = a.length > 2 ? a[2] : k.Key; var b = bucket({ Bucket: bn }, "PutObject"), node = w.fs.get(w.fs.norm(pathArg(file), ip.cwd)); if (!node) PY.osErr("FileNotFoundError", 2, "No such file or directory", pathArg(file)); b.objects[key] = node.content; w.changed("cloud"); return null; }),
        download_file: B("download_file", function (a) { var b = bucket({ Bucket: a[0] }, "GetObject"); if (b.objects[a[1]] == null) clientErr("404", "HeadObject", "Not Found"); w.fs.write(w.fs.norm(pathArg(a[2]), ip.cwd), b.objects[a[1]], { owner: w.user }); return null; }),
        get_bucket_versioning: B("get_bucket_versioning", function (a, k) { var b = bucket(k, "GetBucketVersioning"); return toPy(b.versioning ? { Status: "Enabled" } : {}); }),
        put_bucket_versioning: B("put_bucket_versioning", function (a, k) { var b = bucket(k, "PutBucketVersioning"); var vc = fromPy(kwv(k, "VersioningConfiguration", {})); b.versioning = vc.Status === "Enabled"; w.changed("cloud"); return toPy({}); }),
        get_public_access_block: B("get_public_access_block", function (a, k) { var b = bucket(k, "GetPublicAccessBlock"); if (!b.blockPublic) clientErr("NoSuchPublicAccessBlockConfiguration", "GetPublicAccessBlock", "The public access block configuration was not found"); return toPy({ PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }); }),
        put_public_access_block: B("put_public_access_block", function (a, k) { var b = bucket(k, "PutPublicAccessBlock"); b.blockPublic = true; b.public = false; w.changed("cloud"); return toPy({}); })
      };
      return o;
    }
    function sts() { return new Native("botocore.client.STS", { get_caller_identity: B("get_caller_identity", function () { creds("us-east-1"); return toPy({ UserId: "AIDASTUDENTEXAMPLE", Account: c.account, Arn: "arn:aws:iam::" + c.account + ":user/student" }); }) }); }
    function iam() { return new Native("botocore.client.IAM", { list_users: B("list_users", function () { creds("us-east-1"); return toPy({ Users: Object.keys(c.users).map(function (u) { return { UserName: u, Arn: "arn:aws:iam::" + c.account + ":user/" + u }; }) }); }), list_attached_user_policies: B("list_attached_user_policies", function (a, k) { creds("us-east-1"); var u = c.users[k.UserName]; if (!u) clientErr("NoSuchEntity", "ListAttachedUserPolicies", "The user with name " + k.UserName + " cannot be found."); return toPy({ AttachedPolicies: u.policies.map(function (p) { return { PolicyName: p.split("/").pop(), PolicyArn: p }; }) }); }) }); }
    function client(a, k) {
      var svc = a[0], region = a.length > 1 ? a[1] : kwv(k, "region_name", null);
      var map = { ec2: function () { return ec2(region); }, s3: s3, sts: sts, iam: iam };
      if (!map[svc]) { var e = PY.mkExc(new Cls("UnknownServiceError", [EXC.Exception]), ["Unknown service: '" + svc + "'. Valid service names in this simulator: ec2, s3, sts, iam"]); throw new PyErr(e); }
      return map[svc]();
    }
    return mod("boto3", {
      client: B("client", client),
      resource: B("resource", function () { raise("NotImplementedError", "boto3.resource() is not simulated — use boto3.client(...) instead (it maps 1:1 to the AWS API)"); }),
      Session: NCls("Session", function (a, k) { return new Native("boto3.Session", { region_name: kwv(k, "region_name", c.region), client: B("client", function (x, kk) { return client(x, Object.assign({ region_name: kwv(k, "region_name", null) }, kk)); }) }); }),
      __version__: "1.35.76"
    });
  };

  /* ================================================== third party: yaml */
  MODS.yaml = function (ip) {
    var YAMLError = excCls("YAMLError", EXC.Exception, "yaml"), Scanner = excCls("ScannerError", YAMLError, "yaml.scanner");
    function src(v) { if (typeof v === "string") return v; if (v instanceof Bytes) return PY.utf8Decode(v.s); return ip.call(ip.getattr(v, "read"), []); }
    function load(text) { try { return toPy(DA.yaml(text)); } catch (e) { throwExc(Scanner, String(e.message)); } }
    function dump(v, k) { var js = fromPy(v); var out = DA.toYaml(js, 0); if (!/\n$/.test(out)) out += "\n"; var stream = k && kwv(k, "stream", null); return out; }
    return mod("yaml", {
      YAMLError: YAMLError, SafeLoader: PY.TYPES.object, FullLoader: PY.TYPES.object, Loader: PY.TYPES.object,
      safe_load: B("safe_load", function (a) { return load(src(a[0])); }),
      load: B("load", function (a, k) { if (!a[1] && !("Loader" in k)) raise("TypeError", "load() missing 1 required positional argument: 'Loader'"); return load(src(a[0])); }),
      safe_load_all: B("safe_load_all", function (a) { try { return new Iter(DA.yamlAll(src(a[0])).map(toPy), "generator"); } catch (e) { throwExc(Scanner, String(e.message)); } }),
      safe_dump: B("safe_dump", function (a, k, i2) { var s = dump(a[0], k); if (a.length > 1 && a[1] !== null) { i2.call(i2.getattr(a[1], "write"), [s]); return null; } return s; }),
      dump: B("dump", function (a, k, i2) { var s = dump(a[0], k); if (a.length > 1 && a[1] !== null) { i2.call(i2.getattr(a[1], "write"), [s]); return null; } return s; })
    });
  };
  /* ================================================== third party: dotenv */
  MODS.dotenv = function (ip) {
    function parse(path) { var t = ip.w.fs.read(ip.w.fs.norm(path || ".env", ip.cwd)); if (t == null) return null; var out = []; t.split("\n").forEach(function (l) { var m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(l); if (!m || /^\s*#/.test(l)) return; var v = m[2].replace(/^(['"])(.*)\1$/, "$2").replace(/\s+#.*$/, ""); out.push([m[1], v]); }); return out; }
    return mod("dotenv", {
      load_dotenv: B("load_dotenv", function (a, k) { var os = ip.importModule("os"), pairs = parse(a.length ? pathArg(a[0]) : kwv(k, "dotenv_path", null)); if (!pairs) return false; var over = truthy(kwv(k, "override", false)); pairs.forEach(function (p) { if (over || dictGet(ip.environ.store, p[0]) === undefined) dictSet(ip.environ.store, p[0], p[1]); }); void os; return true; }),
      dotenv_values: B("dotenv_values", function (a) { return dictFrom(parse(a.length ? pathArg(a[0]) : null) || []); }),
      find_dotenv: B("find_dotenv", function () { return ip.w.fs.exists(ip.w.fs.norm(".env", ip.cwd)) ? ip.w.fs.norm(".env", ip.cwd) : ""; })
    });
  };
  /* ================================================== third party: pytest (module side) */
  MODS.pytest = function (ip) {
    var Failed = excCls("Failed", EXC.Exception, "Failed"); Failed.qualname = "Failed";
    var Skipped = excCls("Skipped", EXC.Exception, "Skipped");
    function marker(name) { return new Native("pytest.Mark", {}, { getattr: function () { return undefined; }, call: function (a, k) { var args = a, kw = k; return B("mark", function (x) { var f = x[0]; f.attrs = f.attrs || {}; f.attrs["__mark_" + name] = { args: args, kw: kw }; return f; }); } }); }
    var mark = new Native("pytest.MarkGenerator", {}, { getattr: function (n) { return marker(n); } });
    return mod("pytest", {
      raises: B("raises", function (a, k) {
        var expected = a[0], match = kwv(k, "match", null), info = new Native("ExceptionInfo", { value: null, type: null });
        var cm = new Native("RaisesContext", {});
        cm.a.__enter__ = B("__enter__", function () { return info; });
        cm.a.__exit__ = B("__exit__", function (x) {
          if (x[0] === null) { var names = expected instanceof Tuple ? expected.items.map(function (c) { return c.name; }).join(", ") : expected.name; throwExc(Failed, "DID NOT RAISE <class '" + names + "'>"); }
          var ok = expected instanceof Tuple ? expected.items.some(function (c) { return PY.isSub(x[0], c); }) : PY.isSub(x[0], expected);
          if (!ok) return false;
          if (match !== null) { var s = str(x[1], ip); if (!new RegExp(match.replace(/\(\?P</g, "(?<")).test(s)) raise("AssertionError", "Regex pattern did not match.\n Regex: " + repr(match) + "\n Input: " + repr(s)); }
          info.a.value = x[1]; info.a.type = x[0];
          return true;
        });
        return cm;
      }),
      fixture: B("fixture", function (a, k) { function tag(f) { f.attrs = f.attrs || {}; f.attrs.__fixture = true; return f; } if (a.length && a[0] instanceof Func) return tag(a[0]); return B("fixture", function (x) { return tag(x[0]); }); }),
      mark: mark,
      approx: B("approx", function (a, k) { var v = num(a[0]), rel = num(kwv(k, "rel", F(1e-6))), abs = num(kwv(k, "abs", F(1e-12))); return new Native("ApproxScalar", {}, { eq: function (b) { return isNum(b) && Math.abs(num(b) - v) <= Math.max(rel * Math.abs(v), abs); }, repr: function () { return v + " ± " + (rel * Math.abs(v)).toExponential(1); } }); }),
      fail: B("fail", function (a) { throwExc(Failed, a.length ? a[0] : ""); }),
      skip: B("skip", function (a) { throwExc(Skipped, a.length ? a[0] : ""); }),
      Failed: Failed, Skipped: Skipped
    });
  };
  /* Approx needs reverse equality: make eq() try Natives on either side. */
  var origEq = PY.eq;
  PY.eq = function (a, b, ip) { if (b instanceof Native && b.eq && !(a instanceof Native)) return b.eq(a); return origEq(a, b, ip); };

  PY.globPaths = globPaths; PY.strftime = strftime; PY.sleep = sleep; PY.sha256 = sha256; PY.md5 = md5;
})();
