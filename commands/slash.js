const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const { BOT_NAME, ticketStore } = require("../config");
const { getGuildConfig } = require("../guildConfig");
const {
  isTicketChannel,
  isTicketStaff,
  canManageTicketMembers,
  addUserToTicket
} = require("../permissions");
const {
  claimTicket,
  unclaimTicket,
  setTicketSpeaker,
  isClaimTicket,
  buildVouchCheckPayload
} = require("../claims");
const { closeTicketChannel } = require("../transcript");
const { buildTicketPanelPayload } = require("../panel");
const {
  ticketSetupSlashCommand,
  handleTicketSetupSlash
} = require("../ticketSetup");
const {
  botInfoSlashCommand,
  handleBotInfoSlash
} = require("../botInfo");
const {
  tcommandsSlashCommand,
  handleCommandsSlash
} = require("./tcommands");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

async function sendSlashAuditLog(guild, title, description, fields = []) {
  if (!guild) return;
  const cfg = getGuildConfig(guild.id);
  const logChannelId = cfg?.logsChannelId || cfg?.modLogChannelId;
  if (!logChannelId) return;

  const logChannel =
    guild.channels.cache.get(logChannelId) ||
    (await guild.channels.fetch(logChannelId).catch(() => null));
  if (!logChannel || !logChannel.isTextBased()) return;

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(0x0093d5)
    .setDescription(description)
    .addFields(fields)
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Audit Log` })
    .setTimestamp();

  await logChannel.send({ embeds: [embed] }).catch(() => null);
}

const slashCommands = [
  tcommandsSlashCommand,
  ticketSetupSlashCommand,
  botInfoSlashCommand,
  new SlashCommandBuilder()
    .setName("ticketpanel")
    .setDescription("Send the ticket creation panel in this channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName("add")
    .setDescription("Add a user to the current ticket")
    .addUserOption((opt) =>
      opt.setName("user").setDescription("User to add").setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("rename")
    .setDescription("Rename the current ticket channel")
    .addStringOption((opt) =>
      opt.setName("name").setDescription("New ticket channel name").setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("close")
    .setDescription("Close the current ticket and generate an HTML transcript")
    .addStringOption((opt) =>
      opt.setName("reason").setDescription("Reason for closing").setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName("claim")
    .setDescription("Claim the current ticket"),
  new SlashCommandBuilder()
    .setName("unclaim")
    .setDescription("Unclaim the current ticket (only works for the claimer)"),
  new SlashCommandBuilder()
    .setName("speak")
    .setDescription("Allow a user to write in a claimed ticket (claimer only)")
    .addUserOption((opt) =>
      opt.setName("user").setDescription("User to grant speaking permission").setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("unspeak")
    .setDescription("Set a user back to view-only in a claimed ticket (claimer only)")
    .addUserOption((opt) =>
      opt.setName("user").setDescription("User to restrict to view-only").setRequired(true)
    )
];

async function handleSlashCommand(interaction) {
  const { guild, user, member, channel, commandName: cmd } = interaction;
  if (!guild) {
    return interaction.reply({
      content: `⚠️ ${ACTIVE_BOT_NAME} slash commands can only be used inside a server.`,
      ephemeral: true
    });
  }

  if (cmd === "tcommands") {
    return handleCommandsSlash(interaction);
  }

  if (cmd === "botinfo") {
    return handleBotInfoSlash(interaction);
  }

  if (cmd === "ticketsetup") {
    return handleTicketSetupSlash(interaction);
  }

  if (cmd === "ticketpanel") {
    if (!isTicketStaff(member, channel)) {
      return interaction.reply({
        content: "❌ Only staff members can send the ticket panel.",
        ephemeral: true
      });
    }
    await channel.send(buildTicketPanelPayload(guild));
    return interaction.reply({ content: "✅ Ticket panel sent.", ephemeral: true });
  }

  if (!isTicketChannel(channel)) {
    return interaction.reply({
      content: "❌ This command can only be used inside a ticket channel.",
      ephemeral: true
    });
  }

  if (cmd === "add") {
    if (!canManageTicketMembers(member, channel)) {
      return interaction.reply({
        content: "❌ Only staff members can add users to tickets.",
        ephemeral: true
      });
    }
    const targetUser = interaction.options.getUser("user", true);
    const res = await addUserToTicket({ channel, guild, targetUser, addedBy: user });
    if (!res.ok) return interaction.reply({ content: res.error, ephemeral: true });

    const ticketData = ticketStore.tickets[channel.id];
    if (ticketData?.claimedById) {
      await channel.permissionOverwrites
        .edit(targetUser.id, {
          ViewChannel: true,
          SendMessages: false,
          ReadMessageHistory: true
        })
        .catch(() => null);

      return interaction.reply({
        content:
          `✅ Added ${targetUser} to ${channel}.\n` +
          `💡 **Reminder:** This ticket is claimed by <@${ticketData.claimedById}>, so **${targetUser.username}** is currently view-only. Run \`/speak\` or \`?speak @${targetUser.username}\` to let them write.`
      });
    }

    return interaction.reply({ content: `✅ Added ${targetUser} to ${channel}.` });
  }

  if (cmd === "rename") {
    if (!isTicketStaff(member, channel)) {
      return interaction.reply({
        content: "❌ Only staff members can rename tickets.",
        ephemeral: true
      });
    }
    const rawName = interaction.options.getString("name", true);
    const cleanName = rawName
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-_]/g, "")
      .slice(0, 90);
    if (!cleanName) {
      return interaction.reply({ content: "❌ Invalid channel name.", ephemeral: true });
    }
    const previousName = channel.name;
    await channel.setName(cleanName);

    await sendSlashAuditLog(
      guild,
      "✏️ Ticket Renamed",
      `Ticket channel renamed by ${user} (\`${user.id}\`).`,
      [
        { name: "Before", value: `\`#${previousName}\``, inline: true },
        { name: "After", value: `${channel} (\`#${cleanName}\`)`, inline: true }
      ]
    );

    return interaction.reply({ content: `✏️ Renamed ticket to **#${cleanName}**.` });
  }

  if (cmd === "close") {
    if (!isTicketStaff(member, channel)) {
      return interaction.reply({
        content: "❌ Only staff members can close tickets.",
        ephemeral: true
      });
    }
    const reason = (interaction.options.getString("reason") || "").trim() || "No reason provided";

    if (isClaimTicket(channel)) {
      channel._pendingCloseReason = reason;
      channel._pendingCloseMethod = "Slash Command";
      const vouchPayload = await buildVouchCheckPayload(channel, guild);
      return interaction.reply(vouchPayload);
    }

    await interaction.reply({ content: "🔒 Closing ticket...", ephemeral: true });
    return closeTicketChannel({
      channel,
      guild,
      closedBy: user,
      reason,
      method: "Slash Command"
    });
  }

  if (cmd === "claim") {
    if (!isTicketStaff(member, channel)) {
      return interaction.reply({
        content: "❌ Only staff members can claim tickets.",
        ephemeral: true
      });
    }
    await interaction.deferReply().catch(() => null);
    const res = await claimTicket({ channel, guild, user });
    if (!res.ok) {
      if (interaction.deferred || interaction.replied) {
        return interaction.followUp({ content: res.error, ephemeral: true }).catch(() => null);
      }
      return interaction.reply({ content: res.error, ephemeral: true }).catch(() => null);
    }

    await sendSlashAuditLog(
      guild,
      "🙋 Ticket Claimed",
      `Ticket ${channel} claimed by ${user} (\`${user.id}\`).`
    );
    if (interaction.deferred || interaction.replied) {
      return interaction.editReply({ embeds: [res.embed] }).catch(() => null);
    }
    return interaction.reply({ embeds: [res.embed] }).catch(() => null);
  }

  if (cmd === "unclaim") {
    if (!isTicketStaff(member, channel)) {
      return interaction.reply({
        content: "❌ Only staff members can manage ticket claims.",
        ephemeral: true
      });
    }
    await interaction.deferReply().catch(() => null);
    const res = await unclaimTicket({ channel, guild, user });
    if (!res.ok) {
      if (interaction.deferred || interaction.replied) {
        return interaction.followUp({ content: res.error, ephemeral: true }).catch(() => null);
      }
      return interaction.reply({ content: res.error, ephemeral: true }).catch(() => null);
    }

    await sendSlashAuditLog(
      guild,
      "🔓 Ticket Unclaimed",
      `Ticket ${channel} unclaimed by ${user} (\`${user.id}\`).`
    );
    if (interaction.deferred || interaction.replied) {
      return interaction.editReply({ content: res.content }).catch(() => null);
    }
    return interaction.reply({ content: res.content }).catch(() => null);
  }

  if (cmd === "speak" || cmd === "unspeak") {
    const targetUser = interaction.options.getUser("user", true);
    const res = await setTicketSpeaker({
      channel,
      guild,
      actor: user,
      targetUser,
      allowSpeak: cmd === "speak"
    });
    if (!res.ok) return interaction.reply({ content: res.error, ephemeral: true });

    return interaction.reply({ content: res.content });
  }
}

module.exports = {
  slashCommands,
  handleSlashCommand
};
