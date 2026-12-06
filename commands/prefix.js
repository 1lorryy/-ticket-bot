const { EmbedBuilder } = require("discord.js");
const { BOT_NAME, PREFIX, ticketStore } = require("../config");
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
const { handleTicketSetupPrefix } = require("../ticketSetup");
const { handleBotInfoPrefix } = require("../botInfo");
const { handleCommandsPrefix } = require("./tcommands");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

function deleteAfter(msg, delayMs = 5000) {
  if (!msg) return;
  const timer = setTimeout(() => {
    msg.delete().catch(() => null);
  }, delayMs);
  if (typeof timer.unref === "function") timer.unref();
}

async function resolveTargetUser(message, client, rawArg) {
  if (message.mentions?.users?.first()) {
    return message.mentions.users.first();
  }
  const cleanId = rawArg?.replace(/[<@!>]/g, "").trim();
  if (!cleanId || !/^\d{17,20}$/.test(cleanId)) return null;

  return (
    client.users.cache.get(cleanId) ||
    message.guild?.members?.cache?.get(cleanId)?.user ||
    (await client.users.fetch(cleanId).catch(() => null))
  );
}

async function sendPrefixAuditLog(guild, title, description, fields = []) {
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

async function handlePrefixCommand(message, client) {
  if (!message || message.author?.bot || !message.guild) return;

  const { guild, member, channel, author } = message;
  const cfg = getGuildConfig(guild.id);
  const activePrefix = cfg?.prefix || PREFIX || "?";

  if (!message.content.startsWith(activePrefix)) return;

  const args = message.content.slice(activePrefix.length).trim().split(/\s+/);
  const cmd = args.shift()?.toLowerCase();
  if (!cmd) return;

  if (cmd === "tcommands" || cmd === "tc") {
    return handleCommandsPrefix(message, args);
  }

  if (cmd === "botinfo" || cmd === "about") {
    return handleBotInfoPrefix(message, client);
  }

  if (cmd === "tsetup" || cmd === "ticketsetup") {
    return handleTicketSetupPrefix(message, args);
  }

  if (cmd === "ticketpanel") {
    if (!isTicketStaff(member, channel)) {
      return message.reply("❌ Only staff members can send the ticket panel.");
    }
    await message.delete().catch(() => null);
    return channel.send(buildTicketPanelPayload(guild));
  }

  if (!["add", "rename", "close", "claim", "unclaim", "speak", "unspeak"].includes(cmd)) return;

  if (!isTicketChannel(channel)) {
    return message.reply("❌ This command can only be used inside a ticket channel.");
  }

  if (cmd === "add") {
    if (!canManageTicketMembers(member, channel)) {
      return message.reply("❌ Only staff members can add users to tickets.");
    }
    const targetUser = await resolveTargetUser(message, client, args[0]);

    if (!targetUser) {
      return message.reply(
        `❌ Usage: \`${activePrefix}add @user\` or \`${activePrefix}add userId\``
      );
    }

    const res = await addUserToTicket({ channel, guild, targetUser, addedBy: author });
    if (!res.ok) return message.reply(res.error);

    const ticketData = ticketStore.tickets[channel.id];
    if (ticketData?.claimedById) {
      await channel.permissionOverwrites
        .edit(targetUser.id, {
          ViewChannel: true,
          SendMessages: false,
          ReadMessageHistory: true,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: false
        })
        .catch(() => null);

      return message.reply(
        `✅ Added ${targetUser} to ${channel}.\n` +
          `💡 **Reminder:** This ticket is claimed by <@${ticketData.claimedById}>, so **${targetUser.username}** is currently view-only. Run \`${activePrefix}speak @${targetUser.username}\` to let them write.`
      );
    }

    return message.reply(`✅ Added ${targetUser} to ${channel}.`);
  }

  if (cmd === "rename") {
    if (!isTicketStaff(member, channel)) {
      return message.reply("❌ Only staff members can rename tickets.");
    }
    const rawName = args.join("-");
    const cleanName = rawName
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-_]/g, "")
      .slice(0, 90);

    if (!cleanName) {
      return message.reply(`❌ Usage: \`${activePrefix}rename new-name\``);
    }
    const previousName = channel.name;
    await message.delete().catch(() => null);
    await channel.setName(cleanName);

    await sendPrefixAuditLog(
      guild,
      "✏️ Ticket Renamed",
      `Ticket channel renamed by ${author} (\`${author.id}\`).`,
      [
        { name: "Before", value: `\`#${previousName}\``, inline: true },
        { name: "After", value: `${channel} (\`#${cleanName}\`)`, inline: true }
      ]
    );

    const notice = await channel.send(`✏️ Renamed ticket to **#${cleanName}**.`);
    deleteAfter(notice, 5000);
    return notice;
  }

  if (cmd === "close") {
    if (!isTicketStaff(member, channel)) {
      return message.reply("❌ Only staff members can close tickets.");
    }
    const reason = args.join(" ").trim() || "No reason provided";
    await message.delete().catch(() => null);

    if (isClaimTicket(channel)) {
      channel._pendingCloseReason = reason;
      channel._pendingCloseMethod = "Prefix Command";
      const vouchPayload = await buildVouchCheckPayload(channel, guild);
      const promptMsg = await channel.send(vouchPayload);
      deleteAfter(promptMsg, 30000);
      return promptMsg;
    }

    return closeTicketChannel({
      channel,
      guild,
      closedBy: author,
      reason,
      method: "Prefix Command"
    });
  }

  if (cmd === "claim") {
    if (!isTicketStaff(member, channel)) {
      return message.reply("❌ Only staff members can claim tickets.");
    }
    const res = await claimTicket({ channel, guild, user: author });
    if (!res.ok) return message.reply(res.error);

    return message.reply({ embeds: [res.embed] });
  }

  if (cmd === "unclaim") {
    if (!isTicketStaff(member, channel)) {
      return message.reply("❌ Only staff members can manage ticket claims.");
    }
    const res = await unclaimTicket({ channel, guild, user: author });
    if (!res.ok) return message.reply(res.error);

    return message.reply(res.content);
  }

  if (cmd === "speak" || cmd === "unspeak") {
    const targetUser = await resolveTargetUser(message, client, args[0]);

    if (!targetUser) {
      return message.reply(
        `❌ Usage: \`${activePrefix}${cmd} @user\` or \`${activePrefix}${cmd} userId\``
      );
    }

    const res = await setTicketSpeaker({
      channel,
      guild,
      actor: author,
      targetUser,
      allowSpeak: cmd === "speak"
    });
    if (!res.ok) return message.reply(res.error);

    return message.reply(res.content);
  }
}

module.exports = {
  handlePrefixCommand
};
