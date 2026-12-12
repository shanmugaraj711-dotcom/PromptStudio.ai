/* labs/gate.js — opens the Hands-on Labs for paying DevOps Kit users only.
   devops-app.js decides ownership (the server's /api/devops-state) and
   shows the lock screen, sign-in and buy button, exactly like every other
   paid page. When it says this account owns a paid phase, this script
   fetches the lab content from /api/devops-labs (which checks ownership
   again on the server), then starts the labs app. The page ships no lab
   content: without a paid sign-in there is nothing to load. */
(function () {
  'use strict';
  var state = 'idle'; /* idle | loading | ready | failed */
  var $ = function (id) { return document.getElementById(id); };

  function owned() { return typeof window.__DEVOPS_OWNS__ === 'function' && window.__DEVOPS_OWNS__('paid'); }
  function signedIn() { return !!(window.DevOpsAuth && window.DevOpsAuth.user && window.DevOpsAuth.user()); }

  function showError(msg) {
    state = 'failed';
    $('labs-loading').hidden = true;
    $('labs-error-msg').textContent = msg;
    $('labs-error').hidden = false;
  }

  function loadScript(src, cb) {
    var s = document.createElement('script');
    s.src = src; s.async = false;
    s.onload = function () { cb(null); };
    s.onerror = function () { cb(new Error('script')); };
    document.body.appendChild(s);
  }
  function loadAll(list, i, cb) {
    if (i >= list.length) return cb(null);
    loadScript(list[i], function (err) { if (err) return cb(err); loadAll(list, i + 1, cb); });
  }

  function load() {
    if (state === 'loading' || state === 'ready') return;
    if (!window.DA || !window.DA.World) { setTimeout(load, 100); return; } /* engine still loading */
    state = 'loading';
    $('labs-error').hidden = true;
    $('labs-loading').hidden = false;
    window.DevOpsAuth.getIdToken().then(function (token) {
      if (!token) throw Object.assign(new Error('Sign in again to open the labs.'), { soft: true });
      return fetch('/api/devops-labs', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
    }).then(function (res) {
      if (res.status === 403) throw Object.assign(new Error('This account has not bought the DevOps Kit yet.'), { soft: true });
      if (!res.ok) throw new Error('The labs could not load (error ' + res.status + '). Check your internet and try again.');
      return res.text();
    }).then(function (code) {
      var url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      loadScript(url, function (err) {
        URL.revokeObjectURL(url);
        if (err || !window.DA.tracks || !window.DA.tracks.length) return showError('The labs could not start. Reload the page and try again.');
        /* Each account keeps its own progress on a shared computer. */
        var u = window.DevOpsAuth.user();
        if (u && u.uid) window.DA.store.prefix = 'da:' + u.uid + ':';
        loadAll(window.LABS_UI || [], 0, function (err2) {
          if (err2) return showError('The labs could not start. Reload the page and try again.');
          state = 'ready';
          /* The app brings its own <main id="main">: retire the lock screen's. */
          var lockMain = document.querySelector('main.labs-locked');
          if (lockMain) lockMain.removeAttribute('id');
          $('labs-loading').hidden = true;
          $('app').hidden = false;
        });
      });
    }).catch(function (err) {
      showError(err && err.message ? err.message : 'The labs could not load. Try again.');
    });
  }

  function check() {
    if (owned() && signedIn()) { load(); return; }
    /* Signed out (or a different account) after the labs were open:
       start clean so no lab content stays on screen. */
    if (state === 'ready' || state === 'loading') location.reload();
  }

  document.addEventListener('devops-state', check);
  document.addEventListener('DOMContentLoaded', function () {
    var retry = $('labs-retry');
    if (retry) retry.addEventListener('click', function () { state = 'idle'; check(); if (state === 'idle') showError('Sign in with the account you bought the kit with.'); });
    check();
  });
})();
