const fs = require('fs');
const path = require('path');

const { config } = require('./config');

const logsDir = config.paths.logs;
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const COLORS = {
  error: '\x1b[31m',
  warn: '\x1b[33m',
  info: '\x1b[36m',
  debug: '\x1b[37m',
  reset: '\x1b[0m',
  bold: '\x1b[1m',
};

function timestamp() {
  return new Date().toISOString();
}

function formatMessage(level, message, meta) {
  const ts = timestamp();
  const metaStr = meta ? ' ' + JSON.stringify(meta) : '';
  return `[${ts}] [${level.toUpperCase()}] ${message}${metaStr}`;
}

function writeToFile(level, text) {
  const date = new Date().toISOString().split('T')[0];
  const filePath = path.join(logsDir, `${date}.log`);
  fs.appendFileSync(filePath, text + '\n', 'utf8');

  if (level === 'error') {
    const errPath = path.join(logsDir, 'errors.log');
    fs.appendFileSync(errPath, text + '\n', 'utf8');
  }
}

function log(level, message, meta) {
  const text = formatMessage(level, message, meta);
  const color = COLORS[level] || COLORS.reset;
  console.log(`${color}${text}${COLORS.reset}`);
  writeToFile(level, text);
}

const logger = {
  error: (msg, meta) => log('error', msg, meta),
  warn: (msg, meta) => log('warn', msg, meta),
  info: (msg, meta) => log('info', msg, meta),
  debug: (msg, meta) => log('debug', msg, meta),

  getLogs(lines = 100) {
    const date = new Date().toISOString().split('T')[0];
    const filePath = path.join(logsDir, `${date}.log`);
    if (!fs.existsSync(filePath)) return [];
    const content = fs.readFileSync(filePath, 'utf8');
    return content.trim().split('\n').slice(-lines);
  },

  getErrorLogs(lines = 50) {
    const filePath = path.join(logsDir, 'errors.log');
    if (!fs.existsSync(filePath)) return [];
    const content = fs.readFileSync(filePath, 'utf8');
    return content.trim().split('\n').slice(-lines);
  },
};

module.exports = logger;
