import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createServer } from '../src/server.js';

async function fixture(t) {
  const calls = [];
  const terminal = new Proxy({ mode: 'user' }, { get: (object, key) => key in object ? object[key] : async values => { calls.push({ key, values }); return { ok: true }; } });
  const server = createServer(terminal);
  const client = new Client({ name: 'contract-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  return { client, calls };
}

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

test('native window tools require a separate HWND identifier and a known state', async t => {
  const { client, calls } = await fixture(t);
  const { tools } = await client.listTools();
  assert.match(tools.find(tool => tool.name === 'list_native_windows').description, /NOT the API window_id/);
  for (const args of [{ window_id: 1, state: 'maximize' }, { native_id: '0', state: 'restore' }, { native_id: '123', state: 'unknown' }]) {
    const result = await client.callTool({ name: 'set_window_state', arguments: args });
    assert.equal(result.isError, true);
  }
  assert.equal(calls.length, 0);
  const valid = await client.callTool({ name: 'set_window_state', arguments: { native_id: '123', state: 'restore' } });
  assert(!valid.isError);
  assert.equal(calls[0].values.foreground, false);
});
