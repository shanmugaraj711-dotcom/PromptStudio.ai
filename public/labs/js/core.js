/* DevOps Academy — core helpers shared by every simulator and the UI.
   Plain browser scripts (no modules) so the site also works from file://. */
(function () {
  "use strict";
  var DA = (window.DA = window.DA || {});
  DA.commands = {};
  DA.sims = {};
  DA.tracks = [];
  DA.incidents = [];

  DA.esc = function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  };
  DA.pad = function (s, n) { s = String(s); while (s.length < n) s += " "; return s; };
  DA.lpad = function (s, n) { s = String(s); while (s.length < n) s = " " + s; return s; };
  DA.hex = function (n) {
    var s = "", c = "0123456789abcdef";
    for (var i = 0; i < n; i++) s += c[Math.floor(Math.random() * 16)];
    return s;
  };
  DA.rid = function (n) {
    var s = "", c = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (var i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)];
    return s;
  };
  // Seeded-feeling but stable ids make output readable in screenshots/tests.
  var seq = 0;
  DA.nextId = function () { seq += 1; return seq; };

  /* Table formatter used by docker ps, kubectl get, etc. */
  DA.table = function (rows, gap) {
    gap = gap == null ? 3 : gap;
    if (!rows.length) return [];
    var widths = [];
    rows.forEach(function (r) {
      r.forEach(function (c, i) { widths[i] = Math.max(widths[i] || 0, String(c).length); });
    });
    return rows.map(function (r) {
      return r.map(function (c, i) {
        return i === r.length - 1 ? String(c) : DA.pad(c, widths[i] + gap);
      }).join("").replace(/\s+$/, "");
    });
  };

  DA.ago = function (ticks) {
    var s = Math.max(0, Math.round(ticks * 2));
    if (s < 60) return s + "s";
    var m = Math.floor(s / 60);
    if (m < 60) return m + "m";
    return Math.floor(m / 60) + "h";
  };

  /* Flag parser. spec.values = flags that take a value. */
  DA.flags = function (args, spec) {
    spec = spec || {};
    var values = {};
    (spec.values || []).forEach(function (v) { values[v] = true; });
    var out = { _: [], f: {} };
    function add(k, v) { (out.f[k] = out.f[k] || []).push(v); }
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (a === "--") { out._ = out._.concat(args.slice(i + 1)); break; }
      if (/^--[^=]+=/.test(a)) {
        var eq = a.indexOf("=");
        add(a.slice(0, eq), a.slice(eq + 1));
      } else if (a.indexOf("--") === 0) {
        if (values[a] && i + 1 < args.length) { add(a, args[++i]); } else add(a, true);
      } else if (a[0] === "-" && a.length > 1 && !/^-\d/.test(a)) {
        if (values[a]) { if (i + 1 < args.length) add(a, args[++i]); else add(a, true); }
        else if (a.length > 2 && !values[a.slice(0, 2)]) {
          for (var j = 1; j < a.length; j++) add("-" + a[j], true);
        } else if (a.length > 2 && values[a.slice(0, 2)]) {
          add(a.slice(0, 2), a.slice(2));
        } else add(a, true);
      } else out._.push(a);
    }
    out.has = function () {
      for (var k = 0; k < arguments.length; k++) if (out.f[arguments[k]]) return true;
      return false;
    };
    out.get = function () {
      for (var k = 0; k < arguments.length; k++) {
        var l = out.f[arguments[k]];
        if (l && l.length) return l[l.length - 1];
      }
      return undefined;
    };
    out.all = function () {
      var r = [];
      for (var k = 0; k < arguments.length; k++) r = r.concat(out.f[arguments[k]] || []);
      return r;
    };
    return out;
  };

  /* ------------------------------------------------------------------ YAML
     A forgiving subset: mappings, sequences, scalars, flow [] {}, block
     scalars | and >, comments, multiple documents. Errors carry a line. */
  function YamlError(msg, line) {
    var e = new Error(line ? "line " + line + ": " + msg : msg);
    e.yamlLine = line;
    return e;
  }
  function stripComment(s) {
    var q = null;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") q = c;
      else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
    }
    return s;
  }
  function splitFlow(s) {
    var parts = [], depth = 0, cur = "", q = null;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) { cur += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === "[" || c === "{") depth++;
      if (c === "]" || c === "}") depth--;
      if (c === "," && depth === 0) { parts.push(cur.trim()); cur = ""; continue; }
      cur += c;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  }
  function findColon(s) {
    var q = null, depth = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === "[" || c === "{") depth++;
      if (c === "]" || c === "}") depth--;
      if (c === ":" && depth === 0 && (i === s.length - 1 || s[i + 1] === " ")) return i;
    }
    return -1;
  }
  function scalar(s, line) {
    s = s.trim();
    if (s === "" || s === "~" || s === "null") return null;
    if (s[0] === '"') {
      if (s[s.length - 1] !== '"' || s.length < 2) throw YamlError("unclosed double quote", line);
      return s.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    if (s[0] === "'") {
      if (s[s.length - 1] !== "'" || s.length < 2) throw YamlError("unclosed single quote", line);
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (s[0] === "[") {
      if (s[s.length - 1] !== "]") throw YamlError("unclosed [", line);
      var inner = s.slice(1, -1).trim();
      return inner ? splitFlow(inner).map(function (p) { return scalar(p, line); }) : [];
    }
    if (s[0] === "{") {
      if (s[s.length - 1] !== "}") throw YamlError("unclosed {", line);
      var obj = {};
      splitFlow(s.slice(1, -1)).forEach(function (p) {
        var ci = findColon(p + (p.indexOf(": ") < 0 && p[p.length - 1] !== ":" ? "" : ""));
        if (ci < 0) ci = p.indexOf(":");
        if (ci < 0) throw YamlError("expected key: value inside {}", line);
        obj[String(scalar(p.slice(0, ci), line))] = scalar(p.slice(ci + 1), line);
      });
      return obj;
    }
    if (s === "true" || s === "True" || s === "yes") return true;
    if (s === "false" || s === "False" || s === "no") return false;
    if (/^-?\d+$/.test(s)) return parseInt(s, 10);
    if (/^-?\d+\.\d+$/.test(s)) return parseFloat(s);
    return s;
  }
  function parseDoc(lines) {
    var i = 0;
    function peek() { return lines[i]; }
    function block(indent) {
      var l = peek();
      if (!l) return null;
      if (l.text === "-" || l.text.indexOf("- ") === 0) return seq(l.indent);
      return map(l.indent);
    }
    function blockScalar(parentIndent, folded) {
      var out = [], base = -1;
      while (i < lines.length && (lines[i].indent > parentIndent || lines[i].blank)) {
        var L = lines[i];
        if (!L.blank && base < 0) base = L.indent;
        out.push(L.blank ? "" : L.raw.slice(base));
        i++;
      }
      while (out.length && out[out.length - 1] === "") out.pop();
      return folded ? out.join(" ") + "\n" : out.join("\n") + "\n";
    }
    function value(rest, l) {
      rest = rest.trim();
      if (rest === "|" || rest === "|-" || rest === ">" || rest === ">-") {
        i++;
        var v = blockScalar(l.indent, rest[0] === ">");
        return rest.length > 1 ? v.replace(/\n$/, "") : v;
      }
      if (rest === "") {
        i++;
        skipBlank();
        var n = peek();
        if (n && (n.indent > l.indent || (n.indent === l.indent && (n.text === "-" || n.text.indexOf("- ") === 0) && !l.isSeqItem))) {
          return block(n.indent);
        }
        return null;
      }
      i++;
      return scalar(rest, l.no);
    }
    function skipBlank() { while (i < lines.length && lines[i].blank) i++; }
    function map(indent) {
      var obj = {};
      skipBlank();
      while (i < lines.length) {
        skipBlank();
        var l = peek();
        if (!l || l.indent < indent) break;
        if (l.indent > indent) throw YamlError("unexpected indentation", l.no);
        if (l.text === "-" || l.text.indexOf("- ") === 0) break;
        var ci = findColon(l.text);
        if (ci < 0) throw YamlError("expected 'key: value' but found '" + l.text + "'", l.no);
        var key = String(scalar(l.text.slice(0, ci), l.no));
        obj[key] = value(l.text.slice(ci + 1), l);
      }
      return obj;
    }
    function seq(indent) {
      var arr = [];
      while (i < lines.length) {
        skipBlank();
        var l = peek();
        if (!l || l.indent < indent) break;
        if (l.indent > indent) throw YamlError("unexpected indentation", l.no);
        if (!(l.text === "-" || l.text.indexOf("- ") === 0)) break;
        var rest = l.text === "-" ? "" : l.text.slice(2);
        var lead = rest.length - rest.replace(/^\s+/, "").length;
        rest = rest.trim();
        if (rest === "") {
          i++;
          skipBlank();
          var n = peek();
          arr.push(n && n.indent > indent ? block(n.indent) : null);
        } else if (findColon(rest) >= 0 && rest[0] !== '"' && rest[0] !== "'" && rest[0] !== "{" && rest[0] !== "[") {
          // "- key: v" starts a mapping indented to where key sits.
          var childIndent = indent + 2 + lead;
          lines[i] = { indent: childIndent, text: rest, raw: l.raw, no: l.no, isSeqItem: true };
          arr.push(map(childIndent));
        } else {
          i++;
          arr.push(scalar(rest, l.no));
        }
      }
      return arr;
    }
    skipBlank();
    if (i >= lines.length) return null;
    var first = peek();
    var result = block(first.indent);
    skipBlank();
    if (i < lines.length) throw YamlError("could not parse '" + lines[i].text + "'", lines[i].no);
    return result;
  }
  DA.yamlAll = function (text) {
    var docs = [], cur = [];
    String(text || "").replace(/\t/g, "  ").split("\n").forEach(function (raw, idx) {
      if (/^---\s*$/.test(raw)) { docs.push(cur); cur = []; return; }
      var noC = stripComment(raw).replace(/\s+$/, "");
      var indent = noC.length - noC.replace(/^\s+/, "").length;
      cur.push({ indent: indent, text: noC.trim(), raw: raw.replace(/\s+$/, ""), no: idx + 1, blank: noC.trim() === "" });
    });
    docs.push(cur);
    return docs.map(parseDoc).filter(function (d) { return d !== null; });
  };
  DA.yaml = function (text) { var d = DA.yamlAll(text); return d.length ? d[0] : null; };

  /* Simple YAML writer for kubectl get -o yaml and the like. */
  DA.toYaml = function (v, indent) {
    indent = indent || 0;
    var sp = new Array(indent + 1).join(" ");
    if (Array.isArray(v)) {
      if (!v.length) return sp + "[]";
      return v.map(function (x) {
        if (x && typeof x === "object") {
          var inner = DA.toYaml(x, indent + 2).replace(/^\s+/, "");
          return sp + "- " + inner;
        }
        return sp + "- " + fmtScalar(x);
      }).join("\n");
    }
    if (v && typeof v === "object") {
      var keys = Object.keys(v);
      if (!keys.length) return sp + "{}";
      return keys.map(function (k) {
        var x = v[k];
        if (x && typeof x === "object" && (Array.isArray(x) ? x.length : Object.keys(x).length)) {
          return sp + k + ":\n" + DA.toYaml(x, Array.isArray(x) ? indent : indent + 2);
        }
        if (x && typeof x === "object") return sp + k + ": " + (Array.isArray(x) ? "[]" : "{}");
        return sp + k + ": " + fmtScalar(x);
      }).join("\n");
    }
    return sp + fmtScalar(v);
  };
  function fmtScalar(x) {
    if (x === null || x === undefined) return "null";
    if (typeof x === "string" && (x === "" || /[:#\n]|^\s|\s$|^(true|false|yes|no|null|\d+)$/.test(x))) return JSON.stringify(x);
    return String(x);
  }

  /* Line diff (LCS) used by git diff. */
  DA.diffLines = function (a, b) {
    a = a ? a.split("\n") : []; b = b ? b.split("\n") : [];
    if (a.length && a[a.length - 1] === "") a.pop();
    if (b.length && b[b.length - 1] === "") b.pop();
    var n = a.length, m = b.length, dp = [];
    for (var i = 0; i <= n; i++) { dp.push(new Array(m + 1).fill(0)); }
    for (i = n - 1; i >= 0; i--) for (var j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    var out = []; i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push([" ", a[i]]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(["-", a[i]]); i++; }
      else { out.push(["+", b[j]]); j++; }
    }
    while (i < n) out.push(["-", a[i++]]);
    while (j < m) out.push(["+", b[j++]]);
    return out;
  };

  /* Glob → RegExp for *, ?, and [abc]. */
  DA.globRe = function (g) {
    var re = "^";
    for (var i = 0; i < g.length; i++) {
      var c = g[i];
      if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else if (c === "[") { var e = g.indexOf("]", i); if (e > i) { re += g.slice(i, e + 1); i = e; } else re += "\\["; }
      else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
    }
    return new RegExp(re + "$");
  };

  /* Tiny event helper. */
  DA.emitter = function (obj) {
    var subs = [];
    obj.on = function (fn) { subs.push(fn); return function () { subs = subs.filter(function (s) { return s !== fn; }); }; };
    obj.emit = function (ev) { subs.slice().forEach(function (fn) { try { fn(ev); } catch (e) { if (window.console) console.error(e); } }); };
    return obj;
  };

  /* Saved progress lives in localStorage. A host site can give each
     signed-in account its own space by setting DA.store.prefix; the
     theme stays shared so the page never flashes the wrong colours. */
  DA.store = {
    prefix: "da:",
    key: function (k) { return k === "theme" ? "da:theme" : DA.store.prefix + k; },
    get: function (k, d) { try { var v = localStorage.getItem(DA.store.key(k)); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(DA.store.key(k), JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
})();
