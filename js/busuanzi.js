(function () {
  'use strict';

  // Primary counter: busuanzi.ibruce.info, injected by NexT in <head>.
  // Backup: cdn.busuanzi.cc, used only when the primary script fails to load or
  // its API does not return a numeric value in time.
  var FALLBACK = 'https://cdn.busuanzi.cc/busuanzi/3.6.9/busuanzi.min.js';
  var TIMEOUT = 6000;
  var NUMBER = /^[\d.,]+[KkMmBbWwEe]?$/;
  var KEYS = ['site_uv', 'site_pv', 'page_pv'];
  var fallbackStarted = false;

  function valueEl(key) {
    return document.getElementById('busuanzi_value_' + key) ||
      document.getElementById('busuanzi_' + key);
  }

  function hasValue() {
    var el = valueEl('site_pv');
    return !!el && NUMBER.test(el.textContent.trim());
  }

  // NexT hides the counters until Busuanzi fills them. Watch the footer spans
  // and show each container as soon as a numeric value arrives. Error messages
  // (for example on localhost) stay hidden instead of appearing in the footer.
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

  function useFallback() {
    if (fallbackStarted || hasValue()) return;
    fallbackStarted = true;

    // busuanzi.cc expects `busuanzi_<key>` IDs. Rename the spans so the backup
    // can fill the same footer nodes that the primary was supposed to fill.
    KEYS.forEach(function (key) {
      var el = document.getElementById('busuanzi_value_' + key);
      if (el) el.id = 'busuanzi_' + key;
    });

    var script = document.createElement('script');
    script.src = FALLBACK;
    script.async = true;
    document.head.appendChild(script);
  }

  window.setTimeout(useFallback, TIMEOUT);
})();
