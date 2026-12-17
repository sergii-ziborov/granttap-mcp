import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareRecording } from '../..';
import { policy, smallTalk } from '../../extraction/tests/fixtures';
import { BEGIN_MARKER, END_MARKER, readTaskBlock } from '../../reconcile';
import { EVENT_KINDS } from '../../reconcile/block';
import { PLAUD_TEMPLATE_V1 } from '../plaud-v1';

test('the shipped template carries one readable example block and names every event kind', () => {
  assert.equal(PLAUD_TEMPLATE_V1.title, 'GrantTap — Meeting & Voice Tasks v1');
  const example = readTaskBlock(PLAUD_TEMPLATE_V1.text);
  assert.equal(example.status, 'ok');
  assert.equal(example.status === 'ok' && example.events.length, 1);
  for (const text of [PLAUD_TEMPLATE_V1.text, PLAUD_TEMPLATE_V1.fallback]) {
    assert.ok(text.includes(BEGIN_MARKER) && text.includes(END_MARKER));
    for (const kind of EVENT_KINDS) assert.ok(text.includes(kind), `${kind} is named`);
  }
  assert.ok(PLAUD_TEMPLATE_V1.fallback.length < PLAUD_TEMPLATE_V1.text.length / 2, 'the fallback is short');
});

test('a summary that copied the example instead of the meeting never becomes a runnable card', () => {
  const start = PLAUD_TEMPLATE_V1.text.indexOf(BEGIN_MARKER);
  const end = PLAUD_TEMPLATE_V1.text.indexOf(END_MARKER) + END_MARKER.length;
  const note = `Обсудили бюджет.\n${PLAUD_TEMPLATE_V1.text.slice(start, end)}`;
  const { fold } = prepareRecording({ note, transcript: smallTalk(6), transcriptComplete: true },
    { speakers: policy, routing: { aliases: [], available: ['claude', 'codex'], projects: [{ id: 'p', name: 'Crabrix' }] } });
  assert.equal(fold.drafts.length, 1);
  assert.equal(fold.drafts[0]!.state, 'blocked');
  assert.ok(fold.drafts[0]!.reasons.includes('quote_not_found'));
});
