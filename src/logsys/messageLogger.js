// Logs every Discord message to text files, one file per day.
//
// Default layout (splitByChannel: true):
//   logs/<server-name>/<channel-name>/2026-10-29.txt
//
// With splitByChannel: false:
//   logs/2026-10-29.txt
//
// Usage (in bot.js):
//   import registerMessageLogger from "./logsys/messageLogger.js";
//   registerMessageLogger(client, LOG_OPTIONS);
//
// Requires the GuildMessages and MessageContent intents on the client.

const fs = require("fs");
const path = require("path");
const { Events } = require("discord.js");
const { safeName, dateStamp } = require("./logUtils");
const { formatMessage } = require("./logFormat");

function filePathFor(message, logDir, splitByChannel) {
  const file = `${dateStamp(message.createdAt)}.txt`;
  if (!splitByChannel) return path.join(logDir, file);

  const server = message.guild ? safeName(message.guild.name) : "DMs";
  const channel = message.guild ? safeName(message.channel.name) : safeName(message.author.tag);
  return path.join(logDir, server, channel, file);
}

// Every write to a log file goes through this one queue, so writes happen one at
// a time in order. The live logger and recentLoader.js both use it, which means
// the loader can safely rewrite a day's file while new messages are arriving.
let writeQueue = Promise.resolve();

// Run `task` (an async function) after every write queued before it.
// Returns a promise for the task's result; a failed task doesn't stop later ones.
function queueLogWrite(task) {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => {});
  return run;
}

function registerMessageLogger(client, options = {}) {
  const { logDir = "logs", splitByChannel = true, includeBots = true } = options;

  const createdDirs = new Set();

  // Run after client sends message
  client.on(Events.MessageCreate, (message) => {
    if (!includeBots && message.author.bot) return;

    const filePath = filePathFor(message, logDir, splitByChannel);
    const line = formatMessage(message);

    queueLogWrite(async () => {
      // Create the folder the first time it's needed (the file itself is created by appendFile)
      const dir = path.dirname(filePath);
      if (!createdDirs.has(dir)) {
        await fs.promises.mkdir(dir, { recursive: true });
        createdDirs.add(dir);
      }
      await fs.promises.appendFile(filePath, line, "utf8");
    }).catch((err) => console.error("Message log write failed:", err));
  });

  // Console setup message
  console.log(
    `Message logger on: ${path.resolve(logDir)} (${splitByChannel ? "per channel" : "all channels"}, one file per day)`
  );
}

// The default export stays the same, so `require("./logsys/messageLogger")` and
// `import registerMessageLogger from ...` keep working. filePathFor and the write
// queue are also exported so recentLoader.js files old messages the same way.
// formatMessage now lives in logFormat.js; it is re-exported here so older code still works.
module.exports = registerMessageLogger;
module.exports.formatMessage = formatMessage;
module.exports.filePathFor = filePathFor;
module.exports.queueLogWrite = queueLogWrite;
