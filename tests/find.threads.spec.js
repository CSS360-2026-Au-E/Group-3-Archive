// /find across channels whose names contain spaces (threads and voice channels),
// and the /find reply embed.

const { describe, it, before, after } = require("mocha");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const createLogStore = require("../src/logsys/logStore");
const { findResultsEmbed, FIND_MAX_DATES } = require("../src/embeds");

describe("/find with spaces in channel names", function () {
  let root;
  let store;

  before(function () {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-find-threads-"));
    for (const [channel, text] of [
      ["Bug report thread", "noah: ollama crashed again"],
      ["Lounge Voice", "es2: ollama works for me"],
    ]) {
      // A server name with brackets plus a channel name with spaces can only be
      // read correctly when the exact names are known
      const dir = path.join(root, "Team [3]", channel);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "2026-11-28.txt"), `[2026-11-28 12:00:00] [Team [3] #${channel}] ${text}\n`);
    }
    store = createLogStore({ logDir: root });
  });

  after(function () {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("finds messages in a thread and a voice channel", async function () {
    const result = await store.searchLogs({
      guildName: "Team [3]",
      channelNames: ["Bug report thread", "Lounge Voice"],
      topic: "ollama",
    });
    assert.strictEqual(result.totalHits, 2);
    const found = result.dates[0].channels.map((c) => [c.channelName, c.sample.author]).sort();
    assert.deepStrictEqual(found, [["Bug report thread", "noah"], ["Lounge Voice", "es2"]]);
  });
});

describe("/find reply (embeds.findResultsEmbed)", function () {
  const day = (date) => ({
    date,
    hits: 1,
    channels: [{ channelName: "general", hits: 1, sample: { author: "noah", text: "**bold** ollama" } }],
  });

  it("lists each date with a sample and escapes Markdown in it", function () {
    const embed = findResultsEmbed({ topic: "ollama", totalHits: 1, daysSearched: 3, dates: [day("2026-11-28")] }, "#general");
    assert.match(embed.title, /came up on 1 day/);
    assert.match(embed.description, /\*\*2026-11-28\*\* · 1 message\(s\) · #general \(1\)/);
    assert.match(embed.description, /\\\*\\\*bold\\\*\\\* ollama/);
  });

  it(`shows at most ${FIND_MAX_DATES} dates per page and says which page`, function () {
    const dates = Array.from({ length: 20 }, (_, i) => day(`2026-11-${String(i + 1).padStart(2, "0")}`));
    const embed = findResultsEmbed({ topic: "ollama", totalHits: 20, daysSearched: 20, dates }, "2 channel(s)");
    assert.strictEqual(embed.description.split("\n\n").length, FIND_MAX_DATES);
    assert.match(embed.footer.text, /showing the newest 15/);
  });
});
