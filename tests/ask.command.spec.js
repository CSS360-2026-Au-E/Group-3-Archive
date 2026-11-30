const assert = require("assert");
const { EventEmitter } = require("events");
const { mkdtemp, mkdir, writeFile, rm } = require("fs/promises");
const { tmpdir } = require("os");
const path = require("path");
const axios = require("axios");
const { Events, PermissionFlagsBits } = require("discord.js");
const createLogStore = require("../src/logsys/logStore");
const { commands, registerSlashCommands } = require("../src/slashCommands");

describe("/ask command", function () {
  const realPost = axios.post;
  let model;
  let folder;
  let handler;
  let request;

  beforeEach(async function () {
    model = process.env.OLLAMA_MODEL;
    process.env.OLLAMA_MODEL = "test-model";
    request = null;
    axios.post = async (_url, body) => {
      request = JSON.parse(body.messages[1].content.split("\n")[1]);
      return { data: { message: { content: JSON.stringify({
        status: "answered", answer: "The demo is Friday.", sourceIds: [1],
      }) } } };
    };
    folder = await mkdtemp(path.join(tmpdir(), "archive-ask-"));
    const logPath = path.join(folder, "Archive", "planning");
    await mkdir(logPath, { recursive: true });
    await writeFile(path.join(logPath, "2026-11-28.txt"),
      "[2026-11-28 09:02:03] [Archive #planning] ana: The demo is Friday.\n");
    const client = new EventEmitter();
    registerSlashCommands(client, createLogStore({ logDir: folder }));
    [handler] = client.listeners(Events.InteractionCreate);
  });

  afterEach(async function () {
    axios.post = realPost;
    if (model === undefined) delete process.env.OLLAMA_MODEL;
    else process.env.OLLAMA_MODEL = model;
    await rm(folder, { recursive: true, force: true });
  });

  async function invoke(options, { canManage = true, canSee = true } = {}) {
    const replies = [];
    await handler({
      commandName: "ask",
      isChatInputCommand: () => true,
      inGuild: () => true,
      guild: { name: "Archive" },
      memberPermissions: { has: (permission) => canManage && permission === PermissionFlagsBits.ManageMessages },
      channel: { name: "general" },
      options: {
        getChannel: () => ({ name: "planning", permissionsFor: () => ({ has: () => canSee }) }),
        getString: (name) => options[name] ?? null,
      },
      deferReply: async (reply) => replies.push(reply),
      editReply: async (reply) => replies.push(reply),
      deferred: true,
    });
    return replies;
  }

  it("registers /ask and replies privately with a dated source from the selected channel", async function () {
    const command = commands.find(({ name }) => name === "ask").toJSON();
    assert.deepStrictEqual(command.options.map(({ name, required }) => [name, Boolean(required)]),
      [["question", true], ["date", true], ["to", false], ["channel", false]]);
    const [defer, reply] = await invoke({
      question: "When is the demo?", date: "2026-11-27", to: "2026-11-28",
    });
    assert.deepStrictEqual(defer, { ephemeral: true });
    assert.match(reply.embeds[0].data.description, /The demo is Friday\.[\s\S]*ana · 2026-11-28 09:02:03/);
    assert.strictEqual(request.messages.length, 1);
  });

  it("rejects an invalid date before calling Ollama", async function () {
    const [, reply] = await invoke({ question: "What did we decide?", date: "2026-11-31" });
    assert.match(reply, /Invalid date/);
    assert.strictEqual(request, null);
  });

  it("rejects blank questions and inaccessible logs before calling Ollama", async function () {
    const [, blank] = await invoke({ question: "  ", date: "2026-11-28" });
    const [, hidden] = await invoke({ question: "What did we decide?", date: "2026-11-28" }, { canSee: false });
    const [, denied] = await invoke({ question: "What did we decide?", date: "2026-11-28" }, { canManage: false });
    assert.match(blank, /Enter a question/);
    assert.match(hidden, /Channel not found/);
    assert.match(denied, /Manage Messages/);
    assert.strictEqual(request, null);
  });
});
