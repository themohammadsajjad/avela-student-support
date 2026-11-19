try { document.documentElement.dataset.theme=localStorage.getItem('avela-theme')||'dark'; }
catch { document.documentElement.dataset.theme='dark'; }
