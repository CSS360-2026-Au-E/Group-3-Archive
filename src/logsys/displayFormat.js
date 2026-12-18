const { splitLogEntries, parseEntry } = require("./logFormat");

// Convert a UTC log timestamp into the user's local date and time.
function formatLocalTimestamp(date, time, timezone) {
  const timestamp = new Date(`${date}T${time}Z`);

  if (Number.isNaN(timestamp.getTime())) {
    return `${date} ${time} UTC`;
  }

  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(timestamp);
}

// Format a complete log for display in Discord or a text attachment.
function formatLogForDisplay(text, timezone, where = {}) {
  return splitLogEntries(text)
    .map((entry) => {
      const parsed = parseEntry(entry, where);

      if (!parsed) return entry;

      const timestamp = formatLocalTimestamp(
        parsed.date,
        parsed.time,
        timezone
      );

      const author = parsed.isBot
        ? `${parsed.author} [BOT]`
        : parsed.author;

      return `**${author}** · ${timestamp}\n${parsed.text}`;
    })
    .join("\n\n");
}

module.exports = {
  formatLocalTimestamp,
  formatLogForDisplay,
};