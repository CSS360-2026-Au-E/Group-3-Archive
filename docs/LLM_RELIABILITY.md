# Task #7 Emma — Improve LLM summary output reliability

As a Discord server member, I want Archive Bot to produce structured summaries of archived messages and recover from invalid model replies so I can catch up on missed conversations.

## Behavior

- `/summary` sends Ollama the same JSON Schema for each log part and for the final merge. The schema requires an overview, topics, decisions, action items, and open questions. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- The bot checks every item in each reply before trimming text and applying the existing display limits. A summary needs a non-blank overview and correctly typed fields. An empty list is valid. Unknown outcomes, owners, and due dates can be empty strings.
- A malformed or empty reply gets one retry with corrective instructions. The retry uses the same source data, schema, deadline, and concurrency slot. A second invalid reply produces the private “The model returned an unreadable result” message. Transport errors keep their existing handling.
- `/ask` still uses Ollama's JSON mode, retries with its original prompt, and checks citations against saved messages.

## Automated verification

| Check | Result |
| --- | --- |
| `npm test` on `595948d`, before the changes | 138 passed |
| `npm test` on regression commit `0226231` | 141 passed and 16 failed. The existing code accepted 14 malformed summary shapes, skipped the corrective retry for an incomplete part, and accepted an empty merge. |
| `npm test -- --grep 'sends the summary schema\|sends the request to Ollama\|retries in JSON mode'` after adding the schema | 3 passed |
| `npm test` with the full implementation | 163 passed |
| `npm run build` | Passed |
| `npm run coverage` | 163 passed. Line coverage was 86.50% overall and 97.21% in `src/ollama`. Branch coverage was 81.73% overall and 86.97% in `src/ollama`. HTML report at `coverage/index.html`. |

The regression tests cover missing and blank fields, malformed nested items, valid empty arrays, retries for both log parts and the merge, and the private error reply after a second invalid result. Tests also check that the retry gets only the time left before the original deadline, stops when the deadline's safety margin is reached, and keeps the shared Ollama slot until it finishes. The `/ask` test verifies that the original prompt, JSON mode, and legacy citation format still work on retry.

### Before-and-after regression screenshots

The same five tests produced **1 passing and 4 failing** on the original implementation at `0226231`, then **5 passing** with the fix. Both versions detected invalid JSON syntax. The original implementation accepted structurally invalid JSON such as `{}` and failed to recover from an invalid part or merge response.

From the repository root with dependencies installed, run the tests against the old code in a temporary directory. Take the first screenshot with `4 failing` and `Missing expected rejection` visible.

```sh
proof_dir=$(mktemp -d /tmp/archivebot-task7.XXXXXX)
git archive 0226231 | tar -x -C "$proof_dir"
ln -s "$PWD/node_modules" "$proof_dir/node_modules"
cp tests/summarizer.spec.js "$proof_dir/tests/summarizer.spec.js"
cases="an empty object|a malformed topic|adds corrective instructions|retries the merge|reply isn't JSON"
printf '\nBefore the fix (0226231)\n'
(cd "$proof_dir" && npm test -- --grep "$cases")
```

In the same terminal, run the same cases on the feature branch. Take the second screenshot with the test names and `5 passing` visible.

```sh
printf '\nAfter the fix (%s)\n' "$(git rev-parse --short HEAD)"
npm test -- --grep "$cases"
```

## Local Ollama smoke test

Ollama 0.40.19 with the installed `qwen2.5` model passed a single-day summary, a two-day summary with a merge, and a question with a saved-message citation. The smoke test used synthetic logs. The automated tests exercise corrective retries with deterministic failures.

Start Ollama in a terminal with the installed model available.

```sh
OLLAMA_HOST=127.0.0.1:11439 OLLAMA_NOPRUNE=true OLLAMA_NO_CLOUD=true ollama serve
```

From the repository root, check the server version and run the same assertions.

```sh
curl --silent --fail --max-time 1 http://127.0.0.1:11439/api/version
OLLAMA_URL=http://127.0.0.1:11439 OLLAMA_MODEL=qwen2.5 node <<'NODE'
const assert = require("node:assert/strict");
const { summarizeLog, summarizeRange } = require("./src/ollama/summarizer");
const { askLogs } = require("./src/ollama/ask");

async function smoke() {
  const where = { guildName: "Archive", channelName: "planning" };
  const days = [
    { date: "2026-11-28", text: "[2026-11-28 09:02:03] [Archive #planning] ana: We agreed the demo is Friday." },
    { date: "2026-11-29", text: "[2026-11-29 09:02:03] [Archive #planning] ben: I booked the room for the demo." },
  ];
  const single = await summarizeLog(days[0].text, { ...where, date: days[0].date });
  assert.ok(single.overview);
  assert.equal(single.messageCount, 1);
  assert.equal(single.parts, 1);
  console.log("Single-day summary passed.");

  const range = await summarizeRange(days, { ...where, from: days[0].date, to: days[1].date });
  assert.ok(range.overview);
  assert.equal(range.messageCount, 2);
  assert.equal(range.parts, 2);
  assert.equal(range.days, 2);
  console.log("Two-day summary and merge passed.");

  const ask = await askLogs("When is the demo?", days.slice(0, 1), where);
  assert.equal(ask.status, "answered");
  assert.match(ask.answer, /Friday/i);
  assert.equal(ask.sources[0].id, 1);
  console.log("Ask with a cited log message passed.");
}

smoke().catch((error) => {
  console.error(error.kind, error.message, error.detail);
  process.exitCode = 1;
});
NODE
```

## Live Discord verification

The screenshots from the December 15, 2026 Discord test show the following results.

| Check | Screenshot evidence |
| --- | --- |
| Single-day `/summary` | The private reply summarized two test messages, preserving the Friday 3 PM decision and the action to book Room 204 by Thursday. |
| Date-range `/summary` | The reply covered December 10–15 and reported 18 messages across two days and two parts. |
| `/ask` compatibility | A private answer showed two timestamped source references. Other queries returned the message that no answer was found in the log. |

Corrective retries and the private error after a second invalid response were verified in automated tests using simulated Ollama replies.
