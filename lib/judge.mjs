// The questions Jev answers, and the code that decides from its answers. Kept together so the
// wording and the thresholds are reviewed side by side.
//
// Per claim, one request: the claim, what its words refer to when it needs that, and the passages
// code picked from its sources. One Noul per passage asks whether that passage backs the claim (each
// fact stated in it, or following directly from it); with several passages, one more asks whether
// they back it together (a claim that joins two cited facts). Code takes the highest and decides with
// a yes band and a no band; anything between is unsure.
//
// Tried and removed (2 Dec 2026, 38 labelled sentences): a second Noul per passage, "does it say
// something different about the same thing", meant to keep "not supported" for sources that disagree.
// It passed 0.7 on 2 of 16 supported sentences and stayed below it on 19 of 22 misstated ones, so it
// decided nothing well.

export const YES = 0.7;
export const NO = 0.3;
export const MAX_PASSAGES = 8;

const CONTEXT_NOTE = "`context` only says what words in `claim` refer to. Judge `claim` alone.";

const SUPPORT = {
  true: "Each fact in `claim` is stated in the passage or follows directly from it: the same numbers, names, limits, scope, conditions and who does what.",
  false: "The passage lacks a fact `claim` states, gives it for a wider or narrower case, says the opposite, or gives another number, name, limit or condition.",
};

export function supportQuestion(id, withContext = false) {
  return {
    type: "noul",
    instructions: {
      question: `Does \`passages.${id}.text\` back what \`claim\` says?`,
      focus: "Each fact in `claim` must be stated in the passage or follow directly from it. Wording may differ; facts, scope and numbers may not.",
      ...(withContext ? { note: CONTEXT_NOTE } : {}),
    },
    criteria: SUPPORT,
  };
}

export function togetherQuestion(withContext = false) {
  return {
    type: "noul",
    instructions: {
      question: "Do the passages in `passages`, read together, back what `claim` says?",
      focus: "Each fact in `claim` must be stated in a passage or follow directly from them. Wording may differ; facts, scope and numbers may not.",
      ...(withContext ? { note: CONTEXT_NOTE } : {}),
    },
    criteria: {
      true: "Between them the passages state each fact in `claim`, or it follows directly from them: the same numbers, names, limits, scope, conditions and who does what.",
      false: "The passages lack a fact `claim` states, give it for a wider or narrower case, say the opposite, or give another number, name, limit or condition.",
    },
  };
}

/** Where a passage sits, as Jev sees it: the source's name, then its heading or lines. */
const placeOf = (p) => [p.label ?? p.source, p.under, p.rows ? null : p.from ? `lines ${p.from}-${p.to}` : null].filter(Boolean).join(", ");

/** The request for one claim: {state, questions}. passages: [{source, label?, under?, from?, to?, text}]. */
export function request(claim, passages, context) {
  const ps = {};
  const questions = {};
  passages.forEach((p, i) => {
    const id = `P${i + 1}`;
    ps[id] = { source: placeOf(p), text: p.text };
    questions[id] = supportQuestion(id, !!context);
  });
  if (passages.length > 1) questions.together = togetherQuestion(!!context);
  return { state: { claim, ...(context ? { context } : {}), passages: ps }, questions };
}

const conf = (n) => Math.round(Math.abs(2 * n - 1) * 100) / 100;

/** Decide from Jev's answers: the best passage (or all together) decides. */
export function decide(answers, passages) {
  const nouls = Object.fromEntries(Object.entries(answers).map(([id, a]) => [id, a.noul]));
  const [id, noul] = Object.entries(nouls).sort((a, b) => b[1] - a[1])[0];
  const passage = /^P\d+$/.test(id) ? passages[Number(id.slice(1)) - 1] : null;
  const verdict = noul >= YES ? "supported" : noul <= NO ? "unsupported" : "unsure";
  return { verdict, noul, confidence: conf(noul), decidedBy: id, passage, nouls, ...(verdict === "unsure" ? { reason: "Jev cannot tell whether the passages back this" } : {}) };
}
