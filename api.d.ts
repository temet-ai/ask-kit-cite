interface Passage { source: string; where: string; why?: string; text: string }
interface Verdict {
  claim: string;                    // the sentence's words with its citation removed
  context?: string;                 // what its words refer to, when it needs that
  sources: string[];                // the addresses checked
  verdict: "supported" | "unsupported" | "unsure" | "skipped";
  noul: number | null;              // Jev's answer for the deciding passage, 0 to 1
  confidence: number | null;        // |2 * noul - 1|: 0 is a coin toss, 1 is certain
  decidedBy?: string;               // "P1".."P8", or "together" when the passages together decided
  passage?: Passage | { source: "the passages together"; passages: Passage[] };
  nouls?: Record<string, number>;   // every passage's answer
  model?: string;
  unread?: { source: string; error: string; tried?: string[] }[];   // sources that could not be read
  skipped?: { source: string; why: string }[];                      // links to headings in the same note
  reason?: string;                  // why it is unsure or skipped (no source read, a carried sentence, a table cell, a search claim, mostly code)
  warning?: string;                 // supported, but by lines outside the ones the citation names
  ms: number;
}

declare const cite: {
  // One sentence against one source or several. source: a URL; https://github.com/<o>/<r>/blob/<sha>/<path>#L1-L9;
  // git:<folder or owner/repo>@<ref>:<path>#L1-L9; an AWS Price List URL or aws-price:<Offer>/<region>; a path.
  // Without source, the links in the sentence are its sources (refs resolves [text][label] links).
  // Decides supported at noul >= thresholds.yes, unsupported at noul <= thresholds.no, else unsure.
  check(o: { sentence: string; source?: string | string[]; sources?: string[]; refs?: Record<string, string>; context?: string; base?: string }): Promise<Verdict | { sentence: string; claims: Verdict[] }>;

  // Every cited sentence of a markdown note, checked. only: line numbers to check.
  note(path: string, o?: { only?: number | number[] }): Promise<{
    note: string; claims: number; supported: number; skipped: number;
    unsupported: (Verdict & { line: number; section: string; sentence: string })[];
    unsure: (Verdict & { line: number; section: string; sentence: string })[];
    warnings: { line: number; claim: string; warning: string }[];
    thresholds: { supported: string; unsupported: string }; model: string; ms: number; costUsd: number;
  }>;

  // The cited claims a note holds, unchecked. carried: an uncited sentence checked against the citation after it;
  // skip: why no passage can back it (it is then reported as skipped, not sent to Jev).
  claims(path: string): { line: number; section: string; block: string; sentence: string; claim: string; context?: string; sources: string[]; cited: string[]; carried?: boolean; skip?: string }[];

  // A source as the kit reads it: {ok, kind, address, text? | passages?, title?, lines?, fragment?, via, error?}. Never throws.
  read(address: string, o?: { base?: string; claim?: string }): Promise<any>;

  // The passages the kit would send to Jev for a sentence and its sources, without asking Jev.
  passages(sentence: string, address: string | string[], o?: { base?: string }): Promise<(Passage & { score: number; from?: number; to?: number; under?: string })[]>;

  // Links in a file to files of the named repositories ("owner/repo", "*/repo" for any owner, or "*" for all) whose ref is not a commit.
  unpinned(path: string, repos?: string[]): { line: number; repo: string; ref: string; link: string }[];

  // The note check: scope (git kit), slop-lint (writing kit), pinned links, citations. Settings from the repository's .ask-kit/cite.json,
  // o over them. A part that cannot run here is "not run" and does not fail. ok is false when any part fails.
  gate(o?: { path?: string; base?: string; notes?: string; maxFiles?: number; pinned?: string[]; lint?: "info" | "warn" | "error" | "off"; citations?: boolean }): Promise<{
    root: string; settings: string | null; base: string; note: string | null; ok: boolean;
    parts: { name: "settings" | "scope" | "writing" | "pinned links" | "citations"; status: "pass" | "fail" | "not run"; summary?: string; detail?: string | null; why?: string; result?: any }[];
  }>;
  gateText(r: object): string;    // the gate's result as the report a person reads
  gateSettings(): { file: string | null; values: object; error?: string };

  thresholds: { yes: number; no: number };
  model: string;   // the Jev model it calls
  key: string;     // where the OpenRouter key is read from, in words (never the key)
};
