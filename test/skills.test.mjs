import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIR_PREFIX = 'reqall-';
const NAME_PREFIX = 'reqall-';
const NAMES = ['check', 'context', 'document', 'dream', 'intend', 'persist', 'review', 'sleep', 'triage'];
const read = (name) => readFileSync(join(ROOT, 'skills', `${DIR_PREFIX}${name}`, 'SKILL.md'), 'utf8');

test('all nine workflows ship, named after their directories', () => {
  assert.deepEqual(readdirSync(join(ROOT, 'skills')).sort(), NAMES.map((n) => `${DIR_PREFIX}${n}`));
  for (const name of NAMES) {
    const text = read(name);
    assert.match(text, new RegExp(`^---\\nname: ${NAME_PREFIX}${name}\\ndescription: .{20,1024}\\n`), name);
    assert.doesNotMatch(text, /\{\{|@@|mcp__plugin_|Claude/, name);
    assert.match(text, /## Write attribution/, name);
    assert.match(text, /\.machine\/<short-lower-hostname>\/<os-user>/, name);
    assert.equal(/disable-model-invocation: true/.test(text), ['check', 'dream', 'review', 'sleep', 'triage'].includes(name), name);
  }
});

test('skills use the feature list\'s vocabulary and tools, with fallbacks', () => {
  for (const [name, tools] of Object.entries({
    context: ['recall', 'unfinished', 'implications', 'search', 'impact'], intend: ['recall', 'remember', 'upsert_record'],
    persist: ['remember', 'reconcile', 'upsert_link'], check: ['reconcile', 'check_project'], dream: ['dream_sample'], sleep: ['sleep_apply', 'dream_review', 'keep_dream'],
  })) for (const tool of tools) assert.ok(read(name).includes(tool), `${name}: ${tool}`);
  for (const name of ['persist', 'document']) {
    assert.match(read(name), /\| proc \| active \|/);
    assert.match(read(name), /\| info \| active \|/);
    assert.match(read(name), /\| test    \| open     \|/);
    assert.match(read(name), /\*\*no\*\* `project_id`/);
  }
  for (const name of NAMES) assert.doesNotMatch(read(name), /`?(QUESTION|ACCOUNT|DOCS|INTEG|TRIAGE):/, name);
  assert.equal(read('sleep').split('## WORK review policy').length, 2);
});

test('the README declares its conformance', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /version 5/);
  for (let i = 1; i <= 19; i += 1) assert.match(readme, new RegExp(`\\| F${i} [^|]+\\| (Yes|Partly|No) \\|`), `F${i}`);
  for (const name of NAMES) assert.ok(readme.includes(`${NAME_PREFIX}${name}`), name);
  assert.ok(existsSync(join(ROOT, 'LICENSE')));
});
