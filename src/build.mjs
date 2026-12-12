#!/usr/bin/env node
/* build.mjs — static site generator for the Microbiome Friendly portal.
 *
 * content/<type>/<slug>/<lang>.md  →  dist/[<lang>/]<type>/<slug>.html
 * Rules encoded here (see docs/):
 *  - en is the root and x-default; other locales live under /<lang>/ (SEO_BRIEF §1)
 *  - hreflang lists ONLY locales whose file exists and is published (JF-MEM-260808-02, JW-055)
 *  - hubs and locale roots end with "/", leaves do not (SEO_BRIEF §1.3)
 *  - answer-first paragraph under H1, Key facts, FAQ, dated "as of", author entity (GEO_BRIEF)
 *  - numbers never split from their unit: NBSP inserted (HARD_RULES §4h-2)
 *  - two image slots: preview 3:2 (card / og band) and hero 16:9 (BRAND_IMAGE_SPEC)
 *  - JSON-LD: NewsArticle | Article, FAQPage, BreadcrumbList, Organization, Person
 *  - sitemap index + per-locale sitemaps, robots.txt, llms.txt per locale
 * Run: node src/build.mjs   (output in dist/)
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, cpSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import yaml from 'js-yaml';
import { marked } from 'marked';
import { load as parseHtml } from 'cheerio/slim';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content');
const RELATED = JSON.parse(readFileSync(join(ROOT, 'src/related-reading.json'), 'utf8'));
const CHAPTERS = JSON.parse(readFileSync(join(ROOT, 'src/film-chapters.json'), 'utf8'));
const CHAPTER_LABEL = {
  en: ['Film chapters', 'Watch by chapter'], ru: ['Главы фильма', 'Смотреть по главам'],
  es: ['Capítulos de la película', 'Ver por capítulos'], vi: ['Các chương của phim', 'Xem theo chương'],
};
const CHAPTER_SCRIPT = '/assets/js/film-chapters.js';
const CHAPTER_VERSION = createHash('sha256').update(readFileSync(join(ROOT, 'src', CHAPTER_SCRIPT))).digest('hex').slice(0, 12);
const WATCH_COPY = JSON.parse(readFileSync(join(ROOT, 'src/watch-copy.json'), 'utf8'));
const DIST = join(ROOT, 'dist');
const ORIGIN = process.env.PORTAL_ORIGIN || 'https://microbiomefriendly.me';
const BRAND = 'Microbiome Friendly';
const BUILD_DATE = process.env.BUILD_DATE || new Date().toISOString().slice(0, 10);
const AUTHOR = {
  name: 'Magnus Larsen', slug: 'magnus-larsen',
  avatar: 'https://org.dasexperten.com/assets/agents/magnus-larsen.png',
};
/* the product site, moved off the apex when the portal took it (Owner 2026-09-03) */
const BRAND_SITE = 'https://formulas.microbiomefriendly.me';
const CHANNEL_URL = 'https://www.youtube.com/@MicrobiomeFriendlyMe';
const PUBLISHER = {
  '@type': 'Organization', '@id': 'https://microbiomefriendly.me/#organization',
  name: BRAND, url: BRAND_SITE, sameAs: [CHANNEL_URL],
  logo: { '@type': 'ImageObject', url: `${ORIGIN}/assets/img/logo-navy.png` },
};
/* Asset versions change whenever their file contents change. */
const FILM_ANCHOR_PATH = '/assets/js/film-anchor.js';
const FILM_ANCHOR_VERSION = createHash('sha256').update(readFileSync(join(ROOT, 'src', FILM_ANCHOR_PATH))).digest('hex').slice(0, 12);
const CSS_V = createHash('sha1').update(readFileSync(join(ROOT, 'src/assets/css/portal.css'))).digest('hex').slice(0, 10);
const LOCALES = JSON.parse(readFileSync(join(ROOT, 'src/i18n/locales.json'), 'utf8'));
const UI = JSON.parse(readFileSync(join(ROOT, 'src/i18n/ui.json'), 'utf8'));
const NOT_FOUND = JSON.parse(readFileSync(join(ROOT, 'src/i18n/not-found.json'), 'utf8'));
const TYPES = ['news', 'bacteria', 'ask', 'myth', 'routine', 'hubs'];
const TOPICS = ['gut', 'oral', 'immunity', 'enzymes', 'metabolic', 'skin', 'brain'];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
const attr = esc;
const NBSP = ' ';
/* §4h-2 — number and unit are one word: "4 × 10¹⁰ CFU", "12 %", "n = 32", "2 weeks" */
const UNIT_RE = /(\d[\d.,]*)\s+(%|CFU|КОЕ|mg|g|kg|ml|mL|cm|mm|µm|μm|nm|kDa|weeks?|days?|months?|years?|недел[ьия]|дн[ейя]|месяц\w*|лет|года?|×|x|÷|min|h|°C|IU|log10|copies|participants|people|человек)\b/g;
const NBHY = '‑';  // non-breaking hyphen
/* A name that carries a number is one word: GLP-1, IL-6, TNF-α, COVID-19. The hyphen becomes a
   non-breaking hyphen so a line break can never split it (Owner 2026-09-03; §4h-2 in spirit). */
const TERM_RE = /\b([A-Za-zА-Яа-яΑ-Ωα-ω]{2,12})-(\d+[A-Za-zА-Яа-яΑ-Ωα-ω]*)\b/g;
function typo(text) {
  return text
    .replace(/[   ]/g, NBSP)   // narrow / thin / figure spaces from authors → one NBSP glyph every face carries
    .replace(UNIT_RE, (m, n, u) => `${n}${NBSP}${u}`)
    .replace(/(\d)\s(\d{3})(?!\d)/g, `$1${NBSP}$2`)          // thousands: 1 844
    .replace(/\b(n|N)\s*=\s*(\d)/g, `$1${NBSP}=${NBSP}$2`)  // n = 32
    .replace(/(\d)\s*×\s*(10)/g, `$1${NBSP}×${NBSP}$2`)
    .replace(TERM_RE, `$1${NBHY}$2`);
}
/* The same pass over rendered HTML, applied to text only — never inside a tag, so hrefs, srcset
   and JSON-LD keep plain ASCII. */
function nbspNumbers(html) {
  return String(html).split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : typo(part))).join('');
}

/* ---------- content loading ---------- */
function parseFile(path) {
  const raw = readFileSync(path, 'utf8').replace(/^﻿/, '');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new Error(`no front-matter: ${path}`);
  const fm = yaml.load(m[1], { schema: yaml.CORE_SCHEMA }) || {};
  return { fm, body: m[2] || '' };
}

function loadAll() {
  const clusters = []; // {type, slug, langs: {lang: {fm, body, path}}}
  for (const type of TYPES) {
    const dir = join(CONTENT, type);
    if (!existsSync(dir)) continue;
    for (const slug of readdirSync(dir)) {
      const cdir = join(dir, slug);
      if (!statSync(cdir).isDirectory()) continue;
      const langs = {};
      for (const f of readdirSync(cdir)) {
        const mm = f.match(/^([a-zA-Z-]+)\.md$/);
        if (!mm || f.endsWith('.speech.md') || f === 'image-brief.md') continue;
        const lang = mm[1];
        if (!LOCALES.meta[lang]) { console.warn(`skip unknown locale file ${type}/${slug}/${f}`); continue; }
        try {
          const doc = parseFile(join(cdir, f));
          if (doc.fm.status !== 'published' && !process.env.INCLUDE_REVIEW) continue;
          langs[lang] = { ...doc, path: join(cdir, f) };
        } catch (e) { console.warn(`skip ${type}/${slug}/${f}: ${e.message}`); }
      }
      if (Object.keys(langs).length) clusters.push({ type, slug, langs });
    }
  }
  return clusters;
}

/* ---------- urls ---------- */
const prefix = (lang) => (lang === LOCALES.default ? '' : `/${lang}`);
const homeUrl = (lang) => `${prefix(lang)}/`;
const typeUrl = (lang, type) => `${prefix(lang)}/${type === 'hubs' ? 'topics' : type}/`;
const pageUrl = (lang, type, slug) => (type === 'hubs' ? `${prefix(lang)}/topics/${slug}/` : `${prefix(lang)}/${type}/${slug}`);
const aboutUrl = (lang) => `${prefix(lang)}/about`;
const evidenceUrl = (lang) => `${prefix(lang)}/evidence/`;
const outPath = (url) => join(DIST, url.endsWith('/') ? `${url}index.html` : `${url}.html`);
const abs = (u) => `${ORIGIN}${u}`;
/* One rule for the 2x sibling: file names now carry a locale (…-card-ru.webp), so a per-slot regex
 * would miss them and ship a 404 inside srcset. Derive, then prove the file is on disk (§0b). */
// One author identity across translations, with a profile in the reader's language.
function authorProfile(lang) {
  return {
    '@type': 'Person', '@id': abs(aboutUrl(LOCALES.default)) + '#' + AUTHOR.slug,
    name: AUTHOR.name, jobTitle: UI[lang].authorRole, url: abs(aboutUrl(lang)), image: AUTHOR.avatar,
  };
}

function scholarlyCitation(source) {
  const identifiers = [];
  const alternateUrls = new Set();
  for (const [propertyID, value, link] of [
    ['DOI', source.doi, 'https://doi.org/'],
    ['PMID', source.pmid, 'https://pubmed.ncbi.nlm.nih.gov/'],
  ]) {
    if (!value) continue;
    identifiers.push({ '@type': 'PropertyValue', propertyID, value: String(value) });
    const url = link + value + (propertyID === 'PMID' ? '/' : '');
    if (url !== source.url) alternateUrls.add(url);
  }
  return {
    '@type': 'ScholarlyArticle', name: source.name, url: source.url,
    identifier: identifiers.length ? identifiers : undefined,
    sameAs: alternateUrls.size ? [...alternateUrls] : undefined,
  };
}

const at2x = (u) => u.replace(/\.webp$/, '@2x.webp');
const hasAsset = (u) => typeof u === 'string' && u.startsWith('/assets/') && existsSync(join(ROOT, 'src', u));
const srcsetFor = (u, w1, w2) => (hasAsset(at2x(u)) ? ` srcset="${attr(u)} ${w1}w, ${attr(at2x(u))} ${w2}w"` : '');

/* ---------- markdown ---------- */
marked.setOptions({ gfm: true, breaks: false });
/* Two figures live inside the article body (Owner 2026-09-16): the macro world mid-text and the
 * infographic lower down. An author may place them with [fig:world] / [fig:plate]; with no marker
 * they are spliced automatically before the 2nd and the 4th H2, never in the first two blocks and
 * never last. Markup is <figure> only — a <div> inside .prose truncates the NBSP gate in check.mjs. */
function placeFigures(md, figs) {
  if (!figs || (!figs.world && !figs.plate)) return md.replace(/^\[fig:(world|plate)\]\s*$/gm, '');
  let out = md;
  const marked_ = { world: /^\[fig:world\]\s*$/m.test(out), plate: /^\[fig:plate\]\s*$/m.test(out) };
  out = out.replace(/^\[fig:world\]\s*$/m, '<!--FIG:world-->').replace(/^\[fig:plate\]\s*$/m, '<!--FIG:plate-->');
  const need = ['world', 'plate'].filter((k) => figs[k] && !marked_[k]);
  if (!need.length) return out;
  const blocks = out.split(/\n{2,}/);
  const h2 = blocks.map((b, i) => (/^##\s/.test(b.trim()) ? i : -1)).filter((i) => i >= 0);
  const spot = (nth, frac) => {
    const i = h2.length >= nth ? h2[nth - 1] : Math.max(2, Math.round(blocks.length * frac));
    return Math.min(Math.max(i, 2), blocks.length - 1);
  };
  const at = {};
  if (need.includes('world')) at[spot(2, 0.4)] = '<!--FIG:world-->';
  if (need.includes('plate')) { let i = spot(4, 0.75); while (at[i]) i++; at[Math.min(i, blocks.length - 1)] = '<!--FIG:plate-->'; }
  const merged = [];
  blocks.forEach((b, i) => { if (at[i]) merged.push(at[i]); merged.push(b); });
  return merged.join('\n\n');
}

function filmAudio(lang) {
  return lang === 'ru' ? 'ru' : 'en';
}

function filmTranscript(name, lang) {
  const audio = filmAudio(lang);
  const srt = readFileSync(join(ROOT, 'docs/editorial/youtube', `${name}-${audio}.${lang}.srt`), 'utf8');
  const cues = srt.trim().split(/\r?\n\s*\r?\n/).map((cue) => cue.split(/\r?\n/).slice(2).join(' '));
  const ends = name === 'cfu-film' ? [3, 6, 9, 12, 15, 18, 20, 23, 26, 30, 33, 36] : audio === 'en' ? [5, 9, 12, 16, 19, 23, 27, 30] : [4, 9, 12, 16, 19, 24, 28, 31];
  if (cues.length !== ends.at(-1)) throw new Error(`Review transcript paragraph breaks for ${name}-${lang}`);
  const paragraphs = ends.map((end, i) => `<p>${esc(cues.slice(i ? ends[i - 1] : 0, end).join(' '))}</p>`);
  const label = { en: 'Read transcript', es: 'Leer la transcripción', vi: 'Đọc lời thuyết minh', ru: 'Прочитать расшифровку' }[lang];
  return `<details class="film-transcript"><summary>${label}</summary>${paragraphs.join('')}</details>`;
}

function mediaSeconds(file) {
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }));
  if (!(seconds > 0)) throw new Error(`Missing media duration for ${file}`);
  return seconds;
}

// Use the packaged film and rendered caption/transcript as the source of the metadata.
function articleVideo(body, lang, url, sharedTranscript) {
  if (!body.includes('<video')) return;
  const $ = parseHtml(body);
  const audio = filmAudio(lang);
  const source = $('#film video source[type="video/mp4"]');
  const path = source.attr('src');
  if (!source.length) return;
  const video = source.parent();
  const name = $(`#${video.attr('aria-labelledby')}`).text().replace(/ · \d+:\d+$/, '');
  const poster = video.attr('poster');
  const paragraphs = sharedTranscript?.split('\n\n') || $('.film-transcript p').map((_, el) => $(el).text()).get();
  if (!name || !poster || !paragraphs.length) throw new Error(`Incomplete film on ${url}`);
  const seconds = mediaSeconds(join(DIST, path));
  return {
    '@type': 'VideoObject', '@id': abs(url) + '#film', name, description: paragraphs[0],
    transcript: paragraphs.join('\n\n'), inLanguage: audio,
    subtitleLanguage: video.find('track[kind="captions"]').map((_, el) => $(el).attr('srclang')).get(), uploadDate: path.startsWith('/media/cfu-film/') ? '2026-12-13' : '2026-12-12',
    duration: `PT${Number(seconds.toFixed(3))}S`, contentUrl: abs(path), thumbnailUrl: abs(poster), publisher: PUBLISHER,
  };
}

function renderBody(md, sources, lang, figs) {
  const ids = (sources || []).map((s) => s.id);
  let html = marked.parse(placeFigures(md, figs));
  html = html.replace(/<p>\s*(<!--FIG:(?:world|plate)-->)\s*<\/p>/g, '$1')
    .replace(/<!--FIG:world-->/g, (figs && figs.world) || '')
    .replace(/<!--FIG:plate-->/g, (figs && figs.plate) || '');
  html = html.replace('<!--SOURDOUGH-TRANSCRIPT-->', () => filmTranscript('sourdough', lang));
  // [s1] → footnote sup
  html = html.replace(/\[(s\d+)\]/g, (m, id) => {
    const i = ids.indexOf(id);
    if (i < 0) return '';
    return `<sup><a href="#${id}" aria-label="source ${i + 1}">${i + 1}</a></sup>`;
  });
  // strip any hand-written Sources section (build generates it)
  html = html.replace(/<h2[^>]*>\s*(Sources|Источники)\s*<\/h2>[\s\S]*$/i, '');
  // links to sibling articles keep locale prefix
  html = html.replace(/href="\/(news|bacteria|topics)\//g, `href="${prefix(lang)}/$1/`);
  return nbspNumbers(html);
}

/* ---------- page chrome ---------- */
const LANG_CODE = {"en":"EN","es":"ES","vi":"VN","ru":"RU","de":"DE","pt-BR":"PT","ar":"AR","uk":"UA","pl":"PL","tl":"TL","ms":"MS","fr":"FR","ro":"RO","th":"TH","tr":"TR","zh-Hans":"ZH","ja":"JP","ko":"KR"};
/* Language ribbon — the dasexperten.com pattern (Owner 2026-09-02): flag + two-letter code, one row, current one marked.
   Locales with no page for this cluster are shown dimmed and unlinked (hreflang honesty: no link to a page that does not exist). */
function langSwitcher(lang, available, urlFor) {
  const items = LOCALES.order.map((l) => {
    const meta = LOCALES.meta[l];
    const img = `<img class="flag" src="/assets/flags/${l}.svg" alt="" width="16" height="16" loading="lazy">`;
    if (available.includes(l)) {
      const cur = l === lang ? ' class="active" aria-current="true"' : '';
      return `<a href="${urlFor(l)}" hreflang="${meta.html}" lang="${meta.html}" title="${esc(meta.native)}"${cur}>${img}<span class="code">${LANG_CODE[l]}</span></a>`;
    }
    return `<span class="off" lang="${meta.html}" title="${esc(meta.native)} — ${esc(UI[lang].preparing)}">${img}<span class="code">${LANG_CODE[l]}</span></span>`;
  }).join('');
  return `<nav class="lang" aria-label="${attr(UI[lang].languages)}">${items}</nav>`;
}


/* Line icons, 24 px, stroke = currentColor. Drawn for this portal: a page of news, a rod cell,
   a set of topic tiles, and the author. No third-party icon set, nothing to license. */
const ICON = {
  news: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h12v14H5.5A1.5 1.5 0 0 1 4 17.5z"/><path d="M16 9h3.5a.5.5 0 0 1 .5.5v8a1.5 1.5 0 0 1-3 0V9"/><path d="M7 8.5h6M7 12h6M7 15.5h4"/></svg>',
  bacteria: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="12" rx="7.5" ry="4.5" transform="rotate(-28 12 12)"/><circle cx="10" cy="11" r="1.1" fill="currentColor" stroke="none"/><circle cx="13.6" cy="13" r="1.1" fill="currentColor" stroke="none"/><path d="M5.2 7.4 3.4 5.9M18.8 16.6l1.8 1.5M17.6 6.6l1.6-1.4M6.4 17.4l-1.6 1.4"/></svg>',
  topics: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>',
  ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A2.5 2.5 0 0 1 17.5 17H9l-4.2 3.2V6.5A2.5 2.5 0 0 1 7.3 4h10.2A2.5 2.5 0 0 1 20 6.5z"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5"/><circle cx="12" cy="15.4" r=".9" fill="currentColor" stroke="none"/></svg>',
  myth: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.4 20 6.6v5.1c0 4.6-3.2 7.9-8 9.4-4.8-1.5-8-4.8-8-9.4V6.6z"/><path d="m9.2 11.8 2 2 3.6-3.9"/></svg>',
  routine: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 3.5v7.2a2.6 2.6 0 0 0 5.2 0V3.5"/><path d="M10.1 10.7v9.8"/><path d="M7.5 3.5v4.3M12.7 3.5v4.3"/><path d="M18.4 3.5c1.4 1.6 2.1 3.6 2.1 5.8 0 2-1 3.3-2.1 3.6v7.6"/></svg>',
  evidence: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 19.5V9.8M9.5 19.5V5.2M14.5 19.5v-7.3M19.5 19.5V8.1"/><path d="M3 21h18"/></svg>',
  about: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.2" r="3.6"/><path d="M4.8 19.5c.6-3.6 3.6-5.8 7.2-5.8s6.6 2.2 7.2 5.8"/></svg>',
};
function iconNav(lang, current) {
  const t = UI[lang];
  const items = [
    ['news', typeUrl(lang, 'news'), t.nav.news],
    ['bacteria', typeUrl(lang, 'bacteria'), t.nav.bacteria],
    ['ask', typeUrl(lang, 'ask'), t.nav.ask],
    ['myth', typeUrl(lang, 'myth'), t.nav.myth],
    ['routine', typeUrl(lang, 'routine'), t.nav.routine],
    ['evidence', evidenceUrl(lang), t.nav.evidence],
    ['topics', typeUrl(lang, 'hubs'), t.nav.topics],
  ];
  return `<nav class="hdr__icons" aria-label="${attr(t.nav.topics)}">${items
    .map(([k, u, label]) => `<a href="${u}" title="${attr(label)}" aria-label="${attr(label)}"${current === k ? ' aria-current="page"' : ''}>${ICON[k]}</a>`)
    .join('')}</nav>`;
}

function layout({ lang, title, desc, url, alternates, bodyHtml, jsonld, ogImage, ogImageAlt, ogWidth = 1200, ogHeight = 630, current, type, articleSection }) {
  const t = UI[lang]; const meta = LOCALES.meta[lang];
  const article = jsonld.find(node => ['Article', 'NewsArticle'].includes(node['@type']));
  // Open Graph requires language_TERRITORY. Keep hreflang and HTML language-neutral where applicable.
  const locale = code => {
    const tag = LOCALES.meta[code].html;
    return tag.split('-')[0] + '_' + new Intl.Locale(tag).maximize().region;
  };
  const brandCard = !ogImage;
  if (brandCard) {
    const logo = '/assets/img/mf-logo-square.png';
    ogImage = abs(logo) + '?v=' + imgV(logo);
    ogImageAlt = BRAND;
    ogWidth = 921;
    ogHeight = 906;
  }
  const hrefl = alternates.map((a) => `<link rel="alternate" hreflang="${LOCALES.meta[a.lang].html}" href="${abs(a.url)}">`).join('\n  ');
  const xdef = alternates.find((a) => a.lang === LOCALES.default);
  const nav = [['news', typeUrl(lang, 'news')], ['bacteria', typeUrl(lang, 'bacteria')], ['ask', typeUrl(lang, 'ask')], ['myth', typeUrl(lang, 'myth')], ['routine', typeUrl(lang, 'routine')], ['evidence', evidenceUrl(lang)], ['topics', typeUrl(lang, 'hubs')], ['about', aboutUrl(lang)]]
    .map(([k, u]) => `<a href="${u}"${current === k ? ' aria-current="page"' : ''}>${esc(t.nav[k])}</a>`).join('');
  const switcher = langSwitcher(lang, alternates.map((a) => a.lang), (l) => alternates.find((a) => a.lang === l).url);
  const footLangs = alternates.map((a) => `<a href="${a.url}" hreflang="${LOCALES.meta[a.lang].html}">${esc(LOCALES.meta[a.lang].native)}</a>`).join('');
  return `<!DOCTYPE html>
<html lang="${meta.html}" dir="${meta.dir}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${attr(desc)}">
  <link rel="canonical" href="${abs(url)}">
  ${hrefl}
  ${xdef ? `<link rel="alternate" hreflang="x-default" href="${abs(xdef.url)}">` : ''}
  <meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">
  <meta property="og:type" content="${type === 'watch' ? 'video.other' : article ? 'article' : 'website'}">
  <meta property="og:site_name" content="${BRAND}">
  <meta property="og:title" content="${attr(title)}">
  <meta property="og:description" content="${attr(desc)}">
  <meta property="og:url" content="${abs(url)}">
  <meta property="og:locale" content="${locale(lang)}">
  ${alternates.filter(a => a.lang !== lang).map(a => `<meta property="og:locale:alternate" content="${locale(a.lang)}">`).join('\n  ')}
  <meta property="og:image" content="${attr(ogImage)}">
  <meta property="og:image:width" content="${ogWidth}">
  <meta property="og:image:height" content="${ogHeight}">
  <meta property="og:image:alt" content="${attr(ogImageAlt)}">
  ${article ? `<meta property="article:published_time" content="${attr(article.datePublished)}">
  <meta property="article:modified_time" content="${attr(article.dateModified)}">
  <meta property="article:section" content="${attr(articleSection)}">` : ''}
  <meta name="twitter:card" content="${brandCard ? 'summary' : 'summary_large_image'}">
  <meta name="twitter:title" content="${attr(title)}">
  <meta name="twitter:description" content="${attr(desc)}">
  <meta name="twitter:image" content="${attr(ogImage)}">
  <meta name="twitter:image:alt" content="${attr(ogImageAlt)}">
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Nunito:wght@600;700;800;900&family=Jost:wght@500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/css/portal.css?v=${CSS_V}">${type === 'home' && HOME_MEDIA[lang] ? '<link rel="stylesheet" href="/assets/css/home-media.css">' : ''}
  <script defer src="/assets/js/sticky-header.js"></script>
  ${jsonld.map((j) => `<script type="application/ld+json">${JSON.stringify(j).replaceAll('<', '\\u003c')}</script>`).join('\n  ')}
</head>
<body>
<header class="hdr">
<div class="langbar">${switcher}</div>
<div class="hdr__in">
  <a class="hdr__logo" href="${homeUrl(lang)}" aria-label="${attr(t.siteName)} — ${attr(t.home)}"><img src="/assets/img/logo-mark.png" srcset="/assets/img/logo-mark.png 1x, /assets/img/logo-mark@2x.png 2x" alt="${attr(t.siteName)}" width="72" height="60"></a>
  <nav class="hdr__nav" aria-label="Main">${nav}</nav>
  ${iconNav(lang, current)}
</div></header>
<main>
${bodyHtml}
</main>
<footer class="ftr"><div class="wrap">
  <div class="ftr__top">
    <div><img class="ftr__mark" src="/assets/img/logo-mark@2x.png" alt="${attr(t.siteName)}" width="144" height="120"><p class="brandline">${esc(t.tagline)}.</p><a href="${CHANNEL_URL}">Microbiome Friendly · YouTube</a></div>
    <div><h4>${esc(t.nav.news)}</h4><a href="${typeUrl(lang, 'news')}">${esc(t.allNews)}</a><a href="${typeUrl(lang, 'hubs')}">${esc(t.nav.topics)}</a></div>
    <div><h4>${esc(t.nav.bacteria)}</h4><a href="${typeUrl(lang, 'bacteria')}">${esc(t.allBacteria)}</a><a href="${aboutUrl(lang)}">${esc(t.nav.about)}</a></div>
    <div><h4>${esc(t.brandSite)}</h4><a href="${BRAND_SITE}${lang === 'ru' ? '/ru/' : '/'}" rel="noopener">formulas.microbiomefriendly.me</a><a href="mailto:biome@dasexperten.com">biome@dasexperten.com</a></div>
  </div>
  <div class="disclaimer">${esc(t.disclaimer)}</div>
  <div class="ftr__langs">${footLangs}</div>
  <div class="ftr__bottom"><span>© ${BUILD_DATE.slice(0, 4)} ${BRAND}</span><span>${esc(t.tagline)}</span></div>
</div></footer>
</body>
</html>`;
}

/* ---------- cards ---------- */
const placeholderSvg = '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="32" cy="32" rx="22" ry="12" transform="rotate(-25 32 32)"/><circle cx="24" cy="30" r="2.5" fill="currentColor"/><circle cx="34" cy="35" r="2.5" fill="currentColor"/><circle cx="41" cy="28" r="2" fill="currentColor"/></svg>';
function card(lang, c, doc) {
  const t = UI[lang]; const fm = doc.fm;
  const cardSrc = fm.images?.card || fm.images?.preview;
  const cardAlt = fm.images?.card ? (fm.images.cardAlt || fm.title) : (fm.images?.previewAlt || fm.title);
  const img = cardSrc
    ? `<img src="${attr(cardSrc)}"${srcsetFor(cardSrc, 720, 1440)} sizes="(max-width: 640px) 100vw, 380px" alt="${attr(cardAlt)}" width="720" height="480" loading="lazy">`
    : `<div class="card-cover card-cover--empty" aria-hidden="true">${placeholderSvg}</div>`;
  /* a worded frame is never scaled on hover — resampled baked type reads as a focus error */
  const cover = cardSrc ? `<div class="card-cover${fm.images?.card ? ' card-cover--worded' : ''}">${img}</div>` : img;
  const kicker = fm.kicker || t.topicNames[fm.topic] || '';
  const date = fm.date ? `<span>${esc(t.published)}: <time datetime="${fm.date}">${fm.date}</time></span>` : '';
  return `<a class="card" href="${pageUrl(lang, c.type, c.slug)}">${cover}<div class="card__b"><div class="kicker">${esc(kicker)}</div><h3>${nbspNumbers(esc(fm.title))}</h3><p>${nbspNumbers(esc(fm.meta || fm.answer || ''))}</p><div class="card__meta">${date}</div></div></a>`;
}

/* ---------- article page ---------- */
const ARTICLE_AUDIO = new Map([
  ['myth/more-cfu-means-a-better-probiotic', 'cfu'],
  ['news/probiotic-responders-baseline-gut-diversity', 'baseline-diversity'],
]);
const AUDIO_LANGS = ['en', 'ru'];

function audioMaster(recording, lang) {
  return join(ROOT, 'docs/editorial/youtube', `${recording}-full-${lang}.m4a`);
}

function mediaClock(seconds) {
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`;
}

function articleAudio(lang, c, doc, url) {
  const recording = ARTICLE_AUDIO.get(`${c.type}/${c.slug}`);
  if (!recording || !AUDIO_LANGS.includes(lang)) return;
  const path = `/media/${recording}/${lang}.mp4`;
  const target = join(DIST, path);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(audioMaster(recording, lang), target);
  const seconds = mediaSeconds(target);
  const time = mediaClock(seconds);
  const paragraphs = readFileSync(join(dirname(doc.path), `${lang}.speech.md`), 'utf8').trim().split(/\r?\n\s*\r?\n/);
  const label = lang === 'en' ? 'Listen to the audio summary' : 'Послушать аудиопересказ';
  const summary = lang === 'en' ? 'Read transcript' : 'Прочитать расшифровку';
  const html = `<section class="article-audio" id="audio" aria-labelledby="audio-title">
    <p id="audio-title"><strong>${label}</strong> · ${time}</p>
    <audio controls preload="none" aria-labelledby="audio-title"><source src="${path}" type="audio/mp4"></audio>
    <details class="film-transcript"${recording === 'cfu' ? ' id="audio-transcript"' : ''}><summary>${summary}</summary>${paragraphs.map(p => `<p>${esc(p)}</p>`).join('')}</details>
  </section>`;
  return { html, schema: {
    '@type': 'AudioObject', '@id': abs(url) + '#audio', name: doc.fm.title, inLanguage: lang,
    contentUrl: abs(path), encodingFormat: 'audio/mp4', duration: `PT${Number(seconds.toFixed(3))}S`,
    transcript: paragraphs.join('\n\n'), publisher: PUBLISHER,
  } };
}

// The CFU film illustrates the two studies. Its narration is the article's audio transcript.
function insertCfuFilm(body, lang, title) {
  const audio = filmAudio(lang);
  const localized = audio !== lang;
  const base = `/media/cfu-film/${audio}`;
  const labels = { en: 'English', ru: 'Русский', es: 'Español', vi: 'Tiếng Việt' };
  const codes = audio === 'en' ? Object.keys(labels) : ['en', 'ru'];
  const tracks = codes.map(code => `<track kind="captions" srclang="${code}" label="${labels[code]}" src="${base}.${code}.vtt"${localized && code === lang ? ' default' : ''}>`).join('\n');
  const note = { es: 'Audio en inglés · Subtítulos en español', vi: 'Thuyết minh tiếng Anh · Phụ đề tiếng Việt' }[lang];
  const caption = localized ? esc(note) : `<a class="film-channel" href="#audio-transcript">${lang === 'en' ? 'Read transcript' : 'Прочитать расшифровку'}</a>`;
  const duration = mediaClock(mediaSeconds(join(DIST, base + '.mp4')));
  const figure = `<figure class="article-film" id="film">
    <video controls playsinline preload="none" width="1280" height="720" aria-labelledby="cfu-film-title" poster="/media/cfu-film/${lang}.jpg">
    <source src="${base}.mp4" type="video/mp4">
    ${tracks}
    </video><figcaption><span id="cfu-film-title">${esc(title)} · ${duration}</span><br>
    ${caption}</figcaption></figure>${localized ? filmTranscript('cfu-film', lang) : ''}`;
  const sections = [...body.matchAll(/<h2\b/g)];
  if (sections.length < 4) throw new Error(`Missing CFU study comparison in ${lang}`);
  const index = sections[3].index;
  return body.slice(0, index) + figure + body.slice(index);
}

function articlePage(lang, c, doc, alternates, clusters) {
  const t = UI[lang]; const fm = doc.fm; const url = pageUrl(lang, c.type, c.slug);
  const sources = fm.sources || [];
  const kicker = fm.kicker || t.topicNames[fm.topic] || '';
  /* the article lead is the character card — the words are already in the frame, so it carries no caption */
  const leadSrc = fm.images?.card || fm.images?.preview;
  const lead = leadSrc
    ? `<figure class="article-card"><img src="${attr(leadSrc)}"${srcsetFor(leadSrc, 720, 1440)} sizes="(max-width: 860px) 100vw, 860px" alt="${attr(fm.images?.card ? (fm.images.cardAlt || fm.title) : (fm.images?.previewAlt || fm.title))}" width="720" height="480" fetchpriority="high"></figure>` : '';
  /* the two built frames moved into the body (Owner 2026-09-16) */
  const worldSrc = fm.images?.card ? fm.images?.preview : '';
  const plateSrc = fm.images?.plate || fm.images?.hero;
  const figs = {
    world: worldSrc ? `<figure class="figfig figworld"><img src="${attr(worldSrc)}"${srcsetFor(worldSrc, 720, 1440)} sizes="(max-width: 860px) 100vw, 700px" alt="${attr(fm.images.previewAlt || fm.title)}" width="720" height="480" loading="lazy" decoding="async"></figure>` : '',
    plate: plateSrc ? `<figure class="figfig figplate figplate--${fm.images?.plate ? 'band' : 'frame'}"><img src="${attr(plateSrc)}"${srcsetFor(plateSrc, 1200, 2400)} sizes="(max-width: 860px) 100vw, 700px" alt="${attr(fm.images.heroAlt || fm.title)}" width="1200" height="${fm.images?.plate ? 900 : 675}" loading="lazy" decoding="async">${fm.images?.plate ? '' : `<figcaption>${esc(fm.images.heroAlt || '')}</figcaption>`}</figure>` : '',
  };
  const audio = articleAudio(lang, c, doc, url);
  const rendered = renderBody(doc.body, sources, lang, figs);
  const cfuFilm = ['en', 'ru', 'es', 'vi'].includes(lang) && ARTICLE_AUDIO.get(`${c.type}/${c.slug}`) === 'cfu';
  let body = cfuFilm ? insertCfuFilm(rendered, lang, fm.title) : rendered;
  const watchFilm = WATCH_ARTICLES[`${c.type}/${c.slug}`];
  if (WATCH_COPY[watchFilm]?.[lang]) {
    body = body.replace(/(<figure class="article-film" id="film">[\s\S]*?)(<\/figcaption>)/,
      `$1<br><a class="film-channel" href="${watchUrl(lang, watchFilm)}#chapters">${CHAPTER_LABEL[lang][1]}</a>$2`);
  }
  const facts = (fm.keyFacts || []).length
    ? `<section class="facts"><h2>${esc(t.keyFacts)}</h2><ul>${fm.keyFacts.map((k) => `<li>${nbspNumbers(esc(k.fact))}${k.source ? `<sup><a href="#${k.source}">${sources.findIndex((s) => s.id === k.source) + 1}</a></sup>` : ''}</li>`).join('')}</ul></section>` : '';
  const faq = (fm.faq || []).length
    ? `<section class="faq"><h2>${esc(t.faq)}</h2>${fm.faq.map((q) => `<details><summary>${nbspNumbers(esc(q.q))}</summary><p>${nbspNumbers(esc(q.a))}</p></details>`).join('')}</section>` : '';
  const sourceItems = sources.map((s) => {
    const isDoi = /^https?:\/\/(?:dx\.)?doi\.org\//i.test(s.url);
    const isPubMed = /^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i.test(s.url);
    let label = s.url;
    if (isDoi && s.doi) label = `doi:${s.doi}`;
    if (isPubMed && s.pmid) label = `PMID ${s.pmid}`;
    const links = [];
    if (s.url) links.push(`<a href="${attr(s.url)}" rel="noopener nofollow">${esc(label)}</a>`);
    if (isDoi && /^\d+$/.test(s.pmid)) links.push(`<a href="https://pubmed.ncbi.nlm.nih.gov/${s.pmid}/" rel="noopener nofollow">PubMed</a>`);
    return `<li id="${attr(s.id)}">${esc(s.name)}${links.length ? ' — ' + links.join(' · ') : ''}</li>`;
  });
  const srcList = sourceItems.length
    ? `<section class="sources" id="sources"><h2>${esc(t.sources)}</h2><ol>${sourceItems.join('')}</ol></section>` : '';
  const entity = fm.entity?.latin
    ? `<dl class="entity"><dt>${esc(t[fm.entity.rank] || fm.entity.rank || '')}</dt><dd><em>${esc(fm.entity.latin)}</em></dd>${fm.entity.synonyms?.length ? `<dt>Syn.</dt><dd>${esc(fm.entity.synonyms.join(', '))}</dd>` : ''}${fm.entity.ncbiTaxId ? `<dt>NCBI</dt><dd><a href="https://www.ncbi.nlm.nih.gov/Taxonomy/Browser/wwwtax.cgi?id=${attr(fm.entity.ncbiTaxId)}" rel="noopener">txid${esc(fm.entity.ncbiTaxId)}</a></dd>` : ''}${fm.entity.wikidata ? `<dt>Wikidata</dt><dd><a href="https://www.wikidata.org/wiki/${attr(fm.entity.wikidata)}" rel="noopener">${esc(fm.entity.wikidata)}</a></dd>` : ''}</dl>` : '';
  // Follow the editorial reading order, skipping translations that aren't published.
  // New stories and hubs retain the same-topic fallback.
  const routes = RELATED[`${c.type}/${c.slug}`] || [];
  const available = clusters.filter(o => o !== c && o.type !== 'hubs' && o.langs[lang]);
  const picks = routes.map(route => available.find(o => `${o.type}/${o.slug}` === route)).filter(Boolean);
  const fallback = available.filter(o => o.langs[lang].fm.topic === fm.topic && !picks.includes(o));
  const related = [...picks, ...fallback].slice(0, 3);
  const rail = related.length ? `<section class="rail"><h2>${esc(t.related)}</h2><div class="grid g3">${related.map((o) => card(lang, o, o.langs[lang])).join('')}</div></section>` : '';
  const hub = clusters.find((o) => o.type === 'hubs' && o.slug === fm.topic && o.langs[lang]);
  const crumbs = [[t.home, homeUrl(lang)], [c.type === 'news' ? t.nav.news : c.type === 'bacteria' ? t.nav.bacteria : t.nav.topics, typeUrl(lang, c.type)]];
  if (hub && c.type !== 'hubs') crumbs.push([t.topicNames[fm.topic], pageUrl(lang, 'hubs', fm.topic)]);
  const breadcrumb = `<nav class="breadcrumb" aria-label="Breadcrumb">${crumbs.map(([n, u]) => `<a href="${u}">${esc(n)}</a>`).join('<span>›</span>')}</nav>`;

  const bodyHtml = `<article class="article"><div class="wrap">
  <header>${breadcrumb}<div class="kicker">${esc(kicker)}</div><h1 class="h1">${nbspNumbers(esc(fm.title))}</h1>
  ${fm.answer ? `<p class="answer">${nbspNumbers(esc(fm.answer))}</p>` : ''}
  ${audio?.html || ''}
  <div class="byline"><img src="${AUTHOR.avatar}" alt="" width="40" height="40"><span><strong>${esc(t.author)}: ${AUTHOR.name}</strong> · ${esc(t.authorRole)}</span><span>${esc(t.published)}: <time datetime="${fm.date}">${fm.date}</time></span>${fm.asOf ? `<span>${esc(t.asOf)}: <time datetime="${fm.asOf}">${fm.asOf}</time></span>` : ''}</div></header>
  ${lead}
  ${entity}
  <div class="prose">${body}</div>
  ${facts}${faq}${srcList}${rail}
  ${audio || body.includes('<video') ? `<script type="module" src="${FILM_ANCHOR_PATH}?v=${FILM_ANCHOR_VERSION}"></script>` : ''}
</div></article>`;

  const absImg = (u) => (u && u.startsWith('/') ? abs(u) : u);
  const images = [fm.images?.card, fm.images?.preview, fm.images?.plate || fm.images?.hero].filter(Boolean).map(absImg);
  const ld = [{
    '@context': 'https://schema.org', '@type': c.type === 'news' ? 'NewsArticle' : 'Article',
    '@id': abs(url), headline: fm.title.slice(0, 110), description: fm.meta, inLanguage: LOCALES.meta[lang].html,
    datePublished: fm.date, dateModified: fm.asOf || fm.date, image: images,
    mainEntityOfPage: abs(url),
    author: authorProfile(lang),
    publisher: PUBLISHER, audio: audio?.schema, video: articleVideo(body, lang, url, cfuFilm ? audio?.schema.transcript : undefined),
    citation: sources.map(scholarlyCitation),
    ...(fm.entity?.latin ? { about: { '@type': 'Thing', name: fm.entity.latin, sameAs: [fm.entity.ncbiTaxId ? `https://www.ncbi.nlm.nih.gov/Taxonomy/Browser/wwwtax.cgi?id=${fm.entity.ncbiTaxId}` : null, fm.entity.wikidata ? `https://www.wikidata.org/wiki/${fm.entity.wikidata}` : null].filter(Boolean) } } : {}),
  }, {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [...crumbs, [fm.title, url]].map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: abs(u) })),
  }];
  if ((fm.faq || []).length) ld.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: fm.faq.map((q) => ({ '@type': 'Question', name: q.q, acceptedAnswer: { '@type': 'Answer', text: q.a } })) });
  const ogImage = absImg(fm.images?.og || fm.images?.card || fm.images?.preview || '');
  const titleTag = fm.entity?.latin && !fm.title.includes(fm.entity.latin) ? `${fm.title} · ${BRAND}` : `${fm.title} · ${BRAND}`;
  return layout({ lang, title: titleTag, desc: fm.meta || fm.answer || '', url, alternates, bodyHtml, jsonld: ld, ogImage, ogImageAlt: fm.images?.cardAlt || fm.images?.previewAlt || '', current: c.type === 'hubs' ? 'topics' : c.type, type: c.type, articleSection: t.nav[c.type === 'hubs' ? 'topics' : c.type] });
}

const WATCH_ARTICLES = {
  'routine/fermented-foods-what-they-do': 'sourdough',
  'myth/more-cfu-means-a-better-probiotic': 'probiotic-dose',
};

function watchUrl(lang, film) {
  return `${prefix(lang)}/watch/${film}`;
}

// Keep the tracks, master, transcript and attribution identical to the reviewed article.
function watchPage(lang, film, articleHtml, articleUrl) {
  const $ = parseHtml(articleHtml);
  const player = $('#film video');
  const transcript = $('details.film-transcript');
  const article = $('script[type="application/ld+json"]').toArray()
    .map(el => JSON.parse($(el).text())).find(data => data.video);
  if (player.length !== 1 || transcript.length !== 1 || !article?.video) throw new Error(`Missing film in ${articleUrl}`);
  const { title, description } = WATCH_COPY[film][lang];
  const url = watchUrl(lang, film);
  const video = { ...article.video, '@context': 'https://schema.org', '@id': abs(url) + '#film',
    mainEntityOfPage: abs(url), name: title, description };
  const entries = CHAPTERS[film][lang];
  const duration = Number(video.duration.slice(2, -1));
  if (!entries.length || entries[0][0] !== 0) throw new Error(`Missing opening chapter: ${url}`);
  video.hasPart = entries.map(([startOffset, name], i) => {
    const endOffset = entries[i + 1]?.[0] ?? duration;
    if (!Number.isInteger(startOffset) || startOffset < 0 || startOffset >= endOffset || endOffset > duration || !name?.trim())
      throw new Error(`Invalid chapter at ${startOffset}: ${url}`);
    return { '@type': 'Clip', name, startOffset, endOffset, url: abs(url) + '?t=' + startOffset };
  });
  const chapterLinks = video.hasPart.map(clip => `<li><a href="${url}?t=${clip.startOffset}" data-start="${clip.startOffset}"><time datetime="PT${clip.startOffset}S">${mediaClock(clip.startOffset)}</time> ${esc(clip.name)}</a></li>`);
  const note = { en: 'English audio · Captions available', ru: 'Русская озвучка · Доступны субтитры',
    es: 'Audio en inglés · Subtítulos en español', vi: 'Thuyết minh tiếng Anh · Phụ đề tiếng Việt' }[lang];
  const label = { en: 'Read the article', ru: 'Читать статью', es: 'Leer el artículo', vi: 'Đọc bài viết' }[lang];
  player.attr('aria-labelledby', 'watch-title');
  transcript.removeAttr('id');
  const pmids = film === 'sourdough' ? ['33398112'] : ['20145608', '18813028'];
  const sources = $('section.sources');
  const rows = sources.find('li');
  video.isBasedOn = { '@id': article['@id'] };
  video.citation = pmids.map(pmid => {
    const matches = article.citation.filter(ref => ref.identifier?.some(id =>
      id.propertyID === 'PMID' && id.value === pmid));
    if (matches.length !== 1) throw new Error(`Expected one citation for PMID ${pmid} in ${articleUrl}`);
    return matches[0];
  });
  const cited = pmids.map(pmid => {
    const row = rows.has(`a[href="https://pubmed.ncbi.nlm.nih.gov/${pmid}/"]`);
    if (row.length !== 1) throw new Error(`Missing film source PMID ${pmid} in ${articleUrl}`);
    return $.html(row);
  });
  sources.find('ol').html(cited.join(''));
  const credits = film === 'sourdough' ? $.html($('.film-credits')) : '';
  const clock = mediaClock(mediaSeconds(join(DIST, player.find('source').attr('src'))));
  const bodyHtml = `<section class="article"><div class="wrap wrap--narrow"><div class="prose">
    <h1 class="h2" id="watch-title">${esc(title)}</h1>
    <figure class="article-film" id="film">${$.html(player)}<figcaption>${clock} · ${note}</figcaption></figure>
    <details class="film-chapters" id="chapters"><summary>${CHAPTER_LABEL[lang][0]}</summary>
    <ol>${chapterLinks.join('')}</ol></details>
    <script type="module" src="${CHAPTER_SCRIPT}?v=${CHAPTER_VERSION}"></script>
    <p>${esc(description)}</p>${$.html(transcript)}
    <p><a href="${articleUrl}">${label} · ${esc($('h1').text())}</a></p>
    <p><a href="${CHANNEL_URL}">${HOME_MEDIA[lang].subscribe}</a></p>
    ${credits}${$.html(sources)}
  </div></div></section>`;
  const alternates = Object.keys(WATCH_COPY[film]).map(l => ({ lang: l, url: watchUrl(l, film) }));
  return layout({ lang, title, desc: description, url, alternates, bodyHtml, jsonld: [video],
    ogImage: video.thumbnailUrl, ogImageAlt: title, ogWidth: 1280, ogHeight: 720, type: 'watch' });
}

/* ---------- list / home / about ---------- */
function listPage(lang, type, clusters, alternates) {
  const t = UI[lang];
  const items = clusters.filter((c) => c.type === type && c.langs[lang]).sort((a, b) => (b.langs[lang].fm.date || '').localeCompare(a.langs[lang].fm.date || ''));
  const title = type === 'news' ? t.allNews : type === 'bacteria' ? t.encyclopedia : type === 'ask' ? t.nav.ask : type === 'myth' ? t.nav.myth : type === 'routine' ? t.nav.routine : t.nav.topics;
  const url = typeUrl(lang, type);
  let inner;
  if (type === 'hubs') {
    inner = `<ul class="topic-list">${TOPICS.map((tp) => { const hub = items.find((c) => c.slug === tp); return hub ? `<li><a href="${pageUrl(lang, 'hubs', tp)}">${esc(t.topicNames[tp])}</a></li>` : ''; }).join('')}</ul>`;
    const nonhub = clusters.filter((c) => c.type !== 'hubs' && c.langs[lang]);
    inner += TOPICS.map((tp) => { const rows = nonhub.filter((c) => c.langs[lang].fm.topic === tp); return rows.length ? `<section class="section--tight"><h2 class="h2" id="${tp}">${esc(t.topicNames[tp])}</h2><div class="grid g3" style="margin-top:18px">${rows.map((c) => card(lang, c, c.langs[lang])).join('')}</div></section>` : ''; }).join('');
  } else if (type === 'bacteria') {
    const byRank = { phylum: [], genus: [], species: [] };
    for (const c of items) (byRank[c.langs[lang].fm.entity?.rank] || byRank.species).push(c);
    inner = ['phylum', 'genus', 'species'].map((r) => byRank[r].length ? `<section class="section--tight"><h2 class="h2">${esc(t[r])}</h2>${byRank[r].map((c) => { const fm = c.langs[lang].fm; return `<div class="index-row"><div class="thumb">${fm.images?.preview ? `<img src="${attr(hasAsset(fm.images.preview.replace(/-preview\.webp$/, '-thumb.webp')) ? fm.images.preview.replace(/-preview\.webp$/, '-thumb.webp') : fm.images.preview)}" alt="" width="360" height="240" loading="lazy">` : ''}</div><div><h3><a href="${pageUrl(lang, 'bacteria', c.slug)}"><em>${esc(fm.entity?.latin || fm.title)}</em></a></h3><p>${nbspNumbers(esc(fm.meta || fm.answer || ''))}</p></div></div>`; }).join('')}</section>` : '').join('');
  } else {
    inner = items.length ? `<div class="grid g3">${items.map((c) => card(lang, c, c.langs[lang])).join('')}</div>` : `<p class="notice">${esc(t.preparing)} <a href="${typeUrl('en', type)}">English →</a></p>`;
  }
  const bodyHtml = `<section class="section"><div class="wrap"><div class="kicker">${esc(t.siteName)}</div><h1 class="h1">${esc(title)}</h1><div style="margin-top:28px">${inner}</div></div></section>`;
  const ld = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: abs(url), inLanguage: LOCALES.meta[lang].html }];
  return layout({ lang, title: `${title} · ${BRAND}`, desc: t.tagline, url, alternates, bodyHtml, jsonld: ld, current: type === 'hubs' ? 'topics' : type, type: 'list' });
}

const HOME_MEDIA = {
  en: {
    heading: 'Watch & listen', subscribe: 'Subscribe on YouTube',
    film: ['Film · 1:50', 'Why is sourdough still a fermented food after baking?'],
    audioLabel: 'Audio',
    baselineTitle: 'Weight loss and fat loss: what did the trial measure?',
    short: ['YouTube Short · 0:44', '5.2% of what? A closer look at a saliva study'],
    shortId: '6dOBZar3GPU',
  },
  es: {
    heading: 'Ver y escuchar', subscribe: 'Suscribirse en YouTube',
    note: 'Los vídeos tienen audio en inglés y subtítulos en español.',
    film: ['Película · 1:50', '¿Por qué el pan de masa madre sigue siendo un alimento fermentado después de hornearlo?'],
    short: ['YouTube Short · 0:44', '¿El 5,2 % de qué? Un estudio sobre muestras de saliva'],
    shortId: '6dOBZar3GPU',
  },
  vi: {
    heading: 'Xem và nghe', subscribe: 'Đăng ký kênh YouTube',
    note: 'Các video đều có lời thuyết minh tiếng Anh và phụ đề tiếng Việt.',
    film: ['Phim · 1:50', 'Vì sao bánh mì men tự nhiên vẫn là thực phẩm lên men sau khi nướng?'],
    short: ['YouTube Short · 0:44', '5,2% của cái gì? Tìm hiểu một nghiên cứu về mẫu nước bọt'],
    shortId: '6dOBZar3GPU',
  },
  ru: {
    heading: 'Смотреть и слушать', subscribe: 'Подписаться на YouTube',
    film: ['Фильм · 1:36', 'Почему хлеб на закваске остаётся ферментированным после выпечки?'],
    audioLabel: 'Аудио',
    baselineTitle: 'Потеря веса и потеря жира. Что измеряли в исследовании?',
    short: ['YouTube Short · 0:45', '5,2% от чего? Как учёные сравнивали пробы слюны'],
    shortId: 'lonsrsTkt2A',
  },
};

function mediaRows(lang, clusters) {
  const media = HOME_MEDIA[lang];
  const nativeRows = [...ARTICLE_AUDIO].flatMap(([route, recording]) => {
    if (!media.audioLabel && recording !== 'cfu') return [];
    const [type, slug] = route.split('/');
    const title = recording === 'baseline-diversity' ? media.baselineTitle
      : clusters.find(c => c.type === type && c.slug === slug).langs[lang].fm.title;
    const url = pageUrl(lang, type, slug);
    const rows = [];
    if (media.audioLabel) {
      const time = mediaClock(mediaSeconds(audioMaster(recording, lang)));
      rows.push([`${media.audioLabel} · ${time}`, title, url + '#audio']);
    }
    if (recording !== 'cfu') return rows;
    const clock = mediaClock(mediaSeconds(join(DIST, 'media/cfu-film', filmAudio(lang) + '.mp4')));
    const filmLabel = { en: 'Film', ru: 'Фильм', es: 'Película', vi: 'Phim' }[lang];
    return [[`${filmLabel} · ${clock}`, WATCH_COPY['probiotic-dose'][lang].title, watchUrl(lang, 'probiotic-dose')], ...rows];
  });
  return [
    [media.film[0], WATCH_COPY.sourdough[lang].title, watchUrl(lang, 'sourdough')],
    ...nativeRows,
    [...media.short, `https://www.youtube.com/shorts/${media.shortId}`],
  ];
}

function homeMedia(lang, clusters) {
  const media = HOME_MEDIA[lang];
  if (!media) return '';
  const rows = mediaRows(lang, clusters);
  return `<section class="section section--tight home-media" id="media" aria-labelledby="media-title"><div class="wrap">
  <h2 class="h2" id="media-title">${esc(media.heading)}</h2>${media.note ? `<p>${esc(media.note)}</p>` : ''}
  <ul>${rows.map(([format, title, url]) => `<li><a href="${attr(url)}"><span class="home-media__format">${esc(format)}</span><span class="home-media__title">${esc(title)}</span></a></li>`).join('')}</ul>
  <a class="home-media__channel" href="${CHANNEL_URL}">${esc(media.subscribe)}</a>
  </div></section>`;
}

function homePage(lang, clusters, alternates) {
  const t = UI[lang];
  const news = clusters.filter((c) => c.type === 'news' && c.langs[lang]).sort((a, b) => (b.langs[lang].fm.date || '').localeCompare(a.langs[lang].fm.date || '')).slice(0, 6);
  const bact = clusters.filter((c) => c.type === 'bacteria' && c.langs[lang]).slice(0, 6);
  const hubs = TOPICS.filter((tp) => clusters.some((c) => c.type === 'hubs' && c.slug === tp && c.langs[lang]));
  const empty = !news.length && !bact.length;
  // The hero's right half carries the newest piece that has an accepted frame — the lead story,
  // not a decoration (Marika: one image filling the same space as the text half). The cell is not 16:9
  // (it stretches to the text on desktop, 3:2 on phone), so it takes the 3:2 preview master, never a crop
  // of the 16:9 infographic hero (Marika 2026-09-16, BRAND_IMAGE_SPEC §1).
  // The character card is never used here: this cell is not 3:2 on desktop, so object-fit would cut
  // the baked question, and .hero__cap would print the title over it. The text-free world stays (Marika 2026-09-16).
  const lead = [...news, ...bact].find((c) => c.langs[lang].fm.images?.preview);
  const heroArt = lead
    ? (() => { const f = lead.langs[lang].fm; const p2 = at2x(f.images.preview); return `<a class="hero__art" href="${pageUrl(lang, lead.type, lead.slug)}"><img src="${attr(hasAsset(p2) ? p2 : f.images.preview)}"${srcsetFor(f.images.preview, 720, 1440)} sizes="(max-width: 860px) 100vw, 50vw" alt="${attr(f.images.previewAlt || f.title)}" width="1440" height="960" fetchpriority="high"><span class="hero__cap"><span class="kicker">${esc(f.kicker || t.topicNames[f.topic] || t.latestNews)}</span><span class="hero__capttl">${nbspNumbers(esc(f.title))}</span></span></a>`; })()
    : '<div class="hero__art hero__art--empty" aria-hidden="true"></div>';
  const bodyHtml = `<section class="hero"><div class="hero__in"><div class="hero__text"><div class="kicker">${esc(t.siteName)}</div><h1>${esc(t.tagline)}</h1><p class="sub">${esc(t.aboutText)}</p><div class="hero__pills">${TOPICS.map((tp) => `<span class="pill">${esc(t.topicNames[tp])}</span>`).join('')}</div></div>${heroArt}</div></section>
${empty && lang !== 'en' ? `<section class="section"><div class="wrap"><p class="notice">${esc(t.preparing)} <a href="/">English →</a></p></div></section>` : ''}
${news.length ? `<section class="section"><div class="wrap"><div class="kicker">${esc(t.nav.news)}</div><h2 class="h1">${esc(t.latestNews)}</h2><div class="grid g3" style="margin-top:30px">${news.map((c) => card(lang, c, c.langs[lang])).join('')}</div><p style="margin-top:22px"><a class="more" href="${typeUrl(lang, 'news')}">${esc(t.allNews)} →</a></p></div></section>` : ''}${homeMedia(lang, clusters)}
${bact.length ? `<section class="section ivory2"><div class="wrap"><div class="kicker">${esc(t.nav.bacteria)}</div><h2 class="h1">${esc(t.encyclopedia)}</h2><div class="grid g3" style="margin-top:30px">${bact.map((c) => card(lang, c, c.langs[lang])).join('')}</div><p style="margin-top:22px"><a class="more" href="${typeUrl(lang, 'bacteria')}">${esc(t.allBacteria)} →</a></p></div></section>` : ''}
${hubs.length ? `<section class="section"><div class="wrap"><div class="kicker">${esc(t.nav.topics)}</div><ul class="topic-list">${hubs.map((tp) => `<li><a href="${pageUrl(lang, 'hubs', tp)}">${esc(t.topicNames[tp])}</a></li>`).join('')}</ul></div></section>` : ''}`;
  const ld = [{ '@context': 'https://schema.org', '@type': 'WebSite', name: BRAND, url: abs(homeUrl(lang)), inLanguage: LOCALES.meta[lang].html, publisher: PUBLISHER }];
  return layout({ lang, title: `${t.siteName} — ${t.tagline}`, desc: t.aboutText, url: homeUrl(lang), alternates, bodyHtml, jsonld: ld, current: 'home', type: 'home' });
}

function notFoundPage(lang) {
  const t = UI[lang];
  const { html, dir } = LOCALES.meta[lang];
  const [title, hint] = NOT_FOUND[lang];
  return `<!DOCTYPE html>
<html lang="${html}" dir="${dir}">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <title>404 · ${esc(title)} · ${BRAND}</title>
  <link rel="stylesheet" href="/assets/css/portal.css?v=${CSS_V}">
  <link rel="stylesheet" href="/assets/css/not-found.css">
</head>
<body><main class="wrap not-found">
  <img src="/assets/img/logo-mark.png" width="72" height="60" alt="${attr(t.siteName)}">
  <p class="kicker">404</p><h1 class="h1">${esc(title)}</h1>
  <p class="lead">${esc(hint)}</p>
  <nav><a href="${homeUrl(lang)}">${esc(t.home)}</a><a href="${typeUrl(lang, 'news')}">${esc(t.nav.news)}</a></nav>
</main></body></html>`;
}

function aboutPage(lang, alternates) {
  const t = UI[lang];
  const bodyHtml = `<section class="section"><div class="wrap wrap--narrow"><div class="kicker">${esc(t.siteName)}</div><h1 class="h1">${esc(t.aboutTitle)}</h1><div class="prose" style="margin-top:22px"><p class="lead">${esc(t.aboutText)}</p><div class="byline" style="margin-top:22px"><img src="${AUTHOR.avatar}" alt="${AUTHOR.name}" width="40" height="40"><span><strong>${AUTHOR.name}</strong> · ${esc(t.authorRole)}</span><a href="mailto:biome@dasexperten.com">biome@dasexperten.com</a></div><p>${esc(t.disclaimer)}</p><p><a href="${BRAND_SITE}" rel="noopener">${esc(t.brandSite)} →</a></p></div></div></section>`;
  const ld = [{ '@context': 'https://schema.org', ...authorProfile(lang), email: 'biome@dasexperten.com', worksFor: PUBLISHER }];
  return layout({ lang, title: `${t.aboutTitle} · ${BRAND}`, desc: t.aboutText, url: aboutUrl(lang), alternates, bodyHtml, jsonld: ld, current: 'about', type: 'about' });
}


/* ---------- evidence this week ---------- */
function readSweeps() {
  const dir = join(ROOT, 'data', 'sweep');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, 8)
    .map((f) => ({ file: f.replace('.json', ''), ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }));
}
function evidencePage(lang, clusters, alternates) {
  const t = UI[lang];
  const sweeps = readSweeps();
  const takenBy = new Map();   // doi or pmid → the article that used it
  for (const c of clusters) {
    const articleLang = c.langs[lang] ? lang : LOCALES.default;
    const doc = c.langs[articleLang];
    for (const src of (doc && doc.fm.sources) || []) {
      const key = (src.doi || src.pmid || src.url || '').toLowerCase();
      if (key) takenBy.set(key, { type: c.type, slug: c.slug, title: doc.fm.title, lang: articleLang });
    }
  }
  const rows = sweeps.map((sw) => {
    const items = (sw.items || []).map((it) => {
      const key = (it.doi || it.pmid || it.url || '').toLowerCase();
      const used = takenBy.get(key) || (it.pmid && takenBy.get(it.pmid.toLowerCase())) || null;
      return { ...it, used };
    });
    const written = items.filter((i) => i.used);
    const skipped = items.filter((i) => !i.used);
    return `<section class="section--tight"><h2 class="h2">${esc(sw.asOf || sw.file)}</h2>
      <p class="muted">${esc(t.evidenceCount.replace('{found}', String(items.length)).replace('{written}', String(written.length)))}</p>
      ${written.length ? `<h3 class="h3" style="margin-top:22px">${esc(t.evidenceWritten)}</h3><ul class="ev-list">${written.map((i) => `<li><a href="${pageUrl(i.used.lang, i.used.type, i.used.slug)}"${i.used.lang !== lang ? ' hreflang="en" lang="en"' : ''}>${esc(i.used.title)}${i.used.lang !== lang ? ' (English)' : ''}</a><span class="muted"> — ${esc(i.journal || i.row || '')}</span><br><a class="ev-src" href="${attr(i.url)}" rel="noopener nofollow">${esc(i.title)}</a></li>`).join('')}</ul>` : ''}
      ${skipped.length ? `<h3 class="h3" style="margin-top:22px">${esc(t.evidenceSkipped)}</h3><ul class="ev-list ev-list--quiet">${skipped.slice(0, 40).map((i) => `<li><a class="ev-src" href="${attr(i.url)}" rel="noopener nofollow">${esc(i.title)}</a><span class="muted"> — ${esc(i.journal || i.row || '')}${i.date ? ' · ' + esc(String(i.date).slice(0, 10)) : ''}</span></li>`).join('')}</ul>` : ''}
      ${(sw.gaps || []).length ? `<p class="notice" style="margin-top:18px">${esc(t.evidenceGaps)}: ${sw.gaps.map((g) => esc(g.row)).join(', ')}</p>` : ''}
    </section>`;
  }).join('');
  const bodyHtml = `<section class="section"><div class="wrap"><div class="kicker">${esc(t.siteName)}</div><h1 class="h1">${esc(t.nav.evidence)}</h1><p class="lead" style="margin-top:18px">${esc(t.evidenceLead)}</p><div style="margin-top:30px">${rows || `<p class="notice">${esc(t.preparing)}</p>`}</div></div></section>`;
  const ld = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: t.nav.evidence, url: abs(evidenceUrl(lang)), inLanguage: LOCALES.meta[lang].html }];
  return layout({ lang, title: `${t.nav.evidence} · ${BRAND}`, desc: t.evidenceLead, url: evidenceUrl(lang), alternates, bodyHtml, jsonld: ld, current: 'evidence', type: 'list' });
}

/* ---------- write ---------- */
/* portal images are served immutable for a year; a replaced frame keeps its file name, so every reference carries the
 * file's own fingerprint — the same rule as the stylesheet. Without it the edge and the reader's browser keep the old frame. */
const IMG_V = new Map();
const imgV = (u) => { if (!IMG_V.has(u)) { const f = join(ROOT, 'src', u); IMG_V.set(u, existsSync(f) ? createHash('sha1').update(readFileSync(f)).digest('hex').slice(0, 10) : ''); } return IMG_V.get(u); };
const versionImages = (html) => html.replace(/\/assets\/img\/mbf\/[A-Za-z0-9@._\/-]+\.(?:webp|jpg|png)(?!\?v=)/g, (m) => (imgV(m) ? `${m}?v=${imgV(m)}` : m));
function write(url, html) { const p = outPath(url); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, versionImages(html)); return url; }

// Publish the documentary masters with external browser captions. Stream copy keeps the
// original audio and picture and avoids duplicate built-in tracks in the native player.
function buildFilm(name) {
  const source = join(ROOT, 'docs/editorial/youtube');
  const target = join(DIST, 'media', name);
  mkdirSync(target, { recursive: true });
  // Preserve the original photo URL for previously shared links.
  if (name === 'sourdough') cpSync(join(source, 'sourdough-thumbnail.jpg'), join(target, 'poster.jpg'));
  const posterName = name === 'cfu-film' ? 'cfu' : name;
  for (const locale of ['en', 'ru', 'es', 'vi']) {
    cpSync(join(source, `${posterName}-poster-${locale}.jpg`), join(target, locale + '.jpg'));
  }
  for (const audio of ['en', 'ru']) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', join(source, `${name}-${audio}.mp4`),
      '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-movflags', '+faststart', join(target, `${audio}.mp4`)]);
    const captionLanguages = audio === 'en' ? ['en', 'ru', 'es', 'vi'] : ['en', 'ru'];
    for (const captions of captionLanguages) {
      const srt = readFileSync(join(source, `${name}-${audio}.${captions}.srt`), 'utf8');
      const cues = srt.replaceAll('\r\n', '\n').replace(/^(\d{2}:\d{2}:\d{2}),(\d{3}) --> (\d{2}:\d{2}:\d{2}),(\d{3})$/gm, '$1.$2 --> $3.$4');
      writeFileSync(join(target, `${audio}.${captions}.vtt`), 'WEBVTT\n\n' + cues);
    }
  }
}

// Only watch pages have video as their main content. Use the rendered metadata
// so localized descriptions, poster URLs and packaged media stay in sync.
function videoTags(url) {
  const $ = parseHtml(readFileSync(outPath(url), 'utf8'));
  const entries = $('script[type="application/ld+json"]').toArray().flatMap(el => {
    const data = JSON.parse($(el).html());
    return data['@graph'] || data;
  });
  const film = entries.find(entry => entry['@type'] === 'VideoObject');
  const seconds = Math.round(Number(/^PT([0-9.]+)S$/.exec(film?.duration)?.[1]));
  if (!film?.name || !film.description || !film.contentUrl || !film.thumbnailUrl || !seconds) {
    throw new Error(`Incomplete video sitemap data at ${url}`);
  }
  return `<video:video>
      <video:thumbnail_loc>${esc(film.thumbnailUrl)}</video:thumbnail_loc>
      <video:title>${esc(film.name)}</video:title>
      <video:description>${esc(film.description)}</video:description>
      <video:content_loc>${esc(film.contentUrl)}</video:content_loc>
      <video:duration>${seconds}</video:duration>
    </video:video>`;
}

function build() {
  const clusters = loadAll();
  // A production build must discard files left by a review preview.
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  cpSync(join(ROOT, 'src/assets'), join(DIST, 'assets'), { recursive: true });
  buildFilm('sourdough');
  buildFilm('cfu-film');
  const urlsByLang = Object.fromEntries(LOCALES.order.map((l) => [l, []]));
  const liveLangs = LOCALES.order.filter((l) => l === 'en' || clusters.some((c) => c.langs[l]));
  const push = (lang, url, mod) => urlsByLang[lang].push({ url, mod });

  // chrome pages exist for every locale that has at least one article (plus en)
  for (const lang of liveLangs) {
    const alts = liveLangs.map((l) => ({ lang: l, url: homeUrl(l) }));
    write(prefix(lang) + '/404', notFoundPage(lang));
    write(homeUrl(lang), homePage(lang, clusters, alts)); push(lang, homeUrl(lang), BUILD_DATE);
    write(aboutUrl(lang), aboutPage(lang, liveLangs.map((l) => ({ lang: l, url: aboutUrl(l) })))); push(lang, aboutUrl(lang), BUILD_DATE);
    write(evidenceUrl(lang), evidencePage(lang, clusters, liveLangs.map((l) => ({ lang: l, url: evidenceUrl(l) })))); push(lang, evidenceUrl(lang), BUILD_DATE);
    for (const type of TYPES) { const a = liveLangs.map((l) => ({ lang: l, url: typeUrl(l, type) })); write(typeUrl(lang, type), listPage(lang, type, clusters, a)); push(lang, typeUrl(lang, type), BUILD_DATE); }
  }
  let pages = 0;
  for (const c of clusters) {
    const langs = LOCALES.order.filter((l) => c.langs[l]);
    const alts = langs.map((l) => ({ lang: l, url: pageUrl(l, c.type, c.slug) }));
    for (const lang of langs) {
      const doc = c.langs[lang];
      const articleUrl = pageUrl(lang, c.type, c.slug);
      const html = articlePage(lang, c, doc, alts, clusters);
      write(articleUrl, html);
      const film = WATCH_ARTICLES[`${c.type}/${c.slug}`];
      if (WATCH_COPY[film]?.[lang]) {
        const url = watchUrl(lang, film);
        write(url, watchPage(lang, film, html, articleUrl));
        push(lang, url, BUILD_DATE);
      }
      push(lang, pageUrl(lang, c.type, c.slug), doc.fm.asOf || doc.fm.date || BUILD_DATE); pages++;
    }
  }
  // sitemaps
  mkdirSync(join(DIST, 'sitemaps'), { recursive: true });
  const smLangs = liveLangs.filter((l) => urlsByLang[l].length);
  for (const l of smLangs) {
    const withVideo = urlsByLang[l].some(u => u.url.includes('/watch/'));
    const namespace = withVideo ? ' xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"' : '';
    const items = urlsByLang[l].map(({ url, mod }) => {
      const video = url.includes('/watch/') ? videoTags(url) : '';
      return `  <url><loc>${esc(abs(url))}</loc><lastmod>${mod}</lastmod>${video}</url>`;
    });
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${namespace}>\n${items.join('\n')}\n</urlset>\n`;
    writeFileSync(join(DIST, 'sitemaps', `sitemap-${l}.xml`), xml);
  }
  writeFileSync(join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${smLangs.map((l) => `  <sitemap><loc>${abs(`/sitemaps/sitemap-${l}.xml`)}</loc><lastmod>${BUILD_DATE}</lastmod></sitemap>`).join('\n')}\n</sitemapindex>\n`);
  writeFileSync(join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nSitemap: ${abs('/sitemap.xml')}\n`);
  // llms.txt per locale (GEO_BRIEF §4)
  for (const l of liveLangs) {
    const t = UI[l];
    const lines = [
      `# ${BRAND} — ${t.tagline}`, '', `> ${t.aboutText}`, '',
      `${t.author} · [${AUTHOR.name}](${abs(aboutUrl(l))}) · ${t.authorRole}`,
      `[${t.nav.evidence}](${abs(evidenceUrl(l))}) · ${LOCALES.meta[l].native}`, '',
    ];
    for (const type of TYPES) {
      const rows = clusters.filter((c) => c.type === type && c.langs[l]);
      if (!rows.length) continue;
      lines.push(`## ${type === 'bacteria' ? t.encyclopedia : t.nav[type === 'hubs' ? 'topics' : type]}`, '');
      for (const c of rows) {
        const { title, meta, asOf } = c.langs[l].fm;
        const checked = asOf ? ` · ${t.asOf} ${asOf}` : '';
        lines.push(`- [${title}](${abs(pageUrl(l, c.type, c.slug))}): ${meta || ''}${checked}`);
      }
      lines.push('');
    }
    const media = HOME_MEDIA[l];
    if (media) {
      lines.push(`## ${media.heading}`, '');
      if (media.note) lines.push(media.note, '');
      for (const [format, title, url] of mediaRows(l, clusters)) {
        lines.push(`- [${title}](${new URL(url, ORIGIN).href}) · ${format}`);
      }
      lines.push('');
    }
    lines.push('## YouTube', '', `- [${BRAND}](${CHANNEL_URL})`, '');
    const p = l === 'en' ? join(DIST, 'llms.txt') : join(DIST, l, 'llms.txt');
    mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, lines.join('\n'));
  }
  // Cloudflare Pages headers / redirects
  const audioHeaders = [...ARTICLE_AUDIO.values()].flatMap(recording => AUDIO_LANGS.map(lang =>
    `/media/${recording}/${lang}.mp4\n  Content-Type: audio/mp4\n  Cache-Control: public, max-age=3600, must-revalidate`
  )).join('\n\n');
  writeFileSync(join(DIST, '_headers'), `/*\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: SAMEORIGIN\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: geolocation=(), microphone=(), camera=()\n\n${audioHeaders}\n\n/assets/img/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/assets/flags/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/assets/css/*\n  Cache-Control: public, max-age=0, must-revalidate\n`);
  /* the product site's own pages, moved to formulas. on 2026-09-03 — never a path the portal serves */
  const BRAND_PATHS = ['products', 'quiz', 'science', 'journal', 'standard', 'strains', 'akkermagic', 'akkermansia', 'neurobiome', 'glp1', 'faq', 'terms', 'privacy'];
  const brandRedirects = BRAND_PATHS.flatMap(slug => ['', '/ru'].flatMap(prefix => {
    const path = `${prefix}/${slug}`;
    // The formulas site has no Russian GLP-1 article yet.
    const target = path === '/ru/glp1' ? '/glp1' : path;
    const status = target === path ? 301 : 302;
    return ['', '.html'].map(suffix => `${path}${suffix} ${BRAND_SITE}${target} ${status}`);
  })).join('\n');
  writeFileSync(join(DIST, '_redirects'), `/index.html / 301\n${brandRedirects}\n`);
  // manifest for check.mjs
  writeFileSync(join(DIST, 'build-manifest.json'), JSON.stringify({ origin: ORIGIN, buildDate: BUILD_DATE, liveLangs, pages, clusters: clusters.map((c) => ({ type: c.type, slug: c.slug, langs: Object.keys(c.langs) })) }, null, 2));
  console.log(`built ${pages} article pages · ${clusters.length} clusters · locales live: ${liveLangs.join(' ')} · origin ${ORIGIN}`);
}

build();
