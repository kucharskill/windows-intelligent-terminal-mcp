import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminClient } from '../src/admin-client.js';
import { createServer } from '../src/server.js';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

test('admin discovery and ping do not connect; concurrent tools share one connection', async t => {
  let starts = 0, closes = 0;
  const calls = [];
  const admin = createAdminClient(async () => {
    starts++;
    await new Promise(resolve => setTimeout(resolve, 10));
    return {
      callTool: async args => { calls.push(args); return { content: [{ type: 'text', text: 'admin result' }] }; },
      close: async () => { closes++; },
    };
  });
  const server = createServer({ mode: 'admin' }, { forwardTool: admin.call });
  const client = new Client({ name: 'admin-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  t.after(async () => { await client.close(); await server.close(); await admin.close(); });
  assert((await client.listTools()).tools.some(tool => tool.name === 'start_window'));
  await client.ping();
  assert.equal(starts, 0);
  const results = await Promise.all(['doctor', 'list_terminals'].map(name => client.callTool({ name, arguments: {} })));
  assert.equal(starts, 1);
  assert.equal(calls.length, 2);
  assert(results.every(result => result.content[0].text === 'admin result'));
  await admin.close();
  assert.equal(closes, 1);
});

test('denied elevation can be explicitly retried without retrying a tool', async () => {
  let starts = 0;
  const admin = createAdminClient(async () => {
    starts++;
    if (starts === 1) throw new Error('UAC denied');
    return { callTool: async () => ({ content: [] }), close: async () => {} };
  });
  await assert.rejects(admin.call('doctor', {}), /UAC denied/);
  assert.equal(starts, 1);
  await admin.call('doctor', {});
  assert.equal(starts, 2);
  await admin.close();
});
