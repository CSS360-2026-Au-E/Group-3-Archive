const assert = require("node:assert/strict");
const { ApplicationCommandType, Routes } = require("discord.js");
const { deployCommands } = require("../src/deploy-commands");

const clientId = "123";
const guildId = "456";
const secondGuildId = "789";
const globalRoute = Routes.applicationCommands(clientId);
const guildRoute = Routes.applicationGuildCommands(clientId, guildId);
const chatInput = ApplicationCommandType.ChatInput;
const logCopy = { id: "50", name: "log", type: chatInput };
const summaryCopy = { id: "60", name: "summary", type: chatInput };
const registeredCommands = (body) => body.map((command) => ({ ...command, type: chatInput }));

function fakeDiscord() {
  const drafts = new Map([
    [guildId, [logCopy, { id: "51", name: "server-only", type: chatInput }]],
    [secondGuildId, [summaryCopy, { id: "61", name: "log", type: ApplicationCommandType.Message }]],
  ]);
  const requests = [];
  return {
    requests,
    async get(route) {
      requests.push(["GET", route]);
      if (route === Routes.userGuilds()) return [...drafts.keys()].map((id) => ({ id }));
      for (const [id, copies] of drafts) {
        if (route === Routes.applicationGuildCommands(clientId, id)) return copies;
      }
      assert.fail(`Unexpected GET ${route}`);
    },
    async put(route, { body }) {
      requests.push(["PUT", route]);
      return registeredCommands(body);
    },
    async delete(route) {
      requests.push(["DELETE", route]);
      for (const [id, copies] of drafts) {
        drafts.set(id, copies.filter((command) => route !== Routes.applicationGuildCommand(clientId, id, command.id)));
      }
    },
  };
}

describe("Discord command deployment", function () {
  it("deploys globally, then removes matching server slash commands", async function () {
    const rest = fakeDiscord();
    const { registered, removed, where } = await deployCommands(rest, { clientId });
    const log = registered.find((command) => command.name === "log");
    assert.equal(log.options.find((option) => option.name === "date").autocomplete, true);
    assert.equal(where, "globally");
    assert.equal(removed, 2);
    // The global deploy comes first; the server-only command and the right-click "log" app command stay
    assert.deepEqual(rest.requests.filter(([method]) => method !== "GET"), [
      ["PUT", globalRoute],
      ["DELETE", Routes.applicationGuildCommand(clientId, guildId, logCopy.id)],
      ["DELETE", Routes.applicationGuildCommand(clientId, secondGuildId, summaryCopy.id)],
    ]);
    assert.equal((await deployCommands(rest, { clientId })).removed, 0);
  });

  it("deploys to one server when GUILD_ID is set, without touching anything else", async function () {
    const rest = fakeDiscord();
    const { where, removed } = await deployCommands(rest, { clientId, guildId });
    assert.equal(where, `in server ${guildId}`);
    assert.equal(removed, 0);
    assert.deepEqual(rest.requests, [["PUT", guildRoute]]);
  });

  it("carries on if a server copy was already deleted", async function () {
    const rest = fakeDiscord();
    rest.delete = async () => {
      throw Object.assign(new Error("Unknown application command"), { code: 10063 });
    };
    const { removed } = await deployCommands(rest, { clientId });
    assert.equal(removed, 0);
  });
});
