// The public AWS Price List bulk files: no credentials, plain HTTPS. A region index names each
// service's file per region, and a region file holds products (usagetype, operation, attributes) and
// their on-demand terms (price dimensions). Region files can be hundreds of MB (EC2 in one region is
// about 300 MB), so a file is streamed to this kit's state folder, kept a day, and read back as a
// stream, one product or one term at a time; it is never held whole.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const BASE = "https://pricing.us-east-1.amazonaws.com";
export const MAX_AGE_MS = 24 * 3600_000;

/** Where downloaded price files are kept: ask-kit's state folder, under cite/pricelist. */
export function stateDir(env = process.env) {
  const root = env.ASK_KIT_STATE || (process.platform === "win32" ? path.join(env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "ask-kit", "state") : path.join(env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "ask-kit"));
  return path.join(root, "cite", "pricelist");
}

export function cachePath(dir, url) {
  const name = url.split("/").slice(-3).join("-").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-60);
  return path.join(dir, `${crypto.createHash("sha1").update(url).digest("hex").slice(0, 12)}-${name}`);
}

/** Download `url` into the cache folder unless a file under a day old is there. Streams to disk. Returns {file, cached, bytes}. */
export async function download(url, { dir, fetchFn = globalThis.fetch, now = Date.now, maxAgeMs = MAX_AGE_MS } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = cachePath(dir, url);
  try {
    const st = fs.statSync(file);
    if (now() - st.mtimeMs < maxAgeMs) return { file, cached: true, bytes: st.size };
  } catch {}
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return { file, cached: false, bytes: fs.statSync(file).size };
}

export async function getJson(url, o) {
  const d = await download(url, o);
  return { ...d, json: JSON.parse(fs.readFileSync(d.file, "utf8")) };
}

/**
 * Stream a Price List region file and call onProduct(sku, product) for each product and
 * onTerms(sku, {termKey: term}) for each sku's on-demand terms. Returns {publicationDate, version}.
 * A small JSON scanner that tracks strings and braces and parses only the objects at
 * products.<sku> and terms.OnDemand.<sku>, so memory stays at one object plus the caller's own data.
 */
export async function scanOffer(file, { onProduct, onTerms, chunkSize = 1 << 20 }) {
  const meta = {};
  const keys = []; // keys[d]: the last key read inside the container at depth d
  const types = []; // 'o' | 'a' per depth
  const wantKey = []; // inside an object at depth d, is the next string a key
  let depth = 0;
  let inStr = false;
  let esc = false;
  let strBuf = "";
  let strIsKey = false;
  let cap = null; // {depth, sku, kind, parts}
  const stream = fs.createReadStream(file, { encoding: "utf8", highWaterMark: chunkSize });
  for await (const chunk of stream) {
    let segStart = cap ? 0 : -1;
    const n = chunk.length;
    for (let i = 0; i < n; i++) {
      const c = chunk.charCodeAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (c === 92) esc = true;
        else if (c === 34) {
          inStr = false;
          if (!cap) {
            if (strIsKey) keys[depth] = JSON.parse(`"${strBuf}"`);
            else if (depth === 1 && (keys[1] === "publicationDate" || keys[1] === "version")) meta[keys[1]] = JSON.parse(`"${strBuf}"`);
          }
        } else if (!cap && depth <= 4) strBuf += chunk[i];
        continue;
      }
      if (c === 34) {
        inStr = true;
        strBuf = "";
        strIsKey = !cap && types[depth] === "o" && wantKey[depth] === true;
        continue;
      }
      if (c === 123 || c === 91) {
        depth++;
        types[depth] = c === 123 ? "o" : "a";
        wantKey[depth] = c === 123;
        if (!cap && c === 123) {
          if (depth === 3 && keys[1] === "products") cap = { depth, sku: keys[2], kind: "p", parts: [] };
          else if (depth === 4 && keys[1] === "terms" && keys[2] === "OnDemand") cap = { depth, sku: keys[3], kind: "t", parts: [] };
          if (cap) segStart = i;
        }
      } else if (c === 125 || c === 93) {
        if (cap && depth === cap.depth) {
          cap.parts.push(chunk.slice(segStart, i + 1));
          const val = JSON.parse(cap.parts.join(""));
          const done = cap;
          cap = null;
          segStart = -1;
          if (done.kind === "p") onProduct(done.sku, val);
          else onTerms(done.sku, val);
        }
        depth--;
      } else if (c === 58) wantKey[depth] = false;
      else if (c === 44 && types[depth] === "o") wantKey[depth] = true;
    }
    if (cap && segStart >= 0) cap.parts.push(chunk.slice(segStart));
  }
  return meta;
}

const HIDE = new Set(["servicecode", "servicename", "regionCode", "locationType"]);

/** One price dimension of a product as a row: usagetype, operation, family, description, unit, USD, tier, attributes. */
export function shape({ p, d, term }) {
  const keep = Object.entries(p.attrs).filter(([k]) => !HIDE.has(k) && !["usagetype", "operation", "location"].includes(k) && String(p.attrs[k]).length < 80);
  const usd = Number(d.pricePerUnit?.USD);
  return {
    usagetype: p.usagetype,
    operation: p.operation || null,
    family: p.family,
    description: d.description ?? null,
    unit: d.unit ?? null,
    usd: Number.isFinite(usd) ? usd : null,
    usdText: d.pricePerUnit?.USD ?? null,
    ...(d.beginRange && (d.beginRange !== "0" || (d.endRange && d.endRange !== "Inf")) ? { range: `${d.beginRange}-${d.endRange}` } : {}),
    ...(term.effectiveDate ? { effective: term.effectiveDate } : {}),
    attributes: Object.fromEntries(keep.slice(0, 8)),
  };
}
