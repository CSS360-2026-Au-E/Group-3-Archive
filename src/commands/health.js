// /health - report Discord, log storage, and Ollama status

const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { checkOllama } = require("../ollama/client");

const data = new SlashCommandBuilder()
  .setName("health")
  .setDescription("Check whether Discord, log storage, and Ollama are working")
  .setDMPermission(false);

async function execute(interaction, store) {
  // The command is running, so the bot is connected; the ping shows how healthy that is
  const ping = Math.round(interaction.client?.ws?.ping ?? -1); // -1 until the first heartbeat
  const slowDiscord = ping > 500;

  let archiveStatus = "online";
  let archiveDetail = "Log storage is readable and writable";
  try {
    await store.checkStorage();
  } catch (err) {
    console.warn("[health] Log storage check failed:", err.message);
    archiveStatus = "unavailable";
    archiveDetail = "Log storage can't be read or written";
  }

  const ollama = await checkOllama();
  const severe = archiveStatus !== "online" || ollama.status === "unavailable";
  const warning = slowDiscord || ollama.status === "not_configured" || ollama.status === "model_missing";
  const embedColor = severe ? 0xed4245 : warning ? 0xfaa61a : 0x57f287;

  const discordValue =
    ping < 0 ? "⚠️ Connected (ping not measured yet)"
    : slowDiscord ? `⚠️ Slow (${ping} ms)`
    : `✅ Online (${ping} ms)`;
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
