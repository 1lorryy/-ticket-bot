const express = require("express");
const crypto = require("crypto");
const { PermissionFlagsBits, ChannelType } = require("discord.js");
const { CLIENT_ID, BOT_NAME, ticketStore } = require("./config");
const {
  MAX_PANEL_BUTTONS,
  slugifyType,
  getGuildConfig,
  setGuildConfig,
  persistStoreSafely
} = require("./guildConfig");
const { buildTicketPanelPayload } = require("./panel");

const ACTIVE_BOT_NAME = BOT_NAME || process.env.BOT_NAME || "World Health Organisation";
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || "";
const SESSION_SECRET = process.env.SESSION_SECRET || "change-me-session-secret";
const PORT = Number(process.env.PORT) || 3000;

function getBaseUrl(req) {
  if (process.env.DASHBOARD_URL) {
    return process.env.DASHBOARD_URL.replace(/\/+$/, "");
  }
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
  const host = req.headers["x-forwarded-host"] || req.get("host");
  return `${proto}://${host}`;
}

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [data, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  });
  return out;
}

function hasManagePerm(permissionsBitfield) {
  try {
    const perms = BigInt(permissionsBitfield || 0);
    const ADMIN = 0x8n;
    const MANAGE_GUILD = 0x20n;
    return (perms & ADMIN) === ADMIN || (perms & MANAGE_GUILD) === MANAGE_GUILD;
  } catch {
    return false;
  }
}

async function canEditGuild(client, userSession, guildId) {
  if (!userSession || !guildId) return false;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return false;

  const oauthGuild = (userSession.guilds || []).find((g) => g.id === guildId);
  if (oauthGuild && hasManagePerm(oauthGuild.permissions)) return true;

  const member = await guild.members.fetch(userSession.user.id).catch(() => null);
  if (!member) return false;
  if (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild)
  ) {
    return true;
  }
  const cfg = getGuildConfig(guildId);
  return (cfg.adminRoleIds || []).some((roleId) => member.roles.cache.has(roleId));
}

function startDashboard(client) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.use((req, _res, next) => {
    const cookies = parseCookies(req);
    req.session = verifySession(cookies.who_dash);
    next();
  });

  app.get("/", (req, res) => {
    if (req.session) return res.redirect("/dashboard");
    res.send(renderLandingHtml());
  });

  app.get("/auth/login", (req, res) => {
    if (!CLIENT_ID || !CLIENT_SECRET) {
      return res
        .status(500)
        .send("Missing CLIENT_ID or DISCORD_CLIENT_SECRET environment variables.");
    }
    const redirectUri = `${getBaseUrl(req)}/auth/callback`;
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "identify guilds"
    });
    res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
  });

app.get("/auth/callback", async (req, res) => {
    const code = req.query.code;
    if (!code) return res.redirect("/");

    if (!CLIENT_ID || !CLIENT_SECRET) {
      return res
        .status(500)
        .send("Missing CLIENT_ID or DISCORD_CLIENT_SECRET in Railway variables.");
    }

    try {
      const redirectUri = `${getBaseUrl(req)}/auth/callback`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: controller.signal,
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          grant_type: "authorization_code",
          code: String(code),
          redirect_uri: redirectUri
        })
      });
      clearTimeout(timeout);

      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        console.error("❌ Discord token exchange failed:", tokenRes.status, tokenData);
        return res
          .status(401)
          .send(
            `Discord OAuth failed (${tokenRes.status}). Check DISCORD_CLIENT_SECRET and Redirect URI: ${redirectUri}`
          );
      }

      const [userRes, guildsRes] = await Promise.all([
        fetch("https://discord.com/api/users/@me", {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        }),
        fetch("https://discord.com/api/users/@me/guilds", {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        })
      ]);

      const user = await userRes.json();
      const guilds = await guildsRes.json();

      if (!userRes.ok || !guildsRes.ok || !user?.id) {
        console.error("❌ Discord user/guilds fetch failed:", userRes.status, guildsRes.status);
        return res.status(502).send("Failed to fetch Discord profile or server list.");
      }

      const manageableGuilds = Array.isArray(guilds)
        ? guilds
            .filter((g) => hasManagePerm(g.permissions))
            .map((g) => ({
              id: g.id,
              name: g.name,
              icon: g.icon,
              permissions: g.permissions
            }))
        : [];

      const cookieToken = signSession({
        user: {
          id: user.id,
          username: user.global_name || user.username,
          avatar: user.avatar
        },
        guilds: manageableGuilds,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000
      });

      res.setHeader(
        "Set-Cookie",
        `who_dash=${encodeURIComponent(cookieToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
      );
      res.redirect("/dashboard");
    } catch (err) {
      console.error("❌ Dashboard OAuth callback error:", err);
      res.status(500).send("Authentication error during Discord callback.");
    }
  });

  app.get("/auth/logout", (_req, res) => {
    res.setHeader("Set-Cookie", "who_dash=; Path=/; HttpOnly; Max-Age=0");
    res.redirect("/");
  });

  app.get("/dashboard", (req, res) => {
    if (!req.session) return res.redirect("/");
    const active = [];
    const invitable = [];

    for (const g of req.session.guilds || []) {
      const botGuild = client.guilds.cache.get(g.id);
      if (botGuild) {
        active.push({
          id: botGuild.id,
          name: botGuild.name,
          iconUrl: botGuild.iconURL({ size: 128 }) || null,
          memberCount: botGuild.memberCount
        });
      } else {
        invitable.push({
          id: g.id,
          name: g.name,
          iconUrl: g.icon
            ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128`
            : null
        });
      }
    }

    const inviteBase = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&permissions=8&scope=bot%20applications.commands`;
    res.send(renderServerPickerHtml(req.session.user, active, invitable, inviteBase));
  });

  app.get("/dashboard/:guildId", async (req, res) => {
    if (!req.session) return res.redirect("/");
    const { guildId } = req.params;
    if (!(await canEditGuild(client, req.session, guildId))) {
      return res.status(403).send("You do not have Manage Server / Admin permissions here.");
    }

    const guild = client.guilds.cache.get(guildId);
    const cfg = getGuildConfig(guildId);

    const roles = guild.roles.cache
      .filter((r) => !r.managed && r.id !== guild.id)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.hexColor }));

    const textChannels = guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildText)
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map((c) => ({ id: c.id, name: c.name }));

    const categories = guild.channels.cache
      .filter((c) => c.type === ChannelType.GuildCategory)
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map((c) => ({ id: c.id, name: c.name }));

    const openTickets = Object.values(ticketStore.tickets || {}).filter(
      (t) => t.guildId === guildId
    );

    res.send(
      renderGuildEditorHtml({
        user: req.session.user,
        guild: {
          id: guild.id,
          name: guild.name,
          iconUrl: guild.iconURL({ size: 128 }) || null
        },
        cfg,
        roles,
        textChannels,
        categories,
        openTickets
      })
    );
  });

  app.post("/api/guild/:guildId/save", async (req, res) => {
    if (!req.session) return res.status(401).json({ ok: false, error: "Not logged in" });
    const { guildId } = req.params;
    if (!(await canEditGuild(client, req.session, guildId))) {
      return res.status(403).json({ ok: false, error: "Forbidden" });
    }

    try {
      const body = req.body || {};
      const cleanPrefix = String(body.prefix || "?").trim().slice(0, 6) || "?";

      const rawButtons = Array.isArray(body.panelButtons) ? body.panelButtons : [];
      const sanitizedButtons = rawButtons.slice(0, MAX_PANEL_BUTTONS).map((b, idx) => {
        const label = String(b.label || `Ticket ${idx + 1}`).trim().slice(0, 40);
        return {
          slot: idx + 1,
          id: slugifyType(b.id || label, `ticket-${idx + 1}`),
          label,
          emoji: b.emoji ? String(b.emoji).trim().slice(0, 32) : "🎫",
          style: ["Primary", "Secondary", "Success", "Danger"].includes(b.style)
            ? b.style
            : "Primary",
          description: String(b.description || "").trim().slice(0, 120),
          categoryId: b.categoryId || null,
          isClaim: Boolean(b.isClaim)
        };
      });

      const catMap = {};
      for (const btn of sanitizedButtons) {
        if (btn.categoryId) catMap[btn.id] = btn.categoryId;
      }

      const updated = setGuildConfig(guildId, {
        prefix: cleanPrefix,
        staffRoleIds: Array.isArray(body.staffRoleIds) ? body.staffRoleIds : [],
        adminRoleIds: Array.isArray(body.adminRoleIds) ? body.adminRoleIds : [],
        pingRoleId: body.pingRoleId || null,
        hosterRoleId: body.hosterRoleId || null,
        logsChannelId: body.logsChannelId || null,
        modLogChannelId: body.logsChannelId || null,
        vouchChannelId: body.vouchChannelId || null,
        panelTitle: body.panelTitle ? String(body.panelTitle).trim().slice(0, 100) : null,
        panelDescription: body.panelDescription
          ? String(body.panelDescription).trim().slice(0, 500)
          : null,
        categories: catMap,
        panelButtons: sanitizedButtons.length ? sanitizedButtons : undefined
      });

      persistStoreSafely();
      res.json({ ok: true, cfg: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post("/api/guild/:guildId/deploy-panel", async (req, res) => {
    if (!req.session) return res.status(401).json({ ok: false, error: "Not logged in" });
    const { guildId } = req.params;
    if (!(await canEditGuild(client, req.session, guildId))) {
      return res.status(403).json({ ok: false, error: "Forbidden" });
    }

    const guild = client.guilds.cache.get(guildId);
    const channelId = req.body?.channelId;
    const channel = guild?.channels.cache.get(channelId);
    if (!channel || !channel.isTextBased()) {
      return res.status(400).json({ ok: false, error: "Invalid text channel selected." });
    }

    try {
      await channel.send(buildTicketPanelPayload(guild));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`🖥️ Web Dashboard listening on port ${PORT}`);
  });
}

function renderLandingHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${ACTIVE_BOT_NAME} — Ticket Dashboard</title>
<style>
  body { margin:0; font-family: Inter, system-ui, sans-serif; background:#0b0e14; color:#f1f5f9; display:flex; align-items:center; justify-content:center; min-height:100vh; }
  .card { background:#131823; border:1px solid #1f2937; border-radius:16px; padding:40px; max-width:460px; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,.45); }
  h1 { margin:0 0 12px; font-size:1.75rem; }
  p { color:#94a3b8; line-height:1.55; margin-bottom:28px; }
  .btn { display:inline-block; background:#5865F2; color:#fff; text-decoration:none; font-weight:600; padding:14px 26px; border-radius:10px; transition:.15s; }
  .btn:hover { background:#4752c4; transform:translateY(-1px); }
</style>
</head>
<body>
  <div class="card">
    <h1>🎫 ${ACTIVE_BOT_NAME}</h1>
    <p>Manage your server's ticket panels, custom categories, staff & admin hierarchies, and live tickets from one place.</p>
    <a class="btn" href="/auth/login">Login with Discord</a>
  </div>
</body>
</html>`;
}

function renderServerPickerHtml(user, active, invitable, inviteBase) {
  const renderCard = (g, isBotIn) => `
    <div class="guild-card">
      <div class="guild-info">
        ${
          g.iconUrl
            ? `<img src="${g.iconUrl}" alt="" />`
            : `<div class="avatar-fallback">${g.name.slice(0, 2).toUpperCase()}</div>`
        }
        <div>
          <div class="guild-name">${escapeHtml(g.name)}</div>
          <div class="guild-sub">${isBotIn ? `${g.memberCount} members • Active` : "Bot not invited yet"}</div>
        </div>
      </div>
      ${
        isBotIn
          ? `<a class="btn primary" href="/dashboard/${g.id}">Manage</a>`
          : `<a class="btn secondary" href="${inviteBase}&guild_id=${g.id}" target="_blank">Invite Bot</a>`
      }
    </div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Select a Server — ${ACTIVE_BOT_NAME}</title>
<style>
  body { margin:0; font-family: Inter, system-ui, sans-serif; background:#0b0e14; color:#f1f5f9; }
  header { background:#131823; border-bottom:1px solid #1f2937; padding:16px 32px; display:flex; justify-content:space-between; align-items:center; }
  .container { max-width:920px; margin:36px auto; padding:0 20px; }
  h2 { font-size:1.25rem; margin:28px 0 14px; color:#cbd5e1; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(280px, 1fr)); gap:16px; }
  .guild-card { background:#131823; border:1px solid #1f2937; border-radius:12px; padding:16px; display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .guild-info { display:flex; align-items:center; gap:12px; min-width:0; }
  .guild-info img, .avatar-fallback { width:44px; height:44px; border-radius:50%; object-fit:cover; background:#1e293b; display:flex; align-items:center; justify-content:center; font-weight:700; flex-shrink:0; }
  .guild-name { font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .guild-sub { font-size:.8rem; color:#94a3b8; }
  .btn { padding:8px 14px; border-radius:8px; text-decoration:none; font-weight:600; font-size:.85rem; white-space:nowrap; }
  .btn.primary { background:#5865F2; color:#fff; }
  .btn.secondary { background:#1e293b; color:#e2e8f0; border:1px solid #334155; }
</style>
</head>
<body>
  <header>
    <strong>🎫 ${ACTIVE_BOT_NAME}</strong>
    <div>Signed in as <strong>${escapeHtml(user.username)}</strong> • <a href="/auth/logout" style="color:#94a3b8">Logout</a></div>
  </header>
  <div class="container">
    <h2>Active Servers</h2>
    <div class="grid">${active.length ? active.map((g) => renderCard(g, true)).join("") : "<p style='color:#64748b'>No active servers found.</p>"}</div>
    <h2>Add Bot to Another Server</h2>
    <div class="grid">${invitable.length ? invitable.map((g) => renderCard(g, false)).join("") : "<p style='color:#64748b'>All your managed servers already have the bot!</p>"}</div>
  </div>
</body>
</html>`;
}

function renderGuildEditorHtml(initialData) {
  const safeJson = JSON.stringify(initialData).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(initialData.guild.name)} — Ticket Dashboard</title>
<style>
  * { box-sizing:border-box; }
  body { margin:0; font-family: Inter, system-ui, sans-serif; background:#0b0e14; color:#f1f5f9; }
  header { position:sticky; top:0; z-index:20; background:#131823; border-bottom:1px solid #1f2937; padding:14px 28px; display:flex; justify-content:space-between; align-items:center; }
  .badge { font-size:.8rem; padding:4px 10px; border-radius:999px; background:#14532d; color:#86efac; font-weight:600; }
  .badge.saving { background:#78350f; color:#fde68a; }
  .layout { max-width:1240px; margin:24px auto; padding:0 20px; display:grid; grid-template-columns:1.35fr 0.85fr; gap:24px; }
  @media (max-width: 960px) { .layout { grid-template-columns:1fr; } }
  .card { background:#131823; border:1px solid #1f2937; border-radius:14px; padding:20px; margin-bottom:20px; }
  h2 { margin:0 0 14px; font-size:1.1rem; }
  label { display:block; font-size:.82rem; color:#94a3b8; margin:12px 0 6px; font-weight:600; }
  input, select, textarea { width:100%; background:#0f131c; border:1px solid #293548; color:#f1f5f9; border-radius:8px; padding:10px 12px; font-size:.9rem; }
  .row-2 { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  .btn { border:none; border-radius:8px; padding:9px 14px; font-weight:600; cursor:pointer; font-size:.85rem; }
  .btn-primary { background:#5865F2; color:#fff; }
  .btn-success { background:#23a559; color:#fff; }
  .btn-danger { background:#da373c; color:#fff; }
  .btn-secondary { background:#1e293b; color:#e2e8f0; border:1px solid #334155; }
  .option-box { background:#0f131c; border:1px solid #263042; border-radius:10px; padding:14px; margin-bottom:12px; }
  .chip-list { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
  .chip { background:#1e293b; border:1px solid #334155; padding:4px 10px; border-radius:999px; font-size:.8rem; display:inline-flex; align-items:center; gap:6px; }
  .chip button { background:none; border:none; color:#f87171; cursor:pointer; font-weight:bold; }
  .discord-preview { background:#2b2d31; border-radius:10px; padding:16px; border-left:4px solid #0093d5; }
  .discord-btns { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
  .d-btn { padding:7px 14px; border-radius:4px; font-size:.85rem; font-weight:600; color:#fff; }
  .d-Primary { background:#5865F2; }
  .d-Success { background:#248046; }
  .d-Secondary { background:#4e5058; }
  .d-Danger { background:#da373c; }
</style>
</head>
<body>
<header>
  <div style="display:flex;align-items:center;gap:12px;">
    <a href="/dashboard" style="color:#94a3b8;text-decoration:none;">← Servers</a>
    <strong>${escapeHtml(initialData.guild.name)}</strong>
  </div>
  <span id="saveStatus" class="badge">💾 Autosaved</span>
</header>

<div class="layout">
  <div>
    <div class="card">
      <h2>⚙️ General, Roles & Channels</h2>
      <div class="row-2">
        <div>
          <label>Command Prefix</label>
          <input id="prefix" maxlength="6" />
        </div>
        <div>
          <label>Ticket / Audit Logs Channel</label>
          <select id="logsChannelId"></select>
        </div>
      </div>
      <div class="row-2">
        <div>
          <label>New Ticket Ping Role</label>
          <select id="pingRoleId"></select>
        </div>
        <div>
          <label>Hoster Role (Claim Tickets Only)</label>
          <select id="hosterRoleId"></select>
        </div>
      </div>
      <div class="row-2">
        <div>
          <label>Add Ticket Staff Role</label>
          <select id="addStaffSelect"></select>
          <div id="staffChips" class="chip-list"></div>
        </div>
        <div>
          <label>Add Admin+ Role (Can Unclaim Any Ticket)</label>
          <select id="addAdminSelect"></select>
          <div id="adminChips" class="chip-list"></div>
        </div>
      </div>
      <label>Vouch Counter Channel</label>
      <select id="vouchChannelId"></select>
    </div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h2 style="margin:0;">🎨 Custom Ticket Buttons & Categories</h2>
        <button class="btn btn-primary" onclick="addButtonOption()">+ Add Option</button>
      </div>
      <label>Panel Title</label>
      <input id="panelTitle" placeholder="🎫 Ticket Center" />
      <label>Panel Description</label>
      <textarea id="panelDescription" rows="2" placeholder="Select a category below to open a private ticket..."></textarea>
      <div id="buttonsContainer" style="margin-top:16px;"></div>
    </div>
  </div>

  <div>
    <div class="card" style="position:sticky;top:76px;">
      <h2>👀 Live Panel Preview & Deploy</h2>
      <div class="discord-preview">
        <div id="prevTitle" style="font-weight:700;font-size:1rem;margin-bottom:6px;"></div>
        <div id="prevDesc" style="font-size:.88rem;color:#dbdee1;white-space:pre-line;"></div>
        <div id="prevButtons" class="discord-btns"></div>
      </div>

      <label style="margin-top:18px;">Send Panel to Channel</label>
      <div style="display:flex;gap:8px;">
        <select id="deployChannelId"></select>
        <button class="btn btn-success" onclick="deployPanel()">Send Panel</button>
      </div>
      <div id="deployMsg" style="font-size:.82rem;margin-top:8px;color:#86efac;"></div>

      <h2 style="margin-top:24px;">📂 Open Tickets (${initialData.openTickets.length})</h2>
      ${
        initialData.openTickets.length
          ? initialData.openTickets
              .map(
                (t) =>
                  `<div style="font-size:.84rem;padding:8px 0;border-bottom:1px solid #1f2937;">
                    <strong>#${t.ticketNumber}</strong> (${escapeHtml(t.panelButtonLabel || t.type)}) — Opener: <code>${t.openerId}</code> • Claimed: <strong>${escapeHtml(t.claimedByTag || "Unclaimed")}</strong>
                  </div>`
              )
              .join("")
          : "<div style='color:#64748b;font-size:.85rem;'>No active tickets right now.</div>"
      }
    </div>
  </div>
</div>

<script>
const STATE = ${safeJson};
const cfg = STATE.cfg;
let saveTimer = null;

function fillSelect(el, items, selectedVal, allowNone = true) {
  el.innerHTML = allowNone ? '<option value="">— None —</option>' : '';
  items.forEach(item => {
    const opt = document.createElement('option');
    opt.value = item.id;
    opt.textContent = item.name;
    if (item.id === selectedVal) opt.selected = true;
    el.appendChild(opt);
  });
}

function triggerAutosave() {
  const badge = document.getElementById('saveStatus');
  badge.textContent = '⏳ Saving...';
  badge.classList.add('saving');
  renderPreview();

  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const res = await fetch('/api/guild/' + STATE.guild.id + '/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg)
    });
    const data = await res.json();
    if (data.ok) {
      badge.textContent = '💾 Autosaved';
      badge.classList.remove('saving');
    } else {
      badge.textContent = '❌ Save Failed';
    }
  }, 350);
}

function renderRoleChips() {
  const roleMap = Object.fromEntries(STATE.roles.map(r => [r.id, r.name]));
  document.getElementById('staffChips').innerHTML = (cfg.staffRoleIds || []).map(id =>
    '<span class="chip">@' + (roleMap[id] || id) + '<button onclick="removeRole(\\'staffRoleIds\\', \\'' + id + '\\')">×</button></span>'
  ).join('');
  document.getElementById('adminChips').innerHTML = (cfg.adminRoleIds || []).map(id =>
    '<span class="chip">@' + (roleMap[id] || id) + '<button onclick="removeRole(\\'adminRoleIds\\', \\'' + id + '\\')">×</button></span>'
  ).join('');
}

function removeRole(key, id) {
  cfg[key] = (cfg[key] || []).filter(x => x !== id);
  renderRoleChips();
  triggerAutosave();
}

function addButtonOption() {
  if ((cfg.panelButtons || []).length >= ${MAX_PANEL_BUTTONS}) {
    alert('Maximum ${MAX_PANEL_BUTTONS} buttons allowed per panel.');
    return;
  }
  const nextSlot = (cfg.panelButtons || []).length + 1;
  cfg.panelButtons.push({
    slot: nextSlot,
    id: 'option-' + nextSlot,
    label: 'Option ' + nextSlot,
    emoji: '🎫',
    style: 'Primary',
    description: '',
    categoryId: null,
    isClaim: false
  });
  renderButtonEditors();
  triggerAutosave();
}

function removeButtonOption(idx) {
  if (cfg.panelButtons.length <= 1) return alert('At least 1 button is required.');
  cfg.panelButtons.splice(idx, 1);
  renderButtonEditors();
  triggerAutosave();
}

function renderButtonEditors() {
  const wrap = document.getElementById('buttonsContainer');
  wrap.innerHTML = '';
  (cfg.panelButtons || []).forEach((btn, idx) => {
    const div = document.createElement('div');
    div.className = 'option-box';
    div.innerHTML = \`
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong>Button #\${idx + 1}</strong>
        <button class="btn btn-danger" style="padding:4px 10px;font-size:.75rem;" onclick="removeButtonOption(\${idx})">Remove</button>
      </div>
      <div class="row-2">
        <div><label>Label</label><input value="\${btn.label || ''}" oninput="cfg.panelButtons[\${idx}].label=this.value;triggerAutosave()" /></div>
        <div><label>Emoji</label><input value="\${btn.emoji || ''}" oninput="cfg.panelButtons[\${idx}].emoji=this.value;triggerAutosave()" /></div>
      </div>
      <div class="row-2">
        <div>
          <label>Color</label>
          <select onchange="cfg.panelButtons[\${idx}].style=this.value;triggerAutosave()">
            \${['Primary','Success','Secondary','Danger'].map(s => '<option value="'+s+'" '+(btn.style===s?'selected':'')+'>'+s+'</option>').join('')}
          </select>
        </div>
        <div>
          <label>Target Category</label>
          <select onchange="cfg.panelButtons[\${idx}].categoryId=this.value||null;triggerAutosave()">
            <option value="">— Auto / None —</option>
            \${STATE.categories.map(c => '<option value="'+c.id+'" '+(btn.categoryId===c.id?'selected':'')+'>'+c.name+'</option>').join('')}
          </select>
        </div>
      </div>
      <label>Description</label>
      <input value="\${btn.description || ''}" oninput="cfg.panelButtons[\${idx}].description=this.value;triggerAutosave()" />
      <label style="display:flex;align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
        <input type="checkbox" style="width:auto;" \${btn.isClaim ? 'checked' : ''} onchange="cfg.panelButtons[\${idx}].isClaim=this.checked;triggerAutosave()" />
        Claim / Prize Ticket (enables Vouch Check & Hoster access)
      </label>
    \`;
    wrap.appendChild(div);
  });
}

function renderPreview() {
  document.getElementById('prevTitle').textContent = cfg.panelTitle || '🎫 ${ACTIVE_BOT_NAME} — Ticket Center';
  const lines = (cfg.panelButtons || []).map(b => (b.emoji || '•') + ' ' + b.label + (b.description ? ' — ' + b.description : '')).join('\\n');
  document.getElementById('prevDesc').textContent = (cfg.panelDescription || 'Select a category below to open a private ticket with our team.') + '\\n\\n' + lines;
  document.getElementById('prevButtons').innerHTML = (cfg.panelButtons || []).map(b =>
    '<span class="d-btn d-' + (b.style || 'Primary') + '">' + (b.emoji ? b.emoji + ' ' : '') + b.label + '</span>'
  ).join('');
}

async function deployPanel() {
  const channelId = document.getElementById('deployChannelId').value;
  const msg = document.getElementById('deployMsg');
  msg.textContent = 'Sending...';
  const res = await fetch('/api/guild/' + STATE.guild.id + '/deploy-panel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId })
  });
  const data = await res.json();
  msg.textContent = data.ok ? '✅ Panel sent to channel!' : ('❌ ' + data.error);
}

// Init fields
document.getElementById('prefix').value = cfg.prefix || '?';
document.getElementById('prefix').oninput = e => { cfg.prefix = e.target.value; triggerAutosave(); };
document.getElementById('panelTitle').value = cfg.panelTitle || '';
document.getElementById('panelTitle').oninput = e => { cfg.panelTitle = e.target.value; triggerAutosave(); };
document.getElementById('panelDescription').value = cfg.panelDescription || '';
document.getElementById('panelDescription').oninput = e => { cfg.panelDescription = e.target.value; triggerAutosave(); };

fillSelect(document.getElementById('logsChannelId'), STATE.textChannels, cfg.logsChannelId);
document.getElementById('logsChannelId').onchange = e => { cfg.logsChannelId = e.target.value || null; triggerAutosave(); };

fillSelect(document.getElementById('vouchChannelId'), STATE.textChannels, cfg.vouchChannelId);
document.getElementById('vouchChannelId').onchange = e => { cfg.vouchChannelId = e.target.value || null; triggerAutosave(); };

fillSelect(document.getElementById('deployChannelId'), STATE.textChannels, STATE.textChannels[0]?.id, false);

fillSelect(document.getElementById('pingRoleId'), STATE.roles, cfg.pingRoleId);
document.getElementById('pingRoleId').onchange = e => { cfg.pingRoleId = e.target.value || null; triggerAutosave(); };

fillSelect(document.getElementById('hosterRoleId'), STATE.roles, cfg.hosterRoleId);
document.getElementById('hosterRoleId').onchange = e => { cfg.hosterRoleId = e.target.value || null; triggerAutosave(); };

fillSelect(document.getElementById('addStaffSelect'), STATE.roles, '');
document.getElementById('addStaffSelect').onchange = e => {
  if (e.target.value && !(cfg.staffRoleIds || []).includes(e.target.value)) {
    cfg.staffRoleIds = [...(cfg.staffRoleIds || []), e.target.value];
    renderRoleChips();
    triggerAutosave();
  }
  e.target.value = '';
};

fillSelect(document.getElementById('addAdminSelect'), STATE.roles, '');
document.getElementById('addAdminSelect').onchange = e => {
  if (e.target.value && !(cfg.adminRoleIds || []).includes(e.target.value)) {
    cfg.adminRoleIds = [...(cfg.adminRoleIds || []), e.target.value];
    renderRoleChips();
    triggerAutosave();
  }
  e.target.value = '';
};

renderRoleChips();
renderButtonEditors();
renderPreview();
</script>
</body>
</html>`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

module.exports = { startDashboard };
