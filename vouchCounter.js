const { EmbedBuilder } = require("discord.js");
const { BOT_NAME, VOUCH_CHANNEL_ID, ticketStore, saveTickets } = require("./config");
const {
  getGuildConfig,
  setGuildConfig,
  persistStoreSafely
} = require("./guildConfig");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

const RENAME_STEP = 10; // Renames channel every 10 vouches (safe for Discord rate limits)
const MIN_RENAME_INTERVAL_MS = 10 * 60 * 1000; // 10 min safety cooldown per server
const lastRenameByGuild = new Map();

function extractCountFromName(name) {
  const match = String(name || "").match(/(\d+)\s*$/);
  return match ? parseInt(match[1], 10) : null;
}

function formatVouchChannelName(currentName, newCount) {
  // Keeps existing channel styling e.g. "【📢】vouches・787" -> "【📢】vouches・800"
  if (/(\d+)\s*$/.test(currentName)) {
    return currentName.replace(/(\d+)\s*$/, String(newCount));
  }
  return `【📢】vouches・${newCount}`;
}

function resolveGuildVouchChannelId(guildId) {
  if (!guildId) return VOUCH_CHANNEL_ID || null;
  const cfg = getGuildConfig(guildId);
  return cfg?.vouchChannelId || VOUCH_CHANNEL_ID || null;
}

function isValidVouchMessage(message) {
  if (!message || message.author?.bot || !message.guild) return false;

  const targetChannelId = resolveGuildVouchChannelId(message.guild.id);
  if (!targetChannelId || message.channel?.id !== targetChannelId) return false;

  const text = String(message.content || "").trim();
  if (!text) return false;

  // Matches messages containing "vouch", "ty", "tysm", or a user mention
  const hasKeyword = /\b(vouch|vouched|ty|tysm|thx|thanks)\b/i.test(text);
  const hasMention = message.mentions?.users?.size > 0;
  return hasKeyword || hasMention;
}

async function sendVouchAuditLog(guild, cfg, message, newTotal, renamedTo) {
  if (!guild || !cfg) return;
  const logChannelId = cfg.vouchLogChannelId || cfg.logsChannelId;
  if (!logChannelId) return;

  const logChannel =
    guild.channels.cache.get(logChannelId) ||
    (await guild.channels.fetch(logChannelId).catch(() => null));
  if (!logChannel || !logChannel.isTextBased()) return;

  const snippet = String(message.content || "").trim().slice(0, 300) || "*[No text]*";
  const fields = [
    { name: "Author", value: `${message.author} (\`${message.author.id}\`)`, inline: true },
    { name: "Total Vouches", value: `\`${newTotal}\``, inline: true },
    { name: "Channel", value: `${message.channel}`, inline: true },
    { name: "Message", value: snippet, inline: false }
  ];

  if (renamedTo) {
    fields.push({
      name: "Channel Renamed",
      value: `\`${renamedTo}\` (milestone update)`,
      inline: false
    });
  }

  const embed = new EmbedBuilder()
    .setTitle("⭐ Vouch Recorded")
    .setColor(0xf1c40f)
    .addFields(fields)
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Vouch Log` })
    .setTimestamp();

  await logChannel.send({ embeds: [embed] }).catch(() => null);
}

async function handleVouchMessage(message) {
  if (!isValidVouchMessage(message)) return;

  const guildId = message.guild.id;
  const cfg = getGuildConfig(guildId);

  // Sync baseline from channel name if this server's vouch counter wasn't initialized yet
  let baseline = typeof cfg.vouchCount === "number" ? cfg.vouchCount : null;
  let lastRenamed =
    typeof cfg.lastRenamedVouchCount === "number" ? cfg.lastRenamedVouchCount : null;

  if (baseline === null || baseline === 0) {
    const detected = extractCountFromName(message.channel.name);
    if (detected !== null && baseline === null) {
      baseline = detected;
      lastRenamed = detected;
    } else if (baseline === null) {
      baseline = 0;
      lastRenamed = 0;
    }
  }

  const currentTotal = baseline + 1;
  const effectiveLastRenamed = lastRenamed ?? baseline;

  const updatedCfg = setGuildConfig(guildId, {
    vouchChannelId: message.channel.id,
    vouchCount: currentTotal,
    lastRenamedVouchCount: effectiveLastRenamed
  });

  // Keep legacy root store fields synced if needed
  ticketStore.vouchCount = currentTotal;
  saveTickets();
  persistStoreSafely();

  const diff = currentTotal - effectiveLastRenamed;
  const hitMilestone = currentTotal % RENAME_STEP === 0 || diff >= RENAME_STEP;
  const now = Date.now();
  const lastGuildRename = lastRenameByGuild.get(guildId) || 0;

  let renamedTo = null;

  if (hitMilestone && now - lastGuildRename >= MIN_RENAME_INTERVAL_MS) {
    try {
      const nextName = formatVouchChannelName(message.channel.name, currentTotal);
      if (nextName !== message.channel.name) {
        await message.channel.setName(
          nextName,
          `${ACTIVE_BOT_NAME}: Auto vouch counter update (${currentTotal})`
        );
        renamedTo = nextName;
      }
      setGuildConfig(guildId, { lastRenamedVouchCount: currentTotal });
      lastRenameByGuild.set(guildId, now);
      persistStoreSafely();
    } catch (err) {
      console.error(`❌ Failed to rename vouch channel in guild ${guildId}:`, err);
    }
  }

  await sendVouchAuditLog(message.guild, updatedCfg, message, currentTotal, renamedTo);
}

module.exports = {
  handleVouchMessage
};
