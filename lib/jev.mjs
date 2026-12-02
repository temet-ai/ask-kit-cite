// Jev (TypeSafe's judgment model) through OpenRouter's decisions endpoint. The key is read from where
// the settings say it lives, at each call, so a changed key takes effect without a restart; it is
// never returned, logged or put in an error.
import fs from "node:fs";
import os from "node:os";

export const DEFAULT_MODEL = "typesafe/jev-1.14-20261014";
export const DEFAULT_URL = "https://openrouter.ai/api/alpha/decisions";

const expand = (p) => String(p).replace(/^~(?=$|\/)/, os.homedir());

/** KEY=value lines of an env file (quotes and `export` allowed). */
function envFile(file) {
  const out = {};
  for (const line of fs.readFileSync(expand(file), "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** Where the key comes from, in words, without the key: for errors and the kit's own description. */
export function keySource(settings = {}) {
  if (settings.JEV_KEY_FILE) return `${settings.JEV_KEY_VAR || "OPENROUTER_API_KEY"} in ${settings.JEV_KEY_FILE}`;
  return `the ${settings.JEV_KEY_ENV || "OPENROUTER_API_KEY"} environment variable`;
}

/** The key, from JEV_KEY_FILE + JEV_KEY_VAR when set, else the JEV_KEY_ENV variable (default OPENROUTER_API_KEY). */
export function readKey(settings = {}, env = process.env) {
  if (settings.JEV_KEY_FILE) {
    try {
      return envFile(settings.JEV_KEY_FILE)[settings.JEV_KEY_VAR || "OPENROUTER_API_KEY"] || null;
    } catch {
      return null;
    }
  }
  return env[settings.JEV_KEY_ENV || "OPENROUTER_API_KEY"] || null;
}

/** At most n calls at once. */
export function limiter(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => {
      active--;
      next();
    });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A Jev client: decide(state, questions) → {model, answers, usage, ms}. Retries a 429 or 5xx twice
 * with backoff; any other failure throws with the status and the endpoint's message.
 */
export function makeJev({ settings = {}, fetchFn = globalThis.fetch, env = process.env, concurrency = 6 } = {}) {
  const model = settings.JEV_MODEL || DEFAULT_MODEL;
  const url = settings.JEV_URL || DEFAULT_URL;
  const slot = limiter(Math.max(1, Number(settings.JEV_CONCURRENCY) || concurrency));
  async function decide(state, questions) {
    const key = readKey(settings, env);
    if (!key) throw new Error(`no OpenRouter key for Jev: looked for ${keySource(settings)}`);
    return slot(async () => {
      for (let attempt = 0; ; attempt++) {
        const started = Date.now();
        let res;
        try {
          res = await fetchFn(url, {
            method: "POST",
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "HTTP-Referer": "https://github.com/temet-ai/ask-kit-cite", "X-Title": "ask-kit cite" },
            body: JSON.stringify({ model, state, questions }),
            signal: AbortSignal.timeout(60_000),
          });
        } catch (e) {
          if (attempt < 2) {
            await sleep(1000 * 2 ** attempt);
            continue;
          }
          throw new Error(`Jev did not answer: ${e.message}`);
        }
        const body = await res.text();
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        if (!res.ok) throw new Error(`Jev answered ${res.status}: ${body.replaceAll(key, "***").slice(0, 300)}`);
        const json = JSON.parse(body);
        for (const id of Object.keys(questions)) {
          const a = json.answers?.[id];
          if (!a) throw new Error(`Jev gave no answer to ${id}`);
          if (a.type === "noul" && !(a.noul >= 0 && a.noul <= 1)) throw new Error(`Jev's answer to ${id} is not between 0 and 1`);
        }
        return { model: json.model, answers: json.answers, usage: json.usage ?? null, ms: Date.now() - started };
      }
    });
  }
  return { decide, model, keySource: keySource(settings) };
}
