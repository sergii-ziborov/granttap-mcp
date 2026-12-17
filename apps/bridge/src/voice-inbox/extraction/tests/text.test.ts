import assert from 'node:assert/strict';
import test from 'node:test';
import { fold, foldWord, sentences, tokens, wholeWordMatches } from '../text';

test('folding ignores case, ё, punctuation, quotes and repeated spaces but keeps digits and names', () => {
  assert.equal(fold('  Клод,  ВСЁ-таки «Crabrix» — v2.1!! ').text, 'клод все таки crabrix v2 1');
  assert.equal(fold('Don’t push').text, 'dont push');
  assert.equal(fold('ＧＰＴ-4').text, 'gpt 4', 'full-width letters fold through NFKC');
  assert.equal(foldWord('Запам’ятай'), 'запамятай');
});

test('every folded character points back at the character it came from', () => {
  const source = 'Нет, план всё-таки Кодексу.';
  const folded = fold(source);
  const at = folded.text.indexOf('кодексу');
  assert.equal(source.slice(folded.origin[at], folded.origin[at + 'кодексу'.length - 1]! + 1), 'Кодексу');
  assert.equal(folded.origin.length, folded.text.length + 1, 'one extra entry marks the end');
  assert.equal(folded.origin[folded.text.length], source.length);
});

test('tokens carry their source span and whether a comma or colon follows them', () => {
  const list = tokens('Клод, для Крабрикса: план');
  assert.deepEqual(list.map(item => [item.word, item.raw, item.pause]),
    [['клод', 'Клод', true], ['для', 'для', false], ['крабрикса', 'Крабрикса', true], ['план', 'план', false]]);
  assert.equal(list[2]!.start, 10);
});

test('a name is found only as a whole word, never inside another word', () => {
  assert.deepEqual(wholeWordMatches(fold('Грок и огрокнутый грокинг. Грок!'), 'грок').length, 2);
  assert.deepEqual(wholeWordMatches(fold('claude code'), 'claude code').length, 1);
  assert.deepEqual(wholeWordMatches(fold('claudecode'), 'claude'), []);
});

test('sentences split on terminal punctuation and keep their offsets in the segment', () => {
  const text = 'Клод, напиши тесты. Нет, пока ничего не делай! Ладно?';
  const parts = sentences(text);
  assert.deepEqual(parts.map(part => part.text), ['Клод, напиши тесты.', 'Нет, пока ничего не делай!', 'Ладно?']);
  assert.equal(text.slice(parts[1]!.start, parts[1]!.end), 'Нет, пока ничего не делай!');
  assert.deepEqual(sentences('v2.1 is fine. Go').map(part => part.text), ['v2.1 is fine.', 'Go'],
    'a dot between digits is not a sentence end');
});
