import test from "node:test";
import assert from "node:assert/strict";
import { pick, rank, prosePassages, linePassages, quotes, slug } from "../lib/passages.mjs";

const PAGE = `# City Watch handbook

## Night shift

The night shift starts at dusk and ends at dawn. Two constables walk each beat.

## Bells

The bell in the Watch House rings at six. On feast days it rings twice.

## Pay

A constable is paid thirty dollars a month, and a sergeant forty-five.
`;

test("prose passages keep their heading trail and line numbers", () => {
  const ps = prosePassages(PAGE);
  const bells = ps.find((p) => p.text.includes("rings at six"));
  assert.equal(bells.under, "City Watch handbook > Bells");
  assert.equal(bells.from, 9);
});

test("the passage that shares the claim's rare words and numbers ranks first", () => {
  const [best] = pick("A constable earns thirty dollars a month", { kind: "url", text: PAGE }, { max: 2 });
  assert.match(best.text, /thirty dollars/);
});

test("a passage holding a quoted phrase of the claim ranks first", () => {
  assert.deepEqual(quotes('The handbook says "it rings twice" on feast days'), ["it rings twice"]);
  const ranked = rank('The handbook says "it rings twice"', prosePassages(PAGE)).sort((a, b) => b.score - a.score);
  assert.match(ranked[0].text, /rings twice/);
  assert.equal(ranked[0].quoted, true);
});

test("a fragment that names a heading puts that heading's passage first", () => {
  const [first] = pick("the shift and the beat", { kind: "url", text: PAGE, fragment: slug("Night shift") }, { max: 2 });
  assert.equal(first.why, "under #night-shift");
});

const CODE = Array.from({ length: 120 }, (_, i) => (i === 99 ? 'resource "bell" "watch_house" { rings_at = "six" }' : `# line ${i + 1}`)).join("\n");

test("cited lines come first, and the best passage outside them is still offered", () => {
  const ps = pick("the watch house bell rings at six", { kind: "file", path: "bells.tf", text: CODE, lines: [10, 20] }, { max: 3 });
  assert.equal(ps[0].why, "the cited lines");
  assert.deepEqual([ps[0].from, ps[0].to], [10, 20]);
  const outside = ps.find((p) => p.why === "best match outside the cited lines");
  assert.ok(outside.from <= 100 && outside.to >= 100, "the line that holds the fact is offered");
});

test("a long cited range is cut into windows and the best ones kept", () => {
  const ps = linePassages(CODE, { from: 1, to: 120 });
  assert.ok(ps.length >= 3);
  assert.ok(ps.every((p) => p.to - p.from < 40));
});

test("an anchor that names a term, not a heading, puts that term's entry first, whole", async () => {
  const { termPassage } = await import("../lib/passages.mjs");
  const DOC = "# Built-in bells\n\n**ring**(*times*)\n\nRing the bell.\n\n**toll**(*times*, *slowly=False*)\n\nToll the bell. If *slowly* is true, wait a minute between strokes.\n\n**zing**()\n";
  const t = termPassage(DOC, "toll");
  assert.equal(t.from, 7);
  assert.match(t.text, /wait a minute/);
  const [first] = pick("toll waits a minute between strokes when slowly is set", { kind: "url", text: DOC, fragment: "toll" }, { max: 2 });
  assert.equal(first.why, "at #toll");
});
