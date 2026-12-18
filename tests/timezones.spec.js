// /timezone and showing /log in the user's time zone (commands/helpers/timezones.js)

const assert = require("assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Events } = require("discord.js");

const {
  getTimezone,
  setTimezone,
  formatLocalTimestamp,
  formatLogForDisplay,
} = require("../src/commands/helpers/timezones");
const createLogStore = require("../src/logsys/logStore");
const { registerSlashCommands } = require("../src/slashCommands");

const where = { guildName: "Test Server", channelName: "general" };

describe("Time zones: showing logs", function () {
  it("converts UTC timestamps into Pacific time, including the date change", function () {
    const result = formatLocalTimestamp("2026-12-17", "03:42:00", "America/Los_Angeles");
    assert.match(result, /December 16, 2026/);
    assert.match(result, /7:42 PM/);
    assert.match(result, /PST/);
  });

  it("formats entries with bold names and local times", function () {
    const log = "[2026-12-17 03:42:00 UTC] [Test Server #general] Vicky: Hello everyone!\n";
    const result = formatLogForDisplay(log, "America/Los_Angeles", where);
    assert.match(result, /^\*\*Vicky\*\* · December 16, 2026.*7:42 PM PST\nHello everyone!$/);
  });

  it("keeps multi-line messages and marks bots", function () {
    const log =
      "[2026-12-17 03:42:00 UTC] [Test Server #general] Vicky: First line\n    Second line\n" +
      "[2026-12-17 03:43:00 UTC] [Test Server #general] ArchiveBot [BOT]: Archived!\n";
    const result = formatLogForDisplay(log, "UTC", where);
    assert.match(result, /First line\nSecond line/);
    assert.match(result, /\*\*ArchiveBot \[BOT\]\*\*/);
  });

  it("escapes formatting in names and messages", function () {
    const log = "[2026-12-17 03:42:00 UTC] [Test Server #general] a_b: # big **loud**\n";
    const result = formatLogForDisplay(log, "UTC", where);
    assert.match(result, /\*\*a\\_b\*\*/);
    assert.match(result, /\n\\# big \\\*\\\*loud\\\*\\\*$/);
  });

  it("shows lines from before the UTC switch as written", function () {
    const log = "[2026-11-10 09:00:00] [Test Server #general] noah: old message\n";
    assert.match(formatLogForDisplay(log, "America/Los_Angeles", where), /· 2026-11-10 09:00:00\n/);
  });

  it("has no bold or escaping in plain mode (for .txt files)", function () {
    const log = "[2026-12-17 03:42:00 UTC] [Test Server #general] a_b: **hi**\n";
    const result = formatLogForDisplay(log, "UTC", where, { plain: true });
    assert.ok(result.startsWith("a_b · December 17, 2026"));
    assert.ok(result.endsWith("\n**hi**"));
  });
});

describe("Time zones: saved preferences and /timezone", function () {
  let root;
  let handler;
  let saved;

  beforeEach(function () {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-tz-"));
    saved = process.env.TIMEZONE_FILE;
    process.env.TIMEZONE_FILE = path.join(root, "data", "timezones.json");
    const client = new EventEmitter();
    registerSlashCommands(client, createLogStore({ logDir: path.join(root, "logs") }));
    [handler] = client.listeners(Events.InteractionCreate);
  });

  afterEach(function () {
    if (saved === undefined) delete process.env.TIMEZONE_FILE;
    else process.env.TIMEZONE_FILE = saved;
    fs.rmSync(root, { recursive: true, force: true });
  });

  // A pick from the /timezone menu
  async function pick(userId, menuOwner, value) {
    const replies = [];
    await handler({
      customId: `timezone_select_${menuOwner}`,
      values: [value],
      user: { id: userId },
      isAutocomplete: () => false,
      isStringSelectMenu: () => true,
      isButton: () => false,
      inGuild: () => true,
      reply: async (reply) => replies.push(["reply", reply]),
      update: async (reply) => replies.push(["update", reply]),
    });
    return replies[0];
  }

  it("uses UTC until a time zone is picked, then saves it", async function () {
    assert.strictEqual(getTimezone("1"), "UTC");
    const [kind, reply] = await pick("1", "1", "America/Los_Angeles");
    assert.strictEqual(kind, "update");
    assert.match(reply.content, /America\/Los_Angeles/);
    assert.strictEqual(getTimezone("1"), "America/Los_Angeles");
    assert.ok(fs.existsSync(process.env.TIMEZONE_FILE));
  });

  it("won't let someone use another user's menu", async function () {
    const [kind, reply] = await pick("2", "1", "Asia/Tokyo");
    assert.strictEqual(kind, "reply");
    assert.match(reply.content, /belongs to another user/);
    assert.strictEqual(getTimezone("1"), "UTC");
  });

  it("rejects a time zone that doesn't exist", async function () {
    const [, reply] = await pick("1", "1", "Mars/Olympus");
    assert.match(reply.content, /Invalid timezone/);
    assert.throws(() => setTimezone("1", "Mars/Olympus"));
  });

  it("/log shows times in the saved time zone without pinging anyone", async function () {
    setTimezone("1", "America/Los_Angeles");
    const dir = path.join(root, "logs", "Test Server", "general");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "2026-12-17.txt"), "[2026-12-17 03:42:00 UTC] [Test Server #general] Vicky: hi @everyone\n");

    const channel = { id: "9", name: "general", permissionsFor: () => ({ has: () => true }) };
    const replies = [];
    await handler({
      commandName: "log",
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      inGuild: () => true,
      guild: { name: "Test Server", channels: { cache: new Map([["9", channel]]) } },
      channel,
      member: {},
      user: { id: "1", tag: "t" },
      options: { getChannel: () => null, getString: (name) => (name === "date" ? "2026-12-17" : null) },
      deferReply: async () => {},
      editReply: async (reply) => replies.push(reply),
    });

    assert.match(replies[0].content, /\*\*Vicky\*\* · December 16, 2026.*PST\nhi @everyone/);
    assert.deepStrictEqual(replies[0].allowedMentions, { parse: [] });
  });
});
