import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

const DB_PATH = process.env.DB_PATH || (fs.existsSync('/data') ? '/data/gotouchi.db' : './data/gotouchi.db');
fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS wallets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER NOT NULL,
    address TEXT NOT NULL,
    email TEXT NOT NULL,
    label TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER NOT NULL,
    agent_id TEXT NOT NULL,
    wallet TEXT NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL,
    response_body TEXT,
    error_message TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS users (
    telegram_id INTEGER PRIMARY KEY,
    username TEXT,
    is_paid INTEGER DEFAULT 0,
    free_claims_used INTEGER DEFAULT 0,
    paystack_ref TEXT,
    paid_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS temp_quick_saves (
    quick_id TEXT PRIMARY KEY,
    telegram_id INTEGER NOT NULL,
    wallet TEXT NOT NULL,
    email TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Auto-migrate schema if needed
const __expectedSchemas: Record<string, Array<{ name: string; type: string }>> = {
  "wallets": [
    { name: "id", type: "INTEGER DEFAULT 0" },
    { name: "telegram_id", type: "INTEGER DEFAULT 0" },
    { name: "address", type: "TEXT DEFAULT ''" },
    { name: "email", type: "TEXT DEFAULT ''" },
    { name: "label", type: "TEXT DEFAULT ''" },
    { name: "created_at", type: "TEXT DEFAULT ''" }
  ],
  "claims": [
    { name: "id", type: "INTEGER DEFAULT 0" },
    { name: "telegram_id", type: "INTEGER DEFAULT 0" },
    { name: "agent_id", type: "TEXT DEFAULT ''" },
    { name: "wallet", type: "TEXT DEFAULT ''" },
    { name: "email", type: "TEXT DEFAULT ''" },
    { name: "status", type: "TEXT DEFAULT ''" },
    { name: "response_body", type: "TEXT DEFAULT ''" },
    { name: "error_message", type: "TEXT DEFAULT ''" },
    { name: "created_at", type: "TEXT DEFAULT ''" }
  ],
  "users": [
    { name: "telegram_id", type: "INTEGER DEFAULT 0" },
    { name: "username", type: "TEXT DEFAULT ''" },
    { name: "is_paid", type: "INTEGER DEFAULT 0" },
    { name: "free_claims_used", type: "INTEGER DEFAULT 0" },
    { name: "paystack_ref", type: "TEXT DEFAULT ''" },
    { name: "paid_at", type: "TEXT DEFAULT ''" },
    { name: "created_at", type: "TEXT DEFAULT ''" }
  ],
  "settings": [
    { name: "key", type: "TEXT DEFAULT ''" },
    { name: "value", type: "TEXT DEFAULT ''" }
  ],
  "temp_quick_saves": [
    { name: "quick_id", type: "TEXT DEFAULT ''" },
    { name: "telegram_id", type: "INTEGER DEFAULT 0" },
    { name: "wallet", type: "TEXT DEFAULT ''" },
    { name: "email", type: "TEXT DEFAULT ''" },
    { name: "created_at", type: "TEXT DEFAULT ''" }
  ]
};

for (const [__tbl, __cols] of Object.entries(__expectedSchemas)) {
  try {
    const __existing = db.prepare(`PRAGMA table_info(${__tbl})`).all() as Array<{ name: string }>;
    if (__existing.length > 0) {
      const __existingNames = new Set(__existing.map((c) => c.name));
      for (const __col of __cols) {
        if (!__existingNames.has(__col.name)) {
          db.exec(`ALTER TABLE ${__tbl} ADD COLUMN ${__col.name} ${__col.type};`);
          console.log(`[DB MIGRATION] Added column ${__col.name} to ${__tbl}`);
        }
      }
    }
  } catch (__err) {
    console.warn(`[DB MIGRATION] Skipped ${__tbl}:`, __err);
  }
}

const stmtAddWallet = db.prepare(`
  INSERT INTO wallets (telegram_id, address, email, label) VALUES (?, ?, ?, ?)
`);
const stmtGetWallets = db.prepare(`SELECT * FROM wallets WHERE telegram_id = ? ORDER BY created_at DESC`);
const stmtDeleteWallet = db.prepare(`DELETE FROM wallets WHERE id = ? AND telegram_id = ?`);
const stmtLogClaim = db.prepare(`
  INSERT INTO claims (telegram_id, agent_id, wallet, email, status, response_body, error_message)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const stmtGetClaims = db.prepare(`SELECT * FROM claims WHERE telegram_id = ? ORDER BY created_at DESC LIMIT ?`);
const stmtSaveTempQuick = db.prepare(`
  INSERT OR REPLACE INTO temp_quick_saves (quick_id, telegram_id, wallet, email) VALUES (?, ?, ?, ?)
`);
const stmtGetTempQuick = db.prepare(`SELECT telegram_id, wallet, email FROM temp_quick_saves WHERE quick_id = ?`);
const stmtDeleteTempQuick = db.prepare(`DELETE FROM temp_quick_saves WHERE quick_id = ?`);
const stmtCleanupTempQuick = db.prepare(`DELETE FROM temp_quick_saves WHERE created_at < datetime('now', '-1 hour')`);

const stmtGetOrCreateUser = db.prepare(`
  INSERT INTO users (telegram_id, username, is_paid, free_claims_used)
  VALUES (?, ?, 0, 0)
  ON CONFLICT(telegram_id) DO UPDATE SET username = COALESCE(excluded.username, users.username)
`);
const stmtGetUser = db.prepare(`SELECT * FROM users WHERE telegram_id = ?`);
const stmtIncrementFreeClaim = db.prepare(`
  UPDATE users SET free_claims_used = free_claims_used + 1 WHERE telegram_id = ?
`);
const stmtMarkUserPaid = db.prepare(`
  UPDATE users SET is_paid = 1, paystack_ref = ?, paid_at = datetime('now') WHERE telegram_id = ?
`);
const stmtSetPaystackRef = db.prepare(`
  UPDATE users SET paystack_ref = ? WHERE telegram_id = ?
`);

const stmtGetSetting = db.prepare(`SELECT value FROM settings WHERE key = ?`);
const stmtSetSetting = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);

const stmtGetAllUserIds = db.prepare(`SELECT telegram_id FROM users`);
const stmtGetRecentUsers = db.prepare(`SELECT telegram_id, username, is_paid, free_claims_used, created_at FROM users ORDER BY created_at DESC LIMIT ?`);
const stmtGetTotalUsersCount = db.prepare(`SELECT COUNT(*) as cnt FROM users`);
const stmtGetPaidUsersCount = db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE is_paid = 1`);
const stmtGetFreeTrialUsersCount = db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE is_paid = 0 AND free_claims_used > 0`);
const stmtGetTotalClaimsCount = db.prepare(`SELECT COUNT(*) as cnt FROM claims`);
const stmtGetSuccessfulClaimsCount = db.prepare(`SELECT COUNT(*) as cnt FROM claims WHERE status = '200' OR status LIKE '%200%'`);

export interface SavedWallet {
  id: number;
  telegram_id: number;
  address: string;
  email: string;
  label: string | null;
  created_at: string;
}

export interface UserRecord {
  telegram_id: number;
  username: string | null;
  is_paid: number;
  free_claims_used: number;
  paystack_ref: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface DetailedStats {
  totalUsers: number;
  paidUsers: number;
  freeTrialUsers: number;
  totalClaims: number;
  successfulClaims: number;
  botPaused: boolean;
}

export const dbService = {
  addWallet(telegramId: number, address: string, email: string, label?: string): void {
    stmtAddWallet.run(telegramId, address, email, label || null);
  },

  getWallets(telegramId: number): SavedWallet[] {
    return stmtGetWallets.all(telegramId) as SavedWallet[];
  },

  deleteWallet(id: number, telegramId: number): void {
    stmtDeleteWallet.run(id, telegramId);
  },

  logClaim(data: {
    telegramId: number;
    agentId: string;
    wallet: string;
    email: string;
    status: string;
    responseBody?: string;
    errorMessage?: string;
  }): void {
    stmtLogClaim.run(
      data.telegramId,
      data.agentId,
      data.wallet,
      data.email,
      data.status,
      data.responseBody || null,
      data.errorMessage || null
    );
  },

  getClaims(telegramId: number, limit = 10) {
    return stmtGetClaims.all(telegramId, limit);
  },

  saveTempQuickSave(quickId: string, telegramId: number, wallet: string, email: string): void {
    stmtSaveTempQuick.run(quickId, telegramId, wallet, email);
  },

  getTempQuickSave(quickId: string): { telegram_id: number; wallet: string; email: string } | null {
    return stmtGetTempQuick.get(quickId) as { telegram_id: number; wallet: string; email: string } | null;
  },

  deleteTempQuickSave(quickId: string): void {
    stmtDeleteTempQuick.run(quickId);
  },

  cleanupTempQuickSaves(): void {
    stmtCleanupTempQuick.run();
  },

  getOrCreateUser(telegramId: number, username?: string): UserRecord {
    stmtGetOrCreateUser.run(telegramId, username || null);
    return stmtGetUser.get(telegramId) as UserRecord;
  },

  canUserClaim(telegramId: number, freeLimit?: number, username?: string): { allowed: boolean; user: UserRecord } {
    const limit = freeLimit ?? 1;
    const user = this.getOrCreateUser(telegramId, username);
    const allowed = user.is_paid === 1 || user.free_claims_used < limit;
    return { allowed, user };
  },

  incrementFreeClaim(telegramId: number): void {
    stmtIncrementFreeClaim.run(telegramId);
  },

  markUserPaid(telegramId: number, ref: string): void {
    stmtMarkUserPaid.run(ref, telegramId);
  },

  grantFreePass(telegramId: number): void {
    stmtMarkUserPaid.run('manual_grant_admin', telegramId);
  },

  revokeFreePass(telegramId: number): void {
    db.prepare(`UPDATE users SET is_paid = 0, paystack_ref = NULL WHERE telegram_id = ?`).run(telegramId);
  },

  setPaystackRef(telegramId: number, ref: string): void {
    stmtSetPaystackRef.run(ref, telegramId);
  },

  isBotPaused(): boolean {
    const row = stmtGetSetting.get('bot_paused') as { value: string } | undefined;
    return row ? row.value === '1' : false;
  },

  setBotPaused(paused: boolean): void {
    stmtSetSetting.run('bot_paused', paused ? '1' : '0');
  },

  getAllUserIds(): number[] {
    const rows = stmtGetAllUserIds.all() as Array<{ telegram_id: number }>;
    return rows.map((r) => r.telegram_id);
  },

  getRecentUsers(limit = 15): UserRecord[] {
    return stmtGetRecentUsers.all(limit) as UserRecord[];
  },

  getDetailedStats(): DetailedStats {
    const totalUsers = (stmtGetTotalUsersCount.get() as any).cnt || 0;
    const paidUsers = (stmtGetPaidUsersCount.get() as any).cnt || 0;
    const freeTrialUsers = (stmtGetFreeTrialUsersCount.get() as any).cnt || 0;
    const totalClaims = (stmtGetTotalClaimsCount.get() as any).cnt || 0;
    const successfulClaims = (stmtGetSuccessfulClaimsCount.get() as any).cnt || 0;
    const botPaused = this.isBotPaused();

    return {
      totalUsers,
      paidUsers,
      freeTrialUsers,
      totalClaims,
      successfulClaims,
      botPaused
    };
  }
};

dbService.cleanupTempQuickSaves();
