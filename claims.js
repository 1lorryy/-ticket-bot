const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits
} = require("discord.js");
const { VOUCH_CHANNEL_ID, ticketStore, saveTickets } = require("./config");
const { resolveOpenerId } = require("./permissions");

let guildConfig = null;
try {
  guildConfig = require("./guildConfig");
} catch (_) {
  // Optional fallback if guildConfig is initialized later
}

const BOT_NAME = process.env.BOT_NAME || "World Health Organisation";

function persistAll() {
  saveTickets();
  if (guildConfig && typeof guildConfig.persistStoreSafely === "function") {
    guildConfig.persistStoreSafely();
  }
}

function getSafeGuildConfig(guildId) {
  if (!guildId || !guildConfig || typeof guildConfig.getGuildConfig !== "function") {
    return null;
  }
  return guildConfig.getGuildConfig(guildId);
}

function resolveGuildVouchChannelId(guildId) {
  const cfg = getSafeGuildConfig(guildId);
  if (cfg?.vouchChannelId) return cfg.vouchChannelId;
  return VOUCH_CHANNEL_ID || null;
}

function resolveGuildLogChannelId(guildId) {
  const cfg = getSafeGuildConfig(guildId);
  return cfg?.ticketLogChannelId || cfg?.logsChannelId || cfg?.modLogChannelId || null;
}

function resolveGuildStaffRoleIds(guildId, ticketType = "support") {
  const cfg = getSafeGuildConfig(guildId);
  if (!cfg) return [];

  const roleIds = new Set();
  if (Array.isArray(cfg.staffRoleIds)) {
    cfg.staffRoleIds.forEach((id) => id && roleIds.add(id));
  }
  if (Array.isArray(cfg.adminRoleIds)) {
    cfg.adminRoleIds.forEach((id) => id && roleIds.add(id));
  }
  if (Array.isArray(cfg.managerRoleIds)) {
    cfg.managerRoleIds.forEach((id) => id && roleIds.add(id));
  }
  if (cfg.staffRoleId) roleIds.add(cfg.staffRoleId);
  if (cfg.supportRoleId) roleIds.add(cfg.supportRoleId);
  if (ticketType === "claim" && cfg.hosterRoleId) roleIds.add(cfg.hosterRoleId);
  if (Array.isArray(cfg.hosterRoleIds)) {
    cfg.hosterRoleIds.forEach((id) => id && roleIds.add(id));
  }
  return [...roleIds];
}

// Strict Admin+ check: ONLY Server Owner, Administrator permission, or configured adminRoleIds.
// Managers and regular staff are NOT Admin+ and cannot unclaim others' tickets.
async function isTicketAdminActor(guild, actor, forceFetch = false) {
  if (!guild || !actor) return false;
  const actorId = typeof actor === "string" ? actor : actor.id;
  if (!actorId) return false;

  if (guild.ownerId === actorId) return true;

  const member = forceFetch
    ? await guild.members.fetch({ user: actorId, force: true }).catch(() => null)
    : guild.members.cache.get(actorId) ||
      (await guild.members.fetch(actorId).catch(() => null));

  if (!member) return false;

  if (member.permissions?.has(PermissionFlagsBits.Administrator)) {
    return true;
  }

  const cfg = getSafeGuildConfig(guild.id);
  const adminRoleIds = new Set(
    Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []
  );

  if (adminRoleIds.size === 0) return false;
  return member.roles?.cache?.some((r) => adminRoleIds.has(r.id)) || false;
}

async function applyClaimPermissions({ channel, guild, openerId, claimerId, ticketType }) {
  if (!channel || !guild) return;

  await Promise.all([
    openerId ? guild.members.fetch(openerId).catch(() => null) : Promise.resolve(),
    claimerId ? guild.members.fetch(claimerId).catch(() => null) : Promise.resolve()
  ]);

  const cfg = getSafeGuildConfig(guild.id);
  const adminRoleIds = new Set(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []);
  const staffRoleIds = resolveGuildStaffRoleIds(guild.id, ticketType);

  const tasks = [
    channel.permissionOverwrites
      .edit(guild.id, {
        ViewChannel: false,
        SendMessages: false,
        CreatePublicThreads: false,
        CreatePrivateThreads: false,
        SendMessagesInThreads: false
      })
      .catch(() => null)
  ];

  // Staff & Manager roles become view-only; only Admin+ roles keep SendMessages
  for (const roleId of staffRoleIds) {
    if (!guild.roles.cache.has(roleId)) continue;
    const isAdminRole = adminRoleIds.has(roleId);
    tasks.push(
      channel.permissionOverwrites
        .edit(roleId, {
          ViewChannel: true,
          SendMessages: isAdminRole,
          ReadMessageHistory: true,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: isAdminRole
        })
        .catch(() => null)
    );
  }

  // Lock any other non-everyone role overwrites currently on the channel
  for (const [id, overwrite] of channel.permissionOverwrites.cache) {
    if (id === guild.id) continue;
    if (overwrite.type === 0 && !staffRoleIds.includes(id)) {
      const isAdminRole = adminRoleIds.has(id);
      tasks.push(
        channel.permissionOverwrites
          .edit(id, {
            ViewChannel: true,
            SendMessages: isAdminRole,
            ReadMessageHistory: true,
            CreatePublicThreads: false,
            CreatePrivateThreads: false,
            SendMessagesInThreads: isAdminRole
          })
          .catch(() => null)
      );
    }
  }

  // Lock any previous individual member overwrites (e.g. a previous claimer or speaker)
  // so anyone below Admin+ becomes view-only once another person claims the ticket
  for (const [id, overwrite] of channel.permissionOverwrites.cache) {
    if (overwrite.type !== 1) continue;
    if (id === channel.client?.user?.id || id === claimerId || id === openerId) continue;

    const isAdminMember = await isTicketAdminActor(guild, id);
    tasks.push(
      channel.permissionOverwrites
        .edit(id, {
          ViewChannel: true,
          SendMessages: isAdminMember,
          ReadMessageHistory: true,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: isAdminMember
        })
        .catch(() => null)
    );
  }

  if (openerId) {
    tasks.push(
      channel.permissionOverwrites
        .edit(openerId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: true
        })
        .catch((err) => console.error("❌ Failed setting opener overwrite:", err))
    );
  }

  if (claimerId) {
    tasks.push(
      channel.permissionOverwrites
        .edit(claimerId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
          ManageMessages: true,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: true
        })
        .catch((err) => console.error("❌ Failed setting claimer overwrite:", err))
    );
  }

  await Promise.all(tasks);
}

async function restoreUnclaimPermissions({ channel, guild, previousClaimerId, ticketType }) {
  if (!channel || !guild) return;

  const staffRoleIds = resolveGuildStaffRoleIds(guild.id, ticketType);
  const tasks = [];

  for (const roleId of staffRoleIds) {
    if (!guild.roles.cache.has(roleId)) continue;
    tasks.push(
      channel.permissionOverwrites
        .edit(roleId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: true
        })
        .catch(() => null)
    );
  }

  for (const [id, overwrite] of channel.permissionOverwrites.cache) {
    if (id === guild.id) continue;
    if (overwrite.type === 0 && !staffRoleIds.includes(id)) {
      tasks.push(
        channel.permissionOverwrites
          .edit(id, {
            ViewChannel: true,
            SendMessages: true,
            ReadMessageHistory: true,
            CreatePublicThreads: false,
            CreatePrivateThreads: false,
            SendMessagesInThreads: true
          })
          .catch(() => null)
      );
    }
  }

  if (previousClaimerId) {
    tasks.push(channel.permissionOverwrites.delete(previousClaimerId).catch(() => null));
  }

  await Promise.all(tasks);
}

async function setTicketSpeaker({ channel, guild, actor, targetUser, allowSpeak = true }) {
  const targetGuild = guild || channel?.guild;
  const existing = ticketStore.tickets[channel.id];
  if (!existing?.claimedById) {
    return {
      ok: false,
      error: "ℹ️ This ticket isn't claimed yet — everyone with ticket access can already write."
    };
  }

  const isClaimer = existing.claimedById === actor.id;
  const isAdmin = await isTicketAdminActor(targetGuild, actor, true);

  if (!isClaimer && !isAdmin) {
    return {
      ok: false,
      error: `❌ Only the ticket claimer (<@${existing.claimedById}>) or an Admin+ can change who can speak.`
    };
  }

  const openerId = existing.openerId || resolveOpenerId(channel);
  if (!allowSpeak && (targetUser.id === existing.claimedById || targetUser.id === openerId)) {
    return {
      ok: false,
      error: "❌ You cannot mute the ticket opener or the ticket claimer."
    };
  }

  if (targetGuild) {
    await targetGuild.members.fetch(targetUser.id).catch(() => null);
  }

  try {
    await channel.permissionOverwrites.edit(targetUser.id, {
      ViewChannel: true,
      SendMessages: allowSpeak,
      ReadMessageHistory: true,
      AttachFiles: allowSpeak,
      EmbedLinks: allowSpeak,
      CreatePublicThreads: false,
      CreatePrivateThreads: false,
      SendMessagesInThreads: allowSpeak
    });
  } catch (err) {
    console.error("❌ Failed to update speaker channel overwrite:", err);
    return {
      ok: false,
      error:
        "❌ Could not update channel permissions for that user. Make sure the bot has **Manage Roles** in this channel/category."
    };
  }

  if (!Array.isArray(existing.allowedSpeakers)) existing.allowedSpeakers = [];
  if (allowSpeak) {
    if (!existing.allowedSpeakers.includes(targetUser.id)) {
      existing.allowedSpeakers.push(targetUser.id);
    }
  } else {
    existing.allowedSpeakers = existing.allowedSpeakers.filter((id) => id !== targetUser.id);
  }
  ticketStore.tickets[channel.id] = existing;
  persistAll();

  return {
    ok: true,
    content: allowSpeak
      ? `🔊 ${targetUser} (**${targetUser.username}**) can now write in ${channel}.`
      : `🔇 ${targetUser} (**${targetUser.username}**) is now view-only in ${channel}.`
  };
}

async function sendClaimAuditLog(guild, embed) {
  if (!guild) return;
  const logChannelId = resolveGuildLogChannelId(guild.id);
  if (!logChannelId) return;

  const logChannel =
    guild.channels.cache.get(logChannelId) ||
    (await guild.channels.fetch(logChannelId).catch(() => null));
  if (logChannel && logChannel.isTextBased()) {
    await logChannel.send({ embeds: [embed] }).catch(() => null);
  }
}

function buildClaimRow(claimedById, claimedByTag = null) {
  if (!claimedById) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("tkt_claim")
        .setLabel("Claim")
        .setEmoji("🙋")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(false)
    );
  }

  const labelText = claimedByTag
    ? `Claimed by ${String(claimedByTag).slice(0, 24)} • Unclaim`
    : "Claimed • Unclaim";

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tkt_unclaim")
      .setLabel(labelText)
      .setEmoji("🔓")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(false)
  );
}

async function syncClaimMessageAndWelcome(channel, claimedById, claimedByTag = null) {
  if (!channel?.isTextBased()) return;
  const recent = await channel.messages.fetch({ limit: 30 }).catch(() => null);
  if (!recent) return;

  const editTasks = [];

  const claimMsg = recent.find(
    (m) =>
      m.author?.id === channel.client.user.id &&
      m.components?.some((row) =>
        row.components?.some(
          (c) => c.customId === "tkt_claim" || c.customId === "tkt_unclaim"
        )
      )
  );

  if (claimMsg) {
    editTasks.push(
      claimMsg
        .edit({ components: [buildClaimRow(claimedById, claimedByTag)] })
        .catch(() => null)
    );
  }

  const welcomeMsg = recent.find(
    (m) =>
      m.author?.id === channel.client.user.id &&
      m.embeds?.length > 0 &&
      m.components?.some((row) =>
        row.components?.some((c) => c.customId === "tkt_close_reason")
      )
  );

  if (welcomeMsg && welcomeMsg.embeds[0]) {
    const updatedEmbed = EmbedBuilder.from(welcomeMsg.embeds[0]).setFields(
      {
        name: "🙋 Claimed By",
        value: claimedById ? `<@${claimedById}>` : "*Unclaimed*",
        inline: true
      },
      {
        name: "🔒 Chat Mode",
        value: claimedById ? "Claimer & Opener only (`?speak @user`)" : "All Ticket Staff",
        inline: true
      }
    );

    editTasks.push(welcomeMsg.edit({ embeds: [updatedEmbed] }).catch(() => null));
  }

  await Promise.all(editTasks);
}

async function claimTicket({ channel, guild, user }) {
  const targetGuild = guild || channel?.guild;
  const openerId = ticketStore.tickets[channel.id]?.openerId || resolveOpenerId(channel);
  const existing = ticketStore.tickets[channel.id] || {
    channelId: channel.id,
    guildId: targetGuild?.id,
    openerId,
    createdAt: channel.createdTimestamp || Date.now()
  };

  if (existing.claimedById && existing.claimedById !== user.id) {
    return {
      ok: false,
      error: `❌ This ticket is already claimed by <@${existing.claimedById}>. Only they (or an Admin+) can unclaim it.`
    };
  }

  const claimerTag = user.username || user.tag || "Staff";

  existing.guildId = targetGuild?.id;
  existing.openerId = openerId;
  existing.claimedById = user.id;
  existing.claimedByTag = claimerTag;
  existing.claimedAt = Date.now();
  existing.allowedSpeakers = [];
  ticketStore.tickets[channel.id] = existing;
  persistAll();

  await applyClaimPermissions({
    channel,
    guild: targetGuild,
    openerId,
    claimerId: user.id,
    ticketType: existing.type || (isClaimTicket(channel) ? "claim" : "support")
  });

  await syncClaimMessageAndWelcome(channel, user.id, claimerTag);

  if (typeof channel.setTopic === "function") {
    const baseTopic = (channel.topic || "").split("| Claimed by:")[0].trim();
    const nextTopic = baseTopic
      ? `${baseTopic} | Claimed by: ${claimerTag} (${user.id})`
      : `Claimed by: ${claimerTag} (${user.id})`;
    channel.setTopic(nextTopic.slice(0, 1024)).catch(() => null);
  }

  const claimEmbed = new EmbedBuilder()
    .setTitle("🙋 Ticket Claimed")
    .setColor(0x23a559)
    .setDescription(
      `This ticket has been claimed by ${user}.\n` +
        `🔒 Only ${user}, ${openerId ? `<@${openerId}>` : "the ticket opener"}, and Admin+ can write here now. Other staff/managers are view-only unless added with \`?speak @user\`.`
    )
    .setFooter({ text: BOT_NAME })
    .setTimestamp();

  const auditEmbed = new EmbedBuilder()
    .setTitle("📋 Ticket Claimed")
    .setColor(0x23a559)
    .addFields(
      { name: "Channel", value: `${channel} (\`${channel.name}\`)`, inline: true },
      { name: "Claimed By", value: `${user} (\`${user.id}\`)`, inline: true },
      {
        name: "Ticket Opener",
        value: existing.openerId ? `<@${existing.openerId}>` : "Unknown",
        inline: true
      }
    )
    .setFooter({ text: `${BOT_NAME} • Audit Log` })
    .setTimestamp();

  await sendClaimAuditLog(targetGuild, auditEmbed);

  return { ok: true, embed: claimEmbed };
}

async function unclaimTicket({ channel, guild, user, force = false }) {
  const targetGuild = guild || channel?.guild;
  const existing = ticketStore.tickets[channel.id] || {};

  if (!existing.claimedById) {
    await syncClaimMessageAndWelcome(channel, null, null);
    return {
      ok: false,
      error: "ℹ️ This ticket isn't currently claimed."
    };
  }

  const previousClaimerId = existing.claimedById;
  const isSelf = previousClaimerId === user.id;

  const [actorIsAdmin, previousClaimerIsAdmin] = await Promise.all([
    isTicketAdminActor(targetGuild, user, true),
    isSelf ? Promise.resolve(false) : isTicketAdminActor(targetGuild, previousClaimerId, true)
  ]);

  // Strict hierarchy:
  // - Anyone can unclaim their own ticket
  // - Admin+ can unclaim tickets claimed by anyone else (staff, manager, or another admin)
  // - Non-admins (staff & managers) CANNOT unclaim someone else's ticket
  if (!force && !isSelf && !actorIsAdmin) {
    if (previousClaimerIsAdmin) {
      return {
        ok: false,
        error: `❌ This ticket is claimed by Admin+ (<@${previousClaimerId}>) and cannot be unclaimed by roles below Admin.`
      };
    }
    return {
      ok: false,
      error: `❌ Only <@${previousClaimerId}> or an Admin+ can unclaim this ticket.`
    };
  }

  existing.claimedById = null;
  existing.claimedByTag = null;
  existing.claimedAt = null;
  existing.allowedSpeakers = [];
  ticketStore.tickets[channel.id] = existing;
  persistAll();

  await restoreUnclaimPermissions({
    channel,
    guild: targetGuild,
    previousClaimerId,
    ticketType: existing.type || (isClaimTicket(channel) ? "claim" : "support")
  });

  await syncClaimMessageAndWelcome(channel, null, null);

  if (typeof channel.setTopic === "function" && channel.topic) {
    const baseTopic = channel.topic.split("| Claimed by:")[0].trim();
    channel.setTopic(baseTopic.slice(0, 1024)).catch(() => null);
  }

  const auditEmbed = new EmbedBuilder()
    .setTitle("🔓 Ticket Unclaimed")
    .setColor(0xf59e0b)
    .addFields(
      { name: "Channel", value: `${channel} (\`${channel.name}\`)`, inline: true },
      { name: "Unclaimed By", value: `${user} (\`${user.id}\`)`, inline: true },
      { name: "Previous Claimer", value: `<@${previousClaimerId}>`, inline: true }
    )
    .setFooter({ text: `${BOT_NAME} • Audit Log` })
    .setTimestamp();

  await sendClaimAuditLog(targetGuild, auditEmbed);

  return {
    ok: true,
    content: `🔓 Ticket unclaimed by ${user}. Staff can now speak and claim this ticket again.`
  };
}

// ================= GIVEAWAY / PRIZE CLAIM VOUCH CHECK =================
function isClaimTicket(channel) {
  const saved = ticketStore.tickets[channel?.id];
  if (saved?.type === "claim") return true;
  if (typeof channel?.name === "string" && channel.name.startsWith("claim-")) return true;
  if (typeof channel?.topic === "string" && /Type:\s*CLAIM/i.test(channel.topic)) return true;
  return false;
}

async function hasRecentVouchInChannel(guild, openerId) {
  if (!guild || !openerId) return false;
  const vouchChannelId = resolveGuildVouchChannelId(guild.id);
  if (!vouchChannelId) return false;

  const vouchChannel =
    guild.channels.cache.get(vouchChannelId) ||
    (await guild.channels.fetch(vouchChannelId).catch(() => null));
  if (!vouchChannel || !vouchChannel.isTextBased()) return false;

  const recent = await vouchChannel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!recent) return false;

  return recent.some((msg) => !msg.author?.bot && msg.author?.id === openerId);
}

async function buildVouchCheckPayload(channel, guild) {
  const openerId = resolveOpenerId(channel);
  const openerMention = openerId ? `<@${openerId}>` : "the winner";
  const vouchChannelId = resolveGuildVouchChannelId(guild?.id);
  const vouchChannelMention = vouchChannelId ? `<#${vouchChannelId}>` : "the vouch channel";
  const foundRecent = await hasRecentVouchInChannel(guild, openerId);

  const statusLine = !vouchChannelId
    ? `⚠️ Quick scan: No vouch channel is configured for this server yet.`
    : openerId
    ? foundRecent
      ? `🔎 Quick scan: Found a recent message from ${openerMention} in ${vouchChannelMention}.`
      : `🔎 Quick scan: No recent message from ${openerMention} spotted in the last 50 messages of ${vouchChannelMention}.`
    : `🔎 Quick scan: Could not detect ticket opener ID automatically.`;

  const embed = new EmbedBuilder()
    .setTitle("🎟️ Vouch Check Before Closing Claim Ticket")
    .setColor(0xf59e0b)
    .setDescription(
      `Has ${openerMention} already vouched in ${vouchChannelMention}?\n\n` +
        `${statusLine}\n\n` +
        `• **Yes** — Close ticket & generate HTML transcript\n` +
        `• **No** — Keep ticket open so they can vouch first`
    )
    .setFooter({ text: BOT_NAME })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tkt_vouch_yes")
      .setLabel("Yes")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("tkt_vouch_no")
      .setLabel("No")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

async function handleVouchCheckButton({
  interaction,
  closeTicketChannel
}) {
  const { guild, user, channel, customId } = interaction;
  const id = customId.toLowerCase();

  if (id === "tkt_vouch_yes") {
    if (channel?._vouchClosing) {
      return interaction
        .reply({
          content: "⏳ Already closing this ticket...",
          ephemeral: true
        })
        .catch(() => null);
    }
    if (channel) channel._vouchClosing = true;

    await interaction.update({ components: [] }).catch(() => null);

    try {
      return await closeTicketChannel({
        channel,
        guild,
        closedBy: user,
        reason: channel?._pendingCloseReason || "Confirmed vouched in vouch channel",
        method: channel?._pendingCloseMethod || "Vouch Check (Yes)"
      });
    } catch (err) {
      if (channel) channel._vouchClosing = false;
      throw err;
    }
  }

  if (id === "tkt_vouch_no") {
    await interaction.update({ components: [] }).catch(() => null);

    const openerId = resolveOpenerId(channel);
    const pingText = openerId ? `<@${openerId}> ` : "";
    const vouchChannelId = resolveGuildVouchChannelId(guild?.id);
    const vouchChannelMention = vouchChannelId ? `<#${vouchChannelId}>` : "the vouch channel";

    const auditEmbed = new EmbedBuilder()
      .setTitle("⏸️ Claim Close Held (Awaiting Vouch)")
      .setColor(0xf59e0b)
      .addFields(
        { name: "Channel", value: `${channel} (\`${channel.name}\`)`, inline: true },
        { name: "Checked By", value: `${user} (\`${user.id}\`)`, inline: true },
        { name: "Opener", value: openerId ? `<@${openerId}>` : "Unknown", inline: true }
      )
      .setFooter({ text: `${BOT_NAME} • Audit Log` })
      .setTimestamp();

    await sendClaimAuditLog(guild, auditEmbed);

    return channel.send(
      `❌ ${pingText}Ticket kept open — please post your vouch in ${vouchChannelMention} first, then staff can close this ticket.`
    );
  }
}

module.exports = {
  buildClaimRow,
  claimTicket,
  unclaimTicket,
  setTicketSpeaker,
  isClaimTicket,
  buildVouchCheckPayload,
  handleVouchCheckButton
};
