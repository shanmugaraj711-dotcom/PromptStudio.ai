/* python-runner.js — main-thread client for the Pyodide worker.
 *
 * Registers as SIM2.registerCodeEvaluator('python', fn).
 *
 * Gemini review 2026-12-08 fixes A/C/D:
 * - Python runs in a Web Worker (python-worker.js), never on the
 *   main thread. Every run has a 3000ms budget: on timeout (or
 *   the Stop button) the worker is terminated and respawned, and
 *   the learner is told honestly that variables reset. Code in
 *   the editor is untouched. Output from a killed run is lost
 *   (Pyodide delivers JS callbacks only when a run returns, so
 *   mid-loop prints cannot cross before terminate) — the
 *   timeout message says so.
 * - Tracebacks arrive pre-cleaned from the worker (user line +
 *   final error line only); this client appends a plain-English
 *   translation for the top-5 beginner errors.
 * - prepare() starts the worker when the sim page opens (sim2
 *   calls it at boot). Run pressed during load queues behind
 *   prepare() and executes when the engine is ready.
 *
 * Honesty rules (UI spec §6, WASM honesty):
 * - Pyodide loads from the public jsDelivr CDN inside the worker.
 *   If the load fails (offline / blocked), prepare() rejects and
 *   the sim shows a read-only fallback with Retry.
 * - Python runs in the learner's browser (WebAssembly). Nothing
 *   is sent to a server; practice files live in the worker's
 *   in-memory filesystem.
 *
 * Evaluator contract (sim2 code runner):
 *   fn(code, scenario, vars) -> Promise<{stdout, error, vars}>
 *   fn.prepare(hooks, scenario) -> Promise
 *   fn.reset(scenario)  (fresh worker state)
 *   fn.stop()           (stop the in-flight run, if any)
 *
 * Scenario hooks (scenario.code):
 *   stdin:  [lines] scripted input() answers, in order
 *   files:  {name: text} practice files written before each reset
 *   probes: [{name, expr}] expressions evaluated after each run;
 *           results land in vars.probes.<name> for checks
 *
 * vars snapshot is JSON-safe: plain numbers/strings/bools, lists,
 * dicts (string keys), sets (as sorted lists). User functions are
 * listed by name in vars.functions. The namespace persists across
 * runs inside one scenario; Reset (or a timeout respawn) clears it.
 */
(function (global) {
  'use strict';

  var WORKER_URL = '/assets/python-worker.js';
  var RUN_TIMEOUT_MS = 3000;
  var TIMEOUT_MSG = 'That ran too long — likely an endless loop. ' +
    'The engine restarted; your code is still here. ' +
    'Output from that run was lost, and variables were reset — ' +
    'run your earlier lines again if a later task needs them.';
  var STOP_MSG = 'Stopped. The engine restarted; your code is still here. ' +
    'Output from that run was lost, and variables were reset — ' +
    'run your earlier lines again if a later task needs them.';

  var worker = null;
  var readyPromise = null;
  var bootError = null;
  var runSeq = 0;
  var inFlight = null; /* {id, resolve, stdout, timer, scenario, vars} */
  var lastScenario = null;
  var resetWaiters = [];

  /* Plain-English translations for the top-5 beginner errors.
     Matched against the cleaned error text from the worker.
     Gemini 7.8 fix 2026-12-09: each class also carries one
     root-cause "why it matters" line — what this error does in
     real automation work. Text only; grading untouched. */
  function plainEnglish(errorText) {
    if (!errorText) return null;
    var m;
    if (/IndentationError/.test(errorText)) {
      return 'In plain words: the spaces at the start of a line do not line up. ' +
        'Lines inside an if/for block need the same indent — 4 spaces each. ' +
        'Why it matters: Python reads indent as structure, so one shifted line ' +
        'can silently move code in or out of a block.';
    }
    if (/SyntaxError/.test(errorText)) {
      return 'In plain words: Python could not read this line. ' +
        'Check brackets and quotes come in pairs, and if/for lines end with a colon. ' +
        'Why it matters: a syntax error stops the whole script before line 1 runs — ' +
        'in a scheduled job, that means the job never starts.';
    }
    m = errorText.match(/NameError: name '([^']+)'/);
    if (m) {
      return 'In plain words: the name ' + m[1] + ' is used before it exists. ' +
        'Check the spelling, and create it on an earlier line. ' +
        'If you meant text, add quotes around it. ' +
        'Why it matters: in a real automation script this stops the job mid-run — ' +
        'everything after this line never happens.';
    }
    if (/NameError/.test(errorText)) {
      return 'In plain words: a name is used before it exists. ' +
        'Check the spelling, and create it on an earlier line. ' +
        'If you meant text, add quotes around it. ' +
        'Why it matters: in a real automation script this stops the job mid-run — ' +
        'everything after this line never happens.';
    }
    if (/TypeError/.test(errorText)) {
      return 'In plain words: two kinds of value were mixed (like text + number). ' +
        'Convert with int() or str(), or use an f-string to mix safely. ' +
        'Why it matters: real data arrives as text (files, APIs, forms) — ' +
        'mixing it with numbers without converting is the classic script crash.';
    }
    if (/EOFError/.test(errorText)) {
      return 'In plain words: input() asked for a typed answer, but none was left. ' +
        'Use the values given in the task. ' +
        'Why it matters: unattended scripts cannot wait for typing — ' +
        'they read values from files or arguments instead.';
    }
    return null;
  }

  function scenarioFiles(scenario) {
    return (scenario && scenario.code && scenario.code.files) || {};
  }

  function spawnWorker(scenario) {
    terminateWorker();
    bootError = null;
    var w;
    try {
      w = new Worker(WORKER_URL);
    } catch (e) {
      bootError = e;
      return Promise.reject(e);
    }
    worker = w;
    readyPromise = new Promise(function (resolve, reject) {
      var settled = false;
      w.addEventListener('message', function (ev) {
        var msg = ev.data || {};
        if (msg.type === 'ready' && !settled) {
          settled = true;
          resolve();
        } else if (msg.type === 'init-error' && !settled) {
          settled = true;
          bootError = new Error(msg.message || 'engine failed to load');
          reject(bootError);
        } else if (msg.type === 'stdout') {
          if (inFlight && msg.id === inFlight.id) {
            String(msg.line).split('\n').forEach(function (l) {
              inFlight.stdout.push(l);
            });
          }
        } else if (msg.type === 'result') {
          if (inFlight && msg.id === inFlight.id) {
            finishRun(msg.error, msg.vars);
          }
        } else if (msg.type === 'reset-done') {
          var waiters = resetWaiters;
          resetWaiters = [];
          waiters.forEach(function (fn) { fn(); });
        }
      });
      w.addEventListener('error', function (e) {
        if (!settled) {
          settled = true;
          bootError = new Error((e && e.message) || 'engine worker failed');
          reject(bootError);
        } else if (inFlight) {
          finishRun('The Python engine hit an unexpected problem. Press Run again.', null);
        }
      });
    });
    /* Keep an unhandled rejection from surfacing when nobody is
       awaiting readiness yet (prepare attaches its own handler). */
    readyPromise.catch(function () { /* handled by prepare/evaluate */ });
    w.postMessage({ type: 'init', files: scenarioFiles(scenario) });
    return readyPromise;
  }

  function terminateWorker() {
    if (worker) {
      try { worker.terminate(); } catch (e) { /* ignore */ }
      worker = null;
    }
    readyPromise = null;
  }

  function finishRun(error, vars) {
    if (!inFlight) return;
    var run = inFlight;
    inFlight = null;
    clearTimeout(run.timer);
    var stdout = run.stdout;
    while (stdout.length && stdout[stdout.length - 1] === '') stdout.pop();
    var err = error || null;
    if (err) {
      var plain = plainEnglish(err);
      if (plain) err = err + '\n' + plain;
    }
    run.resolve({
      stdout: stdout,
      error: err,
      vars: vars || run.vars || {}
    });
  }

  /* Timeout and Stop share this path: kill the worker, respawn a
     fresh one, resolve the run with what printed plus the honest
     restart message. The respawned worker re-inits in the
     background; the next Run queues behind it. */
  function restartAfterKill(message) {
    if (!inFlight) return;
    var run = inFlight;
    inFlight = null;
    clearTimeout(run.timer);
    terminateWorker();
    spawnWorker(run.scenario);
    var stdout = run.stdout;
    while (stdout.length && stdout[stdout.length - 1] === '') stdout.pop();
    run.resolve({
      stdout: stdout,
      error: message,
      vars: run.vars || {}
    });
  }

  function prepare(hooks, scenario) {
    lastScenario = scenario;
    if (hooks && hooks.onStatus) {
      hooks.onStatus('Downloading the Python engine — one time only…');
    }
    var p = (worker && readyPromise) ? readyPromise : spawnWorker(scenario);
    return p.then(function () {
      if (hooks && hooks.isCancelled && hooks.isCancelled()) {
        terminateWorker();
        throw new Error('cancelled');
      }
      if (hooks && hooks.onStatus) {
        hooks.onStatus('Python engine ready.');
      }
    });
  }

  function resetNamespace(scenario) {
    lastScenario = scenario || lastScenario;
    /* Reset = fresh worker state: terminate + respawn. */
    spawnWorker(lastScenario);
  }

  function stop() {
    restartAfterKill(STOP_MSG);
  }

  function evaluate(code, scenario, _vars) {
    lastScenario = scenario || lastScenario;
    var ready = (worker && readyPromise) ? readyPromise
      : spawnWorker(lastScenario);
    return ready.then(function () {
      return new Promise(function (resolve) {
        var id = ++runSeq;
        var cfg = (scenario && scenario.code) || {};
        inFlight = {
          id: id,
          resolve: resolve,
          stdout: [],
          scenario: scenario,
          vars: _vars || {},
          timer: setTimeout(function () {
            restartAfterKill(TIMEOUT_MSG);
          }, RUN_TIMEOUT_MS)
        };
        worker.postMessage({
          type: 'run',
          id: id,
          code: String(code),
          stdin: (cfg.stdin || []).map(function (s) { return String(s); }),
          probes: cfg.probes || []
        });
      });
    }, function () {
      return {
        stdout: [],
        error: 'The Python engine could not load. Check your connection, press Retry loading, then press Run again.',
        vars: _vars || {}
      };
    });
  }

  /* Soft reset: fresh namespace + files rewritten inside the
     SAME worker (no Pyodide reboot). Used by the lesson-page
     "Your turn" checker so every Check grades only the code in
     the editor, never leftovers from an earlier attempt. */
  function softReset(scenario) {
    lastScenario = scenario || lastScenario;
    var ready = (worker && readyPromise) ? readyPromise
      : spawnWorker(lastScenario);
    return ready.then(function () {
      return new Promise(function (resolve) {
        resetWaiters.push(resolve);
        worker.postMessage({
          type: 'reset',
          files: scenarioFiles(lastScenario)
        });
      });
    });
  }

  function evaluateFresh(code, scenario, vars) {
    return softReset(scenario).then(function () {
      return evaluate(code, scenario, vars);
    }, function () {
      return evaluate(code, scenario, vars);
    });
  }

  evaluate.prepare = prepare;
  evaluate.reset = resetNamespace;
  evaluate.stop = stop;
  evaluate.evaluateFresh = evaluateFresh;

  if (global.SIM2 && global.SIM2.registerCodeEvaluator) {
    global.SIM2.registerCodeEvaluator('python', evaluate);
  }
  global.PYTHON_RUNNER = {
    prepare: prepare,
    evaluate: evaluate,
    evaluateFresh: evaluateFresh,
    stop: stop,
    isReady: function () { return !!worker; },
    bootError: function () { return bootError; },
    plainEnglish: plainEnglish,
    timeoutMs: RUN_TIMEOUT_MS
  };
})(typeof window !== 'undefined' ? window : globalThis);
