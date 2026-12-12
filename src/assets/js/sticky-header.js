// At the top the brand mark hangs below the header. Once reading starts it fits inside the same slot.
const header = document.querySelector('header.hdr');
function updateHeader() {
  header.classList.toggle('hdr--scrolled', window.scrollY > 0);
}
window.addEventListener('scroll', updateHeader, { passive: true });
window.addEventListener('pageshow', updateHeader);
updateHeader();
