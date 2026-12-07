// Date suggestions (autocomplete) for the date options of /log, /summary, /ask and /clearlog.
//
// As someone types in a date option, Discord asks the bot for suggestions.
// We suggest the days that actually have logs for the chosen channel, closest
// first, with how many messages each has:
//
//   (nothing typed)    the most recent days with logs
//   "2026-11"          November 2026, newest first (dates starting with what's typed)
//   "2026-11-15"       that day first (marked "no messages" if it has no log),
//                      then the logged days nearest to it
//   "mon", "yest"      days whose label matches (Mon, Yesterday, ...)
//
// For "to", only days from the start date up to MAX_RANGE_DAYS later are
// suggested. Discord shows at most 25 suggestions.

const { PermissionFlagsBits } = require("discord.js");
const { MAX_RANGE_DAYS, parseDate } = require("../../logsys/logUtils");
const { getDateOption } = require("./interaction");

const MAX_SUGGESTIONS = 25;
const DAY_MS = 24 * 60 * 60 * 1000;
const COUNT_TIME_LIMIT_MS = 1500; // Discord drops autocomplete replies after 3 seconds
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const dayMs = (date) => Date.parse(`${date}T00:00:00.000Z`);

// "Today", "Yesterday", or the weekday ("Thu")
function dayName(date, today) {
  const daysAgo = Math.round((dayMs(today) - dayMs(date)) / DAY_MS);
  if (daysAgo === 0) return "Today";
  if (daysAgo === 1) return "Yesterday";
  return WEEKDAYS[new Date(dayMs(date)).getUTCDay()];
}

/**
 * Choose which dates to suggest. Pure, so it can be tested on its own.
 * @param {string[]} logged - days with logs, "YYYY-MM-DD", oldest first (logStore.listDates)
 * @param {string} typed - what the user has typed so far
 * @param {{ today: string, from?: string }} options - today's date; the start date when suggesting "to"
 * @returns {{ date: string, logged: boolean }[]} at most 25, best first
 */
function rankDates(logged, typed, { today, from } = {}) {
  let pool = [...logged].reverse(); // newest first
  if (from) pool = pool.filter((d) => d >= from && dayMs(d) - dayMs(from) < MAX_RANGE_DAYS * DAY_MS);
  const text = String(typed ?? "").trim().toLowerCase();
  const asLogged = (date) => ({ date, logged: true });

  if (!text) return pool.slice(0, MAX_SUGGESTIONS).map(asLogged);

  // A complete date ("2026-11-15", "today"): it first, then the nearest logged days
  const exact = parseDate(text);
  if (exact) {
    const nearest = pool
      .filter((d) => d !== exact)
      .sort((a, b) => Math.abs(dayMs(a) - dayMs(exact)) - Math.abs(dayMs(b) - dayMs(exact)));
    return [{ date: exact, logged: pool.includes(exact) }, ...nearest.map(asLogged)].slice(0, MAX_SUGGESTIONS);
  }

  // Still typing: dates that start with the text, or whose day name matches
  return pool
    .filter((d) => d.startsWith(text) || dayName(d, today).toLowerCase().startsWith(text))
    .slice(0, MAX_SUGGESTIONS)
    .map(asLogged);
}

// The channel picked in the "channel" option (or the current one), if the user
// can see it. While typing, Discord sends only the picked channel's id.
function autocompleteChannel(interaction) {
  const id = interaction.options.get("channel")?.value;
  const channel = id ? interaction.guild.channels.cache.get(id) : interaction.channel;
  const canSee = channel?.permissionsFor?.(interaction.member)?.has(PermissionFlagsBits.ViewChannel);
  return canSee ? channel : null;
}

// Message count for each suggested day, or {} if reading the logs takes too long
async function countMessages(store, where, picks) {
  const counting = Promise.all(
    picks.map(async ({ date, logged }) => [date, logged ? (await store.getLog({ ...where, date }))?.count : 0])
  ).then(Object.fromEntries);
  const timeout = new Promise((resolve) => setTimeout(() => resolve({}), COUNT_TIME_LIMIT_MS).unref?.());
  return Promise.race([counting, timeout]);
}

/**
 * Autocomplete handler for the "date" and "to" options of /log, /summary, /ask and /clearlog.
 * Replies with suggestions like "Today · 2026-12-06 · 42 messages".
 */
async function suggestDates(interaction, store) {
  const focused = interaction.options.getFocused(true);
  const channel = autocompleteChannel(interaction);
  if (!channel) return interaction.respond([]);

  const where = { guild: interaction.guild, channel };
  const today = parseDate("today");
  const from = focused.name === "to" ? parseDate(getDateOption(interaction, "date") ?? "") : null;
  const picks = rankDates(await store.listDates(where), focused.value, { today, from });
  const counts = await countMessages(store, where, picks);

  return interaction.respond(
    picks.map(({ date, logged }) => {
      const count = !logged ? "no messages" : counts[date] != null ? `${counts[date]} message(s)` : "";
      return { name: [dayName(date, today), date, count].filter(Boolean).join(" · "), value: date };
    })
  );
}

module.exports = { rankDates, suggestDates };
