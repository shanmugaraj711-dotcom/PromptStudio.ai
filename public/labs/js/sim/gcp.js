/* Google Cloud: projects, APIs, Compute Engine VMs + firewall rules, Cloud
   Storage buckets, IAM (service accounts, bindings), GKE clusters and Cloud
   Run services, driven by gcloud and gsutil with --format / --filter. */
(function () {
  "use strict";
  var DA = window.DA, cmd = DA.cmd;
  /* stderr, kept in order with stdout unless it is piped or redirected */
  function E(ctx, msg) { if (ctx.piped || ctx.errRedirected) ctx.err(msg); else ctx.out(msg, "err"); }

  var MT = { "e2-micro": [2, 1, 0.0084], "e2-small": [2, 2, 0.0168], "e2-medium": [2, 4, 0.0335], "e2-standard-2": [2, 8, 0.067], "e2-standard-4": [4, 16, 0.134], "n2-standard-2": [2, 8, 0.0971], "n2-standard-4": [4, 16, 0.1942], "n2-highmem-4": [4, 32, 0.262], "c3-standard-4": [4, 16, 0.2087], "a2-highgpu-1g": [12, 85, 3.67] };
  var ZONES = ["us-central1-a", "us-central1-b", "us-central1-c", "us-central1-f", "us-east1-b", "us-east1-c", "us-west1-a", "us-west1-b", "europe-west1-b", "europe-west2-a", "asia-south1-a", "asia-south1-b", "asia-southeast1-a", "asia-northeast1-a", "australia-southeast1-a"];
  var REGIONS = ["us-central1", "us-east1", "us-west1", "europe-west1", "europe-west2", "asia-south1", "asia-southeast1", "asia-northeast1", "australia-southeast1"];
  var IMAGES = { "debian-12": "debian-cloud", "debian-11": "debian-cloud", "ubuntu-2404-lts-amd64": "ubuntu-os-cloud", "ubuntu-2204-lts": "ubuntu-os-cloud", "rocky-linux-9": "rocky-linux-cloud", "cos-stable": "cos-cloud", "windows-2022": "windows-cloud" };
  var TAKEN = { test: 1, data: 1, backup: 1, logs: 1, "my-bucket": 1, bucket: 1, assets: 1, static: 1, images: 1, website: 1, "test-bucket": 1, prod: 1 };
  var API_TITLES = { "compute.googleapis.com": "Compute Engine API", "container.googleapis.com": "Kubernetes Engine API", "run.googleapis.com": "Cloud Run Admin API", "storage.googleapis.com": "Cloud Storage API", "iam.googleapis.com": "Identity and Access Management (IAM) API", "artifactregistry.googleapis.com": "Artifact Registry API", "cloudbuild.googleapis.com": "Cloud Build API", "secretmanager.googleapis.com": "Secret Manager API", "logging.googleapis.com": "Cloud Logging API", "monitoring.googleapis.com": "Cloud Monitoring API", "sqladmin.googleapis.com": "Cloud SQL Admin API" };
  var RUN_IMAGES = { hello: { port: 8080, body: "<!doctype html><html><head><title>Congratulations | Cloud Run</title></head><body><h1>It's running!</h1><p>Congratulations, you successfully deployed a container image to Cloud Run.</p></body></html>", type: "text/html" }, nginx: { port: 80, body: "<!DOCTYPE html><html><head><title>Welcome to nginx!</title></head><body><h1>Welcome to nginx!</h1></body></html>", type: "text/html" }, httpd: { port: 80, body: "<html><body><h1>It works!</h1></body></html>", type: "text/html" }, "orders-api": { port: 8080, body: '{"service":"orders-api","version":"2.4.1","status":"ok"}', type: "application/json" } };
  DA.gcpMachineTypes = MT;

  function Gcp(w) {
    this.w = w;
    this.account = null;
    this.cfg = { project: null, zone: null, region: null };
    this.projects = {
      "academy-dev-4821": { name: "Academy Dev", number: "482193746551" },
      "academy-prod-7730": { name: "Academy Prod", number: "773018265404" }
    };
    var self = this;
    Object.keys(this.projects).forEach(function (p) {
      var pr = self.projects[p];
      pr.apis = { "storage.googleapis.com": 1, "iam.googleapis.com": 1, "logging.googleapis.com": 1, "monitoring.googleapis.com": 1 };
      pr.iam = [{ role: "roles/owner", members: ["user:student@academy.dev"] }];
      pr.instances = {}; pr.clusters = {}; pr.runs = {}; pr.sas = {};
      pr.firewalls = {
        "default-allow-icmp": { name: "default-allow-icmp", network: "default", direction: "INGRESS", priority: 65534, allow: ["icmp"], src: ["0.0.0.0/0"], tags: [] },
        "default-allow-internal": { name: "default-allow-internal", network: "default", direction: "INGRESS", priority: 65534, allow: ["tcp:0-65535", "udp:0-65535", "icmp"], src: ["10.128.0.0/9"], tags: [] },
        "default-allow-rdp": { name: "default-allow-rdp", network: "default", direction: "INGRESS", priority: 65534, allow: ["tcp:3389"], src: ["0.0.0.0/0"], tags: [] },
        "default-allow-ssh": { name: "default-allow-ssh", network: "default", direction: "INGRESS", priority: 65534, allow: ["tcp:22"], src: ["0.0.0.0/0"], tags: [] }
      };
    });
    this.buckets = {};
    this.nextIp = 10;
    this.ops = 0;
    var dns = w.net.dns, remote = w.net.remote;
    dns["storage.googleapis.com"] = "142.250.190.27";
    remote["142.250.190.27"] = { name: "storage.googleapis.com", ping: 8, ports: { 80: 1, 443: 1 }, http: function (req) { return self.serveStorage(req); } };
  }
  DA.sims.gcp = { create: function (w) { return new Gcp(w); } };
  Gcp.prototype.proj = function () { return this.projects[this.cfg.project]; };
  Gcp.prototype.tick = function () {
    var self = this, changed = false;
    Object.keys(this.projects).forEach(function (p) {
      var pr = self.projects[p];
      Object.keys(pr.instances).forEach(function (k) {
        var i = pr.instances[k], age = self.w.ticks - i.since;
        if (i.status === "PROVISIONING" && age >= 1) { i.status = "STAGING"; changed = true; }
        else if (i.status === "STAGING" && age >= 2) { i.status = "RUNNING"; changed = true; }
        else if (i.status === "STOPPING" && age >= 2) { i.status = "TERMINATED"; changed = true; }
      });
    });
    if (changed) this.w.changed("gcp");
  };
  Gcp.prototype.serveStorage = function (req) {
    var parts = req.path.replace(/^\//, "").split("/"), b = this.buckets[parts[0]], obj = parts.slice(1).join("/");
    if (!b) return { status: 404, type: "application/xml", body: "<?xml version='1.0' encoding='UTF-8'?><Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist.</Message></Error>" };
    if (!b.public) return { status: 403, type: "application/xml", body: "<?xml version='1.0' encoding='UTF-8'?><Error><Code>AccessDenied</Code><Message>Access denied.</Message><Details>Anonymous caller does not have storage.objects.get access to the Google Cloud Storage object.</Details></Error>" };
    if (b.objects[obj] == null) return { status: 404, type: "application/xml", body: "<?xml version='1.0' encoding='UTF-8'?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>" };
    return { status: 200, type: /\.html?$/.test(obj) ? "text/html" : /\.json$/.test(obj) ? "application/json" : "text/plain", body: b.objects[obj] };
  };
  Gcp.prototype.monthly = function () {
    var items = [], total = 0, self = this;
    function add(l, c) { items.push([l, c]); total += c; }
    Object.keys(this.projects).forEach(function (p) {
      var pr = self.projects[p];
      Object.keys(pr.instances).forEach(function (k) {
        var i = pr.instances[k];
        if (i.status === "TERMINATED") add("Disk of stopped VM " + i.name + " (vCPU/RAM not billed)", i.disk * 0.1);
        else add("VM " + i.name + " (" + i.mt + ")" + (i.spot ? " spot" : ""), MT[i.mt][2] * 730 * (i.spot ? 0.3 : 1) + i.disk * 0.1);
        if (i.extIp) add("External IP " + i.name, 2.92);
      });
      Object.keys(pr.clusters).forEach(function (k) { var c = pr.clusters[k]; add("GKE " + c.name + " cluster fee", 73); if (!c.autopilot) add("GKE " + c.name + " — " + c.nodes + " × " + c.mt + " nodes", c.nodes * MT[c.mt][2] * 730); });
      Object.keys(pr.runs).forEach(function (k) { add("Cloud Run " + k + " (scales to zero when idle)", 0); });
    });
    Object.keys(this.buckets).forEach(function (b) { var n = Object.keys(self.buckets[b].objects).length; add("Bucket gs://" + b, 0.02 + n * 0.001); });
    return { items: items, total: total };
  };

  /* --------------------------------------------- parsing & errors */
  var BOOL = ["--quiet", "-q", "--allow-unauthenticated", "--no-allow-unauthenticated", "--no-address", "--enabled", "--available", "--async", "--preemptible", "--spot", "--uniform-bucket-level-access", "--recursive", "-r", "-R", "--all", "--help", "-h", "--internal-ip", "--tunnel-through-iap", "--no-user-output-enabled", "--disabled", "--no-disabled", "--keep-disks", "--update-credentials", "--enable-autoscaling", "--no-traffic", "--dry-run"];
  function parse(args) {
    var f = { pos: [], v: {} };
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (/^--[^=]+=/.test(a)) { var e = a.indexOf("="); f.v[a.slice(0, e)] = a.slice(e + 1); }
      else if (a[0] === "-" && a.length > 1) {
        if (BOOL.indexOf(a) >= 0 || i + 1 >= args.length || (args[i + 1][0] === "-" && args[i + 1].length > 1)) f.v[a] = true;
        else f.v[a] = args[++i];
      } else f.pos.push(a);
    }
    f.get = function () { for (var k = 0; k < arguments.length; k++) if (f.v[arguments[k]] !== undefined && f.v[arguments[k]] !== true) return f.v[arguments[k]]; return undefined; };
    f.has = function () { for (var k = 0; k < arguments.length; k++) if (f.v[arguments[k]] !== undefined) return true; return false; };
    f.list = function (n) { var v = f.get(n); return v ? String(v).split(",").map(function (s) { return s.trim(); }).filter(Boolean) : []; };
    f.kv = function (n) { var o = {}; f.list(n).forEach(function (p) { var q = p.split("="); o[q[0]] = q.slice(1).join("="); }); return o; };
    return f;
  }
  function Fail(msg, code) { this.msg = msg; this.code = code == null ? 1 : code; }
  var CUR = "gcloud", f_quiet = false;
  function fail(msg, code) { throw new Fail("ERROR: (" + CUR + ") " + msg, code); }
  function usage(msg) { throw new Fail("ERROR: (" + CUR + ") " + msg, 2); }

  function out(ctx, f, data, cols, single) {
    var filt = f.get("--filter");
    if (filt && Array.isArray(data)) data = DA.gcloudFilter(data, filt);
    var fl = f.get("--flatten");
    if (fl && data) data = flatten(Array.isArray(data) ? data : [data], fl);
    var lim = f.get("--limit"); if (lim && Array.isArray(data)) data = data.slice(0, parseInt(lim, 10));
    var srt = f.get("--sort-by"); if (srt && Array.isArray(data)) { var desc = srt[0] === "~", key = srt.replace(/^~/, ""); data = data.slice().sort(function (a, b) { var x = DA.getPath(a, key), y = DA.getPath(b, key); return (x > y ? 1 : x < y ? -1 : 0) * (desc ? -1 : 1); }); }
    if (Array.isArray(data) && !data.length && !f.get("--format")) { ctx.out("Listed 0 items.", "dim"); return 0; }
    var r = DA.gcloudFormat(data, f.get("--format"), cols, single || (fl ? false : !Array.isArray(data)));
    if (r.err) { E(ctx, r.err); return 1; }
    if (r.lines.length) ctx.out(r.lines);
    return 0;
  }
  function flatten(rows, path) {
    var parts = path.split("[].").length > 1 ? path.split("[].") : [path.replace(/\[\]$/, "")];
    var outer = parts[0], inner = parts[1];
    var res = [];
    rows.forEach(function (r) {
      (r[outer] || []).forEach(function (item) {
        if (inner && Array.isArray(item[inner])) item[inner].forEach(function (m) { var o = JSON.parse(JSON.stringify(r)); o[outer] = Object.assign({}, item); o[outer][inner] = m; res.push(o); });
        else { var o2 = JSON.parse(JSON.stringify(r)); o2[outer] = item; res.push(o2); }
      });
    });
    return res;
  }
  function needAuth(g) { if (!g.account) fail("You do not currently have an active account selected.\nPlease run:\n\n  $ gcloud auth login\n\nto obtain new credentials.\n\nIf you have already logged in with a different account, run:\n\n  $ gcloud config set account ACCOUNT\n\nto select an already authenticated account to use."); }
  function needProject(g, f) {
    needAuth(g);
    var p = f.get("--project") || g.cfg.project;
    if (!p) fail("The required property [project] is not currently set.\nYou may set it for your current workspace by running:\n\n  $ gcloud config set project VALUE\n\nor it can be set temporarily by the environment variable [CLOUDSDK_CORE_PROJECT]");
    if (!g.projects[p]) fail("[" + g.account + "] does not have permission to access projects instance [" + p + "] (or it may not exist): The caller does not have permission. This command is authenticated as " + g.account + " which is the active account specified by the [core/account] property.\n  Hint: list your projects with  gcloud projects list");
    return p;
  }
  function needApi(g, ctx, p, api, retry) {
    if (g.projects[p].apis[api]) return;
    var w = g.w;
    if (f_quiet) fail("PERMISSION_DENIED: " + API_TITLES[api] + " has not been used in project " + g.projects[p].number + " before or it is disabled.\n  Enable it first:  gcloud services enable " + api);
    ctx.out("API [" + api + "] not enabled on project [" + p + "]. Would you like to enable and retry? (this will take a few minutes).", "warn");
    w.pending = { prompt: "(y/N)?  ", fn: function (ans, pctx) {
      if (/^y/i.test(ans.trim())) {
        g.projects[p].apis[api] = 1; w.changed("gcp");
        pctx.out("Enabling service [" + api + "] on project [" + p + "]...", "dim");
        pctx.out("Operation \"operations/acat.p2-" + g.projects[p].number + "-" + DA.hex(8) + "\" finished successfully.", "dim");
        try { var code = retry(pctx); if (code) w.env["?"] = String(code); }
        catch (e) { if (e instanceof Fail) { E(pctx, e.msg); w.env["?"] = String(e.code); } else throw e; }
      } else { E(pctx, "ERROR: (" + CUR + ") PERMISSION_DENIED: " + API_TITLES[api] + " has not been used in project " + g.projects[p].number + " before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/" + api + "/overview?project=" + g.projects[p].number + " then retry.\n  Or run:  gcloud services enable " + api); w.env["?"] = "1"; }
    } };
    throw "pending";
  }
  function confirm(g, ctx, f, text, yes, defYes) {
    if (f.has("--quiet", "-q")) return yes(ctx);
    ctx.out(text);
    g.w.pending = { prompt: "Do you want to continue (" + (defYes === false ? "y/N" : "Y/n") + ")?  ", fn: function (ans, pctx) {
      var a = ans.trim();
      if (/^y/i.test(a) || (a === "" && defYes !== false)) { try { yes(pctx); } catch (e) { if (e instanceof Fail) E(pctx, e.msg); else throw e; } }
      else E(pctx, "ERROR: (" + CUR + ") Aborted by user.");
    } };
    return 0;
  }
  function zoneOf(g, f, name) {
    var z = f.get("--zone") || g.cfg.zone;
    if (!z) fail("Underspecified resource [" + name + "]. Specify the [--zone] flag.\n  Or set a default once:  gcloud config set compute/zone us-central1-a");
    if (ZONES.indexOf(z) < 0) fail("Could not fetch resource:\n - Invalid value for field 'zone': '" + z + "'. Unknown zone.");
    return z;
  }
  function regionOf(g, f) {
    var r = f.get("--region") || g.cfg.region;
    if (!r) usage("Missing required argument [--region]: specify a region, e.g. --region=us-central1, or set one:  gcloud config set run/region us-central1");
    if (REGIONS.indexOf(r) < 0) fail("Invalid region [" + r + "]. Valid regions: " + REGIONS.join(", "));
    return r;
  }
  function selfLink(p, kind, z, n) { return "https://www.googleapis.com/compute/v1/projects/" + p + "/" + (z ? "zones/" + z + "/" : "global/") + kind + "/" + n; }

  /* --------------------------------------------- VM web reachability */
  function fwAllows(pr, inst, port) {
    return Object.keys(pr.firewalls).some(function (k) {
      var r = pr.firewalls[k];
      if (r.disabled || r.direction !== "INGRESS" || r.deny) return false;
      if (r.tags.length && !r.tags.some(function (t) { return inst.tags.indexOf(t) >= 0; })) return false;
      if (!r.src.some(function (s) { return s === "0.0.0.0/0" || /^(203\.0\.113|35\.235\.240)/.test(s); })) return false;
      return r.allow.some(function (a) { var m = /^(tcp|all)(?::(\d+)(?:-(\d+))?)?$/.exec(a); if (!m) return false; if (!m[2]) return true; var lo = +m[2], hi = m[3] ? +m[3] : lo; return port >= lo && port <= hi; });
    });
  }
  function registerVm(g, p, inst) {
    if (!inst.extIp) return;
    var remote = g.w.net.remote;
    var r = { name: inst.name, ping: 22, ports: {}, http: function () {
      if (inst.web && inst.status === "RUNNING") return { status: 200, type: "text/html", body: "<html><body><h1>Hello from " + inst.name + "</h1><p>" + inst.web + " on Compute Engine</p></body></html>", server: inst.web };
      return null;
    } };
    [22, 80, 443, 3389, 8080].forEach(function (port) {
      Object.defineProperty(r.ports, port, { enumerable: true, get: function () {
        var pr = g.projects[p];
        if (!pr || !pr.instances[inst.name] || inst.status !== "RUNNING") return 0;
        if (!fwAllows(pr, inst, port)) return 0;
        return port === 22 ? 1 : (port === 80 && inst.web) ? 1 : 0;
      } });
    });
    remote[inst.extIp] = r;
  }

  /* ============================================== handlers */
  var H = {};
  H["auth login"] = function (f, ctx, g) {
    var w = g.w;
    ctx.out(["Go to the following link in your browser, and complete the sign-in prompts:", "", "    https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=32555940559.apps.googleusercontent.com&scope=openid", "", "(simulated: you signed in as student@academy.dev)", ""], "dim");
    g.account = "student@academy.dev";
    w.fs.mkdirp(w.env.HOME + "/.config/gcloud", w.user);
    w.fs.write(w.env.HOME + "/.config/gcloud/active_config", "default\n");
    w.changed("gcp");
    ctx.out(["You are now logged in as [student@academy.dev].", "Your current project is [" + (g.cfg.project || "None") + "].  You can change this setting by running:", "  $ gcloud config set project PROJECT_ID"]);
    return 0;
  };
  H["auth list"] = function (f, ctx, g) {
    if (!g.account) { ctx.out(["No credentialed accounts.", "", "To login, run:", "  $ gcloud auth login `ACCOUNT`"]); return 0; }
    ctx.out(["      Credentialed Accounts", "ACTIVE  ACCOUNT", "*       " + g.account, "", "To set the active account, run:", "    $ gcloud config set account `ACCOUNT`", ""]); return 0;
  };
  H["auth revoke"] = function (f, ctx, g) { if (!g.account) fail("No credentials available to revoke."); ctx.out("Revoked credentials:\n - " + g.account); g.account = null; g.w.changed("gcp"); return 0; };
  H["auth print-access-token"] = function (f, ctx, g) { needAuth(g); ctx.out("ya29.a0Ad52N3" + DA.rid(60)); return 0; };
  H["auth application-default login"] = function (f, ctx, g) { g.adc = true; ctx.out("Credentials saved to file: [" + g.w.env.HOME + "/.config/gcloud/application_default_credentials.json]\n\nThese credentials will be used by any library that requests Application Default Credentials (ADC)."); return 0; };
  H["init"] = function (f, ctx, g) { ctx.out(["Welcome! This command will take you through the configuration of gcloud.", "(In this simulator, run the three steps yourself:)", "  gcloud auth login", "  gcloud config set project PROJECT_ID", "  gcloud config set compute/zone us-central1-a"]); return 0; };
  H["config set"] = function (f, ctx, g) {
    var k = f.pos[0], v = f.pos[1];
    if (!k || v === undefined) usage("argument SECTION/PROPERTY VALUE: Must be specified.\nUsage: gcloud config set SECTION/PROPERTY VALUE");
    if (k === "project" || k === "core/project") {
      if (!g.projects[v]) { ctx.out("WARNING: [" + (g.account || "(unset)") + "] does not have permission to access projects instance [" + v + "] (or it may not exist): The caller does not have permission. Are you sure you wish to set property [core/project] to " + v + "?", "warn"); }
      g.cfg.project = v; ctx.out("Updated property [core/project].", "dim");
    } else if (k === "compute/zone") { if (ZONES.indexOf(v) < 0) fail("Invalid value for [compute/zone]: " + v); g.cfg.zone = v; ctx.out("Updated property [compute/zone].", "dim"); }
    else if (k === "compute/region" || k === "run/region") { if (REGIONS.indexOf(v) < 0) fail("Invalid value for [" + k + "]: " + v); g.cfg.region = v; ctx.out("Updated property [" + k + "].", "dim"); }
    else if (k === "account" || k === "core/account") { g.account = v; ctx.out("Updated property [core/account].", "dim"); }
    else fail("Section [" + k.split("/")[0] + "] has no property [" + (k.split("/")[1] || k) + "].");
    g.w.changed("gcp"); return 0;
  };
  H["config unset"] = function (f, ctx, g) { var k = (f.pos[0] || "").replace(/^core\//, "").replace(/^compute\//, "").replace(/^run\//, ""); if (g.cfg.hasOwnProperty(k)) g.cfg[k] = null; ctx.out("Unset property [" + f.pos[0] + "].", "dim"); g.w.changed("gcp"); return 0; };
  H["config get-value"] = H["config get"] = function (f, ctx, g) {
    var k = (f.pos[0] || "").replace(/^(core|compute|run)\//, "");
    var v = k === "account" ? g.account : g.cfg[k];
    if (v == null) { E(ctx, "(unset)"); return 0; }
    ctx.out(v); return 0;
  };
  H["config list"] = function (f, ctx, g) {
    var l = [];
    if (g.cfg.region || g.cfg.zone) { l.push("[compute]"); if (g.cfg.region) l.push("region = " + g.cfg.region); if (g.cfg.zone) l.push("zone = " + g.cfg.zone); }
    l.push("[core]"); if (g.account) l.push("account = " + g.account); l.push("disable_usage_reporting = True"); if (g.cfg.project) l.push("project = " + g.cfg.project);
    ctx.out(l); ctx.out(["", "Your active configuration is: [default]"], "dim"); return 0;
  };
  H["projects list"] = function (f, ctx, g) { needAuth(g); return out(ctx, f, Object.keys(g.projects).map(function (p) { return { projectId: p, name: g.projects[p].name, projectNumber: g.projects[p].number, lifecycleState: "ACTIVE" }; }), [["PROJECT_ID", "projectId"], ["NAME", "name"], ["PROJECT_NUMBER", "projectNumber"]]); };
  H["projects describe"] = function (f, ctx, g) { needAuth(g); var p = f.pos[0] || g.cfg.project; if (!g.projects[p]) fail("Project " + p + " not found or permission denied."); return out(ctx, f, { createTime: "2026-01-15T10:00:00.000Z", lifecycleState: "ACTIVE", name: g.projects[p].name, projectId: p, projectNumber: g.projects[p].number }, null, true); };
  H["projects get-iam-policy"] = function (f, ctx, g) {
    needAuth(g); var p = f.pos[0]; if (!g.projects[p]) fail("Project " + p + " not found.");
    return out(ctx, f, { bindings: g.projects[p].iam.map(function (b) { return { members: b.members.slice(), role: b.role }; }), etag: "BwYk" + DA.rid(6), version: 1 }, [["ROLE", "bindings.role"], ["MEMBERS", "bindings.members"]], true);
  };
  function memberOk(g, p, m) {
    if (!/^(user|serviceAccount|group|domain):.+|^allUsers$|^allAuthenticatedUsers$/.test(m)) usage("argument --member: Invalid member [" + m + "]. Use the form user:EMAIL, serviceAccount:EMAIL, group:EMAIL, domain:DOMAIN, allUsers or allAuthenticatedUsers.");
    if (/^serviceAccount:/.test(m)) { var e = m.slice(15); var found = Object.keys(g.projects).some(function (q) { return g.projects[q].sas[e]; }) || /gserviceaccount\.com$/.test(e) && /compute@developer|cloudservices/.test(e); if (!found) fail("INVALID_ARGUMENT: Service account " + e + " does not exist.\n  Hint: create it first:  gcloud iam service-accounts create NAME"); }
  }
  H["projects add-iam-policy-binding"] = function (f, ctx, g) {
    needAuth(g); var p = f.pos[0], m = f.get("--member"), role = f.get("--role");
    if (!g.projects[p]) fail("Project " + p + " not found or permission denied.");
    if (!m || !role) usage("argument --member --role: Must be specified.");
    memberOk(g, p, m);
    if (!/^roles\/[\w.]+$/.test(role)) fail("INVALID_ARGUMENT: Role (" + role + ") does not exist in the resource's hierarchy. Roles look like roles/storage.objectViewer");
    if (m === "allUsers" || m === "allAuthenticatedUsers") fail("FAILED_PRECONDITION: One or more users named in the policy do not belong to a permitted customer, perhaps due to an organization policy (iam.allowedPolicyMemberDomains).");
    var b = g.projects[p].iam.filter(function (x) { return x.role === role; })[0];
    if (!b) { b = { role: role, members: [] }; g.projects[p].iam.push(b); }
    if (b.members.indexOf(m) < 0) b.members.push(m);
    if (/^roles\/(owner|editor)$/.test(role) && /^serviceAccount:/.test(m)) ctx.out("WARNING: " + role + " is a basic role that grants thousands of permissions. Prefer a predefined role such as roles/storage.objectViewer (least privilege).", "warn");
    ctx.out("Updated IAM policy for project [" + p + "].", "dim");
    g.w.changed("gcp");
    return out(ctx, f, { bindings: g.projects[p].iam.map(function (x) { return { members: x.members.slice(), role: x.role }; }), etag: "BwYk" + DA.rid(6), version: 1 }, null, true);
  };
  H["projects remove-iam-policy-binding"] = function (f, ctx, g) {
    needAuth(g); var p = f.pos[0], m = f.get("--member"), role = f.get("--role");
    if (!g.projects[p]) fail("Project " + p + " not found or permission denied.");
    var b = g.projects[p].iam.filter(function (x) { return x.role === role; })[0];
    if (!b || b.members.indexOf(m) < 0) fail("Policy binding with the specified principal, role, and condition not found!");
    b.members.splice(b.members.indexOf(m), 1);
    if (!b.members.length) g.projects[p].iam.splice(g.projects[p].iam.indexOf(b), 1);
    ctx.out("Updated IAM policy for project [" + p + "].", "dim"); g.w.changed("gcp"); return 0;
  };
  H["services list"] = function (f, ctx, g) {
    var p = needProject(g, f), pr = g.projects[p];
    var names = f.has("--available") ? Object.keys(API_TITLES) : Object.keys(pr.apis);
    return out(ctx, f, names.sort().map(function (n) { return { config: { name: n, title: API_TITLES[n] || n }, name: n, state: pr.apis[n] ? "ENABLED" : "DISABLED" }; }), [["NAME", "config.name"], ["TITLE", "config.title"]]);
  };
  H["services enable"] = function (f, ctx, g) {
    var p = needProject(g, f);
    if (!f.pos.length) usage("argument SERVICE: Must be specified.");
    f.pos.forEach(function (s) { if (!API_TITLES[s]) fail("PERMISSION_DENIED: Not found or permission denied for service(s): " + s + ".\n  Hint: names look like compute.googleapis.com — see  gcloud services list --available"); });
    f.pos.forEach(function (s) { g.projects[p].apis[s] = 1; });
    ctx.out("Operation \"operations/acf.p2-" + g.projects[p].number + "-" + DA.hex(8) + "\" finished successfully.", "dim");
    g.w.changed("gcp"); return 0;
  };
  H["services disable"] = function (f, ctx, g) { var p = needProject(g, f); f.pos.forEach(function (s) { delete g.projects[p].apis[s]; }); ctx.out("Operation finished successfully.", "dim"); g.w.changed("gcp"); return 0; };

  /* ---- Compute Engine */
  function instJson(p, i) { return { name: i.name, zone: i.zone, machineType: selfLink(p, "machineTypes", i.zone, i.mt), status: i.status, tags: { items: i.tags }, labels: i.labels, scheduling: { preemptible: !!i.spot, provisioningModel: i.spot ? "SPOT" : "STANDARD" }, networkInterfaces: [{ networkIP: i.ip, accessConfigs: i.extIp ? [{ natIP: i.extIp, name: "external-nat", type: "ONE_TO_ONE_NAT" }] : [] }], disks: [{ boot: true, diskSizeGb: String(i.disk), source: selfLink(p, "disks", i.zone, i.name) }], serviceAccounts: [{ email: i.sa }], metadata: { items: i.meta }, selfLink: selfLink(p, "instances", i.zone, i.name), id: i.id }; }
  var INST_COLS = [["NAME", "name"], ["ZONE", "zone"], ["MACHINE_TYPE", "machineType", function (r) { return r.machineType.split("/").pop(); }], ["PREEMPTIBLE", "x", function (r) { return r.scheduling.preemptible ? "true" : ""; }], ["INTERNAL_IP", "x", function (r) { return r.networkInterfaces[0].networkIP; }], ["EXTERNAL_IP", "x", function (r) { var a = r.networkInterfaces[0].accessConfigs[0]; return a && r.status === "RUNNING" ? a.natIP : ""; }], ["STATUS", "status"]];
  function findInst(g, f, p, name) {
    var pr = g.projects[p], i = pr.instances[name];
    if (!i) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/zones/" + (f.get("--zone") || g.cfg.zone || "?") + "/instances/" + name + "' was not found");
    var z = f.get("--zone") || g.cfg.zone;
    if (z && z !== i.zone) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/zones/" + z + "/instances/" + name + "' was not found\n  (It exists in zone " + i.zone + ". Pass --zone=" + i.zone + ")");
    return i;
  }
  H["compute instances create"] = function (f, ctx, g) {
    var p = needProject(g, f), self = this;
    needApi(g, ctx, p, "compute.googleapis.com", function (c2) { return H["compute instances create"].call(self, f, c2, g); });
    var pr = g.projects[p];
    if (!f.pos.length) usage("argument INSTANCE_NAMES [INSTANCE_NAMES ...]: Must be specified.");
    var z = zoneOf(g, f, f.pos[0]), mt = f.get("--machine-type") || "e2-medium";
    if (!MT[mt]) fail("Could not fetch resource:\n - Invalid value for field 'resource.machineType': 'zones/" + z + "/machineTypes/" + mt + "'. Machine type with name '" + mt + "' does not exist in zone '" + z + "'.\n  Hint: gcloud compute machine-types list --zones=" + z);
    var fam = f.get("--image-family") || "debian-12";
    if (!IMAGES[fam]) fail("Could not fetch resource:\n - The resource 'projects/" + (f.get("--image-project") || "debian-cloud") + "/global/images/family/" + fam + "' was not found");
    if (f.get("--image-project") && f.get("--image-project") !== IMAGES[fam]) fail("Could not fetch resource:\n - The resource 'projects/" + f.get("--image-project") + "/global/images/family/" + fam + "' was not found\n  (Image family " + fam + " lives in project " + IMAGES[fam] + ")");
    var created = [];
    f.pos.forEach(function (name) {
      if (!/^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/.test(name)) fail("Could not fetch resource:\n - Invalid value for field 'resource.name': '" + name + "'. Must be a match of regex '(?:[a-z](?:[-a-z0-9]{0,61}[a-z0-9])?)'\n  (lowercase letters, digits and hyphens; start with a letter)");
      if (pr.instances[name]) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/zones/" + z + "/instances/" + name + "' already exists");
      var meta = f.kv("--metadata"), startup = meta["startup-script"] || "";
      var mf = f.get("--metadata-from-file"); if (mf) { var mm = /startup-script=(\S+)/.exec(mf); if (mm) { var path = g.w.abs(mm[1]); if (!g.w.fs.exists(path)) fail("Unable to read file [" + mm[1] + "]: [Errno 2] No such file or directory: '" + mm[1] + "'"); startup = g.w.fs.read(path); meta["startup-script"] = startup; } }
      var i = pr.instances[name] = { name: name, zone: z, mt: mt, image: fam, status: "PROVISIONING", since: g.w.ticks, tags: f.list("--tags"), labels: f.kv("--labels"), spot: f.has("--spot", "--preemptible"), ip: "10.128.0." + (g.nextIp++), extIp: f.has("--no-address") ? null : "34." + (60 + Math.floor(Math.random() * 100)) + "." + Math.floor(Math.random() * 250) + "." + Math.floor(1 + Math.random() * 250), disk: parseInt(f.get("--boot-disk-size") || "10", 10), sa: f.get("--service-account") || pr.number + "-compute@developer.gserviceaccount.com", meta: Object.keys(meta).map(function (k) { return { key: k, value: meta[k] }; }), id: String(Math.floor(1e18 * Math.random())), web: /nginx/.test(startup) ? "nginx" : /apache2|httpd/.test(startup) ? "Apache" : /http\.server/.test(startup) ? "python" : null };
      registerVm(g, p, i);
      created.push(i);
    });
    g.w.changed("gcp");
    created.forEach(function (i) { ctx.out("Created [" + selfLink(p, "instances", z, i.name) + "].", "dim"); });
    created.forEach(function (i) { i.status = "RUNNING"; });
    var r = out(ctx, f, created.map(function (i) { return instJson(p, i); }), INST_COLS);
    if (!f.get("--service-account") && !f.has("--no-service-account")) ctx.out("(note: the VM runs as the default compute service account, which has the broad Editor role in many projects — production VMs should use a dedicated, least-privilege service account)", "dim");
    return r;
  };
  H["compute instances list"] = function (f, ctx, g) {
    var p = needProject(g, f), pr = g.projects[p];
    if (!pr.apis["compute.googleapis.com"]) { var self = this; needApi(g, ctx, p, "compute.googleapis.com", function (c2) { return H["compute instances list"].call(self, f, c2, g); }); }
    var z = f.get("--zones");
    return out(ctx, f, Object.keys(pr.instances).map(function (k) { return pr.instances[k]; }).filter(function (i) { return !z || z.split(",").indexOf(i.zone) >= 0; }).map(function (i) { return instJson(p, i); }), INST_COLS);
  };
  H["compute instances describe"] = function (f, ctx, g) { var p = needProject(g, f); return out(ctx, f, instJson(p, findInst(g, f, p, f.pos[0])), null, true); };
  H["compute instances stop"] = function (f, ctx, g) {
    var p = needProject(g, f);
    f.pos.forEach(function (n) { var i = findInst(g, f, p, n); if (i.status === "TERMINATED") return; i.status = "STOPPING"; i.since = g.w.ticks; ctx.out("Stopping instance(s) " + n + "...done.", "dim"); ctx.out("Updated [" + selfLink(p, "instances", i.zone, n) + "].", "dim"); });
    g.w.changed("gcp"); return 0;
  };
  H["compute instances start"] = function (f, ctx, g) {
    var p = needProject(g, f);
    f.pos.forEach(function (n) { var i = findInst(g, f, p, n); if (i.status === "RUNNING") return; i.status = "STAGING"; i.since = g.w.ticks - 1; ctx.out("Starting instance(s) " + n + "...done.", "dim"); ctx.out("Updated [" + selfLink(p, "instances", i.zone, n) + "].", "dim"); if (i.extIp) ctx.out("Instance internal IP is " + i.ip + "\nInstance external IP is " + i.extIp); });
    g.w.changed("gcp"); return 0;
  };
  H["compute instances reset"] = function (f, ctx, g) { var p = needProject(g, f); f.pos.forEach(function (n) { var i = findInst(g, f, p, n); i.status = "STAGING"; i.since = g.w.ticks - 1; ctx.out("Updated [" + selfLink(p, "instances", i.zone, n) + "].", "dim"); }); g.w.changed("gcp"); return 0; };
  H["compute instances delete"] = function (f, ctx, g) {
    var p = needProject(g, f), pr = g.projects[p];
    if (!f.pos.length) usage("argument INSTANCE_NAMES [INSTANCE_NAMES ...]: Must be specified.");
    var list = f.pos.map(function (n) { return findInst(g, f, p, n); });
    return confirm(g, ctx, f, "The following instances will be deleted. Any attached disks configured to be auto-deleted will be deleted unless they are attached to any other instances or the `--keep-disks` flag is given and specifies them for keeping. Deleting a disk is irreversible and any data on the disk will be lost.\n" + list.map(function (i) { return " - [" + i.name + "] in [" + i.zone + "]"; }).join("\n") + "\n", function (c) {
      list.forEach(function (i) { delete pr.instances[i.name]; if (i.extIp) delete g.w.net.remote[i.extIp]; c.out("Deleted [" + selfLink(p, "instances", i.zone, i.name) + "].", "dim"); });
      g.w.changed("gcp"); return 0;
    });
  };
  H["compute instances set-machine-type"] = function (f, ctx, g) {
    var p = needProject(g, f), i = findInst(g, f, p, f.pos[0]), mt = f.get("--machine-type");
    if (!mt) usage("argument --machine-type: Must be specified.");
    if (!MT[mt]) fail("Could not fetch resource:\n - Machine type with name '" + mt + "' does not exist in zone '" + i.zone + "'.");
    if (i.status !== "TERMINATED") fail("Could not fetch resource:\n - The resource 'projects/" + p + "/zones/" + i.zone + "/instances/" + i.name + "' is not ready\n  (An instance must be stopped before you change its machine type:  gcloud compute instances stop " + i.name + ")");
    i.mt = mt; g.w.changed("gcp");
    ctx.out("Updated [" + selfLink(p, "instances", i.zone, i.name) + "].", "dim"); return 0;
  };
  H["compute instances add-tags"] = function (f, ctx, g) { var p = needProject(g, f), i = findInst(g, f, p, f.pos[0]); f.list("--tags").forEach(function (t) { if (i.tags.indexOf(t) < 0) i.tags.push(t); }); g.w.changed("gcp"); ctx.out("Updated [" + selfLink(p, "instances", i.zone, i.name) + "].", "dim"); return 0; };
  H["compute instances remove-tags"] = function (f, ctx, g) { var p = needProject(g, f), i = findInst(g, f, p, f.pos[0]), rm = f.list("--tags"); i.tags = i.tags.filter(function (t) { return rm.indexOf(t) < 0; }); g.w.changed("gcp"); ctx.out("Updated [" + selfLink(p, "instances", i.zone, i.name) + "].", "dim"); return 0; };
  H["compute instances add-labels"] = function (f, ctx, g) { var p = needProject(g, f), i = findInst(g, f, p, f.pos[0]), kv = f.kv("--labels"); Object.keys(kv).forEach(function (k) { if (!/^[a-z][a-z0-9_-]{0,62}$/.test(k) || /[A-Z]/.test(kv[k])) fail("Invalid value for field 'labels': label keys and values may contain only lowercase letters, numbers, underscores and dashes."); i.labels[k] = kv[k]; }); g.w.changed("gcp"); ctx.out("Updating labels of instance [" + i.name + "]...done.", "dim"); return 0; };
  H["compute ssh"] = function (f, ctx, g) {
    var p = needProject(g, f), name = (f.pos[0] || "").replace(/^.*@/, ""), i = findInst(g, f, p, name), pr = g.projects[p];
    if (i.status !== "RUNNING") fail("Instance [" + name + "] in zone [" + i.zone + "] is not running (status: " + i.status + "). Start it first.");
    var viaIap = f.has("--tunnel-through-iap") || !i.extIp;
    var ok = viaIap ? Object.keys(pr.firewalls).some(function (k) { var r = pr.firewalls[k]; return !r.disabled && r.allow.some(function (a) { return a === "tcp:22" || a === "tcp" || a === "all"; }) && r.src.some(function (s) { return s === "0.0.0.0/0" || s === "35.235.240.0/20"; }) && (!r.tags.length || r.tags.some(function (t) { return i.tags.indexOf(t) >= 0; })); }) : fwAllows(pr, i, 22);
    if (!ok) { E(ctx, viaIap ? "ERROR: (gcloud.compute.start-iap-tunnel) Error while connecting [4003: 'failed to connect to backend']. You may be able to resolve this by allowing ingress from 35.235.240.0/20 on port 22 (IAP's range)." : "ssh: connect to host " + i.extIp + " port 22: Connection timed out"); if (!viaIap) E(ctx, "ERROR: (gcloud.compute.ssh) [/usr/bin/ssh] exited with return code [255]."); ctx.out("  Hint: list firewall rules with  gcloud compute firewall-rules list", "dim"); return 255; }
    var w = g.w;
    if (!w.fs.exists(w.env.HOME + "/.ssh/google_compute_engine")) { w.fs.mkdirp(w.env.HOME + "/.ssh", w.user); w.fs.write(w.env.HOME + "/.ssh/google_compute_engine", "-----BEGIN OPENSSH PRIVATE KEY-----\n(simulated)\n-----END OPENSSH PRIVATE KEY-----\n", { mode: 384 }); w.fs.write(w.env.HOME + "/.ssh/google_compute_engine.pub", "ssh-rsa AAAAB3Nza " + w.user + "\n"); ctx.out("WARNING: The private SSH key file for gcloud does not exist.\nWARNING: Generating SSH key pair for you... done.\nUpdating project ssh metadata...done.", "warn"); }
    var c = f.get("--command");
    if (c) { ctx.out(/hostname/.test(c) ? name : /uptime/.test(c) ? " 09:30:01 up 2 min,  0 users,  load average: 0.08, 0.03, 0.01" : /systemctl.*nginx|curl.*localhost/.test(c) ? (i.web ? "active" : "inactive") : "(ran on " + name + ")"); return 0; }
    ctx.out(["Linux " + name + " 6.1.0-28-cloud-amd64 #1 SMP PREEMPT_DYNAMIC Debian x86_64", "", "student@" + name + ":~$ (simulated remote shell — connection closed)", "Connection to " + (viaIap ? "compute." + i.id : i.extIp) + " closed."], "dim");
    return 0;
  };
  H["compute machine-types list"] = function (f, ctx, g) { needProject(g, f); var z = f.get("--zones") || g.cfg.zone || "us-central1-a"; return out(ctx, f, Object.keys(MT).map(function (m) { return { name: m, zone: z, guestCpus: MT[m][0], memoryGb: MT[m][1], hourly: "$" + MT[m][2].toFixed(4) }; }), [["NAME", "name"], ["ZONE", "zone"], ["CPUS", "guestCpus"], ["MEMORY_GB", "memoryGb"], ["ON_DEMAND_PER_HOUR", "hourly"]]); };
  H["compute zones list"] = function (f, ctx, g) { needProject(g, f); return out(ctx, f, ZONES.map(function (z) { return { name: z, region: z.replace(/-\w$/, ""), status: "UP" }; }), [["NAME", "name"], ["REGION", "region"], ["STATUS", "status"]]); };
  H["compute regions list"] = function (f, ctx, g) { needProject(g, f); return out(ctx, f, REGIONS.map(function (r) { return { name: r, status: "UP" }; }), [["NAME", "name"], ["STATUS", "status"]]); };
  H["compute images list"] = function (f, ctx, g) { needProject(g, f); return out(ctx, f, Object.keys(IMAGES).map(function (i) { return { name: i + "-v20261201", project: IMAGES[i], family: i, status: "READY" }; }), [["NAME", "name"], ["PROJECT", "project"], ["FAMILY", "family"], ["STATUS", "status"]]); };
  function fwJson(r) { return { name: r.name, network: r.network, direction: r.direction, priority: r.priority, allowed: r.allow.map(function (a) { var q = a.split(":"); return q[1] ? { IPProtocol: q[0], ports: [q[1]] } : { IPProtocol: q[0] }; }), denied: r.deny ? r.deny.map(function (a) { return { IPProtocol: a.split(":")[0] }; }) : undefined, sourceRanges: r.src, targetTags: r.tags.length ? r.tags : undefined, disabled: !!r.disabled, _allow: r.allow.join(","), _deny: (r.deny || []).join(",") }; }
  var FW_COLS = [["NAME", "name"], ["NETWORK", "network"], ["DIRECTION", "direction"], ["PRIORITY", "priority"], ["ALLOW", "_allow"], ["DENY", "_deny"], ["DISABLED", "x", function (r) { return r.disabled ? "True" : "False"; }]];
  H["compute firewall-rules list"] = function (f, ctx, g) {
    var p = needProject(g, f), pr = g.projects[p];
    var r = out(ctx, f, Object.keys(pr.firewalls).sort().map(function (k) { return fwJson(pr.firewalls[k]); }), FW_COLS);
    if (!f.get("--format")) ctx.out(["", "To show all fields of the firewall, please show in JSON format: --format=json", "To show all fields in table format, please see the examples in --help."], "dim");
    return r;
  };
  H["compute firewall-rules describe"] = function (f, ctx, g) { var p = needProject(g, f), r = g.projects[p].firewalls[f.pos[0]]; if (!r) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/global/firewalls/" + f.pos[0] + "' was not found"); var j = fwJson(r); delete j._allow; delete j._deny; return out(ctx, f, j, null, true); };
  H["compute firewall-rules create"] = function (f, ctx, g) {
    var p = needProject(g, f), pr = g.projects[p], n = f.pos[0];
    if (!n) usage("argument NAME: Must be specified.");
    if (pr.firewalls[n]) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/global/firewalls/" + n + "' already exists");
    var allow = f.list("--allow"), deny = f.list("--deny");
    if (!allow.length && !deny.length) usage("Exactly one of (--action | --allow) must be specified.\n  Example: --allow=tcp:80");
    allow.concat(deny).forEach(function (a) { if (!/^(tcp|udp|icmp|all|esp|ah|sctp)(:\d+(-\d+)?)?$/.test(a)) fail("Invalid value for field 'resource.allowed[0].IPProtocol': '" + a + "'. Use the form tcp:80 or tcp:8000-8100 or icmp."); });
    var r = pr.firewalls[n] = { name: n, network: f.get("--network") || "default", direction: (f.get("--direction") || "INGRESS").toUpperCase(), priority: parseInt(f.get("--priority") || "1000", 10), allow: allow, deny: deny.length ? deny : null, src: f.list("--source-ranges").length ? f.list("--source-ranges") : ["0.0.0.0/0"], tags: f.list("--target-tags"), disabled: false };
    if (!f.get("--source-ranges")) ctx.out("WARNING: no --source-ranges given, so this rule applies to 0.0.0.0/0 (the whole internet).", "warn");
    if (!r.tags.length) ctx.out("(note: no --target-tags, so this rule applies to EVERY VM in network " + r.network + ")", "dim");
    ctx.out("Creating firewall...⠹Created [" + selfLink(p, "firewalls", null, n) + "].", "dim"); ctx.out("Creating firewall...done.", "dim");
    g.w.changed("gcp");
    return out(ctx, f, [fwJson(r)], [["NAME", "name"], ["NETWORK", "network"], ["DIRECTION", "direction"], ["PRIORITY", "priority"], ["ALLOW", "_allow"], ["DENY", "_deny"], ["DISABLED", "x", function (x) { return x.disabled ? "True" : "False"; }]]);
  };
  H["compute firewall-rules update"] = function (f, ctx, g) {
    var p = needProject(g, f), r = g.projects[p].firewalls[f.pos[0]];
    if (!r) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/global/firewalls/" + f.pos[0] + "' was not found");
    if (f.get("--source-ranges")) r.src = f.list("--source-ranges");
    if (f.get("--allow")) r.allow = f.list("--allow");
    if (f.get("--target-tags")) r.tags = f.list("--target-tags");
    if (f.get("--priority")) r.priority = parseInt(f.get("--priority"), 10);
    if (f.has("--disabled")) r.disabled = f.v["--disabled"] !== "false";
    if (f.has("--no-disabled")) r.disabled = false;
    g.w.changed("gcp"); ctx.out("Updated [" + selfLink(p, "firewalls", null, r.name) + "].", "dim"); return 0;
  };
  H["compute firewall-rules delete"] = function (f, ctx, g) {
    var p = needProject(g, f), pr = g.projects[p];
    f.pos.forEach(function (n) { if (!pr.firewalls[n]) fail("Could not fetch resource:\n - The resource 'projects/" + p + "/global/firewalls/" + n + "' was not found"); });
    return confirm(g, ctx, f, "The following firewalls will be deleted:\n" + f.pos.map(function (n) { return " - [" + n + "]"; }).join("\n") + "\n", function (c) { f.pos.forEach(function (n) { delete pr.firewalls[n]; c.out("Deleted [" + selfLink(p, "firewalls", null, n) + "].", "dim"); }); g.w.changed("gcp"); return 0; });
  };

  /* ---- Cloud Storage (shared by gcloud storage and gsutil) */
  function bucketName(u) { var m = /^gs:\/\/([^/]+)\/?(.*)$/.exec(u || ""); return m ? { b: m[1], o: m[2] } : null; }
  var ST = {
    mb: function (ctx, g, url, opts) {
      var bn = bucketName(url); if (!bn) throw new Fail("ERROR: invalid bucket URL: " + url + " (use gs://NAME)", 1);
      var n = bn.b;
      if (!/^[a-z0-9][-a-z0-9_.]{1,61}[a-z0-9]$/.test(n) || /goog/.test(n)) throw new Fail("ERROR: (gcloud.storage.buckets.create) HTTPError 400: Invalid bucket name: '" + n + "'. Names: 3-63 chars, lowercase letters, digits, dashes, underscores, dots; must not contain 'goog'.", 1);
      if (TAKEN[n] || g.buckets[n]) throw new Fail("ERROR: (gcloud.storage.buckets.create) HTTPError 409: The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.\n  Hint: prefix it with your project id, e.g. gs://" + (g.cfg.project || "myproj") + "-" + n, 1);
      g.buckets[n] = { name: n, project: g.cfg.project, location: (opts.location || "US").toUpperCase(), objects: {}, public: false, ubla: !!opts.ubla, pap: opts.pap || "inherited", iam: [], versioning: false, created: g.w.ticks };
      ctx.out("Creating " + url.replace(/\/?$/, "/") + "...", "dim");
      g.w.changed("gcp");
      return 0;
    },
    ls: function (ctx, g, url, long) {
      if (!url) { var bs = Object.keys(g.buckets).filter(function (b) { return g.buckets[b].project === g.cfg.project; }); bs.forEach(function (b) { ctx.out("gs://" + b + "/"); }); return 0; }
      var bn = bucketName(url), b = bn && g.buckets[bn.b];
      if (!b) throw new Fail("ERROR: (gcloud.storage.ls) gs://" + (bn ? bn.b : url) + " not found: 404.", 1);
      var keys = Object.keys(b.objects).sort().filter(function (k) { return k.indexOf(bn.o) === 0; });
      if (!keys.length && bn.o) throw new Fail("ERROR: (gcloud.storage.ls) One or more URLs matched no objects.", 1);
      var seen = {};
      keys.forEach(function (k) { var rest = k.slice(bn.o.length).replace(/^\//, ""), dir = rest.indexOf("/"); var line = dir >= 0 ? "gs://" + b.name + "/" + (bn.o ? bn.o.replace(/\/?$/, "/") : "") + rest.slice(0, dir + 1) : "gs://" + b.name + "/" + k; if (seen[line]) return; seen[line] = 1; ctx.out(long && dir < 0 ? DA.pad(String(b.objects[k].length), 10) + "  2026-12-12T09:30:01Z  " + line : line); });
      if (long) ctx.out("TOTAL: " + keys.length + " objects, " + keys.reduce(function (s, k) { return s + b.objects[k].length; }, 0) + " bytes", "dim");
      return 0;
    },
    cp: function (ctx, g, src, dst, recursive) {
      var w = g.w, s = bucketName(src), d = bucketName(dst);
      if (!src || !dst) throw new Fail("ERROR: (gcloud.storage.cp) argument SOURCE DESTINATION: Must be specified.", 2);
      if (!s && d) {
        var b = g.buckets[d.b]; if (!b) throw new Fail("ERROR: (gcloud.storage.cp) gs://" + d.b + " not found: 404. (Create it with gcloud storage buckets create gs://" + d.b + ")", 1);
        var abs = w.abs(src), node = w.fs.get(abs);
        if (!node) throw new Fail("ERROR: (gcloud.storage.cp) The following URLs matched no objects or files:\n-" + src, 1);
        if (node.type === "dir") {
          if (!recursive) throw new Fail("ERROR: (gcloud.storage.cp) " + src + " is a directory. Use -r to copy it.", 1);
          var base = abs.split("/").pop(), files = w.fs.walk(abs).filter(function (r) { var n2 = w.fs.get(abs + "/" + r); return n2 && n2.type === "file"; });
          files.forEach(function (r) { var key = (d.o ? d.o.replace(/\/?$/, "/") : "") + base + "/" + r; b.objects[key] = w.fs.read(abs + "/" + r); ctx.out("Copying file://" + abs + "/" + r + " to gs://" + d.b + "/" + key, "dim"); });
          ctx.out("  Completed files " + files.length + "/" + files.length + " | " + files.reduce(function (t, r) { return t + w.fs.read(abs + "/" + r).length; }, 0) + "B", "dim");
        } else {
          var key2 = !d.o || /\/$/.test(d.o) ? d.o + abs.split("/").pop() : d.o;
          b.objects[key2] = node.content; ctx.out("Copying file://" + abs + " to gs://" + d.b + "/" + key2, "dim"); ctx.out("  Completed files 1/1 | " + node.content.length + "B", "dim");
        }
        w.changed("gcp"); return 0;
      }
      if (s && !d) {
        var b2 = g.buckets[s.b]; if (!b2 || b2.objects[s.o] == null) throw new Fail("ERROR: (gcloud.storage.cp) The following URLs matched no objects or files:\n-" + src, 1);
        var target = w.abs(dst); if (w.fs.get(target) && w.fs.get(target).type === "dir") target += "/" + s.o.split("/").pop();
        w.fs.write(target, b2.objects[s.o], { owner: w.user }); ctx.out("Copying " + src + " to file://" + target, "dim"); return 0;
      }
      if (s && d) { var b3 = g.buckets[s.b], b4 = g.buckets[d.b]; if (!b3 || b3.objects[s.o] == null || !b4) throw new Fail("ERROR: (gcloud.storage.cp) The following URLs matched no objects or files:\n-" + src, 1); b4.objects[!d.o || /\/$/.test(d.o) ? d.o + s.o.split("/").pop() : d.o] = b3.objects[s.o]; w.changed("gcp"); ctx.out("Copying " + src + " to " + dst, "dim"); return 0; }
      throw new Fail("ERROR: (gcloud.storage.cp) At least one of SOURCE or DESTINATION must be a gs:// URL.", 1);
    },
    rm: function (ctx, g, url, recursive) {
      var bn = bucketName(url), b = bn && g.buckets[bn.b];
      if (!b) throw new Fail("ERROR: (gcloud.storage.rm) gs://" + (bn ? bn.b : url) + " not found: 404.", 1);
      if (!bn.o) {
        if (!recursive) throw new Fail("ERROR: (gcloud.storage.rm) Bucket gs://" + b.name + " requires -r / --recursive to delete (that deletes every object AND the bucket).", 1);
        Object.keys(b.objects).forEach(function (k) { ctx.out("Removing gs://" + b.name + "/" + k + "...", "dim"); });
        delete g.buckets[b.name]; ctx.out("Removing gs://" + b.name + "/...", "dim"); g.w.changed("gcp"); return 0;
      }
      var keys = Object.keys(b.objects).filter(function (k) { return k === bn.o || (recursive && k.indexOf(bn.o.replace(/\/?$/, "/")) === 0) || (/\*$/.test(bn.o) && k.indexOf(bn.o.slice(0, -1)) === 0); });
      if (!keys.length) throw new Fail("ERROR: (gcloud.storage.rm) The following URLs matched no objects or files:\n-" + url, 1);
      keys.forEach(function (k) { delete b.objects[k]; ctx.out("Removing gs://" + b.name + "/" + k + "...", "dim"); });
      g.w.changed("gcp"); return 0;
    },
    bind: function (ctx, g, url, member, role) {
      var bn = bucketName(url), b = bn && g.buckets[bn.b];
      if (!b) throw new Fail("ERROR: (gcloud.storage.buckets.add-iam-policy-binding) gs://" + (bn ? bn.b : url) + " not found: 404.", 1);
      if ((member === "allUsers" || member === "allAuthenticatedUsers") && b.pap === "enforced") throw new Fail("ERROR: (gcloud.storage.buckets.add-iam-policy-binding) HTTPError 412: The member bindings allUsers and allAuthenticatedUsers are not allowed since public access prevention is enforced.", 1);
      var x = b.iam.filter(function (e) { return e.role === role; })[0]; if (!x) { x = { role: role, members: [] }; b.iam.push(x); }
      if (x.members.indexOf(member) < 0) x.members.push(member);
      if (member === "allUsers" && /objectViewer|storage\.(legacyObjectReader|objectAdmin|admin)/.test(role)) { b.public = true; ctx.out("WARNING: gs://" + b.name + " is now readable by ANYONE on the internet (allUsers). Only do this for a public website or public assets.", "warn"); }
      g.w.changed("gcp");
      return 0;
    },
    unbind: function (ctx, g, url, member, role) {
      var bn = bucketName(url), b = bn && g.buckets[bn.b];
      if (!b) throw new Fail("ERROR: gs://" + (bn ? bn.b : url) + " not found: 404.", 1);
      b.iam.forEach(function (e) { if (!role || e.role === role) e.members = e.members.filter(function (m) { return m !== member; }); });
      b.iam = b.iam.filter(function (e) { return e.members.length; });
      if (member === "allUsers") b.public = b.iam.some(function (e) { return e.members.indexOf("allUsers") >= 0; });
      g.w.changed("gcp"); return 0;
    }
  };
  function stProj(g, f) { needProject(g, f); }
  function wrapSt(fn) { return function (f, ctx, g) { stProj(g, f); return fn(f, ctx, g); }; }
  H["storage buckets create"] = wrapSt(function (f, ctx, g) { return ST.mb(ctx, g, f.pos[0], { location: f.get("--location", "-l"), ubla: f.has("--uniform-bucket-level-access"), pap: f.has("--public-access-prevention") ? "enforced" : "inherited" }); });
  H["storage buckets list"] = wrapSt(function (f, ctx, g) { return out(ctx, f, Object.keys(g.buckets).filter(function (b) { return g.buckets[b].project === g.cfg.project; }).map(function (b) { var x = g.buckets[b]; return { name: b, location: x.location, storage_url: "gs://" + b + "/", public_access_prevention: x.pap, uniform_bucket_level_access: x.ubla }; }), [["NAME", "name"], ["LOCATION", "location"], ["PUBLIC_ACCESS_PREVENTION", "public_access_prevention"]]); });
  H["storage buckets describe"] = wrapSt(function (f, ctx, g) { var bn = bucketName(f.pos[0]), b = bn && g.buckets[bn.b]; if (!b) fail("gs://" + (bn ? bn.b : f.pos[0]) + " not found: 404."); return out(ctx, f, { name: b.name, location: b.location, storage_url: "gs://" + b.name + "/", public_access_prevention: b.pap, uniform_bucket_level_access: b.ubla, versioning_enabled: b.versioning }, null, true); });
  H["storage buckets update"] = wrapSt(function (f, ctx, g) { var bn = bucketName(f.pos[0]), b = bn && g.buckets[bn.b]; if (!b) fail("gs://" + (bn ? bn.b : f.pos[0]) + " not found: 404."); if (f.has("--public-access-prevention")) { b.pap = "enforced"; if (b.public) { b.public = false; ctx.out("(public access is now blocked, even though an allUsers binding exists)", "dim"); } } if (f.has("--no-public-access-prevention")) b.pap = "inherited"; if (f.has("--versioning")) b.versioning = true; if (f.has("--uniform-bucket-level-access")) b.ubla = true; ctx.out("Updating gs://" + b.name + "/...", "dim"); ctx.out("  Completed 1", "dim"); g.w.changed("gcp"); return 0; });
  H["storage buckets delete"] = wrapSt(function (f, ctx, g) { var bn = bucketName(f.pos[0]), b = bn && g.buckets[bn.b]; if (!b) fail("gs://" + (bn ? bn.b : f.pos[0]) + " not found: 404."); if (Object.keys(b.objects).length) fail("HTTPError 409: The bucket you tried to delete is not empty.\n  Hint: gcloud storage rm -r gs://" + b.name); delete g.buckets[b.name]; ctx.out("Removing gs://" + b.name + "/...", "dim"); g.w.changed("gcp"); return 0; });
  H["storage buckets add-iam-policy-binding"] = wrapSt(function (f, ctx, g) { if (!f.get("--member") || !f.get("--role")) usage("argument --member --role: Must be specified."); ST.bind(ctx, g, f.pos[0], f.get("--member"), f.get("--role")); var b = g.buckets[bucketName(f.pos[0]).b]; return out(ctx, f, { bindings: b.iam, etag: "CAI=" }, null, true); });
  H["storage buckets remove-iam-policy-binding"] = wrapSt(function (f, ctx, g) { return ST.unbind(ctx, g, f.pos[0], f.get("--member"), f.get("--role")); });
  H["storage buckets get-iam-policy"] = wrapSt(function (f, ctx, g) { var bn = bucketName(f.pos[0]), b = bn && g.buckets[bn.b]; if (!b) fail("gs://" + (bn ? bn.b : f.pos[0]) + " not found: 404."); return out(ctx, f, { bindings: [{ role: "roles/storage.legacyBucketOwner", members: ["projectEditor:" + b.project, "projectOwner:" + b.project] }].concat(b.iam), etag: "CAI=" }, null, true); });
  H["storage ls"] = wrapSt(function (f, ctx, g) { return ST.ls(ctx, g, f.pos[0], f.has("-l", "--long")); });
  H["storage cp"] = wrapSt(function (f, ctx, g) { return ST.cp(ctx, g, f.pos[0], f.pos[1], f.has("-r", "-R", "--recursive")); });
  H["storage rm"] = wrapSt(function (f, ctx, g) { return ST.rm(ctx, g, f.pos[0], f.has("-r", "-R", "--recursive")); });
  H["storage cat"] = wrapSt(function (f, ctx, g) { var bn = bucketName(f.pos[0]), b = bn && g.buckets[bn.b]; if (!b || b.objects[bn.o] == null) fail("The following URLs matched no objects or files:\n-" + f.pos[0]); ctx.out(b.objects[bn.o].replace(/\n$/, "")); return 0; });

  /* ---- IAM */
  H["iam service-accounts create"] = function (f, ctx, g) {
    var p = needProject(g, f), n = f.pos[0];
    if (!n) usage("argument NAME: Must be specified.");
    if (!/^[a-z]([-a-z0-9]{4,28}[a-z0-9])$/.test(n)) usage("argument NAME: Bad value [" + n + "]: Service account name must be between 6 and 30 characters (inclusive), must begin with a lowercase letter, and consist of lowercase alphanumeric characters that can be separated by hyphens.");
    var email = n + "@" + p + ".iam.gserviceaccount.com";
    if (g.projects[p].sas[email]) fail("Service account " + n + " already exists within project projects/" + p + ".");
    g.projects[p].sas[email] = { email: email, name: n, display: f.get("--display-name") || "", keys: [], disabled: false };
    ctx.out("Created service account [" + n + "].", "dim"); g.w.changed("gcp"); return 0;
  };
  H["iam service-accounts list"] = function (f, ctx, g) { var p = needProject(g, f), pr = g.projects[p]; var list = [{ displayName: "Compute Engine default service account", email: pr.number + "-compute@developer.gserviceaccount.com", disabled: false }].concat(Object.keys(pr.sas).map(function (e) { return { displayName: pr.sas[e].display, email: e, disabled: pr.sas[e].disabled }; })); return out(ctx, f, list, [["DISPLAY NAME", "displayName"], ["EMAIL", "email"], ["DISABLED", "x", function (r) { return r.disabled ? "True" : "False"; }]]); };
  function findSa(g, p, e) { var sa = g.projects[p].sas[e]; if (!sa) fail("NOT_FOUND: Unknown service account " + e + ".\n  Hint: gcloud iam service-accounts list"); return sa; }
  H["iam service-accounts delete"] = function (f, ctx, g) { var p = needProject(g, f), sa = findSa(g, p, f.pos[0]); return confirm(g, ctx, f, "You are about to delete service account [" + sa.email + "].\n", function (c) { delete g.projects[p].sas[sa.email]; c.out("deleted service account [" + sa.email + "]", "dim"); g.w.changed("gcp"); return 0; }); };
  H["iam service-accounts disable"] = function (f, ctx, g) { var p = needProject(g, f), sa = findSa(g, p, f.pos[0]); sa.disabled = true; ctx.out("Disabled service account [" + sa.email + "].", "dim"); g.w.changed("gcp"); return 0; };
  H["iam service-accounts keys create"] = function (f, ctx, g) {
    var p = needProject(g, f), file = f.pos[0], e = f.get("--iam-account");
    if (!file || !e) usage("argument OUTPUT-FILE --iam-account: Must be specified.");
    var sa = findSa(g, p, e), kid = DA.hex(40);
    sa.keys.push({ id: kid, created: g.w.ticks });
    g.w.fs.write(g.w.abs(file), JSON.stringify({ type: "service_account", project_id: p, private_key_id: kid, private_key: "-----BEGIN PRIVATE KEY-----\n(simulated)\n-----END PRIVATE KEY-----\n", client_email: e }, null, 2) + "\n", { owner: g.w.user, mode: 384 });
    ctx.out("created key [" + kid + "] of type [json] as [" + file + "] for [" + e + "]", "dim");
    ctx.out("WARNING: service account keys are long-lived secrets. Never commit " + file + " to git; prefer Workload Identity / attached service accounts, and delete the key when done:  gcloud iam service-accounts keys delete " + kid.slice(0, 8) + "... --iam-account " + e, "warn");
    g.w.changed("gcp"); return 0;
  };
  H["iam service-accounts keys list"] = function (f, ctx, g) { var p = needProject(g, f), sa = findSa(g, p, f.get("--iam-account")); return out(ctx, f, sa.keys.map(function (k) { return { name: k.id, validAfterTime: "2026-12-12T09:30:01Z", validBeforeTime: "9999-12-31T23:59:59Z", keyType: "USER_MANAGED" }; }), [["KEY_ID", "name"], ["CREATED_AT", "validAfterTime"], ["EXPIRES_AT", "validBeforeTime"], ["DISABLED", "x", function () { return "False"; }]]); };
  H["iam service-accounts keys delete"] = function (f, ctx, g) { var p = needProject(g, f), sa = findSa(g, p, f.get("--iam-account")), id = f.pos[0]; var k = sa.keys.filter(function (x) { return x.id === id || x.id.indexOf(id) === 0; })[0]; if (!k) fail("NOT_FOUND: Key " + id + " not found."); return confirm(g, ctx, f, "You are about to delete key [" + k.id + "] for service account [" + sa.email + "].\n", function (c) { sa.keys.splice(sa.keys.indexOf(k), 1); c.out("deleted key [" + k.id + "] for service account [" + sa.email + "]", "dim"); g.w.changed("gcp"); return 0; }); };
  H["iam roles list"] = function (f, ctx, g) { needAuth(g); return out(ctx, f, ["roles/owner", "roles/editor", "roles/viewer", "roles/storage.objectViewer", "roles/storage.objectAdmin", "roles/compute.instanceAdmin.v1", "roles/container.developer", "roles/run.invoker", "roles/logging.logWriter", "roles/secretmanager.secretAccessor"].map(function (r) { return { name: r, title: r.split("/")[1] }; }), [["NAME", "name"], ["TITLE", "title"]]); };

  /* ---- GKE */
  function clJson(p, c) { return { name: c.name, location: c.loc, currentMasterVersion: c.version, endpoint: c.endpoint, currentNodeCount: c.autopilot ? 0 : c.nodes, status: "RUNNING", autopilot: { enabled: !!c.autopilot }, nodePools: c.autopilot ? [] : [{ name: "default-pool", config: { machineType: c.mt }, initialNodeCount: c.nodes, autoscaling: c.autoscale ? { enabled: true, minNodeCount: c.autoscale[0], maxNodeCount: c.autoscale[1] } : {} }], selfLink: "https://container.googleapis.com/v1/projects/" + p + "/locations/" + c.loc + "/clusters/" + c.name }; }
  var CL_COLS = [["NAME", "name"], ["LOCATION", "location"], ["MASTER_VERSION", "currentMasterVersion"], ["MASTER_IP", "endpoint"], ["MACHINE_TYPE", "x", function (r) { return r.nodePools.length ? r.nodePools[0].config.machineType : ""; }], ["NODE_VERSION", "currentMasterVersion"], ["NUM_NODES", "x", function (r) { return r.autopilot.enabled ? "" : String(r.currentNodeCount); }], ["STATUS", "status"]];
  function mkCluster(f, ctx, g, auto) {
    var p = needProject(g, f), self = this;
    needApi(g, ctx, p, "container.googleapis.com", function (c2) { return mkCluster.call(self, f, c2, g, auto); });
    var pr = g.projects[p], n = f.pos[0];
    if (!n) usage("argument NAME: Must be specified.");
    if (!/^[a-z]([-a-z0-9]{0,38}[a-z0-9])?$/.test(n)) fail("ResponseError: code=400, message=Invalid cluster name \"" + n + "\": must match regex ^[a-z](?:[-a-z0-9]{0,38}[a-z0-9])?$.");
    if (pr.clusters[n]) fail("ResponseError: code=409, message=Already exists: projects/" + p + "/locations/" + pr.clusters[n].loc + "/clusters/" + n + ".");
    var loc = auto ? regionOf(g, f) : (f.get("--region") || zoneOf(g, f, n));
    var mt = f.get("--machine-type") || "e2-medium";
    if (!MT[mt]) fail("ResponseError: code=400, message=Invalid machine type " + mt + ".");
    var c = pr.clusters[n] = { name: n, loc: loc, autopilot: auto, nodes: auto ? 3 : parseInt(f.get("--num-nodes") || "3", 10) * (f.get("--region") ? 3 : 1), mt: auto ? "e2-standard-2" : mt, version: "1.30.6-gke.1125000", endpoint: "34." + (100 + Math.floor(Math.random() * 100)) + "." + Math.floor(Math.random() * 250) + "." + Math.floor(Math.random() * 250), hash: DA.hex(8), autoscale: f.has("--enable-autoscaling") ? [parseInt(f.get("--min-nodes") || "1", 10), parseInt(f.get("--max-nodes") || "5", 10)] : null };
    ctx.out(auto ? "Creating cluster " + n + " in " + loc + "... Cluster is being configured (Autopilot: Google manages the nodes; you pay per Pod)...done." : "Default change: VPC-native is the default mode during cluster creation for versions greater than 1.21.0-gke.1500.\nCreating cluster " + n + " in " + loc + "... Cluster is being health-checked (master is healthy)...done.", "dim");
    ctx.out("Created [" + clJson(p, c).selfLink + "].", "dim");
    ctx.out("To inspect the contents of your cluster, go to: https://console.cloud.google.com/kubernetes/workload_/gcloud/" + loc + "/" + n + "?project=" + p, "dim");
    ctx.out("kubeconfig entry generated for " + n + ".", "dim");
    getCreds(g, p, c);
    g.w.changed("gcp");
    return out(ctx, f, [clJson(p, c)], CL_COLS);
  }
  function getCreds(g, p, c) {
    var nodes = [];
    var count = c.autopilot ? 2 : c.nodes;
    for (var i = 0; i < count; i++) nodes.push(c.autopilot ? "gk3-" + c.name + "-pool-1-" + c.hash.slice(0, 8) + "-" + DA.rid(4).toLowerCase() : "gke-" + c.name + "-default-pool-" + c.hash.slice(0, 8) + "-" + "abcdefghjk".split("").map(function (ch, j) { return "bcdfghjkmn"[(i * 7 + j * 3) % 10]; }).join("").slice(0, 4));
    var ctxName = "gke_" + p + "_" + c.loc + "_" + c.name;
    var k = DA.k8sUseCluster(g.w, ctxName, { server: "https://" + c.endpoint, nodes: nodes, managed: c.autopilot ? "gke-autopilot" : "gke" });
    k.available = true;
    var w = g.w; w.fs.mkdirp(w.env.HOME + "/.kube", w.user);
    w.fs.write(w.env.HOME + "/.kube/config", "apiVersion: v1\nclusters:\n- cluster:\n    server: https://" + c.endpoint + "\n  name: " + ctxName + "\ncontexts:\n- context:\n    cluster: " + ctxName + "\n    user: " + ctxName + "\n  name: " + ctxName + "\ncurrent-context: " + ctxName + "\nkind: Config\nusers:\n- name: " + ctxName + "\n  user:\n    exec:\n      command: gke-gcloud-auth-plugin\n", { mode: 384 });
    return ctxName;
  }
  function findCl(g, f, p) { var c = g.projects[p].clusters[f.pos[0]]; if (!c) fail("ResponseError: code=404, message=Not found: projects/" + p + "/locations/" + (f.get("--zone", "--region") || g.cfg.zone || "-") + "/clusters/" + f.pos[0] + ".\n  Hint: gcloud container clusters list"); var l = f.get("--zone", "--region") || (c.autopilot ? g.cfg.region : g.cfg.zone); if (l && l !== c.loc) fail("ResponseError: code=404, message=Not found: projects/" + p + "/locations/" + l + "/clusters/" + c.name + ".\n  (The cluster is in " + c.loc + ". Pass --" + (/-\w$/.test(c.loc) ? "zone" : "region") + "=" + c.loc + ")"); return c; }
  H["container clusters create"] = function (f, ctx, g) { return mkCluster.call(this, f, ctx, g, false); };
  H["container clusters create-auto"] = function (f, ctx, g) { return mkCluster.call(this, f, ctx, g, true); };
  H["container clusters list"] = function (f, ctx, g) { var p = needProject(g, f), pr = g.projects[p]; return out(ctx, f, Object.keys(pr.clusters).map(function (k) { return clJson(p, pr.clusters[k]); }), CL_COLS); };
  H["container clusters describe"] = function (f, ctx, g) { var p = needProject(g, f); return out(ctx, f, clJson(p, findCl(g, f, p)), null, true); };
  H["container clusters get-credentials"] = function (f, ctx, g) { var p = needProject(g, f), c = findCl(g, f, p); ctx.out("Fetching cluster endpoint and auth data.", "dim"); getCreds(g, p, c); ctx.out("kubeconfig entry generated for " + c.name + ".", "dim"); return 0; };
  H["container clusters resize"] = function (f, ctx, g) {
    var p = needProject(g, f), c = findCl(g, f, p), n = parseInt(f.get("--num-nodes"), 10);
    if (c.autopilot) fail("ResponseError: code=400, message=Autopilot clusters do not support resizing node pools: Google manages nodes for you. Scale your Deployments instead.");
    if (isNaN(n)) usage("argument --num-nodes: Must be specified.");
    return confirm(g, ctx, f, "Pool [default-pool] for [" + c.name + "] will be resized to " + n + " node(s) in each zone it spans.\n", function (cx) {
      c.nodes = n; var ctxName = "gke_" + p + "_" + c.loc + "_" + c.name, k = g.w.k8sAll && g.w.k8sAll[ctxName];
      if (k) { var cur = k.nodes.length; for (var i = cur; i < n; i++) k.nodes.push({ name: "gke-" + c.name + "-default-pool-" + c.hash.slice(0, 8) + "-" + DA.rid(4).toLowerCase(), role: "<none>", ready: true, schedulable: true, cpu: 2000, mem: 4096 }); if (n < cur) k.nodes = k.nodes.slice(0, n); g.w.changed("k8s"); }
      cx.out("Resizing " + c.name + "...done.", "dim"); cx.out("Updated [" + clJson(p, c).selfLink + "].", "dim"); g.w.changed("gcp"); return 0;
    });
  };
  H["container clusters delete"] = function (f, ctx, g) {
    var p = needProject(g, f), c = findCl(g, f, p);
    return confirm(g, ctx, f, "The following clusters will be deleted.\n - [" + c.name + "] in [" + c.loc + "]\n", function (cx) { delete g.projects[p].clusters[c.name]; DA.k8sDropCluster(g.w, "gke_" + p + "_" + c.loc + "_" + c.name); cx.out("Deleting cluster " + c.name + "...done.", "dim"); cx.out("Deleted [" + clJson(p, c).selfLink + "].", "dim"); g.w.changed("gcp"); return 0; });
  };

  /* ---- Cloud Run */
  function runJson(p, s) { return { apiVersion: "serving.knative.dev/v1", kind: "Service", metadata: { name: s.name, namespace: g_num(p), labels: { "cloud.googleapis.com/location": s.region } }, spec: { template: { spec: { containers: [{ image: s.image, ports: [{ containerPort: s.port }] }] } } }, status: { url: s.url, latestReadyRevisionName: s.name + "-" + pad5(s.rev) + "-" + s.revHash, conditions: [{ type: "Ready", status: "True" }] }, _public: s.public }; }
  function pad5(n) { return ("00000" + n).slice(-5); }
  var _numCache = {};
  function g_num(p) { return _numCache[p] || p; }
  H["run deploy"] = function (f, ctx, g) {
    var p = needProject(g, f), self = this;
    needApi(g, ctx, p, "run.googleapis.com", function (c2) { return H["run deploy"].call(self, f, c2, g); });
    var pr = g.projects[p], n = f.pos[0];
    if (!n) usage("argument SERVICE: Must be specified.");
    if (!/^[a-z]([-a-z0-9]{0,47}[a-z0-9])?$/.test(n)) fail("Invalid service name [" + n + "]. Service name must use only lowercase alphanumeric characters and dashes. Cannot begin or end with a dash, and cannot be longer than 49 characters.");
    var img = f.get("--image");
    if (!img && f.get("--source")) img = "us-central1-docker.pkg.dev/" + p + "/cloud-run-source-deploy/" + n;
    if (!img) usage("Missing required argument [--image]: Requires a container image to deploy (e.g. `us-docker.pkg.dev/cloudrun/container/hello:latest`) if no build source is provided.");
    var region = regionOf(g, f);
    var key = /cloudrun\/(container\/)?hello/.test(img) ? "hello" : /(^|\/)(nginx)(:|$)/.test(img) ? "nginx" : /(^|\/)(httpd)(:|$)/.test(img) ? "httpd" : /orders-api/.test(img) ? "orders-api" : /source-deploy/.test(img) ? "hello" : null;
    _numCache[p] = pr.number;
    var ex = pr.runs[n], rev = ex ? ex.rev + 1 : 1, revName = n + "-" + pad5(rev) + "-" + DA.rid(3).toLowerCase();
    ctx.out("Deploying container to Cloud Run service [" + n + "] in project [" + p + "] region [" + region + "]", "dim");
    if (!key) { E(ctx, ["X Deploying... Revision '" + revName + "' is not ready and cannot serve traffic. Image '" + img + "' not found.", "ERROR: (gcloud.run.deploy) Revision '" + revName + "' is not ready and cannot serve traffic. Image '" + img + "' not found.", "  Hint: push the image to Artifact Registry first, or try us-docker.pkg.dev/cloudrun/container/hello"].join("\n")); return 1; }
    var port = parseInt(f.get("--port") || "8080", 10);
    if (RUN_IMAGES[key].port !== port) { E(ctx, ["X Deploying... Revision '" + revName + "' is not ready and cannot serve traffic.", "ERROR: (gcloud.run.deploy) Revision '" + revName + "' is not ready and cannot serve traffic. The user-provided container failed to start and listen on the port defined provided by the PORT=" + port + " environment variable within the allocated timeout. This can happen when the container port is misconfigured or if the timeout is too short.", "", "Logs URL: https://console.cloud.google.com/logs/viewer?project=" + p + "&resource=cloud_run_revision/service_name/" + n + "/revision_name/" + revName, "  Hint: this image listens on port " + RUN_IMAGES[key].port + ". Redeploy with --port=" + RUN_IMAGES[key].port + "."].join("\n")); return 1; }
    var url = ex ? ex.url : "https://" + n + "-" + pr.number.slice(0, 10) + "." + region + ".run.app";
    var pub = f.has("--allow-unauthenticated") ? true : f.has("--no-allow-unauthenticated") ? false : ex ? ex.public : false;
    var s = pr.runs[n] = { name: n, region: region, image: img, port: port, rev: rev, revHash: revName.split("-").pop(), url: url, public: pub, key: key, env: f.kv("--set-env-vars"), deployedAt: g.w.ticks, history: (ex && ex.history || []).concat([revName]) };
    var host = url.replace("https://", ""), ip = ex && g.w.net.dns[host] || "34.143.72." + (2 + Object.keys(pr.runs).length);
    g.w.net.dns[host] = ip;
    g.w.net.remote[ip] = { name: host, ping: 14, ports: { 80: 1, 443: 1 }, http: function (req) {
      var cur = g.projects[p] && g.projects[p].runs[n];
      if (!cur) return { status: 404, type: "text/html", body: "<html><body>Error: Page not found. The requested URL was not found on this server.</body></html>" };
      if (!cur.public) return { status: 403, type: "text/html", body: "<html><head><title>403 Forbidden</title></head><body><h1>Error: Forbidden</h1><h2>Your client does not have permission to get URL <code>" + req.path + "</code> from this server.</h2></body></html>" };
      var im = RUN_IMAGES[cur.key];
      return { status: 200, type: im.type, body: im.body, server: "Google Frontend" };
    } };
    if (!f.has("--allow-unauthenticated") && !f.has("--no-allow-unauthenticated") && !ex) ctx.out("(no --allow-unauthenticated: the service is private. Only callers with roles/run.invoker can reach it.)", "dim");
    ctx.out(["OK Deploying" + (ex ? "" : " new service") + "... Done.", "  OK Creating Revision...", "  OK Routing traffic..." + (pub ? "\n  OK Setting IAM Policy..." : ""), "Done.", "Service [" + n + "] revision [" + revName + "] has been deployed and is serving 100 percent of traffic.", "Service URL: " + url]);
    g.w.changed("gcp"); return 0;
  };
  function findRun(g, f, p) { var s = g.projects[p].runs[f.pos[0]]; if (!s) fail("Cannot find service [" + f.pos[0] + "]\n  Hint: gcloud run services list"); return s; }
  H["run services list"] = function (f, ctx, g) { var p = needProject(g, f), pr = g.projects[p]; return out(ctx, f, Object.keys(pr.runs).map(function (k) { return runJson(p, pr.runs[k]); }), [["", "x", function () { return "✔"; }], ["SERVICE", "metadata.name"], ["REGION", "metadata.labels.cloud.googleapis.com/location", function (r) { return r.metadata.labels["cloud.googleapis.com/location"]; }], ["URL", "status.url"], ["LAST DEPLOYED BY", "x", function () { return g.account; }], ["LAST DEPLOYED AT", "x", function () { return "2026-12-12T09:30:01Z"; }]]); };
  H["run services describe"] = function (f, ctx, g) {
    var p = needProject(g, f), s = findRun(g, f, p);
    if (f.get("--format")) { var j = runJson(p, s); delete j._public; return out(ctx, f, j, null, true); }
    ctx.out(["✔ Service " + s.name + " in region " + s.region, "", "URL:     " + s.url, "Ingress: all", "Traffic:", "  100% LATEST (currently " + s.name + "-" + pad5(s.rev) + "-" + s.revHash + ")", "", "Last updated on 2026-12-12T09:30:01Z by " + g.account + ":", "  Revision " + s.name + "-" + pad5(s.rev) + "-" + s.revHash, "  Container None", "    Image:           " + s.image, "    Port:            " + s.port, "    Memory:          512Mi", "    CPU:             1000m", "  Service account:   " + g.projects[p].number + "-compute@developer.gserviceaccount.com", "  Concurrency:       80", "  Max instances:     100", "  Timeout:           300s", "  Authentication:    " + (s.public ? "Allow unauthenticated" : "Require authentication")]);
    return 0;
  };
  H["run services delete"] = function (f, ctx, g) { var p = needProject(g, f), s = findRun(g, f, p); return confirm(g, ctx, f, "Service [" + s.name + "] will be deleted.\n", function (c) { delete g.projects[p].runs[s.name]; c.out("Deleted service [" + s.name + "].", "dim"); g.w.changed("gcp"); return 0; }); };
  H["run services add-iam-policy-binding"] = function (f, ctx, g) { var p = needProject(g, f), s = findRun(g, f, p); if (f.get("--member") === "allUsers" && f.get("--role") === "roles/run.invoker") s.public = true; ctx.out("Updated IAM policy for service [" + s.name + "].", "dim"); g.w.changed("gcp"); return out(ctx, f, { bindings: [{ members: [f.get("--member")], role: f.get("--role") }], etag: "BwYk" }, null, true); };
  H["run services remove-iam-policy-binding"] = function (f, ctx, g) { var p = needProject(g, f), s = findRun(g, f, p); if (f.get("--member") === "allUsers") s.public = false; ctx.out("Updated IAM policy for service [" + s.name + "].", "dim"); g.w.changed("gcp"); return 0; };
  H["run services update"] = function (f, ctx, g) { var p = needProject(g, f), s = findRun(g, f, p); var kv = f.kv("--update-env-vars"); Object.keys(kv).forEach(function (k) { s.env[k] = kv[k]; }); s.rev++; s.revHash = DA.rid(3).toLowerCase(); s.history = (s.history || []).concat([s.name + "-" + pad5(s.rev) + "-" + s.revHash]); ctx.out("Service [" + s.name + "] revision [" + s.name + "-" + pad5(s.rev) + "-" + s.revHash + "] has been deployed and is serving 100 percent of traffic.\nService URL: " + s.url); g.w.changed("gcp"); return 0; };
  H["run revisions list"] = function (f, ctx, g) { var p = needProject(g, f), pr = g.projects[p], rows = []; Object.keys(pr.runs).forEach(function (k) { var s = pr.runs[k]; if (f.get("--service") && f.get("--service") !== k) return; var hist = s.history || [k + "-" + pad5(s.rev) + "-" + s.revHash]; hist.slice().reverse().forEach(function (name, i) { rows.push({ name: name, service: k, active: i === 0 ? "yes" : "", deployed: "2026-12-12T09:30:01Z" }); }); }); return out(ctx, f, rows, [["", "x", function () { return "✔"; }], ["REVISION", "name"], ["ACTIVE", "active"], ["SERVICE", "service"], ["DEPLOYED", "deployed"]]); };

  /* ---- billing-ish helper */
  H["billing estimate"] = function (f, ctx, g) { var m = g.monthly(); m.items.forEach(function (i) { ctx.out(DA.pad("$" + i[1].toFixed(2), 10) + i[0]); }); ctx.out("Estimated monthly: $" + m.total.toFixed(2), "warn"); return 0; };

  /* ============================================== gcloud */
  var KEYS = Object.keys(H).sort(function (a, b) { return b.split(" ").length - a.split(" ").length; });
  var TOP = { auth: "Manage oauth2 credentials for the Google Cloud CLI.", config: "View and edit Google Cloud CLI properties.", projects: "Create and manage project access policies.", services: "List, enable and disable APIs and services.", compute: "Create and manipulate Compute Engine resources.", storage: "Create and manage Cloud Storage buckets and objects.", iam: "Manage IAM service accounts and keys.", container: "Deploy and manage clusters of machines for running containers (GKE).", run: "Manage your Cloud Run applications.", init: "Initialize or reinitialize gcloud." };
  cmd("gcloud", function (args, ctx) {
    var w = ctx.world, g = w.gcp;
    if (!args.length || args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
      ctx.out(["Usage: gcloud [optional flags] <group> | <command>", "  group may be           " + Object.keys(TOP).filter(function (k) { return k !== "init"; }).join(" | "), "  command may be         init | version | info", "", "For detailed information on this command and its flags, run:", "  gcloud GROUP --help", ""]);
      Object.keys(TOP).forEach(function (k) { ctx.out("    " + DA.pad(k, 12) + TOP[k], "dim"); });
      return 0;
    }
    if (args[0] === "version" || args[0] === "--version") { ctx.out(["Google Cloud SDK 502.0.0", "bq 2.1.9", "core 2026.12.06", "gcloud-crc32c 1.0.0", "gsutil 5.33"]); return 0; }
    if (args[0] === "info") { ctx.out(["Google Cloud SDK [502.0.0]", "", "Account: [" + (g.account || "None") + "]", "Project: [" + (g.cfg.project || "None") + "]", "", "Current Properties:", "  [core]", "    account: [" + (g.account || "") + "]", "    project: [" + (g.cfg.project || "") + "]", "  [compute]", "    zone: [" + (g.cfg.zone || "") + "]", "    region: [" + (g.cfg.region || "") + "]"]); return 0; }
    var words = args.filter(function (a) { return a[0] !== "-"; });
    var path = null;
    for (var i = 0; i < KEYS.length; i++) { var k = KEYS[i].split(" "); if (k.every(function (p, j) { return words[j] === p; })) { path = KEYS[i]; break; } }
    if (!path) {
      if (!TOP[args[0]]) {
        var near = Object.keys(TOP).filter(function (t) { return DA.lev ? DA.lev(t, args[0]) <= 2 : t[0] === args[0][0]; })[0];
        E(ctx, "ERROR: (gcloud) Invalid choice: '" + args[0] + "'." + (near ? "\nMaybe you meant:\n  gcloud " + near : "") + "\n\nTo search the help text of gcloud commands, run:\n  gcloud help -- SEARCH_TERMS");
        return 2;
      }
      var depth = 1; while (depth < words.length && KEYS.some(function (k2) { return k2.indexOf(words.slice(0, depth + 1).join(" ")) === 0; })) depth++;
      var prefix = words.slice(0, depth).join(" ");
      var subs = {}; KEYS.forEach(function (k2) { if (k2.indexOf(prefix + " ") === 0) subs[k2.slice(prefix.length + 1).split(" ")[0]] = 1; });
      var bad = words[depth];
      E(ctx, "ERROR: (gcloud." + words.slice(0, depth).join(".") + ") " + (bad ? "Invalid choice: '" + bad + "'." : "Command name argument expected.") + "\n\nAvailable " + (Object.keys(subs).length ? "commands/groups" : "") + " for [gcloud " + prefix + "]:\n\n      " + Object.keys(subs).sort().join(", ") + "\n\nFor detailed information on this command and its flags, run:\n  gcloud " + prefix + " --help");
      return 2;
    }
    var n = path.split(" ").length, rest = [], seen = 0;
    args.forEach(function (a) { if (seen < n && a === path.split(" ")[seen]) { seen++; return; } rest.push(a); });
    var f = parse(rest);
    CUR = "gcloud." + path.replace(/ /g, ".");
    f_quiet = f.has("--quiet", "-q");
    try { return H[path](f, ctx, g); }
    catch (e) {
      if (e === "pending") return 0;
      if (e instanceof Fail) { E(ctx, e.msg); return e.code; }
      throw e;
    }
  }, { help: "control Google Cloud", group: "Cloud" });

  /* ============================================== gsutil (classic) */
  cmd("gsutil", function (args, ctx) {
    var w = ctx.world, g = w.gcp, sub = args[0];
    var f = parse(args.slice(1));
    CUR = "gsutil";
    try {
      if (!sub) { ctx.out(["Usage: gsutil [-D] [-DD] [-h header]... [-i service_account] [-m] [-o section:flag=value]... [-q] [-u user_project] [command [opts...] args...]", "Commands: mb ls cp rm rb cat iam versioning", "(Google now recommends  gcloud storage ...  — same ideas, faster.)"]); return 0; }
      if (!g.account) throw new Fail("ServiceException: 401 Anonymous caller does not have storage.objects.list access to the Google Cloud Storage bucket. Permission 'storage.objects.list' denied on resource (or it may not exist).\n  Hint: run  gcloud auth login", 1);
      if (!g.cfg.project) throw new Fail("CommandException: No project specified. Set one with  gcloud config set project PROJECT_ID", 1);
      if (sub === "mb") { ST.mb(ctx, g, f.pos[0], { location: f.get("-l") }); return 0; }
      if (sub === "ls") return ST.ls(ctx, g, f.pos[0], f.has("-l"));
      if (sub === "cp") return ST.cp(ctx, g, f.pos[0], f.pos[1], f.has("-r", "-R"));
      if (sub === "rm") return ST.rm(ctx, g, f.pos[0], f.has("-r", "-R"));
      if (sub === "rb") { var bn = bucketName(f.pos[0]); if (!bn || !g.buckets[bn.b]) throw new Fail("BucketNotFoundException: 404 " + f.pos[0] + " bucket does not exist.", 1); if (Object.keys(g.buckets[bn.b].objects).length) throw new Fail("BadRequestException: 409 The bucket you tried to delete is not empty.", 1); delete g.buckets[bn.b]; ctx.out("Removing gs://" + bn.b + "/...", "dim"); w.changed("gcp"); return 0; }
      if (sub === "cat") { var c = bucketName(f.pos[0]), b = c && g.buckets[c.b]; if (!b || b.objects[c.o] == null) throw new Fail("CommandException: No URLs matched: " + f.pos[0], 1); ctx.out(b.objects[c.o].replace(/\n$/, "")); return 0; }
      if (sub === "iam" && f.pos[0] === "ch") {
        var spec = f.pos[1], url = f.pos[2], neg = f.has("-d");
        if (neg) { var dm = spec.split(":")[0]; ST.unbind(ctx, g, f.get("-d") === true ? url : f.get("-d").indexOf("gs://") === 0 ? url : f.pos[1], dm === "allUsers" ? "allUsers" : spec, null); return 0; }
        var m = /^(allUsers|allAuthenticatedUsers|(?:user|serviceAccount|group):[^:]+):(\w+)$/.exec(spec || "");
        if (!m) throw new Fail("CommandException: Incorrect member type for binding " + spec + "\n  Example: gsutil iam ch allUsers:objectViewer gs://BUCKET", 1);
        return ST.bind(ctx, g, url, m[1], "roles/storage." + m[2]);
      }
      if (sub === "iam" && f.pos[0] === "get") { var bb = bucketName(f.pos[1]); var x = bb && g.buckets[bb.b]; if (!x) throw new Fail("BucketNotFoundException: 404 bucket does not exist.", 1); ctx.out(JSON.stringify({ bindings: x.iam, etag: "CAI=" }, null, 2)); return 0; }
      if (sub === "versioning" && f.pos[0] === "set") { var vb = bucketName(f.pos[2]); if (!vb || !g.buckets[vb.b]) throw new Fail("BucketNotFoundException: 404", 1); g.buckets[vb.b].versioning = f.pos[1] === "on"; ctx.out("Enabling versioning for gs://" + vb.b + "/...", "dim"); w.changed("gcp"); return 0; }
      throw new Fail("CommandException: Invalid command \"" + sub + "\".", 1);
    } catch (e) {
      if (e instanceof Fail) { E(ctx, e.msg.replace(/^ERROR: \(gsutil\) /, "")); return e.code; }
      throw e;
    }
  }, { help: "Cloud Storage (classic CLI)", group: "Cloud" });

  DA.completers = DA.completers || {};
  DA.completers.gcloud = function (parts) {
    var typed = parts.slice(1, -1).join(" ");
    var opts = {};
    KEYS.forEach(function (k) { if (!typed || k.indexOf(typed + " ") === 0) { var next = k.slice(typed ? typed.length + 1 : 0).split(" ")[0]; if (next) opts[next] = 1; } });
    return Object.keys(opts).sort();
  };
})();
