// Startup banner: confirms the bot logged in, and how many servers and members it serves.
//
// Usage (in bot.js):
//   import registerReadyBanner from "./events/ready.js";
//   registerReadyBanner(client);

import { Events } from "discord.js";

export default function registerReadyBanner(client) {
  client.once(Events.ClientReady, () => {
    // memberCount is each server's real member total; the user cache only
    // holds users discord.js happens to have seen, so it undercounts
    const members = client.guilds.cache.reduce((sum, guild) => sum + (guild.memberCount ?? 0), 0);
    console.log(`
    ############################################################
    #  Logged in as ${client.user.username}!
    #  Serving ${client.guilds.cache.size} server(s), ${members} member(s).
    ############################################################
  `);
  });
}
