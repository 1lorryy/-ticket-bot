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
const PRIMARY_GUILD_ID = process.env.PRIMARY_GUILD_ID || "1481370041352982670";
const MAX_PANEL_BUTTONS = 5;

function slugifyType(input, fallback = "support") {
  const clean = String(input || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);
  return clean || fallback;
}

function getDefaultPanelButtons(isPrimary = false) {
  return [
    {
      slot: 1,
      id: "support",
      label: "Support",
      emoji: "🛠️",
      style: "Primary",
      description: "Questions, server help, or member reports",
      categoryId: isPrimary ? (TICKET_CATEGORIES?.support || null) : null,
      isClaim: false
    },
    {
      slot: 2,
      id: "claim",
      label: "Claims",
      emoji: "🎁",
      style: "Success",
      description: "Giveaway wins, rewards, or event prizes",
      categoryId: isPrimary ? (TICKET_CATEGORIES?.claim || CLAIM_CATEGORY_ID || null) : null,
      isClaim: true
    },
    {
      slot: 3,
      id: "purchases",
      label: "Purchases",
      emoji: "💳",
      style: "Secondary",
      description: "Orders, store items, or payment help",
      categoryId: isPrimary ? (TICKET_CATEGORIES?.purchases || null) : null,
      isClaim: false
    }
  ];
}

function persistStoreSafely() {
  if (typeof saveTickets === "function") {
    saveTickets();
    return;
  }

  try {
    const dir = path.dirname(TICKETS_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const serialized = JSON.stringify(ticketStore, null, 2);
    const tempFile = `${TICKETS_FILE}.tmp.${process.pid}`; const backupFile = `${TICKETS_FILE}.bak`;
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

function normalizePanelButtons(rawButtons, existingCategories = {}, isPrimary = false) {
  const source =
    Array.isArray(rawButtons) && rawButtons.length > 0
      ? rawButtons
      : getDefaultPanelButtons(isPrimary);

  return source.slice(0, MAX_PANEL_BUTTONS).map((btn, idx) => {
    const slot = Number(btn.slot) >= 1 && Number(btn.slot) <= MAX_PANEL_BUTTONS
      ? Number(btn.slot)
      : idx + 1;
    const id = slugifyType(btn.id || btn.label, `ticket-${slot}`); const fallbackCat = existingCategories?.[id] \vert{}\vert{} null; return { slot, id, label: String(btn.label \vert{}\vert{} `Ticket ${slot}`).slice(0, 40),
      emoji: btn.emoji ? String(btn.emoji).trim().slice(0, 32) : null,
      style: ["Primary", "Secondary", "Success", "Danger"].includes(btn.style)
        ? btn.style
        : "Primary",
      description: String(btn.description || "").slice(0, 120),
      categoryId: btn.categoryId || fallbackCat || null,
      isClaim: Boolean(btn.isClaim || id === "claim")
    };
  });
}

function getDefaultGuildConfig(guildId) {
  const isPrimary = Boolean(PRIMARY_GUILD_ID && guildId === PRIMARY_GUILD_ID);
  const baseCategories = isPrimary
    ? { ...TICKET_CATEGORIES }
    : { support: null, claim: null, purchases: null };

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
    categories: baseCategories,
    panelTitle: null,
    panelDescription: null,
    panelButtons: getDefaultPanelButtons(isPrimary)
  };
}

function getGuildConfig(guildId) {
  if (!guildId) return getDefaultGuildConfig(null);

  if (!ticketStore.guilds || typeof ticketStore.guilds !== "object") {
    ticketStore.guilds = {};
  }

  const isPrimary = Boolean(PRIMARY_GUILD_ID && guildId === PRIMARY_GUILD_ID);

  if (!ticketStore.guilds[guildId]) {
    ticketStore.guilds[guildId] = getDefaultGuildConfig(guildId);
    persistStoreSafely();
  } else {
    const defaults = getDefaultGuildConfig(guildId);
    const existing = ticketStore.guilds[guildId];
    const mergedCategories = {
      ...defaults.categories,
      ...(existing.categories && typeof existing.categories === "object"
        ? existing.categories
        : {})
    };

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
      categories: mergedCategories,
      panelButtons: normalizePanelButtons(existing.panelButtons, mergedCategories, isPrimary)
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
  const isPrimary = Boolean(PRIMARY_GUILD_ID && guildId === PRIMARY_GUILD_ID);

  const nextStaffIds = Array.isArray(patch.staffRoleIds)
    ? Array.from(new Set(patch.staffRoleIds.filter(Boolean)))
    : current.staffRoleIds;

  const nextAdminIds = Array.isArray(patch.adminRoleIds)
    ? Array.from(new Set(patch.adminRoleIds.filter(Boolean)))
    : current.adminRoleIds;

  const nextManagerIds = Array.isArray(patch.managerRoleIds)
    ? Array.from(new Set(patch.managerRoleIds.filter(Boolean)))
    : current.managerRoleIds;

  const nextCategories = {
    ...current.categories,
    ...(patch.categories && typeof patch.categories === "object"
      ? patch.categories
      : {})
  };

  // Keep panelButtons categoryId synced if legacy category subcommand updated categories[type]
  let baseButtons = Array.isArray(patch.panelButtons)
    ? patch.panelButtons
    : current.panelButtons;

  if (patch.categories && typeof patch.categories === "object") {
    baseButtons = baseButtons.map((btn) =>
      patch.categories[btn.id]
        ? { ...btn, categoryId: patch.categories[btn.id] }
        : btn
    );
  }

  ticketStore.guilds[guildId] = {
    ...current,
    ...patch,
    staffRoleIds: nextStaffIds,
    adminRoleIds: nextAdminIds,
    managerRoleIds: nextManagerIds,
    categories: nextCategories,
    panelButtons: normalizePanelButtons(baseButtons, nextCategories, isPrimary)
  };

  persistStoreSafely();
  return ticketStore.guilds[guildId];
}

function upsertGuildPanelButton(guildId, buttonInput) {
  const cfg = getGuildConfig(guildId);
  const slot = Math.min(
    MAX_PANEL_BUTTONS,
    Math.max(1, Number(buttonInput.slot) || cfg.panelButtons.length + 1)
  );
  const id = slugifyType(buttonInput.id || buttonInput.label, `ticket-${slot}`);  const nextButtons = [...(cfg.panelButtons \vert{}\vert{} [])]; const existingIdx = nextButtons.findIndex((b) => b.slot === slot);  const built = { slot, id, label: String(buttonInput.label \vert{}\vert{} `Ticket ${slot}`).trim().slice(0, 40),
    emoji:
      buttonInput.emoji === null || buttonInput.emoji === "none"
        ? null
        : (buttonInput.emoji || nextButtons[existingIdx]?.emoji || "🎫"),
    style: ["Primary", "Secondary", "Success", "Danger"].includes(buttonInput.style)
      ? buttonInput.style
      : (nextButtons[existingIdx]?.style || "Primary"),
    description:
      typeof buttonInput.description === "string"
        ? buttonInput.description.trim().slice(0, 120)
        : (nextButtons[existingIdx]?.description || ""),
    categoryId:
      buttonInput.categoryId !== undefined
        ? buttonInput.categoryId
        : (nextButtons[existingIdx]?.categoryId || cfg.categories?.[id] || null),
    isClaim:
      typeof buttonInput.isClaim === "boolean"
        ? buttonInput.isClaim
        : (nextButtons[existingIdx]?.isClaim ?? id === "claim")
  };

  if (existingIdx >= 0) {
    nextButtons[existingIdx] = built;
  } else {
    nextButtons.push(built);
  }

  nextButtons.sort((a, b) => a.slot - b.slot);

  const catPatch = built.categoryId ? { [built.id]: built.categoryId } : {};
  return setGuildConfig(guildId, {
    categories: catPatch,
    panelButtons: nextButtons
  });
}

function removeGuildPanelButton(guildId, slot) {
  const cfg = getGuildConfig(guildId);
  const targetSlot = Number(slot);
  const filtered = (cfg.panelButtons || []).filter((b) => b.slot !== targetSlot);
  if (filtered.length === 0) {
    throw new Error("You must keep at least 1 button on the ticket panel.");
  }
  const reindexed = filtered.map((b, i) => ({ ...b, slot: i + 1 }));
  return setGuildConfig(guildId, { panelButtons: reindexed });
}

function resetGuildPanelButtons(guildId) {
  const isPrimary = Boolean(PRIMARY_GUILD_ID && guildId === PRIMARY_GUILD_ID);
  return setGuildConfig(guildId, {
    panelTitle: null,
    panelDescription: null,
    panelButtons: getDefaultPanelButtons(isPrimary)
  });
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
  return setGuildConfig(guildId, { adminRoleIds });
}

function resolveCategoryForGuild(guild, type) {
  if (!guild) return null;
  const cfg = getGuildConfig(guild.id);
  const normalized = slugifyType(type, "support");

  const matchedBtn = (cfg.panelButtons || []).find(
    (b) => b.id === normalized || slugifyType(b.label) === normalized
  );
  if (matchedBtn?.categoryId) return matchedBtn.categoryId;

  const isPrimary = Boolean(PRIMARY_GUILD_ID && guild.id === PRIMARY_GUILD_ID);
  const configuredId =
    cfg.categories?.[normalized] ||
    (normalized === "claim" && isPrimary ? CLAIM_CATEGORY_ID : null);

  if (configuredId) return configuredId;

  const nameMap = {
    support: ["support", "tickets", "help", "support tickets"],
    claim: ["claim", "claims", "giveaway claims", "winners", "prize claims"],
    purchases: ["purchases", "purchase", "orders", "store", "shop", "buy"]
  };
  const candidates = nameMap[normalized] || [normalized, matchedBtn?.label?.toLowerCase()].filter(Boolean);
  const matched = guild.channels.cache.find(
    (ch) => ch.type === 4 && candidates.includes(ch.name.toLowerCase().trim())
  );
  return matched ? matched.id : null;
}

module.exports = {
  BOT_NAME,
  TICKETS_FILE,
  PRIMARY_GUILD_ID,
  MAX_PANEL_BUTTONS,
  slugifyType,
  persistStoreSafely,
  getDefaultGuildConfig,
  getGuildConfig,
  getGuildPrefix,
  setGuildPrefix,
  setGuildConfig,
  upsertGuildPanelButton,
  removeGuildPanelButton,
  resetGuildPanelButtons,
  addGuildStaffRole,
  removeGuildStaffRole,
  addGuildAdminRole,
  removeGuildAdminRole,
  resolveCategoryForGuild
};
