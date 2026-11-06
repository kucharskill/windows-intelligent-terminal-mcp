// Exercises native window control only on an explicitly created disposable window.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('..', import.meta.url));
const client = new Client({ name: 'native-window-test', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'src', 'index.js')], env: process.env, stderr: 'inherit' });
const title = 'MCP-Native-Test-' + randomUUID();
let ownedWindow;
const deadline = setTimeout(() => { console.error('Native window test timeout.'); void client.close(); process.exitCode = 1; }, 30000);
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
try {
  await client.connect(transport);
  const beforeApi = (await call('list_windows')).windows;
  const beforeNative = (await call('list_native_windows')).windows;
  const launch = spawn('wtai.exe', ['-w', 'new', 'new-tab', '--title', title, 'cmd.exe', '/d', '/q', '/k', 'title', title], { stdio: 'ignore' });
  await new Promise((resolve, reject) => { launch.once('spawn', resolve); launch.once('error', reject); });
  launch.unref();
  let target;
  for (let i = 0; i < 40; i++) {
    const api = (await call('list_windows')).windows.filter(window => !beforeApi.some(old => old.window_id === window.window_id));
    const native = (await call('list_native_windows')).windows.filter(window => !beforeNative.some(old => old.native_id === window.native_id) && window.title.includes(title));
    if (api.length === 1) ownedWindow = api[0].window_id;
    if (ownedWindow && native.length === 1) { target = native[0]; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(target, 'Could not identify the uniquely titled test window.');
  for (const state of ['minimize', 'restore', 'maximize', 'minimize', 'restore']) {
    const result = await call('set_window_state', { native_id: target.native_id, state });
    assert.equal(result.native_id, target.native_id);
    assert.equal(result.minimized, state === 'minimize');
    if (state === 'maximize') assert.equal(result.maximized, true);
    console.log('PASS:', state, { minimized: result.minimized, maximized: result.maximized });
  }
  const result = await call('set_window_state', { native_id: target.native_id, state: 'restore', foreground: true });
  assert.equal(result.minimized, false);
  assert.equal(result.maximized, false);
  console.log('PASS: restore from maximize; foreground request:', result.foreground_accepted);
} finally {
  try {
    if (ownedWindow) {
      const { panes } = await call('list_panes', { window_id: ownedWindow });
      for (const pane of panes.filter(pane => !pane.is_agent_pane)) await call('close_pane', { session_id: pane.session_id });
    }
  } finally { clearTimeout(deadline); await client.close(); }
}
