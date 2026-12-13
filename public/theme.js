// Runs before the page draws, so there's no flash of the wrong theme.
(function () {
  var t;
  try { t = localStorage.getItem('spill_theme'); } catch (e) {}
  if (t !== 'light' && t !== 'dark') t = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
})();
