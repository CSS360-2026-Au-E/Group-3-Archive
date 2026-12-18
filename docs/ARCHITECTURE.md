# Archive Bot: system diagram

```mermaid
flowchart TB
    DISCORD(["Discord"])

    subgraph START["npm start"]
        BOT["bot.js<br/>checks settings, creates the client,<br/>registers every module"]
        CONFIG["config.js<br/>reads and checks .env"]
    end

    subgraph EVENTS["src/events"]
        READY["ready.js<br/>startup banner"]
        MEMBER["memberAdd.js<br/>welcome + logging notice"]
    end

    subgraph CMDS["slash commands"]
        SC["slashCommands.js<br/>command list + runs each command"]
        CMD["commands/<br/>log, clearlog, summary, ask, find,<br/>help, health, timezone<br/>(+ helpers/)"]
        EMB["embeds.js<br/>builds the reply embeds"]
        ERR["slashErrors.js<br/>clear error messages"]
    end

    subgraph LOGSYS["src/logsys"]
        ML["messageLogger.js<br/>writes every new message"]
        RL["recentLoader.js<br/>fills in missed messages at startup"]
        LS["logStore.js<br/>getLog, getLogRange, clearLog,<br/>listDates, searchLogs"]
        SEARCH["logSearch.js<br/>topic matching for /find"]
        FMT["logFormat.js<br/>writes and reads log lines"]
        LU["logUtils.js<br/>UTC dates, date ranges, file names"]
    end

    subgraph AI["src/ollama"]
        SZ["summarizer.js<br/>split into parts, summarize, merge"]
        ASK["ask.js<br/>answers a question from the log,<br/>with cited sources"]
        CLIENT["client.js<br/>calls Ollama; errors, time limit,<br/>one-at-a-time slot"]
    end

    FILES[("logs/<br/>server / channel / YYYY-MM-DD.txt")]
    TZ[("data/timezones.json<br/>each member's /timezone choice")]
    OLLAMA(["Ollama<br/>local AI model"])
    DEPLOY["deploy-commands.js<br/>npm run deploy"]

    %% Startup wiring
    DISCORD -- "messages, member joins,<br/>slash commands" --> BOT
    BOT --> CONFIG
    BOT --> READY
    BOT --> MEMBER
    BOT --> ML
    BOT --> RL
    BOT --> LS
    BOT -- "registerSlashCommands" --> SC
    SC --> CMD

    %% Logging: writing
    ML --> FMT
    RL --> FMT
    ML -- "append" --> FILES
    RL -- "insert missed messages" --> FILES
    RL -. "fetch recent history" .-> DISCORD

    %% Logging: reading, clearing, searching
    CMD --> LS
    CMD -- "save / read time zone" --> TZ
    LS --> SEARCH
    LS --> FMT
    SEARCH --> FMT
    LS --> LU
    LS -- "read / delete" --> FILES

    %% Summaries and /ask
    CMD --> SZ
    CMD --> ASK
    SZ --> FMT
    ASK --> FMT
    SZ --> CLIENT
    ASK --> CLIENT
    CLIENT -- "HTTP /api/chat" --> OLLAMA

    %% Replies
    CMD --> EMB
    SC --> ERR
    CMD -. "private replies" .-> DISCORD
    MEMBER -. "welcome message" .-> DISCORD

    %% Registering commands (separate script)
    DEPLOY -- "reads command list" --> SC
    DEPLOY -. "registers commands" .-> DISCORD
```

**How to read it**

- **Solid arrows** are calls or data flowing inward. **Dotted arrows** go out to Discord.
- **`bot.js`** starts everything. It checks the settings through `config.js` (and stops if `TOKEN` is missing), registers the startup banner and the welcome message (`events/`), starts `messageLogger` and the recent message loader, creates the `logStore`, and registers the slash commands.
- **Settings:** every `.env` value is read in `config.js`, so defaults and limits are in one place.
- **The log format:** `logFormat.js` is the only place that knows how a log line looks. Everything that writes or reads log files goes through it, so a format change is made once. Dates and times are in UTC (`logUtils.js`). Lines written before the switch have local times with no `UTC` label; they can still be read, but the recent message loader doesn't recognise them.
- **Writing logs:** `messageLogger` appends each new message. If `LOAD_RECENT_MESSAGES=true`, `recentLoader` also fetches recent history when the bot starts and inserts any messages that were missed while it was offline, in time order and without duplicates. Both write through one shared queue, so they never write the same file at once.
- **Slash commands:** each command has its own file in `commands/` with its definition (`data`) and handler (`execute`); shared helpers are in `commands/helpers/`: `options.js` (common options), `interaction.js` (picking the channel, reading the requested logs), `dateSuggestions.js` (suggesting dates as you type), `share.js` (the "Post to channel" button) and `timezones.js` (each member's `/timezone` choice, and showing `/log` in it). `slashCommands.js` collects them into one list (used by `deploy-commands.js` and `/help`) and runs the right handler, privately, with one shared error handler. To add a command, add a file and list it there.
- **Reading logs:** every slash command goes through `logStore`. It's the only part that reads or deletes log files. `/find` uses `logStore.searchLogs`, which uses `logSearch` for the topic matching.
- **Summaries and questions:** `/summary` and `/ask` get the text from `logStore` and pass it to `summarizer` or `ask`. Both talk to Ollama only through `client.js`, which limits how many requests run at once (`OLLAMA_MAX_CONCURRENT`, shared by both commands) and stops before Discord's 15-minute reply window closes (`SUMMARY_TIME_LIMIT_SECONDS`).
- **Replies:** `embeds.js` builds the `/summary`, `/find`, `/ask` and `/help` embeds, and `slashErrors.js` turns any error into a clear message for the user, with the technical details written to the console.
- **`deploy-commands.js`** isn't part of the running bot. You run it separately to register the slash commands with Discord.
