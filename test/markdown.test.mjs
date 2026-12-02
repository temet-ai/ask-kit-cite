import test from "node:test";
import assert from "node:assert/strict";
import { parseNote, parseSentence, sentences, claimText, links, definitions } from "../lib/markdown.mjs";

const NOTE = `---
title: The Night Watch
---

# The Night Watch

## What it does

**Patrols.** The Watch patrols the Shades after dark ([duty roster][roster], checked 2026-11-30). It answers to the Patrician ([charter](https://example.test/charter#oversight), checked 2026-11-30).

The Watch House is on Pseudopolis Yard. It has a lamp over the door ([the yard][yard], checked 2026-11-30).

- Sergeants keep the roster, e.g. the night shift's, and sign it off ([roster][roster]; [orders][orders], checked 2026-11-30).
- No curfew bell exists in the code (\`grep\` for \`curfew_bell\` at \`abc1234\`, 2026-11-30), as the charter describes ([charter][charter], checked 2026-11-30).
- \`watch-cli roster --shift night --sign\` ([cli docs][cli], checked 2026-11-30).

Our code lives in [\`watch/house\`](https://github.com/watch/house) (1 December 2026).

| Post | Hours | Source |
| --- | --- | --- |
| Gate | Dusk to dawn ([roster][roster], checked 2026-11-30) | roster |

The Watch keeps a dragon[^1].

\`\`\`
[not]: https://example.test/in-code
\`\`\`

## Sources

- [Some list item](https://example.test/listed)

[^1]: The dragon register, https://example.test/dragons
[roster]: https://example.test/roster
[orders]: https://example.test/orders
[yard]: https://example.test/yard
[charter]: https://example.test/charter
[cli]: https://example.test/cli
`;

test("each cited sentence of a note becomes a claim with its sources resolved", () => {
  const { claims } = parseNote(NOTE);
  const by = (s) => claims.find((c) => c.claim.startsWith(s));
  assert.deepEqual(by("The Watch patrols").sources, ["https://example.test/roster"]);
  assert.equal(by("The Watch patrols").claim, "The Watch patrols the Shades after dark");
  assert.equal(by("The Watch patrols").line, 9);
  assert.deepEqual(by("It answers").sources, ["https://example.test/charter#oversight"]);
  assert.match(by("It answers").context, /patrols the Shades/, "a claim that starts with 'It' carries the sentence before it");
  assert.deepEqual(by("Sergeants keep").sources, ["https://example.test/roster", "https://example.test/orders"]);
  assert.equal(by("Sergeants keep").claim, "Sergeants keep the roster, e.g. the night shift's, and sign it off", "an abbreviation does not end a sentence");
  assert.deepEqual(by("The Watch keeps a dragon").sources, ["https://example.test/dragons"], "a footnote's URL is the source");
  assert.ok(!claims.some((c) => c.sources.includes("https://example.test/listed")), "a Sources section is not checked");
  assert.ok(!claims.some((c) => c.sources.includes("https://example.test/in-code")), "code blocks are not read");
  assert.ok(!claims.some((c) => /^Patrols\.?$/.test(c.claim)), "a bold lead is not a claim");
});

test("an uncited sentence right before a cited one is carried to that citation", () => {
  const { claims } = parseNote(NOTE);
  const carried = claims.find((c) => c.claim.startsWith("The Watch House is on"));
  assert.equal(carried.carried, true);
  assert.deepEqual(carried.sources, ["https://example.test/yard"]);
});

test("a table cell's claim names its row and column as context", () => {
  const { claims } = parseNote(NOTE);
  const cell = claims.find((c) => c.block === "table");
  assert.equal(cell.claim, "Dusk to dawn");
  assert.equal(cell.context, "table row Gate, Hours");
});

test("claims a passage cannot back are marked, not dropped", () => {
  const { claims } = parseNote(NOTE);
  assert.match(claims.find((c) => c.claim.startsWith("No curfew bell")).skip, /search of the code/);
  assert.match(claims.find((c) => c.claim.startsWith("`watch-cli")).skip, /command or code/);
  assert.match(claims.find((c) => c.claim.startsWith("Our code lives")).skip, /names a repository/);
});

test("a sentence given alone is split, and reference links resolve from refs", () => {
  const cs = parseSentence("The bell rings at six. It rings twice on feast days ([bells][b], checked 2026-11-30).", { b: "https://example.test/bells" });
  assert.equal(cs.length, 2);
  assert.equal(cs[0].claim, "The bell rings at six.");
  assert.equal(cs[0].carried, true);
  assert.equal(cs[1].claim, "It rings twice on feast days");
  assert.deepEqual(cs[1].sources, ["https://example.test/bells"]);
});

test("sentences split after a bold lead and not inside brackets or code", () => {
  assert.deepEqual(
    sentences("**One.** Two e.g. three. Then (a. B) x. `a. B` y. Done!").map((s) => s.text),
    ["**One.**", "Two e.g. three.", "Then (a. B) x.", "`a. B` y.", "Done!"],
  );
});

test("claim text keeps code ticks and link text and drops the citation", () => {
  assert.equal(claimText("The `round()` rule is [documented](https://x.test/a) ([docs](https://x.test/b), checked 2026-11-30)."), "The `round()` rule is documented.");
});

test("links of every kind are found with their addresses", () => {
  const refs = definitions(["[a]: https://x.test/a", "[B c]: <https://x.test/b> \"title\""]).refs;
  const ls = links("see [one][a], [B c][], [a], <https://x.test/c>, https://x.test/d and [two](https://x.test/e)", refs);
  assert.deepEqual(ls.map((l) => l.url), ["https://x.test/a", "https://x.test/b", "https://x.test/a", "https://x.test/c", "https://x.test/d", "https://x.test/e"]);
});
