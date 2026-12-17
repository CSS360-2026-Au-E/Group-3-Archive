const assert = require("assert");

const {
  formatLocalTimestamp,
  formatLogForDisplay,
} = require("../src/logsys/displayFormat");

describe("Log display formatting", function () {
  it("converts UTC timestamps into Pacific time", function () {
    const result = formatLocalTimestamp(
      "2026-12-17",
      "03:42:00",
      "America/Los_Angeles"
    );

    assert.match(result, /December 16, 2026/);
    assert.match(result, /7:42 PM/);
    assert.match(result, /PST/);
  });

  it("formats log entries with bold usernames and local timestamps", function () {
    const log = "[2026-12-17 03:42:00 UTC] [Test Server #general] Vicky: Hello everyone!\n";

    const result = formatLogForDisplay(
      log,
      "America/Los_Angeles",
      { guildName: "Test Server", channelName: "general" }
    );

    assert.match(result, /\*\*Vicky\*\*/);
    assert.match(result, /December 16, 2026/);
    assert.match(result, /7:42 PM PST/);
    assert.match(result, /Hello everyone!/);
  });

  it("preserves multiline message content", function () {
    const log =
      "[2026-12-17 03:42:00 UTC] [Test Server #general] Vicky: First line\n" +
      "    Second line\n";

    const result = formatLogForDisplay(
      log,
      "America/Los_Angeles",
      { guildName: "Test Server", channelName: "general" }
    );

    assert.match(result, /First line\nSecond line/);
  });

  it("handles bot authors", function () {
    const log = "[2026-12-17 03:42:00 UTC] [Test Server #general] ArchiveBot [BOT]: Archived!\n";

    const result = formatLogForDisplay(
      log,
      "America/Los_Angeles",
      { guildName: "Test Server", channelName: "general" }
    );

    assert.match(result, /\*\*ArchiveBot \[BOT\]\*\*/);
  });
});