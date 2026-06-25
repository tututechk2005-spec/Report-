require('dotenv').config();

// ─── HARDCODED CONSTANTS ─────────────────────────────────────────────────────

const BINANCE_SPOT_URL = 'https://api.binance.com';
const BINANCE_FUTURES_URL = 'https://fapi.binance.com';
const BINANCE_SPOT_TESTNET_URL = 'https://testnet.binance.vision';
const BINANCE_FUTURES_TESTNET_URL = 'https://testnet.binancefuture.com';

const DEFAULT_RISK = 1;          // % of balance risked per trade
const SCAN_INTERVAL = 60;        // seconds between market scans
const MAX_ACTIVE_TRADES = 5;     // max open trades per user
const MIN_SPOT_VOLUME = 500000;  // minimum 24h USDT volume to qualify
const MIN_FUTURES_VOLUME = 1000000;
const SL_ATR_MULT = 1.5;         // stop-loss = entry ± ATR × this
const TP_ATR_MULT = 3.0;         // take-profit = entry ± ATR × this

// ─── ENV-ONLY SECRETS ────────────────────────────────────────────────────────

const config = {
  bot: {
    token: process.env.BOT_TOKEN || '',
    adminChatId: process.env.ADMIN_CHAT_ID || '',
  },
  paths: {
    users: './users.json',
    trades: './trades.json',
    signals: './signals.json',
    settings: './settings.json',
    logs: './logs',
  },
};

function validateConfig() {
  const errors = [];
  if (!config.bot.token) errors.push('BOT_TOKEN is required in .env');
  if (!config.bot.adminChatId) errors.push('ADMIN_CHAT_ID is required in .env');
  if (errors.length) throw new Error('Config error:\n' + errors.join('\n'));
}

module.exports = {
  config,
  validateConfig,
  BINANCE_SPOT_URL,
  BINANCE_FUTURES_URL,
  BINANCE_SPOT_TESTNET_URL,
  BINANCE_FUTURES_TESTNET_URL,
  DEFAULT_RISK,
  SCAN_INTERVAL,
  MAX_ACTIVE_TRADES,
  MIN_SPOT_VOLUME,
  MIN_FUTURES_VOLUME,
  SL_ATR_MULT,
  TP_ATR_MULT,
};
