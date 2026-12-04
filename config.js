const fs = require("fs");
const path = require("path");

const BOT_NAME = process.env.BOT_NAME || "World Health Organisation";
const TOKEN = process.env.TICKET_BOT_TOKEN || process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.TICKET_CLIENT_ID || process.env.CLIENT_ID;
const PREFIX = process.env.PREFIX || "?";

const TICKET_LOGS_CHANNEL_ID = process.env.TICKET_LOGS_CHANNEL_ID || "1481370050597228661";
const TICKET_PING_ROLE_ID = process.env.TICKET_PING_ROLE_ID || "1481370041420087475";
const STAFF_ROLE_ID = process.env.STAFF_ROLE_ID || "1481370041420087474";
const VOUCH_CHANNEL_ID = process.env.VOUCH_CHANNEL_ID || "1481374265340072047";

// Hoster role only gets access to tickets inside CLAIM_CATEGORY_ID
const HOSTER_ROLE_ID = process.env.HOSTER_ROLE_ID || "1481370041352982674";
const CLAIM_CATEGORY_ID = process.env.CLAIM_CATEGORY_ID || "1481937769612968038";

const STAFF_ROLE_IDS = [
  "1481370041420087474",
  "1481370041432932379",
  "1481370041441189959"
];

const TICKET_MANAGER_ROLE_IDS = Array.from(
  new Set([TICKET_PING_ROLE_ID, ...STAFF_ROLE_IDS].filter(Boolean))
);

const TICKET_CATEGORIES = {
  support: process.env.SUPPORT_CATEGORY_ID || "1481939936964775946",
  claim: CLAIM_CATEGORY_ID,
  purchases: process.env.PURCHASES_CATEGORY_ID || "1481938314062725281"
};

const ALLOWED_CATEGORY_IDS = Array.from(
  new Set(Object.values(TICKET_CATEGORIES).filter(Boolean))
);

const RAW_DATA_DIR =
  process.env.DATA_DIR ||
  process.env.RAILWAY_VOLUME_MOUNT_PATH ||
  (fs.existsSync("/data") ? "/data" : __dirname);

const DATA_DIR = path.resolve(RAW_DATA_DIR);

const TICKETS_FILE = process.env.TICKET_DATA_FILE
  ? path.resolve(process.env.TICKET_DATA_FILE)
  : path.join(DATA_DIR, "tickets-data.json");

const DEFAULT_STORE = {
  tickets: {},
  guilds: {},
  counter: 0,
  vouchCount: 787,
  lastRenamedVouchCount: 787
};

function normalizeStore(parsed) {
  const src = parsed && typeof parsed === "object" ? parsed : {};
  return {
    tickets: src.tickets && typeof src.tickets === "object" ? src.tickets : {},
    guilds: src.guilds && typeof src.guilds === "object" ? src.guilds : {},
    counter: typeof src.counter === "number" && Number.isFinite(src.counter) ? src.counter : 0,
    vouchCount:
      typeof src.vouchCount === "number" && Number.isFinite(src.vouchCount) ? src.vouchCount : 787,
    lastRenamedVouchCount:
      typeof src.lastRenamedVouchCount === "number" && Number.isFinite(src.lastRenamedVouchCount)
        ? src.lastRenamedVouchCount
        : 787
  };
}

function tryReadJsonFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

function loadTickets() {
  const backupFile = `${TICKETS_FILE}.bak`;
  try {
    const primary = tryReadJsonFile(TICKETS_FILE);
    if (primary) {
      return normalizeStore(primary);
    }

    const backup = tryReadJsonFile(backupFile);
    if (backup) {
      console.warn(`⚠️ Primary ${TICKETS_FILE} missing; restored from backup ${backupFile}`);
      return normalizeStore(backup);
    }

    return { ...DEFAULT_STORE, tickets: {}, guilds: {} };
  } catch (err) {
    console.error(`❌ Failed to load ${TICKETS_FILE}, trying backup...`, err);
    try {
      const backup = tryReadJsonFile(backupFile);
      if (backup) {
        console.warn(`✅ Recovered ticket store from backup ${backupFile}`);
        return normalizeStore(backup);
      }
    } catch (bakErr) {
      console.error("❌ Failed to load backup file as well:", bakErr);
    }
    return { ...DEFAULT_STORE, tickets: {}, guilds: {} };
  }
}

const ticketStore = loadTickets();
console.log(`💾 Ticket & guild storage path: ${TICKETS_FILE} (guilds loaded: ${Object.keys(ticketStore.guilds).length})`);

function saveTickets() {
  try {
    const dir = path.dirname(TICKETS_FILE);
    fs.mkdirSync(dir, { recursive: true });

    const serialized = JSON.stringify(ticketStore, null, 2);
    const tempFile = `${TICKETS_FILE}.tmp.${process.pid}`;
    const backupFile = `${TICKETS_FILE}.bak`;

    fs.writeFileSync(tempFile, serialized, "utf8");
    fs.renameSync(tempFile, TICKETS_FILE);

    // Keep a secondary copy so volume/restart hiccups always have a fallback
    try {
      fs.writeFileSync(backupFile, serialized, "utf8");
    } catch (_) {
      // Non-fatal if backup write fails
    }
  } catch (err) {
    console.error(`❌ Failed to save ${TICKETS_FILE}:`, err);
  }
}

module.exports = {
  BOT_NAME,
  TOKEN,
  CLIENT_ID,
  PREFIX,
  TICKET_LOGS_CHANNEL_ID,
  TICKET_PING_ROLE_ID,
  STAFF_ROLE_ID,
  VOUCH_CHANNEL_ID,
  HOSTER_ROLE_ID,
  CLAIM_CATEGORY_ID,
  STAFF_ROLE_IDS,
  TICKET_MANAGER_ROLE_IDS,
  TICKET_CATEGORIES,
  ALLOWED_CATEGORY_IDS,
  DATA_DIR,
  TICKETS_FILE,
  ticketStore,
  saveTickets
};
