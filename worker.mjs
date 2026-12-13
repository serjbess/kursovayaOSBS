import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, now } from './src/db.mjs';
import { JOBS_DIR, MAX_CONCURRENT, JOB_TIMEOUT_MS, TEST_DELAY_MS, log } from './src/config.mjs';

const CHILD_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src', 'process-job.mjs');
const db = openDb();
const active = new Map();
let stopping = false;

function isOurChild(pid, id) {
  try {
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    return cmd.some((a) => a.endsWith('process-job.mjs')) && cmd.some((a) => a.includes(id));
  } catch { return false; }
}

function recover() {
  const rows = db.prepare("SELECT id, child_pid FROM jobs WHERE state = 'running'").all();
  for (const r of rows) {
    if (r.child_pid && isOurChild(r.child_pid, r.id)) {
      try { process.kill(r.child_pid, 'SIGKILL'); } catch {}
      log('orphan_killed', { id: r.id, childPid: r.child_pid });
    }
    fs.rmSync(path.join(JOBS_DIR, r.id, 'results'), { recursive: true, force: true });
    db.prepare(`UPDATE jobs SET state='failed', finished_at=?, child_pid=NULL,
                error_code='interrupted', error_message=? WHERE id=? AND state='running'`)
      .run(now(), 'Обработка прервана сбоем или остановкой обработчика', r.id);
    log('job_interrupted', { id: r.id });
  }
}

function claimNext() {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(
      "SELECT id, params FROM jobs WHERE state='queued' ORDER BY created_at, seq LIMIT 1").get();
    if (!row) { db.exec('COMMIT'); return null; }
    const r = db.prepare("UPDATE jobs SET state='running', started_at=?, worker_pid=? WHERE id=? AND state='queued'")
      .run(now(), process.pid, row.id);
    db.exec('COMMIT');
    return r.changes === 1 ? row : null;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

function run(job) {
  const { windowSeconds, threshold } = JSON.parse(job.params);
  const jobDir = path.join(JOBS_DIR, job.id);
  const entry = { child: null, timedOut: false, interrupted: false };
  active.set(job.id, entry);

  let out = '';
  let err = '';
  let finished = false;

  const child = spawn(
    process.execPath,
    [CHILD_SCRIPT, jobDir, String(windowSeconds), String(threshold), String(TEST_DELAY_MS)],
    { cwd: jobDir, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH } }, // без shell
  );
  entry.child = child;

  if (child.pid) {
    db.prepare('UPDATE jobs SET child_pid=? WHERE id=?').run(child.pid, job.id);
    log('job_started', { id: job.id, childPid: child.pid, workerPid: process.pid,
                         ...(TEST_DELAY_MS ? { testDelayMs: TEST_DELAY_MS } : {}) });
  }

  const timer = setTimeout(() => { entry.timedOut = true; child.kill('SIGKILL'); }, JOB_TIMEOUT_MS);
  child.stdout.on('data', (d) => { if (out.length < 65536) out += d; });
  child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });

  const finish = (code, signal, spawnError) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    active.delete(job.id);

    let ok = false, summary = null, error = null;
    if (entry.interrupted) error = { code: 'interrupted', message: 'Обработка прервана остановкой обработчика' };
    else if (entry.timedOut) error = { code: 'timeout', message: `Превышено время обработки ${JOB_TIMEOUT_MS} мс` };
    else if (spawnError) error = { code: 'spawn_failed', message: 'Не удалось запустить обработку' };
    else {
      const last = out.trim().split('\n').pop();
      let reply = null;
      try { reply = JSON.parse(last); } catch {}
      if (code === 0 && reply?.ok) { ok = true; summary = reply.summary; }
      else if (code === 0 && reply?.error) error = reply.error;
      else error = { code: 'worker_crash', message: `Дочерний процесс завершился аварийно (код ${code}, сигнал ${signal})` };
    }

    let results = null;
    if (ok) {
      try {
        const size = fs.statSync(path.join(jobDir, 'results', 'alerts.json')).size;
        results = [{ name: 'alerts.json', size }];
      } catch { ok = false; error = { code: 'missing_result', message: 'Результат не был создан' }; }
    }
    if (!ok) fs.rmSync(path.join(jobDir, 'results'), { recursive: true, force: true });

    db.prepare(`UPDATE jobs SET state=?, finished_at=?, child_pid=NULL, error_code=?, error_message=?,
                results=?, summary=? WHERE id=? AND state='running'`)
      .run(ok ? 'succeeded' : 'failed', now(), error?.code ?? null, error?.message ?? null,
           results ? JSON.stringify(results) : null, summary ? JSON.stringify(summary) : null, job.id);

    if (ok) log('job_succeeded', { id: job.id, childPid: child.pid, summary });
    else log('job_failed', { id: job.id, childPid: child.pid, code: error.code, message: error.message,
                             ...(err ? { stderr: err.slice(0, 500) } : {}) });
  };

  child.on('error', () => finish(null, null, true));
  child.on('close', (code, signal) => finish(code, signal, false));
}

function tick() {
  if (stopping) return;
  try {
    while (active.size < MAX_CONCURRENT) {
      const job = claimNext();
      if (!job) break;
      run(job);
    }
  } catch (e) {
    log('tick_error', { message: String(e.message) });
  }
}

recover();
log('worker_started', { pid: process.pid, maxConcurrent: MAX_CONCURRENT, timeoutMs: JOB_TIMEOUT_MS,
                        ...(TEST_DELAY_MS ? { testDelayMs: TEST_DELAY_MS } : {}) });
const timer = setInterval(tick, 500);
tick();

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  log('worker_stopping', { signal, running: active.size });
  for (const entry of active.values()) { entry.interrupted = true; entry.child.kill('SIGKILL'); }
  const deadline = Date.now() + 5000;
  while (active.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  process.exit(0);
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => shutdown(s));
