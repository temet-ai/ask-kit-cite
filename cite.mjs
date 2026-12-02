// Does a cited source say what a sentence says? Code reads the source (a web page, a file in a
// repository at a commit, an AWS Price List file), picks the passages most likely to bear on the
// sentence, and asks Jev one narrow question per passage: does this passage back what the sentence
// says. Code decides: supported, not supported, or unsure between the two bands. For a markdown
// note, every sentence that carries a citation is checked, and the unsupported and unsure ones are
// listed with the passage that decided.
import fs from "node:fs";
import path from "node:path";
import { parseNote, parseSentence, claimText } from "./lib/markdown.mjs";
import { pick } from "./lib/passages.mjs";
import { makeSources } from "./lib/sources.mjs";
import { makeJev } from "./lib/jev.mjs";
import { request, decide, MAX_PASSAGES, YES, NO } from "./lib/judge.mjs";
import { makeGate } from "./lib/gate.mjs";
import { unpinned } from "./lib/pins.mjs";

const PER_SOURCE = 3;
const ONE_SOURCE = 5;

/** The passages to send for a claim: each source's best, then the rest by score, at most MAX_PASSAGES. */
function choose(perSource) {
  const firsts = perSource.map((ps) => ps[0]).filter(Boolean);
  const rest = perSource.flatMap((ps) => ps.slice(1)).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return [...firsts, ...rest].slice(0, MAX_PASSAGES);
}

/** Where a passage sits, in words a reader can follow. */
function whereOf(p, doc) {
  if (p.rows) return `price rows ${p.rows[0]}-${p.rows[1]} of ${doc.title}`;
  const lines = p.from ? `lines ${p.from}-${p.to}${doc.lines ? ` (cited ${doc.lines[0]}-${doc.lines[1]})` : ""}` : "";
  return [p.under, lines].filter(Boolean).join(", ") || doc.title || "";
}

export function makeCite({ settings = {}, push = () => {}, kitDir, config = {}, fetchFn, exec, webGet, priceLib, importer } = {}) {
  const sources = makeSources({ settings, kitDir, push, exec, webGet, priceLib, ...(fetchFn ? { fetchFn } : {}) });
  const jev = makeJev({ settings, ...(fetchFn ? { fetchFn } : {}) });
  const workdir = path.resolve(settings.WORKDIR || process.cwd());

  /** Read the sources and pick the passages for one claim. */
  async function gather(claim, addresses, base) {
    const docs = await Promise.all(addresses.map((a) => sources.read(a, { base, claim })));
    const max = addresses.length === 1 ? ONE_SOURCE : PER_SOURCE;
    const perSource = docs.map((doc) => (doc.ok ? pick(claim, doc, { max }).map((p) => ({ ...p, source: doc.address, label: doc.title || doc.path || doc.address, where: whereOf(p, doc) })) : []));
    return { docs, passages: choose(perSource) };
  }

  /**
   * Check one claim against its sources. claim: the sentence's words with citations removed;
   * addresses: the cited sources; context: what the claim's words refer to, when it needs it.
   */
  async function judge({ claim, addresses, context, base = workdir, skip, carried, cell }) {
    const started = Date.now();
    if (skip) return { claim, sources: addresses, verdict: "skipped", reason: skip, ms: 0 };
    const { docs, passages } = await gather(claim, addresses, base);
    const unread = docs.filter((d) => !d.ok && !d.skip).map((d) => ({ source: d.address, error: d.error, ...(d.tried ? { tried: d.tried } : {}) }));
    const skipped = docs.filter((d) => d.skip).map((d) => ({ source: d.address, why: d.error }));
    const base0 = { claim, ...(context ? { context } : {}), sources: addresses, ...(unread.length ? { unread } : {}), ...(skipped.length ? { skipped } : {}) };
    if (!docs.some((d) => d.ok)) {
      if (!unread.length) return { ...base0, verdict: "skipped", reason: "it cites only a folder, a repository page or a heading in the same note", ms: Date.now() - started };
      return { ...base0, verdict: "unsure", noul: null, confidence: null, reason: "no cited source could be read", ms: Date.now() - started };
    }
    if (!passages.length) return { ...base0, verdict: "unsure", noul: null, confidence: null, reason: docs.find((d) => d.note)?.note ?? "the sources were read but no passage shares a word with the sentence", ms: Date.now() - started };
    const { state, questions } = request(claim, passages, context);
    let out;
    try {
      out = await jev.decide(state, questions);
    } catch (e) {
      return { ...base0, verdict: "unsure", noul: null, confidence: null, reason: e.message, ms: Date.now() - started };
    }
    const d = decide(out.answers, passages);
    const passage = d.passage ? { source: d.passage.source, where: d.passage.where, why: d.passage.why, text: d.passage.text } : { source: "the passages together", passages: passages.map((p) => ({ source: p.source, where: p.where, text: p.text })) };
    const r = { ...base0, verdict: d.verdict, noul: d.noul, confidence: d.confidence, decidedBy: d.decidedBy, passage, nouls: d.nouls, ...(d.reason ? { reason: d.reason } : {}), model: out.model, ms: Date.now() - started, cost: out.usage?.cost ?? null };
    if (d.verdict === "unsupported" && unread.length) Object.assign(r, { verdict: "unsure", reason: "not supported by the sources that could be read, but one or more cited sources could not be read" });
    else if (d.verdict === "unsupported" && carried) Object.assign(r, { verdict: "unsure", reason: "this sentence has no citation of its own, and the citation after it does not back it: cite it, or make it agree with the source" });
    else if (d.verdict === "unsupported" && cell) Object.assign(r, { verdict: "unsure", reason: "a table cell is a fragment whose meaning comes from its row and column, and Jev often misreads one: check it by hand" });
    if (d.verdict === "supported" && d.passage?.why === "best match outside the cited lines") r.warning = `supported by ${d.passage.where}, outside the lines the citation names`;
    return r;
  }

  /**
   * Check a sentence against a source. sentence: markdown, with or without its citation; source: an
   * address or a list of them (when left out, the links in the sentence are its sources); refs:
   * {label: url} for reference-style links in the sentence; context: what the sentence's words refer to.
   */
  async function check({ sentence, source, sources: many, refs = {}, context, base } = {}) {
    if (!sentence) throw new Error("check needs a sentence");
    const given = [].concat(source ?? [], many ?? []).filter(Boolean);
    const dir = base ? path.resolve(workdir, base) : workdir;
    if (given.length) return judge({ claim: claimText(sentence, refs), addresses: given, context, base: dir });
    const claims = parseSentence(sentence, refs);
    if (!claims.length) throw new Error("the sentence has no citation link: pass source with the address to check it against");
    const results = await Promise.all(claims.map(async (c) => ({ ...(c.carried ? { carried: true } : {}), ...(await judge({ claim: c.claim, addresses: c.sources, context: context ?? c.context, base: dir, skip: c.skip, carried: c.carried, cell: c.block === "table" })) })));
    return results.length === 1 ? results[0] : { sentence, claims: results };
  }

  /** The cited claims of a note, without checking them. */
  function claims(file) {
    const p = path.resolve(workdir, file);
    return parseNote(fs.readFileSync(p, "utf8")).claims;
  }

  /**
   * Check every cited sentence of a markdown note. only: line numbers (or one) to check;
   * returns counts, and the unsupported and unsure claims with the passage that decided.
   */
  async function note(file, { only } = {}) {
    const started = Date.now();
    const p = path.resolve(workdir, file);
    const { claims: all } = parseNote(fs.readFileSync(p, "utf8"));
    const lines = only == null ? null : new Set([].concat(only).map(Number));
    const picked = lines ? all.filter((c) => lines.has(c.line)) : all;
    const base = path.dirname(p);
    const results = await Promise.all(picked.map(async (c) => ({ line: c.line, section: c.section, sentence: c.sentence, ...(c.carried ? { carried: true } : {}), ...(await judge({ claim: c.claim, addresses: c.sources, context: c.context, base, skip: c.skip, carried: c.carried, cell: c.block === "table" })) })));
    const by = (v) => results.filter((r) => r.verdict === v);
    const cost = results.reduce((n, r) => n + (r.cost ?? 0), 0);
    return {
      note: p,
      claims: results.length,
      supported: by("supported").length,
      unsupported: by("unsupported"),
      unsure: by("unsure"),
      skipped: by("skipped").length,
      warnings: by("supported").filter((r) => r.warning).map((r) => ({ line: r.line, claim: r.claim, warning: r.warning })),
      thresholds: { supported: `noul >= ${YES}`, unsupported: `noul <= ${NO}` },
      model: results.find((r) => r.model)?.model ?? jev.model,
      ms: Date.now() - started,
      costUsd: Math.round(cost * 1e6) / 1e6,
    };
  }

  const api = { check, note, claims, read: (address, o = {}) => sources.read(address, { base: workdir, ...o }), passages: async (sentence, address, o = {}) => (await gather(claimText(sentence), [].concat(address), o.base ? path.resolve(workdir, o.base) : workdir)).passages, thresholds: { yes: YES, no: NO }, model: jev.model, key: jev.keySource };
  const g = makeGate({ cite: api, report, settings, config, kitDir, push, ...(importer ? { importer } : {}) });
  api.unpinned = (file, repos = ["*"]) => unpinned(fs.readFileSync(path.resolve(workdir, file), "utf8"), repos);
  api.gate = g.gate;
  api.gateText = g.text;
  api.gateSettings = g.readConfig;
  return api;
}

/** A note's result as text a person reads: the unsupported and unsure claims, each with the passage that decided. */
export function report(r) {
  const out = [];
  const rel = path.relative(process.cwd(), r.note) || r.note;
  out.push(`${rel}: ${r.claims} cited claims; ${r.supported} supported, ${r.unsupported.length} not supported, ${r.unsure.length} unsure, ${r.skipped} skipped (${r.model}, ${Math.round(r.ms / 1000)} s)`);
  const item = (c) => {
    const lines = [`line ${c.line}${c.noul != null ? ` (noul ${c.noul}, confidence ${c.confidence})` : ""}${c.carried ? " [no citation of its own; checked against the next one]" : ""}: ${c.claim}`];
    if (c.reason) lines.push(`  why: ${c.reason}`);
    for (const u of c.unread ?? []) lines.push(`  could not read ${u.source}: ${u.error}`);
    const quote = (p, label = "source") => {
      lines.push(`  ${label}: ${p.source}${p.where ? `, ${p.where}` : ""}`);
      for (const l of String(p.text).split("\n")) lines.push(`  | ${l}`);
    };
    const ps = c.passage?.passages;
    if (!ps) {
      if (c.passage) quote(c.passage);
      return lines.join("\n");
    }
    // Decided by the passages together: quote the one Jev rated closest, and name where the others are.
    const noulOf = (i) => c.nouls?.[`P${i + 1}`] ?? 0;
    const best = ps.reduce((b, _, i) => (noulOf(i) > noulOf(b) ? i : b), 0);
    quote(ps[best], `closest passage (noul ${noulOf(best)})`);
    ps.forEach((p, i) => i !== best && lines.push(`  also read (noul ${noulOf(i)}): ${p.source}${p.where ? `, ${p.where}` : ""}`));
    return lines.join("\n");
  };
  if (r.unsupported.length) out.push("", "NOT SUPPORTED: the cited source does not say this. Fix the sentence or its citation.", ...r.unsupported.map(item));
  if (r.unsure.length) out.push("", "UNSURE: check these by hand.", ...r.unsure.map(item));
  if (r.warnings.length) out.push("", "CITED LINES: supported, but by other lines of the file than the citation names.", ...r.warnings.map((w) => `line ${w.line}: ${w.warning}: ${w.claim}`));
  return out.join("\n");
}

export function make({ settings = {}, push = () => {}, kitDir, config } = {}) {
  return makeCite({ settings, push, kitDir, config });
}
