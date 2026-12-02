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
      ? `<div class="msg-text">${escapeHtml(m.content).replace(/\n/g, "<br>")}</div>` : "";  let attachmentsHtml = ""; if (m.attachments?.size) { const items = await Promise.all( Array.from(m.attachments.values()).map(async (att) => { const safeUrl = escapeHtml(att.url \vert{}\vert{} ""); const safeName = escapeHtml(att.name \vert{}\vert{} "attachment"); const sizeText = typeof att.size === "number" ? ` (${(att.size / 1024).toFixed(1)} KB)`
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
          ${contentHtml}${embedsHtml}
          ${attachmentsHtml}${fallbackEmpty}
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
