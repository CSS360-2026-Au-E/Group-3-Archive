// Tests for src/config.js: reading .env settings and checking them at startup.

const { describe, it } = require("mocha");
const assert = require("assert");

const { getConfig, checkConfig } = require("../src/config");

describe("Settings (config.js)", function () {
  describe("getConfig", function () {
    it("uses defaults for optional settings", function () {
      const config = getConfig({});
      assert.strictEqual(config.ollama.url, "http://127.0.0.1:11434");
      assert.strictEqual(config.ollama.numCtx, 8192);
      assert.strictEqual(config.ollama.maxConcurrent, 1);
      assert.strictEqual(config.summary.chunkChars, 12000);
      assert.strictEqual(config.summary.timeLimitMs, 720000);
      assert.deepStrictEqual(config.recentLoader, { enabled: false, days: 1, maxPerChannel: 2000 });
    });

    it("reads values from the environment", function () {
      const config = getConfig({ TOKEN: " abc ", OLLAMA_MODEL: "qwen2.5", LOAD_RECENT_MESSAGES: "TRUE", LOAD_RECENT_DAYS: "3" });
      assert.strictEqual(config.token, "abc");
      assert.strictEqual(config.ollama.model, "qwen2.5");
      assert.strictEqual(config.recentLoader.enabled, true);
      assert.strictEqual(config.recentLoader.days, 3);
    });

    it("keeps numbers within sensible limits", function () {
      assert.strictEqual(getConfig({ LOAD_RECENT_DAYS: "365" }).recentLoader.days, 30);
      assert.strictEqual(getConfig({ OLLAMA_MAX_CONCURRENT: "0" }).ollama.maxConcurrent, 1);
      assert.strictEqual(getConfig({ SUMMARY_TIME_LIMIT_SECONDS: "3600" }).summary.timeLimitMs, 840000);
      assert.strictEqual(getConfig({ OLLAMA_NUM_CTX: "not a number" }).ollama.numCtx, 8192);
    });

    it("treats blank values as not set", function () {
      assert.strictEqual(getConfig({ OLLAMA_MODEL: "   ", GUILD_ID: "" }).ollama.model, undefined);
      assert.strictEqual(getConfig({ GUILD_ID: "" }).guildId, undefined);
    });
  });

  describe("checkConfig", function () {
    it("reports a missing token as an error", function () {
      assert.strictEqual(checkConfig(getConfig({})).errors.length, 1);
      assert.match(checkConfig(getConfig({})).errors[0], /TOKEN/);
    });

    it("warns that /summary won't work without OLLAMA_MODEL", function () {
      const { errors, warnings } = checkConfig(getConfig({ TOKEN: "abc" }));
      assert.deepStrictEqual(errors, []);
      assert.match(warnings[0], /OLLAMA_MODEL/);
    });

    it("needs CLIENT_ID only for deploying commands", function () {
      const config = getConfig({ TOKEN: "abc", OLLAMA_MODEL: "qwen2.5" });
      assert.deepStrictEqual(checkConfig(config).errors, []);
      assert.match(checkConfig(config, { needClientId: true }).errors[0], /CLIENT_ID/);
    });
  });
});
