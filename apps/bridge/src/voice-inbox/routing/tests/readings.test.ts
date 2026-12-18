import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveProject, type ProjectEntry } from '..';
import { cyrillicReadings } from '../names';

test('a Latin Project name gets the Russian reading a person says it by', () => {
  assert.deepEqual(cyrillicReadings('Crabrix'), ['крабрикс']);
  assert.deepEqual(cyrillicReadings('SweepLoom'), ['свиплум', 'свип лум']);
  assert.deepEqual(cyrillicReadings('GopherForge'), ['гоферфордж', 'гофер фордж']);
  assert.deepEqual(cyrillicReadings('GrantTap'), ['грантап', 'грант тап']);
  assert.deepEqual(cyrillicReadings('granttap-term'), ['грантап терм']);
  assert.deepEqual(cyrillicReadings('nodvox'), ['нодвокс']);
  assert.deepEqual(cyrillicReadings('Крабрикс'), [], 'a name already in Cyrillic needs no reading');
  assert.deepEqual(cyrillicReadings('Do'), [], 'a short reading would match ordinary words');
});

test('Projects the device sends under their folder names are found from Russian speech', () => {
  const projects: ProjectEntry[] = [{ id: 'p_crabrix', name: 'crabrix' }, { id: 'p_sweep', name: 'SweepLoom' },
    { id: 'p_gopher', name: 'GopherForge' }, { id: 'p_do', name: 'Do' }];
  const resolve = (request: string) => resolveProject({ spokenProject: null, request }, projects);
  assert.deepEqual(resolve('Нужно в крабриксе на сайт добавить карточки'),
    { status: 'resolved', projectId: 'p_crabrix', via: 'request' });
  assert.deepEqual(resolve('для Свиплума обнови README'), { status: 'resolved', projectId: 'p_sweep', via: 'request' });
  assert.deepEqual(resolve('в гоферфордже почини сборку'), { status: 'resolved', projectId: 'p_gopher', via: 'request' });
  assert.deepEqual(resolve('в Кабриксе добавь карточки'), { status: 'resolved', projectId: 'p_crabrix', via: 'near' },
    'one misheard letter is still a guess the owner checks');
  assert.deepEqual(resolveProject({ spokenProject: 'Крабрикса', request: 'обнови README' }, projects),
    { status: 'resolved', projectId: 'p_crabrix', via: 'spoken' });
  assert.equal(resolve('сделай до вечера').status, 'unresolved', 'an ordinary word is no Project');
});
