import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

export const now = () => new Date().toISOString(); // UTC, с буквой Z

export function openDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(path.join(DATA_DIR, 'filelab.db'));
  db.exec('PRAGMA busy_timeout = 5000'); // ждать, если БД занята другим процессом
  db.exec('PRAGMA journal_mode = WAL');  // API и обработчик пишут в одну БД
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      seq           INTEGER PRIMARY KEY AUTOINCREMENT,
      id            TEXT NOT NULL UNIQUE,
      state         TEXT NOT NULL CHECK (state IN ('queued','running','succeeded','failed')),
      params        TEXT NOT NULL,
      inputs        TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      started_at    TEXT,
      finished_at   TEXT,
      worker_pid    INTEGER,
      child_pid     INTEGER,
      error_code    TEXT,
      error_message TEXT,
      results       TEXT,
      summary       TEXT
    );
    CREATE INDEX IF NOT EXISTS jobs_state_idx ON jobs (state, created_at, seq);
  `);
  return db;
}
