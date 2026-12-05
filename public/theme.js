/* Notas — theme and sidebar state, set before first paint to avoid a flash.
   Loaded synchronously from <head>; see index.html. */
(function () {
  var saved = localStorage.getItem('notas-theme');
  var theme = saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
  // status-bar / browser-chrome color follows the desk background
  document.getElementById('meta-theme').content = theme === 'dark' ? '#0d0d0e' : '#f6f8fa';
  if (localStorage.getItem('notas-sidebar') === 'collapsed') {
    document.documentElement.classList.add('sidebar-collapsed');
  }
})();
