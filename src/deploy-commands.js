// Register slash commands with Discord after changing command definitions.
// npm run deploy registers globally and cleans up matching server copies.
// Set GUILD_ID for a server-only deployment of commands without global copies.

const { ApplicationCommandType, REST, RESTJSONErrorCodes, Routes } = require("discord.js");
const { commands } = require("./slashCommands");
const { getConfig, checkConfig } = require("./config");

function matchingCommands(registered, names) {
  return registered.filter((command) =>
    command.type === ApplicationCommandType.ChatInput && names.has(command.name)
  );
}

async function listGuildIds(rest) {
  const pageSize = 200;
  const query = new URLSearchParams({ limit: String(pageSize) });
  const ids = [];
  while (true) {
    const page = await rest.get(Routes.userGuilds(), { query });
    ids.push(...page.map((guild) => guild.id));
    if (page.length < pageSize) return ids;
    query.set("after", page.at(-1).id);
  }
}

async function findGuildCopies(rest, clientId, guildId, names) {
  const registered = await rest.get(Routes.applicationGuildCommands(clientId, guildId));
  const copies = matchingCommands(registered, names);
  if (!copies.length) return copies;

  // Discord drops command-specific overrides when the command ID is deleted.
  const permissions = await rest.get(Routes.guildApplicationCommandsPermissions(clientId, guildId));
  const protectedIds = new Set(permissions.filter((entry) => entry.permissions.length).map((entry) => entry.id));
  const protectedCopies = copies.filter((command) => protectedIds.has(command.id));
  if (protectedCopies.length) {
    const protectedNames = protectedCopies.map((command) => "/" + command.name).join(", ");
    throw new Error(`Server ${guildId} has custom permissions for ${protectedNames}. Review those permissions before replacing these server commands with global copies.`);
  }
  return copies;
}

async function removeGuildCopies(rest, clientId, guildId, copies) {
  let removed = 0;
  for (const command of copies) {
    try {
      await rest.delete(Routes.applicationGuildCommand(clientId, guildId, command.id));
      removed++;
    } catch (error) {
      // Another deploy may already have deleted this copy.
      if (error.code !== RESTJSONErrorCodes.UnknownApplicationCommand) throw error;
    }
  }
  return removed;
}

function checkGlobalDefinitions(expectedCommands, registered) {
  const byName = new Map(registered
    .filter((command) => command.type === ApplicationCommandType.ChatInput)
    .map((command) => [command.name, command]));
  for (const expected of expectedCommands) {
    const global = byName.get(expected.name);
    const missingAutocomplete = expected.options.some((option) =>
      option.autocomplete && !global?.options?.some((actual) =>
        actual.name === option.name && actual.autocomplete === true
      )
    );
    if (!global || missingAutocomplete) {
      throw new Error(`Discord did not return the expected global definition for /${expected.name}.`);
    }
  }
}

async function deployCommands(rest, { clientId, guildId }) {
  const body = commands.map((command) => command.toJSON());
  const names = new Set(body.map((command) => command.name));
  const globalRoute = Routes.applicationCommands(clientId);

  if (guildId) {
    const conflicts = matchingCommands(await rest.get(globalRoute), names);
    if (conflicts.length) {
      const globalNames = conflicts.map((command) => "/" + command.name).join(", ");
      throw new Error(`Global commands already exist for ${globalNames}. Unset GUILD_ID to update them or use a separate Discord app for server-only testing.`);
    }

    const registered = await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    // A global deploy may have published while this server deploy was writing.
    const globalCommands = matchingCommands(await rest.get(globalRoute), names);
    const globalNames = new Set(globalCommands.map((command) => command.name));
    if (globalNames.size) {
      checkGlobalDefinitions(body.filter((command) => globalNames.has(command.name)), globalCommands);
      const copies = await findGuildCopies(rest, clientId, guildId, globalNames);
      const removed = await removeGuildCopies(rest, clientId, guildId, copies);
      return {
        registered: registered.filter((command) => !globalNames.has(command.name)),
        removed,
        where: `in server ${guildId}`,
      };
    }
    return { registered, removed: 0, where: `in server ${guildId}` };
  }

  const guildIds = await listGuildIds(rest);
  // Stop before publishing if replacing a server copy would drop its permissions.
  for (const id of guildIds) await findGuildCopies(rest, clientId, id, names);

  const registered = await rest.put(globalRoute, { body });
  checkGlobalDefinitions(body, registered);

  let removed = 0;
  for (const id of guildIds) {
    const copies = await findGuildCopies(rest, clientId, id, names);
    removed += await removeGuildCopies(rest, clientId, id, copies);
  }
  return { registered, removed, where: "globally" };
}

async function main() {
  require("dotenv").config();
  const config = getConfig();
  const { errors } = checkConfig(config, { needClientId: true });
  if (errors.length) throw new Error(errors.join("\n"));

  const rest = new REST().setToken(config.token);
  const { registered, removed, where } = await deployCommands(rest, config);
  console.log(`Registered ${registered.length} command(s) ${where}: ${registered.map((c) => "/" + c.name).join(", ")}`);
  if (removed) console.log(`Removed ${removed} duplicate server command(s).`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Command deployment failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { deployCommands };
