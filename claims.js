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

async function isTicketAdminActor(guild, actor) {
  if (!guild || !actor) return false;

  const member =
    guild.members.cache.get(actor.id) ||
    (await guild.members.fetch(actor.id).catch(() => null));
  if (!member) return false;

  if (
    member.permissions?.has(PermissionFlagsBits.Administrator) ||
    member.permissions?.has(PermissionFlagsBits.ManageGuild)
  ) {
    return true;
  }

  const cfg = getSafeGuildConfig(guild.id);
  const adminRoleIds = new Set([
    ...(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []),
    ...(Array.isArray(cfg?.managerRoleIds) ? cfg.managerRoleIds : [])
  ]);

  return member.roles?.cache?.some((r) => adminRoleIds.has(r.id)) || false;
}

async function applyClaimPermissions({ channel, guild, openerId, claimerId, ticketType }) {
  if (!channel || !guild) return;

  const staffRoleIds = resolveGuildStaffRoleIds(guild.id, ticketType);

  // Lock staff roles to view-only while claimed
  for (const roleId of staffRoleIds) {
    await channel.permissionOverwrites
      .edit(roleId, {
        ViewChannel: true,
        SendMessages: false,
        ReadMessageHistory: true
      })
      .catch(() => null);
  }

  // Also catch any non-everyone role overwrites currently on the channel
  for (const [id, overwrite] of channel.permissionOverwrites.cache) {
    if (id === guild.id) continue; // skip @everyone
    if (overwrite.type === 0 && !staffRoleIds.includes(id)) {
      await channel.permissionOverwrites
        .edit(id, {
          ViewChannel: true,
          SendMessages: false,
          ReadMessageHistory: true
        })
        .catch(() => null);
    }
  }

  // Ensure ticket opener can speak
  if (openerId) {
    await channel.permissionOverwrites
      .edit(openerId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true,
        EmbedLinks: true
      })
      .catch(() => null);
  }

  // Ensure claimer can speak
  if (claimerId) {
    await channel.permissionOverwrites
      .edit(claimerId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true,
        EmbedLinks: true
      })
      .catch(() => null);
  }
}

async function restoreUnclaimPermissions({ channel, guild, previousClaimerId, ticketType }) {
  if (!channel || !guild) return;

  const staffRoleIds = resolveGuildStaffRoleIds(guild.id, ticketType);

  // Restore SendMessages for staff roles
  for (const roleId of staffRoleIds) {
    await channel.permissionOverwrites
      .edit(roleId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true
      })
      .catch(() => null);
  }

  for (const [id, overwrite] of channel.permissionOverwrites.cache) {
    if (id === guild.id) continue;
    if (overwrite.type === 0 && !staffRoleIds.includes(id)) {
      await channel.permissionOverwrites
        .edit(id, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true
        })
        .catch(() => null);
    }
  }

  // Remove the previous claimer's personal override so role permissions govern them normally
  if (previousClaimerId) {
    await channel.permissionOverwrites.delete(previousClaimerId).catch(() => null);
  }
}

async function setTicketSpeaker({ channel, guild, actor, targetUser, allowSpeak = true }) {
  const existing = ticketStore.tickets[channel.id];
  if (!existing?.claimedById) {
    return {
      ok: false,
      error: "ℹ️ This ticket isn't claimed yet — everyone with ticket access can already write."
    };
  }

  const isClaimer = existing.claimedById === actor.id;
  const isAdmin = await isTicketAdminActor(guild || channel?.guild, actor);

  if (!isClaimer && !isAdmin) {
    return {
      ok: false,
      error: `❌ Only the ticket claimer (<@${existing.claimedById}>) or an admin can change who can speak.`
    };
  }

  const openerId = existing.openerId || resolveOpenerId(channel);
  if (!allowSpeak && (targetUser.id === existing.claimedById || targetUser.id === openerId)) {
    return {
      ok: false,
      error: "❌ You cannot mute the ticket opener or the ticket claimer."
    };
  }

  try {
    await channel.permissionOverwrites.edit(targetUser.id, {
      ViewChannel: true,
      SendMessages: allowSpeak,
      ReadMessageHistory: true,
      AttachFiles: allowSpeak,
      EmbedLinks: allowSpeak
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
  saveTickets();

  return {
    ok: true,
    content: allowSpeak
      ? `🔊 **${targetUser.username}** can now write in ${channel}.`
      : `🔇 **${targetUser.username}** is now view-only in ${channel}.`
  };
}

async function sendClaimAuditLog(guild, embed) {
  if (!guild) return;
  const logChannelId = resolveGuildLogChannelId(guild.id);
  if (!logChannelId) return;

  const logChannel = await guild.channels.fetch(logChannelId).catch(() => null);
  if (logChannel && logChannel.isTextBased()) {
    await logChannel.send({ embeds: [embed] }).catch(() => null);
  }
}

function buildClaimRow(claimedById, viewerId = null) {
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

  const isOwner = viewerId && viewerId === claimedById;
  if (isOwner) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("tkt_unclaim")
        .setLabel("Unclaim")
        .setEmoji("🔓")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(false)
    );
  }

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tkt_claim")
      .setLabel("Claimed")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true)
  );
}

async function syncClaimMessageButton(channel, claimedById) {
  if (!channel?.isTextBased()) return;
  const recent = await channel.messages.fetch({ limit: 25 }).catch(() => null);
  if (!recent) return;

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
    await claimMsg
      .edit({ components: [buildClaimRow(claimedById, claimedById)] })
      .catch(() => null);
  }
}

async function claimTicket({ channel, guild, user }) {
  const openerId = ticketStore.tickets[channel.id]?.openerId || resolveOpenerId(channel);
  const existing = ticketStore.tickets[channel.id] || {
    channelId: channel.id,
    guildId: guild.id,
    openerId,
    createdAt: channel.createdTimestamp || Date.now()
  };

  if (existing.claimedById && existing.claimedById !== user.id) {
    return {
      ok: false,
      error: `❌ This ticket is already claimed by <@${existing.claimedById}>. Only they (or an administrator) can unclaim it.`
    };
  }

  existing.guildId = guild.id;
  existing.openerId = openerId;
  existing.claimedById = user.id;
  existing.claimedByTag = user.username || user.tag;
  existing.claimedAt = Date.now();
  existing.allowedSpeakers = [];
  ticketStore.tickets[channel.id] = existing;
  saveTickets();

  await applyClaimPermissions({
    channel,
    guild,
    openerId,
    claimerId: user.id,
    ticketType: existing.type || (isClaimTicket(channel) ? "claim" : "support")
  });

  await syncClaimMessageButton(channel, user.id);

  const claimEmbed = new EmbedBuilder()
    .setTitle("🙋 Ticket Claimed")
    .setColor(0x23a559)
    .setDescription(
      `Your ticket will be handled by ${user}.\n` +
        `🔒 Only ${user} and the ticket opener can write here. Use \`?speak @user\` to let others talk.`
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

  await sendClaimAuditLog(guild, auditEmbed);

  return { ok: true, embed: claimEmbed };
}

async function unclaimTicket({ channel, guild, user, force = false }) {
  const targetGuild = guild || channel?.guild;
  const existing = ticketStore.tickets[channel.id] || {};

  if (!existing.claimedById) {
    await syncClaimMessageButton(channel, null);
    return {
      ok: false,
      error: "ℹ️ This ticket isn't currently claimed."
    };
  }

  const previousClaimerId = existing.claimedById;
  const isAdmin = await isTicketAdminActor(targetGuild, user);

  if (previousClaimerId !== user.id && !isAdmin && !force) {
    return {
      ok: false,
      error: `❌ Only <@${previousClaimerId}> or an admin can unclaim this ticket.`
    };
  }

  existing.claimedById = null;
  existing.claimedByTag = null;
  existing.claimedAt = null;
  existing.allowedSpeakers = [];
  ticketStore.tickets[channel.id] = existing;
  saveTickets();

  await restoreUnclaimPermissions({
    channel,
    guild: targetGuild,
    previousClaimerId,
    ticketType: existing.type || (isClaimTicket(channel) ? "claim" : "support")
  });

  await syncClaimMessageButton(channel, null);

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

  const vouchChannel = await guild.channels
    .fetch(vouchChannelId)
    .catch(() => null);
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
      return interaction.reply({
        content: "⏳ Already closing this ticket...",
        ephemeral: true
      }).catch(() => null);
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
