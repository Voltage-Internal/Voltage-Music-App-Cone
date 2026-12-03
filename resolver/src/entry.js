// Voltage injects this into its hidden resolver window; it only runs on the one page that window
// is allowed to open, once the page (and Tauri's own bridge) has loaded.
if (location.href === 'https://www.youtube.com/robots.txt') {
  addEventListener('load', () => { if (window.__TAURI__) import('./main.js'); }, { once: true });
}
