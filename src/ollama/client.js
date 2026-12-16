const axios = require("axios");
const { getConfig } = require("../config");

// ---------- Errors ----------

// A SummaryError has a message that is safe to show users, and a `kind` that
// says what went wrong, so slashErrors.js can pick the right reply without
// reading the message text. `detail` holds extra information for whoever runs
// the bot (shown in the console, never in Discord).
//
//   kind          meaning
//   "config"      the bot isn't set up (e.g. OLLAMA_MODEL missing)
//   "unavailable" Ollama isn't reachable
//   "timeout"     a model call or the whole summary took too long
//   "busy"        too many summaries are already running
//   "http"        Ollama answered with an error (e.g. 404 for a model that isn't pulled)
//   "bad_output"  the model's reply was empty or not usable
class SummaryError extends Error {
  constructor(message, kind = "other", detail = "") {
    super(message);
    this.name = "SummaryError";
    this.kind = kind;
    this.detail = detail;
  }
}

// =============================================================================
// Talking to Ollama
// =============================================================================

// Build the chat endpoint URL. Accepts both styles teammates might use in .env:
//   http://127.0.0.1:11434            -> http://127.0.0.1:11434/api/chat
//   http://127.0.0.1:11434/api/chat   -> unchanged
function chatUrl() {
  const base = getConfig().ollama.url.replace(/\/+$/, ""); // drop trailing slashes
  return base.endsWith("/api/chat") ? base : `${base}/api/chat`;
}

function ollamaBaseUrl() {
  const base = getConfig().ollama.url.replace(/\/+$/, "");
  return base.endsWith("/api/chat") ? base.slice(0, -"/api/chat".length) : base;
}

// Check Ollama without generating a model response. Used by /health.
async function checkOllama() {
  const { ollama } = getConfig();
  if (!ollama.model) {
    return { status: "not_configured", detail: "OLLAMA_MODEL is not set" };
  }

  try {
    const res = await axios.get(`${ollamaBaseUrl()}/api/tags`, { timeout: 5000 });
    const models = Array.isArray(res.data?.models) ? res.data.models : [];
    // "qwen2.5" and "qwen2.5:latest" are the same model; "qwen2.5:7b" is not
    const fullName = (name) => (name.includes(":") ? name : `${name}:latest`);
    const names = new Set(
      models.map((model) => model?.name ?? model?.model).filter(Boolean).map(fullName)
    );
    if (!names.has(fullName(ollama.model))) {
      return { status: "model_missing", detail: `Model "${ollama.model}" is not pulled` };
    }
    return { status: "online", detail: `Model "${ollama.model}" is available` };
  } catch (err) {
    if (UNREACHABLE.has(err.code) || err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") {
      return { status: "unavailable", detail: "Ollama is unreachable" };
    }
    if (err.response) {
      return { status: "unavailable", detail: `Ollama returned HTTP ${err.response.status}` };
    }
    return { status: "unavailable", detail: "Ollama is unreachable" };
  }
}

// Network errors that mean "Ollama isn't there"
const UNREACHABLE = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ECONNRESET", "EAI_AGAIN"]);

// Send one request to Ollama's /api/chat endpoint and return the reply text.
//   messages    - the conversation: [{ role: "system" | "user", content: "..." }]
//   json        - true asks Ollama to force the reply to be valid JSON
//   schema      - optional JSON Schema for structured output, takes precedence over json
//   temperature - lower = more consistent/factual, higher = more creative.
//                 0.2 keeps summaries close to what was actually said.
//   timeoutMs   - longest wait for this call (defaults to the per-call limit)
async function chat(messages, { json = false, schema, temperature = 0.2, timeoutMs } = {}) {
  const { ollama } = getConfig();
  if (!ollama.model) {
    throw new SummaryError("The summary service is not set up.", "config", "OLLAMA_MODEL is not set in .env.");
  }

  let res;
  try {
    res = await axios.post(
      chatUrl(),
      {
        model: ollama.model,
        stream: false, // wait for the whole answer instead of receiving it word by word
        ...(schema || json ? { format: schema ?? "json" } : {}),
        messages,
        options: { temperature, num_ctx: ollama.numCtx },
      },
      { timeout: timeoutMs ?? ollama.callTimeoutMs }
    );
  } catch (err) {
    // Turn common failures into errors with a kind slashErrors.js understands
    if (UNREACHABLE.has(err.code)) {
      throw new SummaryError("The summary service is unavailable.", "unavailable", `${err.code} at ${chatUrl()}`);
    }
    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") {
      throw new SummaryError("The model took too long to respond.", "timeout", err.message);
    }
    if (err.response) {
      const status = err.response.status;
      const hint = status === 404 ? `model "${ollama.model}" may not be pulled` : "check the Ollama server";
      throw new SummaryError("The summary service returned an error.", "http", `HTTP ${status}: ${hint}`);
    }
    throw err; // anything else is unexpected - let it bubble up and get logged
  }

  // Ollama's reply looks like: { message: { role: "assistant", content: "..." }, ... }
  const rawContent = res.data?.message?.content;
  const content = typeof rawContent === "string" ? rawContent.trim() : "";
  if (!content) throw new SummaryError("The model returned an empty response.", "bad_output");
  return content;
}

let activeRequests = 0;

async function withOllamaSlot(task) {
  if (activeRequests >= getConfig().ollama.maxConcurrent) {
    throw new SummaryError("Another summary is already running.", "busy");
  }
  activeRequests++;
  try {
    return await task();
  } finally {
    activeRequests--;
  }
}

// ---------- Time limit ----------
//
// Discord only lets the bot edit its reply for 15 minutes. If a summary runs
// longer, the bot can't even tell the user it failed. So every summary gets a
// deadline (SUMMARY_TIME_LIMIT_SECONDS, 12 minutes by default): no model call
// may run past it, and no new part starts after it. Running out gives a
// "timeout" error while there is still time to reply.

// Milliseconds left before the deadline; throws a timeout error if none
function timeLeft(deadline) {
  const left = deadline - Date.now();
  if (left <= 1000) {
    throw new SummaryError("The summary took too long.", "timeout", "Reached SUMMARY_TIME_LIMIT_SECONDS.");
  }
  return left;
}

async function requestJson(messages, validate, deadline = Infinity, { schema, retryInstruction } = {}) {
  let requestMessages = messages;
  for (let attempt = 1; ; attempt++) {
    try {
      const timeoutMs = Math.min(getConfig().ollama.callTimeoutMs, timeLeft(deadline));
      return validate(await chat(requestMessages, { json: true, schema, timeoutMs }));
    } catch (err) {
      const retryable = err instanceof SummaryError && err.kind === "bad_output";
      if (attempt >= 2 || !retryable) throw err;

      if (retryInstruction) {
        requestMessages = messages.map((message) =>
          message.role === "system" ? { ...message, content: `${message.content}\n\n${retryInstruction}` } : message
        );
      }
    }
  }
}

module.exports = { chat, checkOllama, SummaryError, withOllamaSlot, timeLeft, requestJson };
