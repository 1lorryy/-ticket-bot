const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
  ChannelType
} = require("discord.js");
const { BOT_NAME, PREFIX } = require("./config");
const {
  MAX_PANEL_BUTTONS,
  slugifyType,
  getGuildConfig,
  setGuildConfig,
  upsertGuildPanelButton,
  removeGuildPanelButton,
  resetGuildPanelButtons,
  addGuildStaffRole,
  removeGuildStaffRole,
  addGuildAdminRole,
  removeGuildAdminRole,
  persistStoreSafely
} = require("./guildConfig");
const { buildTicketPanelPayload } = require("./panel");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

// In-memory UI state per admin user (keyed by `${guildId}:${userId}`)
const setupSessions = new Map();

function getSession(guildId, userId) {
  const key = `${guildId}:${userId}`;
  if (!setupSessions.has(key)) {
    setupSessions.set(key, { tab: "overview", selectedSlot: 1 });
  }
  return setupSessions.get(key);
}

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

function autosaveGuild(guildId) {
  getGuildConfig(guildId);
  persistStoreSafely();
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
      "Autosaved per server across restarts and redeploys.\n\n" +
        `**1. Command Prefix:** \`${prefix}\`\n` +
        `**2. Ticket Staff Roles (View/manage & unclaim own):** ${fmtRoles(cfg.staffRoleIds)}\n` +
        `**3. Admin+ Roles (Unclaim ANY ticket & override chat):** ${fmtRoles(cfg.adminRoleIds)}\n` +
        `**4. New Ticket Ping Role:** ${fmtRole(cfg.pingRoleId)}\n` +
        `**5. Hoster Role (Claim tickets only):** ${fmtRole(cfg.hosterRoleId)}\n` +
        `**6. Vouch Role:** ${fmtRole(cfg.vouchRoleId)}\n` +
        `**7. Ticket / General Logs Channel:** ${fmtChannel(cfg.logsChannelId)}\n` +
        `**8. Vouch Logs Channel:** ${fmtChannel(cfg.vouchLogChannelId)}\n` +
        `**9. Mod / Config Audit Channel:** ${fmtChannel(cfg.modLogChannelId)}\n` +
        `**10. Vouch Counter Channel:** ${fmtChannel(cfg.vouchChannelId)} (\`${cfg.vouchCount ?? 0}\` vouches)\n\n` +
        `**11. Panel Buttons & Custom Types (${cfg.panelButtons?.length || 0}/${MAX_PANEL_BUTTONS})**\n` +
        `${buttonLines}`
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Autosaved Per-Server Config` })
    .setTimestamp();
}

function buildInteractiveSetupPayload(guild, userId, statusNote = null) {
  const cfg = getGuildConfig(guild.id);
  const session = getSession(guild.id, userId);
  const tab = session.tab || "overview";
  const buttons = Array.isArray(cfg.panelButtons) ? cfg.panelButtons : [];
  const selectedBtn =
    buttons.find((b) => b.slot === session.selectedSlot) || buttons[0] || {
      slot: 1,
      id: "support",
      label: "Support",
      emoji: "🛠️",
      style: "Primary",
      categoryId: null,
      isClaim: false
    };

  const fmtCh = (id) => (id ? `<#${id}>` : "⚠️ *Not set*");
  const fmtR = (id) => (id ? `<@&${id}>` : "⚠️ *Not set*");
  const fmtRs = (arr) =>
    Array.isArray(arr) && arr.length ? arr.map((id) => `<@&${id}>`).join(", ") : "⚠️ *Not set*";

  const embed = new EmbedBuilder()
    .setTitle(`🎛️ ${ACTIVE_BOT_NAME} — Interactive Setup (${guild.name})`)
    .setColor(0x0093d5);

  if (tab === "overview") {
    const btnSummary = buttons.length
      ? buttons
          .map(
            (b) =>
              `• **#${b.slot}** ${b.emoji || ""} **${b.label}** (\`${b.style}\`${b.isClaim ? " • Vouch Check" : ""}) → ${fmtCh(b.categoryId)}`
          )
          .join("\n")
      : "*None yet*";

    embed.setDescription(
      `Switch tabs below to customize roles, categories, or custom ticket options. Every change **autosaves**.\n\n` +
        `**Prefix:** \`${resolveGuildPrefix(cfg)}\`\n` +
        `**Staff Roles:** ${fmtRs(cfg.staffRoleIds)}\n` +
        `**Admin+ Roles:** ${fmtRs(cfg.adminRoleIds)}\n` +
        `**Ping Role:** ${fmtR(cfg.pingRoleId)} | **Hoster:** ${fmtR(cfg.hosterRoleId)}\n` +
        `**Logs Channel:** ${fmtCh(cfg.logsChannelId)} | **Vouch Channel:** ${fmtCh(cfg.vouchChannelId)}\n\n` +
        `**Custom Ticket Options (${buttons.length}/${MAX_PANEL_BUTTONS}):**\n${btnSummary}`
    );
  } else if (tab === "roles") {
    embed.setDescription(
      `Use the role menus below to assign roles for **${guild.name}**. Selections **autosave** immediately.\n\n` +
        `• **Staff Roles:** ${fmtRs(cfg.staffRoleIds)}\n` +
        `• **Admin+ Roles (can unclaim any ticket):** ${fmtRs(cfg.adminRoleIds)}\n` +
        `• **New Ticket Ping Role:** ${fmtR(cfg.pingRoleId)}\n` +
        `• **Hoster Role (claim tickets):** ${fmtR(cfg.hosterRoleId)}`
    );
  } else if (tab === "channels") {
    embed.setDescription(
      `Pick channels and categories for **${guild.name}**. Selections **autosave** immediately.\n\n` +
        `• **Ticket / Audit Logs:** ${fmtCh(cfg.logsChannelId)}\n` +
        `• **Vouch Counter Channel:** ${fmtCh(cfg.vouchChannelId)}\n` +
        `• **Selected Option (#${selectedBtn.slot} — ${selectedBtn.label}) Category:** ${fmtCh(selectedBtn.categoryId)}`
    );
  } else if (tab === "panel") {
    const optList = buttons
      .map(
        (b) =>
          `**Slot #${b.slot}:** ${b.emoji || "🎫"} **${b.label}** (\`id: ${b.id}\`, \`${b.style}\`, claim/vouch: \`${b.isClaim ? "ON" : "OFF"}\`) → ${fmtCh(b.categoryId)}`
      )
      .join("\n");

    embed.setDescription(
      `Create or customize your own ticket options/categories for this server. Changes **autosave** right away.\n\n` +
        `**Panel Title:** ${cfg.panelTitle || `*Default (🎫 ${ACTIVE_BOT_NAME} — Ticket Center)*`}\n` +
        `**Active Slot:** **#${selectedBtn.slot} (${selectedBtn.label})**\n\n` +
        `${optList || "*No options configured*"}\n\n` +
        `*Tip: Click **Add / Edit Option** to type any custom button name (like Middleman, Report, Appeal, Claims) and channel description.*`
    );
  }

  embed.setFooter({
    text: statusNote
      ? `💾 Autosaved • ${statusNote}`
      : `💾 Autosaved • ${ACTIVE_BOT_NAME} Setup`
  });

  const tabMenu = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("tsetup_tab_select")
      .setPlaceholder("Switch Setup Tab...")
      .addOptions(
        {
          label: "Overview & Quick Setup",
          value: "overview",
          emoji: "🏠",
          default: tab === "overview"
        },
        {
          label: "Roles & Permissions",
          value: "roles",
          emoji: "🛡️",
          default: tab === "roles"
        },
        {
          label: "Categories & Channels",
          value: "channels",
          emoji: "📁",
          default: tab === "channels"
        },
        {
          label: "Custom Panel & Options",
          value: "panel",
          emoji: "🎨",
          default: tab === "panel"
        }
      )
  );

  const rows = [tabMenu];

  if (tab === "overview") {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("tsetup_quick_init")
          .setLabel("Quick Auto-Setup (Category + Logs)")
          .setEmoji("⚡")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId("tsetup_modal_prefix")
          .setLabel("Set Prefix")
          .setEmoji("🔤")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId("tsetup_post_panel")
          .setLabel("Post Panel Here")
          .setEmoji("📨")
          .setStyle(ButtonStyle.Primary)
      )
    );
  } else if (tab === "roles") {
    rows.push(
      new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId("tsetup_roles_staff")
          .setPlaceholder("Select Staff Roles (multi-select)...")
          .setMinValues(0)
          .setMaxValues(10)
      ),
      new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId("tsetup_roles_admin")
          .setPlaceholder("Select Admin+ Roles (can unclaim any ticket)...")
          .setMinValues(0)
          .setMaxValues(10)
      ),
      new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId("tsetup_roles_ping")
          .setPlaceholder("Select New Ticket Ping Role...")
          .setMinValues(0)
          .setMaxValues(1)
      ),
      new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId("tsetup_roles_hoster")
          .setPlaceholder("Select Hoster Role (for claim tickets)...")
          .setMinValues(0)
          .setMaxValues(1)
      )
    );
  } else if (tab === "channels") {
    if (buttons.length > 0) {
      rows.push(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId("tsetup_select_slot")
            .setPlaceholder("Pick Ticket Option to set its Category...")
            .addOptions(
              buttons.map((b) => ({
                label: `#${b.slot} — ${b.label}`,
                value: String(b.slot),
                emoji: b.emoji || "🎫",
                default: b.slot === selectedBtn.slot
              }))
            )
        )
      );
    }
    rows.push(
      new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId("tsetup_ch_category")
          .setPlaceholder(`Category for #${selectedBtn.slot} (${selectedBtn.label})...`)
          .setChannelTypes(ChannelType.GuildCategory)
          .setMinValues(0)
          .setMaxValues(1)
      ),
      new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId("tsetup_ch_logs")
          .setPlaceholder("Select Ticket / Audit Logs Channel...")
          .setChannelTypes(ChannelType.GuildText)
          .setMinValues(0)
          .setMaxValues(1)
      ),
      new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId("tsetup_ch_vouch")
          .setPlaceholder("Select Vouch Counter Channel...")
          .setChannelTypes(ChannelType.GuildText)
          .setMinValues(0)
          .setMaxValues(1)
      )
    );
  } else if (tab === "panel") {
    if (buttons.length > 0) {
      rows.push(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId("tsetup_select_slot")
            .setPlaceholder("Select Option Slot to Edit / Toggle...")
            .addOptions(
              buttons.map((b) => ({
                label: `#${b.slot} — ${b.label} (${b.style})`,
                value: String(b.slot),
                emoji: b.emoji || "🎫",
                default: b.slot === selectedBtn.slot
              }))
            )
        )
      );
    }
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("tsetup_modal_option")
          .setLabel("Add / Edit Option")
          .setEmoji("✏️")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId("tsetup_cycle_color")
          .setLabel(`Color: ${selectedBtn.style}`)
          .setEmoji("🎨")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId("tsetup_toggle_claim")
          .setLabel(`Vouch Check: ${selectedBtn.isClaim ? "ON" : "OFF"}`)
          .setEmoji("🎟️")
          .setStyle(selectedBtn.isClaim ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId("tsetup_remove_slot")
          .setLabel("Remove Slot")
          .setEmoji("🗑️")
          .setStyle(ButtonStyle.Danger)
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("tsetup_modal_paneltext")
          .setLabel("Edit Panel Title & Text")
          .setEmoji("📝")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId("tsetup_post_panel")
          .setLabel("Post Panel Here")
          .setEmoji("📨")
          .setStyle(ButtonStyle.Success)
      )
    );
  }

  return { embeds: [embed], components: rows, ephemeral: true };
}

async function handleTicketSetupComponent(interaction) {
  if (!interaction?.guild || !interaction?.member) return false;
  const id = interaction.customId || "";
  if (!id.startsWith("tsetup_")) return false;

  if (!hasSetupPermission(interaction.member)) {
    await interaction.reply({
      content: "❌ You need **Manage Server** or **Administrator** to configure ticket setup.",
      ephemeral: true
    });
    return true;
  }

  const { guild, user, channel } = interaction;
  const session = getSession(guild.id, user.id);
  const cfg = getGuildConfig(guild.id);
  const buttons = Array.isArray(cfg.panelButtons) ? cfg.panelButtons : [];
  const selectedBtn =
    buttons.find((b) => b.slot === session.selectedSlot) || buttons[0] || {
      slot: 1,
      id: "support",
      label: "Support",
      emoji: "🛠️",
      style: "Primary",
      description: "",
      categoryId: null,
      isClaim: false
    };

  // Modals
  if (interaction.isButton() && id === "tsetup_modal_prefix") {
    const modal = new ModalBuilder()
      .setCustomId("tsetup_submit_prefix")
      .setTitle("Set Command Prefix");
    const input = new TextInputBuilder()
      .setCustomId("prefix_value")
      .setLabel("Prefix (1–6 chars, no spaces)")
      .setStyle(TextInputStyle.Short)
      .setValue(resolveGuildPrefix(cfg))
      .setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isButton() && id === "tsetup_modal_option") {
    const modal = new ModalBuilder()
      .setCustomId("tsetup_submit_option")
      .setTitle(`Option Slot #${selectedBtn.slot} (1-${MAX_PANEL_BUTTONS})`);

    const slotInput = new TextInputBuilder()
      .setCustomId("opt_slot")
      .setLabel(`Slot Number (1 to ${MAX_PANEL_BUTTONS})`)
      .setStyle(TextInputStyle.Short)
      .setValue(String(selectedBtn.slot))
      .setRequired(true);

    const labelInput = new TextInputBuilder()
      .setCustomId("opt_label")
      .setLabel("Button Name / Ticket Type (e.g. Support, Claim, Report)")
      .setStyle(TextInputStyle.Short)
      .setValue(selectedBtn.label || "")
      .setRequired(true);

    const emojiInput = new TextInputBuilder()
      .setCustomId("opt_emoji")
      .setLabel("Emoji (optional, e.g. 🎫, 🏆, 🤝)")
      .setStyle(TextInputStyle.Short)
      .setValue(selectedBtn.emoji || "")
      .setRequired(false);

    const descInput = new TextInputBuilder()
      .setCustomId("opt_desc")
      .setLabel("Short Description on Panel (optional)")
      .setStyle(TextInputStyle.Short)
      .setValue(selectedBtn.description || "")
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder().addComponents(slotInput),
      new ActionRowBuilder().addComponents(labelInput),
      new ActionRowBuilder().addComponents(emojiInput),
      new ActionRowBuilder().addComponents(descInput)
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isButton() && id === "tsetup_modal_paneltext") {
    const modal = new ModalBuilder()
      .setCustomId("tsetup_submit_paneltext")
      .setTitle("Edit Ticket Panel Text");

    const titleInput = new TextInputBuilder()
      .setCustomId("panel_title")
      .setLabel("Panel Title (leave blank for default)")
      .setStyle(TextInputStyle.Short)
      .setValue(cfg.panelTitle || "")
      .setRequired(false);

    const descInput = new TextInputBuilder()
      .setCustomId("panel_desc")
      .setLabel("Panel Intro Description (leave blank for default)")
      .setStyle(TextInputStyle.Paragraph)
      .setValue(cfg.panelDescription || "")
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(descInput)
    );
    await interaction.showModal(modal);
    return true;
  }

  // Modal submissions
  if (interaction.isModalSubmit() && id === "tsetup_submit_prefix") {
    const raw = interaction.fields.getTextInputValue("prefix_value").trim();
    if (!raw || raw.length > 6 || /\s/.test(raw)) {
      await interaction.reply({
        content: "❌ Prefix must be 1–6 characters with no spaces.",
        ephemeral: true
      });
      return true;
    }
    setGuildConfig(guild.id, { prefix: raw });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, `Prefix → ${raw}`));
    return true;
  }

  if (interaction.isModalSubmit() && id === "tsetup_submit_option") {
    const slotNum = Math.min(
      MAX_PANEL_BUTTONS,
      Math.max(1, parseInt(interaction.fields.getTextInputValue("opt_slot"), 10) || selectedBtn.slot)
    );
    const label = interaction.fields.getTextInputValue("opt_label").trim();
    const emoji = interaction.fields.getTextInputValue("opt_emoji").trim();
    const description = interaction.fields.getTextInputValue("opt_desc").trim();

    if (!label) {
      await interaction.reply({ content: "❌ Option name cannot be empty.", ephemeral: true });
      return true;
    }

    session.selectedSlot = slotNum;
    upsertGuildPanelButton(guild.id, {
      slot: slotNum,
      id: slugifyType(label, `option-${slotNum}`),
      label,
      emoji: emoji || "🎫",
      description
    });
    autosaveGuild(guild.id);
    await interaction.update(
      buildInteractiveSetupPayload(guild, user.id, `Saved #${slotNum} (${label})`)
    );
    return true;
  }

  if (interaction.isModalSubmit() && id === "tsetup_submit_paneltext") {
    const panelTitle = interaction.fields.getTextInputValue("panel_title").trim() || null;
    const panelDescription = interaction.fields.getTextInputValue("panel_desc").trim() || null;
    setGuildConfig(guild.id, { panelTitle, panelDescription });
    autosaveGuild(guild.id);
    await interaction.update(
      buildInteractiveSetupPayload(guild, user.id, "Updated panel text")
    );
    return true;
  }

  // Select menus
  if (interaction.isStringSelectMenu() && id === "tsetup_tab_select") {
    session.tab = interaction.values[0] || "overview";
    await interaction.update(buildInteractiveSetupPayload(guild, user.id));
    return true;
  }

  if (interaction.isStringSelectMenu() && id === "tsetup_select_slot") {
    session.selectedSlot = parseInt(interaction.values[0], 10) || 1;
    await interaction.update(buildInteractiveSetupPayload(guild, user.id));
    return true;
  }

  if (interaction.isRoleSelectMenu() && id === "tsetup_roles_staff") {
    setGuildConfig(guild.id, { staffRoleIds: interaction.values || [] });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, "Updated Staff roles"));
    return true;
  }

  if (interaction.isRoleSelectMenu() && id === "tsetup_roles_admin") {
    setGuildConfig(guild.id, { adminRoleIds: interaction.values || [] });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, "Updated Admin+ roles"));
    return true;
  }

  if (interaction.isRoleSelectMenu() && id === "tsetup_roles_ping") {
    setGuildConfig(guild.id, { pingRoleId: interaction.values?.[0] || null });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, "Updated Ping role"));
    return true;
  }

  if (interaction.isRoleSelectMenu() && id === "tsetup_roles_hoster") {
    setGuildConfig(guild.id, { hosterRoleId: interaction.values?.[0] || null });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, "Updated Hoster role"));
    return true;
  }

  if (interaction.isChannelSelectMenu() && id === "tsetup_ch_category") {
    const catId = interaction.values?.[0] || null;
    upsertGuildPanelButton(guild.id, {
      slot: selectedBtn.slot,
      label: selectedBtn.label,
      categoryId: catId
    });
    autosaveGuild(guild.id);
    await interaction.update(
      buildInteractiveSetupPayload(guild, user.id, `Category for #${selectedBtn.slot} saved`)
    );
    return true;
  }

  if (interaction.isChannelSelectMenu() && id === "tsetup_ch_logs") {
    const logId = interaction.values?.[0] || null;
    setGuildConfig(guild.id, { logsChannelId: logId, modLogChannelId: logId });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, "Updated logs channel"));
    return true;
  }

  if (interaction.isChannelSelectMenu() && id === "tsetup_ch_vouch") {
    const vouchId = interaction.values?.[0] || null;
    const ch = vouchId ? guild.channels.cache.get(vouchId) : null;
    const count = ch ? (extractNumberFromText(ch.name) ?? cfg.vouchCount ?? 0) : (cfg.vouchCount ?? 0);
    setGuildConfig(guild.id, {
      vouchChannelId: vouchId,
      vouchCount: count,
      lastRenamedVouchCount: count
    });
    autosaveGuild(guild.id);
    await interaction.update(buildInteractiveSetupPayload(guild, user.id, "Updated vouch channel"));
    return true;
  }

  // Action buttons
  if (interaction.isButton() && id === "tsetup_quick_init") {
    let catId = selectedBtn.categoryId || cfg.categories?.support || null;
    if (!catId || !guild.channels.cache.has(catId)) {
      const createdCat = await guild.channels
        .create({ name: "Tickets", type: ChannelType.GuildCategory })
        .catch(() => null);
      if (createdCat) catId = createdCat.id;
    }

    let logId = cfg.logsChannelId || null;
    if (!logId || !guild.channels.cache.has(logId)) {
      const createdLog = await guild.channels
        .create({
          name: "ticket-logs",
          type: ChannelType.GuildText,
          parent: catId || undefined
        })
        .catch(() => null);
      if (createdLog) logId = createdLog.id;
    }

    if (catId) {
      upsertGuildPanelButton(guild.id, {
        slot: selectedBtn.slot,
        label: selectedBtn.label,
        categoryId: catId
      });
    }
    setGuildConfig(guild.id, {
      ...(logId ? { logsChannelId: logId, modLogChannelId: logId } : {}),
      ...(catId ? { categories: { ...(cfg.categories || {}), support: catId } } : {})
    });
    autosaveGuild(guild.id);
    await interaction.update(
      buildInteractiveSetupPayload(guild, user.id, "Quick Auto-Setup complete")
    );
    return true;
  }

  if (interaction.isButton() && id === "tsetup_cycle_color") {
    const order = ["Primary", "Success", "Secondary", "Danger"];
    const nextStyle = order[(order.indexOf(selectedBtn.style) + 1) % order.length];
    upsertGuildPanelButton(guild.id, {
      slot: selectedBtn.slot,
      label: selectedBtn.label,
      style: nextStyle
    });
    autosaveGuild(guild.id);
    await interaction.update(
      buildInteractiveSetupPayload(guild, user.id, `Color → ${nextStyle}`)
    );
    return true;
  }

  if (interaction.isButton() && id === "tsetup_toggle_claim") {
    const nextClaim = !selectedBtn.isClaim;
    upsertGuildPanelButton(guild.id, {
      slot: selectedBtn.slot,
      label: selectedBtn.label,
      isClaim: nextClaim
    });
    autosaveGuild(guild.id);
    await interaction.update(
      buildInteractiveSetupPayload(
        guild,
        user.id,
        `Vouch check → ${nextClaim ? "ON" : "OFF"}`
      )
    );
    return true;
  }

  if (interaction.isButton() && id === "tsetup_remove_slot") {
    try {
      removeGuildPanelButton(guild.id, selectedBtn.slot);
      autosaveGuild(guild.id);
      session.selectedSlot = 1;
      await interaction.update(
        buildInteractiveSetupPayload(guild, user.id, `Removed slot #${selectedBtn.slot}`)
      );
    } catch (err) {
      await interaction.reply({ content: `❌ ${err.message}`, ephemeral: true });
    }
    return true;
  }

  if (interaction.isButton() && id === "tsetup_post_panel") {
    if (!channel || !channel.isTextBased()) {
      await interaction.reply({ content: "❌ Cannot send panel here.", ephemeral: true });
      return true;
    }
    autosaveGuild(guild.id);
    await channel.send(buildTicketPanelPayload(guild));
    await interaction.update(
      buildInteractiveSetupPayload(guild, user.id, `Panel posted in #${channel.name}`)
    );
    return true;
  }

  return false;
}

const ticketSetupSlashCommand = new SlashCommandBuilder()
  .setName("ticketsetup")
  .setDescription("Open interactive setup or configure roles, buttons, categories, and logs")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub.setName("panel").setDescription("Open the interactive multi-tab setup menu (recommended)")
  )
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
      .setDescription("[Category] Set which category opens for a ticket type/button")
      .addStringOption((opt) =>
        opt
          .setName("type")
          .setDescription("Ticket type or button name (e.g. support, claim, purchases, middleman)")
          .setRequired(true)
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

  if (sub === "panel") {
    return interaction.reply(buildInteractiveSetupPayload(guild, user.id));
  }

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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);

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
      autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
    await sendConfigAuditLog(guild, updated, user, `Set mod/audit log channel to ${ch}.`);
    return interaction.reply({
      content: `✅ Set mod/audit log channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)],
      ephemeral: true
    });
  }

  if (sub === "category") {
    const rawType = interaction.options.getString("type", true);
    const type = slugifyType(rawType, "support");
    const cat = interaction.options.getChannel("category", true);
    const updated = setGuildConfig(guild.id, {
      categories: { [type]: cat.id }
    });
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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

  const sub = (args[0] || "panel").toLowerCase();
  const cfg = getGuildConfig(guild.id);
  const p = resolveGuildPrefix(cfg);

  if (sub === "panel" || sub === "menu" || sub === "ui") {
    const payload = buildInteractiveSetupPayload(guild, author.id);
    await message.reply({ embeds: payload.embeds, components: payload.components });
    return true;
  }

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
    autosaveGuild(guild.id);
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
    if (!slot || slot < 1 || slot > MAX_PANEL_BUTTONS || !label) {
      await message.reply(
        `❌ Usage: \`${p}tsetup setbutton <1-${MAX_PANEL_BUTTONS}> <Label> [categoryId] [emoji] [Primary|Success|Secondary|Danger] [description...]\``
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
    autosaveGuild(guild.id);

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
    if (!slot || slot < 1 || slot > MAX_PANEL_BUTTONS) {
      await message.reply(`❌ Usage: \`${p}tsetup removebutton <1-${MAX_PANEL_BUTTONS}>\``);
      return true;
    }
    try {
      const updated = removeGuildPanelButton(guild.id, slot);
      autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
    await sendConfigAuditLog(guild, updated, author, `Set mod/audit log channel to ${ch}.`);
    await message.reply({
      content: `✅ Set mod/audit log channel to ${ch}.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  if (sub === "category") {
    const type = slugifyType(args[1] || "", "");
    const catId = args[2]?.replace(/[<#>]/g, "");
    const cat = guild.channels.cache.get(catId);
    if (!type || !cat || cat.type !== ChannelType.GuildCategory) {
      await message.reply(`❌ Usage: \`${p}tsetup category <typeOrButton> <categoryId>\``);
      return true;
    }
    const updated = setGuildConfig(guild.id, { categories: { [type]: cat.id } });
    autosaveGuild(guild.id);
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
    autosaveGuild(guild.id);
    await sendConfigAuditLog(
      guild,
      updated,
      author,
      `Set vouch channel to ${ch} with count **${count}**.`
    );
    await message.reply({
      content: `✅ Set vouch channel to ${ch} with count **${count}**.`,
      embeds: [formatConfigEmbed(guild, updated)]
    });
    return true;
  }

  await message.reply(
    `❌ Unknown option. Run \`/ticketsetup panel\` or \`${p}tsetup panel\` to open the interactive setup menu.`
  );
  return true;
}

module.exports = {
  ticketSetupSlashCommand,
  handleTicketSetupSlash,
  handleTicketSetupPrefix,
  handleTicketSetupComponent
};
