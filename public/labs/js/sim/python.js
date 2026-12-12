/* A real (small) Python 3 interpreter for the labs: tokenizer, parser and
   tree-walking evaluator. It runs inside the simulated machine, so files,
   environment variables and subprocess calls all see the same world.
   Supported: the everyday language (functions, classes, exceptions, with,
   comprehensions, f-strings, slicing, unpacking, lambdas, decorators,
   generators) and the standard-library pieces DevOps scripts use
   (see pylib.js). Error messages and tracebacks follow CPython 3.12. */
(function () {
  "use strict";
  var DA = window.DA;
  var PY = DA.py = {};

  /* =============================================================== values */
  function Float(v) { this.f = v; }
  function Tuple(items, fields) { this.items = items; if (fields) this.fields = fields; }
  function Bytes(s) { this.s = s; }
  function Dict() { this.m = new Map(); }
  function PySet(frozen) { this.m = new Map(); this.frozen = !!frozen; }
  function Range(a, b, s) { this.start = a; this.stop = b; this.step = s; }
  function Func(o) { for (var k in o) this[k] = o[k]; }
  function Builtin(name, fn, self) { this.name = name; this.fn = fn; this.self = self; }
  function Bound(self, fn) { this.self = self; this.fn = fn; }
  function Cls(name, bases, d) { this.name = name; this.bases = bases || []; this.d = d || {}; this.id = ++objId; }
  function Inst(cls) { this.cls = cls; this.d = {}; this.id = ++objId; }
  function Module(name, d) { this.name = name; this.d = d || {}; }
  function Native(type, a, opts) { this.type = type; this.a = a || {}; this.id = ++objId; if (opts) for (var k in opts) this[k] = opts[k]; }
  function Iter(items, kind) { this.items = items; this.i = 0; this.kind = kind || "iterator"; }
  function Prop(fget) { this.fget = fget; }
  function StaticM(fn) { this.fn = fn; }
  function ClassM(fn) { this.fn = fn; }
  var objId = 1000;
  PY.Float = Float; PY.Tuple = Tuple; PY.Bytes = Bytes; PY.Dict = Dict; PY.Set = PySet; PY.Range = Range; PY.Func = Func; PY.Builtin = Builtin; PY.Bound = Bound; PY.Cls = Cls; PY.Inst = Inst; PY.Module = Module; PY.Native = Native; PY.Iter = Iter;

  /* Errors: PyErr carries a Python exception instance. */
  function PyErr(inst) { this.inst = inst; this.tb = []; this.seen = {}; }
  PY.PyErr = PyErr;
  function Halt(msg) { this.msg = msg; }
  PY.Halt = Halt;
  var BREAK = { brk: 1 }, CONTINUE = { cont: 1 };
  function Ret(v) { this.v = v; }

  /* Built-in exception classes */
  var EXC = {};
  function exc(name, base) { var c = new Cls(name, base ? [EXC[base]] : []); c.builtin = true; c.isExc = true; EXC[name] = c; return c; }
  exc("BaseException"); exc("Exception", "BaseException"); exc("SystemExit", "BaseException"); exc("KeyboardInterrupt", "BaseException");
  exc("ArithmeticError", "Exception"); exc("ZeroDivisionError", "ArithmeticError"); exc("OverflowError", "ArithmeticError");
  exc("LookupError", "Exception"); exc("KeyError", "LookupError"); exc("IndexError", "LookupError");
  exc("ValueError", "Exception"); exc("UnicodeDecodeError", "ValueError"); exc("TypeError", "Exception"); exc("NameError", "Exception"); exc("UnboundLocalError", "NameError");
  exc("AttributeError", "Exception"); exc("AssertionError", "Exception"); exc("ImportError", "Exception"); exc("ModuleNotFoundError", "ImportError");
  exc("RuntimeError", "Exception"); exc("NotImplementedError", "RuntimeError"); exc("RecursionError", "RuntimeError"); exc("StopIteration", "Exception");
  exc("OSError", "Exception"); exc("FileNotFoundError", "OSError"); exc("FileExistsError", "OSError"); exc("PermissionError", "OSError"); exc("IsADirectoryError", "OSError"); exc("NotADirectoryError", "OSError"); exc("TimeoutError", "OSError"); exc("ConnectionError", "OSError");
  exc("EOFError", "Exception"); exc("SyntaxError", "Exception"); exc("IndentationError", "SyntaxError");
  EXC.IOError = EXC.OSError; EXC.EnvironmentError = EXC.OSError;
  PY.EXC = EXC;
  function mkExc(cls, args) { var e = new Inst(cls); e.d.args = new Tuple(args || []); return e; }
  function raise(name, msg) { var cls = typeof name === "string" ? EXC[name] : name; throw new PyErr(mkExc(cls, msg == null ? [] : [msg])); }
  PY.raise = raise; PY.mkExc = mkExc;
  function osErr(name, errno, text, path) { var e = mkExc(EXC[name], [errno, text]); e.d.errno = errno; e.d.strerror = text; e.d.filename = path; e.osMsg = "[Errno " + errno + "] " + text + (path != null ? ": " + repr(path) : ""); throw new PyErr(e); }
  PY.osErr = osErr;

  function isSub(c, base) { if (c === base) return true; for (var i = 0; i < c.bases.length; i++) if (isSub(c.bases[i], base)) return true; return false; }
  PY.isSub = isSub;

  /* ============================================================ tokenizer */
  var OPS = ["**=", "//=", ">>=", "<<=", "...", "->", ":=", "**", "//", "==", "!=", "<=", ">=", "<<", ">>", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "@=", "+", "-", "*", "/", "%", "<", ">", "=", "(", ")", "[", "]", "{", "}", ",", ":", ".", ";", "@", "&", "|", "^", "~"];
  var KEYWORDS = { False: 1, None: 1, True: 1, and: 1, as: 1, assert: 1, async: 1, await: 1, break: 1, class: 1, continue: 1, def: 1, del: 1, elif: 1, else: 1, except: 1, finally: 1, for: 1, from: 1, global: 1, if: 1, import: 1, in: 1, is: 1, lambda: 1, nonlocal: 1, not: 1, or: 1, pass: 1, raise: 1, return: 1, try: 1, while: 1, with: 1, yield: 1 };

  function SyntaxErr(msg, line, col, kind) { this.msg = msg; this.line = line; this.col = col; this.kind = kind || "SyntaxError"; }
  PY.SyntaxErr = SyntaxErr;

  function tokenize(src) {
    var toks = [], i = 0, line = 1, lineStart = 0, depth = 0, indents = [0], atLineStart = true, n = src.length;
    var brackets = [];
    function push(t, v, extra) { var o = { t: t, v: v, line: line, col: i - lineStart }; if (extra) for (var k in extra) o[k] = extra[k]; toks.push(o); return o; }
    while (i < n) {
      if (atLineStart && depth === 0) {
        var col = 0, j = i;
        while (j < n && (src[j] === " " || src[j] === "\t")) { col += src[j] === "\t" ? 8 - (col % 8) : 1; j++; }
        if (j >= n) { i = j; break; }
        if (src[j] === "\n" || src[j] === "#" || (src[j] === "\r")) {
          while (j < n && src[j] !== "\n") j++;
          i = j + 1; line++; lineStart = i; continue;
        }
        i = j; atLineStart = false;
        var top = indents[indents.length - 1];
        if (col > top) { indents.push(col); push("INDENT", col); }
        else if (col < top) {
          while (indents.length && col < indents[indents.length - 1]) { indents.pop(); push("DEDENT", col); }
          if (col !== indents[indents.length - 1]) throw new SyntaxErr("unindent does not match any outer indentation level", line, col, "IndentationError");
        }
      }
      var c = src[i];
      if (c === "\n") { if (depth === 0) push("NEWLINE", "\n"); i++; line++; lineStart = i; atLineStart = depth === 0; continue; }
      if (c === " " || c === "\t" || c === "\r" || c === "\f") { i++; continue; }
      if (c === "#") { while (i < n && src[i] !== "\n") i++; continue; }
      if (c === "\\" && src[i + 1] === "\n") { i += 2; line++; lineStart = i; continue; }
      // strings (with optional prefix)
      var pm = /^([rRbBfFuU]{1,2})?('''|"""|'|")/.exec(src.slice(i, i + 5));
      if (pm && (!pm[1] || /^(r|b|f|u|rb|br|fr|rf)$/i.test(pm[1]))) {
        var prefix = (pm[1] || "").toLowerCase(), q = pm[2], startLine = line, startCol = i - lineStart;
        i += pm[0].length;
        var raw = "", closed = false;
        while (i < n) {
          if (src.substr(i, q.length) === q) { i += q.length; closed = true; break; }
          var ch = src[i];
          if (ch === "\n") { if (q.length === 1) break; line++; lineStart = i + 1; }
          if (ch === "\\" && i + 1 < n) { raw += ch + src[i + 1]; if (src[i + 1] === "\n") { line++; lineStart = i + 2; } i += 2; continue; }
          raw += ch; i++;
        }
        if (!closed) throw new SyntaxErr(q.length === 3 ? "unterminated triple-quoted string literal (detected at line " + line + ")" : "unterminated string literal (detected at line " + startLine + ")", startLine, startCol);
        var tok = { t: "STR", line: startLine, col: startCol, prefix: prefix, raw: raw };
        tok.v = prefix.indexOf("r") >= 0 ? raw : unescape(raw);
        toks.push(tok);
        continue;
      }
      var nm = /^(0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(\d[\d_]*\.?[\d_]*|\.\d[\d_]*)([eE][+-]?\d+)?j?)/.exec(src.slice(i, i + 64));
      if (nm && /[\d.]/.test(c) && !(c === "." && !/\d/.test(src[i + 1] || ""))) {
        var txt = nm[0].replace(/_/g, ""), val, isF = false;
        if (/^0[xX]/.test(txt)) val = parseInt(txt.slice(2), 16);
        else if (/^0[oO]/.test(txt)) val = parseInt(txt.slice(2), 8);
        else if (/^0[bB]/.test(txt)) val = parseInt(txt.slice(2), 2);
        else { val = parseFloat(txt); isF = /[.eE]/.test(txt); }
        push("NUM", isF ? new Float(val) : val);
        i += nm[0].length;
        if (/[A-Za-z_]/.test(src[i] || "")) throw new SyntaxErr("invalid decimal literal", line, i - lineStart);
        continue;
      }
      var idm = /^[A-Za-z_\u00c0-\uffff][A-Za-z0-9_\u00c0-\uffff]*/.exec(src.slice(i, i + 100));
      if (idm) { push(KEYWORDS[idm[0]] ? "KW" : "NAME", idm[0]); i += idm[0].length; continue; }
      var op = null;
      for (var k = 0; k < OPS.length; k++) if (src.substr(i, OPS[k].length) === OPS[k]) { op = OPS[k]; break; }
      if (op) {
        if (op === "(" || op === "[" || op === "{") { depth++; brackets.push({ c: op, line: line, col: i - lineStart }); }
        if (op === ")" || op === "]" || op === "}") {
          var open = brackets.pop();
          if (!open) throw new SyntaxErr("unmatched '" + op + "'", line, i - lineStart);
          var want = { "(": ")", "[": "]", "{": "}" }[open.c];
          if (want !== op) throw new SyntaxErr("closing parenthesis '" + op + "' does not match opening parenthesis '" + open.c + "'" + (open.line !== line ? " on line " + open.line : ""), line, i - lineStart);
          depth--;
        }
        push("OP", op); i += op.length; continue;
      }
      if (c === "!") throw new SyntaxErr("invalid syntax", line, i - lineStart);
      if (c === "$" || c === "?" || c === "`") throw new SyntaxErr("invalid syntax", line, i - lineStart);
      throw new SyntaxErr("invalid character '" + c + "' (U+" + c.charCodeAt(0).toString(16).toUpperCase() + ")", line, i - lineStart);
    }
    if (brackets.length) { var b = brackets.pop(); throw new SyntaxErr("'" + b.c + "' was never closed", b.line, b.col); }
    if (toks.length && toks[toks.length - 1].t !== "NEWLINE" && toks[toks.length - 1].t !== "DEDENT") push("NEWLINE", "\n");
    while (indents.length > 1) { indents.pop(); push("DEDENT", 0); }
    push("EOF", null);
    return toks;
  }
  function unescape(s) {
    return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|N\{[^}]*\}|[0-7]{1,3}|\n|.)/g, function (m, e) {
      switch (e[0]) {
        case "n": return "\n"; case "t": return "\t"; case "r": return "\r"; case "\\": return "\\"; case "'": return "'"; case '"': return '"';
        case "a": return "\x07"; case "b": return "\b"; case "f": return "\f"; case "v": return "\v"; case "\n": return "";
        case "x": case "u": return String.fromCharCode(parseInt(e.slice(1), 16));
        default: if (/[0-7]/.test(e[0])) return String.fromCharCode(parseInt(e, 8)); return "\\" + e;
      }
    });
  }

  /* =============================================================== parser */
  function Parser(toks, src) { this.toks = toks; this.p = 0; this.src = src; }
  var PP = Parser.prototype;
  PP.peek = function (o) { return this.toks[this.p + (o || 0)]; };
  PP.next = function () { return this.toks[this.p++]; };
  PP.is = function (t, v, o) { var k = this.peek(o); return k.t === t && (v == null || k.v === v); };
  PP.isOp = function (v) { return this.is("OP", v); };
  PP.isKw = function (v) { return this.is("KW", v); };
  PP.accept = function (t, v) { if (this.is(t, v)) return this.next(); return null; };
  PP.fail = function (msg, tok) { tok = tok || this.peek(); throw new SyntaxErr(msg || "invalid syntax", tok.line, tok.col); };
  PP.expect = function (t, v, msg) {
    if (this.is(t, v)) return this.next();
    var k = this.peek();
    if (v === ":" && (k.t === "NEWLINE" || k.t !== "OP" || k.v !== ":")) { var prev = this.toks[this.p - 1]; this.fail(msg || "expected ':'", k.t === "NEWLINE" ? { line: prev.line, col: prev.col + String(prev.v == null ? "" : prev.raw != null ? prev.raw : prev.v).length } : k); }
    this.fail(msg || "invalid syntax");
  };
  PP.file = function () {
    var body = [];
    while (!this.is("EOF")) {
      if (this.accept("NEWLINE")) continue;
      if (this.is("INDENT")) this.failIndent("unexpected indent");
      body = body.concat(this.stmt());
    }
    return body;
  };
  PP.failIndent = function (msg) { var k = this.peek(); throw new SyntaxErr(msg, k.line, k.col, "IndentationError"); };
  PP.block = function (what, line) {
    this.expect("OP", ":");
    if (!this.is("NEWLINE")) return this.simple();
    this.next();
    if (!this.is("INDENT")) { var k = this.peek(); throw new SyntaxErr("expected an indented block after " + what + " on line " + line, k.line, k.col, "IndentationError"); }
    this.next();
    var body = [];
    while (!this.is("DEDENT") && !this.is("EOF")) {
      if (this.accept("NEWLINE")) continue;
      if (this.is("INDENT")) this.failIndent("unexpected indent");
      body = body.concat(this.stmt());
    }
    this.accept("DEDENT");
    return body;
  };
  PP.stmt = function () {
    var k = this.peek();
    if (k.t === "KW") {
      switch (k.v) {
        case "if": return [this.ifStmt()];
        case "while": return [this.whileStmt()];
        case "for": return [this.forStmt()];
        case "try": return [this.tryStmt()];
        case "with": return [this.withStmt()];
        case "def": return [this.defStmt([])];
        case "class": return [this.classStmt([])];
        case "async": this.fail("async code is not supported in this simulator");
      }
    }
    if (k.t === "OP" && k.v === "@") {
      var decos = [];
      while (this.accept("OP", "@")) { decos.push(this.test()); this.expect("NEWLINE"); }
      if (this.isKw("def")) return [this.defStmt(decos)];
      if (this.isKw("class")) return [this.classStmt(decos)];
      this.fail();
    }
    return this.simple();
  };
  PP.simple = function () {
    var out = [this.small()];
    while (this.accept("OP", ";")) { if (this.is("NEWLINE")) break; out.push(this.small()); }
    if (!this.is("NEWLINE") && !this.is("EOF")) {
      var k = this.peek();
      if (out[0].type === "Expr" && out[0].v.type === "Name" && out[0].v.id === "print" && (k.t === "STR" || k.t === "NAME" || k.t === "NUM")) this.fail("Missing parentheses in call to 'print'. Did you mean print(...)?", { line: out[0].line, col: 0 });
      if (k.t === "OP" && k.v === "=" ) this.fail("cannot assign to expression here. Maybe you meant '==' instead of '='?");
      this.fail("invalid syntax");
    }
    this.accept("NEWLINE");
    return out;
  };
  PP.small = function () {
    var k = this.peek(), line = k.line;
    if (k.t === "KW") {
      switch (k.v) {
        case "pass": this.next(); return { type: "Pass", line: line };
        case "break": this.next(); return { type: "Break", line: line };
        case "continue": this.next(); return { type: "Continue", line: line };
        case "return": this.next(); return { type: "Return", line: line, v: this.endOfSmall() ? null : this.testlist() };
        case "raise": this.next(); var r = { type: "Raise", line: line, exc: null, cause: null }; if (!this.endOfSmall()) { r.exc = this.test(); if (this.accept("KW", "from")) r.cause = this.test(); } return r;
        case "global": case "nonlocal": this.next(); var names = [this.expect("NAME").v]; while (this.accept("OP", ",")) names.push(this.expect("NAME").v); return { type: k.v === "global" ? "Global" : "Nonlocal", line: line, names: names };
        case "import": return this.importStmt();
        case "from": return this.fromStmt();
        case "assert": this.next(); var t = this.test(), m = null; if (this.accept("OP", ",")) m = this.test(); return { type: "Assert", line: line, test: t, msg: m };
        case "del": this.next(); return { type: "Del", line: line, targets: this.exprlist() };
        case "yield": break;
      }
    }
    if (k.t === "NAME" && (k.v === "print" || k.v === "exec") && this.peek(1).t === "STR" && this.peek(1).line === k.line) this.fail("Missing parentheses in call to '" + k.v + "'. Did you mean " + k.v + "(...)?");
    var first = this.testlistStar();
    if (this.is("OP", ":") && !first.tuple) {
      this.next(); var ann = this.test(), val = null;
      if (this.accept("OP", "=")) val = this.isKw("yield") ? this.yieldExpr() : this.testlistStar();
      this.checkTarget(first);
      return { type: "AnnAssign", line: line, target: first, ann: ann, v: val };
    }
    var aug = this.peek();
    if (aug.t === "OP" && /^(\+|-|\*|\/|\/\/|%|\*\*|>>|<<|&|\||\^|@)=$/.test(aug.v)) {
      this.next(); this.checkTarget(first, true);
      return { type: "AugAssign", line: line, target: first, op: aug.v.slice(0, -1), v: this.isKw("yield") ? this.yieldExpr() : this.testlist() };
    }
    if (this.is("OP", "=")) {
      var targets = [first], v;
      while (this.accept("OP", "=")) { v = this.isKw("yield") ? this.yieldExpr() : this.testlistStar(); targets.push(v); }
      v = targets.pop();
      var self = this; targets.forEach(function (t) { self.checkTarget(t); });
      return { type: "Assign", line: line, targets: targets, v: v };
    }
    return { type: "Expr", line: line, v: first };
  };
  PP.checkTarget = function (t, aug) {
    var self = this;
    if (t.type === "Name" || t.type === "Attr" || t.type === "Sub") return;
    if (!aug && (t.type === "Tuple" || t.type === "List")) { t.elts.forEach(function (e) { self.checkTarget(e.type === "Starred" ? e.v : e); }); return; }
    var what = { Call: "function call", Const: "literal", Compare: "comparison", BinOp: "expression", BoolOp: "expression", JoinedStr: "f-string expression" }[t.type] || "expression";
    throw new SyntaxErr("cannot assign to " + what + (t.type === "Compare" || t.type === "BinOp" || t.type === "Call" ? " here. Maybe you meant '==' instead of '='?" : ""), t.line, t.col || 0);
  };
  PP.endOfSmall = function () { return this.is("NEWLINE") || this.is("EOF") || this.isOp(";"); };
  PP.yieldExpr = function () {
    var line = this.next().line;
    if (this.accept("KW", "from")) return { type: "YieldFrom", line: line, v: this.test() };
    return { type: "Yield", line: line, v: this.endOfSmall() || this.isOp(")") ? null : this.testlist() };
  };
  PP.dotted = function () { var n = this.expect("NAME").v; while (this.accept("OP", ".")) n += "." + this.expect("NAME").v; return n; };
  PP.importStmt = function () {
    var line = this.next().line, names = [];
    do { var mod = this.dotted(), as = null; if (this.accept("KW", "as")) as = this.expect("NAME").v; names.push({ mod: mod, as: as }); } while (this.accept("OP", ","));
    return { type: "Import", line: line, names: names };
  };
  PP.fromStmt = function () {
    var line = this.next().line, dots = "";
    while (this.isOp(".") || this.isOp("...")) dots += this.next().v;
    var mod = this.is("NAME") ? this.dotted() : "";
    this.expect("KW", "import");
    var names = [], paren = this.accept("OP", "(");
    if (this.accept("OP", "*")) names.push({ name: "*" });
    else do { if (paren && this.isOp(")")) break; var nm = this.expect("NAME").v, as = null; if (this.accept("KW", "as")) as = this.expect("NAME").v; names.push({ name: nm, as: as }); } while (this.accept("OP", ","));
    if (paren) this.expect("OP", ")");
    return { type: "ImportFrom", line: line, mod: dots + mod, names: names };
  };
  PP.ifStmt = function () {
    var t = this.next(), test = this.namedTest(), body = this.block("'" + t.v + "' statement", t.line), orelse = [];
    if (this.isKw("elif")) orelse = [this.ifStmt()];
    else if (this.isKw("else")) { var e = this.next(); orelse = this.block("'else' statement", e.line); }
    return { type: "If", line: t.line, test: test, body: body, orelse: orelse };
  };
  PP.whileStmt = function () {
    var t = this.next(), test = this.namedTest(), body = this.block("'while' statement", t.line), orelse = [];
    if (this.isKw("else")) { var e = this.next(); orelse = this.block("'else' statement", e.line); }
    return { type: "While", line: t.line, test: test, body: body, orelse: orelse };
  };
  PP.forStmt = function () {
    var t = this.next(), target = this.exprlist();
    if (!this.isKw("in")) this.fail("invalid syntax. Did you forget 'in'?");
    this.next();
    var iter = this.testlist(), body = this.block("'for' statement", t.line), orelse = [];
    if (this.isKw("else")) { var e = this.next(); orelse = this.block("'else' statement", e.line); }
    this.checkTarget(target);
    return { type: "For", line: t.line, target: target, iter: iter, body: body, orelse: orelse };
  };
  PP.tryStmt = function () {
    var t = this.next(), body = this.block("'try' statement", t.line), handlers = [], orelse = [], fin = [];
    while (this.isKw("except")) {
      var e = this.next(), h = { type: null, name: null, line: e.line };
      if (!this.isOp(":")) { h.type = this.test(); if (this.accept("OP", ",")) { var more = [h.type]; do { more.push(this.test()); } while (this.accept("OP", ",")); h.type = { type: "Tuple", elts: more, line: e.line }; } if (this.accept("KW", "as")) h.name = this.expect("NAME").v; }
      h.body = this.block("'except' statement", e.line);
      handlers.push(h);
    }
    if (this.isKw("else")) { var el = this.next(); orelse = this.block("'else' statement", el.line); }
    if (this.isKw("finally")) { var f = this.next(); fin = this.block("'finally' statement", f.line); }
    if (!handlers.length && !fin.length) this.fail("expected 'except' or 'finally' block");
    return { type: "Try", line: t.line, body: body, handlers: handlers, orelse: orelse, fin: fin };
  };
  PP.withStmt = function () {
    var t = this.next(), items = [], paren = false;
    if (this.isOp("(") ) { /* parenthesised with-items (3.10+) or a tuple expression */ }
    do { var ctxE = this.test(), as = null; if (this.accept("KW", "as")) { as = this.target(); } items.push({ ctx: ctxE, as: as }); } while (this.accept("OP", ","));
    void paren;
    return { type: "With", line: t.line, items: items, body: this.block("'with' statement", t.line) };
  };
  PP.target = function () { var e = this.atomExpr(); this.checkTarget(e); return e; };
  PP.params = function (end) {
    var ps = [], seenStar = false;
    while (!this.isOp(end)) {
      var p = { kind: "", line: this.peek().line };
      if (this.accept("OP", "**")) p.kind = "**";
      else if (this.accept("OP", "*")) { p.kind = "*"; seenStar = true; if (this.isOp(",") || this.isOp(end)) { p.bare = true; ps.push(p); if (!this.accept("OP", ",")) break; continue; } }
      else if (this.accept("OP", "/")) { if (!this.accept("OP", ",")) break; continue; }
      p.name = this.expect("NAME", null, "invalid syntax").v;
      if (end === ")" && this.accept("OP", ":")) p.ann = this.test();
      if (this.accept("OP", "=")) p.def = this.test();
      else if (!p.kind && ps.some(function (q) { return q.def && !q.kind; }) && !seenStar) this.fail("parameter without a default follows parameter with a default");
      p.kwonly = seenStar && !p.kind;
      ps.push(p);
      if (!this.accept("OP", ",")) break;
    }
    return ps;
  };
  PP.defStmt = function (decos) {
    var t = this.next(), name = this.expect("NAME").v;
    this.expect("OP", "(", "expected '('");
    var params = this.params(")");
    this.expect("OP", ")");
    if (this.accept("OP", "->")) this.test();
    var body = this.block("function definition", t.line);
    return { type: "Def", line: t.line, name: name, params: params, body: body, decos: decos, gen: hasYield(body) };
  };
  function hasYield(body) {
    var found = false;
    (function walk(n) {
      if (found || !n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.type === "Yield" || n.type === "YieldFrom") { found = true; return; }
      if (n.type === "Def" || n.type === "Lambda" || n.type === "ClassDef") return;
      for (var k in n) if (k !== "line" && n[k] && typeof n[k] === "object") walk(n[k]);
    })(body);
    return found;
  }
  PP.classStmt = function (decos) {
    var t = this.next(), name = this.expect("NAME").v, bases = [], kw = [];
    if (this.accept("OP", "(")) { while (!this.isOp(")")) { if (this.is("NAME") && this.is("OP", "=", 1)) { var k = this.next().v; this.next(); kw.push({ k: k, v: this.test() }); } else bases.push(this.test()); if (!this.accept("OP", ",")) break; } this.expect("OP", ")"); }
    return { type: "ClassDef", line: t.line, name: name, bases: bases, body: this.block("class definition", t.line), decos: decos };
  };
  /* ------------------------------------------------------- expressions */
  PP.namedTest = function () {
    if (this.is("NAME") && this.is("OP", ":=", 1)) { var n = this.next(); this.next(); return { type: "NamedExpr", line: n.line, name: n.v, v: this.test() }; }
    return this.test();
  };
  PP.testlist = function () {
    var line = this.peek().line, first = this.test();
    if (!this.isOp(",")) return first;
    var elts = [first];
    while (this.accept("OP", ",")) { if (this.endTestlist()) break; elts.push(this.test()); }
    return { type: "Tuple", line: line, elts: elts, tuple: true };
  };
  PP.testlistStar = function () {
    var line = this.peek().line, first = this.starOrTest();
    if (!this.isOp(",")) return first;
    var elts = [first];
    while (this.accept("OP", ",")) { if (this.endTestlist()) break; elts.push(this.starOrTest()); }
    return { type: "Tuple", line: line, elts: elts, tuple: true };
  };
  PP.endTestlist = function () { var k = this.peek(); return k.t === "NEWLINE" || k.t === "EOF" || (k.t === "OP" && /^(=|\)|\]|\}|:|;|\+=|-=|\*=|\/=)$/.test(k.v)) || (k.t === "KW" && k.v === "in"); };
  PP.starOrTest = function () { if (this.isOp("*")) { var t = this.next(); return { type: "Starred", line: t.line, v: this.bitor() }; } return this.namedTest(); };
  PP.exprlist = function () {
    var line = this.peek().line, first = this.starOrExpr();
    if (!this.isOp(",")) return first;
    var elts = [first];
    while (this.accept("OP", ",")) { if (this.endTestlist()) break; elts.push(this.starOrExpr()); }
    return { type: "Tuple", line: line, elts: elts, tuple: true };
  };
  PP.starOrExpr = function () { if (this.isOp("*")) { var t = this.next(); return { type: "Starred", line: t.line, v: this.bitor() }; } return this.bitor(); };
  PP.test = function () {
    if (this.isKw("lambda")) return this.lambda();
    var line = this.peek().line, col = this.peek().col, body = this.orTest();
    if (this.isKw("if") ) {
      this.next(); var test = this.orTest();
      if (!this.isKw("else")) this.fail("expected 'else' after 'if' expression");
      this.next();
      return { type: "IfExp", line: line, test: test, body: body, orelse: this.test() };
    }
    if (body && body.col == null) body.col = col;
    return body;
  };
  PP.testNoCond = function () { if (this.isKw("lambda")) return this.lambda(); return this.orTest(); };
  PP.lambda = function () {
    var t = this.next(), params = this.params(":");
    this.expect("OP", ":");
    return { type: "Lambda", line: t.line, params: params, body: this.test() };
  };
  PP.orTest = function () { var l = this.andTest(); while (this.isKw("or")) { var t = this.next(); l = { type: "BoolOp", op: "or", line: t.line, l: l, r: this.andTest() }; } return l; };
  PP.andTest = function () { var l = this.notTest(); while (this.isKw("and")) { var t = this.next(); l = { type: "BoolOp", op: "and", line: t.line, l: l, r: this.notTest() }; } return l; };
  PP.notTest = function () { if (this.isKw("not")) { var t = this.next(); return { type: "Not", line: t.line, v: this.notTest() }; } return this.comparison(); };
  PP.comparison = function () {
    var line = this.peek().line, col = this.peek().col, l = this.bitor(), ops = [], rs = [];
    for (;;) {
      var k = this.peek(), op = null;
      if (k.t === "OP" && /^(<|>|==|>=|<=|!=)$/.test(k.v)) { this.next(); op = k.v; }
      else if (k.t === "KW" && k.v === "in") { this.next(); op = "in"; }
      else if (k.t === "KW" && k.v === "not" && this.is("KW", "in", 1)) { this.next(); this.next(); op = "not in"; }
      else if (k.t === "KW" && k.v === "is") { this.next(); op = this.accept("KW", "not") ? "is not" : "is"; }
      else if (k.t === "OP" && k.v === "=" && false) { op = null; }
      if (!op) break;
      ops.push(op); rs.push(this.bitor());
    }
    if (!ops.length) return l;
    return { type: "Compare", line: line, col: col, l: l, ops: ops, rs: rs };
  };
  function binLevel(name, ops, nextFn) {
    PP[name] = function () {
      var l = this[nextFn]();
      for (;;) { var k = this.peek(); if (k.t === "OP" && ops.indexOf(k.v) >= 0) { this.next(); l = { type: "BinOp", op: k.v, line: k.line, l: l, r: this[nextFn]() }; } else break; }
      return l;
    };
  }
  binLevel("bitor", ["|"], "bitxor"); binLevel("bitxor", ["^"], "bitand"); binLevel("bitand", ["&"], "shift"); binLevel("shift", ["<<", ">>"], "arith"); binLevel("arith", ["+", "-"], "term"); binLevel("term", ["*", "/", "//", "%", "@"], "factor");
  PP.factor = function () {
    var k = this.peek();
    if (k.t === "OP" && (k.v === "-" || k.v === "+" || k.v === "~")) { this.next(); return { type: "Unary", op: k.v, line: k.line, v: this.factor() }; }
    return this.power();
  };
  PP.power = function () {
    if (this.isKw("await")) this.fail("'await' is not supported in this simulator");
    var b = this.atomExpr();
    if (this.isOp("**")) { var t = this.next(); return { type: "BinOp", op: "**", line: t.line, l: b, r: this.factor() }; }
    return b;
  };
  PP.atomExpr = function () {
    var e = this.atom();
    for (;;) {
      var k = this.peek();
      if (k.t !== "OP") break;
      if (k.v === "(") { this.next(); var a = this.callArgs(); e = { type: "Call", line: k.line, col: e.col, f: e, args: a.args, kw: a.kw }; }
      else if (k.v === "[") { this.next(); e = { type: "Sub", line: k.line, v: e, idx: this.subscript() }; this.expect("OP", "]"); }
      else if (k.v === ".") { this.next(); var nm = this.peek(); if (nm.t !== "NAME" && nm.t !== "KW") this.fail(); this.next(); e = { type: "Attr", line: k.line, v: e, name: nm.v }; }
      else break;
    }
    return e;
  };
  PP.callArgs = function () {
    var args = [], kw = [];
    while (!this.isOp(")")) {
      if (this.accept("OP", "**")) kw.push({ k: null, v: this.test() });
      else if (this.accept("OP", "*")) args.push({ type: "Starred", v: this.test() });
      else if (this.is("NAME") && this.is("OP", "=", 1)) { var k = this.next().v; this.next(); kw.push({ k: k, v: this.test() }); }
      else {
        var t = this.namedTest();
        if (this.isKw("for")) t = this.comp("GenExp", t, ")");
        else if (kw.length && !kw[kw.length - 1].k === false) this.fail("positional argument follows keyword argument");
        if (kw.length && kw.some(function (x) { return x.k; })) this.fail("positional argument follows keyword argument");
        args.push(t);
      }
      if (!this.accept("OP", ",")) break;
    }
    this.expect("OP", ")", "'(' was never closed");
    return { args: args, kw: kw };
  };
  PP.subscript = function () {
    var line = this.peek().line, items = [this.sliceItem()];
    var tup = false;
    while (this.accept("OP", ",")) { tup = true; if (this.isOp("]")) break; items.push(this.sliceItem()); }
    return tup ? { type: "Tuple", line: line, elts: items } : items[0];
  };
  PP.sliceItem = function () {
    var line = this.peek().line, lo = null, hi = null, st = null;
    if (!this.isOp(":")) { lo = this.test(); if (!this.isOp(":")) return lo; }
    this.expect("OP", ":");
    if (!this.isOp(":") && !this.isOp("]") && !this.isOp(",")) hi = this.test();
    if (this.accept("OP", ":")) { if (!this.isOp("]") && !this.isOp(",")) st = this.test(); }
    return { type: "Slice", line: line, lo: lo, hi: hi, st: st };
  };
  PP.comp = function (kind, elt, close, valueElt) {
    var gens = [];
    while (this.isKw("for")) {
      this.next();
      var target = this.exprlist();
      this.expect("KW", "in");
      var iter = this.orTest(), ifs = [];
      while (this.isKw("if")) { this.next(); ifs.push(this.testNoCond()); }
      gens.push({ target: target, iter: iter, ifs: ifs });
    }
    void close;
    return { type: kind, line: elt.line, elt: elt, value: valueElt, gens: gens };
  };
  PP.atom = function () {
    var k = this.peek();
    if (k.t === "NAME") { this.next(); return { type: "Name", id: k.v, line: k.line, col: k.col }; }
    if (k.t === "NUM") { this.next(); return { type: "Const", v: k.v, line: k.line, col: k.col }; }
    if (k.t === "STR") {
      var parts = [], isB = false, isF = false;
      while (this.is("STR")) { var s = this.next(); if (s.prefix.indexOf("b") >= 0) isB = true; if (s.prefix.indexOf("f") >= 0) { isF = true; parts.push(this.fstring(s)); } else parts.push({ type: "Const", v: s.v, line: s.line }); }
      if (isB) return { type: "Const", v: new Bytes(parts.map(function (p) { return p.v; }).join("")), line: k.line };
      if (!isF) return { type: "Const", v: parts.map(function (p) { return p.v; }).join(""), line: k.line, col: k.col };
      var vals = [];
      parts.forEach(function (p) { if (p.type === "JoinedStr") vals = vals.concat(p.vals); else vals.push(p); });
      return { type: "JoinedStr", vals: vals, line: k.line, col: k.col };
    }
    if (k.t === "KW") {
      if (k.v === "None") { this.next(); return { type: "Const", v: null, line: k.line }; }
      if (k.v === "True") { this.next(); return { type: "Const", v: true, line: k.line }; }
      if (k.v === "False") { this.next(); return { type: "Const", v: false, line: k.line }; }
      if (k.v === "yield") return this.yieldExpr();
      if (k.v === "lambda") return this.lambda();
    }
    if (k.t === "OP") {
      if (k.v === "...") { this.next(); return { type: "Const", v: PY.Ellipsis, line: k.line }; }
      if (k.v === "(") {
        this.next();
        if (this.accept("OP", ")")) return { type: "Tuple", elts: [], line: k.line };
        if (this.isKw("yield")) { var y = this.yieldExpr(); this.expect("OP", ")"); return y; }
        var first = this.starOrTest();
        if (this.isKw("for")) { var g = this.comp("GenExp", first, ")"); this.expect("OP", ")"); return g; }
        if (this.accept("OP", ")")) { if (first.type === "Starred") this.fail("cannot use starred expression here"); first.paren = true; return first; }
        var elts = [first];
        while (this.accept("OP", ",")) { if (this.isOp(")")) break; elts.push(this.starOrTest()); }
        this.expect("OP", ")");
        return { type: "Tuple", elts: elts, line: k.line };
      }
      if (k.v === "[") {
        this.next();
        if (this.accept("OP", "]")) return { type: "List", elts: [], line: k.line };
        var f1 = this.starOrTest();
        if (this.isKw("for")) { var lc = this.comp("ListComp", f1, "]"); this.expect("OP", "]"); return lc; }
        var le = [f1];
        while (this.accept("OP", ",")) { if (this.isOp("]")) break; le.push(this.starOrTest()); }
        this.expect("OP", "]", "'[' was never closed");
        return { type: "List", elts: le, line: k.line };
      }
      if (k.v === "{") {
        this.next();
        if (this.accept("OP", "}")) return { type: "DictE", keys: [], vals: [], line: k.line };
        if (this.accept("OP", "**")) return this.dictRest(k, null, this.bitor());
        var fk = this.starOrTest();
        if (this.accept("OP", ":")) {
          var fv = this.test();
          if (this.isKw("for")) { var dc = this.comp("DictComp", fk, "}", fv); this.expect("OP", "}"); return dc; }
          return this.dictRest(k, fk, fv);
        }
        if (this.isKw("for")) { var sc = this.comp("SetComp", fk, "}"); this.expect("OP", "}"); return sc; }
        var se = [fk];
        while (this.accept("OP", ",")) { if (this.isOp("}")) break; se.push(this.starOrTest()); }
        this.expect("OP", "}");
        return { type: "SetE", elts: se, line: k.line };
      }
    }
    if (k.t === "INDENT") this.failIndent("unexpected indent");
    if (k.t === "NEWLINE" || k.t === "EOF") this.fail("invalid syntax", k);
    if (k.t === "KW") this.fail("invalid syntax");
    this.fail("invalid syntax");
  };
  PP.dictRest = function (k, fk, fv) {
    var keys = [fk], vals = [fv];
    while (this.accept("OP", ",")) {
      if (this.isOp("}")) break;
      if (this.accept("OP", "**")) { keys.push(null); vals.push(this.bitor()); continue; }
      keys.push(this.test()); this.expect("OP", ":", "':' expected after dictionary key"); vals.push(this.test());
    }
    this.expect("OP", "}");
    return { type: "DictE", keys: keys, vals: vals, line: k.line };
  };
  /* f-strings */
  PP.fstring = function (tok) {
    var raw = tok.prefix.indexOf("r") >= 0 ? tok.raw : tok.raw, s = raw, vals = [], lit = "", i = 0;
    var isRaw = tok.prefix.indexOf("r") >= 0;
    function flush() { if (lit) { vals.push({ type: "Const", v: isRaw ? lit : unescape(lit), line: tok.line }); lit = ""; } }
    while (i < s.length) {
      var c = s[i];
      if (c === "{" && s[i + 1] === "{") { lit += "{"; i += 2; continue; }
      if (c === "}" && s[i + 1] === "}") { lit += "}"; i += 2; continue; }
      if (c === "}") throw new SyntaxErr("f-string: single '}' is not allowed", tok.line, tok.col);
      if (c === "{") {
        flush();
        var depth = 0, j = i + 1, q = null, exprEnd = -1, specStart = -1, conv = null;
        for (; j < s.length; j++) {
          var d = s[j];
          if (q) { if (d === q) q = null; continue; }
          if (d === "'" || d === '"') { q = d; continue; }
          if (d === "(" || d === "[" || d === "{") depth++;
          else if (d === ")" || d === "]" || (d === "}" && depth > 0)) depth--;
          else if (depth === 0 && d === "!" && s[j + 1] !== "=" && exprEnd < 0) { exprEnd = j; conv = s[j + 1]; j++; }
          else if (depth === 0 && d === ":" && specStart < 0) { if (exprEnd < 0) exprEnd = j; specStart = j + 1; }
          else if (depth === 0 && d === "}") break;
        }
        if (j >= s.length) throw new SyntaxErr("f-string: expecting '}'", tok.line, tok.col);
        if (exprEnd < 0) exprEnd = j;
        var exprSrc = s.slice(i + 1, exprEnd), selfDoc = false;
        if (/=\s*$/.test(exprSrc) && !/[=!<>]=\s*$/.test(exprSrc)) { selfDoc = true; }
        var spec = specStart >= 0 ? s.slice(specStart, j) : null;
        var exprText = selfDoc ? exprSrc.replace(/=\s*$/, "") : exprSrc;
        if (!exprText.trim()) throw new SyntaxErr("f-string: valid expression required before '}'", tok.line, tok.col);
        var sub;
        try { var tp = new Parser(tokenize("(" + exprText.replace(/\n/g, " ") + ")"), exprText); sub = tp.test(); }
        catch (e) { if (e instanceof SyntaxErr) throw new SyntaxErr("f-string: " + e.msg, tok.line, tok.col); throw e; }
        var specNode = null;
        if (spec != null) specNode = /\{/.test(spec) ? this.fstring({ raw: spec, prefix: "f", line: tok.line, col: tok.col }) : { type: "Const", v: spec };
        if (selfDoc) vals.push({ type: "Const", v: exprSrc, line: tok.line });
        vals.push({ type: "FormattedValue", v: sub, conv: conv || (selfDoc && spec == null ? "r" : null), spec: specNode, line: tok.line });
        i = j + 1;
        continue;
      }
      lit += c; i++;
    }
    flush();
    return { type: "JoinedStr", vals: vals, line: tok.line };
  };

  PY.parse = function (src) {
    var toks = tokenize(src.replace(/\r\n/g, "\n"));
    var p = new Parser(toks, src);
    return p.file();
  };
  PY.Ellipsis = new Native("ellipsis", {}, { str: "Ellipsis" });
  PY.NotImplemented = new Native("NotImplementedType", {}, { str: "NotImplemented" });

  /* ======================================================== value helpers */
  function typeName(v) {
    if (v === null || v === undefined) return "NoneType";
    if (v === true || v === false) return "bool";
    if (typeof v === "number") return "int";
    if (typeof v === "string") return "str";
    if (v instanceof Float) return "float";
    if (Array.isArray(v)) return "list";
    if (v instanceof Tuple) return "tuple";
    if (v instanceof Dict) return v.counter ? "Counter" : v.factory !== undefined ? "collections.defaultdict" : "dict";
    if (v instanceof PySet) return v.frozen ? "frozenset" : "set";
    if (v instanceof Bytes) return "bytes";
    if (v instanceof Range) return "range";
    if (v instanceof Func) return v.isGen ? "generator function" : "function";
    if (v instanceof Builtin) return "builtin_function_or_method";
    if (v instanceof Bound) return "method";
    if (v instanceof Cls) return "type";
    if (v instanceof Inst) return v.cls.name;
    if (v instanceof Module) return "module";
    if (v instanceof Native) return v.type;
    if (v instanceof Iter) return v.kind;
    return "object";
  }
  PY.typeName = typeName;
  function isNum(v) { return typeof v === "number" || v instanceof Float || v === true || v === false; }
  function num(v) { return v instanceof Float ? v.f : v === true ? 1 : v === false ? 0 : v; }
  function isInt(v) { return typeof v === "number" || v === true || v === false; }
  PY.num = num; PY.isNum = isNum;
  function mkNum(v, float) { return float ? new Float(v) : v; }

  function fmtFloat(x) {
    if (x !== x) return "nan";
    if (x === Infinity) return "inf";
    if (x === -Infinity) return "-inf";
    if (Number.isInteger(x) && Math.abs(x) < 1e16) return x.toFixed(1);
    var s = String(x);
    if (/e/.test(s)) s = s.replace(/e([+-])(\d)$/, "e$10$2");
    return s;
  }
  function strRepr(s) {
    var q = s.indexOf("'") >= 0 && s.indexOf('"') < 0 ? '"' : "'";
    var out = s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, function (c) { return "\\x" + ("0" + c.charCodeAt(0).toString(16)).slice(-2); });
    if (q === "'") out = out.replace(/'/g, "\\'");
    return q + out + q;
  }
  var reprDepth = 0;
  function repr(v, interp) {
    if (v === null || v === undefined) return "None";
    if (v === true) return "True";
    if (v === false) return "False";
    if (typeof v === "number") return String(v);
    if (typeof v === "string") return strRepr(v);
    if (v instanceof Float) return fmtFloat(v.f);
    if (reprDepth > 50) return "...";
    reprDepth++;
    try {
      if (Array.isArray(v)) return "[" + v.map(function (x) { return x === v ? "[...]" : repr(x, interp); }).join(", ") + "]";
      if (v instanceof Tuple) {
        if (v.fields) return (v.tname || "tuple") + "(" + v.items.map(function (x, i) { return v.fields[i] + "=" + repr(x, interp); }).join(", ") + ")";
        return "(" + v.items.map(function (x) { return repr(x, interp); }).join(", ") + (v.items.length === 1 ? "," : "") + ")";
      }
      if (v instanceof Dict) {
        var body = "{" + dictItems(v).map(function (kv) { return repr(kv[0], interp) + ": " + repr(kv[1], interp); }).join(", ") + "}";
        if (v.counter) return "Counter(" + (v.m.size ? body : "") + ")";
        if (v.factory !== undefined) return "defaultdict(" + (v.factory ? repr(v.factory, interp) : "None") + ", " + body + ")";
        return body;
      }
      if (v instanceof PySet) { var it = setItems(v); if (!it.length) return v.frozen ? "frozenset()" : "set()"; var b = "{" + it.map(function (x) { return repr(x, interp); }).join(", ") + "}"; return v.frozen ? "frozenset(" + b + ")" : b; }
      if (v instanceof Bytes) { var bq = v.s.indexOf("'") >= 0 && v.s.indexOf('"') < 0 ? '"' : "'"; return "b" + bq + v.s.split("").map(function (ch) { var c = ch.charCodeAt(0); if (ch === "\\") return "\\\\"; if (ch === bq) return "\\" + ch; if (ch === "\n") return "\\n"; if (ch === "\r") return "\\r"; if (ch === "\t") return "\\t"; if (c < 32 || c >= 127) return "\\x" + (c < 16 ? "0" : "") + c.toString(16); return ch; }).join("") + bq; }
      if (v instanceof Range) return "range(" + v.start + ", " + v.stop + (v.step !== 1 ? ", " + v.step : "") + ")";
      if (v instanceof Func) return "<function " + (v.qual || v.name) + " at 0x7f" + hexId(v) + ">";
      if (v instanceof Builtin) return "<built-in function " + v.name + ">";
      if (v instanceof Bound) return "<bound method " + (v.fn.name || "?") + " of " + repr(v.self, interp) + ">";
      if (v instanceof Cls) return "<class '" + (v.builtin ? "" : (v.module || "__main__") + ".") + v.name + "'>";
      if (v instanceof Module) return "<module '" + v.name + "'" + (v.builtinMod ? " (built-in)" : "") + ">";
      if (v instanceof Inst) {
        if (v.cls.isExc && !findAttr(v.cls, "__repr__")) { var a = v.d.args ? v.d.args.items : []; return v.cls.name + "(" + a.map(function (x) { return repr(x, interp); }).join(", ") + ")"; }
        var rm = findAttr(v.cls, "__repr__");
        if (rm && interp) return pyStr(interp.call(rm, [v]));
        return "<" + (v.cls.module || "__main__") + "." + v.cls.name + " object at 0x7f" + hexId(v) + ">";
      }
      if (v instanceof Native) { if (v.repr) return v.repr(interp); if (v.str) return typeof v.str === "function" ? v.str(interp) : v.str; return "<" + v.type + " object at 0x7f" + hexId(v) + ">"; }
      if (v instanceof Iter) return "<" + v.kind + " object at 0x7f" + hexId(v) + ">";
      if (v instanceof Prop) return "<property object>";
      return String(v);
    } finally { reprDepth--; }
  }
  function hexId(o) { return ("3a" + ((o.id || (o.id = ++objId)) * 48).toString(16)).slice(-10); }
  function str(v, interp) {
    if (typeof v === "string") return v;
    if (v instanceof Inst) {
      var sm = findAttr(v.cls, "__str__");
      if (sm && interp) return pyStr(interp.call(sm, [v]));
      if (v.cls.isExc) { if (v.osMsg) return v.osMsg; var a = v.d.args ? v.d.args.items : []; if (isSub(v.cls, EXC.KeyError) && a.length === 1) return repr(a[0], interp); return a.length === 0 ? "" : a.length === 1 ? str(a[0], interp) : repr(v.d.args, interp); }
    }
    if (v instanceof Native && v.str) return typeof v.str === "function" ? v.str(interp) : v.str;
    return repr(v, interp);
  }
  function pyStr(v) { if (typeof v !== "string") raise("TypeError", "__str__ returned non-string (type " + typeName(v) + ")"); return v; }
  PY.repr = repr; PY.str = str;

  /* hashing for dict/set keys */
  function hkey(v) {
    if (v === null || v === undefined) return "N";
    if (v === true) return "n:1";
    if (v === false) return "n:0";
    if (typeof v === "number") return "n:" + v;
    if (v instanceof Float) return "n:" + v.f;
    if (typeof v === "string") return "s:" + v;
    if (v instanceof Tuple) return "t:(" + v.items.map(hkey).join(",") + ")";
    if (v instanceof Bytes) return "b:" + v.s;
    if (v instanceof PySet && v.frozen) return "f:" + setItems(v).map(hkey).sort().join(",");
    if (Array.isArray(v)) raise("TypeError", "unhashable type: 'list'");
    if (v instanceof Dict) raise("TypeError", "unhashable type: 'dict'");
    if (v instanceof PySet) raise("TypeError", "unhashable type: 'set'");
    if (v.id == null) v.id = ++objId;
    return "o:" + v.id;
  }
  PY.hkey = hkey;
  function dictItems(d) { var out = []; d.m.forEach(function (kv) { out.push(kv); }); return out; }
  function dictGet(d, k) { var e = d.m.get(hkey(k)); return e ? e[1] : undefined; }
  function dictSet(d, k, v) { var h = hkey(k), e = d.m.get(h); if (e) e[1] = v; else d.m.set(h, [k, v]); }
  function dictFrom(pairs) { var d = new Dict(); pairs.forEach(function (p) { dictSet(d, p[0], p[1]); }); return d; }
  function setItems(s) { var out = []; s.m.forEach(function (v) { out.push(v); }); return out; }
  function setAdd(s, v) { s.m.set(hkey(v), v); }
  function setFrom(items, frozen) { var s = new PySet(frozen); items.forEach(function (x) { setAdd(s, x); }); return s; }
  PY.dictItems = dictItems; PY.dictGet = dictGet; PY.dictSet = dictSet; PY.dictFrom = dictFrom; PY.setItems = setItems; PY.setFrom = setFrom;

  function truthy(v, interp) {
    if (v === null || v === undefined || v === false) return false;
    if (v === true) return true;
    if (typeof v === "number") return v !== 0;
    if (typeof v === "string") return v.length > 0;
    if (v instanceof Float) return v.f !== 0;
    if (Array.isArray(v)) return v.length > 0;
    if (v instanceof Tuple) return v.items.length > 0;
    if (v instanceof Dict || v instanceof PySet) return v.m.size > 0;
    if (v instanceof Bytes) return v.s.length > 0;
    if (v instanceof Range) return rangeLen(v) > 0;
    if (v instanceof Inst && interp) {
      var b = findAttr(v.cls, "__bool__"); if (b) return truthy(interp.call(b, [v]));
      var l = findAttr(v.cls, "__len__"); if (l) return num(interp.call(l, [v])) > 0;
    }
    if (v instanceof Native && v.truthy) return v.truthy();
    return true;
  }
  PY.truthy = truthy;
  function rangeLen(r) { var n = r.step > 0 ? Math.ceil((r.stop - r.start) / r.step) : Math.ceil((r.start - r.stop) / -r.step); return Math.max(0, n); }

  function eq(a, b, interp) {
    if (a === b) return true;
    if (isNum(a) && isNum(b)) return num(a) === num(b);
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a === "string" || typeof b === "string") return false;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every(function (x, i) { return eq(x, b[i], interp); });
    if (a instanceof Tuple && b instanceof Tuple) return a.items.length === b.items.length && a.items.every(function (x, i) { return eq(x, b.items[i], interp); });
    if (a instanceof Dict && b instanceof Dict) { if (a.m.size !== b.m.size) return false; var ok = true; a.m.forEach(function (kv, h) { var o = b.m.get(h); if (!o || !eq(kv[1], o[1], interp)) ok = false; }); return ok; }
    if (a instanceof PySet && b instanceof PySet) { if (a.m.size !== b.m.size) return false; var ok2 = true; a.m.forEach(function (v, h) { if (!b.m.has(h)) ok2 = false; }); return ok2; }
    if (a instanceof Bytes && b instanceof Bytes) return a.s === b.s;
    if (a instanceof Range && b instanceof Range) return a.start === b.start && a.stop === b.stop && a.step === b.step;
    if (a instanceof Inst && interp) { var e = findAttr(a.cls, "__eq__"); if (e) { var r = interp.call(e, [a, b]); if (r !== PY.NotImplemented) return truthy(r); } }
    if (a instanceof Native && a.eq) return a.eq(b);
    return false;
  }
  PY.eq = eq;
  function cmp(a, b, op, interp) {
    if (isNum(a) && isNum(b)) { var x = num(a), y = num(b); return x < y ? -1 : x > y ? 1 : 0; }
    if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
    if ((Array.isArray(a) && Array.isArray(b)) || (a instanceof Tuple && b instanceof Tuple)) {
      var A = Array.isArray(a) ? a : a.items, B = Array.isArray(b) ? b : b.items;
      for (var i = 0; i < Math.min(A.length, B.length); i++) { if (!eq(A[i], B[i], interp)) return cmp(A[i], B[i], op, interp); }
      return A.length - B.length;
    }
    if (a instanceof PySet && b instanceof PySet) { var sub = setItems(a).every(function (x) { return b.m.has(hkey(x)); }); var sup = setItems(b).every(function (x) { return a.m.has(hkey(x)); }); if (op === "<=") return sub ? -1 : 1; if (op === ">=") return sup ? 1 : -1; if (op === "<") return sub && a.m.size < b.m.size ? -1 : 1; return sup && a.m.size > b.m.size ? 1 : -1; }
    if (a instanceof Native && a.cmp && b instanceof Native && b.type === a.type) return a.cmp(b);
    if (a instanceof Inst && interp) {
      var m = { "<": "__lt__", ">": "__gt__", "<=": "__le__", ">=": "__ge__" }[op], f = findAttr(a.cls, m);
      if (f) { var r = truthy(interp.call(f, [a, b])); return op === "<" || op === "<=" ? (r ? -1 : 1) : (r ? 1 : -1); }
      var lt = findAttr(a.cls, "__lt__");
      if (lt) { if (truthy(interp.call(lt, [a, b]))) return -1; if (truthy(interp.call(lt, [b, a]))) return 1; return 0; }
    }
    raise("TypeError", "'" + op + "' not supported between instances of '" + typeName(a) + "' and '" + typeName(b) + "'");
  }
  PY.cmp = cmp;

  /* ========================================================== attributes */
  function findAttr(cls, name) {
    if (Object.prototype.hasOwnProperty.call(cls.d, name)) return cls.d[name];
    for (var i = 0; i < cls.bases.length; i++) { var r = findAttr(cls.bases[i], name); if (r !== undefined) return r; }
    return undefined;
  }
  PY.findAttr = findAttr;
  function mro(cls) { var out = [cls]; cls.bases.forEach(function (b) { mro(b).forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); }); }); return out; }

  /* ================================================================ scope */
  function Scope(parent, globals, kind) { this.v = Object.create(null); this.parent = parent; this.globals = globals || this; this.kind = kind || "module"; this.gl = null; this.nl = null; }
  Scope.prototype.lookup = function (name) {
    var s = this;
    if (this.gl && this.gl[name]) s = this.globals;
    while (s) { if (name in s.v) return s.v[name]; s = s.parent; if (s && s.kind === "class") s = s.parent; }
    return undefined;
  };
  Scope.prototype.set = function (name, val) {
    if (this.gl && this.gl[name]) { this.globals.v[name] = val; return; }
    if (this.nl && this.nl[name]) { var s = this.parent; while (s && !(name in s.v)) s = s.parent; (s || this.parent).v[name] = val; return; }
    this.v[name] = val;
  };
  Scope.prototype.del = function (name) {
    var s = this.gl && this.gl[name] ? this.globals : this;
    if (!(name in s.v)) raise("NameError", "name '" + name + "' is not defined");
    delete s.v[name];
  };
  PY.Scope = Scope;

  /* =========================================================== interpreter */
  function Interp(opts) {
    this.w = opts.world;
    this.out = opts.out || function () {};
    this.errOut = opts.err || this.out;
    this.file = opts.file || "<stdin>";
    this.argv = opts.argv || [this.file];
    this.stdin = opts.stdin || "";
    this.steps = 0;
    this.maxSteps = opts.maxSteps || 2000000;
    this.depth = 0;
    this.frames = [];
    this.modules = {};
    this.sources = {};
    this.cwd = opts.cwd || (this.w ? this.w.cwd : "/");
    this.scriptDir = opts.scriptDir || this.cwd;
    this.globals = new Scope(null, null, "module");
    this.globals.v.__name__ = opts.name || "__main__";
    this.globals.v.__file__ = this.file;
    this.globals.v.__builtins__ = null;
    this.environ = null;
    this.exitCode = 0;
    if (opts.source != null) this.sources[this.file] = opts.source;
  }
  PY.Interp = Interp;
  var IP = Interp.prototype;

  IP.tickStep = function () {
    if (++this.steps > this.maxSteps) throw new Halt("Execution stopped: the program ran for too long (is there an infinite loop?)");
  };

  IP.run = function (src, scope) {
    scope = scope || this.globals;
    var tree = PY.parse(src);
    if (!("__doc__" in scope.v)) scope.v.__doc__ = docOf({ body: tree });
    this.frames.push({ file: this.file, name: "<module>", line: 0, id: ++objId });
    try { this.execBlock(tree, scope); }
    finally { this.frames.pop(); }
  };

  IP.execBlock = function (body, scope) { for (var i = 0; i < body.length; i++) this.exec(body[i], scope); };

  IP.exec = function (s, scope) {
    this.tickStep();
    var fr = this.frames[this.frames.length - 1];
    if (fr) fr.line = s.line;
    try { return this.execInner(s, scope); }
    catch (e) {
      if (e instanceof PyErr && fr && !e.seen[fr.id]) { e.seen[fr.id] = 1; e.tb.unshift({ file: fr.file, line: s.line, name: fr.name }); }
      throw e;
    }
  };

  IP.execInner = function (s, scope) {
    var self = this;
    switch (s.type) {
      case "Expr": {
        var v = this.eval(s.v, scope);
        if (this.replEcho && scope === this.globals && v !== null && v !== undefined) { this.out(repr(v, this) + "\n"); this.globals.v._ = v; }
        return;
      }
      case "Assign": {
        var val = this.eval(s.v, scope);
        for (var i = 0; i < s.targets.length; i++) this.assign(s.targets[i], val, scope);
        return;
      }
      case "AnnAssign": {
        if (scope.kind === "class") { (scope.ann = scope.ann || []).push({ name: s.target.id, hasDefault: s.v !== null }); }
        if (s.v !== null) this.assign(s.target, this.eval(s.v, scope), scope);
        return;
      }
      case "AugAssign": {
        var t = s.target, rhs = this.eval(s.v, scope), cur, objv, keyv;
        if (t.type === "Name") cur = this.loadName(t, scope);
        else if (t.type === "Attr") { objv = this.eval(t.v, scope); cur = this.getattr(objv, t.name); }
        else { objv = this.eval(t.v, scope); keyv = this.evalIndex(t.idx, scope); cur = this.getitem(objv, keyv); }
        var nv = this.inplace(s.op, cur, rhs);
        if (t.type === "Name") scope.set(t.id, nv);
        else if (t.type === "Attr") this.setattr(objv, t.name, nv);
        else this.setitem(objv, keyv, nv);
        return;
      }
      case "Pass": return;
      case "Break": throw BREAK;
      case "Continue": throw CONTINUE;
      case "Return": throw new Ret(s.v ? this.eval(s.v, scope) : null);
      case "If": {
        if (truthy(this.eval(s.test, scope), this)) this.execBlock(s.body, scope);
        else this.execBlock(s.orelse, scope);
        return;
      }
      case "While": {
        var broke = false;
        while (truthy(this.eval(s.test, scope), this)) {
          this.tickStep();
          try { this.execBlock(s.body, scope); }
          catch (e) { if (e === BREAK) { broke = true; break; } if (e === CONTINUE) continue; throw e; }
        }
        if (!broke) this.execBlock(s.orelse, scope);
        return;
      }
      case "For": {
        var it = this.iterate(this.eval(s.iter, scope)), broke2 = false;
        for (var k = 0; k < it.length; k++) {
          this.tickStep();
          this.assign(s.target, it[k], scope);
          try { this.execBlock(s.body, scope); }
          catch (e2) { if (e2 === BREAK) { broke2 = true; break; } if (e2 === CONTINUE) continue; throw e2; }
        }
        if (!broke2) this.execBlock(s.orelse, scope);
        return;
      }
      case "Def": {
        var fn = this.makeFunc(s, scope);
        for (var d = s.decos.length - 1; d >= 0; d--) fn = this.call(this.eval(s.decos[d], scope), [fn]);
        scope.set(s.name, fn);
        return;
      }
      case "ClassDef": return this.classDef(s, scope);
      case "Try": return this.tryStmt(s, scope);
      case "Raise": {
        if (!s.exc) {
          if (this.handling && this.handling.length) throw this.handling[this.handling.length - 1];
          raise("RuntimeError", "No active exception to reraise");
        }
        var ev = this.eval(s.exc, scope);
        if (ev instanceof Cls) ev = this.call(ev, []);
        if (!(ev instanceof Inst) || !ev.cls.isExc && !isSub(ev.cls, EXC.BaseException)) raise("TypeError", "exceptions must derive from BaseException");
        var pe = new PyErr(ev);
        if (s.cause) { var cv = this.eval(s.cause, scope); pe.cause = cv instanceof Cls ? this.call(cv, []) : cv; }
        else if (this.handling && this.handling.length) pe.context = this.handling[this.handling.length - 1];
        ev.err = pe;
        throw pe;
      }
      case "Assert": {
        if (!truthy(this.eval(s.test, scope), this)) {
          var msg = s.msg ? this.eval(s.msg, scope) : undefined;
          var ae = mkExc(EXC.AssertionError, msg === undefined ? [] : [msg]);
          ae.assertNode = s.test; ae.explain = this.explainAssert(s.test, scope);
          throw new PyErr(ae);
        }
        return;
      }
      case "Import": {
        s.names.forEach(function (n) {
          var m = self.importModule(n.mod);
          if (n.as) scope.set(n.as, m);
          else { var top = n.mod.split(".")[0]; scope.set(top, self.importModule(top)); }
        });
        return;
      }
      case "ImportFrom": {
        var mod = this.importModule(s.mod);
        s.names.forEach(function (n) {
          if (n.name === "*") { Object.keys(mod.d).forEach(function (k) { if (k[0] !== "_") scope.set(k, mod.d[k]); }); return; }
          var v2 = mod.d[n.name];
          if (v2 === undefined) { try { v2 = self.importModule(s.mod + "." + n.name); } catch (e) { v2 = undefined; } }
          if (v2 === undefined) raise("ImportError", "cannot import name '" + n.name + "' from '" + s.mod + "' (" + (mod.file || "unknown location") + ")");
          scope.set(n.as || n.name, v2);
        });
        return;
      }
      case "Global": scope.gl = scope.gl || {}; s.names.forEach(function (n) { scope.gl[n] = true; }); return;
      case "Nonlocal": scope.nl = scope.nl || {}; s.names.forEach(function (n) { scope.nl[n] = true; }); return;
      case "Del": {
        var tg = s.targets.type === "Tuple" ? s.targets.elts : [s.targets];
        tg.forEach(function (t2) {
          if (t2.type === "Name") scope.del(t2.id);
          else if (t2.type === "Sub") self.delitem(self.eval(t2.v, scope), self.evalIndex(t2.idx, scope));
          else if (t2.type === "Attr") { var o = self.eval(t2.v, scope); if (o instanceof Inst && t2.name in o.d) delete o.d[t2.name]; else raise("AttributeError", t2.name); }
        });
        return;
      }
      case "With": return this.withStmt(s, scope, 0);
    }
    throw new Error("unknown statement " + s.type);
  };

  IP.explainAssert = function (t, scope) {
    try {
      if (t.type === "Compare" && t.ops.length === 1) {
        var l = this.eval(t.l, scope), r = this.eval(t.rs[0], scope);
        return "assert " + repr(l, this) + " " + t.ops[0] + " " + repr(r, this);
      }
      if (t.type === "Not") return "assert not " + repr(this.eval(t.v, scope), this);
      if (t.type === "Call") return "assert " + repr(this.eval(t, scope), this);
      return "assert " + repr(this.eval(t, scope), this);
    } catch (e) { return "assert False"; }
  };

  IP.tryStmt = function (s, scope) {
    var self = this, pending = null;
    try {
      try { this.execBlock(s.body, scope); }
      catch (e) {
        if (!(e instanceof PyErr)) throw e;
        var h = null;
        for (var i = 0; i < s.handlers.length && !h; i++) {
          var hd = s.handlers[i];
          if (!hd.type) { h = hd; break; }
          var t = this.eval(hd.type, scope), list = t instanceof Tuple ? t.items : [t];
          for (var j = 0; j < list.length; j++) {
            if (!(list[j] instanceof Cls)) raise("TypeError", "catching classes that do not inherit from BaseException is not allowed");
            if (isSub(e.inst.cls, list[j])) { h = hd; break; }
          }
        }
        if (!h) throw e;
        if (h.name) scope.set(h.name, e.inst);
        e.inst.err = e;
        this.handling = this.handling || [];
        this.handling.push(e);
        try { this.execBlock(h.body, scope); }
        finally { this.handling.pop(); if (h.name) { try { delete scope.v[h.name]; } catch (x) { void x; } } }
        return;
      }
      this.execBlock(s.orelse, scope);
    } catch (e2) { pending = e2; }
    finally {
      if (s.fin.length) {
        try { this.execBlock(s.fin, scope); } catch (e3) { pending = null; throw e3; }
      }
    }
    if (pending) throw pending;
    void self;
  };

  IP.withStmt = function (s, scope, idx) {
    if (idx >= s.items.length) { this.execBlock(s.body, scope); return; }
    var item = s.items[idx], mgr = this.eval(item.ctx, scope);
    var enter = this.getattr(mgr, "__enter__"), exit = this.getattr(mgr, "__exit__");
    var val = this.call(enter, []);
    if (item.as) this.assign(item.as, val, scope);
    var ok = false;
    try { this.withStmt(s, scope, idx + 1); ok = true; }
    catch (e) {
      if (e instanceof PyErr) {
        var sup = this.call(exit, [e.inst.cls, e.inst, null]);
        if (truthy(sup, this)) return;
      } else if (e !== BREAK && e !== CONTINUE && !(e instanceof Ret)) { throw e; }
      else this.call(exit, [null, null, null]);
      throw e;
    }
    if (ok) this.call(exit, [null, null, null]);
  };

  IP.classDef = function (s, scope) {
    var self = this, bases = s.bases.map(function (b) { return self.eval(b, scope); });
    bases.forEach(function (b) { if (!(b instanceof Cls)) raise("TypeError", "bases must be types"); });
    var cs = new Scope(scope, scope.globals, "class");
    cs.ann = [];
    this.execBlock(s.body, cs);
    var cls = new Cls(s.name, bases, cs.v);
    cls.ann = cs.ann;
    cls.module = scope.globals.v.__name__ === "__main__" ? "__main__" : scope.globals.v.__name__;
    if (bases.some(function (b) { return b.isExc; })) cls.isExc = true;
    Object.keys(cs.v).forEach(function (k) { var f = cs.v[k]; if (f instanceof Func) { f.qual = s.name + "." + f.name; f.ownerCls = cls; } });
    var out = cls;
    for (var d = s.decos.length - 1; d >= 0; d--) out = this.call(this.eval(s.decos[d], scope), [out]);
    scope.set(s.name, out);
  };

  IP.makeFunc = function (s, scope) {
    var self = this;
    var params = s.params.map(function (p) { return { name: p.name, kind: p.kind, kwonly: p.kwonly, bare: p.bare, def: p.def ? self.eval(p.def, scope) : undefined, hasDef: !!p.def }; });
    return new Func({ name: s.name || "<lambda>", params: params, body: s.body, closure: scope, isLambda: s.type === "Lambda", isGen: !!s.gen, file: this.file, line: s.line });
  };

  /* ------------------------------------------------------- assignment */
  IP.assign = function (t, v, scope) {
    switch (t.type) {
      case "Name": scope.set(t.id, v); return;
      case "Attr": this.setattr(this.eval(t.v, scope), t.name, v); return;
      case "Sub": this.setitem(this.eval(t.v, scope), this.evalIndex(t.idx, scope), v); return;
      case "Tuple": case "List": {
        var items = this.iterate(v), elts = t.elts, star = -1;
        for (var i = 0; i < elts.length; i++) if (elts[i].type === "Starred") star = i;
        if (star < 0) {
          if (items.length > elts.length) raise("ValueError", "too many values to unpack (expected " + elts.length + ")");
          if (items.length < elts.length) raise("ValueError", "not enough values to unpack (expected " + elts.length + ", got " + items.length + ")");
          for (var j = 0; j < elts.length; j++) this.assign(elts[j], items[j], scope);
        } else {
          var after = elts.length - star - 1;
          if (items.length < elts.length - 1) raise("ValueError", "not enough values to unpack (expected at least " + (elts.length - 1) + ", got " + items.length + ")");
          for (var a = 0; a < star; a++) this.assign(elts[a], items[a], scope);
          this.assign(elts[star].v, items.slice(star, items.length - after), scope);
          for (var b = 0; b < after; b++) this.assign(elts[star + 1 + b], items[items.length - after + b], scope);
        }
        return;
      }
      case "Starred": raise("SyntaxError", "starred assignment target must be in a list or tuple");
    }
    raise("SyntaxError", "cannot assign to " + t.type);
  };

  /* ------------------------------------------------------- expressions */
  IP.loadName = function (n, scope) {
    var v = scope.lookup(n.id);
    if (v !== undefined) return v;
    v = PY.builtins[n.id];
    if (v !== undefined) return v;
    var all = [];
    var sc = scope; while (sc) { all = all.concat(Object.keys(sc.v)); sc = sc.parent; }
    all = all.concat(Object.keys(PY.builtins));
    var best = closest(n.id, all);
    var e = mkExc(EXC.NameError, ["name '" + n.id + "' is not defined" + (best ? ". Did you mean: '" + best + "'?" : "")]);
    e.d.name = n.id;
    throw new PyErr(e);
  };
  function closest(name, list) {
    var best = null, bd = 99;
    list.forEach(function (c) { if (c === name || c[0] === "_" && name[0] !== "_") return; var d = lev(name.toLowerCase(), c.toLowerCase()); if (d < bd && d <= Math.max(1, Math.floor(name.length / 3))) { bd = d; best = c; } });
    return best;
  }
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 3) return 99;
    var m = [], i, j;
    for (i = 0; i <= a.length; i++) { m[i] = [i]; }
    for (j = 0; j <= b.length; j++) m[0][j] = j;
    for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return m[a.length][b.length];
  }
  PY.closest = closest;

  IP.eval = function (e, scope) {
    var self = this;
    switch (e.type) {
      case "Const": return e.v;
      case "Name": return this.loadName(e, scope);
      case "JoinedStr": return e.vals.map(function (p) {
        if (p.type === "Const") return p.v;
        var v = self.eval(p.v, scope);
        if (p.conv === "r") v = repr(v, self); else if (p.conv === "s") v = str(v, self); else if (p.conv === "a") v = repr(v, self);
        var spec = p.spec ? self.eval(p.spec, scope) : "";
        return self.format(v, spec);
      }).join("");
      case "BinOp": return this.binop(e.op, this.eval(e.l, scope), this.eval(e.r, scope));
      case "Unary": {
        var u = this.eval(e.v, scope);
        if (e.op === "-") { if (isNum(u)) return u instanceof Float ? new Float(-u.f) : -num(u); if (u instanceof Native && u.neg) return u.neg(); }
        if (e.op === "+") { if (isNum(u)) return u instanceof Float ? u : num(u); }
        if (e.op === "~") { if (isInt(u)) return ~num(u); }
        if (u instanceof Inst) { var m = findAttr(u.cls, { "-": "__neg__", "+": "__pos__", "~": "__invert__" }[e.op]); if (m) return this.call(m, [u]); }
        raise("TypeError", "bad operand type for unary " + e.op + ": '" + typeName(u) + "'");
      }
      case "Not": return !truthy(this.eval(e.v, scope), this);
      case "BoolOp": {
        var l = this.eval(e.l, scope);
        if (e.op === "and") return truthy(l, this) ? this.eval(e.r, scope) : l;
        return truthy(l, this) ? l : this.eval(e.r, scope);
      }
      case "Compare": {
        var left = this.eval(e.l, scope);
        for (var i = 0; i < e.ops.length; i++) {
          var right = this.eval(e.rs[i], scope);
          if (!this.compare(e.ops[i], left, right)) return false;
          left = right;
        }
        return true;
      }
      case "IfExp": return truthy(this.eval(e.test, scope), this) ? this.eval(e.body, scope) : this.eval(e.orelse, scope);
      case "NamedExpr": { var nv = this.eval(e.v, scope); var sc = scope; while (sc.kind === "comp" && sc.parent) sc = sc.parent; sc.set(e.name, nv); return nv; }
      case "Call": return this.evalCall(e, scope);
      case "Attr": return this.getattr(this.eval(e.v, scope), e.name);
      case "Sub": return this.getitem(this.eval(e.v, scope), this.evalIndex(e.idx, scope));
      case "Tuple": return new Tuple(this.evalElts(e.elts, scope));
      case "List": return this.evalElts(e.elts, scope);
      case "SetE": return setFrom(this.evalElts(e.elts, scope));
      case "DictE": {
        var d = new Dict();
        for (var k = 0; k < e.keys.length; k++) {
          if (e.keys[k] === null) { var src = this.eval(e.vals[k], scope); if (!(src instanceof Dict)) raise("TypeError", "'" + typeName(src) + "' object is not a mapping"); dictItems(src).forEach(function (kv) { dictSet(d, kv[0], kv[1]); }); }
          else dictSet(d, this.eval(e.keys[k], scope), this.eval(e.vals[k], scope));
        }
        return d;
      }
      case "ListComp": case "SetComp": case "GenExp": case "DictComp": return this.comprehension(e, scope);
      case "Lambda": { var f = this.makeFunc({ type: "Lambda", params: e.params, body: [{ type: "Return", v: e.body, line: e.line }], line: e.line }, scope); f.name = "<lambda>"; return f; }
      case "Slice": return new Native("slice", {}, { lo: e.lo ? this.eval(e.lo, scope) : null, hi: e.hi ? this.eval(e.hi, scope) : null, st: e.st ? this.eval(e.st, scope) : null, isSlice: true });
      case "Starred": raise("SyntaxError", "can't use starred expression here");
      case "Yield": {
        if (!this.genStack || !this.genStack.length) raise("SyntaxError", "'yield' outside function");
        var yv = e.v ? this.eval(e.v, scope) : null;
        var g = this.genStack[this.genStack.length - 1];
        g.push(yv);
        if (g.length > 100000) throw new Halt("Execution stopped: a generator produced too many values (infinite generator?)");
        return null;
      }
      case "YieldFrom": { var src2 = this.iterate(this.eval(e.v, scope)), g2 = this.genStack[this.genStack.length - 1]; src2.forEach(function (x) { g2.push(x); }); return null; }
    }
    throw new Error("unknown expression " + e.type);
  };
  IP.evalElts = function (elts, scope) {
    var out = [];
    for (var i = 0; i < elts.length; i++) {
      if (elts[i].type === "Starred") out = out.concat(this.iterate(this.eval(elts[i].v, scope)));
      else out.push(this.eval(elts[i], scope));
    }
    return out;
  };
  IP.evalIndex = function (idx, scope) {
    if (idx.type === "Tuple") return new Tuple(idx.elts.map(function (x) { return this.eval(x, scope); }, this));
    return this.eval(idx, scope);
  };
  IP.comprehension = function (e, scope) {
    var self = this, cs = new Scope(scope, scope.globals, "comp"), out = [], dict = e.type === "DictComp" ? new Dict() : null;
    (function loop(gi) {
      if (gi >= e.gens.length) {
        if (dict) dictSet(dict, self.eval(e.elt, cs), self.eval(e.value, cs));
        else out.push(self.eval(e.elt, cs));
        return;
      }
      var g = e.gens[gi], items = self.iterate(self.eval(g.iter, gi === 0 ? scope : cs));
      for (var i = 0; i < items.length; i++) {
        self.tickStep();
        self.assign(g.target, items[i], cs);
        if (g.ifs.every(function (c) { return truthy(self.eval(c, cs), self); })) loop(gi + 1);
      }
    })(0);
    if (dict) return dict;
    if (e.type === "SetComp") return setFrom(out);
    if (e.type === "GenExp") return new Iter(out, "generator");
    return out;
  };
  IP.evalCall = function (e, scope) {
    var f = this.eval(e.f, scope), args = [], kw = null;
    for (var i = 0; i < e.args.length; i++) {
      var a = e.args[i];
      if (a.type === "Starred") args = args.concat(this.iterate(this.eval(a.v, scope)));
      else args.push(this.eval(a, scope));
    }
    if (e.kw.length) {
      kw = {};
      for (var j = 0; j < e.kw.length; j++) {
        var k = e.kw[j];
        if (k.k === null) { var d = this.eval(k.v, scope); if (!(d instanceof Dict)) raise("TypeError", "argument after ** must be a mapping, not " + typeName(d)); dictItems(d).forEach(function (kv) { kw[kv[0]] = kv[1]; }); }
        else { if (k.k in kw) raise("SyntaxError", "keyword argument repeated: " + k.k); kw[k.k] = this.eval(k.v, scope); }
      }
    }
    return this.call(f, args, kw, e);
  };

  /* ---------------------------------------------------------- calling */
  IP.call = function (f, args, kw, node) {
    kw = kw || null;
    if (f instanceof Builtin) return f.fn.call(this, args, kw || {}, this, f.self);
    if (f instanceof Bound) {
      if (f.fn instanceof Builtin) return f.fn.fn.call(this, [f.self].concat(args), kw || {}, this);
      return this.call(f.fn, [f.self].concat(args), kw, node);
    }
    if (f instanceof Func) return this.callFunc(f, args, kw);
    if (f instanceof Cls) return this.instantiate(f, args, kw);
    if (f instanceof Inst) { var c = findAttr(f.cls, "__call__"); if (c) return this.call(c, [f].concat(args), kw); }
    if (f instanceof Native && f.call) return f.call(args, kw || {}, this);
    if (f instanceof StaticM) return this.call(f.fn, args, kw);
    raise("TypeError", "'" + typeName(f) + "' object is not callable");
  };
  IP.bindArgs = function (f, args, kw) {
    var sc = new Scope(f.closure, f.closure.globals, "function"), ps = f.params, ai = 0, used = {}, fname = f.name;
    kw = kw || {};
    var missing = [];
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      if (p.kind === "*") {
        if (p.bare) continue;
        sc.v[p.name] = new Tuple(args.slice(ai)); ai = args.length; continue;
      }
      if (p.kind === "**") {
        var d = new Dict();
        Object.keys(kw).forEach(function (k) { if (!used[k]) dictSet(d, k, kw[k]); used[k] = true; });
        sc.v[p.name] = d; continue;
      }
      if (!p.kwonly && ai < args.length) {
        if (p.name in kw) raise("TypeError", fname + "() got multiple values for argument '" + p.name + "'");
        sc.v[p.name] = args[ai++];
      } else if (p.name in kw) { sc.v[p.name] = kw[p.name]; used[p.name] = true; }
      else if (p.hasDef) sc.v[p.name] = p.def;
      else missing.push(p);
    }
    if (missing.length) {
      var kwm = missing.filter(function (p) { return p.kwonly; }), pm = missing.filter(function (p) { return !p.kwonly; });
      var list = pm.length ? pm : kwm, names = list.map(function (p) { return "'" + p.name + "'"; });
      var joined = names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
      raise("TypeError", fname + "() missing " + list.length + " required " + (pm.length ? "positional" : "keyword-only") + " argument" + (list.length > 1 ? "s" : "") + ": " + joined);
    }
    if (ai < args.length) {
      var npos = ps.filter(function (p) { return !p.kind && !p.kwonly; }).length;
      raise("TypeError", fname + "() takes " + npos + " positional argument" + (npos === 1 ? "" : "s") + " but " + args.length + (args.length === 1 ? " was" : " were") + " given");
    }
    Object.keys(kw).forEach(function (k) { if (!used[k] && !ps.some(function (p) { return p.name === k && !p.kind; })) raise("TypeError", fname + "() got an unexpected keyword argument '" + k + "'"); });
    return sc;
  };
  IP.callFunc = function (f, args, kw) {
    if (this.depth > 180) raise("RecursionError", "maximum recursion depth exceeded");
    var sc = this.bindArgs(f, args, kw);
    this.depth++;
    var frame = { file: f.file || this.file, name: f.name, line: f.line, id: ++objId, func: f, scope: sc };
    this.frames.push(frame);
    var gen = null;
    if (f.isGen) { gen = []; this.genStack = this.genStack || []; this.genStack.push(gen); }
    try {
      this.execBlock(f.body, sc);
      return gen ? new Iter(gen, "generator") : null;
    } catch (e) {
      if (e instanceof Ret) return gen ? new Iter(gen, "generator") : e.v;
      if (e === BREAK || e === CONTINUE) raise("SyntaxError", "'break' outside loop");
      throw e;
    } finally { this.depth--; this.frames.pop(); if (gen) this.genStack.pop(); }
  };
  IP.instantiate = function (cls, args, kw) {
    if (cls.native) return cls.native.call(this, args, kw || {}, this);
    var newf = findAttr(cls, "__new__");
    var inst = new Inst(cls);
    if (cls.isExc) inst.d.args = new Tuple(args);
    var init = findAttr(cls, "__init__");
    if (init instanceof Func || init instanceof Builtin) {
      var r = this.call(init, [inst].concat(args), kw);
      if (r !== null && r !== undefined) raise("TypeError", "__init__() should return None, not '" + typeName(r) + "'");
    } else if (!cls.isExc && (args.length || (kw && Object.keys(kw).length))) raise("TypeError", cls.name + "() takes no arguments");
    void newf;
    return inst;
  };

  /* ------------------------------------------------------- iteration */
  IP.iterate = function (v) {
    if (Array.isArray(v)) return v.slice();
    if (typeof v === "string") return Array.from(v);
    if (v instanceof Tuple) return v.items.slice();
    if (v instanceof Dict) return dictItems(v).map(function (kv) { return kv[0]; });
    if (v instanceof PySet) return setItems(v);
    if (v instanceof Range) { var out = [], n = rangeLen(v); if (n > 5000000) throw new Halt("Execution stopped: range too large for the simulator"); for (var i = 0; i < n; i++) out.push(v.start + i * v.step); return out; }
    if (v instanceof Iter) { var rest = v.items.slice(v.i); v.i = v.items.length; return rest; }
    if (v instanceof Bytes) return Array.from(v.s).map(function (c) { return c.charCodeAt(0); });
    if (v instanceof Native && v.iter) return v.iter(this);
    if (v instanceof Inst) {
      var it = findAttr(v.cls, "__iter__");
      if (it) { var r = this.call(it, [v]); if (r === v) { var nx = findAttr(v.cls, "__next__"), res = []; for (;;) { try { res.push(this.call(nx, [v])); } catch (e) { if (e instanceof PyErr && isSub(e.inst.cls, EXC.StopIteration)) break; throw e; } if (res.length > 1000000) throw new Halt("Execution stopped: iterator never ended"); } return res; } return this.iterate(r); }
      var gi = findAttr(v.cls, "__getitem__");
      if (gi) { var o2 = []; for (var k = 0; ; k++) { try { o2.push(this.call(gi, [v, k])); } catch (e2) { if (e2 instanceof PyErr && isSub(e2.inst.cls, EXC.IndexError)) break; throw e2; } } return o2; }
    }
    raise("TypeError", "'" + typeName(v) + "' object is not iterable");
  };
  PY.iterate = function (interp, v) { return interp.iterate(v); };

  /* ------------------------------------------------------- operators */
  IP.binop = function (op, a, b) {
    if (isNum(a) && isNum(b)) return arith(op, a, b);
    var self = this;
    switch (op) {
      case "+":
        if (typeof a === "string" && typeof b === "string") return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
        if (a instanceof Tuple && b instanceof Tuple) return new Tuple(a.items.concat(b.items));
        if (a instanceof Bytes && b instanceof Bytes) return new Bytes(a.s + b.s);
        if (typeof a === "string") raise("TypeError", "can only concatenate str (not \"" + typeName(b) + "\") to str");
        if (Array.isArray(a)) raise("TypeError", "can only concatenate list (not \"" + typeName(b) + "\") to list");
        if (a instanceof Tuple) raise("TypeError", "can only concatenate tuple (not \"" + typeName(b) + "\") to tuple");
        break;
      case "*":
        if ((typeof a === "string" || Array.isArray(a) || a instanceof Tuple) && isInt(b)) return repeat(a, num(b));
        if ((typeof b === "string" || Array.isArray(b) || b instanceof Tuple) && isInt(a)) return repeat(b, num(a));
        if (typeof a === "string" && b instanceof Float) raise("TypeError", "can't multiply sequence by non-int of type 'float'");
        break;
      case "%":
        if (typeof a === "string") return percentFormat(a, b, this);
        break;
      case "|":
        if (a instanceof PySet && b instanceof PySet) return setFrom(setItems(a).concat(setItems(b)), a.frozen);
        if (a instanceof Dict && b instanceof Dict) { var d = new Dict(); dictItems(a).concat(dictItems(b)).forEach(function (kv) { dictSet(d, kv[0], kv[1]); }); return d; }
        break;
      case "&": if (a instanceof PySet && b instanceof PySet) return setFrom(setItems(a).filter(function (x) { return b.m.has(hkey(x)); }), a.frozen); break;
      case "-": if (a instanceof PySet && b instanceof PySet) return setFrom(setItems(a).filter(function (x) { return !b.m.has(hkey(x)); }), a.frozen); if (a instanceof Native && a.sub) { var r0 = a.sub(b); if (r0 !== undefined) return r0; } break;
      case "^": if (a instanceof PySet && b instanceof PySet) return setFrom(setItems(a).filter(function (x) { return !b.m.has(hkey(x)); }).concat(setItems(b).filter(function (x) { return !a.m.has(hkey(x)); })), a.frozen); break;
      case "/": if (a instanceof Native && a.truediv) return a.truediv(b, this); break;
    }
    if (a instanceof Native && a.op) { var r1 = a.op(op, b, false, this); if (r1 !== undefined) return r1; }
    if (b instanceof Native && b.op) { var r2 = b.op(op, a, true, this); if (r2 !== undefined) return r2; }
    var names = { "+": ["__add__", "__radd__"], "-": ["__sub__", "__rsub__"], "*": ["__mul__", "__rmul__"], "/": ["__truediv__", "__rtruediv__"], "//": ["__floordiv__", "__rfloordiv__"], "%": ["__mod__", "__rmod__"], "**": ["__pow__", "__rpow__"], "@": ["__matmul__", "__rmatmul__"], "&": ["__and__", "__rand__"], "|": ["__or__", "__ror__"], "^": ["__xor__", "__rxor__"], "<<": ["__lshift__", "__rlshift__"], ">>": ["__rshift__", "__rrshift__"] }[op];
    if (names) {
      if (a instanceof Inst) { var m = findAttr(a.cls, names[0]); if (m) { var r = this.call(m, [a, b]); if (r !== PY.NotImplemented) return r; } }
      if (b instanceof Inst) { var m2 = findAttr(b.cls, names[1]); if (m2) { var r3 = this.call(m2, [b, a]); if (r3 !== PY.NotImplemented) return r3; } }
    }
    void self;
    raise("TypeError", "unsupported operand type(s) for " + op + ": '" + typeName(a) + "' and '" + typeName(b) + "'");
  };
  function repeat(s, n) {
    if (n <= 0) return typeof s === "string" ? "" : Array.isArray(s) ? [] : new Tuple([]);
    if (n > 1e6) throw new Halt("Execution stopped: result too large");
    if (typeof s === "string") return s.repeat(n);
    var items = Array.isArray(s) ? s : s.items, out = [];
    for (var i = 0; i < n; i++) out = out.concat(items);
    return Array.isArray(s) ? out : new Tuple(out);
  }
  function arith(op, a, b) {
    var fl = a instanceof Float || b instanceof Float, x = num(a), y = num(b);
    switch (op) {
      case "+": return mkNum(x + y, fl);
      case "-": return mkNum(x - y, fl);
      case "*": return mkNum(x * y, fl);
      case "/": if (y === 0) raise("ZeroDivisionError", fl ? "float division by zero" : "division by zero"); return new Float(x / y);
      case "//": if (y === 0) raise("ZeroDivisionError", fl ? "float floor division by zero" : "integer division or modulo by zero"); return mkNum(Math.floor(x / y), fl);
      case "%": if (y === 0) raise("ZeroDivisionError", fl ? "float modulo" : "integer modulo by zero"); var r = x % y; if (r !== 0 && (r < 0) !== (y < 0)) r += y; return mkNum(r, fl);
      case "**": if (!fl && y < 0) return new Float(Math.pow(x, y)); if (x === 0 && y < 0) raise("ZeroDivisionError", "0.0 cannot be raised to a negative power"); return mkNum(Math.pow(x, y), fl);
      case "&": if (fl) break; return x & y;
      case "|": if (fl) break; return x | y;
      case "^": if (fl) break; return x ^ y;
      case "<<": if (fl) break; return x * Math.pow(2, y);
      case ">>": if (fl) break; return Math.floor(x / Math.pow(2, y));
      case "@": break;
    }
    raise("TypeError", "unsupported operand type(s) for " + op + ": '" + typeName(a) + "' and '" + typeName(b) + "'");
  }
  IP.inplace = function (op, a, b) {
    if (Array.isArray(a) && op === "+") { var items = this.iterate(b); for (var i = 0; i < items.length; i++) a.push(items[i]); return a; }
    if (a instanceof PySet && op === "|") { setItems(b).forEach(function (x) { setAdd(a, x); }); return a; }
    if (a instanceof Dict && op === "|") { dictItems(b).forEach(function (kv) { dictSet(a, kv[0], kv[1]); }); return a; }
    if (a instanceof Inst) { var m = findAttr(a.cls, "__i" + ({ "+": "add", "-": "sub", "*": "mul", "/": "truediv" }[op] || "x") + "__"); if (m) return this.call(m, [a, b]); }
    return this.binop(op, a, b);
  };
  IP.compare = function (op, a, b) {
    switch (op) {
      case "==": return eq(a, b, this);
      case "!=": if (a instanceof Inst) { var ne = findAttr(a.cls, "__ne__"); if (ne) return truthy(this.call(ne, [a, b])); } return !eq(a, b, this);
      case "is": return a === b || (a == null && b == null) || (typeof a !== "object" && a === b);
      case "is not": return !(a === b || (a == null && b == null));
      case "in": return this.contains(b, a);
      case "not in": return !this.contains(b, a);
      case "<": return cmp(a, b, op, this) < 0;
      case ">": return cmp(a, b, op, this) > 0;
      case "<=": return cmp(a, b, op, this) <= 0;
      case ">=": return cmp(a, b, op, this) >= 0;
    }
  };
  IP.contains = function (c, x) {
    var self = this;
    if (typeof c === "string") { if (typeof x !== "string") raise("TypeError", "'in <string>' requires string as left operand, not " + typeName(x)); return c.indexOf(x) >= 0; }
    if (Array.isArray(c)) return c.some(function (y) { return eq(x, y, self); });
    if (c instanceof Tuple) return c.items.some(function (y) { return eq(x, y, self); });
    if (c instanceof Dict) return c.m.has(hkey(x));
    if (c instanceof PySet) return c.m.has(hkey(x));
    if (c instanceof Range) { if (!isInt(x)) return false; var n = num(x); return c.step > 0 ? n >= c.start && n < c.stop && (n - c.start) % c.step === 0 : n <= c.start && n > c.stop && (c.start - n) % -c.step === 0; }
    if (c instanceof Bytes) return typeof x === "number" ? c.s.indexOf(String.fromCharCode(x)) >= 0 : c.s.indexOf(x.s) >= 0;
    if (c instanceof Native && c.contains) return c.contains(x, this);
    if (c instanceof Inst) { var m = findAttr(c.cls, "__contains__"); if (m) return truthy(this.call(m, [c, x])); }
    return this.iterate(c).some(function (y) { return eq(x, y, self); });
  };

  /* ---------------------------------------------------- items & attrs */
  function normIndex(i, len, what) {
    if (!isInt(i)) raise("TypeError", what + " indices must be integers or slices, not " + typeName(i));
    var n = num(i);
    if (n < 0) n += len;
    if (n < 0 || n >= len) raise("IndexError", what + " index out of range");
    return n;
  }
  function sliceIdx(sl, len) {
    var st = sl.st == null ? 1 : num(sl.st);
    if (st === 0) raise("ValueError", "slice step cannot be zero");
    var lo, hi;
    if (st > 0) {
      lo = sl.lo == null ? 0 : num(sl.lo); hi = sl.hi == null ? len : num(sl.hi);
      if (lo < 0) lo = Math.max(0, lo + len); if (hi < 0) hi = Math.max(0, hi + len);
      lo = Math.min(lo, len); hi = Math.min(hi, len);
    } else {
      lo = sl.lo == null ? len - 1 : num(sl.lo); hi = sl.hi == null ? -1 : num(sl.hi);
      if (lo < 0) lo += len; if (sl.hi != null && hi < 0) hi = Math.max(-1, hi + len);
      lo = Math.min(lo, len - 1);
    }
    var out = [];
    if (st > 0) for (var i = lo; i < hi; i += st) out.push(i); else for (var j = lo; j > hi; j += st) out.push(j);
    return out;
  }
  PY.sliceIdx = sliceIdx;
  IP.getitem = function (o, k) {
    var isSl = k instanceof Native && k.isSlice;
    if (Array.isArray(o)) { if (isSl) return sliceIdx(k, o.length).map(function (i) { return o[i]; }); return o[normIndex(k, o.length, "list")]; }
    if (typeof o === "string") { if (isSl) return sliceIdx(k, o.length).map(function (i) { return o[i]; }).join(""); return o[normIndex(k, o.length, "string")]; }
    if (o instanceof Tuple) { if (isSl) return new Tuple(sliceIdx(k, o.items.length).map(function (i) { return o.items[i]; })); return o.items[normIndex(k, o.items.length, "tuple")]; }
    if (o instanceof Dict) {
      var v = dictGet(o, k);
      if (v !== undefined) return v;
      if (o.counter) return 0;
      if (o.factory !== undefined && o.factory !== null) { var nv = this.call(o.factory, []); dictSet(o, k, nv); return nv; }
      if (o.missing) return o.missing(k);
      var e = mkExc(EXC.KeyError, [k]); throw new PyErr(e);
    }
    if (o instanceof Range) { if (isSl) { var ids = sliceIdx(k, rangeLen(o)); return ids.map(function (i) { return o.start + i * o.step; }); } return o.start + normIndex(k, rangeLen(o), "range object") * o.step; }
    if (o instanceof Bytes) { if (isSl) return new Bytes(sliceIdx(k, o.s.length).map(function (i) { return o.s[i]; }).join("")); return o.s.charCodeAt(normIndex(k, o.s.length, "index")); }
    if (o instanceof Native && o.getitem) return o.getitem(k, this);
    if (o instanceof Inst) { var m = findAttr(o.cls, "__getitem__"); if (m) return this.call(m, [o, k]); }
    if (o instanceof Cls || (o instanceof Builtin)) return o; // list[str], Optional[int] annotations
    raise("TypeError", "'" + typeName(o) + "' object is not subscriptable");
  };
  IP.setitem = function (o, k, v) {
    if (Array.isArray(o)) {
      if (k instanceof Native && k.isSlice) { var items = this.iterate(v), ids = sliceIdx(k, o.length); if ((k.st == null || num(k.st) === 1)) { var lo = ids.length ? ids[0] : Math.min(o.length, k.lo == null ? 0 : (num(k.lo) < 0 ? Math.max(0, num(k.lo) + o.length) : num(k.lo))); Array.prototype.splice.apply(o, [lo, ids.length].concat(items)); } else ids.forEach(function (ix, j) { o[ix] = items[j]; }); return; }
      o[normIndex(k, o.length, "list assignment")] = v; return;
    }
    if (o instanceof Dict) { dictSet(o, k, v); return; }
    if (o instanceof Native && o.setitem) { o.setitem(k, v, this); return; }
    if (o instanceof Inst) { var m = findAttr(o.cls, "__setitem__"); if (m) { this.call(m, [o, k, v]); return; } }
    raise("TypeError", "'" + typeName(o) + "' object does not support item assignment");
  };
  IP.delitem = function (o, k) {
    if (Array.isArray(o)) { if (k instanceof Native && k.isSlice) { var ids = sliceIdx(k, o.length).sort(function (a, b) { return b - a; }); ids.forEach(function (i) { o.splice(i, 1); }); return; } o.splice(normIndex(k, o.length, "list assignment"), 1); return; }
    if (o instanceof Dict) { var h = hkey(k); if (!o.m.has(h)) throw new PyErr(mkExc(EXC.KeyError, [k])); o.m.delete(h); return; }
    if (o instanceof Native && o.delitem) { o.delitem(k, this); return; }
    raise("TypeError", "'" + typeName(o) + "' object doesn't support item deletion");
  };

  IP.getattr = function (o, name, dflt) {
    var r = this.getattrOrUndef(o, name);
    if (r !== undefined) return r;
    if (arguments.length > 2) return dflt;
    var msg;
    if (o instanceof Module) msg = "module '" + o.name + "' has no attribute '" + name + "'";
    else if (o instanceof Cls) msg = "type object '" + o.name + "' has no attribute '" + name + "'";
    else msg = "'" + typeName(o) + "' object has no attribute '" + name + "'";
    var cands = this.attrNames(o), best = closest(name, cands);
    if (best) msg += ". Did you mean: '" + best + "'?";
    var e = mkExc(EXC.AttributeError, [msg]); e.d.name = name; throw new PyErr(e);
  };
  IP.attrNames = function (o) {
    if (o instanceof Module) return Object.keys(o.d);
    if (o instanceof Inst) { var out = Object.keys(o.d); mro(o.cls).forEach(function (c) { out = out.concat(Object.keys(c.d)); }); return out; }
    if (o instanceof Native) return Object.keys(o.a);
    var t = PY.typeMethods(o);
    return t ? Object.keys(t) : [];
  };
  IP.getattrOrUndef = function (o, name) {
    if (o instanceof Inst) {
      if (Object.prototype.hasOwnProperty.call(o.d, name)) return o.d[name];
      var ca = findAttr(o.cls, name);
      if (ca !== undefined) return this.bindAttr(ca, o);
      if (name === "__class__") return o.cls;
      if (name === "__dict__") { var dd = new Dict(); Object.keys(o.d).forEach(function (k) { dictSet(dd, k, o.d[k]); }); return dd; }
      if (o.cls.isExc) { if (name === "args") return o.d.args || new Tuple([]); if (name === "with_traceback") return new Builtin("with_traceback", function () { return o; }); if (name === "add_note") return new Builtin("add_note", function () { return null; }); }
      var ga = findAttr(o.cls, "__getattr__");
      if (ga) return this.call(ga, [o, name]);
      return undefined;
    }
    if (o instanceof Cls) {
      var v = findAttr(o, name);
      if (v instanceof ClassM) return new Bound(o, v.fn);
      if (v instanceof StaticM) return v.fn;
      if (v !== undefined) return v;
      if (name === "__name__") return o.name;
      if (name === "__qualname__") return o.name;
      if (name === "__bases__") return new Tuple(o.bases);
      if (name === "__mro__") return new Tuple(mro(o));
      if (name === "__doc__") return null;
      var tbl = PY.typeTables && PY.TYPES[o.name] === o && PY.typeTables[o.name];
      if (tbl && tbl[name] && !(o.name === "dict" && PY.COUNTER_ONLY[name])) return new Builtin(o.name + "." + name, function (a, k, ip) {
        if (!a.length) raise("TypeError", "unbound method " + o.name + "." + name + "() needs an argument");
        if (!PY.isinstance(a[0], o)) raise("TypeError", "descriptor '" + name + "' for '" + o.name + "' objects doesn't apply to a '" + PY.typeOf(a[0]).name + "' object");
        return tbl[name].call(ip, a.slice(1), k, ip, a[0]);
      });
      return undefined;
    }
    if (o instanceof Module) { if (name === "__name__") return o.name; return o.d[name]; }
    if (o instanceof Native) { if (o.getattr) { var gv = o.getattr(name, this); if (gv !== undefined) return gv; } return o.a[name]; }
    if (o instanceof Func) { if (name === "__name__") return o.name; if (name === "__qualname__") return o.qual || o.name; if (name === "__doc__") return docOf(o); if (name === "__module__") return "__main__"; if (o.attrs && name in o.attrs) return o.attrs[name]; return undefined; }
    if (o instanceof Builtin) { if (name === "__name__") return o.name; return undefined; }
    if (o instanceof Bound) { if (name === "__self__") return o.self; if (name === "__name__") return o.fn.name; return undefined; }
    if (o instanceof Float || typeof o === "number" || o === true || o === false) {
      if (name === "real") return o; if (name === "imag") return 0;
      if (name === "is_integer" && o instanceof Float) return new Builtin("is_integer", function () { return Number.isInteger(o.f); });
      if (name === "bit_length" && isInt(o)) return new Builtin("bit_length", function () { return num(o) === 0 ? 0 : Math.floor(Math.log2(Math.abs(num(o)))) + 1; });
      if (name === "to_bytes") return undefined;
      return undefined;
    }
    if (o instanceof Tuple && o.fields) { var fi = o.fields.indexOf(name); if (fi >= 0) return o.items[fi]; if (name === "_asdict") return new Builtin("_asdict", function () { return dictFrom(o.fields.map(function (f, i) { return [f, o.items[i]]; })); }); if (name === "_fields") return new Tuple(o.fields.slice()); }
    var tm = PY.typeMethods(o);
    if (tm && tm[name] && !(o instanceof Dict && !o.counter && PY.COUNTER_ONLY[name])) return new Builtin(name, tm[name], o);
    if (o instanceof Prop) return undefined;
    return undefined;
  };
  function docOf(f) { var b = f.body && f.body[0]; return b && b.type === "Expr" && b.v.type === "Const" && typeof b.v.v === "string" ? b.v.v : null; }
  IP.bindAttr = function (a, o) {
    if (a instanceof Func) return new Bound(o, a);
    if (a instanceof Builtin && a.method) return new Bound(o, a);
    if (a instanceof Prop) return this.call(a.fget, [o]);
    if (a instanceof StaticM) return a.fn;
    if (a instanceof ClassM) return new Bound(o.cls, a.fn);
    return a;
  };
  IP.setattr = function (o, name, v) {
    if (o instanceof Inst) {
      var ca = findAttr(o.cls, name);
      if (ca instanceof Prop) { if (ca.fset) { this.call(ca.fset, [o, v]); return; } raise("AttributeError", "property '" + name + "' of '" + o.cls.name + "' object has no setter"); }
      if (o.frozen) raise("AttributeError", "cannot assign to field '" + name + "'");
      o.d[name] = v; return;
    }
    if (o instanceof Cls) { o.d[name] = v; return; }
    if (o instanceof Module) { o.d[name] = v; return; }
    if (o instanceof Func) { o.attrs = o.attrs || {}; o.attrs[name] = v; return; }
    if (o instanceof Native) { if (o.setattr) { o.setattr(name, v, this); return; } o.a[name] = v; return; }
    raise("AttributeError", "'" + typeName(o) + "' object has no attribute '" + name + "' and no __dict__ for setting new attributes");
  };

  /* ----------------------------------------------------- formatting */
  IP.format = function (v, spec) {
    if (v instanceof Inst) { var f = findAttr(v.cls, "__format__"); if (f) return this.call(f, [v, spec]); }
    if (v instanceof Native && v.format) return v.format(spec, this);
    return formatSpec(v, spec || "", this);
  };
  function groupDigits(s, sep) { var parts = s.split("."); parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, sep); return parts.join("."); }
  function formatSpec(v, spec, interp) {
    if (!spec) return str(v, interp);
    var m = /^(?:(.)?([<>=^]))?([+\- ])?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/.exec(spec);
    if (!m) raise("ValueError", "Invalid format specifier '" + spec + "' for object of type '" + typeName(v) + "'");
    var fill = m[1] || (m[5] && !m[2] ? "0" : " "), align = m[2] || (m[5] ? "=" : null), sign = m[3] || "-", alt = !!m[4], width = m[6] ? +m[6] : 0, group = m[7], prec = m[8] != null ? +m[8] : null, type = m[9] || "";
    var s;
    if (isNum(v)) {
      var x = num(v), isF = v instanceof Float;
      if (type === "s") raise("ValueError", "Unknown format code 's' for object of type '" + typeName(v) + "'");
      if (!type) type = isF ? (prec != null ? "g" : "") : "d";
      if ((type === "d" || type === "x" || type === "X" || type === "b" || type === "o" || type === "c") && isF) raise("ValueError", "Unknown format code '" + type + "' for object of type 'float'");
      var neg = x < 0 || (x === 0 && 1 / x < 0 && isF); x = Math.abs(x);
      switch (type) {
        case "d": case "n": s = String(Math.trunc(x)); break;
        case "f": case "F": s = x.toFixed(prec == null ? 6 : prec); break;
        case "e": case "E": s = x.toExponential(prec == null ? 6 : prec).replace(/e([+-])(\d)$/, "e$10$2"); if (type === "E") s = s.toUpperCase(); break;
        case "g": case "G": { var p = prec == null ? 6 : prec || 1; if (x !== 0 && (x < 1e-4 || x >= Math.pow(10, p))) s = x.toExponential(p - 1).replace(/\.?0+e/, "e").replace(/e([+-])(\d)$/, "e$10$2"); else s = String(parseFloat(x.toPrecision(p))); if (type === "G") s = s.toUpperCase(); break; }
        case "%": s = (x * 100).toFixed(prec == null ? 6 : prec) + "%"; break;
        case "x": s = Math.trunc(x).toString(16); if (alt) s = "0x" + s; break;
        case "X": s = Math.trunc(x).toString(16).toUpperCase(); if (alt) s = "0X" + s; break;
        case "b": s = Math.trunc(x).toString(2); if (alt) s = "0b" + s; break;
        case "o": s = Math.trunc(x).toString(8); if (alt) s = "0o" + s; break;
        case "c": s = String.fromCharCode(x); break;
        default: s = isF ? fmtFloat(x) : String(x);
      }
      if (group) s = groupDigits(s, group);
      var sg = neg ? "-" : sign === "+" ? "+" : sign === " " ? " " : "";
      if (align === "=" ) { var padn = Math.max(0, width - s.length - sg.length); return sg + new Array(padn + 1).join(fill) + s; }
      s = sg + s;
      align = align || ">";
    } else {
      if (type && type !== "s") raise("ValueError", "Unknown format code '" + type + "' for object of type '" + typeName(v) + "'");
      s = str(v, interp);
      if (prec != null) s = s.slice(0, prec);
      align = align || "<";
    }
    if (s.length >= width) return s;
    var padTotal = width - s.length;
    if (align === "<") return s + new Array(padTotal + 1).join(fill);
    if (align === ">") return new Array(padTotal + 1).join(fill) + s;
    if (align === "^") { var l = Math.floor(padTotal / 2); return new Array(l + 1).join(fill) + s + new Array(padTotal - l + 1).join(fill); }
    return s;
  }
  PY.formatSpec = formatSpec;
  function percentFormat(fmt, args, interp) {
    var list = args instanceof Tuple ? args.items.slice() : [args], i = 0, isMap = args instanceof Dict;
    var out = fmt.replace(/%(\(([^)]+)\))?([-+ 0#]*)(\d+|\*)?(?:\.(\d+))?([sdifrexXgGc%])/g, function (m, _, key, flags, width, prec, conv) {
      if (conv === "%") return "%";
      var v;
      if (key) { v = dictGet(args, key); if (v === undefined) throw new PyErr(mkExc(EXC.KeyError, [key])); }
      else { if (i >= list.length) raise("TypeError", "not enough arguments for format string"); v = list[i++]; }
      var spec = "";
      if (flags.indexOf("-") >= 0) spec += "<"; else if (width && conv === "s") spec += ">";
      if (flags.indexOf("+") >= 0) spec += "+";
      if (flags.indexOf("0") >= 0 && flags.indexOf("-") < 0) spec += "0";
      if (width) spec += width;
      if (prec != null) spec += "." + prec;
      if (conv === "s") return formatSpec(str(v, interp), spec.replace(/^0/, ""), interp);
      if (conv === "r") return formatSpec(repr(v, interp), spec, interp);
      if (conv === "d" || conv === "i") { if (!isNum(v)) raise("TypeError", "%d format: a real number is required, not " + typeName(v)); return formatSpec(Math.trunc(num(v)), spec + "d", interp); }
      if (!isNum(v) && conv !== "c") raise("TypeError", "must be real number, not " + typeName(v));
      return formatSpec(conv === "f" || conv === "e" || conv === "g" ? new Float(num(v)) : v, spec + conv, interp);
    });
    if (!isMap && i < list.length && !(args instanceof Dict)) raise("TypeError", "not all arguments converted during string formatting");
    return out;
  }
  PY.percentFormat = percentFormat;

  /* ------------------------------------------------- tracebacks */
  IP.formatError = function (e) {
    var lines = [], self = this;
    function one(err) {
      if (err.context && !err.cause) { one(err.context); lines.push("", "During handling of the above exception, another exception occurred:", ""); }
      if (err.cause && err.cause.err) { one(err.cause.err); lines.push("", "The above exception was the direct cause of the following exception:", ""); }
      if (err.tb.length) {
        lines.push("Traceback (most recent call last):");
        err.tb.forEach(function (t) {
          lines.push('  File "' + t.file + '", line ' + t.line + ", in " + t.name);
          var src = self.sources[t.file];
          if (src) { var l = src.split("\n")[t.line - 1]; if (l && l.trim()) lines.push("    " + l.trim()); }
        });
      }
      var inst = err.inst, nm = inst.cls.module && inst.cls.module !== "__main__" && inst.cls.module !== "builtins" ? inst.cls.module + "." + inst.cls.name : inst.cls.name;
      if (inst.cls.module === "__main__" && !inst.cls.builtin) nm = "__main__." + inst.cls.name;
      if (inst.cls.builtin) nm = inst.cls.qualname || inst.cls.name;
      var msg = str(inst, self);
      lines.push(msg === "" ? nm : nm + ": " + msg);
    }
    one(e);
    return lines.join("\n");
  };
  IP.formatSyntax = function (e, file) {
    var src = this.sources[file] || "", l = src.split("\n")[e.line - 1] || "", trimmed = l.replace(/^\s+/, ""), lead = l.length - trimmed.length;
    var lines = ['  File "' + file + '", line ' + e.line];
    if (trimmed) { lines.push("    " + trimmed.replace(/\s+$/, "")); lines.push("    " + new Array(Math.max(0, (e.col || 0) - lead) + 1).join(" ") + "^"); }
    lines.push(e.kind + ": " + e.msg);
    return lines.join("\n");
  };

  /* Run a whole program the way `python3 file.py` does. Returns exit code. */
  IP.runMain = function (src) {
    this.sources[this.file] = src;
    try {
      this.run(src);
      return 0;
    } catch (e) { return this.handleTop(e); }
  };
  IP.handleTop = function (e) {
    if (e instanceof SyntaxErr) { this.errOut(this.formatSyntax(e, this.file) + "\n"); return 1; }
    if (e instanceof PyErr) {
      if (isSub(e.inst.cls, EXC.SystemExit)) {
        var a = e.inst.d.args ? e.inst.d.args.items : [], c = a.length ? a[0] : null;
        if (c === null || c === undefined) return 0;
        if (isInt(c)) return num(c);
        this.errOut(str(c, this) + "\n"); return 1;
      }
      if (e.inst.syntax) { this.errOut(e.inst.syntax + "\n"); return 1; }
      this.errOut(this.formatError(e) + "\n");
      return 1;
    }
    if (e instanceof Halt) { this.errOut(e.msg + "\n"); return 137; }
    if (e === BREAK || e === CONTINUE) { this.errOut("SyntaxError: 'break' outside loop\n"); return 1; }
    if (e instanceof Ret) { this.errOut("SyntaxError: 'return' outside function\n"); return 1; }
    if (e instanceof RangeError) { this.errOut("RecursionError: maximum recursion depth exceeded\n"); return 1; }
    throw e;
  };

  PY.StaticM = StaticM; PY.ClassM = ClassM; PY.Prop = Prop;
  PY.fmtFloat = fmtFloat; PY.strRepr = strRepr; PY.rangeLen = rangeLen; PY.BREAK = BREAK; PY.Ret = Ret;
})();
