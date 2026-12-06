(function () {
  'use strict';
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.copy) {
      var text = document.getElementById(b.dataset.copy).textContent;
      var done = function () { b.textContent = 'Kopyalandı ✓'; setTimeout(function () { b.textContent = 'Kopyala'; }, 1800); };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, function () { select(b.dataset.copy); });
      else select(b.dataset.copy);
    }
    if (b.dataset.tab) {
      document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t === b); });
      document.querySelectorAll('.pane').forEach(function (p) { p.classList.toggle('active', p.dataset.pane === b.dataset.tab); });
    }
  });
  function select(id) {
    var r = document.createRange(); r.selectNodeContents(document.getElementById(id));
    var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  }
})();
