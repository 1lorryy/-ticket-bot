const { EmbedBuilder, AttachmentBuilder, PermissionFlagsBits } = require("discord.js");
const {
  BOT_NAME,
  TICKET_LOGS_CHANNEL_ID,
  TICKET_MANAGER_ROLE_IDS,
  STAFF_ROLE_ID,
  STAFF_ROLE_IDS,
  TICKET_PING_ROLE_ID,
  ticketStore,
  saveTickets
} = require("./config");
const { getGuildConfig, persistStoreSafely } = require("./guildConfig");
const { resolveOpenerId } = require("./permissions");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";

function resolveGuildLogChannelId(guildId) {
  if (guildId) {
    const cfg = getGuildConfig(guildId);
    if (cfg?.logsChannelId) return cfg.logsChannelId;
  }
  return TICKET_LOGS_CHANNEL_ID || null;
}

function resolveGuildStaffRoleIds(guildId) {
  const cfg = guildId ? getGuildConfig(guildId) : null;
  return Array.from(
    new Set(
      [
        cfg?.staffRoleId,
        ...(Array.isArray(cfg?.staffRoleIds) ? cfg.staffRoleIds : []),
        ...(Array.isArray(cfg?.managerRoleIds) ? cfg.managerRoleIds : []),
        cfg?.pingRoleId,
        cfg?.hosterRoleId,
        STAFF_ROLE_ID,
        ...(Array.isArray(STAFF_ROLE_IDS) ? STAFF_ROLE_IDS : []),
        ...(Array.isArray(TICKET_MANAGER_ROLE_IDS) ? TICKET_MANAGER_ROLE_IDS : []),
        TICKET_PING_ROLE_ID
      ].filter(Boolean)
    )
  );
}

function formatFullDateTime(ts) {
  const d = new Date(ts || Date.now());
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

async function fetchAllChannelMessages(channel) {
  let all = [];
  let lastId = null;

  while (true) {
    const options = { limit: 100 };
    if (lastId) options.before = lastId;

    const batch = await channel.messages.fetch(options).catch(() => null);
    if (!batch || batch.size === 0) break;

    all.push(...batch.values());
    lastId = batch.last().id;
    if (batch.size < 100) break;
  }

  return all.reverse();
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function attachmentToSafeDataUrl(att, maxBytes = 2.5 * 1024 * 1024) {
  const isImage =
    Boolean(att.contentType && att.contentType.startsWith("image/")) ||
    /\.(png|jpe?g|gif|webp)$/i.test(att.name || "");
  if (!isImage || !att.url) return null;
  if (typeof att.size === "number" && att.size > maxBytes) return null;

  try {
    const res = await fetch(att.url);
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength > maxBytes) return null;

    const mime =
      att.contentType && att.contentType.startsWith("image/")
        ? att.contentType.split(";")[0]
        : "image/png";
    const b64 = Buffer.from(arrayBuffer).toString("base64");
    return `data:${mime};base64,${b64}`;
  } catch {
    return null;
  }
}

function classifyParticipant(userId, openerId, addedUserIds, isBot, guild, staffRoleIds) {
  if (isBot) return { label: "BOT", cls: "role-bot" };
  if (openerId && userId === openerId) return { label: "OPENER", cls: "role-opener" };

  const member = guild?.members?.cache?.get(userId);
  const isStaff =
    member &&
    (member.permissions?.has(PermissionFlagsBits.Administrator) ||
      staffRoleIds.some((rid) => member.roles?.cache?.has(rid)));

  if (isStaff) return { label: "STAFF", cls: "role-staff" };
  if (Array.isArray(addedUserIds) && addedUserIds.includes(userId)) {
    return { label: "ADDED", cls: "role-added" };
  }
  return { label: "MEMBER", cls: "role-member" };
}

async function renderTranscriptHtml({
  channel,
  guild,
  ticketNumber,
  openerId,
  openerTag,
  addedUserIds = [],
  claimedByTag,
  closedBy,
  reason,
  createdAt,
  messages,
  staffRoleIds = []
}) {
  const participantMap = new Map();
  const rowsList = [];

  for (const m of messages) {
    const authorId = m.author?.id || "0";
    const authorName = m.author?.username || m.author?.tag || "Unknown User";
    const isBot = Boolean(m.author?.bot);
    const avatarUrl =
      m.author?.displayAvatarURL({ extension: "png", size: 128 }) ||
      "https://cdn.discordapp.com/embed/avatars/0.png";

    const roleInfo = classifyParticipant(
      authorId,
      openerId,
      addedUserIds,
      isBot,
      guild,
      staffRoleIds
    );
    if (!participantMap.has(authorId)) {
      participantMap.set(authorId, {
        id: authorId,
        name: authorName,
        roleLabel: roleInfo.label,
        roleCls: roleInfo.cls,
        count: 0
      });
    }
    participantMap.get(authorId).count += 1;

    const timeStr = formatFullDateTime(m.createdTimestamp);
    const contentHtml = m.content
      ? `<div class="msg-text">${escapeHtml(m.content).replace(/\n/g, "<br>")}</div>`
      : "";

    let attachmentsHtml = "";
    if (m.attachments?.size) {
      const items = await Promise.all(
        Array.from(m.attachments.values()).map(async (att) => {
          const safeUrl = escapeHtml(att.url || "");
          const safeName = escapeHtml(att.name || "attachment");
          const sizeText =
            typeof att.size === "number"
              ? ` (${(att.size / 1024).toFixed(1)} KB)`
              : "";
          const embeddedSrc = await attachmentToSafeDataUrl(att);

          if (embeddedSrc) {
            return `
              <div class="attachment">
                <a href="${embeddedSrc}" target="_blank" rel="noopener">
                  <img src="${embeddedSrc}" alt="${safeName}" loading="lazy">
                </a>
                <div class="att-caption">Saved image: <strong>${safeName}</strong>${sizeText}${safeUrl ? ` &bull; <a href="${safeUrl}" target="_blank" rel="noopener">Original URL</a>` : ""}</div>
              </div>
            `;
          }

          const imgFallbackNote =
            att.contentType && att.contentType.startsWith("image/")
              ? " (image too large to embed—kept link)"
              : "";

          return `
            <div class="attachment file-card">
              <a href="${safeUrl}" target="_blank" rel="noopener">📎 ${safeName}</a>
              <span class="muted">${sizeText}${escapeHtml(imgFallbackNote)}</span>
            </div>
          `;
        })
      );
      attachmentsHtml = items.join("");
    }

    const embedsHtml = m.embeds?.length
      ? m.embeds
          .map((emb) => {
            const accent = emb.color
              ? `#${emb.color.toString(16).padStart(6, "0")}`
              : "#0093d5";
            const title = emb.title
              ? `<div class="embed-title">${escapeHtml(emb.title)}</div>`
              : "";
            const desc = emb.description
              ? `<div class="embed-desc">${escapeHtml(emb.description).replace(/\n/g, "<br>")}</div>`
              : "";
            const fields = emb.fields?.length
              ? `<div class="embed-fields">${emb.fields
                  .map(
                    (f) =>
                      `<div class="embed-field"><div class="field-name">${escapeHtml(f.name)}</div><div class="field-val">${escapeHtml(f.value).replace(/\n/g, "<br>")}</div></div>`
                  )
                  .join("")}</div>`
              : "";
            return `<div class="embed" style="border-left-color:${accent}">${title}${desc}${fields}</div>`;
          })
          .join("")
      : "";

    const fallbackEmpty =
      !contentHtml && !attachmentsHtml && !embedsHtml
        ? `<div class="msg-text muted"><em>(empty message)</em></div>`
        : "";

    rowsList.push(`
      <div class="msg-row" data-role="${escapeHtml(roleInfo.label.toLowerCase())}" data-author-id="${escapeHtml(authorId)}">
        <img class="avatar" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(authorName)}" loading="lazy">
        <div class="msg-body">
          <div class="msg-meta">
            <span class="author">${escapeHtml(authorName)}</span>
            <span class="role-pill ${escapeHtml(roleInfo.cls)}">${escapeHtml(roleInfo.label)}</span>
            <span class="user-id">ID: ${escapeHtml(authorId)}</span>
            <span class="timestamp">${escapeHtml(timeStr)}</span>
          </div>
          ${contentHtml}
          ${embedsHtml}
          ${attachmentsHtml}
          ${fallbackEmpty}
        </div>
      </div>
    `);
  }

  const rosterHtml = Array.from(participantMap.values())
    .map(
      (p) =>
        `<span class="roster-chip"><span class="role-pill ${escapeHtml(p.roleCls)}">${escapeHtml(p.roleLabel)}</span> <strong>${escapeHtml(p.name)}</strong> <span class="muted">(${p.count})</span></span>`
    )
    .join("");

  const rowsHtml = rowsList.join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Transcript #${escapeHtml(ticketNumber || channel.name)} — ${escapeHtml(guild.name)} (${escapeHtml(ACTIVE_BOT_NAME)})</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      background: #141821;
      color: #e4e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      line-height: 1.45;
    }
    .container { max-width: 940px; margin: 0 auto; }
    .header {
      background: #1b202c;
      border: 1px solid #293142;
      border-radius: 12px;
      padding: 20px 24px;
      margin-bottom: 16px;
    }
    .breadcrumb { font-size: 12px; color: #8f9bb3; margin-bottom: 6px; }
    h1 { margin: 0 0 14px; font-size: 22px; color: #ffffff; }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 10px 18px;
      font-size: 13px;
      color: #b8c2d6;
      margin-bottom: 16px;
    }
    .meta-item strong {
      color: #8f9bb3;
      font-weight: 600;
      display: block;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .roster {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding-top: 12px;
      border-top: 1px solid #293142;
      margin-bottom: 14px;
    }
    .roster-chip {
      background: #141821;
      border: 1px solid #293142;
      border-radius: 8px;
      padding: 4px 10px;
      font-size: 12.5px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; }
    .filter-btn {
      background: #252c3d;
      color: #dce3f0;
      border: 1px solid #354059;
      border-radius: 6px;
      padding: 5px 11px;
      font-size: 12px;
      cursor: pointer;
    }
    .filter-btn.active {
      background: #0093d5;
      border-color: #0093d5;
      color: #fff;
    }
    .chat-box {
      background: #1b202c;
      border: 1px solid #293142;
      border-radius: 12px;
      padding: 10px 0;
    }
    .msg-row {
      display: flex;
      gap: 14px;
      padding: 10px 20px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.03);
    }
    .msg-row:last-child { border-bottom: none; }
    .msg-row:hover { background: rgba(255, 255, 255, 0.025); }
    .avatar {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
      margin-top: 2px;
      background: #0093d5;
    }
    .msg-body { min-width: 0; flex: 1; }
    .msg-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
      flex-wrap: wrap;
    }
    .author { font-weight: 600; font-size: 14.5px; color: #ffffff; }
    .user-id { font-size: 11px; color: #6e7a94; font-family: monospace; }
    .timestamp { font-size: 11.5px; color: #8894ab; margin-left: auto; }
    .role-pill {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 4px;
      letter-spacing: 0.4px;
      text-transform: uppercase;
    }
    .role-opener { background: rgba(35, 165, 89, 0.2); color: #57f287; border: 1px solid rgba(35, 165, 89, 0.45); }
    .role-staff { background: rgba(237, 66, 69, 0.2); color: #ff8789; border: 1px solid rgba(237, 66, 69, 0.45); }
    .role-added { background: rgba(250, 166, 26, 0.2); color: #ffd166; border: 1px solid rgba(250, 166, 26, 0.45); }
    .role-member { background: rgba(143, 155, 179, 0.16); color: #c7d0e0; border: 1px solid rgba(143, 155, 179, 0.3); }
    .role-bot { background: rgba(0, 147, 213, 0.22); color: #7cd4ff; border: 1px solid rgba(0, 147, 213, 0.45); }
    .msg-text { font-size: 14.5px; color: #e4e8f0; word-wrap: break-word; overflow-wrap: anywhere; }
    .muted { color: #8f9bb3; }
    .embed {
      margin-top: 8px;
      background: #141821;
      border-left: 4px solid #0093d5;
      border-radius: 6px;
      padding: 10px 14px;
      max-width: 560px;
    }
    .embed-title { font-weight: 600; font-size: 14px; color: #ffffff; margin-bottom: 4px; }
    .embed-desc { font-size: 13.5px; color: #cdd5e6; word-wrap: break-word; }
    .embed-fields { margin-top: 8px; display: grid; gap: 6px; }
    .field-name { font-size: 12px; font-weight: 600; color: #b8c2d6; }
    .field-val { font-size: 13px; color: #e4e8f0; }
    .attachment { margin-top: 8px; }
    .attachment img {
      max-width: min(460px, 100%);
      max-height: 380px;
      border-radius: 8px;
      display: block;
      border: 1px solid #293142;
    }
    .att-caption { font-size: 11.5px; color: #8f9bb3; margin-top: 4px; }
    .file-card {
      background: #141821;
      border: 1px solid #293142;
      border-radius: 8px;
      padding: 8px 12px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
    }
    .attachment a { color: #6ea8fe; text-decoration: none; }
    .attachment a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="breadcrumb">${escapeHtml(ACTIVE_BOT_NAME)} &rsaquo; ${escapeHtml(guild.name)} &rsaquo; #${escapeHtml(channel.name)}</div>
      <h1>Ticket Transcript #${escapeHtml(ticketNumber || channel.name)}</h1>
      <div class="meta-grid">
        <div class="meta-item"><strong>Opened By</strong>${escapeHtml(openerTag)}</div>
        <div class="meta-item"><strong>Claimed By</strong>${escapeHtml(claimedByTag || "Unclaimed")}</div>
        <div class="meta-item"><strong>Closed By</strong>${escapeHtml(closedBy.username || closedBy.tag)}</div>
        <div class="meta-item"><strong>Opened At</strong>${escapeHtml(formatFullDateTime(createdAt))}</div>
        <div class="meta-item"><strong>Messages</strong>${messages.length}</div>
        <div class="meta-item"><strong>Close Reason</strong>${escapeHtml(reason)}</div>
      </div>
      <div class="roster">${rosterHtml}</div>
      <div class="filters">
        <button class="filter-btn active" onclick="filterRole('all', this)">All</button>
        <button class="filter-btn" onclick="filterRole('opener', this)">Opener</button>
        <button class="filter-btn" onclick="filterRole('staff', this)">Staff</button>
        <button class="filter-btn" onclick="filterRole('added', this)">Added</button>
        <button class="filter-btn" onclick="filterRole('bot', this)">Bot</button>
      </div>
    </div>
    <div class="chat-box">
      ${rowsHtml || `<div class="msg-row"><div class="msg-body"><div class="msg-text muted">No messages recorded in this ticket.</div></div></div>`}
    </div>
  </div>
  <script>
    function filterRole(role, btn) {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      document.querySelectorAll('.msg-row').forEach(row => {
        row.style.display = (role === 'all' || row.dataset.role === role) ? '' : 'none';
      });
    }
  </script>
</body>
</html>`;
}

function buildClosedLogEmbed({
  ticketNumber,
  channelName,
  openerUser,
  openerTag,
  closedBy,
  claimedBy,
  createdAt,
  reason,
  method
}) {
  return new EmbedBuilder()
    .setTitle("🔒 Ticket Closed")
    .setColor(0x0093d5)
    .addFields(
      { name: "# Ticket ID", value: `${ticketNumber || channelName}`, inline: false },
      {
        name: "✅ Opened By",
        value: openerUser ? `${openerUser}` : `\`${openerTag}\``,
        inline: false
      },
      { name: "🔒 Closed By", value: `${closedBy}`, inline: false },
      { name: "🕒 Open Time", value: formatFullDateTime(createdAt), inline: false },
      { name: "👤 Claimed By", value: claimedBy || "Unclaimed", inline: false },
      { name: "❓ Reason", value: `${String(reason || "No reason provided").slice(0, 1020)} (${method})`, inline: false }
    )
    .setFooter({ text: `${ACTIVE_BOT_NAME} • Audit Log` })
    .setTimestamp();
}

async function closeTicketChannel({
  channel,
  guild,
  closedBy,
  reason = "No reason provided",
  method = "Command"
}) {
  if (!channel || channel._isClosing) return;
  channel._isClosing = true;

  await channel
    .send("🔒 Closing ticket... Generating HTML transcript and sending logs.")
    .catch(() => null);

  const targetGuild = guild || channel.guild;
  const savedData = ticketStore.tickets?.[channel.id] || {};
  const openerId = resolveOpenerId(channel);
  const openerUser = openerId
    ? await targetGuild.client.users.fetch(openerId).catch(() => null)
    : null;
  const openerTag = openerUser
    ? openerUser.username || openerUser.tag
    : savedData.openerTag || "Unknown User";

  const claimedByUser = savedData.claimedById
    ? await targetGuild.client.users.fetch(savedData.claimedById).catch(() => null)
    : null;
  const claimedByDisplay = claimedByUser
    ? `${claimedByUser}`
    : savedData.claimedByTag || "Unclaimed";
  const claimedByPlain = claimedByUser
    ? claimedByUser.username || claimedByUser.tag
    : savedData.claimedByTag || "Unclaimed";

  const ticketNumber = savedData.ticketNumber || channel.name;
  const createdAt = savedData.createdAt || channel.createdTimestamp || Date.now();
  const staffRoleIds = resolveGuildStaffRoleIds(targetGuild.id);

  const messages = await fetchAllChannelMessages(channel);
  const htmlString = await renderTranscriptHtml({
    channel,
    guild: targetGuild,
    ticketNumber,
    openerId,
    openerTag,
    addedUserIds: savedData.addedUserIds || [],
    claimedByTag: claimedByPlain,
    closedBy,
    reason,
    createdAt,
    messages,
    staffRoleIds
  });
  const htmlBuffer = Buffer.from(htmlString, "utf8");
  const fileName = `transcript-${channel.name}-${Date.now()}.html`;

  const logChannelId = resolveGuildLogChannelId(targetGuild.id);
  if (logChannelId) {
    const logChannel = await targetGuild.channels
      .fetch(logChannelId)
      .catch(() => null);
    if (logChannel && logChannel.isTextBased()) {
      const logEmbed = buildClosedLogEmbed({
        ticketNumber,
        channelName: channel.name,
        openerUser,
        openerTag,
        closedBy,
        claimedBy: claimedByDisplay,
        createdAt,
        reason,
        method
      });

      const logAttachment = new AttachmentBuilder(htmlBuffer, { name: fileName });
      await logChannel
        .send({ embeds: [logEmbed], files: [logAttachment] })
        .catch((err) => {
          console.error("❌ Failed to send ticket log:", err);
        });
    }
  }

  if (openerUser) {
    const dmEmbed = buildClosedLogEmbed({
      ticketNumber,
      channelName: channel.name,
      openerUser,
      openerTag,
      closedBy,
      claimedBy: claimedByDisplay,
      createdAt,
      reason,
      method
    }).setTitle(`🔒 Ticket Closed — ${targetGuild.name}`);

    const dmAttachment = new AttachmentBuilder(htmlBuffer, { name: fileName });
    await openerUser
      .send({ embeds: [dmEmbed], files: [dmAttachment] })
      .catch(() => null);
  }

  if (ticketStore.tickets && ticketStore.tickets[channel.id]) {
    delete ticketStore.tickets[channel.id];
    saveTickets();
    persistStoreSafely();
  }

  await channel
    .delete(`Ticket closed by ${closedBy?.tag || closedBy?.username || "Staff"} (${method}): ${reason}`)
    .catch((err) => {
      console.error("❌ Failed to delete ticket channel:", err);
    });
}

module.exports = {
  closeTicketChannel
};
