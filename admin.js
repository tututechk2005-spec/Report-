const { Markup } = require('telegraf');
const db = require('./database');
const logger = require('./logger');
const { config } = require('./config');

function isAdmin(ctx) {
  return String(ctx.from?.id) === String(config.bot.adminChatId);
}

// ─── ADMIN REPLY KEYBOARD (shown automatically for admin) ────────────────────

function adminReplyKeyboard() {
  return Markup.keyboard([
    ['👥 Users',        '📈 Trades'],
    ['📊 Statistics',   '📢 Broadcast'],
    ['⚙️ Settings',     '💰 Revenue'],
    ['🔒 Ban User',     '✅ Unban User'],
    ['🗑 Delete User',  '💳 Grant Sub'],
    ['📥 Export Data',  '📤 Import Data'],
    ['📋 Logs',         '🔄 Restart Bot'],
  ]).resize();
}

// ─── ADMIN PANEL OVERVIEW ────────────────────────────────────────────────────

async function showAdminPanel(ctx) {
  const users   = db.users;
  const trades  = db.trades;
  const signals = db.signals;

  const msg =
    `🔐 <b>ADMIN PANEL</b>\n\n` +
    `👥 Total Users: <b>${users.count()}</b>\n` +
    `  📈 Spot: ${users.countSpot()}  |  📊 Futures: ${users.countFutures()}\n` +
    `🤖 Auto Trading ON: <b>${users.countActive()}</b>\n` +
    `💳 Subscribed: <b>${users.countSubscribed()}</b>\n` +
    `🚫 Banned: <b>${users.countBanned()}</b>\n\n` +
    `📈 Total Trades: <b>${trades.count()}</b>\n` +
    `🔓 Open Trades: <b>${trades.countOpen()}</b>\n` +
    `💰 Total P&L: <b>${trades.totalProfit()} USDT</b>\n` +
    `📡 Total Signals: <b>${signals.count()}</b>\n\n` +
    `⏰ ${new Date().toUTCString()}\n\n` +
    `<i>Use the keyboard buttons below to manage the bot.</i>`;

  await ctx.reply(msg, { parse_mode: 'HTML', ...adminReplyKeyboard() });
}

// ─── USERS ───────────────────────────────────────────────────────────────────

async function handleAdminUsers(ctx) {
  const all   = db.users.getAll();
  const shown = all.slice(0, 25);

  if (!all.length) return ctx.reply('No users registered yet.');

  let msg = `👥 <b>Users (${all.length} total)</b>\n\n`;
  for (const u of shown) {
    const sub  = u.subscription === 'active' ? '✅' : '❌';
    const bot  = u.auto_trading ? '🤖' : '—';
    const ban  = u.banned ? ' 🚫' : '';
    const mkt  = u.market_type ? `[${u.market_type[0].toUpperCase()}]` : '';
    msg +=
      `${sub}${bot}${ban} ${mkt} <b>${u.first_name || u.username || 'N/A'}</b>\n` +
      `  ID: <code>${u.telegram_id}</code>  Bal: ${(u.balance || 0).toFixed(2)} USDT  Trades: ${u.total_trades || 0}\n\n`;
  }
  if (all.length > 25) msg += `<i>...and ${all.length - 25} more</i>`;

  await ctx.reply(msg, { parse_mode: 'HTML' });
}

// ─── TRADES ──────────────────────────────────────────────────────────────────

async function handleAdminTrades(ctx) {
  const trades = db.trades.getAll()
    .sort((a, b) => new Date(b.open_time) - new Date(a.open_time))
    .slice(0, 20);

  if (!trades.length) return ctx.reply('No trades yet.');

  let msg = `📈 <b>Recent Trades (${db.trades.count()} total)</b>\n\n`;
  for (const t of trades) {
    const e = t.status === 'open' ? '🟡' : (t.profit >= 0 ? '✅' : '❌');
    const m = t.market_type === 'futures' ? '[F]' : '[S]';
    msg +=
      `${e} ${m} <b>${t.symbol}</b> ${t.side} | UID: <code>${t.user_id}</code>\n` +
      `  Entry: ${t.entry}  P&L: <code>${(t.profit || 0).toFixed(4)}</code>  ${t.status}\n\n`;
  }

  await ctx.reply(msg, { parse_mode: 'HTML' });
}

// ─── STATISTICS ──────────────────────────────────────────────────────────────

async function handleAdminStats(ctx) {
  const users  = db.users.getAll();
  const trades = db.trades.getAll();
  const sigs   = db.signals.getAll();
  const closed = trades.filter((t) => t.status === 'closed');
  const wins   = closed.filter((t) => t.profit > 0);
  const wr     = closed.length ? ((wins.length / closed.length) * 100).toFixed(1) : '0';
  const profit = closed.filter((t) => t.profit > 0).reduce((s, t) => s + t.profit, 0).toFixed(2);
  const loss   = closed.filter((t) => t.profit < 0).reduce((s, t) => s + Math.abs(t.profit), 0).toFixed(2);

  const spotT    = trades.filter((t) => t.market_type === 'spot').length;
  const futuresT = trades.filter((t) => t.market_type === 'futures').length;

  const msg =
    `📊 <b>Bot Statistics</b>\n\n` +
    `👥 <b>Users</b>\n` +
    `  Total: ${users.length}  |  Subscribed: ${db.users.countSubscribed()}\n` +
    `  Spot users: ${db.users.countSpot()}  |  Futures: ${db.users.countFutures()}\n` +
    `  Active bots: ${db.users.countActive()}  |  Banned: ${db.users.countBanned()}\n\n` +
    `📈 <b>Trades</b>\n` +
    `  Total: ${trades.length}  Open: ${db.trades.countOpen()}  Closed: ${closed.length}\n` +
    `  Spot: ${spotT}  |  Futures: ${futuresT}\n` +
    `  Win Rate: ${wr}%  (${wins.length}W / ${closed.length - wins.length}L)\n\n` +
    `💰 <b>Financials</b>\n` +
    `  Profit: +${profit} USDT  |  Loss: -${loss} USDT\n` +
    `  Net: ${(parseFloat(profit) - parseFloat(loss)).toFixed(2)} USDT\n\n` +
    `📡 Signals Generated: ${sigs.length}`;

  await ctx.reply(msg, { parse_mode: 'HTML' });
}

// ─── REVENUE ─────────────────────────────────────────────────────────────────

async function handleAdminRevenue(ctx) {
  const users = db.users.getAll();
  const plans = { daily: 2.99, weekly: 9.99, monthly: 29.99, lifetime: 99.99 };
  const planCount = { daily: 0, weekly: 0, monthly: 0, lifetime: 0 };

  for (const u of users) {
    if (u.plan && planCount[u.plan] !== undefined) planCount[u.plan]++;
  }

  const totalRevenue = Object.entries(planCount)
    .reduce((s, [plan, cnt]) => s + (plans[plan] || 0) * cnt, 0)
    .toFixed(2);

  const active  = users.filter((u) => u.subscription === 'active').length;
  const expired = users.filter((u) => u.subscription !== 'active' && u.plan).length;

  const msg =
    `💰 <b>Revenue Overview</b>\n\n` +
    `✅ Active Subscribers: <b>${active}</b>\n` +
    `❌ Expired: <b>${expired}</b>\n\n` +
    `📅 Daily ($2.99): <b>${planCount.daily}</b> → $${(planCount.daily * 2.99).toFixed(2)}\n` +
    `📆 Weekly ($9.99): <b>${planCount.weekly}</b> → $${(planCount.weekly * 9.99).toFixed(2)}\n` +
    `🗓 Monthly ($29.99): <b>${planCount.monthly}</b> → $${(planCount.monthly * 29.99).toFixed(2)}\n` +
    `♾️ Lifetime ($99.99): <b>${planCount.lifetime}</b> → $${(planCount.lifetime * 99.99).toFixed(2)}\n\n` +
    `💵 <b>Total Estimated Revenue: $${totalRevenue}</b>\n\n` +
    `<i>Based on current subscriptions granted.</i>`;

  await ctx.reply(msg, { parse_mode: 'HTML' });
}

// ─── BROADCAST ───────────────────────────────────────────────────────────────

const broadcastSessions = {};

async function handleAdminBroadcast(ctx) {
  broadcastSessions[ctx.from.id] = true;
  await ctx.reply(
    '📢 <b>Broadcast</b>\n\nSend the message to broadcast to <b>all users</b>.\n\n<i>Type /cancel to abort.</i>',
    { parse_mode: 'HTML' }
  );
}

async function handleBroadcastText(ctx, bot) {
  if (!broadcastSessions[ctx.from.id]) return false;
  delete broadcastSessions[ctx.from.id];

  if (ctx.message.text === '/cancel') return ctx.reply('Cancelled.');

  const users = db.users.getAll().filter((u) => !u.banned);
  await ctx.reply(`📢 Broadcasting to ${users.length} users…`);
  let ok = 0, fail = 0;
  for (const u of users) {
    try {
      await bot.telegram.sendMessage(
        u.telegram_id,
        `📢 <b>Announcement</b>\n\n${ctx.message.text}`,
        { parse_mode: 'HTML' }
      );
      ok++;
    } catch { fail++; }
    await new Promise((r) => setTimeout(r, 40));
  }
  await ctx.reply(`✅ Broadcast done — Sent: ${ok}  Failed: ${fail}`);
  return true;
}

// ─── SETTINGS ────────────────────────────────────────────────────────────────

async function handleAdminSettings(ctx) {
  const s = db.settings.get();
  await ctx.reply(
    `⚙️ <b>Bot Settings</b>\n\n` +
    `⚠️ Risk Per Trade: <b>${s.risk_percent}%</b>\n` +
    `🔄 Scan Interval: <b>${s.scan_interval}s</b>\n` +
    `📈 Max Active Trades: <b>${s.max_trades}</b>\n` +
    `🔧 Maintenance Mode: <b>${s.maintenance ? 'ON' : 'OFF'}</b>\n\n` +
    `Reply with one of these to change:\n` +
    `<code>set risk 2</code>\n` +
    `<code>set interval 60</code>\n` +
    `<code>set maxtrades 10</code>\n` +
    `<code>set maintenance on</code>`,
    { parse_mode: 'HTML' }
  );
}

async function handleSettingCommand(ctx) {
  const text = ctx.message?.text?.trim() || '';
  const match = text.match(/^set\s+(\w+)\s+(.+)$/i);
  if (!match) return false;

  const [, key, val] = match;
  const lKey = key.toLowerCase();

  if (lKey === 'risk') {
    const v = parseFloat(val);
    if (isNaN(v) || v <= 0 || v > 100) return ctx.reply('❌ Invalid risk value (e.g. 1)');
    await db.settings.update({ risk_percent: v });
    return ctx.reply(`✅ Risk set to <b>${v}%</b>`, { parse_mode: 'HTML' });
  }
  if (lKey === 'interval') {
    const v = parseInt(val);
    if (isNaN(v) || v < 10) return ctx.reply('❌ Minimum interval is 10 seconds');
    await db.settings.update({ scan_interval: v });
    return ctx.reply(`✅ Scan interval set to <b>${v}s</b>`, { parse_mode: 'HTML' });
  }
  if (lKey === 'maxtrades') {
    const v = parseInt(val);
    if (isNaN(v) || v < 1) return ctx.reply('❌ Invalid value');
    await db.settings.update({ max_trades: v });
    return ctx.reply(`✅ Max trades set to <b>${v}</b>`, { parse_mode: 'HTML' });
  }
  if (lKey === 'maintenance') {
    const v = val.toLowerCase() === 'on';
    await db.settings.update({ maintenance: v });
    return ctx.reply(`✅ Maintenance mode <b>${v ? 'ON' : 'OFF'}</b>`, { parse_mode: 'HTML' });
  }
  return false;
}

// ─── USER ACTION SESSIONS ─────────────────────────────────────────────────────

const actionSessions = {};

async function promptAction(ctx, action) {
  actionSessions[ctx.from.id] = { action };
  const labels = {
    ban: '🔒 Ban',
    unban: '✅ Unban',
    delete: '🗑 Delete',
    grant: '💳 Grant Subscription',
  };
  await ctx.reply(`${labels[action] || action}\n\nEnter the <b>Telegram ID</b> of the user:`, {
    parse_mode: 'HTML',
  });
}

async function handleActionInput(ctx, bot) {
  const session = actionSessions[ctx.from.id];
  if (!session) return false;

  const targetId = ctx.message.text.trim();

  // Grant sub — needs plan selection
  if (session.action === 'grant' && !session.plan) {
    const user = db.users.findById(targetId);
    if (!user) { delete actionSessions[ctx.from.id]; return ctx.reply('❌ User not found.'); }
    actionSessions[ctx.from.id] = { action: 'grant', targetId };
    return ctx.reply(
      `Select subscription plan for <code>${targetId}</code>:`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [Markup.button.callback('📅 Daily',   `gp_daily_${targetId}`),
           Markup.button.callback('📆 Weekly',  `gp_weekly_${targetId}`)],
          [Markup.button.callback('🗓 Monthly', `gp_monthly_${targetId}`),
           Markup.button.callback('♾️ Lifetime', `gp_lifetime_${targetId}`)],
        ]),
      }
    );
  }

  delete actionSessions[ctx.from.id];

  const user = db.users.findById(targetId);
  if (!user) return ctx.reply('❌ User not found.');

  if (session.action === 'ban') {
    await db.users.update(targetId, { banned: true, auto_trading: false });
    await ctx.reply(`🔒 User <code>${targetId}</code> banned.`, { parse_mode: 'HTML' });
    try { await bot.telegram.sendMessage(targetId, '🔒 Your account has been banned. Contact support.'); } catch {}
  } else if (session.action === 'unban') {
    await db.users.update(targetId, { banned: false });
    await ctx.reply(`✅ User <code>${targetId}</code> unbanned.`, { parse_mode: 'HTML' });
    try { await bot.telegram.sendMessage(targetId, '✅ Your account has been reinstated.'); } catch {}
  } else if (session.action === 'delete') {
    await db.users.delete(targetId);
    await ctx.reply(`🗑 User <code>${targetId}</code> deleted.`, { parse_mode: 'HTML' });
  }

  return true;
}

async function handleGrantPlan(ctx, bot) {
  const data    = ctx.callbackQuery?.data || '';
  const match   = data.match(/^gp_(\w+)_(.+)$/);
  if (!match) return ctx.answerCbQuery();

  const [, plan, targetId] = match;
  const days = { daily: 1, weekly: 7, monthly: 30, lifetime: null };
  const d    = days[plan];

  const expiry = d ? (() => { const dt = new Date(); dt.setDate(dt.getDate() + d); return dt.toISOString(); })() : null;

  await db.users.update(targetId, {
    subscription: 'active',
    plan,
    subscription_expiry: expiry,
  });

  await ctx.answerCbQuery(`✅ ${plan} plan granted`);
  await ctx.reply(
    `✅ <b>${plan.toUpperCase()}</b> granted to <code>${targetId}</code>\n` +
    (expiry ? `Expires: ${new Date(expiry).toLocaleDateString()}` : 'Lifetime access'),
    { parse_mode: 'HTML' }
  );

  try {
    await bot.telegram.sendMessage(
      targetId,
      `🎉 <b>Subscription Activated!</b>\n\n` +
      `Plan: <b>${plan.toUpperCase()}</b>\n` +
      (expiry ? `Expires: ${new Date(expiry).toLocaleDateString()}\n` : '♾️ Lifetime access\n') +
      `\nGo to your dashboard and enable Auto Trading!`,
      { parse_mode: 'HTML' }
    );
  } catch {}
}

// ─── EXPORT ──────────────────────────────────────────────────────────────────

async function handleExport(ctx) {
  const data = {
    exported_at: new Date().toISOString(),
    users:    db.users.getAll().map((u) => ({ ...u, api_key: '***', api_secret: '***' })),
    trades:   db.trades.getAll(),
    signals:  db.signals.recent(200),
    settings: db.settings.get(),
  };
  const buf = Buffer.from(JSON.stringify(data, null, 2), 'utf8');
  try {
    await ctx.replyWithDocument(
      { source: buf, filename: `export_${Date.now()}.json` },
      { caption: '📥 Bot data export (API keys redacted)' }
    );
  } catch (err) {
    await ctx.reply('❌ Export failed: ' + err.message);
  }
}

// ─── IMPORT ──────────────────────────────────────────────────────────────────

async function handleImport(ctx) {
  await ctx.reply(
    '📤 <b>Import Data</b>\n\nSend a JSON file previously exported from this bot.\n\n' +
    '⚠️ <b>Warning:</b> This will OVERWRITE existing user data. Proceed with caution.',
    { parse_mode: 'HTML' }
  );
}

async function processImportFile(ctx) {
  const doc = ctx.message?.document;
  if (!doc || !doc.file_name?.endsWith('.json')) return false;

  try {
    const link = await ctx.telegram.getFileLink(doc.file_id);
    const https = require('https');
    const raw   = await new Promise((resolve, reject) => {
      let data = '';
      https.get(link.href, (res) => {
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve(data));
      }).on('error', reject);
    });

    const imported = JSON.parse(raw);
    let restored = 0;

    if (Array.isArray(imported.users)) {
      const fs = require('fs');
      const { config } = require('./config');
      fs.writeFileSync(config.paths.users, JSON.stringify(imported.users, null, 2));
      restored++;
    }
    if (Array.isArray(imported.trades)) {
      const fs = require('fs');
      const { config } = require('./config');
      fs.writeFileSync(config.paths.trades, JSON.stringify(imported.trades, null, 2));
      restored++;
    }

    await ctx.reply(`✅ Import complete — ${restored} data sets restored.`);
    return true;
  } catch (err) {
    await ctx.reply('❌ Import failed: ' + err.message);
    return true;
  }
}

// ─── LOGS ────────────────────────────────────────────────────────────────────

async function handleAdminLogs(ctx) {
  const logs = logger.getLogs(40);
  const text = logs.length ? logs.join('\n') : 'No logs today.';
  await ctx.reply(
    `📋 <b>Recent Logs</b>\n\n<pre>${text.slice(-3800)}</pre>`,
    { parse_mode: 'HTML' }
  );
}

// ─── API ERROR LOGS ───────────────────────────────────────────────────────────

async function handleApiErrorLogs(ctx) {
  const errors = db.apiErrors.recent(20);
  if (!errors.length) return ctx.reply('No API errors logged.');
  let msg = `⚠️ <b>API Error Log (last ${errors.length})</b>\n\n`;
  for (const e of errors) {
    msg +=
      `👤 UID: <code>${e.user_id}</code>  @${e.username || 'N/A'}\n` +
      `📅 ${new Date(e.time).toLocaleString()}\n` +
      `🏦 Market: ${e.market_type}\n` +
      `❌ ${e.error_message}\n` +
      (e.binance_code ? `Binance Code: <code>${e.binance_code}</code>\n` : '') +
      `\n`;
  }
  await ctx.reply(msg, { parse_mode: 'HTML' });
}

// ─── RESTART ─────────────────────────────────────────────────────────────────

async function handleRestart(ctx) {
  await ctx.reply('🔄 Restarting bot process…');
  logger.info('Admin triggered restart');
  setTimeout(() => process.exit(0), 1000);
}

module.exports = {
  isAdmin,
  adminReplyKeyboard,
  showAdminPanel,
  handleAdminUsers,
  handleAdminTrades,
  handleAdminStats,
  handleAdminRevenue,
  handleAdminBroadcast,
  handleBroadcastText,
  handleAdminSettings,
  handleSettingCommand,
  promptAction,
  handleActionInput,
  handleGrantPlan,
  handleExport,
  handleImport,
  processImportFile,
  handleAdminLogs,
  handleApiErrorLogs,
  handleRestart,
  broadcastSessions,
  actionSessions,
};
