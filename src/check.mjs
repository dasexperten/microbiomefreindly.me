#!/usr/bin/env node
/* check.mjs — pre-publish gate, script half.
 * Source checks (content/) implement docs/SEO_BRIEF.md §5 and docs/GEO_BRIEF.md §6 where a script can decide;
 * rendered checks (dist/) verify what the build actually emitted.
 * Exit 1 on any FAIL. WARN lines do not block.
 * Run: node src/check.mjs   (after node src/build.mjs)
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { checkRoutes } from './check-routes.mjs';
import { load as parseHtml } from 'cheerio/slim';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content'); const DIST = join(ROOT, 'dist');
const LOCALES = JSON.parse(readFileSync(join(ROOT, 'src/i18n/locales.json'), 'utf8'));
const CJK = new Set(['ja', 'ko', 'zh-Hans']); const CYR = new Set(['ru', 'uk', 'ar', 'th']);
/* Scripts that do not put a space between words. Counting spaces there measures nothing: every Thai
 * question on the portal came back as "1 word". CJK is exempt for the same reason — this set just
 * says it out loud and adds Thai, which is scriptio continua too. Character caps stay where they are:
 * Thai is measured by width (CYR, 55/150), not by this. */
const NOSPACE = new Set([...CJK, 'th']);
let fails = 0, warns = 0;
const fail = (f, m) => { fails++; console.log(`FAIL ${f}: ${m}`); };
const warn = (f, m) => { warns++; console.log(`WARN ${f}: ${m}`); };
/* French sets a space before ? ! : ; — correct typography, and the old counter read the lone mark as
 * a word, so seven perfectly good French questions failed a 3–6 word slot at "7 words". A token made
 * only of punctuation is not a word in any language. */
const words = (s) => String(s || '').trim().split(/\s+/).filter((w) => w && /[\p{L}\p{N}]/u.test(w)).length;
const norm2 = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/* ---------- source checks ---------- */
const publishedSources = new Map();
const relatedReading = JSON.parse(readFileSync(join(ROOT, 'src/related-reading.json'), 'utf8'));
const publishedRoutes = new Set();
const NEWLY_GATED = new Set(['ask', 'myth', 'routine']); // gated for the first time 2026-09-16
for (const type of ['news', 'bacteria', 'hubs', 'ask', 'myth', 'routine']) {
  const dir = join(CONTENT, type); if (!existsSync(dir)) continue;
  for (const slug of readdirSync(dir)) {
    const cdir = join(dir, slug); if (!statSync(cdir).isDirectory()) continue;
    for (const f of readdirSync(cdir)) {
      const mm = f.match(/^([a-zA-Z-]+)\.md$/); if (!mm || f.endsWith('.speech.md') || f === 'image-brief.md') continue;
      const lang = mm[1]; const rel = `${type}/${slug}/${f}`;
      /* length rules on the three sections gated today are reported, not blocking — the text is
       * published and its rewrite belongs to the content lane, not to this image run (§0b: named, not hidden) */
      const soft = NEWLY_GATED.has(type);
      const lenFail = (r, m) => (soft ? warn(r, `${m} (newly gated section)`) : fail(r, m));
      if (!LOCALES.meta[lang]) { fail(rel, `unknown locale "${lang}"`); continue; }
      const raw = readFileSync(join(cdir, f), 'utf8');
      const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
      if (!m) { fail(rel, 'no front-matter'); continue; }
      let fm; try { fm = yaml.load(m[1], { schema: yaml.CORE_SCHEMA }) || {}; } catch (e) { fail(rel, `yaml: ${e.message}`); continue; }
      const body = m[2] || '';
      if (fm.status !== 'published') { console.log(`skip ${rel}: status ${fm.status || 'missing'}`); continue; }
      const folder = lang === LOCALES.default ? '' : lang + '/';
      const file = type === 'hubs' ? `topics/${slug}/index.html` : `${type}/${slug}.html`;
      publishedSources.set(folder + file, fm.sources || []);
      if (type !== 'hubs') publishedRoutes.add(type + '/' + slug);
      if (fm.slug && fm.slug !== slug) fail(rel, `slug "${fm.slug}" != folder "${slug}"`);
      if (fm.lang && fm.lang !== lang) fail(rel, `lang "${fm.lang}" != file "${lang}"`);
      const tl = (fm.title || '').length; const tcap = CJK.has(lang) ? 32 : CYR.has(lang) ? 55 : 60;
      if (!fm.title) fail(rel, 'no title'); else if (tl > tcap + 10) fail(rel, `title ${tl} chars > cap ${tcap}`); else if (tl > tcap) warn(rel, `title ${tl} chars > soft cap ${tcap}`);
      const ml = (fm.meta || '').length; const mcap = CYR.has(lang) ? 150 : 160;
      if (!fm.meta) fail(rel, 'no meta'); else if (ml > mcap) lenFail(rel, `meta ${ml} chars > ${mcap}`); else if (ml < 70 && !CJK.has(lang)) warn(rel, `meta short (${ml})`);
      if (fm.meta && fm.answer && fm.meta.trim() === fm.answer.trim()) warn(rel, 'meta equals answer (SEO §2.1: must differ from lead)');
      if (type !== 'hubs') {
        if (!fm.answer) fail(rel, 'no answer-first paragraph (GEO)'); else if (!NOSPACE.has(lang) && words(fm.answer) > 60) lenFail(rel, `answer ${words(fm.answer)} words > 60`);
        if (!fm.asOf) fail(rel, 'no asOf date (§9c)');
        if (!Array.isArray(fm.sources) || !fm.sources.length) fail(rel, 'no sources');
        else for (const s of fm.sources) { if (!s.id || !s.name) fail(rel, `source row without id/name`); if (!s.doi && !s.pmid && !s.url) fail(rel, `source ${s.id} has no doi/pmid/url`); }
        const ids = new Set((fm.sources || []).map((s) => s.id));
        for (const ref of body.matchAll(/\[(s\d+)\]/g)) if (!ids.has(ref[1])) fail(rel, `marker [${ref[1]}] has no source row`);
        if (!(fm.faq || []).length) warn(rel, 'no FAQ block (GEO)');
        if (!(fm.keyFacts || []).length) warn(rel, 'no keyFacts block (GEO)');
        for (const k of fm.keyFacts || []) if (k.source && !ids.has(k.source)) fail(rel, `keyFact source ${k.source} missing`);
        const sc = String(fm.gates?.segmentCheck || '');
        if (!/^PASS/i.test(sc)) fail(rel, `published without segment-check PASS (gates.segmentCheck = "${sc}")`);
        if (!/^verified/i.test(String(fm.gates?.factCheck || ''))) fail(rel, `published without factCheck verified`);
        if (fm.referral?.product) { if (!fm.referral.mayaLog) fail(rel, 'referral without Maya log line (§4c)'); if (!fm.referral.benefitGate) fail(rel, 'referral without benefit-gate'); }
        // unsourced percentages in body: a "NN %" with no [sN] within the same paragraph
        for (const para of body.split(/\n\s*\n/)) { if (/\d\s?%/.test(para) && !/\[s\d+\]/.test(para) && !/^\s*(#|\|)/.test(para)) warn(rel, `paragraph with a % but no [sN] marker: "${para.slice(0, 60)}…"`); }
      }
      if (/^#\s/m.test(body)) fail(rel, 'body contains an H1 (#) — the build generates the H1');
      if (/made\s+in\s+germany/i.test(raw.replace(/\s+/g, ' '))) fail(rel, '"Made in Germany" is forbidden');
      if (type === 'bacteria' && !fm.entity?.latin) fail(rel, 'bacteria page without entity.latin');
      /* images (Owner 2026-09-16): the card carries baked words in this page's own language */
      const im = fm.images || {};
      const onDisk = (u) => !u || !u.startsWith('/assets/') || existsSync(join(ROOT, 'src', u));
      for (const k of ['card', 'og', 'preview', 'plate', 'hero']) if (im[k] && !onDisk(im[k])) fail(rel, `images.${k} points at a file that is not on disk: ${im[k]}`);
      for (const k of ['card', 'preview', 'plate', 'hero']) { const u = im[k]; if (u && u.endsWith('.webp') && !onDisk(u.replace(/\.webp$/, '@2x.webp'))) fail(rel, `images.${k} has no @2x sibling on disk`); }
      if (im.card) {
        if (!im.card.includes(`-card-${lang.toLowerCase()}.`)) fail(rel, `images.card is not this locale's file: ${im.card}`);
        if (!im.cardLine) fail(rel, 'images.card without cardLine — the words baked into the frame');
        if (!im.cardAlt) fail(rel, 'images.card without cardAlt');
        else {
          if (im.cardAlt.length > 125) fail(rel, `cardAlt ${im.cardAlt.length} chars > 125`);
          const norm = (x) => String(x).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
          if (im.cardLine && !norm(im.cardAlt).includes(norm(im.cardLine))) fail(rel, 'cardAlt does not repeat the baked question verbatim');
        }
        if (im.cardLine) {
          const w = words(im.cardLine);
          if (!NOSPACE.has(lang) && (w < 3 || w > 6)) fail(rel, `cardLine is ${w} words, the slot is 3–6`);
          if (norm2(im.cardLine) === norm2(fm.title)) fail(rel, 'cardLine repeats the title word for word');
        }
        if (im.preview && im.card === im.preview) fail(rel, 'card and preview are the same file');
      }
      if (im.plate && !im.plate.includes(`-plate-${lang.toLowerCase()}.`)) fail(rel, `images.plate is not this locale's file: ${im.plate}`);
      if (im.plate && !im.plateLines) fail(rel, 'images.plate without plateLines');
      for (const k of ['previewAlt', 'heroAlt', 'cardAlt']) if (im[k] && im[k].length > 125 && k !== 'heroAlt') warn(rel, `${k} ${im[k].length} chars > 125`);
    }
  }
}

/* ---------- rendered checks ---------- */
for (const [route, picks] of Object.entries(relatedReading)) {
  if (!publishedRoutes.has(route) || picks.some(p => !publishedRoutes.has(p)))
    fail(route, 'unknown related reading route');
  if (picks.includes(route) || new Set(picks).size !== picks.length)
    fail(route, 'self-link or duplicate in related reading');
}

if (existsSync(join(DIST, 'build-manifest.json'))) {
  const man = JSON.parse(readFileSync(join(DIST, 'build-manifest.json'), 'utf8'));
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.html') ? [p] : []; });
  const filmPages = new Map([
    ['routine/fermented-foods-what-they-do.html', ['en', 110]],
    ['ru/routine/fermented-foods-what-they-do.html', ['ru', 96]],
    ['es/routine/fermented-foods-what-they-do.html', ['en', 110]],
    ['vi/routine/fermented-foods-what-they-do.html', ['en', 110]],
  ]);
  for (const locale of ['es', 'vi']) filmPages.set(`${locale}/myth/more-cfu-means-a-better-probiotic.html`, ['en', 129, 'cfu-film']);
  const audioPages = new Map();
  for (const [articlePath, recording] of [
    ['news/probiotic-responders-baseline-gut-diversity', 'baseline-diversity'],
    ['myth/more-cfu-means-a-better-probiotic', 'cfu'],
  ]) {
    for (const lang of ['en', 'ru']) {
      const file = (lang === 'en' ? '' : 'ru/') + articlePath + '.html';
      audioPages.set(file, { articlePath, recording, lang });
      if (recording === 'cfu') filmPages.set(file, [lang, lang === 'en' ? 129 : 115, 'cfu-film']);
    }
  }
  for (const file of audioPages.keys()) if (!existsSync(join(DIST, file))) fail(file, 'audio page missing');
  for (const file of filmPages.keys()) if (!existsSync(join(DIST, file))) fail(file, 'film page missing');
  const watchPages = new Map();
  for (const lang of ['en', 'ru', 'es', 'vi']) {
    for (const slug of ['sourdough', 'probiotic-dose']) {
      const file = (lang === 'en' ? '' : lang + '/') + 'watch/' + slug + '.html';
      if (!existsSync(join(DIST, file))) fail(file, 'watch page missing');
      watchPages.set(file, { lang, slug });
    }
  }
  const anchorPath = '/assets/js/film-anchor.js';
  const anchorHash = createHash('sha256').update(readFileSync(join(DIST, anchorPath))).digest('hex').slice(0, 12);
  const renderedFiles = walk(DIST);
  checkRoutes(DIST, man, LOCALES, renderedFiles, fail);
  for (const p of renderedFiles) {
    const html = readFileSync(p, 'utf8'); const rel = p.slice(DIST.length + 1).replace(/\\/g, '/');
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]*film-anchor\.js[^"]*)"/g)].map(match => match[1]);
    const needsAnchor = filmPages.has(rel) || audioPages.has(rel);
    if (scripts.length !== Number(needsAnchor) || scripts.some(src => src !== `${anchorPath}?v=${anchorHash}`))
      fail(rel, 'incorrect media anchor script URL or count');
    const h1 = (html.match(/<h1\b/g) || []).length; if (h1 !== 1) fail(rel, `${h1} <h1>`);
    if (/(^|\/)404\.html$/.test(rel)) continue;  // Error pages have their own metadata and navigation checks.
    if (!/<link rel="canonical" href="[^"]+">/.test(html)) fail(rel, 'no canonical');
    const canon = html.match(/<link rel="canonical" href="([^"]+)">/)?.[1]; const og = html.match(/<meta property="og:url" content="([^"]+)">/)?.[1];
    if (canon && og && canon !== og) fail(rel, 'canonical != og:url');
    const nodes = [];
    const videos = [];
    let audioCount = 0;
    for (const j of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      try {
        nodes.push(JSON.parse(j[1], (_, value) => {
          if (value?.['@type'] === 'AudioObject') audioCount++;
          if (value?.['@type'] === 'VideoObject') videos.push(value);
          return value;
        }));
      } catch { fail(rel, 'JSON-LD does not parse'); }
    }
    const article = nodes.find(n => ['Article', 'NewsArticle'].includes(n['@type']));
    const head = parseHtml(html.slice(0, html.indexOf('</head>')));
    const field = name => head(`meta[property="${name}"],meta[name="${name}"]`).attr('content');
    for (const key of ['title', 'description', 'image', 'image:alt']) {
      if (!field('og:' + key) || field('og:' + key) !== field('twitter:' + key))
        fail(rel, 'missing or inconsistent sharing metadata for ' + key);
    }
    const image = field('og:image');
    if (!image?.startsWith(man.origin + '/') || !existsSync(join(DIST, new URL(image).pathname)))
      fail(rel, 'missing local share image');
    const locales = head('meta[property="og:locale"],meta[property="og:locale:alternate"]')
      .map((_, el) => head(el).attr('content')).get();
    if (locales.length !== head('link[hreflang]:not([hreflang="x-default"])').length ||
        new Set(locales).size !== locales.length || locales.some(l => !/^[a-z]{2,3}_[A-Z]{2}$/.test(l)))
      fail(rel, 'incorrect social locales');
    if (article && (field('og:type') !== 'article' || !field('article:section') ||
        field('article:published_time') !== article.datePublished || field('article:modified_time') !== article.dateModified))
      fail(rel, 'incorrect article sharing metadata');
    const pageType = html.includes('<article class="article">') ? 'article'
      : /^([^/]+\/)?index\.html$/.test(rel) && (rel === 'index.html' || man.liveLangs.includes(rel.split('/')[0])) ? 'WebSite'
      : /^(?:[^/]+\/)?about\.html$/.test(rel) ? 'Person' : null;
    if (pageType) {
      const entity = pageType === 'article' ? article : nodes.find(n => n['@type'] === pageType);
      const publisher = pageType === 'Person' ? entity?.worksFor : entity?.publisher;
      if (publisher?.['@type'] !== 'Organization' || publisher['@id'] !== 'https://microbiomefriendly.me/#organization'
          || publisher.url !== 'https://formulas.microbiomefriendly.me'
          || !publisher.sameAs?.includes('https://www.youtube.com/@MicrobiomeFriendlyMe')) fail(rel, 'publisher identity missing or inconsistent');
    }
    if (article || pageType === 'Person') {
      const lang = rel.split('/')[0];
      const base = man.liveLangs.includes(lang) ? '/' + lang : '';
      const person = article?.author ?? nodes.find(n => n['@type'] === 'Person');
      if (person?.url !== man.origin + base + '/about' || person?.['@id'] !== man.origin + '/about#magnus-larsen')
        fail(rel, 'incorrect author profile or language');
    }
    if (publishedSources.has(rel)) {
      const refs = publishedSources.get(rel);
      const prefix = man.liveLangs.includes(rel.split('/')[0]) ? rel.split('/')[0] + '/' : '';
      const route = rel.slice(prefix.length, -5);
      if (relatedReading[route]) {
        const expected = relatedReading[route].filter(p => publishedSources.has(prefix + p + '.html')).slice(0, 3);
        const page = parseHtml(html);
        const links = page('main section.rail a.card').map((_, el) => page(el).attr('href')).get();
        if (expected.some((p, i) => links[i] !== '/' + prefix + p))
          fail(rel, 'related reading differs from available translations');
        if (new Set(links).size !== links.length || links.some(link =>
          !link.startsWith('/' + prefix) || link === '/' + prefix + route || !publishedSources.has(link.slice(1) + '.html')))
          fail(rel, 'invalid related article link');
      }
      if (article?.citation?.length !== refs.length) fail(rel, 'citation count differs from article');
      for (const [index, ref] of refs.entries()) {
        const entry = article?.citation?.[index];
        if (!entry || entry.url !== ref.url || entry.name !== ref.name) {
          fail(rel, 'citation mismatch at ' + ref.id);
          continue;
        }
        const links = new Set([entry.url, ...(entry.sameAs || [])]);
        if (links.size !== 1 + (entry.sameAs?.length || 0)) fail(rel, 'repeated citation URL at ' + ref.id);
        for (const [key, value, url] of [
          ['DOI', ref.doi, `https://doi.org/${ref.doi}`],
          ['PMID', ref.pmid, `https://pubmed.ncbi.nlm.nih.gov/${ref.pmid}/`],
        ]) {
          if (value && (!links.has(url) || !entry.identifier?.some(id => id.propertyID === key && id.value === String(value))))
            fail(rel, 'citation missing ' + key + ' at ' + ref.id);
        }
      }
    }
    const expectedAudio = audioPages.get(rel);
    if (audioCount !== Number(Boolean(expectedAudio)) || /<audio\b/.test(html) !== Boolean(expectedAudio)) fail(rel, 'unexpected audio coverage');
    if (expectedAudio) {
      const { articlePath, recording, lang } = expectedAudio;
      const $ = parseHtml(html);
      const player = $('#audio audio');
      const audio = article?.audio;
      const path = `/media/${recording}/${lang}.mp4`;
      const text = readFileSync(join(CONTENT, articlePath, lang + '.speech.md'), 'utf8').trim();
      const home = parseHtml(readFileSync(join(DIST, lang === 'en' ? '' : lang, 'index.html'), 'utf8'));
      const row = home('#media li a').filter((_, el) => home(el).attr('href') === new URL(canon).pathname + '#audio');
      const clock = $('#audio-title').text().split(' · ').pop();
      if (row.length !== 1 || !/^\d+:\d{2}$/.test(clock)
          || !row.find('.home-media__format').text().endsWith(' · ' + clock))
        fail(rel, 'homepage audio link or duration mismatch');
      const master = join(ROOT, 'docs/editorial/youtube', `${recording}-full-${lang}.m4a`);
      const parts = $('#audio details p').map((_, el) => $(el).text()).get().join('\n\n');
      if (player.length !== 1 || !player.is('[controls][preload="none"]:not([autoplay])')
          || !$('#audio-title').text() || player.attr('aria-labelledby') !== 'audio-title'
          || player.find('source[type="audio/mp4"]').attr('src') !== path || !existsSync(join(DIST, path))
          || !readFileSync(join(DIST, path)).equals(readFileSync(master))
          || audio?.['@type'] !== 'AudioObject' || audio.inLanguage !== lang
          || audio.contentUrl !== new URL(path, canon).href || audio['@id'] !== canon + '#audio'
          || audio.encodingFormat !== 'audio/mp4' || !/^PT[\d.]+S$/.test(audio.duration)
          || audio.transcript !== text || parts !== text) fail(rel, 'audio player, transcript or metadata mismatch');
    }
    if (pageType === 'WebSite') {
      const map = readFileSync(join(DIST, dirname(rel), 'llms.txt'), 'utf8');
      const headings = map.split('\n').filter(line => line.startsWith('## '));
      if (new Set(headings).size !== headings.length || headings.includes('## undefined')) fail(rel, 'invalid llms.txt headings');
      const $ = parseHtml(html);
      for (const route of ['about', 'evidence/']) {
        if (!map.includes(`](${new URL(route, canon).href})`)) fail(rel, 'llms.txt missing local ' + route);
      }
      if (!map.includes('](https://www.youtube.com/@MicrobiomeFriendlyMe)')) fail(rel, 'llms.txt missing official channel');
      for (const link of $('#media li a').toArray()) {
        const url = new URL($(link).attr('href'), canon).href;
        if (!map.includes(`](${url})`)) fail(rel, `llms.txt missing ${url}`);
      }
    }
    if (['es/index.html', 'vi/index.html'].includes(rel)) {
      const locale = rel.split('/')[0];
      const $ = parseHtml(html);
      const links = $('#media a').map((_, el) => $(el).attr('href')).get();
      const expected = [`/${locale}/watch/sourdough`, `/${locale}/watch/probiotic-dose`, 'https://www.youtube.com/shorts/6dOBZar3GPU', 'https://www.youtube.com/@MicrobiomeFriendlyMe'];
      if (links.join(' ') !== expected.join(' ') || $('#media h2').text() !== (locale === 'vi' ? 'Xem và nghe' : 'Ver y escuchar')
          || $('#media iframe,#media video,#media audio').length) fail(rel, 'incorrect localized media links');
    }
    if (videos.length !== Number(filmPages.has(rel) || watchPages.has(rel))) fail(rel, 'unexpected number of VideoObject entries');
    if (watchPages.has(rel)) {
      const { lang, slug } = watchPages.get(rel);
      const prefix = lang === 'en' ? '' : '/' + lang;
      const $ = parseHtml(html);
      const v = nodes.find(n => n['@type'] === 'VideoObject');
      const xml = parseHtml(readFileSync(join(DIST, 'sitemaps', `sitemap-${lang}.xml`), 'utf8'), { xmlMode: true });
      const entry = xml('url').filter((_, el) => xml(el).children('loc').text() === canon);
      const record = entry.children('video\\:video');
      if (xml('urlset').attr('xmlns:video') !== 'http://www.google.com/schemas/sitemap-video/1.1'
          || entry.length !== 1 || record.length !== 1) fail(rel, 'missing or duplicate video sitemap entry');
      const fields = { title: v?.name, description: v?.description, content_loc: v?.contentUrl,
        thumbnail_loc: v?.thumbnailUrl, duration: String(Math.round(Number(v?.duration?.slice(2, -1)))) };
      for (const [name, expected] of Object.entries(fields)) {
        if (record.children('video\\:' + name).text() !== expected) fail(rel, 'video sitemap mismatch: ' + name);
      }
      const route = slug === 'sourdough' ? '/routine/fermented-foods-what-they-do' : '/myth/more-cfu-means-a-better-probiotic';
      const articlePage = parseHtml(readFileSync(join(DIST, prefix + route + '.html'), 'utf8'));
      const sourceArticle = articlePage('script[type="application/ld+json"]').toArray()
        .map(el => JSON.parse(articlePage(el).text())).find(obj => obj.video);
      const sourceVideo = sourceArticle.video;
      const player = $('main video');
      const chapters = JSON.parse(readFileSync(join(ROOT, 'src/film-chapters.json'), 'utf8'))[slug][lang];
      const links = $('#chapters li a');
      const articleLink = articlePage('#film figcaption a').filter((_, el) => articlePage(el).attr('href') === new URL(canon).pathname + '#chapters');
      if (articleLink.length !== 1 || !$('#chapters > summary').text() || links.length !== chapters.length || v.hasPart?.length !== chapters.length)
        fail(rel, 'missing article link, chapters or Clip metadata');
      for (const [i, [start, name]] of chapters.entries()) {
        const link = links.eq(i);
        const clip = v.hasPart?.[i];
        const end = chapters[i + 1]?.[0] ?? Number(v.duration.slice(2, -1));
        if (!link.text().endsWith(' ' + name) || link.attr('data-start') !== String(start)
            || new URL(link.attr('href'), canon).href !== canon + '?t=' + start
            || clip?.['@type'] !== 'Clip' || clip.name !== name || clip.startOffset !== start || clip.endOffset !== end
            || clip.url !== canon + '?t=' + start) fail(rel, 'incorrect chapter ' + i);
      }
      const expectedPmids = slug === 'sourdough' ? ['33398112'] : ['20145608', '18813028'];
      if (v.isBasedOn?.['@id'] !== new URL(prefix + route, man.origin).href ||
          v.citation?.length !== expectedPmids.length) fail(rel, 'incorrect film source metadata');
      for (const [i, pmid] of expectedPmids.entries()) {
        const url = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
        const ref = sourceArticle.citation.find(item => item.url === url || item.sameAs?.includes(url));
        if (!ref || JSON.stringify(v.citation?.[i]) !== JSON.stringify(ref))
          fail(rel, 'film citation differs from article for PMID ' + pmid);
      }
      const sourceRows = $('main .sources li');
      if (sourceRows.length !== expectedPmids.length || expectedPmids.some(pmid =>
        !sourceRows.has(`a[href="https://pubmed.ncbi.nlm.nih.gov/${pmid}/"]`).length)) fail(rel, 'incorrect film sources');
      const sourceSection = $('main .sources');
      if (!sourceSection.prevAll('p').find(`a[href="${prefix}${route}"]`).length
          || !sourceSection.prevAll('p').find('a[href="https://www.youtube.com/@MicrobiomeFriendlyMe"]').length)
        fail(rel, 'film article or channel link missing before sources');
      for (const key of ['transcript', 'contentUrl', 'duration', 'uploadDate', 'thumbnailUrl', 'subtitleLanguage', 'inLanguage']) {
        if (JSON.stringify(v?.[key]) !== JSON.stringify(sourceVideo[key])) fail(rel, 'watch video mismatch: ' + key);
      }
      if (player.length !== 1 || !player.is('[controls][playsinline][preload="none"]:not([autoplay])')
          || player.attr('aria-labelledby') !== $('h1').attr('id') || $('h1').text() !== v?.name
          || v.description !== $('meta[name="description"]').attr('content')
          || canon !== new URL(prefix + '/watch/' + slug, man.origin).href || v.mainEntityOfPage !== canon
          || player.find('source').attr('src') !== new URL(v.contentUrl).pathname
          || new URL(player.attr('poster'), canon).href !== v.thumbnailUrl
          || $('meta[property="og:image"]').attr('content') !== v.thumbnailUrl
          || $('main .film-transcript p').map((_,el) => $(el).text()).get().join('\n\n') !== v.transcript
          || !$('main a').is(`[href="${prefix}${route}"]`) || !$('main a').is('[href="https://www.youtube.com/@MicrobiomeFriendlyMe"]')
          || $('head link[hreflang]').length !== 5
          || (['es','vi'].includes(lang) && player.find('track[default]').attr('srclang') !== lang)
          || (slug === 'sourdough' && !$('.film-credits a[href="https://creativecommons.org/licenses/by/3.0/"]').length))
        fail(rel, 'watch player, attribution, navigation or metadata mismatch');
    }
    if (filmPages.has(rel)) {
      const [lang, seconds, film = 'sourdough'] = filmPages.get(rel);
      const $ = parseHtml(html);
      const player = $('#film video');
      const v = article?.video;
      const title = $(`#${player.attr('aria-labelledby')}`).text().split(' · ')[0];
      const parts = $('.film-transcript p').map((_, el) => $(el).text()).get();
      const src = player.find('source[type="video/mp4"]').attr('src');
      const poster = player.attr('poster');
      const captions = player.find('track[kind="captions"]');
      const codes = captions.map((_, el) => $(el).attr('srclang')).get();
      const locale = $('html').attr('lang');
      const expectedCodes = lang === 'en' ? ['en', 'ru', 'es', 'vi'] : ['en', 'ru'];
      if (poster !== `/media/${film}/${locale}.jpg` || !existsSync(join(DIST, poster))) {
        fail(rel, 'missing or incorrect localized poster');
      }
      if (codes.join(' ') !== expectedCodes.join(' ') || v?.subtitleLanguage?.join(' ') !== codes.join(' ')
          || src !== `/media/${film}/${lang}.mp4`) fail(rel, 'incorrect film audio or subtitle languages');
      if (film === 'cfu-film') {
        const home = parseHtml(readFileSync(join(DIST, locale === 'en' ? '' : locale, 'index.html'), 'utf8'));
        const dest = (locale === 'en' ? '' : '/' + locale) + '/watch/probiotic-dose';
        if (home('#media a').filter((_, el) => home(el).attr('href') === dest).length !== 1
            || !player.is('[controls][playsinline][preload="none"]:not([autoplay])')
            || (lang === locale && (!$('#film a[href="#audio-transcript"]').length || !$('#audio details#audio-transcript').length))) fail(rel, 'CFU film navigation or player mismatch');
        for (const el of captions.toArray()) {
          const path = $(el).attr('src');
          if (path !== `/media/cfu-film/${lang}.${$(el).attr('srclang')}.vtt` || !existsSync(join(DIST, path))
              || !/^WEBVTT[\s\S]*\d{2}:\d{2}:\d{2}\.\d{3} -->/m.test(readFileSync(join(DIST, path), 'utf8'))) fail(rel, 'invalid CFU captions');
        }
      }
      if (locale !== lang) {
        const selected = captions.filter('[default]');
        const srt = readFileSync(join(ROOT, `docs/editorial/youtube/${film}-en.${locale}.srt`), 'utf8').trim().replaceAll('\r\n', '\n');
        const cueText = srt.split(/\n\s*\n/).map(cue => cue.split('\n').slice(2).join(' ')).join(' ');
        const localizedVtt = readFileSync(join(DIST, `media/${film}/en.${locale}.vtt`), 'utf8');
        const enVtt = readFileSync(join(DIST, `media/${film}/en.en.vtt`), 'utf8');
        if (selected.length !== 1 || selected.attr('srclang') !== locale || selected.attr('src') !== `/media/${film}/en.${locale}.vtt`
            || parts.length !== (film === 'cfu-film' ? 12 : 8) || parts.join(' ') !== cueText
            || localizedVtt.match(/^.* --> .*$/gm)?.join() !== enVtt.match(/^.* --> .*$/gm)?.join())
          fail(rel, 'localized captions, timing or transcript mismatch');
      }
      if (player.length !== 1 || !src || !poster || !title || !parts.length || v?.['@type'] !== 'VideoObject'
          || v.name !== title || v.transcript !== parts.join('\n\n') || v.description !== parts[0]
          || v.contentUrl !== new URL(src, canon).href || v.thumbnailUrl !== new URL(poster, canon).href
          || v['@id'] !== canon + '#film' || v.inLanguage !== lang || v.uploadDate !== (film === 'cfu-film' ? '2026-12-13' : '2026-12-12')
          || Math.round(Number(/^PT([\d.]+)S$/.exec(v.duration)?.[1])) !== seconds
          || JSON.stringify(v.publisher) !== JSON.stringify(article.publisher)) fail(rel, 'video metadata does not match the embedded film');
    }
    const hl = html.match(/hreflang="([^"]+)"/g) || []; const xd = hl.filter((h) => h.includes('x-default')).length;
    if (hl.length && xd !== 1) fail(rel, `x-default count ${xd}`);
    if (/hreflang="(vn|zh)"/.test(html)) fail(rel, 'forbidden hreflang code vn/zh');
    if (/letter-spacing:\s*0?\.\d|letter-spacing:\s*[1-9]/.test(html)) fail(rel, 'positive letter-spacing');
    if (/plex\s*mono/i.test(html)) fail(rel, 'IBM Plex Mono');
    for (const img of html.matchAll(/<img\b[^>]*>/g)) { if (!/alt="/.test(img[0])) fail(rel, `img without alt: ${img[0].slice(0, 60)}`); }
    const proseOpen = html.indexOf('<div class="prose">');
    if (proseOpen >= 0) {
      /* balanced scan: anything that opens a <div> before .prose closes would truncate the NBSP gate */
      let depth = 0, nested = false;
      for (const m of html.slice(proseOpen).matchAll(/<\/?div\b/g)) {
        if (m[0] === '</div') { depth--; if (depth === 0) break; } else { depth++; if (depth > 1) nested = true; }
      }
      if (nested) fail(rel, 'a <div> inside .prose — it truncates the NBSP gate; use <figure>');
    }
    const leads = (html.match(/<figure class="article-card">/g) || []).length;
    if (leads > 1) fail(rel, `${leads} lead figures`);
    // §4h-2 rendered: number + unit must be joined by NBSP inside prose
    const prose = html.match(/<div class="prose">([\s\S]*?)<\/div>\s*(<section|<\/div><\/article>)/)?.[1] || '';
    const bad = [...prose.matchAll(/(\d[\d.,]*) (%|CFU|mg|ml|weeks?|days?|months?)\b/g)];
    if (bad.length) fail(rel, `number split from unit by a plain space: "${bad[0][0]}"`);
  }
  console.log(`rendered: ${renderedFiles.length} html pages · locales live: ${man.liveLangs.join(' ')}`);
}
console.log(`check: ${fails} FAIL · ${warns} WARN`);
process.exit(fails ? 1 : 0);
