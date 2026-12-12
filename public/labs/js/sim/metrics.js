/* Monitoring: Prometheus-style time series scraped every tick, a PromQL engine
   (selectors, rate/increase, aggregation by, arithmetic, comparisons, topk),
   alert rules with `for:`, node_exporter /metrics, and a Trivy-style scanner. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;
  var STEP = 15; // seconds per tick in metric-time
  var KEEP = 240;

  function Metrics(w) {
    this.w = w;
    this.series = {};      // key -> {labels, samples:[[t, v]]}
    this.counters = {};
    this.t = 0;
    this.traffic = { web: 20 };    // requests/second per app
    this.errorPct = { web: 0.2 };  // % of requests returning 500
    this.latency = { web: 0.08 };  // p99 seconds
    this.errorPath = {};           // app -> only this path fails (optional)
    this.alerts = {};              // name+labels -> {state, since, labels, annotations}
    this.ruleErrors = [];
    this.notified = [];
  }
  DA.sims.metrics = { create: function (w) { return new Metrics(w); } };
  function key(name, labels) { return name + "{" + Object.keys(labels).sort().map(function (k) { return k + '="' + labels[k] + '"'; }).join(",") + "}"; }
  Metrics.prototype.set = function (name, labels, v) {
    var k = key(name, labels), s = this.series[k];
    if (!s) s = this.series[k] = { name: name, labels: Object.assign({ __name__: name }, labels), samples: [] };
    s.samples.push([this.t, v]);
    if (s.samples.length > KEEP) s.samples.shift();
    s.last = this.t;
  };
  Metrics.prototype.inc = function (name, labels, by) {
    var k = key(name, labels);
    this.counters[k] = (this.counters[k] || 0) + by;
    this.set(name, labels, this.counters[k]);
  };
  Metrics.prototype.trafficFor = function (p) {
    var app = p.labels && p.labels.app, rps = this.traffic[app] || 0;
    if (!rps || !(p.phase === "Running" && p.ready)) return 0;
    var k = this.w.k8s, peers = k.pods.filter(function (q) { return q.labels && q.labels.app === app && q.phase === "Running" && q.ready && !q.deleting; }).length || 1;
    return Math.round(rps / peers * 6);
  };
  Metrics.prototype.tick = function () {
    var w = this.w, self = this;
    this.t += STEP;
    var jitter = function (x, pct) { return x * (1 + (Math.random() - 0.5) * (pct || 0.1)); };
    // node_exporter on the practice machine
    var load = w.load ? w.load() : 0.3;
    this.set("up", { job: "node", instance: "devbox:9100" }, 1);
    this.set("node_load1", { instance: "devbox:9100" }, +jitter(load, 0.2).toFixed(2));
    var memTotal = (w.mem ? w.mem.total : 4096) * 1048576, memUsed = (w.memUsed ? w.memUsed() : 1180) * 1048576;
    this.set("node_memory_MemTotal_bytes", { instance: "devbox:9100" }, memTotal);
    this.set("node_memory_MemAvailable_bytes", { instance: "devbox:9100" }, Math.max(0, memTotal - memUsed));
    var dTotal = w.disk ? w.disk.total : 20e9, dUsed = w.diskUsed ? w.diskUsed() : 6e9;
    this.set("node_filesystem_size_bytes", { instance: "devbox:9100", mountpoint: "/" }, dTotal);
    this.set("node_filesystem_avail_bytes", { instance: "devbox:9100", mountpoint: "/" }, Math.max(0, dTotal - dUsed));
    this.set("node_cpu_utilisation", { instance: "devbox:9100" }, +Math.min(1, load / 2).toFixed(3));
    // application traffic
    Object.keys(this.traffic).forEach(function (app) {
      var rps = self.traffic[app], err = (self.errorPct[app] || 0) / 100;
      var k = w.k8s, pods = k ? k.pods.filter(function (p) { return p.labels && p.labels.app === app; }) : [];
      var ready = pods.filter(function (p) { return p.phase === "Running" && p.ready && !p.deleting; });
      if (pods.length && !ready.length) err = 1; // nothing can serve
      var total = jitter(rps * STEP, 0.15);
      ["/", "/api/orders", "/health"].forEach(function (path, i) {
        var share = [0.6, 0.3, 0.1][i], n = total * share, only = self.errorPath[app];
        var e = only && err < 1 ? (path === only ? Math.min(1, err / share) : 0) : err;
        self.inc("http_requests_total", { job: app, path: path, status: "200" }, Math.round(n * (1 - e)));
        self.inc("http_requests_total", { job: app, path: path, status: "500" }, Math.round(n * e));
      });
      var lat = (self.latency[app] || 0.08) * (ready.length ? Math.max(1, rps / (ready.length * 60)) : 1);
      self.set("http_request_duration_seconds", { job: app, quantile: "0.99" }, +jitter(lat, 0.2).toFixed(3));
      self.set("http_request_duration_seconds", { job: app, quantile: "0.5" }, +jitter(lat / 3, 0.2).toFixed(3));
      self.set("up", { job: app, instance: app + ":8080" }, pods.length && !ready.length ? 0 : 1);
    });
    // kubernetes pods
    if (w.k8s) w.k8s.pods.forEach(function (p) {
      if (p.deleting) return;
      var lbl = { namespace: p.ns, pod: p.name };
      self.set("container_cpu_usage_millicores", lbl, p.cpu || 0);
      self.set("container_memory_working_set_bytes", lbl, (p.mem || 20) * 1048576);
      self.set("kube_pod_container_status_restarts_total", lbl, p.restarts || 0);
      self.set("kube_pod_status_ready", lbl, p.ready ? 1 : 0);
    });
    if (w.docker) w.docker.containers && Object.keys(w.docker.containers).forEach(function (id) { var c = w.docker.containers[id]; if (c.status === "running") self.set("up", { job: "docker", instance: c.name }, 1); });
    this.evalRules();
  };

  /* ---------------------------------------------------- PromQL engine */
  var DUR = { s: 1, m: 60, h: 3600, d: 86400 };
  function lex(src) {
    var t = [], i = 0, m;
    while (i < src.length) {
      var s = src.slice(i);
      if ((m = /^\s+/.exec(s))) { i += m[0].length; continue; }
      if ((m = /^(\d+(\.\d+)?)([smhd])\b/.exec(s)) && t.length && t[t.length - 1].v === "[") { t.push({ k: "dur", v: +m[1] * DUR[m[3]] }); i += m[0].length; continue; }
      if ((m = /^\d+(\.\d+)?(e[+-]?\d+)?/.exec(s))) { t.push({ k: "num", v: +m[0] }); i += m[0].length; continue; }
      if ((m = /^"((?:[^"\\]|\\.)*)"|^'((?:[^'\\]|\\.)*)'/.exec(s))) { t.push({ k: "str", v: m[1] != null ? m[1] : m[2] }); i += m[0].length; continue; }
      if ((m = /^[a-zA-Z_:][a-zA-Z0-9_:]*/.exec(s))) { t.push({ k: "id", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^(=~|!~|!=|==|>=|<=|[{}()\[\],=<>+\-*\/%])/.exec(s))) { t.push({ k: "op", v: m[0] }); i += m[0].length; continue; }
      throw new Error("unexpected character: '" + s[0] + "'");
    }
    return t;
  }
  var AGG = ["sum", "avg", "max", "min", "count", "topk", "bottomk"];
  var FUN = ["rate", "irate", "increase", "avg_over_time", "max_over_time", "min_over_time", "abs", "round", "ceil", "floor", "absent", "delta", "deriv", "histogram_quantile", "time", "vector", "scalar", "clamp_min", "clamp_max"];
  function parse(src) {
    var t = lex(src), p = 0;
    var peek = function () { return t[p] || { k: "eof" }; };
    var next = function () { return t[p++] || { k: "eof", v: "end of input" }; };
    var expect = function (v) { var x = next(); if (x.v !== v) throw new Error("unexpected " + (x.v == null ? "end of input" : "\"" + x.v + "\"") + ", expected \"" + v + "\""); };
    var PREC = { or: 1, and: 2, unless: 2, "==": 3, "!=": 3, "<": 3, ">": 3, "<=": 3, ">=": 3, "+": 4, "-": 4, "*": 5, "/": 5, "%": 5 };
    function expr(min) {
      var l = unary();
      while (true) {
        var o = peek();
        var op = o.k === "op" || (o.k === "id" && (o.v === "and" || o.v === "or" || o.v === "unless")) ? o.v : null;
        if (!op || !PREC[op] || PREC[op] <= min) return l;
        next();
        var bool = false;
        if (peek().k === "id" && peek().v === "bool") { next(); bool = true; }
        var r = expr(PREC[op]);
        l = { k: "bin", op: op, a: l, b: r, bool: bool };
      }
    }
    function unary() { if (peek().v === "-") { next(); return { k: "bin", op: "*", a: { k: "num", v: -1 }, b: unary() }; } return postfix(primary()); }
    function grouping() { var kw = next().v; expect("("); var ls = []; while (peek().v !== ")") { ls.push(next().v); if (peek().v === ",") next(); } expect(")"); return { kw: kw, labels: ls }; }
    function primary() {
      var x = peek();
      if (x.k === "num") { next(); return { k: "num", v: x.v }; }
      if (x.k === "str") { next(); return { k: "strlit", v: x.v }; }
      if (x.v === "(") { next(); var e = expr(0); expect(")"); return e; }
      if (x.v === "{") return selector(null);
      if (x.k === "id") {
        next();
        if (AGG.indexOf(x.v) >= 0) {
          var g = null;
          if (peek().v === "by" || peek().v === "without") g = grouping();
          expect("(");
          var param = null;
          if (x.v === "topk" || x.v === "bottomk") { param = expr(0); expect(","); }
          var inner = expr(0);
          expect(")");
          if (!g && (peek().v === "by" || peek().v === "without")) g = grouping();
          return { k: "agg", op: x.v, e: inner, g: g, param: param };
        }
        if (peek().v === "(") {
          if (FUN.indexOf(x.v) < 0) throw new Error("unknown function with name \"" + x.v + "\"");
          next();
          var args = [];
          while (peek().v !== ")") { args.push(expr(0)); if (peek().v === ",") next(); else if (peek().v !== ")") throw new Error("unexpected \"" + peek().v + "\" in function call"); }
          expect(")");
          return { k: "fn", f: x.v, args: args };
        }
        p--;
        return selector(next().v);
      }
      throw new Error("unexpected " + (x.v == null ? "end of input" : "\"" + x.v + "\""));
    }
    function selector(name) {
      var m = [];
      if (name) m.push({ l: "__name__", op: "=", v: name });
      if (peek().v === "{") {
        next();
        while (peek().v !== "}") {
          var l = next();
          if (l.k !== "id") throw new Error("unexpected \"" + l.v + "\" in label matching, expected label name");
          var op = next();
          if (["=", "!=", "=~", "!~"].indexOf(op.v) < 0) throw new Error("unexpected \"" + op.v + "\" in label matching, expected one of = != =~ !~");
          var v = next();
          if (v.k !== "str") throw new Error("unexpected " + v.v + " in label matching, expected string — put the value in \"quotes\"");
          m.push({ l: l.v, op: op.v, v: v.v });
          if (peek().v === ",") next();
        }
        next();
      }
      if (!m.length) throw new Error("vector selector must contain at least one non-empty matcher");
      return { k: "sel", m: m };
    }
    function postfix(e) {
      if (peek().v === "[") {
        next();
        var d = next();
        if (d.k !== "dur") throw new Error("bad duration in range selector — write it like [5m] or [30s]");
        expect("]");
        if (e.k !== "sel") throw new Error("ranges only allowed for vector selectors");
        return { k: "range", sel: e, d: d.v };
      }
      return e;
    }
    var e = expr(0);
    if (p < t.length) throw new Error("unexpected \"" + t[p].v + "\" after the end of the expression");
    return e;
  }
  function matches(labels, m) {
    return m.every(function (x) {
      var v = labels[x.l] || "";
      if (x.op === "=") return v === x.v;
      if (x.op === "!=") return v !== x.v;
      var re = new RegExp("^(?:" + x.v + ")$");
      return x.op === "=~" ? re.test(v) : !re.test(v);
    });
  }
  function dropName(l) { var o = Object.assign({}, l); delete o.__name__; return o; }
  function sigOf(l, only, without) { var ks = Object.keys(l).filter(function (k) { return k !== "__name__" && (only ? only.indexOf(k) >= 0 : without ? without.indexOf(k) < 0 : true); }).sort(); return ks.map(function (k) { return k + "=" + l[k]; }).join(","); }
  Metrics.prototype.query = function (src, at) {
    var self = this, T = at == null ? this.t : at;
    var ast = typeof src === "string" ? parse(src) : src;
    function inst(sel) {
      return Object.keys(self.series).map(function (k) { return self.series[k]; }).filter(function (s) { return matches(s.labels, sel.m) && s.last >= T - 5 * 60 && s.samples.some(function (x) { return x[0] <= T; }); }).map(function (s) {
        var v = null; for (var i = s.samples.length - 1; i >= 0; i--) if (s.samples[i][0] <= T) { v = s.samples[i][1]; break; }
        return { labels: Object.assign({}, s.labels), v: v };
      }).filter(function (x) { return x.v != null; });
    }
    function rangeOf(r) {
      return Object.keys(self.series).map(function (k) { return self.series[k]; }).filter(function (s) { return matches(s.labels, r.sel.m); }).map(function (s) {
        return { labels: Object.assign({}, s.labels), pts: s.samples.filter(function (x) { return x[0] > T - r.d && x[0] <= T; }) };
      }).filter(function (x) { return x.pts.length; });
    }
    function ev(e) {
      switch (e.k) {
        case "num": return { scalar: e.v };
        case "strlit": throw new Error("strings are only allowed inside {label=\"...\"} matchers");
        case "sel": return { vec: inst(e) };
        case "range": throw new Error("range vector " + "[" + (e.d / 60) + "m] needs a function around it, e.g. rate(...[5m]) — a raw range can't be graphed");
        case "fn": return fn(e);
        case "agg": return agg(e);
        case "bin": return bin(e);
      }
    }
    function fn(e) {
      var f = e.f;
      if (f === "time") return { scalar: T };
      if (["rate", "irate", "increase", "delta", "deriv", "avg_over_time", "max_over_time", "min_over_time"].indexOf(f) >= 0) {
        if (!e.args[0] || e.args[0].k !== "range") throw new Error("expected type range vector in call to function \"" + f + "\", got instant vector — add a range like [5m]");
        var rs = rangeOf(e.args[0]);
        return { vec: rs.map(function (r) {
          var p = r.pts, first = p[0], last = p[p.length - 1], v;
          if (f === "avg_over_time") v = p.reduce(function (a, x) { return a + x[1]; }, 0) / p.length;
          else if (f === "max_over_time") v = Math.max.apply(null, p.map(function (x) { return x[1]; }));
          else if (f === "min_over_time") v = Math.min.apply(null, p.map(function (x) { return x[1]; }));
          else {
            if (p.length < 2) return null;
            if (f === "irate") { first = p[p.length - 2]; }
            var inc = 0;
            for (var i = (f === "irate" ? p.length - 1 : 1); i < p.length; i++) { var d = p[i][1] - p[i - 1][1]; inc += (f === "delta" || f === "deriv") ? d : d < 0 ? p[i][1] : d; }
            var span = last[0] - first[0] || STEP;
            v = f === "increase" ? inc * (e.args[0].d / span) : f === "delta" ? inc : inc / span;
          }
          return { labels: dropName(r.labels), v: v };
        }).filter(Boolean) };
      }
      var a = e.args[0] ? ev(e.args[0]) : null;
      if (f === "absent") return { vec: a.vec.length ? [] : [{ labels: {}, v: 1 }] };
      if (f === "scalar") return { scalar: a.vec.length === 1 ? a.vec[0].v : NaN };
      if (f === "vector") return { vec: [{ labels: {}, v: a.scalar }] };
      var mapv = function (g) { return { vec: a.vec.map(function (x) { return { labels: dropName(x.labels), v: g(x.v) }; }) }; };
      if (f === "abs") return mapv(Math.abs);
      if (f === "ceil") return mapv(Math.ceil);
      if (f === "floor") return mapv(Math.floor);
      if (f === "round") return mapv(Math.round);
      if (f === "clamp_min") { var mn = ev(e.args[1]).scalar; return mapv(function (v) { return Math.max(v, mn); }); }
      if (f === "clamp_max") { var mx = ev(e.args[1]).scalar; return mapv(function (v) { return Math.min(v, mx); }); }
      throw new Error("function " + f + " is not supported in this simulator");
    }
    function agg(e) {
      var inner = ev(e.e);
      if (!inner.vec) throw new Error("expected instant vector in aggregation " + e.op + "()");
      if (e.op === "topk" || e.op === "bottomk") {
        var n = ev(e.param).scalar;
        var groups0 = {};
        inner.vec.forEach(function (x) { var s = e.g ? sigOf(x.labels, e.g.kw === "by" ? e.g.labels : null, e.g.kw === "without" ? e.g.labels : null) : ""; (groups0[s] = groups0[s] || []).push(x); });
        var res = [];
        Object.keys(groups0).forEach(function (s) { groups0[s].sort(function (a, b) { return e.op === "topk" ? b.v - a.v : a.v - b.v; }); res = res.concat(groups0[s].slice(0, n)); });
        return { vec: res };
      }
      var groups = {};
      inner.vec.forEach(function (x) {
        var lab = {};
        if (e.g && e.g.kw === "by") e.g.labels.forEach(function (l) { if (x.labels[l] != null) lab[l] = x.labels[l]; });
        if (e.g && e.g.kw === "without") Object.keys(x.labels).forEach(function (l) { if (l !== "__name__" && e.g.labels.indexOf(l) < 0) lab[l] = x.labels[l]; });
        var s = sigOf(lab);
        (groups[s] = groups[s] || { labels: lab, vals: [] }).vals.push(x.v);
      });
      return { vec: Object.keys(groups).map(function (s) {
        var g = groups[s], vs = g.vals, v;
        if (e.op === "sum") v = vs.reduce(function (a, b) { return a + b; }, 0);
        if (e.op === "avg") v = vs.reduce(function (a, b) { return a + b; }, 0) / vs.length;
        if (e.op === "max") v = Math.max.apply(null, vs);
        if (e.op === "min") v = Math.min.apply(null, vs);
        if (e.op === "count") v = vs.length;
        return { labels: g.labels, v: v };
      }) };
    }
    function op(o, a, b, bool) {
      switch (o) {
        case "+": return a + b; case "-": return a - b; case "*": return a * b; case "/": return b === 0 ? (a === 0 ? NaN : Infinity) : a / b; case "%": return a % b;
        case ">": return a > b; case "<": return a < b; case ">=": return a >= b; case "<=": return a <= b; case "==": return a === b; case "!=": return a !== b;
      }
      void bool;
    }
    function bin(e) {
      var A = ev(e.a), B = ev(e.b), cmp = /^(==|!=|<|>|<=|>=)$/.test(e.op);
      if (e.op === "and" || e.op === "or" || e.op === "unless") {
        var bs = {}; B.vec.forEach(function (x) { bs[sigOf(x.labels)] = 1; });
        if (e.op === "and") return { vec: A.vec.filter(function (x) { return bs[sigOf(x.labels)]; }) };
        if (e.op === "unless") return { vec: A.vec.filter(function (x) { return !bs[sigOf(x.labels)]; }) };
        var as = {}; A.vec.forEach(function (x) { as[sigOf(x.labels)] = 1; });
        return { vec: A.vec.concat(B.vec.filter(function (x) { return !as[sigOf(x.labels)]; })) };
      }
      if (A.scalar != null && B.scalar != null) { var r = op(e.op, A.scalar, B.scalar); return { scalar: typeof r === "boolean" ? (r ? 1 : 0) : r }; }
      if (A.vec && B.scalar != null) return { vec: A.vec.map(function (x) { var r = op(e.op, x.v, B.scalar); if (cmp) return e.bool ? { labels: dropName(x.labels), v: r ? 1 : 0 } : r ? x : null; return { labels: dropName(x.labels), v: r }; }).filter(Boolean) };
      if (A.scalar != null && B.vec) return { vec: B.vec.map(function (x) { var r = op(e.op, A.scalar, x.v); if (cmp) return e.bool ? { labels: dropName(x.labels), v: r ? 1 : 0 } : r ? x : null; return { labels: dropName(x.labels), v: r }; }).filter(Boolean) };
      var idx = {};
      B.vec.forEach(function (x) { idx[sigOf(x.labels)] = x; });
      return { vec: A.vec.map(function (x) { var m = idx[sigOf(x.labels)]; if (!m) return null; var r = op(e.op, x.v, m.v); if (cmp) return e.bool ? { labels: dropName(x.labels), v: r ? 1 : 0 } : r ? { labels: dropName(x.labels), v: x.v } : null; return { labels: dropName(x.labels), v: r }; }).filter(Boolean) };
    }
    return ev(ast);
  };
  // Returns [{labels, pts:[[t,v]]}] for graphs.
  Metrics.prototype.range = function (src, minutes) {
    var ast = parse(src), out = {}, self = this, span = (minutes || 15) * 60;
    for (var t = Math.max(STEP, this.t - span); t <= this.t; t += STEP) {
      var r = this.query(ast, t);
      var vec = r.vec || [{ labels: {}, v: r.scalar }];
      vec.forEach(function (x) { var k = sigOf(x.labels) || "{}"; (out[k] = out[k] || { labels: x.labels, pts: [] }).pts.push([t, x.v]); });
    }
    void self;
    return Object.keys(out).map(function (k) { return out[k]; });
  };
  DA.promParse = parse;

  /* ---------------------------------------------------- alert rules */
  function parseFor(s) { var m = /^(\d+)([smh])$/.exec(String(s || "0s")); return m ? +m[1] * DUR[m[2]] : 0; }
  Metrics.prototype.loadRules = function () {
    var w = this.w, dir = "/etc/prometheus/rules", rules = [], errors = [];
    (w.fs.exists(dir) ? w.fs.list(dir) : []).filter(function (n) { return /\.ya?ml$/.test(n); }).forEach(function (n) {
      var r = checkRules(w.fs.read(dir + "/" + n), w.metrics);
      if (r.errors.length) errors.push(n + ": " + r.errors[0]); else rules = rules.concat(r.rules);
    });
    return { rules: rules, errors: errors };
  };
  function checkRules(text, metrics) {
    var doc, errors = [], rules = [];
    try { doc = DA.yaml(text); } catch (e) { return { errors: ["yaml: " + e.message], rules: [] }; }
    if (!doc || !Array.isArray(doc.groups)) return { errors: ["groups: field is required and must be a list"], rules: [] };
    doc.groups.forEach(function (g, gi) {
      if (!g || !g.name) errors.push("group " + (gi + 1) + ": groupname must not be empty");
      (g && g.rules || []).forEach(function (r, ri) {
        if (!r.alert && !r.record) { errors.push("group \"" + g.name + "\", rule " + (ri + 1) + ": one of 'record' or 'alert' must be set"); return; }
        if (r.expr == null) { errors.push("group \"" + g.name + "\", rule " + (ri + 1) + ": field 'expr' must be set in rule"); return; }
        try { parse(String(r.expr)); if (metrics) metrics.query(String(r.expr)); } catch (e) { errors.push("group \"" + g.name + "\", rule " + (ri + 1) + ": could not parse expression: " + String(e.message).replace(/^invalid parameter "query": /, "")); return; }
        if (r["for"] && !/^\d+[smh]$/.test(String(r["for"]))) { errors.push("group \"" + g.name + "\", rule " + (ri + 1) + ": invalid 'for' duration \"" + r["for"] + "\" (use e.g. 5m)"); return; }
        rules.push({ name: r.alert || r.record, alert: !!r.alert, expr: String(r.expr), forS: parseFor(r["for"]), labels: r.labels || {}, annotations: r.annotations || {} });
      });
    });
    return { errors: errors, rules: rules };
  }
  DA.promCheckRules = checkRules;
  Metrics.prototype.evalRules = function () {
    var self = this, lr = this.loadRules(), seen = {};
    this.ruleErrors = lr.errors;
    lr.rules.forEach(function (r) {
      if (!r.alert) return;
      var res;
      try { res = self.query(r.expr); } catch (e) { return; }
      var vec = res.vec || (res.scalar ? [{ labels: {}, v: res.scalar }] : []);
      vec.forEach(function (x) {
        var labels = Object.assign({ alertname: r.name }, dropName(x.labels), r.labels);
        var k = key("ALERTS", labels);
        seen[k] = 1;
        var a = self.alerts[k];
        if (!a) a = self.alerts[k] = { labels: labels, since: self.t, state: "pending", value: x.v, rule: r };
        a.value = x.v;
        a.annotations = {};
        Object.keys(r.annotations).forEach(function (n) { a.annotations[n] = String(r.annotations[n]).replace(/\{\{\s*\$value\s*\}\}/g, (+x.v).toFixed(2)).replace(/\{\{\s*\$labels\.(\w+)\s*\}\}/g, function (m, l) { return labels[l] || ""; }); });
        if (a.state === "pending" && self.t - a.since >= r.forS) { a.state = "firing"; a.firedAt = self.t; self.notified.push({ t: self.t, labels: labels, annotations: a.annotations }); self.w.changed("alert"); }
      });
    });
    Object.keys(this.alerts).forEach(function (k) { if (!seen[k]) { if (self.alerts[k].state === "firing") self.w.changed("alert"); delete self.alerts[k]; } });
  };
  Metrics.prototype.firing = function () { var self = this; return Object.keys(this.alerts).map(function (k) { return self.alerts[k]; }).filter(function (a) { return a.state === "firing"; }); };

  /* ---------------------------------------------------- commands */
  function fmtLabels(l) { var ks = Object.keys(l).filter(function (k) { return k !== "__name__"; }); return (l.__name__ || "") + "{" + ks.map(function (k) { return k + '="' + l[k] + '"'; }).join(", ") + "}"; }
  function fmtNum(v) { if (typeof v !== "number") return String(v); if (!isFinite(v)) return v > 0 ? "+Inf" : isNaN(v) ? "NaN" : "-Inf"; if (Math.abs(v) >= 1e6) return v.toExponential(3); return String(+v.toFixed(4)); }
  cmd(["promql", "prom"], function (args, ctx) {
    var w = ctx.world, m = w.metrics, q = args.join(" ").trim();
    if (!q) { ctx.out(["Run a PromQL query against the lab's Prometheus.", "", "Examples:", "  promql up", "  promql 'rate(http_requests_total[5m])'", "  promql 'sum by (status) (rate(http_requests_total[5m]))'", "  promql 'sum(rate(http_requests_total{status=\"500\"}[5m])) / sum(rate(http_requests_total[5m]))'", "  promql 'topk(3, container_cpu_usage_millicores)'"]); return 0; }
    if (m.t < STEP * 3) { var g = 0; while (m.t < STEP * 3 && g++ < 5) w.tick(); }
    var r;
    try { r = m.query(q); }
    catch (e) { ctx.err("Error executing query: invalid parameter \"query\": 1:1: parse error: " + e.message); return 1; }
    if (r.scalar != null) { ctx.out([["scalar  ", "dim"], [fmtNum(r.scalar), "b"]]); return 0; }
    if (!r.vec.length) { ctx.out("Empty query result", "warn"); ctx.out("Hint: check the metric name and label values — try  promql '{__name__=~\".+\"}'  to list everything, or  curl localhost:9100/metrics", "dim"); return 0; }
    var rows = r.vec.slice(0, 40).map(function (x) { return [fmtLabels(x.labels), fmtNum(x.v)]; });
    var wd = Math.max.apply(null, rows.map(function (x) { return x[0].length; }));
    rows.forEach(function (x) { ctx.out([[DA.pad(x[0], wd) + "  ", "info"], [x[1], "b"]]); });
    if (r.vec.length > 40) ctx.out("… " + (r.vec.length - 40) + " more series", "dim");
    w.metrics.lastQuery = q;
    w.changed("metrics");
    return 0;
  }, { help: "run a PromQL query", group: "Monitoring" });
  cmd("promtool", function (args, ctx) {
    var w = ctx.world;
    if (args[0] === "check" && args[1] === "rules") {
      var code = 0;
      args.slice(2).forEach(function (f) {
        var t = w.fs.read(w.abs(f));
        ctx.out("Checking " + f);
        if (t == null) { ctx.err("  FAILED:\nopen " + f + ": no such file or directory"); code = 1; return; }
        var r = checkRules(t, w.metrics);
        if (r.errors.length) { ctx.out("  FAILED:", "err"); r.errors.forEach(function (e) { ctx.out(e, "err"); }); code = 1; return; }
        ctx.out("  SUCCESS: " + r.rules.length + " rules found", "ok");
      });
      return code;
    }
    if (args[0] === "query" && args[1] === "instant") { return DA.commands.promql.fn(args.slice(3), ctx); }
    ctx.err("usage: promtool check rules FILE...");
    return 1;
  }, { help: "validate Prometheus rule files", group: "Monitoring" });
  cmd("amtool", function (args, ctx) {
    var w = ctx.world, m = w.metrics;
    if (args[0] === "alert" || !args.length) {
      var f = m.firing();
      if (m.ruleErrors.length) m.ruleErrors.forEach(function (e) { ctx.out("rule load error: " + e, "err"); });
      if (!f.length) { ctx.out("No alerts firing.", "ok"); var pend = Object.keys(m.alerts).length; if (pend) ctx.out(pend + " alert(s) pending (condition true, waiting for the 'for:' duration)", "warn"); return 0; }
      ctx.out(DA.table([["Alertname", "Starts At", "Summary"]].concat(f.map(function (a) { return [a.labels.alertname, "-" + DA.ago(Math.round((m.t - a.firedAt) / 2 / STEP * 2) + 1), a.annotations.summary || ""]; })), 3).map(function (l, i) { return [[l, i ? "err" : "b"]]; }));
      return 0;
    }
    ctx.err("usage: amtool alert");
    return 1;
  }, { help: "list firing alerts", group: "Monitoring" });

  // node_exporter /metrics endpoint on :9100, Prometheus UI on :9090
  var baseListeners = DA.World.prototype.listeners;
  DA.World.prototype.listeners = function () {
    var out = baseListeners.call(this), w = this;
    if (w.metrics && w.metrics.exporter !== false) out.push({ port: 9100, proc: "node_exporter", pid: 701, addr: "0.0.0.0", serve: function (req) {
      if (req.path !== "/metrics") return { status: 200, body: "<html><a href=\"/metrics\">Metrics</a></html>", type: "text/html" };
      var lines = [];
      var seen = {};
      Object.keys(w.metrics.series).forEach(function (k) {
        var s = w.metrics.series[k];
        if (s.labels.instance !== "devbox:9100" && s.name.indexOf("node_") !== 0) return;
        if (!seen[s.name]) { seen[s.name] = 1; lines.push("# HELP " + s.name + " " + s.name.replace(/_/g, " ")); lines.push("# TYPE " + s.name + " gauge"); }
        lines.push(fmtLabels(s.labels).replace(/^(\w+)\{(.*)\}$/, function (m0, n, l) { return n + "{" + l.replace(/, /g, ",") + "}"; }) + " " + s.samples[s.samples.length - 1][1]);
      });
      return { status: 200, body: lines.join("\n") + "\n", type: "text/plain; version=0.0.4" };
    } });
    if (w.metrics && w.metrics.prometheusUi) out.push({ port: 9090, proc: "prometheus", pid: 702, addr: "0.0.0.0", serve: function (req) {
      var m = /[?&]query=([^&]+)/.exec(req.path);
      if (/^\/api\/v1\/query/.test(req.path) && m) { try { var r = w.metrics.query(decodeURIComponent(m[1].replace(/\+/g, " "))); return { status: 200, type: "application/json", body: JSON.stringify({ status: "success", data: { resultType: r.vec ? "vector" : "scalar", result: r.vec ? r.vec.map(function (x) { return { metric: x.labels, value: [w.metrics.t, String(x.v)] }; }) : [w.metrics.t, String(r.scalar)] } }) }; } catch (e) { return { status: 400, type: "application/json", body: JSON.stringify({ status: "error", errorType: "bad_data", error: e.message }) }; } }
      if (/^\/-\/healthy/.test(req.path)) return { status: 200, body: "Prometheus Server is Healthy.\n" };
      return { status: 200, body: "<html><title>Prometheus Time Series Collection and Processing Server</title></html>", type: "text/html" };
    } });
    return out;
  };

  /* ---------------------------------------------------- Trivy scanner */
  var CVES = [
    { id: "CVE-2024-6387", pkg: "openssh", sev: "CRITICAL", fixed: "9.6p1-3ubuntu13.3", title: "regreSSHion: remote code execution in sshd signal handler", affects: /ubuntu:2[02]\.04|debian:11|nginx:1\.(19|2[0-3])/ },
    { id: "CVE-2023-44487", pkg: "nghttp2", sev: "HIGH", fixed: "1.43.0-1+deb11u1", title: "HTTP/2 Rapid Reset can cause denial of service", affects: /nginx:1\.(19|2[0-4])|node:1[4-8]|httpd:2\.4\.(4|5[0-7])/ },
    { id: "CVE-2023-38545", pkg: "curl", sev: "CRITICAL", fixed: "7.88.1-10+deb12u4", title: "SOCKS5 heap buffer overflow", affects: /ubuntu:2[02]\.04|node:1[4-8]|python:3\.([7-9]|10)|nginx:1\.(19|2[0-3])/ },
    { id: "CVE-2022-37434", pkg: "zlib", sev: "CRITICAL", fixed: "1.2.12-r2", title: "heap-based buffer over-read in inflate", affects: /alpine:3\.(1[0-5])|node:1[4-6]|python:3\.[7-9]|nginx:1\.19/ },
    { id: "CVE-2023-5363", pkg: "openssl", sev: "HIGH", fixed: "3.0.12", title: "incorrect cipher key and IV length processing", affects: /node:1[4-9]|python:3\.(1[01])|ubuntu:22\.04|nginx:1\.(19|2[0-5])/ },
    { id: "CVE-2024-2961", pkg: "glibc", sev: "HIGH", fixed: "2.36-9+deb12u7", title: "iconv() out-of-bounds write", affects: /ubuntu:2[02]\.04|python:3\.(9|1[01])|node:1[6-9]|node:20(?!-alpine)|redis:[67]|postgres:1[3-5]|nginx:1\.(19|2[0-5])/ },
    { id: "CVE-2023-4911", pkg: "glibc", sev: "HIGH", fixed: "2.35-0ubuntu3.4", title: "Looney Tunables: local privilege escalation via GLIBC_TUNABLES", affects: /ubuntu:22\.04|python:3\.(1[01])|node:1[8-9]/ },
    { id: "CVE-2024-45491", pkg: "expat", sev: "MEDIUM", fixed: "2.5.0-1+deb12u1", title: "integer overflow in dtdCopy", affects: /python:3|node:(1\d|20)(?!-alpine)|nginx:1\.(19|2[0-6])|httpd/ },
    { id: "CVE-2023-29491", pkg: "ncurses", sev: "LOW", fixed: "6.4-4", title: "local users can trigger memory corruption", affects: /ubuntu|debian|python:3(?!.*alpine)|node:(?!.*alpine)/ }
  ];
  function trivyScan(image) {
    var ref = String(image || "");
    if (!/:/.test(ref.split("/").pop())) ref += ":latest";
    var bare = ref.replace(/^docker\.io\/(library\/)?/, "");
    var hits = CVES.filter(function (c) { return c.affects.test(bare); });
    if (/:latest$/.test(bare) && !/alpine/.test(bare)) hits = hits.filter(function (c) { return c.sev === "LOW" || c.sev === "MEDIUM"; });
    if (/alpine:3\.(19|2\d)|-alpine/.test(bare) && !/node:1[4-6]/.test(bare)) hits = hits.filter(function (c) { return c.sev === "LOW"; });
    if (/distroless|scratch|chainguard/.test(bare)) hits = [];
    var count = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    hits.forEach(function (c) { count[c.sev]++; });
    var os = /alpine/.test(bare) ? "alpine 3.20.3" : /ubuntu:20/.test(bare) ? "ubuntu 20.04" : /ubuntu/.test(bare) ? "ubuntu 22.04" : "debian 12.7";
    var lines = [bare + " (" + os + ")", new Array(bare.length + os.length + 4).join("="), "Total: " + hits.length + " (LOW: " + count.LOW + ", MEDIUM: " + count.MEDIUM + ", HIGH: " + count.HIGH + ", CRITICAL: " + count.CRITICAL + ")"];
    return { image: bare, hits: hits, count: count, lines: lines, ok: !count.CRITICAL && !count.HIGH };
  }
  DA.trivyScan = trivyScan;
  cmd("trivy", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["--severity", "--exit-code", "-s", "--format", "-f"] }), sub = f._[0];
    if (!sub || sub === "--help") { ctx.out("Usage:\n  trivy image [--severity HIGH,CRITICAL] [--exit-code 1] IMAGE\n  trivy fs [--scanners secret,misconfig] PATH\n  trivy config PATH"); return 0; }
    var sevs = (f.get("--severity") || f.get("-s") || "UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL").split(",");
    var exitCode = +(f.get("--exit-code") || 0);
    if (sub === "image") {
      var img = f._[1];
      if (!img) { ctx.err("FATAL\timage name is required\n  Example: trivy image nginx:1.19"); return 1; }
      var bare = img.replace(/^docker\.io\/(library\/)?/, ""), name = bare.split(":")[0].split("/").pop();
      var known = (w.docker && (w.docker.images[bare] || w.docker.images[bare + ":latest"])) || (DA.dockerCatalog && (DA.dockerCatalog[name] || DA.dockerCatalog[bare.split(":")[0]]));
      if (!known) { ctx.err("FATAL\timage scan error: unable to find the specified image \"" + img + "\" in [\"docker\" \"remote\"]: MANIFEST_UNKNOWN"); return 1; }
      ctx.out("2026-12-11T09:30:00Z\tINFO\tVulnerability scanning is enabled", "dim");
      var local = w.docker && w.docker.images[known && known.name ? known.name + ":" + known.tag : ""] || known;
      var r = trivyScan(local && local.base && !local.catalog ? local.base.replace(/^docker\.io\/(library\/)?/, "") : img);
      ctx.out("2026-12-11T09:30:01Z\tINFO\tDetected OS\tfamily=\"" + (/alpine/.test(r.lines[0]) ? "alpine" : "debian") + "\"", "dim");
      if (local && local.base && !local.catalog) { name = local.base.split(":")[0].split("/").pop(); r.lines[0] = bare + " (built FROM " + r.image + ", " + r.lines[0].replace(/^.*\(/, ""); r.lines[1] = new Array(r.lines[0].length + 1).join("="); r.image = bare; }
      var hits = r.hits.filter(function (c) { return sevs.indexOf(c.sev) >= 0; });
      ctx.out("");
      ctx.out(r.lines[0], "b"); ctx.out(r.lines[1], "dim");
      var cnt = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 }; hits.forEach(function (c) { cnt[c.sev]++; });
      ctx.out("Total: " + hits.length + " (" + sevs.filter(function (s) { return cnt[s] != null; }).map(function (s) { return s + ": " + cnt[s]; }).join(", ") + ")");
      if (hits.length) {
        ctx.out("");
        var tbl = DA.table([["Library", "Vulnerability", "Severity", "Fixed Version", "Title"]].concat(hits.map(function (c) { return [c.pkg, c.id, c.sev, c.fixed, c.title.slice(0, 48)]; })), 2);
        tbl.forEach(function (l, i) { var sev = i ? hits[i - 1].sev : ""; ctx.out([[l, i === 0 ? "b" : sev === "CRITICAL" ? "err b" : sev === "HIGH" ? "err" : sev === "MEDIUM" ? "warn" : "dim"]]); });
        ctx.out("");
        if (r.hits.some(function (c) { return c.sev === "CRITICAL" || c.sev === "HIGH"; })) ctx.out("Hint: newer or smaller base images have far fewer CVEs — try a current tag such as " + name + ":latest or an -alpine variant, then rebuild.", "warn");
      }
      w.security = w.security || { scans: [] };
      w.security.scans.push({ image: bare, critical: cnt.CRITICAL || 0, high: cnt.HIGH || 0 });
      w.changed("security");
      return hits.length && exitCode ? exitCode : 0;
    }
    if (sub === "fs" || sub === "repo") {
      var root = w.abs(f._[1] || "."), findings = [];
      w.fs.walk(root, function (k) { return k === ".git" || k === "node_modules"; }).forEach(function (rel) {
        var t = w.fs.read(root + "/" + rel) || "";
        t.split("\n").forEach(function (l, i) { (DA.secretPatterns || []).forEach(function (sp) { if (sp[0].test(l)) findings.push({ file: rel, line: i + 1, rule: sp[1], text: l.trim().slice(0, 60) }); }); });
      });
      ctx.out("2026-12-11T09:30:00Z\tINFO\tSecret scanning is enabled", "dim");
      if (!findings.length) { ctx.out("\nNo secrets found. ✔", "ok"); return 0; }
      var byF = {}; findings.forEach(function (x) { (byF[x.file] = byF[x.file] || []).push(x); });
      Object.keys(byF).forEach(function (file) {
        var list = byF[file]; ctx.out(""); ctx.out(file + " (secrets)", "b"); ctx.out(new Array(file.length + 11).join("=")); ctx.out("Total: " + list.length + " (CRITICAL: " + list.length + ")");
        list.forEach(function (x) { ctx.out(""); ctx.out([["CRITICAL: ", "err b"], [x.rule + " ", "err"], ["(" + x.file + ":" + x.line + ")", "dim"]]); ctx.out("  " + x.line + " │ " + x.text.replace(/(AKIA[0-9A-Z]{4})[0-9A-Z]{12}|(password\s*[=:]\s*['"]?)[^\s'"]+/i, function (m, a, b) { return a ? a + "************" : b + "********"; }), "dim"); });
      });
      return exitCode && findings.length ? exitCode : 0;
    }
    if (sub === "config") {
      var p = w.abs(f._[1] || "."), issues = [];
      var files = w.fs.get(p) && w.fs.get(p).type === "dir" ? w.fs.walk(p).map(function (r2) { return p + "/" + r2; }) : [p];
      files.forEach(function (fp) {
        var t = w.fs.read(fp) || "", n = fp.split("/").pop();
        if (/Dockerfile/.test(n)) {
          if (!/^\s*USER\s+(?!root)/im.test(t)) issues.push([n, "DS002", "HIGH", "Image user should not be 'root' — add  USER node  (or another non-root user)"]);
          if (/^\s*FROM\s+\S+:latest|^\s*FROM\s+[^:\s]+\s*$/im.test(t)) issues.push([n, "DS001", "MEDIUM", "':latest' tag used — pin a specific version so builds are repeatable"]);
          if (!/HEALTHCHECK/i.test(t)) issues.push([n, "DS026", "LOW", "Add HEALTHCHECK instruction in your Dockerfile"]);
        }
        if (/\.ya?ml$/.test(n) && /kind:\s*(Deployment|Pod)/.test(t)) {
          if (!/runAsNonRoot:\s*true/.test(t)) issues.push([n, "KSV012", "MEDIUM", "Container should set securityContext.runAsNonRoot: true"]);
          if (!/limits:/.test(t)) issues.push([n, "KSV011", "LOW", "CPU/memory limits should be set"]);
          if (/privileged:\s*true/.test(t)) issues.push([n, "KSV017", "HIGH", "Privileged containers can take over the node"]);
        }
        if (/\.tf$/.test(n)) {
          if (/cidr_blocks\s*=\s*\[\s*"0\.0\.0\.0\/0"\s*\]/.test(t) && /from_port\s*=\s*22/.test(t)) issues.push([n, "AVD-AWS-0107", "CRITICAL", "Security group allows SSH (22) from the whole internet"]);
          if (/publicly_accessible\s*=\s*true/.test(t)) issues.push([n, "AVD-AWS-0180", "HIGH", "Database is publicly accessible"]);
        }
      });
      if (!issues.length) { ctx.out("No misconfigurations found. ✔", "ok"); return 0; }
      ctx.out(DA.table([["File", "ID", "Severity", "Message"]].concat(issues), 2).map(function (l, i) { var s = i ? issues[i - 1][2] : ""; return [[l, i === 0 ? "b" : s === "CRITICAL" || s === "HIGH" ? "err" : s === "MEDIUM" ? "warn" : "dim"]]; }));
      w.security = w.security || { scans: [] };
      w.security.config = issues.length;
      return exitCode ? exitCode : 0;
    }
    ctx.err("unknown command \"" + sub + "\" for \"trivy\"");
    return 1;
  }, { help: "scan images, files and configs for problems", group: "DevSecOps" });
})();
