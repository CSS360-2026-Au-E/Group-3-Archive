// Slash commands /log, /clearlog, /summary, /ask and /find.
// These only handle Discord input and output. The real work is done by
// logsys/logStore.js (reading, clearing and searching logs) and
// ollama/summarizer.js (summaries); replies are built by embeds.js, and error
// messages come from slashErrors.js.
//
//   /log      date [to] [channel]           one day, or a range of up to 7 days
//   /clearlog date [channel] [confirm]      one day only
//   /summary  date [to] [channel]           one day, or a range of up to 7 days
//   /find     topic [channel]               every date a topic came up (all channels by default)
//
// Usage (in bot.js):
//   import createLogStore from "./logsys/logStore.js";
//   import { registerSlashCommands } from "./slashCommands.js";
//   const store = createLogStore(LOG_OPTIONS);
//   registerSlashCommands(client, store);
//
// Run `npm run deploy` again after changing any command's options.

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

const CHAT_LIMIT = 1800; // print in chat below this many characters, attach above
const UPLOAD_LIMIT = 10 * 1024 * 1024; // Discord's default upload limit (10 MB)

// Channel types that have text chat
const TEXT_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
];

// ---------- Command definitions (what shows up in Discord's "/" menu) ----------

// Shared by /log, /summary and /ask: "date" is the day, or the start of a range when "to" is set
const START_DATE_HELP = "YYYY-MM-DD, today, or yesterday (the start date if 'to' is set)";
const END_DATE_HELP = `Optional end date, for a range of up to ${MAX_RANGE_DAYS} days`;

const logCommand = new SlashCommandBuilder()
  .setName("log")
  .setDescription("Show a channel's saved log for a date or date range")
  .addStringOption((o) => o.setName("date").setDescription(START_DATE_HELP).setRequired(true))
  .addStringOption((o) => o.setName("to").setDescription(END_DATE_HELP))
  .addChannelOption((o) =>
    o
      .setName("channel")
      .setDescription("Channel to show (defaults to this one)")
      .addChannelTypes(...TEXT_CHANNEL_TYPES)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages) // hidden from members without this
  .setDMPermission(false);

const clearLogCommand = new SlashCommandBuilder()
  .setName("clearlog")
  .setDescription("Permanently delete a channel's saved log for a date")
  .addStringOption((o) =>
    o.setName("date").setDescription("YYYY-MM-DD, today, or yesterday").setRequired(true)
  )
  .addChannelOption((o) =>
    o
      .setName("channel")
      .setDescription("Channel to clear (defaults to this one)")
      .addChannelTypes(...TEXT_CHANNEL_TYPES)
  )
  .addBooleanOption((o) =>
    o.setName("confirm").setDescription("Set to True to actually delete. Leave off to preview.")
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild) // stricter, since this deletes data
  .setDMPermission(false);

const summaryCommand = new SlashCommandBuilder()
  .setName("summary")
  .setDescription("Summarize a channel's saved log for a date or date range with the local AI model")
  .addStringOption((o) => o.setName("date").setDescription(START_DATE_HELP).setRequired(true))
  .addStringOption((o) => o.setName("to").setDescription(END_DATE_HELP))
  .addChannelOption((o) =>
    o
      .setName("channel")
      .setDescription("Channel to summarize (defaults to this one)")
      .addChannelTypes(...TEXT_CHANNEL_TYPES)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages) // same as /log: it reveals log content
  .setDMPermission(false);

const askCommand = new SlashCommandBuilder()
  .setName("ask")
  .setDescription("Ask a question about a channel's saved log")
  .addStringOption((o) =>
    o.setName("question").setDescription("Question about the log").setRequired(true)
      .setMaxLength(MAX_QUESTION_LENGTH)
  )
  .addStringOption((o) => o.setName("date").setDescription(START_DATE_HELP).setRequired(true))
  .addStringOption((o) => o.setName("to").setDescription(END_DATE_HELP))
  .addChannelOption((o) =>
    o.setName("channel").setDescription("Channel to search (defaults to this one)")
      .addChannelTypes(...TEXT_CHANNEL_TYPES)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .setDMPermission(false);

const findCommand = new SlashCommandBuilder()
  .setName("find")
  .setDescription("List the dates a topic was talked about in the saved logs")
  .addStringOption((o) =>
    o
      .setName("topic")
      .setDescription("Word or phrase to look for (not case-sensitive)")
      .setRequired(true)
      .setMinLength(2)
      .setMaxLength(100)
  )
  .addChannelOption((o) =>
    o
      .setName("channel")
      .setDescription("Only search this channel (defaults to every channel you can see)")
      .addChannelTypes(...TEXT_CHANNEL_TYPES)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages) // same as /log: sample lines reveal log content
  .setDMPermission(false);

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

  const permissions = BigInt(command.default_member_permissions);
  if (permissions & PermissionFlagsBits.ManageGuild) return "Requires Manage Server.";
  if (permissions & PermissionFlagsBits.ManageMessages) return "Requires Manage Messages.";
  return "Requires additional server permissions.";
}

function buildHelpEmbed() {
  const fields = commands.map((builder) => {
    const command = builder.toJSON();
    const usage = (command.options ?? [])
      .map((option) => (option.required ? `<${option.name}>` : `[${option.name}]`))
      .join(" ");
    const optionDetails = (command.options ?? [])
      .map((option) => `• \`${option.name}\` (${option.required ? "required" : "optional"}): ${option.description}`)
      .join("\n");
    const permission = commandPermissionLabel(command);
    const value = [
      `**Usage:** \`/${command.name}${usage ? ` ${usage}` : ""}\``,
      command.description,
      optionDetails ? `**Options**\n${optionDetails}` : "",
      permission,
    ]
      .filter(Boolean)
      .join("\n\n");

    return { name: `/${command.name}`, value };
  });

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("Available commands")
    .setDescription(
      "Required options use `<name>`; optional options use `[name]`. Option descriptions explain accepted values and defaults."
    )
    .addFields(fields);
}

// ---------- Handlers (call logStore, then reply) ----------

// Picked channel, or the one the command was used in; null if the user can't see it
function pickChannel(interaction) {
  const channel = interaction.options.getChannel("channel") ?? interaction.channel;
  const canSee = channel?.permissionsFor?.(interaction.member)?.has(PermissionFlagsBits.ViewChannel);
  return canSee ? channel : null;
}

// Read the logs a /log, /summary or /ask command asked for: one day, or a range when
// the "to" option is filled in. Returns either { empty: "message to show" } or:
//   {
//     channelName, count, text,
//     when,      "on 2026-11-05" or "from 2026-11-01 to 2026-11-07" - for messages
//     period,    "2026-11-05"    or "2026-11-01 to 2026-11-07"      - for titles
//     fileTag,   "2026-11-05"    or "2026-11-01_to_2026-11-07"      - for file names
//     range,     the full getLogRange() result, or null for a single day
//   }
// Bad dates or a range over 7 days throw LogInputError, which the handler at
// the bottom of this file shows to the user.
async function readRequestedLogs(interaction, store, channel) {
  const date = interaction.options.getString("date");
  const to = interaction.options.getString("to");
  const where = { guild: interaction.guild, channel };

  if (!to) {
    const log = await store.getLog({ ...where, date });
    if (!log) return { empty: `No messages logged in #${channel.name} on ${store.parseDate(date)}.` };
    return {
      channelName: log.channelName,
      count: log.count,
      text: log.text,
      when: `on ${log.date}`,
      period: log.date,
      fileTag: log.date,
      range: null,
    };
  }

  const range = await store.getLogRange({ ...where, from: date, to });
  if (!range) {
    // getLogRange() already checked both dates, so parseDate() can't fail here
    return { empty: `No messages logged in #${channel.name} from ${store.parseDate(date)} to ${store.parseDate(to)}.` };
  }
  const oneDay = range.from === range.to; // e.g. date and to both "2026-11-04"
  return {
    channelName: range.channelName,
    count: range.count,
    text: range.text,
    when: oneDay ? `on ${range.from}` : `from ${range.from} to ${range.to}`,
    period: oneDay ? range.from : `${range.from} to ${range.to}`,
    fileTag: oneDay ? range.from : `${range.from}_to_${range.to}`,
    range,
  };
}

async function handleLog(interaction, store) {
  const channel = pickChannel(interaction);
  if (!channel) return interaction.editReply("Channel not found.");

  const logs = await readRequestedLogs(interaction, store, channel);
  if (logs.empty) return interaction.editReply(logs.empty);

  // e.g. "Log for #general from 2026-11-01 to 2026-11-07 (42 message(s) across 3 day(s)):"
  const days = logs.range ? ` across ${logs.range.days.length} day(s)` : "";
  const header = `Log for #${logs.channelName} ${logs.when} (${logs.count} message(s)${days}):`;

  // Short: print in a code block (break up any ``` so the block doesn't close early)
  if (logs.text.length <= CHAT_LIMIT) {
    const safeText = logs.text.replace(/```/g, "`\u200b``");
    return interaction.editReply(`${header}\n\`\`\`\n${safeText}\n\`\`\``);
  }

  // Long: send as a .txt attachment
  const buffer = Buffer.from(logs.text, "utf8");
  if (buffer.length > UPLOAD_LIMIT) {
    return interaction.editReply(`That log is too large to upload (${(buffer.length / 1048576).toFixed(1)} MB).`);
  }
  const file = new AttachmentBuilder(buffer, { name: `${logs.channelName}_${logs.fileTag}.txt` });
  return interaction.editReply({ content: header, files: [file] });
}

async function handleClearLog(interaction, store) {
  const channel = pickChannel(interaction);
  if (!channel) return interaction.editReply("Channel not found.");

  const date = interaction.options.getString("date");
  const confirmed = interaction.options.getBoolean("confirm") ?? false;

  // Without confirm: preview only
  if (!confirmed) {
    const log = await store.getLog({ guild: interaction.guild, channel, date });
    if (!log) return interaction.editReply(`No messages logged in #${channel.name} on ${store.parseDate(date)}.`);
    return interaction.editReply(
      `⚠️ **Preview deletion**\n` +
        `This would permanently delete **${log.count}** logged message(s) from #${log.channelName} on ${log.date}.\n` +
        `This cannot be undone. Run the command again with **confirm: True** to continue.`
    );
  }

  const result = await store.clearLog({ guild: interaction.guild, channel, date });
  if (result.removed === 0) {
    return interaction.editReply(`No messages logged in #${result.channelName} on ${result.date}.`);
  }

  // Audit trail in the console: who cleared what
  console.log(
    `Log cleared by ${interaction.user.tag}: #${result.channelName} ${result.date} (${result.removed} message(s))`
  );
  return interaction.editReply(
    `Cleared ${result.removed} logged message(s) from #${result.channelName} on ${result.date}.`
  );
}

// Requests being summarized right now, so the same summary isn't made twice at
// once. The key is the channel being summarized plus the resolved dates, so
// "today" and "2026-11-28" count as the same request. A request stays locked
// until its summary finishes (or fails). How many different summaries can run
// at once is limited separately, next to the Ollama code (OLLAMA_MAX_CONCURRENT).
const summariesInProgress = new Set();

async function handleSummary(interaction, store) {
  const channel = pickChannel(interaction);
  if (!channel) return interaction.editReply("Channel not found.");

  const logs = await readRequestedLogs(interaction, store, channel);
  if (logs.empty) return interaction.editReply(logs.empty);

  // logs.fileTag is the resolved date or range, e.g. "2026-11-28" or "2026-11-01_to_2026-11-07"
  const lockKey = `${interaction.guildId}:${channel.id}:${logs.fileTag}`;
  if (summariesInProgress.has(lockKey)) {
    return interaction.editReply("That summary is already being made. Try again when it's done.");
  }
  summariesInProgress.add(lockKey);

  try {
    await interaction.editReply(`Summarizing ${logs.count} message(s) from #${logs.channelName} ${logs.when}…`);

    // Long days and ranges are summarized in parts; show progress so it doesn't look stuck
    const onProgress = (part, total) =>
      total > 1
        ? interaction
            .editReply(`Summarizing #${logs.channelName} ${logs.when}: part ${part} of ${total}…`)
            .catch(() => {})
        : undefined;

    const summary = logs.range
      ? await summarizeRange(logs.range.days, {
          guildName: interaction.guild.name,
          channelName: logs.channelName,
          from: logs.range.from,
          to: logs.range.to,
          onProgress,
        })
      : await summarizeLog(logs.text, {
          guildName: interaction.guild.name,
          channelName: logs.channelName,
          date: logs.period,
          onProgress,
        });

    if (!summary) {
      return interaction.editReply(`Only bot messages were logged in #${logs.channelName} ${logs.when}.`);
    }

    const embed = new EmbedBuilder(summaryToEmbed(summary, { channelName: logs.channelName, date: logs.period }));
    return interaction.editReply({ content: "", embeds: [embed], allowedMentions: { parse: [] } });
  } finally {
    summariesInProgress.delete(lockKey);
  }
}

// Every text channel in the server the user can see. Private threads are left
// out, since seeing the parent channel doesn't mean you're in the thread.
function visibleChannels(interaction) {
  return [...interaction.guild.channels.cache.values()].filter(
    (ch) =>
      TEXT_CHANNEL_TYPES.includes(ch.type) &&
      ch.type !== ChannelType.PrivateThread &&
      ch.permissionsFor?.(interaction.member)?.has(PermissionFlagsBits.ViewChannel)
  );
}

async function handleAsk(interaction, store) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
    return interaction.editReply("You need Manage Messages to use /ask.");
  }
  const question = interaction.options.getString("question")?.trim();
  if (!question) return interaction.editReply("Enter a question about the log.");
  if (question.length > MAX_QUESTION_LENGTH) {
    return interaction.editReply(`Keep your question to ${MAX_QUESTION_LENGTH} characters or fewer.`);
  }

  const channel = pickChannel(interaction);
  if (!channel) return interaction.editReply("Channel not found.");
  const logs = await readRequestedLogs(interaction, store, channel);
  if (logs.empty) return interaction.editReply(logs.empty);

  const days = logs.range?.days ?? [{ date: logs.period, text: logs.text }];
  const result = await askLogs(question, days, {
    guildName: interaction.guild.name,
    channelName: logs.channelName,
  });
  if (result.status === "empty") {
    return interaction.editReply(`No human messages were logged in #${logs.channelName} ${logs.when}.`);
  }
  if (result.status === "off_topic") return interaction.editReply("Ask a question about what was said in the log.");
  if (result.status === "not_found") {
    return interaction.editReply(`I couldn't find that in the log for ${logs.period}.`);
  }

  const sources = result.sources.map(({ author, date, time }) => `- ${escapeMarkdown(author)} · ${date} ${time}`);
  const description = `${escapeMarkdown(result.answer)}\n\n**Sources in /log**\n${sources.join("\n")}`;
  const embed = new EmbedBuilder()
    .setTitle(`#${logs.channelName} · ${logs.period}`)
    .setDescription(description);
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleFind(interaction, store) {
  const topic = interaction.options.getString("topic");

  // One channel if picked, otherwise the whole server (only channels this user can see)
  let channels;
  if (interaction.options.getChannel("channel")) {
    const channel = pickChannel(interaction);
    if (!channel) return interaction.editReply("Channel not found.");
    channels = [channel];
  } else {
    channels = visibleChannels(interaction);
  }

  const result = await store.searchLogs({ guild: interaction.guild, channels, topic });
  const shownTopic = escapeMarkdown(result.topic);
  const scope = channels.length === 1 ? `#${channels[0].name}` : `${result.channelsSearched} channel(s)`;

  if (!result.dates.length) {
    return interaction.editReply(
      `No messages mention "${shownTopic}" in ${scope} (searched ${result.daysSearched} day(s) of logs).`
    );
  }

  const embed = new EmbedBuilder(findResultsEmbed(result, scope));
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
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

// Definitions are exported for deploy-commands.js
module.exports = {
  commands,
  buildHelpEmbed,
  registerSlashCommands,
  formatSlashError,
};
