// Audit browser-facing internal URLs against built files and explicit Pages redirects.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'cheerio/slim';

export function checkRoutes(dist, manifest, locales, files, fail) {
  const redirects = readFileSync(join(dist, '_redirects'), 'utf8').split('\n')
    .filter(line => line.trim() && !line.startsWith('#')).map(line => line.split(/\s+/)[0]);
  const checked = new Set(redirects);
  const origin = new URL(manifest.origin).origin;
  function checkUrl(value, base, file) {
    const url = new URL(value, base);
    if (url.origin !== origin || checked.has(url.pathname)) return;
    checked.add(url.pathname);
    const path = join(dist, decodeURIComponent(url.pathname).replace(/\/$/, ''));
    // Pages resolves /slug.html, /slug and /slug/ to the existing article, and /dir/ to its index.
    if (![path, path + '.html', join(path, 'index.html')].some(p => existsSync(p) && statSync(p).isFile()))
      fail(file, 'unresolved internal URL ' + url.pathname);
  }

  for (const file of files) {
    const rel = file.slice(dist.length + 1).replaceAll('\\', '/');
    const base = new URL('/' + rel.replace(/index\.html$/, '').replace(/\.html$/, ''), origin);
    const $ = load(readFileSync(file, 'utf8'));
    for (const element of $('[href],[src],[srcset],[poster]').toArray()) {
      const { href, src, poster, srcset } = element.attribs;
      const images = (srcset || '').split(',').map(item => item.trim().split(/\s+/)[0]);
      for (const value of [href, src, poster, ...images]) if (value) checkUrl(value, base, rel);
    }
  }

  const headerRules = readFileSync(join(dist, '_headers'), 'utf8').trim().split(/\n\s*\n/);
  const audioRules = headerRules.filter(rule => /Content-Type:\s*audio\/mp4/i.test(rule)).map(rule => rule.split('\n')[0]).sort();
  if (audioRules.join(' ') !== '/media/baseline-diversity/en.mp4 /media/baseline-diversity/ru.mp4')
    fail('_headers', 'audio/mp4 must be assigned to exactly the two published audio files');

  for (const lang of manifest.liveLangs) {
    const prefix = lang === locales.default ? '' : '/' + lang;
    const file = join(dist, prefix, '404.html');
    if (!existsSync(file)) { fail(file, 'missing localized error page'); continue; }
    const $ = load(readFileSync(file, 'utf8'));
    const links = $('nav a').map((_, el) => $(el).attr('href')).get();
    if ($('html').attr('lang') !== locales.meta[lang].html || $('html').attr('dir') !== locales.meta[lang].dir
        || $('h1').length !== 1 || !$('h1').text().trim() || !$('main').text().includes('404')
        || $('meta[name="robots"]').attr('content') !== 'noindex'
        || $('link[rel="canonical"],script[type="application/ld+json"],meta[property="og:url"]').length
        || links.join(' ') !== prefix + '/ ' + prefix + '/news/')
      fail(file, 'incorrect error-page language, navigation or search metadata');
  }
}
