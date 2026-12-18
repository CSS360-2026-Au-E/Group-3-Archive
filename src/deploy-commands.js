// Register slash commands with Discord after changing command definitions.
//
//   npm run deploy               -> global commands (every server). Also removes
//                                   server copies with the same names, which
//                                   would otherwise show up twice.
//   GUILD_ID=... npm run deploy  -> one server only, for quick testing. Run a
//                                   normal deploy afterwards to clean up.
//
// This file uses require/module.exports because it runs without the build step.

const { ApplicationCommandType, REST, RESTJSONErrorCodes, Routes } = require("discord.js");
const { commands } = require("./slashCommands");
const { getConfig, checkConfig } = require("./config");

// Server copies of our slash commands (right-click "app" commands with the same name are left alone)
function slashCopies(registered, names) {
  return registered.filter((command) => command.type === ApplicationCommandType.ChatInput && names.has(command.name));
}

async function deployCommands(rest, { clientId, guildId }) {
  const body = commands.map((command) => command.toJSON());

  if (guildId) {
    const registered = await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    return { registered, removed: 0, where: `in server ${guildId}` };
  }

  const registered = await rest.put(Routes.applicationCommands(clientId), { body });

  // Global commands appear in every server, so old server copies would show twice
  const names = new Set(body.map((command) => command.name));
  let removed = 0;
  for (const guild of await rest.get(Routes.userGuilds())) {
    const copies = slashCopies(await rest.get(Routes.applicationGuildCommands(clientId, guild.id)), names);
    for (const command of copies) {
      try {
        await rest.delete(Routes.applicationGuildCommand(clientId, guild.id, command.id));
        removed++;
      } catch (error) {
        // Already deleted (for example by another deploy)
        if (error.code !== RESTJSONErrorCodes.UnknownApplicationCommand) throw error;
      }
    }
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
