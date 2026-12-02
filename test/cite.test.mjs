import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeCite, report } from "../cite.mjs";
import { decide, request, YES, NO } from "../lib/judge.mjs";
import { parseAddress } from "../lib/sources.mjs";
import { readKey } from "../lib/jev.mjs";

const KEY = "sk-test-not-a-real-key-123";
process.env.CITE_TEST_KEY = KEY;

const PAGES = {
  "https://example.test/handbook": "# Handbook\n\n## Pay\n\nA constable is paid thirty dollars a month.\n\n## Bells\n\nThe bell rings at six.\n",
};
const pageGet = async (url) => (PAGES[url] ? { ok: true, url, text: PAGES[url], title: "Handbook" } : { ok: false, url, status: 404, error: "HTTP 404" });

/** A Jev stand-in: a passage backs the claim when it holds every word the test marks with [[...]]. */
function fakeJev({ status = 200, calls = [] } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, body });
    if (status !== 200) return new Response(`denied for ${init.headers.authorization}`, { status });
    const need = [...body.state.claim.matchAll(/\b(thirty|six|forty)\b/g)].map((m) => m[1]);
    const answers = {};
    for (const id of Object.keys(body.questions)) {
      const text = id === "together" ? Object.values(body.state.passages).map((p) => p.text).join(" ") : body.state.passages[id].text;
      answers[id] = { type: "noul", noul: need.length && need.every((w) => text.includes(w)) ? 0.92 : 0.04 };
    }
    return new Response(JSON.stringify({ model: "typesafe/jev-test", answers, usage: { input_tokens: 10, output_tokens: 1, cost: 0.00001 } }), { status: 200 });
  };
}

const cite = (o = {}) => makeCite({ settings: { JEV_KEY_ENV: "CITE_TEST_KEY", WORKDIR: o.dir ?? process.cwd(), ...(o.settings ?? {}) }, pageGet, fetchFn: fakeJev(o), ...(o.extra ?? {}) });

test("a sentence its source states is supported, with the passage that decided", async () => {
  const calls = [];
  const r = await cite({ calls }).check({ sentence: "A constable is paid thirty dollars a month.", source: "https://example.test/handbook" });
  assert.equal(r.verdict, "supported");
  assert.equal(r.noul, 0.92);
  assert.equal(r.confidence, 0.84);
  assert.match(r.passage.text, /thirty dollars/);
  assert.equal(r.passage.where, "Handbook > Pay, lines 5-5");
  assert.equal(calls.length, 1, "one Jev request per claim");
  assert.equal(calls[0].body.model, "typesafe/jev-1.14-20261014");
  assert.equal(calls[0].auth, `Bearer ${KEY}`);
  assert.ok(Object.values(calls[0].body.questions).every((q) => q.type === "noul"));
});

test("a sentence its source does not state is unsupported", async () => {
  const r = await cite().check({ sentence: "A constable is paid forty dollars a month.", source: "https://example.test/handbook" });
  assert.equal(r.verdict, "unsupported");
  assert.equal(r.noul, 0.04);
});

test("a source that cannot be read makes the sentence unsure, never unsupported", async () => {
  const r = await cite().check({ sentence: "The bell rings at six.", source: "https://example.test/missing" });
  assert.equal(r.verdict, "unsure");
  assert.equal(r.unread[0].error, "HTTP 404");
});

test("the sentence's own citations are its sources when none is given", async () => {
  const r = await cite().check({ sentence: "The bell rings at six ([handbook][h], checked 2026-11-30).", refs: { h: "https://example.test/handbook" } });
  assert.equal(r.verdict, "supported");
  assert.deepEqual(r.sources, ["https://example.test/handbook"]);
});

test("a note lists its unsupported sentences, and a carried one is only unsure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cite-note-"));
  fs.writeFileSync(
    path.join(dir, "watch.md"),
    "# Watch\n\nA constable is paid forty dollars a month ([handbook][h], checked 2026-11-30). The bell rings at six ([handbook][h], checked 2026-11-30).\n\nA sergeant is paid forty dollars a month. The bell rings at six ([handbook][h], checked 2026-11-30).\n\n[h]: https://example.test/handbook\n",
  );
  const r = await cite({ dir }).note("watch.md");
  assert.equal(r.claims, 4);
  assert.equal(r.supported, 2);
  assert.deepEqual(r.unsupported.map((c) => c.line), [3]);
  assert.equal(r.unsure.length, 1);
  assert.equal(r.unsure[0].carried, true);
  const text = report(r);
  assert.match(text, /NOT SUPPORTED/);
  assert.match(text, /line 3 \(noul 0.04/);
  assert.match(text, /\| A constable is paid thirty dollars a month\./, "the report shows the passage that decided");
});

test("a Jev failure is unsure with the reason, and the key is never in it", async () => {
  const r = await cite({ status: 401 }).check({ sentence: "The bell rings at six.", source: "https://example.test/handbook" });
  assert.equal(r.verdict, "unsure");
  assert.match(r.reason, /Jev answered 401/);
  assert.ok(!JSON.stringify(r).includes(KEY));
});

test("with no key the sentence is unsure and the reason says where the key was looked for", async () => {
  const r = await cite({ settings: { JEV_KEY_ENV: "CITE_TEST_NO_SUCH_KEY" } }).check({ sentence: "The bell rings at six.", source: "https://example.test/handbook" });
  assert.equal(r.verdict, "unsure");
  assert.match(r.reason, /CITE_TEST_NO_SUCH_KEY/);
});

test("the key is read from a KEY=value file by name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cite-key-"));
  fs.writeFileSync(path.join(dir, "keys"), `other=x\nmine="${KEY}"\n`, { mode: 0o600 });
  assert.equal(readKey({ JEV_KEY_FILE: path.join(dir, "keys"), JEV_KEY_VAR: "mine" }), KEY);
  assert.equal(readKey({ JEV_KEY_FILE: path.join(dir, "absent"), JEV_KEY_VAR: "mine" }), null);
});

test("code decides with a yes band and a no band", () => {
  const ps = [{ text: "a" }, { text: "b" }];
  assert.equal(decide({ P1: { noul: YES }, P2: { noul: 0.1 } }, ps).verdict, "supported");
  assert.equal(decide({ P1: { noul: NO }, P2: { noul: 0.1 } }, ps).verdict, "unsupported");
  const mid = decide({ P1: { noul: 0.5 }, P2: { noul: 0.2 }, together: { noul: 0.6 } }, ps);
  assert.equal(mid.verdict, "unsure");
  assert.equal(mid.decidedBy, "together");
  assert.equal(mid.passage, null);
});

test("the request asks one Noul per passage, and one for all together", () => {
  const { state, questions } = request("The bell rings at six", [{ source: "s", label: "Handbook", under: "Bells", from: 9, to: 9, text: "The bell rings at six." }, { source: "s", text: "other" }], "the Watch House");
  assert.deepEqual(Object.keys(questions), ["P1", "P2", "together"]);
  assert.equal(state.passages.P1.source, "Handbook, Bells, lines 9-9");
  assert.equal(state.context, "the Watch House");
  assert.match(questions.P1.instructions.question, /`passages.P1.text`/);
});

test("addresses of every kind are recognised", () => {
  assert.deepEqual(parseAddress("https://github.com/watch/house/blob/abc1234/bells.tf#L3-L9"), { kind: "repo", owner: "watch", repo: "house", ref: "abc1234", path: "bells.tf", lines: [3, 9], fragment: null, url: "https://github.com/watch/house/blob/abc1234/bells.tf#L3-L9", address: "https://github.com/watch/house/blob/abc1234/bells.tf#L3-L9" });
  assert.equal(parseAddress("https://github.com/watch/house/tree/abc1234/docs").kind, "folder");
  assert.equal(parseAddress("git:/srv/house@main:bells.tf#L4").lines[1], 4);
  assert.deepEqual(parseAddress("https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/eu-west-2/index.json").region, "eu-west-2");
  assert.equal(parseAddress("aws-price:AmazonS3/eu-west-1").offer, "AmazonS3");
  assert.equal(parseAddress("../README.md#parts").fragment, "parts");
});

test("a file at a commit is read from a clone found beside the note's repository", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cite-repos-"));
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  const lab = path.join(root, "house");
  fs.mkdirSync(lab);
  git(lab, "init", "-q");
  git(lab, "remote", "add", "origin", "https://github.com/watch/house.git");
  fs.writeFileSync(path.join(lab, "bells.tf"), "# bells\nrings_at = \"six\"\n");
  git(lab, "add", ".");
  git(lab, "commit", "-qm", "bells");
  const sha = git(lab, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(lab, "bells.tf"), "# bells\nrings_at = \"seven\"\n");
  git(lab, "commit", "-qam", "later");
  const notes = path.join(root, "notes");
  fs.mkdirSync(notes);
  git(notes, "init", "-q");
  const r = await cite({ dir: notes }).check({ sentence: "The bell rings at six.", source: `https://github.com/watch/house/blob/${sha}/bells.tf#L2` });
  assert.equal(r.verdict, "supported", "read at the cited commit, not at the newer one");
  assert.equal(r.passage.text, 'rings_at = "six"');
  assert.equal(r.passage.why, "the cited lines");
});

test("a price list source is read from the region file, rows that share the sentence's numbers first", async () => {
  const offer = { products: { A: { productFamily: "Bell", attributes: { usagetype: "EU-BellRing", location: "EU" } }, B: { productFamily: "Bell", attributes: { usagetype: "EU-BellPolish" } } }, terms: { OnDemand: { A: { t: { priceDimensions: { d: { description: "$0.06 per ring", unit: "Ring", pricePerUnit: { USD: "0.06" } } } } }, B: { t: { priceDimensions: { d: { description: "$9 per polish", unit: "Polish", pricePerUnit: { USD: "9" } } } } } } } };
  const priceLib = {
    BASE: "https://pricing.test",
    stateDir: "/nonexistent",
    getJson: async () => ({ json: { regions: { "eu-west-2": { currentVersionUrl: "/v1/eu-west-2.json" } } } }),
    download: async () => ({ file: "x", bytes: 1 }),
    scanOffer: async (_f, { onProduct, onTerms }) => {
      for (const [k, v] of Object.entries(offer.products)) onProduct(k, v);
      for (const [k, v] of Object.entries(offer.terms.OnDemand)) onTerms(k, v);
      return { publicationDate: "2026-11-30" };
    },
    shape: ({ p, d }) => ({ usagetype: p.usagetype, family: p.family, description: d.description, unit: d.unit, usd: Number(d.pricePerUnit.USD), usdText: d.pricePerUnit.USD, attributes: {} }),
  };
  const ps = await cite({ extra: { priceLib } }).passages("A bell ring costs $0.06 per ring", "aws-price:AmazonBells/eu-west-2");
  assert.match(ps[0].text.split("\n")[0], /EU-BellRing \| \$0.06 per ring \| 0.06 USD per Ring/);
});

test("when the passages together decided, the report quotes the closest one and names the rest", () => {
  const text = report({
    note: "watch.md", claims: 1, supported: 0, skipped: 0, warnings: [], model: "m", ms: 1000,
    unsure: [],
    unsupported: [{ line: 3, noul: 0.2, confidence: 0.6, claim: "The bell rings at six", nouls: { P1: 0.1, P2: 0.25, together: 0.2 },
      passage: { source: "the passages together", passages: [{ source: "s", where: "Pay", text: "thirty dollars" }, { source: "s", where: "Bells", text: "The bell rings at seven." }] } }],
  });
  assert.match(text, /closest passage \(noul 0.25\): s, Bells\n {2}\| The bell rings at seven\./);
  assert.match(text, /also read \(noul 0.1\): s, Pay/);
  assert.ok(!text.includes("thirty dollars"));
});

test("links to repository files that name a branch are found; commits pass", async () => {
  const { unpinned } = await import("../lib/pins.mjs");
  const text = [
    "See [bells](https://github.com/watch/house/blob/main/bells.tf#L2) and [lamps](https://github.com/watch/house/blob/0a1b2c3d/lamps.tf).",
    "[raw]: https://raw.githubusercontent.com/watch/house/dev/rota.json",
    "Other repository: https://github.com/guild/thieves/tree/main/docs",
  ].join("\n");
  assert.deepEqual(unpinned(text, ["watch/house"]).map((u) => [u.line, u.ref]), [[1, "main"], [2, "dev"]]);
  assert.deepEqual(unpinned(text).map((u) => u.repo), ["watch/house", "watch/house", "guild/thieves"], "every GitHub repository by default");
  assert.deepEqual(unpinned(text + "\nA fork: https://github.com/nobby/house/blob/main/x.tf", ["*/house"]).map((u) => u.repo), ["watch/house", "watch/house", "nobby/house"], "a repository under any owner");
});

test("the citation check runs pinned links and citations, reads the repository's settings and says what to fix", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cite-gate-"));
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  fs.mkdirSync(path.join(root, "docs"));
  fs.mkdirSync(path.join(root, ".ask-kit"));
  fs.writeFileSync(path.join(root, ".ask-kit", "cite.json"), JSON.stringify({ pinned: ["watch/house"] }));
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "settings");
  git("checkout", "-q", "-b", "note");
  fs.writeFileSync(path.join(root, "docs", "pay.md"), "# Pay\n\nA constable is paid forty dollars a month ([handbook][h], checked 2026-11-30).\n\nThe rota is in [the house](https://github.com/watch/house/blob/main/rota.md).\n\n[h]: https://example.test/handbook\n");
  git("add", ".");
  git("commit", "-qm", "pay");
  const c = makeCite({ settings: { JEV_KEY_ENV: "CITE_TEST_KEY", WORKDIR: root }, pageGet, fetchFn: fakeJev() });
  await assert.rejects(c.gate({}), /path=/, "the note is named");
  const r = await c.gate({ path: "docs/pay.md" });
  assert.equal(r.note, "docs/pay.md");
  assert.equal(r.settings, ".ask-kit/cite.json");
  assert.deepEqual(r.parts.map((p) => [p.name, p.status]), [["pinned links", "fail"], ["citations", "fail"]]);
  const text = c.gateText(r);
  assert.match(text, /: FAILS \(pinned links, citations\)/);
  assert.match(text, /line 5: github\.com\/watch\/house\/blob\/main/);
  assert.match(text, /NOT SUPPORTED/);
  assert.match(text, /Fix each part that fails/);

  const { readConfig } = await import("../lib/gate.mjs");
  git("checkout", "-q", "-b", "older", "main");
  git("rm", "-q", ".ask-kit/cite.json");
  git("commit", "-qm", "a branch cut before the settings");
  const older = readConfig(root, "main");
  assert.equal(older.file, ".ask-kit/cite.json on main", "a branch without the settings file reads them from its base");
  assert.deepEqual(older.values.pinned, ["watch/house"]);
  git("checkout", "-q", "note");

  const off = await c.gate({ path: "docs/pay.md", citations: false, pinned: ["guild/thieves"] });
  assert.equal(off.ok, true, "parameters override the repository's settings");
  assert.match(c.gateText(off), /PASSES$/m);
});

test("the citation check reports citations as not run when Jev cannot be asked", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cite-nokey-"));
  fs.writeFileSync(path.join(root, "pay.md"), "# Pay\n\nA constable is paid forty dollars a month ([handbook](https://example.test/handbook)).\n");
  delete process.env.CITE_ABSENT_KEY;
  const c = makeCite({ settings: { JEV_KEY_ENV: "CITE_ABSENT_KEY", WORKDIR: root }, pageGet });
  const r = await c.gate({ path: "pay.md" });
  const cites = r.parts.find((p) => p.name === "citations");
  assert.equal(cites.status, "not run");
  assert.match(cites.why, /no OpenRouter key/);
  assert.equal(r.ok, true);
  assert.match(c.gateText(r), /PASSES \(not run: citations\)/);
});

test("a page is read with this kit's own reader: HTML as Markdown past a dropped nav, JSON, and refusals", async () => {
  const { getPage, pageText } = await import("../lib/sources.mjs");
  // Minified documentation pages leave out optional end tags. A dropped <nav> whose <li>s are never
  // closed must still end at its own </nav>, so the article after it is read.
  const html = `<html><head><title>The Night Watch</title></head><body><main><article><div><nav aria-label=Breadcrumbs><ul><li><a href=/>Home</a><li><span>Guards</span><li><span>Night Watch</span></ul></nav></div>
<div><button type=button>On this page</button></div>
<div class=markdown><header><h1>The Night Watch</h1></header><p>The Night Watch patrols the Shades after dark and answers to the Patrician.</p><p>Its sergeant keeps the duty roster.</div></article></main></body></html>`;
  const answer = (type, body, status = 200) => async (url) => ({ ok: status < 300, status, url, hops: [{ url, status }], type, charset: "utf-8", body: Buffer.from(body), cut: false });
  const page = await getPage("https://docs.test/watch", { get: answer("text/html", html) });
  assert.equal(page.ok, true);
  assert.equal(page.title, "The Night Watch");
  assert.match(page.text, /# The Night Watch/, "the heading after the dropped nav is read");
  assert.match(page.text, /patrols the Shades after dark/);
  assert.match(page.text, /keeps the duty roster/, "a paragraph with no end tag is read");
  assert.doesNotMatch(page.text, /On this page|Guards/, "the dropped nav and button stay out");
  assert.match(pageText("https://x.test/a.json", "application/json", '{"bells":6}').text, /^```json\n\{\n "bells": 6\n\}\n```$/);
  assert.deepEqual(await getPage("https://docs.test/gone", { get: answer("text/html", "", 404) }), { ok: false, url: "https://docs.test/gone", status: 404, error: "HTTP 404" });
  const { guard } = await import("../lib/http.mjs");
  await assert.rejects(guard("http://127.0.0.1/secret"), /private network/, "addresses on this machine are not read");
  await assert.rejects(guard("file:///etc/passwd"), /not read/);
});

test("a price file is downloaded once a day and read one product and one term at a time", async () => {
  const { download, scanOffer, shape } = await import("../lib/prices.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cite-prices-"));
  const offer = { publicationDate: "2026-11-30", products: { A: { productFamily: "Bell", attributes: { usagetype: "EU-BellRing", servicecode: "AmazonBells", tone: "low" } } }, terms: { OnDemand: { A: { t: { effectiveDate: "2026-11-01", priceDimensions: { d: { description: "$0.06 per ring", unit: "Ring", pricePerUnit: { USD: "0.06" } } } } } } } };
  let fetched = 0;
  const fetchFn = async () => (fetched++, new Response(JSON.stringify(offer)));
  const d = await download("https://pricing.test/offers/v1.0/aws/AmazonBells/current/eu-west-2/index.json", { dir, fetchFn });
  await download("https://pricing.test/offers/v1.0/aws/AmazonBells/current/eu-west-2/index.json", { dir, fetchFn });
  assert.equal(fetched, 1, "a file under a day old is not fetched again");
  const products = new Map();
  const rows = [];
  const meta = await scanOffer(d.file, { onProduct: (sku, p) => products.set(sku, p), onTerms: (sku, terms) => { const p = products.get(sku); for (const term of Object.values(terms)) for (const dim of Object.values(term.priceDimensions)) rows.push(shape({ p: { family: p.productFamily, usagetype: p.attributes.usagetype, operation: null, attrs: p.attributes }, d: dim, term })); } });
  assert.equal(meta.publicationDate, "2026-11-30");
  assert.deepEqual(rows, [{ usagetype: "EU-BellRing", operation: null, family: "Bell", description: "$0.06 per ring", unit: "Ring", usd: 0.06, usdText: "0.06", effective: "2026-11-01", attributes: { tone: "low" } }]);
});
