/* Git: a small but honest model of commits, the index, branches and remotes. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  DA.sims.git = {
    create: function (w) {
      return { repos: {}, remotes: {}, config: {}, tick: null, world: w };
    }
  };

  function repoFor(w, dir) {
    var p = dir || w.cwd;
    while (true) {
      var g = w.git.repos[p];
      if (g && w.fs.get((p === "/" ? "" : p) + "/.git")) return g;
      if (p === "/") return null;
      p = p.slice(0, p.lastIndexOf("/")) || "/";
    }
  }
  DA.gitRepoFor = repoFor;
  function newRepo(root) { return { root: root, commits: {}, branches: {}, head: { ref: "main" }, index: {}, remotes: {}, mergeHead: null, conflicts: {}, stash: [], upstream: {} }; }
  function headId(r) { return r.head.ref ? r.branches[r.head.ref] || null : r.head.id; }
  function treeOf(r, id) { return id ? r.commits[id].tree : {}; }
  function short(id) { return id ? id.slice(0, 7) : ""; }
  function ignoredMatcher(w, r) {
    var gi = w.fs.read(r.root + "/.gitignore") || "";
    var pats = gi.split("\n").map(function (s) { return s.trim(); }).filter(function (s) { return s && s[0] !== "#"; });
    return function (rel) {
      var base = rel.split("/").pop();
      return pats.some(function (p) {
        var dirOnly = p[p.length - 1] === "/";
        var pp = p.replace(/^\//, "").replace(/\/$/, "");
        if (dirOnly || pp.indexOf("/") < 0) {
          var re = DA.globRe(pp);
          if (re.test(base)) return true;
          return rel.split("/").slice(0, -1).some(function (seg) { return re.test(seg); });
        }
        return DA.globRe(pp).test(rel) || rel.indexOf(pp + "/") === 0;
      });
    };
  }
  function working(w, r, includeIgnored) {
    var ign = ignoredMatcher(w, r), out = {};
    w.fs.walk(r.root, function (name, rel) { return rel === ".git" || rel.indexOf(".git/") === 0; }).forEach(function (rel) {
      if (!includeIgnored && ign(rel) && !(rel in r.index)) return;
      out[rel] = w.fs.read(r.root + "/" + rel);
    });
    return out;
  }
  function status(w, r) {
    var head = treeOf(r, headId(r)), idx = r.index, wt = working(w, r), s = { staged: [], unstaged: [], untracked: [], conflicts: [] };
    Object.keys(r.conflicts).forEach(function (p) { s.conflicts.push(p); });
    var all = {};
    [head, idx].forEach(function (t) { Object.keys(t).forEach(function (k) { all[k] = 1; }); });
    Object.keys(all).sort().forEach(function (p) {
      if (r.conflicts[p]) return;
      if (!(p in head) && p in idx) s.staged.push(["new file", p]);
      else if (p in head && !(p in idx)) s.staged.push(["deleted", p]);
      else if (head[p] !== idx[p]) s.staged.push(["modified", p]);
    });
    Object.keys(idx).sort().forEach(function (p) {
      if (r.conflicts[p]) return;
      if (!(p in wt)) s.unstaged.push(["deleted", p]);
      else if (wt[p] !== idx[p]) s.unstaged.push(["modified", p]);
    });
    Object.keys(wt).sort().forEach(function (p) { if (!(p in idx) && !r.conflicts[p]) s.untracked.push(p); });
    return s;
  }
  DA.gitStatus = status;
  function ancestors(r, id) {
    var seen = {}, stack = id ? [id] : [];
    while (stack.length) {
      var c = stack.pop();
      if (!c || seen[c] || !r.commits[c]) continue;
      seen[c] = true;
      r.commits[c].parents.forEach(function (p) { stack.push(p); });
    }
    return seen;
  }
  function mergeBase(r, a, b) {
    var A = ancestors(r, a), best = null, bestT = -1, B = ancestors(r, b);
    Object.keys(A).forEach(function (c) { if (B[c] && r.commits[c].time > bestT) { best = c; bestT = r.commits[c].time; } });
    return best;
  }
  function resolveRef(r, ref) {
    if (!ref || ref === "HEAD") return headId(r);
    var m = /^(.*?)(~(\d*)|\^+)$/.exec(ref);
    if (m) {
      var base = resolveRef(r, m[1]), n = m[3] !== undefined ? parseInt(m[3] || "1", 10) : m[2].length;
      for (var i = 0; i < n && base; i++) base = r.commits[base].parents[0] || null;
      return base;
    }
    if (r.branches[ref] !== undefined) return r.branches[ref];
    var rm = /^([^/]+)\/(.+)$/.exec(ref);
    if (rm && r.remotes[rm[1]]) { var rb = (r.remoteRefs || {})[ref]; if (rb) return rb; }
    var hits = Object.keys(r.commits).filter(function (c) { return c.indexOf(ref) === 0; });
    return hits.length === 1 ? hits[0] : undefined;
  }
  function setWorkingTree(w, r, fromTree, toTree) {
    Object.keys(fromTree).forEach(function (p) { if (!(p in toTree)) w.fs.remove(r.root + "/" + p); });
    Object.keys(toTree).forEach(function (p) { if (w.fs.read(r.root + "/" + p) !== toTree[p]) w.fs.write(r.root + "/" + p, toTree[p]); });
  }
  function identity(w) {
    var c = w.git.config;
    return c["user.name"] && c["user.email"] ? c["user.name"] + " <" + c["user.email"] + ">" : null;
  }
  var clock = 1700000000;
  function makeCommit(w, r, msg, parents, tree) {
    var id = DA.hex(40);
    r.commits[id] = { id: id, msg: msg, parents: parents.filter(Boolean), tree: JSON.parse(JSON.stringify(tree)), author: identity(w) || "Student <student@example.com>", time: ++clock };
    return id;
  }
  DA.gitMakeCommit = makeCommit;
  function moveHead(r, id) { if (r.head.ref) r.branches[r.head.ref] = id; else r.head.id = id; }
  function needIdentity(ctx) {
    ctx.err("Author identity unknown\n\n*** Please tell me who you are.\n\nRun\n\n  git config --global user.email \"you@example.com\"\n  git config --global user.name \"Your Name\"\n\nto set your account's default identity.");
    return 128;
  }
  function out(ctx, line, cls) { ctx.out(line, cls); }
  function diffOut(ctx, path, a, b) {
    if (a === b) return;
    ctx.out("diff --git a/" + path + " b/" + path, "b");
    if (a == null) ctx.out("new file mode 100644", "b");
    if (b == null) ctx.out("deleted file mode 100644", "b");
    ctx.out("--- " + (a == null ? "/dev/null" : "a/" + path), "b");
    ctx.out("+++ " + (b == null ? "/dev/null" : "b/" + path), "b");
    DA.diffLines(a || "", b || "").forEach(function (d) {
      ctx.out(d[0] + d[1], d[0] === "+" ? "add" : d[0] === "-" ? "del" : "");
    });
  }

  var sub = {};
  sub.init = function (r0, args, ctx) {
    var f = DA.flags(args, { values: ["-b", "--initial-branch"] }), w = ctx.world, dir = w.abs(f._[0] || ".");
    var initial = f.get("-b") || f.get("--initial-branch") || "main";
    w.fs.mkdirp(dir, w.user);
    var existed = !!w.git.repos[dir] && w.fs.get(dir + "/.git");
    w.fs.mkdirp(dir + "/.git", w.user);
    w.fs.write(dir + "/.git/HEAD", "ref: refs/heads/" + initial + "\n");
    w.fs.mkdirp(dir + "/.git/objects", w.user);
    if (!existed) { w.git.repos[dir] = newRepo(dir); w.git.repos[dir].head = { ref: initial }; }
    ctx.out((existed ? "Reinitialized existing" : "Initialized empty") + " Git repository in " + dir + "/.git/");
    w.changed("git");
  };
  sub.config = function (r, args, ctx) {
    var w = ctx.world, a = args.filter(function (x) { return x !== "--global" && x !== "--local"; });
    if (a[0] === "--list" || a[0] === "-l") { Object.keys(w.git.config).forEach(function (k) { ctx.out(k + "=" + w.git.config[k]); }); return 0; }
    if (!a.length) { ctx.err("usage: git config [--global] <key> [<value>]"); return 129; }
    if (a.length === 1) { if (w.git.config[a[0]] == null) return 1; ctx.out(w.git.config[a[0]]); return 0; }
    w.git.config[a[0]] = a.slice(1).join(" ");
    w.changed("git");
  };
  sub.status = function (r, args, ctx) {
    var w = ctx.world, s = status(w, r), short_ = args.indexOf("-s") >= 0 || args.indexOf("--short") >= 0;
    if (short_) {
      s.conflicts.forEach(function (p) { ctx.out([["UU", "err"], [" " + p, ""]]); });
      var map = {};
      s.staged.forEach(function (x) { map[x[1]] = [x[0] === "new file" ? "A" : x[0] === "deleted" ? "D" : "M", " "]; });
      s.unstaged.forEach(function (x) { map[x[1]] = [(map[x[1]] || [" "])[0], x[0] === "deleted" ? "D" : "M"]; });
      Object.keys(map).sort().forEach(function (p) { ctx.out([[map[p][0], "ok"], [map[p][1], "err"], [" " + p, ""]]); });
      s.untracked.forEach(function (p) { ctx.out([["??", "err"], [" " + p, ""]]); });
      return 0;
    }
    ctx.out(r.head.ref ? "On branch " + r.head.ref : "HEAD detached at " + short(r.head.id));
    var up = r.upstream[r.head.ref];
    if (up && r.remoteRefs && r.remoteRefs[up] !== undefined) {
      var local = headId(r), remote = r.remoteRefs[up];
      if (local === remote) ctx.out("Your branch is up to date with '" + up + "'.");
      else if (ancestors(r, local)[remote]) ctx.out("Your branch is ahead of '" + up + "' by " + (Object.keys(ancestors(r, local)).length - Object.keys(ancestors(r, remote)).length) + " commit(s).\n  (use \"git push\" to publish your local commits)");
    }
    if (!headId(r)) ctx.out("\nNo commits yet");
    if (r.mergeHead) {
      ctx.out(s.conflicts.length ? "You have unmerged paths.\n  (fix conflicts and run \"git commit\")\n  (use \"git merge --abort\" to abort the merge)" : "All conflicts fixed but you are still merging.\n  (use \"git commit\" to conclude merge)");
    }
    if (s.conflicts.length) {
      ctx.out("\nUnmerged paths:\n  (use \"git add <file>...\" to mark resolution)");
      s.conflicts.forEach(function (p) { ctx.out("\tboth modified:   " + p, "err"); });
    }
    if (s.staged.length) {
      ctx.out("\nChanges to be committed:\n  (use \"git restore --staged <file>...\" to unstage)");
      s.staged.forEach(function (x) { ctx.out("\t" + DA.pad(x[0] + ":", 12) + "  " + x[1], "ok"); });
    }
    if (s.unstaged.length) {
      ctx.out("\nChanges not staged for commit:\n  (use \"git add <file>...\" to update what will be committed)");
      s.unstaged.forEach(function (x) { ctx.out("\t" + DA.pad(x[0] + ":", 12) + "  " + x[1], "err"); });
    }
    if (s.untracked.length) {
      ctx.out("\nUntracked files:\n  (use \"git add <file>...\" to include in what will be committed)");
      s.untracked.forEach(function (p) { ctx.out("\t" + p, "err"); });
    }
    if (!s.staged.length && !s.unstaged.length && !s.untracked.length && !s.conflicts.length) {
      ctx.out(headId(r) ? "nothing to commit, working tree clean" : "\nnothing to commit (create/copy files and use \"git add\" to track)");
    } else if (!s.staged.length && !s.conflicts.length && !s.unstaged.length) ctx.out("\nnothing added to commit but untracked files present (use \"git add\" to track)");
    else if (!s.staged.length && !s.conflicts.length) ctx.out("\nno changes added to commit (use \"git add\" and/or \"git commit -a\")");
  };
  sub.add = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args), paths = f._.length ? f._ : (f.has("-A", "--all") ? ["."] : []);
    if (!paths.length) { ctx.err("Nothing specified, nothing added.\nhint: Maybe you wanted to say 'git add .'?"); return 0; }
    var ign = ignoredMatcher(w, r), all = working(w, r, true), refused = [];
    paths.forEach(function (p) {
      var abs = w.abs(p), rel = abs === r.root ? "" : abs.slice(r.root.length + 1);
      if (abs !== r.root && abs.indexOf(r.root + "/") !== 0) { ctx.err("fatal: " + p + ": '" + p + "' is outside repository"); return; }
      var matched = false;
      Object.keys(all).forEach(function (fp) {
        if (rel === "" || fp === rel || fp.indexOf(rel + "/") === 0) {
          if (ign(fp) && !(fp in r.index)) { if (fp === rel || f.has("-f")) { if (f.has("-f")) { r.index[fp] = all[fp]; } else refused.push(fp); } matched = true; return; }
          r.index[fp] = all[fp]; matched = true; delete r.conflicts[fp];
        }
      });
      Object.keys(r.index).forEach(function (fp) {
        if ((rel === "" || fp === rel || fp.indexOf(rel + "/") === 0) && !(fp in all)) { delete r.index[fp]; matched = true; }
      });
      if (!matched && !w.fs.exists(abs)) ctx.err("fatal: pathspec '" + p + "' did not match any files");
    });
    if (refused.length) { ctx.err("The following paths are ignored by one of your .gitignore files:\n" + refused.join("\n") + "\nhint: Use -f if you really want to add them."); }
    w.changed("git");
    return ctx.errs.length ? 128 : 0;
  };
  sub.rm = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args), cached = f.has("--cached");
    f._.forEach(function (p) {
      var rel = w.abs(p).slice(r.root.length + 1), hit = false;
      Object.keys(r.index).forEach(function (fp) {
        if (fp === rel || (f.has("-r") && fp.indexOf(rel + "/") === 0)) {
          delete r.index[fp]; hit = true;
          if (!cached) w.fs.remove(r.root + "/" + fp);
          ctx.out("rm '" + fp + "'");
        }
      });
      if (!hit) ctx.err("fatal: pathspec '" + p + "' did not match any files");
    });
    w.changed("git");
    return ctx.errs.length ? 128 : 0;
  };
  sub.commit = function (r, args, ctx) {
    args = [].concat.apply([], args.map(function (a) { return a === "-am" ? ["-a", "-m"] : [a]; }));
    var w = ctx.world, f = DA.flags(args, { values: ["-m"] });
    var msg = f.all("-m").join("\n\n");
    if (f.has("-a", "--all") || (f.has("-am"))) {
      var wt = working(w, r);
      Object.keys(r.index).forEach(function (p) { if (p in wt) r.index[p] = wt[p]; else delete r.index[p]; });
    }
    if (!identity(w)) return needIdentity(ctx);
    if (Object.keys(r.conflicts).length) { ctx.err("error: Committing is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add <file>'"); return 128; }
    var marker = Object.keys(r.index).filter(function (p) { return /^(<<<<<<<|>>>>>>>)/m.test(r.index[p] || ""); });
    if (marker.length) { ctx.err("error: " + marker.join(", ") + " still contains conflict markers (<<<<<<< ======= >>>>>>>).\nhint: Edit the file, keep the lines you want, delete the marker lines, then git add it again."); return 1; }
    var parent = headId(r), cur = treeOf(r, parent);
    var same = JSON.stringify(sortObj(cur)) === JSON.stringify(sortObj(r.index));
    if (same && !r.mergeHead && !f.has("--allow-empty")) {
      var s = status(w, r);
      ctx.out(r.head.ref ? "On branch " + r.head.ref : "");
      if (s.untracked.length || s.unstaged.length) ctx.out("Changes not staged / untracked files present.\nno changes added to commit (use \"git add\" and/or \"git commit -a\")");
      else ctx.out("nothing to commit, working tree clean");
      return 1;
    }
    if (!msg) { ctx.err("Aborting commit due to empty commit message.\n  Hint: add a message with  git commit -m \"what you changed\""); return 1; }
    var parents = [parent];
    if (r.mergeHead) parents.push(r.mergeHead);
    var id = makeCommit(w, r, msg, parents, r.index);
    moveHead(r, id);
    r.mergeHead = null;
    var changed = 0;
    Object.keys(Object.assign({}, cur, r.index)).forEach(function (p) { if (cur[p] !== r.index[p]) changed++; });
    ctx.out("[" + (r.head.ref || "detached HEAD") + (parent ? "" : " (root-commit)") + " " + short(id) + "] " + msg.split("\n")[0]);
    ctx.out(" " + changed + " file" + (changed === 1 ? "" : "s") + " changed");
    w.changed("git");
  };
  function sortObj(o) { var r = {}; Object.keys(o).sort().forEach(function (k) { r[k] = o[k]; }); return r; }
  sub.log = function (r, args, ctx) {
    var f = DA.flags(args, { values: ["-n"] }), oneline = f.has("--oneline"), graph = f.has("--graph");
    var start = [headId(r)];
    if (f.has("--all")) Object.keys(r.branches).forEach(function (b) { start.push(r.branches[b]); });
    f._.forEach(function (ref) { var id = resolveRef(r, ref); if (id) start = [id]; });
    if (!start[0]) { ctx.err("fatal: your current branch '" + r.head.ref + "' does not have any commits yet"); return 128; }
    var seen = {}, list = [], stack = start.slice();
    while (stack.length) { var c = stack.pop(); if (!c || seen[c]) continue; seen[c] = 1; list.push(r.commits[c]); r.commits[c].parents.forEach(function (p) { stack.push(p); }); }
    list.sort(function (a, b) { return b.time - a.time; });
    var n = f.get("-n") ? parseInt(f.get("-n"), 10) : list.length;
    var labels = {};
    Object.keys(r.branches).forEach(function (b) { if (r.branches[b]) (labels[r.branches[b]] = labels[r.branches[b]] || []).push((r.head.ref === b ? "HEAD -> " : "") + b); });
    Object.keys(r.remoteRefs || {}).forEach(function (b) { var id = r.remoteRefs[b]; if (id) (labels[id] = labels[id] || []).push(b); });
    list.slice(0, n).forEach(function (c) {
      var lab = labels[c.id] ? [[" (" + labels[c.id].join(", ") + ")", "info"]] : [];
      var g = graph ? (c.parents.length > 1 ? "*   " : "* ") : "";
      if (oneline) ctx.out([[g, "err"], [short(c.id), "chg"]].concat(lab).concat([[" " + c.msg.split("\n")[0], ""]]));
      else {
        ctx.out([[g + "commit " + c.id, "chg"]].concat(lab));
        if (c.parents.length > 1) ctx.out("Merge: " + c.parents.map(short).join(" "));
        ctx.out("Author: " + c.author);
        ctx.out("");
        ctx.out("    " + c.msg.split("\n").join("\n    "));
        ctx.out("");
      }
    });
  };
  sub.diff = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args), staged = f.has("--staged", "--cached");
    if (f._.length >= 1 && resolveRef(r, f._[0])) {
      var a = treeOf(r, resolveRef(r, f._[0])), b = f._[1] ? treeOf(r, resolveRef(r, f._[1])) : working(w, r);
      Object.keys(Object.assign({}, a, b)).sort().forEach(function (p) { diffOut(ctx, p, a[p], b[p]); });
      return 0;
    }
    var from = staged ? treeOf(r, headId(r)) : r.index, to = staged ? r.index : working(w, r);
    var paths = Object.keys(from);
    if (staged) Object.keys(to).forEach(function (p) { if (paths.indexOf(p) < 0) paths.push(p); });
    paths.sort().forEach(function (p) {
      if (f._.length && f._.indexOf(p) < 0) return;
      diffOut(ctx, p, from[p], to[p] === undefined && !staged ? null : to[p]);
    });
  };
  sub.show = function (r, args, ctx) {
    var id = resolveRef(r, args[0] || "HEAD");
    if (!id) { ctx.err("fatal: bad revision '" + (args[0] || "HEAD") + "'"); return 128; }
    var c = r.commits[id];
    ctx.out("commit " + id, "chg"); ctx.out("Author: " + c.author); ctx.out(""); ctx.out("    " + c.msg); ctx.out("");
    var p = treeOf(r, c.parents[0]);
    Object.keys(Object.assign({}, p, c.tree)).sort().forEach(function (k) { diffOut(ctx, k, p[k], c.tree[k]); });
  };
  sub.branch = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args);
    if (f.has("-d", "-D")) {
      f._.forEach(function (b) {
        if (r.branches[b] === undefined) { ctx.err("error: branch '" + b + "' not found."); return; }
        if (r.head.ref === b) { ctx.err("error: Cannot delete branch '" + b + "' checked out"); return; }
        if (!f.has("-D") && !ancestors(r, headId(r))[r.branches[b]]) { ctx.err("error: The branch '" + b + "' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D " + b + "'."); return; }
        ctx.out("Deleted branch " + b + " (was " + short(r.branches[b]) + ").");
        delete r.branches[b];
      });
      w.changed("git");
      return ctx.errs.length ? 1 : 0;
    }
    if (f.has("-m", "-M") && f._.length) {
      var from = f._.length > 1 ? f._[0] : r.head.ref, to = f._[f._.length - 1];
      r.branches[to] = r.branches[from]; delete r.branches[from];
      if (r.head.ref === from) r.head.ref = to;
      w.changed("git");
      return 0;
    }
    if (f._.length) {
      var name = f._[0];
      if (!/^[A-Za-z0-9._/-]+$/.test(name)) { ctx.err("fatal: '" + name + "' is not a valid branch name"); return 128; }
      if (r.branches[name] !== undefined) { ctx.err("fatal: a branch named '" + name + "' already exists"); return 128; }
      if (!headId(r)) { ctx.err("fatal: Not a valid object name: '" + (r.head.ref || "HEAD") + "'.\n  Hint: make your first commit before creating branches."); return 128; }
      r.branches[name] = f._[1] ? resolveRef(r, f._[1]) : headId(r);
      w.changed("git");
      return 0;
    }
    var names = Object.keys(r.branches).sort();
    if (r.head.ref && names.indexOf(r.head.ref) < 0) names.unshift(r.head.ref);
    names.forEach(function (b) { ctx.out(r.head.ref === b ? [["* ", "ok"], [b, "ok"]] : [["  " + b, ""]]); });
    if (f.has("-a", "-r")) Object.keys(r.remoteRefs || {}).forEach(function (b) { ctx.out("  remotes/" + b, "err"); });
  };
  function isDirty(w, r) { var s = status(w, r); return s.staged.length || s.unstaged.length || s.conflicts.length; }
  function switchTo(r, target, ctx, create) {
    var w = ctx.world;
    if (create) {
      if (r.branches[target] !== undefined) { ctx.err("fatal: a branch named '" + target + "' already exists"); return 128; }
      r.branches[target] = headId(r);
      r.head = { ref: target };
      ctx.out("Switched to a new branch '" + target + "'");
      w.changed("git");
      return 0;
    }
    var id = r.branches[target];
    var isBranch = id !== undefined;
    if (!isBranch && r.remoteRefs && r.remoteRefs["origin/" + target] !== undefined) {
      r.branches[target] = r.remoteRefs["origin/" + target]; r.upstream[target] = "origin/" + target; id = r.branches[target]; isBranch = true;
      ctx.out("branch '" + target + "' set up to track 'origin/" + target + "'.");
    }
    if (!isBranch) { id = resolveRef(r, target); if (!id) { ctx.err("error: pathspec '" + target + "' did not match any file(s) known to git"); return 1; } }
    if (r.head.ref === target) { ctx.out("Already on '" + target + "'"); return 0; }
    var cur = treeOf(r, headId(r)), next = treeOf(r, id);
    if (isDirty(w, r)) {
      var wt = working(w, r), conflict = Object.keys(r.index).filter(function (p) { return (wt[p] !== r.index[p] || cur[p] !== r.index[p]) && cur[p] !== next[p]; });
      if (conflict.length) { ctx.err("error: Your local changes to the following files would be overwritten by checkout:\n\t" + conflict.join("\n\t") + "\nPlease commit your changes or stash them before you switch branches.\nAborting"); return 1; }
    }
    setWorkingTree(w, r, cur, next);
    Object.keys(cur).forEach(function (p) { if (!(p in next)) delete r.index[p]; });
    Object.keys(next).forEach(function (p) { if (r.index[p] === cur[p]) r.index[p] = next[p]; });
    r.head = isBranch ? { ref: target } : { id: id };
    ctx.out(isBranch ? "Switched to branch '" + target + "'" : "Note: switching to '" + target + "'.\nYou are in 'detached HEAD' state.");
    w.changed("git");
    return 0;
  }
  sub.checkout = function (r, args, ctx) {
    var f = DA.flags(args, { values: ["-b", "-B"] });
    if (f.get("-b")) return switchTo(r, f.get("-b"), ctx, true);
    var dd = args.indexOf("--");
    if (dd >= 0) return sub.restore(r, args.slice(dd + 1), ctx);
    if (!f._.length) { ctx.err("usage: git checkout <branch>  or  git checkout -b <new-branch>"); return 1; }
    if (r.branches[f._[0]] === undefined && !resolveRef(r, f._[0]) && ctx.world.fs.exists(ctx.world.abs(f._[0]))) return sub.restore(r, f._, ctx);
    return switchTo(r, f._[0], ctx, false);
  };
  sub["switch"] = function (r, args, ctx) {
    var f = DA.flags(args, { values: ["-c", "-C"] });
    if (f.get("-c")) return switchTo(r, f.get("-c"), ctx, true);
    if (!f._.length) { ctx.err("fatal: missing branch or commit argument"); return 128; }
    return switchTo(r, f._[0], ctx, false);
  };
  sub.restore = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args), head = treeOf(r, headId(r));
    f._.forEach(function (p) {
      var rel = w.abs(p).slice(r.root.length + 1);
      if (f.has("--staged", "-S")) { if (rel in head) r.index[rel] = head[rel]; else delete r.index[rel]; }
      else { if (rel in r.index) w.fs.write(r.root + "/" + rel, r.index[rel]); else ctx.err("error: pathspec '" + p + "' did not match any file(s) known to git"); }
    });
    w.changed("git");
    return ctx.errs.length ? 1 : 0;
  };
  sub.merge = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-m"] });
    if (f.has("--abort")) {
      if (!r.mergeHead) { ctx.err("fatal: There is no merge to abort (MERGE_HEAD missing)."); return 128; }
      var t = treeOf(r, headId(r));
      setWorkingTree(w, r, working(w, r), t);
      r.index = JSON.parse(JSON.stringify(t)); r.mergeHead = null; r.conflicts = {};
      w.changed("git");
      return 0;
    }
    var name = f._[0], theirs = resolveRef(r, name), ours = headId(r);
    if (!theirs) { ctx.err("merge: " + name + " - not something we can merge"); return 1; }
    if (isDirty(w, r)) { ctx.err("error: Your local changes would be overwritten by merge. Commit or stash them first."); return 1; }
    if (ancestors(r, ours)[theirs]) { ctx.out("Already up to date."); return 0; }
    if (!ours || ancestors(r, theirs)[ours]) {
      var cur = treeOf(r, ours), nxt = treeOf(r, theirs);
      setWorkingTree(w, r, cur, nxt);
      r.index = JSON.parse(JSON.stringify(nxt));
      moveHead(r, theirs);
      ctx.out("Updating " + short(ours) + ".." + short(theirs) + "\nFast-forward");
      Object.keys(Object.assign({}, cur, nxt)).forEach(function (p) { if (cur[p] !== nxt[p]) ctx.out(" " + p + " | changed", "ok"); });
      w.changed("git");
      return 0;
    }
    if (!identity(w)) return needIdentity(ctx);
    var base = treeOf(r, mergeBase(r, ours, theirs)), A = treeOf(r, ours), B = treeOf(r, theirs), result = {}, conflicts = [];
    Object.keys(Object.assign({}, base, A, B)).forEach(function (p) {
      var a = A[p], b = B[p], o = base[p];
      if (a === b) { if (a !== undefined) result[p] = a; }
      else if (a === o) { if (b !== undefined) result[p] = b; }
      else if (b === o) { if (a !== undefined) result[p] = a; }
      else {
        conflicts.push(p);
        result[p] = "<<<<<<< HEAD\n" + (a || "") + (a && a[a.length - 1] !== "\n" ? "\n" : "") + "=======\n" + (b || "") + (b && b[b.length - 1] !== "\n" ? "\n" : "") + ">>>>>>> " + name + "\n";
      }
    });
    setWorkingTree(w, r, A, result);
    r.index = {};
    Object.keys(result).forEach(function (p) { if (conflicts.indexOf(p) < 0) r.index[p] = result[p]; else r.index[p] = A[p]; });
    if (conflicts.length) {
      r.mergeHead = theirs;
      conflicts.forEach(function (p) { r.conflicts[p] = true; ctx.out("Auto-merging " + p); ctx.out("CONFLICT (content): Merge conflict in " + p, "err"); });
      ctx.out("Automatic merge failed; fix conflicts and then commit the result.", "err");
      w.changed("git");
      return 1;
    }
    var id = makeCommit(w, r, f.get("-m") || "Merge branch '" + name + "'", [ours, theirs], result);
    moveHead(r, id);
    ctx.out("Merge made by the 'ort' strategy.");
    w.changed("git");
  };
  sub.reset = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args), target = resolveRef(r, f._[0] || "HEAD");
    if (f._[0] && target === undefined && w.fs.exists(w.abs(f._[0]))) return sub.restore(r, ["--staged"].concat(f._), ctx);
    if (target === undefined) { ctx.err("fatal: ambiguous argument '" + f._[0] + "': unknown revision"); return 128; }
    var t = treeOf(r, target);
    if (f.has("--hard")) { setWorkingTree(w, r, working(w, r), t); r.index = JSON.parse(JSON.stringify(t)); r.conflicts = {}; r.mergeHead = null; }
    else if (!f.has("--soft")) r.index = JSON.parse(JSON.stringify(t));
    moveHead(r, target);
    if (f.has("--hard")) ctx.out("HEAD is now at " + short(target) + " " + (target ? r.commits[target].msg.split("\n")[0] : ""));
    w.changed("git");
  };
  sub.revert = function (r, args, ctx) {
    var w = ctx.world, id = resolveRef(r, args.filter(function (a) { return a[0] !== "-"; })[0] || "HEAD");
    if (!id) { ctx.err("fatal: bad revision"); return 128; }
    if (!identity(w)) return needIdentity(ctx);
    var c = r.commits[id], parent = treeOf(r, c.parents[0]), cur = treeOf(r, headId(r)), next = JSON.parse(JSON.stringify(cur));
    Object.keys(Object.assign({}, parent, c.tree)).forEach(function (p) {
      if (parent[p] === c.tree[p]) return;
      if (parent[p] === undefined) delete next[p]; else next[p] = parent[p];
    });
    setWorkingTree(w, r, cur, next);
    r.index = JSON.parse(JSON.stringify(next));
    var nid = makeCommit(w, r, 'Revert "' + c.msg.split("\n")[0] + '"', [headId(r)], next);
    moveHead(r, nid);
    ctx.out("[" + (r.head.ref || "HEAD") + " " + short(nid) + "] Revert \"" + c.msg.split("\n")[0] + "\"");
    w.changed("git");
  };
  sub.stash = function (r, args, ctx) {
    var w = ctx.world, op = args[0] || "push", head = treeOf(r, headId(r));
    if (op === "push" || op === "save") {
      if (!isDirty(w, r)) { ctx.out("No local changes to save"); return 0; }
      r.stash.unshift({ index: JSON.parse(JSON.stringify(r.index)), wt: working(w, r) });
      setWorkingTree(w, r, working(w, r), Object.assign({}, head, untrackedOnly(w, r)));
      r.index = JSON.parse(JSON.stringify(head));
      ctx.out("Saved working directory and index state WIP on " + r.head.ref);
    } else if (op === "pop" || op === "apply") {
      var s = r.stash[0];
      if (!s) { ctx.err("No stash entries found."); return 1; }
      setWorkingTree(w, r, working(w, r), s.wt); r.index = s.index;
      if (op === "pop") { r.stash.shift(); ctx.out("Dropped refs/stash@{0}"); }
    } else if (op === "list") r.stash.forEach(function (s, i) { ctx.out("stash@{" + i + "}: WIP on " + r.head.ref); });
    w.changed("git");
  };
  function untrackedOnly(w, r) { var wt = working(w, r), o = {}; Object.keys(wt).forEach(function (p) { if (!(p in r.index)) o[p] = wt[p]; }); return o; }
  sub.remote = function (r, args, ctx) {
    var w = ctx.world;
    if (args[0] === "add") {
      if (r.remotes[args[1]]) { ctx.err("error: remote " + args[1] + " already exists."); return 3; }
      r.remotes[args[1]] = args[2];
      w.changed("git");
      return 0;
    }
    if (args[0] === "remove" || args[0] === "rm") { delete r.remotes[args[1]]; return 0; }
    if (args[0] === "set-url") { r.remotes[args[1]] = args[2]; return 0; }
    Object.keys(r.remotes).forEach(function (k) {
      if (args[0] === "-v") { ctx.out(k + "\t" + r.remotes[k] + " (fetch)"); ctx.out(k + "\t" + r.remotes[k] + " (push)"); }
      else ctx.out(k);
    });
  };
  function remoteStore(w, url) {
    url = String(url || "").replace(/\.git$/, "");
    return w.git.remotes[url];
  }
  DA.gitRemote = function (w, url, data) {
    url = url.replace(/\.git$/, "");
    w.git.remotes[url] = w.git.remotes[url] || { commits: {}, branches: {}, ci: !!(data && data.ci) };
    if (data) Object.assign(w.git.remotes[url], data);
    return w.git.remotes[url];
  };
  function copyCommits(from, to, id) {
    var stack = [id];
    while (stack.length) { var c = stack.pop(); if (!c || to[c]) continue; to[c] = JSON.parse(JSON.stringify(from[c])); from[c].parents.forEach(function (p) { stack.push(p); }); }
  }
  sub.push = function (r, args, ctx) {
    var w = ctx.world, f = DA.flags(args), remote = f._[0] || "origin", branch = f._[1] || r.head.ref;
    if (!f._[0] && r.upstream[r.head.ref]) remote = r.upstream[r.head.ref].split("/")[0];
    if (!r.remotes[remote]) { ctx.err("fatal: '" + remote + "' does not appear to be a git repository\nfatal: Could not read from remote repository.\n  Hint: connect one first:  git remote add origin <url>"); return 128; }
    if (!f._[0] && !r.upstream[r.head.ref] && !f.has("-u", "--set-upstream")) {
      ctx.err("fatal: The current branch " + r.head.ref + " has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream origin " + r.head.ref + "\n");
      return 128;
    }
    var store = remoteStore(w, r.remotes[remote]);
    if (!store) { ctx.err("remote: Repository not found.\nfatal: repository '" + r.remotes[remote] + "' not found"); return 128; }
    var local = r.branches[branch];
    if (!local) { ctx.err("error: src refspec " + branch + " does not match any\n  Hint: make a commit first."); return 1; }
    var theirs = store.branches[branch];
    if (theirs && theirs !== local && !ancestors(r, local)[theirs] && !f.has("--force", "-f")) {
      ctx.err(" ! [rejected]        " + branch + " -> " + branch + " (fetch first)\nerror: failed to push some refs to '" + r.remotes[remote] + "'\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally. Run  git pull  first, then push again.");
      return 1;
    }
    if (theirs === local) { ctx.out("Everything up-to-date"); return 0; }
    copyCommits(r.commits, store.commits, local);
    store.branches[branch] = local;
    r.remoteRefs = r.remoteRefs || {};
    r.remoteRefs[remote + "/" + branch] = local;
    if (f.has("-u", "--set-upstream")) { r.upstream[branch] = remote + "/" + branch; }
    ctx.out("To " + r.remotes[remote]);
    ctx.out((theirs ? "   " + short(theirs) + ".." + short(local) + "  " : " * [new branch]      ") + branch + " -> " + branch, "ok");
    if (f.has("-u", "--set-upstream")) ctx.out("branch '" + branch + "' set up to track '" + remote + "/" + branch + "'.");
    w.changed("git");
    if (store.ci && w.ci) w.ci.onPush(store, branch, local, ctx);
  };
  function fetch(r, ctx, remote) {
    var w = ctx.world, store = remoteStore(w, r.remotes[remote]);
    if (!store) { ctx.err("fatal: '" + remote + "' does not appear to be a git repository"); return false; }
    r.remoteRefs = r.remoteRefs || {};
    Object.keys(store.branches).forEach(function (b) {
      copyCommits(store.commits, r.commits, store.branches[b]);
      r.remoteRefs[remote + "/" + b] = store.branches[b];
    });
    return true;
  }
  sub.fetch = function (r, args, ctx) { if (!fetch(r, ctx, args[0] || "origin")) return 128; ctx.world.changed("git"); };
  sub.pull = function (r, args, ctx) {
    var remote = args[0] || "origin", branch = args[1] || r.head.ref;
    if (!r.remotes[remote]) { ctx.err("fatal: '" + remote + "' does not appear to be a git repository"); return 128; }
    if (!fetch(r, ctx, remote)) return 128;
    if (r.remoteRefs[remote + "/" + branch] === undefined) { ctx.err("fatal: couldn't find remote ref " + branch); return 1; }
    ctx.out("From " + r.remotes[remote]);
    return sub.merge(r, [remote + "/" + branch], ctx);
  };
  sub.clone = function (r0, args, ctx) {
    var w = ctx.world, url = args[0], store = remoteStore(w, url);
    if (!url) { ctx.err("usage: git clone <url> [<dir>]"); return 129; }
    var name = args[1] || url.replace(/\.git$/, "").split("/").pop();
    if (!store) { ctx.err("Cloning into '" + name + "'...\nremote: Repository not found.\nfatal: repository '" + url + "' not found"); return 128; }
    var dir = w.abs(name);
    if (w.fs.exists(dir) && w.fs.list(dir).length) { ctx.err("fatal: destination path '" + name + "' already exists and is not an empty directory."); return 128; }
    ctx.out("Cloning into '" + name + "'...");
    w.fs.mkdirp(dir + "/.git", w.user);
    var r = w.git.repos[dir] = newRepo(dir);
    r.remotes.origin = url;
    fetch(r, ctx, "origin");
    var def = store.branches.main ? "main" : Object.keys(store.branches)[0];
    if (def) {
      r.branches[def] = store.branches[def]; r.head = { ref: def }; r.upstream[def] = "origin/" + def;
      var t = treeOf(r, r.branches[def]);
      setWorkingTree(w, r, {}, t);
      r.index = JSON.parse(JSON.stringify(t));
    }
    ctx.out("Receiving objects: 100%, done.");
    w.changed("git");
  };

  cmd("git", function (args, ctx) {
    var w = ctx.world, s = args[0];
    if (!s || s === "--help" || s === "help") {
      ctx.out(["usage: git <command> [<args>]", "", "  init      start a new repository", "  status    what changed", "  add       stage changes for the next commit", "  commit    save a snapshot", "  log       history", "  branch    list or create branches", "  switch    move to a branch  (switch -c makes a new one)", "  merge     join another branch into this one", "  diff      see exact changes", "  push/pull share with a remote", "  clone     copy a remote repository"]);
      return 0;
    }
    if (s === "--version" || s === "version") { ctx.out("git version 2.43.0"); return 0; }
    if (!sub[s]) { ctx.err("git: '" + s + "' is not a git command. See 'git --help'."); return 1; }
    if (s === "init" || s === "config" || s === "clone") return sub[s](null, args.slice(1), ctx);
    var r = repoFor(w);
    if (!r) { ctx.err("fatal: not a git repository (or any of the parent directories): .git\n  Hint: run  git init  first, or  cd  into your project folder."); return 128; }
    return sub[s](r, args.slice(1), ctx);
  }, { help: "version control", group: "Git" });

  DA.completers = DA.completers || {};
  DA.completers.git = function (parts) { return parts.length === 2 ? Object.keys(sub) : []; };

  /* Secrets scanner used by the DevSecOps track. */
  DA.secretPatterns = [
    [/AKIA[0-9A-Z]{16}/, "aws-access-key"],
    [/(password|passwd|pwd|secret)\s*[=:]\s*['"]?(?!process\.env|os\.environ|\$\{|getenv|ENV\[)[^\s'"]{6,}/i, "generic-password"],
    [/ghp_[A-Za-z0-9]{20,}/, "github-token"],
    [/sk_live_[A-Za-z0-9]{10,}/, "stripe-key"],
    [/-----BEGIN (RSA |OPENSSH )?PRIVATE KEY-----/, "private-key"]
  ];
  cmd("gitleaks", function (args, ctx) {
    var w = ctx.world, r = repoFor(w);
    if (args[0] !== "detect" && args[0] !== "protect") { ctx.err("usage: gitleaks detect   (scan every commit)   |   gitleaks protect --staged"); return 1; }
    if (!r) { ctx.err("gitleaks: not a git repository"); return 1; }
    var findings = [];
    if (args[0] === "protect") {
      Object.keys(r.index).forEach(function (p) { scan(p, r.index[p], "staged"); });
    } else {
      Object.keys(r.commits).forEach(function (id) { var c = r.commits[id]; Object.keys(c.tree).forEach(function (p) { scan(p, c.tree[p], short(id)); }); });
    }
    function scan(p, txt, where) {
      DA.secretPatterns.forEach(function (sp) {
        String(txt || "").split("\n").forEach(function (l, i) {
          if (sp[0].test(l) && !findings.some(function (f) { return f.file === p && f.line === i + 1 && f.rule === sp[1]; })) findings.push({ file: p, line: i + 1, rule: sp[1], where: where, text: l.trim() });
        });
      });
    }
    ctx.out("    ○\n    │╲\n    │ ○\n    ○ ░\n    ░    gitleaks", "dim");
    if (!findings.length) { ctx.out("no leaks found", "ok"); return 0; }
    findings.forEach(function (f) {
      ctx.out("Finding:     " + f.text.replace(/([=:]\s*['"]?)(\S{3})\S+/, "$1$2***"), "err");
      ctx.out("RuleID:      " + f.rule + "\nFile:        " + f.file + "\nLine:        " + f.line + "\nCommit:      " + f.where + "\n");
    });
    ctx.out("leaks found: " + findings.length, "err");
    return 1;
  }, { help: "find secrets in a git repo", group: "Security" });
})();
