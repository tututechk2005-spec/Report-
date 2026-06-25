const { createClient } = require('./binance');
const { calculatePositionSize } = require('./strategy');
const db = require('./database');
const logger = require('./logger');
const { MAX_ACTIVE_TRADES, DEFAULT_RISK } = require('./config');

// ─── OPEN TRADE ──────────────────────────────────────────────────────────────

async function openTrade(user, signal) {
  try {
    const settings = db.settings.get();
    const maxTrades = settings.max_trades || MAX_ACTIVE_TRADES;
    const riskPct = settings.risk_percent || DEFAULT_RISK;

    if (db.trades.openForUser(user.telegram_id).length >= maxTrades) {
      return { success: false, reason: 'MAX_TRADES_REACHED' };
    }
    if (user.subscription !== 'active') return { success: false, reason: 'SUBSCRIPTION_INACTIVE' };
    if (user.banned) return { success: false, reason: 'USER_BANNED' };
    if (!user.api_key) return { success: false, reason: 'NO_API_KEY' };

    const client = createClient(user);
    if (!client) return { success: false, reason: 'NO_CLIENT' };

    const balance = await client.getBalance();

    if (balance.free < 10) return { success: false, reason: 'INSUFFICIENT_BALANCE' };

    // Daily loss protection — 5% of total balance
    const todayLoss = db.trades
      .forUser(user.telegram_id)
      .filter((t) => {
        if (t.status !== 'closed' || !t.close_time) return false;
        return t.close_time.startsWith(new Date().toISOString().split('T')[0]) && t.profit < 0;
      })
      .reduce((s, t) => s + Math.abs(t.profit), 0);

    if (todayLoss >= balance.total * 0.05) {
      return { success: false, reason: 'DAILY_LOSS_LIMIT' };
    }

    const quantity = calculatePositionSize(balance.free, riskPct, signal.entry, signal.sl);
    if (quantity <= 0) return { success: false, reason: 'INVALID_QUANTITY' };

    let order;
    let sl_order_id = '';
    let tp_order_id = '';

    // ─── SPOT ORDER ─────────────────────────────────────────────────────────
    if (user.market_type === 'spot') {
      try {
        order = await client.placeMarketOrder(signal.symbol, signal.signal, quantity);
      } catch (err) {
        logger.error(`Spot order failed for ${user.telegram_id}`, { err: err.message });
        return { success: false, reason: 'ORDER_FAILED', error: err.message };
      }

    // ─── FUTURES ORDER ──────────────────────────────────────────────────────
    } else if (user.market_type === 'futures') {
      try {
        // Set leverage to 5x and cross margin (ignore if already set)
        try { await client.setLeverage(signal.symbol, 5); } catch {}
        try { await client.setMarginType(signal.symbol, 'CROSSED'); } catch {}

        const side = signal.signal; // 'BUY' | 'SELL'
        order = await client.placeMarketOrder(signal.symbol, side, quantity, 'BOTH');

        // Place SL and TP as separate orders (opposite side)
        const closeSide = side === 'BUY' ? 'SELL' : 'BUY';
        try {
          const slOrder = await client.placeStopOrder(signal.symbol, closeSide, quantity, signal.sl, 'BOTH');
          sl_order_id = String(slOrder.orderId || '');
        } catch (e) {
          logger.warn(`Could not place SL order`, { err: e.message });
        }
        try {
          const tpOrder = await client.placeTakeProfitOrder(signal.symbol, closeSide, quantity, signal.tp, 'BOTH');
          tp_order_id = String(tpOrder.orderId || '');
        } catch (e) {
          logger.warn(`Could not place TP order`, { err: e.message });
        }
      } catch (err) {
        logger.error(`Futures order failed for ${user.telegram_id}`, { err: err.message });
        return { success: false, reason: 'ORDER_FAILED', error: err.message };
      }
    } else {
      return { success: false, reason: 'UNKNOWN_MARKET_TYPE' };
    }

    const filledPrice =
      order.fills && order.fills.length
        ? order.fills.reduce((s, f) => s + parseFloat(f.price) * parseFloat(f.qty), 0) /
          order.fills.reduce((s, f) => s + parseFloat(f.qty), 0)
        : signal.entry;

    const trade = await db.trades.create({
      user_id: user.telegram_id,
      market_type: user.market_type,
      symbol: signal.symbol,
      side: signal.signal,
      entry: filledPrice,
      sl: signal.sl,
      tp: signal.tp,
      quantity,
      order_id: String(order.orderId || ''),
      sl_order_id,
      tp_order_id,
      signal_id: signal.signal_id || '',
    });

    await db.users.update(user.telegram_id, {
      active_trades: (user.active_trades || 0) + 1,
      total_trades: (user.total_trades || 0) + 1,
    });

    logger.info(`Trade opened [${user.market_type}]: ${trade.trade_id}`, {
      userId: user.telegram_id, symbol: signal.symbol, side: signal.signal,
    });

    return { success: true, trade };
  } catch (err) {
    logger.error('openTrade error', { err: err.message });
    return { success: false, reason: 'ERROR', error: err.message };
  }
}

// ─── CLOSE TRADE ─────────────────────────────────────────────────────────────

async function closeTrade(user, trade, reason = 'MANUAL') {
  try {
    const client = createClient(user);
    if (!client) return { success: false, error: 'No client' };

    const closeSide = trade.side === 'BUY' ? 'SELL' : 'BUY';
    let closePrice = trade.entry;

    try {
      let closeOrder;
      if (user.market_type === 'futures') {
        // Cancel SL/TP orders first
        if (trade.sl_order_id) {
          try { await client.cancelOrder(trade.symbol, trade.sl_order_id); } catch {}
        }
        if (trade.tp_order_id) {
          try { await client.cancelOrder(trade.symbol, trade.tp_order_id); } catch {}
        }
        closeOrder = await client.placeMarketOrder(trade.symbol, closeSide, trade.quantity, 'BOTH');
      } else {
        closeOrder = await client.placeMarketOrder(trade.symbol, closeSide, trade.quantity);
      }

      if (closeOrder?.fills?.length) {
        closePrice =
          closeOrder.fills.reduce((s, f) => s + parseFloat(f.price) * parseFloat(f.qty), 0) /
          closeOrder.fills.reduce((s, f) => s + parseFloat(f.qty), 0);
      }
    } catch (err) {
      logger.warn(`Exchange close failed, recording locally`, { err: err.message });
    }

    const priceDiff = trade.side === 'BUY'
      ? closePrice - trade.entry
      : trade.entry - closePrice;
    const profit = parseFloat((priceDiff * trade.quantity).toFixed(4));

    await db.trades.update(trade.trade_id, {
      status: 'closed',
      profit,
      close_time: new Date().toISOString(),
      close_reason: reason,
      close_price: closePrice,
    });

    const fresh = db.users.findById(user.telegram_id);
    await db.users.update(user.telegram_id, {
      ...(profit > 0
        ? { total_profit: (fresh.total_profit || 0) + profit }
        : { total_loss: (fresh.total_loss || 0) + Math.abs(profit) }),
      active_trades: Math.max(0, (fresh.active_trades || 1) - 1),
      balance: Math.max(0, (fresh.balance || 0) + profit),
    });

    logger.info(`Trade closed: ${trade.trade_id}`, { profit, reason });
    return { success: true, profit, closePrice };
  } catch (err) {
    logger.error('closeTrade error', { err: err.message });
    return { success: false, error: err.message };
  }
}

// ─── MONITOR OPEN TRADES ─────────────────────────────────────────────────────

async function monitorTrades() {
  const open = db.trades.getAll().filter((t) => t.status === 'open');
  if (!open.length) return;

  for (const trade of open) {
    try {
      const user = db.users.findById(trade.user_id);
      if (!user || !user.api_key) continue;

      const client = createClient(user);
      if (!client) continue;

      const ticker = await client.getPrice(trade.symbol);
      const price = parseFloat(ticker.price);

      const hitTP = trade.side === 'BUY' ? price >= trade.tp : price <= trade.tp;
      const hitSL = trade.side === 'BUY' ? price <= trade.sl : price >= trade.sl;

      if (hitTP) await closeTrade(user, trade, 'TP_HIT');
      else if (hitSL) await closeTrade(user, trade, 'SL_HIT');
    } catch (err) {
      logger.debug(`Monitor error: ${trade.trade_id}`, { err: err.message });
    }
  }
}

// ─── UPDATE BALANCES ─────────────────────────────────────────────────────────

async function updateUserBalances() {
  const users = db.users.getAll().filter((u) => u.api_key && !u.banned);
  for (const user of users) {
    try {
      const client = createClient(user);
      if (!client) continue;
      const bal = await client.getBalance();
      await db.users.update(user.telegram_id, { balance: bal.free });
    } catch {}
  }
}

module.exports = { openTrade, closeTrade, monitorTrades, updateUserBalances };
