import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSystem, processInfo, listNativeWindows, changeWindowState } from '../src/windows.js';

test('native inspection identifies its own token and process without launching a shell', () => {
  const current = processInfo(process.pid);
  assert.equal(current.path.toLowerCase(), process.execPath.toLowerCase());
  assert.equal(typeof current.elevated, 'boolean');
  const system = inspectSystem();
  assert.equal(system.elevated, current.elevated);
  assert(Array.isArray(system.processes));
  if (system.installation) {
    assert.match(system.installation.version, /^\d+\.\d+\.\d+\.\d+$/);
    assert.match(system.installation.wtcli, /\\wtcli\.exe$/i);
  }
});

test('inaccessible process is unknown and native controls reject foreign/missing windows', async () => {
  assert.deepEqual(processInfo(0), { path: null, elevated: null });
  const empty = { elevated: false, processes: [] };
  assert.deepEqual(listNativeWindows(empty), []);
  await assert.rejects(changeWindowState(empty, { native_id: '123', state: 'restore' }), /nie istnieje lub nie należy/);
  await assert.rejects(changeWindowState(empty, { native_id: '123', state: 'guess' }), /restore, maximize albo minimize/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(changeWindowState(empty, { native_id: '123', state: 'restore' }, controller.signal), { name: 'AbortError' });
});

test('native window list is restricted to verified terminal processes at the current level', () => {
  const system = inspectSystem();
  const windows = listNativeWindows(system);
  for (const window of windows) {
    assert.match(window.native_id, /^[1-9]\d*$/);
    assert(system.processes.some(p => p.pid === window.pid && p.identified && p.elevated === system.elevated));
    assert.equal(typeof window.minimized, 'boolean');
    assert.equal(typeof window.maximized, 'boolean');
  }
});
