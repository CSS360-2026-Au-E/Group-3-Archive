// Date suggestions (autocomplete) for the date options of /log, /summary, /ask and /clearlog.

const assert = require("assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Events } = require("discord.js");

const createLogStore = require("../src/logsys/logStore");
const { rankDates } = require("../src/commands/helpers/dateSuggestions");
const { commands, registerSlashCommands } = require("../src/slashCommands");
const { getDateOption } = require("../src/commands/helpers/interaction");

describe("Date suggestions: choosing dates (rankDates)", function () {
  const today = "2026-12-06";
  const logged = ["2026-11-10", "2026-11-14", "2026-11-17", "2026-11-28", "2026-12-04", "2026-12-05", "2026-12-06"];
  const dates = (picks) => picks.map((p) => p.date);

  it("suggests the most recent logged days when nothing is typed", function () {
    assert.deepStrictEqual(dates(rankDates(logged, "", { today })).slice(0, 3), ["2026-12-06", "2026-12-05", "2026-12-04"]);
  });

  it("narrows to dates starting with what's typed, newest first", function () {
    assert.deepStrictEqual(dates(rankDates(logged, "2026-11-1", { today })), ["2026-11-17", "2026-11-14", "2026-11-10"]);
  });

  it("puts a complete date first, then the logged days nearest to it", function () {
    const picks = rankDates(logged, "2026-11-17", { today });
    assert.deepStrictEqual(picks[0], { date: "2026-11-17", logged: true });
    assert.deepStrictEqual(dates(picks).slice(1, 3), ["2026-11-14", "2026-11-10"]);
  });

  it("still offers a complete date with no log, marked as such, then the closest logged days", function () {
    const picks = rankDates(logged, "2026-11-15", { today });
    assert.deepStrictEqual(picks[0], { date: "2026-11-15", logged: false });
    assert.deepStrictEqual(dates(picks).slice(1, 3), ["2026-11-14", "2026-11-17"]);
  });

  it("matches day names like 'yest' and 'fri'", function () {
    assert.deepStrictEqual(dates(rankDates(logged, "yest", { today })), ["2026-12-05"]);
    assert.ok(dates(rankDates(logged, "fri", { today })).includes("2026-12-04")); // a Friday
  });

  it("for 'to', only suggests days within the range limit after the start date", function () {
    assert.deepStrictEqual(dates(rankDates(logged, "", { today, from: "2026-11-28" })), ["2026-12-04", "2026-11-28"]);
  });

  it("never suggests more than 25 dates", function () {
    const many = Array.from({ length: 40 }, (_, i) => `2026-10-${String(i % 28 + 1).padStart(2, "0")}`);
    assert.ok(rankDates([...new Set(many)].sort(), "", { today }).length <= 25);
  });
});

describe("Date suggestions: reading a picked date (getDateOption)", function () {
  const withValue = (value) => ({ options: { getString: () => value } });

  it("takes the date out of a suggestion's label", function () {
    assert.strictEqual(getDateOption(withValue("Thu · 2026-11-12 · 6 message(s)"), "date"), "2026-11-12");
    assert.strictEqual(getDateOption(withValue("2026-11-15 · no messages"), "date"), "2026-11-15");
  });

  it("leaves plain dates, words and typos as typed", function () {
    assert.strictEqual(getDateOption(withValue("2026-11-12"), "date"), "2026-11-12");
    assert.strictEqual(getDateOption(withValue("today"), "date"), "today");
    assert.strictEqual(getDateOption(withValue("nov 12"), "date"), "nov 12");
    assert.strictEqual(getDateOption(withValue(null), "to"), null);
  });
});

describe("Date suggestions: autocomplete replies", function () {
  let root;
  let handler;

  before(function () {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-suggest-"));
    const dir = path.join(root, "Archive", "general");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "2026-11-14.txt"), "[2026-11-14 10:00:00 UTC] [Archive #general] ana: hi\n");
    fs.writeFileSync(path.join(dir, "2026-11-17.txt"),
      "[2026-11-17 10:00:00 UTC] [Archive #general] ana: one\n[2026-11-17 11:00:00 UTC] [Archive #general] bo: two\n");
    const client = new EventEmitter();
    registerSlashCommands(client, createLogStore({ logDir: root }));
    [handler] = client.listeners(Events.InteractionCreate);
  });

  after(function () {
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function typeInto(commandName, focused, typed, { canSee = true } = {}) {
    const channel = { id: "1", name: "general", permissionsFor: () => ({ has: () => canSee }) };
    let suggestions;
    await handler({
      commandName,
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
      inGuild: () => true,
      guild: { name: "Archive", channels: { cache: new Map([["1", channel]]) } },
      channel,
      member: {},
      options: {
        getFocused: () => ({ name: focused, value: typed }),
        get: () => null,
        getString: () => null,
      },
      respond: async (choices) => { suggestions = choices; },
    });
    return suggestions;
  }

  it("suggests logged days with message counts, closest first", async function () {
    const suggestions = await typeInto("summary", "date", "2026-11-15");
    assert.deepStrictEqual(suggestions.map((s) => s.value), ["2026-11-15", "2026-11-14", "2026-11-17"]);
    assert.match(suggestions[0].name, /2026-11-15 · no messages$/);
    assert.match(suggestions[1].name, /2026-11-14 · 1 message\(s\)$/);
    assert.match(suggestions[2].name, /2026-11-17 · 2 message\(s\)$/);
  });

  it("/log accepts a suggestion's label as the date", async function () {
    const replies = [];
    const channel = { id: "1", name: "general", permissionsFor: () => ({ has: () => true }) };
    await handler({
      commandName: "log",
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      inGuild: () => true,
      guild: { name: "Archive", channels: { cache: new Map([["1", channel]]) } },
      channel,
      member: {},
      user: { tag: "t" },
      options: {
        getChannel: () => null,
        getString: (name) => (name === "date" ? "Tue · 2026-11-17 · 2 message(s)" : null),
      },
      deferReply: async () => {},
      editReply: async (reply) => replies.push(reply),
    });
    assert.match(replies[0].content, /Log for #general on 2026-11-17 \(2 message\(s\)\)/);
  });

  it("works for /clearlog too", async function () {
    const suggestions = await typeInto("clearlog", "date", "");
    assert.deepStrictEqual(suggestions.map((s) => s.value), ["2026-11-17", "2026-11-14"]);
  });

  it("suggests nothing for a channel the user can't see", async function () {
    assert.deepStrictEqual(await typeInto("log", "date", "", { canSee: false }), []);
  });

  it("turns on suggestions for every date option", function () {
    for (const command of commands.map((c) => c.toJSON())) {
      for (const option of command.options ?? []) {
        if (option.name === "date" || option.name === "to") {
          assert.strictEqual(option.autocomplete, true, `/${command.name} ${option.name}`);
        }
      }
    }
  });
});
