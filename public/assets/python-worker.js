/* python-worker.js — Pyodide inside a Web Worker.
 *
 * Gemini review 2026-12-08 fix A: learner code runs OFF the main
 * thread, so an endless loop can be stopped. The main-thread
 * client (python-runner.js) owns the 3000ms timeout and the Stop
 * button: on timeout/stop it terminates this worker and respawns
 * a fresh one. The namespace persists across runs inside this
 * worker; a respawn loses it (the client says so honestly).
 *
 * Protocol (main -> worker):
 *   {type:'init', files}            load Pyodide, bootstrap, write files
 *   {type:'run', id, code, stdin, probes}
 *   {type:'reset', files}           fresh namespace + files rewritten
 * Protocol (worker -> main):
 *   {type:'ready'} | {type:'init-error', message}
 *   {type:'stdout', id, line}       streamed output lines
 *   {type:'result', id, error, vars}
 *   {type:'reset-done'}
 *
 * Tracebacks are cleaned Python-side (fix C): only frames from
 * 'your code' survive, with the user line number + the final
 * error line. Internal Pyodide/Wasm frames never reach the UI.
 */
'use strict';

var PYODIDE_VERSION = '0.26.4';
var CDN_BASE = 'https://cdn.jsdelivr.net/pyodide/v' + PYODIDE_VERSION + '/full/';

var pyodide = null;
var currentRunId = null;
var flushStream = null;

var BOOTSTRAP = [
  'import json as _dk_json',
  'import sys as _dk_sys',
  'import traceback as _dk_tb',
  '',
  '# Line-buffered output so prints stream to the page during a run',
  '# (and survive a timeout restart) instead of sitting in a block buffer.',
  'try:',
  '    _dk_sys.stdout.reconfigure(line_buffering=True, write_through=True)',
  '    _dk_sys.stderr.reconfigure(line_buffering=True, write_through=True)',
  'except Exception:',
  '    pass',
  '',
  '# Stream prints through a JS callback: the fd layer only flushes',
  '# when runPython returns, which an endless loop never does. A',
  '# Python-level writer posts each line as it is printed.',
  'class _dk_StreamWriter:',
  '    def __init__(self, _fallback):',
  '        self._fallback = _fallback',
  '        self._buf = ""',
  '    def write(self, _s):',
  '        try:',
  '            self._fallback.write(_s)',
  '        except Exception:',
  '            pass',
  '        self._buf += _s',
  '        while "\\n" in self._buf:',
  '            _line, self._buf = self._buf.split("\\n", 1)',
  '            _dk_post_line(_line)',
  '        return len(_s)',
  '    def flush(self):',
  '        try:',
  '            self._fallback.flush()',
  '        except Exception:',
  '            pass',
  '        if self._buf:',
  '            _dk_post_line(self._buf)',
  '            self._buf = ""',
  '    def isatty(self):',
  '        return False',
  '',
  '_dk_stdout_writer = _dk_StreamWriter(_dk_sys.stdout)',
  '_dk_stderr_writer = _dk_StreamWriter(_dk_sys.stderr)',
  '_dk_sys.stdout = _dk_stdout_writer',
  '_dk_sys.stderr = _dk_stderr_writer',
  '',
  '_dk_stdin_lines = []',
  '',
  'def _dk_input(prompt=""):',
  '    if _dk_stdin_lines:',
  '        _v = _dk_stdin_lines.pop(0)',
  '        print(str(prompt) + str(_v))',
  '        return _v',
  '    raise EOFError("input() needs a value, but this practice task has no scripted input left. Use the values given in the task.")',
  '',
  'def _dk_safe(_v, _depth=0):',
  '    if _v is None or isinstance(_v, (bool, int, float, str)):',
  '        return _v',
  '    if _depth > 4:',
  '        return str(_v)',
  '    if isinstance(_v, (list, tuple)):',
  '        return [_dk_safe(_x, _depth + 1) for _x in _v]',
  '    if isinstance(_v, dict):',
  '        return {str(_k): _dk_safe(_x, _depth + 1) for _k, _x in _v.items()}',
  '    if isinstance(_v, (set, frozenset)):',
  '        return sorted((_dk_safe(_x, _depth + 1) for _x in _v), key=lambda _z: str(_z))',
  '    return None',
  '',
  'def _dk_snapshot(_probes_json):',
  '    _g = globals()',
  '    _out = {}',
  '    _fns = []',
  '    for _k in sorted(_g.keys()):',
  '        if _k.startswith("_dk") or _k.startswith("__"):',
  '            continue',
  '        _v = _g[_k]',
  '        if callable(_v):',
  '            if getattr(_v, "__module__", None) == "__main__":',
  '                _fns.append(_k)',
  '            continue',
  '        if type(_v).__name__ == "module":',
  '            continue',
  '        _s = _dk_safe(_v)',
  '        if _s is None and _v is not None:',
  '            continue',
  '        _out[_k] = _s',
  '    _out["functions"] = _fns',
  '    _probes = {}',
  '    for _p in _dk_json.loads(_probes_json or "[]"):',
  '        try:',
  '            _probes[_p["name"]] = _dk_safe(eval(_p["expr"], _g))',
  '        except Exception:',
  '            _probes[_p["name"]] = None',
  '    _out["probes"] = _probes',
  '    return _dk_json.dumps(_out)',
  '',
  'def _dk_reset():',
  '    _g = globals()',
  '    for _k in list(_g.keys()):',
  '        if _k.startswith("_dk") or _k in ("__name__", "__doc__", "__builtins__", "__package__", "__loader__", "__spec__"):',
  '            continue',
  '        del _g[_k]',
  '    _g["input"] = _dk_input',
  '    _dk_stdin_lines.clear()',
  '',
  'def _dk_format_error():',
  '    _t, _v, _tb = _dk_sys.exc_info()',
  '    _lines = []',
  '    if isinstance(_v, SyntaxError) and _v.lineno:',
  '        _lines.append("Line %d of your code:" % _v.lineno)',
  '        if _v.text:',
  '            _lines.append("    " + _v.text.strip())',
  '    else:',
  '        _frames = [f for f in _dk_tb.extract_tb(_tb) if f.filename == "your code"]',
  '        if _frames:',
  '            _f = _frames[-1]',
  '            _lines.append("Line %d of your code:" % _f.lineno)',
  '            if _f.line:',
  '                _lines.append("    " + _f.line.strip())',
  '    for _l in _dk_tb.format_exception_only(_t, _v):',
  '        _l = _l.rstrip()',
  '        if _l:',
  '            _lines.append(_l)',
  '    return "\\n".join(_lines)',
  '',
  'def _dk_run(_src):',
  '    try:',
  '        _code = compile(_src, "your code", "exec")',
  '    except BaseException:',
  '        return _dk_format_error()',
  '    try:',
  '        exec(_code, globals())',
  '    except BaseException:',
  '        return _dk_format_error()',
  '    return ""',
  '',
  'globals()["input"] = _dk_input'
].join('\n');

function writeFiles(files) {
  if (!pyodide) return;
  Object.keys(files || {}).forEach(function (name) {
    try {
      pyodide.FS.writeFile('/home/pyodide/' + name, String(files[name]));
    } catch (e) { /* practice file write is best-effort */ }
  });
}

function init(files) {
  importScripts(CDN_BASE + 'pyodide.js');
  return loadPyodide({ indexURL: CDN_BASE }).then(function (py) {
    pyodide = py;
    /* Output streaming: the Python bootstrap installs a writer
       that calls _dk_post_line per printed line (the fd layer
       only flushes when runPython returns, which an endless
       loop never does). Posting is capped so a runaway print
       loop cannot flood the main thread. The fd-level write is
       a sink — the Python writer is the single output path. */
    var posted = 0;
    var MAX_POSTED_LINES = 200;
    pyodide.globals.set('_dk_post_line', function (line) {
      if (currentRunId === null) return;
      if (posted < MAX_POSTED_LINES) {
        postMessage({ type: 'stdout', id: currentRunId, line: String(line) });
        posted++;
        if (posted === MAX_POSTED_LINES) {
          postMessage({
            type: 'stdout', id: currentRunId,
            line: '… (more output hidden — the run was stopped)'
          });
        }
      }
    });
    function sinkWrite(buf) {
      return (buf && buf.byteLength) || String(buf).length;
    }
    pyodide.setStdout({ write: sinkWrite });
    pyodide.setStderr({ write: sinkWrite });
    flushStream = function () { posted = 0; };
    pyodide.runPython(BOOTSTRAP);
    writeFiles(files);
    postMessage({ type: 'ready' });
  }).catch(function (err) {
    postMessage({
      type: 'init-error',
      message: String((err && err.message) || err)
    });
  });
}

function run(msg) {
  currentRunId = msg.id;
  var error = null;
  var vars = null;
  try {
    pyodide.globals.set('_dk_stdin_lines',
      pyodide.toPy((msg.stdin || []).map(String)));
  } catch (e) { /* stdin is optional */ }
  try {
    var errText = pyodide.runPython(
      '_dk_run(' + JSON.stringify(String(msg.code)) + ')');
    if (errText) error = String(errText);
  } catch (err) {
    error = String((err && err.message) || err);
  }
  try {
    pyodide.runPython('_dk_stdout_writer.flush()\n_dk_stderr_writer.flush()');
  } catch (e) { /* flush is best-effort */ }
  try {
    var snap = pyodide.runPython(
      '_dk_snapshot(' + JSON.stringify(JSON.stringify(msg.probes || [])) + ')');
    vars = JSON.parse(snap);
  } catch (e) { vars = null; }
  if (flushStream) flushStream();
  currentRunId = null;
  postMessage({ type: 'result', id: msg.id, error: error, vars: vars });
}

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.type === 'init') {
    init(msg.files || {});
  } else if (msg.type === 'run') {
    if (!pyodide) {
      postMessage({
        type: 'result', id: msg.id,
        error: 'The Python engine is not ready yet.', vars: null
      });
      return;
    }
    run(msg);
  } else if (msg.type === 'reset') {
    if (pyodide) {
      try { pyodide.runPython('_dk_reset()'); } catch (e) { /* ignore */ }
      writeFiles(msg.files || {});
    }
    postMessage({ type: 'reset-done' });
  }
};
