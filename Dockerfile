FROM node:20-alpine

LABEL maintainer="AI Crypto Trading Bot"
LABEL description="Telegram AI Crypto Trading Bot with ICT Strategy"

WORKDIR /app

# Install dependencies first (layer cache)
COPY package.json ./
RUN npm install --omit=dev

# Copy source
COPY . .

# Create data directory and ensure JSON files exist
RUN mkdir -p /app/logs && \
    [ -f users.json ] || echo "[]" > users.json && \
    [ -f trades.json ] || echo "[]" > trades.json && \
    [ -f signals.json ] || echo "[]" > signals.json && \
    [ -f settings.json ] || echo "{\"risk_percent\":1,\"scan_interval\":30,\"max_trades\":5,\"welcome_message\":\"\",\"trading_pairs\":[],\"maintenance\":false}" > settings.json

# Non-root user for security
RUN addgroup -S botgroup && adduser -S botuser -G botgroup && \
    chown -R botuser:botgroup /app
USER botuser

EXPOSE 3000

ENV NODE_ENV=production

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD node -e "require('./config').validateConfig(); process.exit(0);" || exit 1

CMD ["node", "index.js"]
