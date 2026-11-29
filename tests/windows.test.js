import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSystem, processInfo, listNativeWindows, changeWindowState, closeNativeWindow, createITExecutableResolver, findInstallation } from '../src/windows.js';

test('native fallback reads the product metadata of an installed Intelligent Terminal', t => {
  const installation = findInstallation();
  if (!installation) return t.skip('Intelligent Terminal is not installed.');
  const resolve = createITExecutableResolver({ packaged: () => null, search: () => installation.executable });
  const fromPath = resolve([]);
  assert.equal(fromPath?.source, 'path');
  assert.equal(fromPath.executable, installation.executable);
  const fromProcess = createITExecutableResolver({ packaged: () => null })([{ path: installation.executable }]);
  assert.equal(fromProcess?.source, 'process');
});

test('executable discovery caches valid results and rechecks expired or removed files', () => {
  let clock = 0, checks = 0, present = true;
  const installation = { executable: 'IT.exe', wtcli: 'wtcli.exe' };
  const resolve = createITExecutableResolver({
    packaged: () => { checks++; return installation; }, exists: () => present,
    now: () => clock, path: () => 'path',
  });
  assert.equal(resolve(), installation);
  assert.equal(resolve(), installation);
  assert.equal(checks, 1);
  clock = 5000;
  resolve();
  assert.equal(checks, 2);
  present = false;
  resolve();
  assert.equal(checks, 3);
});

test('discovery falls back to verified running executables and then PATH without caching misses', () => {
  const queries = [];
  const resolve = createITExecutableResolver({
    packaged: () => null, describe: candidate => candidate === 'IT.exe'
      ? { executable: candidate, wtcli: 'wtcli.exe' } : null,
    search: name => { queries.push(name); return name === 'wtai.exe' ? 'IT.exe' : null; },
    exists: () => false,
  });
  assert.equal(resolve([{ path: 'IT.exe' }]).source, 'process');
  assert.equal(queries.length, 0);
  assert.equal(resolve([{ path: 'ordinary-WT.exe' }]).source, 'path');
  assert.deepEqual(queries, ['wtai.exe']);
});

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
  await assert.rejects(closeNativeWindow(empty, { native_id: '123' }), /nie istnieje lub nie należy/);
  await assert.rejects(changeWindowState(empty, { native_id: '123', state: 'guess' }), /restore, maximize albo minimize/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(changeWindowState(empty, { native_id: '123', state: 'restore' }, controller.signal), { name: 'AbortError' });
  await assert.rejects(closeNativeWindow(empty, { native_id: '123' }, controller.signal), { name: 'AbortError' });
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
