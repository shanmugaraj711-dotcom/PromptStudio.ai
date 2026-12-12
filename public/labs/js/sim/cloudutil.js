/* Shared helpers for the cloud CLIs: a JMESPath implementation (az --query),
   gcloud-style --filter/--format, and table/tsv/yaml printers. */
(function () {
  "use strict";
  var DA = window.DA;

  /* ============================================================ JMESPath */
  function JErr(msg) { this.message = msg; }
  function lex(s) {
    var t = [], i = 0;
    while (i < s.length) {
      var c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      var two = s.substr(i, 2);
      if (["==", "!=", "<=", ">=", "||", "&&", "[]", "[?"].indexOf(two) >= 0) { t.push({ t: two }); i += 2; continue; }
      if ("[]{}().,:|*@&!<>".indexOf(c) >= 0) { t.push({ t: c }); i++; continue; }
      if (c === "`") { var j = s.indexOf("`", i + 1); if (j < 0) throw new JErr("unclosed literal"); var raw = s.slice(i + 1, j); var v; try { v = JSON.parse(raw); } catch (e) { v = raw; } t.push({ t: "lit", v: v }); i = j + 1; continue; }
      if (c === "'") { var k = i + 1, o = ""; while (k < s.length && s[k] !== "'") { if (s[k] === "\\" && s[k + 1] === "'") { o += "'"; k += 2; continue; } o += s[k++]; } if (k >= s.length) throw new JErr("unclosed raw string"); t.push({ t: "lit", v: o }); i = k + 1; continue; }
      if (c === '"') { var m = /^"((?:[^"\\]|\\.)*)"/.exec(s.slice(i)); if (!m) throw new JErr("unclosed quoted identifier"); t.push({ t: "id", v: JSON.parse(m[0]) }); i += m[0].length; continue; }
      var nm = /^-?\d+/.exec(s.slice(i));
      if (nm) { t.push({ t: "num", v: +nm[0] }); i += nm[0].length; continue; }
      var id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
      if (id) { t.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
      throw new JErr("Unexpected character: " + c);
    }
    t.push({ t: "eof" });
    return t;
  }
  function parse(s) {
    var t = lex(s), p = 0;
    function peek(k) { return t[p + (k || 0)].t; }
    function eat(k) { if (peek() !== k) throw new JErr("Expected " + k + " but found " + peek()); return t[p++]; }
    function expr() { var l = orE(); while (peek() === "|") { p++; l = { t: "pipe", l: l, r: orE() }; } return l; }
    function orE() { var l = andE(); while (peek() === "||") { p++; l = { t: "or", l: l, r: andE() }; } return l; }
    function andE() { var l = notE(); while (peek() === "&&") { p++; l = { t: "and", l: l, r: notE() }; } return l; }
    function notE() { if (peek() === "!") { p++; return { t: "not", v: notE() }; } return cmpE(); }
    function cmpE() { var l = chain(); var op = peek(); if (["==", "!=", "<", ">", "<=", ">="].indexOf(op) >= 0) { p++; return { t: "cmp", op: op, l: l, r: chain() }; } return l; }
    function chain() {
      var steps = [];
      primary(steps);
      for (;;) {
        var k = peek();
        if (k === ".") {
          p++;
          if (peek() === "id") steps.push({ t: "field", name: t[p++].v });
          else if (peek() === "*") { p++; steps.push({ t: "valproj" }); }
          else if (peek() === "[") { p++; steps.push(mlist()); }
          else if (peek() === "{") { p++; steps.push(mhash()); }
          else throw new JErr("Expected identifier after '.'");
        } else if (k === "[" || k === "[]" || k === "[?") bracket(steps);
        else break;
      }
      return { t: "chain", steps: steps };
    }
    function primary(steps) {
      var k = peek();
      if (k === "id" && t[p + 1].t === "(") { var name = t[p].v; p += 2; var args = []; while (peek() !== ")") { if (peek() === "&") { p++; args.push({ t: "ref", e: expr() }); } else args.push(expr()); if (peek() === ",") p++; } eat(")"); steps.push({ t: "fn", name: name, args: args }); return; }
      if (k === "id") { steps.push({ t: "field", name: t[p++].v }); return; }
      if (k === "@") { p++; return; }
      if (k === "lit") { steps.push({ t: "lit", v: t[p++].v }); return; }
      if (k === "num") { steps.push({ t: "lit", v: t[p++].v }); return; }
      if (k === "*") { p++; steps.push({ t: "valproj" }); return; }
      if (k === "(") { p++; var e = expr(); eat(")"); steps.push({ t: "sub", e: e }); return; }
      if (k === "{") { p++; steps.push(mhash()); return; }
      if (k === "[" || k === "[]" || k === "[?") {
        if (k === "[" && t[p + 1].t !== "num" && t[p + 1].t !== "*" && t[p + 1].t !== ":" && t[p + 1].t !== "]") { p++; steps.push(mlist()); return; }
        bracket(steps); return;
      }
      if (k === "&") { p++; steps.push({ t: "lit", v: null }); return; }
      throw new JErr("Unexpected token: " + k);
    }
    function bracket(steps) {
      var k = peek();
      if (k === "[]") { p++; steps.push({ t: "flat" }); return; }
      if (k === "[?") { p++; var c = expr(); eat("]"); steps.push({ t: "filter", c: c }); return; }
      p++;
      if (peek() === "*") { p++; eat("]"); steps.push({ t: "proj" }); return; }
      var nums = [null, null, null], idx = 0, sawColon = false;
      while (peek() !== "]") { if (peek() === ":") { sawColon = true; idx++; p++; continue; } nums[idx] = eat("num").v; }
      eat("]");
      if (sawColon) steps.push({ t: "slice", a: nums[0], b: nums[1], s: nums[2] }); else steps.push({ t: "index", i: nums[0] });
    }
    function mlist() { var items = []; while (peek() !== "]") { items.push(expr()); if (peek() === ",") p++; } eat("]"); return { t: "mlist", items: items }; }
    function mhash() { var items = []; while (peek() !== "}") { var key = t[p++]; if (key.t !== "id" && key.t !== "lit") throw new JErr("Expected key"); eat(":"); items.push([String(key.v), expr()]); if (peek() === ",") p++; } eat("}"); return { t: "mhash", items: items }; }
    var r = expr();
    if (peek() !== "eof") throw new JErr("Unexpected token: " + peek());
    return r;
  }
  function truthy(v) { return !(v === null || v === undefined || v === false || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && v && !Array.isArray(v) && !Object.keys(v).length)); }
  function compact(a) { return a.filter(function (x) { return x !== null && x !== undefined; }); }
  function deq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function ev(n, v) {
    switch (n.t) {
      case "pipe": return ev(n.r, ev(n.l, v));
      case "or": var l = ev(n.l, v); return truthy(l) ? l : ev(n.r, v);
      case "and": var l2 = ev(n.l, v); return truthy(l2) ? ev(n.r, v) : l2;
      case "not": return !truthy(ev(n.v, v));
      case "cmp": {
        var a = ev(n.l, v), b = ev(n.r, v);
        if (n.op === "==") return deq(a, b);
        if (n.op === "!=") return !deq(a, b);
        if (typeof a !== "number" || typeof b !== "number") return null;
        return n.op === "<" ? a < b : n.op === ">" ? a > b : n.op === "<=" ? a <= b : a >= b;
      }
      case "chain": return run(n.steps, 0, n.steps.length, v);
      case "ref": return n;
    }
    throw new JErr("bad node " + n.t);
  }
  function nextFlat(steps, i, end) { for (var j = i; j < end; j++) if (steps[j].t === "flat") return j; return end; }
  function run(steps, i, end, v) {
    if (i >= end) return v;
    var s = steps[i];
    switch (s.t) {
      case "field": return run(steps, i + 1, end, v && typeof v === "object" && !Array.isArray(v) ? (v[s.name] === undefined ? null : v[s.name]) : null);
      case "lit": return run(steps, i + 1, end, s.v);
      case "sub": return run(steps, i + 1, end, ev(s.e, v));
      case "index": { if (!Array.isArray(v)) return run(steps, i + 1, end, null); var k = s.i < 0 ? v.length + s.i : s.i; return run(steps, i + 1, end, v[k] === undefined ? null : v[k]); }
      case "slice": {
        if (!Array.isArray(v)) return null;
        var st = s.s || 1, len = v.length, a = s.a == null ? (st > 0 ? 0 : len - 1) : s.a < 0 ? len + s.a : s.a, b = s.b == null ? (st > 0 ? len : -1) : s.b < 0 ? len + s.b : s.b, out = [];
        if (st > 0) for (var x = Math.max(0, a); x < Math.min(b, len); x += st) out.push(v[x]); else for (var y = Math.min(a, len - 1); y > b; y += st) out.push(v[y]);
        return project(steps, i, end, out);
      }
      case "proj": return Array.isArray(v) ? project(steps, i, end, v) : null;
      case "valproj": return v && typeof v === "object" && !Array.isArray(v) ? project(steps, i, end, Object.keys(v).map(function (k2) { return v[k2]; })) : null;
      case "flat": {
        if (!Array.isArray(v)) return null;
        var f = []; v.forEach(function (x) { if (Array.isArray(x)) f = f.concat(x); else f.push(x); });
        return project(steps, i, end, f);
      }
      case "filter": return Array.isArray(v) ? project(steps, i, end, v.filter(function (x) { return truthy(ev(s.c, x)); })) : null;
      case "mlist": return v === null || v === undefined ? null : run(steps, i + 1, end, s.items.map(function (e) { return ev(e, v); }));
      case "mhash": { if (v === null || v === undefined) return null; var o = {}; s.items.forEach(function (kv) { o[kv[0]] = ev(kv[1], v); }); return run(steps, i + 1, end, o); }
      case "fn": return run(steps, i + 1, end, callFn(s.name, s.args.map(function (a) { return a.t === "ref" ? a : ev(a, v); }), v));
    }
    throw new JErr("bad step " + s.t);
  }
  function project(steps, i, end, arr) {
    var j = nextFlat(steps, i + 1, end);
    var res = compact(arr.map(function (x) { return run(steps, i + 1, j, x); }));
    return j < end ? run(steps, j, end, res) : res;
  }
  function callFn(name, a, cur) {
    function refv(r, x) { return ev(r.e, x); }
    switch (name) {
      case "length": return a[0] == null ? null : typeof a[0] === "object" && !Array.isArray(a[0]) ? Object.keys(a[0]).length : a[0].length;
      case "contains": return a[0] == null ? false : Array.isArray(a[0]) ? a[0].some(function (x) { return deq(x, a[1]); }) : String(a[0]).indexOf(a[1]) >= 0;
      case "starts_with": return typeof a[0] === "string" && a[0].indexOf(a[1]) === 0;
      case "ends_with": return typeof a[0] === "string" && a[0].slice(-String(a[1]).length) === a[1];
      case "keys": return a[0] ? Object.keys(a[0]) : null;
      case "values": return a[0] ? Object.keys(a[0]).map(function (k) { return a[0][k]; }) : null;
      case "join": return (a[1] || []).join(a[0]);
      case "sort": return (a[0] || []).slice().sort(function (x, y) { return x < y ? -1 : x > y ? 1 : 0; });
      case "sort_by": return (a[0] || []).slice().sort(function (x, y) { var p = refv(a[1], x), q = refv(a[1], y); return p < q ? -1 : p > q ? 1 : 0; });
      case "max_by": return (a[0] || []).reduce(function (m, x) { return m === null || refv(a[1], x) > refv(a[1], m) ? x : m; }, null);
      case "min_by": return (a[0] || []).reduce(function (m, x) { return m === null || refv(a[1], x) < refv(a[1], m) ? x : m; }, null);
      case "max": return (a[0] || []).length ? Math.max.apply(null, a[0]) : null;
      case "min": return (a[0] || []).length ? Math.min.apply(null, a[0]) : null;
      case "sum": return (a[0] || []).reduce(function (s, x) { return s + x; }, 0);
      case "avg": return (a[0] || []).length ? a[0].reduce(function (s, x) { return s + x; }, 0) / a[0].length : null;
      case "reverse": return Array.isArray(a[0]) ? a[0].slice().reverse() : String(a[0]).split("").reverse().join("");
      case "to_string": return typeof a[0] === "string" ? a[0] : JSON.stringify(a[0]);
      case "to_number": return a[0] === null ? null : +a[0];
      case "type": return a[0] === null ? "null" : Array.isArray(a[0]) ? "array" : typeof a[0];
      case "not_null": return a.filter(function (x) { return x !== null && x !== undefined; })[0] || null;
      case "abs": return Math.abs(a[0]);
      case "map": return (a[1] || []).map(function (x) { return refv(a[0], x); });
    }
    void cur;
    throw new JErr("Unknown function: " + name + "()");
  }
  DA.jmespath = function (data, expr) {
    var ast = parse(expr);
    return ev(ast, data);
  };
  DA.JmesError = JErr;

  /* ===================================================== printers */
  function scalar(v) { return v === null || v === undefined || typeof v !== "object"; }
  function cellStr(v) { return v === null || v === undefined ? "" : v === true ? "True" : v === false ? "False" : String(v); }
  /* az-style table: Header / ------ / rows */
  DA.azTable = function (data, cols) {
    var rows = Array.isArray(data) ? data : [data];
    if (!rows.length) return [];
    if (rows.every(scalar)) return DA.table([["Result"], ["--------"]].concat(rows.map(function (r) { return [cellStr(r)]; })), 2);
    if (rows.every(Array.isArray)) {
      var n = Math.max.apply(null, rows.map(function (r) { return r.length; })), head = [];
      for (var i = 0; i < n; i++) head.push("Column" + (i + 1));
      return DA.table([head, head.map(function (h) { return new Array(h.length + 1).join("-"); })].concat(rows.map(function (r) { return r.map(cellStr); })), 2);
    }
    var keys = cols ? cols.map(function (c) { return c[1]; }) : Object.keys(rows[0]).filter(function (k) { return scalar(rows[0][k]); });
    var heads = cols ? cols.map(function (c) { return c[0]; }) : keys.map(function (k) { return k.charAt(0).toUpperCase() + k.slice(1); });
    var body = rows.map(function (r) { return keys.map(function (k) { var v = k.split(".").reduce(function (o, p) { return o == null ? o : o[p]; }, r); return cellStr(v); }); });
    var widths = heads.map(function (h, i) { return Math.max(h.length, body.reduce(function (m, r) { return Math.max(m, r[i].length); }, 0)); });
    return DA.table([heads, widths.map(function (w2) { return new Array(w2 + 1).join("-"); })].concat(body), 2);
  };
  DA.tsv = function (data) {
    var rows = Array.isArray(data) ? data : [data], out = [];
    rows.forEach(function (r) {
      if (scalar(r)) out.push(cellStr(r));
      else if (Array.isArray(r)) out.push(r.map(cellStr).join("\t"));
      else out.push(Object.keys(r).filter(function (k) { return scalar(r[k]); }).map(function (k) { return cellStr(r[k]); }).join("\t"));
    });
    return out;
  };

  /* ===================================================== gcloud filters */
  function getPath(o, path) {
    var steps = [];
    path.split(".").forEach(function (part) { var m = /^([^[]*)((?:\[\d*\])*)$/.exec(part); if (!m) { steps.push(part); return; } if (m[1]) steps.push(m[1]); (m[2].match(/\[\d*\]/g) || []).forEach(function (ix) { if (ix !== "[]") steps.push(parseInt(ix.slice(1, -1), 10)); }); });
    return steps.reduce(function (a, k) { if (a == null) return a; if (typeof k === "number") return Array.isArray(a) ? a[k] : undefined; if (Array.isArray(a)) return a.map(function (x) { return x && x[k]; }); return a[k]; }, o);
  }
  DA.getPath = getPath;
  DA.gcloudFilter = function (list, filter) {
    if (!filter) return list;
    var orParts = filter.split(/\s+OR\s+/);
    return list.filter(function (item) {
      return orParts.some(function (part) {
        return part.split(/\s+AND\s+|\s+(?=[\w.]+\s*(?:=|!=|:|~|<|>))/).every(function (cond) {
          cond = cond.trim(); var neg = false;
          if (/^(NOT\s+|-)/.test(cond)) { neg = true; cond = cond.replace(/^(NOT\s+|-)/, ""); }
          var m = /^([\w.]+)\s*(!=|=|:|~|<=|>=|<|>)\s*(.*)$/.exec(cond);
          if (!m) return true;
          var v = getPath(item, m[1]), want = m[3].replace(/^["']|["']$/g, ""), res;
          var vals = Array.isArray(v) ? v : [v];
          var sv = vals.map(function (x) { return x == null ? "" : String(x); });
          if (m[2] === "=") res = sv.some(function (x) { return x.toLowerCase() === want.toLowerCase() || x.split("/").pop().toLowerCase() === want.toLowerCase(); });
          else if (m[2] === "!=") res = !sv.some(function (x) { return x.toLowerCase() === want.toLowerCase(); });
          else if (m[2] === ":") res = want === "*" ? sv.some(function (x) { return x !== ""; }) : sv.some(function (x) { return x.toLowerCase().indexOf(want.toLowerCase()) >= 0; });
          else if (m[2] === "~") { var re; try { re = new RegExp(want); } catch (e) { re = /$^/; } res = sv.some(function (x) { return re.test(x); }); }
          else { var a = parseFloat(sv[0]), b = parseFloat(want); res = m[2] === "<" ? a < b : m[2] === ">" ? a > b : m[2] === "<=" ? a <= b : a >= b; }
          return neg ? !res : res;
        });
      });
    });
  };
  /* --format: json | yaml | value(a,b) | table(a,b:label=X) | csv(a,b) | list */
  DA.gcloudFormat = function (data, fmt, defaultCols, single) {
    fmt = fmt || (single ? "yaml" : "table");
    var m = /^(\w+)(?:\[([^\]]*)\])?(?:\((.*)\))?$/.exec(fmt.trim());
    if (!m) return { err: "ERROR: (gcloud) Invalid value for [--format]: " + fmt };
    var kind = m[1], spec = m[3], rows = Array.isArray(data) ? data : [data];
    if (kind === "none") return { lines: [] };
    if (kind === "get") kind = "value";
    if (kind === "json") return { lines: JSON.stringify(data, null, 2).split("\n") };
    if (kind === "yaml") { var out = []; rows.forEach(function (r, i) { if (i && !single) out.push("---"); out = out.concat(DA.toYaml(r, 0).replace(/\n$/, "").split("\n")); }); return { lines: out }; }
    var cols = spec ? spec.split(/,(?![^(]*\))/).map(function (c) { c = c.trim(); var lm = /^([^:]+?)(?::(?:label=)?["']?([\w ]+?)["']?)?(?::sort=\d+)?$/.exec(c) || [c, c]; var raw = lm[1].trim(), base = /\.basename\(\)/.test(raw), fw = /firewall_rule\(\)/.test(raw); var key = raw.replace(/\[\]/g, "").replace(/\.(basename|list|map|firewall_rule|join)\([^)]*\)/g, "").replace(/\.(basename|list|map|firewall_rule|join)\([^)]*\)/g, ""); return { key: key, base: base, fw: fw, label: lm[2] && !/^\d+$/.test(lm[2]) ? lm[2] : key.split(".").pop().replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase() }; }) : (defaultCols || []).map(function (c) { return { key: c[1], label: c[0], fn: c[2] }; });
    function val(r, c) { var v = c.fn ? c.fn(r) : getPath(r, c.key); if (c.fw && Array.isArray(v)) v = v.map(function (a) { return a && a.IPProtocol ? a.IPProtocol + (a.ports ? ":" + a.ports.join(",") : "") : a; }); if (Array.isArray(v)) v = v.join(m[2] && kind === "value" ? ";" : ","); if (v != null && c.base) v = String(v).split("/").pop(); if (v && typeof v === "object") v = JSON.stringify(v); return v == null ? "" : String(v); }
    if (kind === "value") return { lines: rows.map(function (r) { return cols.map(function (c) { return val(r, c); }).join("\t"); }) };
    if (kind === "csv") return { lines: [cols.map(function (c) { return c.key; }).join(",")].concat(rows.map(function (r) { return cols.map(function (c) { return val(r, c); }).join(","); })) };
    if (kind === "list") return { lines: rows.map(function (r) { return " - " + (typeof r === "object" ? (r.name || JSON.stringify(r)) : r); }) };
    if (kind === "table") { if (!rows.length) return { lines: [] }; return { lines: DA.table([cols.map(function (c) { return c.label; })].concat(rows.map(function (r) { return cols.map(function (c) { return val(r, c); }); })), 2) }; }
    return { err: "ERROR: (gcloud) Unknown format [" + kind + "]." };
  };
})();
