const assert = require("assert");
const { EventEmitter } = require("events");
const { Events, ChannelType } = require("discord.js");

const { findPages, findResultsEmbed, FIND_MAX_DATES } = require("../src/embeds");
const find = require("../src/commands/find");
const { handleShareButton } = require("../src/commands/helpers/share");
const { registerSlashCommands } = require("../src/slashCommands");

// A day of /find results with matches in the given channels
const day = (date, ...channelNames) => ({
  date,
  hits: channelNames.length,
  channels: channelNames.map((channelName) => ({ channelName, hits: 1, sample: { author: "noah", text: "pizza" } })),
});

// `count` days, newest first, all in the given channels
const days = (count, ...channelNames) =>
  Array.from({ length: count }, (_, i) => day(`2026-${String(12 - Math.floor(i / 28)).padStart(2, "0")}-${String(28 - (i % 28)).padStart(2, "0")}`, ...channelNames));

const searchResult = (dates) => ({
  topic: "pizza",
  channelsSearched: 2,
  daysSearched: dates.length,
  totalHits: dates.reduce((sum, d) => sum + d.hits, 0),
  dates,
});

// A text channel the user can (or can't) see
const channel = (id, name, canSee = true) => ({
  id,
  name,
  type: ChannelType.GuildText,
  permissionsFor: () => ({ has: () => canSee }),
});

// Run /find with a fake store; returns the reply
async function runFind(dates, channels, userId = "42") {
  let reply;
  await find.execute(
    {
      options: { getString: () => "pizza", getChannel: () => null },
      guild: { channels: { cache: new Map(channels.map((ch) => [ch.id, ch])) } },
      member: "user",
      user: { id: userId },
      editReply: async (r) => (reply = r),
    },
    { searchLogs: async () => searchResult(dates) }
  );
  return reply;
}

// A click on one of the reply's buttons, by label
function click(reply, label, { channels, userId = "42" } = {}) {
  const button = reply.components[0].toJSON().components.find((b) => b.label === label);
  const calls = { update: [], reply: [] };
  return {
    calls,
    customId: button.custom_id,
    isButton: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    inGuild: () => true,
    user: { id: userId },
    member: "user",
    guild: { channels: { cache: new Map(channels.map((ch) => [ch.id, ch])) } },
    update: async (r) => calls.update.push(r),
    reply: async (r) => calls.reply.push(r),
  };
}

const labels = (reply) => (reply.components[0]?.toJSON().components ?? []).map((b) => [b.label, Boolean(b.disabled)]);
const footer = (reply) => reply.embeds[0].toJSON().footer.text;

describe("/find pages (embeds.findPages)", function () {
  it(`puts at most ${FIND_MAX_DATES} dates on a page and drops none`, function () {
    const pages = findPages(searchResult(days(40, "general")));
    assert.deepStrictEqual(pages.map((p) => p.length), [15, 15, 10]);
  });

  it("starts a new page before the embed gets too long", function () {
    const many = Array.from({ length: 60 }, (_, i) => `a-channel-with-a-long-name-${i}`);
    const pages = findPages(searchResult(days(5, ...many)));
    assert.ok(pages.length > 1);
    pages.forEach((page) => assert.ok(page.join("\n\n").length <= 4000));
    assert.strictEqual(pages.flat().length, 5);
  });

  it("shows the page number in the footer only when there's more than one page", function () {
    assert.match(findResultsEmbed(searchResult(days(20, "general")), "#general", 1).footer.text, /Page 2 of 2/);
    assert.doesNotMatch(findResultsEmbed(searchResult(days(3, "general")), "#general").footer.text, /Page/);
  });
});

describe("/find page buttons", function () {
  const general = channel("1", "general");
  const dev = channel("2", "dev");

  afterEach(() => find.savedResults.clear());

  it("has no page buttons when everything fits on one page", async function () {
    const reply = await runFind(days(5, "general", "dev"), [general, dev]);
    assert.deepStrictEqual(reply.components, []);
    assert.strictEqual(find.savedResults.size, 0);
  });

  it("shows Newer (disabled) and Older on the first page", async function () {
    const reply = await runFind(days(20, "general", "dev"), [general, dev]);
    assert.deepStrictEqual(labels(reply), [["◀ Newer", true], ["Older ▶", false]]);
    assert.match(footer(reply), /Page 1 of 2/);
  });

  it("moves to the next page in place, and disables Older on the last page", async function () {
    const reply = await runFind(days(20, "general", "dev"), [general, dev]);
    const older = click(reply, "Older ▶", { channels: [general, dev] });
    await find.handleFindPageButton(older);

    const page2 = older.calls.update[0];
    assert.match(footer(page2), /Page 2 of 2/);
    assert.strictEqual(page2.embeds[0].toJSON().description.split("\n\n").length, 5);
    assert.deepStrictEqual(labels(page2), [["◀ Newer", false], ["Older ▶", true]]);
  });

  it("goes back with Newer", async function () {
    const reply = await runFind(days(20, "general", "dev"), [general, dev]);
    const older = click(reply, "Older ▶", { channels: [general, dev] });
    await find.handleFindPageButton(older);
    const newer = click(older.calls.update[0], "◀ Newer", { channels: [general, dev] });
    await find.handleFindPageButton(newer);
    assert.match(footer(newer.calls.update[0]), /Page 1 of 2/);
  });

  it("says the results expired after 15 minutes", async function () {
    const reply = await runFind(days(20, "general"), [general]);
    const older = click(reply, "Older ▶", { channels: [general] });
    await find.handleFindPageButton(older, Date.now() + find.RESULT_TTL_MS + 1);

    assert.strictEqual(older.calls.update.length, 0);
    assert.match(older.calls.reply[0].content, /expired. Run `\/find` again/);
    assert.strictEqual(older.calls.reply[0].ephemeral, true);
  });

  it("doesn't show someone else's results", async function () {
    const reply = await runFind(days(20, "general"), [general]);
    const older = click(reply, "Older ▶", { channels: [general], userId: "99" });
    await find.handleFindPageButton(older);
    assert.match(older.calls.reply[0].content, /expired/);
  });

  it("leaves out channels the user can no longer see", async function () {
    const reply = await runFind(days(20, "general", "dev"), [general, dev]);
    const older = click(reply, "Older ▶", { channels: [general, channel("2", "dev", false)] });
    await find.handleFindPageButton(older);

    const page = older.calls.update[0].embeds[0].toJSON();
    assert.ok(!page.description.includes("#dev"));
    assert.ok(page.description.includes("#general"));
  });

  it("explains when the user can't see any of the channels any more", async function () {
    const reply = await runFind(days(20, "dev"), [dev]);
    const older = click(reply, "Older ▶", { channels: [channel("2", "dev", false)] });
    await find.handleFindPageButton(older);
    assert.match(older.calls.reply[0].content, /can no longer see/);
  });

  it("is routed from the interaction handler", async function () {
    const client = new EventEmitter();
    registerSlashCommands(client, {});
    const [handler] = client.listeners(Events.InteractionCreate);
    const reply = await runFind(days(20, "general"), [general]);
    const older = click(reply, "Older ▶", { channels: [general] });

    await handler(older);
    assert.match(footer(older.calls.update[0]), /Page 2 of 2/);
  });
});

describe("/find pages with Post to channel", function () {
  const general = channel("1", "general");

  afterEach(() => find.savedResults.clear());

  it("shows page buttons and Post to channel together for one channel", async function () {
    const reply = await runFind(days(20, "general"), [general]);
    assert.deepStrictEqual(
      labels(reply).map(([label]) => label),
      ["◀ Newer", "Older ▶", "Post to channel"]
    );
  });

  it("keeps the page buttons after posting", async function () {
    const reply = await runFind(days(20, "general"), [general]);
    const sent = [];
    const target = { ...general, isThread: () => false, send: async (m) => sent.push(m) };
    const calls = [];
    await handleShareButton({
      customId: "share:1",
      user: { id: "42" },
      member: "user",
      guild: { members: { me: "bot" }, channels: { cache: new Map([["1", target]]), fetch: async () => null } },
      message: { embeds: reply.embeds, components: reply.components },
      update: async (r) => calls.push(r),
      reply: async () => assert.fail("should post"),
    });

    assert.strictEqual(sent.length, 1);
    const after = calls[0].components[0].components.map((b) => [b.label, Boolean(b.disabled)]);
    assert.deepStrictEqual(after, [["◀ Newer", true], ["Older ▶", false], ["Posted", true]]);
  });
});