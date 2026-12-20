// src/core.ts
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// node_modules/@nakodax/governor/dist/errors.js
var GovernorError = class extends Error {
  statusCode;
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.name = new.target.name;
  }
};
var GovernorAPIError = class extends GovernorError {
  detail;
  responseBody;
  constructor(message, statusCode, detail, responseBody) {
    super(message, statusCode);
    this.detail = detail;
    this.responseBody = responseBody;
  }
};
var GovernorAuthError = class extends GovernorError {
  constructor(message, statusCode = 401) {
    super(message, statusCode);
  }
};
var GovernorValidationError = class extends GovernorError {
  constructor(message, statusCode = 400) {
    super(message, statusCode);
  }
};
var GovernorRateLimitError = class extends GovernorError {
  constructor(message) {
    super(message, 429);
  }
};
var EvaluationBlockedError = class extends GovernorError {
  response;
  constructor(response) {
    super("Blocked by Governor");
    this.response = response;
  }
};
var ContextError = class extends GovernorError {
  errors;
  constructor(errors) {
    super(`Context refused: ${errors.join("; ")}`, 422);
    this.errors = errors;
  }
};
var GovernorConnectionError = class extends GovernorError {
};

// node_modules/@nakodax/governor/dist/evaluate.js
var EVALUATE_PATH = "/v3/evaluate";
var SCAN_PATH = "/v3/scan";
var CONTEXT_CHECK_PATH = "/v3/context/check";
var CONTEXT_SCHEMA_PATH = "/v3/context/schema";
var CONTEXT_PROFILES_PATH = "/v3/context/profiles";
var SUBMIT_TIMEOUT_MS = 1e4;
var SUBMIT_BACKLOG = 100;
var CONTEXT_CHECK_TIMEOUT_MS = 3e3;
var RANK = { ALLOW: 0, CLARIFY: 1, ADJUST: 2, BLOCK: 3 };
function worstDecision(decisions) {
  return decisions.reduce((a, b) => (RANK[b] ?? 1) > (RANK[a] ?? 1) ? b : a, "ALLOW");
}
function enforced(response) {
  return response.enforced_decision || response.final_decision;
}
var warn = (message, error) => console.warn(`Governor: ${message}`, ...error === void 0 ? [] : [error]);
function buildBody(input, o, clientContext, clientMode) {
  const channel = typeof o.channel === "string" ? { type: o.channel } : o.channel;
  const sessionContext = { ...clientContext ?? {}, ...o.sessionContext ?? {} };
  const mode = o.mode ?? (clientMode === "action" ? "action" : void 0);
  const body = {
    input,
    actor_profile: o.actorProfile,
    channel,
    session_id: o.sessionId,
    pack_ids: o.packIds,
    context_facts: o.contextFacts,
    session_context: Object.keys(sessionContext).length ? sessionContext : void 0,
    user_message: o.userMessage,
    mode,
    sentence_marks: o.sentenceMarks || void 0,
    // A previous result's exceptions can be sent back as they are; the status is not sent
    exceptions: o.exceptions?.length ? o.exceptions.map(({ rule, reason, added_by, pack }) => ({ rule, reason, added_by, ...pack ? { pack } : {} })) : void 0,
    frontend_context: o.context,
    frontend_request_id: o.requestId
  };
  for (const k of Object.keys(body))
    if (body[k] === void 0)
      delete body[k];
  return body;
}
function toUnits(text) {
  if (!/[\uD800-\uDFFF]/.test(text))
    return null;
  const units = [];
  let i = 0;
  for (const ch of text) {
    units.push(i);
    i += ch.length;
  }
  units.push(i);
  return (cp) => units[Math.min(Math.max(cp, 0), units.length - 1)];
}
function toBase64(bytes) {
  const B = globalThis.Buffer;
  if (B)
    return B.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768)
    bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(bin);
}
async function documentsBody(documents) {
  return Promise.all(documents.map(async (d) => {
    const text = d.text;
    if (typeof text === "string")
      return { name: d.name, text };
    const data = d instanceof Blob ? d : d.data;
    if (!d.name)
      throw new GovernorValidationError("a document needs a name: its extension picks the reader");
    const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(await data.arrayBuffer());
    return { name: d.name, content_base64: toBase64(bytes) };
  }));
}
function detailOf(body) {
  const d = body && typeof body === "object" ? body.detail : void 0;
  if (typeof d === "string")
    return d;
  if (d !== void 0)
    return JSON.stringify(d);
  return void 0;
}
var EvaluateAPI = class {
  cfg;
  /** Background checks dropped by submit() because the backlog was full. */
  dropped = 0;
  pending = 0;
  mismatchWarned = false;
  constructor(cfg) {
    this.cfg = cfg;
  }
  /** POST /v3/evaluate and return the response, whatever the verdict (BLOCK does not throw). A message, documents
   *  (`options.documents`) or both, checked as one. */
  async query(input = "", options = {}) {
    const documents = options.documents?.length ? options.documents : void 0;
    if (!documents && (!input || !input.trim()))
      throw new GovernorValidationError("input must not be empty");
    const body = buildBody(input, options, this.cfg.context, this.cfg.mode);
    if (documents)
      body.documents = await documentsBody(documents);
    const response = await this.send(EVALUATE_PATH, body, options.timeoutMs);
    if (documents && !response.parts) {
      throw new GovernorAPIError("This Governor server does not read documents: it checked the message alone. Update the server.", 200, response);
    }
    const checked = response.parts ? response.parts.map((p) => p.kind === "message" ? input : p.text ?? "").join("\n\n") : input;
    const at = toUnits(checked);
    if (at) {
      if (response.marks?.length)
        response.marks = response.marks.map((m) => ({ ...m, start: at(m.start), end: at(m.end) }));
      if (response.parts) {
        response.parts = response.parts.map((p) => ({
          ...p,
          start: at(p.start),
          end: at(p.end),
          chunks: p.chunks.map((c) => ({ ...c, start: at(c.start), end: at(c.end) }))
        }));
      }
    }
    if (this.cfg.mode === "monitor" && options.mode === void 0 && response.mode === "action" && !this.mismatchWarned) {
      this.mismatchWarned = true;
      warn('this app is in action mode on the server, but the client was created with mode "monitor", so blocked messages are not enforced by this client. Create the client with mode "action" to enforce the verdicts.');
    }
    return response;
  }
  /**
   * Like query(), but in action mode a BLOCK verdict throws EvaluationBlockedError (its `response` has the reasons).
   * In monitor mode it never throws on a verdict. The decision acted on is enforced_decision, or final_decision from
   * a server older than modes.
   */
  async check(input = "", options = {}) {
    const response = await this.query(input, options);
    const enforcing = (options.mode ?? this.cfg.mode) === "action" || response.mode === "action";
    if (enforcing && enforced(response) === "BLOCK")
      throw new EvaluationBlockedError(response);
    return response;
  }
  /**
   * Send `input` in the background without waiting. Resolves to the response, or to null when the check failed, timed
   * out (10 s) or was dropped (backlog full); never rejects. Errors, and an error thrown by `callback`, are logged.
   */
  submit(input, options = {}, callback) {
    if (this.pending >= SUBMIT_BACKLOG) {
      this.dropped += 1;
      warn(`background check dropped: backlog full (${this.dropped} dropped so far)`);
      return Promise.resolve(null);
    }
    this.pending += 1;
    return this.query(input, { ...options, timeoutMs: options.timeoutMs ?? SUBMIT_TIMEOUT_MS }).then(async (response) => {
      try {
        await callback?.(response);
      } catch (error) {
        warn("background check callback failed", error);
      }
      return response;
    }, (error) => {
      warn("background check failed", error);
      return null;
    }).finally(() => {
      this.pending -= 1;
    });
  }
  /**
   * Fast personal-data and secret scan, no policy evaluation; recorded in the audit as a scan. `context`: labels kept
   * with the record (for an agent: session, step kind, tool name). Throws EvaluationBlockedError on an enforced BLOCK.
   */
  async scan(input, options = {}) {
    const body = { input };
    if (options.context)
      body.context = options.context;
    const response = await this.send(SCAN_PATH, body, options.timeoutMs);
    if ((response.enforced_decision || response.decision) === "BLOCK")
      throw new EvaluationBlockedError(response);
    return response;
  }
  /**
   * Check a document, page by page: one evaluation per page. Returns the result even when a page is BLOCKed.
   * @deprecated Send the file or its text in `documents` on query() or check(): one evaluation of the whole document.
   */
  async document(pages, options = {}) {
    const { fileName, ...rest } = options;
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      const response = await this.query(pages[i], {
        ...rest,
        channel: rest.channel ?? "document",
        context: { ...rest.context ?? {}, doc_page: i + 1, file_name: fileName }
      });
      out.push({ page: i + 1, text: pages[i], response });
    }
    return { fileName, pageCount: pages.length, finalDecision: worstDecision(out.map((p) => p.response.final_decision)), pages: out };
  }
  /**
   * Check a document FILE (PDF, DOCX, TXT, CSV, XLSX) in one call: query() with the file as its one document, in the
   * shape of the older upload route. The server reads the file. Returns the result even on BLOCK, so the caller can
   * show the issues.
   */
  async documentFile(file, options = {}, filename) {
    const name = filename ?? file.name ?? "";
    const { channelType, ...rest } = options;
    const response = await this.query("", { ...rest, channel: rest.channel ?? channelType, documents: [{ name, data: file }] });
    const doc = response.parts[0];
    const text = doc.text ?? "";
    return {
      ...response,
      modified_content: doc.modified_content ?? null,
      parts: void 0,
      file_name: name,
      page_count: doc.chunks.length,
      chunks: doc.chunks.map((c) => ({
        label: c.label,
        char_start: c.start,
        char_end: c.end,
        char_count: c.end - c.start,
        text: text.slice(c.start - doc.start, c.end - doc.start)
      }))
    };
  }
  /**
   * The checks a message with this context would get, without evaluating or recording anything: each declared fact
   * with its value and the layer it came from (app_default, session, request), and the errors. The client's context
   * is sent under `sessionContext`, as on every call.
   */
  checkContext(options = {}) {
    const sessionContext = { ...this.cfg.context ?? {}, ...options.sessionContext ?? {} };
    const body = {};
    if (Object.keys(sessionContext).length)
      body.session_context = sessionContext;
    if (options.contextFacts)
      body.context_facts = options.contextFacts;
    return this.send(CONTEXT_CHECK_PATH, body, options.timeoutMs);
  }
  /** The context fields the app's packs read (or the packs named), with their values, the question to ask and what each
   *  pack does when a field is not declared. Build a context form from this rather than a fixed list. */
  contextSchema(options = {}) {
    const q = options.packIds?.length ? `?pack_ids=${encodeURIComponent(options.packIds.join(","))}` : "";
    return this.send(CONTEXT_SCHEMA_PATH + q, void 0, options.timeoutMs, "GET");
  }
  /** The default context profiles: named presets ("Support reply", "Patient communication", ...) an app can start from. */
  contextProfiles(options = {}) {
    return this.send(CONTEXT_PROFILES_PATH, void 0, options.timeoutMs, "GET");
  }
  /**
   * Open a Session whose context is sent with every call. When the client or the session has context, Governor checks
   * it once here (3 s): a refusal throws ContextError; if Governor is slow, down or answers with an error, a warning is
   * logged and the session is returned anyway.
   */
  async session(sessionId, options = {}) {
    const session = new Session(this, sessionId || newSessionId(), options.context);
    if (Object.keys({ ...this.cfg.context ?? {}, ...session.context }).length === 0)
      return session;
    let check;
    try {
      check = await this.checkContext({ sessionContext: session.context, timeoutMs: CONTEXT_CHECK_TIMEOUT_MS });
    } catch (error) {
      warn("context check skipped; the first call will report a lasting problem", error);
      return session;
    }
    if (check.errors?.length)
      throw new ContextError(check.errors);
    return session;
  }
  /** POST a JSON body (or a form), or GET, and return the parsed answer; 4xx/5xx and network failures become the SDK's errors. */
  async send(path5, body, timeoutMs, method = "POST") {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const headers = { "X-API-Key": this.cfg.apiKey };
    if (!isForm && method === "POST")
      headers["Content-Type"] = "application/json";
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs ?? this.cfg.timeoutMs);
    let res;
    try {
      res = await this.cfg.fetch(this.cfg.baseUrl + path5, {
        method,
        headers,
        body: method === "GET" ? void 0 : isForm ? body : JSON.stringify(body),
        signal: ctl.signal,
        cache: "no-store"
      });
    } catch (e) {
      const why = e instanceof Error && e.name === "AbortError" ? "timed out" : "could not be reached";
      throw new GovernorConnectionError(`Governor ${why}`);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let json2;
    try {
      json2 = text ? JSON.parse(text) : void 0;
    } catch {
      json2 = void 0;
    }
    if (!res.ok) {
      const detail = detailOf(json2) ?? res.statusText;
      if (res.status === 401 || res.status === 403)
        throw new GovernorAuthError(detail, res.status);
      if (res.status === 429)
        throw new GovernorRateLimitError(detail);
      if (res.status === 400 || res.status === 422)
        throw new GovernorValidationError(detail, res.status);
      throw new GovernorAPIError(`Governor API error ${res.status}`, res.status, json2, text);
    }
    return json2;
  }
};
var Session = class {
  api;
  sessionId;
  context;
  constructor(api, sessionId, context) {
    this.api = api;
    this.sessionId = sessionId;
    this.context = { ...context };
  }
  with(options) {
    return { ...options, sessionId: this.sessionId, sessionContext: this.context };
  }
  query(input = "", options = {}) {
    return this.api.query(input, this.with(options));
  }
  check(input = "", options = {}) {
    return this.api.check(input, this.with(options));
  }
  submit(input, options = {}, callback) {
    return this.api.submit(input, this.with(options), callback);
  }
};
function newSessionId() {
  const c = globalThis.crypto;
  return c?.randomUUID ? c.randomUUID().replace(/-/g, "") : Math.random().toString(16).slice(2) + Date.now().toString(16);
}

// node_modules/@nakodax/governor/dist/client.js
var DEFAULT_BASE_URL = "https://api.governorai.studio";
var GovernorClient = class {
  baseUrl;
  evaluate;
  constructor(opts) {
    if (!opts.apiKey)
      throw new Error("GovernorClient needs an apiKey");
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.evaluate = new EvaluateAPI({
      baseUrl: this.baseUrl,
      apiKey: opts.apiKey,
      mode: opts.mode,
      timeoutMs: opts.timeoutMs ?? 3e4,
      context: opts.context,
      // Looked up per call, so a fetch installed later (instrumentation, a test stub) is the one used.
      fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init))
    });
  }
  /** Context set once for a conversation or job; see `EvaluateAPI.session`. */
  session(sessionId, options) {
    return this.evaluate.session(sessionId, options);
  }
};

// src/core.ts
var CALL_TIMEOUT_MS = 6e4;
var LOG_MAX_BYTES = 1e6;
var LOCK_STALE_MS = 10 * 6e4;
var SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;
var BASE_URL = "https://api.governorai.studio";
var CREDENTIALS_FILE = "credentials.json";
function settings(dir) {
  const saved = readJson(dir, CREDENTIALS_FILE) ?? {};
  const at = typeof saved.connected_at === "string" ? Date.parse(saved.connected_at) : NaN;
  return {
    apiKey: typeof saved.api_key === "string" && saved.api_key ? saved.api_key : void 0,
    connectedAt: Number.isNaN(at) ? Infinity : at
  };
}
function forgetKey(dir, refused) {
  if (settings(dir).apiKey !== refused) return;
  fs.rmSync(path.join(dir, CREDENTIALS_FILE), { force: true });
  log(dir, "Governor refused the key: signed out; the next session start opens the sign-in");
}
function makeClient(dir, fetchImpl) {
  const { apiKey } = settings(dir);
  if (!apiKey) return void 0;
  const guarded = (async (input, init) => {
    const res = await (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error" });
    if (res.status === 401) forgetKey(dir, apiKey);
    return res;
  });
  return new GovernorClient({ apiKey, baseUrl: BASE_URL, fetch: guarded });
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
function textHash(text) {
  return createHash("sha256").update(text).digest("hex");
}
function errorClass(e) {
  if (!(e instanceof Error)) return typeof e;
  const { statusCode, status, code } = e;
  const detail = [statusCode ?? status, code].filter((d) => typeof d === "number" || typeof d === "string");
  return [e.name, ...detail].join(" ");
}
function retryable(e) {
  const status = e.statusCode;
  return typeof status !== "number" || status >= 500 || [401, 403, 429].includes(status);
}
var PROMPT_CONTEXT = { to: "vendor", via: "chat" };
async function record(client, dir, msg, timeoutMs = CALL_TIMEOUT_MS) {
  const text = normalise(msg.text);
  if (!text) return { ok: false, error: "empty", retry: false };
  const ids = `session=${msg.sessionId} message=${msg.messageId ?? "-"}`;
  const firstInSession = !hasLedger(dir, msg.sessionId);
  let response;
  try {
    response = await client.evaluate.query(text, {
      context: { source: msg.source, session_id: msg.sessionId, message_id: msg.messageId },
      contextFacts: { ...PROMPT_CONTEXT },
      requestId: msg.messageId?.slice(0, 50),
      timeoutMs
    });
  } catch (e) {
    log(dir, `${ids} send failed: ${errorClass(e)}`);
    return { ok: false, error: errorClass(e), retry: retryable(e) };
  }
  if (typeof response?.audit_id !== "string") {
    log(dir, `${ids} send failed: BadResponse`);
    return { ok: false, error: "BadResponse", retry: true };
  }
  if (response.mode === "action" && firstInSession) {
    log(dir, `${ids} app is in action mode; the connector never blocks, so audit BLOCKs did not stop the prompt`);
  }
  return { ok: true, auditId: response.audit_id, hash: textHash(text) };
}
function ledgerFile(dir, sessionId) {
  if (!SAFE_SESSION_ID.test(sessionId)) throw new Error("unsafe session id");
  const sent = path.join(dir, "sent");
  fs.mkdirSync(sent, { recursive: true, mode: 448 });
  return path.join(sent, `${sessionId}.jsonl`);
}
function hasLedger(dir, sessionId) {
  try {
    return fs.existsSync(ledgerFile(dir, sessionId));
  } catch {
    return false;
  }
}
function appendSent(dir, sessionId, hash, rejected = false) {
  const entry = rejected ? { h: hash, rejected: true } : { h: hash };
  fs.appendFileSync(ledgerFile(dir, sessionId), JSON.stringify(entry) + "\n", { mode: 384 });
}
function pruneLedgers(dir, maxAgeMs) {
  const sent = path.join(dir, "sent");
  if (!fs.existsSync(sent)) return;
  for (const name of fs.readdirSync(sent)) {
    const file = path.join(sent, name);
    if (name.endsWith(".jsonl") && Date.now() - fs.statSync(file).mtimeMs > maxAgeMs) fs.rmSync(file, { force: true });
  }
}
function sentCounts(dir, sessionId) {
  const file = ledgerFile(dir, sessionId);
  const counts = /* @__PURE__ */ new Map();
  if (!fs.existsSync(file)) return counts;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    let h;
    try {
      h = JSON.parse(line).h;
    } catch {
      continue;
    }
    if (typeof h === "string") counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  return counts;
}
function surplus(prompts, sent) {
  const seen = /* @__PURE__ */ new Map();
  return prompts.filter((p) => {
    const h = textHash(normalise(p.text));
    const n = seen.get(h) ?? 0;
    seen.set(h, n + 1);
    return n >= (sent.get(h) ?? 0);
  });
}
function acquireLock(dir) {
  const file = path.join(dir, "backfill.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.closeSync(fs.openSync(file, "wx", 384));
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let mtimeMs;
      try {
        mtimeMs = fs.statSync(file).mtimeMs;
      } catch (statError) {
        if (statError.code === "ENOENT") continue;
        throw statError;
      }
      if (Date.now() - mtimeMs < LOCK_STALE_MS) return false;
      fs.rmSync(file, { force: true });
    }
  }
  return false;
}
function releaseLock(dir) {
  fs.rmSync(path.join(dir, "backfill.lock"), { force: true });
}
function readJson(dir, name) {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) return void 0;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    log(dir, `${name} unreadable (${errorClass(e)}); starting it again`);
    return void 0;
  }
}
function writeJson(dir, name, value) {
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 384 });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
async function runHook(source, name, main2) {
  const env = { ...process.env, GOVERNOR_STATE_DIR: void 0 };
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    await main2(Buffer.concat(chunks).toString("utf8"), env);
  } catch (e) {
    try {
      log(stateDir(env, source), `${name} failed: ${errorClass(e)}`);
    } catch {
    }
  } finally {
    process.exit(0);
  }
}

// src/backfill.ts
import fs3 from "node:fs";
import path4 from "node:path";

// src/connect.ts
import { spawn } from "node:child_process";
import { createHash as createHash2, randomBytes } from "node:crypto";
import fs2 from "node:fs";
import http from "node:http";
import path2 from "node:path";
var CLIENT_NAME = "Claude Code";
var RECORD_SCOPE = "governor:record";
var SIGN_IN_TIMEOUT_MS = 5 * 6e4;
var b64url = (b) => b.toString("base64url");
function defaultOpen(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => void 0).unref();
  } catch {
  }
}
function listen(state, timeoutMs) {
  return new Promise((ready, fail) => {
    let settle, reject;
    const code = new Promise((res, rej) => {
      settle = res;
      reject = rej;
    });
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const page = (text) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>Governor</title><p style="font:16px system-ui;margin:40px">${text}</p>`);
      if (url.searchParams.get("state") !== state) {
        page("This sign-in is not the one Claude Code started.");
        return;
      }
      const error = url.searchParams.get("error");
      if (error) {
        page("Not connected. You can close this tab.");
        reject(new Error(error === "access_denied" ? "cancelled" : error));
        return;
      }
      page("Connected. You can close this tab and go back to Claude Code.");
      settle(url.searchParams.get("code") ?? "");
    });
    const timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
    const close = () => {
      clearTimeout(timer);
      server.close();
    };
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => ready({ port: server.address().port, code, close }));
  });
}
async function json(res, what) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${what} refused: ${String(body.error_description ?? body.error ?? res.status)}`);
  return body;
}
async function connect(env, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const print = deps.print ?? ((line) => console.log(line));
  const base = deps.baseUrl ?? BASE_URL;
  const dir = stateDir(env, "claude-code");
  const state = b64url(randomBytes(16));
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash2("sha256").update(verifier).digest());
  const server = await listen(state, deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
  const redirectUri = `http://127.0.0.1:${server.port}/callback`;
  try {
    const meta = await json(await fetchImpl(`${base}/.well-known/oauth-authorization-server`, { redirect: "error" }), "Governor");
    const client = await json(await fetchImpl(String(meta.registration_endpoint), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: CLIENT_NAME, redirect_uris: ["http://127.0.0.1/callback"] })
    }), "Registration");
    const authorize = new URL(String(meta.authorization_endpoint));
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: String(client.client_id),
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: RECORD_SCOPE,
      state
    })) authorize.searchParams.set(k, v);
    print(`Opening the browser to sign in to Governor. If it does not open, go to:
${authorize}`);
    (deps.openBrowser ?? defaultOpen)(authorize.toString());
    const code = await server.code;
    const issued = await json(await fetchImpl(String(meta.token_endpoint), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: String(client.client_id),
        redirect_uri: redirectUri
      })
    }), "Sign-in");
    if (typeof issued.api_key !== "string") throw new Error("Governor did not return a key");
    const file = path2.join(dir, CREDENTIALS_FILE);
    fs2.writeFileSync(file, JSON.stringify({
      api_key: issued.api_key,
      app_id: issued.app_id,
      app_name: issued.app_name,
      connected_at: (/* @__PURE__ */ new Date()).toISOString()
    }, null, 2), { mode: 384 });
    fs2.chmodSync(file, 384);
    log(dir, `connected: app ${String(issued.app_id)}`);
    print(`Connected to Governor. Prompts, tool calls and replies are now recorded in "${String(issued.app_name)}".`);
    return 0;
  } catch (e) {
    const why = e instanceof Error ? e.message : errorClass(e);
    log(dir, `connect failed: ${errorClass(e)}`);
    print(`Not connected: ${why}.`);
    return 1;
  } finally {
    server.close();
  }
}
var SIGN_IN_GAP_MS = SIGN_IN_TIMEOUT_MS + 6e4;
async function signInOnce(env, dir, deps = {}) {
  const mark = path2.join(dir, "signin.started");
  try {
    if (Date.now() - fs2.statSync(mark).mtimeMs < SIGN_IN_GAP_MS) return;
  } catch {
  }
  fs2.writeFileSync(mark, "", { mode: 384 });
  try {
    await connect(env, { print: () => void 0, ...deps });
  } finally {
    fs2.rmSync(mark, { force: true });
  }
}

// src/transcript.ts
import os2 from "node:os";
import path3 from "node:path";
var SOURCE = "claude-code";
function projectsRoot(env) {
  return path3.join(env.CLAUDE_CONFIG_DIR || path3.join(os2.homedir(), ".claude"), "projects");
}
function isProjectFolder(root, folder) {
  return typeof folder === "string" && path3.isAbsolute(folder) && path3.dirname(path3.resolve(folder)) === path3.resolve(root);
}
function readProjects(dir) {
  const value = readJson(dir, "projects.json");
  if (Array.isArray(value)) log(dir, "projects.json has the old list form; starting it again");
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, t]) => typeof t === "number"));
}
var WRAPPERS = [
  "<command-name>",
  "<command-message>",
  "<local-command-stdout>",
  "<local-command-caveat>",
  "<system-reminder>",
  "<task-notification>",
  "[Request interrupted by user"
];
var NOT_TYPED_KINDS = /* @__PURE__ */ new Set(["task-notification", "host_synthetic", "scheduled", "peer", "sdk"]);
function isWrapper(text) {
  const t = text.trimStart();
  return WRAPPERS.some((w) => t.startsWith(w));
}
function typedPrompts(fileText) {
  const prompts = [];
  let skipped = 0;
  for (const raw of fileText.split("\n")) {
    if (!raw.includes('"user"')) continue;
    let line;
    try {
      line = JSON.parse(raw);
    } catch {
      skipped++;
      continue;
    }
    if (!line || typeof line !== "object" || line.type !== "user") continue;
    if (line.isMeta || line.isSidechain || line.isCompactSummary) continue;
    const kind = line.origin && typeof line.origin === "object" ? line.origin.kind : void 0;
    if (kind !== void 0 && kind !== "human") {
      if (typeof kind !== "string" || !NOT_TYPED_KINDS.has(kind)) skipped++;
      continue;
    }
    const content = line.message?.content;
    let parts;
    if (typeof content === "string") {
      parts = [content];
    } else if (Array.isArray(content)) {
      const blocks = content;
      if (blocks.some((b) => b?.type === "tool_result")) continue;
      parts = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text);
    } else {
      skipped++;
      continue;
    }
    const kept = parts.filter((p) => !isWrapper(p));
    const text = normalise(kept);
    if (!text) continue;
    const time = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN;
    if (typeof line.uuid !== "string" || Number.isNaN(time)) {
      skipped++;
      continue;
    }
    prompts.push({ uuid: line.uuid, messageId: typeof line.promptId === "string" ? line.promptId : line.uuid, text, time });
  }
  return { prompts, skipped };
}

// src/backfill.ts
var RETENTION_MS = 30 * 24 * 60 * 6e4;
var RECENT_MS = 5 * 6e4;
var BUDGET_MS = 5 * 6e4;
var FIRST_SEEN_MARGIN_MS = 6e4;
var KEY_CHECK_TIMEOUT_MS = 1e4;
async function main(stdinText, env, fetchImpl, signIn = signInOnce) {
  const dir = stateDir(env, SOURCE);
  let currentSession;
  try {
    currentSession = JSON.parse(stdinText).session_id;
  } catch {
    log(dir, "backfill: input is not JSON");
    return;
  }
  await makeClient(dir, fetchImpl)?.evaluate.checkContext({ timeoutMs: KEY_CHECK_TIMEOUT_MS }).catch(() => void 0);
  if (!settings(dir).apiKey) await signIn(env, dir);
  if (!settings(dir).apiKey) {
    log(dir, "backfill: no api key configured");
    return;
  }
  const client = makeClient(dir, fetchImpl);
  if (!client || !acquireLock(dir)) return;
  try {
    await backfill(client, dir, env, currentSession);
    pruneLedgers(dir, RETENTION_MS);
  } finally {
    releaseLock(dir);
  }
}
async function backfill(client, dir, env, currentSession) {
  const started = Date.now();
  const root = projectsRoot(env);
  const projects = Object.entries(readProjects(dir)).filter(([folder]) => isProjectFolder(root, folder));
  const { connectedAt } = settings(dir);
  const previous = readJson(dir, "scanned.json");
  const scanned = Object.fromEntries(Object.entries(
    previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}
  ).filter(([, m]) => typeof m === "number" && started - m < RETENTION_MS));
  for (const [folder, firstSeen] of projects) {
    for (const file of transcripts(dir, folder)) {
      if (Date.now() - started >= BUDGET_MS) break;
      const sessionId = path4.basename(file, ".jsonl");
      let outcome;
      let mtime = 0;
      try {
        mtime = fs3.statSync(file).mtimeMs;
        if (started - mtime >= RETENTION_MS || (scanned[file] ?? -1) >= mtime) continue;
        if (sessionId === currentSession || started - mtime < RECENT_MS) continue;
        outcome = await sendFile(client, dir, file, sessionId, Math.max(firstSeen - FIRST_SEEN_MARGIN_MS, connectedAt), started);
      } catch (e) {
        log(dir, `session=${sessionId} backfill file failed: ${errorClass(e)}`);
        outcome = "skip";
      }
      if (outcome === "stop") return writeJson(dir, "scanned.json", scanned);
      if (outcome === "done") {
        scanned[file] = mtime;
        writeJson(dir, "scanned.json", scanned);
      }
    }
  }
  writeJson(dir, "scanned.json", scanned);
}
function transcripts(dir, folder) {
  try {
    return fs3.readdirSync(folder).filter((n) => n.endsWith(".jsonl")).map((n) => path4.join(folder, n));
  } catch (e) {
    log(dir, `backfill: project folder unreadable (${errorClass(e)})`);
    return [];
  }
}
async function sendFile(client, dir, file, sessionId, since, started) {
  const sent = sentCounts(dir, sessionId);
  const { prompts, skipped } = typedPrompts(fs3.readFileSync(file, "utf8"));
  if (skipped) log(dir, `session=${sessionId} backfill skipped ${skipped} transcript lines of unknown shape`);
  for (const prompt of surplus(prompts.filter((p) => p.time >= since), sent)) {
    if (Date.now() - started >= BUDGET_MS) return "stop";
    const result = await record(client, dir, { text: prompt.text, source: SOURCE, sessionId, messageId: prompt.messageId });
    if (result.ok) appendSent(dir, sessionId, result.hash);
    else if (result.retry) return "stop";
    else appendSent(dir, sessionId, textHash(prompt.text), true);
  }
  return "done";
}

// src/run-backfill.ts
void runHook(SOURCE, "backfill", main);
