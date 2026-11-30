// Text matching for /find - no files or Discord here, just "does this log text
// mention a topic?" Kept separate from logStore.js so it's easy to unit test.
//
//   const { searchText } = require("./logsys/logSearch");
//   const result = searchText(log.text, "ollama");
//   // -> { hits: 3, sample: { author: "noah", text: "ollama needs 127.0.0.1" } } or null

const { splitLogEntries, parseEntry } = require("./logFormat");

// Longest sample message shown in /find results
const SAMPLE_LENGTH = 100;

// Split a day's log text into one string per message, with continuation lines
// joined by "\n" and their indentation removed. (Entry splitting itself lives in
// logFormat.js, shared with the rest of the bot.)
function splitMessages(text) {
  return splitLogEntries(text).map((entry) =>
    entry
      .split("\n")
      .map((line, i) => (i ? line.trim() : line))
      .join("\n")
  );
}

// Pull the author and message text out of one message.
// Returns { author, isBot, text }, or null if it isn't in the log format.
// Pass `where` = { guildName, channelName } when known, so channel names with
// spaces (threads, voice channels) are read exactly; see logFormat.parseEntry().
function parseMessage(message, where) {
  const entry = parseEntry(message, where);
  return entry ? { author: entry.author, isBot: entry.isBot, text: entry.text } : null;
}

// Build a case-insensitive regex for the topic that matches it as a whole word
// or phrase ("log" matches "log" but not "blog"). The topic is escaped first,
// so input like "c++" or "(a+)+" is treated as plain text and can't break or
// freeze the search. Returns null for an empty topic.
function topicRegex(topic) {
  const words = String(topic ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  // Lookarounds instead of \b, so topics that start or end with symbols ("c++", ".env") still work
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu");
}

// Shorten a message for display
function shorten(text, max = SAMPLE_LENGTH) {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : oneLine.slice(0, max - 1) + "…";
}

/**
 * Count the messages in one log's text that mention the topic.
 * Bot messages are skipped (the bot's own replies would otherwise match), and only
 * the message text is searched - not timestamps, channel names, or author names.
 * `topic` can be a string or a regex from topicRegex().
 * `where` = { guildName, channelName } is optional; logStore passes it so lines
 * from channels with spaces in their names are read correctly.
 * Returns { hits, sample: { author, text } } for the first match, or null if there are none.
 */
function searchText(text, topic, where = {}) {
  const regex = topic instanceof RegExp ? topic : topicRegex(topic);
  if (!regex || !text) return null;

  let hits = 0;
  let sample = null;
  for (const raw of splitMessages(text)) {
    const msg = parseMessage(raw, where);
    if (!msg || msg.isBot || !regex.test(msg.text)) continue;
    hits++;
    if (!sample) sample = { author: msg.author, text: shorten(msg.text) };
  }
  return hits ? { hits, sample } : null;
}

module.exports = { splitMessages, parseMessage, topicRegex, searchText, shorten, SAMPLE_LENGTH };