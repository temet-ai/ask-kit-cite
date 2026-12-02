// A markdown note read for its cited sentences: which sentence (or table cell) carries which
// citation, with the citation's address resolved from the note's reference definitions or
// footnotes. A citation is a link inside parentheses after the words it backs, "(source, checked
// 2026-12-01)", a footnote, or, in a sentence with neither, a link in the sentence itself.

const REF_DEF = /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?(\S+?)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const FOOTNOTE_DEF = /^ {0,3}\[\^([^\]]+)\]:\s*(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const ABBREV = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|incl|esp|viz|al|Fig|No|St|Mr|Ms|Mrs|Dr|Inc|Ltd|Co)|\b[A-Z])$/;
const URL_RE = /https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"]/g;
const SOURCES_HEADING = /^(sources?|references?|bibliography|links|footnotes|notes and sources)$/i;

const normLabel = (s) => String(s).trim().replace(/\s+/g, " ").toLowerCase();

/** Reference definitions ([label]: url) and footnotes ([^id]: text) of a note. */
export function definitions(lines) {
  const refs = new Map();
  const footnotes = new Map();
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = FENCE.exec(l);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const fn = FOOTNOTE_DEF.exec(l);
    if (fn) {
      let text = fn[2];
      while (i + 1 < lines.length && /^( {2,}|\t)\S/.test(lines[i + 1])) text += " " + lines[++i].trim();
      footnotes.set(normLabel(fn[1]), text);
      continue;
    }
    const d = REF_DEF.exec(l);
    if (d && !refs.has(normLabel(d[1]))) refs.set(normLabel(d[1]), d[2]);
  }
  return { refs, footnotes };
}

/** Where each character opens and closes: the end of the bracket, parenthesis or code span starting at i. */
function closing(s, i, open, close) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") {
      j++;
      continue;
    }
    if (c === "`") {
      const k = s.indexOf("`", j + 1);
      if (k < 0) return -1;
      j = k;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return j;
  }
  return -1;
}

/**
 * The links in a piece of markdown, in order: {start, end, text, url?, label?, footnote?}.
 * Inline [t](url), reference [t][label], collapsed [label][], shortcut [label] when the note defines
 * it, footnotes [^id], autolinks <url> and bare URLs.
 */
export function links(s, refs = new Map()) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") {
      const k = s.indexOf("`", i + 1);
      if (k < 0) break;
      i = k;
      continue;
    }
    if (c === "<") {
      const m = /^<(https?:\/\/[^>\s]+)>/.exec(s.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, text: m[1], url: m[1] });
        i += m[0].length - 1;
      }
      continue;
    }
    if (c === "h" && /^https?:\/\//.test(s.slice(i, i + 8)) && !/[\w/(\]]/.test(s[i - 1] ?? " ")) {
      URL_RE.lastIndex = i;
      const m = URL_RE.exec(s);
      if (m && m.index === i) {
        out.push({ start: i, end: i + m[0].length, text: m[0], url: m[0] });
        i += m[0].length - 1;
      }
      continue;
    }
    if (c !== "[" || s[i - 1] === "!") continue;
    const close = closing(s, i, "[", "]");
    if (close < 0) continue;
    const text = s.slice(i + 1, close);
    if (text.startsWith("^")) {
      out.push({ start: i, end: close + 1, text, footnote: normLabel(text.slice(1)) });
      i = close;
      continue;
    }
    const next = s[close + 1];
    if (next === "(") {
      const end = closing(s, close + 1, "(", ")");
      if (end > 0) {
        const url = s.slice(close + 2, end).trim().replace(/^<|>$/g, "").split(/\s+/)[0];
        out.push({ start: i, end: end + 1, text, url });
        i = end;
        continue;
      }
    }
    if (next === "[") {
      const end = closing(s, close + 1, "[", "]");
      if (end > 0) {
        const label = normLabel(s.slice(close + 2, end) || text);
        if (refs.has(label)) {
          out.push({ start: i, end: end + 1, text, label, url: refs.get(label) });
          i = end;
          continue;
        }
      }
    }
    if (/^[ xX]$/.test(text)) continue;
    const label = normLabel(text);
    if (refs.has(label)) {
      out.push({ start: i, end: close + 1, text, label, url: refs.get(label) });
      i = close;
    }
  }
  return out;
}

/** Plain text of markdown: links become their text, citations in `drop` (spans) are removed, emphasis goes; code spans keep their ticks, so a name reads as a name. */
export function plain(s, refs = new Map(), drop = []) {
  const parts = [];
  let at = 0;
  const spans = [...drop.map((d) => ({ ...d, drop: true })), ...links(s, refs).filter((l) => !drop.some((d) => l.start >= d.start && l.end <= d.end))].sort((a, b) => a.start - b.start);
  for (const sp of spans) {
    if (sp.start < at) continue;
    parts.push(s.slice(at, sp.start));
    if (!sp.drop) parts.push(sp.footnote ? "" : sp.text);
    at = sp.end;
  }
  parts.push(s.slice(at));
  return parts
    .join("")
    .replace(/\*\*|__/g, "")
    .replace(/(^|[\s(])[*_](\S[^*_]*?\S|\S)[*_](?=[\s).,;:]|$)/g, "$1$2")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+([,.;:)])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Split a paragraph or list item into sentences, never inside brackets, parentheses or code. */
export function sentences(s) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") {
      const k = s.indexOf("`", i + 1);
      if (k < 0) break;
      i = k;
      continue;
    }
    if (c === "(" || c === "[") depth++;
    else if ((c === ")" || c === "]") && depth > 0) depth--;
    else if (depth === 0 && /[.!?]/.test(c)) {
      const close = /^[*_"”’']*/.exec(s.slice(i + 1))[0].length;
      const end = i + 1 + close;
      if (!/\s/.test(s[end] ?? "")) continue;
      const rest = s.slice(end);
      const next = /^\s+(\S)/.exec(rest)?.[1];
      if (!next || !/[A-Z0-9`[*"“(_]/.test(next)) continue;
      if (c === "." && ABBREV.test(s.slice(start, i))) continue;
      out.push({ offset: start, text: s.slice(start, end).trim() });
      start = end + (/^\s+/.exec(rest)?.[0].length ?? 0);
      i = end - 1;
    }
  }
  if (s.slice(start).trim()) out.push({ offset: start, text: s.slice(start).trim() });
  return out;
}

/** The parenthesised groups at the top level of a sentence that hold at least one link. */
function citationGroups(s, linkList) {
  const groups = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") {
      const k = s.indexOf("`", i + 1);
      if (k < 0) break;
      i = k;
      continue;
    }
    if (c === "[") {
      const inLink = linkList.find((l) => l.start === i);
      if (inLink) {
        i = inLink.end - 1;
        continue;
      }
    }
    if (c !== "(") continue;
    const end = closing(s, i, "(", ")");
    if (end < 0) continue;
    const inside = linkList.filter((l) => l.start > i && l.end <= end + 1);
    if (inside.length) groups.push({ start: i, end: end + 1, links: inside });
    i = end;
  }
  return groups;
}

const STARTS_REFERRING = /^(it|its|it's|this|these|those|they|them|their|that|the same|both|such|which|and|or|but|so|then|here|there|also|with|without|while|where|when)\b/i;
// A claim that starts with a referring word, or holds a pronoun anywhere ("the SRA sets it to ..."),
// needs the sentence before it to be read.
const REFERRING = { test: (s) => STARTS_REFERRING.test(s) || /\b(it|its|they|them|their)\b/i.test(String(s).replace(/`[^`]*`/g, "")) };

/** The addresses a link stands for: its URL, or the URLs in its footnote. */
function addresses(link, footnotes) {
  if (link.url) return [link.url];
  if (link.footnote && footnotes.has(link.footnote)) {
    const t = footnotes.get(link.footnote);
    const inner = links(t).filter((l) => l.url).map((l) => l.url);
    return inner.length ? inner : [...t.matchAll(URL_RE)].map((m) => m[0]);
  }
  return [];
}

const SEARCH = /\b(grep|ripgrep|rg|searched|search(ing)? for|git log -S)\b/i;

/** Why a claim is not one a passage can back, or null: it cites a search of the code, or it is mostly code. */
function notCheckable(rawClaim, group) {
  const searched = (t) => [...String(t ?? "").matchAll(/\(([^()]*)\)/g)].some((m) => SEARCH.test(m[1].replace(/`/g, "")));
  if (searched(group) || searched(rawClaim)) return "it rests on a search of the code (an absence or a count), not on a passage";
  const code = [...String(rawClaim).matchAll(/`[^`]*`/g)].reduce((n, m) => n + m[0].length, 0);
  const text = String(rawClaim).replace(/\[([^\]]*)\]\[[^\]]*\]|\[([^\]]*)\]\([^)]*\)/g, "$1$2");
  if (code >= 0.65 * text.replace(/\s+/g, " ").trim().length) return "it is mostly a command or code, not a statement";
  return null;
}

/** The claims one sentence makes, one per citation group (or one for the whole sentence). */
function claimsOf(sentence, { refs, footnotes, line, section, block, before = "" }) {
  const ls = links(sentence, refs);
  if (!ls.length) return [];
  const groups = citationGroups(sentence, ls);
  const out = [];
  const whole = plain(sentence, refs, groups);
  if (groups.length) {
    let from = 0;
    for (const g of groups) {
      const raw = sentence.slice(from, g.start);
      const claim = plain(raw, refs, []).replace(/^[\s,;:.—–-]+/, "");
      const lead = plain(sentence.slice(0, from), refs, groups.filter((x) => x.end <= from));
      const sources = [...new Set(g.links.flatMap((l) => addresses(l, footnotes)))];
      from = g.end;
      if (!sources.length || claim.replace(/[\s.,;:—–-]/g, "").length < 3) continue;
      const needs = REFERRING.test(claim) || /^[a-z]/.test(claim) || lead;
      const skip = notCheckable(raw, sentence.slice(g.start, g.end));
      out.push({ line, section, block, sentence, claim, ...(needs && (lead || before) ? { context: [before, lead].filter(Boolean).join(" ").trim() } : {}), sources, cited: g.links.map((l) => l.text), ...(skip ? { skip } : {}) });
    }
    return out;
  }
  const sources = [...new Set(ls.flatMap((l) => addresses(l, footnotes)))];
  if (!sources.length) return [];
  const folderOnly = sources.every((u) => /^https?:\/\/github\.com\/[^/]+\/[^/#?]+(\/tree\/[^#?]*)?\/?([#?].*)?$/.test(u));
  const marked = /\([^()]*\b(checked|accessed|retrieved|as of)\b[^()]*\)/i.test(sentence);
  const skip = folderOnly && !marked ? "it names a repository or folder in passing; it cites no passage" : notCheckable(sentence, null);
  return [{ line, section, block, sentence, claim: whole, ...(REFERRING.test(whole) && before ? { context: before } : {}), sources, cited: ls.map((l) => l.text), ...(skip ? { skip } : {}) }];
}

const CARRY_MIN_WORDS = 5;

/**
 * The claims of a paragraph, list item or table cell. Each cited sentence gives its own claims. An
 * uncited sentence of five words or more, right before a cited one in the same block, is a claim
 * too, checked against that next citation (carried: true): one citation often closes two sentences.
 */
function claimsOfBlock(text, { refs, footnotes, line, section, block, before = "" }) {
  const out = [];
  let prev = before;
  let waiting = [];
  for (const s of sentences(text)) {
    const own = claimsOf(s.text, { refs, footnotes, line, section, block, before: prev });
    const words = plain(s.text, refs).split(/\s+/).filter(Boolean).length;
    if (!own.length) {
      if (/^(\*\*|__)[^*_]+(\*\*|__)$/.test(s.text.trim())) continue;
      if (words >= CARRY_MIN_WORDS && !/:\s*$/.test(s.text)) waiting.push({ sentence: s.text, claim: plain(s.text, refs), before: prev });
      else waiting = [];
    } else {
      const sources = [...new Set(own.flatMap((c) => c.sources))];
      const cited = [...new Set(own.flatMap((c) => c.cited))];
      for (const w of waiting) {
        const skip = notCheckable(w.sentence, null);
        out.push({ line, section, block, sentence: w.sentence, claim: w.claim, ...(REFERRING.test(w.claim) && w.before ? { context: w.before } : {}), sources, cited, carried: true, ...(skip ? { skip } : {}) });
      }
      waiting = [];
      out.push(...own);
    }
    prev = plain(s.text, refs, citationGroups(s.text, links(s.text, refs)));
  }
  return out;
}

/** Table cells, split on | outside code spans and brackets. */
function cells(row) {
  const out = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === "\\" && row[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (c === "`") {
      const k = row.indexOf("`", i + 1);
      if (k > 0) {
        cur += row.slice(i, k + 1);
        i = k;
        continue;
      }
    }
    if (c === "[" || c === "(") depth++;
    if ((c === "]" || c === ")") && depth > 0) depth--;
    if (c === "|" && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  if (/^\s*\|/.test(row)) out.shift();
  if (/\|\s*$/.test(row)) out.pop();
  return out.map((x) => x.trim());
}

/**
 * Every cited claim in a note: [{line, section, block, sentence, claim, context?, sources, cited}].
 * Front matter, code blocks, headings, definitions and a Sources or References section are skipped.
 */
export function parseNote(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const { refs, footnotes } = definitions(lines);
  const claims = [];
  let i = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, k) => k > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) i = end + 1;
  }
  const trail = [];
  let fence = null;
  let inSources = false;
  let para = null;
  let table = null;

  const flushPara = () => {
    if (!para) return;
    claims.push(...claimsOfBlock(para.text, { refs, footnotes, line: para.line, section: trail.filter(Boolean).join(" > "), block: para.kind }));
    para = null;
  };
  const flushTable = () => {
    table = null;
  };

  for (; i < lines.length; i++) {
    const l = lines[i];
    const f = FENCE.exec(l);
    if (fence || f) {
      flushPara();
      flushTable();
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
      }
      continue;
    }
    if (!l.trim() || /^\s*<!--/.test(l)) {
      flushPara();
      flushTable();
      continue;
    }
    const h = HEADING.exec(l);
    if (h) {
      flushPara();
      flushTable();
      const level = h[1].length;
      trail.length = level - 1;
      trail[level - 1] = plain(h[2], refs);
      inSources = SOURCES_HEADING.test(trail[level - 1]);
      continue;
    }
    if (inSources || REF_DEF.test(l) || FOOTNOTE_DEF.test(l)) {
      flushPara();
      continue;
    }
    if (/^\s*\|/.test(l)) {
      flushPara();
      if (TABLE_SEP.test(l)) continue;
      const row = cells(l);
      if (!table) {
        table = { header: row.map((c) => plain(c, refs)) };
        continue;
      }
      const label = plain(row[0] ?? "", refs, citationGroups(row[0] ?? "", links(row[0] ?? "", refs)));
      row.forEach((cell, j) => {
        const where = [j > 0 ? label : "", table.header[j] ?? ""].filter(Boolean).join(", ");
        for (const c of claimsOfBlock(cell, { refs, footnotes, line: i + 1, section: trail.filter(Boolean).join(" > "), block: "table" })) {
          const context = [where ? `table row ${where}` : "", c.context].filter(Boolean).join(": ");
          claims.push({ ...c, ...(context ? { context } : {}) });
        }
      });
      continue;
    }
    flushTable();
    const li = LIST_ITEM.exec(l);
    const quote = /^\s*>\s?(.*)$/.exec(l);
    if (li) {
      flushPara();
      para = { line: i + 1, kind: "list", text: li[3] };
      continue;
    }
    const content = quote ? quote[1] : l.trim();
    if (para) para.text += " " + content;
    else para = { line: i + 1, kind: quote ? "quote" : "paragraph", text: content };
  }
  flushPara();
  return { refs, footnotes, claims };
}

/** The claims of a sentence (or a few) given on their own, with any reference definitions passed along. */
export function parseSentence(sentence, refs = {}) {
  const map = new Map(Object.entries(refs).map(([k, v]) => [normLabel(k), v]));
  return claimsOfBlock(String(sentence), { refs: map, footnotes: new Map(), line: 1, section: "", block: "sentence" });
}

/** A sentence's text with its citations removed and its links turned into their text. */
export function claimText(sentence, refs = {}) {
  const map = new Map(Object.entries(refs).map(([k, v]) => [normLabel(k), v]));
  const s = String(sentence);
  return plain(s, map, citationGroups(s, links(s, map)));
}
