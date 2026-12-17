import assert from 'node:assert/strict';
import test from 'node:test';
import { anchorQuote } from '../evidence';
import { OWNER, segment } from '../../extraction/tests/fixtures';

test('a quote is found by its folded words and placed in its segment', () => {
  const segments = [segment('Привет всем.', OWNER, 0), segment('Клод, для Крабрикса подготовь план — файлы НЕ меняй!', OWNER, 120)];
  const found = anchorQuote('клод для крабрикса подготовь план, файлы не меняй', segments);
  assert.equal(found.status, 'found');
  if (found.status !== 'found') return;
  assert.deepEqual(found.segmentIds, [segments[1]!.id]);
  assert.equal(segments[1]!.text.slice(found.start, found.end), 'Клод, для Крабрикса подготовь план — файлы НЕ меняй');
});

test('a quote that runs over two segments of the same speaker is found; across speakers it is not', () => {
  const same = [segment('Кодекс, проверь логи', OWNER), segment('и не пушь.', OWNER)];
  const found = anchorQuote('Кодекс, проверь логи и не пушь', same);
  assert.deepEqual(found.status === 'found' && found.segmentIds, [same[0]!.id, same[1]!.id]);
  const mixed = [segment('Кодекс, проверь логи', OWNER), segment('и не пушь.', 'Анна')];
  assert.equal(anchorQuote('Кодекс, проверь логи и не пушь', mixed).status, 'missing');
});

test('a quote the transcript never had is missing, and part of a word is no match', () => {
  const segments = [segment('Клод, проверь тесты.')];
  assert.equal(anchorQuote('Клод, удали репозиторий', segments).status, 'missing');
  assert.equal(anchorQuote('лод, проверь', segments).status, 'missing');
  assert.equal(anchorQuote('', segments).status, 'missing');
});

test('a repeated quote is ambiguous unless the time hint singles one out', () => {
  const segments = [segment('Клод, проверь тесты.', OWNER, 60), segment('Клод, проверь тесты.', OWNER, 900)];
  assert.equal(anchorQuote('Клод, проверь тесты', segments).status, 'ambiguous');
  const hinted = anchorQuote('Клод, проверь тесты', segments, 905);
  assert.deepEqual(hinted.status === 'found' && hinted.segmentIds, [segments[1]!.id]);
  assert.equal(anchorQuote('Клод, проверь тесты', segments, 400).status, 'ambiguous');
});
