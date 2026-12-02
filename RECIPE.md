# Recipe: cite kit

## What it answers

Whether a cited source says what a sentence says: supported, not supported or unsure, with the
passage checked and the judge's confidence. Given a markdown note, which of its cited sentences
misstate their sources. It changes nothing.

## What it needs

- `git`. `gh`, signed in, for repository files with no local clone.
- An OpenRouter key, named by settings: `JEV_KEY_FILE` (a `KEY=value` file) and `JEV_KEY_VAR`
  (the name in it), else the variable `JEV_KEY_ENV` names (default `OPENROUTER_API_KEY`).
- `pdftotext` (poppler) for cited PDFs. Nothing else: the kit reads every source with its own code.

## What it reads and runs

- Web pages with `lib/http.mjs` (GET over http and https, redirects, a timeout, a 20 MB cap, the
  `HTTPS_PROXY`/`NO_PROXY` variables, and no address on this machine or a private network) and
  `lib/html.mjs` (HTML to Markdown with no dependency: navigation, forms and buttons dropped, each
  dropped element closed only by its own end tag, so a minified page whose list items have no end
  tags is still read past its breadcrumbs). JSON is pretty-printed; a PDF goes through `pdftotext`;
  a page with almost no text in its HTML is reported as drawn by JavaScript.
- Repository files with `git show <ref>:<path>` in a local clone, then `git show origin/<ref>:<path>`,
  then `gh api repos/<o>/<r>/contents/<path>?ref=<ref>` with the raw media type, then
  raw.githubusercontent.com. A clone is found from `CITE_REPOS`, else among the folders beside the
  repository the note is in (and beside its main checkout when the note is in a worktree), by
  matching `git remote -v` against `github.com/<owner>/<repo>`. Folder pages: `git ls-tree` and
  the README, or `gh api` trees and readme.
- Price List files with `lib/prices.mjs`: the region index and the region file from
  `https://pricing.us-east-1.amazonaws.com`, streamed to `<ask-kit state>/cite/pricelist` and kept a
  day, then read by a small streaming JSON scanner (`scanOffer`) one product and one on-demand term
  at a time, each price dimension shaped into a row (`shape`).
- Files on disk relative to the note's folder.
- Sends each claim, its context and up to 8 passages to `POST https://openrouter.ai/api/alpha/decisions`
  with the key in the `authorization` header. The key is read at each call, never returned or
  logged; error text has it replaced with `***`.

## Rebuild it from an empty folder

`ask-kit.toml` with one `module` source named `cite` (`cite.mjs`, `api.d.ts`), the settings above
plus `WORKDIR` (detected as the node process's folder), `JEV_MODEL`, `JEV_CONCURRENCY`,
and `CITE_REPOS`, and `reads = ["git show", "gh api repos"]`.

`lib/markdown.mjs` parses a note: front matter, code fences, headings, reference definitions and
footnotes, and a Sources or References section are not claims. Paragraphs, list items and table
cells are split into sentences (never inside brackets, parentheses or code; not after common
abbreviations; a bold lead ends a sentence). A citation group is a parenthesis that holds links;
each group backs the words between it and the group before. A sentence with no group but a link
or footnote is one claim. An uncited sentence of five words or more directly before a cited one
in the same block is a `carried` claim with that citation's sources. A claim that starts with a
referring word or holds a pronoun gets the sentence before it as `context`; a table cell gets its
row label and column header. A claim is marked `skip` when its parenthesis cites a code search
(`grep`, `rg`, `searched`), when code spans are 65% or more of it, or when it cites only a
repository or folder page with no "checked" date.

`lib/passages.mjs` cuts prose into passages of about 1,400 characters under their heading trail,
and code into 40-line windows every 30 lines. It ranks them with BM25 over the claim's terms
(numbers weigh 2.5, dotted or dashed names 1.8), plus 20 times the share of a quoted phrase a
passage holds. `pick` takes, in order: the cited lines whole (60 or fewer) or their two best
windows; the best passage under the `#fragment` heading, or, when the anchor names a term rather than a heading, the entry that starts with that term (to the next heading, about 2,400 characters); the best passage if none yet; one passage
for each exact string of the claim (a quoted phrase or a code span, spacing ignored) not yet held;
then the best of the rest, up to 5 for one source or 3 each for several.

`lib/judge.mjs` asks one Noul per passage, "Does `passages.P1.text` back what `claim` says?", with
criteria naming the facts that must match (numbers, names, limits, scope, conditions, who does
what), and with several passages one more, "Do the passages in `passages`, read together, back what
`claim` says?". Code takes the highest answer: 0.7 or more supported, 0.3 or less not supported,
else unsure. Confidence is `|2n - 1|`.

`cite.mjs` reads every source, picks passages, makes one Jev request per claim (6 at a time for a
note), and turns not supported into unsure when a source could not be read, when the claim was
carried, or when it is a table cell. It adds a warning when support came from outside the cited
lines. `report()` writes the text a person reads. Scripts: `check` (one sentence) and `note`
(`path`, `only`, `text`, `fail`: with `fail` the shot throws the report when any sentence is not
supported).

`lib/pins.mjs` finds links to repository files whose ref is not 7 to 40 hex characters, for named
repositories (`owner/repo`, `*/repo`) or all. `lib/gate.mjs` is the citation check: it reads
`.ask-kit/cite.json` at the repository root (from the base branch when the working tree has none;
parameters over it), then runs the pin check and `note` on the named note. When every sentence is
unsure because Jev could not be asked, the citations part is "not run", never a failure. Script
`gate` (`path`, `pinned`, `citations`, `base`; `fail` and `text` default to true).

Tests: `test/markdown.test.mjs` (the parser), `test/passages.test.mjs` (picking),
`test/cite.test.mjs` (verdicts, notes, key handling, sources over a temporary git repository and a
stand-in price reader, with a stand-in for Jev; the page reader over stand-in responses, the
dropped-nav page among them; the price file download and scan; pinned links; the citation check
over a temporary repository).

## Bench

`bench/questions.json`: two sentences against a public documentation page (one it states, one it
contradicts), one against a file at a commit in a public repository, and one script run.
