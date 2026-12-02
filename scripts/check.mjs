export const meta = {
  purpose:
    "Whether one cited source supports one sentence: reads the source (a web page; a file in a git repository at a commit, from a local clone, gh or the raw file; an AWS Price List offer file), picks the passages most likely to bear on the sentence, asks Jev one Noul per passage (does this passage state what the sentence says) and decides in code: supported (noul >= 0.7), unsupported (noul <= 0.3) or unsure between. Returns the verdict, Jev's noul and confidence, and the passage that decided.",
  params: {
    sentence: "the sentence, as markdown; its citation parenthesis, if it has one, is removed before judging",
    source:
      "the address to check it against, or a list of them: a URL (https://...), a GitHub file at a commit (https://github.com/<owner>/<repo>/blob/<sha>/<path>#L10-L20), git:<folder or owner/repo>@<ref>:<path>#L10-L20, an AWS Price List file (https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<Offer>/current/<region>/index.json) or aws-price:<Offer>/<region>, or a path beside base. Left out, the links in the sentence are its sources",
    refs: "optional {label: url} for reference-style links ([text][label]) in the sentence",
    context: "optional: the sentence before it, when the sentence's words (it, this, the same) refer back",
    base: "optional folder that relative paths and the search for a local clone start from (default the caller's folder)",
  },
  returns:
    "{claim, sources, verdict: supported|unsupported|unsure|skipped, noul, confidence, decidedBy, passage: {source, where, why, text}, nouls, model, unread?, reason?, warning?}, or {sentence, claims: [...]} when the sentence holds several citation groups",
  example:
    'await scripts.run("check", { sentence: "round() rounds a value halfway between two integers to the even one.", source: "https://docs.python.org/3/library/functions.html#round" })',
};

export default async function ({ cite }, { sentence, source, sources, refs, context, base } = {}) {
  return cite.check({ sentence, source, sources, refs, context, base });
}
