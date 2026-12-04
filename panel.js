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

function resolveGuildPanelSettings(guild) {
  const cfg = guild ? getGuildConfig(guild.id) : null;
  const prefix = cfg?.prefix || PREFIX || "?";
  const pingRoleId = cfg?.pingRoleId || TICKET_PING_ROLE_ID || null;
  const hosterRoleId = cfg?.hosterRoleId || HOSTER_ROLE_ID || null;
  const claimCategoryId =
    cfg?.categories?.claim ||
    (guild ? resolveCategoryForGuild(guild, "claim") : null) ||
    CLAIM_CATEGORY_ID ||
    null;

  const staffRoleIds = new Set(
    [
      cfg?.staffRoleId,
      ...(Array.isArray(cfg?.staffRoleIds) ? cfg.staffRoleIds : []),
      ...(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []),
      ...(Array.isArray(cfg?.managerRoleIds) ? cfg.managerRoleIds : []),
      STAFF_ROLE_ID,
      ...(Array.isArray(STAFF_ROLE_IDS) ? STAFF_ROLE_IDS : [])
    ].filter(Boolean)
  );

  return {
    cfg,
    prefix,
    pingRoleId,
    hosterRoleId,
    claimCategoryId,
    staffRoleIds: [...staffRoleIds]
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

  const panelRow = new ActionRowBuilder().addComponents(
    buttons.map((btn) => {
      // Keep legacy customIds for default 3 types so existing handlers work seamlessly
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
    })
  );

  return { embeds: [panelEmbed], components: [panelRow] };
}

function resolveButtonConfig(cfg, typeOrCustomId) {
  const raw = String(typeOrCustomId || "support").trim();
  const buttons = Array.isArray(cfg?.panelButtons) ? cfg.panelButtons : [];

  // Match dynamic button IDs like tkt_open_btn_4_billing or btn_4_billing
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

async function createTicketChannel({ guild, user, type }) {
  if (!guild || !user) return null;

  const {
    cfg,
    prefix,
    pingRoleId,
    hosterRoleId,
    claimCategoryId,
    staffRoleIds
  } = resolveGuildPanelSettings(guild);

  const btnCfg = resolveButtonConfig(cfg, type);
  const normalizedType = btnCfg.id || "support";
  const displayLabel = btnCfg.label || normalizedType;

  const categoryId =
    btnCfg.categoryId ||
    resolveCategoryForGuild(guild, normalizedType) ||
    cfg?.categories?.[normalizedType] ||
    TICKET_CATEGORIES?.[normalizedType] ||
    null;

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
      deny: [PermissionFlagsBits.ViewChannel]
    },
    {
      id: user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks
      ]
    }
  ];

  const grantedRoleIds = new Set();

  if (pingRoleId) {
    grantedRoleIds.add(pingRoleId);
    permissionOverwrites.push({
      id: pingRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages
      ]
    });
  }

  for (const roleId of staffRoleIds) {
    if (!roleId || grantedRoleIds.has(roleId)) continue;
    grantedRoleIds.add(roleId);
    permissionOverwrites.push({
      id: roleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory
      ]
    });
  }

  // Only grant Hoster role visibility/access on Claim tickets
  const isClaimType =
    Boolean(btnCfg.isClaim) ||
    normalizedType === "claim" ||
    (claimCategoryId && categoryId === claimCategoryId);

  if (isClaimType && hosterRoleId && !grantedRoleIds.has(hosterRoleId)) {
    grantedRoleIds.add(hosterRoleId);
    permissionOverwrites.push({
      id: hosterRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory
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
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Ticket System` })
    .setTimestamp();

  const closeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tkt_close_reason")
      .setLabel("Close With Reason")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Danger)
  );

  const pingContent = pingRoleId ? `${user} <@&${pingRoleId}>` : `${user}`;
  const allowedRoles = pingRoleId ? [pingRoleId] : [];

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
