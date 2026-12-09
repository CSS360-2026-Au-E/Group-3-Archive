// Reading what a slash command asked for: which channel, and which logs.

const { ChannelType, PermissionFlagsBits } = require("discord.js");
const { TEXT_CHANNEL_TYPES } = require("./options");

// A date option's value. If it holds a "YYYY-MM-DD" date, just that date:
// some Discord clients send a picked suggestion's label instead of its value,
// e.g. "Thu · 2026-11-12 · 6 message(s)" instead of "2026-11-12". Anything
// else ("today", or a typo) is returned as typed, so the usual date check
// still applies. null if the option is empty.
function getDateOption(interaction, name) {
  const raw = interaction.options.getString(name);
  if (raw == null) return null;
  return /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw)?.[1] ?? raw;
}

// Picked channel, or the one the command was used in; null if the user can't see it
function pickChannel(interaction) {
  const channel = interaction.options.getChannel("channel") ?? interaction.channel;
  const canSee = channel?.permissionsFor?.(interaction.member)?.has(PermissionFlagsBits.ViewChannel);
  return canSee ? channel : null;
}

// Every text channel in the server the user can see. Private threads are left
// out, since seeing the parent channel doesn't mean you're in the thread.
function visibleChannels(interaction) {
  return [...interaction.guild.channels.cache.values()].filter(
    (ch) =>
      TEXT_CHANNEL_TYPES.includes(ch.type) &&
      ch.type !== ChannelType.PrivateThread &&
      ch.permissionsFor?.(interaction.member)?.has(PermissionFlagsBits.ViewChannel)
  );
}

// Read the logs a /log, /summary or /ask command asked for: one day, or a range when
// the "to" option is filled in. Returns either { empty: "message to show" } or:
//   {
//     channelName, count, text,
//     when,      "on 2026-11-05" or "from 2026-11-01 to 2026-11-07" - for messages
//     period,    "2026-11-05"    or "2026-11-01 to 2026-11-07"      - for titles
//     fileTag,   "2026-11-05"    or "2026-11-01_to_2026-11-07"      - for file names
//     range,     the full getLogRange() result, or null for a single day
//   }
// Bad dates or a range over 7 days throw LogInputError, which the shared error
// handler in slashCommands.js shows to the user.
async function readRequestedLogs(interaction, store, channel) {
  const date = getDateOption(interaction, "date");
  const to = getDateOption(interaction, "to");
  const where = { guild: interaction.guild, channel };

  if (!to) {
    const log = await store.getLog({ ...where, date });
    if (!log) return { empty: `No messages logged in #${channel.name} on ${store.parseDate(date)}.` };
    return {
      channelName: log.channelName,
      count: log.count,
      text: log.text,
      when: `on ${log.date}`,
      period: log.date,
      fileTag: log.date,
      range: null,
    };
  }

  const range = await store.getLogRange({ ...where, from: date, to });
  if (!range) {
    // getLogRange() already checked both dates, so parseDate() can't fail here
    return { empty: `No messages logged in #${channel.name} from ${store.parseDate(date)} to ${store.parseDate(to)}.` };
  }
  const oneDay = range.from === range.to; // e.g. date and to both "2026-11-04"
  return {
    channelName: range.channelName,
    count: range.count,
    text: range.text,
    when: oneDay ? `on ${range.from}` : `from ${range.from} to ${range.to}`,
    period: oneDay ? range.from : `${range.from} to ${range.to}`,
    fileTag: oneDay ? range.from : `${range.from}_to_${range.to}`,
    range,
  };
}

module.exports = { getDateOption, pickChannel, visibleChannels, readRequestedLogs };
