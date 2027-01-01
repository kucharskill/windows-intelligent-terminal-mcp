import test from 'node:test';
import assert from 'node:assert/strict';
import { difference } from '../src/diff.js';

test('deltas reproduce scrolling, progress, empty lines and repeated text exactly', () => {
  const rows = Array.from({ length: 200 }, (_, i) => 'row ' + i);
  const before = rows.join('\n');
  const moved = [...rows.slice(5, -1), 'changed', 'a', 'b', 'c', '', ''].join('\n');
  assert.equal(difference(before, moved).output_mode, 'delta');
  for (const now of [moved, before + '\n', before + '!', 'clear', '', before, before + '\n\nmore']) {
    const d = difference(before, now);
    const rebuilt = d.output_mode === 'snapshot' ? d.content : d.output_mode === 'unchanged' ? before :
      [...rows.slice(d.drop_head, rows.length - d.drop_tail), ...(d.added_lines ? d.content.split('\n') : [])].join('\n');
    assert.equal(rebuilt, now);
  }
  assert.equal(difference('a\n'.repeat(200), 'a\n'.repeat(199) + 'b\n').output_mode, 'snapshot');
});
