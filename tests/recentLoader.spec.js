// Tests for src/logsys/recentLoader.js, using fake Discord servers, channels
// and messages, and a temporary folder for the log files.

const { describe, it, beforeEach, afterEach } = require("mocha");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const registerRecentLoader = require("../src/logsys/recentLoader");
const { readLoaderSettings, readableChannels, fetchRecentMessages, loadRecentMessages } = registerRecentLoader;
const { queueLogWrite } = require("../src/logsys/messageLogger");
const { formatMessage } = require("../src/logsys/logFormat");

// ---------- Fake Discord objects ----------

// discord.js returns messages in a Collection (a Map with extra helpers)
class FakeCollection extends Map {
  map(fn) {
    return [...this.values()].map(fn);
  }
  last() {
    return [...this.values()].at(-1);
  }
}

const NOW = new Date("2026-11-29T02:00:00.000Z").getTime();
const HOUR = 60 * 60 * 1000;

let nextId = 1;
function fakeMessage(guild, channel, hoursAgo, author, content, { bot = false } = {}) {
  const createdAt = new Date(NOW - hoursAgo * HOUR);
  return {
    id: String(nextId++),
    createdAt,
    createdTimestamp: createdAt.getTime(),
    guild,
    channel,
    author: { tag: author, bot },
    content,
    attachments: new FakeCollection(),
    embeds: [],
    stickers: new FakeCollection(),
  };
}

// A channel whose history is a list of messages; fetch() pages through it
// newest first, like Discord. `readable: false` simulates missing permissions.
function fakeChannel(name, { readable = true, failFetch = false } = {}) {
  const channel = {
    id: `ch-${name}`,
    name,
    history: [],
    fetchCalls: 0,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => readable }),
    messages: {
      fetch: async ({ limit, before }) => {
        channel.fetchCalls++;
        if (failFetch) throw new Error("Missing Access");
        const newestFirst = [...channel.history].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
        const start = before ? newestFirst.findIndex((m) => m.id === before) + 1 : 0;
        return new FakeCollection(newestFirst.slice(start, start + limit).map((m) => [m.id, m]));
      },
    },
  };
  return channel;
}

function fakeGuild(name, channels, activeThreads = []) {
  return {
    name,
    members: { me: {} },
    channels: {
      cache: new FakeCollection(channels.map((c) => [c.id, c])),
      fetchActiveThreads: async () => ({ threads: new FakeCollection(activeThreads.map((t) => [t.id, t])) }),
    },
  };
}

const fakeClient = (guilds) => ({ guilds: { cache: new FakeCollection(guilds.map((g, i) => [String(i), g])) } });

function readLog(logDir, guild, channel, date) {
  return fs.readFileSync(path.join(logDir, guild, channel, `${date}.txt`), "utf8");
}

// ---------- Tests ----------

describe("Recent message loader (recentLoader.js)", function () {
  let logDir;
  const quiet = {};

  beforeEach(function () {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-recent-"));
    // Keep test output readable
    quiet.log = console.log;
    quiet.warn = console.warn;
    console.log = () => {};
    console.warn = () => {};
  });

  afterEach(function () {
    console.log = quiet.log;
    console.warn = quiet.warn;
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  describe("readLoaderSettings", function () {
    it("is off unless LOAD_RECENT_MESSAGES is true", function () {
      assert.strictEqual(readLoaderSettings({}).enabled, false);
      assert.strictEqual(readLoaderSettings({ LOAD_RECENT_MESSAGES: "false" }).enabled, false);
      assert.strictEqual(readLoaderSettings({ LOAD_RECENT_MESSAGES: " TRUE " }).enabled, true);
    });

    it("uses defaults and keeps numbers within limits", function () {
      assert.deepStrictEqual(readLoaderSettings({}), { enabled: false, days: 1, maxPerChannel: 2000 });
      assert.strictEqual(readLoaderSettings({ LOAD_RECENT_DAYS: "0" }).days, 1);
      assert.strictEqual(readLoaderSettings({ LOAD_RECENT_DAYS: "365" }).days, 30);
      assert.strictEqual(readLoaderSettings({ LOAD_RECENT_DAYS: "abc" }).days, 1);
      assert.strictEqual(readLoaderSettings({ LOAD_RECENT_MAX_PER_CHANNEL: "5" }).maxPerChannel, 100);
    });
  });

  describe("readableChannels", function () {
    it("includes active threads and leaves out channels the bot can't read", async function () {
      const general = fakeChannel("general");
      const secret = fakeChannel("secret", { readable: false });
      const category = { id: "cat", name: "Category", isTextBased: () => false };
      const thread = fakeChannel("Bug report thread");
      const guild = fakeGuild("Archive", [general, secret, category], [thread]);

      const names = (await readableChannels(guild)).map((c) => c.name);
      assert.deepStrictEqual(names, ["general", "Bug report thread"]);
    });
  });

  describe("fetchRecentMessages", function () {
    it("pages back through history and returns messages oldest first", async function () {
      const guild = fakeGuild("Archive", []);
      const channel = fakeChannel("general");
      for (let i = 0; i < 250; i++) channel.history.push(fakeMessage(guild, channel, i * 0.01, "noah", `msg ${i}`));

      const { messages, capped } = await fetchRecentMessages(channel, NOW - 24 * HOUR, 2000);
      assert.strictEqual(messages.length, 250);
      assert.strictEqual(channel.fetchCalls, 3); // 100 + 100 + 50
      assert.ok(messages[0].createdTimestamp < messages[249].createdTimestamp);
      assert.strictEqual(capped, false);
    });

    it("stops at messages older than the cutoff", async function () {
      const guild = fakeGuild("Archive", []);
      const channel = fakeChannel("general");
      channel.history.push(fakeMessage(guild, channel, 1, "noah", "recent"));
      channel.history.push(fakeMessage(guild, channel, 30, "noah", "too old"));

      const { messages } = await fetchRecentMessages(channel, NOW - 24 * HOUR, 2000);
      assert.deepStrictEqual(messages.map((m) => m.content), ["recent"]);
    });

    it("stops at the per-channel limit and says so", async function () {
      const guild = fakeGuild("Archive", []);
      const channel = fakeChannel("general");
      for (let i = 0; i < 300; i++) channel.history.push(fakeMessage(guild, channel, i * 0.01, "noah", `msg ${i}`));

      const { messages, capped } = await fetchRecentMessages(channel, NOW - 24 * HOUR, 150);
      assert.strictEqual(messages.length, 150);
      assert.strictEqual(capped, true);
      assert.strictEqual(messages[149].content, "msg 0"); // keeps the newest 150
    });
  });

  describe("loadRecentMessages", function () {
    it("adds missing messages in time order without duplicating logged ones", async function () {
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [general]);
      const m1 = fakeMessage(guild, general, 3, "noah", "first");
      const m2 = fakeMessage(guild, general, 2, "es2", "second");
      const m3 = fakeMessage(guild, general, 1, "vicky", "third");
      general.history.push(m1, m2, m3);

      const dir = path.join(logDir, "Archive", "general");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "2026-11-28.txt"), formatMessage(m1));
      fs.writeFileSync(path.join(dir, "2026-11-29.txt"), formatMessage(m3));

      const stats = await loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW });

      assert.strictEqual(stats.fetched, 3);
      assert.strictEqual(stats.added, 1);
      assert.strictEqual(readLog(logDir, "Archive", "general", "2026-11-28"), formatMessage(m1));
      assert.strictEqual(readLog(logDir, "Archive", "general", "2026-11-29"), formatMessage(m2) + formatMessage(m3));
    });

    it("adds nothing when run a second time", async function () {
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [general]);
      general.history.push(fakeMessage(guild, general, 1, "noah", "hello"));

      await loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW });
      const before = readLog(logDir, "Archive", "general", "2026-11-29");
      const stats = await loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW });

      assert.strictEqual(stats.added, 0);
      assert.strictEqual(readLog(logDir, "Archive", "general", "2026-11-29"), before);
    });

    it("puts each message in its own day's file", async function () {
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [general]);
      general.history.push(fakeMessage(guild, general, 26, "noah", "yesterday"));
      general.history.push(fakeMessage(guild, general, 1, "noah", "today"));

      await loadRecentMessages(fakeClient([guild]), { logDir, days: 2, now: NOW });

      assert.match(readLog(logDir, "Archive", "general", "2026-11-28"), /yesterday/);
      assert.match(readLog(logDir, "Archive", "general", "2026-11-29"), /today/);
    });

    it("loads the last 24 hours even just after midnight UTC", async function () {
      // NOW is 02:00 UTC; a message from 23:00 UTC the day before is still in the window
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [general]);
      general.history.push(fakeMessage(guild, general, 3, "noah", "late last night"));
      general.history.push(fakeMessage(guild, general, 25, "noah", "too old"));

      const stats = await loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW });

      assert.strictEqual(stats.fetched, 1);
      assert.match(readLog(logDir, "Archive", "general", "2026-11-28"), /late last night/);
    });

    it("skips a channel that fails and still loads the others", async function () {
      const broken = fakeChannel("broken", { failFetch: true });
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [broken, general]);
      general.history.push(fakeMessage(guild, general, 1, "noah", "hello"));

      const stats = await loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW });
      assert.strictEqual(stats.failed, 1);
      assert.strictEqual(stats.added, 1);
    });

    it("leaves out bot messages when includeBots is false", async function () {
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [general]);
      general.history.push(fakeMessage(guild, general, 2, "noah", "human"));
      general.history.push(fakeMessage(guild, general, 1, "ArchiveBot#1", "bot reply", { bot: true }));

      await loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW, includeBots: false });
      const log = readLog(logDir, "Archive", "general", "2026-11-29");

      assert.match(log, /human/);
      assert.doesNotMatch(log, /bot reply/);
    });

    it("doesn't lose a live message that arrives while it is loading", async function () {
      const general = fakeChannel("general");
      const guild = fakeGuild("Archive", [general]);
      const old = fakeMessage(guild, general, 2, "noah", "from before startup");
      general.history.push(old);
      const live = fakeMessage(guild, general, 0, "es2", "sent just now");
      const filePath = path.join(logDir, "Archive", "general", "2026-11-29.txt");

      const loading = loadRecentMessages(fakeClient([guild]), { logDir, days: 1, now: NOW });
      const liveWrite = queueLogWrite(async () => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.appendFileSync(filePath, formatMessage(live));
      });

      await Promise.all([loading, liveWrite]);

      const log = fs.readFileSync(filePath, "utf8");
      assert.match(log, /from before startup/);
      assert.match(log, /sent just now/);
    });
  });

  describe("registerRecentLoader", function () {
    it("does nothing when turned off", function () {
      let registered = false;
      registerRecentLoader({ once: () => (registered = true) }, { logDir }, {});
      assert.strictEqual(registered, false);
    });

    it("runs once when the bot is ready when turned on", function () {
      const events = [];
      registerRecentLoader({ once: (name) => events.push(name) }, { logDir }, { LOAD_RECENT_MESSAGES: "true" });
      assert.deepStrictEqual(events, [require("discord.js").Events.ClientReady]); // "clientReady" since discord.js 14.22
    });
  });
});
