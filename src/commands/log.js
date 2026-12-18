// /log date [to] [channel] - show a channel's saved log for one day, or a range of up to 7 days

const { SlashCommandBuilder, PermissionFlagsBits, AttachmentBuilder } = require("discord.js");
const { addDateRangeOptions, addChannelOption } = require("./helpers/options");
const { pickChannel, readRequestedLogs } = require("./helpers/interaction");
const { suggestDates } = require("./helpers/dateSuggestions");
const { getTimezone, formatLogForDisplay } = require("./helpers/timezones");

const CHAT_LIMIT = 1800; // print in chat below this many characters, attach above
const UPLOAD_LIMIT = 10 * 1024 * 1024; // Discord's default upload limit (10 MB)

const data = addChannelOption(
  addDateRangeOptions(
    new SlashCommandBuilder()
      .setName("log")
      .setDescription("Show a channel's saved log for a date or date range")
  ),
  "Channel to show (defaults to this one)"
)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages) // hidden from members without this
  .setDMPermission(false);

async function execute(interaction, store) {
  const channel = pickChannel(interaction);
  if (!channel) return interaction.editReply("Channel not found.");

  const logs = await readRequestedLogs(interaction, store, channel);
  if (logs.empty) return interaction.editReply(logs.empty);

  // Each message's time is shown in the user's /timezone choice (UTC by default)
  const timezone = getTimezone(interaction.user.id);
  const where = { guildName: interaction.guild.name, channelName: logs.channelName };
  const displayText = formatLogForDisplay(logs.text, timezone, where);

  // e.g. "Log for #general from 2026-11-01 to 2026-11-07 (42 message(s) across 3 day(s)):"
  const days = logs.range ? ` across ${logs.range.days.length} day(s)` : "";
  const header = `Log for #${logs.channelName} ${logs.when} (${logs.count} message(s)${days}):`;

  // Short: print in chat (names and text are escaped, and nobody gets pinged)
  if (displayText.length <= CHAT_LIMIT) {
    return interaction.editReply({ content: `${header}\n\n${displayText}`, allowedMentions: { parse: [] } });
  }

  // Long: send as a .txt attachment, without Discord formatting
  const buffer = Buffer.from(formatLogForDisplay(logs.text, timezone, where, { plain: true }), "utf8");
  if (buffer.length > UPLOAD_LIMIT) {
    return interaction.editReply(`That log is too large to upload (${(buffer.length / 1048576).toFixed(1)} MB).`);
  }
  const file = new AttachmentBuilder(buffer, { name: `${logs.channelName}_${logs.fileTag}.txt` });
  return interaction.editReply({ content: header, files: [file], allowedMentions: { parse: [] } });
}

module.exports = { data, execute, autocomplete: suggestDates };
