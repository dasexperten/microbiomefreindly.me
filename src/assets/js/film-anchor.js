// The language ribbon wraps independently of the article width.
const media = document.querySelector('#film, #audio');
const header = document.querySelector('.hdr');
const logo = header.querySelector('.hdr__logo img');

function measureHeader() {
  const bounds = header.getBoundingClientRect();
  const bottom = Math.max(bounds.bottom, logo.getBoundingClientRect().bottom);
  media.style.setProperty('--film-top', (bottom - bounds.top + 12) + 'px');
}

function landOnMedia() {
  if (location.hash === '#' + media.id || (media.id === 'film' && location.hash === '#sourdough-title')) {
    measureHeader();
    media.scrollIntoView({ behavior: 'instant', block: 'start' });
  }
}

measureHeader();
new ResizeObserver(measureHeader).observe(header);
window.addEventListener('hashchange', landOnMedia);

// Font changes can move a fragment after its initial jump. Respect user input.
const initialJump = new AbortController();
for (const event of ['pointerdown', 'wheel', 'keydown']) {
  window.addEventListener(event, () => initialJump.abort(), { once: true, passive: true, signal: initialJump.signal });
}
window.addEventListener('load', async () => {
  await document.fonts.ready;
  if (!initialJump.signal.aborted) landOnMedia();
  initialJump.abort();
}, { once: true });
