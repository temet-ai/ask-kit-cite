// Links to a repository's files that name a branch instead of a commit. The file behind such a link
// can change after the note cites it, so the citation drifts: what the reader opens is not what the
// writer read.

const LINK = /(?:github\.com\/([\w.-]+)\/([\w.-]+)\/(?:blob|tree|raw)\/|raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/)([^/)#\s]*)/g;
const SHA = /^[0-9a-f]{7,40}$/;

// The links in a text to files of the named repositories whose ref is not a commit: [{line, repo, ref, link}].
// repos: "owner/repo" names, "*/repo" for a repository of that name under any owner (its forks), or "*" for
// every GitHub repository. Every line is read, code blocks and reference definitions included, since a
// link there is followed as well.
export function unpinned(text, repos = ["*"]) {
  const want = [].concat(repos).filter(Boolean).map((r) => String(r).toLowerCase());
  const any = want.includes("*");
  const out = [];
  String(text)
    .split("\n")
    .forEach((line, i) => {
      for (const m of line.matchAll(LINK)) {
        const owner = m[1] ?? m[3];
        const repo = m[2] ?? m[4];
        const full = `${owner}/${repo}`.toLowerCase();
        if (!any && !want.includes(full) && !want.includes(`*/${repo.toLowerCase()}`)) continue;
        if (!SHA.test(m[5])) out.push({ line: i + 1, repo: `${owner}/${repo}`, ref: m[5], link: m[0] });
      }
    });
  return out;
}
