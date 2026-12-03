const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require("discord.js");
const { BOT_NAME, PREFIX } = require("../config");
const { getGuildConfig } = require("../guildConfig");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

const HELP_PAGES = [
  {
    key: "overview",
    label: "Overview",
    title: "📖 Command Directory — Overview",
    summary:
      "Every server runs with isolated settings, persistent storage, and full support for both **slash (`/`)** and **prefix** commands.",
    sections: [
      {
        name: "🧭 Categories (Use Buttons Below)",
        value:
          "• **Overview:** Bot summary, active server prefix & navigation\n" +
          "• **Server Setup:** `/ticketsetup` & `?tsetup` configuration options\n" +
          "• **Ticket Actions:** Panel, add, rename, close & info commands\n" +
          "• **Claims & Vouches:** Claiming, hoster rules & vouch flow"
      },
      {
        name: "💡 Quick Tips",
        value:
          "• Setup commands require **Manage Server** or **Administrator**.\n" +
          "• Changing a server's prefix updates `?tsetup` / `?ticketpanel` / `?claim` etc. for that server only.\n" +
          "• Omitting `count` on vouch setup auto-reads the number at the end of the vouch channel name."
      }
    ]
  },
  {
    key: "setup",
    label: "Server Setup",
    title: "⚙️ Server Setup Commands (`/ticketsetup` • `?tsetup`)",
    summary:
      "Configure per-guild roles, ticket categories, log channels, prefix, and vouch tracking.",
    sections: [
      {
        name: "🔍 View & Prefix",
        value:
          "• **View setup:** `/ticketsetup view` | `?tsetup view`\n" +
          "• **Set prefix:** `/ticketsetup prefix value:<p>` | `?tsetup prefix <p>`"
      },
      {
        name: "🛡️ Roles",
        value:
          "• **Add/Remove Staff:** `/ticketsetup staff role:@Role` / `removestaff` | `?tsetup staff @Role` / `removestaff @Role`\n" +
          "• **Ping Role:** `/ticketsetup pingrole role:@Role` | `?tsetup pingrole @Role`\n" +
          "• **Hoster Role (Claims):** `/ticketsetup hoster role:@Role` | `?tsetup hoster @Role`\n" +
          "• **Vouch Role:** `/ticketsetup vouchrole role:@Role` | `?tsetup vouchrole @Role`"
      },
      {
        name: "📁 Categories, Logs & Vouches",
        value:
          "• **Categories:** `/ticketsetup category type:<Support|Claims|Purchases> category:#Cat` | `?tsetup category <support|claim|purchases> <categoryId>`\n" +
          "• **Logs:** `/ticketsetup logs` • `vouchlog` • `modlog` | `?tsetup logs` • `vouchlog` • `modlog` `<#channel>`\n" +
          "• **Vouches:** `/ticketsetup vouch channel:#ch count:<n>` | `?tsetup vouch #ch [n]`"
      }
    ]
  },
  {
    key: "tickets",
    label: "Ticket Actions",
    title: "🎟️ Ticket Panel & Management",
    summary:
      "Deploy the ticket panel and manage active ticket channels cleanly.",
    sections: [
      {
        name: "📌 Panel & Info",
        value:
          "• **Send Panel:** `/ticketpanel` | `?ticketpanel` *(staff)*\n" +
          "• **Bot Info:** `/botinfo` | `?botinfo`\n" +
          "• **Help Menu:** `/help` | `?help`"
      },
      {
        name: "🛠️ Inside a Ticket",
        value:
          "• **Add User:** `/add user:@User` | `?add @User` *(or user ID)*\n" +
          "• **Rename Ticket:** `/rename name:<new-name>` | `?rename <new-name>`\n" +
          "• **Close Ticket:** `/close reason:<text>` | `?close [text]` *(generates HTML transcript & logs)*"
      }
    ]
  },
  {
    key: "claims",
    label: "Claims & Vouches",
    title: "🙋 Claims, Hosters & Vouches",
    summary:
      "Track ticket ownership and handle vouch checks smoothly when closing claim tickets.",
    sections: [
      {
        name: "🎯 Claiming",
        value:
          "• **Claim Ticket:** `/claim` | `?claim`\n" +
          "• **Unclaim Ticket:** `/unclaim` | `?unclaim` *(for the claimer)*\n" +
          "• **Hoster Role:** Restricts or identifies claim/hoster permissions when configured via `/ticketsetup hoster`."
      },
      {
        name: "⭐ Vouch Flow on Close",
        value:
          "• Closing a claimed ticket prompts a vouch check before finalizing.\n" +
          "• Configured vouch channel, counter, and vouch log channel keep counts and audit trails in sync."
      }
    ]
  }
];

const helpSlashCommand = new SlashCommandBuilder()
  .setName("help")
  .setDescription("Browse categorized commands and setup guide")
  .addStringOption((opt) =>
    opt
      .setName("category")
      .setDescription("Jump straight to a command category")
      .setRequired(false)
      .addChoices(
        { name: "Overview", value: "overview" },
        { name: "Server Setup", value: "setup" },
        { name: "Ticket Actions", value: "tickets" },
        { name: "Claims & Vouches", value: "claims" }
      )
  );

function getPageIndex(keyOrIndex) {
  if (typeof keyOrIndex === "number") {
    return Math.max(0, Math.min(HELP_PAGES.length - 1, keyOrIndex));
  }
  const idx = HELP_PAGES.findIndex((p) => p.key === keyOrIndex);
  return idx >= 0 ? idx : 0;
}

function buildHelpPayload(guildId, pageIndex = 0) {
  const idx = getPageIndex(pageIndex);
  const page = HELP_PAGES[idx];
  const cfg = guildId ? getGuildConfig(guildId) : null;
  const activePrefix = cfg?.prefix || PREFIX || "?";

  const embed = new EmbedBuilder()
    .setTitle(page.title)
    .setColor(0x0093d5)
    .setDescription(
      `${page.summary}\n\n**Active Prefix:** \`${activePrefix}\` • **Page ${idx + 1}/${HELP_PAGES.length}**`
    )
    .addFields(page.sections)
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Use buttons below to switch categories/pages` })
    .setTimestamp();

  const categoryRow = new ActionRowBuilder().addComponents(
    HELP_PAGES.map((p, i) =>
      new ButtonBuilder()
        .setCustomId(`help:page:${i}`)
        .setLabel(p.label)
        .setStyle(i === idx ? ButtonStyle.Primary : ButtonStyle.Secondary)
    )
  );

  const navRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`help:page:${Math.max(0, idx - 1)}`)
      .setLabel("◀ Prev")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(idx === 0),
    new ButtonBuilder()
      .setCustomId(`help:page:${Math.min(HELP_PAGES.length - 1, idx + 1)}`)
      .setLabel("Next ▶")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(idx === HELP_PAGES.length - 1)
  );

  return { embeds: [embed], components: [categoryRow, navRow] };
}

async function handleHelpSlash(interaction) {
  const chosen = interaction.options.getString("category");
  const startIdx = chosen ? getPageIndex(chosen) : 0;
  return interaction.reply(buildHelpPayload(interaction.guildId, startIdx));
}

async function handleHelpPrefix(message, args = []) {
  const arg = (args[0] || "").toLowerCase();
  const aliasMap = {
    overview: 0,
    home: 0,
    setup: 1,
    tsetup: 1,
    ticketsetup: 1,
    tickets: 2,
    ticket: 2,
    actions: 2,
    claims: 3,
    claim: 3,
    vouch: 3,
    vouches: 3
  };
  const startIdx = Object.prototype.hasOwnProperty.call(aliasMap, arg) ? aliasMap[arg] : 0;
  return message.reply(buildHelpPayload(message.guild?.id, startIdx));
}

async function handleHelpButton(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith("help:page:")) {
    return false;
  }
  const targetIdx = Number(interaction.customId.split(":")[2]);
  const payload = buildHelpPayload(interaction.guildId, Number.isNaN(targetIdx) ? 0 : targetIdx);
  await interaction.update(payload);
  return true;
}

module.exports = {
  helpSlashCommand,
  buildHelpPayload,
  handleHelpSlash,
  handleHelpPrefix,
  handleHelpButton
};
