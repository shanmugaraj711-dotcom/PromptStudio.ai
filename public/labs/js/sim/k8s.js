/* Kubernetes: a reconciling cluster. Each tick, controllers move the actual
   state toward the desired state, exactly the idea learners need to "get". */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;

  /* Practice images that exist only in the lab registry. */
  var LAB_IMAGES = {
    "demo/web:1.0": { kind: "web", port: 80, body: "Hello from demo-web v1" },
    "demo/web:2.0": { kind: "web", port: 80, body: "Hello from demo-web v2 (new design!)" },
    "demo/web:2.1": { kind: "crash", log: ["Starting demo-web 2.1", "panic: template file /app/views/home.html not found", "goroutine 1 [running]:"] },
    "demo/api:1.0": { kind: "app", port: 8080, body: '{"service":"orders-api","status":"ok"}', requires: ["DB_HOST"] },
    "demo/api:1.1": { kind: "app", port: 8080, body: '{"service":"orders-api","status":"ok","version":"1.1"}', requires: ["DB_HOST"] },
    "demo/worker:1.0": { kind: "app", port: 0, body: "", requires: [] },
    "demo/hog:1.0": { kind: "app", port: 8080, body: "busy", hog: true }
  };
  DA.k8sLabImages = LAB_IMAGES;

  function K8s(w) {
    this.w = w;
    this.nodes = [
      { name: "cluster-control-plane", role: "control-plane", ready: true, schedulable: false, cpu: 2000, mem: 4096 },
      { name: "cluster-worker", role: "<none>", ready: true, schedulable: true, cpu: 2000, mem: 4096 },
      { name: "cluster-worker2", role: "<none>", ready: true, schedulable: true, cpu: 2000, mem: 4096 }
    ];
    this.namespaces = { "default": 1, "kube-system": 1, "kube-public": 1 };
    this.deployments = {};
    this.pods = [];
    this.services = { "default/kubernetes": { name: "kubernetes", ns: "default", type: "ClusterIP", clusterIP: "10.96.0.1", port: 443, targetPort: 6443, selector: null, system: true } };
    this.configmaps = {};
    this.secrets = {};
    this.hpas = {};
    this.events = [];
    this.loaded = {};
    this.ns = "default";
    this.ipSeq = 10;
    this.available = true;   // labs can switch the cluster off
    this.context = "kind-cluster";
    this.server = "https://127.0.0.1:6443";
  }
  DA.sims.k8s = { create: function (w) { return new K8s(w); } };

  function podSuffix() { var c = "bcdfghjklmnpqrstvwxz2456789", o = ""; for (var i = 0; i < 5; i++) o += c[Math.floor(Math.random() * c.length)]; return o; }
  function hash(s) {
    // Two FNV-1a passes give enough bits for a 10-char Kubernetes-style hash.
    var c = "bcdfghjklmnpqrstvwxz2456789", out = "";
    for (var pass = 0; pass < 2; pass++) {
      var h = 2166136261 ^ (pass * 0x9e3779b9);
      for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
      h = h >>> 0;
      for (var j = 0; j < 5; j++) { out += c[h % c.length]; h = Math.floor(h / c.length); }
    }
    return out;
  }
  function key(ns, name) { return ns + "/" + name; }

  K8s.prototype.event = function (type, reason, obj, msg) {
    this.events.push({ type: type, reason: reason, obj: obj, msg: msg, tick: this.w.ticks });
    if (this.events.length > 200) this.events.shift();
  };
  K8s.prototype.imageInfo = function (ref) {
    var r = DA.parseImageRef(ref);
    if (LAB_IMAGES[r.full]) return LAB_IMAGES[r.full];
    var d = this.w.docker;
    var img = (d && d.registry[r.full]) || (this.loaded[r.full] && d && d.images[r.full]);
    if (!img && d) img = d.catalogImage(r.full);
    if (!img) return null;
    return { kind: img.kind === "base" ? "exit" : img.kind, port: img.port, body: img.message || img.body, files: img.files, root: img.root, requires: img.requires || [], needs: (DA.dockerCatalog[img.name] || {}).needs };
  };
  K8s.prototype.resolveEnv = function (tpl, ns) {
    var env = {}, self = this, err = null;
    (tpl.envFrom || []).forEach(function (ef) {
      var src = ef.configMapRef ? self.configmaps[key(ns, ef.configMapRef.name)] : ef.secretRef ? self.secrets[key(ns, ef.secretRef.name)] : null;
      if (!src) { err = (ef.configMapRef ? "configmap \"" + ef.configMapRef.name : "secret \"" + (ef.secretRef || {}).name) + "\" not found"; return; }
      Object.keys(src.data).forEach(function (k) { env[k] = src.data[k]; });
    });
    (tpl.env || []).forEach(function (e) {
      if (e.value !== undefined) env[e.name] = String(e.value);
      else if (e.valueFrom && e.valueFrom.configMapKeyRef) {
        var cm = self.configmaps[key(ns, e.valueFrom.configMapKeyRef.name)];
        if (!cm) err = "configmap \"" + e.valueFrom.configMapKeyRef.name + "\" not found";
        else if (!(e.valueFrom.configMapKeyRef.key in cm.data)) err = "couldn't find key " + e.valueFrom.configMapKeyRef.key + " in ConfigMap " + ns + "/" + e.valueFrom.configMapKeyRef.name;
        else env[e.name] = cm.data[e.valueFrom.configMapKeyRef.key];
      } else if (e.valueFrom && e.valueFrom.secretKeyRef) {
        var s = self.secrets[key(ns, e.valueFrom.secretKeyRef.name)];
        if (!s) err = "secret \"" + e.valueFrom.secretKeyRef.name + "\" not found";
        else env[e.name] = s.data[e.valueFrom.secretKeyRef.key];
      }
    });
    return { env: env, err: err };
  };
  K8s.prototype.pickNode = function () {
    var self = this, nodes = this.nodes.filter(function (n) { return n.ready && n.schedulable; });
    if (!nodes.length) return null;
    nodes.sort(function (a, b) { return self.podsOn(a.name).length - self.podsOn(b.name).length; });
    return nodes[0].name;
  };
  K8s.prototype.podsOn = function (node) { return this.pods.filter(function (p) { return p.node === node && p.phase !== "Terminating"; }); };
  K8s.prototype.newPod = function (name, ns, tpl, owner, hsh) {
    var p = {
      name: name, ns: ns, owner: owner, hash: hsh, tpl: JSON.parse(JSON.stringify(tpl)), image: tpl.image, phase: "Pending", ready: false, restarts: 0,
      node: null, born: this.w.ticks, since: this.w.ticks, logs: [], ip: "10.244." + (1 + (this.ipSeq % 2)) + "." + (this.ipSeq++), labels: Object.assign({}, tpl.labels || {}), cpu: 0, mem: 0
    };
    this.pods.push(p);
    this.event("Normal", "Scheduled", "pod/" + name, "Successfully assigned " + ns + "/" + name);
    return p;
  };

  /* Advance one pod through its lifecycle. */
  K8s.prototype.stepPod = function (p) {
    var t = this.w.ticks, age = t - p.since;
    if (p.phase === "Terminating") { if (age >= 1) p.gone = true; return; }
    if (p.node) {
      var node = this.nodes.filter(function (n) { return n.name === p.node; })[0];
      if (node && !node.ready && age >= 0) { if (!p.lostSince) p.lostSince = t; if (t - p.lostSince >= 2) { p.phase = "Terminating"; p.since = t; this.event("Warning", "NodeNotReady", "pod/" + p.name, "Node " + p.node + " is not ready; evicting pod"); } return; }
    }
    if (p.phase === "Pending") {
      if (!p.node) { p.node = this.pickNode(); if (!p.node) { p.reason = "Unschedulable"; return; } }
      p.phase = "ContainerCreating"; p.since = t; return;
    }
    var info = this.imageInfo(p.image);
    if (p.phase === "ContainerCreating" || p.phase === "ErrImagePull" || p.phase === "ImagePullBackOff") {
      if (!info) {
        if (p.phase === "ContainerCreating") { p.phase = "ErrImagePull"; p.since = t; this.event("Warning", "Failed", "pod/" + p.name, "Failed to pull image \"" + p.image + "\": not found"); }
        else if (p.phase === "ErrImagePull" && age >= 2) { p.phase = "ImagePullBackOff"; p.since = t; this.event("Warning", "Failed", "pod/" + p.name, "Error: ImagePullBackOff"); }
        else if (p.phase === "ImagePullBackOff" && age >= 4) { p.phase = "ErrImagePull"; p.since = t; }
        return;
      }
      var env = this.resolveEnv(p.tpl, p.ns);
      if (env.err) { p.phase = "CreateContainerConfigError"; p.since = t; p.reason = env.err; this.event("Warning", "Failed", "pod/" + p.name, "Error: " + env.err); return; }
      p.env = env.env;
      this.event("Normal", "Pulled", "pod/" + p.name, "Container image \"" + p.image + "\" already present on machine");
      this.startContainer(p, info);
      return;
    }
    if (p.phase === "CreateContainerConfigError") {
      var env2 = this.resolveEnv(p.tpl, p.ns);
      if (!env2.err && info) { p.env = env2.env; this.startContainer(p, info); }
      return;
    }
    if (p.phase === "Error" || p.phase === "CrashLoopBackOff") {
      var wait = Math.min(6, 1 + p.restarts);
      if (p.phase === "Error" && age >= 1) { p.phase = "CrashLoopBackOff"; p.since = t; this.event("Warning", "BackOff", "pod/" + p.name, "Back-off restarting failed container"); return; }
      if (p.phase === "CrashLoopBackOff" && age >= wait) { p.restarts++; this.startContainer(p, info); }
      return;
    }
    if (p.phase === "Running" && !p.ready && t - p.since >= 1) { p.ready = true; this.w.changed("k8s"); }
    if (p.phase === "Running") {
      var load = (this.w.metrics && this.w.metrics.trafficFor) ? this.w.metrics.trafficFor(p) : 0;
      p.cpu = Math.round((info && info.hog ? 850 : 5) + load + Math.random() * 4);
      p.mem = Math.round((info && info.hog ? 400 : 24) + Math.random() * 6);
    }
  };
  K8s.prototype.startContainer = function (p, info) {
    var t = this.w.ticks, env = p.env || {}, ns = p.ns;
    p.since = t; p.ready = false; p.reason = null;
    if (!info) { p.phase = "ErrImagePull"; return; }
    if (info.kind === "crash") { p.phase = "Error"; p.lastLogs = (info.log || ["fatal error"]).slice(); p.logs = p.lastLogs.slice(); p.exitCode = 2; this.event("Warning", "BackOff", "pod/" + p.name, "Container crashed (exit code 2)"); return; }
    if (info.kind === "exit") { p.phase = "Error"; p.logs = []; p.exitCode = 0; p.reason = "Completed"; return; }
    if (info.needs && !env[info.needs]) { p.phase = "Error"; p.logs = ["Error: Database is uninitialized and superuser password is not specified.", "       You must specify " + info.needs + " to a non-empty value."]; p.exitCode = 1; return; }
    var missing = (info.requires || []).filter(function (k) { return !env[k]; });
    if (missing.length) { p.phase = "Error"; p.logs = ["Starting server...", "Error: environment variable " + missing[0] + " is not set", "    at loadConfig (/app/config.js:12:11)"]; p.exitCode = 1; this.event("Warning", "BackOff", "pod/" + p.name, "Back-off restarting failed container"); return; }
    if (env.DB_HOST) {
      var dbOk = this.serviceByName(env.DB_HOST.split(".")[0], ns) || /\.internal$/.test(env.DB_HOST);
      if (!dbOk) { p.phase = "Error"; p.logs = ["Connecting to " + env.DB_HOST + ":5432 ...", "Error: getaddrinfo ENOTFOUND " + env.DB_HOST]; p.exitCode = 1; return; }
    }
    p.phase = "Running";
    p.logs = (info.kind === "web" ? ["/docker-entrypoint.sh: Configuration complete; ready for start up", "start worker processes"] : ["Server listening on port " + (info.port || 8080)]);
    if (env.DB_HOST) p.logs.unshift("Connected to database at " + env.DB_HOST);
    this.event("Normal", "Started", "pod/" + p.name, "Started container " + (p.tpl.containerName || "app"));
  };
  K8s.prototype.serviceByName = function (name, ns) { return this.services[key(ns || "default", name)] || null; };

  K8s.prototype.tick = function () {
    var self = this, before = JSON.stringify(this.pods.map(function (p) { return [p.name, p.phase, p.ready, p.restarts]; }));
    this.pods.forEach(function (p) { self.stepPod(p); });
    this.pods = this.pods.filter(function (p) { return !p.gone; });
    Object.keys(this.hpas).forEach(function (k) { self.stepHpa(self.hpas[k]); });
    Object.keys(this.deployments).forEach(function (k) { self.reconcile(self.deployments[k]); });
    var after = JSON.stringify(this.pods.map(function (p) { return [p.name, p.phase, p.ready, p.restarts]; }));
    if (before !== after) this.w.changed("k8s");
  };
  K8s.prototype.tplHash = function (d) { return hash(JSON.stringify([d.tpl.image, d.tpl.env || [], d.tpl.envFrom || [], d.restartedAt || 0])).slice(0, 10); };
  K8s.prototype.owned = function (d) { var k = key(d.ns, d.name); return this.pods.filter(function (p) { return p.owner === k && p.phase !== "Terminating"; }); };
  K8s.prototype.reconcile = function (d) {
    var h = this.tplHash(d), owned = this.owned(d), self = this;
    var fresh = owned.filter(function (p) { return p.hash === h; }), old = owned.filter(function (p) { return p.hash !== h; });
    var surge = Math.max(1, Math.ceil(d.replicas * 0.25));
    var toCreate = Math.min(d.replicas - fresh.length, d.replicas + (old.length ? surge : 0) - owned.length);
    for (var i = 0; i < toCreate; i++) this.newPod(d.name + "-" + h + "-" + podSuffix(), d.ns, Object.assign({ labels: d.labels }, d.tpl), key(d.ns, d.name), h);
    var readyFresh = fresh.filter(function (p) { return p.phase === "Running" && p.ready; }).length;
    if (old.length) {
      var removable = Math.min(old.length, readyFresh + old.length - Math.max(0, d.replicas - Math.max(1, Math.floor(d.replicas * 0.25))));
      // kill broken old pods first, then oldest
      old.sort(function (a, b) { return (a.phase === "Running" ? 1 : 0) - (b.phase === "Running" ? 1 : 0) || a.born - b.born; });
      for (var j = 0; j < removable && j < old.length; j++) this.terminate(old[j]);
    } else if (fresh.length > d.replicas) {
      fresh.sort(function (a, b) { return (a.phase === "Running" ? 1 : 0) - (b.phase === "Running" ? 1 : 0) || b.born - a.born; });
      for (var k = 0; k < fresh.length - d.replicas; k++) this.terminate(fresh[k]);
    }
    void self;
  };
  K8s.prototype.terminate = function (p) { if (p.phase !== "Terminating") { p.phase = "Terminating"; p.ready = false; p.since = this.w.ticks; this.event("Normal", "Killing", "pod/" + p.name, "Stopping container"); } };
  K8s.prototype.stepHpa = function (h) {
    var d = this.deployments[h.target];
    if (!d) return;
    var pods = this.owned(d).filter(function (p) { return p.phase === "Running"; });
    if (!pods.length) return;
    var req = d.tpl.cpuRequest || 100;
    var avg = pods.reduce(function (a, p) { return a + p.cpu; }, 0) / pods.length / req * 100;
    h.current = Math.round(avg);
    var desired = Math.min(h.max, Math.max(h.min, Math.ceil(pods.length * avg / h.targetPct)));
    if (desired !== d.replicas && (this.w.ticks - (h.lastScale || -99)) >= 3) {
      this.event("Normal", "SuccessfulRescale", "hpa/" + h.name, "New size: " + desired + "; reason: cpu resource utilization above target");
      d.replicas = desired; h.lastScale = this.w.ticks;
    }
  };

  /* Status helpers */
  K8s.prototype.podStatus = function (p) {
    if (p.phase === "Running") return p.ready ? "Running" : "Running";
    if (p.phase === "Error" && p.reason === "Completed") return "Completed";
    return p.phase;
  };
  K8s.prototype.readyCount = function (d) { return this.owned(d).filter(function (p) { return p.phase === "Running" && p.ready; }).length; };
  K8s.prototype.upToDate = function (d) { var h = this.tplHash(d); return this.owned(d).filter(function (p) { return p.hash === h; }).length; };
  K8s.prototype.endpoints = function (s) {
    if (!s.selector) return [];
    return this.pods.filter(function (p) {
      return p.ns === s.ns && p.phase === "Running" && p.ready && Object.keys(s.selector).every(function (k) { return p.labels[k] === s.selector[k]; });
    });
  };
  K8s.prototype.rolloutDone = function (d) {
    var h = this.tplHash(d), owned = this.owned(d);
    return owned.length === d.replicas && owned.every(function (p) { return p.hash === h && p.phase === "Running" && p.ready; }) && !this.pods.some(function (p) { return p.owner === key(d.ns, d.name) && p.phase === "Terminating"; });
  };
  /* Serve an HTTP request from a pod. */
  K8s.prototype.servePod = function (p, port, req) {
    var info = this.imageInfo(p.image);
    if (!info || p.phase !== "Running") return { status: 502, body: "" };
    if (info.kind === "web") {
      if (info.files && info.root) {
        var path = req.path === "/" ? "/index.html" : req.path;
        var b = info.files[info.root + path];
        if (b != null) return { status: 200, body: b, type: "text/html" };
      }
      return { status: 200, body: "<h1>" + (info.body || "Welcome to nginx!") + "</h1>\n<p>served by pod " + p.name + "</p>", type: "text/html" };
    }
    if (req.path === "/health" || req.path === "/healthz") return { status: 200, body: '{"status":"ok"}' };
    return { status: 200, body: (info.body || "OK") + "\n(served by pod " + p.name + ")" };
  };

  /* ------------------------------------------------------------ apply */
  K8s.prototype.applyObj = function (o, ctx, nsFlag) {
    if (!o || typeof o !== "object") return;
    var kind = o.kind, meta = o.metadata || {}, name = meta.name, ns = meta.namespace || nsFlag || this.ns;
    if (!kind) { ctx.err("error: error validating data: kind not set\n  Hint: every manifest needs  apiVersion:, kind:, metadata: and spec:"); return false; }
    if (!name) { ctx.err("error: error validating data: metadata.name is required\n  Hint: add  metadata:\\n  name: my-app"); return false; }
    var api = { Deployment: "apps/v1", Service: "v1", ConfigMap: "v1", Secret: "v1", Namespace: "v1", Pod: "v1", HorizontalPodAutoscaler: "autoscaling/v2" };
    if (!api[kind]) { ctx.err("error: resource mapping not found for name: \"" + name + "\" namespace: \"\" from \"manifest\": no matches for kind \"" + kind + "\" in version \"" + (o.apiVersion || "") + "\"\n  Hint: check the spelling of kind (it is case-sensitive)"); return false; }
    if (o.apiVersion !== api[kind] && !(kind === "HorizontalPodAutoscaler" && /^autoscaling\//.test(o.apiVersion))) { ctx.err("error: resource mapping not found for name: \"" + name + "\": no matches for kind \"" + kind + "\" in version \"" + o.apiVersion + "\"\n  Hint: a " + kind + " uses  apiVersion: " + api[kind]); return false; }
    if (kind !== "Namespace" && !this.namespaces[ns]) { ctx.err("Error from server (NotFound): namespaces \"" + ns + "\" not found\n  Hint: kubectl create namespace " + ns); return false; }
    var lower = kind === "HorizontalPodAutoscaler" ? "horizontalpodautoscaler.autoscaling" : kind === "Deployment" ? "deployment.apps" : kind.toLowerCase();
    var verb;
    if (kind === "Namespace") { verb = this.namespaces[name] ? "unchanged" : "created"; this.namespaces[name] = 1; }
    else if (kind === "ConfigMap" || kind === "Secret") {
      var store = kind === "ConfigMap" ? this.configmaps : this.secrets, data = {};
      Object.keys(o.data || {}).forEach(function (k) { var v = String(o.data[k]); data[k] = kind === "Secret" ? safeB64(v) : v; });
      Object.keys(o.stringData || {}).forEach(function (k) { data[k] = String(o.stringData[k]); });
      var prevS = store[key(ns, name)];
      verb = !prevS ? "created" : JSON.stringify(prevS.data) === JSON.stringify(data) ? "unchanged" : "configured";
      store[key(ns, name)] = { name: name, ns: ns, data: data, created: this.w.ticks };
    } else if (kind === "Deployment") {
      var spec = o.spec || {}, tmpl = spec.template || {}, tl = (tmpl.metadata || {}).labels || {}, sel = (spec.selector || {}).matchLabels;
      if (!sel) { ctx.err("The Deployment \"" + name + "\" is invalid: spec.selector: Required value\n  Hint: add  selector:\\n    matchLabels:\\n      app: " + name); return false; }
      var mismatch = Object.keys(sel).filter(function (k) { return tl[k] !== sel[k]; });
      if (mismatch.length) { ctx.err("The Deployment \"" + name + "\" is invalid: spec.template.metadata.labels: Invalid value: " + JSON.stringify(tl) + ": `selector` does not match template `labels`\n  Hint: the labels under template.metadata.labels must include every label in selector.matchLabels"); return false; }
      var cs = ((tmpl.spec || {}).containers || []);
      if (!cs.length) { ctx.err("The Deployment \"" + name + "\" is invalid: spec.template.spec.containers: Required value"); return false; }
      var c = cs[0];
      if (!c.image) { ctx.err("The Deployment \"" + name + "\" is invalid: spec.template.spec.containers[0].image: Required value"); return false; }
      var tpl = {
        containerName: c.name || name, image: String(c.image), port: c.ports && c.ports[0] ? c.ports[0].containerPort : null,
        env: (c.env || []).map(function (e) { return { name: e.name, value: e.value, valueFrom: e.valueFrom }; }), envFrom: c.envFrom || [],
        cpuRequest: c.resources && c.resources.requests && c.resources.requests.cpu ? parseCpu(c.resources.requests.cpu) : null,
        limits: c.resources && c.resources.limits || null, probes: !!(c.readinessProbe || c.livenessProbe)
      };
      var dk = key(ns, name), prev = this.deployments[dk];
      if (prev) {
        var changed = JSON.stringify([prev.tpl, prev.replicas]) !== JSON.stringify([tpl, spec.replicas == null ? 1 : +spec.replicas]);
        if (JSON.stringify(prev.tpl) !== JSON.stringify(tpl)) this.recordRevision(prev, tpl);
        prev.tpl = tpl; prev.replicas = spec.replicas == null ? 1 : +spec.replicas; prev.labels = tl; prev.selector = sel;
        verb = changed ? "configured" : "unchanged";
      } else {
        this.deployments[dk] = { name: name, ns: ns, replicas: spec.replicas == null ? 1 : +spec.replicas, tpl: tpl, labels: tl, selector: sel, revision: 1, history: [{ rev: 1, tpl: JSON.parse(JSON.stringify(tpl)), cause: "<none>" }], created: this.w.ticks };
        verb = "created";
      }
    } else if (kind === "Service") {
      var ss = o.spec || {}, p0 = (ss.ports || [])[0] || {};
      if (!ss.ports || !ss.ports.length) { ctx.err("The Service \"" + name + "\" is invalid: spec.ports: Required value"); return false; }
      var sk = key(ns, name), prevSvc = this.services[sk];
      var svc = { name: name, ns: ns, type: ss.type || "ClusterIP", selector: ss.selector || null, port: +p0.port, targetPort: p0.targetPort != null ? +p0.targetPort || p0.targetPort : +p0.port, nodePort: p0.nodePort || (ss.type === "NodePort" || ss.type === "LoadBalancer" ? 30000 + Math.floor(Math.random() * 2767) : null), clusterIP: prevSvc ? prevSvc.clusterIP : "10.96." + Math.floor(Math.random() * 200 + 10) + "." + Math.floor(Math.random() * 250 + 2), created: prevSvc ? prevSvc.created : this.w.ticks };
      verb = !prevSvc ? "created" : JSON.stringify([prevSvc.selector, prevSvc.port, prevSvc.targetPort, prevSvc.type]) === JSON.stringify([svc.selector, svc.port, svc.targetPort, svc.type]) ? "unchanged" : "configured";
      this.services[sk] = svc;
    } else if (kind === "Pod") {
      var pc = ((o.spec || {}).containers || [])[0];
      if (!pc) { ctx.err("The Pod \"" + name + "\" is invalid: spec.containers: Required value"); return false; }
      if (this.pods.some(function (p) { return p.name === name && p.ns === ns; })) verb = "unchanged";
      else { this.newPod(name, ns, { containerName: pc.name, image: pc.image, env: pc.env || [], envFrom: pc.envFrom || [], labels: meta.labels || {} }, null, "pod"); verb = "created"; }
    } else if (kind === "HorizontalPodAutoscaler") {
      var hs = o.spec || {}, tgt = (hs.scaleTargetRef || {}).name;
      var metric = (hs.metrics || [])[0], util = metric && metric.resource && metric.resource.target ? metric.resource.target.averageUtilization : hs.targetCPUUtilizationPercentage || 80;
      this.hpas[key(ns, name)] = { name: name, ns: ns, target: key(ns, tgt), min: hs.minReplicas || 1, max: hs.maxReplicas || 5, targetPct: util };
      verb = "created";
    }
    ctx.out(lower + "/" + name + " " + verb);
    this.w.changed("k8s");
    return true;
  };
  function parseCpu(v) { v = String(v); return /m$/.test(v) ? parseInt(v, 10) : Math.round(parseFloat(v) * 1000); }
  function safeB64(v) { try { return typeof atob === "function" ? atob(v) : Buffer.from(v, "base64").toString(); } catch (e) { return v; } }
  K8s.prototype.recordRevision = function (d, tpl, cause) {
    d.revision += 1;
    d.history.push({ rev: d.revision, tpl: JSON.parse(JSON.stringify(tpl)), cause: cause || "<none>" });
    if (d.history.length > 10) d.history.shift();
  };

  /* ------------------------------------------------------------ kubectl */
  var ALIAS = { po: "pods", pod: "pods", pods: "pods", deploy: "deployments", deployment: "deployments", deployments: "deployments", "deployments.apps": "deployments",
    svc: "services", service: "services", services: "services", no: "nodes", node: "nodes", nodes: "nodes", ns: "namespaces", namespace: "namespaces", namespaces: "namespaces",
    cm: "configmaps", configmap: "configmaps", configmaps: "configmaps", secret: "secrets", secrets: "secrets", ev: "events", event: "events", events: "events",
    rs: "replicasets", replicaset: "replicasets", replicasets: "replicasets", all: "all", hpa: "hpa", horizontalpodautoscaler: "hpa", ep: "endpoints", endpoints: "endpoints" };
  function splitRes(a) { if (!a) return [null, null]; var s = a.split("/"); return [ALIAS[s[0].toLowerCase()] || null, s[1] || null, s[0]]; }
  function age(k, t) { return DA.ago(k.w.ticks - t + 5); }

  function getRows(k, res, name, ns, f) {
    var wide = f.get("-o", "--output") === "wide", allNs = f.has("-A", "--all-namespaces"), sel = f.get("-l", "--selector");
    function inNs(o) { return allNs || o.ns === ns; }
    function selOk(labels) {
      if (!sel) return true;
      return sel.split(",").every(function (kv) { var p = kv.split("="); return labels && labels[p[0]] === p[1]; });
    }
    var rows = [], pre = allNs ? ["NAMESPACE"] : [];
    if (res === "pods") {
      rows.push(pre.concat(["NAME", "READY", "STATUS", "RESTARTS", "AGE"]).concat(wide ? ["IP", "NODE"] : []));
      k.pods.filter(inNs).filter(function (p) { return (!name || p.name === name) && selOk(p.labels); }).forEach(function (p) {
        rows.push((allNs ? [p.ns] : []).concat([p.name, (p.phase === "Running" && p.ready ? 1 : 0) + "/1", k.podStatus(p), p.restarts + (p.restarts ? " (" + DA.ago(k.w.ticks - p.since + 3) + " ago)" : ""), age(k, p.born)]).concat(wide ? [p.node ? p.ip : "<none>", p.node || "<none>"] : []));
      });
      if (allNs) [["coredns-7db6d8ff4d-4lq2z", "kube-system"], ["etcd-cluster-control-plane", "kube-system"], ["kube-apiserver-cluster-control-plane", "kube-system"], ["kube-scheduler-cluster-control-plane", "kube-system"]].forEach(function (s) { rows.push([s[1], s[0], "1/1", "Running", "0", "3d"].concat(wide ? ["172.18.0.2", "cluster-control-plane"] : [])); });
    } else if (res === "deployments") {
      rows.push(pre.concat(["NAME", "READY", "UP-TO-DATE", "AVAILABLE", "AGE"]).concat(wide ? ["CONTAINERS", "IMAGES"] : []));
      Object.keys(k.deployments).map(function (x) { return k.deployments[x]; }).filter(inNs).filter(function (d) { return (!name || d.name === name) && selOk(d.labels); }).forEach(function (d) {
        var r = k.readyCount(d);
        rows.push((allNs ? [d.ns] : []).concat([d.name, r + "/" + d.replicas, k.upToDate(d), r, age(k, d.created)]).concat(wide ? [d.tpl.containerName, d.tpl.image] : []));
      });
    } else if (res === "replicasets") {
      rows.push(["NAME", "DESIRED", "CURRENT", "READY", "AGE"]);
      Object.keys(k.deployments).map(function (x) { return k.deployments[x]; }).filter(inNs).forEach(function (d) {
        var h = k.tplHash(d), hashes = {};
        k.pods.filter(function (p) { return p.owner === key(d.ns, d.name); }).forEach(function (p) { hashes[p.hash] = 1; });
        hashes[h] = 1;
        Object.keys(hashes).forEach(function (hh) {
          var ps = k.owned(d).filter(function (p) { return p.hash === hh; });
          rows.push([d.name + "-" + hh, hh === h ? d.replicas : 0, ps.length, ps.filter(function (p) { return p.ready; }).length, age(k, d.created)]);
        });
      });
    } else if (res === "services") {
      rows.push(pre.concat(["NAME", "TYPE", "CLUSTER-IP", "EXTERNAL-IP", "PORT(S)", "AGE"]).concat(wide ? ["SELECTOR"] : []));
      Object.keys(k.services).map(function (x) { return k.services[x]; }).filter(inNs).filter(function (s) { return !name || s.name === name; }).forEach(function (s) {
        rows.push((allNs ? [s.ns] : []).concat([s.name, s.type, s.clusterIP, s.type === "LoadBalancer" ? "<pending>" : "<none>", s.port + (s.nodePort ? ":" + s.nodePort : "") + "/TCP", s.system ? "3d" : age(k, s.created)]).concat(wide ? [s.selector ? Object.keys(s.selector).map(function (x) { return x + "=" + s.selector[x]; }).join(",") : "<none>"] : []));
      });
    } else if (res === "endpoints") {
      rows.push(["NAME", "ENDPOINTS", "AGE"]);
      Object.keys(k.services).map(function (x) { return k.services[x]; }).filter(inNs).filter(function (s) { return !name || s.name === name; }).forEach(function (s) {
        var eps = s.system ? ["172.18.0.2:6443"] : k.endpoints(s).map(function (p) { return p.ip + ":" + s.targetPort; });
        rows.push([s.name, eps.length ? eps.slice(0, 3).join(",") + (eps.length > 3 ? " + " + (eps.length - 3) + " more..." : "") : "<none>", "1m"]);
      });
    } else if (res === "nodes") {
      rows.push(["NAME", "STATUS", "ROLES", "AGE", "VERSION"].concat(wide ? ["INTERNAL-IP"] : []));
      k.nodes.filter(function (n) { return !name || n.name === name; }).forEach(function (n, i) { rows.push([n.name, (n.ready ? "Ready" : "NotReady") + (n.role !== "control-plane" && !n.schedulable ? ",SchedulingDisabled" : ""), n.role, "3d", "v1.30.0"].concat(wide ? ["172.18.0." + (i + 2)] : [])); });
    } else if (res === "namespaces") {
      rows.push(["NAME", "STATUS", "AGE"]);
      Object.keys(k.namespaces).sort().forEach(function (n) { rows.push([n, "Active", n.indexOf("kube") === 0 || n === "default" ? "3d" : "1m"]); });
    } else if (res === "configmaps" || res === "secrets") {
      var store = res === "configmaps" ? k.configmaps : k.secrets;
      rows.push(res === "secrets" ? ["NAME", "TYPE", "DATA", "AGE"] : ["NAME", "DATA", "AGE"]);
      Object.keys(store).map(function (x) { return store[x]; }).filter(inNs).filter(function (c) { return !name || c.name === name; }).forEach(function (c) {
        rows.push(res === "secrets" ? [c.name, "Opaque", Object.keys(c.data).length, age(k, c.created)] : [c.name, Object.keys(c.data).length, age(k, c.created)]);
      });
    } else if (res === "hpa") {
      rows.push(["NAME", "REFERENCE", "TARGETS", "MINPODS", "MAXPODS", "REPLICAS", "AGE"]);
      Object.keys(k.hpas).map(function (x) { return k.hpas[x]; }).filter(inNs).forEach(function (h) {
        var d = k.deployments[h.target];
        rows.push([h.name, "Deployment/" + h.target.split("/")[1], "cpu: " + (h.current != null ? h.current + "%" : "<unknown>") + "/" + h.targetPct + "%", h.min, h.max, d ? d.replicas : 0, "1m"]);
      });
    } else if (res === "events") {
      rows.push(["LAST SEEN", "TYPE", "REASON", "OBJECT", "MESSAGE"]);
      k.events.slice(-25).forEach(function (e) { rows.push([DA.ago(k.w.ticks - e.tick + 1), e.type, e.reason, e.obj, e.msg]); });
    }
    return rows;
  }

  function colorRow(l, i) {
    if (i === 0) return [[l, "b"]];
    if (/CrashLoopBackOff|ImagePullBackOff|ErrImagePull|Error|CreateContainerConfigError|NotReady|Warning/.test(l)) return [[l, "err"]];
    if (/Pending|ContainerCreating|Terminating|SchedulingDisabled/.test(l)) return [[l, "warn"]];
    return [[l, ""]];
  }

  var sub = {};
  sub.get = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-n", "--namespace", "-o", "--output", "-l", "--selector"] }), ns = f.get("-n", "--namespace") || k.ns;
    var parts = f._;
    if (!parts.length) { ctx.err("You must specify the type of resource to get. Use \"kubectl api-resources\" for a complete list of supported resources.\n  Examples: kubectl get pods   kubectl get deployments   kubectl get services"); return 1; }
    var types = parts[0].split(","), name = parts[1], out = f.get("-o", "--output");
    var sr = splitRes(parts[0]);
    if (sr[1]) { types = [parts[0].split("/")[0]]; name = sr[1]; }
    if (f.has("-w", "--watch")) ctx.out("(watch mode: on a real cluster this keeps printing changes — here, watch the Cluster panel update live)", "dim");
    if (ns !== "default" && !k.namespaces[ns]) { ctx.out("No resources found in " + ns + " namespace."); return 0; }
    if (types[0] === "all") types = ["pods", "services", "deployments", "replicasets"];
    var code = 0;
    types.forEach(function (t, ti) {
      var res = ALIAS[t.toLowerCase()];
      if (!res) { ctx.err("error: the server doesn't have a resource type \"" + t + "\""); code = 1; return; }
      if (out === "yaml" || out === "json") { code = printObj(k, res, name, ns, out, ctx); return; }
      if (out === "name") { getRows(k, res, name, ns, f).slice(1).forEach(function (r) { ctx.out(res.replace(/s$/, "") + "/" + r[0]); }); return; }
      if (out && /^jsonpath=/.test(out)) { code = jsonPath(k, res, name, ns, out.slice(9), ctx); return; }
      var rows = getRows(k, res, name, ns, f);
      if (rows.length === 1) {
        if (name) { ctx.err("Error from server (NotFound): " + res + " \"" + name + "\" not found"); code = 1; }
        else if (res !== "events") ctx.out("No resources found in " + ns + " namespace.");
        else ctx.out("No events found in " + ns + " namespace.");
        return;
      }
      if (types.length > 1) { if (ti) ctx.out(""); rows[0] = rows[0].map(function (h, i) { return i === 0 ? h : h; }); rows = rows.map(function (r, i) { if (i === 0) return r; var c = r.slice(); c[0] = res.replace(/s$/, "").replace("deployment", "deployment.apps").replace("replicaset", "replicaset.apps") + "/" + c[0]; return c; }); }
      ctx.out(DA.table(rows, 3).map(colorRow));
    });
    return code;
  };
  function findPod(k, name, ns) { return k.pods.filter(function (p) { return p.name === name && p.ns === ns; })[0] || k.pods.filter(function (p) { return p.ns === ns && p.name.indexOf(name) === 0; })[0]; }
  function podYaml(k, p) {
    return { apiVersion: "v1", kind: "Pod", metadata: { name: p.name, namespace: p.ns, labels: p.labels }, spec: { containers: [{ name: p.tpl.containerName || "app", image: p.image, env: Object.keys(p.env || {}).map(function (e) { return { name: e, value: p.env[e] }; }) }], nodeName: p.node || "" }, status: { phase: p.phase === "Running" ? "Running" : "Pending", podIP: p.ip } };
  }
  function deployYaml(d) {
    var c = { name: d.tpl.containerName, image: d.tpl.image };
    if (d.tpl.port) c.ports = [{ containerPort: d.tpl.port }];
    if (d.tpl.env && d.tpl.env.length) c.env = d.tpl.env.map(function (e) { var o = { name: e.name }; if (e.value !== undefined) o.value = e.value; if (e.valueFrom) o.valueFrom = e.valueFrom; return o; });
    return { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: d.name, namespace: d.ns, labels: d.labels }, spec: { replicas: d.replicas, selector: { matchLabels: d.selector }, template: { metadata: { labels: d.labels }, spec: { containers: [c] } } } };
  }
  function printObj(k, res, name, ns, fmt, ctx) {
    var obj;
    if (res === "pods") { var p = findPod(k, name || "", ns); if (!p && name) { ctx.err("Error from server (NotFound): pods \"" + name + "\" not found"); return 1; } obj = p ? podYaml(k, p) : { kind: "List", items: k.pods.filter(function (x) { return x.ns === ns; }).map(function (x) { return podYaml(k, x); }) }; }
    else if (res === "deployments") { var d = k.deployments[key(ns, name)]; if (!d) { ctx.err("Error from server (NotFound): deployments.apps \"" + name + "\" not found"); return 1; } obj = deployYaml(d); }
    else if (res === "services") { var s = k.services[key(ns, name)]; if (!s) { ctx.err("Error from server (NotFound): services \"" + name + "\" not found"); return 1; } obj = { apiVersion: "v1", kind: "Service", metadata: { name: s.name, namespace: s.ns }, spec: { type: s.type, selector: s.selector, clusterIP: s.clusterIP, ports: [{ port: s.port, targetPort: s.targetPort, protocol: "TCP" }] } }; }
    else if (res === "configmaps") { var c = k.configmaps[key(ns, name)]; if (!c) { ctx.err("Error from server (NotFound): configmaps \"" + name + "\" not found"); return 1; } obj = { apiVersion: "v1", kind: "ConfigMap", metadata: { name: c.name, namespace: c.ns }, data: c.data }; }
    else if (res === "secrets") { var sc = k.secrets[key(ns, name)]; if (!sc) { ctx.err("Error from server (NotFound): secrets \"" + name + "\" not found"); return 1; } var enc = {}; Object.keys(sc.data).forEach(function (x) { enc[x] = typeof btoa === "function" ? btoa(sc.data[x]) : Buffer.from(sc.data[x]).toString("base64"); }); obj = { apiVersion: "v1", kind: "Secret", metadata: { name: sc.name, namespace: sc.ns }, type: "Opaque", data: enc }; }
    else { ctx.err("error: -o " + fmt + " is supported here for pods, deployments, services, configmaps and secrets"); return 1; }
    ctx.out(fmt === "json" ? JSON.stringify(obj, null, 2) : DA.toYaml(obj));
    return 0;
  }
  function jsonPath(k, res, name, ns, expr, ctx) {
    expr = expr.replace(/^'|'$/g, "").replace(/^\{|\}$/g, "");
    if (res === "secrets" && name) { var s = k.secrets[key(ns, name)]; var m = /\.data\.(\w+)/.exec(expr); if (s && m) { var v = s.data[m[1]]; ctx.out(typeof btoa === "function" ? btoa(v) : Buffer.from(v).toString("base64")); return 0; } }
    if (res === "pods" && /\.items\[\*\]\.metadata\.name/.test(expr)) { ctx.out(k.pods.filter(function (p) { return p.ns === ns; }).map(function (p) { return p.name; }).join(" ")); return 0; }
    if (res === "deployments" && name && /image/.test(expr)) { var d = k.deployments[key(ns, name)]; if (d) { ctx.out(d.tpl.image); return 0; } }
    ctx.err("error: this practice cluster supports a few jsonpath queries (secret data, pod names, deployment image)");
    return 1;
  }

  sub.describe = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-n", "--namespace"] }), ns = f.get("-n", "--namespace") || k.ns, sr = splitRes(f._[0]), res = sr[0], name = sr[1] || f._[1];
    if (!res) { ctx.err("error: the server doesn't have a resource type \"" + (f._[0] || "") + "\"\n  Example: kubectl describe pod <pod-name>"); return 1; }
    if (!name) { ctx.err("error: you must specify the name of the " + res.replace(/s$/, "") + "\n  Hint: list names first:  kubectl get " + res); return 1; }
    if (res === "pods") {
      var p = findPod(k, name, ns);
      if (!p) { ctx.err("Error from server (NotFound): pods \"" + name + "\" not found\n  Hint: pod names change. Copy the exact name from  kubectl get pods"); return 1; }
      var st = k.podStatus(p);
      ctx.out(["Name:             " + p.name, "Namespace:        " + p.ns, "Node:             " + (p.node || "<none>"), "Labels:           " + Object.keys(p.labels).map(function (x) { return x + "=" + p.labels[x]; }).join(","), "Status:           " + (p.phase === "Running" || p.phase === "CrashLoopBackOff" || p.phase === "Error" ? "Running" : p.phase === "Terminating" ? "Terminating" : "Pending"), "IP:               " + (p.node ? p.ip : ""), "Containers:", "  " + (p.tpl.containerName || "app") + ":", "    Image:          " + p.image]);
      var stateLine = p.phase === "Running" ? ["    State:          Running", "ok"] : /Crash|Error/.test(p.phase) ? ["    State:          Waiting\n      Reason:       " + (st === "Completed" ? "CrashLoopBackOff" : st) + "\n    Last State:     Terminated\n      Reason:       " + (p.reason === "Completed" ? "Completed" : "Error") + "\n      Exit Code:    " + (p.exitCode != null ? p.exitCode : 1), "err"] : ["    State:          Waiting\n      Reason:       " + st + (p.reason && p.phase === "CreateContainerConfigError" ? "\n      Message:      " + p.reason : ""), /Pull|Config/.test(p.phase) ? "err" : "warn"];
      ctx.out(stateLine[0], stateLine[1]);
      ctx.out("    Ready:          " + (p.ready ? "True" : "False"));
      ctx.out("    Restart Count:  " + p.restarts);
      var envKeys = Object.keys(p.env || {});
      if (envKeys.length || (p.tpl.env || []).length) {
        ctx.out("    Environment:");
        (p.tpl.env || []).forEach(function (e) { ctx.out("      " + e.name + ":  " + (e.value !== undefined ? e.value : e.valueFrom && e.valueFrom.configMapKeyRef ? "<set to the key '" + e.valueFrom.configMapKeyRef.key + "' of config map '" + e.valueFrom.configMapKeyRef.name + "'>" : e.valueFrom && e.valueFrom.secretKeyRef ? "<set to the key '" + e.valueFrom.secretKeyRef.key + "' in secret '" + e.valueFrom.secretKeyRef.name + "'>" : "")); });
      } else ctx.out("    Environment:    <none>");
      ctx.out("Events:");
      var evs = k.events.filter(function (e) { return e.obj === "pod/" + p.name; }).slice(-8);
      if (!evs.length) ctx.out("  <none>");
      else ctx.out(DA.table([["  Type", "Reason", "Age", "Message"]].concat(evs.map(function (e) { return ["  " + e.type, e.reason, DA.ago(k.w.ticks - e.tick + 1), e.msg]; })), 3).map(colorRow));
      return 0;
    }
    if (res === "deployments") {
      var d = k.deployments[key(ns, name)];
      if (!d) { ctx.err("Error from server (NotFound): deployments.apps \"" + name + "\" not found"); return 1; }
      var r = k.readyCount(d);
      ctx.out(["Name:                   " + d.name, "Namespace:              " + d.ns, "Selector:               " + Object.keys(d.selector).map(function (x) { return x + "=" + d.selector[x]; }).join(","), "Replicas:               " + d.replicas + " desired | " + k.upToDate(d) + " updated | " + k.owned(d).length + " total | " + r + " available | " + (d.replicas - r) + " unavailable", "StrategyType:           RollingUpdate", "RollingUpdateStrategy:  25% max unavailable, 25% max surge", "Pod Template:", "  Containers:", "   " + d.tpl.containerName + ":", "    Image:      " + d.tpl.image, "    Port:       " + (d.tpl.port ? d.tpl.port + "/TCP" : "<none>")]);
      ctx.out("    Environment:" + ((d.tpl.env || []).length ? "" : " <none>"));
      (d.tpl.env || []).forEach(function (e) { ctx.out("      " + e.name + ":  " + (e.value !== undefined ? e.value : "<from config>")); });
      ctx.out("Conditions:\n  Type           Status\n  Available      " + (r >= Math.max(1, d.replicas - Math.floor(d.replicas / 4)) ? "True" : "False") + "\n  Progressing    True");
      return 0;
    }
    if (res === "services") {
      var s = k.services[key(ns, name)];
      if (!s) { ctx.err("Error from server (NotFound): services \"" + name + "\" not found"); return 1; }
      var eps = k.endpoints(s);
      ctx.out(["Name:              " + s.name, "Namespace:         " + s.ns, "Selector:          " + (s.selector ? Object.keys(s.selector).map(function (x) { return x + "=" + s.selector[x]; }).join(",") : "<none>"), "Type:              " + s.type, "IP:                " + s.clusterIP, "Port:              <unset>  " + s.port + "/TCP", "TargetPort:        " + s.targetPort + "/TCP" + (s.nodePort ? "\nNodePort:          <unset>  " + s.nodePort + "/TCP" : "")]);
      ctx.out("Endpoints:         " + (eps.length ? eps.map(function (p) { return p.ip + ":" + s.targetPort; }).join(",") : "<none>"), eps.length ? "ok" : "err");
      if (!eps.length && !s.system) ctx.out("  (No endpoints: no Running+Ready pod has labels matching the Selector above.)", "warn");
      return 0;
    }
    if (res === "nodes") {
      var n = k.nodes.filter(function (x) { return x.name === name; })[0];
      if (!n) { ctx.err("Error from server (NotFound): nodes \"" + name + "\" not found"); return 1; }
      var pods = k.podsOn(n.name);
      ctx.out(["Name:               " + n.name, "Roles:              " + n.role, "Unschedulable:      " + (!n.schedulable), "Conditions:", "  Ready            " + (n.ready ? "True    KubeletReady" : "Unknown NodeStatusUnknown  Kubelet stopped posting node status."), "Capacity:", "  cpu:     2", "  memory:  4Gi", "Non-terminated Pods:  (" + pods.length + " in total)"]);
      pods.forEach(function (p) { ctx.out("  " + DA.pad(p.ns, 12) + p.name); });
      return 0;
    }
    ctx.err("describe is supported here for pods, deployments, services and nodes");
    return 1;
  };
  sub.logs = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-n", "--namespace", "--tail", "-c", "--since"] }), ns = f.get("-n", "--namespace") || k.ns, target = f._[0];
    if (!target) { ctx.err("error: expected 'logs POD_NAME'\n  Hint: get the pod name from  kubectl get pods"); return 1; }
    var p;
    if (/^(deploy|deployment|deployments)\//.test(target)) {
      var d = k.deployments[key(ns, target.split("/")[1])];
      if (!d) { ctx.err("error: deployments.apps \"" + target.split("/")[1] + "\" not found"); return 1; }
      p = k.owned(d)[0];
      if (!p) { ctx.err("error: no pods found for deployment " + d.name); return 1; }
      if (k.owned(d).length > 1) ctx.out("Found " + k.owned(d).length + " pods, using pod/" + p.name, "dim");
    } else p = findPod(k, target.replace(/^pods?\//, ""), ns);
    if (!p) { ctx.err("Error from server (NotFound): pods \"" + target + "\" not found\n  Hint: copy the exact pod name from  kubectl get pods"); return 1; }
    if (/ContainerCreating|Pending|ErrImagePull|ImagePullBackOff|CreateContainerConfigError/.test(p.phase)) { ctx.err("Error from server (BadRequest): container \"" + (p.tpl.containerName || "app") + "\" in pod \"" + p.name + "\" is waiting to start: " + (p.phase === "ContainerCreating" ? "ContainerCreating" : "trying and failing to pull image") + "\n  Hint: the container never started, so there are no logs. Use  kubectl describe pod " + p.name + "  to see why."); return 1; }
    var lines = (f.has("-p", "--previous") ? (p.lastLogs || p.logs) : p.logs).slice();
    if (p.phase === "Running" && p.image.indexOf("web") >= 0) lines.push('10.244.0.1 - - "GET / HTTP/1.1" 200 615');
    if (f.get("--tail")) lines = lines.slice(-parseInt(f.get("--tail"), 10));
    ctx.out(lines.map(function (l) { return [[l, /rror|panic|fatal|ENOTFOUND/.test(l) ? "err" : ""]]; }));
    if (f.has("-f", "--follow")) ctx.out("(follow mode would keep streaming here)", "dim");
  };
  sub.create = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["--image", "--replicas", "-r", "--port", "-n", "--namespace", "--from-literal", "--from-file", "--dry-run", "-o"] }), what = f._[0], name = f._[1], ns = f.get("-n", "--namespace") || k.ns;
    if (what === "deployment" || what === "deploy") {
      if (!name) { ctx.err("error: exactly one NAME is required, got 0\n  Example: kubectl create deployment web --image=nginx --replicas=2"); return 1; }
      if (!f.get("--image")) { ctx.err("error: required flag(s) \"image\" not set"); return 1; }
      if (k.deployments[key(ns, name)]) { ctx.err("error: failed to create deployment: deployments.apps \"" + name + "\" already exists\n  Hint: change it with  kubectl scale / set image / apply, or delete it first"); return 1; }
      var img = f.get("--image");
      var tpl = { containerName: DA.parseImageRef(img).name.split("/").pop().replace(/[^a-z0-9-]/g, "-"), image: img, port: f.get("--port") ? +f.get("--port") : null, env: [], envFrom: [] };
      if (f.get("--dry-run") && f.get("-o") === "yaml") {
        var dd = { name: name, ns: ns, replicas: +(f.get("--replicas", "-r") || 1), tpl: tpl, labels: { app: name }, selector: { app: name } };
        ctx.out(DA.toYaml(deployYaml(dd)));
        return 0;
      }
      k.deployments[key(ns, name)] = { name: name, ns: ns, replicas: +(f.get("--replicas", "-r") || 1), tpl: tpl, labels: { app: name }, selector: { app: name }, revision: 1, history: [{ rev: 1, tpl: JSON.parse(JSON.stringify(tpl)), cause: "<none>" }], created: k.w.ticks };
      ctx.out("deployment.apps/" + name + " created");
      k.w.changed("k8s");
      return 0;
    }
    if (what === "namespace" || what === "ns") {
      if (!name) { ctx.err("error: exactly one NAME is required"); return 1; }
      if (k.namespaces[name]) { ctx.err("Error from server (AlreadyExists): namespaces \"" + name + "\" already exists"); return 1; }
      k.namespaces[name] = 1; ctx.out("namespace/" + name + " created"); k.w.changed("k8s"); return 0;
    }
    if (what === "configmap" || what === "cm" || what === "secret") {
      var isSecret = what === "secret";
      if (isSecret) { name = f._[2]; if (f._[1] !== "generic") { ctx.err("Usage: kubectl create secret generic NAME --from-literal=key=value"); return 1; } }
      if (!name) { ctx.err("error: exactly one NAME is required"); return 1; }
      var data = {};
      f.all("--from-literal").forEach(function (kv) { var i = kv.indexOf("="); if (i > 0) data[kv.slice(0, i)] = kv.slice(i + 1); });
      f.all("--from-file").forEach(function (fp) { var t = k.w.fs.read(k.w.abs(fp)); if (t != null) data[fp.split("/").pop()] = t; });
      var store = isSecret ? k.secrets : k.configmaps;
      if (store[key(ns, name)]) { ctx.err("error: failed to create " + (isSecret ? "secret" : "configmap") + ": " + (isSecret ? "secrets" : "configmaps") + " \"" + name + "\" already exists"); return 1; }
      store[key(ns, name)] = { name: name, ns: ns, data: data, created: k.w.ticks };
      ctx.out((isSecret ? "secret" : "configmap") + "/" + name + " created");
      k.w.changed("k8s");
      return 0;
    }
    if (f.get("-f") || args.indexOf("-f") >= 0) return sub.apply(args, ctx, k);
    ctx.err("Usage: kubectl create deployment|namespace|configmap|secret generic ...");
    return 1;
  };
  sub.apply = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-f", "--filename", "-n", "--namespace"] }), w = k.w, files = f.all("-f", "--filename");
    if (!files.length) { ctx.err("error: must specify one of -f and -k\n  Example: kubectl apply -f deployment.yaml"); return 1; }
    var code = 0;
    files.forEach(function (fp) {
      var abs = w.abs(fp), node = w.fs.get(abs), texts = [];
      if (!node) { ctx.err("error: the path \"" + fp + "\" does not exist"); code = 1; return; }
      if (node.type === "dir") w.fs.list(abs).filter(function (n) { return /\.ya?ml$/.test(n); }).forEach(function (n) { texts.push([n, w.fs.read(abs + "/" + n)]); });
      else texts.push([fp, node.content]);
      texts.forEach(function (t) {
        var docs;
        try { docs = DA.yamlAll(t[1]); }
        catch (e) { ctx.err("error: error parsing " + t[0] + ": error converting YAML to JSON: yaml: " + e.message + "\n  Hint: YAML is picky: use spaces (never tabs), keep items in a list lined up, and put a space after every colon."); code = 1; return; }
        docs.forEach(function (o) { if (k.applyObj(o, ctx, f.get("-n", "--namespace")) === false) code = 1; });
      });
    });
    return code;
  };
  sub["delete"] = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-n", "--namespace", "-f", "--filename", "--grace-period", "-l"] }), ns = f.get("-n", "--namespace") || k.ns, w = k.w;
    if (f.get("-f", "--filename")) {
      var t = w.fs.read(w.abs(f.get("-f", "--filename")));
      if (t == null) { ctx.err("error: the path \"" + f.get("-f") + "\" does not exist"); return 1; }
      DA.yamlAll(t).forEach(function (o) { sub["delete"]([String(o.kind).toLowerCase(), o.metadata.name, "-n", o.metadata.namespace || ns], ctx, k); });
      return 0;
    }
    var sr = splitRes(f._[0]), res = sr[0], names = sr[1] ? [sr[1]] : f._.slice(1);
    if (!res) { ctx.err("error: the server doesn't have a resource type \"" + (f._[0] || "") + "\""); return 1; }
    if (!sr[1] && names.some(function (n) { return n.indexOf("/") > 0; })) { ctx.err("error: there is no need to specify a resource type as a separate argument when passing arguments in resource/name form (e.g. 'kubectl delete " + names[0] + "' instead of 'kubectl delete " + f._[0] + " " + names[0] + "')"); return 1; }
    if (res === "pods" && f.has("--all")) names = k.pods.filter(function (p) { return p.ns === ns; }).map(function (p) { return p.name; });
    if (!names.length) { ctx.err("error: resource(s) were provided, but no name was specified"); return 1; }
    var code = 0;
    names.forEach(function (name) {
      if (res === "pods") {
        var p = findPod(k, name, ns);
        if (!p || p.name !== name && name.length < p.name.length - 6) { ctx.err("Error from server (NotFound): pods \"" + name + "\" not found\n  Hint: copy the exact pod name from  kubectl get pods"); code = 1; return; }
        k.terminate(p); ctx.out("pod \"" + p.name + "\" deleted");
      } else if (res === "deployments") {
        var d = k.deployments[key(ns, name)];
        if (!d) { ctx.err("Error from server (NotFound): deployments.apps \"" + name + "\" not found"); code = 1; return; }
        delete k.deployments[key(ns, name)];
        k.pods.forEach(function (p) { if (p.owner === key(ns, name)) k.terminate(p); });
        Object.keys(k.hpas).forEach(function (h) { if (k.hpas[h].target === key(ns, name)) delete k.hpas[h]; });
        ctx.out("deployment.apps \"" + name + "\" deleted");
      } else if (res === "services") {
        if (!k.services[key(ns, name)]) { ctx.err("Error from server (NotFound): services \"" + name + "\" not found"); code = 1; return; }
        delete k.services[key(ns, name)]; ctx.out("service \"" + name + "\" deleted");
      } else if (res === "namespaces") {
        if (!k.namespaces[name]) { ctx.err("Error from server (NotFound): namespaces \"" + name + "\" not found"); code = 1; return; }
        if (/^(default|kube-)/.test(name)) { ctx.err("Error from server (Forbidden): namespaces \"" + name + "\" is forbidden: this namespace may not be deleted"); code = 1; return; }
        delete k.namespaces[name];
        Object.keys(k.deployments).forEach(function (x) { if (k.deployments[x].ns === name) delete k.deployments[x]; });
        k.pods.forEach(function (p) { if (p.ns === name) k.terminate(p); });
        Object.keys(k.services).forEach(function (x) { if (k.services[x].ns === name) delete k.services[x]; });
        ctx.out("namespace \"" + name + "\" deleted");
      } else if (res === "configmaps" || res === "secrets") {
        var st = res === "configmaps" ? k.configmaps : k.secrets;
        if (!st[key(ns, name)]) { ctx.err("Error from server (NotFound): " + res + " \"" + name + "\" not found"); code = 1; return; }
        delete st[key(ns, name)]; ctx.out(res.replace(/s$/, "") + " \"" + name + "\" deleted");
      } else if (res === "hpa") { delete k.hpas[key(ns, name)]; ctx.out("horizontalpodautoscaler.autoscaling \"" + name + "\" deleted"); }
      else { ctx.err("delete is not supported for " + res + " here"); code = 1; }
    });
    k.w.changed("k8s");
    return code;
  };
  function deployArg(f, k, ctx, ns) {
    var a = f._[0] || "", name;
    if (/^(deploy|deployment|deployments)\//.test(a)) name = a.split("/")[1];
    else if (/^(deploy|deployment|deployments)$/.test(a)) name = f._[1];
    else name = null;
    if (!name) { ctx.err("error: expected a deployment, e.g.  deployment/web"); return null; }
    var d = k.deployments[key(ns, name)];
    if (!d) { ctx.err("Error from server (NotFound): deployments.apps \"" + name + "\" not found"); return null; }
    return d;
  }
  sub.scale = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["--replicas", "-n", "--namespace"] }), ns = f.get("-n", "--namespace") || k.ns;
    if (f.get("--replicas") == null) { ctx.err("error: required flag(s) \"replicas\" not set\n  Example: kubectl scale deployment/web --replicas=3"); return 1; }
    var d = deployArg(f, k, ctx, ns);
    if (!d) return 1;
    var n = parseInt(f.get("--replicas"), 10);
    if (isNaN(n) || n < 0) { ctx.err("error: invalid replicas: must be a number 0 or more"); return 1; }
    d.replicas = n;
    ctx.out("deployment.apps/" + d.name + " scaled");
    k.event("Normal", "ScalingReplicaSet", "deployment/" + d.name, "Scaled to " + n);
    k.w.changed("k8s");
  };
  sub.set = function (args, ctx, k) {
    var what = args[0], f = DA.flags(args.slice(1), { values: ["-n", "--namespace", "--from"] }), ns = f.get("-n", "--namespace") || k.ns;
    var d = deployArg(f, k, ctx, ns);
    if (!d) return 1;
    var pairs = f._.slice(/\//.test(f._[0]) ? 1 : 2);
    if (what === "image") {
      var p = pairs[0] || "", i = p.indexOf("=");
      if (i < 0) { ctx.err("error: there is no need to specify a resource type as a separate argument when passing arguments in resource/name form\n  Example: kubectl set image deployment/" + d.name + " " + d.tpl.containerName + "=nginx:1.27"); return 1; }
      var cname = p.slice(0, i), img = p.slice(i + 1);
      if (cname !== d.tpl.containerName && cname !== "*") { ctx.err("error: unable to find container named \"" + cname + "\"\n  Hint: this deployment's container is called \"" + d.tpl.containerName + "\"  (see kubectl get deploy " + d.name + " -o wide)"); return 1; }
      if (img === d.tpl.image) { ctx.out("(image is already " + img + ")"); return 0; }
      d.tpl = Object.assign({}, d.tpl, { image: img });
      k.recordRevision(d, d.tpl, "kubectl set image deployment/" + d.name + " " + p);
      ctx.out("deployment.apps/" + d.name + " image updated");
    } else if (what === "env") {
      var env = (d.tpl.env || []).slice();
      pairs.forEach(function (kv) {
        if (/-$/.test(kv)) { var nm = kv.slice(0, -1); env = env.filter(function (e) { return e.name !== nm; }); return; }
        var j = kv.indexOf("=");
        if (j < 0) return;
        env = env.filter(function (e) { return e.name !== kv.slice(0, j); });
        env.push({ name: kv.slice(0, j), value: kv.slice(j + 1) });
      });
      var envFrom = (d.tpl.envFrom || []).slice();
      var from = f.get("--from");
      if (from) {
        var fm = /^(configmap|cm|secret)\/(.+)$/.exec(from);
        if (!fm) { ctx.err("error: --from must be configmap/NAME or secret/NAME"); return 1; }
        var isS = fm[1] === "secret", store = isS ? k.secrets : k.configmaps;
        if (!store[key(ns, fm[2])]) { ctx.err("error: " + (isS ? "secrets" : "configmaps") + " \"" + fm[2] + "\" not found"); return 1; }
        envFrom = envFrom.filter(function (x) { return !((x.configMapRef && x.configMapRef.name === fm[2]) || (x.secretRef && x.secretRef.name === fm[2])); });
        envFrom.push(isS ? { secretRef: { name: fm[2] } } : { configMapRef: { name: fm[2] } });
      }
      d.tpl = Object.assign({}, d.tpl, { env: env, envFrom: envFrom });
      k.recordRevision(d, d.tpl, "kubectl set env");
      ctx.out("deployment.apps/" + d.name + " env updated");
    } else { ctx.err("Usage: kubectl set image deployment/NAME CONTAINER=IMAGE   |   kubectl set env deployment/NAME KEY=VALUE"); return 1; }
    k.w.changed("k8s");
  };
  sub.rollout = function (args, ctx, k) {
    var op = args[0], f = DA.flags(args.slice(1), { values: ["-n", "--namespace", "--to-revision", "--timeout"] }), ns = f.get("-n", "--namespace") || k.ns;
    var d = deployArg(f, k, ctx, ns);
    if (!d) return 1;
    if (op === "status") {
      var printed = {};
      for (var i = 0; i < 14; i++) {
        if (k.rolloutDone(d)) { ctx.out("deployment \"" + d.name + "\" successfully rolled out", "ok"); return 0; }
        var up = k.upToDate(d), msg = up < d.replicas ? "Waiting for deployment \"" + d.name + "\" rollout to finish: " + up + " out of " + d.replicas + " new replicas have been updated..." : "Waiting for deployment \"" + d.name + "\" rollout to finish: " + k.readyCount(d) + " of " + d.replicas + " updated replicas are available...";
        if (!printed[msg]) { ctx.out(msg); printed[msg] = 1; }
        k.w.tick();
      }
      var bad = k.owned(d).filter(function (p) { return p.phase !== "Running"; })[0];
      ctx.err("error: deployment \"" + d.name + "\" exceeded its progress deadline" + (bad ? "\n  New pods are stuck in " + k.podStatus(bad) + ". Check with  kubectl describe pod " + bad.name + "  — or roll back with  kubectl rollout undo deployment/" + d.name : ""));
      return 1;
    }
    if (op === "history") {
      ctx.out("deployment.apps/" + d.name);
      ctx.out(DA.table([["REVISION", "CHANGE-CAUSE"]].concat(d.history.map(function (h) { return [h.rev, h.cause + (h.rev === d.revision ? "   <- current (image " + h.tpl.image + ")" : "   (image " + h.tpl.image + ")")]; })), 2));
      return 0;
    }
    if (op === "undo") {
      var to = f.get("--to-revision") ? parseInt(f.get("--to-revision"), 10) : null;
      var cur = d.history[d.history.length - 1], target = to ? d.history.filter(function (h) { return h.rev === to; })[0] : d.history[d.history.length - 2];
      if (!target) { ctx.err("error: no rollout history found for deployment \"" + d.name + "\"" + (to ? " revision " + to : "")); return 1; }
      d.tpl = JSON.parse(JSON.stringify(target.tpl));
      d.history = d.history.filter(function (h) { return h !== target; });
      d.revision += 1;
      d.history.push({ rev: d.revision, tpl: JSON.parse(JSON.stringify(d.tpl)), cause: target.cause });
      void cur;
      ctx.out("deployment.apps/" + d.name + " rolled back");
      k.w.changed("k8s");
      return 0;
    }
    if (op === "restart") { d.restartedAt = k.w.ticks; ctx.out("deployment.apps/" + d.name + " restarted"); k.w.changed("k8s"); return 0; }
    if (op === "pause" || op === "resume") { ctx.out("deployment.apps/" + d.name + " " + op + "d"); return 0; }
    ctx.err("Usage: kubectl rollout status|history|undo|restart deployment/NAME");
    return 1;
  };
  sub.expose = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["--port", "--target-port", "--type", "--name", "-n", "--namespace"] }), ns = f.get("-n", "--namespace") || k.ns;
    var d = deployArg(f, k, ctx, ns);
    if (!d) return 1;
    if (!f.get("--port")) { ctx.err("error: couldn't find port via --port flag or introspection\n  Example: kubectl expose deployment " + d.name + " --port=80 --target-port=80"); return 1; }
    var name = f.get("--name") || d.name;
    var yamlObj = { apiVersion: "v1", kind: "Service", metadata: { name: name, namespace: ns }, spec: { type: f.get("--type") || "ClusterIP", selector: d.selector, ports: [{ port: +f.get("--port"), targetPort: +(f.get("--target-port") || f.get("--port")) }] } };
    if (k.services[key(ns, name)]) { ctx.err("Error from server (AlreadyExists): services \"" + name + "\" already exists"); return 1; }
    var c2 = new DA.Ctx(k.w, null);
    k.applyObj(yamlObj, c2, ns);
    ctx.out("service/" + name + " exposed");
  };
  sub["port-forward"] = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-n", "--namespace", "--address"] }), ns = f.get("-n", "--namespace") || k.ns, target = f._[0], ports = f._[1];
    if (!target || !ports) { ctx.err("error: TYPE/NAME and list of ports are required for port-forward\n  Example: kubectl port-forward svc/web 8080:80"); return 1; }
    var pm = /^(\d+)(?::(\d+))?$/.exec(ports);
    if (!pm) { ctx.err("error: invalid port spec '" + ports + "' — use LOCAL:REMOTE, e.g. 8080:80"); return 1; }
    var local = +pm[1], remote = +(pm[2] || pm[1]), w = k.w;
    var t = target.split("/"), kind = ALIAS[t[0]] || "pods", name = t[1] || t[0];
    var getPods, portOnPod = remote;
    if (kind === "services") {
      var s = k.services[key(ns, name)];
      if (!s) { ctx.err("Error from server (NotFound): services \"" + name + "\" not found"); return 1; }
      portOnPod = s.port === remote ? s.targetPort : remote;
      getPods = function () { return k.endpoints(s); };
      if (s.port !== remote) { ctx.err("error: Service " + name + " does not have a service port " + remote + "\n  Hint: this service listens on port " + s.port + "  (kubectl get svc " + name + ")"); return 1; }
    } else if (kind === "deployments") {
      var d = k.deployments[key(ns, name)];
      if (!d) { ctx.err("Error from server (NotFound): deployments.apps \"" + name + "\" not found"); return 1; }
      getPods = function () { return k.owned(d).filter(function (p) { return p.phase === "Running"; }); };
    } else {
      var pod = findPod(k, name, ns);
      if (!pod) { ctx.err("Error from server (NotFound): pods \"" + name + "\" not found"); return 1; }
      getPods = function () { return pod.phase === "Running" ? [pod] : []; };
    }
    if (!getPods().length) { ctx.err("error: unable to forward port because pod is not running. Current status=" + (kind === "services" ? "no ready endpoints behind service " + name : "not running")); return 1; }
    if (w.listeners().some(function (l) { return l.port === local; })) { ctx.err("Unable to listen on port " + local + ": address already in use\n  Hint: pick another local port, e.g.  " + (local + 1) + ":" + remote); return 1; }
    var rr = 0;
    w.ports[local] = { proc: "kubectl", pid: 7000 + local % 1000, target: target, serve: function (req) {
      var pods = getPods();
      if (!pods.length) return { status: 502, body: "" };
      var p = pods[rr++ % pods.length];
      var info = k.imageInfo(p.image);
      var expected = info && info.port ? info.port : 80;
      if (portOnPod !== expected) return { status: 0, body: "", refused: true };
      return k.servePod(p, portOnPod, req);
    } };
    ctx.out("Forwarding from 127.0.0.1:" + local + " -> " + remote);
    ctx.out("Forwarding from [::1]:" + local + " -> " + remote);
    ctx.out("(The forward keeps running in the background on this practice machine — try  curl localhost:" + local + ")", "dim");
    w.changed("k8s");
  };
  sub.exec = function (args, ctx, k) {
    var dd = args.indexOf("--"), pre = dd >= 0 ? args.slice(0, dd) : args, cmdArgs = dd >= 0 ? args.slice(dd + 1) : [];
    var f = DA.flags(pre, { values: ["-n", "--namespace", "-c"] }), ns = f.get("-n", "--namespace") || k.ns, p = findPod(k, f._[0] || "", ns);
    var dm = /^(deploy|deployment|deployments)\/(.+)$/.exec(f._[0] || "");
    if (dm) { var dep = k.deployments[key(ns, dm[2])]; p = dep ? k.owned(dep).filter(function (x) { return x.phase === "Running"; })[0] || k.owned(dep)[0] : null; if (!dep) { ctx.err("Error from server (NotFound): deployments.apps \"" + dm[2] + "\" not found"); return 1; } }
    if (!f._[0]) { ctx.err("error: expected 'exec POD_NAME -- COMMAND'"); return 1; }
    if (!p) { ctx.err("Error from server (NotFound): pods \"" + f._[0] + "\" not found"); return 1; }
    if (p.phase !== "Running") { ctx.err("error: unable to upgrade connection: container not found (\"" + (p.tpl.containerName || "app") + "\")\n  Hint: the pod is " + k.podStatus(p) + ", so there is no running container to exec into."); return 1; }
    if (!cmdArgs.length) { ctx.err("error: you must specify at least one command for the container\n  Example: kubectl exec " + p.name + " -- env"); return 1; }
    var c = cmdArgs.join(" ");
    if (/^(sh|bash|\/bin\/sh)$/.test(c)) { ctx.out("(Interactive shells are not available here. Run one command:  kubectl exec " + p.name + " -- env)", "dim"); return 0; }
    if (/^(env|printenv)/.test(c)) { ctx.out(Object.keys(p.env || {}).map(function (e) { return e + "=" + p.env[e]; }).concat(["HOSTNAME=" + p.name, "KUBERNETES_SERVICE_HOST=10.96.0.1"])); return 0; }
    if (/^hostname/.test(c)) { ctx.out(p.name); return 0; }
    if (/^(nslookup|getent hosts) /.test(c)) {
      var target = cmdArgs[cmdArgs.length - 1].split(".")[0], s = k.serviceByName(target, ns);
      if (s) { ctx.out("Name:\t" + target + "." + ns + ".svc.cluster.local\nAddress: " + s.clusterIP); return 0; }
      ctx.err("** server can't find " + cmdArgs[cmdArgs.length - 1] + ": NXDOMAIN"); return 1;
    }
    if (/^(curl|wget)/.test(c)) {
      var url = cmdArgs.filter(function (a) { return a[0] !== "-"; }).slice(1)[0] || "";
      var um = /^(?:https?:\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/.exec(url);
      var svc = um && k.serviceByName(um[1].split(".")[0], ns);
      if (!svc) { ctx.err("curl: (6) Could not resolve host: " + (um ? um[1] : url)); return 6; }
      var eps = k.endpoints(svc);
      if (um[2] && +um[2] !== svc.port) { ctx.err("curl: (7) Failed to connect to " + um[1] + " port " + um[2] + ": Connection refused"); return 7; }
      if (!eps.length) { ctx.err("curl: (7) Failed to connect to " + um[1] + " port " + svc.port + ": Connection refused\n  (the service has no ready endpoints)"); return 7; }
      ctx.out(k.servePod(eps[Math.floor(Math.random() * eps.length)], svc.targetPort, { path: um[3] || "/" }).body);
      return 0;
    }
    if (/^ls/.test(c)) { ctx.out("app  bin  etc  home  lib  tmp  usr  var"); return 0; }
    if (/^cat /.test(c)) { ctx.out("(file contents)"); return 0; }
    ctx.err("OCI runtime exec failed: exec: \"" + cmdArgs[0] + "\": executable file not found in $PATH");
    return 126;
  };
  sub.top = function (args, ctx, k) {
    var what = ALIAS[args[0]] || args[0], f = DA.flags(args.slice(1), { values: ["-n", "--namespace", "--sort-by"] }), ns = f.get("-n", "--namespace") || k.ns;
    if (what === "nodes") {
      var rows = [["NAME", "CPU(cores)", "CPU(%)", "MEMORY(bytes)", "MEMORY(%)"]];
      k.nodes.forEach(function (n) { var ps = k.podsOn(n.name), cpu = 120 + ps.reduce(function (a, p) { return a + p.cpu; }, 0), mem = 700 + ps.reduce(function (a, p) { return a + p.mem; }, 0); rows.push([n.name, n.ready ? cpu + "m" : "<unknown>", n.ready ? Math.round(cpu / 20) + "%" : "<unknown>", n.ready ? mem + "Mi" : "<unknown>", n.ready ? Math.round(mem / 40.96) + "%" : "<unknown>"]); });
      ctx.out(DA.table(rows, 3));
      return 0;
    }
    if (what === "pods") {
      var pods = k.pods.filter(function (p) { return p.ns === ns && p.phase === "Running"; });
      if (f.get("--sort-by") === "cpu") pods.sort(function (a, b) { return b.cpu - a.cpu; });
      if (f.get("--sort-by") === "memory") pods.sort(function (a, b) { return b.mem - a.mem; });
      ctx.out(DA.table([["NAME", "CPU(cores)", "MEMORY(bytes)"]].concat(pods.map(function (p) { return [p.name, p.cpu + "m", p.mem + "Mi"]; })), 3).map(function (l, i) { return [[l, i === 0 ? "b" : /^\S+\s+[5-9]\d\dm|^\S+\s+\d{4,}m/.test(l) ? "err" : ""]]; }));
      return 0;
    }
    ctx.err("Usage: kubectl top pods | nodes");
    return 1;
  };
  sub.autoscale = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["--min", "--max", "--cpu-percent", "-n"] }), ns = f.get("-n") || k.ns, d = deployArg(f, k, ctx, ns);
    if (!d) return 1;
    if (!f.get("--max")) { ctx.err("error: --max=MAXPODS is required"); return 1; }
    k.hpas[key(ns, d.name)] = { name: d.name, ns: ns, target: key(ns, d.name), min: +(f.get("--min") || 1), max: +f.get("--max"), targetPct: +(f.get("--cpu-percent") || 80) };
    ctx.out("horizontalpodautoscaler.autoscaling/" + d.name + " autoscaled");
    k.w.changed("k8s");
  };
  function nodeOp(op) {
    return function (args, ctx, k) {
      var n = k.nodes.filter(function (x) { return x.name === args.filter(function (a) { return a[0] !== "-"; })[0]; })[0];
      if (!n) { ctx.err("Error from server (NotFound): nodes \"" + (args[0] || "") + "\" not found"); return 1; }
      if (op === "uncordon") { n.schedulable = true; ctx.out("node/" + n.name + " uncordoned"); }
      else {
        n.schedulable = false;
        ctx.out("node/" + n.name + " cordoned");
        if (op === "drain") {
          k.podsOn(n.name).forEach(function (p) { ctx.out("evicting pod " + p.ns + "/" + p.name); k.terminate(p); });
          ctx.out("node/" + n.name + " drained", "ok");
        }
      }
      k.w.changed("k8s");
    };
  }
  sub.cordon = nodeOp("cordon"); sub.uncordon = nodeOp("uncordon"); sub.drain = nodeOp("drain");
  sub["cluster-info"] = function (args, ctx, k) { ctx.out([[["Kubernetes control plane", "ok"], [" is running at ", ""], [k.server, "info"]], [["CoreDNS", "ok"], [" is running at " + k.server + "/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy", ""]]]); };
  sub.version = function (args, ctx) { ctx.out("Client Version: v1.30.0\nKustomize Version: v5.0.4\nServer Version: v1.30.0"); };
  /* Contexts: each managed cluster (kind, AKS, GKE) keeps its own state. */
  DA.k8sUseCluster = function (w, name, opts) {
    w.k8sAll = w.k8sAll || {};
    if (!w.k8sAll[w.k8s.context]) w.k8sAll[w.k8s.context] = w.k8s;
    var k = w.k8sAll[name];
    if (!k || !k.available) {
      k = new K8s(w);
      k.context = name; k.server = opts.server;
      k.nodes = opts.nodes.map(function (n) { return { name: n, role: "<none>", ready: true, schedulable: true, cpu: 2000, mem: 4096 }; });
      k.managed = opts.managed || null;
      w.k8sAll[name] = k;
    }
    w.k8s = k;
    w.changed("k8s");
    return k;
  };
  DA.k8sDropCluster = function (w, name) {
    if (!w.k8sAll || !w.k8sAll[name]) return;
    if (w.k8s === w.k8sAll[name]) { w.k8s.available = false; }
    w.k8sAll[name].available = false;
    w.changed("k8s");
  };
  sub.config = function (args, ctx, k) {
    var w = ctx.world, all = w.k8sAll || {}; if (!all[k.context]) all[k.context] = k;
    var names = Object.keys(all).filter(function (n) { return all[n].available || all[n] === k; });
    if (args[0] === "get-contexts") { ctx.out(DA.table([["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"]].concat(names.map(function (n) { var c = all[n]; return [c === k ? "*" : "", n, n, n.indexOf("kind-") === 0 ? n : "clusterUser_" + n, c.ns === "default" ? "" : c.ns]; })), 3)); return 0; }
    if (args[0] === "current-context") { ctx.out(k.context); return 0; }
    if (args[0] === "use-context") {
      var target = args[1];
      if (!target || !all[target] || !all[target].available) { ctx.err("error: no context exists with the name: \"" + (target || "") + "\""); return 1; }
      w.k8s = all[target]; w.changed("k8s");
      ctx.out("Switched to context \"" + target + "\"."); return 0;
    }
    if (args[0] === "set-context") { var m = /--namespace=(\S+)/.exec(args.join(" ")); if (m) { if (!k.namespaces[m[1]]) ctx.out("(warning: namespace " + m[1] + " does not exist yet)", "warn"); k.ns = m[1]; ctx.out("Context \"" + k.context + "\" modified."); } return 0; }
    if (args[0] === "view") { ctx.out("apiVersion: v1\nclusters:\n" + names.map(function (n) { return "- cluster:\n    server: " + all[n].server + "\n  name: " + n; }).join("\n") + "\ncurrent-context: " + k.context + "\nkind: Config"); return 0; }
    ctx.err("Usage: kubectl config get-contexts | current-context | use-context NAME | set-context --current --namespace=NAME");
    return 1;
  };
  sub["api-resources"] = function (args, ctx) { ctx.out(DA.table([["NAME", "SHORTNAMES", "KIND"], ["pods", "po", "Pod"], ["services", "svc", "Service"], ["deployments", "deploy", "Deployment"], ["replicasets", "rs", "ReplicaSet"], ["configmaps", "cm", "ConfigMap"], ["secrets", "", "Secret"], ["namespaces", "ns", "Namespace"], ["nodes", "no", "Node"], ["horizontalpodautoscalers", "hpa", "HorizontalPodAutoscaler"], ["events", "ev", "Event"]], 3)); };
  sub.explain = function (args, ctx) {
    var t = { pod: "A Pod is the smallest unit Kubernetes runs: one (or a few) containers that share an IP.", deployment: "A Deployment keeps N identical Pods running and replaces them gradually when you change the template.", service: "A Service gives a stable name + IP that load-balances to the Pods matching its selector.", configmap: "A ConfigMap holds non-secret settings that Pods read as environment variables or files.", secret: "A Secret holds sensitive values (base64-encoded, not encrypted!). Restrict who can read it." };
    var k2 = (args[0] || "").toLowerCase().replace(/s$/, "");
    ctx.out(t[k2] || "Try: kubectl explain pod | deployment | service | configmap | secret");
  };
  sub.label = function (args, ctx, k) {
    var f = DA.flags(args, { values: ["-n"] }), ns = f.get("-n") || k.ns, sr = splitRes(f._[0]), name = sr[1] || f._[1];
    var kv = f._.slice(sr[1] ? 1 : 2);
    if (sr[0] === "pods") { var p = findPod(k, name, ns); if (!p) { ctx.err("pod not found"); return 1; } kv.forEach(function (x) { if (/-$/.test(x)) delete p.labels[x.slice(0, -1)]; else { var i = x.indexOf("="); p.labels[x.slice(0, i)] = x.slice(i + 1); } }); ctx.out("pod/" + p.name + " labeled"); k.w.changed("k8s"); return 0; }
    ctx.err("label is supported for pods here");
    return 1;
  };
  sub.edit = function (args, ctx) { ctx.err("kubectl edit opens a terminal editor, which this practice machine does not have.\n  Do this instead:  kubectl get deploy NAME -o yaml > d.yaml  →  nano d.yaml  →  kubectl apply -f d.yaml"); return 1; };

  cmd("kubectl", function (args, ctx) {
    var w = ctx.world, k = w.k8s;
    var s = args[0];
    if (!s || s === "--help" || s === "help") {
      ctx.out(["kubectl controls the Kubernetes cluster.", "", "Basic:     get  describe  logs  apply -f  create  delete  scale", "Rollouts:  set image  rollout status|history|undo|restart", "Network:   expose  port-forward", "Debug:     describe  logs  exec  get events  top pods", "", "Try:  kubectl get nodes"]);
      return 0;
    }
    if (!k.available && s !== "config") { ctx.err("The connection to the server " + k.server.replace(/^https:\/\//, "") + " was refused - did you specify the right host or port?\n  " + (k.context.indexOf("kind-") === 0 ? "(No cluster in this lab — open a Kubernetes lesson.)" : "(The cluster \"" + k.context + "\" was deleted. See  kubectl config get-contexts)")); return 1; }
    if (s === "--version") s = "version";
    var nsIdx = args.indexOf("-n");
    if (nsIdx === 0 || args[0] === "--namespace") { args = args.slice(2).concat(args.slice(0, 2)); s = args[0]; }
    if (!sub[s]) { ctx.err("error: unknown command \"" + s + "\" for \"kubectl\"\n  Did you mean one of: get, describe, logs, apply, create, delete, scale, rollout?"); return 1; }
    return sub[s](args.slice(1), ctx, k);
  }, { help: "control Kubernetes", group: "Kubernetes" });
  cmd(["k"], function (args, ctx) { return DA.commands.kubectl.fn(args, ctx); }, { hidden: true });
  cmd("kind", function (args, ctx) {
    var w = ctx.world, k = w.k8s;
    if (args[0] === "get" && args[1] === "clusters") { ctx.out("cluster"); return 0; }
    if (args[0] === "create" && args[1] === "cluster") { ctx.out(["Creating cluster \"cluster\" ...", " ✓ Ensuring node image (kindest/node:v1.30.0) 🖼", " ✓ Preparing nodes 📦", " ✓ Starting control-plane 🕹️", "Set kubectl context to \"kind-cluster\""]); k.available = true; return 0; }
    if (args[0] === "load" && args[1] === "docker-image") {
      var ref = DA.parseImageRef(args[2] || "");
      if (!w.docker.images[ref.full]) { ctx.err("ERROR: image: \"" + ref.full + "\" not present locally\n  Hint: build it first with  docker build -t " + ref.full + " ."); return 1; }
      k.loaded[ref.full] = true;
      ctx.out("Image: \"" + ref.full + "\" with ID \"sha256:" + w.docker.images[ref.full].id + "\" not yet present on node \"cluster-control-plane\", loading...", "ok");
      return 0;
    }
    ctx.err("Usage: kind create cluster | get clusters | load docker-image IMAGE");
    return 1;
  }, { help: "local Kubernetes clusters", group: "Kubernetes" });
  DA.completers = DA.completers || {};
  DA.completers.kubectl = function (parts, w) {
    if (parts.length === 2) return Object.keys(sub);
    if (parts.length === 3 && /^(get|describe|delete)$/.test(parts[1])) return ["pods", "deployments", "services", "nodes", "configmaps", "secrets", "events", "namespaces", "all"];
    return w.k8s.pods.map(function (p) { return p.name; }).concat(Object.keys(w.k8s.deployments).map(function (d) { return "deployment/" + d.split("/")[1]; }));
  };
})();
