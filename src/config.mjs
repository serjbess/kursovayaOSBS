import path from 'node:path';

function int(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error('${name} должно быть целым от ${min} до ${max}');
  }
  return value;
}

export const TOPIC = '44';
export const HOST = process.env.HOST || '127.0.0.1';
export const PORT = int('PORT', 3000, 1, 65535);
export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const JOBS_DIR = path.join(DATA_DIR, 'jobs');
export const MAX_CONCURRENT = int('MAX_CONCURRENT_JOBS', 1, 1, 8);
export const JOB_TIMEOUT_MS = int('JOB_TIMEOUT_MS', 120000, 1000, 600000);
export const TEST_DELAY_MS = int('TEST_DELAY_MS', 0, 0, 60000);

export const MiB = 1024 * 1024;
export const MAX_FILE_BYTES = 10 * MiB;
export const MAX_TOTAL_BYTES = 50 * MiB;
export const MAX_FILES = 10;

export const log = (event, fields = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
