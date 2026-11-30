// Error replies for the slash commands: turns any error into a short, clear
// message for the user, and sends it.
//
//   const { formatSlashError, sendCommandError } = require("./slashErrors");
//   await sendCommandError(interaction, formatSlashError(err));
//
// Users only see these friendly messages. Full details (including a
// SummaryError's `detail`) are written to the console for whoever runs the bot.
// This file uses require/module.exports because deploy-commands.js loads it
// (through slashCommands.js) without the build step.

const { LogInputError } = require("./logsys/logStore");
const { SummaryError } = require("./ollama/summarizer");

// What to tell the user for each kind of summary failure (see SummaryError in summarizer.js)
const SUMMARY_MESSAGES = {
  unavailable: "⚠️ **The summary service is unavailable**\nThe local model is not responding. Try again in a minute.",
  timeout: "⚠️ **The summary timed out**\nTry a shorter date range or try again in a minute.",
  busy: "⚠️ **The summary service is busy**\nAnother summary is being made right now. Try again in a minute.",
  bad_output: "⚠️ **The model returned an unreadable result**\nThe bot could not safely use it. Try again.",
  config: "⚠️ **The summary service isn't set up**\nAn administrator needs to check the bot's settings.",
};
const SUMMARY_FALLBACK =
  "⚠️ **Couldn't summarize**\nThe summary service could not complete this request. Try again or contact an administrator.";

// Older code and tests create SummaryErrors without a kind; work it out from the message
function guessKind(message = "") {
  if (/unavailable|reach Ollama|ECONN/i.test(message)) return "unavailable";
  if (/too long|timed out/i.test(message)) return "timeout";
  if (/unreadable|invalid|JSON|empty/i.test(message)) return "bad_output";
  return "other";
}

// Discord error codes that mean the interaction can no longer be answered:
//   10062 Unknown interaction (it expired before the bot replied)
//   50027 Invalid webhook token (the 15-minute reply window has passed)
const EXPIRED_INTERACTION = new Set([10062, 50027]);

/**
 * Turn an error into the message to show the user.
 * Returns null when no reply should be sent (the interaction has expired).
 */
function formatSlashError(err) {
  if (err instanceof LogInputError) return err.message;

  if (err instanceof SummaryError) {
    const kind = err.kind && err.kind !== "other" ? err.kind : guessKind(err.message);
    return SUMMARY_MESSAGES[kind] ?? SUMMARY_FALLBACK;
  }

  if (EXPIRED_INTERACTION.has(err?.code) || /Unknown interaction|Invalid Webhook Token/i.test(err?.message || "")) {
    return null;
  }
  if (err?.code === "ENOENT") {
    return "⚠️ **Logs could not be found**\nNo saved log file was available, or it has moved. Ask an administrator to check the log storage.";
  }
  if (err?.code === "EACCES" || err?.code === "EPERM") {
    return "⚠️ **Log access was denied**\nThe bot cannot read or update the log files. An administrator needs to check file permissions.";
  }
  if (err?.code === "ENOSPC") {
    return "⚠️ **Log storage is full**\nAn administrator needs to free storage before logs can be updated.";
  }
  if (err?.code === 50013 || /Missing Permissions/i.test(err?.message || "")) {
    return "⚠️ **Discord permission denied**\nThe bot needs permission to view this channel or send attachments.";
  }

  return "⚠️ **Something went wrong**\nThe request could not be completed. Please try again. If it continues, contact an administrator.";
}

/**
 * Send an error message as the reply to an interaction (does nothing for null).
 * Uses editReply if the bot already deferred or replied, otherwise a private reply.
 */
async function sendCommandError(interaction, message) {
  if (!message) return;
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message);
    } else {
      await interaction.reply({ content: message, ephemeral: true });
    }
  } catch (err) {
    console.error(`[slash] Failed to send error response for /${interaction.commandName}:`, err);
  }
}

/**
 * Write the full error to the console. Expected problems (bad input, or a
 * summary failing for a known reason) get one line; anything else gets the
 * full stack trace, since it's probably a bug.
 */
function logCommandError(commandName, err) {
  if (err instanceof LogInputError) return;
  if (err instanceof SummaryError) {
    console.warn(`[slash] /${commandName}: ${err.kind} - ${err.message}${err.detail ? ` (${err.detail})` : ""}`);
    return;
  }
  console.error(`[slash] /${commandName} failed:`, err);
}

module.exports = { formatSlashError, sendCommandError, logCommandError };
