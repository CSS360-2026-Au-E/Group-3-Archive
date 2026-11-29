// Tests for src/slashErrors.js: the message users see for each kind of error.

const { describe, it } = require("mocha");
const assert = require("assert");

const { formatSlashError } = require("../src/slashErrors");
const { SummaryError } = require("../src/ollama/summarizer");

describe("Error messages by kind (slashErrors.js)", function () {
  const cases = [
    ["unavailable", /unavailable/i],
    ["timeout", /timed out/i],
    ["busy", /busy/i],
    ["bad_output", /unreadable/i],
    ["config", /isn't set up/i],
    ["http", /Couldn't summarize/i],
  ];

  for (const [kind, expected] of cases) {
    it(`gives the right message for a "${kind}" summary error`, function () {
      assert.match(formatSlashError(new SummaryError("any wording", kind)), expected);
    });
  }

  it("chooses by kind, not by the words in the message", function () {
    // The wording says "timed out", but the kind says the service is unavailable
    const message = formatSlashError(new SummaryError("It timed out", "unavailable"));
    assert.match(message, /unavailable/i);
  });

  it("keeps technical details out of the user's message", function () {
    const err = new SummaryError("The summary service returned an error.", "http", "HTTP 404: model qwen2.5 not pulled");
    assert.doesNotMatch(formatSlashError(err), /404|qwen/);
  });

  it("sends nothing when Discord's 15-minute reply window has passed", function () {
    assert.strictEqual(formatSlashError({ code: 50027, message: "Invalid Webhook Token" }), null);
  });
});
