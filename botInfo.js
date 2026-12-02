const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { PREFIX } = require("./config");

let guildConfig = null;
try {
  guildConfig = require("./guildConfig");
} catch (_) {
  // Fallback if guildConfig is initialized later
}

const BOT_NAME_DEFAULT = process.env.BOT_NAME || "World Health Organisation";
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || "419893791844204546";
const BOT_OWNER_LABEL = process.env.BOT_OWNER_LABEL || "Laura";

const botInfoSlashCommand = new SlashCommandBuilder()
  .setName("botinfo")
  .setDescription("Show what World Health Organisation does, how to set it up, and bot status");

function resolveGuildPrefix(guildId) {
  if (!guildId || !guildConfig) return PREFIX;
  if (typeof guildConfig.getGuildPrefix === "function") {
    return guildConfig.getGuildPrefix(guildId) || PREFIX;
  }
  if (typeof guildConfig.getGuildConfig === "function") {
    return guildConfig.getGuildConfig(guildId)?.prefix || PREFIX;
  }
  return PREFIX;
}

function formatUptime(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(" ");
}

function buildBotInfoEmbed(client, guild) {
  const botName = client?.user?.username || BOT_NAME_DEFAULT;
  const serverCount = client?.guilds?.cache?.size ?? 1;
  const activeGuildName = guild?.name || "Direct Messages";
  const activePrefix = resolveGuildPrefix(guild?.id);
  const uptime = formatUptime(client?.uptime || 0);
  const ping = Math.max(0, Math.round(client?.ws?.ping ?? 0));

  return new EmbedBuilder()
    .setTitle(`🌐 ${botName} — System Overview & Setup`)
    .setColor(0x0093d5)
    .setThumbnail(client?.user?.displayAvatarURL({ size: 256 }) || null)
    .setDescription(
      `All-in-one, multi-server Discord management bot with isolated per-server configs, advanced tickets, automated vouch tracking, custom roles, and full audit logging.\n\n` +
      `**Owner:** ${BOT_OWNER_LABEL} (<@${BOT_OWNER_ID}>)\n` +
      `**Servers:** \`${serverCount}\` • **Active Server:** **${activeGuildName}**\n` +
      `**Server Prefix:** \`${activePrefix}\` (or \`/\` Slash Commands)\n` +
      `**Uptime:** \`${uptime}\` • **Latency:** \`${ping}ms\``
    )
    .addFields(
      {
        name: "✨ Core Modules",
        value:
          "• **Isolated Multi-Server Storage:** Every server keeps its own roles, channels, prefix, and counters\n" +
          "• **Advanced Ticket Suite:** Support, Claims, and Purchases panels with claim locks & HTML transcripts\n" +
          "• **Scoped Role Access:** Separate Staff, Ping, Hoster (Claims-only), and Admin permissions\n" +
          "• **Auto Vouch System:** Tracks verified vouches and updates the vouch counter channel live\n" +
          "• **Full Audit Logging:** Logs ticket actions, vouches, config edits, and system events"
      },
      {
        name: "⚙️ Server Configuration",
        value:
          `Use \`/setup\` (or \`${activePrefix}tsetup\`) to configure this server independently:\n` +
          `• \`/setup view\` — Inspect current server roles, channels & settings\n` +
          `• \`/setup roles\` — Set Staff, Ping, Hoster, and Vouch roles\n` +
          `• \`/setup channels\` — Set Categories, Vouch channel & Audit Log channel\n` +
          `• \`/prefix set <symbol>\` — Change this server's text command prefix`
      },
      {
        name: "🎫 Quick Commands",
        value:
          `• **Tickets:** \`/ticketpanel\`, \`/claim\`, \`/unclaim\`, \`/add\`, \`/rename\`, \`/close\`\n` +
          `• **Prefix Equivalents:** \`${activePrefix}ticketpanel\`, \`${activePrefix}claim\`, \`${activePrefix}unclaim\`, \`${activePrefix}add\`, \`${activePrefix}rename\`, \`${activePrefix}close\``
      }
    )
    .setFooter({ text: `${botName} • Owned by ${BOT_OWNER_LABEL}` })
    .setTimestamp();
}

async function handleBotInfoSlash(interaction) {
  const embed = buildBotInfoEmbed(interaction.client, interaction.guild);
  return interaction.reply({ embeds: [embed] });
}

async function handleBotInfoPrefix(message, client) {
  const embed = buildBotInfoEmbed(client || message.client, message.guild);
  return message.reply({ embeds: [embed] });
}

module.exports = {
  BOT_NAME_DEFAULT,
  BOT_OWNER_ID,
  BOT_OWNER_LABEL,
  botInfoSlashCommand,
  buildBotInfoEmbed,
  handleBotInfoSlash,
  handleBotInfoPrefix
};
