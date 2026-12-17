// The log line format, in one place.
//
// messageLogger writes every message as one entry:
//
//   [2026-11-05 14:03:22] [Server Name #channel] author: message text
//       extra lines of a multi-line message, indented 4 spaces
//       [attachment] photo.png https://cdn.discordapp.com/...
//
// Bot authors are written as "Name [BOT]", and direct messages use "[DM]" as
// the location. Everything that writes or reads log files uses this module, so
// the format is defined once: messageLogger and recentLoader write entries,
// and logStore, logSearch and the summarizer read them.
//
// If you change the format, change formatMessage() and parseEntry() together
// and run the tests in tests/logFormat.spec.js.

const { dateStamp, timeStamp } = require("./logUtils");

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

// The location part of an entry: "Server Name #channel", or "DM"
function locationOf(message) {
  return message.guild ? `${message.guild.name} #${message.channel.name}` : "DM";
}

// "name#0" for every user, as discord.js 14.5 wrote it. Newer discord.js
// versions drop the "#0" from user.tag, so logs written before and after the
// update would name the same person two ways, and the recent message loader
// would log each message a second time.
function authorTag(user) {
  return user.username != null && user.discriminator != null ? `${user.username}#${user.discriminator}` : user.tag;
}

/**
 * Turn a discord.js message into one log entry (ending in a newline).
 * Multi-line text and attachments, embeds and stickers go on indented lines.
 */
function formatMessage(message) {
  const d = message.createdAt;
  const author = `${authorTag(message.author)}${message.author.bot ? " [BOT]" : ""}`;

  // Keep multi-line messages readable by indenting continuation lines
  let text = (message.content || "").replace(/\n/g, "\n    ");

  const extras = [];
  if (message.attachments.size) extras.push(...message.attachments.map((a) => `[attachment] ${a.name} ${a.url}`));
  if (message.embeds.length) extras.push(`[${message.embeds.length} embed(s)]`);
  if (message.stickers.size) extras.push(...message.stickers.map((s) => `[sticker] ${s.name}`));
  if (extras.length) text += (text ? "\n    " : "") + extras.join("\n    ");

  return `[${dateStamp(d)} ${timeStamp(d)} UTC] [${locationOf(message)}] ${author}: ${text}\n`;
}

// ---------------------------------------------------------------------------
// Splitting a file into entries
// ---------------------------------------------------------------------------

// Every entry's first line starts with "[" (the timestamp); indented lines don't
const isEntryStart = (line) => line.startsWith("[");

/**
 * Split log file text into entries. Blank lines are dropped; indented lines
 * stay with the entry above them, unchanged.
 *
 *   splitLogEntries("[t1] a: hi\n    more\n[t2] b: yo\n")  ->  ["[t1] a: hi\n    more", "[t2] b: yo"]
 */
function splitLogEntries(text) {
  const entries = [];
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    if (isEntryStart(line) || !entries.length) entries.push(line);
    else entries[entries.length - 1] += "\n" + line;
  }
  return entries;
}

// Number of messages in log text (one per entry)
function countEntries(text) {
  return String(text || "").split("\n").filter(isEntryStart).length;
}

// The exact "[Server #channel] " text that follows the timestamp on that channel's entries
const locationTag = (guildName, channelName) => `[${guildName} #${channelName}] `;

/**
 * Split a shared (all-channels) log into one channel's entries and everything else.
 * Used when logs are kept in one file per day for every channel (splitByChannel: false).
 * Returns { match, rest } as text.
 */
function splitChannelEntries(text, guildName, channelName) {
  const tag = locationTag(guildName, channelName);
  const match = [];
  const rest = [];
  for (const entry of splitLogEntries(text)) {
    const afterTime = entry.slice(entry.indexOf("] ") + 2);
    (afterTime.startsWith(tag) ? match : rest).push(entry);
  }
  return { match: match.join("\n"), rest: rest.join("\n") };
}

// ---------------------------------------------------------------------------
// Reading one entry
// ---------------------------------------------------------------------------

const TIMESTAMP = /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?: UTC)?\] /;

// Fallback patterns for the "[location] " part when the server and channel
// names aren't known. Neither is perfect, so they're tried in order:
//   1. ends at " #channel] " where the channel has no spaces - handles server
//      names containing brackets, like "[Team [3] Archive #dev]"
//   2. ends at the first "] " - handles channel names with spaces, which
//      threads and voice channels can have, like "[Archive #Bug report thread]"
const LOCATION_GUESSES = [/^\[(.*? #[^\s\]]*)\] /, /^\[([^\]]*)\] /];

/**
 * Read one entry (from splitLogEntries) into its parts:
 *   { date, time, location, author, isBot, text }
 * `text` is the message with continuation lines joined by "\n" (indentation removed).
 * Returns null if the entry isn't in the log format.
 *
 * Pass `where` = { guildName, channelName } when you know which channel the
 * entry is from (logStore always does). That matches the location exactly, so
 * any server or channel name works. Without it, the location is guessed.
 */
function parseEntry(entry, where = {}) {
  const [firstLine, ...more] = String(entry).split("\n");
  const ts = TIMESTAMP.exec(firstLine);
  if (!ts) return null;
  const afterTime = firstLine.slice(ts[0].length);

  // Find where "[location] " ends
  let location = null;
  let rest = null;
  const known = where.guildName && where.channelName ? locationTag(where.guildName, where.channelName) : null;
  if (known && afterTime.startsWith(known)) {
    location = `${where.guildName} #${where.channelName}`;
    rest = afterTime.slice(known.length);
  } else if (afterTime.startsWith("[DM] ")) {
    location = "DM";
    rest = afterTime.slice(5);
  } else {
    for (const pattern of LOCATION_GUESSES) {
      const m = pattern.exec(afterTime);
      if (m && afterTime.slice(m[0].length).includes(": ")) {
        location = m[1];
        rest = afterTime.slice(m[0].length);
        break;
      }
    }
  }
  if (rest === null) return null;

  // "author: text" - Discord usernames can't contain ":", so the first ": " ends the author
  const sep = rest.indexOf(": ");
  if (sep < 0) return null;
  let author = rest.slice(0, sep);
  const isBot = author.endsWith(" [BOT]");
  if (isBot) author = author.slice(0, -" [BOT]".length);

  const text = [rest.slice(sep + 2), ...more.map((l) => l.trim())].join("\n");
  return { date: ts[1], time: ts[2], location, author, isBot, text };
}

// ---------------------------------------------------------------------------
// Adding entries to an existing file (used by recentLoader.js)
// ---------------------------------------------------------------------------

// The "YYYY-MM-DD HH:MM:SS" timestamp at the start of an entry ("" if missing).
// Timestamps in this format sort correctly as plain text.
function entryTime(entry) {
  const m = TIMESTAMP.exec(entry);
  return m ? `${m[1]} ${m[2]}` : "";
}

// True if the entry's time is labelled UTC. Entries written before the switch
// to UTC have local times and no label; they can still be read.
const UTC_ENTRY = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\] /;
function isUtcEntry(entry) {
  return UTC_ENTRY.test(String(entry));
}

// A key that is the same for two copies of the same message, used to spot
// duplicates. It's the entry's first line (timestamp, channel, author, start
// of the text) with link query strings removed: Discord attachment links get
// new "?ex=...&is=..." parameters each time a message is fetched, so the same
// message would otherwise look different the second time.
function entryKey(entry) {
  const firstLine = String(entry).split("\n", 1)[0];
  return firstLine.replace(/(https?:\/\/[^\s?]+)\?\S*/g, "$1").trimEnd();
}

/**
 * Add entries to existing log text, keeping time order and skipping duplicates.
 *
 * @param {string} existingText - the file's current contents ("" for a new file)
 * @param {string[]} newEntries - entries to add (from formatMessage)
 * @returns {{ text: string, added: number }} the merged file text, and how many entries were new
 *
 * Existing entries are kept exactly as they are. New entries whose key matches
 * an existing one (or each other) are skipped. Everything is then sorted by
 * timestamp; entries with the same timestamp keep their original order, with
 * existing ones first.
 */
function mergeLogEntries(existingText, newEntries) {
  const existing = splitLogEntries(existingText);
  const seen = new Set(existing.map(entryKey));

  const additions = [];
  for (const raw of newEntries) {
    const entry = String(raw).replace(/\n+$/, "");
    const key = entryKey(entry);
    if (!entry || seen.has(key)) continue;
    seen.add(key);
    additions.push(entry);
  }

  if (!additions.length) return { text: existingText, added: 0 };

  // Array.prototype.sort is stable, so equal timestamps keep this order
  const merged = [...existing, ...additions].sort((a, b) => {
    const ta = entryTime(a);
    const tb = entryTime(b);
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  });
  return { text: merged.join("\n") + "\n", added: additions.length };
}

module.exports = {
  formatMessage,
  locationOf,
  splitLogEntries,
  countEntries,
  locationTag,
  splitChannelEntries,
  parseEntry,
  entryTime,
  entryKey,
  isUtcEntry,
  mergeLogEntries,
};
