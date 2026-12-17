// Unit tests for src/logsys/logFormat.js: writing log entries, reading them
// back, and adding entries to an existing file.

const { describe, it } = require("mocha");
const assert = require("assert");

const {
  formatMessage,
  splitLogEntries,
  countEntries,
  splitChannelEntries,
  parseEntry,
  entryTime,
  entryKey,
  isUtcEntry,
  mergeLogEntries,
} = require("../src/logsys/logFormat");

const line = (time, text, where = "Archive #general") => `[2026-11-28 ${time}] [${where}] ${text}`;

// Just enough of a discord.js message for formatMessage()
function fakeMessage({ content = "", channel = "general", bot = false, attachments = [] } = {}) {
  const list = attachments.map((a) => [a.name, a]);
  const attachmentMap = Object.assign(new Map(list), { map: (fn) => attachments.map(fn) });
  return {
    createdAt: new Date("2026-11-28T09:05:07.000Z"),
    guild: { name: "Archive" },
    channel: { name: channel },
    author: { tag: bot ? "ArchiveBot#1" : "noah", bot },
    content,
    attachments: attachmentMap,
    embeds: [],
    stickers: Object.assign(new Map(), { map: () => [] }),
  };
}

describe("Log format (logFormat.js)", function () {
  describe("formatMessage", function () {
    it("writes one line with the time, channel, author and text", function () {
      assert.strictEqual(formatMessage(fakeMessage({ content: "hi" })), "[2026-11-28 09:05:07 UTC] [Archive #general] noah: hi\n");
    });

    it("indents extra lines and attachments", function () {
      const text = formatMessage(fakeMessage({ content: "one\ntwo", attachments: [{ name: "a.png", url: "https://x/a.png" }] }));
      assert.strictEqual(text, "[2026-11-28 09:05:07 UTC] [Archive #general] noah: one\n    two\n    [attachment] a.png https://x/a.png\n");
    });

    it("marks bot authors", function () {
      assert.match(formatMessage(fakeMessage({ content: "hi", bot: true })), /ArchiveBot#1 \[BOT\]: hi/);
    });
  });

  describe("splitLogEntries and countEntries", function () {
    const text = `${line("10:00:00", "noah: hi")}\n    second line\n\n${line("10:01:00", "es2: yo")}\n`;

    it("keeps indented lines with the message above and drops blank lines", function () {
      assert.deepStrictEqual(splitLogEntries(text), [`${line("10:00:00", "noah: hi")}\n    second line`, line("10:01:00", "es2: yo")]);
    });

    it("counts one message per entry", function () {
      assert.strictEqual(countEntries(text), 2);
      assert.strictEqual(countEntries(""), 0);
    });
  });

  describe("splitChannelEntries", function () {
    it("separates one channel's entries from a shared daily file", function () {
      const text = [line("10:00:00", "noah: a"), line("10:01:00", "es2: b", "Archive #dev"), "    more"].join("\n");
      const { match, rest } = splitChannelEntries(text, "Archive", "dev");
      assert.strictEqual(match, `${line("10:01:00", "es2: b", "Archive #dev")}\n    more`);
      assert.strictEqual(rest, line("10:00:00", "noah: a"));
    });
  });

  describe("parseEntry", function () {
    it("reads the parts of an entry", function () {
      assert.deepStrictEqual(parseEntry(line("10:00:00", "noah: hello: world")), {
        date: "2026-11-28",
        time: "10:00:00",
        location: "Archive #general",
        author: "noah",
        isBot: false,
        text: "hello: world",
      });
    });

    it("reads channel names with spaces, as threads and voice channels can have", function () {
      const entry = line("10:00:00", "noah: hi", "Archive #Bug report thread");
      assert.strictEqual(parseEntry(entry).text, "hi");
      assert.strictEqual(parseEntry(entry, { guildName: "Archive", channelName: "Bug report thread" }).author, "noah");
    });

    it("reads server names with brackets", function () {
      assert.strictEqual(parseEntry(line("10:00:00", "noah: hi", "Team [3] Archive #dev")).author, "noah");
    });

    it("reads any names exactly when the server and channel are given", function () {
      const entry = line("10:00:00", "noah: hi", "Team [3] #Lounge Voice");
      assert.strictEqual(parseEntry(entry, { guildName: "Team [3]", channelName: "Lounge Voice" }).location, "Team [3] #Lounge Voice");
    });

    it("joins extra lines into the text and flags bots", function () {
      const parsed = parseEntry(`${line("10:00:00", "ArchiveBot#1 [BOT]: one")}\n    two`);
      assert.strictEqual(parsed.isBot, true);
      assert.strictEqual(parsed.author, "ArchiveBot#1");
      assert.strictEqual(parsed.text, "one\ntwo");
    });

    it("reads direct messages", function () {
      assert.strictEqual(parseEntry("[2026-11-28 10:00:00] [DM] noah: hi").location, "DM");
    });

    it("returns null for text that isn't a log entry", function () {
      assert.strictEqual(parseEntry("not a log line"), null);
      assert.strictEqual(parseEntry("[2026-11-28 10:00:00] missing location"), null);
    });
  });

  describe("entryTime and entryKey", function () {
    it("reads the timestamp at the start of an entry", function () {
      assert.strictEqual(entryTime(line("10:00:00", "noah: hi")), "2026-11-28 10:00:00");
    });

    it("ignores the changing parameters on attachment links", function () {
      const first = line("10:00:00", "noah: [attachment] a.png https://cdn.discordapp.com/x/a.png?ex=111&is=222");
      const again = line("10:00:00", "noah: [attachment] a.png https://cdn.discordapp.com/x/a.png?ex=999&is=888");
      assert.strictEqual(entryKey(first), entryKey(again));
    });

    it("tells UTC entries from ones written before the switch to UTC", function () {
      assert.strictEqual(isUtcEntry("[2026-11-28 10:00:00 UTC] [Archive #general] noah: hi"), true);
      assert.strictEqual(isUtcEntry(line("10:00:00", "noah: hi")), false);
    });

    it("tells apart different messages sent in the same second", function () {
      assert.notStrictEqual(entryKey(line("10:00:00", "noah: one")), entryKey(line("10:00:00", "noah: two")));
    });
  });

  describe("mergeLogEntries", function () {
    const existing = `${line("10:00:00", "noah: first")}\n${line("12:00:00", "es2: third")}\n`;

    it("inserts new messages in time order", function () {
      const result = mergeLogEntries(existing, [line("11:00:00", "vicky: second") + "\n"]);
      assert.strictEqual(result.added, 1);
      assert.deepStrictEqual(splitLogEntries(result.text), [
        line("10:00:00", "noah: first"),
        line("11:00:00", "vicky: second"),
        line("12:00:00", "es2: third"),
      ]);
    });

    it("skips messages that are already in the file", function () {
      const result = mergeLogEntries(existing, [line("10:00:00", "noah: first") + "\n"]);
      assert.strictEqual(result.added, 0);
      assert.strictEqual(result.text, existing);
    });

    it("skips duplicates within the new messages", function () {
      const dup = line("11:00:00", "vicky: second") + "\n";
      assert.strictEqual(mergeLogEntries(existing, [dup, dup]).added, 1);
    });

    it("creates the text for a new file", function () {
      const result = mergeLogEntries("", [line("10:00:00", "noah: hi") + "\n"]);
      assert.strictEqual(result.text, line("10:00:00", "noah: hi") + "\n");
      assert.strictEqual(result.added, 1);
    });
  });
});

describe("log author names after the discord.js update", function () {
  const { formatMessage, mergeLogEntries } = require("../src/logsys/logFormat");
  const fakeMessage = (author) => ({
    createdAt: new Date("2026-12-17T00:14:00Z"),
    author,
    guild: { name: "CSS360 Team Archive" },
    channel: { name: "test1" },
    content: "should we order pizza or tacos?",
    attachments: new Map(),
    embeds: [],
    stickers: new Map(),
  });

  it("keeps the #0 in names, the same as logs written by discord.js 14.5", function () {
    // discord.js 14.28 returns "no1ahbeng" as user.tag; 14.5 returned "no1ahbeng#0"
    const entry = formatMessage(fakeMessage({ username: "no1ahbeng", discriminator: "0", tag: "no1ahbeng", bot: false }));
    assert.match(entry, /\] no1ahbeng#0: should we order pizza/);
  });

  it("doesn't log a message twice when an older log already has it", function () {
    const old = "[2026-12-17 00:14:00 UTC] [CSS360 Team Archive #test1] no1ahbeng#0: should we order pizza or tacos?\n";
    const entry = formatMessage(fakeMessage({ username: "no1ahbeng", discriminator: "0", tag: "no1ahbeng", bot: false }));
    assert.strictEqual(mergeLogEntries(old, [entry]).added, 0);
  });
});
