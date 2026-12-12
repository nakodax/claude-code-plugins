// src/core.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// node_modules/@nakodax/governor/dist/client.js
var DEFAULT_BASE_URL = "https://api.governorai.studio";

// src/core.ts
var CALL_TIMEOUT_MS = 6e4;
var LOG_MAX_BYTES = 1e6;
var LOCK_STALE_MS = 10 * 6e4;
var SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;
var LOCAL_HOSTS = /* @__PURE__ */ new Set(["localhost", "127.0.0.1"]);
function settings(env) {
  const value = (name) => env[name]?.trim() || void 0;
  const plugin = value("CLAUDE_PLUGIN_OPTION_API_KEY");
  if (plugin) return { apiKey: plugin, baseUrl: value("CLAUDE_PLUGIN_OPTION_BASE_URL") };
  return { apiKey: value("GOVERNOR_API_KEY"), baseUrl: value("GOVERNOR_API_URL") };
}
function safeBaseUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}
async function scanText(env, dir, text, context, ids, fetchImpl = globalThis.fetch) {
  const { apiKey, baseUrl } = settings(env);
  if (!apiKey || !text) return;
  if (baseUrl !== void 0 && !safeBaseUrl(baseUrl)) {
    log(dir, "base_url refused: it must be https://, or http://localhost or http://127.0.0.1");
    return;
  }
  try {
    const res = await fetchImpl(`${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "")}/v3/scan`, {
      method: "POST",
      // A redirect would carry the key to another address, so it is an error.
      redirect: "error",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey, "X-Governor-Source": context.source ?? "" },
      body: JSON.stringify({ input: text, context })
    });
    if (!res.ok) log(dir, `${ids} scan failed: HTTP ${res.status}`);
  } catch (e) {
    log(dir, `${ids} scan failed: ${errorClass(e)}`);
  }
}
function stateDir(env, source) {
  const dir = env.GOVERNOR_STATE_DIR || path.join(os.homedir(), ".governor", source);
  fs.mkdirSync(dir, { recursive: true, mode: 448 });
  return dir;
}
function log(dir, line) {
  const file = path.join(dir, "connector.log");
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX_BYTES) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, `${(/* @__PURE__ */ new Date()).toISOString()} ${line}
`, { mode: 384 });
  } catch {
  }
}
function normalise(text) {
  return (Array.isArray(text) ? text.join("\n") : text).trim();
}
function errorClass(e) {
  if (!(e instanceof Error)) return typeof e;
  const { statusCode, status, code } = e;
  const detail = [statusCode ?? status, code].filter((d) => typeof d === "number" || typeof d === "string");
  return [e.name, ...detail].join(" ");
}
async function runHook(source, name, main2) {
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    await main2(Buffer.concat(chunks).toString("utf8"), process.env);
  } catch (e) {
    try {
      log(stateDir(process.env, source), `${name} failed: ${errorClass(e)}`);
    } catch {
    }
  } finally {
    process.exit(0);
  }
}

// src/transcript.ts
var SOURCE = "claude-code";

// src/reply-hook.ts
async function main(stdinText, env, fetchImpl) {
  const dir = stateDir(env, SOURCE);
  let input;
  try {
    input = JSON.parse(stdinText);
  } catch {
    log(dir, "reply hook: input is not JSON");
    return;
  }
  if (!settings(env).apiKey) return;
  const { session_id: sessionId, last_assistant_message: reply } = input;
  if (typeof sessionId !== "string" || !SAFE_SESSION_ID.test(sessionId) || typeof reply !== "string") {
    log(dir, "reply hook: input has no session_id or last_assistant_message");
    return;
  }
  await scanText(
    env,
    dir,
    normalise(reply),
    { source: SOURCE, session_id: sessionId, kind: "reply" },
    `session=${sessionId} kind=reply`,
    fetchImpl
  );
}

// src/run-reply-hook.ts
void runHook(SOURCE, "reply hook", main);
