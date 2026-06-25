const { Telegraf, Markup } = require('telegraf');
const { BinanceSpotClient, BinanceFuturesClient } = require('./binance');
const {
  mainUserKeyboard,
  showDashboard,
  handleBalance,
  handleActiveTrades,
  handleTradeHistory,
  handleStatistics,
  handleUserSettings,
  handleAutoTradingOn,
  handleAutoTradingOff,
} = require('./dashboard');
const { sendUserChartOnDemand } = require('./chart');
const { applyReferral, buildReferralPage, getOrCreateCode } = require('./referral');
const {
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
} = require('./admin');
const db = require('./database');
const logger = require('./logger');
const { config } = require('./config');

// ─── API SETUP SESSIONS ──────────────────────────────────────────────────────
// Keyed by userId: { step, marketType, testnet, api_key }
const setupSessions = {};

// ─── WELCOME TEXT ─────────────────────────────────────────────────────────────

function buildWelcome(user) {
  const name = user?.first_name || user?.username || 'Trader';
  return (
    `┌──────────────────────────────┐\n` +
    `│  🤖  <b>AI CRYPTO TRADING BOT</b>   │\n` +
    `└──────────────────────────────┘\n\n` +
    `👋 Welcome back, <b>${name}</b>!\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
    `🧠 <b>ICT Strategy Engine</b>\n` +
    `📡 <b>Live Spot + Futures Analysis</b>\n` +
    `⚡ <b>Instant Auto Trade Execution</b>\n` +
    `🛡 <b>Risk Management Built-in</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
    `📊 <b>Platform Stats</b>\n` +
    `👥 Users: <b>${db.users.count()}</b>\n` +
    `📡 Signals: <b>${db.signals.count()}</b>\n` +
    `💹 Trades: <b>${db.trades.count()}</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
    `💡 <b>Strategy uses:</b>\n` +
    `• Order Blocks  • Fair Value Gaps\n` +
    `• BOS / CHoCH   • Liquidity Sweeps\n` +
    `• EMA + RSI + Volume + ATR\n\n` +
    `🚀 <i>Select an option from the keyboard below.</i>`
  );
}

// ─── CREATE BOT ──────────────────────────────────────────────────────────────

function createBot() {
  const bot = new Telegraf(config.bot.token);

  // ─── /START ───────────────────────────────────────────────────────────────

  bot.start(async (ctx) => {
    try {
      const from    = ctx.from;
      const payload = ctx.startPayload || ''; // deep-link param: /start REF1234ABCD
      const isNew   = !db.users.findById(from.id);

      let user = db.users.findById(from.id);
      if (!user) {
        user = await db.users.create({
          telegram_id: from.id,
          username:    from.username   || '',
          first_name:  from.first_name || '',
        });
        logger.info(`New user: ${from.id} @${from.username}`);
      }

      const settings = db.settings.get();
      if (settings.maintenance && !isAdmin(ctx)) {
        return ctx.reply('🔧 Bot is under maintenance. Please try again later.');
      }

      // Admin gets admin keyboard automatically
      if (isAdmin(ctx)) {
        await showAdminPanel(ctx);
        return;
      }

      // ── REFERRAL CODE HANDLING ───────────────────────────────────────────
      if (isNew && payload && payload.startsWith('REF')) {
        // Run async so welcome renders first
        setImmediate(() => applyReferral(from.id, payload, bot).catch(() => {}));
      }

      const kb = mainUserKeyboard(user);

      try {
        await ctx.replyWithPhoto(
          { url: 'https://i.imgur.com/7sMJBgJ.png' },
          { caption: buildWelcome(user), parse_mode: 'HTML', ...kb }
        );
      } catch {
        await ctx.reply(buildWelcome(user), { parse_mode: 'HTML', ...kb });
      }
    } catch (err) {
      logger.error('/start error', { err: err.message });
    }
  });

  // ─── INLINE: DASHBOARD ────────────────────────────────────────────────────

  bot.action('dashboard', async (ctx) => {
    await ctx.answerCbQuery();
    const user = db.users.findById(ctx.from.id);
    if (!user) return ctx.reply('Use /start first.');
    await showDashboard(ctx, user);
  });

  // ─── INLINE: AUTO TRADING ─────────────────────────────────────────────────

  bot.action('trading_on',  handleAutoTradingOn);
  bot.action('trading_off', handleAutoTradingOff);

  // ─── INLINE: DASHBOARD TABS ───────────────────────────────────────────────

  bot.action('balance',      handleBalance);
  bot.action('active_trades', handleActiveTrades);
  bot.action('trade_history', handleTradeHistory);
  bot.action('statistics',   handleStatistics);
  bot.action('user_settings', handleUserSettings);

  // ─── INLINE: CHANGE API ───────────────────────────────────────────────────

  bot.action('change_api', async (ctx) => {
    await ctx.answerCbQuery();
    await askMarketType(ctx);
  });

  // ─── INLINE: MARKET TYPE SELECTION ───────────────────────────────────────

  bot.action(/^market_(spot|futures)(_testnet)?$/, async (ctx) => {
    await ctx.answerCbQuery();
    const marketType = ctx.match[1];
    const testnet    = !!ctx.match[2];
    setupSessions[ctx.from.id] = { step: 'api_key', marketType, testnet };

    const label = marketType === 'futures'
      ? `📊 Futures${testnet ? ' [Testnet]' : ''}`
      : `📈 Spot${testnet ? ' [Testnet]' : ''}`;

    await ctx.reply(
      `${label} selected.\n\n🔑 Enter your Binance <b>API Key</b>:`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'cancel_setup')]]),
      }
    );
  });

  bot.action('cancel_setup', async (ctx) => {
    delete setupSessions[ctx.from.id];
    await ctx.answerCbQuery('Cancelled');
    const user = db.users.findById(ctx.from.id);
    await showDashboard(ctx, user || { telegram_id: ctx.from.id, auto_trading: false, subscription: 'inactive' });
  });

  // ─── INLINE: SUBSCRIPTION ─────────────────────────────────────────────────

  bot.action('subscription', async (ctx) => {
    await ctx.answerCbQuery();
    const user = db.users.findById(ctx.from.id);
    await showSubscription(ctx, user);
  });

  bot.action('copy_id', async (ctx) => {
    await ctx.answerCbQuery(`Your Telegram ID: ${ctx.from.id}`, { show_alert: true });
  });

  // ─── INLINE: REFERRAL PAGE ───────────────────────────────────────────────

  bot.action('referral', async (ctx) => {
    await ctx.answerCbQuery();
    await showReferralPage(ctx, bot);
  });

  // ─── INLINE: PNL CHART ────────────────────────────────────────────────────

  bot.action(/^pnl_chart_(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery('📊 Generating your chart…');
    const days = parseInt(ctx.match[1]) || 30;
    const user = db.users.findById(ctx.from.id);
    if (!user) return ctx.reply('Use /start first.');
    await ctx.reply(`📊 Building your <b>${days}-day PnL chart</b>… Please wait.`, { parse_mode: 'HTML' });
    await sendUserChartOnDemand(bot, ctx.from.id, days);
  });

  // ─── INLINE: ADMIN GRANT PLAN ─────────────────────────────────────────────

  bot.action(/^gp_/, (ctx) => handleGrantPlan(ctx, bot));

  // ─── REPLY KEYBOARD — TEXT ROUTING ───────────────────────────────────────

  bot.on('text', async (ctx) => {
    if (!ctx.from) return; // ignore channel posts / anonymous messages
    const userId = ctx.from.id;
    const text   = ctx.message.text?.trim() || '';

    // ── ADMIN TEXT ROUTING ─────────────────────────────────────────────────
    if (isAdmin(ctx)) {
      // Broadcast session
      if (broadcastSessions[userId]) {
        await handleBroadcastText(ctx, bot);
        return;
      }
      // Action session (ban/unban/delete/grant)
      if (actionSessions[userId]) {
        await handleActionInput(ctx, bot);
        return;
      }
      // Settings commands: "set risk 2", "set interval 60" etc.
      if (await handleSettingCommand(ctx)) return;

      // Admin reply keyboard buttons
      switch (text) {
        case '👥 Users':         return handleAdminUsers(ctx);
        case '📈 Trades':        return handleAdminTrades(ctx);
        case '📊 Statistics':    return handleAdminStats(ctx);
        case '📢 Broadcast':     return handleAdminBroadcast(ctx);
        case '⚙️ Settings':      return handleAdminSettings(ctx);
        case '💰 Revenue':       return handleAdminRevenue(ctx);
        case '🔒 Ban User':      return promptAction(ctx, 'ban');
        case '✅ Unban User':    return promptAction(ctx, 'unban');
        case '🗑 Delete User':   return promptAction(ctx, 'delete');
        case '💳 Grant Sub':     return promptAction(ctx, 'grant');
        case '📥 Export Data':   return handleExport(ctx);
        case '📤 Import Data':   return handleImport(ctx);
        case '📋 Logs':          return handleAdminLogs(ctx);
        case '🔄 Restart Bot':   return handleRestart(ctx);
        case '🏠 Home':          return showAdminPanel(ctx);
      }
      return;
    }

    // ── USER API SETUP FLOW ────────────────────────────────────────────────
    const session = setupSessions[userId];
    if (session) {
      if (session.step === 'api_key') {
        setupSessions[userId] = { ...session, api_key: text, step: 'api_secret' };
        return ctx.reply(
          '✅ API Key saved.\n\n🔐 Now enter your Binance <b>Secret Key</b>:',
          {
            parse_mode: 'HTML',
            ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'cancel_setup')]]),
          }
        );
      }

      if (session.step === 'api_secret') {
        const { marketType, testnet, api_key } = session;
        const api_secret = text;
        delete setupSessions[userId];

        await ctx.reply('🔄 Verifying API credentials with Binance…');
        await verifyAndSave(ctx, userId, marketType, testnet, api_key, api_secret, bot);
        return;
      }
    }

    // ── USER REPLY KEYBOARD BUTTONS ───────────────────────────────────────
    const user = db.users.findById(userId);

    switch (text) {
      case '🏠 Home': {
        const kb = mainUserKeyboard(user);
        try {
          await ctx.replyWithPhoto(
            { url: 'https://i.imgur.com/7sMJBgJ.png' },
            { caption: buildWelcome(user), parse_mode: 'HTML', ...kb }
          );
        } catch {
          await ctx.reply(buildWelcome(user), { parse_mode: 'HTML', ...kb });
        }
        return;
      }
      case '📊 Dashboard':
        return user ? showDashboard(ctx, user) : ctx.reply('Use /start first.');
      case '🔑 Connect Binance':
        return askMarketType(ctx);
      case '💰 Balance':
        return handleBalance({ ...ctx, answerCbQuery: () => {}, callbackQuery: null });
      case '📈 Active Trades':
        return handleActiveTrades({ ...ctx, answerCbQuery: () => {}, callbackQuery: null });
      case '📜 Trade History':
        return handleTradeHistory({ ...ctx, answerCbQuery: () => {}, callbackQuery: null });
      case '🟢 Auto Trading ON':
        return handleAutoTradingOn({ ...ctx, answerCbQuery: (msg, opts) => opts?.show_alert ? ctx.reply(msg) : null, callbackQuery: true });
      case '🔴 Auto Trading OFF':
        return handleAutoTradingOff({ ...ctx, answerCbQuery: () => {}, callbackQuery: true });
      case '⚙️ Settings':
        return handleUserSettings({ ...ctx, answerCbQuery: () => {}, callbackQuery: null });
      case '🎁 Referral':
        return showReferralPage(ctx, bot);
      case '💳 Subscription':
        return showSubscription(ctx, user);
      case 'ℹ️ Help':
        return showHelp(ctx);
    }
  });

  // ─── DOCUMENT HANDLER (for import) ───────────────────────────────────────

  bot.on('document', async (ctx) => {
    if (!isAdmin(ctx)) return;
    await processImportFile(ctx);
  });

  // ─── ERROR HANDLER ────────────────────────────────────────────────────────

  bot.catch((err, ctx) => {
    logger.error('Bot unhandled error', { err: err.message, update: ctx?.updateType });
  });

  return bot;
}

// ─── HELPERS ─────────────────────────────────────────────────────────────────

async function askMarketType(ctx) {
  await ctx.reply(
    '🔑 <b>Connect Binance</b>\n\nSelect your account type:',
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [
          Markup.button.callback('📈 Spot Account',    'market_spot'),
          Markup.button.callback('📊 Futures Account', 'market_futures'),
        ],
        [
          Markup.button.callback('🟡 Spot Testnet',    'market_spot_testnet'),
          Markup.button.callback('🟡 Futures Testnet', 'market_futures_testnet'),
        ],
        [Markup.button.callback('❌ Cancel', 'cancel_setup')],
      ]),
    }
  );
}

// ─── API VERIFICATION ────────────────────────────────────────────────────────

async function verifyAndSave(ctx, userId, marketType, testnet, api_key, api_secret, bot) {
  const user = db.users.findById(userId);

  let client;
  if (marketType === 'futures') {
    client = new BinanceFuturesClient(api_key, api_secret, testnet);
  } else {
    client = new BinanceSpotClient(api_key, api_secret, testnet);
  }

  const result = await client.verifyCredentials();

  // ── FAILURE ────────────────────────────────────────────────────────────────
  if (!result.valid) {
    // Log error
    await db.apiErrors.log({
      user_id: userId,
      username: user?.username || '',
      market_type: marketType,
      error_code: result.binanceCode,
      error_message: result.errorReason,
      binance_code: result.binanceCode,
      binance_msg: result.binanceMsg,
    });

    logger.warn(`API verification failed for ${userId}`, {
      market_type: marketType,
      code: result.binanceCode,
      msg: result.binanceMsg,
    });

    const codeBlock = result.binanceCode
      ? `\n\n<b>Binance Error Code:</b> <code>${result.binanceCode}</code>\n<b>Message:</b> <code>${result.binanceMsg || 'N/A'}</code>`
      : '';

    await ctx.reply(
      `${result.errorTitle}\n\n` +
      `<b>Reason:</b>\n${result.errorReason}` +
      codeBlock +
      `\n\n<b>What to check:</b>\n` +
      `• API Key is correct and not expired\n` +
      `• Secret Key matches the API Key\n` +
      `• ${marketType === 'futures' ? 'Futures' : 'Spot'} trading permission is enabled\n` +
      `• IP restriction is OFF (or your server IP is whitelisted)\n` +
      `• Binance account is verified`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [Markup.button.callback('🔄 Try Again', 'change_api')],
          [Markup.button.callback('📊 Dashboard', 'dashboard')],
        ]),
      }
    );
    return;
  }

  // ── SUCCESS ────────────────────────────────────────────────────────────────
  await db.users.update(userId, {
    api_key,
    api_secret,
    market_type: marketType,
    testnet,
    balance: result.usdtBalance,
  });

  const fresh = db.users.findById(userId);
  const mLabel = marketType === 'futures'
    ? `📊 Futures USDT-M Perpetual${testnet ? ' [Testnet]' : ''}`
    : `📈 Spot${testnet ? ' [Testnet]' : ''}`;

  const perms = (result.permissions || []).join(', ') || 'N/A';

  await ctx.reply(
    `✅ <b>Binance Connected Successfully!</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
    `🏦 <b>Account Type:</b> ${mLabel}\n` +
    `💰 <b>Balance:</b> <code>${result.usdtBalance.toFixed(4)} USDT</code>\n` +
    `✅ <b>Trading Permissions:</b> ${perms}\n` +
    `🔐 <b>API Status:</b> Active & Verified\n` +
    `🌐 <b>Connection Status:</b> Connected\n` +
    `━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
    `<i>Opening your dashboard…</i>`,
    { parse_mode: 'HTML' }
  );

  logger.info(`Binance verified for ${userId}`, { marketType, testnet, balance: result.usdtBalance });

  await new Promise((r) => setTimeout(r, 800));
  await showDashboard(ctx, fresh);

  // Update reply keyboard to reflect connected state
  await ctx.reply('Dashboard loaded. Use the buttons to navigate.', {
    parse_mode: 'HTML',
    ...mainUserKeyboard(fresh),
  });
}

// ─── REFERRAL PAGE ───────────────────────────────────────────────────────────

async function showReferralPage(ctx, bot) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const user = db.users.findById(userId);
  if (!user) return ctx.reply('Use /start first.');

  try {
    const botInfo = await bot.telegram.getMe();
    const page    = await buildReferralPage(userId, botInfo.username);
    if (!page) return ctx.reply('❌ Could not load referral page.');

    await ctx.reply(page.text, {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.url('🔗 Share Invite Link',
          `https://t.me/share/url?url=${encodeURIComponent(page.link)}&text=${encodeURIComponent('🤖 Join me on this AI Crypto Trading Bot and get a FREE day subscription!')}`
        )],
        [Markup.button.callback('🔄 Refresh Stats', 'referral'),
         Markup.button.callback('◀️ Dashboard',    'dashboard')],
      ]),
    });
  } catch (err) {
    logger.error('showReferralPage error', { err: err.message });
    await ctx.reply('❌ Failed to load referral page.');
  }
}

// ─── SUBSCRIPTION PAGE ───────────────────────────────────────────────────────

async function showSubscription(ctx, user) {
  const sub = user?.subscription === 'active';
  const expiry = sub && user.subscription_expiry && user.plan !== 'lifetime'
    ? `\n📅 Expires: ${new Date(user.subscription_expiry).toLocaleDateString()}`
    : sub && user.plan === 'lifetime' ? '\n♾️ Lifetime access' : '';

  const msg =
    `💳 <b>Subscription Plans</b>\n\n` +
    `Status: ${sub ? '✅ Active' : '❌ Inactive'}${expiry}\n` +
    `Plan: <b>${user?.plan ? user.plan.toUpperCase() : 'None'}</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━\n\n` +
    `📅 <b>Daily</b>    — $2.99\n` +
    `📆 <b>Weekly</b>   — $9.99\n` +
    `🗓 <b>Monthly</b>  — $29.99\n` +
    `♾️ <b>Lifetime</b> — $99.99\n\n` +
    `━━━━━━━━━━━━━━━━━━━━━━\n` +
    `To subscribe, send your Telegram ID to the admin:\n` +
    `<code>${user?.telegram_id || ctx.from.id}</code>`;

  await ctx.reply(msg, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[Markup.button.callback('📋 Copy My ID', 'copy_id')]]),
  });
}

// ─── HELP ────────────────────────────────────────────────────────────────────

async function showHelp(ctx) {
  await ctx.reply(
    `ℹ️ <b>How to Use</b>\n\n` +
    `<b>1. Connect Binance</b>\n` +
    `   Tap 🔑 Connect Binance → choose Spot or Futures → paste API Key + Secret\n\n` +
    `<b>2. Subscribe</b>\n` +
    `   Get your ID and ask admin to activate your plan\n\n` +
    `<b>3. Enable Auto Trading</b>\n` +
    `   Tap 🟢 Auto Trading ON from the dashboard\n\n` +
    `<b>4. Bot Runs 24/7</b>\n` +
    `   Scans 50+ pairs every 60s, sends signals, opens trades automatically\n\n` +
    `<b>Strategy:</b>\n` +
    `ICT — Order Blocks, FVG, BOS/CHoCH, Liquidity Sweeps, EMA, RSI, Volume, ATR\n\n` +
    `<b>Risk:</b>\n` +
    `1% per trade • Max 5 open trades • 5% daily loss limit • Auto SL & TP`,
    { parse_mode: 'HTML' }
  );
}

module.exports = { createBot };
