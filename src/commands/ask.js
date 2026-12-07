// /ask question date [to] [channel] - AI answer to a question about a saved log, with cited sources

const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const { askLogs, MAX_QUESTION_LENGTH } = require("../ollama/ask");
const { askResultEmbed } = require("../embeds");
const { addDateRangeOptions, addChannelOption } = require("./helpers/options");
const { pickChannel, readRequestedLogs } = require("./helpers/interaction");
const { suggestDates } = require("./helpers/dateSuggestions");

const data = addChannelOption(
  addDateRangeOptions(
    new SlashCommandBuilder()
      .setName("ask")
      .setDescription("Ask a question about a channel's saved log")
      .addStringOption((o) =>
        o.setName("question").setDescription("Question about the log").setRequired(true)
          .setMaxLength(MAX_QUESTION_LENGTH)
      )
  ),
  "Channel to search (defaults to this one)"
)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .setDMPermission(false);

async function execute(interaction, store) {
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

  const embed = new EmbedBuilder(askResultEmbed(result, { channelName: logs.channelName, period: logs.period }));
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = { data, execute, autocomplete: suggestDates };
