// "Post to channel" button: shares a private /summary or /find result with the channel.
//
// Command replies are private (ephemeral), so only the person who ran the
// command sees them. This button posts the same embed publicly, so the team
// can see a result without everyone running the command again.
//
// The button's custom ID holds the source channel: "share:<channelId>".
// Results are only posted to the channel they came from, so nobody sees
// messages from a channel they couldn't already read.
//
//   await interaction.editReply({ embeds: [embed], components: [shareButtonRow(channel.id)] });
//   // later, in slashCommands.js:
//   if (isShareButton(interaction)) await handleShareButton(interaction);

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require("discord.js");

const SHARE_PREFIX = "share:";

// The row with the "Post to channel" button
function shareButtonRow(channelId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${SHARE_PREFIX}${channelId}`)
      .setLabel("Post to channel")
      .setStyle(ButtonStyle.Secondary)
  );
}

// The same row after posting: disabled, so a result can't be posted twice
function postedButtonRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${SHARE_PREFIX}posted`)
      .setLabel("Posted")
      .setStyle(ButtonStyle.Success)
      .setDisabled(true)
  );
}

function isShareButton(interaction) {
  return Boolean(interaction.isButton?.() && interaction.customId?.startsWith(SHARE_PREFIX));
}

// Threads need "Send Messages in Threads" instead of "Send Messages"
function sendPermission(channel) {
  return channel.isThread?.() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
}

/**
 * Check who can post where. Returns an error message to show, or null if posting is allowed.
 *   member - who clicked the button; me - the bot's own member
 */
function shareProblem(channel, member, me) {
  if (!channel) return "That channel no longer exists, so the result can't be posted.";

  const send = sendPermission(channel);
  const userPerms = channel.permissionsFor?.(member);
  if (!userPerms?.has(PermissionFlagsBits.ViewChannel) || !userPerms.has(send)) {
    return `You need permission to send messages in #${channel.name} to post this.`;
  }

  const botPerms = channel.permissionsFor?.(me);
  if (!botPerms?.has([PermissionFlagsBits.ViewChannel, send, PermissionFlagsBits.EmbedLinks])) {
    return `I need **Send Messages** and **Embed Links** in #${channel.name} to post this.`;
  }
  return null;
}

/** Post the private result's embed to its source channel, then disable the button. */
async function handleShareButton(interaction) {
  const channelId = interaction.customId.slice(SHARE_PREFIX.length);
  const channel =
    interaction.guild.channels.cache.get(channelId) ??
    (await interaction.guild.channels.fetch(channelId).catch(() => null));

  const problem = shareProblem(channel, interaction.member, interaction.guild.members.me);
  if (problem) return interaction.reply({ content: problem, ephemeral: true });

  const embeds = interaction.message?.embeds ?? [];
  if (!embeds.length) return interaction.reply({ content: "There's nothing to post.", ephemeral: true });

  // Disable the button right away, so a second click can't post it again
  await interaction.update({ components: [postedButtonRow()] });

  try {
    // Copy the embed from the private reply: no new AI call, and it matches what the user saw
    await channel.send({
      content: `Shared by <@${interaction.user.id}>`,
      embeds: embeds.map((embed) => embed.toJSON?.() ?? embed),
      allowedMentions: { parse: [] }, // shows the name without pinging anyone
    });
  } catch (err) {
    console.warn(`[share] Posting to #${channel.name} failed: ${err.message}`);
    // Put the button back so they can try again
    await interaction.editReply({ components: [shareButtonRow(channelId)] }).catch(() => {});
    return interaction.followUp({ content: "The result couldn't be posted. Please try again.", ephemeral: true });
  }
}

module.exports = { shareButtonRow, postedButtonRow, isShareButton, shareProblem, handleShareButton, SHARE_PREFIX };