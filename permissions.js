const { PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const {
  BOT_NAME,
  STAFF_ROLE_ID,
  STAFF_ROLE_IDS,
  TICKET_PING_ROLE_ID,
  TICKET_MANAGER_ROLE_IDS,
  ALLOWED_CATEGORY_IDS,
  HOSTER_ROLE_ID,
  CLAIM_CATEGORY_ID,
  ticketStore,
  saveTickets
} = require("./config");
const {
  PRIMARY_GUILD_ID,
  getGuildConfig,
  resolveCategoryForGuild,
  persistStoreSafely
} = require("./guildConfig");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

function isPrimaryGuildId(guildId) {
  return Boolean(guildId && PRIMARY_GUILD_ID && String(guildId) === String(PRIMARY_GUILD_ID));
}

function hasAdminOrManagePerms(member) {
  if (!member?.permissions) return false;
  return (
    member.guild?.ownerId === member.id ||
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    member.permissions.has(PermissionFlagsBits.ManageChannels)
  );
}

function getGuildRoleSets(guildId) {
  const cfg = guildId ? getGuildConfig(guildId) : null;
  const isPrimary = isPrimaryGuildId(guildId);

  const staffRoleIds = new Set(
    [
      cfg?.staffRoleId,
      ...(Array.isArray(cfg?.staffRoleIds) ? cfg.staffRoleIds : []),
      ...(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []),
      ...(isPrimary && STAFF_ROLE_ID ? [STAFF_ROLE_ID] : []),
      ...(isPrimary && Array.isArray(STAFF_ROLE_IDS) ? STAFF_ROLE_IDS : [])
    ]
      .map((id) => (typeof id === "string" ? id.trim() : ""))
      .filter((id) => /^\d{17,20}$/.test(id))
  );

  const managerRoleIds = new Set(
    [
      ...staffRoleIds,
      cfg?.pingRoleId,
      ...(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []),
      ...(Array.isArray(cfg?.managerRoleIds) ? cfg.managerRoleIds : []),
      ...(isPrimary && TICKET_PING_ROLE_ID ? [TICKET_PING_ROLE_ID] : []),
      ...(isPrimary && Array.isArray(TICKET_MANAGER_ROLE_IDS)
        ? TICKET_MANAGER_ROLE_IDS
        : [])
    ]
      .map((id) => (typeof id === "string" ? id.trim() : ""))
      .filter((id) => /^\d{17,20}$/.test(id))
  );

  const rawHosterId =
    cfg?.hosterRoleId || (isPrimary ? HOSTER_ROLE_ID : null) || null;
  const hosterRoleId =
    rawHosterId && /^\d{17,20}$/.test(String(rawHosterId).trim())
      ? String(rawHosterId).trim()
      : null;

  return {
    cfg,
    staffRoleIds: [...staffRoleIds],
    managerRoleIds: [...managerRoleIds],
    hosterRoleId
  };
}

function getGuildAllowedCategoryIds(guild) {
  if (!guild) return isPrimaryGuildId(null) ? ALLOWED_CATEGORY_IDS || [] : [];
  const cfg = getGuildConfig(guild.id);
  const isPrimary = isPrimaryGuildId(guild.id);

  const resolved = [
    cfg?.categories?.support,
    cfg?.categories?.claim,
    cfg?.categories?.purchases,
    resolveCategoryForGuild(guild, "support"),
    resolveCategoryForGuild(guild, "claim"),
    resolveCategoryForGuild(guild, "purchases"),
    ...(isPrimary && Array.isArray(ALLOWED_CATEGORY_IDS) ? ALLOWED_CATEGORY_IDS : [])
  ]
    .map((id) => (typeof id === "string" ? id.trim() : ""))
    .filter((id) => /^\d{17,20}$/.test(id));

  return Array.from(new Set(resolved));
}

function getGuildClaimCategoryId(guild) {
  if (!guild) return null;
  const cfg = getGuildConfig(guild.id);
  const isPrimary = isPrimaryGuildId(guild.id);
  const candidate =
    cfg?.categories?.claim ||
    resolveCategoryForGuild(guild, "claim") ||
    (isPrimary ? CLAIM_CATEGORY_ID : null) ||
    null;

  return candidate && /^\d{17,20}$/.test(String(candidate).trim())
    ? String(candidate).trim()
    : null;
}

function isTicketChannel(channel) {
  if (!channel) return false;
  if (ticketStore.tickets?.[channel.id]) return true;

  const allowedCategories = getGuildAllowedCategoryIds(channel.guild);
  if (channel.parentId && allowedCategories.includes(channel.parentId)) return true;

  if (typeof channel.topic === "string" && /Ticket #\d+/i.test(channel.topic)) return true;
  if (typeof channel.name === "string" && /^(support|claim|purchases)-/i.test(channel.name)) {
    return true;
  }
  return false;
}

function isClaimCategoryTicket(channel) {
  if (!channel) return false;
  const claimCategoryId = getGuildClaimCategoryId(channel.guild);
  if (claimCategoryId && channel.parentId === claimCategoryId) return true;

  const saved = ticketStore.tickets?.[channel.id];
  if (
    saved?.type === "claim" ||
    saved?.category === "claim" ||
    (claimCategoryId && saved?.categoryId === claimCategoryId)
  ) {
    return true;
  }
  return false;
}

function isHosterForClaimTicket(member, channel) {
  if (!member || !channel) return false;
  const { hosterRoleId } = getGuildRoleSets(channel.guild?.id);
  if (!hosterRoleId) return false;
  if (!member.roles?.cache?.has(hosterRoleId)) return false;
  return isClaimCategoryTicket(channel);
}

function isTicketStaff(member, channel = null) {
  if (!member) return false;
  if (hasAdminOrManagePerms(member)) return true;

  const guildId = channel?.guild?.id || member.guild?.id;
  const { staffRoleIds } = getGuildRoleSets(guildId);

  if (member.roles?.cache) {
    if (staffRoleIds.some((roleId) => member.roles.cache.has(roleId))) {
      return true;
    }
    if (channel && isHosterForClaimTicket(member, channel)) {
      return true;
    }
  }
  return false;
}

function canManageTicketMembers(member, channel = null) {
  if (!member) return false;
  if (hasAdminOrManagePerms(member)) return true;

  const guildId = channel?.guild?.id || member.guild?.id;
  const { managerRoleIds } = getGuildRoleSets(guildId);

  if (member.roles?.cache) {
    if (managerRoleIds.some((roleId) => member.roles.cache.has(roleId))) {
      return true;
    }
    if (channel && isHosterForClaimTicket(member, channel)) {
      return true;
    }
  }
  return false;
}

function resolveOpenerId(channel) {
  if (!channel) return null;
  const saved = ticketStore.tickets?.[channel.id];
  if (saved?.openerId) return saved.openerId;

  const topicMatch = channel.topic?.match(/Opener:\s*(\d{17,20})/i);
  if (topicMatch) return topicMatch[1];

  for (const [id, overwrite] of channel.permissionOverwrites?.cache || []) {
    if (
      overwrite.type === 1 &&
      id !== channel.client?.user?.id &&
      overwrite.allow.has(PermissionFlagsBits.ViewChannel)
    ) {
      return id;
    }
  }
  return null;
}

async function addUserToTicket({ channel, guild, targetUser, addedBy }) {
  const targetGuild = guild || channel?.guild;
  if (!channel || !targetGuild || !targetUser) {
    return { ok: false, error: "❌ Missing ticket channel or target user." };
  }

  await targetGuild.members.fetch(targetUser.id).catch(() => null);

  await channel.permissionOverwrites.edit(targetUser.id, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
    AttachFiles: true,
    EmbedLinks: true,
    CreatePublicThreads: false,
    CreatePrivateThreads: false,
    SendMessagesInThreads: true
  });

  if (ticketStore.tickets?.[channel.id]) {
    const entry = ticketStore.tickets[channel.id];
    entry.guildId = targetGuild.id;
    if (!Array.isArray(entry.addedUserIds)) entry.addedUserIds = [];
    if (!entry.addedUserIds.includes(targetUser.id)) {
      entry.addedUserIds.push(targetUser.id);
      saveTickets();
      persistStoreSafely();
    }
  }

  const cfg = getGuildConfig(targetGuild.id);
  const logChannelId = cfg?.logsChannelId || cfg?.modLogChannelId;
  if (logChannelId) {
    const logChannel =
      targetGuild.channels.cache.get(logChannelId) ||
      (await targetGuild.channels.fetch(logChannelId).catch(() => null));
    if (logChannel && logChannel.isTextBased()) {
      const embed = new EmbedBuilder()
        .setTitle("➕ Member Added to Ticket")
        .setColor(0x0093d5)
        .addFields(
          { name: "Channel", value: `${channel} (\`${channel.name}\`)`, inline: true },
          { name: "Added User", value: `${targetUser} (\`${targetUser.id}\`)`, inline: true },
          {
            name: "Added By",
            value: addedBy ? `${addedBy} (\`${addedBy.id}\`)` : "Staff",
            inline: true
          }
        )
        .setFooter({ text: `${ACTIVE_BOT_NAME} • Audit Log` })
        .setTimestamp();
      await logChannel.send({ embeds: [embed] }).catch(() => null);
    }
  }

  return { ok: true, addedBy };
}

module.exports = {
  isTicketChannel,
  isClaimCategoryTicket,
  isHosterForClaimTicket,
  isTicketStaff,
  canManageTicketMembers,
  resolveOpenerId,
  addUserToTicket
};
