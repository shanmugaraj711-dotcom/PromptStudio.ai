/* Networking: DNS, HTTP, ports, firewall, SSH keys. Everything that listens on
   a port (services, containers, kubectl port-forward) registers through
   world.listeners(), so curl reaches it the same way on every lab. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  DA.sims.net = {
    create: function (w) {
      return {
        dns: {
          "example.com": "93.184.215.14", "google.com": "142.250.183.14", "github.com": "140.82.112.4",
          "promptstudioai.in": "76.76.21.21", "registry-1.docker.io": "54.236.113.205",
          "api.internal": "10.0.1.20", "db.internal": "10.0.2.15", "cache.internal": "10.0.2.30"
        },
        cname: { "www.example.com": "example.com" },
        remote: {
          "93.184.215.14": { name: "example.com", ping: 12, ports: { 80: 1, 443: 1 }, http: function () { return { status: 200, body: "<!doctype html><html><head><title>Example Domain</title></head><body><h1>Example Domain</h1></body></html>", type: "text/html" }; } },
          "142.250.183.14": { name: "google.com", ping: 9, ports: { 80: 1, 443: 1 }, http: function (req) { return req.path === "/" ? { status: 301, headers: { Location: "https://www.google.com/" }, body: "" } : { status: 404, body: "Not Found" }; } },
          "140.82.112.4": { name: "github.com", ping: 31, ports: { 22: 1, 443: 1 }, http: function () { return { status: 200, body: "<html>GitHub</html>", type: "text/html" }; } },
          "76.76.21.21": { name: "promptstudioai.in", ping: 18, ports: { 443: 1 }, http: function () { return { status: 200, body: "<html>PromptStudio</html>", type: "text/html" }; } },
          "10.0.1.20": { name: "api.internal", ping: 1, ports: { 8080: 1 }, http: function (req) { return req.path === "/health" ? { status: 200, body: '{"status":"ok"}', type: "application/json" } : { status: 200, body: '{"service":"orders-api","version":"2.4.1"}', type: "application/json" }; } },
          "10.0.2.15": { name: "db.internal", ping: 1, ports: { 5432: 1 } },
          "10.0.2.30": { name: "cache.internal", ping: 1, ports: { 6379: 1 } }
        },
        ufw: { enabled: false, rules: [] },
        ifaces: [{ name: "lo", ip: "127.0.0.1/8" }, { name: "eth0", ip: "10.0.0.5/24", mac: "02:42:ac:11:00:05" }],
        gateway: "10.0.0.1"
      };
    }
  };

  /* Everything that listens on this machine. */
  DA.World.prototype.listeners = function () {
    var w = this, out = [];
    Object.keys(w.services).forEach(function (k) {
      var s = w.services[k];
      if (s.active && s.port) out.push({ port: s.port, proc: k, pid: s.pid, addr: s.addr || "0.0.0.0", serve: s.serve || (k === "nginx" ? nginxServe : null) });
    });
    if (w.docker) w.docker.listeners().forEach(function (l) { out.push(l); });
    Object.keys(w.ports).forEach(function (p) { var l = w.ports[p]; if (!l.closed) out.push({ port: +p, proc: l.proc || "kubectl", pid: l.pid || 4242, addr: "127.0.0.1", serve: l.serve }); });
    return out;
  };
  function nginxServe(req, w) {
    var conf = w.fs.read("/etc/nginx/sites-enabled/default") || "";
    var pm = /proxy_pass\s+http:\/\/[^:;]+:(\d+)/.exec(conf);
    if (pm) {
      var up = w.listeners().filter(function (l) { return l.port === +pm[1]; })[0];
      if (!up) return { status: 502, body: "<html><center><h1>502 Bad Gateway</h1></center><hr><center>nginx/1.24.0</center></html>", type: "text/html" };
      return up.serve ? up.serve(req, w) : { status: 200, body: "OK" };
    }
    var rm = /root\s+([^;]+);/.exec(conf), root = rm ? rm[1].trim() : "/var/www/html";
    var path = req.path === "/" ? "/index.html" : req.path;
    var body = w.fs.read(root + path);
    if (body == null) return { status: 404, body: "<html><center><h1>404 Not Found</h1></center><hr><center>nginx/1.24.0</center></html>", type: "text/html" };
    return { status: 200, body: body, type: "text/html", server: "nginx/1.24.0" };
  }
  DA.nginxServe = nginxServe;

  DA.World.prototype.resolve = function (name) {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return name;
    var hosts = this.fs.read("/etc/hosts") || "";
    var lines = hosts.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var p = lines[i].replace(/#.*/, "").trim().split(/\s+/);
      if (p.length > 1 && p.slice(1).indexOf(name) >= 0) return p[0];
    }
    if (name === "localhost") return "127.0.0.1";
    var n = this.net, seen = 0;
    while (n.cname[name] && seen++ < 5) name = n.cname[name];
    if (this.k8s && /\.svc(\.cluster\.local)?$/.test(name)) return null;
    return n.dns[name] || null;
  };
  var STATUS = { 200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently", 302: "Found", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" };

  DA.World.prototype.http = function (url, method) {
    var m = /^(https?):\/\/([^/:]+)(?::(\d+))?(\/[^\s]*)?$/.exec(url);
    if (!m) { if (!/^[a-z]+:\/\//.test(url)) return this.http("http://" + url, method); return { error: 3, msg: "URL rejected: Malformed input to a URL function" }; }
    var host = m[2], port = m[3] ? +m[3] : (m[1] === "https" ? 443 : 80), path = m[4] || "/";
    var ip = this.resolve(host);
    if (!ip) return { error: 6, msg: "Could not resolve host: " + host };
    var req = { method: method || "GET", path: path, host: host };
    if (ip === "127.0.0.1" || ip === "127.0.1.1" || ip === "10.0.0.5") {
      var l = this.listeners().filter(function (x) { return x.port === port; })[0];
      if (!l) return { error: 7, msg: "Failed to connect to " + host + " port " + port + " after 0 ms: Couldn't connect to server" };
      if (!l.serve) return { error: 52, msg: "Empty reply from server" };
      return { res: l.serve(req, this), ip: ip, port: port };
    }
    var r = this.net.remote[ip];
    if (!r || !r.ports[port]) return { error: 28, msg: "Failed to connect to " + host + " port " + port + " after 5001 ms: Timeout was reached" };
    if (!r.http) return { error: 52, msg: "Empty reply from server" };
    return { res: r.http(req, this), ip: ip, port: port };
  };

  cmd("curl", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-X", "-o", "-w", "-H", "-d", "--data", "-u", "--max-time", "-m"] });
    var url = f._[0];
    if (!url) { ctx.err("curl: try 'curl --help' for more information\n  Example: curl http://localhost:8080"); return 2; }
    var r = w.http(url, f.get("-X"));
    var verbose = f.has("-v", "--verbose");
    if (r.error) {
      if (verbose && r.error !== 6) ctx.out("*   Trying " + (w.resolve(url.replace(/^\w+:\/\//, "").split(/[:/]/)[0]) || "?") + "...", "dim");
      if (!f.has("-s") || f.has("-S")) ctx.err("curl: (" + r.error + ") " + r.msg);
      return r.error;
    }
    var res = r.res;
    if (f.has("-L") && (res.status === 301 || res.status === 302) && res.headers && res.headers.Location) {
      return w.exec(["curl"].concat(args.filter(function (a) { return a !== url; }).filter(function (a) { return a !== "-L"; })).concat([res.headers.Location.replace("https://www.google.com/", "http://google.com/ok")]), ctx);
    }
    var head = ["HTTP/1.1 " + res.status + " " + (STATUS[res.status] || ""), "Server: " + (res.server || "simulated"), "Content-Type: " + (res.type || "text/plain"), "Content-Length: " + (res.body || "").length];
    Object.keys(res.headers || {}).forEach(function (h) { head.push(h + ": " + res.headers[h]); });
    if (verbose) {
      ctx.out("*   Trying " + r.ip + ":" + r.port + "...", "dim");
      ctx.out("* Connected to " + url.replace(/^\w+:\/\//, "").split(/[:/]/)[0] + " (" + r.ip + ") port " + r.port, "dim");
      ctx.out("> " + (f.get("-X") || "GET") + " " + (url.replace(/^\w+:\/\/[^/]+/, "") || "/") + " HTTP/1.1", "info");
      head.forEach(function (h) { ctx.out("< " + h, "chg"); });
      ctx.out("<", "chg");
    } else if (f.has("-I", "--head", "-i")) {
      head.forEach(function (h, i) { ctx.out(h, i === 0 ? (res.status >= 400 ? "err" : "ok") : ""); });
      if (f.has("-I", "--head")) return 0;
      ctx.out("");
    }
    if (f.get("-o")) { w.fs.write(w.abs(f.get("-o")), res.body || ""); if (!f.has("-s")) ctx.out("  % Total    % Received   Time\n100  " + (res.body || "").length + "  100  " + (res.body || "").length + "   0:00:01", "dim"); }
    else if (res.body) ctx.out(res.body);
    if (f.get("-w")) ctx.out(String(f.get("-w")).replace("%{http_code}", res.status).replace(/\\n/g, ""));
    return f.has("-f", "--fail") && res.status >= 400 ? 22 : 0;
  }, { help: "talk to a web address", group: "Network" });

  cmd("wget", function (args, ctx) {
    var w = ctx.world, url = args.filter(function (a) { return a[0] !== "-"; })[0], r = w.http(url || "");
    if (!url) { ctx.err("wget: missing URL"); return 1; }
    if (r.error) { ctx.err("wget: " + r.msg); return 4; }
    var name = (url.split("/").pop() || "index.html").split("?")[0] || "index.html";
    if (r.res.status >= 400) { ctx.err("ERROR " + r.res.status + ": " + STATUS[r.res.status]); return 8; }
    w.fs.write(w.abs(name), r.res.body || "");
    ctx.out("HTTP request sent, awaiting response... " + r.res.status + " OK\nSaving to: '" + name + "'\n'" + name + "' saved");
  }, { help: "download a file", group: "Network" });

  cmd("ping", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-c", "-W", "-i"] }), host = f._[0];
    if (!host) { ctx.err("ping: usage error: Destination address required"); return 1; }
    var ip = w.resolve(host);
    if (!ip) { ctx.err("ping: " + host + ": Temporary failure in name resolution"); return 2; }
    var n = Math.min(parseInt(f.get("-c") || 4, 10), 10);
    var local = /^127\./.test(ip) || ip === "10.0.0.5" || ip === w.net.gateway;
    var r = w.net.remote[ip];
    ctx.out("PING " + host + " (" + ip + ") 56(84) bytes of data.");
    if (!local && (!r || r.ping === false)) {
      ctx.out("\n--- " + host + " ping statistics ---\n" + n + " packets transmitted, 0 received, 100% packet loss, time " + (n * 1000) + "ms", "err");
      return 1;
    }
    var base = local ? 0.04 : r.ping;
    for (var i = 1; i <= n; i++) ctx.out("64 bytes from " + ip + ": icmp_seq=" + i + " ttl=" + (local ? 64 : 117) + " time=" + (base + Math.random() * base * 0.2).toFixed(local ? 3 : 1) + " ms");
    ctx.out("\n--- " + host + " ping statistics ---");
    ctx.out(n + " packets transmitted, " + n + " received, 0% packet loss", "ok");
  }, { help: "check a machine answers", group: "Network" });

  function dnsLookup(w, name, type) {
    var hostsIp = null, hosts = w.fs.read("/etc/hosts") || "";
    hosts.split("\n").forEach(function (l) { var p = l.replace(/#.*/, "").trim().split(/\s+/); if (p.slice(1).indexOf(name) >= 0) hostsIp = p[0]; });
    var n = w.net, ans = [];
    if (type === "MX") { if (n.dns[name]) ans.push([name, "MX", "10 mail." + name + "."]); return ans; }
    var cur = name;
    if (n.cname[cur]) { ans.push([cur, "CNAME", n.cname[cur] + "."]); cur = n.cname[cur]; }
    if (n.dns[cur]) ans.push([cur, "A", n.dns[cur]]);
    void hostsIp;
    return ans;
  }
  cmd("dig", function (args, ctx) {
    var w = ctx.world, short = args.indexOf("+short") >= 0, rest = args.filter(function (a) { return a[0] !== "+" && a[0] !== "@"; });
    var type = "A", name = rest[0];
    if (rest[1] && /^(A|MX|CNAME|AAAA|TXT|NS)$/i.test(rest[1])) type = rest[1].toUpperCase();
    if (rest[0] && /^(A|MX|CNAME|AAAA|TXT|NS)$/i.test(rest[0]) && rest[1]) { type = rest[0].toUpperCase(); name = rest[1]; }
    if (!name) { ctx.err("usage: dig NAME [TYPE]"); return 1; }
    var ans = dnsLookup(w, name, type);
    if (short) { ans.forEach(function (a) { ctx.out(a[2]); }); return 0; }
    ctx.out("; <<>> DiG 9.18 <<>> " + name + (type !== "A" ? " " + type : ""), "dim");
    ctx.out(";; status: " + (ans.length ? "NOERROR" : "NXDOMAIN"), ans.length ? "ok" : "err");
    if (ans.length) {
      ctx.out("\n;; ANSWER SECTION:", "b");
      ans.forEach(function (a) { ctx.out(DA.pad(a[0] + ".", 26) + "300  IN  " + DA.pad(a[1], 6) + a[2]); });
    }
    ctx.out("\n;; SERVER: 1.1.1.1#53  (dig asks DNS directly and ignores /etc/hosts)", "dim");
  }, { help: "ask DNS for a name's IP", group: "Network" });
  cmd(["nslookup", "host"], function (args, ctx) {
    var w = ctx.world, name = args[0];
    if (!name) { ctx.err("usage: nslookup NAME"); return 1; }
    var ans = dnsLookup(w, name, "A");
    if (!ans.length) { ctx.err("** server can't find " + name + ": NXDOMAIN"); return 1; }
    ans.forEach(function (a) { ctx.out(a[1] === "CNAME" ? a[0] + "\tcanonical name = " + a[2] : "Name:\t" + a[0] + "\nAddress: " + a[2]); });
  }, { help: "look up a name", group: "Network" });
  cmd("getent", function (args, ctx) {
    var w = ctx.world;
    if (args[0] !== "hosts" || !args[1]) { ctx.err("usage: getent hosts NAME"); return 1; }
    var ip = w.resolve(args[1]);
    if (!ip) return 2;
    ctx.out(DA.pad(ip, 16) + args[1]);
  }, { help: "resolve a name the way programs do (uses /etc/hosts)", group: "Network" });

  cmd("ip", function (args, ctx) {
    var w = ctx.world, sub = args[0] || "";
    if (/^a(ddr(ess)?)?$/.test(sub)) {
      w.net.ifaces.forEach(function (f, i) {
        ctx.out([[(i + 1) + ": ", ""], [f.name, "b"], [": <" + (f.name === "lo" ? "LOOPBACK" : "BROADCAST,MULTICAST") + ",UP> mtu " + (f.name === "lo" ? 65536 : 1500) + " state UP", ""]]);
        if (f.mac) ctx.out("    link/ether " + f.mac);
        ctx.out([["    inet ", ""], [f.ip, "ok"], [" scope " + (f.name === "lo" ? "host" : "global") + " " + f.name, ""]]);
      });
      return 0;
    }
    if (/^r(oute)?$/.test(sub)) { ctx.out(["default via " + w.net.gateway + " dev eth0", "10.0.0.0/24 dev eth0 proto kernel scope link src 10.0.0.5"]); return 0; }
    ctx.err("Usage: ip [ addr | route ]");
    return 1;
  }, { help: "show IP addresses and routes", group: "Network" });

  function sockets(ctx) {
    var w = ctx.world, rows = [["Netid", "State", "Local Address:Port", "Process"]];
    rows.push(["tcp", "LISTEN", "0.0.0.0:22", 'users:(("sshd",pid=530))']);
    w.listeners().sort(function (a, b) { return a.port - b.port; }).forEach(function (l) {
      rows.push(["tcp", "LISTEN", l.addr + ":" + l.port, 'users:(("' + l.proc + '",pid=' + l.pid + "))"]);
    });
    return rows;
  }
  cmd(["ss", "netstat"], function (args, ctx) { ctx.out(DA.table(sockets(ctx), 3)); }, { help: "which programs listen on which ports", group: "Network" });
  cmd("lsof", function (args, ctx) {
    var m = /:(\d+)/.exec(args.join(" "));
    var ls = ctx.world.listeners().filter(function (l) { return !m || l.port === +m[1]; });
    if (!ls.length) return 1;
    ctx.out(DA.table([["COMMAND", "PID", "USER", "NAME"]].concat(ls.map(function (l) { return [l.proc, l.pid, "root", "TCP *:" + l.port + " (LISTEN)"]; })), 2));
  }, { help: "who uses a port (lsof -i :80)", group: "Network" });

  cmd(["traceroute", "tracepath"], function (args, ctx) {
    var w = ctx.world, host = args.filter(function (a) { return a[0] !== "-"; })[0];
    if (!host) { ctx.err("usage: traceroute HOST"); return 1; }
    var ip = w.resolve(host);
    if (!ip) { ctx.err(host + ": Name or service not known"); return 2; }
    ctx.out("traceroute to " + host + " (" + ip + "), 30 hops max");
    var r = w.net.remote[ip];
    var hops = [[w.net.gateway, "_gateway", 0.4], ["100.64.0.1", "isp-edge", 4.2]];
    if (/^10\./.test(ip)) hops = [[w.net.gateway, "_gateway", 0.4]];
    hops.forEach(function (h, i) { ctx.out(DA.lpad(i + 1, 2) + "  " + h[1] + " (" + h[0] + ")  " + h[2] + " ms"); });
    if (r && r.ping !== false) ctx.out(DA.lpad(hops.length + 1, 2) + "  " + host + " (" + ip + ")  " + (r.ping || 1) + " ms", "ok");
    else ctx.out(DA.lpad(hops.length + 1, 2) + "  * * *", "err");
  }, { help: "show the path packets take", group: "Network" });

  cmd(["nc", "telnet"], function (args, ctx, name) {
    var w = ctx.world, pos = args.filter(function (a) { return a[0] !== "-"; }), host = pos[0], port = +pos[1];
    if (!host || !port) { ctx.err("usage: nc -zv HOST PORT"); return 1; }
    var ip = w.resolve(host);
    if (!ip) { ctx.err("nc: getaddrinfo for host \"" + host + "\" port " + port + ": Name or service not known"); return 1; }
    var open = /^127\.|^10\.0\.0\.5$/.test(ip) ? w.listeners().some(function (l) { return l.port === port; }) || port === 22 : !!(w.net.remote[ip] && w.net.remote[ip].ports[port]);
    if (open) { ctx.out(name === "telnet" ? "Connected to " + host + "." : "Connection to " + host + " (" + ip + ") " + port + " port [tcp/*] succeeded!", "ok"); return 0; }
    ctx.err("nc: connect to " + host + " (" + ip + ") port " + port + " (tcp) failed: Connection refused");
    return 1;
  }, { help: "test if a port is open (nc -zv host port)", group: "Network" });

  /* ---------------------------------------------------------- firewall */
  cmd("ufw", function (args, ctx) {
    var w = ctx.world, u = w.net.ufw, sub = args[0];
    if (w.user !== "root") { ctx.err("ERROR: You need to be root to run this script\n  Hint: sudo ufw " + args.join(" ")); return 1; }
    if (sub === "status") {
      ctx.out("Status: " + (u.enabled ? "active" : "inactive"), u.enabled ? "ok" : "warn");
      if (u.enabled && u.rules.length) {
        ctx.out("");
        ctx.out(DA.table([["To", "Action", "From"], ["--", "------", "----"]].concat(u.rules.map(function (r) { return [r.port, r.action.toUpperCase(), r.from || "Anywhere"]; })), 4));
      }
      return 0;
    }
    if (sub === "enable") {
      if (!u.rules.some(function (r) { return /^(22|ssh|OpenSSH)/.test(r.port) && r.action === "allow"; })) ctx.out("Warning: no rule allows SSH (port 22). On a real server you could lock yourself out!", "warn");
      u.enabled = true; ctx.out("Firewall is active and enabled on system startup", "ok"); w.changed("net"); return 0;
    }
    if (sub === "disable") { u.enabled = false; ctx.out("Firewall stopped and disabled on system startup"); w.changed("net"); return 0; }
    if (sub === "default") { u["default_" + (args[2] || "incoming")] = args[1]; ctx.out("Default " + (args[2] || "incoming") + " policy changed to '" + args[1] + "'"); return 0; }
    if (sub === "allow" || sub === "deny" || sub === "limit") {
      var port = args[1];
      if (!port) { ctx.err("ERROR: Need a port or service, e.g.  ufw allow 22/tcp"); return 1; }
      var from = null;
      if (args[1] === "from") { from = args[2]; port = args[args.indexOf("port") + 1] || "any"; }
      if (port === "ssh" || port === "OpenSSH") port = "22/tcp";
      if (port === "http") port = "80/tcp";
      if (port === "https") port = "443/tcp";
      u.rules = u.rules.filter(function (r) { return r.port !== port || r.from !== from; });
      u.rules.push({ port: port, action: sub, from: from });
      ctx.out("Rule added");
      w.changed("net");
      return 0;
    }
    if (sub === "delete") {
      var p = args[args.length - 1], before = u.rules.length;
      u.rules = u.rules.filter(function (r) { return r.port !== p && r.port !== p + "/tcp"; });
      ctx.out(before !== u.rules.length ? "Rule deleted" : "Could not delete non-existent rule");
      w.changed("net");
      return 0;
    }
    ctx.err("Usage: ufw [status|enable|disable|allow PORT|deny PORT|delete allow PORT]");
    return 1;
  }, { help: "firewall (needs sudo)", group: "Security" });

  /* ---------------------------------------------------------- ssh keys */
  cmd("ssh-keygen", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-t", "-f", "-C", "-N", "-b"] }), type = f.get("-t") || "ed25519";
    var path = w.abs(f.get("-f") || "~/.ssh/id_" + type);
    w.fs.mkdirp(w.env.HOME + "/.ssh", w.user);
    w.fs.get(w.env.HOME + "/.ssh").mode = 448;
    if (w.fs.exists(path)) { ctx.out(path + " already exists. (kept your existing key)", "warn"); return 1; }
    w.fs.write(path, "-----BEGIN OPENSSH PRIVATE KEY-----\n(practice key — not a real key)\n-----END OPENSSH PRIVATE KEY-----\n", { mode: 384 });
    w.fs.write(path + ".pub", "ssh-" + type + " AAAAC3NzaPracticeKeyNotReal" + DA.rid(12) + " " + (f.get("-C") || w.user + "@" + w.host) + "\n", { mode: 420 });
    ctx.out(["Generating public/private " + type + " key pair.", "Your identification has been saved in " + path, "Your public key has been saved in " + path + ".pub"]);
    ctx.out("Keep the private key secret. Share only the .pub file.", "ok");
  }, { help: "make an SSH key pair", group: "Security" });
  cmd("ssh", function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-i", "-p", "-l"] }), target = f._[0];
    if (!target) { ctx.err("usage: ssh [-i key] user@host"); return 255; }
    var keyPath = w.abs(f.get("-i") || "~/.ssh/id_ed25519"), key = w.fs.get(keyPath);
    if (key && (key.mode & 63)) {
      ctx.err("@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nPermissions 0" + key.mode.toString(8) + " for '" + keyPath + "' are too open.\nIt is required that your private key files are NOT accessible by others.\n  Hint: chmod 600 " + (f.get("-i") || "~/.ssh/id_ed25519"));
      return 255;
    }
    var host = target.split("@").pop(), ip = w.resolve(host);
    if (!ip) { ctx.err("ssh: Could not resolve hostname " + host + ": Name or service not known"); return 255; }
    if (!key) { ctx.err(target + ": Permission denied (publickey).\n  Hint: create a key first with  ssh-keygen -t ed25519"); return 255; }
    ctx.out("Connected to " + host + " (" + ip + ") with your key. (This practice machine does not open a remote shell — the key check passed!)", "ok");
  }, { help: "log in to another machine", group: "Security" });
})();
