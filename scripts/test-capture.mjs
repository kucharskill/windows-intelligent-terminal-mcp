// Run capture checks in disposable windows.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import koffi from 'koffi';

const root = fileURLToPath(new URL('..', import.meta.url));
const client = new Client({ name: 'capture-test', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'src', 'index.js')], env: process.env, stderr: 'inherit' });
const foreground = koffi.load('user32.dll').func('void * __stdcall GetForegroundWindow()');
const positionWindow = koffi.load('user32.dll').func('bool __stdcall SetWindowPos(void *, void *, int, int, int, int, uint32_t)');
const postClose = koffi.load('user32.dll').func('bool __stdcall PostMessageW(void *, uint32_t, uintptr_t, intptr_t)');
const nativeOwned = [];
const owned = [];
async function call(name, args = {}) {
  const response = await client.callTool({ name, arguments: args });
  if (response.isError) throw new Error(response.content[0].text);
  return name === 'capture_tab' ? response : JSON.parse(response.content[0].text);
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function createWindow(label) {
  const title = `MCP-Capture-${label}-${randomUUID()}`;
  const beforeApi = (await call('list_windows')).windows;
  const beforeNative = (await call('list_native_windows')).windows;
  const child = spawn('wtai.exe', ['-w', 'new', 'new-tab', '--title', title, 'cmd.exe', '/d', '/q', '/k', 'title', title], { stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }); child.unref();
  let apiId;
  for (let i = 0; i < 50; i++) {
    const api = (await call('list_windows')).windows.filter(w => !beforeApi.some(old => old.window_id === w.window_id));
    if (api.length === 1 && !apiId) { apiId = api[0].window_id; owned.push(apiId); }
    const native = (await call('list_native_windows')).windows.filter(w => !beforeNative.some(old => old.native_id === w.native_id) && w.title.includes(title));
    if (apiId && native.length === 1) {
      nativeOwned.push({ native_id: native[0].native_id, pid: native[0].pid, titles: [title, 'CAPTURE-RED-TAB'] });
      return { window_id: apiId, native_id: native[0].native_id };
    }
    await pause(100);
  }
  throw new Error('Test window not found.');
}
try {
  await client.connect(transport);
  const target = await createWindow('target');
  const { panes } = await call('list_panes', { window_id: target.window_id });
  await call('send_text', { session_id: panes[0].session_id, text: 'color 1F & cls & echo ORIGINAL-BLUE-TAB', enter: true });
  const created = await call('create_tab', { window_id: target.window_id, title: 'CAPTURE-RED-TAB', command: 'cmd.exe /d /q /k "color 4F & echo CAPTURE-RED-TAB"', background: true });
  await pause(400);
  const before = await call('list_capture_tabs', { native_id: target.native_id });
  assert.equal(before.tabs.length, 2);
  const original = before.tabs.find(t => t.is_active);
  const red = before.tabs.find(t => t.title.includes('CAPTURE-RED-TAB'));
  assert(original && red && original.capture_tab_id !== red.capture_tab_id);
  if (process.argv.includes('--occlusion')) {
    const cover = await createWindow('cover');
    const bounds = (await call('list_native_windows')).windows.find(w => w.native_id === target.native_id).bounds;
    // Keep the occluding window at normal z-order and size.
    assert(positionWindow(BigInt(cover.native_id), 0n, bounds.x, bounds.y, bounds.width, bounds.height, 0x10));
    const order = (await call('list_native_windows')).windows;
    assert(order.findIndex(w => w.native_id === cover.native_id) < order.findIndex(w => w.native_id === target.native_id));
  }
  const beforeForeground = foreground();
  // Capture the current tab before testing tab selection.
  const unchanged = await call('capture_tab', { native_id: target.native_id });
  assert.equal(foreground(), beforeForeground, 'Capturing the current tab must not steal foreground.');
  assert.equal(JSON.parse(unchanged.content[0].text).capture_tab_id, original.capture_tab_id);
  const response = await call('capture_tab', { native_id: target.native_id, capture_tab_id: red.capture_tab_id });
  const metadata = JSON.parse(response.content[0].text), image = response.content.find(item => item.type === 'image');
  assert.equal(metadata.foreground_changed, foreground() !== beforeForeground);
  assert(image); assert.equal(metadata.capture_tab_id, red.capture_tab_id); assert.equal(metadata.previous_tab_restored, true);
  const after = await call('list_capture_tabs', { native_id: target.native_id });
  assert.equal(after.tabs.find(t => t.is_active).capture_tab_id, original.capture_tab_id);
  const png = Buffer.from(image.data, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert(metadata.width > 100 && metadata.height > 100);
  await mkdir(join(root, 'runtime'), { recursive: true });
  await writeFile(join(root, 'runtime', 'capture-covered-current-test.png'), Buffer.from(unchanged.content.find(item => item.type === 'image').data, 'base64'));
  await writeFile(join(root, 'runtime', 'capture-test.png'), png);
  await call('set_window_state', { native_id: target.native_id, state: 'minimize' });
  await assert.rejects(call('capture_tab', { native_id: target.native_id, capture_tab_id: red.capture_tab_id }), /zminimalizowane/);
  assert((await call('list_native_windows')).windows.find(w => w.native_id === target.native_id).minimized);
  console.log('PASS: current tab without focus change; inactive tab with reported activation; PNG image; previous tab restored; minimized window rejected.');
  console.log(JSON.stringify({ ...metadata, bytes: png.length, testSession: created.session_id }));
} finally {
  try {
    const failures = [];
    for (const window_id of owned.reverse()) {
      try {
        const { panes } = await call('list_panes', { window_id });
        for (const pane of panes.filter(p => !p.is_agent_pane)) await call('close_pane', { session_id: pane.session_id });
      } catch (error) { failures.push(error); }
    }
    // API pane closure can leave a native WinUI host behind. Verify actual window disappearance.
    for (const own of nativeOwned) {
      const native = (await call('list_native_windows')).windows.find(w => w.native_id === own.native_id && w.pid === own.pid && own.titles.includes(w.title));
      if (!native) continue;
      positionWindow(BigInt(own.native_id), -2n, 0, 0, 0, 0, 0x1 | 0x2 | 0x10); // ensure NOT topmost
      postClose(BigInt(own.native_id), 0x10, 0, 0); // WM_CLOSE, owned window only
      let remains = true;
      for (let i = 0; i < 30 && remains; i++) {
        await pause(100);
        remains = (await call('list_native_windows')).windows.some(w => w.native_id === own.native_id && w.pid === own.pid);
      }
      if (remains) failures.push(new Error(`Test window did not close: ${own.native_id}`));
    }
    if (failures.length) throw new AggregateError(failures, 'Test cleanup failed.');
  } finally { await client.close(); }
}
