/* Ansible: a fleet of simulated servers, INI inventory, ad-hoc commands and
   playbooks with real PLAY/TASK/RECAP output, idempotency, handlers and --check. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  function Host(name, ip, os) {
    return { name: name, ip: ip, os: os || "Ubuntu 24.04", up: true, sshOk: true, packages: { python3: "3.12", "openssh-server": "9.6" }, services: { ssh: { state: "started", enabled: true } }, files: { "/etc/ssh/sshd_config": { content: "# OpenSSH server configuration\nInclude /etc/ssh/sshd_config.d/*.conf\n\nPort 22\n#PermitRootLogin prohibit-password\nPubkeyAuthentication yes\nPasswordAuthentication yes\nKbdInteractiveAuthentication no\nUsePAM yes\nX11Forwarding yes\n", mode: "0644", owner: "root" } }, users: { root: [], ubuntu: ["sudo"] }, mem: 1987, cpus: 2 };
  }
  function Fleet(w) {
    this.w = w;
    this.hosts = {};
    var self = this;
    [["web1", "10.0.1.11"], ["web2", "10.0.1.12"], ["db1", "10.0.2.21"]].forEach(function (h) { self.add(h[0], h[1]); });
    this.runs = [];
  }
  Fleet.prototype.add = function (name, ip, os) {
    var h = Host(name, ip, os), w = this.w;
    this.hosts[name] = h;
    if (w.net) {
      w.net.dns[name] = ip;
      w.net.dns[name + ".lab"] = ip;
      var remote = { name: name, ping: 2, get ports() { var p = { 22: 1 }; if (h.services.nginx && h.services.nginx.state === "started") p[80] = 1; if (h.services.postgresql && h.services.postgresql.state === "started") p[5432] = 1; return h.up ? p : {}; },
        http: function (req) { var path = req.path === "/" ? "/index.html" : req.path; var body = h.files["/var/www/html" + path]; if (body == null) return req.path === "/" ? { status: 200, body: "<h1>Welcome to nginx!</h1>", type: "text/html", server: "nginx/1.24.0" } : { status: 404, body: "<h1>404 Not Found</h1>", type: "text/html" }; return { status: 200, body: body.content, type: "text/html", server: "nginx/1.24.0" }; } };
      w.net.remote[ip] = remote;
    }
    return h;
  };
  DA.sims.fleet = { create: function (w) { return new Fleet(w); } };

  /* ------------------------------------------------ inventory */
  function parseInventory(text) {
    var inv = { groups: { all: [], ungrouped: [] }, hostvars: {}, groupvars: {}, children: {} }, group = "ungrouped", mode = "hosts";
    String(text).split("\n").forEach(function (raw, i) {
      var l = raw.replace(/[#;].*$/, "").trim();
      if (!l) return;
      var g = /^\[([^\]:]+)(?::(vars|children))?\]$/.exec(l);
      if (g) { group = g[1]; mode = g[2] || "hosts"; if (mode === "hosts") inv.groups[group] = inv.groups[group] || []; if (mode === "children") inv.children[group] = inv.children[group] || []; return; }
      if (mode === "vars") { var kv = l.split("="); (inv.groupvars[group] = inv.groupvars[group] || {})[kv[0].trim()] = kv.slice(1).join("=").trim(); return; }
      if (mode === "children") { inv.children[group].push(l); return; }
      var parts = l.split(/\s+/), name = parts[0], vars = {};
      parts.slice(1).forEach(function (p) { var k = p.split("="); vars[k[0]] = k.slice(1).join("="); });
      var rng = /^(.*)\[(\d+):(\d+)\](.*)$/.exec(name), names = [name];
      if (rng) { names = []; for (var n = +rng[2]; n <= +rng[3]; n++) names.push(rng[1] + n + rng[4]); }
      names.forEach(function (nm) { inv.groups[group].push(nm); if (inv.groups.all.indexOf(nm) < 0) inv.groups.all.push(nm); inv.hostvars[nm] = Object.assign(inv.hostvars[nm] || {}, vars); });
      void i;
    });
    Object.keys(inv.children).forEach(function (pg) { inv.groups[pg] = inv.groups[pg] || []; inv.children[pg].forEach(function (cg) { (inv.groups[cg] || []).forEach(function (h) { if (inv.groups[pg].indexOf(h) < 0) inv.groups[pg].push(h); }); }); });
    return inv;
  }
  function selectHosts(inv, pattern) {
    var out = [];
    String(pattern || "all").split(/[:,]/).forEach(function (p) {
      p = p.trim();
      if (!p) return;
      var neg = p[0] === "!", and = p[0] === "&";
      if (neg || and) p = p.slice(1);
      var set = inv.groups[p] ? inv.groups[p] : p === "*" ? inv.groups.all : inv.groups.all.filter(function (h) { return DA.globRe(p).test(h); });
      if (neg) out = out.filter(function (h) { return set.indexOf(h) < 0; });
      else if (and) out = out.filter(function (h) { return set.indexOf(h) >= 0; });
      else set.forEach(function (h) { if (out.indexOf(h) < 0) out.push(h); });
    });
    return out;
  }
  function loadInventory(w, path) {
    var p = path ? w.abs(path) : null;
    if (path && /,$/.test(path)) return parseInventory(path.split(",").filter(Boolean).join("\n"));
    if (!p) {
      var cfg = w.fs.read(w.cwd + "/ansible.cfg");
      var m = cfg && /inventory\s*=\s*(\S+)/.exec(cfg);
      p = m ? w.fs.norm(m[1], w.cwd) : "/etc/ansible/hosts";
    }
    var t = w.fs.read(p);
    if (t == null) return { missing: p };
    var inv = parseInventory(t);
    inv.dir = p.split("/").slice(0, -1).join("/");
    return inv;
  }
  function hostVars(w, inv, h, dir) {
    var v = {};
    var readYaml = function (p) { var t = w.fs.read(p); if (t == null) return null; try { return DA.yaml(t) || {}; } catch (e) { return null; } };
    ["all"].concat(Object.keys(inv.groups).filter(function (g) { return g !== "all" && inv.groups[g].indexOf(h) >= 0; })).forEach(function (g) {
      Object.assign(v, inv.groupvars[g] || {});
      [inv.dir, dir].forEach(function (d) { if (!d) return; var y = readYaml(d + "/group_vars/" + g + ".yml") || readYaml(d + "/group_vars/" + g + ".yaml"); if (y) Object.assign(v, y); });
    });
    Object.assign(v, inv.hostvars[h] || {});
    v.inventory_hostname = h;
    return v;
  }

  /* ------------------------------------------------ templating */
  function render(s, vars) {
    return String(s).replace(/\{\{\s*([^}]+?)\s*\}\}/g, function (m, e) {
      var filt = e.split("|").map(function (x) { return x.trim(); }), v = lookup(filt[0], vars);
      filt.slice(1).forEach(function (f) { if (f === "upper") v = String(v).toUpperCase(); else if (f === "lower") v = String(v).toLowerCase(); else if (/^default\(/.test(f) && (v === undefined || v === null)) v = f.replace(/^default\(\s*['"]?|['"]?\s*\)$/g, ""); });
      if (v === undefined) throw new Error("'" + filt[0] + "' is undefined. 'dict object' has no attribute '" + filt[0] + "'");
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    });
  }
  function lookup(path, vars) {
    var m = /^'(.*)'$|^"(.*)"$/.exec(path);
    if (m) return m[1] != null ? m[1] : m[2];
    if (/^\d+$/.test(path)) return +path;
    var parts = path.split("."), v = vars;
    for (var i = 0; i < parts.length; i++) { if (v == null) return undefined; v = v[parts[i]]; }
    return v;
  }
  function deepRender(o, vars) {
    if (typeof o === "string") { var whole = /^\{\{\s*([\w.]+)\s*\}\}$/.exec(o.trim()); if (whole) { var v = lookup(whole[1], vars); if (v === undefined) throw new Error("'" + whole[1] + "' is undefined"); return v; } return render(o, vars); }
    if (Array.isArray(o)) return o.map(function (x) { return deepRender(x, vars); });
    if (o && typeof o === "object") { var r = {}; Object.keys(o).forEach(function (k) { r[k] = deepRender(o[k], vars); }); return r; }
    return o;
  }
  function evalWhen(cond, vars) {
    var c = String(cond).trim(), m;
    if ((m = /^(.+?)\s+is\s+(not\s+)?defined$/.exec(c))) { var d = lookup(m[1].trim(), vars) !== undefined; return m[2] ? !d : d; }
    if ((m = /^(.+?)\s*(==|!=)\s*(.+)$/.exec(c))) { var a = lookup(m[1].trim(), vars), b = lookup(m[3].trim(), vars); if (b === undefined) b = m[3].trim(); return m[2] === "==" ? String(a) === String(b) : String(a) !== String(b); }
    if ((m = /^not\s+(.+)$/.exec(c))) return !truthy(lookup(m[1].trim(), vars));
    return truthy(lookup(c, vars));
  }
  function truthy(v) { return v === true || v === "true" || v === "yes" || v === "True" || (typeof v === "number" && v !== 0) || (typeof v === "string" && v !== "" && v !== "false" && v !== "no"); }
  function kvArgs(s) {
    var o = {}, re = /(\w+)=("([^"]*)"|'([^']*)'|(\S+))/g, m;
    while ((m = re.exec(String(s)))) o[m[1]] = m[3] != null ? m[3] : m[4] != null ? m[4] : m[5];
    return o;
  }

  /* ------------------------------------------------ modules */
  var KNOWN_PKGS = { nginx: "1.24.0", apache2: "2.4.58", postgresql: "16+257", redis: "7.0.15", "redis-server": "7.0.15", git: "2.43.0", curl: "8.5.0", htop: "3.3.0", docker: "24.0.7", "docker.io": "24.0.7", nodejs: "18.19.1", python3: "3.12", "python3-pip": "24.0", ufw: "0.36.2", vim: "9.1", tree: "2.1.1", unzip: "6.0", fail2ban: "1.0.2", certbot: "2.9.0", jq: "1.7.1", "openjdk-17-jdk": "17.0.13" };
  var SERVICE_OF = { nginx: "nginx", apache2: "apache2", postgresql: "postgresql", redis: "redis-server", "redis-server": "redis-server", "docker.io": "docker", docker: "docker", fail2ban: "fail2ban", ufw: "ufw" };
  var MOD = {};
  MOD.ping = function () { return { changed: false, data: { ping: "pong" } }; };
  MOD.setup = function (a, h) { return { changed: false, data: { ansible_facts: { ansible_hostname: h.name, ansible_distribution: h.os.split(" ")[0], ansible_os_family: /Ubuntu|Debian/.test(h.os) ? "Debian" : "RedHat", ansible_distribution_version: h.os.split(" ")[1], ansible_default_ipv4: { address: h.ip }, ansible_memtotal_mb: h.mem, ansible_processor_vcpus: h.cpus } } }; };
  MOD.apt = MOD.package = MOD.yum = MOD.dnf = function (a, h, o) {
    if (!o.become) return { failed: true, msg: "Failed to lock apt for exclusive operation: Failed to lock directory /var/lib/apt/lists/: E:Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)", hint: "Package installs need root. Add  become: true  to the play (or -b for ad-hoc)." };
    if (a.update_cache && !a.name) return { changed: false, msg: "cache updated" };
    var names = Array.isArray(a.name) ? a.name : String(a.name || "").split(",").filter(Boolean);
    if (!names.length) return { failed: true, msg: "missing required arguments: name" };
    var state = a.state || "present", changed = false;
    for (var i = 0; i < names.length; i++) {
      var n = names[i].trim();
      if (state === "absent") { if (h.packages[n]) { changed = true; if (!o.check) { delete h.packages[n]; delete h.services[SERVICE_OF[n]]; } } continue; }
      if (!KNOWN_PKGS[n]) return { failed: true, msg: "No package matching '" + n + "' is available" };
      if (!h.packages[n]) { changed = true; if (!o.check) { h.packages[n] = KNOWN_PKGS[n]; if (SERVICE_OF[n]) h.services[SERVICE_OF[n]] = { state: "started", enabled: true }; if (n === "nginx" && !h.files["/var/www/html/index.nginx-debian.html"]) h.files["/etc/nginx/nginx.conf"] = { content: "user www-data;\n", mode: "0644" }; } }
    }
    return { changed: changed };
  };
  MOD.service = MOD.systemd = MOD.systemd_service = function (a, h, o) {
    if (!a.name) return { failed: true, msg: "missing required arguments: name" };
    var s = h.services[a.name];
    if (!s) return { failed: true, msg: "Could not find the requested service " + a.name + ": host", hint: o.check ? "In --check mode the earlier install did not really happen, so the service does not exist yet. This is normal on a first dry run." : "Install the package first (apt: name=" + a.name + ") — a service only exists once its package is installed." };
    if (!o.become) return { failed: true, msg: "Unable to " + (a.state || "manage") + " service " + a.name + ": Failed to start " + a.name + ".service: Access denied", hint: "Managing services needs  become: true" };
    var changed = false, want = a.state;
    if (want === "started" && s.state !== "started") { changed = true; if (!o.check) s.state = "started"; }
    if (want === "stopped" && s.state !== "stopped") { changed = true; if (!o.check) s.state = "stopped"; }
    if (want === "restarted" || want === "reloaded") { changed = true; if (!o.check) { s.state = "started"; s.restarts = (s.restarts || 0) + 1; } }
    if (a.enabled != null) { var en = truthy(a.enabled); if (s.enabled !== en) { changed = true; if (!o.check) s.enabled = en; } }
    return { changed: changed, data: { name: a.name, state: s.state } };
  };
  function writeFile(h, o, dest, content, mode, owner) {
    var cur = h.files[dest];
    if (!o.become && /^\/(etc|var|usr|opt)\//.test(dest)) return { failed: true, msg: "Destination " + dest.split("/").slice(0, -1).join("/") + " not writable", hint: "Writing under " + dest.split("/").slice(0, 2).join("/") + " needs  become: true" };
    var changed = !cur || cur.content !== content || (mode && cur.mode !== String(mode)) || (owner && cur.owner !== owner);
    if (changed && !o.check) h.files[dest] = { content: content, mode: String(mode || (cur && cur.mode) || "0644"), owner: owner || (cur && cur.owner) || "root" };
    return { changed: !!changed, diff: changed && cur ? DA.diffLines(cur.content, content) : null, data: { dest: dest } };
  }
  MOD.copy = function (a, h, o, ctx) {
    if (!a.dest) return { failed: true, msg: "missing required arguments: dest" };
    var content = a.content;
    if (content == null) {
      if (!a.src) return { failed: true, msg: "src (or content) is required" };
      var p = ctx.w.fs.norm(a.src, ctx.dir + "/files"), t = ctx.w.fs.read(p);
      if (t == null) { p = ctx.w.fs.norm(a.src, ctx.dir); t = ctx.w.fs.read(p); }
      if (t == null) return { failed: true, msg: "Could not find or access '" + a.src + "'\nSearched in:\n\t" + ctx.dir + "/files/" + a.src + "\n\t" + ctx.dir + "/" + a.src + " on the Ansible Controller." };
      content = t;
    }
    var dest = /\/$/.test(a.dest) ? a.dest + String(a.src).split("/").pop() : a.dest;
    return writeFile(h, o, dest, String(content), a.mode, a.owner);
  };
  MOD.template = function (a, h, o, ctx) {
    if (!a.src || !a.dest) return { failed: true, msg: "missing required arguments: src, dest" };
    var p = ctx.w.fs.norm(a.src, ctx.dir + "/templates"), t = ctx.w.fs.read(p);
    if (t == null) { p = ctx.w.fs.norm(a.src, ctx.dir); t = ctx.w.fs.read(p); }
    if (t == null) return { failed: true, msg: "Could not find or access '" + a.src + "' (looked in templates/ next to the playbook)" };
    var out;
    try { out = render(t, ctx.vars); } catch (e) { return { failed: true, msg: "AnsibleUndefinedVariable: " + e.message }; }
    return writeFile(h, o, a.dest, out, a.mode, a.owner);
  };
  MOD.file = function (a, h, o) {
    var path = a.path || a.dest || a.name;
    if (!path) return { failed: true, msg: "missing required arguments: path" };
    var st = a.state || "file";
    if (st === "absent") { var had = Object.keys(h.files).some(function (f) { return f === path || f.indexOf(path + "/") === 0; }); if (had && !o.check) Object.keys(h.files).forEach(function (f) { if (f === path || f.indexOf(path + "/") === 0) delete h.files[f]; }); return { changed: had }; }
    if (st === "directory") { var d = h.files[path + "/"]; var ch = !d || (a.mode && d.mode !== String(a.mode)); if (ch && !o.check) h.files[path + "/"] = { dir: true, content: "", mode: String(a.mode || "0755"), owner: a.owner || "root" }; return { changed: !!ch }; }
    if (st === "touch") { if (!o.check) h.files[path] = h.files[path] || { content: "", mode: String(a.mode || "0644") }; return { changed: true }; }
    var f = h.files[path];
    if (!f) return { failed: true, msg: "file (" + path + ") is absent, cannot continue" };
    var c2 = a.mode && f.mode !== String(a.mode);
    if (c2 && !o.check) f.mode = String(a.mode);
    return { changed: !!c2 };
  };
  MOD.lineinfile = function (a, h, o) {
    var path = a.path || a.dest, f = h.files[path];
    if (!f) { if (a.create) f = { content: "", mode: "0644" }; else return { failed: true, msg: "Destination " + path + " does not exist !" }; }
    var lines = f.content ? f.content.replace(/\n$/, "").split("\n") : [], re = a.regexp ? new RegExp(a.regexp) : null, idx = -1;
    lines.forEach(function (l, i) { if ((re && re.test(l)) || l === a.line) idx = i; });
    if ((a.state || "present") === "absent") { if (idx < 0) return { changed: false }; lines.splice(idx, 1); }
    else { if (idx >= 0 && lines[idx] === a.line) return { changed: false }; if (idx >= 0) lines[idx] = a.line; else lines.push(a.line); }
    if (!o.check) h.files[path] = Object.assign({}, f, { content: lines.join("\n") + "\n" });
    return { changed: true };
  };
  MOD.user = function (a, h, o) {
    if (!o.become) return { failed: true, msg: "useradd: Permission denied.", hint: "Creating users needs  become: true" };
    var u = h.users[a.name], groups = a.groups ? (Array.isArray(a.groups) ? a.groups : String(a.groups).split(",")) : [];
    if ((a.state || "present") === "absent") { if (!u) return { changed: false }; if (!o.check) delete h.users[a.name]; return { changed: true }; }
    if (!u) { if (!o.check) h.users[a.name] = groups.slice(); return { changed: true }; }
    var missing = groups.filter(function (g) { return u.indexOf(g) < 0; });
    if (missing.length && !o.check) missing.forEach(function (g) { u.push(g); });
    return { changed: missing.length > 0 };
  };
  MOD.command = MOD.shell = MOD.raw = function (a, h, o) {
    var c = a._raw || a.cmd || "";
    if (a.creates && h.files[a.creates]) return { changed: false, skipped: true, msg: "skipped, since " + a.creates + " exists" };
    if (o.check) return { changed: false, skipped: true, msg: "Command would have run if not in check mode" };
    var out = "";
    if (/^uptime/.test(c)) out = " 09:4" + (h.name.length % 10) + ":12 up 12 days,  3:0" + (h.ip.slice(-1)) + ",  1 user,  load average: 0.0" + (h.name.length % 9) + ", 0.03, 0.01";
    else if (/^hostname/.test(c)) out = h.name;
    else if (/^whoami/.test(c)) out = o.become ? "root" : "ubuntu";
    else if (/^(df)/.test(c)) out = "Filesystem      Size  Used Avail Use% Mounted on\n/dev/root        29G  " + (h.name === "db1" ? "26G  3.0G  90%" : "4.1G   25G  15%") + " /";
    else if (/^free/.test(c)) out = "               total        used        free\nMem:            1987         " + (400 + h.name.length * 37) + "        1100";
    else if (/^(cat)\s+(\S+)/.test(c)) { var fp = c.split(/\s+/)[1], ff = h.files[fp]; if (fp === "/etc/os-release") out = 'PRETTY_NAME="' + h.os + ' LTS"'; else if (!ff) return { failed: true, rc: 1, msg: "non-zero return code", stderr: "cat: " + fp + ": No such file or directory" }; else out = ff.content.replace(/\n$/, ""); }
    else if (/^systemctl is-active (\S+)/.test(c)) { var sv = h.services[c.split(/\s+/)[2]]; out = sv && sv.state === "started" ? "active" : "inactive"; if (out !== "active") return { failed: true, rc: 3, msg: "non-zero return code", stdout: out }; }
    else if (/^(nginx -v|nginx -t)/.test(c)) { if (!h.packages.nginx) return { failed: true, rc: 127, msg: "[Errno 2] No such file or directory: b'nginx'" }; out = "nginx version: nginx/1.24.0 (Ubuntu)"; }
    else if (/^echo /.test(c)) out = c.replace(/^echo\s+/, "").replace(/^["']|["']$/g, "");
    else if (/^(exit 1|false)/.test(c)) return { failed: true, rc: 1, msg: "non-zero return code" };
    else out = "";
    return { changed: true, data: { stdout: out, rc: 0, cmd: c }, stdout: out };
  };
  MOD.debug = function (a) { return { changed: false, data: { msg: a.msg !== undefined ? a.msg : a["var"] }, debug: true }; };
  MOD.fail = function (a) { return { failed: true, msg: a.msg || "Failed as requested from task" }; };
  MOD.ufw = function (a, h, o) { if (!o.become) return { failed: true, msg: "ERROR: You need to be root to run this script" }; h.fw = h.fw || {}; var k = a.rule + ":" + a.port; if (a.state === "enabled") { var c = !h.fwOn; if (!o.check) h.fwOn = true; return { changed: c }; } if (h.fw[k]) return { changed: false }; if (!o.check) h.fw[k] = true; return { changed: true }; };
  MOD.git = function (a, h, o) { var d = a.dest; if (h.files[d + "/.git"]) return { changed: false }; if (!o.check) { h.files[d + "/.git"] = { content: "", mode: "0755" }; h.files[d + "/README.md"] = { content: "# app\n", mode: "0644" }; } return { changed: true }; };
  MOD.wait_for = function () { return { changed: false }; };
  MOD.gather_facts = MOD.setup;
  var ALIASES = {};
  Object.keys(MOD).forEach(function (k) { ALIASES["ansible.builtin." + k] = k; ALIASES["ansible.posix." + k] = k; ALIASES["community.general." + k] = k; });
  DA.ansibleModules = MOD;

  /* ------------------------------------------------ execution */
  function header(ctx, kind, name) {
    var t = name === "" ? kind + " " : kind + " [" + name + "] ";
    ctx.out(t + new Array(Math.max(4, 72 - t.length)).join("*"), "b");
  }
  function hostResult(ctx, hn, r, verbose) {
    if (r.unreachable) { ctx.out([["fatal: [" + hn + "]: UNREACHABLE! => {\"changed\": false, \"msg\": \"Failed to connect to the host via ssh: " + r.msg + "\", \"unreachable\": true}", "err"]]); return; }
    if (r.failed) {
      var j = { changed: false, msg: r.msg };
      if (r.rc != null) j.rc = r.rc;
      if (r.stderr) j.stderr = r.stderr;
      ctx.out([["fatal: [" + hn + "]: FAILED! => " + JSON.stringify(j), "err"]]);
      if (r.hint) ctx.out([["  Hint: " + r.hint, "warn"]]);
      return;
    }
    if (r.skipped) { ctx.out([["skipping: [" + hn + "]", "info"]]); return; }
    var lab = r.changed ? ["changed", "warn"] : ["ok", "ok"];
    if (r.debug) { ctx.out([["ok: [" + hn + "] => " + JSON.stringify(r.data, null, 4).replace(/\n/g, "\n"), "ok"]]); return; }
    ctx.out([[lab[0] + ": [" + hn + "]" + (r.item !== undefined ? " => (item=" + (typeof r.item === "object" ? JSON.stringify(r.item) : r.item) + ")" : ""), lab[1]]]);
    if (verbose && r.data) ctx.out([["  " + JSON.stringify(r.data), "dim"]]);
    if (r.diff && ctx.showDiff) r.diff.forEach(function (d) { ctx.out([[(d[0] === "+" ? "+" : d[0] === "-" ? "-" : " ") + d[1], d[0] === "+" ? "add" : d[0] === "-" ? "del" : "dim"]]); });
  }
  function reach(fleet, hn, inv) {
    var vars = inv.hostvars[hn] || {}, target = vars.ansible_host || hn;
    var h = fleet.hosts[hn] || Object.keys(fleet.hosts).map(function (k) { return fleet.hosts[k]; }).filter(function (x) { return x.ip === target || x.name === target; })[0];
    if (!h) return { err: "ssh: Could not resolve hostname " + target + ": Name or service not known" };
    if (!h.up) return { err: "ssh: connect to host " + h.ip + " port 22: Connection timed out" };
    if (!h.sshOk) return { err: "ubuntu@" + h.ip + ": Permission denied (publickey)." };
    return { h: h };
  }
  function runModule(name, args, h, o, ctx) {
    var m = MOD[ALIASES[name] || name];
    if (!m) return null;
    try { return m(args || {}, h, o, ctx); } catch (e) { return { failed: true, msg: e.message }; }
  }
  function similar(n) { var best = null; Object.keys(MOD).forEach(function (k) { if (!best && (k.indexOf(n) === 0 || n.indexOf(k) === 0 || lev(k, n) <= 2)) best = k; }); return best; }
  function lev(a, b) { var m = [], i, j; for (i = 0; i <= b.length; i++) m[i] = [i]; for (j = 0; j <= a.length; j++) m[0][j] = j; for (i = 1; i <= b.length; i++) for (j = 1; j <= a.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (b[i - 1] === a[j - 1] ? 0 : 1)); return m[b.length][a.length]; }

  var TASK_KEYS = ["name", "when", "loop", "with_items", "notify", "become", "register", "ignore_errors", "tags", "changed_when", "failed_when", "vars", "delegate_to", "args", "no_log", "check_mode"];
  function taskModule(t) {
    var ks = Object.keys(t).filter(function (k) { return TASK_KEYS.indexOf(k) < 0; });
    return ks;
  }

  function playbook(w, path, opts, ctx) {
    var abs = w.abs(path), text = w.fs.read(abs);
    if (text == null) { ctx.err("ERROR! the playbook: " + path + " could not be found"); return 1; }
    var doc;
    try { doc = DA.yaml(text); }
    catch (e) { ctx.err("ERROR! We were unable to read either as JSON nor YAML, these are the errors we got from each:\nSyntax Error while loading YAML.\n  " + e.message + "\n\nThe error appears to be in '" + abs + "'"); ctx.out("Hint: YAML is indentation-sensitive — use spaces (never tabs) and keep list items aligned.", "warn"); return 4; }
    if (!Array.isArray(doc)) { ctx.err("ERROR! A playbook must be a list of plays, got a " + typeof doc + " instead\n\nThe error appears to be in '" + abs + "': line 1, column 1\n  Hint: start each play with a dash:  - hosts: web"); return 4; }
    var dir = abs.split("/").slice(0, -1).join("/");
    var inv = loadInventory(w, opts.inventory);
    if (inv.missing) { ctx.out("[WARNING]: No inventory was parsed, only implicit localhost is available", "warn"); ctx.out("Hint: pass your inventory with  -i inventory.ini", "warn"); inv = parseInventory(""); }
    // validate
    for (var pi = 0; pi < doc.length; pi++) {
      var pl = doc[pi];
      if (!pl || !pl.hosts) { ctx.err("ERROR! the field 'hosts' is required but was not set\n\nThe error appears to be in '" + abs + "' (play #" + (pi + 1) + ")"); return 4; }
      var allTasks = (pl.tasks || []).concat(pl.handlers || []).concat(pl.pre_tasks || []);
      for (var ti = 0; ti < allTasks.length; ti++) {
        var t = allTasks[ti] || {};
        var mods = taskModule(t);
        if (!mods.length) { ctx.err("ERROR! no module/action detected in task.\n\nThe error appears to be in '" + abs + "' (task \"" + (t.name || "#" + (ti + 1)) + "\")"); return 4; }
        if (mods.length > 1) { ctx.err("ERROR! conflicting action statements: " + mods.join(", ") + "\n\nThe error appears to be in '" + abs + "' (task \"" + (t.name || "#" + (ti + 1)) + "\")\n  Hint: is the indentation of the module's arguments right? They belong one level under the module name."); return 4; }
        var mn = mods[0];
        if (!MOD[ALIASES[mn] || mn]) { var sim = similar(mn.replace(/^ansible\.builtin\./, "")); ctx.err("ERROR! couldn't resolve module/action '" + mn + "'. This often indicates a misspelling, missing collection, or incorrect module path.\n\nThe error appears to be in '" + abs + "' (task \"" + (t.name || "") + "\")" + (sim ? "\n  Did you mean '" + sim + "'?" : "")); return 4; }
      }
    }
    if (opts.syntaxOnly) { ctx.out("\nplaybook: " + path); return 0; }
    var fleet = w.fleet, recap = {}, anyFail = false;
    doc.forEach(function (play) {
      var hosts = selectHosts(inv, play.hosts);
      if (opts.limit) { var lim = selectHosts(inv, opts.limit); hosts = hosts.filter(function (x) { return lim.indexOf(x) >= 0; }); }
      ctx.out("");
      header(ctx, "PLAY", play.name || play.hosts);
      if (!hosts.length) { ctx.out("skipping: no hosts matched", "info"); return; }
      var alive = hosts.slice(), hv = {}, notified = {};
      hosts.forEach(function (hn) { recap[hn] = recap[hn] || { ok: 0, changed: 0, unreachable: 0, failed: 0, skipped: 0 }; hv[hn] = Object.assign({}, hostVars(w, inv, hn, dir), play.vars || {}, opts.extra || {}); });
      var become = truthy(play.become) || opts.become;
      var tasks = (play.pre_tasks || []).concat(play.tasks || []);
      if (play.gather_facts !== false && play.gather_facts !== "no") {
        ctx.out("");
        header(ctx, "TASK", "Gathering Facts");
        alive.slice().forEach(function (hn) {
          var rc = reach(fleet, hn, inv);
          if (rc.err) { hostResult(ctx, hn, { unreachable: true, msg: rc.err }); recap[hn].unreachable++; alive.splice(alive.indexOf(hn), 1); anyFail = true; return; }
          Object.assign(hv[hn], MOD.setup({}, rc.h).data.ansible_facts);
          ctx.out([["ok: [" + hn + "]", "ok"]]); recap[hn].ok++;
        });
      }
      function runTask(t, isHandler) {
        var mn = taskModule(t)[0], raw = t[mn];
        ctx.out("");
        header(ctx, isHandler ? "RUNNING HANDLER" : "TASK", t.name || mn);
        alive.slice().forEach(function (hn) {
          var rc = reach(fleet, hn, inv);
          if (rc.err) { hostResult(ctx, hn, { unreachable: true, msg: rc.err }); recap[hn].unreachable++; alive.splice(alive.indexOf(hn), 1); anyFail = true; return; }
          var vars = hv[hn];
          var items = t.loop || t.with_items;
          if (items !== undefined) { try { items = deepRender(items, vars); } catch (e) { hostResult(ctx, hn, { failed: true, msg: "'" + e.message }); recap[hn].failed++; alive.splice(alive.indexOf(hn), 1); anyFail = true; return; } }
          var list = items === undefined ? [undefined] : (Array.isArray(items) ? items : [items]);
          var agg = { changed: false };
          for (var i = 0; i < list.length; i++) {
            var lv = Object.assign({}, vars, list[i] !== undefined ? { item: list[i] } : {});
            if (t.when !== undefined) { var conds = Array.isArray(t.when) ? t.when : [t.when]; if (!conds.every(function (c) { return evalWhen(c, lv); })) { hostResult(ctx, hn, { skipped: true }); recap[hn].skipped++; return; } }
            var args;
            try { args = typeof raw === "string" ? (mn === "command" || mn === "shell" || /\.(command|shell)$/.test(mn) ? { _raw: render(raw, lv) } : kvArgs(render(raw, lv))) : deepRender(raw || {}, lv); if (t.args) Object.assign(args, deepRender(t.args, lv)); }
            catch (e) { hostResult(ctx, hn, { failed: true, msg: "The task includes an option with an undefined variable. The error was: " + e.message, hint: "Define the variable under  vars:  in the play, in group_vars/, or pass  -e name=value" }); recap[hn].failed++; alive.splice(alive.indexOf(hn), 1); anyFail = true; return; }
            var r = runModule(mn, args, rc.h, { become: t.become != null ? truthy(t.become) : become, check: opts.check }, { w: w, dir: dir, vars: lv });
            if (t.changed_when !== undefined) r.changed = t.changed_when === false || t.changed_when === "false" ? false : r.changed;
            if (t.register) hv[hn][t.register] = Object.assign({ changed: !!r.changed, failed: !!r.failed, stdout: r.stdout || "", rc: r.rc || 0 }, r.data || {});
            if (r.failed) {
              hostResult(ctx, hn, r);
              if (truthy(t.ignore_errors)) { ctx.out("...ignoring", "info"); recap[hn].ok++; return; }
              recap[hn].failed++; alive.splice(alive.indexOf(hn), 1); anyFail = true; return;
            }
            if (list.length > 1 || list[0] !== undefined) r.item = list[i];
            hostResult(ctx, hn, r, opts.verbose);
            if (r.changed) agg.changed = true;
            if (r.skipped) { recap[hn].skipped++; return; }
          }
          if (agg.changed) { recap[hn].changed++; if (t.notify) (Array.isArray(t.notify) ? t.notify : [t.notify]).forEach(function (n) { (notified[n] = notified[n] || {})[hn] = 1; }); }
          recap[hn].ok++;
        });
      }
      tasks.forEach(function (t) { if (alive.length) runTask(t || {}, false); });
      (play.handlers || []).forEach(function (hd) {
        var who = notified[hd.name] || (hd.listen && notified[hd.listen]);
        if (!who) return;
        var saved = alive;
        alive = alive.filter(function (x) { return who[x]; });
        if (alive.length) runTask(hd, true);
        alive = saved.filter(function (x) { return recap[x].failed === 0 && recap[x].unreachable === 0; });
      });
    });
    ctx.out("");
    header(ctx, "PLAY RECAP", "");
    Object.keys(recap).forEach(function (hn) {
      var r = recap[hn];
      ctx.out([[DA.pad(hn, 26), r.unreachable || r.failed ? "err" : r.changed ? "warn" : "ok"], [": ", ""], ["ok=" + r.ok + "    ", "ok"], ["changed=" + r.changed + "    ", r.changed ? "warn" : ""], ["unreachable=" + r.unreachable + "    ", r.unreachable ? "err" : ""], ["failed=" + r.failed + "    ", r.failed ? "err" : ""], ["skipped=" + r.skipped + "    rescued=0    ignored=0", r.skipped ? "info" : ""]]);
    });
    fleet.runs.push({ path: abs, recap: recap, check: !!opts.check, tick: w.ticks });
    w.changed("fleet");
    return anyFail ? 2 : 0;
  }

  function common(args) {
    var f = DA.flags(args, { values: ["-i", "--inventory", "-m", "--module-name", "-a", "--args", "-l", "--limit", "-e", "--extra-vars", "-u", "--user"] });
    var extra = {};
    f.all("-e").concat(f.all("--extra-vars")).forEach(function (s) { Object.assign(extra, kvArgs(s)); });
    return { f: f, inventory: f.get("-i") || f.get("--inventory"), limit: f.get("-l") || f.get("--limit"), become: f.has("-b", "--become"), check: f.has("-C", "--check"), extra: extra, verbose: f.has("-v", "-vv", "-vvv") };
  }

  cmd("ansible", function (args, ctx) {
    var w = ctx.world, o = common(args), f = o.f;
    if (f.has("--version")) { ctx.out("ansible [core 2.17.6]\n  python version = 3.12.3\n  jinja version = 3.1.4"); return 0; }
    var pattern = f._[0];
    if (!pattern) { ctx.err("usage: ansible <host-pattern> [-i INVENTORY] [-m MODULE] [-a ARGS] [-b]\n  Example: ansible all -i inventory.ini -m ping"); return 2; }
    var inv = loadInventory(w, o.inventory);
    if (inv.missing) { ctx.out("[WARNING]: Unable to parse " + inv.missing + " as an inventory source\n[WARNING]: No inventory was parsed, only implicit localhost is available", "warn"); ctx.out("[WARNING]: Could not match supplied host pattern, ignoring: " + pattern, "warn"); ctx.out("Hint: point at your inventory file with  -i inventory.ini", "warn"); return 0; }
    var hosts = selectHosts(inv, pattern);
    if (o.limit) { var lim = selectHosts(inv, o.limit); hosts = hosts.filter(function (x) { return lim.indexOf(x) >= 0; }); }
    if (f.has("--list-hosts")) { ctx.out("  hosts (" + hosts.length + "):"); hosts.forEach(function (h) { ctx.out("    " + h); }); return 0; }
    if (!hosts.length) { ctx.out("[WARNING]: Could not match supplied host pattern, ignoring: " + pattern, "warn"); ctx.out("Groups in this inventory: " + Object.keys(inv.groups).filter(function (g) { return g !== "ungrouped"; }).join(", "), "dim"); return 0; }
    var mn = f.get("-m") || f.get("--module-name") || "command", a = f.get("-a") || f.get("--args") || "";
    if (!MOD[ALIASES[mn] || mn]) { ctx.err("ERROR! couldn't resolve module/action '" + mn + "'. This often indicates a misspelling, missing collection, or incorrect module path."); return 1; }
    if ((mn === "command" || mn === "shell") && !a) { ctx.err("ERROR! No argument passed to " + mn + " module\n  Example: ansible all -a \"uptime\""); return 1; }
    var code = 0;
    hosts.forEach(function (hn) {
      var rc = reach(w.fleet, hn, inv);
      if (rc.err) { ctx.out([[hn + " | UNREACHABLE! => {\n    \"changed\": false,\n    \"msg\": \"Failed to connect to the host via ssh: " + rc.err + "\",\n    \"unreachable\": true\n}", "err"]]); code = 4; return; }
      var args2 = mn === "command" || mn === "shell" ? { _raw: a } : kvArgs(a);
      var r = runModule(mn, args2, rc.h, { become: o.become, check: o.check }, { w: w, dir: w.cwd, vars: hostVars(w, inv, hn, w.cwd) });
      if (r.failed) { ctx.out([[hn + " | FAILED! => " + JSON.stringify({ changed: false, msg: r.msg }, null, 4), "err"]]); if (r.hint) ctx.out("  Hint: " + r.hint, "warn"); code = 2; return; }
      if (mn === "command" || mn === "shell") { ctx.out([[hn + " | " + (r.changed ? "CHANGED" : "SUCCESS") + " | rc=0 >>", r.changed ? "warn" : "ok"]]); if (r.stdout) ctx.out(r.stdout); return; }
      var body = Object.assign({ ansible_facts: { discovered_interpreter_python: "/usr/bin/python3" }, changed: !!r.changed }, r.data || {});
      ctx.out([[hn + " | " + (r.changed ? "CHANGED" : "SUCCESS") + " => " + JSON.stringify(body, null, 4), r.changed ? "warn" : "ok"]]);
    });
    w.changed("fleet");
    return code;
  }, { help: "run one module on many servers", group: "Ansible" });

  cmd("ansible-playbook", function (args, ctx) {
    var w = ctx.world, o = common(args);
    if (o.f.has("--version")) { ctx.out("ansible-playbook [core 2.17.6]"); return 0; }
    var pb = o.f._[0];
    if (!pb) { ctx.err("usage: ansible-playbook [-i INVENTORY] [--check] [--diff] [-l LIMIT] playbook.yml"); return 2; }
    ctx.showDiff = o.f.has("--diff", "-D");
    return playbook(w, pb, { inventory: o.inventory, limit: o.limit, check: o.check, become: o.become, extra: o.extra, verbose: o.verbose, syntaxOnly: o.f.has("--syntax-check") }, ctx);
  }, { help: "run a playbook", group: "Ansible" });

  cmd("ansible-inventory", function (args, ctx) {
    var w = ctx.world, o = common(args), inv = loadInventory(w, o.inventory);
    if (inv.missing) { ctx.err("[WARNING]: Unable to parse " + inv.missing + " as an inventory source"); return 1; }
    if (o.f.has("--graph")) {
      ctx.out("@all:");
      Object.keys(inv.groups).filter(function (g) { return g !== "all" && (inv.groups[g].length || g !== "ungrouped"); }).forEach(function (g) { ctx.out("  |--@" + g + ":"); inv.groups[g].forEach(function (h) { ctx.out("  |  |--" + h); }); });
      return 0;
    }
    var j = { _meta: { hostvars: inv.hostvars }, all: { children: Object.keys(inv.groups).filter(function (g) { return g !== "all"; }) } };
    Object.keys(inv.groups).forEach(function (g) { if (g !== "all") j[g] = { hosts: inv.groups[g] }; });
    ctx.out(JSON.stringify(j, null, 4));
    return 0;
  }, { help: "show the inventory", group: "Ansible" });

  cmd("ansible-galaxy", function (args, ctx) {
    var w = ctx.world;
    if (args[0] === "init" || (args[0] === "role" && args[1] === "init")) {
      var name = args[0] === "init" ? args[1] : args[2];
      if (!name) { ctx.err("usage: ansible-galaxy init ROLE_NAME"); return 1; }
      var base = w.abs(name);
      ["tasks", "handlers", "templates", "files", "vars", "defaults", "meta"].forEach(function (d) { w.fs.mkdirp(base + "/" + d, w.user); });
      w.fs.write(base + "/tasks/main.yml", "---\n# tasks file for " + name + "\n");
      w.fs.write(base + "/handlers/main.yml", "---\n# handlers file for " + name + "\n");
      w.fs.write(base + "/defaults/main.yml", "---\n# defaults file for " + name + "\n");
      ctx.out("- Role " + name + " was created successfully", "ok");
      return 0;
    }
    ctx.out("(simulated) ansible-galaxy " + args.join(" "), "dim");
    return 0;
  }, { help: "create roles", group: "Ansible" });
})();
