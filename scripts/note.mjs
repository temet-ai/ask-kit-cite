import { report } from "../cite.mjs";

export const meta = {
  purpose:
    "Check every sentence of a markdown note that carries a citation (an inline or reference-style link in a parenthesis after the words it backs, a footnote, or a link in the sentence itself) against its cited sources, the way `check` does one, and list the unsupported and unsure ones with the passage that decided. This is the list to fix before the note is pushed.",
  params: {
    path: "the note's path (absolute, or relative to the caller's folder)",
    only: "optional line number or list of line numbers to check (a sentence's line is the line its paragraph, list item or table row starts on)",
    text: "true to return the report as text a person reads instead of an object",
    fail: "true to fail (the shot ends in an error, `ask-kit run` exits 1) when any sentence is unsupported; unsure ones are listed, not failed",
  },
  returns:
    "{note, claims, supported, unsupported: [{line, sentence, claim, noul, confidence, passage, ...}], unsure: [...], skipped, warnings, thresholds, model, ms, costUsd}, or the same as text with text: true",
  example: 'await scripts.run("note", { path: "docs/design.md", text: true })',
};

export default async function ({ cite }, { path, only, text = false, fail = false } = {}) {
  if (!path) throw new Error("note needs path: the markdown note to check");
  const r = await cite.note(path, { only });
  if (fail && r.unsupported.length) throw new Error(report(r));
  return text ? report(r) : r;
}
