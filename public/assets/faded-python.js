/* faded-python.js — "Your turn" faded-example checker for Python
 * lessons (Brain QC fix, 2026-12-09).
 *
 * The old checker text-matched regex patterns and passed wrong
 * code (print(hello), text + number, even correct code followed
 * by an endless loop). This checker really executes the learner's
 * code through the Pyodide worker evaluator (python-runner.js)
 * and grades the RESULT: exact stdout lines, required variable
 * values, and probe expressions evaluated after the run. Any
 * correct path passes — total = qty * price is as good as
 * total = price * qty. Errors fail with the worker's cleaned
 * traceback + plain-English translation; an endless loop fails
 * with the runner's honest timeout message.
 *
 * Run config (authored per lesson in python_lessons_data.py,
 * embedded as data-run-checks):
 *   { stdout: [lines], vars: {name: value},
 *     probes: [{name, expr, expect}], stdin: [lines],
 *     files: {name: text} }
 *
 * Pure logic (evaluate / checkWithEvaluator) is Node-testable
 * with a fake evaluator; the browser path uses PYTHON_RUNNER.
 */
(function (global) {
  'use strict';

  function normalizeLines(lines) {
    var out = (lines || []).map(function (l) { return String(l); });
    while (out.length && out[out.length - 1] === '') out.pop();
    return out;
  }

  function deepEq(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a && b && typeof a === 'object') {
      return JSON.stringify(a) === JSON.stringify(b);
    }
    return false;
  }

  function fmtVal(v) {
    if (v === undefined) return 'not created yet';
    if (v === null) return 'None';
    if (typeof v === 'string') return '"' + v + '"';
    return JSON.stringify(v);
  }

  /* Grade one execution result against the run config.
     Returns {pass, message, stdout, error}. */
  function evaluate(runConfig, result) {
    var cfg = runConfig || {};
    var res = result || {};
    var stdout = normalizeLines(res.stdout);
    if (res.error) {
      return {
        pass: false,
        message: String(res.error),
        stdout: stdout,
        error: String(res.error)
      };
    }
    var vars = res.vars || {};
    var probes = vars.probes || {};

    var wantVars = cfg.vars || {};
    var names = Object.keys(wantVars);
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (!deepEq(vars[name], wantVars[name])) {
        return {
          pass: false,
          message: name + ' should be ' + fmtVal(wantVars[name]) +
            ' after your code runs; it is currently ' +
            fmtVal(vars[name]) + '.' +
            '\nWhy it matters: in a real script, a wrong value here ' +
            'flows into every later step — fix the calculation, ' +
            'not just the print.',
          stdout: stdout,
          error: null
        };
      }
    }

    var wantProbes = cfg.probes || [];
    for (var j = 0; j < wantProbes.length; j++) {
      var p = wantProbes[j];
      if (!deepEq(probes[p.name], p.expect)) {
        return {
          pass: false,
          message: (p.fail || ('Checking ' + p.expr + ' should give ' +
            fmtVal(p.expect) + '; it currently gives ' +
            fmtVal(probes[p.name]) + '.')) +
            '\nWhy it matters: this checks the code works for other ' +
            'values too — real scripts meet inputs you did not ' +
            'test by hand.',
          stdout: stdout,
          error: null
        };
      }
    }

    if (cfg.stdout) {
      var want = normalizeLines(cfg.stdout);
      if (!deepEq(stdout, want)) {
        return {
          pass: false,
          message: 'Your code ran, but the output is not right yet.\n' +
            'Expected:\n' + (want.join('\n') || '(no output)') +
            '\nYour output:\n' + (stdout.join('\n') || '(no output)') +
            '\nWhy it matters: other tools read this output exactly ' +
            'as printed — one wrong word or number breaks the ' +
            'next step in the chain.',
          stdout: stdout,
          error: null
        };
      }
    }

    return { pass: true, message: '', stdout: stdout, error: null };
  }

  function scenarioFor(runConfig) {
    var cfg = runConfig || {};
    return {
      code: {
        stdin: (cfg.stdin || []).map(function (s) { return String(s); }),
        files: cfg.files || {},
        probes: (cfg.probes || []).map(function (p) {
          return { name: p.name, expr: p.expr };
        })
      }
    };
  }

  /* Run code through an evaluator (PYTHON_RUNNER.evaluateFresh in
     the browser, a fake in tests) in a FRESH namespace, then
     grade the result. The evaluator owns the 3000ms timeout and
     its honest timeout message; a timeout result carries an
     error, so evaluate() fails it like any other error. */
  function checkWithEvaluator(evaluator, code, runConfig) {
    if (!evaluator) {
      return Promise.resolve({
        pass: false,
        message: 'The Python engine could not load. Check your ' +
          'connection, then press Check my work again.',
        stdout: [],
        error: 'engine unavailable'
      });
    }
    var scenario = scenarioFor(runConfig);
    var run = evaluator.evaluateFresh
      ? evaluator.evaluateFresh(String(code), scenario)
      : evaluator(String(code), scenario, {});
    return Promise.resolve(run).then(function (result) {
      return evaluate(runConfig, result);
    }, function () {
      return {
        pass: false,
        message: 'The Python engine hit an unexpected problem. ' +
          'Press Check my work again.',
        stdout: [],
        error: 'evaluator failed'
      };
    });
  }

  var API = {
    evaluate: evaluate,
    checkWithEvaluator: checkWithEvaluator,
    scenarioFor: scenarioFor,
    normalizeLines: normalizeLines
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
  }
  global.FADED_PYTHON = API;
})(typeof window !== 'undefined' ? window : globalThis);
