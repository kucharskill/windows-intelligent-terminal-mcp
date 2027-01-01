import test from 'node:test';
import assert from 'node:assert/strict';
import { processTree } from '../src/windows.js';
import { errorCode } from '../src/cli.js';
import { createTerminal } from '../src/terminal.js';

const installed = { elevated: false, installation: { version: 'test', wtcli: process.execPath }, processes: [] };
const active = { ...installed, processes: [{ pid: 1, identified: true, elevated: false }] };

test('start_window launches once without an existing terminal and returns its new API window', async () => {
  let inspections = 0, launches = 0;
  const installation = { ...installed.installation, executable: 'IT.exe' };
  const terminal = createTerminal(installed, {
    inspect: async () => ({ ...(inspections++ === 0 ? installed : active), installation }),
    launch: async executable => { assert.equal(executable, 'IT.exe'); launches++; return { pid: 123 }; },
    execute: async () => ({ stdout: '{"windows":[{"window_id":7}]}' }),
  });
  const result = await terminal.startWindow();
  assert.equal(result.window_id, 7);
  assert.equal(result.started, true);
  assert.equal(launches, 1);
});

test('launch failure is returned without retrying', async () => {
  let launches = 0;
  const system = { ...installed, installation: { ...installed.installation, executable: 'IT.exe' } };
  const terminal = createTerminal(system, {
    inspect: async () => system,
    launch: async () => { launches++; throw new Error('launch failed'); },
  });
  await assert.rejects(terminal.startWindow(), /launch failed/);
  assert.equal(launches, 1);
});

test('empty user list does not launch CLI even when only admin Terminal is running', async () => {
  let launches = 0;
  const system = { ...installed, processes: [{ pid: 2, identified: true, elevated: true }] };
  const terminal = createTerminal(system, { inspect: async () => system, execute: async () => { launches++; } });
  const result = await terminal.listTerminals({ depth: 'windows' });
  assert.deepEqual(result.windows, []);
  assert.equal(result.needs_uac, true);
  assert.equal(launches, 0);
  await assert.rejects(terminal.createTab({ window_id: 1 }), /Brak działającego terminala/);
  assert.equal(launches, 0);
});

test('unknown privilege is reported rather than treated as a dead process', async () => {
  let launches = 0;
  const system = { ...installed, processes: [{ pid: 2, identified: false, elevated: null }] };
  const terminal = createTerminal(system, { inspect: async () => system, execute: async () => { launches++; } });
  await assert.rejects(terminal.listTerminals({ depth: 'windows' }), /Nie można ustalić dostępności/);
  assert.equal(launches, 0);
});

test('mutating timeout does not retry and reports uncertain outcome', async () => {
  let launches = 0;
  const terminal = createTerminal(active, { inspect: async () => active, execute: async () => { launches++; throw Object.assign(new Error('timeout'), { killed: true }); } });
  await assert.rejects(terminal.sendText({ session_id: 'test', text: 'echo once', enter: true }), { code: 'IT_SEND_UNCERTAIN', message: /Nie ponawiaj automatycznie/ });
  assert.equal(launches, 1);
});

test('text is one raw argument, not shell-evaluated or translated to key names', async () => {
  const calls = [];
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (...args) => { calls.push(args); return { stdout: '{"ok":true}' }; } });
  const text = '--flag "cytat" & | % ^ Zażółć 😀 Enter Tab C-c\nnext';
  await terminal.sendText({ session_id: 'test', text, enter: true });
  assert.deepEqual(calls[0][1], ['--json', 'send-keys', '-t', 'test', '--raw', '--', text + '\r']);
  assert.equal(calls[0][2].shell, undefined);
  assert.equal(calls[0][2].encoding, 'utf8');
});

test('keyboard sequences are forwarded in one raw argument without CLI translation', async () => {
  const calls = [];
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (...args) => { calls.push(args); return { stdout: '{"ok":true}' }; } });
  await terminal.sendKeys({ session_id: 'test', keys: ['ArrowDown', 'F3'], keymap: 'mc' });
  assert.deepEqual(calls[0][1], ['--json', 'send-keys', '-t', 'test', '--raw', '--', '\x1bOB\x1b3']);
});

test('pane output returns only the requested tail and counts the full buffer', async () => {
  const buffer = { content: 'first\n\nlast\n', line_count: 4, truncated: false };
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args) => {
    assert.deepEqual(args, ['--json', 'capture-pane', '-t', 'test', '-l', '2147483647']);
    return { stdout: JSON.stringify(buffer) };
  } });
  assert.deepEqual(await terminal.readPane({ session_id: 'test', max_lines: 3 }), {
    content: 'last\n', line_count: 3, truncated: true, buffer_line_count: 4,
  });
  assert.deepEqual(await terminal.readPane({ session_id: 'test', max_lines: 4 }), { ...buffer, buffer_line_count: 4 });
});

test('an oversized capture falls back to the requested tail with an unknown total', async () => {
  const limits = [];
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args) => {
    limits.push(args.at(-1));
    if (limits.length === 1) throw Object.assign(new Error('maxBuffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    return { stdout: '{"content":"last","line_count":1,"truncated":true}' };
  } });
  assert.deepEqual(await terminal.readPane({ session_id: 'test', max_lines: 1 }), {
    content: 'last', line_count: 1, truncated: true, buffer_line_count: null,
  });
  assert.deepEqual(limits, ['2147483647', '1']);
});

test('last prompt capture does not read or count the whole buffer', async () => {
  const output = { content: 'command\nresult', line_count: 2, truncated: false, has_marks: true };
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args) => {
    assert.deepEqual(args, ['--json', 'capture-pane', '-t', 'test', '-l', '1', '--last-prompt']);
    return { stdout: JSON.stringify(output) };
  } });
  assert.deepEqual(await terminal.readPane({ session_id: 'test', max_lines: 1, last_prompt: true }), output);
});

test('read after sending keys stays ahead of the next mutation in the queue', async () => {
  const calls = [];
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args) => {
    calls.push(args[1]);
    return { stdout: args[1] === 'capture-pane' ? '{"content":"selected row","line_count":1,"truncated":false}' : '{"ok":true}' };
  } });
  const [first, second] = await Promise.all([
    terminal.sendKeys({ session_id: 'test', keys: ['ArrowDown'], read_after_ms: 1 }),
    terminal.sendText({ session_id: 'test', text: 'next' }),
  ]);
  assert.deepEqual(calls, ['send-keys', 'capture-pane', 'send-keys']);
  assert.equal(first.output.content, 'selected row');
  assert.equal(first.output.buffer_line_count, 1);
  assert.deepEqual(second, { ok: true });
});

test('a failed read preserves acknowledgement and does not repeat sent input', async () => {
  const calls = [];
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args) => {
    calls.push(args[1]);
    if (args[1] === 'capture-pane') throw new Error('pane closed');
    return { stdout: '{"ok":true}' };
  } });
  const result = await terminal.sendText({ session_id: 'test', text: 'exit', enter: true, read_after_ms: 0 });
  assert.deepEqual(calls, ['send-keys', 'capture-pane']);
  assert.equal(result.ok, true);
  assert.equal(result.sent, true);
  assert.match(result.output_error, /pane closed/);
});

test('doctor reports missing installation without invoking CLI', async () => {
  const system = { elevated: false, installation: null, processes: [] };
  const terminal = createTerminal(system, { inspect: async () => system, execute: async () => { throw new Error('must not run'); } });
  const report = await terminal.doctor();
  assert.equal(report.connected, false);
  assert.equal(report.installation, null);
  assert.match(report.notes[0], /Zainstaluj/);
});

test('compound tree uses one OS snapshot and explicit IDs for every tab/pane', async () => {
  let inspections = 0;
  const calls = [];
  const terminal = createTerminal(active, { inspect: async () => { inspections++; return active; }, execute: async (_, args) => {
    calls.push(args);
    const value = args[1] === 'list-windows' ? { windows: [{ window_id: 1 }, { window_id: 2 }] }
      : args[1] === 'list-tabs' ? { tabs: [1, 2].map(window_id => ({ window_id, tab_id: 0 })) }
        : { panes: [1, 2].map(window_id => ({ window_id, session_id: String(window_id) })) };
    return { stdout: JSON.stringify(value) };
  } });
  const tree = await terminal.listTerminals();
  assert.equal(tree.windows.length, 2);
  assert.equal(inspections, 1);
  assert.deepEqual(calls.map(args => args.join(' ')), ['--json list-windows', '--json list-tabs -w 0', '--json list-panes -t 0']);
  assert.equal(tree.windows[1].tabs[0].panes[0].session_id, '2');
});

test('concurrent writes retain request order even when OS inspection is asynchronous', async () => {
  let inspected = 0;
  const sent = [];
  const terminal = createTerminal(active, { inspect: async () => {
    if (inspected++ === 0) await new Promise(resolve => setTimeout(resolve, 20));
    return active;
  }, execute: async (_, args) => { sent.push(args.at(-1)); return { stdout: '{"ok":true}' }; } });
  await Promise.all([
    terminal.sendText({ session_id: 'test', text: 'first' }),
    terminal.sendText({ session_id: 'test', text: 'second' }),
  ]);
  assert.deepEqual(sent, ['first', 'second']);
});

test('shutdown aborts an active CLI child instead of leaving it behind', async () => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args, { signal }) => {
    started();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
  } });
  const operation = terminal.readPane({ session_id: 'test' });
  await ready;
  terminal.close();
  await assert.rejects(operation, /anulowana/);
});

function windowFixture({ handles = { 12: '71' }, moved = false, empty = true, remaining = [], extra = [] } = {}) {
  const calls = [], closed = [];
  const pane = { session_id: 'P', pid: 12, tab_id: 0, window_id: 2 };
  let reads = 0;
  const terminal = createTerminal(active, {
    inspect: async () => active,
    execute: async (_, args) => {
      const command = args[1];
      calls.push(command);
      const values = {
        'list-windows': { windows: calls.includes('kill-pane') ? remaining : [{ window_id: 2 }, { window_id: 3 }] },
        'list-tabs': { tabs: [{ tab_id: 0, window_id: 2, pane_count: 1 + extra.length }] },
        'kill-pane': { ok: true, session_id: 'P' },
      };
      if (command === 'list-panes') {
        values[command] = { panes: moved && reads++ ? [] : [pane, ...extra] };
      }
      return { stdout: JSON.stringify(values[command]) };
    },
    owners: async () => handles,
    nativeWindows: () => ['71', '72'].map(native_id => ({ native_id, pid: 1, title: 'Same' })),
    closeHost: async (_, target) => { closed.push(target.native_id); return { closed: true }; },
    present: () => true,
    emptyStrip: () => empty,
  });
  return { terminal, calls, closed };
}

test('window IDs are resolved per call and never exposed as native handles', async () => {
  const handles = { 12: '71' };
  const { terminal, closed } = windowFixture({ handles });
  const result = await terminal.listTerminals({ window_id: 2 });
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].pid, 1);
  assert.deepEqual(result.windows[0].tabs[0].panes, [{ session_id: 'P', pid: 12 }]);
  assert(!JSON.stringify(result).includes('native_id'));
  handles[12] = '72';
  assert.deepEqual(await terminal.closeWindow({ window_id: 2 }), { mode: 'user', window_id: 2, closed: true });
  assert.deepEqual(closed, ['72']);
});

test('missing, foreign, conflicting or stale pane owners cannot close a window', async () => {
  for (const options of [{ handles: {} }, { handles: { 12: '999' } }, { moved: true },
    { handles: { 12: '71', 13: '72' }, extra: [{ window_id: 2, session_id: 'Q', pid: 13, tab_id: 0 }] }]) {
    const { terminal, closed } = windowFixture(options);
    await assert.rejects(terminal.closeWindow({ window_id: 2 }), /Refresh it list/);
    assert.deepEqual(closed, []);
  }
});

test('closing one of multiple panes never requests window closure', async () => {
  const { terminal, closed } = windowFixture({ extra: [{ window_id: 2, session_id: 'Q', pid: 13, tab_id: 0 }] });
  const result = await terminal.closePane({ session_id: 'P' });
  assert.equal(result.window_closed, undefined);
  assert.deepEqual(closed, []);
});

test('an empty host is closed only after the last pane is gone from both views', async () => {
  for (const options of [{ empty: false }, { remaining: [{ window_id: 2, tab_count: 1 }] }, {}]) {
    const { terminal, calls, closed } = windowFixture(options);
    const result = await terminal.closePane({ session_id: '{p}' });
    const expected = options.empty !== false && !options.remaining;
    assert.equal(result.window_closed, expected);
    assert.deepEqual(closed, expected ? ['71'] : []);
    assert.equal(calls.filter(c => c === 'kill-pane').length, 1);
  }
});

test('compact lists keep positions, optional shell information and separate window and pane PIDs', async () => {
  const calls = [];
  const terminal = createTerminal(active, {
    inspect: async () => active,
    execute: async (_, args) => {
      calls.push(args[1]);
      const pane = { window_id: 7, tab_id: 0, session_id: 'p', title: 'work', profile: 'Default', cwd: 'C:\\work',
        pid: 8, size: { columns: 120, rows: 40 }, shell: 'pwsh', shell_version: '7.5', is_agent_pane: false,
        native_agent_provider_id: '', is_active: true };
      const data = {
        'list-windows': { windows: [{ window_id: 7, title: 'Dev', tab_count: 2, is_focused: false }] },
        'list-tabs': { tabs: [0, 1].map(tab_id => ({ tab_id, window_id: 7, pane_count: 3, is_active: false })) },
        'list-panes': { panes: [pane, { ...pane, is_agent_pane: true, session_id: 'hidden' },
          { session_id: 'q', pid: 0, shell: '', shell_version: '', title: '', is_active: false }] },
        'active-pane': pane,
      };
      return { stdout: JSON.stringify(data[args[1]]) };
    },
    owners: async () => ({ 8: '44' }),
    nativeWindows: () => [{ native_id: '44', pid: 22, minimized: false }],
  });
  const window = { window_id: 7, title: 'Dev', pid: 22 };
  assert.deepEqual((await terminal.listTerminals({ depth: 'windows' })).windows, [window]);
  assert(!calls.includes('list-tabs'));
  assert.deepEqual((await terminal.listTerminals({ depth: 'tabs', window_id: 7, tab_id: 1 })).windows,
    [{ ...window, tabs: [{ tab_id: 1 }] }]);
  const summary = { session_id: 'p', pid: 8, title: 'work', cwd: 'C:\\work', size: '120x40', shell: 'pwsh', shell_version: '7.5', is_active: true };
  assert.deepEqual(await terminal.listTerminals({ window_id: 7, tab_id: 0 }),
    { mode: 'user', windows: [{ ...window, tabs: [{ tab_id: 0, panes: [summary, { session_id: 'q' }] }] }] });
  assert.deepEqual(await terminal.activePane(), { mode: 'user', window_id: 7, tab_id: 0, ...summary });
});

test('the last ordinary pane can be outside tab zero and leave a built-in agent behind', async () => {
  for (const kind of ['agent', 'terminal', 'provider', 'unknown', 'missing']) {
    const closed = [];
    let killed = false;
    const agent = { session_id: 'A', window_id: 1, tab_id: 0, is_agent_pane: true };
    const source = { session_id: 'P', pid: 12, window_id: 1, tab_id: 1 };
    const terminal = createTerminal(active, {
      inspect: async () => active, present: () => true, emptyStrip: () => false,
      nativeWindows: () => [{ native_id: '71', pid: 1 }],
      owners: async () => ({ 12: '71' }),
      closeHost: async (_, target) => { closed.push(target.native_id); return { closed: true }; },
      execute: async (_, args) => {
        const tabs = (killed ? [0] : [0, 1]).map(tab_id => ({ window_id: 1, tab_id, pane_count: 1 }));
        const after = { agent: [agent], terminal: [{ ...agent, is_agent_pane: false }],
          provider: [{ ...agent, is_agent_pane: false, native_agent_provider_id: 'codex' }],
          unknown: [{ session_id: 'Q' }], missing: [] };
        const values = {
          'list-windows': { windows: [{ window_id: 1, tab_count: tabs.length }] },
          'list-tabs': { tabs },
          'list-panes': { panes: killed ? after[kind] : args.at(-1) === '0' ? [agent] : [source] },
          'active-pane': agent,
          'kill-pane': { ok: true, session_id: 'P' },
        };
        if (args[1] === 'kill-pane') killed = true;
        return { stdout: JSON.stringify(values[args[1]]) };
      },
    });
    await assert.rejects(terminal.activePane(), /No active terminal/);
    const result = await terminal.closePane({ session_id: 'P' });
    assert.equal(result.window_closed, kind === 'agent');
    assert.deepEqual(closed, kind === 'agent' ? ['71'] : []);
  }
});

test('read after sending limits the returned tail without repeating input', async () => {
  const calls = [];
  const terminal = createTerminal(active, { inspect: () => active, execute: async (_, args) => {
    calls.push(args[1]);
    return { stdout: JSON.stringify(args[1] === 'capture-pane'
      ? { content: 'one\ntwo\nthree', line_count: 3 } : { ok: true }) };
  } });
  const response = await terminal.sendKeys({ session_id: 'test', keys: ['Tab'], read_after_ms: 0, max_lines: 2 });
  assert.equal(response.output.content, 'two\nthree');
  assert.deepEqual(calls, ['send-keys', 'capture-pane']);
});

test('only cancellation after input dispatch makes delivery uncertain', async () => {
  let calls = 0;
  const controller = new AbortController();
  const terminal = createTerminal(active, { inspect: async () => active, execute: async () => {
    calls++;
    controller.abort();
    throw controller.signal.reason;
  } });
  const input = { session_id: 'test', keys: ['Enter'] };
  await assert.rejects(terminal.sendKeys(input, { signal: AbortSignal.abort() }), error => errorCode(error, true) === 130);
  assert.equal(calls, 0);
  await assert.rejects(terminal.sendKeys(input, { signal: controller.signal }), error => errorCode(error, true) === 4);
  assert.equal(calls, 1);
  assert.equal(errorCode(new Error('failed'), false), 1);
});

test('pane reads overlap within a fixed limit and preserve tab order', async () => {
  let running = 0, peak = 0;
  const tabs = Array.from({ length: 9 }, (_, tab_id) => ({ tab_id, window_id: 1 }));
  const terminal = createTerminal(active, { inspect: async () => active, execute: async (_, args) => {
    if (args[1] === 'list-windows') return { stdout: '{"windows":[{"window_id":1}]}' };
    if (args[1] === 'list-tabs') return { stdout: JSON.stringify({ tabs }) };
    assert.equal(args[1], 'list-panes');
    const index = Number(args.at(-1));
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setTimeout(resolve, 10 - index));
    running--;
    return { stdout: JSON.stringify({ panes: [{ session_id: String(index) }] }) };
  } });
  const { windows } = await terminal.listTerminals({ details: false });
  assert.equal(peak, 4);
  assert.deepEqual(windows[0].tabs.map(t => t.panes[0].session_id), tabs.map(t => String(t.tab_id)));
});

test('process tree skips older children, inaccessible processes and PIDs reused after snapshot', () => {
  const entries = [0, 1, 2, 1, 1, 1, 9].map((parent, i) => ({ pid: i + 1, parent, name: String(i + 1) }));
  const started = pid => [null, 2n, 3n, 4n, 1n, null, 10n, 5n][pid];
  const snapshot = { entries, cutoff: 9n };
  assert.deepEqual(processTree(1, snapshot, started), { name: '1', incomplete: true,
    children: [{ pid: 2, name: '2', children: [{ pid: 3, name: '3' }] }] });
  assert.deepEqual(processTree(8, snapshot, started), { incomplete: true });
  assert.deepEqual(processTree(6, snapshot, started), { incomplete: true });
});
