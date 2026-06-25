process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught exception:', err.message);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] Unhandled rejection:', reason);
});

const fs   = require('fs');
const path = require('path');

const { config, validateConfig } = require('./config');
const { createBot }  = require('./bot');
const scheduler      = require('./scheduler');
const logger         = require('./logger');

// ─── INIT JSON DATABASE FILES ────────────────────────────────────────────────

function initDatabaseFiles() {
  const defaults = {
    [config.paths.users]:    '[]',
    [config.paths.trades]:   '[]',
    [config.paths.signals]:  '[]',
    [config.paths.settings]: JSON.stringify({
      risk_percent:  1,
      scan_interval: 60,
      max_trades:    5,
      maintenance:   false,
      welcome_message: '',
    }, null, 2),
  };

  for (const [filePath, defaultVal] of Object.entries(defaults)) {
    if (!fs.existsSync(filePath)) {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, defaultVal, 'utf8');
      logger.info(`Created ${filePath}`);
    }
  }

  // Ensure logs directory exists
  const logsDir = config.paths.logs;
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

async function main() {
  // Validate env vars
  try {
    validateConfig();
  } catch (err) {
    console.error('[CONFIG ERROR]', err.message);
    process.exit(1);
  }

  logger.info('═══════════════════════════════════════');
  logger.info('   AI Crypto Trading Bot  — Starting   ');
  logger.info('═══════════════════════════════════════');
  logger.info(`Admin Chat ID: ${config.bot.adminChatId}`);

  // Init database files
  initDatabaseFiles();

  // Create and launch Telegram bot
  const bot = createBot();

  // Start background workers
  scheduler.start(bot);

  // Launch bot (long-polling)
  await bot.launch({ allowedUpdates: ['message', 'callback_query'] });

  logger.info('✅ Bot is live and listening for updates.');

  // Graceful shutdown
  process.once('SIGINT',  () => { logger.info('SIGINT — shutting down'); scheduler.stop(); bot.stop('SIGINT'); });
  process.once('SIGTERM', () => { logger.info('SIGTERM — shutting down'); scheduler.stop(); bot.stop('SIGTERM'); });
}

main().catch((err) => {
  console.error('[STARTUP FATAL]', err.message);
  process.exit(1);
});
