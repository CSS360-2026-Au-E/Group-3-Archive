// /find topic [channel] - every date a topic came up (all channels you can see by default)

const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, escapeMarkdown } = require("discord.js");
const { findResultsEmbed } = require("../embeds");
const { addChannelOption } = require("./helpers/options");
const { pickChannel, visibleChannels } = require("./helpers/interaction");
const { shareButtonRow } = require("./helpers/share");

const data = addChannelOption(
  new SlashCommandBuilder()
    .setName("find")
    .setDescription("List the dates a topic was talked about in the saved logs")
    .addStringOption((o) =>
      o
        .setName("topic")
        .setDescription("Word or phrase to look for (not case-sensitive)")
        .setRequired(true)
        .setMinLength(2)
        .setMaxLength(100)
    ),
  "Only search this channel (defaults to every channel you can see)"
)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages) // same as /log: sample lines reveal log content
  .setDMPermission(false);

async function execute(interaction, store) {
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
  const source = shareableChannel(result, channels);
  return interaction.editReply({
    embeds: [embed],
    components: source ? [shareButtonRow(source.id)] : [], // "Post to channel", only for one channel
    allowedMentions: { parse: [] },
  });
}

// The one channel every match is in, or null if the matches span several
// channels (posting those anywhere could show messages from another channel).
function shareableChannel(result, channels) {
  const names = new Set(result.dates.flatMap((day) => day.channels.map((c) => c.channelName)));
  if (names.size !== 1) return null;
  const [name] = names;
  const matching = channels.filter((ch) => ch.name === name);
  return matching.length === 1 ? matching[0] : null; // two channels with the same name: can't tell which
}

module.exports = { data, execute, shareableChannel };
