// Options shared by several slash commands: the date range and the channel.

const { ChannelType } = require("discord.js");
const { MAX_RANGE_DAYS } = require("../../logsys/logUtils");

// Channel types that have text chat
const TEXT_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
];


// /log, /summary and /ask: "date" is the day, or the start of a range when "to" is set
const START_DATE_HELP = "YYYY-MM-DD, today, or yesterday (the start date if 'to' is set)";
const END_DATE_HELP = `Optional end date, for a range of up to ${MAX_RANGE_DAYS} days`;

// Add the required "date" and optional "to" options (both suggest dates as you type)
function addDateRangeOptions(builder) {
  return builder
    .addStringOption((o) =>
      o.setName("date").setDescription(START_DATE_HELP).setRequired(true).setAutocomplete(true)
    )
    .addStringOption((o) => o.setName("to").setDescription(END_DATE_HELP).setAutocomplete(true));
}

// Add the optional "channel" option, limited to channels with text chat
function addChannelOption(builder, description) {
  return builder.addChannelOption((o) =>
    o
      .setName("channel")
      .setDescription(description)
      .addChannelTypes(...TEXT_CHANNEL_TYPES)
  );
}

module.exports = { TEXT_CHANNEL_TYPES, addDateRangeOptions, addChannelOption };
