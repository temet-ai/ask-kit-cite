// The whole check a note must pass before it is pushed or merged, as one call. Each part belongs to
// the kit that knows it: the scope of the branch to the git kit, the writing lint to the writing kit,
// pinned links and citations to this kit. A repository sets what differs per repository in a small
// file, .ask-kit/cite.json; parameters override it.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { kitFolder } from "./sources.mjs";
import { unpinned } from "./pins.mjs";

export const CONFIG_FILE = ".ask-kit/cite.json";
export const DEFAULTS = { base: "origin/main", notes: null, maxFiles: null, pinned: ["*"], lint: "error", citations: true };
const KEYS = Object.keys(DEFAULTS);
const LINT = ["info", "warn", "error", "off"];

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

export function makeGate({ cite, report, settings = {}, config = {}, kitDir, push = () => {}, importer = (f) => import(pathToFileURL(f).href) }) {
  const workdir = path.resolve(settings.WORKDIR || process.cwd());

  /** Another kit's module, or the reason it cannot be had. */
  async function otherKit(name, setting, file) {
    const dir = kitFolder(name, { setting, kitDir });
    if (!dir) return { why: `the ${name} kit is not installed here` };
    try {
      return { dir, mod: await importer(path.join(dir, file)) };
    } catch (e) {
      return { why: `the ${name} kit could not be loaded: ${String(e.message ?? e).slice(0, 200)}` };
    }
  }

  async function scopePart(o, rel) {
    const k = await otherKit("git", settings.GIT_KIT_DIR, "git.mjs");
    if (k.why) return { name: "scope", status: "not run", why: k.why };
    if (typeof k.mod.makeGit !== "function") return { name: "scope", status: "not run", why: `the git kit at ${k.dir} has no makeGit` };
    const git = k.mod.makeGit({ cwd: o.root, push });
    if (typeof git.scope !== "function") return { name: "scope", status: "not run", why: "the git kit here has no scope check; update it" };
    const r = await git.scope({ base: o.base, allow: o.notes ? [o.notes] : [], max: o.maxFiles ?? undefined, exactly: rel ?? undefined });
    const what = [o.notes ? `files matching ${o.notes}` : null, o.maxFiles != null ? `at most ${o.maxFiles} file${o.maxFiles === 1 ? "" : "s"}` : null, rel ? `and ${rel} among them` : null].filter(Boolean).join(", ");
    return { name: "scope", status: r.ok ? "pass" : "fail", summary: r.ok ? `the branch changes ${r.changed.join(", ")}` : r.problems.join("; "), detail: r.ok ? null : `The pull request must change only ${what}. It changes:\n${r.changed.join("\n") || "(nothing)"}`, result: r };
  }

  async function lintPart(o, file) {
    if (o.lint === "off") return { name: "writing", status: "not run", why: "turned off with lint: off" };
    const k = await otherKit("writing", settings.WRITING_KIT_DIR, "prose.mjs");
    if (k.why) return { name: "writing", status: "not run", why: k.why };
    if (typeof k.mod.make !== "function") return { name: "writing", status: "not run", why: `the writing kit at ${k.dir} has no make` };
    try {
      const prose = k.mod.make({ settings: config?.domains?.writing?.settings ?? {}, push, cwd: o.root, kitDir: k.dir });
      if (typeof prose.gate !== "function") return { name: "writing", status: "not run", why: "the writing kit here has no gate; update it" };
      const r = await prose.gate(file, { failOn: o.lint });
      return { name: "writing", status: r.ok ? "pass" : "fail", summary: r.ok ? `slop-lint finds nothing at ${o.lint} or above` : `slop-lint finds ${r.findings.length} at ${o.lint} or above`, detail: r.ok ? null : prose.gateText(r), result: r };
    } catch (e) {
      return { name: "writing", status: "not run", why: String(e.message ?? e).slice(0, 300) };
    }
  }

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

  /** Run every part. o: path, base, notes, maxFiles, pinned, lint, citations (each overrides the repository's file). */
  async function gate(params = {}) {
    const root = toplevel(workdir) ?? workdir;
    const conf = readConfig(root, params.base ?? DEFAULTS.base);
    const given = Object.fromEntries(Object.entries(params).filter(([k, v]) => KEYS.includes(k) && v != null));
    const o = { ...DEFAULTS, ...conf.values, ...given, root };
    if (!LINT.includes(o.lint)) throw new Error(`lint must be one of ${LINT.join(", ")}`);
    const out = { root, settings: conf.file, base: o.base, note: null, parts: [] };
    if (conf.error) out.parts.push({ name: "settings", status: "fail", summary: conf.error, detail: conf.error });
    let file = params.path ? path.resolve(workdir, params.path) : null;
    let rel = file ? path.relative(root, file) : null;
    if (o.notes || o.maxFiles != null) {
      const s = await scopePart(o, rel);
      out.parts.push(s);
      if (!file && s.result?.ok) {
        const notes = s.result.changed.filter((f) => !o.notes || new RegExp(o.notes).test(f));
        if (notes.length === 1) [rel, file] = [notes[0], path.join(root, notes[0])];
      }
    }
    if (!file) {
      if (!out.parts.some((p) => p.status === "fail")) throw new Error("name the note with path=, or set notes in .ask-kit/cite.json so the check can find it among the branch's changes");
      out.ok = false;
      return out;
    }
    if (!fs.existsSync(file)) throw new Error(`no such note: ${rel}`);
    out.note = rel;
    const [lint, cites] = await Promise.all([lintPart(o, file), o.citations ? citePart(file) : { name: "citations", status: "not run", why: "turned off with citations: false" }]);
    out.parts.push(lint, pinPart(o, file), cites);
    out.ok = !out.parts.some((p) => p.status === "fail");
    return out;
  }

  /** The result as text: one line per part, then what to fix in each part that fails, then the unsure citations. */
  function text(r) {
    const notRun = r.parts.filter((p) => p.status === "not run" && !/turned off/.test(p.why));
    const verdict = r.ok ? `PASSES${notRun.length ? ` (not run: ${notRun.map((p) => p.name).join(", ")})` : ""}` : `FAILS (${r.parts.filter((p) => p.status === "fail").map((p) => p.name).join(", ")})`;
    const lines = [`Note check of ${r.note ?? "the branch's note"} against ${r.base}${r.settings ? `, settings from ${r.settings}` : ""}: ${verdict}`];
    for (const p of r.parts) lines.push(`- ${p.name}: ${p.status === "pass" ? "passes" : p.status === "fail" ? "FAILS" : "not run"}${p.summary ? `: ${p.summary}` : ""}${p.why ? ` (${p.why})` : ""}`);
    for (const p of r.parts) if (p.detail && (p.status === "fail" || p.name === "citations")) lines.push("", `== ${p.name}`, p.detail);
    if (!r.ok) lines.push("", "Fix each part that fails, then run the check again.");
    return lines.join("\n");
  }

  return { gate, text, readConfig: () => readConfig(toplevel(workdir) ?? workdir) };
}
