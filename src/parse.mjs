export class InputError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const bad = (line, what) => new InputError('invalid_event', `Строка ${line}: ${what}`);

// Превращает байты файла в список событий. Любая проблема -> InputError.
export function parseEvents(buffer) {
  if (buffer.length === 0) throw new InputError('empty_input', 'Файл пуст');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new InputError('invalid_utf8', 'Файл не является корректным UTF-8');
  }
  const events = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1; // номер строки файла, с 1
    if (raw.trim() === '') return;
    let o;
    try { o = JSON.parse(raw); }
    catch { throw new InputError('invalid_json', `Строка ${line}: это не JSON`); }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw bad(line, 'ожидался JSON-объект');
    if (typeof o.t !== 'number' || !Number.isFinite(o.t)) throw bad(line, 'поле t должно быть числом');
    if (typeof o.user !== 'string' || o.user === '') throw bad(line, 'поле user должно быть непустой строкой');
    if (typeof o.ip !== 'string' || o.ip === '') throw bad(line, 'поле ip должно быть непустой строкой');
    if (o.result !== 'fail' && o.result !== 'success') throw bad(line, 'result должно быть fail или success');
    events.push({ line, t: o.t, user: o.user, ip: o.ip, result: o.result });
  });
  if (events.length === 0) throw new InputError('empty_input', 'В файле нет ни одного события');
  return events;
}
