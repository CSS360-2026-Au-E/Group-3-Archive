// Recent message loader: when the bot starts, fetch recent messages from every
// channel it can read and add any that aren't in the logs yet.
//
// This fills the gap left while the bot was offline. Messages already logged
// are skipped, and older messages are inserted into each day's file in time
// order, so the result looks the same as if the bot had been running.
//
// Turned on in .env (off unless LOAD_RECENT_MESSAGES is "true"):
//   LOAD_RECENT_MESSAGES=true
//   LOAD_RECENT_DAYS=1                     load the last N x 24 hours (1-30, default 1)
//   LOAD_RECENT_MAX_PER_CHANNEL=2000       stop after this many messages per channel
//
// Usage (in bot.js, with the same LOG_OPTIONS as the logger):
//   import registerRecentLoader from "./logsys/recentLoader.js";
//   registerRecentLoader(client, LOG_OPTIONS);
//
// How far back can it go? Discord keeps full channel history, so there's no hard
// limit; the bot needs "View Channel" and "Read Message History" in a channel.
// Discord returns 100 messages per request and discord.js waits automatically
// when it hits a rate limit, so expect very roughly 1 second per 100 messages.
// Active threads are included; archived threads are not.

const fs = require("fs");
const path = require("path");
const { Events, PermissionFlagsBits } = require("discord.js");
const { filePathFor, queueLogWrite } = require("./messageLogger");
const { formatMessage, mergeLogEntries } = require("./logFormat");
const { getConfig } = require("../config");

const FETCH_LIMIT = 100; // Discord's maximum messages per request
const DEFAULT_DAYS = 1;
const DEFAULT_MAX_PER_CHANNEL = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Read the loader's settings from environment variables (via config.js).
 * Returns { enabled, days, maxPerChannel }.
 */
function readLoaderSettings(env = process.env) {
  return getConfig(env).recentLoader;
}

/**
 * Every channel in a server the bot can read history from: text, announcement and
 * voice channels, plus active threads. Returns [] if nothing is readable.
 */
async function readableChannels(guild) {
  const me = guild.members.me;
  const channels = [...guild.channels.cache.values()];

  // Active threads aren't always in the cache, so ask Discord for them
  try {
    const active = await guild.channels.fetchActiveThreads();
    for (const thread of active.threads.values()) {
      if (!channels.some((c) => c.id === thread.id)) channels.push(thread);
    }
  } catch (err) {
    console.warn(`[recent] Couldn't list active threads in ${guild.name}: ${err.message}`);
  }

  return channels.filter(
    (ch) =>
      ch.isTextBased?.() &&
      ch.messages &&
      ch.permissionsFor?.(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])
  );
}

/**
 * Fetch a channel's messages sent at or after `sinceMs` (a timestamp in ms),
 * newest first from Discord in pages of 100, stopping at `maxMessages`.
 * Returns { messages (oldest first), capped (true if maxMessages was hit) }.
 */
async function fetchRecentMessages(channel, sinceMs, maxMessages) {
  const collected = [];
  let before;

  while (collected.length < maxMessages) {
    const limit = Math.min(FETCH_LIMIT, maxMessages - collected.length);
    const page = await channel.messages.fetch(before ? { limit, before } : { limit });
    if (!page.size) break;

    let reachedCutoff = false;
    for (const message of page.values()) {
      if (message.createdTimestamp < sinceMs) {
        reachedCutoff = true;
        break;
      }
      collected.push(message);
    }

    // Stop at the cutoff, or when Discord has no older messages left
    if (reachedCutoff || page.size < limit) {
      return { messages: collected.reverse(), capped: false };
    }
    before = page.last().id; // pages are newest first, so the last one is the oldest
  }

  return { messages: collected.reverse(), capped: collected.length >= maxMessages };
}

// Read a file, or "" if it doesn't exist
async function readIfExists(filePath) {
  try {
    return await fs.promises.readFile(filePath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return "";
    throw err;
  }
}

/**
 * Add messages to the log files, skipping ones already logged.
 * Messages are grouped by the file they belong in (one per channel per day),
 * and each file is updated through the logger's write queue, so live messages
 * arriving at the same time are never lost.
 * Returns the number of messages that were actually added.
 */
async function writeMessages(messages, { logDir = "logs", splitByChannel = true, includeBots = true } = {}) {
  const byFile = new Map();
  for (const message of messages) {
    if (!includeBots && message.author?.bot) continue;
    const filePath = filePathFor(message, logDir, splitByChannel);
    if (!byFile.has(filePath)) byFile.set(filePath, []);
    byFile.get(filePath).push(formatMessage(message));
  }

  let added = 0;
  for (const [filePath, entries] of byFile) {
    added += await queueLogWrite(async () => {
      const existing = await readIfExists(filePath);
      const merged = mergeLogEntries(existing, entries);
      if (!merged.added) return 0;

      // Write to a temp file, then swap it in, so a crash can't leave a half-written log
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.tmp`;
      await fs.promises.writeFile(tmpPath, merged.text, "utf8");
      await fs.promises.rename(tmpPath, filePath);
      return merged.added;
    });
  }
  return added;
}

/**
 * Load recent messages from every readable channel in every server the bot is in.
 *
 * @param client   a logged-in discord.js client
 * @param options  the same LOG_OPTIONS given to the logger, plus:
 *                 days (default 1), maxPerChannel (default 2000), now (for tests)
 * @returns { channels, fetched, added, failed, capped, ms }
 *
 * A channel that fails (for example, missing permissions) is reported and skipped.
 */
async function loadRecentMessages(client, options = {}) {
  const days = options.days ?? DEFAULT_DAYS;
  const maxPerChannel = options.maxPerChannel ?? DEFAULT_MAX_PER_CHANNEL;
  const started = Date.now();
  // The last `days` x 24 hours. (Starting at midnight UTC instead would mean a
  // restart just after midnight loads only a few minutes of history.)
  const sinceMs = (options.now ?? started) - days * DAY_MS;
  const stats = { channels: 0, fetched: 0, added: 0, failed: 0, capped: 0, ms: 0 };

  console.log(`[recent] Loading messages from the last ${days * 24} hours…`);

  for (const guild of client.guilds.cache.values()) {
    for (const channel of await readableChannels(guild)) {
      try {
        const { messages, capped } = await fetchRecentMessages(channel, sinceMs, maxPerChannel);
        const added = await writeMessages(messages, options);

        stats.channels++;
        stats.fetched += messages.length;
        stats.added += added;
        if (capped) stats.capped++;

        if (messages.length) {
          const cap = capped ? ` (stopped at ${maxPerChannel}, older messages skipped)` : "";
          console.log(`[recent] ${guild.name} #${channel.name}: ${messages.length} fetched, ${added} new${cap}`);
        }
      } catch (err) {
        stats.failed++;
        console.warn(`[recent] Skipped ${guild.name} #${channel.name}: ${err.message}`);
      }
    }
  }

  stats.ms = Date.now() - started;
  console.log(
    `[recent] Done in ${(stats.ms / 1000).toFixed(1)}s: ${stats.added} new message(s) logged ` +
      `from ${stats.channels} channel(s) (${stats.fetched} fetched` +
      `${stats.failed ? `, ${stats.failed} channel(s) skipped` : ""}).`
  );
  return stats;
}

/**
 * Run the loader once when the bot is ready, if LOAD_RECENT_MESSAGES=true.
 * Pass the same LOG_OPTIONS as the logger so old and new messages go to the same files.
 */
function registerRecentLoader(client, logOptions = {}, env = process.env) {
  const settings = readLoaderSettings(env);
  if (!settings.enabled) {
    console.log("Recent message loader off (set LOAD_RECENT_MESSAGES=true to turn it on)");
    return;
  }

  client.once(Events.ClientReady, () => {
    loadRecentMessages(client, { ...logOptions, days: settings.days, maxPerChannel: settings.maxPerChannel }).catch(
      (err) => console.error("[recent] Loading recent messages failed:", err)
    );
  });
  console.log(`Recent message loader on: last ${settings.days * 24} hours, up to ${settings.maxPerChannel} per channel`);
}

module.exports = registerRecentLoader;
module.exports.readLoaderSettings = readLoaderSettings;
module.exports.readableChannels = readableChannels;
module.exports.fetchRecentMessages = fetchRecentMessages;
module.exports.writeMessages = writeMessages;
module.exports.loadRecentMessages = loadRecentMessages;
