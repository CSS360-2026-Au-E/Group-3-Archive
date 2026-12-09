// /health - report Discord, log storage, and Ollama status

const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { checkOllama } = require("../ollama/client");

const data = new SlashCommandBuilder()
  .setName("health")
  .setDescription("Check whether Discord, log storage, and Ollama are working")
  .setDMPermission(false);

async function execute(interaction, store) {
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
    console.warn("[health] Log storage check failed:", err);
    archiveStatus = "unavailable";
    archiveDetail = "Log storage could not be read";
  }

  const ollama = await checkOllama();
  const severe = !discordOnline || archiveStatus !== "online" || ollama.status === "unavailable";
  const warning = ollama.status === "not_configured" || ollama.status === "model_missing";
  const embedColor = severe ? 0xed4245 : warning ? 0xfaa61a : 0x57f287;

  const discordValue = discordOnline ? "✅ Online" : "❌ Offline";
  const archiveValue = archiveStatus === "online" ? `✅ ${archiveDetail}` : `❌ ${archiveDetail}`;
  const ollamaValue =
    ollama.status === "online"
      ? `✅ ${ollama.detail}`
      : ollama.status === "not_configured" || ollama.status === "model_missing"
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

module.exports = { data, execute };
