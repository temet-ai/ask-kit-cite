# ask-kit-cite

An [ask-kit](https://github.com/temet-ai/ask-kit) kit that checks whether a cited source says what
a sentence says. Give it a sentence and the address it cites, or a markdown note, and it answers
supported, not supported or unsure for each cited sentence, with the passage of the source it
checked against and the judge's confidence.

Code does the reading and the deciding. It fetches the source, picks the passages most likely to
hold the fact, and asks [Jev](https://docs.typesafe.ai/models) (TypeSafe's judgment model, through
OpenRouter) one narrow question per passage: does this passage back what the sentence says. Jev
answers with a probability; code turns it into a verdict.

Questions it answers:

- Does this page say what my sentence says?
- Does this file, at this commit, back this sentence?
- Which sentences of this design note misstate their sources?
- Is this note ready to push: does the branch change only the note, does slop-lint pass, do its
  links to repository files name a commit, and is every cited sentence supported?

## Install

You need [ask-kit](https://github.com/temet-ai/ask-kit#set-it-up), `git`, an OpenRouter key, and two
other kits for some sources: [ask-kit-web](https://github.com/temet-ai/ask-kit-web) to read web
pages (without it pages are read as crude text) and
[ask-kit-aws](https://github.com/temet-ai/ask-kit-aws) for AWS Price List files. `gh`, signed in,
reads repository files when there is no local clone.

```sh
ask-kit kit install temet-ai/ask-kit-cite
```

The install shows what the kit reads and runs; add `--yes` to install it.

## Settings

Set these in ask-kit's config under `domains.cite.settings`, or as environment variables.

| Setting | What it is | Default |
|---|---|---|
| `JEV_KEY_FILE` | a `KEY=value` file that holds the OpenRouter key | none: the key comes from `JEV_KEY_ENV` |
| `JEV_KEY_VAR` | the key's name in that file | `OPENROUTER_API_KEY` |
| `JEV_KEY_ENV` | the environment variable that holds the key when there is no file | `OPENROUTER_API_KEY` |
| `JEV_MODEL` | the Jev model | `typesafe/jev-1.14-20261014` |
| `JEV_CONCURRENCY` | Jev requests at once when a note is checked | `6` |
| `CITE_REPOS` | local clones for repository sources, as `owner/repo=/path` pairs separated by commas | found beside the note's repository |
| `WEB_KIT_DIR`, `AWS_KIT_DIR`, `GIT_KIT_DIR`, `WRITING_KIT_DIR` | where the web, aws, git and writing kits are | beside this kit |

The kit reads the key from where the settings point at each call, so a changed key works without a
restart. It never returns, logs or copies the key.

## Scripts

Run them with no model, from an agent (`ask` with `do: "cite.check"` and `params`) or from a shell:

```sh
ask-kit run cite check sentence='round() rounds a value halfway between two integers to the even one.' \
  source='https://docs.python.org/3/library/functions.html#round'
ask-kit run cite note path="$PWD/docs/design.md" text=true
ask-kit run cite note path="$PWD/docs/design.md" text=true fail=true   # exits 1 when a sentence is not supported
```

- `check`: one sentence against one source or several. Without `source`, the links in the sentence
  are its sources; `refs` resolves reference-style links (`[text][label]`).
- `note`: every cited sentence of a markdown note. Returns the unsupported and unsure sentences,
  each with the passage that decided it.

A plain `ask` works too: "Does https://... say that ...?", or "Which sentences of docs/x.md
misstate their sources?".

## The note check

`gate` is the whole check a note must pass before it is pushed or merged, as one command for a
pre-push step, a CI job or a merge stage:

```sh
ask-kit run cite gate                       # the note is found among the branch's changes
ask-kit run cite gate path=docs/design.md   # or named
```

It runs four parts and reports each as passes, FAILS or not run:

| Part | What it checks | Which kit |
|---|---|---|
| scope | the branch changes only files matching `notes`, at most `maxFiles` of them, and the named note among them | git (`scope`) |
| writing | `slop-lint` finds nothing at the `lint` severity or above, as `slop-lint --fail-on` decides | writing (`gate`) |
| pinned links | every link to a file of a `pinned` repository (`github.com/<o>/<r>/blob/<ref>/...`, `tree`, `raw`, `raw.githubusercontent.com`) names a commit, not a branch: a branch link drifts from what the note cited | this kit |
| citations | no cited sentence is not supported by its source; unsure ones are printed, not failed | this kit (`note`) |

It exits 1 when a part fails, with what to fix under each. A part that cannot run here (a kit not
installed, `slop-lint` missing, no Jev key or no answer from Jev for any sentence) is reported as
not run and does not fail the check.

What differs per repository goes in `.ask-kit/cite.json` at its root; parameters (`base`, `notes`,
`max_files`, `pinned`, `lint`, `citations`) override it:

```json
{
  "notes": "^docs/[a-z0-9-]*\\.md$",
  "maxFiles": 1,
  "base": "origin/main",
  "pinned": ["owner/repo"],
  "lint": "error",
  "citations": true
}
```

A branch cut before the file was added reads it from the base branch. Without `notes` or
`maxFiles` the scope part is not run and `path` must name the note. `pinned`
takes `owner/repo`, `*/repo` (that repository under any owner, so its forks too) or `*`, and
defaults to `["*"]`, every GitHub repository; `lint: "off"` and `citations: false` turn a part off.

## What a source can be

- A web page: read through the web kit and converted to Markdown.
- A file at a commit: `https://github.com/<owner>/<repo>/blob/<sha>/<path>#L10-L20`, or
  `git:<folder or owner/repo>@<ref>:<path>#L10-L20`. Read with `git show <ref>:<path>` in a local
  clone, else `gh api`, else the raw file. A clone is found among the folders beside the note's
  repository (and beside its main checkout, when the note is in a worktree) by its `origin` remote.
- A repository or folder page on GitHub: its file list and README.
- An AWS Price List file (`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<Offer>/current/<region>/index.json`,
  or `aws-price:<Offer>/<region>`): the price rows that share the sentence's words and numbers.
- A path, read from disk beside the note, with `#heading` taken as the section to look in.

## How a note is read

A citation is a link inside a parenthesis after the words it backs, `(source, checked 2026-12-01)`,
a footnote, or, in a sentence with neither, a link in the sentence. Each citation backs the words
between it and the one before. An uncited sentence right before a cited one in the same paragraph,
list item or table cell is checked against that citation; when it is not backed, it is listed as
unsure, not failed, since it has no citation of its own. A table cell's row and column go to Jev as
context.

Skipped: front matter, code blocks, headings, a Sources or References section, links to headings
in the same note, a sentence that names a repository in passing, a claim that rests on a search of
the code (`(grep for ...)`), and a claim that is mostly a command or code.

## Verdicts

| Verdict | When |
|---|---|
| supported | Jev's answer for the best passage, or for all passages together, is 0.7 or more |
| not supported | the best answer is 0.3 or less |
| unsure | anything between; a source that could not be read; a carried sentence that is not backed |
| skipped | a claim no passage could back (see above) |

Confidence is `|2 × noul − 1|`: 0 is a coin toss, 1 is certain.

## What it can change

Nothing. It reads web pages, repository files and price lists, and sends each claim with its
passages to OpenRouter's decisions endpoint. That text leaves the machine: do not point it at
sources you may not send to OpenRouter.

## Costs

Jev is billed on input tokens. A sentence costs about USD 0.0002; a note of 160 cited sentences
cost USD 0.024 and took 15 seconds.

## How well it works

Measured on 38 sentences from the first reviews of one project's design notes: 22 that a reviewer
said misstate their cited source, and 16 that a later reviewer checked and passed. Each was run once.

| | right | wrong | unsure |
|---|---|---|---|
| misstated (22) | 11 | 6 | 5 |
| checked and passed (16) | 10 | 3 | 3 |

Of the 14 sentences it called not supported, 11 were misstated. The 6 misstated sentences it
passed are close to their source but widen or shift it: a default stated as a rule, a rollout
stated as done, a rule for one kind of policy stated for all, a reset to defaults stated as a
removal, or one team's step given to another.

On one whole note that had already passed review (160 cited sentences), it called 9 not supported.
Checked against the sources by a separate reader, 5 of them state something their source does not
say (a fact the source lacks, a wrong count, a wrong subnet size), 3 are false alarms (two join
facts from several examples on one long page, one states an absence the cited page cannot show),
and one compares the source with something it does not describe. It listed 30 as unsure (5 table
cells, 4 uncited sentences, 21 that Jev could not call) and skipped 9.

Jev's answers vary a little between runs, as TypeSafe's guidance says, so a sentence that scores
near 0.3 or 0.7 can change verdict from one run to the next.

## Tests

```sh
npm test
```

The tests use a stand-in for Jev and need no key or network.

## Licence

MIT.
