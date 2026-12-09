import { Bot, Context, InlineKeyboard, session, SessionFlavor } from 'grammy';
import dotenv from 'dotenv';
import { dbService, SavedWallet } from '../db/database';
import { submitClaim, checkEndpointHealth, generateAgentId, ROUND_1_CHOICES, selectRandomFoodPair } from '../services/claimClient';

dotenv.config();

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error('ERROR: BOT_TOKEN is not set in .env');
  process.exit(1);
}

interface SessionData {
  step?: 'awaiting_wallet' | 'awaiting_email' | 'awaiting_bulk' | 'awaiting_label_wallet' | 'awaiting_label_email';
  tempWallet?: string;
  tempEmail?: string;
  tempFood?: string;
}

type MyContext = Context & SessionFlavor<SessionData>;

const bot = new Bot<MyContext>(token);

bot.use(session({
  initial(): SessionData {
    return {};
  }
}));

// Validators
const WALLET_REGEX = /^0x[0-9a-fA-F]{40}$/;
const EMAIL_REGEX = /^[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;

// Main Menu Keyboard
function getMainMenuKeyboard() {
  return new InlineKeyboard()
    .text('🚀 Submit Claim', 'btn_submit')
    .text('📦 Bulk Submit', 'btn_bulk').row()
    .text('💾 Saved Wallets', 'btn_wallets')
    .text('📋 My Claim Logs', 'btn_logs').row()
    .text('🩺 Endpoint Health', 'btn_health');
}

bot.command('start', async (ctx) => {
  ctx.session = {};
  await ctx.reply(
    `👋 *Welcome to Gotouchi Claim Bot*\n\n` +
    `Automated Base USDC claim submission agent for Gotouchi Agent (gotouchi-agent.jp).\n` +
    `Select an option below:`,
    {
      parse_mode: 'Markdown',
      reply_markup: getMainMenuKeyboard()
    }
  );
});

bot.callbackQuery('btn_menu', async (ctx) => {
  ctx.session = {};
  await ctx.editMessageText(
    `👋 *Gotouchi Claim Bot Main Menu*\nSelect an option below:`,
    {
      parse_mode: 'Markdown',
      reply_markup: getMainMenuKeyboard()
    }
  );
});

// Single Claim Flow
bot.callbackQuery('btn_submit', async (ctx) => {
  ctx.session.step = 'awaiting_wallet';
  const kb = new InlineKeyboard().text('« Cancel', 'btn_menu');
  await ctx.editMessageText(
    `🚀 *Single Claim Submission*\n\n` +
    `Please enter your **Base USDC wallet address** (starts with \`0x\`, 42 characters):`,
    { parse_mode: 'Markdown', reply_markup: kb }
  );
});

// Saved Wallets Menu
bot.callbackQuery('btn_wallets', async (ctx) => {
  const wallets = dbService.getWallets(ctx.from!.id);
  let text = `💾 *Saved Wallets & Emails*\n\n`;
  const kb = new InlineKeyboard();

  if (wallets.length === 0) {
    text += `No saved wallets found.`;
  } else {
    wallets.forEach((w, idx) => {
      text += `${idx + 1}. *${w.label || 'Default'}*\n` +
              `   ` + `\`${w.address}\`\n` +
              `   ` + `📧 \`${w.email}\`\n\n`;
      kb.text(`🚀 Claim #${idx + 1}`, `claim_saved_${w.id}`).row();
    });
  }
  kb.text('➕ Add New', 'btn_add_wallet').text('« Back to Menu', 'btn_menu');

  await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb });
});

bot.callbackQuery('btn_add_wallet', async (ctx) => {
  ctx.session.step = 'awaiting_label_wallet';
  const kb = new InlineKeyboard().text('« Cancel', 'btn_wallets');
  await ctx.editMessageText(
    `💾 *Add Saved Wallet*\n\nEnter your **Base USDC wallet address** (\`0x...\`):`,
    { parse_mode: 'Markdown', reply_markup: kb }
  );
});

// Claim from saved wallet
bot.callbackQuery(/^claim_saved_(\d+)$/, async (ctx) => {
  const walletId = parseInt(ctx.match[1]);
  const wallets = dbService.getWallets(ctx.from!.id);
  const target = wallets.find(w => w.id === walletId);

  if (!target) {
    await ctx.answerCallbackQuery({ text: 'Wallet not found.' });
    return;
  }

  await ctx.editMessageText(`🚀 Submitting claim for \`${target.address}\`...`, { parse_mode: 'Markdown' });

  const result = await submitClaim(target.address, target.email);

  dbService.logClaim({
    telegramId: ctx.from!.id,
    agentId: result.agentId,
    wallet: target.address,
    email: target.email,
    status: result.success ? 'SUCCESS' : 'FAILED',
    responseBody: JSON.stringify(result.data),
    errorMessage: result.error
  });

  const kb = new InlineKeyboard().text('« Back to Wallets', 'btn_wallets').text('🏠 Main Menu', 'btn_menu');

  if (result.success) {
    await ctx.editMessageText(
      `✅ *Claim Submitted Successfully!*\n\n` +
      `• *Agent ID:* \`${result.agentId}\`\n` +
      `• *Wallet:* \`${target.address}\`\n` +
      `• *Email:* \`${target.email}\`\n` +
      `• *Response:* \`${JSON.stringify(result.data)}\``,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  } else {
    await ctx.editMessageText(
      `❌ *Claim Submission Failed*\n\n` +
      `• *Agent ID:* \`${result.agentId}\`\n` +
      `• *Error:* \`${result.error}\`\n` +
      `• *Details:* \`${JSON.stringify(result.data || {})}\``,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  }
});

// Bulk Submit Menu
bot.callbackQuery('btn_bulk', async (ctx) => {
  ctx.session.step = 'awaiting_bulk';
  const kb = new InlineKeyboard().text('« Cancel', 'btn_menu');
  await ctx.editMessageText(
    `📦 *Bulk Submit (Multi-Wallet)*\n\n` +
    `Send a message with multiple lines in the format:\n` +
    `\`0xWalletAddress1,email1@example.com\`\n` +
    `\`0xWalletAddress2,email2@example.com\`\n\n` +
    `Paste your lines below:`,
    { parse_mode: 'Markdown', reply_markup: kb }
  );
});

// Logs
bot.callbackQuery('btn_logs', async (ctx) => {
  const claims = dbService.getClaims(ctx.from!.id, 10);
  let text = `📋 *Recent Claim Logs (Last 10)*\n\n`;

  if (claims.length === 0) {
    text += `No claim history found.`;
  } else {
    claims.forEach((item, idx) => {
      const c = item as any;
      const icon = c.status === 'SUCCESS' ? '✅' : '❌';
      text += `${idx + 1}. ${icon} [\`${c.agent_id}\`]\n` +
              `   ` + `\`${c.wallet.substring(0, 8)}...\` | \`${c.email}\`\n` +
              `   ` + `🕒 ${c.created_at}\n\n`;
    });
  }
  const kb = new InlineKeyboard().text('« Back to Menu', 'btn_menu');
  await ctx.editMessageText(text, { parse_mode: 'Markdown', reply_markup: kb });
});

// Health check
bot.callbackQuery('btn_health', async (ctx) => {
  await ctx.editMessageText(`🩺 Checking endpoint health...`, { parse_mode: 'Markdown' });
  const health = await checkEndpointHealth();
  const kb = new InlineKeyboard().text('« Back to Menu', 'btn_menu');

  if (health.healthy) {
    await ctx.editMessageText(
      `✅ *Endpoint is Healthy*\n\n` +
      `• *Status:* \`${health.status}\`\n` +
      `• *Latency:* \`${health.latencyMs}ms\`\n` +
      `• *Target:* Google Apps Script Web App`,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  } else {
    await ctx.editMessageText(
      `❌ *Endpoint Check Failed*\n\n` +
      `• *Error:* \`${health.error || 'Unhealthy status'}\``,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  }
});

// Text message handler for conversational steps
bot.on('message:text', async (ctx) => {
  const text = ctx.message.text.trim();
  const step = ctx.session.step;

  if (!step) {
    // If no active step, ignore or prompt
    return;
  }

  if (step === 'awaiting_wallet') {
    if (!WALLET_REGEX.test(text)) {
      await ctx.reply(`❌ Invalid Base USDC wallet address format. Please enter a valid 42-character address starting with \`0x\`:`, { parse_mode: 'Markdown' });
      return;
    }
    ctx.session.tempWallet = text;
    ctx.session.tempFood = selectRandomFoodPair(ROUND_1_CHOICES).name;
    ctx.session.step = 'awaiting_email';
    const kb = new InlineKeyboard().text('« Cancel', 'btn_menu');
    await ctx.reply(`✅ Wallet saved.\n\n• *Step 1 Selected Food:* \`${ctx.session.tempFood}\`\n\nNow enter your **sign-up email address**:`, { parse_mode: 'Markdown', reply_markup: kb });
    return;
  }

  if (step === 'awaiting_email') {
    if (!EMAIL_REGEX.test(text)) {
      await ctx.reply(`❌ Invalid email format. Please enter a valid email address:`, { parse_mode: 'Markdown' });
      return;
    }
    const wallet = ctx.session.tempWallet!;
    const email = text;
    const selectedFood = ctx.session.tempFood || selectRandomFoodPair(ROUND_1_CHOICES);
    ctx.session = {};

    const waitMsg = await ctx.reply(`🚀 Submitting claim to Google Apps Script...`, { parse_mode: 'Markdown' });

    const result = await submitClaim(wallet, email);

    dbService.logClaim({
      telegramId: ctx.from!.id,
      agentId: result.agentId,
      wallet,
      email,
      status: result.success ? 'SUCCESS' : 'FAILED',
      responseBody: JSON.stringify(result.data),
      errorMessage: result.error
    });

    // Store short mapping in memory or db if needed for quick save
    const quickId = Math.random().toString(36).substring(2, 10);
    // We can store temporary quick save map or use a simple regex / table
    // For robust callback data under 64 bytes, let's use a short callback like `sw_${quickId}` and store wallet/email in a map or db table
    dbService.saveTempQuickSave(quickId, ctx.from!.id, wallet, email);

    const kb = new InlineKeyboard()
      .text('💾 Save to My Wallets', `save_${quickId}`).row()
      .text('🏠 Main Menu', 'btn_menu');

    const responseMsg = result.success
      ? `✅ *Claim Submitted Successfully!*\n\n` +
        `• *Selected Food:* \`${result.foods[0]}\`\n` +
        `• *Agent ID:* \`${result.agentId}\`\n` +
        `• *Wallet:* \`${wallet}\`\n` +
        `• *Email:* \`${email}\`\n` +
        `• *Response:* \`{"ok":true}\``
      : `❌ *Claim Submission Failed*\n\n` +
        `• *Selected Food:* \`${result.foods[0]}\`\n` +
        `• *Agent ID:* \`${result.agentId}\`\n` +
        `• *Error:* \`${result.error}\`\n` +
        `• *Details:* \`${JSON.stringify(result.data || {})}\``;

    try {
      await ctx.api.editMessageText(
        ctx.chat.id,
        waitMsg.message_id,
        responseMsg,
        { parse_mode: 'Markdown', reply_markup: kb }
      );
    } catch (err) {
      console.error('Failed to edit message with markup, falling back to reply:', err);
      await ctx.reply(responseMsg, { parse_mode: 'Markdown', reply_markup: kb });
    }
    return;
  }

  if (step === 'awaiting_label_wallet') {
    if (!WALLET_REGEX.test(text)) {
      await ctx.reply(`❌ Invalid wallet address. Please enter a valid \`0x...\` address:`, { parse_mode: 'Markdown' });
      return;
    }
    ctx.session.tempWallet = text;
    ctx.session.step = 'awaiting_label_email';
    await ctx.reply(`✅ Wallet saved. Now enter your **email address**:`, { parse_mode: 'Markdown' });
    return;
  }

  if (step === 'awaiting_label_email') {
    if (!EMAIL_REGEX.test(text)) {
      await ctx.reply(`❌ Invalid email. Please enter a valid email address:`, { parse_mode: 'Markdown' });
      return;
    }
    const wallet = ctx.session.tempWallet!;
    const email = text;
    ctx.session = {};

    dbService.addWallet(ctx.from!.id, wallet, email, 'Saved Wallet');
    const kb = new InlineKeyboard().text('💾 View Saved Wallets', 'btn_wallets').text('🏠 Main Menu', 'btn_menu');
    await ctx.reply(`✅ Wallet and email successfully saved to your profile!`, { parse_mode: 'Markdown', reply_markup: kb });
    return;
  }

  if (step === 'awaiting_bulk') {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      await ctx.reply(`❌ No lines detected. Please send lines in format: \`wallet,email\``, { parse_mode: 'Markdown' });
      return;
    }

    ctx.session = {};
    const statusMsg = await ctx.reply(`📦 Processing ${lines.length} claims in bulk...`, { parse_mode: 'Markdown' });

    let successCount = 0;
    let failCount = 0;
    const resultsSummary: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(',').map(p => p.trim());
      if (parts.length < 2) {
        failCount++;
        continue;
      }
      const [wallet, email] = parts;
      if (!WALLET_REGEX.test(wallet) || !EMAIL_REGEX.test(email)) {
        failCount++;
        continue;
      }

      const res = await submitClaim(wallet, email);
      dbService.logClaim({
        telegramId: ctx.from!.id,
        agentId: res.agentId,
        wallet,
        email,
        status: res.success ? 'SUCCESS' : 'FAILED',
        responseBody: JSON.stringify(res.data),
        errorMessage: res.error
      });

      if (res.success) {
        successCount++;
        resultsSummary.push(`✅ ${res.agentId}: ${wallet.substring(0, 6)}...`);
      } else {
        failCount++;
        resultsSummary.push(`❌ ${res.agentId}: ${res.error}`);
      }

      // Throttle slightly between requests to avoid rate limiting
      await new Promise(r => setTimeout(r, 800));
    }

    const kb = new InlineKeyboard().text('🏠 Main Menu', 'btn_menu');
    await ctx.api.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      `📦 *Bulk Submit Completed*\n\n` +
      `• *Total Processed:* ${lines.length}\n` +
      `• *Successful:* ${successCount}\n` +
      `• *Failed:* ${failCount}\n\n` +
      `*Summary Samples:*\n${resultsSummary.slice(0, 5).join('\n')}`,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
    return;
  }
});

// Quick Save Wallet callback
bot.callbackQuery(/^save_([a-z0-9]+)$/, async (ctx) => {
  const quickId = ctx.match[1];
  const saved = dbService.getTempQuickSave(quickId);
  if (!saved) {
    await ctx.answerCallbackQuery({ text: 'Session expired or invalid.' });
    return;
  }
  dbService.addWallet(ctx.from!.id, saved.wallet, saved.email, 'Quick Saved');
  await ctx.answerCallbackQuery({ text: 'Wallet saved successfully!' });
  const kb = new InlineKeyboard().text('💾 View Saved Wallets', 'btn_wallets').text('🏠 Main Menu', 'btn_menu');
  
  const successText = `💾 Wallet and email saved to your profile!`;
  try {
    await ctx.editMessageText(successText, { parse_mode: 'Markdown', reply_markup: kb });
  } catch (err) {
    await ctx.reply(successText, { parse_mode: 'Markdown', reply_markup: kb });
  }
});

bot.catch((err) => {
  console.error('Bot error:', err);
});

bot.start();
console.log('Gotouchi Claim Bot started successfully.');
