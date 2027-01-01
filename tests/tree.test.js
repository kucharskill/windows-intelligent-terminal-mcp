import test from 'node:test';
import assert from 'node:assert/strict';
import { tree } from '../src/tree.js';
import { operate } from '../src/operations.js';

const a = 'abcdef01-0000-4000-8000-000000000001';
const b = 'abcdef02-0000-4000-8000-000000000002';
const c = '12345678-0000-4000-8000-000000000003';
const layout = (...cards) => ({ mode: 'user', windows: [{ window_id: 1, title: 'Dev',
  tabs: cards.map((ids, tab_id) => ({ tab_id, panes: ids.map(session_id => ({ session_id })) })) }] });

test('short IDs account for all peers before filtering and ignore order', () => {
  const x = tree(layout([a, c], [b])), y = tree(layout([b], [c, a]));
  assert.equal(x.windows[0].id, y.windows[0].id);
  assert.equal(x.find(a).path, y.find(a).path);
  assert.equal(x.find(a).id, 'p:abcdef01');
  assert.equal(x.find(x.find(b).path).session_id, b);
  assert.equal(x.view('panes', x.tabs[0].id).panes[0].id, 'p:abcdef01');
  assert.throws(() => x.find('p:abcdef'));
  assert.throws(() => x.find('w:ffffff/' + x.find(a).id));
  assert.throws(() => tree(layout([a], [a])));
  assert.notEqual(tree(layout([a], [b, c])).windows[0].id, x.windows[0].id);
  assert.equal(tree(layout([])).windows[0].id, undefined);
});

test('a changing layout aborts close before any mutation', async () => {
  let index = 0;
  const terminal = { listTerminals: async () => index++ ? layout([a, b]) : layout([a]) };
  const target = tree(layout([a])).windows[0].id;
  await assert.rejects(operate(terminal, null, 'close', { target }), /changed/);
  assert.equal(index, 2);
});

test('tab operations use the current index and respect multi-pane boundaries', async () => {
  const data = layout([a, b], [c]);
  const terminal = { listTerminals: async () => data, captureTab: async v => v, closePane: async v => v };
  const [first, second] = tree(data).tabs;
  assert.equal((await operate(terminal, null, 'captureTab', { target: second.id })).tab_id, 1);
  assert.equal((await operate(terminal, null, 'close', { target: second.id })).session_id, c);
  await assert.rejects(operate(terminal, null, 'close', { target: first.id }), /atomic/);
  await assert.rejects(operate(terminal, null, 'createTab', { target: first.id }), /window/);
});

test('full UUID reads and sends bypass unrelated layout changes', async () => {
  for (const method of ['readPane', 'sendText', 'sendKeys', 'paneStatus']) {
    const terminal = { [method]: async ({ session_id }) => ({ session_id }) };
    const result = await operate(terminal, null, method, { session_id: a });
    assert.equal(result.session_id, a);
  }
});

test('only transient discovery retries, never the submitted command', async () => {
  const { LayoutChanged } = await import('../src/terminal.js');
  let scans = 0, sends = 0;
  const terminal = {
    async listTerminals({ details }) {
      assert.equal(details, false);
      if (++scans < 3) throw new LayoutChanged();
      return layout([a]);
    },
    async sendText() { sends++; throw new LayoutChanged('already submitted'); },
  };
  await assert.rejects(operate(terminal, null, 'sendText', { session_id: 'p:abcdef' }), /already submitted/);
  assert.equal(scans, 3);
  assert.equal(sends, 1);
  terminal.listTerminals = async () => { scans++; throw new LayoutChanged('busy'); };
  await assert.rejects(operate(terminal, null, 'sendText', { session_id: 'p:abcdef' }), /busy/);
  assert.equal(scans, 6);
});

test('only window info requests host diagnostics, pane info labels process state explicitly', async () => {
  const snapshot = layout([a], [b]);
  snapshot.windows[0].tabs[0].panes[0].pid = 25;
  let scans = 0, diagnostics = 0;
  const terminal = {
    async listTerminals({ details }) { assert.equal(details, false); scans++; return snapshot; },
    async paneStatus() { return { pid: 25, state: 'running', has_exit_code: false }; },
    async windowInfo({ candidates }) {
      diagnostics++;
      assert.deepEqual(candidates.map(p => p.pid), [25]);
      return { pid: 11, state: 'maximized', foreground: false };
    },
  };
  const info = target => operate(terminal, null, 'info', { target });
  assert.equal((await info(a)).process_state, 'running');
  assert.equal(scans, 0);
  const { items: [w] } = await operate(terminal, null, 'listTerminals', { kind: 'list' });
  assert.equal((await info(w.tabs[0].id)).window, w.id);
  const pane = await info(w.tabs[0].panes[0].id);
  assert.equal(pane.pid, 25);
  assert.equal(pane.process_state, 'running');
  assert(!('exit_code' in pane));
  assert.equal(diagnostics, 0);
  const window = await info(w.id);
  assert(!('pid' in window));
  assert.equal(window.foreground, false);
  assert.equal((await operate(terminal, null, 'info', { target: w.id }, { verbose: true })).pid, 11);
  assert.equal(window.state, 'maximized');
  assert.equal(diagnostics, 2);
});
