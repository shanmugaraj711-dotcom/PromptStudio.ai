/* demo.js — click-to-play YouTube facade (Step 4).
 * The iframe (and every byte of YouTube) loads only after the
 * learner taps play, so the homepage keeps its LCP/byte budget.
 * No autoplay on page load, ever. */
(function () {
  'use strict';
  function mount(btn) {
    var id = btn.getAttribute('data-demo-video');
    if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return;
    var frame = document.createElement('iframe');
    frame.className = 'demo-frame';
    frame.src = 'https://www.youtube-nocookie.com/embed/' + id +
      '?autoplay=1&rel=0';
    frame.title = 'DevOps Kit demo video';
    frame.setAttribute('allow',
      'accelerometer; autoplay; encrypted-media; picture-in-picture');
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    btn.parentNode.replaceChild(frame, btn);
    frame.focus();
  }
  document.addEventListener('DOMContentLoaded', function () {
    var buttons = document.querySelectorAll('[data-demo-video]');
    Array.prototype.forEach.call(buttons, function (btn) {
      btn.addEventListener('click', function () { mount(btn); });
    });
  });
})();
