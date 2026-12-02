export const meta = {
  purpose:
    "The whole check a note must pass before it is pushed or merged, in one call: the branch changes only its note (the git kit), slop-lint passes at a severity (the writing kit), links to repository files name a commit and not a branch, and no cited sentence is unsupported by its source. Reads the repository's .ask-kit/cite.json (notes, maxFiles, base, pinned, lint, citations); parameters override it. Fails (exit 1 from `ask-kit run`) when a part fails, saying what to fix; a part that cannot run here is reported and does not fail. Unsure citations are printed, not failed.",
  params: {
    path: "the note, optional: found among the branch's changes when the settings name `notes`",
    base: "the branch the pull request merges into (default origin/main)",
    notes: "a regular expression the note's path must match; set, the branch must change only files matching it",
    max_files: "the most files the branch may change (1 for one note per pull request)",
    pinned: 'repositories whose file links must name a commit: ["owner/repo"], or ["*"] for every GitHub repository (default)',
    lint: "info, warn or error: the slop-lint severity that fails (default error); off to skip",
    citations: "false to skip the citation check",
    fail: "false to return the result instead of failing (default true)",
    text: "false to return an object instead of the report (default true)",
  },
  returns: "the report as text, or {root, settings, base, note, ok, parts:[{name, status: pass|fail|not run, summary, detail, why?, result}]}",
  example: 'await scripts.run("gate", { path: "docs/design.md" })',
};

export default async function ({ cite }, { path, base, notes, max_files, pinned, lint, citations, fail = true, text = true } = {}) {
  const r = await cite.gate({ path, base, notes, maxFiles: max_files == null ? undefined : Number(max_files), pinned: pinned == null ? undefined : [].concat(pinned), lint, citations });
  if (fail && !r.ok) throw new Error(cite.gateText(r));
  return text ? cite.gateText(r) : r;
}
