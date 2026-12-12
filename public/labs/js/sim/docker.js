/* Docker: images, containers, builds, volumes, networks and compose. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  var CATALOG = {
    nginx: { tags: ["latest", "1.27", "1.25", "1.19"], size: "192MB", kind: "web", port: 80, root: "/usr/share/nginx/html", files: { "/usr/share/nginx/html/index.html": "<!DOCTYPE html>\n<html><head><title>Welcome to nginx!</title></head>\n<body><h1>Welcome to nginx!</h1><p>If you see this page, the nginx web server is working.</p></body></html>\n" }, log: ["/docker-entrypoint.sh: Configuration complete; ready for start up", "nginx/1.27.0 start worker processes"] },
    httpd: { tags: ["latest", "2.4"], size: "148MB", kind: "web", port: 80, root: "/usr/local/apache2/htdocs", files: { "/usr/local/apache2/htdocs/index.html": "<html><body><h1>It works!</h1></body></html>\n" }, log: ["AH00558: httpd: Could not reliably determine the server's fully qualified domain name", "Apache/2.4.62 (Unix) configured -- resuming normal operations"] },
    redis: { tags: ["latest", "7", "7-alpine"], size: "117MB", kind: "tcp", port: 6379, log: ["Redis version=7.4.0, bits=64", "Ready to accept connections tcp"] },
    postgres: { tags: ["latest", "16", "16-alpine"], size: "432MB", kind: "tcp", port: 5432, needs: "POSTGRES_PASSWORD", log: ["PostgreSQL init process complete; ready for start up.", "database system is ready to accept connections"], fail: ["Error: Database is uninitialized and superuser password is not specified.", "       You must specify POSTGRES_PASSWORD to a non-empty value for the", "       superuser. For example, \"-e POSTGRES_PASSWORD=password\" on \"docker run\"."] },
    mysql: { tags: ["latest", "8.4"], size: "586MB", kind: "tcp", port: 3306, needs: "MYSQL_ROOT_PASSWORD", log: ["[Server] /usr/sbin/mysqld: ready for connections. Version: '8.4.0'"], fail: ["[ERROR] [Entrypoint]: Database is uninitialized and password option is not specified", "    You need to specify one of the following as an environment variable:", "    - MYSQL_ROOT_PASSWORD"] },
    node: { tags: ["latest", "16", "18", "20", "20-alpine", "22", "22-alpine"], size: "1.1GB", kind: "base", alpineSize: "135MB" },
    python: { tags: ["latest", "3.8", "3.12", "3.12-slim"], size: "1.02GB", kind: "base", alpineSize: "125MB" },
    alpine: { tags: ["latest", "3.20"], size: "7.8MB", kind: "base" },
    busybox: { tags: ["latest"], size: "4.3MB", kind: "base" },
    ubuntu: { tags: ["latest", "24.04", "22.04"], size: "78MB", kind: "base" },
    "hello-world": { tags: ["latest"], size: "13kB", kind: "hello" },
    "prom/prometheus": { tags: ["latest"], size: "295MB", kind: "web", port: 9090, files: {}, body: "<html><title>Prometheus Time Series Collection and Processing Server</title></html>" },
    "grafana/grafana": { tags: ["latest"], size: "476MB", kind: "web", port: 3000, files: {}, body: "<html><title>Grafana</title>Login</html>" },
    "my-registry/broken-app": { tags: ["1.0"], size: "90MB", kind: "crash" }
  };
  DA.dockerCatalog = CATALOG;

  function parseRef(ref) {
    ref = ref || "";
    var at = ref.lastIndexOf(":"), slash = ref.lastIndexOf("/");
    var name = at > slash ? ref.slice(0, at) : ref, tag = at > slash ? ref.slice(at + 1) : "latest";
    name = name.replace(/^docker\.io\/(library\/)?/, "");
    return { name: name, tag: tag, full: name + ":" + tag };
  }
  DA.parseImageRef = parseRef;

  function Docker(w) {
    this.w = w;
    this.images = {};      // "name:tag" -> image
    this.containers = [];
    this.networks = { bridge: { driver: "bridge" }, host: { driver: "host" }, none: { driver: "null" } };
    this.volumes = {};
    this.registry = {};    // pushed images, pullable by kubernetes
    this.loggedIn = false;
  }
  DA.sims.docker = { create: function (w) { return new Docker(w); } };

  Docker.prototype.catalogImage = function (ref) {
    var r = parseRef(ref), c = CATALOG[r.name];
    if (c && c.tags.indexOf(r.tag) >= 0) {
      var size = /alpine|slim/.test(r.tag) && c.alpineSize ? c.alpineSize : c.size;
      return { name: r.name, tag: r.tag, id: DA.hex(12), size: size, kind: c.kind, port: c.port, root: c.root, files: JSON.parse(JSON.stringify(c.files || {})), env: {}, created: this.w.ticks, catalog: true, body: c.body };
    }
    if (this.registry[r.full]) return JSON.parse(JSON.stringify(this.registry[r.full]));
    return null;
  };
  Docker.prototype.has = function (ref) { return !!this.images[parseRef(ref).full]; };
  Docker.prototype.pull = function (ref, ctx, quiet) {
    var r = parseRef(ref);
    if (this.images[r.full]) return this.images[r.full];
    var img = this.catalogImage(ref);
    if (!img) {
      var known = CATALOG[r.name];
      ctx.err(known ? "Error response from daemon: manifest for " + r.full + " not found: manifest unknown: tag '" + r.tag + "' does not exist.\n  Hint: available tags: " + known.tags.join(", ")
        : "Error response from daemon: pull access denied for " + r.name + ", repository does not exist or may require 'docker login'");
      return null;
    }
    if (!quiet) {
      ctx.out(r.tag + ": Pulling from library/" + r.name);
      ctx.out(DA.hex(12) + ": Pull complete");
      ctx.out("Digest: sha256:" + DA.hex(64));
      ctx.out("Status: Downloaded newer image for " + r.full);
    }
    this.images[r.full] = img;
    this.w.changed("docker");
    return img;
  };
  Docker.prototype.find = function (key) {
    if (!key) return null;
    return this.containers.filter(function (c) { return c.name === key || c.id.indexOf(key) === 0; })[0] || null;
  };
  Docker.prototype.usedPorts = function (except) {
    var u = {};
    this.containers.forEach(function (c) { if (c.state === "running" && c !== except) c.ports.forEach(function (p) { u[p.host] = c; }); });
    return u;
  };
  Docker.prototype.listeners = function () {
    var self = this, out = [];
    this.containers.forEach(function (c) {
      if (c.state !== "running") return;
      c.ports.forEach(function (p) { out.push({ port: p.host, proc: "docker-proxy", pid: c.pid, addr: "0.0.0.0", serve: function (req) { return self.serve(c, p.cont, req); } }); });
    });
    return out;
  };
  /* What a container answers on a port. */
  Docker.prototype.serve = function (c, port, req) {
    var img = c.image, w = this.w;
    if (img.kind === "web" || (img.kind === "app" && img.web)) {
      if (port !== (img.port || 80)) return { status: 502, body: "" };
      var root = img.root || "/usr/share/nginx/html";
      var path = req.path === "/" ? "/index.html" : req.path;
      var mount = c.mounts.filter(function (m) { return (root + path).indexOf(m.target + "/") === 0 || m.target === root; })[0];
      var body;
      if (mount && mount.source[0] === "/") body = w.fs.read(mount.source + (root + path).slice(mount.target.length));
      else body = c.files[root + path];
      if (body == null && img.body && req.path === "/") body = img.body;
      if (body == null) return { status: 404, body: "<html><h1>404 Not Found</h1></html>", type: "text/html", server: "nginx/1.27.0" };
      return { status: 200, body: body, type: "text/html", server: img.name === "httpd" ? "Apache/2.4.62" : "nginx/1.27.0" };
    }
    if (img.kind === "app") {
      if (port !== img.port) return { status: 502, body: "" };
      if (req.path === "/health" || req.path === "/healthz") return { status: 200, body: '{"status":"ok"}', type: "application/json" };
      return { status: 200, body: img.message || "Hello from your container!", type: "text/plain" };
    }
    return { status: 0, body: "" };
  };
  Docker.prototype.peers = function (c) {
    var net = c.network;
    return this.containers.filter(function (o) { return o !== c && o.state === "running" && o.network === net && net !== "bridge"; });
  };
  /* Decide what happens when a container starts. */
  Docker.prototype.boot = function (c) {
    var img = c.image, cat = CATALOG[img.name] || {};
    c.started = this.w.ticks;
    c.state = "running"; c.exit = null; c.logs = c.logs || [];
    c.pid = (this.w.pid += 11);
    if (img.kind === "hello") {
      c.logs.push("", "Hello from Docker!", "This message shows that your installation appears to be working correctly.", "");
      c.state = "exited"; c.exit = 0; return;
    }
    if (img.kind === "crash") { c.logs.push("panic: runtime error: invalid memory address", "exit status 2"); c.state = "exited"; c.exit = 2; return; }
    if (cat.needs && !c.env[cat.needs] && !c.env[cat.needs + "_FILE"] && !(cat.needs === "POSTGRES_PASSWORD" && c.env.POSTGRES_HOST_AUTH_METHOD)) {
      c.logs = c.logs.concat(cat.fail); c.state = "exited"; c.exit = 1; return;
    }
    if (img.kind === "base") {
      var cmdline = c.cmd && c.cmd.length ? c.cmd : (img.cmd || []);
      if (!cmdline.length) { c.state = "exited"; c.exit = 0; return; }
      var out = runInside(this.w, c, cmdline);
      c.logs = c.logs.concat(out.lines);
      if (out.keepsRunning) return;
      c.state = "exited"; c.exit = out.code; return;
    }
    if (img.kind === "app") {
      var missing = (img.requires || []).filter(function (k) { return !c.env[k]; });
      if (img.missingFile) { c.logs.push(img.missingFile); c.state = "exited"; c.exit = 1; return; }
      if (missing.length) { c.logs.push("Error: environment variable " + missing[0] + " is not set"); c.state = "exited"; c.exit = 1; return; }
      var dbHost = c.env.DB_HOST || (c.env.DATABASE_URL && (/@([^:/]+)/.exec(c.env.DATABASE_URL) || [])[1]);
      if (dbHost) {
        var peer = this.peers(c).filter(function (o) { return o.name === dbHost || o.aliases.indexOf(dbHost) >= 0; })[0];
        if (!peer) { c.logs.push("Connecting to database at " + dbHost + "...", "Error: getaddrinfo ENOTFOUND " + dbHost, "    (the app could not find a container called '" + dbHost + "' on its network)"); c.state = "exited"; c.exit = 1; return; }
        c.logs.push("Connected to database at " + dbHost);
      }
      c.logs.push("Server listening on port " + img.port);
      return;
    }
    c.logs = c.logs.concat(cat.log || ["started"]);
  };
  function runInside(w, c, cmdline) {
    var line = cmdline.join(" ");
    if (/^(sh|bash|\/bin\/sh|\/bin\/bash)$/.test(line)) return { lines: [], code: 0 };
    if (/^(sleep|tail -f)/.test(line)) return { lines: [], keepsRunning: true };
    if (/^(sh|bash) -c /.test(line)) line = line.replace(/^(sh|bash) -c /, "").replace(/^['"]|['"]$/g, "");
    if (/^echo /.test(line)) return { lines: [line.slice(5).replace(/^['"]|['"]$/g, "")], code: 0 };
    if (/^(cat \/etc\/os-release)/.test(line)) return { lines: ['NAME="' + (c.image.name === "alpine" ? "Alpine Linux" : "Ubuntu") + '"'], code: 0 };
    if (/^(uname|hostname)/.test(line)) return { lines: [line.indexOf("hostname") === 0 ? c.id.slice(0, 12) : "Linux"], code: 0 };
    if (/^(node|python3?)( -[ve]| --version)/.test(line)) return { lines: [/^node/.test(line) ? "v20.15.0" : "Python 3.12.4"], code: 0 };
    if (/^(ls)/.test(line)) return { lines: ["bin  dev  etc  home  lib  proc  root  tmp  usr  var"], code: 0 };
    if (/^(env|printenv)$/.test(line)) return { lines: Object.keys(c.env).map(function (k) { return k + "=" + c.env[k]; }).concat(["HOSTNAME=" + c.id.slice(0, 12), "PATH=/usr/local/bin:/usr/bin:/bin"]), code: 0 };
    if (/^exit (\d+)/.test(line)) return { lines: [], code: +/^exit (\d+)/.exec(line)[1] };
    return { lines: ["sh: " + cmdline[0] + ": not found"], code: 127 };
  }

  function parseRun(args) {
    var vals = ["-p", "--publish", "--name", "-e", "--env", "-v", "--volume", "--network", "--net", "-w", "--workdir", "--restart", "-m", "--memory", "--cpus", "--entrypoint", "-l", "--label", "--env-file", "--hostname", "-u", "--user", "--health-cmd", "--network-alias"];
    var opts = [], i = 0;
    for (; i < args.length; i++) {
      var a = args[i];
      if (a[0] !== "-") break;
      opts.push(a);
      if (vals.indexOf(a) >= 0) opts.push(args[++i]);
    }
    var f = DA.flags(opts, { values: vals });
    f.image = args[i];
    f.cmd = args.slice(i + 1);
    return f;
  }

  Docker.prototype.create = function (img, f, ctx) {
    var name = f.get("--name");
    if (name && this.find(name)) { ctx.err('docker: Error response from daemon: Conflict. The container name "/' + name + '" is already in use by container "' + this.find(name).id.slice(0, 12) + '". You have to remove (or rename) that container to be able to reuse that name.\n  Hint: docker rm -f ' + name); return null; }
    var env = {};
    f.all("-e", "--env").forEach(function (e) { var k = e.indexOf("="); if (k > 0) env[e.slice(0, k)] = e.slice(k + 1); else if (ctx.world.env[e]) env[e] = ctx.world.env[e]; });
    var ports = [], bad = null;
    f.all("-p", "--publish").forEach(function (p) {
      var m = /^(?:([\d.]+):)?(\d+):(\d+)(\/tcp|\/udp)?$/.exec(p);
      if (!m) { bad = p; return; }
      ports.push({ host: +m[2], cont: +m[3] });
    });
    if (bad) { ctx.err("docker: invalid publish spec '" + bad + "'.\n  Hint: the format is  -p HOST_PORT:CONTAINER_PORT   e.g.  -p 8080:80"); return null; }
    var w = ctx.world, mounts = [];
    f.all("-v", "--volume").forEach(function (v) {
      var parts = v.split(":");
      if (parts.length < 2) return;
      var src = parts[0];
      if (src[0] === "." || src[0] === "~" || src[0] === "/") src = w.abs(src);
      else if (!this.volumes[src]) this.volumes[src] = { created: w.ticks };
      mounts.push({ source: src, target: parts[1] });
    }, this);
    var adj = ["happy", "brave", "eager", "quiet", "jolly", "zen", "witty", "bold"], noun = ["turing", "hopper", "lovelace", "torvalds", "knuth", "ritchie", "hamilton", "liskov"];
    var c = {
      id: DA.hex(64), name: name || adj[Math.floor(Math.random() * 8)] + "_" + noun[Math.floor(Math.random() * 8)],
      image: img, imageRef: img.name + ":" + img.tag, env: Object.assign({}, img.env || {}, env), ports: ports, mounts: mounts,
      network: f.get("--network", "--net") || "bridge", aliases: [], cmd: f.cmd || [], state: "created", exit: null, logs: [],
      restart: f.get("--restart") || "no", files: JSON.parse(JSON.stringify(img.files || {})), created: w.ticks, cpu: 0.4 + Math.random(), memMb: 20 + Math.floor(Math.random() * 60)
    };
    if (f.get("--network-alias")) c.aliases.push(f.get("--network-alias"));
    this.containers.push(c);
    return c;
  };
  Docker.prototype.start = function (c, ctx) {
    var used = this.usedPorts(c), clash = c.ports.filter(function (p) { return used[p.host]; })[0];
    var hostClash = c.ports.filter(function (p) { return ctx.world.services && Object.keys(ctx.world.services).some(function (k) { var s = ctx.world.services[k]; return s.active && s.port === p.host; }); })[0];
    if (clash || hostClash) {
      var p = clash || hostClash;
      ctx.err("docker: Error response from daemon: driver failed programming external connectivity on endpoint " + c.name + ": Bind for 0.0.0.0:" + p.host + " failed: port is already allocated.\n  Hint: another container (or program) already uses port " + p.host + ". Pick another host port, e.g.  -p " + (p.host + 1) + ":" + p.cont);
      c.state = "created";
      return false;
    }
    if (c.network !== "bridge" && !this.networks[c.network]) { ctx.err("docker: Error response from daemon: network " + c.network + " not found.\n  Hint: create it first:  docker network create " + c.network); return false; }
    this.boot(c);
    this.w.changed("docker");
    return true;
  };

  function status(c, w) {
    if (c.state === "running") return "Up " + DA.ago(w.ticks - c.started + 3);
    if (c.state === "created") return "Created";
    return "Exited (" + c.exit + ") " + DA.ago(w.ticks - (c.started || 0) + 2) + " ago";
  }
  function portsStr(c) {
    if (c.state !== "running") return "";
    var out = c.ports.map(function (p) { return "0.0.0.0:" + p.host + "->" + p.cont + "/tcp"; });
    if (!out.length && c.image.port) out.push(c.image.port + "/tcp");
    return out.join(", ");
  }

  var sub = {};
  sub.version = function (args, ctx) { ctx.out("Client: Docker Engine - Community\n Version: 27.1.1\n\nServer: Docker Engine - Community\n Engine:\n  Version: 27.1.1"); };
  sub.info = function (args, ctx) { var d = ctx.world.docker; ctx.out(" Containers: " + d.containers.length + "\n  Running: " + d.containers.filter(function (c) { return c.state === "running"; }).length + "\n Images: " + Object.keys(d.images).length + "\n Server Version: 27.1.1"); };
  sub.pull = function (args, ctx) {
    var d = ctx.world.docker, ref = args.filter(function (a) { return a[0] !== "-"; })[0];
    if (!ref) { ctx.err('"docker pull" requires exactly 1 argument.'); return 1; }
    if (d.has(ref)) { var r = parseRef(ref); ctx.out(r.tag + ": Pulling from library/" + r.name + "\nStatus: Image is up to date for " + r.full); return 0; }
    return d.pull(ref, ctx) ? 0 : 1;
  };
  sub.images = function (args, ctx) {
    var d = ctx.world.docker, rows = [["REPOSITORY", "TAG", "IMAGE ID", "CREATED", "SIZE"]];
    Object.keys(d.images).sort().forEach(function (k) { var i = d.images[k]; rows.push([i.name, i.tag, i.id, i.catalog ? "2 weeks ago" : "About a minute ago", i.size]); });
    ctx.out(DA.table(rows, 3));
  };
  sub.image = function (args, ctx) {
    if (args[0] === "ls") return sub.images(args.slice(1), ctx);
    if (args[0] === "rm") return sub.rmi(args.slice(1), ctx);
    if (args[0] === "prune") { ctx.out("Total reclaimed space: 0B"); return 0; }
    if (args[0] === "inspect") return sub.inspect(args.slice(1), ctx);
    ctx.err("Usage: docker image ls | rm | prune");
    return 1;
  };
  sub.run = function (args, ctx) {
    var d = ctx.world.docker, f = parseRun(args);
    if (!f.image) { ctx.err('"docker run" requires at least 1 argument.\n  Example: docker run -d -p 8080:80 nginx'); return 125; }
    var r = parseRef(f.image);
    if (!d.has(f.image)) {
      ctx.out("Unable to find image '" + r.full + "' locally");
      if (!d.pull(f.image, ctx)) return 125;
    }
    var img = d.images[r.full], c = d.create(img, f, ctx);
    if (!c) return 125;
    if (!d.start(c, ctx)) return 125;
    var detached = f.has("-d", "--detach");
    if (f.has("-i") && f.has("-t") && /^(sh|bash|\/bin\/sh|\/bin\/bash)$/.test((c.cmd || []).join(" "))) {
      ctx.out("(Interactive shells inside containers are not available on this practice machine. Use  docker exec " + c.name + " <command>  to run one command inside a running container.)", "dim");
    }
    if (detached) ctx.out(c.id);
    else c.logs.forEach(function (l) { ctx.out(l); });
    if (f.has("--rm") && c.state === "exited") d.containers = d.containers.filter(function (x) { return x !== c; });
    d.w.changed("docker");
    return c.state === "exited" && !detached ? (c.exit || 0) : 0;
  };
  sub.create = function (args, ctx) {
    var d = ctx.world.docker, f = parseRun(args);
    if (!d.has(f.image) && !d.pull(f.image, ctx)) return 125;
    var c = d.create(d.images[parseRef(f.image).full], f, ctx);
    if (!c) return 125;
    ctx.out(c.id);
    d.w.changed("docker");
  };
  sub.ps = function (args, ctx) {
    var w = ctx.world, d = w.docker, f = DA.flags(args, { values: ["--filter", "-f", "--format"] }), all = f.has("-a", "--all");
    var list = d.containers.filter(function (c) { return all || c.state === "running"; });
    if (f.has("-q")) { ctx.out(list.map(function (c) { return c.id.slice(0, 12); })); return 0; }
    var rows = [["CONTAINER ID", "IMAGE", "COMMAND", "CREATED", "STATUS", "PORTS", "NAMES"]];
    list.forEach(function (c) {
      var cm = c.cmd.length ? c.cmd.join(" ") : (c.image.cmdText || ({ web: '"/docker-entrypoint.…"', tcp: '"docker-entrypoint.s…"', base: '"sh"', hello: '"/hello"', app: '"' + (c.image.cmdText || "node server.js") + '"' })[c.image.kind] || '""');
      rows.push([c.id.slice(0, 12), c.imageRef.replace(/:latest$/, ""), cm.length > 22 ? cm.slice(0, 21) + "…" : cm, DA.ago(w.ticks - c.created + 3) + " ago", status(c, w), portsStr(c), c.name]);
    });
    ctx.out(DA.table(rows, 3).map(function (l, i) { return i === 0 ? [[l, "b"]] : [[l, /Exited \([1-9]/.test(l) ? "err" : ""]]; }));
  };
  sub.container = function (args, ctx) {
    var m = { ls: "ps", rm: "rm", stop: "stop", start: "start", inspect: "inspect", logs: "logs", prune: "prune" };
    if (m[args[0]] === "prune") { var d = ctx.world.docker, n = d.containers.filter(function (c) { return c.state !== "running"; }).length; d.containers = d.containers.filter(function (c) { return c.state === "running"; }); ctx.out("Deleted " + n + " stopped containers"); d.w.changed("docker"); return 0; }
    if (m[args[0]]) return sub[m[args[0]]](args.slice(1), ctx);
    ctx.err("Usage: docker container ls | rm | stop | start | logs | prune");
    return 1;
  };
  function each(args, ctx, fn) {
    var d = ctx.world.docker, code = 0, names = args.filter(function (a) { return a[0] !== "-"; });
    if (!names.length) { ctx.err("This command needs at least one container name or ID.\n  Hint: see names with  docker ps -a"); return 1; }
    names.forEach(function (n) {
      var c = d.find(n);
      if (!c) { ctx.err("Error response from daemon: No such container: " + n); code = 1; return; }
      if (fn(c) === false) code = 1;
    });
    d.w.changed("docker");
    return code;
  }
  sub.stop = function (args, ctx) { return each(args, ctx, function (c) { if (c.state === "running") { c.state = "exited"; c.exit = c.image.kind === "web" ? 0 : 137; } ctx.out(c.name === args[0] || !args[0] ? args[0] : args[args.length - 1]); }); };
  sub.kill = sub.stop;
  sub.start = function (args, ctx) {
    var d = ctx.world.docker;
    return each(args, ctx, function (c) { if (c.state === "running") { ctx.out(c.name); return; } if (!d.start(c, ctx)) return false; ctx.out(c.name); });
  };
  sub.restart = function (args, ctx) { var d = ctx.world.docker; return each(args, ctx, function (c) { c.state = "exited"; c.logs = c.logs || []; if (!d.start(c, ctx)) return false; ctx.out(c.name); }); };
  sub.rm = function (args, ctx) {
    var d = ctx.world.docker, force = args.indexOf("-f") >= 0 || args.indexOf("--force") >= 0;
    return each(args, ctx, function (c) {
      if (c.state === "running" && !force) { ctx.err("Error response from daemon: cannot remove container \"" + c.name + "\": container is running: stop the container before removing or force remove\n  Hint: docker stop " + c.name + "   or   docker rm -f " + c.name); return false; }
      d.containers = d.containers.filter(function (x) { return x !== c; });
      ctx.out(c.name);
    });
  };
  sub.rmi = function (args, ctx) {
    var d = ctx.world.docker, code = 0;
    args.filter(function (a) { return a[0] !== "-"; }).forEach(function (a) {
      var r = parseRef(a), key = r.full;
      if (!d.images[key]) { var byId = Object.keys(d.images).filter(function (k) { return d.images[k].id.indexOf(a) === 0; })[0]; if (byId) key = byId; }
      if (!d.images[key]) { ctx.err("Error response from daemon: No such image: " + a); code = 1; return; }
      var user = d.containers.filter(function (c) { return c.imageRef === key; })[0];
      if (user && args.indexOf("-f") < 0) { ctx.err("Error response from daemon: conflict: unable to remove repository reference \"" + a + "\" (must force) - container " + user.id.slice(0, 12) + " is using its referenced image\n  Hint: remove the container first:  docker rm -f " + user.name); code = 1; return; }
      delete d.images[key];
      ctx.out("Untagged: " + key);
    });
    d.w.changed("docker");
    return code;
  };
  sub.logs = function (args, ctx) {
    var f = DA.flags(args, { values: ["--tail", "-n"] });
    return each(f._, ctx, function (c) {
      var l = c.logs.slice();
      if (f.get("--tail", "-n")) l = l.slice(-parseInt(f.get("--tail", "-n"), 10));
      ctx.out(l.map(function (x) { return [[x, /error|Error|ERROR|panic|fatal/.test(x) ? "err" : ""]]; }));
      if (f.has("-f")) ctx.out("(follow mode: a real terminal keeps streaming here — press Ctrl+C to stop)", "dim");
    });
  };
  sub.exec = function (args, ctx) {
    var i = 0;
    while (args[i] && args[i][0] === "-") { if (args[i] === "-e" || args[i] === "-u" || args[i] === "-w") i++; i++; }
    var d = ctx.world.docker, c = d.find(args[i]), rest = args.slice(i + 1);
    if (!args[i]) { ctx.err('"docker exec" requires at least 2 arguments.\n  Example: docker exec web ls /usr/share/nginx/html'); return 1; }
    if (!c) { ctx.err("Error response from daemon: No such container: " + args[i]); return 1; }
    if (c.state !== "running") { ctx.err("Error response from daemon: container " + c.id.slice(0, 12) + " is not running\n  Hint: start it with  docker start " + c.name); return 1; }
    if (!rest.length) { ctx.err("docker exec needs a command to run"); return 1; }
    var line = rest.join(" ");
    if (/^(sh|bash|\/bin\/sh|\/bin\/bash)$/.test(line)) { ctx.out("(Interactive shells are not available here. Run one command at a time, e.g.  docker exec " + c.name + " ls /)", "dim"); return 0; }
    if (/^(sh|bash) -c /.test(line)) line = line.replace(/^(sh|bash) -c /, "");
    var parts = line.split(/\s+/);
    if (parts[0] === "ls") {
      var dir = (parts[parts.length - 1] !== "ls" && parts[parts.length - 1][0] === "/") ? parts[parts.length - 1].replace(/\/$/, "") : "/";
      var names = {};
      Object.keys(c.files).forEach(function (p) { if (p.indexOf(dir + "/") === 0) names[p.slice(dir.length + 1).split("/")[0]] = 1; });
      c.mounts.forEach(function (m) { if (m.target === dir && m.source[0] === "/") ctx.world.fs.list(m.source).forEach(function (n) { names[n] = 1; }); });
      if (dir === "/") ["bin", "dev", "etc", "home", "lib", "proc", "root", "tmp", "usr", "var"].forEach(function (n) { names[n] = 1; });
      ctx.out(Object.keys(names).sort().join("  "));
      return 0;
    }
    if (parts[0] === "cat") {
      var p = parts[1], m = c.mounts.filter(function (mm) { return p.indexOf(mm.target + "/") === 0; })[0];
      var t = m && m.source[0] === "/" ? ctx.world.fs.read(m.source + p.slice(m.target.length)) : c.files[p];
      if (t == null) { ctx.err("cat: can't open '" + p + "': No such file or directory"); return 1; }
      ctx.out(t.replace(/\n$/, ""));
      return 0;
    }
    if (parts[0] === "nginx" && parts[1] === "-t") { ctx.out("nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful"); return 0; }
    if (parts[0] === "redis-cli") { ctx.out(parts[1] === "ping" || !parts[1] ? "PONG" : parts[1].toUpperCase() === "SET" ? "OK" : "\"value\""); return 0; }
    if (parts[0] === "psql") { ctx.out(" ?column? \n----------\n        1\n(1 row)"); return 0; }
    var r = runInside(ctx.world, c, parts);
    ctx.out(r.lines);
    return r.code;
  };
  sub.cp = function (args, ctx) {
    var w = ctx.world, d = w.docker, src = args[0], dst = args[1];
    if (!src || !dst) { ctx.err('"docker cp" requires exactly 2 arguments.\n  Example: docker cp index.html web:/usr/share/nginx/html/index.html'); return 1; }
    var m = /^([^:/]+):(\/.*)$/.exec(dst);
    if (m) {
      var c = d.find(m[1]);
      if (!c) { ctx.err("Error response from daemon: No such container:path: " + dst); return 1; }
      var t = w.fs.read(w.abs(src));
      if (t == null) { ctx.err("lstat " + w.abs(src) + ": no such file or directory"); return 1; }
      var target = m[2];
      if (/\/$/.test(target) || Object.keys(c.files).some(function (p) { return p.indexOf(target + "/") === 0; })) target = target.replace(/\/$/, "") + "/" + src.split("/").pop();
      c.files[target] = t;
      ctx.out("Successfully copied " + t.length + "B to " + c.name + ":" + target);
      d.w.changed("docker");
      return 0;
    }
    var m2 = /^([^:/]+):(\/.*)$/.exec(src);
    if (m2) {
      var c2 = d.find(m2[1]);
      if (!c2 || c2.files[m2[2]] == null) { ctx.err("Error response from daemon: Could not find the file " + m2[2] + " in container " + m2[1]); return 1; }
      w.fs.write(w.abs(dst === "." ? m2[2].split("/").pop() : dst), c2.files[m2[2]]);
      return 0;
    }
    ctx.err("docker cp: one side must be CONTAINER:PATH");
    return 1;
  };
  sub.inspect = function (args, ctx) {
    var d = ctx.world.docker, f = DA.flags(args, { values: ["-f", "--format"] }), c = d.find(f._[0]);
    if (!c) {
      var img = d.images[parseRef(f._[0] || "").full];
      if (img) { ctx.out(JSON.stringify([{ Id: "sha256:" + img.id, RepoTags: [img.name + ":" + img.tag], Config: { Env: Object.keys(img.env || {}).map(function (k) { return k + "=" + img.env[k]; }), ExposedPorts: img.port ? (function () { var o = {}; o[img.port + "/tcp"] = {}; return o; })() : {} }, Size: img.size }], null, 2)); return 0; }
      ctx.err("Error: No such object: " + f._[0]); return 1;
    }
    var obj = { Id: c.id, Name: "/" + c.name, State: { Status: c.state, Running: c.state === "running", ExitCode: c.exit || 0 }, Config: { Image: c.imageRef, Env: Object.keys(c.env).map(function (k) { return k + "=" + c.env[k]; }) }, HostConfig: { PortBindings: c.ports.map(function (p) { return p.host + "->" + p.cont; }), RestartPolicy: { Name: c.restart } }, Mounts: c.mounts.map(function (m) { return { Source: m.source, Destination: m.target }; }), NetworkSettings: { Networks: (function () { var o = {}; o[c.network] = { IPAddress: "172.17.0." + (2 + d.containers.indexOf(c)) }; return o; })() } };
    var fmt = f.get("-f", "--format");
    if (fmt) {
      if (/State\.Status/.test(fmt)) ctx.out(c.state);
      else if (/IPAddress/.test(fmt)) ctx.out("172.17.0." + (2 + d.containers.indexOf(c)));
      else if (/ExitCode/.test(fmt)) ctx.out(String(c.exit || 0));
      else ctx.out(JSON.stringify(obj));
      return 0;
    }
    ctx.out(JSON.stringify([obj], null, 2));
  };
  sub.stats = function (args, ctx) {
    var w = ctx.world, d = w.docker, rows = [["CONTAINER ID", "NAME", "CPU %", "MEM USAGE / LIMIT", "MEM %"]];
    d.containers.filter(function (c) { return c.state === "running"; }).forEach(function (c) { rows.push([c.id.slice(0, 12), c.name, c.cpu.toFixed(2) + "%", c.memMb + "MiB / 3.8GiB", (c.memMb / 38.9).toFixed(2) + "%"]); });
    ctx.out(DA.table(rows, 3));
  };
  sub.tag = function (args, ctx) {
    var d = ctx.world.docker, src = parseRef(args[0]), dst = parseRef(args[1]);
    if (!args[1]) { ctx.err('"docker tag" requires exactly 2 arguments.\n  Example: docker tag my-app:1.0 my-registry/my-app:1.0'); return 1; }
    if (!d.images[src.full]) { ctx.err("Error response from daemon: No such image: " + src.full); return 1; }
    var img = JSON.parse(JSON.stringify(d.images[src.full]));
    img.name = dst.name; img.tag = dst.tag; img.catalog = false;
    d.images[dst.full] = img;
    d.w.changed("docker");
  };
  sub.login = function (args, ctx) {
    var w = ctx.world, f = DA.flags(args, { values: ["-u", "--username", "-p", "--password"] });
    var done = function (user, c2) { w.docker.loggedIn = true; w.docker.user = user; c2.out("Login Succeeded", "ok"); w.changed("docker"); };
    var user = f.get("-u") || f.get("--username"), pass = f.get("-p") || f.get("--password");
    if (f.has("--password-stdin")) pass = (ctx.stdin || "").trim();
    if (user && pass) { if (f.get("-p")) ctx.out("WARNING! Using --password via the CLI is insecure. Use --password-stdin.", "warn"); done(user, ctx); return 0; }
    var askPass = function (u) { w.pending = { prompt: [["Password: ", ""]], secret: true, fn: function (p2, c3) { if (!p2) { c3.err("Error: Cannot perform an interactive login with an empty password"); return; } done(u, c3); } }; };
    if (user) { askPass(user); return 0; }
    ctx.out("Log in with your Docker ID or a registry token.");
    w.pending = { prompt: [["Username: ", ""]], fn: function (u, c2) { if (!u) { c2.err("Error: Cannot perform an interactive login without a username"); return; } askPass(u); } };
    return 0;
  };
  sub.push = function (args, ctx) {
    var d = ctx.world.docker, r = parseRef(args[0]);
    if (!args[0]) { ctx.err('"docker push" requires exactly 1 argument.'); return 1; }
    if (!d.images[r.full]) { ctx.err("An image does not exist locally with the tag: " + r.name + "\n  Hint: build or tag it first"); return 1; }
    if (r.name.indexOf("/") < 0) { ctx.err("denied: requested access to the resource is denied\n  Hint: push to your registry namespace — tag it first:  docker tag " + r.full + " my-registry/" + r.full + "   then push that."); return 1; }
    if (!d.loggedIn) { ctx.err("unauthorized: authentication required\n  Hint: run  docker login  first"); return 1; }
    d.registry[r.full] = JSON.parse(JSON.stringify(d.images[r.full]));
    ctx.out("The push refers to repository [docker.io/" + r.name + "]\n" + DA.hex(12) + ": Pushed\n" + r.tag + ": digest: sha256:" + DA.hex(64) + " size: 1570");
    d.w.changed("docker");
  };
  sub.network = function (args, ctx) {
    var d = ctx.world.docker, op = args[0];
    if (op === "create") { if (!args[1]) { ctx.err("network create requires exactly 1 argument"); return 1; } if (d.networks[args[1]]) { ctx.err("Error response from daemon: network with name " + args[1] + " already exists"); return 1; } d.networks[args[1]] = { driver: "bridge" }; ctx.out(DA.hex(64)); d.w.changed("docker"); return 0; }
    if (op === "ls" || !op) { var rows = [["NETWORK ID", "NAME", "DRIVER", "SCOPE"]]; Object.keys(d.networks).forEach(function (n) { rows.push([DA.hex(12), n, d.networks[n].driver, "local"]); }); ctx.out(DA.table(rows, 3)); return 0; }
    if (op === "rm") { delete d.networks[args[1]]; ctx.out(args[1]); return 0; }
    if (op === "connect") { var c = d.find(args[2]); if (!c) { ctx.err("No such container: " + args[2]); return 1; } c.network = args[1]; ctx.out(""); d.w.changed("docker"); return 0; }
    if (op === "inspect") { ctx.out(JSON.stringify([{ Name: args[1], Containers: d.containers.filter(function (c) { return c.network === args[1]; }).map(function (c) { return c.name; }) }], null, 2)); return 0; }
    ctx.err("Usage: docker network create | ls | rm | connect | inspect");
    return 1;
  };
  sub.volume = function (args, ctx) {
    var d = ctx.world.docker, op = args[0];
    if (op === "create") { d.volumes[args[1]] = { created: d.w.ticks }; ctx.out(args[1]); return 0; }
    if (op === "ls" || !op) { ctx.out(DA.table([["DRIVER", "VOLUME NAME"]].concat(Object.keys(d.volumes).map(function (v) { return ["local", v]; })), 4)); return 0; }
    if (op === "rm") { delete d.volumes[args[1]]; ctx.out(args[1]); return 0; }
    ctx.err("Usage: docker volume create | ls | rm");
    return 1;
  };
  sub.system = function (args, ctx) {
    var d = ctx.world.docker;
    if (args[0] === "df") { ctx.out(DA.table([["TYPE", "TOTAL", "ACTIVE"], ["Images", Object.keys(d.images).length, Object.keys(d.images).length], ["Containers", d.containers.length, d.containers.filter(function (c) { return c.state === "running"; }).length], ["Local Volumes", Object.keys(d.volumes).length, 0]], 3)); return 0; }
    if (args[0] === "prune") { var n = d.containers.filter(function (c) { return c.state !== "running"; }).length; d.containers = d.containers.filter(function (c) { return c.state === "running"; }); ctx.out("Deleted Containers: " + n + "\nTotal reclaimed space: " + (n * 12) + "MB"); d.w.changed("docker"); return 0; }
    ctx.err("Usage: docker system df | prune");
    return 1;
  };

  /* ---------------------------------------------------------- build */
  function parseCmdJson(s) {
    s = s.trim();
    if (s[0] === "[") { try { return JSON.parse(s); } catch (e) { return null; } }
    return s.split(/\s+/);
  }
  sub.build = function (args, ctx) {
    var w = ctx.world, d = w.docker, f = DA.flags(args, { values: ["-t", "--tag", "-f", "--file", "--build-arg"] });
    var dirArg = f._[0];
    if (!dirArg) { ctx.err('"docker build" requires exactly 1 argument.\n  Hint: the last part is the folder to build from — usually a dot:  docker build -t my-app:1.0 .'); return 1; }
    var dir = w.abs(dirArg), dfPath = f.get("-f", "--file") ? w.abs(f.get("-f", "--file")) : dir + "/Dockerfile";
    var text = w.fs.read(dfPath);
    if (text == null) { ctx.err("ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory\n  Hint: create a file called Dockerfile in " + dirArg + "  (nano Dockerfile)"); return 1; }
    var tag = parseRef(f.get("-t", "--tag") || "");
    var steps = [], lines = text.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (!l || l[0] === "#") continue;
      while (/\\$/.test(l) && i + 1 < lines.length) l = l.slice(0, -1) + " " + lines[++i].trim();
      var m = /^(\w+)\s+([\s\S]*)$/.exec(l);
      if (!m) { ctx.err("ERROR: failed to solve: dockerfile parse error on line " + (i + 1) + ": unknown instruction: " + l); return 1; }
      steps.push({ op: m[1].toUpperCase(), arg: m[2], line: i + 1 });
    }
    if (!steps.length || steps[0].op !== "FROM") { ctx.err("ERROR: failed to solve: no build stage in current context\n  Hint: a Dockerfile must start with  FROM <base image>, e.g.  FROM nginx:1.27"); return 1; }
    var known = ["FROM", "RUN", "COPY", "ADD", "WORKDIR", "ENV", "EXPOSE", "CMD", "ENTRYPOINT", "ARG", "LABEL", "USER", "HEALTHCHECK", "VOLUME"];
    var bad = steps.filter(function (s) { return known.indexOf(s.op) < 0; })[0];
    if (bad) { ctx.err("ERROR: failed to solve: dockerfile parse error on line " + bad.line + ": unknown instruction: " + bad.op + "\n  Hint: check the spelling. Common instructions: " + known.slice(0, 8).join(", ")); return 1; }
    var base = parseRef(steps[0].arg.split(/\s+/)[0]);
    var baseImg = d.images[base.full] || d.catalogImage(base.full);
    if (!baseImg) { ctx.err("ERROR: failed to solve: " + base.full + ": failed to resolve source metadata for docker.io/library/" + base.full + ": not found\n  Hint: check the base image name and tag"); return 1; }
    var img = JSON.parse(JSON.stringify(baseImg));
    img.catalog = false; img.base = base.full; img.id = DA.hex(12);
    var workdir = "/", envs = Object.assign({}, img.env || {}), files = img.files || {}, cmdline = null, expose = img.port, user = null;
    ctx.out("[+] Building " + (steps.length * 0.7).toFixed(1) + "s (" + (steps.length + 2) + "/" + (steps.length + 2) + ") FINISHED", "info");
    ctx.out(" => [internal] load build definition from Dockerfile", "dim");
    ctx.out(" => [internal] load metadata for docker.io/library/" + base.full, "dim");
    for (var s = 0; s < steps.length; s++) {
      var st = steps[s], label = " => [" + (s + 1) + "/" + steps.length + "] " + st.op + " " + st.arg;
      if (st.op === "WORKDIR") workdir = st.arg.trim()[0] === "/" ? st.arg.trim() : (workdir.replace(/\/$/, "") + "/" + st.arg.trim());
      else if (st.op === "ENV") { var em = /^(\w+)[= ](.*)$/.exec(st.arg.trim()); if (em) envs[em[1]] = em[2].replace(/^["']|["']$/g, ""); }
      else if (st.op === "EXPOSE") expose = parseInt(st.arg, 10);
      else if (st.op === "USER") user = st.arg.trim();
      else if (st.op === "CMD" || st.op === "ENTRYPOINT") { cmdline = parseCmdJson(st.arg); if (!cmdline) { ctx.err("ERROR: failed to solve: line " + st.line + ": CMD JSON is not valid — use double quotes, e.g. CMD [\"node\", \"server.js\"]"); return 1; } }
      else if (st.op === "COPY" || st.op === "ADD") {
        var parts = st.arg.trim().split(/\s+/).filter(function (p) { return p.indexOf("--") !== 0; }), dest = parts.pop();
        var destAbs = dest[0] === "/" ? dest : (workdir.replace(/\/$/, "") + "/" + (dest === "." || dest === "./" ? "" : dest));
        for (var pi = 0; pi < parts.length; pi++) {
          var src = parts[pi], srcAbs = w.fs.norm(src, dir);
          var node = w.fs.get(srcAbs);
          if (!node && /\*/.test(src)) {
            var re = DA.globRe(src.split("/").pop()), hits = w.fs.list(dir).filter(function (n) { return re.test(n); });
            if (!hits.length) node = null; else { hits.forEach(function (h) { files[destAbs.replace(/\/$/, "") + "/" + h] = w.fs.read(dir + "/" + h); }); continue; }
          }
          if (!node) { ctx.out(label, "err"); ctx.err("ERROR: failed to solve: failed to compute cache key: \"/" + src + "\": not found\n  Hint: '" + src + "' must exist inside the build folder (" + dirArg + ")"); return 1; }
          if (node.type === "file") {
            var target = /\/$/.test(dest) || dest === "." || parts.length > 1 ? destAbs.replace(/\/$/, "") + "/" + src.split("/").pop() : destAbs;
            files[target] = node.content;
          } else {
            w.fs.walk(srcAbs, function (n) { return n === ".git" || n === "node_modules"; }).forEach(function (rel) { files[destAbs.replace(/\/$/, "") + "/" + rel] = w.fs.read(srcAbs + "/" + rel); });
          }
        }
      } else if (st.op === "RUN") {
        if (/npm (ci|install)/.test(st.arg) && !Object.keys(files).some(function (p) { return /package\.json$/.test(p); })) {
          ctx.out(label, "err");
          ctx.err("npm ERR! code ENOENT\nnpm ERR! enoent Could not read package.json\n  Hint: COPY package.json into the image before you RUN npm install");
          return 1;
        }
        if (/pip install -r/.test(st.arg) && !Object.keys(files).some(function (p) { return /requirements\.txt$/.test(p); })) {
          ctx.out(label, "err");
          ctx.err("ERROR: Could not open requirements file: [Errno 2] No such file or directory: 'requirements.txt'\n  Hint: COPY requirements.txt before you RUN pip install");
          return 1;
        }
        if (/apt-get install/.test(st.arg) && !/apt-get update/.test(st.arg) && !steps.slice(0, s).some(function (x) { return /apt-get update/.test(x.arg); })) {
          ctx.out(" => WARNING: apt-get install without apt-get update first often fails", "warn");
        }
      }
      ctx.out(label + "  " + (0.1 + Math.random() * 1.5).toFixed(1) + "s", "ok");
    }
    img.files = files; img.env = envs; img.port = expose; img.workdir = workdir; img.user = user;
    if (cmdline) { img.cmd = cmdline; img.cmdText = cmdline.join(" "); }
    if (baseImg.kind === "base" && cmdline) {
      var entry = cmdline.filter(function (p) { return /\.(js|py|mjs)$/.test(p); })[0];
      img.kind = /^(node|python3?|npm|gunicorn|uvicorn|flask)$/.test(cmdline[0]) ? "app" : "base";
      if (img.kind === "app") {
        if (!expose) img.port = cmdline[0] === "node" || cmdline[0] === "npm" ? 3000 : 8000;
        if (entry) {
          var entryPath = entry[0] === "/" ? entry : workdir.replace(/\/$/, "") + "/" + entry;
          var src2 = files[entryPath];
          if (src2 == null) img.missingFile = cmdline[0] === "node" ? "Error: Cannot find module '" + entryPath + "'" : "python3: can't open file '" + entryPath + "': [Errno 2] No such file or directory";
          else {
            var mm = /(?:res\.(?:end|send)|return)\s*\(?\s*['"`]([^'"`]+)['"`]/.exec(src2);
            if (!mm) { var vm2 = /res\.(?:end|send)\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(src2); if (vm2) mm = new RegExp("(?:const|let|var)\\s+" + vm2[1] + "\\s*=\\s*['\"`]([^'\"`]+)['\"`]").exec(src2); }
            img.message = mm ? mm[1] : "Hello from your container!";
            var req = src2.match(/process\.env\.([A-Z_]+)|os\.environ\[['"]([A-Z_]+)['"]\]/g) || [];
            img.requires = req.map(function (x) { return x.replace(/process\.env\.|os\.environ\[['"]|['"]\]/g, ""); }).filter(function (k) { return k !== "PORT" && k !== "DB_HOST" && k !== "DATABASE_URL" && !(k in envs); });
          }
        }
      }
    }
    if (baseImg.kind === "web") img.kind = "web";
    if (tag.name) { img.name = tag.name; img.tag = tag.tag; }
    else { img.name = "<none>"; img.tag = "<none>"; }
    var key = img.name + ":" + img.tag;
    d.images[key] = img;
    ctx.out(" => exporting to image", "dim");
    ctx.out(" => => naming to docker.io/library/" + key, "ok");
    if (!tag.name) ctx.out("Tip: name your image with  -t name:tag  so you can run it easily.", "warn");
    d.w.changed("docker");
  };

  /* ---------------------------------------------------------- compose */
  function composeFile(w) {
    var names = ["docker-compose.yml", "docker-compose.yaml", "compose.yaml", "compose.yml"];
    for (var i = 0; i < names.length; i++) { var t = w.fs.read(w.cwd + "/" + names[i]); if (t != null) return { name: names[i], text: t }; }
    return null;
  }
  sub.compose = function (args, ctx) {
    var w = ctx.world, d = w.docker, op = args.filter(function (a) { return a[0] !== "-"; })[0];
    var cf = composeFile(w);
    if (!cf) { ctx.err("no configuration file provided: not found\n  Hint: create docker-compose.yml in this folder (nano docker-compose.yml)"); return 1; }
    var spec;
    try { spec = DA.yaml(cf.text); } catch (e) { ctx.err("yaml: " + e.message + "\n  Hint: YAML uses spaces (not tabs) and  key: value  with a space after the colon"); return 15; }
    if (!spec || !spec.services) { ctx.err("services must be a mapping\n  Hint: the file needs a top-level  services:  key"); return 15; }
    var project = w.cwd.split("/").pop() || "app", net = project + "_default";
    function cname(s) { return project + "-" + s + "-1"; }
    if (op === "up") {
      d.networks[net] = d.networks[net] || { driver: "bridge" };
      ctx.out("[+] Running " + (Object.keys(spec.services).length + 1) + "/" + (Object.keys(spec.services).length + 1));
      ctx.out(" ✔ Network " + net + "  Created", "ok");
      var order = Object.keys(spec.services), done = {}, sorted = [];
      (function visit(list) { list.forEach(function (s) { if (done[s]) return; done[s] = 1; var dep = spec.services[s] && spec.services[s].depends_on; visit(Array.isArray(dep) ? dep : Object.keys(dep || {})); sorted.push(s); }); })(order);
      var code = 0;
      sorted.forEach(function (s) {
        var sv = spec.services[s] || {}, imgRef = sv.image;
        if (!imgRef && sv.build) {
          var bctx = new DA.Ctx(w, null);
          var bdir = typeof sv.build === "string" ? sv.build : (sv.build.context || ".");
          sub.build(["-t", project + "-" + s + ":latest", bdir], bctx);
          if (bctx.errs.length) { bctx.errs.forEach(function (e) { ctx.lines.push(e); }); code = 1; return; }
          imgRef = project + "-" + s + ":latest";
        }
        if (!imgRef) { ctx.err("service \"" + s + "\" has neither an image nor a build context specified"); code = 1; return; }
        var old = d.find(cname(s));
        if (old) d.containers = d.containers.filter(function (x) { return x !== old; });
        if (!d.has(imgRef) && !d.pull(imgRef, ctx, true)) { code = 1; return; }
        var envArr = [];
        var env = sv.environment || {};
        if (Array.isArray(env)) envArr = env; else Object.keys(env).forEach(function (k) { envArr.push(k + "=" + env[k]); });
        var opts = ["--name", cname(s), "--network", net, "--network-alias", s];
        (sv.ports || []).forEach(function (p) { opts.push("-p", String(p)); });
        envArr.forEach(function (e) { opts.push("-e", e); });
        (sv.volumes || []).forEach(function (v) { opts.push("-v", String(v)); });
        var f = parseRun(opts.concat([imgRef]));
        var c = d.create(d.images[parseRef(imgRef).full], f, ctx);
        if (!c) { code = 1; return; }
        c.compose = project; c.service = s;
        if (!d.start(c, ctx)) { code = 1; return; }
        ctx.out(" ✔ Container " + cname(s) + "  Started", c.state === "running" ? "ok" : "err");
      });
      d.w.changed("docker");
      return code;
    }
    var mine = d.containers.filter(function (c) { return c.compose === project; });
    if (op === "ps") {
      var rows = [["NAME", "IMAGE", "SERVICE", "STATUS", "PORTS"]];
      mine.forEach(function (c) { rows.push([c.name, c.imageRef, c.service, status(c, w), portsStr(c)]); });
      ctx.out(DA.table(rows, 3));
      return 0;
    }
    if (op === "down") {
      mine.forEach(function (c) { ctx.out(" ✔ Container " + c.name + "  Removed", "ok"); });
      d.containers = d.containers.filter(function (c) { return c.compose !== project; });
      delete d.networks[net];
      ctx.out(" ✔ Network " + net + "  Removed", "ok");
      d.w.changed("docker");
      return 0;
    }
    if (op === "logs") {
      var svc = args.filter(function (a) { return a[0] !== "-"; })[1];
      mine.filter(function (c) { return !svc || c.service === svc; }).forEach(function (c) { c.logs.forEach(function (l) { ctx.out([[DA.pad(c.service, 8) + " | ", "info"], [l, /rror/.test(l) ? "err" : ""]]); }); });
      return 0;
    }
    if (op === "restart") { mine.forEach(function (c) { c.logs = []; d.boot(c); }); d.w.changed("docker"); return 0; }
    ctx.err("Usage: docker compose up -d | ps | logs [service] | down | restart");
    return 1;
  };

  cmd("docker", function (args, ctx) {
    var s = args[0];
    if (!s || s === "--help") {
      ctx.out(["Usage:  docker COMMAND", "", "  run       start a new container from an image", "  ps        list containers (-a shows stopped ones too)", "  images    list images", "  pull      download an image", "  build     build an image from a Dockerfile", "  logs      show a container's output", "  exec      run a command inside a running container", "  stop/start/restart/rm   manage containers", "  compose   run multi-container apps from docker-compose.yml"]);
      return 0;
    }
    if (s === "--version" || s === "-v") { ctx.out("Docker version 27.1.1, build 6312585"); return 0; }
    if (s === "container" && args[1] === "run") s = "run";
    if (!sub[s]) { ctx.err("docker: '" + s + "' is not a docker command.\nSee 'docker --help'"); return 1; }
    return sub[s](args.slice(1), ctx);
  }, { help: "containers", group: "Docker" });
  cmd("docker-compose", function (args, ctx) { return sub.compose(args, ctx); }, { hidden: true });
  DA.completers = DA.completers || {};
  DA.completers.docker = function (parts, w) {
    if (parts.length === 2) return Object.keys(sub);
    return w.docker.containers.map(function (c) { return c.name; }).concat(Object.keys(w.docker.images));
  };
})();
