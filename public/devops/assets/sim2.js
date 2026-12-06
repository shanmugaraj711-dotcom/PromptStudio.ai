/* sim2.js — DevOps Kit scenario engine v2.
 *
 * Layered on the existing practice shell (engine/sim.js, untouched):
 * sim.js still executes commands and owns the world state; sim2 adds
 * scenario authoring in JSON, Check-button validation against final
 * state, specific diagnostics, 3-tier hints, a visual state panel,
 * reset, and localStorage progress.
 *
 * Checks grade STATE, not keystrokes, so every valid path passes:
 *   STATE_MATCH     predicates over the world (containers, redis, k8s)
 *   OUTPUT_CONTAINS regex over command output
 *   COMMAND_USED    regex over the command history (used sparingly,
 *                   only where the command itself is the lesson)
 *   SEQUENCE        commands in order
 * Every failed check returns a diagnostic naming the gap.
 *
 * sim2 also corrects a few places where the v1 shell is thinner than
 * the real tools, without changing sim.js: docker create, a real
 * docker ps table, port bindings in docker inspect, curl to a bound
 * port, attached docker run, and Kubernetes pods that keep crashing
 * until the deployment's DB_HOST is actually fixed.
 *
 * Honest labelling: every v2 page shows "Practice simulation" — the
 * terminal mimics real tool output; nothing real runs.
 */
(function (global) {
  'use strict';

  /* ---------------- small utilities ---------------- */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function padRight(s, n) {
    s = String(s);
    while (s.length < n) s += ' ';
    return s;
  }

  function fakeId(seed, len) {
    var h = 0, out = '', chars = '0123456789abcdef', i;
    for (i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    for (i = 0; i < (len || 12); i++) {
      h = (h * 1103515245 + 12345) >>> 0;
      out += chars[h % 16];
    }
    return out;
  }

  function getPath(obj, path) {
    var parts = String(path).split('.'), cur = obj, i;
    for (i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function statusWord(s) {
    if (s === 'up') return 'running';
    if (s === 'stopped') return 'stopped';
    if (s === 'down') return 'created (not started)';
    return String(s);
  }

  function formatValue(v, path) {
    if (v === undefined || v === null) return 'nothing';
    if (Array.isArray(v)) {
      if (!v.length) return 'no ports';
      if (v[0] && typeof v[0] === 'object' && 'host' in v[0]) {
        return v.map(function (p) {
          return (p.host === null ? 'random' : p.host) + '->' + p.container;
        }).join(', ');
      }
      return v.join(', ');
    }
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (path && /\.status$/.test(path)) return statusWord(v);
    return String(v);
  }

  function renderTemplate(msg, view) {
    return String(msg).replace(/\{([^}]+)\}/g, function (m, path) {
      return formatValue(getPath(view, path), path);
    });
  }

  /* ---------------- scenario runner ---------------- */

  function createRunner(scenario, SHELL) {
    var shell, w, meta, history, taskIndex, hintsUsed, attached, finished;

    function setup() {
      shell = SHELL.createShell({ world: clone(scenario.world || {}), steps: [] });
      w = shell.getWorld();
      meta = { portSpecs: {}, detached: {}, images: {}, createdLabel: {}, seq: 0 };
      history = [];
      taskIndex = 0;
      hintsUsed = {};
      attached = null;
      finished = false;
      applyInitialState(scenario.initialState || {});
    }

    function applyInitialState(init) {
      var name, c, specs;
      for (name in (init.containers || {})) {
        c = init.containers[name];
        specs = (c.ports || []).map(function (p) {
          return { host: p.host, container: p.container };
        });
        var existing = w.containers[name] || { project: '', role: null };
        existing.status = c.status === 'running' ? 'up'
          : c.status === 'created' ? 'down' : 'stopped';
        if (c.image) existing.image = c.image;
        existing.ports = specs.filter(function (p) { return p.host !== null; })
          .map(function (p) { return String(p.host); });
        w.containers[name] = existing;
        meta.portSpecs[name] = specs;
        meta.detached[name] = c.detached !== false;
        if (c.image) meta.images[name] = c.image;
        if (c.created) meta.createdLabel[name] = c.created;
        if (existing.status === 'up') {
          existing.ports.forEach(function (hp) { w.ports[hp] = name; });
        }
      }
      for (name in (init.redisKeys || {})) {
        if (!w.redis[name]) continue;
        for (var k in init.redisKeys[name]) {
          w.redis[name].keys[k] = { v: String(init.redisKeys[name][k]) };
        }
      }
      for (name in (init.k8sDeployments || {})) {
        var dep = w.k8s.deployments[name];
        if (!dep) continue;
        var over = init.k8sDeployments[name];
        for (var f in over) dep[f] = over[f];
      }
      for (name in (init.k8sPods || {})) {
        var pod = w.k8s.pods[name];
        if (!pod) continue;
        var pover = init.k8sPods[name];
        for (var pf in pover) pod[pf] = pover[pf];
      }
      for (var path in (init.files || {})) {
        w.fileContents[path] = init.files[path];
      }
    }

    /* ----- state view: what checks and the panel read ----- */

    function portSpecsOf(name) {
      if (meta.portSpecs[name]) return meta.portSpecs[name];
      var c = w.containers[name];
      if (!c) return [];
      return (c.ports || []).map(function (hp) {
        return { host: parseInt(hp, 10), container: null };
      });
    }

    function buildView() {
      var view = { containers: {}, redis: {}, k8s: { pods: {}, deployments: {}, services: {} }, ports: {} };
      var name, c, specs, store, pod, dep, svc;
      for (name in w.containers) {
        c = w.containers[name];
        specs = portSpecsOf(name);
        view.containers[name] = {
          exists: true,
          name: name,
          status: c.status,
          running: c.status === 'up',
          image: c.image || meta.images[name] || null,
          ports: specs,
          hostPorts: specs.filter(function (p) { return p.host !== null; })
            .map(function (p) { return p.host; }),
          detached: meta.detached[name] === undefined ? null : meta.detached[name],
          bound: specs.some(function (p) {
            return p.host !== null && w.ports[String(p.host)] === name;
          })
        };
      }
      for (name in w.redis) {
        store = w.redis[name];
        var keys = {};
        for (var k in store.keys) {
          keys[k] = { value: store.keys[k].v, exists: true };
        }
        view.redis[name] = {
          exists: true,
          name: name,
          role: store.replica_of ? 'replica' : 'primary',
          replicaOf: store.replica_of || null,
          keys: keys,
          keyNames: Object.keys(keys),
          keyCount: Object.keys(keys).length
        };
      }
      for (name in w.k8s.pods) {
        pod = w.k8s.pods[name];
        view.k8s.pods[name] = {
          exists: true, name: name, status: pod.status, ready: pod.ready,
          restarts: pod.restarts, deployment: pod.deployment, image: pod.image,
          running: pod.status === 'Running'
        };
      }
      for (name in w.k8s.deployments) {
        dep = w.k8s.deployments[name];
        view.k8s.deployments[name] = {
          exists: true, name: name, image: dep.image, ready: dep.ready,
          replicas: dep.replicas, env: dep.env || {}
        };
      }
      for (name in w.k8s.services) {
        svc = w.k8s.services[name];
        view.k8s.services[name] = {
          exists: true, name: name, type: svc.type, ports: svc.ports
        };
      }
      for (name in w.ports) view.ports[name] = w.ports[name];
      return view;
    }

    /* ----- predicates + checks ----- */

    function evalPred(pred, view) {
      if (pred.cmd) return commandUsed(pred.cmd, 'any');
      if (pred.output) return outputContains(pred.output, 'any');
      var path = pred.path, val;
      if (/\.exists$/.test(path)) {
        val = getPath(view, path.slice(0, -7)) !== undefined;
      } else {
        val = getPath(view, path);
      }
      switch (pred.op || 'eq') {
        case 'eq': return val === pred.value;
        case 'neq': return val !== pred.value;
        case 'exists': return val !== undefined;
        case 'absent': return val === undefined;
        case 'truthy': return !!val;
        case 'falsy': return !val;
        case 'includes':
          return Array.isArray(val) && val.indexOf(pred.value) >= 0;
        case 'gte': return typeof val === 'number' && val >= pred.value;
        case 'lte': return typeof val === 'number' && val <= pred.value;
        case 'matches':
          return val !== undefined && new RegExp(pred.value, 'i').test(String(val));
        case 'portMap':
          return Array.isArray(val) && val.some(function (p) {
            return p.host === pred.value.host && p.container === pred.value.container;
          });
        default: return false;
      }
    }

    function evalPreds(preds, view) {
      return (preds || []).every(function (p) { return evalPred(p, view); });
    }

    function describePred(pred, view) {
      var val = getPath(view, pred.path);
      return pred.path + ' should be ' + formatValue(pred.value, pred.path) +
        ', found ' + formatValue(val, pred.path) + '.';
    }

    function commandUsed(pattern, since) {
      var re = new RegExp(pattern, 'i');
      return history.some(function (h) {
        if (since === 'task' && h.taskIndex !== taskIndex) return false;
        return re.test(h.norm);
      });
    }

    function outputContains(pattern, scope) {
      var re = new RegExp(pattern, 'i');
      var entries = history;
      if (scope === 'last') entries = history.slice(-1);
      else if (scope === 'task') {
        entries = history.filter(function (h) { return h.taskIndex === taskIndex; });
      }
      return entries.some(function (h) {
        return h.lines.some(function (l) { return re.test(l); });
      });
    }

    function sequenceUsed(patterns) {
      var idx = -1;
      return patterns.every(function (p) {
        var re = new RegExp(p, 'i');
        for (var i = idx + 1; i < history.length; i++) {
          if (re.test(history[i].norm)) { idx = i; return true; }
        }
        return false;
      });
    }

    function failMessageFor(check, view) {
      var d = check.diagnose || [];
      for (var i = 0; i < d.length; i++) {
        if (evalPreds(d[i].when, view)) return renderTemplate(d[i].message, view);
      }
      if (check.failMessage) return renderTemplate(check.failMessage, view);
      if (check.type === 'STATE_MATCH') {
        var bad = (check.all || []).filter(function (p) { return !evalPred(p, view); })[0];
        if (bad) return describePred(bad, view);
      }
      return 'Not yet — the state does not match what this task needs.';
    }

    function evalCheck(check, view) {
      var pass = false;
      if (check.type === 'STATE_MATCH') pass = evalPreds(check.all, view);
      else if (check.type === 'OUTPUT_CONTAINS') pass = outputContains(check.pattern, check.scope || 'any');
      else if (check.type === 'COMMAND_USED') pass = commandUsed(check.pattern, check.since || 'any');
      else if (check.type === 'SEQUENCE') pass = sequenceUsed(check.commands || []);
      return {
        type: check.type,
        pass: pass,
        message: pass
          ? (check.passMessage || 'Correct.')
          : failMessageFor(check, view)
      };
    }

    function evalTask(i) {
      var view = buildView();
      var task = scenario.tasks[i];
      if (!task) return { pass: true, results: [] };
      var results = task.checks.map(function (c) { return evalCheck(c, view); });
      return {
        pass: results.every(function (r) { return r.pass; }),
        results: results
      };
    }

    function check() {
      if (finished) return { pass: true, finished: true, results: [] };
      var res = evalTask(taskIndex);
      var out = {
        pass: res.pass,
        results: res.results,
        taskIndex: taskIndex,
        advanced: false,
        finished: false
      };
      if (res.pass) {
        taskIndex++;
        out.advanced = true;
        if (taskIndex >= scenario.tasks.length) {
          finished = true;
          out.finished = true;
        }
      }
      return out;
    }

    function hint() {
      var task = scenario.tasks[taskIndex];
      if (!task) return null;
      var used = hintsUsed[task.id] || 0;
      if (used >= (task.hints || []).length) return null;
      hintsUsed[task.id] = used + 1;
      return {
        tier: used + 1,
        total: task.hints.length,
        text: task.hints[used],
        more: used + 1 < task.hints.length
      };
    }

    /* ----- command layer: delegate to sim.js, correct the thin spots ----- */

    function okOut(lines) { return { lines: lines, kind: 'out' }; }
    function errOut(lines) { return { lines: lines, kind: 'err' }; }

    function aliasNorm(norm) {
      return norm
        .replace(/^docker container (ls|ps)\b/, 'docker ps')
        .replace(/^docker container (run|create|inspect|rm|stop|start|logs|exec)\b/, 'docker $1')
        .replace(/^docker image ls\b/, 'docker images');
    }

    function parsePortValue(v) {
      var parts = String(v).replace(/\/tcp$/i, '').split(':');
      if (parts.length === 1) return { host: null, container: parseInt(parts[0], 10) };
      return {
        host: parseInt(parts[parts.length - 2], 10),
        container: parseInt(parts[parts.length - 1], 10)
      };
    }

    function parseRunArgs(args) {
      var out = { name: null, image: null, ports: [], detached: false };
      for (var i = 0; i < args.length; i++) {
        var a = args[i];
        if (a === '--name' && args[i + 1]) { out.name = args[i + 1]; i++; }
        else if (a.indexOf('--name=') === 0) out.name = a.slice(7);
        else if (a === '-p' || a === '--publish') {
          if (args[i + 1]) { out.ports.push(parsePortValue(args[i + 1])); i++; }
        }
        else if (a.indexOf('--publish=') === 0) out.ports.push(parsePortValue(a.slice(10)));
        else if (a === '-d' || a === '--detach') out.detached = true;
        else if (a === '-e' || a === '--env' || a === '-v' || a === '--volume' ||
                 a === '--network' || a === '--restart' || a === '-w' || a === '--workdir') i++;
        else if (/^-[a-zA-Z]+$/.test(a) && a.length > 1) {
          if (a.indexOf('d') >= 0) out.detached = true;
          var pi = a.indexOf('p');
          if (pi >= 0) {
            var rest = a.slice(pi + 1);
            if (rest) out.ports.push(parsePortValue(rest));
            else if (args[i + 1]) { out.ports.push(parsePortValue(args[i + 1])); i++; }
          }
        }
        else if (a[0] !== '-' && !out.image) out.image = a;
      }
      return out;
    }

    function imageAllow() {
      var list = (scenario.world || {}).images;
      if (list && list.length) {
        return list.map(function (i) { return String(i).split(':')[0]; });
      }
      return ['nginx', 'ubuntu', 'postgres', 'redis', 'alpine', 'busybox'];
    }

    function withTag(image) {
      return image.indexOf(':') >= 0 ? image : image + ':latest';
    }

    function attachedNotice(name) {
      return '(attached to ' + name + ' — this terminal is busy. Press Ctrl+C to stop the container, then run it again with -d to run it in the background.)';
    }

    function nginxLogLines(name) {
      var res = shell.run('docker logs ' + name);
      return (res && res.lines) ? res.lines.slice() : [];
    }

    function handleDockerRun(args) {
      var p = parseRunArgs(args);
      if (!p.image) return shell.run('docker run ' + args.join(' '));
      var before = {};
      Object.keys(w.containers).forEach(function (n) { before[n] = true; });
      var canonical = 'docker run -d' +
        p.ports.filter(function (x) { return x.host !== null; })
          .map(function (x) { return ' -p ' + x.host + ':' + x.container; }).join('') +
        (p.name ? ' --name ' + p.name : '') + ' ' + p.image;
      var res = shell.run(canonical);
      if (!res || res.kind === 'err') return res;
      var name = p.name;
      if (!name) {
        name = Object.keys(w.containers).filter(function (n) { return !before[n]; })[0];
      }
      if (!name) return res;
      meta.portSpecs[name] = p.ports;
      meta.detached[name] = p.detached;
      if (p.detached) return res;
      attached = name;
      var lines = p.image.split(':')[0] === 'nginx' ? nginxLogLines(name) : [];
      lines.push(attachedNotice(name));
      return okOut(lines);
    }

    function handleDockerCreate(args) {
      var p = parseRunArgs(args);
      if (!p.image) return errOut(['"docker create" requires at least 1 argument.']);
      var base = p.image.split(':')[0];
      if (imageAllow().indexOf(base) === -1) {
        return errOut(["Unable to find image '" + withTag(p.image) + "' locally",
          'docker: Error response from daemon: pull access denied for ' + base + ", repository does not exist or may require 'docker login': denied: requested access to the resource is denied."]);
      }
      meta.seq++;
      var name = p.name || (base + '-' + meta.seq);
      if (w.containers[name]) {
        return errOut(['docker: Error response from daemon: Conflict. The container name "/' + name + '" is already in use.']);
      }
      w.containers[name] = {
        project: '', status: 'down', role: null, image: withTag(p.image),
        ports: p.ports.filter(function (x) { return x.host !== null; })
          .map(function (x) { return String(x.host); })
      };
      meta.portSpecs[name] = p.ports;
      meta.detached[name] = true;
      meta.images[name] = withTag(p.image);
      return okOut([fakeId(name + meta.seq, 64)]);
    }

    function handleDockerStart(args) {
      var name = args.filter(function (a) { return a[0] !== '-'; })[0];
      var attach = args.some(function (a) { return a === '-a' || a === '--attach'; });
      var c = name && w.containers[name];
      if (!c) return shell.run('docker start ' + args.join(' '));
      var specs = portSpecsOf(name);
      for (var i = 0; i < specs.length; i++) {
        var hp = specs[i].host;
        if (hp !== null && w.ports[String(hp)] && w.ports[String(hp)] !== name) {
          return errOut(['docker: Error response from daemon: driver failed programming external connectivity on endpoint ' + name + ': Bind for 0.0.0.0:' + hp + ' failed: port is already allocated.']);
        }
      }
      var res = shell.run('docker start ' + name);
      if (!res || res.kind === 'err') return res;
      meta.detached[name] = !attach;
      if (attach) {
        attached = name;
        var lines = (c.image || '').indexOf('nginx') === 0 ? nginxLogLines(name) : [];
        lines.push(attachedNotice(name));
        return okOut(lines);
      }
      return res;
    }

    function handleDockerPs(args) {
      var showAll = args.some(function (a) {
        return a === '--all' || /^-[a-zA-Z]*a/.test(a);
      });
      var lines = [padRight('CONTAINER ID', 15) + padRight('IMAGE', 18) +
        padRight('COMMAND', 22) + padRight('CREATED', 16) +
        padRight('STATUS', 26) + padRight('PORTS', 30) + 'NAMES'];
      Object.keys(w.containers).forEach(function (name) {
        var c = w.containers[name];
        if (!showAll && c.status !== 'up') return;
        var image = c.image || meta.images[name] || name;
        var base = String(image).split(':')[0];
        var cmd = base === 'nginx' ? '"/docker-entrypoint.…"'
          : (base === 'redis' || base === 'postgres') ? '"docker-entrypoint.s…"'
          : '"' + base + '"';
        var status = c.status === 'up' ? 'Up 2 minutes'
          : c.status === 'stopped' ? 'Exited (0) 5 minutes ago' : 'Created';
        var ports = portSpecsOf(name).map(function (p) {
          return p.host === null ? p.container + '/tcp'
            : '0.0.0.0:' + p.host + '->' + p.container + '/tcp';
        }).join(', ');
        lines.push(padRight(fakeId(name, 12), 15) + padRight(image, 18) +
          padRight(cmd, 22) + padRight(meta.createdLabel[name] || '2 minutes ago', 16) +
          padRight(status, 26) + padRight(ports, 30) + name);
      });
      return okOut(lines);
    }

    function handleDockerInspect(args) {
      var name = null;
      for (var i = 0; i < args.length; i++) {
        if (args[i] === '--format' || args[i] === '-f') { i++; continue; }
        if (args[i].indexOf('--format=') === 0) continue;
        if (args[i][0] !== '-') { name = args[i]; break; }
      }
      if (!name) return shell.run('docker inspect ' + args.join(' '));
      var res = shell.run('docker inspect ' + name);
      if (!res || res.kind === 'err') return res;
      var c = w.containers[name];
      var specs = portSpecsOf(name).filter(function (p) { return p.container !== null; });
      var bindings = specs.map(function (p) {
        return '"' + p.container + '/tcp": [{ "HostIp": "", "HostPort": "' + p.host + '" }]';
      }).join(', ');
      var net = specs.map(function (p) {
        return c.status === 'up'
          ? '"' + p.container + '/tcp": [{ "HostIp": "0.0.0.0", "HostPort": "' + p.host + '" }]'
          : '"' + p.container + '/tcp": null';
      }).join(', ');
      var lines = res.lines.slice();
      lines.push('"HostConfig": { "PortBindings": { ' + bindings + ' } }');
      lines.push('"NetworkSettings": { "Ports": { ' + net + ' } }');
      return okOut(lines);
    }

    function handleCurl(args, norm) {
      var urlTok = null, headOnly = false;
      args.forEach(function (a) {
        if (a === '-I' || a === '--head') headOnly = true;
        else if (a[0] !== '-' && !urlTok) urlTok = a;
      });
      if (!urlTok) return shell.run(norm);
      var url = urlTok;
      if (!/^https?:\/\//.test(url) && /^(localhost|127\.0\.0\.1)/.test(url)) {
        url = 'http://' + url;
      }
      var m = /^https?:\/\/(localhost|127\.0\.0\.1):(\d+)(\/\S*)?$/.exec(url);
      if (!m) return shell.run(norm);
      var port = m[2], path = m[3] || '/';
      var boundName = w.ports[port];
      var c = boundName && w.containers[boundName];
      if (c && c.status === 'up') {
        var image = c.image || meta.images[boundName] || '';
        if (String(image).indexOf('nginx') === 0) {
          if (headOnly) return okOut(['HTTP/1.1 200 OK', 'Server: nginx/1.25.4', 'Content-Type: text/html']);
          return okOut(['Welcome to nginx!', 'If you see this page, the nginx web server is successfully installed.']);
        }
        return okOut(['(connected — the container answers on port ' + port + ')']);
      }
      return shell.run('curl ' + (headOnly ? '-I ' : '') + 'http://localhost:' + port + path);
    }

    /* Kubernetes honesty: a pod whose deployment still points at the
       wrong database host keeps crashing. Scaling or deleting the pod
       does not fix the config; editing the deployment (or applying a
       corrected manifest) does. */
    function reconcileK8s() {
      for (var name in w.k8s.pods) {
        var pod = w.k8s.pods[name];
        var dep = pod.deployment && w.k8s.deployments[pod.deployment];
        if (!dep || !dep.env || !dep.env.DB_HOST) continue;
        if (dep.env.DB_HOST === 'postgres-service') {
          if (pod.status === 'CrashLoopBackOff') { pod.status = 'Running'; pod.ready = '1/1'; }
        } else if (pod.status === 'Running') {
          pod.status = 'CrashLoopBackOff';
          pod.ready = '0/1';
          pod.restarts = (pod.restarts || 0) + 1;
        }
      }
    }

    function syncAppliedEnv(norm) {
      var m = /kubectl apply\s+-f\s+(\S+)/.exec(norm);
      if (!m) return;
      var path = m[1].indexOf('/') === 0 ? m[1] : '/home/learner/' + m[1];
      var content = w.fileContents[path] || '';
      var host = /db-wrong-host/.test(content) ? 'db-wrong-host'
        : /postgres-service/.test(content) ? 'postgres-service' : null;
      if (!host) return;
      for (var name in w.k8s.deployments) {
        w.k8s.deployments[name].env = w.k8s.deployments[name].env || {};
        w.k8s.deployments[name].env.DB_HOST = host;
      }
    }

    function record(raw, norm, res) {
      history.push({
        raw: raw,
        norm: norm,
        lines: (res && res.lines) ? res.lines.slice() : [],
        kind: res ? res.kind : 'out',
        taskIndex: taskIndex
      });
    }

    function run(rawLine) {
      var raw = String(rawLine);
      var norm = aliasNorm(SHELL.normalizeCmd(raw));
      var res;
      if (attached) {
        if (raw.trim() === '^C' || raw === '') {
          var stopped = attached;
          attached = null;
          res = shell.run('docker stop ' + stopped);
          res = okOut(['^C'].concat(res && res.lines ? res.lines : [stopped]));
          record(raw, norm, res);
          return res;
        }
        res = okOut(['(attached to ' + attached + ' — press Ctrl+C to stop it, then run it again with -d)']);
        record(raw, norm, res);
        return res;
      }
      var gm = shell.getMode ? shell.getMode() : null;
      var inMode = !!gm && gm !== 'normal';
      if (!inMode) {
        var toks = norm.split(' ');
        if (toks[0] === 'docker' && toks[1] === 'run') res = handleDockerRun(toks.slice(2));
        else if (toks[0] === 'docker' && toks[1] === 'create') res = handleDockerCreate(toks.slice(2));
        else if (toks[0] === 'docker' && toks[1] === 'start') res = handleDockerStart(toks.slice(2));
        else if (toks[0] === 'docker' && toks[1] === 'ps') res = handleDockerPs(toks.slice(2));
        else if (toks[0] === 'docker' && toks[1] === 'inspect') res = handleDockerInspect(toks.slice(2));
        else if (toks[0] === 'curl') res = handleCurl(toks.slice(1), norm);
        else if (toks[0] === 'kubectl') {
          res = shell.run(norm);
          syncAppliedEnv(norm);
          reconcileK8s();
        }
      }
      if (!res) res = shell.run(raw);
      if (res && res.mode && shell.getMode) { /* mode lines pass through */ }
      record(raw, norm, res);
      return res;
    }

    function getState() {
      var view = buildView();
      return {
        view: view,
        taskIndex: taskIndex,
        finished: finished,
        attached: attached,
        hintsUsed: clone(hintsUsed),
        tasks: scenario.tasks.map(function (t, i) {
          return {
            id: t.id,
            instruction: t.instruction,
            status: i < taskIndex ? 'done' : i === taskIndex ? 'current' : 'todo',
            hintsUsed: hintsUsed[t.id] || 0,
            hintsTotal: (t.hints || []).length
          };
        }),
        current: evalTask(taskIndex)
      };
    }

    function getProgress() {
      return {
        v: 1,
        taskIndex: taskIndex,
        hintsUsed: clone(hintsUsed),
        history: history.map(function (h) {
          return { raw: h.raw, taskIndex: h.taskIndex };
        })
      };
    }

    function restore(progress) {
      setup();
      if (!progress) return;
      (progress.history || []).forEach(function (h) {
        taskIndex = Math.min(h.taskIndex || 0, scenario.tasks.length);
        run(h.raw);
      });
      taskIndex = Math.min(progress.taskIndex || 0, scenario.tasks.length);
      hintsUsed = clone(progress.hintsUsed || {});
      finished = taskIndex >= scenario.tasks.length;
    }

    setup();

    return {
      run: run,
      check: check,
      hint: hint,
      reset: function () { setup(); },
      getState: getState,
      getProgress: getProgress,
      restore: restore,
      evalTask: evalTask,
      evalPreds: function (preds) { return evalPreds(preds, buildView()); },
      getHistory: function () { return history.slice(); },
      prompt: function () { return shell.prompt(); },
      completions: function (p) { return shell.completions(p); },
      getWorld: function () { return w; },
      scenario: scenario
    };
  }

  /* ---------------- browser UI ---------------- */

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  var SIM2_CSS = [
    '.sim2-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}',
    '.sim2-badge{background:#2a2410;color:#fbbf24;border:1px solid #574a1c;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600}',
    '.sim2-grid{display:flex;flex-direction:column;gap:12px}',
    '@media(min-width:900px){.sim2-grid{flex-direction:row;align-items:flex-start}.sim2-left{width:380px;flex:none}#sim2-root .terminal{flex:1;min-width:0}}',
    '.sim2-intro{color:inherit;opacity:.92;margin:6px 0 10px;line-height:1.5}',
    '.sim2-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}',
    '.sim2-btn{min-height:44px;padding:10px 16px;border-radius:10px;border:1px solid #3a3f52;background:#232633;color:#e8eaf0;font-weight:600;cursor:pointer}',
    '.sim2-btn.primary{background:#f59e0b;border-color:#f59e0b;color:#1a1205}',
    '.sim2-btn:disabled{opacity:.45;cursor:default}',
    '.sim2-diag{margin-top:10px;display:flex;flex-direction:column;gap:6px}',
    '.sim2-diag .pass{background:#0f2a1e;border:1px solid #14532d;color:#86efac;border-radius:8px;padding:8px 10px}',
    '.sim2-diag .fail{background:#2a1414;border:1px solid #7f1d1d;color:#fca5a5;border-radius:8px;padding:8px 10px}',
    '.sim2-hint{background:#1c2233;border:1px solid #2c3a5e;color:#c7d2fe;border-radius:8px;padding:8px 10px;margin-top:8px;line-height:1.5}',
    '.sim2-hint b{color:#93c5fd}',
    '.sim2-state{margin-top:12px;border:1px solid #2c3040;border-radius:12px;padding:10px;background:#171a22}',
    '.sim2-state summary{cursor:pointer;font-weight:700;min-height:32px}',
    '.sim2-cards{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
    '.sim2-card{border:1px solid #2c3040;border-radius:10px;padding:10px;background:#1d2029;color:#e8eaf0}',
    '.sim2-card.ok{border-color:#16a34a;background:#12241a}',
    '.sim2-card h4{margin:0 0 6px;font-size:14px;display:flex;justify-content:space-between;gap:8px}',
    '.sim2-card .row{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:2px 0}',
    '.sim2-card .row span:first-child{color:#9aa3b2}',
    '.sim2-card .goal{font-size:12px;color:#9aa3b2;margin-top:6px}',
    '.sim2-card.ok .goal{color:#86efac}',
    '.sim2-tasks{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}',
    '.sim2-tasks li{border:1px solid #2c3040;border-radius:8px;padding:8px 10px;font-size:13px;color:#c9cedb;background:#171a22}',
    '.sim2-tasks li.current{border-color:#f59e0b;color:#fff}',
    '.sim2-tasks li.done{opacity:.65}',
    '.sim2-finish{margin-top:12px;background:#0f2a1e;border:1px solid #16a34a;color:#d1fae5;border-radius:12px;padding:14px;line-height:1.55}',
    '.sim2-line{white-space:pre-wrap;word-break:break-word}',
    '.sim2-pre{white-space:pre}',
    '.sim2-err{color:#f87171}',
    '.sim2-note{color:#9aa3b2}',
    '#sim2-root .term-out{overflow-x:auto}'
  ].join('\n');

  function initUI() {
    var root = document.getElementById('sim2-root');
    if (!root || !window.SIM2_SCENARIO || !window.SIMSHELL) return;
    var scenario = window.SIM2_SCENARIO;
    var runner = createRunner(scenario, window.SIMSHELL);
    window.SIM2_RUNNER = runner;

    var style = document.createElement('style');
    style.textContent = SIM2_CSS;
    document.head.appendChild(style);

    root.innerHTML =
      '<div class="sim2-head"><span class="sim2-badge">' +
        esc(scenario.badge || 'Practice simulation — not a real cluster') +
      '</span></div>' +
      '<p class="sim2-intro">' + esc(scenario.intro || '') + '</p>' +
      '<div class="sim2-grid">' +
        '<div class="sim2-left">' +
          '<div class="stepcard" id="step-card">' +
            '<div class="step-head"><span class="stepcount" id="sim2-count"></span></div>' +
            '<div id="sim2-instruction"></div>' +
            '<div class="sim2-diag" id="sim2-diag" aria-live="polite"></div>' +
            '<div id="sim2-hints"></div>' +
            '<div class="sim2-actions">' +
              '<button class="sim2-btn primary" id="sim2-check" type="button">Check</button>' +
              '<button class="sim2-btn" id="sim2-hint-btn" type="button">Hint</button>' +
              '<button class="sim2-btn" id="sim2-reset" type="button">Reset</button>' +
            '</div>' +
          '</div>' +
          '<details class="sim2-state" open><summary>Live state — turns green when correct</summary>' +
            '<div class="sim2-cards" id="sim2-cards"></div></details>' +
          '<ol class="sim2-tasks" id="sim2-tasks"></ol>' +
          '<div class="sim2-finish" id="sim2-finish" hidden></div>' +
        '</div>' +
        '<div class="terminal" id="term" role="region" aria-label="Practice terminal">' +
          '<span id="main" tabindex="-1"></span>' +
          '<div class="term-chrome"><span class="status-dot"></span>' +
          '<span class="container-name">bash — practice</span>' +
          '<div class="quickkeys">' +
            '<button id="sim2-tab" type="button">Tab</button>' +
            '<button id="sim2-up" type="button">↑</button>' +
            '<button id="sim2-ctrlc" type="button">Ctrl+C</button>' +
            '<button id="sim2-clear" type="button" class="ghost">Clear</button>' +
          '</div></div>' +
          '<div class="term-out" id="sim2-out" role="log" aria-live="polite" aria-relevant="additions"></div>' +
          '<div class="term-input-row">' +
            '<span class="tprompt" id="sim2-prompt">learner@devops:~$</span>' +
            '<input id="sim2-input" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="type a command, press Enter">' +
          '</div>' +
        '</div>' +
      '</div>';

    var out = document.getElementById('sim2-out');
    var input = document.getElementById('sim2-input');
    var promptEl = document.getElementById('sim2-prompt');
    var countEl = document.getElementById('sim2-count');
    var instrEl = document.getElementById('sim2-instruction');
    var diagEl = document.getElementById('sim2-diag');
    var hintsEl = document.getElementById('sim2-hints');
    var cardsEl = document.getElementById('sim2-cards');
    var tasksEl = document.getElementById('sim2-tasks');
    var finishEl = document.getElementById('sim2-finish');
    var checkBtn = document.getElementById('sim2-check');
    var hintBtn = document.getElementById('sim2-hint-btn');
    var progFill = document.getElementById('sim-prog-fill');
    var histIdx = -1;

    function printLine(text, cls) {
      var div = document.createElement('div');
      div.className = 'sim2-line' + (text.indexOf('  ') >= 0 ? ' sim2-pre' : '') + (cls ? ' ' + cls : '');
      div.textContent = text;
      out.appendChild(div);
      out.scrollTop = out.scrollHeight;
    }

    function printCmd(line) {
      var div = document.createElement('div');
      div.className = 'sim2-line';
      var p = document.createElement('span');
      p.className = 'tprompt';
      p.textContent = promptEl.textContent + ' ';
      div.appendChild(p);
      div.appendChild(document.createTextNode(line));
      out.appendChild(div);
      out.scrollTop = out.scrollHeight;
    }

    function printResult(res) {
      if (!res) return;
      if (res.clear) { out.innerHTML = ''; return; }
      (res.lines || []).forEach(function (l) {
        printLine(l, res.kind === 'err' ? 'sim2-err' : '');
      });
    }

    function refreshPrompt() { promptEl.textContent = runner.prompt(); }

    function saveProgress() {
      try {
        localStorage.setItem('sim2:' + scenario.id, JSON.stringify(runner.getProgress()));
      } catch (e) { /* storage unavailable: progress just will not persist */ }
    }

    function cardRows(card, view) {
      var rows = [];
      if (card.kind === 'container') {
        var c = view.containers[card.name];
        if (!c) return [['Status', 'does not exist']];
        rows.push(['Status', statusWord(c.status)]);
        rows.push(['Image', c.image || '—']);
        rows.push(['Ports', formatValue(c.ports)]);
        rows.push(['Background', c.detached === null ? '—' : c.detached ? 'yes (-d)' : 'no (attached)']);
      } else if (card.kind === 'redis') {
        var r = view.redis[card.name];
        if (!r) return [['Status', 'not started']];
        rows.push(['Role', r.role === 'replica' ? 'replica of ' + r.replicaOf : 'primary']);
        if (!r.keyNames.length) rows.push(['Keys', 'none yet']);
        r.keyNames.slice(0, 6).forEach(function (k) {
          rows.push([k, r.keys[k].value]);
        });
      } else if (card.kind === 'pod') {
        var p = view.k8s.pods[card.name];
        if (!p) return [['Status', 'does not exist']];
        rows.push(['Status', p.status]);
        rows.push(['Ready', p.ready]);
        rows.push(['Restarts', String(p.restarts)]);
      } else if (card.kind === 'deployment') {
        var d = view.k8s.deployments[card.name];
        if (!d) return [['Status', 'does not exist']];
        rows.push(['Image', d.image]);
        rows.push(['Ready', d.ready]);
        if (d.env && d.env.DB_HOST) rows.push(['DB_HOST', d.env.DB_HOST]);
      } else if (card.kind === 'service') {
        var s = view.k8s.services[card.name];
        if (!s) return [['Status', 'does not exist']];
        rows.push(['Type', s.type]);
        rows.push(['Ports', s.ports]);
      }
      return rows;
    }

    function renderState() {
      var st = runner.getState();
      var view = st.view;
      var cards = scenario.statePanel || [];
      cardsEl.innerHTML = cards.map(function (card) {
        var ok = card.target ? runner.evalPreds(card.target) : false;
        var rows = cardRows(card, view).map(function (r) {
          return '<div class="row"><span>' + esc(r[0]) + '</span><span>' + esc(r[1]) + '</span></div>';
        }).join('');
        return '<div class="sim2-card' + (ok ? ' ok' : '') + '"><h4>' +
          esc(card.label || card.name) + '<span>' + (ok ? '✓' : '') + '</span></h4>' +
          rows + (card.targetText ? '<div class="goal">' + esc(card.targetText) + '</div>' : '') + '</div>';
      }).join('');
      if (progFill) {
        progFill.style.width = Math.round((st.taskIndex / scenario.tasks.length) * 100) + '%';
      }
    }

    function renderTasks() {
      var st = runner.getState();
      tasksEl.innerHTML = st.tasks.map(function (t, i) {
        var mark = t.status === 'done' ? '✓' : t.status === 'current' ? '▶' : '○';
        return '<li class="' + t.status + '">' + mark + ' Task ' + (i + 1) + ': ' + esc(t.instruction) + '</li>';
      }).join('');
      if (st.finished) {
        countEl.textContent = 'All ' + scenario.tasks.length + ' tasks done';
        instrEl.innerHTML = '<b>Scenario complete.</b> Reset to play again, or try breaking it on purpose and fixing it.';
        checkBtn.disabled = true;
        hintBtn.disabled = true;
        finishEl.hidden = false;
        finishEl.innerHTML = '<b>✓ Done.</b> ' + esc(scenario.finish || '');
      } else {
        var task = scenario.tasks[st.taskIndex];
        countEl.textContent = 'Task ' + (st.taskIndex + 1) + ' of ' + scenario.tasks.length;
        instrEl.textContent = task.instruction;
        checkBtn.disabled = false;
        var used = st.hintsUsed[task.id] || 0;
        var total = (task.hints || []).length;
        hintBtn.disabled = used >= total;
        hintBtn.textContent = used >= total ? 'Solution shown'
          : used === total - 1 ? 'Show solution'
          : 'Hint (' + (used + 1) + ' of ' + total + ')';
      }
    }

    function renderAll() { renderState(); renderTasks(); refreshPrompt(); }

    function doRun(line) {
      printCmd(line);
      var res = runner.run(line);
      printResult(res);
      histIdx = -1;
      renderAll();
      saveProgress();
    }

    function doCheck() {
      var res = runner.check();
      diagEl.innerHTML = res.results.map(function (r) {
        return '<div class="' + (r.pass ? 'pass' : 'fail') + '">' +
          (r.pass ? '✓ ' : '✗ ') + esc(r.message) + '</div>';
      }).join('');
      if (res.advanced && !res.finished) {
        diagEl.innerHTML += '<div class="pass">Task complete — next task is ready above.</div>';
        hintsEl.innerHTML = '';
      }
      if (res.finished) {
        printLine('— All tasks complete. Scenario finished.', 'sim2-note');
        hintsEl.innerHTML = '';
      }
      renderAll();
      saveProgress();
    }

    function doHint() {
      var h = runner.hint();
      if (!h) return;
      var label = h.tier >= h.total ? 'Solution' : 'Hint ' + h.tier + ' of ' + h.total;
      var div = document.createElement('div');
      div.className = 'sim2-hint';
      div.innerHTML = '<b>' + esc(label) + ':</b> ' + esc(h.text);
      hintsEl.appendChild(div);
      renderTasks();
      saveProgress();
    }

    function doReset() {
      runner.reset();
      out.innerHTML = '';
      diagEl.innerHTML = '';
      hintsEl.innerHTML = '';
      finishEl.hidden = true;
      printWelcome();
      renderAll();
      saveProgress();
      input.focus();
    }

    function printWelcome() {
      (scenario.welcome || ['Practice terminal — nothing real runs here.', 'Follow the task, then press Check.']).forEach(function (l) {
        printLine(l, 'sim2-note');
      });
    }

    function doCtrlC() {
      var st = runner.getState();
      if (st.attached) { doRun('^C'); }
      else { printLine('^C', 'sim2-note'); input.value = ''; }
    }

    function doTab() {
      var val = input.value;
      var lastSpace = Math.max(val.lastIndexOf(' '), val.lastIndexOf('|'));
      var prefix = val.slice(lastSpace + 1);
      var matches = runner.completions(prefix) || [];
      if (matches.length === 1) input.value = val.slice(0, lastSpace + 1) + matches[0] + ' ';
      else if (matches.length > 1) printLine(matches.join('  '), 'sim2-note');
    }

    function historyUp() {
      var raws = runner.getProgress().history.map(function (h) { return h.raw; });
      if (!raws.length) return;
      if (histIdx === -1) histIdx = raws.length - 1;
      else if (histIdx > 0) histIdx--;
      input.value = raws[histIdx];
    }

    function historyDown() {
      var raws = runner.getProgress().history.map(function (h) { return h.raw; });
      if (histIdx === -1) return;
      if (histIdx < raws.length - 1) { histIdx++; input.value = raws[histIdx]; }
      else { histIdx = -1; input.value = ''; }
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var val = input.value;
        input.value = '';
        if (val.trim()) doRun(val);
        else printCmd('');
      } else if (e.key === 'ArrowUp') { e.preventDefault(); historyUp(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); historyDown(); }
      else if (e.key === 'Tab') { e.preventDefault(); doTab(); }
      else if (e.key === 'c' && e.ctrlKey) { e.preventDefault(); doCtrlC(); }
    });

    checkBtn.addEventListener('click', doCheck);
    hintBtn.addEventListener('click', doHint);
    document.getElementById('sim2-reset').addEventListener('click', doReset);
    document.getElementById('sim2-tab').addEventListener('click', function () { doTab(); input.focus(); });
    document.getElementById('sim2-up').addEventListener('click', function () { historyUp(); input.focus(); });
    document.getElementById('sim2-ctrlc').addEventListener('click', function () { doCtrlC(); input.focus(); });
    document.getElementById('sim2-clear').addEventListener('click', function () { out.innerHTML = ''; input.focus(); });
    document.getElementById('term').addEventListener('click', function () { input.focus(); });

    /* restore saved progress by replaying the command history */
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem('sim2:' + scenario.id) || 'null'); } catch (e) { saved = null; }
    printWelcome();
    if (saved && saved.history && saved.history.length) {
      runner.restore(saved);
      runner.getHistory().slice(-24).forEach(function (h) {
        printCmd(h.raw);
        h.lines.forEach(function (l) { printLine(l, h.kind === 'err' ? 'sim2-err' : ''); });
      });
      printLine('(progress restored — Reset starts over)', 'sim2-note');
    }
    renderAll();
    input.focus();
  }

  var SIM2 = { createRunner: createRunner, version: '2.0.0' };
  if (typeof module !== 'undefined' && module.exports) module.exports = SIM2;
  global.SIM2 = SIM2;

  if (typeof window !== 'undefined' && window.SIM2_SCENARIO && window.SIMSHELL) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initUI);
    } else {
      initUI();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
