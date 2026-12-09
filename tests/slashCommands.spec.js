const assert = require("assert");
const { EventEmitter } = require("events");
const { Events } = require("discord.js");
const axios = require("axios");

const { LogInputError } = require("../src/logsys/logStore");
const { SummaryError } = require("../src/ollama/summarizer");
const { buildHelpEmbed, commands, formatSlashError, registerSlashCommands } = require("../src/slashCommands");

describe("/help command", function () {
  it("replies privately when invoked in a server", async function () {
    const client = new EventEmitter();
    registerSlashCommands(client, {});
    const [handler] = client.listeners(Events.InteractionCreate);
    const replies = [];

    await handler({
      commandName: "help",
      isChatInputCommand: () => true,
      inGuild: () => true,
      deferReply: async (reply) => replies.push(reply),
      editReply: async (reply) => replies.push(reply),
    });

    assert.deepStrictEqual(replies[0], { ephemeral: true });
    assert.deepStrictEqual(replies[1].embeds[0].data.fields.map(({ name }) => name), commands.map((command) => `/${command.name}`));
  });

  it("lists every registered command with usage and option descriptions", function () {
    const help = buildHelpEmbed().toJSON();
    const commandNames = commands.map((command) => `/${command.name}`);

    assert.deepStrictEqual(help.fields.map((field) => field.name), commandNames);
    assert.match(help.fields.find((field) => field.name === "/ask").value, /Usage:.*<question> <date>/);
    assert.match(help.fields.find((field) => field.name === "/ask").value, /Question about the log/);
    assert.ok(help.fields.find((field) => field.name === "/help").value.includes("`/help`"));
  });

  it("is available without a command-specific permission requirement", function () {
    const help = commands.find((command) => command.name === "help").toJSON();

    assert.strictEqual(help.default_member_permissions, undefined);
  });
});

describe("/health command", function () {
  let realGet;
  let model;

  before(function () {
    realGet = axios.get;
    model = process.env.OLLAMA_MODEL;
  });

  afterEach(function () {
    axios.get = realGet;
    if (model === undefined) delete process.env.OLLAMA_MODEL;
    else process.env.OLLAMA_MODEL = model;
  });

  it("is registered and available without a command-specific permission", function () {
    const health = commands.find((command) => command.name === "health");
    assert.ok(health);
    assert.strictEqual(health.toJSON().default_member_permissions, undefined);
  });

  it("checks log storage and Ollama and replies privately", async function () {
    process.env.OLLAMA_MODEL = "test-model";
    axios.get = async (url) => {
      assert.match(url, /\/api\/tags$/);
      return { data: { models: [{ name: "test-model:latest" }] } };
    };

    const client = new EventEmitter();
    registerSlashCommands(client, {
      getLog: async () => null,
    });
    const [handler] = client.listeners(Events.InteractionCreate);
    const replies = [];

    await handler({
      commandName: "health",
      isChatInputCommand: () => true,
      inGuild: () => true,
      client: { ws: { status: 0 } },
      guild: { name: "Test Guild" },
      channel: { name: "general" },
      deferReply: async (reply) => replies.push(reply),
      editReply: async (reply) => replies.push(reply),
    });

    assert.deepStrictEqual(replies[0], { ephemeral: true });
    const fields = replies[1].embeds[0].data.fields;
    assert.deepStrictEqual(fields.map((field) => field.name), ["Discord", "Log Storage", "Ollama"]);
    assert.match(fields.find((field) => field.name === "Log Storage").value, /readable/i);
    assert.match(fields.find((field) => field.name === "Ollama").value, /available/i);
  });
});

describe("Slash command error messages", function () {
  it("shows invalid input without a generic failure", function () {
    const message = formatSlashError(
      new LogInputError("Invalid date. Use YYYY-MM-DD, today, or yesterday."),
      "log"
    );

    assert.match(message, /Invalid date/);
  });

  it("shows a retryable summary-service message", function () {
    const message = formatSlashError(
      new SummaryError("The summary service is unavailable."),
      "summary"
    );

    assert.match(message, /unavailable/i);
    assert.match(message, /Try again/);
  });

  it("does not expose an expired Discord interaction", function () {
    const message = formatSlashError({ code: 10062 }, "summary");
    assert.strictEqual(message, null);
  });

  it("shows actionable file permission guidance", function () {
    const message = formatSlashError({ code: "EACCES" }, "log");

    assert.match(message, /permission/i);
    assert.match(message, /administrator/i);
  });

  it("shows actionable storage guidance", function () {
    const message = formatSlashError({ code: "ENOSPC" }, "clearlog");

    assert.match(message, /storage is full/i);
  });
});
