/* Terraform: HCL parser, plan/apply/destroy with state, drift and providers. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;
  var UNKNOWN = { unknown: true };

  /* --------------------------------------------------------- HCL lexer */
  function lex(src, file) {
    var t = [], i = 0, line = 1;
    function push(type, v) { t.push({ type: type, v: v, line: line, file: file }); }
    while (i < src.length) {
      var c = src[i];
      if (c === "\n") { push("nl"); line++; i++; continue; }
      if (/\s/.test(c)) { i++; continue; }
      if (c === "#" || (c === "/" && src[i + 1] === "/")) { while (i < src.length && src[i] !== "\n") i++; continue; }
      if (c === "/" && src[i + 1] === "*") { var e = src.indexOf("*/", i + 2); if (e < 0) throw err("unterminated comment", line, file); line += (src.slice(i, e).match(/\n/g) || []).length; i = e + 2; continue; }
      if (c === '"') {
        var s = "", j = i + 1, depth = 0;
        while (j < src.length) {
          if (src[j] === "\\" && j + 1 < src.length) { var n = src[j + 1]; s += n === "n" ? "\n" : n === "t" ? "\t" : n; j += 2; continue; }
          if (src[j] === "$" && src[j + 1] === "{") { depth++; s += "${"; j += 2; continue; }
          if (src[j] === "}" && depth > 0) { depth--; s += "}"; j++; continue; }
          if (src[j] === '"' && depth === 0) break;
          if (src[j] === "\n" && depth === 0) throw err("Invalid multi-line string: a quoted string must end on the same line it starts — add the closing \"", line, file);
          s += src[j]; j++;
        }
        if (j >= src.length) throw err("Unterminated template string — a closing \" is missing", line, file);
        push("str", s); i = j + 1; continue;
      }
      if (c === "<" && src.slice(i, i + 2) === "<<") {
        var hm = /^<<-?([A-Z]+)\n/.exec(src.slice(i));
        if (hm) { var end = src.indexOf("\n" + hm[1], i + hm[0].length - 1); var endRe = new RegExp("\\n\\s*" + hm[1] + "\\s*(\\n|$)"); var mm = endRe.exec(src.slice(i)); if (!mm) throw err("Unterminated heredoc", line, file); var body = src.slice(i + hm[0].length, i + mm.index + 1); push("str", body.replace(/^\s+/gm, function (x) { return hm[0][2] === "-" ? "" : x; })); line += (src.slice(i, i + mm.index + mm[0].length).match(/\n/g) || []).length; i += mm.index + mm[0].length; push("nl"); void end; continue; }
      }
      var num = /^-?\d+(\.\d+)?/.exec(src.slice(i));
      if (num && !(t.length && t[t.length - 1].type === "id")) { push("num", parseFloat(num[0])); i += num[0].length; continue; }
      var id = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i));
      if (id) { push("id", id[0]); i += id[0].length; continue; }
      var two = src.slice(i, i + 2);
      if (two === "==" || two === "!=" || two === "&&" || two === "||" || two === ">=" || two === "<=" || two === "=>") { push("op", two); i += 2; continue; }
      if ("{}[]()=,.:?!+-*/%<>".indexOf(c) >= 0) { push("op", c); i++; continue; }
      throw err("Invalid character '" + c + "'", line, file);
    }
    push("eof");
    return t;
  }
  function err(msg, line, file) { var e = new Error(msg); e.hcl = true; e.line = line; e.file = file; return e; }

  /* --------------------------------------------------------- parser */
  function parse(src, file) {
    var t = lex(src, file), p = 0;
    function peek(o) { return t[p + (o || 0)]; }
    function next() { return t[p++]; }
    function skipNl() { while (peek().type === "nl") p++; }
    function expect(v) { var x = next(); if (x.v !== v) throw err("Expected '" + v + "' but found '" + (x.v == null ? "end of line" : x.v) + "'", x.line, file); return x; }
    function body(stop) {
      var attrs = {}, blocks = [];
      skipNl();
      while (peek().type !== "eof" && !(peek().type === "op" && peek().v === stop)) {
        var name = next();
        if (name.type !== "id") throw err("Argument or block definition required — found '" + name.v + "'. Every line should look like  name = value  or  block_type \"label\" {", name.line, file);
        if (peek().type === "op" && peek().v === "=") {
          next();
          if (attrs[name.v] !== undefined) throw err("Attribute redefined: the argument \"" + name.v + "\" was already set", name.line, file);
          attrs[name.v] = { expr: expr(), line: name.line };
        } else {
          var labels = [];
          while (peek().type === "str" || peek().type === "id") labels.push(next().v);
          var ob = next();
          if (ob.v !== "{") throw err("Invalid block definition: expected '{' to open the " + name.v + " block (or '=' if this is an argument)", ob.line, file);
          var b = body("}");
          expect("}");
          blocks.push({ type: name.v, labels: labels, attrs: b.attrs, blocks: b.blocks, line: name.line, file: file });
        }
        var nl = peek();
        if (nl.type !== "nl" && !(nl.type === "op" && nl.v === stop) && nl.type !== "eof") throw err("Missing newline after argument — each argument goes on its own line (found '" + nl.v + "')", nl.line, file);
        skipNl();
      }
      return { attrs: attrs, blocks: blocks };
    }
    function expr() {
      var c = binary(0);
      if (peek().type === "op" && peek().v === "?") { next(); var a = expr(); expect(":"); var b = expr(); return { k: "cond", c: c, a: a, b: b }; }
      return c;
    }
    var PREC = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, ">": 4, "<=": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6 };
    function binary(min) {
      var left = unary();
      while (peek().type === "op" && PREC[peek().v] && PREC[peek().v] > min) {
        var op = next().v, right = binary(PREC[op]);
        left = { k: "bin", op: op, a: left, b: right };
      }
      return left;
    }
    function unary() {
      if (peek().type === "op" && (peek().v === "!" || peek().v === "-")) { var op = next().v; return { k: "un", op: op, a: unary() }; }
      return postfix(primary());
    }
    function primary() {
      var x = next();
      if (x.type === "str") return { k: "tpl", s: x.v, line: x.line };
      if (x.type === "num") return { k: "lit", v: x.v };
      if (x.type === "id") {
        if (x.v === "true" || x.v === "false") return { k: "lit", v: x.v === "true" };
        if (x.v === "null") return { k: "lit", v: null };
        if (peek().type === "op" && peek().v === "(") {
          next(); var args = [];
          skipNl();
          while (!(peek().type === "op" && peek().v === ")")) { args.push(expr()); skipNl(); if (peek().v === ",") { next(); skipNl(); } }
          next();
          return { k: "call", f: x.v, args: args, line: x.line };
        }
        return { k: "ref", parts: [x.v], line: x.line };
      }
      if (x.type === "op" && x.v === "[") {
        var items = [];
        skipNl();
        while (!(peek().type === "op" && peek().v === "]")) { items.push(expr()); skipNl(); if (peek().v === ",") { next(); skipNl(); } else if (peek().v !== "]") throw err("Missing item separator: put a comma between list items", peek().line, file); }
        next();
        return { k: "list", items: items };
      }
      if (x.type === "op" && x.v === "{") {
        var obj = [];
        skipNl();
        while (!(peek().type === "op" && peek().v === "}")) {
          var kt = next();
          if (kt.type !== "id" && kt.type !== "str") throw err("Invalid object key", kt.line, file);
          var sep = next();
          if (sep.v !== "=" && sep.v !== ":") throw err("Missing key/value separator: expected '=' after \"" + kt.v + "\"", sep.line, file);
          obj.push([kt.v, expr()]);
          if (peek().v === ",") next();
          skipNl();
        }
        next();
        return { k: "obj", items: obj };
      }
      if (x.type === "op" && x.v === "(") { var e = expr(); expect(")"); return e; }
      throw err("Invalid expression: unexpected '" + (x.v == null ? "end of line" : x.v) + "'", x.line, file);
    }
    function postfix(e) {
      while (true) {
        var n = peek();
        if (n.type === "op" && n.v === "." && e.k === "ref") { next(); var id = next(); if (id.type !== "id" && !(id.type === "op" && id.v === "*")) throw err("Invalid attribute name after '.'", id.line, file); e.parts.push(id.v); continue; }
        if (n.type === "op" && n.v === "[") { next(); var ix = expr(); expect("]"); e = { k: "index", a: e, i: ix }; continue; }
        if (n.type === "op" && n.v === "." && e.k === "index") { next(); var id2 = next(); e = { k: "getattr", a: e, name: id2.v }; continue; }
        return e;
      }
    }
    var b = body(null);
    return b;
  }
  DA.hclParse = parse;

  /* --------------------------------------------------------- evaluation */
  var FUNCS = {
    upper: function (a) { return String(a[0]).toUpperCase(); }, lower: function (a) { return String(a[0]).toLowerCase(); },
    length: function (a) { return a[0] && typeof a[0] === "object" ? Object.keys(a[0]).length : String(a[0]).length; },
    join: function (a) { return (a[1] || []).join(a[0]); }, concat: function (a) { return [].concat.apply([], a); },
    tostring: function (a) { return String(a[0]); }, tonumber: function (a) { return Number(a[0]); },
    format: function (a) { var i = 1; return String(a[0]).replace(/%[sd]/g, function () { return String(a[i++]); }); },
    replace: function (a) { return String(a[0]).split(a[1]).join(a[2]); },
    max: function (a) { return Math.max.apply(null, a); }, min: function (a) { return Math.min.apply(null, a); },
    merge: function (a) { return Object.assign.apply(null, [{}].concat(a)); }, lookup: function (a) { return a[0] && a[1] in a[0] ? a[0][a[1]] : a[2]; },
    element: function (a) { return a[0][a[1] % a[0].length]; }, cidrsubnet: function (a) { var p = String(a[0]).split("/")[0].split("."); p[2] = String(a[2]); return p.join(".") + "/" + (parseInt(String(a[0]).split("/")[1], 10) + a[1]); },
    contains: function (a) { return Array.isArray(a[0]) ? a[0].some(function (x) { return x === a[1]; }) : false; },
    keys: function (a) { return Object.keys(a[0] || {}).sort(); }, values: function (a) { var o = a[0] || {}; return Object.keys(o).sort().map(function (k) { return o[k]; }); },
    coalesce: function (a) { for (var i = 0; i < a.length; i++) if (a[i] != null && a[i] !== "") return a[i]; return null; },
    trimspace: function (a) { return String(a[0]).trim(); }, split: function (a) { return String(a[1]).split(a[0]); }, title: function (a) { return String(a[0]).replace(/\b\w/g, function (c) { return c.toUpperCase(); }); },
    abs: function (a) { return Math.abs(a[0]); }, jsonencode: function (a) { return JSON.stringify(a[0]); }, toset: function (a) { return (a[0] || []).filter(function (x, i, l) { return l.indexOf(x) === i; }); },
    tolist: function (a) { return [].concat(a[0] || []); }, distinct: function (a) { return (a[0] || []).filter(function (x, i, l) { return l.indexOf(x) === i; }); },
    flatten: function (a) { return [].concat.apply([], (a[0] || []).map(function (x) { return Array.isArray(x) ? x : [x]; })); },
    sum: function (a) { return (a[0] || []).reduce(function (s, x) { return s + Number(x); }, 0); }, startswith: function (a) { return String(a[0]).indexOf(a[1]) === 0; }, endswith: function (a) { var s0 = String(a[0]); return s0.slice(-String(a[1]).length) === String(a[1]); },
    can: function () { return true; }, regex: function (a) { var m = new RegExp(a[0]).exec(String(a[1])); if (!m) throw err("Error in function call: pattern did not match"); return m[0]; },
    timestamp: function () { return "2026-12-11T09:30:00Z"; }, uuid: function () { return DA.hex(8) + "-" + DA.hex(4) + "-" + DA.hex(4) + "-" + DA.hex(4) + "-" + DA.hex(12); }
  };
  function Evaluator(env) { this.env = env; }
  Evaluator.prototype.ev = function (e) {
    var self = this;
    switch (e.k) {
      case "lit": return e.v;
      case "tpl":
        if (/^\$\{[^}]*\}$/.test(e.s) && e.s.indexOf("${", 2) < 0) return this.ev(this.sub(e.s.slice(2, -1), e.line));
        var unknown = false;
        var out = e.s.replace(/\$\{([^}]*)\}/g, function (m, inner) { var v = self.ev(self.sub(inner, e.line)); if (v === UNKNOWN) { unknown = true; return ""; } return typeof v === "object" ? JSON.stringify(v) : String(v); });
        return unknown ? UNKNOWN : out;
      case "list": return e.items.map(function (i) { return self.ev(i); });
      case "obj": var o = {}; e.items.forEach(function (kv) { o[kv[0]] = self.ev(kv[1]); }); return o;
      case "ref": return this.env.ref(e.parts, e.line);
      case "index":
        var a = this.ev(e.a), i = this.ev(e.i);
        if (a === UNKNOWN) return UNKNOWN;
        if (a && a.__count) { if (!(i in a.items)) throw err("Invalid index: index " + i + " is out of range (count = " + a.items.length + ")", e.a.line); return a.items[i]; }
        return a == null ? null : a[i];
      case "getattr": var b = this.ev(e.a); return b === UNKNOWN ? UNKNOWN : b == null ? null : b[e.name] === undefined ? UNKNOWN : b[e.name];
      case "call":
        if (e.f === "file") { var t = this.env.file(this.ev(e.args[0])); if (t == null) throw err("Invalid value for \"path\" parameter: no file exists at \"" + this.ev(e.args[0]) + "\"", e.line); return t; }
        if (!FUNCS[e.f]) throw err("Call to unknown function: there is no function named \"" + e.f + "\"", e.line);
        var args = e.args.map(function (x) { return self.ev(x); });
        if (args.some(function (x) { return x === UNKNOWN; })) return UNKNOWN;
        return FUNCS[e.f](args);
      case "cond": var c = this.ev(e.c); return c === UNKNOWN ? UNKNOWN : c ? this.ev(e.a) : this.ev(e.b);
      case "un": var u = this.ev(e.a); return e.op === "!" ? !u : -u;
      case "bin":
        var l = this.ev(e.a), r = this.ev(e.b);
        if (l === UNKNOWN || r === UNKNOWN) return UNKNOWN;
        switch (e.op) { case "+": return l + r; case "-": return l - r; case "*": return l * r; case "/": return l / r; case "%": return l % r; case "==": return l === r; case "!=": return l !== r; case "<": return l < r; case ">": return l > r; case "<=": return l <= r; case ">=": return l >= r; case "&&": return l && r; case "||": return l || r; }
    }
    return null;
  };
  Evaluator.prototype.sub = function (src, line) {
    var b = parse("x = " + src, "expr");
    var e = b.attrs.x.expr;
    (function fix(n) { if (n && typeof n === "object") { if (n.line) n.line = line; Object.keys(n).forEach(function (k) { if (typeof n[k] === "object") fix(n[k]); }); } })(e);
    return e;
  };

  /* --------------------------------------------------------- providers */
  var RES = {
    local_file: { provider: "local", attrs: { filename: { req: true, force: true }, content: { force: true }, file_permission: { force: true } }, computed: ["id"],
      create: function (a, w) { var p = w.fs.norm(a.filename, a.__dir); w.fs.write(p, a.content || ""); return { id: DA.hex(40) }; },
      read: function (st, w) { var p = w.fs.norm(st.filename, st.__dir); var t = w.fs.read(p); if (t == null) return null; if (t !== (st.content || "")) return Object.assign({}, st, { content: t }); return st; },
      destroy: function (st, w) { w.fs.remove(w.fs.norm(st.filename, st.__dir)); } },
    random_pet: { provider: "random", attrs: { length: { force: true }, prefix: { force: true }, separator: { force: true } }, computed: ["id"],
      create: function (a) { var adj = ["happy", "brave", "calm", "eager", "fancy", "gentle", "jolly", "lucky", "proud", "witty"], an = ["otter", "panda", "falcon", "koala", "tiger", "lemur", "whale", "zebra", "heron", "bison"], parts = []; var n = a.length || 2; for (var i = 0; i < n - 1; i++) parts.push(adj[Math.floor(Math.random() * adj.length)]); parts.push(an[Math.floor(Math.random() * an.length)]); return { id: (a.prefix ? a.prefix + (a.separator || "-") : "") + parts.join(a.separator || "-") }; },
      read: function (st) { return st; }, destroy: function () {} },
    random_id: { provider: "random", attrs: { byte_length: { req: true, force: true } }, computed: ["id", "hex"],
      create: function (a) { var h = DA.hex((a.byte_length || 4) * 2); return { id: h, hex: h }; }, read: function (st) { return st; }, destroy: function () {} },
    aws_s3_bucket: { provider: "aws", attrs: { bucket: { force: true }, tags: {}, force_destroy: {} }, computed: ["id", "arn", "region"],
      create: function (a, w) { var name = a.bucket || "terraform-" + DA.hex(20); var r = w.cloud.createBucket(name, a.tags); if (r.error) return { error: "creating S3 Bucket (" + name + "): " + r.error.replace(/^An error occurred /, "") }; return { id: name, bucket: name, arn: "arn:aws:s3:::" + name, region: w.cloud.region || "us-east-1" }; },
      read: function (st, w) { var b = w.cloud.buckets[st.id]; if (!b) return null; return Object.assign({}, st, { tags: Object.keys(b.tags || {}).length ? b.tags : st.tags }); },
      update: function (st, a, w) { var b = w.cloud.buckets[st.id]; if (b) b.tags = a.tags || {}; },
      destroy: function (st, w) { var b = w.cloud.buckets[st.id]; if (b && Object.keys(b.objects).length && !st.force_destroy) return "deleting S3 Bucket (" + st.id + "): BucketNotEmpty: The bucket you tried to delete is not empty\n  Hint: empty it first, or set force_destroy = true"; delete w.cloud.buckets[st.id]; w.changed("cloud"); } },
    aws_s3_object: { provider: "aws", attrs: { bucket: { req: true, force: true }, key: { req: true, force: true }, content: {}, source: {} }, computed: ["id", "etag"],
      create: function (a, w) { var b = w.cloud.buckets[a.bucket]; if (!b) return { error: "uploading S3 Object (" + a.key + "): NoSuchBucket: The specified bucket does not exist" }; b.objects[a.key] = a.content != null ? a.content : (w.fs.read(w.fs.norm(a.source || "", a.__dir)) || ""); w.changed("cloud"); return { id: a.key, etag: DA.hex(32) }; },
      read: function (st, w) { var b = w.cloud.buckets[st.bucket]; return b && b.objects[st.key] != null ? st : null; },
      update: function (st, a, w) { var b = w.cloud.buckets[st.bucket]; if (b) b.objects[st.key] = a.content || ""; },
      destroy: function (st, w) { var b = w.cloud.buckets[st.bucket]; if (b) delete b.objects[st.key]; w.changed("cloud"); } },
    aws_vpc: { provider: "aws", attrs: { cidr_block: { req: true, force: true }, tags: {}, enable_dns_hostnames: {} }, computed: ["id", "arn"],
      create: function (a, w) { if (!/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(a.cidr_block)) return { error: "creating EC2 VPC: InvalidParameterValue: Value (" + a.cidr_block + ") for parameter cidrBlock is invalid" }; var id = "vpc-0" + DA.hex(16); w.cloud.vpcs[id] = { id: id, cidr: a.cidr_block, tags: a.tags || {} }; w.changed("cloud"); return { id: id, arn: "arn:aws:ec2:us-east-1:123456789012:vpc/" + id }; },
      read: function (st, w) { var v = w.cloud.vpcs[st.id]; return v ? Object.assign({}, st, { tags: v.tags }) : null; },
      update: function (st, a, w) { var v = w.cloud.vpcs[st.id]; if (v) v.tags = a.tags || {}; },
      destroy: function (st, w) { var deps = Object.keys(w.cloud.subnets).filter(function (s) { return w.cloud.subnets[s].vpc === st.id; }); if (deps.length) return "deleting EC2 VPC (" + st.id + "): DependencyViolation: The vpc has dependencies and cannot be deleted."; delete w.cloud.vpcs[st.id]; w.changed("cloud"); } },
    aws_subnet: { provider: "aws", attrs: { vpc_id: { req: true, force: true }, cidr_block: { req: true, force: true }, availability_zone: { force: true }, map_public_ip_on_launch: {}, tags: {} }, computed: ["id", "arn"],
      create: function (a, w) { var v = w.cloud.vpcs[a.vpc_id]; if (!v) return { error: "creating EC2 Subnet: InvalidVpcID.NotFound: The vpc ID '" + a.vpc_id + "' does not exist" }; if (v.cidr.split(".").slice(0, 2).join(".") !== String(a.cidr_block).split(".").slice(0, 2).join(".")) return { error: "creating EC2 Subnet: InvalidSubnet.Range: The CIDR '" + a.cidr_block + "' is invalid — it must be inside the VPC range " + v.cidr }; var id = "subnet-0" + DA.hex(16); w.cloud.subnets[id] = { id: id, vpc: a.vpc_id, cidr: a.cidr_block, az: a.availability_zone || "us-east-1a", tags: a.tags || {} }; w.changed("cloud"); return { id: id, arn: "arn:aws:ec2:us-east-1:123456789012:subnet/" + id }; },
      read: function (st, w) { return w.cloud.subnets[st.id] ? st : null; },
      update: function (st, a, w) { var s = w.cloud.subnets[st.id]; if (s) s.tags = a.tags || {}; },
      destroy: function (st, w) { var deps = Object.keys(w.cloud.instances).filter(function (i) { var x = w.cloud.instances[i]; return x.subnet === st.id && x.state !== "terminated"; }); if (deps.length) return "deleting EC2 Subnet (" + st.id + "): DependencyViolation: The subnet has dependencies (instances) and cannot be deleted."; delete w.cloud.subnets[st.id]; w.changed("cloud"); } },
    aws_security_group: { provider: "aws", attrs: { name: { force: true }, description: { force: true }, vpc_id: { force: true }, tags: {} }, blocks: ["ingress", "egress"], computed: ["id", "arn"],
      create: function (a, w) { var id = "sg-0" + DA.hex(16); w.cloud.sgs[id] = { id: id, name: a.name || "terraform-" + DA.hex(8), desc: a.description || "Managed by Terraform", vpc: a.vpc_id || "vpc-0default", ingress: (a.ingress || []).map(function (r) { return { proto: r.protocol || "tcp", port: r.from_port, cidr: (r.cidr_blocks || ["0.0.0.0/0"])[0] }; }) }; w.changed("cloud"); return { id: id, arn: "arn:aws:ec2:us-east-1:123456789012:security-group/" + id }; },
      read: function (st, w) {
        var g = w.cloud.sgs[st.id]; if (!g) return null;
        var sig = function (list) { return list.map(function (r) { return [r.proto || r.protocol || "tcp", +(r.port != null ? r.port : r.from_port), r.cidr || (r.cidr_blocks || ["0.0.0.0/0"])[0]].join("|"); }).sort().join(","); };
        if (sig(g.ingress) === sig(st.ingress || [])) return st;
        return Object.assign({}, st, { ingress: g.ingress.map(function (r) { var same = (st.ingress || []).filter(function (b) { return sig([b]) === sig([r]); })[0]; return same || { from_port: r.port, to_port: r.port, protocol: r.proto, cidr_blocks: [r.cidr] }; }) });
      },
      update: function (st, a, w) { var g = w.cloud.sgs[st.id]; if (g) g.ingress = (a.ingress || []).map(function (r) { return { proto: r.protocol || "tcp", port: r.from_port, cidr: (r.cidr_blocks || ["0.0.0.0/0"])[0] }; }); },
      destroy: function (st, w) { delete w.cloud.sgs[st.id]; w.changed("cloud"); } },
    aws_instance: { provider: "aws", attrs: { ami: { req: true, force: true }, instance_type: { req: true }, subnet_id: { force: true }, vpc_security_group_ids: {}, key_name: { force: true }, tags: {}, user_data: { force: true }, associate_public_ip_address: { force: true } }, computed: ["id", "arn", "public_ip", "private_ip"],
      create: function (a, w) { var r = w.cloud.runInstance({ ami: a.ami, type: a.instance_type, subnet: a.subnet_id, sgs: a.vpc_security_group_ids, tags: a.tags, key: a.key_name }); if (r.error) return { error: "creating EC2 Instance: " + r.error.replace(/^An error occurred /, "") }; r.ok.state = "running"; r.ok.publicIp = "54." + (100 + Math.floor(Math.random() * 120)) + "." + Math.floor(Math.random() * 250) + "." + Math.floor(Math.random() * 250); return { id: r.ok.id, arn: "arn:aws:ec2:us-east-1:123456789012:instance/" + r.ok.id, public_ip: r.ok.publicIp, private_ip: r.ok.privateIp }; },
      read: function (st, w) { var i = w.cloud.instances[st.id]; if (!i || i.state === "terminated" || i.state === "shutting-down") return null; return Object.assign({}, st, { instance_type: i.type, tags: i.tags }); },
      update: function (st, a, w) { var i = w.cloud.instances[st.id]; if (i) { i.type = a.instance_type; i.tags = a.tags || {}; w.changed("cloud"); } },
      destroy: function (st, w) { var i = w.cloud.instances[st.id]; if (i) { i.state = "terminated"; i.publicIp = null; i.since = w.ticks; } w.changed("cloud"); } },
    aws_iam_user: { provider: "aws", attrs: { name: { req: true, force: true }, tags: {} }, computed: ["id", "arn"],
      create: function (a, w) { if (w.cloud.users[a.name]) return { error: "creating IAM User (" + a.name + "): EntityAlreadyExists: User with name " + a.name + " already exists." }; w.cloud.users[a.name] = { name: a.name, policies: [], keys: [] }; w.changed("cloud"); return { id: a.name, arn: "arn:aws:iam::123456789012:user/" + a.name }; },
      read: function (st, w) { return w.cloud.users[st.id] ? st : null; }, update: function () {},
      destroy: function (st, w) { delete w.cloud.users[st.id]; w.changed("cloud"); } },
    aws_iam_user_policy_attachment: { provider: "aws", attrs: { user: { req: true, force: true }, policy_arn: { req: true, force: true } }, computed: ["id"],
      create: function (a, w) { var u = w.cloud.users[a.user]; if (!u) return { error: "attaching policy: NoSuchEntity: The user with name " + a.user + " cannot be found." }; u.policies.push(a.policy_arn); w.changed("cloud"); return { id: a.user + "-" + DA.hex(6) }; },
      read: function (st, w) { var u = w.cloud.users[st.user]; return u && u.policies.indexOf(st.policy_arn) >= 0 ? st : null; },
      destroy: function (st, w) { var u = w.cloud.users[st.user]; if (u) u.policies = u.policies.filter(function (p) { return p !== st.policy_arn; }); w.changed("cloud"); } },
    aws_nat_gateway: { provider: "aws", attrs: { subnet_id: { req: true, force: true }, tags: {} }, computed: ["id"],
      create: function (a, w) { var id = "nat-0" + DA.hex(16); w.cloud.nats[id] = { subnet: a.subnet_id }; w.changed("cloud"); return { id: id }; },
      read: function (st, w) { return w.cloud.nats[st.id] ? st : null; }, update: function () {},
      destroy: function (st, w) { delete w.cloud.nats[st.id]; w.changed("cloud"); } },
    aws_db_instance: { provider: "aws", attrs: { identifier: { req: true, force: true }, engine: { req: true, force: true }, instance_class: { req: true }, allocated_storage: {}, username: { force: true }, password: {}, skip_final_snapshot: {}, publicly_accessible: {} }, computed: ["id", "endpoint"],
      create: function (a, w) { w.cloud.dbs[a.identifier] = { engine: a.engine, class: a.instance_class, public: !!a.publicly_accessible }; w.changed("cloud"); return { id: a.identifier, endpoint: a.identifier + ".abc123.us-east-1.rds.amazonaws.com:5432" }; },
      read: function (st, w) { var d = w.cloud.dbs[st.id]; return d ? Object.assign({}, st, { instance_class: d.class }) : null; },
      update: function (st, a, w) { var d = w.cloud.dbs[st.id]; if (d) d.class = a.instance_class; w.changed("cloud"); },
      destroy: function (st, w) { if (!st.skip_final_snapshot) return "deleting RDS DB Instance (" + st.id + "): final_snapshot_identifier is required when skip_final_snapshot is false"; delete w.cloud.dbs[st.id]; w.changed("cloud"); } }
  };
  DA.tfResources = RES;
  var PROVIDERS = { aws: "hashicorp/aws", local: "hashicorp/local", random: "hashicorp/random" };
  var PROV_VER = { aws: "5.80.0", local: "2.5.2", random: "3.6.3" };

  /* --------------------------------------------------------- config load */
  function loadConfig(w, dir) {
    var files = w.fs.list(dir).filter(function (n) { return /\.tf$/.test(n); });
    var cfg = { files: files, vars: {}, locals: {}, resources: [], outputs: {}, providers: {}, required: {}, errors: [], warnings: [] };
    if (!files.length) return cfg;
    files.forEach(function (f) {
      var b;
      try { b = parse(w.fs.read(dir + "/" + f), f); }
      catch (e) { cfg.errors.push(e); return; }
      b.blocks.forEach(function (blk) {
        var L = blk.labels;
        if (blk.type === "resource") {
          if (L.length !== 2) { cfg.errors.push(err("Missing name for resource: a resource block needs two labels, e.g.  resource \"aws_s3_bucket\" \"site\"", blk.line, f)); return; }
          if (cfg.resources.some(function (r) { return r.type === L[0] && r.name === L[1]; })) { cfg.errors.push(err("Duplicate resource \"" + L[0] + "\" configuration: a " + L[0] + " resource named \"" + L[1] + "\" was already declared", blk.line, f)); return; }
          if (!RES[L[0]]) { cfg.errors.push(err("Invalid resource type: the provider does not support resource type \"" + L[0] + "\"" + suggest(L[0]), blk.line, f)); return; }
          cfg.resources.push({ type: L[0], name: L[1], blk: blk });
        } else if (blk.type === "variable") cfg.vars[L[0]] = blk;
        else if (blk.type === "output") cfg.outputs[L[0]] = blk;
        else if (blk.type === "locals") Object.keys(blk.attrs).forEach(function (k) { cfg.locals[k] = blk.attrs[k]; });
        else if (blk.type === "provider") cfg.providers[L[0]] = blk;
        else if (blk.type === "terraform") {
          blk.blocks.forEach(function (rp) { if (rp.type === "required_providers") Object.keys(rp.attrs).forEach(function (k) { cfg.required[k] = rp.attrs[k]; }); });
        } else if (blk.type === "data" || blk.type === "module") cfg.warnings.push(blk.type + " blocks are not simulated in this lab (line " + blk.line + ")");
        else cfg.errors.push(err("Unsupported block type: blocks of type \"" + blk.type + "\" are not expected here", blk.line, f));
      });
    });
    return cfg;
  }
  function suggest(t) {
    var names = Object.keys(RES), best = null, bd = 99;
    names.forEach(function (n) { var d = lev(n, t); if (d < bd) { bd = d; best = n; } });
    return best && bd <= 4 ? ". Did you mean \"" + best + "\"?" : "";
  }
  function lev(a, b) { var m = [], i, j; for (i = 0; i <= b.length; i++) m[i] = [i]; for (j = 0; j <= a.length; j++) m[0][j] = j; for (i = 1; i <= b.length; i++) for (j = 1; j <= a.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (b[i - 1] === a[j - 1] ? 0 : 1)); return m[b.length][a.length]; }
  function neededProviders(cfg) {
    var p = {};
    cfg.resources.forEach(function (r) { p[RES[r.type].provider] = 1; });
    Object.keys(cfg.providers).forEach(function (k) { p[k] = 1; });
    Object.keys(cfg.required).forEach(function (k) { p[k] = 1; });
    return Object.keys(p).sort();
  }

  function readState(w, dir) {
    var t = w.fs.read(dir + "/terraform.tfstate");
    if (!t) return { version: 4, serial: 0, resources: [], outputs: {} };
    try { return JSON.parse(t); } catch (e) { return { version: 4, serial: 0, resources: [], outputs: {}, corrupt: true }; }
  }
  function writeState(w, dir, st) {
    st.serial = (st.serial || 0) + 1;
    st.terraform_version = "1.9.8";
    var old = w.fs.read(dir + "/terraform.tfstate");
    if (old) w.fs.write(dir + "/terraform.tfstate.backup", old);
    w.fs.write(dir + "/terraform.tfstate", JSON.stringify(st, null, 2) + "\n");
  }
  function addr(r) { return r.type + "." + r.name + (r.index != null ? "[" + r.index + "]" : ""); }

  /* Evaluate desired instances in dependency order. */
  function evaluate(w, dir, cfg, state, opts) {
    var varVals = {}, errors = [];
    var tfvars = w.fs.read(dir + "/terraform.tfvars");
    var fileVals = {};
    if (tfvars) { try { var tb = parse(tfvars, "terraform.tfvars"); var ev0 = new Evaluator({ ref: function () { return null; }, file: function () { return null; } }); Object.keys(tb.attrs).forEach(function (k) { fileVals[k] = ev0.ev(tb.attrs[k].expr); }); } catch (e) { errors.push(e); } }
    Object.keys(cfg.vars).forEach(function (k) {
      var blk = cfg.vars[k], v;
      if (opts.vars && k in opts.vars) v = coerce(opts.vars[k]);
      else if (k in fileVals) v = fileVals[k];
      else if (w.env["TF_VAR_" + k] != null) v = coerce(w.env["TF_VAR_" + k]);
      else if (blk.attrs["default"]) v = new Evaluator({ ref: function () { return null; }, file: function () { return null; } }).ev(blk.attrs["default"].expr);
      else { errors.push(err("No value for required variable: the root module input variable \"" + k + "\" is not set and has no default value.\n  Hint: add  default = ...  to the variable, pass  -var '" + k + "=value', or create terraform.tfvars", blk.line, blk.file)); v = null; }
      var vb = (blk.blocks || []).filter(function (x) { return x.type === "validation"; })[0];
      if (vb && v != null) {
        var cond = true;
        try { cond = new Evaluator({ ref: function (parts) { return parts[0] === "var" && parts[1] === k ? v : null; }, file: function () { return null; } }).ev(vb.attrs.condition.expr); }
        catch (e) { errors.push(e); }
        if (!cond) errors.push(err("Invalid value for variable \"" + k + "\": " + new Evaluator({ ref: function () { return null; }, file: function () { return null; } }).ev(vb.attrs.error_message.expr), blk.line, blk.file));
      }
      varVals[k] = v;
    });
    function coerce(s) { return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s === "true" ? true : s === "false" ? false : s; }
    var values = {}, localVals = {}, resolving = {};
    var desired = {};
    var env = {
      ref: function (parts, line) {
        if (parts[0] === "var") { if (!(parts[1] in cfg.vars)) throw err("Reference to undeclared input variable: an input variable with the name \"" + parts[1] + "\" has not been declared. Add a  variable \"" + parts[1] + "\" {}  block", line); return varVals[parts[1]]; }
        if (parts[0] === "local") { if (!(parts[1] in cfg.locals)) throw err("Reference to undeclared local value \"" + parts[1] + "\"", line); if (!(parts[1] in localVals)) localVals[parts[1]] = ev.ev(cfg.locals[parts[1]].expr); return localVals[parts[1]]; }
        if (parts[0] === "path" && parts[1] === "module") return ".";
        if (parts[0] === "count" && parts[1] === "index") return env.countIndex;
        var r = cfg.resources.filter(function (x) { return x.type === parts[0] && x.name === parts[1]; })[0];
        if (!r) {
          if (RES[parts[0]] || /^aws_|^local_|^random_/.test(parts[0])) throw err("Reference to undeclared resource: a managed resource \"" + parts[0] + "\" \"" + parts[1] + "\" has not been declared in the root module", line);
          throw err("Invalid reference: \"" + parts.join(".") + "\" — a reference must start with var., local., or a resource type", line);
        }
        var k2 = parts[0] + "." + parts[1];
        if (resolving[k2]) throw err("Cycle: " + k2 + " depends on itself", line);
        if (!values[k2]) { resolving[k2] = 1; resolveRes(r); delete resolving[k2]; }
        var v = values[k2];
        if (v.__count) { if (parts.length > 2 && parts[2] !== "*") throw err("Missing resource instance key: because " + k2 + " has \"count\" set, its attributes must be accessed on specific instances, e.g. " + k2 + "[0]." + parts[2], line); if (parts[2] === "*") return v.items.map(function (it) { return it[parts[3]]; }); return v; }
        if (parts.length > 2) { var a = v[parts[2]]; if (a === undefined) { if (RES[parts[0]].computed.indexOf(parts[2]) >= 0 || parts[2] in RES[parts[0]].attrs) return UNKNOWN; throw err("Unsupported attribute: this object has no argument, nested block, or exported attribute named \"" + parts[2] + "\"", line); } return a; }
        return v;
      },
      file: function (p) { return w.fs.read(w.fs.norm(p, dir)); }
    };
    var ev = new Evaluator(env);
    function attrsOf(r) {
      var blk = r.blk, spec = RES[r.type], out = { __dir: dir };
      Object.keys(blk.attrs).forEach(function (k) {
        if (k === "count" || k === "depends_on" || k === "provider" || k === "lifecycle") return;
        if (!(k in spec.attrs)) throw err("Unsupported argument: an argument named \"" + k + "\" is not expected here" + (lev(k, Object.keys(spec.attrs).sort(function (a, b) { return lev(a, k) - lev(b, k); })[0]) <= 3 ? ". Did you mean \"" + Object.keys(spec.attrs).sort(function (a, b) { return lev(a, k) - lev(b, k); })[0] + "\"?" : ""), blk.attrs[k].line, blk.file);
        out[k] = ev.ev(blk.attrs[k].expr);
      });
      (spec.blocks || []).forEach(function (bt) {
        var bs = blk.blocks.filter(function (x) { return x.type === bt; });
        if (bs.length) out[bt] = bs.map(function (b) { var o = {}; Object.keys(b.attrs).forEach(function (k) { o[k] = ev.ev(b.attrs[k].expr); }); return o; });
      });
      blk.blocks.forEach(function (b) { if (b.type !== "lifecycle" && (spec.blocks || []).indexOf(b.type) < 0) throw err("Unsupported block type: blocks of type \"" + b.type + "\" are not expected here", b.line, blk.file); });
      Object.keys(spec.attrs).forEach(function (k) { if (spec.attrs[k].req && out[k] === undefined) throw err("Missing required argument: the argument \"" + k + "\" is required, but no definition was found", blk.line, blk.file); });
      var lc = blk.blocks.filter(function (b) { return b.type === "lifecycle"; })[0];
      if (lc && lc.attrs.prevent_destroy) out.__prevent = ev.ev(lc.attrs.prevent_destroy.expr);
      return out;
    }
    function resolveRes(r) {
      var k2 = r.type + "." + r.name;
      var cnt = r.blk.attrs.count ? ev.ev(r.blk.attrs.count.expr) : null;
      function withState(a, idx) {
        var sa = addr({ type: r.type, name: r.name, index: idx }), st = findState(state, sa);
        var merged = Object.assign({}, a);
        RES[r.type].computed.forEach(function (c) {
          if (merged[c] !== undefined) return;
          var forced = st && Object.keys(RES[r.type].attrs).some(function (k) { return RES[r.type].attrs[k].force && a[k] !== undefined && a[k] !== UNKNOWN && JSON.stringify(a[k]) !== JSON.stringify(st.attributes[k]); });
          merged[c] = st && !forced ? st.attributes[c] : UNKNOWN;
        });
        if (r.type === "aws_s3_bucket" && merged.bucket === undefined) merged.bucket = st ? st.attributes.bucket : UNKNOWN;
        return merged;
      }
      if (cnt != null) {
        var items = [];
        for (var i = 0; i < cnt; i++) { env.countIndex = i; var a = attrsOf(r); items.push(withState(a, i)); desired[addr({ type: r.type, name: r.name, index: i })] = { r: r, index: i, attrs: a }; }
        env.countIndex = undefined;
        values[k2] = { __count: true, items: items };
      } else {
        var a2 = attrsOf(r);
        desired[addr(r)] = { r: r, index: null, attrs: a2 };
        values[k2] = withState(a2, null);
      }
    }
    cfg.resources.forEach(function (r) {
      try { if (!values[r.type + "." + r.name]) resolveRes(r); }
      catch (e) { if (!e.file) e.file = r.blk.file; errors.push(e); }
    });
    var outputs = {};
    Object.keys(cfg.outputs).forEach(function (k) {
      try { var blk = cfg.outputs[k]; if (!blk.attrs.value) throw err("Missing required argument \"value\" in output \"" + k + "\"", blk.line, blk.file); outputs[k] = { value: ev.ev(blk.attrs.value.expr), sensitive: blk.attrs.sensitive ? ev.ev(blk.attrs.sensitive.expr) : false }; }
      catch (e) { if (!e.file) e.file = cfg.outputs[k].file; errors.push(e); }
    });
    return { desired: desired, errors: errors, outputs: outputs, deps: depGraph(cfg) };
  }
  function depGraph(cfg) {
    var g = {};
    cfg.resources.forEach(function (r) {
      var refs = {};
      (function scan(o) { if (!o || typeof o !== "object") return; if (o.k === "ref" && o.parts.length >= 2) refs[o.parts[0] + "." + o.parts[1]] = 1; if (o.k === "tpl") { var re = /\$\{([a-z0-9_]+)\.([a-z0-9_-]+)/g, m; while ((m = re.exec(o.s))) refs[m[1] + "." + m[2]] = 1; } Object.keys(o).forEach(function (k) { if (typeof o[k] === "object") scan(o[k]); }); })(r.blk);
      g[r.type + "." + r.name] = Object.keys(refs).filter(function (x) { return x !== r.type + "." + r.name && cfg.resources.some(function (q) { return q.type + "." + q.name === x; }); });
    });
    return g;
  }
  function findState(st, a) {
    for (var i = 0; i < st.resources.length; i++) { var r = st.resources[i]; if (addr({ type: r.type, name: r.name, index: r.index }) === a) return r; }
    return null;
  }
  function same(a, b) { return JSON.stringify(norm0(a)) === JSON.stringify(norm0(b)); }
  function norm0(v) { if (v === undefined || v === "") return null; if (v && typeof v === "object" && !Object.keys(v).length) return null; return v; }
  function base(a) { return a.replace(/\[\d+\]$/, ""); }

  function computePlan(w, dir, cfg, state, opts) {
    var e = evaluate(w, dir, cfg, state, opts);
    if (e.errors.length) return { errors: e.errors };
    var actions = [], drift = [];
    // Refresh: compare state with the real world.
    if (!opts.noRefresh) state.resources.forEach(function (sr) {
      var spec = RES[sr.type];
      if (!spec) return;
      var real = spec.read(Object.assign({ __dir: dir }, sr.attributes), w);
      var a = addr({ type: sr.type, name: sr.name, index: sr.index });
      if (!real) { drift.push({ addr: a, deleted: true }); sr.__gone = true; }
      else {
        var changed = Object.keys(real).filter(function (k) { return k !== "__dir" && !same(real[k], sr.attributes[k]); });
        if (changed.length) { drift.push({ addr: a, changed: changed, before: sr.attributes, after: real }); sr.attributes = Object.assign({}, sr.attributes, real); delete sr.attributes.__dir; }
      }
    });
    var desired = e.desired;
    Object.keys(desired).forEach(function (a) {
      var d = desired[a], st = findState(state, a), spec = RES[d.r.type];
      if (!st || st.__gone) { actions.push({ addr: a, action: "create", type: d.r.type, name: d.r.name, index: d.index, after: d.attrs }); return; }
      var diffs = [], force = false;
      Object.keys(spec.attrs).concat(spec.blocks || []).forEach(function (k) {
        var nv = d.attrs[k], ov = st.attributes[k];
        if (nv === undefined && k === "bucket") return;
        if (!same(nv, ov)) {
          diffs.push({ k: k, from: ov, to: nv, force: !!(spec.attrs[k] && spec.attrs[k].force) });
          if (spec.attrs[k] && spec.attrs[k].force) force = true;
        }
      });
      if (!diffs.length) return;
      actions.push({ addr: a, action: force ? "replace" : "update", type: d.r.type, name: d.r.name, index: d.index, before: st.attributes, after: d.attrs, diffs: diffs, prevent: d.attrs.__prevent });
    });
    state.resources.forEach(function (sr) {
      var a = addr({ type: sr.type, name: sr.name, index: sr.index });
      if (!desired[a] && !sr.__gone) actions.push({ addr: a, action: "destroy", type: sr.type, name: sr.name, index: sr.index, before: sr.attributes, prevent: false });
      if (!desired[a] && sr.__gone) actions.push({ addr: a, action: "forget", type: sr.type, name: sr.name, index: sr.index });
    });
    if (opts.destroy) {
      actions = state.resources.filter(function (sr) { return !sr.__gone; }).map(function (sr) { var a0 = addr({ type: sr.type, name: sr.name, index: sr.index }); return { addr: a0, action: "destroy", type: sr.type, name: sr.name, index: sr.index, before: sr.attributes, prevent: desired[a0] ? desired[a0].attrs.__prevent : false }; });
    }
    if (opts.targets && opts.targets.length) actions = actions.filter(function (x) { return opts.targets.some(function (t) { return x.addr === t || base(x.addr) === t; }); });
    var blocked = actions.filter(function (x) { return (x.action === "destroy" || x.action === "replace") && x.prevent; })[0];
    if (blocked) return { errors: [err("Instance cannot be destroyed: resource " + blocked.addr + " has lifecycle.prevent_destroy set, but the plan calls for this resource to be destroyed. To avoid this error and continue with the plan, either disable lifecycle.prevent_destroy or reduce the scope of the plan using the -target flag.", 0, "")] };
    var outChanges = {};
    Object.keys(e.outputs).forEach(function (k) { var old = (state.outputs || {})[k]; if (!old || (e.outputs[k].value !== UNKNOWN && !same(old.value, e.outputs[k].value)) || (e.outputs[k].value === UNKNOWN && actions.length)) outChanges[k] = e.outputs[k]; });
    return { actions: actions, drift: drift, outputs: e.outputs, outChanges: outChanges, deps: e.deps, desired: desired };
  }

  /* --------------------------------------------------------- printing */
  function fmtVal(v) {
    if (v === UNKNOWN) return "(known after apply)";
    if (v === undefined || v === null) return "null";
    if (typeof v === "string") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(fmtVal).join(", ") + "]";
    if (typeof v === "object") return "{ " + Object.keys(v).map(function (k) { return k + " = " + fmtVal(v[k]); }).join(", ") + " }";
    return String(v);
  }
  function printPlan(ctx, plan, destroyMode) {
    if (plan.drift.length && !destroyMode) {
      ctx.out("");
      ctx.out("Note: Objects have changed outside of Terraform", "b");
      ctx.out("");
      ctx.out("Terraform detected the following changes made outside of Terraform since the last \"terraform apply\":");
      plan.drift.forEach(function (d) {
        ctx.out("");
        if (d.deleted) ctx.out([["  # " + d.addr + " has been deleted", "b"]]);
        else { ctx.out([["  # " + d.addr + " has changed", "b"]]); d.changed.forEach(function (k) { ctx.out([["      ~ ", "chg"], [k + " = " + fmtVal(d.before[k]) + " -> " + fmtVal(d.after[k]), ""]]); }); }
      });
      ctx.out("");
      ctx.out("Unless you have made equivalent changes to your configuration, or ignored the relevant attributes using ignore_changes, the following plan may include actions to undo or respond to these changes.", "dim");
      ctx.out("\n─────────────────────────────────────────────────────────────────────────────", "dim");
    }
    var acts = plan.actions.filter(function (a) { return a.action !== "forget"; });
    if (!acts.length && Object.keys(plan.outChanges || {}).length && !destroyMode) {
      ctx.out("");
      ctx.out("Changes to Outputs:", "b");
      Object.keys(plan.outChanges).forEach(function (k) { var o = plan.outChanges[k]; ctx.out([["  + ", "add"], [k + " = " + (o.sensitive ? "(sensitive value)" : fmtVal(o.value)), ""]]); });
      ctx.out("");
      ctx.out("You can apply this plan to save these new output values to the Terraform state, without changing any real infrastructure.");
      return "outputs";
    }
    if (!acts.length) {
      ctx.out("");
      ctx.out("No changes. Your infrastructure matches the configuration.", "ok b");
      ctx.out("");
      ctx.out("Terraform has compared your real infrastructure against your configuration and found no differences, so no changes are needed.");
      return false;
    }
    ctx.out("");
    ctx.out("Terraform used the selected providers to generate the following execution plan. Resource actions are indicated with the following symbols:");
    var syms = {};
    acts.forEach(function (a) { syms[a.action] = 1; });
    if (syms.create) ctx.out([["  + ", "add"], ["create", ""]]);
    if (syms.update) ctx.out([["  ~ ", "chg"], ["update in-place", ""]]);
    if (syms.destroy) ctx.out([["  - ", "del"], ["destroy", ""]]);
    if (syms.replace) ctx.out([["-/+ ", "chg"], ["destroy and then create replacement", ""]]);
    ctx.out("");
    ctx.out("Terraform will perform the following actions:");
    acts.forEach(function (a) {
      ctx.out("");
      var verb = { create: "will be created", update: "will be updated in-place", destroy: "will be destroyed", replace: "must be replaced" }[a.action];
      ctx.out([["  # " + a.addr + " " + verb, "b"]]);
      var sym = { create: ["  + ", "add"], update: ["  ~ ", "chg"], destroy: ["  - ", "del"], replace: ["-/+ ", "chg"] }[a.action];
      ctx.out([[sym[0], sym[1]], ["resource \"" + a.type + "\" \"" + a.name + "\" {", ""]]);
      var spec = RES[a.type], keys;
      if (a.action === "create") {
        keys = Object.keys(a.after).filter(function (k) { return k.indexOf("__") !== 0; }).concat(spec.computed.filter(function (c) { return a.after[c] === undefined; })).sort();
        var wdt = Math.max.apply(null, keys.map(function (k) { return k.length; }));
        keys.forEach(function (k) { ctx.out([["      + ", "add"], [DA.pad(k, wdt) + " = " + fmtVal(a.after[k] === undefined ? UNKNOWN : a.after[k]), ""]]); });
      } else if (a.action === "destroy") {
        keys = Object.keys(a.before).filter(function (k) { return k.indexOf("__") !== 0; }).sort();
        var wd = Math.max.apply(null, keys.map(function (k) { return k.length; }).concat([1]));
        keys.forEach(function (k) { ctx.out([["      - ", "del"], [DA.pad(k, wd) + " = " + fmtVal(a.before[k]) + " -> null", "dim"]]); });
      } else {
        a.diffs.forEach(function (d) { ctx.out([["      ~ ", "chg"], [d.k + " = " + fmtVal(d.from) + " -> " + fmtVal(d.to), ""], [d.force ? " # forces replacement" : "", "err"]]); });
        if (a.action === "replace") spec.computed.forEach(function (c) { ctx.out([["      ~ ", "chg"], [c + " = " + fmtVal(a.before[c]) + " -> (known after apply)", "dim"]]); });
        var same = Object.keys(a.before).filter(function (k) { return k.indexOf("__") !== 0 && !a.diffs.some(function (d) { return d.k === k; }); }).length;
        if (same) ctx.out("        # (" + same + " unchanged attributes hidden)", "dim");
      }
      ctx.out("    }");
    });
    var add = acts.filter(function (a) { return a.action === "create" || a.action === "replace"; }).length, chg = acts.filter(function (a) { return a.action === "update"; }).length, del = acts.filter(function (a) { return a.action === "destroy" || a.action === "replace"; }).length;
    ctx.out("");
    ctx.out([["Plan: ", "b"], [add + " to add, " + chg + " to change, " + del + " to destroy.", "b"]]);
    if (Object.keys(plan.outChanges || {}).length && !destroyMode) {
      ctx.out("\nChanges to Outputs:");
      Object.keys(plan.outChanges).forEach(function (k) { var o = plan.outChanges[k]; ctx.out([["  + ", "add"], [k + " = " + (o.sensitive ? "(sensitive value)" : fmtVal(o.value)), ""]]); });
    }
    return true;
  }
  function printErrors(ctx, errors) {
    errors.forEach(function (e) {
      ctx.err("");
      ctx.err("Error: " + e.message.split("\n")[0]);
      if (e.line) ctx.err("\n  on " + (e.file || "main.tf") + " line " + e.line + ":");
      var rest = e.message.split("\n").slice(1).join("\n");
      if (rest) ctx.err(rest);
    });
  }

  function execute(w, dir, plan, state, ctx) {
    var acts = plan.actions.slice(), done = {}, failed = null, counts = { add: 0, change: 0, destroy: 0 };
    // Objects deleted outside Terraform leave state now; creates will re-add them.
    state.resources = state.resources.filter(function (sr) { return !sr.__gone; });
    var deps = plan.deps || {};
    function depsOf(a) { return (deps[base(a)] || []); }
    // destroys in reverse dependency order
    var destroys = acts.filter(function (a) { return a.action === "destroy" || a.action === "replace"; });
    // Destroy dependents first: pick an item nothing else remaining depends on.
    var ordered = [], left = destroys.slice();
    while (left.length) {
      var k = left.findIndex(function (x) { return !left.some(function (o) { return o !== x && base(o.addr) !== base(x.addr) && depsOf(o.addr).indexOf(base(x.addr)) >= 0; }); });
      ordered.push(left.splice(k < 0 ? 0 : k, 1)[0]);
    }
    destroys = ordered;
    for (var i = 0; i < destroys.length && !failed; i++) {
      var a = destroys[i];
      ctx.out(a.addr + ": Destroying... [id=" + a.before.id + "]", "b");
      var e = RES[a.type].destroy(Object.assign({ __dir: dir }, a.before), w);
      if (e) { failed = { addr: a.addr, msg: e }; break; }
      state.resources = state.resources.filter(function (sr) { return addr({ type: sr.type, name: sr.name, index: sr.index }) !== a.addr; });
      ctx.out(a.addr + ": Destruction complete after 1s", "b");
      if (a.action === "destroy") counts.destroy++;
    }
    var creates = acts.filter(function (a) { return a.action === "create" || a.action === "replace" || a.action === "update"; });
    var guard = 0;
    while (creates.length && !failed && guard++ < 100) {
      var idx = creates.findIndex(function (a) { return depsOf(a.addr).every(function (d) { return !creates.some(function (c) { return base(c.addr) === d; }); }); });
      if (idx < 0) idx = 0;
      var c = creates.splice(idx, 1)[0];
      // re-evaluate now that dependencies exist
      var cfg = loadConfig(w, dir), ev2 = evaluate(w, dir, cfg, state, ctx.tfOpts || {});
      var dsr = ev2.desired[c.addr];
      var attrs = dsr ? dsr.attrs : c.after;
      var unknown = Object.keys(attrs).filter(function (k) { return attrs[k] === UNKNOWN; });
      if (unknown.length) { failed = { addr: c.addr, msg: "Invalid reference: " + unknown[0] + " is not known yet" }; break; }
      if (c.action === "update") {
        ctx.out(c.addr + ": Modifying... [id=" + c.before.id + "]", "b");
        RES[c.type].update(Object.assign({ __dir: dir }, c.before), attrs, w);
        var sr2 = findState(state, c.addr);
        sr2.attributes = Object.assign({}, sr2.attributes, clean(attrs));
        ctx.out(c.addr + ": Modifications complete after 1s [id=" + c.before.id + "]", "b");
        counts.change++;
        continue;
      }
      ctx.out(c.addr + ": Creating...", "b");
      var res = RES[c.type].create(attrs, w);
      if (res.error) { failed = { addr: c.addr, msg: res.error }; break; }
      var full = Object.assign(clean(attrs), res);
      state.resources.push({ mode: "managed", type: c.type, name: c.name, index: c.index, provider: "provider[\"registry.terraform.io/" + PROVIDERS[RES[c.type].provider] + "\"]", attributes: full, prevent: attrs.__prevent || undefined });
      ctx.out(c.addr + ": Creation complete after " + (c.type === "aws_instance" ? "12s" : c.type === "aws_db_instance" ? "4m2s" : "1s") + " [id=" + res.id + "]", "b");
      counts.add++;
    }
    var cfg2 = loadConfig(w, dir), ev3 = evaluate(w, dir, cfg2, state, ctx.tfOpts || {});
    state.outputs = {};
    Object.keys(ev3.outputs).forEach(function (k) { state.outputs[k] = { value: ev3.outputs[k].value === UNKNOWN ? null : ev3.outputs[k].value, sensitive: !!ev3.outputs[k].sensitive }; });
    writeState(w, dir, state);
    w.changed("cloud");
    if (failed) {
      ctx.out("\nError: " + failed.msg.split("\n")[0] + "\n\n  with " + failed.addr + (failed.msg.split("\n").slice(1).length ? "\n\n" + failed.msg.split("\n").slice(1).join("\n") : ""), "err");
      ctx.out("\nResources that were created before the error are saved in the state. Fix the problem and run terraform apply again.", "warn");
      return 1;
    }
    ctx.out("");
    if (ctx.tfOpts && ctx.tfOpts.destroy) { ctx.out("Destroy complete! Resources: " + counts.destroy + " destroyed.", "ok b"); return 0; }
    ctx.out("Apply complete! Resources: " + counts.add + " added, " + counts.change + " changed, " + counts.destroy + " destroyed.", "ok b");
    var outs = Object.keys(state.outputs);
    if (outs.length) {
      ctx.out("\nOutputs:\n", "ok");
      outs.forEach(function (k) { ctx.out(k + " = " + (state.outputs[k].sensitive ? "<sensitive>" : fmtVal(state.outputs[k].value))); });
    }
    return 0;
  }
  function clean(a) { var o = {}; Object.keys(a).forEach(function (k) { if (k.indexOf("__") !== 0 && a[k] !== UNKNOWN) o[k] = a[k]; }); return o; }

  /* --------------------------------------------------------- fmt */
  function fmtText(src) {
    var out = [], depth = 0, lines = src.replace(/\t/g, "  ").split("\n");
    lines.forEach(function (l) {
      var t = l.trim();
      if (/^[}\]]/.test(t)) depth = Math.max(0, depth - 1);
      out.push(t ? new Array(depth + 1).join("  ") + t.replace(/\s*=\s*/, " = ").replace(/\s+\{$/, " {") : "");
      var opens = (t.match(/[{[]/g) || []).length - (t.match(/[}\]]/g) || []).length + (/^[}\]]/.test(t) ? 1 : 0);
      depth = Math.max(0, depth + opens);
    });
    // align = in runs of attribute lines at the same depth
    for (var i = 0; i < out.length; i++) {
      var run = [];
      while (i < out.length && /^\s*[A-Za-z0-9_"-]+ = /.test(out[i]) && (!run.length || out[i].match(/^\s*/)[0] === out[run[0]].match(/^\s*/)[0])) { run.push(i); i++; }
      if (run.length > 1) {
        var wdt = Math.max.apply(null, run.map(function (j) { return out[j].indexOf(" = "); }));
        run.forEach(function (j) { var p = out[j].indexOf(" = "); out[j] = out[j].slice(0, p) + new Array(wdt - p + 1).join(" ") + out[j].slice(p); });
      }
      if (run.length) i--;
    }
    var res = out.join("\n").replace(/\n{3,}/g, "\n\n");
    return res.replace(/\s*$/, "\n");
  }

  /* --------------------------------------------------------- CLI */
  function header(ctx) { void ctx; }
  function preflight(w, dir, ctx, needInit) {
    var cfg = loadConfig(w, dir);
    if (!cfg.files.length) { ctx.err("╷\n│ Error: No configuration files\n│\n│ Apply requires configuration to be present. This folder has no .tf files.\n╵\n  Hint: cd into the folder with your main.tf, or create one with  nano main.tf"); return null; }
    if (cfg.errors.length) { printErrors(ctx, cfg.errors); return null; }
    if (needInit) {
      var lock = w.fs.read(dir + "/.terraform.lock.hcl");
      var need = neededProviders(cfg), missing = need.filter(function (p) { return !lock || lock.indexOf("registry.terraform.io/" + PROVIDERS[p] + "\"") < 0; });
      if (!w.fs.exists(dir + "/.terraform") || missing.length) {
        ctx.err("╷\n│ Error: Inconsistent dependency lock file\n│\n│ The following dependency selections recorded in the lock file are inconsistent with the current configuration:\n" + missing.map(function (p) { return "│   - provider registry.terraform.io/" + PROVIDERS[p] + ": required by this configuration but no version is selected"; }).join("\n") + "\n│\n│ To make the initial dependency selections that will initialize the dependency lock file, run:\n│   terraform init\n╵");
        return null;
      }
      if (need.indexOf("aws") >= 0 && !w.cloud.configured) { ctx.err("╷\n│ Error: No valid credential sources found\n│\n│   with provider[\"registry.terraform.io/hashicorp/aws\"],\n│\n│ Please see https://registry.terraform.io/providers/hashicorp/aws for more information about providing credentials.\n╵\n  Hint: configure AWS first with  aws configure"); return null; }
    }
    return cfg;
  }
  /* Terraform flags are single-dash long options: -var 'k=v', -var=k=v, -auto-approve. */
  function tfFlags(args) {
    var VAL = { "var": 1, target: 1, "var-file": 1, out: 1, "lock-timeout": 1, parallelism: 1 };
    var f = { _: [], m: {} };
    for (var i = 0; i < args.length; i++) {
      var a = args[i], m = /^--?([a-z-]+)(?:=(.*))?$/.exec(a);
      if (!m) { f._.push(a); continue; }
      var v = m[2] !== undefined ? m[2] : VAL[m[1]] && i + 1 < args.length ? args[++i] : true;
      (f.m[m[1]] = f.m[m[1]] || []).push(v);
    }
    f.has = function () { for (var k = 0; k < arguments.length; k++) if (f.m[arguments[k]]) return true; return false; };
    f.all = function (k) { return f.m[k] || []; };
    f.get = function (k) { return (f.m[k] || [])[0]; };
    return f;
  }
  function parseOpts(args) {
    var f = tfFlags(args), vars = {};
    f.all("var").forEach(function (kv) { var i = String(kv).indexOf("="); if (i > 0) vars[kv.slice(0, i)] = kv.slice(i + 1); });
    return { f: f, vars: vars, targets: f.all("target"), autoApprove: f.has("auto-approve"), destroy: f.has("destroy"), noRefresh: f.get("refresh") === "false" };
  }

  var sub = {};
  sub.init = function (args, ctx, w, dir) {
    var cfg = loadConfig(w, dir);
    if (!cfg.files.length) { ctx.out("Terraform initialized in an empty directory!\n\nThe directory has no Terraform configuration files. You may begin working with Terraform immediately by creating Terraform configuration files.", "warn"); return 0; }
    if (cfg.errors.length) { ctx.out("Initializing the backend..."); printErrors(ctx, cfg.errors); return 1; }
    ctx.out("Initializing the backend...", "b");
    ctx.out("Initializing provider plugins...", "b");
    var need = neededProviders(cfg), lock = "# This file is maintained automatically by \"terraform init\".\n# Manual edits may be lost in future updates.\n\n";
    need.forEach(function (p) {
      if (!PROVIDERS[p]) return;
      ctx.out("- Finding latest version of " + PROVIDERS[p] + "...");
      ctx.out("- Installing " + PROVIDERS[p] + " v" + PROV_VER[p] + "...");
      ctx.out("- Installed " + PROVIDERS[p] + " v" + PROV_VER[p] + " (signed by HashiCorp)");
      lock += "provider \"registry.terraform.io/" + PROVIDERS[p] + "\" {\n  version = \"" + PROV_VER[p] + "\"\n  hashes = [\n    \"h1:" + DA.hex(43) + "=\",\n  ]\n}\n\n";
    });
    w.fs.mkdirp(dir + "/.terraform/providers", w.user);
    w.fs.write(dir + "/.terraform.lock.hcl", lock);
    ctx.out("\nTerraform has created a lock file .terraform.lock.hcl to record the provider selections it made above.");
    ctx.out("");
    ctx.out("Terraform has been successfully initialized!", "ok b");
    ctx.out("\nYou may now begin working with Terraform. Try running \"terraform plan\" to see any changes that are required for your infrastructure.", "ok");
    w.changed("tf");
  };
  sub.validate = function (args, ctx, w, dir) {
    var cfg = preflight(w, dir, ctx, false);
    if (!cfg) return 1;
    var e = evaluate(w, dir, cfg, readState(w, dir), {});
    var errs = e.errors.filter(function (x) { return !/No value for required variable/.test(x.message); });
    if (errs.length) { printErrors(ctx, errs); return 1; }
    ctx.out("Success! The configuration is valid.", "ok b");
  };
  sub.plan = function (args, ctx, w, dir) {
    var o = parseOpts(args), cfg = preflight(w, dir, ctx, true);
    if (!cfg) return 1;
    var state = readState(w, dir), plan = computePlan(w, dir, cfg, state, o);
    if (plan.errors) { printErrors(ctx, plan.errors); return 1; }
    var any = printPlan(ctx, plan, o.destroy);
    var outFile = o.f.get("out");
    if (any && outFile) {
      w.fs.write(w.fs.norm(outFile, dir), JSON.stringify({ tfplan: 1, serial: state.serial || 0, vars: o.vars, destroy: !!o.destroy, targets: o.targets }) + "\n", { owner: w.user });
      ctx.out("\n─────────────────────────────────────────────────────────────────────────────\n\nSaved the plan to: " + outFile + "\n\nTo perform exactly these actions, run the following command to apply:\n    terraform apply \"" + outFile + "\"");
    } else if (any) ctx.out("\nNote: You didn't use the -out option to save this plan, so Terraform can't guarantee to take exactly these actions if you run \"terraform apply\" now.", "dim");
    w.tf.lastPlan = { dir: dir, tick: w.ticks };
    return o.f.has("detailed-exitcode") && any ? 2 : 0;
  };
  function applyLike(destroy) {
    return function (args, ctx, w, dir) {
      var o = parseOpts(args);
      if (destroy) o.destroy = true;
      if (!destroy && o.f._[0]) {
        var pf = w.fs.read(w.fs.norm(o.f._[0], dir)), saved = null;
        try { saved = JSON.parse(pf); } catch (e) {}
        if (!saved || !saved.tfplan) { ctx.err("╷\n│ Error: Failed to load \"" + o.f._[0] + "\" as a plan file\n│\n│ " + (pf == null ? "The file does not exist." : "It is not a saved plan. Create one with  terraform plan -out=" + o.f._[0]) + "\n╵"); return 1; }
        if ((readState(w, dir).serial || 0) !== saved.serial) { ctx.err("╷\n│ Error: Saved plan is stale\n│\n│ The given plan file can no longer be applied because the state was changed by another operation after the plan was created.\n│ Run  terraform plan -out=" + o.f._[0] + "  again and review it.\n╵"); return 1; }
        o.vars = saved.vars || {}; o.targets = saved.targets || []; o.destroy = saved.destroy; o.autoApprove = true; o.savedPlan = true;
      }
      var cfg = preflight(w, dir, ctx, true);
      if (!cfg) return 1;
      var state = readState(w, dir), plan = computePlan(w, dir, cfg, state, o);
      if (plan.errors) { printErrors(ctx, plan.errors); return 1; }
      var any = printPlan(ctx, plan, destroy);
      if (!any) {
        if (plan.actions.some(function (a) { return a.action === "forget"; }) || plan.drift.length) { ctx.tfOpts = o; execute(w, dir, plan, state, ctx); }
        else if (destroy) { ctx.out("\nDestroy complete! Resources: 0 destroyed.", "ok b"); }
        else ctx.out("\nApply complete! Resources: 0 added, 0 changed, 0 destroyed.", "ok b");
        return 0;
      }
      var run = function (pctx) { pctx.tfOpts = o; return execute(w, dir, plan, state, pctx); };
      if (o.autoApprove) return run(ctx);
      ctx.out("");
      ctx.out(destroy ? "Do you really want to destroy all resources?" : "Do you want to perform these actions?", "b");
      ctx.out(destroy ? "  Terraform will destroy all your managed infrastructure, as shown above.\n  There is no undo. Only 'yes' will be accepted to confirm." : "  Terraform will perform the actions described above.\n  Only 'yes' will be accepted to approve.");
      ctx.out("");
      w.pending = { prompt: [["  Enter a value: ", "b"]], fn: function (ans, pctx) {
        if (ans.trim() !== "yes") { pctx.out(""); pctx.err((destroy ? "Destroy" : "Apply") + " cancelled."); return; }
        pctx.out("");
        run(pctx);
      } };
      return 0;
    };
  }
  sub.apply = applyLike(false);
  sub.destroy = applyLike(true);
  sub.output = function (args, ctx, w, dir) {
    var st = readState(w, dir), f = tfFlags(args), name = f._[0];
    var outs = st.outputs || {};
    if (!Object.keys(outs).length) { ctx.err("╷\n│ Warning: No outputs found\n│\n│ The state file either has no outputs defined, or all the defined outputs are empty. Please define an output in your configuration with the `output` keyword and run `terraform refresh` for it to become available.\n╵"); return 0; }
    if (f.has("json")) { var j = {}; Object.keys(outs).forEach(function (k) { j[k] = { value: outs[k].value, sensitive: outs[k].sensitive }; }); ctx.out(JSON.stringify(j, null, 2)); return 0; }
    if (name) {
      if (!outs[name]) { ctx.err("╷\n│ Error: Output \"" + name + "\" not found\n╵"); return 1; }
      ctx.out(f.has("raw") ? String(outs[name].value) : fmtVal(outs[name].value));
      return 0;
    }
    Object.keys(outs).forEach(function (k) { ctx.out(k + " = " + (outs[k].sensitive ? "<sensitive>" : fmtVal(outs[k].value))); });
  };
  sub.show = function (args, ctx, w, dir) {
    var st = readState(w, dir);
    if (!st.resources.length) { ctx.out("The state file is empty. No resources are represented."); return 0; }
    st.resources.forEach(function (r) {
      ctx.out("# " + addr(r) + ":", "b");
      ctx.out("resource \"" + r.type + "\" \"" + r.name + "\" {");
      var keys = Object.keys(r.attributes).sort(), wdt = Math.max.apply(null, keys.map(function (k) { return k.length; }));
      keys.forEach(function (k) { ctx.out("    " + DA.pad(k, wdt) + " = " + fmtVal(r.attributes[k])); });
      ctx.out("}\n");
    });
  };
  sub.state = function (args, ctx, w, dir) {
    var op = args[0], st = readState(w, dir);
    if (op === "list") { st.resources.forEach(function (r) { ctx.out(addr(r)); }); return 0; }
    if (op === "show") {
      var r = findState(st, args[1] || "");
      if (!r) { ctx.err("No instance found for the given address!\n  Hint: list addresses with  terraform state list"); return 1; }
      ctx.out("# " + addr(r) + ":");
      ctx.out("resource \"" + r.type + "\" \"" + r.name + "\" {");
      Object.keys(r.attributes).sort().forEach(function (k) { ctx.out("    " + k + " = " + fmtVal(r.attributes[k])); });
      ctx.out("}");
      return 0;
    }
    if (op === "rm") {
      var before = st.resources.length;
      st.resources = st.resources.filter(function (x) { return addr(x) !== args[1] && base(addr(x)) !== args[1]; });
      if (before === st.resources.length) { ctx.err("Error: Invalid target address: no matching objects found"); return 1; }
      writeState(w, dir, st);
      ctx.out("Removed " + args[1] + "\nSuccessfully removed " + (before - st.resources.length) + " resource instance(s).", "ok");
      ctx.out("(The real resource still exists — Terraform simply forgot about it.)", "dim");
      w.changed("tf");
      return 0;
    }
    if (op === "mv") {
      var r2 = findState(st, args[1] || "");
      if (!r2) { ctx.err("Error: Invalid source address"); return 1; }
      var m = /^([a-z0-9_]+)\.([a-z0-9_-]+)$/.exec(args[2] || "");
      if (!m) { ctx.err("Error: Invalid target address"); return 1; }
      r2.type = m[1]; r2.name = m[2];
      writeState(w, dir, st);
      ctx.out("Move \"" + args[1] + "\" to \"" + args[2] + "\"\nSuccessfully moved 1 object(s).", "ok");
      return 0;
    }
    ctx.err("Usage: terraform state list | show ADDRESS | rm ADDRESS | mv FROM TO");
    return 1;
  };
  sub["import"] = function (args, ctx, w, dir) {
    var cfg = preflight(w, dir, ctx, true);
    if (!cfg) return 1;
    var a = args[0], id = args[1], m = /^([a-z0-9_]+)\.([a-z0-9_-]+)$/.exec(a || "");
    if (!m || !id) { ctx.err("Usage: terraform import ADDRESS ID\n  Example: terraform import aws_s3_bucket.logs my-logs-bucket-123"); return 1; }
    if (!cfg.resources.some(function (r) { return r.type === m[1] && r.name === m[2]; })) { ctx.err("Error: resource address \"" + a + "\" does not exist in the configuration.\n\nBefore importing this resource, please create its configuration in the root module. For example:\n\nresource \"" + m[1] + "\" \"" + m[2] + "\" {\n  # (resource arguments)\n}"); return 1; }
    var st = readState(w, dir);
    if (findState(st, a)) { ctx.err("Error: Resource already managed by Terraform"); return 1; }
    var attrs = null;
    if (m[1] === "aws_s3_bucket" && w.cloud.buckets[id]) attrs = { id: id, bucket: id, arn: "arn:aws:s3:::" + id, region: w.cloud.buckets[id].region, tags: w.cloud.buckets[id].tags || {} };
    if (m[1] === "aws_instance" && w.cloud.instances[id]) { var i = w.cloud.instances[id]; attrs = { id: id, ami: i.ami, instance_type: i.type, tags: i.tags, subnet_id: i.subnet === "subnet-0default" ? undefined : i.subnet, arn: "arn:aws:ec2:us-east-1:123456789012:instance/" + id, public_ip: i.publicIp, private_ip: i.privateIp }; }
    if (m[1] === "aws_iam_user" && w.cloud.users[id]) attrs = { id: id, name: id, arn: "arn:aws:iam::123456789012:user/" + id };
    if (!attrs) { ctx.err("Error: Cannot import non-existent remote object\n\nWhile attempting to import an existing object to \"" + a + "\", the provider detected that no object exists with the given id."); return 1; }
    st.resources.push({ mode: "managed", type: m[1], name: m[2], provider: "provider[\"registry.terraform.io/hashicorp/aws\"]", attributes: JSON.parse(JSON.stringify(attrs)) });
    writeState(w, dir, st);
    ctx.out(a + ": Importing from ID \"" + id + "\"...\n" + a + ": Import prepared!\n" + a + ": Refreshing state... [id=" + id + "]\n");
    ctx.out("Import successful!", "ok b");
    ctx.out("\nThe resources that were imported are shown above. These resources are now in your Terraform state and will henceforth be managed by Terraform.", "ok");
    w.changed("tf");
  };
  sub.fmt = function (args, ctx, w, dir) {
    var check = args.indexOf("-check") >= 0, bad = [];
    w.fs.list(dir).filter(function (n) { return /\.tf(vars)?$/.test(n); }).forEach(function (n) {
      var t = w.fs.read(dir + "/" + n), f2 = fmtText(t);
      if (f2 !== t) { bad.push(n); if (!check) w.fs.write(dir + "/" + n, f2); }
    });
    bad.forEach(function (n) { ctx.out(n); });
    return check && bad.length ? 3 : 0;
  };
  sub.refresh = function (args, ctx, w, dir) {
    var cfg = preflight(w, dir, ctx, true);
    if (!cfg) return 1;
    var st = readState(w, dir), plan = computePlan(w, dir, cfg, st, {});
    if (plan.errors) { printErrors(ctx, plan.errors); return 1; }
    st.resources = st.resources.filter(function (r) { return !r.__gone; });
    writeState(w, dir, st);
    st.resources.forEach(function (r) { ctx.out(addr(r) + ": Refreshing state... [id=" + r.attributes.id + "]"); });
  };
  sub.providers = function (args, ctx, w, dir) { var cfg = loadConfig(w, dir); ctx.out("Providers required by configuration:\n."); neededProviders(cfg).forEach(function (p) { ctx.out("└── provider[registry.terraform.io/" + PROVIDERS[p] + "]"); }); };
  sub.version = function (args, ctx) { ctx.out("Terraform v1.9.8\non linux_amd64"); };
  sub.console = function (args, ctx) { ctx.out("(terraform console is interactive. Try  terraform output  or  terraform state show  instead.)", "dim"); };
  sub.workspace = function (args, ctx) { if (args[0] === "list") ctx.out("* default"); else if (args[0] === "show") ctx.out("default"); else ctx.out("Workspaces are not simulated in this lab — the default workspace is always used.", "dim"); };
  sub.graph = function (args, ctx, w, dir) { var cfg = loadConfig(w, dir), g = depGraph(cfg); ctx.out("digraph {"); Object.keys(g).forEach(function (k) { g[k].forEach(function (d) { ctx.out("  \"" + k + "\" -> \"" + d + "\""); }); if (!g[k].length) ctx.out("  \"" + k + "\""); }); ctx.out("}"); };

  DA.sims.tf = { create: function () { return { lastPlan: null }; } };
  DA.tfReadState = readState;
  DA.tfLoadConfig = loadConfig;

  cmd(["terraform", "tf", "tofu"], function (args, ctx) {
    var w = ctx.world, s = args[0];
    if (!s || s === "-help" || s === "--help") {
      ctx.out(["Usage: terraform <command> [args]", "", "Main commands:", "  init          Prepare your working directory (download providers)", "  validate      Check whether the configuration is valid", "  plan          Show changes required by the current configuration", "  apply         Create or update infrastructure", "  destroy       Destroy previously-created infrastructure", "", "Other: fmt  output  show  state  import  refresh  providers  version"]);
      return 0;
    }
    if (s === "-version" || s === "--version" || s === "-v") s = "version";
    var dir = w.cwd, rest = args.slice(1);
    var chdir = /^-chdir=(.+)$/.exec(s);
    if (chdir) { dir = w.abs(chdir[1]); s = args[1]; rest = args.slice(2); }
    if (!sub[s]) { ctx.err("Terraform has no command named \"" + s + "\".\n\nTo see all of Terraform's top-level commands, run:\n  terraform -help"); return 1; }
    header(ctx);
    return sub[s](rest, ctx, w, dir);
  }, { help: "infrastructure as code", group: "Terraform" });
  DA.completers = DA.completers || {};
  DA.completers.terraform = function (parts) { return parts.length === 2 ? Object.keys(sub) : []; };
})();
