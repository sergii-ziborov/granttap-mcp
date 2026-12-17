import assert from 'node:assert/strict';
import test from 'node:test';
import { composeText, redact } from '..';

test('the outgoing text is the request, the expected result and every restriction, in the request\'s language', () => {
  assert.equal(composeText({ request: 'Найти причину сбоя OSV.', result: 'План исправления',
    constraints: [{ tag: 'no_edit', text: 'не изменять файлы' }, { tag: 'no_push', text: 'без пуша' }] }),
  'Найти причину сбоя OSV.\nОжидаемый результат: План исправления\nОграничения: не изменять файлы; без пуша');
  assert.equal(composeText({ request: 'Review the parser.', result: null, constraints: [{ tag: 'no_edit', text: "Don't edit files" }] }),
    "Review the parser.\nConstraints: Don't edit files");
  assert.equal(composeText({ request: 'Перевір тести.', result: null, constraints: [{ tag: 'no_edit', text: 'нічого не змінюй' }] }),
    'Перевір тести.\nОбмеження: нічого не змінюй');
});

test('keys, tokens, passwords, e-mail addresses and phone numbers never reach the agent', () => {
  const said = 'Используй ключ sk-proj-AbCdEf0123456789xyz и пароль hunter2, пиши на ops@example.org или +380 44 123 45 67, '
    + 'токен ghp_0123456789abcdefghijABCDEFGHIJ.';
  const cleaned = redact(said);
  assert.equal(cleaned.redacted, true);
  for (const secret of ['sk-proj', 'hunter2', 'ops@example.org', '123 45 67', 'ghp_']) {
    assert.ok(!cleaned.text.includes(secret), secret);
  }
  assert.ok(cleaned.text.includes('[скрыто]'));
  assert.deepEqual(redact('Релиз 2026-12-17 в 12:04, версия 0.8.248.'), { text: 'Релиз 2026-12-17 в 12:04, версия 0.8.248.', redacted: false });
});
