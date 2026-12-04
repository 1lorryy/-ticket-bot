const fs = require("fs");
const path = require("path");
const {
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
  TICKETS_FILE: CONFIG_TICKETS_FILE,
  ticketStore,
  saveTickets
} = require("./config");

const TICKETS_FILE = process.env.TICKET_DATA_FILE
  ? path.resolve(process.env.TICKET_DATA_FILE)
  : CONFIG_TICKETS_FILE || path.join(__dirname, "tickets-data.json");

const BOT_NAME = process.env.BOT_NAME || "World Health Organisation";

// Optional seed only for your primary server if not yet saved in JSON
const PRIMARY_GUILD_ID = process.env.PRIMARY_GUILD_ID || "1481370041352982670";

function persistStoreSafely() {
  if (typeof saveTickets === "function") {
    saveTickets();
    return;
  }

  try {
    const dir = path.dirname(TICKETS_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const serialized = JSON.stringify(ticketStore, null, 2);
    const tempFile = `${TICKETS_FILE}.tmp.${process.pid}`;
    const backupFile = `${TICKETS_FILE}.bak`;
    fs.writeFileSync(tempFile, serialized, "utf8");
    fs.renameSync(tempFile, TICKETS_FILE);
    try {
      fs.writeFileSync(backupFile, serialized, "utf8");
    } catch (_) {
      // Non-fatal
    }
  } catch (err) {
    console.error("❌ Failed to safely save ticketStore:", err);
  }
}

function getDefaultGuildConfig(guildId) {
  const isPrimary = Boolean(PRIMARY_GUILD_ID && guildId === PRIMARY_GUILD_ID);
  return {
    prefix: PREFIX || "?",
    logsChannelId: isPrimary ? TICKET_LOGS_CHANNEL_ID : null,
    vouchLogChannelId: isPrimary ? TICKET_LOGS_CHANNEL_ID : null,
    modLogChannelId: isPrimary ? TICKET_LOGS_CHANNEL_ID : null,
    pingRoleId: isPrimary ? TICKET_PING_ROLE_ID : null,
    staffRoleId: isPrimary ? STAFF_ROLE_ID : null,
    staffRoleIds: isPrimary ? [...STAFF_ROLE_IDS] : [],
    adminRoleIds: [],
    managerRoleIds: isPrimary ? [...TICKET_MANAGER_ROLE_IDS] : [],
    hosterRoleId: isPrimary ? HOSTER_ROLE_ID : null,
    vouchRoleId: null,
    vouchChannelId: isPrimary ? VOUCH_CHANNEL_ID : null,
    vouchCount: isPrimary
      ? (typeof ticketStore.vouchCount === "number" ? ticketStore.vouchCount : 0)
      : 0,
    lastRenamedVouchCount: isPrimary
      ? (typeof ticketStore.lastRenamedVouchCount === "number"
          ? ticketStore.lastRenamedVouchCount
          : 0)
      : 0,
    categories: isPrimary
      ? { ...TICKET_CATEGORIES }
      : { support: null, claim: null, purchases: null }
  };
}

function getGuildConfig(guildId) {
  if (!guildId) return getDefaultGuildConfig(null);

  if (!ticketStore.guilds || typeof ticketStore.guilds !== "object") {
    ticketStore.guilds = {};
  }

  if (!ticketStore.guilds[guildId]) {
    ticketStore.guilds[guildId] = getDefaultGuildConfig(guildId);
    persistStoreSafely();
  } else {
    const defaults = getDefaultGuildConfig(guildId);
    const existing = ticketStore.guilds[guildId];
    ticketStore.guilds[guildId] = {
      ...defaults,
      ...existing,
      prefix:
        typeof existing.prefix === "string" && existing.prefix.trim().length > 0
          ? existing.prefix.trim()
          : defaults.prefix,
      staffRoleIds: Array.isArray(existing.staffRoleIds)
        ? existing.staffRoleIds
        : defaults.staffRoleIds,
      adminRoleIds: Array.isArray(existing.adminRoleIds)
        ? existing.adminRoleIds
        : defaults.adminRoleIds,
      managerRoleIds: Array.isArray(existing.managerRoleIds)
        ? existing.managerRoleIds
        : defaults.managerRoleIds,
      vouchCount:
        typeof existing.vouchCount === "number" && Number.isFinite(existing.vouchCount)
          ? existing.vouchCount
          : defaults.vouchCount,
      lastRenamedVouchCount:
        typeof existing.lastRenamedVouchCount === "number" &&
        Number.isFinite(existing.lastRenamedVouchCount)
          ? existing.lastRenamedVouchCount
          : defaults.lastRenamedVouchCount,
      categories: {
        ...defaults.categories,
        ...(existing.categories && typeof existing.categories === "object"
          ? existing.categories
          : {})
      }
    };
  }

  return ticketStore.guilds[guildId];
}

function getGuildPrefix(guildId) {
  return getGuildConfig(guildId).prefix || PREFIX || "?";
}

function setGuildPrefix(guildId, newPrefix) {
  const cleaned = String(newPrefix || "").trim();
  if (!cleaned || cleaned.length > 6) {
    throw new Error("Prefix must be between 1 and 6 non-space characters.");
  }
  return setGuildConfig(guildId, { prefix: cleaned });
}

function setGuildConfig(guildId, patch = {}) {
  const current = getGuildConfig(guildId);
  const nextStaffIds = Array.isArray(patch.staffRoleIds)
    ? Array.from(new Set(patch.staffRoleIds.filter(Boolean)))
    : current.staffRoleIds;

  const nextAdminIds = Array.isArray(patch.adminRoleIds)
    ? Array.from(new Set(patch.adminRoleIds.filter(Boolean)))
    : current.adminRoleIds;

  const nextManagerIds = Array.isArray(patch.managerRoleIds)
    ? Array.from(new Set(patch.managerRoleIds.filter(Boolean)))
    : current.managerRoleIds;

  ticketStore.guilds[guildId] = {
    ...current,
    ...patch,
    staffRoleIds: nextStaffIds,
    adminRoleIds: nextAdminIds,
    managerRoleIds: nextManagerIds,
    categories: {
      ...current.categories,
      ...(patch.categories && typeof patch.categories === "object"
        ? patch.categories
        : {})
    }
  };

  persistStoreSafely();
  return ticketStore.guilds[guildId];
}

function addGuildStaffRole(guildId, roleId) {
  if (!roleId) return getGuildConfig(guildId);
  const cfg = getGuildConfig(guildId);
  const staffSet = new Set([...(cfg.staffRoleIds || []), roleId]);
  const managerSet = new Set([...(cfg.managerRoleIds || []), roleId]);

  return setGuildConfig(guildId, {
    staffRoleId: cfg.staffRoleId || roleId,
    staffRoleIds: [...staffSet],
    managerRoleIds: [...managerSet]
  });
}

function removeGuildStaffRole(guildId, roleId) {
  const cfg = getGuildConfig(guildId);
  const staffRoleIds = (cfg.staffRoleIds || []).filter((id) => id !== roleId);
  const managerRoleIds = (cfg.managerRoleIds || []).filter((id) => id !== roleId);
  const nextStaffRoleId =
    cfg.staffRoleId === roleId ? (staffRoleIds[0] || null) : cfg.staffRoleId;

  return setGuildConfig(guildId, {
    staffRoleId: nextStaffRoleId,
    staffRoleIds,
    managerRoleIds
  });
}

function addGuildAdminRole(guildId, roleId) {
  if (!roleId) return getGuildConfig(guildId);
  const cfg = getGuildConfig(guildId);
  const adminSet = new Set([...(cfg.adminRoleIds || []), roleId]);
  const staffSet = new Set([...(cfg.staffRoleIds || []), roleId]);
  const managerSet = new Set([...(cfg.managerRoleIds || []), roleId]);

  return setGuildConfig(guildId, {
    staffRoleId: cfg.staffRoleId || roleId,
    adminRoleIds: [...adminSet],
    staffRoleIds: [...staffSet],
    managerRoleIds: [...managerSet]
  });
}

function removeGuildAdminRole(guildId, roleId) {
  const cfg = getGuildConfig(guildId);
  const adminRoleIds = (cfg.adminRoleIds || []).filter((id) => id !== roleId);

  return setGuildConfig(guildId, {
    adminRoleIds
  });
}

function resolveCategoryForGuild(guild, type) {
  if (!guild) return null;
  const cfg = getGuildConfig(guild.id);

  // Only allow the global CLAIM_CATEGORY_ID fallback in the primary server
  const isPrimary = Boolean(PRIMARY_GUILD_ID && guild.id === PRIMARY_GUILD_ID);
  const configuredId =
    cfg.categories?.[type] ||
    (type === "claim" && isPrimary ? CLAIM_CATEGORY_ID : null);

  if (configuredId) return configuredId;

  // Smart per-guild category lookup by name inside this specific server
  const nameMap = {
    support: ["support", "tickets", "help", "support tickets"],
    claim: ["claim", "claims", "giveaway claims", "winners", "prize claims"],
    purchases: ["purchases", "purchase", "orders", "store", "shop", "buy"]
  };
  const candidates = nameMap[type] || [type];
  const matched = guild.channels.cache.find(
    (ch) => ch.type === 4 && candidates.includes(ch.name.toLowerCase().trim())
  );
  return matched ? matched.id : null;
}

module.exports = {
  BOT_NAME,
  TICKETS_FILE,
  PRIMARY_GUILD_ID,
  persistStoreSafely,
  getDefaultGuildConfig,
  getGuildConfig,
  getGuildPrefix,
  setGuildPrefix,
  setGuildConfig,
  addGuildStaffRole,
  removeGuildStaffRole,
  addGuildAdminRole,
  removeGuildAdminRole,
  resolveCategoryForGuild
};
