// /clearlog date [channel] [confirm] - preview, then delete one day's saved log

const { SlashCommandBuilder, PermissionFlagsBits } = require("discord.js");
const { addChannelOption } = require("./helpers/options");
const { getDateOption, pickChannel } = require("./helpers/interaction");
const { suggestDates } = require("./helpers/dateSuggestions");

const data = addChannelOption(
  new SlashCommandBuilder()
    .setName("clearlog")
    .setDescription("Permanently delete a channel's saved log for a date")
    .addStringOption((o) =>
      o.setName("date").setDescription("YYYY-MM-DD, today, or yesterday").setRequired(true).setAutocomplete(true)
    ),
  "Channel to clear (defaults to this one)"
)
  .addBooleanOption((o) =>
    o.setName("confirm").setDescription("Set to True to actually delete. Leave off to preview.")
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild) // stricter, since this deletes data
  .setDMPermission(false);

async function execute(interaction, store) {
  const channel = pickChannel(interaction);
  if (!channel) return interaction.editReply("Channel not found.");

  const date = getDateOption(interaction, "date");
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

module.exports = { data, execute, autocomplete: suggestDates };
