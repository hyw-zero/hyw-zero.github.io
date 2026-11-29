/* NEMO · lightweight click hearts */
(function () {
  'use strict';

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  var MAX_HEARTS = 16;
  var hearts = [];

  function removeHeart(heart) {
    if (heart.parentNode) heart.parentNode.removeChild(heart);
    var index = hearts.indexOf(heart);
    if (index !== -1) hearts.splice(index, 1);
  }

  document.addEventListener('click', function (event) {
    // Ignore keyboard-generated clicks (detail 0) so no heart lands in a corner.
    if (event.detail === 0) return;

    var heart = document.createElement('span');
    heart.className = 'click-heart';
    heart.style.left = event.clientX + 'px';
    heart.style.top = event.clientY + 'px';
    heart.style.setProperty(
      '--click-heart-color',
      'rgb(' + Math.floor(Math.random() * 255) + ',' +
        Math.floor(Math.random() * 255) + ',' +
        Math.floor(Math.random() * 255) + ')'
    );

    document.body.appendChild(heart);
    hearts.push(heart);

    if (hearts.length > MAX_HEARTS) removeHeart(hearts[0]);

    heart.addEventListener('animationend', function () {
      removeHeart(heart);
    }, { once: true });
  }, { passive: true });
})();
