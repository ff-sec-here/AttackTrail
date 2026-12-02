import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelJson } from '../../src/lib/providers';

const step = { title: 'Prompt injection', subtitle: '', description: 'x', category: 'vector', edgeLabel: '', critical: true, mitreId: '', mitreName: '', anchor: 'b3' };
const good = { isAttackWriteup: true, title: 't', target: '', summary: 's', severity: 'high', steps: [step] };

test('parses plain JSON', () => {
  assert.equal(parseModelJson(JSON.stringify(good)).steps[0].title, 'Prompt injection');
});

test('parses JSON inside code fences with surrounding prose', () => {
  assert.equal(parseModelJson('Here you go:\n```json\n' + JSON.stringify(good) + '\n```\nDone.').severity, 'high');
});

test('parses JSON embedded in prose without fences', () => {
  assert.equal(parseModelJson('Sure! ' + JSON.stringify(good) + ' Hope this helps.').title, 't');
});

test('lenient mode fills defaults, lowercases, maps unknown categories', () => {
  const fixed = parseModelJson(JSON.stringify({ title: 't', summary: 's', severity: 'HIGH', steps: [{ title: 'A', category: 'Weird' }] }));
  assert.equal(fixed.severity, 'high');
  assert.equal(fixed.steps[0].category, 'vector');
  assert.equal(fixed.isAttackWriteup, true);
  assert.equal(fixed.steps[0].critical, false);
});

test('lenient mode maps unknown severity to medium and keeps valid category', () => {
  const fixed = parseModelJson(JSON.stringify({ severity: 'apocalyptic', steps: [{ title: 'A', category: 'Credential' }] }));
  assert.equal(fixed.severity, 'medium');
  assert.equal(fixed.steps[0].category, 'credential');
});

test('respects isAttackWriteup=false', () => {
  assert.equal(parseModelJson(JSON.stringify({ ...good, isAttackWriteup: false, steps: [] })).isAttackWriteup, false);
});

test('rejects garbage and objects without steps', () => {
  assert.throws(() => parseModelJson('not json at all'), /did not match/);
  assert.throws(() => parseModelJson(''), /did not match/);
  assert.throws(() => parseModelJson('{"title":"no steps"}'), /did not match/);
  assert.throws(() => parseModelJson('[1,2,3]'), /did not match/);
});
