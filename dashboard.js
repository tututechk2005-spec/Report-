const { Markup } = require('telegraf');
const { createClient } = require('./binance');
const db = require('./database');
const logger = require('./logger');

// ─── KEYBOARDS ───────────────────────────────────────────────────────────────

function mainUserKeyboard(user) {
  const tradingBtn = user && user.auto_trading
    ? Markup.button.text('🔴 Auto Trading OFF')
    : Markup.button.text('🟢 Auto Trading ON');

  return Markup.keyboard([
    ['🏠 Home',           '📊 Dashboard'],
    ['🔑 Connect Binance','💰 Balance'],
    ['📈 Active Trades',  '📜 Trade History'],
    [tradingBtn,          '⚙️ Settings'],
    ['🎁 Referral',       '💳 Subscription'],
    ['ℹ️ Help'],
  ]).resize();
}

function dashboardInlineKeyboard(user) {
  const tradingBtn = user && user.auto_trading
    ? Markup.button.callback('🔴 Auto Trading OFF', 'trading_off')
    : Markup.button.callback('🟢 Auto Trading ON', 'trading_on');

  return Markup.inlineKeyboard([
    [tradingBtn],
    [
      Markup.button.callback('💰 Balance',         'balance'),
      Markup.button.callback('📈 Active Trades',   'active_trades'),
    ],
    [
      Markup.button.callback('📜 Trade History',   'trade_history'),
      Markup.button.callback('📊 Statistics',      'statistics'),
    ],
    [
      Markup.button.callback('📉 PnL Chart 30D',   'pnl_chart_30'),
      Markup.button.callback('📉 PnL Chart 7D',    'pnl_chart_7'),
    ],
    [
      Markup.button.callback('⚙️ Settings',        'user_settings'),
      Markup.button.callback('🔑 Change API',      'change_api'),
    ],
    [
      Markup.button.callback('🎁 Referral',        'referral'),
      Markup.button.callback('💳 Subscription',    'subscription'),
    ],
  ]);
}

// ─── DASHBOARD TEXT ──────────────────────────────────────────────────────────

function renderDashboard(user) {
  const subIcon  = user.subscription === 'active' ? '✅' : '❌';
  const tradIcon = user.auto_trading ? '🟢 ON' : '🔴 OFF';
  const mType    = user.market_type
    ? user.market_type === 'futures' ? '📊 Futures' : '📈 Spot'
    : '—';
  const expiry   = user.subscription === 'active' && user.subscription_expiry && user.plan !== 'lifetime'
    ? `\n📅 Expiry: <i>${new Date(user.subscription_expiry).toLocaleDateString()}</i>`
    : user.plan === 'lifetime' ? '\n♾️ Lifetime access' : '';
  const net = ((user.total_profit || 0) - (user.total_loss || 0)).toFixed(2);

  return (
    `╔═══════════════════════════╗\n` +
    `║   📊  <b>TRADING DASHBOARD</b>   ║\n` +
    `╚═══════════════════════════╝\n\n` +
    `👤 <b>User:</b> ${user.first_name || user.username || 'Trader'}\n` +
    `💰 <b>Balance:</b> <code>${(user.balance || 0).toFixed(4)} USDT</code>\n` +
    `🏦 <b>Market:</b> ${mType}\n` +
    `📋 <b>Subscription:</b> ${subIcon} ${user.subscription.toUpperCase()}${expiry}\n` +
    `🤖 <b>Auto Trading:</b> ${tradIcon}\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
    `📈 <b>Active Trades:</b> ${user.active_trades || 0}\n` +
    `📦 <b>Total Trades:</b> ${user.total_trades || 0}\n` +
    `✅ <b>Total Profit:</b> <code>+${(user.total_profit || 0).toFixed(4)} USDT</code>\n` +
    `❌ <b>Total Loss:</b> <code>-${(user.total_loss || 0).toFixed(4)} USDT</code>\n` +
    `💹 <b>Net P&L:</b> <code>${parseFloat(net) >= 0 ? '+' : ''}${net} USDT</code>`
  );
}

// ─── SHOW DASHBOARD ──────────────────────────────────────────────────────────

async function showDashboard(ctx, user) {
  const text = renderDashboard(user);
  const kb   = dashboardInlineKeyboard(user);
  if (ctx.callbackQuery) {
    try { await ctx.editMessageText(text, { parse_mode: 'HTML', ...kb }); return; } catch {}
  }
  await ctx.reply(text, { parse_mode: 'HTML', ...kb });
}

// ─── BALANCE ─────────────────────────────────────────────────────────────────

async function handleBalance(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user || !user.api_key) {
    return ctx.answerCbQuery('⚠️ Connect Binance first', { show_alert: true });
  }
  await ctx.answerCbQuery('Fetching balance…');
  try {
    const client = createClient(user);
    const bal = await client.getBalance();
    await db.users.update(user.telegram_id, { balance: bal.free });
    const mType = user.market_type === 'futures' ? '📊 Futures' : '📈 Spot';
    await ctx.reply(
      `💰 <b>Account Balance</b> [${mType}]\n\n` +
      `🟢 <b>Available:</b> <code>${bal.free.toFixed(4)} USDT</code>\n` +
      `🔒 <b>Locked:</b> <code>${bal.locked.toFixed(4)} USDT</code>\n` +
      `📊 <b>Total:</b> <code>${bal.total.toFixed(4)} USDT</code>\n\n` +
      `✅ Can Trade: ${bal.canTrade ? 'Yes' : 'No'}\n` +
      `⏰ ${new Date().toUTCString()}`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]) }
    );
  } catch (err) {
    await ctx.reply('❌ Balance fetch failed: ' + err.message, {
      ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
    });
  }
}

// ─── ACTIVE TRADES ───────────────────────────────────────────────────────────

async function handleActiveTrades(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.answerCbQuery('User not found');
  await ctx.answerCbQuery();

  const trades = db.trades.openForUser(user.telegram_id);
  if (!trades.length) {
    return ctx.reply('📈 <b>Active Trades</b>\n\nNo open positions.', {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
    });
  }

  let msg = `📈 <b>Active Trades (${trades.length})</b>\n\n`;
  for (const t of trades.slice(0, 10)) {
    const e = t.side === 'BUY' ? '🟢' : '🔴';
    const m = t.market_type === 'futures' ? '[F]' : '[S]';
    msg +=
      `${e} ${m} <b>${t.symbol}</b>\n` +
      `  Entry: <code>${t.entry}</code>  SL: <code>${t.sl}</code>  TP: <code>${t.tp}</code>\n` +
      `  Qty: ${t.quantity}  Open: ${new Date(t.open_time).toLocaleTimeString()}\n\n`;
  }

  await ctx.reply(msg, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
  });
}

// ─── TRADE HISTORY ───────────────────────────────────────────────────────────

async function handleTradeHistory(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.answerCbQuery('User not found');
  await ctx.answerCbQuery();

  const trades = db.trades
    .forUser(user.telegram_id)
    .filter((t) => t.status === 'closed')
    .sort((a, b) => new Date(b.close_time) - new Date(a.close_time))
    .slice(0, 15);

  if (!trades.length) {
    return ctx.reply('📜 <b>Trade History</b>\n\nNo closed trades yet.', {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
    });
  }

  let msg = `📜 <b>Trade History (last ${trades.length})</b>\n\n`;
  for (const t of trades) {
    const e = t.profit >= 0 ? '✅' : '❌';
    const m = t.market_type === 'futures' ? '[F]' : '[S]';
    msg +=
      `${e} ${m} <b>${t.symbol}</b> ${t.side}\n` +
      `  P&L: <code>${t.profit >= 0 ? '+' : ''}${t.profit?.toFixed(4)} USDT</code>  ` +
      `${new Date(t.close_time).toLocaleDateString()}\n\n`;
  }

  await ctx.reply(msg, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
  });
}

// ─── STATISTICS ──────────────────────────────────────────────────────────────

async function handleStatistics(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.answerCbQuery('User not found');
  await ctx.answerCbQuery();

  const all    = db.trades.forUser(user.telegram_id);
  const closed = all.filter((t) => t.status === 'closed');
  const wins   = closed.filter((t) => t.profit > 0);
  const losses = closed.filter((t) => t.profit <= 0);
  const wr     = closed.length ? ((wins.length / closed.length) * 100).toFixed(1) : '0.0';
  const avgW   = wins.length ? (wins.reduce((s, t) => s + t.profit, 0) / wins.length).toFixed(4) : '0';
  const avgL   = losses.length ? (losses.reduce((s, t) => s + Math.abs(t.profit), 0) / losses.length).toFixed(4) : '0';
  const net    = ((user.total_profit || 0) - (user.total_loss || 0)).toFixed(2);
  const spotT  = all.filter((t) => t.market_type === 'spot').length;
  const futT   = all.filter((t) => t.market_type === 'futures').length;

  const msg =
    `📊 <b>Trading Statistics</b>\n\n` +
    `📦 Total Trades: <b>${closed.length}</b>\n` +
    `  📈 Spot: ${spotT}  |  📊 Futures: ${futT}\n` +
    `✅ Wins: <b>${wins.length}</b>  ❌ Losses: <b>${losses.length}</b>\n` +
    `🎯 Win Rate: <b>${wr}%</b>\n\n` +
    `💰 Total Profit: <code>+${(user.total_profit || 0).toFixed(4)} USDT</code>\n` +
    `📉 Total Loss: <code>-${(user.total_loss || 0).toFixed(4)} USDT</code>\n` +
    `💹 Net P&L: <code>${parseFloat(net) >= 0 ? '+' : ''}${net} USDT</code>\n\n` +
    `📈 Avg Win: <code>${avgW} USDT</code>\n` +
    `📉 Avg Loss: <code>${avgL} USDT</code>\n` +
    `🔄 Open Trades: <b>${user.active_trades || 0}</b>`;

  await ctx.reply(msg, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
  });
}

// ─── USER SETTINGS ───────────────────────────────────────────────────────────

async function handleUserSettings(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.answerCbQuery('User not found');
  await ctx.answerCbQuery();

  const settings = db.settings.get();
  const msg =
    `⚙️ <b>Your Settings</b>\n\n` +
    `⚠️ Risk Per Trade: <b>${settings.risk_percent}%</b>\n` +
    `📊 Max Active Trades: <b>${settings.max_trades}</b>\n` +
    `🔄 Scan Interval: <b>${settings.scan_interval}s</b>\n` +
    `🏦 Market Type: <b>${user.market_type ? user.market_type.toUpperCase() : '—'}</b>\n` +
    `🤖 Auto Trading: <b>${user.auto_trading ? 'ON' : 'OFF'}</b>\n` +
    `💳 Subscription: <b>${user.subscription.toUpperCase()}</b>\n\n` +
    `<i>Contact admin to change risk or subscription settings.</i>`;

  await ctx.reply(msg, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Back', 'dashboard')]]),
  });
}

// ─── AUTO TRADING ON / OFF ───────────────────────────────────────────────────

async function handleAutoTradingOn(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.answerCbQuery('User not found', { show_alert: true });

  if (!user.api_key) {
    return ctx.answerCbQuery('⚠️ Connect Binance first!', { show_alert: true });
  }
  if (user.subscription !== 'active') {
    await ctx.answerCbQuery('⚠️ Active subscription required', { show_alert: true });
    return ctx.reply(
      '💳 <b>Subscription Required</b>\n\nYou need an active plan to enable auto trading.\n\nContact admin to subscribe.',
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('💳 Subscription', 'subscription')]]),
      }
    );
  }
  await db.users.update(user.telegram_id, { auto_trading: true });
  await ctx.answerCbQuery('✅ Auto Trading enabled!');
  const fresh = db.users.findById(user.telegram_id);
  await showDashboard(ctx, fresh);
}

async function handleAutoTradingOff(ctx) {
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.answerCbQuery('User not found', { show_alert: true });
  await db.users.update(user.telegram_id, { auto_trading: false });
  await ctx.answerCbQuery('🔴 Auto Trading disabled');
  const fresh = db.users.findById(user.telegram_id);
  await showDashboard(ctx, fresh);
}

module.exports = {
  mainUserKeyboard,
  dashboardInlineKeyboard,
  renderDashboard,
  showDashboard,
  handleBalance,
  handleActiveTrades,
  handleTradeHistory,
  handleStatistics,
  handleUserSettings,
  handleAutoTradingOn,
  handleAutoTradingOff,
};
