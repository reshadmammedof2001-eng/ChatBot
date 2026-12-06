'use strict';
// Import a public website into the knowledge base: fetch a page (optionally a few pages of the same site),
// strip the HTML to plain text. Every hop goes through the SSRF-safe fetcher and is re-validated.
const { assertPublicHttpsUrl, safeFetch } = require('./security');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_CHARS = 200_000;
const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|rar|7z|mp[34]|avi|mov|webm|docx?|xlsx?|pptx?|css|js|json|xml|woff2?|ttf)(\?|$)/i;

async function readCapped(res) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// One AbortSignal covers the whole page: connect, headers, redirects AND the body read,
// so a slow server cannot keep the request (and the serverless function) open past the deadline.
async function fetchPage(rawUrl, timeoutMs = 10_000) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await fetchPageInner(rawUrl, signal);
  } catch (e) {
    if (signal.aborted) throw new Error('Vaxt bitdi (timeout)');
    throw e;
  }
}

async function fetchPageInner(rawUrl, signal) {
  let url = rawUrl;
  for (let hop = 0; hop < 5; hop++) {
    const u = await assertPublicHttpsUrl(url, 'Sayt ünvanı');
    const res = await safeFetch(u.href, {
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'SecureChatbot-Importer/1.0 (+knowledge import)', accept: 'text/html,text/plain;q=0.9' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) throw new Error(`Yönləndirmə ünvanı yoxdur (HTTP ${res.status})`);
      url = new URL(loc, u).href;
      continue;
    }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`Səhifə açılmadı (HTTP ${res.status})`); }
    const type = String(res.headers.get('content-type') || '');
    if (!/text\/html|application\/xhtml|text\/plain/i.test(type)) {
      await res.body?.cancel().catch(() => {});
      throw new Error('Bu ünvan HTML/mətn səhifəsi deyil');
    }
    return { url: u.href, html: await readCapped(res), isHtml: !/text\/plain/i.test(type) };
  }
  throw new Error('Çox yönləndirmə');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', euro: '€' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function htmlToText(html) {
  const title = decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '').replace(/\s+/g, ' ').trim();
  let s = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|nav|form|select)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/i, ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|main|aside|h[1-6]|li|tr|table|ul|ol|dl|dt|dd|blockquote|pre|address)\s*>/gi, '\n\n')
    .replace(/<(td|th)\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  const seen = new Set();
  const lines = [];
  for (const raw of s.split('\n')) {
    const line = raw.replace(/[ \t ]+/g, ' ').replace(/^\s*\|\s*/, '').trim();
    if (!line) { if (lines.length && lines[lines.length - 1] !== '') lines.push(''); continue; }
    if (line.length < 2 || line === '-') continue;
    const key = line.toLowerCase();
    if (seen.has(key) && line.length < 200) continue; // repeated menus / footers
    seen.add(key);
    lines.push(line);
  }
  return { title, text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

function sameSiteLinks(html, base) {
  const out = new Set();
  const b = new URL(base);
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"'#]+)/gi;
  let m;
  while ((m = re.exec(html)) && out.size < 200) {
    try {
      const u = new URL(decodeEntities(m[1].trim()), b);
      if (u.protocol !== 'https:' || u.host !== b.host || SKIP_EXT.test(u.pathname)) continue;
      u.hash = '';
      if (/(login|logout|signin|signup|register|cart|checkout|account|wp-admin|wp-json|feed)/i.test(u.pathname)) continue;
      out.add(u.href);
    } catch { /* ignore bad href */ }
  }
  return [...out];
}

/**
 * Import one page, or crawl up to maxPages pages of the same site (breadth-first) within the deadline.
 * Returns { pages: [{ url, title, chars }], text, errors }.
 */
async function importSite(startUrl, { maxPages = 1, deadlineMs = 40_000 } = {}) {
  const started = Date.now();
  const queue = [startUrl];
  const visited = new Set();
  const pages = [];
  const errors = [];
  let total = 0;
  const parts = [];
  while (queue.length && pages.length < maxPages && Date.now() - started < deadlineMs && total < MAX_TOTAL_CHARS) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);
    try {
      const page = await fetchPage(url, Math.min(10_000, Math.max(2000, deadlineMs - (Date.now() - started))));
      visited.add(page.url);
      const { title, text } = page.isHtml ? htmlToText(page.html) : { title: '', text: page.html.trim() };
      if (text.length >= 40) {
        const chunk = `## ${title || page.url}\nMənbə: ${page.url}\n\n${text}`.slice(0, MAX_TOTAL_CHARS - total);
        parts.push(chunk);
        total += chunk.length;
        pages.push({ url: page.url, title, chars: text.length });
      }
      if (maxPages > 1 && page.isHtml) for (const l of sameSiteLinks(page.html, page.url)) if (!visited.has(l)) queue.push(l);
    } catch (e) {
      if (!pages.length && visited.size === 1) throw e; // the first page itself failed: report it
      errors.push(`${url}: ${e.message}`);
    }
  }
  return { pages, text: parts.join('\n\n'), errors: errors.slice(0, 10) };
}

module.exports = { importSite, htmlToText, sameSiteLinks, fetchPage };
