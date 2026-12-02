// Reading a cited source, with this kit's own code:
// - a file in a git repository at a named commit: `git show <ref>:<path>` in a local clone (found
//   beside the note's repository or named in CITE_REPOS), else `gh api`, else the raw file over HTTPS;
// - an AWS Price List offer file: the public bulk file over HTTPS, kept a day (lib/prices.mjs);
// - any other web page: an HTTPS GET (lib/http.mjs) turned into Markdown (lib/html.mjs), a PDF
//   through pdftotext when it is installed;
// - a path: a file beside the note, read from disk.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { words } from "./passages.mjs";
import { get as httpGet } from "./http.mjs";
import { toMarkdown, decode } from "./html.mjs";
import * as priceFiles from "./prices.mjs";

const PRICE_HOST = "pricing.us-east-1.amazonaws.com";

/** What an address points at. */
export function parseAddress(input) {
  const s = String(input ?? "").trim().replace(/^<|>$/g, "");
  if (!s) throw new Error("a source address is needed");
  const lines = (hash) => {
    const m = /^#?L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(hash ?? "");
    return m ? [Number(m[1]), Number(m[2] ?? m[1])].sort((a, b) => a - b) : null;
  };
  const git = /^git:(.+?)@([^:@]+):([^#]+)(#.*)?$/.exec(s);
  if (git) return { kind: "repo", repo: git[1], ref: git[2], path: git[3], lines: lines(git[4]), address: s };
  const price = /^aws-price:([A-Za-z0-9]+)\/([a-z0-9-]+)$/.exec(s);
  if (price) return { kind: "price", offer: price[1], region: price[2], address: s };
  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    const hash = u.hash.slice(1);
    if (u.hostname === "github.com") {
      const m = /^\/([^/]+)\/([^/]+)\/(blob|raw|tree)\/([^/]+)(?:\/(.*))?$/.exec(u.pathname);
      if (m && m[3] === "tree") return { kind: "folder", url: s, owner: m[1], repo: m[2], ref: m[4], path: m[5] ?? "", address: s };
      if (m && m[5]) return { kind: "repo", owner: m[1], repo: m[2].replace(/\.git$/, ""), ref: m[4], path: decodeURIComponent(m[5]), lines: lines(hash), fragment: lines(hash) ? null : hash || null, url: s, address: s };
      const root = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname);
      if (root) return { kind: "folder", url: s, owner: root[1], repo: root[2], ref: null, path: "", address: s };
    }
    if (u.hostname === "raw.githubusercontent.com") {
      const m = /^\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(u.pathname);
      if (m) return { kind: "repo", owner: m[1], repo: m[2], ref: m[3], path: decodeURIComponent(m[4]), lines: lines(hash), url: s, address: s };
    }
    if (u.hostname === PRICE_HOST) {
      const m = /^\/offers\/v1\.0\/aws\/([^/]+)\/([^/]+)\/([a-z0-9-]+)\/index\.json$/.exec(u.pathname);
      if (m) return { kind: "price", offer: m[1], version: m[2], region: m[3], url: s, address: s };
    }
    return { kind: "url", url: s, fragment: hash || null, address: s };
  }
  if (s.startsWith("#")) return { kind: "anchor", fragment: s.slice(1), address: s };
  const [p, hash] = s.split("#");
  return { kind: "file", path: p, lines: lines(hash), fragment: lines(hash) ? null : hash || null, address: s };
}

const run = (bin, args, { cwd, timeoutMs = 30_000 } = {}) =>
  new Promise((resolve) => {
    execFile(bin, args, { cwd, timeout: timeoutMs, maxBuffer: 64 << 20, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: out ?? "", err: String(errOut || err?.message || "") }));
  });

const expand = (p) => String(p).replace(/^~(?=$|\/)/, os.homedir());

/** Folders that may hold a clone of owner/repo: CITE_REPOS, then the repository of `base` and the folders beside it and beside its main checkout. */
export function makeCloneFinder({ repos = "", exec = run } = {}) {
  const named = new Map();
  for (const pair of String(repos).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)) {
    const [k, v] = pair.split("=");
    if (k && v) named.set(k.trim().toLowerCase(), expand(v.trim()));
  }
  const found = new Map();
  const remotes = new Map();
  const remoteOf = async (dir) => {
    if (!remotes.has(dir)) remotes.set(dir, exec("git", ["-C", dir, "remote", "-v"], { timeoutMs: 5000 }).then((r) => (r.code === 0 ? r.out : "")));
    return remotes.get(dir);
  };
  const matches = (out, owner, repo) => new RegExp(`github\\.com[:/]${owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.git)?(\\s|$)`, "im").test(out);

  return async function findClone(owner, repo, base) {
    const key = `${owner}/${repo}`.toLowerCase();
    if (named.has(key)) return named.get(key);
    const cacheKey = `${key}@${base ?? ""}`;
    if (found.has(cacheKey)) return found.get(cacheKey);
    const roots = [];
    if (base) {
      const top = await exec("git", ["-C", base, "rev-parse", "--show-toplevel"], { timeoutMs: 5000 });
      if (top.code === 0) roots.push(top.out.trim());
      const common = await exec("git", ["-C", base, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeoutMs: 5000 });
      if (common.code === 0 && /[\\/]\.git$/.test(common.out.trim())) roots.push(path.dirname(common.out.trim()));
      if (!roots.length) roots.push(base);
    }
    const candidates = [];
    for (const r of [...new Set(roots)]) {
      candidates.push(r);
      const parent = path.dirname(r);
      let names = [];
      try {
        names = fs.readdirSync(parent, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name);
      } catch {}
      const lower = repo.toLowerCase();
      names.sort((a, b) => Number(b.toLowerCase().includes(lower)) - Number(a.toLowerCase().includes(lower)));
      for (const n of names.slice(0, 200)) candidates.push(path.join(parent, n));
    }
    let hit = null;
    for (const dir of [...new Set(candidates)]) {
      if (!fs.existsSync(path.join(dir, ".git"))) continue;
      if (matches(await remoteOf(dir), owner, repo)) {
        hit = dir;
        break;
      }
    }
    found.set(cacheKey, hit);
    return hit;
  };
}

const pdfText = (buf) =>
  new Promise((resolve) => {
    const tmp = path.join(os.tmpdir(), `ask-kit-cite-${crypto.randomBytes(6).toString("hex")}.pdf`);
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    execFile("pdftotext", ["-layout", "-enc", "UTF-8", tmp, "-"], { timeout: 30_000, maxBuffer: 32 << 20, encoding: "utf8" }, (err, out) => {
      fs.rmSync(tmp, { force: true });
      resolve(err ? null : out);
    });
  });

/** A response body as text: HTML as Markdown, JSON pretty-printed, a PDF through pdftotext, anything else as it is. */
export function pageText(url, type, raw) {
  if (type === "text/html" || type === "application/xhtml+xml" || (/^\s*<(!doctype|html)/i.test(raw) && !/markdown|plain/.test(type))) {
    let { title, text } = toMarkdown(raw, { base: url });
    let note;
    // A page drawn by JavaScript: plenty of HTML, almost no text.
    if (text.length < 200 && raw.length > 5000) {
      const whole = toMarkdown(raw, { base: url, whole: true });
      if (whole.text.length > text.length * 2) text = whole.text;
      if (text.length < 200) note = "this page has almost no text in its HTML: it is drawn by JavaScript, which this kit does not run; cite the same content as Markdown (a .md address) or the file in its repository";
    }
    return { title: title || decode(/^#\s+(.+)$/m.exec(text)?.[1] ?? ""), text, ...(note ? { note } : {}) };
  }
  if (type === "application/json" || /\+json$/.test(type)) {
    try {
      return { title: "", text: "```json\n" + JSON.stringify(JSON.parse(raw), null, 1) + "\n```" };
    } catch {}
  }
  const text = raw.replace(/\r\n?/g, "\n");
  return { title: /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? "", text };
}

/** GET a page and read it as text: {ok, url, status, text, title, note?} or {ok:false, url, status?, error}. Never throws. */
export async function getPage(url, { get = httpGet, maxBytes = 20 << 20 } = {}) {
  const r = await get(url, { maxBytes, timeoutMs: 30_000 });
  if (r.error) return { ok: false, url, error: `${r.error}${r.meaning ? ` (${r.meaning})` : ""}` };
  if (!r.ok) return { ok: false, url, status: r.status, error: `HTTP ${r.status}` };
  const cut = r.cut ? { note: `the page is larger than ${maxBytes >> 20} MB; only its start was read` } : {};
  if (r.type === "application/pdf" || (r.body.subarray(0, 5).toString() === "%PDF-" && !r.type.startsWith("text/"))) {
    const text = await pdfText(r.body);
    if (text == null) return { ok: false, url, status: r.status, error: "a PDF, and the pdftotext program (poppler) is not installed, so its text could not be read" };
    return { ok: true, url: r.url, status: r.status, title: "", text, ...cut };
  }
  if (/^(image|audio|video|font)\/|octet-stream|zip|gzip/.test(r.type)) return { ok: false, url, status: r.status, error: `not text: ${r.type}, ${r.body.length} bytes` };
  const decoder = new TextDecoder(r.charset && r.charset !== "utf8" ? r.charset : "utf-8", { fatal: false });
  const p = pageText(r.url, r.type, decoder.decode(r.body));
  return { ok: true, url: r.url, status: r.status, ...p, ...(p.note || cut.note ? { note: [p.note, cut.note].filter(Boolean).join("; ") } : {}) };
}

/** Price list rows as text, the ones that share the most with the claim first. */
function priceRow(r) {
  const attrs = Object.entries(r.attributes ?? {}).map(([k, v]) => `${k}=${v}`).join(", ");
  return `${r.usagetype ?? ""} | ${r.description ?? ""} | ${r.usdText ?? r.usd} USD per ${r.unit ?? "unit"}${r.range ? ` (tier ${r.range})` : ""} | ${r.family ?? ""}${attrs ? ` | ${attrs}` : ""}`;
}

/**
 * The source reader. `read(address, {base, claim})` → {ok, kind, address, title?, text?, lines?, fragment?,
 * passages?, via, error?, note?}. Never throws for a source that cannot be read: ok is false with why.
 */
export function makeSources({ settings = {}, push = () => {}, exec = run, pageGet, priceLib, fetchFn = globalThis.fetch } = {}) {
  const findClone = makeCloneFinder({ repos: settings.CITE_REPOS, exec });
  const cache = new Map();
  const page = async (url) => {
    const started = Date.now();
    const w = pageGet ? await pageGet(url) : await getPage(url);
    push({ kind: "web", detail: `GET ${url}`.slice(0, 200), ms: Date.now() - started, code: w.ok ? 0 : w.status ?? 1, size: w.text?.length ?? 0 });
    return w;
  };
  const prices = priceLib ?? { ...priceFiles, stateDir: priceFiles.stateDir(), fetchFn };

  async function readRepo(a, base) {
    const tried = [];
    let clone = null;
    if (a.repo && !a.owner) {
      if (a.repo.includes("/") && !fs.existsSync(expand(a.repo))) [a.owner, a.repo] = a.repo.split("/");
      else clone = path.resolve(base || process.cwd(), expand(a.repo));
    }
    if (!clone && a.owner) clone = await findClone(a.owner, a.repo, base);
    if (clone) {
      for (const ref of [a.ref, `origin/${a.ref}`]) {
        const r = await exec("git", ["-C", clone, "show", `${ref}:${a.path}`], { timeoutMs: 20_000 });
        push({ kind: "git", detail: `git -C ${clone} show ${ref}:${a.path}`.slice(0, 200), code: r.code, size: r.out.length });
        if (r.code === 0) return { ok: true, text: r.out, via: `git show ${ref}:${a.path} in ${clone}` };
        tried.push(`git show ${ref}:${a.path} in ${clone}: ${r.err.trim().split("\n")[0]}`);
      }
    }
    if (a.owner) {
      const r = await exec("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/${a.owner}/${a.repo}/contents/${a.path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(a.ref)}`], { timeoutMs: 30_000 });
      push({ kind: "gh", detail: `gh api repos/${a.owner}/${a.repo}/contents/${a.path}?ref=${a.ref}`.slice(0, 200), code: r.code, size: r.out.length });
      if (r.code === 0) return { ok: true, text: r.out, via: `gh api repos/${a.owner}/${a.repo}/contents/${a.path}?ref=${a.ref}` };
      tried.push(`gh api: ${r.err.trim().split("\n")[0]}`);
      const w = await page(`https://raw.githubusercontent.com/${a.owner}/${a.repo}/${a.ref}/${a.path}`);
      if (w.ok) return { ok: true, text: w.text, via: `raw.githubusercontent.com` };
      tried.push(`raw file: ${w.error ?? `HTTP ${w.status}`}`);
    }
    return { ok: false, error: `could not read ${a.path} at ${a.ref}${clone ? "" : ` (no clone of ${a.owner}/${a.repo} found beside the note's repository; name one in CITE_REPOS)`}`, tried };
  }

  /** A folder or repository page: the files under it and its README, from a local clone or gh. */
  async function readFolder(a, base) {
    const dir = (a.path ?? "").replace(/\/+$/, "");
    const clone = await findClone(a.owner, a.repo, base);
    let files = null;
    let readme = null;
    let via = null;
    if (clone) {
      const ref = a.ref ?? "HEAD";
      for (const r of [ref, `origin/${ref}`]) {
        const t = await exec("git", ["-C", clone, "ls-tree", "-r", "--name-only", r, "--", dir || "."], { timeoutMs: 20_000 });
        if (t.code !== 0) continue;
        files = t.out.trim().split("\n").filter(Boolean);
        const rm = files.find((f) => new RegExp(`^${dir ? dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/" : ""}readme(\\.md|\\.rst|\\.txt)?$`, "i").test(f));
        if (rm) readme = (await exec("git", ["-C", clone, "show", `${r}:${rm}`], { timeoutMs: 20_000 })).out;
        via = `git ls-tree ${r} in ${clone}`;
        break;
      }
    }
    if (!files) {
      const ref = a.ref ?? (await exec("gh", ["api", `repos/${a.owner}/${a.repo}`, "--jq", ".default_branch"], { timeoutMs: 20_000 })).out.trim();
      if (ref) {
        const t = await exec("gh", ["api", `repos/${a.owner}/${a.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, "--jq", ".tree[] | select(.type == \"blob\") | .path"], { timeoutMs: 30_000 });
        if (t.code === 0) {
          files = t.out.trim().split("\n").filter((f) => f && (!dir || f.startsWith(dir + "/")));
          const r = await exec("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/${a.owner}/${a.repo}/readme${dir ? `/${dir}` : ""}?ref=${encodeURIComponent(ref)}`], { timeoutMs: 30_000 });
          if (r.code === 0) readme = r.out;
          via = `gh api repos/${a.owner}/${a.repo}/git/trees/${ref}`;
        }
      }
    }
    push({ kind: "folder", detail: `listed ${a.owner}/${a.repo}/${dir}`.slice(0, 200), code: files ? 0 : 1, size: files?.length ?? 0 });
    if (!files) return { ok: false, error: `could not list ${a.owner}/${a.repo}${dir ? `/${dir}` : ""}: no local clone, and gh could not read it` };
    const text = [`# Files under ${a.owner}/${a.repo}${dir ? `/${dir}` : ""}`, "", ...files, ...(readme ? ["", "# README", "", readme] : [])].join("\n");
    return { ok: true, text, title: `${a.owner}/${a.repo}${dir ? `/${dir}` : ""}`, via };
  }

  async function readPrice(a, claim) {
    const lib = prices;
    const io = { dir: lib.stateDir, ...(lib.fetchFn ? { fetchFn: lib.fetchFn } : {}) };
    const idx = await lib.getJson(`${lib.BASE}/offers/v1.0/aws/${a.offer}/current/region_index.json`, io);
    const region = idx.json.regions?.[a.region];
    if (!region) return { ok: false, error: `${a.offer} has no price file for ${a.region}` };
    const url = lib.BASE + region.currentVersionUrl;
    const started = Date.now();
    const d = await lib.download(url, io);
    const want = new Set(words(claim ?? ""));
    const numbers = new Set([...want].filter((w) => /^\$?\d/.test(w)).map((w) => Number(w.replace(/[$%]/g, ""))).filter(Number.isFinite));
    const slim = new Map();
    const best = [];
    const meta = await lib.scanOffer(d.file, {
      onProduct(sku, p) {
        slim.set(sku, p);
      },
      onTerms(sku, terms) {
        const p = slim.get(sku);
        if (!p) return;
        for (const term of Object.values(terms)) {
          for (const dim of Object.values(term.priceDimensions ?? {})) {
            const row = lib.shape({ p: { family: p.productFamily ?? null, usagetype: p.attributes?.usagetype ?? null, operation: p.attributes?.operation ?? null, attrs: p.attributes ?? {} }, d: dim, term });
            const text = priceRow(row).toLowerCase();
            let score = 0;
            for (const w of want) if (!/^\$?\d/.test(w) && text.includes(w)) score += 1;
            if (row.usd != null && numbers.has(row.usd)) score += 4;
            if (score <= 0) continue;
            best.push({ score, row });
            if (best.length > 400) {
              best.sort((x, y) => y.score - x.score);
              best.length = 100;
            }
          }
        }
      },
    });
    best.sort((x, y) => y.score - x.score);
    const top = best.slice(0, 12).map((b) => priceRow(b.row));
    push({ kind: "price", detail: `scanned ${url}`.slice(0, 200), ms: Date.now() - started, code: 0, size: d.bytes });
    const under = `${a.offer} ${a.region}, published ${meta.publicationDate ?? "?"}`;
    const passages = [];
    for (let i = 0; i < top.length; i += 4) passages.push({ under, text: top.slice(i, i + 4).join("\n"), rows: [i + 1, Math.min(top.length, i + 4)] });
    return { ok: true, passages, title: under, via: url, ...(passages.length ? {} : { note: "no price row shares a word or a number with the sentence" }) };
  }

  async function readUrl(a) {
    const w = await page(a.url);
    if (!w.ok) return { ok: false, error: w.error ?? `HTTP ${w.status}` };
    if (w.note && (w.text ?? "").length < 400) return { ok: false, error: w.note };
    return { ok: true, text: w.text ?? "", title: w.title ?? "", via: `GET ${w.url ?? a.url}`, ...(w.note ? { note: w.note } : {}) };
  }

  async function readFile(a, base) {
    const file = path.resolve(base || process.cwd(), expand(decodeURIComponent(a.path)));
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return { ok: false, folder: true, error: `${file} is a folder, not a file` };
      return { ok: true, text: fs.readFileSync(file, "utf8"), path: file, via: file };
    } catch (e) {
      return { ok: false, error: `cannot read ${file}: ${e.code ?? e.message}` };
    }
  }

  /** Read one source. base: the folder relative paths and repository discovery start from. claim: used to pre-select price rows. */
  async function read(address, { base, claim } = {}) {
    let a;
    try {
      a = parseAddress(address);
    } catch (e) {
      return { ok: false, address: String(address), error: e.message };
    }
    if (a.kind === "folder" && !a.owner) return { ok: false, kind: "folder", address: a.address, skip: true, error: "a folder page this kit cannot list" };
    if (a.kind === "anchor") return { ok: false, kind: "anchor", address: a.address, skip: true, error: "a link to a heading in the same note" };
    const key = `${a.kind}:${a.kind === "price" ? `${a.offer}/${a.region}/${claim}` : a.kind === "file" ? path.resolve(base || "", a.path) : a.kind === "repo" || a.kind === "folder" ? `${a.owner}/${a.repo}/${a.ref}/${a.path}/${base}` : a.url}`;
    if (!cache.has(key)) {
      cache.set(
        key,
        (async () => {
          try {
            if (a.kind === "repo") return await readRepo({ ...a }, base);
            if (a.kind === "folder") return await readFolder(a, base);
            if (a.kind === "price") return await readPrice(a, claim);
            if (a.kind === "file") return await readFile(a, base);
            return await readUrl(a);
          } catch (e) {
            return { ok: false, error: e.message };
          }
        })(),
      );
    }
    const r = await cache.get(key);
    return { ...r, kind: a.kind === "file" || a.kind === "repo" ? "file" : a.kind, address: a.address, ...(a.path ? { path: a.path } : {}), ...(a.lines ? { lines: a.lines } : {}), ...(a.fragment ? { fragment: a.fragment } : {}), ...(a.url ? { url: a.url } : {}) };
  }

  return { read, parseAddress };
}
