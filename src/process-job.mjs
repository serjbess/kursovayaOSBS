import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEvents, InputError } from './parse.mjs';
import { detect } from './detect.mjs';

const [jobDir, windowArg, thresholdArg, delayArg] = process.argv.slice(2);
const windowSeconds = Number(windowArg);
const threshold = Number(thresholdArg);
const delayMs = Number(delayArg || 0);

// Результат — одна строка JSON в stdout. Код выхода 0 и для «плохого входа».
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');

try {
  if (delayMs > 0) await sleep(delayMs); // ТЕСТОВАЯ задержка, не часть алгоритма

  const events = parseEvents(fs.readFileSync(path.join(jobDir, 'input.dat')));
  const { alerts, finalHistory } = detect(events, { windowSeconds, threshold });

  const resultsDir = path.join(jobDir, 'results');
  fs.mkdirSync(resultsDir, { recursive: true });
  const finalPath = path.join(resultsDir, 'alerts.json');
  const tmpPath = finalPath + '.tmp';

  const body = JSON.stringify({
    windowSeconds, threshold,
    alertCount: alerts.length,
    alerts,
    finalHistory,
    note: 'Адреса не блокировались. events — номера строк входного файла.',
  }, null, 2) + '\n';

  const fd = fs.openSync(tmpPath, 'w');
  fs.writeSync(fd, body);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(tmpPath, finalPath); // файл появляется под настоящим именем только целиком

  reply({
    ok: true,
    summary: { events: events.length, pairs: finalHistory.length,
               alertCount: alerts.length, alertTimes: alerts.map((a) => a.time) },
  });
} catch (e) {
  if (e instanceof InputError) reply({ ok: false, error: { code: e.code, message: e.message } });
  else { console.error(e); process.exit(1); } // настоящая поломка
}
