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

  // Runs /health with a fake store and Ollama reply; returns the embed
  async function runHealth({ storageOk = true, pulled = ["test-model:latest"], configured = "test-model", ping = 42, ollamaDown = false } = {}) {
    process.env.OLLAMA_MODEL = configured;
    axios.get = async (url) => {
      assert.match(url, /\/api\/tags$/);
      if (ollamaDown) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      return { data: { models: pulled.map((name) => ({ name })) } };
    };
    const client = new EventEmitter();
    registerSlashCommands(client, {
      checkStorage: async () => {
        if (!storageOk) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      },
    });
    const [handler] = client.listeners(Events.InteractionCreate);
    const replies = [];
    await handler({
      commandName: "health",
      isChatInputCommand: () => true,
      inGuild: () => true,
      client: { ws: { ping } },
      guild: { name: "Test Guild" },
      channel: { name: "general" },
      deferReply: async (reply) => replies.push(reply),
      editReply: async (reply) => replies.push(reply),
    });
    assert.deepStrictEqual(replies[0], { ephemeral: true });
    const embed = replies[1].embeds[0].data;
    const field = (name) => embed.fields.find((f) => f.name === name).value;
    return { embed, field };
  }

  it("checks Discord, log storage and Ollama and replies privately", async function () {
    const { embed, field } = await runHealth();
    assert.deepStrictEqual(embed.fields.map((f) => f.name), ["Discord", "Log Storage", "Ollama"]);
    assert.match(field("Discord"), /Online \(42 ms\)/);
    assert.match(field("Log Storage"), /readable and writable/);
    assert.match(field("Ollama"), /available/);
    assert.strictEqual(embed.color, 0x57f287);
  });

  it("reports log storage that can't be written", async function () {
    const { embed, field } = await runHealth({ storageOk: false });
    assert.match(field("Log Storage"), /❌/);
    assert.strictEqual(embed.color, 0xed4245);
  });

  it("matches the model's full name, treating no tag as :latest", async function () {
    assert.match((await runHealth({ configured: "test-model", pulled: ["test-model:latest"] })).field("Ollama"), /✅/);
    assert.match((await runHealth({ configured: "qwen2.5:14b", pulled: ["qwen2.5:7b"] })).field("Ollama"), /not pulled/);
  });

  it("reports Ollama as unavailable when it can't be reached", async function () {
    const { embed, field } = await runHealth({ ollamaDown: true });
    assert.match(field("Ollama"), /unreachable/);
    assert.strictEqual(embed.color, 0xed4245);
  });

  it("warns about a slow or not-yet-measured Discord connection", async function () {
    assert.match((await runHealth({ ping: 900 })).field("Discord"), /Slow \(900 ms\)/);
    assert.match((await runHealth({ ping: -1 })).field("Discord"), /not measured yet/);
  });
});

describe("Log storage check (logStore.checkStorage)", function () {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const createLogStore = require("../src/logsys/logStore");

  it("creates a missing logs folder and passes", async function () {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-health-"));
    const logDir = path.join(root, "logs");
    await createLogStore({ logDir }).checkStorage();
    assert.ok(fs.existsSync(logDir));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("fails when the logs folder can't be created", async function () {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-health-"));
    const file = path.join(root, "not-a-folder");
    fs.writeFileSync(file, "");
    await assert.rejects(createLogStore({ logDir: path.join(file, "logs") }).checkStorage());
    fs.rmSync(root, { recursive: true, force: true });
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
