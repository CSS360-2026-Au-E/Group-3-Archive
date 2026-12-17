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
  const permissions = new Map();
  const requests = [];
  return {
    requests,
    permissions,
    async get(route) {
      requests.push(["GET", route]);
      if (route === Routes.userGuilds()) return [...drafts.keys()].map((id) => ({ id }));
      for (const [id, copies] of drafts) {
        if (route === Routes.applicationGuildCommands(clientId, id)) return copies;
        if (route === Routes.guildApplicationCommandsPermissions(clientId, id)) return permissions.get(id) ?? [];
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
  it("discovers servers and removes matching slash commands only after a successful global deployment", async function () {
    const rest = fakeDiscord();
    const { registered, removed } = await deployCommands(rest, { clientId });
    const log = registered.find((command) => command.name === "log");
    assert.equal(log.options.find((option) => option.name === "date").autocomplete, true);
    assert.equal(removed, 2);
    assert.deepEqual(rest.requests.filter(([method]) => method !== "GET"), [
      ["PUT", globalRoute],
      ["DELETE", Routes.applicationGuildCommand(clientId, guildId, logCopy.id)],
      ["DELETE", Routes.applicationGuildCommand(clientId, secondGuildId, summaryCopy.id)],
    ]);
    assert.equal((await deployCommands(rest, { clientId })).removed, 0);
  });

  it("uses a server-only deployment for a test app without overlapping global commands", async function () {
    const rest = {
      async get(route) {
        assert.equal(route, globalRoute);
        return [{ name: "another-global-command", type: chatInput }];
      },
      async put(route, { body }) {
        assert.equal(route, guildRoute);
        return registeredCommands(body);
      },
    };
    const { where, removed } = await deployCommands(rest, { clientId, guildId });
    assert.equal(where, `in server ${guildId}`);
    assert.equal(removed, 0);
  });

  it("rejects a server deploy that would duplicate a global command before writing", async function () {
    const rest = {
      async get(route) {
        assert.equal(route, globalRoute);
        return [logCopy];
      },
    };
    await assert.rejects(deployCommands(rest, { clientId, guildId }), /Global commands already exist for \/log/);
  });

  it("keeps server copies with command-specific permissions and stops before publishing", async function () {
    const rest = fakeDiscord();
    rest.permissions.set(secondGuildId, [{ id: summaryCopy.id, permissions: [{ permission: false }] }]);
    await assert.rejects(deployCommands(rest, { clientId }), /custom permissions for \/summary/);
    assert.ok(rest.requests.every(([method]) => method === "GET"));
  });

  it("keeps server copies if Discord returns a global date option without autocomplete", async function () {
    const rest = fakeDiscord();
    rest.put = async (route, { body }) => {
      assert.equal(route, globalRoute);
      return registeredCommands(body).map((command) => ({
        ...command,
        options: command.options.map((option) => ({ ...option, autocomplete: false })),
      }));
    };
    await assert.rejects(deployCommands(rest, { clientId }), /expected global definition for \/log/);
    assert.ok(rest.requests.every(([method]) => method === "GET"));
  });

  it("removes a server copy if the same command becomes global during the server deploy", async function () {
    const rest = fakeDiscord();
    const get = rest.get.bind(rest);
    let globalCommands = [];
    rest.get = async (route) => route === globalRoute ? globalCommands : get(route);
    rest.put = async (route, { body }) => {
      assert.equal(route, guildRoute);
      const registered = registeredCommands(body);
      globalCommands = registered.filter((command) => command.name === "log");
      return registered;
    };
    const { registered, removed } = await deployCommands(rest, { clientId, guildId });
    assert.equal(removed, 1);
    assert.ok(registered.every((command) => command.name !== "log"));
  });
});
