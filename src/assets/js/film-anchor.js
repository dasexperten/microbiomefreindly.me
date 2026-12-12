// The language ribbon wraps independently of the article width.
const blocks = document.querySelectorAll('#film, #audio');
const header = document.querySelector('.hdr');
const logo = header.querySelector('.hdr__logo img');

function measureHeader() {
  const bounds = header.getBoundingClientRect();
  const bottom = Math.max(bounds.bottom, logo.getBoundingClientRect().bottom);
  for (const media of blocks) media.style.setProperty('--film-top', (bottom - bounds.top + 12) + 'px');
}

function landOnMedia() {
  const id = location.hash.slice(1);
  const transcript = id === 'audio-transcript' && document.getElementById(id);
  if (transcript) transcript.open = true;
  const target = id === 'sourdough-title' ? 'film' : transcript ? 'audio' : id;
  const media = [...blocks].find(block => block.id === target);
  if (media) {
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
