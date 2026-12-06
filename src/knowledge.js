'use strict';
// Lightweight BM25 retrieval over the site's knowledge text. No external service needed,
// works for any language (unicode word tokens), cached per site/version.

const cache = new Map(); // siteId -> { version, index }

function tokenize(text) {
  return (String(text).toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [])
    .filter((t) => t.length > 1)
    // crude stemming so "xidmətlər" ≈ "xidmət", "prices" ≈ "price"
    .map((t) => (t.length > 5 ? t.slice(0, Math.max(5, t.length - 3)) : t));
}

function chunk(text, size = 900, overlap = 150) {
  const paragraphs = String(text).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let cur = '';
  for (const p of paragraphs) {
    if ((cur + '\n\n' + p).length <= size) {
      cur = cur ? cur + '\n\n' + p : p;
      continue;
    }
    if (cur) chunks.push(cur);
    if (p.length <= size) { cur = p; continue; }
    for (let i = 0; i < p.length; i += size - overlap) chunks.push(p.slice(i, i + size));
    cur = '';
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function buildIndex(text) {
  const docs = chunk(text).map((content) => {
    const toks = tokenize(content);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    return { content, tf, len: toks.length };
  });
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avgdl = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1);
  return { docs, df, avgdl };
}

function getIndex(siteId, version, text) {
  const c = cache.get(siteId);
  if (c && c.version === version) return c.index;
  const index = buildIndex(text);
  cache.set(siteId, { version, index });
  return index;
}

function search(index, query, k = 4) {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !index.docs.length) return [];
  const N = index.docs.length;
  const k1 = 1.4, b = 0.75;
  const scored = index.docs.map((d) => {
    let score = 0;
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      const n = index.df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.len / (index.avgdl || 1)))));
    }
    return { content: d.content, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b2) => b2.score - a.score).slice(0, k);
}

function invalidate(siteId) {
  cache.delete(siteId);
}

module.exports = { tokenize, chunk, buildIndex, getIndex, search, invalidate };
