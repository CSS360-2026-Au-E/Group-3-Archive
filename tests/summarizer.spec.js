// Tests for src/ollama/summarizer.js. Ollama is replaced with a fake: the
// tests swap out axios.post, so nothing is sent over the network.

const { describe, it, beforeEach, afterEach } = require("mocha");
const assert = require("assert");
const { EventEmitter } = require("events");
const axios = require("axios");
const { Events } = require("discord.js");

const { askLogs } = require("../src/ollama/ask");
const { summarizeLog, summarizeRange, chat, SummaryError, parseLog } = require("../src/ollama/summarizer");
const { formatSlashError } = require("../src/slashErrors");
const { registerSlashCommands } = require("../src/slashCommands");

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
const META = { channelName: "general", date: "2026-11-28" };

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
      assert.ok(!Object.hasOwn(calls[0].body, "format"));
    });
  });

  it("sends the summary schema to Ollama for each part and the merge", async function () {
    process.env.SUMMARY_CHUNK_CHARS = "1000";
    const longLog = [1, 2].map((i) => line(`10:0${i}:00`, `noah: ${"x".repeat(700)}`)).join("\n");
    fakeOllama(() => GOOD_REPLY);

    assert.strictEqual((await summarizeLog(longLog, META)).parts, 2);
    assert.strictEqual(calls.length, 3);
    assert.match(calls[2].body.messages[0].content, /Merge them into ONE summary/);
    const format = calls[0].body.format;
    assert.strictEqual(format.type, "object");
    assert.deepStrictEqual([...format.required].sort(), Object.keys(JSON.parse(GOOD_REPLY)).sort());
    assert.strictEqual(format.properties.overview.minLength, 1);
    assert.deepStrictEqual(format.properties.topics.items.required, ["topic", "summary", "outcome"]);
    assert.deepStrictEqual(format.properties.actionItems.items.required, ["task", "owner", "due"]);
    for (const call of calls) assert.deepStrictEqual(call.body.format, format);
  });

  describe("error kinds", function () {
    const cases = [
      ["Ollama is not running", () => { throw networkError("ECONNREFUSED"); }, "unavailable"],
      ["the model takes too long", () => { throw networkError("ECONNABORTED"); }, "timeout"],
      ["the model isn't pulled (HTTP 404)", () => { throw httpError(404); }, "http"],
      ["the reply is empty", () => "", "bad_output"],
      ["the reply content isn't text", () => ({ overview: "Unexpected response envelope" }), "bad_output"],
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
        assert.strictEqual(calls.length, kind === "bad_output" ? 2 : 1);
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

  describe("response validation", function () {
    const summary = JSON.parse(GOOD_REPLY);
    // Unusable replies: rejected, retried once, then a user-facing error
    const malformed = [
      ["an empty object", {}],
      ["an array instead of an object", []],
      ["a missing required list", { ...summary, decisions: undefined }],
      ["a blank overview", { ...summary, overview: " \t\n" }],
      ["a numeric overview", { ...summary, overview: 3 }],
      ["a non-array list", { ...summary, topics: {} }],
    ];

    for (const [name, reply] of malformed) {
      it(`returns a user-facing error after two attempts with ${name}`, async function () {
        fakeOllama(() => JSON.stringify(reply));

        await assert.rejects(summarizeLog(LOG, META), (err) => {
          assert.strictEqual(err.kind, "bad_output");
          assert.match(formatSlashError(err), /unreadable result/);
          return true;
        });
        assert.strictEqual(calls.length, 2);
      });
    }

    // Bad entries inside the lists: dropped, the rest kept, no retry
    const badEntries = [
      ["a malformed topic after a valid topic", { topics: [...summary.topics, null] }, "topics", summary.topics],
      ["a topic with a blank description", { topics: [...summary.topics, { topic: "Demo", summary: " ", outcome: "" }] }, "topics", summary.topics],
      ["an action item with a blank task", { actionItems: [{ task: " ", owner: "", due: "" }, { task: "Plan", owner: "", due: "" }] }, "actionItems", [{ task: "Plan", owner: "", due: "" }]],
      ["a non-string decision", { decisions: ["Hold a demo", false] }, "decisions", ["Hold a demo"]],
      ["a blank question", { openQuestions: ["\t", "Which room?"] }, "openQuestions", ["Which room?"]],
    ];

    for (const [name, change, field, expected] of badEntries) {
      it(`drops ${name} and keeps the rest in one attempt`, async function () {
        fakeOllama(() => JSON.stringify({ ...summary, ...change }));

        const result = await summarizeLog(LOG, META);
        assert.deepStrictEqual(result[field], expected);
        assert.strictEqual(calls.length, 1);
      });
    }

    it("fills in missing optional fields of an entry", async function () {
      fakeOllama(() => JSON.stringify({
        ...summary,
        topics: [{ topic: "Demo", summary: "Plans" }],
        actionItems: [{ task: "Plan", owner: 7 }],
      }));

      const result = await summarizeLog(LOG, META);
      assert.deepStrictEqual(result.topics, [{ topic: "Demo", summary: "Plans", outcome: "" }]);
      assert.deepStrictEqual(result.actionItems, [{ task: "Plan", owner: "", due: "" }]);
      assert.strictEqual(calls.length, 1);
    });

    it("accepts empty lists and trims the overview in one attempt", async function () {
      fakeOllama(() => JSON.stringify({ ...summary, overview: " A short chat. ", topics: [] }));

      assert.deepStrictEqual(await summarizeLog(LOG, META), {
        overview: "A short chat.",
        topics: [],
        decisions: [],
        actionItems: [],
        openQuestions: [],
        messageCount: 2,
        parts: 1,
        days: 1,
        truncated: false,
      });
      assert.strictEqual(calls.length, 1);
    });

    it("keeps empty outcome, owner and due strings", async function () {
      const task = { task: "Book the room", owner: "", due: "" };
      fakeOllama(() => JSON.stringify({ ...summary, actionItems: [task] }));

      const result = await summarizeLog(LOG, META);
      assert.deepStrictEqual(result.topics, summary.topics);
      assert.deepStrictEqual(result.actionItems, [task]);
      assert.strictEqual(calls.length, 1);
    });

    it("adds corrective instructions without copying the rejected response or changing the transcript", async function () {
      const invalid = JSON.stringify({ overview: "Rejected response text" });
      fakeOllama(() => (calls.length === 1 ? invalid : GOOD_REPLY));

      assert.strictEqual((await summarizeLog(LOG, META)).overview, summary.overview);
      assert.strictEqual(calls.length, 2);
      const [first, retry] = calls.map(({ body }) => body.messages);
      assert.strictEqual(retry.length, first.length);
      assert.ok(retry[0].content.startsWith(first[0].content));
      assert.doesNotMatch(first[0].content, /previous response was invalid/i);
      assert.match(retry[0].content, /previous response was invalid/i);
      assert.match(retry[0].content, /required JSON fields/i);
      assert.match(retry[0].content, /non-blank overview/i);
      assert.match(retry[0].content, /empty arrays/i);
      assert.deepStrictEqual(retry[1], first[1]);
      assert.deepStrictEqual(calls[1].body.format, calls[0].body.format);
      assert.doesNotMatch(JSON.stringify(retry), /Rejected response text/);
    });

    it("retries the merge using the same valid part summaries", async function () {
      const nextDate = "2026-11-29";
      const merged = { ...summary, overview: "The team planned and booked the demo." };
      fakeOllama(() => {
        if (calls.length < 3) return GOOD_REPLY;
        return calls.length === 3 ? "{}" : JSON.stringify(merged);
      });

      const result = await summarizeRange([{
        date: META.date,
        text: LOG,
      }, {
        date: nextDate,
        text: `[${nextDate} 11:00:00] [Archive #general] ana: Room booked`,
      }], { channelName: META.channelName, from: META.date, to: nextDate });

      assert.deepStrictEqual(result, {
        ...merged, parts: 2, days: 2, messageCount: 3, truncated: false, from: META.date, to: nextDate,
      });
      assert.strictEqual(calls.length, 4);
      const [mergePrompt, retryPrompt] = calls.slice(2).map(({ body }) => body.messages);
      assert.ok(mergePrompt[1].content.includes(`Part 1 (${META.date}):\n${GOOD_REPLY}`));
      assert.ok(mergePrompt[1].content.includes(`Part 2 (${nextDate}):\n${GOOD_REPLY}`));
      assert.match(retryPrompt[0].content, /previous response was invalid/i);
      assert.deepStrictEqual(retryPrompt[1], mergePrompt[1]);
      assert.deepStrictEqual(calls[3].body.format, calls[2].body.format);
    });

    it("edits the deferred slash command reply with a safe error after an invalid retry", async function () {
      fakeOllama(() => '{"overview":"Private response text"}');
      const channel = { id: "channel", name: "general", permissionsFor: () => ({ has: () => true }) };
      const client = new EventEmitter();
      registerSlashCommands(client, {
        getLog: async () => ({ channelName: channel.name, date: META.date, count: 2, text: LOG }),
      });
      const [handler] = client.listeners(Events.InteractionCreate);
      const replies = [];

      await handler({
        commandName: "summary",
        isChatInputCommand: () => true,
        inGuild: () => true,
        guild: { name: "Archive" },
        guildId: "guild",
        channel,
        options: { getChannel: () => null, getString: (name) => (name === "date" ? META.date : null) },
        deferReply: async (reply) => replies.push(reply),
        editReply: async (reply) => replies.push(reply),
        deferred: true,
      });

      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(replies[0], { ephemeral: true });
      assert.match(replies.at(-1), /unreadable result/);
      assert.doesNotMatch(replies.at(-1), /Private response text|summary\.topics/);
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

    it("uses the remaining time for a corrective retry", async function () {
      const realNow = Date.now;
      let now = realNow();
      Date.now = () => now;
      fakeOllama(() => {
        now += 2000;
        return calls.length === 1 ? "{}" : GOOD_REPLY;
      });

      try {
        await summarizeLog(LOG, { ...META, deadline: now + 5000 });
        assert.deepStrictEqual(calls.map(({ options }) => options.timeout), [5000, 3000]);
      } finally {
        Date.now = realNow;
      }
    });

    it("doesn't retry an invalid reply when the deadline's safety margin is reached", async function () {
      const realNow = Date.now;
      let now = realNow();
      Date.now = () => now;
      fakeOllama(() => {
        now += 4000;
        return "{}";
      });

      try {
        await assert.rejects(summarizeLog(LOG, { ...META, deadline: now + 5000 }), { kind: "timeout" });
        assert.strictEqual(calls.length, 1);
      } finally {
        Date.now = realNow;
      }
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

    it("holds the shared slot during a corrective retry and releases it when the retry fails", async function () {
      let startRetry;
      const retryStarted = new Promise((resolve) => { startRetry = resolve; });
      let finishRetry;
      const retry = new Promise((resolve) => { finishRetry = resolve; });
      fakeOllama(() => {
        if (calls.length === 1) return "{}";
        startRetry();
        return retry;
      });
      const failure = assert.rejects(summarizeLog(LOG, META), { kind: "bad_output" });
      const days = [{ date: META.date, text: LOG }];
      const where = { guildName: "Archive", channelName: "general" };

      try {
        await Promise.race([retryStarted, failure]);
        await assert.rejects(askLogs("What did we discuss?", days, where), { kind: "busy" });
        assert.strictEqual(calls.length, 2);
      } finally {
        finishRetry("{}");
        await failure;
      }

      fakeOllama(() => '{"status":"not_found"}');
      assert.deepStrictEqual(await askLogs("What did we discuss?", days, where), { status: "not_found" });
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
