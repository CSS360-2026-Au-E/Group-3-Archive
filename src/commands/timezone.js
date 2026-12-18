// /timezone - choose the time zone /log shows message times in (UTC by default)

const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder } = require("discord.js");
const { getTimezone, isValidTimezone, setTimezone } = require("./helpers/timezones");

const MENU_PREFIX = "timezone_select_"; // + the user's id, so only they can use their menu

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
  const current = getTimezone(interaction.user.id);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${MENU_PREFIX}${interaction.user.id}`)
    .setPlaceholder("Choose your timezone")
    .addOptions(timezoneOptions.map((option) => ({ ...option, default: option.value === current })));

  return interaction.editReply({
    content: `Your current timezone is **${current}**. Choose a new timezone below:`,
    components: [new ActionRowBuilder().addComponents(menu)],
  });
}

function isTimezoneSelectMenu(interaction) {
  return Boolean(interaction.isStringSelectMenu?.() && interaction.customId?.startsWith(MENU_PREFIX));
}

/** Save the time zone picked from the menu. */
async function handleSelectMenu(interaction) {
  if (interaction.user.id !== interaction.customId.slice(MENU_PREFIX.length)) {
    return interaction.reply({ content: "This timezone menu belongs to another user.", ephemeral: true });
  }

  const timezone = interaction.values[0];
  if (!isValidTimezone(timezone)) {
    return interaction.reply({ content: "Invalid timezone selection.", ephemeral: true });
  }

  setTimezone(interaction.user.id, timezone);
  return interaction.update({ content: `Your timezone has been set to **${timezone}**.`, components: [] });
}

module.exports = { data, execute, isTimezoneSelectMenu, handleSelectMenu };
