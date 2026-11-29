// Tests for src/ollama/summarizer.js. Ollama is replaced with a fake: the
// tests swap out axios.post, so nothing is sent over the network.

const { describe, it, beforeEach, afterEach } = require("mocha");
const assert = require("assert");
const axios = require("axios");

const { summarizeLog, chat, SummaryError, parseLog } = require("../src/ollama/summarizer");

// A valid summary, as the model would return it
const GOOD_REPLY = JSON.stringify({
  overview: "The team planned the demo.",
  topics: [{ topic: "Demo", summary: "noah planned the demo", outcome: "" }],
  decisions: [],
  actionItems: [],
  openQuestions: [],
});

const line = (time, text, where = "Archive #general") => `[2026-11-28 ${time}] [${where}] ${text}`;
const LOG = [line("10:00:00", "noah: let's plan the demo"), line("10:01:00", "es2: sounds good")].join("\n");

// Error objects shaped like the ones axios throws
const networkError = (code) => Object.assign(new Error(code), { code });
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

describe("Summarizer (summarizer.js)", function () {
  const realPost = axios.post;
  const savedEnv = {};
  let calls;

  // Make axios.post behave like Ollama: `reply` is a function that returns the
  // model's text, or throws an axios-style error
  function fakeOllama(reply) {
    axios.post = async (url, body, options) => {
      calls.push({ url, body, options });
      return { data: { message: { content: await reply(body) } } };
    };
  }

  beforeEach(function () {
    calls = [];
    for (const key of ["OLLAMA_MODEL", "OLLAMA_URL", "OLLAMA_MAX_CONCURRENT", "SUMMARY_CHUNK_CHARS"]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.OLLAMA_MODEL = "qwen2.5";
  });

  afterEach(function () {
    axios.post = realPost;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe("chat", function () {
    it("sends the request to Ollama's /api/chat endpoint", async function () {
      fakeOllama(() => "hello");
      process.env.OLLAMA_URL = "http://127.0.0.1:11434/";
      assert.strictEqual(await chat([{ role: "user", content: "hi" }]), "hello");
      assert.strictEqual(calls[0].url, "http://127.0.0.1:11434/api/chat");
      assert.strictEqual(calls[0].body.model, "qwen2.5");
    });
  });

  describe("error kinds", function () {
    const cases = [
      ["Ollama is not running", () => { throw networkError("ECONNREFUSED"); }, "unavailable"],
      ["the model takes too long", () => { throw networkError("ECONNABORTED"); }, "timeout"],
      ["the model isn't pulled (HTTP 404)", () => { throw httpError(404); }, "http"],
      ["the reply is empty", () => "", "bad_output"],
      ["the reply isn't JSON", () => "not json", "bad_output"],
    ];

    for (const [when, reply, kind] of cases) {
      it(`reports "${kind}" when ${when}`, async function () {
        fakeOllama(reply);
        await assert.rejects(summarizeLog(LOG, { channelName: "general", date: "2026-11-28" }), (err) => {
          assert.ok(err instanceof SummaryError);
          assert.strictEqual(err.kind, kind);
          return true;
        });
      });
    }

    it('reports "config" without calling Ollama when OLLAMA_MODEL is missing', async function () {
      delete process.env.OLLAMA_MODEL;
      fakeOllama(() => GOOD_REPLY);
      await assert.rejects(summarizeLog(LOG, { channelName: "general", date: "2026-11-28" }), { kind: "config" });
      assert.strictEqual(calls.length, 0);
    });

    it("puts the model name in the details of a 404 error, not the user message", async function () {
      fakeOllama(() => {
        throw httpError(404);
      });
      await assert.rejects(summarizeLog(LOG, { channelName: "general", date: "2026-11-28" }), (err) => {
        assert.match(err.detail, /qwen2\.5/);
        assert.doesNotMatch(err.message, /qwen2\.5/);
        return true;
      });
    });

    it("retries once after an unreadable reply", async function () {
      let attempt = 0;
      fakeOllama(() => (++attempt === 1 ? "not json" : GOOD_REPLY));
      const summary = await summarizeLog(LOG, { channelName: "general", date: "2026-11-28" });
      assert.strictEqual(summary.overview, "The team planned the demo.");
      assert.strictEqual(calls.length, 2);
    });
  });

  describe("time limit", function () {
    it("stops before calling Ollama if the deadline has passed", async function () {
      fakeOllama(() => GOOD_REPLY);
      await assert.rejects(
        summarizeLog(LOG, { channelName: "general", date: "2026-11-28", deadline: Date.now() }),
        { kind: "timeout" }
      );
      assert.strictEqual(calls.length, 0);
    });

    it("doesn't start another part once the deadline is reached", async function () {
      process.env.SUMMARY_CHUNK_CHARS = "1000"; // smallest allowed: each long message becomes its own part
      const longLog = [1, 2, 3].map((i) => line(`10:0${i}:00`, `noah: ${"x".repeat(700)}`)).join("\n");
      fakeOllama(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return GOOD_REPLY;
      });

      // 1.1 s left: the first part starts, but less than the 1 s safety margin remains after it
      await assert.rejects(
        summarizeLog(longLog, { channelName: "general", date: "2026-11-28", deadline: Date.now() + 1100 }),
        { kind: "timeout" }
      );
      assert.strictEqual(calls.length, 1);
    });

    it("never lets one model call run past the deadline", async function () {
      fakeOllama(() => GOOD_REPLY);
      await summarizeLog(LOG, { channelName: "general", date: "2026-11-28", deadline: Date.now() + 5000 });
      assert.ok(calls[0].options.timeout <= 5000);
    });
  });

  describe("one summary at a time", function () {
    it('reports "busy" while another summary is using the model, then works again', async function () {
      let finishFirst;
      fakeOllama(() => new Promise((resolve) => (finishFirst = () => resolve(GOOD_REPLY))));
      const first = summarizeLog(LOG, { channelName: "general", date: "2026-11-28" });
      await new Promise((resolve) => setImmediate(resolve)); // let the first summary start

      await assert.rejects(summarizeLog(LOG, { channelName: "dev", date: "2026-11-28" }), { kind: "busy" });

      finishFirst();
      await first;
      fakeOllama(() => GOOD_REPLY);
      const again = await summarizeLog(LOG, { channelName: "general", date: "2026-11-28" });
      assert.ok(again);
    });

    it("allows more at once when OLLAMA_MAX_CONCURRENT is raised", async function () {
      process.env.OLLAMA_MAX_CONCURRENT = "2";
      const finishers = [];
      fakeOllama(() => new Promise((resolve) => finishers.push(() => resolve(GOOD_REPLY))));
      const a = summarizeLog(LOG, { channelName: "general", date: "2026-11-28" });
      const b = summarizeLog(LOG, { channelName: "dev", date: "2026-11-28" });
      await new Promise((resolve) => setImmediate(resolve));
      finishers.forEach((finish) => finish());
      assert.ok((await a) && (await b));
    });

    it("frees the slot when a summary fails", async function () {
      fakeOllama(() => {
        throw networkError("ECONNREFUSED");
      });
      await assert.rejects(summarizeLog(LOG, { channelName: "general", date: "2026-11-28" }), { kind: "unavailable" });
      fakeOllama(() => GOOD_REPLY);
      assert.ok(await summarizeLog(LOG, { channelName: "general", date: "2026-11-28" }));
    });
  });

  describe("reading the log", function () {
    it("reads messages from channels with spaces in their names", function () {
      const log = line("10:00:00", "noah: thread message", "Archive #Bug report thread");
      assert.deepStrictEqual(parseLog(log, { guildName: "Archive", channelName: "Bug report thread" }), [
        { time: "10:00", body: "noah: thread message", isBot: false },
      ]);
    });

    it("leaves bot messages out of what the model sees", async function () {
      fakeOllama(() => GOOD_REPLY);
      const log = `${LOG}\n${line("10:02:00", "ArchiveBot#1 [BOT]: secret summary")}`;
      await summarizeLog(log, { channelName: "general", date: "2026-11-28" });
      assert.doesNotMatch(calls[0].body.messages[1].content, /secret summary/);
    });
  });
});
