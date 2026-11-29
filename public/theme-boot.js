// Apply the saved light or dark theme before first paint, to avoid a flash. A file of its own, not inline in
// index.html, so the page's content security policy can refuse every inline script (content_policy in
// crates/margin-server/src/lib.rs). It is loaded as a plain blocking script in <head>, before the page draws.
try {
  var t = JSON.parse(localStorage.getItem('margin.theme') || '"system"')
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
} catch (e) {}
