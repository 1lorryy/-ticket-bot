const {
  Client,
  GatewayIntentBits,
  Partials,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  EmbedBuilder,
  REST,
  Routes
} = require("discord.js");
const { TOKEN, CLIENT_ID, BOT_NAME, saveTickets } = require("./config");
const { getGuildConfig, persistStoreSafely } = require("./guildConfig");
const { isTicketStaff } = require("./permissions");
const {
  claimTicket,
  unclaimTicket,
  isClaimTicket,
  buildVouchCheckPayload,
  handleVouchCheckButton
} = require("./claims");
const { closeTicketChannel } = require("./transcript");
const { createTicketChannel } = require("./panel");
const { handleTicketSetupComponent } = require("./ticketSetup");
const { slashCommands, handleSlashCommand } = require("./commands/slash");
const { handlePrefixCommand } = require("./commands/prefix");
const { handleCommandsButton } = require("./commands/tcommands");
const { handleVouchMessage } = require("./vouchCounter");
const { startDashboard } = require("./dashboard");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

function resolvePanelOpenType(customId) {
  if (!customId || !customId.startsWith("tkt_open_")) return null;
  const raw = customId.slice("tkt_open_".length).trim();
  if (!raw) return null;

  if (raw === "support") return "support";
  if (raw === "claim" || raw === "claims") return "claim";
  if (raw === "purchases" || raw === "purchase") return "purchases";

  // Supports custom panel buttons like btn_4_billing or btn_5_partner
  return customId;
}

async function sendGuildAuditLog(guild, embed) {
  if (!guild || !embed) return;
  try {
    const cfg = getGuildConfig(guild.id);
    const logChannelId = cfg?.logsChannelId || cfg?.vouchLogChannelId || cfg?.modLogChannelId;
    if (!logChannelId) return;

    const channel =
      guild.channels.cache.get(logChannelId) ||
      (await guild.channels.fetch(logChannelId).catch(() => null));
    if (channel && channel.isTextBased()) {
      await channel.send({ embeds: [embed] }).catch(() => null);
    }
  } catch (err) {
    console.error("❌ Failed to dispatch guild audit log:", err);
  }
}

async function registerSlashCommands() {
  if (!TOKEN || !CLIENT_ID) {
    console.warn("⚠️ Bot token or client ID not set — skipping global slash command registration.");
    return;
  }
  const rest = new REST({ version: "10" }).setToken(TOKEN);
  try {
    const body = Array.isArray(slashCommands)
      ? slashCommands.map((cmd) => (typeof cmd.toJSON === "function" ? cmd.toJSON() : cmd))
      : [];
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body });
    console.log(`✅ Registered ${body.length} global slash commands for ${ACTIVE_BOT_NAME}.`);
  } catch (err) {
    console.error("❌ Failed to register slash commands:", err);
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ],
  partials: [Partials.Channel, Partials.Message]
});

client.once("clientReady", async () => {
  console.log(`🌐 ${ACTIVE_BOT_NAME} online as ${client.user.tag}`);

  // Ensure every joined server has an initialized isolated config entry
  for (const [, guild] of client.guilds.cache) {
    getGuildConfig(guild.id);
  }
  persistStoreSafely();
  startDashboard(client);

  await registerSlashCommands();
});

// Keep backwards compatibility if an older discord.js version fires "ready"
client.once("ready", async () => {
  if (client.listenerCount("clientReady") === 0) {
    console.log(`🌐 ${ACTIVE_BOT_NAME} online as ${client.user.tag}`);
    for (const [, guild] of client.guilds.cache) {
      getGuildConfig(guild.id);
    }
    persistStoreSafely();
    await registerSlashCommands();
  }
});

client.on("guildCreate", async (guild) => {
  const cfg = getGuildConfig(guild.id);
  console.log(`➕ Joined guild "${guild.name}" (${guild.id}) — isolated config initialized.`);

  await sendGuildAuditLog(
    guild,
    new EmbedBuilder()
      .setTitle("🌐 Bot Initialized in Server")
      .setColor(0x0093d5)
      .setDescription(
        `**${ACTIVE_BOT_NAME}** is ready and using isolated per-server settings.\n` +
          `• **Default Prefix:** \`${cfg.prefix}\`\n` +
          `• Use \`/ticketsetup panel\` or \`${cfg.prefix}tsetup panel\` to open the interactive setup menu.\n` +
          `• Use \`/tcommands\` or \`${cfg.prefix}tcommands\` to browse all commands.`
      )
      .setFooter({ text: ACTIVE_BOT_NAME })
      .setTimestamp()
  );
});

client.on("interactionCreate", async (interaction) => {
  try {
    const { guild, user, member, channel } = interaction;
    if (!guild) {
      if (interaction.isRepliable()) {
        await interaction
          .reply({ content: `⚠️ ${ACTIVE_BOT_NAME} commands work inside servers.`, ephemeral: true })
          .catch(() => null);
      }
      return;
    }

    // Ensure guild config exists before handling any interaction
    getGuildConfig(guild.id);

    if (interaction.isChatInputCommand()) {
      return await handleSlashCommand(interaction);
    }

    if (await handleTicketSetupComponent(interaction)) {
      return;
    }

    if (interaction.isButton()) {
      if (await handleCommandsButton(interaction)) {
        return;
      }
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId === "tkt_close_reason_modal"
    ) {
      if (!isTicketStaff(member, channel)) {
        return interaction.reply({
          content: "❌ Only staff members can close tickets.",
          ephemeral: true
        });
      }
      const reason =
        interaction.fields.getTextInputValue("close_reason").trim() ||
        "No reason provided";

      if (isClaimTicket(channel)) {
        channel._pendingCloseReason = reason;
        channel._pendingCloseMethod = "Close With Reason";
        const vouchPayload = await buildVouchCheckPayload(channel, guild);
        return interaction.reply(vouchPayload);
      }

      await interaction.deferUpdate().catch(() => null);

      return await closeTicketChannel({
        channel,
        guild,
        closedBy: user,
        reason,
        method: "Close With Reason"
      });
    }

    if (interaction.isButton() && interaction.customId.startsWith("tkt_")) {
      const id = interaction.customId.toLowerCase();

      if (id === "tkt_vouch_yes" || id === "tkt_vouch_no") {
        if (!isTicketStaff(member, channel)) {
          return interaction.reply({
            content: "❌ Only staff members can respond to the vouch check.",
            ephemeral: true
          });
        }
        return await handleVouchCheckButton({
          interaction,
          closeTicketChannel
        });
      }

      if (id === "tkt_close") {
        if (!isTicketStaff(member, channel)) {
          return interaction.reply({
            content: "❌ Only staff members can close tickets.",
            ephemeral: true
          });
        }

        if (isClaimTicket(channel)) {
          channel._pendingCloseReason = "Closed via Close button";
          channel._pendingCloseMethod = "Close Button";
          const vouchPayload = await buildVouchCheckPayload(channel, guild);
          return interaction.reply(vouchPayload);
        }

        return await closeTicketChannel({
          channel,
          guild,
          closedBy: user,
          reason: "Closed via Close button",
          method: "Close Button"
        });
      }

      if (id === "tkt_close_reason") {
        if (!isTicketStaff(member, channel)) {
          return interaction.reply({
            content: "❌ Only staff members can close tickets.",
            ephemeral: true
          });
        }
        const modal = new ModalBuilder()
          .setCustomId("tkt_close_reason_modal")
          .setTitle("Close Ticket");

        const reasonInput = new TextInputBuilder()
          .setCustomId("close_reason")
          .setLabel("Reason for closing")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
        return interaction.showModal(modal);
      }

      if (id === "tkt_claim") {
        if (!isTicketStaff(member, channel)) {
          return interaction.reply({
            content: "❌ Only staff members can claim tickets.",
            ephemeral: true
          });
        }
        await interaction.deferUpdate().catch(() => null);
        const res = await claimTicket({ channel, guild, user });
        if (!res.ok) {
          return interaction.followUp({ content: res.error, ephemeral: true }).catch(() => null);
        }
        return channel.send({ embeds: [res.embed] }).catch(() => null);
      }

      if (id === "tkt_unclaim") {
        if (!isTicketStaff(member, channel)) {
          return interaction.reply({
            content: "❌ Only staff members can manage ticket claims.",
            ephemeral: true
          });
        }
        await interaction.deferUpdate().catch(() => null);
        const res = await unclaimTicket({ channel, guild, user });
        if (!res.ok) {
          return interaction.followUp({ content: res.error, ephemeral: true }).catch(() => null);
        }
        return channel.send({ content: res.content }).catch(() => null);
      }

      const panelType = resolvePanelOpenType(id);
      if (!panelType) return;

      await interaction.deferReply({ ephemeral: true });
      const ticketChannel = await createTicketChannel({ guild, user, type: panelType });

      if (ticketChannel) {
        const logLabel = ticketChannel.name.split("-")[0] || panelType;
        await sendGuildAuditLog(
          guild,
          new EmbedBuilder()
            .setTitle("🎫 Ticket Created")
            .setColor(0x23a559)
            .addFields(
              { name: "Type", value: `\`${logLabel}\``, inline: true },
              { name: "Opened By", value: `${user} (\`${user.id}\`)`, inline: true },
              { name: "Channel", value: `${ticketChannel}`, inline: true }
            )
            .setFooter({ text: `${ACTIVE_BOT_NAME} • Audit Log` })
            .setTimestamp()
        );
      }

      return interaction.editReply({
        content: ticketChannel
          ? `✅ Your ticket has been created: ${ticketChannel}`
          : "❌ Could not create your ticket. Please check category and bot permissions."
      });
    }
  } catch (err) {
    console.error("❌ Interaction handler error:", err);
    if (interaction?.isRepliable?.()) {
      const payload = { content: "❌ Something went wrong handling that action.", ephemeral: true };
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(payload).catch(() => null);
      } else {
        await interaction.reply(payload).catch(() => null);
      }
    }
  }
});

client.on("messageCreate", async (message) => {
  if (!message || message.author?.bot || !message.guild) return;

  getGuildConfig(message.guild.id);

  await handleVouchMessage(message).catch((err) => {
    console.error("❌ Vouch counter error:", err);
  });

  await Promise.resolve(handlePrefixCommand(message, client)).catch((err) => {
    console.error("❌ Prefix command error:", err);
  });
});

client.on("error", (err) => {
  console.error("❌ Discord client error:", err);
});

// ================= CRASH & REDEPLOY RESILIENCE =================
function flushDataOnExit(signal) {
  console.log(`💾 Received ${signal || "shutdown"} — saving data before exit...`);
  try {
    if (typeof saveTickets === "function") saveTickets();
    persistStoreSafely();
  } catch (err) {
    console.error("❌ Error flushing data on shutdown:", err);
  }
}

process.on("unhandledRejection", (reason) => {
  console.error("❌ Unhandled Promise Rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("❌ Uncaught Exception:", err);
  flushDataOnExit("uncaughtException");
});

process.on("SIGTERM", () => {
  flushDataOnExit("SIGTERM");
  process.exit(0);
});

process.on("SIGINT", () => {
  flushDataOnExit("SIGINT");
  process.exit(0);
});

const AUTH_TOKEN = TOKEN || process.env.DISCORD_TOKEN;
if (!AUTH_TOKEN) {
  console.error("❌ Missing bot token environment variable (TICKET_BOT_TOKEN or DISCORD_TOKEN).");
  process.exit(1);
}

client.login(AUTH_TOKEN).catch((err) => {
  console.error("❌ Failed to log in to Discord:", err);
  process.exit(1);
});
