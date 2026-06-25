# 🤖 AI Crypto Trading Bot

A production-ready Telegram bot for automated crypto trading using an ICT-based strategy on Binance Spot markets.

---

## ✨ Features

- **ICT Strategy** — Order Blocks, FVG, BOS/CHoCH, Liquidity Sweeps, EMA, RSI, Volume, ATR
- **Auto Trading** — Opens and closes trades automatically based on signals
- **Risk Management** — 1% risk per trade, max concurrent trades, daily loss limit (5%)
- **Binance Integration** — Supports Real and Testnet accounts
- **Admin Panel** — Full user management, broadcast, settings, export
- **Subscription System** — Daily / Weekly / Monthly / Lifetime plans
- **JSON Database** — No external DB required
- **WebSocket Prices** — Live market data for monitoring
- **24/7 Worker** — Background scanner runs every 30 seconds

---

## 📁 File Structure

```
trading-bot/
├── index.js          # Entry point — starts bot and workers
├── bot.js            # All Telegram handlers and menus
├── admin.js          # Admin-only panel and operations
├── dashboard.js      # User dashboard: stats, trades, settings
├── trading.js        # Trade execution, close, balance updater
├── strategy.js       # ICT signal engine (OB, FVG, EMA, RSI...)
├── binance.js        # Binance REST + WebSocket client
├── database.js       # JSON file CRUD with async locking
├── config.js         # Environment variable loader + validator
├── logger.js         # File + console logger
├── scheduler.js      # Background workers
├── package.json      # Dependencies
├── .env.example      # Required environment variables
├── Dockerfile        # Container definition
├── users.json        # User database
├── trades.json       # Trade database
├── signals.json      # Signal history
└── settings.json     # Bot-wide settings
```

---

## ⚡ Quick Start

### 1. Clone & Install

```bash
git clone <repo>
cd trading-bot
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your values
```

Required values:
- `BOT_TOKEN` — from [@BotFather](https://t.me/BotFather)
- `ADMIN_CHAT_ID` — your Telegram ID (get from [@userinfobot](https://t.me/userinfobot))

### 3. Start

```bash
npm start
```

---

## 🚂 Railway Deployment

1. Create a new project at [railway.app](https://railway.app)
2. Connect your GitHub repo OR deploy via Railway CLI:

```bash
npm install -g @railway/cli
railway login
railway init
railway up
```

3. Add environment variables in Railway dashboard:
   - `BOT_TOKEN`
   - `ADMIN_CHAT_ID`
   - `BINANCE_REAL_API_URL`
   - `BINANCE_TESTNET_API_URL`
   - `DEFAULT_RISK_PERCENT`
   - `MAX_ACTIVE_TRADES`
   - `SCAN_INTERVAL`

4. Railway will auto-detect the `Dockerfile` and deploy.

> ⚠️ **Important for Railway:** JSON files persist only within the deployment. For production data persistence, mount a Railway Volume to `/app` or back up files regularly.

---

## 🖥️ VPS Deployment (Ubuntu/Debian)

### Install Node.js

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
```

### Clone and install

```bash
git clone <repo>
cd trading-bot
npm install
cp .env.example .env
nano .env   # fill in your values
```

### Run with PM2

```bash
npm install -g pm2
pm2 start index.js --name trading-bot
pm2 save
pm2 startup  # auto-start on reboot
```

### Check logs

```bash
pm2 logs trading-bot
```

---

## 🐳 Docker Deployment

### Build

```bash
docker build -t trading-bot .
```

### Run

```bash
docker run -d \
  --name trading-bot \
  --restart unless-stopped \
  -e BOT_TOKEN=your_token \
  -e ADMIN_CHAT_ID=your_chat_id \
  -e BINANCE_REAL_API_URL=https://api.binance.com \
  -e BINANCE_TESTNET_API_URL=https://testnet.binance.vision \
  -e DEFAULT_RISK_PERCENT=1 \
  -e MAX_ACTIVE_TRADES=5 \
  -e SCAN_INTERVAL=30 \
  -v $(pwd)/data:/app \
  trading-bot
```

### Docker Compose

```yaml
version: '3.8'
services:
  trading-bot:
    build: .
    restart: unless-stopped
    volumes:
      - ./data:/app/logs
    environment:
      - BOT_TOKEN=${BOT_TOKEN}
      - ADMIN_CHAT_ID=${ADMIN_CHAT_ID}
      - BINANCE_REAL_API_URL=https://api.binance.com
      - BINANCE_TESTNET_API_URL=https://testnet.binance.vision
      - DEFAULT_RISK_PERCENT=1
      - MAX_ACTIVE_TRADES=5
      - SCAN_INTERVAL=30
```

---

## 🔑 Binance API Setup

1. Log into [Binance](https://www.binance.com) → Account → API Management
2. Create a new API Key
3. Enable: **Read Info** + **Spot & Margin Trading**
4. **Disable IP restrictions** for full access (or whitelist your server IP)
5. Copy API Key and Secret Key into the bot

> ⚠️ Never enable Futures or Withdrawal permissions — only Spot trading is needed.

---

## 🧠 Strategy Overview

The bot uses a multi-confirmation ICT strategy:

| Signal | Timeframes |
|--------|-----------|
| EMA Trend | 4H + 1H |
| BOS / CHoCH | 15M |
| Liquidity Sweep | 15M |
| Order Block | 15M |
| Fair Value Gap | 15M |
| RSI | 15M |
| Volume | 15M |
| ATR Filter | 15M |

**A signal is generated only when ≥ 4 confirmations align.**

Signal confidence levels: `HIGH` (6+ confirms), `MEDIUM` (5 confirms)

---

## ⚠️ Risk Disclaimer

This bot executes real trades with real money. Use at your own risk. Past performance does not guarantee future results. Always test on Testnet first.

---

## 👤 Admin Commands

Send `/admin` in Telegram (only works for `ADMIN_CHAT_ID`)

| Feature | Description |
|---------|-------------|
| 👥 Users | View all users |
| 🔒 Ban/Unban | Block/unblock users |
| 💳 Grant Sub | Give subscription manually |
| 📢 Broadcast | Send message to all users |
| ⚙️ Settings | Change risk, interval, max trades |
| 📥 Export | Download all data as JSON |
| 📋 Logs | View recent bot logs |

---

## 📄 License

MIT — free to use and modify.
