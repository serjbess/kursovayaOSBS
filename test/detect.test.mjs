import test from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../src/detect.mjs';
import { parseEvents, InputError } from '../src/parse.mjs';

const ev = (line, t, result = 'fail', user = 'demo', ip = '192.0.2.1') => ({ line, t, user, ip, result });
const P = { windowSeconds: 3, threshold: 3 };

test('контрольный случай: одно предупреждение в t=2, успех обнуляет историю', () => {
  const r = detect([ev(1, 0), ev(2, 1), ev(3, 2), ev(4, 3, 'success')], P);
  assert.deepEqual(r.alerts.map((a) => a.time), [2]);
  assert.deepEqual(r.alerts[0].events, [1, 2, 3]);
  assert.equal(r.finalHistory[0].failures, 0);
});

test('следующие неудачи не создают новых предупреждений', () => {
  const r = detect([0, 1, 2, 3, 4].map((t, i) => ev(i + 1, t)), P);
  assert.equal(r.alerts.length, 1);
});

test('границы окна включительны: 0,1,3 -> есть, 0,1,4 -> нет', () => {
  assert.equal(detect([ev(1, 0), ev(2, 1), ev(3, 3)], P).alerts.length, 1);
  assert.equal(detect([ev(1, 0), ev(2, 1), ev(3, 4)], P).alerts.length, 0);
});

test('успех посередине сбрасывает накопление', () => {
  const r = detect([ev(1, 0), ev(2, 1), ev(3, 2, 'success'), ev(4, 3)], { windowSeconds: 10, threshold: 3 });
  assert.equal(r.alerts.length, 0);
});

test('пары user+ip независимы, общий счётчик не используется', () => {
  const r = detect([ev(1, 0, 'fail', 'demo', 'A'), ev(2, 1, 'fail', 'demo', 'B'), ev(3, 2, 'fail', 'demo', 'C')], P);
  assert.equal(r.alerts.length, 0);
});

test('вход не по порядку: сортировка по t, затем по строке', () => {
  const r = detect([ev(1, 2), ev(2, 0), ev(3, 1)], P);
  assert.equal(r.alerts[0].time, 2);
  assert.deepEqual(r.alerts[0].events, [2, 3, 1]);
});

test('после спада ниже порога возможно новое предупреждение', () => {
  const r = detect([0, 1, 2, 10, 11, 12].map((t, i) => ev(i + 1, t)), P);
  assert.deepEqual(r.alerts.map((a) => a.time), [2, 12]);
});

test('разбор файла: пустой, не JSON, плохое поле, плохой UTF-8', () => {
  assert.throws(() => parseEvents(Buffer.alloc(0)), (e) => e instanceof InputError && e.code === 'empty_input');
  assert.throws(() => parseEvents(Buffer.from('{oops')), (e) => e.code === 'invalid_json' && /Строка 1/.test(e.message));
  const badRow = '{"t":0,"user":"a","ip":"b","result":"fail"}\n{"t":1,"user":"a","ip":"b","result":"maybe"}\n';
  assert.throws(() => parseEvents(Buffer.from(badRow)), (e) => e.code === 'invalid_event' && /Строка 2/.test(e.message));
  assert.throws(() => parseEvents(Buffer.from([0xff, 0xfe, 0x41])), (e) => e.code === 'invalid_utf8');
  assert.throws(() => parseEvents(Buffer.from('\n\n')), (e) => e.code === 'empty_input');
});
