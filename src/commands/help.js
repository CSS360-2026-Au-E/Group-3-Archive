// /help - list every command with its usage, options and required permission

const { SlashCommandBuilder } = require("discord.js");

const data = new SlashCommandBuilder()
  .setName("help")
  .setDescription("Show available commands and how to use them")
  .setDMPermission(false);

async function execute(interaction) {
  // Loaded here, not at the top: slashCommands.js loads this file to build the
  // command list, so it isn't finished loading yet when this file starts.
  const { buildHelpEmbed } = require("../slashCommands");
  return interaction.editReply({ embeds: [buildHelpEmbed()] });
}

module.exports = { data, execute };
