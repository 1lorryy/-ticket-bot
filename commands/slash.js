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
