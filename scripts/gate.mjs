export const meta = {
  purpose:
    "The citation check a note must pass before it is pushed or merged, in one call: links to repository files name a commit and not a branch, and no cited sentence is unsupported by its source. Reads the repository's .ask-kit/cite.json (pinned, citations); parameters override it. Fails (exit 1 from `ask-kit run`) when a part fails, saying what to fix. A part that cannot run here (no Jev key, no answer from Jev) is reported as not run and does not fail. Unsure citations are printed, not failed.",
  params: {
    path: "the note (required)",
    pinned: 'repositories whose file links must name a commit: ["owner/repo"], ["*/repo"] for any owner, or ["*"] for every GitHub repository (default)',
    citations: "false to skip the citation check and check only the links",
    base: "the branch whose .ask-kit/cite.json applies when the note's branch has none (default origin/main)",
    fail: "false to return the result instead of failing (default true)",
    text: "false to return an object instead of the report (default true)",
  },
  returns: "the report as text, or {root, settings, note, ok, parts:[{name, status: pass|fail|not run, summary, detail, why?, result}]}",
  example: 'await scripts.run("gate", { path: "docs/design.md" })',
};

export default async function ({ cite }, { path, pinned, citations, base, fail = true, text = true } = {}) {
  const r = await cite.gate({ path, base, pinned: pinned == null ? undefined : [].concat(pinned), citations });
  if (fail && !r.ok) throw new Error(cite.gateText(r));
  return text ? cite.gateText(r) : r;
}
