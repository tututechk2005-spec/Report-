const { SL_ATR_MULT, TP_ATR_MULT } = require('./config');
const logger = require('./logger');

// ─── MATH ────────────────────────────────────────────────────────────────────

function ema(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const result = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result.push(prev);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result.push(prev);
  }
  return result;
}

function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses += Math.abs(d);
  }
  let ag = gains / period, al = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? Math.abs(d) : 0)) / period;
  }
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}

function atr(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let val = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    val = (val * (period - 1) + trs[i]) / period;
  }
  return val;
}

function sma(values, period) {
  if (values.length < period) return null;
  return values.slice(-period).reduce((a, b) => a + b, 0) / period;
}

// ─── CANDLE PARSING ──────────────────────────────────────────────────────────

function parseKlines(raw) {
  return raw.map((k) => ({
    time: k[0],
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

// ─── ORDER BLOCKS ─────────────────────────────────────────────────────────────

function findOrderBlocks(candles, lookback = 25) {
  const blocks = [];
  const c = candles.slice(-lookback);
  for (let i = 1; i < c.length - 1; i++) {
    const prev = c[i - 1], curr = c[i], next = c[i + 1];
    const avgVol = sma(c.slice(0, i).map((x) => x.volume), 5) || 0;
    if (prev.close < prev.open && next.close > next.open && next.close > prev.open && curr.volume > avgVol * 1.2) {
      blocks.push({ type: 'bullish', high: prev.high, low: prev.low });
    }
    if (prev.close > prev.open && next.close < next.open && next.close < prev.open && curr.volume > avgVol * 1.2) {
      blocks.push({ type: 'bearish', high: prev.high, low: prev.low });
    }
  }
  return blocks;
}

// ─── FAIR VALUE GAPS ──────────────────────────────────────────────────────────

function findFVGs(candles, lookback = 20) {
  const fvgs = [];
  const c = candles.slice(-lookback);
  for (let i = 1; i < c.length - 1; i++) {
    const prev = c[i - 1], next = c[i + 1];
    if (next.low > prev.high) fvgs.push({ type: 'bullish', top: next.low, bottom: prev.high });
    if (next.high < prev.low) fvgs.push({ type: 'bearish', top: prev.low, bottom: next.high });
  }
  return fvgs;
}

// ─── BOS / CHOCH ──────────────────────────────────────────────────────────────

function detectStructure(candles, lookback = 30) {
  const c    = candles.slice(-lookback);
  const hl   = c.map((x) => x.high);
  const ll   = c.map((x) => x.low);
  const rH   = Math.max(...hl.slice(-10));
  const rL   = Math.min(...ll.slice(-10));
  const pH   = Math.max(...hl.slice(-20, -10));
  const pL   = Math.min(...ll.slice(-20, -10));
  return {
    bos_bull:   rH > pH,
    bos_bear:   rL < pL,
    choch_bull: rH > pH && rL > pL,
    choch_bear: rL < pL && rH < pH,
    recentHigh: rH, recentLow: rL,
  };
}

// ─── LIQUIDITY SWEEP ──────────────────────────────────────────────────────────

function detectLiqSweep(candles, lookback = 20) {
  const c    = candles.slice(-lookback);
  const last = c[c.length - 1];
  const prev = c.slice(0, -1);
  const swH  = Math.max(...prev.map((x) => x.high));
  const swL  = Math.min(...prev.map((x) => x.low));
  return {
    swept_high: last.high > swH && last.close < swH,
    swept_low:  last.low  < swL && last.close > swL,
    swingHigh:  swH, swingLow: swL,
  };
}

// ─── VOLUME ───────────────────────────────────────────────────────────────────

function analyzeVolume(candles, period = 20) {
  const vols   = candles.slice(-period).map((c) => c.volume);
  const avg    = vols.reduce((a, b) => a + b, 0) / vols.length;
  const last   = candles[candles.length - 1].volume;
  return { aboveAverage: last > avg * 1.3, ratio: last / avg };
}

// ─── MAIN ANALYSIS ────────────────────────────────────────────────────────────

async function analyzeSymbol(client, symbol) {
  try {
    const [raw15, raw1h, raw4h] = await Promise.all([
      client.getKlines(symbol, '15m', 200),
      client.getKlines(symbol, '1h',  200),
      client.getKlines(symbol, '4h',  100),
    ]);

    if (!raw15 || raw15.length < 60) return null;

    const c15  = parseKlines(raw15);
    const c1h  = parseKlines(raw1h);
    const c4h  = parseKlines(raw4h);

    const closes15 = c15.map((c) => c.close);
    const closes1h = c1h.map((c) => c.close);
    const closes4h = c4h.map((c) => c.close);

    const price = closes15[closes15.length - 1];

    // EMA trend
    const e21_4h = ema(closes4h, 21);
    const e50_4h = ema(closes4h, 50);
    const e21_1h = ema(closes1h, 21);
    const e50_1h = ema(closes1h, 50);
    if (!e21_4h.length || !e50_4h.length) return null;

    const trend4h = e21_4h.at(-1) > e50_4h.at(-1) ? 'bull' : 'bear';
    const trend1h = e21_1h.length && e50_1h.length
      ? (e21_1h.at(-1) > e50_1h.at(-1) ? 'bull' : 'bear')
      : trend4h;

    // Indicators
    const rsi15 = rsi(closes15, 14);
    const rsi1h  = rsi(closes1h, 14);
    const atr15  = atr(c15, 14);
    if (rsi15 === null || !atr15 || atr15 === 0) return null;

    const atrPct = (atr15 / price) * 100;
    if (atrPct < 0.08 || atrPct > 12) return null;

    // ICT confluence
    const struct  = detectStructure(c15, 30);
    const sweep   = detectLiqSweep(c15, 20);
    const obs     = findOrderBlocks(c15, 30);
    const fvgs    = findFVGs(c15, 20);
    const vol     = analyzeVolume(c15, 20);

    // ── BULL CONFIRMATIONS ───────────────────────────────────────────────────
    const bullConf = [];
    if (trend4h === 'bull')                     bullConf.push('EMA_BULL_4H');
    if (trend1h === 'bull')                     bullConf.push('EMA_BULL_1H');
    if (struct.choch_bull)                      bullConf.push('CHOCH_BULL');
    else if (struct.bos_bull)                   bullConf.push('BOS_BULL');
    if (sweep.swept_low)                        bullConf.push('LIQ_SWEEP_LOW');
    if (rsi15 > 30 && rsi15 < 50)              bullConf.push('RSI_BULL');
    if (obs.some((o) => o.type === 'bullish' && price >= o.low && price <= o.high)) bullConf.push('ORDER_BLOCK_BULL');
    if (fvgs.some((f) => f.type === 'bullish' && price >= f.bottom && price <= f.top)) bullConf.push('FVG_BULL');
    if (vol.aboveAverage)                       bullConf.push('VOLUME');

    // ── BEAR CONFIRMATIONS ───────────────────────────────────────────────────
    const bearConf = [];
    if (trend4h === 'bear')                     bearConf.push('EMA_BEAR_4H');
    if (trend1h === 'bear')                     bearConf.push('EMA_BEAR_1H');
    if (struct.choch_bear)                      bearConf.push('CHOCH_BEAR');
    else if (struct.bos_bear)                   bearConf.push('BOS_BEAR');
    if (sweep.swept_high)                       bearConf.push('LIQ_SWEEP_HIGH');
    if (rsi15 > 50 && rsi15 < 75)              bearConf.push('RSI_BEAR');
    if (obs.some((o) => o.type === 'bearish' && price >= o.low && price <= o.high)) bearConf.push('ORDER_BLOCK_BEAR');
    if (fvgs.some((f) => f.type === 'bearish' && price >= f.bottom && price <= f.top)) bearConf.push('FVG_BEAR');
    if (vol.aboveAverage)                       bearConf.push('VOLUME');

    // ── SIGNAL SELECTION ─────────────────────────────────────────────────────
    // Require 3+ confirmations; 4H trend must agree; 1H is advisory
    const MIN_CONF = 3;
    let signalType = null;
    let confList   = [];

    const bull4hOk = trend4h === 'bull';
    const bear4hOk = trend4h === 'bear';

    if (bullConf.length >= MIN_CONF && bullConf.length > bearConf.length && bull4hOk) {
      signalType = 'BUY';
      confList   = bullConf;
    } else if (bearConf.length >= MIN_CONF && bearConf.length > bullConf.length && bear4hOk) {
      signalType = 'SELL';
      confList   = bearConf;
    }

    if (!signalType) return null;

    // ── ENTRY / SL / TP ──────────────────────────────────────────────────────
    const entry = price;
    const sl    = signalType === 'BUY' ? entry - atr15 * SL_ATR_MULT : entry + atr15 * SL_ATR_MULT;
    const tp    = signalType === 'BUY' ? entry + atr15 * TP_ATR_MULT : entry - atr15 * TP_ATR_MULT;
    const rr    = (Math.abs(tp - entry) / Math.abs(entry - sl)).toFixed(2);

    const confidence =
      confList.length >= 6 ? 'HIGH' :
      confList.length >= 4 ? 'MEDIUM' : 'LOW';

    if (confidence === 'LOW') return null;

    return {
      symbol,
      signal: signalType,
      entry: parseFloat(entry.toFixed(8)),
      sl:    parseFloat(sl.toFixed(8)),
      tp:    parseFloat(tp.toFixed(8)),
      rr,
      confidence,
      confirmations: confList,
      atr: atr15,
      rsi: rsi15.toFixed(2),
      trend: trend4h,
    };
  } catch (err) {
    logger.debug(`Analysis skipped ${symbol}`, { err: err.message });
    return null;
  }
}

// ─── POSITION SIZING ──────────────────────────────────────────────────────────

function calculatePositionSize(balance, riskPct, entry, stopLoss) {
  const riskAmt    = balance * (riskPct / 100);
  const riskPerUnit = Math.abs(entry - stopLoss);
  if (riskPerUnit === 0) return 0;
  return parseFloat((riskAmt / riskPerUnit).toFixed(6));
}

module.exports = { analyzeSymbol, calculatePositionSize, parseKlines, ema, rsi, atr };
