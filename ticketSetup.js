const {
  SlashCommandBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
  ChannelType
} = require("discord.js");
const { BOT_NAME, PREFIX } = require("./config");
const {
  MAX_PANEL_BUTTONS,
  getGuildConfig,
  setGuildConfig,
  upsertGuildPanelButton,
  removeGuildPanelButton,
  resetGuildPanelButtons,
  addGuildStaffRole,
  removeGuildStaffRole,
  addGuildAdminRole,
  removeGuildAdminRole
} = require("./guildConfig");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

function hasSetupPermission(member) {
  if (!member) return false;
  return (
    member.permissions?.has(PermissionFlagsBits.Administrator) ||
    member.permissions?.has(PermissionFlagsBits.ManageGuild)
  );
}

function extractNumberFromText(str) {
  const match = String(str || "").match(/(\d+)\s*$/);
  return match ? parseInt(match[1], 10) : null;
}

function resolveGuildPrefix(cfg) {
  return cfg?.prefix || PREFIX || "?";
}

async function sendConfigAuditLog(guild, cfg, actor, summaryText) {
  if (!guild || !cfg) return;
  const logChannelId = cfg.logsChannelId || cfg.modLogChannelId || cfg.vouchLogChannelId;
  if (!logChannelId) return;

  const logChannel =
    guild.channels.cache.get(logChannelId) ||
    (await guild.channels.fetch(logChannelId).catch(() => null));
  if (!logChannel || !logChannel.isTextBased()) return;

  const embed = new EmbedBuilder()
    .setTitle("⚙️ Server Configuration Updated")
    .setColor(0x0093d5)
    .setDescription(summaryText)
    .addFields(
      {
        name: "Updated By",
        value: actor ? `${actor} (\`${actor.id}\`)` : "System",
        inline: true
      },
      {
        name: "Server Prefix",
        value: `\`${resolveGuildPrefix(cfg)}\``,
        inline: true
      }
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Audit Log` })
    .setTimestamp();

  await logChannel.send({ embeds: [embed] }).catch(() => null);
}

function formatConfigEmbed(guild, cfg) {
  const fmtChannel = (id) => (id ? `<#${id}>` : "*Not set*");
  const fmtRole = (id) => (id ? `<@&${id}>` : "*Not set*");
  const fmtRoles = (arr) =>
    Array.isArray(arr) && arr.length ? arr.map((id) => `<@&${id}>`).join(", ") : "*Not set*";
  const prefix = resolveGuildPrefix(cfg);

  const buttonLines =
    Array.isArray(cfg.panelButtons) && cfg.panelButtons.length
      ? cfg.panelButtons
          .map(
            (b) =>
              `• **Slot #${b.slot}:** ${b.emoji || ""} **${b.label}** (\`${b.style}\`${b.isClaim ? " • Claim/Vouch Check" : ""}) → Category: ${fmtChannel(b.categoryId)}`
          )
          .join("\n")
      : "*Default buttons*";

  return new EmbedBuilder()
    .setTitle(`⚙️ ${ACTIVE_BOT_NAME} — Server Setup (${guild.name})`)
    .setColor(0x0093d5)
    .setDescription(
      "Saved automatically per server and preserved across restarts and redeploys.\n\n" +
        `**1. Command Prefix:** \`${prefix}\`\n` +
        `**2. Ticket Staff Roles (Can view/manage tickets & unclaim own):** ${fmtRoles(cfg.staffRoleIds)}\n` +
        `**3. Admin+ Roles (Can unclaim ANY ticket & override chat):** ${fmtRoles(cfg.adminRoleIds)}\n` +
        `**4. New Ticket Ping Role:** ${fmtRole(cfg.pingRoleId)}\n` +
        `**5. Hoster Role (Claim tickets only):** ${fmtRole(cfg.hosterRoleId)}\n` +
        `**6. Vouch Role:** ${fmtRole(cfg.vouchRoleId)}\n` +
        `**7. Ticket / General Logs Channel:** ${fmtChannel(cfg.logsChannelId)}\n` +
        `**8. Vouch Logs Channel:** ${fmtChannel(cfg.vouchLogChannelId)}\n` +
        `**9. Mod / Config Audit Channel:** ${fmtChannel(cfg.modLogChannelId)}\n` +
        `**10. Vouch Counter Channel:** ${fmtChannel(cfg.vouchChannelId)} (\`${cfg.vouchCount ?? 0}\` vouches)\n\n` +
        `**11. Panel Buttons (${cfg.panelButtons?.length || 0}/${MAX_PANEL_BUTTONS})**\n` +
        `${buttonLines}`
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Isolated Per-Server Config` })
    .setTimestamp();
}

const ticketSetupSlashCommand = new SlashCommandBuilder()
  .setName("ticketsetup")
  .setDescription("Configure roles, panel buttons, categories, vouches, and logs for this server")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub.setName("view").setDescription("View all current settings for this server")
  )
  .addSubcommand((sub) =>
    sub
      .setName("prefix")
      .setDescription("[Prefix] Change the text command prefix (default: ?)")
      .addStringOption((opt) =>
        opt
          .setName("value")
          .setDescription("New prefix (1–6 characters, no spaces, e.g. ? or !)")
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("setbutton")
      .setDescription("[Panel Button] Create or edit a ticket button (Slot 1–5) & its category")
      .addIntegerOption((opt) =>
        opt
          .setName("slot")
          .setDescription("Which button slot are you setting? (1 to 5)")
          .setMinValue(1)
          .setMaxValue(5)
          .setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName("label")
          .setDescription("Button text & ticket channel prefix (e.g. Support, Claim, Purchases)")
          .setRequired(true)
      )
      .addChannelOption((opt) =>
        opt
          .setName("category")
          .setDescription("Which Discord Category should tickets from this button open inside?")
          .addChannelTypes(ChannelType.GuildCategory)
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("emoji")
          .setDescription("Emoji shown on the button (e.g. 🎫, 🏆, 🛒)")
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("color")
          .setDescription("Button color style")
          .setRequired(false)
          .addChoices(
            { name: "Blurple (Primary)", value: "Primary" },
            { name: "Green (Success)", value: "Success" },
            { name: "Grey (Secondary)", value: "Secondary" },
            { name: "Red (Danger)", value: "Danger" }
          )
      )
      .addStringOption((opt) =>
        opt
          .setName("description")
          .setDescription("Short explanation shown on the ticket panel embed")
          .setRequired(false)
      )
      .addBooleanOption((opt) =>
        opt
          .setName("isclaim")
          .setDescription("Is this a Prize/Giveaway Claim button? (Enables vouch check & Hoster role)")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("removebutton")
      .setDescription("[Panel Button] Remove a button slot (1–5) from the ticket panel")
      .addIntegerOption((opt) =>
        opt
          .setName("slot")
          .setDescription("Which button slot (1 to 5) do you want to remove?")
          .setMinValue(1)
          .setMaxValue(5)
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("resetpanel")
      .setDescription("[Panel Button] Reset panel title, description, and buttons back to default")
  )
  .addSubcommand((sub) =>
    sub
      .setName("paneltext")
      .setDescription("[Panel Text] Edit the main ticket panel title and header description")
      .addStringOption((opt) =>
        opt.setName("title").setDescription("New panel title").setRequired(false)
      )
      .addStringOption((opt) =>
        opt.setName("description").setDescription("New panel header description").setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("staff")
      .setDescription("[Role: Staff] Add a regular ticket staff role (can claim & unclaim own ticket)")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Role to add as ticket staff").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("removestaff")
      .setDescription("[Role: Staff] Remove a role from ticket staff")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Staff role to remove").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("adminrole")
      .setDescription("[Role: Admin+] Add a Ticket Admin role (can unclaim ANY ticket; managers cannot)")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Role to grant Admin+ ticket override").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("removeadminrole")
      .setDescription("[Role: Admin+] Remove a role from Ticket Admin+")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Admin+ role to remove").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("pingrole")
      .setDescription("[Role: Ping] Choose which role gets pinged when a new ticket opens")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Role to ping on new tickets").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("hoster")
      .setDescription("[Role: Hoster] Choose the Hoster role (only gets access to Claim tickets)")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Hoster role for claim tickets").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("vouchrole")
      .setDescription("[Role: Vouch] Choose an optional role for vouch/verifier permissions")
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Vouch role").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("logs")
      .setDescription("[Channel: Ticket Logs] Where ticket open/claim/unclaim/close logs are sent")
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Ticket & general logs channel")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("vouchlog")
      .setDescription("[Channel: Vouch Logs] Where vouch audit logs are sent")
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Vouch log channel")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("modlog")
      .setDescription("[Channel: Mod/Config Logs] Where setup & moderation audit logs are sent")
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Mod/config audit log channel")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("category")
      .setDescription("[Category] Set which category opens for Support, Claims, or Purchases")
      .addStringOption((opt) =>
        opt
          .setName("type")
          .setDescription("Which ticket type are you setting a category for?")
          .setRequired(true)
          .addChoices(
            { name: "Support", value: "support" },
            { name: "Claims", value: "claim" },
            { name: "Purchases", value: "purchases" }
          )
      )
      .addChannelOption((opt) =>
        opt
          .setName("category")
          .setDescription("Target Discord category")
          .addChannelTypes(ChannelType.GuildCategory)
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("vouch")
      .setDescription("[Vouch Counter] Set the vouch channel & starting count")
      .addChannelOption((opt) =>
        opt
          .setName("channel")
          .setDescription("Channel where members post vouches")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt
          .setName("count")
          .setDescription("Starting vouch count (optional; auto-reads from channel name if omitted)")
          .setMinValue(0)
      )
  );

async function handleTicketSetupSlash(interaction) {
  const { guild, member, user } = interaction;
  if (!hasSetupPermission(member)) {
    return interaction.reply({
      content: "❌ You need **Manage Server** or **Administrator** to use `/ticketsetup`.",
      ephemeral: true
    });
  }

  const sub = interaction.options.getSubcommand();
  const cfg = getGuildConfig(guild.id);

  if (sub === "view") {
    return interaction.reply({ embeds: [formatConfigEmbed(guild, cfg)], ephemeral: true });
  }

  if (sub === "prefix") {
    const raw = interaction.options.getString("value", true).trim();
    if (!raw || raw.length > 6 || /\s/.test(raw)) {
      return interaction.reply({
        content: "❌ Prefix must be 1–6 characters with no spaces.",
        ephemeral: true
      });
    }
    const updated = setGuildConfig(guild.id, { prefix: raw });
    await sendConfigAuditLog(guild, updated, user, `Prefix changed to \`${raw}\`.`);
    return interaction.reply({
      content: `✅ Server prefix set to \`${raw}\`.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "setbutton") {
    const slot = interaction.options.getInteger("slot", true);
    const label = interaction.options.getString("label", true);
    const category = interaction.options.getChannel("category", false);
    const emoji = interaction.options.getString("emoji", false);
    const color = interaction.options.getString("color", false);
    const description = interaction.options.getString("description", false);
    const isClaim = interaction.options.getBoolean("isclaim", false);

    const updated = upsertGuildPanelButton(guild.id, {
      slot,
      label,
      categoryId: category ? category.id : undefined,
      emoji: emoji ?? undefined,
      style: color ?? undefined,
      description: description ?? undefined,
      isClaim: typeof isClaim === "boolean" ? isClaim : undefined
    });

    await sendConfigAuditLog(
      guild,
      updated,
      user,
      `Updated panel button **#${slot}** to **${label}**${category ? ` (category: **${category.name}**)` : ""}.`
    );

    return interaction.reply({
      content: `✅ Saved panel button **#${slot}** (**${label}**). Re-send \`/ticketpanel\` anytime to post the updated panel.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "removebutton") {
    const slot = interaction.options.getInteger("slot", true);
    try {
      const updated = removeGuildPanelButton(guild.id, slot);
      await sendConfigAuditLog(guild, updated, user, `Removed panel button **#${slot}**.`);
      return interaction.reply({
        content: `✅ Removed button **#${slot}** from this server's ticket panel.`,
        embeds: [formatConfigEmbed(guild, updated)],
        ephemeral: true
      });
    } catch (err) {
      return interaction.reply({ content: `❌ ${err.message}`, ephemeral: true });
    }
  }

  if (sub === "resetpanel") {
    const updated = resetGuildPanelButtons(guild.id);
    await sendConfigAuditLog(guild, updated, user, "Reset ticket panel buttons to default.");
    return interaction.reply({
      content: "✅ Reset panel buttons and text back to default.",
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "paneltext") {
    const title = interaction.options.getString("title", false);
    const description = interaction.options.getString("description", false);
    const updated = setGuildConfig(guild.id, {
      ...(title !== null ? { panelTitle: title.trim() || null } : {}),
      ...(description !== null ? { panelDescription: description.trim() || null } : {})
    });
    await sendConfigAuditLog(guild, updated, user, "Updated ticket panel title/description.");
    return interaction.reply({
      content: "✅ Updated ticket panel text.",
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "staff") {
    const role = interaction.options.getRole("role", true);
    const updated = addGuildStaffRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, user, `Added staff role ${role} (\`${role.id}\`).`);
    return interaction.reply({
      content: `✅ Added ${role} to ticket staff roles (can claim & unclaim their own ticket).`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "removestaff") {
    const role = interaction.options.getRole("role", true);
    const updated = removeGuildStaffRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, user, `Removed staff role ${role} (\`${role.id}\`).`);
    return interaction.reply({
      content: `✅ Removed ${role} from ticket staff roles.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "adminrole") {
    const role = interaction.options.getRole("role", true);
    const updated = addGuildAdminRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, user, `Added Admin+ ticket role ${role} (\`${role.id}\`).`);
    return interaction.reply({
      content: `✅ Added ${role} as a **Ticket Admin+** role (can unclaim any ticket & manage speakers; managers cannot).`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "removeadminrole") {
    const role = interaction.options.getRole("role", true);
    const updated = removeGuildAdminRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, user, `Removed Admin+ ticket role ${role} (\`${role.id}\`).`);
    return interaction.reply({
      content: `✅ Removed ${role} from Ticket Admin+ roles.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "pingrole") {
    const role = interaction.options.getRole("role", true);
    const updated = setGuildConfig(guild.id, { pingRoleId: role.id });
    await sendConfigAuditLog(guild, updated, user, `Set ticket ping role to ${role} (\`${role.id}\`).`);
    return interaction.reply({
      content: `✅ Set ticket ping role to ${role}.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "hoster") {
    const role = interaction.options.getRole("role", true);
    const updated = setGuildConfig(guild.id, { hosterRoleId: role.id });
    await sendConfigAuditLog(
      guild,
      updated,
      user,
      `Set Hoster role to ${role} (\`${role.id}\`) for Claim tickets.`
    );
    return interaction.reply({
      content: `✅ Set Hoster role to ${role} (scoped strictly to Claim tickets).`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "vouchrole") {
    const role = interaction.options.getRole("role", true);
    const updated = setGuildConfig(guild.id, { vouchRoleId: role.id });
    await sendConfigAuditLog(guild, updated, user, `Set vouch role to ${role} (\`${role.id}\`).`);
    return interaction.reply({
      content: `✅ Set vouch role to ${role}.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "logs") {
    const ch = interaction.options.getChannel("channel", true);
    const updated = setGuildConfig(guild.id, { logsChannelId: ch.id });
    await sendConfigAuditLog(guild, updated, user, `Set ticket/general logs channel to ${ch}.`);
    return interaction.reply({
      content: `✅ Set ticket/general logs channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "vouchlog") {
    const ch = interaction.options.getChannel("channel", true);
    const updated = setGuildConfig(guild.id, { vouchLogChannelId: ch.id });
    await sendConfigAuditLog(guild, updated, user, `Set vouch log channel to ${ch}.`);
    return interaction.reply({
      content: `✅ Set vouch log channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "modlog") {
    const ch = interaction.options.getChannel("channel", true);
    const updated = setGuildConfig(guild.id, { modLogChannelId: ch.id });
    await sendConfigAuditLog(guild, updated, user, `Set mod/audit log channel to ${ch}.`);
    return interaction.reply({
      content: `✅ Set mod/audit log channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "category") {
    const type = interaction.options.getString("type", true);
    const cat = interaction.options.getChannel("category", true);
    const updated = setGuildConfig(guild.id, {
      categories: { [type]: cat.id }
    });
    await sendConfigAuditLog(
      guild,
      updated,
      user,
      `Set **${type}** ticket category to **${cat.name}** (\`${cat.id}\`).`
    );
    return interaction.reply({
      content: `✅ Set **${type}** ticket category to **${cat.name}**.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "vouch") {
    const ch = interaction.options.getChannel("channel", true);
    const providedCount = interaction.options.getInteger("count");
    const detectedCount =
      typeof providedCount === "number"
        ? providedCount
        : (extractNumberFromText(ch.name) ?? cfg.vouchCount ?? 0);

    const updated = setGuildConfig(guild.id, {
      vouchChannelId: ch.id,
      vouchCount: detectedCount,
      lastRenamedVouchCount: detectedCount
    });
    await sendConfigAuditLog(
      guild,
      updated,
      user,
      `Set vouch channel to ${ch} with count **${detectedCount}**.`
    );

    return interaction.reply({
      content: `✅ Vouch channel set to ${ch} with starting count **${detectedCount}**.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }
}

async function handleTicketSetupPrefix(message, args) {
  const { guild, member, channel, author } = message;
  if (!guild) return false;

  if (!hasSetupPermission(member)) {
    await message.reply("❌ You need **Manage Server** or **Administrator** to use setup commands.");
    return true;
  }

  const sub = (args[0] || "view").toLowerCase();
  const cfg = getGuildConfig(guild.id);
  const p = resolveGuildPrefix(cfg);

  if (sub === "view") {
    await message.reply({ embeds: [formatConfigEmbed(guild, cfg)] });
    return true;
  }

  if (sub === "prefix") {
    const raw = (args[1] || "").trim();
    if (!raw || raw.length > 6 || /\s/.test(raw)) {
      await message.reply(`❌ Usage: \`${p}tsetup prefix <1-6 chars>\``);
      return true;
    }
    const updated = setGuildConfig(guild.id, { prefix: raw });
    await sendConfigAuditLog(guild, updated, author, `Prefix changed to \`${raw}\`.`);
    await message.reply({
      content: `✅ Server prefix set to \`${raw}\`.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "setbutton" || sub === "button") {
    const slot = parseInt(args[1], 10);
    const label = args[2];
    if (!slot || slot < 1 || slot > 5 || !label) {
      await message.reply(
        `❌ Usage: \`${p}tsetup setbutton <1-5> <Label> [categoryId] [emoji] [Primary|Success|Secondary|Danger] [description...]\``
      );
      return true;
    }

    const rawCatId = args[3]?.replace(/[<#>]/g, "");
    const cat = rawCatId && /^\d{17,20}$/.test(rawCatId) ? guild.channels.cache.get(rawCatId) : null;
    const nextIdx = cat ? 4 : 3;

    let emoji = null;
    let style = null;
    let descStart = nextIdx;

    if (args[descStart] && !["Primary", "Secondary", "Success", "Danger"].includes(args[descStart])) {
      emoji = args[descStart];
      descStart++;
    }
    if (args[descStart] && ["Primary", "Secondary", "Success", "Danger"].includes(args[descStart])) {
      style = args[descStart];
      descStart++;
    }
    const description = args.slice(descStart).join(" ").trim() || undefined;

    const updated = upsertGuildPanelButton(guild.id, {
      slot,
      label,
      categoryId: cat ? cat.id : undefined,
      emoji: emoji ?? undefined,
      style: style ?? undefined,
      description
    });

    await sendConfigAuditLog(
      guild,
      updated,
      author,
      `Updated panel button **#${slot}** to **${label}**.`
    );
    await message.reply({
      content: `✅ Saved panel button **#${slot}** (**${label}**). Run \`${p}ticketpanel\` to post the updated panel.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "removebutton") {
    const slot = parseInt(args[1], 10);
    if (!slot || slot < 1 || slot > 5) {
      await message.reply(`❌ Usage: \`${p}tsetup removebutton <1-5>\``);
      return true;
    }
    try {
      const updated = removeGuildPanelButton(guild.id, slot);
      await sendConfigAuditLog(guild, updated, author, `Removed panel button **#${slot}**.`);
      await message.reply({
        content: `✅ Removed button **#${slot}** from this server's ticket panel.`,
        embeds: [formatConfigEmbed(guild, updated)]
      });
    } catch (err) {
      await message.reply(`❌ ${err.message}`);
    }
    return true;
  }

  if (sub === "resetpanel") {
    const updated = resetGuildPanelButtons(guild.id);
    await sendConfigAuditLog(guild, updated, author, "Reset ticket panel buttons to default.");
    await message.reply({
      content: "✅ Reset panel buttons and text back to default.",
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "staff") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup staff @Role\``);
      return true;
    }
    const updated = addGuildStaffRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, author, `Added staff role ${role} (\`${role.id}\`).`);
    await message.reply({
      content: `✅ Added ${role} as ticket staff (can claim & unclaim their own ticket).`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "removestaff") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup removestaff @Role\``);
      return true;
    }
    const updated = removeGuildStaffRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, author, `Removed staff role ${role} (\`${role.id}\`).`);
    await message.reply({
      content: `✅ Removed ${role} from ticket staff roles.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "adminrole" || sub === "admin") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup adminrole @Role\``);
      return true;
    }
    const updated = addGuildAdminRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, author, `Added Admin+ ticket role ${role} (\`${role.id}\`).`);
    await message.reply({
      content: `✅ Added ${role} as a **Ticket Admin+** role (can unclaim any ticket & manage speakers; managers cannot).`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "removeadminrole" || sub === "removeadmin") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup removeadminrole @Role\``);
      return true;
    }
    const updated = removeGuildAdminRole(guild.id, role.id);
    await sendConfigAuditLog(guild, updated, author, `Removed Admin+ ticket role ${role} (\`${role.id}\`).`);
    await message.reply({
      content: `✅ Removed ${role} from Ticket Admin+ roles.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "pingrole") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup pingrole @Role\``);
      return true;
    }
    const updated = setGuildConfig(guild.id, { pingRoleId: role.id });
    await sendConfigAuditLog(guild, updated, author, `Set ticket ping role to ${role} (\`${role.id}\`).`);
    await message.reply({
      content: `✅ Set ticket ping role to ${role}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "hoster") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup hoster @Role\``);
      return true;
    }
    const updated = setGuildConfig(guild.id, { hosterRoleId: role.id });
    await sendConfigAuditLog(
      guild,
      updated,
      author,
      `Set Hoster role to ${role} (\`${role.id}\`) for Claim tickets.`
    );
    await message.reply({
      content: `✅ Set Hoster role to ${role}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "vouchrole") {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[1]);
    if (!role) {
      await message.reply(`❌ Usage: \`${p}tsetup vouchrole @Role\``);
      return true;
    }
    const updated = setGuildConfig(guild.id, { vouchRoleId: role.id });
    await sendConfigAuditLog(guild, updated, author, `Set vouch role to ${role} (\`${role.id}\`).`);
    await message.reply({
      content: `✅ Set vouch role to ${role}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "logs") {
    const ch = message.mentions.channels.first() || guild.channels.cache.get(args[1]) || channel;
    const updated = setGuildConfig(guild.id, { logsChannelId: ch.id });
    await sendConfigAuditLog(guild, updated, author, `Set ticket/general logs channel to ${ch}.`);
    await message.reply({
      content: `✅ Set ticket logs channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "vouchlog") {
    const ch = message.mentions.channels.first() || guild.channels.cache.get(args[1]) || channel;
    const updated = setGuildConfig(guild.id, { vouchLogChannelId: ch.id });
    await sendConfigAuditLog(guild, updated, author, `Set vouch log channel to ${ch}.`);
    await message.reply({
      content: `✅ Set vouch log channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "modlog") {
    const ch = message.mentions.channels.first() || guild.channels.cache.get(args[1]) || channel;
    const updated = setGuildConfig(guild.id, { modLogChannelId: ch.id });
    await sendConfigAuditLog(guild, updated, author, `Set mod/audit log channel to ${ch}.`);
    await message.reply({
      content: `✅ Set mod/audit log channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "category") {
    const type = (args[1] || "").toLowerCase();
    const catId = args[2]?.replace(/[<#>]/g, "");
    const cat = guild.channels.cache.get(catId);
    if (!["support", "claim", "purchases"].includes(type) || !cat || cat.type !== ChannelType.GuildCategory) {
      await message.reply(`❌ Usage: \`${p}tsetup category <support|claim|purchases> <categoryId>\``);
      return true;
    }
    const updated = setGuildConfig(guild.id, { categories: { [type]: cat.id } });
    await sendConfigAuditLog(
      guild,
      updated,
      author,
      `Set **${type}** category to **${cat.name}** (\`${cat.id}\`).`
    );
    await message.reply({
      content: `✅ Set **${type}** category to **${cat.name}**.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "vouch") {
    const ch = message.mentions.channels.first() || guild.channels.cache.get(args[1]) || channel;
    const explicitNum = args.slice(1).find((a) => /^\d+$/.test(a));
    const count = explicitNum
      ? parseInt(explicitNum, 10)
      : (extractNumberFromText(ch.name) ?? cfg.vouchCount ?? 0);

    const updated = setGuildConfig(guild.id, {
      vouchChannelId: ch.id,
      vouchCount: count,
      lastRenamedVouchCount: count
    });
    await sendConfigAuditLog(
      guild,
      updated,
      author,
      `Set vouch channel to ${ch} with count **${count}**.`
    );
    await message.reply({
      content: `✅ Vouch channel set to ${ch} with count **${count}**.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  await message.reply(
    `ℹ️ Run \`${p}tsetup view\` to see all current settings and subcommands.`
  );
  return true;
}

module.exports = {
  ticketSetupSlashCommand,
  handleTicketSetupSlash,
  handleTicketSetupPrefix
};
