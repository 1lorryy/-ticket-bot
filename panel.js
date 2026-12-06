const {
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require("discord.js");
const {
  BOT_NAME,
  PREFIX,
  TICKET_PING_ROLE_ID,
  STAFF_ROLE_ID,
  STAFF_ROLE_IDS,
  HOSTER_ROLE_ID,
  CLAIM_CATEGORY_ID,
  TICKET_CATEGORIES,
  ticketStore,
  saveTickets
} = require("./config");
const {
  slugifyType,
  PRIMARY_GUILD_ID,
  getGuildConfig,
  resolveCategoryForGuild,
  persistStoreSafely
} = require("./guildConfig");
const { buildClaimRow } = require("./claims");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

const STYLE_MAP = {
  Primary: ButtonStyle.Primary,
  Secondary: ButtonStyle.Secondary,
  Success: ButtonStyle.Success,
  Danger: ButtonStyle.Danger
};

function isPrimaryGuild(guild) {
  return Boolean(guild && PRIMARY_GUILD_ID && guild.id === PRIMARY_GUILD_ID);
}

function resolveGuildPanelSettings(guild) {
  const cfg = guild ? getGuildConfig(guild.id) : null;
  const isPrimary = isPrimaryGuild(guild);
  const prefix = cfg?.prefix || PREFIX || "?";

  // Only fall back to hardcoded defaults inside the primary guild so other servers
  // never inherit role/category IDs that do not exist in their guild.
  const pingRoleId =
    cfg?.pingRoleId ||
    process.env.TICKET_PING_ROLE_ID ||
    (isPrimary ? TICKET_PING_ROLE_ID : null) ||
    null;

  const hosterRoleId =
    cfg?.hosterRoleId ||
    process.env.HOSTER_ROLE_ID ||
    (isPrimary ? HOSTER_ROLE_ID : null) ||
    null;

  const claimCategoryId =
    cfg?.categories?.claim ||
    (guild ? resolveCategoryForGuild(guild, "claim") : null) ||
    process.env.CLAIM_CATEGORY_ID ||
    (isPrimary ? CLAIM_CATEGORY_ID : null) ||
    null;

  const rawStaffCandidates = [
    cfg?.staffRoleId,
    ...(Array.isArray(cfg?.staffRoleIds) ? cfg.staffRoleIds : []),
    ...(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []),
    ...(Array.isArray(cfg?.managerRoleIds) ? cfg.managerRoleIds : [])
  ];

  if (process.env.STAFF_ROLE_ID) rawStaffCandidates.push(process.env.STAFF_ROLE_ID);
  if (isPrimary) {
    if (STAFF_ROLE_ID) rawStaffCandidates.push(STAFF_ROLE_ID);
    if (Array.isArray(STAFF_ROLE_IDS)) rawStaffCandidates.push(...STAFF_ROLE_IDS);
  }

  const staffRoleIds = Array.from(
    new Set(
      rawStaffCandidates
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter((id) => /^\d{17,20}$/.test(id))
    )
  );

  return {
    cfg,
    isPrimary,
    prefix,
    pingRoleId: /^\d{17,20}$/.test(String(pingRoleId || "")) ? String(pingRoleId) : null,
    hosterRoleId: /^\d{17,20}$/.test(String(hosterRoleId || "")) ? String(hosterRoleId) : null,
    claimCategoryId: /^\d{17,20}$/.test(String(claimCategoryId || ""))
      ? String(claimCategoryId)
      : null,
    staffRoleIds
  };
}

function buildTicketPanelPayload(guild = null) {
  const { cfg, prefix } = resolveGuildPanelSettings(guild);
  const buttons =
    Array.isArray(cfg?.panelButtons) && cfg.panelButtons.length > 0
      ? cfg.panelButtons.slice(0, 5)
      : [
          {
            slot: 1,
            id: "support",
            label: "Support",
            emoji: "🛠️",
            style: "Primary",
            description: "Questions, server help, or member reports"
          },
          {
            slot: 2,
            id: "claim",
            label: "Claims",
            emoji: "🎁",
            style: "Success",
            description: "Giveaway wins, rewards, or event prizes"
          },
          {
            slot: 3,
            id: "purchases",
            label: "Purchases",
            emoji: "💳",
            style: "Secondary",
            description: "Orders, store items, or payment help"
          }
        ];

  const categoryLines = buttons
    .map((btn) => {
      const icon = btn.emoji ? `${btn.emoji} ` : "• ";
      const desc = btn.description ? ` — ${btn.description}` : "";
      return `${icon}**${btn.label}**${desc}`;
    })
    .join("\n");

  const title = cfg?.panelTitle || `🎫 ${ACTIVE_BOT_NAME} — Ticket Center`;
  const intro =
    cfg?.panelDescription ||
    "Select a category below to open a private ticket with our team.";

  const panelEmbed = new EmbedBuilder()
    .setTitle(title)
    .setColor(0x0093d5)
    .setDescription(
      `${intro}\n\n` +
        `${categoryLines}\n\n` +
        `*Please provide clear details once opened and avoid duplicate tickets. Prefix: \`${prefix}\`*`
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Ticket System` });

  const buttonComponents = buttons.map((btn) => {
    const customId = ["support", "claim", "purchases"].includes(btn.id)
      ? `tkt_open_${btn.id}`
      : `tkt_open_btn_${btn.slot}_${btn.id}`;

    const builder = new ButtonBuilder()
      .setCustomId(customId)
      .setLabel(btn.label)
      .setStyle(STYLE_MAP[btn.style] || ButtonStyle.Primary);

    if (btn.emoji) {
      builder.setEmoji(btn.emoji);
    }
    return builder;
  });

  const components = [];
  for (let i = 0; i < buttonComponents.length; i += 5) {
    components.push(new ActionRowBuilder().addComponents(buttonComponents.slice(i, i + 5)));
  }

  return { embeds: [panelEmbed], components };
}

function resolveButtonConfig(cfg, typeOrCustomId) {
  const raw = String(typeOrCustomId || "support").trim();
  const buttons = Array.isArray(cfg?.panelButtons) ? cfg.panelButtons : [];

  const slotMatch = raw.match(/btn_(\d+)(?:_([a-z0-9-]+))?/i);
  if (slotMatch) {
    const slot = Number(slotMatch[1]);
    const bySlot = buttons.find((b) => b.slot === slot);
    if (bySlot) return bySlot;
  }

  const cleanedType = slugifyType(raw.replace(/^tkt_open_/i, ""), "support");
  const byId = buttons.find(
    (b) => b.id === cleanedType || slugifyType(b.label) === cleanedType
  );
  if (byId) return byId;

  return {
    slot: 1,
    id: cleanedType,
    label: cleanedType.charAt(0).toUpperCase() + cleanedType.slice(1),
    emoji: "🎫",
    style: "Primary",
    categoryId: cfg?.categories?.[cleanedType] || null,
    isClaim: cleanedType === "claim"
  };
}

async function resolveValidRoleId(guild, roleId) {
  if (!guild || !roleId) return null;
  const id = String(roleId).trim();
  if (!/^\d{17,20}$/.test(id)) return null;
  if (guild.roles.cache.has(id)) return id;
  const fetched = await guild.roles.fetch(id).catch(() => null);
  return fetched ? fetched.id : null;
}

async function resolveValidCategoryId(guild, categoryId) {
  if (!guild || !categoryId) return null;
  const id = String(categoryId).trim();
  if (!/^\d{17,20}$/.test(id)) return null;
  const cached = guild.channels.cache.get(id);
  if (cached && cached.type === ChannelType.GuildCategory) return cached.id;
  const fetched = await guild.channels.fetch(id).catch(() => null);
  return fetched && fetched.type === ChannelType.GuildCategory ? fetched.id : null;
}

async function createTicketChannel({ guild, user, type }) {
  if (!guild || !user) return null;

  await guild.members.fetch(user.id).catch(() => null);

  const {
    cfg,
    isPrimary,
    prefix,
    pingRoleId,
    hosterRoleId,
    claimCategoryId,
    staffRoleIds
  } = resolveGuildPanelSettings(guild);

  const btnCfg = resolveButtonConfig(cfg, type);
  const normalizedType = btnCfg.id || "support";
  const displayLabel = btnCfg.label || normalizedType;

  const rawCategoryId =
    btnCfg.categoryId ||
    resolveCategoryForGuild(guild, normalizedType) ||
    cfg?.categories?.[normalizedType] ||
    (isPrimary ? TICKET_CATEGORIES?.[normalizedType] : null) ||
    null;

  const categoryId = await resolveValidCategoryId(guild, rawCategoryId);

  if (!ticketStore.tickets || typeof ticketStore.tickets !== "object") {
    ticketStore.tickets = {};
  }

  ticketStore.counter = (typeof ticketStore.counter === "number" ? ticketStore.counter : 0) + 1;
  const ticketNum = String(ticketStore.counter).padStart(4, "0");
  const cleanUser =
    user.username.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "user";
  const channelPrefix = slugifyType(normalizedType, "ticket").slice(0, 16);
  const channelName = `${channelPrefix}-${cleanUser}-${ticketNum}`;

  const permissionOverwrites = [
    {
      id: guild.id,
      deny: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.CreatePrivateThreads,
        PermissionFlagsBits.SendMessagesInThreads
      ]
    },
    {
      id: user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks
      ],
      deny: [
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.CreatePrivateThreads
      ]
    }
  ];

  const grantedRoleIds = new Set();

  const validPingRoleId = await resolveValidRoleId(guild, pingRoleId);
  if (validPingRoleId && !grantedRoleIds.has(validPingRoleId)) {
    grantedRoleIds.add(validPingRoleId);
    permissionOverwrites.push({
      id: validPingRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages
      ],
      deny: [
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.CreatePrivateThreads
      ]
    });
  }

  for (const roleId of staffRoleIds) {
    const validRoleId = await resolveValidRoleId(guild, roleId);
    if (!validRoleId || grantedRoleIds.has(validRoleId)) continue;
    grantedRoleIds.add(validRoleId);
    permissionOverwrites.push({
      id: validRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory
      ],
      deny: [
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.CreatePrivateThreads
      ]
    });
  }

  const isClaimType =
    Boolean(btnCfg.isClaim) ||
    normalizedType === "claim" ||
    (claimCategoryId && categoryId === claimCategoryId);

  const validHosterRoleId = await resolveValidRoleId(guild, hosterRoleId);
  if (isClaimType && validHosterRoleId && !grantedRoleIds.has(validHosterRoleId)) {
    grantedRoleIds.add(validHosterRoleId);
    permissionOverwrites.push({
      id: validHosterRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory
      ],
      deny: [
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.CreatePrivateThreads
      ]
    });
  }

  const createOptions = {
    name: channelName,
    type: ChannelType.GuildText,
    topic: `Ticket #${ticketNum} | Type: ${isClaimType ? "CLAIM" : normalizedType.toUpperCase()} | Opener: ${user.id}`,
    permissionOverwrites
  };
  if (categoryId) {
    createOptions.parent = categoryId;
  }

  const ticketChannel = await guild.channels.create(createOptions);

  ticketStore.tickets[ticketChannel.id] = {
    channelId: ticketChannel.id,
    guildId: guild.id,
    openerId: user.id,
    openerTag: user.username || user.tag,
    claimedById: null,
    claimedByTag: null,
    addedUserIds: [],
    type: isClaimType ? "claim" : normalizedType,
    panelButtonId: normalizedType,
    panelButtonLabel: displayLabel,
    categoryId: categoryId || null,
    ticketNumber: ticketNum,
    createdAt: Date.now()
  };
  saveTickets();
  persistStoreSafely();

  const welcomeEmbed = new EmbedBuilder()
    .setTitle(`🎫 ${displayLabel} Ticket #${ticketNum}`)
    .setColor(0x23a559)
    .setDescription(
      `Thank you for contacting **${displayLabel}**.\n` +
        `In the meantime, please share all relevant details so our team can assist you.\n\n` +
        `Staff can close this ticket anytime with \`${prefix}close [reason]\`, \`/close\`, or the buttons below.`
    )
    .addFields(
      { name: "🙋 Claimed By", value: "*Unclaimed*", inline: true },
      { name: "🔒 Chat Mode", value: "All Ticket Staff", inline: true }
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Ticket System` })
    .setTimestamp();

  const closeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tkt_close_reason")
      .setLabel("Close With Reason")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Danger)
  );

  const pingContent = validPingRoleId ? `${user} <@&${validPingRoleId}>` : `${user}`;
  const allowedRoles = validPingRoleId ? [validPingRoleId] : [];

  await ticketChannel.send({
    content: pingContent,
    embeds: [welcomeEmbed],
    components: [closeRow],
    allowedMentions: {
      users: [user.id],
      roles: allowedRoles
    }
  });

  await ticketChannel.send({
    components: [buildClaimRow(null)]
  });

  return ticketChannel;
}

module.exports = {
  buildTicketPanelPayload,
  createTicketChannel
};
