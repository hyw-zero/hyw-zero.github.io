(function () {
  'use strict';

  // NexT loads the official Busuanzi counter. The service has intermittently
  // returned 502/400 since 2026-12, leaving the footer spans empty. Keep the
  // official endpoint as the default and inject Vercount only when it fails:
  // either the script itself errors, or no value appears shortly after load.
  // Vercount is Busuanzi-compatible and writes the same busuanzi_value_* spans.
  var FALLBACK_SRC = 'https://events.vercount.one/js';
  var NUMBER = /^[\d.,]+[KkMmBbWwEe]?$/;
  var KEYS = ['site_uv', 'site_pv', 'page_pv'];
  var fallbackTimer = null;
  var fallbackRequested = false;

  function valueEl(key) {
    return document.getElementById('busuanzi_value_' + key) ||
      document.getElementById('busuanzi_' + key);
  }

  function hasValue(key) {
    var value = valueEl(key);
    return !!value && NUMBER.test(value.textContent.trim());
  }

  function anyValue() {
    for (var i = 0; i < KEYS.length; i++) {
      if (hasValue(KEYS[i])) return true;
    }
    return false;
  }

  function hasCounter() {
    for (var i = 0; i < KEYS.length; i++) {
      if (valueEl(KEYS[i])) return true;
    }
    return false;
  }

  function cancelFallback() {
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  }

  function loadFallback() {
    if (fallbackRequested) return;
    fallbackRequested = true;
    cancelFallback();

    var script = document.createElement('script');
    script.src = FALLBACK_SRC;
    script.async = true;
    script.onerror = function () {
      console.warn('[NEMO] Busuanzi backup failed to load');
    };
    document.head.appendChild(script);
  }

  function scheduleFallback() {
    if (!hasCounter() || anyValue()) return;
    fallbackTimer = window.setTimeout(function () {
      if (!anyValue()) loadFallback();
    }, 3000);
  }

  KEYS.forEach(function (key) {
    var value = valueEl(key);
    var container = document.getElementById('busuanzi_container_' + key);
    if (!value) return;

    function show() {
      if (!NUMBER.test(value.textContent.trim())) return;
      if (container) container.style.display = 'inline';
      cancelFallback();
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

  // A blocked/unavailable official script fires `error` before any JSONP
  // request is made, so switch immediately instead of waiting for the timeout.
  var official = document.querySelector('script[src*="busuanzi.ibruce.info"]');
  if (official) {
    official.addEventListener('error', loadFallback, { once: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleFallback, { once: true });
  } else {
    scheduleFallback();
  }
})();
