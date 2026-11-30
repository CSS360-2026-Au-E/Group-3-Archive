
const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { Events } = require("discord.js");
const registerMessageLogger = require("../src/logsys/messageLogger");

describe("UTC message logger", function () {
  let logDir;
  let client;

  beforeEach(function () {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), "utc-logger-"));
    client = new EventEmitter();
  });

  afterEach(function () {
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  it("writes a message to the UTC date file with a UTC timestamp", async function () {
    registerMessageLogger(client, { logDir, splitByChannel: false });

    const message = {
      createdAt: new Date("2026-11-29T07:30:00Z"),
      guild: { name: "Test Server" },
      channel: { name: "general" },
      author: { tag: "Tester#1234", bot: false },
      content: "UTC test message",
      attachments: new Map(),
      embeds: [],
      stickers: new Map(),
    };

    client.emit(Events.MessageCreate, message);

    // Allow the logger's asynchronous write to finish
    await new Promise((resolve) => setTimeout(resolve, 100));

    const file = path.join(logDir, "2026-11-29.txt");
    expect(fs.existsSync(file)).to.equal(true);

    const text = fs.readFileSync(file, "utf8");
    expect(text).to.include("[2026-11-29 07:30:00 UTC]");
    expect(text).to.include("UTC test message");
  });
});

