import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openHistory, migrateHistory } from '../src/history.js';

function fixture(t) {
  const base = fileURLToPath(new URL('../.tmp/tests/', import.meta.url));
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'terminal-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'interactions.sqlite'), warn: () => {} };
}

test('history migration copies a live database once without overwriting newer history', t => {
  const options = fixture(t);
  const destination = join(options.dir, 'new-location', 'interactions.sqlite');
  const source = openHistory('user', options);
  try {
    source.record('send_text', { text: 'before migration' }, '2026-11-29T10:00:00.000Z');
    migrateHistory(options.path, destination);
    const migrated = openHistory('user', { ...options, path: destination });
    try {
      assert.equal(migrated.list({}).entries[0].command, 'before migration');
      migrated.record('send_text', { text: 'new history' }, '2026-11-29T11:00:00.000Z');
      migrateHistory(options.path, destination);
      assert.deepEqual(migrated.list({}).entries.map(row => row.command), ['new history', 'before migration']);
      assert.equal(source.list({}).entries.length, 1);
    } finally { migrated.close(); }
  } finally { source.close(); }
});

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

test('a single history entry can return more than the default output preview', t => {
  const history = openHistory('user', fixture(t));
  try {
    const output = 'start\n' + '😀'.repeat(2500);
    history.record('read_pane', {}, '2026-11-08T08:00:00.000Z', { content: output });

    const { id, output: preview, output_truncated } = history.list({ include_output: true }).entries[0];
    assert.equal(preview, '😀'.repeat(2000));
    assert.equal(output_truncated, 1);
    const entry = history.list({ id, include_output: true, output_max_chars: 3000 }).entries[0];
    assert.equal(entry.output, output);
    assert.equal(entry.output_truncated, 0);
    assert.throws(() => history.list({ include_output: true, output_max_chars: 3000 }), /wymaga id/);
    assert.throws(() => history.list({ id, output_max_chars: 3000 }), /wymaga id/);
  } finally { history.close(); }
});

test('history keeps old rows and filters new entries by time, context and project at the current privilege level', t => {
  const options = fixture(t);
  const previous = openHistory('user', options);
  previous.record('send_text', { text: 'old' }, '2026-11-08T07:00:00.000Z');
  previous.close();
  const oldSchema = new DatabaseSync(options.path);
  try {
    oldSchema.exec('DROP INDEX interactions_project; ALTER TABLE interactions DROP COLUMN project_cwd; ALTER TABLE interactions DROP COLUMN tab_title; ALTER TABLE interactions DROP COLUMN window_title');
  } finally { oldSchema.close(); }

  const user = openHistory('user', options), admin = openHistory('admin', options);
  try {
    const context_id = user.contextId;
    const session_id = '11111111-2222-4333-8444-555555555555';
    user.observe('list-windows', { windows: [{ window_id: 1, title: 'Work window' }] });
    user.observe('list-tabs', { tabs: [{ window_id: 1, tab_id: 2, title: 'SSH project' }] });
    user.observe('list-panes', { panes: [{ window_id: 1, tab_id: 2, session_id }] });
    user.record('send_text', { text: 'pwd', session_id }, '2026-11-08T08:00:00.000Z',
      { output: { content: '/project' } }, undefined, 'E:/Projects/Terminal/');
    admin.record('send_text', { text: 'admin' }, '2026-11-08T08:00:00.000Z', undefined, undefined, 'E:\\Projects\\Terminal');
    assert.deepEqual(user.list({}).entries.map(row => row.command), ['pwd', 'old']);
    const { entries } = user.list({ context_id, project_cwd: 'e:\\projects\\terminal', start_at: '2026-11-08T09:00:00+01:00',
      end_at: '2026-11-08T09:01:00+01:00', session_id, tab_title: 'ssh', last: 1 });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].window_title, 'Work window');
    assert.equal(entries[0].tab_title, 'SSH project');
    assert.equal(entries[0].output, undefined);
    assert.equal(user.list({ id: entries[0].id, include_output: true }).entries[0].output, '/project');
    assert.equal(user.list({ end_at: '2026-11-08T08:00:00Z' }).entries.length, 1);
  } finally { user.close(); admin.close(); }
});

test('screenshot history uses the selected terminal IDs and omits native handles', t => {
  const history = openHistory('user', fixture(t));
  try {
    history.observe('list-windows', { windows: [{ window_id: 7, title: 'Work' }] });
    history.record('capture_tab', { window_id: 7 }, new Date().toISOString(), { window_id: 7, tab_id: 0, title: 'Shell' });
    const [entry] = history.list({ window_id: 7, tab_id: 0 }).entries;
    assert.equal(entry.window_title, 'Work');
    assert.equal(entry.tab_title, 'Shell');
    assert(!('native_id' in entry));
  } finally { history.close(); }
});

test('glob patterns treat SQL wildcards as literals and accept Windows paths', t => {
  const h = openHistory('user', fixture(t));
  try {
    h.record('send_text', { text: 'a_b 100%' }, new Date().toISOString(), {}, null, 'E:\\Dev\\alpha');
    assert.equal(h.list({ cwd: '*DEV*', text: 'a_? *%' }).entries.length, 1);
    assert.equal(h.list({ text: 'a__*' }).entries.length, 0);
  } finally { h.close(); }
});

test('snapshots survive CLI restarts and are scoped by reader, mode, range and session', t => {
  const options = fixture(t);
  const old = 'hello'.repeat(100);
  const args = { reader: 'alice', session_id: 'p' };
  const first = openHistory('user', options);
  assert.equal(first.diff(args, { content: old }).output_mode, 'snapshot');
  first.close();
  const second = openHistory('user', options);
  const admin = openHistory('admin', options);
  try {
    assert.equal(second.diff({ session_id: 'p' }, { content: 'other' }).output_mode, undefined);
    assert.equal(second.diff(args, { content: old }).output_mode, 'unchanged');
    for (const change of [{ reader: 'bob' }, { session_id: 'q' }]) {
      assert.equal(second.diff({ ...args, ...change }, { content: old }).output_mode, 'snapshot');
    }
    assert.equal(admin.diff(args, { content: old }).output_mode, 'snapshot');
    assert.equal(second.diff(args, { content: old + '\nnew' }).output_mode, 'append');
    assert.equal(second.diff({ ...args, full: true }, { content: old }).output_mode, 'snapshot');
    assert.equal(second.diff({ ...args, max_lines: 20 }, { content: old }).output_mode, 'snapshot');
  } finally { second.close(); admin.close(); }
});

test('CLI read and send share one diff baseline and persist complete per-call snapshots', async t => {
  const { operate } = await import('../src/operations.js');
  const { buildCli } = await import('../src/cli.js');
  const options = fixture(t);
  const session_id = 'abcdef00-0000-4000-8000-000000000001';
  const content = 'data '.repeat(50);
  const terminal = {
    async listTerminals(_, { observe }) {
      const panes = [{ session_id, window_id: 1, tab_id: 0 }];
      const tabs = [{ window_id: 1, tab_id: 0, title: 'Logs', panes }];
      const windows = [{ window_id: 1, title: 'Test', tabs }];
      observe('list-windows', { windows });
      observe('list-tabs', { tabs });
      observe('list-panes', { panes });
      return { mode: 'user', windows };
    },
    async readPane() { return { content }; },
    async sendText(args) {
      assert.equal(args.session_id, session_id);
      assert.equal(args.enter, true);
      return { ok: true, output: { content: content + '\nnew' } };
    },
  };
  async function run(cwd, ...argv) {
    const history = openHistory('user', options);
    let response;
    const cli = buildCli((name, args) => operate(terminal, history, name, args, { cwd }), {
      write: data => { response = JSON.parse(data); },
    });
    try { await cli.parseAsync(['--json', ...argv], { from: 'user' }); }
    finally { history.close(); }
    return response;
  }
  const opts = ['--diff-mode-id=example'];
  assert.equal((await run('E:/one', 'read', 'p:abcdef', ...opts)).output_mode, 'snapshot');
  assert.equal((await run('E:/two', 'read', 'p:abcdef')).output_mode, undefined);
  const sent = await run('E:/one', 'send', 'p:abcdef', 'echo new', '--enter', '--wait', '0', ...opts);
  assert.equal(sent.output.output_mode, 'append');
  const filter = await run('E:/one', 'history', '--cwd', '*one', '--command', 'send', '--output', '--title', 'log?');
  assert.equal(filter.entries.length, 1);
  assert.equal(filter.entries[0].output, content + '\nnew');
  assert.equal((await run('E:/two', 'history')).entries.length, 3);
});

test('a failed snapshot write exposes a detectable mismatch on the next change', t => {
  const options = fixture(t);
  const h = openHistory('user', options);
  const db = new DatabaseSync(options.path);
  try {
    const request = { session_id: 'q', reader: 'example' };
    const text = 'base'.repeat(100);
    const first = h.diff(request, { content: text });
    db.exec("CREATE TRIGGER reject_write BEFORE INSERT ON snapshots BEGIN SELECT RAISE(FAIL, 'test'); END");
    const failed = h.diff(request, { content: 'other' });
    assert.equal(failed.base_saved, false);
    assert.equal(failed.output_mode, 'snapshot');
    db.exec('DROP TRIGGER reject_write');
    const next = h.diff(request, { content: text + '\nnew' });
    assert.equal(next.base_id, first.snapshot_id);
    assert.notEqual(next.base_id, failed.snapshot_id);
    assert.equal(next.snapshot_id, h.diff(request, { content: text + '\nnew' }).base_id);
  } finally { db.close(); h.close(); }
});
