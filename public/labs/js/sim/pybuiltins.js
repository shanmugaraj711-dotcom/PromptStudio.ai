/* Python built-in functions, built-in types and their methods. */
(function () {
  "use strict";
  var DA = window.DA, PY = DA.py;
  var Float = PY.Float, Tuple = PY.Tuple, Bytes = PY.Bytes, Dict = PY.Dict, PySet = PY.Set, Range = PY.Range, Builtin = PY.Builtin, Cls = PY.Cls, Inst = PY.Inst, Native = PY.Native, Iter = PY.Iter, Func = PY.Func, Bound = PY.Bound, Module = PY.Module;
  var raise = PY.raise, repr = PY.repr, str = PY.str, num = PY.num, isNum = PY.isNum, truthy = PY.truthy, eq = PY.eq, cmp = PY.cmp, hkey = PY.hkey, typeName = PY.typeName;
  var dictItems = PY.dictItems, dictGet = PY.dictGet, dictSet = PY.dictSet, dictFrom = PY.dictFrom, setItems = PY.setItems, setFrom = PY.setFrom, EXC = PY.EXC;
  function isInt(v) { return typeof v === "number" || v === true || v === false; }
  function B(name, fn) { return new Builtin(name, fn); }
  function argN(args, n, name, min) {
    if (args.length > n) raise("TypeError", name + "() takes " + (min === n || min == null ? "exactly " : "at most ") + n + " argument" + (n === 1 ? "" : "s") + " (" + args.length + " given)");
    if (min != null && args.length < min) raise("TypeError", name + "() takes " + (min === n ? "exactly " : "at least ") + min + " argument" + (min === 1 ? "" : "s") + " (" + args.length + " given)");
  }
  function needStr(v, what) { if (typeof v !== "string") raise("TypeError", what + " must be str, not " + typeName(v)); return v; }
  function kwv(kw, k, d) { return kw && k in kw ? kw[k] : d; }
  PY.kwv = kwv;

  /* ------------------------------------------------------- the types */
  function T(name, ctor, check) { var c = new Cls(name, [], {}); c.builtin = true; c.native = ctor; c.check = check; return c; }
  var TYPES = PY.TYPES = {};
  TYPES.object = T("object", function () { return new Inst(TYPES.object); }, function () { return true; });
  TYPES.int = T("int", function (args, kw) {
    var v = args.length ? args[0] : 0, base = args.length > 1 ? num(args[1]) : kwv(kw, "base", null);
    if (typeof v === "string") {
      var s = v.trim().replace(/_/g, ""), b = base == null ? 10 : num(base);
      if (b === 0) { b = /^[-+]?0x/i.test(s) ? 16 : /^[-+]?0o/i.test(s) ? 8 : /^[-+]?0b/i.test(s) ? 2 : 10; }
      var body = s.replace(/^[-+]/, "");
      if (b === 16) body = body.replace(/^0x/i, ""); if (b === 8) body = body.replace(/^0o/i, ""); if (b === 2) body = body.replace(/^0b/i, "");
      var digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, b);
      if (!body.length || !body.toLowerCase().split("").every(function (c) { return digits.indexOf(c) >= 0; })) raise("ValueError", "invalid literal for int() with base " + b + ": " + repr(v));
      var r = parseInt(body, b); return s[0] === "-" ? -r : r;
    }
    if (v instanceof Bytes) return TYPES.int.native([v.s], kw);
    if (v instanceof Float) { if (!isFinite(v.f)) raise(v.f !== v.f ? "ValueError" : "OverflowError", v.f !== v.f ? "cannot convert float NaN to integer" : "cannot convert float infinity to integer"); return Math.trunc(v.f); }
    if (isInt(v)) return num(v);
    if (v instanceof Inst) { var f = PY.findAttr(v.cls, "__int__"); if (f) return this.call(f, [v]); }
    raise("TypeError", "int() argument must be a string, a bytes-like object or a real number, not '" + typeName(v) + "'");
  }, function (v) { return typeof v === "number" || v === true || v === false; });
  TYPES.float = T("float", function (args) {
    var v = args.length ? args[0] : 0;
    if (typeof v === "string") {
      var s = v.trim().replace(/_/g, "").toLowerCase();
      if (/^[-+]?(inf|infinity)$/.test(s)) return new Float(s[0] === "-" ? -Infinity : Infinity);
      if (/^[-+]?nan$/.test(s)) return new Float(NaN);
      if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/.test(s)) raise("ValueError", "could not convert string to float: " + repr(v));
      return new Float(parseFloat(s));
    }
    if (isNum(v)) return new Float(num(v));
    if (v instanceof Inst) { var f = PY.findAttr(v.cls, "__float__"); if (f) return this.call(f, [v]); }
    raise("TypeError", "float() argument must be a string or a real number, not '" + typeName(v) + "'");
  }, function (v) { return v instanceof Float; });
  TYPES.bool = T("bool", function (args) { return args.length ? truthy(args[0], this) : false; }, function (v) { return v === true || v === false; });
  TYPES.str = T("str", function (args, kw) {
    if (!args.length) return "";
    if (args[0] instanceof Bytes && (args.length > 1 || kw.encoding)) return utf8Decode(args[0].s);
    return str(args[0], this);
  }, function (v) { return typeof v === "string"; });
  TYPES.list = T("list", function (args) { return args.length ? this.iterate(args[0]) : []; }, function (v) { return Array.isArray(v); });
  TYPES.tuple = T("tuple", function (args) { return new Tuple(args.length ? this.iterate(args[0]) : []); }, function (v) { return v instanceof Tuple; });
  TYPES.dict = T("dict", function (args, kw) {
    var d = new Dict(), self = this;
    if (args.length) fillDict(this, d, args[0]);
    Object.keys(kw).forEach(function (k) { dictSet(d, k, kw[k]); });
    void self;
    return d;
  }, function (v) { return v instanceof Dict; });
  TYPES.set = T("set", function (args) { return setFrom(args.length ? this.iterate(args[0]) : []); }, function (v) { return v instanceof PySet && !v.frozen; });
  TYPES.frozenset = T("frozenset", function (args) { return setFrom(args.length ? this.iterate(args[0]) : [], true); }, function (v) { return v instanceof PySet && v.frozen; });
  TYPES.bytes = T("bytes", function (args, kw) {
    if (!args.length) return new Bytes("");
    var v = args[0];
    if (typeof v === "string") { if (args.length < 2 && !kw.encoding) raise("TypeError", "string argument without an encoding"); return new Bytes(utf8Encode(v)); }
    if (isInt(v)) return new Bytes(new Array(num(v) + 1).join("\0"));
    return new Bytes(this.iterate(v).map(function (c) { return String.fromCharCode(num(c)); }).join(""));
  }, function (v) { return v instanceof Bytes; });
  TYPES.range = T("range", function (args) {
    args.forEach(function (a) { if (!isInt(a)) raise("TypeError", "'" + typeName(a) + "' object cannot be interpreted as an integer"); });
    if (args.length === 0) raise("TypeError", "range expected at least 1 argument, got 0");
    var a = args.length === 1 ? 0 : num(args[0]), b = args.length === 1 ? num(args[0]) : num(args[1]), s = args.length > 2 ? num(args[2]) : 1;
    if (s === 0) raise("ValueError", "range() arg 3 must not be zero");
    return new Range(a, b, s);
  }, function (v) { return v instanceof Range; });
  TYPES.type = T("type", function (args) {
    if (args.length === 1) return typeOf(args[0]);
    var c = new Cls(args[0], args[1].items, {}); dictItems(args[2]).forEach(function (kv) { c.d[kv[0]] = kv[1]; }); return c;
  }, function (v) { return v instanceof Cls; });
  TYPES.NoneType = T("NoneType", function () { return null; }, function (v) { return v === null || v === undefined; });
  TYPES.function = T("function", null, function (v) { return v instanceof Func; });
  TYPES.complex = T("complex", function () { raise("NotImplementedError", "complex numbers are not supported in this simulator"); }, function () { return false; });
  Object.keys(TYPES).forEach(function (k) { TYPES[k].isType = true; });
  // bool is a subclass of int
  TYPES.bool.bases = [TYPES.int];
  function typeOf(v) {
    if (v instanceof Inst) return v.cls;
    if (v === null || v === undefined) return TYPES.NoneType;
    if (v === true || v === false) return TYPES.bool;
    if (typeof v === "number") return TYPES.int;
    if (typeof v === "string") return TYPES.str;
    if (v instanceof Float) return TYPES.float;
    if (Array.isArray(v)) return TYPES.list;
    if (v instanceof Tuple) return TYPES.tuple;
    if (v instanceof Dict) return v.typeCls || TYPES.dict;
    if (v instanceof PySet) return v.frozen ? TYPES.frozenset : TYPES.set;
    if (v instanceof Bytes) return TYPES.bytes;
    if (v instanceof Range) return TYPES.range;
    if (v instanceof Cls) return TYPES.type;
    if (v instanceof Func) return TYPES.function;
    var c = new Cls(typeName(v), [], {}); c.builtin = true; return c;
  }
  PY.typeOf = typeOf;
  function isinstance(v, c, interp) {
    if (c instanceof Tuple) return c.items.some(function (x) { return isinstance(v, x, interp); });
    if (!(c instanceof Cls)) raise("TypeError", "isinstance() arg 2 must be a type, a tuple of types, or a union");
    if (c === TYPES.object) return true;
    if (c.check) { if (c === TYPES.int && v instanceof Inst) return false; return c.check(v); }
    if (v instanceof Inst) return PY.isSub(v.cls, c);
    if (v instanceof Dict && c.dictLike) return c.dictLike(v);
    if (v instanceof Native && c.nativeCheck) return c.nativeCheck(v);
    return false;
  }
  PY.isinstance = isinstance;
  function fillDict(interp, d, src) {
    if (src instanceof Dict) { dictItems(src).forEach(function (kv) { dictSet(d, kv[0], kv[1]); }); return; }
    interp.iterate(src).forEach(function (p, i) {
      var pair = interp.iterate(p);
      if (pair.length !== 2) raise("ValueError", "dictionary update sequence element #" + i + " has length " + pair.length + "; 2 is required");
      dictSet(d, pair[0], pair[1]);
    });
  }
  PY.fillDict = fillDict;

  /* --------------------------------------------------------- utf-8 */
  function utf8Encode(s) { return unescape(encodeURIComponent(s)); }
  function utf8Decode(s) { try { return decodeURIComponent(escape(s)); } catch (e) { raise("UnicodeDecodeError", "'utf-8' codec can't decode bytes: invalid start byte"); } }
  PY.utf8Encode = utf8Encode; PY.utf8Decode = utf8Decode;

  /* ---------------------------------------------------- builtins */
  var BI = PY.builtins = {};
  Object.keys(TYPES).forEach(function (k) { if (k !== "NoneType" && k !== "function") BI[k] = TYPES[k]; });
  Object.keys(EXC).forEach(function (k) { BI[k] = EXC[k]; });
  BI.Ellipsis = PY.Ellipsis; BI.NotImplemented = PY.NotImplemented;

  BI.print = B("print", function (args, kw, ip) {
    var sep = kwv(kw, "sep", " "), end = kwv(kw, "end", "\n"), file = kwv(kw, "file", null);
    if (sep === null) sep = " "; if (end === null) end = "\n";
    var text = args.map(function (a) { return str(a, ip); }).join(sep) + end;
    if (file && file !== ip.stdoutObj) { ip.call(ip.getattr(file, "write"), [text]); return null; }
    ip.out(text);
    return null;
  });
  BI.len = B("len", function (args, kw, ip) {
    argN(args, 1, "len", 1);
    var v = args[0];
    if (typeof v === "string") return v.length;
    if (Array.isArray(v)) return v.length;
    if (v instanceof Tuple) return v.items.length;
    if (v instanceof Dict || v instanceof PySet) return v.m.size;
    if (v instanceof Bytes) return v.s.length;
    if (v instanceof Range) return PY.rangeLen(v);
    if (v instanceof Native && v.len) return v.len();
    if (v instanceof Inst) { var m = PY.findAttr(v.cls, "__len__"); if (m) return ip.call(m, [v]); }
    raise("TypeError", "object of type '" + typeName(v) + "' has no len()");
  });
  BI.isinstance = B("isinstance", function (args, kw, ip) { argN(args, 2, "isinstance", 2); return isinstance(args[0], args[1], ip); });
  BI.issubclass = B("issubclass", function (args) { var b = args[1]; if (b instanceof Tuple) return b.items.some(function (x) { return PY.isSub(args[0], x); }); return PY.isSub(args[0], b); });
  BI.repr = B("repr", function (args, kw, ip) { return repr(args[0], ip); });
  BI.ascii = BI.repr;
  BI.abs = B("abs", function (args, kw, ip) { var v = args[0]; if (v instanceof Float) return new Float(Math.abs(v.f)); if (isNum(v)) return Math.abs(num(v)); if (v instanceof Native && v.abs) return v.abs(); if (v instanceof Inst) { var m = PY.findAttr(v.cls, "__abs__"); if (m) return ip.call(m, [v]); } raise("TypeError", "bad operand type for abs(): '" + typeName(v) + "'"); });
  BI.round = B("round", function (args, kw) {
    var v = args[0], nd = args.length > 1 ? args[1] : kwv(kw, "ndigits", null);
    if (!isNum(v)) raise("TypeError", "type " + typeName(v) + " doesn't define __round__ method");
    var x = num(v);
    if (nd === null || nd === undefined) { var r = Math.round(x); if (Math.abs(x % 1) === 0.5) r = 2 * Math.round(x / 2); return r; }
    var d = num(nd);
    function halfEven(q) { var r = Math.round(q); if (Math.abs(q % 1) === 0.5) r = 2 * Math.round(q / 2); return r; }
    if (d < 0) { var p = Math.pow(10, -d), rq = halfEven(x / p) * p; return isInt(v) ? rq : new Float(rq); }
    if (isInt(v)) return x;
    if (!isFinite(x) || Math.abs(x) >= 1e21 || d > 80) return new Float(x);
    /* Round the exact binary value like CPython: 2.675 is really 2.67499999… → 2.67.
       toFixed(100) prints a double's exact decimal expansion, so a true tie is "…5000…". */
    var exact = Math.abs(x).toFixed(100), dot = exact.indexOf("."), tail = exact.slice(dot + 1 + d);
    if (/^50*$/.test(tail)) {
      var digits = (exact.slice(0, dot) + exact.slice(dot + 1, dot + 1 + d)).replace(/^0+(?=\d)/, ""), last = parseInt(digits[digits.length - 1], 10);
      var str = digits;
      if (last % 2) { var arr = str.split(""), k = arr.length - 1; while (k >= 0 && arr[k] === "9") { arr[k] = "0"; k--; } if (k < 0) arr.unshift("1"); else arr[k] = String(+arr[k] + 1); str = arr.join(""); }
      while (str.length <= d) str = "0" + str;
      var res = parseFloat(str.slice(0, str.length - d) + "." + str.slice(str.length - d));
      return new Float(x < 0 ? -res : res);
    }
    return new Float(parseFloat(x.toFixed(d)));
  });
  function minmax(name, sign) {
    return B(name, function (args, kw, ip) {
      var key = kwv(kw, "key", null), items = args.length === 1 ? ip.iterate(args[0]) : args;
      if (!args.length) raise("TypeError", name + " expected at least 1 argument, got 0");
      if (!items.length) { if (kw && "default" in kw) return kw["default"]; raise("ValueError", name + "() iterable argument is empty"); }
      var best = items[0], bk = key ? ip.call(key, [best]) : best;
      for (var i = 1; i < items.length; i++) { var k = key ? ip.call(key, [items[i]]) : items[i]; if (cmp(k, bk, sign > 0 ? ">" : "<", ip) * sign > 0) { best = items[i]; bk = k; } }
      return best;
    });
  }
  BI.max = minmax("max", 1); BI.min = minmax("min", -1);
  BI.sum = B("sum", function (args, kw, ip) {
    var items = ip.iterate(args[0]), acc = args.length > 1 ? args[1] : kwv(kw, "start", 0);
    if (typeof acc === "string") raise("TypeError", "sum() can't sum strings [use ''.join(seq) instead]");
    items.forEach(function (x) { acc = ip.binop("+", acc, x); });
    return acc;
  });
  function sortItems(ip, items, key, reverse) {
    var dec = items.map(function (x, i) { return { v: x, k: key && key !== null ? ip.call(key, [x]) : x, i: i }; });
    dec.sort(function (a, b) { var c = eq(a.k, b.k, ip) ? 0 : cmp(a.k, b.k, "<", ip); if (reverse) c = -c; return c || a.i - b.i; });
    return dec.map(function (d) { return d.v; });
  }
  PY.sortItems = sortItems;
  BI.sorted = B("sorted", function (args, kw, ip) { argN(args, 1, "sorted", 1); return sortItems(ip, ip.iterate(args[0]), kwv(kw, "key", null), truthy(kwv(kw, "reverse", false))); });
  BI.reversed = B("reversed", function (args, kw, ip) { var v = args[0]; if (v instanceof Dict || v instanceof PySet && false) {} return new Iter(ip.iterate(v).reverse(), "list_reverseiterator"); });
  BI.enumerate = B("enumerate", function (args, kw, ip) { var st = args.length > 1 ? num(args[1]) : num(kwv(kw, "start", 0)); return new Iter(ip.iterate(args[0]).map(function (x, i) { return new Tuple([i + st, x]); }), "enumerate"); });
  BI.zip = B("zip", function (args, kw, ip) {
    var lists = args.map(function (a) { return ip.iterate(a); }), n = lists.length ? Math.min.apply(null, lists.map(function (l) { return l.length; })) : 0;
    if (truthy(kwv(kw, "strict", false)) && lists.some(function (l) { return l.length !== n; })) raise("ValueError", "zip() argument 2 is shorter than argument 1");
    var out = []; for (var i = 0; i < n; i++) out.push(new Tuple(lists.map(function (l) { return l[i]; })));
    return new Iter(out, "zip");
  });
  BI.map = B("map", function (args, kw, ip) {
    var f = args[0], lists = args.slice(1).map(function (a) { return ip.iterate(a); }), n = Math.min.apply(null, lists.map(function (l) { return l.length; })), out = [];
    for (var i = 0; i < n; i++) out.push(ip.call(f, lists.map(function (l) { return l[i]; })));
    return new Iter(out, "map");
  });
  BI.filter = B("filter", function (args, kw, ip) { var f = args[0]; return new Iter(ip.iterate(args[1]).filter(function (x) { return truthy(f === null ? x : ip.call(f, [x]), ip); }), "filter"); });
  BI.any = B("any", function (args, kw, ip) { return ip.iterate(args[0]).some(function (x) { return truthy(x, ip); }); });
  BI.all = B("all", function (args, kw, ip) { return ip.iterate(args[0]).every(function (x) { return truthy(x, ip); }); });
  BI.iter = B("iter", function (args, kw, ip) { var v = args[0]; if (v instanceof Iter) return v; if (v instanceof Inst) { var m = PY.findAttr(v.cls, "__iter__"); if (m) return ip.call(m, [v]); } return new Iter(ip.iterate(v), typeName(v) + "_iterator"); });
  BI.next = B("next", function (args, kw, ip) {
    var it = args[0];
    if (it instanceof Iter) { if (it.i < it.items.length) return it.items[it.i++]; if (args.length > 1) return args[1]; raise("StopIteration"); }
    if (it instanceof Inst) { var m = PY.findAttr(it.cls, "__next__"); if (m) { try { return ip.call(m, [it]); } catch (e) { if (args.length > 1 && e instanceof PY.PyErr && PY.isSub(e.inst.cls, EXC.StopIteration)) return args[1]; throw e; } } }
    if (it instanceof Native && it.next) return it.next(args[1], args.length > 1);
    raise("TypeError", "'" + typeName(it) + "' object is not an iterator");
  });
  BI.input = B("input", function (args, kw, ip) {
    if (args.length) ip.out(str(args[0], ip));
    if (ip.stdinLines == null) ip.stdinLines = (ip.stdin || "").split("\n").filter(function (l, i, a) { return i < a.length - 1 || l !== ""; });
    if (!ip.stdinLines.length) {
      var e = PY.mkExc(EXC.EOFError, ["EOF when reading a line"]);
      ip.inputHint = true;
      throw new PY.PyErr(e);
    }
    var line = ip.stdinLines.shift();
    if (args.length) ip.out(line + "\n");
    return line;
  });
  BI.hasattr = B("hasattr", function (args, kw, ip) { try { return ip.getattrOrUndef(args[0], args[1]) !== undefined; } catch (e) { if (e instanceof PY.PyErr) return false; throw e; } });
  BI.getattr = B("getattr", function (args, kw, ip) { needStr(args[1], "attribute name"); if (args.length > 2) return ip.getattr(args[0], args[1], args[2]); return ip.getattr(args[0], args[1]); });
  BI.setattr = B("setattr", function (args, kw, ip) { ip.setattr(args[0], args[1], args[2]); return null; });
  BI.delattr = B("delattr", function (args) { if (args[0] instanceof Inst) delete args[0].d[args[1]]; return null; });
  BI.callable = B("callable", function (args) { var v = args[0]; return v instanceof Func || v instanceof Builtin || v instanceof Bound || v instanceof Cls || (v instanceof Inst && !!PY.findAttr(v.cls, "__call__")) || (v instanceof Native && !!v.call); });
  BI.chr = B("chr", function (args) { return String.fromCharCode(num(args[0])); });
  BI.ord = B("ord", function (args) { var s = args[0]; if (typeof s !== "string" || s.length !== 1) raise("TypeError", "ord() expected a character, but string of length " + (s && s.length) + " found"); return s.charCodeAt(0); });
  function radix(name, base, prefix) { return B(name, function (args) { var n = num(args[0]); if (!isInt(args[0])) raise("TypeError", "'" + typeName(args[0]) + "' object cannot be interpreted as an integer"); return (n < 0 ? "-" : "") + prefix + Math.abs(n).toString(base); }); }
  BI.hex = radix("hex", 16, "0x"); BI.bin = radix("bin", 2, "0b"); BI.oct = radix("oct", 8, "0o");
  BI.divmod = B("divmod", function (args, kw, ip) { return new Tuple([ip.binop("//", args[0], args[1]), ip.binop("%", args[0], args[1])]); });
  BI.pow = B("pow", function (args, kw, ip) { if (args.length > 2) { var r = 1, b = num(args[0]) % num(args[2]), e = num(args[1]), m = num(args[2]); while (e > 0) { if (e & 1) r = (r * b) % m; b = (b * b) % m; e >>= 1; } return r; } return ip.binop("**", args[0], args[1]); });
  BI.format = B("format", function (args, kw, ip) { return ip.format(args[0], args.length > 1 ? args[1] : ""); });
  BI.id = B("id", function (args) { var v = args[0]; if (v && typeof v === "object") return 140000000000 + (v.id || (v.id = Math.floor(Math.random() * 1e6))) * 16; return 9789000 + String(v).length * 32; });
  BI.hash = B("hash", function (args) { var h = hkey(args[0]), x = 0; for (var i = 0; i < h.length; i++) x = (x * 31 + h.charCodeAt(i)) | 0; return isInt(args[0]) ? num(args[0]) : x; });
  BI.vars = B("vars", function (args, kw, ip) { if (!args.length) return ip.getattr(null, "__dict__"); var o = args[0]; if (o instanceof Inst) return dictFrom(Object.keys(o.d).map(function (k) { return [k, o.d[k]]; })); if (o instanceof Native && o.type === "Namespace") return dictFrom(Object.keys(o.a).map(function (k) { return [k, o.a[k]]; })); raise("TypeError", "vars() argument must have __dict__ attribute"); });
  BI.dir = B("dir", function (args, kw, ip) {
    if (!args.length) { var s = ip.curScope ? ip.curScope : ip.globals; return Object.keys(s.v).sort(); }
    return ip.attrNames(args[0]).filter(function (v, i, a) { return a.indexOf(v) === i; }).sort();
  });
  BI.exit = BI.quit = B("exit", function (args) { throw new PY.PyErr(PY.mkExc(EXC.SystemExit, args.length ? [args[0]] : [])); });
  BI.globals = B("globals", function (args, kw, ip) { var d = new Dict(); Object.keys(ip.globals.v).forEach(function (k) { dictSet(d, k, ip.globals.v[k]); }); return d; });
  BI.locals = BI.globals;
  BI.help = B("help", function (args, kw, ip) { var v = args[0]; ip.out("Help on " + typeName(v) + ":\n\n" + (v instanceof Func && v.body[0] && v.body[0].type === "Expr" && typeof v.body[0].v.v === "string" ? v.body[0].v.v : "(no documentation in this simulator — try dir(obj))") + "\n"); return null; });
  BI.open = B("open", function (args, kw, ip) { return PY.openFile(ip, args[0], args.length > 1 ? args[1] : kwv(kw, "mode", "r"), kw); });
  BI.property = PY.TYPES.property = T("property", function (args, kw) { var p = new PY.Prop(args[0] || kwv(kw, "fget", null)); p.fset = args[1] || kwv(kw, "fset", null); return p; });
  BI.staticmethod = B("staticmethod", function (args) { return new PY.StaticM(args[0]); });
  BI.classmethod = B("classmethod", function (args) { return new PY.ClassM(args[0]); });
  BI.super = B("super", function (args, kw, ip) {
    var fr = null;
    for (var i = ip.frames.length - 1; i >= 0; i--) if (ip.frames[i].func) { fr = ip.frames[i]; break; }
    var cls = args.length ? args[0] : fr && fr.func.ownerCls, self = args.length > 1 ? args[1] : fr && fr.scope && fr.scope.v[fr.func.params[0] && fr.func.params[0].name];
    if (!cls || self === undefined) raise("RuntimeError", "super(): no arguments");
    var start = self instanceof Cls ? self : self.cls, order = (function mro(c) { var out = [c]; c.bases.forEach(function (b) { mro(b).forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); }); }); return out; })(start);
    var after = order.slice(order.indexOf(cls) + 1);
    return new Native("super", {}, { getattr: function (name) {
      for (var j = 0; j < after.length; j++) {
        if (Object.prototype.hasOwnProperty.call(after[j].d, name)) { var a = after[j].d[name]; return a instanceof Func ? new Bound(self, a) : a instanceof PY.Prop ? ip.call(a.fget, [self]) : a; }
        if (name === "__init__" && after[j].isExc && after[j].builtin) return new Builtin("__init__", function (a2) { self.d.args = new Tuple(a2); return null; });
      }
      if (name === "__init__") return new Builtin("__init__", function () { return null; });
      return undefined;
    } });
  });
  BI.__import__ = B("__import__", function (args, kw, ip) { return ip.importModule(args[0]); });
  BI.breakpoint = B("breakpoint", function () { return null; });
  BI.memoryview = B("memoryview", function () { raise("NotImplementedError", "memoryview is not supported here"); });
  BI.slice = B("slice", function (args) { var a = args.length === 1 ? [null, args[0], null] : [args[0], args[1], args.length > 2 ? args[2] : null]; return new Native("slice", {}, { lo: a[0], hi: a[1], st: a[2], isSlice: true }); });

  /* =============================================== methods per type */
  var STR = {}, LIST = {}, DICT = {}, SET = {}, TUP = {}, BYT = {}, RNG = {};
  PY.typeMethods = function (o) {
    if (typeof o === "string") return STR;
    if (Array.isArray(o)) return LIST;
    if (o instanceof Dict) return DICT;
    if (o instanceof PySet) return SET;
    if (o instanceof Tuple) return TUP;
    if (o instanceof Bytes) return BYT;
    if (o instanceof Range) return RNG;
    return null;
  };
  PY.typeTables = { str: STR, list: LIST, dict: DICT, set: SET, tuple: TUP, bytes: BYT };
  PY.COUNTER_ONLY = { most_common: 1, elements: 1, total: 1, subtract: 1 };
  /* --- str --- */
  function wsSplit(s, max) {
    var out = [], re = /\S+/g, m, n = 0;
    while ((m = re.exec(s))) { if (max >= 0 && n >= max) { out.push(s.slice(m.index).replace(/\s+$/, "")); return out; } out.push(m[0]); n++; }
    return out;
  }
  function stripChars(chars) { return chars == null ? "\\s" : chars.replace(/[\]\\^-]/g, "\\$&"); }
  STR.upper = function (a, k, ip, s) { return s.toUpperCase(); };
  STR.lower = function (a, k, ip, s) { return s.toLowerCase(); };
  STR.casefold = STR.lower;
  STR.swapcase = function (a, k, ip, s) { return s.replace(/[a-zA-Z]/g, function (c) { return c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(); }); };
  STR.title = function (a, k, ip, s) { return s.toLowerCase().replace(/(^|[^a-zA-Z])([a-z])/g, function (m, p, c) { return p + c.toUpperCase(); }); };
  STR.capitalize = function (a, k, ip, s) { return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); };
  STR.strip = function (a, k, ip, s) { var c = stripChars(a[0]); return s.replace(new RegExp("^[" + c + "]+|[" + c + "]+$", "g"), ""); };
  STR.lstrip = function (a, k, ip, s) { return s.replace(new RegExp("^[" + stripChars(a[0]) + "]+"), ""); };
  STR.rstrip = function (a, k, ip, s) { return s.replace(new RegExp("[" + stripChars(a[0]) + "]+$"), ""); };
  STR.split = function (a, k, ip, s) {
    var sep = a.length ? a[0] : kwv(k, "sep", null), max = a.length > 1 ? num(a[1]) : num(kwv(k, "maxsplit", -1));
    if (sep === null || sep === undefined) return wsSplit(s, max);
    needStr(sep, "must be str or None, not");
    if (sep === "") raise("ValueError", "empty separator");
    var parts = s.split(sep);
    if (max >= 0 && parts.length > max + 1) parts = parts.slice(0, max).concat([parts.slice(max).join(sep)]);
    return parts;
  };
  STR.rsplit = function (a, k, ip, s) {
    var sep = a.length ? a[0] : kwv(k, "sep", null), max = a.length > 1 ? num(a[1]) : num(kwv(k, "maxsplit", -1));
    if (max < 0) return STR.split([sep], {}, ip, s);
    if (sep === null) { var w = wsSplit(s, -1); if (w.length <= max + 1) return w; return [s.trim().split(/\s+/).slice(0, w.length - max).join(" ")].concat(w.slice(w.length - max)); }
    var parts = s.split(sep);
    if (parts.length > max + 1) parts = [parts.slice(0, parts.length - max).join(sep)].concat(parts.slice(parts.length - max));
    return parts;
  };
  STR.splitlines = function (a, k, ip, s) { var keep = truthy(a[0] || kwv(k, "keepends", false)); if (!s) return []; var parts = s.match(/[^\n]*\n|[^\n]+$/g) || []; return keep ? parts : parts.map(function (p) { return p.replace(/\r?\n$/, ""); }); };
  STR.join = function (a, k, ip, s) {
    var items = ip.iterate(a[0]);
    items.forEach(function (x, i) { if (typeof x !== "string") raise("TypeError", "sequence item " + i + ": expected str instance, " + typeName(x) + " found"); });
    return items.join(s);
  };
  STR.replace = function (a, k, ip, s) { needStr(a[0], "replace() argument 1"); var n = a.length > 2 ? num(a[2]) : -1, out = s, i = 0; if (n < 0) return s.split(a[0]).join(a[1]); var parts = s.split(a[0]); if (parts.length <= n + 1) return parts.join(a[1]); return parts.slice(0, n + 1).join(a[1]) + a[0] + parts.slice(n + 1).join(a[0]); };
  STR.startswith = function (a, k, ip, s) { var p = a[0], from = a.length > 1 ? num(a[1]) : 0; if (p instanceof Tuple) return p.items.some(function (x) { return s.indexOf(x, from) === from; }); if (typeof p !== "string") raise("TypeError", "startswith first arg must be str or a tuple of str, not " + typeName(p)); return s.indexOf(p, from) === from; };
  STR.endswith = function (a, k, ip, s) { var p = a[0]; if (p instanceof Tuple) return p.items.some(function (x) { return s.length >= x.length && s.slice(s.length - x.length) === x; }); if (typeof p !== "string") raise("TypeError", "endswith first arg must be str or a tuple of str, not " + typeName(p)); return s.length >= p.length && s.slice(s.length - p.length) === p; };
  STR.find = function (a, k, ip, s) { return s.indexOf(needStr(a[0], "must be str, not"), a.length > 1 ? num(a[1]) : 0); };
  STR.rfind = function (a, k, ip, s) { return s.lastIndexOf(a[0]); };
  STR.index = function (a, k, ip, s) { var i = s.indexOf(a[0], a.length > 1 ? num(a[1]) : 0); if (i < 0) raise("ValueError", "substring not found"); return i; };
  STR.rindex = function (a, k, ip, s) { var i = s.lastIndexOf(a[0]); if (i < 0) raise("ValueError", "substring not found"); return i; };
  STR.count = function (a, k, ip, s) { if (a[0] === "") return s.length + 1; return s.split(a[0]).length - 1; };
  STR.isdigit = function (a, k, ip, s) { return /^\d+$/.test(s); };
  STR.isdecimal = STR.isnumeric = STR.isdigit;
  STR.isalpha = function (a, k, ip, s) { return /^[A-Za-zÀ-￿]+$/.test(s); };
  STR.isalnum = function (a, k, ip, s) { return /^[A-Za-z0-9À-￿]+$/.test(s); };
  STR.isspace = function (a, k, ip, s) { return /^\s+$/.test(s); };
  STR.isupper = function (a, k, ip, s) { return /[A-Z]/.test(s) && s === s.toUpperCase(); };
  STR.islower = function (a, k, ip, s) { return /[a-z]/.test(s) && s === s.toLowerCase(); };
  STR.istitle = function (a, k, ip, s) { return s.length > 0 && s === STR.title([], {}, ip, s); };
  STR.isidentifier = function (a, k, ip, s) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s); };
  STR.isascii = function (a, k, ip, s) { return /^[\x00-\x7f]*$/.test(s); };
  function padTo(s, w, fill, where) { fill = fill == null ? " " : fill; if (s.length >= w) return s; var n = w - s.length; if (where === "l") return s + new Array(n + 1).join(fill); if (where === "r") return new Array(n + 1).join(fill) + s; var l = Math.floor(n / 2) + (n % 2 && s.length % 2 ? 1 : 0); l = Math.floor(n / 2); return new Array(n - l + 1).join(fill).slice(0, n - l - (n - l) + Math.floor((n + 1) / 2)) + s + new Array(n - Math.floor((n + 1) / 2) + 1).join(fill); }
  STR.center = function (a, k, ip, s) { var w = num(a[0]), f = a[1] == null ? " " : a[1], n = w - s.length; if (n <= 0) return s; var left = Math.floor(n / 2) + (n & w & 1); return new Array(left + 1).join(f) + s + new Array(n - left + 1).join(f); };
  STR.ljust = function (a, k, ip, s) { return padTo(s, num(a[0]), a[1], "l"); };
  STR.rjust = function (a, k, ip, s) { return padTo(s, num(a[0]), a[1], "r"); };
  STR.zfill = function (a, k, ip, s) { var w = num(a[0]), sign = /^[-+]/.test(s) ? s[0] : "", body = sign ? s.slice(1) : s; while (body.length + sign.length < w) body = "0" + body; return sign + body; };
  STR.partition = function (a, k, ip, s) { var i = s.indexOf(a[0]); return i < 0 ? new Tuple([s, "", ""]) : new Tuple([s.slice(0, i), a[0], s.slice(i + a[0].length)]); };
  STR.rpartition = function (a, k, ip, s) { var i = s.lastIndexOf(a[0]); return i < 0 ? new Tuple(["", "", s]) : new Tuple([s.slice(0, i), a[0], s.slice(i + a[0].length)]); };
  STR.removeprefix = function (a, k, ip, s) { return s.indexOf(a[0]) === 0 ? s.slice(a[0].length) : s; };
  STR.removesuffix = function (a, k, ip, s) { return a[0] && s.slice(-a[0].length) === a[0] ? s.slice(0, s.length - a[0].length) : s; };
  STR.expandtabs = function (a, k, ip, s) { return s.replace(/\t/g, "        "); };
  STR.encode = function (a, k, ip, s) { return new Bytes(utf8Encode(s)); };
  STR.format = function (a, k, ip, s) { return strFormat(ip, s, a, k); };
  STR.format_map = function (a, k, ip, s) { var kw = {}; dictItems(a[0]).forEach(function (kv) { kw[kv[0]] = kv[1]; }); return strFormat(ip, s, [], kw); };
  STR.maketrans = function (a) { var d = new Dict(); if (a.length >= 2) for (var i = 0; i < a[0].length; i++) dictSet(d, a[0].charCodeAt(i), a[1][i]); if (a.length > 2) for (var j = 0; j < a[2].length; j++) dictSet(d, a[2].charCodeAt(j), null); return d; };
  STR.translate = function (a, k, ip, s) { var t = a[0]; return Array.from(s).map(function (c) { var v = dictGet(t, c.charCodeAt(0)); return v === undefined ? c : v === null ? "" : typeof v === "number" ? String.fromCharCode(v) : v; }).join(""); };
  function strFormat(ip, s, args, kw) {
    var auto = 0;
    return s.replace(/\{\{|\}\}|\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, function (m, field) {
      if (m === "{{") return "{"; if (m === "}}") return "}";
      var conv = null, spec = "", fm = /^([^!:]*)(?:!([rsa]))?(?::(.*))?$/.exec(field);
      var name = fm[1]; conv = fm[2]; spec = fm[3] || "";
      if (/\{/.test(spec)) spec = strFormat(ip, spec, args, kw);
      var head = /^[^.[]*/.exec(name)[0], rest = name.slice(head.length), v;
      if (head === "") { if (auto >= args.length) raise("IndexError", "Replacement index " + auto + " out of range for positional args tuple"); v = args[auto++]; }
      else if (/^\d+$/.test(head)) { if (+head >= args.length) raise("IndexError", "Replacement index " + head + " out of range for positional args tuple"); v = args[+head]; }
      else { if (!kw || !(head in kw)) throw new PY.PyErr(PY.mkExc(EXC.KeyError, [head])); v = kw[head]; }
      var re = /\.(\w+)|\[([^\]]+)\]/g, mm;
      while ((mm = re.exec(rest))) v = mm[1] ? ip.getattr(v, mm[1]) : ip.getitem(v, /^\d+$/.test(mm[2]) ? +mm[2] : mm[2]);
      if (conv === "r" || conv === "a") v = repr(v, ip); else if (conv === "s") v = str(v, ip);
      return ip.format(v, spec);
    });
  }
  PY.strFormat = strFormat;
  /* --- list --- */
  LIST.append = function (a, k, ip, l) { argN(a, 1, "list.append", 1); l.push(a[0]); return null; };
  LIST.extend = function (a, k, ip, l) { ip.iterate(a[0]).forEach(function (x) { l.push(x); }); return null; };
  LIST.insert = function (a, k, ip, l) { var i = num(a[0]); if (i < 0) i = Math.max(0, l.length + i); l.splice(Math.min(i, l.length), 0, a[1]); return null; };
  LIST.remove = function (a, k, ip, l) { for (var i = 0; i < l.length; i++) if (eq(l[i], a[0], ip)) { l.splice(i, 1); return null; } raise("ValueError", "list.remove(x): x not in list"); };
  LIST.pop = function (a, k, ip, l) { if (!l.length) raise("IndexError", "pop from empty list"); var i = a.length ? num(a[0]) : l.length - 1; if (i < 0) i += l.length; if (i < 0 || i >= l.length) raise("IndexError", "pop index out of range"); return l.splice(i, 1)[0]; };
  LIST.clear = function (a, k, ip, l) { l.length = 0; return null; };
  LIST.index = function (a, k, ip, l) { for (var i = a.length > 1 ? num(a[1]) : 0; i < l.length; i++) if (eq(l[i], a[0], ip)) return i; raise("ValueError", repr(a[0], ip) + " is not in list"); };
  LIST.count = function (a, k, ip, l) { return l.filter(function (x) { return eq(x, a[0], ip); }).length; };
  LIST.sort = function (a, k, ip, l) { if (a.length) raise("TypeError", "sort() takes no positional arguments"); var s = sortItems(ip, l, kwv(k, "key", null), truthy(kwv(k, "reverse", false))); for (var i = 0; i < s.length; i++) l[i] = s[i]; return null; };
  LIST.reverse = function (a, k, ip, l) { l.reverse(); return null; };
  LIST.copy = function (a, k, ip, l) { return l.slice(); };
  /* --- tuple --- */
  TUP.count = function (a, k, ip, t) { return LIST.count(a, k, ip, t.items); };
  TUP.index = function (a, k, ip, t) { try { return LIST.index(a, k, ip, t.items); } catch (e) { raise("ValueError", "tuple.index(x): x not in tuple"); } };
  /* --- dict --- */
  function view(kind, d, fn) {
    return new Native(kind, {}, { iter: function () { return dictItems(d).map(fn); }, len: function () { return d.m.size; }, contains: function (x, ip) { return dictItems(d).map(fn).some(function (y) { return eq(x, y, ip); }); }, repr: function (ip) { return kind + "(" + repr(dictItems(d).map(fn), ip) + ")"; }, eq: function (b) { return b instanceof Native && b.type === kind && b.len() === d.m.size; } });
  }
  DICT.keys = function (a, k, ip, d) { return view("dict_keys", d, function (kv) { return kv[0]; }); };
  DICT.values = function (a, k, ip, d) { return view("dict_values", d, function (kv) { return kv[1]; }); };
  DICT.items = function (a, k, ip, d) { return view("dict_items", d, function (kv) { return new Tuple([kv[0], kv[1]]); }); };
  DICT.get = function (a, k, ip, d) { if (!a.length) raise("TypeError", "get expected at least 1 argument, got 0"); var v = dictGet(d, a[0]); return v === undefined ? (a.length > 1 ? a[1] : null) : v; };
  DICT.pop = function (a, k, ip, d) { var h = hkey(a[0]), e = d.m.get(h); if (e) { d.m.delete(h); return e[1]; } if (a.length > 1) return a[1]; throw new PY.PyErr(PY.mkExc(EXC.KeyError, [a[0]])); };
  DICT.popitem = function (a, k, ip, d) { var it = dictItems(d); if (!it.length) raise("KeyError", "popitem(): dictionary is empty"); var last = it[it.length - 1]; d.m.delete(hkey(last[0])); return new Tuple(last); };
  DICT.setdefault = function (a, k, ip, d) { var v = dictGet(d, a[0]); if (v === undefined) { v = a.length > 1 ? a[1] : null; dictSet(d, a[0], v); } return v; };
  DICT.update = function (a, k, ip, d) {
    if (d.counter && a.length) { countInto(ip, d, a[0]); }
    else if (a.length) fillDict(ip, d, a[0]);
    Object.keys(k || {}).forEach(function (key) { dictSet(d, key, k[key]); });
    return null;
  };
  DICT.copy = function (a, k, ip, d) { var n = new Dict(); n.counter = d.counter; n.factory = d.factory; n.typeCls = d.typeCls; dictItems(d).forEach(function (kv) { dictSet(n, kv[0], kv[1]); }); return n; };
  DICT.clear = function (a, k, ip, d) { d.m.clear(); return null; };
  DICT.fromkeys = function (a, k, ip) { var d = new Dict(), v = a.length > 1 ? a[1] : null; ip.iterate(a[0]).forEach(function (x) { dictSet(d, x, v); }); return d; };
  // Counter extras
  DICT.most_common = function (a, k, ip, d) { var it = dictItems(d).map(function (kv, i) { return { kv: kv, i: i }; }); it.sort(function (x, y) { return num(y.kv[1]) - num(x.kv[1]) || x.i - y.i; }); if (a.length && a[0] !== null) it = it.slice(0, num(a[0])); return it.map(function (x) { return new Tuple([x.kv[0], x.kv[1]]); }); };
  DICT.elements = function (a, k, ip, d) { var out = []; dictItems(d).forEach(function (kv) { for (var i = 0; i < num(kv[1]); i++) out.push(kv[0]); }); return new Iter(out, "itertools.chain"); };
  DICT.total = function (a, k, ip, d) { return dictItems(d).reduce(function (s, kv) { return s + num(kv[1]); }, 0); };
  DICT.subtract = function (a, k, ip, d) { var src = a[0]; if (src instanceof Dict) dictItems(src).forEach(function (kv) { dictSet(d, kv[0], num(dictGet(d, kv[0]) || 0) - num(kv[1])); }); else ip.iterate(src).forEach(function (x) { dictSet(d, x, num(dictGet(d, x) || 0) - 1); }); return null; };
  function countInto(ip, d, src) {
    if (src instanceof Dict) dictItems(src).forEach(function (kv) { dictSet(d, kv[0], num(dictGet(d, kv[0]) || 0) + num(kv[1])); });
    else ip.iterate(src).forEach(function (x) { dictSet(d, x, num(dictGet(d, x) || 0) + 1); });
  }
  PY.countInto = countInto;
  TYPES.dict.d.fromkeys = new PY.ClassM(B("fromkeys", function (a, k, ip) { var d = new Dict(), v = a.length > 2 ? a[2] : null; ip.iterate(a[1]).forEach(function (x) { dictSet(d, x, v); }); return d; }));
  /* --- set --- */
  SET.add = function (a, k, ip, s) { if (s.frozen) raise("AttributeError", "'frozenset' object has no attribute 'add'"); s.m.set(hkey(a[0]), a[0]); return null; };
  SET.remove = function (a, k, ip, s) { var h = hkey(a[0]); if (!s.m.has(h)) throw new PY.PyErr(PY.mkExc(EXC.KeyError, [a[0]])); s.m.delete(h); return null; };
  SET.discard = function (a, k, ip, s) { s.m.delete(hkey(a[0])); return null; };
  SET.pop = function (a, k, ip, s) { var it = setItems(s); if (!it.length) raise("KeyError", "pop from an empty set"); s.m.delete(hkey(it[0])); return it[0]; };
  SET.clear = function (a, k, ip, s) { s.m.clear(); return null; };
  SET.copy = function (a, k, ip, s) { return setFrom(setItems(s), s.frozen); };
  SET.union = function (a, k, ip, s) { var out = setItems(s); a.forEach(function (o) { out = out.concat(ip.iterate(o)); }); return setFrom(out, s.frozen); };
  SET.update = function (a, k, ip, s) { a.forEach(function (o) { ip.iterate(o).forEach(function (x) { s.m.set(hkey(x), x); }); }); return null; };
  SET.intersection = function (a, k, ip, s) { var out = setItems(s); a.forEach(function (o) { var other = setFrom(ip.iterate(o)); out = out.filter(function (x) { return other.m.has(hkey(x)); }); }); return setFrom(out, s.frozen); };
  SET.difference = function (a, k, ip, s) { var out = setItems(s); a.forEach(function (o) { var other = setFrom(ip.iterate(o)); out = out.filter(function (x) { return !other.m.has(hkey(x)); }); }); return setFrom(out, s.frozen); };
  SET.symmetric_difference = function (a, k, ip, s) { return ip.binop("^", s, setFrom(ip.iterate(a[0]))); };
  SET.issubset = function (a, k, ip, s) { var o = setFrom(ip.iterate(a[0])); return setItems(s).every(function (x) { return o.m.has(hkey(x)); }); };
  SET.issuperset = function (a, k, ip, s) { return ip.iterate(a[0]).every(function (x) { return s.m.has(hkey(x)); }); };
  SET.isdisjoint = function (a, k, ip, s) { return !ip.iterate(a[0]).some(function (x) { return s.m.has(hkey(x)); }); };
  /* --- bytes --- */
  BYT.decode = function (a, k, ip, b) { return utf8Decode(b.s); };
  BYT.hex = function (a, k, ip, b) { return Array.from(b.s).map(function (c) { return ("0" + c.charCodeAt(0).toString(16)).slice(-2); }).join(""); };
  BYT.startswith = function (a, k, ip, b) { return b.s.indexOf(a[0].s) === 0; };
  BYT.strip = function (a, k, ip, b) { return new Bytes(b.s.trim()); };
  BYT.split = function (a, k, ip, b) { return (a.length && a[0] ? b.s.split(a[0].s) : wsSplit(b.s, -1)).map(function (x) { return new Bytes(x); }); };
  /* --- range --- */
  RNG.index = function (a, k, ip, r) { return (num(a[0]) - r.start) / r.step; };
  RNG.count = function (a, k, ip, r) { return ip.contains(r, a[0]) ? 1 : 0; };

  /* ================================================== files */
  PY.openFile = function (ip, path, mode, kw) {
    var w = ip.w;
    if (path instanceof Native && path.type === "PosixPath") path = path.p;
    if (typeof path !== "string") raise("TypeError", "expected str, bytes or os.PathLike object, not " + typeName(path));
    mode = mode || "r";
    if (!/^(r|w|a|x)(\+)?b?$|^(r|w|a|x)b\+?$|^rt$|^wt$/.test(mode)) raise("ValueError", "invalid mode: '" + mode + "'");
    var abs = w.fs.norm(path, ip.cwd), node = w.fs.get(abs), binary = mode.indexOf("b") >= 0, m0 = mode[0], plus = mode.indexOf("+") >= 0;
    if (node && node.type === "dir") PY.osErr("IsADirectoryError", 21, "Is a directory", path);
    if (m0 === "r") {
      if (!node) PY.osErr("FileNotFoundError", 2, "No such file or directory", path);
      if (!w.canRead(node)) PY.osErr("PermissionError", 13, "Permission denied", path);
    } else {
      if (m0 === "x" && node) PY.osErr("FileExistsError", 17, "File exists", path);
      var par = w.fs.parent(abs);
      if (!par.dir) PY.osErr("FileNotFoundError", 2, "No such file or directory", path);
      if (!w.canWrite(node || par.dir)) PY.osErr("PermissionError", 13, "Permission denied", path);
      if (m0 === "w" || m0 === "x") w.fs.write(abs, "", { owner: w.user });
      else if (!node) w.fs.write(abs, "", { owner: w.user });
    }
    var content = m0 === "r" || m0 === "a" ? (w.fs.read(abs) || "") : "", pos = m0 === "a" ? content.length : 0, closed = false;
    var f = new Native("_io.TextIOWrapper", {}, {});
    function chk() { if (closed) raise("ValueError", "I/O operation on closed file."); }
    function canR() { if (m0 !== "r" && !plus) PY.raise(EXC.OSError, "not readable"); }
    function canW() { if (m0 === "r" && !plus) PY.raise(EXC.OSError, "not writable"); }
    function wrap(s) { return binary ? new Bytes(s) : s; }
    f.a = {
      name: path, mode: mode, closed: false,
      read: B("read", function (a) { chk(); canR(); var n = a.length && a[0] !== null ? num(a[0]) : -1, s = n < 0 ? content.slice(pos) : content.slice(pos, pos + n); pos += s.length; return wrap(s); }),
      readline: B("readline", function () { chk(); canR(); if (pos >= content.length) return wrap(""); var i = content.indexOf("\n", pos), e = i < 0 ? content.length : i + 1, s = content.slice(pos, e); pos = e; return wrap(s); }),
      readlines: B("readlines", function () { chk(); canR(); var rest = content.slice(pos); pos = content.length; return (rest.match(/[^\n]*\n|[^\n]+$/g) || []).map(wrap); }),
      write: B("write", function (a) {
        chk(); canW();
        var s = a[0];
        if (binary) { if (!(s instanceof Bytes)) raise("TypeError", "a bytes-like object is required, not '" + typeName(s) + "'"); s = s.s; }
        else if (typeof s !== "string") raise("TypeError", "write() argument must be str, not " + typeName(s));
        if (m0 === "a") { content += s; pos = content.length; } else { content = content.slice(0, pos) + s + content.slice(pos + s.length); pos += s.length; }
        w.fs.write(abs, content, { owner: w.user });
        return s.length;
      }),
      writelines: B("writelines", function (a, k, ip2) { ip2.iterate(a[0]).forEach(function (s) { f.a.write.fn([s], {}, ip2); }); return null; }),
      close: B("close", function () { closed = true; f.a.closed = true; return null; }),
      flush: B("flush", function () { return null; }),
      seek: B("seek", function (a) { pos = num(a[0]); return pos; }),
      tell: B("tell", function () { return pos; }),
      __enter__: B("__enter__", function () { chk(); return f; }),
      __exit__: B("__exit__", function () { closed = true; f.a.closed = true; return false; }),
      fileno: B("fileno", function () { return 3; })
    };
    f.iter = function () { chk(); canR(); var rest = content.slice(pos); pos = content.length; return (rest.match(/[^\n]*\n|[^\n]+$/g) || []).map(wrap); };
    f.repr = function () { return "<_io.TextIOWrapper name=" + repr(path) + " mode=" + repr(mode) + " encoding='UTF-8'>"; };
    return f;
  };
})();
