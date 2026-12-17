import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createServer } from '../src/server.js';
import { KEY_NAMES } from '../src/keys.js';

async function fixture(t, options) {
  const calls = [];
  const terminal = new Proxy({ mode: 'user' }, { get: (object, key) => key in object ? object[key] : async values => { calls.push({ key, values }); return key === 'captureTab' ? { data: 'iVBORw==', mimeType: 'image/png', width: 1, height: 1 } : { ok: true }; } });
  const server = createServer(terminal, options);
  const client = new Client({ name: 'contract-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  return { client, calls };
}

test('history queries do not record themselves', async t => {
  const recorded = [];
  const history = {
    list: ({ id }) => {
      if (id === 1) throw new Error('history unavailable');
      return { entries: [] };
    },
    record: name => recorded.push(name),
  };
  const { client } = await fixture(t, { history });
  const listed = await client.callTool({ name: 'list_history', arguments: {} });
  assert.deepEqual(JSON.parse(listed.content[0].text).entries, []);
  assert.equal((await client.callTool({ name: 'list_history', arguments: { id: 1 } })).isError, true);
  await client.callTool({ name: 'list_terminals', arguments: {} });
  assert.deepEqual(recorded, ['list_terminals']);
});

test('start_window can be called without an existing pane and is advertised as a mutation', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  const tool = tools.find(tool => tool.name === 'start_window');
  assert.equal(tool.annotations.readOnlyHint, false);
  assert.equal(tool.annotations.idempotentHint, false);
  const result = await client.callTool({ name: 'start_window', arguments: {} });
  assert(!result.isError);
  assert.equal(calls[0].key, 'startWindow');
});

test('MCP rejects missing target, bad GUID, NUL, oversized text and unknown keys before mutation', async t => {
  const { client, calls } = await fixture(t);
  const session_id = '11111111-2222-4333-8444-555555555555';
  for (const [name, args] of [
    ['send_text', { text: 'echo wrong pane', enter: true }],
    ['close_pane', { session_id: 'active' }],
    ['send_text', { session_id, text: 'a\0b' }],
    ['send_text', { session_id, text: 'a'.repeat(12001) }],
    ['send_keys', { session_id, keys: ['Ctrl+Shift+T'] }],
    ['create_tab', { command: 'cmd.exe' }],
  ]) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, name);
  }
  assert.equal(calls.length, 0);
});

test('capture accepts the active tab or an explicit zero-based tab ID', async t => {
  const { client, calls } = await fixture(t);
  for (const args of [{ native_id: '123', tab_id: 0 }, { window_id: 1, tab_id: -1 }, { window_id: 1, capture_tab_id: 'active' }]) {
    assert.equal((await client.callTool({ name: 'capture_tab', arguments: args })).isError, true);
  }
  assert.equal(calls.length, 0);
  assert(!(await client.callTool({ name: 'capture_tab', arguments: { window_id: 1 } })).isError);
  const result = await client.callTool({ name: 'capture_tab', arguments: { window_id: 1, tab_id: 0 } });
  assert.deepEqual(calls.map(c => c.values), [{ window_id: 1 }, { window_id: 1, tab_id: 0 }]);
  assert(!result.isError); assert.equal(result.content[1].type, 'image'); assert.equal(result.content[1].mimeType, 'image/png');
  assert.equal(JSON.parse(result.content[0].text).data, undefined);
});

test('literal text and explicit submission survive MCP validation unchanged', async t => {
  const { client, calls } = await fixture(t);
  const text = 'Zażółć 😀 "quoted" & | % ^ Enter Tab C-c --flag\nnext';
  const result = await client.callTool({ name: 'send_text', arguments: { session_id: '11111111-2222-4333-8444-555555555555', text, enter: true } });
  assert(!result.isError);
  assert.equal(calls[0].values.text, text);
  assert.equal(calls[0].values.enter, true);
});

test('MCP advertises the key standard and validates portable MC requests', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  const keyboard = tools.find(tool => tool.name === 'send_keys');
  assert.match(keyboard.description, /W3C/);
  assert.match(keyboard.description, /sequential|consecutive/i);
  assert.match(keyboard.description, /Ctrl\+/);
  const session_id = '11111111-2222-4333-8444-555555555555';
  const result = await client.callTool({ name: 'send_keys', arguments: { session_id,
    keys: ['ArrowDown', 'Shift+Tab', 'Ctrl+c', 'F3'], keymap: 'mc' } });
  assert(!result.isError);
  assert.equal(calls[0].values.keymap, 'mc');
  const unknown = await client.callTool({ name: 'send_keys', arguments: { session_id, keys: ['Win+r'] } });
  assert.equal(unknown.isError, true);
  assert.equal(calls.length, 1);
});

test('key ranges replace the enumeration without losing supported key combinations', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  const keyboard = tools.find(tool => tool.name === 'send_keys');
  assert.deepEqual(keyboard.inputSchema.properties.keys.items, { type: 'string' });
  assert.match(keyboard.description, /F1-F12/);
  const session_id = '11111111-2222-4333-8444-555555555555';
  for (let i = 0; i < KEY_NAMES.length; i += 100) {
    const keys = KEY_NAMES.slice(i, i + 100);
    const result = await client.callTool({ name: 'send_keys', arguments: { session_id, keys } });
    assert(!result.isError);
    assert.equal(calls.at(-1).values.keymap, 'xterm');
  }
  assert.deepEqual(calls.flatMap(call => call.values.keys), KEY_NAMES);
});

test('compact history formats validate timestamps, UUIDs and keys before forwarding', async t => {
  const forwarded = [];
  const { client } = await fixture(t, { forwardTool: async (name, args) => {
    forwarded.push(args);
    return { content: [] };
  } });
  const { tools } = await client.listTools();
  const { properties } = tools.find(tool => tool.name === 'list_history').inputSchema;
  for (const field of ['start_at', 'end_at', 'context_id']) {
    assert.equal(properties[field].format, field === 'context_id' ? 'uuid' : 'date-time');
    assert.equal(properties[field].pattern, undefined);
  }
  const history = args => client.callTool({ name: 'list_history', arguments: args });
  for (const args of [{ start_at: '2026-02-30T00:00:00Z' }, { end_at: '2026-01-01T10:00:00' }, { context_id: 'bad' }]) {
    assert.equal((await history(args)).isError, true);
  }
  const id = '11111111-2222-4333-8444-555555555555';
  const invalid = await client.callTool({ name: 'send_keys', arguments: { session_id: id, keys: ['Tab', 'Ctrl+Shift+T'] } });
  assert.equal(invalid.isError, true);
  assert.equal(forwarded.length, 0);
  assert(!(await history({})).isError);
  assert.deepEqual(forwarded[0], { last: 10, include_output: false });
  const filters = { start_at: '2026-01-01T00:00:00Z', end_at: '2026-01-02T03:00:00+02:00', context_id: id, last: 2, include_output: true };
  assert(!(await history(filters)).isError);
  assert.deepEqual(forwarded[1], filters);
});

test('one window ID is used for discovery and state changes', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  assert.doesNotMatch(JSON.stringify(tools), /native_id|capture_tab_id|list_native_windows|list_capture_tabs|HWND|UI Automation/);
  assert.deepEqual(tools.find(t => t.name === 'capture_tab').inputSchema.required, ['window_id']);
  assert.deepEqual(tools.find(t => t.name === 'set_window_state').inputSchema.required, ['window_id', 'state']);
  for (const args of [{ pid: 1, state: 'maximize' }, { native_id: '1', state: 'restore' }, { window_id: 1, state: 'unknown' }]) {
    const result = await client.callTool({ name: 'set_window_state', arguments: args });
    assert.equal(result.isError, true);
  }
  assert.equal(calls.length, 0);
  const valid = await client.callTool({ name: 'set_window_state', arguments: { window_id: 1, state: 'restore' } });
  assert(!valid.isError);
  assert.equal(calls[0].values.foreground, false);
});

test('close_window requires an explicit window_id and advertises destructive non-retryable behavior', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  const tool = tools.find(tool => tool.name === 'close_window');
  assert.equal(tool.annotations.destructiveHint, true);
  assert.equal(tool.annotations.idempotentHint, false);
  for (const args of [{}, { window_id: 0 }, { pid: 1 }, { native_id: '123' }, { window_id: 1, pid: 2 }]) {
    assert.equal((await client.callTool({ name: 'close_window', arguments: args })).isError, true);
  }
  assert.equal(calls.length, 0);
  assert(!(await client.callTool({ name: 'close_window', arguments: { window_id: 1 } })).isError);
  assert.equal(calls[0].key, 'closeWindow');
});

test('one listing tool defaults to panes and validates the requested depth and filters', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 18);
  assert(!tools.some(t => ['list_windows', 'list_tabs', 'list_panes'].includes(t.name)));
  const listing = tools.find(t => t.name === 'list_terminals').inputSchema;
  assert.deepEqual(listing.required ?? [], []);
  assert.equal(listing.properties.depth.default, 'panes');
  const list = args => client.callTool({ name: 'list_terminals', arguments: args });
  for (const args of [{ tab_id: 0 }, { window_id: 1, tab_id: 0, depth: 'windows' }, { depth: 'all' }]) {
    assert.equal((await list(args)).isError, true);
  }
  assert.equal(calls.length, 0);
  assert(!(await list({})).isError);
  const filters = { window_id: 2, tab_id: 0, depth: 'tabs' };
  assert(!(await list(filters)).isError);
  assert.deepEqual(calls.map(c => c.values), [{ depth: 'panes' }, filters]);
});
