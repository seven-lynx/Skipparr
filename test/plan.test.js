import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the plan doc is in the repository', () => {
  const text = readFileSync(new URL('../docs/plan.md', import.meta.url), 'utf8');
  assert.match(text, /^# \S/m, "the plan doc opens with a title");
  assert.ok(text.split(/\r?\n/).some((line) => /^### /.test(line)), "the plan doc names phases");
});
