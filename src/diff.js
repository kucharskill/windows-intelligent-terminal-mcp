import { createHash } from 'node:crypto';

export function identifyDiff(previous, content) {
  const change = difference(previous, content);
  const id = text => createHash('sha256').update(text).digest('hex').slice(0, 12);
  return { ...change, snapshot_id: id(content), ...(change.output_mode !== 'snapshot' && { base_id: id(previous) }) };
}

// A delta transforms the previous range, not the terminal's entire scrollback.
export function difference(previous, content) {
  const snapshot = { output_mode: 'snapshot', content };
  if (previous == null) return snapshot;
  if (previous === content) return { output_mode: 'unchanged' };
  const old = previous.split('\n'), now = content.split('\n');
  for (const tail of [0, 1]) {
    const end = old.length - tail;
    if (end <= 0) continue;
    const offsets = [];
    for (let i = 0; i < end; i++) {
      if (old[i] !== now[0] || end - i > now.length) continue;
      if (i && (end - i < 8 || old.length !== now.length)) continue;
      let j = i;
      while (j < end && old[j] === now[j - i]) j++;
      if (j === end) offsets.push(i);
      if (offsets.length > 1) return snapshot;
    }
    if (!offsets.length) continue;
    const head = offsets[0];
    if (head && new Set(old.slice(head, end).map(l => l.trim()).filter(Boolean)).size < 4) return snapshot;
    const lines = now.slice(end - head);
    const change = { output_mode: head || tail ? 'delta' : 'append', drop_head: head, drop_tail: tail,
      added_lines: lines.length, content: lines.join('\n') };
    return JSON.stringify(change).length < JSON.stringify(snapshot).length ? change : snapshot;
  }
  return snapshot;
}
