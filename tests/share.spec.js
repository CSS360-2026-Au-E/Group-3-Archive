const assert = require("assert");
const { EventEmitter } = require("events");
const { Events, PermissionFlagsBits } = require("discord.js");

const { shareButtonRow, isShareButton, shareProblem, handleShareButton } = require("../src/commands/helpers/share");
const { shareableChannel } = require("../src/commands/find");
const { registerSlashCommands } = require("../src/slashCommands");

const ALL = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.EmbedLinks,
];

// A channel where the user and the bot have the given permissions
function fakeChannel({ id = "111", name = "demo", userPerms = ALL, botPerms = ALL, thread = false, sendFails = false } = {}) {
  const sent = [];
  const has = (perms) => (wanted) => [].concat(wanted).every((p) => perms.includes(p));
  return {
    id,
    name,
    sent,
    isThread: () => thread,
    permissionsFor: (who) => ({ has: has(who === "bot" ? botPerms : userPerms) }),
    send: async (msg) => {
      if (sendFails) throw new Error("Missing Access");
      sent.push(msg);
    },
  };
}

// A click on the "Post to channel" button under a private result
function fakeClick(channel, { embeds = [{ toJSON: () => ({ title: "Summary of #demo" }) }] } = {}) {
  const calls = { reply: [], update: [], editReply: [], followUp: [] };
  const channels = new Map(channel ? [[channel.id, channel]] : []);
  return {
    calls,
    customId: `share:${channel?.id ?? "999"}`,
    isButton: () => true,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    inGuild: () => true,
    user: { id: "42" },
    member: "user",
    message: { embeds },
    guild: {
      members: { me: "bot" },
      channels: { cache: channels, fetch: async () => null },
    },
    reply: async (r) => calls.reply.push(r),
    update: async (r) => calls.update.push(r),
    editReply: async (r) => calls.editReply.push(r),
    followUp: async (r) => calls.followUp.push(r),
  };
}

const buttonOf = (row) => row.toJSON().components[0];

describe("Post to channel button", function () {
  it("builds a button that points at the source channel", function () {
    const button = buttonOf(shareButtonRow("123"));
    assert.strictEqual(button.custom_id, "share:123");
    assert.strictEqual(button.label, "Post to channel");
  });

  it("only treats share buttons as share buttons", function () {
    assert.ok(isShareButton({ isButton: () => true, customId: "share:1" }));
    assert.ok(!isShareButton({ isButton: () => true, customId: "find-page:1" }));
    assert.ok(!isShareButton({ isButton: () => false, customId: "share:1" }));
  });

  it("posts the same embed to the source channel without pinging anyone", async function () {
    const channel = fakeChannel();
    const click = fakeClick(channel);
    await handleShareButton(click);

    assert.strictEqual(channel.sent.length, 1);
    assert.strictEqual(channel.sent[0].content, "Shared by <@42>");
    assert.deepStrictEqual(channel.sent[0].embeds, [{ title: "Summary of #demo" }]);
    assert.deepStrictEqual(channel.sent[0].allowedMentions, { parse: [] });
  });

  it("disables the button after posting so it can't be posted twice", async function () {
    const click = fakeClick(fakeChannel());
    await handleShareButton(click);

    const button = buttonOf(click.calls.update[0].components[0]);
    assert.strictEqual(button.label, "Posted");
    assert.strictEqual(button.disabled, true);
  });

  it("refuses when the user can't send messages in the channel", async function () {
    const channel = fakeChannel({ userPerms: [PermissionFlagsBits.ViewChannel] });
    const click = fakeClick(channel);
    await handleShareButton(click);

    assert.strictEqual(channel.sent.length, 0);
    assert.match(click.calls.reply[0].content, /You need permission to send messages in #demo/);
    assert.strictEqual(click.calls.reply[0].ephemeral, true);
  });

  it("refuses when the bot is missing Embed Links", async function () {
    const channel = fakeChannel({ botPerms: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] });
    const click = fakeClick(channel);
    await handleShareButton(click);

    assert.strictEqual(channel.sent.length, 0);
    assert.match(click.calls.reply[0].content, /Embed Links/);
  });

  it("uses Send Messages in Threads for threads", function () {
    const onlyThreads = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessagesInThreads];
    assert.strictEqual(shareProblem(fakeChannel({ thread: true, userPerms: onlyThreads }), "user", "bot"), null);
    assert.ok(shareProblem(fakeChannel({ thread: false, userPerms: onlyThreads }), "user", "bot"));
  });

  it("explains when the channel was deleted", async function () {
    const click = fakeClick(null);
    await handleShareButton(click);
    assert.match(click.calls.reply[0].content, /no longer exists/);
  });

  it("puts the button back and explains when posting fails", async function () {
    const click = fakeClick(fakeChannel({ sendFails: true }));
    await handleShareButton(click);

    assert.strictEqual(buttonOf(click.calls.editReply[0].components[0]).label, "Post to channel");
    assert.match(click.calls.followUp[0].content, /couldn't be posted/);
  });

  it("is routed from the interaction handler", async function () {
    const client = new EventEmitter();
    registerSlashCommands(client, {});
    const [handler] = client.listeners(Events.InteractionCreate);
    const channel = fakeChannel();

    await handler(fakeClick(channel));
    assert.strictEqual(channel.sent.length, 1);
  });
});

describe("/find share eligibility", function () {
  const day = (...names) => ({ date: "2026-12-08", channels: names.map((channelName) => ({ channelName })) });
  const general = { id: "1", name: "general" };
  const dev = { id: "2", name: "dev" };

  it("shares when every match is in one channel", function () {
    const result = { dates: [day("general"), day("general")] };
    assert.strictEqual(shareableChannel(result, [general, dev]), general);
  });

  it("doesn't share when matches span several channels", function () {
    const result = { dates: [day("general"), day("dev")] };
    assert.strictEqual(shareableChannel(result, [general, dev]), null);
  });

  it("doesn't share when two channels have the same name", function () {
    const result = { dates: [day("general")] };
    assert.strictEqual(shareableChannel(result, [general, { id: "3", name: "general" }]), null);
  });
});