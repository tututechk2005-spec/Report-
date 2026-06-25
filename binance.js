const crypto = require('crypto');
const https = require('https');
const WebSocket = require('ws');
const logger = require('./logger');
const {
  BINANCE_SPOT_URL,
  BINANCE_FUTURES_URL,
  BINANCE_SPOT_TESTNET_URL,
  BINANCE_FUTURES_TESTNET_URL,
} = require('./config');

// ─── BINANCE ERROR CODE MAP ──────────────────────────────────────────────────

const BINANCE_ERRORS = {
  '0':     'Binance service unavailable from this server location (geo-restriction). Run the bot from a supported region.',
  '-1000': 'Unknown error from Binance.',
  '-1001': 'Internal Binance server error. Please try again later.',
  '-1002': 'Unauthorized — check your API key and secret.',
  '-1003': 'Too many requests. Rate limit exceeded. Wait before retrying.',
  '-1006': 'Unexpected response from Binance. Try again.',
  '-1007': 'Timeout waiting for Binance response.',
  '-1013': 'Invalid quantity or price — does not meet lot size/tick size filters.',
  '-1015': 'Too many new orders. Slow down.',
  '-1021': 'Timestamp out of sync. Check your system clock.',
  '-1022': 'Invalid signature — API key and secret key do not match.',
  '-1100': 'Bad request — illegal characters in a parameter.',
  '-1102': 'Missing mandatory parameter.',
  '-1121': 'Invalid trading symbol.',
  '-2010': 'New order rejected — insufficient balance or invalid parameters.',
  '-2011': 'Cancel order rejected.',
  '-2013': 'Order does not exist.',
  '-2014': 'API key format invalid.',
  '-2015': 'Invalid API key, IP restriction, or insufficient permissions.',
  '-2016': 'No trading window — market may be closed.',
  '-2019': 'Insufficient margin balance (Futures).',
  '-4003': 'Futures quantity below minimum.',
  '-4059': 'No need to change margin type — already set.',
  '-4061': 'Order side does not match open position side.',
};

function humanizeError(code, msg) {
  const known = BINANCE_ERRORS[String(code)];
  if (known) return known;
  if (!msg) return `Binance error code ${code}`;
  const m = msg.toLowerCase();
  if (m.includes('ip') && m.includes('restrict')) return 'Your API key is restricted to specific IP addresses. Disable IP restriction on Binance.';
  if (m.includes('permission')) return 'Permission denied — the required trading permission is not enabled on this API key.';
  if (m.includes('signature')) return 'Invalid signature — API key and secret key do not match.';
  if (m.includes('api-key') || m.includes('apikey')) return 'API key does not exist or has been deleted.';
  if (m.includes('timestamp')) return 'Timestamp mismatch — ensure your system clock is correct.';
  return msg;
}

// ─── HTTP HELPER ─────────────────────────────────────────────────────────────

function httpsRequest(baseUrl, method, path, params, apiKey, signed, apiSecret) {
  return new Promise((resolve, reject) => {
    let queryString = params ? new URLSearchParams(params).toString() : '';
    if (signed && apiSecret) {
      const timestamp = Date.now();
      queryString += (queryString ? '&' : '') + `timestamp=${timestamp}`;
      const sig = crypto.createHmac('sha256', apiSecret).update(queryString).digest('hex');
      queryString += `&signature=${sig}`;
    }

    const fullPath = path + (queryString ? '?' + queryString : '');
    const url = new URL(baseUrl + fullPath);

    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'X-MBX-APIKEY': apiKey } : {}),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          // Binance success responses never contain both `code` and `msg` at the
          // top level.  Any response that has them is an error — this includes
          // negative codes (-1003, -2015, …) AND code 0 (geo-restriction:
          // "Service unavailable from a restricted location").
          const isBinanceError =
            parsed !== null &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            typeof parsed.code === 'number' &&
            parsed.msg !== undefined;
          if (isBinanceError) {
            const err = new Error(humanizeError(parsed.code, parsed.msg));
            err.binanceCode = parsed.code;
            err.binanceMsg = parsed.msg;
            reject(err);
          } else {
            resolve(parsed);
          }
        } catch {
          reject(new Error('Failed to parse Binance response: ' + data.slice(0, 200)));
        }
      });
    });

    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND') {
        const e = new Error('Network error — could not connect to Binance servers. Check your internet connection.');
        e.binanceCode = 'NETWORK';
        reject(e);
      } else {
        reject(err);
      }
    });

    req.setTimeout(12000, () => {
      req.destroy();
      const e = new Error('Request timeout — Binance did not respond in time.');
      e.binanceCode = 'TIMEOUT';
      reject(e);
    });

    req.end();
  });
}

// ─── BINANCE SPOT CLIENT ─────────────────────────────────────────────────────

class BinanceSpotClient {
  constructor(apiKey = '', apiSecret = '', testnet = false) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.base = testnet ? BINANCE_SPOT_TESTNET_URL : BINANCE_SPOT_URL;
    this.wsBase = testnet ? 'wss://testnet.binance.vision/ws' : 'wss://stream.binance.com:9443/ws';
    this.sockets = {};
    this.marketType = 'spot';
  }

  req(method, path, params = {}, signed = false) {
    return httpsRequest(this.base, method, path, params, this.apiKey, signed, this.apiSecret);
  }

  // Public
  ping() { return this.req('GET', '/api/v3/ping'); }
  getExchangeInfo() { return this.req('GET', '/api/v3/exchangeInfo'); }
  getKlines(symbol, interval, limit = 200) { return this.req('GET', '/api/v3/klines', { symbol, interval, limit }); }
  getAllTickers() { return this.req('GET', '/api/v3/ticker/24hr'); }
  getPrice(symbol) { return this.req('GET', '/api/v3/ticker/price', { symbol }); }

  // Private
  getAccountInfo() { return this.req('GET', '/api/v3/account', {}, true); }
  getOpenOrders(symbol) { return this.req('GET', '/api/v3/openOrders', symbol ? { symbol } : {}, true); }
  cancelOrder(symbol, orderId) { return this.req('DELETE', '/api/v3/order', { symbol, orderId }, true); }

  async getBalance() {
    const account = await this.getAccountInfo();
    const usdt = account.balances.find((b) => b.asset === 'USDT');
    return {
      free: parseFloat(usdt?.free || 0),
      locked: parseFloat(usdt?.locked || 0),
      total: parseFloat(usdt?.free || 0) + parseFloat(usdt?.locked || 0),
      canTrade: account.canTrade,
      canWithdraw: account.canWithdraw,
    };
  }

  async placeMarketOrder(symbol, side, quantity) {
    return this.req('POST', '/api/v3/order', {
      symbol,
      side: side.toUpperCase(),
      type: 'MARKET',
      quantity: quantity.toFixed(6),
    }, true);
  }

  async getActivePairs(minVolume = 500000) {
    let info, tickers;
    try {
      [info, tickers] = await Promise.all([this.getExchangeInfo(), this.getAllTickers()]);
    } catch (err) {
      logger.error('Spot getActivePairs network error', { err: err.message });
      return [];
    }
    if (!info?.symbols || !Array.isArray(tickers)) {
      logger.warn('Spot getActivePairs: unexpected response shape', {
        infoKeys: info ? Object.keys(info).slice(0, 6) : null,
        tickersIsArray: Array.isArray(tickers),
        tickersType: typeof tickers,
      });
      return [];
    }
    const active = new Set(
      info.symbols
        .filter((s) =>
          s.status === 'TRADING' &&
          s.quoteAsset === 'USDT' &&
          s.isSpotTradingAllowed &&
          !/(UP|DOWN|BEAR|BULL)/.test(s.symbol)
        )
        .map((s) => s.symbol)
    );
    const result = tickers
      .filter((t) => active.has(t.symbol) && parseFloat(t.quoteVolume) >= minVolume)
      .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
      .slice(0, 100)
      .map((t) => ({
        symbol: t.symbol,
        price: parseFloat(t.lastPrice),
        change: parseFloat(t.priceChangePercent),
        volume: parseFloat(t.quoteVolume),
      }));
    logger.debug(`Spot pairs found: ${result.length} (minVol ${minVolume})`);
    return result;
  }

  async verifyCredentials() {
    try {
      await this.ping();
    } catch (err) {
      return {
        valid: false,
        errorTitle: '❌ Network Error',
        errorReason: err.message,
        binanceCode: err.binanceCode || 'NETWORK',
        binanceMsg: err.binanceMsg || err.message,
      };
    }

    try {
      const account = await this.getAccountInfo();
      const usdt = account.balances.find((b) => b.asset === 'USDT');
      const usdtBalance = parseFloat(usdt?.free || 0);

      if (!account.canTrade) {
        return {
          valid: false,
          errorTitle: '❌ Spot Trading Disabled',
          errorReason: 'Your API key does not have Spot trading permission enabled. Enable it on Binance → API Management.',
          binanceCode: null,
          binanceMsg: 'canTrade = false',
        };
      }

      return {
        valid: true,
        accountType: 'Spot',
        usdtBalance,
        canTrade: account.canTrade,
        canWithdraw: account.canWithdraw,
        permissions: account.permissions || ['SPOT'],
      };
    } catch (err) {
      const code = err.binanceCode;
      let title = '❌ Account Access Failed';
      let reason = err.message;

      if (code === -2014 || (err.binanceMsg || '').toLowerCase().includes('api-key')) {
        title = '❌ Invalid API Key';
        reason = 'API key does not exist or has been deleted. Double-check the key you entered.';
      } else if (code === -1022 || (err.binanceMsg || '').toLowerCase().includes('signature')) {
        title = '❌ Invalid Secret Key';
        reason = 'Secret key does not match the API key. They must belong to the same Binance API credential.';
      } else if (code === -2015) {
        title = '❌ Permission / IP Restriction Error';
        reason = 'API key is restricted to specific IP addresses, or lacks the required permissions. Disable IP restriction on Binance.';
      } else if (code === -1003) {
        title = '❌ Rate Limit Error';
        reason = 'Too many requests sent to Binance. Please wait 60 seconds and try again.';
      } else if (code === -1002) {
        title = '❌ Unauthorized';
        reason = 'Binance rejected the API key. Ensure Read Info + Spot Trading permissions are enabled.';
      }

      return {
        valid: false,
        errorTitle: title,
        errorReason: reason,
        binanceCode: code,
        binanceMsg: err.binanceMsg || err.message,
      };
    }
  }

  subscribeKlines(symbol, interval, callback) {
    const stream = `${symbol.toLowerCase()}@kline_${interval}`;
    const ws = new WebSocket(`${this.wsBase}/${stream}`);
    ws.on('message', (data) => { try { const m = JSON.parse(data); if (m.k) callback(m.k); } catch {} });
    ws.on('error', () => {});
    ws.on('close', () => setTimeout(() => this.subscribeKlines(symbol, interval, callback), 5000));
    this.sockets[stream] = ws;
    return ws;
  }

  closeAll() { Object.values(this.sockets).forEach((ws) => { try { ws.close(); } catch {} }); this.sockets = {}; }
}

// ─── BINANCE FUTURES CLIENT ──────────────────────────────────────────────────

class BinanceFuturesClient {
  constructor(apiKey = '', apiSecret = '', testnet = false) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.base = testnet ? BINANCE_FUTURES_TESTNET_URL : BINANCE_FUTURES_URL;
    this.wsBase = testnet
      ? 'wss://stream.binancefuture.com/ws'
      : 'wss://fstream.binance.com/ws';
    this.sockets = {};
    this.marketType = 'futures';
  }

  req(method, path, params = {}, signed = false) {
    return httpsRequest(this.base, method, path, params, this.apiKey, signed, this.apiSecret);
  }

  // Public
  ping() { return this.req('GET', '/fapi/v1/ping'); }
  getKlines(symbol, interval, limit = 200) { return this.req('GET', '/fapi/v1/klines', { symbol, interval, limit }); }
  getAllTickers() { return this.req('GET', '/fapi/v1/ticker/24hr'); }
  getPrice(symbol) { return this.req('GET', '/fapi/v1/ticker/price', { symbol }); }
  getExchangeInfo() { return this.req('GET', '/fapi/v1/exchangeInfo'); }

  // Private
  getAccountInfo() { return this.req('GET', '/fapi/v2/account', {}, true); }
  getPositions() { return this.req('GET', '/fapi/v2/positionRisk', {}, true); }
  getOpenOrders(symbol) { return this.req('GET', '/fapi/v1/openOrders', symbol ? { symbol } : {}, true); }
  cancelOrder(symbol, orderId) { return this.req('DELETE', '/fapi/v1/order', { symbol, orderId }, true); }
  setLeverage(symbol, leverage) { return this.req('POST', '/fapi/v1/leverage', { symbol, leverage }, true); }
  setMarginType(symbol, marginType) { return this.req('POST', '/fapi/v1/marginType', { symbol, marginType }, true); }

  async getBalance() {
    const account = await this.getAccountInfo();
    const usdt = (account.assets || []).find((a) => a.asset === 'USDT');
    const avail = parseFloat(usdt?.availableBalance || account.availableBalance || 0);
    const total = parseFloat(usdt?.walletBalance || account.totalWalletBalance || 0);
    return {
      free: avail,
      locked: total - avail,
      total,
      canTrade: account.canTrade !== false,
      canDeposit: account.canDeposit !== false,
    };
  }

  async placeMarketOrder(symbol, side, quantity, positionSide = 'BOTH') {
    return this.req('POST', '/fapi/v1/order', {
      symbol,
      side: side.toUpperCase(),
      type: 'MARKET',
      quantity: quantity.toFixed(3),
      positionSide,
    }, true);
  }

  async placeLimitOrder(symbol, side, quantity, price, positionSide = 'BOTH') {
    return this.req('POST', '/fapi/v1/order', {
      symbol,
      side: side.toUpperCase(),
      type: 'LIMIT',
      quantity: quantity.toFixed(3),
      price: price.toFixed(8),
      timeInForce: 'GTC',
      positionSide,
    }, true);
  }

  async placeStopOrder(symbol, side, quantity, stopPrice, positionSide = 'BOTH') {
    return this.req('POST', '/fapi/v1/order', {
      symbol,
      side: side.toUpperCase(),
      type: 'STOP_MARKET',
      quantity: quantity.toFixed(3),
      stopPrice: stopPrice.toFixed(8),
      positionSide,
    }, true);
  }

  async placeTakeProfitOrder(symbol, side, quantity, stopPrice, positionSide = 'BOTH') {
    return this.req('POST', '/fapi/v1/order', {
      symbol,
      side: side.toUpperCase(),
      type: 'TAKE_PROFIT_MARKET',
      quantity: quantity.toFixed(3),
      stopPrice: stopPrice.toFixed(8),
      positionSide,
    }, true);
  }

  async getActivePairs(minVolume = 1000000) {
    let info, tickers;
    try {
      [info, tickers] = await Promise.all([this.getExchangeInfo(), this.getAllTickers()]);
    } catch (err) {
      logger.error('Futures getActivePairs network error', { err: err.message });
      return [];
    }
    if (!info?.symbols || !Array.isArray(tickers)) {
      logger.warn('Futures getActivePairs: unexpected response shape', {
        infoKeys: info ? Object.keys(info).slice(0, 6) : null,
        tickersIsArray: Array.isArray(tickers),
        tickersType: typeof tickers,
      });
      return [];
    }
    const active = new Set(
      (info.symbols || [])
        .filter((s) => s.status === 'TRADING' && s.quoteAsset === 'USDT' && s.contractType === 'PERPETUAL')
        .map((s) => s.symbol)
    );
    const result = tickers
      .filter((t) => active.has(t.symbol) && parseFloat(t.quoteVolume) >= minVolume)
      .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
      .slice(0, 100)
      .map((t) => ({
        symbol: t.symbol,
        price: parseFloat(t.lastPrice),
        change: parseFloat(t.priceChangePercent),
        volume: parseFloat(t.quoteVolume),
      }));
    logger.debug(`Futures pairs found: ${result.length} (minVol ${minVolume})`);
    return result;
  }

  async verifyCredentials() {
    try {
      await this.ping();
    } catch (err) {
      return {
        valid: false,
        errorTitle: '❌ Network Error',
        errorReason: err.message,
        binanceCode: err.binanceCode || 'NETWORK',
        binanceMsg: err.binanceMsg || err.message,
      };
    }

    try {
      const account = await this.getAccountInfo();
      const usdt = (account.assets || []).find((a) => a.asset === 'USDT');
      const balance = parseFloat(usdt?.walletBalance || account.totalWalletBalance || 0);

      if (account.canTrade === false) {
        return {
          valid: false,
          errorTitle: '❌ Futures Trading Disabled',
          errorReason: 'Your API key does not have Futures trading permission enabled. Go to Binance → API Management → Edit → enable Futures.',
          binanceCode: null,
          binanceMsg: 'canTrade = false',
        };
      }

      return {
        valid: true,
        accountType: 'Futures (USDT-M Perpetual)',
        usdtBalance: balance,
        canTrade: account.canTrade !== false,
        feeTier: account.feeTier,
        permissions: ['FUTURES'],
      };
    } catch (err) {
      const code = err.binanceCode;
      let title = '❌ Account Access Failed';
      let reason = err.message;

      if (code === -2014 || (err.binanceMsg || '').toLowerCase().includes('api-key')) {
        title = '❌ Invalid API Key';
        reason = 'API key does not exist or has been deleted.';
      } else if (code === -1022) {
        title = '❌ Invalid Secret Key';
        reason = 'Secret key does not match the API key.';
      } else if (code === -2015) {
        title = '❌ IP Restriction / Permission Error';
        reason = 'API key is IP-restricted or lacks Futures permissions. Disable IP restriction on Binance.';
      } else if (code === -1003) {
        title = '❌ Rate Limit Error';
        reason = 'Too many requests. Please wait and try again.';
      } else if ((err.binanceMsg || '').toLowerCase().includes('futures')) {
        title = '❌ Futures Trading Disabled';
        reason = 'Enable Futures permission on your Binance API key.';
      }

      return {
        valid: false,
        errorTitle: title,
        errorReason: reason,
        binanceCode: code,
        binanceMsg: err.binanceMsg || err.message,
      };
    }
  }

  subscribeKlines(symbol, interval, callback) {
    const stream = `${symbol.toLowerCase()}@kline_${interval}`;
    const ws = new WebSocket(`${this.wsBase}/${stream}`);
    ws.on('message', (data) => { try { const m = JSON.parse(data); if (m.k) callback(m.k); } catch {} });
    ws.on('error', () => {});
    ws.on('close', () => setTimeout(() => this.subscribeKlines(symbol, interval, callback), 5000));
    this.sockets[stream] = ws;
    return ws;
  }

  closeAll() { Object.values(this.sockets).forEach((ws) => { try { ws.close(); } catch {} }); this.sockets = {}; }
}

// ─── FACTORY ─────────────────────────────────────────────────────────────────

function createClient(user) {
  if (!user || !user.api_key) return null;
  if (user.market_type === 'futures') {
    return new BinanceFuturesClient(user.api_key, user.api_secret, user.testnet || false);
  }
  return new BinanceSpotClient(user.api_key, user.api_secret, user.testnet || false);
}

// ─── PUBLIC READ-ONLY CLIENTS ─────────────────────────────────────────────────

const publicSpot = new BinanceSpotClient();
const publicFutures = new BinanceFuturesClient();

module.exports = {
  BinanceSpotClient,
  BinanceFuturesClient,
  createClient,
  publicSpot,
  publicFutures,
};
