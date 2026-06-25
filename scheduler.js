const { publicSpot, publicFutures } = require('./binance');
const { analyzeSymbol } = require('./strategy');
const { openTrade, monitorTrades, updateUserBalances } = require('./trading');
const { sendDailyReportsToAll, sendAdminDailySummary } = require('./chart');
const db = require('./database');
const logger = require('./logger');
const { SCAN_INTERVAL, MIN_SPOT_VOLUME, MIN_FUTURES_VOLUME } = require('./config');

let scanTimer    = null;
let monitorTimer = null;
let balanceTimer = null;
let subTimer     = null;
let reportTimer  = null;
let isScanning   = false;
let botRef       = null;

// ─── NOTIFY ──────────────────────────────────────────────────────────────────

async function notify(telegramId, text) {
  if (!botRef) return;
  try {
    await botRef.telegram.sendMessage(telegramId, text, { parse_mode: 'HTML' });
  } catch (e) {
    logger.debug(`Notify failed for ${telegramId}`, { err: e.message });
  }
}

// ─── DURATION ────────────────────────────────────────────────────────────────

function duration(start, end) {
  const ms = new Date(end) - new Date(start);
  const m  = Math.floor(ms / 60000);
  const h  = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m` : `${m}m`;
}

// ─── BROADCAST SIGNAL ────────────────────────────────────────────────────────

async function broadcastSignal(signal) {
  const users = db.users.getAll().filter((u) => u.subscription === 'active' && !u.banned);
  const e     = signal.signal === 'BUY' ? '🟢' : '🔴';
  const mType = signal.market_type === 'futures' ? '📊 Futures' : '📈 Spot';

  const msg =
    `${e} <b>${signal.signal} ${signal.symbol}</b> [${mType}]\n\n` +
    `📍 Entry: <code>${signal.entry}</code>\n` +
    `🛡 Stop Loss: <code>${signal.sl}</code>\n` +
    `🎯 Take Profit: <code>${signal.tp}</code>\n` +
    `⚖️ Risk/Reward: <b>${signal.rr}R</b>\n` +
    `📊 Confidence: <b>${signal.confidence}</b>\n` +
    `✅ Signals: ${signal.confirmations.slice(0, 5).join(' • ')}\n` +
    `⏰ ${new Date(signal.timestamp).toUTCString()}`;

  for (const u of users) await notify(u.telegram_id, msg);
}

// ─── SCAN ONE MARKET ─────────────────────────────────────────────────────────

async function scanMarket(client, marketType, minVolume) {
  const pairs = await client.getActivePairs(minVolume);
  if (!pairs.length) return [];

  const top   = pairs.slice(0, 50);
  const BATCH = 10;
  const results = [];

  for (let i = 0; i < top.length; i += BATCH) {
    const batch = top.slice(i, i + BATCH);
    const settled = await Promise.allSettled(
      batch.map((p) => analyzeSymbol(client, p.symbol))
    );
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value) results.push({ ...r.value, market_type: marketType });
    }
    if (i + BATCH < top.length) await new Promise((r) => setTimeout(r, 400));
  }

  return results;
}

// ─── MAIN MARKET SCAN ────────────────────────────────────────────────────────

async function runMarketScan() {
  if (isScanning) return;
  isScanning = true;

  try {
    logger.info('Market scan started (Spot + Futures)');

    const [spotResult, futuresResult] = await Promise.allSettled([
      scanMarket(publicSpot,    'spot',    MIN_SPOT_VOLUME),
      scanMarket(publicFutures, 'futures', MIN_FUTURES_VOLUME),
    ]);

    if (spotResult.status === 'rejected') {
      logger.error('Spot scan failed', { err: spotResult.reason?.message || String(spotResult.reason) });
    }
    if (futuresResult.status === 'rejected') {
      logger.error('Futures scan failed', { err: futuresResult.reason?.message || String(futuresResult.reason) });
    }

    const signals = [
      ...(spotResult.status    === 'fulfilled' ? spotResult.value    : []),
      ...(futuresResult.status === 'fulfilled' ? futuresResult.value : []),
    ];

    logger.info(`Scan complete — ${signals.length} signals`, {
      spot:    spotResult.status    === 'fulfilled' ? spotResult.value.length    : `ERR:${spotResult.reason?.message}`,
      futures: futuresResult.status === 'fulfilled' ? futuresResult.value.length : `ERR:${futuresResult.reason?.message}`,
    });

    for (const sig of signals) {
      const saved = await db.signals.create(sig);
      sig.signal_id = saved.signal_id;

      await broadcastSignal(saved);

      // Auto-execute for eligible users
      const autoUsers = db.users.getAll().filter((u) =>
        u.auto_trading &&
        u.subscription === 'active' &&
        u.api_key &&
        !u.banned &&
        u.market_type === sig.market_type
      );

      for (const user of autoUsers) {
        const result = await openTrade(user, sig);
        if (result.success) {
          const e      = sig.signal === 'BUY' ? '🟢' : '🔴';
          const mLabel = sig.market_type === 'futures' ? '📊 Futures' : '📈 Spot';
          await notify(
            user.telegram_id,
            `${e} <b>Trade Opened Automatically</b> [${mLabel}]\n\n` +
            `📌 ${sig.signal} <b>${sig.symbol}</b>\n` +
            `📍 Entry: <code>${result.trade.entry}</code>\n` +
            `🛡 SL: <code>${result.trade.sl}</code>\n` +
            `🎯 TP: <code>${result.trade.tp}</code>\n` +
            `📦 Qty: <code>${result.trade.quantity}</code>\n` +
            `🆔 ID: <code>${result.trade.trade_id.slice(0, 8)}</code>`
          );
        }
      }
    }
  } catch (err) {
    logger.error('Market scan error', { err: err.message });
  } finally {
    isScanning = false;
  }
}

// ─── TRADE MONITOR ───────────────────────────────────────────────────────────

async function runMonitor() {
  try {
    await monitorTrades();

    const justClosed = db.trades.getAll().filter((t) => {
      if (t.status !== 'closed' || !t.close_time || t.notified) return false;
      return Date.now() - new Date(t.close_time).getTime() < 70000;
    });

    for (const t of justClosed) {
      const user = db.users.findById(t.user_id);
      if (!user) continue;
      const e = t.profit >= 0 ? '✅' : '❌';
      await notify(
        user.telegram_id,
        `${e} <b>Trade Closed</b>\n\n` +
        `📌 ${t.side} <b>${t.symbol}</b>\n` +
        `📍 Entry: <code>${t.entry}</code>\n` +
        `📤 Close: <code>${t.close_price || 'N/A'}</code>\n` +
        `💰 P&L: <b>${t.profit >= 0 ? '+' : ''}${t.profit} USDT</b>\n` +
        `📋 Reason: ${t.close_reason || 'Manual'}\n` +
        `⏱ Duration: ${t.open_time && t.close_time ? duration(t.open_time, t.close_time) : 'N/A'}`
      );
      await db.trades.update(t.trade_id, { notified: true });
    }
  } catch (err) {
    logger.error('Monitor error', { err: err.message });
  }
}

// ─── SUBSCRIPTION CHECK ──────────────────────────────────────────────────────

async function checkSubscriptions() {
  const now = new Date();
  for (const user of db.users.getAll()) {
    if (user.subscription === 'active' && user.subscription_expiry && user.plan !== 'lifetime') {
      if (now > new Date(user.subscription_expiry)) {
        await db.users.update(user.telegram_id, { subscription: 'inactive', auto_trading: false });
        await notify(
          user.telegram_id,
          '⚠️ <b>Subscription Expired</b>\n\nYour plan has expired and auto trading has been paused.\n\nContact admin to renew.'
        );
      }
    }
  }
}

// ─── DAILY REPORT (08:00 UTC every day) ──────────────────────────────────────

// Returns milliseconds until the next 08:00 UTC
function msUntilNextReport() {
  const now  = new Date();
  const next = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    8, 0, 0, 0
  ));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

async function runDailyReport() {
  if (!botRef) return;
  logger.info('Daily PnL report job started');
  try {
    const { config } = require('./config');
    await Promise.allSettled([
      sendDailyReportsToAll(botRef),
      sendAdminDailySummary(botRef, config.bot.adminChatId),
    ]);
  } catch (err) {
    logger.error('Daily report job error', { err: err.message });
  } finally {
    // Schedule next report exactly 24 hours later
    reportTimer = setTimeout(async () => { await runDailyReport(); }, 24 * 60 * 60 * 1000);
  }
}

function scheduleFirstDailyReport() {
  const ms = msUntilNextReport();
  const hh = Math.floor(ms / 3600000);
  const mm = Math.floor((ms % 3600000) / 60000);
  logger.info(`Daily report scheduled — first send in ${hh}h ${mm}m (08:00 UTC)`);
  reportTimer = setTimeout(async () => { await runDailyReport(); }, ms);
}

// ─── START / STOP ─────────────────────────────────────────────────────────────

function start(bot) {
  botRef = bot;
  const settings = db.settings.get();
  const interval = (settings.scan_interval || SCAN_INTERVAL) * 1000;

  logger.info(`Background workers starting — scan every ${interval / 1000}s`);

  // First scan after 8 seconds (let bot finish starting)
  setTimeout(runMarketScan, 8000);

  scanTimer    = setInterval(runMarketScan,      interval);
  monitorTimer = setInterval(runMonitor,         15000);
  balanceTimer = setInterval(updateUserBalances, 60000);
  subTimer     = setInterval(checkSubscriptions, 300000);

  scheduleFirstDailyReport();

  logger.info('All background workers running');
}

function stop() {
  [scanTimer, monitorTimer, balanceTimer, subTimer].forEach((t) => {
    if (t) clearInterval(t);
  });
  if (reportTimer) clearTimeout(reportTimer);
  logger.info('Background workers stopped');
}

function updateScanInterval(seconds) {
  if (scanTimer) clearInterval(scanTimer);
  scanTimer = setInterval(runMarketScan, seconds * 1000);
}

module.exports = { start, stop, updateScanInterval, runMarketScan };
