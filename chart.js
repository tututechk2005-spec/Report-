const https = require('https');
const http  = require('http');
const db    = require('./database');
const logger = require('./logger');

// Uses QuickChart.io — free, no API key, no local dependencies
const QUICKCHART_HOST = 'quickchart.io';

// ─── DATE HELPERS ─────────────────────────────────────────────────────────────

function dateKey(isoStr) {
  return isoStr ? isoStr.slice(0, 10) : null; // "2025-06-24"
}

function lastNDays(n) {
  const days = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function shortDate(iso) {
  // "2025-06-24" → "Jun 24"
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// ─── BUILD PER-DAY STATS FOR A USER ──────────────────────────────────────────

function buildDailyStats(userId, days = 30) {
  const labels = lastNDays(days);
  const trades = db.trades.forUser(userId).filter((t) => t.status === 'closed' && t.close_time);

  // Map: date → { profit, trades, wins, losses }
  const map = {};
  for (const label of labels) map[label] = { profit: 0, trades: 0, wins: 0, losses: 0 };

  for (const t of trades) {
    const key = dateKey(t.close_time);
    if (map[key] !== undefined) {
      map[key].profit  += t.profit || 0;
      map[key].trades  += 1;
      if ((t.profit || 0) >= 0) map[key].wins   += 1;
      else                      map[key].losses  += 1;
    }
  }

  return { labels, map };
}

// ─── BUILD CHART CONFIG (Chart.js JSON) ───────────────────────────────────────

function buildChartConfig(userId, days = 30) {
  const { labels, map } = buildDailyStats(userId, days);

  const profits = labels.map((d) => parseFloat(map[d].profit.toFixed(2)));
  const cumulative = [];
  let cum = 0;
  for (const p of profits) { cum += p; cumulative.push(parseFloat(cum.toFixed(2))); }

  const bgColors = profits.map((v) => v >= 0 ? 'rgba(0,210,91,0.75)' : 'rgba(255,71,87,0.75)');
  const bdColors = profits.map((v) => v >= 0 ? 'rgba(0,210,91,1)'    : 'rgba(255,71,87,1)');

  const shortLabels = labels.map(shortDate);

  // Show every Nth label to avoid crowding
  const step = days > 14 ? 5 : 1;
  const displayLabels = shortLabels.map((l, i) => i % step === 0 ? l : '');

  return {
    type: 'bar',
    data: {
      labels: displayLabels,
      datasets: [
        {
          type: 'bar',
          label: 'Daily P&L (USDT)',
          data: profits,
          backgroundColor: bgColors,
          borderColor: bdColors,
          borderWidth: 1,
          yAxisID: 'yBar',
          order: 2,
        },
        {
          type: 'line',
          label: 'Cumulative P&L',
          data: cumulative,
          borderColor: 'rgba(255,214,0,1)',
          backgroundColor: 'rgba(255,214,0,0.08)',
          borderWidth: 2,
          pointRadius: days > 14 ? 0 : 3,
          fill: true,
          tension: 0.3,
          yAxisID: 'yLine',
          order: 1,
        },
      ],
    },
    options: {
      plugins: {
        legend: {
          display: true,
          labels: { color: '#e0e0e0', font: { size: 13 } },
        },
        title: {
          display: true,
          text: `📊 ${days}-Day Performance Report`,
          color: '#ffffff',
          font: { size: 16, weight: 'bold' },
        },
      },
      scales: {
        x: {
          ticks: { color: '#aaaaaa', font: { size: 10 }, maxRotation: 45 },
          grid:  { color: 'rgba(255,255,255,0.06)' },
        },
        yBar: {
          position: 'left',
          ticks: { color: '#aaaaaa', font: { size: 11 },
            callback: (v) => (v >= 0 ? '+' : '') + v + ' $' },
          grid:  { color: 'rgba(255,255,255,0.08)' },
          title: { display: true, text: 'Daily P&L', color: '#888', font: { size: 11 } },
        },
        yLine: {
          position: 'right',
          ticks: { color: 'rgba(255,214,0,0.8)', font: { size: 11 },
            callback: (v) => (v >= 0 ? '+' : '') + v + ' $' },
          grid:  { drawOnChartArea: false },
          title: { display: true, text: 'Cumulative', color: 'rgba(255,214,0,0.8)', font: { size: 11 } },
        },
      },
      backgroundColor: '#1a1a2e',
    },
  };
}

// ─── FETCH IMAGE BUFFER FROM QUICKCHART ──────────────────────────────────────

function fetchChartBuffer(chartConfig) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      chart:           chartConfig,
      width:           800,
      height:          420,
      backgroundColor: '#1a1a2e',
      format:          'png',
    });

    const options = {
      hostname: QUICKCHART_HOST,
      path:     '/chart',
      method:   'POST',
      headers: {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const chunks = [];
    const req = https.request(options, (res) => {
      if (res.statusCode !== 200) {
        return reject(new Error(`QuickChart HTTP ${res.statusCode}`));
      }
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });

    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('QuickChart timeout')); });
    req.write(body);
    req.end();
  });
}

// ─── BUILD DAILY REPORT TEXT ──────────────────────────────────────────────────

function buildReportText(userId, days = 30) {
  const { labels, map } = buildDailyStats(userId, days);
  const user = db.users.findById(userId);

  let totalProfit = 0, totalTrades = 0, totalWins = 0, totalLosses = 0;
  let bestDay = { date: '', profit: -Infinity };
  let worstDay = { date: '', profit: Infinity };

  for (const label of labels) {
    const d = map[label];
    totalProfit  += d.profit;
    totalTrades  += d.trades;
    totalWins    += d.wins;
    totalLosses  += d.losses;
    if (d.profit > bestDay.profit)  bestDay  = { date: shortDate(label), profit: d.profit };
    if (d.profit < worstDay.profit) worstDay = { date: shortDate(label), profit: d.profit };
  }

  const wr      = totalTrades > 0 ? ((totalWins / totalTrades) * 100).toFixed(1) : '0.0';
  const netSign = totalProfit >= 0 ? '+' : '';
  const name    = user?.first_name || user?.username || 'Trader';
  const mkt     = user?.market_type === 'futures' ? '📊 Futures' : '📈 Spot';

  // Today's stats
  const todayKey = new Date().toISOString().slice(0, 10);
  const today = map[todayKey] || { profit: 0, trades: 0, wins: 0, losses: 0 };
  const todaySign = today.profit >= 0 ? '+' : '';

  return (
    `🌅 <b>Good morning, ${name}!</b>\n` +
    `📊 Your <b>${days}-Day Performance Report</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
    `📅 <b>Today So Far</b>\n` +
    `  Trades: ${today.trades}  |  W: ${today.wins}  L: ${today.losses}\n` +
    `  P&L: <b>${todaySign}${today.profit.toFixed(2)} USDT</b>\n\n` +
    `📆 <b>${days}-Day Summary</b>\n` +
    `  Total Trades: <b>${totalTrades}</b>\n` +
    `  Wins: 🟢 ${totalWins}  |  Losses: 🔴 ${totalLosses}\n` +
    `  Win Rate: <b>${wr}%</b>\n` +
    `  Net P&L: <b>${netSign}${totalProfit.toFixed(2)} USDT</b>\n\n` +
    `🏆 Best Day:  ${bestDay.date !== '' ? `${bestDay.date} <code>+${bestDay.profit.toFixed(2)}</code>` : 'N/A'}\n` +
    `📉 Worst Day: ${worstDay.date !== '' ? `${worstDay.date} <code>${worstDay.profit.toFixed(2)}</code>` : 'N/A'}\n\n` +
    `💰 Current Balance: <b>${(user?.balance || 0).toFixed(2)} USDT</b>\n` +
    `🏦 Market: ${mkt}\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
    `<i>Keep going — consistency beats perfection. 💪</i>`
  );
}

// ─── SEND REPORT TO A USER ────────────────────────────────────────────────────

async function sendDailyReport(bot, userId, days = 30) {
  try {
    const chartConfig = buildChartConfig(userId, days);
    const caption     = buildReportText(userId, days);

    let imgBuffer;
    try {
      imgBuffer = await fetchChartBuffer(chartConfig);
    } catch (err) {
      logger.warn(`Chart image fetch failed for ${userId}`, { err: err.message });
      // Fall back to text-only report
      await bot.telegram.sendMessage(userId, caption, { parse_mode: 'HTML' });
      return;
    }

    await bot.telegram.sendPhoto(
      userId,
      { source: imgBuffer, filename: `pnl_${userId}_${Date.now()}.png` },
      { caption, parse_mode: 'HTML' }
    );

    logger.info(`Daily report sent to ${userId}`);
  } catch (err) {
    logger.error(`Failed to send daily report to ${userId}`, { err: err.message });
  }
}

// ─── SEND REPORT TO ALL ELIGIBLE USERS ───────────────────────────────────────

async function sendDailyReportsToAll(bot) {
  const users = db.users
    .getAll()
    .filter((u) => u.subscription === 'active' && !u.banned && u.api_key);

  logger.info(`Sending daily reports to ${users.length} users`);

  for (const user of users) {
    await sendDailyReport(bot, user.telegram_id);
    // Rate-limit: 1 message per 100ms to stay within Telegram limits
    await new Promise((r) => setTimeout(r, 120));
  }
}

// ─── ADMIN SUMMARY REPORT ─────────────────────────────────────────────────────

async function sendAdminDailySummary(bot, adminId) {
  try {
    const trades  = db.trades.getAll();
    const todayKey = new Date().toISOString().slice(0, 10);
    const todayTrades = trades.filter(
      (t) => t.status === 'closed' && t.close_time && t.close_time.startsWith(todayKey)
    );

    const wins   = todayTrades.filter((t) => t.profit > 0);
    const losses = todayTrades.filter((t) => t.profit <= 0);
    const profit = todayTrades.reduce((s, t) => s + (t.profit || 0), 0);
    const wr     = todayTrades.length > 0
      ? ((wins.length / todayTrades.length) * 100).toFixed(1)
      : '0.0';

    const users     = db.users.getAll();
    const activated = users.filter((u) => u.auto_trading).length;
    const subscribed = users.filter((u) => u.subscription === 'active').length;

    const msg =
      `🌅 <b>Admin Daily Summary</b>\n` +
      `📅 ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `📈 <b>Today's Trading</b>\n` +
      `  Total Trades: <b>${todayTrades.length}</b>\n` +
      `  Wins: 🟢 ${wins.length}  |  Losses: 🔴 ${losses.length}\n` +
      `  Win Rate: <b>${wr}%</b>\n` +
      `  Gross P&L: <b>${profit >= 0 ? '+' : ''}${profit.toFixed(2)} USDT</b>\n\n` +
      `👥 <b>Users</b>\n` +
      `  Total: ${users.length}  |  Subscribed: ${subscribed}\n` +
      `  Auto Trading ON: <b>${activated}</b>\n\n` +
      `📡 Signals Today: <b>${db.signals.getAll().filter((s) => s.timestamp?.startsWith(todayKey)).length}</b>\n` +
      `🔓 Open Trades: <b>${db.trades.countOpen()}</b>`;

    await bot.telegram.sendMessage(adminId, msg, { parse_mode: 'HTML' });
  } catch (err) {
    logger.error('Admin daily summary failed', { err: err.message });
  }
}

// ─── ON-DEMAND: GET CHART FOR A USER (for dashboard button) ──────────────────

async function sendUserChartOnDemand(bot, userId, days = 30) {
  await sendDailyReport(bot, userId, days);
}

module.exports = {
  sendDailyReportsToAll,
  sendAdminDailySummary,
  sendUserChartOnDemand,
  buildReportText,
};
