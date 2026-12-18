// /find topic [channel] - every date a topic came up (all channels you can see by default)
//
// Results longer than one page get "◀ Newer" and "Older ▶" buttons. The
// results are kept for 15 minutes so pages can be shown without searching the
// logs again; each page click checks again which channels the user can see.

const crypto = require("crypto");
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  escapeMarkdown,
} = require("discord.js");
const { findResultsEmbed, findPages } = require("../embeds");
const { addChannelOption } = require("./helpers/options");
const { pickChannel, visibleChannels } = require("./helpers/interaction");
const { shareButton } = require("./helpers/share");

const PAGE_PREFIX = "find-page:";
const RESULT_TTL_MS = 15 * 60 * 1000; // how long page buttons keep working
const MAX_SAVED_RESULTS = 200; // so memory use stays small on a busy server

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

  // Only results with more than one page need to be kept for the page buttons
  const searched = channels.map((ch) => ({ id: ch.id, name: ch.name }));
  const pages = findPages(result);
  const id = pages.length > 1 ? saveResult({ result, scope, channels: searched, userId: interaction.user.id }) : null;

  return interaction.editReply(findReply(result, scope, searched, id, 0, pages));
}

// The embed and buttons for one page of results
function findReply(result, scope, channels, id, page, pages = findPages(result)) {
  const pageCount = pages.length;
  const index = Math.min(Math.max(page, 0), pageCount - 1);
  const source = shareableChannel(result, channels);

  const buttons = [];
  if (id && pageCount > 1) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`${PAGE_PREFIX}${id}:${index - 1}`)
        .setLabel("◀ Newer")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(index === 0),
      new ButtonBuilder()
        .setCustomId(`${PAGE_PREFIX}${id}:${index + 1}`)
        .setLabel("Older ▶")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(index === pageCount - 1)
    );
  }
  if (source) buttons.push(shareButton(source.id)); // "Post to channel", only for one channel

  return {
    content: "",
    embeds: [new EmbedBuilder(findResultsEmbed(result, scope, index, pages))],
    components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [],
    allowedMentions: { parse: [] },
  };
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

// ---------------------------------------------------------------------------
// Page buttons
// ---------------------------------------------------------------------------

// Results kept for page buttons: id -> { result, scope, channels, userId, expires }
const savedResults = new Map();

// Keep a result for RESULT_TTL_MS and return its id (goes in the button's custom ID)
function saveResult(entry, now = Date.now()) {
  for (const [key, saved] of savedResults) {
    if (saved.expires <= now) savedResults.delete(key);
  }
  while (savedResults.size >= MAX_SAVED_RESULTS) {
    savedResults.delete(savedResults.keys().next().value); // oldest first
  }
  const id = crypto.randomBytes(6).toString("hex");
  savedResults.set(id, { ...entry, expires: now + RESULT_TTL_MS });
  return id;
}

// Only the matches in these channels, with the counts added up again
function onlyChannels(result, channels) {
  const names = new Set(channels.map((ch) => ch.name));
  const dates = result.dates
    .map((day) => {
      const kept = day.channels.filter((c) => names.has(c.channelName));
      return { ...day, channels: kept, hits: kept.reduce((sum, c) => sum + c.hits, 0) };
    })
    .filter((day) => day.channels.length);
  return { ...result, dates, totalHits: dates.reduce((sum, day) => sum + day.hits, 0) };
}

function isFindPageButton(interaction) {
  return Boolean(interaction.isButton?.() && interaction.customId?.startsWith(PAGE_PREFIX));
}

/** Show another page of a saved /find result, in place of the current one. */
async function handleFindPageButton(interaction, now = Date.now()) {
  const [id, pageText] = interaction.customId.slice(PAGE_PREFIX.length).split(":");
  const saved = savedResults.get(id);
  if (!saved || saved.expires <= now || saved.userId !== interaction.user.id) {
    return interaction.reply({ content: "These results expired. Run `/find` again.", ephemeral: true });
  }

  // Check again which channels this user can see, in case access was removed after the search
  const channels = saved.channels.filter((ch) =>
    interaction.guild.channels.cache
      .get(ch.id)
      ?.permissionsFor?.(interaction.member)
      ?.has(PermissionFlagsBits.ViewChannel)
  );
  const result = onlyChannels(saved.result, channels);
  if (!result.dates.length) {
    return interaction.reply({ content: "You can no longer see the channels in these results.", ephemeral: true });
  }

  return interaction.update(findReply(result, saved.scope, channels, id, Number(pageText) || 0));
}

module.exports = {
  data,
  execute,
  shareableChannel,
  isFindPageButton,
  handleFindPageButton,
  savedResults, // for tests
  RESULT_TTL_MS,
};