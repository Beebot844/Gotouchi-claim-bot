# Gotouchi Claim Bot (`gotouchi-claim-bot`)

Automated Telegram Bot & TypeScript API client for submitting Base USDC reward claims to Gotouchi Agent (`gotouchi-agent.jp/lp/claim/`).

## Architecture & Features

1. **Robust Claim Client (`src/services/claimClient.ts`):**
   - Interfaces directly with the verified Google Apps Script backend (`https://script.google.com/macros/s/AKfycbzZbR7Aid4kF3QzQOW11RAx1GiMuFYwyhvEd_RBQP42_hktTyqS3TH_dgi9AWzjdBo/exec`).
   - Handles `POST` requests with JSON payloads (`wallet`, `email`, `agent_id`) and automated 302 redirect following via `undici`.
   - Includes endpoint health check verification.

2. **Interactive Telegram Bot (`src/bot/`):**
   - Built with `grammY` and inline keyboard menus (no rigid command typing required).
   - **Single Claim Flow:** Guided prompt validating Base EVM addresses (`/^0x[0-9a-fA-F]{40}$/`) and email formats.
   - **Bulk Mode:** Paste multiple `wallet,email` lines for automated sequential batch submission with throttling to prevent rate limits.
   - **Saved Wallets & Profiles:** Save and manage multiple wallets and emails locally via `better-sqlite3`.
   - **Claim Logs & History:** Track recent submission receipts and Agent IDs.

3. **Persistent SQLite Store (`src/db/database.ts`):**
   - Local `data/bot.db` database storing user-saved wallets and submission attempt audit logs.

## Setup & Running

1. **Install Dependencies:**
   ```bash
   npm install
   ```

2. **Configure Environment:**
   Copy `.env.example` to `.env` and fill in your Telegram Bot Token:
   ```bash
   cp .env.example .env
   ```

3. **Run Dry-Run Verification:**
   ```bash
   npm run test
   ```

4. **Build & Start Bot:**
   ```bash
   npm run build
   npm start
   ```
