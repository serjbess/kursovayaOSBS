import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, now } from './src/db.mjs';
import {
  HOST, PORT, TOPIC, JOBS_DIR, MAX_FILE_BYTES, MAX_TOTAL_BYTES, MAX_FILES, log,
} from './src/config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let version = process.env.APP_VERSION || 'dev';
try { version = fs.readFileSync(path.join(here, 'VERSION'), 'utf8').trim() || version; } catch {}

const db = openDb();
fs.mkdirSync(JOBS_DIR, { recursive: true });
const app = express();
app.disable('x-powered-by');
if (process.env.PUBLIC_DIR) app.use(express.static(process.env.PUBLIC_DIR)); // только для разработки

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const sendError = (res, status, code, message) => res.status(status).json({ error: { code, message } });

function describe(row) {
  const parse = (s) => (s ? JSON.parse(s) : null);
  const results = row.state === 'succeeded'
    ? (parse(row.results) || []).map((r) => ({ ...r, url: `/api/jobs/${row.id}/results/${r.name}` }))
    : [];
  return {
    id: row.id,
    state: row.state,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error_code ? { code: row.error_code, message: row.error_message } : null,
    results,
    params: parse(row.params),
    inputs: parse(row.inputs),
    summary: parse(row.summary),
  };
}

function validateParams(text) {
  let p;
  try { p = JSON.parse(text); } catch { return { error: 'params должен быть корректной JSON-строкой' }; }
  if (p === null || typeof p !== 'object' || Array.isArray(p)) return { error: 'params должен быть JSON-объектом' };
  for (const name of ['windowSeconds', 'threshold']) {
    const v = p[name];
    if (!Number.isInteger(v) || v < 1 || v > 1_000_000_000) {
      return { error: `${name} должен быть целым числом от 1 до 1 000 000 000` };
    }
  }
  return { value: { windowSeconds: p.windowSeconds, threshold: p.threshold } };
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, req.inputDir),
  filename: (req, file, cb) => cb(null, `upload-${++req.fileCounter}.dat`), // имя выбирает сервер
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 5, fieldSize: 64 * 1024 },
}).array('files', MAX_FILES);

function prepareJob(req, res, next) {
  req.jobId = randomUUID();
  req.jobDir = path.join(JOBS_DIR, req.jobId);
  req.inputDir = path.join(req.jobDir, 'input');
  req.fileCounter = 0;
  fs.mkdirSync(req.inputDir, { recursive: true });
  next();
}

app.get('/api/health', (req, res) => res.json({ status: 'ok', version, topic: TOPIC }));

app.post('/api/jobs', prepareJob, (req, res) => {
  upload(req, res, (err) => {
    const reject = (status, code, message) => {
      fs.rmSync(req.jobDir, { recursive: true, force: true });
      sendError(res, status, code, message);
    };
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return reject(413, 'file_too_large', 'Файл больше 10 MiB');
      return reject(400, 'upload_error', 'Не удалось принять файлы (поле files, не более 10 штук)');
    }
    const files = req.files || [];
    if (files.length === 0) return reject(400, 'no_files', 'Нужно приложить файл в поле files');
    if (files.length !== 1) return reject(400, 'invalid_files', 'Для этой темы нужен ровно один файл JSONL');
    const total = files.reduce((s, f) => s + f.size, 0);
    if (total > MAX_TOTAL_BYTES) return reject(413, 'total_too_large', 'Суммарный размер больше 50 MiB');

    const params = validateParams(req.body?.params ?? '');
    if (params.error) return reject(400, 'invalid_params', params.error);

    fs.renameSync(files[0].path, path.join(req.jobDir, 'input.dat'));
    fs.rmSync(req.inputDir, { recursive: true, force: true });

    const inputs = [{ name: String(files[0].originalname).slice(0, 200), size: files[0].size }];
    db.prepare('INSERT INTO jobs (id, state, params, inputs, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(req.jobId, 'queued', JSON.stringify(params.value), JSON.stringify(inputs), now());
    log('job_accepted', { id: req.jobId, bytes: files[0].size });
    res.status(202).json({ id: req.jobId, state: 'queued' });
  });
});

app.get('/api/jobs', (req, res) => {
  const rows = db.prepare('SELECT * FROM jobs ORDER BY seq DESC LIMIT 100').all();
  res.json({ jobs: rows.map(describe) });
});

function findJob(id) {
  return ID_RE.test(id) ? db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) : undefined;
}

app.get('/api/jobs/:id', (req, res) => {
  const row = findJob(req.params.id);
  if (!row) return sendError(res, 404, 'not_found', 'Задание не найдено');
  res.json(describe(row));
});

app.get('/api/jobs/:id/results/:name', (req, res) => {
  const row = findJob(req.params.id);
  if (!row) return sendError(res, 404, 'not_found', 'Задание не найдено');
  if (row.state === 'failed') return sendError(res, 409, 'no_result', 'Задание завершилось ошибкой, результата нет');
  if (row.state !== 'succeeded') return sendError(res, 409, 'not_ready', 'Результат ещё не готов');
  const known = describe(row).results.find((r) => r.name === req.params.name); // имя только из БД
  if (!known) return sendError(res, 404, 'not_found', 'Такого результата нет');
  res.set('X-Content-Type-Options', 'nosniff');
  res.download(path.join(JOBS_DIR, row.id, 'results', known.name), known.name, (e) => {
    if (e && !res.headersSent) sendError(res, 404, 'not_found', 'Файл результата недоступен');
  });
});

app.use('/api', (req, res) => sendError(res, 404, 'not_found', 'Неизвестный адрес API'));
app.use((err, req, res, next) => {
  log('api_error', { message: String(err.message) });
  if (!res.headersSent) sendError(res, 500, 'internal', 'Внутренняя ошибка сервера');
});

const server = app.listen(PORT, HOST, () => log('api_started', { host: HOST, port: PORT, pid: process.pid, version }));
for (const s of ['SIGTERM', 'SIGINT']) {
  process.on(s, () => {
    log('api_stopping', { signal: s });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
