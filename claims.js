const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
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

function resolveGuildVouchChannelId(guildId) {
  if (guildId && guildConfig) {
    const cfg =
      typeof guildConfig.getGuildConfig === "function"
        ? guildConfig.getGuildConfig(guildId)
        : null;
    if (cfg?.vouchChannelId) return cfg.vouchChannelId;
  }
  return VOUCH_CHANNEL_ID || null;
}

function resolveGuildLogChannelId(guildId) {
  if (guildId && guildConfig) {
    const cfg =
      typeof guildConfig.getGuildConfig === "function"
        ? guildConfig.getGuildConfig(guildId)
        : null;
    return cfg?.ticketLogChannelId || cfg?.logChannelId || null;
  }
  return null;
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
  const existing = ticketStore.tickets[channel.id] || {
    channelId: channel.id,
    guildId: guild.id,
    openerId: resolveOpenerId(channel),
    createdAt: channel.createdTimestamp || Date.now()
  };

  if (existing.claimedById && existing.claimedById !== user.id) {
    return {
      ok: false,
      error: `❌ This ticket is already claimed by <@${existing.claimedById}>. Only they (or an administrator) can unclaim it.`
    };
  }

  existing.guildId = guild.id;
  existing.claimedById = user.id;
  existing.claimedByTag = user.username || user.tag;
  existing.claimedAt = Date.now();
  ticketStore.tickets[channel.id] = existing;
  saveTickets();

  await syncClaimMessageButton(channel, user.id);

  const claimEmbed = new EmbedBuilder()
    .setTitle("🙋 Ticket Claimed")
    .setColor(0x23a559)
    .setDescription(`Your ticket will be handled by ${user}.`)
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

  if (previousClaimerId !== user.id && !force) {
    return {
      ok: false,
      error: `❌ Only <@${previousClaimerId}> can unclaim this ticket.`
    };
  }

  existing.claimedById = null;
  existing.claimedByTag = null;
  existing.claimedAt = null;
  ticketStore.tickets[channel.id] = existing;
  saveTickets();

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
    content: `🔓 Ticket unclaimed by ${user}. Another staff member can now claim it.`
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
  isClaimTicket,
  buildVouchCheckPayload,
  handleVouchCheckButton
};
