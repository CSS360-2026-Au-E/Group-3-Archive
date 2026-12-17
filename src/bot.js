import { Client, GatewayIntentBits, Partials } from "discord.js";
import path from "path";

import registerMessageLogger from "./logsys/messageLogger.js";
import registerRecentLoader from "./logsys/recentLoader.js";
import createLogStore from "./logsys/logStore.js";
import { registerSlashCommands } from "./slashCommands.js";
import registerReadyBanner from "./events/ready.js";
import registerWelcome from "./events/memberAdd.js";
import { getConfig, checkConfig } from "./config.js";

// Check .env before starting: stop on missing required settings, warn about the rest
const config = getConfig();
const { errors, warnings } = checkConfig(config);
for (const warning of warnings) console.warn(`[config] ${warning}`);
if (errors.length) {
  for (const error of errors) console.error(`[config] ${error}`);
  process.exit(1);
}

const { Guilds, GuildMembers, GuildMessages, MessageContent } = GatewayIntentBits;
const { User, Message, GuildMember, ThreadMember } = Partials;

const client = new Client({
  intents: [Guilds, GuildMembers, GuildMessages, MessageContent],
  partials: [User, Message, GuildMember, ThreadMember],
});

// Log store options before init
const LOG_OPTIONS = { logDir: path.join(__dirname, "..", "logs"), splitByChannel: true };

const store = createLogStore(LOG_OPTIONS); 	// Access log store      
registerMessageLogger(client, LOG_OPTIONS);	// Register message logging system
registerRecentLoader(client, LOG_OPTIONS); 	// Load recent messages on startup (if LOAD_RECENT_MESSAGES=true)
registerSlashCommands(client, store);      	// Register commands
registerReadyBanner(client);               	// Startup banner once logged in
registerWelcome(client);                   	// Welcome new members (and tell them they're logged)

client.login(config.token);
