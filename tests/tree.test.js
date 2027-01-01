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

test('windows summarizes only the active tab and pane but counts all visible panes', () => {
  const data = layout([a], [b, c]);
  const w = data.windows[0];
  w.is_focused = true;
  Object.assign(w.tabs[0].panes[0], { is_active: true, cwd: 'wrong' });
  Object.assign(w.tabs[1], { is_active: true, title: 'Build' });
  Object.assign(w.tabs[1].panes[1], { is_active: true, title: 'Logs', cwd: 'project' });
  const x = tree(data);
  const id = x.windows[0].id;
  const expected = { id, is_focused: true, active_tab_title: 'Build', active_pane_title: 'Logs',
    active_pane_cwd: 'project', tabs: 2, panes: 3 };
  assert.deepEqual(x.view('windows').windows, [expected]);
  assert.deepEqual(x.view('windows', id, true).windows, [{ ...expected, title: 'Dev' }]);
  assert.equal(x.view('list').items[0].title, 'Dev');
});

test('windows omits duplicate titles and never guesses missing active fields', () => {
  const data = layout([a]);
  const tab = data.windows[0].tabs[0];
  Object.assign(tab.panes[0], { is_active: true, title: 'Shell', cwd: 'project' });
  const summary = () => tree(data).view('windows').windows[0];
  const counts = { id: summary().id, tabs: 1, panes: 1 };
  assert.deepEqual(summary(), counts);
  Object.assign(tab, { is_active: true, title: 'Shell' });
  assert.deepEqual(summary(), { ...counts, active_tab_title: 'Shell', active_pane_cwd: 'project' });
  tab.panes[0].is_active = false;
  assert.deepEqual(summary(), { ...counts, active_tab_title: 'Shell' });
  assert.deepEqual(tree(layout([])).view('windows').windows, [{ id: null, tabs: 0, panes: 0 }]);
});

test('tabs groups compact summaries by window and preserves filtered IDs and order', () => {
  const data = layout([a, b], [c]);
  const [first, second] = data.windows[0].tabs;
  Object.assign(first, { title: 'Build', is_active: true });
  Object.assign(first.panes[0], { cwd: 'project', is_active: true });
  second.title = 'Logs';
  data.windows.push({ window_id: 2, tabs: [{ tab_id: 0, panes: [{ session_id: a.replace('abcdef', 'defabc') }] }] });
  const x = tree(data);
  const [w1, w2] = x.windows;
  const [t1, t2, t3] = x.tabs;
  const build = { id: t1.id, title: 'Build', panes: 2, is_active: true };
  const logs = { id: t2.id, title: 'Logs', panes: 1 };
  const group = { id: w1.id, tabs: [build, logs] };
  assert.deepEqual(x.view('tabs'), { mode: 'user', windows: [group, { id: w2.id, tabs: [{ id: t3.id, panes: 1 }] }] });
  assert.deepEqual(x.view('tabs', w1.id, true).windows, [group]);
  for (const target of [t2.id, t2.path]) {
    assert.deepEqual(x.view('tabs', target).windows, [{ id: w1.id, tabs: [logs] }]);
  }
  assert.deepEqual(tree(layout([])).view('tabs').windows, []);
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
