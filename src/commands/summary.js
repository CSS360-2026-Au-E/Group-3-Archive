// /summary date [to] [channel] - AI summary of one day, or a range of up to 7 days

const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const { summarizeLog, summarizeRange } = require("../ollama/summarizer");
const { summaryToEmbed } = require("../embeds");
const { addDateRangeOptions, addChannelOption } = require("./helpers/options");
const { pickChannel, readRequestedLogs } = require("./helpers/interaction");
const { suggestDates } = require("./helpers/dateSuggestions");
const { shareButtonRow } = require("./helpers/share");

const data = addChannelOption(
  addDateRangeOptions(
    new SlashCommandBuilder()
      .setName("summary")
      .setDescription("Summarize a channel's saved log for a date or date range with the local AI model")
  ),
  "Channel to summarize (defaults to this one)"
)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages) // same as /log: it reveals log content
  .setDMPermission(false);

// Requests being summarized right now, so the same summary isn't made twice at
// once. The key is the channel being summarized plus the resolved dates, so
// "today" and "2026-11-28" count as the same request. A request stays locked
// until its summary finishes (or fails). How many different summaries can run
// at once is limited separately, next to the Ollama code (OLLAMA_MAX_CONCURRENT).
const summariesInProgress = new Set();

async function execute(interaction, store) {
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
    return interaction.editReply({
      content: "",
      embeds: [embed],
      components: [shareButtonRow(channel.id)], // "Post to channel"
      allowedMentions: { parse: [] },
    });
  } finally {
    summariesInProgress.delete(lockKey);
  }
}

module.exports = { data, execute, autocomplete: suggestDates };
