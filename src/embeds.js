// Embeds: turns results into the Discord embed data the slash commands reply with.
//
// These functions return PLAIN embed data (no discord.js objects), so they can
// be tested on their own. The caller wraps the result:
//
//   new EmbedBuilder(summaryToEmbed(summary, { channelName, date }))
//   new EmbedBuilder(findResultsEmbed(result, scope))
//   new EmbedBuilder(askResultEmbed(result, { channelName, period }))
//   new EmbedBuilder(helpEmbed(commands.map((c) => c.toJSON())))
//
// Kept separate from the commands (commands/) and ollama/ (which makes
// summaries and answers), so each file has one job.
// This file uses require/module.exports because deploy-commands.js loads it
// (through slashCommands.js) without the build step.

const { escapeMarkdown, PermissionFlagsBits } = require("discord.js");

// =============================================================================
// /summary
// =============================================================================

// Escape Discord markdown so model text shows exactly as written: a topic like
// "*urgent*" stays literal instead of turning italic, and "@everyone" can't
// render as a mention. (The commands also block pings with allowedMentions.)
const esc = (s) => s.replace(/([\\`*_~|>#[\]()<@])/g, "\\$1");

// Shorten text to a maximum length, ending with "…" when cut
const clip = (s, max) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

// Bulleted list, capped at 1024 characters (Discord's limit for a field value)
const bullets = (items) => clip(items.map((i) => `• ${i}`).join("\n"), 1024);

/**
 * Turn a summary into embed data. Layout:
 *   title        "Summary of #general — 2026-11-05"
 *                (for a range, pass date as "2026-11-01 to 2026-11-07")
 *   description  the overview
 *   fields       one per topic (with its outcome), then Decisions,
 *                Action items and Open questions when there are any
 *   footer       message count, parts, and an "AI-generated" note
 *
 * Discord's embed limits, all enforced here:
 *   title 256, description 4096, field name 256, field value 1024,
 *   25 fields max, 6000 characters total across the whole embed.
 */
function summaryToEmbed(summary, { channelName, date }) {
  // One field per topic: the topic name as the heading, summary + outcome below
  const fields = summary.topics.map((t) => ({
    name: clip(esc(t.topic), 256),
    value: clip(esc(t.summary) + (t.outcome ? `\n**Outcome:** ${esc(t.outcome)}` : ""), 1024),
  }));

  // Optional sections, only added when the model found something
  if (summary.decisions.length) fields.push({ name: "Decisions", value: bullets(summary.decisions.map(esc)) });
  if (summary.actionItems.length) {
    // "• Write docs — alice (due Friday)"
    const items = summary.actionItems.map(
      (a) => esc(a.task) + (a.owner ? ` — ${esc(a.owner)}` : "") + (a.due ? ` (due ${esc(a.due)})` : "")
    );
    fields.push({ name: "Action items", value: bullets(items) });
  }
  if (summary.openQuestions.length) fields.push({ name: "Open questions", value: bullets(summary.openQuestions.map(esc)) });

  // Footer: what the summary covers, plus a reminder that it's AI-written
  const footerBits = [`${summary.messageCount} messages`];
  if (summary.days > 1) footerBits.push(`${summary.days} days`);
  if (summary.parts > 1) footerBits.push(`${summary.parts} parts`);
  if (summary.truncated) {
    footerBits.push(summary.days > 1 ? "busiest days shortened to fit" : "earliest messages skipped (very long day)");
  }
  footerBits.push("AI-generated, may contain mistakes");

  const embed = {
    color: 0x5865f2, // Discord blurple
    title: clip(`Summary of #${channelName} — ${date}`, 256),
    description: clip(esc(summary.overview || "No overview was produced."), 4096),
    fields: fields.slice(0, 25),
    footer: { text: footerBits.join(" · ") },
  };

  // The whole embed must stay under 6000 characters or Discord rejects the
  // reply. If we're over, drop fields from the end (least important first)
  // until it fits.
  const total = () =>
    embed.title.length + embed.description.length + embed.footer.text.length +
    embed.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  while (total() > 5900 && embed.fields.length) embed.fields.pop();

  return embed;
}

// =============================================================================
// /find
// =============================================================================

// Most dates listed in one /find reply (an embed description holds 4096 characters)
const FIND_MAX_DATES = 15;

// One /find entry:
//   **2026-11-05** · 3 message(s) · #general (2), #dev (1)
//   > noah: ollama timed out
function findEntry(day) {
  const where = day.channels.map((c) => `#${c.channelName} (${c.hits})`).join(", ");
  const { author, text } = day.channels[0].sample;
  return `**${day.date}** · ${day.hits} message(s) · ${where}\n> ${escapeMarkdown(author)}: ${escapeMarkdown(text)}`;
}

/**
 * Split /find results into pages: up to FIND_MAX_DATES dates each, and short
 * enough for one embed description (a day found in many channels makes a
 * long entry). Every date lands on some page, so none are dropped.
 * Returns an array of pages, each an array of entry strings. Always at least one page.
 */
function findPages(result) {
  const pages = [[]];
  let length = 0;
  for (const day of result.dates) {
    const entry = findEntry(day);
    let page = pages[pages.length - 1];
    const full = page.length >= FIND_MAX_DATES || (page.length && length + 2 + entry.length > 4000);
    if (full) {
      page = [];
      pages.push(page);
      length = 0;
    }
    page.push(entry.slice(0, 4000));
    length += (page.length > 1 ? 2 : 0) + Math.min(entry.length, 4000);
  }
  return pages;
}

/**
 * Turn a logStore.searchLogs() result into embed data for one page.
 *   scope - where was searched, for the footer: "#general" or "5 channel(s)"
 *   page  - which page to show, starting at 0 (kept within range)
 *   pages - findPages(result), if the caller already has it
 *
 * One entry per date, newest first. When there's more than one page, the
 * footer says which page this is, and /find adds buttons to move between them.
 */
function findResultsEmbed(result, scope, page = 0, pages = findPages(result)) {
  const index = Math.min(Math.max(page, 0), pages.length - 1);
  const pageNote = pages.length > 1
  ? ` · Page ${index + 1} of ${pages.length} (showing the newest ${pages[0].length} dates first)`
  : "";
  return {
    title: `"${result.topic}" came up on ${result.dates.length} day(s)`.slice(0, 256),
    description: pages[index].join("\n\n"),
    footer: {
      text: `${result.totalHits} message(s) in ${scope}, ${result.daysSearched} day(s) of logs searched${pageNote}. Use /log or /summary on a date for details.`,
    },
  };
}

// =============================================================================
// /ask
// =============================================================================

/**
 * The answer, then the messages it cites, so users can check them in /log.
 * @param {{ answer: string, sources: { author: string, date: string, time: string }[] }} result - from askLogs()
 * @param {{ channelName: string, period: string }} meta
 */
function askResultEmbed(result, { channelName, period }) {
  const sources = result.sources.map(({ author, date, time }) => `- ${escapeMarkdown(author)} · ${date} ${time}`);
  return {
    title: `#${channelName} · ${period}`,
    description: `${escapeMarkdown(result.answer)}\n\n**Sources in /log**\n${sources.join("\n")}`,
  };
}

// =============================================================================
// /help
// =============================================================================

// The permission line for a command, or null if anyone can use it
function commandPermissionLabel(command) {
  if (!command.default_member_permissions) return null;

  const permissions = BigInt(command.default_member_permissions);
  if (permissions & PermissionFlagsBits.ManageGuild) return "Requires Manage Server.";
  if (permissions & PermissionFlagsBits.ManageMessages) return "Requires Manage Messages.";
  return "Requires additional server permissions.";
}

/**
 * One field per command: usage, description, options and required permission.
 * Built from the command definitions, so it never goes out of date.
 * @param {object[]} commands - each command's definition as JSON (builder.toJSON())
 */
function helpEmbed(commands) {
  const fields = commands.map((command) => {
    const usage = (command.options ?? [])
      .map((option) => (option.required ? `<${option.name}>` : `[${option.name}]`))
      .join(" ");
    const optionDetails = (command.options ?? [])
      .map((option) => `• \`${option.name}\` (${option.required ? "required" : "optional"}): ${option.description}`)
      .join("\n");
    const permission = commandPermissionLabel(command);
    const value = [
      `**Usage:** \`/${command.name}${usage ? ` ${usage}` : ""}\``,
      command.description,
      optionDetails ? `**Options**\n${optionDetails}` : "",
      permission,
    ]
      .filter(Boolean)
      .join("\n\n");

    return { name: `/${command.name}`, value };
  });

  return {
    color: 0x5865f2,
    title: "Available commands",
    description:
      "Required options use `<name>`; optional options use `[name]`. Option descriptions explain accepted values and defaults.",
    fields,
  };
}

module.exports = { summaryToEmbed, findResultsEmbed, findPages, askResultEmbed, helpEmbed, FIND_MAX_DATES };
