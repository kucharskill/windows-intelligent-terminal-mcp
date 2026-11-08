import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openHistory } from '../src/history.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'terminal-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'interactions.sqlite'), warn: () => {} };
}

test('corrupt database is preserved and the replacement keeps separate command and output fields', t => {
  const options = fixture(t);
  writeFileSync(options.path, 'broken SQLite file');
  const history = openHistory('user', options);
  assert(history);
  try {
    history.record('send_text', { session_id: 'pane', text: 'cd /etc', enter: true }, '2026-11-08T00:00:00.000Z',
      { output: { content: '/etc $ ' } });
  } finally { history.close(); }
  const archived = readdirSync(options.dir).find(name => name.startsWith('interactions.sqlite.corrupt-'));
  assert.equal(readFileSync(join(options.dir, archived), 'utf8'), 'broken SQLite file');
  const db = new DatabaseSync(options.path, { readOnly: true });
  try {
    const row = db.prepare('SELECT command, output, status, connection_id FROM interactions').get();
    assert.equal(row.command, 'cd /etc');
    assert.equal(row.output, '/etc $ ');
    assert.equal(row.status, 'ok');
    assert(row.connection_id);
  } finally { db.close(); }
});

test('an unusable primary path falls back without replacing it', t => {
  const options = fixture(t);
  mkdirSync(options.path);
  const history = openHistory('user', options);
  assert(history);
  history.close();
  assert(readdirSync(options.dir).some(name => /^interactions-.+\.sqlite$/.test(name)));
});

test('history is optional when its directory cannot be opened', t => {
  const options = fixture(t);
  const blocker = join(options.dir, 'blocked');
  writeFileSync(blocker, 'not a directory');
  assert.equal(openHistory('user', { ...options, path: join(blocker, 'interactions.sqlite') }), null);
  assert.equal(readFileSync(blocker, 'utf8'), 'not a directory');
});
