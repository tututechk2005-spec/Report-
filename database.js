const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { config } = require('./config');

// ─── LOCK SYSTEM ─────────────────────────────────────────────────────────────

const locks = {};
function withLock(file, fn) {
  if (!locks[file]) locks[file] = Promise.resolve();
  let release;
  const next = new Promise((r) => (release = r));
  const result = locks[file].then(() => fn()).finally(release);
  locks[file] = result.catch(() => {});
  return result;
}

// ─── JSON HELPERS ─────────────────────────────────────────────────────────────

function readJSON(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch { return null; }
}

function writeJSON(filePath, data) {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch { return false; }
}

// ─── SETTINGS ────────────────────────────────────────────────────────────────

const db = {
  settings: {
    get() {
      return readJSON(config.paths.settings) || {
        risk_percent: 1,
        scan_interval: 60,
        max_trades: 5,
        maintenance: false,
        welcome_message: '',
      };
    },
    async update(patch) {
      return withLock(config.paths.settings, () => {
        const cur = db.settings.get();
        const updated = { ...cur, ...patch };
        writeJSON(config.paths.settings, updated);
        return updated;
      });
    },
  },

  // ─── USERS ────────────────────────────────────────────────────────────────

  users: {
    getAll() { return readJSON(config.paths.users) || []; },

    findById(id) {
      return db.users.getAll().find((u) => String(u.telegram_id) === String(id)) || null;
    },

    findByUsername(username) {
      return db.users.getAll().find((u) => u.username === username) || null;
    },

    async create(data) {
      return withLock(config.paths.users, () => {
        const users = db.users.getAll();
        const exists = users.find((u) => String(u.telegram_id) === String(data.telegram_id));
        if (exists) return exists;
        const user = {
          telegram_id: String(data.telegram_id),
          username: data.username || '',
          first_name: data.first_name || '',
          join_date: new Date().toISOString(),
          api_key: '',
          api_secret: '',
          market_type: '',       // 'spot' | 'futures'
          testnet: false,
          balance: 0,
          subscription: 'inactive',
          plan: null,
          subscription_expiry: null,
          auto_trading: false,
          total_profit: 0,
          total_loss: 0,
          active_trades: 0,
          total_trades: 0,
          banned: false,
          // ── referral fields ──
          referral_code: null,
          referred_by: null,
          referred_by_code: null,
          total_referrals: 0,
          referral_earnings: 0,
        };
        users.push(user);
        writeJSON(config.paths.users, users);
        return user;
      });
    },

    async update(id, patch) {
      return withLock(config.paths.users, () => {
        const users = db.users.getAll();
        const idx = users.findIndex((u) => String(u.telegram_id) === String(id));
        if (idx === -1) return null;
        users[idx] = { ...users[idx], ...patch };
        writeJSON(config.paths.users, users);
        return users[idx];
      });
    },

    async delete(id) {
      return withLock(config.paths.users, () => {
        const users = db.users.getAll().filter((u) => String(u.telegram_id) !== String(id));
        writeJSON(config.paths.users, users);
        return true;
      });
    },

    count()           { return db.users.getAll().length; },
    countActive()     { return db.users.getAll().filter((u) => u.auto_trading).length; },
    countSubscribed() { return db.users.getAll().filter((u) => u.subscription === 'active').length; },
    countBanned()     { return db.users.getAll().filter((u) => u.banned).length; },
    countSpot()       { return db.users.getAll().filter((u) => u.market_type === 'spot').length; },
    countFutures()    { return db.users.getAll().filter((u) => u.market_type === 'futures').length; },
  },

  // ─── TRADES ───────────────────────────────────────────────────────────────

  trades: {
    getAll()       { return readJSON(config.paths.trades) || []; },
    findById(id)   { return db.trades.getAll().find((t) => t.trade_id === id) || null; },
    forUser(uid)   { return db.trades.getAll().filter((t) => String(t.user_id) === String(uid)); },
    openForUser(uid) { return db.trades.forUser(uid).filter((t) => t.status === 'open'); },

    async create(data) {
      return withLock(config.paths.trades, () => {
        const trades = db.trades.getAll();
        const trade = {
          trade_id: uuidv4(),
          user_id: String(data.user_id),
          market_type: data.market_type || 'spot',
          symbol: data.symbol,
          side: data.side,
          entry: data.entry,
          sl: data.sl,
          tp: data.tp,
          quantity: data.quantity || 0,
          order_id: String(data.order_id || ''),
          sl_order_id: String(data.sl_order_id || ''),
          tp_order_id: String(data.tp_order_id || ''),
          signal_id: data.signal_id || '',
          status: 'open',
          profit: 0,
          open_time: new Date().toISOString(),
          close_time: null,
          close_reason: null,
          close_price: null,
          notified: false,
        };
        trades.push(trade);
        writeJSON(config.paths.trades, trades);
        return trade;
      });
    },

    async update(id, patch) {
      return withLock(config.paths.trades, () => {
        const trades = db.trades.getAll();
        const idx = trades.findIndex((t) => t.trade_id === id);
        if (idx === -1) return null;
        trades[idx] = { ...trades[idx], ...patch };
        writeJSON(config.paths.trades, trades);
        return trades[idx];
      });
    },

    count()       { return db.trades.getAll().length; },
    countOpen()   { return db.trades.getAll().filter((t) => t.status === 'open').length; },
    totalProfit() {
      return db.trades.getAll().reduce((s, t) => s + (t.profit || 0), 0).toFixed(2);
    },
  },

  // ─── SIGNALS ──────────────────────────────────────────────────────────────

  signals: {
    getAll()  { return readJSON(config.paths.signals) || []; },
    recent(n = 20) {
      return db.signals.getAll()
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
        .slice(0, n);
    },

    async create(data) {
      return withLock(config.paths.signals, () => {
        const sigs = db.signals.getAll();
        const sig = {
          signal_id: uuidv4(),
          market_type: data.market_type || 'spot',
          symbol: data.symbol,
          signal: data.signal,
          entry: data.entry,
          sl: data.sl,
          tp: data.tp,
          rr: data.rr || '',
          confidence: data.confidence,
          confirmations: data.confirmations || [],
          timestamp: new Date().toISOString(),
        };
        sigs.push(sig);
        if (sigs.length > 2000) sigs.splice(0, sigs.length - 2000);
        writeJSON(config.paths.signals, sigs);
        return sig;
      });
    },

    count() { return db.signals.getAll().length; },
  },

  // ─── API ERROR LOG ────────────────────────────────────────────────────────

  apiErrors: {
    _path: './logs/api_errors.json',
    getAll() { return readJSON(db.apiErrors._path) || []; },

    async log(data) {
      return withLock(db.apiErrors._path, () => {
        const errors = db.apiErrors.getAll();
        errors.push({
          id: uuidv4(),
          user_id: String(data.user_id || ''),
          username: data.username || '',
          time: new Date().toISOString(),
          market_type: data.market_type || '',
          error_code: data.error_code || null,
          error_message: data.error_message || '',
          binance_code: data.binance_code || null,
          binance_msg: data.binance_msg || '',
        });
        if (errors.length > 500) errors.splice(0, errors.length - 500);
        const dir = './logs';
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        writeJSON(db.apiErrors._path, errors);
        return true;
      });
    },

    recent(n = 50) {
      return db.apiErrors.getAll()
        .sort((a, b) => new Date(b.time) - new Date(a.time))
        .slice(0, n);
    },
  },

  // ─── REFERRAL LOG ─────────────────────────────────────────────────────────

  referrals: {
    _path: './logs/referrals.json',
    getAll() { return readJSON(db.referrals._path) || []; },

    async log(data) {
      return withLock(db.referrals._path, () => {
        const refs = db.referrals.getAll();
        refs.push({
          id:            uuidv4(),
          referrer_id:   String(data.referrer_id || ''),
          referee_id:    String(data.referee_id  || ''),
          code:          data.code || '',
          referrer_days: data.referrer_days || 0,
          referee_days:  data.referee_days  || 0,
          time:          new Date().toISOString(),
        });
        if (refs.length > 2000) refs.splice(0, refs.length - 2000);
        const dir = './logs';
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        writeJSON(db.referrals._path, refs);
        return true;
      });
    },

    forReferrer(referrerId) {
      return db.referrals.getAll()
        .filter((r) => String(r.referrer_id) === String(referrerId))
        .sort((a, b) => new Date(b.time) - new Date(a.time));
    },

    count() { return db.referrals.getAll().length; },
  },
};

module.exports = db;
