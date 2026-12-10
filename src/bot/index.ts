import { Bot, Context, InlineKeyboard, session, SessionFlavor } from 'grammy';
import { run, sequentialize } from '@grammyjs/runner';
import dotenv from 'dotenv';
import { dbService } from '../db/database';
import {
  submitClaim,
  checkEndpointHealth,
  checkProxyExitIp,
  generateAgentId,
  ROUND_1_CHOICES,
  ROUND_2_CHOICES,
  ROUND_3_CHOICES
} from '../services/claimClient';
import { initializePaystackTransaction, verifyPaystackTransaction } from '../services/paystackService';

dotenv.config();

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error('ERROR: BOT_TOKEN is not set in .env');
  process.exit(1);
}

const ADMIN_IDS = (process.env.ADMIN_IDS || '1013442657')
  .split(',')
  .map((id) => parseInt(id.trim(), 10))
  .filter((id) => !isNaN(id));

const FREE_CLAIMS_LIMIT = parseInt(process.env.FREE_CLAIMS_LIMIT || '1', 10);
const PRICE_NGN = parseInt(process.env.PRICE_NGN || '300', 10);
const ADMIN_CONTACT = process.env.ADMIN_CONTACT || '@Beebot844';

// Mandatory Telegram channel gate settings
const REQUIRED_CHANNEL = (process.env.REQUIRED_CHANNEL || '@Beebots_updates').trim();
const REQUIRED_CHANNEL_URL = (process.env.REQUIRED_CHANNEL_URL || 'https://t.me/Beebots_updates').trim();

interface SessionData {
  step?:
    | 'awaiting_wallet'
    | 'awaiting_email'
    | 'awaiting_bulk'
    | 'bulk_pairs'
    | 'awaiting_label_wallet'
    | 'awaiting_label_email'
    | 'awaiting_grant_id'
    | 'awaiting_revoke_id'
    | 'awaiting_broadcast';
  tempWallet?: string;
  tempEmail?: string;
  tempFood1?: string;
  tempFood2?: string;
  tempFood3?: string;
  tempProfile?: string;
  claimAgentId?: string;
}

type MyContext = Context & SessionFlavor<SessionData>;

const bot = new Bot<MyContext>(token);

bot.use(
  sequentialize((ctx: MyContext) => {
    return ctx.chat?.id?.toString() || ctx.from?.id?.toString();
  })
);

bot.use(
  session({
    initial(): SessionData {
      return {};
    }
  })
);

// Validators & Helpers
const WALLET_REGEX = /^0x[0-9a-fA-F]{40}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isAdmin(telegramId: number): boolean {
  return ADMIN_IDS.includes(telegramId);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function checkChannelMembership(api: Bot<MyContext>['api'], userId: number): Promise<boolean> {
  if (!REQUIRED_CHANNEL || isAdmin(userId)) return true;
  try {
    const member = await api.getChatMember(REQUIRED_CHANNEL, userId);
    if (
      member.status === 'creator' ||
      member.status === 'administrator' ||
      member.status === 'member'
    ) {
      return true;
    }
    if (member.status === 'restricted' && (member as { is_member?: boolean }).is_member !== false) {
      return true;
    }
    return false;
  } catch (err: any) {
    const desc = String(err?.description || err?.message || err);
    console.warn(`[FORCE-JOIN] Membership check warning for ${REQUIRED_CHANNEL}:`, desc);
    // Fail-open if bot is not promoted to admin in the channel yet so legitimate users aren't locked out
    if (
      desc.includes('member list is inaccessible') ||
      desc.includes('chat not found') ||
      desc.includes('bot is not a member') ||
      desc.includes('CHAT_ADMIN_REQUIRED')
    ) {
      return true;
    }
    return false;
  }
}

function getForceJoinKeyboard() {
  return new InlineKeyboard()
    .url('📢 Join Official Channel', REQUIRED_CHANNEL_URL)
    .row()
    .text('✅ I Have Joined (Verify)', 'verify_channel_join');
}

// Mandatory Channel Join Middleware (runs before all user commands, buttons, and inputs)
bot.use(async (ctx, next) => {
  const userId = ctx.from?.id;
  if (!userId || ctx.chat?.type !== 'private' || isAdmin(userId)) {
    return next();
  }

  // Let the dedicated verification button handler process verify clicks directly
  if (ctx.callbackQuery?.data === 'verify_channel_join') {
    return next();
  }

  const isMember = await checkChannelMembership(ctx.api, userId);
  if (isMember) {
    return next();
  }

  // Ensure user is still recorded in database even before joining
  dbService.getOrCreateUser(userId, ctx.from?.username);

  if (ctx.callbackQuery) {
    await ctx.answerCallbackQuery({
      text: 'Please join our official channel first to continue.',
      show_alert: false
    }).catch(() => {});
  }

  const gateText =
    `🔒 <b>Channel Membership Required</b>\n\n` +
    `To use <b>Gotouchi Claim Bot</b>, please join our official updates channel first:\n` +
    `👉 <a href="${escapeHtml(REQUIRED_CHANNEL_URL)}">${escapeHtml(REQUIRED_CHANNEL)}</a>\n\n` +
    `1. Tap <b>📢 Join Official Channel</b> below and join.\n` +
    `2. Return here and tap <b>✅ I Have Joined (Verify)</b> to continue.`;

  if (ctx.callbackQuery) {
    await ctx.editMessageText(gateText, {
      parse_mode: 'HTML',
      reply_markup: getForceJoinKeyboard()
    }).catch(async () => {
      await ctx.reply(gateText, {
        parse_mode: 'HTML',
        reply_markup: getForceJoinKeyboard()
      });
    });
  } else {
    await ctx.reply(gateText, {
      parse_mode: 'HTML',
      reply_markup: getForceJoinKeyboard()
    });
  }
});

// Verify Channel Membership Callback
bot.callbackQuery('verify_channel_join', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;

  const isMember = await checkChannelMembership(ctx.api, userId);
  if (!isMember) {
    await ctx.answerCallbackQuery({
      text: `❌ You haven't joined ${REQUIRED_CHANNEL} yet. Join the channel first, then tap Verify!`,
      show_alert: true
    });
    return;
  }

  await ctx.answerCallbackQuery({ text: '✅ Verified! Welcome to Gotouchi Claim Bot.' });

  const username = ctx.from?.username;
  const { user } = dbService.canUserClaim(userId, FREE_CLAIMS_LIMIT, username);
  const planBadge =
    user.is_paid === 1
      ? '🌟 *Lifetime Unlimited (Paid/Granted)*'
      : `🎁 *Free Claims Used:* ${user.free_claims_used} / ${FREE_CLAIMS_LIMIT}`;

  const welcomeText =
    `✅ *Channel Membership Verified!*\n\n` +
    `🍣 *Welcome to Gotouchi Claim Bot* 🌸\n\n` +
    `Automated regional telemetry & Base reward distribution agent.\n\n` +
    `${planBadge}\n\n` +
    `Select an option below to get started:`;

  await ctx.editMessageText(welcomeText, {
    parse_mode: 'Markdown',
    reply_markup: getMainKeyboard(userId)
  }).catch(async () => {
    await ctx.reply(welcomeText, {
      parse_mode: 'Markdown',
      reply_markup: getMainKeyboard(userId)
    });
  });
});

function hasBulkAccess(telegramId: number, username?: string): { allowed: boolean; user: any } {
  const { user } = dbService.canUserClaim(telegramId, FREE_CLAIMS_LIMIT, username);
  const allowed = isAdmin(telegramId) || Number(user?.is_paid ?? 0) === 1;
  return { allowed, user };
}

function getMainKeyboard(telegramId: number) {
  const kb = new InlineKeyboard()
    .text('🚀 Submit Claim', 'cmd_submit')
    .text('📦 Bulk Claim (Up to 10)', 'btn_bulk')
    .row()
    .text('👛 My Wallets', 'cmd_wallets')
    .text('⚡ Quick Save', 'cmd_quicksave')
    .row()
    .text('📊 History', 'cmd_history')
    .text('ℹ️ Help & FAQ', 'cmd_help')
    .row()
    .text('🩺 Endpoint Health', 'btn_health');

  if (isAdmin(telegramId)) {
    kb.row().text('🛠 Admin Panel', 'adm_panel');
  }
  return kb;
}

// /start command
bot.command('start', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const username = ctx.from?.username;

  ctx.session = {};

  if (dbService.isBotPaused() && !isAdmin(userId)) {
    await ctx.reply(
      '⚠️ *Bot Under Maintenance*\n\n' +
        'Gotouchi Claim Bot is currently paused for updates or distribution maintenance.\n' +
        'Please check back shortly or contact support.',
      { parse_mode: 'Markdown' }
    );
    return;
  }

  const { user } = dbService.canUserClaim(userId, FREE_CLAIMS_LIMIT, username);
  const planBadge =
    user.is_paid === 1
      ? '🌟 *Lifetime Unlimited (Paid/Granted)*'
      : `🎁 *Free Claims Used:* ${user.free_claims_used} / ${FREE_CLAIMS_LIMIT}`;

  const welcomeText =
    `🍣 *Welcome to Gotouchi Claim Bot* 🌸\n\n` +
    `Automated regional telemetry & Base reward distribution agent.\n\n` +
    `${planBadge}\n\n` +
    `Select an option below to get started:`;

  await ctx.reply(welcomeText, {
    parse_mode: 'Markdown',
    reply_markup: getMainKeyboard(userId)
  });
});

// /admin command
bot.command('admin', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId || !isAdmin(userId)) {
    await ctx.reply('⛔ Unauthorized.');
    return;
  }
  await showAdminPanel(ctx);
});

async function showAdminPanel(ctx: MyContext) {
  const stats = dbService.getDetailedStats();
  const text =
    `🛠 *Gotouchi Admin Panel*\n\n` +
    `📊 *Total Users:* ${stats.totalUsers}\n` +
    `💳 *Paid / Granted:* ${stats.paidUsers}\n` +
    `🎁 *Free Trial Users:* ${stats.freeTrialUsers}\n` +
    `🚀 *Total Claims:* ${stats.totalClaims}\n` +
    `✅ *Successful Claims:* ${stats.successfulClaims}\n` +
    `⚡ *Status:* ${stats.botPaused ? '🔴 PAUSED (Maintenance)' : '🟢 ACTIVE'}\n\n` +
    `Choose an action:`;

  const kb = new InlineKeyboard()
    .text('📊 Stats & Status', 'adm_stats')
    .text('👥 List Users', 'adm_users')
    .row()
    .text('🎁 Grant Free Pass', 'adm_grant')
    .text('🔄 Revoke Pass', 'adm_revoke')
    .row()
    .text('📢 Broadcast', 'adm_bcast')
    .text(stats.botPaused ? '▶️ Resume Bot' : '⏸ Pause Bot', 'adm_pause')
    .row()
    .text('« Main Menu', 'cmd_main');

  if (ctx.callbackQuery) {
    await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
  } else {
    await ctx.reply(text, { parse_mode: 'Markdown', reply_markup: kb });
  }
}

// Admin callback handlers
bot.callbackQuery('adm_panel', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) {
    await ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery();
  await showAdminPanel(ctx);
});

bot.callbackQuery('adm_stats', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  await ctx.answerCallbackQuery();
  await showAdminPanel(ctx);
});

bot.callbackQuery('adm_users', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  await ctx.answerCallbackQuery();

  const recent = dbService.getRecentUsers(15);
  let listStr = '👥 *Latest 15 Registered Users:*\n\n';
  if (recent.length === 0) {
    listStr += '_No users registered yet._';
  } else {
    for (const u of recent) {
      const uname = u.username ? `@${u.username}` : `ID: ${u.telegram_id}`;
      const status = u.is_paid === 1 ? '🌟 Paid' : `🎁 Free (${u.free_claims_used})`;
      listStr += `• \`${u.telegram_id}\` | ${uname} | ${status}\n`;
    }
  }

  const kb = new InlineKeyboard().text('« Back to Admin', 'adm_panel');
  await ctx.editMessageText(listStr, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
});

bot.callbackQuery('adm_grant', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  await ctx.answerCallbackQuery();
  ctx.session.step = 'awaiting_grant_id';

  const kb = new InlineKeyboard().text('« Cancel', 'adm_panel');
  await ctx
    .editMessageText(
      '🎁 *Grant Lifetime Unlimited Access*\n\n' +
        'Please reply with the Telegram ID (number) of the user you wish to grant unlimited access to.\n\n' +
        '(Example: `1013442657` or use `/grant <telegram_id>`)',
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery('adm_revoke', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  await ctx.answerCallbackQuery();
  ctx.session.step = 'awaiting_revoke_id';

  const kb = new InlineKeyboard().text('« Cancel', 'adm_panel');
  await ctx
    .editMessageText(
      '🔄 *Revoke Lifetime Access*\n\n' +
        'Please reply with the Telegram ID (number) of the user whose access you want to revoke.\n\n' +
        '(Example: `1013442657` or use `/revoke <telegram_id>`)',
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery('adm_bcast', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  await ctx.answerCallbackQuery();
  ctx.session.step = 'awaiting_broadcast';

  const kb = new InlineKeyboard().text('« Cancel', 'adm_panel');
  await ctx
    .editMessageText(
      '📢 *Broadcast Message to All Users*\n\n' +
        'Please send the text, link, or media announcement you wish to broadcast to all registered bot users.',
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery('adm_pause', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  await ctx.answerCallbackQuery();

  const current = dbService.isBotPaused();
  dbService.setBotPaused(!current);

  const newState = !current;
  await ctx.answerCallbackQuery({ text: newState ? 'Bot paused!' : 'Bot resumed!', show_alert: true });
  await showAdminPanel(ctx);
});

// Admin commands /grant and /revoke
bot.command('grant', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  const args = ctx.match?.trim();
  if (!args) {
    await ctx.reply('Usage: `/grant <telegram_id>`', { parse_mode: 'Markdown' });
    return;
  }
  const targetId = parseInt(args, 10);
  if (isNaN(targetId)) {
    await ctx.reply('❌ Invalid Telegram ID format.');
    return;
  }
  dbService.grantFreePass(targetId);
  await ctx.reply(`✅ Successfully granted lifetime unlimited access to user \`${targetId}\`.`, { parse_mode: 'Markdown' });
  try {
    await bot.api.sendMessage(
      targetId,
      '🎉 *Great News!* An administrator has granted you **Lifetime Unlimited Access** to Gotouchi Claim Bot! Use /start to begin.',
      { parse_mode: 'Markdown' }
    );
  } catch (e) {}
});

bot.command('revoke', async (ctx) => {
  if (!ctx.from || !isAdmin(ctx.from.id)) return;
  const args = ctx.match?.trim();
  if (!args) {
    await ctx.reply('Usage: `/revoke <telegram_id>`', { parse_mode: 'Markdown' });
    return;
  }
  const targetId = parseInt(args, 10);
  if (isNaN(targetId)) {
    await ctx.reply('❌ Invalid Telegram ID format.');
    return;
  }
  dbService.revokeFreePass(targetId);
  await ctx.reply(`✅ Successfully revoked access for user \`${targetId}\`.`, { parse_mode: 'Markdown' });
});

// Main menu callback
bot.callbackQuery('cmd_main', async (ctx) => {
  if (!ctx.from) return;
  await ctx.answerCallbackQuery();
  ctx.session = {};
  const userId = ctx.from.id;
  const username = ctx.from.username;
  const { user } = dbService.canUserClaim(userId, FREE_CLAIMS_LIMIT, username);
  const planBadge =
    user.is_paid === 1
      ? '🌟 *Lifetime Unlimited (Paid/Granted)*'
      : `🎁 *Free Claims Used:* ${user.free_claims_used} / ${FREE_CLAIMS_LIMIT}`;

  await ctx
    .editMessageText(
      `🍣 *Welcome to Gotouchi Claim Bot* 🌸\n\n` +
        `Automated regional telemetry & Base reward distribution agent.\n\n` +
        `${planBadge}\n\n` +
        `Select an option below to get started:`,
      { parse_mode: 'Markdown', reply_markup: getMainKeyboard(userId) }
    )
    .catch(() => {});
});

// Bulk Claim Entry (Strictly Paid & Admin Only)
bot.callbackQuery('btn_bulk', async (ctx) => {
  if (!ctx.from) return;
  const userId = ctx.from.id;
  const username = ctx.from.username;

  if (dbService.isBotPaused() && !isAdmin(userId)) {
    await ctx.answerCallbackQuery({ text: 'Bot is currently paused for maintenance.', show_alert: true });
    return;
  }

  const { allowed, user } = hasBulkAccess(userId, username);
  if (!allowed) {
    ctx.session = {};
    await ctx.answerCallbackQuery({ text: 'Bulk Claim is for paid users only!', show_alert: true });
    await showPaywallScreen(ctx, user, true);
    return;
  }

  await ctx.answerCallbackQuery();
  ctx.session = {};

  const r1 = ROUND_1_CHOICES[0];
  const r2 = ROUND_1_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `bulk_f1_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `bulk_f1_${r2.id}`);

  await ctx
    .editMessageText(
      `📦 *Bulk Claim (Up to 10): Step 1/4*\n\n` +
        `Select your first culinary preference for this bulk batch:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^bulk_f1_(.+)$/, async (ctx) => {
  if (!ctx.from) return;
  const { allowed, user } = hasBulkAccess(ctx.from.id, ctx.from.username);
  if (!allowed) {
    ctx.session = {};
    await ctx.answerCallbackQuery({ text: 'Bulk Claim requires paid access!', show_alert: true });
    await showPaywallScreen(ctx, user, true);
    return;
  }

  await ctx.answerCallbackQuery().catch(() => {});
  const foodId = ctx.match![1];
  ctx.session.tempFood1 = foodId;

  const r1 = ROUND_2_CHOICES[0];
  const r2 = ROUND_2_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `bulk_f2_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `bulk_f2_${r2.id}`);

  await ctx
    .editMessageText(
      `📦 *Bulk Claim (Up to 10): Step 2/4*\n\n` +
        `Select your second culinary preference:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^bulk_f2_(.+)$/, async (ctx) => {
  if (!ctx.from) return;
  const { allowed, user } = hasBulkAccess(ctx.from.id, ctx.from.username);
  if (!allowed) {
    ctx.session = {};
    await ctx.answerCallbackQuery({ text: 'Bulk Claim requires paid access!', show_alert: true });
    await showPaywallScreen(ctx, user, true);
    return;
  }

  await ctx.answerCallbackQuery().catch(() => {});
  const foodId = ctx.match![1];
  ctx.session.tempFood2 = foodId;

  const r1 = ROUND_3_CHOICES[0];
  const r2 = ROUND_3_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `bulk_f3_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `bulk_f3_${r2.id}`);

  await ctx
    .editMessageText(
      `📦 *Bulk Claim (Up to 10): Step 3/4*\n\n` +
        `Select your final culinary preference:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^bulk_f3_(.+)$/, async (ctx) => {
  if (!ctx.from) return;
  const { allowed, user } = hasBulkAccess(ctx.from.id, ctx.from.username);
  if (!allowed) {
    ctx.session = {};
    await ctx.answerCallbackQuery({ text: 'Bulk Claim requires paid access!', show_alert: true });
    await showPaywallScreen(ctx, user, true);
    return;
  }

  await ctx.answerCallbackQuery().catch(() => {});
  const foodId = ctx.match![1];
  ctx.session.tempFood3 = foodId;

  const kb = new InlineKeyboard()
    .text('🎓 Student', 'bulk_prof_Student')
    .text('💼 Working', 'bulk_prof_Working')
    .row()
    .text('✨ Something else', 'bulk_prof_Something else');

  await ctx
    .editMessageText(
      `📦 *Bulk Claim (Up to 10): Step 4/4*\n\n` +
        `Choose your profile option for this batch:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^bulk_prof_(.+)$/, async (ctx) => {
  if (!ctx.from) return;
  const { allowed, user } = hasBulkAccess(ctx.from.id, ctx.from.username);
  if (!allowed) {
    ctx.session = {};
    await ctx.answerCallbackQuery({ text: 'Bulk Claim requires paid access!', show_alert: true });
    await showPaywallScreen(ctx, user, true);
    return;
  }

  await ctx.answerCallbackQuery().catch(() => {});
  const roleId = ctx.match![1];
  ctx.session.tempProfile = roleId;
  ctx.session.step = 'bulk_pairs';

  const kb = new InlineKeyboard().text('« Cancel', 'cmd_main');

  const food1Obj = ROUND_1_CHOICES.find((f) => f.id === ctx.session.tempFood1) || ROUND_1_CHOICES[0];
  const food2Obj = ROUND_2_CHOICES.find((f) => f.id === ctx.session.tempFood2) || ROUND_2_CHOICES[0];
  const food3Obj = ROUND_3_CHOICES.find((f) => f.id === ctx.session.tempFood3) || ROUND_3_CHOICES[0];

  await ctx
    .editMessageText(
      `📦 *Bulk Claim: Final Step*\n\n` +
        `🍜 *Foods:* \`${food1Obj.name}\`, \`${food2Obj.name}\`, \`${food3Obj.name}\`\n` +
        `👑 *Profile:* \`${roleId}\`\n\n` +
        `Please send **1 to 10 lines** in a single message. Each line must contain one Base wallet (` +
        '`0x...`' +
        `) and one email address separated by comma or space.\n\n` +
        `_Example format:_\n` +
        `\`0x1234567890abcdef1234567890abcdef12345678, user1@gmail.com\`\n` +
        `\`0xabcdef1234567890abcdef1234567890abcdef12, user2@gmail.com\``,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

// Submit Claim Flow
bot.callbackQuery('cmd_submit', async (ctx) => {
  if (!ctx.from) return;
  const userId = ctx.from.id;
  const username = ctx.from.username;

  if (dbService.isBotPaused() && !isAdmin(userId)) {
    await ctx.answerCallbackQuery({ text: 'Bot is currently paused for maintenance.', show_alert: true });
    return;
  }

  const { allowed, user } = dbService.canUserClaim(userId, FREE_CLAIMS_LIMIT, username);
  if (!allowed && !isAdmin(userId)) {
    await ctx.answerCallbackQuery({ text: 'Free claim limit reached!', show_alert: true });
    await showPaywallScreen(ctx, user, false);
    return;
  }

  await ctx.answerCallbackQuery();
  ctx.session = { step: 'awaiting_wallet' };

  const saved = dbService.getWallets(userId);
  const kb = new InlineKeyboard();
  if (saved.length > 0) {
    for (const w of saved.slice(0, 3)) {
      const label = w.label ? `${w.label} (${w.address.substring(0, 6)}...)` : w.address;
      kb.text(`👛 ${label}`, `sel_wallet_${w.id}`).row();
    }
  }
  kb.text('« Cancel', 'cmd_main');

  await ctx
    .editMessageText(
      `🚀 *Step 1/5: Base Wallet Address*\n\n` +
        `Please send your Base EVM wallet address (` +
        '`0x...`' +
        `) where your regional rewards & USDC will be distributed.\n\n` +
        (saved.length > 0 ? `_Or select one of your saved wallets below:_` : `_Send your wallet address in chat._`),
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

async function showPaywallScreen(ctx: MyContext, user: any, isBulk = false) {
  const userId = ctx.from?.id || user.telegram_id;
  const emailForPaystack = ctx.session.tempEmail || 'user@gotouchi.base';

  const paystackRes = await initializePaystackTransaction(emailForPaystack, userId);
  const checkoutUrl = paystackRes.authorization_url;

  let text = isBulk
    ? `🔒 *₦${PRICE_NGN} One-Time Unlock Required*\n\n` +
      `*📦 Bulk Claim (Up to 10)* is available exclusively for **Lifetime Unlimited** members.\n` +
      `_(Free-trial users can still use their ${FREE_CLAIMS_LIMIT} free single claim via 🚀 Submit Claim.)_\n\n` +
      `Complete the secure ₦${PRICE_NGN} payment below to unlock **Bulk Claim** & **Lifetime Unlimited Claims**:`
    : `🔒 *₦${PRICE_NGN} One-Time Unlock Required*\n\n` +
      `You have used your ${FREE_CLAIMS_LIMIT} free trial claim(s).\n` +
      `To unlock **Lifetime Unlimited Claims** (including **Bulk Claim up to 10**) across all Gotouchi drops, complete the secure ₦${PRICE_NGN} payment below:`;

  if (paystackRes.error) {
    text += `\n\n⚠️ *Paystack Initialization Notice:* \`${paystackRes.error}\``;
  }

  const kb = new InlineKeyboard();
  if (checkoutUrl) {
    kb.url(`💳 Pay ₦${PRICE_NGN} via Paystack`, checkoutUrl).row();
    if (paystackRes.reference) {
      kb.text('✅ I Have Paid (Verify)', `vpay_${paystackRes.reference}`).row();
    }
  }

  kb.text('« Back to Main Menu', 'cmd_main');

  if (ctx.callbackQuery) {
    await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
  } else {
    await ctx.reply(text, { parse_mode: 'Markdown', reply_markup: kb });
  }
}

bot.callbackQuery(/^vpay_(.+)$/, async (ctx) => {
  const ref = ctx.match[1];
  if (!ctx.from) return;
  const userId = ctx.from.id;

  const verified = await verifyPaystackTransaction(ref);
  if (verified.success) {
    dbService.markUserPaid(userId, ref);
    await ctx.answerCallbackQuery({ text: 'Payment verified successfully! Unlimited access unlocked.', show_alert: true });
    await ctx
      .editMessageText(
        `🌟 *Payment Successful!* 🌸\n\n` +
          `Your ₦${PRICE_NGN} transaction has been verified. You now have **Lifetime Unlimited Access** (including **Bulk Claim up to 10**) to Gotouchi Claim Bot!\n\n` +
          `Click below to start submitting claims:`,
        { parse_mode: 'Markdown', reply_markup: getMainKeyboard(userId) }
      )
      .catch(() => {});
  } else {
    await ctx.answerCallbackQuery({ text: `Verification failed: ${verified.error || 'Not confirmed yet'}`, show_alert: true });
  }
});

// Wallet Selection & Input Handlers
bot.callbackQuery(/^sel_wallet_(\d+)$/, async (ctx) => {
  const walletId = parseInt(ctx.match[1], 10);
  if (!ctx.from) return;
  const userId = ctx.from.id;

  const saved = dbService.getWallets(userId);
  const found = saved.find((w) => w.id === walletId);
  if (!found) {
    await ctx.answerCallbackQuery({ text: 'Wallet not found.', show_alert: true });
    return;
  }

  ctx.session.tempWallet = found.address;
  ctx.session.tempEmail = found.email;
  await ctx.answerCallbackQuery();
  await proceedToFoodSelection(ctx);
});

// Other bot callbacks & message handling
bot.callbackQuery('cmd_wallets', async (ctx) => {
  if (!ctx.from) return;
  await ctx.answerCallbackQuery().catch(() => {});
  const userId = ctx.from.id;
  const saved = dbService.getWallets(userId);

  let text = `👛 *Your Saved Wallets (${saved.length}):*\n\n`;
  if (saved.length === 0) {
    text += `_No wallets saved yet. When submitting a claim, you can save your wallet for quick access._`;
  } else {
    for (const w of saved) {
      text += `• \`${w.address}\`\n  Email: \`${w.email}\`` + (w.label ? ` | Label: *${w.label}*` : ``) + `\n\n`;
    }
  }

  const kb = new InlineKeyboard().text('« Main Menu', 'cmd_main');
  await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
});

bot.callbackQuery('cmd_history', async (ctx) => {
  if (!ctx.from) return;
  await ctx.answerCallbackQuery().catch(() => {});
  const userId = ctx.from.id;
  const claims = dbService.getClaims(userId, 10);

  let text = `📊 *Your Recent Claim History (${claims.length}):*\n\n`;
  if (claims.length === 0) {
    text += `_No claims submitted yet._`;
  } else {
    for (const c of claims as Array<{ agent_id: string; wallet: string; status: string; created_at: string }>) {
      const date = new Date(c.created_at).toLocaleString();
      const statusIcon = c.status.includes('200') ? '✅' : '❌';
      text += `${statusIcon} *Agent:* \`${c.agent_id}\`\n  Wallet: \`${c.wallet.substring(0, 6)}...${c.wallet.substring(38)}\`\n  Status: \`${c.status}\` | _${date}_\n\n`;
    }
  }

  const kb = new InlineKeyboard().text('« Main Menu', 'cmd_main');
  await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
});

bot.callbackQuery('cmd_help', async (ctx) => {
  if (!ctx.from) return;
  await ctx.answerCallbackQuery();
  const text =
    `ℹ️ *Gotouchi Claim Bot - Help & FAQ*\n\n` +
    `1. *What is Gotouchi?* Automated regional telemetry and reward claim agent for Base ecosystem drops.\n` +
    `2. *Free Trial:* Each user gets ${FREE_CLAIMS_LIMIT} free single claim(s). Further claims and **Bulk Claim (Up to 10)** require the ₦${PRICE_NGN} one-time unlock via Paystack.\n` +
    `3. *Distribution Schedule:* Rewards are queued for automatic distribution every Friday (First payout: *Friday, December 11, 2026*).`;

  const kb = new InlineKeyboard()
    .text('🩺 Endpoint Health', 'btn_health')
    .row()
    .text('« Main Menu', 'cmd_main');
  await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
});

bot.callbackQuery('btn_health', async (ctx) => {
  if (!ctx.from) return;
  await ctx.answerCallbackQuery({ text: 'Checking endpoint & proxy health...' });

  await ctx
    .editMessageText(
      `🩺 *Endpoint & Proxy Health Check*\n\n` +
        `⏳ Testing sink endpoint & querying Philippines sticky proxy exit-IP in parallel...`,
      { parse_mode: 'Markdown' }
    )
    .catch(() => {});

  const [endpointHealth, proxyInfo] = await Promise.all([checkEndpointHealth(), checkProxyExitIp()]);

  const endpointStatus = endpointHealth.healthy
    ? `✅ Healthy (${endpointHealth.status || 200}) · ${endpointHealth.latencyMs || 0}ms`
    : `❌ Unhealthy (${endpointHealth.error || 'Connection Failed'})`;

  let proxyStatusText = '⚪ Direct Railway IP (`PROXY_URL` not set)';
  if (proxyInfo.enabled) {
    if (proxyInfo.ok) {
      proxyStatusText = `✅ Philippines (PH) · ${proxyInfo.ip} (${proxyInfo.isp || 'Sticky Proxy'}) · ${proxyInfo.latencyMs}ms`;
    } else {
      proxyStatusText = `❌ Proxy Error: ${proxyInfo.error || 'Failed'} (${proxyInfo.latencyMs}ms)`;
    }
  }

  const text =
    `🩺 *Gotouchi System Diagnostics*\n\n` +
    `🌐 *Sink Endpoint:* ${endpointStatus}\n` +
    `🛡 *Sticky Proxy Routing:* ${proxyStatusText}\n\n` +
    `Tap **🔄 Re-test** to verify live Philippines proxy IP rotation and endpoint reachability.`;

  const kb = new InlineKeyboard()
    .text('🔄 Re-test', 'btn_health')
    .row()
    .text('« Main Menu', 'cmd_main');

  await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
});

// Food selection flow
async function proceedToFoodSelection(ctx: MyContext) {
  ctx.session.step = 'awaiting_email';
  const r1 = ROUND_1_CHOICES[0];
  const r2 = ROUND_1_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `food1_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `food1_${r2.id}`);

  await ctx
    .editMessageText(
      `🍜 *Step 2/5: Food & Regional Telemetry (Round 1)*\n\n` +
        `Select your regional culinary preference for telemetry logging:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
}

bot.callbackQuery(/^food1_(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery().catch(() => {});
  const foodId = ctx.match![1];
  ctx.session.tempFood1 = foodId;

  const r1 = ROUND_2_CHOICES[0];
  const r2 = ROUND_2_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `food2_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `food2_${r2.id}`);

  await ctx
    .editMessageText(
      `🍜 *Step 2/5: Food & Regional Telemetry (Round 2)*\n\n` +
        `Select your second culinary preference:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^food2_(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery().catch(() => {});
  const foodId = ctx.match![1];
  ctx.session.tempFood2 = foodId;

  const r1 = ROUND_3_CHOICES[0];
  const r2 = ROUND_3_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `food3_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `food3_${r2.id}`);

  await ctx
    .editMessageText(
      `🍜 *Step 2/5: Food & Regional Telemetry (Round 3)*\n\n` +
        `Select your final culinary preference:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^food3_(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery().catch(() => {});
  const foodId = ctx.match![1];
  ctx.session.tempFood3 = foodId;

  const kb = new InlineKeyboard()
    .text('🎓 Student', 'prof_Student')
    .text('💼 Working', 'prof_Working')
    .row()
    .text('✨ Something else', 'prof_Something else');

  await ctx
    .editMessageText(
      `🕵️‍♂️ *Step 3/5: Which fits you?*\n\n` +
        `Choose your profile option:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    )
    .catch(() => {});
});

bot.callbackQuery(/^prof_(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery().catch(() => {});
  const profRole = ctx.match![1];
  ctx.session.tempProfile = profRole;

  if (ctx.session.tempEmail) {
    await executeFinalClaim(ctx);
  } else {
    ctx.session.step = 'awaiting_email';
    const kb = new InlineKeyboard().text('« Cancel', 'cmd_main');
    await ctx
      .editMessageText(
        `📧 *Step 4/5: Notification Email*\n\n` +
          `Please send your notification email address for claim telemetry and distribution updates:`,
        { parse_mode: 'Markdown', reply_markup: kb }
      )
      .catch(() => {});
  }
});

async function executeFinalClaim(ctx: MyContext) {
  const userId = ctx.from?.id;
  if (!userId) return;

  const wallet = ctx.session.tempWallet || '';
  const email = ctx.session.tempEmail || 'user@gotouchi.base';
  const food1 = ctx.session.tempFood1 || 'hakata-ramen';
  const food2 = ctx.session.tempFood2 || 'gyutan';
  const food3 = ctx.session.tempFood3 || 'matcha-parfait';
  const profile = ctx.session.tempProfile || 'Student';

  const agentId = generateAgentId();
  ctx.session.claimAgentId = agentId;

  await ctx
    .editMessageText(
      `🚀 *Step 5/5: Transmitting Telemetry & Executing Claim...*\n\n` +
        `⏳ Connecting to Gotouchi sink endpoint...\n` +
        `🥢 Selected Foods: \`${food1}\`, \`${food2}\`, \`${food3}\`\n` +
        `👑 Profile: \`${profile}\`\n` +
        `🏷 Agent ID: \`${agentId}\``,
      { parse_mode: 'Markdown' }
    )
    .catch(() => {});

  const claimRes = await submitClaim(wallet, email);

  if (!isAdmin(userId)) {
    const { user } = dbService.canUserClaim(userId, FREE_CLAIMS_LIMIT, ctx.from?.username);
    if (user.is_paid === 0) {
      dbService.incrementFreeClaim(userId);
    }
  }

  dbService.logClaim({
    telegramId: userId,
    agentId,
    wallet,
    email,
    status: String(claimRes.status || (claimRes.success ? 200 : 500)),
    responseBody: JSON.stringify(claimRes.data || {}),
    errorMessage: claimRes.error
  });

  const successStatus = claimRes.success ? '200 OK' : '500 ERROR';
  const receiptText =
    `🌸 *Gotouchi Claim Receipt* 🌸\n\n` +
    `✅ *Status:* \`${successStatus}\`\n` +
    `🥢 *Selected Foods:* \`${food1}\`, \`${food2}\`, \`${food3}\`\n` +
    `👑 *Profile Role:* \`${profile}\`\n` +
    `🏷 *Agent ID:* \`${agentId}\`\n` +
    `👛 *Base Wallet:* \`${wallet}\`\n` +
    `📧 *Email:* \`${email}\`\n\n` +
    `🛡 *Distribution Reassurance:* Your Base USDC wallet is successfully queued for Friday distribution. (First Payout: **Friday, December 11, 2026**). No further action is required!`;

  const kb = getMainKeyboard(userId);
  await ctx.editMessageText(receiptText, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
  ctx.session = {};
}

// Helper to deliver a single broadcast message safely (HTML-escaped text or copied media, with 429 retry)
async function sendBroadcastMessage(
  targetId: number,
  sourceChatId: number,
  sourceMessageId: number,
  rawText?: string
): Promise<{ ok: boolean; error?: string }> {
  const attempt = async () => {
    if (rawText) {
      const htmlBody = `📢 <b>Announcement from Gotouchi Admin</b>\n\n${escapeHtml(rawText)}`;
      await bot.api.sendMessage(targetId, htmlBody, { parse_mode: 'HTML' });
    } else {
      await bot.api.copyMessage(targetId, sourceChatId, sourceMessageId);
    }
  };

  try {
    await attempt();
    return { ok: true };
  } catch (err: any) {
    // Handle Telegram flood control (429 Too Many Requests)
    const retryAfter = Number(err?.parameters?.retry_after || 0);
    if (retryAfter > 0) {
      await new Promise((resolve) => setTimeout(resolve, (retryAfter + 1) * 1000));
      try {
        await attempt();
        return { ok: true };
      } catch (retryErr: any) {
        return { ok: false, error: String(retryErr?.description || retryErr?.message || retryErr) };
      }
    }
    return { ok: false, error: String(err?.description || err?.message || err) };
  }
}

// Admin media broadcast support (if admin sends a photo/video/post while awaiting_broadcast)
bot.on('message', async (ctx, next) => {
  const userId = ctx.from?.id;
  if (
    userId &&
    isAdmin(userId) &&
    ctx.session.step === 'awaiting_broadcast' &&
    ctx.message &&
    !ctx.message.text &&
    ctx.chat
  ) {
    ctx.session.step = undefined;
    const allIds = dbService.getAllUserIds();
    let delivered = 0;
    let failed = 0;
    let firstError = '';

    const statusMsg = await ctx.reply(`📢 Broadcasting media message to ${allIds.length} users...`);

    for (const id of allIds) {
      const res = await sendBroadcastMessage(id, ctx.chat.id, ctx.message.message_id);
      if (res.ok) {
        delivered++;
      } else {
        failed++;
        if (!firstError && res.error) firstError = res.error;
      }
      await new Promise((resolve) => setTimeout(resolve, 45));
    }

    const summary =
      `📢 <b>Broadcast Completed</b>\n\n` +
      `✅ Delivered: ${delivered}\n` +
      `❌ Failed: ${failed}` +
      (delivered === 0 && failed > 0 && firstError ? `\n\n⚠️ <i>Reason:</i> <code>${escapeHtml(firstError)}</code>` : '');

    await ctx.api
      .editMessageText(ctx.chat.id, statusMsg.message_id, summary, {
        parse_mode: 'HTML',
        reply_markup: getMainKeyboard(userId)
      })
      .catch(() => {});
    return;
  }

  return next();
});

// Text message handler for steps
bot.on('message:text', async (ctx: MyContext) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  if (!ctx.message || !ctx.message.text) return;
  const text = ctx.message.text.trim();

  if (isAdmin(userId)) {
    if (ctx.session.step === 'awaiting_grant_id') {
      const targetId = parseInt(text, 10);
      if (isNaN(targetId)) {
        await ctx.reply('❌ Invalid Telegram ID format. Send a valid numeric ID.');
        return;
      }
      dbService.grantFreePass(targetId);
      ctx.session.step = undefined;
      await ctx.reply(`✅ Successfully granted lifetime unlimited access to user \`${targetId}\`.`, {
        parse_mode: 'Markdown',
        reply_markup: getMainKeyboard(userId)
      });
      try {
        await bot.api.sendMessage(
          targetId,
          '🎉 *Great News!* An administrator has granted you **Lifetime Unlimited Access** to Gotouchi Claim Bot! Use /start to begin.',
          { parse_mode: 'Markdown' }
        );
      } catch (e) {}
      return;
    }

    if (ctx.session.step === 'awaiting_revoke_id') {
      const targetId = parseInt(targetIdFromText(text), 10);
      if (isNaN(targetId)) {
        await ctx.reply('❌ Invalid Telegram ID format.');
        return;
      }
      dbService.revokeFreePass(targetId);
      ctx.session.step = undefined;
      await ctx.reply(`✅ Successfully revoked access for user \`${targetId}\`.`, {
        parse_mode: 'Markdown',
        reply_markup: getMainKeyboard(userId)
      });
      return;
    }

    if (ctx.session.step === 'awaiting_broadcast') {
      ctx.session.step = undefined;
      const allIds = dbService.getAllUserIds();
      let delivered = 0;
      let failed = 0;
      let firstError = '';

      const statusMsg = await ctx.reply(`📢 Broadcasting message to ${allIds.length} users...`);

      for (const id of allIds) {
        const res = await sendBroadcastMessage(id, ctx.chat!.id, ctx.message.message_id, text);
        if (res.ok) {
          delivered++;
        } else {
          failed++;
          if (!firstError && res.error) firstError = res.error;
        }
        await new Promise((resolve) => setTimeout(resolve, 45));
      }

      if (ctx.chat) {
        const summary =
          `📢 <b>Broadcast Completed</b>\n\n` +
          `✅ Delivered: ${delivered}\n` +
          `❌ Failed: ${failed}` +
          (delivered === 0 && failed > 0 && firstError ? `\n\n⚠️ <i>Reason:</i> <code>${escapeHtml(firstError)}</code>` : '');

        await ctx.api.editMessageText(ctx.chat.id, statusMsg.message_id, summary, {
          parse_mode: 'HTML',
          reply_markup: getMainKeyboard(userId)
        });
      }
      return;
    }
  }

  if (ctx.session.step === 'bulk_pairs') {
    const { allowed: bulkAllowed, user: bulkUser } = hasBulkAccess(userId, ctx.from?.username);
    if (!bulkAllowed) {
      ctx.session = {};
      await showPaywallScreen(ctx, bulkUser, true);
      return;
    }

    const rawLines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (rawLines.length === 0) {
      await ctx.reply(
        '❌ No entries detected. Please send 1 to 10 lines containing wallet and email separated by comma or space:',
        { parse_mode: 'Markdown' }
      );
      return;
    }

    if (rawLines.length > 10) {
      await ctx.reply(`❌ Too many entries (${rawLines.length}). Please send at most 10 lines at a time:`, {
        parse_mode: 'Markdown'
      });
      return;
    }

    const parsedEntries: Array<{ wallet: string; email: string }> = [];
    const seenWallets = new Set<string>();
    const seenEmails = new Set<string>();

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const parts = line.split(/[\s,]+/).filter(Boolean);
      if (parts.length < 2) {
        await ctx.reply(
          `❌ Line ${i + 1} format error: \`${line}\`\nEach line must contain a wallet and email separated by comma or space. Please re-send the batch:`,
          { parse_mode: 'Markdown' }
        );
        return;
      }

      const wallet = parts[0];
      const email = parts[parts.length - 1];

      if (!WALLET_REGEX.test(wallet)) {
        await ctx.reply(
          `❌ Line ${i + 1} invalid Base EVM wallet: \`${wallet}\`. Must start with \`0x\` followed by 40 hex characters. Please re-send the batch:`,
          { parse_mode: 'Markdown' }
        );
        return;
      }

      if (!EMAIL_REGEX.test(email)) {
        await ctx.reply(`❌ Line ${i + 1} invalid email: \`${email}\`. Please re-send the batch:`, {
          parse_mode: 'Markdown'
        });
        return;
      }

      const lowerWallet = wallet.toLowerCase();
      const lowerEmail = email.toLowerCase();

      if (seenWallets.has(lowerWallet)) {
        await ctx.reply(`❌ Line ${i + 1} duplicate wallet address: \`${wallet}\`. Please re-send the batch:`, {
          parse_mode: 'Markdown'
        });
        return;
      }

      if (seenEmails.has(lowerEmail)) {
        await ctx.reply(`❌ Line ${i + 1} duplicate email: \`${email}\`. Please re-send the batch:`, {
          parse_mode: 'Markdown'
        });
        return;
      }

      seenWallets.add(lowerWallet);
      seenEmails.add(lowerEmail);
      parsedEntries.push({ wallet, email });
    }

    ctx.session.step = undefined;

    const progressMsg = await ctx.reply(
      `⏳ *Processing ${parsedEntries.length} bulk claims via Philippines residential proxies...*\n` +
        `_Executing with concurrency limit of 3 workers._`,
      { parse_mode: 'Markdown' }
    );

    const food1Id = ctx.session.tempFood1 || ROUND_1_CHOICES[0].id;
    const food2Id = ctx.session.tempFood2 || ROUND_2_CHOICES[0].id;
    const food3Id = ctx.session.tempFood3 || ROUND_3_CHOICES[0].id;
    const profileRole = ctx.session.tempProfile || 'Student';

    const food1Obj = ROUND_1_CHOICES.find((f) => f.id === food1Id) || ROUND_1_CHOICES[0];
    const food2Obj = ROUND_2_CHOICES.find((f) => f.id === food2Id) || ROUND_2_CHOICES[0];
    const food3Obj = ROUND_3_CHOICES.find((f) => f.id === food3Id) || ROUND_3_CHOICES[0];
    const foodsList = [food1Obj.name, food2Obj.name, food3Obj.name];

    const results: Array<{
      wallet: string;
      email: string;
      success: boolean;
      agentId: string;
      status?: number;
      error?: string;
    }> = [];

    const queue = [...parsedEntries];
    const workerCount = Math.min(3, queue.length);

    const workers = Array.from({ length: workerCount }, async () => {
      while (queue.length > 0) {
        const entry = queue.shift();
        if (!entry) break;

        try {
          const claimRes = await submitClaim(entry.wallet, entry.email);

          dbService.logClaim({
            telegramId: userId,
            agentId: claimRes.agentId,
            wallet: entry.wallet,
            email: entry.email,
            status: String(claimRes.status || (claimRes.success ? 200 : 500)),
            responseBody: JSON.stringify(claimRes.data || {}),
            errorMessage: claimRes.error
          });

          results.push({
            wallet: entry.wallet,
            email: entry.email,
            success: claimRes.success,
            agentId: claimRes.agentId,
            status: claimRes.status || (claimRes.success ? 200 : 500),
            error: claimRes.error
          });
        } catch (err: any) {
          results.push({
            wallet: entry.wallet,
            email: entry.email,
            success: false,
            agentId: generateAgentId(),
            status: 500,
            error: err.message
          });
        }
      }
    });

    await Promise.all(workers);

    const successCount = results.filter((r) => r.success).length;
    const totalCount = results.length;

    let receiptLines =
      `🌸 *Gotouchi Bulk Claim Receipt* 🌸\n\n` +
      `✅ *Success Rate:* \`${successCount} / ${totalCount} Succeeded\`\n` +
      `🥢 *Shared Foods:* \`${foodsList.join(', ')}\`\n` +
      `👑 *Profile Role:* \`${profileRole}\`\n\n` +
      `📋 *Per-Wallet Breakdown:*\n`;

    for (const r of results) {
      const shortAddr = `${r.wallet.substring(0, 6)}...${r.wallet.substring(r.wallet.length - 4)}`;
      const statusStr = r.success ? '✅ 200 OK' : `❌ ${r.error || `HTTP ${r.status}`}`;
      receiptLines += `• \`${shortAddr}\` (${r.email})\n  Agent: \`${r.agentId}\` | ${statusStr}\n`;
    }

    receiptLines += `\n🛡 *Distribution Reassurance:* All successful Base USDC wallets are successfully queued for Friday distribution. (First Payout: **Friday, December 11, 2026**). No further action is required!`;

    const kb = getMainKeyboard(userId);
    try {
      await ctx.api.editMessageText(ctx.chat!.id, progressMsg.message_id, receiptLines, {
        parse_mode: 'Markdown',
        reply_markup: kb
      });
    } catch (err) {
      await ctx.reply(receiptLines, { parse_mode: 'Markdown', reply_markup: kb });
    }
    ctx.session = {};
    return;
  }

  if (ctx.session.step === 'awaiting_wallet') {
    if (!WALLET_REGEX.test(text)) {
      await ctx.reply(
        '❌ Invalid Base EVM wallet address format. Must start with `0x` followed by 40 hex characters. Please try again:',
        { parse_mode: 'Markdown' }
      );
      return;
    }

    ctx.session.tempWallet = text;
    ctx.session.step = 'awaiting_email';
    await ctx.reply(
      `📧 *Step 1.2/5: Notification Email*\n\n` +
        `Please send your email address for telemetry logging and reward updates:`,
      { parse_mode: 'Markdown' }
    );
    return;
  }

  if (ctx.session.step === 'awaiting_email') {
    if (!EMAIL_REGEX.test(text)) {
      await ctx.reply('❌ Invalid email format. Please send a valid email address:', { parse_mode: 'Markdown' });
      return;
    }

    ctx.session.tempEmail = text;

    if (ctx.session.tempWallet) {
      try {
        dbService.addWallet(userId, ctx.session.tempWallet, text, 'Default Wallet');
      } catch (e) {}
    }

    await proceedToFoodSelectionFromMessage(ctx);
    return;
  }
});

function targetIdFromText(text: string): string {
  return text.replace(/[^0-9]/g, '');
}

async function proceedToFoodSelectionFromMessage(ctx: MyContext) {
  const r1 = ROUND_1_CHOICES[0];
  const r2 = ROUND_1_CHOICES[1];

  const kb = new InlineKeyboard()
    .text(`🥢 ${r1.name} (${r1.place})`, `food1_${r1.id}`)
    .text(`🥢 ${r2.name} (${r2.place})`, `food1_${r2.id}`);

  await ctx.reply(
    `🍜 *Step 2/5: Food & Regional Telemetry (Round 1)*\n\n` +
      `Select your regional culinary preference:`,
    { parse_mode: 'Markdown', reply_markup: kb }
  );
}

bot.catch((err) => {
  console.error('Bot error:', err);
});

run(bot);
console.log('Gotouchi Claim Bot started successfully with @grammyjs/runner concurrency, Force-Join Gate, Admin Panel & Paywall.');
