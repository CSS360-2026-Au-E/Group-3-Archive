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

const {
  Events,
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  AttachmentBuilder,
  EmbedBuilder,
  escapeMarkdown,
} = require("discord.js");
const { LogInputError } = require("./logsys/logStore");
const { MAX_RANGE_DAYS } = require("./logsys/logUtils");
const { askLogs, MAX_QUESTION_LENGTH } = require("./ollama/ask");
const { summarizeLog, summarizeRange } = require("./ollama/summarizer");
const { checkOllama } = require("./ollama/client");
const { summaryToEmbed, findResultsEmbed } = require("./embeds");
const { formatSlashError, sendCommandError, logCommandError } = require("./slashErrors");

// In the order /help lists them
const COMMAND_MODULES = [
  require("./commands/log"),
  require("./commands/clearlog"),
  require("./commands/summary"),
  require("./commands/ask"),
  require("./commands/find"),
  require("./commands/help"),
];

// Definitions, for deploy-commands.js and /help
const commands = COMMAND_MODULES.map((command) => command.data);

const helpCommand = new SlashCommandBuilder()
  .setName("help")
  .setDescription("Show available commands and how to use them")
  .setDMPermission(false);

const healthCommand = new SlashCommandBuilder()
  .setName("health")
  .setDescription("Check whether Discord, log storage, and Ollama are working")
  .setDMPermission(false);

const commands = [logCommand, clearLogCommand, summaryCommand, askCommand, findCommand, helpCommand, healthCommand];

function commandPermissionLabel(command) {
  if (!command.default_member_permissions) return null;

// Command name -> autocomplete handler, for commands that have one
const autocompleters = Object.fromEntries(
  COMMAND_MODULES.filter((command) => command.autocomplete).map((command) => [command.data.name, command.autocomplete])
);

function buildHelpEmbed() {
  return new EmbedBuilder(helpEmbed(commands.map((command) => command.toJSON())));
}

async function handleHelp(interaction) {
  return interaction.editReply({ embeds: [buildHelpEmbed()] });
}

async function handleHealth(interaction, store) {
  const discordOnline =
    interaction.client?.ws?.status === undefined || interaction.client.ws.status === 0;

  let archiveStatus = "online";
  let archiveDetail = "Log storage is readable";
  try {
    if (typeof store?.getLog !== "function") {
      archiveStatus = "unavailable";
      archiveDetail = "Log store is not available";
    } else {
      await store.getLog({ guild: interaction.guild, channel: interaction.channel, date: "today" });
    }
  } catch (err) {
    archiveStatus = "unavailable";
    archiveDetail = "Log storage could not be read";
  }

  const ollama = await checkOllama();

  const severe =
    !discordOnline ||
    archiveStatus !== "online" ||
    ollama.status === "unavailable";
  const warning =
    ollama.status === "not_configured" || ollama.status === "model_missing";
  const embedColor = severe ? 0xed4245 : warning ? 0xfaa61a : 0x57f287;

  const discordValue = discordOnline ? "✅ Online" : "❌ Offline";
  const archiveValue =
    archiveStatus === "online" ? `✅ ${archiveDetail}` : `❌ ${archiveDetail}`;
  const ollamaValue =
    ollama.status === "online"
      ? `✅ ${ollama.detail}`
      : ollama.status === "not_configured"
        ? `⚠️ ${ollama.detail}`
        : ollama.status === "model_missing"
          ? `⚠️ ${ollama.detail}`
          : `❌ ${ollama.detail}`;

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle("Archive Bot Health")
    .addFields(
      { name: "Discord", value: discordValue, inline: true },
      { name: "Log Storage", value: archiveValue, inline: true },
      { name: "Ollama", value: ollamaValue, inline: false }
    );

  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// Command name -> handler
const handlers = {
  log: handleLog,
  clearlog: handleClearLog,
  summary: handleSummary,
  ask: handleAsk,
  find: handleFind,
  help: handleHelp,
  health: handleHealth,
};

function registerSlashCommands(client, store) {
  client.on(Events.InteractionCreate, async (interaction) => {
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
