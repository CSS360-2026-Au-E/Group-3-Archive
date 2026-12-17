// /timezone - choose and save your preferred timezone

const { SlashCommandBuilder, ActionRowBuilder, SelectMenuBuilder } = require("discord.js");
const { getTimezone, isValidTimezone, setTimezone } = require("../timezoneStore");

const data = new SlashCommandBuilder()
  .setName("timezone")
  .setDescription("Choose or view your preferred timezone")
  .setDMPermission(false);

const timezoneOptions = [
  { label: "Pacific Time (Los Angeles)", value: "America/Los_Angeles" },
  { label: "Mountain Time (Denver)", value: "America/Denver" },
  { label: "Central Time (Chicago)", value: "America/Chicago" },
  { label: "Eastern Time (New York)", value: "America/New_York" },
  { label: "Alaska Time", value: "America/Anchorage" },
  { label: "Hawaii Time", value: "Pacific/Honolulu" },
  { label: "London (United Kingdom)", value: "Europe/London" },
  { label: "Central European Time", value: "Europe/Paris" },
  { label: "India Standard Time", value: "Asia/Kolkata" },
  { label: "Japan Standard Time", value: "Asia/Tokyo" },
  { label: "Australian Eastern Time", value: "Australia/Sydney" },
  { label: "UTC", value: "UTC" },
];

async function execute(interaction) {
  const menu = new SelectMenuBuilder()
    .setCustomId(`timezone_select_${interaction.user.id}`)
    .setPlaceholder("Choose your timezone")
    .addOptions(
      timezoneOptions.map((option) => ({
        ...option,
        default: option.value === getTimezone(interaction.user.id),
      }))
    );

  const row = new ActionRowBuilder().addComponents(menu);

  return interaction.editReply({
    content: `Your current timezone is **${getTimezone(interaction.user.id)}**. Choose a new timezone below:`,
    components: [row],
  });
}

function isTimezoneSelectMenu(interaction) {
  return interaction.isStringSelectMenu?.() &&
    interaction.customId.startsWith("timezone_select_");
}

async function handleSelectMenu(interaction) {
  const ownerId = interaction.customId.replace("timezone_select_", "");

  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "This timezone menu belongs to another user.",
      ephemeral: true,
    });
  }

  const timezone = interaction.values[0];

  if (!isValidTimezone(timezone)) {
    return interaction.reply({
      content: "Invalid timezone selection.",
      ephemeral: true,
    });
  }

  setTimezone(interaction.user.id, timezone);

  return interaction.update({
    content: `Your timezone has been set to **${timezone}**.`,
    components: [],
  });
}

module.exports = { data, execute, isTimezoneSelectMenu, handleSelectMenu };