/* CI/CD: GitHub-Actions-style pipelines that run when you git push, a tiny
   Jest-compatible test runner (runs your real JS tests), npm, and the gh CLI. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  /* ------------------------------------------------ mini test runner */
  // read(path) -> text|null ; list() -> [paths]
  function runTests(read, list, opts) {
    opts = opts || {};
    var lines = [], passed = 0, failed = 0, files = list().filter(function (p) { return /(^|\/)(__tests__\/.+\.js|[^/]+\.(test|spec)\.js)$/.test(p) && p.indexOf("node_modules/") < 0; }).sort();
    if (!files.length) return { ok: false, lines: [[["No tests found, exiting with code 1", "err"]], [["Hint: test files end in .test.js (for example math.test.js)", "dim"]]], passed: 0, failed: 0, none: true };
    function resolve(from, spec) {
      var base = from.split("/").slice(0, -1);
      spec.split("/").forEach(function (s) { if (s === "..") base.pop(); else if (s !== ".") base.push(s); });
      var p = base.filter(Boolean).join("/");
      var tries = [p, p + ".js", p + "/index.js"];
      for (var i = 0; i < tries.length; i++) if (read(tries[i]) != null) return tries[i];
      return null;
    }
    var assertLib = {
      equal: function (a, b, m) { if (a != b) throw new Error(m || "Expected values to be loosely equal:\n\n" + JSON.stringify(a) + " != " + JSON.stringify(b)); },
      strictEqual: function (a, b, m) { if (a !== b) throw new Error(m || "Expected values to be strictly equal:\n\n" + JSON.stringify(a) + " !== " + JSON.stringify(b)); },
      deepStrictEqual: function (a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(m || "Expected values to be deeply equal"); },
      ok: function (v, m) { if (!v) throw new Error(m || "The expression evaluated to a falsy value"); }
    };
    function load(path, cache, stack) {
      if (cache[path]) return cache[path].exports;
      if (stack.length > 30) throw new Error("require() nested too deeply");
      var mod = { exports: {} };
      cache[path] = mod;
      var src = read(path);
      var req = function (spec) {
        if (spec === "assert" || spec === "node:assert") return Object.assign(function (v, m) { assertLib.ok(v, m); }, assertLib);
        if (spec[0] !== ".") throw new Error("Cannot find module '" + spec + "' from '" + path + "'");
        var r = resolve(path, spec);
        if (!r) throw new Error("Cannot find module '" + spec + "' from '" + path + "'");
        return load(r, cache, stack.concat(path));
      };
      var fn = new Function("require", "module", "exports", "describe", "test", "it", "expect", "beforeEach", '"use strict";\n' + src + "\n//# sourceURL=" + path);
      fn(req, mod, mod.exports, cur.describe, cur.test, cur.test, cur.expect, cur.beforeEach);
      return mod.exports;
    }
    function fmt(v) { return typeof v === "string" ? JSON.stringify(v) : v === undefined ? "undefined" : JSON.stringify(v); }
    function expect(actual) {
      function fail(m) { var e = new Error(m); e.expectation = true; throw e; }
      var api = {
        toBe: function (e) { if (actual !== e) fail("expect(received).toBe(expected)\n\nExpected: " + fmt(e) + "\nReceived: " + fmt(actual)); },
        toEqual: function (e) { if (JSON.stringify(actual) !== JSON.stringify(e)) fail("expect(received).toEqual(expected)\n\nExpected: " + fmt(e) + "\nReceived: " + fmt(actual)); },
        toBeTruthy: function () { if (!actual) fail("expect(received).toBeTruthy()\n\nReceived: " + fmt(actual)); },
        toBeFalsy: function () { if (actual) fail("expect(received).toBeFalsy()\n\nReceived: " + fmt(actual)); },
        toContain: function (e) { if (!actual || actual.indexOf(e) < 0) fail("expect(received).toContain(expected)\n\nExpected: " + fmt(e) + "\nReceived: " + fmt(actual)); },
        toBeGreaterThan: function (e) { if (!(actual > e)) fail("expect(received).toBeGreaterThan(expected)\n\nExpected: > " + e + "\nReceived:   " + fmt(actual)); },
        toBeLessThan: function (e) { if (!(actual < e)) fail("expect(received).toBeLessThan(expected)\n\nExpected: < " + e + "\nReceived:   " + fmt(actual)); },
        toHaveLength: function (e) { if (!actual || actual.length !== e) fail("expect(received).toHaveLength(expected)\n\nExpected length: " + e + "\nReceived length: " + (actual && actual.length)); },
        toThrow: function () { var threw = false; try { actual(); } catch (x) { threw = true; } if (!threw) fail("expect(received).toThrow()\n\nReceived function did not throw"); }
      };
      api.not = {};
      Object.keys(api).forEach(function (k) { if (k === "not") return; api.not[k] = function () { var ok = true; try { api[k].apply(null, arguments); } catch (e) { ok = false; } if (ok) fail("expect(received).not." + k + "(expected)\n\nReceived: " + fmt(actual)); }; });
      return api;
    }
    var cur;
    var total0 = Date.now();
    files.forEach(function (file) {
      var tests = [], prefix = [], before = [];
      cur = {
        describe: function (name, fn) { prefix.push(name); fn(); prefix.pop(); },
        test: function (name, fn) { tests.push({ name: prefix.concat([name]).join(" › "), fn: fn }); },
        expect: expect,
        beforeEach: function (fn) { before.push(fn); }
      };
      var loadErr = null;
      try { load(file, {}, []); } catch (e) { loadErr = e; }
      var results = tests.map(function (t) { try { before.forEach(function (b) { b(); }); t.fn(); return { t: t, ok: true }; } catch (e) { return { t: t, ok: false, e: e }; } });
      var fileOk = !loadErr && results.every(function (r) { return r.ok; }) && results.length > 0;
      lines.push([[fileOk ? " PASS " : " FAIL ", fileOk ? "okbg" : "errbg"], [" " + file, "b"]]);
      if (loadErr) {
        lines.push([["  ● Test suite failed to run", "err"]]);
        lines.push([["", ""]]);
        String(loadErr.message).split("\n").forEach(function (l) { lines.push([["    " + l, "err"]]); });
        failed++;
        return;
      }
      if (!tests.length) { lines.push([["  ● Your test suite must contain at least one test.", "err"]]); failed++; return; }
      results.forEach(function (r) { lines.push([[r.ok ? "    ✓ " : "    ✕ ", r.ok ? "ok" : "err"], [r.t.name, r.ok ? "dim" : ""]]); if (r.ok) passed++; else failed++; });
      results.filter(function (r) { return !r.ok; }).forEach(function (r) {
        lines.push([["", ""]]);
        lines.push([["  ● " + r.t.name, "err b"]]);
        lines.push([["", ""]]);
        String(r.e && r.e.message || r.e).split("\n").forEach(function (l) { lines.push([["    " + l, /^Expected/.test(l) ? "ok" : /^Received/.test(l) ? "err" : ""]]); });
      });
    });
    lines.push([["", ""]]);
    lines.push([["Tests:       ", "b"], [failed ? failed + " failed, " : "", "err b"], [passed + " passed", "ok b"], [", " + (passed + failed) + " total", ""]]);
    lines.push([["Time:        " + (0.4 + (Date.now() - total0) / 1000 + files.length * 0.21).toFixed(3) + " s", ""]]);
    return { ok: failed === 0, lines: lines, passed: passed, failed: failed };
  }
  DA.runTests = runTests;

  /* ------------------------------------------------ npm in the terminal */
  function pkgJson(read) {
    var t = read("package.json");
    if (t == null) return { missing: true };
    try { return { pkg: JSON.parse(t) }; } catch (e) { return { error: "Unexpected token in JSON: " + e.message.replace(/^.*?:\s*/, "") }; }
  }
  // Returns {ok, lines} for an npm command against a reader.
  function npm(args, read, list, opts) {
    opts = opts || {};
    var sub = args[0], L = [], out = function (t, c) { String(t).split("\n").forEach(function (l) { L.push([[l, c || ""]]); }); };
    if (sub === "-v" || sub === "--version") { out("10.9.0"); return { ok: true, lines: L }; }
    var p = pkgJson(read);
    if (p.missing && sub !== "init") { out("npm error code ENOENT\nnpm error syscall open\nnpm error path " + (opts.cwd || ".") + "/package.json\nnpm error errno -2\nnpm error enoent Could not read package.json: Error: ENOENT: no such file or directory", "err"); if (opts.ci) out("Hint: did the job check out the code? Add  - uses: actions/checkout@v4  as the first step.", "warn"); return { ok: false, lines: L }; }
    if (p.error) { out("npm error code EJSONPARSE\nnpm error JSON.parse Invalid package.json: " + p.error, "err"); return { ok: false, lines: L }; }
    var pkg = p.pkg || {};
    if (sub === "init") { out("Wrote to package.json"); return { ok: true, lines: L, init: true }; }
    if (sub === "ci" || sub === "install" || sub === "i") {
      if (sub === "ci" && read("package-lock.json") == null) { out("npm error code EUSAGE\nnpm error The `npm ci` command can only install with an existing package-lock.json.\nnpm error Run an install with npm@5 or later to generate a package-lock.json file, then try again.", "err"); return { ok: false, lines: L }; }
      var deps = Object.keys(pkg.dependencies || {}).concat(Object.keys(pkg.devDependencies || {}));
      var n = deps.length * 37 + 12;
      out("\nadded " + n + " packages, and audited " + (n + 1) + " packages in " + (1 + deps.length) + "s\n\n" + (deps.length + 3) + " packages are looking for funding\n  run `npm fund` for details\n\nfound 0 vulnerabilities");
      return { ok: true, lines: L, installed: true };
    }
    var script = sub === "test" || sub === "t" ? "test" : sub === "start" ? "start" : sub === "run" || sub === "run-script" ? args[1] : null;
    if (sub === "run" && !args[1]) { out("Scripts available in " + (pkg.name || "package") + " via `npm run-script`:"); Object.keys(pkg.scripts || {}).forEach(function (k) { out("  " + k + "\n    " + pkg.scripts[k]); }); return { ok: true, lines: L }; }
    if (!script) { out("Unknown command: \"" + sub + "\"\n\nTo see a list of supported npm commands, run:\n  npm help", "err"); return { ok: false, lines: L }; }
    var body = (pkg.scripts || {})[script];
    if (!body) { out("npm error Missing script: \"" + script + "\"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run", "err"); return { ok: false, lines: L }; }
    out("\n> " + (pkg.name || "app") + "@" + (pkg.version || "1.0.0") + " " + script + "\n> " + body + "\n", "dim");
    if (opts.needsInstall && /jest|eslint|vitest|tsc|mocha/.test(body)) { out("sh: 1: " + body.split(" ")[0] + ": not found", "err"); out("Hint: run  npm ci  (or npm install) first so the tools in devDependencies are installed.", "warn"); return { ok: false, lines: L }; }
    if (/^(jest|vitest|mocha|node --test)/.test(body)) {
      var r = runTests(read, list);
      L = L.concat(r.lines);
      return { ok: r.ok, lines: L, tests: r };
    }
    if (/^eslint/.test(body)) {
      var probs = [];
      list().filter(function (f) { return /\.js$/.test(f) && f.indexOf("node_modules") < 0; }).forEach(function (f) {
        String(read(f)).split("\n").forEach(function (ln, i) {
          var m1 = /(^|[^=!])==[^=]/.exec(ln);
          if (m1 && !/^\s*\/\//.test(ln)) probs.push([f, i + 1, "Expected '===' and instead saw '=='", "eqeqeq", m1.index + m1[1].length + 1]);
          var m2 = /\bvar\s/.exec(ln);
          if (m2) probs.push([f, i + 1, "Unexpected var, use let or const instead", "no-var", m2.index + 1]);
        });
      });
      if (!probs.length) return { ok: true, lines: L };
      var byFile = {};
      probs.forEach(function (p2) { (byFile[p2[0]] = byFile[p2[0]] || []).push(p2); });
      Object.keys(byFile).forEach(function (f) { out("\n" + f, "b"); byFile[f].forEach(function (p2) { L.push([["  " + p2[1] + ":" + (p2[4] || 1) + "  ", "dim"], ["error  ", "err"], [DA.pad(p2[2], 46) + " " + p2[3], ""]]); }); });
      out("\n✖ " + probs.length + " problem" + (probs.length > 1 ? "s" : "") + " (" + probs.length + " error" + (probs.length > 1 ? "s" : "") + ", 0 warnings)", "err b");
      return { ok: false, lines: L };
    }
    if (/^(vite build|tsc|webpack|next build|echo)/.test(body)) { out(/^echo/.test(body) ? body.replace(/^echo\s+/, "").replace(/^["']|["']$/g, "") : "✓ built in 1.84s"); return { ok: true, lines: L }; }
    if (/^node /.test(body)) { out("Server listening on port " + (/PORT/.test(read(body.split(" ")[1]) || "") ? "3000" : "3000")); return { ok: true, lines: L, server: true }; }
    out("(simulated) " + body);
    return { ok: true, lines: L };
  }
  DA.npm = npm;
  function fsReader(w, root) {
    return {
      read: function (p) { return w.fs.read(root + "/" + p); },
      list: function () { return w.fs.walk(root, function (k) { return k === ".git" || k === "node_modules"; }); }
    };
  }
  function findPkgRoot(w) {
    var d = w.cwd;
    while (d) { if (w.fs.exists(d + "/package.json")) return d; if (d === "/") break; d = d.split("/").slice(0, -1).join("/") || "/"; }
    return w.cwd;
  }
  cmd("npm", function (args, ctx) {
    var w = ctx.world, root = findPkgRoot(w), rd = fsReader(w, root);
    var installed = w.fs.exists(root + "/node_modules");
    if (args[0] === "init") {
      if (w.fs.exists(root + "/package.json") && root === w.cwd) { ctx.out("package.json already exists"); return 0; }
      var name = w.cwd.split("/").pop();
      w.fs.write(w.cwd + "/package.json", JSON.stringify({ name: name, version: "1.0.0", scripts: { test: "jest" }, devDependencies: { jest: "^29.7.0" } }, null, 2) + "\n");
      ctx.out("Wrote to " + w.cwd + "/package.json");
      return 0;
    }
    var r = npm(args, rd.read, rd.list, { cwd: root, needsInstall: !installed });
    r.lines.forEach(function (l) { ctx.lines.push(l); });
    if (r.installed) { w.fs.mkdirp(root + "/node_modules/.bin", w.user); if (args[0] !== "ci" && !w.fs.exists(root + "/package-lock.json")) w.fs.write(root + "/package-lock.json", JSON.stringify({ name: "app", lockfileVersion: 3, requires: true, packages: {} }, null, 2) + "\n"); }
    return r.ok ? 0 : 1;
  }, { help: "Node package manager (install, test, run)", group: "CI/CD" });
  cmd("node", function (args, ctx) {
    var w = ctx.world;
    if (!args.length || args[0] === "-v" || args[0] === "--version") { ctx.out(args.length ? "v22.11.0" : "Welcome to Node.js v22.11.0 (REPL not simulated — try  node -e \"console.log(1+1)\")"); return 0; }
    var src, file = "[eval]";
    if (args[0] === "-e" || args[0] === "-p") src = (args[0] === "-p" ? "console.log(" + args.slice(1).join(" ") + ")" : args.slice(1).join(" "));
    else { file = args[0]; src = w.fs.read(w.abs(file)); if (src == null) { ctx.err("node:internal/modules/cjs/loader\n  throw err;\n  ^\n\nError: Cannot find module '" + w.abs(file) + "'"); return 1; } }
    if (/createServer|listen\(/.test(src)) { ctx.out("Server listening on port 3000  (simulated — servers are best run in Docker labs)", "dim"); return 0; }
    var logs = [];
    var con = { log: function () { logs.push(Array.prototype.map.call(arguments, function (a) { return typeof a === "object" ? JSON.stringify(a) : String(a); }).join(" ")); } };
    con.error = con.warn = con.info = con.log;
    try {
      var root = w.abs(file).split("/").slice(0, -1).join("/") || w.cwd;
      var mod = { exports: {} };
      var req = function (s) { if (s[0] !== ".") throw new Error("Cannot find module '" + s + "' (only local files work in this sandbox)"); var p = w.fs.norm(s, root); var t = w.fs.read(p) != null ? w.fs.read(p) : w.fs.read(p + ".js"); if (t == null) throw new Error("Cannot find module '" + s + "'"); var m = { exports: {} }; new Function("require", "module", "exports", "console", "process", t)(req, m, m.exports, con, { env: w.env, argv: ["node", file] }); return m.exports; };
      new Function("require", "module", "exports", "console", "process", src)(req, mod, mod.exports, con, { env: w.env, argv: ["node", file].concat(args.slice(1)) });
    } catch (e) { logs.forEach(function (l) { ctx.out(l); }); ctx.err(e.name + ": " + e.message); return 1; }
    logs.forEach(function (l) { ctx.out(l); });
    return 0;
  }, { help: "run JavaScript", group: "CI/CD" });

  /* ------------------------------------------------ pipelines */
  function CI(w) { this.w = w; this.runs = []; this.secrets = {}; this.nextId = 7000; this.environments = {}; }
  DA.sims.ci = { create: function (w) { return new CI(w); } };

  function workflowsIn(tree) {
    return Object.keys(tree).filter(function (p) { return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p); }).sort();
  }
  function triggers(on, branch) {
    if (on == null) return false;
    if (typeof on === "string") return on === "push";
    if (Array.isArray(on)) return on.indexOf("push") >= 0;
    if (typeof on === "object" && "push" in on) {
      var p = on.push;
      if (!p || !p.branches) return true;
      var bs = Array.isArray(p.branches) ? p.branches : [p.branches];
      return bs.some(function (b) { return DA.globRe(String(b)).test(branch); });
    }
    return false;
  }
  CI.prototype.onPush = function (store, branch, sha, ctx) {
    var self = this, commit = store.commits[sha], tree = commit ? commit.tree : {};
    var flows = workflowsIn(tree), started = 0;
    flows.forEach(function (path) {
      var run = { id: self.nextId++, workflow: path.split("/").pop(), name: path, branch: branch, sha: sha, msg: commit.msg.split("\n")[0], tree: tree, status: "queued", conclusion: null, jobs: [], started: self.w.ticks, store: store };
      var doc;
      try { doc = DA.yaml(tree[path]); }
      catch (e) { run.status = "completed"; run.conclusion = "failure"; run.invalid = "Invalid workflow file: " + path + "#" + e.message; self.runs.unshift(run); started++; return; }
      if (!doc || typeof doc !== "object") { run.status = "completed"; run.conclusion = "failure"; run.invalid = "Invalid workflow file: " + path + " — the file is empty or not a mapping"; self.runs.unshift(run); started++; return; }
      var on = doc.on !== undefined ? doc.on : doc["true"];
      if (!triggers(on, branch)) return;
      run.name = doc.name || path.split("/").pop();
      if (!doc.jobs || typeof doc.jobs !== "object") { run.status = "completed"; run.conclusion = "failure"; run.invalid = "Invalid workflow file: " + path + " — required property 'jobs' is missing"; self.runs.unshift(run); started++; return; }
      var problem = null;
      Object.keys(doc.jobs).forEach(function (jid) {
        var j = doc.jobs[jid] || {};
        if (!j["runs-on"] && !problem) problem = "Job '" + jid + "' is missing required property 'runs-on'";
        if (!Array.isArray(j.steps) && !problem) problem = "Job '" + jid + "' must have a 'steps' list";
        var needs = j.needs ? (Array.isArray(j.needs) ? j.needs : [j.needs]) : [];
        needs.forEach(function (n) { if (!doc.jobs[n] && !problem) problem = "Job '" + jid + "' depends on unknown job '" + n + "'"; });
        run.jobs.push({ id: jid, name: j.name || jid, needs: needs, steps: (j.steps || []).map(function (s, i) { return { def: s || {}, name: stepName(s || {}, i), status: "pending", log: [] }; }), status: "queued", conclusion: null, env: Object.assign({}, doc.env || {}, j.env || {}), "if": j["if"], environment: j.environment, cursor: 0, ws: null });
      });
      if (problem) { run.status = "completed"; run.conclusion = "failure"; run.invalid = "Invalid workflow file: " + path + " — " + problem; }
      self.runs.unshift(run);
      started++;
    });
    if (started) {
      ctx.out("");
      ctx.out([["remote: ", "dim"], ["GitHub Actions: " + started + " workflow run" + (started > 1 ? "s" : "") + " queued for " + branch + " (" + sha.slice(0, 7) + ")", "info"]]);
      ctx.out([["remote: ", "dim"], ["Watch it with  gh run watch   or open the Pipeline panel", "dim"]]);
    } else if (!flows.length) {
      ctx.out([["remote: ", "dim"], ["No workflows found (.github/workflows/*.yml) — nothing to run.", "dim"]]);
    }
    this.w.changed("ci");
  };
  function stepName(s, i) {
    if (s.name) return String(s.name);
    if (s.uses) return "Run " + s.uses;
    if (s.run) return "Run " + String(s.run).split("\n")[0].slice(0, 50);
    return "Step " + (i + 1);
  }
  function expr(str, scope) {
    return String(str).replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, function (m, e) { var v = evalExpr(e, scope); return v == null ? "" : String(v); });
  }
  function evalExpr(e, scope) {
    e = String(e).trim().replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    var m;
    if ((m = /^(.+?)\s*(==|!=)\s*(.+)$/.exec(e))) { var a = evalExpr(m[1], scope), b = evalExpr(m[3], scope); return m[2] === "==" ? a == b : a != b; }
    if ((m = /^'(.*)'$/.exec(e))) return m[1];
    if (e === "success()") return !scope.failed;
    if (e === "failure()") return !!scope.failed;
    if (e === "always()") return true;
    if ((m = /^secrets\.([A-Za-z0-9_]+)$/.exec(e))) return scope.secrets[m[1]];
    if ((m = /^env\.([A-Za-z0-9_]+)$/.exec(e))) return scope.env[m[1]];
    if (e === "github.ref") return "refs/heads/" + scope.branch;
    if (e === "github.ref_name") return scope.branch;
    if (e === "github.sha") return scope.sha;
    if (e === "github.event_name") return "push";
    if (e === "github.repository") return "student/app";
    if (e === "github.actor") return "student";
    if (e === "runner.os") return "Linux";
    return undefined;
  }

  CI.prototype.tick = function () {
    var self = this, changed = false;
    this.runs.forEach(function (run) {
      if (run.status === "completed") return;
      run.status = "in_progress";
      run.jobs.forEach(function (job) {
        if (job.status === "completed") return;
        if (job.status === "queued") {
          var deps = job.needs.map(function (n) { return run.jobs.filter(function (j) { return j.id === n; })[0]; });
          if (deps.some(function (d) { return d.status !== "completed"; })) return;
          if (deps.some(function (d) { return d.conclusion !== "success"; })) { job.status = "completed"; job.conclusion = "skipped"; changed = true; return; }
          var scope = { secrets: self.secrets, env: job.env, branch: run.branch, sha: run.sha, failed: false };
          if (job["if"] != null && !evalExpr(job["if"], scope)) { job.status = "completed"; job.conclusion = "skipped"; changed = true; return; }
          job.status = "in_progress";
          job.ws = { checkedOut: false, node: null, installed: false, files: {}, docker: false, loggedIn: false, built: null };
          job.steps.unshift({ def: {}, name: "Set up job", status: "success", log: [[["Current runner version: '2.321.0'", ""]], [["Operating System: Ubuntu 24.04", ""]], [["Runner Image: ubuntu-24.04", ""]]] });
          job.cursor = 1;
          changed = true;
          return;
        }
        // run one step per tick
        var step = job.steps[job.cursor];
        if (!step) {
          job.status = "completed";
          job.conclusion = job.steps.some(function (s) { return s.status === "failure"; }) ? "failure" : "success";
          job.steps.push({ def: {}, name: "Complete job", status: "success", log: [[["Cleaning up orphan processes", ""]]] });
          changed = true;
          return;
        }
        var failedSoFar = job.steps.some(function (s) { return s.status === "failure"; });
        var sc = { secrets: self.secrets, env: Object.assign({}, job.env, step.def.env || {}), branch: run.branch, sha: run.sha, failed: failedSoFar };
        if ((failedSoFar && !step.def["if"]) || (step.def["if"] != null && !evalExpr(step.def["if"], sc))) { step.status = "skipped"; }
        else {
          var r = self.runStep(run, job, step, sc);
          step.status = r ? "success" : "failure";
          if (!r && step.def["continue-on-error"]) step.status = "success";
        }
        job.cursor++;
        changed = true;
      });
      if (run.jobs.every(function (j) { return j.status === "completed"; })) {
        run.status = "completed";
        run.conclusion = run.jobs.some(function (j) { return j.conclusion === "failure"; }) ? "failure" : "success";
        run.finished = self.w.ticks;
        if (run.conclusion === "success" && run.deployTo) self.w.deployed = Object.assign({}, run.deployTo, { sha: run.sha });
        changed = true;
      }
    });
    if (changed) this.w.changed("ci");
  };
  CI.prototype.runStep = function (run, job, step, sc) {
    var d = step.def, ws = job.ws, log = step.log, self = this;
    function out(t, c) { String(t).split("\n").forEach(function (l) { log.push([[l, c || ""]]); }); }
    function errl(t) { out("Error: " + t, "err"); }
    var read = function (p) { return ws.checkedOut ? (run.tree[p] != null ? run.tree[p] : null) : (ws.files[p] != null ? ws.files[p] : null); };
    var list = function () { return ws.checkedOut ? Object.keys(run.tree) : Object.keys(ws.files); };
    if (d.uses) {
      var u = String(d.uses), w2 = d["with"] || {};
      var name = u.split("@")[0];
      if (u.indexOf("@") < 0) { errl("Unable to resolve action `" + u + "`, the action reference must include a version, e.g. " + u + "@v4"); return false; }
      if (name === "actions/checkout") { out("Syncing repository: student/app\nFetching the repository\n * branch            " + run.sha.slice(0, 7) + " -> FETCH_HEAD\nHEAD is now at " + run.sha.slice(0, 7) + " " + run.msg); ws.checkedOut = true; return true; }
      if (name === "actions/setup-node") { var v = String(w2["node-version"] || "20"); out("Attempting to download " + v + "...\nAcquiring " + v + ".11.0 - x64\nAdding to the cache ...\nEnvironment details\n  node: v" + v.replace(/\.x$/, "") + ".11.0\n  npm: 10.9.0"); ws.node = v; return true; }
      if (name === "actions/setup-python") { out("Successfully set up CPython (" + (w2["python-version"] || "3.12") + ".7)"); return true; }
      if (name === "actions/cache") { out("Cache not found for input keys: " + expr(w2.key || "cache", sc)); return true; }
      if (name === "actions/upload-artifact") { out("With the provided path, there will be " + Math.max(1, list().length) + " file(s) uploaded\nArtifact " + (w2.name || "artifact") + " has been successfully uploaded!"); return true; }
      if (name === "docker/setup-buildx-action") { out("Docker info\nBuildx version: v0.18.0"); ws.docker = true; return true; }
      if (name === "docker/login-action") {
        var user = expr(w2.username || "", sc), pass = expr(w2.password || "", sc);
        if (!user || !pass) { errl("Username and password required"); out("Hint: the secret is empty. Add it with  gh secret set DOCKERHUB_TOKEN  (secrets are never stored in the YAML).", "warn"); return false; }
        out("Logging into Docker Hub...\nLogin Succeeded!"); ws.loggedIn = true; return true;
      }
      if (name === "docker/build-push-action") {
        if (!ws.checkedOut) { errl("buildx failed with: ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory"); return false; }
        if (run.tree.Dockerfile == null) { errl("failed to read dockerfile: open Dockerfile: no such file or directory"); return false; }
        var tags = expr(w2.tags || "student/app:latest", sc);
        out("#1 [internal] load build definition from Dockerfile\n#2 [internal] load metadata\n#5 [2/4] WORKDIR /app\n#7 [4/4] COPY . .\n#8 exporting to image\n#8 naming to docker.io/" + tags);
        if (w2.push === true || w2.push === "true") {
          if (!ws.loggedIn) { errl("failed to push " + tags + ": unauthorized: authentication required"); out("Hint: add a docker/login-action step before this one.", "warn"); return false; }
          out("#9 pushing layers 2.1s done\n#9 pushing manifest for docker.io/" + tags + " done");
        }
        return true;
      }
      if (name === "aquasecurity/trivy-action") { var cve = scanTree(run.tree); out(cve.lines.join("\n")); return cve.ok || String(w2["exit-code"] || "0") === "0"; }
      if (name === "gitleaks/gitleaks-action") { var leaks = leaksIn(run.tree); if (leaks.length) { leaks.forEach(function (l) { out("Finding: " + l, "err"); }); errl("leaks found: " + leaks.length); return false; } out("no leaks found"); return true; }
      errl("Unable to resolve action `" + u + "`, repository not found (this simulator supports checkout, setup-node, setup-python, cache, upload-artifact, docker/*, trivy-action and gitleaks-action)");
      return false;
    }
    if (d.run == null) { errl("Every step needs either `uses:` or `run:`"); return false; }
    var script = expr(String(d.run), sc);
    var lines = script.split("\n").map(function (l) { return l.trim(); }).filter(function (l) { return l && l[0] !== "#"; });
    var cwd = d["working-directory"] ? String(d["working-directory"]).replace(/^\.\/?/, "").replace(/\/$/, "") : "";
    var rp = function (p) { return cwd ? read(cwd + "/" + p) : read(p); };
    var lp = function () { return list().filter(function (p) { return !cwd || p.indexOf(cwd + "/") === 0; }).map(function (p) { return cwd ? p.slice(cwd.length + 1) : p; }); };
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      out(line, "info");
      var args = line.split(/\s+/);
      var c0 = args[0];
      if (c0 === "npm") {
        var r = npm(args.slice(1), rp, lp, { ci: true, needsInstall: !ws.installed });
        r.lines.forEach(function (l) { log.push(l); });
        if (r.installed) ws.installed = true;
        if (!r.ok) { out("Error: Process completed with exit code 1.", "err"); return false; }
        continue;
      }
      if (c0 === "echo") { out(line.replace(/^echo\s+/, "").replace(/^["']|["']$/g, "")); continue; }
      if (c0 === "exit") { if (args[1] && args[1] !== "0") { out("Error: Process completed with exit code " + args[1] + ".", "err"); return false; } continue; }
      if (c0 === "ls") { out(lp().map(function (p) { return p.split("/")[0]; }).filter(function (v, k, a) { return a.indexOf(v) === k; }).join("  ") || ""); continue; }
      if (c0 === "cat") { var t = rp(args[1]); if (t == null) { out("cat: " + args[1] + ": No such file or directory", "err"); out("Error: Process completed with exit code 1.", "err"); return false; } out(t); continue; }
      if (c0 === "docker") {
        if (args[1] === "build") { if (rp("Dockerfile") == null) { out("ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory", "err"); out("Error: Process completed with exit code 1.", "err"); return false; } var tg = (/-t\s+(\S+)/.exec(line) || [, "app:latest"])[1]; out("#8 naming to docker.io/library/" + tg + " done"); ws.built = tg; continue; }
        if (args[1] === "login") { if (/-p\s*$|--password\s*$|-u\s+-p|-u\s*$/.test(line) || /-p\s+""|--password-stdin/.test(line) && !sc.secrets.DOCKERHUB_TOKEN) { out("Error: Cannot perform an interactive login from a non TTY device", "err"); return false; } ws.loggedIn = true; out("Login Succeeded"); continue; }
        if (args[1] === "push") { if (!ws.loggedIn) { out("denied: requested access to the resource is denied", "err"); out("Error: Process completed with exit code 1.", "err"); return false; } out("latest: digest: sha256:" + DA.hex(64) + " size: 1570"); continue; }
        out("(simulated) " + line, "dim"); continue;
      }
      if (c0 === "kubectl" || c0 === "helm") {
        if (!sc.env.KUBECONFIG && !self.secrets.KUBECONFIG && !/--dry-run/.test(line)) { out("error: no configuration has been provided, try setting KUBERNETES_MASTER environment variable", "err"); out("Hint: deploy jobs need cluster credentials — store them as a secret (gh secret set KUBECONFIG) and expose with env:", "warn"); out("Error: Process completed with exit code 1.", "err"); return false; }
        out(c0 === "helm" ? "Release \"app\" has been upgraded. Happy Helming!" : "deployment.apps/app configured");
        run.deployTo = { env: job.environment || "production", by: "kubectl" };
        continue;
      }
      if (c0 === "terraform") { out(args[1] === "plan" ? "Plan: 0 to add, 0 to change, 0 to destroy." : args[1] === "apply" ? "Apply complete! Resources: 0 added, 0 changed, 0 destroyed." : "Terraform has been successfully initialized!"); continue; }
      if (c0 === "./deploy.sh" || c0 === "bash" || c0 === "sh") { var sf = c0 === "./deploy.sh" ? "deploy.sh" : args[1]; var st = rp(sf || ""); if (st == null) { out("bash: " + (sf || c0) + ": No such file or directory", "err"); out("Error: Process completed with exit code 127.", "err"); return false; } out("Deploying " + run.sha.slice(0, 7) + " to " + (job.environment || "production") + "...\nDeploy finished ✔"); run.deployTo = { env: job.environment || "production", by: "script" }; continue; }
      if (c0 === "python" || c0 === "pytest" || c0 === "pip") { out("(simulated) " + line + " — ok", "dim"); continue; }
      if (c0 === "trivy") { var sc2 = scanTree(run.tree); out(sc2.lines.join("\n")); if (!sc2.ok && /--exit-code\s+1/.test(line)) { out("Error: Process completed with exit code 1.", "err"); return false; } continue; }
      if (c0 === "gitleaks") { var lk = leaksIn(run.tree); if (lk.length) { lk.forEach(function (l) { out("Finding: " + l, "err"); }); out("leaks found: " + lk.length, "err"); out("Error: Process completed with exit code 1.", "err"); return false; } out("no leaks found"); continue; }
      out("(simulated) " + line, "dim");
    }
    return true;
  };
  function leaksIn(tree) {
    var found = [];
    Object.keys(tree).forEach(function (p) {
      if (/^\.git\//.test(p)) return;
      String(tree[p]).split("\n").forEach(function (l, i) { (DA.secretPatterns || []).forEach(function (sp) { if (sp[0].test(l)) found.push(sp[1] + " in " + p + ":" + (i + 1)); }); });
    });
    return found;
  }
  function scanTree(tree) {
    var df = tree.Dockerfile || "";
    var from = (/^\s*FROM\s+(\S+)/im.exec(df) || [, ""])[1];
    var r = DA.trivyScan ? DA.trivyScan(from || "node:20") : { lines: ["(scan)"], ok: true };
    return r;
  }

  /* ------------------------------------------------ gh CLI */
  function icon(s, c) { if (s !== "completed") return s === "queued" ? ["◌", "dim"] : ["●", "warn"]; return c === "success" ? ["✓", "ok"] : c === "skipped" ? ["-", "dim"] : ["✗", "err"]; }
  function dur(t) { var s = t * 2; return s < 60 ? s + "s" : Math.floor(s / 60) + "m" + (s % 60) + "s"; }
  cmd("gh", function (args, ctx) {
    var w = ctx.world, ci = w.ci, a = args[0], b = args[1];
    if (!a) { ctx.out("Work seamlessly with GitHub from the command line.\n\nUSAGE\n  gh <command> <subcommand> [flags]\n\nCOMMANDS\n  run:       View workflow runs (list, view, watch, rerun)\n  secret:    Manage secrets (set, list, delete)\n  workflow:  List workflows"); return 0; }
    if (a === "auth" && b === "status") { ctx.out([["✓ ", "ok"], ["Logged in to github.com account student (keyring)", ""]]); return 0; }
    if (a === "secret") {
      if (b === "list") { var ks = Object.keys(ci.secrets); if (!ks.length) { ctx.out("no secrets found"); return 0; } ctx.out(DA.table([["NAME", "UPDATED"]].concat(ks.map(function (k) { return [k, "less than a minute ago"]; })), 3)); return 0; }
      if (b === "set") {
        var f = DA.flags(args.slice(2), { values: ["--body", "-b", "--env", "-e"] }), name = f._[0];
        if (!name) { ctx.err("usage: gh secret set <secret-name> [--body value]"); return 1; }
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { ctx.err("invalid secret name: names may only contain letters, numbers and _"); return 1; }
        var body = f.get("--body") || f.get("-b");
        var save = function (v, c2) { ci.secrets[name] = v; c2.out([["✓ ", "ok"], ["Set Actions secret " + name + " for student/app", ""]]); w.changed("ci"); };
        if (body != null) { save(body, ctx); return 0; }
        if (ctx.stdin) { save(ctx.stdin.replace(/\n$/, ""), ctx); return 0; }
        w.pending = { prompt: [["? Paste your secret ", "b"]], secret: true, fn: function (ans, pctx) { if (!ans) { pctx.err("X secret value cannot be empty"); return; } save(ans, pctx); } };
        return 0;
      }
      if (b === "delete" || b === "remove") { if (!ci.secrets[args[2]]) { ctx.err("failed to delete secret " + args[2] + ": HTTP 404"); return 1; } delete ci.secrets[args[2]]; ctx.out([["✓ ", "ok"], ["Deleted Actions secret " + args[2], ""]]); return 0; }
    }
    if (a === "workflow" && b === "list") {
      var r0 = DA.gitRepoFor && DA.gitRepoFor(w);
      var tree = {}; if (r0) w.fs.walk(r0.root, function (k) { return k === ".git"; }).forEach(function (p) { tree[p] = 1; });
      var wf = workflowsIn(tree);
      if (!wf.length) { ctx.out("no workflows found (create .github/workflows/ci.yml)"); return 0; }
      wf.forEach(function (p) { ctx.out(DA.pad(p.split("/").pop(), 20) + "active  " + p); });
      return 0;
    }
    if (a === "run") {
      var runs = ci.runs;
      var pick = function (idArg) { if (idArg && /^\d+$/.test(idArg)) return runs.filter(function (r) { return String(r.id) === idArg; })[0]; return runs[0]; };
      if (b === "list" || b === "ls") {
        if (!runs.length) { ctx.out("no runs found\n  Hint: runs start when you git push a repo that has .github/workflows/*.yml"); return 0; }
        ctx.out(DA.table([["STATUS", "TITLE", "WORKFLOW", "BRANCH", "EVENT", "ID", "ELAPSED"]].concat(runs.slice(0, 15).map(function (r) { var ic = icon(r.status, r.conclusion); return [ic[0] + " " + (r.status === "completed" ? r.conclusion : r.status), r.msg.slice(0, 28), r.name, r.branch, "push", String(r.id), dur((r.finished || w.ticks) - r.started)]; })), 2));
        return 0;
      }
      if (b === "view" || b === "watch") {
        var f2 = DA.flags(args.slice(2)), run = pick(f2._[0]);
        if (!run) { ctx.err(runs.length ? "run " + f2._[0] + " not found" : "no runs found — push a commit with a workflow first"); return 1; }
        if (b === "watch") { var g = 0; while (run.status !== "completed" && g++ < 200) w.tick(); }
        printRun(ctx, run, w, f2.has("--log") || f2.has("--log-failed"), f2.has("--log-failed"));
        return b === "watch" && run.conclusion !== "success" ? 1 : 0;
      }
      if (b === "rerun") {
        var old = pick(args[2]);
        if (!old) { ctx.err("no runs found"); return 1; }
        ci.onPush(old.store, old.branch, old.sha, ctx);
        ctx.out([["✓ ", "ok"], ["Requested rerun of run " + old.id, ""]]);
        return 0;
      }
    }
    ctx.err("unknown command \"" + args.join(" ") + "\" for \"gh\"\nTry: gh run list | gh run view [--log-failed] | gh run watch | gh secret set NAME");
    return 1;
  }, { help: "GitHub CLI (runs, secrets)", group: "CI/CD" });
  function printRun(ctx, run, w, withLog, failedOnly) {
    var ic = icon(run.status, run.conclusion);
    ctx.out([[ic[0] + " ", ic[1]], [run.branch + " " + run.name + " · " + run.id, "b"]]);
    ctx.out("Triggered via push · commit " + run.sha.slice(0, 7) + " \"" + run.msg + "\"", "dim");
    if (run.invalid) { ctx.out(""); ctx.out([["X ", "err"], [run.invalid, "err"]]); return; }
    ctx.out("\nJOBS");
    run.jobs.forEach(function (j) {
      var ji = icon(j.status, j.conclusion);
      ctx.out([[ji[0] + " ", ji[1]], [j.name, ""]]);
      j.steps.forEach(function (s) {
        var si = s.status === "success" ? ["✓", "ok"] : s.status === "failure" ? ["X", "err"] : s.status === "skipped" ? ["-", "dim"] : ["*", "dim"];
        ctx.out([["  " + si[0] + " ", si[1]], [s.name, s.status === "failure" ? "err" : ""]]);
        if (withLog && s.log.length && (!failedOnly || s.status === "failure")) s.log.forEach(function (l) { ctx.out([["    │ ", "dim"]].concat(l)); });
      });
    });
    if (run.status !== "completed") ctx.out("\nRun is still in progress. Use  gh run watch  to wait for it.", "dim");
    else if (run.conclusion === "failure" && !withLog) ctx.out("\nTo see what failed, try: gh run view " + run.id + " --log-failed", "warn");
  }
  DA.ciPrintRun = printRun;
})();
