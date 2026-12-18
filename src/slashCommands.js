// Slash commands: the list of commands and the handler that runs them.
//
// Each command lives in its own file in commands/, exporting
//   data          its definition (what shows up in Discord's "/" menu)
//   execute       its handler: (interaction, store) => reply
//   autocomplete  optional: suggestions while an option is typed (dates)
// Shared helpers are in commands/helpers/: options.js (common options),
// interaction.js (picking the channel, reading the requested logs) and
// dateSuggestions.js (date autocomplete). The real work is done by
// logsys/logStore.js and ollama/; replies are built by embeds.js, and error
// messages come from slashErrors.js.
//
//   /log      date [to] [channel]              one day, or a range of up to 7 days
//   /clearlog date [channel] [confirm]         one day only
//   /summary  date [to] [channel]              one day, or a range of up to 7 days
//   /ask      question date [to] [channel]     answer from the log, with sources
//   /find     topic [channel]                  every date a topic came up (all channels by default)
//   /help                                      list every command
//
// To add a command: create commands/<name>.js and add it to COMMAND_MODULES below.
//
// Usage (in bot.js):
//   import createLogStore from "./logsys/logStore.js";
//   import { registerSlashCommands } from "./slashCommands.js";
//   const store = createLogStore(LOG_OPTIONS);
//   registerSlashCommands(client, store);
//
// Run `npm run deploy` again after changing any command's options.
// This file uses require/module.exports because deploy-commands.js loads it
// without the build step.

const { Events, EmbedBuilder } = require("discord.js");
const { helpEmbed } = require("./embeds");
const { formatSlashError, sendCommandError, logCommandError } = require("./slashErrors");
const { isShareButton, handleShareButton } = require("./commands/helpers/share");
const { isFindPageButton, handleFindPageButton } = require("./commands/find");
const { isTimezoneSelectMenu, handleSelectMenu } = require("./commands/timezone");

// In the order /help lists them
const COMMAND_MODULES = [
  require("./commands/log"),
  require("./commands/clearlog"),
  require("./commands/summary"),
  require("./commands/ask"),
  require("./commands/find"),
  require("./commands/help"),
  require("./commands/health"),
  require("./commands/timezone"),
];

// Buttons and menus under command results: [does it match?, handler, name for the console]
const COMPONENT_HANDLERS = [
  [isShareButton, handleShareButton, "Post to channel"],
  [isFindPageButton, handleFindPageButton, "/find page"],
  [isTimezoneSelectMenu, handleSelectMenu, "/timezone menu"],
];

// Definitions, for deploy-commands.js and /help
const commands = COMMAND_MODULES.map((command) => command.data);

// Command name -> autocomplete handler, for commands that have one
const autocompleters = Object.fromEntries(
  COMMAND_MODULES.filter((command) => command.autocomplete).map((command) => [
    command.data.toJSON().name,
    command.autocomplete,
  ])
);

const handlers = Object.fromEntries(
  COMMAND_MODULES.map((command) => [command.data.toJSON().name, command.execute])
);

const timezoneCommand = COMMAND_MODULES.find(
  (command) => command.data.toJSON().name === "timezone"
);

function buildHelpEmbed() {
  return new EmbedBuilder(helpEmbed(commands.map((command) => command.toJSON())));
}

function registerSlashCommands(client, store) {
  client.on(Events.InteractionCreate, async (interaction) => {
        // Handle timezone dropdown selections
    if (timezoneCommand?.isTimezoneSelectMenu?.(interaction)) {
      try {
        await timezoneCommand.handleSelectMenu(interaction);
      } catch (err) {
        console.error("[slash] Timezone selection failed:", err);
        await sendCommandError(interaction, formatSlashError(err));
      }
      return;
    }
    // Suggestions while typing an option. No reply needed if it fails: Discord
    // just shows no suggestions, and the user can still type a value.
    if (interaction.isAutocomplete?.()) {
      const autocomplete = autocompleters[interaction.commandName];
      if (!autocomplete || !interaction.inGuild()) return;
      try {
        await autocomplete(interaction, store);
      } catch (err) {
        console.warn(`[slash] Autocomplete for /${interaction.commandName} failed: ${err.message}`);
        await interaction.respond([]).catch(() => {});
      }
      return;
    }

    // Buttons and menus under a result: "Post to channel", /find's pages, /timezone's menu
    const buttonHandler = COMPONENT_HANDLERS.find(([matches]) => matches(interaction));
    if (buttonHandler) {
      if (!interaction.inGuild()) return;
      const [, handle, name] = buttonHandler;
      try {
        await handle(interaction);
      } catch (err) {
        console.error(`[slash] ${name} failed:`, err);
        await sendCommandError(interaction, formatSlashError(err));
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    console.info(`[slash] Received /${interaction.commandName}`);
    if (!interaction.inGuild()) {
      console.warn(`[slash] Ignoring /${interaction.commandName}: interaction is not in a server`);
      return;
    }
    const handler = handlers[interaction.commandName];
    if (!handler) {
      console.warn(`[slash] No handler registered for /${interaction.commandName}`);
      return;
    }

    try {
      // Reply privately (only the requester sees it) and buy time past Discord's 3-second limit
      await interaction.deferReply({ ephemeral: true });
      await handler(interaction, store);
    } catch (err) {
      logCommandError(interaction.commandName, err);
      await sendCommandError(interaction, formatSlashError(err));
    }
  });

  console.log(`Slash commands on: /${Object.keys(handlers).join(", /")}`);
}

module.exports = {
  commands,
  buildHelpEmbed,
  registerSlashCommands,
  formatSlashError,
};
