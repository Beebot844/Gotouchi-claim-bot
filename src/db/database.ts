import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

const DB_PATH = process.env.DB_PATH || './data/gotouchi.db';
fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), { recursive: true });

const db = new Database(DB_PATH);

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

  CREATE TABLE IF NOT EXISTS temp_quick_saves (
    quick_id TEXT PRIMARY KEY,
    wallet TEXT NOT NULL,
    email TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

export interface SavedWallet {
  id: number;
  telegram_id: number;
  address: string;
  email: string;
  label: string;
  created_at: string;
}

export interface ClaimRecord {
  id: number;
  telegram_id: number;
  agent_id: string;
  wallet: string;
  email: string;
  status: string;
  response_body?: string;
  error_message?: string;
  created_at: string;
}

export const dbService = {
  addWallet(telegramId: number, address: string, email: string, label: string = 'Default'): void {
    const stmt = db.prepare('INSERT INTO wallets (telegram_id, address, email, label) VALUES (?, ?, ?, ?)');
    stmt.run(telegramId, address, email, label);
  },

  getWallets(telegramId: number): SavedWallet[] {
    const stmt = db.prepare('SELECT * FROM wallets WHERE telegram_id = ? ORDER BY id DESC');
    return stmt.all(telegramId) as SavedWallet[];
  },

  deleteWallet(id: number, telegramId: number): boolean {
    const stmt = db.prepare('DELETE FROM wallets WHERE id = ? AND telegram_id = ?');
    const res = stmt.run(id, telegramId);
    return res.changes > 0;
  },

  logClaim(record: { telegramId: number; agentId: string; wallet: string; email: string; status: string; responseBody?: string; errorMessage?: string }): void {
    const stmt = db.prepare(`
      INSERT INTO claims (telegram_id, agent_id, wallet, email, status, response_body, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      record.telegramId,
      record.agentId,
      record.wallet,
      record.email,
      record.status,
      record.responseBody || null,
      record.errorMessage || null
    );
  },

  getClaims(telegramId: number, limit: number = 10): ClaimRecord[] {
    const stmt = db.prepare('SELECT * FROM claims WHERE telegram_id = ? ORDER BY id DESC LIMIT ?');
    return stmt.all(telegramId, limit) as ClaimRecord[];
  },

  saveTempQuickSave(quickId: number | string, wallet: string, email: string): void {
    const stmt = db.prepare('INSERT OR REPLACE INTO temp_quick_saves (quick_id, wallet, email) VALUES (?, ?, ?)');
    stmt.run(String(quickId), wallet, email);
  },

  getTempQuickSave(quickId: string): { wallet: string; email: string } | null {
    const stmt = db.prepare('SELECT wallet, email FROM temp_quick_saves WHERE quick_id = ?');
    const row = stmt.get(quickId) as { wallet: string; email: string } | undefined;
    return row || null;
  }
};
