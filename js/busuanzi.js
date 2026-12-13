(function () {
  'use strict';

  // Vercount (https://events.vercount.one/js) is a Busuanzi-compatible
  // counter loaded by NexT. It fills the classic busuanzi_value_* spans and
  // normally reveals the containers itself. When the script is loaded early,
  // it can run before the footer exists; watch the spans and reveal each
  // container as soon as a numeric value is written. Missing values stay
  // hidden instead of showing an error message in the footer.
  var NUMBER = /^[\d.,]+[KkMmBbWwEe]?$/;
  var KEYS = ['site_uv', 'site_pv', 'page_pv'];

  function valueEl(key) {
    return document.getElementById('busuanzi_value_' + key) ||
      document.getElementById('busuanzi_' + key);
  }

  KEYS.forEach(function (key) {
    var value = valueEl(key);
    var container = document.getElementById('busuanzi_container_' + key);
    if (!value || !container) return;

    function show() {
      if (NUMBER.test(value.textContent.trim())) container.style.display = 'inline';
    }

    if (window.MutationObserver) {
      new MutationObserver(show).observe(value, {
        childList: true,
        characterData: true,
        subtree: true
      });
    }
    show();
  });
})();
