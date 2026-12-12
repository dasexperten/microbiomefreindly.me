const video = document.querySelector('#film video');
const chapters = document.getElementById('chapters');
const links = [...chapters.querySelectorAll('a[data-start]')];
let pendingTime;

function markCurrent(time) {
  const current = links.findLast(link => Number(link.dataset.start) <= time);
  for (const link of links) {
    if (link === current) link.setAttribute('aria-current', 'time');
    else link.removeAttribute('aria-current');
  }
}

function seek(time) {
  pendingTime = time;
  markCurrent(time);
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
    video.currentTime = Math.min(time, video.duration);
    pendingTime = undefined;
  } else {
    // A timestamped visit needs metadata even when autoplay is disabled.
    video.preload = 'metadata';
  }
}

function readLocation(reset) {
  if (location.hash === '#chapters') chapters.open = true;
  const value = new URL(location.href).searchParams.get('t');
  if (value !== null && /^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value))) {
    chapters.open = true;
    seek(Number(value));
  } else if (reset) {
    seek(0);
  }
}

chapters.addEventListener('click', event => {
  const link = event.target.closest('a[data-start]');
  if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  if (location.href !== link.href) history.pushState(null, '', link.href);
  seek(Number(link.dataset.start));
});
video.addEventListener('loadedmetadata', () => {
  if (pendingTime !== undefined) seek(pendingTime);
});
video.addEventListener('timeupdate', () => markCurrent(pendingTime ?? video.currentTime));
window.addEventListener('popstate', () => readLocation(true));
readLocation(false);
