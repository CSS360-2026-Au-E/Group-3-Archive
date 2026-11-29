// Every .env setting the bot uses, read and checked in one place.
//
//   const { getConfig, checkConfig } = require("./config");
//   const config = getConfig();
//   config.ollama.model, config.recentLoader.enabled, ...
//
// getConfig() reads process.env each time it's called, so tests can change
// settings, and values are always current. Numbers are kept within sensible
// limits, and missing optional settings get their default.
//
// To add a setting: add it to getConfig() (and checkConfig() if it's required),
// to .env-sample, and to the README.
//
// This file uses require/module.exports because deploy-commands.js loads it
// without the build step.

// Read a whole number, falling back to `fallback` and keeping it within min..max
function readInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

const readBool = (value) => String(value ?? "").trim().toLowerCase() === "true";
const readText = (value) => {
  const text = String(value ?? "").trim();
  return text || undefined;
};

/**
 * All settings, grouped by feature.
 * @param env - where to read from (process.env by default; tests pass their own)
 */
function getConfig(env = process.env) {
  return {
    // Discord
    token: readText(env.TOKEN),
    clientId: readText(env.CLIENT_ID),
    guildId: readText(env.GUILD_ID), // optional: register commands to one server
    channelName: readText(env.CHANNEL_NAME), // optional: preferred welcome channel

    // Ollama, used by /summary
    ollama: {
      url: readText(env.OLLAMA_URL) || "http://127.0.0.1:11434",
      model: readText(env.OLLAMA_MODEL),
      numCtx: readInt(env.OLLAMA_NUM_CTX, 8192, 1024, 131072),
      // How many summaries may use the model at the same time. A local model
      // handles one request at a time, so extra requests only slow everyone down.
      maxConcurrent: readInt(env.OLLAMA_MAX_CONCURRENT, 1, 1, 8),
      // Longest wait for one model call (also limited by the summary's time limit)
      callTimeoutMs: 5 * 60 * 1000,
    },

    // /summary
    summary: {
      chunkChars: readInt(env.SUMMARY_CHUNK_CHARS, 12000, 1000, 100000),
      // Whole-summary time limit. Discord only lets the bot edit its reply for
      // 15 minutes, so this stays below that to leave time to send the result.
      timeLimitMs: readInt(env.SUMMARY_TIME_LIMIT_SECONDS, 720, 60, 840) * 1000,
    },

    // Recent message loader (see logsys/recentLoader.js)
    recentLoader: {
      enabled: readBool(env.LOAD_RECENT_MESSAGES),
      days: readInt(env.LOAD_RECENT_DAYS, 1, 1, 30),
      maxPerChannel: readInt(env.LOAD_RECENT_MAX_PER_CHANNEL, 2000, 100, 100000),
    },
  };
}

/**
 * Check the settings when the bot starts.
 * Returns { errors, warnings }: errors stop the bot from working at all,
 * warnings mean one feature won't work.
 *   needClientId - true for deploy-commands.js, which needs CLIENT_ID
 */
function checkConfig(config = getConfig(), { needClientId = false } = {}) {
  const errors = [];
  const warnings = [];

  if (!config.token) errors.push("TOKEN is not set. Add your bot token to .env.");
  if (needClientId && !config.clientId) errors.push("CLIENT_ID is not set. Add your application ID to .env.");
  if (!config.ollama.model) warnings.push("OLLAMA_MODEL is not set, so /summary won't work.");

  return { errors, warnings };
}

module.exports = { getConfig, checkConfig, readInt };
