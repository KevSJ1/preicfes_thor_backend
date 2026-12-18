// Tema claro/oscuro (Bootstrap data-bs-theme), URL base en los ejemplos y buscador de endpoints.
const root = document.documentElement;
const storedTheme = localStorage.getItem('docs-theme');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = (theme) => root.setAttribute('data-bs-theme', theme ?? (systemDark.matches ? 'dark' : 'light'));
applyTheme(storedTheme);
systemDark.addEventListener('change', () => { if (!localStorage.getItem('docs-theme')) applyTheme(null); });
document.querySelectorAll('.theme-toggle').forEach((button) => button.addEventListener('click', () => {
  const next = root.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
  localStorage.setItem('docs-theme', next);
  applyTheme(next);
}));

document.querySelectorAll('.base-url').forEach((node) => { node.textContent = window.location.origin; });

// Cierra el menú lateral (móvil) al elegir un enlace.
document.querySelectorAll('#sidebar-nav a').forEach((link) => link.addEventListener('click', () => {
  const panel = document.getElementById('sidebar');
  if (panel?.classList.contains('show')) window.bootstrap?.Offcanvas.getInstance(panel)?.hide();
}));

const search = document.getElementById('search');
const sections = [...document.querySelectorAll('section.ref')];
const guide = [...document.querySelectorAll('main > section:not(.ref)')];
const noResults = document.getElementById('no-results');

search.addEventListener('input', () => {
  const term = search.value.trim().toLowerCase();
  let visible = 0;
  guide.forEach((section) => section.classList.toggle('d-none', Boolean(term)));
  sections.forEach((section) => {
    let count = 0;
    section.querySelectorAll('.ep').forEach((endpoint) => {
      const match = !term || endpoint.textContent.toLowerCase().includes(term);
      endpoint.classList.toggle('d-none', !match);
      if (match) count += 1;
    });
    section.classList.toggle('d-none', count === 0);
    visible += count;
  });
  noResults.classList.toggle('d-none', visible > 0);
});
