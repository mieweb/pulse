const title = document.getElementById('title');
const watch = document.getElementById('watch');
const invalid = document.getElementById('invalid');
const video = document.getElementById('video');
const app = document.getElementById('app');
const direct = document.getElementById('direct');
const fallback = document.getElementById('fallback');
const fragment =
  /^#id=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})&token=([A-Za-z0-9._-]{1,4096})$/;

function showLink() {
  const match = !location.search && fragment.exec(location.hash);
  watch.hidden = !match;
  invalid.hidden = !!match;
  fallback.hidden = true;
  video.hidden = false;
  title.textContent = match ? 'Shared video' : 'Invalid watch link';
  if (!match) {
    app.removeAttribute('href');
    direct.removeAttribute('href');
    if (video.hasAttribute('src')) {
      video.removeAttribute('src');
      video.load();
    }
    return;
  }
  const [, id, token] = match;
  const source = `https://pulse.os.mieweb.org/pulsevault/artifacts/${id}?token=${token}`;
  app.href = `pulsecam:///watch#id=${id}&token=${token}`;
  direct.href = source;
  video.src = source;
}

video.addEventListener('error', () => {
  if (video.error && video.hasAttribute('src')) {
    video.hidden = true;
    fallback.hidden = false;
  }
});
window.addEventListener('hashchange', showLink);
showLink();
