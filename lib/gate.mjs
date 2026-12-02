// The citation check a note must pass before it is pushed or merged, as one call: links to a
// repository's files name a commit, not a branch, and no cited sentence is unsupported by its source.
// A repository sets which repositories' links must be pinned in a small file, .ask-kit/cite.json;
// parameters override it.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { unpinned } from "./pins.mjs";

export const CONFIG_FILE = ".ask-kit/cite.json";
export const DEFAULTS = { base: "origin/main", pinned: ["*"], citations: true };
const KEYS = Object.keys(DEFAULTS);

/**
 * The repository's settings for the check: {file, values}, or {file, error} when the file is not valid JSON. A branch cut
 * before the file was added reads it from `base`, so it is checked with the repository's settings all the same.
 */
export function readConfig(root, base = DEFAULTS.base) {
  let file = CONFIG_FILE;
  let raw;
  try {
    raw = fs.readFileSync(path.join(root, CONFIG_FILE), "utf8");
  } catch {
    try {
      raw = execFileSync("git", ["-C", root, "show", `${base}:${CONFIG_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      file = `${CONFIG_FILE} on ${base}`;
    } catch {
      return { file: null, values: {} };
    }
  }
  try {
    const v = JSON.parse(raw);
    const unknown = Object.keys(v).filter((k) => !KEYS.includes(k));
    return { file, values: Object.fromEntries(Object.entries(v).filter(([k]) => KEYS.includes(k))), ...(unknown.length ? { unknown } : {}) };
  } catch (e) {
    return { file, values: {}, error: `${file} is not valid JSON: ${e.message}` };
  }
}

const toplevel = (dir) => {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

export function makeGate({ cite, report, settings = {} }) {
  const workdir = path.resolve(settings.WORKDIR || process.cwd());

  function pinPart(o, file) {
    const list = unpinned(fs.readFileSync(file, "utf8"), o.pinned);
    const which = [].concat(o.pinned).includes("*") ? "GitHub repositories" : [].concat(o.pinned).join(", ");
    return { name: "pinned links", status: list.length ? "fail" : "pass", summary: list.length ? `${list.length} link(s) name a branch, not a commit` : `every link to a file of ${which} names a commit`, detail: list.length ? `Link these files at a commit, not a branch:\n${list.map((u) => `line ${u.line}: ${u.link}`).join("\n")}` : null, result: list };
  }

  async function citePart(file) {
    try {
      const r = await cite.note(file);
      const n = r.unsupported.length;
      // Every sentence unsure because Jev could not be asked (no key, no network): the part did not run.
      const unasked = r.unsure.filter((u) => u.noul == null && /^(no OpenRouter key|Jev )/.test(u.reason ?? ""));
      if (unasked.length && unasked.length === r.claims - r.skipped) return { name: "citations", status: "not run", why: unasked[0].reason.slice(0, 300), result: r };
      return { name: "citations", status: n ? "fail" : "pass", summary: `${n} not supported, ${r.unsure.length} unsure, ${r.supported} supported, ${r.skipped} skipped`, detail: report(r), result: r };
    } catch (e) {
      return { name: "citations", status: "not run", why: String(e.message ?? e).slice(0, 300) };
    }
  }

  /** Check one note. params: path (required), base, pinned, citations (each but path overrides the repository's file). */
  async function gate(params = {}) {
    if (!params.path) throw new Error("name the note with path=");
    const root = toplevel(workdir) ?? workdir;
    const conf = readConfig(root, params.base ?? DEFAULTS.base);
    const given = Object.fromEntries(Object.entries(params).filter(([k, v]) => KEYS.includes(k) && v != null));
    const o = { ...DEFAULTS, ...conf.values, ...given };
    const file = path.resolve(workdir, params.path);
    if (!fs.existsSync(file)) throw new Error(`no such note: ${params.path}`);
    const out = { root, settings: conf.file, note: path.relative(root, file), parts: [] };
    if (conf.error) out.parts.push({ name: "settings", status: "fail", summary: conf.error, detail: conf.error });
    out.parts.push(pinPart(o, file), o.citations ? await citePart(file) : { name: "citations", status: "not run", why: "turned off with citations: false" });
    out.ok = !out.parts.some((p) => p.status === "fail");
    return out;
  }

  /** The result as text: one line per part, then what to fix in each part that fails, then the unsure citations. */
  function text(r) {
    const notRun = r.parts.filter((p) => p.status === "not run" && !/turned off/.test(p.why));
    const verdict = r.ok ? `PASSES${notRun.length ? ` (not run: ${notRun.map((p) => p.name).join(", ")})` : ""}` : `FAILS (${r.parts.filter((p) => p.status === "fail").map((p) => p.name).join(", ")})`;
    const lines = [`Citation check of ${r.note}${r.settings ? `, settings from ${r.settings}` : ""}: ${verdict}`];
    for (const p of r.parts) lines.push(`- ${p.name}: ${p.status === "pass" ? "passes" : p.status === "fail" ? "FAILS" : "not run"}${p.summary ? `: ${p.summary}` : ""}${p.why ? ` (${p.why})` : ""}`);
    for (const p of r.parts) if (p.detail && (p.status === "fail" || p.name === "citations")) lines.push("", `== ${p.name}`, p.detail);
    if (!r.ok) lines.push("", "Fix each part that fails, then run the check again.");
    return lines.join("\n");
  }

  return { gate, text, readConfig: () => readConfig(toplevel(workdir) ?? workdir) };
}
