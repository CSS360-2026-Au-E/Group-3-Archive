// Time zones: each user's saved preference, and showing logs in that time zone.
//
// Logs are always stored in UTC. A user can pick a time zone with /timezone,
// and /log then shows each message's time in that zone. Users who haven't
// picked one see UTC.
//
// Preferences are saved to data/timezones.json (or TIMEZONE_FILE), e.g.
//   { "123456789012345678": "America/Los_Angeles" }
// In Docker, keep /app/data on persistent storage like /app/logs.

const fs = require("fs");
const path = require("path");
const { escapeMarkdown } = require("discord.js");
const { splitLogEntries, parseEntry, isUtcEntry } = require("../../logsys/logFormat");

const DEFAULT_TIMEZONE = "UTC";

// Where preferences are saved (read each time, so tests can point it elsewhere)
const timezoneFile = () => process.env.TIMEZONE_FILE || path.join(process.cwd(), "data", "timezones.json");

// ---------- Saved preferences ----------

// True for a real IANA time zone name such as "America/Los_Angeles"
function isValidTimezone(timezone) {
  if (typeof timezone !== "string" || !timezone.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

// Every saved preference, or {} if there's no file yet (or it can't be read)
function loadTimezones() {
  try {
    const data = JSON.parse(fs.readFileSync(timezoneFile(), "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch (err) {
    if (err.code !== "ENOENT") console.error("Could not load time zone preferences:", err.message);
    return {};
  }
}

// The user's saved time zone, or UTC
function getTimezone(userId) {
  const timezone = loadTimezones()[userId];
  return isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
}

// Save the user's time zone. Throws if it isn't a real time zone.
function setTimezone(userId, timezone) {
  if (!isValidTimezone(timezone)) throw new Error("Invalid time zone.");
  const timezones = loadTimezones();
  timezones[userId] = timezone;
  fs.mkdirSync(path.dirname(timezoneFile()), { recursive: true });
  fs.writeFileSync(timezoneFile(), JSON.stringify(timezones, null, 2));
  return timezone;
}

// ---------- Showing logs ----------

// A UTC log date and time in the user's time zone: "December 16, 2026, 7:42 PM PST"
function formatLocalTimestamp(date, time, timezone) {
  const timestamp = new Date(`${date}T${time}Z`);
  if (Number.isNaN(timestamp.getTime())) return `${date} ${time} UTC`;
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

/**
 * A log formatted for Discord: each message as
 *   **author** · December 16, 2026, 7:42 PM PST
 *   message text
 * separated by blank lines. Names and text are escaped, so logged messages
 * can't add formatting. Lines written before the switch to UTC have no "UTC"
 * label and are in the bot host's local time, so their time is shown as written.
 *   plain - true for a .txt file: no bold and no escaping
 */
function formatLogForDisplay(text, timezone, where = {}, { plain = false } = {}) {
  // Also escape headings, lists and masked links, which escapeMarkdown leaves alone by default
  const esc = plain
    ? (s) => s
    : (s) => escapeMarkdown(s, { heading: true, bulletedList: true, numberedList: true, maskedLink: true });
  return splitLogEntries(text)
    .map((entry) => {
      const parsed = parseEntry(entry, where);
      if (!parsed) return esc(entry);

      const when = isUtcEntry(entry)
        ? formatLocalTimestamp(parsed.date, parsed.time, timezone)
        : `${parsed.date} ${parsed.time}`;
      const author = `${parsed.author}${parsed.isBot ? " [BOT]" : ""}`;
      const name = plain ? author : `**${esc(author)}**`;
      return `${name} · ${when}\n${esc(parsed.text)}`;
    })
    .join("\n\n");
}

module.exports = {
  DEFAULT_TIMEZONE,
  isValidTimezone,
  getTimezone,
  setTimezone,
  formatLocalTimestamp,
  formatLogForDisplay,
};
