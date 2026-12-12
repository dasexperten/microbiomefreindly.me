// Audit browser-facing internal URLs against built files and explicit Pages redirects.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'cheerio/slim';

export function checkRoutes(dist, manifest, locales, files, fail) {
  const redirects = new Map();
  for (const line of readFileSync(join(dist, '_redirects'), 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [source, target, status] = line.trim().split(/\s+/);
    if (redirects.has(source)) fail('_redirects', 'duplicate source ' + source);
    redirects.set(source, { target, status });
  }
  const legacySlugs = ['products', 'quiz', 'science', 'journal', 'standard', 'strains', 'akkermagic', 'akkermansia', 'neurobiome', 'glp1', 'faq', 'terms', 'privacy'];
  for (const slug of legacySlugs) {
    for (const prefix of ['', '/ru']) {
      const path = `${prefix}/${slug}`;
      for (const suffix of ['', '.html']) {
        const rule = redirects.get(path + suffix);
        const englishFallback = path === '/ru/glp1';
        const target = 'https://formulas.microbiomefriendly.me' + (englishFallback ? '/glp1' : path);
        if (rule?.target !== target || rule.status !== (englishFallback ? '302' : '301'))
          fail('_redirects', 'missing or incorrect legacy redirect for ' + path + suffix);
      }
    }
  }
  const checked = new Set(redirects.keys());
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
  const audioPaths = ['/media/baseline-diversity/en.mp4', '/media/baseline-diversity/ru.mp4', '/media/cfu/en.mp4', '/media/cfu/ru.mp4'];
  if (audioRules.join(' ') !== audioPaths.join(' '))
    fail('_headers', 'audio/mp4 must be assigned to exactly the published audio files');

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
