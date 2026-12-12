/* Linux commands for the simulated machine. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  DA.installHints = {
    nginx: "install it with  sudo apt install nginx",
    python: "try  python3",
    vim: "this practice machine opens files with  nano <file>  (an easy editor)",
    vi: "this practice machine opens files with  nano <file>",
    code: "use  nano <file>  to edit files here",
    pip: "not needed in these labs",
    npm: "npm runs inside the CI pipeline labs",
    kubeclt: "did you mean  kubectl ?",
    dokcer: "did you mean  docker ?",
    gti: "did you mean  git ?",
    sl: "did you mean  ls ?",
    terrafrom: "did you mean  terraform ?",
    cls: "on Linux the command is  clear"
  };

  function fmtMode(node) {
    var m = node.mode, s = node.type === "dir" ? "d" : "-", chars = "rwxrwxrwx";
    for (var i = 0; i < 9; i++) s += (m & (1 << (8 - i))) ? chars[i] : "-";
    return s;
  }
  function human(n) {
    if (n < 1024) return n + "B";
    var u = ["K", "M", "G", "T"], i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + u[i];
  }
  DA.human = human;
  function need(ctx, node, path, write) {
    if (!node) { ctx.err("No such file or directory: " + path); return false; }
    if (write ? !ctx.world.canWrite(node) : !ctx.world.canRead(node)) { ctx.err(path + ": Permission denied"); return false; }
    return true;
  }
  function inputOf(ctx, files, name) {
    if (!files.length) return ctx.stdin == null ? "" : ctx.stdin;
    var w = ctx.world, out = "";
    for (var i = 0; i < files.length; i++) {
      var n = w.fs.get(w.abs(files[i]));
      if (!n) { ctx.err(name + ": " + files[i] + ": No such file or directory"); continue; }
      if (n.type === "dir") { ctx.err(name + ": " + files[i] + ": Is a directory"); continue; }
      if (!w.canRead(n)) { ctx.err(name + ": " + files[i] + ": Permission denied"); continue; }
      out += n.content;
    }
    return out;
  }
  function linesOf(text) { var l = text.split("\n"); if (l.length && l[l.length - 1] === "") l.pop(); return l; }

  cmd("help", function (args, ctx) {
    ctx.out("Commands you can use on this practice machine:", "b");
    var groups = {};
    Object.keys(DA.commands).sort().forEach(function (k) {
      var c = DA.commands[k];
      if (c.hidden || !c.help) return;
      (groups[c.group || "Linux"] = groups[c.group || "Linux"] || []).push(k);
    });
    Object.keys(groups).forEach(function (g) {
      ctx.out([[DA.pad(g, 12), "info"], [groups[g].join("  "), ""]]);
    });
    ctx.out("Tip: press Tab to complete a command or file name, and the Up arrow for your last command.", "dim");
    ctx.out("Type  man <command>  for a plain-English explanation of any command.", "dim");
  }, { help: "list commands", hidden: true });

  cmd("clear", function (args, ctx) { ctx.clear = true; }, { help: "clear the screen" });
  cmd("pwd", function (args, ctx) { ctx.out(ctx.world.cwd); }, { help: "print the folder you are in" });
  cmd("cd", function (args, ctx) {
    var w = ctx.world, target = args[0] || w.env.HOME;
    if (target === "-") target = w.env.OLDPWD || w.cwd;
    var p = w.abs(target), n = w.fs.get(p);
    if (!n) { ctx.err("cd: " + target + ": No such file or directory"); return 1; }
    if (n.type !== "dir") { ctx.err("cd: " + target + ": Not a directory"); return 1; }
    if (!(w.user === "root" || n.owner === w.user ? n.mode & 64 : n.mode & 1)) { ctx.err("cd: " + target + ": Permission denied"); return 1; }
    w.env.OLDPWD = w.cwd;
    w.cwd = p;
    w.changed("fs");
  }, { help: "change folder" });

  cmd("ls", function (args, ctx) {
    var one = args.indexOf("-1") >= 0;
    args = args.filter(function (a) { return a !== "-1"; });
    var f = DA.flags(args), w = ctx.world, targets = f._.length ? f._ : ["."];
    var all = f.has("-a", "--all"), long = f.has("-l"), hum = f.has("-h"), code = 0;
    targets.forEach(function (t, ti) {
      var p = w.abs(t), n = w.fs.get(p);
      if (!n) { ctx.err("ls: cannot access '" + t + "': No such file or directory"); code = 2; return; }
      var entries;
      if (n.type === "file") entries = [[t, n]];
      else {
        if (!w.canRead(n)) { ctx.err("ls: cannot open directory '" + t + "': Permission denied"); code = 2; return; }
        if (targets.length > 1) ctx.out(t + ":");
        entries = Object.keys(n.children).sort().filter(function (k) { return all || k[0] !== "."; }).map(function (k) { return [k, n.children[k]]; });
        if (all) entries = [[".", n], ["..", n]].concat(entries);
      }
      if (long) {
        if (n.type === "dir") ctx.out("total " + Math.max(4, entries.length * 4));
        entries.forEach(function (e) {
          var node = e[1], sz = node.type === "dir" ? 4096 : (node.size != null ? node.size : node.content.length);
          var name = node.type === "dir" ? [[e[0], "info"]] : (node.mode & 64 ? [[e[0], "ok"]] : [[e[0], ""]]);
          ctx.out([[fmtMode(node) + " 1 " + DA.pad(node.owner, 8) + " " + DA.pad(node.owner === "student" ? "student" : node.owner, 8) + " " + DA.lpad(hum ? human(sz) : sz, 8) + " Dec 11 09:30 ", ""]].concat(name));
        });
      } else if (entries.length) {
        var segs = [];
        entries.forEach(function (e, i) {
          if (i) segs.push(["  ", ""]);
          segs.push([e[0], e[1].type === "dir" ? "info" : (e[1].mode & 64 ? "ok" : "")]);
        });
        ctx.out(ctx.piped || one ? entries.map(function (e) { return e[0]; }).join("\n") : [segs]);
      }
      if (targets.length > 1 && ti < targets.length - 1) ctx.out("");
    });
    return code;
  }, { help: "list files" });

  cmd("tree", function (args, ctx) {
    var w = ctx.world, root = w.abs(args[0] || "."), dirs = 0, files = 0;
    ctx.out(args[0] || ".", "info");
    (function rec(p, prefix) {
      var names = w.fs.list(p).filter(function (n) { return n[0] !== "."; });
      names.forEach(function (n, i) {
        var last = i === names.length - 1, child = w.fs.get((p === "/" ? "" : p) + "/" + n);
        ctx.out([[prefix + (last ? "└── " : "├── "), "dim"], [n, child.type === "dir" ? "info" : ""]]);
        if (child.type === "dir") { dirs++; rec((p === "/" ? "" : p) + "/" + n, prefix + (last ? "    " : "│   ")); } else files++;
      });
    })(root, "");
    ctx.out("\n" + dirs + " directories, " + files + " files");
  }, { help: "show folders as a tree" });

  cmd("mkdir", function (args, ctx) {
    var f = DA.flags(args), w = ctx.world, code = 0;
    if (!f._.length) { ctx.err("mkdir: missing operand"); return 1; }
    f._.forEach(function (d) {
      var p = w.abs(d);
      if (w.fs.get(p)) { if (!f.has("-p")) { ctx.err("mkdir: cannot create directory '" + d + "': File exists"); code = 1; } return; }
      var par = w.fs.parent(p);
      if (!par.dir && !f.has("-p")) { ctx.err("mkdir: cannot create directory '" + d + "': No such file or directory\n  Hint: use  mkdir -p " + d + "  to create the parent folders too"); code = 1; return; }
      if (par.dir && !w.canWrite(par.dir)) { ctx.err("mkdir: cannot create directory '" + d + "': Permission denied"); code = 1; return; }
      w.fs.mkdirp(p, w.user);
      w.changed("fs");
    });
    return code;
  }, { help: "make a folder" });

  cmd("touch", function (args, ctx) {
    var w = ctx.world, code = 0;
    if (!args.length) { ctx.err("touch: missing file operand"); return 1; }
    args.forEach(function (a) {
      var p = w.abs(a), n = w.fs.get(p);
      if (n) { n.mtime = Date.now(); return; }
      var par = w.fs.parent(p);
      if (!par.dir) { ctx.err("touch: cannot touch '" + a + "': No such file or directory"); code = 1; return; }
      if (!w.canWrite(par.dir)) { ctx.err("touch: cannot touch '" + a + "': Permission denied"); code = 1; return; }
      w.fs.write(p, "");
    });
    return code;
  }, { help: "make an empty file" });

  cmd("cat", function (args, ctx) {
    var f = DA.flags(args), t = inputOf(ctx, f._, "cat");
    if (t) {
      var ls = linesOf(t);
      ctx.out(f.has("-n") ? ls.map(function (l, i) { return DA.lpad(i + 1, 6) + "  " + l; }) : ls);
    }
    return ctx.errs.length ? 1 : 0;
  }, { help: "show what is inside a file" });

  cmd("echo", function (args, ctx) {
    var nl = true;
    if (args[0] === "-n") { nl = false; args = args.slice(1); }
    if (args[0] === "-e") args = args.slice(1);
    ctx.out(args.join(" ").replace(/\\n/g, "\n"));
    void nl;
  }, { help: "print text" });

  cmd("rm", function (args, ctx) {
    var f = DA.flags(args), w = ctx.world, code = 0;
    if (!f._.length) { ctx.err("rm: missing operand"); return 1; }
    f._.forEach(function (a) {
      var p = w.abs(a), n = w.fs.get(p);
      if (p === "/" || p === w.env.HOME && f.has("-r", "-R", "-rf")) { ctx.err("rm: refusing to remove '" + a + "' — this would delete everything. (The practice machine stopped you, a real one would not!)"); code = 1; return; }
      if (!n) { if (!f.has("-f")) { ctx.err("rm: cannot remove '" + a + "': No such file or directory"); code = 1; } return; }
      if (n.type === "dir" && !f.has("-r", "-R")) { ctx.err("rm: cannot remove '" + a + "': Is a directory\n  Hint: folders need  rm -r " + a); code = 1; return; }
      var par = w.fs.parent(p);
      if (!w.canWrite(par.dir)) { ctx.err("rm: cannot remove '" + a + "': Permission denied"); code = 1; return; }
      w.fs.remove(p);
    });
    return code;
  }, { help: "delete files" });
  cmd("rmdir", function (args, ctx) {
    var w = ctx.world, code = 0;
    args.forEach(function (a) {
      var p = w.abs(a), n = w.fs.get(p);
      if (!n || n.type !== "dir") { ctx.err("rmdir: failed to remove '" + a + "': No such directory"); code = 1; return; }
      if (Object.keys(n.children).length) { ctx.err("rmdir: failed to remove '" + a + "': Directory not empty"); code = 1; return; }
      w.fs.remove(p);
    });
    return code;
  }, { help: "delete an empty folder" });

  function copyNode(n) { return JSON.parse(JSON.stringify(n)); }
  function cpmv(move) {
    return function (args, ctx) {
      var f = DA.flags(args), w = ctx.world, name = move ? "mv" : "cp";
      if (f._.length < 2) { ctx.err(name + ": missing destination file operand"); return 1; }
      var dest = f._[f._.length - 1], dp = w.abs(dest), dn = w.fs.get(dp), srcs = f._.slice(0, -1), code = 0;
      if (srcs.length > 1 && (!dn || dn.type !== "dir")) { ctx.err(name + ": target '" + dest + "' is not a directory"); return 1; }
      srcs.forEach(function (s) {
        var sp = w.abs(s), sn = w.fs.get(sp);
        if (!sn) { ctx.err(name + ": cannot stat '" + s + "': No such file or directory"); code = 1; return; }
        if (sn.type === "dir" && !move && !f.has("-r", "-R", "-a")) { ctx.err("cp: -r not specified; omitting directory '" + s + "'"); code = 1; return; }
        var target = dn && dn.type === "dir" ? dp + "/" + sp.split("/").pop() : dp;
        var tpar = w.fs.parent(target);
        if (!tpar.dir) { ctx.err(name + ": cannot create '" + dest + "': No such file or directory"); code = 1; return; }
        if (!w.canWrite(tpar.dir)) { ctx.err(name + ": cannot create '" + dest + "': Permission denied"); code = 1; return; }
        var c = copyNode(sn);
        if (!move) c.owner = w.user;
        tpar.dir.children[tpar.name] = c;
        if (move) w.fs.remove(sp);
        w.changed("fs");
      });
      return code;
    };
  }
  cmd("cp", cpmv(false), { help: "copy files" });
  cmd("mv", cpmv(true), { help: "move or rename files" });

  cmd("head", function (args, ctx) {
    args = args.map(function (a) { return /^-\d+$/.test(a) ? "-n" + a.slice(1) : a; });
    var f = DA.flags(args, { values: ["-n"] }), n = parseInt(f.get("-n") || 10, 10);
    var ls = linesOf(inputOf(ctx, f._, "head"));
    ctx.out(ls.slice(0, n));
  }, { help: "first lines of a file" });
  cmd("tail", function (args, ctx) {
    args = args.map(function (a) { return /^-\d+$/.test(a) ? "-n" + a.slice(1) : a; });
    var f = DA.flags(args, { values: ["-n"] }), n = parseInt(f.get("-n") || 10, 10);
    var ls = linesOf(inputOf(ctx, f._, "tail"));
    if (ls.length) ctx.out(ls.slice(-n));
    if (f.has("-f")) ctx.out("(follow mode: in a real terminal this keeps watching — press Ctrl+C to stop)", "dim");
  }, { help: "last lines of a file" });
  cmd("wc", function (args, ctx) {
    var f = DA.flags(args), t = inputOf(ctx, f._, "wc"), ls = linesOf(t);
    var words = t.split(/\s+/).filter(Boolean).length;
    var name = f._[0] ? " " + f._[0] : "";
    if (f.has("-l")) ctx.out(ls.length + name);
    else if (f.has("-w")) ctx.out(words + name);
    else ctx.out(DA.lpad(ls.length, 3) + " " + DA.lpad(words, 3) + " " + DA.lpad(t.length, 4) + name);
  }, { help: "count lines and words" });

  cmd("grep", function (args, ctx) {
    var f = DA.flags(args, { values: ["-e", "-m", "-A", "-B", "-C"] });
    var pat = f.get("-e") || f._.shift();
    if (pat == null) { ctx.err("usage: grep [-i] [-n] [-v] [-r] [-c] PATTERN [FILE...]"); return 2; }
    var re;
    try { re = new RegExp(f.has("-F") ? pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pat.replace(/\\\|/g, "|"), f.has("-i") ? "i" : ""); }
    catch (e) { ctx.err("grep: invalid pattern"); return 2; }
    var w = ctx.world, found = 0, files = f._;
    var sources = [];
    if (f.has("-r", "-R")) {
      (files.length ? files : ["."]).forEach(function (d) {
        var base = w.abs(d);
        w.fs.walk(base).forEach(function (rel) {
          var n = w.fs.get(base === "/" ? "/" + rel : base + "/" + rel);
          if (n && w.canRead(n)) sources.push([(d === "." ? "" : d.replace(/\/$/, "") + "/") + rel, n.content]);
        });
      });
    } else if (files.length) {
      files.forEach(function (fl) {
        var t = inputOf({ world: w, stdin: null, err: ctx.err.bind(ctx) }, [fl], "grep");
        sources.push([fl, t]);
      });
    } else sources.push(["", ctx.stdin || ""]);
    var multi = sources.length > 1 || f.has("-r", "-R");
    sources.forEach(function (src) {
      var count = 0;
      linesOf(src[1]).forEach(function (l, i) {
        var hit = re.test(l);
        if (f.has("-v")) hit = !hit;
        if (!hit) return;
        count++; found++;
        if (f.has("-c") || f.has("-l")) return;
        var segs = [];
        if (multi) segs.push([src[0] + ":", "chg"]);
        if (f.has("-n")) segs.push([(i + 1) + ":", "ok"]);
        if (!f.has("-v") && !ctx.piped) {
          var m = l.match(new RegExp(re.source, re.flags + "g")) || [], rest = l, k;
          m.forEach(function (mt) { k = rest.indexOf(mt); segs.push([rest.slice(0, k), ""]); segs.push([mt, "err b"]); rest = rest.slice(k + mt.length); });
          segs.push([rest, ""]);
        } else segs.push([l, ""]);
        ctx.out([segs]);
      });
      if (f.has("-c")) ctx.out((multi ? src[0] + ":" : "") + count);
      if (f.has("-l") && count) ctx.out(src[0]);
    });
    return found ? 0 : 1;
  }, { help: "search text for a pattern" });

  cmd("sort", function (args, ctx) {
    var f = DA.flags(args, { values: ["-k", "-t"] }), ls = linesOf(inputOf(ctx, f._, "sort"));
    var key = f.get("-k") ? parseInt(f.get("-k"), 10) - 1 : -1;
    function k(l) { return key >= 0 ? (l.trim().split(/\s+/)[key] || "") : l; }
    ls.sort(function (a, b) {
      if (f.has("-n", "-h")) return parseFloat(k(a)) - parseFloat(k(b));
      return k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0;
    });
    if (f.has("-r")) ls.reverse();
    ctx.out(ls);
  }, { help: "sort lines" });
  cmd("tr", function (args, ctx) {
    var f = DA.flags(args), sets = f._;
    var CLASSES = { "[:lower:]": "a-z", "[:upper:]": "A-Z", "[:digit:]": "0-9", "[:alpha:]": "a-zA-Z", "[:alnum:]": "a-zA-Z0-9", "[:space:]": " \t\n\r", "[:blank:]": " \t", "[:punct:]": "!-/:-@[-`{-~" };
    function expand(s) {
      s = String(s || "");
      Object.keys(CLASSES).forEach(function (c) { s = s.split(c).join(CLASSES[c]); });
      s = s.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\r/g, "\r").replace(/\\\\/g, "\\");
      var out = [];
      for (var i = 0; i < s.length; i++) {
        if (s[i + 1] === "-" && i + 2 < s.length) {
          var a = s.charCodeAt(i), b = s.charCodeAt(i + 2);
          for (var c = a; c <= b; c++) out.push(String.fromCharCode(c));
          i += 2;
        } else out.push(s[i]);
      }
      return out;
    }
    if (!sets.length) { ctx.out("tr: missing operand\nTry 'tr --help' for more information.", "err"); return 1; }
    if (ctx.stdin == null) { ctx.out("tr: reading from a terminal is not simulated; pipe input in, e.g. echo hi | tr a-z A-Z", "err"); return 1; }
    var input = String(ctx.stdin), del = f.has("-d"), sq = f.has("-s");
    var s1 = expand(sets[0]), s2 = sets[1] != null ? expand(sets[1]) : null;
    if (!del && !sq && !s2) { ctx.out("tr: missing operand after '" + sets[0] + "'\nTwo strings must be given when translating.", "err"); return 1; }
    var res = "";
    if (del) {
      for (var i = 0; i < input.length; i++) if (s1.indexOf(input[i]) < 0) res += input[i];
      if (sq && s2) { var t = res; res = ""; for (var j = 0; j < t.length; j++) if (!(s2.indexOf(t[j]) >= 0 && res[res.length - 1] === t[j])) res += t[j]; }
    } else {
      var map = {};
      if (s2) for (var k = 0; k < s1.length; k++) map[s1[k]] = s2[Math.min(k, s2.length - 1)];
      var sqset = s2 || s1;
      for (var m = 0; m < input.length; m++) {
        var ch = map.hasOwnProperty(input[m]) ? map[input[m]] : input[m];
        if (sq && sqset.indexOf(ch) >= 0 && res[res.length - 1] === ch) continue;
        res += ch;
      }
    }
    ctx.out(res.replace(/\n$/, ""));
  }, { help: "translate or delete characters", group: "text" });
  cmd("uniq", function (args, ctx) {
    var f = DA.flags(args), ls = linesOf(inputOf(ctx, f._, "uniq")), out = [], prev = null, c = 0;
    ls.forEach(function (l) {
      if (l === prev) { c++; return; }
      if (prev !== null) out.push(f.has("-c") ? DA.lpad(c, 7) + " " + prev : prev);
      prev = l; c = 1;
    });
    if (prev !== null) out.push(f.has("-c") ? DA.lpad(c, 7) + " " + prev : prev);
    ctx.out(out);
  }, { help: "remove repeated lines" });
  /* sed: s///, d, p, q, a/i/c, addresses (N, $, /re/, ranges), -n -i -E -e */
  function sedParse(script, ere) {
    var cmds = [], i = 0, S = script;
    function toRe(src, flags) { if (!ere) src = src.replace(/\\\(/g, "\u0001").replace(/\\\)/g, "\u0002").replace(/\\\{/g, "\u0003").replace(/\\\}/g, "\u0004").replace(/\\\+/g, "\u0005").replace(/\\\?/g, "\u0006").replace(/\\\|/g, "\u0007").replace(/([()+?{}|])/g, "\\$1").replace(/\u0001/g, "(").replace(/\u0002/g, ")").replace(/\u0003/g, "{").replace(/\u0004/g, "}").replace(/\u0005/g, "+").replace(/\u0006/g, "?").replace(/\u0007/g, "|"); return new RegExp(src, flags); }
    function delim(d) { var out = "", esc = false; while (i < S.length) { var c = S[i++]; if (esc) { out += (c === d ? "" : "\\") + c; esc = false; continue; } if (c === "\\") { esc = true; continue; } if (c === d) return out; out += c; } throw new Error("unterminated `s' command"); }
    function addr() {
      var c = S[i];
      if (/\d/.test(c)) { var m = /^\d+/.exec(S.slice(i)); i += m[0].length; return { line: +m[0] }; }
      if (c === "$") { i++; return { last: true }; }
      if (c === "/" || c === "\\") { if (c === "\\") i++; var d = S[i++]; return { re: toRe(delim(d), "") }; }
      return null;
    }
    while (i < S.length) {
      while (i < S.length && /[\s;]/.test(S[i])) i++;
      if (i >= S.length) break;
      var a1 = addr(), a2 = null;
      if (a1 && S[i] === ",") { i++; a2 = addr(); if (!a2) throw new Error("unexpected `,'"); }
      while (S[i] === " ") i++;
      var neg = false; if (S[i] === "!") { neg = true; i++; }
      var op = S[i++], c = { a1: a1, a2: a2, neg: neg, op: op, inRange: false };
      if (op === "s") {
        var d = S[i++], pat = delim(d), rep = delim(d), fl = /^[gIip0-9]*/.exec(S.slice(i))[0]; i += fl.length;
        c.re = toRe(pat, (fl.indexOf("g") >= 0 ? "g" : "") + (/[Ii]/.test(fl) ? "i" : "")); c.rep = rep; c.print = fl.indexOf("p") >= 0; c.nth = +(fl.replace(/\D/g, "")) || 0;
      } else if (op === "a" || op === "i" || op === "c") {
        var rest = S.slice(i).replace(/^\\?\s*/, ""); c.text = rest; i = S.length;
      } else if (["d", "p", "q", "="].indexOf(op) < 0) throw new Error("unknown command: `" + op + "'");
      cmds.push(c);
    }
    return cmds;
  }
  function sedRun(cmds, text, quiet) {
    var lines = linesOf(text), out = [];
    function hit(a, ln, idx) { return a.line != null ? idx + 1 === a.line : a.last ? idx === lines.length - 1 : a.re.test(ln); }
    for (var n = 0; n < lines.length; n++) {
      var ln = lines[n], deleted = false, before = [], after = [], quit = false;
      for (var k = 0; k < cmds.length && !deleted; k++) {
        var c = cmds[k], m;
        if (!c.a1) m = true;
        else if (!c.a2) m = hit(c.a1, ln, n);
        else if (c.inRange) { m = true; if (c.a2.line != null ? n + 1 >= c.a2.line : hit(c.a2, ln, n)) c.inRange = false; }
        else if (hit(c.a1, ln, n)) { m = true; c.inRange = !(c.a2.line != null && n + 1 >= c.a2.line); }
        else m = false;
        if (c.neg) m = !m;
        if (!m) continue;
        if (c.op === "d") deleted = true;
        else if (c.op === "p") out.push(ln);
        else if (c.op === "=") out.push(String(n + 1));
        else if (c.op === "q") quit = true;
        else if (c.op === "a") after.push(c.text);
        else if (c.op === "i") before.push(c.text);
        else if (c.op === "c") { before.push(c.text); deleted = true; }
        else if (c.op === "s") {
          c.re.lastIndex = 0; var cnt = 0, did = false;
          var rep = function () { var g = arguments; cnt++; if (c.nth && cnt !== c.nth) return g[0]; did = true; return c.rep.replace(/\\(\d)|&|\\n|\\t/g, function (x, d) { return x === "&" ? g[0] : x === "\\n" ? "\n" : x === "\\t" ? "\t" : (g[+d] || ""); }); };
          ln = ln.replace(c.re, rep);
          if (did && c.print) out.push(ln);
        }
        if (quit) break;
      }
      out = out.concat(before);
      if (!deleted && !quiet) out.push(ln);
      out = out.concat(after);
      if (quit) break;
    }
    return out;
  }
  cmd("sed", function (args, ctx) {
    var w = ctx.world, scripts = [], files = [], inPlace = false, quiet = false, ere = false;
    for (var a = 0; a < args.length; a++) {
      var x = args[a];
      if (x === "-e" || x === "--expression") { scripts.push(args[++a] || ""); continue; }
      if (x === "-n" || x === "--quiet" || x === "--silent") { quiet = true; continue; }
      if (x === "-E" || x === "-r" || x === "--regexp-extended") { ere = true; continue; }
      if (/^-i/.test(x) || /^--in-place/.test(x)) { inPlace = true; continue; }
      if (/^-[nEri]+$/.test(x)) { if (/n/.test(x)) quiet = true; if (/[Er]/.test(x)) ere = true; if (/i/.test(x)) inPlace = true; continue; }
      if (!scripts.length && !files.length) { scripts.push(x); continue; }
      files.push(x);
    }
    if (!scripts.length) { ctx.err("Usage: sed [-n] [-i] [-E] 'SCRIPT' [FILE...]\n  Examples:  sed 's/old/new/g' file.txt     sed -i '/pattern/d' file.txt     sed -n '5,10p' file.txt"); return 1; }
    var cmds;
    try { cmds = sedParse(scripts.join("\n"), ere); } catch (e) { ctx.err("sed: -e expression #1: " + e.message); return 1; }
    if (inPlace) {
      if (!files.length) { ctx.err("sed: no input files"); return 1; }
      var code = 0;
      files.forEach(function (f) {
        var p = w.abs(f), n = w.fs.get(p);
        if (!n) { ctx.err("sed: can't read " + f + ": No such file or directory"); code = 2; return; }
        if (!w.canRead(n)) { ctx.err("sed: couldn't open file " + f + ": Permission denied"); code = 4; return; }
        var par = w.fs.parent(p);
        if (!w.canWrite(n) || (par.dir && !w.canWrite(par.dir))) { ctx.err("sed: couldn't open temporary file " + p.replace(/[^/]*$/, "") + "sed" + DA.hex(6) + ": Permission denied\n  Hint: this file belongs to " + n.owner + " — try  sudo sed -i ..."); code = 4; return; }
        cmds.forEach(function (c) { c.inRange = false; });
        var res = sedRun(cmds, n.content || "", quiet);
        w.fs.write(p, res.length ? res.join("\n") + "\n" : "", { owner: n.owner, mode: n.mode });
      });
      w.changed("fs");
      return code;
    }
    var txt = inputOf(ctx, files, "sed");
    ctx.out(sedRun(cmds, txt, quiet));
    return 0;
  }, { help: "find & replace / delete lines in text (stream editor)" });

  cmd("cut", function (args, ctx) {
    var f = DA.flags(args, { values: ["-d", "-f"] }), d = f.get("-d") || "\t", fld = String(f.get("-f") || "1").split(",").map(function (x) { return parseInt(x, 10) - 1; });
    ctx.out(linesOf(inputOf(ctx, f._, "cut")).map(function (l) { var p = l.split(d); return fld.map(function (i) { return p[i] || ""; }).join(d); }));
  }, { help: "cut columns out of lines" });
  cmd("awk", function (args, ctx) {
    var f = DA.flags(args, { values: ["-F"] }), prog = f._.shift() || "", m = /\{\s*print\s+([^}]*)\}/.exec(prog);
    var cond = prog.split("{")[0].trim(), sep = f.get("-F");
    if (!m) { ctx.err("awk: this practice machine supports  awk '{print $1}'  style programs"); return 2; }
    var fields = m[1].split(",").map(function (s) { return s.trim(); });
    ctx.out(linesOf(inputOf(ctx, f._, "awk")).filter(function (l) {
      if (!cond) return true;
      var cm = /^\/(.*)\/$/.exec(cond);
      return cm ? new RegExp(cm[1]).test(l) : true;
    }).map(function (l) {
      var p = sep ? l.split(sep) : l.trim().split(/\s+/);
      return fields.map(function (x) { if (x === "$0") return l; if (x === "NF") return p.length; var mm = /^\$(\d+|NF)$/.exec(x); return mm ? (mm[1] === "NF" ? p[p.length - 1] : p[parseInt(mm[1], 10) - 1] || "") : x.replace(/^"|"$/g, ""); }).join(" ");
    }));
  }, { help: "print columns of text" });
  cmd("tee", function (args, ctx) {
    var f = DA.flags(args), t = ctx.stdin || "", w = ctx.world;
    f._.forEach(function (p) { w.fs.write(w.abs(p), t, { append: f.has("-a") }); });
    ctx.out(linesOf(t));
  }, { help: "write input to a file and the screen" });

  cmd("find", function (args, ctx) {
    var w = ctx.world, start = args[0] && args[0][0] !== "-" ? args[0] : ".", rest = start === args[0] ? args.slice(1) : args;
    var name = null, type = null, size = null, iname = false;
    for (var i = 0; i < rest.length; i++) {
      if (rest[i] === "-name" || rest[i] === "-iname") { iname = rest[i] === "-iname"; name = rest[++i]; }
      else if (rest[i] === "-type") type = rest[++i];
      else if (rest[i] === "-size") size = rest[++i];
    }
    var base = w.abs(start), re = name ? new RegExp(DA.globRe(name).source, iname ? "i" : "") : null, out = [];
    var minSize = 0;
    if (size) { var sm = /^\+(\d+)([kMG]?)$/.exec(size); if (sm) minSize = parseInt(sm[1], 10) * ({ k: 1024, M: 1048576, G: 1073741824 }[sm[2]] || 512); }
    (function rec(p, shown) {
      var n = w.fs.get(p);
      if (!n) return;
      var nm = p.split("/").pop() || "/";
      var ok = (!re || re.test(nm)) && (!type || (type === "d" ? n.type === "dir" : n.type === "file")) && (!minSize || (n.type === "file" && w.fs.size(n) > minSize));
      if (ok) out.push(shown);
      if (n.type === "dir") {
        if (!w.canRead(n)) { ctx.err("find: '" + shown + "': Permission denied"); return; }
        Object.keys(n.children).sort().forEach(function (k) { rec((p === "/" ? "" : p) + "/" + k, (shown === "/" ? "" : shown) + "/" + k); });
      }
    })(base, start);
    if (!w.fs.get(base)) { ctx.err("find: '" + start + "': No such file or directory"); return 1; }
    ctx.out(out);
  }, { help: "find files by name or size" });

  cmd("chmod", function (args, ctx) {
    var f = DA.flags(args), w = ctx.world;
    var mode = f._.shift();
    if (!mode || !f._.length) { ctx.err("chmod: missing operand\n  Example: chmod +x script.sh   or   chmod 600 secret.txt"); return 1; }
    var code = 0;
    f._.forEach(function (p) {
      var n = w.fs.get(w.abs(p));
      if (!n) { ctx.err("chmod: cannot access '" + p + "': No such file or directory"); code = 1; return; }
      if (w.user !== "root" && n.owner !== w.user) { ctx.err("chmod: changing permissions of '" + p + "': Operation not permitted"); code = 1; return; }
      if (/^[0-7]{3,4}$/.test(mode)) n.mode = parseInt(mode.slice(-3), 8);
      else {
        var m = /^([ugoa]*)([+-=])([rwx]+)$/.exec(mode);
        if (!m) { ctx.err("chmod: invalid mode: '" + mode + "'"); code = 1; return; }
        var who = m[1] || "a", bits = 0;
        m[3].split("").forEach(function (c) {
          var b = { r: 4, w: 2, x: 1 }[c];
          if (/[ua]/.test(who)) bits |= b << 6;
          if (/[ga]/.test(who)) bits |= b << 3;
          if (/[oa]/.test(who)) bits |= b;
        });
        if (m[2] === "+") n.mode |= bits; else if (m[2] === "-") n.mode &= ~bits; else n.mode = bits;
      }
      w.changed("fs");
    });
    return code;
  }, { help: "change who may read/write/run a file" });
  cmd("chown", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args), owner = (f._.shift() || "").split(":")[0];
    if (w.user !== "root") { ctx.err("chown: changing ownership: Operation not permitted\n  Hint: changing the owner needs  sudo chown ..."); return 1; }
    if (!w.users()[owner]) { ctx.err("chown: invalid user: '" + owner + "'"); return 1; }
    f._.forEach(function (p) {
      var abs = w.abs(p), n = w.fs.get(abs);
      if (!n) return ctx.err("chown: cannot access '" + p + "': No such file or directory");
      (function rec(x) { x.owner = owner; if (f.has("-R") && x.type === "dir") for (var k in x.children) rec(x.children[k]); })(n);
    });
    w.changed("fs");
  }, { help: "change a file's owner" });
  cmd("stat", function (args, ctx) {
    var w = ctx.world, n = w.fs.get(w.abs(args[0] || "."));
    if (!n) { ctx.err("stat: cannot statx '" + args[0] + "': No such file or directory"); return 1; }
    ctx.out(["  File: " + args[0], "  Size: " + w.fs.size(n) + "    " + (n.type === "dir" ? "directory" : "regular file"),
      "Access: (" + ("0" + n.mode.toString(8)).slice(-4) + "/" + fmtMode(n) + ")  Uid: ( " + n.owner + ")"]);
  }, { help: "file details" });

  World_users();
  function World_users() {
    DA.World.prototype.users = function () {
      var t = this.fs.read("/etc/passwd") || "", u = {};
      linesOf(t).forEach(function (l) { var p = l.split(":"); u[p[0]] = { uid: p[2], home: p[5] }; });
      return u;
    };
  }
  cmd("whoami", function (args, ctx) { ctx.out(ctx.world.user); }, { help: "show your user name" });
  cmd("id", function (args, ctx) {
    var w = ctx.world, name = args[0] || w.user, u = w.users()[name];
    if (!u) { ctx.err("id: '" + name + "': no such user"); return 1; }
    var groups = (w.groups && w.groups[name]) || [];
    ctx.out("uid=" + u.uid + "(" + name + ") gid=" + u.uid + "(" + name + ") groups=" + u.uid + "(" + name + ")" + groups.map(function (g) { return "," + g; }).join(""));
  }, { help: "show user and groups" });
  cmd("useradd", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-s", "-G", "-d"] }), name = f._[0];
    if (w.user !== "root") { ctx.err("useradd: Permission denied.\n  Hint: adding users needs  sudo useradd ..."); return 1; }
    if (!name) { ctx.err("usage: useradd [-m] NAME"); return 2; }
    if (w.users()[name]) { ctx.err("useradd: user '" + name + "' already exists"); return 9; }
    var uid = 1000 + Object.keys(w.users()).length;
    w.fs.write("/etc/passwd", name + ":x:" + uid + ":" + uid + "::/home/" + name + ":" + (f.get("-s") || "/bin/bash") + "\n", { append: true, owner: "root" });
    if (f.has("-m")) { w.fs.mkdirp("/home/" + name, name); w.fs.get("/home/" + name).mode = 488; }
    w.changed("fs");
  }, { help: "add a user (needs sudo)", group: "Linux" });
  cmd("usermod", function (args, ctx) {
    args = [].concat.apply([], args.map(function (x) { return /^-aG$|^-Ga$/.test(x) ? ["-a", "-G"] : [x]; }));
    var w = ctx.world, f = DA.flags(args, { values: ["-G", "-g"] }), name = f._[0];
    if (w.user !== "root") { ctx.err("usermod: Permission denied."); return 1; }
    if (!w.users()[name]) { ctx.err("usermod: user '" + name + "' does not exist"); return 6; }
    w.groups = w.groups || {};
    var gs = String(f.get("-G") || "").split(",").filter(Boolean);
    w.groups[name] = f.has("-a") ? (w.groups[name] || []).concat(gs) : gs;
    w.changed("fs");
  }, { help: "change a user (needs sudo)" });
  cmd("groups", function (args, ctx) { var w = ctx.world, n = args[0] || w.user; ctx.out([n].concat((w.groups && w.groups[n]) || []).join(" ")); }, { help: "show groups" });
  cmd("su", function (args, ctx) { ctx.err("su: this practice machine uses  sudo <command>  to run one command as root."); return 1; }, { hidden: true });
  cmd("hostname", function (args, ctx) { ctx.out(ctx.world.host); }, { help: "machine name" });
  cmd("date", function (args, ctx) {
    var d = new Date(), fmt = (args.filter(function (a) { return a[0] === "+"; })[0] || "").slice(1);
    if (!fmt) { ctx.out(d.toUTCString().replace("GMT", "UTC")); return 0; }
    var p2 = function (n) { return (n < 10 ? "0" : "") + n; }, days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], mons = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var map = { Y: d.getUTCFullYear(), m: p2(d.getUTCMonth() + 1), d: p2(d.getUTCDate()), H: p2(d.getUTCHours()), M: p2(d.getUTCMinutes()), S: p2(d.getUTCSeconds()), s: Math.floor(d / 1000), a: days[d.getUTCDay()], b: mons[d.getUTCMonth()], Z: "UTC", z: "+0000", "%": "%" };
    map.F = map.Y + "-" + map.m + "-" + map.d; map.T = map.H + ":" + map.M + ":" + map.S;
    ctx.out(fmt.replace(/%([A-Za-z%])/g, function (m, k) { return map[k] != null ? String(map[k]) : m; }));
    return 0;
  }, { help: "current date and time (date +%F for 2026-12-11)" });
  cmd("uname", function (args, ctx) { ctx.out(args[0] === "-a" ? "Linux " + ctx.world.host + " 6.8.0-45-generic #45-Ubuntu SMP x86_64 GNU/Linux" : "Linux"); }, { help: "system info" });
  cmd("uptime", function (args, ctx) { ctx.out(" 09:30:01 up 3 days,  2:14,  1 user,  load average: " + ctx.world.load().join(", ")); }, { help: "how long the machine has run" });
  cmd(["sleep", "true", ":"], function () { return 0; }, { hidden: true });
  cmd("false", function () { return 1; }, { hidden: true });
  cmd("exit", function (args, ctx) { ctx.out("(This is a practice terminal — there is nothing to log out of. Keep going!)", "dim"); return parseInt(args[0] || "0", 10); }, { hidden: true });
  cmd("history", function (args, ctx) { ctx.out(ctx.world.history.map(function (h, i) { return DA.lpad(i + 1, 5) + "  " + h; })); }, { help: "commands you ran" });
  cmd("env", function (args, ctx) { var e = ctx.world.env; ctx.out(Object.keys(e).filter(function (k) { return /^[A-Z_][A-Z0-9_]*$/.test(k); }).map(function (k) { return k + "=" + e[k]; })); }, { help: "environment variables" });
  cmd("export", function (args, ctx) {
    args.forEach(function (a) { var i = a.indexOf("="); if (i > 0) ctx.world.env[a.slice(0, i)] = a.slice(i + 1); });
  }, { help: "set an environment variable" });
  cmd("unset", function (args, ctx) { args.forEach(function (a) { delete ctx.world.env[a]; }); }, { hidden: true });
  cmd("printf", function (args, ctx) {
    if (!args.length) { ctx.err("printf: usage: printf format [arguments]"); return 2; }
    var fmt = args[0], rest = args.slice(1), out = "", i = 0;
    function esc(s) { return s.replace(/\\(n|t|\\|r|0)/g, function (m, c) { return { n: "\n", t: "\t", "\\": "\\", r: "\r", "0": "" }[c]; }); }
    do {
      out += esc(fmt).replace(/%(-?\d*)(?:\.(\d+))?([sdfx%])/g, function (m, w, p, t) {
        if (t === "%") return "%";
        var v = rest[i++]; if (v === undefined) v = t === "s" ? "" : "0";
        var s = t === "d" ? String(parseInt(v, 10) || 0) : t === "f" ? (parseFloat(v) || 0).toFixed(p ? +p : 6) : t === "x" ? (parseInt(v, 10) || 0).toString(16) : String(v);
        var width = Math.abs(parseInt(w || "0", 10));
        return w && w[0] === "-" ? DA.pad(s, width) : DA.lpad(s, width);
      });
    } while (i < rest.length && /%[sdfx]/.test(fmt));
    var lines = out.split("\n");
    if (lines[lines.length - 1] === "") lines.pop(); else ctx.noNewline = true;
    lines.forEach(function (l) { ctx.out(l); });
  }, { help: "print formatted text" });
  cmd("which", function (args, ctx) {
    var code = 0;
    args.forEach(function (a) { if (DA.commands[a]) ctx.out("/usr/bin/" + a); else code = 1; });
    return code;
  }, { help: "where a command lives" });
  cmd(["bash", "sh"], function (args, ctx) {
    if (!args.length) { ctx.out("(You are already in a shell. To run a script:  bash script.sh)", "dim"); return 0; }
    if (args[0] === "-c") return ctx.world.runScriptText(args[1] || "", args.slice(2), ctx);
    var w = ctx.world, n = w.fs.get(w.abs(args[0]));
    if (!n) { ctx.err("bash: " + args[0] + ": No such file or directory"); return 127; }
    return w.runScriptText(n.content, args.slice(1), ctx);
  }, { help: "run a script" });
  cmd(["nano", "vim", "vi", "edit", "code"], function (args, ctx) {
    var w = ctx.world;
    if (!args[0]) { ctx.err("Usage: nano <file>"); return 1; }
    var p = w.abs(args[0]), n = w.fs.get(p);
    if (n && n.type === "dir") { ctx.err(args[0] + " is a directory"); return 1; }
    var par = w.fs.parent(p);
    if (!par.dir) { ctx.err("[ Directory '" + p.slice(0, p.lastIndexOf("/")) + "' does not exist ]"); return 1; }
    if ((n && !w.canWrite(n)) || (!n && !w.canWrite(par.dir))) {
      ctx.out("[ " + args[0] + " is read-only for you — saving will need  sudo nano " + args[0] + " ]", "warn");
      if (!n) return 1;
    }
    ctx.openEditor = { path: p, readOnly: n ? !w.canWrite(n) : false, asRoot: w.user === "root" };
    ctx.out("Opened " + args[0] + " in the editor. Press Save (or Ctrl+S) when you are done.", "dim");
  }, { help: "edit a file (opens an easy editor)" });

  /* --------------------------------------------------------- man pages */
  DA.man = {
    ls: "List what is in a folder.  -l long details, -a include hidden files, -h human sizes.",
    cd: "Change the folder you are in.  cd ..  goes up one level, cd ~ goes home.",
    pwd: "Print the full path of the folder you are in.",
    mkdir: "Make a folder.  -p also makes any missing parent folders.",
    cat: "Print a file's contents to the screen.",
    grep: "Search for text.  -i ignore case, -n line numbers, -r search folders, -v show lines that do NOT match, -c count.",
    chmod: "Change permissions.  chmod +x file makes it runnable; chmod 600 file = only the owner can read/write.",
    rm: "Delete files.  -r deletes folders too. There is no recycle bin on Linux — be careful!",
    sed: "Stream editor: find & replace text.  sed 's/old/new/g' file  prints the result;  sed -i  edits the file in place;  sed '/word/d'  deletes matching lines.",
    systemctl: "Control services (programs that run in the background).  status / start / stop / restart / enable.",
    ps: "List running processes.  ps aux shows everything.",
    df: "Disk free: how full each disk is.  -h human sizes.",
    du: "Disk usage of files and folders.  du -sh * shows the size of each item here.",
    curl: "Fetch a web address.  -I shows only the response headers, -v shows the whole conversation.",
    ping: "Check whether another machine answers over the network.",
    dig: "Ask DNS which IP address a name points to.",
    ss: "Show network sockets.  ss -tulpn lists which programs are listening on which ports.",
    git: "Version control: save snapshots (commits) of your project and share them.",
    docker: "Run apps inside containers — small sealed boxes with everything the app needs.",
    kubectl: "Talk to a Kubernetes cluster: run, scale, update and debug apps.",
    terraform: "Describe cloud infrastructure in files, then let Terraform build it.",
    aws: "Control Amazon Web Services from the terminal.",
    ansible: "Run the same change on many servers at once.",
    "ansible-playbook": "Run a playbook (a YAML list of tasks) against servers in an inventory.",
    promql: "Query metrics (numbers measured over time), like Prometheus does.",
    nano: "A simple text editor. On this site it opens a friendly editor panel.",
    tail: "Show the last lines of a file.  -n 20 for twenty lines.",
    find: "Find files.  find /var/log -name '*.log'   or   find / -size +100M",
    sudo: "Run one command as the administrator (root).",
    trivy: "Scan a container image for known security problems (CVEs).",
    gitleaks: "Scan a git repository for secrets like passwords and API keys.",
    ufw: "Uncomplicated firewall: allow or deny network ports."
  };
  cmd(["man", "tldr"], function (args, ctx) {
    var c = args[0];
    if (!c) { ctx.err("What manual page do you want?  e.g.  man ls"); return 1; }
    if (DA.man[c]) { ctx.out([[c, "b info"], [" — " + DA.man[c], ""]]); return 0; }
    if (DA.commands[c]) { ctx.out([[c, "b info"], [" — " + (DA.commands[c].help || "no summary yet"), ""]]); return 0; }
    ctx.err("No manual entry for " + c);
    return 16;
  }, { help: "plain-English help for a command" });

  /* ------------------------------------------------ processes & services */
  DA.World.prototype.load = function () {
    var base = 0.12 + this.procs.reduce(function (a, p) { return a + (p.cpu || 0) / 100; }, 0);
    return [base.toFixed(2), (base * 0.9).toFixed(2), (base * 0.8).toFixed(2)];
  };
  DA.World.prototype.allProcs = function () {
    var w = this, list = [
      { pid: 1, user: "root", cpu: 0, mem: 0.3, cmd: "/sbin/init" },
      { pid: 412, user: "root", cpu: 0, mem: 0.2, cmd: "/usr/sbin/cron -f" },
      { pid: 530, user: "root", cpu: 0, mem: 0.4, cmd: "sshd: /usr/sbin/sshd -D" }
    ];
    Object.keys(w.services).forEach(function (k) {
      var s = w.services[k];
      if (s.active) list.push({ pid: s.pid, user: s.user || "root", cpu: s.cpu || 0.3, mem: s.mem || 1.1, cmd: s.cmd || k, svc: k });
    });
    w.procs.forEach(function (p) { list.push(p); });
    list.push({ pid: 1201, user: w.user, cpu: 0, mem: 0.1, cmd: "-bash" });
    return list;
  };
  cmd("ps", function (args, ctx) {
    var w = ctx.world, list = w.allProcs();
    if (args.join(" ").indexOf("aux") >= 0 || args.indexOf("-ef") >= 0) {
      var rows = [["USER", "PID", "%CPU", "%MEM", "COMMAND"]];
      list.forEach(function (p) { rows.push([p.user, p.pid, p.cpu.toFixed(1), p.mem.toFixed(1), p.cmd]); });
      ctx.out(DA.table(rows, 2));
    } else {
      ctx.out(DA.table([["PID", "TTY", "TIME", "CMD"], [1201, "pts/0", "00:00:00", "bash"], [w.pid + 3, "pts/0", "00:00:00", "ps"]], 2));
    }
  }, { help: "list running programs" });
  cmd("top", function (args, ctx) {
    var w = ctx.world, list = w.allProcs().slice().sort(function (a, b) { return b.cpu - a.cpu; });
    ctx.out("top - 09:30:01 up 3 days,  load average: " + w.load().join(", "), "b");
    ctx.out("MiB Mem :  " + w.mem.total + " total,  " + (w.mem.total - w.memUsed()) + " free,  " + w.memUsed() + " used");
    ctx.out("");
    var rows = [["PID", "USER", "%CPU", "%MEM", "COMMAND"]];
    list.slice(0, 10).forEach(function (p) { rows.push([p.pid, p.user, p.cpu.toFixed(1), p.mem.toFixed(1), p.cmd]); });
    ctx.out(DA.table(rows, 3));
    ctx.out("(snapshot — a real top keeps refreshing until you press q)", "dim");
  }, { help: "busiest programs right now" });
  DA.World.prototype.memUsed = function () {
    return Math.round(this.mem.used + this.allProcs().reduce(function (a, p) { return a + (p.mem || 0) * 40; }, 0) / 10);
  };
  cmd("kill", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args.map(function (a) { return a === "-9" ? "-KILL" : a; })), code = 0;
    f._.forEach(function (ps) {
      var pid = parseInt(ps, 10), found = false;
      Object.keys(w.services).forEach(function (k) {
        var s = w.services[k];
        if (s.active && s.pid === pid) {
          if (w.user !== "root" && (s.user || "root") !== w.user) { ctx.err("kill: (" + pid + ") - Operation not permitted"); code = 1; found = true; return; }
          s.active = false; s.killed = true; found = true;
        }
      });
      var before = w.procs.length;
      w.procs = w.procs.filter(function (p) {
        if (p.pid !== pid) return true;
        if (w.user !== "root" && p.user !== w.user) { ctx.err("kill: (" + pid + ") - Operation not permitted"); code = 1; return true; }
        return false;
      });
      if (w.procs.length !== before) found = true;
      if (!found) { ctx.err("kill: (" + ps + ") - No such process"); code = 1; }
    });
    w.changed("proc");
    return code;
  }, { help: "stop a program by its PID" });
  cmd("pkill", function (args, ctx) {
    var w = ctx.world, name = args[args.length - 1], n = 0;
    w.procs = w.procs.filter(function (p) { if (p.cmd.indexOf(name) >= 0) { n++; return false; } return true; });
    w.changed("proc");
    return n ? 0 : 1;
  }, { hidden: true });

  cmd("df", function (args, ctx) {
    var w = ctx.world, used = w.diskUsed(), tot = w.disk.total, h = args.indexOf("-h") >= 0;
    function f(x) { return h ? human(x) : Math.round(x / 1024); }
    var pct = Math.min(100, Math.round(used / tot * 100));
    var rows = [["/dev/sda1", f(tot), f(used), f(Math.max(0, tot - used)), pct + "%", "/"], ["tmpfs", f(512 * 1048576), f(0), f(512 * 1048576), "0%", "/run"]];
    var paths = args.filter(function (a) { return a[0] !== "-"; });
    if (paths.length) {
      var bad = paths.filter(function (p) { return !w.fs.exists(w.abs(p)); });
      if (bad.length) { ctx.err("df: " + bad[0] + ": No such file or directory"); return 1; }
      rows = paths.map(function (p) { var a = w.abs(p); return a === "/run" || a.indexOf("/run/") === 0 ? rows[1] : rows[0]; });
    }
    ctx.out(DA.table([["Filesystem", h ? "Size" : "1K-blocks", "Used", "Avail", "Use%", "Mounted on"]].concat(rows), 2));
  }, { help: "how full the disk is" });
  DA.World.prototype.diskUsed = function () { return this.disk.base + this.fs.size(this.fs.root); };
  cmd("du", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args), targets = f._.length ? f._ : ["."], rows = [];
    targets.forEach(function (t) {
      var n = w.fs.get(w.abs(t));
      if (!n) { ctx.err("du: cannot access '" + t + "': No such file or directory"); return; }
      if (!w.canRead(n)) { ctx.err("du: cannot read directory '" + t + "': Permission denied"); return; }
      var s = w.fs.size(n);
      rows.push([s, (f.has("-h") ? human(s) : Math.ceil(s / 1024)) + "\t" + t]);
    });
    if (!f.has("-s") && targets.length === 1) {
      var base = w.abs(targets[0]), n0 = w.fs.get(base);
      if (n0 && n0.type === "dir") {
        rows = Object.keys(n0.children).map(function (k) {
          var s = w.fs.size(n0.children[k]);
          return [s, (f.has("-h") ? human(s) : Math.ceil(s / 1024)) + "\t" + (targets[0] === "." ? "./" : targets[0].replace(/\/$/, "") + "/") + k];
        }).concat(rows);
      }
    }
    ctx.out(rows.map(function (r) { return r[1]; }));
  }, { help: "how much space files use" });
  cmd("free", function (args, ctx) {
    var w = ctx.world, u = w.memUsed(), t = w.mem.total, h = args.indexOf("-h") >= 0;
    function f(x) { return h ? (x >= 1024 ? (x / 1024).toFixed(1) + "Gi" : x + "Mi") : x * 1024; }
    ctx.out(DA.table([["", "total", "used", "free", "available"], ["Mem:", f(t), f(u), f(t - u), f(t - u + 200)], ["Swap:", f(0), f(0), f(0), ""]], 3));
  }, { help: "memory use" });

  /* packages */
  DA.pkgs = {
    nginx: { service: "nginx", port: 80, cmd: "nginx: master process /usr/sbin/nginx", user: "root", files: { "/etc/nginx/nginx.conf": "user www-data;\nworker_processes auto;\nhttp {\n  include /etc/nginx/sites-enabled/*;\n}\n", "/etc/nginx/sites-enabled/default": "server {\n  listen 80 default_server;\n  root /var/www/html;\n  index index.html;\n}\n", "/var/www/html/index.html": "<h1>Welcome to nginx!</h1>\n" } },
    htop: {}, tree: {}, jq: {}, unzip: {}, "net-tools": {}, ufw: {},
    redis: { service: "redis-server", port: 6379, cmd: "/usr/bin/redis-server 127.0.0.1:6379", user: "redis" },
    "redis-server": { alias: "redis" },
    postgresql: { service: "postgresql", port: 5432, cmd: "/usr/lib/postgresql/16/bin/postgres", user: "postgres" },
    docker: { note: "Docker is already available in the Docker labs." },
    python3: {}, nodejs: {}, ansible: {}, fail2ban: { service: "fail2ban", cmd: "/usr/bin/python3 /usr/bin/fail2ban-server", user: "root" }
  };
  cmd(["apt", "apt-get"], function (args, ctx) {
    var w = ctx.world, f = DA.flags(args), sub = f._[0];
    if (sub === "update") {
      if (w.user !== "root") { ctx.err("E: Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)\n  Hint: run it with sudo"); return 100; }
      ctx.out(["Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease", "Get:2 http://security.ubuntu.com/ubuntu noble-security InRelease [126 kB]", "Fetched 126 kB in 1s (210 kB/s)", "Reading package lists... Done"]);
      w.aptUpdated = true; return 0;
    }
    if (sub === "install" || sub === "remove" || sub === "purge") {
      if (w.user !== "root") { ctx.err("E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock, are you root?\n  Hint: installing software needs  sudo apt " + sub + " ..."); return 100; }
      var code = 0;
      f._.slice(1).forEach(function (name) {
        var p = DA.pkgs[name];
        if (p && p.alias) { name = p.alias; p = DA.pkgs[name]; }
        if (!p) { ctx.err("E: Unable to locate package " + name); code = 100; return; }
        if (sub !== "install") {
          if (!w.packages[name]) { ctx.out("Package '" + name + "' is not installed, so not removed"); return; }
          delete w.packages[name];
          if (p.service) delete w.services[p.service];
          ctx.out("Removing " + name + " ...");
          return;
        }
        if (w.packages[name]) { ctx.out(name + " is already the newest version."); return; }
        ctx.out(["Reading package lists... Done", "Setting up " + name + " ..."]);
        w.packages[name] = "1.0";
        Object.keys(p.files || {}).forEach(function (fp) { if (!w.fs.exists(fp)) w.fs.write(fp, p.files[fp], { owner: "root" }); });
        if (p.service) {
          w.services[p.service] = { active: true, enabled: true, pid: (w.pid += 13), port: p.port, cmd: p.cmd, user: p.user, logs: ["Started " + p.service + "."] };
          ctx.out("Created symlink /etc/systemd/system/multi-user.target.wants/" + p.service + ".service.");
        }
      });
      w.changed("svc");
      return code;
    }
    if (sub === "list") { Object.keys(w.packages).sort().forEach(function (k) { ctx.out(k + "/noble " + w.packages[k] + " amd64 [installed]"); }); return 0; }
    ctx.err("Usage: apt [update|install|remove|list] ...");
    return 1;
  }, { help: "install software (needs sudo)" });

  cmd("systemctl", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args), sub = f._[0], name = (f._[1] || "").replace(/\.service$/, "");
    if (sub === "list-units" || sub === "list-unit-files" || !sub) {
      var rows = [["UNIT", "LOAD", "ACTIVE", "SUB", "DESCRIPTION"]];
      Object.keys(w.services).forEach(function (k) { var s = w.services[k]; rows.push([k + ".service", "loaded", s.active ? "active" : (s.failed ? "failed" : "inactive"), s.active ? "running" : "dead", s.desc || k]); });
      ctx.out(DA.table(rows, 2));
      return 0;
    }
    if (sub === "daemon-reload") return 0;
    var s = w.services[name];
    if (!s) { ctx.err("Unit " + name + ".service could not be found." + (DA.pkgs[name] ? "\n  Hint: install it first:  sudo apt install " + name : "")); return 4; }
    if (sub === "status") {
      var state = s.active ? ["active (running)", "ok"] : s.failed ? ["failed (Result: exit-code)", "err"] : ["inactive (dead)", "dim"];
      ctx.out([[s.active ? "● " : "○ ", s.active ? "ok" : (s.failed ? "err" : "dim")], [name + ".service - " + (s.desc || name), "b"]]);
      ctx.out("     Loaded: loaded (/lib/systemd/system/" + name + ".service; " + (s.enabled ? "enabled" : "disabled") + ")");
      ctx.out([["     Active: ", ""], [state[0], state[1]]]);
      if (s.active) ctx.out("   Main PID: " + s.pid + " (" + (s.cmd || name).split(" ")[0].split("/").pop().replace(/:$/, "") + ")");
      ctx.out("");
      (s.logs || []).slice(-4).forEach(function (l) { ctx.out("Dec 11 09:30:01 " + w.host + " " + l, l.indexOf("rror") >= 0 || l.indexOf("ailed") >= 0 ? "err" : ""); });
      return s.active ? 0 : 3;
    }
    if (["start", "stop", "restart", "reload", "enable", "disable"].indexOf(sub) >= 0) {
      if (w.user !== "root") { ctx.err("Failed to " + sub + " " + name + ".service: Access denied\n  Hint: this needs  sudo systemctl " + sub + " " + name); return 1; }
      if (sub === "enable") { s.enabled = true; ctx.out("Created symlink /etc/systemd/system/multi-user.target.wants/" + name + ".service."); if (f.has("--now")) sub = "start"; else { w.changed("svc"); return 0; } }
      if (sub === "disable") { s.enabled = false; ctx.out("Removed /etc/systemd/system/multi-user.target.wants/" + name + ".service."); w.changed("svc"); return 0; }
      if (sub === "stop") { s.active = false; s.failed = false; s.logs.push("Stopped " + name + "."); w.changed("svc"); return 0; }
      var check = s.preStart ? s.preStart(w) : null;
      if (check) {
        s.active = false; s.failed = true; s.logs.push(check); s.logs.push(name + ".service: Failed with result 'exit-code'.");
        ctx.err("Job for " + name + ".service failed because the control process exited with error code.\nSee \"systemctl status " + name + ".service\" and \"journalctl -u " + name + "\" for details.");
        w.changed("svc");
        return 1;
      }
      s.active = true; s.failed = false; s.killed = false; s.pid = (w.pid += 17); s.restarts = (s.restarts || 0) + (sub === "restart" ? 1 : 0);
      s.logs.push((sub === "restart" ? "Restarted " : "Started ") + name + ".");
      if (s.onStart) s.onStart(w);
      w.changed("svc");
      return 0;
    }
    if (sub === "is-active") { ctx.out(s.active ? "active" : "inactive"); return s.active ? 0 : 3; }
    if (sub === "is-enabled") { ctx.out(s.enabled ? "enabled" : "disabled"); return s.enabled ? 0 : 1; }
    ctx.err("Unknown command verb " + sub + ".");
    return 1;
  }, { help: "start/stop/check services" });
  cmd("service", function (args, ctx) { return ctx.world.exec(["systemctl", args[1], args[0]], ctx); }, { hidden: true });
  cmd("journalctl", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-u", "-n"] }), name = (f.get("-u") || "").replace(/\.service$/, "");
    if (name) {
      var s = w.services[name];
      if (!s) { ctx.out("-- No entries --"); return 0; }
      ctx.out(s.logs.slice(-(parseInt(f.get("-n") || 50, 10))).map(function (l) { return "Dec 11 09:30:01 " + w.host + " " + name + "[" + (s.pid || 0) + "]: " + l; }));
      return 0;
    }
    ctx.out(linesOf(w.fs.read("/var/log/syslog") || ""));
  }, { help: "read service logs" });

  cmd("tar", function (args, ctx) {
    // "-czf" and "czf" are the same thing: a bundle of single-letter flags, f last.
    if (args[0] && /^-?[cxtzvjf]+$/.test(args[0]) && args[0].indexOf("f") >= 0) args = [args[0].replace(/^-/, "")].concat(args.slice(1));
    var w = ctx.world, f = DA.flags(args, { values: ["-f"] }), flags = args[0] && args[0][0] !== "-" ? args[0] : "";
    var create = f.has("-c") || flags.indexOf("c") >= 0, extract = f.has("-x") || flags.indexOf("x") >= 0, list = f.has("-t") || flags.indexOf("t") >= 0;
    var rest = flags ? args.slice(1) : f._;
    var archive = f.get("-f") || (flags ? rest.shift() : rest.shift());
    if (!archive) { ctx.err("tar: Refusing to write archive contents to terminal (missing -f option?)"); return 2; }
    if (create) {
      var items = {};
      rest.forEach(function (r) {
        var base = w.abs(r), n = w.fs.get(base);
        if (!n) { ctx.err("tar: " + r + ": Cannot stat: No such file or directory"); return; }
        if (n.type === "file") items[r] = n.content;
        else w.fs.walk(base).forEach(function (rel) { items[r.replace(/\/$/, "") + "/" + rel] = w.fs.read(base + "/" + rel); });
      });
      w.fs.write(w.abs(archive), "TAR:" + JSON.stringify(items));
      if (f.has("-v") || flags.indexOf("v") >= 0) ctx.out(Object.keys(items));
      return ctx.errs.length ? 2 : 0;
    }
    var t = w.fs.read(w.abs(archive));
    if (t == null) { ctx.err("tar: " + archive + ": Cannot open: No such file or directory"); return 2; }
    var data = {};
    try { data = JSON.parse(t.replace(/^TAR:/, "")); } catch (e) { ctx.err("tar: This does not look like a tar archive"); return 2; }
    if (list) { ctx.out(Object.keys(data)); return 0; }
    if (extract) { Object.keys(data).forEach(function (k) { w.fs.write(w.abs(k), data[k]); }); return 0; }
    ctx.err("tar: You must specify one of the '-c', '-x' or '-t' options");
    return 2;
  }, { help: "pack files into an archive" });
  cmd("ln", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args), src = f._[0], dst = f._[1];
    if (!src || !dst) { ctx.err("ln: missing file operand"); return 1; }
    var n = w.fs.get(w.abs(src));
    if (!n) { ctx.err("ln: failed to access '" + src + "': No such file or directory"); return 1; }
    var par = w.fs.parent(w.abs(dst));
    if (!par.dir) { ctx.err("ln: failed to create link '" + dst + "': No such file or directory"); return 1; }
    par.dir.children[par.name] = n;
    w.changed("fs");
  }, { help: "link a file to another name" });
})();
