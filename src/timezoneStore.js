const fs = require("fs");
const path = require("path");

const DEFAULT_TIMEZONE = "UTC";
const TIMEZONE_FILE = path.join(process.cwd(), "data", "timezones.json");

// Check whether a timezone is a valid IANA timezone.
function isValidTimezone(timezone) {
  if (typeof timezone !== "string" || !timezone.trim()) return false;

  try {
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
    });
    return true;
  } catch {
    return false;
  }
}

// Load saved timezone preferences.
function loadTimezones() {
  try {
    if (!fs.existsSync(TIMEZONE_FILE)) return {};

    const data = JSON.parse(fs.readFileSync(TIMEZONE_FILE, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data)
      ? data
      : {};
  } catch (error) {
    console.error("Could not load timezone preferences:", error);
    return {};
  }
}

// Save timezone preferences.
function saveTimezones(timezones) {
  fs.mkdirSync(path.dirname(TIMEZONE_FILE), { recursive: true });
  fs.writeFileSync(TIMEZONE_FILE, JSON.stringify(timezones, null, 2));
}

const timezones = loadTimezones();

function getTimezone(userId) {
  const timezone = timezones[userId];
  return isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
}

function setTimezone(userId, timezone) {
  if (!isValidTimezone(timezone)) {
    throw new Error("Invalid timezone.");
  }

  timezones[userId] = timezone;
  saveTimezones(timezones);

  return timezone;
}

module.exports = {
  DEFAULT_TIMEZONE,
  isValidTimezone,
  getTimezone,
  setTimezone,
};