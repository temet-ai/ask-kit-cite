// Passages of a source, and the ones most likely to bear on a claim. A cited line range is taken as
// it is; the rest of the source is cut into passages under their headings (prose) or into windows
// of lines (code) and ranked against the claim's words (BM25, with numbers and code names counting
// for more, since a claim stands or falls on them).

const STOP = new Set(
  "a an and are as at be been being but by can could did do does each for from had has have how if in into is it its may might more most must no not of on once one only or other our out over own per same should since so some such than that the their them then there these they this those through to too under until up very was we were what when where which while who why will with would you your also any both every via".split(" "),
);

const PASSAGE_CHARS = 1400;
const CODE_WINDOW = 40;
const CODE_STEP = 30;

/** Words of a text: code spans whole, numbers with their unit sign, everything lowercased; stop words dropped. */
export function words(text) {
  const out = [];
  const s = String(text);
  for (const m of s.matchAll(/`([^`]+)`/g)) out.push(m[1].toLowerCase());
  for (const m of s.replace(/`[^`]*`/g, " ").toLowerCase().matchAll(/\$?\d[\d,]*(?:\.\d+)?%?|[a-z][a-z0-9_]*(?:[-./:][a-z0-9_]+)*/g)) {
    const w = m[0].replace(/,/g, "");
    if (!STOP.has(w) && w.length > 1) out.push(w);
  }
  return out;
}

/** Each word and its parts ("aws-foundation" also gives "aws", "foundation"), for matching code and prose alike. */
function terms(text) {
  const ws = words(text);
  const out = [];
  for (const w of ws) {
    out.push(w);
    if (/[-./:_]/.test(w)) for (const p of w.split(/[-./:_]+/)) if (p.length > 1 && !STOP.has(p)) out.push(p);
  }
  return out;
}

const weightOf = (t) => (/^\$?\d/.test(t) ? 2.5 : /[-./:_]/.test(t) ? 1.8 : 1);

const squash = (t) => String(t).toLowerCase().replace(/[`*_]/g, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");

/** The quoted phrases of a claim ("..." or “...”), two words or longer. */
export function quotes(claim) {
  return [...String(claim).matchAll(/["“]([^"”]{8,})["”]/g)].map((m) => squash(m[1]).replace(/^[\s.,;:]+|[\s.,;:]+$/g, "")).filter((q) => q.split(" ").length >= 2);
}

const bare = (t) => String(t).toLowerCase().replace(/`/g, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, "");

/** The exact strings of a claim that a passage backing it is likely to hold: its quoted phrases and its code spans. */
export function exactSpans(claim) {
  const code = [...String(claim).matchAll(/`([^`]{3,})`/g)].map((m) => bare(m[1]));
  return [...new Set([...quotes(claim).map(bare), ...code])].filter((s) => s.length >= 3);
}

/** Whether a passage holds an exact string, spacing ignored. */
export const holds = (span, text) => bare(text).includes(span);

/** How much of a quote a passage holds: 1 for all of it, else the longest run of its words in order, as a share. */
function quoteHit(q, text) {
  if (text.includes(q)) return 1;
  const ws = q.split(" ");
  let best = 0;
  for (let i = 0; i < ws.length; i++) {
    for (let j = ws.length; j > i + best; j--) {
      if (text.includes(ws.slice(i, j).join(" "))) {
        best = j - i;
        break;
      }
    }
  }
  return best >= Math.min(4, ws.length) ? best / ws.length : 0;
}

/** Rank passages by how well they match the claim: BM25 over terms, rare and exact terms counting more; a passage holding a quoted phrase of the claim comes first. */
export function rank(claim, passages) {
  const qs = quotes(claim);
  const ranked = bm25(claim, passages);
  if (!qs.length) return ranked;
  return ranked.map((p) => {
    const t = squash(`${p.under ?? ""}\n${p.text}`);
    const hit = qs.reduce((n, q) => n + quoteHit(q, t), 0);
    return hit ? { ...p, score: Math.round((p.score + 20 * hit) * 100) / 100, quoted: true } : p;
  });
}

function bm25(claim, passages) {
  const q = [...new Set(terms(claim))];
  if (!q.length || !passages.length) return passages.map((p) => ({ ...p, score: 0 }));
  const docs = passages.map((p) => terms(`${p.under ? p.under.split(" > ").pop() : ""}\n${p.text}`));
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.2;
  const b = 0.6;
  return passages.map((p, i) => {
    const d = docs[i];
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const t of q) {
      const f = tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      score += weightOf(t) * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg)));
    }
    return { ...p, score: Math.round(score * 100) / 100 };
  });
}

/** Cut text longer than max into pieces at sentence or line ends. */
function cut(text, max) {
  if (text.length <= max) return [text];
  const out = [];
  let rest = text;
  while (rest.length > max) {
    let at = Math.max(rest.lastIndexOf(". ", max), rest.lastIndexOf("\n", max));
    if (at < max / 3) at = max;
    out.push(rest.slice(0, at + 1).trim());
    rest = rest.slice(at + 1);
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

/** Markdown or plain prose as passages: blocks under their heading trail, joined up to PASSAGE_CHARS. */
export function prosePassages(text, { max = PASSAGE_CHARS } = {}) {
  const lines = String(text).split("\n");
  const out = [];
  const trail = [];
  let buf = [];
  let from = 1;
  let fence = false;
  const flush = () => {
    while (buf.length && !buf.at(-1).trim()) buf.pop();
    const t = buf.join("\n").trim();
    const to = from + buf.length - 1;
    if (t) for (const piece of cut(t, max)) out.push({ from, to, under: trail.filter(Boolean).join(" > "), text: piece });
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = !fence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (h) {
      flush();
      trail.length = h[1].length - 1;
      trail[h[1].length - 1] = h[2].replace(/[*`_]/g, "");
      from = i + 2;
      continue;
    }
    const blank = !l.trim();
    const size = buf.join("\n").length;
    if (blank && !fence && size >= max / 2) {
      flush();
      from = i + 2;
      continue;
    }
    if (size + l.length > max && size > 0 && !fence) {
      flush();
      from = i + 1;
    }
    if (!buf.length && blank) {
      from = i + 2;
      continue;
    }
    buf.push(l);
  }
  flush();
  return out;
}

/** Code or any line-oriented file as overlapping windows of lines. */
export function linePassages(text, { window = CODE_WINDOW, step = CODE_STEP, from = 1, to } = {}) {
  const lines = String(text).split("\n");
  const last = Math.min(to ?? lines.length, lines.length);
  const out = [];
  for (let s = Math.max(1, from); s <= last; s += step) {
    const e = Math.min(last, s + window - 1);
    const t = lines.slice(s - 1, e).join("\n");
    if (t.trim()) out.push({ from: s, to: e, text: t });
    if (e >= last) break;
  }
  return out;
}

const CODE_FILE = /\.(tf|tfvars|hcl|ya?ml|json|toml|py|js|mjs|ts|go|rs|java|sh|sql|rego|ini|cfg|conf|properties|xml|gradle|rb|kt|cs|php|lua|nix)$/i;
export const isCode = (name) => CODE_FILE.test(String(name ?? "").replace(/[?#].*$/, ""));

/** GitHub-style heading anchor for a heading text. */
export const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

const overlaps = (a, b) => a.from <= b.to && b.from <= a.to;

/**
 * The entry an anchor names when it is not a heading: documentation pages put anchors on terms
 * (a function, a field, a setting), which the Markdown shows as a line that starts with the term.
 * From that line to the next heading, at most about 2,400 characters.
 */
export function termPassage(text, fragment) {
  const frag = decodeURIComponent(String(fragment)).toLowerCase();
  const names = [...new Set([frag, frag.split(".").at(-1), frag.replace(/[-_]/g, " ")])].filter((n) => n.length >= 2);
  const lines = String(text).split("\n");
  const bareLine = (l) => l.replace(/^[\s#>*+`|-]+/, "").replace(/[*`\\]/g, "").toLowerCase();
  const at = lines.findIndex((l) => names.some((n) => bareLine(l).startsWith(n) && !/[a-z0-9_]/.test(bareLine(l)[n.length] ?? "")));
  if (at < 0) return null;
  let to = at;
  let size = lines[at].length;
  while (to + 1 < lines.length && !/^#{1,6}\s/.test(lines[to + 1]) && size + lines[to + 1].length <= 2400) size += lines[++to].length + 1;
  return { from: at + 1, to: to + 1, text: lines.slice(at, to + 1).join("\n").trim() };
}

/**
 * The passages of one read source that bear on a claim, best first, at most `max`:
 * - a cited line range comes first, whole when short, else its best windows; then the best passages
 *   elsewhere in the file, so a fact a line or two outside the range is still found;
 * - a #fragment that names a heading puts the best passage under that heading first;
 * - otherwise the best passages of the whole source.
 */
export function pick(claim, doc, { max = 3 } = {}) {
  if (doc.passages) return rank(claim, doc.passages).sort((a, b) => b.score - a.score).slice(0, max).map((p) => ({ ...p, why: "best match" }));
  const text = doc.text ?? "";
  const code = doc.kind === "file" && (isCode(doc.path ?? doc.url) || doc.lines);
  const all = code ? linePassages(text) : prosePassages(text);
  const chosen = [];
  if (doc.lines) {
    const [a, b] = doc.lines;
    if (b - a + 1 <= 60) {
      const t = text.split("\n").slice(a - 1, b).join("\n");
      if (t.trim()) chosen.push({ from: a, to: b, text: t, why: "the cited lines", score: rank(claim, [{ text: t }])[0].score });
    } else {
      const parts = rank(claim, linePassages(text, { from: a, to: b })).sort((x, y) => y.score - x.score);
      for (const p of parts.slice(0, 2)) chosen.push({ ...p, why: "within the cited lines" });
    }
  }
  if (doc.fragment && !code) {
    const under = all.filter((p) => p.under && p.under.split(" > ").some((h) => slug(h) === doc.fragment.toLowerCase()));
    const best = rank(claim, under).sort((x, y) => y.score - x.score)[0];
    const term = best ? null : termPassage(text, doc.fragment);
    if (best) chosen.push({ ...best, why: `under #${doc.fragment}` });
    else if (term) chosen.push({ ...term, under: all.find((p) => overlaps(p, term))?.under, why: `at #${doc.fragment}`, score: rank(claim, [term])[0].score });
  }
  const ranked = rank(claim, all).sort((x, y) => y.score - x.score);
  const free = (p) => !chosen.some((c) => overlaps(c, p));
  const elsewhere = doc.lines ? "best match outside the cited lines" : "best match";
  if (!chosen.length && ranked[0]?.score > 0) chosen.push({ ...ranked[0], why: elsewhere });
  // A claim that names several exact strings (a field, a value, a quoted phrase) is backed only by
  // the passages that hold them, which can sit far apart on a long page: take one for each.
  for (const span of exactSpans(claim)) {
    if (chosen.length >= max) break;
    if (chosen.some((c) => holds(span, c.text))) continue;
    const p = ranked.find((x) => free(x) && holds(span, x.text));
    if (p) chosen.push({ ...p, why: `holds \`${span}\`` });
  }
  const rest = ranked.filter(free);
  for (const p of rest) {
    if (chosen.length >= max) break;
    if (p.score <= 0 && chosen.length) break;
    chosen.push({ ...p, why: elsewhere });
  }
  return chosen.slice(0, max);
}
