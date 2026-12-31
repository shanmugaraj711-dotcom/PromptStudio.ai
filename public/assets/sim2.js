/* sim2.js — DevOps Kit scenario engine v2 (track-agnostic core).
 *
 * One engine for every track — DevOps today, Python / AI / cloud /
 * web / security next. The core knows nothing about containers or
 * pods: a scenario is JSON, the world is a set of generic ENTITIES
 * with fields, and checks are predicates over those fields.
 *
 * Scenario schema:
 *   {
 *     id, title, intro, badge, welcome[], finish,
 *     runner: "terminal" | "code" | "quiz",   // default "terminal"
 *     difficulty: "guided" | "completion" | "independent",
 *     world / initialState        (terminal runner)
 *     code: { language, evaluator, starter }  (code runner)
 *     quiz: { questions: [{id, prompt, choices, answer, explain}],
 *             reveal: "immediate" | "end" }    (quiz runner)
 *     statePanel: [{ entity, label, target: [predicates], targetText,
 *                    fields?: [{label, path}] }],
 *     tasks: [{ id, instruction,
 *               scaffold: "guided" | "completion" | "independent",
 *               starter: "partial work the learner completes",
 *               checks: [{ type, ... }],
 *               hints: [nudge, pointer, solution],
 *               solution }]
 *   }
 *
 * Scaffolding fades as the learner grows: guided tasks give full
 * instructions, completion tasks prefill partial work (a command
 * prefix, half-written code), independent tasks state the goal only.
 * Hints stay available at every level.
 *
 * Checks grade STATE, not keystrokes, so every valid path passes:
 *   STATE_MATCH     predicates over the view (entities.*, code.*,
 *                   quiz.*) — {path, op, value} with ops eq / neq /
 *                   exists / absent / includes / gte / lte / matches /
 *                   portMap / truthy / falsy; a predicate may also be
 *                   {cmd: regex} or {output: regex}
 *   OUTPUT_CONTAINS regex over output (scope: last | task | any)
 *   COMMAND_USED    regex over the input history (used sparingly,
 *                   only where the input itself is the lesson)
 *   SEQUENCE        inputs in order
 * Every failed check returns a diagnostic naming the gap; messages
 * may template view values like {entities.shop-web.status}.
 *
 * Runners share the task engine (checks, hints, scaffolding,
 * progress). The terminal runner layers on the existing practice
 * shell (engine/sim.js, untouched). The code runner executes through
 * a registered evaluator — SIM2.registerCodeEvaluator('python', fn)
 * — so Pyodide (Step 5) plugs in without schema changes. The quiz
 * runner records answers and scores them.
 *
 * Honest labelling: every v2 page shows "Practice simulation" —
 * outputs mimic real tools; nothing real runs.
 */
(function (global) {
  'use strict';

  /* ---------------- small utilities ---------------- */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function padRight(s, n) {
    s = String(s);
    while (s.length < n) s += ' ';
    /* Always leave a 2+ space gutter so narrow-screen table
       parsing can split columns (Brain §10 fix). */
    if (!/  $/.test(s)) s += '  ';
    return s;
  }

  function fakeId(seed, len) {
    var h = 0, out = '', chars = '0123456789abcdef', i;
    for (i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    for (i = 0; i < (len || 12); i++) {
      h = (Math.imul(h, 1103515245) + 12345) >>> 0;
      out += chars[(h >>> 16) % 16];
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
      if (!v.length) return 'none';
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

  function okOut(lines) { return { lines: lines, kind: 'out' }; }
  function errOut(lines) { return { lines: lines, kind: 'err' }; }

  var SCAFFOLD_LABELS = {
    guided: 'Guided — full instructions',
    completion: 'Completion — finish the partial work',
    independent: 'Independent — goal only, hints if stuck'
  };

  /* ---------------- shared task engine ----------------
   * Checks, hints, scaffolding, progress. Runners supply two hooks:
   * view() (the state checks read) and history() (input entries
   * {raw, norm, lines, kind, taskIndex}). */

  function createTaskEngine(scenario, hooks) {
    var taskIndex = 0, hintsUsed = {}, finished = false;

    function scaffoldOf(task) {
      return (task && task.scaffold) || scenario.difficulty || 'guided';
    }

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
      view = view || hooks.view();
      return (preds || []).every(function (p) { return evalPred(p, view); });
    }

    function describePred(pred, view) {
      var val = getPath(view, pred.path);
      return pred.path + ' should be ' + formatValue(pred.value, pred.path) +
        ', found ' + formatValue(val, pred.path) + '.';
    }

    function commandUsed(pattern, since) {
      var re = new RegExp(pattern, 'i');
      return hooks.history().some(function (h) {
        if (since === 'task' && h.taskIndex !== taskIndex) return false;
        return re.test(h.norm);
      });
    }

    function outputContains(pattern, scope) {
      var re = new RegExp(pattern, 'i');
      var entries = hooks.history();
      if (scope === 'last') entries = entries.slice(-1);
      else if (scope === 'task') {
        entries = entries.filter(function (h) { return h.taskIndex === taskIndex; });
      }
      return entries.some(function (h) {
        return h.lines.some(function (l) { return re.test(l); });
      });
    }

    function sequenceUsed(patterns) {
      var hist = hooks.history(), idx = -1;
      return patterns.every(function (p) {
        var re = new RegExp(p, 'i');
        for (var i = idx + 1; i < hist.length; i++) {
          if (re.test(hist[i].norm)) { idx = i; return true; }
        }
        return false;
      });
    }

    /* Brain polish 2026-12-09: an errored run must be diagnosed
       as an error — never with wording that implies output
       happened ("Your code printed something" after a NameError).
       The error is named plainly, with its plain-English line
       when the evaluator supplied one. */
    /* Gemini 7.8 fix 2026-12-09: one root-cause "why it matters"
       line per major error class — what this failure does in
       real operations work. Text only; grading untouched. */
    function whyItMatters(text) {
      if (/ran too long/.test(text)) {
        return 'Why it matters: a run that never ends hangs the ' +
          'whole job — real automation always sets a time limit.';
      }
      if (/NameError/.test(text)) {
        return 'Why it matters: in a real automation script this ' +
          'stops the job mid-run — everything after this line ' +
          'never happens.';
      }
      if (/TypeError/.test(text)) {
        return 'Why it matters: real data arrives as text (files, ' +
          'APIs, forms) — mixing it with numbers without ' +
          'converting is the classic script crash.';
      }
      if (/SyntaxError|IndentationError/.test(text)) {
        return 'Why it matters: this stops the script before it ' +
          'starts — in a scheduled job, the job never runs.';
      }
      if (/EOFError/.test(text)) {
        return 'Why it matters: unattended scripts cannot wait ' +
          'for typing — they read values from files or arguments.';
      }
      return 'Why it matters: on a real system, the error is the ' +
        'diagnosis — read it first, fix the cause, then re-run.';
    }

    function errorFirstMessage(view) {
      var err = view && view.code && view.code.lastError;
      if (!err) return null;
      var text = String(err);
      var m = text.match(/([A-Za-z]+Error):?\s*([^\n]*)/);
      var plain = text.split('\n').filter(function (l) {
        return /^In plain words:/.test(l);
      })[0];
      var msg;
      if (/ran too long/.test(text)) {
        msg = 'Your last run stopped: ' + text.split('\n')[0];
      } else if (m) {
        msg = 'Your last run stopped with a ' + m[1] +
          (m[2] && m[2].trim() ? ': ' + m[2].trim() : '') +
          '. Fix that error first — lines after the error did not run.';
      } else {
        msg = 'Your last run stopped with an error. ' +
          'Fix that error first — lines after the error did not run.';
      }
      if (plain) msg += ' ' + plain;
      /* The runner's plain-English line already carries the why
         (python-runner.js); add it here only when absent. */
      if (msg.indexOf('Why it matters:') === -1) {
        msg += ' ' + whyItMatters(text);
      }
      return msg;
    }

    /* Gemini 7.8 fix 2026-12-09: every wrong-answer message in
       a sim2 lab ends with one root-cause line — what this class
       of failure means in real operations work. Authored
       diagnose text stays first and unchanged; the why line is
       appended only when not already present. */
    function withWhy(msg, check, view) {
      if (!msg || msg.indexOf('Why it matters:') !== -1) return msg;
      var isCode = !!(view && view.code);
      var why;
      if (isCode) {
        why = 'Why it matters: in a real script, a wrong value ' +
          'here flows into every later step — fix the cause, ' +
          'not just the print.';
      } else if (check && check.type === 'SEQUENCE') {
        why = 'Why it matters: on a real system, order is safety ' +
          '— starting things in the wrong order is how outages ' +
          'happen.';
      } else if (check && check.type === 'OUTPUT_CONTAINS') {
        why = 'Why it matters: other tools and scripts read this ' +
          'output exactly as printed — the words have to match ' +
          'what the next step expects.';
      } else if (check && check.type === 'COMMAND_USED') {
        why = 'Why it matters: on a real server you prove the ' +
          'fix with evidence — the command output is the proof, ' +
          'not the intention.';
      } else {
        why = 'Why it matters: on a real server, the service is ' +
          'only fixed when the final state is right — a command ' +
          'that ran is not the same as a system that works.';
      }
      return msg + ' ' + why;
    }

    function failMessageFor(check, view) {
      var d = check.diagnose || [];
      /* Diagnose entries written for this exact error win;
         otherwise the error itself is the diagnosis. */
      for (var i = 0; i < d.length; i++) {
        var refsError = (d[i].when || []).some(function (p) {
          return p.path === 'code.lastError';
        });
        if (refsError && evalPreds(d[i].when, view)) {
          return withWhy(renderTemplate(d[i].message, view), check, view);
        }
      }
      var errMsg = errorFirstMessage(view);
      if (errMsg) return errMsg;
      for (var j = 0; j < d.length; j++) {
        if (evalPreds(d[j].when, view)) {
          return withWhy(renderTemplate(d[j].message, view), check, view);
        }
      }
      if (check.failMessage) {
        return withWhy(renderTemplate(check.failMessage, view), check, view);
      }
      if (check.type === 'STATE_MATCH') {
        var bad = (check.all || []).filter(function (p) { return !evalPred(p, view); })[0];
        if (bad) return withWhy(describePred(bad, view), check, view);
      }
      return withWhy('Not yet — the state does not match what this task needs.', check, view);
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
      var view = hooks.view();
      var task = scenario.tasks[i];
      if (!task) return { pass: true, results: [] };
      var results = task.checks.map(function (c) { return evalCheck(c, view); });
      /* One error message, not one per failing check. */
      var errMsg = errorFirstMessage(view);
      if (errMsg) {
        var seenErr = false;
        results = results.map(function (r) {
          if (r.pass || r.message !== errMsg) return r;
          if (!seenErr) { seenErr = true; return r; }
          return {
            type: r.type, pass: false,
            message: 'Fix the error above first, then press Check again.'
          };
        });
      }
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

    function tasksState() {
      return scenario.tasks.map(function (t, i) {
        return {
          id: t.id,
          instruction: t.instruction,
          status: i < taskIndex ? 'done' : i === taskIndex ? 'current' : 'todo',
          scaffold: scaffoldOf(t),
          starter: t.starter || '',
          hintsUsed: hintsUsed[t.id] || 0,
          hintsTotal: (t.hints || []).length
        };
      });
    }

    return {
      evalTask: evalTask,
      check: check,
      hint: hint,
      evalPreds: function (preds) { return evalPreds(preds); },
      tasksState: tasksState,
      scaffoldOf: scaffoldOf,
      getTaskIndex: function () { return taskIndex; },
      isFinished: function () { return finished; },
      getHintsUsed: function () { return clone(hintsUsed); },
      currentTask: function () { return scenario.tasks[taskIndex] || null; },
      resetProgress: function () { taskIndex = 0; hintsUsed = {}; finished = false; },
      setProgress: function (idx, hints) {
        taskIndex = Math.min(idx || 0, scenario.tasks.length);
        hintsUsed = clone(hints || {});
        finished = taskIndex >= scenario.tasks.length;
      },
      _setTaskIndex: function (idx) {
        taskIndex = Math.min(idx || 0, scenario.tasks.length);
        finished = taskIndex >= scenario.tasks.length;
      }
    };
  }

  /* ---------------- terminal runner ----------------
   * Executes commands through the v1 practice shell (sim.js) and
   * exposes its world as generic entities. A thin correction layer
   * fixes places where v1 is thinner than the real tools (docker
   * create, a real docker ps table, port bindings in inspect, curl
   * to a bound port, attached run, pods that keep crashing until
   * the config is fixed) without touching sim.js. */

  function createTerminalRunner(scenario, SHELL) {
    var shell, w, meta, history, attached;
    var engine = createTaskEngine(scenario, {
      view: function () { return buildView(); },
      history: function () { return history; }
    });

    function setup() {
      shell = SHELL.createShell({ world: clone(scenario.world || {}), steps: [] });
      w = shell.getWorld();
      meta = { portSpecs: {}, detached: {}, images: {}, createdLabel: {}, seq: 0 };
      history = [];
      attached = null;
      engine.resetProgress();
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

    /* ----- generic entity view (aliases keep old paths working) ----- */

    function portSpecsOf(name) {
      if (meta.portSpecs[name]) return meta.portSpecs[name];
      var c = w.containers[name];
      if (!c) return [];
      return (c.ports || []).map(function (hp) {
        return { host: parseInt(hp, 10), container: null };
      });
    }

    function buildView() {
      var entities = {}, name, c, specs, store, pod, dep, svc;
      /* entity ids are unique per scenario; if two kinds share a
         name (a deployment and a service both called web), the
         later entity is suffixed with its kind */
      function entityKey(n, kind) { return entities[n] ? n + '-' + kind : n; }
      for (name in w.containers) {
        c = w.containers[name];
        specs = portSpecsOf(name);
        var _k_container = entityKey(name, 'container');
        entities[_k_container] = {
          id: _k_container, kind: 'container', exists: true,
          status: c.status, running: c.status === 'up',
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
        for (var k in store.keys) keys[k] = { value: store.keys[k].v, exists: true };
        var storeFields = {
          role: store.replica_of ? 'replica' : 'primary',
          replicaOf: store.replica_of || null,
          keys: keys,
          keyNames: Object.keys(keys),
          keyCount: Object.keys(keys).length
        };
        /* a store running in a same-named container is one thing to
           the learner: merge the store fields into its entity */
        if (entities[name] && entities[name].kind === 'container') {
          for (var sf in storeFields) entities[name][sf] = storeFields[sf];
          entities[name].store = true;
        } else {
          var _k_redis = entityKey(name, 'redis');
          entities[_k_redis] = { id: _k_redis, kind: 'redis', exists: true };
          for (var sf2 in storeFields) entities[_k_redis][sf2] = storeFields[sf2];
        }
      }
      for (name in w.k8s.pods) {
        pod = w.k8s.pods[name];
        var _k_pod = entityKey(name, 'pod');
        entities[_k_pod] = {
          id: _k_pod, kind: 'pod', exists: true,
          status: pod.status, ready: pod.ready, restarts: pod.restarts,
          deployment: pod.deployment, image: pod.image,
          running: pod.status === 'Running'
        };
      }
      for (name in w.k8s.deployments) {
        dep = w.k8s.deployments[name];
        var _k_deployment = entityKey(name, 'deployment');
        entities[_k_deployment] = {
          id: _k_deployment, kind: 'deployment', exists: true,
          image: dep.image, ready: dep.ready, replicas: dep.replicas,
          env: dep.env || {}
        };
      }
      for (name in w.k8s.services) {
        svc = w.k8s.services[name];
        var _k_service = entityKey(name, 'service');
        entities[_k_service] = {
          id: _k_service, kind: 'service', exists: true,
          type: svc.type, ports: svc.ports
        };
      }
      var view = { entities: entities, ports: {} };
      for (name in w.ports) view.ports[name] = w.ports[name];
      /* compatibility aliases: same objects, grouped by kind */
      view.containers = {}; view.redis = {};
      view.k8s = { pods: {}, deployments: {}, services: {} };
      for (name in entities) {
        var e = entities[name];
        if (e.kind === 'container') view.containers[name] = e;
        else if (e.kind === 'redis' || e.store) view.redis[name] = e;
        else if (e.kind === 'pod') view.k8s.pods[name] = e;
        else if (e.kind === 'deployment') view.k8s.deployments[name] = e;
        else if (e.kind === 'service') view.k8s.services[name] = e;
      }
      return view;
    }

    /* ----- command correction layer ----- */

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
      if (!name || !shell.inspectObject) return shell.run('docker inspect ' + args.join(' '));
      var obj = shell.inspectObject(name);
      if (!obj) return shell.run('docker inspect ' + name);
      var c = w.containers[name];
      var specs = portSpecsOf(name).filter(function (p) { return p.container !== null; });
      obj.Config.Image = c.image || meta.images[name] || obj.Config.Image;
      obj.HostConfig.PortBindings = {};
      obj.NetworkSettings.Ports = {};
      specs.forEach(function (p) {
        var key = p.container + '/tcp';
        obj.HostConfig.PortBindings[key] = [{ HostIp: '', HostPort: String(p.host) }];
        obj.NetworkSettings.Ports[key] = c.status === 'up' ? [{ HostIp: '0.0.0.0', HostPort: String(p.host) }] : null;
      });
      return shell.formatInspect(obj, args);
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
        taskIndex: engine.getTaskIndex()
      });
    }

    function run(rawLine) {
      var raw = String(rawLine);
      var norm = aliasNorm(SHELL.normalizeCmd(raw));
      var res;
      if (attached) {
        if (raw.trim() === '^C') {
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
      /* A pipe after an intercepted command (docker inspect x | grep Port):
         run the command here, then let the shell's filters handle the rest. */
      if (!inMode && shell.filter && SHELL.tokenize) {
        var ptoks = SHELL.tokenize(raw), segs = [[]], pi;
        for (pi = 0; pi < ptoks.length; pi++) {
          if (ptoks[pi] === '|' && ptoks[pi + 1] !== '|' && ptoks[pi - 1] !== '|') segs.push([]);
          else segs[segs.length - 1].push(ptoks[pi]);
        }
        var head0 = segs[0][0] === 'sudo' ? segs[0][1] : segs[0][0];
        if (segs.length > 1 && ptoks.indexOf('&&') < 0 && ptoks.indexOf(';') < 0 && (head0 === 'docker' || head0 === 'curl' || head0 === 'kubectl')) {
          var firstLine = segs[0].map(function (t) { return /[\s"'{}]/.test(t) ? "'" + t + "'" : t; }).join(' ');
          var pres = dispatch(firstLine, aliasNorm(SHELL.normalizeCmd(firstLine)));
          if (pres && pres.kind !== 'err') {
            var plines = pres.lines;
            for (pi = 1; pi < segs.length; pi++) {
              var fr = shell.filter(segs[pi], plines);
              if (fr.kind === 'err') { pres = fr; break; }
              plines = fr.lines;
              pres = { lines: plines, kind: 'out' };
            }
          }
          record(raw, norm, pres);
          return pres;
        }
      }
      if (!inMode) res = dispatch(raw, norm);
      if (!res) res = shell.run(raw);
      record(raw, norm, res);
      return res;
    }

    function dispatch(raw, norm) {
      var res = null;
      {
        /* Quote-aware split, so --format '{{.State.Status}}' stays one argument. */
        var toks = SHELL.tokenize ? SHELL.tokenize(norm) : norm.split(' ');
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
      return res;
    }

    function getState() {
      return {
        runner: 'terminal',
        view: buildView(),
        taskIndex: engine.getTaskIndex(),
        finished: engine.isFinished(),
        attached: attached,
        hintsUsed: engine.getHintsUsed(),
        tasks: engine.tasksState(),
        current: engine.evalTask(engine.getTaskIndex())
      };
    }

    function getProgress() {
      return {
        v: 1,
        taskIndex: engine.getTaskIndex(),
        hintsUsed: engine.getHintsUsed(),
        history: history.map(function (h) {
          return { raw: h.raw, taskIndex: h.taskIndex };
        })
      };
    }

    function restore(progress) {
      setup();
      if (!progress) return;
      (progress.history || []).forEach(function (h) {
        engine._setTaskIndex(h.taskIndex || 0);
        run(h.raw);
      });
      engine.setProgress(progress.taskIndex || 0, progress.hintsUsed || {});
    }

    setup();

    return {
      run: run,
      check: function () { return engine.check(); },
      hint: function () { return engine.hint(); },
      reset: function () { setup(); },
      getState: getState,
      getProgress: getProgress,
      restore: restore,
      evalTask: function (i) { return engine.evalTask(i); },
      evalPreds: function (preds) { return engine.evalPreds(preds); },
      getHistory: function () { return history.slice(); },
      prompt: function () { return shell.prompt(); },
      completions: function (p) { return shell.completions(p); },
      getWorld: function () { return w; },
      scenario: scenario
    };
  }

  /* ---------------- code runner ----------------
   * Executes learner code through a registered evaluator. The
   * evaluator receives (code, scenario, vars) and returns
   * {stdout: [lines], error: string|null, vars: {...}} — or a
   * Promise of that object (async evaluators such as Pyodide while
   * the engine loads). Checks read code.vars.*, code.lastStdout,
   * code.lastError, code.runs.
   *
   * An evaluator may also expose:
   *   fn.prepare(hooks, scenario) -> Promise  (lazy engine load;
   *     hooks: {onStatus(text), isCancelled()}); the UI shows the
   *     loading state and only enables Run/Check when it resolves.
   *   fn.reset(scenario)  (clear the persistent namespace; called
   *     on setup/reset so Reset truly starts over).
   * Pyodide registers as 'python' (assets/python-runner.js). A code
   * scenario without an evaluator reports that honestly. */

  var CODE_EVALUATORS = {};

  function registerCodeEvaluator(name, fn) {
    CODE_EVALUATORS[name] = fn;
  }

  function createCodeRunner(scenario) {
    var history, codeState;
    var engine = createTaskEngine(scenario, {
      view: function () { return buildView(); },
      history: function () { return history; }
    });

    function evaluator() {
      var cfg = scenario.code || {};
      return CODE_EVALUATORS[cfg.evaluator || cfg.language] || null;
    }

    function setup() {
      history = [];
      codeState = { vars: {}, lastStdout: [], lastError: null, runs: 0, lastCode: '' };
      engine.resetProgress();
      var ev = evaluator();
      if (ev && ev.reset) {
        try { ev.reset(scenario); } catch (e) { /* engine not loaded yet */ }
      }
    }

    function buildView() {
      return {
        entities: {},
        code: {
          vars: codeState.vars,
          lastStdout: codeState.lastStdout,
          lastError: codeState.lastError,
          runs: codeState.runs,
          lastCode: codeState.lastCode
        },
        ports: {}
      };
    }

    function applyResult(code, out) {
      out = out || {};
      if (out.vars) codeState.vars = out.vars;
      codeState.lastStdout = out.stdout || [];
      codeState.lastError = out.error || null;
      var res = out.error
        ? errOut(String(out.error).split('\n'))
        : okOut(out.stdout || []);
      codeState.runs++;
      codeState.lastCode = code;
      history.push({
        raw: code, norm: code,
        lines: res.lines.slice(), kind: res.kind,
        taskIndex: engine.getTaskIndex()
      });
      return res;
    }

    function run(code) {
      code = String(code);
      var cfg = scenario.code || {};
      var evName = cfg.evaluator || cfg.language;
      var ev = CODE_EVALUATORS[evName];
      if (!ev) {
        var res = errOut(['The ' + (evName || 'code') + ' runner is not loaded in this build yet.']);
        codeState.lastError = res.lines[0];
        codeState.runs++;
        codeState.lastCode = code;
        history.push({
          raw: code, norm: code,
          lines: res.lines.slice(), kind: res.kind,
          taskIndex: engine.getTaskIndex()
        });
        return res;
      }
      try {
        var out = ev(code, scenario, clone(codeState.vars));
        if (out && typeof out.then === 'function') {
          /* Async evaluator: state + history land when it resolves;
             the UI awaits this promise before printing or checking. */
          return out.then(function (resolved) {
            return applyResult(code, resolved);
          }, function (e) {
            return applyResult(code, {
              stdout: [],
              error: String((e && e.message) || e),
              vars: codeState.vars
            });
          });
        }
        return applyResult(code, out);
      } catch (e) {
        return applyResult(code, {
          stdout: [],
          error: String((e && e.message) || e),
          vars: codeState.vars
        });
      }
    }

    function getState() {
      return {
        runner: 'code',
        view: buildView(),
        taskIndex: engine.getTaskIndex(),
        finished: engine.isFinished(),
        attached: null,
        hintsUsed: engine.getHintsUsed(),
        tasks: engine.tasksState(),
        current: engine.evalTask(engine.getTaskIndex())
      };
    }

    function getProgress() {
      return {
        v: 1,
        taskIndex: engine.getTaskIndex(),
        hintsUsed: engine.getHintsUsed(),
        history: history.map(function (h) {
          return { raw: h.raw, taskIndex: h.taskIndex };
        })
      };
    }

    function restore(progress) {
      setup();
      if (!progress) return;
      /* Replay in order; async evaluators chain so each run sees
         the namespace the previous run left behind. Returns a
         promise when any replayed run is async. */
      var chain = null;
      (progress.history || []).forEach(function (h) {
        var step = function () {
          engine._setTaskIndex(h.taskIndex || 0);
          return run(h.raw);
        };
        if (chain) chain = chain.then(step);
        else {
          var r = step();
          if (r && typeof r.then === 'function') chain = r;
        }
      });
      var finish = function () {
        engine.setProgress(progress.taskIndex || 0, progress.hintsUsed || {});
      };
      if (chain) return chain.then(finish);
      finish();
    }

    /* Tier-3 light friction (Gemini review 2026-12-08): the exact-
       solution hint unlocks only after at least one Run since
       tier 2 was opened. Code runner only — terminal hints are
       unchanged. */
    var tier2RunsAt = {}; /* taskId -> codeState.runs when tier 2 opened */
    function hint() {
      var task = engine.currentTask();
      if (!task) return null;
      var used = engine.getHintsUsed()[task.id] || 0;
      var total = (task.hints || []).length;
      if (used >= total) return null;
      if (used === total - 1 && total >= 3 &&
          tier2RunsAt[task.id] !== undefined &&
          codeState.runs <= tier2RunsAt[task.id]) {
        return {
          locked: true, tier: used + 1, total: total,
          text: 'Try one run first — then this unlocks.'
        };
      }
      var h = engine.hint();
      if (h && h.tier === 2) tier2RunsAt[task.id] = codeState.runs;
      return h;
    }
    function hintGate() {
      var task = engine.currentTask();
      if (!task) return { locked: false };
      var used = engine.getHintsUsed()[task.id] || 0;
      var total = (task.hints || []).length;
      var locked = used === total - 1 && total >= 3 &&
        tier2RunsAt[task.id] !== undefined &&
        codeState.runs <= tier2RunsAt[task.id];
      return { locked: locked };
    }

    setup();

    return {
      run: run,
      check: function () { return engine.check(); },
      hint: hint,
      hintGate: hintGate,
      reset: function () { tier2RunsAt = {}; setup(); },
      getState: getState,
      getProgress: getProgress,
      restore: restore,
      evaluator: evaluator,
      evalTask: function (i) { return engine.evalTask(i); },
      evalPreds: function (preds) { return engine.evalPreds(preds); },
      getHistory: function () { return history.slice(); },
      prompt: function () { return ((scenario.code || {}).prompt) || '>>>'; },
      completions: function () { return []; },
      getWorld: function () { return codeState; },
      scenario: scenario
    };
  }

  /* ---------------- quiz runner ----------------
   * Records answers, scores them. Checks read quiz.score,
   * quiz.answered, quiz.questions.<id>.correct. Input format:
   * "answer q1 2" (choice index, 0-based) or the answer() method. */

  /* Normalize a quiz question to the v2 shape:
   *   { id, type: "mcq"|"multi"|"typed", kind, prompt, code,
   *     options: [{text, correct, why}], accept: [..], answerText,
   *     explain, doc: {label, url}, version, skill }
   * Legacy v1 {choices, answer, explain} maps to mcq options so
   * older scenarios keep working unchanged. */
  function normalizeQuizQuestion(q) {
    var type = q.type || 'mcq';
    var options = [];
    if (q.options && q.options.length) {
      options = q.options.map(function (o) {
        return { text: String(o.text == null ? '' : o.text), correct: !!o.correct, why: String(o.why || '') };
      });
    } else if (q.choices) {
      options = q.choices.map(function (c, i) {
        return { text: String(c), correct: i === q.answer, why: i === q.answer ? String(q.explain || '') : '' };
      });
    }
    return {
      id: q.id, type: type, kind: q.kind || '', prompt: q.prompt || '',
      code: q.code || '', options: options,
      accept: (q.accept || []).map(function (a) { return String(a); }),
      answerText: q.answerText || '', explain: q.explain || '',
      doc: q.doc || null, version: q.version || '', skill: q.skill || '',
      lesson: q.lesson || ''
    };
  }

  function normalizeQuizQuestions(scenario) {
    return (((scenario || {}).quiz || {}).questions || []).map(normalizeQuizQuestion);
  }

  function normalizeTyped(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[`'"]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/[.\s]+$/, '')
      .trim();
  }

  function typedCorrect(q, text) {
    var t = normalizeTyped(text);
    if (!t) return false;
    if (q.answerText && normalizeTyped(q.answerText) === t) return true;
    return q.accept.some(function (a) { return normalizeTyped(a) === t; });
  }

  function multiCorrect(q, picks) {
    var want = [];
    q.options.forEach(function (o, i) { if (o.correct) want.push(i); });
    var got = picks.slice().sort(function (a, b) { return a - b; });
    if (got.length !== want.length) return false;
    return got.every(function (v, i) { return v === want[i]; });
  }

  function createQuizRunner(scenario) {
    var history, answers;
    var questions = normalizeQuizQuestions(scenario);
    var byId = {};
    questions.forEach(function (q) { byId[q.id] = q; });
    var engine = createTaskEngine(scenario, {
      view: function () { return buildView(); },
      history: function () { return history; }
    });

    function setup() {
      history = [];
      answers = {};
      engine.resetProgress();
    }

    function score() {
      return questions.filter(function (q) {
        return answers[q.id] && answers[q.id].correct;
      }).length;
    }

    function firstScore() {
      return questions.filter(function (q) {
        return answers[q.id] && answers[q.id].firstCorrect;
      }).length;
    }

    function buildView() {
      var qs = {};
      questions.forEach(function (q) {
        var a = answers[q.id];
        qs[q.id] = {
          answered: !!a,
          correct: a ? a.correct : false,
          firstCorrect: a ? !!a.firstCorrect : false,
          attempts: a ? a.attempts : 0,
          choice: a ? a.choice : null,
          choices: a ? a.choices : [],
          typed: a ? a.typed : ''
        };
      });
      return {
        entities: {},
        quiz: {
          answers: answers,
          questions: qs,
          score: score(),
          firstScore: firstScore(),
          total: questions.length,
          answered: Object.keys(answers).length
        },
        ports: {}
      };
    }

    function record(q, value) {
      var correct, choice = null, choices = [], typed = '';
      if (q.type === 'typed') {
        typed = String(value == null ? '' : value);
        correct = typedCorrect(q, typed);
      } else if (q.type === 'multi') {
        choices = (Array.isArray(value) ? value : String(value).split(','))
          .map(function (v) { return parseInt(v, 10); })
          .filter(function (v, i, arr) { return !isNaN(v) && arr.indexOf(v) === i; })
          .sort(function (a, b) { return a - b; });
        var bad = choices.some(function (v) { return v < 0 || v >= q.options.length; });
        if (bad || !choices.length) return null;
        correct = multiCorrect(q, choices);
      } else {
        choice = parseInt(value, 10);
        if (isNaN(choice) || choice < 0 || choice >= q.options.length) return null;
        choices = [choice];
        correct = !!q.options[choice].correct;
      }
      var prev = answers[q.id];
      answers[q.id] = {
        choice: choice, choices: choices, typed: typed, correct: correct,
        attempts: prev ? prev.attempts + 1 : 1,
        firstCorrect: prev ? prev.firstCorrect : correct
      };
      return correct;
    }

    function answer(qid, value) {
      var q = byId[qid];
      if (!q) return errOut(['Unknown question: ' + qid]);
      var correct = record(q, value);
      if (correct === null) {
        return errOut(['Choice out of range for ' + qid + ' (0-' + (q.options.length - 1) + ')']);
      }
      var reveal = ((scenario.quiz || {}).reveal) || 'immediate';
      if (reveal !== 'immediate') return okOut(['Answer recorded.']);
      var lines = [correct ? 'Correct.' : 'Not quite.'];
      var a = answers[qid];
      if (q.type === 'typed') {
        if (!correct && q.answerText) lines.push('Expected: ' + q.answerText);
      } else {
        a.choices.forEach(function (ci) {
          var o = q.options[ci];
          if (o && o.why) lines.push((o.correct ? '✓ ' : '✗ ') + o.text + ' — ' + o.why);
        });
        if (!correct) {
          q.options.forEach(function (o) {
            if (o.correct && o.why && a.choices.indexOf(q.options.indexOf(o)) < 0) {
              lines.push('✓ ' + o.text + ' — ' + o.why);
            }
          });
        }
      }
      if (q.explain) lines.push(q.explain);
      return okOut(lines);
    }

    function run(line) {
      var s = String(line).trim();
      var res = null;
      var mType = /^type\s+(\S+)\s+(.+)$/i.exec(s);
      var mAns = /^(?:answer\s+)?(\S+)[\s=]+([\d,\s]+)$/i.exec(s);
      if (mType) res = answer(mType[1], mType[2]);
      else if (mAns) res = answer(mAns[1], mAns[2].replace(/\s+/g, ''));
      else res = errOut(['Answer like: answer q1 2']);
      history.push({
        raw: String(line), norm: s.toLowerCase(),
        lines: res.lines.slice(), kind: res.kind,
        taskIndex: engine.getTaskIndex()
      });
      return res;
    }

    function getState() {
      return {
        runner: 'quiz',
        view: buildView(),
        taskIndex: engine.getTaskIndex(),
        finished: engine.isFinished(),
        attached: null,
        hintsUsed: engine.getHintsUsed(),
        tasks: engine.tasksState(),
        current: engine.evalTask(engine.getTaskIndex())
      };
    }

    function getProgress() {
      return {
        v: 1,
        taskIndex: engine.getTaskIndex(),
        hintsUsed: engine.getHintsUsed(),
        history: history.map(function (h) {
          return { raw: h.raw, taskIndex: h.taskIndex };
        })
      };
    }

    function restore(progress) {
      setup();
      if (!progress) return;
      (progress.history || []).forEach(function (h) {
        engine._setTaskIndex(h.taskIndex || 0);
        run(h.raw);
      });
      engine.setProgress(progress.taskIndex || 0, progress.hintsUsed || {});
    }

    setup();

    return {
      run: run,
      answer: function (qid, value) {
        var q = byId[qid];
        if (q && q.type === 'typed') {
          return run('type ' + qid + ' ' + String(value == null ? '' : value).replace(/\s+/g, ' ').trim());
        }
        if (Array.isArray(value)) value = value.join(',');
        return run('answer ' + qid + ' ' + value);
      },
      check: function () { return engine.check(); },
      hint: function () { return engine.hint(); },
      reset: function () { setup(); },
      getState: getState,
      getProgress: getProgress,
      restore: restore,
      evalTask: function (i) { return engine.evalTask(i); },
      evalPreds: function (preds) { return engine.evalPreds(preds); },
      getHistory: function () { return history.slice(); },
      getQuestions: function () { return questions.slice(); },
      prompt: function () { return 'quiz>'; },
      completions: function () { return []; },
      getWorld: function () { return { answers: answers }; },
      scenario: scenario
    };
  }

  /* ---------------- runner dispatch ---------------- */

  var RUNNERS = {
    terminal: createTerminalRunner,
    code: createCodeRunner,
    quiz: createQuizRunner
  };

  function createRunner(scenario, SHELL) {
    var kind = scenario.runner || 'terminal';
    var impl = RUNNERS[kind];
    if (!impl) throw new Error('Unknown scenario runner: ' + kind);
    return impl(scenario, SHELL);
  }

  /* ---------------- browser UI ----------------
   * Mobile-first, one clear next action: read the task, act in the
   * work area, press Check. Progress is always visible; the state
   * panel turns green as the world becomes correct. Components are
   * small and class-based so the UI spec polish pass drops in
   * without rework. */

  /* A full command chip completes an existing prefix instead of
   * duplicating it. Symbol chips remain literal and other chips append. */
  function commandChipValue(current, insert, isSymbol) {
    var raw = String(current || ''), next = String(insert || '');
    if (isSymbol) return raw + next;
    var prefix = raw.trim(), command = next.trim();
    if (!prefix || command === prefix || command.indexOf(prefix + ' ') === 0) return next;
    return raw.replace(/\s+$/, '') + ' ' + next;
  }

  function completionPlansUrl() {
    // Carry only campaign fields. Never forward unrelated query values.
    var search = typeof window !== 'undefined' && window.location ? window.location.search : '';
    var incoming = new URLSearchParams(search);
    var params = new URLSearchParams();
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id'].forEach(function (key) {
      var value = incoming.get(key);
      if (value) params.set(key, value);
    });
    params.set('entry', 'docker_fix_completion');
    return '/?' + params.toString() + '#plans';
  }

  function completionNextStep(scenario) {
    if (scenario.id !== 'docker-fix-web') return '';
    return '<div class="sim2-next"><b>Ready for your next incident?</b>' +
      '<p>You just fixed a broken web server. Continue with 71 hands-on labs and 11 incident drills, included with any paid plan.</p>' +
      '<a class="sim2-next-cta" href="' + esc(completionPlansUrl()) + '">See plans from ₹399 (one-time) →</a>' +
      '<a class="sim2-next-alt" href="/roadmap/">Explore the roadmap</a></div>';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* esc + `code` spans, for instructions, diagnostics and hints */
  function fmt(s) {
    return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  /* Narrow-screen table rendering (Brain §10 fix, 2026-12-06):
     aligned tool tables (docker ps, kubectl get pods, ...) must
     never clip on a phone. Consecutive tabular lines are parsed
     into header + rows and rendered as stacked label:value rows
     on narrow screens, a real table on wide screens. */
  function splitTableRow(line) {
    return String(line).trim().split(/\s{2,}/).map(function (c) { return c.trim(); })
      .filter(function (c) { return c.length > 0; });
  }
  function isTableLine(line) {
    var s = String(line);
    if (s.length < 24 || s.indexOf('  ') < 0) return false;
    return splitTableRow(s).length >= 3;
  }
  function isHeaderRow(cells) {
    var joined = cells.join(' ');
    return /^(CONTAINER ID|NAME|NAMESPACE|IMAGE|STATUS|READY|REPOSITORY)\b/.test(joined) ||
      cells.every(function (c) { return /^[A-Z][A-Z0-9 /_-]*$/.test(c); });
  }
  function parseTableBlock(lines) {
    if (!lines || lines.length < 2) return null;
    var rows = lines.map(splitTableRow);
    var header = null;
    if (isHeaderRow(rows[0])) { header = rows[0]; rows = rows.slice(1); }
    if (!rows.length) return null;
    var width = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    if (width < 3) return null;
    if (!header) header = rows[0].map(function (_, i) { return 'Column ' + (i + 1); });
    rows = rows.map(function (r) {
      while (r.length < header.length) r.push('');
      if (r.length > header.length) r = r.slice(0, header.length - 1).concat([r.slice(header.length - 1).join(' ')]);
      return r;
    });
    return { header: header, rows: rows };
  }

  /* Design tokens (ui-spec §5): semantic, AA pairs on the site dark theme.
     Light-theme values drop in with the site-wide theme toggle (Wave 1 chrome). */
  var SIM2_CSS = [
    '#sim2-root{width:100%;max-width:100%;min-width:0;box-sizing:border-box;overflow:hidden;overflow-x:clip;--s2-surface:#171a22;--s2-surface2:#1d2029;--s2-btn:#232633;--s2-text:#e8eaf0;--s2-muted:#b6bdcc;--s2-border:#3a4054;--s2-accent:#f59e0b;--s2-accent-text:#1a1205;--s2-ok:#4ade80;--s2-ok-bg:#0f2a1e;--s2-ok-border:#22c55e;--s2-warn:#fbbf24;--s2-warn-bg:#2a2410;--s2-warn-border:#a16207;--s2-err:#fca5a5;--s2-err-bg:#2a1414;--s2-err-border:#b91c1c;--s2-info:#93c5fd;--s2-info-bg:#1c2233;--s2-info-border:#3b5bdb;--s2-focus:#7dd3fc;font-size:16px;line-height:1.5;background:#0d1017;border:1px solid #3a4054;border-radius:16px;padding:14px;margin:12px 0;color:#e8eaf0}',
    '#sim2-root .stepcard{background:var(--s2-surface);color:var(--s2-text);border:1px solid var(--s2-border);box-shadow:none}',
    '#sim2-root .stepcount{color:var(--s2-info)}',
    '#sim2-root code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em;color:#fcd34d;background:rgba(245,158,11,.12);padding:1px 6px;border-radius:5px}',
    '#sim2-root button:focus-visible,#sim2-root input:focus-visible,#sim2-root textarea:focus-visible,#sim2-root summary:focus-visible{outline:3px solid var(--s2-focus);outline-offset:2px}',
    '@media(prefers-reduced-motion:reduce){#sim2-root *{transition:none!important;animation:none!important}}',
    '.sim2-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}',
    '.sim2-badge{background:var(--s2-warn-bg);color:var(--s2-warn);border:1px solid var(--s2-warn-border);border-radius:999px;padding:4px 12px;font-size:13px;font-weight:700}',
    '.sim2-level{background:#14202e;color:#7dd3fc;border:1px solid #2b6cb0;border-radius:999px;padding:4px 12px;font-size:13px;font-weight:700}',
    '.sim2-grid{display:flex;flex-direction:column;gap:12px;width:100%;max-width:100%;min-width:0;box-sizing:border-box}',
    '.sim2-left{display:flex;flex-direction:column;gap:12px;min-width:0}.sim2-left>*{margin-top:0}',
    '@media(min-width:900px){.sim2-grid{display:grid;grid-template-columns:400px minmax(0,1fr);grid-template-rows:auto 1fr;grid-template-areas:"card term" "side term";align-items:start}#step-card{grid-area:card;margin:0}.sim2-grid>#term{grid-area:term}.sim2-left{grid-area:side}#sim2-root .terminal{width:100%;min-width:0;max-width:100%;margin:0;box-sizing:border-box}}',
    '.sim2-intro{color:var(--s2-text);margin:6px 0 10px;line-height:1.55;font-size:16px}',
    '#sim2-instruction{font-size:17px;line-height:1.55;color:var(--s2-text)}',
    '.sim2-scaffold{display:inline-block;background:var(--s2-info-bg);border:1px solid var(--s2-info-border);color:var(--s2-info);border-radius:999px;padding:3px 12px;font-size:13px;font-weight:700;margin:4px 0 6px}',
    '.sim2-btn{min-height:48px;padding:12px 18px;border-radius:12px;border:1px solid var(--s2-border);background:var(--s2-btn);color:var(--s2-text);font-weight:700;font-size:16px;cursor:pointer}',
    '.sim2-btn.primary{background:var(--s2-accent);border-color:var(--s2-accent);color:var(--s2-accent-text);flex:1}',
    '.sim2-btn.warn{background:var(--s2-err-bg);border-color:var(--s2-err-border);color:var(--s2-err)}',
    '.sim2-btn:disabled{opacity:.45;cursor:default}',
    '.sim2-bar{position:sticky;bottom:0;z-index:20;display:flex;gap:8px;align-items:stretch;margin-top:12px;padding:10px 0 calc(10px + env(safe-area-inset-bottom,0px));background:#0d1017;border-top:1px solid var(--s2-border);box-shadow:0 -10px 18px -6px rgba(0,0,0,.55)}',
    '.sim2-bar .sim2-btn{white-space:nowrap}',
    '@media(max-width:430px){.sim2-bar{gap:6px}.sim2-bar .sim2-btn{padding:12px 12px;font-size:15px}}',
    '.sim2-diag{margin-top:10px;display:flex;flex-direction:column;gap:6px}',
    '.sim2-diag .pass{background:var(--s2-ok-bg);border:1px solid var(--s2-ok-border);color:#bbf7d0;border-radius:8px;padding:10px 12px;line-height:1.5;font-size:15px}',
    '.sim2-diag .fail{background:var(--s2-warn-bg);border:1px solid var(--s2-warn-border);color:#fde68a;border-radius:8px;padding:10px 12px;line-height:1.5;font-size:15px}',
    '.sim2-diag .clean{background:var(--s2-info-bg);border:1px solid var(--s2-info-border);color:#dbeafe;border-radius:8px;padding:10px 12px;line-height:1.5;font-size:15px}',
    '.sim2-diag code,.sim2-hint code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;background:rgba(255,255,255,.08);padding:1px 5px;border-radius:5px}',
    '.sim2-hint{background:var(--s2-info-bg);border:1px solid var(--s2-info-border);color:#dbeafe;border-radius:8px;padding:10px 12px;margin-top:8px;line-height:1.55;font-size:15px}',
    '.sim2-hint b{color:var(--s2-info)}',
    '.sim2-state{margin-top:12px;border:1px solid var(--s2-border);border-radius:12px;padding:10px;background:var(--s2-surface)}',
    '.sim2-state summary{cursor:pointer;font-weight:700;min-height:44px;display:flex;align-items:center;color:var(--s2-text)}',
    '.sim2-cards{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
    '.sim2-card{border:1px solid var(--s2-border);border-radius:10px;padding:10px;background:var(--s2-surface2);color:var(--s2-text)}',
    '.sim2-card.ok{border-color:var(--s2-ok-border);background:#12241a}',
    '.sim2-card.fix{border-color:var(--s2-warn-border)}',
    '.sim2-card h2{margin:0 0 6px;font-size:15px;line-height:1.35;color:inherit;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}',
    '.sim2-status{font-size:12px;font-weight:700;border-radius:999px;padding:2px 10px;border:1px solid var(--s2-border);color:var(--s2-muted)}',
    '.sim2-status.ok{color:#bbf7d0;border-color:var(--s2-ok-border);background:var(--s2-ok-bg)}',
    '.sim2-status.fix{color:#fde68a;border-color:var(--s2-warn-border);background:var(--s2-warn-bg)}',
    '.sim2-card .row{display:flex;justify-content:space-between;gap:10px;font-size:14px;padding:2px 0}',
    '.sim2-card .row span:first-child{color:var(--s2-muted)}',
    '.sim2-card .goal{font-size:13px;color:var(--s2-muted);margin-top:6px}',
    '.sim2-card.ok .goal{color:#bbf7d0}',
    '.sim2-tasks{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}',
    '.sim2-tasks li{border:1px solid var(--s2-border);border-radius:8px;padding:9px 11px;font-size:14px;color:#d5dae6;background:var(--s2-surface);line-height:1.45}',
    '.sim2-tasks li.current{border-color:var(--s2-accent);color:#fff}',
    '.sim2-tasks li.done{opacity:.7}',
    '.sim2-tasks .assisted{color:var(--s2-warn);font-weight:700}',
    '.sim2-finish{margin-top:12px;background:var(--s2-ok-bg);border:1px solid var(--s2-ok-border);color:#d1fae5;border-radius:12px;padding:14px;line-height:1.6;font-size:16px}',
    '.sim2-finish ul{margin:8px 0;padding-left:22px}',
    '.sim2-next{margin-top:16px;padding-top:14px;border-top:1px solid var(--s2-ok-border)}',
    '.sim2-next p{margin:6px 0 12px}',
    '.sim2-next-cta{display:inline-block;padding:11px 14px;border-radius:8px;background:#fbbf24;color:#1f2937;font-weight:700;text-decoration:none;line-height:1.35}',
    '.sim2-next-alt{display:inline-block;margin:8px 0 0 12px;color:#d1fae5;text-decoration:underline}',
    '.sim2-next a:focus-visible{outline:2px solid #fff;outline-offset:3px}',
    '.sim2-line{white-space:pre-wrap;word-break:break-word}',
    '.sim2-pre{white-space:pre-wrap;overflow-wrap:anywhere}',
    '.sim2-err{color:#fca5a5}',
    '.sim2-note{color:var(--s2-muted)}',
    '#sim2-root .terminal{min-width:0;max-width:100%;box-sizing:border-box}',
    '.sim2-grid>*{min-width:0}',
    '#sim2-root .term-out{overflow-x:hidden;overflow-x:clip;overflow-y:auto;font-size:14px;width:100%;min-width:0;max-width:100%;box-sizing:border-box}',
    '.sim2-tablewrap{overflow-x:auto;width:100%;max-width:100%;min-width:0;box-sizing:border-box;margin:4px 0}',
    '.sim2-tablewrap:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}',
    '.sim2-table{display:table;width:max-content;min-width:100%;border-collapse:collapse;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;line-height:1.45}',
    '.sim2-thead{display:table-header-group;color:var(--s2-muted);font-weight:700}',
    '.sim2-trow{display:table-row}',
    '.sim2-cell{display:table-cell;padding:2px 14px 2px 0;white-space:nowrap;vertical-align:top}',
    '@media(max-width:560px){.sim2-tablewrap{overflow-x:hidden;overflow-x:clip}.sim2-table{display:block;width:100%;max-width:100%;min-width:0}.sim2-thead{display:none}.sim2-trow{display:block;border-bottom:1px solid var(--s2-border);padding:6px 0;min-width:0}.sim2-trow:last-child{border-bottom:none}.sim2-cell{display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr);justify-content:space-between;gap:12px;white-space:normal;overflow-wrap:anywhere;padding:1px 0;min-width:0}.sim2-cell::before{content:attr(data-label);color:var(--s2-muted);min-width:0;font-weight:700;overflow-wrap:anywhere}}',
    /* Brain QC 2026-12-08: in the lesson workspace the terminal is
       narrow on wide screens too — stack by container width. */
    '@container(max-width:680px){.sim2-tablewrap{overflow-x:hidden;overflow-x:clip}.sim2-table{display:block;width:100%;max-width:100%;min-width:0}.sim2-thead{display:none}.sim2-trow{display:block;border-bottom:1px solid var(--s2-border);padding:6px 0;min-width:0}.sim2-trow:last-child{border-bottom:none}.sim2-cell{display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr);justify-content:space-between;gap:12px;white-space:normal;overflow-wrap:anywhere;padding:1px 0;min-width:0}.sim2-cell::before{content:attr(data-label);color:var(--s2-muted);min-width:0;font-weight:700;overflow-wrap:anywhere}}',
    '#sim2-input{font-size:16px;flex:1 1 auto;min-width:0}',
    '#sim2-input{color:#e6edf3;caret-color:#7ee787;font-family:ui-monospace,Menlo,Consolas,monospace}',
    '#sim2-input:focus::placeholder{opacity:.35}',
    '#sim2-root .term-input-row{min-width:0;max-width:100%;box-sizing:border-box;background:#0d1117}',
    '#sim2-root .term-input-row:focus-within{background:#161b22;box-shadow:inset 0 0 0 1px rgba(126,231,135,.35)}',
    '#sim2-root .tprompt{flex:none;color:#7ee787;font-weight:700;text-shadow:0 0 6px rgba(126,231,135,.25)}',
    '#sim2-root .terminal{overflow-x:clip;background:linear-gradient(180deg,#0d1117,#0a0e14)}',
    /* Blinking block cursor (look only; native caret is fallback). */
    '.term-input-wrap{position:relative;flex:1;min-width:0;display:flex;align-items:center;overflow:hidden}',
    '.term-cursor{position:absolute;top:50%;width:9px;height:18px;margin-top:-9px;background:rgba(126,231,135,.85);pointer-events:none;opacity:0}',
    '.term-input-wrap:focus-within .term-cursor.on{opacity:1;animation:term-blink 1.06s steps(1) infinite}',
    '@keyframes term-blink{0%,49%{opacity:1}50%,100%{opacity:0}}',
    '@media(prefers-reduced-motion:reduce){.term-input-wrap:focus-within .term-cursor.on{animation:none}}',
    '.sim2-chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px 2px;max-width:100%;box-sizing:border-box}',
    '.sim2-chip{flex:none;max-width:100%;white-space:normal;overflow-wrap:anywhere;text-align:left;min-height:44px;padding:8px 14px;border-radius:999px;border:1px solid var(--s2-border);background:var(--s2-btn);color:var(--s2-text);font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;cursor:pointer}',
    '.sim2-chip.sym{min-width:44px;padding:8px 10px;text-align:center}',
    '.sim2-code{width:100%;box-sizing:border-box;min-height:150px;background:#0d1117;color:#e6edf3;caret-color:#7ee787;border:1px solid var(--s2-border);border-radius:10px;padding:10px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:16px;line-height:1.5}',
    '.sim2-code:focus{border-color:rgba(126,231,135,.5);outline:none;box-shadow:0 0 0 1px rgba(126,231,135,.3)}',
    '.sim2-code[readonly]{opacity:.65}',
    /* Symbol accessory bar (Gemini review 2026-12-08): one row of
       code symbols for phone keyboards, narrow screens only. */
    '.sim2-symbar{display:none;gap:6px;margin-top:8px;overflow-x:auto;padding-bottom:2px}',
    '@media(max-width:1023px){.sim2-symbar{display:flex}}',
    '.sim2-sym{flex:1 0 auto;min-width:40px;min-height:44px;padding:6px 8px;border-radius:8px;border:1px solid var(--s2-border);background:var(--s2-btn);color:var(--s2-text);font-family:ui-monospace,Menlo,Consolas,monospace;font-size:16px;cursor:pointer}',
    '.sim2-hint.locked{border-color:var(--s2-warn,#b45309)}',
    '.sim2-engine{border:1px solid var(--s2-info-border);background:var(--s2-info-bg);color:#dbeafe;border-radius:10px;padding:12px;margin-bottom:10px;line-height:1.55;font-size:15px}',
    '.sim2-engine.err{border-color:var(--s2-err-border);background:var(--s2-err-bg);color:#fecaca}',
    '.sim2-engine-bar{height:10px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin:10px 0}',
    '.sim2-engine-fill{height:100%;width:35%;border-radius:999px;background:var(--s2-info);animation:sim2-eng-slide 1.2s ease-in-out infinite alternate}',
    '@keyframes sim2-eng-slide{from{margin-left:0}to{margin-left:65%}}',
    '.sim2-engine-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}',
    '.sim2-actions{display:flex;gap:8px;margin-top:10px}',
    '.sim2-quiz-q{border:1px solid var(--s2-border);border-radius:12px;padding:12px;margin-bottom:10px;background:var(--s2-surface);color:var(--s2-text)}',
    '.sim2-quiz-q h2{margin:0 0 8px;font-size:16px;line-height:1.45;color:inherit}',
    '.sim2-choice{display:block;width:100%;text-align:left;min-height:48px;margin:6px 0;padding:10px 12px;border-radius:10px;border:1px solid var(--s2-border);background:var(--s2-btn);color:var(--s2-text);font-size:15px;cursor:pointer}',
    '.sim2-choice.correct{border-color:var(--s2-ok-border);background:#12241a}',
    '.sim2-choice.wrong{border-color:var(--s2-err-border);background:var(--s2-err-bg)}',
    '.sim2-quiz-explain{font-size:14px;color:var(--s2-muted);margin-top:6px;line-height:1.5}',
    /* Mobile nudge (Gemini 7.8 fix): in-flow, dismissible, phone widths only. */
    '.sim2-nudge{display:flex;align-items:center;gap:10px;justify-content:space-between;border:1px solid var(--s2-info-border);background:var(--s2-info-bg);color:var(--s2-text);border-radius:10px;padding:8px 10px;margin:8px 0;font-size:14px;line-height:1.45}',
    '.sim2-nudge-x{flex:none;min-height:44px;padding:6px 12px;border-radius:8px;border:1px solid var(--s2-border);background:var(--s2-btn);color:var(--s2-text);font-size:14px;cursor:pointer}',
    '@media(min-width:681px){.sim2-nudge{display:none}}',
    '.sim2-quiz-code{background:var(--s2-code-bg,#0d1526);color:#dbe7ff;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.5;overflow-x:auto;white-space:pre-wrap;word-break:break-word;margin:0 0 10px}',
    '.sim2-choice.picked{border-color:var(--s2-accent,#0f766e);box-shadow:inset 0 0 0 1px var(--s2-accent,#0f766e)}',
    '.sim2-choice.reveal{border-color:#15803d}',
    '.sim2-quiz-typed{display:flex;gap:8px;flex-wrap:wrap}',
    '.sim2-quiz-input{flex:1 1 200px;min-height:48px;border:1px solid var(--s2-border);border-radius:10px;padding:10px 12px;font-size:16px;background:var(--s2-surface);color:var(--s2-text)}',
    '.sim2-quiz-why{font-size:14px;line-height:1.5;margin-top:6px}',
    '.sim2-quiz-why.ok{color:#15803d}',
    '.sim2-quiz-why.no{color:#b91c1c}'
  ].join('\n');

  function defaultRows(e) {
    var rows = [];
    if (!e) return [['Status', 'does not exist']];
    if (e.kind === 'container' && !e.store) {
      rows.push(['Status', statusWord(e.status)]);
      rows.push(['Image', e.image || '—']);
      rows.push(['Ports', formatValue(e.ports)]);
      rows.push(['Background', e.detached === null ? '—' : e.detached ? 'yes (-d)' : 'no (attached)']);
    } else if (e.kind === 'redis' || e.store) {
      rows.push(['Status', statusWord(e.status)]);
      rows.push(['Role', e.role === 'replica' ? 'replica of ' + e.replicaOf : 'primary']);
      if (!e.keyNames.length) rows.push(['Keys', 'none yet']);
      e.keyNames.slice(0, 6).forEach(function (k) { rows.push([k, e.keys[k].value]); });
    } else if (e.kind === 'pod') {
      rows.push(['Status', e.status]);
      rows.push(['Ready', e.ready]);
      rows.push(['Restarts', String(e.restarts)]);
    } else if (e.kind === 'deployment') {
      rows.push(['Image', e.image]);
      rows.push(['Ready', e.ready]);
      if (e.env && e.env.DB_HOST) rows.push(['DB_HOST', e.env.DB_HOST]);
    } else if (e.kind === 'service') {
      rows.push(['Type', e.type]);
      rows.push(['Ports', e.ports]);
    } else {
      Object.keys(e).forEach(function (k) {
        if (k === 'id' || k === 'kind' || k === 'exists') return;
        var v = e[k];
        if (v === null || typeof v !== 'object') rows.push([k, formatValue(v)]);
      });
    }
    return rows;
  }

  function cardRows(card, view) {
    if (card.fields) {
      return card.fields.map(function (f) {
        return [f.label, formatValue(getPath(view, f.path), f.path)];
      });
    }
    return defaultRows(view.entities[card.entity]);
  }

  function initUI() {
    var root = document.getElementById('sim2-root');
    if (!root || !window.SIM2_SCENARIO || !window.SIMSHELL) return;
    var scenario = window.SIM2_SCENARIO;
    var kind = scenario.runner || 'terminal';
    var runner = createRunner(scenario, window.SIMSHELL);
    window.SIM2_RUNNER = runner;

    var style = document.createElement('style');
    style.textContent = SIM2_CSS;
    document.head.appendChild(style);

    var workArea = '';
    if (kind === 'terminal') {
      var chips = (scenario.chips || []).map(function (c) {
        var label = typeof c === 'string' ? c : c.label;
        var insert = typeof c === 'string' ? c : c.insert;
        return '<button class="sim2-chip" type="button" data-insert="' + esc(insert) + '">' + esc(label) + '</button>';
      }).join('');
      var symbols = ['-', '/', ':', '|', '"', "'", '=', '_', '.'].map(function (s) {
        return '<button class="sim2-chip sym" type="button" data-insert="' + esc(s) + '" data-sym="1" aria-label="insert ' + esc(s) + '">' + esc(s) + '</button>';
      }).join('');
      workArea =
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
          (chips ? '<div class="sim2-chips" aria-label="Tap a command to insert it">' + chips + '</div>' : '') +
          '<div class="sim2-chips" aria-label="Symbol keys">' + symbols + '</div>' +
          '<div class="term-input-row">' +
            '<span class="tprompt" id="sim2-prompt">learner@devops:~$</span>' +
            '<span class="term-input-wrap">' +
            '<input id="sim2-input" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="type a command, press Enter" aria-label="Command input">' +
            '<span class="term-cursor" aria-hidden="true"></span></span>' +
          '</div>' +
        '</div>';
    } else if (kind === 'code') {
      workArea =
        '<div class="terminal" id="term" role="region" aria-label="Practice code editor">' +
          '<span id="main" tabindex="-1"></span>' +
          '<div class="term-chrome"><span class="status-dot"></span>' +
          '<span class="container-name">' + esc(((scenario.code || {}).language) || 'code') + ' — practice</span></div>' +
          '<div style="padding:10px">' +
            '<div class="sim2-engine" id="sim2-engine" role="status" aria-live="polite" hidden>' +
              '<div id="sim2-engine-text"></div>' +
              '<div class="sim2-engine-bar" id="sim2-engine-bar"><div class="sim2-engine-fill"></div></div>' +
              '<div class="sim2-engine-actions">' +
                '<button class="sim2-btn" id="sim2-engine-cancel" type="button">Cancel</button>' +
                '<button class="sim2-btn primary" id="sim2-engine-retry" type="button" hidden>Retry loading</button>' +
              '</div>' +
            '</div>' +
            '<textarea class="sim2-code" id="sim2-code" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" aria-label="Your code"></textarea>' +
            '<div class="sim2-symbar" id="sim2-symbar" aria-label="Code symbol keys">' +
              ['"', "'", '(', ')', ':', '=', '_', 'Tab', '+', '-', '*', '/'].map(function (s) {
                return '<button class="sim2-sym" type="button" data-sym="' + esc(s) + '" aria-label="insert ' + esc(s) + '">' + esc(s) + '</button>';
              }).join('') +
            '</div>' +
            '<div class="sim2-actions"><button class="sim2-btn primary" id="sim2-run" type="button">Run</button>' +
            '<button class="sim2-btn" id="sim2-stop" type="button" hidden>Stop</button></div>' +
            '<div class="term-out" id="sim2-out" role="log" aria-live="polite" style="margin-top:10px"></div>' +
          '</div>' +
        '</div>';
    } else if (kind === 'quiz') {
      workArea = '<div id="term"><span id="main" tabindex="-1"></span><div id="sim2-quiz"></div></div>';
    }

    /* Mobile nudge (Gemini 7.8 fix 2026-12-09): at phone widths
       a small in-flow hint — long labs are easier on a laptop.
       In-flow above the intro, never an overlay, so it can
       never cover the input or Check controls. Dismissal
       persists in localStorage ('dk-mobile-nudge-v1', shared
       with the classic sims via sim-chrome.js). */
    var nudgeHtml = '';
    try {
      var nudgeDismissed = window.localStorage.getItem('dk-mobile-nudge-v1') === '1';
      var narrow = window.matchMedia && window.matchMedia('(max-width: 680px)').matches;
      if (!nudgeDismissed && narrow) {
        nudgeHtml =
          '<div class="sim2-nudge" id="sim2-nudge" role="note">' +
          '<span>Best on a laptop for long labs — this works on your phone too.</span>' +
          '<button class="sim2-nudge-x" id="sim2-nudge-x" type="button" aria-label="Dismiss this hint">Got it</button>' +
          '</div>';
      }
    } catch (e) { nudgeHtml = ''; }

    root.innerHTML =
      '<div class="sim2-head"><span class="sim2-badge">' +
        esc(scenario.badge || 'Practice simulation — not a real cluster') +
      '</span><span class="sim2-level">' +
        esc(SCAFFOLD_LABELS[scenario.difficulty || 'guided'].split(' — ')[0] + ' level') +
      '</span></div>' +
      nudgeHtml +
      '<p class="sim2-intro">' + fmt(scenario.intro || '') + '</p>' +
      // DOM order = phone reading order: current task, then the workspace,
      // then live state and the task list. Desktop places them in two
      // columns with a grid (see .sim2-grid styles).
      '<div class="sim2-grid">' +
        '<div class="stepcard" id="step-card">' +
          '<div class="step-head"><span class="stepcount" id="sim2-count"></span></div>' +
          '<span class="sim2-scaffold" id="sim2-scaffold"></span>' +
          '<div id="sim2-instruction"></div>' +
          '<div class="sim2-diag" id="sim2-diag" aria-live="polite"></div>' +
          '<div id="sim2-hints"></div>' +
        '</div>' +
        workArea +
        '<div class="sim2-left">' +
          '<details class="sim2-state" open><summary>Live state — turns green when correct</summary>' +
            '<div class="sim2-cards" id="sim2-cards"></div></details>' +
          '<ol class="sim2-tasks" id="sim2-tasks"></ol>' +
          '<div class="sim2-finish" id="sim2-finish" hidden></div>' +
        '</div>' +
      '</div>' +
      '<div class="sim2-bar" role="region" aria-label="Simulation actions">' +
        '<button class="sim2-btn primary" id="sim2-check" type="button">Check my work</button>' +
        '<button class="sim2-btn" id="sim2-hint-btn" type="button">Hint</button>' +
        '<button class="sim2-btn" id="sim2-reset" type="button">Reset</button>' +
      '</div>';

    var out = document.getElementById('sim2-out');
    var input = document.getElementById('sim2-input');

    var nudgeX = document.getElementById('sim2-nudge-x');
    if (nudgeX) {
      nudgeX.addEventListener('click', function () {
        try { window.localStorage.setItem('dk-mobile-nudge-v1', '1'); } catch (e) {}
        var n = document.getElementById('sim2-nudge');
        if (n && n.parentNode) n.parentNode.removeChild(n);
      });
    }

    /* Blinking block cursor (look only): green block at the caret,
       measured from the input font; native caret is the fallback. */
    if (input) {
      var cursorEl = root.querySelector('.term-cursor');
      var measureCtx = null;
      var placeCursor = function () {
        if (!cursorEl) return;
        var show = document.activeElement === input &&
          input.selectionStart === input.selectionEnd;
        if (!show) { cursorEl.classList.remove('on'); return; }
        try {
          if (!measureCtx) {
            measureCtx = document.createElement('canvas').getContext('2d');
          }
          var cs = window.getComputedStyle(input);
          measureCtx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' +
            cs.fontFamily;
          var before = input.value.slice(0, input.selectionStart || 0);
          var left = measureCtx.measureText(before).width -
            (input.scrollLeft || 0);
          if (left < 0 || left > input.clientWidth - 10) {
            cursorEl.classList.remove('on');
            return;
          }
          cursorEl.style.left = left + 'px';
          cursorEl.classList.add('on');
        } catch (e) { cursorEl.classList.remove('on'); }
      };
      ['input', 'keyup', 'click', 'focus', 'select'].forEach(function (ev) {
        input.addEventListener(ev, placeCursor);
      });
      input.addEventListener('blur', function () {
        if (cursorEl) cursorEl.classList.remove('on');
      });
    }
    var codeEl = document.getElementById('sim2-code');
    var quizEl = document.getElementById('sim2-quiz');
    var promptEl = document.getElementById('sim2-prompt');
    var countEl = document.getElementById('sim2-count');
    var scaffoldEl = document.getElementById('sim2-scaffold');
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
    var lastTaskIndex = -1;
    var startedAt = Date.now();
    try {
      var savedStart = Number(localStorage.getItem('sim2:' + scenario.id + ':startedAt'));
      if (savedStart > 0) startedAt = savedStart;
      else localStorage.setItem('sim2:' + scenario.id + ':startedAt', String(startedAt));
    } catch (e) { /* storage unavailable */ }
    function focusInput() { if (input) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } } }

    /* Focus-scroll guard. When the input gains focus, the browser scrolls
       every scrollable ancestor so the field is visible. Any ancestor with
       horizontal scrollable overflow (the overflow:hidden root, the output
       scroller, a table wrap, the document itself) can be shifted left by
       that scroll, clipping the stacked-table labels and the prompt at the
       exact moment the learner starts typing. Reset every horizontal
       scroll position on focus — immediately, next frame, and after the
       on-screen keyboard settles — so the terminal can never sit shifted.
       The CSS half of the fix (overflow-x:clip + shrinkable input) removes
       the overflow this scroll feeds on. */
    function resetHScroll() {
      if (root) root.scrollLeft = 0;
      if (out) out.scrollLeft = 0;
      if (root) {
        var term = root.querySelector('.terminal');
        if (term) term.scrollLeft = 0;
        var wraps = root.querySelectorAll('.sim2-tablewrap');
        for (var i = 0; i < wraps.length; i++) wraps[i].scrollLeft = 0;
      }
      var se = document.scrollingElement;
      if (se && se.scrollLeft) se.scrollLeft = 0;
    }
    function guardFocusScroll() {
      resetHScroll();
      if (window.requestAnimationFrame) requestAnimationFrame(resetHScroll);
      setTimeout(resetHScroll, 60);
      setTimeout(resetHScroll, 350);
    }

    var tableBuf = [];
    function flushTable() {
      if (!tableBuf.length || !out) { tableBuf = []; return; }
      var parsed = parseTableBlock(tableBuf);
      var buf = tableBuf; tableBuf = [];
      if (!parsed) {
        buf.forEach(function (t) {
          var d = document.createElement('div');
          d.className = 'sim2-line sim2-pre'; d.textContent = t; out.appendChild(d);
        });
        return;
      }
      var wrap = document.createElement('div');
      wrap.className = 'sim2-tablewrap';
      wrap.setAttribute('tabindex', '0');
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', 'Command output table, scroll sideways for more columns');
      var table = document.createElement('div');
      table.className = 'sim2-table';
      table.setAttribute('role', 'table');
      table.setAttribute('aria-label', parsed.header.join(', '));
      var head = document.createElement('div');
      head.className = 'sim2-thead';
      var hrow = document.createElement('div'); hrow.className = 'sim2-trow';
      parsed.header.forEach(function (h) {
        var c = document.createElement('span'); c.className = 'sim2-cell'; c.textContent = h; hrow.appendChild(c);
      });
      head.appendChild(hrow); table.appendChild(head);
      parsed.rows.forEach(function (r) {
        var row = document.createElement('div'); row.className = 'sim2-trow';
        r.forEach(function (v, i) {
          var c = document.createElement('span'); c.className = 'sim2-cell';
          c.setAttribute('data-label', parsed.header[i] || '');
          c.textContent = v; row.appendChild(c);
        });
        table.appendChild(row);
      });
      wrap.appendChild(table);
      out.appendChild(wrap);
      out.scrollLeft = 0; out.scrollTop = out.scrollHeight;
    }

    function printLine(text, cls) {
      if (!out) return;
      if (!cls && isTableLine(text)) { tableBuf.push(text); return; }
      flushTable();
      var div = document.createElement('div');
      div.className = 'sim2-line' + (text.indexOf('  ') >= 0 ? ' sim2-pre' : '') + (cls ? ' ' + cls : '');
      div.textContent = text;
      out.appendChild(div);
      out.scrollLeft = 0; out.scrollTop = out.scrollHeight;
    }

    function printCmd(line) {
      if (!out) return;
      flushTable();
      var div = document.createElement('div');
      div.className = 'sim2-line';
      var p = document.createElement('span');
      p.className = 'tprompt';
      p.textContent = (promptEl ? promptEl.textContent : runner.prompt()) + ' ';
      div.appendChild(p);
      div.appendChild(document.createTextNode(line));
      out.appendChild(div);
      out.scrollLeft = 0; out.scrollTop = out.scrollHeight;
    }

    function printResult(res) {
      if (!res || !out) return;
      if (res.clear) { tableBuf = []; out.innerHTML = ''; return; }
      (res.lines || []).forEach(function (l) {
        /* Brain polish 2026-12-09: Python panel output lines
           carry the REPL prompt for terminal feel. Rendering
           only — checks read the raw history lines. */
        var text = (kind === 'code' && res.kind !== 'err')
          ? '>>> ' + l : l;
        printLine(text, res.kind === 'err' ? 'sim2-err' : '');
      });
      flushTable();
    }

    function refreshPrompt() { if (promptEl) promptEl.textContent = runner.prompt(); }

    function saveProgress() {
      try {
        localStorage.setItem('sim2:' + scenario.id, JSON.stringify(runner.getProgress()));
      } catch (e) { /* storage unavailable: progress just will not persist */ }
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
        var chip = card.target
          ? (ok ? '<span class="sim2-status ok">✓ goal reached</span>' : '<span class="sim2-status fix">! needs fix</span>')
          : '<span class="sim2-status">info</span>';
        return '<div class="sim2-card' + (ok ? ' ok' : card.target ? ' fix' : '') + '"><h2>' +
          esc(card.label || card.entity || '') + chip + '</h2>' +
          rows + (card.targetText ? '<div class="goal">' + esc(card.targetText) + '</div>' : '') + '</div>';
      }).join('');
      if (progFill) {
        progFill.style.width = Math.round((st.taskIndex / scenario.tasks.length) * 100) + '%';
      }
    }

    function renderQuiz() {
      if (!quizEl) return;
      var view = runner.getState().view;
      var questions = runner.getQuestions ? runner.getQuestions() : normalizeQuizQuestions(scenario);
      quizEl.innerHTML = questions.map(function (q, qi) {
        var st = view.quiz.questions[q.id] || {};
        var code = q.code ? '<pre class="sim2-quiz-code">' + esc(q.code) + '</pre>' : '';
        var body = '';
        if (q.type === 'typed') {
          body = '<div class="sim2-quiz-typed"><input type="text" class="sim2-quiz-input" data-qid="' + esc(q.id) +
            '" value="' + esc(st.typed || '') + '" placeholder="Type your answer" aria-label="Your answer">' +
            '<button class="sim2-choice sim2-quiz-submit" type="button" data-qid="' + esc(q.id) + '">Check</button></div>';
        } else {
          body = q.options.map(function (o, ci) {
            var cls = 'sim2-choice';
            var picked = (st.choices || []).indexOf(ci) >= 0;
            if (st.answered && picked) cls += o.correct ? ' correct' : ' wrong';
            if (st.answered && o.correct && !st.correct) cls += ' reveal';
            if (q.type === 'multi' && picked && !st.answered) cls += ' picked';
            return '<button class="' + cls + '" type="button" data-qid="' + esc(q.id) + '" data-choice="' + ci + '"' +
              (q.type === 'multi' ? ' aria-pressed="' + (picked ? 'true' : 'false') + '"' : '') + '>' +
              esc(o.text) + '</button>';
          }).join('');
          if (q.type === 'multi') {
            body += '<button class="sim2-choice sim2-quiz-submit" type="button" data-qid="' + esc(q.id) + '">Check my picks</button>';
          }
        }
        var why = '';
        if (st.answered) {
          var bits = [];
          if (q.type === 'typed') {
            bits.push('<div class="sim2-quiz-why ' + (st.correct ? 'ok' : 'no') + '">' +
              (st.correct ? '✓ ' : '✗ ') + esc(q.answerText || '') +
              (q.explain ? ' — ' + esc(q.explain) : '') + '</div>');
          } else {
            q.options.forEach(function (o, ci) {
              var picked = (st.choices || []).indexOf(ci) >= 0;
              if ((picked || o.correct) && o.why) {
                bits.push('<div class="sim2-quiz-why ' + (o.correct ? 'ok' : 'no') + '">' +
                  (o.correct ? '✓ ' : '✗ ') + esc(o.text) + ' — ' + esc(o.why) + '</div>');
              }
            });
            if (q.explain) bits.push('<div class="sim2-quiz-explain">' + esc(q.explain) + '</div>');
          }
          why = bits.join('');
        }
        return '<div class="sim2-quiz-q"><h2>' + (qi + 1) + '. ' + esc(q.prompt) + '</h2>' + code + body + why + '</div>';
      }).join('');
      Array.prototype.forEach.call(quizEl.querySelectorAll('.sim2-choice[data-choice]'), function (btn) {
        btn.addEventListener('click', function () {
          var qid = btn.getAttribute('data-qid');
          var q = null;
          questions.forEach(function (x) { if (x.id === qid) q = x; });
          if (q && q.type === 'multi') {
            var st2 = runner.getState().view.quiz.questions[qid] || {};
            var picks = (st2.choices || []).slice();
            var ci = parseInt(btn.getAttribute('data-choice'), 10);
            var at = picks.indexOf(ci);
            if (at >= 0) picks.splice(at, 1); else picks.push(ci);
            btn.classList.toggle('picked', at < 0);
            btn.setAttribute('aria-pressed', at < 0 ? 'true' : 'false');
            btn._picks = picks;
            quizEl._picks = quizEl._picks || {};
            quizEl._picks[qid] = picks;
            return;
          }
          runner.answer(qid, btn.getAttribute('data-choice'));
          renderAll();
          saveProgress();
        });
      });
      Array.prototype.forEach.call(quizEl.querySelectorAll('.sim2-quiz-submit'), function (btn) {
        btn.addEventListener('click', function () {
          var qid = btn.getAttribute('data-qid');
          var q = null;
          questions.forEach(function (x) { if (x.id === qid) q = x; });
          if (q && q.type === 'typed') {
            var inp = quizEl.querySelector('.sim2-quiz-input[data-qid="' + qid + '"]');
            runner.answer(qid, inp ? inp.value : '');
          } else {
            var picks = (quizEl._picks && quizEl._picks[qid]) || [];
            if (!picks.length) return;
            runner.answer(qid, picks);
          }
          renderAll();
          saveProgress();
        });
      });
    }

    function applyStarter(st) {
      if (st.taskIndex === lastTaskIndex) return;
      lastTaskIndex = st.taskIndex;
      var task = scenario.tasks[st.taskIndex];
      if (!task) return;
      if (kind === 'terminal' && input) {
        input.value = task.starter || '';
      } else if (kind === 'code' && codeEl) {
        codeEl.value = task.starter || ((scenario.code || {}).starter) || '';
      }
    }

    function assistedOf(st, task) {
      var total = (task.hints || []).length;
      return total > 0 && (st.hintsUsed[task.id] || 0) >= total;
    }

    function renderTasks() {
      var st = runner.getState();
      tasksEl.innerHTML = st.tasks.map(function (t, i) {
        var mark = t.status === 'done' ? '✓' : t.status === 'current' ? '▶' : '○';
        var assisted = t.status === 'done' && assistedOf(st, scenario.tasks[i])
          ? ' <span class="assisted">(solution shown)</span>' : '';
        return '<li class="' + t.status + '">' + mark + ' Task ' + (i + 1) + ': ' + fmt(t.instruction) + assisted + '</li>';
      }).join('');
      if (st.finished) {
        countEl.textContent = 'All ' + scenario.tasks.length + ' tasks done';
        scaffoldEl.textContent = 'Complete';
        instrEl.innerHTML = '<b>Scenario complete.</b> Reset to play again, or try breaking it on purpose and fixing it.';
        checkBtn.disabled = true;
        hintBtn.disabled = true;
        hintBtn.textContent = 'Hint';
        finishEl.hidden = false;
        var clean = 0, assistedCount = 0, hintsTotal = 0;
        scenario.tasks.forEach(function (t) {
          hintsTotal += st.hintsUsed[t.id] || 0;
          if (assistedOf(st, t)) assistedCount++; else clean++;
        });
        var secs = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
        var timeText = secs >= 60 ? Math.floor(secs / 60) + ' min ' + (secs % 60) + ' sec' : secs + ' sec';
        var proved = (scenario.proved || scenario.tasks.map(function (t) { return t.instruction; }))
          .map(function (p) { return '<li>' + fmt(p) + '</li>'; }).join('');
        finishEl.innerHTML = '<b>✓ Done.</b> ' + esc(scenario.finish || '') +
          '<div style="margin-top:8px">Tasks passed: ' + scenario.tasks.length +
          ' (' + clean + ' clean' + (assistedCount ? ', ' + assistedCount + ' with solution shown' : '') +
          ') · Hints used: ' + hintsTotal + ' · Time: ' + timeText + '</div>' +
          '<div style="margin-top:8px"><b>What you proved:</b><ul>' + proved + '</ul></div>' +
          completionNextStep(scenario);
      } else {
        var task = scenario.tasks[st.taskIndex];
        var tstate = st.tasks[st.taskIndex];
        countEl.textContent = 'Task ' + (st.taskIndex + 1) + ' of ' + scenario.tasks.length;
        scaffoldEl.textContent = SCAFFOLD_LABELS[tstate.scaffold] || tstate.scaffold;
        instrEl.innerHTML = fmt(task.instruction);
        checkBtn.disabled = engineFailed;
        var used = st.hintsUsed[task.id] || 0;
        var total = (task.hints || []).length;
        hintBtn.disabled = used >= total || engineFailed;
        var gate = runner.hintGate ? runner.hintGate() : { locked: false };
        hintBtn.textContent = used >= total ? 'Solution shown'
          : gate.locked ? 'Try one run first — then this unlocks'
          : used === total - 1 ? 'Show solution'
          : 'Hint (' + (used + 1) + ' of ' + total + ')';
      }
      applyStarter(st);
    }

    function renderAll() {
      renderState();
      renderTasks();
      renderQuiz();
      refreshPrompt();
    }

    function doRun(line) {
      printCmd(line);
      var res = runner.run(line);
      printResult(res);
      histIdx = -1;
      renderAll();
      saveProgress();
    }

    /* Honest activity log for the streak (Gemini-fix 2026-12-08):
       a passed sim task is a real pass event for today. */
    function markActivity() {
      try {
        var d = new Date();
        var m = d.getMonth() + 1, day = d.getDate();
        var key = d.getFullYear() + '-' + (m < 10 ? '0' : '') + m +
          '-' + (day < 10 ? '0' : '') + day;
        var log = { v: 1, dates: {} };
        var raw = window.localStorage.getItem('dk-activity-v1');
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.dates) log = parsed;
        }
        log.dates[key] = (log.dates[key] || 0) + 1;
        window.localStorage.setItem('dk-activity-v1', JSON.stringify(log));
      } catch (e) { /* best-effort */ }
    }

    var pendingRun = null;
    function doCheck() {
      /* A code run may still be in flight (async evaluator): check
         only after it lands, so Check never grades stale state. */
      if (pendingRun) {
        pendingRun.then(function () { doCheck(); });
        return;
      }
      var prevIndex = runner.getState().taskIndex;
      var res = runner.check();
      diagEl.innerHTML = res.results.map(function (r) {
        return '<div class="' + (r.pass ? 'pass' : 'fail') + '">' +
          (r.pass ? '✓ ' : '✗ ') + fmt(r.message) + '</div>';
      }).join('');
      if (res.advanced) {
        markActivity();
        var doneTask = scenario.tasks[prevIndex];
        if (doneTask && doneTask.solution) {
          diagEl.innerHTML += '<div class="clean"><b>Clean way:</b> <code>' + esc(doneTask.solution) + '</code></div>';
        }
        if (!res.finished) {
          diagEl.innerHTML += '<div class="pass">Task complete — next task is ready above.</div>';
          hintsEl.innerHTML = '';
        }
      }
      if (res.finished) {
        printLine('— All tasks complete. Scenario finished.', 'sim2-note');
        hintsEl.innerHTML = '';
      }
      /* Check feedback must be visible where the learner is looking.
         Vertical-only window scroll — never the scroll-into-view
         API (focus guard: it also moves ancestors horizontally). */
      revealEl(diagEl);
      renderAll();
      saveProgress();
    }

    /* Vertical-only reveal: scroll this window just enough to show
       the element's bottom. Never the scroll-into-view API — in an
       iframe it also moves ancestors horizontally (focus guard). */
    function revealEl(node) {
      try {
        var r = node.getBoundingClientRect();
        if (r.bottom > window.innerHeight) {
          window.scrollBy(0, r.bottom - window.innerHeight + 8);
        } else if (r.top < 0) {
          window.scrollBy(0, r.top - 8);
        }
      } catch (e) { /* ignore */ }
    }

    function doHint() {
      var h = runner.hint();
      if (!h) return;
      var div = document.createElement('div');
      if (h.locked) {
        div.className = 'sim2-hint locked';
        div.innerHTML = '<b>Solution locked:</b> ' + fmt(h.text);
        hintsEl.appendChild(div);
        revealEl(div);
        return;
      }
      var label = h.tier >= h.total ? 'Solution' : 'Hint ' + h.tier + ' of ' + h.total;
      div.className = 'sim2-hint';
      div.innerHTML = '<b>' + esc(label) + ':</b> ' + fmt(h.text);
      hintsEl.appendChild(div);
      /* Brain QC 2026-12-08: hint feedback landed off-screen above
         the terminal — bring it into view (vertical only). */
      revealEl(div);
      renderTasks();
      saveProgress();
    }

    function doReset() {
      runner.reset();
      if (out) out.innerHTML = '';
      diagEl.innerHTML = '';
      hintsEl.innerHTML = '';
      finishEl.hidden = true;
      lastTaskIndex = -1;
      startedAt = Date.now();
      try { localStorage.setItem('sim2:' + scenario.id + ':startedAt', String(startedAt)); } catch (e) { /* ignore */ }
      printWelcome();
      renderAll();
      saveProgress();
      focusInput();
    }

    function printWelcome() {
      (scenario.welcome || ['Practice terminal — nothing real runs here.', 'Follow the task, then press Check my work.']).forEach(function (l) {
        printLine(l, 'sim2-note');
      });
    }

    function doCtrlC() {
      var st = runner.getState();
      if (st.attached) { doRun('^C'); }
      else { printLine('^C', 'sim2-note'); if (input) input.value = ''; }
    }

    function doTab() {
      if (!input) return;
      var val = input.value;
      var lastSpace = Math.max(val.lastIndexOf(' '), val.lastIndexOf('|'));
      var prefix = val.slice(lastSpace + 1);
      var matches = runner.completions(prefix) || [];
      if (matches.length === 1) input.value = val.slice(0, lastSpace + 1) + matches[0] + ' ';
      else if (matches.length > 1) printLine(matches.join('  '), 'sim2-note');
    }

    function historyUp() {
      var raws = runner.getProgress().history.map(function (h) { return h.raw; });
      if (!raws.length || !input) return;
      if (histIdx === -1) histIdx = raws.length - 1;
      else if (histIdx > 0) histIdx--;
      input.value = raws[histIdx];
    }

    function historyDown() {
      var raws = runner.getProgress().history.map(function (h) { return h.raw; });
      if (histIdx === -1 || !input) return;
      if (histIdx < raws.length - 1) { histIdx++; input.value = raws[histIdx]; }
      else { histIdx = -1; input.value = ''; }
    }

    if (input) {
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
    }

    /* Any focus inside the sim (input, code editor, buttons) re-asserts
       the no-horizontal-shift rule; resize/orientation can strand a
       scroll position too. */
    if (root) root.addEventListener('focusin', guardFocusScroll);
    if (window.addEventListener) window.addEventListener('resize', resetHScroll);

    checkBtn.addEventListener('click', doCheck);
    hintBtn.addEventListener('click', doHint);
    var resetBtn = document.getElementById('sim2-reset');
    var resetArmed = false, resetTimer = null;
    resetBtn.addEventListener('click', function () {
      if (!resetArmed) {
        resetArmed = true;
        resetBtn.textContent = 'Tap again to reset';
        resetBtn.classList.add('warn');
        resetTimer = setTimeout(function () {
          resetArmed = false;
          resetBtn.textContent = 'Reset';
          resetBtn.classList.remove('warn');
        }, 3000);
        return;
      }
      clearTimeout(resetTimer);
      resetArmed = false;
      resetBtn.textContent = 'Reset';
      resetBtn.classList.remove('warn');
      doReset();
    });
    if (kind === 'terminal') {
      document.getElementById('sim2-tab').addEventListener('click', function () { doTab(); focusInput(); });
      document.getElementById('sim2-up').addEventListener('click', function () { historyUp(); focusInput(); });
      document.getElementById('sim2-ctrlc').addEventListener('click', function () { doCtrlC(); focusInput(); });
      document.getElementById('sim2-clear').addEventListener('click', function () { out.innerHTML = ''; focusInput(); });
      document.getElementById('term').addEventListener('click', function (e) {
        if (e.target === input || e.target.closest('.sim2-chip') || e.target.closest('button')) return;
        focusInput();
      });
      Array.prototype.forEach.call(root.querySelectorAll('.sim2-chip'), function (chip) {
        chip.addEventListener('click', function () {
          var insert = chip.getAttribute('data-insert') || '';
          input.value = commandChipValue(input.value, insert, !!chip.getAttribute('data-sym'));
          focusInput();
        });
      });
    }
    var engineReady = kind !== 'code';
    var engineFailed = false;
    var readyGateResolve = null;
    var readyGate = new Promise(function (res) { readyGateResolve = res; });
    if (kind !== 'code') readyGateResolve();
    if (kind === 'code') {
      var runBtn = document.getElementById('sim2-run');
      var stopBtn = document.getElementById('sim2-stop');
      /* Symbol bar: insert at cursor without stealing focus from
         the editor (mousedown preventDefault keeps the keyboard). */
      var symbar = document.getElementById('sim2-symbar');
      if (symbar && codeEl) {
        Array.prototype.forEach.call(symbar.querySelectorAll('.sim2-sym'), function (b) {
          b.addEventListener('mousedown', function (e) { e.preventDefault(); });
          b.addEventListener('click', function () {
            var sym = b.getAttribute('data-sym');
            var insert = sym === 'Tab' ? '    ' : sym;
            var start = codeEl.selectionStart || 0;
            var end = codeEl.selectionEnd || 0;
            codeEl.setRangeText(insert, start, end, 'end');
            codeEl.focus();
          });
        });
        /* Phone keyboards love curly quotes; Python does not.
           Normalize them to straight quotes as the learner types. */
        codeEl.addEventListener('input', function () {
          var v = codeEl.value;
          if (!/[“”‘’]/.test(v)) return;
          var pos = codeEl.selectionStart;
          codeEl.value = v.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
          try { codeEl.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
        });
      }
      if (stopBtn) {
        stopBtn.addEventListener('click', function () {
          var ev2 = runner.evaluator ? runner.evaluator() : null;
          if (ev2 && ev2.stop) ev2.stop();
        });
      }
      runBtn.addEventListener('click', function () {
        if (pendingRun) return;
        out.innerHTML = '';
        runBtn.disabled = true;
        var execute = function () {
          runBtn.textContent = 'Running…';
          if (stopBtn) stopBtn.hidden = false;
          var done = function (res) {
            pendingRun = null;
            runBtn.disabled = false;
            runBtn.textContent = 'Run';
            if (stopBtn) stopBtn.hidden = true;
            printResult(res);
            renderAll();
            saveProgress();
          };
          var res = runner.run(codeEl.value);
          if (res && typeof res.then === 'function') {
            pendingRun = res.then(done, function () {
              done(errOut(['The code runner hit an unexpected problem. Press Run again.']));
            });
          } else {
            done(res);
          }
        };
        if (!engineReady) {
          /* Run during engine load queues and shows progress; the
             editor stays editable meanwhile. */
          runBtn.textContent = 'Queued — engine loading…';
          pendingRun = readyGate.then(function () {
            pendingRun = null;
            if (engineReady) execute();
            else {
              runBtn.disabled = false;
              runBtn.textContent = 'Run';
              printResult(errOut(['The engine could not load — press Retry loading above, then press Run again.']));
            }
          });
        } else {
          execute();
        }
      });
    }

    function startSim() {
      engineReady = true;
      /* restore saved progress by replaying the input history */
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem('sim2:' + scenario.id) || 'null'); } catch (e) { saved = null; }
      printWelcome();
      var afterRestore = function () {
        if (saved && saved.history && saved.history.length) {
          runner.getHistory().slice(-24).forEach(function (h) {
            printCmd(h.raw);
            h.lines.forEach(function (l) {
              var text = (kind === 'code' && h.kind !== 'err')
                ? '>>> ' + l : l;
              printLine(text, h.kind === 'err' ? 'sim2-err' : '');
            });
            flushTable();
          });
          printLine('(progress restored — Reset starts over)', 'sim2-note');
        }
        renderAll();
      };
      if (saved && saved.history && saved.history.length) {
        var rp = runner.restore(saved);
        if (rp && typeof rp.then === 'function') rp.then(afterRestore, afterRestore);
        else afterRestore();
      } else {
        afterRestore();
      }
    }

    /* Code engines (Pyodide) load lazily on first sim use with an
       honest loading state: progress, cancel, and a read-only
       fallback that keeps the lesson readable offline. */
    var ev = kind === 'code' && runner.evaluator ? runner.evaluator() : null;
    if (ev && ev.prepare) {
      var engEl = document.getElementById('sim2-engine');
      var engText = document.getElementById('sim2-engine-text');
      var engBar = document.getElementById('sim2-engine-bar');
      var engCancel = document.getElementById('sim2-engine-cancel');
      var engRetry = document.getElementById('sim2-engine-retry');
      var runBtn2 = document.getElementById('sim2-run');
      var cancelled = false;
      var langName = ((scenario.code || {}).language || 'code');
      langName = langName.charAt(0).toUpperCase() + langName.slice(1);
      function setEngineUI(mode, text) {
        engEl.hidden = mode === 'ready';
        engEl.classList.toggle('err', mode === 'error');
        engBar.hidden = mode !== 'loading';
        engCancel.hidden = mode !== 'loading';
        engRetry.hidden = mode !== 'error';
        if (text) engText.textContent = text;
        /* Pre-warm (Gemini review 2026-12-08): the editor stays
           editable while the engine loads and Run queues. The
           read-only fallback applies only on load FAILURE. */
        var failed = mode === 'error';
        if (codeEl) codeEl.readOnly = failed;
        if (runBtn2) runBtn2.disabled = failed;
        checkBtn.disabled = failed;
        hintBtn.disabled = failed;
      }
      function loadEngine() {
        cancelled = false;
        setEngineUI('loading', 'Loading ' + langName + ' engine — one time only. ' +
          'It downloads from a public CDN, then your browser caches it.');
        var started = Date.now();
        var tick = setInterval(function () {
          if (cancelled) { clearInterval(tick); return; }
          var secs = Math.round((Date.now() - started) / 1000);
          engText.textContent = 'Loading ' + langName + ' engine — one time only (' +
            secs + 's). It downloads from a public CDN, then your browser caches it.';
        }, 1000);
        ev.prepare({
          onStatus: function (t) { if (!cancelled) engText.textContent = t; },
          isCancelled: function () { return cancelled; }
        }, scenario).then(function () {
          clearInterval(tick);
          if (cancelled) return;
          engineFailed = false;
          setEngineUI('ready');
          startSim();
          readyGateResolve();
        }, function (err) {
          clearInterval(tick);
          if (cancelled) return;
          engineFailed = true;
          setEngineUI('error', 'The ' + langName + ' engine could not load — ' +
            'you may be offline, or the download was blocked. The lesson and ' +
            'worked example still read fine. Check your connection, then retry. (' +
            String((err && err.message) || err) + ')');
          printWelcome();
          renderAll();
          readyGateResolve();
        });
      }
      engCancel.addEventListener('click', function () {
        cancelled = true;
        engineFailed = true;
        setEngineUI('error', 'Loading cancelled. The lesson and worked example ' +
          'still read fine — retry when you are ready to run code.');
        printWelcome();
        renderAll();
        readyGateResolve();
      });
      engRetry.addEventListener('click', loadEngine);
      printWelcome();
      renderAll();
      loadEngine();
    } else {
      startSim();
    }
    /* No autofocus on load: on phones it pops the keyboard and scrolls the task away. */
  }

  var SIM2 = {
    createRunner: createRunner,
    registerCodeEvaluator: registerCodeEvaluator,
    commandChipValue: commandChipValue,
    completionNextStep: completionNextStep,
    parseTableBlock: parseTableBlock,
    isTableLine: isTableLine,
    version: '2.5.0'
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SIM2;
  global.SIM2 = SIM2;

  if (typeof window !== 'undefined' && window.SIM2_SCENARIO && window.SIMSHELL) {
    /* Deferred scripts run while readyState is already 'interactive',
       before later deferred scripts (e.g. python-runner.js) have
       registered their evaluator. Only 'complete' means
       DOMContentLoaded already fired — otherwise wait for it so
       every deferred script has run before the UI boots. */
    if (document.readyState === 'complete') {
      initUI();
    } else {
      document.addEventListener('DOMContentLoaded', initUI);
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
