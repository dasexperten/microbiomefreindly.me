// The language ribbon wraps independently of the article width.
const film = document.getElementById('film');
const header = document.querySelector('.hdr');
const logo = header.querySelector('.hdr__logo img');

function measureHeader() {
  const bounds = header.getBoundingClientRect();
  const bottom = Math.max(bounds.bottom, logo.getBoundingClientRect().bottom);
  film.style.setProperty('--film-top', (bottom - bounds.top + 12) + 'px');
}

function landOnFilm() {
  if (location.hash === '#film' || location.hash === '#sourdough-title') {
    measureHeader();
    film.scrollIntoView({ behavior: 'instant', block: 'start' });
  }
}

measureHeader();
new ResizeObserver(measureHeader).observe(header);
window.addEventListener('hashchange', landOnFilm);

// Font changes can move a fragment after its initial jump. Respect user input.
const initialJump = new AbortController();
for (const event of ['pointerdown', 'wheel', 'keydown']) {
  window.addEventListener(event, () => initialJump.abort(), { once: true, passive: true, signal: initialJump.signal });
}
window.addEventListener('load', async () => {
  await document.fonts.ready;
  if (!initialJump.signal.aborted) landOnFilm();
  initialJump.abort();
}, { once: true });
