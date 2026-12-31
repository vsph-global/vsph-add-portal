/* First-paint appearance only: one non-sensitive browser preference. */
(function () {
  var mode = 'light';
  try {
    var saved = localStorage.getItem('vsph-portal-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') mode = saved;
  } catch (_) {}
  var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.themeMode = mode;
  root.style.colorScheme = dark ? 'dark' : 'light';
  var scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.content = dark ? 'dark' : 'light';
  var color = document.querySelector('meta[name="theme-color"]');
  if (color) color.content = dark ? '#101722' : '#F1F2F2';
})();
