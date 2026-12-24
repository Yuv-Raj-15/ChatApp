// Applies the saved theme (or the device setting) before the page is drawn.
let saved;
try { saved = localStorage.getItem('theme'); } catch { /* storage may be blocked */ }
if (saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches) {
  document.documentElement.classList.add('dark');
}
