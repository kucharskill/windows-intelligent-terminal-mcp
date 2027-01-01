import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, copyFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';

test('local pipe authenticates requests and runs independent workers without real elevation', { timeout: 20000 }, async t => {
  const parent = join(process.cwd(), '.tmp', 'tests');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'it-transport-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'package.json'), '{"type":"module","name":"test","version":"1"}');
  const src = join(dir, 'src');
  await mkdir(src);
  for (const name of ['admin', 'helper', 'idle', 'worker']) {
    await copyFile('src/' + name + '.js', join(src, name + '.js'));
  }
  await writeFile(join(src, 'windows.js'), `
    export const processInfo = () => ({ elevated: true });
    export const logonSession = () => 0;
    import { fork } from 'node:child_process';
    export const launches = [];
    let attempts = 0;
    export function launchElevatedNode(script, token) {
      if (++attempts === 1) throw new Error('UAC declined');
      const child = fork(script, [token], { windowsHide: true, silent: true });
      launches.push(child);
      return { poll: () => child.exitCode, close() {} };
    }
  `);
  await writeFile(join(src, 'runtime.js'), `
    import { appendFileSync } from 'node:fs';
    export async function perform(request, signal, lastClosed) {
      if (request.timeout) throw Object.assign(new Error('timeout'), { code: 'IT_SEND_UNCERTAIN' });
      if (request.crash) {
        appendFileSync(request.crash, 'once');
        process.exit(2);
      }
      if (request.close) lastClosed();
      return { id: request.id, value: process.env.IT_TEST_MARK, cwd: process.cwd(), pid: process.pid, temp: process.env.TEMP, path: process.env.PATH, literal: request.literal };
    }
  `);
  const modulePath = join(src, 'admin.js');
  const code = await readFile(modulePath, 'utf8');
  await writeFile(modulePath, code.replace('const home = userInfo().homedir;', 'const home = ' + JSON.stringify(dir) + ';'));
  const { requestAdmin, sessionKey, pipe, configure, proof, nonce, receive } = await import(pathToFileURL(join(src, 'admin.js')));
  const { connect } = await import('node:net');
  const { launches } = await import(pathToFileURL(join(src, 'windows.js')));
  t.after(() => { for (const child of launches) if (child.exitCode == null) child.kill(); });
  const signal = new AbortController().signal;
  await assert.rejects(requestAdmin({ id: 7 }, signal), /UAC declined/);
  assert.equal(launches.length, 0);
  const first = await Promise.all([requestAdmin({ id: 8 }, signal), requestAdmin({ id: 9 }, signal)]);
  assert.deepEqual(first.map(r => r.id), [8, 9]);
  assert.equal(launches.length, 1);
  const ended = once(launches[0], 'close');
  const crash = join(dir, 'attempts');
  await assert.rejects(requestAdmin({ crash }, signal), /Worker exited/);
  assert.equal(await readFile(crash, 'utf8'), 'once');
  await assert.rejects(requestAdmin({ method: 'sendKeys', timeout: true }, signal), { code: 'IT_SEND_UNCERTAIN' });
  await assert.rejects(requestAdmin({ method: 'sendText', crash }, signal), { code: 'IT_SEND_UNCERTAIN' });
  assert.equal(await readFile(crash, 'utf8'), 'onceonce');
  assert.equal(launches.length, 1);
  const key = await sessionKey();
  async function send(id, close = false) {
    let socket;
    for (let i = 0; i < 80; i++) {
      socket = configure(connect(pipe));
      try { await once(socket, 'connect'); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    const challenge = nonce();
    socket.write(JSON.stringify({ challenge }) + '\n');
    const hello = await receive(socket, 512);
    assert.equal(hello.proof, proof(key, 'server:' + challenge));
    const payload = JSON.stringify({ request: { id, close, literal: '--admin' }, cwd: id === 1 ? src : dir, env: { IT_TEST_MARK: 'Ł' + id, TEMP: 'temp' + id, PATH: 'path' + id } });
    socket.write(JSON.stringify({ payload, proof: proof(id === 0 ? 'bad' : key, hello.challenge + payload) }) + '\n');
    const response = await receive(socket, 2048);
    socket.destroy();
    return response;
  }
  assert.match((await send(0)).error, /unavailable/);
  const responses = await Promise.all([send(1), send(2)]);
  assert.deepEqual(responses.map(r => r.result.value), ['Ł1', 'Ł2']);
  assert.deepEqual(responses.map(r => r.result.temp), ['temp1', 'temp2']);
  assert.deepEqual(responses.map(r => r.result.path), ['path1', 'path2']);
  assert.deepEqual(responses.map(r => r.result.cwd), [src, dir]);
  assert.equal(responses[0].result.literal, '--admin');
  assert.notEqual(responses[0].result.pid, responses[1].result.pid);
  assert.equal((await send(3, true)).result.cwd, dir);
  assert.equal((await ended)[0], 0);
});
