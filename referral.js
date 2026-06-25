const db      = require('./database');
const logger  = require('./logger');

// ─── CONFIG ───────────────────────────────────────────────────────────────────

const REFERRER_DAYS   = 3;   // days the referrer earns per invite
const REFEREE_DAYS    = 1;   // bonus days the new user gets
const MAX_REFERRALS   = 50;  // cap per user (anti-abuse)

// ─── CODE GENERATION ─────────────────────────────────────────────────────────

function generateCode(telegramId) {
  const base = String(telegramId).slice(-4).toUpperCase().padStart(4, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `REF${base}${rand}`;
}

// ─── GET OR CREATE A USER'S REFERRAL CODE ────────────────────────────────────

async function getOrCreateCode(userId) {
  const user = db.users.findById(userId);
  if (!user) return null;
  if (user.referral_code) return user.referral_code;

  const code = generateCode(userId);
  await db.users.update(userId, { referral_code: code });
  return code;
}

// ─── FIND USER BY REFERRAL CODE ───────────────────────────────────────────────

function findByCode(code) {
  if (!code) return null;
  return db.users.getAll().find(
    (u) => u.referral_code && u.referral_code.toUpperCase() === code.toUpperCase()
  ) || null;
}

// ─── APPLY REFERRAL WHEN NEW USER JOINS ──────────────────────────────────────

async function applyReferral(newUserId, code, bot) {
  if (!code) return { applied: false, reason: 'no_code' };

  const newUser  = db.users.findById(newUserId);
  const referrer = findByCode(code);

  if (!referrer) return { applied: false, reason: 'invalid_code' };
  if (String(referrer.telegram_id) === String(newUserId))
    return { applied: false, reason: 'self_referral' };
  if (newUser?.referred_by)
    return { applied: false, reason: 'already_referred' };
  if ((referrer.total_referrals || 0) >= MAX_REFERRALS)
    return { applied: false, reason: 'referrer_maxed' };

  // ── REWARD REFERRER ────────────────────────────────────────────────────────
  const refDays  = REFERRER_DAYS;
  const nowMs    = Date.now();
  const curExp   = referrer.subscription_expiry
    ? Math.max(new Date(referrer.subscription_expiry).getTime(), nowMs)
    : nowMs;
  const newExp   = new Date(curExp + refDays * 24 * 60 * 60 * 1000).toISOString();

  const wasInactive = referrer.subscription !== 'active';

  await db.users.update(referrer.telegram_id, {
    subscription:         'active',
    plan:                 referrer.plan || 'referral',
    subscription_expiry:  newExp,
    total_referrals:      (referrer.total_referrals || 0) + 1,
    referral_earnings:    (referrer.referral_earnings || 0) + refDays,
  });

  // Log referral
  await db.referrals.log({
    referrer_id:   String(referrer.telegram_id),
    referee_id:    String(newUserId),
    code,
    referrer_days: refDays,
    referee_days:  REFEREE_DAYS,
  });

  // ── REWARD NEW USER ────────────────────────────────────────────────────────
  const refereeCurExp = nowMs;
  const refereeNewExp = new Date(refereeCurExp + REFEREE_DAYS * 24 * 60 * 60 * 1000).toISOString();

  await db.users.update(newUserId, {
    referred_by:          String(referrer.telegram_id),
    referred_by_code:     code,
    subscription:         'active',
    plan:                 'referral',
    subscription_expiry:  refereeNewExp,
  });

  // ── NOTIFY REFERRER ────────────────────────────────────────────────────────
  try {
    const name = newUser?.first_name || newUser?.username || 'Someone';
    const totalRefs = (referrer.total_referrals || 0) + 1;
    await bot.telegram.sendMessage(
      referrer.telegram_id,
      `🎉 <b>Referral Reward!</b>\n\n` +
      `👤 <b>${name}</b> just joined using your referral code!\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🎁 <b>You earned:</b> +${refDays} days subscription\n` +
      `📅 <b>Subscription valid until:</b>\n` +
      `   ${new Date(newExp).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\n` +
      `👥 <b>Total referrals:</b> ${totalRefs}\n` +
      `💰 <b>Total days earned:</b> ${(referrer.referral_earnings || 0) + refDays}\n\n` +
      `${wasInactive ? '✅ Your subscription has been <b>reactivated</b>!\n\n' : ''}` +
      `Keep sharing your code to earn more free days! 🚀`,
      { parse_mode: 'HTML' }
    );
  } catch (e) {
    logger.debug('Failed to notify referrer', { err: e.message });
  }

  // ── NOTIFY NEW USER ────────────────────────────────────────────────────────
  try {
    const refName = referrer.first_name || referrer.username || 'a friend';
    await bot.telegram.sendMessage(
      newUserId,
      `🎁 <b>Welcome Bonus Applied!</b>\n\n` +
      `You joined via <b>${refName}</b>'s referral.\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `✅ <b>+${REFEREE_DAYS} free day</b> added to your account!\n` +
      `📅 Valid until: ${new Date(refereeNewExp).toLocaleDateString()}\n\n` +
      `Connect your Binance account and start trading right away!`,
      { parse_mode: 'HTML' }
    );
  } catch (e) {
    logger.debug('Failed to notify referee', { err: e.message });
  }

  logger.info(`Referral applied: ${referrer.telegram_id} → ${newUserId} (+${refDays} days)`);

  return { applied: true, referrer, refDays, referee_days: REFEREE_DAYS };
}

// ─── REFERRAL DASHBOARD TEXT ──────────────────────────────────────────────────

async function buildReferralPage(userId, botUsername) {
  const user = db.users.findById(userId);
  if (!user) return null;

  const code     = await getOrCreateCode(userId);
  const total    = user.total_referrals    || 0;
  const earnings = user.referral_earnings  || 0;
  const history  = db.referrals.forReferrer(String(userId));

  const link = botUsername
    ? `https://t.me/${botUsername}?start=${code}`
    : `Use code: <code>${code}</code>`;

  const recentLines = history.slice(-5).reverse().map((r) => {
    const referee = db.users.findById(r.referee_id);
    const name    = referee?.first_name || referee?.username || `ID ${r.referee_id}`;
    const date    = new Date(r.time).toLocaleDateString();
    return `  👤 ${name}  +${r.referrer_days}d  (${date})`;
  }).join('\n') || '  None yet';

  return {
    text:
      `🎁 <b>Referral Program</b>\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🏷 <b>Your Code:</b> <code>${code}</code>\n\n` +
      `🔗 <b>Your Invite Link:</b>\n` +
      `${link}\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📊 <b>Your Stats</b>\n` +
      `👥 Friends Referred: <b>${total}</b>\n` +
      `🎁 Total Days Earned: <b>${earnings} days</b>\n` +
      `⚙️ Reward Per Invite: <b>+${REFERRER_DAYS} days</b>\n` +
      `🆕 New User Bonus: <b>+${REFEREE_DAYS} day</b>\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📜 <b>Recent Referrals</b>\n${recentLines}\n\n` +
      `<i>Share your code or link — earn +${REFERRER_DAYS} free days for every friend who joins!</i>`,
    code,
    link,
  };
}

module.exports = {
  getOrCreateCode,
  findByCode,
  applyReferral,
  buildReferralPage,
  REFERRER_DAYS,
  REFEREE_DAYS,
};
