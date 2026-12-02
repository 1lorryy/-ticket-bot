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
  getGuildConfig,
  resolveCategoryForGuild,
  persistStoreSafely
} = require("./guildConfig");
const { buildClaimRow } = require("./claims");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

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
  const { prefix } = resolveGuildPanelSettings(guild);

  const panelEmbed = new EmbedBuilder()
    .setTitle(`🎫 ${ACTIVE_BOT_NAME} — Ticket Center`)
    .setColor(0x0093d5)
    .setDescription(
      "Select a category below to open a private ticket with our team.\n\n" +
        "🛠️ **Support** — Questions, server help, or member reports\n" +
        "🎁 **Claims** — Giveaway wins, rewards, or event prizes\n" +
        "💳 **Purchases** — Orders, store items, or payment help\n\n" +
        `*Please provide clear details once opened and avoid duplicate tickets. Prefix: \`${prefix}\`*`
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Ticket System` });

  const panelRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tkt_open_support")
      .setLabel("Support")
      .setEmoji("🛠️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("tkt_open_claim")
      .setLabel("Claims")
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("tkt_open_purchases")
      .setLabel("Purchases")
      .setEmoji("💳")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [panelEmbed], components: [panelRow] };
}

async function createTicketChannel({ guild, user, type }) {
  if (!guild || !user) return null;

  const normalizedType = ["support", "claim", "purchases"].includes(type) ? type : "support";
  const {
    cfg,
    prefix,
    pingRoleId,
    hosterRoleId,
    claimCategoryId,
    staffRoleIds
  } = resolveGuildPanelSettings(guild);

  const categoryId =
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
  const channelName = `${normalizedType}-${cleanUser}-${ticketNum}`;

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
    topic: `Ticket #${ticketNum} | Type: ${normalizedType.toUpperCase()} | Opener: ${user.id}`,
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
    type: normalizedType,
    categoryId: categoryId || null,
    ticketNumber: ticketNum,
    createdAt: Date.now()
  };
  saveTickets();
  persistStoreSafely();

  const welcomeEmbed = new EmbedBuilder()
    .setTitle(
      `🎫 ${normalizedType.charAt(0).toUpperCase() + normalizedType.slice(1)} Ticket #${ticketNum}`
    )
    .setColor(0x23a559)
    .setDescription(
      `Thank you for contacting **${normalizedType}**.\n` +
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
