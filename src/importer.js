'use strict';
// Import a public website into the knowledge base: fetch a page (optionally a few pages of the same site),
// strip the HTML to plain text. Every hop goes through the SSRF-safe fetcher and is re-validated.
const { assertPublicHttpsUrl, safeFetch } = require('./security');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_CHARS = 400_000;
const SKIP_PATH = /(login|logout|signin|signup|register|anmelden|cart|warenkorb|basket|checkout|kasse|account|konto|cabinet|wp-admin|wp-json|feed)/i;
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
async function fetchPage(rawUrl, timeoutMs = 10_000, { xml = false } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await fetchPageInner(rawUrl, signal, xml);
  } catch (e) {
    if (signal.aborted) throw new Error('Vaxt bitdi (timeout)');
    throw e;
  }
}

async function fetchPageInner(rawUrl, signal, xml) {
  let url = rawUrl;
  for (let hop = 0; hop < 5; hop++) {
    const u = await assertPublicHttpsUrl(url, 'Sayt ünvanı');
    const res = await safeFetch(u.href, {
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'SecureChatbot-Importer/1.0 (+knowledge import)', accept: xml ? 'application/xml,text/xml,text/plain;q=0.9' : 'text/html,text/plain;q=0.9' },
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
    if (xml) {
      if (!/xml|text\/plain/i.test(type)) { await res.body?.cancel().catch(() => {}); throw new Error('XML deyil'); }
      return { url: u.href, html: await readCapped(res), isHtml: false };
    }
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

// Cloudflare "email obfuscation": the address is hex-encoded (first byte = XOR key) and decoded by JS in the
// browser; without it the page only says "[email protected]". Decode it back to the plain address.
function cfDecode(hex) {
  if (!/^(?:[0-9a-f]{2}){2,128}$/i.test(hex)) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  try { out = decodeURIComponent(escape(out)); } catch { /* keep as is */ }
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(out) ? out : '';
}
function decodeCfEmails(html) {
  return html
    .replace(/<(span|a)\b[^>]*\bdata-cfemail\s*=\s*["']([0-9a-fA-F]+)["'][^>]*>[\s\S]*?<\/\1\s*>/gi, (m, tag, hex) => cfDecode(hex) || m)
    .replace(/<a\b[^>]*\bhref\s*=\s*["'][^"']*\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi,
      (m, hex, inner) => (/email|protected|\[/i.test(inner.replace(/<[^>]+>/g, '')) || !inner.replace(/<[^>]+>/g, '').trim() ? (cfDecode(hex) || m) : `${inner} ${cfDecode(hex)}`));
}

function htmlToText(html, seen = new Set()) {
  html = decodeCfEmails(html);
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
      if (SKIP_PATH.test(u.pathname)) continue;
      out.add(u.href);
    } catch { /* ignore bad href */ }
  }
  return [...out];
}

const MAX_SITEMAPS = 10;
const LOC_RE = /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi;

/** Page URLs from the site's sitemap(s): robots.txt "Sitemap:" lines, then /sitemap.xml, /sitemap_index.xml. */
async function sitemapUrls(origin, deadline) {
  const left = () => Math.max(1000, Math.min(8000, deadline - Date.now()));
  const candidates = [];
  const robots = await fetchPage(origin + '/robots.txt', left(), { xml: true }).catch(() => null);
  if (robots) for (const m of robots.html.matchAll(/^\s*sitemap:\s*(\S+)/gim)) candidates.push(m[1]);
  candidates.push(origin + '/sitemap.xml', origin + '/sitemap_index.xml');
  const host = new URL(origin).host;
  const queue = [...new Set(candidates)];
  const seenMaps = new Set();
  const pages = new Set();
  while (queue.length && seenMaps.size < MAX_SITEMAPS && Date.now() < deadline - 2000) {
    const sm = queue.shift();
    if (seenMaps.has(sm)) continue;
    seenMaps.add(sm);
    let body;
    try {
      const u = new URL(sm);
      if (u.host !== host || /\.gz$/i.test(u.pathname)) continue;
      body = (await fetchPage(u.href, left(), { xml: true })).html;
    } catch { continue; }
    const isIndex = /<sitemapindex\b/i.test(body);
    for (const m of body.matchAll(LOC_RE)) {
      try {
        const u = new URL(decodeEntities(m[1]));
        if (u.protocol !== 'https:' || u.host !== host) continue;
        u.hash = '';
        if (isIndex) queue.push(u.href);
        else if (!SKIP_EXT.test(u.pathname) && !SKIP_PATH.test(u.pathname)) pages.add(u.href);
      } catch { /* bad loc */ }
    }
    if (pages.size >= 2000) break;
  }
  return [...pages];
}

// Same section of the site as the start URL: https://x.com/de → only /de/...; https://x.com/ → everything.
function inSection(url, start) {
  const prefix = new URL(start).pathname.replace(/\/+$/, '');
  if (!prefix) return true;
  const p = new URL(url).pathname;
  return p === prefix || p.startsWith(prefix + '/');
}

/**
 * Import one page, or up to maxPages pages of the same site within the deadline.
 * With maxPages > 1 the page list comes from the sitemap (start URL first, then the same section);
 * without a sitemap it falls back to following links (breadth-first). Pages load in parallel.
 * Lines repeated on many pages (menus, footers, cookie banners) are kept only once.
 * Returns { pages: [{ url, title, chars }], text, errors, source: 'page'|'sitemap'|'links' }.
 */
async function importSite(startUrl, { maxPages = 1, deadlineMs = 40_000, concurrency = 6, useSitemap = true } = {}) {
  const started = Date.now();
  const deadline = started + deadlineMs;
  const start = (await assertPublicHttpsUrl(startUrl, 'Sayt ünvanı')).href;
  let source = maxPages > 1 ? 'links' : 'page';
  const queue = [start];
  if (maxPages > 1 && useSitemap) {
    const all = await sitemapUrls(new URL(start).origin, started + Math.min(15_000, deadlineMs / 3)).catch(() => []);
    const section = all.filter((u) => inSection(u, start));
    if (section.length) {
      source = 'sitemap';
      // shorter paths first: overview pages before deep ones
      section.sort((a, b) => new URL(a).pathname.split('/').length - new URL(b).pathname.split('/').length || a.localeCompare(b));
      for (const u of section) if (u !== start) queue.push(u);
    }
  }
  const visited = new Set();
  const results = []; // keep discovery order
  const errors = [];
  let total = 0, okCount = 0, firstError = null;

  async function one(url, order) {
    try {
      const page = await fetchPage(url, Math.min(10_000, Math.max(2000, deadline - Date.now())));
      visited.add(page.url);
      if (page.isHtml && source === 'links' && maxPages > 1) {
        for (const l of sameSiteLinks(page.html, page.url)) if (!visited.has(l) && inSection(l, start)) queue.push(l);
      }
      results.push({ order, page });
    } catch (e) {
      if (order === 0) firstError = e;
      errors.push(`${url}: ${e.message}`);
    }
  }

  let order = 0;
  const running = new Set();
  while ((queue.length || running.size) && Date.now() < deadline - 1500) {
    while (queue.length && running.size < concurrency && order < maxPages) {
      const url = queue.shift();
      if (visited.has(url)) continue;
      visited.add(url);
      const p = one(url, order++).finally(() => running.delete(p));
      running.add(p);
    }
    if (!running.size) break;
    await Promise.race(running);
  }
  if (running.size) await Promise.race([Promise.allSettled(running), new Promise((r) => setTimeout(r, 1500))]);

  results.sort((a, b) => a.order - b.order);
  // Boilerplate = a short line found on at least half of the pages (menus, footers, cookie banners): keep it
  // only once. Lines on fewer pages (e.g. a tour description repeated under "similar tours") stay everywhere.
  const texts = results.map(({ page }) => ({ page, ...(page.isHtml ? htmlToText(page.html) : { title: '', text: page.html.trim() }) }));
  const freq = new Map();
  for (const t of texts) for (const l of new Set(t.text.split('\n'))) if (l && l.length < 200) freq.set(l, (freq.get(l) || 0) + 1);
  const minFreq = Math.max(3, Math.ceil(texts.length / 2));
  const keptOnce = new Set();
  const parts = [];
  const pages = [];
  for (const { page, title, text: raw } of texts) {
    if (total >= MAX_TOTAL_CHARS) break;
    const text = raw.split('\n').filter((l) => {
      if (!l || (freq.get(l) || 0) < minFreq) return true;
      if (keptOnce.has(l)) return false;
      keptOnce.add(l); return true;
    }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length < 40) continue;
    const chunk = `## ${title || page.url}\nMənbə: ${page.url}\n\n${text}`.slice(0, MAX_TOTAL_CHARS - total);
    parts.push(chunk);
    total += chunk.length;
    pages.push({ url: page.url, title, chars: text.length });
    okCount++;
  }
  if (!okCount && firstError) throw firstError;
  return { pages, text: parts.join('\n\n'), errors: errors.slice(0, 20), source };
}

module.exports = { cfDecode, importSite, htmlToText, sameSiteLinks, fetchPage, sitemapUrls, inSection };
